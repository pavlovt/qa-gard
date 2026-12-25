/**
 * Collects what a page announces: the text of its alerts, statuses, live regions and toasts,
 * at the moment it can be seen. A message that closes by itself is gone before a check looks
 * at the page, and this is what is left of it. Text that the page only holds hidden is not
 * an announcement.
 *
 * It runs in the page, as an init script, so it must not use anything from outside itself.
 */
export function watchAnnouncements(report: string) {
	const region =
		'[role="alert"], [role="status"], [aria-live]:not([aria-live="off"]), output, [data-sonner-toast], [class*="toast" i], [class*="snackbar" i]';
	const sent = new WeakMap<Element, string>();
	// Taken before any script of the page runs, and then removed from where the page could
	// find it: only what the page really showed is reported, not what it says it showed.
	const holder = globalThis as unknown as Record<string, ((text: string) => Promise<void>) | undefined>;
	const send = holder[report];
	try {
		delete holder[report];
	} catch {
		// it stays: the page could then call it, which is no worse than showing the words
	}
	const say = (element: Element) => {
		// biome-ignore lint/performance/useDomNodeTextContent: innerText leaves out what a message hides, and the text of scripts
		const text = ((element as HTMLElement).innerText ?? '').replace(/\s+/g, ' ').trim();
		// `innerText` of what is not drawn is all its text, so the drawing is asked for first. A
		// region that was emptied or hidden may show the same words again: a new announcement
		if (!text || !element.checkVisibility({ opacityProperty: true, visibilityProperty: true })) {
			return void sent.delete(element);
		}
		if (sent.get(element) === text) return;
		sent.set(element, text);
		void send?.(text.slice(0, 300));
	};
	/** What was shown or changed: the region it is in, and the regions in it. */
	const look = (node: Node) => {
		const element = node instanceof Element ? node : node.parentElement;
		if (!element) return;
		const around = element.closest(region);
		if (around) say(around);
		for (const found of element.querySelectorAll(region)) say(found);
	};
	new MutationObserver((mutations) => {
		for (const mutation of mutations) {
			if (mutation.type !== 'childList') {
				look(mutation.target);
				continue;
			}
			const inside = (mutation.target as Element).closest?.(region);
			const added = [...mutation.addedNodes].filter((node) => node instanceof Element);
			// what was added to a region is said by itself, so that one toast of a list is not said
			// with the others; text that was added or taken away is said with its region
			for (const node of added) {
				if (inside) say(node);
				for (const found of node.querySelectorAll(region)) say(found);
				if (!inside && node.matches(region)) say(node);
			}
			if (!added.length && inside) say(inside);
		}
	}).observe(document, {
		childList: true,
		subtree: true,
		characterData: true,
		// many messages are in the page all along, and a class or a style shows them
		attributes: true,
		attributeFilter: ['class', 'style', 'hidden', 'aria-hidden', 'open'],
	});
	// one that fades or slides in cannot be seen yet when its class changes
	for (const event of ['transitionend', 'animationend']) {
		document.addEventListener(event, (ended) => look(ended.target as Node), true);
	}
}
