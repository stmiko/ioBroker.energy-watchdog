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
				assert.deepEqual(devices[0].switch, { id: switchId, onValue: true, offValue: false });

				const { points } = await new Promise(resolve => {
					harness.sendTo('energy-watchdog.0', 'getPowerHistory', { id: devices[0].id }, resolve);
				});
				assert.equal(points.at(-1)[1], 42);
			});
		});
	},
});
