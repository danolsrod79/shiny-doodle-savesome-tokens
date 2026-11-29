/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Ollys Desk contributors.
 *  Licensed under the MIT License. See LICENSE in the repository root.
 *--------------------------------------------------------------------------------------------*/

import * as fs from 'fs';
import * as vscode from 'vscode';

// The default extensions that are not bundled into the app. They are installed from the
// configured gallery (Open VSX) only after the user says yes, one at a time, in manifest order
// so that dependencies are in place at their pinned version before the extension that needs them.

interface ManifestExtension {
	readonly id: string;
	readonly version: string;
}

interface Pack {
	readonly name: string;
	readonly note?: string;
	readonly extensions: readonly ManifestExtension[];
}

export interface RecommendedExtension {
	readonly id: string;
	readonly label: string;
	readonly note?: string;
}

interface Manifest {
	readonly packs: readonly Pack[];
	readonly recommended: readonly RecommendedExtension[];
}

const doneKey = 'devdesk.defaultExtensions.done';

export class DefaultExtensions {

	private readonly manifest: Manifest;
	private running = false;

	constructor(
		private readonly context: vscode.ExtensionContext,
		private readonly log: vscode.OutputChannel,
	) {
		const file = vscode.Uri.joinPath(context.extensionUri, 'media', 'default-extensions.json').fsPath;
		try {
			this.manifest = JSON.parse(fs.readFileSync(file, 'utf8')) as Manifest;
		} catch (error) {
			log.appendLine(`✗ default-extensions.json: ${error instanceof Error ? error.message : String(error)}`);
			this.manifest = { packs: [], recommended: [] };
		}
	}

	get recommended(): readonly RecommendedExtension[] {
		return this.manifest.recommended;
	}

	/** Asks once, on the first launch. Nothing is installed unless the user picks an install option. */
	async offerOnFirstLaunch(): Promise<void> {
		if (this.context.globalState.get<boolean>(doneKey)
			|| !vscode.workspace.getConfiguration('devdesk').get<boolean>('defaultExtensions.enabled', true)
			|| this.missing(this.manifest.packs).length === 0) {
			return;
		}
		const count = this.missing(this.manifest.packs).length;
		const installAll = vscode.l10n.t('Install All');
		const choose = vscode.l10n.t('Choose Packs');
		const skip = vscode.l10n.t('Skip');
		const answer = await vscode.window.showInformationMessage(
			vscode.l10n.t('Ollys Desk can install {0} default extensions from Open VSX (Python, Jupyter, Azure, data tools and more).', count),
			installAll, choose, skip);
		if (answer === undefined) {
			return; // dismissed: ask again next time
		}
		await this.context.globalState.update(doneKey, true);
		if (answer === installAll) {
			await this.install(this.manifest.packs);
		} else if (answer === choose) {
			await this.choosePacks();
		}
	}

	/** The command behind "Install Default Extensions...": always shows the pack picker. */
	async choosePacks(): Promise<void> {
		const items = this.manifest.packs.map(pack => {
			const missing = this.missing([pack]).length;
			return {
				label: pack.name,
				description: missing === 0 ? vscode.l10n.t('installed') : vscode.l10n.t('{0} to install', missing),
				detail: [pack.extensions.map(e => e.id).join(', '), pack.note].filter(Boolean).join(' · '),
				picked: missing > 0,
				pack,
			};
		});
		const picked = await vscode.window.showQuickPick(items, {
			canPickMany: true,
			title: vscode.l10n.t('Default Extensions'),
			placeHolder: vscode.l10n.t('Pick the packs to install from Open VSX'),
		});
		if (picked && picked.length > 0) {
			await this.context.globalState.update(doneKey, true);
			await this.install(picked.map(p => p.pack));
		}
	}

	private missing(packs: readonly Pack[]): ManifestExtension[] {
		return packs.flatMap(p => p.extensions).filter(e => !vscode.extensions.getExtension(e.id));
	}

	private async install(packs: readonly Pack[]): Promise<void> {
		if (this.running) {
			return;
		}
		this.running = true;
		try {
			let queue = this.missing(packs);
			while (queue.length > 0) {
				const failed = await this.installAll(queue);
				const installed = queue.length - failed.length;
				if (failed.length === 0) {
					vscode.window.showInformationMessage(vscode.l10n.t('Installed {0} default extensions.', installed));
					return;
				}
				const retry = vscode.l10n.t('Retry Failed');
				const showLog = vscode.l10n.t('Show Log');
				const answer = await vscode.window.showWarningMessage(
					vscode.l10n.t('Installed {0} extensions, {1} failed: {2}', installed, failed.length, failed.map(f => f.id).join(', ')),
					retry, showLog);
				if (answer === showLog) {
					this.log.show(true);
				}
				if (answer !== retry) {
					return;
				}
				queue = failed;
			}
		} finally {
			this.running = false;
		}
	}

	/** Installs one at a time and keeps going when one fails. Returns the ones that failed. */
	private async installAll(queue: readonly ManifestExtension[]): Promise<ManifestExtension[]> {
		const failed: ManifestExtension[] = [];
		await vscode.window.withProgress({ location: vscode.ProgressLocation.Notification, title: vscode.l10n.t('Ollys Desk extensions'), cancellable: true }, async (progress, token) => {
			for (const [index, extension] of queue.entries()) {
				if (token.isCancellationRequested) {
					this.log.appendLine(`- ${extension.id}: skipped (cancelled)`);
					continue;
				}
				progress.report({ message: `${index + 1}/${queue.length} ${extension.id}`, increment: 100 / queue.length });
				if (vscode.extensions.getExtension(extension.id)) {
					this.log.appendLine(`✓ ${extension.id}: already installed`);
					continue;
				}
				try {
					await vscode.commands.executeCommand('workbench.extensions.installExtension', `${extension.id}@${extension.version}`);
					this.log.appendLine(`✓ ${extension.id}@${extension.version}`);
				} catch (error) {
					failed.push(extension);
					this.log.appendLine(`✗ ${extension.id}@${extension.version}: ${error instanceof Error ? error.message : String(error)}`);
				}
			}
		});
		return failed;
	}
}
