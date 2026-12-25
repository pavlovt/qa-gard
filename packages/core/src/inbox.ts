/**
 * The test inbox: a mail server on this machine that the tested app sends its mail to, so
 * that a login can use the code or the link in it. Node only, like `app.ts`, so it is not
 * part of the package's index. Mail is kept in memory, only while a login waits for it, and
 * is never sent on.
 */
import { connect, createServer, type Server, type Socket } from 'node:net';
import { unlessAborted } from './abort.js';
import { findCode, findLink, linkSecrets, type Mail, parseMail } from './mail.js';
import { CodedError } from './message.js';
import { receiveMail, smtpLimits } from './smtp.js';

const HOST = '127.0.0.1';
/** More mail than this in one login, and the oldest is forgotten. */
const MAX_MAILS = 20;
/** More codes and links than this in one login, and the oldest are forgotten: an app that floods the inbox must not fill the memory. */
const MAX_SECRETS = 2000;

const same = (address: string) => address.trim().toLowerCase();

/** What was looked for in the mail, with what to call once it is used; or how many new mails did not have it. */
export type Found = { value: string; use: () => void } | { value: null; mails: number };
export type WaitOptions = { timeoutMs: number; signal?: AbortSignal | undefined };

/** The mail to one address during one login. */
export class Mailbox {
	/** What must be kept from the model: every code and link that came, used or not. */
	readonly secrets: string[] = [];
	#mails: { mail: Mail; at: number }[] = [];
	#count = 0;
	#used = new Set<string>();
	#last = { code: 0, link: 0 };
	#waiting = new Set<() => void>();
	#close: () => Promise<void>;

	constructor(close: () => Promise<void>) {
		this.#close = close;
	}

	receive(mail: Mail) {
		const code = findCode(mail);
		if (code) this.#keep([code]);
		for (const { url } of mail.links) this.#keep(linkSecrets(url));
		this.#mails.push({ mail, at: ++this.#count });
		if (this.#mails.length > MAX_MAILS) this.#mails.shift();
		for (const wake of [...this.#waiting]) wake();
	}

	#keep(secrets: string[]) {
		for (const secret of secrets) if (!this.secrets.includes(secret)) this.secrets.push(secret);
		if (this.secrets.length > MAX_SECRETS) this.secrets.splice(0, this.secrets.length - MAX_SECRETS);
	}

	/** The code of the newest mail that has one, waiting for a mail when none is there. */
	code(options: WaitOptions): Promise<Found> {
		return this.#find('code', findCode, options);
	}

	/** The sign-in link of the newest mail that has one the app may open. */
	link(allowed: (url: string) => boolean, options: WaitOptions): Promise<Found> {
		return this.#find('link', (mail) => findLink(mail, allowed), options);
	}

	/** Ends the login's claim on the address: mail that comes afterwards is not kept. */
	async close() {
		this.#mails = [];
		await this.#close();
	}

	async #find(kind: 'code' | 'link', find: (mail: Mail) => string | null, options: WaitOptions): Promise<Found> {
		const { timeoutMs, signal } = options;
		const deadline = Date.now() + timeoutMs;
		for (;;) {
			signal?.throwIfAborted();
			// a mail older than the one last used was overtaken by it: its code no longer works
			const fresh = this.#mails.filter(({ at }) => at > this.#last[kind]).reverse();
			for (const { mail, at } of fresh) {
				const value = find(mail);
				if (!value || this.#used.has(value)) continue;
				return {
					value,
					use: () => {
						this.#used.add(value);
						if (kind === 'link') this.#keep(linkSecrets(value, true));
						this.#last[kind] = Math.max(this.#last[kind], at);
					},
				};
			}
			const left = deadline - Date.now();
			if (left <= 0) return { value: null, mails: fresh.length };
			let wake = () => {};
			let timer: NodeJS.Timeout | undefined;
			const woken = new Promise<void>((resolve) => {
				wake = resolve;
				timer = setTimeout(resolve, left);
			});
			this.#waiting.add(wake);
			try {
				await unlessAborted(woken, signal);
			} finally {
				clearTimeout(timer);
				this.#waiting.delete(wake);
			}
		}
	}
}

type Entry = {
	port: number;
	users: number;
	ready: Promise<void>;
	server: Server;
	sockets: Set<Socket>;
	/** The logins that wait for mail, by address. */
	boxes: Map<string, Mailbox>;
	/** The end of the queue for each address. */
	queues: Map<string, Promise<void>>;
	ending?: Promise<void>;
};

/** The mail servers that listen now: one per port, shared by everyone who needs it, gone with the last of them. */
export class InboxPool {
	#entries = new Map<number, Entry>();

	/** Listens on a port until what it returns is called. An app that is under test may send mail at any moment. */
	async hold(port: number, signal?: AbortSignal): Promise<() => Promise<void>> {
		return (await this.#use(port, signal)).release;
	}

	/**
	 * The mail that comes to an address from now on. Nothing in a mail says which of two
	 * logins asked for it, so one address is one login's at a time: the next one waits here.
	 */
	async open({ port, address }: { port: number; address: string }, signal?: AbortSignal): Promise<Mailbox> {
		const { entry, release } = await this.#use(port, signal);
		const key = same(address);
		const before = entry.queues.get(key) ?? Promise.resolve();
		let next = () => {};
		const turn = new Promise<void>((resolve) => {
			next = resolve;
		});
		const tail = before.then(() => turn);
		entry.queues.set(key, tail);
		// only once its turn has come and gone: the ones before it may still be at work
		void tail.then(() => {
			if (entry.queues.get(key) === tail) entry.queues.delete(key);
		});
		let closed = false;
		const close = async () => {
			if (closed) return;
			closed = true;
			signal?.removeEventListener('abort', close);
			if (entry.boxes.get(key) === box) entry.boxes.delete(key);
			next();
			await release();
		};
		const box = new Mailbox(close);
		try {
			await unlessAborted(before, signal);
		} catch (error) {
			await close();
			throw error;
		}
		// stopped at the very moment its turn came: the listener below would never be called
		if (signal?.aborted) {
			await close();
			throw signal.reason;
		}
		entry.boxes.set(key, box);
		// a login that is stopped must not keep the address from the next one
		signal?.addEventListener('abort', close, { once: true });
		return box;
	}

	async #use(port: number, signal: AbortSignal | undefined) {
		for (;;) {
			signal?.throwIfAborted();
			let entry = this.#entries.get(port);
			if (entry?.ending) {
				await unlessAborted(entry.ending, signal);
				continue;
			}
			entry ??= this.#begin(port);
			const { ready } = entry;
			const release = this.#count(entry);
			try {
				await unlessAborted(ready, signal);
			} catch (error) {
				await release();
				throw error;
			}
			return { entry, release };
		}
	}

	#count(entry: Entry) {
		entry.users++;
		let released = false;
		return async () => {
			if (released) return;
			released = true;
			if (--entry.users === 0) await this.#end(entry);
		};
	}

	#begin(port: number): Entry {
		const sockets = new Set<Socket>();
		const boxes = new Map<string, Mailbox>();
		const server = createServer((socket) => {
			sockets.add(socket);
			socket.once('close', () => sockets.delete(socket));
			receiveMail<Mailbox>(socket, {
				find: (address) => boxes.get(same(address)),
				deliver: (raw, wanted) => {
					// a login that ended while the mail was being sent has no use for it
					const waiting = wanted.filter((box) => [...boxes.values()].includes(box));
					if (!waiting.length) return;
					const mail = parseMail(raw);
					for (const box of waiting) box.receive(mail);
				},
			});
		});
		server.maxConnections = smtpLimits.connections;
		const entry: Entry = { port, users: 0, ready: listen(server, port), server, sockets, boxes, queues: new Map() };
		this.#entries.set(port, entry);
		entry.ready.catch(() => {});
		return entry;
	}

	#end(entry: Entry) {
		entry.ending ??= (async () => {
			// not before it has started, or it would go on to listen with nobody left to end it
			await entry.ready.catch(() => {});
			await new Promise<void>((resolve) => {
				// the callback comes also when it never listened
				entry.server.close(() => resolve());
				for (const socket of entry.sockets) socket.destroy();
			});
			this.#entries.delete(entry.port);
		})();
		return entry.ending;
	}
}

/** The inboxes of this process. A port belongs to the whole process, so there is one pool for all its jobs. */
export const inboxes = new InboxPool();

async function listen(server: Server, port: number) {
	// Windows lets a second server take 127.0.0.1 from one that listens on every address: ask first
	if (await answers(port)) throw new CodedError('inbox_port_in_use', { port });
	await new Promise<void>((resolve, reject) => {
		server.on('error', (error: NodeJS.ErrnoException) =>
			reject(
				error.code === 'EADDRINUSE'
					? new CodedError('inbox_port_in_use', { port })
					: new CodedError('inbox_not_listening', { port, detail: error.message }),
			),
		);
		server.listen(port, HOST, resolve);
	});
}

const answers = (port: number) =>
	new Promise<boolean>((resolve) => {
		const socket = connect({ port, host: HOST, timeout: 1000 });
		const done = (answer: boolean) => () => {
			socket.destroy();
			resolve(answer);
		};
		socket.once('connect', done(true)).once('error', done(false)).once('timeout', done(false));
	});
