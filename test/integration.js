const { mkdir, writeFile } = require('node:fs/promises');
const path = require('path');
const assert = require('node:assert/strict');
const { tests } = require('@iobroker/testing');

const wait = ms => new Promise(resolve => setTimeout(resolve, ms));
const waitUntil = async condition => {
	for (let i = 0; i < 100 && !(await condition()); i++) {
		await wait(100);
	}
};
// the test directory keeps the objects of the last run
const removeTestDevices = async ({ objects }) => {
	for (const id of (await objects.getKeysAsync('test.0.*')) ?? []) {
		await objects.delObjectAsync(id);
	}
};
const ask = (harness, command, message = {}) =>
	new Promise(resolve => harness.sendTo('energy-watchdog.0', command, message, resolve));

// Run integration tests - See https://github.com/ioBroker/testing for a detailed explanation and further options
tests.integration(path.join(__dirname, '..'), {
	defineAdditionalTests({ suite }) {
		suite('Device selection', getHarness => {
			const powerId = '0_userdata.0.plug.power';

			it('finds a power meter and monitors it after it was selected', async function () {
				this.timeout(60000);
				const harness = getHarness();
				await removeTestDevices(harness);
				await harness.objects.setObjectAsync('0_userdata.0.plug', {
					type: 'device',
					common: { name: 'Test plug' },
					native: {},
				});
				await harness.objects.setObjectAsync(powerId, {
					type: 'state',
					common: { name: 'Power', type: 'number', role: 'value.power', unit: 'W', read: true, write: false },
					native: {},
				});
				await harness.states.setStateAsync(powerId, { val: 42, ack: true });
				const switchId = '0_userdata.0.plug.switch';
				await harness.objects.setObjectAsync(switchId, {
					type: 'state',
					common: { name: 'Switch', type: 'boolean', role: 'switch', read: true, write: true },
					native: {},
				});
				await harness.states.setStateAsync(switchId, { val: true, ack: true });
				await harness.objects.setObjectAsync('test.0.lamp', {
					type: 'device',
					common: { name: 'Lamp' },
					native: {},
				});
				for (const [source, target] of [
					[powerId, 'test.0.lamp.power'],
					[switchId, 'test.0.lamp.switch'],
				]) {
					await harness.objects.setObjectAsync(target, await harness.objects.getObjectAsync(source));
				}
				await harness.states.setStateAsync('test.0.lamp.power', { val: 7, ack: true });
				const emptyId = '0_userdata.0.empty.power';
				await harness.objects.setObjectAsync(emptyId, {
					type: 'state',
					common: {
						name: 'Never sent',
						type: 'number',
						role: 'value.power',
						unit: 'W',
						read: true,
						write: false,
					},
					native: {},
				});
				await harness.changeAdapterConfig('energy-watchdog', { native: { selectedPowerIds: [powerId] } });
				const deviceId = 'energy-watchdog.0.devices.0_userdata_0_plug_power';
				const renamedId = `${deviceId}.standby`;
				await harness.objects.setObjectAsync(deviceId, {
					type: 'device',
					common: { name: 'My device' },
					native: {},
				});
				await harness.objects.setObjectAsync(renamedId, {
					type: 'state',
					common: { name: 'My name', type: 'boolean', role: 'indicator', read: true, write: false },
					native: {},
				});
				for (const name of ['with_history', 'without_history']) {
					await harness.objects.setObjectAsync(`energy-watchdog.0.devices.${name}`, {
						type: 'device',
						common: { name },
						native: {},
					});
					await harness.objects.setObjectAsync(`energy-watchdog.0.devices.${name}.standby`, {
						type: 'state',
						common: {
							name: 'Standby',
							type: 'boolean',
							role: 'indicator.alarm',
							read: true,
							write: false,
							...(name === 'with_history' && { custom: { 'history.0': { enabled: true } } }),
						},
						native: {},
					});
					await harness.states.setStateAsync(`energy-watchdog.0.devices.${name}.standby`, {
						val: true,
						ack: true,
					});
				}
				await harness.startAdapterAndWait();

				const sources = await ask(harness, 'getPowerSources');
				const source = sources.find(entry => entry.value === powerId);
				assert.equal(source?.label, 'Test plug');
				assert.equal(
					sources.some(entry => entry.value === emptyId),
					false,
				);

				const { suggestions } = await ask(harness, 'getSuggestions');
				assert.deepEqual(
					suggestions.map(suggestion => [suggestion.powerId, suggestion.switchId]),
					[['test.0.lamp.power', 'test.0.lamp.switch']],
				);
				assert.equal(suggestions[0].name, 'Lamp');
				assert.equal(suggestions[0].value, '7 W');
				const ignorable = await ask(harness, 'getIgnorableSources', { known: powerId });
				assert.deepEqual(
					ignorable.map(({ value }) => value),
					['test.0.lamp.power'],
				);
				const known = `${powerId},test.0.lamp.power`;
				assert.deepEqual((await ask(harness, 'getSuggestions', { known })).suggestions, []);

				const id = 'energy-watchdog.0.devices.0_userdata_0_plug_power.power';
				// 0 until the adapter has read the source
				await waitUntil(async () => (await harness.states.getStateAsync(id))?.val === 42);
				assert.equal((await harness.states.getStateAsync(id))?.val, 42);

				const { devices } = await ask(harness, 'getDevices');
				assert.equal(devices.length, 1);
				assert.equal(devices[0].power, 42);
				assert.equal(devices[0].voltage, null);
				assert.ok(Date.now() - devices[0].lastValue < 60000);
				assert.equal(devices[0].on, true);
				assert.deepEqual(Object.keys(devices[0].consumption), ['today', 'month', 'year']);
				// old devices are cleaned up after the first values were written
				const kept = 'energy-watchdog.0.devices.with_history.standby';
				const removed = ['without_history', 'without_history.standby'].map(
					id => `energy-watchdog.0.devices.${id}`,
				);
				const getRemoved = () => Promise.all(removed.map(id => harness.objects.getObjectAsync(id)));
				await waitUntil(
					async () =>
						(await harness.states.getStateAsync(kept))?.val === false &&
						!(await getRemoved()).some(Boolean),
				);
				assert.ok((await harness.objects.getObjectAsync(kept))?.common.custom['history.0'].enabled);
				assert.equal((await harness.states.getStateAsync(kept)).val, false);
				assert.equal((await getRemoved()).some(Boolean), false);

				const renamed = await harness.objects.getObjectAsync(renamedId);
				assert.equal(renamed.common.name, 'My name');
				assert.equal((await harness.objects.getObjectAsync(deviceId)).common.name, 'My device');
				assert.equal(renamed.common.role, 'indicator.alarm');
				const { usages } = await ask(harness, 'getStateUsages', { ids: [powerId, switchId] });
				assert.deepEqual(
					usages.map(usage => usage.id),
					[powerId],
				);
				const energyId = 'energy-watchdog.0.devices.0_userdata_0_plug_power.year.energy';
				assert.equal((await harness.objects.getObjectAsync(energyId))?.common.unit, 'kWh');
				assert.deepEqual(devices[0].switch, { id: switchId, onValue: true, offValue: false });

				const { points } = await ask(harness, 'getPowerHistory', { id: devices[0].id });
				assert.equal(points.at(-1)[1], 42);
			});
		});

		suite('Notifications', getHarness => {
			it('sends a new warning once with the selected messaging adapter', async function () {
				this.timeout(60000);
				const harness = getHarness();
				await removeTestDevices(harness);
				const powerId = '0_userdata.0.heater';
				await harness.objects.setObjectAsync(powerId, {
					type: 'state',
					common: {
						name: 'Heater',
						type: 'number',
						role: 'value.power',
						unit: 'W',
						read: true,
						write: false,
					},
					native: {},
				});
				const since = Date.now() - 2 * 3600000;
				await harness.states.setStateAsync(powerId, { val: 2500, ack: true, ts: since, lc: since });

				const freezerId = '0_userdata.0.freezer';
				const switchId = '0_userdata.0.freezer_switch';
				await harness.objects.setObjectAsync(freezerId, {
					type: 'state',
					common: { name: 'Power', type: 'number', role: 'value.power', unit: 'W', read: true, write: false },
					native: {},
				});
				await harness.objects.setObjectAsync(switchId, {
					type: 'state',
					common: { name: 'Switch', type: 'boolean', role: 'switch', read: true, write: true },
					native: {},
				});
				await harness.states.setStateAsync(freezerId, { val: 0, ack: true, ts: since, lc: since });
				await harness.states.setStateAsync(switchId, { val: false, ack: true });

				// pump with a normal week, it usually pauses for 30 minutes
				const pumpId = '0_userdata.0.pump';
				await harness.objects.setObjectAsync(pumpId, {
					type: 'state',
					common: { name: 'Pump', type: 'number', role: 'value.power', unit: 'W', read: true, write: false },
					native: {},
				});
				await harness.states.setStateAsync(pumpId, { val: 0, ack: true, ts: since, lc: since });

				// all in standby, but only the charger is still learning and only the TV has a usual standby
				const tvId = '0_userdata.0.tv';
				const chargerId = '0_userdata.0.charger';
				const radioId = '0_userdata.0.radio';
				for (const [id, name, val] of [
					[chargerId, 'Charger', 3],
					[radioId, 'Radio', 3],
					[tvId, 'TV', 20],
				]) {
					await harness.objects.setObjectAsync(id, {
						type: 'state',
						common: { name, type: 'number', role: 'value.power', unit: 'W', read: true, write: false },
						native: {},
					});
					await harness.states.setStateAsync(id, { val, ack: true, ts: since, lc: since });
				}

				// no new values for days, only the lamp is online and its value plausible
				const old = Date.now() - 50 * 3600000;
				const onlineIds = [];
				for (const [name, online, val] of [
					['Lamp', true, 0],
					['Printer', false, 0],
					['Strip', true, 15],
				]) {
					const deviceId = `test.0.${name}`;
					await harness.objects.setObjectAsync(deviceId, { type: 'device', common: { name }, native: {} });
					for (const [key, common, state] of [
						['power', { type: 'number', role: 'value.power', unit: 'W' }, { val, ts: old, lc: old }],
						['switch', { type: 'boolean', role: 'switch', write: true }, { val: false, ts: old, lc: old }],
						['online', { type: 'boolean', role: 'indicator.reachable' }, { val: online }],
					]) {
						await harness.objects.setObjectAsync(`${deviceId}.${key}`, {
							type: 'state',
							common: { name: key, read: true, write: false, ...common },
							native: {},
						});
						await harness.states.setStateAsync(`${deviceId}.${key}`, { ...state, ack: true });
					}
					onlineIds.push(`${deviceId}.power`);
				}

				// neither selected, only the kettle is new
				for (const name of ['Kettle', 'Toaster']) {
					await harness.objects.setObjectAsync(`test.0.${name}.power`, {
						type: 'state',
						common: { name, type: 'number', role: 'value.power', unit: 'W', read: true, write: false },
						native: {},
					});
					await harness.states.setStateAsync(`test.0.${name}.power`, { val: 5, ack: true });
				}

				const days = [];
				for (let ago = 8; ago > 0; ago--) {
					const start = new Date();
					start.setHours(0, 0, 0, 0);
					start.setDate(start.getDate() - ago);
					days.push({
						start: start.getTime(),
						values: Array.from({ length: 288 }, (_value, slot) => (slot % 9 < 3 ? 80 : 0)),
					});
				}
				const unusedDays = days.map(({ start }) => ({ start, values: Array(288).fill(0) }));
				const tvDays = days.map(({ start }) => ({
					start,
					values: Array.from({ length: 288 }, (_value, slot) => (slot >= 228 && slot < 276 ? 120 : 8)),
				}));
				const directory = path.join(harness.testDir, 'iobroker-data', 'energy-watchdog.0');
				await mkdir(directory, { recursive: true });
				await writeFile(
					path.join(directory, 'usage.json'),
					JSON.stringify({ [pumpId]: days, [radioId]: unusedDays, [tvId]: tvDays }),
				);
				// the pump needs more every week
				const today = new Date();
				const lastMonth = new Date(Date.UTC(today.getFullYear(), today.getMonth() - 1))
					.toISOString()
					.slice(0, 7);
				const archivedDays = Array.from({ length: 130 }, (_value, index) => ({
					key: new Date(Date.UTC(today.getFullYear(), today.getMonth(), today.getDate() - 130 + index))
						.toISOString()
						.slice(0, 10),
					energy: index < 100 ? 0.5 : 0.8,
					cost: 0,
					standbyEnergy: 0,
					standbyCost: 0,
					hours: 24,
				}));
				await writeFile(
					path.join(directory, 'archive.json'),
					JSON.stringify({
						[pumpId]: { days: archivedDays, months: [{ ...archivedDays[0], key: lastMonth, energy: 24 }] },
					}),
				);

				const priceId = '0_userdata.0.price';
				await harness.objects.setObjectAsync(priceId, {
					type: 'state',
					common: { name: 'Price', type: 'number', role: 'value', unit: 'ct/kWh', read: true, write: false },
					native: {},
				});
				await harness.states.setStateAsync(priceId, { val: 40, ack: true });
				await writeFile(
					path.join(directory, 'suggestions.json'),
					JSON.stringify({ known: ['test.0.Toaster.power'] }),
				);

				// fake messenger
				const received = [];
				const found = [];
				await harness.states.setStateAsync('system.adapter.telegram.0.alive', { val: true, ack: true });
				await harness.states.subscribeMessage('system.adapter.telegram.0');
				harness.on('stateChange', (id, obj) => {
					if (id === 'messagebox.system.adapter.telegram.0' && obj?.command === 'send') {
						const { text } = obj.message;
						(text.includes('New device') ? found : received).push(text);
						void harness.states.pushMessage(obj.from, {
							command: obj.command,
							message: 1,
							from: 'system.adapter.telegram.0',
							callback: { ...obj.callback, ack: true },
						});
					}
				});

				// changeAdapterConfig() breaks lists that an older instance does not have yet
				const instanceId = 'system.adapter.energy-watchdog.0';
				const instance = await harness.objects.getObjectAsync(instanceId);
				instance.native.excludedPowerIds = [powerId];
				await harness.objects.setObjectAsync(instanceId, instance);
				await harness.changeAdapterConfig('energy-watchdog', {
					native: {
						selectedPowerIds: [powerId, pumpId, chargerId, radioId, tvId, ...onlineIds],
						priceId,
						notifyInstance: 'telegram.0',
						devices: [
							{
								enabled: true,
								name: 'Freezer',
								powerId: freezerId,
								switchId,
								checkFailure: true,
								failureMinutes: 60,
							},
						],
					},
				});
				await harness.startAdapterAndWait();
				await waitUntil(() => received.length);
				assert.deepEqual(received, [
					'Energy watchdog\nFreezer: Socket is switched off\nHeater: Unusually high consumption (2500 W)\nPump: Possible failure\nPump: Consumption is slowly rising (0.80 kWh per day, 3 months ago 0.50 kWh)\nRadio: In standby for too long (3 W, 7.88 € per year)\nTV: Higher standby than usual (20 W, 52.56 € per year)\nPrinter: No new values\nStrip: No new values',
				]);
				const { devices } = await ask(harness, 'getDevices');
				assert.deepEqual(
					devices.map(device => [device.name, device.learning?.days, device.learning?.power]),
					[
						['Freezer', undefined, undefined],
						['Heater', 0, undefined],
						['Pump', 8, 80],
						['Charger', 0, undefined],
						['Radio', 8, undefined],
						['TV', 8, 120],
						['Lamp', 0, undefined],
						['Printer', 0, undefined],
						['Strip', 0, undefined],
					],
				);
				const getValue = async id => (await harness.states.getStateAsync(`energy-watchdog.0.${id}`))?.val;
				await waitUntil(async () => (await getValue('info.devicesJson'))?.includes('Strip'));
				const rows = JSON.parse(await getValue('info.devicesJson'));
				assert.deepEqual(
					rows.map(({ name, status, warning }) => [name, status, warning]),
					[
						['Freezer', 'Socket is switched off', true],
						['Heater', 'Unusually high consumption', true],
						['Pump', 'Possible failure', true],
						['Charger', 'Standby (learning 0/7)', false],
						['Radio', 'In standby for too long', true],
						['TV', 'Higher standby than usual', true],
						['Lamp', 'Off (learning 0/7)', false],
						['Printer', 'No new values', true],
						['Strip', 'No new values', true],
					],
				);
				// charger, radio and TV, but not the excluded heater
				assert.equal(await getValue('total.power'), 26);
				assert.equal(await getValue('total.today.energy'), 0);
				assert.match(await getValue('info.localMessages'), /Radio: In standby for too long \(3 W/);
				const getLearned = name =>
					Promise.all(
						['usualPower', 'usualStandbyPower', 'usualStandbyCostPerYear'].map(key =>
							getValue(`devices.0_userdata_0_${name}.${key}`),
						),
					);
				assert.equal(await getValue('devices.0_userdata_0_heater.lastValue'), since);
				for (const parent of ['devices.0_userdata_0_pump', 'total']) {
					assert.equal(await getValue(`${parent}.yesterday.energy`), 0.8);
					assert.equal(await getValue(`${parent}.lastMonth.energy`), 24);
				}
				assert.equal(await getValue('devices.0_userdata_0_charger.yesterday.energy'), null);
				// 0 and false are real values, not only the defaults
				for (const key of ['failure', 'standbyPower', 'today.energy']) {
					const state = await harness.states.getStateAsync(
						`energy-watchdog.0.devices.test_0_Lamp_power.${key}`,
					);
					assert.deepEqual([key, Number(state.val), state.q], [key, 0, 0]);
				}
				assert.deepEqual(await getLearned('tv'), [120, 8, 17.52]);
				assert.deepEqual(await getLearned('pump'), [80, 0, 0]);
				assert.deepEqual(await getLearned('charger'), [null, null, null]);

				const { standby } = devices.find(({ name }) => name === 'TV').learning;
				assert.deepEqual([standby.power, standby.costPerYear.toFixed(2)], [8, '17.52']);
				await waitUntil(() => found.length);
				assert.equal(found.length, 1);
				assert.match(found[0], /\nNew device found: .*Kettle.* \(5 W\)\. You can add it in the settings\.$/);

				// still above the limit, no second message
				await harness.states.setStateAsync(powerId, { val: 2600, ack: true });
				const answer = await ask(harness, 'testNotification', { instance: 'telegram.0' });
				assert.deepEqual(answer, { result: 'Test message sent' });
				await wait(1000);
				assert.deepEqual(received.slice(1), ['Energy watchdog\nThis is a test message.']);

				const getMessages = async () =>
					(await harness.states.getStateAsync('energy-watchdog.0.info.messages')).val;
				assert.match(await getMessages(), /Freezer: socket is switched off/);

				// the time starts again after switching on
				await harness.states.setStateAsync(switchId, { val: true, ack: true });
				await harness.states.setStateAsync(freezerId, { val: 0, ack: true });
				await waitUntil(async () => !(await getMessages()).includes('Freezer'));
				assert.doesNotMatch(await getMessages(), /Freezer/);

				// switched on long ago, but still not running
				await harness.states.setStateAsync(switchId, { val: true, ack: true, ts: since, lc: since });
				await harness.states.setStateAsync(freezerId, { val: 0, ack: true });
				await waitUntil(async () => (await getMessages()).includes('Freezer'));
				assert.match(await getMessages(), /Freezer: possible failure/);

				const measureCostPerKwh = async () => {
					const getConsumption = async () =>
						(await ask(harness, 'getDevices')).devices.find(({ name }) => name === 'Heater').consumption
							.today;
					const before = await getConsumption();
					await harness.states.setStateAsync(powerId, { val: 1e10, ack: true });
					await wait(300);
					await harness.states.setStateAsync(powerId, { val: 2600, ack: true });
					await waitUntil(async () => (await getConsumption()).energy > before.energy + 1);
					const after = await getConsumption();
					return ((after.cost - before.cost) / (after.energy - before.energy)).toFixed(2);
				};
				assert.equal(await measureCostPerKwh(), '0.40');
				await harness.states.setStateAsync(priceId, { val: 25, ack: true });
				assert.equal(await measureCostPerKwh(), '0.25');

				const failed = await ask(harness, 'testNotification', { instance: 'pushover.0' });
				assert.deepEqual(failed, { error: 'The messaging adapter is not running' });
			});
		});
	},
});
