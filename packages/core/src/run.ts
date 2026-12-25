import type { Executor, StepResult } from './executor.js';
import { CodedError, type Message, message } from './message.js';
import type { Login } from './accounts.js';
import type { Fault } from './breaks.js';
import type { Device } from './device.js';
import type { KeptSession } from './session.js';
import type { Flow, Step } from './flow.js';
import type { JobEventData, JobStatus } from './job.js';

/** Thrown inside a run when it is stopped. */
class Stopped extends Error {}

/**
 * Pause, resume and stop for one run. A pause takes effect between steps: the step that is
 * running finishes first. A stop also aborts `signal`, for the executor to give up at once.
 */
export class RunControl {
	#abort = new AbortController();
	#paused = false;
	#waiting: (() => void)[] = [];
	#reason: Message | undefined;

	get signal() {
		return this.#abort.signal;
	}
	get paused() {
		return this.#paused;
	}
	get stopped() {
		return this.#abort.signal.aborted;
	}
	/** Why it was stopped, when qa-gard itself did it: the spending limit of a set of runs. */
	get reason() {
		return this.#reason;
	}

	pause() {
		if (!this.stopped) this.#paused = true;
	}

	resume() {
		this.#paused = false;
		this.#release();
	}

	/** The first stop is the one that counts, and so is its reason. */
	stop(reason?: Message) {
		if (!this.stopped) this.#reason = reason;
		this.#abort.abort();
		this.#paused = false;
		this.#release();
	}

	/** Resolves when the run may go on; `onPause` is told if it has to wait. */
	async gate(onPause?: () => void) {
		if (this.#paused) {
			onPause?.();
			await new Promise<void>((resolve) => this.#waiting.push(resolve));
		}
	}

	#release() {
		for (const resolve of this.#waiting.splice(0)) resolve();
	}
}

export type RunOptions = {
	flow: Flow;
	executor: Executor;
	baseUrl: string;
	control: RunControl;
	emit: (event: JobEventData) => void;
	/**
	 * Asked when a step could not be done: the step to try in its place (the same one, or a
	 * reworded one), or null to end the run as failed. Without it a failed step ends the run.
	 */
	retry?: (step: Step, result: StepResult) => Promise<Step | null>;
	/** What is wrong with the environment in this run, for the executor to apply. */
	faults?: Fault[];
	/** How to log in before the first step. */
	login?: Login | null;
	/** The screen to run on; a desktop when left out. */
	device?: Device;
	/** A login kept from an earlier run of the same set, to start with in place of logging in anew. */
	session?: KeptSession | undefined;
};

/**
 * Runs a flow: every step in order, then every check. Returns how it ended, which is also
 * the last `status` event.
 *
 * - A step that cannot be done ends the run as `failed`, and no check is evaluated; what
 *   the generic oracles saw go wrong until then is still said.
 * - Otherwise all checks are evaluated, then the flow's `never` rules and the generic
 *   oracles, and the run passes only if every one does.
 * - A step marked `mayRefuse` that the app refuses ends the steps without failing the run.
 */
export async function runFlow({
	flow,
	executor,
	baseUrl,
	control,
	emit,
	retry,
	faults,
	login,
	device,
	session,
}: RunOptions): Promise<JobStatus> {
	const end = (status: JobStatus, reason?: Message) => {
		emit({ type: 'status', status, ...(reason ? { reason } : {}) });
		return status;
	};
	/** Waits out a pause, and throws when the run is stopped before or during it. */
	const pausable = async () => {
		if (control.stopped) throw new Stopped();
		let waited = false;
		await control.gate(() => {
			waited = true;
			emit({ type: 'status', status: 'paused' });
		});
		if (control.stopped) throw new Stopped();
		if (waited) emit({ type: 'status', status: 'running' });
	};

	/** The executor's answer, or `Stopped` as soon as the run is stopped: a stop never waits for the executor. */
	const unlessStopped = <T>(work: Promise<T>) =>
		new Promise<T>((resolve, reject) => {
			const stop = () => reject(new Stopped());
			if (control.stopped) {
				// the work may have stopped the run itself; how it ends is of no interest any more
				work.catch(() => {});
				return stop();
			}
			control.signal.addEventListener('abort', stop, { once: true });
			work.then(resolve, reject).finally(() => control.signal.removeEventListener('abort', stop));
		});

	try {
		emit({ type: 'status', status: 'running' });
		await pausable();
		await unlessStopped(
			executor.open({
				baseUrl,
				signal: control.signal,
				...(flow.role ? { role: flow.role } : {}),
				...(faults?.length ? { faults } : {}),
				...(login ? { login } : {}),
				...(device && device !== 'desktop' ? { device } : {}),
				...(login && session ? { session } : {}),
			}),
		);
		if (login) emit({ type: 'log', message: message('login_done', { role: login.role, username: login.username }) });

		steps: for (const planned of flow.steps) {
			let step = planned;
			for (;;) {
				await pausable();
				emit({ type: 'step', stepId: step.id, state: 'started' });
				const result = await unlessStopped(executor.act(step));
				const { ok, refused, ...rest } = result;
				// in a break attempt the app refusing a step is an outcome, not a failure: the checks decide
				const allowed = !ok && refused === true && step.mayRefuse === true;
				emit({ type: 'step', stepId: step.id, state: ok ? 'done' : allowed ? 'refused' : 'failed', ...rest });
				if (ok) break;
				if (allowed) break steps;
				const again = retry ? await unlessStopped(retry(step, result)) : null;
				if (!again) {
					// What went wrong behind the page is often why the step could not be done:
					// a server error or a crash is said, though no check is judged.
					const seen = executor.oracles ? await unlessStopped(executor.oracles()).catch(() => []) : [];
					// as a line of the log, not as a check: a run that failed on a step has no verdict
					for (const result of seen) if (!result.passed) emit({ type: 'log', message: result.evidence });
					return end('failed', message('step_not_done', { step: step.id }));
				}
				step = again;
			}
		}

		let passed = true;
		for (const check of flow.checks) {
			await pausable();
			const result = await unlessStopped(executor.check(check));
			emit({ type: 'check', checkId: check.id, ...result });
			passed &&= result.passed;
		}
		for (const rule of flow.never) {
			await pausable();
			const result = await unlessStopped(executor.check({ ...rule, never: true }));
			emit({ type: 'check', checkId: rule.id, kind: 'never', ...result });
			passed &&= result.passed;
		}
		for (const oracle of executor.oracles ? await unlessStopped(executor.oracles()) : []) {
			const { id, ...result } = oracle;
			emit({ type: 'check', checkId: id, kind: 'oracle', ...result });
			passed &&= result.passed;
		}
		return end(passed ? 'passed' : 'failed');
	} catch (error) {
		if (error instanceof Stopped || control.stopped) return end('stopped', control.reason);
		if (error instanceof CodedError) return end('error', error.asMessage);
		return end('error', message('unexpected', { detail: error instanceof Error ? error.message : String(error) }));
	} finally {
		await executor.close().catch(() => {});
	}
}
