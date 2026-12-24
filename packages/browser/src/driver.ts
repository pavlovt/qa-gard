import {
	BetaAbstractBrowserToolset20260801,
	type BetaBrowserNavigateResult,
	type BetaBrowserState,
	type BetaBrowserToolsetOptions,
	type BetaScreenshotResult,
	type BetaToolsetCallContext,
	type BetaURLContext,
	ToolError,
} from '@anthropic-ai/sdk/helpers/beta/toolsets';
import type {
	BetaBrowserClickTarget,
	BetaBrowserDoubleClickInput,
	BetaBrowserFindInput,
	BetaBrowserFormInputInput,
	BetaBrowserGetPageTextInput,
	BetaBrowserHoverInput,
	BetaBrowserKeyInput,
	BetaBrowserLeftClickInput,
	BetaBrowserNavigateInput,
	BetaBrowserReadPageInput,
	BetaBrowserScreenshotInput,
	BetaBrowserScrollInput,
	BetaBrowserScrollToInput,
	BetaBrowserTypeInput,
	BetaBrowserWaitInput,
} from '@anthropic-ai/sdk/resources/beta';
import { type Device, screens } from '@qa-gard/core';
import type { BrowserContext, ElementHandle, Page } from 'playwright';
import { elementOf, hideChangedFields, pageText, rememberFields, snapshot } from './page-script.js';

/** The one tab the driver has. Opening more is not offered to the model. */
const TAB = 'tab-1';
/** What a screenshot and a click coordinate are measured in, on a desktop. */
export const VIEWPORT = { width: screens.desktop.width, height: screens.desktop.height };

/**
 * The browser context of a device. One pixel of a screenshot is one pixel of the page, so
 * that where the model points is where the click lands. A phone is told it is one: the page
 * honours its viewport tag, gets touch events, and reads a phone's browser name.
 */
export const contextOf = (device: Device = 'desktop') => {
	const { width, height, touch, userAgent } = screens[device];
	return {
		viewport: { width, height },
		deviceScaleFactor: 1,
		...(touch ? { isMobile: true, hasTouch: true } : {}),
		...(userAgent ? { userAgent } : {}),
	};
};
const MAX_TEXT = 20_000;

type StateChange = NonNullable<BetaBrowserState['state_changes']>[number];
type Ctx = BetaToolsetCallContext;

const SCHEME = /^[a-z][a-z0-9+.-]*:/i;
/** "localhost:4000/admin": a host and a port, which only looks like a scheme. */
const HOST_AND_PORT = /^[a-z0-9.-]+:\d+(\/|$)/i;
/** A URL as the browser will open it: Claude may leave the scheme out. */
const withScheme = (url: string) => (SCHEME.test(url) && !HOST_AND_PORT.test(url) ? url : `http://${url}`);

/**
 * Whether a URL may be opened as a page: http or https, on one of the hosts. The same rule
 * is used for what the model asks to open and for where a click or a redirect leads.
 */
export function isAllowedUrl(url: string, hosts: readonly string[]): boolean {
	if (url.toLowerCase() === 'about:blank') return true;
	// a browser reads "\" as "/" in a web URL
	const parsed = URL.parse(withScheme(url).replaceAll('\\', '/'));
	if (!parsed || (parsed.protocol !== 'http:' && parsed.protocol !== 'https:')) return false;
	return hosts.includes(parsed.host) || hosts.includes(parsed.hostname);
}

const keyNames: Record<string, string> = {
	ctrl: 'Control',
	control: 'Control',
	cmd: 'Meta',
	command: 'Meta',
	meta: 'Meta',
	win: 'Meta',
	alt: 'Alt',
	option: 'Alt',
	shift: 'Shift',
	return: 'Enter',
	enter: 'Enter',
	esc: 'Escape',
	escape: 'Escape',
	tab: 'Tab',
	space: 'Space',
	backspace: 'Backspace',
	delete: 'Delete',
	del: 'Delete',
	up: 'ArrowUp',
	down: 'ArrowDown',
	left: 'ArrowLeft',
	right: 'ArrowRight',
	pageup: 'PageUp',
	pagedown: 'PageDown',
	home: 'Home',
	end: 'End',
};
/** "ctrl+a" as Playwright names it: "Control+a". */
const chord = (text: string) =>
	text
		.split('+')
		.map((key) => keyNames[key.toLowerCase()] ?? key)
		.join('+');

type Modifier = 'Alt' | 'Control' | 'Meta' | 'Shift';
const modifiersOf = (text: string | null | undefined) =>
	(text ? chord(text).split('+') : []).filter((key): key is Modifier =>
		['Alt', 'Control', 'Meta', 'Shift'].includes(key),
	);

export type PlaywrightBrowserOptions = {
	/** The hosts the tested app lives on (`localhost:4000`). Pages on any other host are not opened. */
	allowedHosts: readonly string[];
	/** Called with every screenshot the model takes, to keep as evidence. */
	onScreenshot?: (jpeg: Buffer) => void;
	/** The screen is touched, not clicked: a click is a tap, and nothing can be hovered over. */
	touch?: boolean;
	configs?: BetaBrowserToolsetOptions['configs'];
};

/**
 * Claude's browser tool on one Playwright page. It offers the model what a tester needs to
 * use a web app in one tab: open, look, read, click, type, scroll, wait. Tabs, uploads,
 * the console, the network log and running scripts are not offered.
 */
export class PlaywrightBrowser extends BetaAbstractBrowserToolset20260801 {
	#page: Page;
	#changes: StateChange[] = [];
	#hosts: readonly string[];
	#onScreenshot: ((jpeg: Buffer) => void) | undefined;
	#touch: boolean;

	private constructor(page: Page, options: PlaywrightBrowserOptions) {
		super({
			...(options.configs ? { configs: options.configs } : {}),
			urlPolicy: (_ctx: BetaURLContext, url: string) => {
				if (!isAllowedUrl(url, options.allowedHosts)) {
					throw new ToolError(`Blocked: ${url} is not part of the tested app (${options.allowedHosts.join(', ')}).`);
				}
			},
			browserState: async () => ({
				tabs: [{ tab_id: TAB, title: await page.title().catch(() => ''), url: page.url(), active: true }],
				state_changes: this.#changes.splice(0),
			}),
		});
		this.#page = page;
		this.#hosts = options.allowedHosts;
		this.#onScreenshot = options.onScreenshot;
		this.#touch = options.touch === true;
	}

	/** Prepares a browser context for the model and opens its one page. */
	static async create(context: BrowserContext, options: PlaywrightBrowserOptions) {
		// a function passed to page.evaluate may have been compiled with esbuild's name helper
		await context.addInitScript('globalThis.__name ??= (value) => value');
		// a click, a form or a redirect must not take the page outside the tested app either
		const page = await context.newPage();
		const browser = new PlaywrightBrowser(page, options);
		await context.route('**/*', (route) => {
			const request = route.request();
			const leaving = request.isNavigationRequest() && request.frame() === page.mainFrame();
			if (leaving && !isAllowedUrl(request.url(), options.allowedHosts)) {
				browser.#changes.push({ type: 'navigation_refused' });
				return route.abort('blockedbyclient');
			}
			return route.continue();
		});
		// a native dialog would block the page until someone answers it
		page.on('dialog', (dialog) => {
			browser.#changes.push({
				type: 'dialog_dismissed',
				kind: dialog.type(),
				message: dialog.message(),
			} as StateChange);
			dialog.dismiss().catch(() => {});
		});
		// a link that opens a new tab opens in this one instead, since there is only one
		context.on('page', (opened) => {
			if (opened === page) return;
			const url = opened.url();
			opened.close().catch(() => {});
			if (url && url !== 'about:blank') page.goto(url).catch(() => {});
		});
		return browser;
	}

	get page() {
		return this.#page;
	}

	/** Whether an address is a page of the tested app. */
	allows(url: string) {
		return isAllowedUrl(url, this.#hosts);
	}

	/**
	 * Types a secret into the field that has the focus. The fields it lands in are remembered,
	 * and read to the model as dots: a code may go into six boxes, a digit in each, where no
	 * search for the code would find it.
	 */
	async typeSecret(secret: string) {
		await this.#page.evaluate(rememberFields);
		await this.#page.keyboard.type(secret);
		// the last character may have submitted the form, and the page with the fields is gone then
		await this.#page.evaluate(hideChangedFields).catch(() => {});
	}

	/** A screenshot of the viewport, as evidence; not shown to the model. */
	async capture(): Promise<Buffer> {
		return this.#page.screenshot({ type: 'jpeg', quality: 80 });
	}

	protected override async navigate(_ctx: Ctx, input: BetaBrowserNavigateInput): Promise<BetaBrowserNavigateResult> {
		const page = this.#page;
		const options = { waitUntil: 'domcontentloaded' } as const;
		const response =
			input.url === 'back'
				? await page.goBack(options)
				: input.url === 'forward'
					? await page.goForward(options)
					: input.url === 'reload'
						? await page.reload(options)
						: await page.goto(withScheme(input.url), options).catch((error) => {
								throw new ToolError(`The page could not be opened: ${firstLine(error)}`);
							});
		await this.#settle();
		const status = response?.status();
		return { url: page.url(), title: await page.title(), ...(status === undefined ? {} : { status }) };
	}

	protected override async screenshot(_ctx: Ctx, _input: BetaBrowserScreenshotInput): Promise<BetaScreenshotResult> {
		const jpeg = await this.capture();
		this.#onScreenshot?.(jpeg);
		return { data: jpeg.toString('base64'), mediaType: 'image/jpeg' };
	}

	protected override async left_click(_ctx: Ctx, input: BetaBrowserLeftClickInput) {
		await this.#click(input.target, { modifiers: modifiersOf(input.modifiers) });
	}

	protected override async double_click(_ctx: Ctx, input: BetaBrowserDoubleClickInput) {
		await this.#click(input.target, { modifiers: modifiersOf(input.modifiers), clickCount: 2 });
	}

	protected override async hover(_ctx: Ctx, input: BetaBrowserHoverInput) {
		// what only shows under a pointer cannot be reached by someone with a phone: that is a finding, not a detour
		if (this.#touch) {
			throw new ToolError(
				'This is a touch screen: there is no pointer to hover with. Tap the element if a user would. What can only be reached by hovering cannot be reached on a phone.',
			);
		}
		if (input.target.type === 'coordinate') await this.#page.mouse.move(input.target.x, input.target.y);
		else await (await this.#element(input.target.ref)).hover({ timeout: 5000 }).catch(failed('hover over'));
	}

	protected override async scroll(_ctx: Ctx, input: BetaBrowserScrollInput) {
		const notch = 100 * (input.scroll_amount ?? 3);
		const [dx, dy] = {
			up: [0, -notch],
			down: [0, notch],
			left: [-notch, 0],
			right: [notch, 0],
		}[input.scroll_direction] as [number, number];
		await this.#page.mouse.move(input.target.x, input.target.y);
		await this.#page.mouse.wheel(dx, dy);
		await this.#page.waitForTimeout(150);
	}

	protected override async scroll_to(_ctx: Ctx, input: BetaBrowserScrollToInput) {
		await (await this.#element(input.target.ref)).scrollIntoViewIfNeeded({ timeout: 5000 }).catch(failed('scroll to'));
	}

	protected override async type_(_ctx: Ctx, input: BetaBrowserTypeInput) {
		await this.#page.keyboard.type(input.text);
	}

	protected override async key(_ctx: Ctx, input: BetaBrowserKeyInput) {
		for (let i = 0; i < Math.min(input.repeat ?? 1, 50); i++) {
			for (const part of input.text.trim().split(/\s+/)) {
				await this.#page.keyboard.press(chord(part)).catch((error) => {
					throw new ToolError(`The key "${part}" could not be pressed: ${firstLine(error)}`);
				});
			}
		}
		await this.#settle();
	}

	protected override async form_input(_ctx: Ctx, input: BetaBrowserFormInputInput) {
		const element = await this.#element(input.target.ref);
		const kind = await element.evaluate((node) => {
			const field = node as HTMLInputElement;
			return node.tagName === 'SELECT'
				? 'select'
				: field.type === 'checkbox' || field.type === 'radio'
					? 'check'
					: 'text';
		});
		const timeout = { timeout: 5000 };
		if (kind === 'select') {
			const value = String(input.value);
			// by its value, or by the text the user sees
			await element
				.selectOption({ value }, timeout)
				.catch(() => element.selectOption({ label: value }, timeout).catch(failed('select in')));
		} else if (kind === 'check') {
			await element.setChecked(Boolean(input.value), timeout).catch(failed('set'));
		} else {
			await element.fill(String(input.value), timeout).catch(failed('fill in'));
		}
	}

	protected override async read_page(_ctx: Ctx, input: BetaBrowserReadPageInput) {
		const tree = await this.#page.evaluate(snapshot, { filter: input.filter, depth: input.depth, ref: input.ref });
		return cut(tree || 'The page shows nothing that can be read.');
	}

	/** Not a search by meaning: the lines of the page whose role, name or text contain the words asked for. */
	protected override async find(_ctx: Ctx, input: BetaBrowserFindInput) {
		const tree = await this.#page.evaluate(snapshot, { filter: 'all' as const });
		const words = input.query.toLowerCase().split(/\s+/).filter(Boolean);
		const lines = tree.split('\n').map((line) => line.trim());
		const all = lines.filter((line) => words.every((word) => line.toLowerCase().includes(word)));
		const any = all.length
			? all
			: lines.filter((line) => words.some((word) => word.length > 2 && line.toLowerCase().includes(word)));
		if (!any.length) return `Nothing on the page matches "${input.query}". Use read_page to see what is there.`;
		return any.slice(0, 20).join('\n') + (any.length > 20 ? `\n(${any.length - 20} more: be more specific)` : '');
	}

	protected override async get_page_text(_ctx: Ctx, _input: BetaBrowserGetPageTextInput) {
		return cut(await this.#page.evaluate(pageText));
	}

	protected override async wait(_ctx: Ctx, input: BetaBrowserWaitInput) {
		await this.#page.waitForTimeout(Math.min(Math.max(input.duration, 0), 30) * 1000);
	}

	/** Closes the page's context too. Other calls finish first. */
	override async close() {
		await super.close();
		await this.#page
			.context()
			.close()
			.catch(() => {});
	}

	async #click(target: BetaBrowserClickTarget, options: { modifiers: Modifier[]; clickCount?: number }) {
		if (this.#touch) {
			// a finger: touch events, and the click the browser makes of a tap
			for (let tap = 0; tap < (options.clickCount ?? 1); tap++) {
				if (target.type === 'coordinate') await this.#page.touchscreen.tap(target.x, target.y);
				else await (await this.#element(target.ref)).tap({ timeout: 5000 }).catch(failed('tap'));
			}
		} else if (target.type === 'coordinate') {
			for (const key of options.modifiers) await this.#page.keyboard.down(key);
			await this.#page.mouse.click(target.x, target.y, { clickCount: options.clickCount ?? 1 });
			for (const key of options.modifiers) await this.#page.keyboard.up(key);
		} else {
			const element = await this.#element(target.ref);
			await element.click({ ...options, timeout: 5000 }).catch(failed('click'));
		}
		await this.#settle();
	}

	async #element(ref: string): Promise<ElementHandle<Element>> {
		const handle = await this.#page.evaluateHandle(elementOf, ref);
		const element = handle.asElement();
		if (!element) throw new ToolError(`The reference ${ref} is no longer on the page. Read the page again.`);
		return element as ElementHandle<Element>;
	}

	/** After an action: gives a navigation or a request it started a moment to finish, without waiting for long. */
	async #settle() {
		await this.#page.waitForLoadState('domcontentloaded', { timeout: 5000 }).catch(() => {});
		await this.#page.waitForLoadState('networkidle', { timeout: 1500 }).catch(() => {});
	}
}

const firstLine = (error: unknown) => (error instanceof Error ? error.message : String(error)).split('\n')[0];

/** Turns a Playwright failure into words the model can act on. */
const failed = (action: string) => (error: unknown) => {
	throw new ToolError(`Could not ${action} the element: ${firstLine(error)}`);
};

const cut = (text: string) => (text.length > MAX_TEXT ? `${text.slice(0, MAX_TEXT)}\n(cut: the page is longer)` : text);
