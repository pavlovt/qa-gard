import { api, can } from '#lib/api.js';
import type { PageLoad } from './$types';

export const load: PageLoad = async ({ fetch, parent }) => {
	const { session } = await parent();
	// with sign-in off there are no accounts to show
	if (!session?.required || !session.user) return { twoFactor: null, people: [], invites: [], roles: null };
	const client = api(fetch);
	const [twoFactor, people, invites, roles] = await Promise.all([
		client.auth.twoFactor(),
		client.people.list(),
		can(session, 'people.manage') ? client.people.invites() : [],
		client.people.roles(),
	]);
	return { twoFactor, people, invites, roles };
};
