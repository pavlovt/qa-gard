import { expect, test } from 'vitest';
import { converse, type ModelClient } from './conversation.js';
import type { PlaywrightBrowser } from './driver.js';

test('a report sent in the same turn as an action that failed is not taken', async () => {
	// the model clicks and says the step went well, before it knows how the click went
	const turns = [
		[
			{ type: 'tool_use', id: 'a', name: 'left_click', toolset_name: 'browser', input: { ref: 'gone' } },
			{ type: 'tool_use', id: 'b', name: 'report_step', input: { ok: true } },
		],
		[{ type: 'tool_use', id: 'c', name: 'report_step', input: { ok: false } }],
	];
	const sent: unknown[] = [];
	const client = {
		create: async (params: { messages: unknown[] }) => {
			sent.push(structuredClone(params.messages.at(-1)));
			return { content: turns.shift() ?? [], usage: undefined };
		},
	} as unknown as ModelClient;
	const browser = {
		toolsetName: 'browser',
		toJSON: () => ({ name: 'browser' }),
		toolResult: async (call: { id: string }) => ({
			type: 'tool_result',
			tool_use_id: call.id,
			content: 'No such element.',
			is_error: true,
		}),
	} as unknown as PlaywrightBrowser;
	const reports: unknown[] = [];

	const answer = await converse<{ ok: unknown }>({
		client,
		browser,
		model: 'claude-sonnet-5-6',
		system: '',
		task: 'Click it.',
		tools: [{ name: 'report_step', description: '', input_schema: { type: 'object' } }],
		onTool: (_name, input) => {
			reports.push(input);
			return { done: { ok: input.ok } };
		},
		nudge: 'Call a tool.',
		maxTurns: 3,
	});

	// the first report was heard and not taken
	expect(reports).toEqual([{ ok: true }, { ok: false }]);
	expect(answer).toEqual({ ok: false });
	expect(sent[1]).toMatchObject({
		content: [
			{ tool_use_id: 'a', is_error: true },
			{ tool_use_id: 'b', is_error: true, content: expect.stringContaining('Not taken') },
		],
	});
});
