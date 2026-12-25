import Anthropic from '@anthropic-ai/sdk';
import {
	type Fact,
	Flow,
	factLines,
	type Login,
	message,
	strategies,
	strategyBriefs,
	type TaskContext,
	type Usage,
	Variant,
	type BrowserSettings,
} from '@qa-gard/core';
import { converse, type ModelClient, type OwnTool } from './conversation.js';
import { contextOf, PlaywrightBrowser } from './driver.js';
import { Environment } from './environment.js';
import { launch } from './launch.js';
import { logIn } from './login.js';
import { redactInput } from './redact.js';

/** What every hunt needs, whatever ground it searches. */
type Common = {
	baseUrl: string;
	/** How to log in first, for a hunt as a role that does. Logging in is not part of the budget. */
	login?: Login | null;
	facts: Fact[];
	model: string;
	language?: string;
	/** The budget: how many turns of the model the hunt may take. */
	maxTurns?: number;
	client?: ModelClient;
	headed?: boolean;
	/** What is particular about the browser of this project: more hosts, an untrusted certificate, dialogs. */
	browser?: Partial<BrowserSettings>;
	onUsage?: (usage: Usage) => void;
};

export type HuntOptions = Common & {
	/** The flow whose ground is searched: its steps say where, its `never` rules say for what. */
	flow: Flow;
	/** The break attempts there are already, so that the hunt looks for what they miss. */
	existing: Variant[];
};

export type HuntResult = {
	/** What was found, each as a break attempt that reproduces it from a fresh browser. */
	findings: Variant[];
	summary: string;
};

export type AppHuntOptions = Common & {
	/** The flows and drafts there are already: what the app's users are meant to be able to do, and ids that are taken. */
	flows: Pick<Flow, 'id' | 'title' | 'goal' | 'role'>[];
};

export type AppHuntResult = {
	/**
	 * What was found, each as a flow that reproduces it from a fresh browser, whose checks say
	 * what the app should have done: they fail until the bug is fixed. `why` says what was seen.
	 */
	findings: Flow[];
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

const finish: OwnTool = {
	name: 'finish',
	description: 'Ends the hunt.',
	input_schema: {
		type: 'object',
		properties: {
			summary: { type: 'string', description: 'What you tried and what held up, in two or three sentences.' },
		},
		required: ['summary'],
	},
};

const pageErrors: OwnTool = {
	name: 'page_errors',
	description: 'Lists the server errors (5xx) and uncaught page errors the browser has seen so far in this hunt.',
	input_schema: { type: 'object', properties: {} },
};

const stepsProperty = {
	type: 'array' as const,
	items: {
		type: 'object' as const,
		properties: { id: { type: 'string' }, do: { type: 'string' }, mayRefuse: { type: 'boolean' } },
		required: ['id', 'do'],
	},
};
const checksProperty = {
	type: 'array' as const,
	items: {
		type: 'object' as const,
		properties: { id: { type: 'string' }, expect: { type: 'string' } },
		required: ['id', 'expect'],
	},
};

/** A finding of a hunt of the whole app: a flow that shows it. */
const reportFlow: OwnTool = {
	name: 'report_finding',
	description: 'Reports one thing the app did that it should not, as a flow that reproduces it.',
	input_schema: {
		type: 'object',
		properties: {
			id: { type: 'string', description: 'Lower-case letters, digits and hyphens: what it is about.' },
			title: { type: 'string', description: 'What should hold, in a few words: "A removed item stays removed".' },
			goal: { type: 'string', description: 'What the user is trying to do, in one sentence.' },
			found: {
				type: 'string',
				description: 'What you saw the app do, with the exact words or numbers from the page.',
			},
			steps: stepsProperty,
			checks: checksProperty,
		},
		required: ['id', 'title', 'goal', 'found', 'steps', 'checks'],
	},
};

const tools: OwnTool[] = [
	pageErrors,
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
				steps: stepsProperty,
				checks: checksProperty,
			},
			required: ['id', 'title', 'found', 'strategy', 'step', 'steps', 'checks'],
		},
	},
	finish,
];

const problems = (error: { issues: { path: PropertyKey[]; message: string }[] }) =>
	error.issues.map((issue) => `${issue.path.join('.') || 'input'}: ${issue.message}`).join('\n');

type Answer = { content: string; isError?: boolean };

/** What a hunt searches: what the model is told, the tool it reports with, and what is made of a report. */
type Ground = {
	system: string;
	/** The ground, in words: `known` is what is known about the app, as lines. */
	brief: (known: string) => string;
	tools: OwnTool[];
	/** Takes a finding, or says what is wrong with it. Its input holds no secret of the login. */
	record: (input: Record<string, unknown>) => Answer;
};

/**
 * One hunt: a browser, a login when there is one, and a model with a budget of turns that
 * reports through `ground`. Returns the model's last words.
 */
async function hunt(options: Common, task: TaskContext, turns: number, ground: Ground): Promise<string> {
	const client: ModelClient = options.client ?? new Anthropic().beta.messages;
	const chromiumBrowser = await launch(task.signal, options.headed);
	const end = () => chromiumBrowser.close().catch(() => {});
	try {
		const context = await chromiumBrowser.newContext(contextOf('desktop', options.browser));
		const browser = await PlaywrightBrowser.create(context, {
			allowedHosts: [new URL(options.baseUrl).host, ...(options.browser?.allowedHosts ?? [])],
			...(options.browser?.dialogs ? { dialogs: options.browser.dialogs } : {}),
		});
		const environment = await Environment.create(context, () => browser.page);
		await browser.openApp(options.baseUrl);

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

		const known = options.facts.length ? factLines(options.facts).join('\n') : '(nothing: no scan was made)';
		const summary = await converse<string>({
			client,
			browser,
			model: options.model,
			system: ground.system,
			redact,
			task: redact(
				`${ground.brief(known)}\n\n${options.login ? `The browser is logged in as "${options.login.role}".` : 'The browser has just opened the app.'} Look for bugs, report what you find, then call finish.`,
			),
			tools: ground.tools,
			nudge: 'Go on, and call finish when you are done.',
			maxTurns: turns,
			maxTokens: 4096,
			signal: task.signal,
			onUsage: options.onUsage,
			beforeTurn: task.checkpoint,
			onAction: (action) => task.emit({ type: 'action', action }),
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
				// a flag that is false says nothing, and the formats have no place for it
				return ground.record({
					...input,
					steps: Array.isArray(input.steps)
						? input.steps.map((item) => {
								const { mayRefuse, ...rest } = (item ?? {}) as Record<string, unknown>;
								return mayRefuse === true ? { ...rest, mayRefuse: true } : rest;
							})
						: input.steps,
				});
			},
		});
		// out of turns is the budget spent, not a failure: what was found is kept
		return summary ?? '';
	} finally {
		await end();
	}
}

/**
 * Free exploration for bugs: a model with a budget of turns tries to break the app around
 * one flow, beyond what the written break attempts cover. Each finding comes back as a
 * break attempt, so that it can be run again. It changes no file: the caller saves.
 */
export async function huntFlow(options: HuntOptions, task: TaskContext): Promise<HuntResult> {
	const { flow } = options;
	const turns = options.maxTurns ?? 40;
	const findings: Variant[] = [];
	const taken = new Set(options.existing.map((variant) => variant.id));
	const steps = new Set(flow.steps.map((step) => step.id));

	const summary = await hunt(options, task, turns, {
		system: system(options.baseUrl, turns, options.language ?? 'en', options.login?.role),
		brief: (known) => `What is known about the app:
${known}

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
${options.existing.map((variant) => `- ${variant.title} (${variant.strategy})`).join('\n') || '(none)'}`,
		tools,
		record: (input) => {
			if (!steps.has(String(input.step ?? ''))) {
				return {
					content: `The flow has no step '${input.step}'. Its steps: ${[...steps].join(', ')}.`,
					isError: true,
				};
			}
			// A finding is run again as the hunt was logged in: that is who saw it. The model does
			// not choose the role, or words of a page could have an attempt saved that later runs
			// as an account with more rights than the hunt had.
			const { role: _asked, ...said } = input;
			const variant = Variant.safeParse({ ...said, ...(options.login ? { role: options.login.role } : {}) });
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
	return { findings, summary };
}

const appSystem = (
	baseUrl: string,
	turns: number,
	language: string,
	role: string | undefined,
) => `You are a tester looking for bugs in a web app at ${baseUrl}, through a browser. This is a test copy with test data, and you are meant to try to break it.

You are given what is known about the app, and the flows already written for it: what its users are meant to be able to do. No flow is your ground this time: the whole app is, as far as this user reaches. Look for what a user can do that the app should not let happen, and for what it should do and does not: data lost, doubled or changed wrongly; something shown that this user should not see; an action that reports success and did nothing, or the reverse; a page that errors, goes blank or never finishes.

The written flows are run and tested already. Spend most of your turns where no flow goes: the pages none of them opens, the forms none fills in, what happens when two features meet. Go where data is made, changed or removed. Combine actions, use what earlier pages showed you, follow what looks odd.

You have about ${turns} turns. Spend them on trying things, not on describing.

Ground rules:
- Stay inside the app. Do not try to leave it, and never type a real person's data or a real password.
- Call page_errors now and then: it lists the server errors (5xx) and uncaught page errors the browser has seen, which the page may not show.
- A finding must be something you saw, not something you suspect. Before you report it, make sure of it: look again, or do it a second time.
- Report each finding with report_finding, as a flow that reproduces it from a fresh browser at the start page: a title that says what should hold, the goal of the user in one sentence, the steps, and one to three checks that say what the app should have done instead. A check is a fact someone looking at the page can decide, and it must FAIL on the app as it is now: that is what makes it a finding. Each step is one action in plain words with the exact data in quotes, never a selector or code.
- The app's data is not reset between runs, so use data of your own (a value nobody else would type) and write checks that hold whatever else is there.
- One finding for one bug: the same bug on a second page is not a second finding.
- How a thing looks (spacing, colours, wording you would change) is not a finding.${
	role
		? `\n- You are logged in as the "${role}" test account, and a finding is run again from a browser that is logged in the same way: no step logs in. The account must still work afterwards: do not change its password, email or two-factor settings, and do not delete it. Never write down a password, a one-time code or a key.`
		: ''
}${language === 'en' ? '' : `\n- Write titles, goals, steps, checks and what you saw in the language with the tag "${language}".`}

Call finish when your turns are nearly used or you have run out of ideas, with where you looked and what held up.`;

/**
 * Free exploration of the whole app for bugs: a model with a budget of turns tries to break
 * the app wherever this user reaches, and above all where no flow goes. Each finding comes
 * back as a flow that reproduces it, with checks that fail until it is fixed. It changes no
 * file: the caller saves.
 */
export async function huntApp(options: AppHuntOptions, task: TaskContext): Promise<AppHuntResult> {
	const turns = options.maxTurns ?? 40;
	const findings: Flow[] = [];
	const taken = new Set(options.flows.map((flow) => flow.id));
	const role = options.login?.role;

	const summary = await hunt(options, task, turns, {
		system: appSystem(options.baseUrl, turns, options.language ?? 'en', role),
		brief: (known) => `What is known about the app:
${known}

The flows already written, by what their user is trying to do:
${options.flows.map((flow) => `- ${flow.title} (${flow.role ?? 'visitor'}): ${flow.goal}`).join('\n') || '(none yet)'}`,
		tools: [pageErrors, reportFlow, finish],
		record: (input) => {
			const found = typeof input.found === 'string' ? input.found.trim() : '';
			if (!found) return { content: 'Not recorded: say in "found" what you saw the app do.', isError: true };
			const flow = Flow.safeParse({
				id: input.id,
				title: input.title,
				goal: input.goal,
				...(role ? { role } : {}),
				steps: input.steps,
				checks: input.checks,
				why: found,
			});
			if (!flow.success) {
				return { content: `Not recorded. Correct this and try again:\n${problems(flow.error)}`, isError: true };
			}
			if (taken.has(flow.data.id)) {
				return { content: `There is already a flow with the id ${flow.data.id}. Choose another id.`, isError: true };
			}
			taken.add(flow.data.id);
			findings.push(flow.data);
			task.emit({ type: 'log', message: message('hunt_finding', { title: flow.data.title, found }) });
			return { content: 'Recorded. Go on looking.' };
		},
	});
	task.emit({ type: 'log', message: message('hunt_done', { findings: findings.length }) });
	return { findings, summary };
}
