<script lang="ts">
	import { invalidateAll } from '$app/navigation';
	import { api } from '#lib/api.js';
	import { Button } from '#lib/components/ui/button/index.js';
	import { m } from '#lib/paraglide/messages.js';
	import { ApiError, explain } from '#lib/say.js';
	import type { PageProps } from './$types';

	let { data }: PageProps = $props();

	// nobody has an account yet: the first person makes the owner's
	let setup = $derived(data.session?.setupRequired ?? false);
	let email = $state('');
	let password = $state('');
	// after the password, when the account has two-factor login
	let ticket = $state('');
	let code = $state('');
	let error = $state('');
	let busy = $state(false);

	async function submit(event: SubmitEvent) {
		event.preventDefault();
		error = '';
		busy = true;
		try {
			if (ticket) await api().auth.code(ticket, code.trim());
			else if (setup) await api().auth.setup(email.trim(), password);
			else {
				const answer = await api().auth.login(email.trim(), password);
				if ('twoFactor' in answer) {
					ticket = answer.ticket;
					password = '';
					return;
				}
			}
			// the layout sees the session and leaves this page
			await invalidateAll();
		} catch (e) {
			error = explain(e);
			// a ticket works for five minutes and for a few tries: once it is refused, the
			// password is asked for again
			if (ticket && e instanceof ApiError && e.code === 'login_expired') ticket = '';
		} finally {
			busy = false;
		}
	}

	const field = 'w-full rounded-md border bg-background px-3 py-2 text-sm';
</script>

<template lang="braceml">
	svelte:head > title '{setup ? m.setup_title() : m.sign_in()} · qa-gard'

	div class="mx-auto mt-10 max-w-sm" {
		h1 class="text-2xl font-semibold tracking-tight" '{setup ? m.setup_title() : m.sign_in()}'
		if setup {
			p class="mt-2 text-sm text-muted-foreground" '{m.setup_intro()}'
		}
		form onsubmit={submit} class="mt-6 grid gap-4" {
			if ticket {
				p class="text-sm text-muted-foreground" '{m.code_intro()}'
				label class="grid gap-1 text-sm" {
					'{m.code_label()}'
					input bind:value={code} required inputmode=numeric autocomplete=one-time-code class={field}
				}
			} else {
				label class="grid gap-1 text-sm" {
					'{m.email()}'
					input type=email bind:value={email} required autocomplete=username class={field}
				}
				label class="grid gap-1 text-sm" {
					'{m.password()}'
					input type=password bind:value={password} required minlength={setup ? 8 : undefined} autocomplete={setup ? 'new-password' : 'current-password'} class={field}
					if setup {
						span class="text-xs text-muted-foreground" '{m.password_rule()}'
					}
				}
			}
			if error {
				p role=alert class="text-sm text-destructive" '{error}'
			}
			div class="flex items-center gap-2" {
				Button type=submit disabled={busy} '{setup ? m.setup_submit() : m.sign_in()}'
				if ticket {
					Button type=button variant=outline onclick={() => { ticket = ''; code = ''; error = ''; }} '{m.start_again()}'
				}
			}
		}
		if !setup && !ticket {
			p class="mt-6 text-sm text-muted-foreground" '{m.lost_password()}'
		}
	}
</template>
