import { z } from 'zod';
import { Device } from './device.js';

/**
 * When the suite of a project runs by itself: at a time of day, on some days of the week,
 * by the clock of the machine the server runs on.
 */
export const Schedule = z.object({
	/** The time of day, as `HH:MM` on a 24-hour clock. */
	at: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/),
	/** The days of the week, 0 for Sunday to 6 for Saturday. Monday to Friday when left out. */
	days: z.array(z.number().int().min(0).max(6)).min(1).max(7).default([1, 2, 3, 4, 5]),
	/** The screens the flows run on. */
	devices: z.array(Device).min(1).default(['desktop']),
});
export type Schedule = z.infer<typeof Schedule>;

/** Where to say that a set of runs ended: an address that takes a POST with a JSON body. */
export const Notify = z.object({
	url: z.url({ protocol: /^https?$/ }).max(2000),
	/** Also when everything passed. Left out, only a set that did not pass is told. */
	always: z.boolean().default(false),
});
export type Notify = z.infer<typeof Notify>;

/** How something that happens by itself went the last time. */
export type Outcome = { at: string; ok: boolean; detail?: string };

/**
 * What runs by itself for a project. The address of the notification is never given back:
 * it often holds a secret. Only its host is.
 */
export type Automation = {
	schedule: Schedule | null;
	/** How the last start by the schedule went. */
	scheduled: Outcome | null;
	notify: { host: string; always: boolean } | null;
	/** How the last notification went. */
	noticed: Outcome | null;
};

/** How long after its time a scheduled start is still made, in minutes: a server that was down does not catch up later. */
export const scheduleWindow = 60;

/** The day of a moment on the local clock, as `YYYY-MM-DD`. */
export const dayOf = (now: Date) =>
	`${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;

/**
 * The day whose start a schedule asks for now, or null. The time is looked for on today's
 * date and on yesterday's: a start at 23:45 is still due at 00:10. On the day the clock
 * skips an hour, a time inside it is the moment the clock goes on.
 */
export function dueDay(schedule: Schedule, now: Date): string | null {
	const [hours, minutes] = schedule.at.split(':').map(Number) as [number, number];
	for (const back of [0, 1]) {
		const start = new Date(now.getFullYear(), now.getMonth(), now.getDate() - back, hours, minutes);
		const late = (now.getTime() - start.getTime()) / 60_000;
		// the day is the one the time was set for, whatever the clock made of the moment
		const day = new Date(now.getFullYear(), now.getMonth(), now.getDate() - back);
		if (late >= 0 && late < scheduleWindow && schedule.days.includes(day.getDay())) return dayOf(day);
	}
	return null;
}

/** Whether a schedule asks for a start now, given the day it last started for. */
export function isDue(schedule: Schedule, now: Date, lastDay: string | null): boolean {
	const day = dueDay(schedule, now);
	return day !== null && day !== lastDay;
}

/** What a notification says about a set of runs that ended. */
export type Notice = {
	/** One line for a chat tool to show. */
	text: string;
	project: { id: string; name: string };
	set: {
		id: string;
		kind: string;
		flow?: string;
		ended: string | null;
		scheduled: boolean;
		spent: number | null;
		limit: number | null;
	};
	passed: boolean;
	/** Every run of the set: what it ran, on which screen, and how it ended. */
	runs: { name: string; status: string; job?: string }[];
	/** The project's page in the dashboard, when the server knows its own address. */
	url?: string;
};
