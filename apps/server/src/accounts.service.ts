import {
	Account,
	type AccountInfo,
	accountFromEnv,
	type Login,
	loginFor,
	loginRoles,
	needsAccount,
	type Project,
	type ProjectConfig,
} from '@qa-gard/core';
import { Injectable, inject } from 'hinojs';
import { Database } from './db.js';
import { badRequest, notFound } from './problems.js';

type Row = { role: string; username: string; password: string; totp: string | null };

/**
 * The test accounts of the tested apps, one per project and role. They are kept in the
 * server's data folder, beside the run history and outside every repository, or read from
 * the environment. Nothing here returns a password or a TOTP secret to a caller of the
 * API: only whether there is one.
 */
@Injectable()
export class AccountService {
	private sql = inject(Database).sql;

	private stored(projectId: string, role: string): Account | null {
		const row = this.sql.prepare('select * from accounts where project_id = ? and role = ?').get(projectId, role) as
			| Row
			| undefined;
		return row ? { username: row.username, password: row.password, ...(row.totp ? { totp: row.totp } : {}) } : null;
	}

	/** The account of a role: the stored one, or else the one in the environment. */
	get(projectId: string, role: string): Account | null {
		return this.stored(projectId, role) ?? accountFromEnv(role, process.env);
	}

	/** What may be shown about the accounts of the roles the config logs in for. */
	list(project: Project, config: ProjectConfig | null): AccountInfo[] {
		return (config ? loginRoles(config) : []).map((role) => {
			const stored = this.stored(project.id, role);
			const account = stored ?? accountFromEnv(role, process.env);
			return {
				role,
				username: account?.username ?? null,
				hasPassword: Boolean(account),
				hasTotp: Boolean(account?.totp),
				source: stored ? 'stored' : account ? 'environment' : 'none',
			};
		});
	}

	/**
	 * Saves the account of a role. A password or a TOTP secret that is left out stays as
	 * it was; an empty TOTP secret removes it.
	 */
	save(
		project: Project,
		config: ProjectConfig | null,
		role: string,
		input: { username: string; password?: string; totp?: string },
	) {
		if (!config || !loginRoles(config).includes(role)) {
			throw badRequest('role_not_declared', `The config does not log in for the role '${role}'`, { role });
		}
		const before = this.stored(project.id, role);
		const secret = input.totp === undefined ? before?.totp : input.totp.trim() || undefined;
		const account = Account.safeParse({
			username: input.username,
			password: input.password || before?.password,
			...(secret ? { totp: secret } : {}),
		});
		if (!account.success) {
			// the reason names the field, never what was typed into it
			const field = String(account.error.issues[0]?.path[0] ?? 'account');
			throw badRequest('account_invalid', `The ${field} of the account is missing or not valid`, { field });
		}
		this.sql
			.prepare(
				'insert into accounts (project_id, role, username, password, totp) values (?, ?, ?, ?, ?) on conflict (project_id, role) do update set username = excluded.username, password = excluded.password, totp = excluded.totp',
			)
			.run(project.id, role, account.data.username, account.data.password, account.data.totp ?? null);
	}

	remove(project: Project, role: string) {
		const done = this.sql.prepare('delete from accounts where project_id = ? and role = ?').run(project.id, role);
		if (done.changes === 0) throw notFound('account_missing', `No account is stored for the role '${role}'`, { role });
	}

	/**
	 * How a run with this role logs in: null for a role the config does not log in for.
	 * A role it does log in for must have an account, or the run is refused before it starts.
	 */
	login(project: Project, config: ProjectConfig, role: string | undefined): Login | null {
		const account = role ? this.get(project.id, role) : null;
		if (needsAccount(config, role, account)) {
			throw badRequest('account_missing', `There is no test account for the role '${role}'`, { role: role ?? '' });
		}
		return loginFor(config, role, account);
	}

	/** How to log in as each role of the config, and the roles that have no account to do it with. */
	logins(project: Project, config: ProjectConfig): { logins: Login[]; missing: string[] } {
		const logins: Login[] = [];
		const missing: string[] = [];
		for (const role of new Set(loginRoles(config))) {
			const login = loginFor(config, role, this.get(project.id, role));
			if (login) logins.push(login);
			else missing.push(role);
		}
		return { logins, missing };
	}
}
