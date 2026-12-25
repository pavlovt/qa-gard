<script lang="ts">
	import { poll } from '#lib/poll.js';
	import type { SuiteEnd } from '@qa-gard/core';
	import { SvelteSet } from 'svelte/reactivity';
	import { goto, invalidateAll } from '$app/navigation';
	import { resolve } from '$app/paths';
	import { page } from '$app/state';
	import { api, can } from '#lib/api.js';
	import { Badge } from '#lib/components/ui/badge/index.js';
	import { Button } from '#lib/components/ui/button/index.js';
	import {
		Table,
		TableBody,
		TableCell,
		TableHead,
		TableHeader,
		TableRow,
	} from '#lib/components/ui/table/index.js';
	import { type GroupRow, removeGroup, stateNames } from '#lib/groups.js';
	import { m } from '#lib/paraglide/messages.js';
	import { bytes, dateTime, explain, money } from '#lib/say.js';

	/** `withProject`: the groups are of several projects, so each row names its own. */
	let { groups, owner, withProject = false }: { groups: GroupRow[]; owner: boolean; withProject?: boolean } = $props();
	// a viewer reads: what starts a job or changes a flow is not shown to someone who may not do it
	let mayRun = $derived(can(page.data.session, 'runs.start'));

	let error = $state('');
	/** The groups a request is going out for: their buttons wait for the answer. */
	const waiting = new SvelteSet<string>();

	const endings: Record<Exclude<SuiteEnd, 'done'>, () => string> = {
		stopped: m.ended_stopped,
		limit: m.ended_limit,
		error: m.ended_error,
		interrupted: m.ended_interrupted,
	};

	let active = $derived(groups.some((group) => ['preparing', 'running', 'paused'].includes(group.state)));
	$effect(() => {
		if (!active) return;
		return poll(() => invalidateAll());
	});

	async function act(id: string, work: () => Promise<unknown>) {
		error = '';
		waiting.add(id);
		try {
			await work();
			await invalidateAll();
		} catch (e) {
			error = explain(e);
		} finally {
			waiting.delete(id);
		}
	}

	const control = (group: GroupRow, verb: 'pause' | 'resume' | 'stop') =>
		act(group.id, () => api().projects.controlSuite(group.id, group.suite!.id, verb));

	/** A click anywhere in a row opens its group, unless it was meant for a link or a button in it. */
	function pick(event: MouseEvent, id: string) {
		if (event.target instanceof Element && event.target.closest('a, button')) return;
		return goto(resolve('/projects/[id]', { id }));
	}
</script>

<template lang="braceml">
	if error {
		p role=alert class="mt-2 text-sm text-destructive" '{error}'
	}
	div class="mt-3 rounded-md border" {
		Table {
			TableHeader > TableRow {
				TableHead '{m.col_group()}'
				if withProject {
					TableHead '{m.col_project()}'
				}
				TableHead '{m.col_branch()}'
				TableHead '{m.col_state()}'
				TableHead '{m.col_result()}'
				TableHead '{m.col_spent()}'
				TableHead > span class="sr-only" '{m.col_actions()}'
			}
			TableBody {
				each groups as group (group.id) {
					TableRow class="cursor-pointer" onclick={(event: MouseEvent) => pick(event, group.id)} {
						TableCell class="min-w-40 whitespace-normal font-medium" {
							a href={resolve('/projects/[id]', { id: group.id })} class="underline-offset-4 hover:underline" '{group.name}'
						}
						if withProject {
							TableCell {
								a href={resolve('/projects/[id]', { id: group.projectId })} class="underline-offset-4 hover:underline" '{group.projectName}'
							}
						}
						TableCell class="min-w-32 whitespace-normal break-all font-mono text-xs" '{group.branch}'
						TableCell {
							if group.prepare {
								a href={resolve('/jobs/[id]', { id: group.prepare })} title={m.prepare_log()} > Badge variant=secondary '{stateNames[group.state]()}'
							} else {
								Badge variant={group.state == "running" ? "secondary" : "outline"} '{stateNames[group.state]()}'
							}
							if group.disk !== null {
								p class="mt-1 text-xs text-muted-foreground" title={m.col_disk_hint()} '{m.flow_group_disk({ size: bytes(group.disk) })}'
							}
						}
						TableCell {
							if !group.suite {
								span class="text-muted-foreground" '—'
							} else if !group.suite.finished {
								if group.suite.flows.length {
									'{m.flow_group_started({ started: Object.keys(group.suite.jobs).length, total: group.suite.flows.length })}'
								} else {
									span class="text-muted-foreground" '—'
								}
							} else {
								if group.passed !== null && group.suite.flows.length {
									p '{m.flow_group_passed({ passed: group.passed, total: group.suite.flows.length })}'
								}
								if group.suite.ended && group.suite.ended != "done" {
									p class="text-destructive" '{endings[group.suite.ended]()}'
								}
								p class="text-xs text-muted-foreground" '{dateTime(group.suite.createdAt)}'
							}
						}
						TableCell {
							if group.suite {
								p '{group.suite.spent === null ? m.spend_unknown() : money(group.suite.spent)}'
							}
							p class="text-xs text-muted-foreground" '{group.limit === null ? m.flow_group_no_limit() : m.flow_group_limit({ limit: money(group.limit) })}'
						}
						TableCell {
							div class="flex justify-end gap-2" {
								if group.suite && !group.suite.finished {
									if group.suite.paused {
										if mayRun {
											Button size=sm variant=outline disabled={waiting.has(group.id)} onclick={() => control(group, "resume")} '{m.resume()}'
										}
									} else {
										if mayRun {
											Button size=sm variant=outline disabled={waiting.has(group.id)} onclick={() => control(group, "pause")} '{m.pause()}'
										}
									}
									if mayRun {
										Button size=sm variant=outline disabled={waiting.has(group.id)} onclick={() => control(group, "stop")} '{m.stop()}'
									}
								} else {
									if mayRun {
										Button size=sm disabled={waiting.has(group.id) || group.state == "preparing"} onclick={() => act(group.id, () => api().projects.runSuite(group.id))} '{m.start()}'
									}
								}
								if owner {
									Button size=sm variant=outline disabled={waiting.has(group.id)} onclick={() => act(group.id, () => removeGroup(group.id, group.name))} '{m.delete_group()}'
								}
							}
						}
					}
				}
			}
		}
	}
</template>
