export const COMMANDS: { command: string; write: boolean }[] = [
	{ command: 'help', write: false },
	{ command: 'getPowerSources', write: false },
	{ command: 'getSuggestions', write: false },
	{ command: 'getIgnorableSources', write: false },
	{ command: 'getDevices', write: false },
	{ command: 'getPowerHistory', write: false },
	{ command: 'getOverviewUrl', write: false },
	{ command: 'getStateUsages', write: false },
	{ command: 'testNotification', write: true },
];

export const HELP = `ioBroker.energy-watchdog: monitors the power of metered devices and warns about unusual standby, failures,
unusually high or slowly rising consumption and missing values. The active warnings can be read from the states; the adapter does not switch devices.

Commands (sendTo energy-watchdog.0):
- help {}: this text; answer {help, commands}
- getPowerSources: only for the settings page
- getSuggestions {}: metered devices that are neither monitored nor ignored; answer {suggestions: [{powerId, name, power (W), updatedAt (time in ms), voltageId,
  currentId, switchId}]}. The user adds them in the settings of the instance
- getIgnorableSources: only for the settings page
- getDevices {}: monitored devices with their current values; answer {language, currency, devices: [{id, name, power (W), voltage (V),
  current (A), on, switch, warnings, lastValue (time in ms), learning, consumption: {today, month, year}}]}, unknown values are null. Each period has
  {energy (kWh), cost, standbyEnergy (kWh), standbyCost}; standby is a part of energy and cost. learning: {days, needed, hoursToday, hoursNeeded, power, energy, standby: {power, costPerYear}} =
  normal days learned so far and needed, highest normal power (W) and consumption per day (kWh), usual standby (W), null = fixed limits set by the user. switch = data point that switches the device
- getPowerHistory {id}: power of a device of the last 24 hours, id from getDevices; answer {points: [[time in ms, W], ...]},
  a value is valid until the next one
- getOverviewUrl: only for the settings page
- getStateUsages {ids?}: configured data points of the devices; answer {version, usages: [{id, access, where, link, active}]}
- testNotification {instance}: sends a test message to the user with a messaging adapter, e.g. "telegram.0";
  answer {result} or {error}

States (energy-watchdog.0.*):
- info.activeWarnings: number of active warnings
- info.messages: the active warnings as English text, one per line; info.localMessages: the same in the system language
- info.devicesJson: JSON table of all devices for visualizations
- total.power (W), total.today|month|year.*: all devices together, without the meters the user has excluded
- devices.<device>.*: power (W), lastValue (time in ms), standby, failure, highPower, rising, noData (true = warning; failure is also true if
  the socket was switched off for too long, see info.messages), standbyPower (W), standbyCostPerYear, status (text in the system
  language), usualPower (W), usualStandbyPower (W), usualStandbyCostPerYear (learned, null = not known yet)
- devices.<device>.today|month|year|yesterday|lastMonth.*: energy (kWh), cost, standbyEnergy (kWh), standbyCost, calculated from the power

Notes:
- Show the names of the devices, not the IDs.
- The limits are learned from the normal use of each device within a week, unless the user has set fixed limits.
- A warning is a hint based on limits, not a proven defect.`;
