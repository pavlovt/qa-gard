// A tiny app to try logging in with qa-gard: a login with a password and a one-time code,
// and one page behind it. No dependencies.
//   node examples/login/app.mjs        http://localhost:4401
//
// Its one account is in test-account.json beside this file. It is a throwaway for this
// example: it protects nothing, and it is not used anywhere else.
import { createHmac, randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { createServer } from 'node:http';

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
	const path = new URL(request.url, 'http://localhost').pathname;

	if (path === '/login' && request.method === 'POST') {
		const sent = await body(request);
		const ok =
			sent.get('username') === account.username &&
			sent.get('password') === account.password &&
			codeIsGood(sent.get('code') ?? '');
		if (!ok) return html(loginPage('The user name, the password or the code is wrong.'), 401);
		const id = randomUUID();
		sessions.add(id);
		return to('/notes', { 'set-cookie': `session=${id}; HttpOnly; SameSite=Lax; Path=/` });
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
}).listen(4401, '127.0.0.1', () => console.log('Login example on http://localhost:4401'));
