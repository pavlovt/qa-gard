import { parse, stringify } from 'yaml';
import { z } from 'zod';

const id = z.string().regex(/^[a-z0-9][a-z0-9-]*$/, 'use lower-case letters, digits and hyphens');

/** One action, in plain words: "add the first product to the cart". */
export const Step = z.object({
	id,
	do: z.string().min(1),
	/**
	 * In a break attempt: the app may refuse this step, and that is a correct outcome. The
	 * steps after it are then left out, and the checks decide. Without it a step that cannot
	 * be done fails the run.
	 */
	mayRefuse: z.literal(true).optional(),
});
export type Step = z.infer<typeof Step>;

/** One thing that must be true at the end: "the order page shows an order number". */
export const Check = z.object({
	id,
	expect: z.string().min(1),
	/** In a draft: where the expectation comes from, such as `file:docs/orders.md` or `answer:refund-rule`. */
	source: z.string().min(1).optional(),
	/**
	 * In a draft: only the implementation stands behind this check, so it may be describing a
	 * bug as the rule. A person confirms or rewords it before the flow is accepted.
	 */
	guess: z.literal(true).optional(),
});
export type Check = z.infer<typeof Check>;

/** A state the app must never reach, whatever a user does: "an order exists without a payment". */
export const Never = z.object({ id, expect: z.string().min(1) });
export type Never = z.infer<typeof Never>;

/**
 * A flow: one user journey through the tested app, kept as `.qa-gard/flows/<id>.yml`.
 * The verdict of a run comes from the checks alone, never from how the steps seemed to go.
 */
export const Flow = z.object({
	id,
	title: z.string().min(1),
	/** What the user is trying to do, in one sentence. */
	goal: z.string().min(1),
	/** The role to run as, a name from the app knowledge; none means a visitor. */
	role: z.string().min(1).optional(),
	/** Data that must exist before the run: "a delivered order". */
	needs: z.array(z.string().min(1)).default([]),
	steps: z.array(Step).min(1),
	checks: z.array(Check).min(1),
	/** What must never be true at the end, in a run of the flow or of any break attempt on it. */
	never: z.array(Never).default([]),
	/** In a draft a model proposed: why this flow is worth having. */
	why: z.string().min(1).optional(),
});
export type Flow = z.infer<typeof Flow>;

/** Reads a flow file. Throws a `ZodError` or a YAML error that says what is wrong. */
export function parseFlow(text: string): Flow {
	return checkFlow(parse(text));
}

/** A flow from data that did not come from a file, such as what the dashboard's editor sends. */
export function checkFlow(data: unknown): Flow {
	const flow = Flow.parse(data);
	for (const list of [flow.steps, [...flow.checks, ...flow.never]]) {
		const seen = new Set<string>();
		for (const item of list) {
			if (seen.has(item.id)) throw new Error(`The id '${item.id}' is used twice in flow '${flow.id}'`);
			seen.add(item.id);
		}
	}
	return flow;
}

/** A flow as the text of its file. Fields that say nothing (no role, no needs) are left out. */
export function writeFlow(flow: Flow): string {
	const { needs, never, why, ...rest } = flow;
	return stringify(
		{ ...rest, ...(needs.length ? { needs } : {}), ...(never.length ? { never } : {}), ...(why ? { why } : {}) },
		{ lineWidth: 100 },
	);
}

/** The checks of a flow that are still guesses. A flow with any cannot join the suite. */
export const guesses = (flow: Flow) => flow.checks.filter((check) => check.guess);
