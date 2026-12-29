'use strict';

(() => {
	const VALUES_INTERVAL = 3_000;
	const HISTORY_INTERVAL = 60_000;
	const ANSWER_TIMEOUT = 10_000;
	const HOUR = 3_600_000;
	const RANGES = [1, 6, 24];
	const WARNINGS = {
		standby: 'In standby for too long',
		failure: 'Possible failure',
		highPower: 'Unusually high consumption',
		rising: 'Consumption is slowly rising',
		noData: 'No new values',
	};
	const PERIODS = { today: 'Today', month: 'This month', year: 'This year' };
	const MARGIN = { left: 48, right: 8, top: 10, bottom: 20 };

	const instance = `energy-watchdog.${Number(new URLSearchParams(location.search).get('instance')) || 0}`;
	const toolbar = document.getElementById('toolbar');
	const message = document.getElementById('message');
	const list = document.getElementById('devices');
	const skipped = document.getElementById('skipped');

	const cards = new Map();
	let texts = {};
	let language;
	let range = 24;
	let loading = false;

	const theme = localStorage.getItem('App.themeName') === 'auto' ? null : localStorage.getItem('App.theme');
	const isDark = theme ? theme === 'dark' : matchMedia('(prefers-color-scheme: dark)').matches;
	document.documentElement.dataset.theme = isDark ? 'dark' : 'light';

	// <admin>/adapter/energy-watchdog/overview.html, maybe behind a proxy with a sub path
	const socket = io.connect(new URL('../../', location.href).href.split('?')[0], { name: 'energy-watchdog' });

	function t(key, ...values) {
		return values.reduce((text, value) => text.replace('%s', () => value), texts[key] || key);
	}

	function element(tag, className, text) {
		const node = document.createElement(tag);
		if (className) {
			node.className = className;
		}
		if (text !== undefined) {
			node.textContent = text;
		}
		return node;
	}

	function svg(tag, attributes, text) {
		const node = document.createElementNS('http://www.w3.org/2000/svg', tag);
		for (const [name, value] of Object.entries(attributes)) {
			node.setAttribute(name, value);
		}
		if (text !== undefined) {
			node.textContent = text;
		}
		return node;
	}

	function format(value, unit, digits) {
		return value === null
			? '-'
			: `${value.toLocaleString(language, { minimumFractionDigits: digits, maximumFractionDigits: digits })}\u00a0${unit}`;
	}

	function formatPower(value) {
		return format(value, 'W', value !== null && Math.abs(value) < 100 ? 1 : 0);
	}

	function showMessage(text) {
		message.textContent = text;
		message.hidden = !text;
	}

	function send(command, data) {
		return new Promise((resolve, reject) => {
			window.setTimeout(() => reject(new Error('timeout')), ANSWER_TIMEOUT);
			socket.emit('sendTo', instance, command, data, answer => {
				if (answer && typeof answer === 'object' && !answer.error) {
					resolve(answer);
				} else {
					reject(new Error(String(answer?.error ?? answer)));
				}
			});
		});
	}

	async function loadTexts(newLanguage) {
		try {
			const response = await fetch(`i18n/${encodeURIComponent(newLanguage)}.json`);
			texts = response.ok ? await response.json() : {};
		} catch {
			// fall back to the keys (English)
			texts = {};
		}
		language = newLanguage;
		document.documentElement.lang = language;
		toolbar.setAttribute('aria-label', t('Period'));
	}

	function roundUp(value) {
		const power = 10 ** Math.floor(Math.log10(value));
		return [1, 2, 4, 5, 10].map(factor => factor * power).find(limit => limit >= value);
	}

	function drawChart(card) {
		const { chart, points } = card;
		const now = Date.now();
		const start = now - range * HOUR;
		// the last older point is still valid at the start
		const first = Math.max(
			0,
			points.findLastIndex(point => point[0] <= start),
		);
		const visible = points.slice(first).map(([ts, power]) => [Math.max(ts, start), power]);
		if (!visible.length) {
			chart.replaceChildren(element('p', 'empty', t('No values recorded yet')));
			return;
		}

		const width = chart.clientWidth;
		const height = chart.clientHeight;
		if (!width) {
			return;
		}
		const powers = visible.map(point => point[1]);
		const highest = Math.max(...powers);
		const top = roundUp(Math.max(highest, 1));
		// solar can be negative
		const lowest = Math.min(...powers);
		const bottom = lowest < 0 ? -roundUp(Math.max(-lowest, 1)) : 0;
		const right = width - MARGIN.right;
		const base = height - MARGIN.bottom;
		const x = ts => MARGIN.left + ((ts - start) / (now - start)) * (right - MARGIN.left);
		const y = power => base - ((power - bottom) / (top - bottom)) * (base - MARGIN.top);

		const label = `${t('Power')}, ${range} h: ${formatPower(lowest)} - ${formatPower(highest)}`;
		const root = svg('svg', { viewBox: `0 0 ${width} ${height}`, role: 'img', 'aria-label': label });
		for (const value of bottom < 0 ? [bottom, 0, top] : [0, top / 2, top]) {
			root.append(
				svg('line', { class: 'grid', x1: MARGIN.left, x2: right, y1: y(value), y2: y(value) }),
				svg(
					'text',
					{ x: MARGIN.left - 6, y: y(value) + 4, 'text-anchor': 'end' },
					`${value.toLocaleString(language)} W`,
				),
			);
		}
		const formatTime = ts => new Date(ts).toLocaleTimeString(language, { hour: '2-digit', minute: '2-digit' });
		for (const [part, anchor] of [
			[0, 'start'],
			[0.5, 'middle'],
			[1, 'end'],
		]) {
			const ts = start + part * (now - start);
			root.append(svg('text', { x: x(ts), y: height - 4, 'text-anchor': anchor }, formatTime(ts)));
		}

		let path = `M${x(visible[0][0])},${y(visible[0][1])}`;
		for (const [ts, power] of visible.slice(1)) {
			path += `H${x(ts)}V${y(power)}`;
		}
		root.append(svg('path', { class: 'curve', d: `${path}H${x(now)}` }));

		const cursor = svg('line', { class: 'cursor', y1: MARGIN.top, y2: base });
		const dot = svg('circle', { class: 'dot', r: 5 });
		const hover = svg('g', { visibility: 'hidden' });
		hover.append(cursor, dot);
		root.append(hover);
		const tooltip = element('div', 'tooltip');
		tooltip.hidden = true;

		root.addEventListener('pointermove', event => {
			const position = event.clientX - root.getBoundingClientRect().left;
			const ts = start + ((position - MARGIN.left) / (right - MARGIN.left)) * (now - start);
			const point = visible.findLast(entry => entry[0] <= ts);
			if (!point || ts > now) {
				hideTooltip();
				return;
			}
			hover.setAttribute('visibility', 'visible');
			cursor.setAttribute('x1', position);
			cursor.setAttribute('x2', position);
			dot.setAttribute('cx', position);
			dot.setAttribute('cy', y(point[1]));
			tooltip.textContent = `${formatTime(ts)}: ${formatPower(point[1])}`;
			tooltip.hidden = false;
			const space = tooltip.offsetWidth + 10;
			tooltip.style.left = `${position + space > width ? position - space : position + 10}px`;
		});
		function hideTooltip() {
			hover.setAttribute('visibility', 'hidden');
			tooltip.hidden = true;
		}
		root.addEventListener('pointerleave', hideTooltip);
		card.isHovered = () => !tooltip.hidden;
		chart.replaceChildren(root, tooltip);
	}

	function toggle(card) {
		const { device } = card;
		const target = device.switch;
		const on = !device.on;
		if (!on && !window.confirm(t('Switch off "%s"?', device.name))) {
			return;
		}
		card.status.disabled = true;
		// command, the device adapter confirms with ack
		socket.emit('setState', target.id, { val: on ? target.onValue : target.offValue, ack: false }, error => {
			card.status.disabled = false;
			if (error) {
				window.alert(t('Switching failed: %s', String(error)));
			}
			void loadValues();
		});
	}

	function createCard(device) {
		const root = element('section', 'device');
		const head = element('div', 'head');
		const name = element('h2');
		const status = element(device.switch ? 'button' : 'span', 'status');
		const statusText = element('span');
		head.append(name, status);
		status.append(statusText);
		const values = element('dl', 'values');
		const fields = ['Voltage', 'Electric current', 'Power'].map(label => {
			const group = element('div');
			const value = element('dd');
			group.append(element('dt', '', t(label)), value);
			values.append(group);
			return value;
		});
		const consumption = element('table', 'consumption');
		const header = element('tr');
		header.append(element('td'));
		for (const label of ['Consumption', 'Costs', 'thereof standby']) {
			const cell = element('th', '', t(label));
			cell.scope = 'col';
			header.append(cell);
		}
		consumption.append(header);
		const periods = Object.entries(PERIODS).map(([period, label]) => {
			const row = element('tr');
			const title = element('th', '', t(label));
			title.scope = 'row';
			const cells = [element('td'), element('td'), element('td')];
			row.append(title, ...cells);
			consumption.append(row);
			return { period, cells };
		});
		const warning = element('p', 'warning');
		const details = element('p', 'details');
		const chart = element('div', 'chart');
		root.append(head, values, warning, consumption, details, chart);
		list.append(root);

		const card = {
			root,
			name,
			status,
			statusText,
			fields,
			periods,
			warning,
			details,
			chart,
			device,
			points: [],
			isHovered: () => false,
		};
		if (device.switch) {
			status.type = 'button';
			status.setAttribute('role', 'switch');
			status.append(element('span', 'track'));
			status.addEventListener('click', () => toggle(card));
		}
		return card;
	}

	function getLearningTexts({ days, needed, hoursToday, hoursNeeded, power, energy, standby }, hasNoData, currency) {
		const lines = [];
		if (power !== undefined) {
			lines.push(t('Usually up to %s', `${formatPower(power)}, ${format(energy, 'kWh', 2)} / 24 h`));
			if (standby) {
				const cost = format(standby.costPerYear, currency, 2);
				lines.push(t('Usual standby: %s, %s per year', formatPower(standby.power), cost));
			}
		} else {
			lines.push(
				days < needed
					? t('Learning the normal use: %s days', `${days}/${needed}`)
					: t('Not used often enough to learn the normal use'),
			);
		}
		if (hasNoData) {
			lines.push(t('Learning is paused, the meter does not send new values'));
		} else if (power === undefined) {
			const hours = [hoursToday, hoursNeeded].map(value => format(value, 'h', 1));
			lines.push(t('Recorded today: %s. The day counts after midnight if it has at least %s.', ...hours));
		}
		return lines;
	}

	function getDetails({ learning, lastValue, warnings }, currency) {
		const lines = learning ? getLearningTexts(learning, warnings.includes('noData'), currency) : [];
		if (lastValue) {
			const time = new Date(lastValue).toLocaleString(language, { dateStyle: 'medium', timeStyle: 'short' });
			lines.push(t('Last value: %s', time));
		}
		return lines.join('\n');
	}

	function getWarningText(key, isOff, learning) {
		if (key === 'failure' && isOff) {
			return 'Socket is switched off';
		}
		return key === 'standby' && learning?.power !== undefined ? 'Higher standby than usual' : WARNINGS[key];
	}

	function updateCard(card, device, currency) {
		card.device = device;
		card.name.textContent = device.name;
		card.statusText.textContent = t(device.on === null ? 'Unknown' : device.on ? 'On' : 'Off');
		if (device.switch) {
			card.status.setAttribute('aria-checked', String(device.on === true));
			card.status.setAttribute('aria-label', device.name);
		}
		const values = [
			[device.voltage, format(device.voltage, 'V', 1)],
			[device.current, format(device.current, 'A', 2)],
			[device.power, formatPower(device.power)],
		];
		values.forEach(([value, text], index) => {
			card.fields[index].textContent = text;
			card.fields[index].parentElement.hidden = value === null;
		});
		for (const { period, cells } of card.periods) {
			const { energy, cost, standbyEnergy, standbyCost } = device.consumption[period];
			cells[0].textContent = format(energy, 'kWh', 2);
			cells[1].textContent = format(cost, currency, 2);
			cells[2].textContent = `${format(standbyEnergy, 'kWh', 2)} / ${format(standbyCost, currency, 2)}`;
		}
		const isOff = device.switch && device.on === false;
		card.warning.textContent = device.warnings
			.map(key => t(getWarningText(key, isOff, device.learning)))
			.join(', ');
		card.warning.hidden = !device.warnings.length;
		card.details.textContent = getDetails(device, currency);
		card.details.hidden = !card.details.textContent;
	}

	async function loadHistory(id, card) {
		try {
			card.points = (await send('getPowerHistory', { id })).points;
			if (!card.isHovered()) {
				drawChart(card);
			}
		} catch {
			// reported by loadValues()
		}
	}

	function loadAllHistory() {
		return Promise.all([...cards].map(([id, card]) => loadHistory(id, card)));
	}

	async function loadValues() {
		if (loading || document.hidden) {
			return;
		}
		loading = true;
		try {
			const answer = await send('getDevices', {});
			if (answer.language !== language) {
				await loadTexts(answer.language);
			}
			const devices = answer.devices.filter(device => device.power !== null);
			const names = answer.devices.filter(device => device.power === null).map(device => device.name);
			const ids = new Set(devices.map(device => device.id));
			for (const [id, card] of cards) {
				if (!ids.has(id)) {
					card.root.remove();
					cards.delete(id);
				}
			}
			for (const device of devices) {
				let card = cards.get(device.id);
				if (card && !card.device.switch !== !device.switch) {
					card.root.remove();
					card = undefined;
				}
				if (!card) {
					card = createCard(device);
					cards.set(device.id, card);
					void loadHistory(device.id, card);
				}
				updateCard(card, device, answer.currency);
			}
			toolbar.hidden = !cards.size;
			skipped.textContent = t('Not shown, because there are no power values: %s', names.join(', '));
			skipped.hidden = !names.length;
			showMessage(
				answer.devices.length ? '' : t('No devices are monitored yet. Select them in the settings and save.'),
			);
		} catch {
			showMessage(t('No connection to the adapter'));
		} finally {
			loading = false;
		}
	}

	for (const hours of RANGES) {
		const button = element('button', '', `${hours} h`);
		button.type = 'button';
		button.setAttribute('aria-pressed', String(hours === range));
		button.addEventListener('click', () => {
			range = hours;
			for (const other of toolbar.children) {
				other.setAttribute('aria-pressed', String(other === button));
			}
			cards.forEach(drawChart);
		});
		toolbar.append(button);
	}

	function refresh() {
		void loadValues();
		void loadAllHistory();
	}

	socket.on('connect', () => socket.emit('authenticate', refresh));
	socket.on('disconnect', () => showMessage(t('No connection to the adapter')));
	window.addEventListener('resize', () => cards.forEach(drawChart));
	document.addEventListener('visibilitychange', () => !document.hidden && refresh());
	window.setInterval(loadValues, VALUES_INTERVAL);
	window.setInterval(() => !document.hidden && loadAllHistory(), HISTORY_INTERVAL);
})();
