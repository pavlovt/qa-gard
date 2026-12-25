import { randomUUID } from 'node:crypto';
import {
	existsSync,
	mkdirSync,
	readdirSync,
	readFileSync,
	renameSync,
	rmSync,
	statSync,
	unlinkSync,
	writeFileSync,
} from 'node:fs';
import { basename, dirname, isAbsolute, join, resolve } from 'node:path';
import type { ExploreResult } from '@qa-gard/browser';
import {
	answerQuestion,
	type Breaks,
	parseBreaks,
	writeBreaks,
	checkFlow,
	errorText,
	fromYaml,
	toYaml,
	type Fact,
	type Flow,
	Goals,
	guesses,
	layout,
	mergeScan,
	type Project,
	type ProjectFiles,
	parseAppModel,
	parseFlow,
	parseProjectConfig,
	parseQuestions,
	type Question,
	type Rejected,
	RejectedList,
	ReviewList,
	writeAppModel,
	writeFlow,
	writeQuestions,
} from '@qa-gard/core';
import { firstConfig, type ProposeResult, type ScanResult } from '@qa-gard/scan';
import { Injectable, inject } from 'hinojs';
import { Database } from './db.js';
import { Env } from './env.js';
import { GitService } from './git.js';
import { badRequest, conflict, notFound } from './problems.js';

type Row = {
	id: string;
	name: string;
	path: string;
	created_at: string;
	url: string | null;
	description: string | null;
	parent_id: string | null;
	branch: string | null;
};
const message = errorText;
const isYaml = (file: string) => /\.ya?ml$/.test(file);
/** The break attempts on a flow are kept beside it, as `<id>.breaks.yml`. */
const isBreaks = (file: string) => /\.breaks\.ya?ml$/.test(file);

/** A YAML file of the project as data, or undefined when there is none. */
const read = (project: Project, file: string): unknown => {
	const path = join(project.home, file);
	return existsSync(path) ? fromYaml(readFileSync(path, 'utf8')) : undefined;
};

const write = (project: Project, file: string, content: string) => writeWhole(join(project.home, file), content);

/** Writes a file of a project, given by its full path. */
export function writeWhole(path: string, content: string) {
	mkdirSync(dirname(path), { recursive: true });
	// whole or not at all: a server that ends in the middle leaves the file as it was
	const partial = `${path}.${process.pid}.tmp`;
	try {
		writeFileSync(partial, content);
		renameSync(partial, path);
	} catch (error) {
		rmSync(partial, { force: true });
		throw error;
	}
}

/** The flows in a folder, each with the name of its file. */
function flowsIn(dir: string, errors?: { file: string; error: string }[], prefix = '') {
	const found: { file: string; flow: Flow }[] = [];
	if (!existsSync(dir)) return found;
	for (const file of readdirSync(dir).sort()) {
		if (!isYaml(file) || isBreaks(file)) continue;
		try {
			found.push({ file, flow: parseFlow(readFileSync(join(dir, file), 'utf8')) });
		} catch (error) {
			errors?.push({ file: prefix + file, error: message(error) });
		}
	}
	return found;
}

/**
 * The projects qa-gard tests, flow groups among them, and their `.qa-gard` files. Git projects
 * and groups are made and removed by `GroupService`.
 */
@Injectable()
export class ProjectService {
	private sql = inject(Database).sql;
	private env = inject(Env);
	private git = inject(GitService);

	/** Whether there is a data folder: clones and checkouts need one. */
	get keeps() {
		return this.env.QA_GARD_DATA !== ':memory:';
	}

	/** Where the clone of a git project is. */
	repoDir(id: string) {
		return join(resolve(this.env.QA_GARD_DATA), 'repos', id);
	}

	/** Where the checkout of a group is. */
	checkoutDir(id: string) {
		return join(resolve(this.env.QA_GARD_DATA), 'groups', id, 'code');
	}

	private fromRow(row: Row): Project {
		// the folders qa-gard made are wherever the data folder is now
		const path = row.parent_id !== null ? this.checkoutDir(row.id) : row.url !== null ? this.repoDir(row.id) : row.path;
		return {
			id: row.id,
			name: row.name,
			path,
			createdAt: row.created_at,
			home: row.parent_id !== null ? join(dirname(path), 'files') : path,
			...(row.url === null ? {} : { url: row.url }),
			...(row.description === null ? {} : { description: row.description }),
			...(row.parent_id === null ? {} : { parentId: row.parent_id }),
			...(row.branch === null ? {} : { branch: row.branch }),
		};
	}

	/** The projects. Flow groups have a list of their own. */
	list(): Project[] {
		const rows = this.sql.prepare('select * from projects where parent_id is null order by name').all() as Row[];
		return rows.map((row) => this.fromRow(row));
	}

	get(id: string): Project {
		const row = this.sql.prepare('select * from projects where id = ?').get(id) as Row | undefined;
		if (!row) throw notFound('project_not_found', `No project with id ${id}`, { id });
		return this.fromRow(row);
	}

	/** The project, when it has flows that can be changed: not a git project, nor a group whose flows are not there yet. */
	editable(id: string): Project {
		const project = this.get(id);
		if (project.url !== undefined) {
			throw conflict('project_has_groups', `${project.name} is a git project: its flows belong to its groups`);
		}
		// writing into the folder would pass for the first copy of the branch's flows
		if (project.parentId !== undefined && !existsSync(project.home)) {
			throw conflict('group_not_ready', `${project.name} has not been prepared yet`);
		}
		return project;
	}

	setDescription(id: string, description: string) {
		this.get(id);
		this.sql.prepare('update projects set description = ? where id = ?').run(description || null, id);
	}

	/** What a set of runs of this project may spend, in US dollars; null when there is no limit. */
	limit(id: string): number | null {
		this.get(id);
		return (this.sql.prepare('select set_limit from projects where id = ?').get(id) as { set_limit: number | null })
			.set_limit;
	}

	setLimit(id: string, limit: number | null) {
		this.get(id);
		this.sql.prepare('update projects set set_limit = ? where id = ?').run(limit, id);
	}

	add(path: string): Project {
		// a relative path would be read from the folder the server was started in, which the caller cannot know
		if (!isAbsolute(path)) {
			throw badRequest('path_not_absolute', `${path} is not a full path: give the folder from the root`, { path });
		}
		const full = resolve(path);
		if (!existsSync(full) || !statSync(full).isDirectory()) {
			throw badRequest('not_a_folder', `${full} is not a folder on this machine`, { path: full });
		}
		// on Windows `D:\\Work\\App` and `d:\\work\\app` are one folder
		const same = process.platform === 'win32' ? 'path = ? collate nocase' : 'path = ?';
		if (this.sql.prepare(`select 1 from projects where ${same}`).get(full)) {
			throw conflict('project_exists', `${full} is already a project`, { path: full });
		}
		const project: Project = {
			id: randomUUID(),
			name: basename(full),
			path: full,
			createdAt: new Date().toISOString(),
			home: full,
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
			initialized: existsSync(join(project.home, layout.dir)),
			config: null,
			configError: null,
			flows: [],
			flowErrors: [],
			facts: [],
			questions: [],
			modelError: null,
			drafts: [],
			goals: [],
			review: [],
			commit: null,
		};
		const configPath = join(project.home, layout.config);
		if (existsSync(configPath)) {
			try {
				files.config = parseProjectConfig(readFileSync(configPath, 'utf8'));
			} catch (error) {
				files.configError = message(error);
			}
		}
		files.flows = flowsIn(join(project.home, layout.flows), files.flowErrors).map((found) => found.flow);
		files.drafts = flowsIn(join(project.home, layout.drafts), files.flowErrors, 'drafts/').map((found) => found.flow);
		try {
			const modelPath = join(project.home, layout.model);
			if (existsSync(modelPath)) {
				const model = parseAppModel(readFileSync(modelPath, 'utf8'));
				files.facts = model.facts;
				files.commit = model.commit ?? null;
			}
			const questionsPath = join(project.home, layout.questions);
			if (existsSync(questionsPath)) files.questions = parseQuestions(readFileSync(questionsPath, 'utf8')).questions;
			files.goals = Goals.parse(read(project, layout.goals) ?? {}).goals;
			// a flow that was deleted since needs no second look
			const ids = new Set(files.flows.map((flow) => flow.id));
			files.review = ReviewList.parse(read(project, layout.review) ?? {}).review.filter((item) => ids.has(item.flow));
		} catch (error) {
			files.modelError = message(error);
		}
		return files;
	}

	rejected(project: Project): Rejected[] {
		try {
			return RejectedList.parse(read(project, layout.rejected) ?? {}).rejected;
		} catch {
			return [];
		}
	}

	/** The commit the repository is at, or null when it is not under git. */
	commit(project: Project): string | null {
		try {
			return this.git.read(project.path, ['rev-parse', 'HEAD'], project.parentId !== undefined).trim();
		} catch {
			return null;
		}
	}

	/** The files that changed since the last scan, as lines of `git diff --name-status`, uncommitted changes included. */
	changes(project: Project): string {
		const since = this.files(project).commit;
		if (!since || !this.commit(project)) {
			throw badRequest('not_a_git_repository', `${project.name} has no scan of a git commit to compare with`, {
				project: project.name,
			});
		}
		try {
			// `since` is read from a file of the project: it must not pass for an option
			const args = [
				'diff',
				'--name-status',
				'--no-ext-diff',
				'--no-textconv',
				'--end-of-options',
				since,
				'--',
				'.',
				`:(exclude)${layout.dir}`,
			];
			return this.git.read(project.path, args, project.parentId !== undefined).trim();
		} catch (error) {
			throw badRequest('not_a_git_repository', message(error), { project: project.name });
		}
	}

	/**
	 * Refuses when the app model or the questions cannot be read. They are then taken for
	 * empty, and whatever is saved next would be written over what a person may only have to mend.
	 */
	readable(project: Project, files: ProjectFiles) {
		if (files.modelError) {
			throw conflict(
				'app_model_invalid',
				`${project.name}: ${layout.model} or ${layout.questions} cannot be read: ${files.modelError}`,
				{
					detail: files.modelError,
				},
			);
		}
	}

	/** Flows under ids that no flow and no draft has: one that is taken gets a number. `renamed`: the old id of each that changed. */
	private freeIds<T extends Flow>(project: Project, flows: readonly T[]) {
		const files = this.files(project);
		const taken = new Set([...files.flows, ...files.drafts].map((flow) => flow.id));
		const renamed = new Map<string, string>();
		const free = flows.map((flow) => {
			let id = flow.id;
			for (let n = 2; taken.has(id); n++) id = `${flow.id}-${n}`;
			taken.add(id);
			if (id !== flow.id) renamed.set(flow.id, id);
			return { ...flow, id };
		});
		return { flows: free, renamed };
	}

	/** Writes the app model and the questions into the repository's `.qa-gard` folder. */
	private saveModel(project: Project, state: { facts: Fact[]; questions: Question[]; commit?: string | null }) {
		this.readable(project, this.files(project));
		const commit = state.commit === undefined ? this.files(project).commit : state.commit;
		write(project, layout.model, writeAppModel({ ...(commit ? { commit } : {}), facts: state.facts }));
		write(project, layout.questions, writeQuestions({ questions: state.questions }));
	}

	/**
	 * Keeps what a scan found: the app model and the questions, and a first `config.yml` when
	 * there is none and the scan found where the app answers. What people answered stays.
	 */
	saveScan(project: Project, scan: ScanResult) {
		const old = this.files(project);
		this.saveModel(project, { ...mergeScan(old, scan), commit: this.commit(project) });
		// only a first config: one that a person wrote, or changed, is theirs
		const first = existsSync(join(project.home, layout.config)) ? null : firstConfig(scan);
		if (first) write(project, layout.config, first);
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
	 * what a person answered: that is only theirs to change. Its flows become drafts.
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
		// all of them, or none: an id that was taken while the walk went on gets another
		for (const flow of this.freeIds(project, found.flows).flows) this.writeDraft(project, flow);
	}

	/**
	 * Keeps what a hunt of the whole app found: each finding as a draft, a flow whose checks
	 * fail until the bug is fixed. One whose id a flow or a draft took in the meantime is given
	 * another. Returns how many were kept.
	 */
	saveFindings(project: Project, findings: readonly Flow[]): number {
		for (const finding of this.freeIds(project, findings).flows) this.writeDraft(project, finding);
		return findings.length;
	}

	/**
	 * Keeps what a proposal job found: its drafts, the goals with the drafts that cover them,
	 * new questions, and the accepted flows to look at again.
	 */
	saveProposal(project: Project, found: ProposeResult, fromChanges: boolean) {
		const old = this.files(project);
		// nothing is written before it is known that all of it can be
		this.readable(project, old);
		const { flows: drafts, renamed } = this.freeIds(project, found.drafts);
		for (const flow of drafts) this.writeDraft(project, flow);
		if (found.goals.length) {
			const goals = found.goals.map((goal) => ({
				...goal,
				flows: [
					...goal.flows,
					...Object.keys(found.covers)
						.filter((draft) => found.covers[draft] === goal.id)
						.map((draft) => renamed.get(draft) ?? draft),
				],
			}));
			write(project, layout.goals, toYaml({ goals }));
		}
		const known = new Set(old.questions.map((question) => question.id));
		const asked = found.questions.filter((question) => !known.has(question.id));
		if (asked.length) this.saveModel(project, { facts: old.facts, questions: [...old.questions, ...asked] });
		if (fromChanges) {
			write(project, layout.review, toYaml({ review: found.review }));
			// the change has been looked at: the next comparison starts from here
			this.saveModel(project, { ...this.files(project), commit: this.commit(project) });
		}
	}

	/** The flow has been looked at after a change. */
	reviewed(project: Project, flowId: string) {
		const files = this.files(project);
		// a list that could not be read is taken for empty: it must not be written over as such
		this.readable(project, files);
		const review = files.review.filter((item) => item.flow !== flowId);
		write(project, layout.review, toYaml({ review }));
	}

	private flowFile(project: Project, folder: string, flowId: string) {
		const dir = join(project.home, folder);
		const found = flowsIn(dir).find((item) => item.flow.id === flowId);
		return found ? join(dir, found.file) : null;
	}

	/** What the editor sent, as a flow, or a refusal that says what is wrong with it. */
	private valid(data: unknown): Flow {
		try {
			return checkFlow(data);
		} catch (error) {
			const issues = (error as { issues?: { path: PropertyKey[]; message: string }[] }).issues;
			const detail = issues
				? issues.map((issue) => `${issue.path.join('.')}: ${issue.message}`).join('; ')
				: message(error);
			throw badRequest('flow_invalid', detail, { detail });
		}
	}

	/** Records that a flow covers a goal. */
	private cover(project: Project, goalId: string | undefined, flowId: string) {
		if (!goalId) return;
		const goals = this.files(project).goals.map((goal) =>
			goal.id === goalId && !goal.flows.includes(flowId) ? { ...goal, flows: [...goal.flows, flowId] } : goal,
		);
		write(project, layout.goals, toYaml({ goals }));
	}

	/** Writes a draft: a flow that is not part of the suite yet. */
	writeDraft(project: Project, data: unknown, goalId?: string): Flow {
		const flow = this.valid(data);
		// before the draft is written: goals that could not be read are taken for none, and
		// recording the cover would write them over as such
		if (goalId) this.readable(project, this.files(project));
		if (this.flowFile(project, layout.flows, flow.id)) {
			throw conflict('flow_exists', `${project.name} already has a flow '${flow.id}'`, { flow: flow.id });
		}
		const file = this.flowFile(project, layout.drafts, flow.id) ?? join(project.home, layout.drafts, `${flow.id}.yml`);
		writeWhole(file, writeFlow(flow));
		this.cover(project, goalId, flow.id);
		return flow;
	}

	/** Changes one step of a draft, as a try of it reworded it. */
	rewordDraft(project: Project, flowId: string, stepId: string, text: string) {
		const draft = this.files(project).drafts.find((flow) => flow.id === flowId);
		if (!draft) return;
		this.writeDraft(project, {
			...draft,
			steps: draft.steps.map((step) => (step.id === stepId ? { ...step, do: text } : step)),
		});
	}

	/**
	 * Writes a flow of the suite: a changed one, or a draft that is accepted (`draft` names it,
	 * and its file is removed). A flow with a check that is still a guess is refused.
	 */
	saveFlow(project: Project, data: unknown, draft?: string): Flow {
		const flow = this.valid(data);
		if (guesses(flow).length) {
			throw badRequest(
				'checks_unconfirmed',
				`Confirm or reword the checks that are guesses: ${guesses(flow)
					.map((check) => check.id)
					.join(', ')}`,
				{
					checks: guesses(flow)
						.map((check) => check.id)
						.join(', '),
				},
			);
		}
		const existing = this.flowFile(project, layout.flows, flow.id);
		if (draft && existing)
			throw conflict('flow_exists', `${project.name} already has a flow '${flow.id}'`, { flow: flow.id });
		const draftFile = draft ? this.flowFile(project, layout.drafts, draft) : null;
		if (draft && !draftFile)
			throw notFound('draft_not_found', `${project.name} has no draft '${draft}'`, { flow: draft });
		// A new flow that takes the id of a draft it does not come from would leave two flows
		// with one id: the draft could then never be accepted, and its tries and the flow's
		// runs would be told apart by nobody.
		const sameId = existing ? null : this.flowFile(project, layout.drafts, flow.id);
		if (sameId && sameId !== draftFile) {
			throw conflict('draft_exists', `${project.name} already has a draft '${flow.id}'`, { flow: flow.id });
		}
		// the reason a model gave for proposing it has done its work
		const { why: _why, ...kept } = flow;
		const file = existing ?? join(project.home, layout.flows, `${flow.id}.yml`);
		writeWhole(file, writeFlow(kept));
		if (draftFile) unlinkSync(draftFile);
		return kept;
	}

	/** A draft joins the suite as it is. */
	accept(project: Project, draftId: string) {
		const draft = this.files(project).drafts.find((flow) => flow.id === draftId);
		if (!draft) throw notFound('draft_not_found', `${project.name} has no draft '${draftId}'`, { flow: draftId });
		return this.saveFlow(project, draft, draftId);
	}

	/** A draft is thrown away, and remembered so that it is not proposed again. */
	reject(project: Project, draftId: string, reason?: string) {
		const file = this.flowFile(project, layout.drafts, draftId);
		const draft = this.files(project).drafts.find((flow) => flow.id === draftId);
		if (!file || !draft)
			throw notFound('draft_not_found', `${project.name} has no draft '${draftId}'`, { flow: draftId });
		const rejected = [
			...this.rejected(project).filter((item) => item.id !== draftId),
			{ id: draft.id, title: draft.title, goal: draft.goal, ...(reason ? { reason } : {}) },
		];
		write(project, layout.rejected, toYaml({ rejected }));
		unlinkSync(file);
	}

	/** The file of the break attempts on a flow: the one that names the flow, wherever it is in the flows folder. */
	private breaksFile(project: Project, flowId: string) {
		const dir = join(project.home, layout.flows);
		const files = existsSync(dir) ? readdirSync(dir).filter(isBreaks) : [];
		for (const file of files) {
			try {
				if (parseBreaks(readFileSync(join(dir, file), 'utf8')).flow === flowId) return join(dir, file);
			} catch {
				// a file that cannot be read is reported when it is asked for by name
			}
		}
		return join(dir, `${flowId}.breaks.yml`);
	}

	/** The break attempts on a flow, or null when none were written. */
	breaks(project: Project, flowId: string): Breaks | null {
		const file = this.breaksFile(project, flowId);
		if (!existsSync(file)) return null;
		try {
			return parseBreaks(readFileSync(file, 'utf8'));
		} catch (error) {
			throw badRequest('flow_invalid', `${basename(file)}: ${message(error)}`, {
				detail: `${basename(file)}: ${message(error)}`,
			});
		}
	}

	saveBreaks(project: Project, breaks: Breaks) {
		const file = this.breaksFile(project, breaks.flow);
		writeWhole(file, writeBreaks(breaks));
	}

	/** Prunes one break attempt. */
	deleteVariant(project: Project, flowId: string, variantId: string) {
		const breaks = this.breaks(project, flowId);
		if (!breaks?.variants.some((variant) => variant.id === variantId)) {
			throw notFound('variant_not_found', `The flow '${flowId}' has no break attempt '${variantId}'`, {
				variant: variantId,
			});
		}
		this.saveBreaks(project, { ...breaks, variants: breaks.variants.filter((variant) => variant.id !== variantId) });
	}

	/** Removes a flow from the suite, with its break attempts. Its run history stays. */
	deleteFlow(project: Project, flowId: string) {
		const file = this.flowFile(project, layout.flows, flowId);
		if (!file)
			throw notFound('flow_not_found', `${project.name} has no flow '${flowId}'`, {
				project: project.name,
				flow: flowId,
			});
		unlinkSync(file);
		const breaks = this.breaksFile(project, flowId);
		if (existsSync(breaks)) unlinkSync(breaks);
	}
}
