/**
 * Starting the tested app, for a config with `start`. Node only, so it is not part of the
 * package's index: the dashboard imports from there.
 */
import { type ChildProcess, execFile, spawn, spawnSync } from 'node:child_process';
import { setTimeout as sleep } from 'node:timers/promises';
import { stripVTControlCharacters } from 'node:util';
import { CodedError } from './message.js';
import type { ProjectConfig } from './project.js';

/** What to run, where, and the address that says it is up. */
export type AppStart = { command: string; cwd: string; url: string };

/** How the app of a repository is started, or null when its config leaves that to someone else. */
export const appStart = (config: ProjectConfig, cwd: string): AppStart | null =>
	config.start
		? { command: config.start.command, cwd, url: new URL(config.start.readyUrl ?? config.baseUrl).href }
		: null;

/** The environment of the app: the tested repository's code must not see qa-gard's secrets. */
export function appEnv(env: NodeJS.ProcessEnv, drop: readonly string[] = []): NodeJS.ProcessEnv {
	return Object.fromEntries(
		Object.entries(env).filter(([name]) => {
			// names are not case sensitive on Windows
			const upper = name.toUpperCase();
			return upper !== 'ANTHROPIC_API_KEY' && !upper.startsWith('QA_GARD_') && !drop.includes(upper);
		}),
	);
}

export type UseOptions = {
	/** Ends the wait; the app is ended too when nobody else waits for it. */
	signal?: AbortSignal;
	/** The app is being started, and this caller waits for it. */
	onStarting?: () => void;
	/** The app that was being started answers now. */
	onReady?: () => void;
};

type Entry = {
	url: string;
	users: number;
	/** The app answers. */
	up: boolean;
	ready: Promise<void>;
	/** The process we started; null while looking, and when the app ran already. */
	child: ChildProcess | null;
	/** Told when the process is started. */
	spawned: Set<() => void>;
	abort: AbortController;
	ending?: Promise<void>;
};

const windows = process.platform === 'win32';
const gone = (child: ChildProcess) => child.exitCode !== null || child.signalCode !== null;

/**
 * The apps qa-gard started. Everyone who needs the app at one address shares one process,
 * which ends, with everything it started, when the last of them is done.
 */
export class AppPool {
	#entries = new Map<string, Entry>();
	#children = new Set<ChildProcess>();
	#closed = false;

	/** `drop`: more variables, in upper case, that are qa-gard's own and not the app's. */
	constructor(private options: { timeoutMs?: number; drop?: readonly string[] } = {}) {}

	/**
	 * Resolves when the app answers, with what to call when done with it. An app that answers
	 * already is used as it is: nothing is started, and nothing is ended.
	 */
	async use(app: AppStart, { signal, onStarting, onReady }: UseOptions = {}): Promise<() => Promise<void>> {
		for (;;) {
			signal?.throwIfAborted();
			if (this.#closed) throw new Error('qa-gard is shutting down');
			let entry = this.#entries.get(app.url);
			// it was up and its process has ended since: clear it away and start over
			if (entry?.up && entry.child && gone(entry.child)) void this.#end(entry);
			if (entry?.ending) {
				// never start beside a process that is still being ended: it may hold the port
				await unlessAborted(entry.ending, signal);
				continue;
			}
			entry ??= this.#begin(app);
			const release = this.#hold(entry);
			let waited = false;
			const starting = () => {
				waited = true;
				onStarting?.();
			};
			if (!entry.up) {
				if (entry.child) starting();
				else entry.spawned.add(starting);
			}
			try {
				await unlessAborted(entry.ready, signal);
			} catch (error) {
				await release();
				throw error;
			} finally {
				entry.spawned.delete(starting);
			}
			if (waited) onReady?.();
			return release;
		}
	}

	/** Ends every app that was started, for a shutdown. */
	async close() {
		this.#closed = true;
		await Promise.all([...this.#entries.values()].map((entry) => this.#end(entry)));
	}

	/** Counts one more user of an entry; what it returns takes that one away, once. */
	#hold(entry: Entry) {
		entry.users++;
		let released = false;
		return async () => {
			if (released) return;
			released = true;
			if (--entry.users === 0) await this.#end(entry);
		};
	}

	#begin(app: AppStart): Entry {
		const entry: Entry = {
			url: app.url,
			users: 0,
			up: false,
			ready: Promise.resolve(),
			child: null,
			spawned: new Set(),
			abort: new AbortController(),
		};
		// in the map before anything is awaited, so that a second caller finds it
		this.#entries.set(app.url, entry);
		entry.ready = this.#boot(app, entry).catch(async (error) => {
			await this.#end(entry);
			throw error;
		});
		entry.ready.catch(() => {});
		return entry;
	}

	async #boot(app: AppStart, entry: Entry) {
		const { signal } = entry.abort;
		const found = await answers(app.url, signal);
		signal.throwIfAborted();
		if (found) {
			// not ours: forget it, so that the next caller looks again
			this.#forget(entry);
			entry.up = true;
			return;
		}

		const child = spawn(app.command, {
			cwd: app.cwd,
			shell: true,
			stdio: ['ignore', 'pipe', 'pipe'],
			// a process group of its own, so that the whole tree can be ended at once
			detached: !windows,
			windowsHide: true,
			env: appEnv(process.env, this.options.drop),
		});
		let output = '';
		// both streams are read to the end of the process: an app blocks on a full pipe
		for (const stream of [child.stdout, child.stderr]) {
			stream?.setEncoding('utf8').on('data', (text: string) => {
				output = (output + text).slice(-4000);
			});
		}
		let failed: Error | null = null;
		child.on('error', (error) => {
			failed = error;
		});
		const closed = new Promise<void>((resolve) => child.once('close', () => resolve()));
		entry.child = child;
		this.#track(child);
		for (const tell of entry.spawned) tell();

		const timeout = this.options.timeoutMs ?? 60_000;
		const deadline = Date.now() + timeout;
		for (;;) {
			signal.throwIfAborted();
			if (failed || gone(child)) {
				// the last lines may still be on their way
				await Promise.race([closed, sleep(500)]);
				throw new CodedError('app_exited', {
					command: app.command,
					code: child.exitCode ?? child.signalCode ?? '?',
					output: lastLines(failed ? String(failed) : output),
				});
			}
			const left = deadline - Date.now();
			if (left <= 0) {
				throw new CodedError('app_not_answering', {
					url: app.url,
					seconds: Math.round(timeout / 1000),
					output: lastLines(output),
				});
			}
			if (await answers(app.url, signal, Math.min(left, 10_000))) break;
			await sleep(250, undefined, { signal });
		}
		entry.up = true;
	}

	#forget(entry: Entry) {
		if (this.#entries.get(entry.url) === entry) this.#entries.delete(entry.url);
	}

	/** Ends what an entry started. It stays in the map until that is done. */
	#end(entry: Entry) {
		entry.ending ??= (async () => {
			entry.abort.abort();
			if (entry.child) {
				await killTree(entry.child);
				this.#untrack(entry.child);
			}
		})().finally(() => this.#forget(entry));
		return entry.ending;
	}

	#track(child: ChildProcess) {
		if (this.#children.size === 0) process.on('exit', this.#killNow);
		this.#children.add(child);
	}

	#untrack(child: ChildProcess) {
		this.#children.delete(child);
		if (this.#children.size === 0) process.off('exit', this.#killNow);
	}

	/** The last resort, when this process exits without having waited: Playwright does that on Ctrl+C. */
	#killNow = () => {
		for (const child of this.#children) {
			if (!child.pid) continue;
			if (!windows) signalGroup(child.pid, 'SIGKILL');
			else if (!gone(child)) {
				spawnSync('taskkill', ['/pid', String(child.pid), '/T', '/F'], { stdio: 'ignore', windowsHide: true });
			}
		}
	};
}

/** Any response means the app is there, whatever its status. */
async function answers(url: string, signal: AbortSignal, timeout = 5000) {
	try {
		const response = await fetch(url, {
			redirect: 'manual',
			signal: AbortSignal.any([signal, AbortSignal.timeout(timeout)]),
		});
		await response.body?.cancel();
		return true;
	} catch {
		return false;
	}
}

/** Signals a process group; false when nothing is left in it. */
function signalGroup(pid: number, signal: NodeJS.Signals | 0) {
	try {
		process.kill(-pid, signal);
		return true;
	} catch {
		return false;
	}
}

/** Ends a process and everything it started. */
async function killTree(child: ChildProcess) {
	const { pid } = child;
	if (!pid) return;
	const exited = gone(child) ? Promise.resolve() : new Promise<void>((done) => child.once('exit', () => done()));
	if (windows) {
		// a process that has ended cannot be asked for its tree any more
		if (!gone(child)) {
			await new Promise<void>((done) => {
				execFile('taskkill', ['/pid', String(pid), '/T', '/F'], { windowsHide: true }, () => done());
			});
		}
	} else if (signalGroup(pid, 'SIGTERM')) {
		for (let waited = 0; signalGroup(pid, 0); waited += 100) {
			if (waited >= 5000) {
				signalGroup(pid, 'SIGKILL');
				break;
			}
			await sleep(100);
		}
	}
	await Promise.race([exited, sleep(5000, undefined, { ref: false })]);
	child.stdout?.destroy();
	child.stderr?.destroy();
}

/** The end of what the command wrote, to say why it did not come up: enough for a Node stack trace. */
function lastLines(output: string) {
	const lines = stripVTControlCharacters(output)
		.split(/[\r\n]+/)
		.filter((line) => line.trim());
	return (
		lines
			.slice(-20)
			.map((line) => line.slice(0, 300))
			.join('\n') || '-'
	);
}

/** The promise, or the signal's reason as soon as it aborts. */
function unlessAborted<T>(work: Promise<T>, signal: AbortSignal | undefined) {
	if (!signal) return work;
	return new Promise<T>((resolve, reject) => {
		const stop = () => reject(signal.reason);
		if (signal.aborted) return stop();
		signal.addEventListener('abort', stop, { once: true });
		work.then(resolve, reject).finally(() => signal.removeEventListener('abort', stop));
	});
}
