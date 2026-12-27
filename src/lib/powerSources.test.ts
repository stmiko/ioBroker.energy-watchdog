import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { COMMANDS, HELP } from './help';
import { findPowerSources, hasId, isMeasured, isPowerSource, sourceToId, type SourceObject } from './powerSources';

function state(common: SourceObject['common']): SourceObject {
	return { type: 'state', common: { type: 'number', read: true, ...common } };
}

describe('powerSources => isPowerSource', () => {
	it('accepts measured power in every supported unit', () => {
		for (const unit of ['mW', 'W', 'kW']) {
			assert.equal(isPowerSource('a.0.b.x', state({ role: 'value.power', unit })), true, unit);
		}
	});

	it('accepts values without unit by role or ID', () => {
		assert.equal(isPowerSource('a.0.b.x', state({ role: 'value.power' })), true);
		assert.equal(isPowerSource('mqtt.0.plug.ENERGY_Power', state({ role: 'state' })), true);
		assert.equal(isPowerSource('mqtt.0.plug.power', state({ role: 'state' })), true);
	});

	it('rejects energy meters, switches, set points and other values', () => {
		assert.equal(isPowerSource('a.0.b.power', state({ role: 'value.power', unit: 'kWh' })), false);
		assert.equal(isPowerSource('a.0.b.power', state({ type: 'boolean', role: 'switch.power' })), false);
		assert.equal(isPowerSource('a.0.b.limit', state({ role: 'level.power', unit: 'W' })), false);
		assert.equal(isPowerSource('a.0.b.temperature', state({ role: 'value.temperature' })), false);
		assert.equal(isPowerSource('mqtt.0.plug.powerFactor', state({ role: 'state' })), false);
		assert.equal(isPowerSource('a.0.b', { type: 'channel', common: { name: 'W' } }), false);
	});
});

describe('powerSources => findPowerSources', () => {
	const power = { role: 'value.power', unit: 'W' };

	it('shows the name of the device and leaves out own data points', () => {
		const objects: Record<string, SourceObject> = {
			'shelly.0.plug': { type: 'device', common: { name: 'Fridge' } },
			'shelly.0.plug.relay': { type: 'channel', common: { name: 'Relay 0' } },
			'shelly.0.plug.relay.Power': state({ name: 'Power', ...power }),
			'alias.0.tv': { type: 'channel', common: { name: { en: 'TV', de: 'Fernseher' } as ioBroker.Translated } },
			'alias.0.tv.power': state({ name: 'Power', ...power }),
			'energy-watchdog.0.devices.x.power': state(power),
		};
		assert.deepEqual(
			findPowerSources(objects, 'energy-watchdog.0', 'de').map(({ value, label }) => [value, label]),
			[
				['alias.0.tv.power', 'Fernseher'],
				['shelly.0.plug.relay.Power', 'Fridge'],
			],
		);
	});

	it('distinguishes several meters of one device', () => {
		const objects: Record<string, SourceObject> = {
			'a.0.strip': { type: 'device', common: { name: 'Strip' } },
			'a.0.strip.p1': state({ name: 'Socket 1', ...power }),
			'a.0.strip.p2': state({ name: 'Socket 2', ...power }),
		};
		assert.deepEqual(
			findPowerSources(objects, 'x.0', 'en').map(source => source.label),
			['Strip - Socket 1', 'Strip - Socket 2'],
		);
	});

	it('creates a single ID part', () => {
		assert.equal(sourceToId('shelly.0.SHPLG#1#1.Relay0.Power'), 'shelly_0_SHPLG_1_1_Relay0_Power');
	});
});

describe('powerSources => isMeasured', () => {
	const value = (ack: boolean): ioBroker.State => ({ val: 5, ack, ts: 0, lc: 0, from: '' });

	it('ignores values of devices that are not confirmed', () => {
		assert.equal(isMeasured('shelly.0.plug.power', value(true)), true);
		assert.equal(isMeasured('shelly.0.plug.power', value(false)), false);
	});

	it('accepts all values written by scripts', () => {
		for (const id of ['0_userdata.0.power', 'javascript.0.power', 'alias.0.power']) {
			assert.equal(isMeasured(id, value(false)), true);
		}
	});
});

describe('powerSources => hasId', () => {
	it('ignores upper and lower case', () => {
		assert.equal(hasId(new Set(['mqtt_0_Plug']), 'mqtt_0_plug'), true);
		assert.equal(hasId(new Set(['mqtt_0_Plug']), 'mqtt_0_plug2'), false);
	});
});

describe('help', () => {
	it('describes exactly the commands of the message handler', () => {
		// CRLF on Windows
		const source = readFileSync(join(__dirname, '../main.ts'), 'utf8').replace(/\r\n/g, '\n');
		const start = source.indexOf('private async handleMessage(');
		const handler = source.slice(start, source.indexOf('\n\t}\n', start));
		const handled = [...handler.matchAll(/case '([^']+)':/g)].map(match => match[1]);
		assert.deepEqual(handled.sort(), COMMANDS.map(entry => entry.command).sort());
		for (const { command } of COMMANDS) {
			assert.ok(HELP.includes(`- ${command}`), command);
		}
	});
});
