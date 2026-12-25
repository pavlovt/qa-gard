import type { DatabaseSync } from 'node:sqlite';
import { createTables } from 'brace-auth';
import { cookieSession, createAuth } from 'brace-auth/hono';
import { braceAuthToken, userKey } from 'hinojs/brace-auth';
import type { AuditLog } from './audit.js';
import type { Env } from './env.js';
import { ADMIN, builtInRoles, MEMBER, type Permission, permissions } from './permissions.js';
import { createRoles } from './roles.js';

/** The name of a role: `admin`, `member`, `viewer`, or one that was made here. See `permissions.ts`. */
export type Role = string;
/** Someone who signs in to qa-gard itself. Not a test account of a tested app: those are `accounts`. */
export type User = { id: string; email: string; role: Role };
/** The person of a request, with what their role lets them do at this moment. */
export type Caller = User & { permissions: Permission[] };

/** Who everybody is when sign-in is off: the one person at this machine. */
export const localUser: Caller = { id: 'local', email: 'local', role: ADMIN, permissions: [...permissions] };

/** The role an invite carries, as it is known now. Before 0.20.0 the role that may do everything was `owner`. */
export const invitedRole = (data: Record<string, unknown>) =>
	data.role === 'owner' ? ADMIN : typeof data.role === 'string' ? data.role : MEMBER;

/**
 * Sign-in for qa-gard itself, kept by brace-auth in the same database as the run history.
 * The session is an `HttpOnly` cookie, because the dashboard calls the API from the browser,
 * and its event streams and screenshots cannot send a header.
 */
export async function makeAuth(
	db: DatabaseSync,
	env: Pick<Env, 'QA_GARD_AUTH' | 'QA_GARD_ORIGIN'>,
	audit?: Pick<AuditLog, 'record' | 'addressOf'>,
) {
	await createTables(db);
	const columns = (db.prepare('pragma table_info(users)').all() as { name: string }[]).map((column) => column.name);
	if (!columns.includes('role')) db.exec("alter table users add column role text not null default 'member'");
	// before 0.20.0 the role that may do everything was `owner`
	db.prepare('update users set role = ? where role = ?').run(ADMIN, 'owner');
	const roles = createRoles(db, { permissions, builtIn: builtInRoles });

	const auth = createAuth<User>(db, {
		issuer: 'qa-gard',
		columns: ['role'],
		// the first account is an admin's; after that only an invite makes one. A role that was
		// deleted since the invite was made gives the least there is.
		newAccount: (how) => {
			if (how.via === 'setup') return { role: ADMIN };
			if (how.via !== 'invite') return null;
			const role = invitedRole(how.data);
			return { role: roles.has(role) ? role : 'viewer' };
		},
		me: () => ({}),
		// the limits on sign-in count by address too, and every sign-in and refusal is written down
		...(audit
			? {
					addressOf: (c) => audit.addressOf(c),
					onEvent: (c, event) =>
						audit.record(
							{
								action: event.action,
								actor: event.actor ?? '',
								...(event.subjectId ? { subject: event.subjectId } : {}),
								...(event.details ? { details: event.details } : {}),
							},
							c,
						),
				}
			: {}),
		session: cookieSession({
			name: 'qa_gard_session',
			path: '/api',
			sameSite: 'Strict',
			origins: env.QA_GARD_ORIGIN ? [env.QA_GARD_ORIGIN] : [],
		}),
	});
	// what the role allows is read with every request: a change to a role holds at once
	const userOf = async (c: Parameters<typeof auth.userOf>[0]): Promise<Caller | undefined> => {
		const user = await auth.userOf(c);
		return user && { ...user, permissions: roles.permissionsOf(user.role) };
	};
	if (env.QA_GARD_AUTH === 'on') return { ...auth, userOf, roles };
	// Sign-in is off: every request is the person at this machine. The check against requests
	// that other sites start stays, as it needs no session.
	return { ...auth, userOf: (): Caller | undefined => localUser, roles };
}

export type AuthInstance = Awaited<ReturnType<typeof makeAuth>>;
/** The signed-in person of a request: `CurrentUser.get(c)` on a guarded route. */
export const CurrentUser = userKey<AuthInstance>();
/** brace-auth's instance, for a service. */
export const Accounts = braceAuthToken<AuthInstance>();
