import assert from 'node:assert/strict';
import type { SourceObject } from './powerSources';
import {
	findReachability,
	findRelatedStates,
	getScopes,
	getSwitchValue,
	isOn,
	isStillValid,
	type Reachability,
	type RelatedStates,
} from './relatedStates';

function state(common: SourceObject['common']): SourceObject {
	return { type: 'state', common: { type: 'number', read: true, ...common } };
}

const power = state({ role: 'value.power', unit: 'W' });
const voltage = state({ role: 'value.voltage', unit: 'V' });
const current = state({ role: 'value.current', unit: 'mA' });
const toggle = state({ type: 'boolean', role: 'switch', write: true });
const device: SourceObject = { type: 'device' };

function find(powerId: string, objects: Record<string, SourceObject>): RelatedStates {
	return findRelatedStates(powerId, getScopes(powerId, objects), objects);
}

describe('relatedStates => findRelatedStates', () => {
	it('finds data points in other channels of the device', () => {
		assert.deepEqual(
			find('hm-rpc.0.ABC.6.POWER', {
				'hm-rpc.0.ABC': device,
				'hm-rpc.0.ABC.0.OPERATING_VOLTAGE': voltage,
				'hm-rpc.0.ABC.2.STATE': state({ type: 'boolean', role: 'switch', write: false }),
				'hm-rpc.0.ABC.3.STATE': toggle,
				'hm-rpc.0.ABC.4.STATE': toggle,
				'hm-rpc.0.ABC.6.POWER': power,
				'hm-rpc.0.ABC.6.VOLTAGE': voltage,
				'hm-rpc.0.ABC.6.CURRENT': current,
			}),
			{
				voltageId: 'hm-rpc.0.ABC.6.VOLTAGE',
				currentId: 'hm-rpc.0.ABC.6.CURRENT',
				switchId: 'hm-rpc.0.ABC.3.STATE',
			},
		);
	});

	it('uses the switch of the own channel if a device has several meters', () => {
		const objects = {
			'shelly.0.X': device,
			'shelly.0.X.voltage': voltage,
			'shelly.0.X.Relay0.Power': power,
			'shelly.0.X.Relay0.Switch': toggle,
			'shelly.0.X.Relay1.Power': power,
			'shelly.0.X.Relay1.Switch': toggle,
		};
		assert.deepEqual(find('shelly.0.X.Relay1.Power', objects), {
			voltageId: 'shelly.0.X.voltage',
			currentId: undefined,
			switchId: 'shelly.0.X.Relay1.Switch',
		});
	});

	it('does not guess which switch belongs to which meter', () => {
		const objects = {
			'a.0.s': device,
			'a.0.s.p1': power,
			'a.0.s.p2': power,
			'a.0.s.s1': toggle,
			'a.0.s.s2': toggle,
		};
		assert.equal(find('a.0.s.p1', objects).switchId, undefined);
	});

	it('does not use data points of other devices', () => {
		const objects = { 'mqtt.0.home.plug.power': power, 'mqtt.0.home.lamp.state': toggle };
		assert.equal(find('mqtt.0.home.plug.power', objects).switchId, undefined);
		assert.deepEqual(getScopes('0_userdata.0.power', {}), []);
	});
});

describe('relatedStates => findReachability', () => {
	const flag = (role: string): SourceObject => state({ type: 'boolean', role });
	const findOnline = (powerId: string, objects: Record<string, SourceObject>): Reachability | undefined =>
		findReachability(getScopes(powerId, objects), objects, objects);

	it('finds the usual roles and names', () => {
		assert.deepEqual(
			findOnline('hm-rpc.0.ABC.6.POWER', {
				'hm-rpc.0.ABC': device,
				'hm-rpc.0.ABC.0.STICKY_UNREACH': flag('indicator.maintenance.unreach'),
				'hm-rpc.0.ABC.0.UNREACH': flag('indicator.maintenance.unreach'),
			}),
			{ id: 'hm-rpc.0.ABC.0.UNREACH', onlineValue: false },
		);
		for (const [name, role] of [
			['status', 'indicator.reachable'],
			['online', 'state'],
		]) {
			const id = `a.0.plug.${name}`;
			assert.deepEqual(findOnline('a.0.plug.power', { [id]: flag(role) }), { id, onlineValue: true });
		}
	});

	it('uses the status of the device object first', () => {
		const objects = (statusStates: object): Record<string, SourceObject> => ({
			'a.0.plug': { type: 'device', common: { statusStates } },
			'a.0.plug.online': flag('indicator.reachable'),
		});
		assert.deepEqual(findOnline('a.0.plug.power', objects({ offlineId: 'info.lost' })), {
			id: 'a.0.plug.info.lost',
			onlineValue: false,
		});
		assert.deepEqual(findOnline('a.0.plug.power', objects({ onlineId: 'a.0.plug.info.link' })), {
			id: 'a.0.plug.info.link',
			onlineValue: true,
		});
	});

	it('ignores other devices and other flags', () => {
		const objects = { 'a.0.lamp.online': flag('indicator.reachable'), 'a.0.plug.cloud': flag('indicator') };
		assert.equal(findOnline('a.0.plug.power', objects), undefined);
	});
});

describe('relatedStates => isStillValid', () => {
	const HOUR = 3_600_000;
	const now = Date.UTC(2026, 11, 29);
	const check = (isRunning: boolean, ageHours: number, on?: boolean, switchedHours = 48): boolean =>
		isStillValid(
			{ isRunning, updatedAt: now - ageHours * HOUR },
			on === undefined ? null : { val: on, lc: now - switchedHours * HOUR },
			now,
		);

	it('accepts an unchanged value for a week', () => {
		assert.equal(check(false, 7 * 24), true);
		assert.equal(check(false, 7 * 24 + 1), false);
		assert.equal(check(true, 30), true);
	});

	it('does not believe in a running device behind a switched off socket', () => {
		assert.equal(check(true, 30, false), false);
		assert.equal(check(true, 30, false, 0.01), true);
		assert.equal(check(true, 30, true), true);
		assert.equal(check(false, 30, false), true);
		// switched on, but nothing is plugged in
		assert.equal(check(false, 30, true, 1), true);
	});
});

describe('relatedStates => switch values', () => {
	it('reads all usual values', () => {
		assert.deepEqual([true, 1, 'ON', '1'].map(isOn), [true, true, true, true]);
		assert.deepEqual([false, 0, 'off', 'false'].map(isOn), [false, false, false, false]);
		assert.deepEqual([null, undefined, 'x'].map(isOn), [null, null, null]);
	});

	it('writes the type of the data point', () => {
		assert.equal(getSwitchValue(true, 'boolean'), true);
		assert.equal(getSwitchValue(true, 'number', 100), 100);
		assert.equal(getSwitchValue(false, 'number', 100), 0);
		assert.equal(getSwitchValue(false, 'string'), 'OFF');
	});
});
