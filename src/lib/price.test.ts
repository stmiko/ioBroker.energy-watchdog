import assert from 'node:assert/strict';
import { getPriceFactor } from './price';

describe('getPriceFactor', () => {
	it('converts the usual units', () => {
		assert.deepEqual(
			['€/kWh', 'EUR/kWh', 'CHF', '', undefined].map(unit => getPriceFactor(unit)),
			[1, 1, 1, 1, 1],
		);
		assert.deepEqual(
			['ct/kWh', 'Cent/kWh', 'ct', 'öre/kWh'].map(unit => getPriceFactor(unit)),
			[0.01, 0.01, 0.01, 0.01],
		);
		assert.equal(getPriceFactor('€/MWh'), 0.001);
	});
});
