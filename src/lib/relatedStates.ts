import { isPowerSource, lastPart, type SourceObject } from './powerSources';

export interface RelatedStates {
	voltageId?: string;
	currentId?: string;
	switchId?: string;
}

export interface Reachability {
	id: string;
	onlineValue: boolean;
}

export const VOLTAGE_FACTORS: Record<string, number> = { mV: 0.001, V: 1, kV: 1000 };
export const CURRENT_FACTORS: Record<string, number> = { mA: 0.001, A: 1 };

export const MAX_VALUE_AGE = 7 * 24 * 3_600_000;
const SWITCH_DELAY = 5 * 60_000; // the meter needs a moment after switching

const GENERIC_ROLES = ['', 'state', 'value'];
const INTERNAL_VOLTAGE = /batter|operating|supply/i; // supply of the electronics, not mains

function isMeasurement(
	id: string,
	obj: SourceObject,
	role: string,
	units: Record<string, number>,
	name: RegExp,
): boolean {
	const common = obj.common ?? {};
	const ownRole = common.role ?? '';
	if (obj.type !== 'state' || common.type !== 'number' || common.read === false || ownRole.startsWith('level')) {
		return false;
	}
	if (common.unit) {
		return units[common.unit] !== undefined;
	}
	return ownRole === role || (GENERIC_ROLES.includes(ownRole) && name.test(lastPart(id)));
}

function isVoltage(id: string, obj: SourceObject): boolean {
	return (
		!INTERNAL_VOLTAGE.test(lastPart(id)) &&
		!obj.common?.role?.includes('battery') &&
		isMeasurement(id, obj, 'value.voltage', VOLTAGE_FACTORS, /(^|[_-])voltage$/i)
	);
}

function isCurrent(id: string, obj: SourceObject): boolean {
	return isMeasurement(id, obj, 'value.current', CURRENT_FACTORS, /(^|[_-])current$/i);
}

function isSwitch(id: string, obj: SourceObject): boolean {
	const { type, role = '', write } = obj.common ?? {};
	if (obj.type !== 'state' || write === false) {
		return false;
	}
	if (['switch', 'switch.power', 'switch.light'].includes(role)) {
		return true;
	}
	return type === 'boolean' && ['', 'state'].includes(role) && /^(state|switch|on|onoff)$/i.test(lastPart(id));
}

// Closest scope first. Without a device object only the direct parent, the next level may hold other devices.
export function getScopes(powerId: string, parents: Record<string, SourceObject>): string[] {
	const parts = powerId.split('.');
	const scopes: string[] = [];
	// 0 and 1 are the adapter instance
	for (let length = parts.length - 1; length > 2; length--) {
		const scope = parts.slice(0, length).join('.');
		scopes.push(scope);
		if (parents[scope]?.type === 'device') {
			return scopes;
		}
	}
	return scopes.slice(0, 1);
}

// Returns nothing if it is ambiguous, switching the wrong device is dangerous.
export function findRelatedStates(
	powerId: string,
	scopes: string[],
	objects: Record<string, SourceObject>,
): RelatedStates {
	const result: RelatedStates = {};
	const ids = Object.keys(objects).sort((a, b) => a.localeCompare(b, 'en', { numeric: true }));

	for (const scope of scopes) {
		const inScope = ids.filter(id => id.startsWith(`${scope}.`));
		const isShared = inScope.some(id => id !== powerId && isPowerSource(id, objects[id]));
		const voltages = inScope.filter(id => isVoltage(id, objects[id]));
		// one voltage for several sockets is fine
		if (!isShared || voltages.length === 1) {
			result.voltageId ??= voltages[0];
		}
		if (!isShared) {
			result.currentId ??= inScope.find(id => isCurrent(id, objects[id]));
			result.switchId ??= inScope.find(id => isSwitch(id, objects[id]));
		}
	}
	return result;
}

function getReachability(id: string, obj: SourceObject): Reachability | undefined {
	const { type, role = '' } = obj.common ?? {};
	const name = lastPart(id);
	// STICKY_UNREACH of Homematic stays true until the user resets it
	if (obj.type !== 'state' || type !== 'boolean' || /sticky/i.test(name)) {
		return undefined;
	}
	if (['indicator.maintenance.unreach', 'indicator.unreach'].includes(role)) {
		return { id, onlineValue: false };
	}
	const hasName = ['', 'state', 'indicator'].includes(role) && /^(online|available|reachable|alive)$/i.test(name);
	return role === 'indicator.reachable' || hasName ? { id, onlineValue: true } : undefined;
}

// Finds out where the device reports if it is online, closest scope first
export function findReachability(
	scopes: string[],
	parents: Record<string, SourceObject>,
	objects: Record<string, SourceObject>,
): Reachability | undefined {
	for (const scope of scopes) {
		const { onlineId, offlineId } = parents[scope]?.common?.statusStates ?? {};
		const id = onlineId || offlineId;
		if (id) {
			// short IDs are relative to the device
			return { id: id.split('.').length > 2 ? id : `${scope}.${id}`, onlineValue: !!onlineId };
		}
		for (const id of Object.keys(objects).sort()) {
			const found = id.startsWith(`${scope}.`) && getReachability(id, objects[id]);
			if (found) {
				return found;
			}
		}
	}
	return undefined;
}

export function isOn(value: unknown): boolean | null {
	if (typeof value === 'boolean') {
		return value;
	}
	if (typeof value === 'number') {
		return value > 0;
	}
	if (typeof value === 'string') {
		const text = value.trim().toLowerCase();
		if (['on', 'true', '1'].includes(text)) {
			return true;
		}
		if (['off', 'false', '0'].includes(text)) {
			return false;
		}
	}
	return null;
}

// Some devices stay online although their meter does not send anything anymore
export function isStillValid(
	value: { isRunning: boolean; updatedAt: number },
	switchState: { val: unknown; lc: number } | null | undefined,
	now: number,
): boolean {
	const isSwitchedOff = isOn(switchState?.val) === false && now - (switchState?.lc ?? now) > SWITCH_DELAY;
	return now - value.updatedAt <= MAX_VALUE_AGE && !(value.isRunning && isSwitchedOff);
}

export function getSwitchValue(on: boolean, type: string | undefined, max?: number): boolean | number | string {
	if (type === 'number') {
		return on ? (max ?? 1) : 0;
	}
	if (type === 'string') {
		return on ? 'ON' : 'OFF';
	}
	return on;
}
