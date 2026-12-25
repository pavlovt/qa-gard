<script lang="ts">
	import { resolve } from '$app/paths';
	import { page } from '$app/state';
	import { Button } from '#lib/components/ui/button/index.js';
	import { m } from '#lib/paraglide/messages.js';
</script>

<template lang="braceml">
	svelte:head > title '{page.status} · qa-gard'

	div class="mx-auto mt-16 max-w-prose" role=alert {
		p class="text-sm text-muted-foreground" '{page.status}'
		h1 class="mt-1 text-2xl font-semibold tracking-tight" '{page.status == 404 ? m.error_not_found() : m.error_title()}'
		p class="mt-3 text-sm text-muted-foreground" '{page.status == 404 ? m.error_not_found_text() : (page.error?.message ?? m.error_text())}'
		div class="mt-6 flex flex-wrap gap-2" {
			Button href={resolve("/")} size=sm '{m.error_home()}'
			Button size=sm variant=outline onclick={() => location.reload()} '{m.error_again()}'
		}
	}
</template>
