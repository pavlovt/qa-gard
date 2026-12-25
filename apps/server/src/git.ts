/**
 * The git calls of git projects and their flow groups. The address and the branch come from
 * a person, and what is in the repository from whoever can push to it: no call goes through
 * a shell, no hook runs, nothing waits for a prompt, and only the allowed protocols are spoken.
 */
import { execFileSync, spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { lstat, readdir, readFile, rename, rm, rmdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { appEnv, killTree } from '@qa-gard/core/app';
import { Injectable } from 'hinojs';

export type GitErrorCode = 'git_url_invalid' | 'git_failed' | 'branch_not_found';

/** `params`: `{ command, detail }` for `git_failed`, `{ branch }` for `branch_not_found`, none for a bad address. */
export class GitError extends Error {
	constructor(
		readonly code: GitErrorCode,
		readonly params?: Record<string, string>,
	) {
		super(`${code}${params ? ` ${JSON.stringify(params)}` : ''}`);
	}
}

const windows = process.platform === 'win32';
/** For what talks to the server or writes a whole checkout, and for what only reads. */
const LONG = 600_000;
const SHORT = 60_000;
/** The most of what git prints that is kept: the list of a large repository's branches is far below it. */
const MAX_OUTPUT = 16 * 1024 * 1024;

const settings = [
	// a path under a file: there can never be a hook there
	`core.hooksPath=${process.execPath}`,
	'core.longpaths=true',
	// nothing that stays behind and holds files of a checkout
	'core.fsmonitor=false',
	'gc.autoDetach=false',
	'maintenance.autoDetach=false',
	'submodule.recurse=false',
].flatMap((setting) => ['-c', setting]);

/** Variables that would point git at another repository, or make it print what it sends. */
const dropped =
	/^(GIT_(DIR|WORK_TREE|IMPLICIT_WORK_TREE|COMMON_DIR|INDEX_FILE|OBJECT_DIRECTORY|ALTERNATE_OBJECT_DIRECTORIES|NAMESPACE|PREFIX|SHALLOW_FILE|GRAFT_FILE|NO_REPLACE_OBJECTS|REPLACE_REF_BASE|CONFIG|CONFIG_PARAMETERS|CONFIG_COUNT|CURL_VERBOSE|TRACE.*))$/i;

const host = String.raw`(?:[A-Za-z0-9][A-Za-z0-9.-]*|\[[0-9A-Fa-f:.]+\])`;
const user = '[A-Za-z0-9_][A-Za-z0-9._-]*';
const path = String.raw`[^?#\\]+`;
// Each part is spelled out, not left to a URL parser: git reads the text itself. It decodes
// `%2D` to `-`, so nothing encoded is taken where a name could become an option of ssh.
const forms: Record<string, RegExp[]> = {
	https: [new RegExp(`^https://${host}(?::\\d{1,5})?/${path}$`)],
	ssh: [
		new RegExp(`^ssh://(?:${user}@)?${host}(?::\\d{1,5})?/${path}$`),
		new RegExp(`^${user}@${host}:(?![-:]|//)${path}$`),
	],
	file: [/^file:\/\/.+$/],
};

/** Whatever was in front of an `@` in an address: a token or a password. */
const mask = (text: string) => text.replace(/\/\/[^/\s'"]*@/g, '//***@');

const repoArgs = (repo: string) => [`--git-dir=${join(repo, '.git')}`];
// with both given, git never looks in the folders above for a repository
const checkoutArgs = (dir: string) => [`--git-dir=${join(dir, '.git')}`, `--work-tree=${dir}`];

type Call = { env?: Record<string, string>; signal?: AbortSignal; timeoutMs?: number };

/**
 * `repo` is the clone of a git project and `dir` the checkout of a group, a detached
 * worktree of it. Both are folders qa-gard made and may delete. Calls that write to one
 * repository take turns. A stop rejects with the signal's reason, after git has ended;
 * every other failure is a `GitError`, except of the file system while removing.
 */
@Injectable()
export class GitService {
	/** A test adds `file`, to work on a repository on this machine. */
	protocols: readonly string[] = ['https', 'ssh'];

	#turns = new Map<string, Promise<unknown>>();

	/** Throws `git_url_invalid` for anything but `https://…`, `ssh://…` and `user@host:path`, without a password. */
	checkUrl(url: string) {
		const fits =
			url.length <= 2000 &&
			!url.startsWith('-') &&
			!/[\s\p{Cc}]|%(?:[01][0-9a-f]|7f)/iu.test(url) &&
			this.protocols.some((protocol) => forms[protocol]?.some((form) => form.test(url)));
		if (!fits) throw new GitError('git_url_invalid');
	}

	/** Throws `branch_not_found` for a name no branch can have. */
	async checkBranch(branch: string, signal?: AbortSignal) {
		const refused = () => new GitError('branch_not_found', { branch: branch.slice(0, 200) });
		// git refuses most of these too, but `@{-1}` it would read as the name of another branch
		if (branch.length > 200 || branch.startsWith('-') || branch.includes('@{') || /[\s\p{Cc}]/u.test(branch)) {
			throw refused();
		}
		const result = await this.#spawn(['check-ref-format', '--branch', branch], { signal, timeoutMs: SHORT });
		if (result.code === null) throw new GitError('git_failed', { command: 'check-ref-format', detail: result.detail });
		if (result.code !== 0 || result.stdout.replace(/\r?\n$/, '') !== branch) throw refused();
	}

	/** The branches of a repository, and with that: whether this machine can read it. */
	async lsRemote(url: string, signal?: AbortSignal): Promise<string[]> {
		this.checkUrl(url);
		const output = await this.#git('ls-remote', ['ls-remote', '--heads', '--', url], {
			env: await this.#ssh(),
			signal,
			timeoutMs: SHORT,
		});
		return output.split('\n').flatMap((line) => {
			const ref = line.split('\t')[1];
			return ref?.startsWith('refs/heads/') ? [ref.slice('refs/heads/'.length)] : [];
		});
	}

	/**
	 * Clones into `repo` when there is no clone yet, and else fetches into it. The clone is
	 * made beside it and moved there when it is whole, so that a broken one is never used.
	 */
	async sync(url: string, repo: string, signal?: AbortSignal): Promise<'cloned' | 'fetched'> {
		this.checkUrl(url);
		const at = resolve(repo);
		return this.#locked(at, signal, async () => {
			const env = await this.#ssh();
			if (existsSync(join(at, '.git'))) {
				await unlock(join(at, '.git'), ['packed-refs.lock']);
				// by the address, not by `origin`: the repository's code could have changed that
				const fetch = ['fetch', '--prune', '--no-tags', '--no-recurse-submodules', '--', url];
				await this.#git('fetch', [...repoArgs(at), ...fetch, '+refs/heads/*:refs/remotes/origin/*'], { env, signal });
				return 'fetched';
			}
			const made = `${at}.tmp`;
			await remove(made);
			const clone = ['clone', '--no-checkout', '--no-tags', '--no-recurse-submodules', '--origin', 'origin'];
			await this.#git('clone', [...clone, '--', url, made], { env, signal });
			await move(made, at);
			return 'cloned';
		});
	}

	/** The commit a branch was at when last fetched. */
	async resolveBranch(repo: string, branch: string, signal?: AbortSignal): Promise<string> {
		await this.checkBranch(branch, signal);
		// the whole name, and only that one: `rev-parse` would try others
		const ref = `refs/remotes/origin/${branch}`;
		const list = ['for-each-ref', '--format=%(objectname) %(refname)', ref];
		const output = await this.#git('for-each-ref', [...repoArgs(resolve(repo)), ...list], {
			signal,
			timeoutMs: SHORT,
		});
		const sha = output
			.split('\n')
			.map((line) => line.split(' '))
			.find(([, name]) => name === ref)?.[0];
		if (!sha) throw new GitError('branch_not_found', { branch });
		return sha;
	}

	/**
	 * Makes the checkout at `dir`, detached at the commit, and true. False when there is one
	 * that works already: it is left as it is, for `changed` and `checkout`. A broken one, of
	 * a call that was cut off, is removed and made again.
	 */
	async addWorktree(repo: string, dir: string, sha: string, signal?: AbortSignal): Promise<boolean> {
		checkSha(sha);
		const at = resolve(repo);
		const to = resolve(dir);
		return this.#locked(at, signal, async () => {
			const link = await lstat(join(to, '.git')).catch(() => null);
			if (link) {
				const head = [...checkoutArgs(to), 'rev-parse', '--verify', '--quiet', 'HEAD^{commit}'];
				const { code, detail } = await this.#spawn(head, { signal, timeoutMs: SHORT });
				if (code === 0) return false;
				// git did not run to its end: that says nothing about the checkout
				if (code === null) throw new GitError('git_failed', { command: 'worktree add', detail });
				// a folder `.git` is a repository of its own, which this did not make
				if (!link.isFile()) throw new GitError('git_failed', { command: 'worktree add', detail: `${to} is in use` });
				await remove(to);
			}
			// twice forced: also over what git still remembers of a checkout that is gone
			const add = ['worktree', 'add', '--force', '--force', '--detach', '--', to, sha];
			await this.#git('worktree add', [...repoArgs(at), ...add], { signal });
			return true;
		});
	}

	/** The tracked files of a checkout that differ from its commit. */
	async changed(repo: string, dir: string, signal?: AbortSignal): Promise<string[]> {
		const to = resolve(dir);
		return this.#locked(resolve(repo), signal, async () => {
			await unlockCheckout(to);
			const status = ['status', '--porcelain', '-z', '--untracked-files=no', '--no-renames'];
			const output = await this.#git('status', [...checkoutArgs(to), ...status], { signal });
			return output
				.split('\0')
				.filter(Boolean)
				.map((entry) => entry.slice(3));
		});
	}

	/**
	 * What a repository says about itself, for a caller that cannot wait. `dir` is a folder of
	 * it. git is told to go there and is not started there: Windows would look for `git.exe` in
	 * that folder first. With `own`, `dir` is a checkout qa-gard made, and only its `.git`
	 * counts. Rejects as `execFileSync` does.
	 */
	read(dir: string, args: string[], own = false): string {
		const where = ['-C', dir, ...(own ? checkoutArgs(resolve(dir)) : [])];
		return execFileSync('git', [...settings, ...where, ...args], {
			cwd: tmpdir(),
			env: this.#env(),
			encoding: 'utf8',
			stdio: ['ignore', 'pipe', 'ignore'],
			windowsHide: true,
		});
	}

	/** Puts a checkout on the commit, over any change to a tracked file. Untracked files stay. */
	async checkout(repo: string, dir: string, sha: string, signal?: AbortSignal) {
		checkSha(sha);
		const to = resolve(dir);
		await this.#locked(resolve(repo), signal, async () => {
			await unlockCheckout(to);
			await this.#git('checkout', [...checkoutArgs(to), 'checkout', '--force', '--detach', sha, '--'], { signal });
		});
	}

	/**
	 * Removes a checkout with everything in it, and what the repository knows of it. Also
	 * when either is gone already. Rejects with the file system's error when files stay.
	 */
	async removeWorktree(repo: string, dir: string) {
		const at = resolve(repo);
		const to = resolve(dir);
		await this.#locked(at, undefined, async () => {
			if ((await lstat(join(to, '.git')).catch(() => null))?.isDirectory()) {
				throw new GitError('git_failed', { command: 'worktree remove', detail: `${to} is not a checkout` });
			}
			// not `git worktree remove`: this unlinks a junction of `node_modules` and does not follow it
			await remove(to);
			if (!existsSync(join(at, '.git'))) return;
			// forgets it also when a cut off call left it locked; that it is not known is fine
			const forget = ['worktree', 'remove', '--force', '--force', '--', to];
			await this.#spawn([...repoArgs(at), ...forget], { timeoutMs: SHORT });
			await this.#git('worktree prune', [...repoArgs(at), 'worktree', 'prune'], { timeoutMs: SHORT });
		});
	}

	/** Runs `work` when everything asked before it for this repository has ended. */
	async #locked<T>(repo: string, signal: AbortSignal | undefined, work: () => Promise<T>): Promise<T> {
		const key = windows ? repo.toLowerCase() : repo;
		const before = this.#turns.get(key) ?? Promise.resolve();
		let done = () => {};
		const mine = new Promise<void>((end) => {
			done = end;
		});
		const turn = before.then(() => mine);
		this.#turns.set(key, turn);
		try {
			// a stop ends the waiting for the turn too
			await new Promise<void>((go, stop) => {
				const abort = () => stop(signal?.reason);
				if (signal?.aborted) return abort();
				signal?.addEventListener('abort', abort, { once: true });
				before.then(() => {
					signal?.removeEventListener('abort', abort);
					go();
				});
			});
			return await work();
		} finally {
			done();
			// nobody waits behind this one: the repository is not remembered for ever
			if (this.#turns.get(key) === turn) this.#turns.delete(key);
		}
	}

	/** ssh must fail rather than ask. What the machine is set up with for git is kept. */
	async #ssh(): Promise<Record<string, string>> {
		const own =
			process.env.GIT_SSH_COMMAND ||
			(await this.#spawn(['config', '--get', 'core.sshCommand'], { timeoutMs: SHORT })).stdout.trim();
		// another program in place of ssh, such as plink, does not take its options
		if (!own && process.env.GIT_SSH) return {};
		return { GIT_SSH_COMMAND: `${own || 'ssh'} -o BatchMode=yes` };
	}

	async #git(command: string, args: string[], call: Call): Promise<string> {
		const { code, stdout, detail } = await this.#spawn(args, call);
		if (code !== 0) throw new GitError('git_failed', { command, detail });
		return stdout;
	}

	/** The environment of git: nothing of qa-gard's secrets, nothing that leads elsewhere, and no prompts. */
	#env(given?: Record<string, string>) {
		const inherited = Object.entries(appEnv(process.env)).filter(([name]) => !dropped.test(name));
		return {
			...Object.fromEntries(inherited),
			...given,
			GIT_ALLOW_PROTOCOL: this.protocols.join(':'),
			GIT_TERMINAL_PROMPT: '0',
			GCM_INTERACTIVE: 'never',
			// set and empty: no window that asks for a password either
			GIT_ASKPASS: '',
		};
	}

	/** `code` is null when git did not run to its end. */
	async #spawn(args: string[], { env, signal, timeoutMs = LONG }: Call) {
		signal?.throwIfAborted();
		const child = spawn('git', [...settings, ...args], {
			// never a checkout: Windows looks for `git.exe` in this folder first
			cwd: tmpdir(),
			env: this.#env(env),
			stdio: ['ignore', 'pipe', 'pipe'],
			// a process group of its own, so that what git starts can be ended with it
			detached: !windows,
			windowsHide: true,
		});
		let stdout = '';
		let stderr = '';
		let failed = '';
		let overflow = false;
		child.stdout.setEncoding('utf8').on('data', (text: string) => {
			// a repository can make git say more than fits in memory: what is asked of it never needs this much
			if (stdout.length < MAX_OUTPUT) stdout += text;
			else overflow = true;
		});
		child.stderr.setEncoding('utf8').on('data', (text: string) => {
			stderr = (stderr + text).slice(-8000);
		});
		const closed = new Promise<void>((done) => {
			child.once('close', () => done());
			child.on('error', (error) => {
				failed = error.message;
				if (!child.pid) done();
			});
		});
		// something left behind that holds the output must not hold the call
		child.once('exit', () => {
			setTimeout(() => {
				child.stdout.destroy();
				child.stderr.destroy();
			}, 5000).unref();
		});
		const late = AbortSignal.timeout(timeoutMs);
		const stop = signal ? AbortSignal.any([signal, late]) : late;
		let ending: Promise<unknown> | undefined;
		const end = () => {
			ending = killTree(child);
		};
		stop.addEventListener('abort', end, { once: true });
		await closed;
		stop.removeEventListener('abort', end);
		await ending;
		signal?.throwIfAborted();
		if (overflow) failed ||= 'git said more than qa-gard reads';
		const said = ending ? `timed out after ${timeoutMs / 1000} s\n${stderr}` : failed || stderr;
		return { code: ending || failed ? null : child.exitCode, stdout, detail: mask(said).trim().slice(-2000) };
	}
}

/** A commit is all that may stand where git takes a commit. */
function checkSha(sha: string) {
	if (!/^(?:[0-9a-f]{40}|[0-9a-f]{64})$/.test(sha)) {
		throw new GitError('git_failed', { command: 'checkout', detail: 'not a commit' });
	}
}

/**
 * Removes the lock files a git that was killed left behind, which would fail every call
 * after it. Only in the repository's turn: then none of ours is at work.
 */
async function unlock(dir: string, files: string[]) {
	const refs = await readdir(join(dir, 'refs'), { recursive: true }).catch(() => []);
	const locks = refs.filter((name) => name.endsWith('.lock')).map((name) => join('refs', name));
	await Promise.all([...files, ...locks].map((file) => rm(join(dir, file), { force: true })));
}

/** The same for the index and the HEAD of one checkout, which are kept in the repository. */
async function unlockCheckout(dir: string) {
	const link = await readFile(join(dir, '.git'), 'utf8').catch(() => '');
	const own = /^gitdir: (.+?)\r?$/m.exec(link)?.[1];
	if (own) await unlock(resolve(dir, own), ['index.lock', 'HEAD.lock']);
}

const remove = (dir: string) => rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });

/** Moves a whole clone into place. Windows refuses for a moment while something reads the new files. */
async function move(from: string, to: string) {
	// an empty folder in the way, on Windows
	await rmdir(to).catch(() => {});
	for (let tries = 0; ; tries++) {
		try {
			return await rename(from, to);
		} catch (error) {
			if (tries === 20) throw new GitError('git_failed', { command: 'clone', detail: String(error) });
			await sleep(250);
		}
	}
}
