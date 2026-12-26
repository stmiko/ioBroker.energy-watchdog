import assert from 'node:assert/strict';
import { HISTORY_DURATION, PowerHistory } from './powerHistory';

const MINUTE = 60_000;

describe('powerHistory', () => {
	it('stores only changes', () => {
		const history = new PowerHistory();
		history.add(0, 5);
		history.add(MINUTE, 5);
		history.add(2 * MINUTE, 7);
		assert.deepEqual(history.get(3 * MINUTE), [
			[0, 5],
			[2 * MINUTE, 7],
		]);
	});

	it('keeps the peak and the last value of a minute', () => {
		const history = new PowerHistory();
		[10, 2000, 50, 1500, 3].forEach((power, index) => history.add(index * 1000, power));
		assert.deepEqual(history.get(MINUTE), [
			[1000, 2000],
			[4000, 3],
		]);
	});

	it('drops old points but keeps the value at the beginning of the period', () => {
		const history = new PowerHistory();
		history.add(0, 1);
		history.add(MINUTE, 2);
		history.add(HISTORY_DURATION, 3);
		assert.deepEqual(history.get(HISTORY_DURATION + 2 * MINUTE), [
			[MINUTE, 2],
			[HISTORY_DURATION, 3],
		]);
		assert.deepEqual(history.get(3 * HISTORY_DURATION), [[HISTORY_DURATION, 3]]);
	});

	it('ignores invalid stored data and values from the past', () => {
		assert.deepEqual(new PowerHistory('broken').get(0), []);
		const history = new PowerHistory([[MINUTE, 1], null, ['x', 2], [2 * MINUTE, 3]]);
		history.add(MINUTE, 9);
		assert.deepEqual(history.get(3 * MINUTE), [
			[MINUTE, 1],
			[2 * MINUTE, 3],
		]);
	});
});
