import { parse, stringify } from 'yaml';
import { z } from 'zod';

const id = z.string().regex(/^[a-z0-9][a-z0-9-]*$/, 'use lower-case letters, digits and hyphens');

/** One action, in plain words: "add the first product to the cart". */
export const Step = z.object({ id, do: z.string().min(1) });
export type Step = z.infer<typeof Step>;

/** One thing that must be true at the end: "the order page shows an order number". */
export const Check = z.object({ id, expect: z.string().min(1) });
export type Check = z.infer<typeof Check>;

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
});
export type Flow = z.infer<typeof Flow>;

/** Reads a flow file. Throws a `ZodError` or a YAML error that says what is wrong. */
export function parseFlow(text: string): Flow {
	const flow = Flow.parse(parse(text));
	for (const list of [flow.steps, flow.checks]) {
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
	const { needs, ...rest } = flow;
	return stringify({ ...rest, ...(needs.length ? { needs } : {}) }, { lineWidth: 100 });
}
