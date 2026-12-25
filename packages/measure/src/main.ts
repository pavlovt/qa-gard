// Measures whether the flows of a project are worth anything: every flow is run against
// the app with no bug in it, and again with each seeded bug of .qa-gard/measure.yml.
//
//   pnpm measure <repository> [--steps <model>] [--checks <model>] [--repeat <n>] [--limit <usd>] [--out <folder>]
//
// It needs ANTHROPIC_API_KEY, and it spends real tokens: flows × (bugs + 1) × repeat runs.
// Test accounts come from the environment, as for `pnpm suite`.
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { ClaudeExecutor } from '@qa-gard/browser';
import { limitProblem, loadSuite } from '@qa-gard/ci/suite';
import { accountFromEnv, factLines, layout, outcome, parseMeasure, summarize } from '@qa-gard/core';
import { measureSuite, missingAccounts, type Result } from './measure.js';

const { values, positionals } = (() => {
	try {
		return parseArgs({
			allowPositionals: true,
			options: {
				steps: { type: 'string' },
				checks: { type: 'string' },
				repeat: { type: 'string', default: '1' },
				limit: { type: 'string' },
				out: { type: 'string' },
			},
		});
	} catch (error) {
		// an option that is not known measured nothing
		console.error(error instanceof Error ? error.message : String(error));
		process.exit(2);
	}
})();
// pnpm runs a script in its package's folder; INIT_CWD is where the command was typed
const from = process.env.INIT_CWD ?? process.cwd();
const root = resolve(from, positionals[0] ?? '.');

/** Ends with a message and the code for "nothing was measured". */
function fail(reason: string): never {
	console.error(reason);
	process.exit(2);
}

/** What could not be read or started measured nothing: 2, not the 1 of a flow that judged wrongly. */
const orFail = <T>(work: () => T): T => {
	try {
		return work();
	} catch (error) {
		return fail(error instanceof Error ? error.message : String(error));
	}
};

const suite = orFail(() => loadSuite(root));
// a measurement with a flow missing would say a bug is not caught when nothing looked for it
if (suite.broken.length) fail(suite.broken.map((file) => file.reason).join('\n'));
const measure = orFail(() => parseMeasure(readFileSync(join(root, `${layout.dir}/measure.yml`), 'utf8')));
const models = {
	...suite.config.models,
	steps: values.steps ?? suite.config.models.steps,
	checks: values.checks ?? suite.config.models.checks,
};
const repeat = Number(values.repeat);
if (!Number.isInteger(repeat) || repeat < 1) fail('--repeat takes a whole number of runs, 1 or more');
const limit = values.limit === undefined ? undefined : Number(values.limit);
// written so that a value that is no number fails too
if (limit !== undefined && !(limit > 0)) fail('--limit takes a number of US dollars above 0');
const unpriced = limit === undefined ? null : limitProblem({ ...suite.config, models });
if (unpriced) fail(unpriced);
const account = (role: string) => accountFromEnv(role, process.env);

if (!process.env.ANTHROPIC_API_KEY) fail('ANTHROPIC_API_KEY is not set, in the environment or in apps/server/.env.');
const missing = missingAccounts(suite, account);
if (missing.length) fail(missing.join('\n'));

const stopping = new AbortController();
// `on`, not `once`: a second Ctrl+C must not end this process before the app it started
for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP'] as const) process.on(signal, () => stopping.abort());

const flows = suite.items.length;
const total = flows * (measure.bugs.length + 1) * repeat;
console.log(
	`${total} runs: ${flows} flows x (${measure.bugs.length} bugs + none) x ${repeat}; steps ${models.steps}, checks ${models.checks}`,
);

const out = values.out ? resolve(from, values.out) : null;
// a model's name is typed by whoever runs this: in a file's name it stays letters, digits, dots and hyphens
const named = (model: string) => model.replace(/[^\w.-]+/g, '_');
const file = out ? join(out, `measure-${named(models.steps)}-${named(models.checks)}.json`) : null;
const written = { steps: models.steps, checks: models.checks };
/** Written after every run: a measurement that breaks off has still cost its money. */
const save = (runs: Result[]) => {
	if (!out || !file) return;
	mkdirSync(out, { recursive: true });
	const summary = summarize(runs, measure);
	writeFileSync(file, `${JSON.stringify({ models: written, repeat, summary, runs }, null, '\t')}\n`);
};

const dollars = (cost: number | null, digits: number) => (cost === null ? 'cost unknown' : `$${cost.toFixed(digits)}`);
let limitSpent: number | null = null;
const runs = await measureSuite({
	suite,
	measure,
	repeat,
	account,
	signal: stopping.signal,
	...(limit === undefined ? {} : { limit }),
	onLimit: (spent) => {
		limitSpent = spent;
	},
	executor: (onUsage) =>
		new ClaudeExecutor({
			models,
			language: suite.config.language,
			...(suite.config.browser ? { browser: suite.config.browser } : {}),
			knowledge: factLines(suite.facts),
			// as a run of the suite has them: a flow that attaches a file would fail here for no reason of the app
			uploads: join(suite.root, layout.files),
			onUsage,
		}),
	onRun: (result, all) => {
		save(all);
		const verdict = outcome(result, measure);
		console.log(
			[
				`${String(all.length).padStart(3)}/${total}`,
				(result.bug ?? '(no bug)').padEnd(28),
				result.flow.padEnd(16),
				result.status.padEnd(7),
				verdict.padEnd(11),
				`${result.seconds.toFixed(0).padStart(3)}s`,
				dollars(result.cost, 4),
				result.failedChecks.length ? ` failed: ${result.failedChecks.join(', ')}` : '',
				result.status === 'error' && result.reason ? ` ${result.reason}` : '',
			].join(' '),
		);
		// a false fail is judged by what the model saw, and a step that could not be done fails no check
		if (verdict === 'false-fail')
			for (const { check, saw } of result.evidence ?? []) console.log(`        ${check}: ${saw}`);
		if (result.stopped) console.log(`        stopped at the step ${result.stopped.step}: ${result.stopped.note}`);
	},
}).catch((error: unknown) => fail(error instanceof Error ? error.message : String(error)));
if (stopping.signal.aborted) fail(`Stopped after ${runs.length} of ${total} runs.`);
if (limitSpent !== null) {
	fail(`The limit was reached after ${runs.length} of ${total} runs: ${dollars(limitSpent, 2)} spent.`);
}

const summary = summarize(runs, measure);
const percent = (rate: number | null) => (rate === null ? 'n/a' : `${(rate * 100).toFixed(0)}%`);
const { counts } = summary;
console.log(`
false passes: ${counts['false-pass']} of ${counts['false-pass'] + counts.caught} (${percent(summary.falsePassRate)})
false fails:  ${counts['false-fail']} of ${counts['false-fail'] + counts['clean-pass']} (${percent(summary.falseFailRate)})
no verdict:   ${counts['no-verdict']}
missed bugs:  ${summary.missedBugs.join(', ') || 'none'}
per run:      ${summary.secondsPerRun.toFixed(0)}s, ${dollars(summary.costPerRun, 4)}
total:        ${summary.inputTokens} tokens in, ${summary.outputTokens} out, ${dollars(summary.cost, 2)}`);
if (file) console.log(`\nWritten to ${file}`);
process.exit(counts['false-pass'] + counts['false-fail'] + counts['no-verdict'] === 0 ? 0 : 1);
