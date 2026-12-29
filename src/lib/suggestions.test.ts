import assert from 'node:assert/strict';
import { findPowerSources, type SourceObject } from './powerSources';
import {
	describeSuggestion,
	findSuggestions,
	type Reading,
	type Suggestion,
	type SuggestionTexts,
} from './suggestions';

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

	const getTexts = (suggestion: Suggestion): SuggestionTexts =>
		describeSuggestion(suggestion, (text, ...values) => [text, ...values].join(' '), 'en', NOW);

	it('shows the data points that exist below their common parent', () => {
		const [fridge] = suggest(['shelly.0.plug2.power'], { 'shelly.0.plug.power': 85.26 });
		assert.deepEqual(getTexts(fridge), {
			value: '85.3 W',
			hint: undefined,
			location: 'shelly.0.plug',
			details: 'Power: power, Voltage: voltage, Switch: on',
		});
		const { location, details } = getTexts({ ...fridge, voltageId: undefined, switchId: 'shelly.0.plug10.on' });
		assert.equal(location, 'shelly.0');
		assert.equal(details, 'Power: plug.power, Switch: plug10.on');
	});

	it('points out meters that have stopped sending', () => {
		const [suggestion] = suggest();
		const updatedAt = new Date(2024, 1, 3).getTime();
		assert.match(getTexts({ ...suggestion, updatedAt }).hint ?? '', /No new value since %s.* 2\/3\/2024/);
		assert.equal(getTexts({ ...suggestion, updatedAt: NOW - 6 * 86_400_000 }).hint, undefined);
	});
});
