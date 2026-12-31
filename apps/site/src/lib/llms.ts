// The docs as plain text for models (https://llmstxt.org): an index, every page in one file, and each page as
// Markdown. Pure functions on the page list; `site` is the site's origin and base path, without a trailing slash.

/** A docs page: the list of guides at /docs/ has the slug '', and each guide its own. */
export type Page = { slug: string; title: string; intro: string; source: string };

/** `slug` of a page in a URL: the list of guides is `index`. */
export const slugOf = (page: Pick<Page, 'slug'>) => page.slug || 'index';

export const markdownUrl = (page: Pick<Page, 'slug'>, site: string) => `${site}/docs/${slugOf(page)}.md`;

/** The first sentence of a page's first paragraph. */
export const describe = (intro: string) => intro.split(/(?<=[.!?]) (?=[A-Z`])/)[0] ?? intro;

/**
 * A guide's Markdown with links that work in the copy and in llms-full.txt, treated as on the page: a link to
 * another guide goes to its copy, and any other relative link points into the repository, which the site does not
 * serve, so only its text is kept. Code is left alone.
 */
export function markdown(source: string, site: string): string {
	return source
		.replace(/\r\n/g, '\n')
		.split(/(```[\s\S]*?```)/)
		.map((part, i) =>
			i % 2
				? part
				: part.replace(/\[((?:`[^`]*`|[^\]`])+)\]\(([^)\s]+)\)/g, (link, text, href) => {
						const guide = href.match(/^([\w-]+)\.md(#[\w-]+)?$/);
						if (guide) return `[${text}](${site}/docs/${guide[1]}.md${guide[2] ?? ''})`;
						return /^(https?:|#|mailto:)/.test(href) ? link : text;
					}),
		)
		.join('');
}

/** The page at /docs/: the list of guides, as Markdown. */
export function indexPage(title: string, intro: string, guides: Page[]): Page {
	const links = guides.map((g) => `- [${g.title}](${g.slug}.md): ${describe(g.intro)}`);
	return { slug: '', title, intro, source: `# ${title}\n\n${intro}\n\n${links.join('\n')}\n` };
}

/** `/llms-full.txt`: every page, one after the other, each with its title and the URL of its Markdown. */
export function llmsFull(pages: Page[], site: string): string {
	const parts = pages.map((p) => {
		const body = markdown(p.source, site)
			.replace(/^# .+\n/, '')
			.trim();
		return `# ${p.title}\n\n${markdownUrl(p, site)}\n\n${body}`;
	});
	return `${parts.join('\n\n---\n\n')}\n`;
}

/** `/llms.txt`: a title, a summary, the size of llms-full.txt and a line for each page. */
export function llmsTxt(pages: Page[], summary: string, site: string): string {
	const size = Math.round(new TextEncoder().encode(llmsFull(pages, site)).length / 1024);
	const lines = pages.map((p) => `- [${p.title}](${markdownUrl(p, site)}): ${describe(p.intro)}`);
	return `# qa-gard\n\n> ${summary}\n\nEverything in one file: ${site}/llms-full.txt (${size} KB)\n\n## Guides\n\n${lines.join('\n')}\n`;
}
