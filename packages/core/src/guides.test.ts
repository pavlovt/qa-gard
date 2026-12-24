import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test } from 'vitest';
import { parseBreaks } from './breaks.js';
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
				/```yaml (flow|config|measure|model|questions|breaks)\r?\n([\s\S]*?)```/g,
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
	else if (kind === 'breaks') parseBreaks(text);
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
	const files = readdirSync(join(sample, 'flows'));
	const flows = files
		.filter((file) => !file.includes('.breaks.'))
		.map((file) => parseFlow(readFileSync(join(sample, 'flows', file), 'utf8')));
	expect(flows.map((flow) => flow.id).sort()).toEqual(['add-item', 'no-duplicates']);
	// a bug can only be caught by a flow that exists
	const ids = new Set(flows.map((flow) => flow.id));
	// break attempts are on a flow that exists, and on steps it has
	for (const file of files.filter((file) => file.includes('.breaks.'))) {
		const breaks = parseBreaks(readFileSync(join(sample, 'flows', file), 'utf8'));
		const flow = flows.find((f) => f.id === breaks.flow);
		expect(flow, file).toBeDefined();
		const steps = flow?.steps.map((step) => step.id);
		for (const item of [...breaks.variants, ...breaks.skipped])
			expect(steps, `${file}: ${item.step}`).toContain(item.step);
	}
	for (const bug of measure.bugs) for (const flow of bug.caughtBy) expect(ids, `${bug.id}: ${flow}`).toContain(flow);
});
