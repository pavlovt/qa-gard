import { expect, test } from 'vitest';
import { takeOut } from './accounts.js';
import { findCode, findLink, linkSecrets, parseMail } from './mail.js';

const crlf = (lines: string[]) => lines.join('\r\n');
const plain = (text: string, subject = 'Hello') => ({ subject, text, links: [] });
const base64 = (text: string) => Buffer.from(text).toString('base64');

test('a mail with a plain and an HTML part is read in its charsets and encodings', () => {
	const mail = parseMail(
		crlf([
			'From: app@example.test',
			`Subject: =?utf-8?B?${base64('Вашият ')}?=`,
			' =?utf-8?Q?=D0=BA=D0=BE=D0=B4_482913?= (test)',
			'MIME-Version: 1.0',
			'Content-Type: multipart/mixed; boundary="outer"',
			'',
			'This is for old readers: 111111',
			'--outer',
			'Content-Type: multipart/alternative;',
			'\tboundary=inner',
			'',
			'--inner',
			'Content-Type: text/plain; charset=windows-1251',
			'Content-Transfer-Encoding: quoted-printable',
			'',
			'=EA=EE=E4: 482=',
			'913',
			'--inner',
			'Content-Type: text/html; charset="utf-8"',
			'Content-Transfer-Encoding: base64',
			'',
			base64(
				'<head><title>x</title><style>p{color:#123456}</style></head><!-- 222222 --><header>Shop</header><p>Your&nbsp;code</p><table><tr><td>4</td><td>8</td><td>2</td></tr></table><a class=b href="https://app.test/login?a=1&amp;token=abc">Sign <b>in</b></a>',
			),
			'--inner--',
			'--outer',
			'Content-Type: text/plain',
			'Content-Disposition: attachment; filename=a.txt',
			'',
			'333333',
			'--outer--',
			'after the end 444444',
		]),
	);
	expect(mail.subject).toBe('Вашият код 482913 (test)');
	expect(mail.text).toContain('код: 482913');
	expect(mail.text).toContain('Shop');
	expect(mail.text).toContain('Your code');
	expect(mail.text).toContain('4 8 2');
	for (const hidden of ['111111', '222222', '333333', '444444', '#123456']) expect(mail.text).not.toContain(hidden);
	expect(mail.links).toEqual([{ url: 'https://app.test/login?a=1&token=abc', label: 'Sign in' }]);
});

test('a mail that makes no sense is read as far as it goes', () => {
	expect(parseMail('')).toEqual({ subject: '', text: '', links: [] });
	expect(parseMail('no headers at all').links).toEqual([]);
	// no such charset, no such encoding, and no end to the parts
	const mail = parseMail(
		crlf([
			'Content-Type: multipart/mixed; boundary=b',
			'',
			'--b',
			'Content-Type: text/plain; charset=nope',
			'',
			'code 482913',
		]),
	);
	expect(findCode(mail)).toBe('482913');
	const nested = Array.from(
		{ length: 100 },
		(_, i) => `--b${i}\r\nContent-Type: multipart/mixed; boundary=b${i + 1}\r\n\r\n`,
	);
	expect(parseMail(`Content-Type: multipart/mixed; boundary=b0\r\n\r\n${nested.join('')}`).text).toBe('');
});

test('a mail made to be slow to read is not', () => {
	const big = 2_000_000;
	const started = Date.now();
	for (const [type, text] of [
		['html', '<a '.repeat(big / 3)],
		['html', '<!--'.repeat(big / 4)],
		['html', '<a href="'.repeat(big / 9)],
		['html', '<header'.repeat(big / 7)],
		['html', `${'<header>'.repeat(big / 20)}</head>`],
		['html', `${'<scripts>'.repeat(big / 20)}</script>`],
		['html', `${'<!--x-->'.repeat(big / 20)}`],
		['plain', `https://a.test/?${'a=/b&'.repeat(big / 10)}`],
		['html', `<a href="https://a.test/?${'a=/b&'.repeat(big / 10)}">x</a>`],
		['html', `${'<a href=x>x</a '.repeat(big / 30)}`],
		['plain', 'a'.repeat(big)],
		['plain', 'code 1 '.repeat(big / 7)],
		['plain', '482913 '.repeat(big / 7)],
		['plain', '482913,'.repeat(big / 7)],
		['plain', 'https://a.test/?token=12345678 '.repeat(big / 31)],
		['plain', `https://a.test/${'.'.repeat(big)}`],
		['plain', ' '.repeat(big)],
	]) {
		const mail = parseMail(`Subject: ${'=?a?q?'.repeat(9000)}\r\nContent-Type: text/${type}\r\n\r\n${text}`);
		findCode(mail);
		findLink(mail, () => true);
	}
	expect(Date.now() - started).toBeLessThan(10_000);
}, 120_000);

test('the time to read a mail grows with its size, not with the square of it', () => {
	const html = `Content-Type: text/html\r\n\r\n${'<header>'.repeat(100_000)}</head>`;
	const started = Date.now();
	expect(parseMail(html).links).toEqual([]);
	expect(Date.now() - started).toBeLessThan(1500);
	// ... and what stands around them is still read
	const mail = parseMail('Content-Type: text/html\r\n\r\n<head>a</head><header>b</header><HEAD>c</HEAD>d<headers>e');
	expect(mail.text).toBe('bde');
}, 60_000);

test.each([
	['Your code is 482913.', '482913'],
	['Your sign-in code:\n\n482 913\n\nIt works for 15 minutes.', '482913'],
	['Code:482913', '482913'],
	['7341 is your PIN', '7341'],
	['Enter this code\n4 8 2 9 1 3\nto go on', '482913'],
	['Use the code K7QX-29BD to sign in', 'K7QX-29BD'],
	['Su código de acceso es 5512', '5512'],
	['您的验证码是482913，请勿告诉他人', '482913'],
	['Order 20261224\nYour one-time code is 482913\n© 2026 Shop, 1000 Sofia, tel. 0888 123 456', '482913'],
	['Open https://app.test/x/482913 or write to help482913@app.test. The code never expires.', null],
	['You signed in on 2026-12-24 at 10:3045. Call +359 888 123 456.', null],
	['Your order 482913 is on its way', null],
	['Thanks for joining in 2026!', null],
])('the code of %j is %j', (text, code) => {
	expect(findCode(plain(text))).toBe(code);
});

test('a code may be in the subject alone', () => {
	expect(findCode(plain('Open the app to go on.', '482913 is your Shop code'))).toBe('482913');
});

test('the sign-in link is the one that carries a token, on a page the app may open', () => {
	const allowed = (url: string) => new URL(url).host === 'app.test';
	const read = (html: string) => parseMail(`Content-Type: text/html\r\n\r\n${html}`);
	const link = (url: string, label = 'Open') => `<a href="${url}">${label}</a>`;
	const token = 'q7Vd3xT0a9LmZk2B';
	const good = `https://app.test/login/link?token=${token}`;
	expect(
		findLink(
			read(
				[
					link('https://app.test/'),
					link('https://app.test/blog/ten-tips-for-2026'),
					link(`https://app.test/unsubscribe?token=${token}`),
					link(`https://evil.test/login?token=${token}`),
					link(`https://app.test/reset?token=${token}`),
					link(good, 'Sign in'),
				].join(' '),
			),
			allowed,
		),
	).toBe(good);
	expect(findLink(read(link('https://app.test/login')), allowed)).toBeNull();
	expect(findLink(read(link(`javascript:alert("${token}")`)), () => true)).toBeNull();
	expect(findLink(parseMail(`\r\nSign in here: https://app.test/m/${token}.`), allowed)).toBe(
		`https://app.test/m/${token}`,
	);
});

test.each([
	'signup=true',
	'keyword=coffee',
	'c=login',
	'country_code=staff',
	'code=staff',
	'key=settings',
	'author=samuel&token=true',
	'utm_campaign=december_newsletter_2026',
	'utm_content=WelcomeMailSeries2026',
	'next=/projects/settings/members',
	'email=staff%40example.test',
	'topics=coffee,tea,milk,sugar',
])('ordinary words in a link (%s) are not secrets', (query) => {
	expect(linkSecrets(`https://app.test/notes?${query}`)).toEqual([]);
	expect(linkSecrets(`https://app.test/notes#${query}`)).toEqual([]);
	// beside a token they are hidden with the address as a whole, and not on their own
	const secrets = linkSecrets(`https://app.test/notes?${query}&token=q7Vd3xT0a9LmZk2B`);
	expect(secrets).toHaveLength(3);
	expect(secrets).toContain('q7Vd3xT0a9LmZk2B');
});

test('what only might be a token is hidden on its own once the link is used', () => {
	expect(linkSecrets('https://app.test/in?code=2026')).toEqual(['https://app.test/in?code=2026']);
	const link = 'https://app.test/in?id=482913';
	expect(findLink(parseMail(`\r\n${link}`), () => true)).toBe(link);
	expect(linkSecrets(link)).toEqual([link]);
	expect(linkSecrets(link, true)).toEqual([link, '/in?id=482913', '482913']);
});

test('half of a character in a link does not break what hides it', () => {
	const mail = parseMail(
		'Content-Type: text/html\r\n\r\n<a href="https://app.test/in?token=q7Vd3xT0a9Lm&#xD800;Zk2B&#55357;">x</a>',
	);
	const secrets = mail.links.flatMap(({ url }) => linkSecrets(url));
	expect(takeOut('a page', secrets)).toBe('a page');
	expect(takeOut('typed a\ud800b here', ['a\ud800b'])).toBe('typed ••• here');
	expect(takeOut('/x?p=a%EF%BF%BDb', ['a\ud800b'])).toBe('/x?p=•••');
});

test('the secrets of a link are its tokens and every form of the whole of it', () => {
	const secrets = linkSecrets('https://app.test/auth/cb?email=sam%40app.test&next=%2Fnotes&token=a%2Bb1#code=4829');
	expect(secrets).toEqual([
		'https://app.test/auth/cb?email=sam%40app.test&next=%2Fnotes&token=a%2Bb1#code=4829',
		'/auth/cb?email=sam%40app.test&next=%2Fnotes&token=a%2Bb1#code=4829',
		'/auth/cb?email=sam%40app.test&next=%2Fnotes&token=a%2Bb1',
		'a+b1',
		'a%2Bb1',
		'4829',
	]);
	expect(linkSecrets('https://app.test/help/how-to-sign-in-2')).toEqual([]);
	const token = 'q7Vd3xT0a9LmZk2B';
	for (const name of ['token', 'access_token', 'magic-link', 'x']) {
		expect(linkSecrets(`https://app.test/in?${name}=${token}`)).toContain(token);
	}
	expect(linkSecrets(`https://app.test/in?next=https%3A%2F%2Fapp.test%2Fa%3Fcode%3D482913`)).toContain('482913');
	expect(linkSecrets('https://app.test/verify/482913')).toContain('482913');
	expect(linkSecrets('not a link')).toEqual([]);
});

test('a long token of letters of one case is a secret like any other', () => {
	const token = 'qwrtzplkjhgfdsxcvbnmqwrtzplkjhgf';
	expect(linkSecrets(`https://app.test/confirm/${token}`)).toContain(token);
	// ... and words stay words
	expect(linkSecrets('https://app.test/blog/internationalization-explained')).toEqual([]);
});
