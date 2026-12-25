<script lang="ts">
	import type { AccountInfo } from '@qa-gard/core/accounts';
	import { onMount } from 'svelte';
	import { api } from '#lib/api.js';
	import InfoTip from '#lib/components/InfoTip.svelte';
	import { Button } from '#lib/components/ui/button/index.js';
	import { m } from '#lib/paraglide/messages.js';
	import { explain } from '#lib/say.js';

	/** `inbox`: the config has a test inbox, so an account may log in with what the app sends by e-mail. */
	/** `editable`: this person's role lets them save and remove accounts. Everyone sees which roles have one. */
	let { projectId, inbox, editable }: { projectId: string; inbox: boolean; editable: boolean } = $props();

	/** One form per role. What is typed is sent once and then forgotten: the server never gives a secret back. */
	type Entry = AccountInfo & { name: string; password: string; totp: string; address: string; error: string; saved: boolean };
	let entries = $state<Entry[]>([]);
	let error = $state('');

	const entry = (info: AccountInfo): Entry => ({
		...info,
		name: info.source === 'stored' ? (info.username ?? '') : '',
		password: '',
		totp: '',
		address: info.source === 'stored' ? (info.email ?? '') : '',
		error: '',
		saved: false,
	});

	onMount(async () => {
		try {
			entries = (await api().projects.accounts(projectId)).map(entry);
		} catch (e) {
			error = explain(e);
		}
	});

	/**
	 * What the server now says of every role, with what is being typed for the other roles
	 * left as it is: saving one account must not empty the forms of the others.
	 */
	const merged = (all: AccountInfo[], changed: string, saved: boolean) =>
		all.map((info) => {
			const typed = entries.find((other) => other.role === info.role);
			if (!typed || info.role === changed) return { ...entry(info), saved: saved && info.role === changed };
			return { ...typed, ...info, saved: false };
		});

	let busy = $state(false);

	async function save(item: Entry, event: SubmitEvent) {
		event.preventDefault();
		// a second press while the first is on its way would save twice
		if (busy) return;
		busy = true;
		item.error = '';
		try {
			const all = await api().projects.saveAccount(projectId, item.role, {
				username: item.name,
				...(item.password ? { password: item.password } : {}),
				...(item.totp ? { totp: item.totp } : {}),
				...(inbox ? { email: item.address } : {}),
			});
			entries = merged(all, item.role, true);
		} catch (e) {
			item.error = explain(e);
		} finally {
			busy = false;
		}
	}

	async function remove(item: Entry) {
		if (busy || !confirm(m.account_remove_confirm({ role: item.role }))) return;
		busy = true;
		item.error = '';
		try {
			await api().projects.removeAccount(projectId, item.role);
			entries = merged(await api().projects.accounts(projectId), item.role, false);
		} catch (e) {
			item.error = explain(e);
		} finally {
			busy = false;
		}
	}

	const field = 'w-full rounded-md border bg-background px-3 py-2 text-sm';
</script>

<template lang="braceml">
	section class="mt-10" {
		div class="flex items-center gap-1.5" {
			h2 class="text-lg font-semibold" '{m.accounts()}'
			InfoTip topic=accounts
		}
		p class="mt-2 max-w-prose text-sm text-muted-foreground" '{m.accounts_intro()}'
		if error {
			p role=alert class="mt-2 text-sm text-destructive" '{error}'
		}
		ul class="mt-3 grid gap-4" {
			each entries as item (item.role) {
				li class="rounded-md border p-4" {
					div class="flex flex-wrap items-baseline justify-between gap-2" {
						h3 class="font-medium" '{item.role}'
						p class="text-sm text-muted-foreground" {
							if item.source == 'stored' {
								'{m.account_stored({ username: item.username ?? "" })}'
							} else if item.source == 'environment' {
								'{m.account_from_environment({ username: item.username ?? "" })}'
							} else {
								span class="text-destructive" '{m.account_none()}'
							}
							if item.source != 'none' {
								if !item.hasPassword {
									' · {m.account_without_password()}'
								}
								if item.hasTotp || item.hasPassword {
									' · {item.hasTotp ? m.account_with_totp() : m.account_without_totp()}'
								}
							}
						}
					}
					if editable {
						form class="mt-3 grid gap-3 sm:grid-cols-3" onsubmit={(event) => save(item, event)} {
							label class="grid gap-1 text-sm" {
								'{m.account_username()}'
								input bind:value={item.name} required autocomplete=off class={field}
							}
							label class="grid gap-1 text-sm" {
								'{m.account_password()}'
								input type=password bind:value={item.password} required={!inbox && !(item.source == 'stored' && item.hasPassword)} autocomplete=new-password placeholder={item.source == 'stored' && item.hasPassword ? m.account_unchanged() : inbox ? m.account_password_optional() : ''} class={field}
							}
							label class="grid gap-1 text-sm" {
								'{m.account_totp()}'
								input type=password bind:value={item.totp} autocomplete=off placeholder={item.source == 'stored' && item.hasTotp ? m.account_unchanged() : m.account_totp_optional()} class={field}
							}
							if inbox {
								label class="grid gap-1 text-sm" {
									'{m.account_email()}'
									input type=email bind:value={item.address} autocomplete=off placeholder={m.account_email_optional()} class={field}
								}
							}
							div class="flex items-center gap-2 sm:col-span-3" {
								Button type=submit size=sm disabled={busy} '{m.save()}'
								if item.source == 'stored' {
									Button type=button size=sm variant=outline disabled={busy} onclick={() => remove(item)} '{m.remove_line()}'
								}
								if item.saved {
									span class="text-sm text-muted-foreground" role=status '{m.account_saved()}'
								}
								if item.error {
									span class="text-sm text-destructive" role=alert '{item.error}'
								}
							}
						}
					}
				}
			}
		}
	}
</template>
