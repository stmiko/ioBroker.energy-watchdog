export const PERIODS = ['today', 'month', 'year'] as const;
export type Period = (typeof PERIODS)[number];

export interface Consumption {
	energy: number; // kWh
	cost: number; // at the price of that time
	standbyEnergy: number; // kWh
	standbyCost: number;
}

export interface StoredConsumption extends Consumption {
	key: string; // day, month or year, e.g. "2026-12"
	hours?: number; // with a known power, missing in old files
}

export const FIELDS = ['energy', 'cost', 'standbyEnergy', 'standbyCost'] as const;
const HOUR = 3_600_000;
const KWH = 1000 * HOUR; // W * ms
const MAX_GAP = 5 * 60_000; // updates come every 30 s, a longer gap means suspend or a clock change

export interface EnergyMeterConfig {
	price: number; // per kWh
	standby?: { min: number; max: number }; // W
	onCompleted?: (period: Period, consumption: StoredConsumption) => void;
}

export function getKeys(ts: number): Record<Period, string> {
	const date = new Date(ts);
	const year = String(date.getFullYear());
	const month = `${year}-${String(date.getMonth() + 1).padStart(2, '0')}`;
	return { today: `${month}-${String(date.getDate()).padStart(2, '0')}`, month, year };
}

export function getDayKey(now: number, daysAgo: number): string {
	const date = new Date(now);
	return getKeys(new Date(date.getFullYear(), date.getMonth(), date.getDate() - daysAgo).getTime()).today;
}

export function getMonthKey(now: number, monthsAgo: number): string {
	const date = new Date(now);
	return getKeys(new Date(date.getFullYear(), date.getMonth() - monthsAgo).getTime()).month;
}

function startPeriod(key: string): StoredConsumption {
	return { key, energy: 0, cost: 0, standbyEnergy: 0, standbyCost: 0, hours: 0 };
}

export function round(value: number, digits: number): number {
	return Math.round(value * 10 ** digits) / 10 ** digits;
}

export function addUp(entries: Consumption[]): Consumption {
	const sum = (field: keyof Consumption, digits: number): number =>
		round(
			entries.reduce((result, entry) => result + entry[field], 0),
			digits,
		);
	return {
		energy: sum('energy', 3),
		cost: sum('cost', 2),
		standbyEnergy: sum('standbyEnergy', 3),
		standbyCost: sum('standbyCost', 2),
	};
}

function getNextMidnight(ts: number): number {
	const date = new Date(ts);
	return new Date(date.getFullYear(), date.getMonth(), date.getDate() + 1).getTime();
}

export function isStored(entry: unknown): entry is StoredConsumption {
	const { key, ...values } = (entry ?? {}) as Partial<StoredConsumption>;
	return typeof key === 'string' && FIELDS.every(field => Number.isFinite(values[field]));
}

export class EnergyMeter {
	private power: number | undefined;
	private readonly periods: Record<Period, StoredConsumption>;
	private standby: EnergyMeterConfig['standby'];
	private price: number;

	public constructor(
		private readonly config: EnergyMeterConfig,
		private lastUpdate: number,
		stored?: unknown,
	) {
		this.standby = config.standby;
		this.price = config.price;
		const entries = (stored && typeof stored === 'object' ? stored : {}) as Partial<Record<Period, unknown>>;
		const create = (period: Period): StoredConsumption => {
			const entry = entries[period];
			return isStored(entry) ? { ...entry } : startPeriod('');
		};
		this.periods = { today: create('today'), month: create('month'), year: create('year') };
		this.startPeriods(lastUpdate);
	}

	public setPower(power: number | undefined, now: number): void {
		this.advance(now);
		this.power = power;
	}

	public setPrice(price: number, now: number): void {
		this.advance(now);
		this.price = price;
	}

	public get isStandby(): boolean {
		const { power, standby } = this;
		return power !== undefined && !!standby && power >= standby.min && power <= standby.max;
	}

	public setStandby(standby: EnergyMeterConfig['standby']): void {
		this.standby = standby;
	}

	public advance(now: number): void {
		let from = this.lastUpdate;
		this.lastUpdate = now;
		if (this.power !== undefined && now > from && now - from <= MAX_GAP) {
			// split at midnight
			for (let end = getNextMidnight(from); end < now; end = getNextMidnight(from)) {
				this.add(this.power, end - from);
				from = end;
				this.startPeriods(from);
			}
			this.startPeriods(from);
			this.add(this.power, now - from);
		}
		this.startPeriods(now);
	}

	public getConsumption(): Record<Period, Consumption> {
		const { today, month, year } = this.periods;
		return { today: addUp([today]), month: addUp([month]), year: addUp([year]) };
	}

	public getStored(): Record<Period, StoredConsumption> {
		return this.periods;
	}

	private add(power: number, duration: number): void {
		// negative = generated (solar)
		const energy = (Math.max(0, power) * duration) / KWH;
		const cost = energy * this.price;
		for (const period of PERIODS) {
			const entry = this.periods[period];
			entry.energy += energy;
			entry.cost += cost;
			entry.hours = (entry.hours ?? 0) + duration / HOUR;
			if (this.isStandby) {
				entry.standbyEnergy += energy;
				entry.standbyCost += cost;
			}
		}
	}

	// Never go back to an older period: a wrong clock after a reboot would wipe the year.
	private startPeriods(ts: number): void {
		const keys = getKeys(ts);
		for (const period of PERIODS) {
			const { key, hours = 0 } = this.periods[period];
			if (keys[period] > key) {
				if (key) {
					const completed = { key, ...addUp([this.periods[period]]), hours: round(hours, 1) };
					this.config.onCompleted?.(period, completed);
				}
				this.periods[period] = startPeriod(keys[period]);
			}
		}
	}
}
