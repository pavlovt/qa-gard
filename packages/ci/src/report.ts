import { readFileSync } from 'node:fs';
import type { AttemptOutcome, JobStatus, Text } from '@qa-gard/core';

/** What one run of the suite came to. */
export type SuiteResult = {
	flow: string;
	title: string;
	/** The id of the break attempt, when the run is one. */
	variant?: string;
	status: JobStatus;
	/** For a break attempt: whether the app held up, broke, or the attempt could not be carried out. */
	outcome?: AttemptOutcome;
	/** The checks that did not pass, with what was seen. */
	failed: { id: string; kind: 'check' | 'never' | 'oracle'; expect: string; evidence: string }[];
	/** The step the run stopped at, when it did. */
	stopped?: { step: string; note: string };
	/** Why the run ended without a verdict. */
	reason?: string;
	cost: number | null;
	seconds: number;
};

// qa-gard's own sentences are the dashboard's English messages: one place for the wording
const messages: Record<string, unknown> = JSON.parse(
	readFileSync(new URL('../../../apps/dashboard/messages/en.json', import.meta.url), 'utf8'),
);

/** Words for a log or a report: the model's as they are, qa-gard's own in English. */
export function plain(text: Text | undefined): string {
	if (text === undefined) return '';
	if (typeof text === 'string') return text;
	const template = messages[`msg_${text.code}`];
	if (typeof template !== 'string') return `${text.code}${text.params ? ` ${JSON.stringify(text.params)}` : ''}`;
	return template.replace(/\{(\w+)\}/g, (_match, name: string) => String(text.params?.[name] ?? ''));
}

/** A run that counts as good: a flow that passed, or a break attempt the app held up against. */
const good = (result: SuiteResult) => result.status === 'passed';
/** A run that ended against the app: a check failed, or a step of a flow could not be done. */
const bad = (result: SuiteResult) => result.status === 'failed' && result.outcome !== 'stuck';

/**
 * The exit code of a suite: 0 when everything passed; 1 when a run ended against the app;
 * 2 when none did but something has no verdict (an error, a break attempt that could not
 * be carried out, nothing to run).
 */
export function exitCode(results: SuiteResult[]): 0 | 1 | 2 {
	if (results.some(bad)) return 1;
	return results.length > 0 && results.every(good) ? 0 : 2;
}

const word = (result: SuiteResult) =>
	result.variant
		? result.outcome === 'held'
			? 'held'
			: result.outcome === 'broke'
				? 'BROKE'
				: result.outcome === 'stuck'
					? 'could not be tried'
					: result.status
		: result.status === 'passed'
			? 'passed'
			: result.status === 'failed'
				? 'FAILED'
				: result.status;

const mark = (result: SuiteResult) => (good(result) ? '✅' : bad(result) ? '❌' : '⚠️');
/**
 * Words that came from the tested page, a model or a command, as text and nothing else: no
 * HTML, no Markdown, no mention of a person, no line of their own. A report is read on
 * GitHub, where any of those would let a page write into the report itself.
 */
export function inert(text: string, most = 600) {
	const line = text.replace(/\s+/g, ' ').trim();
	const cut = line.length > most ? `${line.slice(0, most)}…` : line;
	return (
		cut
			// GitHub looks for `@name` and `#12` in the text it has drawn, where `&#64;` is an `@`
			// again: what follows is parted from it by a space that has no width
			.replace(/[\\`*_[\]<>|#~&@]/g, (character) =>
				character === '@' || character === '#'
					? `&#${character.charCodeAt(0)};&#8203;`
					: `&#${character.charCodeAt(0)};`,
			)
			// an address is not made into a link, with its scheme or as a bare `www.`
			.replace(/:\/\//g, '&#58;//')
			.replace(/\bwww\./gi, (www) => `${www.slice(0, 3)}&#46;`)
			// nor is `GH-12` made into a reference to an issue
			.replace(/\bGH-(?=\d)/gi, (gh) => `${gh}&#8203;`)
	);
}
const cell = inert;
/**
 * An id between backticks. The name of a flow file that could not be read was checked by
 * nobody: a backtick in it would end the code, and a bar the cell of the table.
 */
const ticked = (id: string) => `\`${id.replace(/[`|\s]+/g, ' ').slice(0, 200)}\``;
const money = (cost: number | null) => (cost === null ? '?' : `$${cost.toFixed(2)}`);

/** The report as Markdown, short enough for a comment on a pull request. */
export function markdown(results: SuiteResult[], options: { baseUrl: string }): string {
	const flows = results.filter((result) => !result.variant);
	const attempts = results.filter((result) => result.variant);
	const total = results.reduce<number | null>(
		(sum, result) => (sum === null || result.cost === null ? null : sum + result.cost),
		0,
	);
	const code = exitCode(results);
	const totals = [
		flows.length ? `${flows.filter(good).length} of ${flows.length} flows passed` : '',
		attempts.length
			? `${attempts.filter(good).length} of ${attempts.length} break attempts held, ${attempts.filter((a) => a.outcome === 'broke').length} broke`
			: '',
	].filter(Boolean);
	const lines = [
		`## qa-gard: ${code === 0 ? 'all passed' : code === 1 ? 'something failed' : 'no verdict'}`,
		'',
		`${totals.join('; ')}. Tested at ${options.baseUrl}, ${money(total)} at list prices.`,
		'',
		'| | Run | Result | Time | Cost |',
		'|---|---|---|---|---|',
		...results.map(
			(result) =>
				`| ${mark(result)} | ${cell(result.title)}${result.variant ? ` (break attempt on ${ticked(result.flow)})` : ` (${ticked(result.flow)})`} | ${word(result)} | ${Math.round(result.seconds)} s | ${money(result.cost)} |`,
		),
	];
	const details = results.filter((result) => !good(result));
	if (details.length) lines.push('', '### What went wrong');
	for (const result of details) {
		lines.push(
			'',
			`**${inert(result.title)}**${result.variant ? ` (${ticked(result.flow)} / ${ticked(result.variant)})` : ` (${ticked(result.flow)})`}`,
			'',
		);
		if (result.reason) lines.push(`- No verdict: ${inert(result.reason)}`);
		if (result.stopped)
			lines.push(`- Stopped at the step ${ticked(result.stopped.step)}: ${inert(result.stopped.note)}`);
		for (const check of result.failed) {
			const label = check.kind === 'never' ? 'Never: ' : check.kind === 'oracle' ? 'Always: ' : '';
			lines.push(`- ${label}${inert(check.expect)}`, `  - ${inert(check.evidence)}`);
		}
	}
	return `${lines.join('\n')}\n`;
}
