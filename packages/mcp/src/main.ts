import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { createClient } from './client.js';
import { createServer } from './server.js';

// The MCP server of qa-gard, on stdin and stdout: a client such as Claude Code or Claude
// Desktop starts it. It does no testing itself; it calls the qa-gard server, which must run.
//   QA_GARD_URL    where that server is; by default http://127.0.0.1:4310
//   QA_GARD_TOKEN  what `pnpm mcp-token <email>` printed; not needed with QA_GARD_AUTH=off
// stdout carries the protocol, so anything said to a person goes to stderr.
const url = process.env.QA_GARD_URL?.trim() || 'http://127.0.0.1:4310';
const token = process.env.QA_GARD_TOKEN?.trim() || undefined;
if (token && /\s/.test(token)) {
	// more than the token was copied, such as the line pnpm prints before it
	console.error('qa-gard MCP server: QA_GARD_TOKEN must be the token alone, the last line `pnpm mcp-token` prints.');
	process.exit(2);
}

const server = createServer(createClient({ url, ...(token ? { token } : {}) }));
await server.connect(new StdioServerTransport());
// the client that started this is gone, or asks it to end: nothing is left to answer
const end = () => void server.close().finally(() => process.exit(0));
for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP'] as const) process.once(signal, end);
process.stdin.once('end', end).once('close', end);
console.error(`qa-gard MCP server: talking to ${url}${token ? ' with a token' : ''}`);
