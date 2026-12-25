import { once } from 'node:events';
import { type AddressInfo, connect, createServer, type Socket } from 'node:net';
import { setTimeout as sleep } from 'node:timers/promises';
import { afterEach, expect, test } from 'vitest';
import { InboxPool } from './inbox.js';
import { smtpLimits } from './smtp.js';

const freePort = () =>
	new Promise<number>((resolve) => {
		const server = createServer().listen(0, '127.0.0.1', () => {
			const { port } = server.address() as AddressInfo;
			server.close(() => resolve(port));
		});
	});

const sockets: Socket[] = [];
afterEach(() => {
	for (const socket of sockets.splice(0)) socket.destroy();
});

/** A client that says a line and waits for the answer to it. */
async function client(port: number) {
	const socket = connect(port, '127.0.0.1');
	sockets.push(socket);
	socket.on('error', () => {});
	let heard = '';
	let wake = () => {};
	socket.setEncoding('utf8').on('data', (text) => {
		heard += text;
		wake();
	});
	socket.on('close', () => wake());
	const reply = async () => {
		while (!/^\d{3}(?: .*)?\r\n/m.test(heard)) {
			if (socket.destroyed) throw new Error('hung up');
			await new Promise<void>((resolve) => (wake = resolve));
		}
		const answer = heard;
		heard = '';
		return answer.trim();
	};
	const say = (line: string) => {
		socket.write(`${line}\r\n`);
		return reply();
	};
	expect(await reply()).toMatch(/^220 /);
	return { socket, say, reply };
}

async function send(port: number, to: string, text: string, subject = 'Hello') {
	const { say } = await client(port);
	await say('EHLO app');
	await say('MAIL FROM:<app@example.test>');
	expect(await say(`RCPT TO:<${to}>`)).toMatch(/^250/);
	await say('DATA');
	const answer = await say(`To: ${to}\r\nSubject: ${subject}\r\n\r\n${text}\r\n.`);
	await say('QUIT');
	return answer;
}

const listens = (port: number) =>
	new Promise<boolean>((resolve) => {
		const socket = connect(port, '127.0.0.1');
		socket.once('connect', () => resolve(true)).once('error', () => resolve(false));
		socket.once('connect', () => socket.destroy());
	});

const quick = { timeoutMs: 100 };

test('a code is taken from the mail to the address, received after the login began, and once', async () => {
	const pool = new InboxPool();
	const port = await freePort();
	const release = await pool.hold(port);
	await send(port, 'sam@example.test', 'Your code is 111111');
	const box = await pool.open({ port, address: 'Sam@Example.test' });
	// neither the mail from before, nor someone else's
	await send(port, 'eve@example.test', 'Your code is 222222');
	expect(await box.code(quick)).toEqual({ value: null, mails: 0 });

	const waiting = box.code({ timeoutMs: 5000 });
	expect(await send(port, 'SAM@example.test', 'Your code is 333333')).toMatch(/^250/);
	const first = await waiting;
	expect(first.value).toBe('333333');
	// looked at and not used: still there
	expect(await box.code(quick)).toMatchObject({ value: '333333' });
	if (first.value) first.use();
	expect(await box.code(quick)).toEqual({ value: null, mails: 0 });

	// of two mails the newest counts, and then the older one is out of date
	await send(port, 'sam@example.test', 'Your code is 444444');
	await send(port, 'sam@example.test', 'Your code is 555555');
	await send(port, 'sam@example.test', 'You have signed in from a new device');
	const second = await box.code(quick);
	expect(second.value).toBe('555555');
	if (second.value) second.use();
	expect(await box.code(quick)).toEqual({ value: null, mails: 1 });
	expect(box.secrets).toEqual(['333333', '444444', '555555']);

	await box.close();
	await release();
	expect(await listens(port)).toBe(false);
});

test('the words of a link that was used are hidden with it, and those of other links are not', async () => {
	const pool = new InboxPool();
	const port = await freePort();
	const box = await pool.open({ port, address: 'sam@example.test' });
	await send(port, 'sam@example.test', 'News: https://app.test/shop?keyword=coffee&signup=true');
	await send(port, 'sam@example.test', 'Sign in: https://app.test/login?id=482913');
	const found = await box.link(() => true, quick);
	expect(box.secrets).toEqual(['https://app.test/login?id=482913']);
	if (found.value) found.use();
	expect(box.secrets).toContain('482913');
	expect(box.secrets).not.toContain('coffee');
	expect(box.secrets).not.toContain('true');
	await box.close();
});

test('two logins of one address take turns, and other addresses do not wait', async () => {
	const pool = new InboxPool();
	const port = await freePort();
	const at = { port, address: 'sam@example.test' };
	const first = await pool.open(at);
	const order: string[] = [];
	const stopped = new AbortController();
	const second = pool.open(at, stopped.signal);
	const third = pool.open(at).then((box) => {
		order.push('third');
		return box;
	});
	const other = await pool.open({ port, address: 'eve@example.test' });
	// the one in the middle gives up: the one after it still waits for the first
	stopped.abort();
	await expect(second).rejects.toThrow();
	const late = pool.open(at).then((box) => {
		order.push('late');
		return box;
	});
	await sleep(50);
	expect(order).toEqual([]);

	await send(port, at.address, 'Your code is 111111');
	expect(await first.code(quick)).toMatchObject({ value: '111111' });
	order.push('first is done');
	await first.close();
	const box = await third;
	expect(await box.code(quick)).toEqual({ value: null, mails: 0 });
	await send(port, at.address, 'Your code is 222222');
	expect(await box.code(quick)).toMatchObject({ value: '222222' });
	expect(order).toEqual(['first is done', 'third']);
	await box.close();
	await (await late).close();
	expect(order).toEqual(['first is done', 'third', 'late']);
	expect(await listens(port)).toBe(true);
	await other.close();
	expect(await listens(port)).toBe(false);
});

test('a stopped login lets go of its address and of the port', async () => {
	const pool = new InboxPool();
	const port = await freePort();
	const stop = new AbortController();
	const box = await pool.open({ port, address: 'sam@example.test' }, stop.signal);
	const waiting = box.code({ timeoutMs: 60_000, signal: stop.signal });
	stop.abort();
	await expect(waiting).rejects.toThrow();
	await expect.poll(() => listens(port)).toBe(false);
	// a stop while the server is only starting leaves nothing behind either
	const early = new AbortController();
	const opening = pool.hold(port, early.signal);
	early.abort();
	await expect(opening).rejects.toThrow();
	await expect.poll(() => listens(port)).toBe(false);
	const release = await pool.hold(port);
	expect(await listens(port)).toBe(true);
	await release();
});

test.each(['127.0.0.1', '0.0.0.0'])('a port that a server on %s has is refused with a code', async (host) => {
	const pool = new InboxPool();
	const port = await freePort();
	const taken = createServer((socket) => socket.end()).listen(port, host);
	await once(taken, 'listening');
	const refusal = { code: 'inbox_port_in_use', params: { port } };
	await expect(pool.hold(port)).rejects.toMatchObject(refusal);
	await expect(pool.open({ port, address: 'a@b.test' })).rejects.toMatchObject(refusal);
	// and it is asked again the next time
	await new Promise((resolve) => taken.close(resolve));
	await (await pool.hold(port))();
});

test('the server speaks SMTP: logins, a dot at the start of a line, commands sent together', async () => {
	const pool = new InboxPool();
	const port = await freePort();
	const box = await pool.open({ port, address: 'sam@example.test' });
	const { say, socket, reply } = await client(port);
	expect(await say('MAIL FROM:<a@b.test>')).toMatch(/^503/);
	expect(await say('EHLO app')).toMatch(/250 AUTH PLAIN LOGIN$/);
	expect(await say('AUTH PLAIN AHVzZXIAcGFzcw==')).toMatch(/^235/);
	expect(await say('AUTH PLAIN')).toBe('334');
	expect(await say('AHVzZXIAcGFzcw==')).toMatch(/^235/);
	expect(await say('AUTH LOGIN')).toMatch(/^334 VXNl/);
	expect(await say('dXNlcg==')).toMatch(/^334 UGFz/);
	expect(await say('cGFzcw==')).toMatch(/^235/);
	expect(await say('AUTH LOGIN')).toMatch(/^334/);
	expect(await say('*')).toMatch(/^501/);
	expect(await say('AUTH CRAM-MD5')).toMatch(/^504/);
	expect(await say('STARTTLS')).toMatch(/^502/);
	expect(await say('DATA')).toMatch(/^503/);
	// in pieces that end anywhere, the end of the mail among them
	const all = [
		'MAIL FROM:<> SIZE=100 BODY=8BITMIME\r\nRCPT TO:<other@example.test>\r\nRCPT TO:<sam@example.test> NOTIFY=NEVER\r\n',
		'DATA\r\nSubject: x\r\n\r\n..hidden\r\n.\n is not the end\r\nYour code is 48',
		'2913\r\n',
		'.',
		'\r',
		'\nNOOP\r\n',
	];
	for (const piece of all) {
		socket.write(piece);
		await sleep(20);
	}
	// the answers come one by one: the last may be on its way still when the first are read
	let answers = '';
	while (answers.split('\r\n').length < 6) answers += `${answers ? '\r\n' : ''}${await reply()}`;
	expect(answers.split('\r\n').map((line) => line.slice(0, 3))).toEqual(['250', '250', '250', '354', '250', '250']);
	expect(await box.code(quick)).toMatchObject({ value: '482913' });
	expect(await say('QUIT')).toMatch(/^221/);
	await box.close();
});

test('a client that sends too much or nonsense is cut off, and the inbox goes on', async () => {
	const pool = new InboxPool();
	const port = await freePort();
	const box = await pool.open({ port, address: 'sam@example.test' });

	const big = await client(port);
	await big.say('EHLO app');
	expect(await big.say(`MAIL FROM:<a@b.test> SIZE=${smtpLimits.message + 1}`)).toMatch(/^552/);
	await big.say('MAIL FROM:<a@b.test>');
	await big.say('RCPT TO:<sam@example.test>');
	await big.say('DATA');
	big.socket.write(`Your code is 111111\r\n${'x'.repeat(smtpLimits.message)}`);
	expect(await big.say('\r\n.')).toMatch(/^552/);
	// the connection is still good for a mail that fits
	await big.say('MAIL FROM:<a@b.test>');
	for (let i = 0; i < smtpLimits.recipients; i++) await big.say('RCPT TO:<sam@example.test>');
	expect(await big.say('RCPT TO:<sam@example.test>')).toMatch(/^452/);

	const long = await client(port);
	long.socket.write('E'.repeat(smtpLimits.command + 1));
	expect(await long.reply()).toMatch(/^500/);
	await once(long.socket, 'close');

	const lost = await client(port);
	await lost.say('EHLO app');
	for (let i = 1; i < smtpLimits.mistakes; i++) expect(await lost.say('WHAT')).toMatch(/^500/);
	expect(await lost.say('WHAT')).toMatch(/^421/);

	// a web page may reach this port too, and must not be able to post a mail
	const web = await client(port);
	web.socket.write(
		'POST / HTTP/1.1\r\nHost: x\r\n\r\nEHLO x\r\nMAIL FROM:<a@b.test>\r\nRCPT TO:<sam@example.test>\r\nDATA\r\n\r\ncode 222222\r\n.\r\n',
	);
	expect(await web.reply()).toMatch(/^554/);

	expect(await box.code(quick)).toEqual({ value: null, mails: 0 });
	await send(port, 'sam@example.test', 'Your code is 333333');
	expect(await box.code(quick)).toMatchObject({ value: '333333' });
	await box.close();
});
