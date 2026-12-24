<script lang="ts">
	import type { Group } from '@qa-gard/core';
	import { goto, invalidateAll } from '$app/navigation';
	import { resolve } from '$app/paths';
	import { api } from '#lib/api.js';
	import { Button } from '#lib/components/ui/button/index.js';
	import { stateNames } from '#lib/groups.js';
	import { m } from '#lib/paraglide/messages.js';
	import { bytes, explain } from '#lib/say.js';

	/** `config`: the text of the group's `config.yml`, which only an owner gets; null when it has none. */
	let {
		group,
		config,
		owner,
		busy,
	}: { group: Group; config: string | null; owner: boolean; busy: boolean } = $props();

	let error = $state('');

	async function update() {
		error = '';
		try {
			const job = await api().groups.update(group.id);
			await goto(resolve('/jobs/[id]', { id: job.id }));
		} catch (e) {
			error = explain(e);
		}
	}

	// in steps of their own: a reload while a set is going must not undo what is being typed
	let savedConfig = $derived(config ?? '');
	let text = $derived(savedConfig);
	let saved = $state(false);
	let configError = $state('');

	async function saveConfig(event: SubmitEvent) {
		event.preventDefault();
		configError = '';
		saved = false;
		try {
			await api().groups.saveConfig(group.id, text);
			saved = true;
			await invalidateAll();
		} catch (e) {
			configError = explain(e);
		}
	}
</script>

<template lang="braceml">
	section class="mt-6 rounded-md border p-4 text-sm" {
		div class="flex flex-wrap items-start justify-between gap-3" {
			dl class="grid min-w-0 grid-cols-[auto_minmax(0,1fr)] gap-x-4 gap-y-1" {
				dt class="text-muted-foreground" '{m.col_state()}'
				dd '{stateNames[group.state]()}'
				dt class="text-muted-foreground" '{m.col_project()}'
				dd class="break-words" > a href={resolve('/projects/[id]', { id: group.projectId })} class="underline underline-offset-4" '{group.projectName}'
				dt class="text-muted-foreground" '{m.col_branch()}'
				dd class="font-mono break-all" '{group.branch}'
				dt class="text-muted-foreground" '{m.col_commit()}'
				dd class="font-mono" title={group.commit ?? undefined} '{group.commit?.slice(0, 10) ?? "—"}'
				dt class="text-muted-foreground" '{m.col_disk()}'
				dd title={m.col_disk_hint()} '{group.disk === null ? "—" : bytes(group.disk)}'
			}
			if owner {
				Button size=sm variant=outline disabled={busy} onclick={update} '{m.update_group()}'
			}
		}
		if group.prepare {
			p role=status class="mt-3" {
				'{m.suite_preparing()} '
				a href={resolve('/jobs/[id]', { id: group.prepare })} class="underline underline-offset-4" '{m.prepare_log()}'
			}
		}
		if error {
			p role=alert class="mt-3 text-destructive" '{error}'
		}
		p class="mt-3 break-all text-muted-foreground" '{m.flow_group_flows_place({ home: group.home })}'
		p class="mt-1 text-muted-foreground" '{m.flow_group_shared()}'

		if owner && (config !== null || group.commit !== null) {
			details class="mt-3" open={savedConfig === ""} {
				summary class="cursor-pointer font-mono" 'config.yml'
				form class="mt-2 grid gap-2" onsubmit={saveConfig} {
					textarea bind:value={text} required rows=14 aria-label="config.yml" autocomplete=off spellcheck=false class="w-full min-w-0 rounded-md border bg-background px-3 py-2 font-mono text-xs"
					p class="text-muted-foreground" '{m.config_hint()}'
					div class="flex items-center gap-2" {
						Button type=submit size=sm disabled={Boolean(group.prepare)} '{m.save()}'
						if saved {
							span role=status class="text-muted-foreground" '{m.account_saved()}'
						}
					}
					if configError {
						p role=alert class="whitespace-pre-line text-destructive" '{configError}'
					}
				}
			}
		}
	}
</template>
