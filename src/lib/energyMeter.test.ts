import assert from 'node:assert/strict';
import { EnergyMeter, type EnergyMeterConfig } from './energyMeter';

const MIN = 60_000;
/** Noon in local time */
const T0 = new Date(2026, 5, 15, 12).getTime();
const CONFIG: EnergyMeterConfig = { price: 0.5, standby: { min: 0.5, max: 15 } };

/**
 * Lets the time pass in small steps like the adapter does.
 *
 * @param meter - Meter to update
 * @param from - Start time
 * @param minutes - Duration
 */
function run(meter: EnergyMeter, from: number, minutes: number): void {
	for (let minute = 1; minute <= minutes; minute++) {
		meter.advance(from + minute * MIN);
	}
}

describe('EnergyMeter', () => {
	it('adds up energy and costs', () => {
		const meter = new EnergyMeter(CONFIG, T0);
		meter.setPower(1000, T0);
		run(meter, T0, 60);
		const expected = { energy: 1, cost: 0.5, standbyEnergy: 0, standbyCost: 0 };
		assert.deepEqual(meter.getConsumption(), { today: expected, month: expected, year: expected });
	});

	it('uses the old power until a new value arrives', () => {
		const meter = new EnergyMeter(CONFIG, T0);
		meter.setPower(6000, T0);
		meter.setPower(0, T0 + MIN);
		run(meter, T0 + MIN, 10);
		assert.equal(meter.getConsumption().today.energy, 0.1);
	});

	it('shows standby separately, but only if it is configured', () => {
		for (const [config, standbyEnergy] of [
			[CONFIG, 0.1],
			[{ price: 0.5 }, 0],
		] as const) {
			const meter = new EnergyMeter(config, T0);
			meter.setPower(10, T0);
			run(meter, T0, 600);
			const { today } = meter.getConsumption();
			assert.equal(today.energy, 0.1);
			assert.equal(today.standbyEnergy, standbyEnergy);
		}
	});

	it('splits the energy at midnight and starts a new year', () => {
		const midnight = new Date(2027, 0, 1).getTime();
		const meter = new EnergyMeter(CONFIG, midnight - 2 * MIN);
		meter.setPower(60_000, midnight - 2 * MIN);
		meter.advance(midnight - MIN);
		assert.equal(meter.getConsumption().year.energy, 1);
		meter.advance(midnight + 2 * MIN);
		const { today, month, year } = meter.getConsumption();
		assert.deepEqual([today.energy, month.energy, year.energy], [2, 2, 2]);
	});

	it('keeps month and year on a new day', () => {
		const midnight = new Date(2026, 5, 16).getTime();
		const meter = new EnergyMeter(CONFIG, midnight - MIN);
		meter.setPower(60_000, midnight - MIN);
		meter.advance(midnight + MIN);
		const { today, month, year } = meter.getConsumption();
		assert.deepEqual([today.energy, month.energy, year.energy], [1, 2, 2]);
	});

	it('starts a new day without a known power', () => {
		const meter = new EnergyMeter(CONFIG, T0);
		meter.setPower(1000, T0);
		meter.setPower(undefined, T0 + 3 * MIN);
		meter.advance(T0 + 24 * 60 * MIN);
		const { today, month } = meter.getConsumption();
		assert.deepEqual([today.energy, month.energy], [0, 0.05]);
	});

	it('does not count generated power, long gaps and a clock that is set back', () => {
		const meter = new EnergyMeter(CONFIG, T0);
		meter.setPower(-500, T0);
		meter.setPower(1000, T0 + MIN);
		meter.advance(T0 + 60 * MIN);
		meter.advance(T0);
		assert.equal(meter.getConsumption().today.energy, 0);
	});

	it('continues after a restart and does not lose data because of a wrong clock', () => {
		const before = new EnergyMeter(CONFIG, T0);
		before.setPower(1000, T0);
		run(before, T0, 60);
		const stored: unknown = JSON.parse(JSON.stringify(before.getStored()));
		assert.equal(new EnergyMeter(CONFIG, T0 + 90 * MIN, stored).getConsumption().today.energy, 1);
		assert.equal(new EnergyMeter(CONFIG, 0, stored).getConsumption().year.energy, 1);
	});

	it('ignores invalid stored data', () => {
		for (const stored of [null, 'x', { today: 1 }, { year: { key: '2026', energy: null } }]) {
			assert.equal(new EnergyMeter(CONFIG, T0, stored).getConsumption().year.energy, 0);
		}
	});
});
