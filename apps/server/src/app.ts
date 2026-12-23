import { type AppOptions, createApp } from 'hinojs';
import { JobController } from './jobs.controller.js';
import { ProjectController } from './projects.controller.js';
import { StatusController } from './status.controller.js';

/** The app's options, apart from `main.ts`, so that a test builds the same app. */
export const options = {
	// A new controller goes in this list. Services need no list: `inject()` finds them.
	controllers: [ProjectController, JobController, StatusController],
	// The dashboard is served from the same origin (a proxy in development), under /api.
	prefix: 'api',
	health: true,
} satisfies AppOptions;

export const buildApp = () => createApp(options);
