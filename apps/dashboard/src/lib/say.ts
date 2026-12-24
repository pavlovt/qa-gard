import type { Text } from '@qa-gard/core/message';
import { m } from '#lib/paraglide/messages.js';
import { getLocale } from '#lib/paraglide/runtime.js';

type AnyMessage = (params: Record<string, unknown>) => string;
const byName = m as unknown as Record<string, AnyMessage | undefined>;

/**
 * Words for the reader. What the model or the tested app wrote is shown as it is; one of
 * qa-gard's own messages (a code with parameters) is said in the reader's language.
 */
export function say(text: Text | undefined): string {
	if (text === undefined) return '';
	if (typeof text === 'string') return text;
	return byName[`msg_${text.code}`]?.(text.params ?? {}) ?? text.code;
}

/** A refusal of the server: its code when it has one, else its own English explanation. */
export class ApiError extends Error {
	constructor(status: number, problem: { code?: string; params?: Record<string, unknown>; detail?: string } | null) {
		const known = problem?.code ? byName[`msg_${problem.code}`]?.(problem.params ?? {}) : undefined;
		super(known ?? problem?.detail ?? m.server_answered({ status }));
	}
}

export const explain = (error: unknown) => (error instanceof Error ? error.message : String(error));

export const status = (name: string) => byName[`status_${name}`]?.({}) ?? name;

// Dates and numbers go through Intl in the reader's language, never through string building.
export const dateTime = (iso: string) =>
	new Intl.DateTimeFormat(getLocale(), { dateStyle: 'medium', timeStyle: 'medium' }).format(new Date(iso));
export const time = (iso: string) =>
	new Intl.DateTimeFormat(getLocale(), { timeStyle: 'medium' }).format(new Date(iso));
export const count = (value: number) => new Intl.NumberFormat(getLocale()).format(value);
/** A size on disk, in the unit a person would say it in. */
export const bytes = (size: number) => {
	const units = ['byte', 'kilobyte', 'megabyte', 'gigabyte'] as const;
	const step = Math.min(units.length - 1, size > 0 ? Math.floor(Math.log(size) / Math.log(1024)) : 0);
	return new Intl.NumberFormat(getLocale(), {
		style: 'unit',
		unit: units[step],
		unitDisplay: 'short',
		maximumFractionDigits: step > 1 ? 1 : 0,
	}).format(size / 1024 ** step);
};
/** A cost in US dollars: tenths of a cent matter at this size. */
export const money = (dollars: number) =>
	new Intl.NumberFormat(getLocale(), { style: 'currency', currency: 'USD', minimumFractionDigits: 3 }).format(dollars);
