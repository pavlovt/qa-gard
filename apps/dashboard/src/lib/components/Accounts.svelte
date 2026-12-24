<script lang="ts">
	import type { AccountInfo } from '@qa-gard/core/accounts';
	import { onMount } from 'svelte';
	import { api } from '#lib/api.js';
	import InfoTip from '#lib/components/InfoTip.svelte';
	import { Button } from '#lib/components/ui/button/index.js';
	import { m } from '#lib/paraglide/messages.js';
	import { explain } from '#lib/say.js';

	let { projectId }: { projectId: string } = $props();

	/** One form per role. What is typed is sent once and then forgotten: the server never gives a secret back. */
	type Entry = AccountInfo & { name: string; password: string; totp: string; error: string; saved: boolean };
	let entries = $state<Entry[]>([]);
	let error = $state('');

	const entry = (info: AccountInfo): Entry => ({
		...info,
		name: info.source === 'stored' ? (info.username ?? '') : '',
		password: '',
		totp: '',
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

	async function save(item: Entry, event: SubmitEvent) {
		event.preventDefault();
		item.error = '';
		try {
			const all = await api().projects.saveAccount(projectId, item.role, {
				username: item.name,
				...(item.password ? { password: item.password } : {}),
				...(item.totp ? { totp: item.totp } : {}),
			});
			entries = all.map((info) => ({ ...entry(info), saved: info.role === item.role }));
		} catch (e) {
			item.error = explain(e);
		}
	}

	async function remove(item: Entry) {
		if (!confirm(m.account_remove_confirm({ role: item.role }))) return;
		item.error = '';
		try {
			await api().projects.removeAccount(projectId, item.role);
			entries = (await api().projects.accounts(projectId)).map(entry);
		} catch (e) {
			item.error = explain(e);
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
								' · {item.hasTotp ? m.account_with_totp() : m.account_without_totp()}'
							}
						}
					}
					form class="mt-3 grid gap-3 sm:grid-cols-3" onsubmit={(event) => save(item, event)} {
						label class="grid gap-1 text-sm" {
							'{m.account_username()}'
							input bind:value={item.name} required autocomplete=off class={field}
						}
						label class="grid gap-1 text-sm" {
							'{m.account_password()}'
							input type=password bind:value={item.password} required={item.source != 'stored'} autocomplete=new-password placeholder={item.source == 'stored' ? m.account_unchanged() : ''} class={field}
						}
						label class="grid gap-1 text-sm" {
							'{m.account_totp()}'
							input type=password bind:value={item.totp} autocomplete=off placeholder={item.source == 'stored' && item.hasTotp ? m.account_unchanged() : m.account_totp_optional()} class={field}
						}
						div class="flex items-center gap-2 sm:col-span-3" {
							Button type=submit size=sm '{m.save()}'
							if item.source == 'stored' {
								Button type=button size=sm variant=outline onclick={() => remove(item)} '{m.remove_line()}'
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
</template>
