/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Ollys Desk contributors.
 *  Licensed under the MIT License. See LICENSE in the repository root.
 *--------------------------------------------------------------------------------------------*/

import * as fs from 'fs';
import * as vscode from 'vscode';
import { appendSectionLine, dailyFile } from './desk';

// Focus timer. A finished session becomes one line under `## Log` in today's day file:
//   - 09:10–09:52 focus · my-api · export model · 42m
// The `## Journal` section is never touched. Totals are read back from those lines.

const stateKey = 'devdesk.focus';
const logLine = /^- \d{2}:\d{2}–\d{2}:\d{2} focus · (?<project>.+?) · (?<task>.*) · (?<minutes>\d+)m$/;

interface FocusSession {
	project: string;
	task: string;
	/** When the session was started. */
	startedAt: number;
	/** When the running stretch began; undefined while paused. */
	resumedAt?: number;
	/** Time counted before the running stretch. */
	elapsedMs: number;
}

export interface FocusState {
	running: boolean;
	paused: boolean;
	project: string;
	task: string;
	/** Milliseconds counted up to `asOf`. */
	elapsedMs: number;
	asOf: number;
	/** Minutes logged today per project, from `## Log`. */
	totals: { project: string; minutes: number }[];
}

function clock(time: number): string {
	const d = new Date(time);
	const pad = (n: number) => String(n).padStart(2, '0');
	return `${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

/** No separators or line breaks inside a logged field. */
function clean(text: string): string {
	return text.replace(/[\r\n·]+/g, ' ').replace(/\s+/g, ' ').trim();
}

export class FocusTimer {

	constructor(private readonly context: vscode.ExtensionContext) { }

	private get session(): FocusSession | undefined {
		return this.context.globalState.get<FocusSession>(stateKey);
	}

	private elapsed(session: FocusSession): number {
		return session.elapsedMs + (session.resumedAt ? Date.now() - session.resumedAt : 0);
	}

	state(root: string | undefined): FocusState {
		const session = this.session;
		return {
			running: !!session,
			paused: !!session && !session.resumedAt,
			project: session?.project ?? '',
			task: session?.task ?? '',
			elapsedMs: session ? this.elapsed(session) : 0,
			asOf: Date.now(),
			totals: root ? this.totals(root) : [],
		};
	}

	/** Text for the status bar, e.g. `24:13 my-api`. Empty when no session is open. */
	label(): string {
		const session = this.session;
		if (!session) {
			return '';
		}
		const seconds = Math.floor(this.elapsed(session) / 1000);
		const pad = (n: number) => String(n).padStart(2, '0');
		return `${pad(Math.floor(seconds / 60))}:${pad(seconds % 60)} ${session.project}${session.resumedAt ? '' : ' (paused)'}`;
	}

	async start(project: string, task: string): Promise<void> {
		const now = Date.now();
		await this.context.globalState.update(stateKey, { project: clean(project) || 'General', task: clean(task), startedAt: now, resumedAt: now, elapsedMs: 0 });
	}

	async togglePause(): Promise<void> {
		const session = this.session;
		if (session) {
			await this.context.globalState.update(stateKey, session.resumedAt
				? { ...session, elapsedMs: this.elapsed(session), resumedAt: undefined }
				: { ...session, resumedAt: Date.now() });
		}
	}

	/** Ends the session and writes it to `## Log`. Returns the logged line, or undefined when there was nothing to log. */
	async stopAndLog(root: string): Promise<string | undefined> {
		const session = this.session;
		if (!session) {
			return undefined;
		}
		await this.context.globalState.update(stateKey, undefined);
		const minutes = Math.round(this.elapsed(session) / 60000);
		if (minutes < 1) {
			return undefined;
		}
		const line = `- ${clock(session.startedAt)}–${clock(Date.now())} focus · ${session.project} · ${session.task} · ${minutes}m`;
		appendSectionLine(root, 'Log', line);
		return line;
	}

	private totals(root: string): { project: string; minutes: number }[] {
		const file = dailyFile(root);
		if (!fs.existsSync(file)) {
			return [];
		}
		const sums = new Map<string, number>();
		for (const line of fs.readFileSync(file, 'utf8').split(/\r?\n/)) {
			const match = logLine.exec(line.trim())?.groups;
			if (match) {
				sums.set(match.project, (sums.get(match.project) ?? 0) + Number(match.minutes));
			}
		}
		return [...sums].map(([project, minutes]) => ({ project, minutes })).sort((a, b) => b.minutes - a.minutes);
	}
}
