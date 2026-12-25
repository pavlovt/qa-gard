// Runs a project's flows without the dashboard, for CI: one after the other, each in a
// headless browser, and ends with an exit code a pipeline can act on.
//
//   pnpm suite <repository> [--flows a,b] [--devices desktop,phone] [--breaks] [--limit <usd>] [--base-url <url>] [--out <folder>]
//
// It needs ANTHROPIC_API_KEY and spends real tokens. Test accounts come from the
// environment: QA_GARD_ACCOUNT_<ROLE>_USERNAME, _PASSWORD, _TOTP and _EMAIL.
import { appendFileSync, mkdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { ClaudeExecutor } from '@qa-gard/browser';
import { accountFromEnv, Device, entryOf, factLines, layout } from '@qa-gard/core';
import { exitCode, markdown } from './report.js';
import { limitProblem, loadSuite, runSuite } from './suite.js';

/** Ends with a message and the code for "no verdict". */
function fail(reason: string): never {
	console.error(`qa-gard: ${reason}`);
	process.exit(2);
}

const { values, positionals } = (() => {
	try {
		return parseArgs({
			allowPositionals: true,
			options: {
				flows: { type: 'string' },
				devices: { type: 'string' },
				breaks: { type: 'boolean', default: false },
				'base-url': { type: 'string' },
				out: { type: 'string' },
				limit: { type: 'string' },
			},
		});
	} catch (error) {
		// an option that is not known is no verdict on the app: 2, not the 1 of a failed check
		return fail(error instanceof Error ? error.message : String(error));
	}
})();
// pnpm runs a script in its package's folder; INIT_CWD is where the command was typed
const from = process.env.INIT_CWD ?? process.cwd();
const root = resolve(from, positionals[0] ?? '.');
const out = values.out ? resolve(from, values.out) : null;

if (!process.env.ANTHROPIC_API_KEY) fail('ANTHROPIC_API_KEY is not set');
const limit = values.limit === undefined ? undefined : Number(values.limit);
// written so that a value that is no number fails too
if (limit !== undefined && !(limit > 0)) fail('--limit takes a number of US dollars above 0');

const listed = (text: string) =>
	text
		.split(',')
		.map((part) => part.trim())
		.filter(Boolean);
const flows = values.flows === undefined ? undefined : listed(values.flows);
// an empty list would run every flow, which is not what was typed
if (flows && !flows.length) fail('--flows takes the ids of flows, with commas between');
const devices = values.devices === undefined ? undefined : listed(values.devices).map((name) => Device.safeParse(name));
if (devices && (!devices.length || devices.some((device) => !device.success))) {
	fail(`--devices takes ${Device.options.join(' or ')}, or both with a comma between`);
}

const suite = (() => {
	try {
		return loadSuite(root, {
			breaks: values.breaks,
			...(devices ? { devices: devices.flatMap((device) => (device.success ? [device.data] : [])) } : {}),
			...(flows ? { flows } : {}),
			...(values['base-url'] ? { baseUrl: values['base-url'] } : {}),
		});
	} catch (error) {
		return fail(error instanceof Error ? error.message : String(error));
	}
})();
if (suite.items.length === 0 && suite.broken.length === 0) fail(`${root} has no flow to run`);
const unpriced = limit === undefined ? null : limitProblem(suite.config);
if (unpriced) fail(unpriced);

const stopping = new AbortController();
// `on`, not `once`: a second Ctrl+C must not end this process before the app it started
for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP'] as const) process.on(signal, () => stopping.abort());

const results = await runSuite(suite, {
	signal: stopping.signal,
	...(limit === undefined ? {} : { limit }),
	log: (line) => console.log(line),
	account: (role) => accountFromEnv(role, process.env),
	executor: (item, onUsage) => {
		// `@` is not a character for a folder name everywhere
		const run = entryOf(item.flow.id, item.device).replace('@', '--on-');
		const dir = out ? join(out, item.variant ? `${run}--${item.variant}` : run) : null;
		return new ClaudeExecutor({
			models: suite.config.models,
			language: suite.config.language,
			...(suite.config.browser ? { browser: suite.config.browser } : {}),
			knowledge: factLines(suite.facts),
			uploads: join(suite.root, layout.files),
			onUsage,
			...(dir
				? {
						saveScreenshot: async (name: string, jpeg: Buffer) => {
							mkdirSync(dir, { recursive: true });
							writeFileSync(join(dir, name), jpeg);
							return name;
						},
					}
				: {}),
		});
	},
	// a runner that broke down is no verdict on the app: 2, not the 1 of a failed check
}).catch((error: unknown) => fail(`the suite could not be run: ${error instanceof Error ? error.message : error}`));

const report = markdown(results, { baseUrl: suite.config.baseUrl });
console.log(`\n${report}`);
let written = true;
try {
	if (out) {
		mkdirSync(out, { recursive: true });
		writeFileSync(join(out, 'report.md'), report);
		writeFileSync(
			join(out, 'report.json'),
			`${JSON.stringify({ baseUrl: suite.config.baseUrl, results }, null, '\t')}\n`,
		);
	}
	// GitHub shows this file on the page of the workflow run
	if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, report);
} catch (error) {
	// the report is above, in the output: a disk that is full says nothing about the app
	written = false;
	console.error(`qa-gard: the report could not be written: ${error instanceof Error ? error.message : error}`);
}
// a suite that passed and left no report where one was asked for has not done what was asked
process.exit(exitCode(results) || (written ? 0 : 2));
