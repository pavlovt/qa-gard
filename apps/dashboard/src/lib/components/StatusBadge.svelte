<script lang="ts">
	import type { JobKind, JobStatus } from '@qa-gard/core';
	import { status as say } from '#lib/say.js';
	import { Badge } from '#lib/components/ui/badge/index.js';

	/** A scan or an exploration that ended well is done: only a run of a flow passes. */
	let { status, kind = 'run' }: { status: JobStatus; kind?: JobKind } = $props();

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
	Badge variant={variants[status]} '{say(status == "passed" && kind != "run" ? "done" : status)}'
</template>
