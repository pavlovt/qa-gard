<script lang="ts">
	import { resolve } from '$app/paths';
	import FlowEditor from '#lib/components/FlowEditor.svelte';
	import { Badge } from '#lib/components/ui/badge/index.js';
	import { m } from '#lib/paraglide/messages.js';
	import type { PageProps } from './$types';

	let { data }: PageProps = $props();
	let review = $derived(data.files.review.find((item) => item.flow === data.flow.id));
</script>

<template lang="braceml">
	svelte:head > title '{data.flow.title} · qa-gard'

	p class="text-sm text-muted-foreground" {
		a href={resolve('/projects/[id]', { id: data.project.id })} class="underline-offset-4 hover:underline" '{data.project.name}'
	}
	div class="mt-1 flex items-center gap-3" {
		h1 class="text-2xl font-semibold tracking-tight" '{data.flow.title}'
		if data.kind == 'draft' {
			Badge variant=outline '{m.draft()}'
		}
	}
	if review {
		p class="mt-3 rounded-md border border-dashed p-3 text-sm" '{m.review_note()} {review.why}'
	}

	// another flow is another editor: what was typed for one is never saved into the next
	key data.project.id + '/' + data.kind + '/' + data.flow.id {
		FlowEditor project={data.project} flow={data.flow} kind={data.kind} taken={[]} canDraft={data.server?.executor == 'claude'} canRun={data.files.config != null}
	}
</template>
