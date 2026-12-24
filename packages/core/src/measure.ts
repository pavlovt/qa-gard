import { parse } from 'yaml';
import { z } from 'zod';
import type { JobStatus } from './job.js';

const Id = z.string().regex(/^[a-z0-9][a-z0-9-]*$/, 'lower-case letters, digits and hyphens');

/** One bug that can be put into the tested app on purpose. */
export const SeededBug = z.object({
	id: Id,
	/** What is wrong, in one sentence, for the report. */
	what: z.string().min(1),
	/** The environment that starts the app with this bug in it. */
	env: z.record(z.string(), z.string()),
	/** The flows that should fail with this bug in. Every other flow should still pass. */
	caughtBy: z.array(Id).min(1),
});
export type SeededBug = z.infer<typeof SeededBug>;

/**
 * `.qa-gard/measure.yml`: how to find out whether the flows of a project are worth
 * anything. The app is started once per run, clean, with one bug in it or none.
 */
export const Measure = z
	.object({
		/** Starts the app, in the repository's folder. It is stopped after each run. */
		start: z.string().min(1),
		bugs: z.array(SeededBug).min(1),
	})
	.refine((measure) => new Set(measure.bugs.map((bug) => bug.id)).size === measure.bugs.length, 'bug ids repeat');
export type Measure = z.infer<typeof Measure>;

export const parseMeasure = (text: string): Measure => Measure.parse(parse(text));

/** One run of one flow, with one bug in the app or none (`bug: null`). */
export type MeasuredRun = {
	flow: string;
	bug: string | null;
	status: JobStatus;
	seconds: number;
	inputTokens: number;
	outputTokens: number;
	/** In US dollars; null when a model's price is not known. */
	cost: number | null;
};

export type Outcome = 'caught' | 'false-pass' | 'clean-pass' | 'false-fail' | 'no-verdict';

/**
 * What a run says about the flows:
 * - `caught`: the bug was in, this flow should fail, and it failed.
 * - `false-pass`: the bug was in, this flow should fail, and it passed. The worst outcome.
 * - `clean-pass`: nothing this flow covers was broken, and it passed.
 * - `false-fail`: nothing this flow covers was broken, and it failed.
 * - `no-verdict`: the run ended as an error or was stopped.
 */
export function outcome(run: MeasuredRun, measure: Measure): Outcome {
	if (run.status !== 'passed' && run.status !== 'failed') return 'no-verdict';
	const shouldFail = measure.bugs.find((bug) => bug.id === run.bug)?.caughtBy.includes(run.flow) ?? false;
	if (shouldFail) return run.status === 'failed' ? 'caught' : 'false-pass';
	return run.status === 'passed' ? 'clean-pass' : 'false-fail';
}

export type MeasureSummary = {
	runs: number;
	counts: Record<Outcome, number>;
	/** Of the runs that should have failed, the share that passed. Null when there were none. */
	falsePassRate: number | null;
	/** Of the runs that should have passed, the share that failed. Null when there were none. */
	falseFailRate: number | null;
	/** Bugs that no flow caught in any of its runs. */
	missedBugs: string[];
	secondsPerRun: number;
	inputTokens: number;
	outputTokens: number;
	cost: number | null;
	costPerRun: number | null;
};

export function summarize(runs: MeasuredRun[], measure: Measure): MeasureSummary {
	const counts: Record<Outcome, number> = {
		caught: 0,
		'false-pass': 0,
		'clean-pass': 0,
		'false-fail': 0,
		'no-verdict': 0,
	};
	const caught = new Set<string>();
	for (const run of runs) {
		const result = outcome(run, measure);
		counts[result]++;
		if (result === 'caught' && run.bug) caught.add(run.bug);
	}
	const share = (part: number, whole: number) => (whole === 0 ? null : part / whole);
	const sum = (pick: (run: MeasuredRun) => number) => runs.reduce((total, run) => total + pick(run), 0);
	const tried = new Set(runs.map((run) => run.bug));
	const cost = runs.some((run) => run.cost === null) ? null : sum((run) => run.cost ?? 0);
	return {
		runs: runs.length,
		counts,
		falsePassRate: share(counts['false-pass'], counts['false-pass'] + counts.caught),
		falseFailRate: share(counts['false-fail'], counts['false-fail'] + counts['clean-pass']),
		missedBugs: measure.bugs.map((bug) => bug.id).filter((id) => tried.has(id) && !caught.has(id)),
		secondsPerRun: runs.length ? sum((run) => run.seconds) / runs.length : 0,
		inputTokens: sum((run) => run.inputTokens),
		outputTokens: sum((run) => run.outputTokens),
		cost,
		costPerRun: cost === null || runs.length === 0 ? null : cost / runs.length,
	};
}
