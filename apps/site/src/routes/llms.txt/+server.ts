import { llmsTxt } from '#lib/llms.js';
import { m } from '#lib/paraglide/messages.js';
import { pages, site } from '#lib/server/pages.js';

export const prerender = true;
export const trailingSlash = 'never';

/** The guides for coding agents: one line each, with the address of the page's Markdown. */
export const GET = () =>
	new Response(llmsTxt(pages, m.site_description({}, { locale: 'en' }), site()), {
		headers: { 'content-type': 'text/plain; charset=utf-8' },
	});
