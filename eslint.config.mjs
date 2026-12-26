// ioBroker eslint template configuration file for js and ts files
// Please note that esm or react based modules need additional modules loaded.
import config from '@iobroker/eslint-config';

export default [
	...config,
	{
		// Every code file of the project is checked. Only generated folders are left out.
		ignores: ['.dev-server/', 'build/'],
	},
	{
		// Comments cannot switch off rules
		linterOptions: { noInlineConfig: true },
	},
	{
		// Runs in the browser, "io" comes from the socket library of admin
		files: ['admin/*.js'],
		languageOptions: {
			sourceType: 'script',
			globals: {
				document: 'readonly',
				io: 'readonly',
				localStorage: 'readonly',
				location: 'readonly',
				matchMedia: 'readonly',
				window: 'readonly',
			},
		},
	},
	{
		// Functions provided by the test runner
		files: ['test/**/*.js'],
		languageOptions: { globals: { it: 'readonly' } },
	},
	{
		// you may disable some 'jsdoc' warnings - but using jsdoc is highly recommended
		// as this improves maintainability. jsdoc warnings will not block build process.
		rules: {
			// 'jsdoc/require-jsdoc': 'off',
			// 'jsdoc/require-param': 'off',
			// 'jsdoc/require-param-description': 'off',
			// 'jsdoc/require-returns-description': 'off',
			// 'jsdoc/require-returns-check': 'off',
		},
	},
];
