/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Ollys Desk contributors.
 *  Licensed under the MIT License. See LICENSE in the repository root.
 *--------------------------------------------------------------------------------------------*/

import * as cp from 'child_process';
import * as crypto from 'crypto';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import * as vscode from 'vscode';
import { confirm, git, quote } from './git';
import { runScript } from './scripts';

// Remotes page: every repo with its branches, worktrees, pull requests and pipeline runs, on
// Azure DevOps (through `az`) and GitHub (REST, with the sign-in git already has for the repo).
// Reading is automatic. Everything that changes something (switch, pull, push, PR create, vote,
// comment, pipeline re-run, work item state) shows the exact command or request first and runs
// only on Run. Nothing here force-pushes, merges, deletes a branch or completes a PR.

export interface RemoteInfo {
	provider: 'ado' | 'github';
	/** ADO: the organization URL. GitHub: the owner. */
	org: string;
	/** ADO only. */
	project: string;
	repo: string;
	web: string;
}

export interface BranchRow {
	name: string;
	remoteOnly: boolean;
	current: boolean;
	/** Folder where the branch is checked out, or empty. */
	worktree: string;
	hasUpstream: boolean;
	gone: boolean;
	ahead: number;
	behind: number;
	when: string;
}

export interface RemotePr {
	id: number;
	title: string;
	author: string;
	mine: boolean;
	reviewing: boolean;
	source: string;
	target: string;
	isDraft: boolean;
	myVote: number;
	approvals: number;
	created: string;
	url: string;
}

export interface RemoteRun {
	id: number;
	name: string;
	/** ADO: the pipeline definition, needed to queue it again. */
	definitionId: number;
	branch: string;
	/** `succeeded`, `failed`, `canceled`, `running` or another provider value. */
	result: string;
	finished: string;
	url: string;
}

export interface RemoteRepo {
	path: string;
	name: string;
	info: RemoteInfo | null;
	defaultBranch: string;
	branches: BranchRow[];
	prs: RemotePr[];
	runs: RemoteRun[];
	/** Runs that are the latest of their pipeline and branch, and failed. */
	failed: RemoteRun[];
	error: string | null;
}

export interface RemoteSnapshot {
	repos: RemoteRepo[];
	errors: string[];
	githubEnabled: boolean;
	loadedAt: string;
}

/** Output of `scripts/Get-RemoteSnapshot.ps1`. */
interface AdoSnapshot {
	repos?: { key: string; defaultBranch?: string; prs?: RemotePr[]; runs?: (Omit<RemoteRun, 'result'> & { status?: string; result?: string })[] }[];
	errors?: string[];
}

interface GitHubPull {
	number: number;
	title: string;
	draft?: boolean;
	created_at: string;
	html_url: string;
	user?: { login?: string };
	head?: { ref?: string };
	base?: { ref?: string };
	requested_reviewers?: { login?: string }[];
}

interface GitHubRun {
	id: number;
	name?: string;
	head_branch?: string;
	status?: string;
	conclusion?: string | null;
	updated_at?: string;
	html_url: string;
}

function errorMessage(error: unknown): string {
	return error instanceof Error ? error.message : String(error);
}

export function parseRemote(url: string): RemoteInfo | undefined {
	const clean = url.trim().replace(/\.git$/i, '');
	const decode = (value: string) => {
		try {
			return decodeURIComponent(value);
		} catch {
			return value;
		}
	};
	let m = /^https:\/\/(?:[^@/]+@)?dev\.azure\.com\/(?<org>[^/]+)\/(?<project>[^/]+)\/_git\/(?<repo>[^/]+)$/i.exec(clean)?.groups
		?? /^git@ssh\.dev\.azure\.com:v3\/(?<org>[^/]+)\/(?<project>[^/]+)\/(?<repo>[^/]+)$/i.exec(clean)?.groups;
	if (m) {
		const org = `https://dev.azure.com/${m.org}`;
		const project = decode(m.project);
		const repo = decode(m.repo);
		return { provider: 'ado', org, project, repo, web: `${org}/${encodeURIComponent(project)}/_git/${encodeURIComponent(repo)}` };
	}
	m = /^https:\/\/(?:[^@/]+@)?github\.com\/(?<org>[^/]+)\/(?<repo>[^/]+)$/i.exec(clean)?.groups
		?? /^git@github\.com:(?<org>[^/]+)\/(?<repo>[^/]+)$/i.exec(clean)?.groups;
	if (m) {
		return { provider: 'github', org: m.org, project: '', repo: m.repo, web: `https://github.com/${m.org}/${m.repo}` };
	}
	return undefined;
}

function ago(iso: string | undefined): string {
	const time = iso ? Date.parse(iso) : NaN;
	if (Number.isNaN(time)) {
		return '';
	}
	const minutes = Math.max(0, Math.floor((Date.now() - time) / 60000));
	return minutes < 60 ? `${minutes}m` : minutes < 60 * 24 ? `${Math.floor(minutes / 60)}h` : `${Math.floor(minutes / (60 * 24))}d`;
}

// ---------- local: remote url, branches, worktrees ----------

async function loadLocal(folder: string): Promise<RemoteRepo> {
	const repo: RemoteRepo = { path: folder, name: path.basename(folder), info: null, defaultBranch: '', branches: [], prs: [], runs: [], failed: [], error: null };
	try {
		const [url, refs, head] = await Promise.all([
			git(folder, ['remote', 'get-url', 'origin'], 8000).catch(() => ''),
			git(folder, ['for-each-ref', '--sort=-committerdate', '--format=%(refname)%1f%(upstream:short)%1f%(upstream:track)%1f%(committerdate:relative)%1f%(HEAD)%1f%(worktreepath)', 'refs/heads', 'refs/remotes/origin'], 8000),
			git(folder, ['symbolic-ref', '--short', 'refs/remotes/origin/HEAD'], 8000).catch(() => ''),
		]);
		repo.info = parseRemote(url) ?? null;
		repo.defaultBranch = head.trim().replace(/^origin\//, '');
		const local: BranchRow[] = [];
		const remote: BranchRow[] = [];
		for (const line of refs.split('\n').filter(l => l)) {
			const [ref, upstream, track, when, current, worktree] = line.split('\x1f');
			const row: BranchRow = {
				name: ref.replace(/^refs\/(heads|remotes\/origin)\//, ''),
				remoteOnly: ref.startsWith('refs/remotes/'),
				current: current === '*',
				worktree: worktree ? path.normalize(worktree) : '',
				hasUpstream: !!upstream,
				gone: /gone/.test(track ?? ''),
				ahead: Number(/ahead (?<n>\d+)/.exec(track ?? '')?.groups?.n ?? 0),
				behind: Number(/behind (?<n>\d+)/.exec(track ?? '')?.groups?.n ?? 0),
				when: (when ?? '').replace(/ ago$/, ''),
			};
			if (row.remoteOnly) {
				if (row.name !== 'HEAD' && ref !== 'refs/remotes/origin') {
					remote.push(row);
				}
			} else {
				local.push(row);
			}
		}
		// Remote branches that have no local branch, newest first, capped so one busy repo does not flood the page.
		repo.branches = [...local, ...remote.filter(r => !local.some(l => l.name === r.name)).slice(0, 25)];
	} catch (error) {
		repo.error = errorMessage(error);
	}
	return repo;
}

// ---------- GitHub ----------

const githubTokens = new Map<string, string>();

/**
 * The token git already has for this repo's remote (Git Credential Manager), asked for without any
 * prompt. It stays in memory, is sent only to api.github.com and is never logged.
 */
function githubToken(folder: string): Promise<string | undefined> {
	return new Promise(resolve => {
		git(folder, ['remote', 'get-url', 'origin'], 5000).then(url => {
			const remoteUrl = url.trim();
			if (!/^https:\/\/([^@/]+@)?github\.com\//i.test(remoteUrl)) {
				resolve(undefined);
				return;
			}
			const cached = githubTokens.get(remoteUrl);
			if (cached) {
				resolve(cached);
				return;
			}
			const child = cp.execFile('git', ['-C', folder, 'credential', 'fill'], {
				timeout: 8000, windowsHide: true,
				env: { ...process.env, GIT_TERMINAL_PROMPT: '0', GCM_INTERACTIVE: 'never' },
			}, (error, stdout) => {
				const token = error ? undefined : /^password=(?<token>.+)$/m.exec(stdout)?.groups?.token.trim();
				if (token) {
					githubTokens.set(remoteUrl, token);
				}
				resolve(token);
			});
			child.stdin?.end(`url=${remoteUrl}\n\n`);
		}, () => resolve(undefined));
	});
}

async function github<T>(token: string, method: string, route: string, body?: object): Promise<T> {
	const response = await fetch(`https://api.github.com${route}`, {
		method,
		headers: {
			'Authorization': `Bearer ${token}`,
			'Accept': 'application/vnd.github+json',
			'X-GitHub-Api-Version': '2022-11-28',
			'User-Agent': 'devdesk',
			...(body ? { 'Content-Type': 'application/json' } : {}),
		},
		body: body ? JSON.stringify(body) : undefined,
		signal: AbortSignal.timeout(20_000),
	});
	const text = await response.text();
	if (!response.ok) {
		let message = text.slice(0, 200);
		try {
			message = (JSON.parse(text) as { message?: string }).message ?? message;
		} catch {
			// not JSON
		}
		throw new Error(`GitHub ${response.status}: ${message}`);
	}
	return (text ? JSON.parse(text) : {}) as T;
}

const githubLogins = new Map<string, string>();

async function loadGitHub(repo: RemoteRepo, errors: string[]): Promise<void> {
	const info = repo.info!;
	const token = await githubToken(repo.path);
	if (!token) {
		repo.error = 'No saved GitHub sign-in for this remote (git credential fill returned nothing).';
		return;
	}
	try {
		let login = githubLogins.get(token);
		if (login === undefined) {
			login = (await github<{ login?: string }>(token, 'GET', '/user')).login ?? '';
			githubLogins.set(token, login);
		}
		const base = `/repos/${info.org}/${info.repo}`;
		const [pulls, runs] = await Promise.all([
			github<GitHubPull[]>(token, 'GET', `${base}/pulls?state=open&per_page=50`),
			github<{ workflow_runs?: GitHubRun[] }>(token, 'GET', `${base}/actions/runs?per_page=30`).catch(error => {
				errors.push(`${repo.name} workflow runs: ${errorMessage(error)}`);
				return { workflow_runs: [] as GitHubRun[] };
			}),
		]);
		repo.prs = pulls.map(p => ({
			id: p.number, title: p.title, author: p.user?.login ?? '', mine: !!login && p.user?.login === login,
			reviewing: !!login && (p.requested_reviewers ?? []).some(r => r.login === login),
			source: p.head?.ref ?? '', target: p.base?.ref ?? '', isDraft: !!p.draft, myVote: 0, approvals: 0, created: p.created_at, url: p.html_url,
		}));
		repo.runs = (runs.workflow_runs ?? []).map(r => ({
			id: r.id, name: r.name ?? 'workflow', definitionId: 0, branch: r.head_branch ?? '',
			result: r.status !== 'completed' ? 'running' : r.conclusion === 'success' ? 'succeeded' : r.conclusion === 'failure' ? 'failed' : r.conclusion === 'cancelled' ? 'canceled' : r.conclusion ?? '?',
			finished: r.updated_at ?? '', url: r.html_url,
		}));
	} catch (error) {
		repo.error = errorMessage(error);
	}
}

// ---------- snapshot ----------

function finish(repo: RemoteRepo): void {
	const latest = new Map<string, RemoteRun>();
	for (const run of repo.runs) { // newest first from both providers
		const key = `${run.name}\n${run.branch}`;
		if (!latest.has(key)) {
			latest.set(key, run);
		}
	}
	repo.failed = [...latest.values()].filter(run => run.result === 'failed');
	for (const item of [...repo.prs, ...repo.runs] as { created?: string; finished?: string }[]) {
		if (item.created !== undefined) {
			item.created = ago(item.created);
		}
		if (item.finished !== undefined) {
			item.finished = ago(item.finished);
		}
	}
}

/** Reads every repo: local branches first, then Azure DevOps through one script run and GitHub through its API. */
export async function loadRemotes(root: string, folders: readonly string[], githubEnabled: boolean, log: vscode.OutputChannel): Promise<RemoteSnapshot> {
	const errors: string[] = [];
	const repos = await Promise.all(folders.map(loadLocal));

	const ado = repos.filter(r => r.info?.provider === 'ado');
	const adoWork = (async () => {
		if (ado.length === 0) {
			return;
		}
		const file = path.join(os.tmpdir(), `devdesk-remotes-${crypto.randomBytes(8).toString('hex')}.json`);
		try {
			fs.writeFileSync(file, JSON.stringify(ado.map(r => ({ key: r.path, org: r.info!.org, project: r.info!.project, repo: r.info!.repo }))), 'utf8');
			const result = await runScript<AdoSnapshot>(root, 'Get-RemoteSnapshot.ps1', ['-ReposFile', file], 180_000, log);
			errors.push(...result.errors ?? []);
			for (const item of result.repos ?? []) {
				const repo = ado.find(r => r.path === item.key);
				if (repo) {
					repo.prs = item.prs ?? [];
					repo.runs = (item.runs ?? []).map(run => ({ ...run, result: run.status !== 'completed' ? 'running' : run.result ?? '?' }));
					repo.defaultBranch = repo.defaultBranch || item.defaultBranch || '';
				}
			}
		} catch (error) {
			errors.push(`Azure DevOps: ${errorMessage(error)}`);
		} finally {
			fs.rmSync(file, { force: true });
		}
	})();
	const githubWork = githubEnabled ? Promise.all(repos.filter(r => r.info?.provider === 'github').map(r => loadGitHub(r, errors))) : Promise.resolve();
	await Promise.all([adoWork, githubWork]);

	repos.forEach(finish);
	const now = new Date();
	// One line per problem: an expired `az` sign-in fails every call with the same text.
	const unique = [...new Set(errors.map(e => e.trim().replace(/^[^:]+: (?=ERROR: Before you can run Azure DevOps commands)/, 'Azure DevOps: ')))];
	return { repos, errors: unique, githubEnabled, loadedAt: `${String(now.getHours()).padStart(2, '0')}:${String(now.getMinutes()).padStart(2, '0')}` };
}

// ---------- actions: shown first, run on a click ----------

/** Runs `az` with the given arguments. They are handed over as JSON, so nothing is re-parsed by a shell. */
function az(args: readonly string[], log: vscode.OutputChannel): Promise<string> {
	return new Promise((resolve, reject) => {
		log.appendLine(`▶ az ${args.map(quote).join(' ')}`);
		cp.execFile(process.platform === 'win32' ? 'pwsh.exe' : 'pwsh',
			['-NoProfile', '-Command', '$a = @($env:DEVDESK_AZ_ARGS | ConvertFrom-Json); & az @a -o json'],
			{ timeout: 120_000, windowsHide: true, maxBuffer: 16 * 1024 * 1024, env: { ...process.env, DEVDESK_AZ_ARGS: JSON.stringify(args) } },
			(error, stdout, stderr) => {
				if (error) {
					const message = stderr.split(/\r?\n/).find(l => l.trim() && !l.startsWith('WARNING')) ?? error.message;
					log.appendLine(`✗ az: ${message}`);
					reject(new Error(message));
				} else {
					log.appendLine('✓ az');
					resolve(stdout);
				}
			});
	});
}

async function runGit(folder: string, args: string[], detail: string, log: vscode.OutputChannel): Promise<boolean> {
	if (!await confirm([`git -C ${quote(folder)} ${args.map(quote).join(' ')}`], detail)) {
		return false;
	}
	log.appendLine(`▶ git ${args.join(' ')}  (${folder})`);
	await git(folder, args, 180_000);
	log.appendLine(`✓ git ${args[0]}`);
	return true;
}

async function runAz(args: string[], detail: string, log: vscode.OutputChannel): Promise<boolean> {
	if (!await confirm([`az ${args.map(quote).join(' ')}`], detail)) {
		return false;
	}
	await az(args, log);
	return true;
}

async function runGitHub(repo: RemoteRepo, method: string, route: string, body: object | undefined, detail: string, log: vscode.OutputChannel): Promise<boolean> {
	if (!await confirm([`${method} https://api.github.com${route}${body ? `\n${JSON.stringify(body)}` : ''}`], detail)) {
		return false;
	}
	const token = await githubToken(repo.path);
	if (!token) {
		throw new Error('No saved GitHub sign-in for this remote.');
	}
	log.appendLine(`▶ GitHub ${method} ${route}`);
	await github(token, method, route, body);
	log.appendLine('✓ GitHub');
	return true;
}

export interface RemoteTarget {
	branch?: string;
	/** PR or run id. */
	id?: number;
}

/**
 * Runs one action on a repo after showing the exact command. Returns a line for the status bar,
 * or undefined when the user cancelled.
 */
export async function remoteAction(repo: RemoteRepo, action: string, target: RemoteTarget, log: vscode.OutputChannel): Promise<string | undefined> {
	const info = repo.info;
	const branch = repo.branches.find(b => b.name === target.branch);
	const pr = repo.prs.find(p => p.id === target.id);
	const run = repo.runs.find(r => r.id === target.id);
	const adoScope = info?.provider === 'ado' ? ['--org', info.org, '--project', info.project] : [];
	const gh = info?.provider === 'github' ? `/repos/${info.org}/${info.repo}` : '';

	switch (action) {
		case 'checkout': {
			if (!branch) {
				return undefined;
			}
			if (branch.worktree) {
				throw new Error(`${branch.name} is already checked out in ${branch.worktree}.`);
			}
			const detail = branch.remoteOnly
				? `Creates the local branch "${branch.name}" tracking origin/${branch.name} and switches the main worktree to it. Git refuses when uncommitted changes would be overwritten.`
				: `Switches the main worktree of ${repo.name} to "${branch.name}". Git refuses when uncommitted changes would be overwritten.`;
			return await runGit(repo.path, ['switch', branch.name], detail, log) ? `${repo.name}: switched to ${branch.name}` : undefined;
		}
		case 'pull':
			if (!branch?.worktree) {
				throw new Error('Pull needs a branch that is checked out.');
			}
			return await runGit(branch.worktree, ['pull', '--ff-only'], `Fast-forwards "${branch.name}" to its upstream. Nothing is merged or rebased; git stops when a fast-forward is not possible.`, log)
				? `${repo.name}: pulled ${branch.name}` : undefined;
		case 'push': {
			if (!branch || branch.remoteOnly) {
				return undefined;
			}
			const args = branch.hasUpstream && !branch.gone ? ['push', 'origin', branch.name] : ['push', '-u', 'origin', branch.name];
			return await runGit(repo.path, args, `Pushes "${branch.name}" to origin${args.includes('-u') ? ' and sets it as upstream' : ''}. Never a force push.`, log)
				? `${repo.name}: pushed ${branch.name}` : undefined;
		}
		case 'prCreate': {
			if (!branch || !info) {
				return undefined;
			}
			if (!branch.remoteOnly && (!branch.hasUpstream || branch.gone)) {
				throw new Error(`Push "${branch.name}" first: it is not on origin yet.`);
			}
			const subject = (await git(repo.path, ['log', '-1', '--format=%s', branch.remoteOnly ? `origin/${branch.name}` : branch.name], 8000).catch(() => '')).trim();
			const title = (await vscode.window.showInputBox({ prompt: vscode.l10n.t('Pull request title'), value: subject }))?.trim();
			if (!title) {
				return undefined;
			}
			const base = (await vscode.window.showInputBox({ prompt: vscode.l10n.t('Target branch'), value: repo.defaultBranch || 'main' }))?.trim();
			if (!base) {
				return undefined;
			}
			const kind = await vscode.window.showQuickPick([{ label: 'Draft', draft: true }, { label: 'Ready for review', draft: false }], { placeHolder: vscode.l10n.t('Create as') });
			if (!kind) {
				return undefined;
			}
			const detail = `Creates a pull request in ${info.repo} from "${branch.name}" into "${base}".`;
			const done = info.provider === 'ado'
				? await runAz(['repos', 'pr', 'create', ...adoScope, '--repository', info.repo, '--source-branch', branch.name, '--target-branch', base, '--title', title, '--draft', String(kind.draft)], detail, log)
				: await runGitHub(repo, 'POST', `${gh}/pulls`, { title, head: branch.name, base, draft: kind.draft }, detail, log);
			return done ? `${repo.name}: pull request created for ${branch.name}` : undefined;
		}
		case 'prVote': {
			if (!pr || !info) {
				return undefined;
			}
			if (info.provider === 'ado') {
				const vote = await vscode.window.showQuickPick(
					[['Approve', 'approve'], ['Approve with suggestions', 'approve-with-suggestions'], ['Wait for author', 'wait-for-author'], ['Reject', 'reject'], ['Reset my vote', 'reset']].map(([label, value]) => ({ label, value })),
					{ placeHolder: `PR ${pr.id}: ${pr.title}` });
				return vote && await runAz(['repos', 'pr', 'set-vote', '--id', String(pr.id), '--vote', vote.value, '--org', info.org], `Sets your vote on PR ${pr.id} "${pr.title}" to: ${vote.label}.`, log)
					? `PR ${pr.id}: vote set to ${vote.label}` : undefined;
			}
			const event = await vscode.window.showQuickPick([{ label: 'Approve', value: 'APPROVE' }, { label: 'Request changes', value: 'REQUEST_CHANGES' }], { placeHolder: `PR #${pr.id}: ${pr.title}` });
			if (!event) {
				return undefined;
			}
			const text = event.value === 'REQUEST_CHANGES' ? (await vscode.window.showInputBox({ prompt: vscode.l10n.t('What needs to change? (required by GitHub)') }))?.trim() : '';
			if (event.value === 'REQUEST_CHANGES' && !text) {
				return undefined;
			}
			return await runGitHub(repo, 'POST', `${gh}/pulls/${pr.id}/reviews`, text ? { event: event.value, body: text } : { event: event.value }, `Submits a review on PR #${pr.id} "${pr.title}": ${event.label}.`, log)
				? `PR #${pr.id}: ${event.label}` : undefined;
		}
		case 'prComment': {
			if (!pr || !info) {
				return undefined;
			}
			const text = (await vscode.window.showInputBox({ prompt: vscode.l10n.t('Comment on PR {0}', pr.id) }))?.trim();
			if (!text) {
				return undefined;
			}
			const detail = `Posts this comment on PR ${pr.id} "${pr.title}" under your name:\n\n${text}`;
			if (info.provider === 'github') {
				return await runGitHub(repo, 'POST', `${gh}/issues/${pr.id}/comments`, { body: text }, detail, log) ? `PR #${pr.id}: comment posted` : undefined;
			}
			// `az repos pr` has no comment command, so the thread is posted through the REST route.
			const file = path.join(os.tmpdir(), `devdesk-comment-${crypto.randomBytes(8).toString('hex')}.json`);
			fs.writeFileSync(file, JSON.stringify({ comments: [{ parentCommentId: 0, content: text, commentType: 1 }], status: 1 }), 'utf8');
			try {
				return await runAz(['devops', 'invoke', '--area', 'git', '--resource', 'pullRequestThreads', '--route-parameters', `project=${info.project}`, `repositoryId=${info.repo}`, `pullRequestId=${pr.id}`,
					'--http-method', 'POST', '--api-version', '7.1', '--in-file', file, '--org', info.org], detail, log) ? `PR ${pr.id}: comment posted` : undefined;
			} finally {
				fs.rmSync(file, { force: true });
			}
		}
		case 'runRerun': {
			if (!run || !info) {
				return undefined;
			}
			const done = info.provider === 'ado'
				? await runAz(['pipelines', 'run', '--id', String(run.definitionId), '--branch', run.branch, ...adoScope], `Queues a new run of the pipeline "${run.name}" on "${run.branch}".`, log)
				: await runGitHub(repo, 'POST', `${gh}/actions/runs/${run.id}/rerun`, undefined, `Re-runs the workflow run "${run.name}" on "${run.branch}".`, log);
			return done ? `${repo.name}: ${run.name} queued on ${run.branch}` : undefined;
		}
	}
	return undefined;
}

/** Changes the state of an Azure DevOps work item after showing the command. */
export async function setWorkItemState(id: number, title: string, org: string, log: vscode.OutputChannel): Promise<string | undefined> {
	const picked = await vscode.window.showQuickPick(['New', 'Accepted', 'Active', 'Blocked', 'Review', 'Test', 'Closed', 'Other…'], { placeHolder: `${id}: ${title}` });
	const state = picked === 'Other…' ? (await vscode.window.showInputBox({ prompt: vscode.l10n.t('State name, exactly as on the board') }))?.trim() : picked;
	if (!state) {
		return undefined;
	}
	const args = ['boards', 'work-item', 'update', '--id', String(id), '--state', state];
	if (org) {
		args.push('--org', org);
	}
	return await runAz(args, `Sets work item ${id} "${title}" to state "${state}".`, log) ? `Work item ${id}: ${state}` : undefined;
}
