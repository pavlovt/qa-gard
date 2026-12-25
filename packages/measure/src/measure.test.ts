import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { loadSuite } from '@qa-gard/ci/suite';
import { type Executor, type ExecutorContext, parseMeasure } from '@qa-gard/core';
import { expect, test } from 'vitest';
import { measureSuite, missingAccounts } from './measure.js';

const freePort = () =>
	new Promise<number>((resolve) => {
		const server = createServer().listen(0, '127.0.0.1', () => {
			const { port } = server.address() as { port: number };
			server.close(() => resolve(port));
		});
	});

/** A repository whose app says which bug it was started with, and whether it was given the API key. */
function repository(port: number) {
	const dir = mkdtempSync(join(tmpdir(), 'qa-gard-measure-'));
	mkdirSync(join(dir, '.qa-gard', 'flows'), { recursive: true });
	writeFileSync(
		join(dir, 'app.mjs'),
		`import { createServer } from 'node:http';
createServer((req, res) =>
	res.end(JSON.stringify({ bug: process.env.TEST_BUG ?? null, key: process.env.ANTHROPIC_API_KEY ?? null })),
).listen(${port}, '127.0.0.1');
`,
	);
	writeFileSync(join(dir, '.qa-gard', 'config.yml'), `baseUrl: http://127.0.0.1:${port}\nlogin:\n  roles: [admin]\n`);
	writeFileSync(
		join(dir, '.qa-gard', 'flows', 'add.yml'),
		`id: add
title: Add an item
goal: Put something on the list
role: admin
steps:
  - { id: add, do: Add "milk" }
checks:
  - { id: listed, expect: milk is on the list }
`,
	);
	return dir;
}

const measure = parseMeasure(`
start: node app.mjs
bugs:
  - { id: lost, what: Nothing is saved, env: { TEST_BUG: lost }, caughtBy: [add] }
`);

const admin = () => ({ username: 'root', password: 'only-for-this-test' });

test('each run starts the app with its bug only, logged in, and without the API key', async () => {
	const port = await freePort();
	const dir = repository(port);
	const seen: { bug: string | null; key: string | null; user: string | undefined }[] = [];
	const executor = (): Executor => {
		let context: ExecutorContext;
		let app: { bug: string | null; key: string | null };
		return {
			name: 'table',
			open: async (opened) => {
				context = opened;
			},
			act: async () => {
				app = (await (await fetch(context.baseUrl)).json()) as typeof app;
				seen.push({ ...app, user: context.login?.username });
				return { ok: true };
			},
			check: async () => ({ passed: app.bug === null, evidence: 'saw it' }),
			close: async () => {},
		};
	};
	process.env.ANTHROPIC_API_KEY = 'not-a-real-key';
	// left over from a shell: the run with no bug must not have it
	process.env.TEST_BUG = 'left-over';
	try {
		const runs = await measureSuite({
			suite: loadSuite(dir),
			measure,
			repeat: 1,
			account: admin,
			executor,
		});
		expect(seen).toEqual([
			{ bug: null, key: null, user: 'root' },
			{ bug: 'lost', key: null, user: 'root' },
		]);
		expect(runs.map((run) => [run.bug, run.status, run.failedChecks])).toEqual([
			[null, 'passed', []],
			['lost', 'failed', ['listed']],
		]);
		// what the check saw is kept: a failed check says nothing without it
		expect(runs.map((run) => run.evidence)).toEqual([undefined, [{ check: 'listed', saw: 'saw it' }]]);
		expect(process.env.TEST_BUG).toBe('left-over');
	} finally {
		delete process.env.TEST_BUG;
		delete process.env.ANTHROPIC_API_KEY;
		rmSync(dir, { recursive: true, force: true, maxRetries: 5 });
	}
}, 30_000);

/** Runs the measurement with an executor whose one step does `act`, and says what the limit reported. */
async function measured(act: () => ReturnType<Executor['act']>, options: { cost?: number; limit?: number } = {}) {
	const dir = repository(await freePort());
	let spent: number | null = null;
	try {
		const runs = await measureSuite({
			suite: loadSuite(dir),
			measure,
			repeat: 1,
			account: admin,
			...(options.limit === undefined ? {} : { limit: options.limit }),
			onLimit: (sum) => {
				spent = sum;
			},
			executor: (onUsage) => ({
				name: 'table',
				open: async () => {},
				act: async () => {
					// a hundred thousand tokens out of this model cost 1 dollar
					if (options.cost)
						onUsage({ model: 'claude-sonnet-5-6', inputTokens: 0, outputTokens: options.cost * 100_000 });
					return act();
				},
				check: async () => ({ passed: true, evidence: 'saw it' }),
				close: async () => {},
			}),
		});
		return { runs, spent };
	} finally {
		rmSync(dir, { recursive: true, force: true, maxRetries: 5 });
	}
}

test('a run that failed at a step says which one and why', async () => {
	const { runs } = await measured(async () => ({ ok: false, note: 'There is no such button' }));
	expect(runs[0]).toMatchObject({ status: 'failed', stopped: { step: 'add', note: 'There is no such button' } });
}, 30_000);

test('the limit holds for all runs together, and the run it cuts short is not counted', async () => {
	const ok = async () => ({ ok: true });
	const { runs, spent } = await measured(ok, { cost: 1, limit: 1.5 });
	expect(runs.map((run) => run.bug)).toEqual([null]);
	expect(spent).toBeCloseTo(2);
	expect((await measured(ok, { cost: 1, limit: 5 })).runs).toHaveLength(2);
}, 30_000);

test('nothing starts without the account a flow logs in with', async () => {
	const dir = repository(await freePort());
	try {
		const suite = loadSuite(dir);
		expect(missingAccounts(suite, () => null)).toEqual([
			"Flow 'add' logs in as 'admin': set QA_GARD_ACCOUNT_ADMIN_USERNAME and QA_GARD_ACCOUNT_ADMIN_PASSWORD",
		]);
		await expect(
			measureSuite({
				suite,
				measure,
				repeat: 1,
				account: () => null,
				executor: () => {
					throw new Error('no run may begin');
				},
			}),
		).rejects.toThrow('QA_GARD_ACCOUNT_ADMIN_USERNAME');
	} finally {
		rmSync(dir, { recursive: true, force: true, maxRetries: 5 });
	}
});
