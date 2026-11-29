/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Ollys Desk contributors.
 *  Licensed under the MIT License. See LICENSE in the repository root.
 *--------------------------------------------------------------------------------------------*/
// @ts-check
(function () {
	// @ts-ignore
	const vscode = acquireVsCodeApi();
	const app = /** @type {HTMLElement} */ (document.getElementById('app'));

	// Each area (Today, Git, Plan, Work, Tools) is its own editor tab. The sidebar picks the page;
	// the strip at the top switches between the pages of the same area.
	/** @type {Record<string, { title: string, pages: string[][] }>} */
	const areas = {
		today: { title: 'Today', pages: [['overview', 'Overview'], ['today', 'Meetings'], ['list', 'List'], ['journal', 'Journal'], ['notes', 'Notes'], ['docs', 'Docs'], ['start', 'Start']] },
		git: { title: 'Git', pages: [['gitOverview', 'Overview'], ['remote', 'Remotes'], ['git', 'Repository']] },
		plan: { title: 'Plan', pages: [['board', 'Board'], ['ideas', 'List']] },
		work: { title: 'Work', pages: [['work', 'Work']] },
		tools: { title: 'Tools', pages: [['focus', 'Focus'], ['services', 'Services'], ['standup', 'Standup'], ['agents', 'Agents'], ['web', 'Web']] },
	};
	const area = areas[document.body.dataset.area || ''] || areas.today;
	const tabs = area.pages;
	const skillButtons = [
		['devdesk.skill.planDay', 'Plan Day', true], ['devdesk.skill.wrapUp', 'Wrap Up'], ['devdesk.skill.prQueue', 'PR Queue'],
		['devdesk.skill.weekly', 'Weekly Review'], ['devdesk.skill.project', 'Next Project'], ['devdesk.skill.systems', 'Systems Brief'],
		['devdesk.claude', 'Claude'], ['devdesk.terminal', 'Terminal'], ['devdesk.openToday', 'Today\'s Plan'],
	];
	const stages = [['inbox', 'Inbox'], ['shaping', 'Shaping'], ['brief', 'Brief'], ['backlog', 'Backlog'], ['active', 'Active']];

	/** View state that survives the panel being hidden or restored. */
	/** @type {any} */
	const ui = Object.assign({ tab: tabs[0][0], newToday: true, newImportant: false, journalFilter: 'days', ideaSize: 'M', gitFilter: '' }, vscode.getState() || {});
	if (!tabs.some(([id]) => id === ui.tab)) {
		ui.tab = tabs[0][0];
	}
	/** @type {any} */
	let state;
	let notesTimer;
	let planNotesTimer;
	let dragging = false;
	let renderPending = false;

	const save = () => vscode.setState(ui);
	const post = (/** @type {any} */ message) => vscode.postMessage(message);
	const esc = (/** @type {unknown} */ value) => String(value ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

	// ---------- rendering ----------

	function render() {
		// Replacing the slider while it is being dragged would end the drag, so wait until it is released.
		if (dragging) {
			renderPending = true;
			return;
		}

		// Keep what the user is typing: remember the focused field and put it back after the re-render.
		const active = document.activeElement;
		const focused = (active instanceof HTMLInputElement || active instanceof HTMLTextAreaElement) && active.id
			? { id: active.id, value: active.value, start: active.selectionStart, end: active.selectionEnd }
			: undefined;
		const scroll = document.documentElement.scrollTop;

		app.innerHTML = header() + (state ? body() : '<p class="muted">Loading…</p>');

		if (focused) {
			const again = document.getElementById(focused.id);
			if (again instanceof HTMLInputElement || again instanceof HTMLTextAreaElement) {
				again.value = focused.value;
				again.focus();
				if (again.type !== 'range' && again.type !== 'checkbox') {
					try { again.setSelectionRange(focused.start, focused.end); } catch { /* not a text field */ }
				}
			}
		}
		document.documentElement.scrollTop = scroll;
	}

	function header() {
		const s = state || {};
		const openToday = state && state.list ? state.list.tasks.filter((/** @type {any} */ t) => !t.done && t.today).length : 0;
		return `<header>
			<h1>${area === areas.today ? `${esc(s.weekday || '')} ${esc(s.date || '')}` : esc(area.title)}</h1>
			<span class="date">${area === areas.today ? esc(s.week || '') : esc(s.date || '')}</span>
			${area === areas.today ? `<label class="opacity" title="Window opacity">
				<span>Opacity</span>
				<input type="range" id="opacity" min="${s.minOpacity ?? 30}" max="100" step="1" value="${s.opacity ?? 100}">
				<output id="opacityValue">${s.opacity ?? 100}%</output>
			</label>` : ''}
		</header>
		<nav role="tablist">${(tabs.length > 1 ? tabs : []).map(([id, label]) =>
			`<button type="button" role="tab" class="tab${ui.tab === id ? ' active' : ''}" aria-selected="${ui.tab === id}" data-tab="${id}">${label}${id === 'list' && openToday ? ` · ${openToday}` : ''}</button>`).join('')}
			<button type="button" class="tab right" data-action="refresh" title="Reload files and agenda">Refresh</button>
		</nav>
		${s.status ? `<div class="status">${esc(s.status)}</div>` : ''}`;
	}

	function body() {
		if (!state.repoFound) {
			return '<p class="muted">Desk repo not found. Open its folder or set "devdesk.repoRoot".</p>';
		}
		switch (ui.tab) {
			case 'overview': return overviewTab();
			case 'gitOverview': return gitOverviewTab();
			case 'remote': return remoteTab();
			case 'board': return boardTab();
			case 'focus': return focusTab();
			case 'services': return servicesTab();
			case 'standup': return standupTab();
			case 'today': return todayTab();
			case 'list': return listTab();
			case 'journal': return journalTab();
			case 'notes': return notesTab();
			case 'ideas': return ideasTab();
			case 'docs': return docsTab();
			case 'work': return workTab();
			case 'git': return gitTab();
			case 'web': return webTab();
			case 'agents': return agentsTab();
			default: return startTab();
		}
	}

	function skillGrid() {
		return `<div class="grid">${skillButtons.map(([command, label, primary]) =>
			`<button type="button"${primary ? ' class="primary"' : ''} data-command="${command}">${esc(label)}</button>`).join('')}</div>`;
	}

	// ---------- Today overview ----------

	const pill = (/** @type {string} */ text, /** @type {string} */ kind) => `<span class="pill${kind ? ` p-${kind}` : ''}">${esc(text)}</span>`;
	const minutesText = (/** @type {number} */ m) => m >= 60 ? `${Math.floor(m / 60)}h ${String(m % 60).padStart(2, '0')}m` : `${m}m`;

	function focusClock(/** @type {any} */ f) {
		const ms = f.elapsedMs + (f.running && !f.paused ? Date.now() - f.asOf : 0);
		const seconds = Math.max(0, Math.floor(ms / 1000));
		return `${String(Math.floor(seconds / 60)).padStart(2, '0')}:${String(seconds % 60).padStart(2, '0')}`;
	}

	function nextMeeting() {
		const t = state.today;
		const events = (t.agenda && t.agenda.connected ? t.agenda.events : t.morningEvents) || [];
		const now = new Date();
		const clock = `${String(now.getHours()).padStart(2, '0')}:${String(now.getMinutes()).padStart(2, '0')}`;
		const timeOf = (/** @type {any} */ e) => (/(\d{1,2}:\d{2})/.exec(String(e.start || '')) || [])[1];
		const next = events.filter((/** @type {any} */ e) => !(e.isAllDay || e.allDay) && timeOf(e) && timeOf(e).padStart(5, '0') >= clock)
			.sort((/** @type {any} */ a, /** @type {any} */ b) => timeOf(a).padStart(5, '0').localeCompare(timeOf(b).padStart(5, '0')))[0];
		if (next) {
			return `${esc(timeOf(next))} ${esc(next.subject)}${next.location ? ` · ${esc(next.location)}` : ''}${t.agenda && t.agenda.connected ? '' : ' ?'}`;
		}
		return t.agendaLoading ? 'Loading agenda…' : events.length ? 'No more meetings today.' : t.agenda && t.agenda.connected ? 'No meetings today.' : 'No agenda. Connect Microsoft 365 on the Meetings page.';
	}

	function overviewTab() {
		const w = state.work;
		const f = state.focus;
		const tasks = state.list.tasks.filter((/** @type {any} */ t) => !t.done && t.today)
			.sort((/** @type {any} */ a, /** @type {any} */ b) => (Number(b.important) - Number(a.important)) || String(a.created).localeCompare(String(b.created))).slice(0, 3);
		const logged = f.totals.reduce((/** @type {number} */ sum, /** @type {any} */ x) => sum + x.minutes, 0);
		const needs = w.data
			? `${pill(`${(w.data.reviews || []).length} PR reviews`, (w.data.reviews || []).length ? 'warn' : 'ok')} ${pill(`${state.remote.data ? state.remote.data.repos.reduce((/** @type {number} */ sum, /** @type {any} */ r) => sum + r.failed.length, 0) : '?'} failed pipelines`, state.remote.data && state.remote.data.repos.some((/** @type {any} */ r) => r.failed.length) ? 'err' : '')}`
			: `<span class="muted">${w.loading ? 'Loading work…' : w.error ? esc(w.error) : 'Not loaded yet.'}</span>`;
		return `<div class="grid3">
				<div class="card"><b>Next meeting</b><div class="muted">${nextMeeting()}</div>
					<button type="button" class="link" data-command="devdesk.tab.today">Meetings</button></div>
				<div class="card"><b>Needs you</b><div>${needs}</div>
					<button type="button" class="link" data-command="devdesk.tab.work">Work</button></div>
				<div class="card"><b>Focus</b><div class="muted">${f.running ? `<span id="focusClock">${focusClock(f)}</span> ${esc(f.project)}${f.paused ? ' (paused)' : ''} · ` : ''}${minutesText(logged)} logged today</div>
					<button type="button" class="link" data-command="devdesk.tab.focus">Focus and time</button></div>
			</div>
			<div class="grid2">
				<div class="card"><b>Today's top 3</b>
					${tasks.length ? `<ol>${tasks.map((/** @type {any} */ t) => `<li>${t.important ? '★ ' : ''}${esc(t.title)}</li>`).join('')}</ol>` : '<p class="muted">Nothing on today\'s list.</p>'}
					<button type="button" class="link" data-command="devdesk.tab.list">List</button></div>
				<div class="card"><b>Quick start</b><div class="buttons">
					<button type="button" class="primary" data-command="devdesk.skill.planDay">Plan Day</button>
					<button type="button" data-command="devdesk.claude">Claude</button>
					<button type="button" data-command="devdesk.terminal">Terminal</button>
					<button type="button" data-command="devdesk.idea.new">New Idea</button>
					<button type="button" data-command="devdesk.skill.wrapUp">Wrap Up</button></div></div>
			</div>
			<section><h2>Today's plan <button type="button" class="link" data-command="devdesk.openToday">Open</button></h2>
			${state.today.planHtml !== null ? `<div class="doc">${state.today.planHtml}</div>` : '<p class="muted">No plan for today yet. Run Plan Day to create it.</p>'}</section>`;
	}

	// ---------- Git overview ----------

	function gitOverviewTab() {
		const g = state.gitOverview;
		const filters = [['dirty', '● Dirty only'], ['sync', '↑ Ahead / behind'], ['pr', '⚑ Has open PR']];
		const head = `<div class="between">
				<b>${g.rows ? `${g.rows.filter((/** @type {any} */ r) => !r.isWorktree).length} repos · ${g.rows.filter((/** @type {any} */ r) => r.isWorktree).length} worktrees · ${g.rows.filter((/** @type {any} */ r) => r.modified + r.untracked > 0).length} dirty${g.rows.length !== g.total ? ` <span class="muted">(${g.total - g.rows.length} hidden by filters)</span>` : ''}` : 'Git overview'}</b>
				<span class="buttons">
					${filters.map(([id, label]) => `<button type="button" class="chip${g.filters.includes(id) ? ' on' : ''}" data-action="gitFilter" data-text="${id}">${label}</button>`).join('')}
					<button type="button" data-action="gitOverviewRefresh"${g.loading ? ' disabled' : ''}>⟳ Refresh (local)</button>
					<button type="button" data-action="gitFetchAll"${g.rows ? '' : ' disabled'} title="Shows every git fetch command before anything runs">⇣ Fetch all…</button>
				</span></div>`;
		if (!g.rows) {
			return `${head}${g.error ? `<p class="error">${esc(g.error)}</p>` : `<p class="muted">${g.loading ? 'Reading repositories…' : 'Not loaded.'}</p>`}`;
		}
		const act = (/** @type {any} */ r, /** @type {string} */ action, /** @type {string} */ label, /** @type {string} */ title) =>
			`<button type="button" class="icon" data-action="gitRow" data-act="${action}" data-path="${esc(r.path)}" title="${title}">${label}</button>`;
		const row = (/** @type {any} */ r) => {
			if (r.error) {
				return `<tr><td>${r.isWorktree ? '↳ ' : ''}<b>${esc(r.name)}</b></td><td colspan="7" class="error">${esc(r.error)}</td></tr>`;
			}
			const sync = !r.hasUpstream ? pill('local', '') : pill(`↑${r.ahead} ↓${r.behind}`, r.ahead ? 'acc' : '');
			const dirty = r.modified + r.untracked;
			const changes = dirty ? pill([r.modified ? `${r.modified} M` : '', r.untracked ? `${r.untracked} ?` : ''].filter(Boolean).join(' '), 'warn') : pill('clean', 'ok');
			return `<tr>
				<td class="${r.isWorktree ? 'indent' : ''}">${r.isWorktree ? '↳ ' : ''}<button type="button" class="link" data-action="gitRow" data-act="detail" data-path="${esc(r.path)}" title="${esc(r.path)}">${r.isWorktree ? esc(r.name) : `<b>${esc(r.name)}</b>`}</button></td>
				<td>${esc(r.branch)}</td><td>${sync}</td><td>${changes}</td>
				<td class="muted" title="${esc(`${r.commit} ${r.subject}`)}">${esc(r.when)} · ${esc(r.subject.slice(0, 40))}</td>
				<td>${r.pr ? `<button type="button" class="link" data-action="gitRow" data-act="pr" data-path="${esc(r.path)}" title="${esc(r.pr.title)}">${pill(`#${r.pr.id}${r.pr.isDraft ? ' draft' : ''}`, r.pr.isDraft ? 'pur' : 'acc')}</button>` : '<span class="muted">—</span>'}</td>
				<td class="muted" title="Get-WorkSnapshot.ps1 does not return pipeline runs yet">—</td>
				<td class="actions">${act(r, 'pwsh', '▤', 'pwsh terminal here')}${act(r, 'claude', '✦', 'Claude session here')}${act(r, 'window', '↗', 'Open the folder in a new window')}${r.isWorktree
					? act(r, 'worktreeRemove', '🗑', 'Remove this worktree (shows the command first)')
					: act(r, 'fetch', '⇣', 'git fetch (shows the command first)') + act(r, 'worktreeAdd', '+', 'New worktree (shows the command first)')}</td></tr>`;
		};
		return `${head}
			${g.error ? `<p class="error">${esc(g.error)}</p>` : ''}
			<table class="table"><tr><th>Project</th><th>Branch</th><th>Sync</th><th>Changes</th><th>Last commit</th><th>PR</th><th>Pipeline</th><th></th></tr>
			${g.rows.map(row).join('')}</table>
			${g.rows.length ? '' : '<p class="muted">No repositories. They come from the "Local repos" table in context/sources.md and the devdesk.git.extraRepos setting.</p>'}
			<p class="muted">▤ pwsh here · ✦ Claude here · ↗ new window · ⇣ fetch · + new worktree · 🗑 remove worktree. The last three show the exact command and run only on Run. Read in ${(g.tookMs / 1000).toFixed(1)}s, local only (sync is as of the last fetch).</p>`;
	}

	// ---------- Remotes: GitHub and Azure DevOps ----------

	const runPill = (/** @type {any} */ run) => run
		? pill(`${run.result === 'succeeded' ? '✔' : run.result === 'failed' ? '✖' : run.result === 'running' ? '…' : run.result}`, run.result === 'succeeded' ? 'ok' : run.result === 'failed' ? 'err' : 'warn')
		: '<span class="muted">—</span>';

	function remoteRepo(/** @type {any} */ r) {
		const provider = r.info ? (r.info.provider === 'ado' ? 'Azure DevOps' : 'GitHub') : 'no remote';
		const current = r.branches.find((/** @type {any} */ b) => b.current);
		const open = ui.remoteOpen && r.path in ui.remoteOpen ? ui.remoteOpen[r.path] : r.prs.length + r.failed.length > 0;
		const act = (/** @type {string} */ action, /** @type {string} */ label, /** @type {string} */ title, /** @type {string} */ extra) =>
			`<button type="button" data-action="remoteAction" data-act="${action}" data-path="${esc(r.path)}" ${extra} title="${title} (shows the command first)">${label}</button>`;
		const row = (/** @type {any} */ b) => {
			const pr = r.prs.find((/** @type {any} */ p) => p.source === b.name);
			const run = r.runs.find((/** @type {any} */ x) => x.branch === b.name);
			const where = b.remoteOnly ? '<span class="muted">origin only</span>'
				: b.worktree ? `${b.current ? '● ' : ''}<span title="${esc(b.worktree)}">${esc(b.worktree.split(/[\\/]/).slice(-1)[0])}</span>` : '<span class="muted">local</span>';
			const sync = b.remoteOnly ? '' : b.gone ? pill('upstream gone', 'warn') : !b.hasUpstream ? pill('not pushed', '') : pill(`↑${b.ahead} ↓${b.behind}`, b.ahead || b.behind ? 'acc' : '');
			const ref = `data-ref="${esc(b.name)}"`;
			const linked = b.worktree && b.worktree.toLowerCase() !== r.path.toLowerCase();
			return `<tr><td>${b.current ? '<b>' : ''}${esc(b.name)}${b.current ? '</b>' : ''}${b.name === r.defaultBranch ? ' <span class="muted">default</span>' : ''}</td>
				<td>${where}</td><td>${sync}</td><td class="muted">${esc(b.when)}</td>
				<td>${pr ? `<a href="${esc(pr.url)}" title="${esc(pr.title)}">${pill(`#${pr.id}${pr.isDraft ? ' draft' : ''}`, pr.isDraft ? 'pur' : 'acc')}</a>` : '<span class="muted">—</span>'}</td>
				<td>${run ? `<a href="${esc(run.url)}" title="${esc(`${run.name} · ${run.finished}`)}">${runPill(run)}</a>` : runPill(undefined)}</td>
				<td class="actions">${b.worktree ? '' : act('checkout', 'Checkout', 'git switch in the main worktree', ref)}${b.worktree && b.hasUpstream && !b.gone ? act('pull', 'Pull', 'git pull --ff-only', ref) : ''}${b.remoteOnly ? '' : act('push', 'Push', 'git push, never forced', ref)}${!pr && r.info && b.name !== r.defaultBranch ? act('prCreate', 'PR…', 'Create a pull request', ref) : ''}${linked
					? `<button type="button" data-action="gitRow" data-act="worktreeRemove" data-path="${esc(b.worktree)}" title="Remove this worktree (shows the command first)">🗑</button>` : ''}</td></tr>`;
		};
		const prRow = (/** @type {any} */ p) => {
			const id = `data-id="${esc(p.id)}"`;
			const vote = p.myVote >= 10 ? 'approved' : p.myVote >= 5 ? 'approved with suggestions' : p.myVote <= -10 ? 'rejected' : p.myVote <= -5 ? 'waiting for author' : '';
			return `<li>${pill(`#${p.id}${p.isDraft ? ' draft' : ''}`, p.isDraft ? 'pur' : 'acc')}${p.mine ? pill('mine', '') : p.reviewing ? pill('review', 'warn') : ''}
				<a class="grow" href="${esc(p.url)}">${esc(p.title)}</a>
				<span class="muted">${esc(p.author)} · ${esc(p.source)} → ${esc(p.target)} · ${esc(p.created)}${vote ? ` · ${vote}` : ''}${p.approvals ? ` · ${esc(p.approvals)} ✓` : ''}</span>
				${runPill(r.runs.find((/** @type {any} */ x) => x.branch === p.source))}
				<button type="button" data-action="remoteReview" data-path="${esc(r.path)}" ${id} title="Claude terminal with the pr-queue skill (read-only review)">Review ✦</button>
				${act('prVote', 'Vote…', 'Approve, wait for author, reject', id)}${act('prComment', 'Comment…', 'Post a comment', id)}</li>`;
		};
		const runRow = (/** @type {any} */ x) => `<li>${runPill(x)}<a class="grow" href="${esc(x.url)}">${esc(x.name)}</a>
			<span class="muted">${esc(x.branch)} · ${esc(x.finished)}</span>${act('runRerun', 'Re-run…', 'Queue this pipeline again on the same branch', `data-id="${esc(x.id)}"`)}</li>`;
		const rowAct = (/** @type {string} */ action, /** @type {string} */ label, /** @type {string} */ title) =>
			`<button type="button" data-action="gitRow" data-act="${action}" data-path="${esc(r.path)}" title="${title}">${label}</button>`;
		return `<details class="repo" data-repo="${esc(r.path)}"${open ? ' open' : ''}>
			<summary><b>${esc(r.name)}</b> ${pill(provider, r.info ? 'acc' : '')} <span class="muted">${current ? esc(current.name) : ''}</span>
				<span class="right">${r.prs.length ? pill(`${r.prs.length} PR`, 'acc') : ''} ${r.failed.length ? pill(`${r.failed.length} failed`, 'err') : ''} <span class="muted">${r.branches.length} branches</span></span></summary>
			${r.error ? `<p class="error">${esc(r.error)}</p>` : ''}
			<div class="buttons">${rowAct('fetch', '⇣ Fetch…', 'git fetch --all --prune (shows the command first)')}${rowAct('worktreeAdd', '+ Worktree…', 'New worktree (shows the command first)')}
				${rowAct('pwsh', '▤ pwsh', 'pwsh terminal here')}${rowAct('claude', '✦ Claude', 'Claude session here')}${rowAct('window', '↗ Window', 'Open the folder in a new window')}
				${r.info ? `<a href="${esc(r.info.web)}">Open in ${provider}</a>` : ''}</div>
			<table class="table"><tr><th>Branch</th><th>Where</th><th>Sync</th><th>Last commit</th><th>PR</th><th>Pipeline</th><th></th></tr>${r.branches.map(row).join('')}</table>
			${r.prs.length ? `<h2>Pull requests <span class="muted">${r.prs.length}</span></h2><ul class="rows">${r.prs.map(prRow).join('')}</ul>` : ''}
			${r.runs.length ? `<h2>Pipeline runs <span class="muted">latest ${Math.min(8, r.runs.length)}</span></h2><ul class="rows">${r.runs.slice(0, 8).map(runRow).join('')}</ul>` : ''}
		</details>`;
	}

	function remoteTab() {
		const m = state.remote;
		const d = m.data;
		const hasGitHub = d && d.repos.some((/** @type {any} */ r) => r.info && r.info.provider === 'github');
		const count = (/** @type {(r: any) => number} */ f) => d.repos.reduce((/** @type {number} */ sum, /** @type {any} */ r) => sum + f(r), 0);
		const head = `<div class="between"><b>${d ? `${d.repos.length} repos · ${count(r => r.prs.length)} open PRs · ${count(r => r.failed.length)} failed pipelines` : 'GitHub and Azure DevOps'}</b>
			<span class="buttons">${d ? `<span class="muted">read ${esc(d.loadedAt)}</span>` : ''}
				${hasGitHub || !d ? `<button type="button" data-action="githubConnect" data-flag="${m.githubEnabled ? 'false' : 'true'}" title="Uses the sign-in git already has for each GitHub remote (Git Credential Manager). The token stays in memory and goes only to api.github.com.">${m.githubEnabled ? 'Disconnect GitHub' : 'Connect GitHub'}</button>` : ''}
				<button type="button" data-action="remoteRefresh"${m.loading ? ' disabled' : ''}>${m.loading ? 'Reading…' : '⟳ Refresh'}</button></span></div>`;
		if (!d) {
			return `${head}${m.error ? `<p class="error">${esc(m.error)}</p>` : `<p class="muted">${m.loading ? 'Reading branches, pull requests and pipeline runs…' : 'Not loaded.'}</p>`}`;
		}
		return `${head}
			${m.error ? `<p class="error">${esc(m.error)}</p>` : ''}
			${d.errors.map((/** @type {string} */ e) => `<p class="error">${esc(e)}</p>`).join('')}
			${d.errors.some((/** @type {string} */ e) => /az login/.test(e)) ? '<p><button type="button" data-action="azLogin">Sign in to Azure (az login)</button> <span class="muted">Opens a sign-in terminal. Refresh afterwards.</span></p>' : ''}
			${hasGitHub && !m.githubEnabled ? '<p class="muted">GitHub pull requests and workflow runs are not loaded. Connect GitHub to read them with the sign-in git already has for these repos.</p>' : ''}
			${d.repos.map(remoteRepo).join('')}
			<p class="muted">Reading is automatic and changes nothing. Checkout, Pull, Push, PR…, Vote…, Comment…, Re-run…, Fetch… and worktree actions each show the exact command or request and run only when you choose Run. Nothing here force-pushes, merges, deletes a branch or completes a PR.</p>`;
	}

	// ---------- Plan board ----------

	function boardTab() {
		const p = state.plan;
		const d = p.detail;
		/** @type {Record<string, string>} */
		const accent = { inbox: '', shaping: 'warn', brief: 'pur', backlog: 'acc', active: 'ok' };
		const board = `<div class="kan">${stages.map(([stage, label]) => {
			const cards = p.cards.filter((/** @type {any} */ c) => c.stage === stage);
			return `<div class="col" data-stage="${stage}"><h6>${label} · ${cards.length}</h6>
				${cards.map((/** @type {any} */ c) => `<div class="k k-${accent[stage]}${d && d.id === c.id ? ' on' : ''}" draggable="true" data-card="${esc(c.id)}" title="Drag to the next column">
					<b>${esc(c.title)}</b>${c.detail ? `<br><span class="muted">${esc(c.detail)}</span>` : ''}</div>`).join('')
				|| `<div class="muted small">${stage === 'backlog' ? 'Drop a brief here to run devops-project-planner' : stage === 'brief' ? 'Drop a shaping idea here to run next-project' : stage === 'shaping' ? 'Drop an inbox idea here to give it a folder' : ''}</div>`}</div>`;
		}).join('')}</div>`;
		const top = `<div class="between"><span class="muted">Drag a card one column to the right to move it on. Stages follow the files in projects/.</span>
			<button type="button" data-command="devdesk.idea.new">+ New idea</button></div>`;
		if (!d) {
			return `${top}${board}<p class="muted">Click a card with a folder (Shaping or later) to add images and notes and to digest them.</p>`;
		}
		return `${top}${board}
			<h2>${esc(d.title)} <span class="muted">${esc(d.stage)} · projects/${esc(d.id)}/</span> <button type="button" class="link" data-action="planOpen" data-id="${esc(d.id)}">Open</button></h2>
			<div class="grid2">
				<div class="card"><b>Images and notes</b>
					<div class="thumbs">${d.images.map((/** @type {any} */ i) => `<div class="thumb" title="${esc(i.name)}">${i.uri ? `<img src="${esc(i.uri)}" alt="${esc(i.name)}">` : esc(i.name)}</div>`).join('')}
						<div class="drop" id="imageDrop">Drop or paste image<br>(Ctrl+V)</div></div>
					<textarea id="planNotes" data-id="${esc(d.id)}" rows="5" spellcheck="false" placeholder="Notes. Saved to notes.md automatically.">${esc(d.notes)}</textarea>
					<div class="buttons">
						<button type="button" class="primary" data-action="planDigest" data-id="${esc(d.id)}" title="Runs claude -p in a terminal and writes digest.md">✦ Digest with LLM</button>
						<button type="button" data-action="planNext" data-id="${esc(d.id)}">Suggest next steps</button>
						<button type="button" data-action="planBrief" data-id="${esc(d.id)}">→ Write brief (next-project)</button></div>
				</div>
				<div class="card"><b>Digest</b> ${d.digestHtml !== null ? `${pill('ready', 'ok')} <span class="muted">digest.md</span>` : pill('none yet', '')}
					${d.digestHtml !== null ? `<div class="doc digest">${d.digestHtml}</div>
					<div class="buttons">
						<button type="button" data-action="planBrief" data-id="${esc(d.id)}">Accept → Brief</button>
						<button type="button" data-action="planAddTasks" data-id="${esc(d.id)}">Add tasks to List</button>
						<button type="button" data-action="planDigest" data-id="${esc(d.id)}">Regenerate</button></div>`
				: '<p class="muted">Add images or notes, then run Digest with LLM. The result has: What I see, Extracted text, Ideas and tasks, Open questions, Suggested next step.</p>'}
				</div>
			</div>`;
	}

	// ---------- Tools: Focus, Services, Standup ----------

	function focusTab() {
		const f = state.focus;
		const total = f.totals.reduce((/** @type {number} */ sum, /** @type {any} */ x) => sum + x.minutes, 0);
		const timer = f.running
			? `<div class="clock" id="focusClock">${focusClock(f)}</div>
				<div class="muted">Project: ${esc(f.project)}${f.task ? ` · Task: ${esc(f.task)}` : ''}${f.paused ? ' · paused' : ''}</div>
				<div class="buttons"><button type="button" class="primary" data-action="focusPause">${f.paused ? 'Resume' : 'Pause'}</button>
					<button type="button" data-action="focusStop" title="Adds one line under ## Log in today's journal file">Stop + log</button></div>`
			: `<div class="clock muted">00:00</div>
				<div class="inline wrap"><input type="text" id="focusProject" list="focusProjects" placeholder="Project" value="${esc(ui.focusProject || '')}">
					<datalist id="focusProjects">${f.projects.map((/** @type {string} */ p) => `<option value="${esc(p)}">`).join('')}</datalist>
					<input type="text" id="focusTask" class="grow" placeholder="Task">
					<button type="button" class="primary" data-action="focusStart">Start</button></div>`;
		return `<div class="grid2">
				<div class="card"><b>Focus and time</b>${timer}</div>
				<div class="card"><b>Today</b> <span class="muted">${minutesText(total)} logged</span>
					${f.totals.length ? `<ul class="rows">${f.totals.map((/** @type {any} */ x) => `<li><span class="grow">${esc(x.project)}</span><span class="muted">${minutesText(x.minutes)}</span></li>`).join('')}</ul>` : '<p class="muted">Nothing logged yet today.</p>'}
					<button type="button" class="link" data-action="journalOpenToday">Open today's file</button></div>
			</div>
			<p class="muted">Stop + log writes one line under "## Log" in journal/daily/${esc(state.date)}.md: <code>- 09:10–09:52 focus · project · task · 42m</code>. The Journal section is never touched.</p>`;
	}

	function servicesTab() {
		const s = state.services;
		const head = `<div class="between"><b>Services and ports</b><span class="buttons">
			<button type="button" data-action="servicesRefresh"${s.loading ? ' disabled' : ''}>⟳ Refresh</button>
			<button type="button" data-action="servicesConfigure">Configure…</button></span></div>`;
		if (!s.rows) {
			return `${head}<p class="muted">Checking ports…</p>`;
		}
		if (!s.rows.length) {
			return `${head}<p class="muted">No services yet. Add them to the <code>devdesk.services</code> setting: name, cwd, start (a PowerShell command), port and an optional healthUrl.</p>`;
		}
		return `${head}<table class="table">${s.rows.map((/** @type {any} */ r) => `<tr>
			<td><span class="dot ${r.up ? 'up' : 'down'}"></span> ${esc(r.name)}</td><td class="muted">:${esc(r.port)}</td>
			<td>${r.up ? pill('up', 'ok') : pill('down', 'err')} ${r.health === undefined ? '' : pill(r.health ? `health ${r.health}` : 'health: no answer', r.health >= 200 && r.health < 400 ? 'ok' : 'warn')}</td>
			<td class="actions">${r.startedHere
				? `<button type="button" data-action="serviceLogs" data-text="${esc(r.name)}">Logs</button><button type="button" data-action="serviceStop" data-text="${esc(r.name)}">Stop</button>`
				: r.up ? '<span class="muted">not started here</span>' : `<button type="button" data-action="serviceStart" data-text="${esc(r.name)}">Start</button>`}</td></tr>`).join('')}</table>
			<p class="muted">Start runs the configured command in a "script" terminal; Stop closes that terminal. A service started elsewhere can only be watched.</p>`;
	}

	function standupTab() {
		const s = state.standup;
		return `<div class="card"><b>Standup</b> <span class="muted">from the journal, your commits and open PRs</span>
				${s.error ? `<p class="error">${esc(s.error)}</p>` : ''}
				${s.text ? `<pre class="message">${esc(s.text)}</pre>` : `<p class="muted">${s.loading ? 'Claude is writing your standup…' : 'Nothing generated yet.'}</p>`}
				<div class="buttons">${s.text ? '<button type="button" class="primary" data-action="standupCopy">Copy</button>' : ''}
					<button type="button"${s.text ? '' : ' class="primary"'} data-action="standupGenerate"${s.loading ? ' disabled' : ''}>${s.loading ? 'Working…' : s.text ? 'Regenerate ✦' : 'Generate ✦'}</button></div>
			</div>
			<p class="muted">One headless Claude call (claude -p), only when you click. It gets yesterday's and today's journal files, your commit subjects since yesterday and the PR list from Work. Anything inferred is marked "?". Check it before you paste.</p>`;
	}

	function startTab() {
		return `${skillGrid()}
		<div class="doc">${state.startHtml ?? '<p class="muted">START.md was not found.</p>'}</div>
		<h2>Extensions <button type="button" class="link" data-action="defaultExtensions">Install default extensions…</button></h2>
		<p class="muted">Recommended. Opening one shows its page; installing is up to you.</p>
		<ul class="rows">${(state.recommended || []).map((/** @type {any} */ r) => `<li>
			<button type="button" class="link grow left" data-action="extensionOpen" data-id="${esc(r.id)}">${esc(r.label)} <span class="muted">${esc(r.id)}</span></button>
			<span class="muted">${r.installed ? 'installed' : esc(r.note || '')}</span></li>`).join('')}</ul>
		<footer>
			<label><input type="checkbox" id="showAtLaunch"${state.showAtLaunch ? ' checked' : ''}> Show at launch</label>
			<button type="button" data-open="START.md">Edit START.md</button>
		</footer>`;
	}

	function eventRow(/** @type {any} */ e) {
		const allDay = e.isAllDay || e.allDay;
		const time = allDay ? 'all day' : `${esc(e.start)}${e.end ? `–${esc(e.end)}` : ''}`;
		return `<li><span class="time">${time}</span><span class="grow">${esc(e.subject)}${e.location ? ` <span class="muted">· ${esc(e.location)}</span>` : ''}</span>
			${e.joinUrl ? `<a href="${esc(e.joinUrl)}">Join</a>` : ''}</li>`;
	}

	function todayTab() {
		const t = state.today;
		const a = t.agenda;
		let agenda;
		if (a && a.connected) {
			const events = a.events || [];
			const focus = (a.tasks || []).filter((/** @type {any} */ x) => x.bucket === 'overdue' || x.bucket === 'today' || x.importance === 'high').slice(0, 12);
			const free = typeof a.freeMinutes === 'number' ? ` · ${Math.floor(a.freeMinutes / 60)}h ${a.freeMinutes % 60}m free` : '';
			agenda = `<h2>Agenda <span class="muted">${events.length} meeting(s)${free}${a.account ? ` · ${esc(a.account)}` : ''}</span></h2>
				${events.length ? `<ul class="rows">${events.map(eventRow).join('')}</ul>` : '<p class="muted">No meetings today.</p>'}
				<h2>To Do <span class="muted">${focus.length}</span></h2>
				${focus.length ? `<ul class="rows">${focus.map((/** @type {any} */ x) => `<li>
					<input type="checkbox" data-action="todoComplete" data-id="${esc(x.id)}" data-list="${esc(x.listId)}" aria-label="Complete ${esc(x.title)}">
					<span class="grow">${x.importance === 'high' ? '★ ' : ''}${esc(x.title)}</span>
					<span class="muted">${esc(x.bucket === 'overdue' ? 'overdue' : x.listName || '')}</span></li>`).join('')}</ul>` : '<p class="muted">Nothing due today.</p>'}
				<input type="text" id="todoAdd" class="wide" data-enter="todoAdd" placeholder="Add a To Do task due today, then Enter">
				${(a.errors || []).map((/** @type {string} */ e) => `<p class="error">${esc(e)}</p>`).join('')}`;
		} else {
			const scanned = t.morningEvents;
			agenda = `<h2>Agenda</h2>
				${t.agendaLoading ? '<p class="muted">Loading agenda…</p>' : ''}
				${t.agendaError ? `<p class="error">Agenda failed: ${esc(t.agendaError)}</p>` : ''}
				${a && !a.connected ? '<p class="muted">Microsoft 365 is not connected.</p>' : ''}
				${scanned ? `<p class="muted">From this morning's scan. Double-check times.</p>
					${scanned.length ? `<ul class="rows">${scanned.map(eventRow).join('')}</ul>` : '<p class="muted">The scan found no meetings.</p>'}` : ''}
				<p><button type="button" data-command="devdesk.connectM365">Connect Microsoft 365</button></p>`;
		}
		return `${skillGrid()}
			<section>${agenda}</section>
			<section><h2>Today's plan <button type="button" class="link" data-command="devdesk.openToday">Open</button></h2>
			${t.planHtml !== null ? `<div class="doc">${t.planHtml}</div>` : '<p class="muted">No plan for today yet. Run Plan Day to create it.</p>'}</section>`;
	}

	function taskRow(/** @type {any} */ t) {
		return `<li class="${t.done ? 'done' : ''}">
			<input type="checkbox" data-action="taskToggleDone" data-id="${esc(t.id)}"${t.done ? ' checked' : ''} aria-label="Done: ${esc(t.title)}">
			<span class="grow">${esc(t.title)}${t.todoId ? ' <span class="muted" title="Also in Microsoft To Do">· To Do</span>' : ''}${t.source === 'todo-scan' ? ' <span class="muted">· from To Do</span>' : ''}</span>
			<button type="button" class="icon${t.today ? ' on' : ''}" data-action="taskToggleToday" data-id="${esc(t.id)}" title="${t.today ? 'Move to Later' : 'Move to Today'}">☀</button>
			<button type="button" class="icon${t.important ? ' on star' : ''}" data-action="taskToggleImportant" data-id="${esc(t.id)}" title="Important">★</button>
			<button type="button" class="icon" data-action="taskDelete" data-id="${esc(t.id)}" title="Delete">✕</button>
		</li>`;
	}

	function listTab() {
		const l = state.list;
		if (l.error) {
			return `<p class="error">${esc(l.error)}</p>`;
		}
		const byImportance = (/** @type {any} */ a, /** @type {any} */ b) => (Number(b.important) - Number(a.important)) || String(a.created).localeCompare(String(b.created));
		const today = l.tasks.filter((/** @type {any} */ t) => !t.done && t.today).sort(byImportance);
		const later = l.tasks.filter((/** @type {any} */ t) => !t.done && !t.today).sort(byImportance);
		const allDone = l.tasks.filter((/** @type {any} */ t) => t.done);
		const done = allDone.slice().sort((/** @type {any} */ a, /** @type {any} */ b) => String(b.doneAt).localeCompare(String(a.doneAt))).slice(0, 25);
		const group = (/** @type {string} */ title, /** @type {any[]} */ items, /** @type {number} */ count, /** @type {string} */ extra) =>
			`<h2>${title} <span class="muted">${count}</span>${extra}</h2>${items.length ? `<ul class="rows">${items.map(taskRow).join('')}</ul>` : '<p class="muted">Nothing here.</p>'}`;
		return `<div class="inline">
				<input type="text" id="taskAdd" class="grow" data-enter="taskAdd" placeholder="New task, then Enter">
				<button type="button" class="icon${ui.newToday ? ' on' : ''}" data-ui="newToday" title="${ui.newToday ? 'New tasks go to Today (click for Later)' : 'New tasks go to Later (click for Today)'}">☀</button>
				<button type="button" class="icon${ui.newImportant ? ' on star' : ''}" data-ui="newImportant" title="Important">★</button>
			</div>
			${group('Today', today, today.length, ' <button type="button" class="link" data-action="tasksSyncTodo" title="Send open Today tasks to Microsoft To Do">→ To Do</button>')}
			${group('Later', later, later.length, '')}
			${group('Done', done, allDone.length, allDone.length ? ' <button type="button" class="link" data-action="tasksClearDone">Clear</button>' : '')}
			<h2>Notes <span class="muted">saved automatically</span></h2>
			<textarea id="notesPad" rows="8" spellcheck="false">${esc(l.notes)}</textarea>`;
	}

	function fileRows(/** @type {any[]} */ items, /** @type {string} */ empty) {
		return items.length
			? `<ul class="rows">${items.map(i => `<li><button type="button" class="link grow left" data-open="${esc(i.path)}">${esc(i.label)}</button>${i.detail ? `<span class="muted">${esc(i.detail)}</span>` : ''}</li>`).join('')}</ul>`
			: `<p class="muted">${empty}</p>`;
	}

	function journalTab() {
		const j = state.journal;
		const filters = [['days', 'Days'], ['weeks', 'Weeks'], ['summaries', 'Summaries']];
		const busy = j.busy ? ' disabled' : '';
		return `<input type="text" id="journalAdd" class="wide" data-enter="journalAdd" placeholder="What's happening? Enter adds a timestamped line to today's journal">
			<div class="inline wrap">
				<button type="button" data-action="journalOpenToday">Open Today</button>
				<span class="muted">Summarise:</span>
				${[['day', 'Today'], ['week', 'Week'], ['last7', '7 Days'], ['month', 'Month']].map(([range, label]) =>
			`<button type="button" data-action="journalSummary" data-range="${range}"${busy}>${label}</button>`).join('')}
			</div>
			<input type="text" id="journalAsk" class="wide" data-enter="journalAsk" placeholder="Ask your journal… then Enter"${busy}>
			<div class="inline">${filters.map(([id, label]) =>
			`<button type="button" class="tab${ui.journalFilter === id ? ' active' : ''}" data-ui-set="journalFilter" data-value="${id}">${label}</button>`).join('')}</div>
			${fileRows(j[ui.journalFilter] || [], 'Nothing here yet.')}`;
	}

	function notesTab() {
		return `<input type="text" id="noteCreate" class="wide" data-enter="noteCreate" placeholder="New note name, then Enter">
			${fileRows(state.notes, 'No notes yet.')}`;
	}

	function ideasTab() {
		return `<div class="inline">
				<input type="text" id="ideaAdd" class="grow" data-enter="ideaAdd" placeholder="New idea, then Enter">
				${['S', 'M', 'L'].map(size => `<button type="button" class="icon${ui.ideaSize === size ? ' on' : ''}" data-ui-set="ideaSize" data-value="${size}" title="Size ${size}">${size}</button>`).join('')}
			</div>
			${state.ideas.length ? `<ul class="rows">${state.ideas.map((/** @type {string} */ idea) =>
			`<li><span class="grow">${esc(idea)}</span><button type="button" class="icon" data-action="ideaBrief" data-text="${esc(idea)}" title="Write a brief with Claude">▸</button></li>`).join('')}</ul>` : '<p class="muted">No ideas yet.</p>'}
			<p><button type="button" class="link" data-open="projects/_ideas.md">Open the idea inbox</button></p>`;
	}

	function docsTab() {
		return state.docs.map((/** @type {any} */ section) => `<h2>${esc(section.title)} <span class="muted">${section.items.length}</span></h2>${fileRows(section.items, 'None.')}`).join('');
	}

	// ---------- Work ----------

	function pipelinesCard() {
		const m = state.remote;
		if (!m.data) {
			return `<h2>Pipelines <span class="muted">?</span></h2><p class="muted">${m.loading ? 'Reading pipeline runs…' : m.error ? esc(m.error) : 'Not loaded.'}</p>`;
		}
		const failed = m.data.repos.flatMap((/** @type {any} */ r) => r.failed.map((/** @type {any} */ x) => ({ ...x, repo: r.name })));
		return `<h2>Failed pipelines <span class="muted">${failed.length}</span> <button type="button" class="link" data-command="devdesk.tab.remote">Remotes</button></h2>
			${failed.length ? `<ul class="rows">${failed.map((/** @type {any} */ x) => `<li>${pill('✖', 'err')}<a class="grow" href="${esc(x.url)}">${esc(x.name)}</a>
				<span class="muted">${esc(x.repo)} · ${esc(x.branch)} · ${esc(x.finished)}</span>
				<button type="button" data-action="workWhy" data-id="${esc(x.id)}" title="Claude terminal that looks for the failure cause (read-only)">Why? ✦</button></li>`).join('')}</ul>`
				: '<p class="muted">No pipeline whose latest run failed.</p>'}
			${m.githubEnabled ? '' : '<p class="muted">GitHub workflow runs are not included until GitHub is connected on the Remotes page.</p>'}`;
	}

	function workTab() {
		const w = state.work;
		const d = w.data;
		const refresh = `<button type="button" class="link" data-action="workRefresh"${w.loading ? ' disabled' : ''}>${w.loading ? 'Loading…' : 'Refresh'}</button>`;
		if (!d) {
			return `<h2>Azure DevOps ${refresh}</h2>${w.error ? `<p class="error">${esc(w.error)}</p>` : '<p class="muted">Loading work items and pull requests…</p>'}`;
		}
		const voteText = (/** @type {number} */ v) => v >= 10 ? 'approved' : v >= 5 ? 'approved with suggestions' : v <= -10 ? 'rejected' : v <= -5 ? 'waiting for author' : 'no vote';
		const pr = (/** @type {any} */ p) => `<li><a class="grow" href="${esc(p.url)}">${p.isDraft ? '[draft] ' : ''}${esc(p.title)}</a>
			<span class="muted">${esc(p.repo)} · ${esc(p.author)} · ${esc(p.ageDays)}d · ${esc(voteText(Number(p.myVote) || 0))}${p.approvals ? ` · ${esc(p.approvals)} ✓` : ''}</span></li>`;
		const item = (/** @type {any} */ i) => `<li><span class="time">${esc(i.type)} ${esc(i.id)}</span><a class="grow" href="${esc(i.url)}">${esc(i.title)}</a>
			<span class="muted">${esc(i.state)} · ${esc(i.project)}</span>
			<button type="button" data-action="workItemState" data-id="${esc(i.id)}" title="Change the state in Azure DevOps (shows the command first)">State…</button></li>`;
		const section = (/** @type {string} */ title, /** @type {any[]} */ rows, /** @type {(x: any) => string} */ row, /** @type {string} */ empty) =>
			`<h2>${title} <span class="muted">${rows.length}</span></h2>${rows.length ? `<ul class="rows">${rows.map(row).join('')}</ul>` : `<p class="muted">${empty}</p>`}`;
		const review = (/** @type {any} */ p) => `<li>${pill(`PR #${p.id}`, 'acc')}<a class="grow" href="${esc(p.url)}">${p.isDraft ? '[draft] ' : ''}${esc(p.title)}</a>
			<span class="muted">${esc(p.repo)} · ${esc(p.ageDays)}d</span>
			<button type="button" data-action="workReview" data-id="${esc(p.id)}" title="Opens a Claude terminal with the pr-queue skill for this PR">Review ✦</button></li>`;
		const card = (/** @type {string} */ content) => `<div class="card">${content}</div>`;
		return `<p class="muted">${esc(d.org || '')}${d.me ? ` · ${esc(d.me)}` : ''} ${refresh}</p>
			${w.error ? `<p class="error">${esc(w.error)}</p>` : ''}
			${(d.errors || []).map((/** @type {string} */ e) => `<p class="error">${esc(e)}</p>`).join('')}
			<div class="grid2">
				${card(section('Needs me', d.reviews || [], review, 'Nothing waiting on you.'))}
				${card(section('My PRs', d.mine || [], pr, 'No open PRs.'))}
				${card(pipelinesCard())}
				${card(section('Work items', d.workItems || [], item, 'No work items.'))}
			</div>`;
	}

	// ---------- Git ----------

	function gitTab() {
		const g = state.git;
		const d = g.data;
		const name = (/** @type {string} */ p) => p.split(/[\\/]/).slice(-2).join('/');
		const picker = `<div class="inline wrap">
				<select id="gitRepo" class="grow">${g.repos.includes(g.folder) || !g.folder ? '' : `<option value="${esc(g.folder)}" selected>${esc(name(g.folder))}</option>`}
					${g.repos.map((/** @type {string} */ r) => `<option value="${esc(r)}"${r === g.folder ? ' selected' : ''}>${esc(name(r))}</option>`).join('')}</select>
				<button type="button" data-action="gitRefresh"${g.loading ? ' disabled' : ''}>Refresh</button>
				<button type="button" data-action="gitFetch" title="git fetch --all --prune"${d ? '' : ' disabled'}>Fetch</button>
				<button type="button" data-action="gitTerminal"${d ? '' : ' disabled'}>Terminal</button>
				<button type="button" data-action="gitOpenFolder"${d ? '' : ' disabled'}>Folder</button>
			</div>`;
		if (!d) {
			return `${picker}${g.error ? `<p class="error">${esc(g.error)}</p>` : `<p class="muted">${g.loading ? 'Reading repository…' : 'Pick a repository.'}</p>`}`;
		}

		if (g.detail) {
			const c = g.detail;
			return `${picker}
				<p><button type="button" class="link" data-action="gitDetailClose">← Back</button> <span class="muted">${esc(c.header)}</span></p>
				<pre class="message">${esc(c.message)}</pre>
				<h2>Files <span class="muted">${c.files.length}</span></h2>
				<ul class="rows">${c.files.map((/** @type {any} */ f) => `<li>
					<button type="button" class="link grow left" data-action="gitDiff" data-path="${esc(f.path)}" data-id="${esc(c.hash)}">${esc(f.path)}</button>
					<span class="added">+${esc(f.added)}</span><span class="deleted">−${esc(f.deleted)}</span>
					<button type="button" class="icon" data-action="gitCommits" data-path="${esc(f.path)}" title="File history">⏱</button>
					<button type="button" class="icon" data-action="gitBlame" data-path="${esc(f.path)}" data-id="${esc(c.hash)}" title="Blame at this commit">☰</button>
				</li>`).join('')}</ul>`;
		}

		const filter = ui.gitFilter.trim().toLowerCase();
		const commits = (filter
			? d.commits.filter((/** @type {any} */ c) => `${c.subject} ${c.author} ${c.hash} ${c.refs}`.toLowerCase().includes(filter))
			: d.commits).slice(0, 200);
		const scope = [d.commitsRef, d.commitsPath].filter(Boolean).join(' · ');
		return `${picker}
			<p><strong>${esc(d.head)}</strong> <span class="muted">${esc(d.top)}</span></p>
			<h2>Changes <span class="muted">${d.changes.length}</span></h2>
			${d.changes.length ? `<ul class="rows">${d.changes.map((/** @type {any} */ c) => `<li><span class="time short">${esc(c.status)}</span>
				<button type="button" class="link grow left" data-action="gitDiff" data-path="${esc(c.path)}" data-status="${esc(c.status)}">${esc(c.path)}</button></li>`).join('')}</ul>` : '<p class="muted">Working tree is clean.</p>'}
			<h2>Worktrees <span class="muted">${d.worktrees.length}</span></h2>
			<ul class="rows">${d.worktrees.map((/** @type {any} */ w) => `<li>
				<button type="button" class="link grow left" data-action="gitSelectPath" data-path="${esc(w.path)}">${w.current ? '● ' : ''}${esc(w.path)}</button>
				<span class="muted">${esc(w.branch)}</span>
				${w.main ? '' : `<button type="button" class="icon" data-action="gitWorktreeRemove" data-path="${esc(w.path)}" title="Remove this worktree (asks first)">✕</button>`}</li>`).join('')}</ul>
			<input type="text" id="gitWorktreeAdd" class="wide" data-enter="gitWorktreeAdd" placeholder="Branch name for a new worktree, then Enter (asks first)">
			<h2>Branches <span class="muted">${d.branches.length}</span></h2>
			<ul class="rows">${d.branches.map((/** @type {any} */ b) => `<li>
				<button type="button" class="link grow left" data-action="gitCommits" data-ref="${esc(b.name)}">${b.current ? '● ' : ''}${esc(b.name)}</button>
				<span class="muted">${esc(b.when)}</span></li>`).join('')}</ul>
			<h2>Commits <span class="muted">${commits.length}${scope ? ` · ${esc(scope)}` : ''}</span>${scope ? ' <button type="button" class="link" data-action="gitCommits">Show all</button>' : ''}</h2>
			<input type="text" id="gitFilter" class="wide" data-live="gitFilter" value="${esc(ui.gitFilter)}" placeholder="Filter by subject, author, hash or ref">
			${commits.length ? `<ul class="rows">${commits.map((/** @type {any} */ c) => `<li>
				<span class="time short">${esc(c.short)}</span>
				<button type="button" class="link grow left" data-action="gitDetail" data-id="${esc(c.hash)}">${esc(c.subject)}${c.refs ? ` <span class="refs">${esc(c.refs)}</span>` : ''}</button>
				<span class="muted">${esc(c.author)} · ${esc(c.when)}</span></li>`).join('')}</ul>` : '<p class="muted">No commits.</p>'}`;
	}

	// ---------- Web ----------

	function webTab() {
		return `<input type="text" id="webOpen" class="wide" data-enter="webOpen" placeholder="URL, domain or search, then Enter (opens in a browser tab here)">
			<input type="text" id="bookmarkAdd" class="wide" data-enter="bookmarkAdd" placeholder="Add a bookmark: URL or domain, then Enter">
			<h2>Bookmarks <span class="muted">${state.web.bookmarks.length}</span></h2>
			<ul class="rows">${state.web.bookmarks.map((/** @type {any} */ b) => `<li>
				<button type="button" class="link grow left" data-action="webOpen" data-text="${esc(b.url)}">${esc(b.title)} <span class="muted">${esc(b.url)}</span></button>
				<button type="button" class="icon" data-action="webOpen" data-text="${esc(b.url)}" data-flag="true" title="Open in your default browser">↗</button>
				<button type="button" class="icon" data-action="bookmarkRemove" data-href="${esc(b.url)}" title="Remove bookmark">✕</button></li>`).join('')}</ul>`;
	}

	// ---------- Agents ----------

	const tok = (/** @type {number} */ n) => n >= 1e9 ? `${+(n / 1e9).toFixed(2)}B` : n >= 1e6 ? `${+(n / 1e6).toFixed(1)}M` : n >= 1e3 ? `${+(n / 1e3).toFixed(1)}k` : String(n);

	function breakdownTip(/** @type {any} */ b) {
		const n = (/** @type {number} */ v) => v.toLocaleString('en-US');
		return `input ${n(b.input)}\ncache write ${n(b.cacheWrite)}\ncache read ${n(b.cacheRead)}\noutput ${n(b.output)}\ntotal ${n(b.total)}`;
	}

	function barRows(/** @type {any[]} */ rows) {
		const max = Math.max(1, ...rows.map(r => r.breakdown.total));
		return `<ul class="rows bars">${rows.map(r => `<li title="${esc(breakdownTip(r.breakdown))}">
			<span class="barlabel">${esc(r.label)}${r.sub ? ` <span class="muted">${esc(r.sub)}</span>` : ''}</span>
			<span class="bar"><span class="main" style="width:${(100 * r.main / max).toFixed(2)}%"></span><span class="sub" style="width:${(100 * r.subagent / max).toFixed(2)}%"></span></span>
			<span class="barvalue">${tok(r.breakdown.total)} <span class="muted">${tok(r.breakdown.output)} out</span></span></li>`).join('')}</ul>`;
	}

	function agentsTab() {
		const a = state.agents;
		const ranges = [[1, 'Today'], [7, '7 Days'], [30, '30 Days'], [0, 'All']];
		const head = `<div class="inline wrap">${ranges.map(([days, label]) =>
			`<button type="button" class="tab${a.days === days ? ' active' : ''}" data-action="agentsRange" data-num="${days}">${label}</button>`).join('')}
			<span class="muted">${a.loading ? 'Reading Claude Code transcripts…' : a.data ? `${a.data.transcripts} transcripts · updated ${esc(a.data.updated)}` : ''}</span></div>`;
		const d = a.data;
		if (a.error) {
			return `${head}<p class="error">Could not read transcripts: ${esc(a.error)}</p>`;
		}
		if (!d) {
			return head;
		}
		if (d.empty) {
			return `${head}<p class="muted">No Claude Code usage in this period.</p>`;
		}
		const t = d.total;
		const tile = (/** @type {string} */ label, /** @type {string} */ value, /** @type {string} */ sub, /** @type {string} */ tip) =>
			`<div class="tile"${tip ? ` title="${esc(tip)}"` : ''}><div class="tilelabel">${label}</div><div class="tilevalue">${esc(value)}</div><div class="muted">${esc(sub)}</div></div>`;
		const time = (/** @type {number} */ ms) => new Date(ms).toLocaleString('en-GB', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
		return `${head}
			<div class="tiles">
				${tile('Total tokens', tok(t.total), `${tok(t.total - t.cacheRead)} excl. cache reads`, breakdownTip(t))}
				${tile('Output', tok(t.output), `${(100 * t.output / t.total).toFixed(1)}% of total`, '')}
				${tile('Agent runs', String(d.runCount), `${d.sessions} sessions · ${d.skillCalls} skill calls`, '')}
				${tile('Subagent share', `${Math.round(100 * d.subagentTotal / t.total)}%`, `${tok(d.subagentTotal)} tokens`, '')}
			</div>
			<p class="muted legend"><span class="swatch main"></span>main session <span class="swatch sub"></span>subagents · total = input + cache write + cache read + output (hover for detail)</p>
			<h2>By agent</h2>${barRows(d.byAgent)}
			<h2>Per day</h2>${barRows(d.perDay)}
			<h2>By project</h2>${barRows(d.byProject)}
			<h2>By model</h2>${barRows(d.byModel)}
			<h2>Skills used <span class="muted">${d.skills.length}</span></h2>
			${d.skills.length ? `<ul class="rows">${d.skills.map((/** @type {any} */ s) => `<li><span class="grow">${esc(s.name)}</span><span class="muted">${s.count}× · last ${esc(time(s.last))}</span></li>`).join('')}</ul>` : '<p class="muted">No skill calls.</p>'}
			<h2>Latest subagent runs <span class="muted">${d.runs.length}</span></h2>
			${d.runs.length ? `<ul class="rows">${d.runs.map((/** @type {any} */ r) => `<li><span class="time">${esc(time(r.time))}</span>
				<span class="grow">${esc(r.agent)}${r.description ? ` <span class="muted">· ${esc(r.description)}</span>` : ''}${r.finished ? '' : ' <span class="muted">· running?</span>'}</span>
				<span class="muted">${esc(r.project)} · ${tok(r.tokens)}</span></li>`).join('')}</ul>` : '<p class="muted">No subagent runs.</p>'}`;
	}

	// ---------- events ----------

	app.addEventListener('click', e => {
		const target = e.target instanceof HTMLElement ? e.target : null;
		if (!target) {
			return;
		}
		const el = /** @type {HTMLElement | null} */ (target.closest('[data-tab],[data-command],[data-open],[data-action],[data-ui],[data-ui-set],[data-card],a[href]'));
		if (!el) {
			return;
		}
		const d = el.dataset;
		if (d.card) {
			post({ type: 'planSelect', id: d.card });
			return;
		}
		if (d.action === 'focusStart') {
			const project = /** @type {HTMLInputElement | null} */ (document.getElementById('focusProject'));
			const task = /** @type {HTMLInputElement | null} */ (document.getElementById('focusTask'));
			ui.focusProject = project ? project.value.trim() : '';
			save();
			post({ type: 'focusStart', text: ui.focusProject, name: task ? task.value.trim() : '' });
			return;
		}
		if (el instanceof HTMLAnchorElement) {
			e.preventDefault();
			post({ type: 'link', href: el.getAttribute('href') });
		} else if (d.tab) {
			ui.tab = d.tab;
			save();
			render();
			post({ type: 'tabShown', text: d.tab });
		} else if (d.command) {
			post({ type: 'command', command: d.command });
		} else if (d.open) {
			post({ type: 'open', path: d.open });
		} else if (d.ui) {
			ui[d.ui] = !ui[d.ui];
			save();
			render();
		} else if (d.uiSet) {
			ui[d.uiSet] = d.value;
			save();
			render();
		} else if (d.action === 'todoComplete') {
			post({ type: 'todoComplete', id: d.id, listId: d.list });
		} else if (d.action) {
			post({
				type: d.action, id: d.id, text: d.text, range: d.range, path: d.path, ref: d.ref, status: d.status, href: d.href, action: d.act,
				value: d.num !== undefined ? Number(d.num) : d.flag === 'true' ? true : undefined,
			});
		}
	});

	// Agents re-reads the transcripts every minute while its tab is showing; Services re-checks its ports.
	setInterval(() => {
		if ((ui.tab === 'agents' || ui.tab === 'services') && document.visibilityState === 'visible') {
			post({ type: 'tabShown', text: ui.tab });
		}
	}, 60_000);

	// The running focus timer ticks without a re-render.
	setInterval(() => {
		const clock = document.getElementById('focusClock');
		if (clock && state && state.focus && state.focus.running) {
			clock.textContent = focusClock(state.focus);
		}
	}, 1000);

	// ----- Plan board: drag a card to another column, drop or paste images on the selected idea -----

	const imageTypes = /^image\/(png|jpeg|gif|webp)$/;

	function sendImages(/** @type {Iterable<File>} */ files) {
		const id = state && state.plan && state.plan.detail ? state.plan.detail.id : '';
		if (!id) {
			return;
		}
		for (const file of files) {
			if (!imageTypes.test(file.type)) {
				continue;
			}
			const reader = new FileReader();
			reader.onload = () => {
				const data = String(reader.result).split(',')[1] || '';
				const extension = file.type === 'image/jpeg' ? 'jpg' : file.type.slice(6);
				const name = file.name && /\.[a-z]+$/i.test(file.name) ? file.name : `pasted.${extension}`;
				post({ type: 'planImage', id, name, data });
			};
			reader.readAsDataURL(file);
		}
	}

	app.addEventListener('dragstart', e => {
		const card = e.target instanceof HTMLElement ? e.target.closest('[data-card]') : null;
		if (card instanceof HTMLElement && e.dataTransfer) {
			e.dataTransfer.setData('text/plain', card.dataset.card || '');
			e.dataTransfer.effectAllowed = 'move';
		}
	});

	app.addEventListener('dragover', e => {
		if (e.target instanceof HTMLElement && e.target.closest('[data-stage],#imageDrop')) {
			e.preventDefault();
		}
	});

	app.addEventListener('drop', e => {
		const target = e.target instanceof HTMLElement ? e.target : null;
		if (!target || !e.dataTransfer) {
			return;
		}
		if (target.closest('#imageDrop')) {
			e.preventDefault();
			sendImages(e.dataTransfer.files);
			return;
		}
		const column = /** @type {HTMLElement | null} */ (target.closest('[data-stage]'));
		const id = e.dataTransfer.getData('text/plain');
		if (column && id) {
			e.preventDefault();
			post({ type: 'planMove', id, to: column.dataset.stage });
		}
	});

	// Remember which repos are expanded on the Remotes page (toggle does not bubble, so capture it).
	app.addEventListener('toggle', e => {
		if (e.target instanceof HTMLDetailsElement && e.target.dataset.repo) {
			ui.remoteOpen = Object.assign({}, ui.remoteOpen, { [e.target.dataset.repo]: e.target.open });
			save();
		}
	}, true);

	document.addEventListener('paste', e => {
		if (ui.tab !== 'board' || !e.clipboardData) {
			return;
		}
		const files = [...e.clipboardData.items].filter(i => i.kind === 'file').map(i => i.getAsFile()).filter(f => f !== null);
		if (files.length) {
			e.preventDefault();
			sendImages(/** @type {File[]} */(files));
		}
	});

	app.addEventListener('keydown', e => {
		const target = e.target;
		if (e.key !== 'Enter' || !(target instanceof HTMLInputElement) || !target.dataset.enter) {
			return;
		}
		const text = target.value.trim();
		if (!text) {
			return;
		}
		post({ type: target.dataset.enter, text, today: ui.newToday, important: ui.newImportant, size: ui.ideaSize });
		target.value = '';
		if (target.dataset.enter === 'taskAdd' && ui.newImportant) {
			ui.newImportant = false;
			save();
		}
	});

	app.addEventListener('input', e => {
		const target = e.target;
		if (target instanceof HTMLInputElement && target.id === 'opacity') {
			const value = Number(target.value);
			const label = document.getElementById('opacityValue');
			if (label) {
				label.textContent = `${value}%`;
			}
			post({ type: 'opacity', value });
		} else if (target instanceof HTMLInputElement && target.dataset.live) {
			ui[target.dataset.live] = target.value;
			save();
			render();
		} else if (target instanceof HTMLTextAreaElement && target.id === 'planNotes') {
			clearTimeout(planNotesTimer);
			planNotesTimer = setTimeout(() => post({ type: 'planNotes', id: target.dataset.id, value: target.value }), 700);
		} else if (target instanceof HTMLTextAreaElement && target.id === 'notesPad') {
			clearTimeout(notesTimer);
			notesTimer = setTimeout(() => post({ type: 'notesSave', value: target.value }), 700);
		}
	});

	app.addEventListener('pointerdown', e => {
		if (e.target instanceof HTMLInputElement && e.target.id === 'opacity') {
			dragging = true;
		}
	});

	const endDrag = () => {
		if (dragging) {
			dragging = false;
			if (renderPending) {
				renderPending = false;
				render();
			}
		}
	};
	window.addEventListener('pointerup', endDrag);
	window.addEventListener('pointercancel', endDrag);

	app.addEventListener('change', e => {
		const target = e.target;
		if (target instanceof HTMLInputElement && target.id === 'showAtLaunch') {
			post({ type: 'showAtLaunch', value: target.checked });
		} else if (target instanceof HTMLSelectElement && target.id === 'gitRepo') {
			post({ type: 'gitSelect', path: target.value });
		}
	});

	window.addEventListener('message', e => {
		const message = e.data;
		if (message.type === 'state') {
			state = message.state;
			render();
		} else if (message.type === 'tab' && tabs.some(([id]) => id === message.tab)) {
			ui.tab = message.tab;
			save();
			render();
			post({ type: 'tabShown', text: ui.tab });
		}
	});

	render();
	post({ type: 'ready' });
	post({ type: 'tabShown', text: ui.tab });
}());
