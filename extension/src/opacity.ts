/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Ollys Desk contributors.
 *  Licensed under the MIT License. See LICENSE in the repository root.
 *--------------------------------------------------------------------------------------------*/

import * as vscode from 'vscode';

export const minOpacity = 0.3;

function clamp(value: number): number {
	return Math.min(1, Math.max(minOpacity, value));
}

/** The window opacity setting. The workbench applies it to the window when it changes. */
export function getOpacity(): number {
	const value = vscode.workspace.getConfiguration('devdesk').get<number>('window.opacity', 0.9);
	return clamp(typeof value === 'number' && !Number.isNaN(value) ? value : 0.9);
}

export async function setOpacity(value: number): Promise<void> {
	const rounded = Math.round(clamp(value) * 100) / 100;
	await vscode.workspace.getConfiguration('devdesk').update('window.opacity', rounded, vscode.ConfigurationTarget.Global);
}
