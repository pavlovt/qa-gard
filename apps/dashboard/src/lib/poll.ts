/**
 * Calls `work` again and again, two seconds after it last ended, for as long as the page
 * is looked at. The next call waits for the one before it, so a slow server is not asked
 * twice at once; a tab in the background asks nothing, and catches up when it is shown.
 * Returns what stops it.
 */
export function poll(work: () => Promise<unknown>, everyMs = 2000) {
	let stopped = false;
	let timer: ReturnType<typeof setTimeout> | undefined;
	const again = () => {
		if (!stopped && !document.hidden) timer = setTimeout(turn, everyMs);
	};
	let asking = false;
	const turn = async () => {
		// a tab shown again while a call is still out starts no second round beside it
		if (asking) return;
		asking = true;
		try {
			await work();
		} catch {
			// the next turn asks again
		} finally {
			asking = false;
		}
		again();
	};
	const shown = () => {
		clearTimeout(timer);
		if (!document.hidden) void turn();
	};
	document.addEventListener('visibilitychange', shown);
	again();
	return () => {
		stopped = true;
		clearTimeout(timer);
		document.removeEventListener('visibilitychange', shown);
	};
}
