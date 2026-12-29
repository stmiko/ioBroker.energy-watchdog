import assert from 'node:assert/strict';
import { findPowerSources, type SourceObject } from './powerSources';
import { findSuggestions, formatSuggestions, type Reading, type Suggestion } from './suggestions';

const state = (role: string, unit?: string, common: SourceObject['common'] = {}): SourceObject => ({
	type: 'state',
	common: { type: 'number', role, unit, read: true, write: false, ...common },
});

const objects: Record<string, SourceObject> = {
	'shelly.0.plug': { type: 'device', common: { name: 'Fridge' } },
	'shelly.0.plug.power': state('value.power', 'W'),
	'shelly.0.plug.voltage': state('value.voltage', 'V'),
	'shelly.0.plug.on': state('switch', undefined, { type: 'boolean', write: true }),
	'shelly.0.plug2': { type: 'device', common: { name: 'TV' } },
	'shelly.0.plug2.power': state('value.power', 'W'),
	'alias.0.fridge': state('value.power', 'W', { alias: { id: 'shelly.0.plug.power' } }),
	'alias.0.tv': state('value.power', 'W', { alias: { id: { read: 'shelly.0.plug2.power' } } }),
	'0_userdata.0.sum.power': state('value.power', 'W'),
};
const NOW = new Date(2026, 11, 29).getTime();
const read = (power: number): Reading => ({ power, updatedAt: NOW });
const sources = findPowerSources(objects, 'energy-watchdog.0', 'en');

function suggest(known: string[] = [], powers: Record<string, number> = {}): Suggestion[] {
	const values = new Map(sources.map(({ value }) => [value, read(powers[value] ?? 80)]));
	return findSuggestions(sources, objects, values, known);
}

describe('suggestions', () => {
	it('suggests each device once with its data points', () => {
		assert.deepEqual(suggest(), [
			{
				powerId: 'shelly.0.plug.power',
				name: 'Fridge',
				...read(80),
				voltageId: 'shelly.0.plug.voltage',
				currentId: undefined,
				switchId: 'shelly.0.plug.on',
			},
			{
				powerId: 'shelly.0.plug2.power',
				name: 'TV',
				...read(80),
				voltageId: undefined,
				currentId: undefined,
				switchId: undefined,
			},
		]);
	});

	it('leaves out devices that are already selected, also with an alias', () => {
		assert.deepEqual(suggest(['shelly.0.plug.power', 'alias.0.tv']), []);
	});

	it('leaves out values calculated by other adapters, also with an alias', () => {
		const calculated = {
			'sourceanalytix.0.fridge.power': state('value', 'W'),
			'statistics.0.temp.avg.fridge.dayAvg': state('value', 'W'),
			'energiefluss-erweitert.0.calculation.elements.element_1.addition': state('value.power', 'W'),
			'linkeddevices.0.fridge.power': state('value.power', 'W'),
			'alias.0.sum': state('value.power', 'W', { alias: { id: 'javascript.0.sum' } }),
		};
		const found = findPowerSources(calculated, 'energy-watchdog.0', 'en');
		assert.equal(found.length, 5);
		const values = new Map(found.map(({ value }) => [value, read(80)]));
		assert.deepEqual(findSuggestions(found, calculated, values, []), []);
	});

	it('leaves out generators and meters without a value', () => {
		const names = suggest([], { 'shelly.0.plug.power': -300 }).map(({ name }) => name);
		assert.deepEqual(names, ['TV']);
		assert.deepEqual(findSuggestions(sources, objects, new Map(), []), []);
	});

	it('suggests an alias if its target is not available', () => {
		const alias = { 'alias.0.lamp': state('value.power', 'W', { alias: { id: 'gone.0.power' } }) };
		const found = findSuggestions(
			findPowerSources(alias, 'energy-watchdog.0', 'en'),
			alias,
			new Map([['alias.0.lamp', read(5)]]),
			[],
		);
		assert.equal(found.length, 1);
	});

	it('shows only the data points that exist', () => {
		const text = formatSuggestions(
			suggest(['shelly.0.plug2.power'], { 'shelly.0.plug.power': 85.26 }),
			key => key,
			'en',
			NOW,
		);
		assert.equal(
			text,
			'Fridge (85.3 W)\nPower: shelly.0.plug.power\nVoltage: shelly.0.plug.voltage\nSwitch: shelly.0.plug.on',
		);
	});

	it('points out meters that have stopped sending', () => {
		const [suggestion] = suggest(['shelly.0.plug.power']);
		const getText = (updatedAt: number): string =>
			formatSuggestions([{ ...suggestion, updatedAt }], (key, date) => `${key} ${date ?? ''}`, 'en', NOW);
		assert.match(getText(new Date(2024, 1, 3).getTime()), /^TV .*\nNo new value since %s.* 2\/3\/2024\n/);
		assert.doesNotMatch(getText(NOW - 6 * 86_400_000), /No new value/);
	});
});
