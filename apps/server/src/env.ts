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
	/**
	 * `on`: people sign in, and the first to open the dashboard makes the admin's account.
	 * `off`: no login, for one person on their own machine. Only allowed on a local address.
	 */
	QA_GARD_AUTH: z.enum(['on', 'off']).default('on'),
	/** The address the server listens on. Anything but this machine needs sign-in to be on. */
	QA_GARD_HOST: z.string().default('127.0.0.1'),
	/**
	 * The address people open the dashboard at, such as `https://qa.example.com`, when a proxy
	 * in front changes the `Host` header. Requests from its pages are then not taken for another site's.
	 */
	QA_GARD_ORIGIN: z
		.url({ protocol: /^https?$/ })
		// only scheme, host and port: a slash at the end would never match what a browser sends
		.transform((url) => new URL(url).origin)
		.optional(),
	/**
	 * `true` when a proxy you run stands in front: the address of a request, for the limits on
	 * sign-in and for the audit log, is then the last one in `X-Forwarded-For`. Never without
	 * such a proxy: the header would be the client's own word.
	 */
	QA_GARD_TRUST_PROXY: z
		.enum(['true', 'false', '1', '0'])
		.default('false')
		.transform((value) => value === 'true' || value === '1'),
	/**
	 * More names the server answers to, separated by commas: the one a proxy puts in the
	 * `Host` header, such as `qa-gard` between containers. Without the port.
	 */
	QA_GARD_ALLOWED_HOSTS: z.string().optional(),
	/**
	 * The folder of the built dashboard, served on the same port. Unset: `apps/dashboard/build`,
	 * when it is there. `off`: only the API.
	 */
	QA_GARD_DASHBOARD: z.string().optional(),
	/**
	 * How many days the history of a job is kept after it ended: its events and screenshots.
	 * What it cost stays counted. Unset: everything is kept.
	 */
	QA_GARD_KEEP_DAYS: z.coerce.number().int().min(1).optional(),
	/**
	 * How many jobs, sets of runs and drafts one person may start in a minute. A script that
	 * went wrong, or a token that got out, spends no more than this allows. `0`: no bound.
	 */
	QA_GARD_START_LIMIT: z.coerce.number().int().min(0).default(60),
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
