/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Ollys Desk contributors.
 *  Licensed under the MIT License. See LICENSE in the repository root.
 *--------------------------------------------------------------------------------------------*/

import * as fs from 'fs';
import * as path from 'path';
import * as vscode from 'vscode';
import { findRepoRoot, today } from './repo';
import { claudeCommand, createDeskTerminal } from './terminals';

interface Skill {
	readonly command: string;
	readonly title: string;
	/** Prompt handed to `claude`. Empty starts a plain session. */
	readonly prompt: string;
}

export const skills: readonly Skill[] = [
	{ command: 'devdesk.skill.planDay', title: 'plan-day', prompt: '/plan-day' },
	{ command: 'devdesk.skill.wrapUp', title: 'wrap up', prompt: '/plan-day wrap up' },
	{ command: 'devdesk.skill.prQueue', title: 'pr-queue', prompt: '/pr-queue' },
	{ command: 'devdesk.skill.weekly', title: 'weekly-review', prompt: '/weekly-review' },
	{ command: 'devdesk.skill.project', title: 'next-project', prompt: '/next-project' },
	{ command: 'devdesk.skill.systems', title: 'systems-brief', prompt: '/systems-brief' },
	{ command: 'devdesk.claude', title: 'Claude', prompt: '' },
];

function requireRepoRoot(): string | undefined {
	const root = findRepoRoot();
	if (!root) {
		vscode.window.showWarningMessage(vscode.l10n.t('Ollys Desk could not find the desk repo. Open its folder or set "devdesk.repoRoot".'));
	}
	return root;
}

/** Opens a terminal in the desk repo that runs `claude` with the given prompt. */
export function launchClaude(title: string, prompt: string): void {
	const root = requireRepoRoot();
	if (!root) {
		return;
	}
	createDeskTerminal({
		role: prompt ? 'skill' : 'claude',
		name: prompt ? `skill · ${title}` : 'Claude · desk',
		cwd: root,
		command: claudeCommand(prompt),
	});
}

export function registerSkillCommands(context: vscode.ExtensionContext): void {
	for (const skill of skills) {
		context.subscriptions.push(vscode.commands.registerCommand(skill.command, () => launchClaude(skill.title, skill.prompt)));
	}

	context.subscriptions.push(
		vscode.commands.registerCommand('devdesk.terminal', () => {
			const root = requireRepoRoot();
			if (root) {
				createDeskTerminal({ role: 'pwsh', name: 'pwsh · desk', cwd: root });
			}
		}),
		vscode.commands.registerCommand('devdesk.connectM365', () => {
			const root = requireRepoRoot();
			if (root) {
				const script = path.join(root, 'scripts', 'Connect-M365.ps1');
				createDeskTerminal({ role: 'signin', name: 'Microsoft 365', cwd: root, command: `& '${script.replace(/'/g, `''`)}'` });
			}
		}),
		vscode.commands.registerCommand('devdesk.openToday', async () => {
			const root = requireRepoRoot();
			if (!root) {
				return;
			}
			const file = path.join(root, 'journal', 'daily', `${today()}.md`);
			if (!fs.existsSync(file)) {
				vscode.window.showInformationMessage(vscode.l10n.t('There is no plan for today yet. Run Plan Day to create it.'));
				return;
			}
			await vscode.window.showTextDocument(vscode.Uri.file(file));
		})
	);
}
