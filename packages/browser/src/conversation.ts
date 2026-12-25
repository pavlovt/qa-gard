import type Anthropic from '@anthropic-ai/sdk';
import { modelError, type Usage } from '@qa-gard/core';
import type { PlaywrightBrowser } from './driver.js';
import { redactInput } from './redact.js';

type Message = Anthropic.Beta.BetaMessageParam;
type ToolUse = Anthropic.Beta.BetaToolUseBlock;
type ToolResult = Anthropic.Beta.BetaToolResultBlockParam;

/** The part of the Claude client that is used, so that a test can stand in for it. */
export type ModelClient = {
	create(
		params: Anthropic.Beta.MessageCreateParamsNonStreaming,
		options?: { signal?: AbortSignal },
	): Promise<Pick<Anthropic.Beta.BetaMessage, 'content' | 'usage'> & { stop_reason?: string | null }>;
};

export type OwnTool = { name: string; description: string; input_schema: { type: 'object'; [key: string]: unknown } };

/** What one of the caller's own tools answers: the end of the conversation, or a result to go on with. */
export type ToolAnswer<T> = { done: T } | { content: string; isError?: boolean };

export type Conversation<T> = {
	client: ModelClient;
	browser: PlaywrightBrowser;
	model: string;
	system: string;
	task: string;
	/** The caller's tools, beside the browser. One of them ends the conversation by answering `done`. */
	tools: OwnTool[];
	/**
	 * `turn.failed`: an action of the browser failed earlier in the same turn, so the page is
	 * not as the model took it to be when it wrote this call. A tool that acts on the page says no then.
	 */
	onTool: (
		name: string,
		input: Record<string, unknown>,
		turn: { failed: boolean },
	) => ToolAnswer<T> | Promise<ToolAnswer<T>>;
	/** What to say when the model answers without calling a tool. */
	nudge: string;
	maxTurns: number;
	maxTokens?: number;
	signal?: AbortSignal | undefined;
	onUsage?: ((usage: Usage) => void) | undefined;
	/** Called before every call to the model: a place to wait out a pause. */
	beforeTurn?: () => Promise<void>;
	/** Told what the model says in words between its tool calls. */
	onText?: (text: string) => void;
	/** Told each call of the browser tool that is run, in a line, with `redact` applied. */
	onAction?: ((action: string) => void) | undefined;
	/** Applied to every text the browser shows the model: the place to take a secret out of it. */
	redact?: ((text: string) => string) | undefined;
};

/**
 * A tool result with its texts passed through `redact`: what was read, and the title and
 * address of the page, where a form sent by GET puts its fields. Pictures are left as they are.
 */
function redacted(result: ToolResult, redact: (text: string) => string): ToolResult {
	if (typeof result.content === 'string') return { ...result, content: redact(result.content) };
	if (!Array.isArray(result.content)) return result;
	return {
		...result,
		content: result.content.map((part) =>
			part.type === 'text'
				? { ...part, text: redact(part.text) }
				: part.type === 'browser_state'
					? {
							...part,
							tabs: part.tabs.map((tab) => ({ ...tab, title: redact(tab.title), url: redact(tab.url) })),
							// a dialog of the app may say what was typed
							...(part.state_changes ? { state_changes: redactInput(part.state_changes, redact) } : {}),
						}
					: part,
		),
	};
}

/** A call of the browser tool as one line: its name and what it was given, cut short. */
function actionLine(name: string, input: unknown, redact?: (text: string) => string) {
	const given = input ?? {};
	const text = JSON.stringify(redact ? redactInput(given, redact) : given);
	return `${name} ${text.length > 160 ? `${text.slice(0, 160)}…` : text}`.replace(/ \{\}$/, '');
}

const CUT_OFF =
	'Not run: your answer was cut off at its length limit before this call was complete. Send the call again, with less in it.';
const NOT_EXECUTED = 'Not executed: an earlier action in this turn failed.';
const NOT_REPORTED = 'Not taken: an earlier action in this turn failed. Look at what happened, then report again.';

/**
 * One conversation in which the model uses the browser until one of the caller's tools
 * ends it. Returns what that tool answered, or null when the model did not get there
 * within its turns.
 */
export async function converse<T>(options: Conversation<T>): Promise<T | null> {
	const { browser } = options;
	const messages: Message[] = [{ role: 'user', content: options.task }];

	for (let turn = 0; turn < options.maxTurns; turn++) {
		await options.beforeTurn?.();
		const response = await options.client
			.create(
				{
					model: options.model,
					max_tokens: options.maxTokens ?? 2048,
					// the tools and the system prompt are the same in every call, and the conversation only grows:
					// the prompt cache holds all of it but the newest turn, at a twentieth of the price
					cache_control: { type: 'ephemeral' },
					system: options.system,
					tools: [browser.toJSON(), ...options.tools],
					messages,
				},
				options.signal ? { signal: options.signal } : {},
			)
			.catch((error: unknown) => {
				throw modelError(error);
			});
		options.onUsage?.({
			model: options.model,
			inputTokens: response.usage?.input_tokens ?? 0,
			outputTokens: response.usage?.output_tokens ?? 0,
			cacheReadTokens: response.usage?.cache_read_input_tokens ?? 0,
			cacheWriteTokens: response.usage?.cache_creation_input_tokens ?? 0,
		});
		messages.push({ role: 'assistant', content: response.content });

		if (options.onText) {
			for (const block of response.content)
				if (block.type === 'text' && block.text.trim()) options.onText(block.text.trim());
		}
		const calls = response.content.filter((block): block is ToolUse => block.type === 'tool_use');
		if (calls.length === 0) {
			messages.push({ role: 'user', content: options.nudge });
			continue;
		}

		const results: ToolResult[] = [];
		let failed = false;
		// an answer that ran out of room ends in the middle of its last call: what was given to it is not whole
		const cut =
			response.stop_reason === 'max_tokens' && response.content.at(-1)?.type === 'tool_use' ? calls.at(-1) : undefined;
		for (const call of calls) {
			if (call === cut) {
				results.push({
					type: 'tool_result',
					tool_use_id: call.id,
					...(call.toolset_name ? { toolset_name: call.toolset_name } : {}),
					content: CUT_OFF,
					is_error: true,
				});
				continue;
			}
			if (call.toolset_name === browser.toolsetName) {
				if (failed) {
					// after a failed call, the rest of the turn is answered, not run
					results.push({
						type: 'tool_result',
						tool_use_id: call.id,
						toolset_name: call.toolset_name,
						content: NOT_EXECUTED,
						is_error: true,
					});
				} else {
					if (options.onAction) options.onAction(actionLine(call.name, call.input, options.redact));
					const result = await browser.toolResult(call);
					failed = result.is_error === true;
					results.push(options.redact ? redacted(result, options.redact) : result);
				}
			} else if (options.tools.some((tool) => tool.name === call.name)) {
				const answer = await options.onTool(call.name, (call.input ?? {}) as Record<string, unknown>, { failed });
				if ('done' in answer) {
					if (!failed) return answer.done;
					// A report sent along with an action is written before the action's result is
					// known: after a failure it would say that went well which did not. It is
					// asked for again, now that the model can see what happened.
					results.push({ type: 'tool_result', tool_use_id: call.id, content: NOT_REPORTED, is_error: true });
					continue;
				}
				results.push({
					type: 'tool_result',
					tool_use_id: call.id,
					content: answer.content,
					...(answer.isError ? { is_error: true } : {}),
				});
			} else {
				results.push({
					type: 'tool_result',
					tool_use_id: call.id,
					content: `There is no tool named ${call.name}.`,
					is_error: true,
				});
			}
		}
		// the history is never changed afterwards: the prompt cache and the model's own signed
		// thinking both depend on every earlier message staying exactly as it was sent
		messages.push({ role: 'user', content: results });
	}
	return null;
}
