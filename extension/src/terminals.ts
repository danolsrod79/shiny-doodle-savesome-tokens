/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Ollys Desk contributors.
 *  Licensed under the MIT License. See LICENSE in the repository root.
 *--------------------------------------------------------------------------------------------*/

import * as path from 'path';
import * as vscode from 'vscode';
import { git, loadOverview, reposFromSources } from './git';
import { deskSetting, findRepoRoot } from './repo';
import { DeskTree, TreeNode } from './trees';

// Every Ollys Desk terminal is created here, so each one has a role (icon and colour), is listed in
// the Terminals view and can be saved in a workspace. Terminals are native VS Code terminals;
// side by side and grids come from editor groups.

export type TerminalRole = 'claude' | 'skill' | 'pwsh' | 'signin' | 'script';
type AnyRole = TerminalRole | 'other';
type TerminalStatus = 'busy' | 'idle' | 'done' | 'failed' | '?';
export type LayoutName = 'single' | 'sideBySide' | 'stacked' | 'grid2x2';

export interface DeskTerminalSpec {
	role: TerminalRole;
	name: string;
	cwd: string;
	/** Where the terminal opens. Default: the panel. */
	location?: 'panel' | 'editor';
	/** PowerShell command line to run once the shell is up. Without it the terminal is a plain shell. */
	command?: string;
	/** Editor group (1-based) when `location` is `editor`. */
	viewColumn?: number;
}

interface Entry {
	readonly id: number;
	readonly terminal: vscode.Terminal;
	readonly role: AnyRole;
	readonly name: string;
	readonly cwd: string;
	readonly command?: string;
	readonly createdAt: number;
	status: TerminalStatus;
	location: 'panel' | 'editor';
}

interface SavedWorkspace {
	name: string;
	layout: LayoutName;
	terminals: { role: TerminalRole; name: string; cwd: string; command?: string }[];
}

const roles: Record<AnyRole, { label: string; icon: string; color: string }> = {
	claude: { label: 'Claude', icon: 'sparkle', color: 'terminal.ansiYellow' },
	skill: { label: 'Skills', icon: 'play', color: 'terminal.ansiMagenta' },
	pwsh: { label: 'pwsh', icon: 'terminal-powershell', color: 'terminal.ansiBlue' },
	signin: { label: 'Sign-in', icon: 'plug', color: 'terminal.ansiCyan' },
	script: { label: 'Scripts', icon: 'run', color: 'terminal.ansiGreen' },
	other: { label: 'Other', icon: 'terminal', color: 'terminal.ansiWhite' },
};

const layouts: Record<LayoutName, { label: string; icon: string; panes: number; layout: object }> = {
	single: { label: 'Single', icon: 'window', panes: 1, layout: { groups: [{}] } },
	sideBySide: { label: 'Side by Side', icon: 'split-horizontal', panes: 2, layout: { orientation: 0, groups: [{}, {}] } },
	stacked: { label: 'Stacked', icon: 'split-vertical', panes: 2, layout: { orientation: 1, groups: [{}, {}] } },
	grid2x2: { label: '2 × 2', icon: 'layout', panes: 4, layout: { orientation: 0, groups: [{ groups: [{}, {}] }, { groups: [{}, {}] }] } },
};

const workspacesKey = 'devdesk.terminalWorkspaces';
const entries: Entry[] = [];
const changed = new vscode.EventEmitter<void>();
let nextId = 1;
let currentLayout: LayoutName | undefined;
let log: vscode.OutputChannel | undefined;

/** Fires when a terminal is added, removed or changes status. */
export const onDidChangeTerminals = changed.event;

function shell(): string {
	return process.platform === 'win32' ? 'pwsh.exe' : 'pwsh';
}

function delay(ms: number): Promise<void> {
	return new Promise(resolve => setTimeout(resolve, ms));
}

function entryOf(terminal: vscode.Terminal | undefined): Entry | undefined {
	return entries.find(e => e.terminal === terminal);
}

/** Terminals in the order the tree shows them: by role, then by age. */
function ordered(): Entry[] {
	const order = Object.keys(roles);
	return [...entries].sort((a, b) => (order.indexOf(a.role) - order.indexOf(b.role)) || (a.createdAt - b.createdAt));
}

export function terminalSummary(): { total: number; busy: number; layout: string } {
	return { total: entries.length, busy: entries.filter(e => e.status === 'busy').length, layout: currentLayout ? layouts[currentLayout].label : '' };
}

/**
 * Runs the command through shell integration when the shell reports it (that gives busy and done),
 * and types it into the terminal otherwise.
 */
function runWhenReady(entry: Entry, command: string): void {
	let sent = false;
	const send = (integration: vscode.TerminalShellIntegration | undefined) => {
		if (sent) {
			return;
		}
		sent = true;
		listener.dispose();
		clearTimeout(timer);
		if (integration) {
			integration.executeCommand(command);
		} else {
			entry.terminal.sendText(command, true);
		}
	};
	const listener = vscode.window.onDidChangeTerminalShellIntegration(e => {
		if (e.terminal === entry.terminal) {
			send(e.shellIntegration);
		}
	});
	const timer = setTimeout(() => send(entry.terminal.shellIntegration), 3000);
	if (entry.terminal.shellIntegration) {
		send(entry.terminal.shellIntegration);
	}
}

/** Creates a terminal with the icon and colour of its role and lists it in the Terminals view. */
export function createDeskTerminal(spec: DeskTerminalSpec): vscode.Terminal {
	const role = roles[spec.role];
	const shellArgs = ['-NoLogo'];
	if (spec.role === 'signin' || spec.role === 'script') {
		shellArgs.push('-ExecutionPolicy', 'Bypass');
	}
	const inEditor = spec.location === 'editor';
	log?.appendLine(`▶ terminal "${spec.name}" (${spec.role}) in ${spec.cwd}${spec.command ? `: ${spec.command}` : ''}`);
	const terminal = vscode.window.createTerminal({
		name: spec.name,
		shellPath: shell(),
		shellArgs,
		cwd: spec.cwd,
		iconPath: new vscode.ThemeIcon(role.icon),
		color: new vscode.ThemeColor(role.color),
		location: inEditor ? { viewColumn: spec.viewColumn ?? vscode.ViewColumn.Active } : vscode.TerminalLocation.Panel,
	});
	const entry: Entry = {
		id: nextId++, terminal, role: spec.role, name: spec.name, cwd: spec.cwd, command: spec.command,
		createdAt: Date.now(), status: spec.command ? 'busy' : '?', location: inEditor ? 'editor' : 'panel',
	};
	entries.push(entry);
	if (spec.command) {
		runWhenReady(entry, spec.command);
	}
	terminal.show();
	changed.fire();
	return terminal;
}

/** A Claude session in any folder. The prompt is optional. */
export function claudeCommand(prompt: string): string {
	// Same quoting as the WPF app: single quotes doubled, double quotes removed.
	const safe = prompt.replace(/"/g, '').replace(/'/g, `''`);
	return safe ? `claude '${safe}'` : 'claude';
}

async function pickFolder(folder: unknown): Promise<string | undefined> {
	if (typeof folder === 'string' && folder) {
		return folder;
	}
	const picked = await vscode.window.showOpenDialog({ canSelectFolders: true, canSelectFiles: false, openLabel: vscode.l10n.t('Open Terminal Here') });
	return picked?.[0]?.fsPath;
}

// ---------- layouts ----------

async function applyLayout(name: LayoutName): Promise<void> {
	const preset = layouts[name];
	const shown = ordered().slice(0, preset.panes);
	// Terminals still in the panel move to the editor area first.
	for (const entry of shown.filter(e => e.location === 'panel')) {
		entry.terminal.show();
		await delay(150);
		await vscode.commands.executeCommand('workbench.action.terminal.moveToEditor');
		entry.location = 'editor';
	}
	await vscode.commands.executeCommand('vscode.setEditorLayout', preset.layout);
	for (let i = 0; i < shown.length; i++) {
		shown[i].terminal.show();
		await delay(200);
		if (vscode.window.activeTerminal === shown[i].terminal) {
			await vscode.commands.executeCommand('moveActiveEditor', { to: 'position', by: 'group', value: i + 1 });
		}
	}
	shown[0]?.terminal.show();
	currentLayout = name;
	changed.fire();
}

// ---------- saved workspaces ----------

function savedWorkspaces(context: vscode.ExtensionContext): SavedWorkspace[] {
	return context.globalState.get<SavedWorkspace[]>(workspacesKey, []);
}

async function saveWorkspace(context: vscode.ExtensionContext): Promise<void> {
	const terminals = ordered().filter(e => e.role !== 'other').map(e => ({ role: e.role as TerminalRole, name: e.name, cwd: e.cwd, command: e.command }));
	if (terminals.length === 0) {
		vscode.window.showInformationMessage(vscode.l10n.t('There are no Ollys Desk terminals to save.'));
		return;
	}
	const name = (await vscode.window.showInputBox({ prompt: vscode.l10n.t('Name for this workspace ({0} terminals)', terminals.length), placeHolder: 'Monday setup' }))?.trim();
	if (!name) {
		return;
	}
	const layout = currentLayout ?? (terminals.length >= 3 ? 'grid2x2' : terminals.length === 2 ? 'sideBySide' : 'single');
	await context.globalState.update(workspacesKey, [...savedWorkspaces(context).filter(w => w.name !== name), { name, layout, terminals }]);
	changed.fire();
}

async function restoreWorkspace(context: vscode.ExtensionContext, name: string): Promise<void> {
	const workspace = savedWorkspaces(context).find(w => w.name === name);
	if (!workspace) {
		return;
	}
	const preset = layouts[workspace.layout] ?? layouts.single;
	await vscode.commands.executeCommand('vscode.setEditorLayout', preset.layout);
	workspace.terminals.forEach((t, i) => {
		createDeskTerminal({ ...t, location: 'editor', viewColumn: Math.min(i, preset.panes - 1) + 1 });
	});
	currentLayout = workspace.layout;
	changed.fire();
}

// ---------- terminals only ----------
//
// One button hides everything but terminals and the left menu: the panel, the secondary side bar
// and the status bar go, and the editor area holds one terminal per chosen repo or worktree.
// Terminals in the editor area are editor tabs, so they can be dragged to any edge of any group
// and the borders between groups can be resized.

const terminalModeFoldersKey = 'devdesk.terminalMode.folders';
const terminalModeKey = 'devdesk.terminalMode.on';
let terminalMode = false;

function samePath(a: string, b: string): boolean {
	return path.normalize(a).toLowerCase() === path.normalize(b).toLowerCase();
}

/** A grid of `count` editor groups: columns side by side, each split into rows. */
function gridLayout(count: number): object {
	const columns = Math.ceil(Math.sqrt(count));
	const groups: object[] = [];
	let left = count;
	for (let column = 0; column < columns; column++) {
		const rows = Math.ceil(left / (columns - column));
		left -= rows;
		groups.push(rows > 1 ? { groups: Array.from({ length: rows }, () => ({})) } : {});
	}
	return { orientation: 0, groups };
}

interface FolderPick extends vscode.QuickPickItem {
	folder: string;
	title: string;
}

/** Every repo of the Git overview and its linked worktrees. Azure DevOps repos come first. */
async function repoFolderPicks(context: vscode.ExtensionContext, root: string): Promise<FolderPick[]> {
	const extra = deskSetting<string[]>('git.extraRepos', []);
	const repos = [...new Set([...reposFromSources(root), ...(Array.isArray(extra) ? extra : []).map(p => path.normalize(p))])];
	const [rows, remotes] = await Promise.all([
		loadOverview(repos),
		Promise.all(repos.map(repo => git(repo, ['remote', 'get-url', 'origin'], 5000).then(url => url.trim(), () => ''))),
	]);
	const provider = (main: string) => {
		const url = remotes[repos.findIndex(repo => samePath(repo, main))] ?? '';
		return /dev\.azure\.com|visualstudio\.com/i.test(url) ? 'ado' : /github\.com/i.test(url) ? 'github' : 'other';
	};
	const last = context.globalState.get<string[]>(terminalModeFoldersKey);
	const order = ['ado', 'github', 'other'];
	return rows
		.filter(row => !row.error)
		.map(row => {
			const kind = provider(row.main);
			const title = row.isWorktree ? `${path.basename(row.main)} · ${row.name}` : row.name;
			return {
				kind,
				pick: {
					folder: row.path,
					title,
					label: `$(${kind === 'ado' ? 'azure-devops' : kind === 'github' ? 'github' : 'repo'}) ${title}`,
					description: `${row.branch}${row.isWorktree ? ' · worktree' : ''}${row.modified + row.untracked ? ` · ${row.modified + row.untracked} changed` : ''}`,
					detail: row.path,
					// The last choice is remembered; the first time, the Azure DevOps folders are ticked.
					picked: last ? last.some(folder => samePath(folder, row.path)) : kind === 'ado',
				} satisfies FolderPick,
			};
		})
		.sort((a, b) => order.indexOf(a.kind) - order.indexOf(b.kind))
		.map(item => item.pick);
}

async function enterTerminalMode(context: vscode.ExtensionContext): Promise<void> {
	const root = findRepoRoot();
	if (!root) {
		vscode.window.showWarningMessage(vscode.l10n.t('Desk repo not found. Open the desk folder or set devdesk.repoRoot.'));
		return;
	}
	const picks = await vscode.window.withProgress({ location: vscode.ProgressLocation.Window, title: vscode.l10n.t('Reading repos and worktrees') }, () => repoFolderPicks(context, root));
	if (picks.length === 0) {
		vscode.window.showWarningMessage(vscode.l10n.t('No repos found. They come from "Local repos" in context/sources.md and the devdesk.git.extraRepos setting.'));
		return;
	}
	const chosen = await vscode.window.showQuickPick(picks, {
		canPickMany: true, matchOnDescription: true, matchOnDetail: true,
		title: vscode.l10n.t('Terminals Only'),
		placeHolder: vscode.l10n.t('Tick the repos and worktrees to open, one terminal each'),
	});
	if (!chosen || chosen.length === 0) {
		return;
	}
	await context.globalState.update(terminalModeFoldersKey, chosen.map(pick => pick.folder));

	// Only terminals stay in the editor area. Tabs with unsaved changes are left alone.
	const others = vscode.window.tabGroups.all.flatMap(group => group.tabs).filter(tab => !(tab.input instanceof vscode.TabInputTerminal) && !tab.isDirty);
	if (others.length) {
		await vscode.window.tabGroups.close(others, true);
	}

	await vscode.commands.executeCommand('vscode.setEditorLayout', gridLayout(chosen.length));
	for (let i = 0; i < chosen.length; i++) {
		const existing = entries.find(e => e.location === 'editor' && e.cwd && samePath(e.cwd, chosen[i].folder));
		if (existing) {
			// Same timing-dependent move as applyLayout.
			existing.terminal.show();
			await delay(200);
			if (vscode.window.activeTerminal === existing.terminal) {
				await vscode.commands.executeCommand('moveActiveEditor', { to: 'position', by: 'group', value: i + 1 });
			}
		} else {
			createDeskTerminal({ role: 'pwsh', name: chosen[i].title, cwd: chosen[i].folder, location: 'editor', viewColumn: i + 1 });
			await delay(100);
		}
	}
	currentLayout = undefined;
	await vscode.commands.executeCommand('workbench.action.closePanel');
	await vscode.commands.executeCommand('workbench.action.closeAuxiliaryBar');
	await setTerminalMode(context, true);
	// The left menu stays: the activity bar and the Terminals side bar, with the way out as its first row.
	await vscode.commands.executeCommand('workbench.view.extension.devdesk-terminals');
}

/** The mode is on or off for the whole app and survives a reload, like the hidden status bar it goes with. */
async function setTerminalMode(context: vscode.ExtensionContext, on: boolean): Promise<void> {
	terminalMode = on;
	await context.globalState.update(terminalModeKey, on);
	await vscode.commands.executeCommand('setContext', 'devdesk.terminalMode', on);
	await vscode.workspace.getConfiguration('workbench').update('statusBar.visible', on ? false : undefined, vscode.ConfigurationTarget.Global);
	changed.fire();
}

// ---------- views and commands ----------

function terminalNode(entry: Entry, index: number): TreeNode {
	const role = roles[entry.role];
	const mark = entry.status === 'done' ? '✔' : entry.status === 'failed' ? '✗' : entry.status;
	return {
		id: String(entry.id),
		label: entry.name,
		description: `${path.basename(entry.cwd) || entry.cwd} · ${mark}`,
		tooltip: `${entry.cwd}${entry.command ? `\n${entry.command}` : ''}\n${index < 9 ? `Ctrl+Alt+${index + 1}` : ''}`,
		icon: role.icon,
		color: role.color,
		contextValue: entry.location === 'editor' ? 'terminalInEditor' : 'terminalInPanel',
		command: 'devdesk.terminals.focus',
	};
}

export function registerTerminals(context: vscode.ExtensionContext, output: vscode.OutputChannel): void {
	log = output;

	const adopt = (terminal: vscode.Terminal) => {
		if (!entryOf(terminal)) {
			entries.push({ id: nextId++, terminal, role: 'other', name: terminal.name, cwd: '', createdAt: Date.now(), status: '?', location: 'panel' });
		}
	};
	vscode.window.terminals.forEach(adopt);

	const terminalsTree = new DeskTree(() => {
		const list = ordered();
		const groups: TreeNode[] = [];
		for (const [id, role] of Object.entries(roles)) {
			const children = list.filter(e => e.role === id).map(e => terminalNode(e, list.indexOf(e)));
			if (children.length) {
				groups.push({ label: role.label, description: String(children.length), children });
			}
		}
		// Always the first row of the left menu, so the way in and out of the mode is in one place.
		const modeRow: TreeNode = terminalMode
			? { label: 'Leave Terminals Only', icon: 'screen-normal', description: 'Ctrl+Alt+T', command: 'devdesk.terminalMode.exit' }
			: { label: 'Terminals Only…', icon: 'screen-full', description: 'Ctrl+Alt+T', command: 'devdesk.terminalMode.enter' };
		return [modeRow, ...(groups.length ? groups : [{ label: 'No terminals yet', icon: 'info' }, { label: 'New Claude Session', icon: 'sparkle', command: 'devdesk.claude' }, { label: 'New Terminal in Desk Repo', icon: 'terminal-powershell', command: 'devdesk.terminal' }])];
	});
	const layoutsTree = new DeskTree(() => (Object.keys(layouts) as LayoutName[]).map(name => ({
		label: layouts[name].label, icon: layouts[name].icon, description: currentLayout === name ? 'current' : '',
		command: `devdesk.terminals.layout.${name}`,
	})));
	const workspacesTree = new DeskTree(() => [
		...savedWorkspaces(context).map(w => ({
			id: w.name, label: w.name, icon: 'star-full', description: `${w.terminals.length} terms · ${layouts[w.layout]?.label ?? ''}`,
			tooltip: w.terminals.map(t => `${t.name} · ${t.cwd}`).join('\n'), contextValue: 'savedWorkspace', command: 'devdesk.terminals.workspace.restore',
		})),
		{ label: 'Save Current…', icon: 'add', command: 'devdesk.terminals.workspace.save' },
	]);

	const refresh = () => {
		terminalsTree.refresh();
		layoutsTree.refresh();
		workspacesTree.refresh();
	};
	const setStatus = (terminal: vscode.Terminal, status: TerminalStatus) => {
		const entry = entryOf(terminal);
		if (entry && entry.status !== status) {
			entry.status = status;
			changed.fire();
		}
	};
	const find = (node: unknown): Entry | undefined => {
		const id = (node as TreeNode | undefined)?.id;
		return id ? entries.find(e => String(e.id) === id) : entryOf(vscode.window.activeTerminal);
	};
	const register = (command: string, handler: (...args: unknown[]) => unknown) => context.subscriptions.push(vscode.commands.registerCommand(command, handler));

	context.subscriptions.push(
		changed,
		onDidChangeTerminals(refresh),
		vscode.window.registerTreeDataProvider('devdesk.terminals', terminalsTree),
		vscode.window.registerTreeDataProvider('devdesk.terminals.layouts', layoutsTree),
		vscode.window.registerTreeDataProvider('devdesk.terminals.workspaces', workspacesTree),
		vscode.window.onDidOpenTerminal(terminal => {
			adopt(terminal);
			changed.fire();
		}),
		vscode.window.onDidCloseTerminal(terminal => {
			const index = entries.findIndex(e => e.terminal === terminal);
			if (index >= 0) {
				entries.splice(index, 1);
				changed.fire();
			}
		}),
		vscode.window.onDidStartTerminalShellExecution(e => setStatus(e.terminal, 'busy')),
		vscode.window.onDidEndTerminalShellExecution(e => {
			const entry = entryOf(e.terminal);
			// A plain shell goes back to idle; a terminal that was started for one command is done.
			setStatus(e.terminal, entry?.command ? (e.exitCode ? 'failed' : 'done') : 'idle');
		}),
	);

	// On the right of the status bar. The mode hides the status bar, so the way back is the first
	// row of the Terminals side bar, the button in the editor title or Ctrl+Alt+T.
	terminalMode = context.globalState.get<boolean>(terminalModeKey, false);
	vscode.commands.executeCommand('setContext', 'devdesk.terminalMode', terminalMode);
	const modeItem = vscode.window.createStatusBarItem('devdesk.terminalMode', vscode.StatusBarAlignment.Right, 1000);
	modeItem.name = 'Ollys Desk: Terminals Only';
	modeItem.text = '$(terminal) Terminals only';
	modeItem.tooltip = 'Hide everything but terminals: one per repo or worktree you pick (Ctrl+Alt+T)';
	modeItem.command = 'devdesk.terminalMode.enter';
	modeItem.show();
	context.subscriptions.push(modeItem);
	register('devdesk.terminalMode.enter', () => enterTerminalMode(context));
	register('devdesk.terminalMode.exit', () => setTerminalMode(context, false));

	register('devdesk.terminals.focus', node => find(node)?.terminal.show());
	register('devdesk.terminals.focusIndex', index => ordered()[Number(index) - 1]?.terminal.show());
	register('devdesk.terminals.close', node => find(node)?.terminal.dispose());
	register('devdesk.terminals.moveToEditor', async node => {
		const entry = find(node);
		if (entry) {
			entry.terminal.show();
			await delay(150);
			await vscode.commands.executeCommand('workbench.action.terminal.moveToEditor');
			entry.location = 'editor';
			changed.fire();
		}
	});
	register('devdesk.terminals.moveToPanel', async node => {
		const entry = find(node);
		if (entry) {
			entry.terminal.show();
			await delay(150);
			await vscode.commands.executeCommand('workbench.action.terminal.moveToTerminalPanel');
			entry.location = 'panel';
			changed.fire();
		}
	});
	register('devdesk.terminals.splitRight', node => {
		// A new shell in the same folder, beside the terminal it was split from.
		const entry = find(node);
		const cwd = entry?.cwd || findRepoRoot();
		if (!cwd) {
			return;
		}
		if (entry && entry.location === 'panel') {
			const terminal = vscode.window.createTerminal({
				name: `pwsh · ${path.basename(cwd)}`, shellPath: shell(), shellArgs: ['-NoLogo'], cwd,
				iconPath: new vscode.ThemeIcon(roles.pwsh.icon), color: new vscode.ThemeColor(roles.pwsh.color),
				location: { parentTerminal: entry.terminal },
			});
			entries.push({ id: nextId++, terminal, role: 'pwsh', name: terminal.name, cwd, createdAt: Date.now(), status: '?', location: 'panel' });
			terminal.show();
			changed.fire();
		} else {
			entry?.terminal.show();
			createDeskTerminal({ role: 'pwsh', name: `pwsh · ${path.basename(cwd)}`, cwd, location: 'editor', viewColumn: vscode.ViewColumn.Beside });
		}
	});
	for (const name of Object.keys(layouts) as LayoutName[]) {
		register(`devdesk.terminals.layout.${name}`, () => applyLayout(name));
	}
	register('devdesk.terminals.layout.pick', async () => {
		const picked = await vscode.window.showQuickPick(
			(Object.keys(layouts) as LayoutName[]).map(name => ({ label: `$(${layouts[name].icon}) ${layouts[name].label}`, name })),
			{ placeHolder: vscode.l10n.t('Terminal layout') });
		if (picked) {
			await applyLayout(picked.name);
		}
	});
	register('devdesk.terminals.workspace.save', () => saveWorkspace(context));
	register('devdesk.terminals.workspace.restore', async node => {
		const name = (node as TreeNode | undefined)?.id ?? (await vscode.window.showQuickPick(savedWorkspaces(context).map(w => w.name), { placeHolder: vscode.l10n.t('Restore a saved workspace') }));
		if (name) {
			await restoreWorkspace(context, name);
		}
	});
	register('devdesk.terminals.workspace.delete', async node => {
		const name = (node as TreeNode | undefined)?.id;
		if (name) {
			await context.globalState.update(workspacesKey, savedWorkspaces(context).filter(w => w.name !== name));
			changed.fire();
		}
	});
	register('devdesk.terminals.claudeHere', async folder => {
		const cwd = await pickFolder(folder);
		if (cwd) {
			createDeskTerminal({ role: 'claude', name: `Claude · ${path.basename(cwd)}`, cwd, location: 'editor', command: 'claude' });
		}
	});
	register('devdesk.terminals.pwshHere', async folder => {
		const cwd = await pickFolder(folder);
		if (cwd) {
			createDeskTerminal({ role: 'pwsh', name: `pwsh · ${path.basename(cwd)}`, cwd, location: 'editor' });
		}
	});
}
