import { expect, test } from 'vitest';
import { coverage, isTestEnvironment, parseBreaks, strategies, variantFlow, writeBreaks } from './breaks.js';
import type { Executor } from './executor.js';
import { parseFlow } from './flow.js';
import type { JobEventData } from './job.js';
import { parseProjectConfig } from './project.js';
import { RunControl, runFlow } from './run.js';

const flow = parseFlow(`
id: checkout
title: Check out
goal: Buy what is in the cart
steps:
  - { id: cart, do: Open the cart }
  - { id: pay, do: Pay with the test card }
checks:
  - { id: number, expect: An order number is shown }
never:
  - { id: no-unpaid-order, expect: An order exists without a payment }
`);

const breaks = parseBreaks(`
flow: checkout
variants:
  - id: pay-twice
    title: Pay twice
    strategy: sequence-double-submit
    step: pay
    steps:
      - { id: cart, do: Open the cart }
      - { id: pay, do: Press Pay twice quickly }
    checks:
      - { id: one-order, expect: Exactly one order was made }
  - id: pay-as-visitor
    title: Pay without logging in
    strategy: role-visitor
    step: pay
    role: visitor
    steps:
      - { id: pay, do: Open /checkout and press Pay, mayRefuse: true }
      - { id: after, do: Open the orders page }
    checks:
      - { id: login, expect: The login page is shown }
    faults:
      - { kind: slow, ms: 2000, from: pay }
skipped:
  - { strategy: input-empty, step: cart, why: The cart page has no field }
`);

test('a variant runs as a flow under the never rules of the flow it attacks', () => {
	const [twice, visitor] = breaks.variants;
	if (!twice || !visitor) throw new Error('two variants');
	expect(variantFlow(flow, twice)).toMatchObject({
		id: 'checkout',
		title: 'Pay twice',
		never: [{ id: 'no-unpaid-order', expect: 'An order exists without a payment' }],
	});
	expect(variantFlow(flow, twice).role).toBeUndefined();
	// an attempt as a visitor is logged in as nobody, whatever role the flow or the attempt names
	expect(variantFlow(flow, visitor).role).toBeUndefined();
	expect(variantFlow({ ...flow, role: 'admin' }, visitor).role).toBeUndefined();
	expect(variantFlow({ ...flow, role: 'admin' }, twice).role).toBe('admin');
	// what is written is read back the same
	expect(parseBreaks(writeBreaks(breaks))).toEqual(breaks);
});

test('coverage has a cell per strategy and step, and says what each stands at', () => {
	const cells = coverage(flow, breaks, { 'pay-twice': 'broke', 'pay-as-visitor': 'held' });
	expect(cells).toHaveLength(strategies.length * 2);
	const cell = (strategy: string, step: string) => cells.find((c) => c.strategy === strategy && c.step === step);
	expect(cell('sequence-double-submit', 'pay')).toMatchObject({ state: 'broke', variants: ['pay-twice'] });
	expect(cell('role-visitor', 'pay')?.state).toBe('held');
	expect(cell('input-empty', 'cart')).toMatchObject({ state: 'na', why: 'The cart page has no field' });
	expect(cell('input-empty', 'pay')?.state).toBe('none');
	// an attempt that could not be carried out says nothing about the app
	expect(coverage(flow, breaks, { 'pay-twice': 'stuck' }).find((c) => c.variants.includes('pay-twice'))?.state).toBe(
		'untried',
	);
	expect(coverage(flow, null, {}).every((c) => c.state === 'none')).toBe(true);
});

test('break attempts run only where the config or the address says it is a test environment', () => {
	const config = (text: string) => parseProjectConfig(text);
	expect(isTestEnvironment(config('baseUrl: http://localhost:3000'))).toBe(true);
	expect(isTestEnvironment(config('baseUrl: http://shop.test'))).toBe(true);
	expect(isTestEnvironment(config('baseUrl: https://shop.example.com'))).toBe(false);
	expect(isTestEnvironment(config('baseUrl: https://staging.example.com\nenvironment: test'))).toBe(true);
	expect(isTestEnvironment(config('baseUrl: http://localhost:3000\nenvironment: production'))).toBe(false);
});

/** An executor that answers from a table, and records what it was asked. */
function tabled(steps: Record<string, { ok: boolean; refused?: boolean }>, checks: Record<string, boolean>) {
	const asked: string[] = [];
	const executor: Executor = {
		name: 'table',
		open: async (context) => {
			asked.push(`open ${JSON.stringify(context.faults ?? [])}`);
		},
		act: async (step) => {
			asked.push(`act ${step.id}`);
			return steps[step.id] ?? { ok: true };
		},
		check: async (check) => {
			asked.push(`${check.never ? 'never' : 'check'} ${check.id}`);
			return { passed: checks[check.id] ?? true, evidence: 'seen' };
		},
		oracles: async () => [{ id: 'no-server-error', passed: checks['no-server-error'] ?? true, evidence: 'seen' }],
		close: async () => {},
	};
	return { executor, asked };
}

async function run(variantId: string, steps = {}, checks = {}) {
	const variant = breaks.variants.find((v) => v.id === variantId);
	if (!variant) throw new Error(variantId);
	const { executor, asked } = tabled(steps, checks);
	const events: JobEventData[] = [];
	const status = await runFlow({
		flow: variantFlow(flow, variant),
		executor,
		baseUrl: 'http://x.test',
		control: new RunControl(),
		emit: (event) => events.push(event),
		faults: variant.faults,
	});
	return { status, asked, events };
}

test('a step the app refuses ends the steps when that is allowed, and the checks decide', async () => {
	const { status, asked, events } = await run('pay-as-visitor', { pay: { ok: false, refused: true } });
	expect(status).toBe('passed');
	expect(asked).toEqual([
		'open [{"kind":"slow","ms":2000,"from":"pay"}]',
		'act pay',
		// the step after the refused one is left out
		'check login',
		'never no-unpaid-order',
	]);
	expect(events.filter((event) => event.type === 'step').map((event) => event.state)).toEqual(['started', 'refused']);
	expect(
		events.filter((event) => event.type === 'check').map((event) => `${event.kind ?? 'check'} ${event.checkId}`),
	).toEqual(['check login', 'never no-unpaid-order', 'oracle no-server-error']);
});

test('a refusal fails the run when the step was not marked, and so does a step that cannot be done at all', async () => {
	expect((await run('pay-twice', { pay: { ok: false, refused: true } })).status).toBe('failed');
	expect((await run('pay-as-visitor', { pay: { ok: false } })).status).toBe('failed');
});

test('a never rule that is reached, or an oracle that saw something, fails the run', async () => {
	expect((await run('pay-twice')).status).toBe('passed');
	expect((await run('pay-twice', {}, { 'no-unpaid-order': false })).status).toBe('failed');
	expect((await run('pay-twice', {}, { 'no-server-error': false })).status).toBe('failed');
});
