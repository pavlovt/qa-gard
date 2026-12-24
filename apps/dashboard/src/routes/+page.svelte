<script lang="ts">
	import { invalidateAll } from '$app/navigation';
	import { resolve } from '$app/paths';
	import { api, can } from '#lib/api.js';
	import GroupTable from '#lib/components/GroupTable.svelte';
	import { Button } from '#lib/components/ui/button/index.js';
	import { Input } from '#lib/components/ui/input/index.js';
	import { Label } from '#lib/components/ui/label/index.js';
	import { m } from '#lib/paraglide/messages.js';
	import { explain } from '#lib/say.js';
	import type { PageProps } from './$types';

	let { data }: PageProps = $props();

	const id = $props.id();
	let kind = $state<'folder' | 'git'>('folder');
	let path = $state('');
	let url = $state('');
	let description = $state('');
	let error = $state('');
	let busy = $state(false);

	// a folder and a git project are each for those whose role lets them add one
	let mayAddFolder = $derived(can(data.session, 'projects.add'));
	let mayGit = $derived(can(data.session, 'git.manage'));
	let git = $derived(mayGit && (kind === 'git' || !mayAddFolder));

	async function add(event: SubmitEvent) {
		event.preventDefault();
		error = '';
		busy = true;
		try {
			if (git) await api().projects.addGit(url.trim(), description.trim());
			else await api().projects.add(path.trim());
			path = '';
			url = '';
			description = '';
			await invalidateAll();
		} catch (e) {
			error = explain(e);
		} finally {
			busy = false;
		}
	}
</script>

<template lang="braceml">
	svelte:head > title '{m.projects_title()} · qa-gard'

	h1 class="text-2xl font-semibold tracking-tight" '{m.projects_title()}'
	p class="mt-1 max-w-2xl text-muted-foreground" '{m.projects_intro()}'

	if mayAddFolder || mayGit {
		form onsubmit={add} class="mt-6 grid gap-3" {
			if mayAddFolder && mayGit {
				fieldset class="flex flex-wrap gap-x-5 gap-y-1 text-sm" {
					legend class="sr-only" '{m.add_kind()}'
					label class="flex items-center gap-2" {
						input type=radio name="{id}-kind" value=folder bind:group={kind}
						'{m.add_folder()}'
					}
					label class="flex items-center gap-2" {
						input type=radio name="{id}-kind" value=git bind:group={kind}
						'{m.add_git()}'
					}
				}
			}
			div class="flex flex-wrap items-end gap-3" {
				if git {
					div class="grid min-w-0 grow basis-72 gap-1" {
						Label for="{id}-url" class="text-xs" '{m.git_url()}'
						Input id="{id}-url" bind:value={url} placeholder="https://github.com/owner/shop.git" required autocapitalize=off spellcheck=false
					}
					div class="grid min-w-0 grow basis-52 gap-1" {
						Label for="{id}-description" class="text-xs" '{m.git_description()}'
						Input id="{id}-description" bind:value={description} maxlength={500}
					}
				} else {
					div class="grid grow gap-1" {
						Label for="{id}-path" class="text-xs" '{m.project_path()}'
						Input id="{id}-path" bind:value={path} placeholder={m.project_path_example()} required
					}
				}
				Button type=submit disabled={busy} '{m.add_project()}'
			}
			if git {
				p class="max-w-2xl text-sm text-muted-foreground" '{m.code_runs_warning()}'
			}
		}
	}
	if error {
		p role=alert class="mt-2 text-sm text-destructive" '{error}'
	}

	if data.groups.length {
		section class="mt-8" {
			h2 class="text-lg font-semibold" '{m.flow_groups()}'
			GroupTable groups={data.groups} owner={mayGit} withProject
		}
		h2 class="mt-8 text-lg font-semibold" '{m.all_projects()}'
	}

	if data.projects.length == 0 {
		p class="mt-8 text-muted-foreground" '{m.no_projects()}'
	} else {
		ul class={[data.groups.length ? "mt-3" : "mt-8", "divide-y rounded-md border"]} {
			each data.projects as project (project.id) {
				li > a href={resolve('/projects/[id]', { id: project.id })} class="block px-4 py-3 hover:bg-muted/50" {
					span class="flex items-baseline justify-between gap-4" {
						span class="font-medium" '{project.name}'
						span class="truncate text-sm text-muted-foreground" '{project.url ?? project.path}'
					}
					if project.description {
						span class="block text-sm break-words text-muted-foreground" '{project.description}'
					}
				}
			}
		}
	}
</template>
