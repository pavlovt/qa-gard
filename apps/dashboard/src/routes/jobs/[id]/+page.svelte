<script lang="ts">
	import type { JobEvent, JobStatus } from '@qa-gard/core';
	import { isFinal } from '@qa-gard/core/job';
	import { resolve } from '$app/paths';
	import { api, follow } from '#lib/api.js';
	import InfoTip from '#lib/components/InfoTip.svelte';
	import Evidence from '#lib/components/Evidence.svelte';
	import StatusBadge from '#lib/components/StatusBadge.svelte';
	import { Button } from '#lib/components/ui/button/index.js';
	import { m } from '#lib/paraglide/messages.js';
	import { count, explain, say, status as statusName, time } from '#lib/say.js';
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

	const marks = { waiting: '○', started: '…', done: '✓', failed: '✗' } as const;
	const stateNames = { waiting: m.step_waiting, started: m.step_started, done: m.step_done, failed: m.step_failed };

	/** One event as a line of the raw record. Its type and ids are identifiers, so they stay as they are. */
	function line(event: JobEvent) {
		if (event.type === 'status') return `status ${statusName(event.status)}`;
		if (event.type === 'step') return `step ${event.stepId} ${stateNames[event.state]()}`;
		if (event.type === 'check') return `check ${event.checkId} ${event.passed ? m.check_passed() : m.check_not_passed()}`;
		if (event.type === 'usage') return m.tokens_line({ model: event.model, input: count(event.inputTokens), output: count(event.outputTokens) });
		return event.message;
	}

	async function control(action: 'pause' | 'resume' | 'stop') {
		error = '';
		try {
			await api().jobs[action](data.job.id);
		} catch (e) {
			error = explain(e);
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
					Button onclick={() => control('resume')} '{m.resume()}'
				} else {
					Button variant=outline onclick={() => control('pause')} '{m.pause()}'
				}
				Button variant=destructive onclick={() => control('stop')} '{m.stop()}'
			}
		}
	}
	if reason {
		p class="mt-2 text-sm text-muted-foreground" '{say(reason)}'
	}
	if error {
		p role=alert class="mt-2 text-sm text-destructive" '{error}'
	}
	if data.job.executor == 'demo' {
		p class="mt-4 rounded-md border border-dashed p-3 text-sm text-muted-foreground" '{m.demo_job()}'
	}
	if status == 'running' {
		p class="mt-2 text-xs text-muted-foreground" '{m.pause_hint()}'
	}

	div class="mt-8 flex items-center gap-1" {
		h2 class="text-lg font-semibold" '{m.steps()}'
		InfoTip topic=steps
	}
	ol class="mt-3 divide-y rounded-md border" {
		each steps as step (step.id) {
			li class="flex gap-3 px-4 py-3" {
				span class={['w-4 text-center', step.state == 'failed' && 'text-destructive']} aria-hidden=true '{marks[step.state]}'
				div {
					p '{step.do}'
					p class="text-sm text-muted-foreground" {
						span class="sr-only" '{stateNames[step.state]()}. '
						'{say(step.note)}'
					}
					if step.screenshot {
						Evidence jobId={data.job.id} file={step.screenshot} alt={m.shot_after_step()}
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
		each checks as check (check.id) {
			li class="flex gap-3 px-4 py-3" {
				span class={['w-4 text-center', check.result && !check.result.passed && 'text-destructive']} aria-hidden=true '{check.result ? (check.result.passed ? "✓" : "✗") : "○"}'
				div {
					p '{check.expect}'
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

	if usage.length {
		h2 class="mt-8 text-lg font-semibold" '{m.tokens_used()}'
		ul class="mt-3 text-sm text-muted-foreground" {
			each usage as total (total.model) {
				li '{m.tokens_line({ model: total.model, input: count(total.input), output: count(total.output) })}'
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
