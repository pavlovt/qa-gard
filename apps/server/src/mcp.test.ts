import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Executor } from '@qa-gard/core';
import { ApiError, createClient, type JobReport, type SuiteReport, tools } from '@qa-gard/mcp';
import { createTestApp } from 'hinojs/testing';
import { expect, test } from 'vitest';
import { z } from 'zod';
import { options } from './app.js';
import { Env } from './env.js';
import { Executors } from './executors.js';

// The MCP server's tools against the real API: what a model is told is what the server did.

/** A repository with a `.qa-gard` folder: a config and one flow of two steps. */
function repository() {
	const dir = mkdtempSync(join(tmpdir(), 'qa-gard-mcp-'));
	mkdirSync(join(dir, '.qa-gard', 'flows'), { recursive: true });
	writeFileSync(join(dir, '.qa-gard', 'config.yml'), 'baseUrl: http://localhost:4000\n');
	writeFileSync(
		join(dir, '.qa-gard', 'flows', 'login.yml'),
		[
			'id: login',
			'title: Log in',
			'goal: Log in as the admin',
			'steps:',
			'  - { id: open, do: Open the login page }',
			'  - { id: submit, do: Enter the test account and submit }',
			'checks:',
			'  - { id: dashboard, expect: The dashboard is shown }',
		].join('\n'),
	);
	return dir;
}

const executor = (parts: Partial<Executor> = {}): Executor => ({
	name: 'test',
	open: async () => {},
	act: async () => ({ ok: true, note: 'done' }),
	check: async () => ({ passed: true, evidence: 'The dashboard heading is there' }),
	close: async () => {},
	...parts,
});

/** The tools, calling an app of the tests. `call` takes the input as a client would send it. */
async function mcp(runs: Executor = executor(), auth: 'on' | 'off' = 'off', token?: string) {
	const env = {
		PORT: 0,
		QA_GARD_AUTH: auth,
		QA_GARD_HOST: '127.0.0.1',
		QA_GARD_DATA: ':memory:',
		QA_GARD_DEMO_DELAY: 0,
		QA_GARD_EXECUTOR: 'demo',
		QA_GARD_HEADED: false,
	};
	const api = await createTestApp({
		...options,
		overrides: [
			{ provide: Env, useValue: env },
			{ provide: Executors, useValue: { kind: 'claude', create: () => runs } },
		],
	});
	const connect = (bearer?: string) => {
		const client = createClient({
			url: 'http://qa-gard.test',
			...(bearer ? { token: bearer } : {}),
			fetch: async (url, init) => api.request(new URL(url).pathname, init),
		});
		// biome-ignore lint/suspicious/noExplicitAny: the tests know the shape of each answer
		return async (name: string, input: Record<string, unknown> = {}): Promise<any> => {
			const tool = tools.find((candidate) => candidate.name === name);
			if (!tool) throw new Error(`No tool ${name}`);
			return tool.run(z.object(tool.input).parse(input), {
				client,
				sleep: () => new Promise((done) => setTimeout(done, 5)),
			});
		};
	};
	return { api, call: connect(token), connect };
}

test('a repository is added once, read by its folder, and its flow runs to a verdict with evidence', async () => {
	const { call } = await mcp();
	const path = repository();
	const project = await call('add_project', { path });
	expect((await call('add_project', { path })).id).toBe(project.id);

	const seen = await call('get_project', { project: path });
	expect(seen.flows).toEqual([{ id: 'login', title: 'Log in', goal: 'Log in as the admin', steps: 2, checks: 1 }]);
	expect(seen.config.baseUrl).toBe('http://localhost:4000');

	const report: JobReport = await call('run_flow', { project: project.name, flow: 'login' });
	expect(report).toMatchObject({ kind: 'run', flow: 'login', status: 'passed', finished: true });
	expect(report.steps).toEqual([
		{ id: 'open', do: 'Open the login page', state: 'done', note: 'done' },
		{ id: 'submit', do: 'Enter the test account and submit', state: 'done', note: 'done' },
	]);
	expect(report.checks).toEqual([
		{
			id: 'dashboard',
			kind: 'check',
			expect: 'The dashboard is shown',
			passed: true,
			evidence: 'The dashboard heading is there',
		},
	]);
	expect((await call('get_project', { project: project.id })).latestJobs[0]).toMatchObject({
		job: report.job,
		status: 'passed',
	});
});

test('a failed check is reported with what was expected and what was seen', async () => {
	const { call } = await mcp(
		executor({ check: async () => ({ passed: false, evidence: 'The login form is still shown' }) }),
	);
	const project = await call('add_project', { path: repository() });
	const report: JobReport = await call('run_flow', { project: project.id, flow: 'login' });
	expect(report.status).toBe('failed');
	expect(report.checks?.[0]).toMatchObject({
		expect: 'The dashboard is shown',
		passed: false,
		evidence: 'The login form is still shown',
	});
});

test('a job that is still going is answered as unfinished, and can be stopped', async () => {
	const { call } = await mcp(executor({ act: () => new Promise(() => {}) }));
	const project = await call('add_project', { path: repository() });
	const report: JobReport = await call('run_flow', { project: project.id, flow: 'login', wait: 0 });
	expect(report.finished).toBe(false);
	expect(report.next).toContain('wait_for_job');

	const stopped: JobReport = await call('stop_job', { job: report.job });
	expect(stopped).toMatchObject({ status: 'stopped', finished: true });
});

test('a draft is saved, tried with a step reworded on the way, and accepted into the suite', async () => {
	let tries = 0;
	const { call } = await mcp(
		executor({
			act: async (step) => (step.id === 'add' && tries++ === 0 ? { ok: false, note: 'No such button' } : { ok: true }),
		}),
	);
	const project = await call('add_project', { path: repository() });
	const flow = {
		id: 'add-item',
		title: 'Add an item',
		goal: 'Add an item to the list',
		steps: [{ id: 'add', do: 'Press the plus' }],
		checks: [{ id: 'listed', expect: 'The item is in the list' }],
	};
	expect((await call('save_draft', { project: project.id, flow })).guesses).toEqual([]);

	const waiting: JobReport = await call('try_draft', { project: project.id, flow: 'add-item' });
	expect(waiting).toMatchObject({ status: 'paused', finished: false, waitingOnStep: 'add' });

	const done: JobReport = await call('reword_step', { job: waiting.job, step: 'add', do: 'Press "Add item"' });
	expect(done).toMatchObject({ status: 'passed', finished: true, draft: true });
	expect(done.steps).toEqual([{ id: 'add', do: 'Press "Add item"', state: 'done' }]);

	await call('accept_draft', { project: project.id, flow: 'add-item' });
	const read = await call('get_flow', { project: project.id, flow: 'add-item' });
	expect(read.flow.steps[0].do).toBe('Press "Add item"');
	expect(read.draft).toBeUndefined();
});

test('a draft with a check that is still a guess is not accepted', async () => {
	const { call } = await mcp();
	const project = await call('add_project', { path: repository() });
	const flow = {
		id: 'refund',
		title: 'Refund',
		goal: 'Refund an order',
		steps: [{ id: 'refund', do: 'Press Refund' }],
		checks: [{ id: 'full', expect: 'The whole amount is refunded', guess: true }],
	};
	expect((await call('save_draft', { project: project.id, flow })).guesses).toEqual(['full']);
	await expect(call('accept_draft', { project: project.id, flow: 'refund' })).rejects.toMatchObject({
		code: 'checks_unconfirmed',
	});
});

test('what the server refuses is said with its code, and an unknown project with what to do', async () => {
	const { call } = await mcp();
	const project = await call('add_project', { path: repository() });
	await expect(call('run_flow', { project: project.id, flow: 'nothing' })).rejects.toMatchObject({
		code: 'flow_not_found',
	});
	await expect(call('get_project', { project: 'no-such-project' })).rejects.toThrow(/add_project/);
});

test('with sign-in on, a token signs in and its absence is explained', async () => {
	const { api, call, connect } = await mcp(executor(), 'on');
	await expect(call('list_projects')).rejects.toThrow(/QA_GARD_TOKEN.*mcp-token/);
	await expect(call('status')).rejects.toBeInstanceOf(ApiError);

	// a session's token, as `pnpm mcp-token` makes one
	const setup = await api.request('/api/auth/setup', {
		method: 'POST',
		headers: { 'content-type': 'application/json' },
		body: JSON.stringify({ email: 'ana@example.com', password: 'correct horse battery staple' }),
	});
	const token = /qa_gard_session=([^;]+)/.exec(setup.headers.get('set-cookie') ?? '')?.[1] ?? '';
	const signedIn = connect(token);
	expect(await signedIn('status')).toMatchObject({ executor: 'claude', signIn: 'signed in as ana@example.com' });
	// a request that changes something, with no browser behind it
	expect((await signedIn('add_project', { path: repository() })).id).toBeTruthy();
	await expect(connect('wrong')('list_projects')).rejects.toThrow(/wrong or has expired/);
});

/** A repository whose suite has a second flow, `cart`, with the check `total`. */
function twoFlows() {
	const dir = repository();
	writeFileSync(
		join(dir, '.qa-gard', 'flows', 'cart.yml'),
		[
			'id: cart',
			'title: Cart',
			'goal: Put an item in the cart',
			'steps:',
			'  - { id: add, do: Add the first item }',
			'checks:',
			'  - { id: total, expect: The total is the price of the item }',
		].join('\n'),
	);
	return dir;
}

test('the whole suite runs, one flow after the other, and each flow is reported', async () => {
	const order: string[] = [];
	const { call } = await mcp(
		executor({
			act: async (step) => {
				order.push(step.id);
				return { ok: true };
			},
			check: async (check) =>
				check.id === 'total' ? { passed: false, evidence: 'The total is 0' } : { passed: true, evidence: 'seen' },
		}),
	);
	const project = await call('add_project', { path: twoFlows() });

	const report: SuiteReport = await call('run_suite', { project: project.id });
	expect(report).toMatchObject({
		finished: true,
		allPassed: false,
		counts: { passed: 1, failed: 1, noVerdict: 0, unfinished: 0 },
	});
	expect(report.runs.map((run) => [run.flow, run.status])).toEqual([
		['cart', 'failed'],
		['login', 'passed'],
	]);
	expect(report.runs[0]?.failed).toEqual([
		{
			id: 'total',
			kind: 'check',
			expect: 'The total is the price of the item',
			passed: false,
			evidence: 'The total is 0',
		},
	]);
	// never two at once: every step of a flow is done before the next flow starts
	expect(order).toEqual(['add', 'open', 'submit']);

	const one: SuiteReport = await call('run_suite', { project: project.id, flows: ['login'] });
	expect(one).toMatchObject({ finished: true, allPassed: true, counts: { passed: 1 } });
	await expect(call('run_suite', { project: project.id, flows: ['login', 'nothing'] })).rejects.toMatchObject({
		code: 'flow_not_found',
	});
});

test('a suite that is still going says so, and stopping a run of it ends it', async () => {
	const { call } = await mcp(executor({ act: () => new Promise(() => {}) }));
	const project = await call('add_project', { path: twoFlows() });

	const going: SuiteReport = await call('run_suite', { project: project.id, wait: 0 });
	expect(going.finished).toBe(false);
	expect(going.next).toContain('wait_for_suite');
	expect(going.runs.map((run) => run.status)).toEqual([expect.stringMatching(/queued|running/), 'waiting']);

	await call('stop_job', { job: going.runs[0]?.job });
	const ended: SuiteReport = await call('wait_for_suite', { project: project.id, suite: going.suite });
	expect(ended).toMatchObject({ finished: true, allPassed: false, counts: { noVerdict: 2 } });
	expect(ended.runs.map((run) => run.status)).toEqual(['stopped', 'not run']);

	await expect(
		call('wait_for_suite', { project: project.id, suite: '0b0e7a52-6c1f-4e0a-9d39-0d2f3b6f8a11' }),
	).rejects.toMatchObject({ code: 'suite_not_found' });
});

test('a suite is paused, resumed and stopped, and a wait does not sit through a pause', async () => {
	const { call } = await mcp(executor({ act: () => new Promise(() => {}) }));
	const project = await call('add_project', { path: twoFlows() });
	const { suite }: SuiteReport = await call('run_suite', { project: project.id, wait: 0 });
	const of = { project: project.id, suite };
	// a set that someone else started, such as in the dashboard, is named here
	expect((await call('get_project', { project: project.id })).latestSuite).toMatchObject({ suite, finished: false });

	const paused: SuiteReport = await call('pause_suite', of);
	expect(paused).toMatchObject({ paused: true, finished: false, limit: null });
	expect(paused.next).toContain('resume_suite');
	// answers at once, with half a minute to wait
	expect(await call('wait_for_suite', { ...of, wait: 30 })).toMatchObject({ paused: true });

	expect((await call('resume_suite', { ...of, wait: 0 })).paused).toBeUndefined();
	const stopped: SuiteReport = await call('stop_suite', of);
	expect(stopped).toMatchObject({ finished: true, ended: 'stopped', spent: 0 });
	expect(stopped.runs.map((run) => run.status)).toEqual(['stopped', 'not run']);
	await expect(call('stop_suite', of)).rejects.toMatchObject({ code: 'suite_not_running' });
});
