<script lang="ts">
	import { resolve } from '$app/paths';
	import FlowEditor from '#lib/components/FlowEditor.svelte';
	import { m } from '#lib/paraglide/messages.js';
	import type { PageProps } from './$types';

	let { data }: PageProps = $props();
	// a goal of the app model starts the flow off; the rest is typed or drafted
	let start = $derived(
		data.goal
			? { id: '', title: '', goal: data.goal.goal, ...(data.goal.role ? { role: data.goal.role } : {}), needs: [], never: [], steps: [], checks: [] }
			: null,
	);
</script>

<template lang="braceml">
	svelte:head > title '{m.new_flow()} · qa-gard'

	p class="text-sm text-muted-foreground" {
		a href={resolve('/projects/[id]', { id: data.project.id })} class="underline-offset-4 hover:underline" '{data.project.name}'
	}
	h1 class="mt-1 text-2xl font-semibold tracking-tight" '{m.new_flow()}'
	p class="mt-2 max-w-prose text-sm text-muted-foreground" '{m.new_flow_intro()}'

	FlowEditor project={data.project} flow={start} kind=new goalId={data.goal?.id} taken={[...data.files.flows, ...data.files.drafts].map((flow) => flow.id)} canDraft={data.server?.executor == 'claude'} canRun={data.files.config != null}
</template>
