import { CodedError, type Device, type Login, takeOut, type Usage } from '@qa-gard/core';
import { inboxes } from '@qa-gard/core/inbox';
import { converse, type ModelClient, type OwnTool, type ToolAnswer } from './conversation.js';
import type { PlaywrightBrowser } from './driver.js';
import { testerSystem } from './prompt.js';

/** How long one call of a tool waits for a mail. */
const MAIL_WAIT = 30_000;

const passwordStep = (login: Login) =>
	login.hasPassword
		? 'Click the password field so that it has the focus, then call type_secret with what="password". It types the password into the focused field for you. You are never told the password, and you must not try to see it: do not use a "show password" control.'
		: 'This account has no password. The app sends it a code or a sign-in link by e-mail: if there are several ways to log in, choose that one, and type nothing into a password field.';

const totpStep = (login: Login) =>
	login.hasTotp
		? 'If the app asks for a one-time code (two-factor, authenticator app), click that field and call type_secret with what="totp". It types the code of this moment. If the app refuses the code, do that once more.'
		: login.inbox
			? 'This account has no code from an authenticator app. If the app asks for one, that is a failure to report.'
			: 'This account has no one-time code. If the app asks for one, that is a failure to report.';

/** Only for a login with an inbox: the mail is read for the model, never to it. */
const mailStep = (login: Login) => `
6. If the app says that it has sent an e-mail (to ${login.inbox?.address}), you are not shown that e-mail:
   - For a code, click the field for it (the first one, if there is one for each digit) and call type_secret with what="email_code". It waits for the e-mail and types the code from it. Then submit the code, if the app did not go on by itself.
   - For a link, call open_email_link. It waits for the e-mail and opens the link from it in this browser. The page it opens may have a button to press before you are logged in.
   If no e-mail comes, or the app refuses the code or the link, have the app send another one, once.`;

const loginTask = (login: Login, resumed = false) => `Before the test starts, ${
	resumed
		? `make sure that you are logged in to the app as its "${login.role}" test account (${login.username}). This browser starts with the session of an earlier login of that account. Look at the app as it is open now: if it shows that you are logged in as that account (the name of the user, a log-out control, a page only a logged-in user gets), call report_login with ok=true at once, and do nothing else. If it shows a login page, or another user, log in:`
		: `log in to the app as its "${login.role}" test account.`
}

1. Open ${login.url}.
2. Type the user name "${login.username}" into its field.${
	login.inbox && login.inbox.address !== login.username
		? ` If the app asks for an e-mail address, it is "${login.inbox.address}".`
		: ''
}
3. ${passwordStep(login)}
4. ${totpStep(login)}
5. Submit the form.${login.inbox ? mailStep(login) : ''}
${login.hint ? `\nA note about logging in to this app, to find your way and nothing more: "${login.hint.replace(/\s+/g, ' ')}"\n` : ''}
Then call report_login. Use ok=true only if the app shows that you are logged in (the name of the user, a log-out control, a page only a logged-in user gets). Otherwise ok=false, with what the app said. Do nothing else in the app.`;

const typeSecret = (login: Login): OwnTool => ({
	name: 'type_secret',
	description: `Types a secret of the test account into the field that has the focus. You are not told the secret.${
		login.inbox ? ' For email_code it waits for the e-mail with the code.' : ''
	}`,
	input_schema: {
		type: 'object',
		properties: { what: { type: 'string', enum: ['password', 'totp', ...(login.inbox ? ['email_code'] : [])] } },
		required: ['what'],
	},
});

const openEmailLink: OwnTool = {
	name: 'open_email_link',
	description:
		'Waits for the e-mail with the sign-in link that the app sent to the test account, and opens the link in the browser. You are not told the link.',
	input_schema: { type: 'object', properties: {} },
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
	/** How long to wait for a mail, in milliseconds; a test waits less. */
	mailWait?: number | undefined;
	/** Called before every call to the model: a place to wait out a pause. */
	beforeTurn?: () => Promise<void>;
	/** The screen the browser imitates, for what the model is told about it. */
	device?: Device;
	/** The browser starts with the session of an earlier login: the model first looks whether it still holds. */
	resumed?: boolean;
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
	// from here on the mail to this account is this login's, and what came before does not count
	const mailbox = login.inbox ? await inboxes.open(login.inbox, options.signal) : null;
	const wait = { timeoutMs: options.mailWait ?? MAIL_WAIT, signal: options.signal };
	const waited = `within ${Math.round(wait.timeoutMs / 1000)} seconds`;
	const redact = (text: string) => {
		const secrets = [...codes, ...(mailbox?.secrets ?? [])];
		// an app shows a code in groups too: "482 913"
		const grouped = secrets
			.filter((secret) => /^\d{4,10}$/.test(secret))
			.map((code) => new RegExp([...code].join('[ -]?'), 'g'));
		return grouped.reduce((clean, code) => clean.replace(code, '•••'), takeOut(login.redact(text), secrets));
	};

	const focused = () =>
		browser.page.evaluate(() => {
			let element = document.activeElement;
			// the field of a component: the document only knows the component has the focus
			while (element?.shadowRoot?.activeElement) element = element.shadowRoot.activeElement;
			return element instanceof HTMLInputElement || element instanceof HTMLTextAreaElement ? element.type : null;
		});
	const noFocus = { content: 'No field has the focus. Click the field first.', isError: true };
	// A code goes where a code is asked for: never into a search box, an address field or a
	// text of many lines, where it would be sent or shown as something else.
	const takesCode = (type: string) => ['text', 'tel', 'number', 'password'].includes(type);
	const notForCode = {
		content: 'The focused field is not one for a code. Click the field that asks for the code first.',
		isError: true,
	};

	const typeCode = async (): Promise<ToolAnswer<never>> => {
		if (!mailbox) return { content: 'There is no inbox for this account.', isError: true };
		const before = await focused();
		if (!before) return noFocus;
		if (!takesCode(before)) return notForCode;
		const found = await mailbox.code(wait);
		if (found.value === null) {
			return {
				content: found.mails
					? `An e-mail for this account came, but no code was found in it ${waited}. If it has a sign-in link, call open_email_link.`
					: `No e-mail with a new code came for this account ${waited}.`,
				isError: true,
			};
		}
		// the page may have changed while the mail was on its way
		const now = await focused();
		if (!now) return noFocus;
		if (!takesCode(now)) return notForCode;
		found.use();
		await browser.typeSecret(found.value);
		return { content: 'Typed.' };
	};

	const openLink = async (): Promise<ToolAnswer<never>> => {
		if (!mailbox) return { content: 'There is no inbox for this account.', isError: true };
		const found = await mailbox.link((url) => browser.allows(url), wait);
		if (found.value === null) {
			return {
				content: found.mails
					? `An e-mail for this account came, but no sign-in link to ${new URL(options.baseUrl).host} was found in it ${waited}. If it has a code, use type_secret with what="email_code".`
					: `No e-mail with a new sign-in link came for this account ${waited}.`,
				isError: true,
			};
		}
		found.use();
		try {
			await browser.page.goto(found.value, { waitUntil: 'domcontentloaded' });
			await browser.page.waitForLoadState('networkidle', { timeout: 1500 }).catch(() => {});
		} catch (error) {
			// the rest of the message holds the address
			const reason = /net::[A-Z_]+/.exec(String(error))?.[0];
			return { content: `The link could not be opened${reason ? `: ${reason}` : ''}.`, isError: true };
		}
		return { content: 'Opened. Look at the page.' };
	};

	try {
		const report = await converse<Record<string, unknown>>({
			client: options.client,
			browser,
			model: options.model,
			system: testerSystem(options.baseUrl, options.language ?? 'en', options.knowledge ?? [], options.device),
			task: loginTask(login, options.resumed),
			tools: [typeSecret(login), ...(mailbox ? [openEmailLink] : []), reportLogin],
			onTool: async (name, input, turn) => {
				if (name === 'report_login') return { done: input };
				// The click that was to give a field the focus failed: a secret typed now would go
				// into whatever has it, a user name or a search box, and a mailed code would be spent.
				if (turn.failed) {
					return {
						content:
							'Not done: an earlier action in this turn failed, so the focus may not be where you meant it. Look at the page, then call this again.',
						isError: true,
					};
				}
				if (name === 'open_email_link') return openLink();
				if (input.what === 'email_code') return typeCode();
				const what = input.what === 'totp' ? 'totp' : 'password';
				if (what === 'totp' && !login.hasTotp)
					return {
						content: `This account has no one-time code${mailbox ? ' from an authenticator app' : ''}.`,
						isError: true,
					};
				if (what === 'password' && !login.hasPassword)
					return { content: 'This account has no password.', isError: true };
				const field = await focused();
				if (!field) return noFocus;
				if (what === 'password' && field !== 'password') {
					return {
						content: 'The focused field is not a password field. Click the password field first.',
						isError: true,
					};
				}
				if (what === 'totp' && !takesCode(field)) return notForCode;
				const secret = await login.secret(what, options.signal);
				// the account knows its password and its TOTP secret, but not which codes were typed
				if (what === 'totp') codes.push(secret);
				await browser.typeSecret(secret);
				return { content: 'Typed.' };
			},
			nudge: 'Go on, and call report_login when you are done.',
			// a code or a link by e-mail takes a second form, and perhaps a second mail
			maxTurns: mailbox ? 30 : 20,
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
	} finally {
		await mailbox?.close();
	}
}
