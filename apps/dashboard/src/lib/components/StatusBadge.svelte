<script lang="ts">
	import type { JobStatus } from '@qa-gard/core';
	import { status as say } from '#lib/say.js';
	import { Badge } from '#lib/components/ui/badge/index.js';

	let { status }: { status: JobStatus } = $props();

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
	Badge variant={variants[status]} '{say(status)}'
</template>
