<script lang="ts">
	import { resolve } from '$app/paths';
	import { m } from '#lib/paraglide/messages.js';
	import { baseLocale, getLocale, localizeHref } from '#lib/paraglide/runtime.js';
	import type { PageProps } from './$types';

	let { data }: PageProps = $props();

	const id = $props.id();
	const guideHref = (slug: string) => localizeHref(resolve('/docs/[[slug]]', { slug }));

	let query = $state('');
	/** The sections that have every word of the query, a heading match first. */
	let found = $derived.by(() => {
		const words = query.toLowerCase().split(/\s+/).filter(Boolean);
		if (words.length === 0) return null;
		return data.sections
			.map((section) => {
				const heading = section.heading.toLowerCase();
				const text = `${heading} ${section.text.toLowerCase()}`;
				if (!words.every((word) => text.includes(word))) return null;
				const at = section.text.toLowerCase().indexOf(words[0] ?? '');
				const from = Math.max(0, at - 60);
				const snippet = `${from > 0 ? '…' : ''}${section.text.slice(from, from + 180)}${section.text.length > from + 180 ? '…' : ''}`;
				return { ...section, snippet, inHeading: words.every((word) => heading.includes(word)) };
			})
			.filter((section) => section !== null)
			.sort((a, b) => Number(b.inHeading) - Number(a.inHeading))
			.slice(0, 20);
	});
</script>

<template lang="braceml">
	svelte:head > title '{data.guide ? data.guide.title : m.nav_docs()} · qa-gard'

	div class="mx-auto flex w-full max-w-6xl gap-10 px-4 py-8" {
		nav class="sticky top-4 hidden h-fit w-48 shrink-0 lg:block" aria-label={m.guides()} {
			p class="mb-2 text-sm font-semibold" '{m.guides()}'
			ul class="space-y-1 text-sm" lang=en {
				each data.guides as item (item.slug) {
					li > a(
						href={guideHref(item.slug)}
						class="text-muted-foreground hover:text-foreground aria-[current=page]:font-medium aria-[current=page]:text-foreground"
						aria-current={data.guide?.slug === item.slug ? 'page' : undefined}
					) '{item.title}'
				}
			}
		}

		article class="max-w-3xl min-w-0 flex-1" {
			if data.guide {
				// on a narrow screen the list of guides at the side is not there: it opens here
				details class="mb-6 rounded-md border px-4 py-2 text-sm lg:hidden" {
					summary class="cursor-pointer font-medium" '{m.guides()}'
					nav aria-label={m.guides()} {
						ul class="mt-2 space-y-2 pb-2" lang=en {
							each data.guides as item (item.slug) {
								li > a(
									href={guideHref(item.slug)}
									class="text-muted-foreground hover:text-foreground aria-[current=page]:font-medium aria-[current=page]:text-foreground"
									aria-current={data.guide.slug === item.slug ? 'page' : undefined}
								) '{item.title}'
							}
						}
					}
				}
			}
			if getLocale() !== baseLocale {
				p class="mb-6 rounded-md border bg-muted/50 px-4 py-2 text-sm" '{m.docs_english_only()}'
			}
			if data.guide {
				h1 class="text-3xl font-semibold tracking-tight" lang=en '{data.guide.title}'
				div class="prose mt-6 max-w-none dark:prose-invert prose-code:before:content-none prose-code:after:content-none prose-pre:bg-muted prose-pre:text-foreground" lang=en {
					@html data.guide.html
				}
			} else {
				h1 class="text-3xl font-semibold tracking-tight" '{m.nav_docs()}'
				p class="mt-2 text-muted-foreground" '{m.docs_intro()}'

				div class="mt-6 grid gap-1" role=search {
					label for="{id}-search" class="text-sm font-medium" '{m.search()}'
					input id="{id}-search" type=search bind:value={query} autocomplete=off class="h-10 rounded-md border bg-background px-3 text-foreground"
				}

				if found {
					div aria-live=polite {
						if found.length == 0 {
							p class="mt-6 text-muted-foreground" '{m.search_none()}'
						} else {
							ul class="mt-6 grid gap-3" lang=en {
								each found as section (section.slug + section.id) {
									li > a href="{guideHref(section.slug)}{section.id ? '#' + section.id : ''}" class="block rounded-lg border p-4 hover:bg-muted/50" {
										span class="font-medium" '{section.guide}{section.id ? " · " + section.heading : ""}'
										span class="mt-1 block text-sm text-muted-foreground" '{section.snippet}'
									}
								}
							}
						}
					}
				} else {
					ol class="mt-6 grid gap-3" lang=en {
						each data.guides as item (item.slug) {
							li > a href={guideHref(item.slug)} class="block rounded-lg border p-4 hover:bg-muted/50" {
								span class="font-medium" '{item.title}'
								span class="mt-1 block text-sm text-muted-foreground" '{item.intro}'
							}
						}
					}
				}
			}
		}

		if data.guide && data.guide.toc.length {
			aside class="sticky top-4 hidden h-fit max-h-[calc(100dvh-2rem)] w-48 shrink-0 overflow-y-auto xl:block" aria-label={m.contents()} {
				p class="mb-2 text-sm font-semibold" '{m.contents()}'
				ul class="space-y-1 text-sm" lang=en {
					each data.guide.toc as entry (entry.id) {
						li class={[entry.depth === 3 && 'ps-3']} {
							a href="#{entry.id}" class="text-muted-foreground hover:text-foreground" '{entry.text}'
						}
					}
				}
			}
		}
	}
</template>
