import { createProfile, DAYS_TO_LEARN, getEnergy, SLOT, type UsageDay, type UsageProfile } from './usageProfile';

type Anomaly = 'high' | 'failure';
type RecordedDay = UsageDay & { anomaly?: Anomaly };

const MAX_DAYS = 28;
const MIN_SLOTS = 230; // of 288 per day
const SLOTS_PER_HOUR = 3_600_000 / SLOT;
export const MIN_HOURS = MIN_SLOTS / SLOTS_PER_HOUR;
const MAX_GAP = SLOT; // updates come every 30 s, a longer gap means suspend or a clock change
const MAX_RESUME = 3_600_000;

function getMidnight(ts: number): number {
	return new Date(ts).setHours(0, 0, 0, 0);
}

function countKnown(values: UsageDay['values']): number {
	return values.filter(value => value !== null).length;
}

function isDay(day: unknown): day is RecordedDay {
	const { start, values } = (day ?? {}) as Partial<RecordedDay>;
	return (
		Number.isFinite(start) &&
		Array.isArray(values) &&
		values.every(value => value === null || Number.isFinite(value))
	);
}

// Records the power of a device and learns what is normal for it
export class UsageLearner {
	private readonly days: RecordedDay[];
	private today: RecordedDay;
	private power?: number;
	private slot: number;
	private slotEnergy = 0; // W * ms
	private slotDuration = 0;
	private learned?: UsageProfile;

	public constructor(
		stored: unknown,
		private lastUpdate: number,
	) {
		const recorded = Array.isArray(stored) ? stored.filter(isDay) : [];
		this.days = recorded.slice(0, -1);
		this.today = recorded.at(-1) ?? { start: getMidnight(lastUpdate), values: [] };
		this.slot = Math.floor(lastUpdate / SLOT) * SLOT;
		this.openDay(this.slot);
		this.learn();
	}

	public get profile(): UsageProfile | undefined {
		return this.learned;
	}

	public get normalDays(): number {
		return this.days.filter(day => !day.anomaly).length;
	}

	public get hoursToday(): number {
		return countKnown(this.today.values) / SLOTS_PER_HOUR;
	}

	// ends after a week, even if the device was not used often enough for a profile
	public get isLearning(): boolean {
		return !this.learned && this.normalDays < DAYS_TO_LEARN;
	}

	public setPower(power: number | undefined, now: number): void {
		this.advance(now);
		// negative = generated (solar)
		this.power = power === undefined ? undefined : Math.max(0, power);
	}

	public advance(now: number): void {
		let from = this.lastUpdate;
		this.lastUpdate = now;
		const power = now - from <= MAX_GAP ? this.power : undefined;
		if (now < this.slot || now - from > MAX_GAP) {
			this.closeSlot();
			this.slot = Math.floor(now / SLOT) * SLOT;
			this.openDay(this.slot);
			return;
		}
		while (now >= this.slot + SLOT) {
			this.add(power, this.slot + SLOT - from);
			this.closeSlot();
			this.slot += SLOT;
			from = this.slot;
			this.openDay(this.slot);
		}
		this.add(power, now - from);
	}

	// Warnings must not become normal, so these days are not learned
	public markToday(anomaly: Anomaly): void {
		if (this.today.anomaly !== 'failure') {
			this.today.anomaly = anomaly;
		}
	}

	public getEnergyToday(): number {
		return getEnergy(this.today.values);
	}

	// last values before a restart, to go on with running times and pauses
	public getRecent(now: number): { ts: number; power: number }[] {
		const recent = [this.days.at(-1), this.today].flatMap(day =>
			(day?.values ?? []).flatMap((power, index) =>
				day && power !== null ? [{ ts: day.start + index * SLOT, power }] : [],
			),
		);
		const last = recent.at(-1);
		return last && now >= last.ts && now - last.ts <= MAX_RESUME ? recent : [];
	}

	public getStored(): RecordedDay[] {
		return [...this.days, this.today];
	}

	private add(power: number | undefined, duration: number): void {
		if (power !== undefined && duration > 0) {
			this.slotEnergy += power * duration;
			this.slotDuration += duration;
		}
	}

	private closeSlot(): void {
		const index = Math.round((this.slot - this.today.start) / SLOT);
		if (this.slotDuration >= SLOT / 2 && index >= this.today.values.length) {
			while (this.today.values.length < index) {
				this.today.values.push(null);
			}
			this.today.values.push(Math.round((this.slotEnergy / this.slotDuration) * 10) / 10);
		}
		this.slotEnergy = 0;
		this.slotDuration = 0;
	}

	private openDay(ts: number): void {
		const start = getMidnight(ts);
		if (start === this.today.start) {
			return;
		}
		const { values, anomaly } = this.today;
		// a day in the future comes from a wrong clock
		if (start > this.today.start && countKnown(values) >= MIN_SLOTS) {
			// a broken device must not push the normal days out
			if (anomaly !== 'failure') {
				this.days.push(this.today);
				this.days.splice(0, this.days.length - MAX_DAYS);
			}
		}
		this.today = { start, values: [] };
		// after a week the higher consumption is the new normal
		if (this.days.length > DAYS_TO_LEARN && this.days.slice(-DAYS_TO_LEARN).every(day => day.anomaly)) {
			this.days.splice(0, this.days.length - DAYS_TO_LEARN);
			this.days.forEach(day => delete day.anomaly);
		}
		this.learn();
	}

	private learn(): void {
		this.learned = createProfile(this.days.filter(day => !day.anomaly)) ?? this.learned;
	}
}
