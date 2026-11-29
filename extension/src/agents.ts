/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Ollys Desk contributors.
 *  Licensed under the MIT License. See LICENSE in the repository root.
 *--------------------------------------------------------------------------------------------*/

import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import * as readline from 'readline';
import { deskSetting } from './repo';

// Agents tab: how Claude Code sessions and subagents are used, with token counts.
// Read-only over ~/.claude/projects/<project>/<session>.jsonl and <session>/subagents/agent-*.jsonl (+ .meta.json).
// Assistant lines repeat once per content block with the same message id, so usage is counted once per message id.

const mainAgent = 'main session';

interface UsageRow {
	time: number;
	project: string;
	agent: string;
	model: string;
	input: number;
	cacheWrite: number;
	cacheRead: number;
	output: number;
}

interface AgentRun {
	time: number;
	project: string;
	agent: string;
	description: string;
	model: string;
	tokens: number;
	output: number;
	finished: boolean;
}

interface SkillCall {
	time: number;
	skill: string;
}

interface Transcript {
	mtimeMs: number;
	size: number;
	isSubagent: boolean;
	session: string;
	usage: UsageRow[];
	skills: SkillCall[];
	run?: AgentRun;
}

export interface Breakdown {
	input: number;
	cacheWrite: number;
	cacheRead: number;
	output: number;
	total: number;
}

export interface BarRow {
	label: string;
	sub: string;
	main: number;
	subagent: number;
	breakdown: Breakdown;
}

export interface AgentsReport {
	days: number;
	transcripts: number;
	updated: string;
	empty: boolean;
	total?: Breakdown;
	runCount?: number;
	sessions?: number;
	skillCalls?: number;
	subagentTotal?: number;
	byAgent?: BarRow[];
	perDay?: BarRow[];
	byProject?: BarRow[];
	byModel?: BarRow[];
	skills?: { name: string; count: number; last: number }[];
	runs?: AgentRun[];
}

const total = (r: UsageRow) => r.input + r.cacheWrite + r.cacheRead + r.output;

/** "c--Repos-Team-My-Api" -> "Team-My-Api" */
function projectName(folder: string): string {
	const i = folder.toLowerCase().indexOf('--repos-');
	return i >= 0 ? folder.slice(i + 8) : folder;
}

function num(o: Record<string, unknown>, name: string): number {
	const v = o[name];
	return typeof v === 'number' && Number.isFinite(v) ? v : 0;
}

async function parseTranscript(file: string, stat: fs.Stats, project: string): Promise<Transcript> {
	const dir = path.dirname(file);
	const isSubagent = path.basename(dir).toLowerCase() === 'subagents';
	const transcript: Transcript = {
		mtimeMs: stat.mtimeMs,
		size: stat.size,
		isSubagent,
		session: isSubagent ? path.basename(path.dirname(dir)) : path.basename(file, '.jsonl'),
		usage: [],
		skills: [],
	};

	let agent = mainAgent;
	let description = '';
	let finished = true;
	if (isSubagent) {
		agent = 'subagent (unknown)';
		try {
			const meta = JSON.parse(await fs.promises.readFile(path.join(dir, `${path.basename(file, '.jsonl')}.meta.json`), 'utf8')) as Record<string, unknown>;
			if (typeof meta.agentType === 'string' && meta.agentType) {
				agent = meta.agentType;
			}
			if (typeof meta.description === 'string') {
				description = meta.description;
			}
			if (typeof meta.finished === 'boolean') {
				finished = meta.finished;
			}
		} catch {
			// no meta file, or not readable: keep the defaults
		}
	}

	const messageIds = new Set<string>();
	const toolIds = new Set<string>();
	let first: number | undefined;
	let runModel: string | undefined;

	const lines = readline.createInterface({ input: fs.createReadStream(file, { encoding: 'utf8' }), crlfDelay: Infinity });
	for await (const line of lines) {
		if (!line.includes('"type":"assistant"')) {
			continue;
		}
		let root: Record<string, unknown>;
		try {
			root = JSON.parse(line) as Record<string, unknown>;
		} catch {
			continue; // the last line may be half-written
		}
		const message = root.message as Record<string, unknown> | undefined;
		if (root.type !== 'assistant' || !message || typeof message !== 'object') {
			continue;
		}
		const parsed = typeof root.timestamp === 'string' ? Date.parse(root.timestamp) : NaN;
		const time = Number.isNaN(parsed) ? stat.mtimeMs : parsed;
		const lineAgent = !isSubagent && root.isSidechain === true ? 'subagent (unknown)' : agent;

		// Skill calls
		if (Array.isArray(message.content)) {
			for (const block of message.content as Record<string, unknown>[]) {
				if (!block || block.type !== 'tool_use' || block.name !== 'Skill') {
					continue;
				}
				if (typeof block.id === 'string') {
					if (toolIds.has(block.id)) {
						continue;
					}
					toolIds.add(block.id);
				}
				const skill = (block.input as Record<string, unknown> | undefined)?.skill;
				if (typeof skill === 'string' && skill) {
					transcript.skills.push({ time, skill });
				}
			}
		}

		// Usage, once per message id
		const usage = message.usage as Record<string, unknown> | undefined;
		if (!usage || typeof usage !== 'object') {
			continue;
		}
		if (typeof message.id === 'string') {
			if (messageIds.has(message.id)) {
				continue;
			}
			messageIds.add(message.id);
		}
		const model = typeof message.model === 'string' ? message.model : '?';
		if (model.startsWith('<')) {
			continue; // <synthetic>
		}
		const row: UsageRow = {
			time, project, agent: lineAgent, model,
			input: num(usage, 'input_tokens'),
			cacheWrite: num(usage, 'cache_creation_input_tokens'),
			cacheRead: num(usage, 'cache_read_input_tokens'),
			output: num(usage, 'output_tokens'),
		};
		if (total(row) === 0) {
			continue;
		}
		transcript.usage.push(row);
		first ??= time;
		runModel ??= model;
	}

	if (isSubagent && first !== undefined) {
		transcript.run = {
			time: first, project, agent, description, model: runModel ?? '?',
			tokens: transcript.usage.reduce((sum, r) => sum + total(r), 0),
			output: transcript.usage.reduce((sum, r) => sum + r.output, 0),
			finished,
		};
	}
	return transcript;
}

function breakdown(rows: UsageRow[]): Breakdown {
	const b: Breakdown = { input: 0, cacheWrite: 0, cacheRead: 0, output: 0, total: 0 };
	for (const r of rows) {
		b.input += r.input;
		b.cacheWrite += r.cacheWrite;
		b.cacheRead += r.cacheRead;
		b.output += r.output;
	}
	b.total = b.input + b.cacheWrite + b.cacheRead + b.output;
	return b;
}

function groupBy<T>(items: T[], key: (item: T) => string): Map<string, T[]> {
	const groups = new Map<string, T[]>();
	for (const item of items) {
		const k = key(item);
		const group = groups.get(k);
		if (group) {
			group.push(item);
		} else {
			groups.set(k, [item]);
		}
	}
	return groups;
}

function split(rows: UsageRow[]): { main: number; subagent: number } {
	let main = 0;
	let subagent = 0;
	for (const r of rows) {
		if (r.agent === mainAgent) {
			main += total(r);
		} else {
			subagent += total(r);
		}
	}
	return { main, subagent };
}

function dayKey(time: number): string {
	const d = new Date(time);
	const pad = (n: number) => String(n).padStart(2, '0');
	return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

const tok = (n: number) => n >= 1e9 ? `${+(n / 1e9).toFixed(2)}B` : n >= 1e6 ? `${+(n / 1e6).toFixed(1)}M` : n >= 1e3 ? `${+(n / 1e3).toFixed(1)}k` : String(n);

export class AgentsUsage {

	/** Parsed transcripts, reused while a file's size and modification time are unchanged. */
	private readonly cache = new Map<string, Transcript>();
	private scanning: Promise<void> | undefined;

	private async scan(): Promise<void> {
		// `devdesk.agents.transcriptsFolder` points the page at another folder, for example demo data.
		const configured = String(deskSetting<string>('agents.transcriptsFolder', '') ?? '').trim();
		const root = configured || path.join(os.homedir(), '.claude', 'projects');
		const seen = new Set<string>();
		let projects: fs.Dirent[] = [];
		try {
			projects = (await fs.promises.readdir(root, { withFileTypes: true })).filter(e => e.isDirectory());
		} catch {
			// no Claude Code data on this machine
		}

		for (const projectDir of projects) {
			const dir = path.join(root, projectDir.name);
			const project = projectName(projectDir.name);
			const files: string[] = [];
			for (const entry of await fs.promises.readdir(dir, { withFileTypes: true })) {
				if (entry.isFile() && entry.name.endsWith('.jsonl')) {
					files.push(path.join(dir, entry.name));
				} else if (entry.isDirectory()) {
					const subagents = path.join(dir, entry.name, 'subagents');
					try {
						for (const name of await fs.promises.readdir(subagents)) {
							if (name.startsWith('agent-') && name.endsWith('.jsonl')) {
								files.push(path.join(subagents, name));
							}
						}
					} catch {
						// this session has no subagents
					}
				}
			}

			for (const file of files) {
				seen.add(file);
				try {
					const stat = await fs.promises.stat(file);
					const cached = this.cache.get(file);
					if (cached && cached.mtimeMs === stat.mtimeMs && cached.size === stat.size) {
						continue;
					}
					this.cache.set(file, await parseTranscript(file, stat, project));
				} catch {
					// locked or half-written: try again on the next refresh
				}
			}
		}

		for (const file of [...this.cache.keys()]) {
			if (!seen.has(file)) {
				this.cache.delete(file);
			}
		}
	}

	/** `days` 1, 7 or 30 counts back from today; 0 means everything. */
	async report(days: number): Promise<AgentsReport> {
		this.scanning ??= this.scan().finally(() => this.scanning = undefined);
		await this.scanning;

		const files = [...this.cache.values()];
		const startOfToday = new Date();
		startOfToday.setHours(0, 0, 0, 0);
		const from = days <= 0 ? 0 : startOfToday.getTime() - (days - 1) * 24 * 60 * 60 * 1000;

		const usage = files.flatMap(f => f.usage).filter(u => u.time >= from);
		const runs = files.map(f => f.run).filter((r): r is AgentRun => !!r && r.time >= from).sort((a, b) => b.time - a.time);
		const skills = files.flatMap(f => f.skills).filter(s => s.time >= from);
		const sessions = new Set(files.filter(f => !f.isSubagent && f.usage.some(u => u.time >= from)).map(f => f.session)).size;

		const now = new Date();
		const base = { days, transcripts: files.length, updated: `${String(now.getHours()).padStart(2, '0')}:${String(now.getMinutes()).padStart(2, '0')}` };
		if (usage.length === 0) {
			return { ...base, empty: true };
		}

		const bars = (groups: Map<string, UsageRow[]>, sub: (key: string, rows: UsageRow[]) => string): BarRow[] =>
			[...groups].map(([label, rows]) => ({ label, sub: sub(label, rows), ...split(rows), breakdown: breakdown(rows) }))
				.sort((a, b) => b.breakdown.total - a.breakdown.total);

		const runCounts = new Map<string, number>();
		for (const run of runs) {
			runCounts.set(run.agent, (runCounts.get(run.agent) ?? 0) + 1);
		}

		const dayGroups = [...groupBy(usage, u => dayKey(u.time))].sort((a, b) => b[0].localeCompare(a[0])).slice(0, days > 0 && days <= 31 ? days : 30);
		const perDay = dayGroups.map(([day, rows]) => ({
			label: new Date(`${day}T12:00:00`).toLocaleDateString('en-GB', { weekday: 'short', day: 'numeric', month: 'short' }),
			sub: `${runs.filter(r => dayKey(r.time) === day).length} agent runs`,
			...split(rows),
			breakdown: breakdown(rows),
		}));

		const bySkill = [...groupBy(skills, s => s.skill)]
			.map(([name, calls]) => ({ name, count: calls.length, last: Math.max(...calls.map(c => c.time)) }))
			.sort((a, b) => b.count - a.count);

		return {
			...base,
			empty: false,
			total: breakdown(usage),
			runCount: runs.length,
			sessions,
			skillCalls: skills.length,
			subagentTotal: split(usage).subagent,
			byAgent: bars(groupBy(usage, u => u.agent), (key, rows) => {
				if (key === mainAgent) {
					return `${sessions} sessions`;
				}
				const n = runCounts.get(key) ?? 0;
				return `${n} runs · ${tok(n === 0 ? 0 : Math.round(breakdown(rows).total / n))}/run`;
			}),
			perDay,
			byProject: bars(groupBy(usage, u => u.project), () => ''),
			byModel: bars(groupBy(usage, u => u.model), () => ''),
			skills: bySkill,
			runs: runs.slice(0, 30),
		};
	}
}
