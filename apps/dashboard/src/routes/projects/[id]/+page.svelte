<script lang="ts">
	import { goto } from '$app/navigation';
	import { resolve } from '$app/paths';
	import { api } from '#lib/api.js';
	import InfoTip from '#lib/components/InfoTip.svelte';
	import StatusBadge from '#lib/components/StatusBadge.svelte';
	import { Button } from '#lib/components/ui/button/index.js';
	import {
		Table,
		TableBody,
		TableCell,
		TableHead,
		TableHeader,
		TableRow,
	} from '#lib/components/ui/table/index.js';
	import { m } from '#lib/paraglide/messages.js';
	import { dateTime, explain, say } from '#lib/say.js';
	import type { PageProps } from './$types';

	let { data }: PageProps = $props();

	let error = $state('');
	const flowTitle = (id: string | null) => data.files.flows.find((flow) => flow.id === id)?.title ?? id ?? '';

	async function run(flowId: string) {
		error = '';
		try {
			const job = await api().projects.run(data.project.id, flowId);
			await goto(resolve('/jobs/[id]', { id: job.id }));
		} catch (e) {
			error = explain(e);
		}
	}

	async function remove() {
		if (!confirm(m.remove_confirm({ name: data.project.name }))) return;
		await api().projects.remove(data.project.id);
		await goto(resolve('/'));
	}
</script>

<template lang="braceml">
	svelte:head > title '{data.project.name} · qa-gard'

	div class="flex items-start justify-between gap-4" {
		div {
			h1 class="text-2xl font-semibold tracking-tight" '{data.project.name}'
			p class="mt-1 text-sm text-muted-foreground" '{data.project.path}'
		}
		Button variant=outline onclick={remove} '{m.remove()}'
	}

	if !data.files.initialized {
		p class="mt-6 rounded-md border border-dashed p-4 text-sm text-muted-foreground" '{m.not_initialized()}'
	} else if data.files.configError {
		p role=alert class="mt-6 rounded-md border border-destructive/40 p-4 text-sm text-destructive" '{say({ code: "config_invalid", params: { detail: data.files.configError } })}'
	} else if data.files.config {
		p class="mt-6 text-sm" {
			span class="text-muted-foreground" '{m.tested_at()}'
			' {data.files.config.baseUrl}'
		}
	} else {
		p class="mt-6 rounded-md border border-dashed p-4 text-sm text-muted-foreground" '{m.no_config()}'
	}

	div class="mt-10 flex items-center gap-1.5" {
		h2 class="text-lg font-semibold" '{m.flows()}'
		InfoTip topic=flows
	}
	if error {
		p role=alert class="mt-2 text-sm text-destructive" '{error}'
	}
	if data.files.flows.length == 0 {
		p class="mt-2 text-muted-foreground" '{m.no_flows()}'
	} else {
		ul class="mt-3 divide-y rounded-md border" {
			each data.files.flows as flow (flow.id) {
				li class="flex items-center justify-between gap-4 px-4 py-3" {
					div {
						p class="font-medium" '{flow.title}'
						p class="text-sm text-muted-foreground" '{flow.goal} · {m.steps_count({ count: flow.steps.length })}, {m.checks_count({ count: flow.checks.length })}'
					}
					Button size=sm disabled={!data.files.config} onclick={() => run(flow.id)} '{m.run()}'
				}
			}
		}
	}
	each data.files.flowErrors as bad (bad.file) {
		p role=alert class="mt-2 text-sm text-destructive" '{bad.file}: {bad.error}'
	}

	h2 class="mt-10 text-lg font-semibold" '{m.latest_jobs()}'
	if data.jobs.length == 0 {
		p class="mt-2 text-muted-foreground" '{m.no_jobs()}'
	} else {
		div class="mt-3 overflow-x-auto rounded-md border" {
			Table {
				TableHeader > TableRow {
					TableHead '{m.col_started()}'
					TableHead '{m.col_flow()}'
					TableHead '{m.col_executor()}'
					TableHead '{m.col_status()}'
				}
				TableBody {
					each data.jobs as job (job.id) {
						TableRow {
							TableCell class="whitespace-nowrap" {
								a href={resolve('/jobs/[id]', { id: job.id })} class="underline-offset-4 hover:underline" '{dateTime(job.createdAt)}'
							}
							TableCell '{flowTitle(job.flowId)}'
							TableCell class="text-muted-foreground" '{job.executor}'
							TableCell {
								StatusBadge status={job.status}
							}
						}
					}
				}
			}
		}
	}
</template>
