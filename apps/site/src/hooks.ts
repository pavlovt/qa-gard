import type { Reroute } from '@sveltejs/kit/hooks';
import { deLocalizeUrl } from '#lib/paraglide/runtime.js';

// a language other than English has its tag first in the path: /es/docs/ is the page /docs/
// Paraglide also ends every path with a slash (trailingSlash is 'always'), which a path that had no
// language must not get: /_app/env.js, which SvelteKit answers itself, would become /_app/env.js/,
// and the page that asks for it in `vite dev` would never start.
export const reroute: Reroute = (request) => {
	const { pathname } = deLocalizeUrl(request.url);
	return pathname === `${request.url.pathname}/` ? request.url.pathname : pathname;
};
