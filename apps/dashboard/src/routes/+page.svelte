<script lang="ts">
	import { invalidateAll } from '$app/navigation';
	import { resolve } from '$app/paths';
	import { api } from '#lib/api.js';
	import { Button } from '#lib/components/ui/button/index.js';
	import { Input } from '#lib/components/ui/input/index.js';
	import { Label } from '#lib/components/ui/label/index.js';
	import type { PageProps } from './$types';

	let { data }: PageProps = $props();

	const id = $props.id();
	let path = $state('');
	let error = $state('');
	let busy = $state(false);

	async function add(event: SubmitEvent) {
		event.preventDefault();
		error = '';
		busy = true;
		try {
			await api().projects.add(path.trim());
			path = '';
			await invalidateAll();
		} catch (e) {
			error = e instanceof Error ? e.message : String(e);
		} finally {
			busy = false;
		}
	}
</script>

<template lang="braceml">
	svelte:head > title 'Projects · qa-gard'

	h1 class="text-2xl font-semibold tracking-tight" 'Projects'
	p class="mt-1 max-w-2xl text-muted-foreground" 'A project is a repository on this machine. Its flows and app knowledge live in its .qa-gard folder.'

	form onsubmit={add} class="mt-6 flex flex-wrap items-end gap-3" {
		div class="grid grow gap-1" {
			Label for="{id}-path" class="text-xs" 'Path of the repository'
			Input id="{id}-path" bind:value={path} placeholder="D:\work\brace-cms" required
		}
		Button type=submit disabled={busy} 'Add project'
	}
	if error {
		p role=alert class="mt-2 text-sm text-destructive" '{error}'
	}

	if data.projects.length == 0 {
		p class="mt-8 text-muted-foreground" 'No projects yet.'
	} else {
		ul class="mt-8 divide-y rounded-md border" {
			each data.projects as project (project.id) {
				li > a href={resolve('/projects/[id]', { id: project.id })} class="flex items-baseline justify-between gap-4 px-4 py-3 hover:bg-muted/50" {
					span class="font-medium" '{project.name}'
					span class="truncate text-sm text-muted-foreground" '{project.path}'
				}
			}
		}
	}
</template>
