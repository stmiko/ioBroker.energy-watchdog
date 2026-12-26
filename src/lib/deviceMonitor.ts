/**
 * Detection rules for a single device.
 * This file knows nothing about ioBroker, so the rules can be tested without a running system.
 */

/** Settings of one device as entered in the admin UI */
export interface DeviceConfig {
	/** Device is monitored */
	enabled: boolean;
	/** Display name */
	name: string;
	/** ID of the data point with the current power */
	powerId: string;
	/** ID of the data point with the voltage, searched automatically if empty */
	voltageId?: string;
	/** ID of the data point with the current, searched automatically if empty */
	currentId?: string;
	/** ID of the data point that switches the device, searched automatically if empty */
	switchId?: string;
	/** Standby rule is active */
	checkStandby: boolean;
	/** Below this power (W) the device counts as switched off */
	standbyMin: number;
	/** Up to this power (W) the device counts as being in standby */
	standbyMax: number;
	/** Minutes in standby until it is reported */
	standbyMinutes: number;
	/** Failure rule is active */
	checkFailure: boolean;
	/** Below this power (W) the device counts as not running */
	failureBelow: number;
	/** Minutes without running until it is reported */
	failureMinutes: number;
	/** Rule for unusually high power is active */
	checkHighPower: boolean;
	/** Above this power (W) the consumption counts as unusual */
	highPowerAbove: number;
	/** Minutes above the limit until it is reported */
	highPowerMinutes: number;
}

/** Result of an evaluation */
export interface DeviceStatus {
	/** Device has been in standby for too long */
	standby: boolean;
	/** Device has not been running for too long */
	failure: boolean;
	/** Power has been unusually high for too long */
	highPower: boolean;
	/** No new value for too long */
	noData: boolean;
	/** Average power (W) of the current standby phase, 0 outside of standby */
	standbyPower: number;
}

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const HOURS_PER_YEAR = 8760;

/**
 * Calculates what a constant power costs per year.
 *
 * @param watts - Constant power in W
 * @param pricePerKwh - Price of one kWh
 */
export function costPerYear(watts: number, pricePerKwh: number): number {
	return Math.round((watts / 1000) * HOURS_PER_YEAR * pricePerKwh * 100) / 100;
}

/**
 * Converts a name into a valid part of an object ID.
 *
 * @param name - Name entered by the user
 */
export function nameToId(name: string): string {
	return name
		.trim()
		.toLowerCase()
		.replace(/ä/g, 'ae')
		.replace(/ö/g, 'oe')
		.replace(/ü/g, 'ue')
		.replace(/ß/g, 'ss')
		.normalize('NFD')
		.replace(/[\u0300-\u036f]/g, '')
		.replace(/[^a-z0-9]+/g, '_')
		.replace(/^_+|_+$/g, '');
}

/** Remembers the course of the power of one device and applies the rules to it */
export class DeviceMonitor {
	private power: number | undefined;
	private lastUpdate: number;
	private standbySince: number | undefined;
	private failureSince: number | undefined;
	private highPowerSince: number | undefined;
	/** Energy of the current standby phase in W * ms */
	private standbyEnergy = 0;

	/**
	 * @param config - Settings of the device
	 * @param noDataHours - Hours without a value until the device is reported as silent (0 = off)
	 * @param startedAt - Time at which the monitoring starts
	 */
	public constructor(
		private readonly config: DeviceConfig,
		private readonly noDataHours: number,
		startedAt: number,
	) {
		this.lastUpdate = startedAt;
	}

	/**
	 * Takes over a new value.
	 *
	 * @param power - Power in W
	 * @param timestamp - Time of the value
	 * @param since - Time since which the device has had this value. Only needed for the first value after a start.
	 */
	public update(power: number, timestamp: number, since = timestamp): void {
		// Add up the energy with the previous value before it is replaced
		if (this.standbySince !== undefined && this.power !== undefined) {
			this.standbyEnergy += this.power * Math.max(0, timestamp - this.lastUpdate);
		}

		const { standbyMin, standbyMax, failureBelow, highPowerAbove } = this.config;

		if (power >= standbyMin && power <= standbyMax) {
			if (this.standbySince === undefined) {
				this.standbySince = since;
				this.standbyEnergy = power * Math.max(0, timestamp - since);
			}
		} else {
			this.standbySince = undefined;
			this.standbyEnergy = 0;
		}

		if (power < failureBelow) {
			this.failureSince ??= since;
		} else {
			this.failureSince = undefined;
		}

		if (power > highPowerAbove) {
			this.highPowerSince ??= since;
		} else {
			this.highPowerSince = undefined;
		}

		this.power = power;
		this.lastUpdate = timestamp;
	}

	/**
	 * Applies the rules.
	 *
	 * @param now - Current time
	 */
	public evaluate(now: number): DeviceStatus {
		const { checkStandby, standbyMinutes, checkFailure, failureMinutes, checkHighPower, highPowerMinutes } =
			this.config;

		const standby =
			checkStandby && this.standbySince !== undefined && now - this.standbySince >= standbyMinutes * MINUTE;
		const failure =
			checkFailure && this.failureSince !== undefined && now - this.failureSince >= failureMinutes * MINUTE;
		const highPower =
			checkHighPower &&
			this.highPowerSince !== undefined &&
			now - this.highPowerSince >= highPowerMinutes * MINUTE;
		const noData = this.noDataHours > 0 && now - this.lastUpdate >= this.noDataHours * HOUR;

		return { standby, failure, highPower, noData, standbyPower: standby ? this.averageStandbyPower(now) : 0 };
	}

	private averageStandbyPower(now: number): number {
		if (this.standbySince === undefined || this.power === undefined) {
			return 0;
		}
		const duration = now - this.standbySince;
		if (duration <= 0) {
			return this.power;
		}
		const energy = this.standbyEnergy + this.power * Math.max(0, now - this.lastUpdate);
		return Math.round((energy / duration) * 100) / 100;
	}
}
