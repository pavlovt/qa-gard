import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { createInvites, createTables } from 'brace-auth';
import { parseConfig } from 'hinojs';
import { envSchema } from './env.js';

// For someone who cannot sign in and has nobody to ask: run on the machine that has the
// data folder, it prints a link that sets a new password. Being able to run it is the proof.
//   pnpm reset-password ana@example.com [--two-factor-off]
const args = process.argv.slice(2);
const email = args
	.find((arg) => !arg.startsWith('--'))
	?.trim()
	.toLowerCase();
if (!email) {
	console.error('Usage: pnpm reset-password <email> [--two-factor-off]');
	process.exit(2);
}
const env = parseConfig(envSchema);
mkdirSync(env.QA_GARD_DATA, { recursive: true });
const db = new DatabaseSync(join(env.QA_GARD_DATA, 'qa-gard.db'));
// the server may be writing to the same file: wait for it
db.exec('pragma foreign_keys = on; pragma busy_timeout = 5000');
await createTables(db);
const user = db.prepare('select id, role from users where email = ?').get(email) as
	| { id: string; role: string }
	| undefined;
if (!user) {
	console.error(`No account has the email ${email}.`);
	process.exit(1);
}
if (args.includes('--two-factor-off')) {
	db.prepare(
		'update users set totp_secret = null, totp_enabled_at = null, totp_step = null, backup_codes = null where id = ?',
	).run(user.id);
	console.log('Two-factor login is off for this account.');
}
const { token, invite } = await createInvites(db, { days: 1 }).issue(email, { role: user.role }, { userId: user.id });
db.close();
console.log(`Open this in the dashboard, at its own address. It works once, until ${invite.expiresAt}:`);
console.log(`  /invite/${token}`);
