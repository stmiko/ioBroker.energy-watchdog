const CENT = /^(ct|cents?|¢|øre|öre|ore)(\W|$)/i;

// Converts prices like ct/kWh or €/MWh to the main unit per kWh
export function getPriceFactor(unit = ''): number {
	return (CENT.test(unit.trim()) ? 0.01 : 1) * (/mwh$/i.test(unit.trim()) ? 0.001 : 1);
}
