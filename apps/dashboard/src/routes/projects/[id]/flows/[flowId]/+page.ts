import { error } from '@sveltejs/kit';
import { api } from '#lib/api.js';
import type { PageLoad } from './$types';

export const load: PageLoad = async ({ fetch, params }) => {
	const details = await api(fetch).projects.get(params.id);
	const draft = details.files.drafts.find((flow) => flow.id === params.flowId);
	const flow = draft ?? details.files.flows.find((item) => item.id === params.flowId);
	if (!flow) error(404);
	return { ...details, flow, kind: draft ? ('draft' as const) : ('flow' as const) };
};
