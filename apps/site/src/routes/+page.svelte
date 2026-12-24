<script lang="ts">
	import { resolve } from '$app/paths';
	import Shot from '#lib/components/Shot.svelte';
	import { Button } from '#lib/components/ui/button/index.js';
	import { best } from '#lib/measured.js';
	import { m } from '#lib/paraglide/messages.js';
	import { getLocale, localizeHref } from '#lib/paraglide/runtime.js';

	const why = [
		{ title: m.why_checks_title, text: m.why_checks_text, built: true },
		{ title: m.why_model_title, text: m.why_model_text, built: false },
		{ title: m.why_break_title, text: m.why_break_text, built: false },
	];

	const money = (dollars: number) =>
		new Intl.NumberFormat(getLocale(), { style: 'currency', currency: 'USD', minimumFractionDigits: 2 }).format(dollars);
	const whole = (value: number) => new Intl.NumberFormat(getLocale(), { maximumFractionDigits: 0 }).format(value);

	const numbers = best && [
		{
			value: m.measured_of({
				part: best.summary.counts['false-pass'],
				whole: best.summary.counts['false-pass'] + best.summary.counts.caught,
			}),
			label: m.measured_false_pass(),
		},
		{
			value: m.measured_of({
				part: best.summary.counts['false-fail'],
				whole: best.summary.counts['false-fail'] + best.summary.counts['clean-pass'],
			}),
			label: m.measured_false_fail(),
		},
		{ value: best.summary.costPerRun === null ? '?' : money(best.summary.costPerRun), label: m.measured_cost() },
		{ value: whole(best.summary.secondsPerRun), label: m.measured_seconds() },
	];
</script>

<template lang="braceml">
	svelte:head > title 'qa-gard · {m.home_title()}'

	section class="mx-auto w-full max-w-6xl px-4 pt-16 pb-12" {
		h1 class="max-w-3xl text-4xl font-semibold tracking-tight text-balance sm:text-5xl" '{m.home_title()}'
		p class="mt-5 max-w-2xl text-lg text-muted-foreground text-pretty" '{m.home_lead()}'
		div class="mt-8 flex flex-wrap gap-3" {
			Button href={localizeHref(resolve('/docs/[[slug]]', { slug: 'getting-started' }))} size=lg '{m.home_start()}'
			Button href={localizeHref(resolve('/tour'))} variant=outline size=lg '{m.home_tour()}'
		}
		div class="mt-12" {
			Shot name=job-passed alt={m.home_shot_alt()} eager
		}
	}

	section class="border-t" {
		div class="mx-auto w-full max-w-6xl px-4 py-14" {
			h2 class="text-2xl font-semibold tracking-tight" '{m.home_why()}'
			ul class="mt-8 grid gap-6 md:grid-cols-3" {
				each why as item (item.title) {
					li class="rounded-lg border p-5" {
						p class="text-xs font-medium tracking-wide text-muted-foreground uppercase" '{item.built ? m.built() : m.planned()}'
						h3 class="mt-2 font-semibold" '{item.title()}'
						p class="mt-2 text-sm text-muted-foreground text-pretty" '{item.text()}'
					}
				}
			}
		}
	}

	if best && numbers {
		section class="border-t" {
			div class="mx-auto w-full max-w-6xl px-4 py-14" {
				h2 class="text-2xl font-semibold tracking-tight" '{m.measured_title()}'
				p class="mt-3 max-w-2xl text-muted-foreground text-pretty" '{m.measured_intro({ bugs: best.bugs, model: best.steps === best.checks ? best.steps : `${best.steps} + ${best.checks}` })}'
				dl class="mt-8 grid gap-6 sm:grid-cols-2 lg:grid-cols-4" {
					each numbers as number (number.label) {
						div class="flex flex-col-reverse rounded-lg border p-5" {
							dt class="mt-1 text-sm text-muted-foreground" '{number.label}'
							dd class="text-3xl font-semibold tracking-tight tabular-nums" '{number.value}'
						}
					}
				}
				p class="mt-6 text-sm" {
					a href={localizeHref(resolve('/docs/[[slug]]', { slug: 'measuring' }))} class="underline underline-offset-4" '{m.measured_more()}'
				}
			}
		}
	}
</template>
