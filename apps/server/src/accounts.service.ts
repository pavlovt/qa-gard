import {
	Account,
	type AccountInfo,
	accountFromEnv,
	accountProblem,
	type Login,
	loginFor,
	loginRoles,
	type Project,
	type ProjectConfig,
} from '@qa-gard/core';
import { Injectable, inject } from 'hinojs';
import { Database } from './db.js';
import { badRequest, notFound } from './problems.js';

/** An empty password is none: the account logs in with what the app sends by e-mail. */
type Row = { role: string; username: string; password: string; totp: string | null; email: string | null };

/** A flow group has no accounts of its own: those of its git project are used. */
const ownerOf = (project: Project) => project.parentId ?? project.id;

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
		if (!row) return null;
		return {
			username: row.username,
			...(row.password ? { password: row.password } : {}),
			...(row.totp ? { totp: row.totp } : {}),
			...(row.email ? { email: row.email } : {}),
		};
	}

	/** The account of a role: the stored one, or else the one in the environment. */
	get(projectId: string, role: string): Account | null {
		return this.stored(projectId, role) ?? accountFromEnv(role, process.env);
	}

	/** What may be shown about the accounts of the roles the config logs in for. */
	list(project: Project, config: ProjectConfig | null): AccountInfo[] {
		return (config ? loginRoles(config) : []).map((role) => {
			const stored = this.stored(ownerOf(project), role);
			const account = stored ?? accountFromEnv(role, process.env);
			return {
				role,
				username: account?.username ?? null,
				email: account?.email ?? null,
				hasPassword: Boolean(account?.password),
				hasTotp: Boolean(account?.totp),
				source: stored ? 'stored' : account ? 'environment' : 'none',
			};
		});
	}

	/**
	 * Saves the account of a role. What is left out stays as it was; an empty TOTP secret or
	 * address removes it. An account without a password is taken only where one can log in.
	 */
	save(
		project: Project,
		config: ProjectConfig | null,
		role: string,
		input: { username: string; password?: string | null; totp?: string; email?: string },
	) {
		if (!config || !loginRoles(config).includes(role)) {
			throw badRequest('role_not_declared', `The config does not log in for the role '${role}'`, { role });
		}
		const before = this.stored(ownerOf(project), role);
		const secret = input.totp === undefined ? before?.totp : input.totp.trim() || undefined;
		const email = input.email === undefined ? before?.email : input.email.trim() || undefined;
		const password = input.password === null ? undefined : input.password || before?.password;
		const account = Account.safeParse({
			username: input.username,
			...(password ? { password } : {}),
			...(secret ? { totp: secret } : {}),
			...(email ? { email } : {}),
		});
		const invalid = (field: string) =>
			badRequest('account_invalid', `The ${field} of the account is missing or not valid`, { field });
		// the reason names the field, never what was typed into it
		if (!account.success) throw invalid(String(account.error.issues[0]?.path[0] ?? 'account'));
		if (accountProblem(config, role, account.data)) throw invalid(config.login?.inbox ? 'email' : 'password');
		this.sql
			.prepare(
				'insert into accounts (project_id, role, username, password, totp, email) values (?, ?, ?, ?, ?, ?) on conflict (project_id, role) do update set username = excluded.username, password = excluded.password, totp = excluded.totp, email = excluded.email',
			)
			.run(
				ownerOf(project),
				role,
				account.data.username,
				account.data.password ?? '',
				account.data.totp ?? null,
				account.data.email ?? null,
			);
	}

	remove(project: Project, role: string) {
		const done = this.sql.prepare('delete from accounts where project_id = ? and role = ?').run(ownerOf(project), role);
		if (done.changes === 0) throw notFound('account_missing', `No account is stored for the role '${role}'`, { role });
	}

	/**
	 * How a run with this role logs in: null for a role the config does not log in for.
	 * A role it does log in for must have an account that can, or the run is refused before it starts.
	 */
	login(project: Project, config: ProjectConfig, role: string | undefined): Login | null {
		const account = role ? this.get(ownerOf(project), role) : null;
		const problem = accountProblem(config, role, account);
		if (problem === 'account_missing') {
			throw badRequest(problem, `There is no test account for the role '${role}'`, { role: role ?? '' });
		}
		if (problem) {
			throw badRequest(problem, `The test account for the role '${role}' has no password`, { role: role ?? '' });
		}
		return loginFor(config, role, account);
	}

	/** How to log in as each role of the config, and the roles that have no account to do it with. */
	logins(project: Project, config: ProjectConfig): { logins: Login[]; missing: string[] } {
		const logins: Login[] = [];
		const missing: string[] = [];
		for (const role of new Set(loginRoles(config))) {
			const login = loginFor(config, role, this.get(ownerOf(project), role));
			if (login) logins.push(login);
			else missing.push(role);
		}
		return { logins, missing };
	}
}
