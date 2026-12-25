import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import { rm } from 'node:fs/promises';
import {
	coverage,
	costOf,
	type AttemptOutcome,
	CodedError,
	type Device,
	entriesOf,
	entryOf,
	splitEntry,
	type Executor,
	factLines,
	isTestEnvironment,
	KeptSessions,
	layout,
	variantFlow,
	type Flow,
	type FlowHistory,
	flipFlops,
	historyLength,
	type Group,
	isFinal,
	type Job,
	type JobEvent,
	type JobEventData,
	type JobStatus,
	type Spend,
	type SuiteEnd,
	type SuiteRun,
	loginRoles,
	type Message,
	message,
	Models,
	type Project,
	type ProjectConfig,
	type ProjectFiles,
	RunControl,
	type Text,
	runFlow,
	runTask,
	type Step,
	totalCost,
	unpricedModel,
	type Usage,
} from '@qa-gard/core';
import { AppPool, type AppStart, appStart, type Reset, resetOf, runReset } from '@qa-gard/core/app';
import { inboxes } from '@qa-gard/core/inbox';
import { HttpException, Injectable, inject, type OnApplicationBootstrap, type OnApplicationShutdown } from 'hinojs';
import { AutomationService, Clock } from './automation.service.js';
import { Env } from './env.js';
import { Database } from './db.js';
import { AccountService } from './accounts.service.js';
import { Agents, Artifacts, Executors } from './executors.js';
import { GroupService } from './groups.service.js';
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
	device: Device | null;
};
/** A moment as the date it falls on here, `2026-12-24`. */
const dayOf = (at: Date) =>
	`${at.getFullYear()}-${String(at.getMonth() + 1).padStart(2, '0')}-${String(at.getDate()).padStart(2, '0')}`;

/** One app under the names this machine has, and whatever the path: its data is the same. */
const appKey = (baseUrl: string) => {
	const { protocol, hostname, port } = new URL(baseUrl);
	const host = ['127.0.0.1', '[::1]'].includes(hostname) ? 'localhost' : hostname;
	return `${protocol}//${host}:${port}`;
};

/** How often the schedules are looked at, in milliseconds. */
const SCHEDULE_LOOK = 30_000;
/** How often what is too old to keep is looked for. */
const PRUNE_LOOK = 60 * 60 * 1000;

/** How many sets of runs of a project are remembered. */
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
	device: row.device ?? 'desktop',
});

const reasonText = (error: unknown) => (error instanceof Error ? error.message : String(error));

/** A job that is running in this process. */
type Live = {
	projectId: string;
	kind: Job['kind'];
	control: RunControl;
	/** The project is being deleted: what still comes in has nowhere to go. */
	discarded?: boolean;
	seq: number;
	listeners: Set<() => void>;
	done: Promise<unknown>;
	emit: (event: JobEventData) => void;
	/** The app a job of its own works on: no set of runs starts there meanwhile. A job of a set has none. */
	app?: string;
	/** A try of a draft whose step could not be done, waiting to be told what to try in its place. */
	waiting?: { step: Step; go: (next: Step) => void };
};

/** A set of runs that is going on in this process. */
type LiveSet = {
	run: SuiteRun;
	/** Pause and stop of the set as a whole; each of its jobs has a control of its own. */
	control: RunControl;
	/** The job of the run that is going. */
	job?: string;
	done: Promise<void>;
};

/** What a set of runs is told about each of its jobs. */
type Watch = (event: JobEventData, control: RunControl) => void;

/** What must be up while a job uses the app in a browser: the app itself, and the inbox it sends its mail to. */
type Needs = { app: AppStart | null; inbox: number | null; reset: Reset | null };

/** What a set of runs runs: with which config, and which flows. */
type Plan = { config: ProjectConfig; ids: string[] };

/** A refusal or a failure as what a set of runs says about its end. */
const reasonOf = (error: unknown): Text => {
	if (error instanceof HttpException) {
		const { code, params } = error.extensions as Partial<Message>;
		if (code) return message(code, params);
	}
	return message('unexpected', { detail: error instanceof Error ? error.message : String(error) });
};

/**
 * Starts jobs, records what happens in them, and lets a client follow and control one.
 * Events are stored as they happen, so a job can be read after it ended and after a restart.
 */
@Injectable()
export class JobService implements OnApplicationBootstrap, OnApplicationShutdown {
	private db = inject(Database);
	private sql = this.db.sql;
	private projects = inject(ProjectService);
	private artifacts = inject(Artifacts);
	private executors = inject(Executors);
	private agents = inject(Agents);
	private accounts = inject(AccountService);
	private groups = inject(GroupService);
	private automation = inject(AutomationService);
	private clock = inject(Clock);
	private env = inject(Env);
	/** Ends the look at the schedules. */
	private unwatch = () => {};
	private live = new Map<string, Live>();
	// PORT is where qa-gard itself listens: an app that took it from here would ask for the same
	private apps = new AppPool({ drop: ['PORT'] });
	private closing = false;
	private sets = new Map<string, LiveSet>();
	/** The apps a set of runs is working on, by their address: two sets would spoil each other's data. */
	private busy = new Set<string>();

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
		// a set does not go on by itself either: it would spend money that nobody asked it to
		const sets = this.sql.prepare('select data from suites where finished = 0').all() as { data: string }[];
		for (const { data } of sets) {
			const run = JSON.parse(data) as SuiteRun;
			this.save({ ...run, finished: true, paused: false, ended: run.ended ?? 'interrupted' });
		}
		const unwatch = [
			this.clock.every(SCHEDULE_LOOK, () => this.runSchedules()),
			this.clock.every(PRUNE_LOOK, () => void this.prune().catch(() => {})),
		];
		this.unwatch = () => unwatch.forEach((end) => void end());
		void this.prune().catch(() => {});
	}

	/**
	 * Forgets the jobs that ended more than `QA_GARD_KEEP_DAYS` days ago: their events, their
	 * screenshots, and the sets of runs of that time. What they cost stays with the project.
	 * Returns how many jobs went. Without the setting nothing is ever forgotten.
	 */
	async prune(now = this.clock.now()): Promise<number> {
		const days = this.env.QA_GARD_KEEP_DAYS;
		if (!days || this.closing) return 0;
		const before = new Date(now.getTime() - days * 24 * 60 * 60 * 1000).toISOString();
		const old = (
			this.sql.prepare('select id from jobs where finished_at is not null and finished_at < ?').all(before) as {
				id: string;
			}[]
		).filter(({ id }) => !this.live.has(id));
		if (!old.length) return 0;
		this.db.transaction(() => {
			const spent = this.sql.prepare(
				`insert into model_calls (project_id, at, data)
				select j.project_id, e.at, e.data from job_events e join jobs j on j.id = e.job_id
				where j.id = ? and json_extract(e.data, '$.type') = 'usage'`,
			);
			const gone = this.sql.prepare('delete from jobs where id = ?');
			for (const { id } of old) {
				spent.run(id);
				gone.run(id);
			}
			this.sql.prepare('delete from suites where finished = 1 and created_at < ?').run(before);
		});
		for (const { id } of old) {
			const dir = this.artifacts.dir(id);
			if (dir) await rm(dir, { recursive: true, force: true, maxRetries: 3 }).catch(() => {});
		}
		return old.length;
	}

	/**
	 * Starts the suite of every project whose schedule says so at this moment. A start that
	 * is refused is kept with the project, for its page to show. One that is refused because a
	 * set is running already on the app is tried again while its hour lasts.
	 */
	runSchedules(now = this.clock.now()) {
		if (this.closing) return;
		let due: ReturnType<AutomationService['due']>;
		try {
			due = this.automation.due(now);
		} catch (error) {
			// thrown from a timer, it would end the server: the next look tries again
			console.error(`qa-gard: the schedules could not be read: ${error instanceof Error ? error.message : error}`);
			return;
		}
		for (const { id, schedule } of due) {
			try {
				this.startSuite(id, undefined, schedule.devices, true);
				this.automation.started(id, now, { ok: true });
			} catch (error) {
				const detail = error instanceof HttpException ? (error.detail ?? error.message) : String(error);
				const again = error instanceof HttpException && error.status === 409;
				this.automation.started(id, now, { ok: false, detail, again });
			}
		}
	}

	async onApplicationShutdown() {
		this.closing = true;
		this.unwatch();
		for (const set of this.sets.values()) set.control.stop();
		for (const job of this.live.values()) job.control.stop();
		// the loops of the sets write how they ended: the database must still be open
		await Promise.all([...this.live.values(), ...this.sets.values()].map((going) => going.done));
		await this.apps.close();
	}

	list(projectId: string, limit = 50): Job[] {
		const rows = this.sql
			.prepare('select * from jobs where project_id = ? order by created_at desc limit ?')
			.all(projectId, limit) as Row[];
		return rows.map(fromRow);
	}

	has(id: string): boolean {
		return this.sql.prepare('select 1 from jobs where id = ?').get(id) !== undefined;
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
	startRun(projectId: string, flowId: string, watch?: Watch, device: Device = 'desktop', sessions?: KeptSessions): Job {
		const project = this.ready(projectId);
		const files = this.projects.files(project);
		const config = this.config(project, files);
		const app = this.apart(config, watch);
		const flow = this.flow(project, files, flowId);

		const login = this.accounts.login(project, config, flow.role);
		const session = login && config.login?.keep ? sessions?.of(login.role, device) : undefined;
		const begin = (id: string, emit: (event: JobEventData) => void) => {
			const executor = this.executors.create({
				jobId: id,
				config,
				knowledge: factLines(files.facts),
				uploads: join(project.home, layout.files),
				emit,
			});
			return {
				executor: executor.name,
				needs: this.runNeeds(executor, config, project),
				work: (control: RunControl) =>
					runFlow({ flow, executor, baseUrl: config.baseUrl, control, emit, login, device, session }),
			};
		};
		return this.start('run', projectId, { flow, device, app }, begin, watch);
	}

	/**
	 * Starts a try of a draft. It runs like a flow, except that a step that cannot be done
	 * does not end it: the run waits, with the browser as it is, for the step to be reworded
	 * (`reword`), tried again as it is (`resume`), or for a stop.
	 */
	startTry(projectId: string, draftId: string, device: Device = 'desktop'): Job {
		const project = this.ready(projectId);
		const files = this.projects.files(project);
		const config = this.config(project, files);
		const app = this.apart(config);
		const flow = files.drafts.find((f) => f.id === draftId);
		if (!flow) throw notFound('draft_not_found', `${project.name} has no draft '${draftId}'`, { flow: draftId });

		const login = this.accounts.login(project, config, flow.role);
		return this.start('run', projectId, { flow, draft: true, device, app }, (id, emit, live) => {
			const executor = this.executors.create({
				jobId: id,
				config,
				knowledge: factLines(files.facts),
				uploads: join(project.home, layout.files),
				emit,
			});
			return {
				executor: executor.name,
				needs: this.runNeeds(executor, config, project),
				work: (control) =>
					runFlow({
						flow,
						executor,
						baseUrl: config.baseUrl,
						control,
						emit,
						login,
						device,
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
		if (flow) return flow;
		// a file of that name that could not be read is why there is no flow: say what is wrong with it
		const broken = files.flowErrors.find((error) => error.file.replace(/\.ya?ml$/, '') === flowId);
		if (broken) {
			throw badRequest('flow_file_invalid', `${broken.file} cannot be read: ${broken.error}`, {
				file: broken.file,
				detail: broken.error,
			});
		}
		throw notFound('flow_not_found', `${project.name} has no flow '${flowId}'`, {
			project: project.name,
			flow: flowId,
		});
	}

	/** Starts the job that writes break attempts on a flow: variants for the cells of the strategy table. */
	startBreaks(projectId: string, flowId: string): Job {
		const project = this.ready(projectId);
		const files = this.projects.files(project);
		const flow = this.flow(project, files, flowId);
		const existing = this.projects.breaks(project, flowId);
		// attempts cannot be run outside a test environment, so none are paid for there
		this.testEnvironment(this.config(project, files));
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
					// stopped while the answer was on its way: nothing of it is kept
					task.signal.throwIfAborted();
					this.projects.saveBreaks(project, breaks);
				}),
		}));
	}

	/**
	 * Starts free exploration for bugs around a flow, with a budget of turns. What it finds
	 * is saved as break attempts. Like them, it is refused outside a test environment.
	 */
	startHunt(projectId: string, flowId: string, turns: number): Job {
		const project = this.ready(projectId);
		const files = this.projects.files(project);
		const config = this.config(project, files);
		const app = this.apart(config);
		const flow = this.flow(project, files, flowId);
		this.testEnvironment(config);
		this.needModel();
		const login = this.accounts.login(project, config, flow.role);
		return this.start('hunt', projectId, { flow, app }, (_id, emit) => ({
			executor: config.models.steps,
			needs: this.needsOf(config, project),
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
							...(config.browser ? { browser: config.browser } : {}),
							maxTurns: turns,
							onUsage: (usage) => emit({ type: 'usage', ...usage }),
						},
						task,
					);
					// stopped while the answer was on its way: nothing of it is kept
					task.signal.throwIfAborted();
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
	 * Starts free exploration of the whole app for bugs, as a visitor or as one role, with a
	 * budget of turns. It starts from no flow, and goes above all where no flow goes. What it
	 * finds is saved as drafts: flows whose checks fail until the bug is fixed, for a person to
	 * read, try and accept. Refused outside a test environment.
	 */
	startAppHunt(projectId: string, turns: number, role?: string): Job {
		const project = this.ready(projectId);
		const files = this.projects.files(project);
		const config = this.config(project, files);
		const app = this.apart(config);
		this.testEnvironment(config);
		this.needModel();
		const login = this.accounts.login(project, config, role);
		return this.start('hunt', projectId, { app }, (_id, emit) => ({
			executor: config.models.steps,
			needs: this.needsOf(config, project),
			work: (control) =>
				runTask(control, emit, async (task) => {
					const found = await this.agents.huntApp(
						{
							baseUrl: config.baseUrl,
							login,
							facts: files.facts,
							flows: [...files.flows, ...files.drafts],
							model: config.models.steps,
							language: config.language,
							...(config.browser ? { browser: config.browser } : {}),
							maxTurns: turns,
							onUsage: (usage) => emit({ type: 'usage', ...usage }),
						},
						task,
					);
					// stopped while the answer was on its way: nothing of it is kept
					task.signal.throwIfAborted();
					const saved = this.projects.saveFindings(project, found.findings);
					if (saved) emit({ type: 'log', message: message('hunt_drafts', { count: saved }) });
					if (found.summary) emit({ type: 'log', message: message('model_said', { text: found.summary }) });
				}),
		}));
	}

	/**
	 * Starts a break attempt: a run of one variant. It passes when the app held up. Break
	 * attempts are destructive, so they are refused outside a test environment.
	 */
	startVariant(projectId: string, flowId: string, variantId: string, watch?: Watch, device: Device = 'desktop'): Job {
		const project = this.ready(projectId);
		const files = this.projects.files(project);
		const config = this.config(project, files);
		const app = this.apart(config, watch);
		const base = this.flow(project, files, flowId);
		const variant = this.projects.breaks(project, flowId)?.variants.find((v) => v.id === variantId);
		if (!variant) {
			throw notFound('variant_not_found', `The flow '${flowId}' has no break attempt '${variantId}'`, {
				variant: variantId,
			});
		}
		this.testEnvironment(config);
		const flow = variantFlow(base, variant);
		const login = this.accounts.login(project, config, flow.role);
		const begin = (id: string, emit: (event: JobEventData) => void) => {
			const executor = this.executors.create({
				jobId: id,
				config,
				knowledge: factLines(files.facts),
				uploads: join(project.home, layout.files),
				emit,
			});
			return {
				executor: executor.name,
				needs: this.runNeeds(executor, config, project),
				work: (control: RunControl) =>
					runFlow({ flow, executor, baseUrl: config.baseUrl, control, emit, faults: variant.faults, login, device }),
			};
		};
		return this.start('run', projectId, { flow, variantId, device, app }, begin, watch);
	}

	/**
	 * Starts every break attempt on a flow, one after the other. The set is followed like a
	 * run of the suite, with the ids of the variants where that one has the ids of flows.
	 */
	startVariants(projectId: string, flowId: string, device: Device = 'desktop') {
		const project = this.ready(projectId);
		// a flow that is not there is another answer than one without attempts
		this.flow(project, this.projects.files(project), flowId);
		const variants = this.projects.breaks(project, flowId)?.variants ?? [];
		if (!variants.length) return { started: 0, first: null, set: null };
		const config = this.config(project, this.projects.files(project));
		const set = this.startSet(
			project,
			{ kind: 'breaks', flow: flowId },
			(entry, watch) => this.startVariant(projectId, flowId, splitEntry(entry).flow, watch, device),
			// the first is started here, so that what stands in the way is said at once
			{ plan: { config, ids: variants.map((variant) => entryOf(variant.id, device)) }, firstOrFail: true },
		);
		const first = set.jobs[set.flows[0] as string] as string;
		return { started: variants.length, first: this.get(first), set: set.id };
	}

	/**
	 * Starts a run of the suite: the flows of the project, or the ones named, one after the
	 * other, because they share the app and its data. What stands in the way of all of them
	 * (no config, a flow that does not exist) is refused at once; what stands in the way of
	 * one, such as a missing test account, skips that one. Stopping a run ends the suite.
	 *
	 * A flow group is prepared first, as a job of the set. Before it was ever prepared it has
	 * no config and no flows: what stands in the way is then found after that, and ends the set.
	 */
	startSuite(
		projectId: string,
		flowIds?: string[],
		devices: readonly Device[] = ['desktop'],
		scheduled = false,
	): SuiteRun {
		const found = this.projects.get(projectId);
		const group = found.parentId !== undefined;
		const project = group ? found : this.ready(projectId);
		if (group) {
			this.noSet(project);
			this.nothingGoingOn(projectId);
		}
		const plan = (): Plan => {
			const files = this.projects.files(project);
			const config = this.config(project, files);
			const chosen = flowIds?.length ? [...new Set(flowIds)].map((id) => this.flow(project, files, id)) : files.flows;
			// every flow on the first device, then on the next: a flow that is not for a device is left out there
			return { config, ids: entriesOf(chosen, devices) };
		};
		return this.startSet(
			project,
			{ kind: 'flows', ...(scheduled ? { scheduled: true } : {}) },
			(entry, watch, sessions) => {
				const { flow, device } = splitEntry(entry);
				return this.startRun(projectId, flow, watch, device, sessions);
			},
			// a group's home is there once the branch's flows were copied into it
			group ? { plan: existsSync(project.home) ? plan() : null, later: plan } : { plan: plan() },
		);
	}

	/**
	 * Runs one flow several times over, one after the other, to see whether it gives the same
	 * verdict each time. Nothing changes in between, so runs that disagree show a flow (or an
	 * app) that cannot be trusted as it stands. A set like the others: one at a time on an app,
	 * with the project's spending limit.
	 */
	startRepeat(projectId: string, flowId: string, times: number, device: Device = 'desktop'): SuiteRun {
		const project = this.ready(projectId);
		const files = this.projects.files(project);
		const config = this.config(project, files);
		this.flow(project, files, flowId);
		const ids = Array.from({ length: times }, (_, index) => entryOf(String(index + 1), device));
		return this.startSet(
			project,
			{ kind: 'repeat', flow: flowId },
			(_entry, watch, sessions) => this.startRun(projectId, flowId, watch, device, sessions),
			{ plan: { config, ids }, firstOrFail: true },
		);
	}

	/**
	 * How the runs of each flow of the suite went lately: tries of drafts and break attempts
	 * are not among them. A flow is `unstable` when, as it is now and on one screen, the runs
	 * of its latest repeat set disagreed, or its verdict changed back and forth.
	 */
	history(projectId: string, files?: ProjectFiles): Record<string, FlowHistory> {
		const project = this.projects.get(projectId);
		const now = new Map((files ?? this.projects.files(project)).flows.map((flow) => [flow.id, JSON.stringify(flow)]));
		const rows = this.sql
			.prepare(
				`select id, flow_id, status, device, created_at, flow from jobs
				where project_id = ? and kind = 'run' and draft = 0 and variant_id is null and flow_id is not null
				and status in ('passed', 'failed', 'stopped', 'error') order by created_at desc, rowid desc limit 1000`,
			)
			.all(projectId) as Pick<Row, 'id' | 'flow_id' | 'status' | 'device' | 'created_at' | 'flow'>[];
		const history: Record<string, FlowHistory> = {};
		const byJob = new Map<string, FlowHistory['runs'][number]>();
		for (const row of rows) {
			const flow = row.flow_id as string;
			if (!now.has(flow)) continue;
			const run = {
				job: row.id,
				status: row.status,
				device: row.device ?? 'desktop',
				at: row.created_at,
				// both are the same flow written out the same way: no need to read the stored one
				current: row.flow === now.get(flow),
			};
			byJob.set(run.job, run);
			history[flow] ??= { runs: [], unstable: false };
			if (history[flow].runs.length < historyLength) history[flow].runs.push(run);
		}
		const verdict = (run: FlowHistory['runs'][number]) => run.status === 'passed' || run.status === 'failed';
		for (const flow of Object.values(history)) {
			const devices = new Set(flow.runs.map((run) => run.device));
			flow.unstable = [...devices].some((device) =>
				flipFlops(
					flow.runs
						.filter((run) => run.device === device && run.current && verdict(run))
						.map((run) => run.status === 'passed'),
				),
			);
		}
		// the runs of one repeat set had nothing change between them: there one disagreement is enough
		const sets = this.sql
			.prepare('select data from suites where project_id = ? order by rowid desc')
			.all(projectId) as {
			data: string;
		}[];
		const seen = new Set<string>();
		for (const { data } of sets) {
			const set = this.sets.get((JSON.parse(data) as SuiteRun).id)?.run ?? (JSON.parse(data) as SuiteRun);
			if (set.kind !== 'repeat' || !set.flow || seen.has(set.flow)) continue;
			seen.add(set.flow);
			const runs = Object.values(set.jobs).flatMap((id) => byJob.get(id) ?? []);
			const verdicts = new Set(runs.filter((run) => run.current && verdict(run)).map((run) => run.status));
			const flow = history[set.flow];
			if (flow && verdicts.size === 2) flow.unstable = true;
		}
		return history;
	}

	private noSet(project: Project, url = project.name) {
		if (this.setOf(project.id)) {
			throw conflict('suite_running', `A set of runs is already working on ${url}`, { url });
		}
	}

	/** The address of the app, when a set of runs may start on it with this project's limit. */
	private free(project: Project, config: ProjectConfig): string {
		// said for the set as a whole, not once for each of its flows; a due setup is not: the set runs it
		if (project.parentId !== undefined && !config.start && this.executors.kind !== 'demo') {
			throw this.noStart(config);
		}
		const app = appKey(config.baseUrl);
		if (this.busy.has(app)) {
			throw conflict('suite_running', `A set of runs is already working on ${config.baseUrl}`, {
				url: config.baseUrl,
			});
		}
		// the other way round as well: a set resets the data, under a job that is in the middle of its steps
		if ([...this.live.values()].some((job) => job.app === app)) {
			throw conflict('job_running', `A job is still working on ${config.baseUrl}`, { url: config.baseUrl });
		}
		// the demo executor calls no model, so it needs no price
		if (this.projects.limit(project.id) !== null && this.executors.kind !== 'demo') {
			const model = unpricedModel([config.models.steps, config.models.checks]);
			if (model) {
				throw badRequest('limit_price_unknown', `The price of the model ${model} is not known: no limit can be kept`, {
					model,
				});
			}
		}
		return app;
	}

	/**
	 * Runs one job after the other in the background. Up to the first wait this runs here, so
	 * the answer already has the first job. `firstOrFail`: what stands in the way of the first
	 * is thrown, and nothing is started. With `later`, the group is prepared first, and without
	 * a `plan` the set gets one from `later` once that is done.
	 */
	private startSet(
		project: Project,
		of: { kind: SuiteRun['kind']; flow?: string; scheduled?: boolean },
		startOne: (id: string, watch: Watch, sessions: KeptSessions) => Job,
		{ plan, later, firstOrFail = false }: { plan: Plan | null; later?: () => Plan; firstOrFail?: boolean },
	): SuiteRun {
		this.noSet(project, plan?.config.baseUrl);
		let app = plan ? this.free(project, plan.config) : null;
		const run: SuiteRun = {
			id: randomUUID(),
			projectId: project.id,
			...of,
			createdAt: new Date().toISOString(),
			flows: plan?.ids ?? [],
			jobs: {},
			skipped: {},
			finished: false,
			paused: false,
			limit: this.projects.limit(project.id),
			spent: 0,
			ended: null,
		};
		const set: LiveSet = { run, control: new RunControl(), done: Promise.resolve() };
		// a login the config says to keep is kept for this set, and no longer
		const sessions = new KeptSessions();
		const startJob = (id: string) => {
			const job = startOne(id, (event, control) => this.watch(set, event, control), sessions).id;
			set.job = job;
			run.jobs[id] = job;
			return job;
		};
		if (firstOrFail && run.flows[0] !== undefined) startJob(run.flows[0]);
		if (later) run.prepare = this.prepare(project).id;
		if (app) this.busy.add(app);
		this.sets.set(run.id, set);
		try {
			this.remember(run);
		} catch (error) {
			// a set nobody can see or stop must not hold the app
			if (app) this.busy.delete(app);
			this.sets.delete(run.id);
			for (const id of Object.values(run.jobs)) this.live.get(id)?.control.stop();
			throw error;
		}
		set.done = (async () => {
			try {
				if (run.prepare) {
					await this.live.get(run.prepare)?.done;
					const prepared = this.get(run.prepare);
					if (prepared.status !== 'passed') {
						const last = this.events(prepared.id).findLast((event) => event.type === 'status');
						run.ended ??= prepared.status === 'stopped' ? 'stopped' : 'error';
						if (run.ended === 'error') run.reason ??= last?.reason ?? message('prepare_failed');
						return;
					}
					if (set.control.stopped || this.closing) return;
					if (!plan && later) {
						const found = later();
						app = this.free(project, found.config);
						this.busy.add(app);
						run.flows = found.ids;
						this.save(run);
					}
				}
				for (const id of run.flows) {
					let job = run.jobs[id];
					if (job === undefined) {
						if (set.control.paused) await set.control.gate();
						if (set.control.stopped || this.closing) break;
						try {
							job = startJob(id);
						} catch (error) {
							run.skipped[id] =
								error instanceof HttpException
									? (error.detail ?? error.message)
									: error instanceof Error
										? error.message
										: String(error);
							this.save(run);
							continue;
						}
						this.save(run);
					}
					await this.live.get(job)?.done;
					if (this.get(job).status === 'stopped') {
						run.ended ??= 'stopped';
						break;
					}
				}
			} catch (error) {
				run.ended ??= 'error';
				run.reason ??= reasonOf(error);
			} finally {
				// what was not run when the server ends was not stopped by anyone
				if (this.closing && run.ended !== 'limit') run.ended = 'interrupted';
				run.ended ??= 'done';
				run.paused = false;
				run.finished = true;
				// Nothing here may throw: this promise is waited for by the shutdown and by whoever
				// stops the set, and a set that could not be saved must still let go of the app.
				try {
					this.save(run);
				} catch (error) {
					console.error(`qa-gard: the set of runs ${run.id} could not be saved: ${reasonText(error)}`);
				} finally {
					if (app) this.busy.delete(app);
					this.sets.delete(run.id);
				}
				// a server that is closing tells nobody: nothing ended by itself. Neither does a
				// project that is being deleted: its set was stopped to make way.
				if (!this.closing && !this.groups.removing.has(project.id)) {
					try {
						const jobs = Object.values(run.jobs).map((id) => this.get(id));
						void this.automation.notify(project, run, jobs);
					} catch (error) {
						console.error(`qa-gard: nobody was told how the set of runs ${run.id} ended: ${reasonText(error)}`);
					}
				}
			}
		})();
		return run;
	}

	/** Adds up what a set spends, and stops it when it reaches its limit. */
	private watch(set: LiveSet, event: JobEventData, control: RunControl) {
		if (event.type !== 'usage') return;
		const { run } = set;
		const cost = costOf(event);
		run.spent = cost === null || run.spent === null ? null : run.spent + cost;
		let reason: Message | undefined;
		if (run.limit !== null) {
			if (run.spent === null) reason = message('limit_price_unknown', { model: event.model });
			// sums of fractions fall a hair short of what they add up to
			else if (run.spent >= run.limit - 1e-9) {
				reason = message('limit_reached', { limit: run.limit.toFixed(2), spent: run.spent.toFixed(2) });
			}
		}
		if (!reason || run.ended) {
			this.save(run);
			return;
		}
		control.stop(reason);
		this.halt(set, 'limit', reason);
	}

	/** Ends a set: the run that is going is stopped, and no next one starts. */
	private halt(set: LiveSet, ended: SuiteEnd, reason?: Text) {
		if (!set.run.ended) {
			set.run.ended = ended;
			if (reason) set.run.reason = reason;
		}
		set.run.paused = false;
		set.control.stop();
		this.jobOf(set)?.control.stop();
		if (set.run.prepare) this.live.get(set.run.prepare)?.control.stop();
		this.save(set.run);
	}

	private jobOf(set: LiveSet) {
		return set.job === undefined ? undefined : this.live.get(set.job);
	}

	/** The run that is going pauses after its current step, and no next one starts. */
	pauseSuite(projectId: string, suiteId: string) {
		const set = this.going(projectId, suiteId);
		set.control.pause();
		set.run.paused = true;
		this.jobOf(set)?.control.pause();
		this.save(set.run);
	}

	resumeSuite(projectId: string, suiteId: string) {
		const set = this.going(projectId, suiteId);
		set.control.resume();
		set.run.paused = false;
		this.jobOf(set)?.control.resume();
		this.save(set.run);
	}

	/** Returns once the app and the browser of the run that was going are closed. */
	async stopSuite(projectId: string, suiteId: string) {
		const set = this.going(projectId, suiteId);
		this.halt(set, 'stopped');
		await set.done;
	}

	/** Ends everything that is going on for a project, before it is deleted. */
	async stopProject(projectId: string) {
		for (;;) {
			const sets = [...this.sets.values()].filter((set) => set.run.projectId === projectId);
			const jobs = [...this.live.values()].filter((job) => job.projectId === projectId);
			if (!sets.length && !jobs.length) return;
			for (const set of sets) this.halt(set, 'stopped');
			for (const job of jobs) job.control.stop();
			await Promise.allSettled([...sets, ...jobs].map((going) => going.done));
			// an executor that was cut off may still report what its last call used
			for (const job of jobs) job.discarded = true;
		}
	}

	private setOf(projectId: string) {
		return [...this.sets.values()].find((set) => set.run.projectId === projectId);
	}

	/** The job that is preparing a group now. */
	private preparing(projectId: string): string | null {
		for (const [id, job] of this.live) if (job.projectId === projectId && job.kind === 'prepare') return id;
		return null;
	}

	/** A project that jobs can work on: not a git project, and of the groups one that is prepared. */
	private ready(projectId: string): Project {
		const project = this.projects.get(projectId);
		if (project.url !== undefined) {
			throw conflict('project_has_groups', `${project.name} is a git project: its groups run, it does not`);
		}
		// nothing starts for what is being deleted, a project of a folder included
		if (this.groups.removing.has(projectId)) throw conflict('group_busy', `${project.name} is being deleted`);
		if (project.parentId === undefined) return project;
		if (this.preparing(projectId)) {
			throw conflict('group_busy', `${project.name} is being prepared or deleted`);
		}
		if (this.groups.prepared(projectId) === null) {
			throw conflict('group_not_ready', `${project.name} is not ready: update it first`);
		}
		return project;
	}

	/** Preparing changes the checkout under everything that reads it. */
	private nothingGoingOn(groupId: string) {
		if (this.groups.removing.has(groupId) || [...this.live.values()].some((job) => job.projectId === groupId)) {
			throw conflict('group_busy', 'Something is going on for this group');
		}
	}

	/** Brings a group's checkout to the tip of its branch. */
	startPrepare(groupId: string): Job {
		const group = this.groups.get(groupId);
		if (this.setOf(groupId)) throw conflict('group_busy', 'A set of runs is going on for this group');
		this.nothingGoingOn(groupId);
		return this.prepare(group);
	}

	/** The last measuring of a group's disk use, for a test to wait for. */
	measuring: Promise<number> = Promise.resolve(0);

	private prepare(group: Project): Job {
		return this.start('prepare', group.id, {}, (_id, emit) => ({
			executor: 'git',
			work: async (control) => {
				let working: Promise<unknown> = Promise.resolve();
				const status = await runTask(control, emit, (task) => {
					const preparing = this.groups.prepare(group, task);
					working = preparing;
					return preparing;
				});
				// a stop ends the job's status at once: git and the setup are still waited for
				await working.catch(() => {});
				// what the setup installed is most of what a group takes: counted now, off the job's time
				this.measuring = this.groups.measure(group).catch(() => 0);
				return status;
			},
		}));
	}

	/** Refuses to write a group's config while it is being prepared, and before it has its folder. */
	editableConfig(groupId: string) {
		if (this.preparing(groupId) || this.groups.removing.has(groupId)) {
			throw conflict('group_busy', 'The group is being prepared or deleted');
		}
		this.projects.editable(groupId);
	}

	/** A group as the list of all groups shows it. */
	group(groupId: string): Group {
		const group = this.groups.get(groupId);
		const set = this.setOf(groupId);
		const prepare = this.preparing(groupId);
		const commit = this.groups.prepared(groupId)?.split('\n')[0] ?? null;
		return {
			id: group.id,
			name: group.name,
			branch: group.branch as string,
			projectId: group.parentId as string,
			projectName: this.projects.get(group.parentId as string).name,
			createdAt: group.createdAt,
			path: group.path,
			home: group.home,
			state: prepare ? 'preparing' : set ? (set.run.paused ? 'paused' : 'running') : commit ? 'idle' : 'not_ready',
			commit,
			flows: this.projects.files(group).flows.length,
			limit: this.projects.limit(groupId),
			disk: this.groups.disk(groupId),
			prepare,
			suite: this.latestSuite(groupId),
		};
	}

	/**
	 * Deletes a project or a group: what is going on for it is stopped, then its files go, then
	 * its row. When files stay, the row stays too, so that it can be deleted again.
	 */
	async remove(projectId: string) {
		const project = this.projects.get(projectId);
		if (project.url !== undefined && this.groups.list(projectId).length) {
			throw conflict('project_has_groups', `${project.name} still has flow groups: delete them first`);
		}
		if (this.groups.removing.has(projectId)) throw conflict('group_busy', `${project.name} is being deleted`);
		this.groups.removing.add(projectId);
		try {
			// a job that went on would write into a history that is gone
			await this.stopProject(projectId);
			await this.groups.removeFiles(project);
			const jobs = this.sql.prepare('select id from jobs where project_id = ?').all(projectId) as { id: string }[];
			// the spending moves and the history goes together, or neither: it is never counted twice
			this.db.transaction(() => {
				// what a group spent was spent: it stays with its project when the group's history goes
				if (project.parentId !== undefined) {
					this.sql
						.prepare(
							`insert into model_calls (project_id, at, data)
							select ?, e.at, e.data from job_events e join jobs j on j.id = e.job_id
							where j.project_id = ? and json_extract(e.data, '$.type') = 'usage'
							union all select ?, at, data from model_calls where project_id = ?`,
						)
						.run(project.parentId, projectId, project.parentId, projectId);
				}
				this.projects.remove(projectId);
			});
			// the screenshots of its runs show the app, and nothing leads to them any more
			for (const { id } of jobs) {
				const dir = this.artifacts.dir(id);
				if (dir) await rm(dir, { recursive: true, force: true, maxRetries: 3 }).catch(() => {});
			}
		} finally {
			this.groups.removing.delete(projectId);
		}
	}

	private going(projectId: string, suiteId: string): LiveSet {
		const set = this.sets.get(suiteId);
		if (set?.run.projectId === projectId) return set;
		// one that has ended is another answer than one that never was
		this.suite(projectId, suiteId);
		throw conflict('suite_not_running', 'This set of runs has ended already');
	}

	/** A set of runs of a project: the one that is going, or as it was stored. */
	suite(projectId: string, suiteId: string): SuiteRun {
		const run = this.sets.get(suiteId)?.run ?? this.stored('id = ?', suiteId);
		if (run?.projectId !== projectId) {
			throw notFound('suite_not_found', `No set of runs with id ${suiteId}`, { id: suiteId });
		}
		return run;
	}

	/** The set of runs of a project that started last, or null. */
	latestSuite(projectId: string): SuiteRun | null {
		const run = this.stored('project_id = ? order by rowid desc', projectId);
		return run ? (this.sets.get(run.id)?.run ?? run) : null;
	}

	private stored(where: 'id = ?' | 'project_id = ? order by rowid desc', value: string): SuiteRun | null {
		const row = this.sql.prepare(`select data from suites where ${where} limit 1`).get(value) as
			| { data: string }
			| undefined;
		return row ? (JSON.parse(row.data) as SuiteRun) : null;
	}

	/** Stores a new set, and forgets the oldest of its project. */
	private remember(run: SuiteRun) {
		this.db.transaction(() => {
			this.sql
				.prepare('insert into suites (id, project_id, created_at, finished, data) values (?, ?, ?, ?, ?)')
				.run(run.id, run.projectId, run.createdAt, run.finished ? 1 : 0, JSON.stringify(run));
			this.sql
				.prepare(
					`delete from suites where project_id = ? and rowid not in
					(select rowid from suites where project_id = ? order by rowid desc limit ${keptSuites})`,
				)
				.run(run.projectId, run.projectId);
		});
	}

	private save(run: SuiteRun) {
		this.sql
			.prepare('update suites set finished = ?, data = ? where id = ?')
			.run(run.finished ? 1 : 0, JSON.stringify(run), run.id);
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
		const project = this.projects.editable(projectId);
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
				// kept as it happens: a draft that fails has been paid for too
				onUsage: (used) => {
					usage.push(used);
					try {
						this.sql
							.prepare('insert into model_calls (project_id, at, data) values (?, ?, ?)')
							.run(project.id, new Date().toISOString(), JSON.stringify(used));
					} catch {
						// the project was deleted while its draft was written: there is nothing to add to
					}
				},
			},
			{ signal, emit: () => {}, checkpoint: async () => {} },
		);
		return { flow, cost: totalCost(usage) };
	}

	/**
	 * What the project's calls to a model cost, in all and on each day, every job and every
	 * draft included. For a git project: what its groups cost, those that were deleted too. A day is one of the machine the server runs on. A cost is null when a
	 * model in it has no known price.
	 */
	spend(projectId: string): Spend {
		this.projects.get(projectId);
		// a git project spends through its groups
		// one statement, prepared once, for the project and each of its groups
		const spent = this.sql.prepare(
			`select e.at as at, e.data as data from job_events e join jobs j on j.id = e.job_id
			where j.project_id = ? and json_extract(e.data, '$.type') = 'usage'
			union all select at, data from model_calls where project_id = ?`,
		);
		const rows = [projectId, ...this.groups.list(projectId).map((group) => group.id)].flatMap(
			(id) => spent.all(id, id) as { at: string; data: string }[],
		);
		const days = new Map<string, Usage[]>();
		const all: Usage[] = [];
		for (const row of rows) {
			const usage = JSON.parse(row.data) as Usage;
			const day = dayOf(new Date(row.at));
			// added to the day's list, not copied into a new one: a project has many thousands of calls
			const ofDay = days.get(day);
			if (ofDay) ofDay.push(usage);
			else days.set(day, [usage]);
			all.push(usage);
		}
		return {
			total: totalCost(all),
			today: totalCost(days.get(dayOf(new Date())) ?? []),
			days: [...days].sort(([a], [b]) => b.localeCompare(a)).map(([day, usages]) => ({ day, cost: totalCost(usages) })),
		};
	}

	/**
	 * Starts a proposal of flows: the goals of the app's users and drafts for the ones no flow
	 * covers, or, with `changes`, drafts for what changed in the code since the last scan and
	 * the accepted flows that change may have affected.
	 */
	startPropose(projectId: string, changes: boolean): Job {
		const project = this.ready(projectId);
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
							drafts: files.drafts.map((draft) => draft.id),
							goals: files.goals,
							rejected: this.projects.rejected(project),
							...(changed === undefined ? {} : { changes: changed }),
							language: files.config?.language ?? 'en',
							model,
							onUsage: (usage) => emit({ type: 'usage', ...usage }),
						},
						task,
					);
					// stopped while the answer was on its way: nothing of it is kept
					task.signal.throwIfAborted();
					this.projects.saveProposal(project, found, changes);
					if (found.summary) emit({ type: 'log', message: found.summary });
				}),
		}));
	}

	/** Starts a scan of the repository. When it ends well, the app model and the questions are in `.qa-gard`. */
	startScan(projectId: string): Job {
		const project = this.ready(projectId);
		const files = this.projects.files(project);
		this.needModel();
		// before anything is paid for: its result could not be saved
		this.projects.readable(project, files);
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
					// stopped while the answer was on its way: nothing of it is kept
					task.signal.throwIfAborted();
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
		const project = this.ready(projectId);
		const files = this.projects.files(project);
		const config = this.config(project, files);
		const app = this.apart(config);
		this.needModel();
		this.projects.readable(project, files);
		const { logins, missing } = this.accounts.logins(project, config);
		const safe = isTestEnvironment(config);
		const roles = loginRoles(config);
		return this.start('explore', projectId, { app }, (_id, emit) => ({
			executor: config.models.steps,
			needs: this.needsOf(config, project),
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
							...(config.browser ? { browser: config.browser } : {}),
							onUsage: (usage) => emit({ type: 'usage', ...usage }),
						},
						task,
					);
					// stopped while the answer was on its way: nothing of it is kept
					task.signal.throwIfAborted();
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

	/** A group's app is its own: the branch is what is tested, not whatever answers at the address. */
	/**
	 * A job of its own does not work on an app while a set of runs does: they share the app
	 * and its data, and a reset in the middle of a set would take the ground from under it.
	 */
	private apart(config: ProjectConfig, watch?: Watch): string | undefined {
		if (watch) return undefined;
		const app = appKey(config.baseUrl);
		if (this.busy.has(app)) {
			throw conflict('suite_running', `A set of runs is working on ${config.baseUrl}`, { url: config.baseUrl });
		}
		return app;
	}

	private needsOf(config: ProjectConfig, project: Project): Needs {
		const inbox = config.login?.inbox?.port ?? null;
		const app = appStart(config, project.path);
		const reset = resetOf(config, project.path);
		// it wipes data: never against what may be the real app
		if (reset && !isTestEnvironment(config)) {
			throw badRequest(
				'reset_not_test_environment',
				`config.yml has a reset command, and ${config.baseUrl} is not marked as a test environment`,
				{ url: config.baseUrl },
			);
		}
		if (project.parentId === undefined) return { app, inbox, reset };
		if (!app) throw this.noStart(config);
		if (this.groups.setupDue(project, config)) {
			throw conflict(
				'group_setup_due',
				`The setup command or the app environment of ${project.name} changed: update or start it first`,
			);
		}
		const env = this.groups.appEnv(project);
		return { app: { ...app, env, own: true }, inbox, reset: reset && { ...reset, env } };
	}

	private noStart(config: ProjectConfig) {
		return badRequest(
			'group_start_missing',
			`The group's config.yml has no start command, so whatever answers at ${config.baseUrl} would be tested`,
			{ url: config.baseUrl },
		);
	}

	/** What a run needs: nothing for the demo executor, which opens no browser. */
	private runNeeds(executor: Executor, config: ProjectConfig, project: Project) {
		return executor.name === 'demo' ? null : this.needsOf(config, project);
	}

	private testEnvironment(config: ProjectConfig) {
		if (!isTestEnvironment(config)) {
			throw badRequest('not_test_environment', `${config.baseUrl} is not marked as a test environment`, {
				url: config.baseUrl,
			});
		}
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
		of: { flow?: Flow; draft?: boolean; variantId?: string; device?: Device; app?: string },
		begin: (
			id: string,
			emit: (event: JobEventData) => void,
			live: Live,
		) => { executor: string; needs?: Needs | null; work: (control: RunControl) => Promise<JobStatus> },
		watch?: Watch,
	): Job {
		const id = randomUUID();
		const control = new RunControl();
		// A job of its own keeps the project's limit by itself; one of a set is counted by the set.
		const limit = watch || this.executors.kind === 'demo' ? null : this.projects.limit(projectId);
		const used: Usage[] = [];
		const emit = (event: JobEventData) => {
			if (live.discarded) return;
			this.record(id, ++live.seq, event);
			watch?.(event, control);
			if (limit !== null && event.type === 'usage' && !control.stopped) {
				used.push(event);
				const spent = totalCost(used);
				if (spent === null) control.stop(message('limit_price_unknown', { model: event.model }));
				else if (spent >= limit - 1e-9) {
					control.stop(message('limit_reached', { limit: limit.toFixed(2), spent: spent.toFixed(2) }));
				}
			}
			for (const wake of live.listeners) wake();
		};
		const live: Live = { projectId, kind, control, seq: 0, listeners: new Set(), done: Promise.resolve(), emit };
		if (of.app) live.app = of.app;
		const { executor, needs, work } = begin(id, emit, live);
		const job: Job = {
			id,
			kind,
			projectId,
			flowId: of.flow?.id ?? null,
			flow: of.flow ?? null,
			draft: of.draft === true,
			variantId: of.variantId ?? null,
			device: of.device ?? 'desktop',
			status: 'queued',
			executor,
			createdAt: new Date().toISOString(),
			finishedAt: null,
		};
		this.sql
			.prepare(
				'insert into jobs (id, kind, project_id, flow_id, status, executor, created_at, flow, draft, variant_id, device) values (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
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
				job.device,
			);

		this.live.set(job.id, live);
		live.done = (needs ? this.withNeeds(needs, control, emit, () => work(control)) : work(control))
			.catch((error: unknown) => {
				// Work that throws has told nobody how it ended. Nothing waits for this promise
				// but the shutdown, so without this the job would stay "running" for good.
				console.error(
					`qa-gard: job ${job.id} failed: ${error instanceof Error ? (error.stack ?? error.message) : error}`,
				);
				try {
					if (!isFinal(this.get(job.id).status)) emit({ type: 'status', status: 'error' });
				} catch {
					// its project is gone, or the database is closed
				}
			})
			.finally(() => {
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
		{ app, inbox, reset }: Needs,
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
			const resetData = async () => {
				if (!reset) return;
				emit({ type: 'status', status: 'running' });
				emit({ type: 'log', message: message('reset_running', { command: reset.command }) });
				await runReset(reset, { signal: control.signal, drop: ['PORT'] });
			};
			if (!reset?.afterStart) await resetData();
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
			if (reset?.afterStart) await resetData();
		} catch (error) {
			await release();
			const status = control.stopped ? 'stopped' : 'error';
			const reason = control.stopped
				? control.reason
				: error instanceof CodedError
					? error.asMessage
					: message('unexpected', { detail: error instanceof Error ? error.message : String(error) });
			emit({ type: 'status', status, ...(reason ? { reason } : {}) });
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
		// the event and the status it tells are one fact: a job never ends in its events alone
		this.db.transaction(() => {
			this.sql
				.prepare('insert into job_events (job_id, seq, at, data) values (?, ?, ?, ?)')
				.run(jobId, seq, at, JSON.stringify(event));
			if (event.type === 'status') {
				this.sql
					.prepare('update jobs set status = ?, finished_at = ? where id = ?')
					.run(event.status, isFinal(event.status) ? at : null, jobId);
			}
		});
	}
}
