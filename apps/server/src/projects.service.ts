import { randomUUID } from 'node:crypto';
import {
	existsSync,
	mkdirSync,
	readdirSync,
	readFileSync,
	renameSync,
	statSync,
	unlinkSync,
	writeFileSync,
} from 'node:fs';
import { basename, join, resolve } from 'node:path';
import type { ExploreResult } from '@qa-gard/browser';
import {
	answerQuestion,
	type Fact,
	type Flow,
	layout,
	mergeScan,
	type Project,
	type ProjectFiles,
	parseAppModel,
	parseFlow,
	parseProjectConfig,
	parseQuestions,
	type Question,
	writeAppModel,
	writeFlow,
	writeQuestions,
} from '@qa-gard/core';
import type { ScanResult } from '@qa-gard/scan';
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
			facts: [],
			questions: [],
			modelError: null,
			proposed: [],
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
		try {
			const modelPath = join(project.path, layout.model);
			if (existsSync(modelPath)) files.facts = parseAppModel(readFileSync(modelPath, 'utf8')).facts;
			const questionsPath = join(project.path, layout.questions);
			if (existsSync(questionsPath)) files.questions = parseQuestions(readFileSync(questionsPath, 'utf8')).questions;
		} catch (error) {
			files.modelError = message(error);
		}
		const proposedDir = join(project.path, layout.proposed);
		if (existsSync(proposedDir)) {
			for (const file of readdirSync(proposedDir).sort()) {
				if (!/\.ya?ml$/.test(file)) continue;
				try {
					files.proposed.push(parseFlow(readFileSync(join(proposedDir, file), 'utf8')));
				} catch (error) {
					files.flowErrors.push({ file: `proposed/${file}`, error: message(error) });
				}
			}
		}
		return files;
	}

	/** Writes the app model and the questions into the repository's `.qa-gard` folder. */
	private saveModel(project: Project, state: { facts: Fact[]; questions: Question[] }) {
		mkdirSync(join(project.path, layout.knowledge), { recursive: true });
		writeFileSync(join(project.path, layout.model), writeAppModel({ facts: state.facts }));
		writeFileSync(join(project.path, layout.questions), writeQuestions({ questions: state.questions }));
	}

	/**
	 * Keeps what a scan found: the app model and the questions, and a first `config.yml` when
	 * there is none and the scan found where the app answers. What people answered stays.
	 */
	saveScan(project: Project, scan: ScanResult) {
		const old = this.files(project);
		this.saveModel(project, mergeScan(old, scan));
		const configPath = join(project.path, layout.config);
		if (!existsSync(configPath) && scan.baseUrl) {
			const start = scan.start
				? `# The scan found this command to start the app: ${scan.start.replace(/\s+/g, ' ')}\n`
				: '';
			writeFileSync(configPath, `# Written by the scan. Check the address.\n${start}baseUrl: ${scan.baseUrl}\n`);
		}
	}

	/** Keeps an answer: with its question, and as a fact the model is given. */
	answer(project: Project, questionId: string, answer: string) {
		const state = answerQuestion(this.files(project), questionId, answer);
		if (!state)
			throw notFound('question_not_found', `${project.name} has no question '${questionId}'`, { question: questionId });
		this.saveModel(project, state);
	}

	/**
	 * Keeps what an exploration saw. A fact with the id of an earlier one replaces it, except
	 * what a person answered: that is only theirs to change. Its flows wait to be accepted.
	 */
	saveExploration(project: Project, found: ExploreResult) {
		const old = this.files(project);
		const answered = new Set(old.facts.filter((fact) => fact.source.startsWith('answer:')).map((fact) => fact.id));
		const seen = found.facts.filter((fact) => !answered.has(fact.id));
		const replaced = new Set(seen.map((fact) => fact.id));
		this.saveModel(project, {
			facts: [...old.facts.filter((fact) => !replaced.has(fact.id)), ...seen],
			questions: old.questions,
		});
		if (found.flows.length) mkdirSync(join(project.path, layout.proposed), { recursive: true });
		for (const flow of found.flows) this.writeProposed(project, flow);
	}

	writeProposed(project: Project, flow: Flow) {
		mkdirSync(join(project.path, layout.proposed), { recursive: true });
		writeFileSync(join(project.path, layout.proposed, `${flow.id}.yml`), writeFlow(flow));
	}

	/** The file of a proposed flow, whose id is checked against the flows that are there. */
	private proposedFile(project: Project, flowId: string) {
		const flow = this.files(project).proposed.find((f) => f.id === flowId);
		const dir = join(project.path, layout.proposed);
		const file = flow && readdirSync(dir).find((name) => /\.ya?ml$/.test(name) && safeId(dir, name) === flowId);
		if (!file)
			throw notFound('proposed_not_found', `${project.name} has no proposed flow '${flowId}'`, { flow: flowId });
		return join(dir, file);
	}

	/** A proposed flow becomes a flow of the project. */
	accept(project: Project, flowId: string) {
		const from = this.proposedFile(project, flowId);
		if (this.files(project).flows.some((flow) => flow.id === flowId)) {
			throw conflict('flow_exists', `${project.name} already has a flow '${flowId}'`, { flow: flowId });
		}
		mkdirSync(join(project.path, layout.flows), { recursive: true });
		renameSync(from, join(project.path, layout.flows, `${flowId}.yml`));
	}

	/** A proposed flow is thrown away. */
	reject(project: Project, flowId: string) {
		unlinkSync(this.proposedFile(project, flowId));
	}
}

/** The id of the flow in a file, or null when the file cannot be read as a flow. */
function safeId(dir: string, name: string) {
	try {
		return parseFlow(readFileSync(join(dir, name), 'utf8')).id;
	} catch {
		return null;
	}
}
