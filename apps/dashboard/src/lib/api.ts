import type { Job, JobEvent, Project, ProjectFiles } from '@qa-gard/core';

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
		accept: (id: string, flowId: string) => call<void>(fetcher, `/projects/${id}/proposed/${flowId}/accept`, post()),
		reject: (id: string, flowId: string) =>
			call<void>(fetcher, `/projects/${id}/proposed/${flowId}`, { method: 'DELETE' }),
		run: (id: string, flowId: string) => call<Job>(fetcher, `/projects/${id}/flows/${flowId}/runs`, post()),
	},
	jobs: {
		get: (id: string) => call<JobDetails>(fetcher, `/jobs/${id}`),
		pause: (id: string) => call<void>(fetcher, `/jobs/${id}/pause`, post()),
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
