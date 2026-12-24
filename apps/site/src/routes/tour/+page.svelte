<script lang="ts">
	import { resolve } from '$app/paths';
	import Shot from '#lib/components/Shot.svelte';
	import { Button } from '#lib/components/ui/button/index.js';
	import { m } from '#lib/paraglide/messages.js';
	import { localizeHref } from '#lib/paraglide/runtime.js';
	// the flow the screenshots show, as it is in the repository
	import flow from '../../../../../examples/sample/.qa-gard/flows/add-item.yml?raw';

	const shots = [
		{ title: m.tour_2_title, text: m.tour_2_text, name: 'project' as const, alt: m.tour_2_alt },
		{ title: m.tour_3_title, text: m.tour_3_text, name: 'job-passed' as const, alt: m.tour_3_alt },
		{ title: m.tour_4_title, text: m.tour_4_text, name: 'job-failed' as const, alt: m.tour_4_alt },
	];
</script>

<template lang="braceml">
	svelte:head > title '{m.nav_tour()} · qa-gard'

	div class="mx-auto w-full max-w-4xl px-4 py-12" {
		h1 class="text-3xl font-semibold tracking-tight" '{m.tour_title()}'
		p class="mt-2 text-muted-foreground" '{m.tour_intro()}'

		section class="mt-12" {
			h2 class="text-xl font-semibold" '{m.tour_1_title()}'
			p class="mt-2 max-w-2xl text-muted-foreground text-pretty" '{m.tour_1_text()}'
			pre class="mt-5 overflow-x-auto rounded-lg border bg-muted p-4 text-sm" lang=en > code '{flow}'
		}

		each shots as shot (shot.name) {
			section class="mt-14" {
				h2 class="text-xl font-semibold" '{shot.title()}'
				p class="mt-2 max-w-2xl text-muted-foreground text-pretty" '{shot.text()}'
				div class="mt-5" {
					Shot name={shot.name} alt={shot.alt()}
				}
			}
		}

		div class="mt-14" {
			Button href={localizeHref(resolve('/docs/[[slug]]', { slug: 'getting-started' }))} size=lg '{m.tour_next()}'
		}
	}
</template>
