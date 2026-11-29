/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Ollys Desk contributors.
 *  Licensed under the MIT License. See LICENSE in the repository root.
 *--------------------------------------------------------------------------------------------*/

import * as path from 'path';
import * as vscode from 'vscode';
import { addIdea } from './desk';
import { DeskPanel, GitFilter } from './deskPanel';
import { git, GitOverviewRow } from './git';
import { findRepoRoot } from './repo';
import { onDidChangeTerminals, terminalSummary } from './terminals';
import { DeskTree, TreeNode } from './trees';

// The sidebars of the Ollys Desk areas (native trees) and the status bar items.

const count = (value: number | undefined) => value === undefined ? '' : String(value);

const skillsTree: TreeNode[] = [
	{ label: 'Plan Day', icon: 'play', command: 'devdesk.skill.planDay' },
	{ label: 'Wrap Up', icon: 'play', command: 'devdesk.skill.wrapUp' },
	{ label: 'PR Queue', icon: 'play', command: 'devdesk.skill.prQueue' },
	{ label: 'Weekly Review', icon: 'play', command: 'devdesk.skill.weekly' },
	{ label: 'Next Project', icon: 'play', command: 'devdesk.skill.project' },
	{ label: 'Systems Brief', icon: 'play', command: 'devdesk.skill.systems' },
];

const toolsTree: TreeNode[] = [
	{ label: 'Focus and Time', icon: 'watch', command: 'devdesk.tab.focus' },
	{ label: 'Services and Ports', icon: 'server-process', command: 'devdesk.tab.services' },
	{ label: 'Standup', icon: 'comment-discussion', command: 'devdesk.tab.standup' },
	{ label: 'Agents and Tokens', icon: 'graph', command: 'devdesk.tab.agents' },
	{ label: 'Web', icon: 'globe', command: 'devdesk.tab.web' },
	{
		label: 'Desk', children: [
			{ label: 'New Claude Session', icon: 'sparkle', command: 'devdesk.claude' },
			{ label: 'New Terminal in Desk Repo', icon: 'terminal-powershell', command: 'devdesk.terminal' },
			{ label: 'Connect Microsoft 365', icon: 'plug', command: 'devdesk.connectM365' },
			{ label: 'Set Window Opacity...', icon: 'color-mode', command: 'devdesk.setOpacity' },
			{ label: 'Install Default Extensions...', icon: 'extensions', command: 'devdesk.installDefaultExtensions' },
			{ label: 'Show Log', icon: 'output', command: 'devdesk.showLog' },
		]
	},
];

const stageLabels: Record<string, string> = { inbox: 'Inbox', shaping: 'Shaping', brief: 'Brief', backlog: 'Backlog', active: 'Active' };

function gitNode(row: GitOverviewRow): TreeNode {
	const badges = [
		row.modified + row.untracked > 0 ? '●' : '',
		row.ahead ? `↑${row.ahead}` : '',
		row.behind ? `↓${row.behind}` : '',
	].filter(Boolean).join(' ');
	return {
		id: row.path,
		label: row.isWorktree ? `wt: ${row.name}` : row.name,
		description: `${row.branch}${badges ? ` ${badges}` : ''}`,
		tooltip: `${row.path}\n${row.error ?? `${row.commit} ${row.subject} · ${row.when}`}`,
		icon: row.isWorktree ? 'git-branch' : 'repo',
		color: row.modified + row.untracked > 0 ? 'gitDecoration.modifiedResourceForeground' : undefined,
		contextValue: 'gitRepo',
		command: 'devdesk.git.open',
	};
}

export function registerViews(context: vscode.ExtensionContext, desk: DeskPanel): void {
	let snapshot = desk.snapshot();

	const trees: [string, DeskTree][] = [
		['devdesk.today', new DeskTree(() => [
			{ label: 'Overview', icon: 'home', command: 'devdesk.tab.overview' },
			{ label: 'Meetings', icon: 'calendar', description: count(snapshot.meetings), command: 'devdesk.tab.today' },
			{ label: 'List', icon: 'checklist', description: count(snapshot.openToday), command: 'devdesk.tab.list' },
			{ label: 'Journal', icon: 'notebook', command: 'devdesk.tab.journal' },
			{ label: 'Notes', icon: 'note', command: 'devdesk.tab.notes' },
			{ label: 'Docs', icon: 'book', command: 'devdesk.tab.docs' },
			{ label: 'Start Page', icon: 'info', command: 'devdesk.showStartPage' },
		])],
		['devdesk.skills', new DeskTree(() => skillsTree)],
		['devdesk.git', new DeskTree(() => {
			const rows = snapshot.gitRows;
			if (rows.length === 0) {
				return [{ label: 'Open Git Overview', icon: 'git-branch', command: 'devdesk.tab.gitOverview' }];
			}
			return rows.filter(r => !r.isWorktree || !rows.some(p => !p.isWorktree && p.path === r.main)).map(repo => {
				const worktrees = rows.filter(r => r.isWorktree && r.main === repo.path).map(gitNode);
				return worktrees.length && !repo.isWorktree ? { ...gitNode(repo), children: worktrees } : gitNode(repo);
			});
		})],
		['devdesk.git.remotes', new DeskTree(() => {
			const remotes = snapshot.remotes;
			if (!remotes) {
				return [{ label: 'Open Remotes', icon: 'cloud', description: 'GitHub and Azure DevOps', command: 'devdesk.tab.remote' }];
			}
			return remotes.map(repo => ({
				label: repo.name,
				icon: repo.info?.provider === 'ado' ? 'azure-devops' : repo.info?.provider === 'github' ? 'github' : 'repo',
				description: [repo.prs.length ? ` PR` : '', repo.failed.length ? ` failed` : '', ` branches`].filter(Boolean).join(' · '),
				tooltip: repo.error ?? repo.info?.web ?? 'No GitHub or Azure DevOps remote',
				collapsed: repo.prs.length + repo.failed.length === 0,
				children: [
					...repo.prs.map(pr => ({ id: pr.url, label: `# `, icon: pr.isDraft ? 'git-pull-request-draft' : 'git-pull-request', description: ` → `, tooltip: ` · `, command: 'devdesk.git.openUrl' })),
					...repo.failed.map(run => ({ id: run.url, label: run.name, icon: 'error', color: 'charts.red', description: ` · `, command: 'devdesk.git.openUrl' })),
					{ label: 'Branches and Actions', icon: 'git-branch', description: String(repo.branches.length), command: 'devdesk.tab.remote', args: [] },
				],
			}));
		})],
		['devdesk.git.filters', new DeskTree(() => ([['dirty', 'Dirty Only', 'circle-filled'], ['sync', 'Ahead / Behind', 'arrow-swap'], ['pr', 'Has Open PR', 'git-pull-request']] as const).map(([id, label, icon]) => ({
			id, label, icon: snapshot.gitFilters.has(id) ? 'check' : icon, description: snapshot.gitFilters.has(id) ? 'on' : '', command: 'devdesk.git.filter',
		})))],
		['devdesk.plan', new DeskTree(() => [
			...snapshot.plan.map(card => ({ id: card.id, label: card.title, icon: 'lightbulb', description: stageLabels[card.stage], command: 'devdesk.plan.open' })),
			{ label: 'New Idea (Ctrl+Alt+I)', icon: 'add', command: 'devdesk.idea.new', args: [] },
		])],
		['devdesk.plan.views', new DeskTree(() => [
			{ label: 'Board', icon: 'layout', command: 'devdesk.tab.board' },
			{ label: 'List', icon: 'list-unordered', command: 'devdesk.tab.ideas' },
		])],
		['devdesk.work', new DeskTree(() => [
			{ label: 'Needs Me', icon: 'report', description: count(snapshot.reviews), command: 'devdesk.tab.work' },
			{ label: 'My PRs', icon: 'git-pull-request', description: count(snapshot.myPrs), command: 'devdesk.tab.work' },
			{ label: 'Pipelines', icon: 'error', description: snapshot.remotes ? String(snapshot.remotes.reduce((sum, repo) => sum + repo.failed.length, 0)) : '?', tooltip: 'Failed pipeline runs (latest per pipeline and branch).', command: 'devdesk.tab.work' },
			{ label: 'Work Items', icon: 'checklist', description: count(snapshot.workItems), command: 'devdesk.tab.work' },
		])],
		['devdesk.tools', new DeskTree(() => toolsTree)],
	];
	for (const [id, tree] of trees) {
		context.subscriptions.push(vscode.window.registerTreeDataProvider(id, tree));
	}

	// ----- status bar -----

	const item = (id: string, priority: number, command: string, tooltip: string) => {
		const bar = vscode.window.createStatusBarItem(`devdesk.${id}`, vscode.StatusBarAlignment.Left, priority);
		bar.name = `Ollys Desk: ${tooltip}`;
		bar.command = command;
		bar.tooltip = tooltip;
		context.subscriptions.push(bar);
		return bar;
	};
	const branchItem = item('branch', 50, 'devdesk.tab.gitOverview', 'Branch and worktree of the open folder');
	const prItem = item('prs', 49, 'devdesk.tab.work', 'Open PRs that involve you');
	const pipelineItem = item('pipelines', 48, 'devdesk.tab.work', 'Failed pipelines');
	const terminalItem = item('terminals', 47, 'devdesk.terminals.layout.pick', 'Ollys Desk terminals. Click to pick a layout');
	const focusItem = item('focus', 46, 'devdesk.tab.focus', 'Focus timer');
	const tokenItem = item('tokens', 45, 'devdesk.tab.agents', 'Claude Code tokens today');
	pipelineItem.show();
	tokenItem.text = '$(pulse) ? tokens';
	tokenItem.show();

	const updateBranch = async () => {
		const folder = vscode.workspace.workspaceFolders?.find(f => f.uri.scheme === 'file')?.uri.fsPath;
		if (!folder) {
			branchItem.hide();
			return;
		}
		try {
			const [branch, top] = (await git(folder, ['rev-parse', '--abbrev-ref', 'HEAD', '--show-toplevel'], 5000)).trim().split(/\r?\n/);
			branchItem.text = `$(git-branch) ${branch} · wt: ${path.basename(top ?? folder)}`;
			branchItem.show();
		} catch {
			branchItem.hide();
		}
	};
	const updateTokens = async () => {
		const tokens = await desk.tokensToday();
		const short = tokens === undefined ? '?' : tokens >= 1e6 ? `${(tokens / 1e6).toFixed(1)}M` : tokens >= 1e3 ? `${Math.round(tokens / 1e3)}k` : String(tokens);
		tokenItem.text = `$(pulse) ${short} tokens today`;
	};
	const updateTerminals = () => {
		const t = terminalSummary();
		terminalItem.text = `$(terminal) ${t.total}${t.busy ? ` · ${t.busy} busy` : ''}${t.layout ? ` · ${t.layout}` : ''}`;
		terminalItem.show();
	};
	const updateFocus = () => {
		const label = desk.snapshot().focusLabel;
		focusItem.text = `$(watch) ${label || 'focus'}`;
		focusItem.show();
	};
	const update = () => {
		snapshot = desk.snapshot();
		for (const [, tree] of trees) {
			tree.refresh();
		}
		const prs = snapshot.reviews === undefined ? undefined : snapshot.reviews + (snapshot.myPrs ?? 0);
		prItem.text = `$(git-pull-request) ${prs ?? '?'} PRs`;
		prItem.show();
		const failed = snapshot.remotes?.reduce((sum, repo) => sum + repo.failed.length, 0);
		pipelineItem.text = ` ${failed ?? '?'} pipelines`;
		pipelineItem.tooltip = failed === undefined ? 'Failed pipelines. Open Work or Remotes to load them' : 'Failed pipelines (latest run per pipeline and branch)';
		updateFocus();
	};

	const tick = setInterval(updateFocus, 1000);
	const slow = setInterval(() => {
		updateBranch();
		updateTokens();
	}, 5 * 60 * 1000);
	context.subscriptions.push(
		{ dispose: () => { clearInterval(tick); clearInterval(slow); } },
		desk.onDidChange(update),
		onDidChangeTerminals(updateTerminals),
		vscode.window.onDidChangeWindowState(state => {
			if (state.focused) {
				updateBranch();
			}
		}),
	);
	update();
	updateTerminals();
	updateBranch();
	updateTokens();

	// ----- commands of the trees -----

	const idOf = (node: unknown) => (node as TreeNode | undefined)?.id;
	context.subscriptions.push(
		vscode.commands.registerCommand('devdesk.git.open', node => {
			const id = idOf(node);
			return id ? desk.openGitRepo(id) : desk.show('gitOverview');
		}),
		vscode.commands.registerCommand('devdesk.git.pwshHere', node => vscode.commands.executeCommand('devdesk.terminals.pwshHere', idOf(node))),
		vscode.commands.registerCommand('devdesk.git.claudeHere', node => vscode.commands.executeCommand('devdesk.terminals.claudeHere', idOf(node))),
		vscode.commands.registerCommand('devdesk.git.filter', node => {
			const id = idOf(node);
			if (id) {
				desk.toggleGitFilter(id as GitFilter);
			}
		}),
		vscode.commands.registerCommand('devdesk.git.remotes.refresh', () => desk.refreshRemotes()),
		vscode.commands.registerCommand('devdesk.git.openUrl', node => {
			const url = idOf(node);
			if (url && /^https:\/\//i.test(url)) {
				return vscode.env.openExternal(vscode.Uri.parse(url));
			}
			return undefined;
		}),
		vscode.commands.registerCommand('devdesk.git.refresh', () => desk.refreshGitOverview()),
		vscode.commands.registerCommand('devdesk.git.fetchAll', () => desk.fetchAllRepos()),
		vscode.commands.registerCommand('devdesk.plan.open', node => {
			const id = idOf(node);
			if (id) {
				desk.openIdea(id);
			} else {
				desk.show('board');
			}
		}),
		vscode.commands.registerCommand('devdesk.idea.new', async () => {
			const root = findRepoRoot();
			if (!root) {
				return;
			}
			const text = (await vscode.window.showInputBox({ prompt: vscode.l10n.t('New idea. It is added to projects/_ideas.md with today\'s date.') }))?.trim();
			if (text) {
				addIdea(root, text, 'M');
			}
		}),
	);
}
