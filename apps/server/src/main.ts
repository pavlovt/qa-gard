import { parseConfig } from 'hinojs';
import { listen } from 'hinojs/node';
import { buildApp } from './app.js';
import { dashboardFolder, serveDashboard } from './dashboard.js';
import { envSchema } from './env.js';

const env = parseConfig(envSchema);
const local = ['127.0.0.1', 'localhost', '::1'].includes(env.QA_GARD_HOST);

// Without a login the server must not be reachable from the network: anyone who reaches it
// can start runs with your API key and read what they found.
if (env.QA_GARD_AUTH === 'off' && !local) {
	console.error(
		`qa-gard: QA_GARD_AUTH=off is only for a local address, and QA_GARD_HOST is ${env.QA_GARD_HOST}. Turn sign-in on, or listen on 127.0.0.1.`,
	);
	process.exit(1);
}

// `pnpm dev` has Vite serve the dashboard: a build left from before must not stand in for it.
const dev = process.argv.includes('--dev');
const dashboard = dev ? undefined : dashboardFolder(env.QA_GARD_DASHBOARD);

const app = await buildApp();
if (dashboard) serveDashboard(app, dashboard);

// Starts the server, and closes the app when the process is told to stop.
await listen(app, {
	port: env.PORT,
	hostname: env.QA_GARD_HOST,
	// SIGHUP too: a closed terminal must not leave a started app behind
	signals: ['SIGTERM', 'SIGINT', 'SIGHUP'],
});
// an address that listens everywhere is not one to open
const host = ['0.0.0.0', '::'].includes(env.QA_GARD_HOST) ? '127.0.0.1' : env.QA_GARD_HOST;
const address = `http://${host.includes(':') ? `[${host}]` : host}:${env.PORT}`;
const settings = `data in ${env.QA_GARD_DATA}, sign-in ${env.QA_GARD_AUTH}`;

if (dashboard) {
	console.log(`qa-gard: open ${env.QA_GARD_ORIGIN ?? address} (${settings})`);
} else {
	console.log(`qa-gard server on ${address}/api, ${settings}`);
	if (dev) console.log('The dashboard is served by Vite, on http://localhost:4311.');
	else if (env.QA_GARD_DASHBOARD !== 'off') {
		console.log(
			env.QA_GARD_DASHBOARD
				? `No dashboard is served: QA_GARD_DASHBOARD has no index.html (${env.QA_GARD_DASHBOARD}).`
				: 'No dashboard is served: `pnpm start` in the repository builds it and starts both.',
		);
	}
}
