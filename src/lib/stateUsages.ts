import type { DeviceConfig } from './deviceMonitor';

type ConfiguredDevice = Pick<DeviceConfig, 'enabled' | 'name' | 'powerId' | 'voltageId' | 'currentId' | 'switchId'>;

// Only what the user has configured, not the data points found automatically
export function getStateUsages(
	instance: string,
	devices: ConfiguredDevice[],
	ids: string[] | undefined,
): ioBroker.StateUsagesAnswer {
	const link = `#tab-instances/config/system.adapter.${instance}`;
	const usages: ioBroker.StateUsage[] = [];
	for (const { enabled, name, powerId, voltageId, currentId, switchId } of devices) {
		const add = (id: string | undefined, access: ioBroker.StateUsage['access']): void => {
			if (id && (!ids || ids.includes(id))) {
				usages.push({ id, access, where: [name || powerId], link, active: enabled });
			}
		};
		add(powerId, ['read', 'trigger']);
		add(voltageId, ['read']);
		add(currentId, ['read']);
		add(switchId, ['read', 'write']);
	}
	return { version: 1, usages };
}
