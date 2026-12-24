import type { Device } from './device.js';
import type { Flow } from './flow.js';
import type { Text } from './message.js';
import type { Usage } from './prices.js';
/**
 * A job is anything the dashboard starts and follows: a scan of a repository, an
 * exploration of the running app, a proposal of flows, or a run of a flow. `prepare` brings
 * the checkout of a flow group up to date.
 */
export type JobKind = 'scan' | 'explore' | 'propose' | 'breaks' | 'hunt' | 'run' | 'prepare';

/**
 * - `passed`, `failed`: the run ended and its checks decided.
 * - `stopped`: someone stopped it.
 * - `error`: it could not finish (the executor threw, or the server restarted).
 */
export type JobStatus = 'queued' | 'running' | 'paused' | 'passed' | 'failed' | 'stopped' | 'error';

export const finalStatuses: readonly JobStatus[] = ['passed', 'failed', 'stopped', 'error'];
export const isFinal = (status: JobStatus) => finalStatuses.includes(status);

/** What happens during a job, in order. The dashboard draws a run from these alone. */
export type JobEventData =
	| { type: 'status'; status: JobStatus; reason?: Text }
	| { type: 'step'; stepId: string; state: 'started' | 'done' | 'failed' | 'refused'; note?: Text; screenshot?: string }
	/** `kind` is absent for a check of the flow, `never` for one of its never rules, `oracle` for a generic one. */
	| { type: 'check'; checkId: string; kind?: 'never' | 'oracle'; passed: boolean; evidence: Text; screenshot?: string }
	| { type: 'log'; message: Text }
	/** One thing the model did in the browser, such as `left_click {"ref":"ref_3"}`: why a step gave up can be read from these. */
	| { type: 'action'; action: string }
	/** What one call to a model used, to add up what a run cost. */
	| ({ type: 'usage' } & Usage);

/**
 * How a set of runs ended. `done`: nothing was left to run. `stopped`: someone stopped it, or
 * one of its runs. `limit`: it reached its spending limit. `error`: it could not go on.
 * `interrupted`: the server ended during it.
 */
export type SuiteEnd = 'done' | 'stopped' | 'limit' | 'error' | 'interrupted';

/**
 * A set of runs: the flows of a project, the break attempts on one flow, or one flow several
 * times over (`repeat`), one after the other. Each run in it is a job of its own; this says which.
 */
export type SuiteRun = {
	id: string;
	projectId: string;
	kind: 'flows' | 'breaks' | 'repeat';
	/** The schedule of the project started it, not a person. */
	scheduled?: boolean;
	/** The flow whose break attempts a `breaks` set runs, or that a `repeat` set runs again and again. */
	flow?: string;
	createdAt: string;
	/** The job that brings a group's checkout up to date before the first run. Only a group's set has it. */
	prepare?: string;
	/**
	 * The flows it runs, in order; in a `breaks` set, the ids of the attempts; in a `repeat`
	 * set, the number of each run. One on a phone ends in `@phone`. Empty while a
	 * group that was never prepared is being prepared: its flows are not there yet.
	 */
	flows: string[];
	/** The job of each flow that was started, by the flow's id. */
	jobs: Record<string, string>;
	/** Why a flow could not be started, by the flow's id: a test account that is missing. */
	skipped: Record<string, string>;
	/**
	 * Nothing more will be started and nothing is running. A flow that is then in neither
	 * `jobs` nor `skipped` was not reached: `ended` says why.
	 */
	finished: boolean;
	/** The run that is going pauses after its current step, and no next one starts. */
	paused: boolean;
	/** The spending limit it started with, in US dollars; null when there is none. */
	limit: number | null;
	/** What its calls to a model cost, in US dollars; null when a model has no known price. */
	spent: number | null;
	/** Null until it has finished. */
	ended: SuiteEnd | null;
	/** What more there is to say about how it ended. */
	reason?: Text;
};

/** What a project's calls to a model cost, in US dollars; null when a model has no known price. */
export type Spend = {
	total: number | null;
	today: number | null;
	/** Each day with a call, the latest first. */
	days: { day: string; cost: number | null }[];
};

/** One finished run of a flow of the suite. `current`: the flow was then as it is now. */
export type PastRun = { job: string; status: JobStatus; device: Device; at: string; current: boolean };

/**
 * How the runs of a flow went lately, the newest first. `unstable`: the flow as it is now
 * passed and failed by turns on one screen, so its verdict cannot be trusted as it stands:
 * runs of one repeat set disagreed, or the verdict changed back and forth.
 */
export type FlowHistory = { runs: PastRun[]; unstable: boolean };

/** How many past runs of a flow its history has. */
export const historyLength = 10;

/** Whether verdicts, the newest first, of one flow on one screen show a flow that cannot make up its mind. */
export function flipFlops(verdicts: readonly boolean[]): boolean {
	let changes = 0;
	for (let i = 1; i < verdicts.length; i++) if (verdicts[i] !== verdicts[i - 1]) changes++;
	// one change is a bug that came or went; back and forth is the flow
	return changes >= 2;
}

export type JobEvent = JobEventData & {
	/** 1, 2, 3… within the job, so a client can ask for what it has not seen. */
	seq: number;
	/** ISO time. */
	at: string;
};

export type Job = {
	id: string;
	kind: JobKind;
	projectId: string;
	/** The flow of a `run`. */
	flowId: string | null;
	/** The flow of a `run` as it was when the run started: the file may have changed since. */
	flow: Flow | null;
	/** A run that tries a draft. Its steps can be reworded when they fail, and it is not part of the suite's history. */
	draft: boolean;
	/** The break attempt this run is, by the id of the variant. */
	variantId: string | null;
	/** The screen a job that uses a browser ran on. */
	device: Device;
	status: JobStatus;
	/** The executor that did the work, so that a result is never mistaken for another kind's. */
	executor: string;
	createdAt: string;
	finishedAt: string | null;
};
