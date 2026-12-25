import { parse, stringify } from 'yaml';
import { z } from 'zod';
import type { JobEventData, JobStatus } from './job.js';
import { CodedError, message } from './message.js';
import type { RunControl } from './run.js';

const Id = z.string().regex(/^[a-z0-9][a-z0-9-]*$/, 'use lower-case letters, digits and hyphens');

/** What a fact or a question is about. */
export const topics = ['start', 'routes', 'roles', 'login', 'forms', 'data', 'tests', 'other'] as const;
export const Topic = z.enum(topics);
export type Topic = z.infer<typeof Topic>;

/**
 * One thing known about the tested app. Every fact says where it came from:
 * `file:src/routes.ts` (the scan read it there), `answer:<question id>` (a person said so),
 * or `browser:/admin/login` (it was seen in the running app by a visitor;
 * `browser:/admin as staff` when it was seen logged in).
 */
export const Fact = z.object({
	id: Id,
	topic: Topic,
	fact: z.string().min(1),
	source: z.string().regex(/^(file|answer|browser):.+/, 'file:<path>, answer:<question id> or browser:<path>'),
});
export type Fact = z.infer<typeof Fact>;

/** The source of a fact seen in the running app, by a visitor or by a role that was logged in. */
export const seenAt = (page: string, role?: string) =>
	`browser:${page.startsWith('/') ? page : `/${page}`}${role ? ` as ${role}` : ''}`;

/** Who saw a fact in the running app: a role, or `visitor`. Null for a fact that does not come from there. */
export const seenBy = (fact: Fact) =>
	fact.source.startsWith('browser:') ? (fact.source.match(/ as ([a-z0-9-]+)$/)?.[1] ?? 'visitor') : null;

/** `.qa-gard/knowledge/app.yml`: the app model. */
export const AppModel = z.object({
	/** The commit the scan read, when the repository is under git. */
	commit: z
		.string()
		.regex(/^[0-9a-f]{7,40}$/)
		.optional(),
	facts: z.array(Fact).default([]),
});
export type AppModel = z.infer<typeof AppModel>;

/** Something the scan could not find out, for a person to answer. */
export const Question = z.object({
	id: Id,
	topic: Topic,
	question: z.string().min(1),
	/** Why the answer matters for testing. */
	why: z.string().min(1),
	answer: z.string().min(1).optional(),
});
export type Question = z.infer<typeof Question>;

/** `.qa-gard/questions.yml`. */
export const Questions = z.object({ questions: z.array(Question).default([]) });
export type Questions = z.infer<typeof Questions>;

/** Something a user of the app is there to do, whatever the pages are: "get a refund for an order". */
export const Goal = z.object({
	id: Id,
	goal: z.string().min(1),
	role: z.string().min(1).optional(),
	/** The flows and drafts that cover it. A goal is covered when one of them is an accepted flow. */
	flows: z.array(Id).default([]),
});
export type Goal = z.infer<typeof Goal>;
/** `.qa-gard/knowledge/goals.yml`. */
export const Goals = z.object({ goals: z.array(Goal).default([]) });

/** A draft somebody rejected. It is kept so that it is not proposed again. */
export const Rejected = z.object({ id: Id, title: z.string(), goal: z.string(), reason: z.string().min(1).optional() });
export type Rejected = z.infer<typeof Rejected>;
/** `.qa-gard/rejected.yml`. */
export const RejectedList = z.object({ rejected: z.array(Rejected).default([]) });

/** An accepted flow that a change in the code may have affected. qa-gard never edits it: a person looks. */
export const Review = z.object({ flow: Id, why: z.string().min(1) });
export type Review = z.infer<typeof Review>;
/** `.qa-gard/review.yml`. */
export const ReviewList = z.object({ review: z.array(Review).default([]) });

function unique<T extends { id: string }>(items: T[], what: string) {
	const seen = new Set<string>();
	for (const item of items) {
		if (seen.has(item.id)) throw new Error(`The ${what} id '${item.id}' is used twice`);
		seen.add(item.id);
	}
	return items;
}

export function parseAppModel(text: string): AppModel {
	const model = AppModel.parse(parse(text) ?? {});
	unique(model.facts, 'fact');
	return model;
}

export function parseQuestions(text: string): Questions {
	const questions = Questions.parse(parse(text) ?? {});
	unique(questions.questions, 'question');
	return questions;
}

const header = (lines: string[]) => `${lines.map((line) => `# ${line}`).join('\n')}\n`;

export const writeAppModel = (model: AppModel) =>
	header([
		'What qa-gard knows about this app. Each fact says where it came from:',
		'file:<path> (the scan), answer:<question id> (a person), browser:<path> (seen in the running app; with "as <role>", when logged in).',
		'You can edit this file by hand: a scan keeps facts that came from an answer.',
	]) + stringify(model, { lineWidth: 100 });

export const writeQuestions = (questions: Questions) =>
	header(['What the scan could not find out. Answer in the dashboard, or add `answer:` here.']) +
	stringify(questions, { lineWidth: 100 });

/**
 * A new scan replaces what the last scan found, and keeps what people said and what was
 * seen in the running app: facts from an answer or from the browser stay, and so does a
 * question that was answered, with its answer.
 */
export function mergeScan(
	old: { facts: Fact[]; questions: Question[] },
	scanned: { facts: Fact[]; questions: Question[] },
): { facts: Fact[]; questions: Question[] } {
	const kept = old.facts.filter((fact) => fact.source.startsWith('answer:') || fact.source.startsWith('browser:'));
	const keptIds = new Set(kept.map((fact) => fact.id));
	const answered = old.questions.filter((question) => question.answer);
	const answeredIds = new Set(answered.map((question) => question.id));
	return {
		facts: [...scanned.facts.filter((fact) => !keptIds.has(fact.id)), ...kept],
		questions: [...answered, ...scanned.questions.filter((question) => !answeredIds.has(question.id))],
	};
}

/** The answer to a question, as the question and as a fact the model can use. */
export function answerQuestion(
	state: { facts: Fact[]; questions: Question[] },
	id: string,
	answer: string,
): { facts: Fact[]; questions: Question[] } | null {
	const question = state.questions.find((q) => q.id === id);
	if (!question) return null;
	const fact: Fact = {
		id: `answer-${id}`,
		topic: question.topic,
		fact: `${question.question} ${answer}`,
		source: `answer:${id}`,
	};
	return {
		questions: state.questions.map((q) => (q.id === id ? { ...q, answer } : q)),
		facts: [...state.facts.filter((f) => f.id !== fact.id), fact],
	};
}

/** The facts as lines for a model: "[login] The admin logs in at /admin/login (file:src/auth.ts)". */
export const factLines = (facts: Fact[]) => facts.map((fact) => `[${fact.topic}] ${fact.fact} (${fact.source})`);

class Stopped extends Error {}

/** What a task that is not a run of a flow gets: how to report, wait out a pause, and stop. */
export type TaskContext = {
	signal: AbortSignal;
	emit: (event: JobEventData) => void;
	/** Call between the task's own steps: waits while the job is paused, throws when it is stopped. */
	checkpoint: () => Promise<void>;
};

/** How long a stopped task is given to end its work, in milliseconds. */
const STOP_WAIT = 30_000;

/**
 * Runs a scan or an exploration as a job: it reports `running`, and ends as `passed` when
 * the work returns, `stopped` when the job was stopped, and `error` when the work throws.
 */
export async function runTask(
	control: RunControl,
	emit: (event: JobEventData) => void,
	work: (context: TaskContext) => Promise<void>,
): Promise<JobStatus> {
	const end = (status: JobStatus, reason?: ReturnType<typeof message>) => {
		emit({ type: 'status', status, ...(reason ? { reason } : {}) });
		return status;
	};
	const checkpoint = async () => {
		if (control.stopped) throw new Stopped();
		let waited = false;
		await control.gate(() => {
			waited = true;
			emit({ type: 'status', status: 'paused' });
		});
		if (control.stopped) throw new Stopped();
		if (waited) emit({ type: 'status', status: 'running' });
	};
	let working: Promise<void> | undefined;
	try {
		emit({ type: 'status', status: 'running' });
		await new Promise<void>((resolve, reject) => {
			const stop = () => reject(new Stopped());
			if (control.stopped) return stop();
			control.signal.addEventListener('abort', stop, { once: true });
			working = work({ signal: control.signal, emit, checkpoint });
			working.then(resolve, reject).finally(() => control.signal.removeEventListener('abort', stop));
		});
		return end('passed');
	} catch (error) {
		if (error instanceof Stopped || control.stopped) {
			const status = end('stopped');
			// The stop is told at once, but the task is over only when its work is: whoever
			// waits for it (to delete the project's files, to close the database) must not be
			// overtaken by a last write. Work that does not end is not waited for without end.
			let timer: ReturnType<typeof setTimeout> | undefined;
			const late = new Promise<void>((resolve) => {
				timer = setTimeout(resolve, STOP_WAIT);
			});
			await Promise.race([working?.catch(() => {}), late]);
			clearTimeout(timer);
			return status;
		}
		if (error instanceof CodedError) return end('error', error.asMessage);
		return end('error', message('unexpected', { detail: error instanceof Error ? error.message : String(error) }));
	}
}

/** Data as the text of a `.qa-gard` file, and back. */
export const toYaml = (data: unknown) => stringify(data, { lineWidth: 100 });
export const fromYaml = (text: string): unknown => parse(text) ?? {};

/**
 * A refusal of the Claude API as something qa-gard can say: a key that is refused, a rate
 * limit, an API that is down, a prompt that is too long. Anything else is returned as it
 * came, a stop of the request included.
 */
export function modelError(error: unknown): unknown {
	const status = (error as { status?: unknown } | null)?.status;
	if (typeof status !== 'number') return error;
	if (status === 401 || status === 403) return new CodedError('model_key_refused');
	if (status === 429) return new CodedError('model_rate_limited');
	if (status >= 500) return new CodedError('model_overloaded', { status });
	const said = error instanceof Error ? error.message : '';
	if ((status === 400 || status === 413) && /too long|too large|context (window|length)/i.test(said)) {
		return new CodedError('model_prompt_too_long');
	}
	return error;
}
