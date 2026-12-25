<script lang="ts">
	import type { JobEvent, JobStatus } from '@qa-gard/core';
	import { isFinal } from '@qa-gard/core/job';
	import { totalCost } from '@qa-gard/core/prices';
	import { untrack } from 'svelte';
	import { resolve } from '$app/paths';
	import { api, can, follow } from '#lib/api.js';
	import InfoTip from '#lib/components/InfoTip.svelte';
	import Evidence from '#lib/components/Evidence.svelte';
	import StatusBadge from '#lib/components/StatusBadge.svelte';
	import { Badge } from '#lib/components/ui/badge/index.js';
	import { Button } from '#lib/components/ui/button/index.js';
	import { m } from '#lib/paraglide/messages.js';
	import { count, explain, money, say, status as statusName, time } from '#lib/say.js';
	import type { PageProps } from './$types';

	let { data }: PageProps = $props();
	// a viewer reads: what starts a job or changes a flow is not shown to someone who may not do it
	let mayRun = $derived(can(data.session, 'runs.start'));

	// what the page loaded, then every event the server sends after it
	let events = $state<JobEvent[]>([]);
	let error = $state('');

	$effect(() => {
		// a list of its own: what the page loaded is not changed under it
		events = [...data.events];
		if (isFinal(data.job.status)) return;
		return follow(
			data.job.id,
			data.events.at(-1)?.seq ?? 0,
			(event) => events.push(event),
			() => {},
		);
	});

	let status = $derived(
		events.reduce<JobStatus>((last, event) => (event.type === 'status' ? event.status : last), data.job.status),
	);
	let reason = $derived(events.findLast((event) => event.type === 'status')?.reason);
	let stepEvents = $derived(events.filter((event) => event.type === 'step'));
	let checkEvents = $derived(events.filter((event) => event.type === 'check'));

	let rewordings = $derived(
		events.flatMap((event) =>
			event.type === 'log' && typeof event.message !== 'string' && event.message.code === 'step_reworded'
				? [event.message.params ?? {}]
				: [],
		),
	);
	/** The step a try of a draft waits on: it could not be done, and can be reworded. */
	let waitingOn = $derived(
		status === 'paused' && typeof reason === 'object' && reason.code === 'step_waiting' ? String(reason.params?.step) : null,
	);
	let newWords = $state('');
	$effect(() => {
		// Only when the step that waits changes: every event of the job makes `steps` anew, and
		// would put the old words back over what is being typed.
		const step = waitingOn;
		newWords = untrack(() => steps.find((other) => other.id === step)?.do ?? '');
	});

	/** The latest state of each step of the flow; a step with no event has not started. */
	let steps = $derived(
		(data.flow?.steps ?? []).map((step) => {
			const last = stepEvents.findLast((event) => event.stepId === step.id);
			// a try of a draft can give a step new words while it runs
			const reworded = rewordings.findLast((params) => params.step === step.id)?.text;
			return { ...step, ...(typeof reworded === 'string' ? { do: reworded } : {}), state: last?.state ?? ('waiting' as const), note: last?.note, screenshot: last?.screenshot };
		}),
	);
	/** The checks of the flow, then its never rules, then what the generic oracles saw. */
	let checks = $derived([
		...(data.flow?.checks ?? []).map((check) => ({
			...check,
			kind: 'check' as const,
			result: checkEvents.findLast((event) => event.checkId === check.id && !event.kind),
		})),
		...(data.flow?.never ?? []).map((rule) => ({
			...rule,
			kind: 'never' as const,
			result: checkEvents.findLast((event) => event.checkId === rule.id && event.kind === 'never'),
		})),
		...checkEvents
			.filter((event) => event.kind === 'oracle')
			.map((event) => ({ id: event.checkId, expect: oracleName(event.checkId), kind: 'oracle' as const, result: event })),
	]);

	/** What the models of this job used so far, per model, and what that cost. */
	let calls = $derived(events.filter((event) => event.type === 'usage'));
	let usage = $derived.by(() => {
		const totals = new Map<string, { input: number; cached: number; output: number }>();
		for (const call of calls) {
			const total = totals.get(call.model) ?? { input: 0, cached: 0, output: 0 };
			const cached = call.cacheReadTokens ?? 0;
			total.input += call.inputTokens + cached + (call.cacheWriteTokens ?? 0);
			total.cached += cached;
			total.output += call.outputTokens;
			totals.set(call.model, total);
		}
		return [...totals].map(([model, total]) => ({ model, ...total }));
	});
	let cost = $derived(totalCost(calls));

	let title = $derived(
		data.job.kind === 'prepare' ? m.kind_prepare() : data.job.kind === 'scan' ? m.kind_scan() : data.job.kind === 'explore' ? m.kind_explore() : data.job.kind === 'propose' ? m.kind_propose() : data.job.kind === 'breaks' ? m.kind_breaks({ flow: data.flow?.title ?? '' }) : data.job.kind === 'hunt' ? (data.flow ? m.kind_hunt({ flow: data.flow.title }) : m.kind_hunt_app()) : (data.flow?.title ?? data.job.flowId ?? ''),
	);
	let isRun = $derived(data.job.kind === 'run');
	/** What a break attempt came to: a run that failed on a step, not on a check, was not carried out. */
	let outcome = $derived(
		!data.job.variantId
			? null
			: status === 'passed'
				? ('held' as const)
				: status !== 'failed'
					? null
					: checkEvents.some((event) => !event.passed)
						? ('broke' as const)
						: ('stuck' as const),
	);

	const marks = { waiting: '○', started: '…', done: '✓', failed: '✗', refused: '⊘' } as const;
	const stateNames = {
		waiting: m.step_waiting,
		started: m.step_started,
		done: m.step_done,
		failed: m.step_failed,
		refused: m.step_refused,
	};
	const oracleNames: Record<string, () => string> = {
		'no-server-error': m.oracle_no_server_error,
		'no-page-error': m.oracle_no_page_error,
		'no-blank-page': m.oracle_no_blank_page,
		'no-endless-spinner': m.oracle_no_endless_spinner,
		'no-sideways-scroll': m.oracle_no_sideways_scroll,
	};
	function oracleName(id: string) {
		return oracleNames[id]?.() ?? id;
	}

	/** One event as a line of the raw record. Its type and ids are identifiers, so they stay as they are. */
	function line(event: JobEvent) {
		if (event.type === 'status') return `status ${statusName(event.status)}`;
		if (event.type === 'step') return `step ${event.stepId} ${stateNames[event.state]()}`;
		if (event.type === 'check') return `check ${event.checkId} ${event.passed ? m.check_passed() : m.check_not_passed()}`;
		if (event.type === 'usage') return `${event.model} ${count(event.inputTokens + (event.cacheReadTokens ?? 0) + (event.cacheWriteTokens ?? 0))} + ${count(event.outputTokens)}`;
		if (event.type === 'action') return event.action;
		return say(event.message);
	}

	// one at a time: a second press while the first is on its way would send it twice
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
	const reword = (stepId: string) => once(() => api().jobs.reword(data.job.id, stepId, newWords));
	const control = (action: 'pause' | 'resume') => once(() => api().jobs[action](data.job.id));
	/** A stop is never held back by something else that is on its way, and twice is as good as once. */
	async function stop() {
		error = '';
		try {
			await api().jobs.stop(data.job.id);
		} catch (e) {
			error = explain(e);
		}
	}
</script>

<template lang="braceml">
	svelte:head > title '{title} · qa-gard'

	p class="text-sm text-muted-foreground" {
		a href={resolve('/projects/[id]', { id: data.project.id })} class="underline-offset-4 hover:underline" '{data.project.name}'
	}
	div class="mt-1 flex flex-wrap items-center justify-between gap-4" {
		div class="flex items-center gap-3" {
			h1 class="text-2xl font-semibold tracking-tight" '{title}'
			StatusBadge status={status} kind={data.job.kind} outcome={outcome}
			if data.job.variantId {
				Badge variant=outline '{m.break_attempt()}'
			}
			if data.job.draft {
				Badge variant=outline '{m.try_of_draft()}'
			}
			if data.job.device == 'phone' {
				Badge variant=outline '{m.on_phone()}'
			}
		}
		if !isFinal(status) {
			div class="flex gap-2" {
				if waitingOn {
					if mayRun {
						Button variant=outline disabled={busy} onclick={() => control('resume')} '{m.try_step_again()}'
					}
				} else if status == 'paused' {
					if mayRun {
						Button disabled={busy} onclick={() => control('resume')} '{m.resume()}'
					}
				} else if data.job.kind != 'prepare' {
					if mayRun {
						Button variant=outline disabled={busy} onclick={() => control('pause')} '{m.pause()}'
					}
				}
				if mayRun {
					Button variant=destructive onclick={stop} '{m.stop()}'
				}
			}
		}
	}
	if reason {
		p class="mt-2 text-sm whitespace-pre-line text-muted-foreground" '{say(reason)}'
	}
	if error {
		p role=alert class="mt-2 text-sm text-destructive" '{error}'
	}
	if (data.job.kind == 'breaks' || data.job.kind == 'hunt') && data.job.flowId {
		p class="mt-2 text-sm" {
			a href={resolve('/projects/[id]/flows/[flowId]/breaks', { id: data.project.id, flowId: data.job.flowId })} class="underline underline-offset-4" '{m.break_testing()}'
		}
	} else if data.job.variantId && data.job.flowId {
		p class="mt-2 text-sm" {
			'{m.break_verdict()} '
			a href={resolve('/projects/[id]/flows/[flowId]/breaks', { id: data.project.id, flowId: data.job.flowId })} class="underline underline-offset-4" '{m.break_testing()}'
		}
	} else if isRun && data.editable && data.job.flowId {
		p class="mt-2 text-sm" {
			a href={resolve('/projects/[id]/flows/[flowId]', { id: data.project.id, flowId: data.job.flowId })} class="underline underline-offset-4" '{data.job.draft ? m.edit_draft() : m.edit_flow()}'
		}
	}
	if data.job.executor == 'demo' {
		p class="mt-4 rounded-md border border-dashed p-3 text-sm text-muted-foreground" '{m.demo_job()}'
	}
	if status == 'running' && isRun {
		p class="mt-2 text-xs text-muted-foreground" '{m.pause_hint()}'
	}

	if isRun {
		div class="mt-8 flex items-center gap-1" {
			h2 class="text-lg font-semibold" '{m.steps()}'
			InfoTip topic=steps
		}
		ol class="mt-3 divide-y rounded-md border" {
			each steps as step (step.id) {
				li class="flex gap-3 px-4 py-3" {
					span class={['w-4 text-center', step.state == 'failed' && 'text-destructive']} aria-hidden=true '{marks[step.state]}'
					div class="min-w-0 flex-1" {
						p '{step.do}'
						p class="text-sm text-muted-foreground" {
							span class="sr-only" '{stateNames[step.state]()}. '
							'{say(step.note)}'
						}
						if step.screenshot {
							Evidence jobId={data.job.id} file={step.screenshot} alt={m.shot_after_step()}
						}
						if waitingOn == step.id {
							form onsubmit={(event) => { event.preventDefault(); reword(step.id); }} class="mt-3 grid gap-2 rounded-md border border-dashed p-3" {
								label for=new-words class="text-sm font-medium" '{m.reword_label()}'
								p class="text-sm text-muted-foreground" '{m.reword_hint()}'
								textarea id=new-words bind:value={newWords} rows=2 required class="rounded-md border bg-background px-3 py-2 text-sm"
								div {
									if mayRun {
										Button type=submit size=sm disabled={busy} '{m.reword_go()}'
									}
								}
							}
						}
					}
				}
			}
		}

		div class="mt-8 flex items-center gap-1" {
			h2 class="text-lg font-semibold" '{m.checks()}'
			InfoTip topic=checks
		}
		ul class="mt-3 divide-y rounded-md border" {
			each checks as check (check.kind + check.id) {
				li class="flex gap-3 px-4 py-3" {
					span class={['w-4 text-center', check.result && !check.result.passed && 'text-destructive']} aria-hidden=true '{check.result ? (check.result.passed ? "✓" : "✗") : "○"}'
					div {
						p {
							if check.kind == 'never' {
								span class="me-2 text-xs font-semibold text-muted-foreground uppercase" '{m.never_label()}'
							} else if check.kind == 'oracle' {
								span class="me-2 text-xs font-semibold text-muted-foreground uppercase" '{m.oracle_label()}'
							}
							'{check.expect}'
						}
						p class="text-sm text-muted-foreground" {
							span class="sr-only" '{check.result ? (check.result.passed ? m.check_passed() : m.check_not_passed()) : m.check_not_evaluated()}. '
							'{say(check.result?.evidence)}'
						}
						if check.result?.screenshot {
							Evidence jobId={data.job.id} file={check.result.screenshot} alt={m.shot_at_check()}
						}
					}
				}
			}
		}
	}

	if usage.length {
		div class="mt-8 flex items-center gap-1" {
			h2 class="text-lg font-semibold" '{m.cost()}'
			InfoTip topic=cost
		}
		p class="mt-3" '{cost === null ? m.cost_unknown() : m.cost_total({ cost: money(cost) })}'
		ul class="mt-1 text-sm text-muted-foreground" {
			each usage as total (total.model) {
				li '{m.tokens_line({ model: total.model, input: count(total.input), cached: count(total.cached), output: count(total.output) })}'
			}
		}
	}

	h2 class="mt-8 text-lg font-semibold" '{m.events()}'
	ol class="mt-3 space-y-1 font-mono text-xs text-muted-foreground" {
		each events as event (event.seq) {
			li '{time(event.at)} {line(event)}'
		}
	}
</template>
