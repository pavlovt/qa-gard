import { randomUUID } from 'node:crypto';
import {
	factLines,
	type Flow,
	isFinal,
	type Job,
	type JobEvent,
	type JobEventData,
	type JobStatus,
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
import { Injectable, inject, type OnApplicationBootstrap, type OnApplicationShutdown } from 'hinojs';
import { Database } from './db.js';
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
};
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
	private live = new Map<string, Live>();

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
		for (const job of this.live.values()) job.control.stop();
		await Promise.all([...this.live.values()].map((job) => job.done));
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

		return this.start('run', projectId, { flow }, (id, emit) => {
			const executor = this.executors.create({ jobId: id, config, knowledge: factLines(files.facts), emit });
			return {
				executor: executor.name,
				work: (control) => runFlow({ flow, executor, baseUrl: config.baseUrl, control, emit }),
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

		return this.start('run', projectId, { flow, draft: true }, (id, emit, live) => {
			const executor = this.executors.create({ jobId: id, config, knowledge: factLines(files.facts), emit });
			return {
				executor: executor.name,
				work: (control) =>
					runFlow({
						flow,
						executor,
						baseUrl: config.baseUrl,
						control,
						emit,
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

	/** Starts an exploration of the running app: it corrects the app model and proposes flows. */
	startExplore(projectId: string): Job {
		const project = this.projects.get(projectId);
		const files = this.projects.files(project);
		const config = this.config(project, files);
		this.needModel();
		return this.start('explore', projectId, {}, (_id, emit) => ({
			executor: config.models.steps,
			work: (control) =>
				runTask(control, emit, async (task) => {
					const found = await this.agents.explore(
						{
							baseUrl: config.baseUrl,
							facts: files.facts,
							flowIds: [...files.flows, ...files.drafts].map((flow) => flow.id),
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
		of: { flow?: Flow; draft?: boolean },
		begin: (
			id: string,
			emit: (event: JobEventData) => void,
			live: Live,
		) => { executor: string; work: (control: RunControl) => Promise<JobStatus> },
	): Job {
		const id = randomUUID();
		const control = new RunControl();
		const emit = (event: JobEventData) => {
			this.record(id, ++live.seq, event);
			for (const wake of live.listeners) wake();
		};
		const live: Live = { control, seq: 0, listeners: new Set(), done: Promise.resolve(), emit };
		const { executor, work } = begin(id, emit, live);
		const job: Job = {
			id,
			kind,
			projectId,
			flowId: of.flow?.id ?? null,
			flow: of.flow ?? null,
			draft: of.draft === true,
			status: 'queued',
			executor,
			createdAt: new Date().toISOString(),
			finishedAt: null,
		};
		this.sql
			.prepare(
				'insert into jobs (id, kind, project_id, flow_id, status, executor, created_at, flow, draft) values (?, ?, ?, ?, ?, ?, ?, ?, ?)',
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
			);

		this.live.set(job.id, live);
		live.done = work(control).finally(() => {
			this.live.delete(job.id);
			for (const wake of live.listeners) wake();
		});
		return job;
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
