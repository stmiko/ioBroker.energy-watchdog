import assert from 'node:assert/strict';
import { costPerYear, DeviceMonitor, getDeviceId, nameToId, type DeviceConfig } from './deviceMonitor';

const MIN = 60_000;
const T0 = 1_800_000_000_000;

function config(overrides: Partial<DeviceConfig> = {}): DeviceConfig {
	return {
		enabled: true,
		name: 'Test',
		powerId: '0_userdata.0.test',
		checkStandby: true,
		standbyMin: 0.5,
		standbyMax: 15,
		standbyMinutes: 60,
		checkFailure: true,
		failureBelow: 5,
		failureMinutes: 180,
		checkHighPower: true,
		highPowerAbove: 2000,
		highPowerMinutes: 30,
		...overrides,
	};
}

describe('DeviceMonitor => standby', () => {
	it('reports standby only after the configured time', () => {
		const m = new DeviceMonitor(config(), 0, T0);
		m.update(8, T0);
		assert.equal(m.evaluate(T0 + 59 * MIN).standby, false);
		assert.equal(m.evaluate(T0 + 60 * MIN).standby, true);
	});

	it('keeps counting while the power varies within the range', () => {
		const m = new DeviceMonitor(config(), 0, T0);
		m.update(8, T0);
		m.update(12, T0 + 30 * MIN);
		const status = m.evaluate(T0 + 60 * MIN);
		assert.equal(status.standby, true);
		assert.equal(status.standbyPower, 10);
	});

	it('starts again after the device was used', () => {
		const m = new DeviceMonitor(config(), 0, T0);
		m.update(8, T0);
		m.update(100, T0 + 50 * MIN);
		m.update(8, T0 + 55 * MIN);
		assert.equal(m.evaluate(T0 + 70 * MIN).standby, false);
		assert.equal(m.evaluate(T0 + 115 * MIN).standby, true);
	});

	it('does not report a device that is switched off', () => {
		const m = new DeviceMonitor(config({ checkFailure: false }), 0, T0);
		m.update(0, T0);
		assert.equal(m.evaluate(T0 + 600 * MIN).standby, false);
	});

	it('uses the time of the last change after a restart', () => {
		const m = new DeviceMonitor(config(), 0, T0);
		m.update(8, T0 - MIN, T0 - 90 * MIN);
		const status = m.evaluate(T0);
		assert.equal(status.standby, true);
		assert.equal(status.standbyPower, 8);
	});
});

describe('DeviceMonitor => failure', () => {
	it('tolerates the normal pauses of a compressor', () => {
		const m = new DeviceMonitor(config({ checkStandby: false }), 0, T0);
		for (let i = 0; i < 10; i++) {
			m.update(80, T0 + i * 60 * MIN);
			m.update(0, T0 + (i * 60 + 20) * MIN);
			assert.equal(m.evaluate(T0 + (i * 60 + 59) * MIN).failure, false);
		}
	});

	it('reports a failure and clears it when the device runs again', () => {
		const m = new DeviceMonitor(config(), 0, T0);
		m.update(0, T0);
		m.update(1, T0 + 100 * MIN);
		assert.equal(m.evaluate(T0 + 179 * MIN).failure, false);
		assert.equal(m.evaluate(T0 + 180 * MIN).failure, true);
		m.update(80, T0 + 181 * MIN);
		assert.equal(m.evaluate(T0 + 181 * MIN).failure, false);
	});

	it('starts again when the socket is switched on', () => {
		const m = new DeviceMonitor(config(), 0, T0);
		m.update(0, T0);
		const switchedOnAt = T0 + 600 * MIN;
		assert.equal(m.isFailure(switchedOnAt, switchedOnAt), false);
		assert.equal(m.isFailure(switchedOnAt + 179 * MIN, switchedOnAt), false);
		assert.equal(m.isFailure(switchedOnAt + 180 * MIN, switchedOnAt), true);
		assert.equal(m.isFailure(T0 + 179 * MIN, T0 - MIN), false);
	});

	it('ignores the rule when it is switched off', () => {
		const m = new DeviceMonitor(config({ checkFailure: false }), 0, T0);
		m.update(0, T0);
		assert.equal(m.evaluate(T0 + 999 * MIN).failure, false);
	});
});

describe('DeviceMonitor => high power', () => {
	it('reports high power only after the configured time and clears it again', () => {
		const m = new DeviceMonitor(config(), 0, T0);
		m.update(2500, T0);
		m.update(2200, T0 + 20 * MIN);
		assert.equal(m.evaluate(T0 + 29 * MIN).highPower, false);
		assert.equal(m.evaluate(T0 + 30 * MIN).highPower, true);
		m.update(2000, T0 + 31 * MIN);
		assert.equal(m.evaluate(T0 + 31 * MIN).highPower, false);
	});

	it('starts again after the power dropped to the limit', () => {
		const m = new DeviceMonitor(config(), 0, T0);
		m.update(2500, T0);
		m.update(100, T0 + 20 * MIN);
		m.update(2500, T0 + 25 * MIN);
		assert.equal(m.evaluate(T0 + 54 * MIN).highPower, false);
		assert.equal(m.evaluate(T0 + 55 * MIN).highPower, true);
	});

	it('uses the time of the last change after a restart', () => {
		const m = new DeviceMonitor(config(), 0, T0);
		m.update(2500, T0 - MIN, T0 - 40 * MIN);
		assert.equal(m.evaluate(T0).highPower, true);
	});

	it('ignores the rule when it is switched off', () => {
		const m = new DeviceMonitor(config({ checkHighPower: false }), 0, T0);
		m.update(2500, T0);
		assert.equal(m.evaluate(T0 + 999 * MIN).highPower, false);
	});
});

describe('DeviceMonitor => noData', () => {
	it('reports missing values, also if there never was one', () => {
		const m = new DeviceMonitor(config(), 24, T0);
		assert.equal(m.evaluate(T0 + 23 * 60 * MIN).noData, false);
		assert.equal(m.evaluate(T0 + 24 * 60 * MIN).noData, true);
		m.update(80, T0 + 25 * 60 * MIN);
		assert.equal(m.evaluate(T0 + 25 * 60 * MIN).noData, false);
	});

	it('can be switched off', () => {
		const m = new DeviceMonitor(config(), 0, T0);
		assert.equal(m.evaluate(T0 + 9999 * 60 * MIN).noData, false);
	});
});

describe('DeviceMonitor => learned limits', () => {
	it('reports a device that runs much longer than usual', () => {
		const m = new DeviceMonitor(config({ longRunAbove: 40, longRunMinutes: 75 }), 0, T0);
		m.update(80, T0);
		assert.equal(m.evaluate(T0 + 74 * MIN).longRun, false);
		assert.equal(m.evaluate(T0 + 75 * MIN).longRun, true);
		m.update(0, T0 + 76 * MIN);
		assert.equal(m.evaluate(T0 + 76 * MIN).longRun, false);
	});

	it('applies new limits to the current value', () => {
		const m = new DeviceMonitor(config(), 0, T0);
		m.update(9, T0);
		assert.equal(m.evaluate(T0 + 60 * MIN).standby, true);
		m.setLimits({ checkStandby: false, highPowerAbove: 5, highPowerMinutes: 10 });
		const status = m.evaluate(T0 + 60 * MIN);
		assert.equal(status.standby, false);
		assert.equal(status.highPower, true);
	});
});

describe('helpers', () => {
	it('calculates the costs per year', () => {
		assert.equal(costPerYear(10, 0.3), 26.28);
	});

	it('creates valid IDs', () => {
		assert.equal(nameToId(' Kühlschrank (Küche) '), 'kuehlschrank_kueche');
		assert.equal(nameToId('TV.Wohnzimmer'), 'tv_wohnzimmer');
		assert.equal(nameToId('???'), '');
	});
});

describe('getDeviceId', () => {
	it('uses the name if it is written in Latin letters', () => {
		assert.equal(getDeviceId('Kühlschrank 1', 'a.0.x'), 'kuehlschrank_1');
	});

	it('uses the data point for all other names', () => {
		for (const name of ['Холодильник', 'ТВ 1', '冰箱', '!?']) {
			assert.equal(getDeviceId(name, 'a.0.plug.power'), 'a_0_plug_power');
		}
	});
});
