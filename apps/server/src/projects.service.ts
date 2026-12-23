import { randomUUID } from 'node:crypto';
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { basename, join, resolve } from 'node:path';
import { layout, type Project, type ProjectFiles, parseFlow, parseProjectConfig } from '@qa-gard/core';
import { Injectable, inject } from 'hinojs';
import { Database } from './db.js';
import { badRequest, conflict, notFound } from './problems.js';

type Row = { id: string; name: string; path: string; created_at: string };
const fromRow = (row: Row): Project => ({ id: row.id, name: row.name, path: row.path, createdAt: row.created_at });
const message = (error: unknown) => (error instanceof Error ? error.message : String(error));

/** The repositories qa-gard tests, each registered by its path on this machine. */
@Injectable()
export class ProjectService {
	private sql = inject(Database).sql;

	list(): Project[] {
		return (this.sql.prepare('select * from projects order by name').all() as Row[]).map(fromRow);
	}

	get(id: string): Project {
		const row = this.sql.prepare('select * from projects where id = ?').get(id) as Row | undefined;
		if (!row) throw notFound('project_not_found', `No project with id ${id}`, { id });
		return fromRow(row);
	}

	add(path: string): Project {
		const full = resolve(path);
		if (!existsSync(full) || !statSync(full).isDirectory()) {
			throw badRequest('not_a_folder', `${full} is not a folder on this machine`, { path: full });
		}
		if (this.sql.prepare('select 1 from projects where path = ?').get(full)) {
			throw conflict('project_exists', `${full} is already a project`, { path: full });
		}
		const project: Project = {
			id: randomUUID(),
			name: basename(full),
			path: full,
			createdAt: new Date().toISOString(),
		};
		this.sql
			.prepare('insert into projects (id, name, path, created_at) values (?, ?, ?, ?)')
			.run(project.id, project.name, project.path, project.createdAt);
		return project;
	}

	/** Forgets the project and its run history. Nothing in the repository is touched. */
	remove(id: string) {
		this.get(id);
		this.sql.prepare('delete from projects where id = ?').run(id);
	}

	files(project: Project): ProjectFiles {
		const files: ProjectFiles = {
			initialized: existsSync(join(project.path, layout.dir)),
			config: null,
			configError: null,
			flows: [],
			flowErrors: [],
		};
		const configPath = join(project.path, layout.config);
		if (existsSync(configPath)) {
			try {
				files.config = parseProjectConfig(readFileSync(configPath, 'utf8'));
			} catch (error) {
				files.configError = message(error);
			}
		}
		const flowsDir = join(project.path, layout.flows);
		if (existsSync(flowsDir)) {
			for (const file of readdirSync(flowsDir).sort()) {
				if (!/\.ya?ml$/.test(file)) continue;
				try {
					files.flows.push(parseFlow(readFileSync(join(flowsDir, file), 'utf8')));
				} catch (error) {
					files.flowErrors.push({ file, error: message(error) });
				}
			}
		}
		return files;
	}
}
