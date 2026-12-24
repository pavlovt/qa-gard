<script lang="ts">
	import { asset } from '$app/paths';

	/**
	 * A screenshot of the dashboard, made by `pnpm --filter @qa-gard/site screenshots` in
	 * both themes and shown in the reader's.
	 */
	type Name = 'project' | 'job-passed' | 'job-failed';
	let { name, alt, eager = false }: { name: Name; alt: string; eager?: boolean } = $props();
	const loading = $derived(eager ? 'eager' : 'lazy');
</script>

<template lang="braceml">
	img src={asset(`shots/${name}-light.png`)} alt={alt} loading={loading} class="h-auto w-full rounded-lg border shadow-sm dark:hidden"
	img src={asset(`shots/${name}-dark.png`)} alt={alt} loading={loading} class="hidden h-auto w-full rounded-lg border shadow-sm dark:block"
</template>
