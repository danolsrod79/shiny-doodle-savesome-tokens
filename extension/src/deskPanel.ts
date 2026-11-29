/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Ollys Desk contributors.
 *  Licensed under the MIT License. See LICENSE in the repository root.
 *--------------------------------------------------------------------------------------------*/

import * as crypto from 'crypto';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import * as vscode from 'vscode';
import { AgentsReport, AgentsUsage } from './agents';
import { RecommendedExtension } from './defaultExtensions';
import { addIdea, appendJournalEntry, createNote, dailyFile, ensureDailyFile, loadDocs, loadIdeas, loadJournal, loadMorningEvents, loadNotes } from './desk';
import { FocusTimer } from './focus';
import { addWorktree, commitsBy, fetchAll, git, GitCommitDetail, GitOverviewRow, GitRepoState, listRepos, loadCommitDetail, loadOverview, loadRepo, removeWorktree, reposFromSources, showBlame, showDiff } from './git';
import { getOpacity, minOpacity, setOpacity } from './opacity';
import { digestCommand, digestTasks, loadPlan, loadPlanDetail, PlanCard, projectDir, saveImage, saveNotes, startShaping } from './plan';
import { loadRemotes, remoteAction, RemoteRepo, RemoteSnapshot, setWorkItemState } from './remote';
import { deskOwns, deskSetting, findRepoRoot, today } from './repo';
import { runClaude, runScript } from './scripts';
import { Services, ServiceStatus } from './services';
import { launchClaude } from './skills';
import { localIso, MemoryStore, newTask } from './store';
import { createDeskTerminal } from './terminals';

export type DeskArea = 'today' | 'git' | 'plan' | 'work' | 'tools';

export type DeskTab = 'overview' | 'today' | 'list' | 'journal' | 'notes' | 'docs' | 'start'
	| 'gitOverview' | 'remote' | 'git' | 'board' | 'ideas' | 'work' | 'focus' | 'services' | 'standup' | 'agents' | 'web';

/** Each area is one editor tab; its pages are switched from the sidebar or the strip at the top of the page. */
const areaPages: Record<DeskArea, readonly DeskTab[]> = {
	today: ['overview', 'today', 'list', 'journal', 'notes', 'docs', 'start'],
	git: ['gitOverview', 'remote', 'git'],
	plan: ['board', 'ideas'],
	work: ['work'],
	tools: ['focus', 'services', 'standup', 'agents', 'web'],
};

const areaTitles: Record<DeskArea, string> = { today: 'Today', git: 'Git', plan: 'Plan', work: 'Work', tools: 'Tools' };

function areaOf(tab: DeskTab): DeskArea {
	return (Object.keys(areaPages) as DeskArea[]).find(area => areaPages[area].includes(tab)) ?? 'today';
}

export type GitFilter = 'dirty' | 'sync' | 'pr';

interface Bookmark {
	title: string;
	url: string;
}

const defaultBookmarks: Bookmark[] = [
	{ title: 'Azure DevOps', url: 'https://dev.azure.com/' },
	{ title: 'GitHub', url: 'https://github.com/' },
	{ title: 'Claude', url: 'https://claude.ai/' },
	{ title: 'Outlook', url: 'https://outlook.office.com/' },
];

/** A bare domain or a URL becomes an https URL; anything else becomes a web search. */
function toUrl(input: string): string {
	if (/^https?:\/\//i.test(input)) {
		return input;
	}
	if (/^[^\s/]+\.[a-z]{2,}(\/\S*)?$/i.test(input)) {
		return `https://${input}`;
	}
	return `https://www.bing.com/search?q=${encodeURIComponent(input)}`;
}

/** Commands the page may run through its buttons. */
const allowedCommands = new Set([
	'devdesk.skill.planDay', 'devdesk.skill.wrapUp', 'devdesk.skill.prQueue', 'devdesk.skill.weekly',
	'devdesk.skill.project', 'devdesk.skill.systems', 'devdesk.claude', 'devdesk.terminal',
	'devdesk.connectM365', 'devdesk.openToday', 'devdesk.idea.new',
	'devdesk.tab.today', 'devdesk.tab.list', 'devdesk.tab.work', 'devdesk.tab.focus', 'devdesk.tab.gitOverview', 'devdesk.tab.board', 'devdesk.tab.remote',
]);

interface AgendaEvent {
	start?: string;
	subject?: string;
}

interface AgendaTask {
	id: string;
	listId: string;
	title: string;
	importance?: string;
	bucket?: string;
}

/** Output of `scripts/Get-DayAgenda.ps1`. */
interface Agenda {
	connected: boolean;
	account?: string;
	freeMinutes?: number | null;
	events?: AgendaEvent[];
	tasks?: AgendaTask[];
	errors?: string[];
}

interface WorkPr {
	id: number;
	title: string;
	repo: string;
	url: string;
	isDraft?: boolean;
}

/** Output of `scripts/Get-WorkSnapshot.ps1`. It has no pipeline runs yet. */
interface WorkSnapshot {
	org?: string;
	reviews?: WorkPr[];
	mine?: WorkPr[];
	workItems?: { id: number; title: string }[];
}

interface TodoBatchResult {
	listId?: string;
	listName?: string;
	results?: { key: string; ok: boolean; taskId?: string | null; error?: string | null }[];
}

interface JournalSummaryResult {
	ok: boolean;
	file?: string;
	entries?: number;
	error?: string;
}

/** Messages from the page. */
interface PageMessage {
	type?: string;
	command?: string;
	href?: string;
	path?: string;
	id?: string;
	listId?: string;
	text?: string;
	size?: string;
	range?: string;
	value?: boolean | number | string;
	today?: boolean;
	important?: boolean;
	ref?: string;
	status?: string;
	action?: string;
	name?: string;
	data?: string;
	to?: string;
}

interface Loadable<T> {
	data?: T;
	loading: boolean;
	error?: string;
}

interface OpenPanel {
	readonly panel: vscode.WebviewPanel;
	ready: boolean;
	pendingTab?: DeskTab;
}

/** What the sidebar trees and the status bar show. */
export interface DeskSnapshot {
	meetings: number | undefined;
	openToday: number;
	reviews: number | undefined;
	myPrs: number | undefined;
	workItems: number | undefined;
	gitRows: GitOverviewRow[];
	gitFilters: ReadonlySet<GitFilter>;
	plan: PlanCard[];
	focusLabel: string;
	/** Undefined until the Remotes page has loaded. */
	remotes: RemoteRepo[] | undefined;
}

function errorMessage(error: unknown): string {
	return error instanceof Error ? error.message : String(error);
}

function isoWeek(date = new Date()): string {
	const d = new Date(Date.UTC(date.getFullYear(), date.getMonth(), date.getDate()));
	d.setUTCDate(d.getUTCDate() + 4 - (d.getUTCDay() || 7));
	const week = Math.ceil(((d.getTime() - Date.UTC(d.getUTCFullYear(), 0, 1)) / 86400000 + 1) / 7);
	return `W${String(week).padStart(2, '0')}`;
}

function samePath(a: string, b: string): boolean {
	return path.normalize(a).toLowerCase() === path.normalize(b).toLowerCase();
}

export class DeskPanel implements vscode.Disposable {

	static readonly legacyViewType = 'devdesk.startPage';
	static readonly areas = Object.keys(areaPages) as DeskArea[];

	static viewType(area: DeskArea): string {
		return `devdesk.area.${area}`;
	}

	private readonly panels = new Map<DeskArea, OpenPanel>();
	private readonly disposables: vscode.Disposable[] = [];
	private readonly changed = new vscode.EventEmitter<void>();
	/** Fires after the desk's data changed, so trees and the status bar can update. */
	readonly onDidChange = this.changed.event;

	private agenda: Agenda | undefined;
	private agendaLoading = false;
	private agendaError: string | undefined;
	private journalBusy = false;
	private status = '';

	private readonly work: Loadable<WorkSnapshot> = { loading: false };
	private readonly gitState: Loadable<GitRepoState> = { loading: false };
	private gitDetail: GitCommitDetail | undefined;
	private readonly gitOverview: Loadable<GitOverviewRow[]> = { loading: false };
	private gitOverviewAt = 0;
	private gitOverviewMs = 0;
	private readonly gitFilters = new Set<GitFilter>();
	private readonly remotes: Loadable<RemoteSnapshot> = { loading: false };
	private readonly agentsUsage = new AgentsUsage();
	private readonly agents: Loadable<AgentsReport> = { loading: false };
	private agentsDays = 7;
	private planSelected: string | undefined;
	private readonly focus: FocusTimer;
	private readonly services: Services;
	private readonly serviceState: Loadable<ServiceStatus[]> = { loading: false };
	private readonly standup: Loadable<string> = { loading: false };

	private opacityTimer: ReturnType<typeof setTimeout> | undefined;
	private refreshTimer: ReturnType<typeof setTimeout> | undefined;

	constructor(
		private readonly context: vscode.ExtensionContext,
		private readonly log: vscode.OutputChannel,
		private readonly recommended: readonly RecommendedExtension[],
	) {
		this.focus = new FocusTimer(context);
		this.services = new Services(context);

		this.disposables.push(
			this.changed,
			vscode.workspace.onDidChangeConfiguration(e => {
				if (e.affectsConfiguration('devdesk')) {
					this.scheduleRefresh();
				}
			}),
			// Local git state is re-read when the window gets focus again. Never a fetch.
			vscode.window.onDidChangeWindowState(state => {
				if (state.focused && this.gitOverview.data && Date.now() - this.gitOverviewAt > 60_000) {
					this.refreshGitOverview();
				}
			}),
		);

		const root = findRepoRoot();
		if (root) {
			// One watcher for the folders the pages read. Changes are debounced like in the WPF app.
			const watcher = vscode.workspace.createFileSystemWatcher(
				new vscode.RelativePattern(vscode.Uri.file(root), '{START.md,CLAUDE.md,journal/**,notes/**,projects/**,context/**,reviews/**,input/**,data/**}'));
			const changed = () => this.scheduleRefresh();
			this.disposables.push(watcher, watcher.onDidChange(changed), watcher.onDidCreate(changed), watcher.onDidDelete(changed));
		}

		// Same cadence as the WPF app: agenda and work refresh every 10 minutes.
		const interval = setInterval(() => {
			this.refreshAgenda();
			if (this.work.data) {
				this.refreshWork();
			}
		}, 10 * 60 * 1000);
		this.disposables.push({ dispose: () => clearInterval(interval) });
	}

	// ---------- panels ----------

	show(tab: DeskTab = 'overview'): void {
		const area = areaOf(tab);
		const open = this.panels.get(area);
		if (open) {
			open.panel.reveal(undefined);
			if (open.ready) {
				open.panel.webview.postMessage({ type: 'tab', tab });
			} else {
				open.pendingTab = tab;
			}
			return;
		}
		const panel = vscode.window.createWebviewPanel(DeskPanel.viewType(area), areaTitles[area], vscode.ViewColumn.Active, this.webviewOptions());
		this.attach(area, panel, tab);
	}

	/** Called by the serializer when a panel is restored after a restart. */
	restore(area: DeskArea, panel: vscode.WebviewPanel): void {
		if (this.panels.has(area)) {
			panel.dispose(); // `show()` at activation already opened one
			return;
		}
		panel.webview.options = this.webviewOptions();
		this.attach(area, panel, undefined);
	}

	private webviewOptions(): vscode.WebviewOptions & vscode.WebviewPanelOptions {
		const root = findRepoRoot();
		const roots = [vscode.Uri.joinPath(this.context.extensionUri, 'media')];
		if (root) {
			roots.push(vscode.Uri.file(path.join(root, 'projects'))); // idea images on the Plan board
		}
		return { enableScripts: true, retainContextWhenHidden: true, localResourceRoots: roots };
	}

	private attach(area: DeskArea, panel: vscode.WebviewPanel, tab: DeskTab | undefined): void {
		const open: OpenPanel = { panel, ready: false, pendingTab: tab };
		this.panels.set(area, open);
		const listener = panel.webview.onDidReceiveMessage((message: PageMessage) => this.onMessage(open, message));
		panel.onDidDispose(() => {
			listener.dispose();
			if (this.panels.get(area) === open) {
				this.panels.delete(area);
			}
		});
		panel.webview.html = this.html(panel.webview, area);
	}

	private html(webview: vscode.Webview, area: DeskArea): string {
		const nonce = crypto.randomBytes(16).toString('hex');
		const css = webview.asWebviewUri(vscode.Uri.joinPath(this.context.extensionUri, 'media', 'desk.css'));
		const js = webview.asWebviewUri(vscode.Uri.joinPath(this.context.extensionUri, 'media', 'desk.js'));
		return `<!DOCTYPE html>
<html lang="en">
<head>
	<meta charset="UTF-8">
	<meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src ${webview.cspSource} https: data:; style-src ${webview.cspSource} 'unsafe-inline'; script-src 'nonce-${nonce}';">
	<meta name="viewport" content="width=device-width, initial-scale=1.0">
	<link rel="stylesheet" href="${css}">
	<title>Ollys Desk</title>
</head>
<body data-area="${area}">
	<main id="app"></main>
	<script nonce="${nonce}" src="${js}"></script>
</body>
</html>`;
	}

	// ---------- state ----------

	private scheduleRefresh(): void {
		clearTimeout(this.refreshTimer);
		this.refreshTimer = setTimeout(() => {
			this.pushState();
			this.changed.fire();
		}, 400);
	}

	private setStatus(text: string): void {
		this.status = text;
		this.log.appendLine(text);
		this.scheduleRefresh();
	}

	private async renderMarkdown(file: string): Promise<string | undefined> {
		if (!fs.existsSync(file)) {
			return undefined;
		}
		try {
			const text = await fs.promises.readFile(file, 'utf8');
			return await vscode.commands.executeCommand<string>('markdown.api.render', text) ?? '';
		} catch (error) {
			this.log.appendLine(`✗ render ${path.basename(file)}: ${errorMessage(error)}`);
			return undefined;
		}
	}

	private post(message: unknown): void {
		for (const open of this.panels.values()) {
			if (open.ready) {
				open.panel.webview.postMessage(message);
			}
		}
	}

	/** Data for the sidebar trees and the status bar. Reads small files only. */
	snapshot(): DeskSnapshot {
		const root = findRepoRoot();
		let openToday = 0;
		let plan: PlanCard[] = [];
		if (root) {
			try {
				openToday = new MemoryStore(root).read().tasks.filter(t => t.today && !t.done).length;
			} catch {
				// shown as an error on the List page
			}
			try {
				plan = loadPlan(root);
			} catch {
				// shown on the Plan board
			}
		}
		return {
			meetings: this.agenda?.connected ? (this.agenda.events ?? []).length : root ? loadMorningEvents(root)?.length : undefined,
			openToday,
			reviews: this.work.data?.reviews?.length,
			myPrs: this.work.data?.mine?.length,
			workItems: this.work.data?.workItems?.length,
			gitRows: this.filteredGitRows(),
			gitFilters: this.gitFilters,
			plan,
			focusLabel: this.focus.label(),
			remotes: this.remotes.data?.repos,
		};
	}

	async tokensToday(): Promise<number | undefined> {
		try {
			return (await this.agentsUsage.report(1)).total?.total ?? 0;
		} catch {
			return undefined;
		}
	}

	private async pushState(): Promise<void> {
		if (![...this.panels.values()].some(p => p.ready)) {
			return;
		}

		const root = findRepoRoot();
		const base = {
			date: today(),
			week: isoWeek(),
			weekday: new Date().toLocaleDateString('en-GB', { weekday: 'long' }),
			opacity: Math.round(getOpacity() * 100),
			minOpacity: Math.round(minOpacity * 100),
			showAtLaunch: vscode.workspace.getConfiguration('devdesk').get<boolean>('showStartPage', true),
			status: this.status,
			recommended: this.recommended.map(r => ({ ...r, installed: !!vscode.extensions.getExtension(r.id) })),
		};
		if (!root) {
			this.post({ type: 'state', state: { ...base, repoFound: false } });
			return;
		}

		let memoryError: string | undefined;
		let tasks: unknown[] = [];
		let notes = '';
		try {
			const memory = new MemoryStore(root).read();
			tasks = memory.tasks;
			notes = memory.notes;
		} catch (error) {
			memoryError = `data/memory.json could not be read: ${errorMessage(error)}`;
		}

		const planDetail = this.planSelected ? loadPlanDetail(root, this.planSelected) : undefined;
		const [startHtml, planHtml, digestHtml] = await Promise.all([
			this.renderMarkdown(path.join(root, 'START.md')),
			this.renderMarkdown(dailyFile(root)),
			planDetail?.hasDigest ? this.renderMarkdown(planDetail.digestFile) : Promise.resolve(undefined),
		]);
		const planWebview = this.panels.get('plan')?.panel.webview;

		this.post({
			type: 'state',
			state: {
				...base,
				repoFound: true,
				startHtml: startHtml ?? null,
				today: {
					planHtml: planHtml ?? null,
					agenda: this.agenda ?? null,
					agendaLoading: this.agendaLoading,
					agendaError: this.agendaError ?? null,
					morningEvents: this.agenda?.connected ? null : loadMorningEvents(root) ?? null,
				},
				list: { tasks, notes, error: memoryError ?? null },
				journal: { ...loadJournal(root), busy: this.journalBusy },
				notes: loadNotes(root),
				ideas: loadIdeas(root),
				docs: loadDocs(root),
				work: { data: this.work.data ?? null, loading: this.work.loading, error: this.work.error ?? null },
				git: {
					repos: listRepos(this.reposRoot()),
					folder: this.gitFolder() ?? null,
					data: this.gitState.data ?? null,
					detail: this.gitDetail ?? null,
					loading: this.gitState.loading,
					error: this.gitState.error ?? null,
				},
				gitOverview: {
					rows: this.gitOverview.data ? this.filteredGitRows().map(row => ({ ...row, pr: this.prFor(row) ?? null })) : null,
					total: this.gitOverview.data?.length ?? 0,
					loading: this.gitOverview.loading,
					error: this.gitOverview.error ?? null,
					filters: [...this.gitFilters],
					tookMs: this.gitOverviewMs,
				},
				remote: { data: this.remotes.data ?? null, loading: this.remotes.loading, error: this.remotes.error ?? null, githubEnabled: this.githubEnabled() },
				plan: {
					cards: loadPlan(root),
					detail: planDetail ? {
						id: planDetail.id,
						title: planDetail.title,
						stage: planDetail.stage,
						notes: planDetail.notes,
						images: planDetail.images.map(image => ({
							name: path.basename(image),
							uri: planWebview ? planWebview.asWebviewUri(vscode.Uri.file(path.join(root, image))).toString() : '',
						})),
						digestHtml: digestHtml ?? null,
					} : null,
				},
				focus: { ...this.focus.state(root), projects: this.focusProjects(root) },
				services: { rows: this.serviceState.data ?? null, loading: this.serviceState.loading },
				standup: { text: this.standup.data ?? null, loading: this.standup.loading, error: this.standup.error ?? null },
				agents: { data: this.agents.data ?? null, loading: this.agents.loading, error: this.agents.error ?? null, days: this.agentsDays },
				web: { bookmarks: this.bookmarks() },
			},
		});
	}

	// ---------- Work ----------

	private async refreshWork(): Promise<void> {
		const root = findRepoRoot();
		if (!root || this.work.loading) {
			return;
		}
		this.work.loading = true;
		this.scheduleRefresh();
		try {
			this.work.data = await runScript<WorkSnapshot>(root, 'Get-WorkSnapshot.ps1', [], 120_000, this.log);
			this.work.error = undefined;
		} catch (error) {
			this.work.error = errorMessage(error);
		} finally {
			this.work.loading = false;
			this.scheduleRefresh();
		}
	}

	// ---------- Git ----------

	private reposRoot(): string {
		return deskSetting<string>('reposRoot', 'C:\\Repos');
	}

	private gitFolder(): string | undefined {
		const saved = this.context.globalState.get<string>('devdesk.gitFolder');
		if (!deskOwns('reposRoot')) {
			return saved ?? findRepoRoot();
		}
		// A desk with its own repos folder shows only repos from that folder, never the last one of another desk.
		const own = listRepos(this.reposRoot());
		return saved && own.some(repo => samePath(repo, saved)) ? saved : own[0];
	}

	/** Repos of the overview: the table in `context/sources.md` plus the `devdesk.git.extraRepos` setting. */
	private overviewRepos(): string[] {
		const root = findRepoRoot();
		const extra = deskSetting<string[]>('git.extraRepos', []);
		const all = [...(root ? reposFromSources(root) : []), ...(Array.isArray(extra) ? extra : []).filter(p => typeof p === 'string' && fs.existsSync(path.join(p, '.git')))];
		return all.filter((repo, index) => all.findIndex(other => samePath(other, repo)) === index);
	}

	/** The first open PR in the work snapshot whose repo has the row's name. Only for repo rows, not worktrees. */
	private prFor(row: GitOverviewRow): WorkPr | undefined {
		if (row.isWorktree) {
			return undefined;
		}
		return [...this.work.data?.mine ?? [], ...this.work.data?.reviews ?? []].find(pr => pr.repo?.toLowerCase() === row.name.toLowerCase());
	}

	private filteredGitRows(): GitOverviewRow[] {
		return (this.gitOverview.data ?? []).filter(row =>
			(!this.gitFilters.has('dirty') || row.modified + row.untracked > 0)
			&& (!this.gitFilters.has('sync') || row.ahead + row.behind > 0)
			&& (!this.gitFilters.has('pr') || !!this.prFor(row)));
	}

	async refreshGitOverview(): Promise<void> {
		if (this.gitOverview.loading) {
			return;
		}
		this.gitOverview.loading = true;
		this.scheduleRefresh();
		const started = Date.now();
		try {
			this.gitOverview.data = await loadOverview(this.overviewRepos());
			this.gitOverview.error = undefined;
			this.gitOverviewMs = Date.now() - started;
			this.gitOverviewAt = Date.now();
		} catch (error) {
			this.gitOverview.error = errorMessage(error);
		} finally {
			this.gitOverview.loading = false;
			this.scheduleRefresh();
		}
	}

	toggleGitFilter(filter: GitFilter): void {
		if (!this.gitFilters.delete(filter)) {
			this.gitFilters.add(filter);
		}
		this.scheduleRefresh();
	}

	/** Fetches every repo of the overview after one confirm that shows all the commands. Only from a click. */
	async fetchAllRepos(): Promise<void> {
		const repos = (this.gitOverview.data ?? []).filter(row => !row.isWorktree).map(row => row.path);
		if (await fetchAll(repos, this.log)) {
			this.setStatus(`Fetched ${repos.length} repo(s).`);
			await this.refreshGitOverview();
		}
	}

	/** Opens the detail page (changes, branches, commits) of a repo or worktree from the overview. */
	async openGitRepo(folder: string): Promise<void> {
		if (this.gitOverview.data?.some(row => samePath(row.path, folder)) || listRepos(this.reposRoot()).includes(folder)) {
			this.show('git');
			await this.selectGitFolder(folder);
		}
	}

	private async gitRowAction(action: string, folder: string): Promise<void> {
		const row = this.gitOverview.data?.find(r => r.path === folder);
		if (!row) {
			return;
		}
		switch (action) {
			case 'pwsh':
				await vscode.commands.executeCommand('devdesk.terminals.pwshHere', row.path);
				return;
			case 'claude':
				await vscode.commands.executeCommand('devdesk.terminals.claudeHere', row.path);
				return;
			case 'window':
				await vscode.commands.executeCommand('vscode.openFolder', vscode.Uri.file(row.path), { forceNewWindow: true });
				return;
			case 'detail':
				await this.openGitRepo(row.path);
				return;
			case 'pr': {
				const pr = this.prFor(row);
				if (pr && /^https?:\/\//i.test(pr.url)) {
					await vscode.env.openExternal(vscode.Uri.parse(pr.url));
				}
				return;
			}
			case 'fetch':
				if (await fetchAll([row.main], this.log)) {
					this.setStatus(`Fetched ${row.name}.`);
					await this.refreshGitOverview();
				}
				return;
			case 'worktreeAdd': {
				const branch = (await vscode.window.showInputBox({ prompt: vscode.l10n.t('Branch for a new worktree of {0}. You see the command before it runs.', path.basename(row.main)), placeHolder: 'hotfix/422' }))?.trim();
				if (branch) {
					const added = await addWorktree(row.main, branch, this.log);
					if (added) {
						this.setStatus(`Worktree added: ${added}`);
						await this.refreshGitOverview();
					}
				}
				return;
			}
			case 'worktreeRemove':
				if (row.isWorktree && await removeWorktree(row.main, row.path, row.branch, this.log)) {
					this.setStatus(`Worktree removed: ${row.path}`);
					await this.refreshGitOverview();
				}
				return;
		}
	}

	// ---------- Remotes (Azure DevOps and GitHub) ----------

	private githubEnabled(): boolean {
		return this.context.globalState.get<boolean>('devdesk.githubEnabled', false);
	}

	/** Reads branches, pull requests and pipeline runs for every repo of the overview. Read-only. */
	async refreshRemotes(): Promise<void> {
		const root = findRepoRoot();
		if (!root || this.remotes.loading) {
			return;
		}
		this.remotes.loading = true;
		this.scheduleRefresh();
		try {
			this.remotes.data = await loadRemotes(root, this.overviewRepos(), this.githubEnabled(), this.log);
			this.remotes.error = undefined;
		} catch (error) {
			this.remotes.error = errorMessage(error);
		} finally {
			this.remotes.loading = false;
			this.scheduleRefresh();
		}
	}

	private async refreshGit(ref?: string, file?: string): Promise<void> {
		const folder = this.gitFolder();
		if (!folder || this.gitState.loading) {
			return;
		}
		this.gitState.loading = true;
		this.scheduleRefresh();
		try {
			const same = this.gitState.data?.folder === folder;
			this.gitState.data = await loadRepo(folder, ref ?? (same ? this.gitState.data?.commitsRef : ''), file ?? (same ? this.gitState.data?.commitsPath : ''));
			this.gitState.error = undefined;
		} catch (error) {
			this.gitState.data = undefined;
			this.gitState.error = errorMessage(error);
		} finally {
			this.gitState.loading = false;
			this.scheduleRefresh();
		}
	}

	private async selectGitFolder(folder: string): Promise<void> {
		await this.context.globalState.update('devdesk.gitFolder', folder);
		this.gitDetail = undefined;
		await this.refreshGit('', '');
	}

	// ---------- Plan ----------

	/** Opens the Plan board with one idea selected. */
	openIdea(id: string): void {
		this.planSelected = id.startsWith('inbox:') ? undefined : id;
		this.show('board');
		this.scheduleRefresh();
	}

	private planMove(root: string, id: string, to: string): void {
		const card = loadPlan(root).find(c => c.id === id);
		if (!card || card.stage === to) {
			return;
		}
		if (card.stage === 'inbox' && to === 'shaping') {
			this.planSelected = startShaping(root, card.id);
			this.setStatus(`Shaping: projects/${this.planSelected}/ created.`);
		} else if (card.stage === 'shaping' && to === 'brief') {
			this.writeBrief(card);
		} else if (card.stage === 'brief' && to === 'backlog') {
			launchClaude('devops-project-planner', `/devops-project-planner projects/${card.id}/brief.md`);
			this.setStatus('devops-project-planner started. Nothing is pushed to Azure DevOps without your yes.');
		} else if (to === 'active') {
			this.setStatus(`A project is Active when projects/${card.id}/brief.md has "status: active" in its front matter. Ollys Desk does not edit the brief.`);
		} else {
			this.setStatus(`"${card.title}" stays in ${card.stage}: the stage follows the files in its folder.`);
		}
	}

	private writeBrief(card: { id: string; title: string }): void {
		launchClaude('next-project', `/next-project write a brief for this idea: ${card.title}. Its folder is projects/${card.id}/ - read README.md, notes.md and digest.md there when they exist.`);
		this.setStatus('next-project started in a Claude terminal.');
	}

	// ---------- Focus, Services, Standup ----------

	private focusProjects(root: string): string[] {
		const names = [...(this.gitOverview.data ?? []).filter(r => !r.isWorktree).map(r => r.name), ...loadPlan(root).filter(c => c.stage !== 'inbox').map(c => c.id), 'Meetings'];
		return names.filter((name, index) => names.indexOf(name) === index);
	}

	private async refreshServices(): Promise<void> {
		if (this.serviceState.loading) {
			return;
		}
		this.serviceState.loading = true;
		try {
			this.serviceState.data = await this.services.status();
		} finally {
			this.serviceState.loading = false;
			this.scheduleRefresh();
		}
	}

	/** Builds the standup from the journal, commits and open PRs with one headless Claude call. Only from a click. */
	private async generateStandup(root: string): Promise<void> {
		if (this.standup.loading) {
			return;
		}
		this.standup.loading = true;
		this.standup.error = undefined;
		this.scheduleRefresh();
		try {
			const dailyDir = path.join(root, 'journal', 'daily');
			const days = fs.existsSync(dailyDir) ? fs.readdirSync(dailyDir).filter(f => /^\d{4}-\d{2}-\d{2}\.md$/.test(f)).sort() : [];
			const previous = days.filter(f => f < `${today()}.md`).pop();
			const read = (name: string | undefined) => name && fs.existsSync(path.join(dailyDir, name)) ? fs.readFileSync(path.join(dailyDir, name), 'utf8').slice(0, 12_000) : '(no file)';
			const since = previous ? previous.slice(0, 10) : today();

			const author = (await git(root, ['config', 'user.name'], 5000).catch(() => '')).trim();
			const repos = this.overviewRepos();
			const commits = author
				? (await Promise.all(repos.map(async repo => (await commitsBy(repo, author, since)).map(line => `- ${path.basename(repo)}: ${line}`)))).flat()
				: [];
			const prs = [
				...(this.work.data?.mine ?? []).map(pr => `- mine: #${pr.id} ${pr.title} (${pr.repo})`),
				...(this.work.data?.reviews ?? []).map(pr => `- to review: #${pr.id} ${pr.title} (${pr.repo})`),
			];

			const prompt = `Write a daily standup for a developer, ready to paste into Teams.
Use exactly three short parts, each on its own line: "Yesterday:", "Today:" and "Blockers:". Plain text, no markdown headings, at most 90 words in total.
Use only the material below. Put "?" after anything you inferred rather than read. If there are no blockers, write "Blockers: none".

## Previous working day (${since})
${read(previous)}

## Today (${today()})
${read(`${today()}.md`)}

## Commits since ${since}${author ? ` by ${author}` : ''}
${commits.length ? commits.join('\n') : '(none found)'}

## Open pull requests
${prs.length ? prs.join('\n') : '(not loaded or none)'}
`;
			this.standup.data = await runClaude(root, prompt, 180_000, this.log);
		} catch (error) {
			this.standup.error = errorMessage(error);
		} finally {
			this.standup.loading = false;
			this.scheduleRefresh();
		}
	}

	// ---------- Agents, Web, Agenda ----------

	private async refreshAgents(): Promise<void> {
		if (this.agents.loading) {
			return;
		}
		this.agents.loading = true;
		this.scheduleRefresh();
		try {
			this.agents.data = await this.agentsUsage.report(this.agentsDays);
			this.agents.error = undefined;
		} catch (error) {
			this.agents.error = errorMessage(error);
		} finally {
			this.agents.loading = false;
			this.scheduleRefresh();
		}
	}

	/** Bookmarks live in the `devdesk.bookmarks` setting. The first time, they are taken over from the WPF app. */
	private bookmarks(): Bookmark[] {
		const configured = deskSetting<Bookmark[] | undefined>('bookmarks', undefined);
		if (Array.isArray(configured) && (configured.length > 0 || deskOwns('bookmarks'))) {
			return configured.filter(b => b && typeof b.url === 'string');
		}
		try {
			const file = path.join(process.env.LOCALAPPDATA ?? '', 'DevDesk', 'settings.json');
			const old = JSON.parse(fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, '')) as { Bookmarks?: { Title?: string; Url?: string }[] };
			const imported = (old.Bookmarks ?? []).filter(b => typeof b.Url === 'string').map(b => ({ title: b.Title || b.Url!, url: b.Url! }));
			if (imported.length > 0) {
				return imported;
			}
		} catch {
			// no WPF settings on this machine
		}
		return defaultBookmarks;
	}

	private async saveBookmarks(bookmarks: Bookmark[]): Promise<void> {
		if (deskOwns('bookmarks')) {
			this.setStatus('This desk keeps its bookmarks in .devdesk.json. Edit that file to change them.');
			return;
		}
		await vscode.workspace.getConfiguration('devdesk').update('bookmarks', bookmarks, vscode.ConfigurationTarget.Global);
	}

	private async openWeb(url: string, external: boolean): Promise<void> {
		if (!/^https?:\/\//i.test(url)) {
			return;
		}
		if (external) {
			await vscode.env.openExternal(vscode.Uri.parse(url));
		} else {
			await vscode.commands.executeCommand('simpleBrowser.show', url);
		}
	}

	private async refreshAgenda(): Promise<void> {
		const root = findRepoRoot();
		if (!root || this.agendaLoading || this.panels.size === 0) {
			return;
		}
		this.agendaLoading = true;
		this.scheduleRefresh();
		try {
			this.agenda = await runScript<Agenda>(root, 'Get-DayAgenda.ps1', [], 90_000, this.log);
			this.agendaError = undefined;
		} catch (error) {
			this.agendaError = errorMessage(error);
		} finally {
			this.agendaLoading = false;
			this.scheduleRefresh();
		}
	}

	// ---------- messages from the page ----------

	private async onMessage(open: OpenPanel, message: PageMessage): Promise<void> {
		try {
			if (message.type === 'ready') {
				open.ready = true;
				if (open.pendingTab) {
					open.panel.webview.postMessage({ type: 'tab', tab: open.pendingTab });
					open.pendingTab = undefined;
				}
				await this.pushState();
				if (!this.agenda) {
					this.refreshAgenda();
				}
				return;
			}
			await this.handle(message);
		} catch (error) {
			this.setStatus(`✗ ${errorMessage(error)}`);
		}
	}

	private async handle(message: PageMessage): Promise<void> {
		const root = findRepoRoot();
		const text = typeof message.text === 'string' ? message.text.trim() : '';

		switch (message.type) {
			case 'command':
				if (message.command && allowedCommands.has(message.command)) {
					await vscode.commands.executeCommand(message.command);
				}
				return;
			case 'extensionOpen':
				// Shows the extension's page. Installing stays up to the user.
				if (message.id && this.recommended.some(r => r.id === message.id)) {
					await vscode.commands.executeCommand('extension.open', message.id);
				}
				return;
			case 'defaultExtensions':
				await vscode.commands.executeCommand('devdesk.installDefaultExtensions');
				return;
			case 'showAtLaunch':
				await vscode.workspace.getConfiguration('devdesk').update('showStartPage', !!message.value, vscode.ConfigurationTarget.Global);
				return;
			case 'opacity':
				if (typeof message.value === 'number') {
					// The slider fires continuously while dragging; write the setting once it settles briefly.
					const value = message.value / 100;
					clearTimeout(this.opacityTimer);
					this.opacityTimer = setTimeout(() => setOpacity(value), 40);
				}
				return;
			case 'link':
				if (message.href) {
					await this.openLink(message.href);
				}
				return;
			case 'open':
				if (message.path) {
					await this.openRepoFile(message.path);
				}
				return;
			case 'refresh':
				await this.pushState();
				this.refreshAgenda();
				if (this.work.data) {
					this.refreshWork();
				}
				if (this.gitState.data) {
					this.refreshGit();
				}
				if (this.gitOverview.data) {
					this.refreshGitOverview();
				}
				if (this.agents.data) {
					this.refreshAgents();
				}
				if (this.remotes.data) {
					this.refreshRemotes();
				}
				return;
			case 'tabShown':
				// These pages load when first opened; Agents and Services re-read every time they are shown.
				if ((text === 'work' || text === 'overview') && !this.work.data) {
					this.refreshWork();
					if (text === 'work' && !this.remotes.data) {
						this.refreshRemotes(); // failed pipelines
					}
				} else if (text === 'remote') {
					if (!this.remotes.data) {
						this.refreshRemotes();
					}
					if (!this.gitOverview.data) {
						this.refreshGitOverview(); // row actions (terminals, fetch, worktrees) use the overview rows
					}
				} else if (text === 'gitOverview' && !this.gitOverview.data) {
					this.refreshGitOverview();
				} else if (text === 'git' && !this.gitState.data) {
					this.refreshGit();
				} else if (text === 'agents') {
					this.refreshAgents();
				} else if (text === 'services') {
					this.refreshServices();
				} else if (text === 'focus' && !this.gitOverview.data) {
					this.refreshGitOverview(); // project names for the timer
				}
				return;

			// ----- Work -----
			case 'workRefresh':
				this.refreshWork();
				return;
			case 'workReview': {
				const pr = [...this.work.data?.reviews ?? [], ...this.work.data?.mine ?? []].find(p => String(p.id) === message.id);
				if (pr) {
					launchClaude('pr-queue', `/pr-queue review PR ${pr.id} in ${pr.repo}`);
				}
				return;
			}

			case 'workItemState': {
				const item = this.work.data?.workItems?.find(w => String(w.id) === message.id);
				if (item) {
					const done = await setWorkItemState(item.id, item.title, this.work.data?.org ?? '', this.log);
					if (done) {
						this.setStatus(done);
						this.refreshWork();
					}
				}
				return;
			}
			case 'workWhy': {
				const run = this.remotes.data?.repos.flatMap(r => r.failed).find(r => String(r.id) === message.id);
				if (run) {
					launchClaude('why failed', `Find out why this pipeline run failed and tell me the cause and the smallest fix: ${run.name} on branch ${run.branch}, ${run.url} . Read-only: do not change, re-run or comment on anything.`);
				}
				return;
			}

			// ----- Remotes -----
			case 'remoteRefresh':
				await this.refreshRemotes();
				return;
			case 'azLogin':
				if (root) {
					createDeskTerminal({ role: 'signin', name: 'Azure sign-in', cwd: root, command: 'az login' });
				}
				return;
			case 'githubConnect':
				await this.context.globalState.update('devdesk.githubEnabled', message.value === true);
				await this.refreshRemotes();
				return;
			case 'remoteAction': {
				const repo = this.remotes.data?.repos.find(r => r.path === message.path);
				if (repo && message.action) {
					const done = await remoteAction(repo, message.action, { branch: message.ref, id: message.id ? Number(message.id) : undefined }, this.log);
					if (done) {
						this.setStatus(done);
						await this.refreshRemotes();
						if (this.gitOverview.data) {
							this.refreshGitOverview();
						}
					}
				}
				return;
			}
			case 'remoteReview': {
				const repo = this.remotes.data?.repos.find(r => r.path === message.path);
				const pr = repo?.prs.find(p => String(p.id) === message.id);
				if (repo && pr) {
					launchClaude('pr-queue', `/pr-queue review PR ${pr.id} in ${repo.info?.repo ?? repo.name} (${pr.url})`);
				}
				return;
			}

			// ----- Git overview -----
			case 'gitOverviewRefresh':
				await this.refreshGitOverview();
				return;
			case 'gitFetchAll':
				await this.fetchAllRepos();
				return;
			case 'gitFilter':
				if (text === 'dirty' || text === 'sync' || text === 'pr') {
					this.toggleGitFilter(text);
				}
				return;
			case 'gitRow':
				if (message.action && message.path) {
					await this.gitRowAction(message.action, message.path);
				}
				return;

			// ----- Git detail -----
			case 'gitSelect':
				if (message.path && listRepos(this.reposRoot()).includes(message.path)) {
					await this.selectGitFolder(message.path);
				}
				return;
			case 'gitSelectPath':
				// Switching to another worktree of the repo that is showing
				if (message.path && this.gitState.data?.worktrees.some(w => w.path === message.path)) {
					await this.selectGitFolder(message.path);
				}
				return;
			case 'gitRefresh':
				await this.refreshGit();
				return;
			case 'gitCommits':
				this.gitDetail = undefined;
				await this.refreshGit(message.ref ?? '', message.path ?? '');
				return;
			case 'gitFetch':
				if (this.gitState.data && await fetchAll([this.gitState.data.folder], this.log)) {
					this.setStatus('Fetched all remotes.');
					await this.refreshGit();
				}
				return;
			case 'gitDetail':
				if (this.gitState.data && message.id) {
					this.gitDetail = await loadCommitDetail(this.gitState.data.folder, message.id);
					this.scheduleRefresh();
				}
				return;
			case 'gitDetailClose':
				this.gitDetail = undefined;
				this.scheduleRefresh();
				return;
			case 'gitDiff':
				if (this.gitState.data && message.path) {
					await showDiff(this.gitState.data.top, message.path, message.id ?? '', message.status ?? '');
				}
				return;
			case 'gitBlame':
				if (this.gitState.data && message.path) {
					await showBlame(this.gitState.data.top, message.path, message.id ?? '');
				}
				return;
			case 'gitWorktreeAdd':
				if (this.gitState.data && text) {
					const main = this.gitState.data.worktrees.find(w => w.main)?.path ?? this.gitState.data.top;
					const added = await addWorktree(main, text, this.log);
					if (added) {
						this.setStatus(`Worktree added: ${added}`);
						await this.refreshGit();
					}
				}
				return;
			case 'gitWorktreeRemove': {
				const state = this.gitState.data;
				const main = state?.worktrees.find(w => w.main);
				const target = state?.worktrees.find(w => w.path === message.path);
				if (state && main && target && !target.main && await removeWorktree(main.path, target.path, target.branch, this.log)) {
					this.setStatus(`Worktree removed: ${target.path}`);
					if (samePath(state.top, target.path)) {
						await this.context.globalState.update('devdesk.gitFolder', main.path);
					}
					await this.refreshGit();
				}
				return;
			}
			case 'gitTerminal':
				if (this.gitState.data) {
					await vscode.commands.executeCommand('devdesk.terminals.pwshHere', this.gitState.data.top);
				}
				return;
			case 'gitOpenFolder':
				if (this.gitState.data) {
					await vscode.env.openExternal(vscode.Uri.file(this.gitState.data.top));
				}
				return;

			// ----- Services, Standup -----
			case 'servicesRefresh':
				await this.refreshServices();
				return;
			case 'servicesConfigure':
				await vscode.commands.executeCommand('workbench.action.openSettingsJson', { revealSetting: { key: 'devdesk.services', edit: true } });
				return;
			case 'serviceStart':
			case 'serviceStop':
			case 'serviceLogs':
				if (text) {
					if (message.type === 'serviceStart') {
						this.services.start(text);
					} else if (message.type === 'serviceStop') {
						this.services.stop(text);
					} else {
						this.services.showLogs(text);
					}
					setTimeout(() => this.refreshServices(), 2500);
				}
				return;
			case 'standupCopy':
				if (this.standup.data) {
					await vscode.env.clipboard.writeText(this.standup.data);
					this.setStatus('Standup copied.');
				}
				return;

			// ----- Agents -----
			case 'agentsRange':
				if (typeof message.value === 'number' && [0, 1, 7, 30].includes(message.value)) {
					this.agentsDays = message.value;
					this.refreshAgents();
				}
				return;

			// ----- Web -----
			case 'webOpen':
				if (text) {
					await this.openWeb(toUrl(text), message.value === true);
				}
				return;
			case 'bookmarkAdd':
				if (text) {
					const url = toUrl(text);
					const bookmarks = this.bookmarks();
					if (!bookmarks.some(b => b.url === url)) {
						await this.saveBookmarks([...bookmarks, { title: new URL(url).hostname.replace(/^www\./, ''), url }]);
					}
				}
				return;
			case 'bookmarkRemove':
				if (message.href) {
					await this.saveBookmarks(this.bookmarks().filter(b => b.url !== message.href));
				}
				return;
		}

		if (!root) {
			return;
		}
		const store = new MemoryStore(root);

		switch (message.type) {
			// ----- Today -----
			case 'todoComplete':
				if (message.listId && message.id) {
					await runScript(root, 'Set-TodoTask.ps1', ['-Complete', '-ListId', message.listId, '-TaskId', message.id], 60_000, this.log);
					this.setStatus('Completed in To Do.');
					this.refreshAgenda();
				}
				return;
			case 'todoAdd':
				if (text) {
					await runScript(root, 'Set-TodoTask.ps1', ['-Title', text, '-Due', today()], 60_000, this.log);
					this.setStatus(`Added to To Do, due today: ${text}`);
					this.refreshAgenda();
				}
				return;

			// ----- List -----
			case 'taskAdd':
				if (text) {
					store.mutate(m => m.tasks.push(newTask(text, message.today !== false, !!message.important)));
					this.setStatus(`Added to my list: ${text}`);
				}
				return;
			case 'taskToggleDone': {
				let completed: { title: string; todoId: string; todoListId: string } | undefined;
				store.mutate(m => {
					const task = m.tasks.find(t => t.id === message.id);
					if (task) {
						task.done = !task.done;
						task.doneAt = task.done ? localIso() : null;
						if (task.done && task.todoId && task.todoListId) {
							completed = { title: task.title, todoId: task.todoId, todoListId: task.todoListId };
						}
					}
				});
				this.scheduleRefresh();
				if (completed) {
					try {
						await runScript(root, 'Set-TodoTask.ps1', ['-Complete', '-ListId', completed.todoListId, '-TaskId', completed.todoId], 60_000, this.log);
						this.setStatus(`Also completed in To Do: ${completed.title}`);
						this.refreshAgenda();
					} catch (error) {
						this.setStatus(`Done here, but To Do wasn't updated: ${errorMessage(error)}`);
					}
				}
				return;
			}
			case 'taskToggleToday':
				store.mutate(m => {
					const task = m.tasks.find(t => t.id === message.id);
					if (task) {
						task.today = !task.today;
						if (task.done) {
							task.done = false;
							task.doneAt = null;
						}
					}
				});
				this.scheduleRefresh();
				return;
			case 'taskToggleImportant':
				store.mutate(m => {
					const task = m.tasks.find(t => t.id === message.id);
					if (task) {
						task.important = !task.important;
					}
				});
				this.scheduleRefresh();
				return;
			case 'taskDelete':
				store.mutate(m => { m.tasks = m.tasks.filter(t => t.id !== message.id); });
				this.scheduleRefresh();
				return;
			case 'tasksClearDone': {
				let count = 0;
				store.mutate(m => {
					count = m.tasks.filter(t => t.done).length;
					m.tasks = m.tasks.filter(t => !t.done);
				});
				this.setStatus(`Cleared ${count} done task(s)`);
				return;
			}
			case 'notesSave':
				if (typeof message.value === 'string') {
					const value = message.value;
					if (store.read().notes !== value) {
						store.mutate(m => { m.notes = value; });
					}
				}
				return;
			case 'tasksSyncTodo':
				await this.syncTodo(root, store);
				return;

			// ----- Journal -----
			case 'journalAdd':
				if (text) {
					appendJournalEntry(root, text);
					this.setStatus('Added to today\'s journal.');
				}
				return;
			case 'journalOpenToday':
				await vscode.window.showTextDocument(vscode.Uri.file(ensureDailyFile(root)));
				return;
			case 'journalSummary':
				if (message.range && ['day', 'week', 'last7', 'month'].includes(message.range)) {
					await this.journalSummary(root, message.range, undefined);
				}
				return;
			case 'journalAsk':
				if (text) {
					// A question looks at the whole journal unless it names a shorter period.
					const q = text.toLowerCase();
					const range = q.includes('today') || q.includes('i dag') ? 'day'
						: q.includes('week') || q.includes('uke') ? 'week'
							: q.includes('month') || q.includes('måned') ? 'month'
								: 'all';
					await this.journalSummary(root, range, text);
				}
				return;

			// ----- Notes -----
			case 'noteCreate':
				if (text) {
					await vscode.window.showTextDocument(vscode.Uri.file(createNote(root, text)));
					this.scheduleRefresh();
				}
				return;

			// ----- Ideas and Plan -----
			case 'ideaAdd':
				if (text) {
					addIdea(root, text, ['S', 'M', 'L'].includes(message.size ?? '') ? message.size! : 'M');
					this.setStatus(`Idea added: ${text}`);
				}
				return;
			case 'ideaBrief':
				if (text) {
					launchClaude('next-project', `/next-project write a brief for this idea: ${text}`);
				}
				return;
			case 'planSelect':
				this.planSelected = message.id && !message.id.startsWith('inbox:') ? message.id : undefined;
				this.scheduleRefresh();
				return;
			case 'planMove':
				if (message.id && message.to) {
					this.planMove(root, message.id, message.to);
				}
				return;
			case 'planNotes':
				if (message.id && typeof message.value === 'string') {
					saveNotes(root, message.id, message.value);
				}
				return;
			case 'planImage':
				if (message.id && message.name && message.data) {
					const file = saveImage(root, message.id, message.name, message.data);
					this.setStatus(`Image saved: projects/${message.id}/images/${path.basename(file)}`);
				}
				return;
			case 'planOpen':
				if (message.id) {
					const dir = projectDir(root, message.id);
					const start = ['brief.md', 'README.md'].map(n => path.join(dir, n)).find(f => fs.existsSync(f));
					await this.openRepoFile(path.relative(root, start ?? dir));
				}
				return;
			case 'planDigest':
			case 'planNext':
			case 'planBrief':
			case 'planAddTasks': {
				const detail = message.id ? loadPlanDetail(root, message.id) : undefined;
				if (!detail) {
					return;
				}
				if (message.type === 'planDigest') {
					createDeskTerminal({ role: 'script', name: `digest · ${detail.id}`, cwd: root, command: digestCommand(root, detail) });
					this.setStatus(`Digest running in a terminal. It writes projects/${detail.id}/digest.md.`);
				} else if (message.type === 'planNext') {
					launchClaude('next steps', `Read projects/${detail.id}/ (README.md, notes.md, digest.md and the images folder when they exist) and suggest the next three steps for this idea: ${detail.title}. Do not write any files.`);
				} else if (message.type === 'planBrief') {
					this.writeBrief(detail);
				} else {
					const tasks = digestTasks(detail.digestFile);
					if (tasks.length) {
						store.mutate(m => m.tasks.push(...tasks.map(task => newTask(task, false, false, 'digest'))));
					}
					this.setStatus(tasks.length ? `Added ${tasks.length} task(s) from the digest to List (Later).` : 'The digest has no "Ideas and tasks" bullets.');
				}
				return;
			}

			// ----- Focus -----
			case 'focusStart':
				await this.focus.start(text, message.name ?? '');
				this.scheduleRefresh();
				return;
			case 'focusPause':
				await this.focus.togglePause();
				this.scheduleRefresh();
				return;
			case 'focusStop': {
				const line = await this.focus.stopAndLog(root);
				this.setStatus(line ? `Logged: ${line.slice(2)}` : 'Timer stopped. Under a minute, so nothing was logged.');
				return;
			}

			// ----- Standup -----
			case 'standupGenerate':
				await this.generateStandup(root);
				return;
		}
	}

	/** Sends the open Today tasks that are not in Microsoft To Do yet, due today. */
	private async syncTodo(root: string, store: MemoryStore): Promise<void> {
		const pending = store.read().tasks.filter(t => t.today && !t.done && !t.todoId);
		if (pending.length === 0) {
			this.setStatus('Every open Today task is already in To Do.');
			return;
		}
		this.setStatus(`Sending ${pending.length} task(s) to To Do…`);
		const file = path.join(os.tmpdir(), `devdesk-todo-${crypto.randomBytes(16).toString('hex')}.json`);
		try {
			fs.writeFileSync(file, JSON.stringify(pending.map(t => ({ key: t.id, title: t.title, due: today(), importance: t.important ? 'high' : 'normal' }))), 'utf8');
			const result = await runScript<TodoBatchResult>(root, 'Set-TodoTask.ps1', ['-InputFile', file], 120_000, this.log);
			const results = result.results ?? [];
			const sent = results.filter(r => r.ok && r.taskId);
			store.mutate(m => {
				for (const r of sent) {
					const task = m.tasks.find(t => t.id === r.key);
					if (task) {
						task.todoId = r.taskId ?? null;
						task.todoListId = result.listId ?? null;
					}
				}
			});
			const failed = results.filter(r => !r.ok);
			this.setStatus(failed.length === 0
				? `Sent ${sent.length} task(s) to To Do (${result.listName ?? 'Tasks'}), due today`
				: `Sent ${sent.length}, ${failed.length} failed: ${failed[0].error ?? 'unknown error'}`);
			this.refreshAgenda();
		} catch (error) {
			this.setStatus(`Could not send to To Do: ${errorMessage(error)}`);
		} finally {
			fs.rmSync(file, { force: true });
		}
	}

	private async journalSummary(root: string, range: string, question: string | undefined): Promise<void> {
		if (this.journalBusy) {
			return;
		}
		this.journalBusy = true;
		this.setStatus(question ? 'Claude is reading your journal…' : `Claude is summarising your journal (${range})…`);
		try {
			const args = ['-Range', range];
			if (question) {
				args.push('-Question', question);
			}
			const result = await runScript<JournalSummaryResult>(root, 'Get-JournalSummary.ps1', args, 240_000, this.log);
			if (!result.ok || !result.file) {
				this.setStatus(result.error ?? 'No summary');
				return;
			}
			this.setStatus(`Summary ready: journal/summaries/${path.basename(result.file)} (${result.entries ?? 0} entries)`);
			await vscode.commands.executeCommand('markdown.showPreview', vscode.Uri.file(result.file));
		} catch (error) {
			this.setStatus(`Journal summary failed: ${errorMessage(error)}`);
		} finally {
			this.journalBusy = false;
			this.scheduleRefresh();
		}
	}

	// ---------- opening things ----------

	private async openLink(href: string): Promise<void> {
		if (/^https?:/i.test(href)) {
			await vscode.env.openExternal(vscode.Uri.parse(href));
			return;
		}
		if (/^[a-z][a-z0-9+.-]*:/i.test(href) || href.startsWith('#')) {
			return; // other schemes and in-page anchors are ignored
		}
		await this.openRepoFile(decodeURIComponent(href.split('#')[0]));
	}

	/** Opens a file or folder given relative to the desk repo. Paths that leave the repo are refused. */
	private async openRepoFile(relative: string): Promise<void> {
		const root = findRepoRoot();
		if (!root) {
			return;
		}
		const target = path.resolve(root, relative);
		if (target !== root && !target.startsWith(root + path.sep)) {
			return;
		}
		if (target === dailyFile(root)) {
			ensureDailyFile(root);
		}
		if (!fs.existsSync(target)) {
			vscode.window.showWarningMessage(vscode.l10n.t('{0} was not found.', relative));
			return;
		}
		const uri = vscode.Uri.file(target);
		if (fs.statSync(target).isDirectory()) {
			await vscode.commands.executeCommand('revealInExplorer', uri);
		} else {
			await vscode.commands.executeCommand('vscode.open', uri);
		}
	}

	dispose(): void {
		clearTimeout(this.refreshTimer);
		for (const open of [...this.panels.values()]) {
			open.panel.dispose();
		}
		vscode.Disposable.from(...this.disposables).dispose();
	}
}
