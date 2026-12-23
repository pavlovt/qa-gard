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
});

export const Env = createConfig(envSchema, { name: 'environment' });
export type Env = z.infer<typeof envSchema>;
