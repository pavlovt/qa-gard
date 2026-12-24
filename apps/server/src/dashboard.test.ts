import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createTestApp } from 'hinojs/testing';
import { expect, test } from 'vitest';
import { options } from './app.js';
import { dashboardFolder, serveDashboard } from './dashboard.js';
import { Env } from './env.js';

const PAGE = '<!doctype html><title>dashboard</title>';

/** A build of two files, with a file next to the folder that nobody may read. */
function build() {
	const outside = mkdtempSync(join(tmpdir(), 'qa-gard-build-'));
	const folder = join(outside, 'build');
	mkdirSync(join(folder, '_app', 'immutable'), { recursive: true });
	writeFileSync(join(folder, 'index.html'), PAGE);
	writeFileSync(join(folder, '_app', 'immutable', 'start.abc.js'), 'export {};');
	writeFileSync(join(outside, 'secret.txt'), 'hunter2');
	return folder;
}

/** The app with sign-in on and nobody signed in. */
async function app() {
	const env = {
		PORT: 0,
		QA_GARD_AUTH: 'on',
		QA_GARD_HOST: '127.0.0.1',
		QA_GARD_DATA: ':memory:',
		QA_GARD_DEMO_DELAY: 0,
		QA_GARD_EXECUTOR: 'demo',
		QA_GARD_HEADED: false,
	};
	const made = await createTestApp({ ...options, overrides: [{ provide: Env, useValue: env }] });
	serveDashboard(made, build());
	return made;
}

test('the pages and files of the build need no sign-in', async () => {
	const server = await app();

	for (const path of ['/', '/index.html', '/projects/abc', '/invite/tok.en', '/projects/']) {
		const page = await server.request(path);
		expect(page.status, path).toBe(200);
		expect(page.headers.get('content-type'), path).toContain('text/html');
		expect(page.headers.get('cache-control'), path).toBe('no-cache');
		expect(await page.text(), path).toBe(PAGE);
	}

	const script = await server.request('/_app/immutable/start.abc.js');
	expect(script.status).toBe(200);
	expect(script.headers.get('content-type')).toContain('javascript');
	expect(script.headers.get('cache-control')).toBe('public, max-age=31536000, immutable');

	const head = await server.request('/projects/abc', { method: 'HEAD' });
	expect(head.status).toBe(200);
	expect(await head.text()).toBe('');
});

test('the API answers as before, and a missing file of the build is not a page', async () => {
	const server = await app();

	for (const path of ['/api', '/api/projects', '/api/nothing', '/api/index.html']) {
		const answer = await server.request(path);
		expect(answer.status, path).toBe(401);
		expect(await answer.text(), path).not.toContain('dashboard');
	}
	expect((await server.request('/api/health')).status).toBe(401);
	expect((await server.request('/_app/immutable/gone.js')).status).toBe(404);
	expect((await server.request('/projects/abc', { method: 'POST' })).status).toBe(404);
});

test('nothing outside the build folder is read', async () => {
	const server = await app();

	for (const path of [
		'/../secret.txt',
		'/%2e%2e/secret.txt',
		'/..%2fsecret.txt',
		'/%2e%2e%2fsecret.txt',
		'/..%5csecret.txt',
		'/%252e%252e%252fsecret.txt',
		'/_app/..%2f..%2fsecret.txt',
		'/_app/%2e%2e/%2e%2e/secret.txt',
		'//secret.txt',
		'/secret.txt%00',
	]) {
		expect(await (await server.request(path)).text(), path).not.toContain('hunter2');
	}
});

test('the folder is used only when it has a build, and can be switched off', () => {
	const folder = build();
	expect(dashboardFolder(folder)).toBe(folder);
	expect(dashboardFolder(join(folder, '_app'))).toBeUndefined();
	expect(dashboardFolder('off')).toBeUndefined();
});
