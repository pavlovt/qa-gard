// Makes the site's screenshots of the dashboard, in both themes, from real runs of the
// sample flow: one against the sample app as it is, one with a bug put in.
//
//   pnpm --filter @qa-gard/site screenshots
//
// The server (with a Claude API key) and the dashboard must be running, and nothing may
// be listening on the sample app's port: the script starts that app itself, twice.
import { type ChildProcess, spawn } from 'node:child_process';
import { mkdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { chromium } from 'playwright';

const dashboard = process.env.QA_GARD_DASHBOARD ?? 'http://localhost:4311';
const root = resolve(import.meta.dirname, '../../..');
const sample = join(root, 'examples/sample');
const out = join(import.meta.dirname, '../static/shots');
const flow = 'add-item';

const api = async (path: string, method = 'GET', body?: unknown) => {
	const response = await fetch(`${dashboard}/api${path}`, {
		method,
		...(body === undefined ? {} : { headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }),
	});
	if (!response.ok) throw new Error(`${method} ${path} answered ${response.status}: ${await response.text()}`);
	return response.status === 204 ? null : response.json();
};

const wait = (ms: number) => new Promise((done) => setTimeout(done, ms));
const closed = (app: ChildProcess) => new Promise((done) => app.once('exit', done));

/** A finished run of the flow against the sample app, started clean with this environment. */
async function run(projectId: string, env: Record<string, string>): Promise<{ id: string; status: string }> {
	const app = spawn(process.execPath, ['app.mjs'], { cwd: sample, stdio: 'ignore', env: { ...process.env, ...env } });
	try {
		await wait(800);
		const job = await api(`/projects/${projectId}/flows/${flow}/runs`, 'POST');
		for (let attempt = 0; attempt < 120; attempt++) {
			await wait(1000);
			const { job: now } = await api(`/jobs/${job.id}`);
			if (['passed', 'failed', 'stopped', 'error'].includes(now.status)) return now;
		}
		throw new Error(`Job ${job.id} did not finish in two minutes`);
	} finally {
		app.kill();
		await closed(app);
	}
}

if ((await api('/status')).executor !== 'claude') throw new Error('The server is in demo mode: it needs a Claude API key');
const projects: { id: string; path: string }[] = await api('/projects');
const project = projects.find((p) => resolve(p.path) === sample) ?? (await api('/projects', 'POST', { path: sample }));

const passed = await run(project.id, {});
if (passed.status !== 'passed') throw new Error(`The run against the sample app ended as ${passed.status}, not passed`);
const failed = await run(project.id, { SAMPLE_BUG: 'count-off-by-one' });
if (failed.status !== 'failed') throw new Error(`The run with the bug in ended as ${failed.status}, not failed`);

const pages = [
	{ name: 'project', path: `/projects/${project.id}` },
	{ name: 'job-passed', path: `/jobs/${passed.id}` },
	{ name: 'job-failed', path: `/jobs/${failed.id}` },
];
mkdirSync(out, { recursive: true });
const browser = await chromium.launch();
try {
	for (const theme of ['light', 'dark']) {
		const context = await browser.newContext({ viewport: { width: 1280, height: 800 }, locale: 'en-US' });
		// the dashboard reads its theme from here before the first paint
		await context.addInitScript((mode) => localStorage.setItem('mode-watcher-mode', mode), theme);
		const page = await context.newPage();
		for (const { name, path } of pages) {
			await page.goto(`${dashboard}${path}`, { waitUntil: 'networkidle' });
			// a job page is taller than the window, and its verdict is at the bottom
			await page.screenshot({ path: join(out, `${name}-${theme}.png`), fullPage: name !== 'project' });
			console.log(`${name}-${theme}.png`);
		}
		await context.close();
	}
} finally {
	await browser.close();
}
