// llms.txt, llms-full.txt and the `.md` of every docs page. The last test checks the build, and is skipped when
// there is none.
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test } from 'vitest';
import { indexPage, llmsFull, llmsTxt, markdown } from './llms.js';

const site = 'https://example.com/qa-gard';
const guides = [{ slug: 'flows', title: 'Flows', intro: 'The flow file. More.', source: '# Flows\n\nThe flow file.' }];
const pages = [indexPage('Docs', 'In order.', guides), ...guides];

test('llms.txt says the size of llms-full.txt and lists the copy of every page', () => {
	const text = llmsTxt(pages, 'Summary.', site);
	expect(text).toMatch(/Everything in one file: https:\/\/example\.com\/qa-gard\/llms-full\.txt \(\d+ KB\)/);
	expect(text).toContain(`- [Docs](${site}/docs/index.md): In order.`);
	expect(text).toContain(`- [Flows](${site}/docs/flows.md): The flow file.\n`);
});

test('llms-full.txt has each page with its title and URL', () => {
	expect(llmsFull(pages, site)).toContain(`# Flows\n\n${site}/docs/flows.md\n\nThe flow file.`);
});

test('links in a copy go to copies, links into the repository are text, and code is left alone', () => {
	expect(markdown('[a](flows.md#x) [`b`](../../PLAN.md)\n```\n[c](d.md)\n```', site)).toBe(
		`[a](${site}/docs/flows.md#x) \`b\`\n\`\`\`\n[c](d.md)\n\`\`\``,
	);
});

const root = join(import.meta.dirname, '../..');

test.skipIf(!existsSync(join(root, 'build')))('the build has every guide in llms.txt and every file it links', () => {
	const index = readFileSync(join(root, 'build/llms.txt'), 'utf8');
	const links = [...index.matchAll(/https?:\/\/\S+?\/((?:docs\/)?[\w-]+\.(?:md|txt))/g)].map((m) => m[1] ?? '');
	for (const path of links) expect(existsSync(join(root, 'build', path)), path).toBe(true);
	const files = readdirSync(join(root, '../../docs/guide')).filter((f) => f.endsWith('.md') && f !== 'README.md');
	for (const file of ['index.md', ...files]) expect(links).toContain(`docs/${file}`);
});
