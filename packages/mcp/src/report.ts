import { readFileSync } from 'node:fs';
import {
	type AttemptOutcome,
	type Device,
	isFinal,
	type Job,
	type JobEvent,
	type SuiteRun,
	type Text,
	totalCost,
	type Usage,
} from '@qa-gard/core';

// qa-gard's own sentences are the dashboard's English messages: one place for the wording
const messages: Record<string, unknown> = JSON.parse(
	readFileSync(new URL('../../../apps/dashboard/messages/en.json', import.meta.url), 'utf8'),
);

/** Words for a model to read: the tested app's and the testing model's as they are, qa-gard's own in English. */
export function plain(text: Text | undefined): string {
	if (text === undefined) return '';
	if (typeof text === 'string') return text;
	const template = messages[`msg_${text.code}`];
	if (typeof template !== 'string') return `${text.code}${text.params ? ` ${JSON.stringify(text.params)}` : ''}`;
	return template.replace(/\{(\w+)\}/g, (_match, name: string) => String(text.params?.[name] ?? ''));
}

/** How many of a job's last log lines a report carries: a scan writes one for every file it reads. */
const logLines = 30;

export type StepReport = {
	id: string;
	do?: string;
	state: 'started' | 'done' | 'failed' | 'refused';
	note?: string;
	/** A file of the job, for the `get_screenshot` tool. */
	screenshot?: string;
};
export type CheckReport = {
	id: string;
	/** `check`: of the flow. `never`: one of its never rules. `oracle`: a generic one, such as no server error. */
	kind: 'check' | 'never' | 'oracle';
	expect?: string;
	passed: boolean;
	evidence: string;
	screenshot?: string;
};

/** What a job came to, or where it stands, for whoever will act on it. */
export type JobReport = {
	job: string;
	kind: Job['kind'];
	flow?: string;
	/** The break attempt this run is. */
	variant?: string;
	/** The screen the run used, when not a desktop. */
	device?: Device;
	/** A try of a draft: it is not part of the suite's history. */
	draft?: true;
	status: Job['status'];
	/** False while the job is still going: ask again with `wait_for_job`. */
	finished: boolean;
	/** For a break attempt: `held` (the app held up), `broke` (it did not), `stuck` (the attempt could not be carried out). */
	outcome?: AttemptOutcome;
	/** Why the job ended without a verdict, or what it waits for. */
	reason?: string;
	/** The step a try of a draft waits on: reword it with `reword_step`, or end the try with `stop_job`. */
	waitingOnStep?: string;
	steps?: StepReport[];
	checks?: CheckReport[];
	log?: string[];
	/** In dollars at list prices; null when a model's price is not known. */
	cost: number | null;
	seconds: number | null;
	next?: string;
};

/** A job and its events as one report. The verdict is the job's status; the checks say why. */
export function jobReport(job: Job, events: JobEvent[]): JobReport {
	const steps = new Map<string, StepReport>();
	const checks: CheckReport[] = [];
	const log: string[] = [];
	const usages: Usage[] = [];
	let reason: string | undefined;
	let waiting: string | undefined;

	for (const event of events) {
		if (event.type === 'step') {
			const words = job.flow?.steps.find((step) => step.id === event.stepId)?.do;
			const note = plain(event.note);
			// a step that is tried again takes the place of its earlier try
			steps.set(event.stepId, {
				id: event.stepId,
				...(words ? { do: words } : {}),
				state: event.state,
				...(note ? { note } : {}),
				...(event.screenshot ? { screenshot: event.screenshot } : {}),
			});
		} else if (event.type === 'check') {
			const kind = event.kind ?? 'check';
			const expect =
				kind === 'oracle'
					? undefined
					: (kind === 'never' ? job.flow?.never : job.flow?.checks)?.find((check) => check.id === event.checkId)
							?.expect;
			checks.push({
				id: event.checkId,
				kind,
				...(expect ? { expect } : {}),
				passed: event.passed,
				evidence: plain(event.evidence),
				...(event.screenshot ? { screenshot: event.screenshot } : {}),
			});
		} else if (event.type === 'log') {
			log.push(plain(event.message));
		} else if (event.type === 'usage') {
			const { type: _type, seq: _seq, at: _at, ...usage } = event;
			usages.push(usage);
		} else if (event.type === 'status') {
			// the browser actions are for reading on the job's page: they would crowd out the report
			reason = event.reason ? plain(event.reason) : undefined;
			waiting =
				event.status === 'paused' && typeof event.reason === 'object' && event.reason.code === 'step_waiting'
					? String(event.reason.params?.step ?? '')
					: undefined;
		}
	}

	const finished = isFinal(job.status);
	const failed = checks.filter((check) => !check.passed);
	const outcome: AttemptOutcome | undefined = !job.variantId
		? undefined
		: job.status === 'passed'
			? 'held'
			: job.status !== 'failed'
				? undefined
				: failed.length
					? 'broke'
					: 'stuck';
	const end = job.finishedAt ?? events.at(-1)?.at;
	const next = waiting
		? `The step '${waiting}' could not be done and the try waits. Give it new words with reword_step, or end the try with stop_job.`
		: finished
			? undefined
			: `Still ${job.status}. Call wait_for_job with job '${job.id}' for the result.`;

	return {
		job: job.id,
		kind: job.kind,
		...(job.flowId ? { flow: job.flowId } : {}),
		...(job.variantId ? { variant: job.variantId } : {}),
		...(job.device && job.device !== 'desktop' ? { device: job.device } : {}),
		...(job.draft ? { draft: true as const } : {}),
		status: job.status,
		finished,
		...(outcome ? { outcome } : {}),
		...(reason ? { reason } : {}),
		...(waiting ? { waitingOnStep: waiting } : {}),
		...(steps.size ? { steps: [...steps.values()] } : {}),
		...(checks.length ? { checks } : {}),
		...(log.length ? { log: log.slice(-logLines) } : {}),
		cost: totalCost(usages),
		seconds: end ? Math.round((Date.parse(end) - Date.parse(job.createdAt)) / 100) / 10 : null,
		...(next ? { next } : {}),
	};
}

/** One flow of a run of the suite: enough to see what to fix; `get_job` has the rest. */
export type SuiteLine = {
	flow: string;
	job?: string;
	/** `skipped`: it could not be started. `not run`: the suite ended before it. `waiting`: its turn has not come. */
	status: Job['status'] | 'skipped' | 'not run' | 'waiting';
	/** For a break attempt: whether the app held up, broke, or the attempt could not be carried out. */
	outcome?: AttemptOutcome;
	/** The checks that did not pass. */
	failed?: CheckReport[];
	/** The step a failed run could not do. */
	stoppedAt?: { step: string; note?: string; screenshot?: string };
	/** Why there is no verdict, or why the flow was skipped. */
	reason?: string;
};

export type SuiteReport = {
	suite: string;
	/** False while flows are still running or waiting: ask again with `wait_for_suite`. */
	finished: boolean;
	/** No next flow starts until `resume_suite`. */
	paused?: true;
	/** The job that is bringing a flow group's checkout up to date, before the first run. */
	preparing?: string;
	/** How it ended: `done`, `stopped`, `limit` (the spending limit), `error` or `interrupted` (the server ended). */
	ended?: SuiteRun['ended'];
	/** What more there is to say about that. */
	reason?: string;
	/** Every flow ran and passed. */
	allPassed: boolean;
	counts: { passed: number; failed: number; noVerdict: number; unfinished: number };
	runs: SuiteLine[];
	/** In dollars at list prices; null when a model's price is not known. */
	cost: number | null;
	/** What the set itself counted, against its spending limit; null when a model's price is not known. */
	spent: number | null;
	/** The spending limit of the set, in dollars; null when it has none. */
	limit: number | null;
	next?: string;
};

/** A run of the suite as one report. `reports` has the job of each flow that was started. */
export function suiteReport(suite: SuiteRun, reports: Map<string, JobReport>, preparing?: string): SuiteReport {
	const runs = suite.flows.map((flow): SuiteLine => {
		const report = reports.get(flow);
		if (!report) {
			const skipped = suite.skipped[flow];
			return skipped
				? { flow, status: 'skipped', reason: skipped }
				: { flow, status: suite.finished ? 'not run' : 'waiting' };
		}
		const failed = report.checks?.filter((check) => !check.passed) ?? [];
		const stuck = report.status === 'failed' ? report.steps?.findLast((step) => step.state === 'failed') : undefined;
		return {
			flow,
			job: report.job,
			status: report.status,
			...(report.outcome ? { outcome: report.outcome } : {}),
			...(failed.length ? { failed } : {}),
			...(stuck
				? {
						stoppedAt: {
							step: stuck.id,
							...(stuck.note ? { note: stuck.note } : {}),
							...(stuck.screenshot ? { screenshot: stuck.screenshot } : {}),
						},
					}
				: {}),
			...(report.reason ? { reason: report.reason } : {}),
		};
	});
	const count = (test: (line: SuiteLine) => boolean) => runs.filter(test).length;
	const counts = {
		passed: count((line) => line.status === 'passed'),
		// an attempt that could not be carried out says nothing about the app
		failed: count((line) => line.status === 'failed' && line.outcome !== 'stuck'),
		noVerdict: count(
			(line) => line.outcome === 'stuck' || ['stopped', 'error', 'skipped', 'not run'].includes(line.status),
		),
		unfinished: count((line) => ['queued', 'running', 'paused', 'waiting'].includes(line.status)),
	};
	const costs = [...reports.values()].map((report) => report.cost);
	return {
		suite: suite.id,
		finished: suite.finished,
		...(suite.paused ? { paused: true as const } : {}),
		...(preparing ? { preparing } : {}),
		...(suite.ended ? { ended: suite.ended } : {}),
		...(suite.reason ? { reason: plain(suite.reason) } : {}),
		allPassed: suite.finished && runs.length > 0 && counts.passed === runs.length,
		counts,
		runs,
		cost: costs.includes(null) ? null : costs.reduce<number>((sum, cost) => sum + (cost ?? 0), 0),
		spent: suite.spent,
		limit: suite.limit,
		...(suite.finished
			? {}
			: {
					next: suite.paused
						? `The set is paused. Call resume_suite with suite '${suite.id}' to go on, or stop_suite to end it.`
						: `Still running. Call wait_for_suite with suite '${suite.id}' for the rest.`,
				}),
	};
}
