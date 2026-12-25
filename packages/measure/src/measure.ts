// The runs of a measurement. Each one goes the way a run of `pnpm suite` goes: the app is
// started for it, without qa-gard's secrets, the test inbox listens when the config has one,
// and a flow whose role logs in starts logged in.
import { type RunSuiteOptions, runSuite, type Suite } from '@qa-gard/ci/suite';
import {
	accountProblem,
	accountVariables,
	type Executor,
	type Measure,
	type MeasuredRun,
	type SeededBug,
	totalCost,
	type Usage,
} from '@qa-gard/core';

export type Result = MeasuredRun & {
	failedChecks: string[];
	/** What was seen for each failed check: without it nobody can tell a false fail from a real one. */
	evidence?: { check: string; saw: string }[];
	/** The step that could not be done, and why, when that is what failed the run. */
	stopped?: { step: string; note: string };
	reason?: string;
};

export type MeasureOptions = {
	/** What `loadSuite` read. Its app is started with `measure.start`. */
	suite: Suite;
	measure: Measure;
	repeat: number;
	account: RunSuiteOptions['account'];
	/** A fresh executor for each run. */
	executor: (onUsage: (usage: Usage) => void) => Executor;
	/** Told after each run, with all the runs so far. */
	onRun?: (result: Result, runs: Result[]) => void;
	signal?: AbortSignal;
	/** What all the runs may spend together, in US dollars. The run that reaches it is cut short and not counted. */
	limit?: number;
	/** Told what was spent when the limit ended the measurement before its last run. */
	onLimit?: (spent: number) => void;
};

/** Why the measurement cannot start: a flow that logs in has no account to log in with. */
export function missingAccounts(suite: Suite, account: RunSuiteOptions['account']): string[] {
	return suite.items.flatMap(({ flow }) => {
		if (!flow.role || !accountProblem(suite.config, flow.role, account(flow.role))) return [];
		const { username, password } = accountVariables(flow.role);
		return [`Flow '${flow.id}' logs in as '${flow.role}': set ${username} and ${password}`];
	});
}

const answers = (url: string) =>
	fetch(url, { signal: AbortSignal.timeout(5000), redirect: 'manual' }).then(
		() => true,
		() => false,
	);

export async function measureSuite(options: MeasureOptions): Promise<Result[]> {
	const { suite, measure, repeat, signal } = options;
	const missing = missingAccounts(suite, options.account);
	if (missing.length) throw new Error(missing.join('\n'));

	const readyUrl = suite.config.start?.readyUrl;
	const config = { ...suite.config, start: { command: measure.start, ...(readyUrl ? { readyUrl } : {}) } };
	const address = readyUrl ?? config.baseUrl;

	// every variable a bug is switched on with: none of them may be left over from the shell
	// or from the run before
	const names = [...new Set(measure.bugs.flatMap((bug) => Object.keys(bug.env)))];
	const before = names.map((name) => [name, process.env[name]] as const);
	const setEnv = (bug: SeededBug | null) => {
		for (const name of names) delete process.env[name];
		Object.assign(process.env, bug?.env);
	};

	const runs: Result[] = [];
	let spent = 0;
	try {
		for (const bug of [null, ...measure.bugs]) {
			for (const item of suite.items) {
				for (let n = 0; n < repeat; n++) {
					if (signal?.aborted) return runs;
					// sums of fractions fall a hair short of what they add up to
					if (options.limit !== undefined && spent >= options.limit - 1e-9) {
						options.onLimit?.(spent);
						return runs;
					}
					// an app that answers already would be used as it is, with whatever bug it has
					if (await answers(address)) {
						throw new Error(`Something already answers at ${address}. End it first: every run starts the app itself.`);
					}
					setEnv(bug);
					const usages: Usage[] = [];
					const started = Date.now();
					const [done] = await runSuite(
						{ ...suite, config, items: [item] },
						{
							account: options.account,
							executor: (_item, onUsage) =>
								options.executor((usage) => {
									usages.push(usage);
									onUsage(usage);
								}),
							...(signal ? { signal } : {}),
							...(options.limit === undefined ? {} : { limit: options.limit - spent }),
						},
					);
					spent += totalCost(usages) ?? 0;
					// stopped before it began, or in the middle: a run that was cut short measured nothing
					if (!done || (signal?.aborted && done.status === 'stopped')) return runs;
					if (options.limit !== undefined && done.status === 'stopped') {
						options.onLimit?.(spent);
						return runs;
					}
					const sum = (pick: (usage: Usage) => number) => usages.reduce((total, usage) => total + pick(usage), 0);
					const result: Result = {
						flow: item.flow.id,
						bug: bug?.id ?? null,
						status: done.status,
						seconds: (Date.now() - started) / 1000,
						inputTokens: sum((u) => u.inputTokens + (u.cacheReadTokens ?? 0) + (u.cacheWriteTokens ?? 0)),
						outputTokens: sum((u) => u.outputTokens),
						cost: totalCost(usages),
						failedChecks: done.failed.map((check) => check.id),
						...(done.failed.length
							? { evidence: done.failed.map((check) => ({ check: check.id, saw: check.evidence })) }
							: {}),
						...(done.stopped ? { stopped: done.stopped } : {}),
						...(done.reason ? { reason: done.reason } : {}),
					};
					runs.push(result);
					options.onRun?.(result, runs);
				}
			}
		}
		return runs;
	} finally {
		for (const [name, value] of before) {
			if (value === undefined) delete process.env[name];
			else process.env[name] = value;
		}
	}
}
