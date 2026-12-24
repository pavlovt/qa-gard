// Measures whether the flows of a project are worth anything: every flow is run against
// the app with no bug in it, and again with each seeded bug of .qa-gard/measure.yml.
//
//   pnpm measure <repository> [--steps <model>] [--checks <model>] [--repeat <n>] [--out <folder>]
//
// It needs ANTHROPIC_API_KEY, and it spends real tokens: flows × (bugs + 1) × repeat runs.
import { type ChildProcess, execFile, spawn } from 'node:child_process';
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { ClaudeExecutor } from '@qa-gard/browser';
import {
	type Flow,
	type JobEventData,
	layout,
	type MeasuredRun,
	outcome,
	parseFlow,
	parseMeasure,
	parseProjectConfig,
	RunControl,
	runFlow,
	type SeededBug,
	summarize,
	totalCost,
	type Usage,
} from '@qa-gard/core';

const { values, positionals } = parseArgs({
	allowPositionals: true,
	options: {
		steps: { type: 'string' },
		checks: { type: 'string' },
		repeat: { type: 'string', default: '1' },
		out: { type: 'string' },
	},
});
// pnpm runs a script in its package's folder; INIT_CWD is where the command was typed
const from = process.env.INIT_CWD ?? process.cwd();
const root = resolve(from, positionals[0] ?? '.');
const read = (path: string) => readFileSync(join(root, path), 'utf8');

const config = parseProjectConfig(read(layout.config));
const measure = parseMeasure(read(`${layout.dir}/measure.yml`));
const flows: Flow[] = readdirSync(join(root, layout.flows))
	.filter((file) => /\.ya?ml$/.test(file) && !file.endsWith('.breaks.yml'))
	.map((file) => parseFlow(read(`${layout.flows}/${file}`)));
const models = { steps: values.steps ?? config.models.steps, checks: values.checks ?? config.models.checks };
const repeat = Math.max(1, Number(values.repeat) || 1);

const reachable = (url: string) =>
	fetch(url).then(
		() => true,
		() => false,
	);

/** Ends the app and everything it started. */
function end(app: ChildProcess) {
	return new Promise<void>((done) => {
		if (app.exitCode !== null || !app.pid) return done();
		app.once('exit', () => done());
		if (process.platform === 'win32') execFile('taskkill', ['/pid', String(app.pid), '/T', '/F'], () => {});
		else process.kill(-app.pid, 'SIGTERM');
	});
}

async function answers(url: string, app: ChildProcess) {
	for (let attempt = 0; attempt < 120; attempt++) {
		if (app.exitCode !== null) throw new Error(`"${measure.start}" ended before the app answered at ${url}`);
		if (await reachable(url)) return;
		await new Promise((wait) => setTimeout(wait, 250));
	}
	throw new Error(`The app did not answer at ${url} within 30 seconds`);
}

type Result = MeasuredRun & { failedChecks: string[] };

/** One run: a clean app with this bug in it (or none), one flow, then the app is ended. */
async function run(flow: Flow, bug: SeededBug | null): Promise<Result> {
	const app = spawn(measure.start, {
		cwd: root,
		shell: true,
		stdio: 'ignore',
		detached: process.platform !== 'win32',
		env: { ...process.env, ...bug?.env },
	});
	const usages: Usage[] = [];
	const events: JobEventData[] = [];
	const started = Date.now();
	try {
		await answers(config.baseUrl, app);
		const status = await runFlow({
			flow,
			baseUrl: config.baseUrl,
			control: new RunControl(),
			executor: new ClaudeExecutor({ models, language: config.language, onUsage: (usage) => usages.push(usage) }),
			emit: (event) => events.push(event),
		});
		const last = events.findLast((event) => event.type === 'status');
		if (status === 'error' && last?.type === 'status') console.error('   ', JSON.stringify(last.reason));
		const sum = (pick: (usage: Usage) => number) => usages.reduce((total, usage) => total + pick(usage), 0);
		return {
			flow: flow.id,
			bug: bug?.id ?? null,
			status,
			seconds: (Date.now() - started) / 1000,
			inputTokens: sum((u) => u.inputTokens + (u.cacheReadTokens ?? 0) + (u.cacheWriteTokens ?? 0)),
			outputTokens: sum((u) => u.outputTokens),
			cost: totalCost(usages),
			failedChecks: events.flatMap((event) => (event.type === 'check' && !event.passed ? [event.checkId] : [])),
		};
	} finally {
		await end(app);
	}
}

if (!process.env.ANTHROPIC_API_KEY) {
	console.error('ANTHROPIC_API_KEY is not set, in the environment or in apps/server/.env.');
	process.exit(2);
}
if (await reachable(config.baseUrl)) {
	console.error(
		`Something already answers at ${config.baseUrl}. End it first: every run starts the app itself, clean.`,
	);
	process.exit(2);
}

const total = flows.length * (measure.bugs.length + 1) * repeat;
console.log(
	`${total} runs: ${flows.length} flows x (${measure.bugs.length} bugs + none) x ${repeat}; steps ${models.steps}, checks ${models.checks}`,
);
const dollars = (cost: number | null, digits: number) => (cost === null ? 'cost unknown' : `$${cost.toFixed(digits)}`);
const runs: Result[] = [];
for (const bug of [null, ...measure.bugs]) {
	for (const flow of flows) {
		for (let n = 0; n < repeat; n++) {
			const result = await run(flow, bug);
			runs.push(result);
			console.log(
				[
					`${String(runs.length).padStart(3)}/${total}`,
					(bug?.id ?? '(no bug)').padEnd(20),
					flow.id.padEnd(16),
					result.status.padEnd(7),
					outcome(result, measure).padEnd(11),
					`${result.seconds.toFixed(0).padStart(3)}s`,
					dollars(result.cost, 4),
					result.failedChecks.length ? ` failed: ${result.failedChecks.join(', ')}` : '',
				].join(' '),
			);
		}
	}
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

if (values.out) {
	const out = resolve(from, values.out);
	mkdirSync(out, { recursive: true });
	const file = join(out, `measure-${models.steps}-${models.checks}.json`);
	writeFileSync(file, `${JSON.stringify({ models, repeat, summary, runs }, null, '\t')}\n`);
	console.log(`\nWritten to ${file}`);
}
process.exit(counts['false-pass'] + counts['false-fail'] + counts['no-verdict'] === 0 ? 0 : 1);
