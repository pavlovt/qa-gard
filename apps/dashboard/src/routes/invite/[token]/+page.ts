import { api } from '#lib/api.js';
import type { PageLoad } from './$types';

// The link of an invite, or of a new password. Whoever has it is let in, once.
export const load: PageLoad = async ({ fetch, params }) => ({
	token: params.token,
	invite: await api(fetch)
		.auth.invite(params.token)
		.catch(() => null),
});
