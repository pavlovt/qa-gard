import { randomBytes, randomUUID } from 'node:crypto';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { createTables, hashToken } from 'brace-auth';
import { parseConfig } from 'hinojs';
import { envSchema } from './env.js';

// For a program that calls the API in someone's name, such as the MCP server: run on the
// machine that has the data folder, it prints a token for `QA_GARD_TOKEN`. Being able to
// run it is the proof. The token is a session of that account, sent as `Authorization: Bearer`:
// it ends when its days are over, and with every other session when the password changes.
//   pnpm mcp-token ana@example.com [--days 90]
const args = process.argv.slice(2);
const daysAt = args.indexOf('--days');
const days = daysAt === -1 ? 90 : Number(args[daysAt + 1]);
const email = args
	// without `--days` nothing is its value: the first argument is then the email
	.find((arg, index) => !arg.startsWith('--') && (daysAt === -1 || index !== daysAt + 1))
	?.trim()
	.toLowerCase();
if (!email || !Number.isInteger(days) || days < 1 || days > 365) {
	console.error('Usage: pnpm mcp-token <email> [--days <1 to 365, by default 90>]');
	process.exit(2);
}
const env = parseConfig(envSchema);
mkdirSync(env.QA_GARD_DATA, { recursive: true });
const db = new DatabaseSync(join(env.QA_GARD_DATA, 'qa-gard.db'));
// the server may be writing to the same file: wait for it
db.exec('pragma foreign_keys = on; pragma busy_timeout = 5000');
await createTables(db);
const user = db.prepare('select id from users where email = ?').get(email) as { id: string } | undefined;
if (!user) {
	console.error(`No account has the email ${email}.`);
	process.exit(1);
}
const token = randomBytes(32).toString('base64url');
const expiresAt = new Date(Date.now() + days * 86_400_000).toISOString();
db.prepare('insert into sessions (token_hash, user_id, expires_at, id, created_at) values (?, ?, ?, ?, ?)').run(
	hashToken(token),
	user.id,
	expiresAt,
	randomUUID(),
	new Date().toISOString(),
);
db.close();
// the explanation goes to stderr, so that the output alone is the token
console.error(`A token for ${email}, good until ${expiresAt}. Keep it like a password: set it as QA_GARD_TOKEN.`);
console.log(token);
