<script lang="ts">
	import { goto } from '$app/navigation';
	import { resolve } from '$app/paths';
	import { api } from '#lib/api.js';
	import { Button } from '#lib/components/ui/button/index.js';
	import { m } from '#lib/paraglide/messages.js';
	import { explain } from '#lib/say.js';
	import type { PageProps } from './$types';

	let { data }: PageProps = $props();

	let password = $state('');
	let again = $state('');
	let error = $state('');
	let busy = $state(false);
	// a new password for an account with two-factor login: the code is still asked, at the login
	let signInNext = $state(false);

	async function submit(event: SubmitEvent) {
		event.preventDefault();
		error = '';
		if (password !== again) {
			error = m.passwords_differ();
			return;
		}
		busy = true;
		try {
			const answer = await api().auth.accept(data.token, password);
			if ('twoFactor' in answer) {
				signInNext = true;
				return;
			}
			// going there asks again who is signed in
			await goto(resolve('/'));
		} catch (e) {
			error = explain(e);
		} finally {
			busy = false;
		}
	}

	const field = 'w-full rounded-md border bg-background px-3 py-2 text-sm';
</script>

<template lang="braceml">
	svelte:head > title '{m.invite_title()} · qa-gard'

	div class="mx-auto mt-10 max-w-sm" {
		if signInNext {
			h1 class="text-2xl font-semibold tracking-tight" '{m.password_saved()}'
			p class="mt-2 text-sm text-muted-foreground" '{m.password_saved_next()}'
			Button href={resolve('/login')} class="mt-6" '{m.sign_in()}'
		} else if !data.invite {
			h1 class="text-2xl font-semibold tracking-tight" '{m.invite_gone_title()}'
			p class="mt-2 text-sm text-muted-foreground" '{m.invite_gone()}'
		} else {
			h1 class="text-2xl font-semibold tracking-tight" '{data.invite.reset ? m.new_password_title() : m.invite_title()}'
			p class="mt-2 text-sm text-muted-foreground" '{data.invite.reset ? m.new_password_intro({ email: data.invite.email }) : m.invite_intro({ email: data.invite.email })}'
			form onsubmit={submit} class="mt-6 grid gap-4" {
				label class="grid gap-1 text-sm" {
					'{m.password()}'
					input type=password bind:value={password} required minlength=8 autocomplete=new-password class={field}
					span class="text-xs text-muted-foreground" '{m.password_rule()}'
				}
				label class="grid gap-1 text-sm" {
					'{m.password_again()}'
					input type=password bind:value={again} required minlength=8 autocomplete=new-password class={field}
				}
				if error {
					p role=alert class="text-sm text-destructive" '{error}'
				}
				div > Button type=submit disabled={busy} '{data.invite.reset ? m.save_password() : m.invite_submit()}'
			}
		}
	}
</template>
