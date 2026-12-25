import { api, can } from '#lib/api.js';
import type { PageLoad } from './$types';

export const load: PageLoad = async ({ fetch, parent }) => {
	const { session } = await parent();
	// with sign-in off there are no accounts to show
	if (!session?.required || !session.user) {
		return { twoFactor: null, people: [], invites: [], roles: null, sessions: [], audit: [] };
	}
	const client = api(fetch);
	const manager = can(session, 'people.manage');
	const [twoFactor, people, invites, roles, sessions, audit] = await Promise.all([
		client.auth.twoFactor(),
		client.people.list(),
		manager ? client.people.invites() : [],
		client.people.roles(),
		client.people.sessions(),
		manager ? client.people.audit(50) : [],
	]);
	return { twoFactor, people, invites, roles, sessions, audit };
};
