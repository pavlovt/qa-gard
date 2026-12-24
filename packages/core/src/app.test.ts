import { existsSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, expect, test } from 'vitest';
import { AppPool, type AppStart, appEnv, appStart } from './app.js';
import { ProjectConfig } from './project.js';

// what stands for the tested app: it notes its pid and environment, and answers after a while
const script = `
import { appendFileSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
appendFileSync('pids', process.pid + '\\n');
writeFileSync('env.json', JSON.stringify(process.env));
console.log('warming up');
const [port, delay = '0'] = process.argv.slice(2);
setTimeout(() => createServer((_request, response) => response.end('ok')).listen(Number(port)), Number(delay));
`;

const pools: AppPool[] = [];
afterEach(async () => {
	await Promise.all(pools.splice(0).map((pool) => pool.close()));
});
const pool = (timeoutMs = 20_000) => {
	const made = new AppPool({ timeoutMs });
	pools.push(made);
	return made;
};

const freePort = () =>
	new Promise<number>((resolve) => {
		const server = createServer().listen(0, () => {
			const { port } = server.address() as AddressInfo;
			server.close(() => resolve(port));
		});
	});

async function fake(delay = 0) {
	const cwd = mkdtempSync(join(tmpdir(), 'qa-gard-app-'));
	writeFileSync(join(cwd, 'app.mjs'), script);
	const port = await freePort();
	const app: AppStart = { cwd, command: `node app.mjs ${port} ${delay}`, url: `http://127.0.0.1:${port}/` };
	const pids = () =>
		existsSync(join(cwd, 'pids')) ? readFileSync(join(cwd, 'pids'), 'utf8').trim().split('\n').map(Number) : [];
	return { app, cwd, port, pids };
}

const alive = (pid: number) => {
	try {
		return process.kill(pid, 0);
	} catch {
		return false;
	}
};
const up = (url: string) =>
	fetch(url).then(
		() => true,
		() => false,
	);

test('callers share one started app, which ends with everything it started after the last of them', async () => {
	const { app, pids } = await fake(300);
	const apps = pool();
	const said: string[] = [];
	const listen = (who: string) => ({
		onStarting: () => said.push(`${who} starting`),
		onReady: () => said.push(`${who} ready`),
	});
	const [first, second] = await Promise.all([apps.use(app, listen('a')), apps.use(app, listen('b'))]);
	expect(said.sort()).toEqual(['a ready', 'a starting', 'b ready', 'b starting']);
	expect(pids()).toHaveLength(1);

	await first();
	await first();
	expect(await up(app.url)).toBe(true);
	await second();
	// the app is a child of the shell that ran the command: the whole tree is gone
	await expect.poll(() => alive(pids()[0] ?? 0)).toBe(false);
});

test('a caller that comes while the app is being ended waits, and gets a new one', async () => {
	const { app, pids } = await fake();
	const apps = pool();
	const release = await apps.use(app);
	const ending = release();
	const again = await apps.use(app);
	await ending;
	expect(pids()).toHaveLength(2);
	expect(await up(app.url)).toBe(true);
	await again();
});

test('an app that answers already is used as it is, and left running', async () => {
	const { app, port, pids } = await fake();
	const server = createServer((_request, response) => response.writeHead(500).end()).listen(port);
	try {
		const release = await pool().use(app, { onStarting: () => expect.unreachable() });
		await release();
		expect(pids()).toEqual([]);
		expect(await up(app.url)).toBe(true);
	} finally {
		server.close();
		server.closeAllConnections();
	}
});

test('a command that ends early, or never answers, says so with what it last wrote', async () => {
	const { app, cwd, pids } = await fake(60_000);
	writeFileSync(join(cwd, 'fail.mjs'), "console.error('Error: no database'); process.exit(3);");
	await expect(pool().use({ ...app, command: 'node fail.mjs' })).rejects.toMatchObject({
		code: 'app_exited',
		params: { command: 'node fail.mjs', code: 3, output: expect.stringContaining('no database') },
	});
	await expect(pool(1500).use(app)).rejects.toMatchObject({
		code: 'app_not_answering',
		params: { output: expect.stringContaining('warming up') },
	});
	await expect.poll(() => alive(pids()[0] ?? 0)).toBe(false);
});

test('a stop while waiting ends the wait and the app, and so does closing the pool', async () => {
	const { app, pids } = await fake(60_000);
	const apps = pool();
	const stop = new AbortController();
	const waiting = apps.use(app, { signal: stop.signal });
	await expect.poll(() => pids().length, { timeout: 10_000 }).toBe(1);
	stop.abort();
	await expect(waiting).rejects.toThrow('abort');
	await expect.poll(() => alive(pids()[0] ?? 0)).toBe(false);

	const closed = apps.use(app).catch(() => 'refused');
	await expect.poll(() => pids().length, { timeout: 10_000 }).toBe(2);
	await apps.close();
	expect(await closed).toBe('refused');
	await expect.poll(() => alive(pids()[1] ?? 0)).toBe(false);
});

test("the app does not see qa-gard's secrets", async () => {
	expect(appEnv({ PATH: 'p', ANTHROPIC_API_KEY: 'k', QA_GARD_DATA: 'd', qa_gard_account_x: 'a' })).toEqual({
		PATH: 'p',
	});
	const { app, cwd } = await fake();
	process.env.QA_GARD_TEST_SECRET = 'secret';
	try {
		await (await pool().use(app))();
	} finally {
		delete process.env.QA_GARD_TEST_SECRET;
	}
	expect(readFileSync(join(cwd, 'env.json'), 'utf8')).not.toContain('QA_GARD_TEST_SECRET');
});

test('the address to wait for is readyUrl, or baseUrl; without `start` there is nothing to start', () => {
	const config = { baseUrl: 'http://localhost:4000' };
	expect(appStart(ProjectConfig.parse(config), '.')).toBeNull();
	expect(appStart(ProjectConfig.parse({ ...config, start: { command: 'x' } }), '.')?.url).toBe(
		'http://localhost:4000/',
	);
	const start = { command: 'x', readyUrl: 'http://localhost:4000/health' };
	expect(appStart(ProjectConfig.parse({ ...config, start }), '.')?.url).toBe(start.readyUrl);
});
