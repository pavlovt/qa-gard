import { CodedError, type Login, type Usage } from '@qa-gard/core';
import { converse, type ModelClient, type OwnTool } from './conversation.js';
import type { PlaywrightBrowser } from './driver.js';
import { testerSystem } from './prompt.js';

const loginTask = (login: Login) => `Before the test starts, log in to the app as its "${login.role}" test account.

1. Open ${login.url}.
2. Type the user name "${login.username}" into its field.
3. Click the password field so that it has the focus, then call type_secret with what="password". It types the password into the focused field for you. You are never told the password, and you must not try to see it: do not use a "show password" control.
${
	login.hasTotp
		? '4. If the app asks for a one-time code (two-factor, authenticator app), click that field and call type_secret with what="totp". It types the code of this moment. If the app refuses the code, do that once more.'
		: '4. This account has no one-time code. If the app asks for one, that is a failure to report.'
}
5. Submit the form.
${login.hint ? `\nAbout logging in to this app: ${login.hint}\n` : ''}
Then call report_login. Use ok=true only if the app shows that you are logged in (the name of the user, a log-out control, a page only a logged-in user gets). Otherwise ok=false, with what the app said. Do nothing else in the app.`;

const typeSecret: OwnTool = {
	name: 'type_secret',
	description: 'Types a secret of the test account into the field that has the focus. You are not told the secret.',
	input_schema: {
		type: 'object',
		properties: { what: { type: 'string', enum: ['password', 'totp'] } },
		required: ['what'],
	},
};

const reportLogin: OwnTool = {
	name: 'report_login',
	description: 'Reports whether the login succeeded. Call it exactly once.',
	input_schema: {
		type: 'object',
		properties: {
			ok: { type: 'boolean' },
			note: { type: 'string', description: 'What shows that you are logged in, or what the app said. One sentence.' },
		},
		required: ['ok', 'note'],
	},
};

export type LogInOptions = {
	login: Login;
	client: ModelClient;
	/** The browser to log in with. It stays logged in afterwards. */
	browser: PlaywrightBrowser;
	model: string;
	baseUrl: string;
	language?: string | undefined;
	/** What is known about the app, as lines: it may say how logging in works. */
	knowledge?: readonly string[] | undefined;
	signal?: AbortSignal | undefined;
	onUsage?: ((usage: Usage) => void) | undefined;
	/** Called before every call to the model: a place to wait out a pause. */
	beforeTurn?: () => Promise<void>;
};

/**
 * Logs in with a test account. The model drives the form; the secrets are typed for it.
 *
 * Returns what takes the secrets out of a text. Whoever goes on with this browser passes
 * everything the model reads through it, and everything the model writes that is kept: the
 * app may show a secret back on any later page, or in a screenshot, where it is not taken out.
 */
export async function logIn({ login, browser, ...options }: LogInOptions): Promise<(text: string) => string> {
	const codes: string[] = [];
	const redact = (text: string) => codes.reduce((clean, code) => clean.split(code).join('•••'), login.redact(text));
	const report = await converse<Record<string, unknown>>({
		client: options.client,
		browser,
		model: options.model,
		system: testerSystem(options.baseUrl, options.language ?? 'en', options.knowledge ?? []),
		task: loginTask(login),
		tools: [typeSecret, reportLogin],
		onTool: async (name, input) => {
			if (name === 'report_login') return { done: input };
			const what = input.what === 'totp' ? 'totp' : 'password';
			if (what === 'totp' && !login.hasTotp) return { content: 'This account has no one-time code.', isError: true };
			const focused = await browser.page.evaluate(() => {
				const element = document.activeElement;
				return element instanceof HTMLInputElement || element instanceof HTMLTextAreaElement ? element.type : null;
			});
			if (!focused) return { content: 'No field has the focus. Click the field first.', isError: true };
			if (what === 'password' && focused !== 'password') {
				return {
					content: 'The focused field is not a password field. Click the password field first.',
					isError: true,
				};
			}
			const secret = await login.secret(what);
			// the account knows its password and its TOTP secret, but not which codes were typed
			if (what === 'totp') codes.push(secret);
			await browser.page.keyboard.type(secret);
			return { content: 'Typed.' };
		},
		nudge: 'Go on, and call report_login when you are done.',
		maxTurns: 20,
		signal: options.signal,
		onUsage: options.onUsage,
		...(options.beforeTurn ? { beforeTurn: options.beforeTurn } : {}),
		redact,
	});
	if (report?.ok !== true) {
		throw new CodedError('login_failed', {
			role: login.role,
			detail: redact(String(report?.note ?? 'The model did not finish logging in.')),
		});
	}
	return redact;
}

/** The input of a tool with every text in it passed through `redact`, however deep. */
export function redactInput<T>(value: T, redact: (text: string) => string): T {
	const clean = (item: unknown): unknown =>
		typeof item === 'string'
			? redact(item)
			: Array.isArray(item)
				? item.map(clean)
				: item && typeof item === 'object'
					? Object.fromEntries(Object.entries(item).map(([key, inner]) => [key, clean(inner)]))
					: item;
	return clean(value) as T;
}
