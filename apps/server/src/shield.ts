import { inject, type Middleware } from 'hinojs';
import { Auth } from 'hinojs/auth';
import { AuditLog } from './audit.js';
import { CurrentUser } from './auth.js';
import { Env } from './env.js';
import { notFound } from './problems.js';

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

/**
 * Around every request: the headers above on every answer, no sign-in routes when sign-in is
 * off, and a line in the audit log for every change that was made, with who made it. The
 * routes of sign-in write their own lines, with more to say.
 */
export class Shield implements Middleware {
	private env = inject(Env);
	private audit = inject(AuditLog);
	private auth = inject(Auth);

	async use(...[c, next]: Parameters<Middleware['use']>) {
		const path = c.req.path;
		const signIn = path === '/api/auth' || path.startsWith('/api/auth/');
		try {
			// With sign-in off nobody has an account, and none must be made: a page of another
			// site could otherwise make the first one, and wait for sign-in to be turned on.
			if (signIn && this.env.QA_GARD_AUTH === 'off') {
				throw notFound('sign_in_off', 'Sign-in is turned off on this server');
			}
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
