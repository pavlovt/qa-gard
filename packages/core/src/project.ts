import { parse } from 'yaml';
import type { Fact, Goal, Question, Review } from './model.js';
import { z } from 'zod';
import type { Flow } from './flow.js';
import type { SuiteRun } from './job.js';

/** What qa-gard keeps in a tested repository, beside its code. */
export const layout = {
	dir: '.qa-gard',
	config: '.qa-gard/config.yml',
	knowledge: '.qa-gard/knowledge',
	model: '.qa-gard/knowledge/app.yml',
	/** What the app's users are there to do, listed by a proposal job. */
	goals: '.qa-gard/knowledge/goals.yml',
	/** Flows that are not part of the suite yet: typed and not accepted, or proposed by a job. */
	drafts: '.qa-gard/drafts',
	/** Drafts that were rejected, with the reason, so that they are not proposed again. */
	rejected: '.qa-gard/rejected.yml',
	/** Accepted flows a change in the code may have affected. */
	review: '.qa-gard/review.yml',
	questions: '.qa-gard/questions.yml',
	flows: '.qa-gard/flows',
	/** The files a step may upload into the app. */
	files: '.qa-gard/files',
} as const;

/** The model of each job. One setting per job, so that one can be made cheaper without the others. */
export const Models = z.object({
	/** Reads the repository, builds the app model and writes the questions. */
	scan: z.string().default('claude-opus-5-6'),
	/** Drafts a flow from a goal. */
	draft: z.string().default('claude-sonnet-5-6'),
	/** Drives the browser during a run. */
	steps: z.string().default('claude-sonnet-5-6'),
	/** Evaluates the checks, which decide the verdict. */
	checks: z.string().default('claude-sonnet-5-6'),
});
export type Models = z.infer<typeof Models>;

/** An address of a web app: a browser would open a `file:` one as a file of this machine. */
export const WebUrl = z.url({ protocol: /^https?$/ });

/** What is particular about the browser of this project's runs. */
export const BrowserSettings = z.object({
	/**
	 * Hosts besides the one of `baseUrl` whose pages a run may open, each as `host` or
	 * `host:port`: where the app's sign-in or its payment sandbox lives.
	 */
	allowedHosts: z
		.array(z.string().regex(/^[a-z0-9]([a-z0-9.-]*[a-z0-9])?(:\d{1,5})?$/i))
		.max(20)
		.default([]),
	/** Opens pages whose certificate is not trusted, as a test environment with one of its own has. */
	ignoreHTTPSErrors: z.boolean().default(false),
	/**
	 * What is answered to a dialog of the browser itself (`confirm`, `prompt`, `alert`). A run
	 * cannot see or press one. `dismiss` cancels it; `accept` says OK, a prompt with what it suggests.
	 */
	dialogs: z.enum(['dismiss', 'accept']).default('dismiss'),
});
export type BrowserSettings = z.infer<typeof BrowserSettings>;

/** `.qa-gard/config.yml`. Secrets are never in it: they come from the environment. */
export const ProjectConfig = z.object({
	/** Where the tested app answers. */
	baseUrl: WebUrl,
	/** How to start the tested app, when qa-gard should do that itself. */
	start: z
		.object({
			command: z.string().min(1),
			readyUrl: WebUrl.optional(),
			/** Prepares a checkout qa-gard made itself, before `command` can work there: `pnpm install`. */
			setup: z.string().min(1).optional(),
		})
		.optional(),
	/**
	 * Puts the app's test data back to a known state before every job that uses the app in a
	 * browser. It is destructive, so it runs only against a test environment.
	 */
	reset: z
		.object({
			/** Runs through the shell, with the repository as its folder, and has to end. */
			command: z.string().min(1),
			/**
			 * The command needs the app to answer: it asks the app to reset itself. Left out, it runs
			 * before qa-gard starts the app, as one that replaces a database file has to.
			 */
			afterStart: z.literal(true).optional(),
			/** How long it may take, in seconds. */
			timeout: z.number().int().min(1).max(3600).default(300),
		})
		.optional(),
	models: Models.default(() => Models.parse({})),
	/**
	 * What kind of environment `baseUrl` is. Break attempts are destructive and run only
	 * against `test`. Left out, an app on this machine counts as a test environment and
	 * anything else does not.
	 */
	environment: z.enum(['test', 'production']).optional(),
	/**
	 * Logging in before a run. A flow whose `role` is one of `roles` starts logged in with
	 * that role's test account. The accounts themselves are secrets and are not in this file.
	 */
	login: z
		.object({
			/** The login page: a path of the app, or a whole address. */
			url: z.string().min(1).default('/login'),
			roles: z.array(z.string().regex(/^[a-z0-9]+(-[a-z0-9]+)*$/)).default([]),
			/** What is particular about logging in to this app: "Choose the Staff tab first". */
			hint: z.string().min(1).optional(),
			/**
			 * A test inbox for the codes and sign-in links the app sends by e-mail: qa-gard takes
			 * mail on this port of 127.0.0.1, and the app has to be told to send its mail there.
			 */
			inbox: z.object({ port: z.number().int().min(1).max(65535) }).optional(),
			/**
			 * Within one set of runs, a role logs in once: the runs after it start with that session
			 * and only make sure that it still holds. Without it every run logs in anew.
			 */
			keep: z.literal(true).optional(),
		})
		.optional(),
	/**
	 * The language the model writes in for people (notes, evidence, questions), as a tag
	 * like `en` or `es`. Flows are never translated: they stay as they were written.
	 */
	language: z
		.string()
		.regex(/^[a-z]{2,3}(-[A-Za-z0-9]{2,8})*$/)
		.default('en'),
	browser: BrowserSettings.optional(),
});
export type ProjectConfig = z.infer<typeof ProjectConfig>;

export function parseProjectConfig(text: string): ProjectConfig {
	return ProjectConfig.parse(parse(text));
}

/**
 * What qa-gard tests. A folder on the machine the server runs on, registered by its path. Or
 * a git project (`url`): a repository qa-gard clones itself, which holds flow groups and runs
 * nothing of its own. Or a flow group (`parentId`, `branch`): a checkout of a branch of a git
 * project, with flows of its own. Everything that takes a project's id takes a group's.
 */
export type Project = {
	id: string;
	name: string;
	/** The code: the folder, the checkout of a group, or the clone of a git project. */
	path: string;
	createdAt: string;
	/** The folder that holds `.qa-gard`: `path`, except for a group, whose flows are not in its checkout. */
	home: string;
	url?: string;
	description?: string;
	parentId?: string;
	branch?: string;
};

/** `not_ready`: the checkout was never prepared, or the last preparing left it unfit to run. */
export type GroupState = 'not_ready' | 'idle' | 'preparing' | 'running' | 'paused';

/** A flow group as the list of all groups shows it. */
export type Group = {
	id: string;
	name: string;
	branch: string;
	/** The git project it belongs to. */
	projectId: string;
	projectName: string;
	createdAt: string;
	path: string;
	home: string;
	state: GroupState;
	/** The commit its checkout is prepared at; null while it is not ready. */
	commit: string | null;
	/** How many flows it has. */
	flows: number;
	limit: number | null;
	/** The bytes its checkout and its own folder took after it was last prepared; null before that. */
	disk: number | null;
	/** The job that is preparing it now. */
	prepare: string | null;
	/** Its latest set of runs. */
	suite: SuiteRun | null;
};

/** What the repository's `.qa-gard` folder holds now. */
export type ProjectFiles = {
	/** The folder exists. */
	initialized: boolean;
	config: ProjectConfig | null;
	configError: string | null;
	flows: Flow[];
	/** Flow files that could not be read, with why. */
	flowErrors: { file: string; error: string }[];
	/** The app model: what is known about the app, and where each fact came from. */
	facts: Fact[];
	questions: Question[];
	/** Why the app model or the questions could not be read. */
	modelError: string | null;
	/** Flows that are not part of the suite yet. */
	drafts: Flow[];
	/** What the app's users are there to do, each with the flows that cover it. */
	goals: Goal[];
	/** Accepted flows a change in the code may have affected, for a person to look at. */
	review: Review[];
	/** The commit the last scan read, when the repository is under git. */
	commit: string | null;
};
