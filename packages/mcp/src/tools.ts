import { isAbsolute, resolve } from 'node:path';
import { Device, Flow, type Group, guesses, isFinal, type Job, type SuiteRun } from '@qa-gard/core';
import { z } from 'zod';
import { ApiError, type Client } from './client.js';
import { type JobReport, jobReport, plain, type SuiteReport, suiteReport } from './report.js';

/** What a tool works with. A test gives a `sleep` that does not wait. */
export type ToolContext = {
	client: Client;
	sleep?: (ms: number) => Promise<void>;
	/** Aborts when the caller gave up on the call. */
	signal?: AbortSignal;
};

/** A picture for the model to look at, in place of data. */
export type Image = { image: string; mimeType: string };
export const isImage = (value: unknown): value is Image =>
	typeof value === 'object' && value !== null && 'image' in value && 'mimeType' in value;

export type Tool<Shape extends z.ZodRawShape = z.ZodRawShape> = {
	name: string;
	title: string;
	description: string;
	input: Shape;
	/** It changes nothing: a client may call it without asking. */
	readOnly?: true;
	/** It removes something, or attacks the app's data: a client should ask first. */
	destructive?: true;
	/** Calling it again with the same input changes nothing more. */
	idempotent?: true;
	run: (args: z.infer<z.ZodObject<Shape>>, context: ToolContext) => Promise<unknown>;
};

/** How often a waiting tool asks the server where the job stands. */
const pollMs = 1000;
/** Clients give up on a call after about a minute unless told otherwise, so a wait stays under that by default. */
const defaultWait = 45;
const maxWait = 600;

const project = z
	.string()
	.min(1)
	.describe(
		"The project or flow group: its id, its name, or the full path of the repository's folder. A group also as `project/group`; its name alone works when no project and no other group has it",
	);
const flowId = z
	.string()
	.regex(/^[a-z0-9][a-z0-9-]*$/)
	.describe('The id of the flow, as in its file name');
const jobId = z.uuid().describe('The id of the job');
const device = Device.optional().describe(
	'The screen to run on: `desktop` (the default) or `phone`, a narrow touch screen that imitates a mobile browser. On a phone a run fails too when a page is wider than the screen',
);
const wait = z
	.number()
	.int()
	.min(0)
	.max(maxWait)
	.default(defaultWait)
	.describe(
		`Seconds to wait for the job to end before answering. 0 answers at once. A job that is still going is not lost: wait_for_job goes on waiting for it`,
	);

const samePath = (a: string, b: string) =>
	process.platform === 'win32' ? resolve(a).toLowerCase() === resolve(b).toLowerCase() : resolve(a) === resolve(b);

/**
 * The id of the project or flow group `ref` names: an id, a folder, a name that only one has, or
 * `project/group`. A project's name comes before a group's.
 */
async function projectId(client: Client, ref: string): Promise<string> {
	if (z.uuid().safeParse(ref).success) return ref;
	const projects = await client.projects.list();
	// a name is not a folder: read as one it would be looked for under wherever this process was started
	const byPath = isAbsolute(ref) ? projects.filter((candidate) => samePath(candidate.path, ref)) : [];
	let found = (byPath.length ? byPath : projects.filter((candidate) => candidate.name === ref)).map((candidate) => ({
		id: candidate.id,
		where: candidate.url ?? candidate.path,
	}));
	// the list of projects leaves the groups out
	if (!found.length) {
		const groups = await client.groups.list();
		found = groups
			.filter((group) => group.name === ref || `${group.projectName}/${group.name}` === ref)
			.map((group) => ({ id: group.id, where: `${group.projectName}/${group.name}, branch ${group.branch}` }));
	}
	if (found.length === 1 && found[0]) return found[0].id;
	throw new ApiError(
		404,
		'project_not_found',
		found.length
			? `More than one is named '${ref}': use the id, the folder, or project/group. ${found.map((one) => `${one.id} is ${one.where}`).join('; ')}`
			: `qa-gard has no project or flow group '${ref}'. add_project adds a repository by the full path of its folder; list_projects and list_groups show what there is.`,
	);
}

/** A wait that ends early when the caller gave up on the call. */
const pauseOf =
	({ sleep, signal }: ToolContext) =>
	(ms: number) =>
		sleep
			? sleep(ms)
			: new Promise<void>((done) => {
					const end = () => {
						clearTimeout(timer);
						signal?.removeEventListener('abort', end);
						done();
					};
					const timer = setTimeout(end, ms);
					signal?.addEventListener('abort', end, { once: true });
				});

/** Where a job stands after waiting up to `seconds` for it: ended, waiting on a step, or still going. */
async function follow(context: ToolContext, id: string, seconds: number): Promise<JobReport> {
	const { client, signal } = context;
	const pause = pauseOf(context);
	const until = Date.now() + seconds * 1000;
	for (;;) {
		const { job, events } = await client.jobs.get(id);
		const report = jobReport(job, events);
		if (report.finished || report.waitingOnStep || Date.now() >= until || signal?.aborted) return report;
		await pause(pollMs);
	}
}

/** Where a run of the suite stands after waiting up to `seconds` for it to end, or to be paused. */
async function followSuite(context: ToolContext, project: string, id: string, seconds: number): Promise<SuiteReport> {
	const { client, signal } = context;
	const pause = pauseOf(context);
	const until = Date.now() + seconds * 1000;
	for (;;) {
		const suite = await client.projects.suite(project, id);
		if (suite.finished || suite.paused || Date.now() >= until || signal?.aborted) {
			// asked for together: a set of fifty runs is not fifty waits one after the other
			const reports = new Map<string, JobReport>(
				await Promise.all(
					Object.entries(suite.jobs).map(async ([flow, job]) => {
						const { job: found, events } = await client.jobs.get(job);
						return [flow, jobReport(found, events)] as const;
					}),
				),
			);
			// a group's set starts by bringing its checkout up to date, before any run of it
			const before = !suite.finished && !reports.size ? suite.prepare : undefined;
			const preparing = before && !isFinal((await client.jobs.get(before)).job.status) ? before : undefined;
			return suiteReport(suite, reports, preparing);
		}
		await pause(pollMs);
	}
}

const started = (context: ToolContext, job: Job, seconds: number) => follow(context, job.id, seconds);

const flowLine = (flow: Flow) => ({
	id: flow.id,
	title: flow.title,
	goal: flow.goal,
	...(flow.role ? { role: flow.role } : {}),
	steps: flow.steps.length,
	checks: flow.checks.length,
});

const jobLine = (job: Job) => ({
	job: job.id,
	kind: job.kind,
	...(job.flowId ? { flow: job.flowId } : {}),
	...(job.variantId ? { variant: job.variantId } : {}),
	...(job.draft ? { draft: true } : {}),
	status: job.status,
	createdAt: job.createdAt,
});

const setLine = (suite: SuiteRun) => ({
	suite: suite.id,
	kind: suite.kind,
	createdAt: suite.createdAt,
	finished: suite.finished,
	...(suite.paused ? { paused: true } : {}),
	...(suite.ended ? { ended: suite.ended } : {}),
	...(suite.reason ? { reason: plain(suite.reason) } : {}),
	spent: suite.spent,
	limit: suite.limit,
});

const groupLine = (group: Group) => ({
	id: group.id,
	name: group.name,
	project: group.projectName,
	branch: group.branch,
	state: group.state,
	commit: group.commit,
	flows: group.flows,
	limit: group.limit,
	...(group.prepare ? { preparing: group.prepare } : {}),
	latestSuite: group.suite ? setLine(group.suite) : null,
});

const tool = <Shape extends z.ZodRawShape>(definition: Tool<Shape>) => definition as unknown as Tool;

export const tools: Tool[] = [
	tool({
		name: 'status',
		title: 'Status of qa-gard',
		description:
			'Whether the qa-gard server answers, who it takes this connection for, and what does the runs: `claude` (a real browser) or `demo` (no API key: nothing is really checked). Call it first when another tool fails.',
		input: {},
		readOnly: true,
		run: async (_args, { client }) => {
			const session = await client.session();
			if (session.required && !session.user) await client.status(); // refused, with what to do about it
			const { executor } = await client.status();
			return {
				server: client.url,
				executor,
				signIn: session.required ? `signed in as ${session.user?.email}` : 'off',
				...(executor === 'demo'
					? { warning: 'The server has no ANTHROPIC_API_KEY: runs are a demo, and their verdicts mean nothing.' }
					: {}),
			};
		},
	}),
	tool({
		name: 'list_projects',
		title: 'List projects',
		description:
			'The repositories qa-gard knows, each with its id, name and folder. One with a `url` is a git project: it runs nothing itself, its flow groups do (list_groups).',
		input: {},
		readOnly: true,
		run: (_args, { client }) => client.projects.list(),
	}),
	tool({
		name: 'list_groups',
		title: 'List flow groups',
		description:
			"The flow groups of git projects. A group is a checkout of a branch with flows of its own, and every tool that takes `project` takes a group. `state`: `not_ready` (nothing but run_suite works on it, which prepares it first), `idle`, `preparing`, `running` or `paused`. `latestSuite.suite` is what pause_suite, resume_suite and stop_suite take. Only an owner makes, deletes and configures groups, in qa-gard's dashboard.",
		input: {},
		readOnly: true,
		run: async (_args, { client }) => (await client.groups.list()).map(groupLine),
	}),
	tool({
		name: 'add_project',
		title: 'Add a repository',
		description:
			"Makes a repository on the server's machine a project, by the full path of its folder. Answers with the project that is already there when the folder was added before. A repository with no `.qa-gard/config.yml` needs one before anything runs: write it yourself (baseUrl, and how to start the app), as docs/guide/configuration.md of qa-gard says.",
		input: { path: z.string().min(1).describe('The full path of the repository on the machine the server runs on') },
		run: async ({ path }, { client }) => {
			try {
				return await client.projects.add(path);
			} catch (error) {
				if (!(error instanceof ApiError) || error.code !== 'project_exists') throw error;
				const existing = (await client.projects.list()).find((candidate) => samePath(candidate.path, path));
				if (!existing) throw error;
				return existing;
			}
		},
	}),
	tool({
		name: 'get_project',
		title: 'Look at a project',
		description:
			"What the `.qa-gard` folder of a project holds and what ran last: the config, the flows of the suite, the drafts (with the checks that are still guesses), the open questions of the scan, the goals of the app's users, the flows a code change may have affected, the test accounts by role (never a password), files that could not be read, the latest jobs, the flows whose verdict changed back and forth as they are now (`unstable`: one run of such a flow says little, see repeat_flow), and the latest run of the suite (`latestSuite`, also one started in the dashboard: its `suite` is what wait_for_suite, pause_suite and stop_suite take). For a flow group, also its branch, state and commit. `facts: true` adds the app model.",
		input: {
			project,
			facts: z.boolean().default(false).describe('Also the app model: every fact the scan and the exploration found'),
		},
		readOnly: true,
		run: async ({ project: ref, facts }, { client }) => {
			const id = await projectId(client, ref);
			const { project: found, files, jobs, suite, group, history } = await client.projects.get(id);
			const unstable = Object.entries(history ?? {}).flatMap(([flow, past]) => (past.unstable ? [flow] : []));
			// a list that could not be read is said as that: an empty one would read as "no role has an account"
			const accountsError: { message?: string } = {};
			const accounts = files.config
				? await client.projects.accounts(id).catch((error: unknown) => {
						accountsError.message = error instanceof Error ? error.message : String(error);
						return [];
					})
				: [];
			return {
				project: found,
				initialized: files.initialized,
				config: files.config,
				...(files.configError ? { configError: files.configError } : {}),
				flows: files.flows.map(flowLine),
				...(unstable.length ? { unstable } : {}),
				...(files.flowErrors.length ? { flowErrors: files.flowErrors } : {}),
				drafts: files.drafts.map((draft) => ({
					...flowLine(draft),
					...(draft.why ? { why: draft.why } : {}),
					guesses: guesses(draft).map((check) => check.id),
				})),
				questions: files.questions,
				goals: files.goals,
				review: files.review,
				accounts,
				...(accountsError.message ? { accountsError: accountsError.message } : {}),
				...(files.modelError ? { modelError: files.modelError } : {}),
				...(facts ? { facts: files.facts } : { factCount: files.facts.length }),
				commit: files.commit,
				latestJobs: jobs.slice(0, 15).map(jobLine),
				latestSuite: suite ? setLine(suite) : null,
				...(group ? { group: groupLine(group) } : {}),
			};
		},
	}),
	tool({
		name: 'get_flow',
		title: 'Read a flow',
		description: 'A flow of the suite or a draft, whole: its goal, steps, checks and never rules.',
		input: { project, flow: flowId },
		readOnly: true,
		run: async ({ project: ref, flow }, { client }) => {
			const { files } = await client.projects.get(await projectId(client, ref));
			const accepted = files.flows.find((candidate) => candidate.id === flow);
			const draft = files.drafts.find((candidate) => candidate.id === flow);
			if (!accepted && !draft) throw new ApiError(404, 'flow_not_found', `The project has no flow or draft '${flow}'`);
			return { ...(accepted ? { flow: accepted } : {}), ...(draft ? { draft } : {}) };
		},
	}),
	tool({
		name: 'scan',
		title: 'Scan the repository',
		description:
			'Reads the repository into an app model (`.qa-gard/knowledge`) and a list of questions it could not answer. Read-only on the code. Do this once before drafting or proposing flows, and again after large changes. Costs model calls and takes minutes.',
		input: { project, wait },
		run: async ({ project: ref, wait: seconds }, context) =>
			started(context, await context.client.projects.scan(await projectId(context.client, ref)), seconds),
	}),
	tool({
		name: 'explore',
		title: 'Explore the running app',
		description:
			'Walks the running app in a browser, corrects the app model and proposes flows as drafts. qa-gard starts the app when the config says how. It logs in by role only in a test environment. Takes minutes.',
		input: { project, wait },
		run: async ({ project: ref, wait: seconds }, context) =>
			started(context, await context.client.projects.explore(await projectId(context.client, ref)), seconds),
	}),
	tool({
		name: 'propose_flows',
		title: 'Propose flows',
		description:
			"Proposes flows from the code, as drafts, and the goals of the app's users. With `changes`, only for what changed in the code since the last scan, and it marks accepted flows the change may have affected. Needs a scan first. The drafts are in get_project afterwards.",
		input: {
			project,
			changes: z.boolean().default(false).describe('Only what changed in the code since the last scan'),
			wait,
		},
		run: async ({ project: ref, changes, wait: seconds }, context) =>
			started(context, await context.client.projects.propose(await projectId(context.client, ref), changes), seconds),
	}),
	tool({
		name: 'answer_question',
		title: 'Answer a question of the scan',
		description:
			'Answers one of the open questions of get_project, so that flows can rest on it. Only answer what the user told you or what a document of the repository states: an answer is taken as the rule the app must follow, so never guess one from how the code happens to behave.',
		input: {
			project,
			question: z
				.string()
				.regex(/^[a-z0-9][a-z0-9-]*$/)
				.describe('The id of the question'),
			answer: z.string().trim().min(1).max(4000),
		},
		run: async ({ project: ref, question, answer }, { client }) => {
			await client.projects.answer(await projectId(client, ref), question, answer);
			return { answered: question };
		},
	}),
	tool({
		name: 'draft_flow',
		title: 'Draft a flow for a goal',
		description:
			'Asks qa-gard\'s model for a flow that reaches a goal ("a customer returns a delivered order"), from the app model. Nothing is saved: look at the answer, change what is wrong, and give it to save_draft. A check marked `guess` rests on the implementation alone and may describe a bug as the rule.',
		input: {
			project,
			goal: z.string().trim().min(3).max(2000).describe('What the user is trying to do, in one sentence'),
		},
		run: async ({ project: ref, goal }, { client }) => client.projects.draft(await projectId(client, ref), goal),
	}),
	tool({
		name: 'save_draft',
		title: 'Save a draft',
		description:
			'Saves a flow as a draft (`.qa-gard/drafts/<id>.yml`): not part of the suite yet. A draft of the same id is replaced. Steps are single actions in plain words; checks say what must be true at the end, in words someone can see on the page. Mark a check `guess: true` when only the code stands behind it, and leave a `guess` that is there: a person confirms or rewords those in the dashboard, and removing the mark yourself would turn a possible bug into the rule.',
		input: {
			project,
			flow: Flow,
			goal: z.string().optional().describe('The goal the draft was made for, when it came from draft_flow'),
		},
		run: async ({ project: ref, flow, goal }, { client }) => {
			const saved = await client.projects.saveDraft(await projectId(client, ref), flow, goal);
			return { draft: saved, guesses: guesses(saved).map((check) => check.id) };
		},
	}),
	tool({
		name: 'try_draft',
		title: 'Try a draft against the app',
		description:
			"Runs a draft in a real browser. A step that cannot be done does not end the try: the job waits (`waitingOnStep`), and reword_step gives the step new words and goes on. The result says which steps were done and what each check saw. A try is not part of the suite's history.",
		input: { project, flow: flowId, device, wait },
		run: async ({ project: ref, flow, device: on, wait: seconds }, context) =>
			started(context, await context.client.projects.try(await projectId(context.client, ref), flow, on), seconds),
	}),
	tool({
		name: 'reword_step',
		title: 'Reword the step a try waits on',
		description:
			'Gives new words to the step a try of a draft is waiting on, saves them in the draft, and goes on with the try. For a step that was worded badly, not for one the app cannot do: that is a finding to report.',
		input: {
			job: jobId,
			step: z
				.string()
				.regex(/^[a-z0-9][a-z0-9-]*$/)
				.describe('The id of the step, as `waitingOnStep` gave it'),
			do: z.string().trim().min(1).max(2000).describe('The new words of the step'),
			wait,
		},
		run: async ({ job, step, do: words, wait: seconds }, context) => {
			await context.client.jobs.reword(job, step, words);
			return follow(context, job, seconds);
		},
	}),
	tool({
		name: 'accept_draft',
		title: 'Accept a draft into the suite',
		description:
			'Moves a draft to the suite (`.qa-gard/flows/<id>.yml`). Refused while any of its checks is still a guess: tell the user which, and let them confirm or reword those in the dashboard.',
		input: { project, flow: flowId },
		run: async ({ project: ref, flow }, { client }) => ({
			accepted: await client.projects.accept(await projectId(client, ref), flow),
		}),
	}),
	tool({
		name: 'reject_draft',
		title: 'Reject a draft',
		description:
			'Removes a draft, and remembers it so that it is not proposed again. Give the reason when there is one.',
		input: { project, flow: flowId, reason: z.string().trim().max(1000).optional() },
		destructive: true,
		run: async ({ project: ref, flow, reason }, { client }) => {
			await client.projects.reject(await projectId(client, ref), flow, reason);
			return { rejected: flow };
		},
	}),
	tool({
		name: 'run_flow',
		title: 'Run a flow',
		description:
			"Runs a flow of the suite in a real browser and reports the verdict: `passed` only when every check passed, `failed` when a check did not or a step could not be done. Each failed check comes with what was seen and a screenshot name for get_screenshot. Run the flows of a project one at a time: they share the app and its data. After fixing the app, run the same flow again; a flow that fails is fixed in the app's code, never by weakening its checks.",
		input: { project, flow: flowId, device, wait },
		run: async ({ project: ref, flow, device: on, wait: seconds }, context) =>
			started(context, await context.client.projects.run(await projectId(context.client, ref), flow, on), seconds),
	}),
	tool({
		name: 'repeat_flow',
		title: 'Run a flow several times over',
		description:
			'Runs one flow of the suite `times` times, one after the other, with nothing changed in between, and reports each run like run_suite, with the number of the run as `flow`. Use it when a verdict surprises you, or before trusting a new flow: runs that disagree show a flow that is `unstable`, and then the thing to fix is usually the flow (a step or a check worded loosely, data that is not the same each time), which a person does, and sometimes the app, which does not always do the same. Costs `times` runs. A set like run_suite: one at a time on an app, with the spending limit, and wait_for_suite and stop_suite take its `suite`.',
		input: {
			project,
			flow: flowId,
			times: z.number().int().min(2).max(10).default(3).describe('How many runs'),
			device,
			wait,
		},
		run: async ({ project: ref, flow, times, device: on, wait: seconds }, context) => {
			const id = await projectId(context.client, ref);
			const set = await context.client.projects.repeat(id, flow, times, on);
			const report = await followSuite(context, id, set.id, seconds);
			const verdicts = new Set(
				report.runs.map((line) => line.status).filter((status) => status === 'passed' || status === 'failed'),
			);
			return { project: id, flow, ...(report.finished ? { unstable: verdicts.size === 2 } : {}), ...report };
		},
	}),
	tool({
		name: 'run_suite',
		title: 'Run the whole suite',
		description:
			'Runs every flow of the suite, or the ones named, one after the other in a real browser, and reports each: its verdict, the checks that failed with what was seen, and the step a run could not do. Use it to see where a repository stands and, after fixes, that nothing else broke; while fixing one bug, run_flow on that flow is cheaper. A flow whose test account is missing is skipped with the reason. Stopping it with stop_suite, or one of its runs with stop_job, ends the suite, and so does the spending limit of the project, when it has one (`ended` is then `limit`). It takes minutes for each flow, so expect `finished: false` and go on with wait_for_suite. On a flow group it first brings the checkout to the tip of the branch and runs the setup (`preparing` names that job, and get_job has its log): when that fails, no flow is run.',
		input: {
			project,
			flows: z
				.array(flowId)
				.min(1)
				.optional()
				.describe('Only these flows, in this order. Left out: every flow of the suite'),
			devices: z
				.array(Device)
				.min(1)
				.optional()
				.describe(
					'The screens to run on, one after the other: `desktop` (the default) and `phone`, a narrow touch screen that imitates a mobile browser. A run on a phone is reported as `<flow>@phone`, and fails too when a page is wider than the screen. A flow whose `devices` leave a screen out is not run there',
				),
			wait,
		},
		run: async ({ project: ref, flows, devices, wait: seconds }, context) => {
			const id = await projectId(context.client, ref);
			const suite = await context.client.projects.runSuite(id, flows, devices);
			return { project: id, ...(await followSuite(context, id, suite.id, seconds)) };
		},
	}),
	tool({
		name: 'wait_for_suite',
		title: 'Wait for a run of the suite',
		description:
			'Waits for a run of the suite to end and reports it. Answers with `finished: false` and what there is so far when the time is up first, or at once while it is paused. A restart of the qa-gard server ends it as `interrupted`.',
		input: { project, suite: z.uuid().describe('The `suite` of the answer of run_suite'), wait },
		readOnly: true,
		run: async ({ project: ref, suite, wait: seconds }, context) => {
			const id = await projectId(context.client, ref);
			return { project: id, ...(await followSuite(context, id, suite, seconds)) };
		},
	}),
	tool({
		name: 'pause_suite',
		title: 'Pause a run of the suite',
		description:
			'Pauses a run of the suite, or of the break attempts on a flow: the run that is going pauses after its current step, and no next one starts. It keeps the app until resume_suite or stop_suite.',
		input: { project, suite: z.uuid().describe('The `suite` of the answer of run_suite or run_breaks') },
		idempotent: true,
		run: async ({ project: ref, suite }, context) => {
			const id = await projectId(context.client, ref);
			await context.client.projects.pauseSuite(id, suite);
			return { project: id, ...(await followSuite(context, id, suite, 0)) };
		},
	}),
	tool({
		name: 'resume_suite',
		title: 'Resume a run of the suite',
		description: 'Lets a paused run of the suite go on, and waits for it like wait_for_suite.',
		input: { project, suite: z.uuid().describe('The `suite` of the answer of run_suite or run_breaks'), wait },
		run: async ({ project: ref, suite, wait: seconds }, context) => {
			const id = await projectId(context.client, ref);
			await context.client.projects.resumeSuite(id, suite);
			return { project: id, ...(await followSuite(context, id, suite, seconds)) };
		},
	}),
	tool({
		name: 'stop_suite',
		title: 'Stop a run of the suite',
		description:
			'Stops a run of the suite, or of the break attempts on a flow: the run that is going ends as `stopped`, with no verdict, and no next one starts.',
		input: { project, suite: z.uuid().describe('The `suite` of the answer of run_suite or run_breaks') },
		idempotent: true,
		run: async ({ project: ref, suite }, context) => {
			const id = await projectId(context.client, ref);
			await context.client.projects.stopSuite(id, suite);
			return { project: id, ...(await followSuite(context, id, suite, 0)) };
		},
	}),
	tool({
		name: 'get_job',
		title: 'Look at a job',
		description:
			'Where a job stands or what it came to: status, steps, checks with their evidence, the last log lines, cost.',
		input: { job: jobId },
		readOnly: true,
		run: ({ job }, context) => follow(context, job, 0),
	}),
	tool({
		name: 'wait_for_job',
		title: 'Wait for a job',
		description:
			'Waits for a job to end, or for a try to stop at a step that needs new words, and reports it. Answers with `finished: false` when the time is up first: call it again.',
		input: { job: jobId, wait },
		readOnly: true,
		run: ({ job, wait: seconds }, context) => follow(context, job, seconds),
	}),
	tool({
		name: 'stop_job',
		title: 'Stop a job',
		description: 'Stops a job that is running or waiting. It ends as `stopped`, with no verdict.',
		input: { job: jobId },
		idempotent: true,
		run: async ({ job }, context) => {
			await context.client.jobs.stop(job);
			return follow(context, job, 10);
		},
	}),
	tool({
		name: 'pause_job',
		title: 'Pause a job',
		description:
			'Pauses a run after its current step. It keeps its browser and the app until resume_job or stop_job. For a run of the suite use pause_suite: pausing one of its runs holds the whole set.',
		input: { job: jobId },
		idempotent: true,
		run: async ({ job }, context) => {
			await context.client.jobs.pause(job);
			return follow(context, job, 0);
		},
	}),
	tool({
		name: 'resume_job',
		title: 'Resume a job',
		description: 'Lets a paused job go on, and waits for it like wait_for_job.',
		input: { job: jobId, wait },
		run: async ({ job, wait: seconds }, context) => {
			await context.client.jobs.resume(job);
			return follow(context, job, seconds);
		},
	}),
	tool({
		name: 'update_group',
		title: 'Update a flow group',
		description:
			'Brings the checkout of a flow group to the tip of its branch and runs its setup command, as a job. A run of the group does this by itself when the branch moved; call it to see what the update says, or after the setup command changed.',
		input: {
			group: project.describe('The flow group: its id, `project/group`, or its name when no other has it'),
			wait,
		},
		run: async ({ group, wait: seconds }, context) =>
			started(context, await context.client.groups.update(await projectId(context.client, group)), seconds),
	}),
	tool({
		name: 'get_spend',
		title: 'See what a project has cost',
		description:
			"What the project's calls to a model cost, in US dollars: in all, today, and by day. A git project counts its flow groups in. `null` where a model was used whose price qa-gard does not know.",
		input: { project },
		readOnly: true,
		run: async ({ project: ref }, { client }) => client.projects.spend(await projectId(client, ref)),
	}),
	tool({
		name: 'get_screenshot',
		title: 'See a screenshot of a job',
		description: 'A screenshot a job kept as evidence, by the name a step or a check of its report gave.',
		input: {
			job: jobId,
			file: z
				.string()
				.regex(/^[a-z0-9][a-z0-9-]*\.jpg$/)
				.describe('The `screenshot` of a step or a check'),
		},
		readOnly: true,
		run: async ({ job, file }, { client }): Promise<Image> => ({
			...(await client.jobs.screenshot(job, file)),
		}),
	}),
	tool({
		name: 'get_breaks',
		title: 'Look at the break attempts on a flow',
		description:
			'The break attempts on a flow (wrong input, steps out of order, a double submit, a failing request and so on): each variant, the table of strategy by step with what held and what broke, and the last run of each variant.',
		input: { project, flow: flowId },
		readOnly: true,
		run: async ({ project: ref, flow }, { client }) => {
			const table = await client.projects.breaks(await projectId(client, ref), flow);
			return {
				flow: table.flow.id,
				variants: table.breaks?.variants ?? [],
				skipped: table.breaks?.skipped ?? [],
				// a cell with nothing to try and nothing tried says nothing
				cells: table.cells.filter((cell) => cell.state !== 'none' && cell.state !== 'na'),
				untried: table.cells.filter((cell) => cell.state === 'none').length,
				last: table.last,
			};
		},
	}),
	tool({
		name: 'write_breaks',
		title: 'Write break attempts for a flow',
		description:
			"Has qa-gard's model write break attempts for the cells of the strategy table that have none, into `.qa-gard/flows/<id>.breaks.yml`. They are in get_breaks afterwards.",
		input: { project, flow: flowId, wait },
		run: async ({ project: ref, flow, wait: seconds }, context) =>
			started(context, await context.client.projects.writeBreaks(await projectId(context.client, ref), flow), seconds),
	}),
	tool({
		name: 'run_break',
		title: 'Run one break attempt',
		description:
			'Runs one break attempt on a flow. Only against a test environment (`environment: test` in the config). The `outcome` is `held` (the app held up), `broke` (a check, a never rule or a generic check failed: a bug to fix) or `stuck` (the attempt could not be carried out, which says nothing about the app).',
		input: { project, flow: flowId, variant: flowId.describe('The id of the variant, from get_breaks'), device, wait },
		destructive: true,
		run: async ({ project: ref, flow, variant, device: on, wait: seconds }, context) =>
			started(
				context,
				await context.client.projects.runVariant(await projectId(context.client, ref), flow, variant, on),
				seconds,
			),
	}),
	tool({
		name: 'run_breaks',
		title: 'Run every break attempt on a flow',
		description:
			'Runs all break attempts on a flow, one after the other, and reports each like run_suite, with the id of the attempt as `flow` and its `outcome`: `held`, `broke`, or `stuck` when it could not be carried out, which is no verdict on the app. When not all ended within `wait`, call wait_for_suite with the `suite` of the answer; get_breaks has the table. Refused while another set of runs works on the same app.',
		input: { project, flow: flowId, device, wait },
		destructive: true,
		run: async ({ project: ref, flow, device: on, wait: seconds }, context) => {
			const id = await projectId(context.client, ref);
			const { started: count, set } = await context.client.projects.runBreaks(id, flow, on);
			return { project: id, started: count, ...(set ? await followSuite(context, id, set, seconds) : {}) };
		},
	}),
	tool({
		name: 'hunt',
		title: 'Hunt for bugs around a flow',
		description:
			"Lets qa-gard's model look for bugs around a flow with no script, within a budget of turns. Only against a test environment. Its findings are in the log of the report. Costs more than a run.",
		input: {
			project,
			flow: flowId,
			turns: z.number().int().min(5).max(120).default(40).describe('The budget: how many actions the hunt may take'),
			wait,
		},
		destructive: true,
		run: async ({ project: ref, flow, turns, wait: seconds }, context) =>
			started(context, await context.client.projects.hunt(await projectId(context.client, ref), flow, turns), seconds),
	}),
	tool({
		name: 'hunt_app',
		title: 'Hunt for bugs in the whole app',
		description:
			"Lets qa-gard's model look for bugs anywhere in the app, with no flow to start from, within a budget of turns: above all where no flow goes. As a visitor, or as `role` when that role has a test account. Only against a test environment. Each finding is saved as a draft, a flow whose checks fail until the bug is fixed: read it with get_flow, try it with try_draft, and leave accepting it to a person. Costs more than a run.",
		input: {
			project,
			role: z
				.string()
				.min(1)
				.optional()
				.describe('The role to look as, one the config logs in for. A visitor when left out'),
			turns: z.number().int().min(5).max(120).default(40).describe('The budget: how many actions the hunt may take'),
			wait,
		},
		destructive: true,
		run: async ({ project: ref, role, turns, wait: seconds }, context) =>
			started(
				context,
				await context.client.projects.huntApp(await projectId(context.client, ref), turns, role),
				seconds,
			),
	}),
];
