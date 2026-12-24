import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import type Anthropic from '@anthropic-ai/sdk';
import { KeptSessions, loginFor, parseProjectConfig } from '@qa-gard/core';
import { afterAll, beforeAll, expect, test } from 'vitest';
import type { ModelClient } from './conversation.js';
import { ClaudeExecutor } from './executor.js';

// a test account that exists only in this file
const account = { username: 'admin', password: 'only-for-this-test-3K' };

/** An app with sessions in a cookie, which it can be made to forget. */
let sessions = new Set<string>();
let logins = 0;
let server: Server;
let baseUrl: string;
beforeAll(async () => {
	server = createServer((request, response) => {
		const html = (body: string) => response.setHeader('content-type', 'text/html').end(body);
		const session = /session=(\w+)/.exec(request.headers.cookie ?? '')?.[1] ?? '';
		if (request.method === 'POST') {
			let body = '';
			request.on('data', (chunk) => (body += chunk));
			request.on('end', () => {
				const sent = new URLSearchParams(body);
				if (sent.get('username') !== account.username || sent.get('password') !== account.password) {
					return html('<title>Log in</title><main><p>Wrong user name or password.</p></main>');
				}
				const id = `s${++logins}`;
				sessions.add(id);
				response.writeHead(303, { 'set-cookie': `session=${id}; Path=/; HttpOnly`, location: '/' }).end();
			});
			return;
		}
		if (request.url === '/login') {
			return html(
				'<title>Log in</title><main><form method="post" action="/login"><label>User name <input name="username"></label><label>Password <input name="password" type="password"></label><button type="submit">Log in</button></form></main>',
			);
		}
		html(
			sessions.has(session)
				? '<title>Home</title><main><h1>Signed in as admin</h1></main>'
				: '<title>Home</title><main><h1>Welcome</h1><a href="/login">Log in</a></main>',
		);
	});
	await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
	baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
afterAll(() => server.close());

type Params = Anthropic.Beta.MessageCreateParamsNonStreaming;
type Call = { name: string; input: unknown; browser?: boolean };

/** The task, or the text of the tool results the model was last given. */
function lastSeen(params: Params) {
	const last = params.messages.at(-1);
	if (!last || !Array.isArray(last.content)) return String(last?.content ?? '');
	const texts: string[] = [];
	for (const block of last.content) {
		if (block.type === 'text') texts.push(block.text);
		if (block.type !== 'tool_result' || !Array.isArray(block.content)) continue;
		for (const part of block.content) if (part.type === 'text') texts.push(part.text);
	}
	return texts.join('\n');
}

/** A model that looks first, and logs in only when the page does not show it is logged in. */
function tester() {
	const tasks: string[] = [];
	let plan: ((seen: string) => Call[])[] = [];
	let id = 0;
	const ref = (tree: string, pattern: RegExp) =>
		tree
			.split('\n')
			.find((line) => pattern.test(line))
			?.match(/\[(ref_\d+)\]/)?.[1] ?? '';
	let tree = '';
	const logIn: ((seen: string) => Call[])[] = [
		() => [{ name: 'navigate', input: { url: `${baseUrl}/login` } }],
		() => [{ name: 'read_page', input: {} }],
		(seen) => {
			tree = seen;
			return [
				{ name: 'form_input', input: { target: { type: 'ref', ref: ref(tree, /"User name"/) }, value: 'admin' } },
				{ name: 'left_click', input: { target: { type: 'ref', ref: ref(tree, /textbox "Password"/) } } },
			];
		},
		() => [{ name: 'type_secret', browser: false, input: { what: 'password' } }],
		() => [{ name: 'left_click', input: { target: { type: 'ref', ref: ref(tree, /button "Log in"/) } } }],
		() => [{ name: 'get_page_text', input: {} }],
	];
	const client: ModelClient = {
		create: async (params) => {
			const seen = lastSeen(params);
			let calls: Call[];
			if (params.messages.length === 1) {
				tasks.push(seen);
				plan = [];
				calls = seen.includes('report_step')
					? [{ name: 'report_step', browser: false, input: { ok: true, note: 'Done.' } }]
					: [{ name: 'get_page_text', input: {} }];
			} else if (seen.includes('Signed in as admin')) {
				calls = [{ name: 'report_login', browser: false, input: { ok: true, note: 'Signed in as admin.' } }];
			} else {
				if (!plan.length && seen.includes('Welcome')) plan = [...logIn];
				const next = plan.shift();
				if (!next) throw new Error(`The tester does not know what to do with: ${seen}`);
				calls = next(seen);
			}
			return {
				content: calls.map((call) => ({
					type: 'tool_use',
					id: `call_${++id}`,
					name: call.name,
					input: call.input,
					...(call.browser === false ? {} : { toolset_name: 'browser' }),
				})) as Anthropic.Beta.BetaMessage['content'],
				usage: { input_tokens: 1, output_tokens: 1 } as Anthropic.Beta.BetaMessage['usage'],
			};
		},
	};
	return { client, tasks };
}

test('a kept login spares the next run of the set its login, and a session that is gone is made anew', async () => {
	const config = parseProjectConfig(`baseUrl: ${baseUrl}\nlogin:\n  roles: [admin]\n  keep: true\n`);
	const login = loginFor(config, 'admin', account);
	if (!login) throw new Error('a login');
	const kept = new KeptSessions();
	const { client, tasks } = tester();
	const run = async (session = kept.of('admin')) => {
		tasks.length = 0;
		const executor = new ClaudeExecutor({ models: { steps: 'm', checks: 'm' }, client });
		try {
			await executor.open({ baseUrl, signal: new AbortController().signal, role: 'admin', login, session });
			await executor.act({ id: 'read', do: 'Read the page' });
		} finally {
			await executor.close();
		}
		return tasks[0] ?? '';
	};

	// the first run of the set logs in, and leaves its session
	expect(await run()).not.toContain('session of an earlier login');
	expect(logins).toBe(1);
	expect(JSON.stringify(kept.of('admin').state)).toContain('"session"');

	// the second starts with it: it looks, and does not log in
	expect(await run()).toContain('This browser starts with the session of an earlier login');
	expect(logins).toBe(1);

	// another role, or another screen, has a session of its own
	expect(kept.of('member').state).toBeNull();
	expect(kept.of('admin', 'phone').state).toBeNull();

	// the app forgot the session (a reset of the data, or a flow that logged out): the run logs in again
	sessions = new Set();
	await run();
	expect(logins).toBe(2);
	await run();
	expect(logins).toBe(2);
});
