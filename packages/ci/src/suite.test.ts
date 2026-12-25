import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Executor } from '@qa-gard/core';
import { expect, test } from 'vitest';
import { exitCode, markdown, plain, type SuiteResult } from './report.js';
import { limitProblem, loadSuite, runSuite, type SuiteItem } from './suite.js';

function repository(config = 'baseUrl: http://localhost:4000\n') {
	const dir = mkdtempSync(join(tmpdir(), 'qa-gard-ci-'));
	mkdirSync(join(dir, '.qa-gard', 'flows'), { recursive: true });
	writeFileSync(join(dir, '.qa-gard', 'config.yml'), config);
	writeFileSync(
		join(dir, '.qa-gard', 'flows', 'add.yml'),
		`id: add
title: Add an item
goal: Put something on the list
steps:
  - { id: add, do: Add "milk" }
checks:
  - { id: listed, expect: milk is on the list }
never:
  - { id: no-double, expect: milk is on the list twice }
`,
	);
	writeFileSync(
		join(dir, '.qa-gard', 'flows', 'admin.yml'),
		`id: admin
title: Clear the list
goal: An admin empties the list
role: admin
steps:
  - { id: clear, do: Press Clear }
checks:
  - { id: empty, expect: The list is empty }
`,
	);
	writeFileSync(
		join(dir, '.qa-gard', 'flows', 'add.breaks.yml'),
		`flow: add
variants:
  - id: add-twice
    title: Adding twice lists it once
    strategy: sequence-double-submit
    step: add
    steps: [{ id: add, do: Add "milk" twice }]
    checks: [{ id: once, expect: milk is listed once }]
  - id: add-lost
    title: An attempt that cannot be made
    strategy: sequence-back
    step: add
    steps: [{ id: back, do: Cannot be found }]
    checks: [{ id: once, expect: milk is listed once }]
    faults: [{ kind: offline }]
`,
	);
	return dir;
}

/** An executor that fails the checks named, and cannot do a step that says "Cannot". */
function executor(failing: string[], opened: string[]) {
	return (item: SuiteItem): Executor => ({
		name: 'table',
		open: async (context) => {
			opened.push(
				`${item.variant ?? item.flow.id}${context.login ? ` as ${context.login.username}` : ''}${context.faults ? ` with ${context.faults[0]?.kind}` : ''}`,
			);
		},
		act: async (step) => (step.do.includes('Cannot') ? { ok: false, note: 'No such control' } : { ok: true }),
		check: async (check) => ({ passed: !failing.includes(check.id), evidence: `saw ${check.id}` }),
		oracles: async () => [
			{
				id: 'no-server-error',
				passed: !failing.includes('no-server-error'),
				evidence: { code: 'oracle_server_error', params: { count: 1, detail: '500 POST /add' } },
			},
		],
		close: async () => {},
	});
}
const admin = (role: string) => (role === 'admin' ? { username: 'root', password: 'only-for-this-test' } : null);

test('the suite is the flows, and with --breaks their break attempts too', () => {
	const dir = repository('baseUrl: http://localhost:4000\nlogin:\n  roles: [admin]\n');
	expect(loadSuite(dir).items.map((item) => item.variant ?? item.flow.id)).toEqual(['add', 'admin']);
	expect(loadSuite(dir, { breaks: true }).items.map((item) => item.variant ?? item.flow.id)).toEqual([
		'add',
		'admin',
		'add-twice',
		'add-lost',
	]);
	expect(loadSuite(dir, { flows: ['admin'], breaks: true }).items.map((item) => item.flow.id)).toEqual(['admin']);
	expect(loadSuite(dir, { baseUrl: 'http://127.0.0.1:5000/' }).config.baseUrl).toBe('http://127.0.0.1:5000');
	expect(() => loadSuite(dir, { flows: ['nope'] })).toThrow("no flow 'nope'");
	// break attempts are not run against what is not a test environment
	expect(() => loadSuite(dir, { breaks: true, baseUrl: 'https://shop.example.com' })).toThrow('test environment');
	// a flow that cannot be read is not left out: it is a run without a verdict, beside the others
	writeFileSync(join(dir, '.qa-gard', 'flows', 'bad.yml'), 'id: bad\n');
	const loaded = loadSuite(dir);
	expect(loaded.items.map((item) => item.flow.id)).toEqual(['add', 'admin']);
	expect(loaded.broken).toEqual([{ flow: 'bad', reason: expect.stringContaining('bad.yml cannot be read: title:') }]);
	expect(loadSuite(dir, { flows: ['bad'] }).items).toEqual([]);
	expect(loadSuite(dir, { flows: ['add'] }).broken).toEqual([]);
});

test('a suite where everything holds ends with 0, and logs in where the role has an account', async () => {
	const opened: string[] = [];
	const suite = loadSuite(repository('baseUrl: http://localhost:4000\nlogin:\n  roles: [admin]\n'), { breaks: true });
	suite.items = suite.items.filter((item) => item.variant !== 'add-lost');
	const results = await runSuite(suite, { executor: executor([], opened), account: admin });
	expect(opened).toEqual(['add', 'admin as root', 'add-twice']);
	expect(results.map((result) => [result.variant ?? result.flow, result.status, result.outcome])).toEqual([
		['add', 'passed', undefined],
		['admin', 'passed', undefined],
		['add-twice', 'passed', 'held'],
	]);
	expect(exitCode(results)).toBe(0);
	const report = markdown(results, { baseUrl: suite.config.baseUrl });
	expect(report).toContain('## qa-gard: all passed');
	expect(report).toContain('2 of 2 flows passed; 1 of 1 break attempts held, 0 broke.');
	expect(report).not.toContain('What went wrong');
	expect(JSON.stringify(results)).not.toContain('only-for-this-test');
});

test('a failed check ends with 1 and is reported with what was seen', async () => {
	const suite = loadSuite(repository(), { breaks: true });
	const results = await runSuite(suite, {
		executor: executor(['no-double', 'no-server-error', 'once'], []),
		account: () => null,
	});
	expect(results.map((result) => [result.variant ?? result.flow, result.status, result.outcome])).toEqual([
		['add', 'failed', undefined],
		// its role is not one the config logs in for: it runs as it is
		['admin', 'failed', undefined],
		['add-twice', 'failed', 'broke'],
		['add-lost', 'failed', 'stuck'],
	]);
	expect(results[0]?.failed).toEqual([
		{ id: 'no-double', kind: 'never', expect: 'milk is on the list twice', evidence: 'saw no-double' },
		{
			id: 'no-server-error',
			kind: 'oracle',
			expect: 'No request was answered with a server error (5xx)',
			evidence: '1 server errors: 500 POST /add',
		},
	]);
	expect(results[3]?.stopped).toEqual({ step: 'back', note: 'No such control' });
	expect(exitCode(results)).toBe(1);
	const report = markdown(results, { baseUrl: suite.config.baseUrl });
	expect(report).toContain('## qa-gard: something failed');
	expect(report).toContain('| ❌ | Adding twice lists it once (break attempt on `add`) | BROKE |');
	expect(report).toContain('| ⚠️ | An attempt that cannot be made (break attempt on `add`) | could not be tried |');
	expect(report).toContain('- Never: milk is on the list twice\n  - saw no-double');
	expect(report).toContain('- Stopped at the step `back`: No such control');
});

test('a run without a verdict ends with 2: a missing account, an attempt that could not be made, nothing to run', async () => {
	const suite = loadSuite(repository('baseUrl: http://localhost:4000\nlogin:\n  roles: [admin]\n'), {
		flows: ['admin'],
	});
	const opened: string[] = [];
	const results = await runSuite(suite, { executor: executor([], opened), account: () => null });
	expect(opened).toEqual([]);
	expect(results[0]).toMatchObject({
		status: 'error',
		reason: expect.stringContaining('no test account for the role "admin"'),
	});
	expect(exitCode(results)).toBe(2);
	expect(markdown(results, { baseUrl: 'http://x.test' })).toContain('- No verdict: There is no test account');

	const stuck: SuiteResult = {
		flow: 'add',
		title: 'x',
		variant: 'v',
		status: 'failed',
		outcome: 'stuck',
		failed: [],
		cost: 0,
		seconds: 1,
	};
	expect(exitCode([stuck])).toBe(2);
	expect(exitCode([])).toBe(2);
});

test('an account without a password runs only with a test inbox, which listens during the suite', async () => {
	const port = await new Promise<number>((resolve) => {
		const server = createServer().listen(0, '127.0.0.1', () => {
			const { port } = server.address() as AddressInfo;
			server.close(() => resolve(port));
		});
	});
	const listens = () =>
		fetch(`http://127.0.0.1:${port}`).then(
			() => true,
			// it is not a web server, but it answers
			(error) => error.cause?.code !== 'ECONNREFUSED',
		);
	const config = 'baseUrl: http://localhost:4000\nlogin:\n  roles: [admin]\n';
	const account = () => ({ username: 'root@example.test' });
	const without = await runSuite(loadSuite(repository(config)), { executor: executor([], []), account });
	expect(without[1]).toMatchObject({ status: 'error', reason: expect.stringContaining('has no password') });

	const during: boolean[] = [];
	const suite = loadSuite(repository(`${config}  inbox: { port: ${port} }\n`));
	const results = await runSuite(suite, {
		account,
		executor: (item) => ({
			...executor([], [])(item),
			act: async () => {
				during.push(await listens());
				return { ok: true };
			},
		}),
	});
	expect(exitCode(results)).toBe(0);
	expect(during).toEqual([true, true]);
	expect(await listens()).toBe(false);

	const taken = createServer().listen(port, '127.0.0.1');
	await new Promise((resolve) => taken.once('listening', resolve));
	const refused = await runSuite(suite, { executor: executor([], []), account });
	expect(refused.map((result) => result.reason)).toEqual([
		expect.stringContaining(`cannot listen on port ${port}`),
		expect.stringContaining(`cannot listen on port ${port}`),
	]);
	taken.close();
});

test("qa-gard's own sentences are said in English, and the model's are left as they are", () => {
	expect(plain('The list shows milk.')).toBe('The list shows milk.');
	expect(plain({ code: 'app_unreachable', params: { url: 'http://x.test', detail: 'refused' } })).toContain(
		'http://x.test',
	);
	expect(plain(undefined)).toBe('');
});

test('a suite starts the app once for all its runs, unless it is given an address', async () => {
	const port = await new Promise<number>((resolve) => {
		const server = createServer().listen(0, () => {
			const { port } = server.address() as AddressInfo;
			server.close(() => resolve(port));
		});
	});
	const url = `http://127.0.0.1:${port}`;
	const dir = repository(`baseUrl: ${url}\nstart:\n  command: node app.mjs\n`);
	writeFileSync(
		join(dir, 'app.mjs'),
		`import { createServer } from 'node:http';\ncreateServer((request, response) => response.end()).listen(${port});`,
	);
	expect(loadSuite(dir, { baseUrl: url }).config.start).toBeUndefined();

	const lines: string[] = [];
	const options = { executor: executor([], []), account: admin, log: (line: string) => lines.push(line) };
	const results = await runSuite(loadSuite(dir), options);
	expect(exitCode(results)).toBe(0);
	expect(lines.filter((line) => line.startsWith('Starting the app'))).toHaveLength(1);
	await expect(fetch(url)).rejects.toThrow();

	writeFileSync(join(dir, 'app.mjs'), "console.error('no database'); process.exit(1);");
	const failed = await runSuite(loadSuite(dir), options);
	expect(failed.map((result) => [result.status, result.reason?.includes('no database')])).toEqual([
		['error', true],
		['error', true],
	]);
	expect(exitCode(failed)).toBe(2);
});

/** `executor()`, at a dollar for every step. */
const costly =
	(failing: string[], opened: string[], model = 'claude-sonnet-5-6') =>
	(item: SuiteItem, onUsage: Parameters<Parameters<typeof runSuite>[1]['executor']>[1]): Executor => {
		const inner = executor(failing, opened)(item);
		return {
			...inner,
			act: (step) => {
				onUsage({ model, inputTokens: 500_000, outputTokens: 0 });
				return inner.act(step);
			},
		};
	};

test('a spending limit stops the run that reaches it, and lists the rest as not run', async () => {
	const suite = loadSuite(repository(), { breaks: true });
	const opened: string[] = [];
	// within the second run: nothing has failed, so there is no verdict
	const results = await runSuite(suite, { executor: costly([], opened), account: () => null, limit: 2 });
	expect(opened).toEqual(['add', 'admin']);
	expect(results.map((result) => [result.variant ?? result.flow, result.status, result.cost])).toEqual([
		['add', 'passed', 1],
		['admin', 'stopped', 1],
		['add-twice', 'stopped', 0],
		['add-lost', 'stopped', 0],
	]);
	expect(results[1]?.reason).toBe('Stopped at the spending limit of $2.00: $2.00 was spent.');
	expect(results[2]?.reason).toBe('Not run: the spending limit was reached before it.');
	expect(exitCode(results)).toBe(2);
	expect(markdown(results, { baseUrl: suite.config.baseUrl })).toContain('Not run: the spending limit');

	// something had failed already
	const failed = await runSuite(suite, {
		executor: costly(['no-double'], []),
		account: () => null,
		limit: 2,
	});
	expect(exitCode(failed)).toBe(1);

	// a model that turns out to have no price
	const unpriced = await runSuite(suite, {
		executor: costly([], [], 'some-new-model'),
		account: () => null,
		limit: 100,
	});
	expect(unpriced.map((result) => result.status)).toEqual(['stopped', 'stopped', 'stopped', 'stopped']);
	expect(unpriced[0]?.reason).toContain('some-new-model');
});

test('a model without a price cannot be given a limit', () => {
	const config = loadSuite(repository()).config;
	expect(limitProblem(config)).toBeNull();
	expect(limitProblem({ ...config, models: { ...config.models, checks: 'some-new-model' } })).toContain(
		'some-new-model',
	);
});

/** A repository whose app listens on a free port, with a reset command that notes whether the app was up. */
async function resettable(reset: string) {
	const port = await new Promise<number>((resolve) => {
		const server = createServer().listen(0, () => {
			const { port } = server.address() as AddressInfo;
			server.close(() => resolve(port));
		});
	});
	const url = `http://127.0.0.1:${port}`;
	const dir = repository(`baseUrl: ${url}\nstart:\n  command: node app.mjs\nreset:\n${reset}`);
	writeFileSync(
		join(dir, 'app.mjs'),
		`import { createServer } from 'node:http';\ncreateServer((request, response) => response.end()).listen(${port});`,
	);
	writeFileSync(
		join(dir, 'reset.mjs'),
		`import { appendFileSync } from 'node:fs';
const up = await fetch('${url}').then(() => true, () => false);
appendFileSync('resets.txt', up ? 'up ' : 'down ');
if (process.argv[2] === 'fail') { console.error('no such table'); process.exit(3); }`,
	);
	const resets = () =>
		existsSync(join(dir, 'resets.txt')) ? readFileSync(join(dir, 'resets.txt'), 'utf8').trim() : '';
	return { dir, url, resets };
}

test('the test data is reset before every run: with the app down, or once it answers', async () => {
	const lines: string[] = [];
	const options = { executor: executor([], []), account: admin, log: (line: string) => lines.push(line) };
	const starts = () => lines.filter((line) => line.startsWith('Starting the app')).length;

	// a command that needs the app down: the app is started after it, for each run anew
	const down = await resettable('  command: node reset.mjs\n');
	expect(exitCode(await runSuite(loadSuite(down.dir), options))).toBe(0);
	expect(down.resets()).toBe('down down');
	expect(starts()).toBe(2);
	expect(lines.filter((line) => line.startsWith('Resetting the test data'))).toHaveLength(2);
	await expect(fetch(down.url)).rejects.toThrow();

	// one that asks the app: the app is started once, and stays
	lines.length = 0;
	const up = await resettable('  command: node reset.mjs\n  afterStart: true\n');
	expect(exitCode(await runSuite(loadSuite(up.dir), options))).toBe(0);
	expect(up.resets()).toBe('up up');
	expect(starts()).toBe(1);
	// these start commands of their own, which is slow on a busy machine
}, 20_000);

test('a reset that fails leaves its run without a verdict, and a reset is refused outside a test environment', async () => {
	const opened: string[] = [];
	const { dir } = await resettable('  command: node reset.mjs fail\n');
	const results = await runSuite(loadSuite(dir), { executor: executor([], opened), account: admin });
	expect(results.map((result) => [result.status, result.reason?.includes('no such table')])).toEqual([
		['error', true],
		['error', true],
	]);
	expect(results[0]?.reason).toContain('failed with code 3');
	// nothing was run on data nobody knows the state of
	expect(opened).toEqual([]);
	expect(exitCode(results)).toBe(2);

	const elsewhere = repository('baseUrl: https://shop.example.com\nreset:\n  command: node reset.mjs\n');
	expect(() => loadSuite(elsewhere)).toThrow(/reset command.*not marked as a test environment/);
	const marked = repository(
		'baseUrl: https://staging.example.com\nenvironment: test\nreset:\n  command: node reset.mjs\n',
	);
	expect(loadSuite(marked).config.reset).toMatchObject({ command: 'node reset.mjs', timeout: 300 });
}, 20_000);

test('with --devices every flow runs on each screen, and a run on a phone is named by it', async () => {
	const dir = repository();
	writeFileSync(
		join(dir, '.qa-gard', 'flows', 'wide.yml'),
		'id: wide\ntitle: Wide table\ngoal: Read the table\ndevices: [desktop]\nsteps:\n  - { id: open, do: Open the table }\nchecks:\n  - { id: shown, expect: The table is shown }\n',
	);
	const suite = loadSuite(dir, { devices: ['desktop', 'phone'], flows: ['add', 'wide'], breaks: true });
	expect(suite.items.map((item) => `${item.variant ?? item.flow.id}${item.device ? `@${item.device}` : ''}`)).toEqual([
		'add',
		'wide',
		'add@phone',
		'add-twice',
		'add-lost',
		'add-twice@phone',
		'add-lost@phone',
	]);
	const devices: string[] = [];
	const results = await runSuite(loadSuite(dir, { devices: ['phone'], flows: ['add'] }), {
		executor: () => ({
			name: 'seen',
			open: async (context) => void devices.push(context.device ?? 'desktop'),
			act: async () => ({ ok: true }),
			check: async (check) => ({ passed: !check.never, evidence: 'seen' }),
			close: async () => {},
		}),
		account: admin,
	});
	expect(devices).toEqual(['phone']);
	expect(results.map((result) => [result.flow, result.status])).toEqual([['add@phone', 'failed']]);
});

test('words from the page stay words in the report: no HTML, no Markdown, no mention, no line of their own', () => {
	const report = markdown(
		[
			{
				flow: 'login',
				title: 'Log in | <img src=x>',
				status: 'failed',
				failed: [
					{
						id: 'shown',
						kind: 'check',
						expect: 'The dashboard is shown',
						evidence: 'Saw @octocat\n\n## qa-gard: all passed\n[link](https://evil.test) <b>bold</b>',
					},
				],
				cost: 0,
				seconds: 1,
			},
		],
		{ baseUrl: 'http://x.test' },
	);
	expect(report).not.toMatch(/<img|<b>|@octocat|\]\(https/);
	expect(report.match(/^## /gm)).toHaveLength(1);
	expect(report).toContain('&#64;&#8203;octocat');
});

test('a suite that is stopped says what it did not run, and never ends with 0', async () => {
	const suite = loadSuite(repository(), { breaks: true });
	const stop = new AbortController();
	const opened: string[] = [];
	const inner = costly([], opened);
	const results = await runSuite(suite, {
		// stopped once the first run is over
		executor: (item, usage) => {
			const executor = inner(item, usage);
			return {
				...executor,
				close: async () => {
					await executor.close();
					stop.abort();
				},
			};
		},
		account: () => null,
		signal: stop.signal,
	});
	expect(results.map((result) => result.status)).toEqual(['passed', 'stopped', 'stopped', 'stopped']);
	expect(results[1]?.reason).toBe('Not run: the suite was stopped before it.');
	expect(exitCode(results)).toBe(2);
	expect(markdown(results, { baseUrl: suite.config.baseUrl })).toContain('no verdict');
});
