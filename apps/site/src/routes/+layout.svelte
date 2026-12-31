<script lang="ts">
	import { onMount } from 'svelte';
	import { ModeWatcher, setMode, userPrefersMode } from 'mode-watcher';
	import { resolve } from '$app/paths';
	import { page } from '$app/state';
	import { m } from '#lib/paraglide/messages.js';
	import { deLocalizeHref, getLocale, locales, localizeHref } from '#lib/paraglide/runtime.js';
	import { origin } from '#lib/site.js';
	import './layout.css';
	import type { LayoutProps } from './$types';

	let { children }: LayoutProps = $props();

	const nav = [
		{ href: resolve('/docs/[[slug]]', {}), label: m.nav_docs },
		{ href: resolve('/tour'), label: m.nav_tour },
		{ href: resolve('/changelog'), label: m.nav_changelog },
	];
	const modes = ['system', 'light', 'dark'] as const;
	const modeNames = { system: m.theme_system, light: m.theme_light, dark: m.theme_dark };
	/** A language's own name for itself: "español", not "Spanish". */
	const languageName = (locale: string) => new Intl.DisplayNames(locale, { type: 'language' }).of(locale) ?? locale;

	let current = $derived(deLocalizeHref(page.url.pathname));
	// a guide describes itself with its intro
	let description = $derived((page.data as { guide?: { intro?: string } | null }).guide?.intro || m.site_description());
	const isCurrent = (href: string) => current === href || current.startsWith(href.replace(/\/?$/, '/'));
	// the documentation has the layout that the documentation of every project has, its own header too
	let documentation = $derived(nav.some((item) => isCurrent(item.href)));
	// The search over the documentation is the one of pavlovt.github.io, as on the documentation's pages.
	// It is added once the page is taken over, and opens on a click of the button marked data-site-search.
	onMount(() => {
		if (document.querySelector('script[data-docs-search]')) return;
		const script = document.createElement('script');
		script.src = 'https://pavlovt.github.io/search.js';
		script.dataset.docsSearch = '';
		document.head.append(script);
	});
</script>

<template lang="braceml">
	svelte:head {
		meta name=description content={description}
		link rel=canonical href="{origin}{page.url.pathname}"
		each locales as locale (locale) {
			link rel=alternate hreflang={locale} href="{origin}{localizeHref(page.url.pathname, { locale })}"
		}
	}

	ModeWatcher

	if documentation {
		@render children()
	} else {
	div class="flex min-h-dvh flex-col bg-background text-foreground" {
		header class="border-b" {
			nav class="mx-auto flex max-w-6xl flex-wrap items-center gap-x-5 gap-y-2 px-4 py-3" aria-label={m.nav_main()} {
				a href={localizeHref(resolve('/'))} class="font-semibold tracking-tight" 'qa-gard'
				each nav as item (item.href) {
					a(
						href={localizeHref(item.href)}
						class="text-sm text-muted-foreground hover:text-foreground aria-[current=page]:font-medium aria-[current=page]:text-foreground"
						aria-current={isCurrent(item.href) ? 'page' : undefined}
					) '{item.label()}'
				}
				div class="ms-auto flex items-center gap-2" {
					nav aria-label={m.language()} class="flex gap-1 text-sm" {
						each locales as locale (locale) {
							a(
								href={localizeHref(page.url.pathname, { locale })}
								hreflang={locale}
								lang={locale}
								class="rounded px-2 py-1 text-muted-foreground hover:text-foreground aria-[current=true]:bg-muted aria-[current=true]:text-foreground"
								aria-current={locale === getLocale()}
							) '{languageName(locale)}'
						}
					}
					button(
						type=button
						data-site-search
						aria-label={m.search()}
						title={m.search()}
						class="inline-flex size-8 items-center justify-center rounded-md text-muted-foreground hover:bg-muted hover:text-foreground"
					) {
						svg viewBox="0 0 24 24" class="size-4" fill=none stroke=currentColor stroke-width=2 stroke-linecap=round aria-hidden=true {
							circle cx=11 cy=11 r=7
							path d="m20 20-4-4"
						}
					}
					select aria-label={m.theme()} class="h-8 rounded-md border bg-background px-2 text-sm text-foreground" value={userPrefersMode.current} onchange={(event) => setMode(event.currentTarget.value as (typeof modes)[number])} {
						each modes as mode (mode) {
							option value={mode} '{modeNames[mode]()}'
						}
					}
				}
			}
		}

		main class="flex flex-1 flex-col" {
			@render children()
		}

		footer class="border-t" {
			p class="mx-auto max-w-6xl px-4 py-6 text-sm text-muted-foreground" '{m.footer_note()}'
		}
	}
	}
</template>
