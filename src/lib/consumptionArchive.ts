import { isStored, type StoredConsumption } from './energyMeter';

export interface Trend {
	recent: number; // kWh per day
	before: number;
}

const MAX_DAYS = 400; // a year to compare with and the window before
const MAX_MONTHS = 60;
const DAY = 24 * 3_600_000;
const WINDOW = 28; // days, always the same number of weekends
const MIN_DAYS = 21; // in a window
const MIN_HOURS = 20; // less is not a complete day
const QUARTER = 91;
const YEAR = 364;
const MIN_FACTOR = 1.25;
const MIN_RISE = 0.1; // kWh per day

function restore(entries: unknown): StoredConsumption[] {
	return Array.isArray(entries) ? entries.filter(isStored) : [];
}

function add(entries: StoredConsumption[], entry: StoredConsumption, max: number): void {
	// after a crash the last period can be completed a second time
	if (entries.at(-1)?.key === entry.key) {
		entries.pop();
	}
	entries.push(entry);
	entries.splice(0, entries.length - max);
}

// Keeps the completed days and months of a device
export class ConsumptionArchive {
	private readonly days: StoredConsumption[];
	private readonly months: StoredConsumption[];

	public constructor(stored?: unknown) {
		const { days, months } = (stored ?? {}) as { days?: unknown; months?: unknown };
		this.days = restore(days);
		this.months = restore(months);
	}

	public addDay(day: StoredConsumption): void {
		add(this.days, day, MAX_DAYS);
	}

	public addMonth(month: StoredConsumption): void {
		add(this.months, month, MAX_MONTHS);
	}

	public getStored(): { days: StoredConsumption[]; months: StoredConsumption[] } {
		return { days: this.days, months: this.months };
	}

	public getDay(key: string): StoredConsumption | undefined {
		return this.days.find(day => day.key === key);
	}

	public getMonth(key: string): StoredConsumption | undefined {
		return this.months.find(month => month.key === key);
	}

	// today: e.g. "2026-12-28". Returns nothing if the consumption does not rise.
	public getRise(today: string): Trend | undefined {
		const recent = this.getAverage(today, 0);
		const before = this.getAverage(today, QUARTER);
		if (recent === undefined || before === undefined) {
			return undefined;
		}
		const isHigher = (reference: number): boolean =>
			recent > Math.max(MIN_FACTOR * reference, reference + MIN_RISE);
		// a freezer needs more every summer
		const lastYear = this.getAverage(today, YEAR);
		return isHigher(before) && (lastYear === undefined || isHigher(lastYear)) ? { recent, before } : undefined;
	}

	private getAverage(today: string, daysAgo: number): number | undefined {
		const end = Date.parse(today) - daysAgo * DAY;
		const days = this.days.filter(({ key, hours = 0 }) => {
			const day = Date.parse(key);
			return day < end && day >= end - WINDOW * DAY && hours >= MIN_HOURS;
		});
		return days.length >= MIN_DAYS ? days.reduce((sum, { energy }) => sum + energy, 0) / days.length : undefined;
	}
}
