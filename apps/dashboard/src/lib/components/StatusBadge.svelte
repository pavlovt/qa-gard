<script lang="ts">
	import type { JobKind, JobStatus } from '@qa-gard/core';
	import { status as say } from '#lib/say.js';
	import { Badge } from '#lib/components/ui/badge/index.js';

	/** A scan or an exploration that ended well is done: only a run of a flow passes. */
	/** `outcome` is what a break attempt came to: it is shown in place of passed or failed. */
	let {
		status,
		kind = 'run',
		outcome = null,
	}: { status: JobStatus; kind?: JobKind; outcome?: 'held' | 'broke' | 'stuck' | null } = $props();
	let word = $derived(status === 'passed' && kind !== 'run' ? 'done' : (outcome ?? status));

	const variants = {
		queued: 'outline',
		running: 'secondary',
		paused: 'outline',
		passed: 'default',
		failed: 'destructive',
		stopped: 'outline',
		error: 'destructive',
	} as const;
</script>

<template lang="braceml">
	// an attempt that could not be made says nothing against the app: it is not shown as a failure
	Badge variant={outcome == "stuck" ? "outline" : variants[status]} '{say(word)}'
</template>
