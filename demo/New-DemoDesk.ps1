<#
.SYNOPSIS
  Builds a demo desk: a folder full of made-up, mildly funny data, so every Ollys Desk page has something to show.
.DESCRIPTION
  Everything is generated with today's dates, so the Today page, the journal and the agenda look alive.
  Nothing here is real: the people, pull requests, pipelines and token counts are invented, the "remotes"
  point at an organisation that does not exist, and the scripts in the demo desk print canned JSON
  instead of calling Azure DevOps or Microsoft 365.

  Run it again with -Force to start over.
#>
[CmdletBinding()]
param(
    [string]$Path = (Join-Path $PSScriptRoot '..\demo-desk'),
    [switch]$Force
)
$ErrorActionPreference = 'Stop'

if (Test-Path $Path) {
    if (-not $Force) { throw "$Path already exists. Use -Force to rebuild it." }
    # Worktrees and git objects are read-only on Windows.
    Get-ChildItem $Path -Recurse -Force -File | ForEach-Object { $_.IsReadOnly = $false }
    Remove-Item $Path -Recurse -Force
}
$desk = (New-Item -ItemType Directory -Path $Path).FullName
$utf8 = [Text.UTF8Encoding]::new($false)

function Write-DeskFile([string]$Relative, [string]$Text) {
    $file = Join-Path $desk $Relative
    New-Item -ItemType Directory -Path (Split-Path $file) -Force | Out-Null
    [IO.File]::WriteAllText($file, ($Text.TrimStart("`r", "`n") -replace "`r`n", "`n"), $utf8)
}

$now = Get-Date
$today = $now.ToString('yyyy-MM-dd')
function Day([int]$Back) { $now.AddDays(-$Back).ToString('yyyy-MM-dd') }
function DayLabel([int]$Back) { $d = $now.AddDays(-$Back); '{0} ({1})' -f $d.ToString('yyyy-MM-dd'), $d.ToString('ddd', [Globalization.CultureInfo]::InvariantCulture) }
$week = '{0}-W{1:00}' -f [Globalization.ISOWeek]::GetYear($now), [Globalization.ISOWeek]::GetWeekOfYear($now)

# ---------------------------------------------------------------- desk basics

Write-DeskFile 'CLAUDE.md' @'
# Demo desk

This folder is a generated demo for Ollys Desk. Nothing in it is real.

- The journal, notes, ideas and tasks are jokes.
- The scripts in `scripts/` print canned JSON. They never call Azure DevOps or Microsoft 365.
- The repos in `repos/` are toy repos whose remotes point at an organisation that does not exist.

Rebuild it with `demo/New-DemoDesk.ps1 -Force`.
'@
Write-DeskFile '.claude/README.md' "Marks this folder as a desk for Ollys Desk. A real desk keeps its skills and agents here.`n"

Write-DeskFile 'START.md' @'
# Welcome to the demo desk

Ollys Desk is a developer's admin desk inside VS Code: the day plan, a to-do list, a journal, a git overview of
every repo, pull requests and pipelines, a plan board for ideas, and a wall of terminals.

**Everything you see here is made up.** No production systems were harmed. Several were, however, blamed.

## Things to click

| Where | What you will find |
|---|---|
| **Today** | A plan nobody will follow, and five meetings, one of which could have been an email |
| **List** | A to-do list sorted by guilt |
| **Journal** | A week of honest notes, including the DNS incident |
| **Git** | Three repos, one worktree, and commit messages written at 02:00 |
| **Remotes** | Pull requests older than some frameworks, and a pipeline that fails on Fridays |
| **Plan** | Ideas at every stage, from "what if" to "why did we" |
| **Work** | Work items with story points measured in vibes |
| **Tools** | Focus timer, services that work on my machine, and what the agents cost |
| **Terminals** | Try **Terminals only** on the right of the status bar, or Ctrl+Alt+T |

## House rules of this desk

1. It works on my machine.
2. If it does not, see rule 1.
3. There are only two hard problems: cache invalidation, naming things, and off-by-one errors.
'@

# ---------------------------------------------------------------- toy repos

$repos = Join-Path $desk 'repos'
$fakeOrg = 'https://dev.azure.com/devdesk-demo-does-not-exist/Skunkworks/_git'

function Invoke-Git([string]$Folder, [string[]]$GitArgs, [int]$DaysAgo = 0) {
    $stamp = $now.AddDays(-$DaysAgo).AddMinutes(-(Get-Random -Minimum 5 -Maximum 400)).ToString('yyyy-MM-ddTHH:mm:ss')
    $env:GIT_AUTHOR_DATE = $stamp; $env:GIT_COMMITTER_DATE = $stamp
    & git -C $Folder -c user.name='Git Blameson' -c user.email='git.blameson@example.com' -c commit.gpgsign=false -c core.autocrlf=false -c init.defaultBranch=main @GitArgs 2>&1 | Out-Null
    if ($LASTEXITCODE -ne 0) { throw "git $($GitArgs -join ' ') failed in $Folder" }
}

function New-ToyRepo([string]$Name, [string]$Origin, [object[]]$Commits) {
    $folder = (New-Item -ItemType Directory -Path (Join-Path $repos $Name) -Force).FullName
    Invoke-Git $folder @('init', '--quiet', '--initial-branch=main')
    foreach ($c in $Commits) {
        $file = Join-Path $folder $c.File
        New-Item -ItemType Directory -Path (Split-Path $file) -Force | Out-Null
        [IO.File]::AppendAllText($file, $c.Text + "`n", $utf8)
        Invoke-Git $folder @('add', '-A')
        Invoke-Git $folder @('commit', '--quiet', '-m', $c.Message) $c.DaysAgo
    }
    if ($Origin) { Invoke-Git $folder @('remote', 'add', 'origin', $Origin) }
    return $folder
}

# A fake "remote" state, so ahead/behind and the branch lists have something to say. Nothing is fetched.
function Set-FakeUpstream([string]$Folder, [string]$Branch, [string]$At) {
    Invoke-Git $Folder @('update-ref', "refs/remotes/origin/$Branch", $At)
    Invoke-Git $Folder @('branch', "--set-upstream-to=origin/$Branch", $Branch)
}

$leftPad = New-ToyRepo 'left-pad-enterprise' "$fakeOrg/left-pad-enterprise" @(
    @{ File = 'README.md'; Text = "# left-pad-enterprise`n`nPads strings on the left. Enterprise-grade. 11 lines of code, 4 000 lines of YAML."; Message = 'Initial commit'; DaysAgo = 30 }
    @{ File = 'src/leftPad.ts'; Text = "export const leftPad = (s: string, n: number, c = ' ') => c.repeat(Math.max(0, n - s.length)) + s;"; Message = 'Add the actual feature'; DaysAgo = 28 }
    @{ File = 'src/AbstractPaddingStrategyFactoryProvider.ts'; Text = "// TODO: explain why this exists`nexport abstract class AbstractPaddingStrategyFactoryProvider { }"; Message = 'Refactor for flexibility we will never need'; DaysAgo = 21 }
    @{ File = 'pipeline.yml'; Text = "steps:`n  - script: echo 'works on my machine'"; Message = 'Fix pipeline'; DaysAgo = 9 }
    @{ File = 'pipeline.yml'; Text = "  - script: echo 'now really'"; Message = 'Fix pipeline (2)'; DaysAgo = 9 }
    @{ File = 'pipeline.yml'; Text = "  - script: echo 'please'"; Message = 'please work'; DaysAgo = 8 }
    @{ File = 'src/leftPad.ts'; Text = "// Do not touch. Nobody knows why this works."; Message = 'wip'; DaysAgo = 3 }
    @{ File = 'CHANGELOG.md'; Text = "## 2.0.0`n- Breaking: pads on the left again, as documented"; Message = 'Revert "Revert "Pad on the right for consistency""'; DaysAgo = 1 }
)
Set-FakeUpstream $leftPad 'main' 'HEAD~1'
Invoke-Git $leftPad @('branch', 'feature/right-pad-but-on-the-left', 'HEAD~2')
Invoke-Git $leftPad @('branch', 'hotfix/final-final-v2', 'HEAD~4')
Invoke-Git $leftPad @('update-ref', 'refs/remotes/origin/feature/blockchain-padding', 'HEAD~5')
Invoke-Git $leftPad @('worktree', 'add', '--quiet', (Join-Path $repos '_wt\fix-the-fix'), '-b', 'fix/the-fix')
[IO.File]::AppendAllText((Join-Path $repos '_wt\fix-the-fix\src\leftPad.ts'), "// fixing the fix of the fix`n", $utf8)
[IO.File]::WriteAllText((Join-Path $leftPad 'notes-to-self.txt'), "delete this before committing`n", $utf8)

$monolith = New-ToyRepo 'legacy-monolith' "$fakeOrg/legacy-monolith" @(
    @{ File = 'README.md'; Text = "# legacy-monolith`n`nLoad-bearing. Do not look directly at it."; Message = 'Import from the old system (history lost, probably for the best)'; DaysAgo = 400 }
    @{ File = 'src/Utils.cs'; Text = "// 14 000 lines. Here be dragons."; Message = 'Add Utils'; DaysAgo = 380 }
    @{ File = 'src/Utils2.cs'; Text = "// Utils was full."; Message = 'Add Utils2'; DaysAgo = 200 }
    @{ File = 'src/UtilsFinal.cs'; Text = "// temporary"; Message = 'Temporary workaround'; DaysAgo = 190 }
    @{ File = 'src/Program.cs'; Text = "Thread.Sleep(3000); // fixes the race condition"; Message = 'Fix race condition'; DaysAgo = 14 }
    @{ File = 'src/Program.cs'; Text = "// TODO(2019): remove before release"; Message = 'Minor changes'; DaysAgo = 2 }
)
Set-FakeUpstream $monolith 'main' 'HEAD'
Invoke-Git $monolith @('branch', 'rewrite/attempt-7', 'HEAD~3')

$yaml = New-ToyRepo 'yaml-engineering' 'https://github.com/devdesk-demo-does-not-exist/yaml-engineering.git' @(
    @{ File = 'README.md'; Text = "# yaml-engineering`n`nWe do not write code any more. We indent."; Message = 'Initial commit'; DaysAgo = 60 }
    @{ File = 'deploy/values.yaml'; Text = "replicas: 3`nvibes: immaculate"; Message = 'Add values'; DaysAgo = 45 }
    @{ File = 'deploy/values.yaml'; Text = "  indent: wrong"; Message = 'Fix indentation'; DaysAgo = 44 }
    @{ File = 'deploy/values.yaml'; Text = "indent: right"; Message = 'Fix the fix of the indentation'; DaysAgo = 44 }
    @{ File = 'deploy/values.prod.yaml'; Text = "replicas: 1 # it is fine"; Message = 'Deploy on Friday, what could go wrong'; DaysAgo = 5 }
)
Set-FakeUpstream $yaml 'main' 'HEAD~2'

Remove-Item Env:GIT_AUTHOR_DATE, Env:GIT_COMMITTER_DATE -ErrorAction SilentlyContinue

# ---------------------------------------------------------------- context

Write-DeskFile 'context/sources.md' @"
# Sources (demo)

Where the work lives. In a real desk this file lists your Azure DevOps organisation, GitHub orgs and repos.

## Local repos

| Folder | What | Remote |
|---|---|---|
| ``$leftPad`` | Pads strings. Enterprise-grade | Azure DevOps (fake) |
| ``$monolith`` | Load-bearing | Azure DevOps (fake) |
| ``$yaml`` | Indentation as a service | GitHub (fake) |

## Identities

| Where | Who |
|---|---|
| Everywhere | root, apparently |
"@

Write-DeskFile 'context/systems.md' @'
# Systems (demo)

| System | What it does | Owner | Bus factor |
|---|---|---|---|
| left-pad-enterprise | Pads strings on the left | Platform team | 1 |
| legacy-monolith | Everything else | Nobody admits it | 0.5 |
| yaml-engineering | Deploys the two above, eventually | DevOps (one person, called "the team") | 1 |
| The spreadsheet | The actual source of truth | Finance | 1, on holiday |

## How they talk to each other

`left-pad-enterprise` → REST → `legacy-monolith` → a shared database → `legacy-monolith` again → an email → a person → the spreadsheet.
'@

# ---------------------------------------------------------------- journal

$plans = @(
    @{ Plan = @('Finally fix the flaky test', 'Review PR #404 (if it can be found)', 'Lunch, away from the keyboard this time')
       Journal = @('09:02 Coffee. The flaky test passed. Suspicious.', '10:47 The flaky test failed. Order is restored.', '11:30 Estimated a task at 2 hours. Writing this down so future me can laugh.', '14:12 It was a missing semicolon. In YAML. Which has no semicolons.')
       Log = @('09:10–09:52 focus · left-pad-enterprise · flaky test archaeology · 42m', '13:05–14:20 focus · yaml-engineering · indenting · 75m') }
    @{ Plan = @('Estimate the rewrite', 'Do not start the rewrite', 'Update the docs (stretch goal, as always)')
       Journal = @('08:55 Opened the monolith. It opened me back.', '10:15 Found a comment from 2019: "temporary". It has tenure now.', '13:40 Explained the bug to the rubber duck. The duck found it. Considering promoting the duck.', '16:05 Started the rewrite.')
       Log = @('09:00–10:30 focus · legacy-monolith · reading Utils.cs · 90m', '15:10–16:00 focus · legacy-monolith · not starting the rewrite · 50m') }
    @{ Plan = @('Deploy before lunch', 'Have lunch', 'Not think about the deploy')
       Journal = @('09:20 Pipeline green on the first try. Checked that I pushed to the right repo.', '11:58 Deployed. It is not Friday, I checked twice.', '12:03 It was DNS.', '15:30 It is always DNS.')
       Log = @('09:30–11:45 focus · yaml-engineering · deploy · 135m', '12:05–12:50 focus · yaml-engineering · it was DNS · 45m') }
    @{ Plan = @('Code review day', 'Be kind in the comments', 'Find out who wrote this (git blame)')
       Journal = @('09:10 git blame says it was me. Closing the investigation.', '10:40 Left 14 comments on a PR. 13 start with "nit:".', '14:00 Meeting about reducing the number of meetings. Follow-up meeting booked.', '16:20 Approved with "LGTM". Read at least half of it.')
       Log = @('09:15–10:35 focus · left-pad-enterprise · reviews · 80m') }
)
for ($i = 0; $i -lt $plans.Count; $i++) {
    $p = $plans[$i]; $back = $i + 1
    Write-DeskFile "journal/daily/$(Day $back).md" (@"
# $(DayLabel $back)

## Plan

$(($p.Plan | ForEach-Object { "- [x] $_" }) -join "`n")

## Journal

$(($p.Journal | ForEach-Object { "- $_" }) -join "`n")

## Log

$(($p.Log | ForEach-Object { "- $_" }) -join "`n")
"@)
}

Write-DeskFile "journal/daily/$today.md" (@"
# $(DayLabel 0)

## Plan

1. **Ship the padding fix** (left-pad-enterprise). It is one line. Budget: the whole day.
2. **Review PR #404**. Reviewer not found. Try again.
3. **Standup at 09:15.** Yesterday: fixed the thing. Today: fixing what fixing the thing broke.

Not today: the rewrite. (Say it again, slower.)

## Journal

- 08:58 Arrived early to get things done. Updated the IDE instead.
- 09:40 "Quick question" from a colleague. It was neither.

## Log

- 08:30–08:55 focus · left-pad-enterprise · waiting for npm install · 25m
"@)

Write-DeskFile "journal/weekly/$week.md" @"
# Week $week

## What got done

- The flaky test: still flaky, now with a comment explaining that it is flaky.
- One deploy, one DNS incident, zero lessons formally learned.
- The rewrite was not started four times.

## Hours (measured in focus sessions, rounded to the nearest feeling)

| Project | Hours |
|---|---|
| left-pad-enterprise | 4 |
| legacy-monolith | 2.5 |
| yaml-engineering | 4.5 |
| Meetings about meetings | do not ask |

## Next week

1. Fix the flaky test (carried over since the Bronze Age).
2. Delete ``UtilsFinal.cs``. Create ``UtilsFinal2.cs``.
"@

Write-DeskFile 'journal/summaries/last7-demo.md' @'
# The last 7 days, in short

- **Theme of the week:** it was DNS.
- **Biggest win:** the pipeline went green. Nobody knows what changed, so nobody is touching anything.
- **Biggest risk:** `Thread.Sleep(3000)` is now considered architecture.
- **Quote of the week:** "Explained the bug to the rubber duck. The duck found it."

*Generated from the daily files. In a real desk, Claude writes these on request.*
'@

# ---------------------------------------------------------------- notes, ideas, projects, reviews

Write-DeskFile 'notes/Regex I will regret.md' @'
# Regex I will regret

```
^(?!.*(?:temp|final|new|old|copy)).*\.cs$
```

Matches every file in the monolith that is *not* named Utils-something. Matches nothing.

> Some people, when confronted with a problem, think "I know, I'll use regular expressions."
> Now they have two problems.
'@
Write-DeskFile 'notes/Things the rubber duck knows.md' @'
# Things the rubber duck knows

- Why the cache is never invalidated
- What `UtilsFinal.cs` was temporary *for*
- Where the production password used to be (a sticky note; it has since been promoted to a vault)
- That I said "this will only take a minute"

The duck does not judge. The duck has, however, started sighing.
'@
Write-DeskFile 'notes/Naming things.md' @'
# Naming things

Candidates for the new service:

1. `service`
2. `service2`
3. `new-service`
4. `new-service-final`
5. `phoenix` (every company has one; it never rises)

Decision: postponed until the naming committee has a name.
'@

Write-DeskFile 'projects/_ideas.md' @"
# Idea inbox

- **Dark mode for the production database** ($(Day 6)): easier on the eyes at 03:00 · size S
- **AI that explains my own code to me** ($(Day 4)): asking for a friend · size M
- **Replace the standup with a cron job** ($(Day 2)): prints "no blockers" at 09:15 · size S
- **Git blame, but it says something nice** ($(Day 1)): "written with love by" · size M
"@
Write-DeskFile 'projects/rewrite-it-in-rust/README.md' @'
# Rewrite it in Rust

Shaping. Nobody asked for this, which is how you know it is a real engineering project.

## Why

- It would be faster. (Nothing is slow.)
- It would be memory-safe. (It is a CRUD app.)
- It would be fun. (This is the reason.)
'@
Write-DeskFile 'projects/rewrite-it-in-rust/notes.md' "- Estimated effort: two weeks`n- Estimated effort, honest: two weeks, plus two years`n"
Write-DeskFile 'projects/left-pad-as-a-service/brief.md' @'
# Left-pad as a Service

## Problem

Developers still pad strings locally, like animals.

## Scope

- A REST API with one endpoint
- Seven microservices behind it
- A Kubernetes cluster, for the string

## Risks

- Someone notices `String.prototype.padStart` exists.

## First slice

A landing page with a pricing table.
'@
Write-DeskFile 'projects/blockchain-todo-app/brief.md' @'
# Blockchain to-do app

## Problem

To-do items can be deleted, which lets people pretend they never planned to exercise.

## Scope

Immutable to-dos. Once written, a task follows you forever, as it does in real life.
'@
Write-DeskFile 'projects/blockchain-todo-app/backlog.md' @'
# Backlog

| # | Story | Points |
|---|---|---|
| 1 | As a user, I want to add a to-do | 3 |
| 2 | As a user, I want to regret adding a to-do | 5 |
| 3 | As a product owner, I want the word "blockchain" on the slide | 1 |
| 4 | Find a use for the blockchain | 89 |
'@
Write-DeskFile 'projects/fix-prod-on-friday/brief.md' @'
---
status: active
---
# Fix prod on Friday

## Problem

It is Friday, 16:45. There is a small fix. It is only one line.

## Scope

One line.

## Risks

All of them.

## First slice

Push it. Close the laptop. Open the laptop.
'@
Write-DeskFile 'reviews/pr-404-not-found.md' @'
# PR #404: Not Found

**Verdict:** approve, after someone finds it.

## Must fix

- The PR description says "small change". The diff is 4 812 lines.

## Should fix

- `catch (Exception) { /* cannot happen */ }`: it happened.
- The variable `data2` should be renamed. `data3` is right there.

## Nits

- nit: tabs
- nit: no, spaces
- nit: I take back the first nit

## Questions

- Does this need to be a microservice? Does anything?
'@

# ---------------------------------------------------------------- list (data/memory.json)

$taskNumber = 0
function New-Task([string]$Title, [bool]$Today, [bool]$Important, [bool]$Done = $false, $Source = $null) {
    $script:taskNumber++
    [ordered]@{
        id = 'demo{0:x4}' -f $script:taskNumber; title = $Title; today = $Today; important = $Important; done = $Done
        created = $now.AddDays(-$script:taskNumber).ToString('yyyy-MM-ddTHH:mm:sszzz')
        doneAt = if ($Done) { $now.AddHours(-2).ToString('yyyy-MM-ddTHH:mm:sszzz') } else { $null }
        todoId = $null; todoListId = $null; source = $Source
    }
}
$memory = [ordered]@{
    version = 1
    updated = $now.ToString('yyyy-MM-ddTHH:mm:sszzz')
    notes   = "Things to remember:`n- The staging password is not 'staging' any more (it is 'staging2')`n- Never say 'this should be easy' out loud`n- 127.0.0.1 is where the heart is"
    tasks   = @(
        (New-Task 'Fix the flaky test (attempt 14)' $true $true)
        (New-Task 'Review PR #404, if it turns up' $true $true)
        (New-Task 'Rename data2 to something meaningful, like data3' $true $false)
        (New-Task 'Reply to "quick question" from Tuesday' $true $false)
        (New-Task 'Turn it off and on again' $true $false $true)
        (New-Task 'Update the documentation' $false $false)
        (New-Task 'Remove the TODO from 2019' $false $false)
        (New-Task 'Learn Vim (find out how to exit first)' $false $false)
        (New-Task 'Ask who owns the cron job on the old server' $false $true)
        (New-Task 'Delete node_modules, reclaim 40 GB' $false $false $false 'todo-scan')
    )
}
Write-DeskFile 'data/memory.json' (($memory | ConvertTo-Json -Depth 5) + "`n")

Write-DeskFile "data/morning/$today.json" ((
    [ordered]@{
        date = $today
        calendar = [ordered]@{ events = @(
            [ordered]@{ start = '09:15'; end = '09:30'; subject = 'Standup (45 minutes)'; location = 'Standing' }
            [ordered]@{ start = '10:00'; end = '11:00'; subject = 'Meeting that could have been an email'; location = 'Room: Cache Invalidation' }
            [ordered]@{ start = '13:00'; end = '13:45'; subject = 'Planning poker (everything is a 13)'; location = 'Online' }
        ) }
    } | ConvertTo-Json -Depth 6) + "`n")

# ---------------------------------------------------------------- canned scripts

Copy-Item (Join-Path $PSScriptRoot 'desk-scripts') (Join-Path $desk 'scripts') -Recurse

# ---------------------------------------------------------------- made-up Claude Code transcripts (Agents page)

$transcripts = Join-Path $desk '.demo\claude-projects'
$models = 'claude-sonnet-5-5', 'claude-haiku-5-5', 'claude-opus-5-5'
$agentTypes = @(
    @{ Type = 'rubber-duck'; Description = 'Listen to the bug until the author finds it' }
    @{ Type = 'yak-shaver'; Description = 'Update the build tool before fixing the typo' }
    @{ Type = 'blame-finder'; Description = 'Find out who wrote this (it was you)' }
    @{ Type = 'scope-creeper'; Description = 'While we are in here, also redesign billing' }
    @{ Type = 'estimate-multiplier'; Description = 'Multiply every estimate by pi' }
)
$skills = 'plan-day', 'pr-queue', 'blame-someone-else', 'estimate-times-pi', 'weekly-review'
$counter = 0
function New-TranscriptLine([datetime]$At, [string]$Model, [string]$Skill) {
    $script:counter++
    $content = @(@{ type = 'text'; text = 'It was DNS.' })
    if ($Skill) { $content += [ordered]@{ type = 'tool_use'; id = "toolu_demo$($script:counter)"; name = 'Skill'; input = @{ skill = $Skill } } }
    ([ordered]@{
        type = 'assistant'; timestamp = $At.ToUniversalTime().ToString('yyyy-MM-ddTHH:mm:ss.fffZ'); isSidechain = $false
        message = [ordered]@{
            id = "msg_demo$($script:counter)"; model = $Model; content = $content
            usage = [ordered]@{
                input_tokens = Get-Random -Minimum 200 -Maximum 4000; cache_creation_input_tokens = Get-Random -Minimum 0 -Maximum 20000
                cache_read_input_tokens = Get-Random -Minimum 20000 -Maximum 400000; output_tokens = Get-Random -Minimum 150 -Maximum 6000
            }
        }
    } | ConvertTo-Json -Depth 8 -Compress)
}
foreach ($project in 'c--repos-left-pad-enterprise', 'c--repos-legacy-monolith', 'c--repos-yaml-engineering') {
    foreach ($back in 0..6) {
        if ((Get-Random -Maximum 10) -lt 3 -and $back -ne 0) { continue }
        $session = [guid]::NewGuid().ToString()
        $dir = Join-Path $transcripts $project
        New-Item -ItemType Directory -Path $dir -Force | Out-Null
        $start = $now.Date.AddDays(-$back).AddHours(9)
        $lines = 1..(Get-Random -Minimum 4 -Maximum 14) | ForEach-Object {
            New-TranscriptLine $start.AddMinutes($_ * 7) ($models | Get-Random) $(if ((Get-Random -Maximum 4) -eq 0) { $skills | Get-Random })
        }
        [IO.File]::WriteAllLines((Join-Path $dir "$session.jsonl"), [string[]]$lines, $utf8)
        foreach ($n in 1..(Get-Random -Minimum 0 -Maximum 3)) {
            if ($n -eq 0) { continue }
            $agent = $agentTypes | Get-Random
            $sub = Join-Path $dir "$session\subagents"
            New-Item -ItemType Directory -Path $sub -Force | Out-Null
            $name = 'agent-{0}' -f ([guid]::NewGuid().ToString('N').Substring(0, 8))
            $subLines = 1..(Get-Random -Minimum 2 -Maximum 8) | ForEach-Object { New-TranscriptLine $start.AddMinutes(30 + $_ * 3) ($models | Get-Random) $null }
            [IO.File]::WriteAllLines((Join-Path $sub "$name.jsonl"), [string[]]$subLines, $utf8)
            [IO.File]::WriteAllText((Join-Path $sub "$name.meta.json"), (@{ agentType = $agent.Type; description = $agent.Description; finished = $true } | ConvertTo-Json -Compress), $utf8)
        }
    }
}

# ---------------------------------------------------------------- the desk's own settings
# .devdesk.json wins over the settings of whoever opens the desk, so the demo never shows that person's
# repos, services, bookmarks or Claude Code usage. Folders are relative to the desk.

$deskSettings = [ordered]@{
    'reposRoot'                = 'repos'
    'git.extraRepos'           = @()
    'agents.transcriptsFolder' = '.demo/claude-projects'
    'services'                 = @(
        [ordered]@{ name = 'works-on-my-machine'; cwd = '.'; start = 'python -m http.server 8042'; port = 8042; healthUrl = 'http://127.0.0.1:8042/' }
        [ordered]@{ name = 'definitely-not-prod'; cwd = '.'; start = 'Write-Host "Starting... (it is prod)"; Start-Sleep 600'; port = 8043 }
        [ordered]@{ name = 'legacy-monolith (do not restart)'; cwd = 'repos/legacy-monolith'; start = 'Write-Host "You were told not to."'; port = 1970 }
    )
    'bookmarks'                = @(
        [ordered]@{ title = 'How standards proliferate'; url = 'https://xkcd.com/927/' }
        [ordered]@{ title = 'My code is compiling'; url = 'https://xkcd.com/303/' }
        [ordered]@{ title = 'Is it worth the time?'; url = 'https://xkcd.com/1205/' }
        [ordered]@{ title = 'HTTP status codes, as cats'; url = 'https://http.cat/' }
    )
}
Write-DeskFile '.devdesk.json' (($deskSettings | ConvertTo-Json -Depth 5) + "`n")

# A profile of its own for Start-OllysDesk.ps1 -Demo: a clean window, no extensions or history of yours.
Write-DeskFile '.profile/User/settings.json' ((([ordered]@{ 'devdesk.defaultExtensions.enabled' = $false }) | ConvertTo-Json) + "`n")

# ---------------------------------------------------------------- the desk is a git repo of its own
# Without this, git walks up to whatever repository the demo desk happens to sit in, and the status bar,
# the Git page and VS Code's own source control would show that repository.

Write-DeskFile '.gitignore' "/repos/`n/.profile/`n/.demo/`n"
Invoke-Git $desk @('init', '--quiet', '--initial-branch=main')
Invoke-Git $desk @('add', '-A')
Invoke-Git $desk @('commit', '--quiet', '-m', 'Initial commit (it works on my machine)')
Remove-Item Env:GIT_AUTHOR_DATE, Env:GIT_COMMITTER_DATE -ErrorAction SilentlyContinue

Write-Host "Demo desk ready: $desk"
Write-Host 'Start it with: .\Start-OllysDesk.ps1 -Demo'
