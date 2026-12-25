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
	const failedBefore: boolean[] = [];

	const answer = await converse<{ ok: unknown }>({
		client,
		browser,
		model: 'claude-sonnet-5-6',
		system: '',
		task: 'Click it.',
		tools: [{ name: 'report_step', description: '', input_schema: { type: 'object' } }],
		onTool: (_name, input, turn) => {
			reports.push(input);
			failedBefore.push(turn.failed);
			return { done: { ok: input.ok } };
		},
		nudge: 'Call a tool.',
		maxTurns: 3,
	});

	// the first report was heard and not taken
	expect(reports).toEqual([{ ok: true }, { ok: false }]);
	// a tool that acts on the page is told that the action before it failed, and can say no
	expect(failedBefore).toEqual([true, false]);
	expect(answer).toEqual({ ok: false });
	expect(sent[1]).toMatchObject({
		content: [
			{ tool_use_id: 'a', is_error: true },
			{ tool_use_id: 'b', is_error: true, content: expect.stringContaining('Not taken') },
		],
	});
});

test("a call that was cut off at the length limit is not run, and the API's refusals are said as what they are", async () => {
	const turns = [
		{
			stop_reason: 'max_tokens',
			content: [{ type: 'tool_use', id: 'a', name: 'report_step', input: {} }],
		},
		{ stop_reason: 'tool_use', content: [{ type: 'tool_use', id: 'b', name: 'report_step', input: { ok: true } }] },
	];
	const browser = { toolsetName: 'browser', toJSON: () => ({ name: 'browser' }) } as unknown as PlaywrightBrowser;
	const reports: unknown[] = [];
	const options = {
		browser,
		model: 'claude-sonnet-5-6',
		system: '',
		task: 'Report.',
		tools: [{ name: 'report_step', description: '', input_schema: { type: 'object' as const } }],
		onTool: (_name: string, input: Record<string, unknown>) => {
			reports.push(input);
			return { done: input };
		},
		nudge: 'Call a tool.',
		maxTurns: 3,
	};
	const client = { create: async () => ({ ...turns.shift(), usage: undefined }) } as unknown as ModelClient;
	expect(await converse({ ...options, client })).toEqual({ ok: true });
	// the half of a report was never taken for a report
	expect(reports).toEqual([{ ok: true }]);

	const limited = {
		create: async () => {
			throw Object.assign(new Error('rate limited'), { status: 429 });
		},
	} as unknown as ModelClient;
	await expect(converse({ ...options, client: limited })).rejects.toMatchObject({ code: 'model_rate_limited' });
});
