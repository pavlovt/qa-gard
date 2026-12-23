import { Controller, Get, HttpCode, type Input, inject, Post, Sse, sse } from 'hinojs';
import { z } from 'zod';
import { JobService } from './jobs.service.js';

const byId = { params: z.object({ id: z.uuid() }) };
const follow = { ...byId, query: z.object({ after: z.coerce.number().int().min(0).default(0) }) };

@Controller('jobs')
export class JobController {
	private jobs = inject(JobService);

	@Get(':id', byId)
	get({ params }: Input<typeof byId>) {
		return { job: this.jobs.get(params.id), events: this.jobs.events(params.id) };
	}

	/**
	 * The job's events after `after`, then each new one as it happens. The stream closes
	 * with an event named `end` once the job has ended, so that the browser's EventSource
	 * knows not to connect again.
	 */
	@Get(':id/events', follow)
	@Sse()
	async *events({ params, query, signal }: Input<typeof follow>) {
		for await (const event of this.jobs.follow(params.id, query.after, signal)) {
			yield sse({ id: event.seq, data: event });
		}
		yield sse({ event: 'end', data: {} });
	}

	@Post(':id/pause', byId)
	@HttpCode(204)
	pause({ params }: Input<typeof byId>) {
		this.jobs.pause(params.id);
	}

	@Post(':id/resume', byId)
	@HttpCode(204)
	resume({ params }: Input<typeof byId>) {
		this.jobs.resume(params.id);
	}

	@Post(':id/stop', byId)
	@HttpCode(204)
	stop({ params }: Input<typeof byId>) {
		this.jobs.stop(params.id);
	}
}
