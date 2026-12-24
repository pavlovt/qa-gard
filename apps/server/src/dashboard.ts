import { existsSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { serveStatic } from '@hono/node-server/serve-static';
import type { createApp } from 'hinojs';

/** Where `pnpm build` puts the dashboard, found from this file and not from where the process was started. */
const BUILT = fileURLToPath(new URL('../../dashboard/build', import.meta.url));

/**
 * The folder to serve the dashboard from, for a value of `QA_GARD_DASHBOARD`. None when it is
 * `off`, or when the folder has no build in it.
 */
export function dashboardFolder(setting?: string) {
	if (setting === 'off') return;
	const folder = setting ? resolve(setting) : BUILT;
	return existsSync(join(folder, 'index.html')) ? folder : undefined;
}

type App = Awaited<ReturnType<typeof createApp>>;

/**
 * Serves the built dashboard on everything outside `/api`. Added after the app is made, so
 * every route answers first, and the guards of the API do not ask who is reading a page.
 * `serveStatic` refuses `..`, backslashes and encoded characters, so nothing outside the
 * folder is reached.
 */
export function serveDashboard(app: App, folder: string) {
	const files = serveStatic({
		root: folder,
		onFound: (_path, c) => {
			// only these names carry a hash of their content; the rest must be asked for again
			c.header(
				'Cache-Control',
				c.req.path.startsWith('/_app/immutable/') ? 'public, max-age=31536000, immutable' : 'no-cache',
			);
		},
	});
	// a deep page, such as /invite/<token>, is drawn in the browser by the same document
	const page = serveStatic({
		root: folder,
		path: 'index.html',
		onFound: (_path, c) => {
			c.header('Cache-Control', 'no-cache');
		},
	});

	// an unknown path of the API stays an error of the API
	const isApi = (path: string) => path === '/api' || path.startsWith('/api/');
	// a HEAD request is routed like a GET
	app.hono.get('*', (c, next) => (isApi(c.req.path) ? next() : files(c, next)));
	app.hono.get('*', (c, next) =>
		// a script or style of an older build is missing, not a page
		isApi(c.req.path) || c.req.path.startsWith('/_app/') ? next() : page(c, next),
	);
}
