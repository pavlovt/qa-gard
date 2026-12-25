import { setTimeout as sleep } from 'node:timers/promises';
import { type Fault, message, type OracleResult } from '@qa-gard/core';
import type { BrowserContext, Page } from 'playwright';
import { watchAnnouncements } from './announced.js';

const pathOf = (url: string) => {
	try {
		const { pathname, search } = new URL(url);
		return pathname + search;
	} catch {
		return url;
	}
};

/** How many announcements are kept of one step. */
const announcedPerStep = 20;

/**
 * What a run does to the browser's surroundings and what it notices there, apart from the
 * model: the faults of a break attempt (a slow network, failing requests, no network), and
 * the generic oracles (a 5xx answer, an uncaught error, a blank page, an endless spinner). It
 * also keeps what the app announced during each step, as such a message may close by itself.
 */
export class Environment {
	#context: BrowserContext;
	/** The tab the user is on: a run may open a second one. */
	#current: () => Page;
	#faults: Fault[];
	#active: Fault[] = [];
	#serverErrors: string[] = [];
	#pageErrors: string[] = [];
	/** The step that is running: null before the first one, and what the app says then is not the test's. */
	#step: string | null = null;
	#announced: { step: string; text: string }[] = [];
	/** On a phone: how wide the screen is. Null where a page may be wider than the window. */
	#screenWidth: number | null;
	/** The pages that were wider than the screen, by their path. */
	#tooWide = new Map<string, string>();

	private constructor(context: BrowserContext, page: () => Page, faults: Fault[], screenWidth: number | null) {
		this.#context = context;
		this.#current = page;
		this.#faults = faults;
		this.#screenWidth = screenWidth;
	}

	get #page() {
		return this.#current();
	}

	/**
	 * `page`: the tab the user is on at the moment it is asked. `screenWidth`: of a phone, to
	 * notice the pages that do not fit it. What goes wrong is noticed in every tab.
	 */
	static async create(
		context: BrowserContext,
		page: () => Page,
		faults: Fault[] = [],
		screenWidth: number | null = null,
	) {
		const environment = new Environment(context, page, faults, screenWidth);
		context.on('response', (response) => {
			if (response.status() >= 500) {
				environment.#serverErrors.push(`${response.status()} ${response.request().method()} ${pathOf(response.url())}`);
			}
		});
		context.on('weberror', (seen) => environment.#pageErrors.push(seen.error().message.split('\n')[0] ?? ''));
		// the app under test can call this with anything: what it keeps is bounded, and read as the page's words
		await context.exposeBinding('__qaGardAnnounced', (_source, text: unknown) => {
			if (environment.#step !== null && typeof text === 'string') environment.#keep(environment.#step, text);
		});
		await context.addInitScript(watchAnnouncements, '__qaGardAnnounced');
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
				try {
					return await (failing ? route.abort('failed') : route.fallback());
				} catch {
					// the page or the browser closed while the request waited
				}
			});
		}
		await environment.at(null);
		return environment;
	}

	/**
	 * Keeps what was announced during a step. A counter or a progress line would push out the
	 * message that matters, so a text that only differs in its numbers from the one before
	 * takes its place, and each step has a limit of its own.
	 */
	#keep(step: string, said: string) {
		const text = said.slice(0, 300);
		const ofStep = this.#announced.filter((seen) => seen.step === step);
		if (ofStep.some((seen) => seen.text === text)) return;
		const shape = (words: string) => words.replace(/\d+/g, '0');
		const last = ofStep.at(-1);
		if (last && shape(last.text) === shape(text)) {
			last.text = text;
			return;
		}
		this.#announced.push({ step, text });
		const oldest = ofStep.length >= announcedPerStep ? ofStep[0] : undefined;
		if (oldest) this.#announced.splice(this.#announced.indexOf(oldest), 1);
	}

	/** Switches on the faults that start at this step; `null` is the start of the run. */
	async at(stepId: string | null) {
		this.#step = stepId;
		for (const fault of this.#faults) {
			if ((fault.from ?? null) !== stepId || this.#active.includes(fault)) continue;
			this.#active.push(fault);
			if (fault.kind === 'offline') await this.#context.setOffline(true);
			// the page stays as it is: the app finds out with the next request, as it does when a session runs out
			if (fault.kind === 'signed-out') {
				await this.#context.clearCookies();
				// an app that keeps its session in the page's storage is signed out there
				for (const page of this.#context.pages()) {
					await page
						.evaluate(() => {
							localStorage.clear();
							sessionStorage.clear();
						})
						.catch(() => {});
				}
			}
		}
	}

	/** What is wrong with the network at this moment, in words for the model. Empty when nothing is. */
	describe() {
		return this.#active.map((fault) =>
			fault.kind === 'slow'
				? `every request is delayed by ${fault.ms} ms`
				: fault.kind === 'offline'
					? 'the browser has no network'
					: fault.kind === 'signed-out'
						? 'the session has ended: the cookies of the browser and what the page stored were removed just before this step, and the page still shows what it showed'
						: fault.url
							? `requests to addresses containing "${fault.url}" fail`
							: 'every request except page loads fails',
		);
	}

	/** Ends every fault: the checks look at what the app made of it, with the network back. */
	async lift() {
		// the steps are over: what the app says while it is checked, or as the network returns, is not theirs
		this.#step = null;
		if (this.#active.some((fault) => fault.kind === 'offline')) await this.#context.setOffline(false).catch(() => {});
		this.#active = [];
		this.#faults = [];
	}

	/**
	 * On a phone, notes whether the page as it stands is wider than the screen: then it has to
	 * be dragged sideways to be read, or the browser shrinks it until nothing can be. Called
	 * after every step, since the next step may leave the page.
	 */
	async look() {
		const screen = this.#screenWidth;
		if (screen === null) return;
		try {
			const path = pathOf(this.#page.url());
			if (this.#tooWide.has(path)) return;
			const found = await this.#page.evaluate((screen) => {
				const page = document.scrollingElement ?? document.documentElement;
				// a browser on a phone zooms out to show all of a page that is too wide: its window grows with it
				const width = Math.max(page.scrollWidth, window.innerWidth);
				if (width <= screen + 1) return null;
				let worst: Element | null = null;
				let right = screen + 1;
				for (const element of [...document.querySelectorAll('body *')].slice(0, 5000)) {
					const box = element.getBoundingClientRect();
					if (box.width > 0 && box.height > 0 && box.right + window.scrollX > right) {
						right = box.right + window.scrollX;
						worst = element;
					}
				}
				const name = worst
					? `<${worst.tagName.toLowerCase()}${worst.id ? ` id="${worst.id}"` : ''}> ${JSON.stringify((worst.textContent ?? '').trim().replace(/\s+/g, ' ').slice(0, 60))}`
					: '';
				return { width, name };
			}, screen);
			if (found) {
				this.#tooWide.set(path, `${path} is ${found.width}px wide${found.name ? `, to the end of ${found.name}` : ''}`);
			}
		} catch {
			// the page is on its way somewhere else: the next look sees where
		}
	}

	/** What the app announced during the steps, in order. */
	announced() {
		return this.#announced.map((seen) => `during step "${seen.step}": ${JSON.stringify(seen.text)}`);
	}

	/** The server errors and uncaught page errors seen so far, one per line. */
	seen() {
		// An app that fails in a timer says the same thing thousands of times, and every answer
		// stays in the conversation: each line once, with how often, and no more than the last fifty.
		const counts = new Map<string, number>();
		for (const line of [...this.#serverErrors, ...this.#pageErrors.map((error) => `Uncaught: ${error}`)]) {
			const short = line.slice(0, 300);
			counts.set(short, (counts.get(short) ?? 0) + 1);
		}
		const lines = [...counts].map(([line, count]) => (count > 1 ? `${line} (${count} times)` : line));
		const most = 50;
		return lines.length > most ? [`(${lines.length - most} earlier kinds left out)`, ...lines.slice(-most)] : lines;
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
		if (this.#screenWidth !== null) {
			await this.look();
			const wide = [...this.#tooWide.values()];
			results.push({
				id: 'no-sideways-scroll',
				passed: wide.length === 0,
				evidence: wide.length
					? message('oracle_sideways_scroll', { screen: this.#screenWidth, detail: few(wide) })
					: message('oracle_ok'),
			});
		}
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
