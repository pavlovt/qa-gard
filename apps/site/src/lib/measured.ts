import type { MeasureSummary } from '@qa-gard/core/measure';
import { Models } from '@qa-gard/core/project';

// what `pnpm measure examples/sample --out docs/measurements` wrote, read at build time
const files = import.meta.glob('../../../../docs/measurements/*.json', { import: 'default', eager: true }) as Record<
	string,
	{ models: { steps: string; checks: string }; summary: MeasureSummary; runs: { bug: string | null }[] }
>;

export type Measured = {
	steps: string;
	checks: string;
	bugs: number;
	summary: MeasureSummary;
};

/** One entry per pair of models that was measured, the cheapest first. */
export const measured: Measured[] = Object.values(files)
	.map(({ models, summary, runs }) => ({
		...models,
		bugs: new Set(runs.map((run) => run.bug).filter((bug) => bug !== null)).size,
		summary,
	}))
	.sort((a, b) => (a.summary.costPerRun ?? 0) - (b.summary.costPerRun ?? 0));

const defaults = Models.parse({});

/** The measurement to show first: the one of the default models, which is what a new project gets. */
export const best: Measured | undefined =
	measured.find(({ steps, checks }) => steps === defaults.steps && checks === defaults.checks) ?? measured[0];
