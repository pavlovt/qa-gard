import { resolve } from '$app/paths';
import { guides } from '#lib/guides.js';
import { m } from '#lib/paraglide/messages.js';
import { origin } from '#lib/site.js';

export const prerender = true;
export const trailingSlash = 'never';

/** The guides for coding agents: one line each, with the address of the page. */
export const GET = () => {
	const lines = guides.map(
		(guide) => `- [${guide.title}](${origin}${resolve('/')}docs/${guide.slug}/): ${guide.intro}`,
	);
	const body = `# qa-gard\n\n> ${m.site_description({}, { locale: 'en' })}\n\n## Guides\n\n${lines.join('\n')}\n`;
	return new Response(body, { headers: { 'content-type': 'text/plain; charset=utf-8' } });
};
