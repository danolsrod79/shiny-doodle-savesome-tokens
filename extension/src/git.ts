/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Ollys Desk contributors.
 *  Licensed under the MIT License. See LICENSE in the repository root.
 *--------------------------------------------------------------------------------------------*/

import * as cp from 'child_process';
import * as fs from 'fs';
import * as path from 'path';
import * as vscode from 'vscode';

// Git tab: a read-only look at any repo under the repos root. The only commands that change
// anything are fetch and worktree add/remove, and those run on a click, after the user has
// seen the exact command.

export const gitScheme = 'devdesk-git';

/** Subcommands the virtual documents may run. All of them only read. */
const readOnlyDocumentCommands = new Set(['show', 'diff', 'blame', 'log']);

export interface GitCommit {
	hash: string;
	short: string;
	author: string;
	when: string;
	refs: string;
	subject: string;
}

export interface GitRepoState {
	folder: string;
	top: string;
	head: string;
	changes: { status: string; path: string }[];
	worktrees: { path: string; branch: string; current: boolean; main: boolean }[];
	branches: { name: string; when: string; subject: string; current: boolean }[];
	commits: GitCommit[];
	commitsRef: string;
	commitsPath: string;
}

export interface GitCommitDetail {
	hash: string;
	header: string;
	message: string;
	files: { path: string; added: string; deleted: string }[];
}

export function git(cwd: string, args: readonly string[], timeoutMs = 60_000): Promise<string> {
	return new Promise((resolve, reject) => {
		cp.execFile('git', ['-c', 'core.quotepath=false', '-c', 'color.ui=false', ...args], {
			cwd,
			timeout: timeoutMs,
			maxBuffer: 64 * 1024 * 1024,
			windowsHide: true,
			env: { ...process.env, GIT_TERMINAL_PROMPT: '0', GIT_OPTIONAL_LOCKS: '0' },
		}, (error, stdout, stderr) => {
			if (error) {
				reject(new Error(stderr.trim().split(/\r?\n/)[0] || error.message));
			} else {
				resolve(stdout);
			}
		});
	});
}

/** Folders under the repos root that are git repos, one or two levels down. */
export function listRepos(reposRoot: string): string[] {
	const isRepo = (dir: string) => fs.existsSync(path.join(dir, '.git'));
	const subdirs = (dir: string) => {
		try {
			return fs.readdirSync(dir, { withFileTypes: true })
				.filter(e => e.isDirectory() && !e.name.startsWith('.') && e.name !== 'node_modules')
				.map(e => path.join(dir, e.name));
		} catch {
			return [];
		}
	};
	const repos: string[] = [];
	for (const dir of subdirs(reposRoot)) {
		if (isRepo(dir)) {
			repos.push(dir);
		}
		repos.push(...subdirs(dir).filter(isRepo));
	}
	return repos.sort((a, b) => a.localeCompare(b));
}

export async function loadCommits(folder: string, ref: string, file: string): Promise<GitCommit[]> {
	const args = ['log', '-n', '300', '--format=%H%x1f%h%x1f%an%x1f%ar%x1f%D%x1f%s'];
	if (ref) {
		args.push(ref);
	}
	if (file) {
		args.push('--', file);
	}
	const out = await git(folder, args).catch(() => ''); // a repo without commits has no log
	return out.split('\n').filter(l => l).map(line => {
		const [hash, short, author, when, refs, subject] = line.split('\x1f');
		return { hash, short, author, when, refs, subject };
	});
}

export async function loadRepo(folder: string, ref = '', file = ''): Promise<GitRepoState> {
	const top = (await git(folder, ['rev-parse', '--show-toplevel'])).trim();
	const [status, worktreeList, branchList, commits] = await Promise.all([
		git(folder, ['status', '--porcelain=v1', '--branch']),
		git(folder, ['worktree', 'list', '--porcelain']),
		git(folder, ['for-each-ref', '--sort=-committerdate', '--count=60', '--format=%(refname:short)%1f%(committerdate:relative)%1f%(subject)%1f%(HEAD)', 'refs/heads']),
		loadCommits(folder, ref, file),
	]);

	const statusLines = status.split('\n').filter(l => l);
	const head = (statusLines.find(l => l.startsWith('## ')) ?? '## ?').slice(3);
	const changes = statusLines.filter(l => !l.startsWith('## ')).map(l => ({ status: l.slice(0, 2), path: l.slice(3) }));

	const normalize = (p: string) => path.normalize(p).toLowerCase();
	const worktrees: GitRepoState['worktrees'] = [];
	for (const block of worktreeList.split(/\n\n+/).filter(b => b.trim())) {
		const lines = block.split('\n');
		const wtPath = (lines.find(l => l.startsWith('worktree ')) ?? '').slice(9);
		const branch = (lines.find(l => l.startsWith('branch ')) ?? '').slice(7).replace(/^refs\/heads\//, '') || (lines.includes('detached') ? '(detached)' : '');
		if (wtPath) {
			worktrees.push({ path: wtPath, branch, current: normalize(wtPath) === normalize(top), main: worktrees.length === 0 });
		}
	}

	const branches = branchList.split('\n').filter(l => l).map(line => {
		const [name, when, subject, current] = line.split('\x1f');
		return { name, when, subject, current: current === '*' };
	});

	return { folder, top, head, changes, worktrees, branches, commits, commitsRef: ref, commitsPath: file };
}

export async function loadCommitDetail(folder: string, hash: string): Promise<GitCommitDetail> {
	if (!/^[0-9a-f]{7,40}$/i.test(hash)) {
		throw new Error('Not a commit hash.');
	}
	const [info, numstat] = await Promise.all([
		git(folder, ['show', '-s', '--format=%h · %an · %ad%x1f%B', '--date=format:%Y-%m-%d %H:%M', hash]),
		git(folder, ['show', '--numstat', '--format=', '-M', hash]),
	]);
	const [header, message] = info.split('\x1f');
	const files = numstat.split('\n').filter(l => l).map(line => {
		const [added, deleted, ...rest] = line.split('\t');
		return { added, deleted, path: rest.join('\t') };
	});
	return { hash, header: header.trim(), message: (message ?? '').trim(), files };
}

// ---------- virtual documents: diffs, file versions, blame ----------

function documentUri(folder: string, title: string, args: string[]): vscode.Uri {
	return vscode.Uri.from({ scheme: gitScheme, path: `/${title.replace(/[\\/:?#]/g, '_')}`, query: JSON.stringify({ folder, args }) });
}

export class GitDocumentProvider implements vscode.TextDocumentContentProvider {
	async provideTextDocumentContent(uri: vscode.Uri): Promise<string> {
		const { folder, args } = JSON.parse(uri.query) as { folder: string; args: string[] };
		if (!Array.isArray(args) || !readOnlyDocumentCommands.has(args[0])) {
			return 'This command is not allowed here.';
		}
		try {
			return await git(folder, args) || '(no output)';
		} catch (error) {
			return error instanceof Error ? error.message : String(error);
		}
	}
}

async function showDocument(folder: string, title: string, args: string[], language?: string): Promise<void> {
	const document = await vscode.workspace.openTextDocument(documentUri(folder, title, args));
	if (language) {
		await vscode.languages.setTextDocumentLanguage(document, language);
	}
	await vscode.window.showTextDocument(document, { preview: true });
}

/** Shows what a commit changed in one file, or the working-tree change when `hash` is empty. */
export async function showDiff(folder: string, file: string, hash: string, status: string): Promise<void> {
	const name = path.basename(file);
	if (hash) {
		await showDocument(folder, `${name} (${hash.slice(0, 7)}).diff`, ['show', '--format=', '-M', hash, '--', file], 'diff');
	} else if (status.includes('?')) {
		await vscode.commands.executeCommand('vscode.open', vscode.Uri.file(path.join(folder, file))); // untracked: there is nothing to compare with
	} else {
		await showDocument(folder, `${name} (working tree).diff`, ['diff', 'HEAD', '--', file], 'diff');
	}
}

export async function showBlame(folder: string, file: string, hash: string): Promise<void> {
	const args = ['blame', '--date=short', '-w'];
	if (hash) {
		args.push(hash);
	}
	await showDocument(folder, `${path.basename(file)} (blame)`, [...args, '--', file]);
}

// ---------- commands that change something: only on a click, after a confirm ----------

/**
 * Shows the exact command with Run / Copy / Cancel. Only Run returns true; Copy puts the
 * command on the clipboard and runs nothing.
 */
export async function confirm(commands: string[], detail: string): Promise<boolean> {
	const text = commands.join('\n');
	const run = vscode.l10n.t('Run');
	const copy = vscode.l10n.t('Copy');
	const picked = await vscode.window.showWarningMessage(text, { modal: true, detail }, run, copy);
	if (picked === copy) {
		await vscode.env.clipboard.writeText(text);
	}
	return picked === run;
}

export function quote(value: string): string {
	return /[\s"]/.test(value) ? `"${value}"` : value;
}

/** Runs `git fetch --all --prune` in each folder after one confirm that lists every command. Returns false when cancelled. */
export async function fetchAll(folders: readonly string[], log: vscode.OutputChannel): Promise<boolean> {
	const args = ['fetch', '--all', '--prune'];
	const commands = folders.map(folder => `git -C ${quote(folder)} ${args.join(' ')}`);
	if (commands.length === 0 || !await confirm(commands, 'Downloads new commits from the remotes. Your branches and files are not changed.')) {
		return false;
	}
	for (const folder of folders) {
		log.appendLine(`▶ git fetch --all --prune  (${folder})`);
		try {
			await git(folder, args, 120_000);
			log.appendLine('✓ git fetch');
		} catch (error) {
			log.appendLine(`✗ git fetch: ${error instanceof Error ? error.message : String(error)}`);
			if (folders.length === 1) {
				throw error;
			}
		}
	}
	return true;
}

/** Adds a worktree at `<repo-parent>\_wt\<branch>`. `main` is the repo's main worktree. Returns its path, or undefined when cancelled. */
export async function addWorktree(main: string, branch: string, log: vscode.OutputChannel): Promise<string | undefined> {
	await git(main, ['check-ref-format', '--branch', branch]); // throws for an invalid name
	const target = path.join(path.dirname(main), '_wt', branch.replace(/\//g, '-'));

	const exists = (ref: string) => git(main, ['rev-parse', '--verify', '--quiet', ref]).then(() => true, () => false);
	const local = await exists(`refs/heads/${branch}`);
	const remote = !local && await exists(`refs/remotes/origin/${branch}`);
	const args = local || remote ? ['worktree', 'add', target, branch] : ['worktree', 'add', '-b', branch, target];
	const what = local ? `This checks out the existing branch "${branch}".`
		: remote ? `This creates "${branch}" tracking origin/${branch}.`
			: `This creates a NEW branch "${branch}" from HEAD.`;

	if (!await confirm([`git -C ${quote(main)} ${args.map(quote).join(' ')}`], what)) {
		return undefined;
	}
	log.appendLine(`▶ git ${args.join(' ')}  (${main})`);
	await git(main, args, 120_000);
	log.appendLine('✓ git worktree add');
	return target;
}

/** Removes a linked worktree of the repo whose main worktree is `main`. The branch is kept. Returns false when cancelled. */
export async function removeWorktree(main: string, worktreePath: string, branch: string, log: vscode.OutputChannel): Promise<boolean> {
	if (path.normalize(main).toLowerCase() === path.normalize(worktreePath).toLowerCase()) {
		throw new Error('The main worktree cannot be removed.');
	}
	const args = ['worktree', 'remove', worktreePath];
	if (!await confirm([`git -C ${quote(main)} ${args.map(quote).join(' ')}`], `The folder is removed. The branch "${branch}" is kept.`)) {
		return false;
	}
	log.appendLine(`▶ git ${args.join(' ')}  (${main})`);
	await git(main, args, 120_000);
	log.appendLine('✓ git worktree remove');
	return true;
}

// ---------- overview of every project ----------

/** One row of the Git overview: a repo's main worktree or one of its linked worktrees. */
export interface GitOverviewRow {
	name: string;
	path: string;
	/** Path of the repo's main worktree. Equal to `path` for the repo row itself. */
	main: string;
	isWorktree: boolean;
	branch: string;
	hasUpstream: boolean;
	ahead: number;
	behind: number;
	modified: number;
	untracked: number;
	commit: string;
	subject: string;
	when: string;
	error?: string;
}

/**
 * The repos listed in the table under "## Local repos" in `context/sources.md`: the first cell of
 * each row, a path in backticks. Folders that are not git repos are skipped.
 */
export function reposFromSources(root: string): string[] {
	const file = path.join(root, 'context', 'sources.md');
	if (!fs.existsSync(file)) {
		return [];
	}
	const repos: string[] = [];
	let inSection = false;
	for (const line of fs.readFileSync(file, 'utf8').split(/\r?\n/)) {
		if (line.startsWith('## ')) {
			inSection = /^## local repos/i.test(line);
		} else if (inSection) {
			const cell = /^\|\s*`(?<folder>[^`]+)`\s*\|/.exec(line)?.groups?.folder;
			if (cell && fs.existsSync(path.join(cell, '.git'))) {
				repos.push(path.normalize(cell));
			}
		}
	}
	return repos;
}

async function readRow(folder: string, main: string, isWorktree: boolean): Promise<GitOverviewRow> {
	const row: GitOverviewRow = {
		name: path.basename(folder), path: folder, main, isWorktree, branch: '?', hasUpstream: false,
		ahead: 0, behind: 0, modified: 0, untracked: 0, commit: '', subject: '', when: '',
	};
	try {
		const [status, last] = await Promise.all([
			git(folder, ['status', '--porcelain=v2', '--branch'], 8000),
			git(folder, ['log', '-1', '--format=%h|%s|%cr'], 8000).catch(() => ''),
		]);
		for (const line of status.split('\n')) {
			if (line.startsWith('# branch.head ')) {
				row.branch = line.slice(14).trim();
			} else if (line.startsWith('# branch.upstream ')) {
				row.hasUpstream = true;
			} else if (line.startsWith('# branch.ab ')) {
				const ab = /\+(?<ahead>\d+) -(?<behind>\d+)/.exec(line)?.groups;
				row.ahead = Number(ab?.ahead ?? 0);
				row.behind = Number(ab?.behind ?? 0);
			} else if (line.startsWith('? ')) {
				row.untracked++;
			} else if (/^[12u] /.test(line)) {
				row.modified++;
			}
		}
		const [commit, ...rest] = last.trim().split('|');
		row.commit = commit ?? '';
		row.when = (rest.pop() ?? '').replace(/ ago$/, '');
		row.subject = rest.join('|');
	} catch (error) {
		row.error = error instanceof Error ? error.message : String(error);
	}
	return row;
}

/** Reads every repo and its linked worktrees with local, read-only git commands. At most four repos are read at once. */
export async function loadOverview(repos: readonly string[]): Promise<GitOverviewRow[]> {
	const results: GitOverviewRow[][] = repos.map(() => []);
	let next = 0;
	const worker = async () => {
		while (next < repos.length) {
			const index = next++;
			const repo = repos[index];
			const worktreeList = await git(repo, ['worktree', 'list', '--porcelain'], 8000).catch(() => '');
			const linked = worktreeList.split(/\n\n+/)
				.map(block => (block.split('\n').find(l => l.startsWith('worktree ')) ?? '').slice(9).trim())
				.filter(p => p)
				.slice(1) // the first one is the main worktree
				.map(p => path.normalize(p));
			results[index] = await Promise.all([readRow(repo, repo, false), ...linked.map(p => readRow(p, repo, true))]);
		}
	};
	await Promise.all([worker(), worker(), worker(), worker()]);
	return results.flat();
}

/** Commit subjects by one author since a date, for the standup. Read-only. */
export async function commitsBy(folder: string, author: string, since: string): Promise<string[]> {
	const out = await git(folder, ['log', '--all', `--author=${author}`, `--since=${since}`, '--format=%ad %s', '--date=short', '-n', '40'], 8000).catch(() => '');
	return out.split('\n').filter(l => l.trim());
}
