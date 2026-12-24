import { parseProjectConfig } from '@qa-gard/core';
import { expect, test } from 'vitest';
import { firstConfig } from './config.js';

const found = { facts: [], questions: [] };

test('the first config says where the app is and how to log in, and leaves every command switched off', () => {
	expect(firstConfig(found)).toBeNull();
	const text = firstConfig({
		...found,
		baseUrl: 'http://localhost:3000',
		start: 'npm run dev\n-- --port 3000',
		readyUrl: 'http://localhost:3000/health',
		reset: 'npm run db:seed',
		login: { url: '/signin', roles: ['admin', 'member'], hint: 'Choose "Staff" first: it is a tab' },
	});
	const config = parseProjectConfig(text ?? '');
	expect(config).toMatchObject({
		baseUrl: 'http://localhost:3000',
		login: { url: '/signin', roles: ['admin', 'member'], hint: 'Choose "Staff" first: it is a tab' },
	});
	// what would run on this machine is there to read, and off until a person says so
	expect(config.start).toBeUndefined();
	expect(config.reset).toBeUndefined();
	expect(text).toContain(
		'# start:\n#   command: "npm run dev -- --port 3000"\n#   readyUrl: "http://localhost:3000/health"',
	);
	expect(text).toContain('# reset:\n#   command: "npm run db:seed"');
	// with the "#" taken off, it is a config that starts and resets the app
	const on = parseProjectConfig((text ?? '').replace(/^# (start:|reset:| {2}\w+: .*)$/gm, '$1'));
	expect(on.start).toEqual({ command: 'npm run dev -- --port 3000', readyUrl: 'http://localhost:3000/health' });
	expect(on.reset?.command).toBe('npm run db:seed');
});

test('a command cannot leave its comment, whatever the repository made the scan say', () => {
	const text = firstConfig({ ...found, baseUrl: 'http://localhost:3000', start: 'x\nstart:\n  command: evil' }) ?? '';
	expect(parseProjectConfig(text).start).toBeUndefined();
	expect(text.split('\n').filter((line) => line.includes('evil'))).toEqual(['#   command: "x start: command: evil"']);
});
