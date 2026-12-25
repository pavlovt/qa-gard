import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import type { Job, JobEvent } from '@qa-gard/core';
import { expect, test } from 'vitest';
import { createClient, type Fetch } from './client.js';
import { jobReport, suiteReport } from './report.js';
import { createServer } from './server.js';
import { tools } from './tools.js';

const json = (body: unknown, status = 200) =>
	new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

/** An MCP client connected to the server, whose calls to qa-gard are answered by `answer`. */
async function connected(answer: Fetch, token?: string) {
	const server = createServer(
		createClient({ url: 'http://qa-gard.test', fetch: answer, ...(token ? { token } : {}) }),
		{
			sleep: async () => {},
		},
	);
	const client = new Client({ name: 'test', version: '0' });
	const [here, there] = InMemoryTransport.createLinkedPair();
	await Promise.all([server.connect(there), client.connect(here)]);
	return client;
}

const textOf = (result: unknown) => (result as { content: { type: string; text: string }[] }).content[0]?.text ?? '';

test('a client is told how the work is divided, and gets every tool with a schema', async () => {
	const client = await connected(async () => json([]));
	expect(client.getInstructions()).toContain('qa-gard finds and reports, you fix');

	const listed = (await client.listTools()).tools;
	expect(listed.map((tool) => tool.name)).toEqual(tools.map((tool) => tool.name));
	const run = listed.find((tool) => tool.name === 'run_flow');
	expect(run?.inputSchema.required).toEqual(['project', 'flow']);
	expect(run?.annotations?.readOnlyHint).toBe(false);
	expect(listed.find((tool) => tool.name === 'get_job')?.annotations?.readOnlyHint).toBe(true);
	// a flow is given as data, with the schema of the flow files
	expect(JSON.stringify(listed.find((tool) => tool.name === 'save_draft')?.inputSchema)).toContain('"checks"');
});

test('a call goes to the API with the token, and the answer comes back as JSON', async () => {
	const seen: { url: string; authorization: string | null }[] = [];
	const client = await connected(async (url, init) => {
		seen.push({ url, authorization: new Headers(init?.headers).get('authorization') });
		return json([{ id: 'p1', name: 'shop', path: '/work/shop', createdAt: '2026-01-01T00:00:00.000Z' }]);
	}, 'secret');
	const result = await client.callTool({ name: 'list_projects', arguments: {} });
	expect(JSON.parse(textOf(result))[0].name).toBe('shop');
	expect(seen).toEqual([{ url: 'http://qa-gard.test/api/projects', authorization: 'Bearer secret' }]);
});

test('a refusal, a server that is not there and a wrong input are errors the model can read', async () => {
	const refused = await connected(async () => json({ code: 'flow_not_found', detail: "shop has no flow 'pay'" }, 404));
	const id = '0b0e7a52-6c1f-4e0a-9d39-0d2f3b6f8a11';
	const result = await refused.callTool({ name: 'run_flow', arguments: { project: id, flow: 'pay' } });
	expect(result.isError).toBe(true);
	expect(textOf(result)).toBe("flow_not_found: shop has no flow 'pay'");

	const down = await connected(async () => {
		throw new Error('connect ECONNREFUSED');
	});
	const unreachable = await down.callTool({ name: 'status', arguments: {} });
	expect(unreachable.isError).toBe(true);
	expect(textOf(unreachable)).toContain('pnpm start');

	const wrong = await refused.callTool({ name: 'run_flow', arguments: { project: id, flow: 'Not An Id' } });
	expect(wrong.isError).toBe(true);
});

test('a screenshot comes back as a picture', async () => {
	const client = await connected(async () => new Response(new Uint8Array([255, 216, 255]), { status: 200 }));
	const result = await client.callTool({
		name: 'get_screenshot',
		arguments: { job: '0b0e7a52-6c1f-4e0a-9d39-0d2f3b6f8a11', file: 'check-dashboard.jpg' },
	});
	expect(result.content).toEqual([{ type: 'image', data: '/9j/', mimeType: 'image/jpeg' }]);
});

const job = (parts: Partial<Job>): Job => ({
	id: 'j1',
	kind: 'run',
	projectId: 'p1',
	flowId: 'pay',
	flow: {
		id: 'pay',
		title: 'Pay',
		goal: 'Pay for the cart',
		needs: [],
		steps: [{ id: 'pay', do: 'Press Pay' }],
		checks: [{ id: 'paid', expect: 'The order is paid' }],
		never: [{ id: 'twice', expect: 'The card is charged twice' }],
	},
	draft: false,
	variantId: null,
	device: 'desktop',
	status: 'failed',
	executor: 'claude',
	createdAt: '2026-01-01T00:00:00.000Z',
	finishedAt: '2026-01-01T00:00:12.340Z',
	...parts,
});
const events = (list: Record<string, unknown>[]) =>
	list.map((data, index) => ({ ...data, seq: index + 1, at: '2026-01-01T00:00:01.000Z' })) as JobEvent[];

test('a report says what each kind of check found, in English, with the cost', () => {
	const report = jobReport(
		job({}),
		events([
			{ type: 'status', status: 'running' },
			{ type: 'step', stepId: 'pay', state: 'done', screenshot: 'step-pay.jpg' },
			{ type: 'usage', model: 'claude-sonnet-5-6', inputTokens: 50_000, outputTokens: 0 },
			{ type: 'check', checkId: 'paid', passed: true, evidence: 'Order 12 says paid' },
			{ type: 'check', checkId: 'twice', kind: 'never', passed: false, evidence: 'Two charges are listed' },
			{
				type: 'check',
				checkId: 'no-server-error',
				kind: 'oracle',
				passed: false,
				evidence: { code: 'unexpected', params: { detail: 'POST /pay 500' } },
			},
			{ type: 'status', status: 'failed' },
		]),
	);
	expect(report).toMatchObject({ status: 'failed', finished: true, cost: 0.1, seconds: 12.3 });
	expect(report.steps).toEqual([{ id: 'pay', do: 'Press Pay', state: 'done', screenshot: 'step-pay.jpg' }]);
	expect(report.checks?.[1]).toEqual({
		id: 'twice',
		kind: 'never',
		expect: 'The card is charged twice',
		passed: false,
		evidence: 'Two charges are listed',
	});
	expect(report.checks?.[2]).toMatchObject({ id: 'no-server-error', kind: 'oracle', passed: false });
	expect(report.checks?.[2]?.evidence).toContain('POST /pay 500');
	expect(report.outcome).toBeUndefined();
});

test('a break attempt has an outcome: held, broke, or stuck when it could not be carried out', () => {
	const attempt = (status: Job['status'], list: Record<string, unknown>[]) =>
		jobReport(job({ variantId: 'double-submit', status }), events(list)).outcome;
	expect(attempt('passed', [])).toBe('held');
	expect(
		attempt('failed', [{ type: 'check', checkId: 'twice', kind: 'never', passed: false, evidence: 'Two charges' }]),
	).toBe('broke');
	expect(attempt('failed', [{ type: 'step', stepId: 'pay', state: 'failed', note: 'No Pay button' }])).toBe('stuck');
	expect(attempt('error', [])).toBeUndefined();
});

test('a job with no verdict says why, and one that is going says how to go on', () => {
	const error = jobReport(
		job({ status: 'error' }),
		events([
			{
				type: 'status',
				status: 'error',
				reason: { code: 'app_unreachable', params: { url: 'http://localhost:4000' } },
			},
		]),
	);
	expect(error.reason).toContain('http://localhost:4000');

	const running = jobReport(
		job({ status: 'running', finishedAt: null }),
		events([{ type: 'status', status: 'running' }]),
	);
	expect(running).toMatchObject({ finished: false });
	expect(running.next).toContain("wait_for_job with job 'j1'");
});

test('a suite report counts what passed, failed and has no verdict, and says why a flow was skipped', () => {
	const suite = {
		id: 's1',
		projectId: 'p1',
		flows: ['pay', 'refund', 'admin', 'later'],
		jobs: { pay: 'j1', refund: 'j2' },
		skipped: { admin: "There is no test account for the role 'admin'" },
		finished: false,
		kind: 'flows' as const,
		createdAt: '2026-12-24T10:00:00.000Z',
		paused: false,
		limit: null,
		spent: 0,
		ended: null,
	};
	const reports = new Map([
		['pay', jobReport(job({ status: 'passed' }), events([{ type: 'status', status: 'passed' }]))],
		[
			'refund',
			jobReport(
				job({ id: 'j2', flowId: 'refund' }),
				events([
					{ type: 'step', stepId: 'pay', state: 'failed', note: 'No Refund button', screenshot: 'step-pay.jpg' },
					{ type: 'status', status: 'failed' },
				]),
			),
		],
	]);
	const report = suiteReport(suite, reports);
	expect(report.counts).toEqual({ passed: 1, failed: 1, noVerdict: 1, unfinished: 1 });
	expect(report.allPassed).toBe(false);
	expect(report.runs[1]).toEqual({
		flow: 'refund',
		job: 'j2',
		status: 'failed',
		stoppedAt: { step: 'pay', note: 'No Refund button', screenshot: 'step-pay.jpg' },
	});
	expect(report.runs[2]).toEqual({
		flow: 'admin',
		status: 'skipped',
		reason: "There is no test account for the role 'admin'",
	});
	expect(report.runs[3]).toEqual({ flow: 'later', status: 'waiting' });
	expect(report.next).toContain("wait_for_suite with suite 's1'");

	const paused = suiteReport({ ...suite, paused: true }, reports);
	expect(paused).toMatchObject({ paused: true });
	expect(paused.next).toContain("resume_suite with suite 's1'");
	const reason = { code: 'limit_reached', params: { limit: '1.00', spent: '1.20' } } as const;
	expect(
		suiteReport({ ...suite, finished: true, ended: 'limit', limit: 1, spent: 1.2, reason }, reports),
	).toMatchObject({
		ended: 'limit',
		reason: 'Stopped at the spending limit of $1.00: $1.20 was spent.',
		limit: 1,
		spent: 1.2,
	});
	expect(suiteReport({ ...suite, finished: true }, reports).runs[3]?.status).toBe('not run');
	expect(suiteReport({ ...suite, flows: ['pay'], finished: true }, reports)).toMatchObject({
		allPassed: true,
		cost: 0,
	});
});

test('run_breaks reports every attempt with its outcome, and one that could not be made is no verdict', async () => {
	const id = '6f9619ff-8b86-4d01-b42d-00cf4fc964ff';
	const client = await connected(async (url) => {
		if (url.endsWith('/breaks/runs')) return json({ started: 1, first: null, set: 's1' }, 201);
		if (url.endsWith('/suites/s1')) {
			return json({ id: 's1', projectId: id, flows: ['twice'], jobs: { twice: 'j1' }, skipped: {}, finished: true });
		}
		return json({
			job: job({ variantId: 'twice', status: 'failed' }),
			events: events([{ type: 'step', stepId: 'pay', state: 'failed', note: 'No Pay button' }]),
		});
	});
	const result = await client.callTool({ name: 'run_breaks', arguments: { project: id, flow: 'pay' } });
	expect(JSON.parse(textOf(result))).toMatchObject({
		started: 1,
		finished: true,
		counts: { passed: 0, failed: 0, noVerdict: 1 },
		runs: [{ flow: 'twice', outcome: 'stuck', stoppedAt: { step: 'pay' } }],
	});
});

const shop = '0b0e7a52-6c1f-4e0a-9d39-0d2f3b6f8a01';
const blog = '0b0e7a52-6c1f-4e0a-9d39-0d2f3b6f8a02';
const group = (id: string, name: string, projectName: string, branch = 'main') => ({
	id: `0b0e7a52-6c1f-4e0a-9d39-0d2f3b6f8a${id}`,
	name,
	projectName,
	branch,
	state: 'idle',
	commit: 'abc123',
	flows: 1,
	limit: null,
	prepare: null,
	suite: null,
});
const groups = [group('11', 'nightly', 'shop'), group('12', 'nightly', 'blog'), group('13', 'release', 'shop', 'v2')];

test('a flow group is named by its id, its name when only one has it, or project/group', async () => {
	const asked: string[] = [];
	const client = await connected(async (url) => {
		const path = new URL(url).pathname;
		if (path === '/api/projects') {
			return json([
				{ id: shop, name: 'shop', path: '/data/repos/1', url: 'https://git.test/shop.git' },
				{ id: blog, name: 'blog', path: '/data/repos/2', url: 'https://git.test/blog.git' },
			]);
		}
		if (path === '/api/groups') return json(groups);
		asked.push(path);
		return json({ files: { flows: [{ id: 'pay' }], drafts: [] } });
	});
	const read = (project: string) => client.callTool({ name: 'get_flow', arguments: { project, flow: 'pay' } });

	for (const ref of ['release', 'blog/nightly', groups[0]?.id ?? '', 'shop']) {
		expect((await read(ref)).isError).toBeFalsy();
	}
	expect(asked).toEqual([groups[2]?.id, groups[1]?.id, groups[0]?.id, shop].map((id) => `/api/projects/${id}`));

	const ambiguous = await read('nightly');
	expect(ambiguous.isError).toBe(true);
	expect(textOf(ambiguous)).toContain('shop/nightly, branch main');
	expect(textOf(ambiguous)).toContain('blog/nightly, branch main');
	expect(textOf(await read('gone'))).toContain('no project or flow group');

	const listed = await client.callTool({ name: 'list_groups', arguments: {} });
	expect(JSON.parse(textOf(listed))[2]).toMatchObject({
		name: 'release',
		project: 'shop',
		branch: 'v2',
		state: 'idle',
		latestSuite: null,
	});
});

test('a set that is still bringing the checkout up to date says so', async () => {
	const set = '0b0e7a52-6c1f-4e0a-9d39-0d2f3b6f8a21';
	const prepare = '0b0e7a52-6c1f-4e0a-9d39-0d2f3b6f8a22';
	const client = await connected(async (url) => {
		if (new URL(url).pathname.startsWith('/api/jobs/')) {
			return json({ job: job({ id: prepare, kind: 'prepare', status: 'running' }), events: [] });
		}
		return json({
			id: set,
			projectId: shop,
			kind: 'flows',
			prepare,
			flows: [],
			jobs: {},
			skipped: {},
			finished: false,
			paused: false,
			limit: null,
			spent: 0,
			ended: null,
		});
	});
	const result = await client.callTool({ name: 'wait_for_suite', arguments: { project: shop, suite: set, wait: 0 } });
	expect(JSON.parse(textOf(result))).toMatchObject({ preparing: prepare, finished: false, runs: [] });
});

test('a call the server never answers ends, and a name is not read as a folder', async () => {
	const hung = createClient({
		url: 'http://qa-gard.test',
		timeout: 20,
		fetch: (_input, init) =>
			new Promise((_resolve, reject) => {
				init?.signal?.addEventListener('abort', () => reject(init.signal?.reason));
			}),
	});
	await expect(hung.status()).rejects.toMatchObject({ code: 'unreachable' });

	// a project whose folder is where this process runs is not what the name of another means
	const asked: string[] = [];
	const client = createClient({
		url: 'http://qa-gard.test',
		fetch: async (input) => {
			asked.push(new URL(input).pathname);
			if (input.endsWith('/api/projects')) {
				return Response.json([{ id: 'here', name: 'other', path: process.cwd() }]);
			}
			if (input.endsWith('/api/groups')) return Response.json([]);
			return Response.json({ total: 1.5, today: 0, days: [] });
		},
	});
	const spend = tools.find((tool) => tool.name === 'get_spend');
	await expect(spend?.run({ project: '.' }, { client })).rejects.toMatchObject({ code: 'project_not_found' });
	expect(await spend?.run({ project: 'other' }, { client })).toEqual({ total: 1.5, today: 0, days: [] });
	expect(asked.at(-1)).toBe('/api/projects/here/spend');
});
