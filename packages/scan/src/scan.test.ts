import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import type Anthropic from '@anthropic-ai/sdk';
import { type JobEventData, RunControl, runTask } from '@qa-gard/core';
import { afterAll, beforeAll, expect, test } from 'vitest';
import { isSecret, Refused, Repository } from './repository.js';
import type { ScanClient } from './agent.js';
import { type ScanResult, scanRepository } from './scan.js';

let root: string;
const file = (path: string, content: string) => {
	mkdirSync(dirname(join(root, path)), { recursive: true });
	writeFileSync(join(root, path), content);
};

beforeAll(() => {
	root = mkdtempSync(join(tmpdir(), 'qa-gard-scan-'));
	file('README.md', '# Shop\n\nStart with `npm run dev`, on http://localhost:3000.\n');
	file('src/routes/login.ts', "export const path = '/login';\n// email and password\n");
	file('.env', 'DATABASE_PASSWORD=hunter2\n');
	file('.env.example', 'DATABASE_PASSWORD=\n');
	file('config/secrets.json', '{"key":"abc"}');
	file('node_modules/left-pad/index.js', 'module.exports = 1;\n');
});
afterAll(() => rmSync(root, { recursive: true, force: true }));

test('the repository is listed and read without dependencies and without secrets', () => {
	const repository = new Repository(root);
	expect(repository.list().split('\n')).toEqual(['.env.example', 'README.md', 'src/routes/login.ts']);
	expect(repository.read('src/routes/login.ts')).toBe(
		"1\texport const path = '/login';\n2\t// email and password\n3\t",
	);
	expect(repository.read('README.md', 3, 1)).toContain('3\tStart with');
	expect(repository.search('password')).toBe(
		'.env.example:1: DATABASE_PASSWORD=\nsrc/routes/login.ts:2: // email and password',
	);
});

test('a secret file, a dependency and a path outside the repository are refused', () => {
	const repository = new Repository(root);
	for (const path of [
		'.env',
		'config/secrets.json',
		'node_modules/left-pad/index.js',
		'../outside.txt',
		'/etc/passwd',
	]) {
		expect(() => repository.read(path), path).toThrow(Refused);
	}
	expect(() => repository.list('..')).toThrow(Refused);
});

test('what may hold a secret is recognised by its name', () => {
	for (const path of ['.env', '.env.production', 'deploy/server.pem', 'id_rsa', '.npmrc', 'aws-credentials.json']) {
		expect(isSecret(path), path).toBe(true);
	}
	for (const path of ['.env.example', 'src/env.ts', 'docs/secrets.md', 'src/credentials.ts']) {
		expect(isSecret(path), path).toBe(false);
	}
});

type Call = { name: string; input: unknown };
/** A model that answers from a script, and records the tool results it was given. */
function scripted(turns: Call[][]) {
	const seen: string[] = [];
	let id = 0;
	const client: ScanClient = {
		create: async (params) => {
			const last = params.messages.at(-1);
			if (last && Array.isArray(last.content)) {
				seen.push(
					last.content
						.map((block) => (block.type === 'tool_result' ? `${block.is_error ? 'ERROR ' : ''}${block.content}` : ''))
						.join('\n'),
				);
			}
			const turn = turns.shift();
			if (!turn) throw new Error('The script has no more turns');
			return {
				content: turn.map((call) => ({
					type: 'tool_use',
					id: `call_${++id}`,
					...call,
				})) as Anthropic.Message['content'],
				usage: { input_tokens: 10, output_tokens: 5 } as Anthropic.Message['usage'],
			};
		},
	};
	return { client, seen };
}

const found: ScanResult = {
	facts: [
		{
			id: 'login-page',
			topic: 'login',
			fact: 'Users log in at /login with email and password.',
			source: 'file:src/routes/login.ts',
		},
	],
	questions: [
		{
			id: 'test-accounts',
			topic: 'login',
			question: 'Which accounts may tests use?',
			why: 'Flows that need a login need one.',
		},
	],
	baseUrl: 'http://localhost:3000',
	start: 'npm run dev',
};

test('a scan reads through the tools, is told what is refused, and returns what the model saved', async () => {
	const { client, seen } = scripted([
		[{ name: 'list_files', input: {} }],
		[
			{ name: 'read_file', input: { path: 'README.md' } },
			{ name: 'read_file', input: { path: '.env' } },
		],
		// a model that sends something invalid is told what, and may correct it
		[
			{
				name: 'save_model',
				input: { facts: [{ id: 'Bad Id', topic: 'login', fact: 'x', source: 'somewhere' }], questions: [] },
			},
		],
		[{ name: 'save_model', input: found }],
	]);
	const events: JobEventData[] = [];
	let result: ScanResult | undefined;
	const status = await runTask(
		new RunControl(),
		(event) => events.push(event),
		async (task) => {
			result = await scanRepository({ root, model: 'scan-model', client }, task);
		},
	);

	expect(status).toBe('passed');
	expect(result).toEqual(found);
	expect(seen[0]).toContain('README.md');
	expect(seen[1]).toContain('Start with `npm run dev`');
	expect(seen[1]).toContain('ERROR .env may hold secrets');
	expect(seen[1]).not.toContain('hunter2');
	expect(seen[2]).toContain('ERROR Not saved');
	const logs = events.flatMap((event) =>
		event.type === 'log' && typeof event.message !== 'string' ? [event.message.code] : [],
	);
	expect(logs).toEqual(['scan_listed', 'scan_read', 'scan_refused', 'scan_saved']);
});

test('a scan that never saves ends as an error, and one that is stopped ends as stopped', async () => {
	const endless = (): ScanClient => ({
		create: async () => ({
			content: [{ type: 'text', text: 'Thinking.' }] as Anthropic.Message['content'],
			usage: { input_tokens: 1, output_tokens: 1 } as Anthropic.Message['usage'],
		}),
	});
	const events: JobEventData[] = [];
	const status = await runTask(
		new RunControl(),
		(event) => events.push(event),
		async (task) => {
			await scanRepository({ root, model: 'm', client: endless(), maxTurns: 2 }, task);
		},
	);
	expect(status).toBe('error');
	expect(events.at(-1)).toEqual({ type: 'status', status: 'error', reason: { code: 'scan_gave_up' } });

	const control = new RunControl();
	const stopping: ScanClient = {
		create: async () => {
			control.stop();
			return new Promise(() => {});
		},
	};
	expect(
		await runTask(
			control,
			() => {},
			(task) => scanRepository({ root, model: 'm', client: stopping }, task).then(() => {}),
		),
	).toBe('stopped');
});
