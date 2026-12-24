import { expect, test } from 'vitest';
import { type MeasuredRun, outcome, parseMeasure, summarize } from './measure.js';

const measure = parseMeasure(`
start: node app.mjs
bugs:
  - id: lost
    what: The item is not saved
    env: { BUG: lost }
    caughtBy: [add]
  - id: twice
    what: A duplicate is accepted
    env: { BUG: twice }
    caughtBy: [no-duplicates]
`);

const run = (flow: string, bug: string | null, status: MeasuredRun['status']): MeasuredRun => ({
	flow,
	bug,
	status,
	seconds: 10,
	inputTokens: 1000,
	outputTokens: 100,
	cost: 0.01,
});

test('a run is judged by whether its flow should have failed', () => {
	expect(outcome(run('add', 'lost', 'failed'), measure)).toBe('caught');
	expect(outcome(run('add', 'lost', 'passed'), measure)).toBe('false-pass');
	// a bug this flow does not cover leaves it as it was: it should still pass
	expect(outcome(run('add', 'twice', 'passed'), measure)).toBe('clean-pass');
	expect(outcome(run('add', 'twice', 'failed'), measure)).toBe('false-fail');
	expect(outcome(run('add', null, 'passed'), measure)).toBe('clean-pass');
	expect(outcome(run('add', null, 'failed'), measure)).toBe('false-fail');
	expect(outcome(run('add', 'lost', 'error'), measure)).toBe('no-verdict');
});

test('the summary gives the two rates, the bugs nothing caught, and the cost', () => {
	const summary = summarize(
		[
			run('add', null, 'passed'),
			run('no-duplicates', null, 'failed'),
			run('add', 'lost', 'failed'),
			run('no-duplicates', 'lost', 'passed'),
			run('add', 'twice', 'passed'),
			run('no-duplicates', 'twice', 'passed'),
		],
		measure,
	);
	expect(summary.counts).toEqual({ caught: 1, 'false-pass': 1, 'clean-pass': 3, 'false-fail': 1, 'no-verdict': 0 });
	expect(summary.falsePassRate).toBe(0.5);
	expect(summary.falseFailRate).toBe(0.25);
	expect(summary.missedBugs).toEqual(['twice']);
	expect(summary.cost).toBeCloseTo(0.06);
	expect(summary.costPerRun).toBeCloseTo(0.01);
	expect(summary.secondsPerRun).toBe(10);
});

test('a rate with nothing to divide by is null, not zero', () => {
	const summary = summarize([run('add', null, 'passed')], measure);
	expect(summary.falsePassRate).toBeNull();
	expect(summary.falseFailRate).toBe(0);
	expect(summary.missedBugs).toEqual([]);
});

test('an unknown price makes the total unknown', () => {
	expect(summarize([{ ...run('add', null, 'passed'), cost: null }], measure).cost).toBeNull();
});
