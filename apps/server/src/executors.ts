import { setTimeout as sleep } from 'node:timers/promises';
import type { Check, Executor, ExecutorContext, Step } from '@qa-gard/core';
import { Injectable, inject } from 'hinojs';
import { Env } from './env.js';

/**
 * A stand-in until the Playwright executor exists. It opens no browser: every step only
 * waits, and every check is reported as NOT passed, so that a demo run can never be read
 * as a real pass. It is here to exercise jobs, events, pause, resume and stop.
 */
export class DemoExecutor implements Executor {
	readonly name = 'demo';
	#signal: AbortSignal | undefined;

	constructor(private delay: number) {}

	async open(context: ExecutorContext) {
		this.#signal = context.signal;
	}

	async act(step: Step) {
		await sleep(this.delay, undefined, { signal: this.#signal });
		return { ok: true, note: `Demo: waited instead of doing "${step.do}"` };
	}

	async check(_check: Check) {
		return { passed: false, evidence: 'Demo executor: no browser was opened, so nothing was checked.' };
	}

	async close() {}
}

/** Makes the executor of a run. A test replaces this provider with its own. */
@Injectable()
export class Executors {
	private env = inject(Env);

	create(): Executor {
		return new DemoExecutor(this.env.QA_GARD_DEMO_DELAY);
	}
}
