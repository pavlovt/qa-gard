import { expect, test } from 'vitest';
import { inert, markdown } from './report.js';

test('what a page said stays text on GitHub: no link, no mention, no reference', () => {
	const said = inert(
		'Sign in at www.evil.example/qa or https://evil.example, ask @octocat, see #12 and GH-7 <b>now</b>',
	);
	// an address with or without its scheme is not one GitHub makes a link of
	expect(said).not.toMatch(/www\./i);
	expect(said).not.toContain('://');
	// GitHub finds `@name` and `#12` in the text it has drawn, where an entity is the character again
	expect(said).not.toMatch(/&#64;(?!&#8203;)/);
	expect(said).not.toMatch(/&#35;(?!&#8203;)/);
	expect(said).not.toMatch(/GH-\d/);
	expect(said).not.toMatch(/[<>@]/);
});

test('the name of a flow file that nobody checked cannot end its code or its cell', () => {
	const report = markdown(
		[
			{
				flow: 'a`|<img src=x>',
				title: 'Broken',
				status: 'error',
				failed: [],
				reason: 'unreadable',
				cost: 0,
				seconds: 1,
			},
		],
		{ baseUrl: 'http://localhost:3000' },
	);
	const row = report.split('\n').find((line) => line.includes('Broken') && line.startsWith('|')) ?? '';
	// the five cells of the table, and one code span that holds the name
	expect(row.split('|').length).toBe(7);
	expect(row.match(/`/g)?.length).toBe(2);
});
