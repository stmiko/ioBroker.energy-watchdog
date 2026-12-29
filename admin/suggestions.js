// Loaded by the "custom" element of jsonConfig as a module federation remote
let React;

export async function init(shared) {
	const [react] = Object.values(shared.react);
	React = (await react.get())();
}

export function get() {
	return () => ({ default: { Suggestions } });
}

function Suggestions({ alive, data, onChange, oContext, theme }) {
	const { createElement, useEffect, useState } = React;
	const { adapterName, forceUpdate, instance, socket } = oContext;
	const [answer, setAnswer] = useState(null);

	const { devices = [], ignoredPowerIds = [], selectedPowerIds = [] } = data;
	const known = [...selectedPowerIds, ...devices.map(({ powerId }) => powerId), ...ignoredPowerIds];
	const knownText = known.join(',');

	useEffect(() => {
		let isOutdated = false;
		if (alive) {
			socket
				.sendTo(`${adapterName}.${instance}`, 'getSuggestions', { known: knownText })
				.then(result => !isOutdated && setAnswer(result))
				.catch(error => console.error(`Cannot load the suggested devices: ${error}`));
		}
		return () => {
			isOutdated = true;
		};
	}, [adapterName, alive, instance, knownText, socket]);

	if (!alive || !answer?.suggestions) {
		return null;
	}
	const { labels } = answer;
	// a clicked device disappears at once, not only with the next answer
	const suggestions = answer.suggestions.filter(({ powerId }) => !known.includes(powerId));

	function add(attr, ids) {
		const changed = { ...data, [attr]: [...(data[attr] ?? []), ...ids] };
		onChange(changed, undefined, () => forceUpdate([attr], changed));
	}

	function button(label, isPrimary, onClick) {
		const { contrastText, main } = theme.palette.primary;
		const style = {
			background: isPrimary ? main : 'transparent',
			border: `1px solid ${main}`,
			borderRadius: 4,
			color: isPrimary ? contrastText : 'inherit',
			cursor: 'pointer',
			font: 'inherit',
			padding: '6px 14px',
		};
		return createElement('button', { type: 'button', style, onClick }, label);
	}

	function row({ powerId, name, value, hint, location, details }) {
		const small = { fontSize: 12, opacity: 0.75 };
		return createElement(
			'div',
			{
				key: powerId,
				style: {
					alignItems: 'center',
					borderBottom: '1px solid rgba(128, 128, 128, 0.3)',
					display: 'flex',
					flexWrap: 'wrap',
					gap: 8,
					padding: '8px 0',
				},
			},
			createElement(
				'div',
				{ style: { flex: '1 1 240px', minWidth: 0, overflowWrap: 'anywhere' } },
				createElement('div', null, createElement('b', null, name), ` (${value})`),
				hint && createElement('div', { style: { color: '#d9730d' } }, hint),
				createElement('div', { style: small }, location),
				createElement('div', { style: small }, details),
			),
			button(labels.monitor, true, () => add('selectedPowerIds', [powerId])),
			button(labels.ignore, false, () => add('ignoredPowerIds', [powerId])),
		);
	}

	const ids = suggestions.map(({ powerId }) => powerId);
	return createElement(
		'div',
		{ style: { width: '100%' } },
		ids.length ? suggestions.map(row) : labels.empty,
		ids.length > 1 &&
			createElement(
				'div',
				{ style: { paddingTop: 12 } },
				button(labels.monitorAll, false, () => add('selectedPowerIds', ids)),
			),
	);
}
