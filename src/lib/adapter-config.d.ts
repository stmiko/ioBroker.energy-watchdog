// This file extends the AdapterConfig type from "@iobroker/types"
import type { DeviceConfig } from './deviceMonitor';

// Augment the globally declared type ioBroker.AdapterConfig
declare global {
	namespace ioBroker {
		interface AdapterConfig {
			/** Price of one kWh in the configured currency */
			pricePerKwh: number;
			/** Currency shown with the costs */
			currency: string;
			/** Hours without a new value after which a device is reported as silent (0 = off) */
			noDataHours: number;
			/** Instance of the messaging adapter that sends new warnings, empty = off */
			notifyInstance: string;
			/** Also send a message when a warning is over */
			notifyCleared: boolean;
			/** Data points of the devices that are monitored with default settings */
			selectedPowerIds: string[];
			/** Devices with individual settings */
			devices: DeviceConfig[];
		}
	}
}

// this is required so the above AdapterConfig is found by TypeScript / type checking
export {};
