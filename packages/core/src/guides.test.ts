import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test } from 'vitest';
import { parseFlow } from './flow.js';
import { parseMeasure } from './measure.js';
import { parseAppModel, parseQuestions } from './model.js';
import { parseProjectConfig } from './project.js';

// The guides and the sample are read by the real schemas, so they cannot go out of date
// without a test failing. A block is checked when its fence says what it is:
// ```yaml flow, or ```yaml config.
const root = join(import.meta.dirname, '../../..');
const guides = join(root, 'docs/guide');

const blocks = readdirSync(guides)
	.filter((file) => file.endsWith('.md'))
	.flatMap((file) =>
		[
			...readFileSync(join(guides, file), 'utf8').matchAll(
				/```yaml (flow|config|measure|model|questions)\r?\n([\s\S]*?)```/g,
			),
		].map((match, index) => ({ name: `${file} #${index + 1}`, kind: match[1], text: match[2] ?? '' })),
	);

test('the guides have examples to check', () => {
	expect(blocks.filter((block) => block.kind === 'flow').length).toBeGreaterThan(0);
	expect(blocks.filter((block) => block.kind === 'config').length).toBeGreaterThan(0);
});

test.each(blocks)('the $kind example in $name is valid', ({ kind, text }) => {
	if (kind === 'flow') parseFlow(text);
	else if (kind === 'measure') parseMeasure(text);
	else if (kind === 'model') parseAppModel(text);
	else if (kind === 'questions') parseQuestions(text);
	else parseProjectConfig(text);
});

test('the defaults the configuration guide shows are the real ones', () => {
	const shown = blocks.find((block) => block.kind === 'config' && block.text.includes('models:'));
	expect(parseProjectConfig(shown?.text ?? '').models).toEqual(parseProjectConfig('baseUrl: http://x.test').models);
});

test('the sample project is valid', () => {
	const sample = join(root, 'examples/sample/.qa-gard');
	parseProjectConfig(readFileSync(join(sample, 'config.yml'), 'utf8'));
	const measure = parseMeasure(readFileSync(join(sample, 'measure.yml'), 'utf8'));
	parseAppModel(readFileSync(join(sample, 'knowledge/app.yml'), 'utf8'));
	parseQuestions(readFileSync(join(sample, 'questions.yml'), 'utf8'));
	const flows = readdirSync(join(sample, 'flows')).map((file) =>
		parseFlow(readFileSync(join(sample, 'flows', file), 'utf8')),
	);
	expect(flows.map((flow) => flow.id).sort()).toEqual(['add-item', 'no-duplicates']);
	// a bug can only be caught by a flow that exists
	const ids = new Set(flows.map((flow) => flow.id));
	for (const bug of measure.bugs) for (const flow of bug.caughtBy) expect(ids, `${bug.id}: ${flow}`).toContain(flow);
});
