<script lang="ts">
	import { ModeWatcher, setMode, userPrefersMode } from 'mode-watcher';
	import { invalidateAll } from '$app/navigation';
	import { resolve } from '$app/paths';
	import { api } from '#lib/api.js';
	import { Button } from '#lib/components/ui/button/index.js';
	import { TooltipProvider } from '#lib/components/ui/tooltip/index.js';
	import { m } from '#lib/paraglide/messages.js';
	import { getLocale, type Locale, locales, setLocale } from '#lib/paraglide/runtime.js';
	import { explain } from '#lib/say.js';
	import './layout.css';
	import type { LayoutProps } from './$types';

	let { data, children }: LayoutProps = $props();

	const modes = ['system', 'light', 'dark'] as const;
	const modeNames = { system: m.theme_system, light: m.theme_light, dark: m.theme_dark };
	/** A language's own name for itself: "español", not "Spanish". */
	const languageName = (locale: string) => new Intl.DisplayNames(locale, { type: 'language' }).of(locale) ?? locale;
	const pick = 'h-8 rounded-md border bg-background px-2 text-sm text-foreground';

	$effect(() => {
		document.documentElement.lang = getLocale();
	});

	// when sign-in is off there is nobody to show and nothing to sign out of
	let user = $derived(data.session?.required ? data.session.user : null);

	// A sign-out that did not happen is said: on a shared computer, someone who walks away
	// believing they are signed out leaves their account open.
	let signOutError = $state('');
	async function signOut() {
		signOutError = '';
		try {
			await api().auth.logout();
		} catch (e) {
			signOutError = m.sign_out_failed({ detail: explain(e) });
		}
		// the layout asks again who is signed in, and goes to the login
		await invalidateAll();
	}
</script>

<template lang="braceml">
	ModeWatcher
	TooltipProvider delayDuration={150} {
		header class="border-b" {
			div class="mx-auto flex min-h-14 max-w-5xl flex-wrap items-center gap-x-6 gap-y-2 px-6 py-2" {
				a href={resolve('/')} class="font-semibold tracking-tight whitespace-nowrap" 'qa-gard'
				nav class="flex grow gap-4 text-sm text-muted-foreground" {
					if user || !data.session?.required {
						a href={resolve('/')} class="hover:text-foreground" '{m.nav_projects()}'
					}
				}
				if user {
					a href={resolve('/account')} class="max-w-48 truncate text-sm text-muted-foreground hover:text-foreground" '{user.email}'
					Button variant=outline size=sm onclick={signOut} '{m.sign_out()}'
				}
				select aria-label={m.language()} class={pick} value={getLocale()} onchange={(event) => setLocale(event.currentTarget.value as Locale)} {
					each locales as locale (locale) {
						option value={locale} lang={locale} '{languageName(locale)}'
					}
				}
				select aria-label={m.theme()} class={pick} value={userPrefersMode.current} onchange={(event) => setMode(event.currentTarget.value as (typeof modes)[number])} {
					each modes as mode (mode) {
						option value={mode} '{modeNames[mode]()}'
					}
				}
			}
		}
		if signOutError && user {
			p role=alert class="border-b bg-muted px-6 py-2 text-center text-sm text-destructive" '{signOutError}'
		}
		if !data.session {
			p role=alert class="border-b bg-muted px-6 py-2 text-center text-sm" '{m.server_down()}'
		} else if data.server?.executor == 'demo' {
			p class="border-b bg-muted px-6 py-2 text-center text-sm" '{m.demo_mode()}'
		}
		main class="mx-auto max-w-5xl px-6 py-8" {
			@render children()
		}
	}
</template>
