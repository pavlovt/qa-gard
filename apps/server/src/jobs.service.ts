import { randomUUID } from 'node:crypto';
import {
	coverage,
	type AttemptOutcome,
	CodedError,
	type Executor,
	factLines,
	isTestEnvironment,
	variantFlow,
	type Flow,
	isFinal,
	type Job,
	type JobEvent,
	type JobEventData,
	type JobStatus,
	type SuiteRun,
	loginRoles,
	message,
	Models,
	type Project,
	type ProjectConfig,
	type ProjectFiles,
	RunControl,
	runFlow,
	runTask,
	type Step,
	totalCost,
	type Usage,
} from '@qa-gard/core';
import { AppPool, type AppStart, appStart } from '@qa-gard/core/app';
import { inboxes } from '@qa-gard/core/inbox';
import { HttpException, Injectable, inject, type OnApplicationBootstrap, type OnApplicationShutdown } from 'hinojs';
import { Database } from './db.js';
import { AccountService } from './accounts.service.js';
import { Agents, Executors } from './executors.js';
import { badRequest, conflict, notFound } from './problems.js';
import { ProjectService } from './projects.service.js';

type Row = {
	id: string;
	kind: Job['kind'];
	project_id: string;
	flow_id: string | null;
	status: JobStatus;
	executor: string;
	created_at: string;
	finished_at: string | null;
	flow: string | null;
	draft: number;
	variant_id: string | null;
};
/** How many runs of the suite are remembered. */
const keptSuites = 50;

const fromRow = (row: Row): Job => ({
	id: row.id,
	kind: row.kind,
	projectId: row.project_id,
	flowId: row.flow_id,
	status: row.status,
	executor: row.executor,
	createdAt: row.created_at,
	finishedAt: row.finished_at,
	flow: row.flow ? (JSON.parse(row.flow) as Flow) : null,
	draft: row.draft === 1,
	variantId: row.variant_id,
});

/** A job that is running in this process. */
type Live = {
	control: RunControl;
	seq: number;
	listeners: Set<() => void>;
	done: Promise<unknown>;
	emit: (event: JobEventData) => void;
	/** A try of a draft whose step could not be done, waiting to be told what to try in its place. */
	waiting?: { step: Step; go: (next: Step) => void };
};

/** What must be up while a job uses the app in a browser: the app itself, and the inbox it sends its mail to. */
type Needs = { app: AppStart | null; inbox: number | null };
const needsOf = (config: ProjectConfig, project: Project): Needs => ({
	app: appStart(config, project.path),
	inbox: config.login?.inbox?.port ?? null,
});
/** What a run needs: nothing for the demo executor, which opens no browser. */
const runNeeds = (executor: Executor, config: ProjectConfig, project: Project) =>
	executor.name === 'demo' ? null : needsOf(config, project);

/**
 * Starts jobs, records what happens in them, and lets a client follow and control one.
 * Events are stored as they happen, so a job can be read after it ended and after a restart.
 */
@Injectable()
export class JobService implements OnApplicationBootstrap, OnApplicationShutdown {
	private sql = inject(Database).sql;
	private projects = inject(ProjectService);
	private executors = inject(Executors);
	private agents = inject(Agents);
	private accounts = inject(AccountService);
	private live = new Map<string, Live>();
	// PORT is where qa-gard itself listens: an app that took it from here would ask for the same
	private apps = new AppPool({ drop: ['PORT'] });
	private closing = false;
	/** The runs of the suite, newest last. Only the last ones are kept: each is small, and none is needed for long. */
	private suites = new Map<string, SuiteRun>();

	/** A job that a previous process left unfinished has no browser any more: it cannot go on. */
	onApplicationBootstrap() {
		const left = this.sql.prepare("select * from jobs where status in ('queued', 'running', 'paused')").all() as Row[];
		for (const row of left) {
			const last = this.sql.prepare('select max(seq) as seq from job_events where job_id = ?').get(row.id) as {
				seq: number | null;
			};
			this.record(row.id, (last.seq ?? 0) + 1, {
				type: 'status',
				status: 'error',
				reason: message('server_restarted'),
			});
		}
	}

	async onApplicationShutdown() {
		this.closing = true;
		for (const job of this.live.values()) job.control.stop();
		await Promise.all([...this.live.values()].map((job) => job.done));
		await this.apps.close();
	}

	list(projectId: string, limit = 50): Job[] {
		const rows = this.sql
			.prepare('select * from jobs where project_id = ? order by created_at desc limit ?')
			.all(projectId, limit) as Row[];
		return rows.map(fromRow);
	}

	get(id: string): Job {
		const row = this.sql.prepare('select * from jobs where id = ?').get(id) as Row | undefined;
		if (!row) throw notFound('job_not_found', `No job with id ${id}`, { id });
		return fromRow(row);
	}

	events(jobId: string, after = 0): JobEvent[] {
		const rows = this.sql
			.prepare('select seq, at, data from job_events where job_id = ? and seq > ? order by seq')
			.all(jobId, after) as { seq: number; at: string; data: string }[];
		return rows.map((row) => ({ ...(JSON.parse(row.data) as JobEventData), seq: row.seq, at: row.at }));
	}

	/** Starts a run of a flow and returns at once; the run goes on in the background. */
	startRun(projectId: string, flowId: string): Job {
		const project = this.projects.get(projectId);
		const files = this.projects.files(project);
		const config = this.config(project, files);
		const flow = files.flows.find((f) => f.id === flowId);
		if (!flow)
			throw notFound('flow_not_found', `${project.name} has no flow '${flowId}'`, {
				project: project.name,
				flow: flowId,
			});

		const login = this.accounts.login(project, config, flow.role);
		return this.start('run', projectId, { flow }, (id, emit) => {
			const executor = this.executors.create({ jobId: id, config, knowledge: factLines(files.facts), emit });
			return {
				executor: executor.name,
				needs: runNeeds(executor, config, project),
				work: (control) => runFlow({ flow, executor, baseUrl: config.baseUrl, control, emit, login }),
			};
		});
	}

	/**
	 * Starts a try of a draft. It runs like a flow, except that a step that cannot be done
	 * does not end it: the run waits, with the browser as it is, for the step to be reworded
	 * (`reword`), tried again as it is (`resume`), or for a stop.
	 */
	startTry(projectId: string, draftId: string): Job {
		const project = this.projects.get(projectId);
		const files = this.projects.files(project);
		const config = this.config(project, files);
		const flow = files.drafts.find((f) => f.id === draftId);
		if (!flow) throw notFound('draft_not_found', `${project.name} has no draft '${draftId}'`, { flow: draftId });

		const login = this.accounts.login(project, config, flow.role);
		return this.start('run', projectId, { flow, draft: true }, (id, emit, live) => {
			const executor = this.executors.create({ jobId: id, config, knowledge: factLines(files.facts), emit });
			return {
				executor: executor.name,
				needs: runNeeds(executor, config, project),
				work: (control) =>
					runFlow({
						flow,
						executor,
						baseUrl: config.baseUrl,
						control,
						emit,
						login,
						retry: (step) =>
							new Promise((resolve) => {
								emit({ type: 'status', status: 'paused', reason: message('step_waiting', { step: step.id }) });
								live.waiting = {
									step,
									go: (next) => {
										delete live.waiting;
										emit({ type: 'status', status: 'running' });
										resolve(next);
									},
								};
							}),
					}),
			};
		});
	}

	/** Gives a try that waits on a failed step new words for it, and lets it go on. The draft's file gets them too. */
	reword(id: string, stepId: string, text: string) {
		const live = this.running(id);
		const job = this.get(id);
		if (live.waiting?.step.id !== stepId || !job.flow) {
			throw conflict('step_not_waiting', `Job ${id} is not waiting for step '${stepId}'`, { step: stepId });
		}
		const step = { ...live.waiting.step, do: text };
		const flow = { ...job.flow, steps: job.flow.steps.map((s) => (s.id === stepId ? step : s)) };
		this.sql.prepare('update jobs set flow = ? where id = ?').run(JSON.stringify(flow), id);
		this.projects.rewordDraft(this.projects.get(job.projectId), flow.id, stepId, text);
		live.emit({ type: 'log', message: message('step_reworded', { step: stepId, text }) });
		live.waiting.go(step);
	}

	/** The flow of the suite with this id, or a refusal. */
	private flow(project: Project, files: ProjectFiles, flowId: string): Flow {
		const flow = files.flows.find((f) => f.id === flowId);
		if (!flow)
			throw notFound('flow_not_found', `${project.name} has no flow '${flowId}'`, {
				project: project.name,
				flow: flowId,
			});
		return flow;
	}

	/** Starts the job that writes break attempts on a flow: variants for the cells of the strategy table. */
	startBreaks(projectId: string, flowId: string): Job {
		const project = this.projects.get(projectId);
		const files = this.projects.files(project);
		const flow = this.flow(project, files, flowId);
		const existing = this.projects.breaks(project, flowId);
		this.needModel();
		const model = files.config?.models.draft ?? Models.parse({}).draft;
		return this.start('breaks', projectId, { flow }, (_id, emit) => ({
			executor: model,
			work: (control) =>
				runTask(control, emit, async (task) => {
					const breaks = await this.agents.breaks(
						{
							flow,
							facts: files.facts,
							existing,
							language: files.config?.language ?? 'en',
							model,
							onUsage: (usage) => emit({ type: 'usage', ...usage }),
						},
						task,
					);
					this.projects.saveBreaks(project, breaks);
				}),
		}));
	}

	/**
	 * Starts free exploration for bugs around a flow, with a budget of turns. What it finds
	 * is saved as break attempts. Like them, it is refused outside a test environment.
	 */
	startHunt(projectId: string, flowId: string, turns: number): Job {
		const project = this.projects.get(projectId);
		const files = this.projects.files(project);
		const config = this.config(project, files);
		const flow = this.flow(project, files, flowId);
		if (!isTestEnvironment(config)) {
			throw badRequest('not_test_environment', `${config.baseUrl} is not marked as a test environment`, {
				url: config.baseUrl,
			});
		}
		this.needModel();
		const login = this.accounts.login(project, config, flow.role);
		return this.start('hunt', projectId, { flow }, (_id, emit) => ({
			executor: config.models.steps,
			needs: needsOf(config, project),
			work: (control) =>
				runTask(control, emit, async (task) => {
					const found = await this.agents.hunt(
						{
							baseUrl: config.baseUrl,
							flow,
							login,
							facts: files.facts,
							existing: this.projects.breaks(project, flowId)?.variants ?? [],
							model: config.models.steps,
							language: config.language,
							maxTurns: turns,
							onUsage: (usage) => emit({ type: 'usage', ...usage }),
						},
						task,
					);
					// read again: the file may have changed while the hunt ran
					const breaks = this.projects.breaks(project, flowId) ?? { flow: flowId, variants: [], skipped: [] };
					const taken = new Set(breaks.variants.map((variant) => variant.id));
					const fresh = found.findings.filter((variant) => !taken.has(variant.id));
					if (fresh.length) this.projects.saveBreaks(project, { ...breaks, variants: [...breaks.variants, ...fresh] });
					if (found.summary) emit({ type: 'log', message: message('model_said', { text: found.summary }) });
				}),
		}));
	}

	/**
	 * Starts a break attempt: a run of one variant. It passes when the app held up. Break
	 * attempts are destructive, so they are refused outside a test environment.
	 */
	startVariant(projectId: string, flowId: string, variantId: string): Job {
		const project = this.projects.get(projectId);
		const files = this.projects.files(project);
		const config = this.config(project, files);
		const base = this.flow(project, files, flowId);
		const variant = this.projects.breaks(project, flowId)?.variants.find((v) => v.id === variantId);
		if (!variant) {
			throw notFound('variant_not_found', `The flow '${flowId}' has no break attempt '${variantId}'`, {
				variant: variantId,
			});
		}
		if (!isTestEnvironment(config)) {
			throw badRequest('not_test_environment', `${config.baseUrl} is not marked as a test environment`, {
				url: config.baseUrl,
			});
		}
		const flow = variantFlow(base, variant);
		const login = this.accounts.login(project, config, flow.role);
		return this.start('run', projectId, { flow, variantId }, (id, emit) => {
			const executor = this.executors.create({ jobId: id, config, knowledge: factLines(files.facts), emit });
			return {
				executor: executor.name,
				needs: runNeeds(executor, config, project),
				work: (control) =>
					runFlow({ flow, executor, baseUrl: config.baseUrl, control, emit, faults: variant.faults, login }),
			};
		});
	}

	/** Starts every break attempt on a flow, one after the other, and returns how many there are. */
	startVariants(projectId: string, flowId: string) {
		const project = this.projects.get(projectId);
		const variants = this.projects.breaks(project, flowId)?.variants ?? [];
		// the first is started here, so that what stands in the way is said at once
		const [first, ...rest] = variants;
		if (!first) return { started: 0, first: null };
		const job = this.startVariant(projectId, flowId, first.id);
		void (async () => {
			await this.live.get(job.id)?.done;
			for (const variant of rest) {
				if (this.closing) return;
				try {
					await this.live.get(this.startVariant(projectId, flowId, variant.id).id)?.done;
				} catch {
					// the flow or the variant is gone since: the rest still runs
				}
			}
		})();
		return { started: variants.length, first: job };
	}

	/**
	 * Starts a run of the suite: the flows of the project, or the ones named, one after the
	 * other, because they share the app and its data. What stands in the way of all of them
	 * (no config, a flow that does not exist) is refused at once; what stands in the way of
	 * one, such as a missing test account, skips that one. Stopping a run ends the suite.
	 */
	startSuite(projectId: string, flowIds?: string[]): SuiteRun {
		const project = this.projects.get(projectId);
		const files = this.projects.files(project);
		this.config(project, files);
		const flows = flowIds?.length ? [...new Set(flowIds)] : files.flows.map((flow) => flow.id);
		for (const id of flows) this.flow(project, files, id);

		const suite: SuiteRun = { id: randomUUID(), projectId, flows, jobs: {}, skipped: {}, finished: false };
		this.suites.set(suite.id, suite);
		for (const old of [...this.suites.keys()].slice(0, -keptSuites)) this.suites.delete(old);
		// up to its first wait this runs here, so the answer already has the first job
		void (async () => {
			for (const id of flows) {
				if (this.closing) break;
				let job: Job;
				try {
					job = this.startRun(projectId, id);
				} catch (error) {
					suite.skipped[id] =
						error instanceof HttpException
							? (error.detail ?? error.message)
							: error instanceof Error
								? error.message
								: String(error);
					continue;
				}
				suite.jobs[id] = job.id;
				await this.live.get(job.id)?.done;
				if (this.get(job.id).status === 'stopped') break;
			}
			suite.finished = true;
		})();
		return suite;
	}

	/** A run of the suite that this process started. */
	suite(projectId: string, suiteId: string): SuiteRun {
		const suite = this.suites.get(suiteId);
		if (suite?.projectId !== projectId) {
			throw notFound('suite_not_found', `No run of the suite with id ${suiteId}: the server may have restarted since`, {
				id: suiteId,
			});
		}
		return suite;
	}

	/** Where the break attempts on a flow stand: the table of cells, and the last run of each variant. */
	coverage(projectId: string, flowId: string) {
		const project = this.projects.get(projectId);
		const flow = this.flow(project, this.projects.files(project), flowId);
		const breaks = this.projects.breaks(project, flowId);
		const rows = this.sql
			.prepare(
				'select variant_id, id, status, flow from jobs where project_id = ? and flow_id = ? and variant_id is not null order by created_at',
			)
			.all(projectId, flowId) as { variant_id: string; id: string; status: JobStatus; flow: string | null }[];
		// a run counts only while the attempt is as it was run: an edited attempt, or a changed never rule, has no result yet
		const current = new Map(
			(breaks?.variants ?? []).map((variant) => [variant.id, JSON.stringify(variantFlow(flow, variant))]),
		);
		const same = (row: { variant_id: string; flow: string | null }) =>
			row.flow != null && JSON.stringify(JSON.parse(row.flow)) === current.get(row.variant_id);
		// a run that failed without a failed check stopped at a step: the attempt was not carried out
		const brokeACheck = this.sql.prepare(
			"select 1 from job_events where job_id = ? and json_extract(data, '$.type') = 'check' and json_extract(data, '$.passed') = 0 limit 1",
		);
		const outcome = (row: { id: string; status: JobStatus }): AttemptOutcome | null =>
			row.status === 'passed' ? 'held' : row.status !== 'failed' ? null : brokeACheck.get(row.id) ? 'broke' : 'stuck';
		// later rows replace earlier ones: what is left is the last run of each variant
		const last: Record<string, { jobId: string; status: JobStatus; outcome: AttemptOutcome | null }> = {};
		for (const row of rows) {
			if (same(row)) last[row.variant_id] = { jobId: row.id, status: row.status, outcome: outcome(row) };
		}
		const outcomes = Object.fromEntries(Object.entries(last).map(([id, run]) => [id, run.outcome ?? undefined]));
		return { flow, breaks, last, cells: coverage(flow, breaks, outcomes) };
	}

	/** Drafts a flow from a goal a person typed. Nothing is saved: the draft goes to the editor. */
	async draft(projectId: string, goal: string, signal: AbortSignal) {
		const project = this.projects.get(projectId);
		const files = this.projects.files(project);
		this.needModel();
		const model = files.config?.models.draft ?? Models.parse({}).draft;
		const usage: Usage[] = [];
		const flow = await this.agents.draft(
			{
				goal,
				facts: files.facts,
				flows: [...files.flows, ...files.drafts],
				language: files.config?.language ?? 'en',
				model,
				onUsage: (used) => usage.push(used),
			},
			{ signal, emit: () => {}, checkpoint: async () => {} },
		);
		return { flow, cost: totalCost(usage) };
	}

	/**
	 * Starts a proposal of flows: the goals of the app's users and drafts for the ones no flow
	 * covers, or, with `changes`, drafts for what changed in the code since the last scan and
	 * the accepted flows that change may have affected.
	 */
	startPropose(projectId: string, changes: boolean): Job {
		const project = this.projects.get(projectId);
		const files = this.projects.files(project);
		this.needModel();
		const changed = changes ? this.projects.changes(project) : undefined;
		const model = files.config?.models.scan ?? Models.parse({}).scan;
		return this.start('propose', projectId, {}, (_id, emit) => ({
			executor: model,
			work: (control) =>
				runTask(control, emit, async (task) => {
					const found = await this.agents.propose(
						{
							root: project.path,
							facts: files.facts,
							flows: [...files.flows, ...files.drafts],
							goals: files.goals,
							rejected: this.projects.rejected(project),
							...(changed === undefined ? {} : { changes: changed }),
							language: files.config?.language ?? 'en',
							model,
							onUsage: (usage) => emit({ type: 'usage', ...usage }),
						},
						task,
					);
					this.projects.saveProposal(project, found, changes);
					if (found.summary) emit({ type: 'log', message: found.summary });
				}),
		}));
	}

	/** Starts a scan of the repository. When it ends well, the app model and the questions are in `.qa-gard`. */
	startScan(projectId: string): Job {
		const project = this.projects.get(projectId);
		const files = this.projects.files(project);
		this.needModel();
		const model = files.config?.models.scan ?? Models.parse({}).scan;
		return this.start('scan', projectId, {}, (_id, emit) => ({
			executor: model,
			work: (control) =>
				runTask(control, emit, async (task) => {
					const found = await this.agents.scan(
						{
							root: project.path,
							model,
							language: files.config?.language ?? 'en',
							onUsage: (usage) => emit({ type: 'usage', ...usage }),
						},
						task,
					);
					this.projects.saveScan(project, found);
				}),
		}));
	}

	/**
	 * Starts an exploration of the running app: it corrects the app model and proposes flows.
	 * After the visitor's walk it walks as every role that has a test account. A model that is
	 * logged in can do real damage, so that part is left out outside a test environment.
	 */
	startExplore(projectId: string): Job {
		const project = this.projects.get(projectId);
		const files = this.projects.files(project);
		const config = this.config(project, files);
		this.needModel();
		const { logins, missing } = this.accounts.logins(project, config);
		const safe = isTestEnvironment(config);
		const roles = loginRoles(config);
		return this.start('explore', projectId, {}, (_id, emit) => ({
			executor: config.models.steps,
			needs: needsOf(config, project),
			work: (control) =>
				runTask(control, emit, async (task) => {
					if (roles.length && !safe) {
						const params = { roles: roles.join(', '), url: config.baseUrl };
						emit({ type: 'log', message: message('explore_needs_test_environment', params) });
					} else {
						for (const role of missing) emit({ type: 'log', message: message('explore_no_account', { role }) });
					}
					const found = await this.agents.explore(
						{
							baseUrl: config.baseUrl,
							facts: files.facts,
							flowIds: [...files.flows, ...files.drafts].map((flow) => flow.id),
							logins: safe ? logins : [],
							model: config.models.steps,
							language: config.language,
							onUsage: (usage) => emit({ type: 'usage', ...usage }),
						},
						task,
					);
					this.projects.saveExploration(project, found);
					if (found.summary) emit({ type: 'log', message: found.summary });
				}),
		}));
	}

	/** The project's config, or a refusal that says what is missing. */
	private config(project: Project, files: ProjectFiles): ProjectConfig {
		if (files.config) return files.config;
		throw files.configError
			? badRequest('config_invalid', files.configError, { detail: files.configError })
			: badRequest('config_missing', `${project.name} has no .qa-gard/config.yml yet`, { project: project.name });
	}

	private needModel() {
		if (!this.agents.available) throw badRequest('no_api_key', 'The server has no Claude API key (ANTHROPIC_API_KEY)');
	}

	/**
	 * Records a new job and starts its work in the background. `begin` gets the job's id and
	 * the way to report events, and says what does the work and how.
	 */
	private start(
		kind: Job['kind'],
		projectId: string,
		of: { flow?: Flow; draft?: boolean; variantId?: string },
		begin: (
			id: string,
			emit: (event: JobEventData) => void,
			live: Live,
		) => { executor: string; needs?: Needs | null; work: (control: RunControl) => Promise<JobStatus> },
	): Job {
		const id = randomUUID();
		const control = new RunControl();
		const emit = (event: JobEventData) => {
			this.record(id, ++live.seq, event);
			for (const wake of live.listeners) wake();
		};
		const live: Live = { control, seq: 0, listeners: new Set(), done: Promise.resolve(), emit };
		const { executor, needs, work } = begin(id, emit, live);
		const job: Job = {
			id,
			kind,
			projectId,
			flowId: of.flow?.id ?? null,
			flow: of.flow ?? null,
			draft: of.draft === true,
			variantId: of.variantId ?? null,
			status: 'queued',
			executor,
			createdAt: new Date().toISOString(),
			finishedAt: null,
		};
		this.sql
			.prepare(
				'insert into jobs (id, kind, project_id, flow_id, status, executor, created_at, flow, draft, variant_id) values (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
			)
			.run(
				job.id,
				job.kind,
				job.projectId,
				job.flowId,
				job.status,
				job.executor,
				job.createdAt,
				job.flow ? JSON.stringify(job.flow) : null,
				job.draft ? 1 : 0,
				job.variantId,
			);

		this.live.set(job.id, live);
		live.done = (needs ? this.withNeeds(needs, control, emit, () => work(control)) : work(control)).finally(() => {
			this.live.delete(job.id);
			for (const wake of live.listeners) wake();
		});
		return job;
	}

	/**
	 * Does the work with the app up: starts it when nothing answers, and lets go of it
	 * afterwards. The inbox comes first, and stays for the whole job: an app may look for its
	 * mail server when it starts, and may send mail at any step.
	 */
	private async withNeeds(
		{ app, inbox }: Needs,
		control: RunControl,
		emit: (event: JobEventData) => void,
		work: () => Promise<JobStatus>,
	): Promise<JobStatus> {
		const held: (() => Promise<void>)[] = [];
		const release = async () => {
			for (const free of held.splice(0).reverse()) await free();
		};
		try {
			if (inbox) held.push(await inboxes.hold(inbox, control.signal));
			if (app) {
				const free = await this.apps.use(app, {
					signal: control.signal,
					onStarting: () => {
						emit({ type: 'status', status: 'running' });
						emit({ type: 'log', message: message('app_starting', { command: app.command }) });
					},
					onReady: () => emit({ type: 'log', message: message('app_ready', { url: app.url }) }),
				});
				held.push(free);
			}
		} catch (error) {
			await release();
			const status = control.stopped ? 'stopped' : 'error';
			const reason =
				error instanceof CodedError
					? error.asMessage
					: message('unexpected', { detail: error instanceof Error ? error.message : String(error) });
			emit({ type: 'status', status, ...(status === 'error' ? { reason } : {}) });
			return status;
		}
		try {
			return await work();
		} finally {
			await release();
		}
	}

	pause(id: string) {
		this.running(id).control.pause();
	}

	/** Lets a paused job go on. A try that waits on a failed step tries that step again as it is. */
	resume(id: string) {
		const live = this.running(id);
		if (live.waiting) live.waiting.go(live.waiting.step);
		else live.control.resume();
	}

	stop(id: string) {
		this.running(id).control.stop();
	}

	/**
	 * The events of a job after `after`, then each new one as it happens. It ends when the
	 * job has ended and everything was delivered, or when `signal` aborts.
	 */
	async *follow(id: string, after: number, signal: AbortSignal): AsyncGenerator<JobEvent> {
		this.get(id);
		let seen = after;
		while (!signal.aborted) {
			const live = this.live.get(id);
			// subscribe before reading, so that an event between the two is not missed
			let wake = () => {};
			const woken = new Promise<void>((resolve) => {
				wake = resolve;
			});
			live?.listeners.add(wake);
			signal.addEventListener('abort', wake, { once: true });
			try {
				const events = this.events(id, seen);
				for (const event of events) {
					seen = event.seq;
					yield event;
				}
				if (!live) return;
				if (events.length === 0) await woken;
			} finally {
				live?.listeners.delete(wake);
				signal.removeEventListener('abort', wake);
			}
		}
	}

	private running(id: string): Live {
		const live = this.live.get(id);
		if (!live)
			throw conflict('job_not_running', `Job ${id} is ${this.get(id).status}: it is not running`, {
				status: this.get(id).status,
			});
		return live;
	}

	private record(jobId: string, seq: number, event: JobEventData) {
		const at = new Date().toISOString();
		this.sql
			.prepare('insert into job_events (job_id, seq, at, data) values (?, ?, ?, ?)')
			.run(jobId, seq, at, JSON.stringify(event));
		if (event.type === 'status') {
			this.sql
				.prepare('update jobs set status = ?, finished_at = ? where id = ?')
				.run(event.status, isFinal(event.status) ? at : null, jobId);
		}
	}
}
