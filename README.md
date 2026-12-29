![Logo](admin/energy-watchdog.png)
# ioBroker.energy-watchdog

[![NPM version](https://img.shields.io/npm/v/iobroker.energy-watchdog.svg)](https://www.npmjs.com/package/iobroker.energy-watchdog)
[![Downloads](https://img.shields.io/npm/dm/iobroker.energy-watchdog.svg)](https://www.npmjs.com/package/iobroker.energy-watchdog)
![Number of Installations](https://iobroker.live/badges/energy-watchdog-installed.svg)
![Current version in stable repository](https://iobroker.live/badges/energy-watchdog-stable.svg)

[![NPM](https://nodei.co/npm/iobroker.energy-watchdog.png?downloads=true)](https://nodei.co/npm/iobroker.energy-watchdog/)

**Tests:** ![Test and Release](https://github.com/stmiko/ioBroker.energy-watchdog/workflows/Test%20and%20Release/badge.svg)

## energy-watchdog adapter for ioBroker

Detects standby consumption, failures and unusual power usage of metered devices

### Purpose
Smart plugs and energy meters deliver the current power of a device, but nobody watches these values all day. This adapter does, and warns when something is wrong:

| Warning | Meaning | Example |
| --- | --- | --- |
| Standby | The device needs more power in standby than usual, or it is hardly used and only draws standby power. The adapter calculates what this costs per year. | The TV does not switch off completely anymore and draws 20 W instead of 8 W |
| Failure | A device that has to run regularly has not been running for too long. | The freezer has stopped cooling |
| Unusually high consumption | The device needs much more power than usual, runs much longer or has used much more energy today. | Somebody forgot to switch off the fan heater |
| Slowly rising consumption | A device that runs around the clock needs more and more energy over the months. | The freezer is iced up or its seal is getting old |
| No new values | The meter has stopped sending values. | The plug has lost its Wi-Fi connection |

The adapter does not talk to the devices itself. It uses data points that already exist in ioBroker, no matter which adapter they belong to (e.g. Shelly, Zigbee, Homematic, Tasmota or MQTT). The only requirement is a data point with the current power in W, kW or mW.

It also

* calculates the [consumption and costs](#consumption) of each device for today, this month and this year, with the part used in standby,
* sends the warnings to your phone if you select a [messaging adapter](#notifications), and
* shows all devices with their power curve in an [overview](#overview).

The adapter only reports. It never switches a device on its own.

### Quick start
1. Open the settings of the instance. The instance has to be running, otherwise the list of devices stays empty.
2. Look at **Suggested devices**. Click on **Monitor** next to a device, or on **Monitor all**. You can also select devices in the list **Devices to monitor**. A meter appears there as soon as it has sent its first value.
3. Enter your price per kWh and save.

That is all. The adapter [learns](#learning) what is normal for each device and reports deviations.

### Suggested devices
The adapter searches all data points in ioBroker for meters that are not monitored yet. The settings show each device it found with its current power and the data points for power, voltage, current and switch. **Monitor** adds a device to **Devices to monitor**, **Ignore** adds it to **Ignored devices**. Nothing changes until you save.

An ignored device disappears from the suggestions and is not reported as a new device. Remove it from **Ignored devices** to get it suggested again.

These meters are not suggested, but can still be selected in **Devices to monitor**:

* data points of scripts, in `0_userdata` and of adapters that process the values of other meters (SourceAnalytix, statistics, linkeddevices, energiefluss, virtualpowermeter), they are often sums or copies,
* aliases of a meter that is already in the list, and
* meters with a negative power, e.g. a solar system.

If a meter has not sent a new value for more than 7 days, the settings show the date of its last value. Check such a meter first, the adapter cannot learn anything from it.

A meter for the whole house cannot be recognized. Remove it from the selection if you only want to monitor single devices.

#### New devices
The adapter searches for new devices when it starts and then every hour. Each new device is reported once in the log and, if you have selected a [messaging adapter](#notifications), also on your phone. It is not monitored until you add it. Devices that already exist at the first search are only shown in the settings.

### Learning
The adapter records the power of each device and learns from the last 28 normal days:

| Learned from the device | Warning |
| --- | --- |
| Power in standby and in use | **Standby**: for 2 hours more than 1.5 times the usual standby power, and at least 2 W more. The usual standby is not reported, the overview shows it with its costs per year. Devices that always need the same power, e.g. a router, and devices that run around the clock are not reported. |
| Longest pause between two runs | **Failure**: the pause is twice as long as usual, at least 1 hour. Only for devices that run around the clock, e.g. a freezer, a pump or a server. |
| Highest power | **Unusually high consumption**: more than 1.5 times the usual power for 10 minutes |
| Longest running time | **Unusually high consumption**: running for twice as long as usual, e.g. a forgotten fan heater |
| Consumption per day | **Unusually high consumption**: more than 1.5 times the highest normal day, e.g. a freezer with a broken seal |

* Learning takes 7 complete days, and the device must have been used on at least 3 of them. The overview shows the progress.
* Only days from midnight to midnight count, so the first day appears in the overview after the first full day. A day needs at least 19.2 recorded hours, the overview shows how many there are today.
* While learning, only high consumption above 2000 W for 1 hour is reported. Standby and failures are not reported yet.
* If a device was not used often enough within these 7 days, standby is reported at 0.5 to 15 W for 2 hours until its normal use is known.
* Days with a warning are not learned. If the higher consumption lasts for a whole week, it becomes the new normal. A failure never becomes normal.
* If something unusual happens in the first week, e.g. during a holiday, the limits get better as soon as normal days follow.

#### Slowly rising consumption
The learned values follow a slow change, so the adapter also compares longer periods: the average of the last 28 days with the same period 3 months ago. A rise of more than 25 % and at least 0.1 kWh per day is reported.

* Only devices that run around the clock are checked. Other devices often need more simply because they are used more.
* The first result is available after about 4 months. Only days with at least 20 recorded hours count, 21 of them in each period.
* As soon as there is data from the year before, the consumption must also be higher than at that time. Until then the warning can appear in summer, when a freezer normally needs more.
* If the consumption stays at the higher level, the warning ends after about 3 months.

### Settings
| Setting | Description |
| --- | --- |
| Devices to monitor | Devices whose normal use is learned and monitored |
| Ignored devices | Devices that are not suggested anymore |
| Not included in the totals | Meters that already contain other devices, e.g. the meter of the whole house. Otherwise `total` counts the consumption twice. |
| Price per kWh | Used to calculate the costs. With a changing price enter your average price, it is used for costs per year. |
| Currency | Shown with the costs |
| Report missing values after | Hours without a new value until "No new values" is reported, for all devices. 0 switches this check off. For devices that are [online](#meters-that-only-send-changes) an unchanged value is accepted for up to 7 days. |
| Data point with the current price | Only for tariffs with a [changing price](#changing-price), otherwise empty |
| Send warnings with | Messaging adapter for the [notifications](#notifications), empty = off |
| Send a monthly report | Sends the consumption of the last month on the first day of each month |
| Also report when a warning is over | Sends a second message as soon as the condition is no longer met |

#### Changing price
For tariffs whose price changes, e.g. every hour, select a data point that always contains the current price, e.g. from the adapter tibberlink. The consumption is then calculated with the price of that time.

* Prices in cents (ct, cent, øre) or per MWh are converted if the unit of the data point is set correctly. Without a unit the price has to be in your currency per kWh.
* The last price stays valid until a new one arrives. If there is none yet, **Price per kWh** is used.
* Costs per year are always calculated with **Price per kWh**, because the price of a single hour says nothing about a whole year.

#### Meters that only send changes
Some meters send nothing while the power stays the same, e.g. at a socket that is switched off. If the device has a data point that shows whether it is online, the last value stays valid as long as the device is online and its adapter is running. The adapter keeps learning and counting, and nothing is reported.

The value is no longer trusted and "No new values" is reported if it is older than 7 days, or if it shows a running device although its socket is switched off. Some devices stay online although their meter has stopped sending, e.g. a Shelly in another network whose CoAP messages do not reach ioBroker.

Without such a data point the adapter cannot tell a lost meter from an unchanged value. Increase **Report missing values after** for these devices or switch it off with 0.

### Individual settings
Most devices do not need an individual entry. Use one if you want to

* select the data points for voltage, current or switch yourself,
* give the device another name, or
* use **fixed limits** instead of the learned ones.

Click on **+** to add a device. An entry replaces the selection in **Devices to monitor** for the same data point, so the device does not have to be selected there.

**Note:** As long as none of the three rules is activated, the adapter learns the normal use of the device. As soon as you activate a rule, only the activated rules with their fixed limits apply.

#### Device
| Setting | Description |
| --- | --- |
| Active | Without this check mark the device is not monitored, not even if it is selected in **Devices to monitor** |
| Name | Required and must be unique. It is used in the warnings and for the object ID. If you rename the device, its objects are created again under the new ID. |
| Data point with the power in W | Required. Values in kW and mW are converted if the unit of the data point is set correctly. |
| Data point with the voltage / with the current | Optional, only shown in the overview. If empty, the adapter searches in the same device. |
| Data point that switches the device | Optional, for the switch in the overview. If empty, the adapter searches in the same device. |

#### Detect standby
| Setting | Default | Description |
| --- | --- | --- |
| Off below | 0.5 W | Below this power the device counts as switched off and not as standby |
| Standby up to | 15 W | Up to this power the device counts as being in standby, above it as in use |
| Report after | 120 min | How long the device has to be in standby without interruption |

#### Detect failure
| Setting | Default | Description |
| --- | --- | --- |
| Not running below | 5 W | Below this power the device counts as not running |
| Report after | 180 min | How long the device has to be below this power without interruption |

#### Detect unusually high consumption
| Setting | Default | Description |
| --- | --- | --- |
| Unusual above | 2000 W | Above this power the consumption counts as unusual |
| Report after | 60 min | How long the power has to stay above the limit without interruption |

A single value outside of the range restarts the time of a rule. A warning disappears by itself as soon as its condition is no longer met.

#### Example: freezer with fixed limits
A freezer cools in cycles, with breaks between them. Only a break that is much longer than usual is a failure. Look at the power curve in the overview to see how long the normal breaks are and choose a clearly longer time for **Report after**. Leave **Detect standby** off, the breaks are normal.

If the socket is switched off, the device does not run either. The warning is then "Socket is switched off" instead of "Possible failure". After switching on, the time starts again. This needs a data point for the switch. If you switch off such a device on purpose, use fixed limits without **Detect failure**.

#### Example: coffee machine
This coffee machine draws 2.4 W in standby and should be reported after 30 minutes instead of 2 hours. The switch belongs to another device in ioBroker and is therefore selected by hand.

### Overview
The tab **Overview** shows voltage, current, power, consumption, active warnings and the power curve of the last 1, 6 or 24 hours of each monitored device. Devices with a switch can be switched on and off there.

* The adapter records the curve itself. It starts when a device is added.
* Below the consumption you see the time of the last value and the progress of the learning, later the highest normal power and consumption per day, and the usual standby with its costs per year. These costs only include the time the device is usually in standby.
* Only existing values are shown. Devices without any power value are only listed by name below the others.
* If voltage, current or switch are missing, the adapter could not assign them clearly, e.g. for a plug with several sockets. Select them in the individual settings.
* Devices without a switch only show whether they are on or off, based on their power and the limit **Off below**.

### States
| State | Description |
| --- | --- |
| `info.activeWarnings` | Number of active warnings |
| `info.messages` | Active warnings as text, one per line |
| `info.localMessages` | Active warnings in the language of your ioBroker system, one per line |
| `info.devicesJson` | All devices as [table for visualizations](#visualization), updated every 30 seconds |
| `total.power` | Current power of all devices in W |
| `total.today.*`, `month.*`, `year.*`, `yesterday.*`, `lastMonth.*` | [Consumption](#consumption) of all devices, with the same states as for a single device |
| `devices.<device>.status` | Status as text: the active warning, otherwise off, standby or in use, with the progress of the learning |
| `devices.<device>.usualPower` | Highest normal power in W, empty until it is learned |
| `devices.<device>.usualStandbyPower` | Usual power in standby in W, 0 = no standby, empty until it is learned |
| `devices.<device>.usualStandbyCostPerYear` | Costs per year of the usual standby, empty until they are learned |
| `devices.<device>.power` | Current power in W |
| `devices.<device>.lastValue` | Time of the last value from the meter, updated every 30 seconds |
| `devices.<device>.standby` | Higher standby than usual, or in standby for too long |
| `devices.<device>.failure` | Possible failure, or the socket was switched off for too long |
| `devices.<device>.highPower` | Unusually high consumption |
| `devices.<device>.rising` | Slowly rising consumption |
| `devices.<device>.noData` | No new values |
| `devices.<device>.standbyPower` | Average power in W during the reported standby, otherwise 0 |
| `devices.<device>.today.*`, `month.*`, `year.*`, `yesterday.*`, `lastMonth.*` | [Consumption](#consumption): `energy` (kWh), `cost`, `standbyEnergy` (kWh) and `standbyCost` |
| `devices.<device>.standbyCostPerYear` | Costs per year if the device stayed in this standby all the time, otherwise 0 |

### Visualization
All states can be used directly in vis and other visualizations. For a list of all devices select `info.devicesJson` in a JSON table widget. New devices appear there by themselves. The columns are `name`, `status`, `power`, `energyToday`, `costToday`, `energyMonth`, `costMonth`, `energyYear`, `costYear`, `standbyCostPerYear` (usual standby) and `warning`.

### Consumption
The adapter adds up the power of each device to the real consumption in kWh and its costs for today, this month and this year. The part that was used in standby is shown separately.

* The values start at 0 when you install this version or add a device. Nothing is calculated for the time before.
* The costs use the price at the time of the consumption. A new price does not change the past.
* The time while the adapter is stopped and the time with the warning "No new values" are not counted.
* Standby is counted from the first minute, but not for devices without standby and not with fixed limits without **Detect standby**.
* Completed days are kept for 400 days and completed months for 5 years, also for devices that are not monitored anymore. They are used for `yesterday` and `lastMonth`, the monthly report and to detect a slowly rising consumption.
* `yesterday` and `lastMonth` are empty if nothing was recorded in that time.
* The totals add up the devices that are monitored now. If you remove a device, its consumption is no longer included.
* The accuracy depends on how often the meter sends its power. The values can differ slightly from the counter of the meter.

### Notifications
Select your messaging adapter under **Send warnings with** in the settings to get warnings on your phone. Telegram, Pushover, email, Signal (signal-cmb) and WhatsApp (whatsapp-cmb) are supported. The adapter has to be installed and set up already, the message goes to its default recipients. **Send test message** checks the connection without saving.

* Each warning is sent once, in the language of your ioBroker system.
* With **Also report when a warning is over** you also get a message when everything is back to normal.
* **Send a monthly report** sends the consumption, the costs, the change and the three largest consumers after 8 a.m. on the first day of each month. The first report comes when the month in which you switched it on is over. The change only includes devices that were recorded in both months.
* If the messaging adapter is not running, the warnings are sent as soon as it was started.
* Warnings that are already active when you set up the notifications are not sent.

For other ways, e.g. a voice output, react to `info.messages` in a script:

```javascript
on({ id: 'energy-watchdog.0.info.messages', change: 'ne' }, obj => {
	if (obj.state.val) {
		log(obj.state.val);
	}
});
```

## Changelog
<!--
	Placeholder for the next version (at the beginning of the line):
	### **WORK IN PROGRESS**
-->
### **WORK IN PROGRESS**
* (stmiko) The suggested devices are easier to read and can be added to the monitored devices with one click
* (stmiko) Suggested devices can be ignored, they are not suggested or reported anymore

### 0.6.3 (2026-12-29)
* (stmiko) Added the consumption of yesterday and last month as states
* (stmiko) A monthly report can be sent with the messaging adapter
* (stmiko) States with the value 0 or false are no longer marked as substitute values

### 0.6.2 (2026-12-29)
* (stmiko) The overview shows the time of the last value, how much of today is recorded and why a device does not learn
* (stmiko) Added the time of the last value as a state
* (stmiko) The suggestions point out meters that have not sent anything for more than 7 days

### 0.6.1 (2026-12-29)
* (stmiko) Old values of a device that is online are not used anymore after 7 days or if its socket is switched off

### 0.6.0 (2026-12-28)
* (stmiko) The consumption of completed days and months is stored
* (stmiko) A slowly rising consumption of devices that run around the clock is reported
* (stmiko) The price can be read from a data point for tariffs with a changing price

### 0.5.0 (2026-12-28)
* (stmiko) Added the power, consumption and costs of all devices together, meters of the whole house can be excluded
* (stmiko) Added the status as text and the learned values of each device
* (stmiko) Added a JSON table of all devices for visualizations
* (stmiko) Added the active warnings in the system language

### 0.4.0 (2026-12-28)
* (stmiko) Standby is only reported if it is higher than usual, the overview shows the usual standby with its costs per year
* (stmiko) Devices that are online but only send changes are learned completely and not reported as missing
* (stmiko) New devices are reported once and suggested for monitoring

### 0.3.1 (2026-12-28)
* (stmiko) Standby is not reported anymore while the normal use of a device is being learned

### 0.3.0 (2026-12-27)
* (stmiko) The settings suggest suitable devices with their data points
* (stmiko) The help for the device selection is shown in all languages

### 0.2.1 (2026-12-27)
* (stmiko) No failure is reported right after switching on a socket, the time starts again

### 0.2.0 (2026-12-27)
* (stmiko) The adapter learns the normal use of each device and reports deviations, no limits have to be set
* (stmiko) Failures of devices that run around the clock are detected automatically
* (stmiko) Individual devices without an activated rule are monitored with learned limits

### 0.1.3 (2026-12-27)
* (stmiko) The warning says that the socket is switched off instead of reporting a possible failure
* (stmiko) Objects of removed devices are kept if they have custom settings, e.g. history
* (stmiko) Values of devices are only used if they are confirmed (ack)
* (stmiko) Devices whose IDs differ only in upper and lower case are reported as duplicates
* (stmiko) Data points without unit and role are only found by English names
* (stmiko) Added an own icon

### 0.1.2 (2026-12-27)
* (stmiko) js-controller 7.0.7 or newer is required
* (stmiko) Fixed devices with names in other scripts, e.g. Cyrillic, that were not monitored
* (stmiko) Fixed the overview that could stop updating after a restart of the adapter
* (stmiko) Names of objects changed by the user are kept
* (stmiko) Names of new objects are available in all languages
* (stmiko) States are only written if something has changed
* (stmiko) Admin shows which data points are used by the adapter
* (stmiko) The overview hides missing values and devices without power values
* (stmiko) Data points that have never sent a value are no longer offered in the device selection

### 0.1.1 (2026-12-27)
* (stmiko) Fixed a test on Windows that prevented the publication of version 0.1.0

### 0.1.0 (2026-12-27)
* (stmiko) Added the consumption and costs of each device for today, this month and this year, with the part used in standby
* (stmiko) Added notifications: new warnings are sent with Telegram, Pushover, email, Signal or WhatsApp
* (stmiko) Extended the documentation: purpose, all settings and individual settings

### 0.0.3 (2026-12-26)
* (stmiko) Updated the contact address

### 0.0.2 (2026-12-26)
* (stmiko) Completed the translations of the settings page
* (stmiko) Added an overview with voltage, current, power curve and on/off switch of each device (requires admin 7.7.28)
* (stmiko) Added a list of all power meters found: select the devices, save, done
* (stmiko) Added detection of unusually high consumption: warns when the power stays above a limit for too long
* (stmiko) initial release

## License
MIT License

Copyright (c) 2026 stmiko <gaschwenski@gmail.com>

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.