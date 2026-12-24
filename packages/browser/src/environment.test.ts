import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { type Browser, chromium } from 'playwright';
import { afterAll, beforeAll, expect, test } from 'vitest';
import { PlaywrightBrowser } from './driver.js';
import { Environment } from './environment.js';

const pages: Record<string, string> = {
	'/': '<title>Home</title><h1>Home</h1><p id="out"></p><script>window.load = () => fetch("/api/data").then(r => r.text()).then(t => out.textContent = t, () => out.textContent = "request failed")</script>',
	'/says':
		'<title>Says</title><h1>x</h1><section aria-live="polite"><ol></ol></section><p id="status" role="status"></p><button onclick="toast()">Save</button><script>window.toast = () => { const li = document.createElement("li"); li.textContent = "Saved"; document.querySelector("ol").append(li); document.getElementById("status").textContent = "3 items"; setTimeout(() => { li.remove(); document.getElementById("status").textContent = "" }, 50) }</script>',
	'/hidden':
		'<title>Hidden</title><h1>x</h1><style>.toast{display:none}.toast.show{display:block}</style><div role="alert" style="display:none">The request failed</div><div hidden><p role="status">Never shown</p></div><div class="toast" id="saved">Your changes were saved</div><output id="progress"></output><button onclick="run()">Save</button><script>window.run = () => { saved.classList.add("show"); setTimeout(() => saved.classList.remove("show"), 50) }</script>',
	'/blank': '<title>Blank</title>',
	'/busy': '<title>Busy</title><p>Loading</p><div role="progressbar" style="width:20px;height:20px"></div>',
	'/throws':
		'<title>Throws</title><h1>x</h1><script>setTimeout(() => { throw new Error("cart is undefined") })</script>',
};

let server: Server;
let baseUrl: string;
let browser: Browser;
beforeAll(async () => {
	server = createServer((request, response) => {
		if (request.url === '/api/data') return response.end('loaded');
		if (request.url === '/api/boom') return response.writeHead(500).end('boom');
		response.setHeader('content-type', 'text/html').end(pages[request.url ?? '/'] ?? pages['/']);
	});
	await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
	baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
	browser = await chromium.launch();
});
afterAll(async () => {
	await browser.close();
	server.close();
});

async function open(faults: Parameters<typeof Environment.create>[2] = []) {
	const context = await browser.newContext();
	const driver = await PlaywrightBrowser.create(context, { allowedHosts: [new URL(baseUrl).host] });
	const environment = await Environment.create(context, () => driver.page, faults);
	await driver.page.goto(baseUrl);
	const load = async () => {
		await driver.page.evaluate('window.load()');
		return driver.page.textContent('#out');
	};
	return { page: driver.page, environment, load, close: () => context.close() };
}
const failed = async (environment: Environment) =>
	(await environment.oracles()).filter((oracle) => !oracle.passed).map((oracle) => oracle.id);

test('a clean run passes every generic oracle', async () => {
	const { environment, load, close } = await open();
	expect(await load()).toBe('loaded');
	expect((await environment.oracles()).map((oracle) => [oracle.id, oracle.passed])).toEqual([
		['no-server-error', true],
		['no-page-error', true],
		['no-blank-page', true],
		['no-endless-spinner', true],
	]);
	await close();
});

test('a 5xx answer, an uncaught error, a blank page and an endless spinner are each noticed', async () => {
	const server5xx = await open();
	await server5xx.page.evaluate('fetch("/api/boom")');
	await server5xx.page.waitForTimeout(100);
	const oracles = await server5xx.environment.oracles();
	expect(oracles[0]).toMatchObject({
		passed: false,
		evidence: { code: 'oracle_server_error', params: { count: 1, detail: '500 GET /api/boom' } },
	});
	await server5xx.close();

	const throwing = await open();
	await throwing.page.goto(`${baseUrl}/throws`);
	await throwing.page.waitForTimeout(100);
	expect(await failed(throwing.environment)).toEqual(['no-page-error']);
	await throwing.close();

	const blank = await open();
	await blank.page.goto(`${baseUrl}/blank`);
	expect(await failed(blank.environment)).toEqual(['no-blank-page']);
	await blank.close();

	const busy = await open();
	await busy.page.goto(`${baseUrl}/busy`);
	expect(await failed(busy.environment)).toEqual(['no-endless-spinner']);
	await busy.close();
}, 30_000);

test('a fault starts at its step, makes the requests it names fail, and ends when it is lifted', async () => {
	const { environment, load, close } = await open([{ kind: 'fail', url: '/api/data', from: 'submit' }]);
	expect(await load()).toBe('loaded');
	await environment.at('submit');
	expect(await load()).toBe('request failed');
	await environment.lift();
	expect(await load()).toBe('loaded');
	// a request that was made to fail is not a 5xx of the app
	expect(await failed(environment)).toEqual([]);
	await close();
});

test('a slow network delays every request, and no network fails them', async () => {
	const slow = await open([{ kind: 'slow', ms: 400 }]);
	const started = Date.now();
	expect(await slow.load()).toBe('loaded');
	expect(Date.now() - started).toBeGreaterThanOrEqual(350);
	await slow.close();

	const offline = await open([{ kind: 'offline', from: 'pay' }]);
	expect(await offline.load()).toBe('loaded');
	await offline.environment.at('pay');
	expect(await offline.load()).toBe('request failed');
	await offline.close();
});

test('what the app announces during a step is kept, after it is gone from the page', async () => {
	const { page, environment, close } = await open();
	await page.goto(`${baseUrl}/says`);
	const save = async () => {
		await page.click('button');
		await page.waitForFunction('!document.querySelector("li")');
	};
	// before the first step nothing is the test's
	await save();
	expect(environment.announced()).toEqual([]);
	await environment.at('save');
	await save();
	await expect
		.poll(() => environment.announced())
		.toEqual(['during step "save": "Saved"', 'during step "save": "3 items"']);
	await close();
});

test('hidden text is not an announcement, one shown by a class is, and nothing after the steps counts', async () => {
	const { page, environment, close } = await open();
	await environment.at('save');
	await page.goto(`${baseUrl}/hidden`);
	await page.click('button');
	await expect.poll(() => environment.announced()).toEqual(['during step "save": "Your changes were saved"']);
	// a counter takes its own place instead of pushing the other messages out
	for (const done of [10, 50, 100]) await page.evaluate(`progress.textContent = "Uploading ${done}%"`);
	await expect
		.poll(() => environment.announced())
		.toEqual(['during step "save": "Your changes were saved"', 'during step "save": "Uploading 100%"']);
	await environment.lift();
	await page.evaluate('progress.textContent = "Back online"');
	await page.waitForTimeout(200);
	expect(environment.announced()).toHaveLength(2);
	await close();
});
