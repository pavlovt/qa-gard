import { isIP } from 'node:net';
import { hostname } from 'node:os';
import { message } from '@qa-gard/core';
import { ForbiddenException, inject, type Middleware } from 'hinojs';
import { Env } from './env.js';

/** A name as a URL has it, without the brackets of an IPv6 address and without the trailing dot. */
const bare = (name: string) =>
	name
		.toLowerCase()
		.replace(/^\[|\]$/g, '')
		.replace(/\.$/, '');

/**
 * Whether the server is meant to be reached under this name. A page on another site can point
 * its own domain at this machine (DNS rebinding); the browser then takes the two for one
 * site, and only the `Host` header still tells them apart. So a domain name is answered only
 * when it is known. An IP address is never the result of a domain, and is always answered.
 */
export function knownHost(name: string, env: Pick<Env, 'QA_GARD_HOST' | 'QA_GARD_ORIGIN' | 'QA_GARD_ALLOWED_HOSTS'>) {
	const host = bare(name);
	const machine = bare(hostname());
	return (
		isIP(host) !== 0 ||
		host === 'localhost' ||
		host.endsWith('.localhost') ||
		host === machine ||
		host === `${machine}.local` ||
		host === bare(env.QA_GARD_HOST) ||
		(env.QA_GARD_ALLOWED_HOSTS ?? '').split(',').some((other) => other.trim() && bare(other.trim()) === host) ||
		(env.QA_GARD_ORIGIN !== undefined && host === bare(new URL(env.QA_GARD_ORIGIN).hostname))
	);
}

/** Refuses a request made under a name the server does not know, before anything reads it. */
export class HostCheck implements Middleware {
	private env = inject(Env);

	async use(...[c, next]: Parameters<Middleware['use']>) {
		const name = new URL(c.req.url).hostname;
		if (!knownHost(name, this.env)) {
			const detail = `This server does not answer to the name ${bare(name)}. Set QA_GARD_ORIGIN to the address people open it at, or add the name to QA_GARD_ALLOWED_HOSTS.`;
			throw new ForbiddenException({ detail, ...message('host_not_allowed', { name: bare(name) }) });
		}
		await next();
	}
}
