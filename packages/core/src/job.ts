import type { Text } from './message.js';
/**
 * A job is anything the dashboard starts and follows: a scan of a repository, an
 * exploration of the running app, or a run of a flow. Only `run` exists so far.
 */
export type JobKind = 'scan' | 'explore' | 'run';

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
	| { type: 'step'; stepId: string; state: 'started' | 'done' | 'failed'; note?: Text; screenshot?: string }
	| { type: 'check'; checkId: string; passed: boolean; evidence: Text; screenshot?: string }
	| { type: 'log'; message: string }
	/** What one call to a model used, to add up what a run cost. */
	| { type: 'usage'; model: string; inputTokens: number; outputTokens: number };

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
	status: JobStatus;
	/** The executor that did the work, so that a result is never mistaken for another kind's. */
	executor: string;
	createdAt: string;
	finishedAt: string | null;
};
