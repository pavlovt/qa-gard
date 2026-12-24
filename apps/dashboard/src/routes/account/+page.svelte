<script lang="ts">
	import { invalidateAll } from '$app/navigation';
	import { resolve } from '$app/paths';
	import { api, type InviteLink } from '#lib/api.js';
	import { Button } from '#lib/components/ui/button/index.js';
	import { m } from '#lib/paraglide/messages.js';
	import { explain } from '#lib/say.js';
	import type { PageProps } from './$types';

	let { data }: PageProps = $props();

	let me = $derived(data.session?.user ?? null);
	let owner = $derived(me?.role === 'owner');
	let twoFactor = $derived(data.twoFactor);

	// two-factor login: a code and the password turn it on or off
	let code = $state('');
	let password = $state('');
	let twoFactorError = $state('');
	// shown once, when two-factor login is turned on
	let backupCodes = $state<string[]>([]);
	let busy = $state(false);

	async function twoFactorStep(step: () => Promise<unknown>) {
		twoFactorError = '';
		busy = true;
		try {
			await step();
			code = '';
			password = '';
			await invalidateAll();
		} catch (e) {
			twoFactorError = explain(e);
		} finally {
			busy = false;
		}
	}

	const begin = () => twoFactorStep(() => api().auth.twoFactorSetup());
	function enable(event: SubmitEvent) {
		event.preventDefault();
		return twoFactorStep(async () => {
			backupCodes = (await api().auth.twoFactorEnable(code.trim(), password)).backupCodes;
		});
	}
	function disable(event: SubmitEvent) {
		event.preventDefault();
		return twoFactorStep(() => api().auth.twoFactorDisable(code.trim(), password));
	}

	// people: an invite or a new password is a link, shown once to the owner who made it
	let email = $state('');
	let role = $state<'owner' | 'member'>('member');
	let link = $state<InviteLink | null>(null);
	let copied = $state(false);
	let peopleError = $state('');

	const addressOf = (made: InviteLink) => `${location.origin}${resolve('/')}invite/${made.token}`;

	async function people(step: () => Promise<InviteLink | void>) {
		peopleError = '';
		copied = false;
		try {
			link = (await step()) ?? null;
			await invalidateAll();
		} catch (e) {
			peopleError = explain(e);
		}
	}

	function invite(event: SubmitEvent) {
		event.preventDefault();
		return people(async () => {
			const made = await api().people.invite(email.trim(), role);
			email = '';
			return made;
		});
	}

	async function copy() {
		if (!link) return;
		await navigator.clipboard.writeText(addressOf(link));
		copied = true;
	}

	const day = (value: string) => new Date(value).toLocaleDateString();
	const field = 'w-full rounded-md border bg-background px-3 py-2 text-sm';
</script>

<template lang="braceml">
	svelte:head > title '{m.account_title()} · qa-gard'

	h1 class="text-2xl font-semibold tracking-tight" '{m.account_title()}'
	if !me || !twoFactor {
		p class="mt-2 max-w-prose text-sm text-muted-foreground" '{m.sign_in_off()}'
	} else {
		p class="mt-2 text-sm text-muted-foreground" '{m.signed_in_as({ email: me.email })} · {me.role == "owner" ? m.role_owner() : m.role_member()}'

		section class="mt-10" {
			h2 class="text-lg font-semibold" '{m.two_factor()}'
			p class="mt-2 max-w-prose text-sm text-muted-foreground" '{m.two_factor_intro()}'
			if backupCodes.length {
				div class="mt-4 max-w-prose rounded-md border p-4" role=status {
					p class="text-sm font-medium" '{m.backup_codes_title()}'
					p class="mt-1 text-sm text-muted-foreground" '{m.backup_codes_intro()}'
					ul class="mt-3 grid grid-cols-2 gap-1 font-mono text-sm" {
						each backupCodes as backup (backup) {
							li '{backup}'
						}
					}
					Button size=sm variant=outline class="mt-3" onclick={() => (backupCodes = [])} '{m.backup_codes_saved()}'
				}
			}
			if twoFactor.enabled {
				p class="mt-3 text-sm" '{m.two_factor_on({ codes: twoFactor.backupCodes })}'
				form onsubmit={disable} class="mt-3 grid max-w-sm gap-3" {
					label class="grid gap-1 text-sm" {
						'{m.code_label()}'
						input bind:value={code} required inputmode=numeric autocomplete=one-time-code class={field}
					}
					label class="grid gap-1 text-sm" {
						'{m.password()}'
						input type=password bind:value={password} required autocomplete=current-password class={field}
					}
					div > Button type=submit variant=outline size=sm disabled={busy} '{m.two_factor_turn_off()}'
				}
			} else if twoFactor.setup {
				ol class="mt-3 grid max-w-prose list-decimal gap-3 pl-5 text-sm" {
					li {
						'{m.two_factor_scan()}'
						if twoFactor.setup.qr {
							img src={'data:image/svg+xml;utf8,' + encodeURIComponent(twoFactor.setup.qr)} alt={m.two_factor_qr_alt()} width=180 height=180 class="mt-2 rounded-md border bg-white p-2"
						}
						p class="mt-2 text-muted-foreground" {
							'{m.two_factor_by_hand()} '
							code class="break-all font-mono" '{twoFactor.setup.secret}'
						}
					}
					li '{m.two_factor_confirm()}'
				}
				form onsubmit={enable} class="mt-3 grid max-w-sm gap-3" {
					label class="grid gap-1 text-sm" {
						'{m.code_label()}'
						input bind:value={code} required inputmode=numeric autocomplete=one-time-code class={field}
					}
					label class="grid gap-1 text-sm" {
						'{m.password()}'
						input type=password bind:value={password} required autocomplete=current-password class={field}
					}
					div > Button type=submit size=sm disabled={busy} '{m.two_factor_turn_on()}'
				}
			} else {
				p class="mt-3 text-sm" '{m.two_factor_off()}'
				Button size=sm class="mt-3" disabled={busy} onclick={begin} '{m.two_factor_begin()}'
			}
			if twoFactorError {
				p role=alert class="mt-3 text-sm text-destructive" '{twoFactorError}'
			}
		}

		section class="mt-10" {
			h2 class="text-lg font-semibold" '{m.people()}'
			p class="mt-2 max-w-prose text-sm text-muted-foreground" '{owner ? m.people_intro_owner() : m.people_intro_member()}'
			ul class="mt-3 divide-y rounded-md border" {
				each data.people as person (person.id) {
					li class="flex flex-wrap items-center justify-between gap-2 px-4 py-3 text-sm" {
						div {
							span class="font-medium" '{person.email}'
							span class="text-muted-foreground" ' · {person.role == "owner" ? m.role_owner() : m.role_member()} · {person.twoFactor ? m.person_two_factor() : m.person_no_two_factor()}'
						}
						if owner && person.id != me.id {
							div class="flex gap-2" {
								Button size=sm variant=outline onclick={() => people(() => api().people.reset(person.id))} '{m.reset_link()}'
								Button size=sm variant=outline onclick={() => people(() => api().people.remove(person.id))} '{m.remove_line()}'
							}
						}
					}
				}
			}
			if owner {
				h3 class="mt-6 font-medium" '{m.invite_someone()}'
				form onsubmit={invite} class="mt-2 flex max-w-xl flex-wrap items-end gap-3" {
					label class="grid grow gap-1 text-sm" {
						'{m.email()}'
						input type=email bind:value={email} required autocomplete=off class={field}
					}
					label class="grid gap-1 text-sm" {
						'{m.role()}'
						select bind:value={role} class={field} {
							option value=member '{m.role_member()}'
							option value=owner '{m.role_owner()}'
						}
					}
					Button type=submit size=sm '{m.make_link()}'
				}
				if link {
					div class="mt-4 max-w-xl rounded-md border p-4" role=status {
						p class="text-sm" '{m.link_made({ email: link.email, day: day(link.expiresAt) })}'
						code class="mt-2 block break-all font-mono text-sm" '{addressOf(link)}'
						div class="mt-3 flex items-center gap-2" {
							Button size=sm variant=outline onclick={copy} '{m.copy_link()}'
							if copied {
								span class="text-sm text-muted-foreground" '{m.copied()}'
							}
						}
					}
				}
				if data.invites.length {
					h3 class="mt-6 font-medium" '{m.open_links()}'
					ul class="mt-2 divide-y rounded-md border" {
						each data.invites as open (open.id) {
							li class="flex flex-wrap items-center justify-between gap-2 px-4 py-3 text-sm" {
								span '{open.email} · {open.reset ? m.link_reset() : m.link_invite()} · {m.link_until({ day: day(open.expiresAt) })}'
								Button size=sm variant=outline onclick={() => people(() => api().people.revoke(open.id))} '{m.revoke()}'
							}
						}
					}
				}
			}
			if peopleError {
				p role=alert class="mt-3 text-sm text-destructive" '{peopleError}'
			}
		}
	}
</template>
