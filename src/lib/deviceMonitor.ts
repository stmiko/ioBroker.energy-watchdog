import { sourceToId } from './powerSources';

export interface DeviceLimits {
	checkStandby: boolean;
	standbyMin: number; // W
	standbyMax: number; // W
	standbyMinutes: number;
	checkFailure: boolean;
	failureBelow: number; // W
	failureMinutes: number;
	checkHighPower: boolean;
	highPowerAbove: number; // W
	highPowerMinutes: number;
	longRunAbove?: number; // W
	longRunMinutes?: number;
}

export interface DeviceConfig extends DeviceLimits {
	enabled: boolean;
	name: string;
	powerId: string;
	voltageId?: string;
	currentId?: string;
	switchId?: string;
}

export interface DeviceStatus {
	standby: boolean;
	failure: boolean;
	highPower: boolean;
	longRun: boolean;
	noData: boolean;
	standbyPower: number; // W, 0 outside of standby
}

export const DEFAULT_LIMITS = {
	standbyMin: 0.5,
	standbyMax: 15,
	standbyMinutes: 120,
	failureBelow: 5,
	failureMinutes: 180,
	highPowerAbove: 2000,
	highPowerMinutes: 60,
};

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const HOURS_PER_YEAR = 8760;

export function costPerYear(watts: number, pricePerKwh: number): number {
	return Math.round((watts / 1000) * HOURS_PER_YEAR * pricePerKwh * 100) / 100;
}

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

// Names in other scripts, e.g. Cyrillic, cannot be converted to a readable ID
export function getDeviceId(name: string, powerId: string): string {
	const hasOtherScript = /[^\P{L}\p{Script=Latin}]/u.test(name);
	return (!hasOtherScript && nameToId(name)) || sourceToId(powerId);
}

function isOver(now: number, since: number | undefined, minutes: number): boolean {
	return since !== undefined && now - since >= minutes * MINUTE;
}

export class DeviceMonitor {
	private power: number | undefined;
	private lastUpdate: number;
	private standbySince: number | undefined;
	private failureSince: number | undefined;
	private highPowerSince: number | undefined;
	private longRunSince: number | undefined;
	private standbyEnergy = 0; // W * ms

	public constructor(
		private config: DeviceLimits,
		private readonly noDataHours: number,
		startedAt: number,
	) {
		this.lastUpdate = startedAt;
	}

	public setLimits(limits: Partial<DeviceLimits>): void {
		this.config = { ...this.config, ...limits };
		if (this.power !== undefined) {
			this.update(this.power, this.lastUpdate);
		}
	}

	public update(power: number, timestamp: number, since = timestamp): void {
		// the old value was valid until now
		if (this.standbySince !== undefined && this.power !== undefined) {
			this.standbyEnergy += this.power * Math.max(0, timestamp - this.lastUpdate);
		}

		const { standbyMin, standbyMax, failureBelow, highPowerAbove, longRunAbove = Infinity } = this.config;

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

		if (power > longRunAbove) {
			this.longRunSince ??= since;
		} else {
			this.longRunSince = undefined;
		}

		this.power = power;
		this.lastUpdate = timestamp;
	}

	public evaluate(now: number): DeviceStatus {
		const { checkStandby, standbyMinutes, checkHighPower, highPowerMinutes } = this.config;

		const standby = checkStandby && isOver(now, this.standbySince, standbyMinutes);
		const failure = this.isFailure(now);
		const highPower = checkHighPower && isOver(now, this.highPowerSince, highPowerMinutes);
		const longRun = isOver(now, this.longRunSince, this.config.longRunMinutes ?? Infinity);
		const noData = this.noDataHours > 0 && now - this.lastUpdate >= this.noDataHours * HOUR;

		const standbyPower = standby ? this.averageStandbyPower(now) : 0;
		return { standby, failure, highPower, longRun, noData, standbyPower };
	}

	// a device cannot run before its socket was switched on
	public isFailure(now: number, switchedOnAt = 0): boolean {
		const { checkFailure, failureMinutes } = this.config;
		return (
			checkFailure &&
			this.failureSince !== undefined &&
			isOver(now, Math.max(this.failureSince, switchedOnAt), failureMinutes)
		);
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
