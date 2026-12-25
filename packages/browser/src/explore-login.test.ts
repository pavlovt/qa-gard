import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import type Anthropic from '@anthropic-ai/sdk';
import {
	type Account,
	type JobEventData,
	loginFor,
	parseFlow,
	parseProjectConfig,
	RunControl,
	runTask,
	totp,
} from '@qa-gard/core';
import { afterAll, beforeAll, beforeEach, expect, test } from 'vitest';
import type { ModelClient } from './conversation.js';
import { type ExploreOptions, type ExploreResult, exploreApp } from './explore.js';
import { type HuntResult, huntFlow } from './hunt.js';

// test accounts that exist only in this file
const staff = { username: 'sam', password: 'only for/this-test&7Q', totp: 'JBSWY3DPEHPK3PXP' };
const chief = { username: 'kim', password: 'also-only-for-this-test-2B' };
const accounts: Account[] = [staff, chief];

const text = (value: string) => value.replaceAll('&', '&amp;');
const form = `<title>Log in</title><main><h1>Log in</h1><form method="post" action="/login">
  <label>User name <input name="username"></label>
  <label>Password <input name="password" type="password"></label>
  <label>One-time code <input name="code"></label>
  <button type="submit">Log in</button>
</form></main>`;

let server: Server;
let baseUrl: string;
/** The one-time codes the app was sent, to look for them where they must not be. */
let codes: string[] = [];
/** The user each request for the home page came from, or null for a visitor. */
let homes: (string | null)[] = [];
beforeAll(async () => {
	server = createServer((request, response) => {
		const html = (body: string) => response.setHeader('content-type', 'text/html').end(body);
		const user = request.headers.cookie?.match(/user=(\w+)/)?.[1] ?? null;
		const url = new URL(request.url ?? '/', 'http://x');
		if (request.method === 'POST') {
			let body = '';
			request.on('data', (chunk) => (body += chunk));
			request.on('end', () => {
				const sent = new URLSearchParams(body);
				const found = accounts.find(
					({ username, password }) => username === sent.get('username') && password === sent.get('password'),
				);
				if (!found) return html('<title>Log in</title><main><p>Wrong user name or password.</p></main>');
				codes.push(sent.get('code') ?? '');
				// an app that is careless with what it was sent: it puts it in the address
				response.setHeader('set-cookie', `user=${found.username}`).writeHead(303, { location: `/welcome?${sent}` });
				response.end();
			});
			return;
		}
		if (url.pathname === '/login') return html(form);
		if (url.pathname === '/welcome') {
			// ... in the title, and on the page, with the key of the authenticator
			const { password, code } = Object.fromEntries(url.searchParams);
			return html(
				`<title>Hello ${text(password ?? '')}</title><main><h1>Welcome ${user}</h1><p>You typed ${text(password ?? '')} and ${code}. Your key is jbsw y3dp ehpk 3pxp.</p></main>`,
			);
		}
		homes.push(user);
		html(user ? `<title>Notes</title><main><h1>Notes of ${user}</h1></main>` : '<title>Shop</title><main>Shop</main>');
	});
	await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
	baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
afterAll(() => server.close());
beforeEach(() => {
	codes = [];
	homes = [];
});

type Params = Anthropic.Beta.MessageCreateParamsNonStreaming;
type Call = { name: string; input: unknown; browser?: boolean } | { say: string };
type Turn = Call[] | ((seen: string) => Call[]);

/** A model that follows a script. `sent` is all it was sent, call by call; `seen` the newest message of each. */
function scripted(turns: Turn[]) {
	const sent: string[] = [];
	const seen: string[] = [];
	const systems: string[] = [];
	let id = 0;
	const client: ModelClient = {
		create: async (params: Params) => {
			// the texts as they are, not with their quotes escaped once more
			const texts = (value: unknown): string[] =>
				typeof value === 'string'
					? [value]
					: value && typeof value === 'object'
						? Object.values(value).flatMap((inner) => texts(inner))
						: [];
			sent.push(texts([params.system, params.messages]).join('\n'));
			systems.push(String(params.system));
			const last = texts(params.messages.at(-1)?.content).join('\n');
			seen.push(last);
			const turn = turns.shift();
			if (!turn) throw new Error('The script has no more turns');
			return {
				content: (typeof turn === 'function' ? turn(last) : turn).map((call) => {
					if ('say' in call) return { type: 'text', text: call.say };
					const { browser, ...rest } = call;
					return {
						type: 'tool_use',
						id: `call_${++id}`,
						...rest,
						...(browser ? { toolset_name: 'browser' } : {}),
					};
				}) as Anthropic.Beta.BetaMessage['content'],
				usage: { input_tokens: 10, output_tokens: 5 } as Anthropic.Beta.BetaMessage['usage'],
			};
		},
	};
	return { client, sent, seen, systems };
}

const target = (tree: string, pattern: RegExp) => {
	const ref = tree
		.split('\n')
		.find((line) => pattern.test(line))
		?.match(/\[(ref_\d+)\]/)?.[1];
	if (!ref) throw new Error(`No line matches ${pattern} in:\n${tree}`);
	return { target: { type: 'ref', ref } };
};
const read: Call = { name: 'get_page_text', input: {}, browser: true };
const finish = (summary: string): Call[] => [{ name: 'finish', input: { summary } }];

/** The turns in which the model logs in as this user. */
const loggingIn = (username: string, hasTotp = false): Turn[] => [
	() => [
		{ name: 'navigate', input: { url: `${baseUrl}/login` }, browser: true },
		{ name: 'read_page', input: {}, browser: true },
	],
	(tree) => [
		{ name: 'form_input', input: { ...target(tree, /"User name"/), value: username }, browser: true },
		{ name: 'left_click', input: target(tree, /"Password"/), browser: true },
		{ name: 'type_secret', input: { what: 'password' } },
		...(hasTotp
			? [
					{ name: 'left_click', input: target(tree, /"One-time code"/), browser: true },
					{ name: 'type_secret', input: { what: 'totp' } },
				]
			: []),
		{ name: 'left_click', input: target(tree, /button "Log in"/), browser: true },
		read,
	],
	[{ name: 'report_login', input: { ok: true, note: 'The page welcomes the user.' } }],
];

const config = parseProjectConfig('baseUrl: http://x.test\nlogin:\n  roles: [staff, chief]');
const login = (role: string, account: Account) => {
	const made = loginFor(config, role, account);
	if (!made) throw new Error('a login');
	return made;
};

async function explore(options: Partial<ExploreOptions> & { client: ModelClient }, control = new RunControl()) {
	const events: JobEventData[] = [];
	let result: ExploreResult | undefined;
	const status = await runTask(
		control,
		(event) => events.push(event),
		async (task) => {
			result = await exploreApp({ baseUrl, facts: [], flowIds: [], model: 'm', ...options }, task);
		},
	);
	const logs = events.flatMap((event) =>
		event.type === 'log' && typeof event.message !== 'string' ? [event.message] : [],
	);
	return { status, events, result, logs };
}

const flow = {
	id: 'open-home',
	title: 'Open the home page',
	goal: 'See what there is',
	steps: [{ id: 'open', do: 'Open /' }],
	checks: [{ id: 'there', expect: 'The page has a title' }],
};
/** What the model sends: the flow, and the check behind each thing its goal says. */
const proposed = { ...flow, claims: [{ claim: flow.goal, check: flow.checks[0]?.id }] };
const fact = (id: string, words: string, more = {}): Call => ({
	name: 'record_fact',
	input: { id, topic: 'routes', fact: words, page: '/', ...more },
});

test('after the visitor, each role walks the app logged in, and none of its secrets gets out', async () => {
	const { client, sent, seen, systems } = scripted([
		// the visitor
		[
			fact('home', 'The home page is titled Shop.'),
			// what a person answered stays, for the walks after this one too
			fact('answer-who', 'Nobody uses it.'),
			{ name: 'propose_flow', input: proposed },
			// a visitor's flow has no role, whatever the model says
			{ name: 'propose_flow', input: { ...proposed, id: 'as-visitor', role: 'staff' } },
		],
		finish('Saw the shop.'),
		// staff
		...loggingIn('sam', true),
		[
			read,
			// a visitor saw this, and it is still true for one
			fact('home', 'The home page is titled Notes.'),
			// the scan's fact may be true for a visitor as well, until the model says it is not
			fact('api', 'There is no API.'),
			fact('api', 'There is no API.', { wrongForEveryone: true }),
			// what the model read in a picture is taken out of what is kept
			fact('staff-home', `As staff, the home page shows ${staff.password} and JBSWY3DPEHPK3PXP.`),
			{ name: 'propose_flow', input: proposed },
			{
				name: 'propose_flow',
				input: { ...proposed, id: 'staff-home', role: 'chief', steps: [{ id: 'open', do: `Type ${staff.password}` }] },
			},
			{ say: `I can read ${staff.password}` },
		],
		finish(`Saw the notes and ${staff.password}.`),
		// the chief, in a browser where staff is not logged in
		...loggingIn('kim'),
		[{ name: 'navigate', input: { url: '/' }, browser: true }, fact('staff-home', 'The home page is titled Notes.')],
		[
			{ name: 'navigate', input: { url: `127.0.0.1:${(server.address() as AddressInfo).port}` }, browser: true },
			{ name: 'propose_flow', input: { ...proposed, id: 'chief-home' } },
		],
		finish('Saw the same.'),
	]);
	let usage = 0;
	const { status, events, result, logs } = await explore({
		client,
		facts: [
			{ id: 'api', topic: 'routes', fact: 'The API is at /api.', source: 'file:src/api.ts' },
			{ id: 'answer-who', topic: 'roles', fact: 'Who uses it? The staff.', source: 'answer:who' },
		],
		logins: [login('staff', staff), login('chief', chief)],
		onUsage: () => usage++,
	});

	expect(status).toBe('passed');
	expect(result?.facts).toEqual([
		{ id: 'home', topic: 'routes', fact: 'The home page is titled Shop.', source: 'browser:/' },
		{ id: 'api', topic: 'routes', fact: 'There is no API.', source: 'browser:/ as staff' },
		{
			id: 'staff-home',
			topic: 'routes',
			fact: 'As staff, the home page shows ••• and •••.',
			source: 'browser:/ as staff',
		},
	]);
	expect(result?.flows.map(({ id, role }) => [id, role])).toEqual([
		['open-home', undefined],
		['as-visitor', undefined],
		['staff-home', 'staff'],
		['chief-home', 'chief'],
	]);
	expect(result?.summary).toBe('Saw the shop.\nstaff: Saw the notes and •••.\nchief: Saw the same.');
	expect(logs.filter(({ code }) => code === 'login_done').map(({ params }) => params)).toEqual([
		{ role: 'staff', username: 'sam' },
		{ role: 'chief', username: 'kim' },
	]);
	// every walk starts with nobody signed in
	expect(homes).toEqual([null, null, null, 'kim']);

	// the page staff landed on shows everything it was sent, and the model gets none of it
	expect(seen[4]).toContain('You typed ••• and •••. Your key is •••.');
	expect(seen[4]).toContain('Hello •••');
	expect(seen[4]).toMatch(/welcome\?username=sam&password=•••&code=•••/);
	const answers = seen[6] ?? '';
	expect(answers).toContain('"home" is what a visitor saw');
	expect(answers).toContain('it may be true for a visitor');
	expect(answers).toContain('There is already a flow with the id open-home');
	// a role's walk is told what is known by then, and has the tighter rules
	expect(seen[5]).toContain('home: [routes] The home page is titled Shop. (browser:/)');
	expect(seen[5]).toContain('answer-who: [roles] Who uses it? The staff. (answer:who)');
	expect(seen[5]).toContain('- Open the home page (visitor)');
	expect(systems[0]).not.toContain('Do not log out');
	expect(systems[5]).toContain('logged in as its "staff" test account');
	expect(systems[5]).toContain('Change or delete only what you created yourself');
	expect(systems[5]).toContain('Do not log out');
	expect(seen.join('\n')).toContain('"staff-home" is what the role "staff" saw');
	expect(usage).toBe(sent.length);

	expect(codes[0]).toMatch(/^\d{6}$/);
	// what the model said itself comes back to it in the history, so the pages are what is looked at
	const written = JSON.stringify([events, result]);
	for (const secret of [staff.password, encodeURIComponent(staff.password), staff.totp, 'jbsw y3dp', codes[0] ?? '-']) {
		expect(written).not.toContain(secret);
		expect(seen.join('\n')).not.toContain(secret);
	}
	expect(sent.join('\n')).not.toContain(chief.password);
});

test('a login that fails and a walk that breaks off are reported, and the rest is kept', async () => {
	const wrong = { username: 'sam', password: 'wrong-on-purpose' };
	const { client } = scripted([
		[fact('home', 'The home page is titled Shop.')],
		finish('Saw the shop.'),
		[{ name: 'report_login', input: { ok: false, note: 'The app said no to wrong-on-purpose.' } }],
		...loggingIn('kim'),
		[fact('chief-home', 'The chief sees notes.')],
		// the script ends here, as a model that stops answering would
	]);
	const { status, result, logs } = await explore({
		client,
		logins: [login('staff', wrong), login('chief', chief)],
	});
	expect(status).toBe('passed');
	expect(result?.facts.map(({ id }) => id)).toEqual(['home', 'chief-home']);
	expect(logs).toContainEqual({
		code: 'explore_login_failed',
		params: { role: 'staff', detail: 'The app said no to •••.' },
	});
	expect(logs).toContainEqual({
		code: 'explore_walk_failed',
		params: { role: 'chief', detail: 'The script has no more turns' },
	});
});

test('each walk has its own turns, and a visitor who finds nothing does not end the exploration', async () => {
	const { client } = scripted([
		[read],
		[read],
		...loggingIn('kim'),
		[read],
		[fact('chief-home', 'The chief sees notes.')],
	]);
	const { status, result } = await explore({ client, maxTurns: 2, logins: [login('chief', chief)] });
	expect(status).toBe('passed');
	expect(result?.facts.map(({ id }) => id)).toEqual(['chief-home']);
});

test('a stop during the walk of a role stops the job, and no other walk starts', async () => {
	const control = new RunControl();
	const { client, sent } = scripted([
		finish('Saw the shop.'),
		() => {
			control.stop();
			return [read];
		},
	]);
	const { status, result, logs } = await explore(
		{ client, logins: [login('staff', staff), login('chief', chief)] },
		control,
	);
	expect(status).toBe('stopped');
	expect(result).toBeUndefined();
	expect(logs).toEqual([]);
	expect(sent).toHaveLength(2);
});

test('a hunt around the flow of a role is logged in first, and writes none of its secrets down', async () => {
	const { client, seen, systems } = scripted([
		...loggingIn('sam', true),
		[
			{
				name: 'report_finding',
				input: {
					id: 'shows-password',
					title: 'The password is not shown',
					found: `The page says "You typed ${staff.password}".`,
					strategy: 'sequence-deep-link',
					step: 'open',
					// the hunt saw it as staff: the model does not get it run again as the chief
					role: 'chief',
					steps: [{ id: 'open', do: 'Open /' }],
					checks: [{ id: 'hidden', expect: `The page does not show ${staff.password}` }],
				},
			},
		],
		finish('Looked at the welcome page.'),
	]);
	const events: JobEventData[] = [];
	let result: HuntResult | undefined;
	const status = await runTask(
		new RunControl(),
		(event) => events.push(event),
		async (task) => {
			result = await huntFlow(
				{
					baseUrl,
					flow: parseFlow(JSON.stringify({ ...flow, role: 'staff' })),
					login: login('staff', staff),
					facts: [],
					existing: [],
					model: 'm',
					client,
					// logging in takes three turns of its own
					maxTurns: 2,
				},
				task,
			);
		},
	);
	expect(status).toBe('passed');
	expect(events).toContainEqual({
		type: 'log',
		message: { code: 'login_done', params: { role: 'staff', username: 'sam' } },
	});
	expect(systems[3]).toContain('You are logged in as the "staff" test account');
	expect(seen[3]).toContain('The browser is logged in as "staff".');
	expect(result?.findings[0]?.found).toBe('The page says "You typed •••".');
	expect(result?.findings[0]?.role).toBe('staff');
	expect(result?.findings[0]?.checks[0]?.expect).toBe('The page does not show •••');
	expect(JSON.stringify([events, result])).not.toContain(staff.password);
	expect(totp(staff.totp)).toMatch(/^\d{6}$/);
});
