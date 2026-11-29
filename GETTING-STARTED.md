# Getting started

From a fresh clone to the demo on screen. Windows 10 or 11 only.

## The short version

```powershell
.\Setup.ps1 -Start
```

`Setup.ps1` checks your tools, fetches the VS Code source, puts Ollys Desk into it, installs the dependencies,
builds the demo desk and opens it. If a tool is missing it tells you which one and how to get it, and stops.
Run it again after fixing that: finished steps are skipped.

Expect the first run to take a while. Installing the dependencies takes tens of minutes, and the first start
compiles VS Code, which takes several more. After that, starting takes seconds.

## Step by step

### 1. Install the tools (once)

Ollys Desk is built from the VS Code source, so it needs what VS Code needs to build.

| Tool | Why | How to get it |
|---|---|---|
| PowerShell 7 | All scripts here | `winget install Microsoft.PowerShell` |
| Git | Fetching the VS Code source | `winget install Git.Git` |
| Node.js, the exact version VS Code pins | Building | [nvm-windows](https://github.com/coreybutler/nvm-windows) or [fnm](https://github.com/Schniz/fnm). The version is in `vscode\.nvmrc` once the source is fetched; `Setup.ps1` tells you if yours differs |
| pnpm | Installing dependencies | `npm install -g pnpm` |
| Python 3 | Building native modules | `winget install Python.Python.3.12` |
| Visual Studio Build Tools 2022 with C++ **and the Spectre-mitigated libraries** | Building native modules | The command below |

```powershell
winget install Microsoft.VisualStudio.2022.BuildTools --override "--add Microsoft.VisualStudio.Workload.VCTools --add Microsoft.VisualStudio.Component.VC.Runtimes.x86.x64.Spectre --add Microsoft.VisualStudio.Component.VC.ATL.Spectre --add Microsoft.VisualStudio.Component.VC.ATLMFC.Spectre --includeRecommended --passive"
```

You also need about 10 GB of free disk space. The VS Code source with its dependencies and build output
takes about 6.5 GB.

Check what you have at any time:

```powershell
.\Setup.ps1 -CheckOnly
```

### 2. Set up

```powershell
.\Setup.ps1
```

This runs four things, which you can also run one at a time:

```powershell
.\Get-VSCode.ps1            # VS Code source at the pinned commit, into .\vscode
.\Sync-ToVSCode.ps1         # applies core.patch and copies the Ollys Desk extension into it
cd vscode; pnpm install; cd ..
.\demo\New-DemoDesk.ps1     # builds .\demo-desk with made-up data dated today
```

### 3. Start the demo

```powershell
.\Start-OllysDesk.ps1 -Demo
```

The terminal you start it from stays busy and prints log lines while the window is open. That is normal for a
build started from source. Close the window to stop it.

### 4. Look around

| Try this | Where |
|---|---|
| The day at a glance | **Today** opens at launch |
| Tick off a task, add one | Today → **List** |
| Add a line to the journal | Today → **Journal**, type and press Enter |
| Every repo and worktree | Activity bar → **Git** → Overview |
| Pull requests and pipelines | Git → **Remotes** |
| Drag an idea between stages | Activity bar → **Plan** |
| Start a focus timer | Activity bar → **Tools** → Focus |
| Only terminals, one per repo | **Terminals only** on the right of the status bar, or Ctrl+Alt+T. Leave with the first row of the Terminals side bar |
| Claude in the right side bar | Ollys Desk menu → **Claude Code in the Right Side Bar** (offers to install the Claude Code extension) |

Everything in the demo is made up. Fetch, Push and the pull request actions will fail if you run them,
because the demo's remotes do not exist. The dialog that shows the command first is the part to look at.

## Use your own desk

A desk is a folder with a `CLAUDE.md` file and a `.claude` folder. Start Ollys Desk on it with:

```powershell
.\Start-OllysDesk.ps1 -Folder C:\Work\my-desk
```

The [README](README.md#use-it-with-your-own-desk) lists the files and folders Ollys Desk reads. The quickest way
to see the shapes is to look inside `demo-desk` after the demo has been built.

## When something goes wrong

| What you see | What to do |
|---|---|
| `pnpm install` fails with `MSB8040` | The Spectre-mitigated libraries are missing. Run the Build Tools command above, then `.\Setup.ps1` again |
| `winget` fails with `0x8a15000f` | Download `https://aka.ms/vs/17/release/vs_BuildTools.exe` and run it with the same `--add` options |
| "VS Code wants Node.js X and you have Y" | Switch to X with nvm-windows or fnm, then `.\Setup.ps1` again |
| `core.patch does not apply cleanly` | The clone is not at the pinned commit. Delete `.\vscode` and run `.\Setup.ps1` again |
| "No VS Code clone in .\vscode yet" | Run `.\Setup.ps1` first |
| The window opens but Ollys Desk pages are empty | You opened a folder that is not a desk. Use `-Demo`, or `-Folder` with a folder that has `CLAUDE.md` and `.claude` |
| A change to the extension does not show | `.\Sync-ToVSCode.ps1`, then in `vscode`: `pnpm run gulp compile-extension:devdesk`, then reload the window |
| The demo looks stale (yesterday's dates) | `.\demo\New-DemoDesk.ps1 -Force` |

## Remove it

Delete the folder. A build started from source keeps its settings apart from VS Code, in `.devdesk-dev` and
`.devdesk-shared` in your home folder and in `%APPDATA%\code-oss-dev`; delete those too if you want no trace. The demo
keeps its own profile inside `demo-desk\.profile`.
