import { api } from '#lib/api.js';
import { ApiError } from '#lib/say.js';
import type { PageLoad } from './$types';

// The link of an invite, or of a new password. Whoever has it is let in, once.
export const load: PageLoad = async ({ fetch, params }) => ({
	token: params.token,
	invite: await api(fetch)
		.auth.invite(params.token)
		.catch((error: unknown) => {
			// only a link the server does not know is one that no longer works: a server that
			// is down or busy must not send its holder to ask for a new one
			if (error instanceof ApiError && error.status === 404) return null;
			throw error;
		}),
});
