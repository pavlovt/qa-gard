import { type AppOptions, createApp, inject } from 'hinojs';
import { RolesGuard, SignedIn } from 'hinojs/auth';
import { braceAuthPlugin } from 'hinojs/brace-auth';
import { AuditLog } from './audit.js';
import { makeAuth } from './auth.js';
import { Database } from './db.js';
import { Env } from './env.js';
import { GroupController } from './groups.controller.js';
import { HostCheck } from './host.js';
import { JobController } from './jobs.controller.js';
import {
	AuditController,
	InviteController,
	RoleController,
	OwnSessionController,
	SessionController,
	UserController,
} from './people.controller.js';
import { ProjectController } from './projects.controller.js';
import { Shield } from './shield.js';
import { StatusController } from './status.controller.js';

/** The app's options, apart from `main.ts`, so that a test builds the same app. */
export const options = {
	// A new controller goes in this list. Services need no list: `inject()` finds them.
	controllers: [
		ProjectController,
		GroupController,
		JobController,
		StatusController,
		SessionController,
		OwnSessionController,
		UserController,
		InviteController,
		RoleController,
		AuditController,
	],
	// The dashboard is served from the same origin (a proxy in development), under /api.
	prefix: 'api',
	health: true,
	// before every route, those of sign-in and the files of the dashboard included
	middleware: [Shield, HostCheck],
	// The largest body any route takes is a flow or an app model, far below this. A route
	// that needs more says so itself.
	bodyLimit: 512 * 1024,
	plugins: [
		// Sign-in: brace-auth's routes under /api/auth, and its session as the caller of every
		// request. With a cookie session it also refuses what another site started.
		braceAuthPlugin({
			auth: () => makeAuth(inject(Database).sql, inject(Env), inject(AuditLog)),
			// a route asks for a permission, and a role is a set of them: see `permissions.ts`
			roles: (user) => user.permissions,
			// a refusal has a `code`, like every other of this API
			problems: true,
		}),
	],
	// Every route needs someone signed in, unless it says `@Public()`. A route that forgets
	// to say either stops the boot, and a path with no route tells a stranger nothing.
	guards: [SignedIn, RolesGuard],
	requireGuards: true,
	guardUnknownPaths: true,
} satisfies AppOptions;

export const buildApp = () => createApp(options);
