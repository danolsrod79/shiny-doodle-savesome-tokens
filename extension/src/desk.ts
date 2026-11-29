/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Ollys Desk contributors.
 *  Licensed under the MIT License. See LICENSE in the repository root.
 *--------------------------------------------------------------------------------------------*/

import * as fs from 'fs';
import * as path from 'path';
import { today } from './repo';

/** A file or folder shown in a list. `path` is relative to the desk repo, with forward slashes. */
export interface DeskItem {
	readonly label: string;
	readonly path: string;
	readonly detail?: string;
}

export interface DocSection {
	readonly title: string;
	readonly items: DeskItem[];
}

function rel(root: string, file: string): string {
	return path.relative(root, file).replace(/\\/g, '/');
}

function listFiles(dir: string, extension: string): string[] {
	if (!fs.existsSync(dir)) {
		return [];
	}
	return fs.readdirSync(dir, { withFileTypes: true })
		.filter(e => e.isFile() && e.name.toLowerCase().endsWith(extension))
		.map(e => path.join(dir, e.name));
}

function listFilesRecursive(dir: string, extension: string): string[] {
	if (!fs.existsSync(dir)) {
		return [];
	}
	const result: string[] = [];
	for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
		const full = path.join(dir, entry.name);
		if (entry.isDirectory()) {
			result.push(...listFilesRecursive(full, extension));
		} else if (entry.name.toLowerCase().endsWith(extension)) {
			result.push(full);
		}
	}
	return result;
}

function newestFirst(files: string[]): string[] {
	return files
		.map(file => ({ file, time: fs.statSync(file).mtimeMs }))
		.sort((a, b) => b.time - a.time)
		.map(x => x.file);
}

function age(file: string): string {
	const minutes = Math.floor((Date.now() - fs.statSync(file).mtimeMs) / 60000);
	if (minutes < 1) {
		return 'now';
	}
	if (minutes < 60) {
		return `${minutes}m`;
	}
	if (minutes < 60 * 24) {
		return `${Math.floor(minutes / 60)}h`;
	}
	return `${Math.floor(minutes / (60 * 24))}d`;
}

// ---------- Journal ----------

export function dailyFile(root: string, date = today()): string {
	return path.join(root, 'journal', 'daily', `${date}.md`);
}

/** Content of a new day file: `# 2026-11-27 (Fri)` followed by the user's own `## Journal` section. */
function newDayFile(date: string): string {
	const parsed = /^\d{4}-\d{2}-\d{2}$/.test(date) ? new Date(`${date}T12:00:00`) : undefined;
	const label = parsed && !Number.isNaN(parsed.getTime())
		? `${date} (${['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'][parsed.getDay()]})`
		: date;
	return `# ${label}\n\n## Journal\n`;
}

/** Creates today's day file when it does not exist yet and returns its path. */
export function ensureDailyFile(root: string): string {
	const file = dailyFile(root);
	if (!fs.existsSync(file)) {
		fs.mkdirSync(path.dirname(file), { recursive: true });
		fs.writeFileSync(file, newDayFile(today()), 'utf8');
	}
	return file;
}

/**
 * Adds `- HH:mm text` at the end of the `## Journal` section of today's file.
 * Same rules as the WPF app: the section is created when missing, trailing blank lines are
 * skipped, and a blank line is kept before the next `## ` section.
 */
export function appendJournalEntry(root: string, text: string): void {
	const now = new Date();
	const pad = (n: number) => String(n).padStart(2, '0');
	appendSectionLine(root, 'Journal', `- ${pad(now.getHours())}:${pad(now.getMinutes())} ${text}`);
}

/** Adds one line at the end of the `## <heading>` section of today's file. Other sections are left as they are. */
export function appendSectionLine(root: string, heading: string, line: string): void {
	const file = dailyFile(root);
	fs.mkdirSync(path.dirname(file), { recursive: true });
	const content = fs.existsSync(file) ? fs.readFileSync(file, 'utf8').replace(/^﻿/, '') : newDayFile(today());
	const lines = content.replace(/\r\n/g, '\n').replace(/\n+$/, '').split('\n');

	let start = lines.findIndex(l => l.trim().toLowerCase() === `## ${heading.toLowerCase()}`);
	if (start < 0) {
		lines.push('', `## ${heading}`);
		start = lines.length - 1;
	}
	let end = lines.findIndex((l, i) => i > start && l.startsWith('## '));
	if (end < 0) {
		end = lines.length;
	}
	let insertAt = end;
	while (insertAt - 1 > start && lines[insertAt - 1].trim().length === 0) {
		insertAt--;
	}
	lines.splice(insertAt, 0, line);
	if (insertAt + 1 < lines.length && lines[insertAt + 1].startsWith('## ')) {
		lines.splice(insertAt + 1, 0, '');
	}

	fs.writeFileSync(file, lines.join('\n') + '\n', 'utf8');
}

export interface JournalLists {
	readonly days: DeskItem[];
	readonly weeks: DeskItem[];
	readonly summaries: DeskItem[];
}

export function loadJournal(root: string): JournalLists {
	const byNameDesc = (dir: string) => listFiles(path.join(root, 'journal', dir), '.md')
		.sort((a, b) => path.basename(b).localeCompare(path.basename(a)));
	const item = (file: string): DeskItem => ({ label: path.basename(file, '.md'), path: rel(root, file) });

	const todayName = today();
	const days = byNameDesc('daily').slice(0, 90).map(item).filter(d => d.label !== todayName);
	const todayPath = rel(root, dailyFile(root));
	days.unshift({ label: todayName, path: todayPath, detail: fs.existsSync(dailyFile(root)) ? 'today' : 'today · not created yet' });

	return {
		days,
		weeks: byNameDesc('weekly').map(item),
		summaries: newestFirst(listFiles(path.join(root, 'journal', 'summaries'), '.md')).map(item),
	};
}

// ---------- Notes ----------

export function loadNotes(root: string): DeskItem[] {
	return newestFirst(listFiles(path.join(root, 'notes'), '.md'))
		.map(file => ({ label: path.basename(file, '.md'), path: rel(root, file), detail: age(file) }));
}

/** Creates `notes/<name>.md` starting with `# name` and returns its path. An existing note is returned as is. */
export function createNote(root: string, name: string): string {
	const safe = name.replace(/[<>:"/\\|?*\u0000-\u001f]/g, ' ').replace(/\s+/g, ' ').trim().replace(/\.md$/i, '');
	if (!safe) {
		throw new Error('The note needs a name.');
	}
	const file = path.join(root, 'notes', `${safe}.md`);
	if (!fs.existsSync(file)) {
		fs.mkdirSync(path.dirname(file), { recursive: true });
		fs.writeFileSync(file, `# ${safe}\n\n`, 'utf8');
	}
	return file;
}

// ---------- Ideas ----------

function ideasFile(root: string): string {
	return path.join(root, 'projects', '_ideas.md');
}

/** The `- ` lines of `projects/_ideas.md`, newest (last in the file) first, with `**` removed. */
export function loadIdeas(root: string): string[] {
	const file = ideasFile(root);
	if (!fs.existsSync(file)) {
		return [];
	}
	return fs.readFileSync(file, 'utf8').split(/\r?\n/)
		.filter(l => l.startsWith('- '))
		.map(l => l.slice(2).replace(/\*\*/g, '').trim())
		.filter(l => l.length > 0)
		.reverse();
}

export function addIdea(root: string, text: string, size: string): void {
	const file = ideasFile(root);
	fs.mkdirSync(path.dirname(file), { recursive: true });
	let content = fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : '# Idea inbox\n\n';
	if (!content.endsWith('\n')) {
		content += '\n';
	}
	const clean = text.replace(/\s+/g, ' ').trim();
	fs.writeFileSync(file, `${content}- **${clean}** (${today()}) · size ${size}\n`, 'utf8');
}

// ---------- Docs ----------

export function loadDocs(root: string): DocSection[] {
	const fileItem = (file: string): DeskItem => ({ label: path.basename(file), path: rel(root, file) });

	const context: DeskItem[] = [];
	if (fs.existsSync(path.join(root, 'CLAUDE.md'))) {
		context.push({ label: 'CLAUDE.md', path: 'CLAUDE.md' });
	}
	context.push(...listFiles(path.join(root, 'context'), '.md').sort().map(fileItem));

	const projects: DeskItem[] = [];
	const projectsDir = path.join(root, 'projects');
	if (fs.existsSync(projectsDir)) {
		for (const entry of fs.readdirSync(projectsDir, { withFileTypes: true }).filter(e => e.isDirectory()).sort((a, b) => a.name.localeCompare(b.name))) {
			const dir = path.join(projectsDir, entry.name);
			const start = ['brief.md', 'README.md'].map(n => path.join(dir, n)).find(f => fs.existsSync(f));
			projects.push({ label: entry.name, path: rel(root, start ?? dir), detail: start ? path.basename(start) : 'folder' });
		}
		if (fs.existsSync(ideasFile(root))) {
			projects.push({ label: 'Idea inbox', path: rel(root, ideasFile(root)) });
		}
	}

	return [
		{ title: 'Context', items: context },
		{ title: 'System PDFs', items: listFiles(path.join(root, 'input'), '.pdf').sort().map(fileItem) },
		{ title: 'Projects', items: projects },
		{ title: 'Journal', items: newestFirst(listFilesRecursive(path.join(root, 'journal'), '.md')).slice(0, 10).map(f => ({ label: rel(root, f).replace(/^journal\//, ''), path: rel(root, f) })) },
		{ title: 'Reviews', items: newestFirst(listFiles(path.join(root, 'reviews'), '.md')).slice(0, 10).map(fileItem) },
	];
}

// ---------- Morning scan fallback ----------

export interface MorningEvent {
	start?: string;
	end?: string;
	subject?: string;
	location?: string;
	allDay?: boolean;
}

/** The calendar events from today's morning scan, when there is one. Values may be misread. */
export function loadMorningEvents(root: string): MorningEvent[] | undefined {
	const file = path.join(root, 'data', 'morning', `${today()}.json`);
	if (!fs.existsSync(file)) {
		return undefined;
	}
	try {
		const scan = JSON.parse(fs.readFileSync(file, 'utf8').replace(/^﻿/, '')) as { calendar?: { events?: MorningEvent[] } };
		return Array.isArray(scan.calendar?.events) ? scan.calendar.events : [];
	} catch {
		return undefined;
	}
}
