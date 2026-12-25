<script lang="ts">
	import { invalidateAll } from '$app/navigation';
	import { resolve } from '$app/paths';
	import { api, can, type InviteLink, type Permission, type RoleInfo } from '#lib/api.js';
	import { Button } from '#lib/components/ui/button/index.js';
	import { m } from '#lib/paraglide/messages.js';
	import { explain, permissionHint, permissionName, roleLabel } from '#lib/say.js';
	import type { PageProps } from './$types';

	let { data }: PageProps = $props();

	let me = $derived(data.session?.user ?? null);
	// who manages people invites, removes, gives roles and makes them
	let manager = $derived(can(data.session, 'people.manage'));
	let mine = $derived<Permission[]>(me?.permissions ?? []);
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
	let role = $state('member');
	// someone whose own role is below that one cannot give it: the list starts at what they can
	$effect(() => {
		const first = givable[0]?.name;
		if (first && !givable.some((one) => one.name === role)) role = first;
	});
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
		try {
			// not there on a page that is not served over https or from this machine
			await navigator.clipboard.writeText(addressOf(link));
			copied = true;
		} catch {
			peopleError = m.copy_failed();
		}
	}

	function signOut(person: { id: string; email: string }) {
		if (!confirm(m.sign_out_everywhere_confirm({ email: person.email }))) return;
		return people(() => api().people.signOut(person.id));
	}

	// where this account is signed in
	let sessionError = $state('');
	async function endSession(id: string) {
		sessionError = '';
		try {
			await api().people.endSession(id);
			await invalidateAll();
		} catch (e) {
			sessionError = explain(e);
		}
	}
	const moment = (value: string) => new Date(value).toLocaleString();

	function removePerson(person: { id: string; email: string }) {
		if (!confirm(m.person_remove_confirm({ email: person.email }))) return;
		return people(() => api().people.remove(person.id));
	}

	// roles: nobody gives what they do not have, so a role with more than mine is not offered and not changed here
	let roles = $derived(data.roles?.roles ?? []);
	let catalog = $derived(data.roles?.permissions ?? []);
	const within = (given: RoleInfo) => given.permissions.every((permission) => mine.includes(permission));
	let givable = $derived(roles.filter(within));
	const rolesOf = (current: string) => (givable.some((one) => one.name === current) ? givable : []);

	let roleError = $state('');
	let newName = $state('');
	let newPermissions = $state<Permission[]>([]);
	/** What is ticked for a custom role and not saved yet, by the role's name. */
	let edited = $state<Record<string, Permission[]>>({});
	const ticked = (given: RoleInfo) => edited[given.name] ?? given.permissions;
	const toggled = (list: Permission[], permission: Permission, on: boolean) =>
		on ? [...list, permission] : list.filter((one) => one !== permission);

	async function roleStep(step: () => Promise<unknown>) {
		roleError = '';
		try {
			await step();
			await invalidateAll();
		} catch (e) {
			roleError = explain(e);
		}
	}
	function createRole(event: SubmitEvent) {
		event.preventDefault();
		return roleStep(async () => {
			await api().people.createRole(newName.trim().toLowerCase(), newPermissions);
			newName = '';
			newPermissions = [];
		});
	}
	const saveRole = (given: RoleInfo) =>
		roleStep(async () => {
			await api().people.updateRole(given.name, ticked(given));
			delete edited[given.name];
		});
	function removeRole(given: RoleInfo) {
		if (!confirm(m.role_remove_confirm({ role: given.name }))) return;
		return roleStep(() => api().people.removeRole(given.name));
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
		p class="mt-2 text-sm text-muted-foreground" '{m.signed_in_as({ email: me.email })} · {roleLabel(me.role)}'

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
			h2 class="text-lg font-semibold" '{m.sessions_title()}'
			p class="mt-2 max-w-prose text-sm text-muted-foreground" '{m.sessions_intro()}'
			ul class="mt-3 max-w-xl divide-y rounded-md border" {
				each data.sessions as one (one.id) {
					li class="flex flex-wrap items-center justify-between gap-2 px-4 py-3 text-sm" {
						span {
							span class="font-medium" '{one.current ? m.session_this() : m.session_other()}'
							span class="text-muted-foreground" ' · {m.session_until({ day: day(one.expiresAt) })}'
						}
						if !one.current {
							Button size=sm variant=outline onclick={() => endSession(one.id)} '{m.session_end()}'
						}
					}
				}
			}
			if sessionError {
				p role=alert class="mt-3 text-sm text-destructive" '{sessionError}'
			}
		}

		section class="mt-10" {
			h2 class="text-lg font-semibold" '{m.people()}'
			p class="mt-2 max-w-prose text-sm text-muted-foreground" '{manager ? m.people_intro_manager() : m.people_intro_other()}'
			ul class="mt-3 divide-y rounded-md border" {
				each data.people as person (person.id) {
					li class="flex flex-wrap items-center justify-between gap-2 px-4 py-3 text-sm" {
						div {
							span class="font-medium" '{person.email}'
							span class="text-muted-foreground" ' · {roleLabel(person.role)} · {person.twoFactor ? m.person_two_factor() : m.person_no_two_factor()}'
						}
						if manager && person.id != me.id && rolesOf(person.role).length {
							div class="flex flex-wrap items-center gap-2" {
								select value={person.role} aria-label={m.role_of({ email: person.email })} onchange={(event) => people(async () => void (await api().people.setRole(person.id, event.currentTarget.value)))} class="rounded-md border bg-background px-2 py-1.5 text-sm" {
									each rolesOf(person.role) as one (one.name) {
										option value={one.name} '{roleLabel(one.name)}'
									}
								}
								Button size=sm variant=outline onclick={() => people(() => api().people.reset(person.id))} '{m.reset_link()}'
								Button size=sm variant=outline onclick={() => signOut(person)} '{m.sign_out_everywhere()}'
								Button size=sm variant=outline onclick={() => removePerson(person)} '{m.remove_line()}'
							}
						}
					}
				}
			}
			if manager {
				h3 class="mt-6 font-medium" '{m.invite_someone()}'
				form onsubmit={invite} class="mt-2 flex max-w-xl flex-wrap items-end gap-3" {
					label class="grid grow gap-1 text-sm" {
						'{m.email()}'
						input type=email bind:value={email} required autocomplete=off class={field}
					}
					label class="grid gap-1 text-sm" {
						'{m.role()}'
						select bind:value={role} class={field} {
							each givable as one (one.name) {
								option value={one.name} '{roleLabel(one.name)}'
							}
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

		section class="mt-10" {
			h2 class="text-lg font-semibold" '{m.roles()}'
			p class="mt-2 max-w-prose text-sm text-muted-foreground" '{manager ? m.roles_intro_manager() : m.roles_intro()}'
			ul class="mt-3 grid gap-4" {
				each roles as given (given.name) {
					li class="rounded-md border p-4" {
						div class="flex flex-wrap items-baseline justify-between gap-2" {
							h3 class="font-medium" '{roleLabel(given.name)}'
							p class="text-sm text-muted-foreground" '{given.builtIn ? m.role_built_in() : m.role_custom()} · {m.role_people({ count: given.users })}'
						}
						if given.name == 'admin' {
							p class="mt-2 text-sm text-muted-foreground" '{m.role_admin_all()}'
						} else if given.builtIn && given.permissions.length == 0 {
							p class="mt-2 text-sm text-muted-foreground" '{m.role_reads_only()}'
						} else {
							ul class="mt-3 grid gap-2 sm:grid-cols-2" {
								each catalog as permission (permission) {
									if !given.builtIn && manager && within(given) {
										li > label class="flex items-start gap-2 text-sm" {
											input type=checkbox class="mt-1" checked={ticked(given).includes(permission)} disabled={!mine.includes(permission)} onchange={(event) => (edited[given.name] = toggled(ticked(given), permission, event.currentTarget.checked))}
											span {
												span class="font-medium" '{permissionName(permission)}'
												span class="block text-muted-foreground" '{permissionHint(permission)}'
											}
										}
									} else if given.permissions.includes(permission) {
										li class="text-sm" {
											span class="font-medium" '{permissionName(permission)}'
											span class="block text-muted-foreground" '{permissionHint(permission)}'
										}
									}
								}
							}
							if !given.builtIn && manager && within(given) {
								div class="mt-3 flex gap-2" {
									Button size=sm variant=outline disabled={!edited[given.name]} onclick={() => saveRole(given)} '{m.save()}'
									Button size=sm variant=outline onclick={() => removeRole(given)} '{m.remove_line()}'
								}
							}
						}
					}
				}
			}
			if manager {
				h3 class="mt-6 font-medium" '{m.role_new()}'
				form onsubmit={createRole} class="mt-2 grid max-w-3xl gap-3" {
					label class="grid max-w-sm gap-1 text-sm" {
						'{m.role_name()}'
						input bind:value={newName} required maxlength=40 pattern="[A-Za-z0-9]+(-[A-Za-z0-9]+)*" placeholder="release-manager" autocomplete=off autocapitalize=off spellcheck=false class={field}
					}
					ul class="grid gap-2 sm:grid-cols-2" {
						each catalog as permission (permission) {
							if mine.includes(permission) {
								li > label class="flex items-start gap-2 text-sm" {
									input type=checkbox class="mt-1" checked={newPermissions.includes(permission)} onchange={(event) => (newPermissions = toggled(newPermissions, permission, event.currentTarget.checked))}
									span {
										span class="font-medium" '{permissionName(permission)}'
										span class="block text-muted-foreground" '{permissionHint(permission)}'
									}
								}
							}
						}
					}
					div > Button type=submit size=sm '{m.role_create()}'
				}
			}
			if roleError {
				p role=alert class="mt-3 text-sm text-destructive" '{roleError}'
			}
		}

		if manager {
			section class="mt-10" {
				h2 class="text-lg font-semibold" '{m.audit_title()}'
				p class="mt-2 max-w-prose text-sm text-muted-foreground" '{m.audit_intro()}'
				if data.audit.length {
					div class="mt-3 overflow-x-auto rounded-md border" {
						table class="w-full text-left text-sm" {
							thead class="border-b text-muted-foreground" {
								tr {
									th scope=col class="px-4 py-2 font-medium" '{m.audit_when()}'
									th scope=col class="px-4 py-2 font-medium" '{m.audit_who()}'
									th scope=col class="px-4 py-2 font-medium" '{m.audit_what()}'
									th scope=col class="px-4 py-2 font-medium" '{m.audit_from()}'
								}
							}
							tbody class="divide-y" {
								each data.audit as line, index (index) {
									tr {
										td class="px-4 py-2 whitespace-nowrap" '{moment(line.at)}'
										td class="px-4 py-2" '{line.actor || m.audit_nobody()}'
										td class="px-4 py-2 font-mono text-xs break-all" '{line.action}'
										td class="px-4 py-2 text-muted-foreground" '{line.address ?? ""}'
									}
								}
							}
						}
					}
				} else {
					p class="mt-3 text-sm text-muted-foreground" '{m.audit_empty()}'
				}
			}
		}
	}
</template>
