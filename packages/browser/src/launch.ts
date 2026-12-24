import { type Browser, chromium } from 'playwright';

/**
 * Starts a Chromium that ends with the job. A stop does not wait for a browser that is
 * still starting, so one that comes up after it is closed here: nobody else knows of it.
 */
export async function launch(signal: AbortSignal, headed: boolean | undefined): Promise<Browser> {
	signal.throwIfAborted();
	const browser = await chromium.launch({ headless: !headed });
	const end = () => browser.close().catch(() => {});
	if (signal.aborted) {
		await end();
		signal.throwIfAborted();
	}
	signal.addEventListener('abort', () => void end(), { once: true });
	return browser;
}
