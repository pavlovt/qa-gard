import { api } from '#lib/api.js';
import type { PageLoad } from './$types';

export const load: PageLoad = async ({ fetch, params }) => {
	const [details, table] = await Promise.all([
		api(fetch).projects.get(params.id),
		api(fetch).projects.breaks(params.id, params.flowId),
	]);
	return { ...details, ...table };
};
