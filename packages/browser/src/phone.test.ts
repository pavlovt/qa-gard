import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import type Anthropic from '@anthropic-ai/sdk';
import { afterAll, beforeAll, expect, test } from 'vitest';
import type { ModelClient } from './conversation.js';
import { ClaudeExecutor } from './executor.js';

const head = '<!doctype html><meta name="viewport" content="width=device-width, initial-scale=1"><title>Shop</title>';
/** What the page was told about the device, and what a tap on its button made of it. */
const tells = `<p id="told"></p><button id="go">Go</button><p id="got"></p><a href="/wide">Wide</a>
<script>
  told.textContent = [innerWidth, 'ontouchstart' in window, matchMedia('(pointer: coarse)').matches, /Mobile/.test(navigator.userAgent)].join(' ');
  const got = [];
  for (const type of ['touchstart', 'click']) go.addEventListener(type, () => { got.push(type); document.getElementById('got').textContent = got.join(' ') });
</script>`;
const pages: Record<string, string> = {
	'/': `${head}<h1>Shop</h1>${tells}`,
	'/wide': `${head}<h1>Prices</h1><table id="prices" style="width:900px"><tr><td>Tea</td><td>4.00</td></tr></table>`,
};

let server: Server;
let baseUrl: string;
beforeAll(async () => {
	server = createServer((request, response) =>
		response.setHeader('content-type', 'text/html').end(pages[request.url ?? '/'] ?? pages['/']),
	);
	await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
	baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
afterAll(() => server.close());

type Params = Anthropic.Beta.MessageCreateParamsNonStreaming;
type Call = { name: string; input: unknown; browser?: boolean };

const resultsOf = (params: Params) => {
	const last = params.messages.at(-1);
	if (!last || !Array.isArray(last.content)) return '';
	return last.content
		.flatMap((block) =>
			'type' in block && block.type === 'tool_result' && Array.isArray(block.content) ? block.content : [],
		)
		.map((part) => (part.type === 'text' ? part.text : `<${part.type}>`))
		.join('\n');
};

/** A model that answers from a script, and keeps what it was told. */
function scripted(turns: ((results: string) => Call[])[]) {
	const seen: string[] = [];
	const systems: string[] = [];
	let id = 0;
	const client: ModelClient = {
		create: async (params) => {
			const results = resultsOf(params);
			seen.push(results);
			systems.push(typeof params.system === 'string' ? params.system : JSON.stringify(params.system));
			const turn = turns.shift();
			if (!turn) throw new Error('The script has no more turns');
			return {
				content: turn(results).map((call) => ({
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
	return { client, seen, systems };
}

const refOf = (tree: string, pattern: RegExp) => {
	const ref = tree
		.split('\n')
		.find((line) => pattern.test(line))
		?.match(/\[(ref_\d+)\]/)?.[1];
	if (!ref) throw new Error(`No line matches ${pattern} in:\n${tree}`);
	return ref;
};
const report = (ok = true): Call[] => [{ name: 'report_step', input: { ok, note: 'done' }, browser: false }];
const models = { steps: 'steps-model', checks: 'checks-model' };
const signal = () => new AbortController().signal;

test('on a phone the page is told it is on one, and a click is a tap', async () => {
	const { client, seen, systems } = scripted([
		() => [{ name: 'read_page', input: { filter: 'all' } }],
		(tree) => [{ name: 'left_click', input: { target: { type: 'ref', ref: refOf(tree, /button.*Go/) } } }],
		() => [{ name: 'hover', input: { target: { type: 'coordinate', x: 20, y: 20 } } }],
		() => [{ name: 'get_page_text', input: {} }],
		() => report(),
	]);
	const executor = new ClaudeExecutor({ models, client });
	await executor.open({ baseUrl, signal: signal(), device: 'phone' });
	try {
		await executor.act({ id: 'go', do: 'Press Go' });
		expect(systems[0]).toContain('The viewport is 390x844');
		expect(systems[0]).toContain('The browser is a phone');
		// nothing can be hovered over with a finger, and the model is told so in place of a pointer that moves
		expect(seen[3]).toContain('touch screen');
		const text = seen[4] as string;
		expect(text).toContain('390 true true true');
		expect(text).toContain('touchstart click');
		expect((await executor.oracles()).find((oracle) => oracle.id === 'no-sideways-scroll')).toMatchObject({
			passed: true,
		});
	} finally {
		await executor.close();
	}
});

test('a page wider than the phone is noticed, also when a later step leaves it', async () => {
	const { client } = scripted([
		() => [{ name: 'navigate', input: { url: `${baseUrl}/wide` } }],
		() => report(),
		() => [{ name: 'navigate', input: { url: baseUrl } }],
		() => report(),
	]);
	const executor = new ClaudeExecutor({ models, client });
	await executor.open({ baseUrl, signal: signal(), device: 'phone' });
	try {
		await executor.act({ id: 'prices', do: 'Open the prices' });
		await executor.act({ id: 'back', do: 'Go back to the shop' });
		const oracle = (await executor.oracles()).find((found) => found.id === 'no-sideways-scroll');
		expect(oracle).toMatchObject({
			passed: false,
			evidence: { code: 'oracle_sideways_scroll', params: { screen: 390 } },
		});
		const detail = JSON.stringify(oracle?.evidence);
		expect(detail).toContain('/wide is 9');
		expect(detail).toContain('id=\\"prices\\"');
	} finally {
		await executor.close();
	}
});

test('on a desktop nothing is said about the width, and the page is not told it is a phone', async () => {
	const { client, seen, systems } = scripted([() => [{ name: 'get_page_text', input: {} }], () => report()]);
	const executor = new ClaudeExecutor({ models, client });
	await executor.open({ baseUrl, signal: signal() });
	try {
		await executor.act({ id: 'look', do: 'Look at the shop' });
		expect(systems[0]).toContain('The viewport is 1280x800');
		expect(systems[0]).not.toContain('phone');
		expect(seen[1]).toContain('1280 false false false');
		expect((await executor.oracles()).map((oracle) => oracle.id)).not.toContain('no-sideways-scroll');
	} finally {
		await executor.close();
	}
});
