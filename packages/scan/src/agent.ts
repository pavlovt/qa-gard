import Anthropic from '@anthropic-ai/sdk';
import { message, modelError, type TaskContext, type Usage } from '@qa-gard/core';
import { Refused, type Repository } from './repository.js';

/** The part of the Claude client that is used, so that a test can stand in for it. */
export type ScanClient = {
	create(
		params: Anthropic.MessageCreateParamsNonStreaming,
		options?: { signal?: AbortSignal },
	): Promise<Pick<Anthropic.Message, 'content' | 'usage'> & { stop_reason?: string | null }>;
};

export const defaultClient = (): ScanClient => new Anthropic().messages;

/** What one of the caller's own tools answers: the end of the work, or a result to go on with. */
export type ToolAnswer<T> = { done: T } | { content: string; isError?: boolean };

/** The three read-only tools on a repository. */
export const repositoryTools: Anthropic.Tool[] = [
	{
		name: 'list_files',
		description:
			'Lists the files under a folder of the repository, as paths from its root. Dependencies, build output and files that may hold secrets are left out.',
		input_schema: {
			type: 'object',
			properties: {
				dir: { type: 'string', description: 'A folder, from the root. Leave out for the whole repository.' },
			},
		},
	},
	{
		name: 'read_file',
		description: 'Reads lines of a text file, numbered. At most 400 lines at a time.',
		input_schema: {
			type: 'object',
			properties: {
				path: { type: 'string', description: 'The file, from the root of the repository.' },
				from: { type: 'integer', description: 'The first line to read. 1 by default.' },
				lines: { type: 'integer', description: 'How many lines. 300 by default.' },
			},
			required: ['path'],
		},
	},
	{
		name: 'search',
		description: 'Finds lines that match a regular expression (case ignored), as path:line: text.',
		input_schema: {
			type: 'object',
			properties: {
				pattern: { type: 'string', description: 'A JavaScript regular expression.' },
				dir: { type: 'string', description: 'Search only under this folder.' },
			},
			required: ['pattern'],
		},
	},
];

const text = (value: unknown) => (typeof value === 'string' ? value : undefined);
const number = (value: unknown) => (typeof value === 'number' ? value : undefined);

/** Answers a call to one of the repository tools, and reports it as a job event. */
function useRepository(
	repository: Repository,
	name: string,
	input: Record<string, unknown>,
	task: TaskContext,
): { content: string; isError?: boolean } {
	try {
		if (name === 'list_files') {
			const dir = text(input.dir) ?? '.';
			const content = repository.list(dir);
			task.emit({ type: 'log', message: message('scan_listed', { dir }) });
			return { content };
		}
		if (name === 'read_file') {
			const path = text(input.path) ?? '';
			const content = repository.read(path, number(input.from), number(input.lines));
			task.emit({ type: 'log', message: message('scan_read', { path }) });
			return { content };
		}
		const pattern = text(input.pattern) ?? '';
		const content = repository.search(pattern, text(input.dir));
		task.emit({ type: 'log', message: message('scan_searched', { pattern }) });
		return { content };
	} catch (error) {
		if (!(error instanceof Refused)) throw error;
		task.emit({ type: 'log', message: message('scan_refused', { detail: error.message }) });
		return { content: error.message, isError: true };
	}
}

export type AgentOptions<T> = {
	client: ScanClient;
	model: string;
	system: string;
	/** The first message: what to do. */
	task: string;
	/** Gives the model the three read-only repository tools. */
	repository?: Repository;
	/** The caller's tools. One of them ends the work by answering `done`. */
	tools: Anthropic.Tool[];
	onTool: (name: string, input: Record<string, unknown>) => ToolAnswer<T>;
	/** What to say when the model answers without calling a tool. */
	nudge: string;
	maxTurns: number;
	maxTokens?: number;
	onUsage?: ((usage: Usage) => void) | undefined;
};

/**
 * A model working with tools until one of the caller's tools ends the work. Returns what
 * that tool answered, or null when the model did not get there within its turns.
 */
export async function runAgent<T>(options: AgentOptions<T>, task: TaskContext): Promise<T | null> {
	const messages: Anthropic.MessageParam[] = [{ role: 'user', content: options.task }];
	const tools = [...(options.repository ? repositoryTools : []), ...options.tools];

	for (let turn = 0; turn < options.maxTurns; turn++) {
		await task.checkpoint();
		const response = await options.client
			.create(
				{
					model: options.model,
					max_tokens: options.maxTokens ?? 8192,
					system: options.system,
					tools,
					// the tools, the system prompt and the earlier turns come from the prompt cache
					cache_control: { type: 'ephemeral' },
					messages,
				},
				{ signal: task.signal },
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

		for (const block of response.content) {
			if (block.type === 'text' && block.text.trim()) {
				task.emit({ type: 'log', message: message('model_said', { text: block.text.trim().slice(0, 500) }) });
			}
		}
		const calls = response.content.filter((block) => block.type === 'tool_use');
		if (calls.length === 0) {
			messages.push({ role: 'user', content: options.nudge });
			continue;
		}

		const results: Anthropic.ToolResultBlockParam[] = [];
		// an answer that ran out of room ends in the middle of its last call: what was given to it is not whole
		const cut =
			response.stop_reason === 'max_tokens' && response.content.at(-1)?.type === 'tool_use' ? calls.at(-1) : undefined;
		for (const call of calls) {
			if (call === cut) {
				results.push({
					type: 'tool_result',
					tool_use_id: call.id,
					content:
						'Not run: your answer was cut off at its length limit before this call was complete. Send the call again, with less in it.',
					is_error: true,
				});
				continue;
			}
			const input = (call.input ?? {}) as Record<string, unknown>;
			let answer: ToolAnswer<T>;
			if (options.tools.some((tool) => tool.name === call.name)) answer = options.onTool(call.name, input);
			else if (options.repository && repositoryTools.some((tool) => tool.name === call.name)) {
				answer = useRepository(options.repository, call.name, input, task);
			} else answer = { content: `There is no tool named ${call.name}.`, isError: true };
			if ('done' in answer) return answer.done;
			results.push({
				type: 'tool_result',
				tool_use_id: call.id,
				content: answer.content,
				...(answer.isError ? { is_error: true } : {}),
			});
		}
		messages.push({ role: 'user', content: results });
	}
	return null;
}

/** What is wrong with what a model sent, as lines it can act on. */
export const problems = (error: { issues: { path: PropertyKey[]; message: string }[] }) =>
	error.issues.map((issue) => `${issue.path.join('.') || 'input'}: ${issue.message}`).join('\n');

export const topics = ['start', 'routes', 'roles', 'login', 'forms', 'data', 'tests', 'other'];
