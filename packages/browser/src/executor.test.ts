import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type Anthropic from '@anthropic-ai/sdk';
import { afterAll, beforeAll, expect, test } from 'vitest';
import { isAllowedUrl } from './driver.js';
import type { ModelClient } from './conversation.js';
import { ClaudeExecutor } from './executor.js';

/** A tiny app: a shopping list with one field and one button, and a link that leaves the app. */
const page = `<!doctype html><title>List</title>
<main>
  <h1>Shopping list</h1>
  <form onsubmit="event.preventDefault(); const f = document.getElementById('item'); if (!f.value) return;
    const li = document.createElement('li'); li.textContent = f.value; document.getElementById('items').append(li);
    document.getElementById('said').textContent = 'Added ' + f.value; setTimeout(() => { document.getElementById('said').textContent = '' }, 50); f.value = '';">
    <label for="item">Item</label> <input id="item" name="item">
    <button type="submit">Add</button>
  </form>
  <ul id="items"></ul>
  <p id="said" role="status"></p>
  <a href="http://elsewhere.invalid/">Elsewhere</a>
</main>`;

let server: Server;
let baseUrl: string;
beforeAll(async () => {
	server = createServer((_request, response) => response.setHeader('content-type', 'text/html').end(page));
	await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
	baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
afterAll(() => server.close());

type Params = Anthropic.Beta.MessageCreateParamsNonStreaming;
type Turn = (lastResults: string, params: Params) => { name: string; input: unknown; browser?: boolean }[];

/** The text of the tool results the model was last given. */
function lastResults(params: Params) {
	const last = params.messages.at(-1);
	if (!last || !Array.isArray(last.content)) return '';
	return last.content
		.flatMap((block) =>
			'type' in block && block.type === 'tool_result' && Array.isArray(block.content) ? block.content : [],
		)
		.map((part) => (part.type === 'text' ? part.text : `<${part.type}>`))
		.join('\n');
}

/** A model that answers from a script: each turn says which tools to call next. */
function scripted(turns: Turn[]) {
	const seen: string[] = [];
	let id = 0;
	const client: ModelClient = {
		create: async (params) => {
			const results = lastResults(params);
			seen.push(results);
			const turn = turns.shift();
			if (!turn) throw new Error('The script has no more turns');
			return {
				content: turn(results, params).map((call) => ({
					type: 'tool_use',
					id: `call_${++id}`,
					name: call.name,
					input: call.input,
					...(call.browser === false ? {} : { toolset_name: 'browser' }),
				})) as Anthropic.Beta.BetaMessage['content'],
				usage: { input_tokens: 10, output_tokens: 5 } as Anthropic.Beta.BetaMessage['usage'],
			};
		},
	};
	return { client, seen };
}

const refOf = (tree: string, pattern: RegExp) => {
	const line = tree.split('\n').find((l) => pattern.test(l));
	const ref = line?.match(/\[(ref_\d+)\]/)?.[1];
	if (!ref) throw new Error(`No line matches ${pattern} in:\n${tree}`);
	return ref;
};

const controller = () => new AbortController();

test('a step is carried out in a real page through the browser tool, and a check reads the result', async () => {
	const saved: string[] = [];
	const usage: number[] = [];
	const { client, seen } = scripted([
		// the step: read the page, fill the field and press the button by their references, report
		() => [{ name: 'read_page', input: {} }],
		(tree) => [
			{ name: 'form_input', input: { target: { type: 'ref', ref: refOf(tree, /textbox "Item"/) }, value: 'milk' } },
			{ name: 'left_click', input: { target: { type: 'ref', ref: refOf(tree, /button "Add"/) } } },
		],
		() => [{ name: 'report_step', browser: false, input: { ok: true, note: 'Added milk.' } }],
		// the check: read the text, report what it says
		() => [
			{ name: 'get_page_text', input: {} },
			{ name: 'screenshot', input: {} },
		],
		(text) => [
			{
				name: 'report_check',
				browser: false,
				input: { passed: /\bmilk\b/.test(text), evidence: text.replace(/\s+/g, ' ') },
			},
		],
	]);
	const executor = new ClaudeExecutor({
		models: { steps: 'steps-model', checks: 'checks-model' },
		client,
		saveScreenshot: async (name, jpeg) => {
			expect(jpeg.subarray(0, 2).toString('hex')).toBe('ffd8'); // a JPEG
			saved.push(name);
			return name;
		},
		onUsage: (u) => usage.push(u.inputTokens),
	});

	try {
		await executor.open({ baseUrl, signal: controller().signal });
		const step = await executor.act({ id: 'add', do: 'Add milk to the list' });
		expect(step).toEqual({ ok: true, note: 'Added milk.', screenshot: '01-add.jpg' });

		const check = await executor.check({ id: 'listed', expect: 'The list shows milk' });
		expect(check.passed).toBe(true);
		expect(check.evidence).toContain('milk');
		expect(check.screenshot).toBe('02-check-listed.jpg');
	} finally {
		await executor.close();
	}

	expect(seen[1]).toContain('heading "Shopping list"');
	expect(seen[2]).toContain('Clicked.');
	expect(seen[4]).toContain('<image>');
	expect(saved).toEqual(['01-add.jpg', '02-check-listed.jpg']);
	expect(usage).toHaveLength(5);
});

test('the model cannot open a page outside the tested app, by URL or by a link', async () => {
	const { client, seen } = scripted([
		() => [{ name: 'navigate', input: { url: 'https://example.com/' } }],
		() => [{ name: 'find', input: { query: 'Elsewhere' } }],
		(found) => [{ name: 'left_click', input: { target: { type: 'ref', ref: refOf(found, /Elsewhere/) } } }],
		() => [{ name: 'report_step', browser: false, input: { ok: false, note: 'Both were blocked.' } }],
	]);
	const executor = new ClaudeExecutor({ models: { steps: 's', checks: 'c' }, client });

	try {
		await executor.open({ baseUrl, signal: controller().signal });
		const step = await executor.act({ id: 'leave', do: 'Open example.com' });
		expect(step.ok).toBe(false);
	} finally {
		await executor.close();
	}

	expect(seen[1]).toContain('Blocked: https://example.com/ is not part of the tested app');
	// the click on the outside link went nowhere, and the model is told so
	expect(seen[3]).toContain('A navigation was refused.');
});

test('a model that never reports does not pass: the step fails and the check is not passed', async () => {
	const endless = (): ModelClient => ({
		create: async () => ({
			content: [{ type: 'text', text: 'Thinking about it.' }] as Anthropic.Beta.BetaMessage['content'],
			usage: { input_tokens: 1, output_tokens: 1 } as Anthropic.Beta.BetaMessage['usage'],
		}),
	});
	const executor = new ClaudeExecutor({ models: { steps: 's', checks: 'c' }, client: endless(), maxTurns: 3 });

	try {
		await executor.open({ baseUrl, signal: controller().signal });
		expect((await executor.act({ id: 'a', do: 'Anything' })).ok).toBe(false);
		expect((await executor.check({ id: 'c', expect: 'Anything' })).passed).toBe(false);
	} finally {
		await executor.close();
	}
});

test('only http and https pages on the app hosts are allowed', () => {
	const hosts = ['localhost:4000'];
	expect(isAllowedUrl('http://localhost:4000/admin', hosts)).toBe(true);
	expect(isAllowedUrl('localhost:4000/admin', hosts)).toBe(true);
	expect(isAllowedUrl('about:blank', hosts)).toBe(true);
	expect(isAllowedUrl('http://localhost:5000/', hosts)).toBe(false);
	expect(isAllowedUrl('https://example.com', hosts)).toBe(false);
	expect(isAllowedUrl('file:///etc/passwd', hosts)).toBe(false);
	expect(isAllowedUrl('javascript:alert(1)', hosts)).toBe(false);
	expect(isAllowedUrl('http://localhost:4000@example.com/', hosts)).toBe(false);
	expect(isAllowedUrl('http://LOCALHOST:4000/', hosts)).toBe(true);
});

test('an app on the port its scheme has by itself does not open the other ports of its host', () => {
	const hosts = [new URL('http://localhost/').host];
	expect(isAllowedUrl('http://localhost/admin', hosts)).toBe(true);
	expect(isAllowedUrl('http://localhost:80/admin', hosts)).toBe(true);
	expect(isAllowedUrl('https://localhost/', hosts)).toBe(true);
	expect(isAllowedUrl('http://localhost:4310/api/projects', hosts)).toBe(false);
	expect(isAllowedUrl('http://localhost:25/', hosts)).toBe(false);
});

test('a check is told what the app announced during the steps, and each action in the browser is reported', async () => {
	const actions: string[] = [];
	let task = '';
	const { client } = scripted([
		() => [{ name: 'read_page', input: {} }],
		(tree) => [
			{ name: 'form_input', input: { target: { type: 'ref', ref: refOf(tree, /textbox "Item"/) }, value: 'eggs' } },
			{ name: 'left_click', input: { target: { type: 'ref', ref: refOf(tree, /button "Add"/) } } },
		],
		() => [{ name: 'report_step', browser: false, input: { ok: true, note: 'Added eggs.' } }],
		(_results, params) => {
			task = String(params.messages[0]?.content);
			return [{ name: 'report_check', browser: false, input: { passed: true, evidence: 'It said so.' } }];
		},
	]);
	const executor = new ClaudeExecutor({
		models: { steps: 'steps-model', checks: 'checks-model' },
		client,
		onAction: (action) => actions.push(action),
	});
	try {
		await executor.open({ baseUrl, signal: controller().signal });
		await executor.act({ id: 'add', do: 'Add eggs to the list' });
		await executor.check({ id: 'said', expect: 'A message says the item was added' });
	} finally {
		await executor.close();
	}
	// gone from the page before the check, and still known to it
	expect(task).toContain('during step "add": "Added eggs"');
	expect(actions.map((action) => action.split(' ')[0])).toEqual(['read_page', 'form_input', 'left_click']);
	expect(actions[1]).toContain('eggs');
});

test('a step is told which files it may upload, and a run without the folder is offered no upload', async () => {
	const dir = mkdtempSync(join(tmpdir(), 'qa-gard-uploads-'));
	mkdirSync(join(dir, 'images'));
	writeFileSync(join(dir, 'invoice.pdf'), 'pdf');
	writeFileSync(join(dir, 'images', 'logo.png'), 'png');
	const asked: { task: string; upload: boolean }[] = [];
	const model = (): ModelClient => ({
		create: async (params) => {
			const first = params.messages[0]?.content;
			const tools = JSON.stringify(params.tools);
			asked.push({
				task: typeof first === 'string' ? first : JSON.stringify(first),
				// uploads are off unless the tool's configs switch them on
				upload: /"file_upload":\{"enabled":true/.test(tools),
			});
			return {
				content: [
					{ type: 'tool_use', id: 'call', name: 'report_step', input: { ok: true, note: 'Done.' } },
				] as Anthropic.Beta.BetaMessage['content'],
				usage: { input_tokens: 1, output_tokens: 1 } as Anthropic.Beta.BetaMessage['usage'],
			};
		},
	});
	const models = { steps: 's', checks: 'c' };
	for (const uploads of [dir, join(dir, 'missing'), undefined]) {
		const executor = new ClaudeExecutor({ models, client: model(), ...(uploads ? { uploads } : {}) });
		try {
			await executor.open({ baseUrl, signal: controller().signal });
			await executor.act({ id: 'attach', do: 'Attach the invoice' });
		} finally {
			await executor.close();
		}
	}
	expect(asked[0]?.task).toContain('"images/logo.png", "invoice.pdf"');
	expect(asked[0]?.task).not.toContain(dir);
	expect(asked[0]?.upload).toBe(true);
	for (const without of asked.slice(1)) {
		expect(without.task).not.toContain('file_upload');
		expect(without.upload).toBe(false);
	}
});
