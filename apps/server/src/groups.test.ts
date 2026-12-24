import { execFileSync } from 'node:child_process';
import { once } from 'node:events';
import {
	copyFileSync,
	existsSync,
	mkdirSync,
	mkdtempSync,
	readFileSync,
	renameSync,
	rmSync,
	writeFileSync,
} from 'node:fs';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { pathToFileURL } from 'node:url';
import type { Executor, Group, Job, SuiteRun } from '@qa-gard/core';
import { createTestApp } from 'hinojs/testing';
import { afterAll, beforeAll, expect, test, vi } from 'vitest';
import { options } from './app.js';
import { Env } from './env.js';
import { Agents, Executors } from './executors.js';
import { GitService } from './git.js';

// starting git takes a while, on Windows above all
vi.setConfig({ testTimeout: 120_000 });
const wait = { timeout: 60_000, interval: 50 };

const root = mkdtempSync(join(tmpdir(), 'qa-gard-groups-'));
const gitConfig = join(root, 'gitconfig');

// only the config made here: the machine's own must not decide what these tests see
const before = { ...process.env };
beforeAll(() => {
	writeFileSync(gitConfig, '[user]\n\tname = Test\n\temail = test@example.invalid\n[core]\n\tautocrlf = false\n');
	process.env.GIT_CONFIG_GLOBAL = gitConfig;
	process.env.GIT_CONFIG_NOSYSTEM = '1';
});
afterAll(() => {
	process.env = before;
	rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
});

const git = (cwd: string, args: string[], input?: string) => {
	const { GIT_DIR: _, ...env } = process.env;
	return execFileSync('git', args, { cwd, env, encoding: 'utf8', stdio: 'pipe', ...(input ? { input } : {}) });
};

const freePort = () =>
	new Promise<number>((resolve) => {
		const server = createServer().listen(0, '127.0.0.1', () => {
			const { port } = server.address() as AddressInfo;
			server.close(() => resolve(port));
		});
	});

const flow = (id: string) =>
	`id: ${id}\ntitle: ${id}\ngoal: ${id}\nsteps:\n  - { id: open, do: Open }\nchecks:\n  - { id: seen, expect: It is there }\n`;

// the app says which commit it is and what it was given; the setup notes that it ran
const appCode = `import { createServer } from 'node:http';
import { readFileSync } from 'node:fs';
const text = readFileSync('app.txt', 'utf8');
createServer((request, response) => response.end(text + ' ' + process.env.SECRET)).listen(Number(process.env.APP_PORT), '127.0.0.1');
`;
const setupCode = `import { appendFileSync, existsSync } from 'node:fs';
appendFileSync(process.env.NOTES, 'setup\\n');
if (process.env.FAIL) { console.log('cannot use ' + process.env.SECRET); process.exit(1); }
while (process.env.GATE && !existsSync(process.env.GATE)) await new Promise((done) => setTimeout(done, 50));
`;

/** A bare repository that stands for the server's, with a clone to push commits to it from. */
async function remote({ setup = true } = {}) {
	const at = mkdtempSync(join(root, 'repo-'));
	const bare = join(at, 'remote.git');
	const work = join(at, 'work');
	git(at, ['init', '--quiet', '--bare', '--initial-branch=main', bare]);
	git(at, ['clone', '--quiet', bare, work]);
	const port = await freePort();
	const file = (name: string, content: string) => {
		mkdirSync(join(work, name, '..'), { recursive: true });
		writeFileSync(join(work, name), content);
	};
	const push = (text: string) => {
		file('app.txt', text);
		git(work, ['add', '-A']);
		git(work, ['commit', '--quiet', '-m', text]);
		git(work, ['push', '--quiet', 'origin', 'HEAD:refs/heads/main']);
		return git(work, ['rev-parse', 'HEAD']).trim();
	};
	file('app.mjs', appCode);
	file('setup.mjs', setupCode);
	const url = `http://127.0.0.1:${port}`;
	const config = `baseUrl: ${url}\nstart:\n  command: node app.mjs\n${setup ? '  setup: node setup.mjs\n' : ''}`;
	file('.qa-gard/config.yml', config);
	file('.qa-gard/flows/login.yml', flow('login'));
	const first = push('one');
	return { at, work, bare, port, app: url, config, file, push, first, url: pathToFileURL(bare).href };
}
type Remote = Awaited<ReturnType<typeof remote>>;

/** An executor that reads the app in each step, or waits until the test lets it go on. */
function reader(url: () => string, seen: string[], gate?: Promise<void>): () => Executor {
	return () => ({
		name: 'reader',
		open: async () => {},
		act: async () => {
			if (gate) await gate;
			else seen.push(await (await fetch(url())).text());
			return { ok: true };
		},
		check: async () => ({ passed: true, evidence: 'seen' }),
		close: async () => {},
	});
}

async function server({
	executor,
	auth = 'off',
	data = mkdtempSync(join(root, 'data-')),
	service = local(),
	agents,
}: {
	agents?: Partial<Agents>;
	executor?: () => Executor;
	auth?: 'on' | 'off';
	data?: string;
	service?: GitService;
} = {}) {
	const env = {
		PORT: 0,
		QA_GARD_AUTH: auth,
		QA_GARD_HOST: '127.0.0.1',
		QA_GARD_DATA: data,
		QA_GARD_DEMO_DELAY: 0,
		QA_GARD_EXECUTOR: 'demo',
		QA_GARD_HEADED: false,
	};
	const api = await createTestApp({
		...options,
		overrides: [
			{ provide: Env, useValue: env },
			{ provide: GitService, useValue: service },
			...(executor ? [{ provide: Executors, useValue: { create: executor } }] : []),
			...(agents ? [{ provide: Agents, useValue: { available: true, ...agents } }] : []),
		],
	});
	const send = async (method: string, path: string, body?: unknown, headers: Record<string, string> = {}) => {
		const response = await api.request(`/api${path}`, {
			method,
			headers: { ...headers, ...(body === undefined ? {} : { 'content-type': 'application/json' }) },
			...(body === undefined ? {} : { body: JSON.stringify(body) }),
		});
		const text = await response.text();
		// biome-ignore lint/suspicious/noExplicitAny: the tests know the shape of each answer
		return { status: response.status, headers: response.headers, body: (text ? JSON.parse(text) : null) as any };
	};
	const job = async (id: string) =>
		(await send('GET', `/jobs/${id}`)).body as {
			job: Job;
			events: { type: string; status?: string; reason?: unknown; message?: unknown }[];
		};
	const group = async (id: string) =>
		((await send('GET', '/groups')).body as Group[]).find((found) => found.id === id) as Group;
	/** Waits until nothing is preparing the group. */
	const settled = async (id: string) => {
		await expect.poll(async () => (await group(id)).state, wait).not.toBe('preparing');
		return group(id);
	};
	const ended = async (id: string, set: string) => {
		await expect.poll(async () => (await send('GET', `/projects/${id}/suites/${set}`)).body.finished, wait).toBe(true);
		return (await send('GET', `/projects/${id}/suites/${set}`)).body as SuiteRun;
	};
	const start = async (id: string) => {
		const started = await send('POST', `/projects/${id}/suites`, {});
		expect(started.body).toMatchObject({ projectId: id, finished: false });
		return ended(id, started.body.id);
	};
	/** A git project with its environment, for a repository made by `remote`. */
	const project = async (from: Remote, extra = '') => {
		const added = await send('POST', '/projects/git', { url: from.url });
		expect(added.status).toBe(201);
		const notes = join(from.at, 'notes');
		const text = `APP_PORT=${from.port}\nNOTES=${notes.replaceAll('\\', '/')}\nSECRET=s3cret-value\n${extra}`;
		expect((await send('PUT', `/projects/${added.body.id}/env`, { text })).status).toBe(200);
		const setups = () => (existsSync(notes) ? readFileSync(notes, 'utf8').split('\n').length - 1 : 0);
		return { id: added.body.id as string, setups };
	};
	const addGroup = async (projectId: string, name: string, more: Record<string, unknown> = {}) => {
		const added = await send('POST', '/groups', { projectId, name, branch: 'main', ...more });
		expect(added.status).toBe(201);
		return added.body as Group;
	};
	return { api, data, send, job, group, settled, ended, start, project, addGroup };
}

function local() {
	const service = new GitService();
	service.protocols = ['https', 'ssh', 'file'];
	return service;
}

const up = (url: string) =>
	fetch(url).then(
		() => true,
		() => false,
	);

test('a git project holds flow groups and runs nothing itself', async () => {
	const app = await server();
	const from = await remote();
	for (const url of ['http://host/repo', 'https://user:secret@host/repo', '-oProxyCommand=x']) {
		const refused = await app.send('POST', '/projects/git', { url });
		expect(refused.status, url).toBe(400);
		expect(refused.body.code).toBe('git_url_invalid');
		expect(JSON.stringify(refused.body)).not.toContain('secret');
	}
	const missing = await app.send('POST', '/projects/git', { url: pathToFileURL(join(root, 'nothing.git')).href });
	expect(missing.body).toMatchObject({ status: 400, code: 'git_failed', params: { command: 'ls-remote' } });

	const added = await app.send('POST', '/projects/git', { url: from.url, description: 'The shop' });
	expect(added.body).toMatchObject({ name: 'remote', url: from.url, description: 'The shop' });
	const id = added.body.id;
	expect((await app.send('POST', '/projects/git', { url: from.url })).body.code).toBe('project_exists');
	expect((await app.send('PATCH', `/projects/${id}`, { description: 'Shop' })).body.description).toBe('Shop');

	// it clones with the first group, and not before
	expect(existsSync(join(app.data, 'repos', id))).toBe(false);
	for (const [method, path, body] of [
		['POST', `/projects/${id}/suites`, {}],
		['POST', `/projects/${id}/flows/login/runs`],
		['POST', `/projects/${id}/scan`],
		['POST', `/projects/${id}/drafts`, { flow: {} }],
		['POST', `/projects/${id}/draft`, { goal: 'Buy something' }],
	] as const) {
		expect((await app.send(method, path, body)).body.code, path).toBe('project_has_groups');
	}
	expect((await app.send('POST', '/groups', { projectId: id, name: 'x', branch: '@{-1}' })).body.code).toBe(
		'branch_not_found',
	);
	expect((await app.send('GET', `/groups/${id}/config`)).body.code).toBe('not_a_group');

	// the environment: names come back, values never do
	expect((await app.send('PUT', `/projects/${id}/env`, { text: '# keys\nTOKEN=hidden-value\nB="x y"' })).body).toEqual({
		names: ['B', 'TOKEN'],
	});
	const read = await app.send('GET', `/projects/${id}/env`);
	expect(read.body).toEqual({ names: ['B', 'TOKEN'] });
	for (const path of [`/projects/${id}`, '/projects']) {
		expect(JSON.stringify((await app.send('GET', path)).body)).not.toContain('hidden-value');
	}
	for (const text of ['just words', 'two words\nA=1', '1=2']) {
		expect((await app.send('PUT', `/projects/${id}/env`, { text })).body.code, text).toBe('env_invalid');
	}
	expect((await app.send('PUT', `/projects/${id}/env`, { text: '' })).body).toEqual({ names: [] });

	expect((await app.send('DELETE', `/projects/${id}`)).status).toBe(204);
	expect((await app.send('GET', `/projects/${id}`)).status).toBe(404);
	await app.api.close();

	const memory = await server({ data: ':memory:' });
	expect((await memory.send('POST', '/projects/git', { url: from.url })).body.code).toBe('groups_need_data');
	await memory.api.close();
});

test('two groups on one branch have their own flows, and Start tests the new commit of the branch', async () => {
	const from = await remote();
	const seen: string[] = [];
	const app = await server({ executor: reader(() => from.app, seen) });
	const { id, setups } = await app.project(from);
	const one = await app.addGroup(id, 'one');
	expect(one).toMatchObject({ projectId: id, branch: 'main', state: 'preparing', prepare: expect.any(String) });
	const two = await app.addGroup(id, 'two', { branchFlows: false, limit: 5 });
	expect((await app.send('POST', '/groups', { projectId: id, name: 'one', branch: 'main' })).body.code).toBe(
		'group_exists',
	);
	expect(await app.settled(one.id)).toMatchObject({ state: 'idle', commit: from.first, flows: 1, limit: null });
	expect(await app.settled(two.id)).toMatchObject({ state: 'idle', commit: from.first, flows: 0, limit: 5 });
	expect(setups()).toBe(2);

	// groups are not among the projects, and are reached like them
	expect((await app.send('GET', '/projects')).body.map((p: { id: string }) => p.id)).toEqual([id]);
	const page = (await app.send('GET', `/projects/${one.id}`)).body;
	expect(page.project).toMatchObject({ parentId: id, branch: 'main', home: one.home, path: one.path, limit: null });
	expect(page.group).toMatchObject({ state: 'idle', commit: from.first });
	expect(page.jobs.map((job: Job) => [job.kind, job.status])).toEqual([['prepare', 'passed']]);
	expect(one.home).toBe(join(app.data, 'groups', one.id, 'files'));

	// flows of one group are not those of the other, nor files of the checkout
	const added = JSON.parse(
		JSON.stringify({
			id: 'extra',
			title: 'x',
			goal: 'x',
			steps: [{ id: 'open', do: 'Open' }],
			checks: [{ id: 'c', expect: 'e' }],
		}),
	);
	expect((await app.send('POST', `/projects/${two.id}/flows`, { flow: added })).status).toBe(201);
	expect((await app.group(one.id)).flows).toBe(1);
	expect((await app.group(two.id)).flows).toBe(1);
	expect(existsSync(join(one.path, '.qa-gard', 'flows', 'extra.yml'))).toBe(false);

	const set = await app.start(one.id);
	expect(set).toMatchObject({ ended: 'done', flows: ['login'], prepare: expect.any(String) });
	expect(seen).toEqual(['one s3cret-value']);
	// same commit, same command: the setup does not run again
	expect(setups()).toBe(2);

	// the branch moves on, and gets a flow of the name one group has made itself
	from.file('.qa-gard/flows/extra.yml', flow('extra').replace('title: extra', 'title: from the branch'));
	const second = from.push('two');
	seen.length = 0;
	const other = await app.start(two.id);
	expect(other).toMatchObject({ ended: 'done', flows: ['extra'], limit: 5 });
	expect(seen).toEqual(['two s3cret-value']);
	expect(setups()).toBe(3);
	expect((await app.group(two.id)).commit).toBe(second);
	expect((await app.send('GET', `/projects/${two.id}`)).body.files.flows).toMatchObject([{ id: 'extra', title: 'x' }]);

	// what was changed in the checkout is thrown away, and that is said
	writeFileSync(join(one.path, 'app.txt'), 'edited');
	seen.length = 0;
	const reset = await app.start(one.id);
	expect((await app.job(reset.prepare as string)).events).toContainEqual(
		expect.objectContaining({ message: { code: 'prepare_reset', params: { files: 'app.txt' } } }),
	);
	expect(reset.flows).toEqual(['login']);
	expect(seen).toEqual(['two s3cret-value']);
	expect(setups()).toBe(4);

	// a new setup command runs, on the same commit
	const config = from.config.replace('node setup.mjs', 'node setup.mjs again');
	expect((await app.send('PUT', `/groups/${one.id}/config`, { text: config })).status).toBe(200);
	expect((await app.send('GET', `/groups/${one.id}/config`)).body).toEqual({ text: config });
	expect((await app.send('PUT', `/groups/${one.id}/config`, { text: 'baseUrl: 1' })).body.code).toBe('config_invalid');
	const update = await app.send('POST', `/groups/${one.id}/update`);
	expect(update.body).toMatchObject({ kind: 'prepare', projectId: one.id });
	await app.settled(one.id);
	expect(setups()).toBe(5);

	// when the repository cannot be fetched, no flow runs, and the group stays as it was
	renameSync(from.bare, `${from.bare}.away`);
	const failed = await app.start(one.id);
	expect(failed).toMatchObject({ ended: 'error', jobs: {}, reason: { code: 'git_failed' } });
	expect(await app.group(one.id)).toMatchObject({ state: 'idle', commit: second });
	renameSync(`${from.bare}.away`, from.bare);

	// something else at the address would be tested in place of the branch
	const stranger = createServer((_request, response) => response.end('not the branch')).listen(from.port, '127.0.0.1');
	await once(stranger, 'listening');
	seen.length = 0;
	const taken = await app.start(one.id);
	expect((await app.job(taken.jobs.login as string)).events.at(-1)).toMatchObject({
		status: 'error',
		reason: { code: 'app_address_taken' },
	});
	expect(seen).toEqual([]);
	stranger.close();

	// deleting: the group's folder goes, the project only once it has no group left
	expect((await app.send('DELETE', `/projects/${id}`)).body.code).toBe('project_has_groups');
	expect((await app.send('DELETE', `/groups/${one.id}`)).status).toBe(204);
	expect((await app.send('DELETE', `/projects/${two.id}`)).status).toBe(204);
	expect(existsSync(join(app.data, 'groups', one.id))).toBe(false);
	expect((await app.send('GET', '/groups')).body).toEqual([]);
	expect((await app.send('DELETE', `/projects/${id}`)).status).toBe(204);
	expect(existsSync(join(app.data, 'repos', id))).toBe(false);
	await app.api.close();
});

test('a group that could not be prepared runs nothing, and what it wrote shows no secret', async () => {
	const app = await server();
	const from = await remote();
	const { id } = await app.project(from, 'FAIL=yes-fail\n');

	// a name the repository does not have is refused when the group is made, not when it is prepared
	expect((await app.send('POST', '/groups', { projectId: id, name: 'typo', branch: 'gone' })).body).toMatchObject({
		status: 400,
		code: 'branch_not_found',
		params: { branch: 'gone' },
	});
	expect((await app.send('GET', '/groups')).body).toEqual([]);

	// a branch that is deleted later: the next preparing says so, and nothing runs
	expect((await app.send('GET', `/projects/${id}/branches`)).body).toEqual({ branches: ['main'] });
	git(from.work, ['push', '--quiet', 'origin', 'HEAD:refs/heads/gone']);
	// asked of the repository each time: a branch that was just pushed is there
	expect((await app.send('GET', `/projects/${id}/branches`)).body).toEqual({ branches: ['gone', 'main'] });
	const lost = await app.addGroup(id, 'lost', { branch: 'gone' });
	expect(await app.settled(lost.id)).toMatchObject({ state: 'not_ready' });
	git(from.work, ['push', '--quiet', 'origin', '--delete', 'gone']);
	await app.send('POST', `/groups/${lost.id}/update`);
	expect(await app.settled(lost.id)).toMatchObject({ state: 'not_ready' });
	const [prepare] = (await app.send('GET', `/projects/${lost.id}`)).body.jobs;
	expect((await app.job(prepare.id)).events.at(-1)).toMatchObject({
		status: 'error',
		reason: { code: 'branch_not_found', params: { branch: 'gone' } },
	});
	expect((await app.send('POST', `/projects/${lost.id}/flows/login/runs`)).body.code).toBe('group_not_ready');

	const broken = await app.addGroup(id, 'broken');
	expect(await app.settled(broken.id)).toMatchObject({ state: 'not_ready', flows: 1 });
	const set = await app.start(broken.id);
	expect(set).toMatchObject({ ended: 'error', jobs: {}, reason: { code: 'setup_failed', params: { code: 1 } } });
	expect((set.reason as unknown as { params: { output: string } }).params.output).toBe('cannot use ***');
	expect((await app.send('POST', `/projects/${broken.id}/flows/login/runs`)).body.code).toBe('group_not_ready');
	await app.api.close();
});

test('while a group is prepared nothing else starts, and stopping or deleting it ends the setup', async () => {
	const seen: string[] = [];
	const from = await remote();
	const app = await server({ executor: reader(() => from.app, seen) });
	const gate = join(from.at, 'gate').replaceAll('\\', '/');
	const { id, setups } = await app.project(from, `GATE=${gate}\n`);
	const made = await app.addGroup(id, 'slow');
	await expect.poll(setups, wait).toBe(1);

	for (const [method, path, body] of [
		['POST', `/groups/${made.id}/update`],
		['POST', `/projects/${made.id}/suites`, {}],
		['POST', `/projects/${made.id}/flows/login/runs`],
		['PUT', `/groups/${made.id}/config`, { text: from.config }],
	] as const) {
		expect((await app.send(method, path, body)).body.code, path).toBe('group_busy');
	}
	// stopping the job ends it, and the group is as if never prepared
	expect((await app.send('POST', `/jobs/${made.prepare}/stop`)).status).toBe(204);
	expect(await app.settled(made.id)).toMatchObject({ state: 'not_ready' });

	// a set that is stopped while it prepares
	const started = (await app.send('POST', `/projects/${made.id}/suites`, {})).body as SuiteRun;
	await expect.poll(setups, wait).toBe(2);
	expect((await app.group(made.id)).state).toBe('preparing');
	expect((await app.send('POST', `/projects/${made.id}/suites`, {})).body.code).toBe('suite_running');
	expect((await app.send('POST', `/groups/${made.id}/update`)).body.code).toBe('group_busy');
	expect((await app.send('POST', `/projects/${made.id}/suites/${started.id}/stop`)).status).toBe(204);
	expect((await app.send('GET', `/projects/${made.id}/suites/${started.id}`)).body).toMatchObject({
		finished: true,
		ended: 'stopped',
		jobs: {},
	});

	// a pause during preparing holds the first flow
	const held = (await app.send('POST', `/projects/${made.id}/suites`, {})).body as SuiteRun;
	await expect.poll(setups, wait).toBe(3);
	expect((await app.send('POST', `/projects/${made.id}/suites/${held.id}/pause`)).status).toBe(204);
	writeFileSync(gate, '');
	await expect.poll(async () => (await app.group(made.id)).state, wait).toBe('paused');
	expect((await app.send('GET', `/projects/${made.id}/suites/${held.id}`)).body.jobs).toEqual({});
	expect((await app.send('POST', `/projects/${made.id}/suites/${held.id}/resume`)).status).toBe(204);
	expect(await app.ended(made.id, held.id)).toMatchObject({ ended: 'done' });
	expect(seen).toHaveLength(1);

	// deleting while the setup runs
	rmSync(gate);
	from.push('two');
	await app.send('POST', `/groups/${made.id}/update`);
	await expect.poll(setups, wait).toBe(4);
	expect((await app.send('DELETE', `/groups/${made.id}`)).status).toBe(204);
	expect(existsSync(join(app.data, 'groups', made.id))).toBe(false);
	await app.api.close();
});

test('deleting a running group stops it first, and stays possible when files would not go', async () => {
	const from = await remote({ setup: false });
	let release = () => {};
	const gate = new Promise<void>((resolve) => {
		release = resolve;
	});
	const service = local();
	const app = await server({ executor: reader(() => from.app, [], gate), service });
	const { id } = await app.project(from);
	const one = await app.addGroup(id, 'one');
	await app.settled(one.id);
	const two = await app.addGroup(id, 'two');
	await app.settled(two.id);

	const set = (await app.send('POST', `/projects/${one.id}/suites`, {})).body as SuiteRun;
	await expect.poll(() => up(from.app), wait).toBe(true);
	expect((await app.group(one.id)).state).toBe('running');
	// two groups at one address take turns
	expect((await app.send('POST', `/projects/${two.id}/suites`, {})).body.code).toBe('suite_running');
	expect((await app.send('GET', `/projects/${one.id}/suites/${set.id}`)).body.finished).toBe(false);

	const remove = service.removeWorktree.bind(service);
	service.removeWorktree = async () => {
		throw new Error('EBUSY');
	};
	const failed = await app.send('DELETE', `/groups/${one.id}`);
	expect(failed.body).toMatchObject({ status: 409, code: 'group_delete_failed', params: { detail: 'EBUSY' } });
	release();
	expect((await app.send('GET', `/projects/${one.id}/suites/${set.id}`)).body).toMatchObject({ ended: 'stopped' });
	expect(await app.group(one.id)).toMatchObject({ state: 'idle' });
	await expect.poll(() => up(from.app), wait).toBe(false);
	service.removeWorktree = remove;
	expect((await app.send('DELETE', `/groups/${one.id}`)).status).toBe(204);
	expect(existsSync(join(app.data, 'groups', one.id))).toBe(false);
	await app.api.close();
});

test('a link in the branch is not copied into the group', async () => {
	const from = await remote({ setup: false });
	const secret = join(from.at, 'secret.yml');
	writeFileSync(secret, flow('stolen'));
	// a link as git keeps it, made without the file system: Windows does not let everyone make one
	const blob = git(from.work, ['hash-object', '-w', '--stdin'], secret.replaceAll('\\', '/')).trim();
	git(from.work, ['update-index', '--add', '--cacheinfo', `120000,${blob},.qa-gard/flows/stolen.yml`]);
	git(from.work, ['commit', '--quiet', '-m', 'link']);
	git(from.work, ['push', '--quiet', 'origin', 'HEAD:refs/heads/main']);

	const app = await server();
	const { id } = await app.project(from);
	const made = await app.addGroup(id, 'one');
	expect(await app.settled(made.id)).toMatchObject({ state: 'idle', flows: 1 });
	const copied = join(made.home, '.qa-gard', 'flows', 'stolen.yml');
	// where git makes a real link, nothing is copied; elsewhere the file holds only the path
	expect(existsSync(copied) ? readFileSync(copied, 'utf8') : '').not.toContain('title: stolen');
	await app.api.close();
});

test('only who manages git projects adds git projects and groups, changes what they run, and removes them', async () => {
	const from = await remote({ setup: false });
	const app = await server({ auth: 'on' });
	const cookie = (response: { headers: Headers }) => ({
		cookie: response.headers
			.getSetCookie()
			.map((line) => line.split(';')[0])
			.join('; '),
	});
	const admin = cookie(
		await app.send('POST', '/auth/setup', { email: 'ana@example.com', password: 'a long enough one' }),
	);
	const invite = (await app.send('POST', '/invites', { email: 'bo@example.com' }, admin)).body;
	const bo = cookie(await app.send('POST', `/auth/invite/${invite.token}`, { password: 'a long enough one' }));

	expect((await app.send('POST', '/projects/git', { url: from.url }, bo)).status).toBe(403);
	const project = (await app.send('POST', '/projects/git', { url: from.url }, admin)).body;
	const input = { projectId: project.id, name: 'one', branch: 'main' };
	expect((await app.send('POST', '/groups', input, bo)).status).toBe(403);
	const made = (await app.send('POST', '/groups', input, admin)).body as Group;
	await expect.poll(async () => (await app.send('GET', '/groups', undefined, bo)).body[0].state, wait).toBe('idle');

	for (const [method, path, body] of [
		['PATCH', `/projects/${project.id}`, { description: 'mine' }],
		['PATCH', `/projects/${made.id}`, { limit: 5 }],
		['PUT', `/projects/${project.id}/env`, { text: 'A=1' }],
		['POST', `/groups/${made.id}/update`],
		['GET', `/groups/${made.id}/config`],
		['PUT', `/groups/${made.id}/config`, { text: from.config }],
		['DELETE', `/groups/${made.id}`],
		['DELETE', `/projects/${made.id}`],
		['DELETE', `/projects/${project.id}`],
	] as const) {
		expect((await app.send(method, path, body, bo)).status, `${method} ${path}`).toBe(403);
	}
	// a member sees the names, and starts, though with the demo executor no app is up
	expect((await app.send('GET', `/projects/${project.id}/env`, undefined, bo)).status).toBe(200);
	const set = await app.send('POST', `/projects/${made.id}/suites`, {}, bo);
	expect(set.status).toBe(201);
	await expect
		.poll(
			async () => (await app.send('GET', `/projects/${made.id}/suites/${set.body.id}`, undefined, bo)).body.finished,
			wait,
		)
		.toBe(true);
	expect((await app.send('DELETE', `/groups/${made.id}`, undefined, admin)).status).toBe(204);
	expect((await app.send('DELETE', `/projects/${project.id}`, undefined, admin)).status).toBe(204);
	await app.api.close();
});

// Windows looks for a program in the folder it is started in, before the PATH
test.runIf(process.platform === 'win32')('git is never started where a branch could have put one', async () => {
	const from = await remote({ setup: false });
	const app = await server({
		agents: {
			scan: async () => ({ facts: [], questions: [] }),
			propose: async () => ({ goals: [], drafts: [], covers: {}, questions: [], review: [], summary: '' }),
		},
	});
	const { id } = await app.project(from);
	const made = await app.addGroup(id, 'one');
	await app.settled(made.id);
	// node as `git.exe`: it takes git's first argument for a script of the folder
	const marker = join(from.at, 'ran');
	copyFileSync(process.execPath, join(made.path, 'git.exe'));
	for (const script of ['rev-parse', 'diff']) {
		writeFileSync(join(made.path, script), `require('node:fs').writeFileSync(${JSON.stringify(marker)}, 'ran');`);
	}
	// set by some shells, and it would hide this
	const set = Object.entries(process.env).filter(([name]) => /^NoDefaultCurrentDirectoryInExePath$/i.test(name));
	for (const [name] of set) delete process.env[name];
	try {
		const done = async (path: string, body?: unknown) => {
			const started = await app.send('POST', path, body);
			await expect.poll(async () => (await app.job(started.body.id)).job.status, wait).toBe('passed');
		};
		await done(`/projects/${made.id}/scan`);
		// the scan noted the commit, which it asked git for
		expect(existsSync(marker)).toBe(false);
		await done(`/projects/${made.id}/propose`, { changes: true });
		expect((await app.send('GET', `/projects/${made.id}`)).body.files.commit).toBe(from.first);
		expect(existsSync(marker)).toBe(false);
	} finally {
		for (const [name, value] of set) process.env[name] = value;
	}
	await app.api.close();
});

test('a group without a start command runs nothing on what answers at the address', async () => {
	const from = await remote({ setup: false });
	from.file('.qa-gard/config.yml', `baseUrl: ${from.app}\n`);
	from.push('two');
	const seen: string[] = [];
	const app = await server({ executor: reader(() => from.app, seen), agents: {} });
	const { id } = await app.project(from);
	const made = await app.addGroup(id, 'one');
	await app.settled(made.id);
	const stranger = createServer((_request, response) => response.end('not the branch')).listen(from.port, '127.0.0.1');
	await once(stranger, 'listening');
	const draft = {
		id: 'new',
		title: 'x',
		goal: 'x',
		steps: [{ id: 'open', do: 'Open' }],
		checks: [{ id: 'c', expect: 'e' }],
	};
	expect((await app.send('POST', `/projects/${made.id}/drafts`, { flow: draft })).status).toBe(201);
	for (const path of ['suites', 'flows/login/runs', 'drafts/new/try', 'explore', 'flows/login/breaks/hunt']) {
		const body = path === 'suites' || path.endsWith('hunt') ? {} : undefined;
		const refused = await app.send('POST', `/projects/${made.id}/${path}`, body);
		expect(refused.body, path).toMatchObject({ status: 400, code: 'group_start_missing', params: { url: from.app } });
	}
	expect(seen).toEqual([]);
	stranger.close();
	await app.api.close();
});

test('after a change of the setup line or of the environment, the app is used only once setup has run', async () => {
	const from = await remote();
	const seen: string[] = [];
	const app = await server({ executor: reader(() => from.app, seen), agents: {} });
	const { id, setups } = await app.project(from);
	const made = await app.addGroup(id, 'one');
	await app.settled(made.id);
	const run = () => app.send('POST', `/projects/${made.id}/flows/login/runs`);
	const passes = async () => {
		const started = await run();
		expect(started.status).toBe(201);
		// the stream ends when the job is over, its app closed: the status says it a moment earlier
		await (await app.api.request(`/api/jobs/${started.body.id}/events`)).text();
		expect((await app.job(started.body.id)).job.status).toBe('passed');
	};
	const update = async () => {
		expect((await app.send('POST', `/groups/${made.id}/update`)).status).toBe(201);
		await app.settled(made.id);
	};
	await passes();

	const env = (value: string, note = '') =>
		app.send('PUT', `/projects/${id}/env`, {
			text: `${note}APP_PORT=${from.port}\nNOTES=${join(from.at, 'notes').replaceAll('\\', '/')}\nSECRET=${value}\n`,
		});
	// the same variables with a comment beside them are no change
	await env('s3cret-value', '# for tests\n');
	await passes();

	await env('an0ther-value');
	const draft = {
		id: 'new',
		title: 'x',
		goal: 'x',
		steps: [{ id: 'open', do: 'Open' }],
		checks: [{ id: 'c', expect: 'e' }],
	};
	expect((await app.send('POST', `/projects/${made.id}/drafts`, { flow: draft })).status).toBe(201);
	for (const path of ['flows/login/runs', 'drafts/new/try', 'explore']) {
		expect((await app.send('POST', `/projects/${made.id}/${path}`)).body, path).toMatchObject({
			status: 409,
			code: 'group_setup_due',
		});
	}
	await update();
	expect(setups()).toBe(2);
	await passes();
	expect(seen.at(-1)).toBe('one an0ther-value');

	// a new line is refused too, and Start runs it before the flows
	const config = from.config.replace('node setup.mjs', 'node setup.mjs again');
	expect((await app.send('PUT', `/groups/${made.id}/config`, { text: config })).status).toBe(200);
	expect((await run()).body.code).toBe('group_setup_due');
	expect((await app.send('PUT', `/groups/${made.id}/config`, { text: config })).status).toBe(200);
	expect(await app.start(made.id)).toMatchObject({ ended: 'done', skipped: {} });
	expect(setups()).toBe(3);
	await passes();

	// taking the line away leaves nothing to run
	const without = from.config.replace('  setup: node setup.mjs\n', '');
	await app.send('PUT', `/groups/${made.id}/config`, { text: without });
	await passes();

	const sql = new DatabaseSync(join(app.data, 'qa-gard.db'));
	const { prepared } = sql.prepare('select prepared from projects where id = ?').get(made.id) as { prepared: string };
	sql.close();
	expect(prepared).not.toContain('value');
	await app.api.close();
});

test('a git project adds up what its groups spent, a deleted group included, and a group says what it takes on disk', async () => {
	const used = { model: 'claude-sonnet-5-6', inputTokens: 1_000_000, outputTokens: 0 };
	const app = await server({
		agents: {
			draft: async (options) => {
				options.onUsage?.(used);
				return { id: 'x', title: 'x', goal: 'x', needs: [], never: [], steps: [], checks: [] };
			},
		},
	});
	const from = await remote();
	const { id } = await app.project(from);
	const spend = async (of: string) => (await app.send('GET', `/projects/${of}/spend`)).body;
	expect(await spend(id)).toEqual({ total: 0, today: 0, days: [] });

	const one = await app.addGroup(id, 'one');
	const two = await app.addGroup(id, 'two');
	// not measured for a page: the number is there once the preparing is over
	expect(one.disk).toBeNull();
	await app.settled(one.id);
	await app.settled(two.id);
	await expect.poll(async () => (await app.group(one.id)).disk ?? 0, wait).toBeGreaterThan(appCode.length);

	expect((await app.send('POST', `/projects/${one.id}/draft`, { goal: 'Log in' })).status).toBe(201);
	expect((await app.send('POST', `/projects/${two.id}/draft`, { goal: 'Log in' })).status).toBe(201);
	const cost = (await spend(one.id)).total as number;
	expect(cost).toBeGreaterThan(0);
	// the project has no jobs of its own: its spend is that of its groups
	expect(await spend(id)).toMatchObject({ total: 2 * cost, today: 2 * cost, days: [{ cost: 2 * cost }] });

	// what a deleted group spent was still spent
	expect((await app.send('DELETE', `/groups/${one.id}`)).status).toBe(204);
	expect(await spend(id)).toMatchObject({ total: 2 * cost, days: [{ cost: 2 * cost }] });
	expect(await spend(two.id)).toMatchObject({ total: cost });
	await app.api.close();
});
