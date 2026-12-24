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
