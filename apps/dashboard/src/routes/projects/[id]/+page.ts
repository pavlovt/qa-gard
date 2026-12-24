import { api } from '#lib/api.js';
import type { PageLoad } from './$types';

export const load: PageLoad = async ({ fetch, params }) => {
	const [project, spend] = await Promise.all([api(fetch).projects.get(params.id), api(fetch).projects.spend(params.id)]);
	return { ...project, spend };
};
