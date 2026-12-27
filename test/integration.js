const path = require('path');
const assert = require('node:assert/strict');
const { tests } = require('@iobroker/testing');

const wait = ms => new Promise(resolve => setTimeout(resolve, ms));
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
				await harness.startAdapterAndWait();

				const sources = await ask(harness, 'getPowerSources');
				const source = sources.find(entry => entry.value === powerId);
				assert.equal(source?.label, 'Test plug');
				assert.equal(
					sources.some(entry => entry.value === emptyId),
					false,
				);

				const id = 'energy-watchdog.0.devices.0_userdata_0_plug_power.power';
				// 0 until the adapter has read the source
				for (let i = 0; i < 50 && (await harness.states.getStateAsync(id))?.val !== 42; i++) {
					await wait(100);
				}
				assert.equal((await harness.states.getStateAsync(id))?.val, 42);

				const { devices } = await ask(harness, 'getDevices');
				assert.equal(devices.length, 1);
				assert.equal(devices[0].power, 42);
				assert.equal(devices[0].voltage, null);
				assert.equal(devices[0].on, true);
				assert.deepEqual(Object.keys(devices[0].consumption), ['today', 'month', 'year']);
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

				// fake messenger
				const received = [];
				await harness.states.setStateAsync('system.adapter.telegram.0.alive', { val: true, ack: true });
				await harness.states.subscribeMessage('system.adapter.telegram.0');
				harness.on('stateChange', (id, obj) => {
					if (id === 'messagebox.system.adapter.telegram.0' && obj?.command === 'send') {
						received.push(obj.message.text);
						void harness.states.pushMessage(obj.from, {
							command: obj.command,
							message: 1,
							from: 'system.adapter.telegram.0',
							callback: { ...obj.callback, ack: true },
						});
					}
				});

				await harness.changeAdapterConfig('energy-watchdog', {
					native: { selectedPowerIds: [powerId], notifyInstance: 'telegram.0' },
				});
				await harness.startAdapterAndWait();
				for (let i = 0; i < 100 && !received.length; i++) {
					await wait(100);
				}
				assert.deepEqual(received, ['Energy watchdog\nHeater: Unusually high consumption (2500 W)']);

				// still above the limit, no second message
				await harness.states.setStateAsync(powerId, { val: 2600, ack: true });
				const answer = await ask(harness, 'testNotification', { instance: 'telegram.0' });
				assert.deepEqual(answer, { result: 'Test message sent' });
				await wait(1000);
				assert.deepEqual(received.slice(1), ['Energy watchdog\nThis is a test message.']);

				const failed = await ask(harness, 'testNotification', { instance: 'pushover.0' });
				assert.deepEqual(failed, { error: 'The messaging adapter is not running' });
			});
		});
	},
});
