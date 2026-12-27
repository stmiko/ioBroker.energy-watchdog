const path = require('path');
const assert = require('node:assert/strict');
const { tests } = require('@iobroker/testing');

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
				await harness.changeAdapterConfig('energy-watchdog', { native: { selectedPowerIds: [powerId] } });
				await harness.startAdapterAndWait();

				const sources = await new Promise(resolve => {
					harness.sendTo('energy-watchdog.0', 'getPowerSources', {}, resolve);
				});
				const source = sources.find(entry => entry.value === powerId);
				assert.equal(source?.label, 'Test plug');

				const id = 'energy-watchdog.0.devices.0_userdata_0_plug_power.power';
				// The state starts with its default value 0 until the adapter has read the source
				for (let i = 0; i < 50 && (await harness.states.getStateAsync(id))?.val !== 42; i++) {
					await new Promise(resolve => setTimeout(resolve, 100));
				}
				assert.equal((await harness.states.getStateAsync(id))?.val, 42);

				const { devices } = await new Promise(resolve => {
					harness.sendTo('energy-watchdog.0', 'getDevices', {}, resolve);
				});
				assert.equal(devices.length, 1);
				assert.equal(devices[0].power, 42);
				assert.equal(devices[0].voltage, null);
				assert.equal(devices[0].on, true);
				assert.deepEqual(Object.keys(devices[0].consumption), ['today', 'month', 'year']);
				const energyId = 'energy-watchdog.0.devices.0_userdata_0_plug_power.year.energy';
				assert.equal((await harness.objects.getObjectAsync(energyId))?.common.unit, 'kWh');
				assert.deepEqual(devices[0].switch, { id: switchId, onValue: true, offValue: false });

				const { points } = await new Promise(resolve => {
					harness.sendTo('energy-watchdog.0', 'getPowerHistory', { id: devices[0].id }, resolve);
				});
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
				// Above the limit for two hours
				const since = Date.now() - 2 * 3600000;
				await harness.states.setStateAsync(powerId, { val: 2500, ack: true, ts: since, lc: since });

				// The test plays the role of the messaging adapter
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
					await new Promise(resolve => setTimeout(resolve, 100));
				}
				assert.deepEqual(received, ['Energy watchdog\nHeater: Unusually high consumption (2500 W)']);

				// Another value above the limit must not send the warning again
				await harness.states.setStateAsync(powerId, { val: 2600, ack: true });
				const answer = await new Promise(resolve => {
					harness.sendTo('energy-watchdog.0', 'testNotification', { instance: 'telegram.0' }, resolve);
				});
				assert.deepEqual(answer, { result: 'Test message sent' });
				await new Promise(resolve => setTimeout(resolve, 1000));
				assert.deepEqual(received.slice(1), ['Energy watchdog\nThis is a test message.']);

				const failed = await new Promise(resolve => {
					harness.sendTo('energy-watchdog.0', 'testNotification', { instance: 'pushover.0' }, resolve);
				});
				assert.deepEqual(failed, { error: 'The messaging adapter is not running' });
			});
		});
	},
});
