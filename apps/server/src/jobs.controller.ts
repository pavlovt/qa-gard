import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { Context } from 'hono';
import { Controller, Get, HttpCode, type Input, inject, Post, Sse, sse } from 'hinojs';
import { z } from 'zod';
import { Artifacts } from './executors.js';
import { JobService } from './jobs.service.js';
import { Can } from './permissions.js';
import { notFound } from './problems.js';

const byId = { params: z.object({ id: z.uuid() }) };
// a screenshot's name is made by the executor: digits, letters and hyphens, so it cannot leave the job's folder
const artifact = { params: z.object({ id: z.uuid(), file: z.string().regex(/^[a-z0-9][a-z0-9-]*\.jpg$/) }) };
const reword = {
	params: z.object({ id: z.uuid(), stepId: z.string().min(1) }),
	body: z.object({ do: z.string().trim().min(1).max(2000) }),
};
const follow = { ...byId, query: z.object({ after: z.coerce.number().int().min(0).default(0) }) };

/** How long a stream of events may say nothing before it says that it is still there. */
const KEEP_ALIVE = 25_000;

@Controller('jobs')
export class JobController {
	private jobs = inject(JobService);
	private artifacts = inject(Artifacts);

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
	async *events({ params, query, signal }: Input<typeof follow>, c: Context) {
		// a browser that lost the connection says the last event it got: it is not sent those again
		const last = Number(c.req.header('last-event-id'));
		const after = Number.isSafeInteger(last) && last > query.after ? last : query.after;
		const events = this.jobs.follow(params.id, after, signal)[Symbol.asyncIterator]();
		try {
			let next = events.next();
			for (;;) {
				let timer: NodeJS.Timeout | undefined;
				const quiet = new Promise<'quiet'>((resolve) => {
					timer = setTimeout(() => resolve('quiet'), KEEP_ALIVE);
				});
				const got = await Promise.race([next, quiet]).finally(() => clearTimeout(timer));
				if (got === 'quiet') {
					// a proxy ends a connection that says nothing for a while: a long step says nothing
					yield sse({ event: 'ping', data: {} });
					continue;
				}
				if (got.done) break;
				yield sse({ id: got.value.seq, data: got.value });
				next = events.next();
			}
		} finally {
			// not waited for: it ends when the signal does
			void events.return?.(undefined);
		}
		// only a job that ended: a reader that went away was not told so
		if (!signal.aborted) yield sse({ event: 'end', data: {} });
	}

	/** A screenshot a job kept as evidence. */
	@Get(':id/artifacts/:file', artifact)
	async artifact({ params }: Input<typeof artifact>) {
		this.jobs.get(params.id);
		const dir = this.artifacts.dir(params.id);
		const image = dir && (await readFile(join(dir, params.file)).catch(() => null));
		if (!image)
			throw notFound('screenshot_not_found', `Job ${params.id} has no screenshot ${params.file}`, {
				file: params.file,
			});
		return new Response(image, {
			headers: { 'content-type': 'image/jpeg', 'cache-control': 'private, max-age=31536000, immutable' },
		});
	}

	@Can('runs.start')
	@Post(':id/pause', byId)
	@HttpCode(204)
	pause({ params }: Input<typeof byId>) {
		this.jobs.pause(params.id);
	}

	@Can('runs.start')
	@Post(':id/resume', byId)
	@HttpCode(204)
	resume({ params }: Input<typeof byId>) {
		this.jobs.resume(params.id);
	}

	/** New words for the step a try of a draft is waiting on. The try goes on with them. */
	@Can('runs.start')
	@Post(':id/steps/:stepId', reword)
	@HttpCode(204)
	reword({ params, body }: Input<typeof reword>) {
		this.jobs.reword(params.id, params.stepId, body.do);
	}

	@Can('runs.start')
	@Post(':id/stop', byId)
	@HttpCode(204)
	stop({ params }: Input<typeof byId>) {
		this.jobs.stop(params.id);
	}
}
