import { error } from '@sveltejs/kit';
import { guides, render, sections } from '#lib/guides.js';
import { highlight } from '#lib/server/highlight.js';
import type { EntryGenerator, PageServerLoad } from './$types';

// /docs/ lists the guides and searches them; /docs/<slug>/ shows one
export const entries: EntryGenerator = () => [{ slug: undefined }, ...guides.map((g) => ({ slug: g.slug }))];

export const load: PageServerLoad = ({ params }) => {
	const list = guides.map(({ slug, title, intro }) => ({ slug, title, intro }));
	if (!params.slug) return { guides: list, guide: null, sections };
	const guide = guides.find((g) => g.slug === params.slug);
	if (!guide) error(404, 'Not found');
	return {
		guides: list,
		guide: { slug: guide.slug, title: guide.title, intro: guide.intro, ...render(guide.source, undefined, highlight) },
		sections: [],
	};
};
