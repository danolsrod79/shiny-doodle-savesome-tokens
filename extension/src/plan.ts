/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Ollys Desk contributors.
 *  Licensed under the MIT License. See LICENSE in the repository root.
 *--------------------------------------------------------------------------------------------*/

import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { today } from './repo';

// Plan board. Everything is derived from files:
//   Inbox    an entry in projects/_ideas.md (`- **name** (date): ...`) that has no folder yet
//   Shaping  projects/<slug>/ exists
//   Brief    projects/<slug>/brief.md exists
//   Backlog  the folder holds a file with "backlog" in its name
//   Active   brief.md has `status: active` in its front matter

export type PlanStage = 'inbox' | 'shaping' | 'brief' | 'backlog' | 'active';

export interface PlanCard {
	/** The folder name, or `inbox:<slug>` for an idea without a folder. */
	id: string;
	title: string;
	stage: PlanStage;
	detail: string;
}

export interface PlanDetail {
	id: string;
	title: string;
	stage: PlanStage;
	notes: string;
	/** Paths relative to the desk repo. */
	images: string[];
	hasDigest: boolean;
	digestFile: string;
}

const imageExtensions = new Set(['.png', '.jpg', '.jpeg', '.gif', '.webp']);

export function slugify(text: string): string {
	return text.toLowerCase().normalize('NFKD').replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 60);
}

function projectsDir(root: string): string {
	return path.join(root, 'projects');
}

/** The folder of a card. Refuses anything that is not a direct child of `projects/`. */
export function projectDir(root: string, id: string): string {
	if (!/^[a-z0-9][a-z0-9._-]*$/i.test(id)) {
		throw new Error('Not a project folder.');
	}
	return path.join(projectsDir(root), id);
}

function listImages(dir: string): string[] {
	const images = path.join(dir, 'images');
	if (!fs.existsSync(images)) {
		return [];
	}
	return fs.readdirSync(images).filter(name => imageExtensions.has(path.extname(name).toLowerCase())).sort();
}

function firstHeading(file: string): string | undefined {
	try {
		return /^# +(?<title>.+)$/m.exec(fs.readFileSync(file, 'utf8'))?.groups?.title.trim();
	} catch {
		return undefined;
	}
}

function briefIsActive(file: string): boolean {
	try {
		const frontMatter = /^---\r?\n(?<body>[\s\S]*?)\r?\n---/.exec(fs.readFileSync(file, 'utf8').replace(/^﻿/, ''))?.groups?.body ?? '';
		return /^status:\s*active\s*$/im.test(frontMatter);
	} catch {
		return false;
	}
}

function folderCard(dir: string, name: string): PlanCard {
	const files = fs.readdirSync(dir);
	const brief = path.join(dir, 'brief.md');
	const hasBrief = files.includes('brief.md');
	const backlog = files.find(f => /backlog/i.test(f));
	const images = listImages(dir).length;
	const stage: PlanStage = hasBrief && briefIsActive(brief) ? 'active' : backlog ? 'backlog' : hasBrief ? 'brief' : 'shaping';
	const detail = [
		stage === 'brief' || stage === 'active' ? 'brief.md ✔' : '',
		backlog ?? '',
		images ? `${images} image(s)` : '',
		files.includes('digest.md') ? 'digest ready' : '',
	].filter(Boolean).join(' · ');
	const title = (hasBrief ? firstHeading(brief) : undefined) ?? (files.includes('README.md') ? firstHeading(path.join(dir, 'README.md')) : undefined) ?? name;
	return { id: name, title, stage, detail };
}

/** Inbox entries of `projects/_ideas.md`: `- **name** (yyyy-mm-dd): rest`. Lines in another shape are shown with the whole line as the name. */
function inboxIdeas(root: string): { title: string; rest: string }[] {
	const file = path.join(projectsDir(root), '_ideas.md');
	if (!fs.existsSync(file)) {
		return [];
	}
	return fs.readFileSync(file, 'utf8').split(/\r?\n/)
		.filter(l => l.startsWith('- '))
		.map(l => {
			const match = /^- \*\*(?<title>.+?)\*\*(?<rest>.*)$/.exec(l)?.groups;
			return match ? { title: match.title.trim(), rest: match.rest.trim() } : { title: l.slice(2).trim(), rest: '' };
		})
		.filter(i => i.title);
}

export function loadPlan(root: string): PlanCard[] {
	const dir = projectsDir(root);
	if (!fs.existsSync(dir)) {
		return [];
	}
	const folders = fs.readdirSync(dir, { withFileTypes: true }).filter(e => e.isDirectory() && !e.name.startsWith('_') && !e.name.startsWith('.')).map(e => e.name);
	const cards = folders.sort((a, b) => a.localeCompare(b)).map(name => folderCard(path.join(dir, name), name));
	for (const idea of inboxIdeas(root)) {
		const slug = slugify(idea.title);
		// An idea that already points to a folder (`→ projects/<slug>/...`) is shown as that folder.
		const linked = /projects\/(?<slug>[a-z0-9._-]+)\//i.exec(idea.rest)?.groups?.slug;
		if (!slug || folders.includes(slug) || (linked && folders.includes(linked))) {
			continue;
		}
		cards.push({ id: `inbox:${slug}`, title: idea.title, stage: 'inbox', detail: idea.rest.replace(/^\(|^:\s*/, '').slice(0, 90) });
	}
	return cards;
}

export function loadPlanDetail(root: string, id: string): PlanDetail | undefined {
	const card = loadPlan(root).find(c => c.id === id);
	if (!card || card.stage === 'inbox') {
		return undefined;
	}
	const dir = projectDir(root, id);
	const notesFile = path.join(dir, 'notes.md');
	return {
		id,
		title: card.title,
		stage: card.stage,
		notes: fs.existsSync(notesFile) ? fs.readFileSync(notesFile, 'utf8') : '',
		images: listImages(dir).map(name => `projects/${id}/images/${name}`),
		hasDigest: fs.existsSync(path.join(dir, 'digest.md')),
		digestFile: path.join(dir, 'digest.md'),
	};
}

/** Inbox to Shaping: creates `projects/<slug>/README.md`. The line in `_ideas.md` stays as it is. Returns the folder name. */
export function startShaping(root: string, inboxId: string): string {
	const card = loadPlan(root).find(c => c.id === inboxId && c.stage === 'inbox');
	if (!card) {
		throw new Error('That idea is not in the inbox.');
	}
	const slug = inboxId.slice('inbox:'.length);
	const dir = projectDir(root, slug);
	fs.mkdirSync(dir, { recursive: true });
	fs.writeFileSync(path.join(dir, 'README.md'), `# ${card.title}\n\nStarted ${today()} from the idea inbox.\n\n${card.detail}\n`, { encoding: 'utf8', flag: 'wx' });
	return slug;
}

export function saveNotes(root: string, id: string, notes: string): void {
	const file = path.join(projectDir(root, id), 'notes.md');
	if (fs.existsSync(path.dirname(file)) && (fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : '') !== notes) {
		fs.writeFileSync(file, notes, 'utf8');
	}
}

/** Saves a dropped or pasted image as `projects/<slug>/images/<date>-<time>-<name>`. */
export function saveImage(root: string, id: string, name: string, base64: string): string {
	const extension = path.extname(name).toLowerCase();
	if (!imageExtensions.has(extension)) {
		throw new Error('Only png, jpg, gif and webp images can be added.');
	}
	const data = Buffer.from(base64, 'base64');
	if (data.length === 0 || data.length > 15 * 1024 * 1024) {
		throw new Error('The image is empty or larger than 15 MB.');
	}
	const dir = path.join(projectDir(root, id), 'images');
	if (!fs.existsSync(path.dirname(dir))) {
		throw new Error('The idea has no folder yet.');
	}
	fs.mkdirSync(dir, { recursive: true });
	const now = new Date();
	const pad = (n: number) => String(n).padStart(2, '0');
	const base = slugify(path.basename(name, extension)) || 'image';
	const file = path.join(dir, `${today()}-${pad(now.getHours())}${pad(now.getMinutes())}${pad(now.getSeconds())}-${base}${extension}`);
	fs.writeFileSync(file, data);
	return file;
}

/**
 * Writes the digest prompt (template, notes and image paths) to a temp file and returns the
 * PowerShell command that pipes it through `claude -p` into `projects/<slug>/digest.md`.
 */
export function digestCommand(root: string, detail: PlanDetail): string {
	const templateFile = path.join(projectsDir(root), 'devdesk-code-design', 'digest.prompt.md');
	if (!fs.existsSync(templateFile)) {
		throw new Error('projects/devdesk-code-design/digest.prompt.md was not found.');
	}
	const images = detail.images.length
		? `\n\nImages. Read each of these files with the Read tool before you answer:\n${detail.images.map(i => `- ${i}`).join('\n')}\n`
		: '\n\nThere are no images, only the notes.\n';
	const prompt = fs.readFileSync(templateFile, 'utf8')
		.replace(/\{\{title\}\}/g, () => detail.title)
		.replace(/\{\{notes\}\}/g, () => detail.notes.trim() || '(none)') + images
		+ '\nAnswer with the markdown only, starting at "## What I see".\n';
	const promptFile = path.join(os.tmpdir(), `devdesk-digest-${detail.id}.md`);
	fs.writeFileSync(promptFile, prompt, 'utf8');
	const q = (value: string) => `'${value.replace(/'/g, `''`)}'`;
	return `[Console]::OutputEncoding = [Text.Encoding]::UTF8; $OutputEncoding = [Text.Encoding]::UTF8; `
		+ `Get-Content -Raw -Encoding utf8 ${q(promptFile)} | claude -p --allowedTools Read | Set-Content -Encoding utf8 ${q(detail.digestFile)}; `
		+ `Remove-Item ${q(promptFile)}; Write-Host 'digest.md written'`;
}

/** The bullets under `## Ideas and tasks` in a digest. */
export function digestTasks(digestFile: string): string[] {
	if (!fs.existsSync(digestFile)) {
		return [];
	}
	const lines = fs.readFileSync(digestFile, 'utf8').split(/\r?\n/);
	const start = lines.findIndex(l => /^##\s+ideas and tasks/i.test(l));
	if (start < 0) {
		return [];
	}
	const tasks: string[] = [];
	for (const line of lines.slice(start + 1)) {
		if (line.startsWith('## ')) {
			break;
		}
		const task = /^\s*[-*]\s+(?:\[.\]\s*)?(?<task>.+)$/.exec(line)?.groups?.task.trim();
		if (task) {
			tasks.push(task);
		}
	}
	return tasks;
}
