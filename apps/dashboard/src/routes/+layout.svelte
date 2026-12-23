<script lang="ts">
	import { resolve } from '$app/paths';
	import { TooltipProvider } from '#lib/components/ui/tooltip/index.js';
	import './layout.css';
	import type { LayoutProps } from './$types';

	let { data, children }: LayoutProps = $props();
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
		if !data.server {
			p role=alert class="border-b bg-muted px-6 py-2 text-center text-sm" 'The qa-gard server does not answer. Start it with: pnpm --filter @qa-gard/server dev'
		} else if data.server.executor == 'demo' {
			p class="border-b bg-muted px-6 py-2 text-center text-sm" 'Demo mode: the server has no Claude API key, so runs open no browser and check nothing. Set ANTHROPIC_API_KEY in apps/server/.env and restart the server.'
		}
		main class="mx-auto max-w-5xl px-6 py-8" {
			@render children()
		}
	}
</template>
