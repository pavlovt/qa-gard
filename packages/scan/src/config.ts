import { parseProjectConfig } from '@qa-gard/core';
import type { ScanResult } from './scan.js';

/** A value on one line, quoted so that YAML reads it as the text it is. */
const text = (value: string) => JSON.stringify(value.replace(/\s+/g, ' ').trim());

const off = (lines: string[]) => lines.map((line) => `# ${line}`);

/**
 * The first `config.yml` of a project, from what a scan read in the repository, or null when
 * the scan did not find where the app answers. What only describes the app (its address, how
 * to log in) is written as it is. What qa-gard would execute (the commands that start the app
 * and reset its data) is written switched off, for a person to read and switch on: a scan
 * reads files that anyone who can change the repository wrote.
 */
export function firstConfig(scan: ScanResult): string | null {
	if (!scan.baseUrl) return null;
	const lines = [
		'# Written by the scan, from what it read in the repository. It did not run the app:',
		'# check every line.',
		`baseUrl: ${text(scan.baseUrl)}`,
	];
	if (scan.start) {
		lines.push(
			'',
			'# How the scan thinks the app is started. With the "#" taken off these lines, qa-gard',
			'# starts the app itself before a run, and ends it afterwards. Read the command first:',
			'# it runs on this machine.',
			...off([
				'start:',
				`  command: ${text(scan.start)}`,
				...(scan.readyUrl ? [`  readyUrl: ${text(scan.readyUrl)}`] : []),
			]),
		);
	}
	if (scan.reset) {
		lines.push(
			'',
			'# How the scan thinks the test data is put back. With the "#" taken off, it runs before',
			'# every run. It wipes data: read the command first.',
			...off(['reset:', `  command: ${text(scan.reset)}`]),
		);
	}
	const login = scan.login;
	if (login && (login.roles?.length || login.url)) {
		lines.push(
			'',
			'# Which roles start a run logged in. Their accounts are not in this file: give each role',
			'# one on the project page.',
			'login:',
			...(login.url ? [`  url: ${text(login.url)}`] : []),
			`  roles: [${(login.roles ?? []).join(', ')}]`,
			...(login.hint ? [`  hint: ${text(login.hint)}`] : []),
		);
	}
	const whole = `${lines.join('\n')}\n`;
	try {
		parseProjectConfig(whole);
		return whole;
	} catch {
		// something the scan said does not fit a config: the address alone does, or nothing is written
		const least = `${lines.slice(0, 3).join('\n')}\n`;
		try {
			parseProjectConfig(least);
			return least;
		} catch {
			return null;
		}
	}
}
