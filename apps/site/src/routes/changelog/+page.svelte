<script lang="ts">
	import { changelog, render } from '#lib/guides.js';
	import { m } from '#lib/paraglide/messages.js';

	const { html } = render(changelog, '../docs/');
</script>

<template lang="braceml">
	svelte:head > title '{m.changelog_title()} · qa-gard'

	article class="mx-auto w-full max-w-3xl px-4 py-12" {
		h1 class="text-3xl font-semibold tracking-tight" '{m.changelog_title()}'
		div class="prose mt-6 max-w-none dark:prose-invert prose-code:before:content-none prose-code:after:content-none" lang=en {
			@html html
		}
	}
</template>
