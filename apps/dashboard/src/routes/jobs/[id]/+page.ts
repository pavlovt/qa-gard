import { api } from '#lib/api.js';
import type { PageLoad } from './$types';

export const load: PageLoad = async ({ fetch, params }) => {
	const details = await api(fetch).jobs.get(params.id);
	const { project, files } = await api(fetch).projects.get(details.job.projectId);
	return { ...details, project, flow: files.flows.find((flow) => flow.id === details.job.flowId) ?? null };
};
