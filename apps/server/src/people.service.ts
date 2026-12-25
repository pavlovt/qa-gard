import { createInvites, hashToken } from 'brace-auth';
import { Injectable, inject } from 'hinojs';
import { Accounts, type Caller, invitedRole, type Role, type User } from './auth.js';
import { Database } from './db.js';
import { ADMIN, type Permission } from './permissions.js';
import { badRequest, conflict, forbidden, notFound } from './problems.js';
import { RoleError, type RoleInfo } from './roles.js';

export type Person = User & { createdAt: string; twoFactor: boolean };
/** An invite that has not been used. `reset` is a link that sets a new password for an account that exists. */
export type OpenInvite = { id: string; email: string; role: Role; reset: boolean; expiresAt: string };

type Row = { id: string; email: string; role: Role; created_at: string; totp_enabled_at: string | null };

/** What the roles refuse, as an answer of this API. */
function refusal(error: unknown): unknown {
	if (!(error instanceof RoleError)) return error;
	const role = error.params.role ?? '';
	const { code, params } = error;
	if (code === 'role_not_found') return notFound(code, `There is no role '${role}'`, params);
	if (code === 'role_exists') return conflict(code, `There is a role '${role}' already`, params);
	if (code === 'role_in_use') return conflict(code, `Someone has the role '${role}', or is invited with it`, params);
	if (code === 'role_built_in') return conflict(code, `The role '${role}' is built in and stays as it is`, params);
	if (code === 'permission_unknown') return badRequest(code, `There is no permission '${params.permission}'`, params);
	return badRequest(code, 'A role is named in lower-case letters, digits and hyphens', params);
}

/**
 * The people who sign in to qa-gard, the roles they have, and the links that let one in.
 * qa-gard sends no mail: an invite or a reset is a link that its maker hands over, and that
 * works once.
 *
 * Nobody gives what they do not have: whoever manages people can give, change or take away
 * only a role whose permissions are all among their own. So someone who was let manage people
 * cannot make themself, or a friend, an admin.
 */
/** How much of a session's hash names it. */
const SESSION_ID = 16;
export type SessionInfo = { id: string; expiresAt: string; current: boolean };

@Injectable()
export class PeopleService {
	private sql = inject(Database).sql;
	private accounts = inject(Accounts);
	private invites = createInvites(this.sql);
	// a link that gives an account away is good for a day, not for the week of an invite
	private resets = createInvites(this.sql, { days: 1 });
	private known = this.accounts.roles;

	/** Whether the first account is still to be made. */
	get empty() {
		return (this.sql.prepare('select count(*) as n from users').get() as { n: number }).n === 0;
	}

	list(): Person[] {
		const rows = this.sql
			.prepare('select id, email, role, created_at, totp_enabled_at from users order by created_at')
			.all() as Row[];
		return rows.map((row) => ({
			id: row.id,
			email: row.email,
			role: row.role,
			createdAt: row.created_at,
			twoFactor: row.totp_enabled_at !== null,
		}));
	}

	private async get(id: string): Promise<User> {
		const user = await this.accounts.accountById(id);
		if (!user) throw notFound('user_not_found', `There is no user ${id}`);
		return user;
	}

	/** Refuses when `permissions` holds one that `by` does not have. */
	private within(by: Caller, permissions: readonly string[]) {
		// one that does not exist is for the roles to refuse, in their own words
		const real = permissions.filter((permission) => this.known.permissions.includes(permission as Permission));
		const missing = real.find((permission) => !(by.permissions as readonly string[]).includes(permission));
		if (missing !== undefined) {
			throw forbidden('role_beyond_yours', `That takes the permission '${missing}', which you do not have`, {
				permission: missing,
			});
		}
	}

	/** Refuses a role that `by` may not hand out or take away, or that does not exist. */
	private mayGive(by: Caller, role: Role) {
		if (!this.known.has(role)) throw notFound('role_not_found', `There is no role '${role}'`, { role });
		this.within(by, this.known.permissionsOf(role));
	}

	/** Refuses to take the admin role from the last account that has it: nobody could give it back. */
	private keepsAnAdmin(user: User) {
		if (user.role !== ADMIN) return;
		const others = this.sql
			.prepare('select count(*) as n from users where role = ? and id <> ?')
			.get(ADMIN, user.id) as {
			n: number;
		};
		if (others.n === 0) throw conflict('role_last_admin', 'This is the only admin: make another one first');
	}

	/** Takes someone's account away, with their sessions. Nobody removes themself. */
	async remove(id: string, by: Caller) {
		const user = await this.get(id);
		if (user.id === by.id) throw conflict('cannot_remove_yourself', 'You cannot remove your own account');
		this.within(by, this.known.permissionsOf(user.role));
		this.keepsAnAdmin(user);
		this.sql.prepare('delete from users where id = ?').run(user.id);
	}

	/** Gives someone another role. It holds from their next request on. */
	async setRole(id: string, role: Role, by: Caller): Promise<Person> {
		const user = await this.get(id);
		this.within(by, this.known.permissionsOf(user.role));
		this.mayGive(by, role);
		if (role !== user.role) {
			this.keepsAnAdmin(user);
			this.sql.prepare('update users set role = ? where id = ?').run(role, user.id);
		}
		return this.list().find((person) => person.id === user.id) as Person;
	}

	async openInvites(): Promise<OpenInvite[]> {
		return (await this.invites.list()).map((invite) => ({
			id: invite.id,
			email: invite.email,
			role: invitedRole(invite.data),
			reset: invite.userId !== null,
			expiresAt: invite.expiresAt,
		}));
	}

	/** A link for a new person. The token is given this once; only its hash is kept. */
	async invite(email: string, role: Role, by: Caller) {
		this.mayGive(by, role);
		if (await this.accounts.accountByEmail(email))
			throw conflict('user_exists', `${email} has an account already`, { email });
		const { invite, token } = await this.invites.issue(email, { role }, { createdBy: by.id });
		return { id: invite.id, email, role, expiresAt: invite.expiresAt, token };
	}

	/**
	 * A link that sets a new password for someone who lost theirs. It ends their sessions when
	 * it is used. Whoever holds the link gets the account, so it is made only for an account
	 * that may do no more than its maker.
	 */
	async sessionsOf(id: string, by: Caller, token?: string) {
		const user = await this.get(id);
		if (user.id !== by.id) this.within(by, this.known.permissionsOf(user.role));
		return this.sessions(user.id, token);
	}

	/**
	 * Where an account is signed in: every browser, and every token of `pnpm mcp-token`. A
	 * session is known by the start of its hash, which lets nobody in; the token is never kept.
	 */
	sessions(userId: string, token?: string): SessionInfo[] {
		const current = token ? hashToken(token) : null;
		const rows = this.sql
			.prepare('select token_hash, expires_at from sessions where user_id = ? and expires_at > ? order by expires_at')
			.all(userId, new Date().toISOString()) as { token_hash: string; expires_at: string }[];
		return rows.map((row) => ({
			id: row.token_hash.slice(0, SESSION_ID),
			expiresAt: row.expires_at,
			current: row.token_hash === current,
		}));
	}

	/** Ends one session of an account, or with no `sessionId` all of them: whoever holds it is signed out at once. */
	async endSessions(id: string, by: Caller, sessionId?: string) {
		const user = by.id === id ? by : await this.get(id);
		// signing someone out is no more than removing them: only within what the caller may do
		if (user.id !== by.id) this.within(by, this.known.permissionsOf(user.role));
		const ended =
			sessionId === undefined
				? this.sql.prepare('delete from sessions where user_id = ?').run(user.id)
				: this.sql
						.prepare('delete from sessions where user_id = ? and substr(token_hash, 1, ?) = ?')
						.run(user.id, SESSION_ID, sessionId);
		if (sessionId !== undefined && !ended.changes) {
			throw notFound('session_not_found', `There is no session ${sessionId}`);
		}
	}

	async reset(id: string, by: Caller) {
		const user = await this.get(id);
		this.within(by, this.known.permissionsOf(user.role));
		const { invite, token } = await this.resets.issue(
			user.email,
			{ role: user.role },
			{ userId: user.id, createdBy: by.id },
		);
		return { id: invite.id, email: user.email, expiresAt: invite.expiresAt, token };
	}

	/**
	 * Takes a link back. Like removing someone, only within what the caller may do: who manages
	 * people with a lesser role does not undo an invite or a new password of an admin.
	 */
	async revoke(inviteId: string, by: Caller) {
		const invite = (await this.invites.list()).find((open) => open.id === inviteId);
		if (invite) {
			const role = invite.userId === null ? invitedRole(invite.data) : (await this.get(invite.userId)).role;
			this.within(by, this.known.permissionsOf(role));
		}
		if (!(await this.invites.revoke(inviteId))) throw notFound('invite_not_found', `There is no invite ${inviteId}`);
	}

	/** The permissions there are, and the roles made of them. */
	roles(): { permissions: readonly string[]; roles: RoleInfo[] } {
		return { permissions: this.known.permissions, roles: this.known.list() };
	}

	createRole(name: string, permissions: string[], by: Caller): RoleInfo {
		this.within(by, permissions);
		try {
			return this.known.create(name, permissions);
		} catch (error) {
			throw refusal(error);
		}
	}

	/** Changes a custom role, for everyone who has it. Neither what it had nor what it gets may be beyond its changer. */
	updateRole(name: string, permissions: string[], by: Caller): RoleInfo {
		this.within(by, [...this.known.permissionsOf(name), ...permissions]);
		try {
			return this.known.update(name, permissions);
		} catch (error) {
			throw refusal(error);
		}
	}

	async removeRole(name: string, by: Caller) {
		this.within(by, this.known.permissionsOf(name));
		const open = await this.openInvites();
		try {
			this.known.remove(name, (role) => open.some((invite) => invite.role === role));
		} catch (error) {
			throw refusal(error);
		}
	}
}
