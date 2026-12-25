import {
	type Automation,
	dayOf,
	dueDay,
	isDue,
	type Job,
	type Notice,
	Notify,
	type Outcome,
	type Project,
	Schedule,
	splitEntry,
	type SuiteRun,
} from '@qa-gard/core';
import { Injectable, inject } from 'hinojs';
import { Database } from './db.js';
import { Env } from './env.js';
import { badRequest } from './problems.js';
import { ProjectService } from './projects.service.js';

/** The time, and what happens as it passes. A test puts its own in its place. */
@Injectable()
export class Clock {
	now() {
		return new Date();
	}

	/** Calls `work` again and again. Returns what ends that. */
	every(ms: number, work: () => void) {
		const timer = setInterval(work, ms);
		// a timer alone must not keep the process alive
		timer.unref();
		return () => clearInterval(timer);
	}
}

type Row = { schedule: string | null; schedule_last: string | null; notify: string | null; notify_last: string | null };
/** How the last scheduled start went, and the day it counts for: none when it has to be tried again. */
type Started = Outcome & { day: string | null };

const read = <T>(text: string | null): T | null => (text ? (JSON.parse(text) as T) : null);

/** The kind of a failed request, such as `ECONNREFUSED`: a short code and nothing the other side said. */
function failure(error: unknown) {
	if (error instanceof Error && error.name === 'TimeoutError') return 'timed out';
	const cause = error instanceof Error ? (error.cause ?? error) : undefined;
	const code = (cause as { code?: unknown } | undefined)?.code;
	return typeof code === 'string' && /^[A-Z0-9_]{1,40}$/.test(code) ? code : 'request failed';
}

/** How long a notification may take. */
const NOTIFY_TIMEOUT = 10_000;

/** A status as a notification says it. */
const passedStatuses = new Set(['passed']);

/**
 * What runs by itself for a project: the schedule that starts its suite, and the
 * notification of how a set of runs ended. Both are kept with the project in the database,
 * not in `config.yml`: the address of a notification often holds a secret.
 */
@Injectable()
export class AutomationService {
	private sql = inject(Database).sql;
	private projects = inject(ProjectService);
	private env = inject(Env);

	private row(id: string): Row {
		this.projects.get(id);
		return this.sql
			.prepare('select schedule, schedule_last, notify, notify_last from projects where id = ?')
			.get(id) as Row;
	}

	of(id: string): Automation {
		const row = this.row(id);
		const notify = read<Notify>(row.notify);
		const started = read<Started>(row.schedule_last);
		return {
			schedule: read<Schedule>(row.schedule),
			scheduled: started
				? { at: started.at, ok: started.ok, ...(started.detail ? { detail: started.detail } : {}) }
				: null,
			notify: notify ? { host: new URL(notify.url).host, always: notify.always } : null,
			noticed: read<Outcome>(row.notify_last),
		};
	}

	/**
	 * A schedule spends money with nobody watching, so it is kept only for a project whose
	 * sets of runs have a spending limit.
	 */
	setSchedule(id: string, schedule: Schedule | null) {
		this.row(id);
		// a git project has no folder of its own to run in: its flow groups have the schedules
		if (schedule && this.projects.get(id).url !== undefined) {
			throw badRequest(
				'schedule_not_for_git',
				'A git project has no runs of its own: give the schedule to a flow group',
			);
		}
		if (schedule && this.projects.limit(id) === null) {
			throw badRequest('schedule_needs_limit', 'A schedule needs a spending limit for a set of runs');
		}
		this.sql
			.prepare('update projects set schedule = ?, schedule_last = null where id = ?')
			.run(schedule ? JSON.stringify(Schedule.parse(schedule)) : null, id);
	}

	/** Where the end of a set is told. Without an address the one that is kept stays: it is never given back to type again. */
	setNotify(id: string, notify: Notify | { always: boolean } | null) {
		const kept = read<Notify>(this.row(id).notify);
		if (notify && !('url' in notify)) {
			if (!kept) throw badRequest('notify_no_address', 'There is no address to tell yet: give one');
			this.sql
				.prepare('update projects set notify = ? where id = ?')
				.run(JSON.stringify({ ...kept, always: notify.always }), id);
			return;
		}
		this.sql
			.prepare('update projects set notify = ?, notify_last = null where id = ?')
			.run(notify ? JSON.stringify(Notify.parse(notify)) : null, id);
	}

	/** The projects whose schedule asks for a start at this moment. */
	due(now: Date): { id: string; schedule: Schedule }[] {
		const rows = this.sql
			.prepare('select id, schedule, schedule_last from projects where schedule is not null')
			.all() as {
			id: string;
			schedule: string;
			schedule_last: string | null;
		}[];
		return rows.flatMap((row) => {
			const schedule = Schedule.parse(JSON.parse(row.schedule));
			return isDue(schedule, now, read<Started>(row.schedule_last)?.day ?? null) ? [{ id: row.id, schedule }] : [];
		});
	}

	/** Keeps how a scheduled start went. `again`: it is tried again while its hour lasts. */
	started(id: string, now: Date, outcome: { ok: true } | { ok: false; detail: string; again: boolean }) {
		const schedule = read<Schedule>(this.row(id).schedule);
		const kept: Started = {
			at: now.toISOString(),
			ok: outcome.ok,
			...(outcome.ok ? {} : { detail: outcome.detail }),
			// the day the start was for: after midnight that is the day before
			day: !outcome.ok && outcome.again ? null : ((schedule && dueDay(schedule, now)) ?? dayOf(now)),
		};
		this.sql.prepare('update projects set schedule_last = ? where id = ?').run(JSON.stringify(kept), id);
	}

	/** What is said of a set that ended. */
	notice(project: Project, run: SuiteRun, jobs: readonly Job[]): Notice {
		const status = new Map(jobs.map((job) => [job.id, job.status]));
		const named = (entry: string) => {
			const { flow, device } = splitEntry(entry);
			const name = run.kind === 'repeat' ? `${run.flow} (${flow})` : flow;
			return device === 'phone' ? `${name} on a phone` : name;
		};
		const runs = run.flows.map((entry) => {
			const job = run.jobs[entry];
			return {
				name: named(entry),
				status: job ? (status.get(job) ?? 'error') : 'not run',
				...(job ? { job } : {}),
			};
		});
		const red = runs.filter((one) => !passedStatuses.has(one.status));
		const passed = run.ended === 'done' && red.length === 0 && runs.length > 0;
		const what =
			run.kind === 'breaks'
				? `break attempts on ${run.flow}`
				: run.kind === 'repeat'
					? `${run.flow}, repeated`
					: 'suite';
		const text = passed
			? `qa-gard: ${project.name}: all ${runs.length} runs of the ${what} passed.`
			: `qa-gard: ${project.name}: ${red.length} of ${runs.length} runs of the ${what} did not pass${
					run.ended && run.ended !== 'done' ? ` (the set ended: ${run.ended})` : ''
				}${
					red.length
						? `: ${red
								.slice(0, 10)
								.map((one) => `${one.name} (${one.status})`)
								.join(', ')}${red.length > 10 ? ', …' : ''}`
						: ''
				}.`;
		const origin = this.env.QA_GARD_ORIGIN?.replace(/\/$/, '');
		return {
			text,
			project: { id: project.id, name: project.name },
			set: {
				id: run.id,
				kind: run.kind,
				...(run.flow ? { flow: run.flow } : {}),
				ended: run.ended,
				scheduled: run.scheduled === true,
				spent: run.spent,
				limit: run.limit,
			},
			passed,
			runs,
			...(origin ? { url: `${origin}/projects/${project.id}` } : {}),
		};
	}

	/**
	 * Tells the project's address how a set ended, when it has one and the set is one to tell
	 * of. Never throws: how it went is kept with the project.
	 */
	async notify(project: Project, run: SuiteRun, jobs: readonly Job[]) {
		let outcome: Outcome | undefined;
		try {
			const notify = read<Notify>(this.row(project.id).notify);
			if (!notify) return;
			const notice = this.notice(project, run, jobs);
			if (notice.passed && !notify.always) return;
			const at = new Date().toISOString();
			try {
				const response = await fetch(notify.url, {
					method: 'POST',
					headers: { 'content-type': 'application/json', 'user-agent': 'qa-gard' },
					body: JSON.stringify(notice),
					// the address was given by an owner: wherever it would send us on to was not
					redirect: 'error',
					signal: AbortSignal.timeout(NOTIFY_TIMEOUT),
				});
				await response.body?.cancel().catch(() => {});
				outcome = response.ok ? { at, ok: true } : { at, ok: false, detail: `HTTP ${response.status}` };
			} catch (error) {
				// Never the words of the error: they hold the address, which may be a secret, and
				// what answered at an address inside the network. Only the kind of failure.
				outcome = { at, ok: false, detail: failure(error) };
			}
			this.sql.prepare('update projects set notify_last = ? where id = ?').run(JSON.stringify(outcome), project.id);
		} catch {
			// the project is gone, or the server is closing: there is nobody to tell
		}
	}
}
