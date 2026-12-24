import { resolve } from '$app/paths';
import { guides } from '#lib/guides.js';
import { locales, localizeHref } from '#lib/paraglide/runtime.js';
import { origin } from '#lib/site.js';

export const prerender = true;
// the file is sitemap.xml, not sitemap.xml/index.html
export const trailingSlash = 'never';

/** One sitemap for every language: each page lists itself in all of them. */
export const GET = () => {
	const pages = ['', 'docs/', 'tour/', 'changelog/', ...guides.map((guide) => `docs/${guide.slug}/`)];
	const urls = pages.flatMap((page) => {
		const path = `${resolve('/')}${page}`;
		const alternates = locales
			.map(
				(locale) =>
					`    <xhtml:link rel="alternate" hreflang="${locale}" href="${origin}${localizeHref(path, { locale })}"/>`,
			)
			.join('\n');
		return locales.map(
			(locale) => `  <url>\n    <loc>${origin}${localizeHref(path, { locale })}</loc>\n${alternates}\n  </url>`,
		);
	});
	const body = `<?xml version="1.0" encoding="UTF-8"?>
<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9" xmlns:xhtml="http://www.w3.org/1999/xhtml">
${urls.join('\n')}
</urlset>
`;
	return new Response(body, { headers: { 'content-type': 'application/xml' } });
};
