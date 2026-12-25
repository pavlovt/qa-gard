<script lang="ts">
	import type { Flow, Project } from '@qa-gard/core';
	import { goto } from '$app/navigation';
	import { resolve } from '$app/paths';
	import { page } from '$app/state';
	import { api, can } from '#lib/api.js';
	import InfoTip from '#lib/components/InfoTip.svelte';
	import { Badge } from '#lib/components/ui/badge/index.js';
	import { Button } from '#lib/components/ui/button/index.js';
	import { Input } from '#lib/components/ui/input/index.js';
	import { Label } from '#lib/components/ui/label/index.js';
	import { m } from '#lib/paraglide/messages.js';
	import { explain, money } from '#lib/say.js';

	type Props = {
		project: Project;
		/** The flow to start from: none for a new one. */
		flow?: Flow | null;
		/** `new`: nothing is saved yet. `draft`: a file in drafts. `flow`: a flow of the suite. */
		kind: 'new' | 'draft' | 'flow';
		/** The goal of the app model this flow is for. */
		goalId?: string | undefined;
		/** The ids that are taken, so that a new flow gets one of its own. */
		taken: string[];
		/** Whether the server has a model to draft with. */
		canDraft: boolean;
		/** Whether the project says where the app answers, so that the flow can be tried. */
		canRun: boolean;
	};
	let { project, flow = null, kind, goalId, taken, canDraft, canRun }: Props = $props();
	// a viewer reads: what starts a job or changes a flow is not shown to someone who may not do it
	let mayRun = $derived(can(page.data.session, 'runs.start'));
	let mayEdit = $derived(can(page.data.session, 'flows.edit'));

	type Line = { key: number; id: string; text: string; source?: string | undefined; guess?: boolean };
	let keys = 0;
	const line = (id = '', text = '', more: { source?: string | undefined; guess?: true | undefined } = {}): Line => ({
		key: ++keys,
		id,
		text,
		source: more.source,
		guess: more.guess === true,
	});

	let goal = $state('');
	let title = $state('');
	let id = $state('');
	let idTouched = $state(false);
	let role = $state('');
	let needs = $state('');
	let why = $state('');
	// the screens the flow is for: both, unless one is taken out
	let onDesktop = $state(true);
	let onPhone = $state(true);
	let steps = $state<Line[]>([]);
	let checks = $state<Line[]>([]);
	let never = $state<Line[]>([]);
	let error = $state('');
	let busy = $state('');
	let form = $state<HTMLFormElement>();
	let cost = $state<number | null>(null);

	/** Fills the form from a flow: the one the page loaded, or a draft the model wrote. */
	function fill(from: Flow | null, keepId = false) {
		goal = from?.goal ?? goal;
		title = from?.title ?? '';
		if (!keepId) id = from?.id ?? '';
		role = from?.role ?? '';
		needs = (from?.needs ?? []).join('\n');
		why = from?.why ?? '';
		onDesktop = !from?.devices || from.devices.includes('desktop');
		onPhone = !from?.devices || from.devices.includes('phone');
		steps = from ? from.steps.map((step) => line(step.id, step.do)) : [line()];
		checks = from ? from.checks.map((check) => line(check.id, check.expect, check)) : [line()];
		never = (from?.never ?? []).map((rule) => line(rule.id, rule.expect));
	}
	// the form starts from the flow of the page; what is typed afterwards is the form's own
	// svelte-ignore state_referenced_locally
	fill(flow);

	/** An id from words: "Log out" becomes "log-out". Words in another script give nothing, and the caller falls back. */
	const slug = (text: string) =>
		text
			.toLowerCase()
			.normalize('NFKD')
			.replace(/[^a-z0-9]+/g, '-')
			.replace(/^-+|-+$/g, '')
			.slice(0, 40)
			.replace(/-+$/, '');

	/** An id nobody in `used` has; `used` gets it. */
	function unique(wanted: string, used: Set<string>) {
		let candidate = wanted;
		for (let n = 2; used.has(candidate); n++) candidate = `${wanted}-${n}`;
		used.add(candidate);
		return candidate;
	}

	$effect(() => {
		if (kind === 'new' && !idTouched) id = title ? unique(slug(title) || 'flow', new Set(taken)) : '';
	});

	let guessCount = $derived(checks.filter((check) => check.guess && check.text.trim()).length);

	/** The form as a flow. Lines left empty are dropped; a line without an id gets one from its words. */
	function built(): Flow {
		// the buttons are not the form's own, so the browser is asked to check the fields here
		if (form && !form.reportValidity()) throw new Error(m.form_incomplete());
		if (!onDesktop && !onPhone) throw new Error(m.field_devices_none());
		// a check and a never rule share one space of ids
		const judged = new Set([...checks, ...never].map((item) => item.id).filter(Boolean));
		const withIds = (lines: Line[], fallback: string, used = new Set(lines.map((item) => item.id).filter(Boolean))) => {
			return lines
				.filter((item) => item.text.trim())
				.map((item, index) => ({ ...item, id: item.id || unique(slug(item.text) || `${fallback}-${index + 1}`, used) }));
		};
		return {
			id: id.trim(),
			title: title.trim(),
			goal: goal.trim(),
			...(role.trim() ? { role: role.trim() } : {}),
			needs: needs
				.split('\n')
				.map((need) => need.trim())
				.filter(Boolean),
			steps: withIds(steps, 'step').map((step) => ({ id: step.id, do: step.text.trim() })),
			never: withIds(never, 'never', judged).map((rule) => ({ id: rule.id, expect: rule.text.trim() })),
			checks: withIds(checks, 'check', judged).map((check) => ({
				id: check.id,
				expect: check.text.trim(),
				...(check.source ? { source: check.source } : {}),
				...(check.guess ? { guess: true as const } : {}),
			})),
			...(why && kind !== 'flow' ? { why } : {}),
			// both is every screen: only a flow for one of them says so
			...(onDesktop !== onPhone ? { devices: [onDesktop ? ('desktop' as const) : ('phone' as const)] } : {}),
		};
	}

	const editor = (flowId: string) => resolve('/projects/[id]/flows/[flowId]', { id: project.id, flowId });
	const home = () => resolve('/projects/[id]', { id: project.id });

	/** Does one of the buttons' work, with the button's name shown as busy and a failure shown as a message. */
	async function act(name: string, work: () => Promise<void>) {
		error = '';
		busy = name;
		try {
			await work();
		} catch (e) {
			error = explain(e);
		} finally {
			busy = '';
		}
	}

	const draftWithModel = () =>
		act('draft', async () => {
			const drafted = await api().projects.draft(project.id, goal.trim());
			cost = drafted.cost;
			const typedGoal = goal;
			fill(drafted.flow, kind !== 'new');
			// the goal stays as the person typed it
			goal = typedGoal;
			// the model does not know which ids are taken
			if (kind === 'new') id = unique(id || 'flow', new Set(taken));
			idTouched = true;
		});

	const saveDraft = () =>
		act('save', async () => {
			const saved = await api().projects.saveDraft(project.id, built(), goalId);
			await goto(editor(saved.id), { replaceState: true, invalidateAll: true });
		});

	const tryIt = () =>
		act('try', async () => {
			const saved = await api().projects.saveDraft(project.id, built(), goalId);
			const job = await api().projects.try(project.id, saved.id);
			await goto(resolve('/jobs/[id]', { id: job.id }));
		});

	const saveFlow = () =>
		act('accept', async () => {
			// a new flow is first written as a draft: that refuses an id that is taken, and records the goal it is for
			if (kind === 'new') await api().projects.saveDraft(project.id, built(), goalId);
			await api().projects.saveFlow(project.id, built(), id.trim());
			await goto(home(), { invalidateAll: true });
		});

	const reject = () => {
		const reason = prompt(m.reject_reason());
		if (reason === null) return;
		return act('reject', async () => {
			await api().projects.reject(project.id, id, reason.trim() || undefined);
			await goto(home(), { invalidateAll: true });
		});
	};

	const remove = () => {
		if (!confirm(m.delete_flow_confirm({ title }))) return;
		return act('delete', async () => {
			await api().projects.deleteFlow(project.id, id);
			await goto(home(), { invalidateAll: true });
		});
	};

	const run = () =>
		act('run', async () => {
			await api().projects.saveFlow(project.id, built());
			const job = await api().projects.run(project.id, id);
			await goto(resolve('/jobs/[id]', { id: job.id }));
		});

	function move(lines: Line[], index: number, by: number) {
		const [item] = lines.splice(index, 1);
		if (item) lines.splice(index + by, 0, item);
	}
	const field = 'w-full rounded-md border bg-background px-3 py-2 text-sm';
</script>

<template lang="braceml">
	form bind:this={form} onsubmit={(event) => event.preventDefault()} class="mt-6 grid gap-6" {
		div class="grid gap-2" {
			Label for=flow-goal '{m.field_goal()}'
			textarea id=flow-goal bind:value={goal} rows=2 required placeholder={m.field_goal_hint()} class={field}
			div class="flex flex-wrap items-center gap-3" {
				if mayRun {
					Button type=button size=sm variant=outline disabled={!canDraft || goal.trim().length < 3 || busy != ''} onclick={draftWithModel} '{busy == "draft" ? m.drafting() : m.draft_with_model()}'
				}
				if !canDraft {
					span class="text-sm text-muted-foreground" '{m.needs_key()}'
				} else if cost !== null {
					span class="text-sm text-muted-foreground" '{m.draft_cost({ cost: money(cost) })}'
				}
			}
		}

		if why {
			p class="rounded-md border border-dashed p-3 text-sm" {
				span class="me-1 text-muted-foreground" '{m.why_proposed()}'
				'{why}'
			}
		}

		div class="grid gap-4 sm:grid-cols-2" {
			div class="grid gap-2" {
				Label for=flow-title '{m.field_title()}'
				Input id=flow-title bind:value={title} required
			}
			div class="grid gap-2" {
				Label for=flow-id '{m.field_id()}'
				Input id=flow-id bind:value={id} required readonly={kind != 'new'} oninput={() => (idTouched = true)} pattern="[a-z0-9][a-z0-9-]*" class="font-mono"
			}
			div class="grid gap-2" {
				Label for=flow-role '{m.field_role()}'
				Input id=flow-role bind:value={role} placeholder={m.field_role_hint()}
			}
			div class="grid gap-2" {
				Label for=flow-needs '{m.field_needs()}'
				textarea id=flow-needs bind:value={needs} rows=2 placeholder={m.field_needs_hint()} class={field}
			}
			fieldset class="grid gap-2" {
				legend class="text-sm font-medium" '{m.field_devices()}'
				div class="flex flex-wrap gap-4 text-sm" {
					label class="flex items-center gap-2" {
						input type=checkbox bind:checked={onDesktop}
						'{m.screen_desktop()}'
					}
					label class="flex items-center gap-2" {
						input type=checkbox bind:checked={onPhone}
						'{m.screen_phone()}'
					}
				}
				p class="text-sm text-muted-foreground" '{m.field_devices_hint()}'
			}
		}

		section {
			div class="flex items-center gap-1" {
				h2 class="text-lg font-semibold" '{m.steps()}'
				InfoTip topic=steps
			}
			ol class="mt-3 grid gap-2" {
				each steps as step, index (step.key) {
					li class="flex items-start gap-2" {
						span class="w-6 pt-2 text-end text-sm text-muted-foreground" aria-hidden=true '{index + 1}.'
						textarea bind:value={step.text} rows=1 aria-label={m.step_n({ n: index + 1 })} class={field}
						Button type=button size=sm variant=ghost disabled={index == 0} aria-label={m.move_up()} onclick={() => move(steps, index, -1)} '↑'
						Button type=button size=sm variant=ghost disabled={index == steps.length - 1} aria-label={m.move_down()} onclick={() => move(steps, index, 1)} '↓'
						Button type=button size=sm variant=ghost disabled={steps.length == 1} aria-label={m.remove_line()} onclick={() => steps.splice(index, 1)} '✕'
					}
				}
			}
			Button type=button size=sm variant=outline class="mt-2" onclick={() => steps.push(line())} '{m.add_step()}'
		}

		section {
			div class="flex items-center gap-1" {
				h2 class="text-lg font-semibold" '{m.checks()}'
				InfoTip topic=checks
			}
			if guessCount {
				p class="mt-2 text-sm text-muted-foreground" '{m.guess_explained()}'
			}
			ul class="mt-3 grid gap-3" {
				each checks as check, index (check.key) {
					li class="grid gap-1" {
						div class="flex items-start gap-2" {
							textarea bind:value={check.text} rows=1 aria-label={m.check_n({ n: index + 1 })} oninput={() => (check.guess = false)} class={field}
							Button type=button size=sm variant=ghost disabled={checks.length == 1} aria-label={m.remove_line()} onclick={() => checks.splice(index, 1)} '✕'
						}
						if check.source || check.guess {
							div class="flex flex-wrap items-center gap-2 text-xs text-muted-foreground" {
								if check.guess {
									Badge variant=destructive '{m.guess()}'
									Button type=button size=sm variant=outline onclick={() => (check.guess = false)} '{m.confirm_check()}'
								}
								if check.source {
									span class="font-mono" '{check.source}'
								}
							}
						}
					}
				}
			}
			Button type=button size=sm variant=outline class="mt-2" onclick={() => checks.push(line())} '{m.add_check()}'
		}

		section {
			div class="flex items-center gap-1" {
				h2 class="text-lg font-semibold" '{m.never_rules()}'
				InfoTip topic=never
			}
			p class="mt-2 text-sm text-muted-foreground" '{m.never_explained()}'
			ul class="mt-3 grid gap-2" {
				each never as rule, index (rule.key) {
					li class="flex items-start gap-2" {
						textarea bind:value={rule.text} rows=1 aria-label={m.never_n({ n: index + 1 })} class={field}
						Button type=button size=sm variant=ghost aria-label={m.remove_line()} onclick={() => never.splice(index, 1)} '✕'
					}
				}
			}
			Button type=button size=sm variant=outline class="mt-2" onclick={() => never.push(line())} '{m.add_never()}'
		}

		if error {
			p role=alert class="text-sm text-destructive" '{error}'
		}

		div class="flex flex-wrap items-center gap-2 border-t pt-4" {
			if kind == 'flow' {
				if mayEdit {
					Button type=button disabled={busy != ''} onclick={() => act('accept', async () => { await api().projects.saveFlow(project.id, built()); await goto(home(), { invalidateAll: true }); })} '{m.save()}'
				}
				if mayRun && mayEdit {
					Button type=button variant=outline disabled={busy != '' || !canRun} onclick={run} '{m.save_and_run()}'
				}
				Button variant=outline href={resolve('/projects/[id]/flows/[flowId]/breaks', { id: project.id, flowId: id })} '{m.break_testing()}'
				if mayEdit {
					Button type=button variant=destructive class="ms-auto" disabled={busy != ''} onclick={remove} '{m.delete_flow()}'
				}
			} else {
				if mayRun && mayEdit {
					Button type=button disabled={busy != '' || !canRun} onclick={tryIt} '{busy == "try" ? m.starting() : m.try_it()}'
				}
				if mayEdit {
					Button type=button variant=outline disabled={busy != ''} onclick={saveDraft} '{m.save_draft()}'
				}
				if mayEdit {
					Button type=button variant=outline disabled={busy != '' || guessCount > 0} onclick={saveFlow} '{m.add_to_suite()}'
				}
				if kind == 'draft' {
					if mayEdit {
						Button type=button variant=destructive class="ms-auto" disabled={busy != ''} onclick={reject} '{m.reject()}'
					}
				}
			}
			a href={home()} class="text-sm text-muted-foreground underline-offset-4 hover:underline" '{m.cancel()}'
		}
		if kind != 'flow' {
			p class="text-sm text-muted-foreground" '{guessCount ? m.guess_blocks() : m.try_explained()}'
		}
	}
</template>
