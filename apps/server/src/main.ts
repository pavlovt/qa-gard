import { parseConfig } from 'hinojs';
import { listen } from 'hinojs/node';
import { buildApp } from './app.js';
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

// Starts the server, and closes the app when the process is told to stop.
await listen(await buildApp(), {
	port: env.PORT,
	hostname: env.QA_GARD_HOST,
	// SIGHUP too: a closed terminal must not leave a started app behind
	signals: ['SIGTERM', 'SIGINT', 'SIGHUP'],
});
console.log(
	`qa-gard server on http://${env.QA_GARD_HOST}:${env.PORT}/api, data in ${env.QA_GARD_DATA}, sign-in ${env.QA_GARD_AUTH}`,
);
