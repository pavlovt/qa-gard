import { Controller, Delete, Get, HttpCode, type Input, inject, Patch, Post, Put, Roles } from 'hinojs';
import { z } from 'zod';
import { AccountService } from './accounts.service.js';
import { JobService } from './jobs.service.js';
import { ProjectService } from './projects.service.js';

const byId = { params: z.object({ id: z.uuid() }) };
const add = { body: z.object({ path: z.string().min(1) }) };
// null takes the limit away; left out, nothing changes
const change = { ...byId, body: z.object({ limit: z.number().positive().max(1_000_000).nullable().optional() }) };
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
const hunt = { ...run, body: z.object({ turns: z.number().int().min(5).max(120).default(40) }) };
const role = z.string().regex(/^[a-z0-9]+(-[a-z0-9]+)*$/);
const account = { params: z.object({ id: z.uuid(), role }) };
const saveAccount = {
	...account,
	body: z.object({
		username: z.string().trim().min(1).max(200),
		password: z.string().max(1000).optional(),
		totp: z.string().max(200).optional(),
		email: z.string().max(320).optional(),
	}),
};
const suite = { ...byId, body: z.object({ flows: z.array(flowId).max(500).optional() }) };
const suiteId = { params: z.object({ id: z.uuid(), suiteId: z.uuid() }) };
const variant = { params: z.object({ id: z.uuid(), flowId, variantId: flowId }) };

@Controller('projects')
export class ProjectController {
	private projects = inject(ProjectService);
	private jobs = inject(JobService);
	private accounts = inject(AccountService);

	@Get('')
	list() {
		return this.projects.list();
	}

	@Post('', add)
	add({ body }: Input<typeof add>) {
		return this.projects.add(body.path);
	}

	/** The project, what its `.qa-gard` folder holds, its latest jobs and its latest set of runs. */
	@Get(':id', byId)
	get({ params }: Input<typeof byId>) {
		const project = this.withLimit(params.id);
		const suite = this.jobs.latestSuite(project.id);
		const jobs = this.jobs.list(project.id);
		// whoever shows the set needs all of its runs, however many jobs came after them
		const listed = new Set(jobs.map((job) => job.id));
		for (const id of Object.values(suite?.jobs ?? {})) if (!listed.has(id)) jobs.push(this.jobs.get(id));
		return { project, files: this.projects.files(project), jobs, suite };
	}

	/** Changes what qa-gard keeps about a project: its spending limit for a set of runs. */
	@Roles('owner')
	@Patch(':id', change)
	change({ params, body }: Input<typeof change>) {
		if (body.limit !== undefined) this.projects.setLimit(params.id, body.limit);
		return this.withLimit(params.id);
	}

	private withLimit(id: string) {
		return { ...this.projects.get(id), limit: this.projects.limit(id) };
	}

	@Delete(':id', byId)
	@HttpCode(204)
	async remove({ params }: Input<typeof byId>) {
		this.projects.get(params.id);
		// a job that went on would write into a history that is gone
		await this.jobs.stopProject(params.id);
		this.projects.remove(params.id);
	}

	/** Reads the repository into an app model and a list of questions. A job. */
	@Post(':id/scan', byId)
	scan({ params }: Input<typeof byId>) {
		return this.jobs.startScan(params.id);
	}

	/** Walks the running app, corrects the app model and proposes flows. A job. */
	@Post(':id/explore', byId)
	explore({ params }: Input<typeof byId>) {
		return this.jobs.startExplore(params.id);
	}

	@Post(':id/questions/:questionId/answer', answer)
	@HttpCode(204)
	answer({ params, body }: Input<typeof answer>) {
		this.projects.answer(this.projects.get(params.id), params.questionId, body.answer);
	}

	/** Drafts a flow from a goal, with the model. Nothing is saved: the answer goes to the editor. */
	@Post(':id/draft', draftGoal)
	draftFlow({ params, body, signal }: Input<typeof draftGoal>) {
		return this.jobs.draft(params.id, body.goal, signal);
	}

	/** Proposes flows from the code, or from what changed in it since the last scan. A job. */
	@Post(':id/propose', propose)
	propose({ params, body }: Input<typeof propose>) {
		return this.jobs.startPropose(params.id, body.changes);
	}

	/** Saves a draft: a flow that is not part of the suite yet. */
	@Post(':id/drafts', saveDraft)
	saveDraft({ params, body }: Input<typeof saveDraft>) {
		return this.projects.writeDraft(this.projects.get(params.id), body.flow, body.goal);
	}

	/** Tries a draft against the app. A job in which a step that fails can be reworded. */
	@Post(':id/drafts/:flowId/try', draft)
	try({ params }: Input<typeof draft>) {
		return this.jobs.startTry(params.id, params.flowId);
	}

	@Post(':id/drafts/:flowId/accept', draft)
	accept({ params }: Input<typeof draft>) {
		return this.projects.accept(this.projects.get(params.id), params.flowId);
	}

	@Post(':id/drafts/:flowId/reject', reject)
	@HttpCode(204)
	reject({ params, body }: Input<typeof reject>) {
		this.projects.reject(this.projects.get(params.id), params.flowId, body.reason || undefined);
	}

	/** Saves a flow of the suite: a changed one, or, with `draft`, a draft that is accepted as edited. */
	@Post(':id/flows', saveFlow)
	saveFlow({ params, body }: Input<typeof saveFlow>) {
		return this.projects.saveFlow(this.projects.get(params.id), body.flow, body.draft);
	}

	@Delete(':id/flows/:flowId', run)
	@HttpCode(204)
	deleteFlow({ params }: Input<typeof run>) {
		this.projects.deleteFlow(this.projects.get(params.id), params.flowId);
	}

	/** The flow has been looked at after a change in the code. */
	@Post(':id/flows/:flowId/reviewed', run)
	@HttpCode(204)
	reviewed({ params }: Input<typeof run>) {
		this.projects.reviewed(this.projects.get(params.id), params.flowId);
	}

	/** The test accounts of the roles the config logs in for. Never a password or a TOTP secret. */
	@Get(':id/accounts', byId)
	listAccounts({ params }: Input<typeof byId>) {
		const project = this.projects.get(params.id);
		return this.accounts.list(project, this.projects.files(project).config);
	}

	@Put(':id/accounts/:role', saveAccount)
	saveAccount({ params, body }: Input<typeof saveAccount>) {
		const project = this.projects.get(params.id);
		const config = this.projects.files(project).config;
		this.accounts.save(project, config, params.role, {
			username: body.username,
			...(body.password ? { password: body.password } : {}),
			...(body.totp === undefined ? {} : { totp: body.totp }),
			...(body.email === undefined ? {} : { email: body.email }),
		});
		return this.accounts.list(project, config);
	}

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
	@Post(':id/flows/:flowId/breaks', run)
	writeBreaks({ params }: Input<typeof run>) {
		return this.jobs.startBreaks(params.id, params.flowId);
	}

	/** Looks for bugs around the flow with no script, within a budget of turns. A job. */
	@Post(':id/flows/:flowId/breaks/hunt', hunt)
	hunt({ params, body }: Input<typeof hunt>) {
		return this.jobs.startHunt(params.id, params.flowId, body.turns);
	}

	/** Runs every break attempt on the flow, one after the other. */
	@Post(':id/flows/:flowId/breaks/runs', run)
	runBreaks({ params }: Input<typeof run>) {
		return this.jobs.startVariants(params.id, params.flowId);
	}

	@Post(':id/flows/:flowId/breaks/:variantId/runs', variant)
	runVariant({ params }: Input<typeof variant>) {
		return this.jobs.startVariant(params.id, params.flowId, params.variantId);
	}

	@Delete(':id/flows/:flowId/breaks/:variantId', variant)
	@HttpCode(204)
	deleteVariant({ params }: Input<typeof variant>) {
		this.projects.deleteVariant(this.projects.get(params.id), params.flowId, params.variantId);
	}

	/** What the project's calls to a model cost, in all and by day. */
	@Get(':id/spend', byId)
	spend({ params }: Input<typeof byId>) {
		return this.jobs.spend(params.id);
	}

	/** Runs the suite: every flow, or the ones named, one after the other. */
	@Post(':id/suites', suite)
	runSuite({ params, body }: Input<typeof suite>) {
		return this.jobs.startSuite(params.id, body.flows);
	}

	/** Where a set of runs stands: the job of each flow that was started. */
	@Get(':id/suites/:suiteId', suiteId)
	suite({ params }: Input<typeof suiteId>) {
		return this.jobs.suite(params.id, params.suiteId);
	}

	@Post(':id/suites/:suiteId/pause', suiteId)
	@HttpCode(204)
	pauseSuite({ params }: Input<typeof suiteId>) {
		this.jobs.pauseSuite(params.id, params.suiteId);
	}

	@Post(':id/suites/:suiteId/resume', suiteId)
	@HttpCode(204)
	resumeSuite({ params }: Input<typeof suiteId>) {
		this.jobs.resumeSuite(params.id, params.suiteId);
	}

	@Post(':id/suites/:suiteId/stop', suiteId)
	@HttpCode(204)
	async stopSuite({ params }: Input<typeof suiteId>) {
		await this.jobs.stopSuite(params.id, params.suiteId);
	}

	@Post(':id/flows/:flowId/runs', run)
	run({ params }: Input<typeof run>) {
		return this.jobs.startRun(params.id, params.flowId);
	}
}
