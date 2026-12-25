/**
 * Code that runs inside the tested page. Each function is passed to `page.evaluate`, so it
 * must be self-contained: it cannot use anything from this module's scope.
 */

export type SnapshotOptions = {
	/** `interactive`: only what can be clicked or typed into. `all`: also what is outside the viewport. */
	filter?: 'all' | 'interactive' | null;
	depth?: number | null;
	/** Read only the subtree of this element. */
	ref?: string | null;
};

/**
 * The page as an indented tree of roles and names, one element per line, each with a
 * reference (`[ref_7]`) that the other tools accept. A reference stays valid while its
 * element is in the document.
 */
export function snapshot(options: SnapshotOptions): string {
	type Store = { next: number; byRef: Map<string, WeakRef<Element>>; byElement: WeakMap<Element, string> };
	const holder = window as unknown as { __qaGard?: Store };
	holder.__qaGard ??= { next: 1, byRef: new Map(), byElement: new WeakMap() };
	const store = holder.__qaGard;
	const hidden = (window as unknown as { __qaGardHidden?: WeakMap<Element, string> }).__qaGardHidden;

	const refOf = (element: Element) => {
		let ref = store.byElement.get(element);
		if (!ref) {
			ref = `ref_${store.next++}`;
			store.byElement.set(element, ref);
			store.byRef.set(ref, new WeakRef(element));
		}
		// an element of a frame is also known in its frame, where it is acted on
		const view = element.ownerDocument.defaultView as (Window & { __qaGard?: Store }) | null;
		if (view && view !== window) {
			view.__qaGard ??= { next: 1, byRef: new Map(), byElement: new WeakMap() };
			view.__qaGard.byRef.set(ref, new WeakRef(element));
		}
		return ref;
	};

	const tagRoles: Record<string, string> = {
		a: 'link',
		button: 'button',
		select: 'combobox',
		textarea: 'textbox',
		h1: 'heading',
		h2: 'heading',
		h3: 'heading',
		h4: 'heading',
		h5: 'heading',
		h6: 'heading',
		img: 'img',
		nav: 'navigation',
		main: 'main',
		header: 'banner',
		footer: 'contentinfo',
		form: 'form',
		ul: 'list',
		ol: 'list',
		li: 'listitem',
		table: 'table',
		tr: 'row',
		td: 'cell',
		th: 'columnheader',
		dialog: 'dialog',
		label: 'label',
		summary: 'button',
		option: 'option',
		p: 'paragraph',
	};
	const inputRoles: Record<string, string> = {
		checkbox: 'checkbox',
		radio: 'radio',
		button: 'button',
		submit: 'button',
		reset: 'button',
		range: 'slider',
		file: 'filefield',
		hidden: '',
	};
	const interactiveRoles = new Set([
		'link',
		'button',
		'combobox',
		'textbox',
		'checkbox',
		'radio',
		'slider',
		'filefield',
		'option',
		'tab',
		'menuitem',
		'switch',
	]);

	const roleOf = (element: Element) => {
		const explicit = element.getAttribute('role');
		if (explicit) return explicit;
		const tag = element.tagName.toLowerCase();
		if (tag === 'input') return inputRoles[(element as HTMLInputElement).type] ?? 'textbox';
		if (tag === 'a' && !element.hasAttribute('href')) return '';
		return tagRoles[tag] ?? '';
	};

	const clean = (text: string | null | undefined, max = 100) => {
		const one = (text ?? '').replace(/\s+/g, ' ').trim();
		return one.length > max ? `${one.slice(0, max)}…` : one;
	};

	/** The text that is directly in the element, not in its child elements. */
	const ownText = (element: Element) =>
		clean([...element.childNodes].map((node) => (node.nodeType === Node.TEXT_NODE ? node.textContent : '')).join(' '));

	const nameOf = (element: Element, role: string) => {
		const labelled = element.getAttribute('aria-labelledby');
		if (labelled) {
			const text = labelled
				.split(/\s+/)
				.map((id) => document.getElementById(id)?.textContent ?? '')
				.join(' ');
			if (clean(text)) return clean(text);
		}
		const label = element.getAttribute('aria-label');
		if (label) return clean(label);
		const field = element as HTMLInputElement;
		if (field.labels?.length) return clean([...field.labels].map((l) => l.textContent).join(' '));
		if (element.tagName === 'IMG') return clean(element.getAttribute('alt'));
		if (role === 'textbox' || role === 'combobox' || role === 'filefield') {
			return clean(
				element.getAttribute('placeholder') ?? element.getAttribute('title') ?? element.getAttribute('name'),
			);
		}
		if (['button', 'link', 'heading', 'option', 'tab', 'menuitem', 'label', 'cell', 'columnheader'].includes(role)) {
			// biome-ignore lint/performance/useDomNodeTextContent: innerText leaves out what the page hides
			return clean((element as HTMLElement).innerText ?? element.textContent);
		}
		return clean(element.getAttribute('title'));
	};

	/** Where the frame that is being read stands in the page: what is in it is measured from its own corner. */
	let frameAt = { x: 0, y: 0 };
	const inViewport = (rect: DOMRect) =>
		rect.bottom + frameAt.y > 0 &&
		rect.right + frameAt.x > 0 &&
		rect.top + frameAt.y < window.innerHeight &&
		rect.left + frameAt.x < window.innerWidth;

	const shown = (element: Element) => {
		const style = getComputedStyle(element);
		if (style.display === 'none' || style.visibility === 'hidden' || element.hasAttribute('hidden')) return false;
		return element.getAttribute('aria-hidden') !== 'true';
	};

	const maxDepth = options.depth ?? 15;
	const lines: string[] = [];

	const walk = (element: Element, level: number) => {
		// an app often hides its file field and shows a button in its place: the field is what takes the file
		const fileField = element.tagName === 'INPUT' && (element as HTMLInputElement).type === 'file';
		if (['SCRIPT', 'STYLE', 'NOSCRIPT', 'TEMPLATE', 'HEAD'].includes(element.tagName)) return;
		if (!shown(element) && !fileField) return;
		const role = roleOf(element);
		const rect = element.getBoundingClientRect();
		const visible = fileField || (rect.width > 0 && rect.height > 0 && (options.filter === 'all' || inViewport(rect)));
		const text = ownText(element);
		const interactive =
			interactiveRoles.has(role) || element.hasAttribute('onclick') || element.hasAttribute('tabindex');
		const wanted = options.filter === 'interactive' ? interactive : Boolean(role) || Boolean(text) || interactive;

		let childLevel = level;
		if (wanted && visible) {
			const name = nameOf(element, role);
			const field = element as HTMLInputElement;
			const parts = [role || 'text'];
			// a name that only repeats the element's own text is not said twice
			if (name) parts.push(JSON.stringify(name));
			else if (text) parts.push(JSON.stringify(text));
			parts.push(`[${refOf(element)}]`);
			if (role === 'heading') {
				// an element that is a heading by its role says its level itself
				const level = /^H[1-6]$/.test(element.tagName) ? element.tagName.slice(1) : element.getAttribute('aria-level');
				if (level) parts.push(`level=${level}`);
			}
			if (role === 'link') parts.push(`href=${JSON.stringify(clean(element.getAttribute('href'), 200))}`);
			if (role === 'textbox' || role === 'combobox' || role === 'slider') {
				// a password is never shown, only whether there is one; nor is a code that was typed for the model
				const secret = field.type === 'password' || hidden?.get(element) === field.value;
				parts.push(`value=${JSON.stringify(secret ? (field.value ? '•••' : '') : clean(field.value))}`);
			}
			if (role === 'filefield') {
				parts.push(`files=${JSON.stringify([...(field.files ?? [])].map((file) => file.name))}`);
				if (field.multiple) parts.push('multiple');
			}
			if (role === 'checkbox' || role === 'radio') parts.push(field.checked ? 'checked' : 'unchecked');
			if (role === 'option' && (element as HTMLOptionElement).selected) parts.push('selected');
			if (field.disabled || element.getAttribute('aria-disabled') === 'true') parts.push('disabled');
			if (field.required) parts.push('required');
			if (element.getAttribute('aria-invalid') === 'true') parts.push('invalid');
			if (level <= maxDepth) lines.push(`${'  '.repeat(level)}${parts.join(' ')}`);
			childLevel = level + 1;
		}
		// the name of these already holds their text
		if (
			['button', 'link', 'heading', 'option', 'label'].includes(role) &&
			!element.querySelector('input, select, textarea, button, a')
		)
			return;
		for (const child of element.children) walk(child, childLevel);
		if (element.shadowRoot) for (const child of element.shadowRoot.children) walk(child, childLevel);
		if (element.tagName === 'IFRAME' && visible) {
			// A frame of the app's own pages is part of what the user sees. One of another site
			// gives no document here: the browser keeps it apart, and it is said to be there.
			let inner: Document | null = null;
			try {
				inner = (element as HTMLIFrameElement).contentDocument;
			} catch {}
			if (!inner?.body) {
				if (options.filter !== 'interactive')
					lines.push(`${'  '.repeat(childLevel)}frame of another site: not readable`);
				return;
			}
			const outer = frameAt;
			frameAt = { x: outer.x + rect.left, y: outer.y + rect.top };
			try {
				walk(inner.body, childLevel);
			} finally {
				frameAt = outer;
			}
		}
	};

	const root = options.ref ? store.byRef.get(options.ref)?.deref() : document.body;
	if (!root?.isConnected) return `No element has the reference ${options.ref}: read the page again.`;
	walk(root, 0);
	return lines.join('\n');
}

/** The element of a reference, or null when it is gone. For `page.evaluateHandle`. */
export function elementOf(ref: string): Element | null {
	const store = (window as unknown as { __qaGard?: { byRef: Map<string, WeakRef<Element>> } }).__qaGard;
	const element = store?.byRef.get(ref)?.deref();
	// one that lives in a frame is given by its frame, not by the page around it
	return element?.isConnected && element.ownerDocument === document ? element : null;
}

/**
 * Notes what is in every field, before a secret is typed. Each function here is sent to the page
 * alone, so each finds the fields itself: those of components and of the app's own frames too,
 * as `snapshot` reads them. A field of a frame is no `HTMLInputElement` of this window, so a
 * field is known by its tag.
 */
export function rememberFields(): void {
	const fields: (HTMLInputElement | HTMLTextAreaElement)[] = [];
	const collect = (root: Document | ShadowRoot) => {
		for (const element of root.querySelectorAll('*')) {
			if (element.tagName === 'INPUT' || element.tagName === 'TEXTAREA') fields.push(element as HTMLInputElement);
			if (element.shadowRoot) collect(element.shadowRoot);
			if (element.tagName === 'IFRAME') {
				let inner: Document | null = null;
				try {
					inner = (element as HTMLIFrameElement).contentDocument;
				} catch {}
				if (inner) collect(inner);
			}
		}
	};
	collect(document);
	(window as unknown as { __qaGardBefore?: Map<Element, string> }).__qaGardBefore = new Map(
		fields.map((field) => [field, field.value]),
	);
}

/** Hides what is now in the fields that changed since `rememberFields`, for as long as it stays in them. */
export function hideChangedFields(): void {
	const holder = window as unknown as {
		__qaGardBefore?: Map<Element, string>;
		__qaGardHidden?: WeakMap<Element, string>;
	};
	holder.__qaGardHidden ??= new WeakMap();
	const hidden = holder.__qaGardHidden;
	const look = (root: Document | ShadowRoot) => {
		for (const element of root.querySelectorAll('*')) {
			if (element.tagName === 'INPUT' || element.tagName === 'TEXTAREA') {
				const field = element as HTMLInputElement;
				if (field.value !== (holder.__qaGardBefore?.get(field) ?? '')) hidden.set(field, field.value);
			}
			if (element.shadowRoot) look(element.shadowRoot);
			if (element.tagName === 'IFRAME') {
				let inner: Document | null = null;
				try {
					inner = (element as HTMLIFrameElement).contentDocument;
				} catch {}
				if (inner) look(inner);
			}
		}
	};
	look(document);
	delete holder.__qaGardBefore;
}

/**
 * The type of the field that has the focus (`text`, `password`, `textarea`…), or null when
 * no field has it. Looked for inside a component and inside a frame of the app's own pages:
 * the document only knows that the component or the frame has the focus.
 */
export function focusedField(): string | null {
	let element = document.activeElement;
	for (;;) {
		let inner: Element | null | undefined = element?.shadowRoot?.activeElement;
		if (!inner && element?.tagName === 'IFRAME') {
			try {
				inner = (element as HTMLIFrameElement).contentDocument?.activeElement;
			} catch {}
		}
		if (!inner) break;
		element = inner;
	}
	// by its tag: a field of a frame is no `HTMLInputElement` of this window
	const field = element?.tagName === 'INPUT' || element?.tagName === 'TEXTAREA';
	return field ? (element as HTMLInputElement).type : null;
}

/** The visible text of the page: the main content when there is one, else the whole body. */
export function pageText(): string {
	const root = document.querySelector('main, [role=main], article') ?? document.body;
	// a page that is still empty has no body
	// biome-ignore lint/performance/useDomNodeTextContent: innerText leaves out what the page hides
	return ((root as HTMLElement | null)?.innerText ?? '').replace(/\n{3,}/g, '\n\n').trim();
}
