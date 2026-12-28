import assert from 'node:assert/strict';
import { ConsumptionArchive } from './consumptionArchive';

const START = Date.UTC(2026, 0, 1);

function getKey(day: number): string {
	return new Date(START + day * 86_400_000).toISOString().slice(0, 10);
}

function record(getEnergy: (day: number) => number, days: number, hours = 24): ConsumptionArchive {
	const archive = new ConsumptionArchive();
	for (let day = 0; day < days; day++) {
		archive.addDay({ key: getKey(day), energy: getEnergy(day), cost: 0, standbyEnergy: 0, standbyCost: 0, hours });
	}
	return archive;
}

describe('ConsumptionArchive', () => {
	it('detects a slow rise', () => {
		const rise = record(day => 0.6 + day * 0.003, 130).getRise(getKey(130));
		assert.ok(rise);
		assert.equal(rise.recent.toFixed(2), '0.95');
		assert.equal(rise.before.toFixed(2), '0.67');
	});

	it('needs data of three months', () => {
		assert.equal(record(day => 0.6 + day * 0.01, 100).getRise(getKey(100)), undefined);
	});

	it('accepts small changes and a lower consumption', () => {
		assert.equal(record(day => (day < 100 ? 1 : 1.2), 130).getRise(getKey(130)), undefined);
		assert.equal(record(day => (day < 100 ? 0.05 : 0.1), 130).getRise(getKey(130)), undefined);
		assert.equal(record(day => (day < 100 ? 2 : 1), 130).getRise(getKey(130)), undefined);
	});

	it('accepts a rise that comes back every year', () => {
		const season = (day: number): number => (day % 364 >= 150 && day % 364 < 240 ? 1.5 : 1);
		assert.ok(record(season, 190).getRise(getKey(190)));
		assert.equal(record(season, 364 + 190).getRise(getKey(364 + 190)), undefined);
	});

	it('replaces a period that is completed twice', () => {
		const archive = record(() => 1, 3);
		archive.addDay({ ...archive.getStored().days[2], energy: 2 });
		assert.deepEqual(
			archive.getStored().days.map(({ energy }) => energy),
			[1, 1, 2],
		);
	});

	it('ignores incomplete days', () => {
		assert.equal(record(day => day, 130, 12).getRise(getKey(130)), undefined);
	});

	it('restores stored data, ignores invalid data and limits its size', () => {
		const archive = record(() => 1, 450);
		archive.addMonth({ key: '2026-01', energy: 31, cost: 9, standbyEnergy: 0, standbyCost: 0, hours: 744 });
		const stored = archive.getStored();
		assert.deepEqual([stored.days.length, stored.days[0].key], [400, getKey(50)]);
		assert.deepEqual(new ConsumptionArchive(JSON.parse(JSON.stringify(stored))).getStored(), stored);
		assert.deepEqual(new ConsumptionArchive({ days: [null, { key: 1 }], months: 'x' }).getStored(), {
			days: [],
			months: [],
		});
		assert.deepEqual(new ConsumptionArchive(null).getStored().days, []);
	});
});
