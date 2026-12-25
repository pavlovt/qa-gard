import { chmodSync, existsSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { Injectable, inject, type OnApplicationShutdown } from 'hinojs';
import { Env } from './env.js';

const schema = `
create table if not exists projects (
	id text primary key,
	name text not null,
	path text not null unique,
	created_at text not null
);
create table if not exists jobs (
	id text primary key,
	kind text not null,
	project_id text not null references projects(id) on delete cascade,
	flow_id text,
	status text not null,
	executor text not null,
	created_at text not null,
	finished_at text,
	flow text,
	draft integer not null default 0,
	variant_id text,
	device text
);
create index if not exists jobs_project on jobs(project_id, created_at);
create table if not exists accounts (
	project_id text not null references projects(id) on delete cascade,
	role text not null,
	username text not null,
	password text not null,
	totp text,
	email text,
	primary key (project_id, role)
);
-- what calls to a model used outside a job: drafting a flow from a goal
create table if not exists model_calls (
	project_id text not null references projects(id) on delete cascade,
	at text not null,
	data text not null
);
create table if not exists job_events (
	job_id text not null references jobs(id) on delete cascade,
	seq integer not null,
	at text not null,
	data text not null,
	primary key (job_id, seq)
);
-- a set of runs, the whole of it as JSON
create table if not exists suites (
	id text primary key,
	project_id text not null references projects(id) on delete cascade,
	created_at text not null,
	finished integer not null default 0,
	data text not null
);
`;

/** The run history, in one SQLite file. */
@Injectable()
export class Database implements OnApplicationShutdown {
	readonly sql: DatabaseSync;

	constructor() {
		const dir = inject(Env).QA_GARD_DATA;
		// the folder holds test passwords and what runs found: for this account alone, where the system has such rights
		if (dir !== ':memory:') mkdirSync(dir, { recursive: true, mode: 0o700 });
		this.sql = new DatabaseSync(dir === ':memory:' ? dir : join(dir, 'qa-gard.db'));
		// `pnpm mcp-token` and `pnpm reset-password` write to the same file: wait for them, do not fail
		this.sql.exec('pragma foreign_keys = on; pragma journal_mode = wal; pragma busy_timeout = 5000;');
		if (dir !== ':memory:') ownerOnly(dir);
		this.sql.exec(schema);
		const columnsOf = (table: 'projects' | 'jobs' | 'accounts') =>
			(this.sql.prepare(`pragma table_info(${table})`).all() as { name: string }[]).map((column) => column.name);
		// a database made before 0.6.0 has no copy of the flow with its jobs
		const columns = columnsOf('jobs');
		if (!columns.includes('flow')) this.sql.exec('alter table jobs add column flow text');
		if (!columns.includes('variant_id')) this.sql.exec('alter table jobs add column variant_id text');
		if (!columns.includes('draft')) this.sql.exec('alter table jobs add column draft integer not null default 0');
		// ... and one made before 0.19.0 has no screen with its jobs: they all ran on a desktop
		if (!columns.includes('device')) this.sql.exec('alter table jobs add column device text');
		// ... and one made before 0.11.0 has no address with its accounts
		if (!columnsOf('accounts').includes('email')) this.sql.exec('alter table accounts add column email text');
		// ... and one made before 0.17.0 has no spending limit with its projects
		if (!columnsOf('projects').includes('set_limit')) this.sql.exec('alter table projects add column set_limit real');
		// ... and one made before git projects has nothing about them and their flow groups.
		// A group is a project with a parent. Only columns are added: the table is never rebuilt.
		const project = columnsOf('projects');
		for (const [name, type] of [
			['parent_id', 'text references projects(id) on delete cascade'],
			['url', 'text'],
			['description', 'text'],
			['branch', 'text'],
			// of a group: the commit and the setup command its checkout was last prepared with
			['prepared', 'text'],
			// of a group: whether its first flows include those of the branch
			['branch_flows', 'integer not null default 1'],
			// of a git project: the environment of its app, as KEY=VALUE lines
			['app_env', 'text'],
			// of a group: the bytes its checkout and its own folder took when last measured
			['disk_bytes', 'integer'],
			// what runs by itself: when the suite starts, how the last such start went, where the end
			// of a set is told, and how the last telling went. Each is JSON.
			['schedule', 'text'],
			['schedule_last', 'text'],
			['notify', 'text'],
			['notify_last', 'text'],
		] as const) {
			if (!project.includes(name)) this.sql.exec(`alter table projects add column ${name} ${type}`);
		}
		this.sql.exec(
			'create unique index if not exists group_name on projects(parent_id, name) where parent_id is not null',
		);
		// one repository is one git project. Left out when a database of before has two: nothing is lost by it.
		try {
			this.sql.exec('create unique index if not exists projects_url on projects(url) where url is not null');
		} catch {}
		// what is read by project on every page of the dashboard
		this.sql.exec(`
			create index if not exists suites_project on suites(project_id, created_at);
			create index if not exists model_calls_project on model_calls(project_id, at);
			create index if not exists projects_parent on projects(parent_id);
		`);
	}

	/**
	 * Runs `work` so that all of what it writes is kept, or none of it. `work` must not wait
	 * for anything: the database is one connection, and whatever else ran meanwhile would be
	 * part of the same transaction. A call inside another is part of the outer one.
	 */
	transaction<T>(work: () => T): T {
		if (this.sql.isTransaction) return work();
		this.sql.exec('begin immediate');
		try {
			const result = work();
			this.sql.exec('commit');
			return result;
		} catch (error) {
			this.sql.exec('rollback');
			throw error;
		}
	}

	onApplicationShutdown() {
		this.sql.close();
	}
}

/** Takes the data folder and the database away from the other accounts of the machine. Windows keeps its own rights. */
export function ownerOnly(dir: string) {
	if (process.platform === 'win32') return;
	try {
		chmodSync(dir, 0o700);
		for (const name of ['qa-gard.db', 'qa-gard.db-wal', 'qa-gard.db-shm', 'audit.log']) {
			if (existsSync(join(dir, name))) chmodSync(join(dir, name), 0o600);
		}
	} catch {
		// a folder of another owner, or a file system without rights: the server still runs
	}
}
