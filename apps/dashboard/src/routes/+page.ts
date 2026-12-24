import { api } from '#lib/api.js';
import { groupRows } from '#lib/groups.js';
import type { PageLoad } from './$types';

export const load: PageLoad = async ({ fetch }) => {
	const [projects, groups] = await Promise.all([api(fetch).projects.list(), groupRows(fetch)]);
	return { projects, groups };
};
