import { createHmac } from 'node:crypto';

const ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';

/** Decodes a base32 secret as authenticator apps show it: spaces, hyphens, lower case and padding are allowed. */
export function base32(secret: string): Buffer {
	const text = secret.replace(/[\s-]/g, '').replace(/=+$/, '').toUpperCase();
	if (!text) throw new Error('The TOTP secret is empty');
	const bytes: number[] = [];
	let bits = 0;
	let value = 0;
	for (const char of text) {
		const index = ALPHABET.indexOf(char);
		if (index < 0)
			throw new Error('The TOTP secret is not base32: it may only have the letters A to Z and the digits 2 to 7');
		value = (value << 5) | index;
		bits += 5;
		if (bits >= 8) {
			bits -= 8;
			bytes.push((value >>> bits) & 0xff);
			// keep only the bits not used yet, so that a long secret does not overflow
			value &= (1 << bits) - 1;
		}
	}
	return Buffer.from(bytes);
}

export type TotpOptions = { digits?: number; period?: number; algorithm?: 'sha1' | 'sha256' | 'sha512' };

/**
 * The one-time code of a TOTP secret at a moment (RFC 6238). The defaults are what
 * authenticator apps use: six digits, thirty seconds, SHA-1.
 */
export function totp(secret: string, at: number = Date.now(), options: TotpOptions = {}): string {
	const { digits = 6, period = 30, algorithm = 'sha1' } = options;
	const counter = Buffer.alloc(8);
	counter.writeBigUInt64BE(BigInt(Math.floor(at / 1000 / period)));
	const hash = createHmac(algorithm, base32(secret)).update(counter).digest();
	const offset = (hash.at(-1) ?? 0) & 0x0f;
	const code = (hash.readUInt32BE(offset) & 0x7fffffff) % 10 ** digits;
	return String(code).padStart(digits, '0');
}

/** How many milliseconds the code of this moment is still good for. */
export const totpRemaining = (at: number = Date.now(), period = 30) => period * 1000 - (at % (period * 1000));
