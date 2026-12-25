import { inject, type Middleware } from 'hinojs';
import { Auth } from 'hinojs/auth';
import { AuditLog } from './audit.js';
import { CurrentUser } from './auth.js';
import { Env } from './env.js';
import { notFound, tooMany } from './problems.js';

/**
 * What every answer says to the browser. No page may show qa-gard in a frame, so nothing can
 * be laid over its buttons; no address of it is told to the site a link leads to, as an
 * invite's address is its secret; and a file is what its type says, never a guess.
 */
export const securityHeaders = {
	'Content-Security-Policy': "frame-ancestors 'none'",
	'X-Frame-Options': 'DENY',
	'Referrer-Policy': 'no-referrer',
	'X-Content-Type-Options': 'nosniff',
} as const;

const CHANGES = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);

/** The requests that start what costs money or works the tested app: a job, a set of them, a call to a model. */
const STARTS =
	/^\/api\/(?:projects\/[^/]+\/(?:scan|explore|propose|draft|hunt|suites|drafts\/[^/]+\/try|flows\/[^/]+\/(?:runs|repeats|breaks(?:\/hunt|\/runs|\/[^/]+\/runs)?))|groups\/[^/]+\/update)$/;
const MINUTE = 60_000;

/**
 * Around every request: the headers above on every answer, no sign-in routes when sign-in is
 * off, and a line in the audit log for every change that was made, with who made it. The
 * routes of sign-in write their own lines, with more to say.
 */
export class Shield implements Middleware {
	private env = inject(Env);
	private audit = inject(AuditLog);
	private auth = inject(Auth);
	/** When each caller started something in the last minute. */
	private starts = new Map<string, number[]>();

	/** Refuses the start that is one too many in a minute for whoever asks. */
	private async count(c: Parameters<Middleware['use']>[0]) {
		const most = this.env.QA_GARD_START_LIMIT ?? 60;
		if (!most) return;
		const user = await this.auth.find(c, CurrentUser);
		const key = user?.id ?? this.audit.addressOf(c) ?? 'anyone';
		const now = Date.now();
		const recent = (this.starts.get(key) ?? []).filter((at) => now - at < MINUTE);
		if (recent.length >= most) {
			this.starts.set(key, recent);
			const seconds = Math.ceil((MINUTE - (now - (recent[0] ?? now))) / 1000);
			throw tooMany('too_many_starts', `More than ${most} starts in a minute: wait ${seconds} seconds`, {
				most,
				seconds,
			});
		}
		recent.push(now);
		this.starts.set(key, recent);
		// callers that went away are not remembered
		if (this.starts.size > 1000) {
			for (const [name, times] of this.starts) if (times.every((at) => now - at >= MINUTE)) this.starts.delete(name);
		}
	}

	async use(...[c, next]: Parameters<Middleware['use']>) {
		const path = c.req.path;
		const signIn = path === '/api/auth' || path.startsWith('/api/auth/');
		try {
			// With sign-in off nobody has an account, and none must be made: a page of another
			// site could otherwise make the first one, and wait for sign-in to be turned on.
			if (signIn && this.env.QA_GARD_AUTH === 'off') {
				throw notFound('sign_in_off', 'Sign-in is turned off on this server');
			}
			if (c.req.method === 'POST' && STARTS.test(path)) await this.count(c);
			await next();
		} finally {
			// for a refusal thrown here the answer is written later: it takes these over
			for (const [name, value] of Object.entries(securityHeaders)) c.res.headers.set(name, value);
		}
		if (!CHANGES.has(c.req.method) || signIn || !path.startsWith('/api/') || c.res.status >= 400) return;
		const user = await this.auth.find(c, CurrentUser);
		this.audit.record(
			{
				action: `${c.req.method} ${path.slice('/api'.length)}`,
				actor: user?.email ?? '',
				details: { status: c.res.status },
			},
			c,
		);
	}
}
