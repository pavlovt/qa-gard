import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import type Anthropic from '@anthropic-ai/sdk';
import { type JobEventData, parseFlow, RunControl, runTask } from '@qa-gard/core';
import { afterAll, beforeAll, expect, test } from 'vitest';
import type { ModelClient } from './conversation.js';
import { type HuntResult, huntFlow } from './hunt.js';

let server: Server;
let baseUrl: string;
beforeAll(async () => {
	server = createServer((request, response) => {
		if (request.url === '/boom') return response.writeHead(500).end('boom');
		response.setHeader('content-type', 'text/html').end('<title>List</title><main><h1>List</h1></main>');
	});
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
									? (block.is_error ? 'ERROR ' : '') +
										(typeof block.content === 'string' ? block.content : JSON.stringify(block.content))
									: 'type' in block && block.type === 'text'
										? block.text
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

const flow = parseFlow(`
id: add-item
title: Add an item
goal: Put something on the list
steps:
  - { id: add, do: 'Type "milk" in Item and press Add' }
checks:
  - { id: listed, expect: milk is on the list }
never:
  - { id: no-double, expect: The same item is on the list twice }
`);

const finding = {
	id: 'boom-page',
	title: 'The page /boom answers',
	found: 'Opening /boom gave a 500 with the text "boom".',
	strategy: 'sequence-deep-link',
	step: 'add',
	steps: [{ id: 'open', do: 'Open /boom', mayRefuse: false }],
	checks: [{ id: 'no-error', expect: 'The page shows the list, not an error' }],
};

const existing = [
	{
		id: 'add-empty',
		title: 'An empty item is not added',
		strategy: 'input-empty' as const,
		step: 'add',
		steps: [{ id: 'add', do: 'Press Add with nothing typed' }],
		checks: [{ id: 'none', expect: 'Nothing was added' }],
		faults: [],
	},
];

test('a hunt is told the flow and what is already tried, sees errors the page hides, and returns findings as attempts', async () => {
	const { client, seen } = scripted([
		[{ name: 'navigate', input: { url: `${baseUrl}/boom` }, browser: true }],
		[{ name: 'page_errors', input: {} }],
		[
			// a step the flow does not have, an id that is taken, a finding with nothing seen, then a good one
			{ name: 'report_finding', input: { ...finding, step: 'pay' } },
			{ name: 'report_finding', input: { ...finding, id: 'add-empty' } },
			{ name: 'report_finding', input: { ...finding, found: '' } },
			{ name: 'report_finding', input: finding },
		],
		[{ name: 'finish', input: { summary: 'Tried addresses by hand.' } }],
	]);
	const events: JobEventData[] = [];
	let result: HuntResult | undefined;
	const status = await runTask(
		new RunControl(),
		(event) => events.push(event),
		async (task) => {
			result = await huntFlow({ baseUrl, flow, facts: [], existing, model: 'm', client, maxTurns: 10 }, task);
		},
	);

	expect(status).toBe('passed');
	expect(seen[0]).toContain('- The same item is on the list twice');
	expect(seen[0]).toContain('- An empty item is not added (input-empty)');
	expect(seen[2]).toContain('500 GET /boom');
	expect(seen[3]).toContain("ERROR The flow has no step 'pay'");
	expect(seen[3]).toContain('ERROR There is already a break attempt with the id add-empty');
	expect(seen[3]).toContain('ERROR Not recorded');
	expect(seen[3]).toContain('Recorded. Go on looking.');
	expect(result?.findings).toEqual([
		{
			id: 'boom-page',
			title: 'The page /boom answers',
			found: 'Opening /boom gave a 500 with the text "boom".',
			strategy: 'sequence-deep-link',
			step: 'add',
			steps: [{ id: 'open', do: 'Open /boom' }],
			checks: [{ id: 'no-error', expect: 'The page shows the list, not an error' }],
			faults: [],
		},
	]);
	expect(result?.summary).toBe('Tried addresses by hand.');
	expect(
		events
			.filter((event) => event.type === 'log')
			.map((event) => (typeof event.message === 'string' ? event.message : event.message.code)),
	).toEqual(['hunt_finding', 'hunt_done']);
});

test('a hunt that uses up its turns keeps what it found', async () => {
	const { client } = scripted([[{ name: 'report_finding', input: finding }], [{ name: 'page_errors', input: {} }]]);
	let result: HuntResult | undefined;
	const status = await runTask(
		new RunControl(),
		() => {},
		async (task) => {
			result = await huntFlow({ baseUrl, flow, facts: [], existing: [], model: 'm', client, maxTurns: 2 }, task);
		},
	);
	expect(status).toBe('passed');
	expect(result?.findings.map((variant) => variant.id)).toEqual(['boom-page']);
	expect(result?.summary).toBe('');
});
