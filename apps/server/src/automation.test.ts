import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Executor, Notice, SuiteRun } from '@qa-gard/core';
import { createTestApp } from 'hinojs/testing';
import { afterAll, beforeAll, expect, test } from 'vitest';
import { options } from './app.js';
import { Clock } from './automation.service.js';
import { Env } from './env.js';
import { Executors } from './executors.js';

function repository() {
	const dir = mkdtempSync(join(tmpdir(), 'qa-gard-auto-'));
	mkdirSync(join(dir, '.qa-gard', 'flows'), { recursive: true });
	writeFileSync(join(dir, '.qa-gard', 'config.yml'), 'baseUrl: http://localhost:4000\n');
	for (const id of ['cart', 'login']) {
		writeFileSync(
			join(dir, '.qa-gard', 'flows', `${id}.yml`),
			`id: ${id}\ntitle: ${id}\ngoal: Use ${id}\nsteps:\n  - { id: open, do: Open it }\nchecks:\n  - { id: shown, expect: ${id} is shown }\n`,
		);
	}
	return dir;
}

/** Where notifications go in these tests: it keeps what it was sent. */
let hook: Server;
let hookUrl: string;
let answer = 200;
const received: Notice[] = [];
beforeAll(async () => {
	hook = createServer((request, response) => {
		let body = '';
		request.on('data', (chunk) => (body += chunk));
		request.on('end', () => {
			if (answer === 200) received.push(JSON.parse(body));
			response.writeHead(answer).end();
		});
	});
	await new Promise<void>((resolve) => hook.listen(0, '127.0.0.1', resolve));
	hookUrl = `http://127.0.0.1:${(hook.address() as AddressInfo).port}/hook/secret-token`;
});
afterAll(() => hook.close());

/** An app whose clock the test moves, and whose checks fail for the flows named. */
async function app(failing: string[]) {
	let now = new Date(2026, 11, 21, 5, 0); // a Monday
	// everything the server does as time passes, done when the test says so
	const works: (() => void)[] = [];
	const look = () => {
		for (const work of works) work();
	};
	const clock = {
		now: () => now,
		every: (_ms: number, work: () => void) => {
			works.push(work);
			return () => {};
		},
	};
	// a check names its flow: that is how this executor knows which flow it is running
	const executor: Executor = {
		name: 'scripted',
		open: async () => {},
		act: async () => ({ ok: true }),
		check: async (check) => ({ passed: !failing.some((flow) => check.expect.startsWith(flow)), evidence: 'seen' }),
		close: async () => {},
	};
	const api = await createTestApp({
		...options,
		overrides: [
			{
				provide: Env,
				useValue: {
					PORT: 0,
					QA_GARD_AUTH: 'off',
					QA_GARD_HOST: '127.0.0.1',
					QA_GARD_DATA: ':memory:',
					QA_GARD_DEMO_DELAY: 0,
					QA_GARD_EXECUTOR: 'demo',
					QA_GARD_HEADED: false,
					QA_GARD_ORIGIN: 'https://qa.example.test/',
				},
			},
			{ provide: Clock, useValue: clock },
			{
				provide: Executors,
				useValue: {
					create: () => executor,
				},
			},
		],
	});
	// biome-ignore lint/suspicious/noExplicitAny: the tests know the shapes
	const json = (response: Response): Promise<any> => response.json();
	const send = (method: string, body?: unknown) => ({
		method,
		...(body ? { headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) } : {}),
	});
	const project = await json(await api.request('/api/projects', send('POST', { path: repository() })));
	const url = `/api/projects/${project.id}`;
	const details = async () => json(await api.request(url));
	/** Waits for the set that started last to end. */
	const ended = async (): Promise<SuiteRun> => {
		for (let attempt = 0; attempt < 2000; attempt++) {
			const { suite } = await details();
			if (suite?.finished) return suite;
			await new Promise((resolve) => setTimeout(resolve, 2));
		}
		throw new Error('The set did not end');
	};
	return {
		api,
		url,
		json,
		send,
		details,
		ended,
		at: (hours: number, minutes: number, day = 21) => {
			now = new Date(2026, 11, day, hours, minutes);
			look();
		},
	};
}

test('a schedule needs a spending limit, starts the suite once on its day, and says how the start went', async () => {
	const { api, url, json, send, details, ended, at } = await app([]);
	const schedule = { at: '06:30', days: [1, 2, 3, 4, 5], devices: ['desktop'] };

	// unattended spending has to have an end
	const refused = await api.request(url, send('PATCH', { schedule }));
	expect(await json(refused)).toMatchObject({ status: 400, code: 'schedule_needs_limit' });
	const set = await json(await api.request(url, send('PATCH', { limit: 5, schedule })));
	expect(set.automation).toMatchObject({ schedule, scheduled: null, notify: null });
	// ... and cannot lose it while the schedule stands
	expect(await json(await api.request(url, send('PATCH', { limit: null })))).toMatchObject({
		code: 'schedule_needs_limit',
	});
	expect((await json(await api.request(url, send('PATCH', { schedule: { at: '25:00' } })))).status).toBe(400);

	// before its time nothing starts
	at(6, 29);
	expect((await details()).suite).toBeNull();
	at(6, 30);
	const started = (await details()).suite as SuiteRun;
	expect(started).toMatchObject({ kind: 'flows', scheduled: true, flows: ['cart', 'login'], limit: 5 });
	expect((await ended()).ended).toBe('done');
	expect((await details()).project.automation.scheduled).toMatchObject({ ok: true });

	// the next looks of that day start nothing more
	at(6, 31);
	at(7, 15);
	expect((await details()).suite.id).toBe(started.id);
	// nor does a Saturday, nor a server that comes up after the hour is over
	at(6, 40, 26);
	at(9, 0, 22);
	expect((await details()).suite.id).toBe(started.id);
	// the next working day does
	at(6, 45, 22);
	const next = (await details()).suite as SuiteRun;
	expect(next.id).not.toBe(started.id);
	await ended();

	// without the schedule, the limit may go
	await api.request(url, send('PATCH', { schedule: null }));
	at(6, 30, 23);
	expect((await details()).suite.id).toBe(next.id);
	expect((await api.request(url, send('PATCH', { limit: null }))).status).toBe(200);
	await api.close();
});

test('a scheduled start that is refused is kept, and tried again while a set is running', async () => {
	const { api, url, json, send, details, ended, at } = await app([]);
	await api.request(url, send('PATCH', { limit: 5, schedule: { at: '06:30' } }));
	// someone is running the suite at that moment
	const mine: SuiteRun = await json(await api.request(`${url}/suites`, send('POST', {})));
	at(6, 30);
	const { project, suite } = await details();
	expect(suite.id).toBe(mine.id);
	expect(project.automation.scheduled).toMatchObject({ ok: false });
	await ended();
	// their set is over: the schedule's start is made after all
	at(6, 50);
	const scheduled = (await details()).suite as SuiteRun;
	expect(scheduled.id).not.toBe(mine.id);
	expect(scheduled.scheduled).toBe(true);
	await ended();
	expect((await details()).project.automation.scheduled).toMatchObject({ ok: true });
	await api.close();
});

test('a set that did not pass is told to the address of the project, which is never given back', async () => {
	const { api, url, json, send, details, ended } = await app(['login']);
	const set = await json(await api.request(url, send('PATCH', { notify: { url: hookUrl } })));
	expect(set.automation.notify).toEqual({ host: new URL(hookUrl).host, always: false });
	expect(JSON.stringify(await details())).not.toContain('secret-token');
	expect((await json(await api.request(url, send('PATCH', { notify: { url: 'file:///etc/passwd' } })))).status).toBe(
		400,
	);

	await api.request(`${url}/suites`, send('POST', {}));
	const run = await ended();
	await expect.poll(() => received.length).toBe(1);
	const notice = received[0] as Notice;
	expect(notice).toMatchObject({
		passed: false,
		project: { name: expect.any(String) },
		set: { id: run.id, kind: 'flows', ended: 'done', scheduled: false },
		runs: [
			{ name: 'cart', status: 'passed', job: run.jobs.cart },
			{ name: 'login', status: 'failed', job: run.jobs.login },
		],
	});
	expect(notice.text).toContain('1 of 2 runs of the suite did not pass: login (failed).');
	expect(notice.url).toBe(`https://qa.example.test${url.replace('/api', '')}`);
	await expect.poll(async () => (await details()).project.automation.noticed).toMatchObject({ ok: true });

	// an address that answers with an error is said so, without the address
	answer = 500;
	await api.request(`${url}/suites`, send('POST', {}));
	await ended();
	await expect.poll(async () => (await details()).project.automation.noticed?.detail).toBe('HTTP 500');
	answer = 200;
	expect(received).toHaveLength(1);
	await api.close();
});

test('a set where everything passed is told only when asked for', async () => {
	received.length = 0;
	const { api, url, send, ended } = await app([]);
	await api.request(url, send('PATCH', { notify: { url: hookUrl } }));
	await api.request(`${url}/suites`, send('POST', { flows: ['cart'] }));
	await ended();
	await new Promise((resolve) => setTimeout(resolve, 100));
	expect(received).toHaveLength(0);

	await api.request(url, send('PATCH', { notify: { url: hookUrl, always: true } }));
	await api.request(`${url}/suites`, send('POST', { flows: ['cart'], devices: ['phone'] }));
	await ended();
	await expect.poll(() => received.length).toBe(1);
	expect(received[0]).toMatchObject({ passed: true, runs: [{ name: 'cart on a phone', status: 'passed' }] });
	expect(received[0]?.text).toContain('all 1 runs of the suite passed');
	await api.close();
});
