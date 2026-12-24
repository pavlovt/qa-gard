import type Anthropic from '@anthropic-ai/sdk';
import { type Breaks, type JobEventData, parseFlow, RunControl, runTask } from '@qa-gard/core';
import { expect, test } from 'vitest';
import type { ScanClient } from './agent.js';
import { writeVariants } from './breaks.js';

const flow = parseFlow(`
id: add-item
title: Add an item
goal: Put something on the list
steps:
  - { id: open, do: Open the list }
  - { id: add, do: 'Type "milk" in Item and press Add' }
checks:
  - { id: listed, expect: milk is on the list }
`);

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

const empty = {
	id: 'add-empty',
	title: 'Add nothing',
	strategy: 'input-empty',
	step: 'add',
	steps: [
		{ id: 'open', do: 'Open the list', mayRefuse: false },
		{ id: 'add', do: 'Leave Item empty and press Add', mayRefuse: true },
	],
	checks: [{ id: 'still-empty', expect: 'The list has no items' }],
};

test('variants are added cell by cell, what exists is kept, and what is wrong is sent back', async () => {
	const existing: Breaks = {
		flow: 'add-item',
		variants: [],
		skipped: [{ strategy: 'input-empty', step: 'open', why: 'Opening has no field' }],
	};
	const { client, seen } = scripted([
		[
			{ name: 'add_variant', input: empty },
			// the same cell again, a step the flow does not have, a cell that was skipped before
			{ name: 'add_variant', input: { ...empty, id: 'add-empty-2' } },
			{ name: 'add_variant', input: { ...empty, id: 'x', step: 'pay' } },
			{ name: 'skip', input: { strategy: 'input-empty', step: 'open', why: 'again' } },
			{ name: 'skip', input: { strategy: 'role-wrong', step: 'add', why: 'The app has no roles' } },
			// a fault has to start at a step of the variant
			{
				name: 'add_variant',
				input: {
					...empty,
					id: 'add-offline',
					strategy: 'environment-offline',
					faults: [{ kind: 'offline', from: 'nowhere' }],
				},
			},
			{
				name: 'add_variant',
				input: {
					...empty,
					id: 'add-offline',
					strategy: 'environment-offline',
					faults: [{ kind: 'offline', from: 'add' }],
				},
			},
			{
				name: 'add_variant',
				input: { ...empty, id: 'add-slow', strategy: 'environment-slow', faults: [{ kind: 'slow' }] },
			},
		],
		[{ name: 'finish', input: {} }],
	]);
	const events: JobEventData[] = [];
	let result: Breaks | undefined;
	const status = await runTask(
		new RunControl(),
		(event) => events.push(event),
		async (task) => {
			result = await writeVariants({ flow, facts: [], existing, model: 'm', limit: 2, client }, task);
		},
	);

	expect(status).toBe('passed');
	expect(seen[0]).toContain('- add: Type "milk" in Item and press Add');
	expect(seen[0]).toContain('input-empty × open');
	expect(seen[1]).toContain('ERROR The cell input-empty × add is done already.');
	expect(seen[1]).toContain("ERROR The flow has no step 'pay'");
	expect(seen[1]).toContain('ERROR The cell input-empty × open is done already.');
	expect(seen[1]).toContain("ERROR The fault starts at 'nowhere'");
	expect(seen[1]).toContain('ERROR That is 2 variants already');
	expect(result?.variants.map((variant) => variant.id)).toEqual(['add-empty', 'add-offline']);
	expect(result?.variants[0]?.steps).toEqual([
		{ id: 'open', do: 'Open the list' },
		{ id: 'add', do: 'Leave Item empty and press Add', mayRefuse: true },
	]);
	expect(result?.variants[1]?.faults).toEqual([{ kind: 'offline', from: 'add' }]);
	expect(result?.skipped).toEqual([
		{ strategy: 'input-empty', step: 'open', why: 'Opening has no field' },
		{ strategy: 'role-wrong', step: 'add', why: 'The app has no roles' },
	]);
	expect(events.at(-2)).toMatchObject({ message: { code: 'breaks_saved', params: { variants: 2, skipped: 1 } } });
});
