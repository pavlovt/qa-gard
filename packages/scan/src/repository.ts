import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative, resolve, sep } from 'node:path';

/** Folders that hold nothing a tester needs: dependencies, build output, version control. */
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
]);

/**
 * Files that may hold secrets. They are never listed, read or searched: what the scan
 * reads is sent to the model, and a secret must not be.
 */
const SECRET =
	/(^|[\\/])(\.env(\..+)?|.*\.(pem|key|p12|pfx|jks|keystore)|id_(rsa|dsa|ecdsa|ed25519)(\.pub)?|\.npmrc|\.netrc|.*(secret|credential)s?.*\.(json|ya?ml|txt|toml))$/i;
/** `.env.example` and the like name the settings without their values. */
const HARMLESS = /\.env\.(example|sample|template|dist)$/i;
export const isSecret = (path: string) => SECRET.test(path) && !HARMLESS.test(path);

const BINARY =
	/\.(png|jpe?g|gif|webp|avif|ico|svgz|pdf|zip|gz|tgz|tar|7z|woff2?|ttf|otf|eot|mp[34]|mov|webm|wasm|db|sqlite3?|lockb|exe|dll|so|dylib)$/i;
const MAX_FILE = 256 * 1024;

export class Refused extends Error {}

/**
 * A repository as the scan may see it: read-only, never outside its folder, never a file
 * that may hold secrets.
 */
export class Repository {
	readonly root: string;

	constructor(root: string) {
		this.root = resolve(root);
	}

	/** The full path of a path the model gave, or a refusal. */
	#inside(path: string) {
		const full = resolve(this.root, path || '.');
		if (full !== this.root && !full.startsWith(this.root + sep)) {
			throw new Refused(`${path} is outside the repository`);
		}
		const shown = this.#shown(full);
		if (shown.split('/').some((part) => SKIPPED_DIRS.has(part)))
			throw new Refused(`${path} is not part of the app's own code`);
		if (isSecret(shown)) throw new Refused(`${path} may hold secrets, so it is not read`);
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
				if (!SKIPPED_DIRS.has(entry.name)) this.#walk(full, found, limit);
			} else if (entry.isFile()) {
				const shown = this.#shown(full);
				if (!isSecret(shown)) found.push(shown);
			}
		}
	}

	/** The files under a folder. A large folder is cut, and says so. */
	list(dir = '.', limit = 400): string {
		const full = this.#inside(dir);
		if (!statSync(full, { throwIfNoEntry: false })?.isDirectory()) throw new Refused(`${dir} is not a folder`);
		const found: string[] = [];
		this.#walk(full, found, limit + 1);
		if (found.length === 0) return '(no files)';
		const cut = found.length > limit;
		return `${found.slice(0, limit).join('\n')}${cut ? `\n(more files than ${limit}: list a folder inside this one)` : ''}`;
	}

	/** Lines of a text file, numbered. */
	read(path: string, from = 1, lines = 300): string {
		const full = this.#inside(path);
		const stat = statSync(full, { throwIfNoEntry: false });
		if (!stat?.isFile()) throw new Refused(`${path} is not a file`);
		if (BINARY.test(path)) throw new Refused(`${path} is not a text file`);
		if (stat.size > MAX_FILE) throw new Refused(`${path} is larger than ${MAX_FILE / 1024} kB: search it instead`);
		const all = readFileSync(full, 'utf8').split(/\r?\n/);
		const start = Math.max(1, Math.floor(from));
		const count = Math.min(Math.max(1, Math.floor(lines)), 400);
		const part = all.slice(start - 1, start - 1 + count);
		const rest = all.length - (start - 1 + part.length);
		return `${part.map((line, index) => `${start + index}\t${line}`).join('\n')}${rest > 0 ? `\n(${rest} more lines, from line ${start + part.length})` : ''}`;
	}

	/** Lines that match a regular expression, as `path:line: text`. */
	search(pattern: string, dir = '.', limit = 60): string {
		let regex: RegExp;
		try {
			regex = new RegExp(pattern, 'i');
		} catch {
			throw new Refused(`${pattern} is not a regular expression`);
		}
		const files: string[] = [];
		this.#walk(this.#inside(dir), files, 5000);
		const matches: string[] = [];
		for (const file of files) {
			if (BINARY.test(file)) continue;
			const full = join(this.root, file);
			if ((statSync(full, { throwIfNoEntry: false })?.size ?? MAX_FILE + 1) > MAX_FILE) continue;
			const lines = readFileSync(full, 'utf8').split(/\r?\n/);
			for (let index = 0; index < lines.length; index++) {
				const line = lines[index] ?? '';
				if (!regex.test(line)) continue;
				matches.push(`${file}:${index + 1}: ${line.trim().slice(0, 200)}`);
				if (matches.length >= limit)
					return `${matches.join('\n')}\n(more matches than ${limit}: narrow the pattern or the folder)`;
			}
		}
		return matches.length ? matches.join('\n') : '(no matches)';
	}
}
