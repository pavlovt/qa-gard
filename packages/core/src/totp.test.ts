import { expect, test } from 'vitest';
import { base32, totp, totpRemaining } from './totp.js';

// the secrets and codes of RFC 6238, appendix B: "12345678901234567890" and its longer forms, in base32
const sha1 = 'GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ';
const sha256 = 'GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQGEZA====';
const sha512 =
	'GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQGEZDGNA=';

test('the codes are those of RFC 6238', () => {
	const eight = { digits: 8 };
	expect(totp(sha1, 59_000, eight)).toBe('94287082');
	expect(totp(sha1, 1111111109_000, eight)).toBe('07081804');
	expect(totp(sha1, 20000000000_000, eight)).toBe('65353130');
	expect(totp(sha256, 59_000, { ...eight, algorithm: 'sha256' })).toBe('46119246');
	expect(totp(sha256, 1234567890_000, { ...eight, algorithm: 'sha256' })).toBe('91819424');
	expect(totp(sha512, 59_000, { ...eight, algorithm: 'sha512' })).toBe('90693936');
	// six digits are the last six of the same number
	expect(totp(sha1, 59_000)).toBe('287082');
});

test('a secret is read the way authenticator apps show it', () => {
	expect(base32('gezd gnbv-GY3T qojq').toString()).toBe('1234567890');
	expect(totp('gezd gnbv gy3t qojq gezd gnbv gy3t qojq', 59_000)).toBe('287082');
	expect(() => totp('not base32!')).toThrow('base32');
	expect(() => totp('  ')).toThrow('empty');
});

test('a code says how long it is still good for', () => {
	expect(totpRemaining(0)).toBe(30_000);
	expect(totpRemaining(29_000)).toBe(1000);
	expect(totpRemaining(31_500)).toBe(28_500);
});
