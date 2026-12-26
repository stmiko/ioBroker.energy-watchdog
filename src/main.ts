/*
 * Created with @iobroker/create-adapter v4.3.0
 */

import * as utils from '@iobroker/adapter-core';
import { costPerYear, DeviceMonitor, nameToId, type DeviceConfig, type DeviceStatus } from './lib/deviceMonitor';

/** Rules are checked at this interval, because time passes even without new values */
const CHECK_INTERVAL = 30_000;

/** Factors to convert the unit of a data point to W */
const UNIT_FACTORS: Record<string, number> = { mW: 0.001, W: 1, kW: 1000 };

interface MonitoredDevice {
	/** Object ID of the device within this instance */
	id: string;
	name: string;
	powerId: string;
	/** Factor to convert values to W */
	factor: number;
	monitor: DeviceMonitor;
	/** Limit in W above which the consumption counts as unusual */
	highPowerAbove: number;
	/** Last reported status, undefined before the first evaluation */
	status?: DeviceStatus;
}

class EnergyWatchdog extends utils.Adapter {
	private devices: MonitoredDevice[] = [];

	public constructor(options: Partial<utils.AdapterOptions> = {}) {
		super({
			...options,
			name: 'energy-watchdog',
		});
		this.on('ready', this.onReady.bind(this));
		this.on('stateChange', this.onStateChange.bind(this));
		this.on('unload', this.onUnload.bind(this));
	}

	/**
	 * Is called when databases are connected and adapter received configuration.
	 */
	private async onReady(): Promise<void> {
		const configured = (this.config.devices ?? []).filter(device => device.enabled);
		const ids = new Set<string>();

		for (const entry of configured) {
			const id = nameToId(entry.name ?? '');
			if (!id || !entry.powerId) {
				this.log.warn(`Device "${entry.name}" is skipped: name or power data point is missing`);
				continue;
			}
			if (ids.has(id)) {
				this.log.warn(`Device "${entry.name}" is skipped: the name is used more than once`);
				continue;
			}
			// Reserve the ID in any case, so that the objects are kept if the source is only missing temporarily
			ids.add(id);
			await this.addDevice(`devices.${id}`, entry);
		}

		await this.removeOldDevices(ids);

		for (const powerId of new Set(this.devices.map(device => device.powerId))) {
			await this.subscribeForeignStatesAsync(powerId);
		}

		this.log.info(`Monitoring ${this.devices.length} of ${configured.length} active device(s)`);
		await this.evaluateAll();
		this.setInterval(() => this.runSafely(this.evaluateAll()), CHECK_INTERVAL);
	}

	/**
	 * Creates the objects of a device and reads its current value.
	 *
	 * @param id - Object ID within this instance
	 * @param entry - Settings of the device
	 */
	private async addDevice(id: string, entry: DeviceConfig): Promise<void> {
		const source = await this.getForeignObjectAsync(entry.powerId);
		if (source?.type !== 'state') {
			this.log.warn(`Device "${entry.name}" is skipped: data point "${entry.powerId}" does not exist`);
			return;
		}

		const unit = source.common.unit;
		if (unit && UNIT_FACTORS[unit] === undefined) {
			this.log.warn(
				`Data point "${entry.powerId}" has the unit "${unit}" instead of W. Is this really the power?`,
			);
		}

		await this.createObjects(id, entry.name);

		const config: DeviceConfig = {
			...entry,
			standbyMin: toNumber(entry.standbyMin, 0.5),
			standbyMax: toNumber(entry.standbyMax, 15),
			standbyMinutes: toNumber(entry.standbyMinutes, 120),
			failureBelow: toNumber(entry.failureBelow, 5),
			failureMinutes: toNumber(entry.failureMinutes, 180),
			// Missing in devices that were saved before this rule existed
			checkHighPower: entry.checkHighPower ?? false,
			highPowerAbove: toNumber(entry.highPowerAbove, 2000),
			highPowerMinutes: toNumber(entry.highPowerMinutes, 60),
		};
		const device: MonitoredDevice = {
			id,
			name: entry.name,
			powerId: entry.powerId,
			factor: UNIT_FACTORS[unit ?? 'W'] ?? 1,
			monitor: new DeviceMonitor(config, toNumber(this.config.noDataHours, 24), Date.now()),
			highPowerAbove: config.highPowerAbove,
		};
		this.devices.push(device);

		const state = await this.getForeignStateAsync(entry.powerId);
		if (state) {
			// "lc" is the last change: the device has had this value since then, even before the adapter was started
			await this.takeValue(device, state, state.lc);
		}
	}

	private async createObjects(id: string, name: string): Promise<void> {
		await this.extendObject(id, { type: 'device', common: { name }, native: {} });

		const indicator = (de: string, en: string): ioBroker.StateCommon => ({
			name: { de, en },
			type: 'boolean',
			role: 'indicator.alarm',
			read: true,
			write: false,
			def: false,
		});
		const value = (de: string, en: string, role: string, unit: string): ioBroker.StateCommon => ({
			name: { de, en },
			type: 'number',
			role,
			unit,
			read: true,
			write: false,
			def: 0,
		});

		const currency = this.config.currency || '€';
		const states: Record<string, ioBroker.StateCommon> = {
			power: value('Aktuelle Leistung', 'Current power', 'value.power', 'W'),
			standby: indicator('Zu lange im Standby', 'In standby for too long'),
			failure: indicator('Ausfall', 'Failure'),
			highPower: indicator('Ungewöhnlich hoher Verbrauch', 'Unusually high consumption'),
			noData: indicator('Keine neuen Messwerte', 'No new values'),
			standbyPower: value('Leistung im Standby', 'Standby power', 'value.power', 'W'),
			standbyCostPerYear: value('Standby-Kosten pro Jahr', 'Standby costs per year', 'value', currency),
		};
		for (const [key, common] of Object.entries(states)) {
			await this.extendObject(`${id}.${key}`, { type: 'state', common, native: {} });
		}
	}

	/**
	 * Deletes the objects of devices that are no longer configured.
	 *
	 * @param ids - IDs of all configured devices
	 */
	private async removeOldDevices(ids: Set<string>): Promise<void> {
		const prefix = `${this.namespace}.devices.`;
		for (const device of await this.getDevicesAsync()) {
			if (device._id.startsWith(prefix) && !ids.has(device._id.slice(prefix.length))) {
				this.log.info(`Deleting objects of removed device ${device._id}`);
				await this.delForeignObjectAsync(device._id, { recursive: true });
			}
		}
	}

	/**
	 * Is called if a subscribed state changes
	 *
	 * @param id - State ID
	 * @param state - State object
	 */
	private onStateChange(id: string, state: ioBroker.State | null | undefined): void {
		if (state) {
			this.runSafely(this.handleValue(id, state));
		}
	}

	private async handleValue(id: string, state: ioBroker.State): Promise<void> {
		for (const device of this.devices.filter(entry => entry.powerId === id)) {
			await this.takeValue(device, state);
		}
		await this.evaluateAll();
	}

	private async takeValue(device: MonitoredDevice, state: ioBroker.State, since?: number): Promise<void> {
		const raw = typeof state.val === 'string' ? parseFloat(state.val) : state.val;
		if (typeof raw !== 'number' || !Number.isFinite(raw)) {
			this.log.debug(`Ignoring value "${state.val}" of ${device.powerId}: not a number`);
			return;
		}
		const power = raw * device.factor;
		device.monitor.update(power, state.ts, since);
		await this.setStateChangedAsync(`${device.id}.power`, power, true);
	}

	/** Applies the rules to all devices and writes the results */
	private async evaluateAll(): Promise<void> {
		const now = Date.now();
		const messages: string[] = [];

		for (const device of this.devices) {
			const status = device.monitor.evaluate(now);
			const previous = device.status;
			device.status = status;

			const cost = costPerYear(status.standbyPower, toNumber(this.config.pricePerKwh, 0));
			const currency = this.config.currency || '€';
			const texts = {
				standby: `${device.name}: in standby with ${status.standbyPower} W (${cost} ${currency} per year)`,
				failure: `${device.name}: possible failure, device is not running`,
				highPower: `${device.name}: unusually high consumption, above ${device.highPowerAbove} W for too long`,
				noData: `${device.name}: no new values`,
			};

			for (const key of ['standby', 'failure', 'highPower', 'noData'] as const) {
				if (status[key]) {
					messages.push(texts[key]);
				}
				// Only log transitions, not every check
				if (status[key] && !previous?.[key]) {
					this.log.warn(texts[key]);
				} else if (!status[key] && previous?.[key]) {
					this.log.info(`${device.name}: ${key} warning cleared`);
				}
				await this.setStateChangedAsync(`${device.id}.${key}`, status[key], true);
			}
			await this.setStateChangedAsync(`${device.id}.standbyPower`, status.standbyPower, true);
			await this.setStateChangedAsync(`${device.id}.standbyCostPerYear`, cost, true);
		}

		await this.setStateChangedAsync('info.activeWarnings', messages.length, true);
		await this.setStateChangedAsync('info.messages', messages.join('\n'), true);
	}

	private runSafely(task: Promise<void>): void {
		task.catch((error: unknown) => {
			this.log.error(`Unexpected error: ${error instanceof Error ? error.message : String(error)}`);
		});
	}

	/**
	 * Is called when adapter shuts down - callback has to be called under any circumstances!
	 * The interval was created with this.setInterval and is therefore cleared by adapter-core.
	 *
	 * @param callback - Callback function
	 */
	private onUnload(callback: () => void): void {
		callback();
	}
}

/**
 * Returns the value as number or the fallback if it is empty or invalid.
 *
 * @param value - Value from the settings
 * @param fallback - Default value
 */
function toNumber(value: unknown, fallback: number): number {
	if (value === null || value === undefined || value === '') {
		return fallback;
	}
	const number = Number(value);
	return Number.isFinite(number) ? number : fallback;
}

if (require.main !== module) {
	// Export the constructor in compact mode
	module.exports = (options: Partial<utils.AdapterOptions> | undefined) => new EnergyWatchdog(options);
} else {
	// otherwise start the instance directly
	(() => new EnergyWatchdog())();
}
