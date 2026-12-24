import type { Login } from './accounts.js';
import type { Fault, OracleId } from './breaks.js';
import type { Device } from './device.js';
import type { Check, Step } from './flow.js';
import type { Text } from './message.js';
import type { KeptSession } from './session.js';

export type StepResult = {
	/** False when the action could not be done, so the run cannot go on. */
	ok: boolean;
	/**
	 * With `ok` false: the step was tried and the app refused it (a validation message, a
	 * disabled button, a login page), as opposed to the step not being possible at all.
	 */
	refused?: boolean;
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

/** What a check asks: that something holds, or, with `never`, that something is not the case. */
export type CheckSpec = Check & { never?: boolean };

/** What a generic oracle saw: one of the checks every run gets without anyone writing it. */
export type OracleResult = { id: OracleId; passed: boolean; evidence: Text };

export type ExecutorContext = {
	baseUrl: string;
	role?: string;
	/** Aborts when the run is stopped. Pass it to whatever the executor waits for. */
	signal: AbortSignal;
	/** What is wrong with the environment in this run: a slow network, failing requests. */
	faults?: Fault[];
	/** How to log in before the first step, when the run's role has a test account. */
	login?: Login;
	/** The screen to run on; a desktop when left out. */
	device?: Device;
	/**
	 * With `login`: the session of an earlier login of this account to start with, and where to
	 * leave this run's. The executor still makes sure that it is logged in.
	 */
	session?: KeptSession;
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
	check(check: CheckSpec): Promise<CheckResult>;
	/** What the generic oracles saw during the run. An executor that cannot tell leaves it out. */
	oracles?(): Promise<OracleResult[]>;
	/** Always called, also after an error or a stop. */
	close(): Promise<void>;
}
