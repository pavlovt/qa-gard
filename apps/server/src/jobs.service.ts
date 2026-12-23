import { randomUUID } from 'node:crypto';
import {
	isFinal,
	type Job,
	type JobEvent,
	type JobEventData,
	type JobStatus,
	message,
	RunControl,
	runFlow,
} from '@qa-gard/core';
import { Injectable, inject, type OnApplicationBootstrap, type OnApplicationShutdown } from 'hinojs';
import { Database } from './db.js';
import { Executors } from './executors.js';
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
});

/** A job that is running in this process. */
type Live = { control: RunControl; seq: number; listeners: Set<() => void>; done: Promise<unknown> };

/**
 * Starts jobs, records what happens in them, and lets a client follow and control one.
 * Events are stored as they happen, so a job can be read after it ended and after a restart.
 */
@Injectable()
export class JobService implements OnApplicationBootstrap, OnApplicationShutdown {
	private sql = inject(Database).sql;
	private projects = inject(ProjectService);
	private executors = inject(Executors);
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
		if (!files.config) {
			throw files.configError
				? badRequest('config_invalid', files.configError, { detail: files.configError })
				: badRequest('config_missing', `${project.name} has no .qa-gard/config.yml yet`, { project: project.name });
		}
		const flow = files.flows.find((f) => f.id === flowId);
		if (!flow)
			throw notFound('flow_not_found', `${project.name} has no flow '${flowId}'`, {
				project: project.name,
				flow: flowId,
			});

		const id = randomUUID();
		const control = new RunControl();
		const live: Live = { control, seq: 0, listeners: new Set(), done: Promise.resolve() };
		const emit = (event: JobEventData) => {
			this.record(id, ++live.seq, event);
			for (const wake of live.listeners) wake();
		};
		const executor = this.executors.create({ jobId: id, config: files.config, emit });
		const job: Job = {
			id,
			kind: 'run',
			projectId,
			flowId,
			status: 'queued',
			executor: executor.name,
			createdAt: new Date().toISOString(),
			finishedAt: null,
		};
		this.sql
			.prepare(
				'insert into jobs (id, kind, project_id, flow_id, status, executor, created_at) values (?, ?, ?, ?, ?, ?, ?)',
			)
			.run(job.id, job.kind, job.projectId, job.flowId, job.status, job.executor, job.createdAt);

		this.live.set(job.id, live);
		live.done = runFlow({ flow, executor, baseUrl: files.config.baseUrl, control, emit }).finally(() => {
			this.live.delete(job.id);
			for (const wake of live.listeners) wake();
		});
		return job;
	}

	pause(id: string) {
		this.running(id).control.pause();
	}

	resume(id: string) {
		this.running(id).control.resume();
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
