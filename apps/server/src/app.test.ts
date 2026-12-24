import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Executor, Job, JobEvent } from '@qa-gard/core';
import { createTestApp } from 'hinojs/testing';
import { expect, test } from 'vitest';
import { options } from './app.js';
import { Env } from './env.js';
import { Agents, Executors } from './executors.js';

/** A repository with a `.qa-gard` folder: a config and one flow of two steps. */
function repository() {
	const dir = mkdtempSync(join(tmpdir(), 'qa-gard-test-'));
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

/** An executor whose steps wait until the test lets them go on. */
function heldExecutor() {
	let release = () => {};
	const executor: Executor = {
		name: 'held',
		open: async () => {},
		act: () =>
			new Promise((resolve) => {
				release = () => resolve({ ok: true });
			}),
		check: async () => ({ passed: true, evidence: 'seen' }),
		close: async () => {},
	};
	return { executor, release: () => release() };
}

async function app(executor?: Executor, agents?: Partial<Agents>) {
	const env = {
		PORT: 0,
		QA_GARD_DATA: ':memory:',
		QA_GARD_DEMO_DELAY: 0,
		QA_GARD_EXECUTOR: 'demo',
		QA_GARD_HEADED: false,
	};
	return createTestApp({
		...options,
		overrides: [
			{ provide: Env, useValue: env },
			...(executor ? [{ provide: Executors, useValue: { create: () => executor } }] : []),
			...(agents ? [{ provide: Agents, useValue: { available: true, ...agents } }] : []),
		],
	});
}

/** The body of a response; the tests know its shape. */
// biome-ignore lint/suspicious/noExplicitAny: see above
const json = (response: Response): Promise<any> => response.json();

const post = (body?: unknown) => ({
	method: 'POST',
	...(body ? { headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) } : {}),
});

test('a folder becomes a project, and its flows are read from .qa-gard', async () => {
	const api = await app();
	const added = await api.request('/api/projects', post({ path: repository() }));
	expect(added.status).toBe(201);
	const project = await json(added);

	const got = await json(await api.request(`/api/projects/${project.id}`));
	expect(got.files.initialized).toBe(true);
	expect(got.files.config.models.steps).toBe('claude-sonnet-5-6');
	expect(got.files.flows.map((flow: { id: string }) => flow.id)).toEqual(['login']);

	expect((await api.request('/api/projects', post({ path: project.path }))).status).toBe(409);
	expect((await api.request('/api/projects', post({ path: join(project.path, 'missing') }))).status).toBe(400);
	await api.close();
});

test('a demo run ends as failed, because the demo executor checks nothing', async () => {
	const api = await app();
	const project = await json(await api.request('/api/projects', post({ path: repository() })));

	const started = await api.request(`/api/projects/${project.id}/flows/login/runs`, post());
	expect(started.status).toBe(201);
	const job: Job = await json(started);
	expect(job.executor).toBe('demo');

	await expect.poll(async () => (await json(await api.request(`/api/jobs/${job.id}`))).job.status).toBe('failed');
	await api.close();
});

test('a run can be paused, resumed and followed as a stream of events', async () => {
	const { executor, release } = heldExecutor();
	const api = await app(executor);
	const project = await json(await api.request('/api/projects', post({ path: repository() })));
	const job: Job = await json(await api.request(`/api/projects/${project.id}/flows/login/runs`, post()));
	const status = async () => (await json(await api.request(`/api/jobs/${job.id}`))).job.status;

	// the first step is running: a pause holds the run before the second one
	expect((await api.request(`/api/jobs/${job.id}/pause`, post())).status).toBe(204);
	release();
	await expect.poll(status).toBe('paused');

	expect((await api.request(`/api/jobs/${job.id}/resume`, post())).status).toBe(204);
	await expect.poll(status).toBe('running');
	await expect
		.poll(() => {
			release();
			return status();
		})
		.toBe('passed');

	const stream = await (await api.request(`/api/jobs/${job.id}/events`)).text();
	const events: JobEvent[] = stream
		.split('\n')
		.filter((line) => line.startsWith('data: {"type"'))
		.map((line) => JSON.parse(line.slice(6)));
	expect(events.flatMap((e) => (e.type === 'status' ? [e.status] : []))).toEqual([
		'running',
		'paused',
		'running',
		'passed',
	]);
	expect(events.map((e) => e.seq)).toEqual(events.map((_, index) => index + 1));
	expect(stream).toContain('event: end');

	// it has ended, so there is nothing left to control
	expect((await api.request(`/api/jobs/${job.id}/stop`, post())).status).toBe(409);
	// a refusal carries a code for the dashboard beside its English detail
	const refused = await json(await api.request(`/api/jobs/${job.id}/stop`, post()));
	expect(refused).toMatchObject({ status: 409, code: 'job_not_running', params: { status: expect.any(String) } });
	// nothing is kept in this test, and a name that tries to leave the folder is not even looked for
	expect((await api.request(`/api/jobs/${job.id}/artifacts/01-open.jpg`)).status).toBe(404);
	expect((await api.request(`/api/jobs/${job.id}/artifacts/..%2Fqa-gard.db`)).status).toBe(400);
	await api.close();
});

test('a stop ends a run that is waiting on a step', async () => {
	const { executor } = heldExecutor();
	const api = await app(executor);
	const project = await json(await api.request('/api/projects', post({ path: repository() })));
	const job: Job = await json(await api.request(`/api/projects/${project.id}/flows/login/runs`, post()));

	expect((await api.request(`/api/jobs/${job.id}/stop`, post())).status).toBe(204);
	// the held step never returns by itself, and the stop does not wait for it
	await expect.poll(async () => (await json(await api.request(`/api/jobs/${job.id}`))).job.status).toBe('stopped');
	await api.close();
});

/** Waits until the job has ended, and returns it with its events. */
async function ended(api: Awaited<ReturnType<typeof app>>, id: string) {
	for (let attempt = 0; attempt < 200; attempt++) {
		const got = await json(await api.request(`/api/jobs/${id}`));
		if (['passed', 'failed', 'stopped', 'error'].includes(got.job.status)) return got;
		await new Promise((resolve) => setTimeout(resolve, 5));
	}
	throw new Error('The job did not end');
}

test('a scan writes the app model, an answer is kept across scans, and an exploration proposes flows to accept or reject', async () => {
	const dir = mkdtempSync(join(tmpdir(), 'qa-gard-test-'));
	const flow = {
		id: 'open-login',
		title: 'Open the login page',
		goal: 'A visitor finds where to log in',
		needs: [],
		steps: [{ id: 'click', do: 'Click "Log in"' }],
		checks: [{ id: 'there', expect: 'The address ends with /login' }],
	};
	const api = await app(undefined, {
		scan: async (_options, task) => {
			task.emit({ type: 'log', message: { code: 'scan_read', params: { path: 'README.md' } } });
			return {
				facts: [{ id: 'login-page', topic: 'login', fact: 'Users log in at /login.', source: 'file:src/login.ts' }],
				questions: [{ id: 'accounts', topic: 'login', question: 'Which accounts may tests use?', why: 'To log in.' }],
				baseUrl: 'http://localhost:3000',
				start: 'npm run dev',
			};
		},
		explore: async (options) => ({
			facts: [
				{ id: 'login-page', topic: 'login', fact: 'Users log in at /signin.', source: 'browser:/signin' },
				// what a person answered is not the browser's to replace
				{ id: 'answer-accounts', topic: 'login', fact: 'Guessed.', source: 'browser:/' },
			],
			flows: [flow, { ...flow, id: 'second' }],
			summary: `Knew ${options.facts.length} facts.`,
		}),
	});
	const project = await json(await api.request('/api/projects', post({ path: dir })));
	const files = async () => (await json(await api.request(`/api/projects/${project.id}`))).files;

	// exploring needs to know where the app answers
	expect((await json(await api.request(`/api/projects/${project.id}/explore`, post()))).code).toBe('config_missing');

	const scan = await json(await api.request(`/api/projects/${project.id}/scan`, post()));
	expect(scan.kind).toBe('scan');
	const scanned = await ended(api, scan.id);
	expect(scanned.job.status).toBe('passed');
	expect(scanned.events.map((event: JobEvent) => event.type)).toEqual(['status', 'log', 'status']);
	let now = await files();
	expect(now.facts).toHaveLength(1);
	expect(now.questions[0].question).toBe('Which accounts may tests use?');
	// the scan found where the app answers, so there is a first config
	expect(now.config.baseUrl).toBe('http://localhost:3000');
	expect(readFileSync(join(dir, '.qa-gard', 'config.yml'), 'utf8')).toContain('npm run dev');

	const answered = await api.request(
		`/api/projects/${project.id}/questions/accounts/answer`,
		post({ answer: 'The seeded admin.' }),
	);
	expect(answered.status).toBe(204);
	expect((await api.request(`/api/projects/${project.id}/questions/nope/answer`, post({ answer: 'x' }))).status).toBe(
		404,
	);
	// a second scan keeps the answer, as the question's and as a fact
	await ended(api, (await json(await api.request(`/api/projects/${project.id}/scan`, post()))).id);
	now = await files();
	expect(now.questions).toEqual([expect.objectContaining({ id: 'accounts', answer: 'The seeded admin.' })]);
	expect(now.facts.map((fact: { source: string }) => fact.source).sort()).toEqual([
		'answer:accounts',
		'file:src/login.ts',
	]);

	const explored = await ended(api, (await json(await api.request(`/api/projects/${project.id}/explore`, post()))).id);
	expect(explored.job.status).toBe('passed');
	expect(explored.events.at(-2)).toMatchObject({ type: 'log', message: 'Knew 2 facts.' });
	now = await files();
	expect(now.facts.find((fact: { id: string }) => fact.id === 'login-page').source).toBe('browser:/signin');
	expect(now.facts.find((fact: { id: string }) => fact.id === 'answer-accounts').source).toBe('answer:accounts');
	expect(now.proposed.map((f: { id: string }) => f.id)).toEqual(['open-login', 'second']);
	expect(now.flows).toEqual([]);

	expect((await api.request(`/api/projects/${project.id}/proposed/open-login/accept`, post())).status).toBe(204);
	expect((await api.request(`/api/projects/${project.id}/proposed/second`, { method: 'DELETE' })).status).toBe(204);
	expect((await api.request(`/api/projects/${project.id}/proposed/..%2Fconfig/accept`, post())).status).toBe(404);
	now = await files();
	expect(now.proposed).toEqual([]);
	expect(now.flows).toEqual([flow]);
	expect(existsSync(join(dir, '.qa-gard', 'flows', 'open-login.yml'))).toBe(true);
});

test('without a Claude API key a scan is refused, and says why', async () => {
	const api = await app();
	const project = await json(await api.request('/api/projects', post({ path: repository() })));
	const refused = await api.request(`/api/projects/${project.id}/scan`, post());
	expect(refused.status).toBe(400);
	expect((await json(refused)).code).toBe('no_api_key');
});
