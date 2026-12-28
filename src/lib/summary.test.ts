import assert from 'node:assert/strict';
import type { Consumption } from './energyMeter';
import { getTable, getTotal, type DeviceSummary } from './summary';

function device(powerId: string, power: number | undefined, energy: number): DeviceSummary {
	const consumption: Consumption = { energy, cost: energy / 2, standbyEnergy: energy / 10, standbyCost: energy / 20 };
	return {
		powerId,
		name: powerId.toUpperCase(),
		status: 'Off',
		power,
		hasWarning: false,
		standbyCostPerYear: null,
		consumption: { today: consumption, month: consumption, year: consumption },
	};
}

describe('summary => getTotal', () => {
	it('adds up all devices without rounding errors', () => {
		const { power, consumption } = getTotal([device('a', 0.1, 0.1), device('b', 0.2, 0.2)], []);
		assert.equal(power, 0.3);
		assert.deepEqual(consumption.today, { energy: 0.3, cost: 0.15, standbyEnergy: 0.03, standbyCost: 0.02 });
	});

	it('does not count excluded meters, duplicates and generated power', () => {
		const devices = [device('house', 500, 9), device('a', 40, 1), device('a', 40, 1), device('solar', -300, 0)];
		const { power, consumption } = getTotal([...devices, device('lost', undefined, 2)], ['house']);
		assert.equal(power, 40);
		assert.equal(consumption.year.energy, 3);
	});

	it('is 0 without devices', () => {
		assert.equal(getTotal([], []).consumption.month.cost, 0);
	});
});

describe('summary => getTable', () => {
	it('has one row per device', () => {
		const [row] = JSON.parse(getTable([device('a', undefined, 1)])) as Record<string, unknown>[];
		assert.deepEqual(row, {
			name: 'A',
			status: 'Off',
			power: null,
			energyToday: 1,
			costToday: 0.5,
			energyMonth: 1,
			costMonth: 0.5,
			energyYear: 1,
			costYear: 0.5,
			standbyCostPerYear: null,
			warning: false,
		});
	});
});
