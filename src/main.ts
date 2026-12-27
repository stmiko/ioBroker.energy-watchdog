/*
 * Created with @iobroker/create-adapter v4.3.0
 */

import * as utils from '@iobroker/adapter-core';
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { costPerYear, DeviceMonitor, nameToId, type DeviceConfig, type DeviceStatus } from './lib/deviceMonitor';
import { EnergyMeter, PERIODS, type Consumption, type Period } from './lib/energyMeter';
import { COMMANDS, HELP } from './lib/help';
import { createMessage, getSendError, isMessenger, NotificationTracker } from './lib/notifications';
import { PowerHistory } from './lib/powerHistory';
import { findPowerSources, getDeviceName, sourceToId, UNIT_FACTORS, type SourceObject } from './lib/powerSources';
import {
	CURRENT_FACTORS,
	findRelatedStates,
	getScopes,
	getSwitchValue,
	isOn,
	VOLTAGE_FACTORS,
	type RelatedStates,
} from './lib/relatedStates';

/** Rules are checked at this interval, because time passes even without new values */
const CHECK_INTERVAL = 30_000;
/** The recorded power is saved at this interval, so that not much is lost after a crash */
const SAVE_INTERVAL = 10 * 60_000;
/** The messaging adapter has to answer within this time */
const SEND_TIMEOUT = 60_000;

const HISTORY_FILE = 'history.json';
const CONSUMPTION_FILE = 'consumption.json';

const WARNINGS = ['standby', 'failure', 'highPower', 'noData'] as const;

/** Texts of the notifications, translated in admin/i18n */
const WARNING_LABELS: Record<(typeof WARNINGS)[number], string> = {
	standby: 'In standby for too long',
	failure: 'Possible failure',
	highPower: 'Unusually high consumption',
	noData: 'No new values',
};

/** Device as shown in the overview */
interface DeviceOverview {
	id: string;
	name: string;
	/** Power in W */
	power: number | null;
	/** Voltage in V */
	voltage: number | null;
	/** Current in A */
	current: number | null;
	on: boolean | null;
	/** Data point that switches the device and the values to write */
	switch: { id: string; onValue: ioBroker.StateValue; offValue: ioBroker.StateValue } | null;
	warnings: string[];
	/** Energy in kWh and costs */
	consumption: Record<Period, Consumption>;
}

interface MonitoredDevice {
	/** Object ID of the device within this instance */
	id: string;
	name: string;
	powerId: string;
	/** Factor to convert values to W */
	factor: number;
	monitor: DeviceMonitor;
	/** Last known power in W */
	power?: number;
	/** Below this power in W the device counts as switched off */
	offBelow: number;
	history: PowerHistory;
	meter: EnergyMeter;
	/** Voltage, current and switch of the same device */
	related: RelatedStates;
	/** Limit in W above which the consumption counts as unusual */
	highPowerAbove: number;
	/** Last reported status, undefined before the first evaluation */
	status?: DeviceStatus;
}

class EnergyWatchdog extends utils.Adapter {
	private devices: MonitoredDevice[] = [];
	/** Saved data by the ID of the data point with the power, undefined until it was read */
	private stored?: { history: Record<string, unknown>; consumption: Record<string, unknown> };
	/** All devices were added */
	private started = false;
	private readonly notifications = new NotificationTracker();
	/** A notification is being sent */
	private notifying = false;
	/** It was already logged that the messaging adapter is not running */
	private messengerMissing = false;
	/** Translates a text of admin/i18n into the language of the system */
	private translate: typeof utils.I18n.translate = String;

	public constructor(options: Partial<utils.AdapterOptions> = {}) {
		super({
			...options,
			name: 'energy-watchdog',
		});
		this.on('ready', this.onReady.bind(this));
		this.on('stateChange', this.onStateChange.bind(this));
		this.on('message', this.onMessage.bind(this));
		this.on('unload', this.onUnload.bind(this));
	}

	/**
	 * Is called when databases are connected and adapter received configuration.
	 */
	private async onReady(): Promise<void> {
		this.translate = (await utils.I18n.init(join(__dirname, '..', 'admin'), this)).translate;
		const messenger = this.config.notifyInstance;
		if (messenger && !isMessenger(messenger)) {
			this.log.warn(`Warnings are not sent: "${messenger}" is not a supported messaging adapter`);
		}

		const configured = (this.config.devices ?? []).filter(device => device.enabled);
		const ids = new Set<string>();
		this.stored = {
			history: await this.loadFile(HISTORY_FILE),
			consumption: await this.loadFile(CONSUMPTION_FILE),
		};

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

		// Devices with individual settings are not monitored a second time
		const individual = new Set((this.config.devices ?? []).map(device => device.powerId));
		const selected = (this.config.selectedPowerIds ?? []).filter(powerId => !individual.has(powerId));
		for (const powerId of new Set(selected)) {
			const id = sourceToId(powerId);
			if (ids.has(id)) {
				this.log.warn(`Data point "${powerId}" is skipped: the object ID "${id}" is already used`);
				continue;
			}
			ids.add(id);
			await this.addDevice(`devices.${id}`, await this.createDefaultConfig(powerId));
		}

		this.started = true;
		await this.removeOldDevices(ids);

		for (const powerId of new Set(this.devices.map(device => device.powerId))) {
			await this.subscribeForeignStatesAsync(powerId);
		}

		this.log.info(`Monitoring ${this.devices.length} of ${ids.size} active device(s)`);
		await this.evaluateAll();
		await this.writeConsumption();
		this.setInterval(() => {
			this.runSafely(this.evaluateAll());
			this.runSafely(this.writeConsumption());
		}, CHECK_INTERVAL);
		this.setInterval(() => this.runSafely(this.saveData()), SAVE_INTERVAL);
	}

	/**
	 * Creates the settings of a device that was only selected in the list.
	 * The failure rule stays off: only the user knows whether a device has to run all the time.
	 *
	 * @param powerId - ID of the data point with the power
	 */
	private async createDefaultConfig(powerId: string): Promise<DeviceConfig> {
		const objects = await this.getWithParents(powerId);
		return {
			enabled: true,
			name: getDeviceName(powerId, objects, await this.getLanguage()),
			powerId,
			checkStandby: true,
			standbyMin: 0.5,
			standbyMax: 15,
			standbyMinutes: 120,
			checkFailure: false,
			failureBelow: 5,
			failureMinutes: 180,
			checkHighPower: true,
			highPowerAbove: 2000,
			highPowerMinutes: 60,
		};
	}

	/**
	 * Reads an object and all its parents.
	 *
	 * @param objectId - ID of the object
	 */
	private async getWithParents(objectId: string): Promise<Record<string, SourceObject>> {
		const objects: Record<string, SourceObject> = {};
		const parts = objectId.split('.');
		for (let length = parts.length; length > 2; length--) {
			const id = parts.slice(0, length).join('.');
			const obj = await this.getForeignObjectAsync(id);
			if (obj) {
				objects[id] = obj;
			}
		}
		return objects;
	}

	/**
	 * Finds voltage, current and switch of a device. Data points selected by the user take precedence.
	 *
	 * @param entry - Settings of the device
	 */
	private async getRelatedStates(entry: DeviceConfig): Promise<RelatedStates> {
		const scopes = getScopes(entry.powerId, await this.getWithParents(entry.powerId));
		const widest = scopes.at(-1);
		const objects = widest ? await this.getForeignObjectsAsync(`${widest}.*`, 'state') : {};
		const found = findRelatedStates(entry.powerId, scopes, objects);
		return {
			voltageId: entry.voltageId || found.voltageId,
			currentId: entry.currentId || found.currentId,
			switchId: entry.switchId || found.switchId,
		};
	}

	/**
	 * Reads data that was saved before the last stop, by the ID of the data point with the power.
	 *
	 * @param file - Name of the file
	 */
	private async loadFile(file: string): Promise<Record<string, unknown>> {
		try {
			const path = join(utils.getAbsoluteInstanceDataDir(this), file);
			const stored: unknown = JSON.parse(await readFile(path, 'utf8'));
			return stored && typeof stored === 'object' ? (stored as Record<string, unknown>) : {};
		} catch (error) {
			// The file does not exist before the first stop
			this.log.debug(`${file} not loaded: ${error instanceof Error ? error.message : String(error)}`);
			return {};
		}
	}

	private async saveFile(file: string, content: Record<string, unknown>): Promise<void> {
		const directory = utils.getAbsoluteInstanceDataDir(this);
		const path = join(directory, file);
		await mkdir(directory, { recursive: true });
		// A crash while writing must not destroy the existing file
		await writeFile(`${path}.tmp`, JSON.stringify(content));
		await rename(`${path}.tmp`, path);
	}

	private async saveData(): Promise<void> {
		// Stopped before the files were read: do not overwrite them
		if (!this.stored) {
			return;
		}
		const now = Date.now();
		// The consumption of devices that are currently not monitored is kept
		const { history, consumption } = this.stored;
		for (const device of this.devices) {
			device.meter.advance(now);
			history[device.powerId] = device.history.get(now);
			consumption[device.powerId] = device.meter.getStored();
		}
		const monitored = new Set(this.devices.map(device => device.powerId));
		const currentHistory = Object.entries(history).filter(([powerId]) => monitored.has(powerId) || !this.started);
		await this.saveFile(CONSUMPTION_FILE, consumption);
		await this.saveFile(HISTORY_FILE, Object.fromEntries(currentHistory));
	}

	/**
	 * Reads a measured value and converts it.
	 *
	 * @param id - ID of the data point
	 * @param factors - Factors of the supported units
	 */
	private async readMeasurement(id: string | undefined, factors: Record<string, number>): Promise<number | null> {
		if (!id) {
			return null;
		}
		const value = toNumber((await this.getForeignStateAsync(id))?.val, NaN);
		if (!Number.isFinite(value)) {
			return null;
		}
		return value * (factors[(await this.getForeignObjectAsync(id))?.common.unit ?? ''] ?? 1);
	}

	private async getOverview(device: MonitoredDevice): Promise<DeviceOverview> {
		const { voltageId, currentId, switchId } = device.related;
		const switchObject = switchId ? await this.getForeignObjectAsync(switchId) : null;
		let on = device.power === undefined ? null : device.power >= device.offBelow;
		if (switchId && switchObject) {
			on = isOn((await this.getForeignStateAsync(switchId))?.val);
		}
		return {
			id: device.id,
			name: device.name,
			power: device.power ?? null,
			voltage: await this.readMeasurement(voltageId, VOLTAGE_FACTORS),
			current: await this.readMeasurement(currentId, CURRENT_FACTORS),
			on,
			switch:
				switchId && switchObject?.type === 'state'
					? {
							id: switchId,
							onValue: getSwitchValue(true, switchObject.common.type, switchObject.common.max),
							offValue: getSwitchValue(false, switchObject.common.type),
						}
					: null,
			warnings: WARNINGS.filter(key => device.status?.[key]),
			consumption: device.meter.getConsumption(),
		};
	}

	private async getLanguage(): Promise<ioBroker.Languages> {
		return (await this.getForeignObjectAsync('system.config'))?.common.language ?? 'en';
	}

	/**
	 * Is called when a message is sent to this instance
	 *
	 * @param obj - Message
	 */
	private onMessage(obj: ioBroker.Message): void {
		if (obj?.command) {
			this.runSafely(this.handleMessage(obj));
		}
	}

	private async handleMessage(obj: ioBroker.Message): Promise<void> {
		const respond = (answer: object): void => {
			if (obj.callback) {
				this.sendTo(obj.from, obj.command, answer, obj.callback);
			}
		};

		switch (obj.command) {
			case 'help':
				respond({ help: HELP, commands: COMMANDS });
				break;
			case 'getPowerSources':
				try {
					const objects: Record<string, SourceObject> = {};
					for (const type of ['folder', 'channel', 'device', 'state'] as const) {
						Object.assign(objects, await this.getForeignObjectsAsync('*', type));
					}
					respond(findPowerSources(objects, this.namespace, await this.getLanguage()));
				} catch (error) {
					this.log.error(
						`Cannot search for devices: ${error instanceof Error ? error.message : String(error)}`,
					);
					respond([]);
				}
				break;
			case 'getDevices':
				respond({
					language: await this.getLanguage(),
					currency: this.config.currency || '€',
					devices: await Promise.all(this.devices.map(device => this.getOverview(device))),
				});
				break;
			case 'getPowerHistory': {
				const id = (obj.message as { id?: unknown } | undefined)?.id;
				const device = this.devices.find(entry => entry.id === id);
				respond(device ? { points: device.history.get(Date.now()) } : { error: 'Unknown device' });
				break;
			}
			case 'getOverviewUrl':
				// The settings page expects a plain string
				if (obj.callback) {
					const url = `adapter/${this.name}/overview.html?instance=${this.instance}`;
					this.sendTo(obj.from, obj.command, url, obj.callback);
				}
				break;
			case 'testNotification': {
				const instance = (obj.message as { instance?: unknown } | undefined)?.instance;
				const error =
					typeof instance === 'string' && isMessenger(instance)
						? await this.sendNotification(instance, this.translate('This is a test message.'))
						: this.translate('Select a messaging adapter first');
				respond(error ? { error } : { result: this.translate('Test message sent') });
				break;
			}
			default:
				respond({ error: `Unknown command: ${obj.command}` });
		}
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
		// Warnings that were active before the start were already sent
		for (const key of WARNINGS) {
			if ((await this.getStateAsync(`${id}.${key}`))?.val === true) {
				this.notifications.addKnown(`${id}.${key}`);
			}
		}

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
			offBelow: config.standbyMin,
			history: new PowerHistory(this.stored?.history[entry.powerId]),
			meter: new EnergyMeter(
				{
					price: toNumber(this.config.pricePerKwh, 0),
					standby: config.checkStandby ? { min: config.standbyMin, max: config.standbyMax } : undefined,
				},
				Date.now(),
				this.stored?.consumption[entry.powerId],
			),
			related: await this.getRelatedStates(entry),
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

		const periods: Record<Period, ioBroker.StringOrTranslated> = {
			today: { de: 'Heute', en: 'Today' },
			month: { de: 'Dieser Monat', en: 'This month' },
			year: { de: 'Dieses Jahr', en: 'This year' },
		};
		const fields: Record<keyof Consumption, ioBroker.StateCommon> = {
			energy: value('Verbrauch', 'Consumption', 'value.energy.consumed', 'kWh'),
			cost: value('Kosten', 'Costs', 'value', currency),
			standbyEnergy: value('Verbrauch im Standby', 'Standby consumption', 'value.energy.consumed', 'kWh'),
			standbyCost: value('Kosten durch Standby', 'Standby costs', 'value', currency),
		};
		for (const period of PERIODS) {
			await this.extendObject(`${id}.${period}`, {
				type: 'channel',
				common: { name: periods[period] },
				native: {},
			});
			for (const [key, common] of Object.entries(fields)) {
				await this.extendObject(`${id}.${period}.${key}`, { type: 'state', common, native: {} });
			}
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
		device.power = power;
		device.history.add(since ?? state.ts, power);
		device.monitor.update(power, state.ts, since);
		device.meter.setPower(power, Date.now());
		await this.setStateChangedAsync(`${device.id}.power`, power, true);
	}

	/** Adds up the consumption of all devices and writes it */
	private async writeConsumption(): Promise<void> {
		for (const device of this.devices) {
			device.meter.advance(Date.now());
			const consumption = device.meter.getConsumption();
			for (const period of PERIODS) {
				for (const [key, val] of Object.entries(consumption[period])) {
					await this.setStateChangedAsync(`${device.id}.${period}.${key}`, val, true);
				}
			}
		}
	}

	/** Applies the rules to all devices and writes the results */
	private async evaluateAll(): Promise<void> {
		const now = Date.now();
		const messages: string[] = [];
		const active = new Map<string, string>();

		for (const device of this.devices) {
			const status = device.monitor.evaluate(now);
			const previous = device.status;
			device.status = status;
			if (status.noData) {
				// The last value is too old to assume that the device still uses this power
				device.meter.setPower(undefined, now);
			}

			const cost = costPerYear(status.standbyPower, toNumber(this.config.pricePerKwh, 0));
			const currency = this.config.currency || '€';
			const texts = {
				standby: `${device.name}: in standby with ${status.standbyPower} W (${cost} ${currency} per year)`,
				failure: `${device.name}: possible failure, device is not running`,
				highPower: `${device.name}: unusually high consumption, above ${device.highPowerAbove} W for too long`,
				noData: `${device.name}: no new values`,
			};

			for (const key of WARNINGS) {
				if (status[key]) {
					messages.push(texts[key]);
					active.set(`${device.id}.${key}`, this.getNotificationText(device, key, status, cost));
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
		// Not awaited: a slow messaging adapter must not delay the monitoring
		this.runSafely(this.notify(active));
	}

	private getNotificationText(
		device: MonitoredDevice,
		key: (typeof WARNINGS)[number],
		status: DeviceStatus,
		cost: number,
	): string {
		const label = this.translate(WARNING_LABELS[key]);
		switch (key) {
			case 'standby':
				return `${device.name}: ${label} (${this.translate(
					'%s W, %s per year',
					status.standbyPower,
					`${cost} ${this.config.currency || '€'}`,
				)})`;
			case 'highPower':
				return `${device.name}: ${label} (${Math.round(device.power ?? 0)} W)`;
			default:
				return `${device.name}: ${label}`;
		}
	}

	/**
	 * Sends the warnings the user does not know yet.
	 *
	 * @param active - Texts of all active warnings by "<device ID>.<warning>"
	 */
	private async notify(active: Map<string, string>): Promise<void> {
		const instance = this.config.notifyInstance;
		if (!isMessenger(instance) || this.notifying) {
			return;
		}
		const changes = this.notifications.getChanges(active.keys());
		const lines = changes.added.map(key => active.get(key) ?? key);
		if (this.config.notifyCleared) {
			for (const device of this.devices) {
				for (const key of WARNINGS.filter(entry => changes.cleared.includes(`${device.id}.${entry}`))) {
					lines.push(
						`${device.name}: ${this.translate('Warning is over: %s', this.translate(WARNING_LABELS[key]))}`,
					);
				}
			}
		}
		if (!lines.length) {
			this.notifications.confirm(changes);
			return;
		}

		this.notifying = true;
		try {
			// Both adapters start at the same time after a reboot, so the next check tries it again
			if (!(await this.isAlive(instance))) {
				if (!this.messengerMissing) {
					this.messengerMissing = true;
					this.log.warn(`${instance} is not running. Warnings are sent as soon as it was started.`);
				}
				return;
			}
			this.messengerMissing = false;
			// Confirmed before the answer: a missing answer must not send the same warning again and again
			this.notifications.confirm(changes);
			const error = await this.sendNotification(instance, lines.join('\n'));
			if (error) {
				this.log.warn(`Cannot send warnings with ${instance}: ${error}. Please check its settings and log.`);
			}
		} finally {
			this.notifying = false;
		}
	}

	private async isAlive(instance: string): Promise<boolean> {
		return (await this.getForeignStateAsync(`system.adapter.${instance}.alive`))?.val === true;
	}

	/**
	 * Sends a text with a messaging adapter and returns the error if it failed.
	 *
	 * @param instance - Instance of the messaging adapter
	 * @param text - Text to send
	 */
	private async sendNotification(instance: string, text: string): Promise<string | undefined> {
		if (!(await this.isAlive(instance))) {
			return this.translate('The messaging adapter is not running');
		}
		try {
			const message = createMessage(instance, text);
			return getSendError(await this.sendToAsync(instance, 'send', message, { timeout: SEND_TIMEOUT }));
		} catch (error) {
			return error instanceof Error ? error.message : String(error);
		}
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
		this.saveData()
			.catch((error: unknown) => {
				this.log.warn(
					`Cannot save power and consumption: ${error instanceof Error ? error.message : String(error)}`,
				);
			})
			.finally(callback);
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
