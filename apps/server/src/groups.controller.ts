import { Controller, Delete, Get, HttpCode, type Input, inject, Post, Put } from 'hinojs';
import { z } from 'zod';
import { GroupService } from './groups.service.js';
import { JobService } from './jobs.service.js';
import { Can } from './permissions.js';

const byId = { params: z.object({ id: z.uuid() }) };
const add = {
	body: z.object({
		projectId: z.uuid(),
		name: z.string().trim().min(1).max(100),
		branch: z.string().min(1).max(200),
		limit: z.number().positive().max(1_000_000).nullable().optional(),
		/** Whether its first flows include those the branch has. */
		branchFlows: z.boolean().default(true),
	}),
};
const config = { ...byId, body: z.object({ text: z.string().max(65_536) }) };

/**
 * The flow groups of git projects. What a group does with its flows is asked for under
 * `projects`, with the group's id.
 */
@Controller('groups')
export class GroupController {
	private groups = inject(GroupService);
	private jobs = inject(JobService);

	@Get('')
	list() {
		return this.groups.list().map((group) => this.jobs.group(group.id));
	}

	/** Adds a group, and starts to prepare its checkout. */
	@Can('git.manage')
	@Post('', add)
	async add({ body }: Input<typeof add>) {
		const { limit, ...input } = body;
		const group = await this.groups.create({ ...input, ...(limit ? { limit } : {}) });
		this.jobs.startPrepare(group.id);
		return this.jobs.group(group.id);
	}

	/** Stops what is going on for the group, and removes it with its flows and its history. */
	@Can('git.manage')
	@Delete(':id', byId)
	@HttpCode(204)
	async remove({ params }: Input<typeof byId>) {
		this.groups.get(params.id);
		await this.jobs.remove(params.id);
	}

	/** Brings the checkout to the tip of the branch. A job. */
	@Can('git.manage')
	@Post(':id/update', byId)
	update({ params }: Input<typeof byId>) {
		return this.jobs.startPrepare(params.id);
	}

	@Can('git.manage')
	@Get(':id/config', byId)
	config({ params }: Input<typeof byId>) {
		return { text: this.groups.config(this.groups.get(params.id)) };
	}

	/** The config names the commands that are run, so only who manages git projects writes it. */
	@Can('git.manage')
	@Put(':id/config', config)
	saveConfig({ params, body }: Input<typeof config>) {
		const group = this.groups.get(params.id);
		this.jobs.editableConfig(group.id);
		this.groups.saveConfig(group, body.text);
		return { text: body.text };
	}
}
