import type { DatabaseSync } from 'node:sqlite';
import { createTables } from 'brace-auth';
import { cookieSession, createAuth } from 'brace-auth/hono';
import { braceAuthToken, userKey } from 'hinojs/brace-auth';
import type { Env } from './env.js';

/** `owner` invites and removes people; `member` does everything else. */
export type Role = 'owner' | 'member';
/** Someone who signs in to qa-gard itself. Not a test account of a tested app: those are `accounts`. */
export type User = { id: string; email: string; role: Role };

/** Who everybody is when sign-in is off: the one person at this machine. */
export const localUser: User = { id: 'local', email: 'local', role: 'owner' };

/**
 * Sign-in for qa-gard itself, kept by brace-auth in the same database as the run history.
 * The session is an `HttpOnly` cookie, because the dashboard calls the API from the browser,
 * and its event streams and screenshots cannot send a header.
 */
export function makeAuth(db: DatabaseSync, env: Pick<Env, 'QA_GARD_AUTH' | 'QA_GARD_ORIGIN'>) {
	createTables(db);
	const columns = (db.prepare('pragma table_info(users)').all() as { name: string }[]).map((column) => column.name);
	if (!columns.includes('role')) db.exec("alter table users add column role text not null default 'member'");

	const auth = createAuth<User>(db, {
		issuer: 'qa-gard',
		columns: ['role'],
		// the first account is the owner's; after that only an invite makes one
		newAccount: (how) =>
			how.via === 'setup'
				? { role: 'owner' }
				: how.via === 'invite'
					? { role: how.data.role === 'owner' ? 'owner' : 'member' }
					: null,
		me: () => ({}),
		session: cookieSession({
			name: 'qa_gard_session',
			path: '/api',
			sameSite: 'Strict',
			origins: env.QA_GARD_ORIGIN ? [env.QA_GARD_ORIGIN] : [],
		}),
	});
	if (env.QA_GARD_AUTH === 'on') return auth;
	// Sign-in is off: every request is the person at this machine. The check against requests
	// that other sites start stays, as it needs no session.
	return { ...auth, userOf: (): User | undefined => localUser };
}

export type AuthInstance = ReturnType<typeof makeAuth>;
/** The signed-in person of a request: `CurrentUser.get(c)` on a guarded route. */
export const CurrentUser = userKey<AuthInstance>();
/** brace-auth's instance, for a service. */
export const Accounts = braceAuthToken<AuthInstance>();
