import { expect, test } from 'vitest';
import type { Executor } from './executor.js';
import { type Flow, parseFlow } from './flow.js';
import type { JobEventData } from './job.js';
import { RunControl, runFlow } from './run.js';

const flow: Flow = parseFlow(`
id: guest-checkout
title: Guest checkout
goal: Buy one item as a guest
steps:
  - { id: add, do: Add the first product to the cart }
  - { id: pay, do: Pay with the test card }
checks:
  - { id: number, expect: The page shows an order number }
  - { id: email, expect: A confirmation email arrived }
`);

/** An executor that does what the test tells it, and records what it was asked. */
function fake(over: Partial<Executor> = {}) {
	const calls: string[] = [];
	const executor: Executor = {
		name: 'fake',
		open: async () => {
			calls.push('open');
		},
		act: async (step) => {
			calls.push(step.id);
			return { ok: true };
		},
		check: async (check) => {
			calls.push(check.id);
			return { passed: true, evidence: 'seen' };
		},
		close: async () => {
			calls.push('close');
		},
		...over,
	};
	return { executor, calls };
}

function run(executor: Executor, control = new RunControl()) {
	const events: JobEventData[] = [];
	const result = runFlow({ flow, executor, baseUrl: 'http://localhost:1', control, emit: (e) => events.push(e) });
	return { result, events, control };
}

const statuses = (events: JobEventData[]) => events.flatMap((e) => (e.type === 'status' ? [e.status] : []));

test('a run passes when every check passes', async () => {
	const { executor, calls } = fake();
	const { result, events } = run(executor);

	expect(await result).toBe('passed');
	expect(calls).toEqual(['open', 'add', 'pay', 'number', 'email', 'close']);
	expect(statuses(events)).toEqual(['running', 'passed']);
});

test('one failed check fails the run, and the other checks are still evaluated', async () => {
	const { executor, calls } = fake({
		check: async (check) => ({ passed: check.id !== 'number', evidence: 'looked' }),
	});
	const { result, events } = run(executor);

	expect(await result).toBe('failed');
	expect(events.filter((e) => e.type === 'check')).toHaveLength(2);
	expect(calls.at(-1)).toBe('close');
});

test('a step that cannot be done fails the run before any check', async () => {
	const { executor, calls } = fake({ act: async () => ({ ok: false, note: 'no such button' }) });
	const { result, events } = run(executor);

	expect(await result).toBe('failed');
	expect(events.some((e) => e.type === 'check')).toBe(false);
	expect(calls).toEqual(['open', 'close']);
});

test('an executor that throws ends the run as an error, with the message', async () => {
	const { executor } = fake({
		act: async () => {
			throw new Error('browser crashed');
		},
	});
	const { result, events } = run(executor);

	expect(await result).toBe('error');
	expect(events.at(-1)).toEqual({
		type: 'status',
		status: 'error',
		reason: { code: 'unexpected', params: { detail: 'browser crashed' } },
	});
});

test('a pause holds the run between steps until it is resumed', async () => {
	const control = new RunControl();
	const { executor, calls } = fake({
		act: async (step) => {
			calls.push(step.id);
			if (step.id === 'add') control.pause();
			return { ok: true };
		},
	});
	const { result, events } = run(executor, control);

	await expect.poll(() => statuses(events)).toEqual(['running', 'paused']);
	expect(calls).toEqual(['open', 'add']);

	control.resume();
	expect(await result).toBe('passed');
	expect(statuses(events)).toEqual(['running', 'paused', 'running', 'passed']);
});

test('a stop ends the run, also while it is paused', async () => {
	const control = new RunControl();
	const { executor, calls } = fake({
		act: async (step) => {
			calls.push(step.id);
			control.pause();
			return { ok: true };
		},
	});
	const { result, events } = run(executor, control);

	await expect.poll(() => statuses(events)).toEqual(['running', 'paused']);
	control.stop();

	expect(await result).toBe('stopped');
	expect(control.signal.aborted).toBe(true);
	expect(calls).toEqual(['open', 'add', 'close']);
});

test('a stop does not wait for a step that never returns', async () => {
	const { executor, calls } = fake({ act: () => new Promise(() => {}) });
	const { result, events, control } = run(executor);

	await expect.poll(() => events.some((e) => e.type === 'step')).toBe(true);
	control.stop();

	expect(await result).toBe('stopped');
	expect(calls).toEqual(['open', 'close']);
});

test('a stop with a reason ends the run with that reason, and one without it has none', async () => {
	const last = (events: JobEventData[]) => events.findLast((event) => event.type === 'status');
	const reason = { code: 'limit_reached', params: { limit: '1.00', spent: '1.20' } } as const;

	const stopped = fake({ act: () => new Promise(() => {}) });
	const first = run(stopped.executor);
	await expect.poll(() => first.events.some((e) => e.type === 'step')).toBe(true);
	first.control.stop(reason);
	// the first stop is the one that counts
	first.control.stop();
	expect(await first.result).toBe('stopped');
	expect(last(first.events)).toEqual({ type: 'status', status: 'stopped', reason });

	// an executor may stop the run from inside a call, before anything waits for that call
	const control = new RunControl();
	const second = run(
		fake({
			act: () => {
				control.stop();
				return Promise.reject(new Error('cut off'));
			},
		}).executor,
		control,
	);
	expect(await second.result).toBe('stopped');
	expect(last(second.events)).toEqual({ type: 'status', status: 'stopped' });
});

test('a flow file with a repeated id is refused', () => {
	expect(() =>
		parseFlow(`
id: x
title: X
goal: G
steps: [{ id: a, do: one }, { id: a, do: two }]
checks: [{ id: c, expect: something }]
`),
	).toThrow("The id 'a' is used twice");
});

test('a step that fails can be tried again with new words, and the run goes on', async () => {
	const done: string[] = [];
	const executor: Executor = {
		name: 'literal',
		open: async () => {},
		act: async (step) => {
			done.push(step.do);
			return { ok: !step.do.includes('wrong') };
		},
		check: async () => ({ passed: true, evidence: 'seen' }),
		close: async () => {},
	};
	const flow = parseFlow(
		'id: f\ntitle: F\ngoal: G\nsteps:\n  - { id: a, do: the wrong thing }\n  - { id: b, do: next }\nchecks:\n  - { id: c, expect: fine }',
	);
	const asked: string[] = [];
	const events: JobEventData[] = [];
	const status = await runFlow({
		flow,
		executor,
		baseUrl: 'http://x.test',
		control: new RunControl(),
		emit: (event) => events.push(event),
		retry: async (step) => {
			asked.push(step.do);
			return { ...step, do: 'the right thing' };
		},
	});
	expect(status).toBe('passed');
	expect(asked).toEqual(['the wrong thing']);
	expect(done).toEqual(['the wrong thing', 'the right thing', 'next']);
	expect(events.filter((event) => event.type === 'step').map((event) => `${event.stepId} ${event.state}`)).toEqual([
		'a started',
		'a failed',
		'a started',
		'a done',
		'b started',
		'b done',
	]);

	// without new words the step fails the run, as it does in a run of the suite
	expect(
		await runFlow({
			flow,
			executor,
			baseUrl: 'http://x.test',
			control: new RunControl(),
			emit: () => {},
			retry: async () => null,
		}),
	).toBe('failed');
});
