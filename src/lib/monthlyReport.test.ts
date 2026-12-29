import assert from 'node:assert/strict';
import type { StoredConsumption } from './energyMeter';
import { createReport, type MonthlyConsumption } from './monthlyReport';

const month = (key: string, energy: number, hours = 744): StoredConsumption => ({
	key,
	energy,
	cost: energy * 0.3,
	standbyEnergy: energy / 10,
	standbyCost: energy * 0.03,
	hours,
});
const device = (name: string, energy: number, before?: number): MonthlyConsumption => ({
	name,
	current: month('2027-01', energy),
	before: before === undefined ? undefined : month('2026-12', before),
});
const report = (devices: MonthlyConsumption[]): string | undefined =>
	createReport(devices, {
		language: 'en',
		currency: '€',
		translate: (text, ...values) => values.reduce((result, value) => result.replace('%s', value), text),
	});

describe('createReport', () => {
	it('shows the sums, the change and the largest consumers', () => {
		const devices = [device('TV', 10, 10), device('Freezer', 30, 20), device('Lamp', 1, 1), device('Pump', 20, 20)];
		assert.equal(
			report(devices),
			[
				'Monthly report: January 2027',
				'Consumption: 61.0 kWh, 18.30 €',
				'thereof standby: 6.1 kWh, 1.83 €',
				'Compared with the month before: +20 %',
				'',
				'Largest consumers:',
				'Freezer: 30.0 kWh, 9.00 €',
				'Pump: 20.0 kWh, 6.00 €',
				'TV: 10.0 kWh, 3.00 €',
			].join('\n'),
		);
	});

	it('compares only devices with two complete months', () => {
		const partial = { ...device('New', 50), before: month('2026-12', 1, 100) };
		assert.match(report([device('TV', 9, 10), partial]) ?? '', /month before: -10 %/);
		assert.doesNotMatch(report([device('TV', 9)]) ?? '', /month before/);
	});

	it('points out an incomplete month', () => {
		const current = month('2027-01', 5, 300);
		assert.match(report([{ name: 'TV', current }]) ?? '', /Not all devices/);
		assert.match(report([device('TV', 5), { name: 'New' }]) ?? '', /Not all devices/);
		assert.doesNotMatch(report([device('TV', 5)]) ?? '', /Not all devices/);
	});

	it('returns nothing without data', () => {
		assert.equal(report([{ name: 'TV' }]), undefined);
	});
});
