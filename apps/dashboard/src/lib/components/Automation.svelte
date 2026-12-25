<script lang="ts">
	import type { Automation, Device, Outcome } from '@qa-gard/core';
	import { untrack } from 'svelte';
	import { invalidateAll } from '$app/navigation';
	import { api } from '#lib/api.js';
	import { Button } from '#lib/components/ui/button/index.js';
	import { m } from '#lib/paraglide/messages.js';
	import { dateTime, explain } from '#lib/say.js';

	/** `limit`: what a set of runs may spend. A schedule is kept only with one. */
	let { projectId, automation, limit }: { projectId: string; automation: Automation; limit: number | null } = $props();

	// what is typed is the form's own until it is saved: the page reloads while a set runs,
	// and that must not undo it. So the form starts from what was saved, once.
	const first = untrack(() => automation);
	let on = $state(first.schedule !== null);
	let at = $state(first.schedule?.at ?? '06:00');
	let days = $state<number[]>(first.schedule?.days ?? [1, 2, 3, 4, 5]);
	let devices = $state<Device[]>(first.schedule?.devices ?? ['desktop']);
	/** Never the saved address: the server does not give it back. */
	let url = $state('');
	let always = $state(first.notify?.always ?? false);
	let error = $state('');
	let saved = $state('');

	// Monday first, as a working week is read
	const week = [1, 2, 3, 4, 5, 6, 0];
	const dayNames = [m.day_sun, m.day_mon, m.day_tue, m.day_wed, m.day_thu, m.day_fri, m.day_sat];
	const toggle = <T,>(list: T[], item: T) => (list.includes(item) ? list.filter((one) => one !== item) : [...list, item]);

	async function save(what: 'schedule' | 'notify', body: Record<string, unknown>) {
		error = '';
		saved = '';
		try {
			await api().projects.automate(projectId, body);
			saved = what;
			if (what === 'notify') url = '';
			await invalidateAll();
		} catch (e) {
			error = explain(e);
		}
	}

	const saveSchedule = (event: SubmitEvent) => {
		event.preventDefault();
		return save('schedule', { schedule: on ? { at, days: [...days].sort(), devices } : null });
	};
	const saveNotify = (event: SubmitEvent) => {
		event.preventDefault();
		// with nothing typed, the address that is kept stays and only the tick changes
		return save('notify', { notify: url ? { url, always } : { always } });
	};
	const outcome = (last: Outcome) =>
		last.ok ? m.outcome_ok({ date: dateTime(last.at) }) : m.outcome_failed({ date: dateTime(last.at), detail: last.detail ?? '' });
</script>

<template lang="braceml">
	details class="mt-3 rounded-md border p-3 text-sm" {
		summary class="cursor-pointer font-medium" {
			'{m.automation()}'
			span class="ml-2 font-normal text-muted-foreground" '{automation.schedule ? m.automation_scheduled({ at: automation.schedule.at }) : m.automation_not_scheduled()} · {automation.notify ? m.automation_notifies({ host: automation.notify.host }) : m.automation_no_notify()}'
		}
		if error {
			p role=alert class="mt-3 text-destructive" '{error}'
		}
		form class="mt-3 grid gap-2" onsubmit={saveSchedule} {
			label class="flex items-center gap-2" {
				input type=checkbox bind:checked={on} disabled={limit === null}
				'{m.schedule_on()}'
			}
			if limit === null {
				p class="text-muted-foreground" '{m.schedule_needs_limit()}'
			} else if on {
				div class="flex flex-wrap items-center gap-3" {
					label class="flex items-center gap-2" {
						'{m.schedule_at()}'
						input type=time required bind:value={at} class="rounded-md border bg-background px-2 py-1"
					}
					fieldset class="flex flex-wrap items-center gap-2" {
						legend class="sr-only" '{m.schedule_days()}'
						each week as day (day) {
							label class="flex items-center gap-1" {
								input type=checkbox checked={days.includes(day)} onchange={() => (days = toggle(days, day))}
								'{dayNames[day]()}'
							}
						}
					}
					fieldset class="flex flex-wrap items-center gap-2" {
						legend class="sr-only" '{m.screen_label()}'
						label class="flex items-center gap-1" {
							input type=checkbox checked={devices.includes("desktop")} onchange={() => (devices = toggle(devices, "desktop"))}
							'{m.screen_desktop()}'
						}
						label class="flex items-center gap-1" {
							input type=checkbox checked={devices.includes("phone")} onchange={() => (devices = toggle(devices, "phone"))}
							'{m.screen_phone()}'
						}
					}
				}
				p class="text-muted-foreground" '{m.schedule_hint()}'
			}
			if automation.scheduled {
				p class={automation.scheduled.ok ? "text-muted-foreground" : "text-destructive"} '{m.schedule_last()} {outcome(automation.scheduled)}'
			}
			div {
				Button type=submit size=sm variant=outline disabled={limit === null || (on && (days.length == 0 || devices.length == 0))} '{m.save()}'
				if saved == "schedule" {
					span role=status class="ml-2 text-muted-foreground" '{m.saved()}'
				}
			}
		}
		form class="mt-4 grid gap-2 border-t pt-3" onsubmit={saveNotify} {
			label for=notify-url '{m.notify_url()}'
			input id=notify-url type=url required={!automation.notify} bind:value={url} placeholder={automation.notify ? m.notify_kept({ host: automation.notify.host }) : "https://"} autocomplete=off aria-describedby=notify-hint class="rounded-md border bg-background px-3 py-1.5"
			label class="flex items-center gap-2" {
				input type=checkbox bind:checked={always}
				'{m.notify_always()}'
			}
			p id=notify-hint class="text-muted-foreground" '{m.notify_hint()}'
			if automation.noticed {
				p class={automation.noticed.ok ? "text-muted-foreground" : "text-destructive"} '{m.notify_last()} {outcome(automation.noticed)}'
			}
			div class="flex flex-wrap items-center gap-2" {
				Button type=submit size=sm variant=outline '{m.save()}'
				if automation.notify {
					Button type=button size=sm variant=ghost onclick={() => save("notify", { notify: null })} '{m.notify_remove()}'
				}
				if saved == "notify" {
					span role=status class="text-muted-foreground" '{m.saved()}'
				}
			}
		}
	}
</template>
