import { expect, test } from 'vitest';
import { entriesOf, entryOf, splitEntry } from './device.js';
import { parseFlow, writeFlow } from './flow.js';

test('a run on a phone is named by its flow and the screen, and a desktop run by the flow alone', () => {
	expect(entryOf('pay')).toBe('pay');
	expect(entryOf('pay', 'phone')).toBe('pay@phone');
	expect(splitEntry('pay@phone')).toEqual({ flow: 'pay', device: 'phone' });
	expect(splitEntry('pay')).toEqual({ flow: 'pay', device: 'desktop' });
	// what is no screen is not taken for one
	expect(splitEntry('pay@watch')).toEqual({ flow: 'pay@watch', device: 'desktop' });
});

test('a set has every flow on the first screen, then on the next, without the flows that are not for it', () => {
	const flows = [
		{ id: 'pay' },
		{ id: 'admin', devices: ['desktop' as const] },
		{ id: 'menu', devices: ['phone' as const] },
	];
	expect(entriesOf(flows, ['desktop', 'phone'])).toEqual(['pay', 'admin', 'pay@phone', 'menu@phone']);
	expect(entriesOf(flows, ['phone', 'phone'])).toEqual(['pay@phone', 'menu@phone']);
});

test('a flow keeps the screens it is for, and says nothing when it is for all of them', () => {
	const text =
		'id: pay\ntitle: Pay\ngoal: Pay\nsteps:\n  - { id: go, do: Press Pay }\nchecks:\n  - { id: paid, expect: It is paid }\n';
	expect(parseFlow(text).devices).toBeUndefined();
	expect(writeFlow(parseFlow(text))).not.toContain('devices');
	const phone = parseFlow(`${text}devices: [phone]\n`);
	expect(phone.devices).toEqual(['phone']);
	expect(parseFlow(writeFlow(phone)).devices).toEqual(['phone']);
	expect(() => parseFlow(`${text}devices: []\n`)).toThrow();
	expect(() => parseFlow(`${text}devices: [watch]\n`)).toThrow();
});
