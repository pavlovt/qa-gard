<script lang="ts">
	import type { JobEvent, JobStatus } from '@qa-gard/core';
	import { isFinal } from '@qa-gard/core/job';
	import { resolve } from '$app/paths';
	import { api, follow } from '#lib/api.js';
	import InfoTip from '#lib/components/InfoTip.svelte';
	import Evidence from '#lib/components/Evidence.svelte';
	import StatusBadge from '#lib/components/StatusBadge.svelte';
	import { Button } from '#lib/components/ui/button/index.js';
	import type { PageProps } from './$types';

	let { data }: PageProps = $props();

	// what the page loaded, then every event the server sends after it
	let events = $state<JobEvent[]>([]);
	let error = $state('');

	$effect(() => {
		events = data.events;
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

	/** The latest state of each step of the flow; a step with no event has not started. */
	let steps = $derived(
		(data.flow?.steps ?? []).map((step) => {
			const last = stepEvents.findLast((event) => event.stepId === step.id);
			return { ...step, state: last?.state ?? ('waiting' as const), note: last?.note, screenshot: last?.screenshot };
		}),
	);
	let checks = $derived(
		(data.flow?.checks ?? []).map((check) => ({
			...check,
			result: checkEvents.find((event) => event.checkId === check.id),
		})),
	);

	/** What the models of this job used so far, per model. */
	let usage = $derived.by(() => {
		const totals = new Map<string, { input: number; output: number }>();
		for (const event of events) {
			if (event.type !== 'usage') continue;
			const total = totals.get(event.model) ?? { input: 0, output: 0 };
			totals.set(event.model, { input: total.input + event.inputTokens, output: total.output + event.outputTokens });
		}
		return [...totals].map(([model, total]) => ({ model, ...total }));
	});
	const count = new Intl.NumberFormat();

	const marks = { waiting: '○', started: '…', done: '✓', failed: '✗' } as const;
	const timeFormat = new Intl.DateTimeFormat(undefined, { timeStyle: 'medium' });

	async function control(action: 'pause' | 'resume' | 'stop') {
		error = '';
		try {
			await api().jobs[action](data.job.id);
		} catch (e) {
			error = e instanceof Error ? e.message : String(e);
		}
	}
</script>

<template lang="braceml">
	svelte:head > title '{data.flow?.title ?? data.job.kind} · qa-gard'

	p class="text-sm text-muted-foreground" {
		a href={resolve('/projects/[id]', { id: data.project.id })} class="underline-offset-4 hover:underline" '{data.project.name}'
	}
	div class="mt-1 flex flex-wrap items-center justify-between gap-4" {
		div class="flex items-center gap-3" {
			h1 class="text-2xl font-semibold tracking-tight" '{data.flow?.title ?? data.job.flowId}'
			StatusBadge status={status}
		}
		if !isFinal(status) {
			div class="flex gap-2" {
				if status == 'paused' {
					Button onclick={() => control('resume')} 'Resume'
				} else {
					Button variant=outline onclick={() => control('pause')} 'Pause'
				}
				Button variant=destructive onclick={() => control('stop')} 'Stop'
			}
		}
	}
	if reason {
		p class="mt-2 text-sm text-muted-foreground" '{reason}'
	}
	if error {
		p role=alert class="mt-2 text-sm text-destructive" '{error}'
	}
	if data.job.executor == 'demo' {
		p class="mt-4 rounded-md border border-dashed p-3 text-sm text-muted-foreground" 'This job uses the demo executor: no browser is opened, the steps only wait, and no check is evaluated. Its result says nothing about the tested app.'
	}
	if status == 'running' {
		p class="mt-2 text-xs text-muted-foreground" 'A pause takes effect when the step that is running has finished.'
	}

	div class="mt-8 flex items-center gap-1" {
		h2 class="text-lg font-semibold" 'Steps'
		InfoTip topic=steps
	}
	ol class="mt-3 divide-y rounded-md border" {
		each steps as step (step.id) {
			li class="flex gap-3 px-4 py-3" {
				span class={['w-4 text-center', step.state == 'failed' && 'text-destructive']} aria-hidden=true '{marks[step.state]}'
				div {
					p '{step.do}'
					p class="text-sm text-muted-foreground" {
						span class="sr-only" '{step.state}. '
						'{step.note ?? ""}'
					}
					if step.screenshot {
						Evidence jobId={data.job.id} file={step.screenshot} alt="The page after this step"
					}
				}
			}
		}
	}

	div class="mt-8 flex items-center gap-1" {
		h2 class="text-lg font-semibold" 'Checks'
		InfoTip topic=checks
	}
	ul class="mt-3 divide-y rounded-md border" {
		each checks as check (check.id) {
			li class="flex gap-3 px-4 py-3" {
				span class={['w-4 text-center', check.result && !check.result.passed && 'text-destructive']} aria-hidden=true '{check.result ? (check.result.passed ? "✓" : "✗") : "○"}'
				div {
					p '{check.expect}'
					p class="text-sm text-muted-foreground" {
						span class="sr-only" '{check.result ? (check.result.passed ? "Passed. " : "Not passed. ") : "Not evaluated. "}'
						'{check.result?.evidence ?? ""}'
					}
					if check.result?.screenshot {
						Evidence jobId={data.job.id} file={check.result.screenshot} alt="The page when this check was judged"
					}
				}
			}
		}
	}

	if usage.length {
		h2 class="mt-8 text-lg font-semibold" 'Tokens used'
		ul class="mt-3 text-sm text-muted-foreground" {
			each usage as total (total.model) {
				li '{total.model}: {count.format(total.input)} in, {count.format(total.output)} out'
			}
		}
	}

	h2 class="mt-8 text-lg font-semibold" 'Events'
	ol class="mt-3 space-y-1 font-mono text-xs text-muted-foreground" {
		each events as event (event.seq) {
			li '{timeFormat.format(new Date(event.at))} {event.type} {event.type == "status" ? event.status : event.type == "step" ? event.stepId + " " + event.state : event.type == "check" ? event.checkId + " " + (event.passed ? "passed" : "not passed") : event.type == "usage" ? event.model + " " + event.inputTokens + " in, " + event.outputTokens + " out" : event.message}'
		}
	}
</template>
