import { expect, test } from 'vitest';
import {
	Account,
	accountFromEnv,
	accountProblem,
	loginFor,
	parseProjectConfig,
	parseTotp,
	seenAt,
	seenBy,
	takeOut,
} from './index.js';

const config = parseProjectConfig('baseUrl: http://x.test\nlogin:\n  roles: [staff]');

test('the secrets of an account are taken out of a text in every spelling an app may show them in', () => {
	// an account that exists only in this file
	const login = loginFor(config, 'staff', {
		username: 'sam',
		password: 'a b"c/d&e',
		totp: 'JBSWY3DPEHPK3PXP',
	});
	if (!login) throw new Error('a login');
	expect(login.redact('sam typed a b"c/d&e.')).toBe('sam typed •••.');
	expect(login.redact('/hello?p=a%20b%22c%2Fd%26e&x=1')).toBe('/hello?p=•••&x=1');
	expect(login.redact('/hello?p=a+b%22c%2Fd%26e&x=1')).toBe('/hello?p=•••&x=1');
	expect(login.redact('textbox value="a b\\"c/d&e"')).toBe('textbox value="•••"');
	expect(login.redact('Key: jbsw y3dp ehpk 3pxp.')).toBe('Key: •••.');
	expect(login.redact('JBSWY3DPEHPK3PXP')).toBe('•••');
	expect(login.redact('Nothing of it here')).toBe('Nothing of it here');
});

test('an account can do without a password only with a test inbox and an address to write to', () => {
	const inbox = parseProjectConfig('baseUrl: http://x.test\nlogin:\n  roles: [staff]\n  inbox: { port: 4425 }');
	expect(accountProblem(config, 'staff', { username: 'sam@x.test' })).toBe('account_no_password');
	expect(loginFor(config, 'staff', { username: 'sam@x.test' })).toBeNull();
	expect(accountProblem(inbox, 'staff', { username: 'sam' })).toBe('account_no_password');
	expect(accountProblem(inbox, 'staff', null)).toBe('account_missing');
	expect(accountProblem(inbox, 'visitor', null)).toBeNull();
	expect(accountProblem(inbox, 'staff', { username: 'sam@x.test' })).toBeNull();

	const login = loginFor(inbox, 'staff', { username: 'sam@x.test' });
	expect(login).toMatchObject({ hasPassword: false, inbox: { port: 4425, address: 'sam@x.test' } });
	expect(login?.redact('Nothing to take out')).toBe('Nothing to take out');
	expect(loginFor(inbox, 'staff', { username: 'sam', email: 'sam@x.test' })?.inbox?.address).toBe('sam@x.test');
	// with a password and no address it logs in as before, without the inbox
	expect(loginFor(inbox, 'staff', { username: 'sam', password: 'p' })).not.toHaveProperty('inbox');
	expect(loginFor(config, 'staff', { username: 'sam@x.test', password: 'p' })).not.toHaveProperty('inbox');

	const env = { QA_GARD_ACCOUNT_STAFF_USERNAME: 'sam', QA_GARD_ACCOUNT_STAFF_EMAIL: 'sam@x.test' };
	expect(accountFromEnv('staff', env)).toEqual({ username: 'sam', email: 'sam@x.test' });
	expect(accountFromEnv('staff', { QA_GARD_ACCOUNT_STAFF_PASSWORD: 'p' })).toBeNull();
	expect(Account.safeParse({ username: 'sam', email: 'sam at x' }).success).toBe(false);
	expect(() => parseProjectConfig('baseUrl: http://x.test\nlogin:\n  inbox: { port: 0 }')).toThrow();
});

test('nothing to take out takes nothing out', () => {
	expect(takeOut('a text', ['', 'missing'])).toBe('a text');
});

test('the source of a fact from the running app says who saw it', () => {
	const fact = (source: string) => ({ id: 'a', topic: 'routes' as const, fact: 'x', source });
	expect(seenAt('/notes')).toBe('browser:/notes');
	expect(seenAt('notes', 'staff')).toBe('browser:/notes as staff');
	expect(seenBy(fact('browser:/notes'))).toBe('visitor');
	expect(seenBy(fact('browser:/notes as staff'))).toBe('staff');
	expect(seenBy(fact('file:src/notes.ts'))).toBeNull();
});

test('a secret is taken out in lower-case escapes and as the source of a page writes it', () => {
	const secret = 'p/ss&"w<rd';
	expect(takeOut(`a=${encodeURIComponent(secret).toLowerCase()}`, [secret])).toBe('a=•••');
	expect(takeOut('value="p/ss&amp;&quot;w&lt;rd"', [secret])).toBe('value="•••"');
});

test('an authenticator is given as its secret or as the link of its QR code', async () => {
	const secret = 'JBSWY3DPEHPK3PXP';
	expect(parseTotp(secret)).toEqual({ secret, digits: 6, period: 30, algorithm: 'sha1' });
	const link = `otpauth://totp/Shop:ana%40example.test?secret=${secret}&issuer=Shop&digits=8&period=60&algorithm=SHA256`;
	expect(parseTotp(link)).toEqual({ secret, digits: 8, period: 60, algorithm: 'sha256' });
	expect(() => parseTotp('otpauth://hotp/Shop?secret=JBSWY3DPEHPK3PXP')).toThrow();
	expect(() => parseTotp(`otpauth://totp/Shop?secret=${secret}&digits=12`)).toThrow();
	expect(Account.safeParse({ username: 'ana', password: 'pw', totp: link }).success).toBe(true);
	expect(Account.safeParse({ username: 'ana', password: 'pw', totp: 'otpauth://totp/Shop' }).success).toBe(false);
	// the code is made the way the link says: eight digits
	const login = loginFor(config, 'staff', { username: 'ana', password: 'pw', totp: link });
	// the browser of a project: more hosts by name, never an address with a path
	expect(
		parseProjectConfig('baseUrl: http://x.test\nbrowser:\n  allowedHosts: [auth.x.test:8443]\n  dialogs: accept')
			.browser,
	).toEqual({ allowedHosts: ['auth.x.test:8443'], ignoreHTTPSErrors: false, dialogs: 'accept' });
	expect(() =>
		parseProjectConfig('baseUrl: http://x.test\nbrowser:\n  allowedHosts: ["http://auth.x.test/"]'),
	).toThrow();
	expect(await login?.secret('totp')).toMatch(/^\d{8}$/);
	// ... and the secret inside the link is what is taken out of a text
	expect(login?.redact(`Your key is ${secret}.`)).not.toContain(secret);
});
