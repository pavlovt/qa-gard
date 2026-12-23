import { homedir } from 'node:os';
import { join } from 'node:path';
import { createConfig } from 'hinojs';
import { z } from 'zod';

export const envSchema = z.object({
	PORT: z.coerce.number().default(4310),
	/**
	 * Where the run history lives: the database, and later screenshots and video. It is
	 * outside the tested repositories, because it is large and changes on every run.
	 * `:memory:` keeps nothing, for tests.
	 */
	QA_GARD_DATA: z.string().default(join(homedir(), '.qa-gard-data')),
	/** How long the demo executor takes for one step, in milliseconds. */
	QA_GARD_DEMO_DELAY: z.coerce.number().default(1500),
	/** The Claude API key. The SDK reads it from the environment by itself: here it only decides the executor. */
	ANTHROPIC_API_KEY: z.string().optional(),
	/** `auto`: Claude with Playwright when there is an API key, else the demo executor. */
	QA_GARD_EXECUTOR: z.enum(['auto', 'claude', 'demo']).default('auto'),
	/** Show the browser window of a run. */
	QA_GARD_HEADED: z
		.enum(['true', 'false', '1', '0'])
		.default('false')
		.transform((value) => value === 'true' || value === '1'),
});

export const Env = createConfig(envSchema, { name: 'environment' });
export type Env = z.infer<typeof envSchema>;
