import type { DeviceLimits } from './deviceMonitor';

export const SLOT = 5 * 60_000;
export const DAYS_TO_LEARN = 7;

const SLOTS_PER_DAY = 288;
const MIN_USED_DAYS = 3;
const MAX_BRIDGED = 12; // slots, e.g. a restart of ioBroker
const MAX_REGULAR_PAUSE = 72; // slots, longer pauses mean that nobody needs the device at night
const OFF_BELOW = 0.5; // W
const MAX_STANDBY = 30; // W
const MIN_REGULAR_POWER = 3; // W, less is only the standby of a device that is hardly used

export interface UsageDay {
	start: number; // local midnight
	values: (number | null)[]; // average W per slot, null = unknown
}

export interface UsageProfile {
	runningAbove: number; // W
	standbyMax?: number; // W, undefined = has no standby
	standbyPower?: number; // W, usual power in standby
	standbyEnergy?: number; // kWh, average of a normal day
	failureMinutes?: number; // undefined = does not run around the clock
	power: number; // W, highest normal value
	powerLimit: number;
	runMinutes: number; // longest normal run
	runLimit?: number; // undefined = never pauses
	energy: number; // kWh, highest normal day
	energyLimit: number;
}

export function getEnergy(values: (number | null)[]): number {
	return values.reduce<number>((sum, value) => sum + (value ?? 0), 0) / (3_600_000 / SLOT) / 1000;
}

function mean(values: number[]): number {
	return values.reduce((sum, value) => sum + value, 0) / values.length;
}

// Otsu's method on a logarithmic scale: the split with the largest distance between both groups
function findLevels(powers: number[]): number[] {
	const logs = powers.map(Math.log).sort((a, b) => a - b);
	const total = logs.reduce((sum, value) => sum + value, 0);
	const smallest = Math.max(1, Math.ceil(logs.length / 100));
	let best = 0;
	let levels = [Math.exp(mean(logs))];
	let sum = 0;
	for (let count = 1; count <= logs.length - smallest; count++) {
		sum += logs[count - 1];
		if (count < smallest) {
			continue;
		}
		const low = sum / count;
		const high = (total - sum) / (logs.length - count);
		const distance = count * (logs.length - count) * (high - low) ** 2;
		if (distance > best && high - low >= Math.log(3)) {
			best = distance;
			levels = [Math.exp(low), Math.exp(high)];
		}
	}
	return levels;
}

// Slots at the change between standby and use are too high, so the highest values do not count
function getStandby(days: UsageDay[], max: number): Pick<UsageProfile, 'standbyPower' | 'standbyEnergy'> {
	const isStandby = (value: number | null): value is number => value !== null && value >= OFF_BELOW && value <= max;
	const values = days.flatMap(day => day.values.filter(isStandby)).sort((a, b) => a - b);
	return {
		standbyPower: values[Math.floor(values.length * 0.9)],
		standbyEnergy: getEnergy(values) / days.length,
	};
}

function findLongest(days: UsageDay[], runningAbove: number): { run: number; pause: number } {
	const longest = { run: 0, pause: 0 };
	let isRunning: boolean | undefined;
	let length = 0;
	let unknown = 0;
	let end = 0;
	for (const { start, values } of days) {
		if (start !== end) {
			isRunning = undefined;
		}
		end = start + values.length * SLOT;
		for (const value of values) {
			if (value === null) {
				unknown++;
				continue;
			}
			const isSame = isRunning === value > runningAbove && unknown <= MAX_BRIDGED;
			length = isSame ? length + unknown + 1 : 1;
			unknown = 0;
			isRunning = value > runningAbove;
			const key = isRunning ? 'run' : 'pause';
			longest[key] = Math.max(longest[key], length);
		}
	}
	return longest;
}

// Returns undefined as long as there is not enough data
export function createProfile(days: UsageDay[]): UsageProfile | undefined {
	const active = days.flatMap(day => day.values).filter(value => value !== null && value >= OFF_BELOW) as number[];
	if (days.length < DAYS_TO_LEARN || !active.length) {
		return undefined;
	}
	const [low, high] = findLevels(active);
	const runningAbove = high ? Math.sqrt(low * high) : low / 2;
	const usedDays = days.filter(({ values }) => values.some(value => value !== null && value > runningAbove)).length;
	if (usedDays < MIN_USED_DAYS) {
		return undefined;
	}

	const { run, pause } = findLongest(days, runningAbove);
	const isRegular = usedDays === days.length && pause <= MAX_REGULAR_PAUSE && (high ?? low) >= MIN_REGULAR_POWER;
	// the pauses of a freezer are not standby
	const standbyMax = high && low <= MAX_STANDBY && !isRegular ? runningAbove : undefined;
	const toMinutes = (slots: number): number => (slots * SLOT) / 60_000;
	const power = active.reduce((max, value) => Math.max(max, value), 0);
	const energy = Math.max(...days.map(day => getEnergy(day.values)));
	const runMinutes = toMinutes(run);
	return {
		runningAbove,
		standbyMax,
		...(standbyMax && getStandby(days, standbyMax)),
		failureMinutes: isRegular ? Math.max(60, 2 * toMinutes(pause)) : undefined,
		power,
		powerLimit: Math.max(1.5 * power, power + 20),
		runMinutes,
		runLimit: run < SLOTS_PER_DAY * 0.9 ? Math.max(2 * runMinutes, runMinutes + 60) : undefined,
		energy,
		energyLimit: Math.max(1.5 * energy, energy + 0.2),
	};
}

export function getLimits(profile: UsageProfile): Partial<DeviceLimits> {
	const { runningAbove, standbyMax = 0, standbyPower = 0, failureMinutes, powerLimit, runLimit } = profile;
	const standbyMin = Math.max(1.5 * standbyPower, standbyPower + 2);
	return {
		// the usual standby is only shown with its costs
		checkStandby: standbyMin < standbyMax,
		standbyMin,
		standbyMax,
		checkFailure: failureMinutes !== undefined,
		failureBelow: runningAbove,
		failureMinutes: failureMinutes ?? 0,
		checkHighPower: true,
		highPowerAbove: powerLimit,
		highPowerMinutes: 10,
		longRunAbove: runningAbove,
		longRunMinutes: runLimit,
	};
}
