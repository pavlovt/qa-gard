// A tiny app to try logging in with qa-gard: a login with a password and a one-time code,
// and one page behind it. No dependencies.
//   node examples/login/app.mjs                http://localhost:4401
//   node examples/login/app.mjs --mail 4425    no password: a code and a link by e-mail,
//                                              sent to a mail server on that port
//
// Its one account is in test-account.json beside this file. It is a throwaway for this
// example: it protects nothing, and it is not used anywhere else.
import { createHmac, randomInt, randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { connect } from 'node:net';
import { parseArgs } from 'node:util';

const { values } = parseArgs({ options: { mail: { type: 'string' }, port: { type: 'string', default: '4401' } } });
const port = Number(values.port);
const mailPort = Number(values.mail ?? 0);

const account = JSON.parse(readFileSync(new URL('./test-account.json', import.meta.url), 'utf8'));
const sessions = new Set();
const notes = [];

/** The one-time code of the account's secret at a moment (RFC 6238: SHA-1, 30 seconds, 6 digits). */
function code(at) {
	let bits = '';
	for (const char of account.totp.replace(/\s/g, '').toUpperCase()) {
		bits += 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567'.indexOf(char).toString(2).padStart(5, '0');
	}
	const key = Buffer.from(bits.match(/.{8}/g).map((byte) => Number.parseInt(byte, 2)));
	const counter = Buffer.alloc(8);
	counter.writeBigUInt64BE(BigInt(Math.floor(at / 30_000)));
	const hash = createHmac('sha1', key).update(counter).digest();
	const offset = hash.at(-1) & 0x0f;
	return String((hash.readUInt32BE(offset) & 0x7fffffff) % 1_000_000).padStart(6, '0');
}
const codeIsGood = (typed) => [-30_000, 0, 30_000].some((shift) => code(Date.now() + shift) === typed.trim());

/** What was sent by e-mail and not used yet: one code and one link, for ten minutes. */
let sent = null;

/** Sends the account a new code and link. Any mail library does this; here it is written out. */
async function sendMail() {
	const fresh = { code: String(randomInt(1_000_000)).padStart(6, '0'), token: randomUUID(), until: Date.now() + 600_000 };
	const link = `http://localhost:${port}/link?token=${fresh.token}`;
	const socket = connect(mailPort, '127.0.0.1');
	socket.setEncoding('utf8').setTimeout(5000, () => socket.destroy(new Error('The mail server does not answer')));
	const answers = socket[Symbol.asyncIterator]();
	const say = async (line, expected) => {
		if (line) socket.write(`${line}\r\n`);
		let answer = '';
		while (!/^\d{3}( .*)?\r\n/m.test(answer)) {
			const { value, done } = await answers.next();
			if (done) throw new Error('The mail server hung up');
			answer += value;
		}
		if (!answer.startsWith(expected)) throw new Error(`The mail server said: ${answer.trim()}`);
	};
	await say('', '220');
	await say('EHLO localhost', '250');
	await say('MAIL FROM:<login@example.test>', '250');
	await say(`RCPT TO:<${account.email}>`, '250');
	await say('DATA', '354');
	await say(
		[
			'From: Staff notes <login@example.test>',
			`To: ${account.email}`,
			'Subject: Log in to Staff notes',
			'MIME-Version: 1.0',
			'Content-Type: multipart/alternative; boundary="part"',
			'',
			'--part',
			'Content-Type: text/plain; charset=utf-8',
			'',
			`Your code is ${fresh.code}. It works for 10 minutes.`,
			`Or open this link: ${link}`,
			'--part',
			'Content-Type: text/html; charset=utf-8',
			'',
			`<p>Your code</p><h1>${fresh.code}</h1><p>It works for 10 minutes.</p><p><a href="${link}">Log in</a></p>`,
			'--part--',
			'.',
		].join('\r\n'),
		'250',
	);
	socket.end('QUIT\r\n');
	sent = fresh;
}
/** Whether this is the code or the token that was sent; it works once. */
function use(what, typed) {
	const good = sent !== null && Date.now() < sent.until && sent[what] === typed.trim();
	if (good) sent = null;
	return good;
}

const escape = (text) => text.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);
const page = (title, main) => `<!doctype html>
<html lang="en">
<meta charset="utf-8">
<title>${title}</title>
<style>
  body { font: 16px/1.5 system-ui, sans-serif; max-width: 32rem; margin: 3rem auto; padding: 0 1rem; }
  form { display: grid; gap: .6rem; max-width: 18rem; } label { display: grid; gap: .2rem; }
  input { font: inherit; padding: .3rem .5rem; } button { font: inherit; padding: .3rem .8rem; justify-self: start; }
  [role=alert] { color: #b00020; }
</style>
<main>${main}</main>
</html>`;

const loginPage = (error = '') =>
	page(
		'Log in',
		`<h1>Log in</h1>
  ${error ? `<p role="alert">${escape(error)}</p>` : ''}
  <form method="post" action="/login">
    <label>User name <input name="username" autocomplete="username" autofocus></label>
    <label>Password <input name="password" type="password" autocomplete="current-password"></label>
    <label>One-time code <input name="code" inputmode="numeric" autocomplete="one-time-code" maxlength="6"></label>
    <button>Log in</button>
  </form>`,
	);

const mailLoginPage = () =>
	page(
		'Log in',
		`<h1>Log in</h1>
  <form method="post" action="/login">
    <label>E-mail <input name="email" type="email" autocomplete="email" autofocus></label>
    <button>Send me a code</button>
  </form>`,
	);

const codePage = (error = '') =>
	page(
		'Check your e-mail',
		`<h1>Check your e-mail</h1>
  ${error ? `<p role="alert">${escape(error)}</p>` : ''}
  <p>We have sent you a code and a link. Open the link, or type the code here.</p>
  <form method="post" action="/code">
    <label>Code <input name="code" inputmode="numeric" autocomplete="one-time-code" maxlength="6"></label>
    <button>Log in</button>
  </form>
  <p><a href="/login">Send another one</a></p>`,
	);

// a mail scanner opens links too: the link works when the button is pressed
const linkPage = (token) =>
	page(
		'Log in',
		`<h1>Log in</h1>
  <form method="post" action="/link">
    <input type="hidden" name="token" value="${escape(token)}">
    <button>Log in as ${escape(account.username)}</button>
  </form>`,
	);

const adminPage = () =>
	page(
		'Staff notes',
		`<h1>Staff notes</h1>
  <p>Signed in as ${escape(account.username)}. <a href="/logout">Log out</a></p>
  <form method="post" action="/notes">
    <label>Note <input name="note" maxlength="80"></label>
    <button>Save</button>
  </form>
  <p id="count">${notes.length === 1 ? '1 note' : `${notes.length} notes`}</p>
  <ul>${notes.map((note) => `<li>${escape(note)}</li>`).join('')}</ul>`,
	);

const body = async (request) => {
	let text = '';
	for await (const chunk of request) text += chunk;
	return new URLSearchParams(text);
};

createServer(async (request, response) => {
	const html = (text, status = 200) => response.writeHead(status, { 'content-type': 'text/html; charset=utf-8' }).end(text);
	const to = (location, headers = {}) => response.writeHead(303, { location, ...headers }).end();
	const session = /(?:^|;\s*)session=([^;]+)/.exec(request.headers.cookie ?? '')?.[1];
	const signedIn = session !== undefined && sessions.has(session);
	const { pathname: path, searchParams } = new URL(request.url, 'http://localhost');
	const logIn = () => {
		const id = randomUUID();
		sessions.add(id);
		return to('/notes', { 'set-cookie': `session=${id}; HttpOnly; SameSite=Lax; Path=/` });
	};

	if (mailPort && !signedIn) {
		const post = request.method === 'POST' ? await body(request) : null;
		if (path === '/login' && post) {
			try {
				// the answer is the same for an address nobody has
				if ((post.get('email') ?? '').trim().toLowerCase() === account.email) await sendMail();
			} catch (error) {
				return html(page('Log in', `<p role="alert">The e-mail could not be sent. ${escape(error.message)}</p>`), 502);
			}
			return to('/code');
		}
		if (path === '/login') return html(mailLoginPage());
		if (path === '/code') {
			if (!post) return html(codePage());
			return use('code', post.get('code') ?? '') ? logIn() : html(codePage('The code is wrong or too old.'), 401);
		}
		if (path === '/link') {
			if (!post) return html(linkPage(searchParams.get('token') ?? ''));
			return use('token', post.get('token') ?? '') ? logIn() : html(codePage('The link is used or too old.'), 401);
		}
	}
	if (path === '/login' && request.method === 'POST') {
		const sent = await body(request);
		const ok =
			sent.get('username') === account.username &&
			sent.get('password') === account.password &&
			codeIsGood(sent.get('code') ?? '');
		if (!ok) return html(loginPage('The user name, the password or the code is wrong.'), 401);
		return logIn();
	}
	if (path === '/login') return signedIn ? to('/notes') : html(loginPage());
	if (path === '/logout') {
		sessions.delete(session);
		return to('/', { 'set-cookie': 'session=; Max-Age=0; Path=/' });
	}
	if (path === '/notes') {
		if (!signedIn) return to('/login');
		if (request.method === 'POST') {
			const note = ((await body(request)).get('note') ?? '').trim();
			if (note) notes.push(note);
			return to('/notes');
		}
		return html(adminPage());
	}
	return html(page('Staff', `<h1>Staff</h1><p>${signedIn ? '<a href="/notes">Staff notes</a>' : '<a href="/login">Log in</a>'}</p>`));
}).listen(port, '127.0.0.1', () => console.log(`Login example on http://localhost:${port}`));
