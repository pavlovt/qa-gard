import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import {
	type Account,
	accountProblem,
	type AttemptOutcome,
	CodedError,
	costOf,
	type Device,
	entryOf,
	errorText,
	type Executor,
	type Fact,
	type Fault,
	type Flow,
	isTestEnvironment,
	type JobEventData,
	KeptSessions,
	layout,
	loginFor,
	type Message,
	message,
	parseAppModel,
	parseBreaks,
	parseFlow,
	type ProjectConfig,
	parseProjectConfig,
	RunControl,
	runFlow,
	totalCost,
	WebUrl,
	unpricedModel,
	type Usage,
	variantFlow,
} from '@qa-gard/core';
import { AppPool, appStart, resetOf, runReset } from '@qa-gard/core/app';
import { inboxes } from '@qa-gard/core/inbox';
import { plain, type SuiteResult } from './report.js';

/** One thing to run: a flow, or a break attempt on one. */
/** `device`: the screen it runs on, when not a desktop. */
export type SuiteItem = { flow: Flow; variant?: string; faults?: Fault[]; device?: Device };

/** `root` is the repository: where `start.command` of its config runs. */
export type Suite = {
	root: string;
	config: ProjectConfig;
	facts: Fact[];
	items: SuiteItem[];
	/** The files of the suite that cannot be read: each is a run without a verdict. */
	broken: { flow: string; reason: string }[];
};

const isYaml = (file: string) => /\.ya?ml$/.test(file);
const isBreaks = (file: string) => /\.breaks\.ya?ml$/.test(file);

/**
 * Reads what a repository's `.qa-gard` folder gives to run. A file that cannot be read is
 * reported as a run without a verdict, beside the others: in CI a flow that silently does
 * not run would be worse than a red build.
 */
export function loadSuite(
	root: string,
	options: { flows?: string[]; breaks?: boolean; baseUrl?: string; devices?: Device[] } = {},
): Suite {
	const read = (path: string) => readFileSync(join(root, path), 'utf8');
	if (!existsSync(join(root, layout.config))) throw new Error(`${join(root, layout.config)} does not exist`);
	const config = parseProjectConfig(read(layout.config));
	if (options.baseUrl) {
		config.baseUrl = WebUrl.parse(options.baseUrl).replace(/\/$/, '');
		// someone else runs the app at that address
		delete config.start;
	}
	if (config.reset && !isTestEnvironment(config)) {
		throw new Error(
			`config.yml has a reset command, which is destructive, and ${config.baseUrl} is not marked as a test environment (environment: test in config.yml)`,
		);
	}
	const facts = existsSync(join(root, layout.model)) ? parseAppModel(read(layout.model)).facts : [];

	const dir = join(root, layout.flows);
	const files = existsSync(dir) ? readdirSync(dir).filter(isYaml).sort() : [];
	const broken: Suite['broken'] = [];
	/** What a file holds, or null when it cannot be read and `id` names a flow that was asked for. */
	const parsed = <T>(file: string, id: string, parse: (text: string) => T): T | null => {
		try {
			return parse(read(`${layout.flows}/${file}`));
		} catch (error) {
			if (!options.flows?.length || options.flows.includes(id)) {
				broken.push({ flow: id, reason: `${file} cannot be read: ${errorText(error)}` });
			}
			return null;
		}
	};
	let flows = files
		.filter((file) => !isBreaks(file))
		.flatMap((file) => parsed(file, file.replace(/\.ya?ml$/, ''), parseFlow) ?? []);
	if (options.flows?.length) {
		const missing = options.flows.filter(
			(id) => !flows.some((flow) => flow.id === id) && !broken.some((file) => file.flow === id),
		);
		if (missing.length) throw new Error(`There is no flow ${missing.map((id) => `'${id}'`).join(', ')}`);
		flows = flows.filter((flow) => options.flows?.includes(flow.id));
	}

	// every flow on the first screen, then on the next; a flow that is not for a screen is left out there
	const devices = [...new Set(options.devices?.length ? options.devices : (['desktop'] as const))];
	const on = (device: Device) => (device === 'desktop' ? {} : { device });
	const fits = (flow: Flow, device: Device) => !flow.devices || flow.devices.includes(device);
	const items: SuiteItem[] = devices.flatMap((device) =>
		flows.filter((flow) => fits(flow, device)).map((flow) => ({ flow, ...on(device) })),
	);
	if (options.breaks) {
		if (!isTestEnvironment(config)) {
			throw new Error(
				`Break attempts run only against a test environment, and ${config.baseUrl} is not marked as one (environment: test in config.yml)`,
			);
		}
		for (const file of files.filter(isBreaks)) {
			const breaks = parsed(file, file.replace(/\.breaks\.ya?ml$/, ''), parseBreaks);
			const flow = flows.find((candidate) => candidate.id === breaks?.flow);
			if (!breaks || !flow) continue; // the attempts of a flow that was not asked for
			for (const device of devices.filter((candidate) => fits(flow, candidate))) {
				for (const variant of breaks.variants) {
					items.push({ flow: variantFlow(flow, variant), variant: variant.id, faults: variant.faults, ...on(device) });
				}
			}
		}
	}
	return { root, config, facts, items, broken };
}

/** Why no spending limit can be kept with the models of this config, or null when it can. */
export function limitProblem(config: ProjectConfig): string | null {
	const model = unpricedModel([config.models.steps, config.models.checks]);
	return model ? plain(message('limit_price_unknown', { model })) : null;
}

/** The line of the report for each file that could not be read. */
const unread = (suite: Suite): SuiteResult[] =>
	suite.broken.map((file) => ({
		flow: file.flow,
		title: file.flow,
		status: 'error',
		failed: [],
		reason: file.reason,
		cost: 0,
		seconds: 0,
	}));

export type RunSuiteOptions = {
	/** A fresh executor for each run. `onUsage` is told what each model call used. */
	executor: (item: SuiteItem, onUsage: (usage: Usage) => void) => Executor;
	/** The test account of a role, or null when there is none. */
	account: (role: string) => Account | null;
	log?: (line: string) => void;
	signal?: AbortSignal;
	/** What the runs may spend together, in US dollars. The one that reaches it is stopped, and no next one starts. */
	limit?: number;
	/** The apps of `start`; a test gives its own to wait less. */
	apps?: AppPool;
};

const oracleNames: Record<string, string> = {
	'no-server-error': 'No request was answered with a server error (5xx)',
	'no-page-error': 'No uncaught error in the page',
	'no-blank-page': 'The page is not blank',
	'no-endless-spinner': 'Nothing is left loading',
	'no-sideways-scroll': 'No page is wider than the screen',
};

/** A run on a phone is named `<flow>@phone`, as in a set of runs of the server. */
const described = (item: SuiteItem) => ({
	flow: entryOf(item.flow.id, item.device),
	title: item.flow.title,
	...(item.variant ? { variant: item.variant } : {}),
});

/**
 * Runs the items one after the other, each in a browser of its own. A config with `start`
 * has its app started once, for all of them, and ended afterwards; one with a test inbox
 * has that listening for as long. With a `reset` command the test data is put back before
 * every run, and the app is started for each run anew when the command has to run before it.
 */
export async function runSuite(suite: Suite, options: RunSuiteOptions): Promise<SuiteResult[]> {
	const log = options.log ?? (() => {});
	const app = appStart(suite.config, suite.root);
	const inbox = suite.config.login?.inbox;
	const reset = resetOf(suite.config, suite.root);
	/** The reset has to run while the app is down: the app is started after it, for each run. */
	const perRun = Boolean(app && reset && !reset.afterStart);

	const apps = options.apps ?? new AppPool();
	const useApp = () =>
		app
			? apps.use(app, {
					...(options.signal ? { signal: options.signal } : {}),
					onStarting: () => log(plain({ code: 'app_starting', params: { command: app.command } })),
					onReady: () => log(plain({ code: 'app_ready', params: { url: app.url } })),
				})
			: Promise.resolve(async () => {});
	/** What a run needs just before it: the data reset, and its own app. Returns what to call after the run. */
	const before = async () => {
		if (!reset) return async () => {};
		log(plain({ code: 'reset_running', params: { command: reset.command } }));
		await runReset(reset, options.signal ? { signal: options.signal } : {});
		return perRun ? useApp() : async () => {};
	};
	let closeInbox = async () => {};
	try {
		try {
			// before the app: it may look for its mail server when it starts
			if (inbox) closeInbox = await inboxes.hold(inbox.port, options.signal);
			if (!perRun) await useApp();
		} catch (error) {
			// without the app, or the mail it sends, nothing has a verdict, and every run says why
			const stopped = options.signal?.aborted;
			const reason = stopped
				? ''
				: error instanceof CodedError
					? plain(error.asMessage)
					: plain({ code: 'unexpected', params: { detail: error instanceof Error ? error.message : String(error) } });
			if (reason) log(reason);
			return [
				...unread(suite),
				...suite.items.map(
					(item): SuiteResult => ({
						...described(item),
						status: stopped ? 'stopped' : 'error',
						failed: [],
						...(reason ? { reason } : {}),
						cost: 0,
						seconds: 0,
					}),
				),
			];
		}
		return await runItems(suite, options, before);
	} finally {
		await apps.close();
		await closeInbox();
	}
}

async function runItems(
	suite: Suite,
	options: RunSuiteOptions,
	before: () => Promise<() => Promise<void>>,
): Promise<SuiteResult[]> {
	const { config } = suite;
	const log = options.log ?? (() => {});
	const results: SuiteResult[] = unread(suite);
	for (const file of suite.broken) log(`${file.flow}: ${file.reason}`);

	let spent = 0;
	/** The logins the config says to keep, for the length of this suite. */
	const sessions = new KeptSessions();
	/** Set once the limit is reached, or can no longer be kept. */
	let over: Message | undefined;
	for (const item of suite.items) {
		const { flow } = item;
		const name = item.variant ? `${entryOf(flow.id, item.device)} / ${item.variant}` : entryOf(flow.id, item.device);
		const base = described(item);
		// What a stop left undone is said, one by one: a suite that was cut short has not passed
		if (options.signal?.aborted) {
			results.push({
				...base,
				status: 'stopped',
				failed: [],
				reason: plain(message('stopped_not_run')),
				cost: 0,
				seconds: 0,
			});
			continue;
		}
		if (over) {
			const reason = plain(message('limit_not_run'));
			log(`${name}: ${reason}`);
			results.push({ ...base, status: 'stopped', failed: [], reason, cost: 0, seconds: 0 });
			continue;
		}
		const account = flow.role ? options.account(flow.role) : null;
		const problem = accountProblem(config, flow.role, account);
		if (problem) {
			const reason = plain({ code: problem, params: { role: flow.role ?? '' } });
			log(`${name}: ${reason}`);
			results.push({
				...base,
				status: 'error',
				failed: [],
				reason,
				cost: 0,
				seconds: 0,
			});
			continue;
		}

		let after: () => Promise<void>;
		try {
			after = await before();
		} catch (error) {
			if (options.signal?.aborted) {
				results.push({
					...base,
					status: 'stopped',
					failed: [],
					reason: plain(message('stopped_not_run')),
					cost: 0,
					seconds: 0,
				});
				continue;
			}
			// without its data in a known state, or its app, a run would say nothing
			const reason =
				error instanceof CodedError
					? plain(error.asMessage)
					: plain({ code: 'unexpected', params: { detail: error instanceof Error ? error.message : String(error) } });
			log(`${name}: ${reason}`);
			results.push({ ...base, status: 'error', failed: [], reason, cost: 0, seconds: 0 });
			continue;
		}

		log(`${name}: running`);
		const started = Date.now();
		const login = loginFor(config, flow.role, account);
		const events: JobEventData[] = [];
		const usages: Usage[] = [];
		const control = new RunControl();
		const stop = () => control.stop();
		options.signal?.addEventListener('abort', stop, { once: true });
		let status: Awaited<ReturnType<typeof runFlow>>;
		try {
			status = await runFlow({
				flow,
				executor: options.executor(item, (usage) => {
					usages.push(usage);
					if (options.limit === undefined || over) return;
					const cost = costOf(usage);
					if (cost === null) {
						over = message('limit_price_unknown', { model: usage.model });
					} else {
						spent += cost;
						// sums of fractions fall a hair short of what they add up to
						if (spent >= options.limit - 1e-9) {
							over = message('limit_reached', { limit: options.limit.toFixed(2), spent: spent.toFixed(2) });
						}
					}
					if (over) control.stop(over);
				}),
				baseUrl: config.baseUrl,
				control,
				emit: (event) => events.push(event),
				login,
				...(login && config.login?.keep ? { session: sessions.of(login.role, item.device) } : {}),
				...(item.faults?.length ? { faults: item.faults } : {}),
				...(item.device ? { device: item.device } : {}),
			});
		} finally {
			// the app that was started is ended whatever the run threw
			options.signal?.removeEventListener('abort', stop);
			await after();
		}

		const failed = events.flatMap((event) => {
			if (event.type !== 'check' || event.passed) return [];
			const kind = event.kind ?? ('check' as const);
			const expect =
				kind === 'oracle'
					? (oracleNames[event.checkId] ?? event.checkId)
					: ((kind === 'never' ? flow.never : flow.checks).find((check) => check.id === event.checkId)?.expect ??
						event.checkId);
			return [{ id: event.checkId, kind, expect, evidence: plain(event.evidence) }];
		});
		const stuck = events.findLast((event) => event.type === 'step' && event.state === 'failed');
		const last = events.findLast((event) => event.type === 'status');
		const outcome: AttemptOutcome | undefined = !item.variant
			? undefined
			: status === 'passed'
				? 'held'
				: status !== 'failed'
					? undefined
					: failed.length
						? 'broke'
						: 'stuck';
		const result: SuiteResult = {
			...base,
			status,
			...(outcome ? { outcome } : {}),
			failed,
			...(status === 'failed' && stuck?.type === 'step'
				? { stopped: { step: stuck.stepId, note: plain(stuck.note) } }
				: {}),
			...(status !== 'passed' && status !== 'failed' && last?.type === 'status' && last.reason
				? { reason: plain(last.reason) }
				: {}),
			cost: totalCost(usages),
			seconds: (Date.now() - started) / 1000,
		};
		results.push(result);
		log(`${name}: ${outcome ?? status}${failed.length ? ` (${failed.map((check) => check.id).join(', ')})` : ''}`);
	}
	return results;
}
