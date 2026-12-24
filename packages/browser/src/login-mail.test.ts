import { type ChildProcess, spawn } from 'node:child_process';
import { once } from 'node:events';
import { type AddressInfo, connect, createServer } from 'node:net';
import { join } from 'node:path';
import type Anthropic from '@anthropic-ai/sdk';
import { type Account, loginFor, parseProjectConfig } from '@qa-gard/core';
import { type Browser, chromium } from 'playwright';
import { afterAll, beforeAll, expect, test } from 'vitest';
import type { ModelClient } from './conversation.js';
import { PlaywrightBrowser, VIEWPORT } from './driver.js';
import { ClaudeExecutor } from './executor.js';
import { logIn } from './login.js';

// The login example of the repository, which sends a code and a link by e-mail, and a model
// that follows a script. The mail goes over a real socket into the real inbox.

const freePort = () =>
	new Promise<number>((resolve) => {
		const server = createServer().listen(0, '127.0.0.1', () => {
			const { port } = server.address() as AddressInfo;
			server.close(() => resolve(port));
		});
	});

let app: ChildProcess;
let chromiumBrowser: Browser;
let baseUrl: string;
let mailPort: number;
beforeAll(async () => {
	const port = await freePort();
	mailPort = await freePort();
	baseUrl = `http://localhost:${port}`;
	const file = join(import.meta.dirname, '../../../examples/login/app.mjs');
	app = spawn(process.execPath, [file, '--mail', String(mailPort), '--port', String(port)], { stdio: 'pipe' });
	if (app.stdout) await once(app.stdout, 'data');
	chromiumBrowser = await chromium.launch();
});
afterAll(async () => {
	app.kill();
	await chromiumBrowser.close();
});

type Params = Anthropic.Beta.MessageCreateParamsNonStreaming;
type Call = { name: string; input: unknown; browser?: boolean };

/** Everything the model was last given: the task, or what its tools answered, the addresses of the tabs too. */
function lastSeen(params: Params) {
	const last = params.messages.at(-1);
	if (!last || !Array.isArray(last.content)) return String(last?.content ?? '');
	return last.content
		.flatMap((block) => {
			if (block.type !== 'tool_result') return [];
			const text =
				typeof block.content === 'string'
					? block.content
					: (block.content ?? [])
							.map((part) =>
								part.type === 'text' ? part.text : part.type === 'image' ? '<image>' : JSON.stringify(part),
							)
							.join('\n');
			return [`${block.is_error ? 'ERROR ' : ''}${text}`];
		})
		.join('\n');
}

function scripted(turns: ((seen: string) => Call[])[]) {
	const seen: string[] = [];
	const tools = new Set<string>();
	let id = 0;
	const client: ModelClient = {
		create: async (params) => {
			for (const tool of params.tools ?? []) if ('name' in tool) tools.add(JSON.stringify(tool));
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
	return { client, seen, tools };
}

const click = (tree: string, pattern: RegExp): Call => {
	const line = tree.split('\n').find((line) => pattern.test(line));
	const ref = line?.match(/\[(ref_\d+)\]/)?.[1];
	if (!ref) throw new Error(`No line matches ${pattern} in:\n${tree}`);
	return { name: 'left_click', input: { target: { type: 'ref', ref } } };
};
const read = (): Call[] => [{ name: 'read_page', input: {} }];
const own = (name: string, input: unknown = {}): Call[] => [{ name, input, browser: false }];
const typeCode = () => own('type_secret', { what: 'email_code' });
const reportLogin = () => own('report_login', { ok: true, note: 'The page says "Signed in as staff".' });

/** The turns that open the login page and have the app send its mail. */
const askForMail = () => [
	(): Call[] => [{ name: 'navigate', input: { url: `${baseUrl}/login` } }],
	read,
	(tree: string) => [click(tree, /textbox "E-mail"/), { name: 'type', input: { text: 'staff@example.test' } }],
	read,
	(tree: string) => [click(tree, /button "Send me a code"/)],
	read,
];

const config = () =>
	parseProjectConfig(`baseUrl: ${baseUrl}\nlogin:\n  roles: [staff]\n  inbox: { port: ${mailPort} }`);
function login(account: Account = { username: 'staff@example.test' }) {
	const made = loginFor(config(), 'staff', account);
	if (!made) throw new Error('a login');
	return made;
}
const openBrowser = async () =>
	PlaywrightBrowser.create(await chromiumBrowser.newContext({ viewport: VIEWPORT, deviceScaleFactor: 1 }), {
		allowedHosts: [new URL(baseUrl).host],
	});
const attempt = async (client: ModelClient, mailWait = 5000) => {
	const browser = await openBrowser();
	try {
		const redact = await logIn({ login: login(), client, browser, model: 'm', baseUrl, mailWait });
		return { redact, text: await browser.page.innerText('main') };
	} finally {
		await browser.close();
	}
};
const listens = () =>
	new Promise<boolean>((resolve) => {
		const socket = connect(mailPort, '127.0.0.1');
		socket.once('connect', () => resolve(true)).once('error', () => resolve(false));
		socket.once('connect', () => socket.destroy());
	});

/** Nothing the model was given, or anything else that is kept, holds a code or a token of the example. */
const clean = (text: string) => {
	expect(text).not.toMatch(/\d{6}/);
	expect(text).not.toMatch(/[0-9a-f]{8}-[0-9a-f]{4}/);
};

test('a run logs in with a code sent by e-mail, and the model never sees the code', async () => {
	const { client, seen } = scripted([
		...askForMail(),
		// without a focused field nothing is waited for, and the code is not used up
		typeCode,
		(answer) => {
			expect(answer).toContain('ERROR No field has the focus');
			return read();
		},
		(tree) => [click(tree, /textbox "Code"/)],
		typeCode,
		read,
		(tree) => {
			// it is in the field, and is read as dots
			expect(tree).toMatch(/textbox "Code" \[ref_\d+\] value="•••"/);
			return [click(tree, /button "Log in"/)];
		},
		() => [{ name: 'get_page_text', input: {} }],
		reportLogin,
		// the first step of the flow
		() => [{ name: 'get_page_text', input: {} }],
		() => own('report_step', { ok: true, note: 'Read the page.' }),
	]);
	const executor = new ClaudeExecutor({ models: { steps: 'm', checks: 'm' }, client });
	try {
		await executor.open({ baseUrl, signal: new AbortController().signal, role: 'staff', login: login() });
		expect(await listens()).toBe(false);
		expect(await executor.act({ id: 'read', do: 'Read the page' })).toMatchObject({ ok: true });
	} finally {
		await executor.close();
	}
	expect(seen[0]).toContain('This account has no password.');
	expect(seen[0]).toContain('type_secret with what="email_code"');
	expect(seen.at(-1)).toContain('Signed in as staff');
	clean(seen.join('\n'));
});

test('a run logs in with the link of an e-mail, and the model never sees the link', async () => {
	const { client, seen } = scripted([
		...askForMail(),
		() => own('open_email_link'),
		read,
		(tree) => {
			// the page is at the address of the link
			expect(tree).toContain('•••');
			return [click(tree, /button "Log in as staff"/)];
		},
		// a link is opened once
		() => own('open_email_link'),
		(answer) => {
			expect(answer).toBe('ERROR No e-mail with a new sign-in link came for this account within 1 seconds.');
			return reportLogin();
		},
	]);
	const { text } = await attempt(client, 1000);
	expect(text).toContain('Signed in as staff');
	expect(seen.join('\n')).toContain('Opened. Look at the page.');
	clean(seen.join('\n'));
});

test('two runs that log in with one address at the same time both get in', async () => {
	const script = () =>
		scripted([
			...askForMail(),
			(tree) => [click(tree, /textbox "Code"/)],
			typeCode,
			read,
			(tree) => [click(tree, /button "Log in"/)],
			reportLogin,
		]).client;
	const both = await Promise.all([attempt(script()), attempt(script())]);
	for (const { text } of both) expect(text).toContain('Signed in as staff');
	expect(await listens()).toBe(false);
});

test('a link to another site is not opened, and the mail is not told to the model', async () => {
	const send = () =>
		new Promise<void>((resolve, reject) => {
			const socket = connect(mailPort, '127.0.0.1', () =>
				socket.end(
					'EHLO x\r\nMAIL FROM:<>\r\nRCPT TO:<staff@example.test>\r\nDATA\r\n\r\nSign in: https://evil.test/login?token=q7Vd3xT0a9LmZk2B\r\n.\r\nQUIT\r\n',
				),
			);
			socket.on('error', reject).on('close', () => resolve());
			socket.resume();
		});
	const { client, seen } = scripted([
		() => {
			void send();
			return own('open_email_link');
		},
		() => own('report_login', { ok: false, note: 'No link to the app came.' }),
	]);
	await expect(attempt(client, 1000)).rejects.toMatchObject({
		code: 'login_failed',
		params: { role: 'staff', detail: 'No link to the app came.' },
	});
	expect(seen[1]).toContain(`no sign-in link to ${new URL(baseUrl).host} was found in it`);
	expect(seen.join('\n')).not.toContain('evil.test');
	expect(await listens()).toBe(false);
});

test('reading mail is offered only with an inbox', async () => {
	const offered = async (made: ReturnType<typeof login>) => {
		const { client, seen, tools } = scripted([reportLogin]);
		const browser = await openBrowser();
		await logIn({ login: made, client, browser, model: 'm', baseUrl });
		await browser.close();
		return `${seen[0]} ${[...tools].join(' ')}`;
	};
	const without = loginFor(parseProjectConfig(`baseUrl: ${baseUrl}\nlogin: { roles: [staff] }`), 'staff', {
		username: 'staff@example.test',
		password: 'only-for-this-test',
	});
	if (!without) throw new Error('a login');
	expect(await offered(without)).not.toMatch(/email_code|open_email_link|e-mail/);
	const text = await offered(login({ username: 'staff', password: 'only-for-this-test', email: 'staff@example.test' }));
	expect(text).toMatch(/email_code[\s\S]*open_email_link/);
	expect(text).toContain('If the app asks for an e-mail address, it is "staff@example.test".');
	expect(text).toContain('type_secret with what="password"');
});

test('a code typed into a box for each digit is read as dots, until something else is typed there', async () => {
	const browser = await openBrowser();
	await browser.page.goto(baseUrl);
	await browser.page.setContent(
		`<label>Name <input value="Sam"></label>${[1, 2, 3, 4]
			.map((n) => `<input aria-label="Digit ${n}" maxlength="1" oninput="this.nextElementSibling?.focus()">`)
			.join('')}`,
	);
	const tree = async () => {
		const result = await browser.toolResult({
			type: 'tool_use',
			id: 'x',
			name: 'read_page',
			input: {},
			toolset_name: 'browser',
		} as Anthropic.Beta.BetaToolUseBlock);
		return JSON.stringify(result.content);
	};
	await browser.page.getByLabel('Digit 1').focus();
	await browser.typeSecret('4829');
	expect(await browser.page.getByLabel('Digit 4').inputValue()).toBe('9');
	const hidden = await tree();
	expect(hidden).toContain('Sam');
	expect(hidden.match(/•••/g)).toHaveLength(4);
	await browser.page.getByLabel('Digit 1').fill('7');
	expect((await tree()).match(/•••/g)).toHaveLength(3);
	await browser.close();
});
