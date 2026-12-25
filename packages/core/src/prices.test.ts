import { expect, test } from 'vitest';
import { costOf, totalCost } from './prices.js';

test('a call costs its tokens at the price of its model, cached input at its own prices', () => {
	expect(costOf({ model: 'claude-sonnet-5-6', inputTokens: 1_000_000, outputTokens: 100_000 })).toBeCloseTo(3);
	expect(
		costOf({
			model: 'claude-sonnet-5-6',
			inputTokens: 0,
			outputTokens: 0,
			cacheReadTokens: 1_000_000,
			cacheWriteTokens: 1_000_000,
		}),
	).toBeCloseTo(2.6);
});

test('an unknown model has no cost, and makes a total unknown', () => {
	const unknown = { model: 'some-model', inputTokens: 10, outputTokens: 10 };
	expect(costOf(unknown)).toBeNull();
	expect(totalCost([{ model: 'claude-haiku-5-5', inputTokens: 10, outputTokens: 10 }, unknown])).toBeNull();
	expect(totalCost([])).toBe(0);
});

test('a long prompt to Haiku costs five times as much, for the whole request and with the cache counted', () => {
	const at = (tokens: number, cached = 0) =>
		costOf({ model: 'claude-haiku-5-5', inputTokens: tokens, outputTokens: 1_000_000, cacheReadTokens: cached });
	expect(at(100_000)).toBeCloseTo(0.01 + 0.5);
	expect(at(100_001)).toBeCloseTo(0.05 + 2.5);
	// what was read from the cache is part of the prompt
	expect(at(1000, 100_000)).toBeCloseTo(0.0005 + 0.005 + 2.5);
	// the other models have one price
	expect(costOf({ model: 'claude-sonnet-5-6', inputTokens: 500_000, outputTokens: 0 })).toBeCloseTo(1);
});

test('a dated version of a model has the price of the model', () => {
	expect(costOf({ model: 'claude-sonnet-5-6-20261101', inputTokens: 1_000_000, outputTokens: 0 })).toBeCloseTo(2);
	expect(costOf({ model: 'claude-sonnet-5-6-preview', inputTokens: 1, outputTokens: 0 })).toBeNull();
});
