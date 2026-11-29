<#
.SYNOPSIS
  Writes the clone's changes to tracked core files back to core.patch and records the base commit.
.DESCRIPTION
  Run after changing VS Code core files in .\vscode. The extension folder and the icon are not part of
  the patch: the extension lives in .\extension, the icon is copied by Sync-ToVSCode.ps1. New (untracked)
  core files are not in a diff either: copy them to .\core-files by hand.
#>
[CmdletBinding()]
param(
    [string]$VSCodePath = (Join-Path $PSScriptRoot 'vscode')
)
$ErrorActionPreference = 'Stop'

$vscode = (Resolve-Path $VSCodePath).Path
$diff = git -C $vscode diff -- . ':(exclude)resources/win32/code.ico'
if ($LASTEXITCODE -ne 0) { throw 'git diff failed.' }

# git apply needs LF line endings and a trailing newline
$text = ($diff -join "`n") + "`n"
[IO.File]::WriteAllText((Join-Path $PSScriptRoot 'core.patch'), $text, [Text.UTF8Encoding]::new($false))
(git -C $vscode rev-parse HEAD).Trim() | Set-Content (Join-Path $PSScriptRoot 'VSCODE_COMMIT') -NoNewline

Write-Host "core.patch: $($diff.Count) lines, base $((git -C $vscode rev-parse --short HEAD).Trim())"
