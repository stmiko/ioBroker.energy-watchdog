import assert from 'node:assert/strict';
import { getStateUsages } from './stateUsages';

const devices = [
	{ enabled: true, name: 'TV', powerId: 'a.0.tv.power', switchId: 'a.0.tv.switch' },
	{ enabled: false, name: 'Freezer', powerId: 'a.0.freezer.power', voltageId: 'a.0.freezer.voltage', currentId: '' },
];

describe('getStateUsages', () => {
	it('lists the configured states of all devices', () => {
		const { usages } = getStateUsages('x.0', devices, undefined);
		assert.deepEqual(
			usages.map(({ id, access, where, active }) => [id, access, where, active]),
			[
				['a.0.tv.power', ['read', 'trigger'], ['TV'], true],
				['a.0.tv.switch', ['read', 'write'], ['TV'], true],
				['a.0.freezer.power', ['read', 'trigger'], ['Freezer'], false],
				['a.0.freezer.voltage', ['read'], ['Freezer'], false],
			],
		);
	});

	it('returns only the requested states', () => {
		const { usages } = getStateUsages('x.0', devices, ['a.0.tv.switch', 'b.0.other']);
		assert.deepEqual(
			usages.map(usage => usage.id),
			['a.0.tv.switch'],
		);
	});
});
