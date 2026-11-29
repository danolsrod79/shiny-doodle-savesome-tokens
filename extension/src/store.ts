/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Ollys Desk contributors.
 *  Licensed under the MIT License. See LICENSE in the repository root.
 *--------------------------------------------------------------------------------------------*/

import * as crypto from 'crypto';
import * as fs from 'fs';
import * as path from 'path';

/** One entry of `tasks` in `data/memory.json`. The schema is shared with the WPF app. */
export interface DeskTask {
	id: string;
	title: string;
	today: boolean;
	important: boolean;
	done: boolean;
	created: string;
	doneAt: string | null;
	todoId: string | null;
	todoListId: string | null;
	source: string | null;
}

/** `data/memory.json`. Fields this app does not use are kept as they are. */
export interface Memory {
	version: number;
	updated: string;
	notes: string;
	tasks: DeskTask[];
	[key: string]: unknown;
}

/** Local time with offset, e.g. `2026-11-27T14:10:00+01:00`. */
export function localIso(date = new Date()): string {
	const pad = (n: number) => String(Math.abs(n)).padStart(2, '0');
	const offset = -date.getTimezoneOffset();
	return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}`
		+ `${offset >= 0 ? '+' : '-'}${pad(Math.trunc(offset / 60))}:${pad(offset % 60)}`;
}

export function newTask(title: string, today: boolean, important: boolean, source: string | null = null): DeskTask {
	return {
		id: crypto.randomBytes(4).toString('hex'),
		title,
		today,
		important,
		done: false,
		created: localIso(),
		doneAt: null,
		todoId: null,
		todoListId: null,
		source,
	};
}

export class MemoryStore {

	constructor(private readonly root: string) { }

	private get file(): string {
		return path.join(this.root, 'data', 'memory.json');
	}

	/** Reads the file fresh every time: the WPF app and Claude may also write it. */
	read(): Memory {
		let parsed: Partial<Memory> = {};
		if (fs.existsSync(this.file)) {
			// A file that does not parse throws: better to show the error than to overwrite the user's list.
			parsed = JSON.parse(fs.readFileSync(this.file, 'utf8').replace(/^﻿/, '')) as Partial<Memory>;
		}
		return {
			...parsed,
			version: typeof parsed.version === 'number' ? parsed.version : 1,
			updated: typeof parsed.updated === 'string' ? parsed.updated : localIso(),
			notes: typeof parsed.notes === 'string' ? parsed.notes : '',
			tasks: Array.isArray(parsed.tasks) ? parsed.tasks : [],
		};
	}

	/** Applies a change and writes the whole file at once (temp file, then rename). */
	mutate(change: (memory: Memory) => void): Memory {
		const memory = this.read();
		change(memory);
		memory.updated = localIso();
		fs.mkdirSync(path.dirname(this.file), { recursive: true });
		const temp = `${this.file}.tmp`;
		fs.writeFileSync(temp, JSON.stringify(memory, undefined, 2) + '\n', 'utf8');
		fs.renameSync(temp, this.file);
		return memory;
	}
}
