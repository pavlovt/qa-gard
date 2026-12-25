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

const ALGORITHMS = ['sha1', 'sha256', 'sha512'] as const;

/** A TOTP secret with how its codes are made. */
export type TotpKey = { secret: string; digits: number; period: number; algorithm: (typeof ALGORITHMS)[number] };

/**
 * Reads what an account has for its authenticator: the base32 secret alone, or the
 * `otpauth://totp/...` link a QR code holds, which also says the number of digits, the
 * period and the algorithm when the app does not use the usual ones. Throws when it is neither.
 */
export function parseTotp(text: string): TotpKey {
	const given = text.trim();
	if (!/^otpauth:/i.test(given)) {
		base32(given);
		return { secret: given, digits: 6, period: 30, algorithm: 'sha1' };
	}
	const link = URL.parse(given);
	if (link?.host.toLowerCase() !== 'totp') throw new Error('The link is not an otpauth://totp/ link');
	const secret = link.searchParams.get('secret') ?? '';
	base32(secret);
	const number = (name: string, usual: number, least: number, most: number) => {
		const said = link.searchParams.get(name);
		if (said === null) return usual;
		const value = Number(said);
		if (!Number.isInteger(value) || value < least || value > most) throw new Error(`The link has no valid ${name}`);
		return value;
	};
	const algorithm = (link.searchParams.get('algorithm') ?? 'sha1').toLowerCase() as TotpKey['algorithm'];
	if (!ALGORITHMS.includes(algorithm))
		throw new Error('The link names an algorithm that is not SHA1, SHA256 or SHA512');
	return { secret, digits: number('digits', 6, 6, 8), period: number('period', 30, 5, 300), algorithm };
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
