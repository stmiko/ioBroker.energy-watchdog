/** The commands `onMessage` answers; `write` = it changes something */
export const COMMANDS: { command: string; write: boolean }[] = [
	{ command: 'help', write: false },
	{ command: 'getPowerSources', write: false },
	{ command: 'getDevices', write: false },
	{ command: 'getPowerHistory', write: false },
	{ command: 'getOverviewUrl', write: false },
];

export const HELP = `ioBroker.energy-watchdog: monitors the power of metered devices and warns about long standby, failures,
unusually high consumption and missing values. The active warnings can be read from the states; the adapter does not switch devices.

Commands (sendTo energy-watchdog.0):
- help {}: this text; answer {help, commands}
- getPowerSources: only for the settings page
- getDevices {}: monitored devices with their current values; answer {language, devices: [{id, name, power (W), voltage (V),
  current (A), on, switch, warnings}]}, unknown values are null. switch = data point that switches the device
- getPowerHistory {id}: power of a device of the last 24 hours, id from getDevices; answer {points: [[time in ms, W], ...]},
  a value is valid until the next one
- getOverviewUrl: only for the settings page

States (energy-watchdog.0.*):
- info.activeWarnings: number of active warnings
- info.messages: the active warnings as English text, one per line
- devices.<device>.*: power (W), standby, failure, highPower, noData (true = warning), standbyPower (W), standbyCostPerYear

Notes:
- Show the names of the devices, not the IDs.
- A warning is a hint based on limits, not a proven defect.`;
