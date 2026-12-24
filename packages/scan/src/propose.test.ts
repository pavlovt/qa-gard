import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type Anthropic from '@anthropic-ai/sdk';
import { type Fact, type Flow, type JobEventData, RunControl, runTask } from '@qa-gard/core';
import { afterAll, beforeAll, expect, test } from 'vitest';
import type { ScanClient } from './agent.js';
import { draftFlow, type ProposeResult, proposeFlows } from './propose.js';

let root: string;
beforeAll(() => {
	root = mkdtempSync(join(tmpdir(), 'qa-gard-propose-'));
	writeFileSync(join(root, 'README.md'), 'An item cannot be on the list twice.\n');
});
afterAll(() => rmSync(root, { recursive: true, force: true }));

type Call = { name: string; input: unknown };
function scripted(turns: Call[][]) {
	const seen: string[] = [];
	let id = 0;
	const client: ScanClient = {
		create: async (params) => {
			const last = params.messages.at(-1);
			seen.push(
				last && Array.isArray(last.content)
					? last.content
							.map((block) => (block.type === 'tool_result' ? `${block.is_error ? 'ERROR ' : ''}${block.content}` : ''))
							.join('\n')
					: String(last?.content),
			);
			const turn = turns.shift();
			if (!turn) throw new Error('The script has no more turns');
			return {
				content: turn.map((call) => ({
					type: 'tool_use',
					id: `call_${++id}`,
					...call,
				})) as Anthropic.Message['content'],
				usage: { input_tokens: 10, output_tokens: 5 } as Anthropic.Message['usage'],
			};
		},
	};
	return { client, seen };
}

const facts: Fact[] = [
	{ id: 'add-form', topic: 'forms', fact: 'Items are added with the Item field.', source: 'file:app.mjs' },
];
const existing: Flow = {
	id: 'add-item',
	title: 'Add an item',
	goal: 'Put something on the list',
	needs: [],
	never: [],
	steps: [{ id: 'add', do: 'Add "milk"' }],
	checks: [{ id: 'listed', expect: 'milk is on the list' }],
};
const draft = {
	id: 'no-duplicates',
	title: 'No duplicates',
	goal: 'The same item cannot be on the list twice',
	steps: [
		{ id: 'first', do: 'Add "milk"' },
		{ id: 'again', do: 'Add "milk" again' },
	],
	checks: [
		{ id: 'once', expect: 'milk is on the list once', source: 'file:README.md', guess: false },
		{ id: 'message', expect: 'A message says the item is already on the list', source: 'file:app.mjs', guess: true },
	],
	why: 'A list with doubles is wrong data.',
};
/** What the model sends: the draft, and the check behind each thing its goal says. */
const sent = { ...draft, claims: [{ claim: 'The same item cannot be on the list twice', check: 'once' }] };
const drafted = {
	...draft,
	needs: [],
	never: [],
	checks: [
		{ id: 'once', expect: 'milk is on the list once', source: 'file:README.md' },
		{ id: 'message', expect: 'A message says the item is already on the list', source: 'file:app.mjs', guess: true },
	],
};

const run = async <T>(
	work: Parameters<typeof runTask>[2] extends (task: infer C) => unknown ? (task: C) => Promise<T> : never,
) => {
	const events: JobEventData[] = [];
	let result: T | undefined;
	const status = await runTask(
		new RunControl(),
		(event) => events.push(event),
		async (task) => {
			result = await work(task);
		},
	);
	return { status, events, result };
};

test('a draft from a goal is told the facts and the flows, and keeps which checks are guesses', async () => {
	const { client, seen } = scripted([
		[{ name: 'save_flow', input: { ...sent, id: 'add-item' } }],
		[{ name: 'save_flow', input: sent }],
	]);
	const { status, result } = await run((task) =>
		draftFlow({ goal: 'An item cannot be added twice', facts, flows: [existing], model: 'm', client }, task),
	);
	expect(status).toBe('passed');
	expect(seen[0]).toContain('[forms] Items are added with the Item field. (file:app.mjs)');
	expect(seen[0]).toContain('- add-item: Add an item.');
	expect(seen[0]).toContain('An item cannot be added twice');
	expect(seen[1]).toContain('ERROR There is already a flow with the id add-item');
	expect(result).toEqual(drafted);
});

test('a proposal lists goals, drafts flows for them, asks what is unclear, and keeps to its limit', async () => {
	const { client, seen } = scripted([
		[{ name: 'read_file', input: { path: 'README.md' } }],
		[
			{
				name: 'list_goals',
				input: {
					goals: [
						{ id: 'keep-a-list', goal: 'Keep a shopping list', flows: ['add-item', 'made-up'] },
						{ id: 'no-doubles', goal: 'Never have an item twice' },
					],
				},
			},
		],
		[
			{ name: 'propose_flow', input: { ...sent, goal_id: 'no-doubles' } },
			{ name: 'propose_flow', input: { ...sent, id: 'rejected-before' } },
			{ name: 'propose_flow', input: { ...sent, id: 'second' } },
			{
				name: 'ask',
				input: { id: 'case', topic: 'forms', question: 'Is Milk the same as milk?', why: 'It decides a check.' },
			},
		],
		[{ name: 'finish', input: { summary: 'One draft.' } }],
	]);
	const { status, result, events } = await run<ProposeResult>((task) =>
		proposeFlows(
			{
				root,
				facts,
				flows: [existing],
				goals: [],
				rejected: [
					{ id: 'rejected-before', title: 'Clear the list', goal: 'Empty the list', reason: 'There is no such button' },
				],
				model: 'm',
				limit: 1,
				client,
			},
			task,
		),
	);
	expect(status).toBe('passed');
	expect(seen[0]).toContain('rejected because: There is no such button');
	expect(seen[1]).toContain('An item cannot be on the list twice.');
	expect(seen[3]).toContain('Proposed.');
	expect(seen[3]).toContain('ERROR That is 1 drafts already');
	expect(result?.goals).toEqual([
		// a flow that does not exist covers nothing
		{ id: 'keep-a-list', goal: 'Keep a shopping list', flows: ['add-item'] },
		{ id: 'no-doubles', goal: 'Never have an item twice', flows: [] },
	]);
	expect(result?.drafts).toEqual([drafted]);
	expect(result?.covers).toEqual({ 'no-duplicates': 'no-doubles' });
	expect(result?.questions.map((question) => question.id)).toEqual(['case']);
	expect(result?.summary).toBe('One draft.');
	const codes = events.flatMap((event) =>
		event.type === 'log' && typeof event.message !== 'string' ? [event.message.code] : [],
	);
	expect(codes).toEqual(['scan_read', 'propose_goals', 'explore_flow']);
});

test('a proposal from a change flags accepted flows and never one that does not exist', async () => {
	const { client, seen } = scripted([
		[
			{ name: 'flag_flow', input: { flow: 'add-item', why: 'The Item field was renamed to Product.' } },
			{ name: 'flag_flow', input: { flow: 'nope', why: 'x' } },
		],
		[{ name: 'finish', input: { summary: 'One flow to look at.' } }],
	]);
	const { result } = await run<ProposeResult>((task) =>
		proposeFlows(
			{ root, facts, flows: [existing], goals: [], rejected: [], changes: 'M\tapp.mjs', model: 'm', client },
			task,
		),
	);
	expect(seen[0]).toContain('What changed since the last scan:\nM\tapp.mjs');
	expect(seen[1]).toContain('ERROR There is no flow with the id nope');
	expect(result?.review).toEqual([{ flow: 'add-item', why: 'The Item field was renamed to Product.' }]);
	expect(result?.goals).toEqual([]);
});

test('a draft whose goal says more than its checks test is not saved', async () => {
	const { client, seen } = scripted([
		[{ name: 'save_flow', input: draft }],
		[{ name: 'save_flow', input: { ...sent, claims: [{ claim: 'A warning is shown', check: 'warned' }] } }],
		[{ name: 'save_flow', input: sent }],
	]);
	const { result } = await run((task) =>
		draftFlow({ goal: 'An item cannot be added twice', facts, flows: [], model: 'm', client }, task),
	);
	expect(seen[1]).toContain('list what the goal says happens');
	expect(seen[2]).toContain('no check tests "A warning is shown"');
	expect(result).toEqual(drafted);
});
