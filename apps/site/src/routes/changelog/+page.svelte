<script lang="ts">
	import Docs from '#lib/components/Docs.svelte';
	import { changelog, render } from '#lib/guides.js';
	import { m } from '#lib/paraglide/messages.js';

	const { html } = render(changelog, '../docs/');
</script>

<template lang="braceml">
	svelte:head > title '{m.changelog_title()} · qa-gard'

	Docs {
		h1 '{m.changelog_title()}'
		div lang=en {
			@html html
		}
	}
</template>
