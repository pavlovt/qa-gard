import { redirect } from '@sveltejs/kit';
import { resolve } from '$app/paths';
import { api } from '#lib/api.js';
import type { LayoutLoad } from './$types';

// A single-page app: the server only serves files, and every page is drawn in the browser.
export const ssr = false;
export const prerender = false;

/** The pages someone who is not signed in may open. */
const open = (path: string) => path === resolve('/login') || path.startsWith(`${resolve('/')}invite/`);

// Asked on every navigation, so a session that ended is noticed. When the server cannot be
// reached the pages still fail to load, but the layout says why.
export const load: LayoutLoad = async ({ fetch, url }) => {
	const client = api(fetch);
	const session = await client.session().catch(() => null);
	const signedIn = session !== null && (!session.required || session.user !== null);
	if (session && !signedIn && !open(url.pathname)) redirect(307, resolve('/login'));
	if (signedIn && url.pathname === resolve('/login')) redirect(307, resolve('/'));
	return { session, server: signedIn ? await client.status().catch(() => null) : null };
};
