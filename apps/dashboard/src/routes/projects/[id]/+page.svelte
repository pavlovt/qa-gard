<script lang="ts">
	import { type Device, splitEntry } from '@qa-gard/core/device';
	import { isFinal } from '@qa-gard/core/job';
	import type { Topic } from '@qa-gard/core/model';
	import { goto, invalidateAll } from '$app/navigation';
	import { resolve } from '$app/paths';
	import { api, at, can, http, type ProjectDetails } from '#lib/api.js';
	import Accounts from '#lib/components/Accounts.svelte';
	import Automation from '#lib/components/Automation.svelte';
	import GitProject from '#lib/components/GitProject.svelte';
	import GroupPanel from '#lib/components/GroupPanel.svelte';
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
	import { removeGroup } from '#lib/groups.js';
	import { m } from '#lib/paraglide/messages.js';
	import { ApiError, dateTime, explain, say, money, status } from '#lib/say.js';
	import type { Spend } from '@qa-gard/core';
	import { untrack } from 'svelte';
	import { query } from 'getby.js/svelte';
	import type { PageProps } from './$types';

	let { data: loaded }: PageProps = $props();

	/** Something is going: the page follows it, and a second set would run beside it in the same app. */
	const goes = (details: Pick<ProjectDetails, 'jobs' | 'suite'>) =>
		details.jobs.some((job) => job.status === 'queued' || job.status === 'running') ||
		(details.suite !== null && !details.suite.finished);
	// The load brings the page; what a set of runs changes is then followed by these two.
	const details = query<ProjectDetails>(http, () => at`/projects/${loaded.project.id}`, {
		staleTime: 1000,
		refetchInterval: (now) => (now && goes(now) ? 2000 : false),
	});
	const spend = query<Spend>(http, () => at`/projects/${loaded.project.id}/spend`, {
		staleTime: 1000,
		refetchInterval: (): number | false => (following ? 2000 : false),
	});
	let data = $derived({ ...loaded, ...details.current, spend: spend.current ?? loaded.spend });
	// what the last look at the server met; it goes when a later one is answered
	let lost = $derived(details.error ? explain(details.error) : '');
	$effect(() => {
		const problem: unknown = details.error;
		// deleted elsewhere: the load says so on the error page
		if (problem instanceof ApiError && problem.status === 404) void invalidateAll();
	});

	let error = $derived(lost);
	let acting = false;
	const flowTitle = (id: string | null) => data.files.flows.find((flow) => flow.id === id)?.title ?? id ?? '';

	async function run(flowId: string) {
		// a second click while the first is on its way starts nothing a second time
		if (acting) return;
		acting = true;
		error = '';
		try {
			// on both screens it is a set of two runs, one after the other on the same app
			if (screens === 'both') {
				await api().projects.runSuite(data.project.id, devicesOf.both, [flowId]);
				return await invalidateAll();
			}
			const job = await api().projects.run(data.project.id, flowId, screens);
			await goto(resolve('/jobs/[id]', { id: job.id }));
		} catch (e) {
			error = explain(e);
		} finally {
			acting = false;
		}
	}

	/** The last run of a flow in the suite's history: not a try of a draft, not a break attempt. */
	const lastRun = (flowId: string, device: Device = 'desktop') =>
		data.jobs.find(
			(job) => job.kind === 'run' && job.flowId === flowId && !job.draft && !job.variantId && job.device === device,
		);

	/** The screens the runs started here use: a desktop, a phone, or one after the other. */
	let screens = $state<'desktop' | 'phone' | 'both'>('desktop');
	const devicesOf = { desktop: ['desktop'], phone: ['phone'], both: ['desktop', 'phone'] } satisfies Record<string, Device[]>;

	// The set of runs that started last. It comes from the server, so a page opened later sees it.
	let suite = $derived(data.suite);
	// the latest preparing of a group, when it failed: why the group is not ready
	let failedPrepare = $derived.by(() => {
		const last = data.jobs.find((job) => job.kind === 'prepare');
		return last && (last.status === 'error' || last.status === 'failed') ? last : undefined;
	});
	let busy = $derived(data.jobs.some((job) => job.status === 'queued' || job.status === 'running'));
	let following = $derived(goes(data));
	// what was spent changes where a set starts and where it ends
	let followed: boolean | undefined;
	$effect(() => {
		if (followed !== undefined && followed !== following) untrack(() => void spend.refetch());
		followed = following;
	});
	let suiteJobs = $derived(
		suite ? Object.values(suite.jobs).flatMap((id) => data.jobs.find((job) => job.id === id) ?? []) : [],
	);
	let suiteDone = $derived(
		suite ? suiteJobs.filter((job) => isFinal(job.status)).length + Object.keys(suite.skipped).length : 0,
	);
	let notRun = $derived(
		suite?.finished ? suite.flows.filter((id) => !(id in suite!.jobs) && !(id in suite!.skipped)) : [],
	);
	/** What a set names its runs by: flows, or the break attempts on one flow. */
	const runName = (id: string) => {
		const { flow, device } = splitEntry(id);
		const name = suite?.kind === 'breaks' ? flow : suite?.kind === 'repeat' ? m.run_n({ n: flow }) : flowTitle(flow);
		return name + (device === 'phone' ? ` (${m.on_phone()})` : '');
	};

	/** How many times Repeat runs a flow. */
	const repeats = 3;
	const repeat = (flowId: string) =>
		change(
			async () =>
				void (await api().projects.repeat(data.project.id, flowId, repeats, screens === 'phone' ? 'phone' : 'desktop')),
		);
	/** The colour of a past run in a flow's history. */
	const trendColor = { passed: 'bg-primary', failed: 'bg-destructive', error: 'bg-destructive/50' } as Record<string, string>;

	/** The group's checkout is being brought up to date for this set: no run of it has started yet. */
	let preparing = $derived(data.jobs.some((job) => job.id === suite?.prepare && !isFinal(job.status)));

	const runAll = () => change(async () => void (await api().projects.runSuite(data.project.id, devicesOf[screens])));
	const control = (verb: 'pause' | 'resume' | 'stop') =>
		change(() => api().projects.controlSuite(data.project.id, suite!.id, verb));

	// what this person's role lets them do here; with sign-in off, everything
	let gitManager = $derived(can(data.session, 'git.manage'));
	let settings = $derived(can(data.session, 'settings.manage'));
	// a viewer reads: what starts a job or changes a flow is not shown to someone who may not do it
	let mayRun = $derived(can(data.session, 'runs.start'));
	let mayEdit = $derived(can(data.session, 'flows.edit'));
	// in a step of its own: a reload while a set is going must not undo what is being typed
	let savedLimit = $derived(data.project.limit);
	let limit = $derived<number | null>(savedLimit);
	const saveLimit = (event: SubmitEvent) => {
		event.preventDefault();
		return change(async () => void (await api().projects.setLimit(data.project.id, limit)));
	};

	const topicNames: Record<Topic, () => string> = {
		start: m.topic_start,
		routes: m.topic_routes,
		roles: m.topic_roles,
		login: m.topic_login,
		forms: m.topic_forms,
		data: m.topic_data,
		tests: m.topic_tests,
		other: m.topic_other,
	};
	/** The facts by topic, in the order of the topics. */
	let factGroups = $derived(
		(Object.keys(topicNames) as Topic[])
			.map((topic) => ({ topic, facts: data.files.facts.filter((fact) => fact.topic === topic) }))
			.filter((group) => group.facts.length),
	);
	let open = $derived(data.files.questions.filter((question) => !question.answer));
	let answered = $derived(data.files.questions.filter((question) => question.answer));
	let answers = $state<Record<string, string>>({});
	/** A cost, or that there is none to give: a model without a known price was used. */
	const amount = (cost: number | null) => (cost === null ? m.spend_unknown() : money(cost));
	let demo = $derived(data.server?.executor !== 'claude');

	/** Starts a scan or an exploration and goes to its job. */
	async function start(what: 'scan' | 'explore' | 'propose' | 'changes') {
		// a second click while the first is on its way starts nothing a second time
		if (acting) return;
		acting = true;
		error = '';
		try {
			const projects = api().projects;
			const job =
				what === 'scan' || what === 'explore'
					? await projects[what](data.project.id)
					: await projects.propose(data.project.id, what === 'changes');
			await goto(resolve('/jobs/[id]', { id: job.id }));
		} catch (e) {
			error = explain(e);
		} finally {
			acting = false;
		}
	}

	/** The role a hunt of the whole app looks as; empty for a visitor. */
	let huntAs = $state('');
	const huntTurns = 40;
	/** Starts a hunt of the whole app and goes to its job. */
	async function huntApp() {
		// a second click while the first is on its way starts nothing a second time
		if (acting) return;
		acting = true;
		error = '';
		try {
			const job = await api().projects.huntApp(data.project.id, huntTurns, huntAs || undefined);
			await goto(resolve('/jobs/[id]', { id: job.id }));
		} catch (e) {
			error = explain(e);
		} finally {
			acting = false;
		}
	}

	/** Does something to the project's files and shows them again. */
	async function change(work: () => Promise<void>) {
		// a second click while the first is on its way starts nothing a second time
		if (acting) return;
		acting = true;
		error = '';
		try {
			await work();
			await invalidateAll();
		} catch (e) {
			error = explain(e);
		} finally {
			acting = false;
		}
	}

	const answer = (event: SubmitEvent, questionId: string) => {
		event.preventDefault();
		return change(() => api().projects.answer(data.project.id, questionId, answers[questionId] ?? ''));
	};

	/** The goals, each with the accepted flows that cover it and whether a draft is waiting for it. */
	let goals = $derived(
		data.files.goals.map((goal) => {
			const titles = data.files.flows.filter((flow) => goal.flows.includes(flow.id)).map((flow) => flow.title);
			return {
				...goal,
				titles,
				covered: titles.length > 0,
				drafted: data.files.drafts.some((flow) => goal.flows.includes(flow.id)),
			};
		}),
	);

	function reject(flowId: string) {
		const reason = prompt(m.reject_reason());
		if (reason === null) return;
		return change(() => api().projects.reject(data.project.id, flowId, reason.trim() || undefined));
	}

	// removing what has files of its own, a git project or a group, is for who manages those
	let removable = $derived(
		data.project.url === undefined && !data.group ? can(data.session, 'projects.remove') : gitManager,
	);

	async function remove() {
		error = '';
		try {
			if (data.group) {
				const { id, name, projectId } = data.group;
				if (await removeGroup(id, name)) await goto(resolve('/projects/[id]', { id: projectId }));
				return;
			}
			if (!confirm(m.remove_confirm({ name: data.project.name }))) return;
			await api().projects.remove(data.project.id);
			await goto(resolve('/'));
		} catch (e) {
			error = explain(e);
		}
	}
</script>

<template lang="braceml">
	svelte:head > title '{data.project.name} · qa-gard'

	div class="flex items-start justify-between gap-4" {
		div class="min-w-0" {
			h1 class="text-2xl font-semibold tracking-tight break-words" '{data.project.name}'
			p class="mt-1 text-sm break-all text-muted-foreground" '{data.project.url ?? data.project.path}'
			if data.project.description {
				p class="mt-1 text-sm break-words" '{data.project.description}'
			}
		}
		if removable {
			Button variant=outline onclick={remove} '{data.group ? m.delete_group() : m.remove()}'
		}
	}

	if data.project.url !== undefined {
		if error {
			p role=alert class="mt-4 text-sm text-destructive" '{error}'
		}
		// of this project alone: what was typed for another is not kept, and not saved here
		key data.project.id {
			GitProject projectId={data.project.id} groups={data.groups} envNames={data.envNames} owner={gitManager}
		}
		if data.spend.days.length {
			p class="mt-10 text-sm" '{m.spend_total_groups({ total: amount(data.spend.total), today: amount(data.spend.today) })}'
			details class="mt-1 text-sm" {
				summary class="cursor-pointer text-muted-foreground" '{m.spend_by_day()}'
				ul class="mt-2 space-y-1 text-muted-foreground" {
					each data.spend.days as day (day.day) {
						li '{day.day}: {amount(day.cost)}'
					}
				}
			}
		}
	} else {
		if data.group {
			key data.project.id {
				GroupPanel group={data.group} config={data.config} owner={gitManager} busy={following}
			}
		}

		if data.group?.state === 'not_ready' && failedPrepare {
			p role=alert class="mt-6 rounded-md border border-dashed border-destructive/50 p-4 text-sm" {
				'{m.flow_group_prepare_failed()} '
				a class="underline" href={resolve('/jobs/[id]', { id: failedPrepare.id })} '{m.flow_group_prepare_log()}'
			}
		}

		if data.group && !data.files.config && !data.files.configError {
			if !failedPrepare || data.group.state !== 'not_ready' {
				p class="mt-6 rounded-md border border-dashed p-4 text-sm text-muted-foreground" '{data.group.commit === null ? m.flow_group_not_prepared() : m.flow_group_no_config()}'
			}
		} else if !data.files.initialized {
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

		if error {
			p role=alert class="mt-4 text-sm text-destructive" '{error}'
		}

		div class="mt-10 flex flex-wrap items-center justify-between gap-3" {
			div class="flex items-center gap-1.5" {
				h2 class="text-lg font-semibold" '{m.app_model()}'
				InfoTip topic=model
			}
			div class="flex gap-2" {
				if mayRun {
					Button size=sm variant=outline disabled={demo} onclick={() => start('scan')} '{data.files.facts.length ? m.scan_again() : m.scan()}'
				}
				if mayRun {
					Button size=sm variant=outline disabled={demo || !data.files.config} onclick={() => start('explore')} '{m.explore()}'
				}
				if data.files.config?.login?.roles.length {
					label for=hunt-as class="sr-only" '{m.hunt_app_as()}'
					select id=hunt-as bind:value={huntAs} title={m.hunt_app_as()} class="rounded-md border bg-background px-2 py-1.5 text-sm" {
						option value="" '{m.hunt_app_visitor()}'
						each data.files.config.login.roles as role (role) {
							option value={role} '{role}'
						}
					}
				}
				if mayRun {
					Button size=sm variant=outline disabled={demo || !data.files.config} title={m.hunt_app_hint({ turns: huntTurns })} onclick={huntApp} '{m.hunt_app()}'
				}
			}
		}
		if demo {
			p class="mt-2 text-sm text-muted-foreground" '{m.needs_key()}'
		}
		if data.files.modelError {
			p role=alert class="mt-2 text-sm text-destructive" '{data.files.modelError}'
		}
		if factGroups.length == 0 {
			p class="mt-2 text-muted-foreground" '{m.no_model()}'
		} else {
			details class="mt-3 rounded-md border" {
				summary class="cursor-pointer px-4 py-3 text-sm" '{m.facts_count({ count: data.files.facts.length })}'
				div class="divide-y border-t" {
					each factGroups as group (group.topic) {
						section class="px-4 py-3" {
							h3 class="text-sm font-semibold" '{topicNames[group.topic]()}'
							ul class="mt-1 space-y-1 text-sm" {
								each group.facts as fact (fact.id) {
									li {
										'{fact.fact} '
										span class="font-mono text-xs text-muted-foreground" '{fact.source}'
									}
								}
							}
						}
					}
				}
			}
		}

		if data.files.questions.length {
			div class="mt-10 flex items-center gap-1.5" {
				h2 class="text-lg font-semibold" '{m.questions()}'
				InfoTip topic=questions
			}
			if open.length == 0 {
				p class="mt-2 text-muted-foreground" '{m.all_answered()}'
			}
			ul class="mt-3 divide-y rounded-md border" {
				each open as question (question.id) {
					li class="px-4 py-3" {
						form onsubmit={(event) => answer(event, question.id)} class="grid gap-2" {
							label for="answer-{question.id}" class="font-medium" '{question.question}'
							p class="text-sm text-muted-foreground" '{question.why}'
							textarea id="answer-{question.id}" bind:value={answers[question.id]} required rows=2 class="rounded-md border bg-background px-3 py-2 text-sm"
							div {
								if mayEdit {
									Button type=submit size=sm '{m.save_answer()}'
								}
							}
						}
					}
				}
				each answered as question (question.id) {
					li class="px-4 py-3" {
						p class="font-medium" '{question.question}'
						p class="mt-1 text-sm" '{question.answer}'
					}
				}
			}
		}

		div class="mt-10 flex flex-wrap items-center justify-between gap-3" {
			div class="flex items-center gap-1.5" {
				h2 class="text-lg font-semibold" '{m.goals()}'
				InfoTip topic=goals
			}
			div class="flex gap-2" {
				if mayRun {
					Button size=sm variant=outline disabled={demo || data.files.facts.length == 0} onclick={() => start('propose')} '{m.propose_flows()}'
				}
				if data.files.commit {
					if mayRun {
						Button size=sm variant=outline disabled={demo} onclick={() => start('changes')} '{m.propose_from_changes()}'
					}
				}
			}
		}
		if data.files.goals.length == 0 {
			p class="mt-2 text-muted-foreground" '{data.files.facts.length ? m.no_goals() : m.no_goals_no_model()}'
		} else {
			ul class="mt-3 divide-y rounded-md border" {
				each goals as goal (goal.id) {
					li class="flex flex-wrap items-center justify-between gap-4 px-4 py-3" {
						div {
							p {
								span class={['me-2', !goal.covered && 'text-destructive']} aria-hidden=true '{goal.covered ? "✓" : "○"}'
								'{goal.goal}'
							}
							p class="ps-6 text-sm text-muted-foreground" '{goal.covered ? m.covered_by({ flows: goal.titles.join(", ") }) : goal.drafted ? m.goal_drafted() : m.goal_uncovered()}'
						}
						if !goal.covered && !goal.drafted {
							if mayEdit {
								Button size=sm variant=outline href={`${resolve('/projects/[id]/new-flow', { id: data.project.id })}?goal=${goal.id}`} '{m.write_flow()}'
							}
						}
					}
				}
			}
		}

		if data.files.drafts.length {
			div class="mt-10 flex items-center gap-1.5" {
				h2 class="text-lg font-semibold" '{m.drafts()}'
				InfoTip topic=drafts
			}
			ul class="mt-3 divide-y rounded-md border" {
				each data.files.drafts as flow (flow.id) {
					li class="flex flex-wrap items-center justify-between gap-4 px-4 py-3" {
						div class="min-w-48 flex-1" {
							p class="font-medium" {
								a href={resolve('/projects/[id]/flows/[flowId]', { id: data.project.id, flowId: flow.id })} class="underline-offset-4 hover:underline" '{flow.title}'
							}
							p class="text-sm text-muted-foreground" '{flow.goal} · {m.steps_count({ count: flow.steps.length })}, {m.checks_count({ count: flow.checks.length })}'
							if flow.checks.some((check) => check.guess) {
								p class="text-sm text-destructive" '{m.guess_count({ count: flow.checks.filter((check) => check.guess).length })}'
							}
						}
						div class="flex flex-wrap gap-2" {
							Button size=sm variant=outline href={resolve('/projects/[id]/flows/[flowId]', { id: data.project.id, flowId: flow.id })} '{m.open()}'
							if mayEdit {
								Button size=sm disabled={flow.checks.some((check) => check.guess)} onclick={() => change(async () => { await api().projects.accept(data.project.id, flow.id); })} '{m.accept()}'
							}
							if mayEdit {
								Button size=sm variant=outline onclick={() => reject(flow.id)} '{m.reject()}'
							}
						}
					}
				}
			}
		}

		div class="mt-10 flex flex-wrap items-center justify-between gap-3" {
			div class="flex items-center gap-1.5" {
				h2 class="text-lg font-semibold" '{m.flows()}'
				InfoTip topic=flows
			}
			div class="flex flex-wrap items-center gap-2" {
				label for=screens class="text-sm text-muted-foreground" '{m.screen_label()}'
				select id=screens bind:value={screens} title={m.screen_hint()} class="rounded-md border bg-background px-2 py-1.5 text-sm" {
					option value=desktop '{m.screen_desktop()}'
					option value=phone '{m.screen_phone()}'
					option value=both '{m.screen_both()}'
				}
				if mayRun {
					Button size=sm variant=outline disabled={following || (!data.group && (!data.files.config || data.files.flows.length == 0))} onclick={runAll} '{data.group ? m.start() : m.run_all()}'
				}
				if mayEdit {
					Button size=sm href={resolve('/projects/[id]/new-flow', { id: data.project.id })} '{m.new_flow()}'
				}
			}
		}
		if settings {
			form class="mt-3 flex flex-wrap items-center gap-2 text-sm" onsubmit={saveLimit} {
				label for=set-limit '{m.set_limit()}'
				input id=set-limit type=number min=0.01 step=0.01 bind:value={limit} aria-describedby=set-limit-hint class="w-28 rounded-md border bg-background px-3 py-1.5"
				Button type=submit size=sm variant=outline '{m.save()}'
				p id=set-limit-hint class="w-full text-muted-foreground" '{m.set_limit_hint()}'
			}
			key data.project.id {
				Automation projectId={data.project.id} automation={data.project.automation} limit={savedLimit}
			}
		}
		if suite {
			div role=status class="mt-3 rounded-md border border-dashed p-3 text-sm" {
				if suite.kind == "breaks" {
					p class="font-medium" '{m.suite_breaks({ flow: flowTitle(suite.flow ?? null) })}'
				} else if suite.kind == "repeat" {
					p class="font-medium" '{m.suite_repeat({ flow: flowTitle(suite.flow ?? null) })}'
				}
				if suite.finished {
					p '{suite.flows.length ? m.suite_done({ passed: suiteJobs.filter((job) => job.status == "passed").length, total: suite.flows.length }) : m.suite_nothing_run()}'
					if suite.reason {
						p class="mt-1 text-destructive" '{say(suite.reason)}'
					} else if suite.ended == "stopped" {
						p class="mt-1" '{m.suite_stopped()}'
					} else if suite.ended == "interrupted" {
						p class="mt-1" '{m.suite_interrupted()}'
					}
					if notRun.length {
						p class="mt-1 text-muted-foreground" '{m.suite_not_run({ flows: notRun.map(runName).join(", ") })}'
					}
				} else if preparing && !suite.paused {
					p '{m.suite_preparing()}'
				} else if suite.paused {
					p '{m.suite_paused({ done: suiteDone, total: suite.flows.length })}'
					p class="mt-1 text-muted-foreground" '{m.pause_hint()}'
				} else {
					p '{m.suite_running({ done: suiteDone, total: suite.flows.length })}'
				}
				if suite.prepare && data.jobs.some((job) => job.id == suite.prepare) {
					p class="mt-1" > a href={resolve('/jobs/[id]', { id: suite.prepare })} class="underline underline-offset-4" '{m.prepare_log()}'
				}
				p class="mt-1 text-muted-foreground" '{suite.limit === null ? m.suite_spent({ spent: amount(suite.spent) }) : m.suite_spent_of({ spent: amount(suite.spent), limit: money(suite.limit) })}'
				each Object.entries(suite.skipped) as [flow, reason] (flow) {
					p class="mt-1 text-destructive" '{m.suite_skipped({ flow: runName(flow), reason })}'
				}
				if !suite.finished {
					div class="mt-2 flex gap-2" {
						if suite.paused {
							if mayRun {
								Button size=sm variant=outline onclick={() => control("resume")} '{m.resume()}'
							}
						} else {
							if mayRun {
								Button size=sm variant=outline onclick={() => control("pause")} '{m.pause()}'
							}
						}
						if mayRun {
							Button size=sm variant=outline onclick={() => control("stop")} '{m.stop()}'
						}
					}
				}
			}
		}
		if data.files.flows.length == 0 {
			p class="mt-2 text-muted-foreground" '{m.no_flows()}'
		} else {
			ul class="mt-3 divide-y rounded-md border" {
				each data.files.flows as flow (flow.id) {
					li class="px-4 py-3" {
						div class="flex flex-wrap items-center justify-between gap-4" {
							div class="min-w-48 flex-1" {
								p class="flex flex-wrap items-center gap-2 font-medium" {
									'{flow.title}'
									if data.history[flow.id]?.unstable {
										span title={m.unstable_hint()} class="rounded-md border border-destructive px-1.5 py-0.5 text-xs font-normal text-destructive" '{m.unstable()}'
									}
								}
								p class="text-sm text-muted-foreground" '{flow.goal} · {m.steps_count({ count: flow.steps.length })}, {m.checks_count({ count: flow.checks.length })}'
								if data.history[flow.id]?.runs.length {
									ul aria-label={m.history_of({ flow: flow.title })} class="mt-1.5 flex items-center gap-1" {
										each [...data.history[flow.id].runs].reverse() as past (past.job) {
											li {
												a href={resolve('/jobs/[id]', { id: past.job })} title={m.past_run({ status: status(past.status), date: dateTime(past.at) }) + (past.device == "phone" ? " · " + m.on_phone() : "") + (past.current ? "" : " · " + m.past_run_older())} aria-label={m.past_run({ status: status(past.status), date: dateTime(past.at) })} class={["block size-2.5 rounded-sm", trendColor[past.status] ?? "bg-muted-foreground/40", past.current ? "" : "opacity-40", past.device == "phone" ? "rounded-full" : ""]}
											}
										}
									}
								}
							}
							div class="flex flex-wrap items-center gap-2" {
								if lastRun(flow.id) {
									a href={resolve('/jobs/[id]', { id: lastRun(flow.id)!.id })} aria-label={m.last_run_of_flow({ flow: flow.title })} title={m.last_run_of_flow({ flow: flow.title })} {
										StatusBadge status={lastRun(flow.id)!.status}
									}
								}
								if lastRun(flow.id, "phone") {
									a href={resolve('/jobs/[id]', { id: lastRun(flow.id, "phone")!.id })} aria-label={m.last_run_on_phone({ flow: flow.title })} title={m.last_run_on_phone({ flow: flow.title })} class="flex items-center gap-1 text-xs text-muted-foreground" {
										'{m.screen_phone()}'
										StatusBadge status={lastRun(flow.id, "phone")!.status}
									}
								}
								Button size=sm variant=outline href={resolve('/projects/[id]/flows/[flowId]', { id: data.project.id, flowId: flow.id })} '{m.edit()}'
								Button size=sm variant=outline href={resolve('/projects/[id]/flows/[flowId]/breaks', { id: data.project.id, flowId: flow.id })} '{m.break_testing()}'
								if mayRun {
									Button size=sm variant=outline disabled={following || !data.files.config} title={m.repeat_hint({ times: repeats })} onclick={() => repeat(flow.id)} '{m.repeat({ times: repeats })}'
								}
								if mayRun {
									Button size=sm disabled={!data.files.config} onclick={() => run(flow.id)} '{m.run()}'
								}
							}
						}
						each data.files.review.filter((item) => item.flow == flow.id) as item, index (index) {
							div class="mt-2 flex flex-wrap items-center justify-between gap-3 rounded-md border border-dashed p-3 text-sm" {
								p '{m.review_note()} {item.why}'
								if mayEdit {
									Button size=sm variant=outline onclick={() => change(() => api().projects.reviewed(data.project.id, flow.id))} '{m.looked_at()}'
								}
							}
						}
					}
				}
			}
		}
		each data.files.flowErrors as bad (bad.file) {
			p role=alert class="mt-2 text-sm text-destructive" '{bad.file}: {bad.error}'
		}

		if data.files.config?.login?.roles.length {
			key data.project.id {
				Accounts projectId={data.project.id} inbox={Boolean(data.files.config.login.inbox)} editable={can(data.session, 'accounts.manage')}
			}
		}

		if data.spend.days.length {
			p class="mt-10 text-sm" '{m.spend_total({ total: amount(data.spend.total), today: amount(data.spend.today) })}'
			details class="mt-1 text-sm" {
				summary class="cursor-pointer text-muted-foreground" '{m.spend_by_day()}'
				ul class="mt-2 space-y-1 text-muted-foreground" {
					each data.spend.days as day (day.day) {
						li '{day.day}: {amount(day.cost)}'
					}
				}
			}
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
								TableCell '{job.kind == "prepare" ? m.kind_prepare() : job.kind == "scan" ? m.kind_scan() : job.kind == "explore" ? m.kind_explore() : job.kind == "propose" ? m.kind_propose() : job.kind == "breaks" ? m.kind_breaks({ flow: job.flow?.title ?? "" }) : job.kind == "hunt" ? (job.flow ? m.kind_hunt({ flow: job.flow.title }) : m.kind_hunt_app()) : (job.flow?.title ?? flowTitle(job.flowId))}{job.draft ? " · " + m.try_of_draft() : job.variantId ? " · " + m.break_attempt() : ""}{job.device == "phone" ? " · " + m.on_phone() : ""}'
								TableCell class="text-muted-foreground" '{job.executor}'
								TableCell {
									StatusBadge status={job.status} kind={job.kind}
								}
							}
						}
					}
				}
			}
		}
	}
</template>
