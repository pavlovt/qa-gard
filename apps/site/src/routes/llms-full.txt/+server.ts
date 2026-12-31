import { llmsFull } from '#lib/llms.js';
import { pages, site } from '#lib/server/pages.js';

export const prerender = true;
export const trailingSlash = 'never';

export const GET = () =>
	new Response(llmsFull(pages, site()), { headers: { 'content-type': 'text/plain; charset=utf-8' } });
