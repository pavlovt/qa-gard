/**
 * Reading an e-mail: as much of MIME as finding a code or a sign-in link in one takes. What
 * it is given comes from the tested app, so nothing here throws on nonsense, and nothing
 * takes longer than in proportion to the size of the mail.
 */

export type Mail = {
	subject: string;
	/** What a person would read, from the plain part and the HTML part. */
	text: string;
	/** The web addresses in it, each with the words of its link, or the line before it. */
	links: { url: string; label: string }[];
};

const MAX_HEADER = 64 * 1024;
const MAX_TEXT = 1024 * 1024;
const MAX_DEPTH = 8;
const MAX_PARTS = 50;
const MAX_LINKS = 200;

/** Bytes, kept one per character until their charset is known. */
type Binary = string;

function decode(bytes: Buffer, charset: string | undefined) {
	try {
		return new TextDecoder(charset || 'utf-8').decode(bytes);
	} catch {
		// a charset nobody knows
		return new TextDecoder().decode(bytes);
	}
}

const unquote = (text: Binary) =>
	Buffer.from(
		text.replace(/=([0-9a-f]{2})/gi, (_match, hex: string) => String.fromCharCode(Number.parseInt(hex, 16))),
		'latin1',
	);

/** A header with its encoded words read (RFC 2047): `=?utf-8?B?...?=`. */
function decodeWords(value: Binary) {
	const words = /=\?([^?\s]{1,40})\?([bq])\?([^?\s]*)\?=/gi;
	let text = '';
	let end = 0;
	// neighbours are put together before they are decoded: some mailers cut a character in two
	let run: { charset: string; bytes: Buffer[] } | null = null;
	const flush = () => {
		if (run) text += decode(Buffer.concat(run.bytes), run.charset);
		run = null;
	};
	for (const word of value.matchAll(words)) {
		const between = value.slice(end, word.index);
		const charset = (word[1] ?? '').split('*')[0]?.toLowerCase() ?? '';
		// white space between two encoded words is not part of the text
		if (!run || between.trim() || run.charset !== charset) {
			const joined = run !== null && !between.trim();
			flush();
			if (!joined) text += decode(Buffer.from(between, 'latin1'), 'utf-8');
			run = { charset, bytes: [] };
		}
		const data = word[3] ?? '';
		run.bytes.push(word[2]?.toLowerCase() === 'b' ? Buffer.from(data, 'base64') : unquote(data.replace(/_/g, ' ')));
		end = word.index + word[0].length;
	}
	flush();
	return text + decode(Buffer.from(value.slice(end), 'latin1'), 'utf-8');
}

/** The headers and the body of a mail, or of one part of it. */
function split(raw: Binary) {
	const gap = /\r?\n\r?\n/.exec(raw.slice(0, MAX_HEADER));
	// a part may have no headers at all: it starts with the empty line
	const bare = /^\r?\n/.exec(raw);
	const head = bare ? '' : raw.slice(0, gap ? gap.index : MAX_HEADER);
	const body = bare ? raw.slice(bare[0].length) : gap ? raw.slice(gap.index + gap[0].length) : '';
	const headers = new Map<string, Binary>();
	for (const line of head.replace(/\r?\n(?=[ \t])/g, '').split(/\r?\n/)) {
		const colon = line.indexOf(':');
		const name = line.slice(0, colon).trim().toLowerCase();
		if (colon > 0 && !headers.has(name)) headers.set(name, line.slice(colon + 1).trim());
	}
	return { headers, body };
}

/** A parameter of a header: `text/plain; charset="utf-8"`. */
function parameter(value: string, name: string) {
	const found = new RegExp(`;\\s*${name}\\s*=\\s*(?:"([^"]*)"|([^\\s;"]+))`, 'i').exec(value);
	return found?.[1] ?? found?.[2];
}

function bytesOf(body: Binary, encoding: string) {
	if (encoding === 'base64') return Buffer.from(body, 'base64');
	if (encoding === 'quoted-printable') return unquote(body.replace(/[ \t]{1,80}(?=\r?\n)/g, '').replace(/=\r?\n/g, ''));
	return Buffer.from(body, 'latin1');
}

/** The text without what stands between two marks. An opening without its end is left in. */
function without(text: string, open: string, close: string) {
	// only ASCII letters, so that both have the same length
	const lower = text.replace(/[A-Z]/g, (letter) => letter.toLowerCase());
	let kept = '';
	let at = 0;
	for (;;) {
		const start = lower.indexOf(open, at);
		const end = start < 0 ? -1 : lower.indexOf(close, start + open.length);
		if (end < 0) return kept + text.slice(at);
		// `<head` is also how `<header` starts
		const longer = /[a-z]$/.test(open) && /[a-z]/.test(lower.charAt(start + open.length));
		kept += text.slice(at, longer ? start + open.length : start);
		at = longer ? start + open.length : end + close.length;
	}
}

const named: Record<string, string> = {
	amp: '&',
	lt: '<',
	gt: '>',
	quot: '"',
	apos: "'",
	nbsp: ' ',
	shy: '',
	zwnj: '',
};
const unescapeHtml = (text: string) =>
	text.replace(/&(?:#(\d{1,7})|#x([0-9a-f]{1,6})|([a-z]{2,8}));/gi, (whole, decimal, hex, name) => {
		if (name) return named[name.toLowerCase()] ?? whole;
		const code = decimal ? Number(decimal) : Number.parseInt(hex, 16);
		return code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : '';
	});

const tidy = (text: string) =>
	text
		// what mailers put in to steer line breaks and previews
		.replace(/[\u00ad\u200b-\u200f\u2060\ufeff]/g, '')
		.replace(/[^\S\n]/g, ' ')
		.replace(/ {2,}/g, ' ');

function readHtml(html: string): Pick<Mail, 'text' | 'links'> {
	let body = without(html, '<!--', '-->');
	for (const tag of ['head', 'script', 'style', 'title']) body = without(body, `<${tag}`, `</${tag}>`);
	const links: Mail['links'] = [];
	const strip = (text: string) =>
		tidy(
			unescapeHtml(
				text
					.replace(/\s+/g, ' ')
					// digits shown each in a cell of its own stay on one line
					.replace(/<\/?t[dh]\b[^<>]*>/gi, ' ')
					.replace(/<\/?(?:p|div|br|tr|table|h[1-6]|li|ul|ol|hr|section|center|blockquote)\b[^<>]*>/gi, '\n')
					.replace(/<[^<>]*>/g, ''),
			),
		);
	// each piece starts with the attributes of a link, except the first
	const [, ...pieces] = body.split(/<a(?=\s)/i);
	for (const piece of pieces) {
		const open = piece.indexOf('>');
		const href = /\shref\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>"']+))/i.exec(open < 0 ? '' : piece.slice(0, open));
		if (!href) continue;
		const end = piece.search(/<\/a\s*>/i);
		links.push({
			url: unescapeHtml(href[1] ?? href[2] ?? href[3] ?? '').trim(),
			label: strip(piece.slice(open + 1, end < 0 ? open + 1 : end))
				.trim()
				.slice(0, 200),
		});
	}
	return { text: strip(body), links };
}

function readPlain(source: string): Pick<Mail, 'text' | 'links'> {
	const text = tidy(source.replace(/\r\n?/g, '\n'));
	const links: Mail['links'] = [];
	let before = '';
	for (const line of text.split('\n')) {
		for (const found of line.matchAll(/https?:\/\/[^\s<>"']+/gi)) {
			links.push({
				// the full stop of the sentence is not part of the address
				url: found[0].replace(/[.,;:!?)\]}*]{1,5}$/, ''),
				label: (line.slice(0, found.index).trim() || before).slice(-200),
			});
		}
		if (line.trim()) before = line.trim();
	}
	return { text, links };
}

/** Reads an e-mail as it was sent, one character per byte. */
export function parseMail(raw: Binary): Mail {
	const texts: string[] = [];
	const links: Mail['links'] = [];
	let parts = 0;
	let room = MAX_TEXT;

	const read = (source: Binary, depth: number): Map<string, string> => {
		const { headers, body } = split(source);
		const type = headers.get('content-type') ?? 'text/plain';
		const kind = (/^[^;\s]+/.exec(type)?.[0] ?? '').toLowerCase();
		if (++parts > MAX_PARTS || /^attachment/i.test(headers.get('content-disposition') ?? '')) return headers;
		const boundary = kind.startsWith('multipart/') ? parameter(type, 'boundary') : undefined;
		if (boundary) {
			if (depth >= MAX_DEPTH) return headers;
			const mark = `--${boundary}`;
			let part: string[] | null = null;
			for (const line of body.split('\n')) {
				const rest = line.startsWith(mark) ? line.slice(mark.length).trim() : null;
				if (rest !== '' && rest !== '--') {
					part?.push(line);
					continue;
				}
				if (part) read(part.join('\n'), depth + 1);
				part = rest === '' ? [] : null;
				if (rest === '--') break;
			}
			// cut off before its last mark: what there is may still hold the code
			if (part?.length) read(part.join('\n'), depth + 1);
		} else if (room > 0 && (kind === 'text/plain' || kind === 'text/html')) {
			const encoding = (headers.get('content-transfer-encoding') ?? '').toLowerCase();
			const text = decode(bytesOf(body, encoding), parameter(type, 'charset')).slice(0, room);
			room -= text.length;
			const found = kind === 'text/html' ? readHtml(text) : readPlain(text);
			texts.push(found.text);
			links.push(...found.links.slice(0, MAX_LINKS));
		}
		return headers;
	};

	const subject = decodeWords(read(raw, 0).get('subject') ?? '');
	return { subject, text: texts.join('\n'), links: links.slice(0, MAX_LINKS) };
}

/** "Code" in the languages an app is likely to write in. */
const codeWord = /code|c[oó]dig|codice|\bkod|\bkód|код|\bpin\b|\botp\b|コード|码|碼|코드/i;
const otherNumber = /order|invoice|ticket|reference|phone|\btel\b|\bzip\b|postal|©|copyright/i;
// digits, also in groups ("482 913", "4 8 2 9 1 3"), or capitals with digits ("K7QX-29BD")
const codes =
	/(?<![A-Za-z\u00c0-\u052f\d_/#+&=$€£-]|\d[ .,:])(?:\d{4,10}|\d{3}[ -]\d{3}|\d{4}[ -]\d{4}|\d{2} \d{2} \d{2}|\d(?: \d){3,7}|(?=[A-Z-]{0,12}\d)(?=[\d-]{0,12}[A-Z])[A-Z\d]{3,10}(?:-[A-Z\d]{3,6})?)(?![A-Za-z\u00c0-\u052f\d_/%=&-]|[ .,:]\d)/g;

/** The one-time code of a mail as it is typed, or null when there is none it could be. */
export function findCode({ subject, text }: Mail): string | null {
	// numbers in an address are not codes
	const lines = [subject, ...text.split('\n')]
		.map((line) => line.replace(/https?:\/\/\S+/gi, ' ').replace(/[^\s@]{1,64}@\S+/g, ' '))
		.filter((line) => line.trim());
	let best: { code: string; score: number } | null = null;
	let announced = false;
	for (const line of lines) {
		const alone = line.trim();
		for (const found of line.matchAll(codes)) {
			const shown = found[0];
			const digits = /^[\d -]+$/.test(shown);
			if (!digits && shown.length < 5) continue;
			const before = line.slice(Math.max(0, found.index - 80), found.index);
			const after = line.slice(found.index + shown.length, found.index + shown.length + 80);
			let score = 0;
			if (codeWord.test(before)) score += 4;
			else if (codeWord.test(after)) score += 3;
			else if (announced) score += 2;
			// on a line of its own, as most mails show it
			if (alone === shown) score += 3;
			if (digits && shown.replace(/\D/g, '').length === 6) score += 2;
			if (/^(?:19|20)\d\d$/.test(shown)) score -= 4;
			if (otherNumber.test(before)) score -= 4;
			if (score >= 3 && score > (best?.score ?? 0)) best = { code: digits ? shown.replace(/\D/g, '') : shown, score };
		}
		announced = codeWord.test(line);
	}
	return best?.code ?? null;
}

const secretName = /token|code|key|secret|sig|hash|otp|ticket|nonce|jwt|auth(?!or)|magic|^[ctk]$/i;
/** Whether a part of an address looks made by a machine, not named by a person. */
function random(part: string) {
	if (part.includes('@')) return false;
	if (/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(part) || /^\d{6,}$/.test(part)) return true;
	if (/^[a-z\d]+(?:-[a-z\d]+)+$/.test(part)) return false; // the-title-of-a-page-2
	return part.length >= 16 && (/\d/.test(part) || (/[a-z]/.test(part) && /[A-Z]/.test(part)));
}

/** The parts of a link that let someone in: a token in its query, its path or after its `#`. */
function tokensOf(url: string, depth = 0): string[] {
	const link = URL.parse(url);
	if (!link) return [];
	const found: string[] = [];
	const pairs = (text: string) => {
		for (const pair of text.split('&')) {
			const equals = pair.indexOf('=');
			const raw = pair.slice(equals + 1);
			const value = new URLSearchParams(`v=${raw}`).get('v') ?? '';
			if (/^(?:https?:\/)?\//i.test(value)) {
				// where to go afterwards; it may carry a token of its own
				if (depth === 0 && URL.canParse(value, url)) found.push(...tokensOf(new URL(value, url).href, 1));
			} else if (random(value) || (value.length >= 4 && equals > 0 && secretName.test(pair.slice(0, equals)))) {
				found.push(value, raw);
			}
		}
	};
	for (const part of link.pathname.split('/')) if (random(part)) found.push(part);
	pairs(link.search.slice(1));
	pairs(link.hash.slice(1));
	return found;
}

/** What must not be shown of a link: all of it, and its tokens wherever they turn up. */
export function linkSecrets(url: string): string[] {
	const link = URL.parse(url);
	const tokens = tokensOf(url);
	if (!link || !tokens.length) return [];
	return [
		...new Set([url, link.href, link.pathname + link.search + link.hash, link.pathname + link.search, ...tokens]),
	];
}

const loginWords = /(?:sign|log)[-_ ]?(?:in|on)|magic|verif|confirm|auth|token|code|otp|session|access/i;

/** The sign-in link of a mail: one the app may open that carries a token. Null when there is none. */
export function findLink({ links }: Mail, allowed: (url: string) => boolean): string | null {
	let best: { url: string; score: number } | null = null;
	for (const { url, label } of links) {
		if (!/^https?:\/\//i.test(url) || !allowed(url) || !linkSecrets(url).length) continue;
		const path = url.replace(/^https?:\/\/[^/?#]*/i, '');
		let score = 3;
		if (loginWords.test(path) || loginWords.test(label)) score += 2;
		if (/reset|password/i.test(path)) score -= 2;
		if (/unsubscribe|opt-?out|\.(?:png|jpe?g|gif|svg|webp|css|ico)(?:$|[?#])/i.test(path)) score -= 5;
		if (/unsubscribe|opt[- ]?out/i.test(label)) score -= 5;
		if (score > (best?.score ?? 0)) best = { url, score };
	}
	return best?.url ?? null;
}
