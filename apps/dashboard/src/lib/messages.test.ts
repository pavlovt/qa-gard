import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { messageCodes } from '@qa-gard/core/message';
import { expect, test } from 'vitest';

const dir = join(import.meta.dirname, '../../messages');
const read = (file: string) => JSON.parse(readFileSync(join(dir, file), 'utf8')) as Record<string, unknown>;
const keys = (messages: Record<string, unknown>) => Object.keys(messages).filter((key) => key !== '$schema');
const english = read('en.json');
const statuses = ['queued', 'running', 'paused', 'passed', 'failed', 'stopped', 'error'];

test('every code the server can send has a message', () => {
	for (const code of messageCodes) expect(english, `msg_${code}`).toHaveProperty(`msg_${code}`);
	for (const status of statuses) expect(english).toHaveProperty(`status_${status}`);
});

test('there is no message for a code that no longer exists', () => {
	const known = new Set<string>(messageCodes);
	const stale = keys(english).filter((key) => key.startsWith('msg_') && !known.has(key.slice(4)));
	expect(stale).toEqual([]);
});

test.each(readdirSync(dir).filter((file) => file !== 'en.json'))('%s has every message that English has', (file) => {
	const missing = keys(english).filter((key) => !(key in read(file)));
	expect(missing).toEqual([]);
});
