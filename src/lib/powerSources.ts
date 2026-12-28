export const UNIT_FACTORS: Record<string, number> = { mW: 0.001, W: 1, kW: 1000 };

export interface PowerSource {
	value: string;
	label: string;
	description: string;
	noTranslation: true;
}

export interface SourceObject {
	type: string;
	common?: {
		name?: ioBroker.StringOrTranslated;
		type?: string;
		role?: string;
		unit?: string;
		read?: boolean;
		write?: boolean;
		statusStates?: { onlineId?: string; offlineId?: string };
		alias?: { id?: string | { read?: string } };
	};
}

const POWER_ID = /(^|[_-])(power|watts?)$/i; // for states without unit and role, e.g. from MQTT

export function lastPart(id: string): string {
	return id.slice(id.lastIndexOf('.') + 1);
}

export function isPowerSource(id: string, obj: SourceObject): boolean {
	const { type, role = '', unit, read } = obj.common ?? {};
	if (obj.type !== 'state' || type !== 'number' || read === false) {
		return false;
	}
	// set points, not measurements
	if (role.startsWith('level')) {
		return false;
	}
	if (unit) {
		return UNIT_FACTORS[unit] !== undefined;
	}
	if (role === 'value.power') {
		return true;
	}
	return ['', 'state', 'value'].includes(role) && POWER_ID.test(lastPart(id));
}

function getText(name: ioBroker.StringOrTranslated | undefined, language: ioBroker.Languages): string {
	return (typeof name === 'object' ? (name[language] ?? name.en) : name)?.trim() ?? '';
}

export function getDeviceName(id: string, objects: Record<string, SourceObject>, language: ioBroker.Languages): string {
	const parts = id.split('.');
	let parentName = '';
	// 0 and 1 are the adapter instance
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
			// several meters per device, e.g. power strips
			const detail = getText(objects[id].common?.name, language) || id;
			const label = (count.get(name) ?? 0) > 1 && detail !== name ? `${name} - ${detail}` : name;
			return { value: id, label, description: id, noTranslation: true };
		})
		.sort((a, b) => a.label.localeCompare(b.label) || a.value.localeCompare(b.value));
}

// Scripts often write their own data points without ack, aliases pass it on
export function isMeasured(id: string, state: ioBroker.State): boolean {
	return state.ack || /^(0_userdata|javascript|alias)\./.test(id);
}

export function hasId(ids: Iterable<string>, id: string): boolean {
	return [...ids].some(entry => entry.toLowerCase() === id.toLowerCase());
}

export function sourceToId(powerId: string): string {
	return powerId.replace(/[^A-Za-z0-9-]+/g, '_');
}
