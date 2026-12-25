import { expect, test } from 'vitest';
import { dueDay, isDue } from './automation.js';

const every = [0, 1, 2, 3, 4, 5, 6];
const at = (time: string, days = every) => ({ at: time, days, devices: ['desktop' as const] });

test('a start is due for an hour after its time, once', () => {
	const schedule = at('06:30');
	expect(isDue(schedule, new Date(2026, 11, 7, 6, 29), null)).toBe(false);
	expect(isDue(schedule, new Date(2026, 11, 7, 6, 30), null)).toBe(true);
	expect(isDue(schedule, new Date(2026, 11, 7, 7, 29), null)).toBe(true);
	expect(isDue(schedule, new Date(2026, 11, 7, 7, 30), null)).toBe(false);
	expect(isDue(schedule, new Date(2026, 11, 7, 6, 45), '2026-12-07')).toBe(false);
});

test('a start late in the evening is still due after midnight, for the day it was set for', () => {
	// 2026-12-07 is a Monday
	const monday = at('23:45', [1]);
	const after = new Date(2026, 11, 8, 0, 10);
	expect(dueDay(monday, after)).toBe('2026-12-07');
	expect(isDue(monday, after, null)).toBe(true);
	expect(isDue(monday, after, '2026-12-07')).toBe(false);
	// Tuesday has no start of its own
	expect(dueDay(monday, new Date(2026, 11, 8, 23, 50))).toBeNull();
	// ... and one for every day starts again that evening
	expect(isDue(at('23:45'), new Date(2026, 11, 8, 23, 50), '2026-12-07')).toBe(true);
});
