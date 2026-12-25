import { once } from 'node:events';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { type AddressInfo, connect } from 'node:net';
import { hostname, tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import type { Executor, FlowHistory, Job, JobEvent, SuiteRun } from '@qa-gard/core';
import { createTestApp } from 'hinojs/testing';
import { expect, test } from 'vitest';
import { options } from './app.js';
import { Env } from './env.js';
import { knownHost } from './host.js';
import { Agents, type ExecutorRequest, Executors } from './executors.js';
import { JobService } from './jobs.service.js';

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

async function app(
	executor?: Executor | ((request: ExecutorRequest) => Executor),
	agents?: Partial<Agents>,
	auth: 'on' | 'off' = 'off',
	data = ':memory:',
	more: Record<string, unknown> = {},
) {
	const env = {
		PORT: 0,
		// the tests of everything but sign-in are the person at this machine
		QA_GARD_AUTH: auth,
		QA_GARD_HOST: '127.0.0.1',
		QA_GARD_DATA: data,
		QA_GARD_DEMO_DELAY: 0,
		QA_GARD_EXECUTOR: 'demo',
		QA_GARD_HEADED: false,
		...more,
	};
	return createTestApp({
		...options,
		overrides: [
			{ provide: Env, useValue: env },
			...(executor
				? [
						{
							provide: Executors,
							useValue: { create: typeof executor === 'function' ? executor : () => executor },
						},
					]
				: []),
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
async function ended_(api: Awaited<ReturnType<typeof app>>, id: string) {
	// long enough for a machine that runs the tests of every package at once
	for (let attempt = 0; attempt < 2000; attempt++) {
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
		never: [],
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
				login: { url: '/login', roles: ['admin'] },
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
	const scanned = await ended_(api, scan.id);
	expect(scanned.job.status).toBe('passed');
	expect(scanned.events.map((event: JobEvent) => event.type)).toEqual(['status', 'log', 'status']);
	let now = await files();
	expect(now.facts).toHaveLength(1);
	expect(now.questions[0].question).toBe('Which accounts may tests use?');
	// the scan found where the app answers, so there is a first config
	expect(now.config.baseUrl).toBe('http://localhost:3000');
	// with how to log in, and with the command that starts the app for a person to switch on
	expect(now.config.login).toMatchObject({ url: '/login', roles: ['admin'] });
	expect(now.config.start).toBeUndefined();
	expect(readFileSync(join(dir, '.qa-gard', 'config.yml'), 'utf8')).toContain('#   command: "npm run dev"');

	const answered = await api.request(
		`/api/projects/${project.id}/questions/accounts/answer`,
		post({ answer: 'The seeded admin.' }),
	);
	expect(answered.status).toBe(204);
	expect((await api.request(`/api/projects/${project.id}/questions/nope/answer`, post({ answer: 'x' }))).status).toBe(
		404,
	);
	// a second scan keeps the answer, as the question's and as a fact
	await ended_(api, (await json(await api.request(`/api/projects/${project.id}/scan`, post()))).id);
	now = await files();
	expect(now.questions).toEqual([expect.objectContaining({ id: 'accounts', answer: 'The seeded admin.' })]);
	expect(now.facts.map((fact: { source: string }) => fact.source).sort()).toEqual([
		'answer:accounts',
		'file:src/login.ts',
	]);

	const explored = await ended_(api, (await json(await api.request(`/api/projects/${project.id}/explore`, post()))).id);
	expect(explored.job.status).toBe('passed');
	expect(explored.events.at(-2)).toMatchObject({ type: 'log', message: 'Knew 2 facts.' });
	now = await files();
	expect(now.facts.find((fact: { id: string }) => fact.id === 'login-page').source).toBe('browser:/signin');
	expect(now.facts.find((fact: { id: string }) => fact.id === 'answer-accounts').source).toBe('answer:accounts');
	expect(now.drafts.map((f: { id: string }) => f.id)).toEqual(['open-login', 'second']);
	expect(now.flows).toEqual([]);

	expect((await api.request(`/api/projects/${project.id}/drafts/open-login/accept`, post())).status).toBe(201);
	expect(
		(await api.request(`/api/projects/${project.id}/drafts/second/reject`, post({ reason: 'Not needed' }))).status,
	).toBe(204);
	expect((await api.request(`/api/projects/${project.id}/drafts/nope/accept`, post())).status).toBe(404);
	now = await files();
	expect(now.drafts).toEqual([]);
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

const typed = {
	id: 'log-out',
	title: 'Log out',
	goal: 'Leave the app',
	steps: [
		{ id: 'open', do: 'Open the menu' },
		{ id: 'leave', do: 'Click the wrong button' },
	],
	checks: [
		{ id: 'out', expect: 'The login page is shown', source: 'file:README.md' },
		{ id: 'message', expect: 'A message says goodbye', source: 'file:src/logout.ts', guess: true },
	],
};

/** Waits until the job waits or has ended. */
async function settled(api: Awaited<ReturnType<typeof app>>, id: string, status: string) {
	for (let attempt = 0; attempt < 200; attempt++) {
		const got = await json(await api.request(`/api/jobs/${id}`));
		if (got.job.status === status) return got;
		await new Promise((resolve) => setTimeout(resolve, 5));
	}
	throw new Error(`The job did not become ${status}`);
}

test('a draft is tried, a step that fails is reworded, and it joins the suite once its guesses are confirmed', async () => {
	const done: string[] = [];
	const executor: Executor = {
		name: 'literal',
		open: async () => {},
		act: async (step) => {
			done.push(step.do);
			return step.do.includes('wrong') ? { ok: false, note: 'There is no such button' } : { ok: true };
		},
		check: async () => ({ passed: true, evidence: 'seen' }),
		close: async () => {},
	};
	const dir = repository();
	const api = await app(executor);
	const project = await json(await api.request('/api/projects', post({ path: dir })));
	const url = `/api/projects/${project.id}`;

	// a draft cannot take the id of a flow, and has to be a flow
	expect((await json(await api.request(`${url}/drafts`, post({ flow: { ...typed, id: 'login' } })))).code).toBe(
		'flow_exists',
	);
	expect((await json(await api.request(`${url}/drafts`, post({ flow: { ...typed, steps: [] } })))).code).toBe(
		'flow_invalid',
	);
	expect((await api.request(`${url}/drafts`, post({ flow: typed }))).status).toBe(201);
	expect((await json(await api.request(url))).files.drafts.map((flow: { id: string }) => flow.id)).toEqual(['log-out']);

	const job = await json(await api.request(`${url}/drafts/log-out/try`, post()));
	expect(job).toMatchObject({ kind: 'run', draft: true, flowId: 'log-out' });
	const waiting = await settled(api, job.id, 'paused');
	expect(waiting.events.at(-1)).toMatchObject({
		status: 'paused',
		reason: { code: 'step_waiting', params: { step: 'leave' } },
	});

	// only the step it waits on can be reworded
	expect((await api.request(`/api/jobs/${job.id}/steps/open`, post({ do: 'x' }))).status).toBe(409);
	// trying again as it is fails again, and waits again
	await api.request(`/api/jobs/${job.id}/resume`, post());
	await settled(api, job.id, 'paused');
	expect((await api.request(`/api/jobs/${job.id}/steps/leave`, post({ do: 'Click "Log out"' }))).status).toBe(204);
	const ended = await ended_(api, job.id);
	expect(ended.job.status).toBe('passed');
	expect(done).toEqual(['Open the menu', 'Click the wrong button', 'Click the wrong button', 'Click "Log out"']);
	// the new words are in the job's copy of the flow and in the draft's file
	expect(ended.job.flow.steps[1].do).toBe('Click "Log out"');
	expect(readFileSync(join(dir, '.qa-gard', 'drafts', 'log-out.yml'), 'utf8')).toContain('Click "Log out"');

	// a guess has to be confirmed or reworded first
	expect((await json(await api.request(`${url}/drafts/log-out/accept`, post()))).code).toBe('checks_unconfirmed');
	const draft = (await json(await api.request(url))).files.drafts[0];
	const confirmed = { ...draft, checks: draft.checks.map(({ guess: _guess, ...check }: { guess?: boolean }) => check) };
	// a new flow cannot take the id of a draft it does not come from: there would be two with one id
	expect((await json(await api.request(`${url}/flows`, post({ flow: confirmed })))).code).toBe('draft_exists');
	const saved = await api.request(`${url}/flows`, post({ flow: confirmed, draft: 'log-out' }));
	expect(saved.status).toBe(201);
	let files = (await json(await api.request(url))).files;
	expect(files.drafts).toEqual([]);
	expect(files.flows.map((flow: { id: string }) => flow.id)).toEqual(['log-out', 'login']);

	// an accepted flow is changed in place, and can be removed
	expect((await api.request(`${url}/flows`, post({ flow: { ...confirmed, title: 'Sign out' } }))).status).toBe(201);
	files = (await json(await api.request(url))).files;
	expect(files.flows.find((flow: { id: string }) => flow.id === 'log-out').title).toBe('Sign out');
	expect((await api.request(`${url}/flows/log-out`, { method: 'DELETE' })).status).toBe(204);
	expect((await json(await api.request(url))).files.flows).toHaveLength(1);
});

test('a goal is drafted into a flow, and a proposal keeps goals, drafts, questions and rejections', async () => {
	const dir = repository();
	let rejectedSeen: string[] = [];
	const api = await app(undefined, {
		draft: async (options) => ({ ...typed, goal: options.goal, needs: [] }) as never,
		propose: async (options) => {
			rejectedSeen = options.rejected.map((item) => `${item.id}: ${item.reason}`);
			return {
				goals: [
					{ id: 'get-in', goal: 'Get into the app', flows: ['login'] },
					{ id: 'get-out', goal: 'Leave the app', flows: [] },
				],
				drafts: options.rejected.length ? [] : [{ ...typed, needs: [] } as never],
				covers: (options.rejected.length ? {} : { 'log-out': 'get-out' }) as Record<string, string>,
				questions: [
					{ id: 'timeout', topic: 'login', question: 'When does a session end?', why: 'It decides a check.' },
				],
				review: [],
				summary: 'Done.',
			};
		},
	});
	const project = await json(await api.request('/api/projects', post({ path: dir })));
	const url = `/api/projects/${project.id}`;

	const drafted = await json(await api.request(`${url}/draft`, post({ goal: 'Leave the app safely' })));
	expect(drafted.flow.goal).toBe('Leave the app safely');
	expect(drafted.cost).toBe(0);
	expect((await json(await api.request(url))).files.drafts).toEqual([]);

	const job = await json(await api.request(`${url}/propose`, post({})));
	expect(job.kind).toBe('propose');
	expect((await ended_(api, job.id)).job.status).toBe('passed');
	let files = (await json(await api.request(url))).files;
	expect(files.goals).toEqual([
		{ id: 'get-in', goal: 'Get into the app', flows: ['login'] },
		{ id: 'get-out', goal: 'Leave the app', flows: ['log-out'] },
	]);
	expect(files.drafts.map((flow: { id: string }) => flow.id)).toEqual(['log-out']);
	expect(files.questions.map((question: { id: string }) => question.id)).toEqual(['timeout']);

	// a rejected draft is remembered with its reason, and told to the next proposal
	expect((await api.request(`${url}/drafts/log-out/reject`, post({ reason: 'There is no log out yet' }))).status).toBe(
		204,
	);
	await ended_(api, (await json(await api.request(`${url}/propose`, post({})))).id);
	expect(rejectedSeen).toEqual(['log-out: There is no log out yet']);
	files = (await json(await api.request(url))).files;
	expect(files.drafts).toEqual([]);
	expect(files.questions).toHaveLength(1);

	// comparing with the last scan needs a scan of a git commit
	expect((await json(await api.request(`${url}/propose`, post({ changes: true })))).code).toBe('not_a_git_repository');
});

test('break attempts are written, run one after the other, and counted in the coverage table', async () => {
	const acted: string[] = [];
	const executor: Executor = {
		name: 'literal',
		open: async (context) => {
			acted.push(`open ${(context.faults ?? []).map((fault) => fault.kind).join(',')}`);
		},
		act: async (step) => {
			acted.push(step.do);
			if (step.do.includes('Cannot')) return { ok: false, note: 'No such control' };
			return step.do.includes('empty') ? { ok: false, refused: true, note: 'The form asks for a value' } : { ok: true };
		},
		check: async (check) => ({ passed: !check.expect.includes('once'), evidence: 'seen' }),
		close: async () => {},
	};
	const dir = repository();
	const variants = [
		{
			id: 'login-empty',
			title: 'Log in with nothing',
			strategy: 'input-empty' as const,
			step: 'submit',
			steps: [{ id: 'submit', do: 'Leave both fields empty and submit', mayRefuse: true as const }],
			checks: [{ id: 'still-out', expect: 'The login page is still shown' }],
			faults: [],
		},
		{
			id: 'login-twice',
			title: 'Submit twice',
			strategy: 'sequence-double-submit' as const,
			step: 'submit',
			steps: [{ id: 'submit', do: 'Submit twice quickly' }],
			checks: [{ id: 'once', expect: 'The user is logged in once' }],
			faults: [{ kind: 'slow' as const, ms: 3000 }],
		},
		{
			id: 'login-back',
			title: 'Go back after logging in',
			strategy: 'sequence-back' as const,
			step: 'submit',
			steps: [{ id: 'back', do: 'Cannot be found' }],
			checks: [{ id: 'out', expect: 'The login page is shown' }],
			faults: [],
		},
	];
	let budget = 0;
	const api = await app(executor, {
		hunt: async (options) => {
			budget = options.maxTurns ?? 0;
			return {
				findings: [
					{
						id: 'login-case',
						title: 'The user name is matched exactly',
						found: 'ADMIN logged in as admin.',
						strategy: 'input-boundary',
						step: 'submit',
						steps: [{ id: 'submit', do: 'Log in as "ADMIN"' }],
						checks: [{ id: 'refused', expect: 'The login is refused' }],
						faults: [],
					},
					// one whose id is taken already is left out
					{ ...options.existing[0], found: 'again' } as (typeof options.existing)[number],
				],
				summary: 'Tried the case of the user name.',
			};
		},
		breaks: async (options) => ({
			flow: options.flow.id,
			variants,
			skipped: [{ strategy: 'input-empty', step: 'open', why: 'Opening has no field' }],
		}),
	});
	const project = await json(await api.request('/api/projects', post({ path: dir })));
	const url = `/api/projects/${project.id}/flows/login/breaks`;

	let table = await json(await api.request(url));
	expect(table.breaks).toBeNull();
	expect(table.cells.every((cell: { state: string }) => cell.state === 'none')).toBe(true);

	const written = await json(await api.request(url, post()));
	expect(written.kind).toBe('breaks');
	expect((await ended_(api, written.id)).job.status).toBe('passed');
	expect(existsSync(join(dir, '.qa-gard', 'flows', 'login.breaks.yml'))).toBe(true);
	// the file of break attempts is not a flow, and is not listed as one that cannot be read
	const files = (await json(await api.request(`/api/projects/${project.id}`))).files;
	expect(files.flows.map((flow: { id: string }) => flow.id)).toEqual(['login']);
	expect(files.flowErrors).toEqual([]);

	const all = await json(await api.request(`${url}/runs`, post()));
	expect(all.started).toBe(3);
	const cell = async (strategy: string, step: string) =>
		(await json(await api.request(url))).cells.find(
			(c: { strategy: string; step: string }) => c.strategy === strategy && c.step === step,
		);
	for (let attempt = 0; attempt < 200 && !(await json(await api.request(url))).last['login-back']?.outcome; attempt++) {
		await new Promise((resolve) => setTimeout(resolve, 5));
	}
	// the app refused the empty form, which is what holding up looks like; the double submit broke it
	expect((await cell('input-empty', 'submit')).state).toBe('held');
	expect((await cell('sequence-double-submit', 'submit')).state).toBe('broke');
	expect(await cell('input-empty', 'open')).toMatchObject({ state: 'na', why: 'Opening has no field' });
	// an attempt that stopped at a step was not carried out: that is no verdict on the app
	expect((await cell('sequence-back', 'submit')).state).toBe('untried');
	expect((await json(await api.request(url))).last['login-back']).toMatchObject({ status: 'failed', outcome: 'stuck' });
	expect(acted).toEqual([
		'open ',
		'Leave both fields empty and submit',
		'open slow',
		'Submit twice quickly',
		'open ',
		'Cannot be found',
	]);

	table = await json(await api.request(url));
	const run = await json(await api.request(`/api/jobs/${table.last['login-empty'].jobId}`));
	expect(run.job).toMatchObject({ kind: 'run', flowId: 'login', variantId: 'login-empty', status: 'passed' });
	expect(run.job.flow.title).toBe('Log in with nothing');
	expect(run.events.find((event: JobEvent) => event.type === 'step' && event.state !== 'started')).toMatchObject({
		state: 'refused',
	});

	// an attempt that was edited since its run has no result yet
	const file = join(dir, '.qa-gard', 'flows', 'login.breaks.yml');
	writeFileSync(
		file,
		readFileSync(file, 'utf8').replace('Leave both fields empty and submit', 'Submit with nothing typed'),
	);
	expect((await cell('input-empty', 'submit')).state).toBe('untried');
	expect((await json(await api.request(url))).last['login-empty']).toBeUndefined();

	// free exploration adds what it found to the same file, as attempts with no verdict yet
	const hunted = await json(await api.request(`${url}/hunt`, post({ turns: 10 })));
	expect(hunted.kind).toBe('hunt');
	expect((await ended_(api, hunted.id)).job.status).toBe('passed');
	expect(budget).toBe(10);
	const after = await json(await api.request(url));
	expect(after.breaks.variants.at(-1)).toMatchObject({ id: 'login-case', found: 'ADMIN logged in as admin.' });
	expect((await cell('input-boundary', 'submit')).state).toBe('untried');

	// a variant is pruned, and one that is not there cannot be run
	expect((await api.request(`${url}/login-twice`, { method: 'DELETE' })).status).toBe(204);
	expect((await api.request(`${url}/login-twice/runs`, post())).status).toBe(404);
	expect((await cell('sequence-double-submit', 'submit')).state).toBe('none');
});

test('a break attempt is refused when the app is not a test environment', async () => {
	const dir = repository();
	writeFileSync(join(dir, '.qa-gard', 'config.yml'), 'baseUrl: https://shop.example.com\n');
	writeFileSync(
		join(dir, '.qa-gard', 'flows', 'login.breaks.yml'),
		'flow: login\nvariants:\n  - { id: v, title: V, strategy: input-empty, step: open, steps: [{ id: a, do: x }], checks: [{ id: c, expect: y }] }\n',
	);
	const api = await app(heldExecutor().executor);
	const project = await json(await api.request('/api/projects', post({ path: dir })));
	const refused = await api.request(`/api/projects/${project.id}/flows/login/breaks/v/runs`, post());
	expect(refused.status).toBe(400);
	expect((await json(refused)).code).toBe('not_test_environment');
	expect((await json(await api.request(`/api/projects/${project.id}/flows/login/breaks/hunt`, post({})))).code).toBe(
		'not_test_environment',
	);
	// an ordinary run of the flow is not a break attempt, and is allowed
	expect((await api.request(`/api/projects/${project.id}/flows/login/runs`, post())).status).toBe(201);
});

test('a test account is kept by the server, never given back, and logs a run in', async () => {
	// values that exist only in this test
	const password = 'only-for-this-test-4K';
	const secret = 'JBSWY3DPEHPK3PXP';
	const logins: { username: string; password: string; code: string }[] = [];
	const executor: Executor = {
		name: 'literal',
		open: async (context) => {
			if (!context.login) return;
			logins.push({
				username: context.login.username,
				password: await context.login.secret('password'),
				code: await context.login.secret('totp'),
			});
		},
		act: async () => ({ ok: true }),
		check: async () => ({ passed: true, evidence: 'seen' }),
		close: async () => {},
	};
	const dir = repository();
	writeFileSync(
		join(dir, '.qa-gard', 'config.yml'),
		'baseUrl: http://localhost:4000\nlogin:\n  url: /sign-in\n  roles: [admin, editor]\n',
	);
	const flow = join(dir, '.qa-gard', 'flows', 'login.yml');
	writeFileSync(flow, `${readFileSync(flow, 'utf8')}\nrole: admin\n`);
	const api = await app(executor);
	const project = await json(await api.request('/api/projects', post({ path: dir })));
	const accounts = `/api/projects/${project.id}/accounts`;
	const put = (role: string, body: unknown) =>
		api.request(`${accounts}/${role}`, {
			method: 'PUT',
			headers: { 'content-type': 'application/json' },
			body: JSON.stringify(body),
		});

	expect(await json(await api.request(accounts))).toEqual([
		{ role: 'admin', username: null, email: null, hasPassword: false, hasTotp: false, source: 'none' },
		{ role: 'editor', username: null, email: null, hasPassword: false, hasTotp: false, source: 'none' },
	]);
	// a flow of a role that logs in is not run without its account
	const refused = await api.request(`/api/projects/${project.id}/flows/login/runs`, post());
	expect(refused.status).toBe(400);
	expect(await json(refused)).toMatchObject({ code: 'account_missing', params: { role: 'admin' } });

	const saved = await put('admin', { username: 'root', password, totp: secret });
	const text = await saved.text();
	expect(JSON.parse(text)[0]).toEqual({
		role: 'admin',
		username: 'root',
		email: null,
		hasPassword: true,
		hasTotp: true,
		source: 'stored',
	});
	expect(text).not.toContain(password);
	expect(text).not.toContain(secret);

	const job = await json(await api.request(`/api/projects/${project.id}/flows/login/runs`, post()));
	const done = await ended_(api, job.id);
	expect(done.job.status).toBe('passed');
	expect(logins).toHaveLength(1);
	expect(logins[0]).toMatchObject({ username: 'root', password });
	expect(logins[0]?.code).toMatch(/^\d{6}$/);
	// the run says who it logged in as, and nothing of the job holds a secret
	expect(done.events.find((event: JobEvent) => event.type === 'log')).toMatchObject({
		message: { code: 'login_done', params: { role: 'admin', username: 'root' } },
	});
	const record = JSON.stringify(done);
	expect(record).not.toContain(password);
	expect(record).not.toContain(secret);
	expect(record).not.toContain(logins[0]?.code);

	// a change of the name alone keeps the password; an empty TOTP secret removes it
	expect((await json(await put('admin', { username: 'chief', totp: '' })))[0]).toMatchObject({
		username: 'chief',
		hasPassword: true,
		hasTotp: false,
	});
	// what is wrong is named by its field, not by what was typed
	const invalid = await put('admin', { username: 'chief', totp: 'not base32 !' });
	expect(invalid.status).toBe(400);
	const reason = await invalid.text();
	expect(JSON.parse(reason)).toMatchObject({ code: 'account_invalid', params: { field: 'totp' } });
	expect(reason).not.toContain('not base32 !');
	expect((await json(await put('visitor', { username: 'x', password: 'y' }))).code).toBe('role_not_declared');

	// an account can come from the environment instead, as in CI
	process.env.QA_GARD_ACCOUNT_EDITOR_USERNAME = 'ed';
	process.env.QA_GARD_ACCOUNT_EDITOR_PASSWORD = password;
	try {
		expect((await json(await api.request(accounts)))[1]).toEqual({
			role: 'editor',
			username: 'ed',
			email: null,
			hasPassword: true,
			hasTotp: false,
			source: 'environment',
		});
	} finally {
		delete process.env.QA_GARD_ACCOUNT_EDITOR_USERNAME;
		delete process.env.QA_GARD_ACCOUNT_EDITOR_PASSWORD;
	}

	expect((await api.request(`${accounts}/admin`, { method: 'DELETE' })).status).toBe(204);
	expect((await api.request(`${accounts}/admin`, { method: 'DELETE' })).status).toBe(404);
	expect((await json(await api.request(accounts)))[0].source).toBe('none');
});

test('with a test inbox an account needs no password, and the inbox listens for as long as the job', async () => {
	const port = await new Promise<number>((resolve) => {
		const server = createServer().listen(0, '127.0.0.1', () => {
			const { port } = server.address() as AddressInfo;
			server.close(() => resolve(port));
		});
	});
	const listens = () =>
		new Promise<boolean>((resolve) => {
			const socket = connect(port, '127.0.0.1');
			socket.once('connect', () => resolve(true)).once('error', () => resolve(false));
			socket.once('connect', () => socket.destroy());
		});
	const given: unknown[] = [];
	const listening: boolean[] = [];
	const executor: Executor = {
		name: 'table',
		open: async ({ login }) => {
			given.push([login?.username, login?.hasPassword, login?.inbox]);
		},
		// the app may send mail at any step, not only while someone logs in
		act: async () => {
			listening.push(await listens());
			return { ok: true };
		},
		check: async () => ({ passed: true, evidence: 'seen' }),
		close: async () => {},
	};
	const dir = repository();
	const config = (inbox: string) =>
		writeFileSync(
			join(dir, '.qa-gard', 'config.yml'),
			`baseUrl: http://localhost:4000\nlogin:\n  roles: [staff]\n${inbox}`,
		);
	config(`  inbox: { port: ${port} }\n`);
	const flow = join(dir, '.qa-gard', 'flows', 'login.yml');
	writeFileSync(flow, `${readFileSync(flow, 'utf8')}\nrole: staff\n`);
	const api = await app(executor);
	const project = await json(await api.request('/api/projects', post({ path: dir })));
	const save = (body: unknown) =>
		api.request(`/api/projects/${project.id}/accounts/staff`, {
			method: 'PUT',
			headers: { 'content-type': 'application/json' },
			body: JSON.stringify(body),
		});
	const run = () => api.request(`/api/projects/${project.id}/flows/login/runs`, post());

	// without a password there has to be an address for the app to write to
	expect(await json(await save({ username: 'staff' }))).toMatchObject({
		code: 'account_invalid',
		params: { field: 'email' },
	});
	expect((await json(await save({ username: 'staff', email: 'not one' }))).params).toEqual({ field: 'email' });
	expect(await json(await save({ username: 'staff', email: 'staff@example.test' }))).toEqual([
		{
			role: 'staff',
			username: 'staff',
			email: 'staff@example.test',
			hasPassword: false,
			hasTotp: false,
			source: 'stored',
		},
	]);
	// a password that was stored stays when none is sent, and goes only when that is asked for
	expect((await json(await save({ username: 'staff', password: 'kept-1234' })))[0]).toMatchObject({
		hasPassword: true,
	});
	expect((await json(await save({ username: 'staff' })))[0]).toMatchObject({ hasPassword: true });
	expect((await json(await save({ username: 'staff', password: null })))[0]).toMatchObject({ hasPassword: false });
	const done = await ended_(api, (await json(await run())).id);
	expect(done.job.status).toBe('passed');
	expect(given).toEqual([['staff', false, { port, address: 'staff@example.test' }]]);
	expect(listening).toEqual([true, true]);
	expect(await listens()).toBe(false);

	// another program has the port: the job ends with a reason, and the app is not touched
	const taken = createServer().listen(port, '127.0.0.1');
	await once(taken, 'listening');
	const refused = await ended_(api, (await json(await run())).id);
	expect(refused.job.status).toBe('error');
	expect(refused.events.at(-1)).toMatchObject({ reason: { code: 'inbox_port_in_use', params: { port } } });
	expect(given).toHaveLength(1);
	await new Promise((resolve) => taken.close(resolve));

	// the inbox is gone from the config: the account cannot log in any more, and a new one like it is refused
	config('');
	expect(await json(await run())).toMatchObject({ code: 'account_no_password', params: { role: 'staff' } });
	expect((await json(await save({ username: 'staff' }))).params).toEqual({ field: 'password' });
	await api.close();
});

test('an exploration is given the accounts of the roles that log in, in a test environment only', async () => {
	// a value that exists only in this test
	const password = 'only-for-this-test-9Z';
	const given: string[][] = [];
	const hunted: (string | undefined)[] = [];
	const api = await app(undefined, {
		explore: async (options) => {
			given.push((options.logins ?? []).map((login) => `${login.role} ${login.username}`));
			return { facts: [], flows: [], summary: '' };
		},
		hunt: async (options) => {
			hunted.push(options.login?.role);
			return { findings: [], summary: '' };
		},
	});
	const dir = repository();
	const config = (text: string) => writeFileSync(join(dir, '.qa-gard', 'config.yml'), text);
	config('baseUrl: http://localhost:4000\nlogin:\n  roles: [staff, chief]\n');
	const flow = join(dir, '.qa-gard', 'flows', 'login.yml');
	writeFileSync(flow, `${readFileSync(flow, 'utf8')}\nrole: staff\n`);
	const project = await json(await api.request('/api/projects', post({ path: dir })));
	const url = `/api/projects/${project.id}`;
	const messages = async () => {
		const done = await ended_(api, (await json(await api.request(`${url}/explore`, post()))).id);
		expect(done.job.status).toBe('passed');
		expect(JSON.stringify(done)).not.toContain(password);
		return done.events.flatMap((event: JobEvent) => (event.type === 'log' ? [event.message] : []));
	};

	// a hunt around the flow of a role needs its account, as a run does
	const hunt = () => api.request(`${url}/flows/login/breaks/hunt`, post({ turns: 10 }));
	expect((await json(await hunt())).code).toBe('account_missing');

	const saved = await api.request(`${url}/accounts/staff`, {
		method: 'PUT',
		headers: { 'content-type': 'application/json' },
		body: JSON.stringify({ username: 'sam', password }),
	});
	expect(saved.status).toBe(200);
	// the role with no account is left out, and the job says so
	expect(await messages()).toEqual([{ code: 'explore_no_account', params: { role: 'chief' } }]);
	expect(given).toEqual([['staff sam']]);
	await ended_(api, (await json(await hunt())).id);
	expect(hunted).toEqual(['staff']);

	// a model that is logged in could change real data
	config('baseUrl: https://shop.example.com\nlogin:\n  roles: [staff, chief]\n');
	expect(await messages()).toEqual([
		{
			code: 'explore_needs_test_environment',
			params: { roles: 'staff, chief', url: 'https://shop.example.com' },
		},
	]);
	expect(given.at(-1)).toEqual([]);
	config('baseUrl: https://shop.example.com\nenvironment: test\nlogin:\n  roles: [staff]\n');
	expect(await messages()).toEqual([]);
	expect(given.at(-1)).toEqual(['staff sam']);
	await api.close();
});

// --- signing in to qa-gard itself ---

const ana = { email: 'ana@example.com', password: 'correct horse battery' };
/** The cookie a response sets, as a browser would send it back. */
const cookieOf = (response: Response) => ({ cookie: (response.headers.get('set-cookie') ?? '').split(';')[0] ?? '' });
const send = (method: string, headers: Record<string, string>, body?: unknown) => ({
	method,
	headers: { ...headers, ...(body ? { 'content-type': 'application/json' } : {}) },
	...(body ? { body: JSON.stringify(body) } : {}),
});

test('with sign-in on, nothing answers a stranger, and the first person makes the admin account', async () => {
	const api = await app(undefined, undefined, 'on');
	for (const path of ['/api/projects', '/api/status', '/api/users', '/api/jobs/x', '/api/nope']) {
		expect((await api.request(path)).status, path).toBe(401);
	}
	expect((await api.request('/api/projects', post({ path: repository() }))).status).toBe(401);
	expect(await json(await api.request('/api/session'))).toEqual({ required: true, setupRequired: true, user: null });

	const setup = await api.request('/api/auth/setup', post(ana));
	expect(setup.status).toBe(201);
	// the token is in an HttpOnly cookie for the API's paths, and nowhere in the answer
	const set = setup.headers.get('set-cookie') ?? '';
	expect(set).toMatch(/^qa_gard_session=[\w-]{43}; /);
	for (const part of ['HttpOnly', 'SameSite=Strict', 'Path=/api']) expect(set).toContain(part);
	expect(await json(setup)).toEqual({ user: { id: expect.any(String), email: ana.email, role: 'admin' } });

	const me = cookieOf(setup);
	expect((await api.request('/api/projects', { headers: me })).status).toBe(200);
	expect(await json(await api.request('/api/session', { headers: me }))).toMatchObject({
		setupRequired: false,
		user: { email: ana.email, role: 'admin', permissions: expect.arrayContaining(['people.manage', 'runs.start']) },
	});
	// a second setup is refused, with a code like every refusal of this API
	const again = await api.request('/api/auth/setup', post({ ...ana, email: 'eve@example.com' }));
	expect(again.status).toBe(409);
	expect(await json(again)).toMatchObject({ code: 'setup_done' });
	const wrong = await api.request('/api/auth/login', post({ ...ana, password: 'not the password' }));
	expect(wrong.status).toBe(401);
	expect(await json(wrong)).toMatchObject({ code: 'invalid_credentials' });

	expect((await api.request('/api/auth/logout', send('POST', me))).status).toBe(204);
	expect((await api.request('/api/projects', { headers: me })).status).toBe(401);
	const back = await api.request('/api/auth/login', post(ana));
	expect((await api.request('/api/projects', { headers: cookieOf(back) })).status).toBe(200);
	await api.close();
});

test('a request that another site started is refused, whoever is signed in', async () => {
	const api = await app(undefined, undefined, 'on');
	const me = cookieOf(await api.request('/api/auth/setup', post(ana)));
	const from = (site: string, origin: string) => ({ ...me, 'sec-fetch-site': site, origin, host: 'qa.localhost' });
	const add = (headers: Record<string, string>) =>
		api.request('http://qa.localhost/api/projects', send('POST', headers, { path: repository() }));

	const foreign = await add(from('cross-site', 'https://evil.test'));
	expect(foreign.status).toBe(403);
	expect(await json(foreign)).toMatchObject({ code: 'cross_site' });
	expect((await add({ ...me, origin: 'https://evil.test', host: 'qa.localhost' })).status).toBe(403);
	expect((await add(from('same-origin', 'http://qa.localhost'))).status).toBe(201);
	// reading is not refused: it changes nothing, and the cookie is Strict besides
	expect((await api.request('/api/projects', { headers: from('cross-site', 'https://evil.test') })).status).toBe(200);
	await api.close();
});

test('an admin invites a member with a link, and a member may not', async () => {
	const api = await app(undefined, undefined, 'on');
	const admin = cookieOf(await api.request('/api/auth/setup', post(ana)));

	const invited = await api.request('/api/invites', send('POST', admin, { email: 'Bo@Example.com' }));
	expect(invited.status).toBe(201);
	const { token, ...invite } = await json(invited);
	expect(invite).toMatchObject({ email: 'bo@example.com', role: 'member' });
	expect(await json(await api.request('/api/invites', { headers: admin }))).toEqual([
		{ id: invite.id, email: 'bo@example.com', role: 'member', reset: false, expiresAt: invite.expiresAt },
	]);
	// the link is opened by someone who is not signed in
	expect(await json(await api.request(`/api/auth/invite/${token}`))).toMatchObject({
		email: 'bo@example.com',
		reset: false,
	});
	const short = await api.request(`/api/auth/invite/${token}`, post({ password: 'short' }));
	expect(short.status).toBe(400);
	expect(await json(short)).toMatchObject({ code: 'invalid' });
	const joined = await api.request(`/api/auth/invite/${token}`, post({ password: 'a long enough one' }));
	expect(joined.status).toBe(201);
	const bo = cookieOf(joined);
	// it worked once
	expect((await api.request(`/api/auth/invite/${token}`)).status).toBe(404);
	expect(await json(await api.request('/api/invites', { headers: admin }))).toEqual([]);

	const people = await json(await api.request('/api/users', { headers: bo }));
	expect(people.map((person: { email: string; role: string }) => [person.email, person.role])).toEqual([
		[ana.email, 'admin'],
		['bo@example.com', 'member'],
	]);
	const boId = people[1].id;
	// a member uses qa-gard, and manages nobody
	expect((await api.request('/api/projects', { headers: bo })).status).toBe(200);
	expect((await api.request('/api/invites', { headers: bo })).status).toBe(403);
	expect((await api.request('/api/invites', send('POST', bo, { email: 'x@example.com' }))).status).toBe(403);
	expect((await api.request(`/api/users/${people[0].id}`, send('DELETE', bo))).status).toBe(403);
	expect((await api.request(`/api/users/${boId}/reset`, send('POST', bo))).status).toBe(403);

	// someone with an account is not invited again
	const twice = await api.request('/api/invites', send('POST', admin, { email: 'bo@example.com' }));
	expect(twice.status).toBe(409);
	expect(await json(twice)).toMatchObject({ code: 'user_exists' });

	// a lost password: the admin makes a link, which sets a new one and ends the old sessions
	const reset = await json(await api.request(`/api/users/${boId}/reset`, send('POST', admin)));
	expect((await json(await api.request(`/api/auth/invite/${reset.token}`))).reset).toBe(true);
	expect((await api.request(`/api/auth/invite/${reset.token}`, post({ password: 'another long one' }))).status).toBe(
		200,
	);
	expect((await api.request('/api/projects', { headers: bo })).status).toBe(401);
	const signedIn = await api.request(
		'/api/auth/login',
		post({ email: 'bo@example.com', password: 'another long one' }),
	);
	expect(signedIn.status).toBe(200);

	// nobody removes themself
	const self = await api.request(`/api/users/${people[0].id}`, send('DELETE', admin));
	expect(self.status).toBe(409);
	expect(await json(self)).toMatchObject({ code: 'cannot_remove_yourself' });
	expect((await api.request(`/api/users/${boId}`, send('DELETE', admin))).status).toBe(204);
	expect((await api.request('/api/projects', { headers: cookieOf(signedIn) })).status).toBe(401);
	await api.close();
});

/** Sign-in on, an admin, and a way to let someone in with a role. */
async function withPeople() {
	const api = await app(undefined, undefined, 'on');
	const admin = cookieOf(await api.request('/api/auth/setup', post(ana)));
	const join = async (email: string, role?: string) => {
		const invite = await json(
			await api.request('/api/invites', send('POST', admin, { email, ...(role ? { role } : {}) })),
		);
		const joined = await api.request(`/api/auth/invite/${invite.token}`, post({ password: 'a long enough one' }));
		return { cookie: cookieOf(joined), id: (await json(joined)).user.id as string };
	};
	const as = (who: Record<string, string>, method: string, path: string, body?: unknown) =>
		api.request(`/api${path}`, send(method, who, body));
	return { api, admin, join, as };
}

test('a role is a set of permissions: a member works with flows, a viewer only reads', async () => {
	const { api, admin, join, as } = await withPeople();
	const project = await json(await as(admin, 'POST', '/projects', { path: repository() }));
	const member = (await join('bo@example.com')).cookie;
	const viewer = (await join('vi@example.com', 'viewer')).cookie;

	expect((await json(await as(viewer, 'GET', '/session'))).user).toMatchObject({ role: 'viewer', permissions: [] });
	expect((await json(await as(member, 'GET', '/session'))).user.permissions).toEqual([
		'projects.remove',
		'flows.edit',
		'runs.start',
	]);
	// what leads to a command of this machine being run, and the test accounts, are not a member's
	expect((await as(member, 'POST', '/projects', { path: repository() })).status).toBe(403);
	expect((await as(member, 'PUT', `/projects/${project.id}/accounts/admin`, { username: 'root' })).status).toBe(403);
	expect((await as(member, 'DELETE', `/projects/${project.id}/accounts/admin`)).status).toBe(403);
	expect((await as(member, 'POST', `/projects/${project.id}/flows/login/reviewed`)).status).toBe(204);
	const run = await as(member, 'POST', `/projects/${project.id}/flows/login/runs`);
	expect(run.status).toBe(201);

	// a viewer reads everything and changes nothing
	expect((await as(viewer, 'GET', `/projects/${project.id}`)).status).toBe(200);
	expect((await as(viewer, 'GET', `/jobs/${(await json(run)).id}`)).status).toBe(200);
	expect((await as(viewer, 'GET', '/roles')).status).toBe(200);
	for (const [method, path, body] of [
		['POST', `/projects/${project.id}/flows/login/runs`],
		['POST', `/projects/${project.id}/suites`, {}],
		['POST', `/projects/${project.id}/scan`],
		['POST', `/projects/${project.id}/flows/login/reviewed`],
		['DELETE', `/projects/${project.id}/flows/login`],
		['POST', `/jobs/${project.id}/stop`],
		['DELETE', `/projects/${project.id}`],
	] as const) {
		expect((await as(viewer, method, path, body)).status, `${method} ${path}`).toBe(403);
	}
	// a member may forget a project that is a folder: nothing is lost with it
	expect((await as(member, 'DELETE', `/projects/${project.id}`)).status).toBe(204);
	await api.close();
});

test('a custom role is made of permissions, given to people, changed, and deleted once nobody has it', async () => {
	const { api, admin, join, as } = await withPeople();
	const listed = await json(await as(admin, 'GET', '/roles'));
	expect(listed.permissions).toContain('accounts.manage');
	expect(listed.roles.map((role: { name: string; builtIn: boolean }) => [role.name, role.builtIn])).toEqual([
		['admin', true],
		['member', true],
		['viewer', true],
	]);

	const made = await as(admin, 'POST', '/roles', { name: 'Lead', permissions: ['runs.start', 'accounts.manage'] });
	expect(made.status).toBe(201);
	// in the order the permissions are listed in, whatever order they were given in
	expect(await json(made)).toEqual({
		name: 'lead',
		permissions: ['accounts.manage', 'runs.start'],
		builtIn: false,
		users: 0,
	});
	for (const [body, status, code] of [
		[{ name: 'lead', permissions: [] }, 409, 'role_exists'],
		[{ name: 'admin', permissions: [] }, 409, 'role_exists'],
		[{ name: 'two words', permissions: [] }, 400, 'role_name_invalid'],
		[{ name: 'other', permissions: ['fly'] }, 400, 'permission_unknown'],
	] as const) {
		const refused = await as(admin, 'POST', '/roles', body);
		expect([refused.status, (await json(refused)).code], body.name).toEqual([status, code]);
	}

	const project = await json(await as(admin, 'POST', '/projects', { path: repository() }));
	const bo = await join('bo@example.com', 'lead');
	const account = () => as(bo.cookie, 'PUT', `/projects/${project.id}/accounts/admin`, { username: 'root' });
	// the role is let in: what is refused now is that the config names no such account
	expect(await json(await account())).toMatchObject({ code: 'role_not_declared' });
	expect((await as(bo.cookie, 'POST', `/projects/${project.id}/flows/login/reviewed`)).status).toBe(403);

	// a change holds at once, for everyone who has the role
	expect((await as(admin, 'PUT', '/roles/lead', { permissions: ['flows.edit'] })).status).toBe(200);
	expect((await account()).status).toBe(403);
	expect((await as(bo.cookie, 'POST', `/projects/${project.id}/flows/login/reviewed`)).status).toBe(204);

	const inUse = await as(admin, 'DELETE', '/roles/lead');
	expect([inUse.status, (await json(inUse)).code]).toEqual([409, 'role_in_use']);
	expect((await as(admin, 'PUT', '/roles/member', { permissions: [] })).status).toBe(409);
	expect((await as(admin, 'DELETE', '/roles/viewer')).status).toBe(409);

	// another role for the person, and the custom one can go
	const moved = await as(admin, 'PATCH', `/users/${bo.id}`, { role: 'viewer' });
	expect(await json(moved)).toMatchObject({ email: 'bo@example.com', role: 'viewer' });
	expect((await as(bo.cookie, 'POST', `/projects/${project.id}/flows/login/reviewed`)).status).toBe(403);
	expect((await as(admin, 'PATCH', `/users/${bo.id}`, { role: 'nobody' })).status).toBe(404);
	// an invite that names it keeps it too
	const invited = await json(await as(admin, 'POST', '/invites', { email: 'cy@example.com', role: 'lead' }));
	expect((await as(admin, 'DELETE', '/roles/lead')).status).toBe(409);
	expect((await as(admin, 'DELETE', `/invites/${invited.id}`)).status).toBe(204);
	expect((await as(admin, 'DELETE', '/roles/lead')).status).toBe(204);
	expect((await as(admin, 'DELETE', '/roles/lead')).status).toBe(404);
	await api.close();
});

test('nobody gives what they do not have, and one admin always remains', async () => {
	const { api, admin, join, as } = await withPeople();
	expect((await as(admin, 'POST', '/roles', { name: 'hr', permissions: ['people.manage'] })).status).toBe(201);
	const hr = await join('hr@example.com', 'hr');
	const bo = await join('bo@example.com');
	const people = await json(await as(admin, 'GET', '/users'));
	const anaId = people[0].id as string;

	// someone who manages people cannot make an admin, of themself or of anyone, nor a role with more than they have
	for (const [method, path, body] of [
		['PATCH', `/users/${hr.id}`, { role: 'admin' }],
		['PATCH', `/users/${bo.id}`, { role: 'admin' }],
		['POST', '/invites', { email: 'x@example.com', role: 'admin' }],
		['POST', '/invites', { email: 'x@example.com', role: 'member' }],
		['POST', '/roles', { name: 'boss', permissions: ['people.manage', 'git.manage'] }],
		['PUT', '/roles/hr', { permissions: ['people.manage', 'git.manage'] }],
		// nor take over, or remove, an account that may do more
		['POST', `/users/${anaId}/reset`],
		['DELETE', `/users/${anaId}`],
		['PATCH', `/users/${anaId}`, { role: 'viewer' }],
		['DELETE', `/users/${bo.id}`],
	] as const) {
		const refused = await as(hr.cookie, method, path, body);
		expect([refused.status, (await json(refused)).code], `${method} ${path}`).toEqual([403, 'role_beyond_yours']);
	}
	// what is within their own they may give
	const own = await as(hr.cookie, 'POST', '/invites', { email: 'vi@example.com', role: 'viewer' });
	expect(own.status).toBe(201);
	// and take back, but not the invite of someone who will be able to do more
	const forAdmin = await json(await as(admin, 'POST', '/invites', { email: 'ad@example.com', role: 'admin' }));
	const kept = await as(hr.cookie, 'DELETE', `/invites/${forAdmin.id}`);
	expect([kept.status, (await json(kept)).code]).toEqual([403, 'role_beyond_yours']);
	expect((await as(hr.cookie, 'DELETE', `/invites/${(await json(own)).id}`)).status).toBe(204);
	expect((await as(hr.cookie, 'POST', '/roles', { name: 'hr-two', permissions: ['people.manage'] })).status).toBe(201);

	// the only admin stays one
	const last = await as(admin, 'PATCH', `/users/${anaId}`, { role: 'member' });
	expect([last.status, (await json(last)).code]).toEqual([409, 'role_last_admin']);
	expect((await as(admin, 'PATCH', `/users/${bo.id}`, { role: 'admin' })).status).toBe(200);
	expect((await as(admin, 'PATCH', `/users/${anaId}`, { role: 'member' })).status).toBe(200);
	expect((await as(admin, 'GET', '/invites')).status).toBe(403);
	await api.close();
});

test('an account made when the top role was called owner is an admin', async () => {
	const data = mkdtempSync(join(tmpdir(), 'qa-gard-data-'));
	const first = await app(undefined, undefined, 'on', data);
	const me = cookieOf(await first.request('/api/auth/setup', post(ana)));
	await first.close();
	const db = new DatabaseSync(join(data, 'qa-gard.db'));
	db.prepare("update users set role = 'owner'").run();
	db.close();
	const second = await app(undefined, undefined, 'on', data);
	expect((await json(await second.request('/api/session', { headers: me }))).user).toMatchObject({ role: 'admin' });
	await second.close();
});

test('with sign-in off, everyone is the person at this machine', async () => {
	const api = await app();
	expect(await json(await api.request('/api/session'))).toEqual({
		required: false,
		setupRequired: false,
		user: { id: 'local', email: 'local', role: 'admin', permissions: expect.arrayContaining(['git.manage']) },
	});
	expect((await api.request('/api/projects')).status).toBe(200);
	// what another site starts is still refused
	const foreign = await api.request(
		'/api/projects',
		send('POST', { 'sec-fetch-site': 'cross-site', origin: 'https://evil.test' }, { path: repository() }),
	);
	expect(foreign.status).toBe(403);
	await api.close();
});

/** A repository whose config has qa-gard start the app, with a tiny server or with a command that fails. */
async function startable(command?: string) {
	const dir = repository();
	const port = await new Promise<number>((resolve) => {
		const server = createServer().listen(0, () => {
			const { port } = server.address() as AddressInfo;
			server.close(() => resolve(port));
		});
	});
	writeFileSync(
		join(dir, 'app.mjs'),
		`import { createServer } from 'node:http';\ncreateServer((request, response) => response.end()).listen(${port});`,
	);
	const url = `http://127.0.0.1:${port}`;
	writeFileSync(
		join(dir, '.qa-gard', 'config.yml'),
		`baseUrl: ${url}\nstart:\n  command: ${command ?? 'node app.mjs'}\n`,
	);
	const up = () =>
		fetch(url).then(
			() => true,
			() => false,
		);
	return { dir, up };
}

/** Runs the flow of a repository to its end, and gives the job's last status and log codes. */
async function ran(api: Awaited<ReturnType<typeof app>>, dir: string) {
	const project = await json(await api.request('/api/projects', post({ path: dir })));
	const job: Job = await json(await api.request(`/api/projects/${project.id}/flows/login/runs`, post()));
	// the stream ends when the job is over, its app included
	const stream = await (await api.request(`/api/jobs/${job.id}/events`)).text();
	const events: JobEvent[] = stream
		.split('\n')
		.filter((line) => line.startsWith('data: {"type"'))
		.map((line) => JSON.parse(line.slice(6)));
	return {
		last: events.findLast((event) => event.type === 'status'),
		logs: events.flatMap((event) =>
			event.type === 'log' && typeof event.message !== 'string' ? [event.message.code] : [],
		),
	};
}

test('a run starts the app its config names, and ends it afterwards', async () => {
	const { dir, up } = await startable();
	let seen = false;
	const api = await app({
		name: 'looking',
		open: async () => {},
		act: async () => {
			seen = await up();
			return { ok: true };
		},
		check: async () => ({ passed: true, evidence: 'seen' }),
		close: async () => {},
	});
	const { last, logs } = await ran(api, dir);
	expect(last).toMatchObject({ status: 'passed' });
	expect(logs).toEqual(['app_starting', 'app_ready']);
	expect(seen).toBe(true);
	expect(await up()).toBe(false);
	await api.close();
});

test('an app that does not come up ends the run with what its command wrote', async () => {
	const { dir } = await startable('node missing.mjs');
	const api = await app(heldExecutor().executor);
	const { last } = await ran(api, dir);
	expect(last).toMatchObject({
		status: 'error',
		reason: { code: 'app_exited', params: { output: expect.stringContaining('missing.mjs') } },
	});
	await api.close();
});

test('a demo run opens no browser, so it starts no app', async () => {
	const { dir } = await startable('node missing.mjs');
	const api = await app();
	const { last, logs } = await ran(api, dir);
	expect(last).toMatchObject({ status: 'failed' });
	expect(logs).toEqual([]);
	await api.close();
});

test('a name the server does not know is refused, so that a domain pointed at this machine reaches nothing', async () => {
	const api = await app();
	// what a browser sends for a page whose domain was pointed here: the same origin, under its own name
	const rebound = await api.request('http://evil.example/api/projects', post({ path: repository() }));
	expect(rebound.status).toBe(403);
	expect(await json(rebound)).toMatchObject({ code: 'host_not_allowed', params: { name: 'evil.example' } });
	expect((await api.request('http://evil.example/api/session')).status).toBe(403);
	for (const host of ['localhost', '127.0.0.1:4310', '[::1]', 'qa.localhost', hostname()]) {
		expect((await api.request(`http://${host}/api/projects`)).status).toBe(200);
	}
	expect(knownHost('qa.example.com', { QA_GARD_HOST: '0.0.0.0' })).toBe(false);
	// a proxy between containers sends a name of its own
	const behind = { QA_GARD_HOST: '0.0.0.0', QA_GARD_ALLOWED_HOSTS: 'qa-gard, host.docker.internal' };
	expect(['qa-gard', 'host.docker.internal', 'other'].map((name) => knownHost(name, behind))).toEqual([
		true,
		true,
		false,
	]);
	expect(knownHost('qa.example.com', { QA_GARD_HOST: '0.0.0.0', QA_GARD_ORIGIN: 'https://qa.example.com' })).toBe(true);
	await api.close();
});

test('one set of runs at a time works on an app, and stopping its run ends it', async () => {
	const { executor } = heldExecutor();
	const api = await app(executor);
	const dir = repository();
	writeFileSync(
		join(dir, '.qa-gard', 'flows', 'login.breaks.yml'),
		[
			'flow: login',
			'variants:',
			...['twice', 'empty'].flatMap((id) => [
				`  - id: ${id}`,
				`    title: ${id}`,
				'    strategy: input-empty',
				'    step: submit',
				'    steps: [{ id: submit, do: Submit }]',
				'    checks: [{ id: held, expect: Nothing happens }]',
			]),
		].join('\n'),
	);
	const project = await json(await api.request('/api/projects', post({ path: dir })));
	const runBreaks = () => api.request(`/api/projects/${project.id}/flows/login/breaks/runs`, post());

	const first = await json(await runBreaks());
	expect(first).toMatchObject({ started: 2, set: expect.any(String) });
	const again = await runBreaks();
	expect(again.status).toBe(409);
	expect(await json(again)).toMatchObject({ code: 'suite_running' });
	expect((await api.request(`/api/projects/${project.id}/suites`, post({}))).status).toBe(409);

	await api.request(`/api/jobs/${first.first.id}/stop`, post());
	const set = async () => json(await api.request(`/api/projects/${project.id}/suites/${first.set}`));
	await expect.poll(async () => (await set()).finished).toBe(true);
	// the second attempt was not reached
	expect(Object.keys((await set()).jobs)).toEqual(['twice']);
	const suite = await api.request(`/api/projects/${project.id}/suites`, post({}));
	expect(suite.status).toBe(201);
	await api.request(`/api/jobs/${(await json(suite)).jobs.login}/stop`, post());
	await api.close();
});

test('what drafting and jobs cost is added up by project and by day', async () => {
	const used = { model: 'claude-sonnet-5-6', inputTokens: 1_000_000, outputTokens: 0 };
	const api = await app(undefined, {
		draft: async (options) => {
			options.onUsage?.(used);
			options.onUsage?.(used);
			return { id: 'x', title: 'x', goal: 'x', needs: [], never: [], steps: [], checks: [] };
		},
	});
	const project = await json(await api.request('/api/projects', post({ path: repository() })));
	const spend = async () => json(await api.request(`/api/projects/${project.id}/spend`));
	expect(await spend()).toEqual({ total: 0, today: 0, days: [] });
	expect((await api.request(`/api/projects/${project.id}/draft`, post({ goal: 'Log in' }))).status).toBe(201);
	expect(await spend()).toEqual({ total: 4, today: 4, days: [{ day: expect.any(String), cost: 4 }] });
	await api.close();
});

test('what cannot be used is refused with the reason: a relative path, a broken flow, attempts on production', async () => {
	const api = await app(undefined, {});
	const relative = await api.request('/api/projects', post({ path: '.' }));
	expect(relative.status).toBe(400);
	expect(await json(relative)).toMatchObject({ code: 'path_not_absolute' });

	const dir = repository();
	writeFileSync(join(dir, '.qa-gard', 'flows', 'broken.yml'), 'id: broken\n');
	const project = await json(await api.request('/api/projects', post({ path: dir })));
	const run = await json(await api.request(`/api/projects/${project.id}/flows/broken/runs`, post()));
	expect(run).toMatchObject({ status: 400, code: 'flow_file_invalid', params: { file: 'broken.yml' } });
	expect(run.detail).toContain('title:');
	expect(run.detail).not.toContain('[');

	writeFileSync(join(dir, '.qa-gard', 'config.yml'), 'baseUrl: https://shop.example.com\n');
	const attempts = await api.request(`/api/projects/${project.id}/flows/login/breaks`, post());
	expect(await json(attempts)).toMatchObject({ status: 400, code: 'not_test_environment' });
	await api.close();
});

// --- sets of runs: pause, resume, stop, and the spending limit ---

/** `repository()` with a second flow, `cart`, of one step: a set runs it first. */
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

async function setUp(api: Awaited<ReturnType<typeof app>>, dir = twoFlows()) {
	const project = await json(await api.request('/api/projects', post({ path: dir })));
	const url = `/api/projects/${project.id}`;
	const start = async (): Promise<SuiteRun> => json(await api.request(`${url}/suites`, post({})));
	const set = async (id: string): Promise<SuiteRun> => json(await api.request(`${url}/suites/${id}`));
	const ended = async (id: string) => {
		await expect.poll(async () => (await set(id)).finished).toBe(true);
		return set(id);
	};
	const tell = (id: string, verb: 'pause' | 'resume' | 'stop') => api.request(`${url}/suites/${id}/${verb}`, post());
	const job = async (id: string) => json(await api.request(`/api/jobs/${id}`));
	const limit = (value: number | null) => api.request(url, send('PATCH', {}, { limit: value }));
	return { project, url, start, set, ended, tell, job, limit };
}

test('a paused set starts no next run until it is resumed, and a stop frees the app', async () => {
	const { executor, release } = heldExecutor();
	const api = await app(executor);
	const { url, start, set, tell, job } = await setUp(api);
	const started = await start();
	const cart = started.jobs.cart as string;
	expect(started).toMatchObject({ kind: 'flows', paused: false, finished: false, ended: null, limit: null });

	expect((await tell(started.id, 'pause')).status).toBe(204);
	expect(await set(started.id)).toMatchObject({ paused: true, finished: false });
	release();
	await expect.poll(async () => (await job(cart)).job.status).toBe('paused');
	// its run may be let go on by itself: the set stays paused, and starts nothing after it
	await api.request(`/api/jobs/${cart}/resume`, post());
	await expect.poll(async () => (await job(cart)).job.status).toBe('passed');
	await new Promise((resolve) => setTimeout(resolve, 20));
	expect(Object.keys((await set(started.id)).jobs)).toEqual(['cart']);

	expect((await tell(started.id, 'resume')).status).toBe(204);
	await expect.poll(async () => Object.keys((await set(started.id)).jobs)).toEqual(['cart', 'login']);
	// the project answers with its latest set, so that a page opened later finds it
	expect((await json(await api.request(url))).suite).toMatchObject({ id: started.id, paused: false });
	expect((await api.request(`${url}/suites`, post({}))).status).toBe(409);

	expect((await tell(started.id, 'stop')).status).toBe(204);
	// by the time the answer is there, the run has ended and the set with it
	expect(await set(started.id)).toMatchObject({ finished: true, ended: 'stopped', paused: false });
	expect((await job((await set(started.id)).jobs.login as string)).job.status).toBe('stopped');
	for (const verb of ['pause', 'resume', 'stop'] as const) {
		const refused = await tell(started.id, verb);
		expect(await json(refused)).toMatchObject({ status: 409, code: 'suite_not_running' });
	}
	expect((await tell('0b0e7a52-6c1f-4e0a-9d39-0d2f3b6f8a11', 'stop')).status).toBe(404);

	// stopped while paused between two runs
	const again = await start();
	await tell(again.id, 'pause');
	release();
	await api.request(`/api/jobs/${again.jobs.cart}/resume`, post());
	await expect.poll(async () => (await job(again.jobs.cart as string)).job.status).toBe('passed');
	await tell(again.id, 'stop');
	expect(await set(again.id)).toMatchObject({ finished: true, ended: 'stopped' });
	expect(Object.keys((await set(again.id)).jobs)).toEqual(['cart']);
	await api.close();
});

test('a stop of a set answers once the app of its run has ended', async () => {
	const { dir, up } = await startable();
	const api = await app(heldExecutor().executor);
	const { start, tell, job } = await setUp(api, dir);
	const started = await start();
	await expect
		.poll(async () => (await job(started.jobs.login as string)).events.some((e: JobEvent) => e.type === 'step'))
		.toBe(true);
	expect(await up()).toBe(true);
	await tell(started.id, 'stop');
	expect(await up()).toBe(false);
	await api.close();
});

test('a set that the server ended during is shown as interrupted, and nothing goes on', async () => {
	const data = mkdtempSync(join(tmpdir(), 'qa-gard-data-'));
	const { executor, release } = heldExecutor();
	const first = await app(executor, undefined, 'off', data);
	const { url, start, tell, job } = await setUp(first);
	// paused between two runs: unfinished, with no job that a second server would take over
	const started = await start();
	await tell(started.id, 'pause');
	release();
	await first.request(`/api/jobs/${started.jobs.cart}/resume`, post());
	await expect.poll(async () => (await job(started.jobs.cart as string)).job.status).toBe('passed');

	const second = await app(executor, undefined, 'off', data);
	expect((await json(await second.request(url))).suite).toMatchObject({
		id: started.id,
		finished: true,
		paused: false,
		ended: 'interrupted',
	});
	await second.close();
	await first.close();

	// one that is running when the server ends is stored as interrupted before the database closes
	const third = await app(executor, undefined, 'off', data);
	const running = await json(await third.request(`${url}/suites`, post({})));
	await third.close();
	const fourth = await app(executor, undefined, 'off', data);
	expect(await json(await fourth.request(`${url}/suites/${running.id}`))).toMatchObject({
		finished: true,
		ended: 'interrupted',
		jobs: { cart: expect.any(String) },
	});
	await fourth.close();
});

test('a database from before the spending limit opens, and takes a limit', async () => {
	const data = mkdtempSync(join(tmpdir(), 'qa-gard-data-'));
	const old = new DatabaseSync(join(data, 'qa-gard.db'));
	old.exec(
		'create table projects (id text primary key, name text not null, path text not null unique, created_at text not null)',
	);
	const id = '0b0e7a52-6c1f-4e0a-9d39-0d2f3b6f8a11';
	old.prepare('insert into projects values (?, ?, ?, ?)').run(id, 'old', twoFlows(), new Date().toISOString());
	old.close();

	const api = await app(undefined, undefined, 'off', data);
	const url = `/api/projects/${id}`;
	expect(await json(await api.request(url))).toMatchObject({ project: { name: 'old', limit: null }, suite: null });
	expect(await json(await api.request(url, send('PATCH', {}, { limit: 2.5 })))).toMatchObject({ limit: 2.5 });
	// nothing said, nothing changed
	expect(await json(await api.request(url, send('PATCH', {}, {})))).toMatchObject({ limit: 2.5 });
	for (const limit of [0, -1, '3']) {
		expect((await api.request(url, send('PATCH', {}, { limit }))).status, String(limit)).toBe(400);
	}
	expect(await json(await api.request(url, send('PATCH', {}, { limit: null })))).toMatchObject({ limit: null });
	await api.close();
});

test('deleting a project stops what is going on for it first', async () => {
	const { executor, release } = heldExecutor();
	const api = await app(executor);
	const dir = twoFlows();
	const { url, start } = await setUp(api, dir);
	await start();
	expect((await api.request(url, { method: 'DELETE' })).status).toBe(204);
	release();
	expect((await api.request(url)).status).toBe(404);
	// the app's address is free again
	const next = await setUp(api, dir);
	expect((await next.start()).jobs.cart).toEqual(expect.any(String));
	await api.close();
});

/** An executor whose every step costs a dollar, at the price of the model named. */
const costly =
	(acted: string[] = [], model = 'claude-sonnet-5-6') =>
	({ emit }: ExecutorRequest): Executor => ({
		name: 'costly',
		open: async () => {},
		act: async (step) => {
			acted.push(step.id);
			emit({ type: 'usage', model, inputTokens: 500_000, outputTokens: 0 });
			return { ok: true };
		},
		check: async () => ({ passed: true, evidence: 'seen' }),
		close: async () => {},
	});

test('a set stops the run that reaches its spending limit, and starts no next one', async () => {
	const acted: string[] = [];
	const api = await app(costly(acted));
	const { url, start, ended, job, limit } = await setUp(api);

	// no limit: everything runs, and what it cost is added up
	expect(await ended((await start()).id)).toMatchObject({ limit: null, spent: 3, ended: 'done' });

	// reached within the second run, after its first step
	await limit(1.5);
	acted.length = 0;
	const set = await ended((await start()).id);
	expect(set).toMatchObject({
		limit: 1.5,
		spent: 2,
		ended: 'limit',
		reason: { code: 'limit_reached', params: { limit: '1.50', spent: '2.00' } },
	});
	expect(acted).toEqual(['add', 'open']);
	expect((await job(set.jobs.cart as string)).job.status).toBe('passed');
	const cut = await job(set.jobs.login as string);
	expect(cut.job.status).toBe('stopped');
	expect(cut.events.at(-1)).toMatchObject({ type: 'status', status: 'stopped', reason: { code: 'limit_reached' } });

	// exactly the limit is reached too, and the next flow is not started
	await limit(1);
	const exact = await ended((await start()).id);
	expect(exact).toMatchObject({ spent: 1, ended: 'limit' });
	expect(Object.keys(exact.jobs)).toEqual(['cart']);
	// a single run keeps the same limit
	const single = await json(await api.request(`${url}/flows/login/runs`, post()));
	await expect.poll(async () => (await job(single.id)).job.status).toBe('stopped');
	await api.close();
});

test('the spending limit holds for a set of break attempts too', async () => {
	const api = await app(costly());
	const dir = twoFlows();
	writeFileSync(
		join(dir, '.qa-gard', 'flows', 'login.breaks.yml'),
		[
			'flow: login',
			'variants:',
			...['twice', 'empty'].flatMap((id) => [
				`  - id: ${id}`,
				`    title: ${id}`,
				'    strategy: input-empty',
				'    step: submit',
				'    steps: [{ id: submit, do: Submit }]',
				'    checks: [{ id: held, expect: Nothing happens }]',
			]),
		].join('\n'),
	);
	const { url, ended, limit } = await setUp(api, dir);
	await limit(1);
	const started = await json(await api.request(`${url}/flows/login/breaks/runs`, post()));
	const set = await ended(started.set);
	expect(set).toMatchObject({ kind: 'breaks', flow: 'login', ended: 'limit', spent: 1 });
	expect(Object.keys(set.jobs)).toEqual(['twice']);
	await api.close();
});

test('a limit is refused for a model without a price, and a set that meets one stops', async () => {
	const api = await app(costly([], 'some-new-model'));
	const dir = twoFlows();
	const { url, start, ended, limit } = await setUp(api, dir);
	await limit(100);
	// the config names a priced model, and the call turns out to be of another
	const set = await ended((await start()).id);
	expect(set).toMatchObject({
		spent: null,
		ended: 'limit',
		reason: { code: 'limit_price_unknown', params: { model: 'some-new-model' } },
	});
	expect(Object.keys(set.jobs)).toEqual(['cart']);

	writeFileSync(
		join(dir, '.qa-gard', 'config.yml'),
		'baseUrl: http://localhost:4000\nmodels:\n  checks: some-new-model\n',
	);
	const refused = await api.request(`${url}/suites`, post({}));
	expect(await json(refused)).toMatchObject({
		status: 400,
		code: 'limit_price_unknown',
		params: { model: 'some-new-model' },
	});
	// without a limit nothing changes, and what was spent is unknown
	await limit(null);
	expect(await ended((await start()).id)).toMatchObject({ spent: null, ended: 'done' });
	await api.close();
});

test('a member does not change the spending limit', async () => {
	const api = await app(undefined, undefined, 'on');
	const admin = cookieOf(await api.request('/api/auth/setup', post(ana)));
	const project = await json(await api.request('/api/projects', send('POST', admin, { path: repository() })));
	const invite = await json(await api.request('/api/invites', send('POST', admin, { email: 'bo@example.com' })));
	const bo = cookieOf(await api.request(`/api/auth/invite/${invite.token}`, post({ password: 'a long enough one' })));
	const change = (who: Record<string, string>) =>
		api.request(`/api/projects/${project.id}`, send('PATCH', who, { limit: 5 }));
	expect((await change(bo)).status).toBe(403);
	expect((await change(admin)).status).toBe(200);
	// a member still starts and stops sets
	const set = await json(await api.request(`/api/projects/${project.id}/suites`, send('POST', bo, {})));
	expect(set.limit).toBe(5);
	await api.close();
});

test('a set runs every flow on each screen named, and leaves a flow out where it is not for that screen', async () => {
	const opened: string[] = [];
	const executor = (): Executor => ({
		name: 'seen',
		open: async (context) => void opened.push(context.device ?? 'desktop'),
		act: async () => ({ ok: true }),
		check: async () => ({ passed: true, evidence: 'seen' }),
		close: async () => {},
	});
	const api = await app(executor);
	const dir = twoFlows();
	const cart = join(dir, '.qa-gard', 'flows', 'cart.yml');
	writeFileSync(cart, `${readFileSync(cart, 'utf8')}\ndevices: [desktop]\n`);
	const { url, ended, job } = await setUp(api, dir);

	const started: SuiteRun = await json(await api.request(`${url}/suites`, post({ devices: ['desktop', 'phone'] })));
	// all of them on the first screen, then on the next
	expect(started.flows).toEqual(['cart', 'login', 'login@phone']);
	const done = await ended(started.id);
	expect(done.ended).toBe('done');
	expect(opened).toEqual(['desktop', 'desktop', 'phone']);
	expect((await job(done.jobs['login@phone'] as string)).job).toMatchObject({
		device: 'phone',
		flowId: 'login',
		status: 'passed',
	});
	expect((await job(done.jobs.login as string)).job.device).toBe('desktop');

	// one run says its screen in the address, since it has no body
	const single: Job = await json(await api.request(`${url}/flows/login/runs?device=phone`, post()));
	expect(single.device).toBe('phone');
	await expect.poll(async () => (await job(single.id)).job.status).toBe('passed');
	expect(opened.at(-1)).toBe('phone');
	expect((await api.request(`${url}/flows/login/runs?device=watch`, post())).status).toBeGreaterThanOrEqual(400);
	await api.close();
});

test('the test data is reset before a run starts the app, and a reset that fails runs nothing', async () => {
	const { dir, up } = await startable();
	const config = join(dir, '.qa-gard', 'config.yml');
	const started = readFileSync(config, 'utf8');
	writeFileSync(
		join(dir, 'reset.mjs'),
		`import { writeFileSync } from 'node:fs';
writeFileSync('reset.txt', process.env.QA_GARD_DATA ?? process.env.ANTHROPIC_API_KEY ?? 'clean');
if (process.argv[2] === 'fail') { console.error('no such table'); process.exit(3); }`,
	);
	writeFileSync(config, `${started}reset:\n  command: node reset.mjs\n`);
	let acted = 0;
	const executor: Executor = {
		name: 'looking',
		open: async () => {},
		act: async () => {
			acted++;
			return { ok: true };
		},
		check: async () => ({ passed: true, evidence: 'seen' }),
		close: async () => {},
	};
	const api = await app(executor);
	const first = await ran(api, dir);
	expect(first.last).toMatchObject({ status: 'passed' });
	// before the app, which a command that replaces a database file needs
	expect(first.logs).toEqual(['reset_running', 'app_starting', 'app_ready']);
	// it is a command of the tested repository: it does not see qa-gard's own variables
	expect(readFileSync(join(dir, 'reset.txt'), 'utf8')).toBe('clean');

	writeFileSync(config, `${started}reset:\n  command: node reset.mjs\n  afterStart: true\n`);
	const project = (await json(await api.request('/api/projects'))).find(
		(found: { path: string }) => found.path === dir,
	);
	const url = `/api/projects/${project.id}/flows/login/runs`;
	const follow = async (job: Job) => {
		const stream = await (await api.request(`/api/jobs/${job.id}/events`)).text();
		return stream
			.split('\n')
			.filter((line) => line.startsWith('data: {"type"'))
			.map((line) => JSON.parse(line.slice(6)) as JobEvent);
	};
	const codes = (events: JobEvent[]) =>
		events.flatMap((event) => (event.type === 'log' && typeof event.message !== 'string' ? [event.message.code] : []));
	expect(codes(await follow(await json(await api.request(url, post()))))).toEqual([
		'app_starting',
		'app_ready',
		'reset_running',
	]);

	const before = acted;
	writeFileSync(config, `${started}reset:\n  command: node reset.mjs fail\n`);
	const failed = await follow(await json(await api.request(url, post())));
	expect(failed.findLast((event) => event.type === 'status')).toMatchObject({
		status: 'error',
		reason: { code: 'reset_failed', params: { code: 3 } },
	});
	expect(acted).toBe(before);
	expect(await up()).toBe(false);

	// a command that wipes data is never run against what may be the real app
	writeFileSync(config, 'baseUrl: https://shop.example.com\nreset:\n  command: node reset.mjs\n');
	expect(await json(await api.request(url, post()))).toMatchObject({ status: 400, code: 'reset_not_test_environment' });
	await api.close();
});

test('a flow run several times over is unstable when its runs disagree, and one change of verdict is not', async () => {
	// the check passes or fails as the test says, run by run
	const verdicts: boolean[] = [];
	const executor = (): Executor => ({
		name: 'scripted',
		open: async () => {},
		act: async () => ({ ok: true }),
		check: async () => ({ passed: verdicts.shift() ?? true, evidence: 'seen' }),
		close: async () => {},
	});
	const api = await app(executor);
	const { url, ended, job } = await setUp(api);
	const history = async () => (await json(await api.request(`${url}/history`))) as Record<string, FlowHistory>;
	const once = async (flow: string, passed: boolean) => {
		verdicts.push(passed);
		const started: Job = await json(await api.request(`${url}/flows/${flow}/runs`, post()));
		await expect.poll(async () => (await job(started.id)).job.status).toBe(passed ? 'passed' : 'failed');
	};

	// failed, then passed since: a bug that went away, not a flow that cannot make up its mind
	await once('cart', false);
	await once('cart', true);
	await once('cart', true);
	expect((await history()).cart).toMatchObject({ unstable: false });
	expect((await history()).cart?.runs.map((run) => run.status)).toEqual(['passed', 'passed', 'failed']);
	// and back again: now it is the flow
	await once('cart', false);
	expect((await history()).cart?.unstable).toBe(true);

	// in one repeat set nothing changed between the runs, so one that disagrees is enough
	verdicts.push(true, false, true);
	const set: SuiteRun = await json(await api.request(`${url}/flows/login/repeats`, post({ times: 3 })));
	expect(set).toMatchObject({ kind: 'repeat', flow: 'login', flows: ['1', '2', '3'] });
	expect((await api.request(`${url}/suites`, post({}))).status).toBe(409);
	const done = await ended(set.id);
	expect(done.ended).toBe('done');
	expect(Object.keys(done.jobs)).toEqual(['1', '2', '3']);
	const after = await history();
	expect(after.login?.unstable).toBe(true);
	expect(after.login?.runs).toHaveLength(3);
	expect(after.login?.runs.every((run) => run.current && run.device === 'desktop')).toBe(true);
	// the project's page has the same
	expect((await json(await api.request(url))).history.login.unstable).toBe(true);

	// a flow that was changed starts over: what it did before says nothing about it as it is
	const details = await json(await api.request(url));
	const login = details.files.flows.find((flow: { id: string }) => flow.id === 'login');
	await api.request(`${url}/flows`, post({ flow: { ...login, title: 'Log in again' } }));
	const changed = await history();
	expect(changed.login?.unstable).toBe(false);
	expect(changed.login?.runs.every((run) => !run.current)).toBe(true);

	expect((await api.request(`${url}/flows/login/repeats`, post({ times: 1 }))).status).toBe(400);
	expect((await api.request(`${url}/flows/missing/repeats`, post({ times: 2 }))).status).toBe(404);
	await api.close();
});

test('a hunt of the whole app saves what it finds as drafts, as a visitor or as a role with an account', async () => {
	const asked: { role: string | undefined; flows: string[] }[] = [];
	const finding = {
		id: 'boom-page',
		title: 'The page /boom answers',
		goal: 'Open the page that /boom names',
		needs: [],
		steps: [{ id: 'open', do: 'Open /boom' }],
		checks: [{ id: 'no-error', expect: 'The page shows the list, not an error' }],
		never: [],
		why: 'Opening /boom gave a 500.',
	};
	const api = await app(undefined, {
		huntApp: async (options) => {
			asked.push({ role: options.login?.role, flows: options.flows.map((flow) => flow.id) });
			// one finding of its own, and one whose id a flow has
			return { findings: [finding, { ...finding, id: 'login' }], summary: 'Opened addresses by hand.' };
		},
	});
	const dir = repository();
	writeFileSync(join(dir, '.qa-gard', 'config.yml'), 'baseUrl: http://localhost:4000\nlogin:\n  roles: [staff]\n');
	const project = await json(await api.request('/api/projects', post({ path: dir })));
	const url = `/api/projects/${project.id}`;

	const job = await json(await api.request(`${url}/hunt`, post({ turns: 10 })));
	expect(job).toMatchObject({ kind: 'hunt' });
	// it has no flow
	expect(job.flowId).toBeNull();
	const done = await ended_(api, job.id);
	expect(done.job.status).toBe('passed');
	expect(done.events.flatMap((event: JobEvent) => (event.type === 'log' ? [event.message] : []))).toEqual([
		{ code: 'hunt_drafts', params: { count: 2 } },
		{ code: 'model_said', params: { text: 'Opened addresses by hand.' } },
	]);
	// it was told the flows there are, and looked as a visitor
	expect(asked).toEqual([{ role: undefined, flows: ['login'] }]);
	const { files } = await json(await api.request(url));
	// drafts: nothing joins the suite until a person accepts it, and no flow was overwritten
	expect(files.flows.map((flow: { id: string }) => flow.id)).toEqual(['login']);
	expect(files.drafts.map((draft: { id: string; why: string }) => [draft.id, draft.why])).toEqual([
		['boom-page', 'Opening /boom gave a 500.'],
		['login-2', 'Opening /boom gave a 500.'],
	]);

	// as a role: with its account, as a run
	const asStaff = () => api.request(`${url}/hunt`, post({ turns: 10, role: 'staff' }));
	expect(await json(await asStaff())).toMatchObject({ status: 400, code: 'account_missing' });
	await api.request(`${url}/accounts/staff`, {
		method: 'PUT',
		headers: { 'content-type': 'application/json' },
		body: JSON.stringify({ username: 'sam', password: 'only-for-this-test-4H' }),
	});
	await ended_(api, (await json(await asStaff())).id);
	expect(asked[1]).toEqual({ role: 'staff', flows: ['login', 'boom-page', 'login-2'] });

	// it tries to break the app: never against what may be the real one
	writeFileSync(join(dir, '.qa-gard', 'config.yml'), 'baseUrl: https://shop.example.com\n');
	expect(await json(await api.request(`${url}/hunt`, post({})))).toMatchObject({
		status: 400,
		code: 'not_test_environment',
	});
	await api.close();
});

test('every answer forbids frames and referrers, and a body larger than any route takes is refused', async () => {
	const api = await app();
	for (const path of ['/api/session', '/api/nothing-here', '/api/projects']) {
		const response = await api.request(path);
		expect(response.headers.get('content-security-policy')).toBe("frame-ancestors 'none'");
		expect(response.headers.get('x-frame-options')).toBe('DENY');
		expect(response.headers.get('referrer-policy')).toBe('no-referrer');
		expect(response.headers.get('x-content-type-options')).toBe('nosniff');
	}
	// a refusal before any route has them too
	const stranger = await api.request('http://evil.example/api/session');
	expect(stranger.status).toBe(403);
	expect(stranger.headers.get('x-frame-options')).toBe('DENY');

	const large = await api.request('/api/projects', post({ path: 'x'.repeat(600 * 1024) }));
	expect(large.status).toBe(413);
	await api.close();
});

test('with sign-in off there are no sign-in routes, so no page can make the first account', async () => {
	const api = await app();
	const setup = await api.request('/api/auth/setup', post({ email: 'first@example.com', password: 'long enough 123' }));
	expect(await json(setup)).toMatchObject({ status: 404, code: 'sign_in_off' });
	expect(setup.headers.get('x-frame-options')).toBe('DENY');
	expect((await api.request('/api/auth/status')).status).toBe(404);
	await api.close();
});

test('settings are changed all together or not at all', async () => {
	const api = await app();
	const project = await json(await api.request('/api/projects', post({ path: repository() })));
	const patch = (body: unknown) =>
		api.request(`/api/projects/${project.id}`, {
			method: 'PATCH',
			headers: { 'content-type': 'application/json' },
			body: JSON.stringify(body),
		});
	const schedule = { at: '06:30', days: [1], devices: ['desktop'] };
	// the schedule is refused without a limit: the description of the same request is not kept
	const refused = await patch({ description: 'New words', limit: null, schedule });
	expect(await json(refused)).toMatchObject({ status: 400, code: 'schedule_needs_limit' });
	expect((await json(await api.request(`/api/projects/${project.id}`))).project.description).toBeUndefined();
	await api.close();
});

test('the audit log says who signed in, who failed to, and who changed what', async () => {
	const { api, admin, join, as } = await withPeople();
	const member = await join('mem@example.com', 'member');
	await api.request('/api/auth/login', post({ email: 'mem@example.com', password: 'not the password' }));
	expect((await as(admin, 'POST', '/roles', { name: 'reader', permissions: [] })).status).toBe(201);

	// not for everyone: the log names people and what they did
	expect((await as(member.cookie, 'GET', '/audit')).status).toBe(403);
	const { entries } = await json(await as(admin, 'GET', '/audit'));
	const actions = entries.map((entry: { action: string }) => entry.action);
	expect(actions).toContain('auth.setup');
	expect(actions).toContain('auth.login_failed');
	expect(entries[0]).toMatchObject({ action: 'POST /roles', actor: ana.email, details: { status: 201 } });
	// what was sent is never part of it
	expect(JSON.stringify(entries)).not.toContain('not the password');
	await api.close();
});

test('a set of runs waits for a run of its own on the same app', async () => {
	const { executor, release } = heldExecutor();
	const api = await app(executor);
	const project = await json(await api.request('/api/projects', post({ path: repository() })));
	const alone = await json(await api.request(`/api/projects/${project.id}/flows/login/runs`, post()));
	// the set would reset the data under the run
	const set = await api.request(`/api/projects/${project.id}/suites`, post({}));
	expect(await json(set)).toMatchObject({ status: 409, code: 'job_running' });
	await api.request(`/api/jobs/${alone.id}/stop`, post());
	release();
	await ended_(api, alone.id);
	// once the run has ended, the app is free again
	const after = await api.request(`/api/projects/${project.id}/suites`, post({}));
	expect(after.status).toBe(201);
	await api.request(`/api/projects/${project.id}/suites/${(await json(after)).id}/stop`, post());
	await api.close();
});

test('a run of its own waits for a set on the same app, and attempts on a flow that is not there are not found', async () => {
	const { executor, release } = heldExecutor();
	const api = await app(executor);
	const project = await json(await api.request('/api/projects', post({ path: repository() })));
	const missing = await api.request(`/api/projects/${project.id}/flows/nothing/breaks/runs`, post());
	expect(await json(missing)).toMatchObject({ status: 404, code: 'flow_not_found' });

	const set = await json(await api.request(`/api/projects/${project.id}/suites`, post({})));
	const alone = await api.request(`/api/projects/${project.id}/flows/login/runs`, post());
	expect(await json(alone)).toMatchObject({ status: 409, code: 'suite_running' });
	await api.request(`/api/projects/${project.id}/suites/${set.id}/stop`, post());
	release();
	await api.close();
});

test('an app model that cannot be read is not written over by a scan', async () => {
	let scanned = false;
	const api = await app(undefined, {
		scan: async () => {
			scanned = true;
			return { facts: [], questions: [] } as never;
		},
	});
	const dir = repository();
	mkdirSync(join(dir, '.qa-gard', 'knowledge'));
	writeFileSync(join(dir, '.qa-gard', 'knowledge', 'app.yml'), 'facts: not a list');
	const project = await json(await api.request('/api/projects', post({ path: dir })));
	const refused = await api.request(`/api/projects/${project.id}/scan`, post());
	expect(await json(refused)).toMatchObject({ status: 409, code: 'app_model_invalid' });
	expect(scanned).toBe(false);
	expect(readFileSync(join(dir, '.qa-gard', 'knowledge', 'app.yml'), 'utf8')).toBe('facts: not a list');
	await api.close();
});

test('a job older than the days to keep is forgotten, and what it cost stays counted', async () => {
	const api = await app(undefined, undefined, 'off', ':memory:', { QA_GARD_KEEP_DAYS: 30 });
	const project = await json(await api.request('/api/projects', post({ path: repository() })));
	const set = await json(await api.request(`/api/projects/${project.id}/suites`, post({})));
	const jobs = api.get(JobService);
	const first = Object.values((await json(await api.request(`/api/projects/${project.id}/suites/${set.id}`))).jobs)[0];
	await ended_(api, first as string);
	for (let attempt = 0; attempt < 2000; attempt++) {
		if ((await json(await api.request(`/api/projects/${project.id}/suites/${set.id}`))).finished) break;
		await new Promise((resolve) => setTimeout(resolve, 5));
	}
	const spentBefore = (await json(await api.request(`/api/projects/${project.id}/spend`))).total;

	// too young to go
	expect(await jobs.prune(new Date(Date.now() + 29 * 24 * 60 * 60 * 1000))).toBe(0);
	expect(await jobs.prune(new Date(Date.now() + 31 * 24 * 60 * 60 * 1000))).toBeGreaterThan(0);
	expect((await api.request(`/api/jobs/${first}`)).status).toBe(404);
	const after = await json(await api.request(`/api/projects/${project.id}`));
	expect(after.jobs).toEqual([]);
	expect(after.suite).toBeNull();
	expect((await json(await api.request(`/api/projects/${project.id}/spend`))).total).toBe(spentBefore);
	await api.close();
});

test('an account sees where it is signed in and ends a session; who manages people signs someone out', async () => {
	const { api, admin, join, as } = await withPeople();
	const bo = await join('bo@example.com');
	// a second sign-in of the same account, as another browser would be
	const second = cookieOf(
		await api.request('/api/auth/login', post({ email: 'bo@example.com', password: 'a long enough one' })),
	);
	const mine = await json(await as(bo.cookie, 'GET', '/sessions'));
	expect(mine).toHaveLength(2);
	expect(mine.filter((session: { current: boolean }) => session.current)).toHaveLength(1);
	// nothing of it lets anyone in: an id of sixteen characters and a date
	expect(Object.keys(mine[0]).sort()).toEqual(['current', 'expiresAt', 'id']);

	const other = mine.find((session: { current: boolean }) => !session.current);
	expect((await as(bo.cookie, 'DELETE', `/sessions/${other.id}`)).status).toBe(204);
	expect((await as(second, 'GET', '/projects')).status).toBe(401);
	expect((await as(bo.cookie, 'GET', '/projects')).status).toBe(200);
	expect(await json(await as(bo.cookie, 'DELETE', `/sessions/${other.id}`))).toMatchObject({
		status: 404,
		code: 'session_not_found',
	});

	// a member does not look at, or end, the sessions of others
	const people = await json(await as(admin, 'GET', '/users'));
	const ana = people.find((person: { id: string }) => person.id !== bo.id);
	expect((await as(bo.cookie, 'GET', `/users/${ana.id}/sessions`)).status).toBe(403);
	expect((await as(bo.cookie, 'DELETE', `/users/${ana.id}/sessions`)).status).toBe(403);
	expect(await json(await as(admin, 'GET', `/users/${bo.id}/sessions`))).toHaveLength(1);
	expect((await as(admin, 'DELETE', `/users/${bo.id}/sessions`)).status).toBe(204);
	expect((await as(bo.cookie, 'GET', '/projects')).status).toBe(401);
	await api.close();
});

test('a job of its own stops at the spending limit of its project', async () => {
	const acted: string[] = [];
	const api = await app(costly(acted));
	const { url, limit } = await setUp(api);
	// without a limit a run goes to its end
	const free = await ended_(api, (await json(await api.request(`${url}/flows/cart/runs`, post()))).id);
	expect(free.job.status).toBe('passed');

	await limit(0.5);
	acted.length = 0;
	const run = await ended_(api, (await json(await api.request(`${url}/flows/cart/runs`, post()))).id);
	expect(run.job.status).toBe('stopped');
	expect(run.events.at(-1)).toMatchObject({ reason: { code: 'limit_reached', params: { limit: '0.50' } } });
	// the step that reached it was the last
	expect(acted).toHaveLength(1);
	await api.close();
});

test('no more is started in a minute than the server allows one caller', async () => {
	const { executor, release } = heldExecutor();
	const api = await app(executor, undefined, 'off', ':memory:', { QA_GARD_START_LIMIT: 2 });
	const project = await json(await api.request('/api/projects', post({ path: repository() })));
	const run = () => api.request(`/api/projects/${project.id}/flows/login/runs`, post());
	expect((await run()).status).toBe(201);
	expect((await run()).status).toBe(201);
	const third = await run();
	expect(third.status).toBe(429);
	expect(await json(third)).toMatchObject({ code: 'too_many_starts', params: { most: 2 } });
	// what starts nothing is not counted
	expect((await api.request(`/api/projects/${project.id}`)).status).toBe(200);
	release();
	await api.close();
});
