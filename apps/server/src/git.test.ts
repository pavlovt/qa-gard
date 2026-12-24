import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { afterAll, beforeAll, expect, test, vi } from 'vitest';
import { GitService } from './git.js';

// starting git takes a while, on Windows above all
vi.setConfig({ testTimeout: 60_000 });

const root = mkdtempSync(join(tmpdir(), 'qa-gard-git-'));
const config = join(root, 'gitconfig');
const slashed = (file: string) => file.replaceAll('\\', '/');
const base = '[user]\n\tname = Test\n\temail = test@example.invalid\n';

// only the config made here: the machine's own must not decide what these tests see
const before = { ...process.env };
beforeAll(() => {
	writeFileSync(config, base);
	process.env.GIT_CONFIG_GLOBAL = config;
	process.env.GIT_CONFIG_NOSYSTEM = '1';
	delete process.env.GIT_SSH;
	delete process.env.GIT_SSH_COMMAND;
});
afterAll(() => {
	process.env = before;
	rmSync(root, { recursive: true, force: true, maxRetries: 5 });
});

const run = (cwd: string, ...args: string[]) => {
	const { GIT_DIR: _, ...env } = process.env;
	return execFileSync('git', args, { cwd, env, encoding: 'utf8', stdio: 'pipe' });
};

/** A bare repository that stands for the server's, and a clone to push commits to it from. */
function remote() {
	const at = mkdtempSync(join(root, 'repo-'));
	const bare = join(at, 'remote.git');
	const work = join(at, 'work');
	run(at, 'init', '--quiet', '--bare', '--initial-branch=main', bare);
	run(at, 'clone', '--quiet', bare, work);
	const push = (text: string, branch = 'main') => {
		writeFileSync(join(work, 'app.txt'), text);
		run(work, 'add', '-A');
		run(work, 'commit', '--quiet', '-m', text);
		run(work, 'push', '--quiet', 'origin', `HEAD:refs/heads/${branch}`);
		return run(work, 'rev-parse', 'HEAD').trim();
	};
	const first = push('one');
	return {
		at,
		work,
		push,
		first,
		url: pathToFileURL(bare).href,
		repo: join(at, 'repos', 'project'),
		group: (name: string) => join(at, 'groups', name, 'code'),
	};
}

function local() {
	const git = new GitService();
	git.protocols = ['https', 'ssh', 'file'];
	return git;
}

test('only https, ssh and user@host:path are taken as an address, and no password', () => {
	const git = new GitService();
	for (const url of [
		'https://github.com/owner/repo.git',
		'https://git.example.com:8443/group/sub/repo',
		'https://[::1]/repo.git',
		'ssh://git@github.com/owner/repo.git',
		'ssh://host.example:2222/~user/repo',
		'git@github.com:owner/repo.git',
		'deploy@10.0.0.1:/srv/repo.git',
	]) {
		expect(() => git.checkUrl(url), url).not.toThrow();
	}
	for (const url of [
		'',
		'-oProxyCommand=x',
		'--upload-pack=x',
		'http://host/repo',
		'git://host/repo',
		'file:///srv/repo.git',
		'/srv/repo.git',
		'../repo',
		'C:/repo',
		'ext::sh -c id',
		'ext::git-upload-pack',
		'https://host',
		'https://user@host/repo',
		'https://user:secret@host/repo',
		'https://host\\@other/repo',
		'https://host/repo?token=secret',
		'https://host/repo#x',
		'https://host/re po',
		'https://host/repo\n',
		'https://host/repo%0a',
		'https://-host/repo',
		'ssh://user:secret@host/repo',
		'ssh://-oProxyCommand=x/repo',
		'ssh://%2DoProxyCommand=x/repo',
		'ssh://-l@host/repo',
		'ssh://host:-1/repo',
		'git@-oProxyCommand=x:repo',
		'-oX@host:repo',
		'git@host:-oX',
		'git@host::repo',
		'git@host://repo',
		'user:secret@host:repo',
		`https://host/${'a'.repeat(3000)}`,
	]) {
		expect(() => git.checkUrl(url), JSON.stringify(url)).toThrow(
			expect.objectContaining({ code: 'git_url_invalid', message: 'git_url_invalid', params: undefined }),
		);
	}
	expect(() => local().checkUrl('file:///srv/repo.git')).not.toThrow();
});

test('a branch is a name git takes for a branch, as it is written', async () => {
	const git = new GitService();
	for (const branch of ['main', 'feature/login', 'release-1.2', 'fix_#12', 'año']) {
		await expect(git.checkBranch(branch), branch).resolves.toBeUndefined();
	}
	const bad = ['', '-x', '--help', '@{-1}', '@{u}', 'main@{1}', 'HEAD', 'a..b', 'a b', 'a\nb', 'a\0b', 'a~1'];
	for (const branch of [...bad, 'a^', 'a:b', 'a*', 'a\\b', '/a', 'a/', 'a.lock', 'a.', 'x'.repeat(300)]) {
		await expect(git.checkBranch(branch), JSON.stringify(branch)).rejects.toMatchObject({ code: 'branch_not_found' });
	}
});

test('a protocol that is not allowed is not spoken, also when the config of git leads to it', async () => {
	const { url, at } = remote();
	const marker = join(at, 'ran');
	const script = join(at, 'marker.cjs');
	writeFileSync(script, `require('node:fs').writeFileSync(${JSON.stringify(marker)}, '')`);
	const git = new GitService();
	await expect(git.lsRemote(`ext::node ${slashed(script)}`)).rejects.toMatchObject({ code: 'git_url_invalid' });
	writeFileSync(
		config,
		`${base}[url "ext::node ${slashed(script)}"]\n\tinsteadOf = https://ext.invalid/repo\n` +
			`[url "${url}"]\n\tinsteadOf = https://file.invalid/repo\n`,
	);
	try {
		for (const protocol of ['ext', 'file']) {
			await expect(git.lsRemote(`https://${protocol}.invalid/repo`)).rejects.toMatchObject({
				code: 'git_failed',
				params: { command: 'ls-remote', detail: expect.stringContaining(`'${protocol}' not allowed`) },
			});
		}
	} finally {
		writeFileSync(config, base);
	}
	expect(existsSync(marker)).toBe(false);
});

test('two checkouts of one branch are updated each on its own', async () => {
	const { url, repo, group, work, push, first } = remote();
	push('side', 'feature/side');
	run(work, 'reset', '--quiet', '--hard', first);
	const git = local();
	// what would point git somewhere else is not passed on
	process.env.GIT_DIR = join(root, 'nowhere');
	try {
		expect((await git.lsRemote(url)).sort()).toEqual(['feature/side', 'main']);
		const synced = await Promise.all([git.sync(url, repo), git.sync(url, repo)]);
		expect(synced).toEqual(['cloned', 'fetched']);
		expect(await git.resolveBranch(repo, 'main')).toBe(first);
		await expect(git.resolveBranch(repo, 'nope')).rejects.toMatchObject({
			code: 'branch_not_found',
			params: { branch: 'nope' },
		});
		await expect(git.resolveBranch(repo, 'feature')).rejects.toMatchObject({ code: 'branch_not_found' });

		// a hook of the clone runs on every checkout, when git runs hooks
		const ran = join(root, 'hook-ran');
		writeFileSync(join(repo, '.git', 'hooks', 'post-checkout'), `#!/bin/sh\necho x > '${slashed(ran)}'\n`, {
			mode: 0o755,
		});

		const [a, b] = [group('a'), group('b')];
		expect(await git.addWorktree(repo, a, first)).toBe(true);
		expect(await git.addWorktree(repo, b, first)).toBe(true);
		expect(await git.addWorktree(repo, a, first)).toBe(false);
		expect(await git.changed(repo, a)).toEqual([]);

		writeFileSync(join(a, 'app.txt'), 'edited');
		writeFileSync(join(a, 'untracked.txt'), 'kept');
		expect(await git.changed(repo, a)).toEqual(['app.txt']);
		expect(await git.changed(repo, b)).toEqual([]);

		const second = push('two');
		expect(await git.sync(url, repo)).toBe('fetched');
		expect(await git.resolveBranch(repo, 'main')).toBe(second);
		await git.checkout(repo, a, second);
		expect(readFileSync(join(a, 'app.txt'), 'utf8')).toBe('two');
		expect(readFileSync(join(a, 'untracked.txt'), 'utf8')).toBe('kept');
		expect(readFileSync(join(b, 'app.txt'), 'utf8')).toBe('one');
		expect(await git.changed(repo, a)).toEqual([]);
		expect(existsSync(ran)).toBe(false);

		// a branch that is gone on the server is gone here
		run(work, 'push', '--quiet', 'origin', ':refs/heads/feature/side');
		await git.sync(url, repo);
		await expect(git.resolveBranch(repo, 'feature/side')).rejects.toMatchObject({ code: 'branch_not_found' });

		// removing follows no link out of the checkout
		const outside = mkdtempSync(join(root, 'outside-'));
		writeFileSync(join(outside, 'precious'), '');
		symlinkSync(outside, join(a, 'linked'), 'junction');
		await git.removeWorktree(repo, a);
		await git.removeWorktree(repo, a);
		expect(existsSync(a)).toBe(false);
		expect(existsSync(join(outside, 'precious'))).toBe(true);
		expect(run(repo, '--git-dir=.git', 'worktree', 'list').trim().split('\n')).toHaveLength(2);
	} finally {
		delete process.env.GIT_DIR;
	}
});

test('what was cut off is made again, and lock files left behind do not stay in the way', async () => {
	const { url, repo, group, push, first, work } = remote();
	const git = local();
	// half a clone, as a stopped one leaves
	mkdirSync(join(`${repo}.tmp`, '.git'), { recursive: true });
	writeFileSync(join(`${repo}.tmp`, '.git', 'junk'), '');
	expect(await git.sync(url, repo)).toBe('cloned');
	expect(existsSync(`${repo}.tmp`)).toBe(false);

	const code = group('a');
	await git.addWorktree(repo, code, first);
	const own = readFileSync(join(code, '.git'), 'utf8').replace('gitdir: ', '').trim();

	const second = push('two');
	writeFileSync(join(repo, '.git', 'refs', 'remotes', 'origin', 'main.lock'), '');
	writeFileSync(join(own, 'index.lock'), '');
	writeFileSync(join(own, 'HEAD.lock'), '');
	await git.sync(url, repo);
	expect(await git.resolveBranch(repo, 'main')).toBe(second);
	await git.checkout(repo, code, second);
	expect(readFileSync(join(code, 'app.txt'), 'utf8')).toBe('two');

	// a HEAD that leads to no commit, as `worktree add` has it for a moment
	writeFileSync(join(own, 'HEAD'), `${'0'.repeat(40)}\n`);
	writeFileSync(join(own, 'locked'), 'initializing');
	expect(await git.addWorktree(repo, code, second)).toBe(true);
	expect(await git.changed(repo, code)).toEqual([]);

	// deleted by hand, while git still knows it
	rmSync(code, { recursive: true, force: true });
	expect(await git.addWorktree(repo, code, second)).toBe(true);
	expect(readFileSync(join(code, 'app.txt'), 'utf8')).toBe('two');

	// a repository of someone's own is neither replaced nor removed
	await expect(git.removeWorktree(repo, work)).rejects.toMatchObject({ code: 'git_failed' });
	expect(existsSync(join(work, 'app.txt'))).toBe(true);
	// and a folder without a checkout is never taken for the repository above it
	const plain = join(work, 'plain');
	mkdirSync(plain);
	await expect(git.checkout(repo, plain, second)).rejects.toMatchObject({ code: 'git_failed' });
	await expect(git.checkout(repo, code, '--orphan')).rejects.toMatchObject({ code: 'git_failed' });
});

test('the text of a failure shows no token', async () => {
	const { at } = remote();
	const url = `${pathToFileURL(at).href}/gone//user:secret@host`;
	const error = await local()
		.sync(url, join(at, 'repos', 'other'))
		.catch((thrown: unknown) => thrown);
	expect(error).toMatchObject({ code: 'git_failed', params: { command: 'clone' } });
	expect(String(error)).toContain('***@');
	expect(String(error)).not.toContain('secret');
});

test('a stop ends git and the ssh it started', async () => {
	const { at, url, repo } = remote();
	const started = join(at, 'ssh.txt');
	const script = join(at, 'ssh.cjs');
	writeFileSync(
		script,
		`require('node:fs').writeFileSync(${JSON.stringify(started)}, JSON.stringify([process.pid, process.argv]));
// stays until it is ended: with no time given it would be gone at once
setTimeout(() => {}, 60_000);`,
	);
	process.env.GIT_SSH_COMMAND = `node "${slashed(script)}"`;
	process.env.GIT_SSH_VARIANT = 'ssh';
	try {
		const git = local();
		const stop = new AbortController();
		const listing = git.lsRemote('git@host.invalid:repo', stop.signal);
		await expect.poll(() => existsSync(started) && readFileSync(started, 'utf8'), { timeout: 20_000 }).toBeTruthy();
		const [pid, args] = JSON.parse(readFileSync(started, 'utf8')) as [number, string[]];
		expect(args).toContain('BatchMode=yes');
		stop.abort();
		await expect(listing).rejects.toThrow('abort');
		await expect
			.poll(() => {
				try {
					return process.kill(pid, 0);
				} catch {
					return false;
				}
			})
			.toBe(false);
		await expect(git.sync(url, repo, stop.signal)).rejects.toThrow('abort');
		expect(existsSync(repo)).toBe(false);
	} finally {
		delete process.env.GIT_SSH_COMMAND;
		delete process.env.GIT_SSH_VARIANT;
	}
});
