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

export function formatSuggestions(
	suggestions: Suggestion[],
	translate: (text: string, ...values: string[]) => string,
	language: string,
	now: number,
): string {
	return suggestions
		.map(({ name, power, updatedAt, powerId, voltageId, currentId, switchId }) => {
			const dataPoints = [
				['Power', powerId],
				['Voltage', voltageId],
				['Electric current', currentId],
				['Switch', switchId],
			].flatMap(([label, id]) => (label && id ? [`${translate(label)}: ${id}`] : []));
			const title = `${name} (${Math.round(power * 10) / 10} W)`;
			const date = new Date(updatedAt).toLocaleDateString(language);
			const hint =
				now - updatedAt > MAX_VALUE_AGE ? [translate('No new value since %s, check the meter', date)] : [];
			return [title, ...hint, ...dataPoints].join('\n');
		})
		.join('\n\n');
}
