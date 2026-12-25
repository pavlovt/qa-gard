import { readFileSync } from 'node:fs';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js';
import { ZodError } from 'zod';
import { ApiError, type Client } from './client.js';
import { isImage, type ToolContext, tools } from './tools.js';

const { version } = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')) as {
	version: string;
};

/** What a client's model is told about the server as a whole, before it reads any tool. */
export const instructions = `qa-gard tests web apps: a flow (a goal, steps in plain words, explicit checks) is run in a real browser, and the checks alone decide pass or fail. These tools drive a running qa-gard server; its dashboard shows the same jobs.

The division of work: qa-gard finds and reports, you fix. A failed check is evidence of a bug in the tested app, so fix the app's code and run the flow again. Never make a run pass by changing the flow: do not weaken or remove a check, and do not remove \`guess\` from a check (a guess rests on the implementation alone; a person confirms it). When you believe a flow itself is wrong, say so to the user instead.

The usual order for a repository: add_project, get_project, scan (once), then propose_flows or draft_flow and save_draft, try_draft, accept_draft, run_suite to see where things stand, fix the code, run_flow on the flow that failed, and run_suite once more at the end. Jobs take minutes: a tool that starts one waits a while and then answers with \`finished: false\`; wait_for_job goes on waiting. Runs cost model calls on the server's API key, so run what you need. Flows share the app and its data: never start a second run while one is going.

A git project holds flow groups (list_groups), each a checkout of a branch with flows of its own. Give a group where a tool takes \`project\`; run_suite on a group brings it up to date first.`;

const text = (value: unknown): CallToolResult => ({
	content: [{ type: 'text', text: typeof value === 'string' ? value : JSON.stringify(value, null, 2) }],
});

const failure = (error: unknown): CallToolResult => ({
	isError: true,
	content: [
		{
			type: 'text',
			text:
				error instanceof ApiError
					? error.message
					: error instanceof ZodError
						? `The server's answer or the input is not what was expected: ${error.message}`
						: `Unexpected: ${error instanceof Error ? error.message : String(error)}`,
		},
	],
});

/** The MCP server: every tool of `tools`, answered through `client`. */
export function createServer(client: Client, options: Pick<ToolContext, 'sleep'> = {}): McpServer {
	const server = new McpServer({ name: 'qa-gard', version }, { instructions });
	for (const tool of tools) {
		server.registerTool(
			tool.name,
			{
				title: tool.title,
				description: tool.description,
				inputSchema: tool.input,
				annotations: {
					readOnlyHint: tool.readOnly === true,
					destructiveHint: tool.destructive === true,
					idempotentHint: tool.readOnly === true || tool.idempotent === true,
					openWorldHint: false,
				},
			},
			async (args: Record<string, unknown>, extra: { signal: AbortSignal }) => {
				try {
					const result = await tool.run(args, { client, ...options, signal: extra.signal });
					return isImage(result)
						? { content: [{ type: 'image', data: result.image, mimeType: result.mimeType }] }
						: text(result ?? 'Done.');
				} catch (error) {
					return failure(error);
				}
			},
		);
	}
	return server;
}
