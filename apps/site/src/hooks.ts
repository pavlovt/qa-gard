import type { Reroute } from '@sveltejs/kit/hooks';
import { deLocalizeUrl } from '#lib/paraglide/runtime.js';

// a language other than English has its tag first in the path: /es/docs/ is the page /docs/
export const reroute: Reroute = (request) => deLocalizeUrl(request.url).pathname;
