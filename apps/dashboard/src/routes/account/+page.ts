import { api } from '#lib/api.js';
import type { PageLoad } from './$types';

export const load: PageLoad = async ({ fetch, parent }) => {
	const { session } = await parent();
	// with sign-in off there are no accounts to show
	if (!session?.required || !session.user) return { twoFactor: null, people: [], invites: [] };
	const client = api(fetch);
	const [twoFactor, people, invites] = await Promise.all([
		client.auth.twoFactor(),
		client.people.list(),
		session.user.role === 'owner' ? client.people.invites() : [],
	]);
	return { twoFactor, people, invites };
};
