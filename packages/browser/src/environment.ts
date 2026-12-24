import { setTimeout as sleep } from 'node:timers/promises';
import { type Fault, message, type OracleResult } from '@qa-gard/core';
import type { BrowserContext, Page } from 'playwright';

const pathOf = (url: string) => {
	try {
		const { pathname, search } = new URL(url);
		return pathname + search;
	} catch {
		return url;
	}
};

/**
 * What a run does to the browser's surroundings and what it notices there, apart from the
 * model: the faults of a break attempt (a slow network, failing requests, no network), and
 * the generic oracles (a 5xx answer, an uncaught error, a blank page, an endless spinner).
 */
export class Environment {
	#context: BrowserContext;
	#page: Page;
	#faults: Fault[];
	#active: Fault[] = [];
	#serverErrors: string[] = [];
	#pageErrors: string[] = [];

	private constructor(context: BrowserContext, page: Page, faults: Fault[]) {
		this.#context = context;
		this.#page = page;
		this.#faults = faults;
	}

	static async create(context: BrowserContext, page: Page, faults: Fault[] = []) {
		const environment = new Environment(context, page, faults);
		page.on('response', (response) => {
			if (response.status() >= 500) {
				environment.#serverErrors.push(`${response.status()} ${response.request().method()} ${pathOf(response.url())}`);
			}
		});
		page.on('pageerror', (error) => environment.#pageErrors.push(error.message.split('\n')[0] ?? ''));
		if (faults.length) {
			// registered after the driver's own route, so it is asked first; what it lets through falls back to that one
			await context.route('**/*', async (route) => {
				const request = route.request();
				const slow = environment.#active.find((fault) => fault.kind === 'slow');
				if (slow?.kind === 'slow') await sleep(slow.ms);
				const failing = environment.#active.some(
					(fault) =>
						fault.kind === 'fail' && (fault.url ? request.url().includes(fault.url) : !request.isNavigationRequest()),
				);
				return failing ? route.abort('failed') : route.fallback();
			});
		}
		await environment.at(null);
		return environment;
	}

	/** Switches on the faults that start at this step; `null` is the start of the run. */
	async at(stepId: string | null) {
		for (const fault of this.#faults) {
			if ((fault.from ?? null) !== stepId || this.#active.includes(fault)) continue;
			this.#active.push(fault);
			if (fault.kind === 'offline') await this.#context.setOffline(true);
		}
	}

	/** What is wrong with the network at this moment, in words for the model. Empty when nothing is. */
	describe() {
		return this.#active.map((fault) =>
			fault.kind === 'slow'
				? `every request is delayed by ${fault.ms} ms`
				: fault.kind === 'offline'
					? 'the browser has no network'
					: fault.url
						? `requests to addresses containing "${fault.url}" fail`
						: 'every request except page loads fails',
		);
	}

	/** Ends every fault: the checks look at what the app made of it, with the network back. */
	async lift() {
		if (this.#active.some((fault) => fault.kind === 'offline')) await this.#context.setOffline(false).catch(() => {});
		this.#active = [];
		this.#faults = [];
	}

	/** The server errors and uncaught page errors seen so far, one per line. */
	seen() {
		return [...this.#serverErrors, ...this.#pageErrors.map((error) => `Uncaught: ${error}`)];
	}

	/** What the generic oracles saw in this run. */
	async oracles(): Promise<OracleResult[]> {
		const few = (lines: string[]) => [...new Set(lines)].slice(0, 5).join('; ');
		const results: OracleResult[] = [
			{
				id: 'no-server-error',
				passed: this.#serverErrors.length === 0,
				evidence: this.#serverErrors.length
					? message('oracle_server_error', { count: this.#serverErrors.length, detail: few(this.#serverErrors) })
					: message('oracle_ok'),
			},
			{
				id: 'no-page-error',
				passed: this.#pageErrors.length === 0,
				evidence: this.#pageErrors.length
					? message('oracle_page_error', { count: this.#pageErrors.length, detail: few(this.#pageErrors) })
					: message('oracle_ok'),
			},
		];
		try {
			const blank = await this.#page.evaluate(
				() =>
					// biome-ignore lint/performance/useDomNodeTextContent: innerText leaves out what the page hides, and the text of scripts
					!document.body?.innerText.trim() && !document.querySelector('img, svg, canvas, video, input, button, iframe'),
			);
			results.push({
				id: 'no-blank-page',
				passed: !blank,
				evidence: blank ? message('oracle_blank_page', { url: pathOf(this.#page.url()) }) : message('oracle_ok'),
			});
			// something that says "busy" may be finishing: it is endless only if it is still there after a while
			let busy = true;
			for (let waited = 0; busy && waited <= 5000; waited += 500) {
				busy = await this.#page.evaluate(() =>
					[...document.querySelectorAll('[aria-busy="true"], [role="progressbar"]')].some((element) => {
						const box = element.getBoundingClientRect();
						return box.width > 0 && box.height > 0 && getComputedStyle(element).visibility !== 'hidden';
					}),
				);
				if (busy && waited < 5000) await sleep(500);
			}
			results.push({
				id: 'no-endless-spinner',
				passed: !busy,
				evidence: busy ? message('oracle_endless_spinner', { url: pathOf(this.#page.url()) }) : message('oracle_ok'),
			});
		} catch {
			// the page is gone (the run was stopped): what was seen until then still counts
		}
		return results;
	}
}
