import { addUp, round, type Consumption, type Period } from './energyMeter';

export interface DeviceSummary {
	powerId: string;
	name: string;
	status: string;
	power: number | undefined; // W, undefined = unknown
	hasWarning: boolean;
	standbyCostPerYear: number | null;
	consumption: Record<Period, Consumption>;
}

export interface Total {
	power: number; // W
	consumption: Record<Period, Consumption>;
}

// excluded: e.g. the meter of the whole house, it already contains the other devices
export function getCounted<T extends { powerId: string }>(devices: T[], excluded: string[]): T[] {
	// the same meter can be configured twice with different names
	return [...new Map(devices.map(device => [device.powerId, device])).values()].filter(
		({ powerId }) => !excluded.includes(powerId),
	);
}

export function getTotal(devices: DeviceSummary[], excluded: string[]): Total {
	const counted = getCounted(devices, excluded);
	const getConsumption = (period: Period): Consumption => addUp(counted.map(device => device.consumption[period]));
	return {
		// negative = generated (solar)
		power: round(
			counted.reduce((sum, { power }) => sum + Math.max(0, power ?? 0), 0),
			2,
		),
		consumption: { today: getConsumption('today'), month: getConsumption('month'), year: getConsumption('year') },
	};
}

// The keys are the columns of table widgets, renaming one breaks existing views
export function getTable(devices: DeviceSummary[]): string {
	return JSON.stringify(
		devices.map(({ name, status, power, hasWarning, standbyCostPerYear, consumption }) => ({
			name,
			status,
			power: power ?? null,
			energyToday: consumption.today.energy,
			costToday: consumption.today.cost,
			energyMonth: consumption.month.energy,
			costMonth: consumption.month.cost,
			energyYear: consumption.year.energy,
			costYear: consumption.year.cost,
			standbyCostPerYear,
			warning: hasWarning,
		})),
	);
}
