import type { PowerSource, SourceObject } from './powerSources';
import { findRelatedStates, getScopes, MAX_VALUE_AGE, type RelatedStates } from './relatedStates';

export interface Reading {
	power: number; // W
	updatedAt: number;
}

export interface Suggestion extends RelatedStates, Reading {
	powerId: string;
	name: string;
}

export interface SuggestionTexts {
	value: string;
	hint: string | undefined;
	location: string;
	details: string;
}

// often sums or copies of other meters
const CALCULATED =
	/^(0_userdata|javascript|sourceanalytix|statistics|linkeddevices|energiefluss(-erweitert)?|virtualpowermeter)\./;

function getAliasTarget(obj: SourceObject | undefined): string | undefined {
	const id = obj?.common?.alias?.id;
	return typeof id === 'object' ? id.read : id;
}

// known: data points the user has already selected
export function findSuggestions(
	sources: PowerSource[],
	objects: Record<string, SourceObject>,
	readings: Map<string, Reading>,
	known: string[],
): Suggestion[] {
	const excluded = new Set([...known, ...known.map(id => getAliasTarget(objects[id]))]);
	const available = new Set(sources.map(source => source.value));

	return sources.flatMap(({ value: powerId, label: name }) => {
		const reading = readings.get(powerId);
		const target = getAliasTarget(objects[powerId]);
		const isDuplicate = excluded.has(powerId) || (target && (excluded.has(target) || available.has(target)));
		const isCalculated = CALCULATED.test(target ?? powerId);
		// negative = generated (solar)
		if (!reading || reading.power < 0 || isDuplicate || isCalculated) {
			return [];
		}
		const scopes = getScopes(powerId, objects);
		const prefix = `${scopes.at(-1)}.`;
		const nearby = Object.fromEntries(Object.entries(objects).filter(([id]) => id.startsWith(prefix)));
		return [{ powerId, name, ...reading, ...findRelatedStates(powerId, scopes, nearby) }];
	});
}

function getCommonParent(ids: string[]): string {
	const parts = ids[0].split('.').slice(0, -1);
	while (parts.length && !ids.every(id => id.startsWith(`${parts.join('.')}.`))) {
		parts.pop();
	}
	return parts.join('.');
}

// Texts for the settings page
export function describeSuggestion(
	{ power, updatedAt, powerId, voltageId, currentId, switchId }: Suggestion,
	translate: (text: string, ...values: string[]) => string,
	language: string,
	now: number,
): SuggestionTexts {
	const dataPoints = [
		{ label: 'Power', id: powerId },
		{ label: 'Voltage', id: voltageId },
		{ label: 'Electric current', id: currentId },
		{ label: 'Switch', id: switchId },
	].flatMap(({ label, id }) => (id ? [{ label, id }] : []));
	const location = getCommonParent(dataPoints.map(({ id }) => id));
	const date = new Date(updatedAt).toLocaleDateString(language);
	return {
		value: `${(Math.round(power * 10) / 10).toLocaleString(language)} W`,
		hint: now - updatedAt > MAX_VALUE_AGE ? translate('No new value since %s, check the meter', date) : undefined,
		location,
		details: dataPoints
			.map(({ label, id }) => `${translate(label)}: ${id.slice(location ? location.length + 1 : 0)}`)
			.join(', '),
	};
}
