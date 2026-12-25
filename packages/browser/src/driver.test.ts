import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { type Browser, chromium } from 'playwright';
import { afterAll, beforeAll, expect, test } from 'vitest';
import { MAX_TABS, PlaywrightBrowser, type PlaywrightBrowserOptions } from './driver.js';
import { Environment } from './environment.js';
import { focusedField } from './page-script.js';

const pages: Record<string, string> = {
	'/': '<title>Home</title><h1>Home</h1><a href="/help" target="_blank">Help</a><button onclick="window.close()">Close</button>',
	'/help': '<title>Help</title><h1>Help</h1><script>setTimeout(() => { throw new Error("help is broken") })</script>',
	'/upload':
		'<title>Upload</title><label for="file">Invoice</label><input type="file" id="file" style="display:none" onchange="out.textContent = this.files[0].name + \' \' + this.files[0].size"></label><button>Choose</button><p id="out"></p>',
	'/ask':
		"<title>Ask</title><h1>Ask</h1><button onclick=\"out.textContent = confirm('Delete it?') ? 'deleted' : 'kept'\">Delete</button><p id=\"out\"></p>",
	'/framed':
		'<title>Framed</title><h1>Framed</h1><iframe src="/inner" width="400" height="200"></iframe><p id="out"></p>',
	'/inner':
		"<title>Inner</title><button onclick=\"parent.document.getElementById('out').textContent = 'paid'\">Pay now</button>",
	'/framed-login':
		'<title>Framed login</title><h1>Log in</h1><iframe src="/inner-login" width="400" height="200"></iframe>',
	'/inner-login': '<title>Inner</title><label>Code <input id="code" type="text"></label>',
	'/account':
		'<title>Account</title><h1>Account</h1><button onclick="save()">Save</button><p id="out"></p><script>window.save = () => fetch("/api/me").then(r => r.text()).then(t => out.textContent = t)</script>',
};

let server: Server;
let baseUrl: string;
let chromiumBrowser: Browser;
beforeAll(async () => {
	server = createServer((request, response) => {
		if (request.url === '/api/me') {
			const known = request.headers.cookie?.includes('session=abc');
			return response.writeHead(known ? 200 : 401).end(known ? 'saved' : 'Please log in again');
		}
		if (request.url?.startsWith('/go?to=')) {
			return response.writeHead(302, { location: decodeURIComponent(request.url.slice('/go?to='.length)) }).end();
		}
		if (request.url === '/account') response.setHeader('set-cookie', 'session=abc; Path=/');
		response.setHeader('content-type', 'text/html').end(pages[request.url ?? '/'] ?? pages['/']);
	});
	await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
	baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
	chromiumBrowser = await chromium.launch();
});
afterAll(async () => {
	await chromiumBrowser.close();
	server.close();
});

async function open(options: Partial<PlaywrightBrowserOptions> = {}) {
	const context = await chromiumBrowser.newContext();
	const browser = await PlaywrightBrowser.create(context, { allowedHosts: [new URL(baseUrl).host], ...options });
	let calls = 0;
	/** One call of the model, answered as the model would read it. */
	const call = async (name: string, input: Record<string, unknown> = {}) => {
		const result = await browser.toolResult({
			type: 'tool_use',
			id: `call-${++calls}`,
			name,
			input,
			toolset_name: 'browser',
		} as Parameters<typeof browser.toolResult>[0]);
		return JSON.stringify(result.content);
	};
	/** The reference of the first line of the page that has all the words: a role may be one of them. */
	const refOf = async (words: string) => /ref_\w+/.exec(await call('find', { query: words }))?.[0] ?? '';
	return { context, browser, call, refOf };
}

test('a second tab is opened, used and closed, and the first one keeps its page', async () => {
	const { browser, call, context } = await open();
	await call('navigate', { url: `${baseUrl}/` });
	const opened = await call('new_tab');
	expect(opened).toContain('tab-2');
	// the new tab is the one the next call lands in
	await call('navigate', { url: `${baseUrl}/account` });
	expect(browser.page.url()).toBe(`${baseUrl}/account`);
	expect(await call('get_page_text', { tab_id: 'tab-1' })).toContain('Home');
	expect(await call('get_page_text')).toContain('Account');

	const listed = await call('list_tabs');
	expect(listed).toContain('tab-1');
	expect(listed).toContain('tab-2');
	await call('switch_tab', { tab_id: 'tab-1' });
	expect(browser.page.url()).toBe(`${baseUrl}/`);
	expect(await call('switch_tab', { tab_id: 'tab-9' })).toContain('There is no tab tab-9');

	await call('close_tab', { tab_id: 'tab-2' });
	expect(await call('list_tabs')).not.toContain('tab-2');
	expect(await call('close_tab', { tab_id: 'tab-1' })).toContain('only tab');

	for (let tab = 1; tab < MAX_TABS; tab++) await call('new_tab');
	expect(await call('new_tab')).toContain('that is the most');
	await context.close();
});

test('a link that opens a tab is followed there, and what goes wrong in that tab is noticed', async () => {
	const { browser, call, refOf, context } = await open();
	const environment = await Environment.create(context, () => browser.page);
	await call('navigate', { url: `${baseUrl}/` });
	const clicked = await call('left_click', { target: { type: 'ref', ref: await refOf('Help') } });
	await expect.poll(() => browser.page.url()).toBe(`${baseUrl}/help`);
	// the model is told a tab opened, and which one it is on now
	expect(clicked).toContain('tab_opened');
	expect(await call('get_page_text')).toContain('Help');
	await expect
		.poll(async () => (await environment.oracles()).find((oracle) => oracle.id === 'no-page-error')?.passed)
		.toBe(false);

	// a tab that closes itself leaves the user on the one before it
	await call('close_tab', { tab_id: 'tab-2' });
	expect(browser.page.url()).toBe(`${baseUrl}/`);
	await context.close();
});

test('a file of the upload folder goes into a file field, and no other file can be named', async () => {
	const dir = mkdtempSync(join(tmpdir(), 'qa-gard-files-'));
	const files = join(dir, 'files');
	mkdirSync(join(files, 'images'), { recursive: true });
	writeFileSync(join(files, 'invoice.pdf'), 'twelve bytes');
	writeFileSync(join(files, 'images', 'logo.png'), 'png');
	writeFileSync(join(dir, 'secret.txt'), 'not for the app');

	const { browser, call, refOf, context } = await open({ uploads: files });
	await call('navigate', { url: `${baseUrl}/upload` });
	const field = { type: 'ref', ref: await refOf('filefield Invoice') };
	expect(field.ref).not.toBe('');
	expect(await call('file_upload', { target: field, paths: ['invoice.pdf'] })).toContain('Uploaded');
	expect(await browser.page.textContent('#out')).toBe('invoice.pdf 12');
	await call('file_upload', { target: field, paths: ['images/logo.png'] });
	expect(await browser.page.textContent('#out')).toBe('logo.png 3');

	for (const path of ['../secret.txt', join(dir, 'secret.txt'), 'images/../../secret.txt', 'missing.pdf']) {
		expect(await call('file_upload', { target: field, paths: [path] })).toContain('There is no file');
	}
	expect(await browser.page.textContent('#out')).toBe('logo.png 3');
	// only a file field takes a file
	expect(
		await call('file_upload', { target: { type: 'ref', ref: await refOf('Choose') }, paths: ['invoice.pdf'] }),
	).toContain('not a file field');
	await context.close();

	// without a folder there are no uploads at all
	const plain = await open();
	await plain.call('navigate', { url: `${baseUrl}/upload` });
	const refused = await plain.call('file_upload', {
		target: { type: 'ref', ref: await plain.refOf('filefield Invoice') },
		paths: ['invoice.pdf'],
	});
	expect(refused).not.toContain('Uploaded');
	expect(await plain.browser.page.textContent('#out')).toBe('');
	await plain.context.close();
});

test('a session that ends at a step leaves the page as it is, and the app without its cookie', async () => {
	const { browser, context } = await open();
	const environment = await Environment.create(context, () => browser.page, [{ kind: 'signed-out', from: 'save' }]);
	await browser.page.goto(`${baseUrl}/account`);
	const save = async () => {
		await browser.page.evaluate('window.save()');
		return browser.page.textContent('#out');
	};
	await environment.at('open');
	expect(await save()).toBe('saved');
	expect(environment.describe()).toEqual([]);

	await environment.at('save');
	expect(environment.describe()[0]).toContain('the session has ended');
	// the page did not move: it finds out with its next request
	expect(await browser.page.textContent('h1')).toBe('Account');
	expect(await save()).toBe('Please log in again');
	await context.close();
});

test('a dialog of the browser is cancelled, or said OK to when the project says so', async () => {
	for (const [dialogs, outcome, told] of [
		[undefined, 'kept', 'was dismissed'],
		['accept', 'deleted', 'was answered with OK'],
	] as const) {
		const { browser, call, refOf, context } = await open(dialogs ? { dialogs } : {});
		await call('navigate', { url: `${baseUrl}/ask` });
		const clicked = await call('left_click', { target: { type: 'ref', ref: await refOf('Delete') } });
		// the model is told that there was a dialog, and what became of it
		expect(clicked).toContain(told);
		expect(clicked).toContain('Delete it?');
		expect(await browser.page.locator('#out').textContent()).toBe(outcome);
		await context.close();
	}
});

test('what is in a frame of the app is read and pressed like the rest of the page', async () => {
	const { browser, call, refOf, context } = await open();
	await call('navigate', { url: `${baseUrl}/framed` });
	await browser.page.frameLocator('iframe').getByRole('button').waitFor();
	expect(await call('read_page', {})).toContain('Pay now');
	await call('left_click', { target: { type: 'ref', ref: await refOf('Pay now') } });
	expect(await browser.page.locator('#out').textContent()).toBe('paid');
	await context.close();
});

test('a secret typed into a field of a frame is known to have the focus, and is read back as dots', async () => {
	const { browser, call, context } = await open();
	await call('navigate', { url: `${baseUrl}/framed-login` });
	const field = browser.page.frameLocator('iframe').locator('#code');
	await field.waitFor();
	expect(await browser.page.evaluate(focusedField)).toBeNull();
	await field.click();
	// the page around the frame only knows that the frame has the focus
	expect(await browser.page.evaluate(focusedField)).toBe('text');
	await browser.typeSecret('482913');
	expect(await field.inputValue()).toBe('482913');
	const read = await call('read_page', { filter: 'all' });
	expect(read).not.toContain('482913');
	expect(read).toContain('•••');
	await context.close();
});

test('a redirect of the app to another site does not take the tab there', async () => {
	// another port of this machine is another app
	const outside = createServer((_request, response) => {
		response.setHeader('content-type', 'text/html').end('<title>Elsewhere</title><h1>Not the tested app</h1>');
	});
	await new Promise<void>((resolve) => outside.listen(0, '127.0.0.1', resolve));
	const elsewhere = `http://127.0.0.1:${(outside.address() as AddressInfo).port}/`;
	const { browser, call, refOf, context } = await open();
	try {
		// asked for by the model, as an open redirect of the app would be used
		const went = await call('navigate', { url: `${baseUrl}/go?to=${encodeURIComponent(elsewhere)}` });
		await expect.poll(() => browser.page.url()).toBe('about:blank');
		const read = await call('get_page_text');
		expect(read).not.toContain('Not the tested app');
		// the model is told, with whichever answer comes after the tab was taken back
		expect(went + read).toContain('A navigation was refused');

		// and by a link of a page, which the app answers with a redirect
		await browser.page.goto(`${baseUrl}/`);
		await browser.page.evaluate((to) => {
			document.body.insertAdjacentHTML('beforeend', `<a href="/go?to=${encodeURIComponent(to)}">Partner</a>`);
		}, elsewhere);
		await call('left_click', { target: { type: 'ref', ref: await refOf('Partner') } });
		await expect.poll(() => browser.page.url()).toBe('about:blank');
		expect(await call('get_page_text')).not.toContain('Not the tested app');
	} finally {
		await context.close();
		outside.close();
	}
});
