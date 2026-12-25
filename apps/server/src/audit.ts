import { appendFileSync, closeSync, fstatSync, openSync, readSync, renameSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { getConnInfo } from '@hono/node-server/conninfo';
import type { Context } from 'hono';
import { Injectable, inject } from 'hinojs';
import { Env } from './env.js';

/** One thing somebody did, as a line of the audit log. */
export type AuditEntry = {
	at: string;
	/** What was done, such as `auth.login_failed` or `role.update`. */
	action: string;
	/** Who did it: their email. Empty when nobody is known, as with a failed login. */
	actor: string;
	/** What it was done to: the id of a person or a project, the name of a role. */
	subject?: string;
	/** Where the request came from. */
	address?: string;
	details?: Record<string, unknown>;
};

/** A file larger than this is put aside as `audit.log.1`, which replaces the one before it. */
const MAX_BYTES = 5 * 1024 * 1024;
/** How many entries are kept when nothing is written to disk, and the most one answer holds. */
const MAX_ENTRIES = 500;

/** No control character ends a line of the log early, and no value fills it. */
const clean = (value: unknown): unknown => {
	if (typeof value === 'string') return value.slice(0, 500);
	if (Array.isArray(value)) return value.slice(0, 50).map(clean);
	if (value && typeof value === 'object') {
		return Object.fromEntries(
			Object.entries(value)
				.slice(0, 50)
				.map(([key, inner]) => [key.slice(0, 100), clean(inner)]),
		);
	}
	return value;
};

/**
 * Who signed in, who failed to, and who changed people, roles, projects and settings: JSON
 * lines in `audit.log` of the data folder. Nothing secret is written: no password, no token,
 * no address of a webhook. With `QA_GARD_DATA=:memory:` the last entries are kept in memory.
 */
@Injectable()
export class AuditLog {
	private env = inject(Env);
	private file = this.env.QA_GARD_DATA === ':memory:' ? null : join(this.env.QA_GARD_DATA, 'audit.log');
	private kept: AuditEntry[] = [];

	/** Never throws: a log that cannot be written must not fail what it describes. */
	record(entry: Omit<AuditEntry, 'at'>, c?: Context) {
		const address = entry.address ?? (c ? this.addressOf(c) : null);
		const full = clean({ at: new Date().toISOString(), ...entry, ...(address ? { address } : {}) }) as AuditEntry;
		if (!this.file) {
			this.kept.push(full);
			if (this.kept.length > MAX_ENTRIES) this.kept.shift();
			return;
		}
		try {
			if ((statSync(this.file, { throwIfNoEntry: false })?.size ?? 0) > MAX_BYTES) {
				renameSync(this.file, `${this.file}.1`);
			}
			appendFileSync(this.file, `${JSON.stringify(full)}\n`, { mode: 0o600 });
		} catch (error) {
			console.error(`qa-gard: the audit log could not be written: ${error instanceof Error ? error.message : error}`);
		}
	}

	/** The latest entries, newest first. */
	latest(limit = 100): AuditEntry[] {
		const count = Math.min(Math.max(1, limit), MAX_ENTRIES);
		if (!this.file) return this.kept.slice(-count).reverse();
		let text = '';
		try {
			const fd = openSync(this.file, 'r');
			try {
				// the end of the file is enough: an entry is a few hundred bytes
				const { size } = fstatSync(fd);
				const length = Math.min(size, count * 2048);
				const buffer = Buffer.alloc(length);
				readSync(fd, buffer, 0, length, size - length);
				text = buffer.toString('utf8');
			} finally {
				closeSync(fd);
			}
		} catch {
			return [];
		}
		const entries: AuditEntry[] = [];
		for (const line of text.split('\n')) {
			try {
				// the first line may be the end of an entry that was cut
				if (line) entries.push(JSON.parse(line) as AuditEntry);
			} catch {}
		}
		return entries.slice(-count).reverse();
	}

	/**
	 * Where a request came from: the other end of the connection. Behind a proxy that is the
	 * proxy, so with `QA_GARD_TRUST_PROXY=true` it is the last address of `X-Forwarded-For`,
	 * the one the proxy itself wrote. Anything before it is the client's own word.
	 */
	addressOf(c: Context): string | null {
		if (this.env.QA_GARD_TRUST_PROXY) {
			const last = c.req.header('x-forwarded-for')?.split(',').at(-1)?.trim();
			if (last) return last.slice(0, 100);
		}
		try {
			return getConnInfo(c).remote.address ?? null;
		} catch {
			// not a request of the node server: a test
			return null;
		}
	}
}
