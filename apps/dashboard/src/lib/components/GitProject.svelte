<script lang="ts">
	import { invalidateAll } from '$app/navigation';
	import { api } from '#lib/api.js';
	import GroupTable from '#lib/components/GroupTable.svelte';
	import { Button } from '#lib/components/ui/button/index.js';
	import type { GroupRow } from '#lib/groups.js';
	import { m } from '#lib/paraglide/messages.js';
	import { explain } from '#lib/say.js';

	let {
		projectId,
		groups,
		envNames,
		owner,
	}: { projectId: string; groups: GroupRow[]; envNames: string[]; owner: boolean } = $props();

	let name = $state('');
	let branch = $state('');
	// the branches the repository has, as suggestions: the form works without them
	let branches = $state<string[]>([]);
	$effect(() => {
		if (!owner) return;
		// an answer that comes after the project changed is for another project
		let current = true;
		api()
			.projects.branches(projectId)
			.then((found) => current && (branches = found.branches))
			.catch(() => current && (branches = []));
		return () => {
			current = false;
		};
	});
	let limit = $state<number | null>(null);
	let branchFlows = $state(true);
	let adding = $state(false);
	let addError = $state('');

	async function add(event: SubmitEvent) {
		event.preventDefault();
		addError = '';
		adding = true;
		try {
			await api().groups.add({
				projectId,
				name: name.trim(),
				branch: branch.trim(),
				...(limit ? { limit } : {}),
				branchFlows,
			});
			name = '';
			branch = '';
			limit = null;
			branchFlows = true;
			await invalidateAll();
		} catch (e) {
			addError = explain(e);
		} finally {
			adding = false;
		}
	}

	// what is typed is sent once and then forgotten: the server never gives a value back
	let env = $state('');
	let envError = $state('');
	let envSaved = $state(false);

	async function saveEnv(text: string) {
		envError = '';
		envSaved = false;
		try {
			await api().projects.saveEnv(projectId, text);
			env = '';
			envSaved = true;
			await invalidateAll();
		} catch (e) {
			envError = explain(e);
		}
	}

	const submitEnv = (event: SubmitEvent) => {
		event.preventDefault();
		return saveEnv(env);
	};

	function clearEnv() {
		if (confirm(m.app_env_clear_confirm())) return saveEnv('');
	}

	const field = 'w-full min-w-0 rounded-md border bg-background px-3 py-2 text-sm';
</script>

<template lang="braceml">
	section class="mt-10" {
		h2 class="text-lg font-semibold" '{m.flow_groups()}'
		if groups.length == 0 {
			p class="mt-2 text-muted-foreground" '{m.no_groups()}'
		} else {
			GroupTable groups={groups} owner={owner}
		}
	}

	if owner {
		section class="mt-10" {
			h2 class="text-lg font-semibold" '{m.new_group()}'
			form class="mt-3 grid gap-3 text-sm sm:grid-cols-3" onsubmit={add} {
				label class="grid gap-1" {
					'{m.flow_group_name()}'
					input bind:value={name} required maxlength=100 class={field}
				}
				label class="grid gap-1" {
					'{m.flow_group_branch()}'
					input bind:value={branch} required maxlength=200 placeholder="main" autocapitalize=off spellcheck=false list=group-branches class={field}
					datalist id=group-branches {
						each branches as name (name) {
							option value={name}
						}
					}
				}
				label class="grid gap-1" {
					'{m.flow_group_new_limit()}'
					input type=number min=0.01 step=0.01 bind:value={limit} class={field}
				}
				label class="flex items-center gap-2 sm:col-span-3" {
					input type=checkbox bind:checked={branchFlows}
					'{m.flow_group_branch_flows()}'
				}
				p class="text-muted-foreground sm:col-span-3" '{m.code_runs_warning()}'
				div class="sm:col-span-3" > Button type=submit size=sm disabled={adding} '{m.create_group()}'
			}
			if addError {
				p role=alert class="mt-2 text-sm text-destructive" '{addError}'
			}
		}
	}

	section class="mt-10" {
		h2 class="text-lg font-semibold" '{m.app_env()}'
		p class="mt-2 max-w-prose text-sm text-muted-foreground" '{m.app_env_intro()}'
		p class="mt-2 text-sm break-all" '{envNames.length ? m.app_env_names({ names: envNames.join(", ") }) : m.app_env_none()}'
		if owner {
			form class="mt-3 grid gap-2 text-sm" onsubmit={submitEnv} {
				label class="grid gap-1" {
					'{m.app_env_label()}'
					textarea bind:value={env} rows=4 autocomplete=off spellcheck=false placeholder="KEY=VALUE" class={[field, "font-mono"]}
				}
				div class="flex flex-wrap items-center gap-2" {
					Button type=submit size=sm disabled={!env.trim()} '{m.save()}'
					if envNames.length {
						Button type=button size=sm variant=outline onclick={clearEnv} '{m.app_env_clear()}'
					}
					if envSaved {
						span role=status class="text-muted-foreground" '{m.account_saved()}'
					}
				}
			}
		}
		if envError {
			p role=alert class="mt-2 text-sm text-destructive" '{envError}'
		}
	}
</template>
