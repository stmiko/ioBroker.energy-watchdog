/**
 * Calculates the consumption of a single device from its power.
 * This file knows nothing about ioBroker, so it can be tested without a running system.
 */

export const PERIODS = ['today', 'month', 'year'] as const;
export type Period = (typeof PERIODS)[number];

/** Consumption within a period */
export interface Consumption {
	/** Energy in kWh */
	energy: number;
	/** Costs of the energy with the price at the time of the consumption */
	cost: number;
	/** Part of the energy in kWh that was used in standby */
	standbyEnergy: number;
	/** Part of the costs that was caused by standby */
	standbyCost: number;
}

/** Consumption with the period it belongs to, e.g. "2026-12" */
export type StoredConsumption = Consumption & { key: string };

const FIELDS = ['energy', 'cost', 'standbyEnergy', 'standbyCost'] as const;
/** W * ms per kWh */
const KWH = 3_600_000_000;
/** The meter is updated more often. A longer gap means that the system was suspended or its clock was changed. */
const MAX_GAP = 5 * 60_000;

/** Settings of the meter */
export interface EnergyMeterConfig {
	/** Price of one kWh */
	price: number;
	/** Power range in W that counts as standby, undefined = no standby */
	standby?: { min: number; max: number };
}

/**
 * Returns the local day, month and year of a time.
 *
 * @param ts - Time
 */
function getKeys(ts: number): Record<Period, string> {
	const date = new Date(ts);
	const year = String(date.getFullYear());
	const month = `${year}-${String(date.getMonth() + 1).padStart(2, '0')}`;
	return { today: `${month}-${String(date.getDate()).padStart(2, '0')}`, month, year };
}

function getNextMidnight(ts: number): number {
	const date = new Date(ts);
	return new Date(date.getFullYear(), date.getMonth(), date.getDate() + 1).getTime();
}

function restore(stored: unknown): StoredConsumption | undefined {
	if (!stored || typeof stored !== 'object') {
		return undefined;
	}
	const entry = stored as Partial<StoredConsumption>;
	return typeof entry.key === 'string' && FIELDS.every(field => Number.isFinite(entry[field]))
		? { ...(entry as StoredConsumption) }
		: undefined;
}

/** Adds up the energy of one device. The power is valid until the next value. */
export class EnergyMeter {
	private power: number | undefined;
	private readonly periods: Record<Period, StoredConsumption>;

	/**
	 * @param config - Settings of the meter
	 * @param lastUpdate - Time at which the measurement starts
	 * @param stored - Result of getStored() before the last stop, invalid entries are ignored
	 */
	public constructor(
		private readonly config: EnergyMeterConfig,
		private lastUpdate: number,
		stored?: unknown,
	) {
		const entries = (stored && typeof stored === 'object' ? stored : {}) as Partial<Record<Period, unknown>>;
		const create = (period: Period): StoredConsumption =>
			restore(entries[period]) ?? { key: '', energy: 0, cost: 0, standbyEnergy: 0, standbyCost: 0 };
		this.periods = { today: create('today'), month: create('month'), year: create('year') };
		this.startPeriods(lastUpdate);
	}

	/**
	 * Takes over a new value.
	 *
	 * @param power - Power in W, undefined if it is not known any more
	 * @param now - Current time
	 */
	public setPower(power: number | undefined, now: number): void {
		this.advance(now);
		this.power = power;
	}

	/**
	 * Adds the energy since the last call.
	 *
	 * @param now - Current time
	 */
	public advance(now: number): void {
		let from = this.lastUpdate;
		this.lastUpdate = now;
		if (this.power !== undefined && now > from && now - from <= MAX_GAP) {
			// The energy before midnight belongs to the old day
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

	/** Returns the consumption of each period, rounded for display */
	public getConsumption(): Record<Period, Consumption> {
		const round = (entry: Consumption): Consumption => ({
			energy: Math.round(entry.energy * 1000) / 1000,
			cost: Math.round(entry.cost * 100) / 100,
			standbyEnergy: Math.round(entry.standbyEnergy * 1000) / 1000,
			standbyCost: Math.round(entry.standbyCost * 100) / 100,
		});
		const { today, month, year } = this.periods;
		return { today: round(today), month: round(month), year: round(year) };
	}

	/** Returns the exact values to save them */
	public getStored(): Record<Period, StoredConsumption> {
		return this.periods;
	}

	private add(power: number, duration: number): void {
		// Negative power is generated, e.g. by a solar system, and not consumed
		const energy = (Math.max(0, power) * duration) / KWH;
		const cost = energy * this.config.price;
		const { standby } = this.config;
		const isStandby = !!standby && power >= standby.min && power <= standby.max;
		for (const period of PERIODS) {
			const entry = this.periods[period];
			entry.energy += energy;
			entry.cost += cost;
			if (isStandby) {
				entry.standbyEnergy += energy;
				entry.standbyCost += cost;
			}
		}
	}

	/**
	 * Starts at zero if a new day, month or year has begun.
	 * A clock that is set back, e.g. during a reboot, must not delete anything.
	 *
	 * @param ts - Time
	 */
	private startPeriods(ts: number): void {
		const keys = getKeys(ts);
		for (const period of PERIODS) {
			if (keys[period] > this.periods[period].key) {
				this.periods[period] = { key: keys[period], energy: 0, cost: 0, standbyEnergy: 0, standbyCost: 0 };
			}
		}
	}
}
