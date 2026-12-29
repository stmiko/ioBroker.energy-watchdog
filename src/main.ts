/*
 * Created with @iobroker/create-adapter v4.3.0
 */

import * as utils from '@iobroker/adapter-core';
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import {
	costPerYear,
	DEFAULT_LIMITS,
	DeviceMonitor,
	getDeviceId,
	type DeviceConfig,
	type DeviceStatus,
} from './lib/deviceMonitor';
import { ConsumptionArchive, type Trend } from './lib/consumptionArchive';
import {
	addUp,
	EnergyMeter,
	FIELDS,
	getDayKey,
	getKeys,
	getMonthKey,
	PERIODS,
	round,
	type Consumption,
	type Period,
} from './lib/energyMeter';
import { createReport } from './lib/monthlyReport';
import { COMMANDS, HELP } from './lib/help';
import { createMessage, getErrorMessage, getSendError, isMessenger, NotificationTracker } from './lib/notifications';
import { PowerHistory } from './lib/powerHistory';
import { getPriceFactor } from './lib/price';
import {
	findPowerSources,
	getDeviceName,
	hasId,
	isMeasured,
	sourceToId,
	UNIT_FACTORS,
	type PowerSource,
	type SourceObject,
} from './lib/powerSources';
import {
	CURRENT_FACTORS,
	findReachability,
	findRelatedStates,
	getScopes,
	getSwitchValue,
	isOn,
	isStillValid,
	VOLTAGE_FACTORS,
	type Reachability,
	type RelatedStates,
} from './lib/relatedStates';
import { getStateUsages } from './lib/stateUsages';
import { getCounted, getTable, getTotal, type DeviceSummary, type Total } from './lib/summary';
import { findSuggestions, describeSuggestion, type Reading, type Suggestion } from './lib/suggestions';
import { MIN_HOURS, UsageLearner } from './lib/usageLearner';
import { DAYS_TO_LEARN, getLimits, SLOT, type UsageProfile } from './lib/usageProfile';

const CHECK_INTERVAL = 30_000; // rules depend on time, so check them even without new values
const SAVE_INTERVAL = 10 * 60_000;
const REPORT_INTERVAL = 3_600_000;
const REPORT_HOUR = 8; // nobody wants a message at midnight
const SEND_TIMEOUT = 60_000;
const SEARCH_CACHE = 10_000; // the settings page asks several times in a row

const HISTORY_FILE = 'history.json';
const CONSUMPTION_FILE = 'consumption.json';
const USAGE_FILE = 'usage.json';
const ARCHIVE_FILE = 'archive.json';
const REPORT_FILE = 'report.json';
const SUGGESTIONS_FILE = 'suggestions.json';
const USAGE_SAVE_INTERVAL = 3_600_000; // the largest file

// users can rename objects
const KEEP_NAME = { preserve: { common: ['name'] } };

// until the normal use is known, a failure cannot be detected yet
const START_LIMITS = { checkStandby: true, checkFailure: false, checkHighPower: true, ...DEFAULT_LIMITS };

const PAST_PERIODS = ['yesterday', 'lastMonth'] as const;
type PastPeriod = (typeof PAST_PERIODS)[number];

const PERIOD_LABELS: Record<Period | PastPeriod, string> = {
	today: 'Today',
	month: 'This month',
	year: 'This year',
	yesterday: 'Yesterday',
	lastMonth: 'Last month',
};

const WARNINGS = ['standby', 'failure', 'highPower', 'rising', 'noData'] as const;

// keys of admin/i18n
const WARNING_LABELS: Record<(typeof WARNINGS)[number], string> = {
	standby: 'In standby for too long',
	failure: 'Possible failure',
	highPower: 'Unusually high consumption',
	rising: 'Consumption is slowly rising',
	noData: 'No new values',
};
const HIGHER_STANDBY = 'Higher standby than usual'; // as soon as the usual standby is known
const SWITCHED_OFF = 'Socket is switched off'; // instead of a failure

interface DeviceOverview {
	id: string;
	name: string;
	power: number | null; // W
	voltage: number | null; // V
	current: number | null; // A
	on: boolean | null;
	switch: { id: string; onValue: ioBroker.StateValue; offValue: ioBroker.StateValue } | null;
	warnings: string[];
	consumption: Record<Period, Consumption>;
	lastValue: number | null; // time
	learning: {
		days: number;
		needed: number;
		hoursToday: number;
		hoursNeeded: number;
		power?: number;
		energy?: number;
		standby?: { power: number; costPerYear: number };
	} | null; // null = fixed limits
}

interface MonitoredDevice {
	id: string;
	name: string;
	powerId: string;
	factor: number; // to W
	monitor: DeviceMonitor;
	power?: number; // W
	updatedAt?: number; // of the power
	offBelow: number; // W
	history: PowerHistory;
	meter: EnergyMeter;
	archive: ConsumptionArchive;
	rise?: Trend;
	related: RelatedStates;
	reachability?: Reachability;
	highPowerAbove: number; // W
	learner?: UsageLearner; // undefined = fixed limits
	profile?: UsageProfile;
	excess?: Excess; // when the high consumption was detected
	switchedOff?: boolean; // during the last failure
	status?: DeviceStatus & { rising: boolean }; // undefined until the first evaluation
}

interface LearnedValues {
	usualPower: number | null; // W, null = not known yet
	usualStandbyPower: number | null; // W, 0 = has no standby
	usualStandbyCostPerYear: number | null;
}

interface SearchResult {
	objects: Record<string, SourceObject>;
	sources: PowerSource[];
	readings: Map<string, Reading>; // only meters that have sent a value
}

type Excess = [text: string, ...values: (string | number)[]];

class EnergyWatchdog extends utils.Adapter {
	private devices: MonitoredDevice[] = [];
	// by power data point, undefined until loaded
	private stored?: Record<'history' | 'consumption' | 'usage' | 'archive', Record<string, unknown>>;
	private archiveChanged = false;
	private currentPrice = 0; // per kWh
	private priceFactor = 1;
	private usageSavedAt = Date.now();
	private started = false;
	private search?: { startedAt: number; result: Promise<SearchResult> };
	private readonly notifications = new NotificationTracker();
	private notifying = false;
	private messengerMissing = false;
	private readonly written = new Map<string, ioBroker.StateValue>(); // last values in the states
	private translate: typeof utils.I18n.translate = String;
	private translateAll: typeof utils.I18n.getTranslatedObject = key => ({ en: key });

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

	private async onReady(): Promise<void> {
		const i18n = await utils.I18n.init(join(__dirname, '..', 'admin'), this);
		this.translate = i18n.translate;
		this.translateAll = i18n.getTranslatedObject;
		const messenger = this.config.notifyInstance;
		if (messenger && !isMessenger(messenger)) {
			this.log.warn(`Warnings are not sent: "${messenger}" is not a supported messaging adapter`);
		}

		const configured = (this.config.devices ?? []).filter(device => device.enabled);
		const ids = new Set<string>();
		this.stored = {
			history: await this.loadFile(HISTORY_FILE),
			consumption: await this.loadFile(CONSUMPTION_FILE),
			usage: await this.loadFile(USAGE_FILE),
			archive: await this.loadFile(ARCHIVE_FILE),
		};
		await this.loadPrice();

		for (const entry of configured) {
			if (!entry.name?.trim() || !entry.powerId) {
				this.log.warn(`Device "${entry.name}" is skipped: name or power data point is missing`);
				continue;
			}
			const id = getDeviceId(entry.name, entry.powerId);
			if (hasId(ids, id)) {
				this.log.warn(`Device "${entry.name}" is skipped: the object ID "${id}" is already used`);
				continue;
			}
			// keep the objects even if the source is missing for now
			ids.add(id);
			const isAutomatic = !entry.checkStandby && !entry.checkFailure && !entry.checkHighPower;
			await this.addDevice(`devices.${id}`, isAutomatic ? { ...entry, ...START_LIMITS } : entry, isAutomatic);
		}

		// individual settings win over the simple list
		const individual = new Set((this.config.devices ?? []).map(device => device.powerId));
		const selected = (this.config.selectedPowerIds ?? []).filter(powerId => !individual.has(powerId));
		for (const powerId of new Set(selected)) {
			const id = sourceToId(powerId);
			if (hasId(ids, id)) {
				this.log.warn(`Data point "${powerId}" is skipped: the object ID "${id}" is already used`);
				continue;
			}
			ids.add(id);
			await this.addDevice(`devices.${id}`, await this.createDefaultConfig(powerId), true);
		}

		await this.extendObject(
			'total',
			{ type: 'folder', common: { name: this.translateAll('Total') }, native: {} },
			KEEP_NAME,
		);
		await this.createStates('total', { power: this.getNumberState('Current power', 'value.power', 'W') });
		await this.createConsumption('total');

		this.started = true;
		await this.removeOldDevices(ids);

		for (const powerId of new Set(this.devices.map(device => device.powerId))) {
			await this.subscribeForeignStatesAsync(powerId);
		}

		if (this.config.priceId) {
			await this.subscribeForeignStatesAsync(this.config.priceId);
		}

		this.log.info(`Monitoring ${this.devices.length} of ${ids.size} active device(s)`);
		await this.evaluateAll();
		await this.writeConsumption();
		this.setInterval(() => {
			this.runSafely(this.evaluateAll());
			this.runSafely(this.writeConsumption());
		}, CHECK_INTERVAL);
		this.setInterval(() => this.runSafely(this.saveData(false)), SAVE_INTERVAL);
		const report = (): void => {
			this.runSafely(this.reportNewDevices());
			this.runSafely(this.reportMonth());
		};
		report();
		this.setInterval(report, REPORT_INTERVAL);
	}

	private async createDefaultConfig(powerId: string): Promise<DeviceConfig> {
		const objects = await this.getWithParents(powerId);
		return {
			enabled: true,
			name: getDeviceName(powerId, objects, await this.getLanguage()),
			powerId,
			...START_LIMITS,
		};
	}

	private async loadPrice(): Promise<void> {
		this.currentPrice = this.price;
		const { priceId } = this.config;
		if (!priceId) {
			return;
		}
		const source = await this.getForeignObjectAsync(priceId);
		const state = await this.getForeignStateAsync(priceId);
		this.priceFactor = getPriceFactor(source?.common.unit);
		if (!state || !this.updatePrice(state)) {
			this.log.warn(
				`Data point "${priceId}" has no price yet. ${this.price} ${this.currency} per kWh is used until it sends one.`,
			);
		}
	}

	private updatePrice(state: ioBroker.State): boolean {
		const price = isMeasured(this.config.priceId, state) ? parseValue(state.val) : undefined;
		if (price === undefined) {
			return false;
		}
		this.currentPrice = price * this.priceFactor;
		for (const device of this.devices) {
			device.meter.setPrice(this.currentPrice, Date.now());
		}
		this.log.debug(`Price is now ${this.currentPrice} ${this.currency} per kWh`);
		return true;
	}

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

	// manually selected data points win
	private async getRelated(entry: DeviceConfig): Promise<Pick<MonitoredDevice, 'related' | 'reachability'>> {
		const parents = await this.getWithParents(entry.powerId);
		const scopes = getScopes(entry.powerId, parents);
		const widest = scopes.at(-1);
		const objects = widest ? await this.getForeignObjectsAsync(`${widest}.*`, 'state') : {};
		const found = findRelatedStates(entry.powerId, scopes, objects);
		return {
			related: {
				voltageId: entry.voltageId || found.voltageId,
				currentId: entry.currentId || found.currentId,
				switchId: entry.switchId || found.switchId,
			},
			reachability: findReachability(scopes, parents, objects),
		};
	}

	private async loadFile(file: string): Promise<Record<string, unknown>> {
		try {
			const path = join(utils.getAbsoluteInstanceDataDir(this), file);
			const stored: unknown = JSON.parse(await readFile(path, 'utf8'));
			return stored && typeof stored === 'object' ? (stored as Record<string, unknown>) : {};
		} catch (error) {
			// normal on the first start
			this.log.debug(`${file} not loaded: ${getErrorMessage(error)}`);
			return {};
		}
	}

	private async saveFile(file: string, content: Record<string, unknown>): Promise<void> {
		const directory = utils.getAbsoluteInstanceDataDir(this);
		const path = join(directory, file);
		await mkdir(directory, { recursive: true });
		// rename is atomic, a crash must not kill the old file
		await writeFile(`${path}.tmp`, JSON.stringify(content));
		await rename(`${path}.tmp`, path);
	}

	private async saveData(withUsage: boolean): Promise<void> {
		// stopped before loading, do not overwrite the files
		if (!this.stored) {
			return;
		}
		const now = Date.now();
		// keep the consumption of devices that are not monitored right now
		const { history, consumption, usage, archive } = this.stored;
		for (const device of this.devices) {
			device.meter.advance(now);
			history[device.powerId] = device.history.get(now);
			consumption[device.powerId] = device.meter.getStored();
			archive[device.powerId] = device.archive.getStored();
			if (device.learner) {
				usage[device.powerId] = device.learner.getStored();
			}
		}
		const monitored = new Set(this.devices.map(device => device.powerId));
		const getCurrent = (entries: Record<string, unknown>): Record<string, unknown> =>
			Object.fromEntries(Object.entries(entries).filter(([powerId]) => monitored.has(powerId) || !this.started));
		// first, otherwise a crash before the next file would lose the completed day
		if (this.archiveChanged) {
			await this.saveFile(ARCHIVE_FILE, archive);
			this.archiveChanged = false;
		}
		await this.saveFile(CONSUMPTION_FILE, consumption);
		await this.saveFile(HISTORY_FILE, getCurrent(history));
		if (withUsage || now - this.usageSavedAt >= USAGE_SAVE_INTERVAL) {
			this.usageSavedAt = now;
			await this.saveFile(USAGE_FILE, getCurrent(usage));
		}
	}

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
			lastValue: device.updatedAt ?? null,
			learning: device.learner
				? {
						days: device.learner.normalDays,
						needed: DAYS_TO_LEARN,
						hoursToday: device.learner.hoursToday,
						hoursNeeded: MIN_HOURS,
						power: device.profile?.power,
						energy: device.profile?.energy,
						standby: this.getUsualStandby(device.profile),
					}
				: null,
		};
	}

	private getUsualStandby(profile: UsageProfile | undefined): { power: number; costPerYear: number } | undefined {
		const { standbyPower, standbyEnergy } = profile ?? {};
		return standbyPower && standbyEnergy
			? { power: standbyPower, costPerYear: standbyEnergy * 365 * this.price }
			: undefined;
	}

	private searchSources(): Promise<SearchResult> {
		const now = Date.now();
		if (!this.search || now - this.search.startedAt > SEARCH_CACHE) {
			this.search = { startedAt: now, result: this.readSources() };
		}
		return this.search.result;
	}

	private async readSources(): Promise<SearchResult> {
		const objects: Record<string, SourceObject> = {};
		for (const type of ['folder', 'channel', 'device', 'state'] as const) {
			Object.assign(objects, await this.getForeignObjectsAsync('*', type));
		}
		const sources = findPowerSources(objects, this.namespace, await this.getLanguage());
		const readings = new Map<string, Reading>();
		for (const { value: id } of sources) {
			const state = await this.getForeignStateAsync(id);
			const power = state && isMeasured(id, state) ? parseValue(state.val) : undefined;
			if (state && power !== undefined) {
				const factor = UNIT_FACTORS[objects[id].common?.unit ?? 'W'] ?? 1;
				readings.set(id, { power: power * factor, updatedAt: state.ts });
			}
		}
		return { objects, sources, readings };
	}

	// known: comma separated IDs from the settings page, they may not be saved yet
	private async getSuggestions(message: ioBroker.MessagePayload): Promise<Suggestion[]> {
		const known = (message as { known?: unknown } | undefined)?.known;
		const ids = typeof known === 'string' ? known.split(',') : this.getConfiguredIds();
		const { objects, sources, readings } = await this.searchSources();
		return findSuggestions(sources, objects, readings, ids);
	}

	private async reportMonth(): Promise<void> {
		const instance = this.config.notifyInstance;
		if (!this.config.monthlyReport || !isMessenger(instance)) {
			return;
		}
		const now = Date.now();
		const lastMonth = getMonthKey(now, 1);
		const { month } = await this.loadFile(REPORT_FILE);
		if (month === lastMonth) {
			return;
		}
		// not right after switching it on, only when the next month is over
		if (month) {
			if (new Date(now).getHours() < REPORT_HOUR || !(await this.isAlive(instance))) {
				return;
			}
			const devices = this.getCountedDevices().map(({ name, archive }) => ({
				name,
				current: archive.getMonth(lastMonth),
				before: archive.getMonth(getMonthKey(now, 2)),
			}));
			const language = await this.getLanguage();
			const report = createReport(devices, { language, currency: this.currency, translate: this.translate });
			if (report) {
				await this.sendOrWarn(instance, report);
			}
		}
		await this.saveFile(REPORT_FILE, { month: lastMonth });
	}

	private getConfiguredIds(): string[] {
		return [
			...(this.config.selectedPowerIds ?? []),
			...(this.config.devices ?? []).map(({ powerId }) => powerId),
			...(this.config.ignoredPowerIds ?? []),
		];
	}

	// Each device only once. Devices that existed before the first search are only shown in the settings.
	private async reportNewDevices(): Promise<void> {
		const { known } = await this.loadFile(SUGGESTIONS_FILE);
		const reported = new Set<unknown>(Array.isArray(known) ? known : []);
		const suggestions = await this.getSuggestions(undefined);
		const added = Array.isArray(known) ? suggestions.filter(({ powerId }) => !reported.has(powerId)) : [];
		const instance = this.config.notifyInstance;
		if (added.length && isMessenger(instance)) {
			// the next search tries again
			if (!(await this.isAlive(instance))) {
				return;
			}
			const lines = added.map(({ name, power }) =>
				this.translate(
					'New device found: %s. You can add it in the settings.',
					`${name} (${Math.round(power * 10) / 10} W)`,
				),
			);
			await this.sendOrWarn(instance, lines.join('\n'));
		}
		for (const { name, powerId } of added) {
			this.log.info(`New device found: ${name} (${powerId}). It can be added in the settings.`);
		}
		const ids = [...suggestions.map(({ powerId }) => powerId), ...this.getConfiguredIds()];
		if (!Array.isArray(known) || ids.some(id => !reported.has(id))) {
			await this.saveFile(SUGGESTIONS_FILE, { known: [...new Set([...reported, ...ids])] });
		}
	}

	private get currency(): string {
		return this.config.currency || '€';
	}

	// also the average for costs per year, a changing price says nothing about a whole year
	private get price(): number {
		return toNumber(this.config.pricePerKwh, 0);
	}

	private async getLanguage(): Promise<ioBroker.Languages> {
		// empty until the setup wizard of ioBroker is finished
		return (await this.getForeignObjectAsync('system.config'))?.common.language || 'en';
	}

	private onMessage(obj: ioBroker.Message): void {
		if (obj?.command) {
			this.handleMessage(obj).catch((error: unknown) => {
				this.log.error(`Cannot answer "${obj.command}": ${getErrorMessage(error)}`);
				if (obj.callback) {
					this.sendTo(obj.from, obj.command, { error: getErrorMessage(error) }, obj.callback);
				}
			});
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
					const { sources, readings } = await this.searchSources();
					// hide meters that never sent anything, but keep the ones already selected
					respond(
						sources.filter(
							({ value }) => readings.has(value) || this.config.selectedPowerIds?.includes(value),
						),
					);
				} catch (error) {
					this.log.error(`Cannot search for devices: ${getErrorMessage(error)}`);
					respond([]);
				}
				break;
			case 'getSuggestions': {
				const language = await this.getLanguage();
				const suggestions = await this.getSuggestions(obj.message);
				respond({
					suggestions: suggestions.map(suggestion => ({
						...suggestion,
						...describeSuggestion(suggestion, this.translate, language, Date.now()),
					})),
					labels: {
						monitor: this.translate('Monitor'),
						ignore: this.translate('Ignore'),
						monitorAll: this.translate('Monitor all'),
						empty: this.translate('No other suitable devices found'),
					},
				});
				break;
			}
			case 'getIgnorableSources': {
				const suggested = new Set((await this.getSuggestions(obj.message)).map(({ powerId }) => powerId));
				const { sources } = await this.searchSources();
				respond(sources.filter(({ value }) => suggested.has(value)));
				break;
			}
			case 'getDevices':
				respond({
					language: await this.getLanguage(),
					currency: this.currency,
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
				// iframeSendTo wants a plain string
				if (obj.callback) {
					const url = `adapter/${this.name}/overview.html?instance=${this.instance}`;
					this.sendTo(obj.from, obj.command, url, obj.callback);
				}
				break;
			case 'getStateUsages':
				respond(this.getStateUsages(obj.message as ioBroker.StateUsagesRequest | undefined));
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

	private getStateUsages(request: ioBroker.StateUsagesRequest | undefined): ioBroker.StateUsagesAnswer {
		const selected = (this.config.selectedPowerIds ?? []).map(powerId => ({
			enabled: true,
			name: this.devices.find(device => device.powerId === powerId)?.name ?? powerId,
			powerId,
		}));
		const price = { enabled: true, name: 'Price per kWh', powerId: this.config.priceId };
		return getStateUsages(this.namespace, [...(this.config.devices ?? []), ...selected, price], request?.ids);
	}

	private async addDevice(id: string, entry: DeviceConfig, isAutomatic: boolean): Promise<void> {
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
		// already sent before the restart
		for (const key of WARNINGS) {
			if ((await this.getStateAsync(`${id}.${key}`))?.val === true) {
				this.notifications.addKnown(`${id}.${key}`);
			}
		}

		const config: DeviceConfig = {
			...entry,
			checkHighPower: entry.checkHighPower ?? false, // not in old configs
		};
		for (const key of Object.keys(DEFAULT_LIMITS) as (keyof typeof DEFAULT_LIMITS)[]) {
			config[key] = toNumber(entry[key], DEFAULT_LIMITS[key]);
		}
		const archive = new ConsumptionArchive(this.stored?.archive[entry.powerId]);
		const device: MonitoredDevice = {
			id,
			name: entry.name,
			powerId: entry.powerId,
			factor: UNIT_FACTORS[unit ?? 'W'] ?? 1,
			monitor: new DeviceMonitor(config, toNumber(this.config.noDataHours, 24), Date.now()),
			highPowerAbove: config.highPowerAbove,
			offBelow: config.standbyMin,
			history: new PowerHistory(this.stored?.history[entry.powerId]),
			archive,
			meter: new EnergyMeter(
				{
					price: this.currentPrice,
					onCompleted: (period, consumption) => {
						if (period === 'today') {
							archive.addDay(consumption);
						} else if (period === 'month') {
							archive.addMonth(consumption);
						}
						this.archiveChanged = true;
					},
					standby: config.checkStandby ? { min: config.standbyMin, max: config.standbyMax } : undefined,
				},
				Date.now(),
				this.stored?.consumption[entry.powerId],
			),
			...(await this.getRelated(entry)),
		};
		if (isAutomatic) {
			const now = Date.now();
			device.learner = new UsageLearner(this.stored?.usage[entry.powerId], now);
			this.applyProfile(device);
			for (const { ts, power } of device.learner.getRecent(now)) {
				device.monitor.update(power, Math.min(ts + SLOT, now), ts);
			}
		}
		this.devices.push(device);

		const state = await this.getForeignStateAsync(entry.powerId);
		if (state && isMeasured(entry.powerId, state)) {
			// lc: the value was already valid before we started
			await this.takeValue(device, state, state.lc);
		}
	}

	private applyProfile(device: MonitoredDevice): void {
		if (!device.learner) {
			return;
		}
		const { profile, isLearning } = device.learner;
		if (!profile) {
			// nobody knows yet if a long standby is normal
			device.monitor.setLimits({ checkStandby: !isLearning });
			return;
		}
		if (profile === device.profile) {
			return;
		}
		device.profile = profile;
		device.monitor.setLimits(getLimits(profile));
		device.meter.setStandby(profile.standbyMax ? { min: device.offBelow, max: profile.standbyMax } : undefined);
		this.log.debug(`${device.name}: learned ${JSON.stringify(profile)}`);
	}

	private async createObjects(id: string, name: string): Promise<void> {
		await this.extendObject(id, { type: 'device', common: { name }, native: {} }, KEEP_NAME);

		const indicator = (name: string): ioBroker.StateCommon => ({
			name: this.translateAll(name),
			type: 'boolean',
			role: 'indicator.alarm',
			read: true,
			write: false,
			def: false,
		});
		// null until the normal use is known
		const learned = (name: string, role: string, unit: string): ioBroker.StateCommon => ({
			...this.getNumberState(name, role, unit),
			def: null,
		});

		const states: Record<string, ioBroker.StateCommon> = {
			status: {
				name: this.translateAll('Status'),
				type: 'string',
				role: 'text',
				read: true,
				write: false,
				def: '',
			},
			power: this.getNumberState('Current power', 'value.power', 'W'),
			lastValue: {
				name: this.translateAll('Time of the last value'),
				type: 'number',
				role: 'value.time',
				read: true,
				write: false,
			},
			standby: indicator(WARNING_LABELS.standby),
			failure: indicator(WARNING_LABELS.failure),
			highPower: indicator(WARNING_LABELS.highPower),
			rising: indicator(WARNING_LABELS.rising),
			noData: indicator(WARNING_LABELS.noData),
			standbyPower: this.getNumberState('Standby power', 'value.power', 'W'),
			standbyCostPerYear: this.getNumberState('Standby costs per year', 'value', this.currency),
			usualPower: learned('Usual power', 'value.power', 'W'),
			usualStandbyPower: learned('Usual standby power', 'value.power', 'W'),
			usualStandbyCostPerYear: learned('Usual standby costs per year', 'value', this.currency),
		};
		await this.createStates(id, states);
		await this.createConsumption(id);
	}

	private getNumberState(name: string, role: string, unit: string): ioBroker.StateCommon {
		return { name: this.translateAll(name), type: 'number', role, unit, read: true, write: false, def: 0 };
	}

	private async createConsumption(id: string): Promise<void> {
		const fields: Record<keyof Consumption, ioBroker.StateCommon> = {
			energy: this.getNumberState('Consumption', 'value.energy.consumed', 'kWh'),
			cost: this.getNumberState('Costs', 'value', this.currency),
			standbyEnergy: this.getNumberState('Standby consumption', 'value.energy.consumed', 'kWh'),
			standbyCost: this.getNumberState('Standby costs', 'value', this.currency),
		};
		for (const period of [...PERIODS, ...PAST_PERIODS]) {
			const name = this.translateAll(PERIOD_LABELS[period]);
			await this.extendObject(`${id}.${period}`, { type: 'channel', common: { name }, native: {} }, KEEP_NAME);
			await this.createStates(`${id}.${period}`, fields);
		}
	}

	private async createStates(parent: string, states: Record<string, ioBroker.StateCommon>): Promise<void> {
		for (const [key, common] of Object.entries(states)) {
			await this.extendObject(`${parent}.${key}`, { type: 'state', common, native: {} }, KEEP_NAME);
		}
	}

	private async removeOldDevices(ids: Set<string>): Promise<void> {
		const prefix = `${this.namespace}.devices.`;
		for (const device of await this.getDevicesAsync()) {
			if (!device._id.startsWith(prefix) || ids.has(device._id.slice(prefix.length))) {
				continue;
			}
			if (await this.hasCustomSettings(device._id)) {
				this.log.warn(
					`Objects of removed device ${device._id} are kept, they have custom settings, e.g. history. Delete them by hand if they are not needed.`,
				);
				for (const key of WARNINGS) {
					await this.setStateChangedAsync(`${device._id}.${key}`, false, true);
				}
				continue;
			}
			this.log.info(`Deleting objects of removed device ${device._id}`);
			await this.delObjectAsync(device._id, { recursive: true });
		}
	}

	private async hasCustomSettings(id: string): Promise<boolean> {
		const states = await this.getForeignObjectsAsync(`${id}.*`, 'state');
		return Object.values(states).some(({ common }) => Object.values(common.custom ?? {}).some(Boolean));
	}

	private onStateChange(id: string, state: ioBroker.State | null | undefined): void {
		if (state && id === this.config.priceId) {
			this.updatePrice(state);
		}
		if (state && isMeasured(id, state)) {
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
		const raw = parseValue(state.val);
		if (raw === undefined) {
			this.log.debug(`Ignoring value "${state.val}" of ${device.powerId}: not a number`);
			return;
		}
		const power = raw * device.factor;
		device.power = power;
		device.updatedAt = state.ts;
		device.history.add(since ?? state.ts, power);
		device.monitor.update(power, state.ts, since);
		device.meter.setPower(power, Date.now());
		device.learner?.setPower(power, Date.now());
		await this.writeState(`${device.id}.power`, power);
	}

	private async writeConsumption(): Promise<void> {
		for (const device of this.devices) {
			device.meter.advance(Date.now());
			await this.writePeriods(device.id, device.meter.getConsumption());
			await this.writePeriods(device.id, this.getPast([device]));
			if (device.updatedAt) {
				await this.writeState(`${device.id}.lastValue`, device.updatedAt);
			}
		}
		await this.writePeriods('total', this.getTotal().consumption);
		await this.writePeriods('total', this.getPast(this.getCountedDevices()));
		await this.writeState('info.devicesJson', getTable(this.getSummaries()));
	}

	private async writePeriods(id: string, periods: Record<string, Consumption | undefined>): Promise<void> {
		for (const [period, consumption] of Object.entries(periods)) {
			for (const field of FIELDS) {
				await this.writeState(`${id}.${period}.${field}`, consumption?.[field] ?? null);
			}
		}
	}

	// undefined = not recorded
	private getPast(devices: MonitoredDevice[]): Record<PastPeriod, Consumption | undefined> {
		const now = Date.now();
		const sum = (entries: (Consumption | undefined)[]): Consumption | undefined => {
			const recorded = entries.filter(entry => entry !== undefined);
			return recorded.length ? addUp(recorded) : undefined;
		};
		return {
			yesterday: sum(devices.map(({ archive }) => archive.getDay(getDayKey(now, 1)))),
			lastMonth: sum(devices.map(({ archive }) => archive.getMonth(getMonthKey(now, 1)))),
		};
	}

	private getCountedDevices(): MonitoredDevice[] {
		return getCounted(this.devices, this.config.excludedPowerIds ?? []);
	}

	// spares the database access if nothing has changed
	private async writeState(id: string, val: ioBroker.StateValue): Promise<void> {
		if (this.written.get(id) !== val) {
			// q: the default value is marked as a substitute, even if the real value is the same
			await this.setStateChangedAsync(id, { val, ack: true, q: 0 });
			this.written.set(id, val);
		}
	}

	private getTotal(): Total {
		return getTotal(this.getSummaries(), this.config.excludedPowerIds ?? []);
	}

	private getSummaries(): DeviceSummary[] {
		return this.devices.map(device => ({
			powerId: device.powerId,
			name: device.name,
			status: this.getStatusText(device),
			power: device.status?.noData ? undefined : device.power,
			hasWarning: WARNINGS.some(key => device.status?.[key]),
			standbyCostPerYear: this.getLearnedValues(device).usualStandbyCostPerYear,
			consumption: device.meter.getConsumption(),
		}));
	}

	private getStatusText(device: MonitoredDevice): string {
		const { learner, meter, offBelow, power, status } = device;
		// the first one is enough here, the others have their own states
		const warning = WARNINGS.find(key => status?.[key]);
		if (warning) {
			return this.getLabel(device, warning);
		}
		let text = 'In use';
		if (power === undefined) {
			text = 'Unknown';
		} else if (Math.abs(power) < offBelow) {
			text = 'Off';
		} else if (meter.isStandby) {
			text = 'Standby';
		}
		return learner?.isLearning
			? `${this.translate(text)} (${this.translate('learning %s', `${learner.normalDays}/${DAYS_TO_LEARN}`)})`
			: this.translate(text);
	}

	private getLearnedValues({ profile }: MonitoredDevice): LearnedValues {
		const standby = this.getUsualStandby(profile);
		return {
			usualPower: profile?.power ?? null,
			usualStandbyPower: profile ? (standby?.power ?? 0) : null,
			usualStandbyCostPerYear: profile ? round(standby?.costPerYear ?? 0, 2) : null,
		};
	}

	private async evaluateAll(): Promise<void> {
		const now = Date.now();
		const messages: string[] = [];
		const active = new Map<string, string>();

		for (const device of this.devices) {
			device.learner?.advance(now);
			this.applyProfile(device);
			// other devices need more simply because they are used more
			device.rise = device.profile?.failureMinutes ? device.archive.getRise(getKeys(now).today) : undefined;
			const status = { ...device.monitor.evaluate(now), rising: !!device.rise };
			if (status.failure) {
				await this.checkSwitch(device, status, now);
			}
			if (status.noData && (await this.isUnchanged(device, now))) {
				status.noData = false;
			}
			const previous = device.status;
			const excess = this.getExcess(device, status);
			status.highPower = !!excess;
			device.excess = excess && (device.excess ?? excess);
			if (device.profile && (status.failure || status.highPower || status.standby)) {
				device.learner?.markToday(status.failure ? 'failure' : 'high');
			}
			device.status = status;
			if (status.noData) {
				// too old to keep counting
				device.meter.setPower(undefined, now);
				device.learner?.setPower(undefined, now);
			} else if (previous?.noData) {
				// reachable again, maybe without a new value
				device.meter.setPower(device.power, now);
				device.learner?.setPower(device.power, now);
			}

			const cost = costPerYear(status.standbyPower, this.price);
			const texts = {
				standby: `${device.name}: ${device.profile ? 'higher standby than usual' : 'in standby'} with ${status.standbyPower} W (${cost} ${this.currency} per year)`,
				failure: `${device.name}: ${device.switchedOff ? 'socket is switched off' : 'possible failure, device is not running'}`,
				highPower: `${device.name}: unusually high consumption, ${formatText(...(device.excess ?? ['']))}`,
				rising: `${device.name}: consumption is slowly rising, ${formatText(...getRiseText(device.rise))}`,
				noData: `${device.name}: no new values`,
			};

			for (const key of WARNINGS) {
				if (status[key]) {
					messages.push(texts[key]);
					active.set(`${device.id}.${key}`, this.getNotificationText(device, key, status, cost));
				}
				if (status[key] && !previous?.[key]) {
					this.log.warn(texts[key]);
				} else if (!status[key] && previous?.[key]) {
					this.log.info(`${device.name}: ${key} warning cleared`);
				}
				await this.writeState(`${device.id}.${key}`, status[key]);
			}
			await this.writeState(`${device.id}.standbyPower`, status.standbyPower);
			await this.writeState(`${device.id}.standbyCostPerYear`, cost);
			await this.writeState(`${device.id}.status`, this.getStatusText(device));
			for (const [key, val] of Object.entries(this.getLearnedValues(device))) {
				await this.writeState(`${device.id}.${key}`, val);
			}
		}

		await this.writeState('info.activeWarnings', messages.length);
		await this.writeState('info.messages', messages.join('\n'));
		await this.writeState('info.localMessages', [...active.values()].join('\n'));
		await this.writeState('total.power', this.getTotal().power);
		// no await, a slow messenger must not block the checks
		this.runSafely(this.notify(active));
	}

	private getExcess(device: MonitoredDevice, status: DeviceStatus): Excess | undefined {
		const { profile, learner } = device;
		if (!profile || !learner) {
			return status.highPower ? ['above %s W for too long', device.highPowerAbove] : undefined;
		}
		if (status.highPower) {
			return ['%s W, usually up to %s W', Math.round(device.power ?? 0), Math.round(profile.power)];
		}
		if (status.longRun) {
			const hours = [profile.runLimit ?? 0, profile.runMinutes].map(minutes => (minutes / 60).toFixed(1));
			return ['running for more than %s h, usually up to %s h', ...hours];
		}
		const energy = learner.getEnergyToday();
		return energy > profile.energyLimit
			? ['%s kWh today, usually up to %s kWh', energy.toFixed(2), profile.energy.toFixed(2)]
			: undefined;
	}

	// some meters only send changes, then an old value is still valid
	private async isUnchanged(device: MonitoredDevice, now: number): Promise<boolean> {
		const { reachability, related, power = 0, updatedAt = 0, offBelow } = device;
		if (!reachability) {
			return false;
		}
		const switchState = related.switchId ? await this.getForeignStateAsync(related.switchId) : null;
		if (!isStillValid({ isRunning: Math.abs(power) >= offBelow, updatedAt }, switchState, now)) {
			return false;
		}
		const { id, onlineValue } = reachability;
		const instance = id.split('.').slice(0, 2).join('.');
		const [state, alive, connection] = await Promise.all(
			[id, `system.adapter.${instance}.alive`, `${instance}.info.connection`].map(entry =>
				this.getForeignStateAsync(entry),
			),
		);
		// a stopped adapter does not update the state anymore
		return isOn(state?.val) === onlineValue && isOn(alive?.val) !== false && isOn(connection?.val) !== false;
	}

	private async checkSwitch(device: MonitoredDevice, status: DeviceStatus, now: number): Promise<void> {
		const { switchId } = device.related;
		const state = switchId ? await this.getForeignStateAsync(switchId) : null;
		const on = isOn(state?.val);
		status.failure = device.monitor.isFailure(now, on ? state?.lc : undefined);
		// the message that the warning is over still needs the old reason
		if (status.failure) {
			device.switchedOff = on === false;
		}
	}

	private getLabel(device: MonitoredDevice, key: (typeof WARNINGS)[number]): string {
		if (key === 'standby' && device.profile) {
			return this.translate(HIGHER_STANDBY);
		}
		return this.translate(key === 'failure' && device.switchedOff ? SWITCHED_OFF : WARNING_LABELS[key]);
	}

	private getNotificationText(
		device: MonitoredDevice,
		key: (typeof WARNINGS)[number],
		status: DeviceStatus,
		cost: number,
	): string {
		const label = this.getLabel(device, key);
		switch (key) {
			case 'standby':
				return `${device.name}: ${label} (${this.translate(
					'%s W, %s per year',
					status.standbyPower,
					`${cost} ${this.currency}`,
				)})`;
			case 'highPower':
				return `${device.name}: ${label} (${
					device.profile && device.excess
						? this.translate(...device.excess)
						: `${Math.round(device.power ?? 0)} W`
				})`;
			case 'rising':
				return `${device.name}: ${label} (${this.translate(...getRiseText(device.rise))})`;
			default:
				return `${device.name}: ${label}`;
		}
	}

	// active: texts by "<device id>.<warning>"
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
					lines.push(`${device.name}: ${this.translate('Warning is over: %s', this.getLabel(device, key))}`);
				}
			}
		}
		if (!lines.length) {
			this.notifications.confirm(changes);
			return;
		}

		this.notifying = true;
		try {
			// after a reboot the messenger may start later, next check tries again
			if (!(await this.isAlive(instance))) {
				if (!this.messengerMissing) {
					this.messengerMissing = true;
					this.log.warn(`${instance} is not running. Warnings are sent as soon as it was started.`);
				}
				return;
			}
			this.messengerMissing = false;
			// confirm first, otherwise a missing answer would resend forever
			this.notifications.confirm(changes);
			await this.sendOrWarn(instance, lines.join('\n'));
		} finally {
			this.notifying = false;
		}
	}

	private async isAlive(instance: string): Promise<boolean> {
		return (await this.getForeignStateAsync(`system.adapter.${instance}.alive`))?.val === true;
	}

	private async sendOrWarn(instance: string, text: string): Promise<void> {
		const error = await this.sendNotification(instance, text);
		if (error) {
			this.log.warn(`Cannot send a message with ${instance}: ${error}. Please check its settings and log.`);
		}
	}

	// returns the error text, undefined = sent
	private async sendNotification(instance: string, text: string): Promise<string | undefined> {
		if (!(await this.isAlive(instance))) {
			return this.translate('The messaging adapter is not running');
		}
		try {
			const message = createMessage(instance, text);
			return getSendError(await this.sendToAsync(instance, 'send', message, { timeout: SEND_TIMEOUT }));
		} catch (error) {
			return getErrorMessage(error);
		}
	}

	private runSafely(task: Promise<void>): void {
		task.catch((error: unknown) => {
			this.log.error(`Unexpected error: ${getErrorMessage(error)}`);
		});
	}

	// timers are cleared by adapter-core
	private onUnload(callback: () => void): void {
		this.saveData(true)
			.catch((error: unknown) => {
				this.log.warn(`Cannot save power and consumption: ${getErrorMessage(error)}`);
			})
			.finally(callback);
	}
}

function getRiseText(rise: Trend = { recent: 0, before: 0 }): Excess {
	return ['%s kWh per day, 3 months ago %s kWh', rise.recent.toFixed(2), rise.before.toFixed(2)];
}

function formatText(text: string, ...values: (string | number)[]): string {
	return values.reduce<string>((result, value) => result.replace('%s', String(value)), text);
}

function parseValue(value: ioBroker.StateValue | undefined): number | undefined {
	const number = typeof value === 'string' ? parseFloat(value) : value;
	return typeof number === 'number' && Number.isFinite(number) ? number : undefined;
}

function toNumber(value: unknown, fallback: number): number {
	if (value === null || value === undefined || value === '') {
		return fallback;
	}
	const number = Number(value);
	return Number.isFinite(number) ? number : fallback;
}

if (require.main !== module) {
	// compact mode
	module.exports = (options: Partial<utils.AdapterOptions> | undefined) => new EnergyWatchdog(options);
} else {
	(() => new EnergyWatchdog())();
}
