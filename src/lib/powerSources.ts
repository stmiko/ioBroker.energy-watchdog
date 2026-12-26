/**
 * Search for data points with the power of a device, no matter which adapter they belong to.
 * This file only works on the objects passed to it, so the search can be tested without a running system.
 */

/** Factors to convert the unit of a data point to W */
export const UNIT_FACTORS: Record<string, number> = { mW: 0.001, W: 1, kW: 1000 };

/** Entry of the device selection in the admin UI */
export interface PowerSource {
	/** ID of the data point */
	value: string;
	/** Name of the device */
	label: string;
	/** Shown below the name */
	description: string;
	/** The name comes from the user and must not be translated */
	noTranslation: true;
}

/** The part of an ioBroker object that is needed for the search */
export interface SourceObject {
	/** Object type */
	type: string;
	/** Common properties */
	common?: {
		name?: ioBroker.StringOrTranslated;
		type?: string;
		role?: string;
		unit?: string;
		read?: boolean;
		write?: boolean;
	};
}

/** Last part of the ID of data points without unit and role, e.g. values mirrored by MQTT */
const POWER_ID = /(^|[_-])(power|leistung|watts?)$/i;

/**
 * Checks whether an object is a data point with the current power.
 *
 * @param id - Object ID
 * @param obj - Object
 */
export function isPowerSource(id: string, obj: SourceObject): boolean {
	const { type, role = '', unit, read } = obj.common ?? {};
	if (obj.type !== 'state' || type !== 'number' || read === false) {
		return false;
	}
	// Set points and limits are no measured values
	if (role.startsWith('level')) {
		return false;
	}
	if (unit) {
		return UNIT_FACTORS[unit] !== undefined;
	}
	if (role === 'value.power') {
		return true;
	}
	return ['', 'state', 'value'].includes(role) && POWER_ID.test(id.slice(id.lastIndexOf('.') + 1));
}

/**
 * Returns a name in the given language.
 *
 * @param name - Name of an object
 * @param language - Preferred language
 */
function getText(name: ioBroker.StringOrTranslated | undefined, language: ioBroker.Languages): string {
	return (typeof name === 'object' ? (name[language] ?? name.en) : name)?.trim() ?? '';
}

/**
 * Finds the name of the device a data point belongs to.
 *
 * @param id - ID of the data point
 * @param objects - Objects by ID, including the parents of the data point
 * @param language - Preferred language
 */
export function getDeviceName(id: string, objects: Record<string, SourceObject>, language: ioBroker.Languages): string {
	const parts = id.split('.');
	let parentName = '';
	// The first two parts are the adapter instance
	for (let length = parts.length - 1; length > 2; length--) {
		const parent = objects[parts.slice(0, length).join('.')];
		const name = getText(parent?.common?.name, language);
		if (name && parent.type === 'device') {
			return name;
		}
		parentName ||= name;
	}
	return parentName || getText(objects[id]?.common?.name, language) || id;
}

/**
 * Finds all data points with a power.
 *
 * @param objects - All states and their parents by ID
 * @param namespace - Own instance, its data points are left out
 * @param language - Preferred language
 */
export function findPowerSources(
	objects: Record<string, SourceObject>,
	namespace: string,
	language: ioBroker.Languages,
): PowerSource[] {
	const found = Object.keys(objects)
		.filter(id => !id.startsWith(`${namespace}.`) && !id.startsWith('system.') && isPowerSource(id, objects[id]))
		.map(id => ({ id, name: getDeviceName(id, objects, language) }));

	const count = new Map<string, number>();
	for (const { name } of found) {
		count.set(name, (count.get(name) ?? 0) + 1);
	}

	return found
		.map(({ id, name }): PowerSource => {
			// A device can have several meters, e.g. one per socket
			const detail = getText(objects[id].common?.name, language) || id;
			const label = (count.get(name) ?? 0) > 1 && detail !== name ? `${name} - ${detail}` : name;
			return { value: id, label, description: id, noTranslation: true };
		})
		.sort((a, b) => a.label.localeCompare(b.label) || a.value.localeCompare(b.value));
}

/**
 * Converts the ID of a data point into a single part of an object ID.
 *
 * @param powerId - ID of the data point
 */
export function sourceToId(powerId: string): string {
	return powerId.replace(/[^A-Za-z0-9-]+/g, '_');
}
