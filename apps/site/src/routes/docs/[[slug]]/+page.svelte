<script lang="ts">
	import { resolve } from '$app/paths';
	import Docs from '#lib/components/Docs.svelte';
	import { m } from '#lib/paraglide/messages.js';
	import { baseLocale, getLocale, localizeHref } from '#lib/paraglide/runtime.js';
	import type { PageProps } from './$types';

	let { data }: PageProps = $props();

	const guideHref = (slug: string) => localizeHref(resolve('/docs/[[slug]]', { slug }));
</script>

<template lang="braceml">
	svelte:head > title '{data.guide ? data.guide.title : m.nav_docs()} · qa-gard'

	Docs {
		if getLocale() !== baseLocale {
			p class="muted small" '{m.docs_english_only()}'
		}
		if data.guide {
			h1 lang=en '{data.guide.title}'
			div lang=en {
				@html data.guide.html
			}
		} else {
			h1 '{m.nav_docs()}'
			p '{m.docs_intro()}'
			ul lang=en {
				each data.guides as item (item.slug) {
					li {
						a href={guideHref(item.slug)} '{item.title}'
						div class="muted small" '{item.intro}'
					}
				}
			}
		}
	}
</template>
