import { api } from '#lib/api.js';
import type { PageLoad } from './$types';

export const load: PageLoad = async ({ fetch, params, url }) => {
	const details = await api(fetch).projects.get(params.id);
	// a goal of the app model the new flow is for
	const goal = details.files.goals.find((item) => item.id === url.searchParams.get('goal')) ?? null;
	return { ...details, goal };
};
