import { parse, stringify } from 'yaml';
import { z } from 'zod';
import { Check, type Flow, Step, TEXT } from './flow.js';
import type { ProjectConfig } from './project.js';

const Id = z
	.string()
	.max(100)
	.regex(/^[a-z0-9][a-z0-9-]*$/, 'use lower-case letters, digits and hyphens');

/**
 * The ways a flow is attacked. Not every break can be listed, but the strategies can, and
 * each is tried on each step: that makes coverage a finite table instead of a hope.
 */
export const strategies = [
	{ id: 'input-empty', group: 'input' },
	{ id: 'input-boundary', group: 'input' },
	{ id: 'input-too-long', group: 'input' },
	{ id: 'input-wrong-type', group: 'input' },
	{ id: 'input-script', group: 'input' },
	{ id: 'sequence-skip', group: 'sequence' },
	{ id: 'sequence-double-submit', group: 'sequence' },
	{ id: 'sequence-back', group: 'sequence' },
	{ id: 'sequence-refresh', group: 'sequence' },
	{ id: 'sequence-deep-link', group: 'sequence' },
	{ id: 'state-missing-need', group: 'state' },
	{ id: 'state-stale', group: 'state' },
	{ id: 'state-other-tab', group: 'state' },
	{ id: 'state-expired-session', group: 'state' },
	{ id: 'role-visitor', group: 'role' },
	{ id: 'role-wrong', group: 'role' },
	{ id: 'environment-slow', group: 'environment' },
	{ id: 'environment-failed-request', group: 'environment' },
	{ id: 'environment-offline', group: 'environment' },
] as const;
export type StrategyId = (typeof strategies)[number]['id'];
export type StrategyGroup = (typeof strategies)[number]['group'];
const StrategyIdSchema = z.enum(strategies.map((strategy) => strategy.id) as [StrategyId, ...StrategyId[]]);

/** What each strategy means, for the model that writes variants. The dashboard has its own words, in the message files. */
export const strategyBriefs: Record<StrategyId, string> = {
	'input-empty': 'Leave a field of this step empty, or only spaces.',
	'input-boundary':
		'Use a value at the edge of what is allowed: zero, a negative number, the maximum, one past the maximum, a date in the past.',
	'input-too-long': 'Use a value far longer than anyone would type.',
	'input-wrong-type': 'Use the wrong kind of value: letters for a number, a malformed e-mail address or date.',
	'input-script':
		'Use text that looks like markup or a query, such as <b>bold</b> or a quote character, and expect it to be shown as text.',
	'sequence-skip': 'Leave this step out and go on with the next one.',
	'sequence-double-submit': 'Do this step twice in a row, as an impatient user double-clicks.',
	'sequence-back': 'After this step go back in the browser, then go forward or repeat the step.',
	'sequence-refresh': 'Reload the page right after this step, or in the middle of it.',
	'sequence-deep-link': 'Open the address of a later step directly, without doing this step.',
	'state-missing-need': 'Do the step when something it needs does not exist: an empty cart, a deleted record.',
	'state-stale': 'Do the step on a page that was loaded before the data changed.',
	'state-other-tab':
		'Open a second tab, change the same thing there first, then go back to the first tab and do the step on the page as it was loaded.',
	'state-expired-session':
		'Do the step after the session has ended while the page was open (use a fault of kind "signed-out", from this step).',
	'role-visitor': 'Do the step as a visitor who is not logged in.',
	'role-wrong': 'Do the step as a user whose role should not be allowed to.',
	'environment-slow': 'Do the step on a slow network (use a fault of kind "slow").',
	'environment-failed-request': 'Do the step while a request it makes fails (use a fault of kind "fail").',
	'environment-offline': 'Do the step with the network gone (use a fault of kind "offline").',
};

/**
 * Something wrong with the environment, applied by the executor from the step named in
 * `from` on, or from the start.
 */
export const Fault = z.discriminatedUnion('kind', [
	z.object({ kind: z.literal('slow'), ms: z.number().int().min(100).max(30_000).default(3000), from: Id.optional() }),
	z.object({
		kind: z.literal('fail'),
		/** A part of the address of the requests that fail, such as `/api/orders`. All requests but pages when left out. */
		url: z.string().min(1).max(TEXT).optional(),
		from: Id.optional(),
	}),
	z.object({ kind: z.literal('offline'), from: Id.optional() }),
	/** The session ends: the browser loses its cookies, and the page stays as it is. */
	z.object({ kind: z.literal('signed-out'), from: Id.optional() }),
]);
export type Fault = z.infer<typeof Fault>;

/**
 * One concrete attack on a flow: an ordinary list of steps, with the expectation that the
 * app holds up. It passes when the app held.
 */
export const Variant = z.object({
	id: Id,
	title: z.string().min(1).max(300),
	strategy: StrategyIdSchema,
	/** The step of the flow that is attacked. */
	step: Id,
	role: z.string().min(1).max(300).optional(),
	steps: z.array(Step).min(1).max(200),
	/** What holding up looks like here: "the form refuses with a message". The flow's `never` rules are checked as well. */
	checks: z.array(Check).min(1).max(100),
	faults: z.array(Fault).max(20).default([]),
	/** For an attempt that free exploration wrote: what it saw the app do. */
	found: z.string().min(1).max(TEXT).optional(),
});
export type Variant = z.infer<typeof Variant>;

/** `.qa-gard/flows/<id>.breaks.yml`: the variants of one flow, and the cells nothing can be tried in. */
export const Breaks = z.object({
	flow: Id,
	variants: z.array(Variant).max(500).default([]),
	/** A strategy that does not apply to a step: "there is no field to leave empty". */
	skipped: z
		.array(z.object({ strategy: StrategyIdSchema, step: Id, why: z.string().min(1).max(TEXT) }))
		.max(2000)
		.default([]),
});
export type Breaks = z.infer<typeof Breaks>;

export function parseBreaks(text: string): Breaks {
	const breaks = Breaks.parse(parse(text) ?? {});
	const seen = new Set<string>();
	for (const variant of breaks.variants) {
		if (seen.has(variant.id)) throw new Error(`The variant id '${variant.id}' is used twice`);
		seen.add(variant.id);
	}
	return breaks;
}

export const writeBreaks = (breaks: Breaks) =>
	`# Break attempts on the flow '${breaks.flow}'. Each variant passes when the app holds up.\n# Generated once, then yours: edit, delete, add.\n${stringify(
		{
			...breaks,
			variants: breaks.variants.map(({ faults, ...variant }) => ({ ...variant, ...(faults.length ? { faults } : {}) })),
		},
		{ lineWidth: 100 },
	)}`;

/** A variant as the flow the runner runs: its own steps and checks, under the `never` rules of the flow it attacks. */
export function variantFlow(flow: Flow, variant: Variant): Flow {
	// an attempt as a visitor has no role, whatever the flow has: nothing else can say "nobody"
	const role = variant.strategy === 'role-visitor' ? undefined : (variant.role ?? flow.role);
	return {
		id: flow.id,
		title: variant.title,
		goal: flow.goal,
		...(role ? { role } : {}),
		needs: flow.needs,
		steps: variant.steps,
		checks: variant.checks,
		never: flow.never,
	};
}

/**
 * What the last run of a variant came to. A run that failed on a check found the app
 * broken. One that failed on a step never got to its verdict: the attempt could not be
 * carried out, which says nothing about the app.
 */
export type AttemptOutcome = 'held' | 'broke' | 'stuck';

/** `held`: the app held up. `broke`: it did not. `untried`: a variant exists and has not run to a verdict. `na`: nothing to try. `none`: no variant yet. */
export type CellState = 'held' | 'broke' | 'untried' | 'na' | 'none';
export type Cell = { strategy: StrategyId; step: string; state: CellState; variants: string[]; why?: string };

/**
 * The coverage of a flow: one cell per strategy and step. A cell with several variants is
 * `broke` if any broke, `held` only if all held.
 */
export function coverage(flow: Flow, breaks: Breaks | null, last: Record<string, AttemptOutcome | undefined>): Cell[] {
	return strategies.flatMap((strategy) =>
		flow.steps.map((step): Cell => {
			const variants = (breaks?.variants ?? []).filter((v) => v.strategy === strategy.id && v.step === step.id);
			const skipped = breaks?.skipped.find((s) => s.strategy === strategy.id && s.step === step.id);
			const ids = variants.map((variant) => variant.id);
			const cell = { strategy: strategy.id, step: step.id, variants: ids };
			if (variants.length === 0)
				return skipped ? { ...cell, state: 'na', why: skipped.why } : { ...cell, state: 'none' };
			if (ids.some((id) => last[id] === 'broke')) return { ...cell, state: 'broke' };
			return { ...cell, state: ids.every((id) => last[id] === 'held') ? 'held' : 'untried' };
		}),
	);
}

const LOCAL = /^(localhost|127\.0\.0\.1|\[::1\]|.+\.localhost|.+\.test)$/;

/**
 * Break attempts are destructive, so they run only against a test environment: an app on
 * this machine, or one whose config says `environment: test`.
 */
export const isTestEnvironment = (config: ProjectConfig) =>
	config.environment === 'test' ||
	(config.environment !== 'production' && LOCAL.test(new URL(config.baseUrl).hostname));

/** The checks every run gets without anyone writing them. */
export const oracles = [
	'no-server-error',
	'no-page-error',
	'no-blank-page',
	'no-endless-spinner',
	// on a phone only: a page wider than the screen has to be dragged sideways to be read
	'no-sideways-scroll',
] as const;
export type OracleId = (typeof oracles)[number];
