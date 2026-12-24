import { createInvites } from 'brace-auth';
import { Injectable, inject } from 'hinojs';
import { Accounts, type Role, type User } from './auth.js';
import { Database } from './db.js';
import { conflict, notFound } from './problems.js';

export type Person = User & { createdAt: string; twoFactor: boolean };
/** An invite that has not been used. `reset` is a link that sets a new password for an account that exists. */
export type OpenInvite = { id: string; email: string; role: Role; reset: boolean; expiresAt: string };

type Row = { id: string; email: string; role: Role; created_at: string; totp_enabled_at: string | null };

/**
 * The people who sign in to qa-gard, and the links that let one in. qa-gard sends no mail:
 * an invite or a reset is a link that its maker hands over, and that works once.
 */
@Injectable()
export class PeopleService {
	private sql = inject(Database).sql;
	private accounts = inject(Accounts);
	private invites = createInvites(this.sql);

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

	private get(id: string): User {
		const user = this.accounts.accountById(id);
		if (!user) throw notFound('user_not_found', `There is no user ${id}`);
		return user;
	}

	/** Takes someone's account away, with their sessions. Nobody removes themself, so an owner always remains. */
	remove(id: string, by: User) {
		const user = this.get(id);
		if (user.id === by.id) throw conflict('cannot_remove_yourself', 'You cannot remove your own account');
		this.sql.prepare('delete from users where id = ?').run(user.id);
	}

	openInvites(): OpenInvite[] {
		return this.invites.list().map((invite) => ({
			id: invite.id,
			email: invite.email,
			role: invite.data.role === 'owner' ? 'owner' : 'member',
			reset: invite.userId !== null,
			expiresAt: invite.expiresAt,
		}));
	}

	/** A link for a new person. The token is given this once; only its hash is kept. */
	invite(email: string, role: Role, by: User) {
		if (this.accounts.accountByEmail(email))
			throw conflict('user_exists', `${email} has an account already`, { email });
		const { invite, token } = this.invites.issue(email, { role }, { createdBy: by.id });
		return { id: invite.id, email, role, expiresAt: invite.expiresAt, token };
	}

	/** A link that sets a new password for someone who lost theirs. It ends their sessions when it is used. */
	reset(id: string, by: User | null) {
		const user = this.get(id);
		const { invite, token } = this.invites.issue(
			user.email,
			{ role: user.role },
			{ userId: user.id, createdBy: by?.id ?? null },
		);
		return { id: invite.id, email: user.email, expiresAt: invite.expiresAt, token };
	}

	revoke(inviteId: string) {
		if (!this.invites.revoke(inviteId)) throw notFound('invite_not_found', `There is no invite ${inviteId}`);
	}
}
