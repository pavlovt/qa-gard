import { realpathSync, statSync } from 'node:fs';
import { isAbsolute, relative, resolve } from 'node:path';
import {
	BetaAbstractBrowserToolset20260801,
	type BetaBrowserNavigateResult,
	type BetaFilePolicy,
	type BetaBrowserState,
	type BetaBrowserToolsetOptions,
	type BetaScreenshotResult,
	type BetaToolsetCallContext,
	type BetaURLContext,
	ToolError,
} from '@anthropic-ai/sdk/helpers/beta/toolsets';
import type {
	BetaBrowserClickTarget,
	BetaBrowserCloseTabInput,
	BetaBrowserDoubleClickInput,
	BetaBrowserFileUploadInput,
	BetaBrowserFindInput,
	BetaBrowserFormInputInput,
	BetaBrowserGetPageTextInput,
	BetaBrowserHoverInput,
	BetaBrowserKeyInput,
	BetaBrowserLeftClickInput,
	BetaBrowserListTabsInput,
	BetaBrowserNavigateInput,
	BetaBrowserNewTabInput,
	BetaBrowserReadPageInput,
	BetaBrowserScreenshotInput,
	BetaBrowserScrollInput,
	BetaBrowserScrollToInput,
	BetaBrowserStateTabEntry,
	BetaBrowserSwitchTabInput,
	BetaBrowserTypeInput,
	BetaBrowserWaitInput,
} from '@anthropic-ai/sdk/resources/beta';
import { type BrowserSettings, CodedError, type Device, screens } from '@qa-gard/core';
import type { BrowserContext, ElementHandle, Page, Request } from 'playwright';
import { elementOf, hideChangedFields, pageText, rememberFields, snapshot } from './page-script.js';

/** How many tabs a run may have open at once: enough for a second window on the same thing. */
export const MAX_TABS = 4;
/** What a screenshot and a click coordinate are measured in, on a desktop. */
export const VIEWPORT = { width: screens.desktop.width, height: screens.desktop.height };

/**
 * The browser context of a device. One pixel of a screenshot is one pixel of the page, so
 * that where the model points is where the click lands. A phone is told it is one: the page
 * honours its viewport tag, gets touch events, and reads a phone's browser name.
 */
export const contextOf = (device: Device = 'desktop', settings?: Partial<BrowserSettings>) => {
	const { width, height, touch, userAgent } = screens[device];
	return {
		viewport: { width, height },
		deviceScaleFactor: 1,
		// What a service worker answers is not asked of the routes of a run: a fault would not
		// reach it, and an old copy from its cache would be tested in place of the app.
		serviceWorkers: 'block' as const,
		...(settings?.ignoreHTTPSErrors ? { ignoreHTTPSErrors: true } : {}),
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
 * A host is a name with its port, as `URL.host` gives it: `localhost:4000`, or `localhost`
 * for the port the scheme has by itself. Another port of the same name is another app.
 */
export function isAllowedUrl(url: string, hosts: readonly string[]): boolean {
	if (url.toLowerCase() === 'about:blank') return true;
	// a browser reads "\" as "/" in a web URL
	const parsed = URL.parse(withScheme(url).replaceAll('\\', '/'));
	if (!parsed || (parsed.protocol !== 'http:' && parsed.protocol !== 'https:')) return false;
	return hosts.some((host) => host.toLowerCase() === parsed.host);
}

/**
 * Whether a tab stands on a web page outside those hosts. Unlike `isAllowedUrl` this is asked
 * of where a tab is, not of where it may go: the browser's own pages (a blank one, the one it
 * shows for an address that was refused) are nobody else's.
 */
export function isOutside(url: string, hosts: readonly string[]): boolean {
	const parsed = URL.parse(url);
	if (!parsed || (parsed.protocol !== 'http:' && parsed.protocol !== 'https:')) return false;
	return !hosts.some((host) => host.toLowerCase() === parsed.host);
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

/**
 * Which files the model may put into a file field: those of one folder, named by their path
 * in it. The model never learns where the folder is, and nothing outside it can be named: not
 * with "..", not with a whole path, not through a link that leads out of the folder.
 */
export function uploadPolicy(dir: string): BetaFilePolicy {
	const refuse = (name: string): never => {
		throw new ToolError(`There is no file "${name}" to upload. Use one of the file names you were given.`);
	};
	return {
		resolveUploadPaths: (_ctx, names) =>
			names.map((name) => {
				if (isAbsolute(name) || name.split(/[\\/]/).includes('..')) return refuse(name);
				try {
					const root = realpathSync(dir);
					const file = realpathSync(resolve(root, name));
					const inside = relative(root, file);
					const within = inside && !inside.startsWith('..') && !isAbsolute(inside);
					return within && statSync(file).isFile() ? file : refuse(name);
				} catch {
					return refuse(name);
				}
			}),
		resolveUploadDocuments: () => {
			throw new ToolError('Files are uploaded by their name, with "paths".');
		},
		isPathVisible: () => false,
	};
}

export type PlaywrightBrowserOptions = {
	/** The hosts the tested app lives on (`localhost:4000`). Pages on any other host are not opened. */
	allowedHosts: readonly string[];
	/** Called with every screenshot the model takes, to keep as evidence. */
	onScreenshot?: (jpeg: Buffer) => void;
	/** The screen is touched, not clicked: a click is a tap, and nothing can be hovered over. */
	touch?: boolean;
	/** A folder whose files the model may upload, by their name. Without it there are no uploads. */
	uploads?: string;
	/** What is answered to a dialog of the browser itself. Dismissed by default. */
	dialogs?: BrowserSettings['dialogs'];
	configs?: BetaBrowserToolsetOptions['configs'];
};

/**
 * Claude's browser tool on a Playwright browser context. It offers the model what a tester
 * needs to use a web app: open, look, read, click, type, scroll, wait, a few tabs, and, when
 * the caller names a folder of files, uploads from it. The console, the network log and
 * running scripts are not offered.
 */
export class PlaywrightBrowser extends BetaAbstractBrowserToolset20260801 {
	#context: BrowserContext;
	/** The open tabs by the id the model knows them by, in the order they were opened. */
	#tabs = new Map<string, Page>();
	#active = '';
	#opened = 0;
	/** While the driver opens a tab itself: it is not one the app opened. */
	#opening = false;
	#changes: StateChange[] = [];
	/** The dialogs that were said OK to since the model was last told. */
	#accepted: { kind: string; message: string }[] = [];
	#hosts: readonly string[];
	#dialogs: BrowserSettings['dialogs'];
	#onScreenshot: ((jpeg: Buffer) => void) | undefined;
	#touch: boolean;

	private constructor(context: BrowserContext, options: PlaywrightBrowserOptions) {
		super({
			...(options.configs || options.uploads
				? { configs: { ...(options.uploads ? { file_upload: { enabled: true } } : {}), ...options.configs } }
				: {}),
			// an upload is confined by the file policy, and nobody is there to ask: only what is not offered is declined
			...(options.uploads
				? { filePolicy: uploadPolicy(options.uploads), confirm: (ctx) => ctx.member !== 'javascript_exec' }
				: {}),
			urlPolicy: (_ctx: BetaURLContext, url: string) => {
				if (!isAllowedUrl(url, options.allowedHosts)) {
					throw new ToolError(`Blocked: ${url} is not part of the tested app (${options.allowedHosts.join(', ')}).`);
				}
			},
			browserState: async () => ({ tabs: await this.#inventory(), state_changes: this.#changes.splice(0) }),
		});
		this.#context = context;
		this.#hosts = options.allowedHosts;
		this.#dialogs = options.dialogs ?? 'dismiss';
		this.#onScreenshot = options.onScreenshot;
		this.#touch = options.touch === true;
	}

	/** Prepares a browser context for the model and opens its first tab. */
	static async create(context: BrowserContext, options: PlaywrightBrowserOptions) {
		// a function passed to page.evaluate may have been compiled with esbuild's name helper
		await context.addInitScript('globalThis.__name ??= (value) => value');
		const browser = new PlaywrightBrowser(context, options);
		// a click or a form must not take a tab outside the tested app either. A redirect is not
		// seen here: the browser follows it without asking again, so `#adopt` watches where a tab lands.
		await context.route('**/*', async (route) => {
			const request = route.request();
			const leaving = request.isNavigationRequest() && topLevel(request);
			const refused = leaving && !isAllowedUrl(request.url(), options.allowedHosts);
			if (refused) browser.#changes.push({ type: 'navigation_refused' });
			try {
				await (refused ? route.abort('blockedbyclient') : route.continue());
			} catch {
				// the page or the browser closed while the request waited: nobody is left to answer
			}
		});
		// a link or a script of the app that opens a tab: the user is looking at that tab then
		context.on('page', (opened) => {
			if (browser.#opening) return;
			if (browser.#tabs.size >= MAX_TABS) {
				opened.close().catch(() => {});
				return;
			}
			const id = browser.#adopt(opened);
			browser.#active = id;
			browser.#changes.push({ type: 'tab_opened', tab_id: id });
		});
		await browser.#open();
		return browser;
	}

	/** The tab the user is looking at. */
	get page() {
		return this.#tab(null);
	}

	/** Opens a tab of the driver's own and turns to it. */
	async #open() {
		this.#opening = true;
		try {
			const id = this.#adopt(await this.#context.newPage());
			this.#active = id;
			return id;
		} finally {
			this.#opening = false;
		}
	}

	/** The answer to a call, with the dialogs that were accepted meanwhile: the model has to know what it confirmed. */
	override async toolResult(...args: Parameters<BetaAbstractBrowserToolset20260801['toolResult']>) {
		const result = await super.toolResult(...args);
		// a page can open dialogs in a loop
		const accepted = this.#accepted.splice(0);
		const lines = accepted.slice(0, 3).map(({ kind, message }) => {
			const said = message.replace(/\s+/g, ' ').trim();
			const shown = said.length > 200 ? `${said.slice(0, 200)}…` : said;
			return `A ${kind.replace(/[^a-z]/gi, '').slice(0, 20) || 'browser'} dialog${shown ? ` ${JSON.stringify(shown)}` : ''} was answered with OK.`;
		});
		if (accepted.length > 3) lines.push(`${accepted.length - 3} more dialogs were answered with OK.`);
		if (lines.length && Array.isArray(result.content)) {
			// before the state of the browser, which closes an answer
			const state = result.content.findIndex((block) => (block as { type: string }).type === 'browser_state');
			const blocks = lines.map((text) => ({ type: 'text' as const, text }));
			result.content.splice(state < 0 ? result.content.length : state, 0, ...(blocks as never[]));
		}
		return result;
	}

	#adopt(page: Page) {
		const id = `tab-${++this.#opened}`;
		this.#tabs.set(id, page);
		// a native dialog would block the page until someone answers it
		page.on('dialog', (dialog) => {
			const accept = this.#dialogs === 'accept';
			// the toolset has words only for a dialog that was dismissed: an accepted one is said here
			if (accept) this.#accepted.push({ kind: dialog.type(), message: dialog.message() });
			else {
				this.#changes.push({
					type: 'dialog_dismissed',
					kind: dialog.type(),
					message: dialog.message(),
				} as StateChange);
			}
			// a prompt is answered with what it suggests: nobody is there to type
			(accept ? dialog.accept(dialog.type() === 'prompt' ? dialog.defaultValue() : undefined) : dialog.dismiss()).catch(
				() => {},
			);
		});
		// A redirect of an allowed address is followed by the browser without another request to
		// refuse: the tab is taken back as soon as it lands outside the tested app.
		page.on('framenavigated', (frame) => {
			if (frame !== page.mainFrame() || !isOutside(frame.url(), this.#hosts)) return;
			this.#changes.push({ type: 'navigation_refused' });
			page.goto('about:blank').catch(() => {});
		});
		// a tab the app closed itself: the user is back on the one opened before it
		page.on('close', () => {
			this.#tabs.delete(id);
			if (this.#active === id) this.#active = [...this.#tabs.keys()].at(-1) ?? '';
		});
		return id;
	}

	/**
	 * The page of a tab the model named, or of the one it is on, for the model to read or act
	 * on. Never one outside the tested app: in the moment before such a tab is taken back,
	 * nothing of it is read and nothing is done there.
	 */
	#on(tab: string | null | undefined): Page {
		const page = this.#tab(tab);
		if (isOutside(page.url(), this.#hosts)) {
			throw new ToolError(
				`Blocked: this tab was sent to ${URL.parse(page.url())?.host ?? 'another site'}, which is not part of the tested app (${this.#hosts.join(', ')}). It is being taken back to an empty page.`,
			);
		}
		return page;
	}

	#tab(tab: string | null | undefined): Page {
		const page = this.#tabs.get(tab ?? this.#active);
		if (!page) {
			throw new ToolError(
				tab ? `There is no tab ${tab}. Use list_tabs to see the open ones.` : 'No tab is open. Open one with new_tab.',
			);
		}
		return page;
	}

	async #entry(id: string, page: Page): Promise<BetaBrowserStateTabEntry> {
		return { tab_id: id, title: await page.title().catch(() => ''), url: page.url(), active: id === this.#active };
	}

	#inventory() {
		return Promise.all([...this.#tabs].map(([id, page]) => this.#entry(id, page)));
	}

	/** Opens the tested app in the tab the user is on. Its address is the config's, and is still not taken on trust. */
	async openApp(baseUrl: string) {
		if (!this.allows(baseUrl)) {
			throw new CodedError('app_unreachable', { url: baseUrl, detail: 'Only an http or https address is opened' });
		}
		await this.page.goto(baseUrl, { waitUntil: 'domcontentloaded' }).catch((error) => {
			throw new CodedError('app_unreachable', { url: baseUrl, detail: String(error.message).split('\n')[0] ?? '' });
		});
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
		const page = this.page;
		await page.evaluate(rememberFields);
		await page.keyboard.type(secret);
		// the last character may have submitted the form, and the page with the fields is gone then
		await page.evaluate(hideChangedFields).catch(() => {});
	}

	/** A screenshot of the viewport, as evidence; not shown to the model. */
	async capture(): Promise<Buffer> {
		return this.page.screenshot({ type: 'jpeg', quality: 80 });
	}

	protected override async navigate(_ctx: Ctx, input: BetaBrowserNavigateInput): Promise<BetaBrowserNavigateResult> {
		const page = this.#on(input.tab_id);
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
		await this.#settle(page);
		const status = response?.status();
		return { url: page.url(), title: await page.title(), ...(status === undefined ? {} : { status }) };
	}

	protected override async screenshot(_ctx: Ctx, input: BetaBrowserScreenshotInput): Promise<BetaScreenshotResult> {
		const jpeg = await this.#on(input.tab_id).screenshot({ type: 'jpeg', quality: 80 });
		this.#onScreenshot?.(jpeg);
		return { data: jpeg.toString('base64'), mediaType: 'image/jpeg' };
	}

	protected override async left_click(_ctx: Ctx, input: BetaBrowserLeftClickInput) {
		await this.#click(this.#on(input.tab_id), input.target, { modifiers: modifiersOf(input.modifiers) });
	}

	protected override async double_click(_ctx: Ctx, input: BetaBrowserDoubleClickInput) {
		await this.#click(this.#on(input.tab_id), input.target, { modifiers: modifiersOf(input.modifiers), clickCount: 2 });
	}

	protected override async hover(_ctx: Ctx, input: BetaBrowserHoverInput) {
		// what only shows under a pointer cannot be reached by someone with a phone: that is a finding, not a detour
		if (this.#touch) {
			throw new ToolError(
				'This is a touch screen: there is no pointer to hover with. Tap the element if a user would. What can only be reached by hovering cannot be reached on a phone.',
			);
		}
		const page = this.#on(input.tab_id);
		if (input.target.type === 'coordinate') await page.mouse.move(input.target.x, input.target.y);
		else await (await this.#element(page, input.target.ref)).hover({ timeout: 5000 }).catch(failed('hover over'));
	}

	protected override async scroll(_ctx: Ctx, input: BetaBrowserScrollInput) {
		const notch = 100 * (input.scroll_amount ?? 3);
		const [dx, dy] = {
			up: [0, -notch],
			down: [0, notch],
			left: [-notch, 0],
			right: [notch, 0],
		}[input.scroll_direction] as [number, number];
		const page = this.#on(input.tab_id);
		await page.mouse.move(input.target.x, input.target.y);
		await page.mouse.wheel(dx, dy);
		await page.waitForTimeout(150);
	}

	protected override async scroll_to(_ctx: Ctx, input: BetaBrowserScrollToInput) {
		await (await this.#element(this.#on(input.tab_id), input.target.ref))
			.scrollIntoViewIfNeeded({ timeout: 5000 })
			.catch(failed('scroll to'));
	}

	protected override async type_(_ctx: Ctx, input: BetaBrowserTypeInput) {
		await this.#on(input.tab_id).keyboard.type(input.text);
	}

	protected override async key(_ctx: Ctx, input: BetaBrowserKeyInput) {
		const page = this.#on(input.tab_id);
		for (let i = 0; i < Math.min(input.repeat ?? 1, 50); i++) {
			for (const part of input.text.trim().split(/\s+/)) {
				await page.keyboard.press(chord(part)).catch((error) => {
					throw new ToolError(`The key "${part}" could not be pressed: ${firstLine(error)}`);
				});
			}
		}
		await this.#settle(page);
	}

	protected override async form_input(_ctx: Ctx, input: BetaBrowserFormInputInput) {
		const element = await this.#element(this.#on(input.tab_id), input.target.ref);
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
			await element.setChecked(isOn(input.value), timeout).catch(failed('set'));
		} else {
			await element.fill(String(input.value), timeout).catch(failed('fill in'));
		}
	}

	protected override async read_page(_ctx: Ctx, input: BetaBrowserReadPageInput) {
		const tree = await this.#on(input.tab_id).evaluate(snapshot, {
			filter: input.filter,
			depth: input.depth,
			ref: input.ref,
		});
		return cut(tree || 'The page shows nothing that can be read.');
	}

	/** Not a search by meaning: the lines of the page whose role, name or text contain the words asked for. */
	protected override async find(_ctx: Ctx, input: BetaBrowserFindInput) {
		const tree = await this.#on(input.tab_id).evaluate(snapshot, { filter: 'all' as const });
		const words = input.query.toLowerCase().split(/\s+/).filter(Boolean);
		const lines = tree.split('\n').map((line) => line.trim());
		const all = lines.filter((line) => words.every((word) => line.toLowerCase().includes(word)));
		const any = all.length
			? all
			: lines.filter((line) => words.some((word) => word.length > 2 && line.toLowerCase().includes(word)));
		if (!any.length) return `Nothing on the page matches "${input.query}". Use read_page to see what is there.`;
		return any.slice(0, 20).join('\n') + (any.length > 20 ? `\n(${any.length - 20} more: be more specific)` : '');
	}

	protected override async get_page_text(_ctx: Ctx, input: BetaBrowserGetPageTextInput) {
		return cut(await this.#on(input.tab_id).evaluate(pageText));
	}

	protected override async wait(_ctx: Ctx, input: BetaBrowserWaitInput) {
		await this.#on(input.tab_id).waitForTimeout(Math.min(Math.max(input.duration, 0), 30) * 1000);
	}

	/** Puts files of the upload folder into a file field. The paths arrive resolved by the file policy. */
	protected override async file_upload(_ctx: Ctx, input: BetaBrowserFileUploadInput) {
		const page = this.#on(input.tab_id);
		const element = await this.#element(page, input.target.ref);
		const isFileField = await element.evaluate((node) => node instanceof HTMLInputElement && node.type === 'file');
		if (!isFileField) {
			throw new ToolError(
				'That element is not a file field. Find the <input type="file"> with read_page: it may be beside the button that opens the file chooser.',
			);
		}
		await (element as ElementHandle<HTMLInputElement>)
			.setInputFiles(input.paths ?? [], { timeout: 5000 })
			.catch(failed('put the file into'));
		await this.#settle(page);
	}

	protected override async new_tab(_ctx: Ctx, _input: BetaBrowserNewTabInput) {
		if (this.#tabs.size >= MAX_TABS) {
			throw new ToolError(`${MAX_TABS} tabs are open, and that is the most. Close one with close_tab first.`);
		}
		const id = await this.#open();
		return this.#entry(id, this.#on(id));
	}

	protected override async list_tabs(_ctx: Ctx, _input: BetaBrowserListTabsInput) {
		return this.#inventory();
	}

	protected override async switch_tab(_ctx: Ctx, input: BetaBrowserSwitchTabInput) {
		const page = this.#on(input.tab_id);
		this.#active = input.tab_id;
		await page.bringToFront().catch(() => {});
		return this.#entry(input.tab_id, page);
	}

	protected override async close_tab(_ctx: Ctx, input: BetaBrowserCloseTabInput) {
		const page = this.#on(input.tab_id);
		if (this.#tabs.size === 1) throw new ToolError('This is the only tab: it stays open.');
		// its close event takes it off the list and turns to the tab opened before it
		await page.close();
	}

	/** Closes the browser context too. Other calls finish first. */
	override async close() {
		await super.close();
		await this.#context.close().catch(() => {});
	}

	async #click(page: Page, target: BetaBrowserClickTarget, options: { modifiers: Modifier[]; clickCount?: number }) {
		// a click may open a tab: the answer to the click has to say so, or the model's next call lands in a tab it has not seen
		let opened: Page | null = null;
		let heard = () => {};
		const hear = (tab: Page) => {
			opened ??= tab;
			heard();
		};
		this.#context.on('page', hear);
		try {
			const began = Date.now();
			await this.#press(page, target, options);
			// the wait starts once the click is done, and is longer on a machine that was slow to click:
			// the tab takes as long to appear there
			if (!opened) {
				const patience = Math.min(2000, Math.max(300, (Date.now() - began) * 2));
				await new Promise<void>((resolve) => {
					heard = resolve;
					setTimeout(resolve, patience);
				});
			}
		} finally {
			this.#context.off('page', hear);
		}
		const tab = opened as Page | null;
		await this.#settle(tab && !tab.isClosed() ? tab : page);
	}

	async #press(page: Page, target: BetaBrowserClickTarget, options: { modifiers: Modifier[]; clickCount?: number }) {
		if (this.#touch) {
			// a finger: touch events, and the click the browser makes of a tap
			for (let tap = 0; tap < (options.clickCount ?? 1); tap++) {
				if (target.type === 'coordinate') await page.touchscreen.tap(target.x, target.y);
				else await (await this.#element(page, target.ref)).tap({ timeout: 5000 }).catch(failed('tap'));
			}
		} else if (target.type === 'coordinate') {
			const held: Modifier[] = [];
			try {
				for (const key of options.modifiers) {
					await page.keyboard.down(key);
					held.push(key);
				}
				await page.mouse.click(target.x, target.y, { clickCount: options.clickCount ?? 1 });
			} finally {
				// a key that stayed down would change every click and key after this one
				for (const key of held) await page.keyboard.up(key).catch(() => {});
			}
		} else {
			const element = await this.#element(page, target.ref);
			await element.click({ ...options, timeout: 5000 }).catch(failed('click'));
		}
	}

	async #element(page: Page, ref: string): Promise<ElementHandle<Element>> {
		// an element of a frame is acted on through its frame: the page's own is asked first
		for (const frame of page.frames()) {
			const handle = await frame.evaluateHandle(elementOf, ref).catch(() => null);
			const element = handle?.asElement();
			if (element) return element as ElementHandle<Element>;
			await handle?.dispose().catch(() => {});
		}
		throw new ToolError(`The reference ${ref} is no longer on the page. Read the page again.`);
	}

	/** After an action: gives a navigation or a request it started a moment to finish, without waiting for long. */
	async #settle(page: Page) {
		await page.waitForLoadState('domcontentloaded', { timeout: 5000 }).catch(() => {});
		await page.waitForLoadState('networkidle', { timeout: 1500 }).catch(() => {});
	}
}

/** Whether a navigation moves a whole tab, not a frame inside a page. */
function topLevel(request: Request) {
	try {
		return request.frame().parentFrame() === null;
	} catch {
		// the first request of a tab the app opens: its frame does not exist yet, and it is the tab's own
		return true;
	}
}

/** What the model gave for a checkbox: it may write the word where a boolean is meant. */
const isOn = (value: unknown) =>
	typeof value === 'string' ? !/^(false|0|off|no|unchecked|)$/i.test(value.trim()) : Boolean(value);

const firstLine = (error: unknown) => (error instanceof Error ? error.message : String(error)).split('\n')[0];

/** Turns a Playwright failure into words the model can act on. */
const failed = (action: string) => (error: unknown) => {
	throw new ToolError(`Could not ${action} the element: ${firstLine(error)}`);
};

const cut = (text: string) => (text.length > MAX_TEXT ? `${text.slice(0, MAX_TEXT)}\n(cut: the page is longer)` : text);
