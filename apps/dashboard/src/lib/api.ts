import type {
	AccountInfo,
	Breaks,
	Cell,
	Flow,
	AttemptOutcome,
	Job,
	JobEvent,
	JobStatus,
	Project,
	ProjectFiles,
} from '@qa-gard/core';

import { ApiError } from '#lib/say.js';

type Fetch = typeof fetch;

/** Calls the server. An error answer is thrown as an `ApiError`, said in the reader's language. */
async function call<T>(fetcher: Fetch, path: string, init?: RequestInit): Promise<T> {
	const response = await fetcher(`/api${path}`, init);
	if (!response.ok) {
		const problem = await response.json().catch(() => null);
		throw new ApiError(response.status, problem);
	}
	return response.status === 204 ? (undefined as T) : response.json();
}

const post = (body?: unknown): RequestInit => ({
	method: 'POST',
	...(body === undefined ? {} : { headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }),
});

export type ProjectDetails = { project: Project; files: ProjectFiles; jobs: Job[] };
/** Where the break attempts on a flow stand. */
export type BreakTable = {
	flow: Flow;
	breaks: Breaks | null;
	cells: Cell[];
	/** The last run of each variant, by the variant's id. */
	last: Record<string, { jobId: string; status: JobStatus; outcome: AttemptOutcome | null }>;
};
export type JobDetails = { job: Job; events: JobEvent[] };

/** `fetcher` is the `fetch` of a load function; elsewhere the default is right. */
export const api = (fetcher: Fetch = fetch) => ({
	status: () => call<{ executor: 'claude' | 'demo' }>(fetcher, '/status'),
	projects: {
		list: () => call<Project[]>(fetcher, '/projects'),
		add: (path: string) => call<Project>(fetcher, '/projects', post({ path })),
		get: (id: string) => call<ProjectDetails>(fetcher, `/projects/${id}`),
		remove: (id: string) => call<void>(fetcher, `/projects/${id}`, { method: 'DELETE' }),
		scan: (id: string) => call<Job>(fetcher, `/projects/${id}/scan`, post()),
		explore: (id: string) => call<Job>(fetcher, `/projects/${id}/explore`, post()),
		answer: (id: string, questionId: string, answer: string) =>
			call<void>(fetcher, `/projects/${id}/questions/${questionId}/answer`, post({ answer })),
		/** Asks the model for a draft of a flow for a goal. Nothing is saved. */
		draft: (id: string, goal: string) =>
			call<{ flow: Flow; cost: number | null }>(fetcher, `/projects/${id}/draft`, post({ goal })),
		propose: (id: string, changes: boolean) => call<Job>(fetcher, `/projects/${id}/propose`, post({ changes })),
		saveDraft: (id: string, flow: unknown, goal?: string) =>
			call<Flow>(fetcher, `/projects/${id}/drafts`, post({ flow, goal })),
		try: (id: string, flowId: string) => call<Job>(fetcher, `/projects/${id}/drafts/${flowId}/try`, post()),
		accept: (id: string, flowId: string) => call<Flow>(fetcher, `/projects/${id}/drafts/${flowId}/accept`, post()),
		reject: (id: string, flowId: string, reason?: string) =>
			call<void>(fetcher, `/projects/${id}/drafts/${flowId}/reject`, post({ reason })),
		/** Saves a flow of the suite; with `draft`, the draft of that id is accepted as edited. */
		saveFlow: (id: string, flow: unknown, draft?: string) =>
			call<Flow>(fetcher, `/projects/${id}/flows`, post({ flow, draft })),
		deleteFlow: (id: string, flowId: string) =>
			call<void>(fetcher, `/projects/${id}/flows/${flowId}`, { method: 'DELETE' }),
		reviewed: (id: string, flowId: string) => call<void>(fetcher, `/projects/${id}/flows/${flowId}/reviewed`, post()),
		breaks: (id: string, flowId: string) => call<BreakTable>(fetcher, `/projects/${id}/flows/${flowId}/breaks`),
		writeBreaks: (id: string, flowId: string) => call<Job>(fetcher, `/projects/${id}/flows/${flowId}/breaks`, post()),
		accounts: (id: string) => call<AccountInfo[]>(fetcher, `/projects/${id}/accounts`),
		saveAccount: (id: string, role: string, account: { username: string; password?: string; totp?: string }) =>
			call<AccountInfo[]>(fetcher, `/projects/${id}/accounts/${role}`, { ...post(account), method: 'PUT' }),
		removeAccount: (id: string, role: string) =>
			call<void>(fetcher, `/projects/${id}/accounts/${role}`, { method: 'DELETE' }),
		hunt: (id: string, flowId: string, turns: number) =>
			call<Job>(fetcher, `/projects/${id}/flows/${flowId}/breaks/hunt`, post({ turns })),
		runBreaks: (id: string, flowId: string) =>
			call<{ started: number; first: Job | null }>(fetcher, `/projects/${id}/flows/${flowId}/breaks/runs`, post()),
		runVariant: (id: string, flowId: string, variantId: string) =>
			call<Job>(fetcher, `/projects/${id}/flows/${flowId}/breaks/${variantId}/runs`, post()),
		deleteVariant: (id: string, flowId: string, variantId: string) =>
			call<void>(fetcher, `/projects/${id}/flows/${flowId}/breaks/${variantId}`, { method: 'DELETE' }),
		run: (id: string, flowId: string) => call<Job>(fetcher, `/projects/${id}/flows/${flowId}/runs`, post()),
	},
	jobs: {
		get: (id: string) => call<JobDetails>(fetcher, `/jobs/${id}`),
		pause: (id: string) => call<void>(fetcher, `/jobs/${id}/pause`, post()),
		reword: (id: string, stepId: string, text: string) =>
			call<void>(fetcher, `/jobs/${id}/steps/${stepId}`, post({ do: text })),
		resume: (id: string) => call<void>(fetcher, `/jobs/${id}/resume`, post()),
		stop: (id: string) => call<void>(fetcher, `/jobs/${id}/stop`, post()),
	},
});

/**
 * Follows a job: `onEvent` gets each event after `after`, and `onEnd` is called once the
 * job has ended. Returns a function that stops following.
 */
export function follow(jobId: string, after: number, onEvent: (event: JobEvent) => void, onEnd: () => void) {
	const source = new EventSource(`/api/jobs/${jobId}/events?after=${after}`);
	source.onmessage = (message) => onEvent(JSON.parse(message.data));
	source.addEventListener('end', () => {
		source.close();
		onEnd();
	});
	return () => source.close();
}
