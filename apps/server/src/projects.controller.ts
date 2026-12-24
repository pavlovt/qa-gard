import { Controller, Delete, Get, HttpCode, type Input, inject, Post } from 'hinojs';
import { z } from 'zod';
import { JobService } from './jobs.service.js';
import { ProjectService } from './projects.service.js';

const byId = { params: z.object({ id: z.uuid() }) };
const add = { body: z.object({ path: z.string().min(1) }) };
const answer = {
	params: z.object({ id: z.uuid(), questionId: z.string().min(1) }),
	body: z.object({ answer: z.string().trim().min(1).max(4000) }),
};
const proposed = { params: z.object({ id: z.uuid(), flowId: z.string().min(1) }) };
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

	@Post(':id/proposed/:flowId/accept', proposed)
	@HttpCode(204)
	accept({ params }: Input<typeof proposed>) {
		this.projects.accept(this.projects.get(params.id), params.flowId);
	}

	@Delete(':id/proposed/:flowId', proposed)
	@HttpCode(204)
	reject({ params }: Input<typeof proposed>) {
		this.projects.reject(this.projects.get(params.id), params.flowId);
	}

	@Post(':id/flows/:flowId/runs', run)
	run({ params }: Input<typeof run>) {
		return this.jobs.startRun(params.id, params.flowId);
	}
}
