import { readdirSync, readFileSync, realpathSync, statSync } from 'node:fs';
import { join, relative, resolve, sep } from 'node:path';
import { createContext, Script } from 'node:vm';

/**
 * Folders that hold nothing a tester needs: dependencies, build output, version control, and
 * the folders tools keep their keys in. Compared without case: `.GIT` is `.git` on Windows
 * and on a Mac.
 */
const SKIPPED_DIRS = new Set([
	'node_modules',
	'.git',
	'dist',
	'build',
	'out',
	'coverage',
	'.svelte-kit',
	'.next',
	'.nuxt',
	'.turbo',
	'.cache',
	'vendor',
	'target',
	'__pycache__',
	'.venv',
	'venv',
	'.ssh',
	'.gnupg',
	'.aws',
	'.kube',
	'.docker',
	'secrets',
	'.secrets',
]);
const skipped = (name: string) => SKIPPED_DIRS.has(name.toLowerCase());

/**
 * Files that may hold secrets. They are never listed, read or searched: what the scan
 * reads is sent to the model, and a secret must not be.
 */
const SECRET_NAMES = [
	String.raw`\.env(\..+)?`,
	String.raw`.+\.env`,
	String.raw`\.envrc`,
	String.raw`.*\.(pem|key|p12|pfx|jks|keystore|kdbx)`,
	String.raw`.*\.tfvars(\.json)?`,
	String.raw`.*\.tfstate(\..+)?`,
	String.raw`id_(rsa|dsa|ecdsa|ed25519)(\.pub)?`,
	String.raw`\.npmrc|\.netrc|\.pypirc|\.pgpass|\.htpasswd|\.git-credentials|\.dockercfg`,
	// the tokens of yarn and of Composer, a PuTTY key, the password of an Ansible vault, the key of a cloud account
	String.raw`\.yarnrc\.ya?ml|auth\.json|.*\.ppk|\.vault[-_](pass|token)(\..+)?`,
	String.raw`service[-_]?account.*\.json|.*-adminsdk-.*\.json`,
	String.raw`kubeconfig(\.(ya?ml|json))?`,
	'credentials',
	String.raw`.*(secret|credential)s?.*\.(json|ya?ml|txt|toml|ini|properties|env|cfg|conf|sh)`,
];
const SECRET = new RegExp(`(^|[\\\\/])(${SECRET_NAMES.join('|')})$`, 'i');
/** `.env.example` and the like name the settings without their values. */
const HARMLESS = /(\.env\.(example|sample|template|dist)|(^|[\\/.])(example|sample|template)\.env)$/i;
export const isSecret = (path: string) => SECRET.test(path) && !HARMLESS.test(path);

const BINARY =
	/\.(png|jpe?g|gif|webp|avif|ico|svgz|pdf|zip|gz|tgz|tar|7z|woff2?|ttf|otf|eot|mp[34]|mov|webm|wasm|db|sqlite3?|lockb|exe|dll|so|dylib)$/i;
const MAX_FILE = 256 * 1024;
/** How long one search may spend matching, in milliseconds: a pattern can be made to take forever. */
const SEARCH_BUDGET = 2000;
const MAX_PATTERN = 500;

const windows = process.platform === 'win32';

/** A path as the file system has it: links followed, and on Windows its real case and long names. */
const real = (path: string) => {
	try {
		return realpathSync.native(path);
	} catch {
		return null;
	}
};

/** What is at a path, or nothing: also when it may not be looked at. */
const stat = (path: string) => {
	try {
		return statSync(path, { throwIfNoEntry: false });
	} catch {
		return undefined;
	}
};

/** Matches the lines of one file where a pattern that never ends can be cut off. */
const matching = new Script('lines.map((line) => regex.test(line))');

export class Refused extends Error {}

/**
 * A repository as the scan may see it: read-only, never outside its folder, never a file
 * that may hold secrets.
 */
export class Repository {
	readonly root: string;

	constructor(root: string) {
		this.root = real(resolve(root)) ?? resolve(root);
	}

	/** Whether a full path is the root or below it. */
	#within(full: string) {
		return full === this.root || full.startsWith(this.root.endsWith(sep) ? this.root : this.root + sep);
	}

	/** Refuses a path that is not the app's own code or may hold secrets. `shown` is a path from the root. */
	#allowed(shown: string, path: string) {
		if (shown.split('/').some(skipped)) throw new Refused(`${path} is not part of the app's own code`);
		if (isSecret(shown)) throw new Refused(`${path} may hold secrets, so it is not read`);
	}

	/**
	 * The full path of a path the model gave, or a refusal. Both the path as it was given and the
	 * one it leads to are looked at: a link, or another spelling of a name, must not get past.
	 */
	#inside(path: string) {
		if (path.includes('\0')) throw new Refused('That is not a path');
		const asked = resolve(this.root, path || '.');
		if (!this.#within(asked)) throw new Refused(`${path} is outside the repository`);
		const shown = this.#shown(asked);
		// Windows opens `.env::$DATA`, `.env.` and `.env ` as `.env`
		if (windows && shown.split('/').some((part) => part.includes(':') || /[. ]$/.test(part))) {
			throw new Refused(`${path} is not a name of a file here`);
		}
		this.#allowed(shown, path);
		const full = real(asked);
		// nothing is there: whoever asked says so in its own words
		if (full === null) return asked;
		if (!this.#within(full)) throw new Refused(`${path} is outside the repository`);
		this.#allowed(this.#shown(full), path);
		return full;
	}

	#shown(full: string) {
		return relative(this.root, full).split(sep).join('/');
	}

	/** Every file the scan may read, as paths from the root. */
	#walk(dir: string, found: string[], limit: number) {
		let entries: import('node:fs').Dirent[];
		try {
			entries = readdirSync(dir, { withFileTypes: true });
		} catch {
			return;
		}
		for (const entry of entries.sort((a, b) => a.name.localeCompare(b.name))) {
			if (found.length >= limit) return;
			// a link could lead out of the repository
			if (entry.isSymbolicLink()) continue;
			const full = join(dir, entry.name);
			if (entry.isDirectory()) {
				if (!skipped(entry.name)) this.#walk(full, found, limit);
			} else if (entry.isFile()) {
				const shown = this.#shown(full);
				if (!isSecret(shown)) found.push(shown);
			}
		}
	}

	/** The files under a folder. A large folder is cut, and says so. */
	list(dir = '.', limit = 400): string {
		const full = this.#inside(dir);
		if (!stat(full)?.isDirectory()) throw new Refused(`${dir} is not a folder`);
		const found: string[] = [];
		this.#walk(full, found, limit + 1);
		if (found.length === 0) return '(no files)';
		const cut = found.length > limit;
		return `${found.slice(0, limit).join('\n')}${cut ? `\n(more files than ${limit}: list a folder inside this one)` : ''}`;
	}

	/** Lines of a text file, numbered. */
	read(path: string, from = 1, lines = 300): string {
		const full = this.#inside(path);
		const found = stat(full);
		if (!found?.isFile()) throw new Refused(`${path} is not a file`);
		if (BINARY.test(path) || BINARY.test(full)) throw new Refused(`${path} is not a text file`);
		if (found.size > MAX_FILE) throw new Refused(`${path} is larger than ${MAX_FILE / 1024} kB: search it instead`);
		let all: string[];
		try {
			all = readFileSync(full, 'utf8').split(/\r?\n/);
		} catch {
			// held by the running app, or another account's: said to the model, which reads on elsewhere
			throw new Refused(`${path} cannot be read`);
		}
		const start = Math.max(1, Math.floor(from));
		const count = Math.min(Math.max(1, Math.floor(lines)), 400);
		const part = all.slice(start - 1, start - 1 + count);
		const rest = all.length - (start - 1 + part.length);
		return `${part.map((line, index) => `${start + index}\t${line}`).join('\n')}${rest > 0 ? `\n(${rest} more lines, from line ${start + part.length})` : ''}`;
	}

	/** Lines that match a regular expression, as `path:line: text`. */
	search(pattern: string, dir = '.', limit = 60): string {
		if (pattern.length > MAX_PATTERN) throw new Refused(`The pattern is longer than ${MAX_PATTERN} characters`);
		let regex: RegExp;
		try {
			regex = new RegExp(pattern, 'i');
		} catch {
			throw new Refused(`${pattern} is not a regular expression`);
		}
		const files: string[] = [];
		this.#walk(this.#inside(dir), files, 5000);
		const matches: string[] = [];
		const context = createContext({ regex, lines: [] as string[] });
		const until = Date.now() + SEARCH_BUDGET;
		for (const file of files) {
			if (BINARY.test(file)) continue;
			const full = join(this.root, file);
			let lines: string[];
			try {
				if ((statSync(full, { throwIfNoEntry: false })?.size ?? MAX_FILE + 1) > MAX_FILE) continue;
				lines = readFileSync(full, 'utf8').split(/\r?\n/);
			} catch {
				// one file that cannot be opened must not end the search of all the others
				continue;
			}
			const left = until - Date.now();
			let hits: boolean[];
			try {
				if (left <= 0) throw new Error('late');
				context.lines = lines;
				// in a context of its own, because only there can a match that does not end be ended
				hits = matching.runInContext(context, { timeout: left }) as boolean[];
			} catch {
				const found = matches.length ? `${matches.join('\n')}\n` : '';
				throw new Refused(
					`${found}(the search took too long and was cut off: use a simpler pattern, or a folder with fewer files)`,
				);
			}
			for (let index = 0; index < lines.length; index++) {
				if (!hits[index]) continue;
				matches.push(`${file}:${index + 1}: ${(lines[index] ?? '').trim().slice(0, 200)}`);
				if (matches.length >= limit)
					return `${matches.join('\n')}\n(more matches than ${limit}: narrow the pattern or the folder)`;
			}
		}
		return matches.length ? matches.join('\n') : '(no matches)';
	}
}
