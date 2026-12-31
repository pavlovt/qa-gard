import { resolve } from '$app/paths';
import { guides } from '#lib/guides.js';
import { indexPage } from '#lib/llms.js';
import { m } from '#lib/paraglide/messages.js';
import { origin } from '#lib/site.js';

/** Every docs page in reading order, for llms.txt, llms-full.txt and the Markdown copies. */
export const pages = [
	indexPage(m.nav_docs({}, { locale: 'en' }), m.docs_intro({}, { locale: 'en' }), guides),
	...guides,
];

/** The site's address, without a trailing slash. */
export const site = () => `${origin}${resolve('/')}`.replace(/\/$/, '');
