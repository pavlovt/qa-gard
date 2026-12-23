<script lang="ts">
	import { resolve } from '$app/paths';
	import { TooltipProvider } from '#lib/components/ui/tooltip/index.js';
	import './layout.css';
	import type { LayoutProps } from './$types';

	let { children }: LayoutProps = $props();
</script>

<template lang="braceml">
	TooltipProvider delayDuration={150} {
		header class="border-b" {
			div class="mx-auto flex h-14 max-w-5xl items-center gap-6 px-6" {
				a href={resolve('/')} class="font-semibold tracking-tight" 'qa-gard'
				nav class="flex gap-4 text-sm text-muted-foreground" {
					a href={resolve('/')} class="hover:text-foreground" 'Projects'
				}
			}
		}
		main class="mx-auto max-w-5xl px-6 py-8" {
			@render children()
		}
	}
</template>
