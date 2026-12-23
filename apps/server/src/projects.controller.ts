import { Controller, Delete, Get, HttpCode, type Input, inject, Post } from 'hinojs';
import { z } from 'zod';
import { JobService } from './jobs.service.js';
import { ProjectService } from './projects.service.js';

const byId = { params: z.object({ id: z.uuid() }) };
const add = { body: z.object({ path: z.string().min(1) }) };
const run = { params: z.object({ id: z.uuid(), flowId: z.string().min(1) }) };

@Controller('projects')
export class ProjectController {
	private projects = inject(ProjectService);
	private jobs = inject(JobService);

	@Get('')
	list() {
		return this.projects.list();
	}

	@Post('', add)
	add({ body }: Input<typeof add>) {
		return this.projects.add(body.path);
	}

	/** The project, what its `.qa-gard` folder holds, and its latest jobs. */
	@Get(':id', byId)
	get({ params }: Input<typeof byId>) {
		const project = this.projects.get(params.id);
		return { project, files: this.projects.files(project), jobs: this.jobs.list(project.id) };
	}

	@Delete(':id', byId)
	@HttpCode(204)
	remove({ params }: Input<typeof byId>) {
		this.projects.remove(params.id);
	}

	@Post(':id/flows/:flowId/runs', run)
	run({ params }: Input<typeof run>) {
		return this.jobs.startRun(params.id, params.flowId);
	}
}
