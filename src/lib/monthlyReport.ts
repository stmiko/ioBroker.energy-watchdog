import { addUp, type StoredConsumption } from './energyMeter';

export interface MonthlyConsumption {
	name: string;
	current?: StoredConsumption;
	before?: StoredConsumption; // the month before
}

export interface ReportOptions {
	language: string;
	currency: string;
	translate: (text: string, ...values: string[]) => string;
}

const MIN_RECORDED = 0.8; // of a month
const LARGEST = 3;

function isComplete(month: StoredConsumption | undefined): month is StoredConsumption {
	if (!month) {
		return false;
	}
	const [year, number] = month.key.split('-').map(Number);
	const days = new Date(year, number, 0).getDate();
	return (month.hours ?? 0) >= MIN_RECORDED * days * 24;
}

// Only devices with two complete months, a new device is not a higher consumption
function getChange(devices: MonthlyConsumption[]): number | undefined {
	const comparable = devices.filter(({ current, before }) => isComplete(current) && isComplete(before));
	const sum = (key: 'current' | 'before'): number =>
		comparable.reduce((result, device) => result + (device[key]?.energy ?? 0), 0);
	const before = sum('before');
	return before > 0 ? Math.round((sum('current') / before - 1) * 100) : undefined;
}

// Returns undefined if nothing was recorded
export function createReport(
	devices: MonthlyConsumption[],
	{ language, currency, translate }: ReportOptions,
): string | undefined {
	const recorded = devices.flatMap(({ name, current }) => (current ? [{ name, ...current }] : []));
	if (!recorded.length) {
		return undefined;
	}
	const format = (value: number, digits: number): string =>
		value.toLocaleString(language, { minimumFractionDigits: digits, maximumFractionDigits: digits });
	const formatBoth = (energy: number, cost: number): string =>
		`${format(energy, 1)} kWh, ${format(cost, 2)} ${currency}`;

	const [year, month] = recorded[0].key.split('-').map(Number);
	const title = new Date(year, month - 1).toLocaleDateString(language, { month: 'long', year: 'numeric' });
	const total = addUp(recorded);
	const lines = [
		`${translate('Monthly report')}: ${title}`,
		`${translate('Consumption')}: ${formatBoth(total.energy, total.cost)}`,
		`${translate('thereof standby')}: ${formatBoth(total.standbyEnergy, total.standbyCost)}`,
	];
	const change = getChange(devices);
	if (change !== undefined) {
		lines.push(translate('Compared with the month before: %s', `${change > 0 ? '+' : ''}${change} %`));
	}
	if (!devices.every(({ current }) => isComplete(current))) {
		lines.push(translate('Not all devices were recorded for the whole month.'));
	}
	const largest = recorded.sort((a, b) => b.energy - a.energy).slice(0, LARGEST);
	return [
		...lines,
		'',
		`${translate('Largest consumers')}:`,
		...largest.map(({ name, energy, cost }) => `${name}: ${formatBoth(energy, cost)}`),
	].join('\n');
}
