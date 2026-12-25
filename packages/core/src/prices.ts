/** What one call to a model used. `inputTokens` leaves out what the prompt cache held. */
export type Usage = {
	model: string;
	inputTokens: number;
	outputTokens: number;
	/** Input read from the prompt cache, at a fraction of the price. */
	cacheReadTokens?: number;
	/** Input written to the prompt cache (kept for five minutes), at a little more than the price. */
	cacheWriteTokens?: number;
};

type Price = { input: number; cacheWrite: number; cacheRead: number; output: number };

/**
 * US dollars per million tokens, from Claude's pricing page (read on 2026-12-25). `over`:
 * a request whose prompt is longer than `tokens` pays these prices instead, for all of it.
 * The prompt counts every input token, those read from and written to the cache included.
 */
export const prices: Record<string, Price & { over?: Price & { tokens: number } }> = {
	'claude-fable-5-2': { input: 8, cacheWrite: 10, cacheRead: 0.2, output: 40 },
	'claude-opus-5-6': { input: 4, cacheWrite: 5, cacheRead: 0.2, output: 20 },
	'claude-sonnet-5-6': { input: 2, cacheWrite: 2.5, cacheRead: 0.1, output: 10 },
	'claude-haiku-5-5': {
		input: 0.1,
		cacheWrite: 0.125,
		cacheRead: 0.01,
		output: 0.5,
		over: { tokens: 100_000, input: 0.5, cacheWrite: 0.625, cacheRead: 0.05, output: 2.5 },
	},
};

/** The price of a model, also under the name of one of its dated versions (`claude-haiku-5-5-20261001`). */
export const priceOf = (model: string) => prices[model] ?? prices[model.replace(/-\d{8}$/, '')];

/** What a call cost, in US dollars; null for a model whose price is not in the table. */
export function costOf(usage: Usage): number | null {
	const listed = priceOf(usage.model);
	if (!listed) return null;
	const cacheWrite = usage.cacheWriteTokens ?? 0;
	const cacheRead = usage.cacheReadTokens ?? 0;
	const prompt = usage.inputTokens + cacheWrite + cacheRead;
	const price = listed.over && prompt > listed.over.tokens ? listed.over : listed;
	return (
		(usage.inputTokens * price.input +
			cacheWrite * price.cacheWrite +
			cacheRead * price.cacheRead +
			usage.outputTokens * price.output) /
		1_000_000
	);
}

/** The first of these models whose price is not in the table: a spending limit cannot be kept with it. */
export const unpricedModel = (models: string[]) => models.find((model) => !priceOf(model));

/** The cost of several calls; null as soon as one of them has no known price. */
export function totalCost(usages: Usage[]): number | null {
	let total = 0;
	for (const usage of usages) {
		const cost = costOf(usage);
		if (cost === null) return null;
		total += cost;
	}
	return total;
}
