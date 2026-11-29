# Ollys Desk

A developer's admin desk, in the editor you already know.

Ollys Desk is built on **Code - OSS**, the open-source project behind Visual Studio Code, with one built-in
extension added. It puts the things around the code in one window: the day plan, a to-do list, a journal, a
git overview of every repo, pull requests and pipelines, a plan board for ideas, a focus timer, Claude Code
in the side bar, and a wall of terminals.

It is a personal tool, shared as a showcase. It comes with a **demo desk** full of made-up data, so you can
click through every page without connecting anything. No production systems were harmed. Several were blamed.

> Windows 10 and 11 only for now. Ollys Desk is an independent project. It is not Visual Studio Code and is not
> affiliated with or endorsed by Microsoft.

## Quick start

```powershell
git clone https://github.com/danolsrod79/shiny-doodle-savesome-tokens
cd shiny-doodle-savesome-tokens
.\Setup.ps1 -Start
```

`Setup.ps1` checks your tools, fetches the VS Code source, puts Ollys Desk into it, installs the dependencies,
builds the demo desk and opens it. When a tool is missing it says which one and how to get it. The first run
takes a while (tens of minutes to install, several more to compile on first start); after that, starting
takes seconds.

**[GETTING-STARTED.md](GETTING-STARTED.md)** has the tools you need, each step on its own, what to try first,
and what to do when something goes wrong.

## What is in it

| Area | What it does |
|---|---|
| **Today** | Overview of the day: next meeting, what needs you, top three tasks, today's plan, calendar and To Do |
| **List** | Your own to-do list (Today or Later, important, done) and a notes pad, stored in one JSON file |
| **Journal** | A markdown file per day. Type a line and it is added with a timestamp. Summaries on request |
| **Notes / Docs** | Markdown notes and quick access to the desk's context files, projects and reviews |
| **Git** | Every repo and worktree at a glance: branch, ahead and behind, changes, last commit. History, diff and blame per repo |
| **Remotes** | Branches, pull requests and pipeline runs per repo, for Azure DevOps and GitHub |
| **Plan** | A board for ideas, from inbox to active project. The stage comes from the files in the project folder |
| **Work** | Pull requests waiting on you, your own, failed pipelines and your work items |
| **Tools** | Focus timer that logs to the journal, local services and ports, standup notes, Claude Code token use, a web page |
| **Terminals** | Terminals with roles, layouts and saved workspaces. **Terminals only** hides everything else and gives you one terminal per repo in a grid you can rearrange |
| **Claude Code** | The Claude Code extension's chat in the right side bar, opened at launch. Ollys Desk offers once to install the extension when it is missing |

Two rules run through all of it:

- **Files first.** The desk is a folder of markdown and JSON. Ollys Desk reads and writes those files, so everything
  also works in a plain editor, in git, and with an AI assistant.
- **Nothing happens behind your back.** Anything that changes a repo or a remote (fetch, push, a pull request, a
  vote, a pipeline run) first shows the exact command or request, with Run, Copy and Cancel. Ollys Desk never
  force-pushes, merges, deletes a branch or completes a pull request.

## The demo

```powershell
.\Start-OllysDesk.ps1 -Demo
```

What it is, and is not:

- The journal, tasks, notes, ideas, meetings, work items, pull requests, pipelines and token counts are **made up**.
- The three repos in `demo-desk/repos` are real local git repos with invented history. Their remotes point at an
  organisation that does not exist, so **Fetch, Push and the pull request actions will fail** if you run them.
  The dialog that shows the command first works, and that is the part worth seeing.
- The scripts in `demo-desk/scripts` print canned JSON. They never call Azure DevOps or Microsoft 365.
- **Standup** and **Digest with LLM** call [Claude Code](https://claude.com/claude-code) (`claude -p`) for real.
  Without it installed they show an error.

The demo is sealed off from your own data in three ways:

- It runs in a profile and extensions folder of its own (`demo-desk/.profile`), so your settings, history
  and extensions are neither shown nor touched.
- The desk carries its own settings in `demo-desk/.devdesk.json` (repos folder, services, bookmarks, the
  folder the Agents page reads). They win over yours, even if you open the demo desk in your normal profile.
- The demo desk is a git repository of its own, so the status bar and the Git pages show the demo, not the
  repository it happens to sit in.

Rebuild the demo data at any time with `.\demo\New-DemoDesk.ps1 -Force`. The demo desk and the VS Code source
are created on your machine and are in `.gitignore`; they are never part of this repository.

## Use it with your own desk

A desk is any folder that holds a `CLAUDE.md` and a `.claude` folder. Open it with:

```powershell
.\Start-OllysDesk.ps1 -Folder C:\Work\my-desk
```

Ollys Desk looks for these files and folders in it. All are optional; a page with nothing to read stays empty.

| Path | Used by |
|---|---|
| `START.md` | Start page |
| `.devdesk.json` | Settings that belong to the desk and win over your own: `reposRoot`, `git.extraRepos`, `services`, `bookmarks`, `agents.transcriptsFolder`. Folders may be relative to the desk |
| `journal/daily/YYYY-MM-DD.md`, `journal/weekly/`, `journal/summaries/` | Today, Journal, Focus (writes `## Log`) |
| `data/memory.json` | List |
| `data/morning/YYYY-MM-DD.json` | Today: meetings, when Microsoft 365 is not connected |
| `notes/*.md` | Notes |
| `projects/_ideas.md`, `projects/<slug>/` | Plan board |
| `context/sources.md` | Git overview: the table under `## Local repos`, first column a repo path in backticks |
| `scripts/Get-WorkSnapshot.ps1`, `scripts/Get-RemoteSnapshot.ps1` | Work and Remotes (Azure DevOps through the `az` CLI). Copies are in `desk-scripts/` |
| `scripts/Get-DayAgenda.ps1`, `Set-TodoTask.ps1`, `Connect-M365.ps1`, `Get-JournalSummary.ps1` | Calendar and To Do (Microsoft Graph), journal summaries. Not included here; the shapes they return are shown by the demo versions in `demo/desk-scripts/` |

GitHub pull requests and workflow runs need no script: after you click **Connect GitHub**, Ollys Desk asks git for
the credential it already has for each remote. The token stays in memory and is sent only to `api.github.com`.

## How it is put together

To be plain about who wrote what: nearly all of the running app is Code - OSS, written by Microsoft and its
contributors. The editor, the terminal, the windows, the extension system and the built-in git support are
theirs. Ollys Desk adds one extension and a small patch on top (about 400 lines of patch).

Inside the code the older working name lives on: commands, settings and files are called `devdesk.*` and
`.devdesk.json`.

This repository does not contain the VS Code source. It holds a patch against it and Ollys Desk's own files;
`Get-VSCode.ps1` fetches the source from Microsoft's repository at the pinned commit.

| Path | What |
|---|---|
| `Setup.ps1` | One command from a fresh clone to a runnable Ollys Desk |
| `extension/` | The Ollys Desk extension (TypeScript). It is built in, so it loads with the app |
| `core.patch` | The changes to the VS Code source that an extension cannot make: a top-level **Ollys Desk** menu, the product name, defaults (no Welcome page, built-in AI chat off, Open VSX as the extension gallery, ten extensions built in), and the see-through window |
| `core-files/` | New files for the VS Code source (a patch from `git diff` does not carry new files) |
| `VSCODE_COMMIT` | The VS Code commit `core.patch` was made against |
| `Get-VSCode.ps1`, `Sync-ToVSCode.ps1`, `Save-CorePatch.ps1`, `Start-OllysDesk.ps1` | Fetch the source, put Ollys Desk into it, save core changes back, start the app |
| `desk-scripts/` | The Azure DevOps scripts for a real desk |
| `demo/` | The demo desk generator and its canned scripts |

Code map of the extension: `src/extension.ts` (start, Claude Code side bar), `src/deskPanel.ts` (the pages and
their messages), `media/desk.js` and `media/desk.css` (page rendering), `src/views.ts` (side bars and status
bar), `src/terminals.ts` (terminals, layouts, Terminals only), `src/git.ts` and `src/remote.ts` (git, Azure
DevOps, GitHub), `src/repo.ts` (finding the desk, desk settings), `src/plan.ts`, `src/focus.ts`,
`src/services.ts`, `src/agents.ts`.

After changing the extension, run `.\Sync-ToVSCode.ps1`, then in `vscode`:
`pnpm run gulp compile-extension:devdesk`, and reload the window.

## Good to know

- This is a build started from source. There is no installer and nothing is published as a binary.
- Microsoft's Visual Studio Marketplace is limited to Microsoft's own products, so the extension gallery is
  [Open VSX](https://open-vsx.org). Some Microsoft extensions (Pylance, for one) are not available there.
- The app is called Ollys Desk and keeps its settings apart from VS Code.
- "Report Issue" in the Help menu still points at Microsoft's VS Code repository. Please do not report Ollys Desk
  problems there; use this repository's issues.
- Known gaps: the terminal background stays opaque under the see-through window, and the publisher strings in
  the Windows installer files are not patched (they matter only if someone builds an installer).

## Contact

Questions, ideas or just want to say it works on your machine too? Write to <dantrygve@gmail.com>, or open an
issue in this repository.

## Licence

Ollys Desk's own files are under the MIT licence, see [LICENSE](LICENSE).

Code - OSS is © Microsoft Corporation, also under the MIT licence; `core.patch` quotes small portions of it,
and its licence text is in [THIRD-PARTY-NOTICES.md](THIRD-PARTY-NOTICES.md), together with notes on the
extensions Ollys Desk can install. "Visual Studio Code" and "VS Code" are trademarks of Microsoft. Ollys Desk is not
affiliated with or endorsed by Microsoft.
