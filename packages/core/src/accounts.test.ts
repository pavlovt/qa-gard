import { expect, test } from 'vitest';
import { loginFor, parseProjectConfig, seenAt, seenBy } from './index.js';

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

test('the source of a fact from the running app says who saw it', () => {
	const fact = (source: string) => ({ id: 'a', topic: 'routes' as const, fact: 'x', source });
	expect(seenAt('/notes')).toBe('browser:/notes');
	expect(seenAt('notes', 'staff')).toBe('browser:/notes as staff');
	expect(seenBy(fact('browser:/notes'))).toBe('visitor');
	expect(seenBy(fact('browser:/notes as staff'))).toBe('staff');
	expect(seenBy(fact('file:src/notes.ts'))).toBeNull();
});
