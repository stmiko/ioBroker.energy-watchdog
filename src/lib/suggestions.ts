import type { PowerSource, SourceObject } from './powerSources';
import { findRelatedStates, getScopes, type RelatedStates } from './relatedStates';

export interface Suggestion extends RelatedStates {
	powerId: string;
	name: string;
	power: number; // W
}

// often sums or copies of other meters
const CALCULATED =
	/^(0_userdata|javascript|sourceanalytix|statistics|linkeddevices|energiefluss(-erweitert)?|virtualpowermeter)\./;

function getAliasTarget(obj: SourceObject | undefined): string | undefined {
	const id = obj?.common?.alias?.id;
	return typeof id === 'object' ? id.read : id;
}

// powers: last values in W, known: data points the user has already selected
export function findSuggestions(
	sources: PowerSource[],
	objects: Record<string, SourceObject>,
	powers: Map<string, number>,
	known: string[],
): Suggestion[] {
	const excluded = new Set([...known, ...known.map(id => getAliasTarget(objects[id]))]);
	const available = new Set(sources.map(source => source.value));

	return sources.flatMap(({ value: powerId, label: name }) => {
		const power = powers.get(powerId);
		const target = getAliasTarget(objects[powerId]);
		const isDuplicate = excluded.has(powerId) || (target && (excluded.has(target) || available.has(target)));
		const isCalculated = CALCULATED.test(target ?? powerId);
		// negative = generated (solar)
		if (power === undefined || power < 0 || isDuplicate || isCalculated) {
			return [];
		}
		const scopes = getScopes(powerId, objects);
		const prefix = `${scopes.at(-1)}.`;
		const nearby = Object.fromEntries(Object.entries(objects).filter(([id]) => id.startsWith(prefix)));
		return [{ powerId, name, power, ...findRelatedStates(powerId, scopes, nearby) }];
	});
}

export function formatSuggestions(suggestions: Suggestion[], translate: (text: string) => string): string {
	return suggestions
		.map(({ name, power, powerId, voltageId, currentId, switchId }) => {
			const dataPoints = [
				['Power', powerId],
				['Voltage', voltageId],
				['Electric current', currentId],
				['Switch', switchId],
			].flatMap(([label, id]) => (label && id ? [`${translate(label)}: ${id}`] : []));
			return [`${name} (${Math.round(power * 10) / 10} W)`, ...dataPoints].join('\n');
		})
		.join('\n\n');
}
