import { Controller, Delete, ForbiddenException, Get, HttpCode, type Input, inject, Patch, Post, Put } from 'hinojs';
import type { Context } from 'hono';
import { Device, Notify, Schedule } from '@qa-gard/core';
import { z } from 'zod';
import { AccountService } from './accounts.service.js';
import { CurrentUser } from './auth.js';
import { Database } from './db.js';
import { GroupService } from './groups.service.js';
import { AutomationService } from './automation.service.js';
import { JobService } from './jobs.service.js';
import { Can, type Permission } from './permissions.js';
import { badRequest } from './problems.js';
import { ProjectService } from './projects.service.js';

const byId = { params: z.object({ id: z.uuid() }) };
const add = { body: z.object({ path: z.string().min(1) }) };
const description = z.string().trim().max(500);
const addGit = { body: z.object({ url: z.string().trim().min(1).max(2000), description: description.optional() }) };
// null takes the limit away; left out, nothing changes
const change = {
	...byId,
	body: z.object({
		limit: z.number().positive().max(1_000_000).nullable().optional(),
		description: description.optional(),
		// when the suite starts by itself, and where the end of a set is told
		schedule: Schedule.nullable().optional(),
		// without an address the one that is kept stays, and only `always` changes
		notify: z
			.union([Notify, z.object({ always: z.boolean() }).strict()])
			.nullable()
			.optional(),
	}),
};
const appEnv = { ...byId, body: z.object({ text: z.string().max(65_536) }) };
const answer = {
	params: z.object({ id: z.uuid(), questionId: z.string().min(1) }),
	body: z.object({ answer: z.string().trim().min(1).max(4000) }),
};
const flowId = z.string().regex(/^[a-z0-9][a-z0-9-]*$/);
const draft = { params: z.object({ id: z.uuid(), flowId }) };
const reject = { ...draft, body: z.object({ reason: z.string().trim().max(1000).optional() }) };
// the flow itself is checked by the schema the flow files are read with
const saveDraft = { ...byId, body: z.object({ flow: z.unknown(), goal: z.string().optional() }) };
const saveFlow = { ...byId, body: z.object({ flow: z.unknown(), draft: flowId.optional() }) };
const draftGoal = { ...byId, body: z.object({ goal: z.string().trim().min(3).max(2000) }) };
const propose = { ...byId, body: z.object({ changes: z.boolean().default(false) }) };
const run = { params: z.object({ id: z.uuid(), flowId }) };
// the screen a run uses: in the address, so that a request without a body still says it
const onDevice = { query: z.object({ device: Device.default('desktop') }) };
const runOn = { ...run, ...onDevice };
const hunt = { ...run, body: z.object({ turns: z.number().int().min(5).max(120).default(40) }) };
const huntApp = {
	...byId,
	body: z.object({
		turns: z.number().int().min(5).max(120).default(40),
		// the role to look as; a visitor when left out
		role: z.string().min(1).max(100).optional(),
	}),
};
const role = z.string().regex(/^[a-z0-9]+(-[a-z0-9]+)*$/);
const account = { params: z.object({ id: z.uuid(), role }) };
const saveAccount = {
	...account,
	body: z.object({
		username: z.string().trim().min(1).max(200),
		/** Left out or empty: the stored one stays. `null`: it is removed, for an account that logs in by mail alone. */
		password: z.string().max(1000).nullable().optional(),
		totp: z.string().max(200).optional(),
		email: z.string().max(320).optional(),
	}),
};
const suite = {
	...byId,
	body: z.object({ flows: z.array(flowId).max(500).optional(), devices: z.array(Device).min(1).max(4).optional() }),
};
const suiteId = { params: z.object({ id: z.uuid(), suiteId: z.uuid() }) };
const variant = { params: z.object({ id: z.uuid(), flowId, variantId: flowId }) };
const repeat = {
	...run,
	body: z.object({ times: z.number().int().min(2).max(10).default(3), device: Device.default('desktop') }),
};
const variantOn = { ...variant, ...onDevice };
const tryOn = { ...draft, ...onDevice };

@Controller('projects')
export class ProjectController {
	private db = inject(Database);
	private projects = inject(ProjectService);
	private jobs = inject(JobService);
	private automation = inject(AutomationService);
	private accounts = inject(AccountService);
	private groups = inject(GroupService);

	@Get('')
	list() {
		return this.projects.list();
	}

	@Can('projects.add')
	@Post('', add)
	add({ body }: Input<typeof add>) {
		return this.projects.add(body.path);
	}

	/** A git project: a repository qa-gard clones itself. Its flows and runs are those of its groups. */
	@Can('git.manage')
	@Post('git', addGit)
	addGit({ body }: Input<typeof addGit>) {
		return this.groups.addProject(body.url, body.description);
	}

	/**
	 * The project, what its `.qa-gard` folder holds, its latest jobs and its latest set of
	 * runs. For a flow group, also what the list of groups says about it.
	 */
	@Get(':id', byId)
	get({ params }: Input<typeof byId>) {
		const project = this.withLimit(params.id);
		const suite = this.jobs.latestSuite(project.id);
		const jobs = this.jobs.list(project.id);
		// whoever shows the set needs all of its runs, however many jobs came after them
		const listed = new Set(jobs.map((job) => job.id));
		const needed = [...Object.values(suite?.jobs ?? {}), ...(suite?.prepare ? [suite.prepare] : [])];
		// one that is no longer kept is left out: the set says how it ended without it
		for (const id of needed) if (!listed.has(id) && this.jobs.has(id)) jobs.push(this.jobs.get(id));
		const group = project.parentId === undefined ? {} : { group: this.jobs.group(project.id) };
		// read once: the history asks which flows there are now
		const files = this.projects.files(project);
		const history = this.jobs.history(project.id, files);
		return { project, files, jobs, suite, history, ...group };
	}

	/** Changes what qa-gard keeps about a project: its description, and its spending limit for a set of runs. */
	@Can('settings.manage')
	@Patch(':id', change)
	change({ params, body }: Input<typeof change>) {
		// a schedule spends with nobody watching: its limit cannot be taken away from under it
		if (body.limit === null && body.schedule !== null && this.automation.of(params.id).schedule) {
			throw badRequest('schedule_needs_limit', 'The schedule of this project needs the spending limit');
		}
		// all of it or none: a schedule that is refused must not leave the new limit behind
		this.db.transaction(() => {
			if (body.limit !== undefined) this.projects.setLimit(params.id, body.limit);
			if (body.description !== undefined) this.projects.setDescription(params.id, body.description);
			if (body.schedule !== undefined) this.automation.setSchedule(params.id, body.schedule);
			if (body.notify !== undefined) this.automation.setNotify(params.id, body.notify);
		});
		return this.withLimit(params.id);
	}

	private withLimit(id: string) {
		return { ...this.projects.get(id), limit: this.projects.limit(id), automation: this.automation.of(id) };
	}

	/** The branches of a git project's repository, for the one who makes its groups. */
	@Can('git.manage')
	@Get(':id/branches', byId)
	async branches({ params }: Input<typeof byId>) {
		return { branches: await this.groups.branches(params.id) };
	}

	/** The names of the variables of a git project's app. Their values are never given out. */
	@Get(':id/env', byId)
	env({ params }: Input<typeof byId>) {
		return { names: this.groups.envNames(params.id) };
	}

	@Can('git.manage')
	@Put(':id/env', appEnv)
	saveEnv({ params, body }: Input<typeof appEnv>) {
		this.groups.setEnv(params.id, body.text);
		return { names: this.groups.envNames(params.id) };
	}

	/**
	 * Forgets a path project, which loses nothing on disk. A git project or a flow group has
	 * files that are lost with it: removing one is for who manages git projects.
	 */
	@Delete(':id', byId)
	@HttpCode(204)
	async remove({ params }: Input<typeof byId>, c: Context) {
		const project = this.projects.get(params.id);
		const own = project.url !== undefined || project.parentId !== undefined;
		const needed: Permission = own ? 'git.manage' : 'projects.remove';
		if (!CurrentUser.get(c).permissions.includes(needed)) throw new ForbiddenException();
		await this.jobs.remove(params.id);
	}

	/** Reads the repository into an app model and a list of questions. A job. */
	@Can('runs.start')
	@Post(':id/scan', byId)
	scan({ params }: Input<typeof byId>) {
		return this.jobs.startScan(params.id);
	}

	/** Walks the running app, corrects the app model and proposes flows. A job. */
	@Can('runs.start')
	@Post(':id/explore', byId)
	explore({ params }: Input<typeof byId>) {
		return this.jobs.startExplore(params.id);
	}

	@Can('flows.edit')
	@Post(':id/questions/:questionId/answer', answer)
	@HttpCode(204)
	answer({ params, body }: Input<typeof answer>) {
		this.projects.answer(this.projects.editable(params.id), params.questionId, body.answer);
	}

	/** Drafts a flow from a goal, with the model. Nothing is saved: the answer goes to the editor. */
	@Can('runs.start')
	@Post(':id/draft', draftGoal)
	draftFlow({ params, body, signal }: Input<typeof draftGoal>) {
		return this.jobs.draft(params.id, body.goal, signal);
	}

	/** Proposes flows from the code, or from what changed in it since the last scan. A job. */
	@Can('runs.start')
	@Post(':id/propose', propose)
	propose({ params, body }: Input<typeof propose>) {
		return this.jobs.startPropose(params.id, body.changes);
	}

	/** Saves a draft: a flow that is not part of the suite yet. */
	@Can('flows.edit')
	@Post(':id/drafts', saveDraft)
	saveDraft({ params, body }: Input<typeof saveDraft>) {
		return this.projects.writeDraft(this.projects.editable(params.id), body.flow, body.goal);
	}

	/** Tries a draft against the app. A job in which a step that fails can be reworded. */
	@Can('runs.start')
	@Post(':id/drafts/:flowId/try', tryOn)
	try({ params, query }: Input<typeof tryOn>) {
		return this.jobs.startTry(params.id, params.flowId, query.device);
	}

	@Can('flows.edit')
	@Post(':id/drafts/:flowId/accept', draft)
	accept({ params }: Input<typeof draft>) {
		return this.projects.accept(this.projects.editable(params.id), params.flowId);
	}

	@Can('flows.edit')
	@Post(':id/drafts/:flowId/reject', reject)
	@HttpCode(204)
	reject({ params, body }: Input<typeof reject>) {
		this.projects.reject(this.projects.editable(params.id), params.flowId, body.reason || undefined);
	}

	/** Saves a flow of the suite: a changed one, or, with `draft`, a draft that is accepted as edited. */
	@Can('flows.edit')
	@Post(':id/flows', saveFlow)
	saveFlow({ params, body }: Input<typeof saveFlow>) {
		return this.projects.saveFlow(this.projects.editable(params.id), body.flow, body.draft);
	}

	@Can('flows.edit')
	@Delete(':id/flows/:flowId', run)
	@HttpCode(204)
	deleteFlow({ params }: Input<typeof run>) {
		this.projects.deleteFlow(this.projects.editable(params.id), params.flowId);
	}

	/** The flow has been looked at after a change in the code. */
	@Can('flows.edit')
	@Post(':id/flows/:flowId/reviewed', run)
	@HttpCode(204)
	reviewed({ params }: Input<typeof run>) {
		this.projects.reviewed(this.projects.editable(params.id), params.flowId);
	}

	/** The test accounts of the roles the config logs in for. Never a password or a TOTP secret. */
	@Get(':id/accounts', byId)
	listAccounts({ params }: Input<typeof byId>) {
		const project = this.projects.get(params.id);
		return this.accounts.list(project, this.projects.files(project).config);
	}

	@Can('accounts.manage')
	@Put(':id/accounts/:role', saveAccount)
	saveAccount({ params, body }: Input<typeof saveAccount>) {
		const project = this.projects.get(params.id);
		const config = this.projects.files(project).config;
		this.accounts.save(project, config, params.role, {
			username: body.username,
			...(body.password === null ? { password: null } : body.password ? { password: body.password } : {}),
			...(body.totp === undefined ? {} : { totp: body.totp }),
			...(body.email === undefined ? {} : { email: body.email }),
		});
		return this.accounts.list(project, config);
	}

	@Can('accounts.manage')
	@Delete(':id/accounts/:role', account)
	@HttpCode(204)
	removeAccount({ params }: Input<typeof account>) {
		this.accounts.remove(this.projects.get(params.id), params.role);
	}

	/** The break attempts on a flow: its variants, the table of strategy by step, and the last run of each. */
	@Get(':id/flows/:flowId/breaks', run)
	coverage({ params }: Input<typeof run>) {
		return this.jobs.coverage(params.id, params.flowId);
	}

	/** Writes break attempts for the cells of the table that have none. A job. */
	@Can('runs.start')
	@Post(':id/flows/:flowId/breaks', run)
	writeBreaks({ params }: Input<typeof run>) {
		return this.jobs.startBreaks(params.id, params.flowId);
	}

	/** Looks for bugs around the flow with no script, within a budget of turns. A job. */
	@Can('runs.start')
	@Post(':id/flows/:flowId/breaks/hunt', hunt)
	hunt({ params, body }: Input<typeof hunt>) {
		return this.jobs.startHunt(params.id, params.flowId, body.turns);
	}

	/** Runs every break attempt on the flow, one after the other. */
	@Can('runs.start')
	@Post(':id/flows/:flowId/breaks/runs', runOn)
	runBreaks({ params, query }: Input<typeof runOn>) {
		return this.jobs.startVariants(params.id, params.flowId, query.device);
	}

	@Can('runs.start')
	@Post(':id/flows/:flowId/breaks/:variantId/runs', variantOn)
	runVariant({ params, query }: Input<typeof variantOn>) {
		return this.jobs.startVariant(params.id, params.flowId, params.variantId, undefined, query.device);
	}

	@Can('flows.edit')
	@Delete(':id/flows/:flowId/breaks/:variantId', variant)
	@HttpCode(204)
	deleteVariant({ params }: Input<typeof variant>) {
		this.projects.deleteVariant(this.projects.editable(params.id), params.flowId, params.variantId);
	}

	/** What the project's calls to a model cost, in all and by day. */
	@Get(':id/spend', byId)
	spend({ params }: Input<typeof byId>) {
		return this.jobs.spend(params.id);
	}

	/** Runs the suite: every flow, or the ones named, one after the other. */
	@Can('runs.start')
	@Post(':id/suites', suite)
	runSuite({ params, body }: Input<typeof suite>) {
		return this.jobs.startSuite(params.id, body.flows, body.devices);
	}

	/** Where a set of runs stands: the job of each flow that was started. */
	@Get(':id/suites/:suiteId', suiteId)
	suite({ params }: Input<typeof suiteId>) {
		return this.jobs.suite(params.id, params.suiteId);
	}

	@Can('runs.start')
	@Post(':id/suites/:suiteId/pause', suiteId)
	@HttpCode(204)
	pauseSuite({ params }: Input<typeof suiteId>) {
		this.jobs.pauseSuite(params.id, params.suiteId);
	}

	@Can('runs.start')
	@Post(':id/suites/:suiteId/resume', suiteId)
	@HttpCode(204)
	resumeSuite({ params }: Input<typeof suiteId>) {
		this.jobs.resumeSuite(params.id, params.suiteId);
	}

	@Can('runs.start')
	@Post(':id/suites/:suiteId/stop', suiteId)
	@HttpCode(204)
	async stopSuite({ params }: Input<typeof suiteId>) {
		await this.jobs.stopSuite(params.id, params.suiteId);
	}

	/** Looks for bugs in the whole app, with no flow to start from. What it finds becomes drafts. */
	@Can('runs.start')
	@Post(':id/hunt', huntApp)
	huntApp({ params, body }: Input<typeof huntApp>) {
		return this.jobs.startAppHunt(params.id, body.turns, body.role);
	}

	/** Runs one flow several times over, to see whether it gives the same verdict each time. */
	@Can('runs.start')
	@Post(':id/flows/:flowId/repeats', repeat)
	repeat({ params, body }: Input<typeof repeat>) {
		return this.jobs.startRepeat(params.id, params.flowId, body.times, body.device);
	}

	/** How the runs of each flow went lately, and which flows are unstable. */
	@Get(':id/history', byId)
	history({ params }: Input<typeof byId>) {
		return this.jobs.history(params.id);
	}

	@Can('runs.start')
	@Post(':id/flows/:flowId/runs', runOn)
	run({ params, query }: Input<typeof runOn>) {
		return this.jobs.startRun(params.id, params.flowId, undefined, query.device);
	}
}
