import type { Socket } from 'node:net';

/** What a client may send. Mail for a login is small; a client that goes on beyond this is cut off. */
export const smtpLimits = {
	/** Bytes of one message. */
	message: 5 * 1024 * 1024,
	/** Bytes of one command: a login may carry a long token. */
	command: 12 * 1024,
	recipients: 100,
	/** Commands that make no sense, before the connection is closed. */
	mistakes: 10,
	/** Milliseconds of silence. */
	idle: 60_000,
	/** Milliseconds one connection may last, however busy: a client that sends a byte a minute is not at work. */
	lifetime: 10 * 60_000,
	/** Milliseconds a client has to close its side after it was told goodbye. */
	grace: 2000,
	connections: 50,
};

export type SmtpInbox<Box> = {
	/** Who waits for mail to this address, if anyone does. Mail to anyone else is taken and thrown away. */
	find(address: string): Box | undefined;
	/** A whole message, one character per byte, for those who waited when its recipients were named. */
	deliver(raw: string, boxes: Box[]): void;
};

/**
 * The server's side of one SMTP connection (RFC 5321): enough for an app to hand over a
 * mail. No encryption, as it never leaves this machine; a login is accepted whatever its
 * credentials are, for a client that insists on one, and nothing is kept of it.
 */
export function receiveMail<Box>(socket: Socket, inbox: SmtpInbox<Box>) {
	let rest: Buffer = Buffer.alloc(0);
	let greeted = false;
	let mistakes = 0;
	let ended = false;
	/** The mail being sent, between MAIL and the end of its text. */
	let mail: { recipients: number; boxes: Set<Box> } | null = null;
	/** The text of the mail, while it is being received. */
	let text: { parts: Buffer[]; size: number; tail: Buffer } | null = null;
	/** Set while a login waits for the client's next line. */
	let login: ((line: string) => void) | null = null;

	const lifetime = setTimeout(() => hangUp('421 4.4.2 Too long'), smtpLimits.lifetime);
	lifetime.unref();

	const say = (line: string) => {
		if (!ended) socket.write(`${line}\r\n`);
	};
	const hangUp = (line: string) => {
		say(line);
		ended = true;
		rest = Buffer.alloc(0);
		text = null;
		clearTimeout(lifetime);
		socket.end();
		// a client that never closes its side would hold one of the few connections for good
		setTimeout(() => socket.destroy(), smtpLimits.grace).unref();
	};
	const refuse = (line: string) => {
		if (++mistakes >= smtpLimits.mistakes) hangUp('421 Too many errors');
		else say(line);
	};

	const authenticate = (method: string, initial: string | undefined) => {
		const done = () => {
			login = null;
			say('235 2.7.0 Accepted');
		};
		const ask = (prompt: string, next: () => void) => {
			login = (line) => {
				login = null;
				if (line === '*') say('501 5.7.0 Cancelled');
				else next();
			};
			say(`334 ${prompt}`);
		};
		if (method === 'PLAIN') return initial === undefined ? ask('', done) : done();
		if (method !== 'LOGIN') return refuse('504 5.5.4 PLAIN or LOGIN');
		// "Username:" and "Password:", as every server asks for them
		const password = () => ask('UGFzc3dvcmQ6', done);
		if (initial === undefined) ask('VXNlcm5hbWU6', password);
		else password();
	};

	const command = (line: string) => {
		if (login) return login(line);
		const verb = (/^[a-z]+/i.exec(line)?.[0] ?? '').toUpperCase();
		if (/ HTTP\/\d/.test(line)) return hangUp('554 This is a mail server'); // a web page must not be able to post a mail
		if (verb === 'QUIT') return hangUp('221 2.0.0 Bye');
		if (verb === 'NOOP') return say('250 2.0.0 OK');
		if (verb === 'VRFY') return say('252 2.5.2 Send some mail and see');
		if (verb === 'RSET') {
			mail = null;
			return say('250 2.0.0 OK');
		}
		if (verb === 'EHLO' || verb === 'HELO') {
			greeted = true;
			mail = null;
			if (verb === 'HELO') return say('250 qa-gard');
			return say(
				[
					'250-qa-gard',
					`250-SIZE ${smtpLimits.message}`,
					'250-8BITMIME',
					'250-SMTPUTF8',
					'250-PIPELINING',
					'250 AUTH PLAIN LOGIN',
				].join('\r\n'),
			);
		}
		if (!greeted) return refuse('503 5.5.1 Say EHLO first');
		if (verb === 'AUTH') {
			const [, method = '', initial] = line.split(/\s+/);
			return authenticate(method.toUpperCase(), initial);
		}
		if (verb === 'MAIL') {
			const from = /^MAIL FROM:\s*<[^<>]*>(.*)$/i.exec(line);
			if (!from) return refuse('501 5.5.4 MAIL FROM:<address>');
			if (mail) return refuse('503 5.5.1 One mail at a time');
			if (Number(/\sSIZE=(\d+)/i.exec(from[1] ?? '')?.[1] ?? 0) > smtpLimits.message) {
				return refuse('552 5.3.4 Too big');
			}
			mail = { recipients: 0, boxes: new Set() };
			return say('250 2.1.0 OK');
		}
		if (verb === 'RCPT') {
			if (!mail) return refuse('503 5.5.1 MAIL first');
			const to = /^RCPT TO:\s*<([^<>\s]+)>/i.exec(line)?.[1];
			if (!to) return refuse('501 5.5.4 RCPT TO:<address>');
			if (mail.recipients >= smtpLimits.recipients) return refuse('452 4.5.3 Too many recipients');
			mail.recipients++;
			const box = inbox.find(to);
			if (box) mail.boxes.add(box);
			return say('250 2.1.5 OK');
		}
		if (verb === 'DATA') {
			if (!mail?.recipients) return refuse('503 5.5.1 RCPT first');
			// the line before the text has ended: a lone dot may be the first thing in it
			text = { parts: [], size: 0, tail: Buffer.from('\r\n') };
			return say('354 Go on, and end with a line that is a dot');
		}
		refuse(verb === 'STARTTLS' ? '502 5.5.1 No encryption here' : '500 5.5.2 Unknown command');
	};

	/** Takes what has come of the text; true once it is complete. */
	const receive = () => {
		if (!text || !mail) return true;
		const seen = Buffer.concat([text.tail, rest]);
		const end = seen.indexOf('\r\n.\r\n');
		const mine = end < 0 ? rest : rest.subarray(0, end + 5 - text.tail.length);
		rest = rest.subarray(mine.length);
		text.size += mine.length;
		// nobody waits for it, or it is too big: it is read to its end and not kept
		if (mail.boxes.size && text.size <= smtpLimits.message) {
			text.parts.push(mine);
			// a text that comes a byte at a time is not kept as a million buffers
			if (text.parts.length > 256) text.parts = [Buffer.concat(text.parts)];
		} else text.parts = [];
		if (end < 0) {
			text.tail = seen.subarray(-4);
			if (text.size > 4 * smtpLimits.message) hangUp('552 5.3.4 Too big');
			return false;
		}
		const { parts, size } = text;
		const { boxes } = mail;
		text = mail = null;
		if (size > smtpLimits.message) {
			refuse('552 5.3.4 Too big');
			return true;
		}
		if (boxes.size) {
			// without the last dot, and without the dot a sender puts before a line that starts with one
			const raw = Buffer.concat(parts)
				.toString('latin1')
				.slice(0, -3)
				.replace(/(^|\r\n)\./g, '$1');
			inbox.deliver(raw, [...boxes]);
		}
		say('250 2.0.0 Received');
		return true;
	};

	socket.setTimeout(smtpLimits.idle, () => hangUp('421 4.4.2 Too quiet'));
	socket.on('error', () => socket.destroy());
	socket.on('close', () => clearTimeout(lifetime));
	socket.on('data', (chunk: Buffer) => {
		if (ended) return;
		rest = rest.length ? Buffer.concat([rest, chunk]) : chunk;
		while (rest.length && !ended) {
			if (text) {
				if (!receive()) return;
				continue;
			}
			const end = rest.indexOf('\n');
			if ((end < 0 ? rest.length : end) > smtpLimits.command) return hangUp('500 5.5.2 Line too long');
			if (end < 0) return;
			const line = rest.subarray(0, end).toString('utf8');
			rest = rest.subarray(end + 1);
			if (line.endsWith('\r')) command(line.slice(0, -1));
			else refuse('500 5.5.2 A line ends with CR LF');
		}
	});
	say('220 qa-gard test inbox ESMTP');
}
