/** The input of a tool with every text in it passed through `redact`, however deep. */
export function redactInput<T>(value: T, redact: (text: string) => string): T {
	const clean = (item: unknown): unknown =>
		typeof item === 'string'
			? redact(item)
			: Array.isArray(item)
				? item.map(clean)
				: item && typeof item === 'object'
					? Object.fromEntries(Object.entries(item).map(([key, inner]) => [key, clean(inner)]))
					: item;
	return clean(value) as T;
}
