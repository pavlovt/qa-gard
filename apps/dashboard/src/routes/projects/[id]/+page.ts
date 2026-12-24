import { api, can } from '#lib/api.js';
import { groupRows } from '#lib/groups.js';
import type { PageLoad } from './$types';

export const load: PageLoad = async ({ fetch, params, parent }) => {
	const client = api(fetch);
	const [project, spend, { session }] = await Promise.all([
		client.projects.get(params.id),
		client.projects.spend(params.id),
		parent(),
	]);
	// a git project shows its groups and its app's environment; a group, to who manages git projects, its config
	const git = project.project.url !== undefined;
	const [groups, env, config] = await Promise.all([
		git ? groupRows(fetch).then((all) => all.filter((group) => group.projectId === params.id)) : [],
		git ? client.projects.envNames(params.id) : null,
		project.group && can(session, 'git.manage') ? client.groups.config(params.id) : null,
	]);
	return { ...project, spend, groups, envNames: env?.names ?? [], config: config?.text ?? null };
};
