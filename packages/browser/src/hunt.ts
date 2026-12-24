import Anthropic from '@anthropic-ai/sdk';
import {
	CodedError,
	type Fact,
	type Flow,
	factLines,
	type Login,
	message,
	strategies,
	strategyBriefs,
	type TaskContext,
	type Usage,
	Variant,
} from '@qa-gard/core';
import { chromium } from 'playwright';
import { converse, type ModelClient, type OwnTool } from './conversation.js';
import { PlaywrightBrowser, VIEWPORT } from './driver.js';
import { Environment } from './environment.js';
import { logIn } from './login.js';
import { redactInput } from './redact.js';

export type HuntOptions = {
	baseUrl: string;
	/** The flow whose ground is searched: its steps say where, its `never` rules say for what. */
	flow: Flow;
	/** How to log in first, for a flow whose role does. Logging in is not part of the budget. */
	login?: Login | null;
	facts: Fact[];
	/** The break attempts there are already, so that the hunt looks for what they miss. */
	existing: Variant[];
	model: string;
	language?: string;
	/** The budget: how many turns of the model the hunt may take. */
	maxTurns?: number;
	client?: ModelClient;
	headed?: boolean;
	onUsage?: (usage: Usage) => void;
};

export type HuntResult = {
	/** What was found, each as a break attempt that reproduces it from a fresh browser. */
	findings: Variant[];
	summary: string;
};

const system = (
	baseUrl: string,
	turns: number,
	language: string,
	role: string | undefined,
) => `You are a tester looking for bugs in a web app at ${baseUrl}, through a browser. This is a test copy with test data, and you are meant to try to break it.

You are given one flow of the app: what a user is meant to be able to do. Around it, look for what a user can do that the app should not let happen. Your first aim is to reach a state one of the flow's "never" rules forbids. Beyond that, anything a user would call broken counts: data lost, doubled or changed wrongly; something shown that this user should not see; an action that reports success and did nothing, or the reverse; a page that errors, goes blank or never finishes.

There is a list of break attempts already written for this flow. Do not repeat them: look for what they miss. Combine actions, use what earlier pages showed you, follow what looks odd.

You have about ${turns} turns. Spend them on trying things, not on describing.

Ground rules:
- Stay inside the app. Do not try to leave it, and never type a real person's data or a real password.
- Call page_errors now and then: it lists the server errors (5xx) and uncaught page errors the browser has seen, which the page may not show.
- A finding must be something you saw, not something you suspect. Before you report it, make sure of it: look again, or do it a second time.
- Report each finding with report_finding, as steps that reproduce it from a fresh browser at the start page, and one to three checks that say what the app should have done instead. A check is a fact someone looking at the page can decide, and it must FAIL on the app as it is now: that is what makes it a finding. Each step is one action in plain words with the exact data in quotes, never a selector or code.
- The app's data is not reset between runs, so use data of your own (a value nobody else would type) and write checks that hold whatever else is there.
- "strategy" is the nearest of these, and "step" the id of the flow's step it is closest to:
${strategies.map((strategy) => `  ${strategy.id}: ${strategyBriefs[strategy.id]}`).join('\n')}
- How a thing looks (spacing, colours, wording you would change) is not a finding.${
	role
		? `\n- You are logged in as the "${role}" test account, and a finding is run again from a browser that is logged in the same way: no step logs in. The account must still work afterwards: do not change its password, email or two-factor settings, and do not delete it. Never write down a password, a one-time code or a key.`
		: ''
}${language === 'en' ? '' : `\n- Write titles, steps, checks and what you saw in the language with the tag "${language}".`}

Call finish when your turns are nearly used or you have run out of ideas, with what you tried and what held up.`;

const tools: OwnTool[] = [
	{
		name: 'page_errors',
		description: 'Lists the server errors (5xx) and uncaught page errors the browser has seen so far in this hunt.',
		input_schema: { type: 'object', properties: {} },
	},
	{
		name: 'report_finding',
		description: 'Reports one thing the app did that it should not, as a break attempt that reproduces it.',
		input_schema: {
			type: 'object',
			properties: {
				id: { type: 'string', description: 'Lower-case letters, digits and hyphens: what it does.' },
				title: { type: 'string', description: 'What should hold, in a few words: "A removed item stays removed".' },
				found: {
					type: 'string',
					description: 'What you saw the app do, with the exact words or numbers from the page.',
				},
				strategy: { type: 'string', enum: strategies.map((strategy) => strategy.id) },
				step: { type: 'string', description: 'The id of the step of the flow this is closest to.' },
				role: { type: 'string' },
				steps: {
					type: 'array',
					items: {
						type: 'object',
						properties: { id: { type: 'string' }, do: { type: 'string' }, mayRefuse: { type: 'boolean' } },
						required: ['id', 'do'],
					},
				},
				checks: {
					type: 'array',
					items: {
						type: 'object',
						properties: { id: { type: 'string' }, expect: { type: 'string' } },
						required: ['id', 'expect'],
					},
				},
			},
			required: ['id', 'title', 'found', 'strategy', 'step', 'steps', 'checks'],
		},
	},
	{
		name: 'finish',
		description: 'Ends the hunt.',
		input_schema: {
			type: 'object',
			properties: {
				summary: { type: 'string', description: 'What you tried and what held up, in two or three sentences.' },
			},
			required: ['summary'],
		},
	},
];

const problems = (error: { issues: { path: PropertyKey[]; message: string }[] }) =>
	error.issues.map((issue) => `${issue.path.join('.') || 'input'}: ${issue.message}`).join('\n');

/**
 * Free exploration for bugs: a model with a budget of turns tries to break the app around
 * one flow, beyond what the written break attempts cover. Each finding comes back as a
 * break attempt, so that it can be run again. It changes no file: the caller saves.
 */
export async function huntFlow(options: HuntOptions, task: TaskContext): Promise<HuntResult> {
	const client: ModelClient = options.client ?? new Anthropic().beta.messages;
	const { flow } = options;
	const turns = options.maxTurns ?? 40;
	const findings: Variant[] = [];
	const taken = new Set(options.existing.map((variant) => variant.id));
	const steps = new Set(flow.steps.map((step) => step.id));

	const chromiumBrowser = await chromium.launch({ headless: !options.headed });
	const end = () => chromiumBrowser.close().catch(() => {});
	task.signal.addEventListener('abort', () => void end(), { once: true });
	try {
		const context = await chromiumBrowser.newContext({ viewport: VIEWPORT, deviceScaleFactor: 1 });
		const browser = await PlaywrightBrowser.create(context, { allowedHosts: [new URL(options.baseUrl).host] });
		const environment = await Environment.create(context, browser.page);
		await browser.page.goto(options.baseUrl, { waitUntil: 'domcontentloaded' }).catch((error) => {
			throw new CodedError('app_unreachable', {
				url: options.baseUrl,
				detail: String(error.message).split('\n')[0] ?? '',
			});
		});

		let redact = (text: string) => text;
		if (options.login) {
			const { login } = options;
			redact = await logIn({
				login,
				client,
				browser,
				model: options.model,
				baseUrl: options.baseUrl,
				language: options.language,
				knowledge: factLines(options.facts).map(login.redact),
				signal: task.signal,
				onUsage: options.onUsage,
				beforeTurn: task.checkpoint,
			});
			task.emit({ type: 'log', message: message('login_done', { role: login.role, username: login.username }) });
		}

		const summary = await converse<string>({
			client,
			browser,
			model: options.model,
			system: system(options.baseUrl, turns, options.language ?? 'en', options.login?.role),
			redact,
			task: redact(`What is known about the app:
${options.facts.length ? factLines(options.facts).join('\n') : '(nothing: no scan was made)'}

The flow:
id: ${flow.id}
title: ${flow.title}
goal: ${flow.goal}
role: ${flow.role ?? 'a visitor who is not logged in'}
steps:
${flow.steps.map((step) => `- ${step.id}: ${step.do}`).join('\n')}
checks:
${flow.checks.map((check) => `- ${check.expect}`).join('\n')}
never:
${flow.never.map((rule) => `- ${rule.expect}`).join('\n') || '(no rule written: look for anything a user would call broken)'}

Break attempts already written, not to be repeated:
${options.existing.map((variant) => `- ${variant.title} (${variant.strategy})`).join('\n') || '(none)'}

${options.login ? `The browser is logged in as "${options.login.role}".` : 'The browser has just opened the app.'} Look for bugs, report what you find, then call finish.`),
			tools,
			nudge: 'Go on, and call finish when you are done.',
			maxTurns: turns,
			maxTokens: 4096,
			signal: task.signal,
			onUsage: options.onUsage,
			beforeTurn: task.checkpoint,
			onText: (text) =>
				task.emit({ type: 'log', message: message('model_said', { text: redact(text).slice(0, 500) }) }),
			onTool: (name, raw) => {
				// a finding is kept, and what the page hid is read to the model: neither may hold a secret
				const input = redactInput(raw, redact);
				if (name === 'finish') return { done: String(input.summary ?? '') };
				if (name === 'page_errors') {
					const seen = environment.seen();
					return { content: seen.length ? redact(seen.join('\n')) : 'None so far.' };
				}
				if (!steps.has(String(input.step ?? ''))) {
					return {
						content: `The flow has no step '${input.step}'. Its steps: ${[...steps].join(', ')}.`,
						isError: true,
					};
				}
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
				if (!variant.success) {
					return { content: `Not recorded. Correct this and try again:\n${problems(variant.error)}`, isError: true };
				}
				if (!variant.data.found)
					return { content: 'Not recorded: say in "found" what you saw the app do.', isError: true };
				if (taken.has(variant.data.id)) {
					return {
						content: `There is already a break attempt with the id ${variant.data.id}. Choose another id.`,
						isError: true,
					};
				}
				taken.add(variant.data.id);
				findings.push(variant.data);
				task.emit({
					type: 'log',
					message: message('hunt_finding', { title: variant.data.title, found: variant.data.found }),
				});
				return { content: 'Recorded. Go on looking.' };
			},
		});
		task.emit({ type: 'log', message: message('hunt_done', { findings: findings.length }) });
		// out of turns is the budget spent, not a failure: what was found is kept
		return { findings, summary: summary ?? '' };
	} finally {
		await end();
	}
}
