import { z } from 'zod';
import type { ProjectConfig } from './project.js';
import { base32, totp, totpRemaining } from './totp.js';

/**
 * A test account of the tested app, for one role. It is a secret: it is kept beside the
 * run history or in the environment, never in the repository, and its password and TOTP
 * secret are never given to a model, written to an event or returned by the server.
 */
export const Account = z.object({
	username: z.string().min(1),
	password: z.string().min(1),
	/** The base32 secret of the account's authenticator, when it logs in with a one-time code. */
	totp: z
		.string()
		.optional()
		.refine((secret) => {
			if (!secret) return true;
			try {
				return base32(secret).length > 0;
			} catch {
				return false;
			}
		}, 'The TOTP secret is not base32'),
});
export type Account = z.infer<typeof Account>;

/** What may be said about an account: never its password or its TOTP secret. */
export type AccountInfo = {
	role: string;
	username: string | null;
	hasPassword: boolean;
	hasTotp: boolean;
	/** `stored`: saved from the dashboard. `environment`: read from the server's environment. `none`: missing. */
	source: 'stored' | 'environment' | 'none';
};

/** The part of a role's name that goes into its environment variables: `shop-admin` is `SHOP_ADMIN`. */
export const roleKey = (role: string) => role.toUpperCase().replace(/[^A-Z0-9]+/g, '_');

/** The names of the environment variables of a role's account. */
export const accountVariables = (role: string) => ({
	username: `QA_GARD_ACCOUNT_${roleKey(role)}_USERNAME`,
	password: `QA_GARD_ACCOUNT_${roleKey(role)}_PASSWORD`,
	totp: `QA_GARD_ACCOUNT_${roleKey(role)}_TOTP`,
});

/** The account of a role as the environment gives it, or null when the user name or the password is missing. */
export function accountFromEnv(role: string, env: Record<string, string | undefined>): Account | null {
	const names = accountVariables(role);
	const username = env[names.username];
	const password = env[names.password];
	if (!username || !password) return null;
	const secret = env[names.totp];
	return { username, password, ...(secret ? { totp: secret } : {}) };
}

export type SecretName = 'password' | 'totp';

/**
 * How a run logs in before its first step. The executor is given the user name, and a way
 * to have a secret typed into the page: it never holds the password as text it could pass on.
 */
export type Login = {
	role: string;
	/** Where the login page is: an address, or a path of the app. */
	url: string;
	/** What is particular about logging in to this app, from `config.yml`. */
	hint?: string;
	username: string;
	hasTotp: boolean;
	/** The secret to type now. For `totp` it is the code of this moment. */
	secret: (name: SecretName) => Promise<string>;
	/** Takes the password and the TOTP secret out of a text, for everything a model reads or writes while logged in. */
	redact: (text: string) => string;
};

/** Takes the secrets of an account out of a text, in every spelling an app is likely to show them in. */
function redactor(account: Account) {
	const { password } = account;
	const spellings = [
		password,
		// in an address: as a script writes it, and as a form does
		encodeURIComponent(password),
		new URLSearchParams({ p: password }).toString().slice(2),
		// between quotes, as the page is read to the model
		JSON.stringify(password).slice(1, -1),
	].sort((a, b) => b.length - a.length);
	// an app shows the key in groups, and in either case: "jbsw y3dp"
	const key = account.totp?.replace(/[^a-z2-7]/gi, '');
	const grouped = key ? new RegExp([...key].join('[\\s-]*'), 'gi') : null;
	return (text: string) => {
		const clean = spellings.reduce((rest, spelling) => rest.split(spelling).join('•••'), text);
		return grouped ? clean.replace(grouped, '•••') : clean;
	};
}

/** The roles of the config that a run logs in for. */
export const loginRoles = (config: ProjectConfig) => config.login?.roles ?? [];

/**
 * The login of a run with this role, or null when the role is not one the config logs in
 * for (a visitor, or a role qa-gard only tells the model about).
 */
export function loginFor(config: ProjectConfig, role: string | undefined, account: Account | null): Login | null {
	if (!role || !account || !config.login?.roles.includes(role)) return null;
	return {
		role,
		url: config.login.url,
		...(config.login.hint ? { hint: config.login.hint } : {}),
		username: account.username,
		hasTotp: Boolean(account.totp),
		secret: async (name) => {
			if (name === 'password') return account.password;
			if (!account.totp) throw new Error('This account has no TOTP secret');
			// a code about to expire could be refused by the time it is submitted: wait for the next one
			const left = totpRemaining();
			if (left < 4000) await new Promise((resolve) => setTimeout(resolve, left + 200));
			return totp(account.totp);
		},
		redact: redactor(account),
	};
}

/** Whether a run with this role needs an account that is not there. */
export const needsAccount = (config: ProjectConfig, role: string | undefined, account: Account | null) =>
	Boolean(role && config.login?.roles.includes(role) && !account);
