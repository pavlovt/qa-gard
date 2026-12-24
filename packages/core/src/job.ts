import type { Flow } from './flow.js';
import type { Text } from './message.js';
import type { Usage } from './prices.js';
/**
 * A job is anything the dashboard starts and follows: a scan of a repository, an
 * exploration of the running app, a proposal of flows, or a run of a flow.
 */
export type JobKind = 'scan' | 'explore' | 'propose' | 'breaks' | 'hunt' | 'run';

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
	/** What one call to a model used, to add up what a run cost. */
	| ({ type: 'usage' } & Usage);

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
	status: JobStatus;
	/** The executor that did the work, so that a result is never mistaken for another kind's. */
	executor: string;
	createdAt: string;
	finishedAt: string | null;
};
