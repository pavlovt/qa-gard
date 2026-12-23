import type { Check, Step } from './flow.js';
import type { Text } from './message.js';

export type StepResult = {
	/** False when the action could not be done, so the run cannot go on. */
	ok: boolean;
	/** What was done, or why it could not be. */
	note?: Text;
	/** A file name in the job's artifact folder. */
	screenshot?: string;
};

export type CheckResult = {
	passed: boolean;
	/** What was seen that decides it. Required, so that a verdict always has a reason. */
	evidence: Text;
	screenshot?: string;
};

export type ExecutorContext = {
	baseUrl: string;
	role?: string;
	/** Aborts when the run is stopped. Pass it to whatever the executor waits for. */
	signal: AbortSignal;
};

/**
 * What drives the tested app. The runner knows only this interface, so the browser and the
 * model behind it can be replaced: Playwright with Claude's browser tool is the planned one.
 */
export interface Executor {
	/** Shown with every job this executor ran. */
	readonly name: string;
	open(context: ExecutorContext): Promise<void>;
	act(step: Step): Promise<StepResult>;
	check(check: Check): Promise<CheckResult>;
	/** Always called, also after an error or a stop. */
	close(): Promise<void>;
}
