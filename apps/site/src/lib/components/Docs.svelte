<script lang="ts">
	import { resolve } from '$app/paths';
	import { page } from '$app/state';
	import { toggleMode } from 'mode-watcher';
	import type { Snippet } from 'svelte';
	import { guides } from '#lib/guides.js';
	import { m } from '#lib/paraglide/messages.js';
	import { deLocalizeHref, getLocale, locales, localizeHref } from '#lib/paraglide/runtime.js';
	import SiteDocs from './SiteDocs.svelte';

	let { children }: { children: Snippet } = $props();

	/** A language's own name for itself: "español", not "Spanish". */
	const languageName = (locale: string) => new Intl.DisplayNames(locale, { type: 'language' }).of(locale) ?? locale;
	let current = $derived(deLocalizeHref(page.url.pathname).replace(/\/$/, ''));
	const link = (path: string, label: string) => ({
		href: localizeHref(path),
		label,
		current: current === path.replace(/\/$/, ''),
	});
	let groups = $derived([
		{
			title: m.guides(),
			turns: true,
			links: guides.map((guide) => link(resolve('/docs/[[slug]]', { slug: guide.slug }), guide.title)),
		},
		{ title: 'qa-gard', links: [link(resolve('/changelog'), m.nav_changelog()), link(resolve('/tour'), m.nav_tour())] },
	]);
	let languages = $derived(
		locales.map((locale) => ({
			code: locale,
			name: languageName(locale),
			href: localizeHref(page.url.pathname, { locale }),
			current: locale === getLocale(),
		})),
	);
</script>

<template lang="braceml">
	SiteDocs project=qa-gard name=qa-gard groups={groups} languages={languages} themeLabel={m.theme()} onToggle={toggleMode} {
		@render children()
	}
</template>
