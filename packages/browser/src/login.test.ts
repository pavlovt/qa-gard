import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import type Anthropic from '@anthropic-ai/sdk';
import { loginFor, parseProjectConfig, totp } from '@qa-gard/core';
import { afterAll, beforeAll, expect, test } from 'vitest';
import type { ModelClient } from './conversation.js';
import { ClaudeExecutor } from './executor.js';

// a test account that exists only in this file
const account = { username: 'admin', password: 'only-for-this-test-7Q', totp: 'JBSWY3DPEHPK3PXP' };

const form = `<!doctype html><title>Log in</title><main><h1>Log in</h1>
<form method="post" action="/login">
  <label>User name <input name="username"></label>
  <label>Password <input name="password" type="password"></label>
  <label>One-time code <input name="code" inputmode="numeric"></label>
  <button type="submit">Log in</button>
</form></main>`;

let server: Server;
let baseUrl: string;
beforeAll(async () => {
	server = createServer((request, response) => {
		const html = (body: string) => response.setHeader('content-type', 'text/html').end(body);
		if (request.method === 'POST') {
			let body = '';
			request.on('data', (chunk) => (body += chunk));
			request.on('end', () => {
				const sent = new URLSearchParams(body);
				const codes = [-30_000, 0, 30_000].map((shift) => totp(account.totp, Date.now() + shift));
				const ok =
					sent.get('username') === account.username &&
					sent.get('password') === account.password &&
					codes.includes(sent.get('code') ?? '');
				// an app that is careless with what it was sent: it shows the password and the code back
				html(
					ok
						? `<title>Home</title><main><h1>Signed in as admin</h1><p>You typed ${sent.get('password')} and ${sent.get('code')}.</p></main>`
						: '<title>Log in</title><main><p>Wrong user name, password or code.</p></main>',
				);
			});
			return;
		}
		html(request.url === '/login' ? form : '<title>Home</title><main><a href="/login">Log in</a></main>');
	});
	await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
	baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
afterAll(() => server.close());

type Params = Anthropic.Beta.MessageCreateParamsNonStreaming;
type Call = { name: string; input: unknown; browser?: boolean };

/** The text of the tool results the model was last given, or of the task. */
function lastSeen(params: Params) {
	const last = params.messages.at(-1);
	if (!last || !Array.isArray(last.content)) return String(last?.content ?? '');
	return last.content
		.flatMap((block) => {
			if (!('type' in block) || block.type !== 'tool_result') return [];
			const text =
				typeof block.content === 'string'
					? block.content
					: (block.content ?? []).map((part) => (part.type === 'text' ? part.text : `<${part.type}>`)).join('\n');
			return [`${block.is_error ? 'ERROR ' : ''}${text}`];
		})
		.join('\n');
}

function scripted(turns: ((seen: string) => Call[])[]) {
	const seen: string[] = [];
	let id = 0;
	const client: ModelClient = {
		create: async (params) => {
			const text = lastSeen(params);
			seen.push(text);
			const turn = turns.shift();
			if (!turn) throw new Error('The script has no more turns');
			return {
				content: turn(text).map((call) => ({
					type: 'tool_use',
					id: `call_${++id}`,
					name: call.name,
					input: call.input,
					...(call.browser === false ? {} : { toolset_name: 'browser' }),
				})) as Anthropic.Beta.BetaMessage['content'],
				usage: { input_tokens: 10, output_tokens: 5 } as Anthropic.Beta.BetaMessage['usage'],
			};
		},
	};
	return { client, seen };
}

const refOf = (tree: string, pattern: RegExp) => {
	const ref = tree
		.split('\n')
		.find((line) => pattern.test(line))
		?.match(/\[(ref_\d+)\]/)?.[1];
	if (!ref) throw new Error(`No line matches ${pattern} in:\n${tree}`);
	return ref;
};
const click = (tree: string, pattern: RegExp): Call => ({
	name: 'left_click',
	input: { target: { type: 'ref', ref: refOf(tree, pattern) } },
});
const secret = (what: string): Call => ({ name: 'type_secret', browser: false, input: { what } });

const config = parseProjectConfig(
	'baseUrl: http://x.test\nlogin:\n  roles: [admin]\n  hint: The code field is the third one.',
);

test('a run logs in with the account of its role, and the model never sees the password or the code', async () => {
	let tree = '';
	const { client, seen } = scripted([
		() => [{ name: 'navigate', input: { url: `${baseUrl}/login` } }],
		() => [{ name: 'read_page', input: {} }],
		(page) => {
			tree = page;
			return [
				{
					name: 'form_input',
					input: { target: { type: 'ref', ref: refOf(tree, /textbox "User name"/) }, value: 'admin' },
				},
				click(tree, /textbox "User name"/),
			];
		},
		// a password is typed only into a password field
		() => [secret('password')],
		() => [click(tree, /"Password"/)],
		() => [secret('password')],
		() => [{ name: 'read_page', input: {} }],
		() => [click(tree, /"One-time code"/)],
		() => [secret('totp')],
		() => [click(tree, /button "Log in"/)],
		() => [{ name: 'get_page_text', input: {} }],
		() => [{ name: 'report_login', browser: false, input: { ok: true, note: 'The page says "Signed in as admin".' } }],
		// the first step of the flow
		() => [{ name: 'get_page_text', input: {} }],
		() => [{ name: 'report_step', browser: false, input: { ok: true, note: 'Read the page.' } }],
	]);
	const executor = new ClaudeExecutor({ models: { steps: 'm', checks: 'm' }, client });
	const login = loginFor(config, 'admin', account);
	if (!login) throw new Error('a login');

	try {
		await executor.open({ baseUrl, signal: new AbortController().signal, role: 'admin', login });
		await executor.act({ id: 'read', do: 'Read the page' });
	} finally {
		await executor.close();
	}

	// the task names the account and the hint, and nothing secret
	expect(seen[0]).toContain('Type the user name "admin"');
	expect(seen[0]).toContain('The code field is the third one.');
	expect(seen[4]).toContain('ERROR The focused field is not a password field');
	expect(seen[6]).toContain('Typed.');
	// the page shows that there is a password, not what it is
	expect(seen[7]).toContain('•••');
	expect(seen[9]).toContain('Typed.');
	// the app showed the password and the code back, and the model was given neither
	expect(seen[11]).toContain('Signed in as admin');
	expect(seen[11]).toContain('You typed ••• and •••.');
	// ... nor later in the run
	expect(seen[12]).toContain('Logged in as the "admin" test account (admin)');
	expect(seen[13]).toContain('You typed ••• and •••.');
	const everything = seen.join('\n');
	expect(everything).not.toContain(account.password);
	expect(everything).not.toContain(account.totp);
	expect(everything).not.toMatch(/You typed .*\d{6}/);
});

test('a login the app refuses ends the run before its first step, with what the app said', async () => {
	const { client } = scripted([
		() => [{ name: 'navigate', input: { url: `${baseUrl}/login` } }],
		() => [
			{
				name: 'report_login',
				browser: false,
				input: { ok: false, note: 'The app said: Wrong user name, password or code.' },
			},
		],
	]);
	const executor = new ClaudeExecutor({ models: { steps: 'm', checks: 'm' }, client });
	const login = loginFor(config, 'admin', { username: 'admin', password: 'wrong-on-purpose' });
	if (!login) throw new Error('a login');
	try {
		await expect(
			executor.open({ baseUrl, signal: new AbortController().signal, role: 'admin', login }),
		).rejects.toMatchObject({
			code: 'login_failed',
			params: { role: 'admin', detail: 'The app said: Wrong user name, password or code.' },
		});
	} finally {
		await executor.close();
	}
});

test('a fact that names the password of the account is given to the model without it', async () => {
	const systems: string[] = [];
	const { client } = scripted([
		() => [{ name: 'report_login', browser: false, input: { ok: true, note: 'In.' } }],
		() => [{ name: 'report_step', browser: false, input: { ok: true, note: 'Done.' } }],
		() => [{ name: 'report_check', browser: false, input: { passed: true, evidence: 'Seen.' } }],
	]);
	const executor = new ClaudeExecutor({
		models: { steps: 'm', checks: 'm' },
		knowledge: [`The demo account is admin / ${account.password}.`],
		client: {
			create: (params) => {
				systems.push(String(params.system));
				return client.create(params);
			},
		},
	});
	const login = loginFor(config, 'admin', account);
	if (!login) throw new Error('a login');
	try {
		await executor.open({ baseUrl, signal: new AbortController().signal, role: 'admin', login });
		await executor.act({ id: 'read', do: 'Read the page' });
		await executor.check({ id: 'in', expect: 'x' });
	} finally {
		await executor.close();
	}
	expect(systems).toHaveLength(3);
	for (const system of systems) {
		expect(system).toContain('The demo account is admin / •••.');
		expect(system).not.toContain(account.password);
	}
});

test('a role the config does not log in for, or one with no account, has no login', () => {
	expect(loginFor(config, 'editor', account)).toBeNull();
	expect(loginFor(config, undefined, account)).toBeNull();
	expect(loginFor(config, 'admin', null)).toBeNull();
	expect(loginFor(parseProjectConfig('baseUrl: http://x.test'), 'admin', account)).toBeNull();
});
