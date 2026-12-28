<script lang="ts">
	import { type CellState, isTestEnvironment, type StrategyGroup, strategies } from '@qa-gard/core/breaks';
	import { isFinal } from '@qa-gard/core/job';
	import { goto, invalidateAll } from '$app/navigation';
	import { resolve } from '$app/paths';
	import { api, at, type BreakTable, can, http, refused } from '#lib/api.js';
	import InfoTip from '#lib/components/InfoTip.svelte';
	import StatusBadge from '#lib/components/StatusBadge.svelte';
	import { Button } from '#lib/components/ui/button/index.js';
	import { m } from '#lib/paraglide/messages.js';
	import { explain } from '#lib/say.js';
	import { groupName, strategyName } from '#lib/strategies.js';
	import { untrack } from 'svelte';
	import { query } from 'torioki/svelte';
	import type { PageProps } from './$types';

	let { data: loaded }: PageProps = $props();
	// while a break attempt runs, the table follows it
	const table = query<BreakTable>(
		http,
		() => at`/projects/${loaded.project.id}/flows/${loaded.flow.id}/breaks`,
		{
			staleTime: 1000,
			refetchInterval: (now) => (now && Object.values(now.last).some((run) => !isFinal(run.status)) ? 2000 : false),
		},
	);
	let data = $derived({ ...loaded, ...table.current });
	$effect(() => {
		const problem = refused(table.error);
		if (problem) untrack(() => (error = explain(problem)));
	});
	// a viewer reads: what starts a job or changes a flow is not shown to someone who may not do it
	let mayRun = $derived(can(data.session, 'runs.start'));
	let mayEdit = $derived(can(data.session, 'flows.edit'));
	let error = $state('');
	let turns = $state(40);
	let demo = $derived(data.server?.executor !== 'claude');
	let variants = $derived(data.breaks?.variants ?? []);
	let allowed = $derived(data.files.config != null && isTestEnvironment(data.files.config));

	const groups = [...new Set(strategies.map((strategy) => strategy.group))] as StrategyGroup[];
	const marks: Record<CellState, string> = { held: '✓', broke: '✗', untried: '●', na: '–', none: '·' };
	const stateNames: Record<CellState, () => string> = {
		held: m.cell_held,
		broke: m.cell_broke,
		untried: m.cell_untried,
		na: m.cell_na,
		none: m.cell_none,
	};
	const cell = (strategy: string, step: string) => data.cells.find((c) => c.strategy === strategy && c.step === step);
	let counts = $derived(
		(Object.keys(marks) as CellState[]).map((state) => ({ state, count: data.cells.filter((c) => c.state === state).length })),
	);

	let running = $derived(Object.values(data.last).some((run) => !isFinal(run.status)));

	// One thing at a time: a second press while the first is on its way would start a second
	// job, and each job costs money.
	let busy = $state(false);
	async function once(work: () => Promise<unknown>) {
		if (busy) return;
		busy = true;
		error = '';
		try {
			await work();
		} catch (e) {
			error = explain(e);
		} finally {
			busy = false;
		}
	}

	const act = (work: () => Promise<unknown>) =>
		once(async () => {
			await work();
			await invalidateAll();
		});

	const generate = () =>
		once(async () => {
			const job = await api().projects.writeBreaks(data.project.id, data.flow.id);
			await goto(resolve('/jobs/[id]', { id: job.id }));
		});

	const hunt = () =>
		once(async () => {
			const job = await api().projects.hunt(data.project.id, data.flow.id, turns);
			await goto(resolve('/jobs/[id]', { id: job.id }));
		});

	function remove(variantId: string, title: string) {
		if (!confirm(m.delete_variant_confirm({ title }))) return;
		return act(() => api().projects.deleteVariant(data.project.id, data.flow.id, variantId));
	}
</script>

<template lang="braceml">
	svelte:head > title '{m.break_testing()} · {data.flow.title} · qa-gard'

	p class="text-sm text-muted-foreground" {
		a href={resolve('/projects/[id]', { id: data.project.id })} class="underline-offset-4 hover:underline" '{data.project.name}'
		' / '
		a href={resolve('/projects/[id]/flows/[flowId]', { id: data.project.id, flowId: data.flow.id })} class="underline-offset-4 hover:underline" '{data.flow.title}'
	}
	div class="mt-1 flex flex-wrap items-center justify-between gap-4" {
		div class="flex items-center gap-1.5" {
			h1 class="text-2xl font-semibold tracking-tight" '{m.break_testing()}'
			InfoTip topic=breaks
		}
		div class="flex gap-2" {
			if mayRun {
				Button variant=outline disabled={demo || busy} onclick={generate} '{variants.length ? m.write_more_variants() : m.write_variants()}'
			}
			if mayRun {
				Button disabled={variants.length == 0 || !allowed || running || busy} onclick={() => act(() => api().projects.runBreaks(data.project.id, data.flow.id))} '{m.run_all_variants()}'
			}
		}
	}
	p class="mt-2 max-w-prose text-sm text-muted-foreground" '{m.break_intro()}'
	if demo {
		p class="mt-2 text-sm text-muted-foreground" '{m.needs_key()}'
	}
	if data.files.config && !allowed {
		p role=alert class="mt-3 rounded-md border border-destructive/40 p-3 text-sm text-destructive" '{m.not_test_environment({ url: data.files.config.baseUrl })}'
	}
	if error {
		p role=alert class="mt-3 text-sm text-destructive" '{error}'
	}

	div class="mt-8 flex items-center gap-1.5" {
		h2 class="text-lg font-semibold" '{m.never_rules()}'
		InfoTip topic=never
	}
	if data.flow.never.length == 0 {
		p class="mt-2 text-sm text-muted-foreground" {
			'{m.no_never_rules()} '
			a href={resolve('/projects/[id]/flows/[flowId]', { id: data.project.id, flowId: data.flow.id })} class="underline underline-offset-4" '{m.edit_flow()}'
		}
	} else {
		ul class="mt-2 list-disc ps-5 text-sm" {
			each data.flow.never as rule (rule.id) {
				li '{rule.expect}'
			}
		}
	}

	div class="mt-8 flex items-center gap-1.5" {
		h2 class="text-lg font-semibold" '{m.coverage()}'
		InfoTip topic=coverage
	}
	p class="mt-2 flex flex-wrap gap-x-4 gap-y-1 text-sm text-muted-foreground" {
		each counts as item (item.state) {
			span {
				span class={['me-1 font-mono', item.state == 'broke' && 'text-destructive']} aria-hidden=true '{marks[item.state]}'
				'{stateNames[item.state]()}: {item.count}'
			}
		}
	}
	div class="mt-3 overflow-x-auto rounded-md border" {
		table class="w-full text-sm" {
			thead > tr class="border-b" {
				th scope=col class="px-3 py-2 text-start font-medium" '{m.col_strategy()}'
				each data.flow.steps as step, index (step.id) {
					th scope=col class="px-3 py-2 text-center font-medium" title={step.do} {
						'{index + 1}'
						span class="sr-only" ' {step.do}'
					}
				}
			}
			each groups as group (group) {
				tbody {
					tr class="border-b bg-muted/40" {
						th scope=rowgroup colspan={data.flow.steps.length + 1} class="px-3 py-1.5 text-start text-xs font-semibold text-muted-foreground uppercase" '{groupName(group)}'
					}
					each strategies.filter((strategy) => strategy.group == group) as strategy (strategy.id) {
						tr class="border-b last:border-b-0" {
							th scope=row class="px-3 py-1.5 text-start font-normal" '{strategyName(strategy.id)}'
							each data.flow.steps as step (step.id) {
								td class={['px-3 py-1.5 text-center font-mono', cell(strategy.id, step.id)?.state == 'broke' && 'font-bold text-destructive', (cell(strategy.id, step.id)?.state == 'none' || cell(strategy.id, step.id)?.state == 'na') && 'text-muted-foreground']} title={cell(strategy.id, step.id)?.why ?? stateNames[cell(strategy.id, step.id)?.state ?? 'none']()} {
									span aria-hidden=true '{marks[cell(strategy.id, step.id)?.state ?? "none"]}'
									span class="sr-only" '{stateNames[cell(strategy.id, step.id)?.state ?? "none"]()}'
								}
							}
						}
					}
				}
			}
		}
	}
	ol class="mt-2 list-decimal ps-5 text-sm text-muted-foreground" {
		each data.flow.steps as step (step.id) {
			li '{step.do}'
		}
	}

	h2 class="mt-8 text-lg font-semibold" '{m.variants()}'
	if variants.length == 0 {
		p class="mt-2 text-muted-foreground" '{m.no_variants()}'
	} else {
		ul class="mt-3 divide-y rounded-md border" {
			each variants as variant (variant.id) {
				li class="px-4 py-3" {
					div class="flex flex-wrap items-start justify-between gap-4" {
						div class="min-w-0" {
							p class="font-medium" '{variant.title}'
							p class="text-sm text-muted-foreground" '{strategyName(variant.strategy)} · {m.on_step({ step: data.flow.steps.findIndex((step) => step.id == variant.step) + 1 })}'
						}
						div class="flex shrink-0 items-center gap-2" {
							if data.last[variant.id] {
								a href={resolve('/jobs/[id]', { id: data.last[variant.id]?.jobId ?? '' })} aria-label={m.last_run()} {
									StatusBadge status={data.last[variant.id]?.status ?? 'queued'} outcome={data.last[variant.id]?.outcome}
								}
							} else {
								span class="text-sm text-muted-foreground" '{m.cell_untried()}'
							}
							if mayRun {
								Button size=sm disabled={!allowed || busy} onclick={() => act(() => api().projects.runVariant(data.project.id, data.flow.id, variant.id))} '{m.run()}'
							}
							if mayEdit {
								Button size=sm variant=outline onclick={() => remove(variant.id, variant.title)} '{m.remove_line()}'
							}
						}
					}
					if variant.found {
						p class="mt-2 text-sm" {
							span class="me-1 font-medium" '{m.found_by_exploring()}'
							'{variant.found}'
						}
					}
					details class="mt-2 text-sm" {
						summary class="cursor-pointer text-muted-foreground" '{m.steps_count({ count: variant.steps.length })}, {m.checks_count({ count: variant.checks.length })}'
						ol class="mt-2 list-decimal ps-5" {
							each variant.steps as step (step.id) {
								li {
									'{step.do}'
									if step.mayRefuse {
										span class="ms-2 text-xs text-muted-foreground" '({m.may_refuse()})'
									}
								}
							}
						}
						ul class="mt-2 list-disc ps-5" {
							each variant.checks as check (check.id) {
								li '{check.expect}'
							}
						}
						each variant.faults as fault, index (index) {
							p class="mt-2 text-xs text-muted-foreground" '{fault.kind == "slow" ? m.fault_slow({ ms: fault.ms }) : fault.kind == "fail" ? m.fault_fail({ url: fault.url ?? "*" }) : fault.kind == "signed-out" ? m.fault_signed_out() : m.fault_offline()}'
						}
					}
				}
			}
		}
	}
	if data.breaks?.skipped.length {
		details class="mt-4 text-sm" {
			summary class="cursor-pointer text-muted-foreground" '{m.skipped_cells({ count: data.breaks.skipped.length })}'
			ul class="mt-2 list-disc ps-5" {
				each data.breaks.skipped as skipped (skipped.strategy + skipped.step) {
					li '{strategyName(skipped.strategy)} · {m.on_step({ step: data.flow.steps.findIndex((step) => step.id == skipped.step) + 1 })}: {skipped.why}'
				}
			}
		}
	}

	div class="mt-8 flex items-center gap-1.5" {
		h2 class="text-lg font-semibold" '{m.hunt()}'
		InfoTip topic=hunt
	}
	p class="mt-2 max-w-prose text-sm text-muted-foreground" '{m.hunt_intro()}'
	div class="mt-3 flex flex-wrap items-center gap-2" {
		label class="text-sm" for=turns '{m.hunt_budget()}'
		select id=turns bind:value={turns} class="h-9 rounded-md border bg-background px-2 text-sm" {
			option value={20} '{m.hunt_turns({ turns: 20 })}'
			option value={40} '{m.hunt_turns({ turns: 40 })}'
			option value={80} '{m.hunt_turns({ turns: 80 })}'
		}
		if mayRun {
			Button variant=outline disabled={demo || !allowed || busy} onclick={hunt} '{m.hunt_start()}'
		}
	}
</template>
