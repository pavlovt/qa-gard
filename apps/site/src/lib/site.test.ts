import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test } from 'vitest';

const here = import.meta.dirname;
const read = (file: string) =>
	JSON.parse(readFileSync(join(here, '../../messages', file), 'utf8')) as Record<string, string>;
const english = read('en.json');

test.each(readdirSync(join(here, '../../messages')).filter((file) => file !== 'en.json'))(
	'%s has every message that English has, and no other',
	(file) => {
		expect(Object.keys(read(file)).sort()).toEqual(Object.keys(english).sort());
	},
);

test('every guide in docs/guide is in the reading order of the site, and the other way round', () => {
	const files = readdirSync(join(here, '../../../../docs/guide'))
		.filter((file) => file.endsWith('.md') && file !== 'README.md')
		.map((file) => file.slice(0, -3));
	const order = readFileSync(join(here, 'guides.ts'), 'utf8')
		.match(/export const order = \[([\s\S]*?)\];/)?.[1]
		?.match(/'[\w-]+'/g)
		?.map((slug) => slug.slice(1, -1));
	expect([...(order ?? [])].sort()).toEqual(files.sort());
});

test('every section the search can find has an address of its own, the same as on its page', async () => {
	const { guides, render, sections } = await import('./guides.js');
	const keys = sections.map((section) => `${section.slug}#${section.id}`);
	expect(keys.filter((key, index) => keys.indexOf(key) !== index)).toEqual([]);
	for (const guide of guides) {
		const ids = render(guide.source).toc.map((entry) => entry.id);
		expect(new Set(ids).size).toBe(ids.length);
		// what the search links to is on the page
		const found = sections.filter((section) => section.slug === guide.slug && section.id).map((section) => section.id);
		expect(found).toEqual(ids);
	}
	// a comment in an example is not a heading
	expect(sections.filter((section) => section.slug === 'configuration' && section.id === '')).toHaveLength(1);
});

test('a link in a guide cannot leave its attribute, and the changelog links to the guides where they are', async () => {
	const { render } = await import('./guides.js');
	expect(render('[x](https://a.test/"onmouseover="alert(1))').html).not.toContain('"onmouseover');
	expect(render('[flows](flows.md#steps)', '../docs/').html).toContain('href="../docs/flows/#steps"');
});
