import { parseConfig } from 'hinojs';
import { listen } from 'hinojs/node';
import { buildApp } from './app.js';
import { envSchema } from './env.js';

const env = parseConfig(envSchema);

// Starts the server, and closes the app when the process is told to stop. It listens on
// this machine only: there is no login yet, so it must not be reachable from the network.
await listen(await buildApp(), { port: env.PORT, hostname: '127.0.0.1' });
console.log(`qa-gard server on http://127.0.0.1:${env.PORT}/api, data in ${env.QA_GARD_DATA}`);
