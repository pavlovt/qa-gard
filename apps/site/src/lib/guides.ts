import { Marked } from 'marked';
// the changelog is CHANGELOG.md at the repository root
import changelogSource from '../../../../CHANGELOG.md?raw';

// the guides are the markdown files in docs/guide at the repository root, read at build time
const files = import.meta.glob('../../../../docs/guide/*.md', {
	query: '?raw',
	import: 'default',
	eager: true,
}) as Record<string, string>;

/** The guides in reading order. A guide that is not in this list fails the build (see the test). */
export const order = [
	'getting-started',
	'concepts',
	'flows',
	'configuration',
	'flow-groups',
	'app-model',
	'authoring',
	'break-testing',
	'login',
	'screens',
	'dashboard',
	'measuring',
	'ci',
	'automation',
	'mcp',
	'cost',
	'sign-in',
	'secrets',
	'security',
	'troubleshooting',
];

export type Guide = { slug: string; title: string; intro: string; source: string };

const plain = (markdown: string) =>
	markdown
		.replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
		.replace(/[`*_]/g, '')
		.replace(/\s+/g, ' ')
		.trim();

export const guides: Guide[] = order.map((slug) => {
	const source = files[`../../../../docs/guide/${slug}.md`];
	if (!source) throw new Error(`docs/guide/${slug}.md is missing`);
	const title = source.match(/^# (.+)$/m)?.[1] ?? slug;
	// the first paragraph after the title
	const first = source.split(/\r?\n\s*\r?\n/).find((block) => block.trim() && !block.startsWith('#'));
	return { slug, title, intro: plain(first ?? ''), source };
});

/** An anchor id from a heading, as GitHub makes them, so that links work in both places. */
export function headingId(text: string): string {
	return text
		.toLowerCase()
		.replace(/<[^>]+>/g, '')
		.replace(/[^\p{L}\p{N}\s-]/gu, '')
		.trim()
		.replace(/\s+/g, '-');
}

/** The same id for a second heading of the same words gets a number, as on GitHub. */
function unique() {
	const seen = new Map<string, number>();
	return (id: string) => {
		const times = seen.get(id) ?? 0;
		seen.set(id, times + 1);
		return times ? `${id}-${times}` : id;
	};
}

const attribute = (value: string) =>
	value.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

/**
 * Markdown as HTML, without its title, and its table of contents. A link to another guide,
 * `flows.md#writing-checks`, becomes a link to that page of the site. Any other relative
 * link points into the repository, which the site does not serve, so only its text is kept.
 * `highlight` renders a code block; without it the code is plain.
 */
export function render(source: string, guidesAt = '../', highlight?: (code: string, lang?: string) => string) {
	const toc: { id: string; text: string; depth: number }[] = [];
	const idOf = unique();
	const marked = new Marked({
		renderer: {
			code({ text, lang }) {
				// false leaves the block to marked. The info of a fence may go on after the language: `yaml flow`
				return highlight ? highlight(text, lang?.split(/\s+/)[0] || undefined) : false;
			},
			heading({ tokens, depth, text }) {
				if (depth === 1) return '';
				const id = idOf(headingId(text));
				if (depth === 2 || depth === 3) toc.push({ id, text: text.replace(/`/g, ''), depth });
				return `<h${depth} id="${id}">${this.parser.parseInline(tokens)}</h${depth}>\n`;
			},
			link({ href, tokens }) {
				const inner = this.parser.parseInline(tokens);
				const guideLink = href.match(/^([\w-]+)\.md(#[\w-]+)?$/);
				// pages are /docs/<slug>/, so another guide is ../<slug>/; another page says where they are
				if (guideLink) return `<a href="${guidesAt}${guideLink[1]}/${guideLink[2] ?? ''}">${inner}</a>`;
				if (/^(https?:|#|mailto:)/.test(href)) return `<a href="${attribute(href)}">${inner}</a>`;
				return inner;
			},
		},
	});
	return { html: marked.parse(source, { async: false }), toc };
}

export type Section = { slug: string; guide: string; id: string; heading: string; text: string };

/** Every section of every guide as plain text, for the search on the docs page. */
export const sections: Section[] = guides.flatMap((guide) => {
	// without the code first: a comment in a shell or YAML example is not a heading
	const parts = guide.source.replace(/^(```|~~~)[\s\S]*?^\1.*$/gm, ' ').split(/^(?=#{1,3} )/m);
	const idOf = unique();
	return parts.map((part) => {
		const heading = part.match(/^#{1,3} (.+)$/m)?.[1] ?? guide.title;
		// the title of the guide, and what stands before it, is the top of the page
		const top = part.startsWith('# ') || !/^#{2,3} /.test(part);
		return {
			slug: guide.slug,
			guide: guide.title,
			// the same ids as the page has: `render` leaves the title out of its count too
			id: top ? idOf('') : idOf(headingId(heading)),
			heading: plain(heading),
			text: plain(part.replace(/^#{1,3} .+$/m, '')),
		};
	});
});

export const changelog = changelogSource;
