<script lang="ts">
	import InfoIcon from '@lucide/svelte/icons/info';
	import { Tooltip, TooltipContent, TooltipTrigger } from '#lib/components/ui/tooltip/index.js';
	import { type HelpTopic, help } from '#lib/help.js';

	/** The term to explain, an entry of `help`. */
	let { topic }: { topic: HelpTopic } = $props();
	let { label, text } = $derived(help[topic]);
</script>

<template lang="braceml">
	Tooltip {
		TooltipTrigger aria-label={label()} class="inline-flex size-6 items-center justify-center rounded-full text-muted-foreground hover:text-foreground focus-visible:outline-2 focus-visible:outline-ring" {
			InfoIcon class="size-4" aria-hidden=true
		}
		TooltipContent sideOffset={6} class="block max-w-xs text-pretty leading-relaxed" '{text()}'
	}
</template>
