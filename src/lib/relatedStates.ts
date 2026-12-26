/**
 * Search for the voltage, the current and the switch that belong to a data point with the power.
 * This file only works on the objects passed to it, so the search can be tested without a running system.
 */
import { isPowerSource, type SourceObject } from './powerSources';

/** Data points that belong to the same device as the power */
export interface RelatedStates {
	/** ID of the data point with the voltage */
	voltageId?: string;
	/** ID of the data point with the current */
	currentId?: string;
	/** ID of the data point that switches the device */
	switchId?: string;
}

/** Factors to convert the unit of a data point to V */
export const VOLTAGE_FACTORS: Record<string, number> = { mV: 0.001, V: 1, kV: 1000 };
/** Factors to convert the unit of a data point to A */
export const CURRENT_FACTORS: Record<string, number> = { mA: 0.001, A: 1 };

/** Roles that do not say what a data point contains */
const GENERIC_ROLES = ['', 'state', 'value'];
/** Supply of the electronics, not the voltage at the socket */
const INTERNAL_VOLTAGE = /batter|operating|supply/i;

function lastPart(id: string): string {
	return id.slice(id.lastIndexOf('.') + 1);
}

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
		isMeasurement(id, obj, 'value.voltage', VOLTAGE_FACTORS, /(^|[_-])(voltage|spannung)$/i)
	);
}

function isCurrent(id: string, obj: SourceObject): boolean {
	return isMeasurement(id, obj, 'value.current', CURRENT_FACTORS, /(^|[_-])(current|strom)$/i);
}

function isSwitch(id: string, obj: SourceObject): boolean {
	const { type, role = '', write } = obj.common ?? {};
	if (obj.type !== 'state' || write === false) {
		return false;
	}
	if (['switch', 'switch.power', 'switch.light'].includes(role)) {
		return true;
	}
	return (
		type === 'boolean' && ['', 'state'].includes(role) && /^(state|switch|on|onoff|schalter)$/i.test(lastPart(id))
	);
}

/**
 * Returns the parts of the object tree that belong to the device, the closest one first.
 * Without a device object only the direct parent is used, because the next level can contain other devices.
 *
 * @param powerId - ID of the data point with the power
 * @param parents - Existing parent objects by ID
 */
export function getScopes(powerId: string, parents: Record<string, SourceObject>): string[] {
	const parts = powerId.split('.');
	const scopes: string[] = [];
	// The first two parts are the adapter instance
	for (let length = parts.length - 1; length > 2; length--) {
		const scope = parts.slice(0, length).join('.');
		scopes.push(scope);
		if (parents[scope]?.type === 'device') {
			return scopes;
		}
	}
	return scopes.slice(0, 1);
}

/**
 * Finds the data points that belong to the same device as the power.
 * If it is not clear which one belongs to the power, nothing is returned: switching the wrong device is dangerous.
 *
 * @param powerId - ID of the data point with the power
 * @param scopes - Result of getScopes()
 * @param objects - All states in these scopes by ID
 */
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
		// Several meters of a device can share one voltage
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

/**
 * Converts the value of a switch to on or off.
 *
 * @param value - Value of the data point
 */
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

/**
 * Returns the value to write to a switch.
 *
 * @param on - Requested status
 * @param type - Type of the data point
 * @param max - Highest value of a numeric data point
 */
export function getSwitchValue(on: boolean, type: string | undefined, max?: number): boolean | number | string {
	if (type === 'number') {
		return on ? (max ?? 1) : 0;
	}
	if (type === 'string') {
		return on ? 'ON' : 'OFF';
	}
	return on;
}
