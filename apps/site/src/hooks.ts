import type { Reroute } from '@sveltejs/kit/hooks';
import { deLocalizeUrl } from '#lib/paraglide/runtime.js';

// /bg/docs/ is the page /docs/, in Bulgarian
export const reroute: Reroute = (request) => deLocalizeUrl(request.url).pathname;
