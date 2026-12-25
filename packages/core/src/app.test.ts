import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { type AddressInfo, createServer as createTcpServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { afterEach, expect, test } from 'vitest';
import { AppPool, type AppStart, appEnv, appStart, runCommand } from './app.js';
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

test('two apps at one address take turns: a run never reaches the app of another project', async () => {
	const a = await fake();
	const b = await fake();
	// the same place under another name and path, from another folder
	const other: AppStart = { ...b.app, command: `node app.mjs ${a.port}`, url: `http://localhost:${a.port}/health` };
	const apps = pool();
	const first = await apps.use(a.app);
	const second = await apps.use(a.app);

	const stop = new AbortController();
	const stopped = apps.use(other, { signal: stop.signal });
	let in_ = false;
	const waiting = apps.use(other).then((release) => {
		in_ = true;
		return release;
	});
	stop.abort();
	await expect(stopped).rejects.toThrow('abort');
	await first();
	await sleep(500);
	expect(in_).toBe(false);
	expect(b.pids()).toEqual([]);
	await second();
	const release = await waiting;
	expect(b.pids()).toHaveLength(1);
	expect(a.pids()).toHaveLength(1);
	expect(alive(a.pids()[0] ?? 0)).toBe(false);
	await release();
	// a different command in the same folder is a different app too
	const once = await apps.use(a.app);
	const changed = apps.use({ ...a.app, command: `${a.app.command} 1` });
	await sleep(300);
	expect(a.pids()).toHaveLength(2);
	await once();
	await (await changed)();
	expect(a.pids()).toHaveLength(3);
});

const windows = process.platform === 'win32';
const background = (command: string) => (windows ? `start /b ${command}` : `${command} &`);

test('a command that leaves the app in the background fails, and what it left is ended', async () => {
	const { app, pids, cwd } = await fake(60_000);
	const failing = pool().use({ ...app, command: background(app.command) });
	await expect(failing).rejects.toMatchObject({ code: 'app_exited' });
	// it may not have come as far as to note its pid: nothing of it is there to do so later
	await sleep(1000);
	for (const pid of pids()) expect(alive(pid)).toBe(false);

	// started, and seen to run, before the command that started it ends
	writeFileSync(join(cwd, 'wait.mjs'), "import { existsSync } from 'node:fs'; while (!existsSync('pids'));");
	rmSync(join(cwd, 'pids'), { force: true });
	const both = `${background(app.command)}${windows ? ' & ' : ' '}node wait.mjs`;
	await expect(pool().use({ ...app, command: both })).rejects.toMatchObject({ code: 'app_exited' });
	expect(pids()).toHaveLength(1);
	await expect.poll(() => alive(pids()[0] ?? 0)).toBe(false);
}, 30_000);

test('when something is left that cannot be found, the error says so', async () => {
	const { app, pids, cwd } = await fake(60_000);
	// away from the command by two steps, the one between them gone: nothing leads to it any more
	writeFileSync(
		join(cwd, 'middle.mjs'),
		`import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
spawn(process.execPath, ${JSON.stringify(app.command.split(' ').slice(1))}, { detached: true, stdio: 'inherit' }).unref();
while (!existsSync('pids'));
process.exit(1);`,
	);
	try {
		await expect(pool().use({ ...app, command: 'node middle.mjs' })).rejects.toMatchObject({
			code: 'app_left_running',
			params: { command: 'node middle.mjs', output: expect.stringContaining('warming up') },
		});
	} finally {
		for (const pid of pids()) if (alive(pid)) process.kill(pid);
	}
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
	const secrets = { ANTHROPIC_API_KEY: 'k', anthropic_auth_token: 't', ANTHROPIC_BASE_URL: 'u' };
	expect(appEnv({ PATH: 'p', ...secrets, QA_GARD_DATA: 'd', qa_gard_account_x: 'a' })).toEqual({ PATH: 'p' });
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

test('an app of our own is refused when something else is at its address already', async () => {
	const { app, port, pids } = await fake();
	const own: AppStart = { ...app, own: true };
	const server = createServer((_request, response) => response.end('not yours')).listen(port);
	try {
		await expect(pool().use(own)).rejects.toMatchObject({ code: 'app_address_taken', params: { url: app.url } });
		expect(await up(app.url)).toBe(true);
	} finally {
		server.close();
		server.closeAllConnections();
	}
	// one that takes connections and says nothing is in the way too: it may only be slow
	const silent = createTcpServer().listen(port);
	try {
		await expect(pool().use(own)).rejects.toMatchObject({ code: 'app_address_taken' });
	} finally {
		silent.close();
	}
	expect(pids()).toEqual([]);

	// with the address free it is started, and shared by those who ask for it
	const apps = pool();
	const [first, second] = await Promise.all([apps.use(own), apps.use(own)]);
	expect(pids()).toHaveLength(1);
	await first();
	await second();
	await expect.poll(() => alive(pids()[0] ?? 0)).toBe(false);
});

test('the given environment reaches the app, and another one makes it another app', async () => {
	const { app, cwd, pids } = await fake();
	const read = () => JSON.parse(readFileSync(join(cwd, 'env.json'), 'utf8')) as Record<string, string>;
	process.env.APP_GIVEN = 'inherited';
	try {
		const apps = pool();
		// Windows does not tell the two names apart
		const name = windows ? 'app_given' : 'APP_GIVEN';
		const first = await apps.use({ ...app, env: { [name]: 'given', APP_KEY: 'a b=c' } });
		expect(read()).toMatchObject({ [name]: 'given', APP_KEY: 'a b=c' });
		expect(Object.values(read())).not.toContain('inherited');
		const changed = apps.use({ ...app, env: { APP_KEY: 'new' } });
		await sleep(300);
		expect(pids()).toHaveLength(1);
		await first();
		await (await changed)();
		expect(pids()).toHaveLength(2);
		expect(read().APP_KEY).toBe('new');
	} finally {
		delete process.env.APP_GIVEN;
	}
});

test('a setup command runs to its end, with the environment of an app', async () => {
	const { cwd } = await fake();
	writeFileSync(
		join(cwd, 'setup.mjs'),
		"console.log([process.env.APP_KEY, process.env.QA_GARD_TEST_SECRET, process.env.PORT].join(' '));",
	);
	process.env.QA_GARD_TEST_SECRET = 'secret';
	process.env.PORT = '1';
	try {
		const output = await runCommand({ command: 'node setup.mjs', cwd, env: { APP_KEY: 'given' }, drop: ['PORT'] });
		// the value of the app's variable is not kept in what the command wrote
		expect(output).toBe('***  ');
	} finally {
		delete process.env.QA_GARD_TEST_SECRET;
		delete process.env.PORT;
	}
	writeFileSync(join(cwd, 'fail.mjs'), "console.error('Error: no lockfile'); process.exit(3);");
	await expect(runCommand({ command: 'node fail.mjs', cwd })).rejects.toMatchObject({
		code: 'setup_failed',
		params: { command: 'node fail.mjs', code: 3, output: expect.stringContaining('no lockfile') },
	});
	await expect(runCommand({ command: 'node fail.mjs', cwd: join(cwd, 'gone') })).rejects.toMatchObject({
		code: 'setup_failed',
	});
	// an error text does not show what was given, also when only its end was kept
	writeFileSync(
		join(cwd, 'leak.mjs'),
		"console.log('x'.repeat(10) + process.env.KEY.repeat(500)); console.log('key=' + process.env.KEY); process.exit(1);",
	);
	const failed = await runCommand({ command: 'node leak.mjs', cwd, env: { KEY: 'abcdefghijk' } }).catch(
		(error) => error.params.output,
	);
	expect(failed).toContain('key=***');
	expect(failed).not.toMatch(/ghij/);
}, 30_000);

test('a setup command that takes too long, or is stopped, leaves no process', async () => {
	const { app, cwd, pids } = await fake(60_000);
	await expect(runCommand({ command: app.command, cwd, timeoutMs: 3000 })).rejects.toMatchObject({
		code: 'setup_timeout',
		params: { seconds: 3, output: expect.stringContaining('warming up') },
	});
	expect(pids()).toHaveLength(1);
	await expect.poll(() => alive(pids()[0] ?? 0)).toBe(false);

	const stop = new AbortController();
	const running = runCommand({ command: app.command, cwd, signal: stop.signal });
	await expect.poll(() => pids().length, { timeout: 10_000 }).toBe(2);
	stop.abort();
	await expect(running).rejects.toThrow('abort');
	await expect.poll(() => alive(pids()[1] ?? 0)).toBe(false);

	await expect(runCommand({ command: app.command, cwd, signal: stop.signal })).rejects.toThrow('abort');
	expect(pids()).toHaveLength(2);
}, 30_000);

test('what a setup command leaves running is ended with it', async () => {
	const { app, cwd, pids } = await fake(60_000);
	writeFileSync(join(cwd, 'wait.mjs'), "import { existsSync } from 'node:fs'; while (!existsSync('pids'));");
	await runCommand({ command: `${background(app.command)}${windows ? ' & ' : ' '}node wait.mjs`, cwd });
	expect(pids()).toHaveLength(1);
	await expect.poll(() => alive(pids()[0] ?? 0)).toBe(false);
}, 30_000);

test('`start.setup` is optional', () => {
	const config = { baseUrl: 'http://localhost:4000', start: { command: 'x' } };
	expect(ProjectConfig.parse(config).start?.setup).toBeUndefined();
	expect(ProjectConfig.parse({ ...config, start: { command: 'x', setup: 'y' } }).start?.setup).toBe('y');
	expect(() => ProjectConfig.parse({ ...config, start: { command: 'x', setup: '' } })).toThrow();
});
