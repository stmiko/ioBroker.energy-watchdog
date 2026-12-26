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

### Configuration
1. Open the settings of the instance. The list **Devices to monitor** shows all data points with a power (W, kW or mW), no matter which adapter they belong to.
2. Select the devices and save. Standby (0.5 to 15 W for 2 hours) and unusually high consumption (above 2000 W for 1 hour) are reported.

Under **Individual settings** you can optionally set other limits for a device or detect failures, e.g. of a freezer.

### Overview
The tab **Overview** of the settings shows voltage, current, power and the power curve of the last 24 hours of each monitored device. Devices with a switch can be switched on and off there.

Voltage, current and switch are searched in the same device as the power. If they are not found, select them under **Individual settings**. Devices without a switch only show whether they are on or off, based on their power. The curve is recorded by the adapter itself and starts when a device is added.

### States
* `info.activeWarnings`: number of active warnings
* `info.messages`: active warnings as text
* `devices.*`: power, warnings and standby costs of each device

## Changelog
<!--
	Placeholder for the next version (at the beginning of the line):
	### **WORK IN PROGRESS**
-->
### **WORK IN PROGRESS**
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