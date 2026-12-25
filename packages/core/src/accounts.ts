import { z } from 'zod';
import type { ProjectConfig } from './project.js';
import { parseTotp, totp, totpRemaining } from './totp.js';

/**
 * A test account of the tested app, for one role. It is a secret: it is kept beside the
 * run history or in the environment, never in the repository, and its password and TOTP
 * secret are never given to a model, written to an event or returned by the server.
 */
export const Account = z.object({
	username: z.string().min(1),
	/** Left out when the account logs in with a code or a link sent by e-mail, which takes a test inbox. */
	password: z.string().min(1).optional(),
	/**
	 * The secret of the account's authenticator, when it logs in with a one-time code: in
	 * base32, or as the `otpauth://totp/...` link of the QR code.
	 */
	totp: z
		.string()
		.optional()
		.refine((secret) => {
			if (!secret) return true;
			try {
				parseTotp(secret);
				return true;
			} catch {
				return false;
			}
		}, 'The TOTP secret is not base32, nor an otpauth://totp/ link'),
	/** Where the app sends this account's mail, when the user name is not that address. */
	email: z
		.string()
		.regex(/^[^\s@<>]+@[^\s@<>]+$/, 'Not an e-mail address')
		.optional(),
});
export type Account = z.infer<typeof Account>;

/** The address the app sends this account's mail to, or null when it is not known. */
const addressOf = (account: Account) => account.email ?? (account.username.includes('@') ? account.username : null);

/** What may be said about an account: never its password or its TOTP secret. */
export type AccountInfo = {
	role: string;
	username: string | null;
	/** Where its mail goes, when that is not the user name. */
	email: string | null;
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
	email: `QA_GARD_ACCOUNT_${roleKey(role)}_EMAIL`,
});

/**
 * The account of a role as the environment gives it, or null when there is no user name.
 * Whether it can do without a password is for `accountProblem` to say, which knows the config.
 */
export function accountFromEnv(role: string, env: Record<string, string | undefined>): Account | null {
	const names = accountVariables(role);
	const username = env[names.username];
	const password = env[names.password];
	if (!username) return null;
	const secret = env[names.totp];
	const email = env[names.email];
	return {
		username,
		...(password ? { password } : {}),
		...(secret ? { totp: secret } : {}),
		...(email ? { email } : {}),
	};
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
	/** False for an account that logs in with what the app sends by e-mail. */
	hasPassword: boolean;
	hasTotp: boolean;
	/** The test inbox and the address the app sends this account's mail to, when the config has one. */
	inbox?: { port: number; address: string };
	/** The secret to type now. For `totp` it is the code of this moment. */
	secret: (name: SecretName, signal?: AbortSignal) => Promise<string>;
	/** Takes the password and the TOTP secret out of a text, for everything a model reads or writes while logged in. */
	redact: (text: string) => string;
};

/** Takes secrets out of a text, in every spelling an app is likely to show them in. */
export function takeOut(text: string, secrets: readonly string[]): string {
	// `%2F` is as good as `%2f`
	const lower = (encoded: string) => encoded.replace(/%[0-9A-F]{2}/g, (code) => code.toLowerCase());
	const html = (plain: string) =>
		plain.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c] ?? c);
	const spellings = secrets.flatMap((secret) => [
		secret,
		// in an address: as a script writes it, and as a form does. Half of a character cannot be
		// written there, and is sent as a replacement for it.
		encodeURIComponent(secret.replace(/\p{Surrogate}/gu, '\ufffd')),
		new URLSearchParams({ p: secret }).toString().slice(2),
		// between quotes, as the page is read to the model
		JSON.stringify(secret).slice(1, -1),
		// in the source of a page
		html(secret),
	]);
	const encoded = spellings.map(lower);
	return [...new Set([...spellings, ...encoded])]
		.filter(Boolean)
		.sort((a, b) => b.length - a.length)
		.reduce((rest, spelling) => rest.split(spelling).join('•••'), text);
}

/** Takes the password and the TOTP secret of an account out of a text. */
function redactor({ password, totp }: Account) {
	// an app shows the key in groups, and in either case: "jbsw y3dp"
	const key = totp ? parseTotp(totp).secret.replace(/[^a-z2-7]/gi, '') : undefined;
	const grouped = key ? new RegExp([...key].join('[\\s-]*'), 'gi') : null;
	return (text: string) => {
		const clean = password ? takeOut(text, [password]) : text;
		return grouped ? clean.replace(grouped, '•••') : clean;
	};
}

/** The roles of the config that a run logs in for. */
export const loginRoles = (config: ProjectConfig) => config.login?.roles ?? [];

/**
 * Why a run with this role cannot log in, or null when it can or does not have to. An
 * account without a password needs a test inbox, and an address for the app to write to.
 */
export function accountProblem(
	config: ProjectConfig,
	role: string | undefined,
	account: Account | null,
): 'account_missing' | 'account_no_password' | null {
	if (!role || !config.login?.roles.includes(role)) return null;
	if (!account) return 'account_missing';
	return account.password || (config.login.inbox && addressOf(account)) ? null : 'account_no_password';
}

/**
 * The login of a run with this role, or null when the role is not one the config logs in
 * for (a visitor, or a role qa-gard only tells the model about), or its account cannot log in.
 */
/** Waits, unless the signal ends the wait first: then it throws the signal's reason. */
const wait = (ms: number, signal?: AbortSignal) =>
	new Promise<void>((resolve, reject) => {
		if (signal?.aborted) return reject(signal.reason);
		const stop = () => {
			clearTimeout(timer);
			reject(signal?.reason);
		};
		const timer = setTimeout(() => {
			signal?.removeEventListener('abort', stop);
			resolve();
		}, ms);
		signal?.addEventListener('abort', stop, { once: true });
	});

export function loginFor(config: ProjectConfig, role: string | undefined, account: Account | null): Login | null {
	if (!role || !account || !config.login?.roles.includes(role) || accountProblem(config, role, account)) return null;
	const { url, hint, inbox } = config.login;
	const address = addressOf(account);
	/** The one-time code that was given out last. */
	let lastCode: string | undefined;
	return {
		role,
		url,
		...(hint ? { hint } : {}),
		username: account.username,
		hasPassword: Boolean(account.password),
		hasTotp: Boolean(account.totp),
		...(inbox && address ? { inbox: { port: inbox.port, address } } : {}),
		secret: async (name, signal) => {
			if (name === 'password') {
				if (!account.password) throw new Error('This account has no password');
				return account.password;
			}
			if (!account.totp) throw new Error('This account has no TOTP secret');
			// A code about to expire could be refused by the time it is submitted, and one that
			// was typed already is refused the second time: wait for the next one.
			const { secret, ...how } = parseTotp(account.totp);
			const left = totpRemaining(Date.now(), how.period);
			if (left < 4000 || totp(secret, Date.now(), how) === lastCode) {
				await wait(left + 200, signal);
			}
			lastCode = totp(secret, Date.now(), how);
			return lastCode;
		},
		redact: redactor(account),
	};
}
