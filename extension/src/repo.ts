/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Ollys Desk contributors.
 *  Licensed under the MIT License. See LICENSE in the repository root.
 *--------------------------------------------------------------------------------------------*/

import * as fs from 'fs';
import * as path from 'path';
import * as vscode from 'vscode';

function isDeskRepo(dir: string): boolean {
	return fs.existsSync(path.join(dir, 'CLAUDE.md')) && fs.existsSync(path.join(dir, '.claude'));
}

/**
 * The desk repo is the first folder, walking up from each workspace folder, that
 * holds both `CLAUDE.md` and `.claude`. The `devdesk.repoRoot` setting wins when set.
 */
export function findRepoRoot(): string | undefined {
	const configured = vscode.workspace.getConfiguration('devdesk').get<string>('repoRoot', '').trim();
	if (configured && isDeskRepo(configured)) {
		return configured;
	}

	for (const folder of vscode.workspace.workspaceFolders ?? []) {
		if (folder.uri.scheme !== 'file') {
			continue;
		}
		let dir = folder.uri.fsPath;
		while (true) {
			if (isDeskRepo(dir)) {
				return dir;
			}
			const parent = path.dirname(dir);
			if (parent === dir) {
				break;
			}
			dir = parent;
		}
	}

	return undefined;
}

let deskFileCache: { file: string; mtimeMs: number; data: Record<string, unknown> } | undefined;

function readDeskFile(root: string): Record<string, unknown> {
	const file = path.join(root, '.devdesk.json');
	try {
		const mtimeMs = fs.statSync(file).mtimeMs;
		if (deskFileCache?.file !== file || deskFileCache.mtimeMs !== mtimeMs) {
			const data = JSON.parse(fs.readFileSync(file, 'utf8').replace(/^﻿/, '')) as Record<string, unknown>;
			deskFileCache = { file, mtimeMs, data: data && typeof data === 'object' ? data : {} };
		}
		return deskFileCache.data;
	} catch {
		return {}; // no desk file, or not readable
	}
}

/**
 * A `devdesk.*` setting, e.g. `deskSetting('reposRoot', '')`. A value in `<desk>/.devdesk.json` wins
 * over the user's settings, so a desk can carry its own repos folder, services, bookmarks and
 * transcripts folder (the demo desk does). Folders in that file may be relative to the desk.
 */
export function deskSetting<T>(key: string, fallback: T): T {
	const root = findRepoRoot();
	const data = root ? readDeskFile(root) : {};
	if (!root || !(key in data)) {
		return vscode.workspace.getConfiguration('devdesk').get<T>(key, fallback);
	}
	const abs = (value: unknown) => typeof value === 'string' && value ? path.resolve(root, value) : value;
	const value = data[key];
	switch (key) {
		case 'reposRoot':
		case 'agents.transcriptsFolder':
			return abs(value) as T;
		case 'git.extraRepos':
			return (Array.isArray(value) ? value.map(abs) : []) as T;
		case 'services':
			return (Array.isArray(value) ? value.map(s => s && typeof s === 'object' ? { ...s, cwd: abs((s as { cwd?: unknown }).cwd) } : s) : []) as T;
		default:
			return value as T;
	}
}

/** True when the desk's own file sets this key, so the user's settings are not used for it. */
export function deskOwns(key: string): boolean {
	const root = findRepoRoot();
	return !!root && key in readDeskFile(root);
}

/** Local date as `yyyy-MM-dd`. */
export function today(): string {
	const d = new Date();
	const pad = (n: number) => String(n).padStart(2, '0');
	return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}
