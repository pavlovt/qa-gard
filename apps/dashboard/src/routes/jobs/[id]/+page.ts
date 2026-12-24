import { api } from '#lib/api.js';
import type { PageLoad } from './$types';

export const load: PageLoad = async ({ fetch, params }) => {
	const details = await api(fetch).jobs.get(params.id);
	const { project, files } = await api(fetch).projects.get(details.job.projectId);
	return {
		...details,
		project,
		// the flow as it was when the run started; a job from before 0.6.0 has no copy, so the file is read
		flow: details.job.flow ?? files.flows.find((flow) => flow.id === details.job.flowId) ?? null,
		/** Whether the flow or draft of the run is still there to be edited. */
		editable: [...files.flows, ...files.drafts].some((flow) => flow.id === details.job.flowId),
	};
};
