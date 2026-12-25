import type Anthropic from '@anthropic-ai/sdk';
import {
	type Breaks,
	CodedError,
	type Fact,
	type Flow,
	factLines,
	message,
	strategies,
	strategyBriefs,
	type TaskContext,
	type Usage,
	Variant,
} from '@qa-gard/core';
import { z } from 'zod';
import { defaultClient, problems, runAgent, type ScanClient } from './agent.js';

export type BreaksOptions = {
	/** The flow to attack. */
	flow: Flow;
	facts: Fact[];
	/** The variants and skipped cells there are already: they are kept, and their cells are not done again. */
	existing: Breaks | null;
	model: string;
	language?: string;
	/** How many variants to add at most in one job. */
	limit?: number;
	client?: ScanClient;
	onUsage?: (usage: Usage) => void;
	maxTurns?: number;
};

const system = (
	language: string,
	limit: number,
) => `You design break attempts on a flow of a web app, for a QA tool that runs them in a browser. The flow describes what a user is meant to be able to do. Your job is to find what a user can do that the app should not let happen.

The attacks are not free-form. There is a fixed list of strategies, and each is tried on each step of the flow. That gives a table of cells, strategy by step. For each cell that is still empty, do one of three things:
- add_variant: a concrete attack for that cell;
- skip: say why the strategy does not apply to that step ("the step has no field");
- or leave it, if it applies but matters less than the others. Add at most ${limit} variants, the most damaging first: lost or wrong data, money, access a user should not have.

The strategies:
${strategies.map((strategy) => `- ${strategy.id}: ${strategyBriefs[strategy.id]}`).join('\n')}

How a variant is written:
- It is a complete run from a fresh browser: the steps that lead up to the attacked step, then the attack. Take the lead-up from the flow, word for word where you can.
- A step is one action a user does, in plain words, with the exact data to type in quotes. Never a selector or code.
- "checks" say what holding up looks like in this attack, as facts someone looking at the page can decide: "The page says the item is already on the list", "The list still has exactly one 'eggs'". One to three checks. Prefer what the facts and the flow say the app is meant to do; do not invent a message the app may not have.
- The app's data is NOT reset between attempts, and other attempts on this flow run before and after this one. So give each variant its own data (a value no other variant uses, such as "oat milk 7"), and write checks that hold whatever was there before: "exactly one 'oat milk 7'", not "the list has one item" or "the list is empty".
- The browser has one session. A second tab is written only for state-other-tab (see below); never write a step that needs a second window, browser or device. If a strategy cannot be tried that way on this app, skip its cell and say so.
- No step can clear cookies or storage, open developer tools or change a request by hand: never write a step that needs that. Losing the session is done by a fault, not by a step (see state-expired-session below).
- A field that limits its length cuts a longer value short. That is the app holding, so write the step as typing the value, not as ending up with all of it in the field, and write a check about what was saved.
- Never write a password that works into a step.
- The variant passes when the app held up. The flow's "never" rules and the generic checks (no 5xx answer, no uncaught error, no blank page, no endless spinner) are judged as well, so do not repeat them as checks.
- Set "mayRefuse": true on a step the app may be right to refuse (submitting an empty form, opening a page without the right to). If the app refuses it, the steps after it are left out and the checks decide.
- For the environment strategies add a fault: {"kind":"slow","ms":3000}, {"kind":"fail","url":"/part/of/the/address"} or {"kind":"offline"}, each with "from": the id of the step it starts at. Faults end before the checks.
- For state-expired-session add the fault {"kind":"signed-out","from":"<the step>"}: the browser loses its cookies and what the page stored just before that step, and the page stays as it was. Write the step as the flow has it, with "mayRefuse": true, and no step that logs out.
- For state-other-tab write the steps out: open a second tab, make the change there, go back to the first tab, do the step. The browser has tabs.
- "role" is the kind of user the variant runs as, when it differs from the flow's.
- Never attack with real personal data, and never write a step that sends something to a real person or pays real money.
- Ids are lower-case letters, digits and hyphens. A variant's id says what it does: "add-empty-item".${language === 'en' ? '' : `\n- Write titles, steps, checks and reasons in the language with the tag "${language}".`}

Call finish when you are done.`;

const stepItems = {
	type: 'object' as const,
	properties: { id: { type: 'string' }, do: { type: 'string' }, mayRefuse: { type: 'boolean' } },
	required: ['id', 'do'],
};

const tools: Anthropic.Tool[] = [
	{
		name: 'add_variant',
		description: 'Adds one break attempt for a cell of the table.',
		input_schema: {
			type: 'object',
			properties: {
				id: { type: 'string' },
				title: { type: 'string' },
				strategy: { type: 'string', enum: strategies.map((strategy) => strategy.id) },
				step: { type: 'string', description: 'The id of the step of the flow that is attacked.' },
				role: { type: 'string' },
				steps: { type: 'array', items: stepItems },
				checks: {
					type: 'array',
					items: {
						type: 'object',
						properties: { id: { type: 'string' }, expect: { type: 'string' } },
						required: ['id', 'expect'],
					},
				},
				faults: {
					type: 'array',
					items: {
						type: 'object',
						properties: {
							kind: { type: 'string', enum: ['slow', 'fail', 'offline', 'signed-out'] },
							ms: { type: 'integer' },
							url: { type: 'string' },
							from: { type: 'string' },
						},
						required: ['kind'],
					},
				},
			},
			required: ['id', 'title', 'strategy', 'step', 'steps', 'checks'],
		},
	},
	{
		name: 'skip',
		description: 'Says that a strategy does not apply to a step.',
		input_schema: {
			type: 'object',
			properties: {
				strategy: { type: 'string', enum: strategies.map((strategy) => strategy.id) },
				step: { type: 'string' },
				why: { type: 'string' },
			},
			required: ['strategy', 'step', 'why'],
		},
	},
	{
		name: 'finish',
		description: 'Ends the job.',
		input_schema: { type: 'object', properties: {} },
	},
];

const Skipped = z.object({
	strategy: z.enum(strategies.map((s) => s.id) as [string, ...string[]]),
	step: z.string(),
	why: z.string().min(1),
});

/**
 * Writes break attempts on a flow: concrete variants for the cells of the strategy table,
 * and the cells nothing can be tried in. What exists already is kept. It changes nothing:
 * the caller saves.
 */
export async function writeVariants(options: BreaksOptions, task: TaskContext): Promise<Breaks> {
	const { flow } = options;
	const limit = options.limit ?? 12;
	const result: Breaks = {
		flow: flow.id,
		variants: [...(options.existing?.variants ?? [])],
		skipped: [...(options.existing?.skipped ?? [])],
	};
	const steps = new Set(flow.steps.map((step) => step.id));
	const cell = (strategy: string, step: string) => `${strategy} × ${step}`;
	const filled = new Set([...result.variants, ...result.skipped].map((item) => cell(item.strategy, item.step)));
	let added = 0;

	const finished = await runAgent<true>(
		{
			client: options.client ?? defaultClient(),
			model: options.model,
			system: system(options.language ?? 'en', limit),
			task: `What is known about the app:
${options.facts.length ? factLines(options.facts).join('\n') : '(nothing: no scan was made)'}

The flow to attack:
id: ${flow.id}
title: ${flow.title}
goal: ${flow.goal}
role: ${flow.role ?? 'a visitor who is not logged in'}
needs: ${flow.needs.join('; ') || '(nothing)'}
steps:
${flow.steps.map((step) => `- ${step.id}: ${step.do}`).join('\n')}
checks:
${flow.checks.map((check) => `- ${check.expect}`).join('\n')}
never:
${flow.never.map((rule) => `- ${rule.expect}`).join('\n') || '(no rule written)'}

Cells that are done already, not to be done again:
${[...filled].join('\n') || '(none)'}

Go through the table, then call finish.`,
			tools,
			nudge: 'Go on, and call finish when you are done.',
			maxTurns: options.maxTurns ?? 12,
			maxTokens: 16_000,
			onUsage: options.onUsage,
			onTool: (name, input) => {
				if (name === 'finish') return { done: true };
				const step = String(input.step ?? '');
				const strategy = String(input.strategy ?? '');
				if (!steps.has(step))
					return { content: `The flow has no step '${step}'. Its steps: ${[...steps].join(', ')}.`, isError: true };
				if (filled.has(cell(strategy, step)))
					return { content: `The cell ${cell(strategy, step)} is done already.`, isError: true };
				if (name === 'skip') {
					const skipped = Skipped.safeParse(input);
					if (!skipped.success) return { content: `Not recorded:\n${problems(skipped.error)}`, isError: true };
					result.skipped.push(skipped.data as Breaks['skipped'][number]);
					filled.add(cell(strategy, step));
					task.emit({ type: 'log', message: message('breaks_skipped', { strategy, step, why: skipped.data.why }) });
					return { content: 'Recorded.' };
				}
				if (added >= limit)
					return {
						content: `That is ${limit} variants already, which is the most for one job. Call finish.`,
						isError: true,
					};
				// a flag that is false says nothing, and the format has no place for it
				const clean = {
					...input,
					steps: Array.isArray(input.steps)
						? input.steps.map((item) => {
								const { mayRefuse, ...rest } = (item ?? {}) as Record<string, unknown>;
								return mayRefuse === true ? { ...rest, mayRefuse: true } : rest;
							})
						: input.steps,
				};
				const variant = Variant.safeParse(clean);
				if (!variant.success)
					return { content: `Not added. Correct this and try again:\n${problems(variant.error)}`, isError: true };
				if (result.variants.some((v) => v.id === variant.data.id)) {
					return {
						content: `There is already a variant with the id ${variant.data.id}. Choose another id.`,
						isError: true,
					};
				}
				const ids = new Set(variant.data.steps.map((s) => s.id));
				const lost = variant.data.faults.find((fault) => fault.from && !ids.has(fault.from));
				if (lost)
					return { content: `The fault starts at '${lost.from}', which is not a step of the variant.`, isError: true };
				result.variants.push(variant.data);
				filled.add(cell(strategy, step));
				added++;
				task.emit({ type: 'log', message: message('breaks_variant', { title: variant.data.title, strategy, step }) });
				return { content: 'Added.' };
			},
		},
		task,
	);
	if (!finished && added === 0 && result.skipped.length === (options.existing?.skipped.length ?? 0)) {
		throw new CodedError('breaks_gave_up');
	}
	task.emit({
		type: 'log',
		message: message('breaks_saved', {
			variants: added,
			skipped: result.skipped.length - (options.existing?.skipped.length ?? 0),
		}),
	});
	return result;
}
