<script lang="ts">
	/** A screenshot a job kept: small here, and the full picture in a new tab. */
	let { jobId, file, alt }: { jobId: string; file: string; alt: string } = $props();
	let src = $derived(`/api/jobs/${jobId}/artifacts/${file}`);
</script>

<template lang="braceml">
	a href={src} target=_blank rel=noopener class="mt-2 block w-72 max-w-full" {
		img src={src} alt={alt} loading=lazy class="rounded-md border"
		span class="sr-only" ' (opens the full screenshot in a new tab)'
	}
</template>
