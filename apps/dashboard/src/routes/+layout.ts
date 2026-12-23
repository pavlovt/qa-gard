import { api } from '#lib/api.js';
import type { LayoutLoad } from './$types';

// A single-page app: the server only serves files, and every page is drawn in the browser.
export const ssr = false;
export const prerender = false;

// When the server cannot be reached the pages still fail to load, but the layout says why.
export const load: LayoutLoad = async ({ fetch }) => ({
	server: await api(fetch)
		.status()
		.catch(() => null),
});
