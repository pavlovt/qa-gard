/**
 * Starting the tested app, for a config with `start`. Node only, so it is not part of the
 * package's index: the dashboard imports from there.
 */
import { type ChildProcess, execFile, spawn, spawnSync } from 'node:child_process';
import { connect } from 'node:net';
import { setTimeout as sleep } from 'node:timers/promises';
import { stripVTControlCharacters } from 'node:util';
import { unlessAborted } from './abort.js';
import { CodedError } from './message.js';
import type { ProjectConfig } from './project.js';

/**
 * What to run, where, and the address that says it is up. `env` is added to the app's
 * environment. With `own`, only an app started here will do: when something else is at
 * the address already, it is refused instead of used.
 */
export type AppStart = { command: string; cwd: string; url: string; env?: Record<string, string>; own?: boolean };

/** How the app of a repository is started, or null when its config leaves that to someone else. */
export const appStart = (config: ProjectConfig, cwd: string): AppStart | null =>
	config.start
		? { command: config.start.command, cwd, url: new URL(config.start.readyUrl ?? config.baseUrl).href }
		: null;

/** The command that puts the app's test data back, where to run it, and whether the app has to answer first. */
export type Reset = {
	command: string;
	cwd: string;
	afterStart: boolean;
	timeoutMs: number;
	env?: Record<string, string>;
};

/** How the test data of a repository's app is reset, or null when its config has no such command. */
export const resetOf = (config: ProjectConfig, cwd: string): Reset | null =>
	config.reset
		? {
				command: config.reset.command,
				cwd,
				afterStart: config.reset.afterStart === true,
				timeoutMs: config.reset.timeout * 1000,
			}
		: null;

/** The environment of the app: the tested repository's code must not see qa-gard's secrets. */
export function appEnv(env: NodeJS.ProcessEnv, drop: readonly string[] = []): NodeJS.ProcessEnv {
	const dropped = new Set(drop.map((name) => name.toUpperCase()));
	return Object.fromEntries(
		Object.entries(env).filter(([name]) => {
			// names are not case sensitive on Windows
			const upper = name.toUpperCase();
			return !upper.startsWith('ANTHROPIC_') && !upper.startsWith('QA_GARD_') && !dropped.has(upper);
		}),
	);
}

/** The environment of a command of the tested repository: `appEnv`, and over it what was given for the app. */
function commandEnv(given: Record<string, string> = {}, drop: readonly string[] = []): NodeJS.ProcessEnv {
	const env = appEnv(process.env, drop);
	if (windows) {
		// `Path` and `PATH` are one variable there: the given one has to be the one that is left
		const names = new Set(Object.keys(given).map((name) => name.toUpperCase()));
		for (const name of Object.keys(env)) if (names.has(name.toUpperCase())) delete env[name];
	}
	return { ...env, ...given };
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
	app: AppStart;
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
	/** Something the command started may still be running after its end. */
	left: boolean;
	/** Resolves when the address is free for another app: this one has ended, or it was not ours. */
	gone: Promise<void>;
	free: () => void;
};

const windows = process.platform === 'win32';
const gone = (child: ChildProcess) => child.exitCode !== null || child.signalCode !== null;

/** Where an app listens. Two paths of one address, or two names of this machine, are the same place. */
function placeOf({ url }: AppStart) {
	const { hostname, port, protocol } = new URL(url);
	const local = /^(?:localhost|.+\.localhost|127\.[\d.]+|0\.0\.0\.0|\[::1?\])$/.test(hostname);
	return `${local ? 'here' : hostname}:${port || (protocol === 'https:' ? 443 : 80)}`;
}
const envOf = ({ env = {} }: AppStart) => JSON.stringify(Object.entries(env).sort());
const sameApp = (a: AppStart, b: AppStart) =>
	a.command === b.command && a.cwd === b.cwd && a.url === b.url && !a.own === !b.own && envOf(a) === envOf(b);

/**
 * The apps qa-gard started. Everyone who needs the same app shares one process, which
 * ends, with everything it started, when the last of them is done. Two different apps at
 * one address take turns: a run must never reach the app of another project.
 */
export class AppPool {
	#entries = new Map<string, Entry>();
	#closed = false;

	/** `drop`: more variables, in upper case, that are qa-gard's own and not the app's. */
	constructor(private options: { timeoutMs?: number; drop?: readonly string[] } = {}) {}

	/**
	 * Resolves when the app answers, with what to call when done with it. An app that answers
	 * already is used as it is: nothing is started, and nothing is ended. Unless it has to be
	 * our `own`: then that fails.
	 */
	async use(app: AppStart, { signal, onStarting, onReady }: UseOptions = {}): Promise<() => Promise<void>> {
		for (;;) {
			signal?.throwIfAborted();
			if (this.#closed) throw new Error('qa-gard is shutting down');
			const place = placeOf(app);
			let entry = this.#entries.get(place);
			if (entry && !entry.ending && !sameApp(entry.app, app)) {
				await unlessAborted(entry.gone, signal);
				continue;
			}
			// it was up and its process has ended since: clear it away and start over
			if (entry?.up && entry.child && gone(entry.child)) void this.#end(entry);
			if (entry?.ending) {
				// never start beside a process that is still being ended: it may hold the port
				await unlessAborted(entry.ending, signal);
				continue;
			}
			entry ??= this.#begin(app, place);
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

	#begin(app: AppStart, place: string): Entry {
		let free = () => {};
		const gone = new Promise<void>((resolve) => {
			free = resolve;
		});
		const entry: Entry = {
			app,
			users: 0,
			up: false,
			ready: Promise.resolve(),
			child: null,
			spawned: new Set(),
			abort: new AbortController(),
			left: false,
			gone,
			free,
		};
		// in the map before anything is awaited, so that a second caller finds it
		this.#entries.set(place, entry);
		entry.ready = this.#boot(app, entry).catch(async (error) => {
			await this.#end(entry);
			if (error instanceof CodedError && entry.left) {
				throw new CodedError('app_left_running', { command: app.command, output: error.params?.output ?? '-' });
			}
			throw error;
		});
		entry.ready.catch(() => {});
		return entry;
	}

	async #boot(app: AppStart, entry: Entry) {
		const { signal } = entry.abort;
		// for an app of our own, whatever takes connections there is in the way, however slow to answer
		const found = app.own ? await listens(app.url) : await answers(app.url, signal);
		signal.throwIfAborted();
		if (found) {
			if (app.own) throw new CodedError('app_address_taken', { url: app.url });
			// not ours: forget it, so that the next caller looks again
			this.#forget(entry);
			entry.up = true;
			return;
		}

		const { child, closed, output, failed } = launch(app.command, app.cwd, commandEnv(app.env, this.options.drop));
		entry.child = child;
		for (const tell of entry.spawned) tell();

		const timeout = this.options.timeoutMs ?? 60_000;
		const deadline = Date.now() + timeout;
		for (;;) {
			signal.throwIfAborted();
			if (failed() || gone(child)) {
				// the last lines may still be on their way
				await Promise.race([closed, sleep(500)]);
				throw new CodedError('app_exited', {
					command: app.command,
					code: child.exitCode ?? child.signalCode ?? '?',
					output: lastLines(failed() ? String(failed()) : output(), app.env),
				});
			}
			const left = deadline - Date.now();
			if (left <= 0) {
				throw new CodedError('app_not_answering', {
					url: app.url,
					seconds: Math.round(timeout / 1000),
					output: lastLines(output(), app.env),
				});
			}
			if (await answers(app.url, signal, Math.min(left, 10_000))) break;
			await sleep(250, undefined, { signal });
		}
		entry.up = true;
	}

	#forget(entry: Entry) {
		const place = placeOf(entry.app);
		if (this.#entries.get(place) === entry) this.#entries.delete(place);
		entry.free();
	}

	/** Ends what an entry started. It stays in the map until that is done. */
	#end(entry: Entry) {
		entry.ending ??= (async () => {
			entry.abort.abort();
			if (entry.child) {
				entry.left = await killTree(entry.child);
				// what holds none of our pipes shows itself by answering
				if (!entry.up && !entry.left) entry.left = await answers(entry.app.url, AbortSignal.timeout(1000));
				untrack(entry.child);
			}
		})().finally(() => this.#forget(entry));
		return entry.ending;
	}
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

/** Whether anything takes connections at the address. */
function listens(url: string, timeout = 5000) {
	const { hostname, port, protocol } = new URL(url);
	return new Promise<boolean>((resolve) => {
		const host = hostname.replace(/^\[|\]$/g, '');
		const socket = connect({ host, port: Number(port) || (protocol === 'https:' ? 443 : 80) });
		const end = (found: boolean) => {
			socket.destroy();
			resolve(found);
		};
		socket.setTimeout(timeout, () => end(false));
		socket.once('connect', () => end(true)).once('error', () => end(false));
	});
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

/** When a process ran, by this machine's clock, and the end of everything that holds its output. */
type Life = { from: number; to: number | null; closed: Promise<void> };
const lives = new WeakMap<ChildProcess, Life>();

/** What runs now and has to end when this process does. */
const running = new Set<ChildProcess>();

/** The last resort, when this process exits without having waited: Playwright does that on Ctrl+C. */
const killNow = () => {
	for (const child of running) {
		if (!child.pid) continue;
		if (!windows) signalGroup(child.pid, 'SIGKILL');
		else spawnSync(...killer(child, child.pid), { stdio: 'ignore', windowsHide: true, timeout: 15_000 });
	}
};

function track(child: ChildProcess) {
	if (running.size === 0) process.on('exit', killNow);
	running.add(child);
}

function untrack(child: ChildProcess) {
	running.delete(child);
	if (running.size === 0) process.off('exit', killNow);
}

/** Runs a command through the shell, as a tree that `killTree` can end as a whole. */
function launch(command: string, cwd: string, env: NodeJS.ProcessEnv) {
	const from = Date.now();
	const child = spawn(command, {
		cwd,
		shell: true,
		stdio: ['ignore', 'pipe', 'pipe'],
		// a process group of its own, so that the whole tree can be ended at once
		detached: !windows,
		windowsHide: true,
		env,
	});
	let output = '';
	// both streams are read to the end of the process: an app blocks on a full pipe
	for (const stream of [child.stdout, child.stderr]) {
		stream?.setEncoding('utf8').on('data', (text: string) => {
			output = (output + text).slice(-4000);
		});
	}
	let failed: Error | null = null;
	const closed = new Promise<void>((resolve) => child.once('close', () => resolve()));
	const life: Life = { from, to: null, closed };
	/** The process itself is over, or never was; what it started may hold its output still. */
	const ended = new Promise<void>((resolve) => {
		child.on('error', (error) => {
			failed = error;
			resolve();
		});
		child.once('exit', () => {
			life.to = Date.now();
			resolve();
		});
	});
	lives.set(child, life);
	track(child);
	return { child, closed, ended, output: () => output, failed: () => failed };
}

export type Command = {
	command: string;
	cwd: string;
	/** Added to the environment, as `AppStart.env` is. */
	env?: Record<string, string>;
	/** More variables, in upper case, that are qa-gard's own and not the command's. */
	drop?: readonly string[];
	timeoutMs?: number;
	signal?: AbortSignal;
};

/**
 * Runs a command that has to end, such as `start.setup`, and returns the last lines it
 * wrote. It gets the environment of an app, and what it started and left behind is ended.
 * A stop rejects with the signal's reason, after everything has been ended.
 */
export async function runCommand({ command, cwd, env, drop, timeoutMs = 600_000, signal }: Command): Promise<string> {
	signal?.throwIfAborted();
	const run = launch(command, cwd, commandEnv(env, drop));
	const late = AbortSignal.timeout(timeoutMs);
	// which of them ended the wait is read from the process and the signals below
	await unlessAborted(run.ended, signal ? AbortSignal.any([signal, late]) : late).catch(() => {});
	const over = run.failed() !== null || gone(run.child);
	const ok = over && !run.failed() && run.child.exitCode === 0;
	// the last lines may still be on their way
	const closed = over && (await Promise.race([run.closed.then(() => true), sleep(1000, false, { ref: false })]));
	// after a good end Windows is asked only when something still holds the output: asking takes a while
	if (!ok || !closed || !windows) await killTree(run.child);
	untrack(run.child);
	signal?.throwIfAborted();
	if (!over) {
		throw new CodedError('setup_timeout', {
			command,
			seconds: Math.round(timeoutMs / 1000),
			output: lastLines(run.output(), env),
		});
	}
	if (!ok) {
		throw new CodedError('setup_failed', {
			command,
			code: run.child.exitCode ?? run.child.signalCode ?? '?',
			output: lastLines(run.failed() ? String(run.failed()) : run.output(), env),
		});
	}
	// what the command wrote is shown and kept: without the values of the app's variables here too
	return lastLines(run.output(), env);
}

/**
 * Puts the test data back before a job: runs the reset command to its end. What goes wrong is
 * said as the reset's failure, with the last lines the command wrote.
 */
export async function runReset(reset: Reset, options: { signal?: AbortSignal; drop?: readonly string[] } = {}) {
	try {
		await runCommand({
			command: reset.command,
			cwd: reset.cwd,
			timeoutMs: reset.timeoutMs,
			...(reset.env ? { env: reset.env } : {}),
			...(options.drop ? { drop: options.drop } : {}),
			...(options.signal ? { signal: options.signal } : {}),
		});
	} catch (error) {
		if (error instanceof CodedError && (error.code === 'setup_failed' || error.code === 'setup_timeout')) {
			throw new CodedError(error.code === 'setup_failed' ? 'reset_failed' : 'reset_timeout', error.params);
		}
		throw error;
	}
}

/** The Windows program that ends a process and what it started. */
function killer(child: ChildProcess, pid: number): [string, string[]] {
	const life = lives.get(child);
	if (!gone(child) || !life) return ['taskkill', ['/pid', String(pid), '/T', '/F']];
	// The shell has ended and left something behind (`start /b`), and taskkill finds nothing
	// by a process that is gone. Its children still name it as their parent. The number may
	// belong to another process since, so only those made while it was the shell's are taken.
	const script = `
$known = @{ ${pid} = @(${life.from}, ${life.to ?? Date.now()}) }
for ($i = 0; $i -lt 20; $i++) {
	$found = $false
	foreach ($p in Get-CimInstance Win32_Process) {
		$parent = $known[[int]$p.ParentProcessId]
		if (-not $parent -or $known.ContainsKey([int]$p.ProcessId)) { continue }
		$made = ([DateTimeOffset]$p.CreationDate).ToUnixTimeMilliseconds()
		if ($made -lt $parent[0] -or $made -gt $parent[1]) { continue }
		Stop-Process -Id $p.ProcessId -Force -ErrorAction SilentlyContinue
		$known[[int]$p.ProcessId] = @($made, [DateTimeOffset]::Now.ToUnixTimeMilliseconds())
		$found = $true
	}
	if (-not $found) { break }
}`;
	return ['powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script]];
}

/**
 * Ends a process and everything it started. True when something of it may still be running.
 * Outside Windows the process has to have been spawned `detached`.
 */
export async function killTree(child: ChildProcess): Promise<boolean> {
	const { pid } = child;
	if (!pid) return false;
	const exited = gone(child) ? Promise.resolve() : new Promise<void>((done) => child.once('exit', () => done()));
	// a process that was not started here has no record of its pipes: they are watched from now
	const shut = (pipe: typeof child.stdout) => !pipe || pipe.destroyed || pipe.readableEnded;
	const closedHere =
		gone(child) && shut(child.stdout) && shut(child.stderr)
			? Promise.resolve()
			: new Promise<void>((done) => child.once('close', () => done()));
	if (windows) {
		await new Promise<void>((done) => {
			execFile(...killer(child, pid), { windowsHide: true, timeout: 15_000 }, () => done());
		});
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
	// what still holds the pipes was started by the command, and was not found
	const ended = (lives.get(child)?.closed ?? closedHere).then(() => true);
	const left = !(await Promise.race([ended, sleep(1000, false, { ref: false })]));
	child.stdout?.destroy();
	child.stderr?.destroy();
	return left;
}

/**
 * A command may write what it was given, and an error text is read by people who may not read
 * those values back: they are hidden in it. Very short ones are left, or half of it would be.
 */
function masked(text: string, given: Record<string, string> = {}) {
	const secrets = Object.values(given)
		.flatMap((value) => [value, ...value.split(/\r?\n/)])
		.filter((secret) => secret.length >= 4)
		.sort((a, b) => b.length - a.length);
	let out = text;
	for (const secret of secrets) out = out.replaceAll(secret, '***');
	// only the end of the output was kept: it may begin in the middle of a value
	for (const secret of secrets) {
		for (let from = 1; from <= secret.length - 4; from++) {
			if (out.startsWith(secret.slice(from))) out = `***${out.slice(secret.length - from)}`;
		}
	}
	return out;
}

/** The end of what the command wrote, to say why it did not come up: enough for a Node stack trace. */
function lastLines(output: string, given?: Record<string, string>) {
	const lines = masked(stripVTControlCharacters(output), given)
		.split(/[\r\n]+/)
		.filter((line) => line.trim());
	return (
		lines
			.slice(-20)
			.map((line) => line.slice(0, 300))
			.join('\n') || '-'
	);
}
