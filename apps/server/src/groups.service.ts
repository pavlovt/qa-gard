import { createHash, randomUUID } from 'node:crypto';
import {
	copyFileSync,
	existsSync,
	lstatSync,
	mkdirSync,
	readdirSync,
	readFileSync,
	renameSync,
	rmSync,
	writeFileSync,
} from 'node:fs';
import { lstat, opendir, rm } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { parseEnv } from 'node:util';
import {
	CodedError,
	errorText,
	layout,
	message,
	type Project,
	type ProjectConfig,
	parseProjectConfig,
	type TaskContext,
} from '@qa-gard/core';
import { runCommand } from '@qa-gard/core/app';
import { Injectable, inject } from 'hinojs';
import { Database } from './db.js';
import { GitError, GitService } from './git.js';
import { badRequest, conflict } from './problems.js';
import { ProjectService } from './projects.service.js';

const removal = { recursive: true, force: true, maxRetries: 5, retryDelay: 200 } as const;

/** What a refusal of git says in English, beside its code. */
function refusal(error: unknown) {
	if (!(error instanceof GitError)) return error;
	const { code, params = {} } = error;
	const detail =
		code === 'git_url_invalid'
			? 'Only https://, ssh:// and user@host:path addresses without a password are taken'
			: code === 'branch_not_found'
				? `The repository has no branch '${params.branch}'`
				: `git ${params.command} failed: ${params.detail}`;
	return badRequest(code, detail, error.params);
}

/** Copies a folder as it is, but only what is a file or a folder: a link could point at anything. */
function copyPlain(from: string, to: string, skip: readonly string[] = []) {
	mkdirSync(to, { recursive: true });
	for (const entry of readdirSync(from, { withFileTypes: true })) {
		if (skip.includes(entry.name)) continue;
		if (entry.isDirectory()) copyPlain(join(from, entry.name), join(to, entry.name));
		else if (entry.isFile()) copyFileSync(join(from, entry.name), join(to, entry.name));
	}
}

/**
 * Git projects and their flow groups: their rows, their folders and the preparing of a
 * checkout. Under the data folder, `repos/<project>` is the clone of a git project,
 * `groups/<group>/code` the checkout of a group and `groups/<group>/files` its `.qa-gard`.
 * What runs, and what is going on, is the business of `JobService`.
 */
@Injectable()
export class GroupService {
	private sql = inject(Database).sql;
	private git = inject(GitService);
	private projects = inject(ProjectService);
	/** The projects and groups that are being deleted: nothing new starts for them. */
	readonly removing = new Set<string>();

	/** Clones nothing: that waits for the first group. Only asks whether this machine can read the repository. */
	async addProject(url: string, description?: string): Promise<Project> {
		if (!this.projects.keeps) {
			throw badRequest('groups_need_data', 'Git projects need a data folder, and QA_GARD_DATA is :memory:');
		}
		const taken = () => this.sql.prepare('select 1 from projects where url = ?').get(url);
		const refuseTaken = () => {
			if (taken()) throw conflict('project_exists', `${url} is already a project`, { path: url });
		};
		try {
			this.git.checkUrl(url);
			refuseTaken();
			await this.git.lsRemote(url);
		} catch (error) {
			throw refusal(error);
		}
		// again: the same address may have been added while git was asking
		refuseTaken();
		const id = randomUUID();
		const name =
			url
				.replace(/\/+$/, '')
				.split(/[/:]/)
				.pop()
				?.replace(/\.git$/, '') || url;
		this.sql
			.prepare('insert into projects (id, name, path, created_at, url, description) values (?, ?, ?, ?, ?, ?)')
			.run(id, name, this.projects.repoDir(id), new Date().toISOString(), url, description || null);
		return this.projects.get(id);
	}

	/** Adds the row of a group. Its checkout is made by preparing it. */
	async create(input: {
		projectId: string;
		name: string;
		branch: string;
		limit?: number;
		branchFlows: boolean;
	}): Promise<Project> {
		const { projectId, name, branch } = input;
		const { url } = this.gitProject(projectId);
		try {
			await this.git.checkBranch(branch);
			// asked now: a mistyped name would only show when the group is prepared, as a group that is never ready
			const branches = await this.git.lsRemote(url as string);
			if (!branches.includes(branch)) throw new GitError('branch_not_found', { branch });
		} catch (error) {
			throw refusal(error);
		}
		// looked at after the wait: the project may be on its way out by now
		this.gitProject(projectId);
		if (this.removing.has(projectId)) throw conflict('group_busy', 'The project is being deleted');
		if (this.sql.prepare('select 1 from projects where parent_id = ? and name = ?').get(projectId, name)) {
			throw conflict('group_exists', `The project already has a group '${name}'`, { name });
		}
		const id = randomUUID();
		this.sql
			.prepare(
				'insert into projects (id, name, path, created_at, parent_id, branch, set_limit, branch_flows) values (?, ?, ?, ?, ?, ?, ?, ?)',
			)
			.run(
				id,
				name,
				this.projects.checkoutDir(id),
				new Date().toISOString(),
				projectId,
				branch,
				input.limit ?? null,
				input.branchFlows ? 1 : 0,
			);
		return this.projects.get(id);
	}

	private gitProject(id: string): Project {
		const project = this.projects.get(id);
		if (project.url === undefined) throw badRequest('not_a_git_project', `${project.name} is not a git project`);
		return project;
	}

	/** The group with this id, or a refusal. */
	get(id: string): Project {
		const project = this.projects.get(id);
		if (project.parentId === undefined) throw badRequest('not_a_group', `${project.name} is not a flow group`);
		return project;
	}

	/** The groups of all projects, or of one, by project and name. */
	list(projectId?: string): Project[] {
		const rows = this.sql
			.prepare(
				`select g.id as id from projects g join projects p on p.id = g.parent_id
				where ? is null or p.id = ? order by p.name, p.id, g.name`,
			)
			.all(projectId ?? null, projectId ?? null) as { id: string }[];
		return rows.map((row) => this.projects.get(row.id));
	}

	/**
	 * The commit a group is prepared at and, below it, what stands for the setup command and the
	 * environment it ran with; null while the group is not ready.
	 */
	prepared(id: string): string | null {
		const row = this.sql.prepare('select prepared from projects where id = ?').get(id) as
			| { prepared: string | null }
			| undefined;
		return row?.prepared ?? null;
	}

	/** What `prepared` holds. The environment only as a hash, and only for a setup that was to see it. */
	private preparedKey(sha: string, setup: string, env: Record<string, string>): string {
		if (!setup) return `${sha}\n`;
		const hash = createHash('sha256');
		return `${sha}\n${hash.update(JSON.stringify([setup, Object.entries(env).sort()])).digest('hex')}`;
	}

	/** Whether the setup line or the environment changed since the group was prepared, so that setup is due. */
	setupDue(group: Project, config: ProjectConfig): boolean {
		const setup = config.start?.setup;
		const prepared = this.prepared(group.id);
		if (!setup || prepared === null) return false;
		return prepared !== this.preparedKey(prepared.split('\n')[0] as string, setup, this.appEnv(group));
	}

	/** The bytes a group's checkout and its own folder took when last measured; null before that. */
	disk(id: string): number | null {
		const row = this.sql.prepare('select disk_bytes from projects where id = ?').get(id) as
			| { disk_bytes: number | null }
			| undefined;
		return row?.disk_bytes ?? null;
	}

	/**
	 * Measures what a group takes on disk, and keeps the number. A checkout with what its setup
	 * installed is large and takes a while to walk, so this is done after a preparing, never
	 * for a page. A file that goes while it is counted is left out.
	 */
	async measure(group: Project): Promise<number> {
		const sizeOf = async (dir: string): Promise<number> => {
			let bytes = 0;
			const entries = await opendir(dir).catch(() => null);
			if (!entries) return 0;
			for await (const entry of entries) {
				const path = join(dir, entry.name);
				// a link is counted as itself: what it points at is counted where it is, or is not the group's
				if (entry.isDirectory()) bytes += await sizeOf(path);
				else bytes += (await lstat(path).catch(() => null))?.size ?? 0;
			}
			return bytes;
		};
		const bytes = (await sizeOf(group.path)) + (await sizeOf(group.home));
		this.sql.prepare('update projects set disk_bytes = ? where id = ?').run(bytes, group.id);
		return bytes;
	}

	private setPrepared(id: string, value: string | null) {
		this.sql.prepare('update projects set prepared = ? where id = ?').run(value, id);
	}

	private envText(projectId: string): string {
		const row = this.sql.prepare('select app_env from projects where id = ?').get(projectId) as
			| { app_env: string | null }
			| undefined;
		return row?.app_env ?? '';
	}

	/** What the setup and the app of a group get in their environment. */
	appEnv(group: Project): Record<string, string> {
		return parseEnv(this.envText(group.parentId as string)) as Record<string, string>;
	}

	/** The names of the variables of a git project's app. The values are never given out. */
	envNames(projectId: string): string[] {
		this.gitProject(projectId);
		return Object.keys(parseEnv(this.envText(projectId)));
	}

	/** The branches the repository of a git project has now, by name: what a new group can test. */
	async branches(projectId: string): Promise<string[]> {
		const { url } = this.gitProject(projectId);
		try {
			return (await this.git.lsRemote(url as string)).sort((a, b) => a.localeCompare(b));
		} catch (error) {
			throw refusal(error);
		}
	}

	/** Keeps the app's environment of a git project; an empty text takes it away. */
	setEnv(projectId: string, text: string) {
		this.gitProject(projectId);
		const names = Object.keys(parseEnv(text));
		// `parseEnv` drops a line it cannot read without a word: every line has to be a variable, a
		// comment or blank. A quoted value may go over several lines, so those are taken out first.
		const lines = text.replace(/=[ \t]*(["'`])[\s\S]*?\1/g, '=').split(/\r?\n/);
		if (text.includes('\0') || lines.some((line) => !/^\s*($|#|(export\s+)?[A-Za-z_]\w*\s*=)/.test(line))) {
			// without the text: it holds secrets
			throw badRequest('env_invalid', 'The environment has to be lines of KEY=VALUE');
		}
		this.sql.prepare('update projects set app_env = ? where id = ?').run(names.length ? text : null, projectId);
	}

	/** The group's `config.yml` as it is written, or null when it has none. */
	config(group: Project): string | null {
		const file = join(group.home, layout.config);
		return existsSync(file) ? readFileSync(file, 'utf8') : null;
	}

	saveConfig(group: Project, text: string) {
		try {
			parseProjectConfig(text);
		} catch (error) {
			const detail = errorText(error);
			throw badRequest('config_invalid', detail, { detail });
		}
		const file = join(group.home, layout.config);
		mkdirSync(dirname(file), { recursive: true });
		writeFileSync(file, text);
	}

	/**
	 * Brings the checkout of a group to the tip of its branch and runs the setup when the
	 * commit, the command or the app environment changed. The first time, the branch's `.qa-gard` is copied into
	 * the group's own folder; later commits to it are not taken over.
	 */
	async prepare(group: Project, { signal, emit }: TaskContext): Promise<void> {
		const projectId = group.parentId as string;
		const branch = group.branch as string;
		const { url } = this.projects.get(projectId);
		const repo = this.projects.repoDir(projectId);
		const log = (code: Parameters<typeof message>[0], params?: Record<string, string>) => {
			// after a stop the job has ended: nothing more is said
			signal.throwIfAborted();
			emit({ type: 'log', message: message(code, params) });
		};
		try {
			await this.git.sync(url as string, repo, signal);
			log('prepare_fetched');
			const sha = await this.git.resolveBranch(repo, branch, signal);
			const before = this.prepared(group.id);
			// from here on the checkout is not what was prepared, until all of this has ended well
			this.setPrepared(group.id, null);
			const made = await this.git.addWorktree(repo, group.path, sha, signal);
			if (!made) {
				const changed = await this.git.changed(repo, group.path, signal);
				if (changed.length) {
					const more = changed.length > 10 ? `, +${changed.length - 10}` : '';
					log('prepare_reset', { files: `${changed.slice(0, 10).join(', ')}${more}` });
				}
				await this.git.checkout(repo, group.path, sha, signal);
			}
			log('prepare_checkout', { branch, commit: sha.slice(0, 10) });
			this.copyFirst(group);
			const setup = this.projects.files(group).config?.start?.setup ?? '';
			// read once: what is saved while the setup runs has not been seen by it
			const env = this.appEnv(group);
			const wanted = this.preparedKey(sha, setup, env);
			// a checkout that was just made holds nothing of what an earlier setup installed
			if (setup && (made || before !== wanted)) {
				log('prepare_setup', { command: setup });
				const began = Date.now();
				await runCommand({ command: setup, cwd: group.path, env, drop: ['PORT'], signal });
				// the command says nothing while it runs: its end is the first sign that it was not stuck
				log('prepare_setup_done', { seconds: String(Math.round((Date.now() - began) / 1000)) });
			}
			signal.throwIfAborted();
			this.setPrepared(group.id, wanted);
		} catch (error) {
			if (error instanceof GitError) throw new CodedError(error.code, error.params);
			throw error;
		}
	}

	/** The group's first `.qa-gard`, from the checkout. Its own folder being there says that this was done. */
	private copyFirst(group: Project) {
		if (existsSync(group.home)) return;
		const made = `${group.home}.tmp`;
		rmSync(made, removal);
		mkdirSync(made, { recursive: true });
		const from = join(group.path, layout.dir);
		if (lstatSync(from, { throwIfNoEntry: false })?.isDirectory()) {
			const { branch_flows } = this.sql.prepare('select branch_flows from projects where id = ?').get(group.id) as {
				branch_flows: number;
			};
			const skip = branch_flows ? [] : [layout.flows, layout.drafts].map((folder) => folder.split('/')[1] as string);
			copyPlain(from, join(made, layout.dir), skip);
		}
		// whole or not at all
		renameSync(made, group.home);
	}

	/**
	 * Removes what a group or a git project has on disk. A path project has nothing of
	 * qa-gard's there. When something stays, this throws, and the row is to be kept.
	 */
	async removeFiles(project: Project) {
		try {
			if (project.parentId !== undefined) {
				await this.git.removeWorktree(this.projects.repoDir(project.parentId), project.path);
				await rm(dirname(project.path), removal);
			} else if (project.url !== undefined) {
				await rm(project.path, removal);
				await rm(`${project.path}.tmp`, removal);
			}
		} catch (error) {
			const detail = errorText(error);
			throw conflict('group_delete_failed', `Not all files could be removed: ${detail}`, { detail });
		}
	}
}
