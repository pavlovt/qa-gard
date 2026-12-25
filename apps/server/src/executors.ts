import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import {
	type AppHuntOptions,
	type AppHuntResult,
	ClaudeExecutor,
	type ExploreOptions,
	type ExploreResult,
	exploreApp,
	type HuntOptions,
	type HuntResult,
	huntApp,
	huntFlow,
} from '@qa-gard/browser';
import {
	type Check,
	type Breaks,
	type Executor,
	type Flow,
	type ExecutorContext,
	type JobEventData,
	message,
	type ProjectConfig,
	type Step,
	type TaskContext,
} from '@qa-gard/core';
import {
	type BreaksOptions,
	type DraftOptions,
	writeVariants,
	draftFlow,
	type ProposeOptions,
	type ProposeResult,
	proposeFlows,
	type ScanOptions,
	type ScanResult,
	scanRepository,
} from '@qa-gard/scan';
import { Injectable, inject } from 'hinojs';
import { Env } from './env.js';

/**
 * A stand-in for when there is no Claude API key. It opens no browser: every step only
 * waits, and every check is reported as NOT passed, so that a demo run can never be read
 * as a real pass. It is here to exercise jobs, events, pause, resume and stop.
 */
export class DemoExecutor implements Executor {
	readonly name = 'demo';
	#signal: AbortSignal | undefined;

	constructor(private delay: number) {}

	async open(context: ExecutorContext) {
		this.#signal = context.signal;
	}

	async act(step: Step) {
		await sleep(this.delay, undefined, { signal: this.#signal });
		return { ok: true, note: message('demo_step', { step: step.do }) };
	}

	async check(_check: Check) {
		return { passed: false, evidence: message('demo_check') };
	}

	async close() {}
}

export type ExecutorRequest = {
	jobId: string;
	config: ProjectConfig;
	/** The app model, as lines the model is given before every step. */
	knowledge: readonly string[];
	/** The folder of files a step may upload, when the project has one. */
	uploads?: string;
	/** For what the executor has to say besides its results: what each model call used. */
	emit: (event: JobEventData) => void;
};

/** Where the screenshots of jobs are kept. */
@Injectable()
export class Artifacts {
	private env = inject(Env);

	/** The folder of a job; null when nothing is kept at all. */
	dir(jobId: string) {
		return this.env.QA_GARD_DATA === ':memory:' ? null : join(this.env.QA_GARD_DATA, 'artifacts', jobId);
	}
}

/** Makes the executor of a run. A test replaces this provider with its own. */
@Injectable()
export class Executors {
	private env = inject(Env);
	private artifacts = inject(Artifacts);

	/** Which executor runs use: the real one when there is an API key, unless the environment says otherwise. */
	get kind(): 'claude' | 'demo' {
		const wanted = this.env.QA_GARD_EXECUTOR;
		if (wanted !== 'auto') return wanted;
		return this.env.ANTHROPIC_API_KEY ? 'claude' : 'demo';
	}

	create({ jobId, config, knowledge, uploads, emit }: ExecutorRequest): Executor {
		if (this.kind === 'demo') return new DemoExecutor(this.env.QA_GARD_DEMO_DELAY);
		const dir = this.artifacts.dir(jobId);
		return new ClaudeExecutor({
			models: config.models,
			language: config.language,
			knowledge,
			headed: this.env.QA_GARD_HEADED,
			...(config.browser ? { browser: config.browser } : {}),
			...(uploads ? { uploads } : {}),
			onUsage: (usage) => emit({ type: 'usage', ...usage }),
			onAction: (action) => emit({ type: 'action', action }),
			...(dir
				? {
						saveScreenshot: async (name: string, jpeg: Buffer) => {
							await mkdir(dir, { recursive: true });
							await writeFile(join(dir, name), jpeg);
							return name;
						},
					}
				: {}),
		});
	}
}

/**
 * The jobs a model does besides running a flow: scanning a repository and exploring the
 * running app. A test replaces this provider with its own.
 */
@Injectable()
export class Agents {
	private env = inject(Env);

	/** Whether there is a model to do them. */
	get available() {
		return Boolean(this.env.ANTHROPIC_API_KEY);
	}

	scan(options: ScanOptions, task: TaskContext): Promise<ScanResult> {
		return scanRepository(options, task);
	}

	draft(options: DraftOptions, task: TaskContext): Promise<Flow> {
		return draftFlow(options, task);
	}

	breaks(options: BreaksOptions, task: TaskContext): Promise<Breaks> {
		return writeVariants(options, task);
	}

	propose(options: ProposeOptions, task: TaskContext): Promise<ProposeResult> {
		return proposeFlows(options, task);
	}

	hunt(options: HuntOptions, task: TaskContext): Promise<HuntResult> {
		return huntFlow({ ...options, headed: this.env.QA_GARD_HEADED }, task);
	}

	huntApp(options: AppHuntOptions, task: TaskContext): Promise<AppHuntResult> {
		return huntApp({ ...options, headed: this.env.QA_GARD_HEADED }, task);
	}

	explore(options: ExploreOptions, task: TaskContext): Promise<ExploreResult> {
		return exploreApp({ ...options, headed: this.env.QA_GARD_HEADED }, task);
	}
}
