/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Ollys Desk contributors.
 *  Licensed under the MIT License. See LICENSE in the repository root.
 *--------------------------------------------------------------------------------------------*/

import * as vscode from 'vscode';
import { DefaultExtensions } from './defaultExtensions';
import { DeskPanel, DeskTab } from './deskPanel';
import { GitDocumentProvider, gitScheme } from './git';
import { getOpacity, setOpacity } from './opacity';
import { findRepoRoot } from './repo';
import { registerSkillCommands } from './skills';
import { registerTerminals } from './terminals';
import { registerViews } from './views';

const tabCommands: readonly [string, DeskTab][] = [
	['devdesk.showStartPage', 'start'],
	['devdesk.tab.overview', 'overview'],
	['devdesk.tab.today', 'today'],
	['devdesk.tab.list', 'list'],
	['devdesk.tab.work', 'work'],
	['devdesk.tab.gitOverview', 'gitOverview'],
	['devdesk.tab.remote', 'remote'],
	['devdesk.tab.git', 'git'],
	['devdesk.tab.web', 'web'],
	['devdesk.tab.agents', 'agents'],
	['devdesk.tab.journal', 'journal'],
	['devdesk.tab.notes', 'notes'],
	['devdesk.tab.board', 'board'],
	['devdesk.tab.ideas', 'ideas'],
	['devdesk.tab.docs', 'docs'],
	['devdesk.tab.focus', 'focus'],
	['devdesk.tab.services', 'services'],
	['devdesk.tab.standup', 'standup'],
];

// Claude Code's own extension puts its chat in the secondary (right) side bar. Ollys Desk opens it
// there at launch when the extension is installed, and offers to install it once when it is not.
const claudeExtensionId = 'anthropic.claude-code';
const claudeOfferedKey = 'devdesk.claudeSideBar.offered';

/** Waits until the extension host knows the extension, for at most `timeoutMs`. */
function extensionAvailable(id: string, timeoutMs: number): Promise<boolean> {
	if (vscode.extensions.getExtension(id)) {
		return Promise.resolve(true);
	}
	return new Promise(resolve => {
		const finish = (found: boolean) => {
			clearTimeout(timer);
			listener.dispose();
			resolve(found);
		};
		const listener = vscode.extensions.onDidChange(() => {
			if (vscode.extensions.getExtension(id)) {
				finish(true);
			}
		});
		const timer = setTimeout(() => finish(!!vscode.extensions.getExtension(id)), timeoutMs);
	});
}

/**
 * Shows Claude Code in the right side bar. `ask` = offer to install the extension when it is missing.
 * `keepFocus` = give the focus back to the editor area afterwards (used at launch).
 */
async function showClaudeSideBar(log: vscode.OutputChannel, ask: boolean, keepFocus: boolean): Promise<void> {
	if (!vscode.extensions.getExtension(claudeExtensionId)) {
		if (!ask) {
			return;
		}
		const install = vscode.l10n.t('Install');
		const picked = await vscode.window.showInformationMessage(
			vscode.l10n.t('Claude Code is not installed. Install the Claude Code extension to have Claude in the right side bar? It comes from the extension gallery, and Anthropic\'s terms apply.'),
			install);
		if (picked !== install) {
			return;
		}
		try {
			log.appendLine(`▶ install extension ${claudeExtensionId}`);
			await vscode.commands.executeCommand('workbench.extensions.installExtension', claudeExtensionId);
		} catch (error) {
			log.appendLine(`✗ install ${claudeExtensionId}: ${error instanceof Error ? error.message : String(error)}`);
			vscode.window.showWarningMessage(vscode.l10n.t('Claude Code could not be installed. Look for "Claude Code" in the Extensions view.'));
			return;
		}
		if (!await extensionAvailable(claudeExtensionId, 60_000)) {
			vscode.window.showInformationMessage(vscode.l10n.t('Claude Code is installed. Reload the window to show it in the right side bar.'));
			return;
		}
	}
	try {
		await vscode.commands.executeCommand('claude-vscode.sidebar.open');
	} catch {
		try {
			await vscode.commands.executeCommand('claudeVSCodeSidebarSecondary.focus');
		} catch (error) {
			log.appendLine(`✗ Claude Code side bar: ${error instanceof Error ? error.message : String(error)}`);
			return;
		}
	}
	if (keepFocus) {
		await vscode.commands.executeCommand('workbench.action.focusActiveEditorGroup');
	}
}

export function activate(context: vscode.ExtensionContext): void {
	const log = vscode.window.createOutputChannel('Ollys Desk');
	context.subscriptions.push(log);

	// Terminals first: skills and the desk pages create their terminals through the factory.
	registerTerminals(context, log);

	const defaultExtensions = new DefaultExtensions(context, log);
	const desk = new DeskPanel(context, log, defaultExtensions.recommended);
	context.subscriptions.push(desk);
	context.subscriptions.push(vscode.commands.registerCommand('devdesk.installDefaultExtensions', () => defaultExtensions.choosePacks()));

	for (const [command, tab] of tabCommands) {
		context.subscriptions.push(vscode.commands.registerCommand(command, () => desk.show(tab)));
	}

	context.subscriptions.push(
		vscode.commands.registerCommand('devdesk.showLog', () => log.show(true)),
		vscode.commands.registerCommand('devdesk.setOpacity', async () => {
			const current = Math.round(getOpacity() * 100);
			const items = [100, 95, 90, 85, 80, 70, 60, 50, 40, 30].map(percent => ({
				label: `${percent}%`,
				description: percent === current ? vscode.l10n.t('current') : undefined,
				percent,
			}));
			const picked = await vscode.window.showQuickPick(items, { placeHolder: vscode.l10n.t('Window opacity') });
			if (picked) {
				await setOpacity(picked.percent / 100);
			}
		}),
		// The single Ollys Desk tab of earlier builds is gone; a restored one is closed.
		vscode.window.registerWebviewPanelSerializer(DeskPanel.legacyViewType, {
			deserializeWebviewPanel: async panel => panel.dispose()
		}),
		...DeskPanel.areas.map(area => vscode.window.registerWebviewPanelSerializer(DeskPanel.viewType(area), {
			deserializeWebviewPanel: async panel => desk.restore(area, panel)
		})),
	);

	registerSkillCommands(context);
	registerViews(context, desk);
	context.subscriptions.push(vscode.workspace.registerTextDocumentContentProvider(gitScheme, new GitDocumentProvider()));

	const root = findRepoRoot();
	log.appendLine(root ? `Desk repo: ${root}` : 'Desk repo not found. Open the desk folder or set devdesk.repoRoot.');

	if (vscode.workspace.getConfiguration('devdesk').get<boolean>('showStartPage', true)) {
		desk.show('overview');
	}

	defaultExtensions.offerOnFirstLaunch();

	context.subscriptions.push(vscode.commands.registerCommand('devdesk.claudeSideBar', () => showClaudeSideBar(log, true, false)));
	if (vscode.workspace.getConfiguration('devdesk').get<boolean>('claude.sideBarAtLaunch', true)) {
		// After the start page, so the right side bar opens next to it. The install offer is made once per profile.
		const offer = !context.globalState.get<boolean>(claudeOfferedKey);
		setTimeout(() => {
			if (offer && !vscode.extensions.getExtension(claudeExtensionId)) {
				context.globalState.update(claudeOfferedKey, true);
			}
			showClaudeSideBar(log, offer, true);
		}, 2500);
	}
}

export function deactivate(): void { }
