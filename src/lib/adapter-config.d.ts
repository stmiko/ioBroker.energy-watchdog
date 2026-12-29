// This file extends the AdapterConfig type from "@iobroker/types"
import type { DeviceConfig } from './deviceMonitor';

// Augment the globally declared type ioBroker.AdapterConfig
declare global {
	namespace ioBroker {
		interface AdapterConfig {
			pricePerKwh: number; // per kWh
			priceId: string; // changing price, empty = always pricePerKwh
			currency: string;
			noDataHours: number; // 0 = off
			notifyInstance: string; // e.g. telegram.0, empty = off
			notifyCleared: boolean;
			monthlyReport: boolean;
			selectedPowerIds: string[]; // devices with default limits
			ignoredPowerIds: string[]; // never suggested
			excludedPowerIds: string[]; // not in the totals
			devices: DeviceConfig[]; // individual settings
		}
	}
}

// this is required so the above AdapterConfig is found by TypeScript / type checking
export {};
