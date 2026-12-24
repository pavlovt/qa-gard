import { parseFlow, type TaskContext } from '@qa-gard/core';
import { type Browser, chromium } from 'playwright';
import { afterEach, expect, test, vi } from 'vitest';
import type { ModelClient } from './conversation.js';
import { ClaudeExecutor } from './executor.js';
import { exploreApp } from './explore.js';
import { huntFlow } from './hunt.js';

const baseUrl = 'http://127.0.0.1:9';
const client: ModelClient = { create: () => Promise.reject(new Error('The model must not be asked')) };
const flow = parseFlow('id: a\ntitle: A\ngoal: a\nsteps: [{ id: one, do: x }]\nchecks: [{ id: two, expect: y }]\n');
const task = (signal: AbortSignal): TaskContext => ({ signal, emit: () => {}, checkpoint: async () => {} });

const jobs: [string, (signal: AbortSignal) => Promise<unknown>][] = [
	[
		'run',
		async (signal) => {
			const executor = new ClaudeExecutor({ models: { steps: 'm', checks: 'm' }, client });
			const opening = executor.open({ baseUrl, signal });
			// as the runner does it: the stop closes the executor, and does not wait for `open`
			signal.addEventListener('abort', () => void executor.close(), { once: true });
			await opening;
		},
	],
	['exploration', (signal) => exploreApp({ baseUrl, facts: [], flowIds: [], model: 'm', client }, task(signal))],
	['hunt', (signal) => huntFlow({ baseUrl, flow, facts: [], existing: [], model: 'm', client }, task(signal))],
];

afterEach(() => vi.restoreAllMocks());

test.each(jobs)('stopping the %s while Chromium starts leaves no Chromium behind', async (_name, start) => {
	const stop = new AbortController();
	const launch = chromium.launch.bind(chromium);
	const started: Browser[] = [];
	const pages = vi.fn();
	vi.spyOn(chromium, 'launch').mockImplementation(async (options) => {
		const browser = await launch(options);
		started.push(browser);
		vi.spyOn(browser, 'newContext').mockImplementation(async () => {
			pages();
			throw new Error('It goes on after the stop');
		});
		// it is up, and nobody has been given it yet
		stop.abort();
		return browser;
	});
	try {
		await expect(start(stop.signal)).rejects.toThrow('abort');
		expect(started).toHaveLength(1);
		expect(pages).not.toHaveBeenCalled();
		expect(started[0]?.isConnected()).toBe(false);
	} finally {
		await Promise.all(started.map((browser) => browser.close()));
	}
});
