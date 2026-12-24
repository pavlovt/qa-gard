<script lang="ts">
	import { resolve } from '$app/paths';
	import { page } from '$app/state';
	import { m } from '#lib/paraglide/messages.js';
	import { localizeHref } from '#lib/paraglide/runtime.js';
</script>

<template lang="braceml">
	svelte:head > title '{page.status} · qa-gard'

	div class="mx-auto w-full max-w-3xl px-4 py-20" {
		h1 class="text-3xl font-semibold tracking-tight" '{page.status}'
		p class="mt-2 text-muted-foreground" '{page.status == 404 ? m.not_found() : page.error?.message}'
		p class="mt-6" {
			a href={localizeHref(resolve('/'))} class="underline underline-offset-4" '{m.back_home()}'
		}
	}
</template>
