import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import type Anthropic from '@anthropic-ai/sdk';
import { type JobEventData, RunControl, runTask } from '@qa-gard/core';
import { afterAll, beforeAll, expect, test } from 'vitest';
import type { ModelClient } from './conversation.js';
import { type ExploreResult, exploreApp } from './explore.js';

let server: Server;
let baseUrl: string;
beforeAll(async () => {
	server = createServer((_request, response) =>
		response
			.setHeader('content-type', 'text/html')
			.end('<title>Shop</title><main><h1>Shop</h1><a href="/login">Log in</a></main>'),
	);
	await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
	baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
afterAll(() => server.close());

type Call = { name: string; input: unknown; browser?: boolean };
function scripted(turns: Call[][]) {
	const seen: string[] = [];
	let id = 0;
	const client: ModelClient = {
		create: async (params) => {
			const last = params.messages.at(-1);
			seen.push(
				last && Array.isArray(last.content)
					? last.content
							.map((block) =>
								'type' in block && block.type === 'tool_result'
									? `${block.is_error ? 'ERROR ' : ''}${typeof block.content === 'string' ? block.content : JSON.stringify(block.content)}`
									: '',
							)
							.join('\n')
					: String(last?.content),
			);
			const turn = turns.shift();
			if (!turn) throw new Error('The script has no more turns');
			return {
				content: turn.map(({ browser, ...call }) => ({
					type: 'tool_use',
					id: `call_${++id}`,
					...call,
					...(browser ? { toolset_name: 'browser' } : {}),
				})) as Anthropic.Beta.BetaMessage['content'],
				usage: { input_tokens: 10, output_tokens: 5 } as Anthropic.Beta.BetaMessage['usage'],
			};
		},
	};
	return { client, seen };
}

const flow = {
	id: 'open-login',
	title: 'Open the login page',
	goal: 'A visitor finds where to log in',
	steps: [{ id: 'click-login', do: 'Click "Log in"' }],
	checks: [{ id: 'on-login', expect: 'The address ends with /login' }],
};
/** What the model sends: the flow, and the check behind each thing its goal says. */
const proposed = { ...flow, claims: [{ claim: flow.goal, check: flow.checks[0]?.id }] };

test('an exploration reads the app, records facts with the page they were seen on, and proposes valid flows', async () => {
	const { client, seen } = scripted([
		[{ name: 'get_page_text', input: {}, browser: true }],
		[
			{
				name: 'record_fact',
				input: { id: 'login-link', topic: 'login', fact: 'The home page links to /login.', page: '/' },
			},
			// the same id as a fact of the scan: a correction
			{
				name: 'record_fact',
				input: { id: 'home-title', topic: 'routes', fact: 'The home page is titled Shop.', page: '/' },
			},
			{ name: 'record_fact', input: { id: 'Bad Id', topic: 'login', fact: 'x', page: '/' } },
			{ name: 'propose_flow', input: { ...proposed, id: 'taken' } },
			{ name: 'propose_flow', input: { ...proposed, steps: [] } },
			{ name: 'propose_flow', input: proposed },
		],
		[{ name: 'finish', input: { summary: 'Looked at the home page.' } }],
	]);
	const events: JobEventData[] = [];
	let result: ExploreResult | undefined;
	const status = await runTask(
		new RunControl(),
		(event) => events.push(event),
		async (task) => {
			result = await exploreApp(
				{
					baseUrl,
					facts: [
						{ id: 'home-title', topic: 'routes', fact: 'The home page is titled Store.', source: 'file:src/home.ts' },
					],
					flowIds: ['taken'],
					model: 'm',
					client,
				},
				task,
			);
		},
	);

	expect(status).toBe('passed');
	expect(seen[0]).toContain('home-title: [routes] The home page is titled Store. (file:src/home.ts)');
	expect(seen[1]).toContain('Log in');
	expect(seen[2]).toContain('Recorded.');
	expect(seen[2]).toContain('ERROR Not recorded');
	expect(seen[2]).toContain('ERROR There is already a flow with the id taken');
	expect(seen[2]).toContain('ERROR Not proposed');
	expect(result?.facts).toEqual([
		{ id: 'login-link', topic: 'login', fact: 'The home page links to /login.', source: 'browser:/' },
		{ id: 'home-title', topic: 'routes', fact: 'The home page is titled Shop.', source: 'browser:/' },
	]);
	expect(result?.flows).toEqual([{ ...flow, needs: [], never: [] }]);
	expect(result?.summary).toBe('Looked at the home page.');
});

test('an app that does not answer ends the exploration with that as the reason', async () => {
	const events: JobEventData[] = [];
	const status = await runTask(
		new RunControl(),
		(event) => events.push(event),
		async (task) => {
			await exploreApp(
				{ baseUrl: 'http://127.0.0.1:9', facts: [], flowIds: [], model: 'm', client: scripted([]).client },
				task,
			);
		},
	);
	expect(status).toBe('error');
	expect(events.at(-1)).toMatchObject({ reason: { code: 'app_unreachable' } });
});
