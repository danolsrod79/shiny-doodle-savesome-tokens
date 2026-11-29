<#
.SYNOPSIS
  Puts Ollys Desk into the VS Code clone: applies core.patch, copies the new core files, the extension and the icon.
.DESCRIPTION
  Source of truth is this folder. .\vscode is a gitignored clone and can be fetched again at any time
  (Get-VSCode.ps1). Safe to run repeatedly: the patch is skipped when it is already applied.
#>
[CmdletBinding()]
param(
    [string]$VSCodePath = (Join-Path $PSScriptRoot 'vscode')
)
$ErrorActionPreference = 'Stop'

$vscode = (Resolve-Path $VSCodePath).Path
$patch = Join-Path $PSScriptRoot 'core.patch'
$pinned = (Get-Content (Join-Path $PSScriptRoot 'VSCODE_COMMIT') -Raw).Trim()

$head = (git -C $vscode rev-parse HEAD).Trim()
if ($head -ne $pinned) {
    Write-Warning "Clone is at $($head.Substring(0, 8)), core.patch was made against $($pinned.Substring(0, 8)). The patch may not apply."
}

# 1. Core patch
git -C $vscode apply --reverse --check $patch 2>$null
if ($LASTEXITCODE -eq 0) {
    Write-Host 'core.patch: already applied'
} else {
    git -C $vscode apply --check $patch
    if ($LASTEXITCODE -ne 0) { throw 'core.patch does not apply cleanly. Fix the conflicts in the clone, then run Save-CorePatch.ps1.' }
    git -C $vscode apply $patch
    if ($LASTEXITCODE -ne 0) { throw 'git apply failed.' }
    Write-Host 'core.patch: applied'
}

# 2. New core files (git diff does not carry untracked files, so they are kept as plain copies)
$coreFiles = Join-Path $PSScriptRoot 'core-files'
if (Test-Path $coreFiles) {
    robocopy $coreFiles $vscode /E /NFL /NDL /NJH /NJS /NP | Out-Null
    if ($LASTEXITCODE -ge 8) { throw "robocopy of core-files failed with exit code $LASTEXITCODE." }
    $global:LASTEXITCODE = 0
    Write-Host 'core-files: copied'
}

# 3. Extension (mirror, but keep build output in the clone)
$src = Join-Path $PSScriptRoot 'extension'
$dst = Join-Path $vscode 'extensions\devdesk'
robocopy $src $dst /MIR /XD out dist node_modules /NFL /NDL /NJH /NJS /NP | Out-Null
if ($LASTEXITCODE -ge 8) { throw "robocopy failed with exit code $LASTEXITCODE." }
$global:LASTEXITCODE = 0
Write-Host "extension: copied to $dst"

# 4. Icon (binary, so not part of the patch)
$icon = Join-Path $PSScriptRoot 'assets\DevDesk.ico'
if (Test-Path $icon) {
    Copy-Item $icon (Join-Path $vscode 'resources\win32\code.ico') -Force
    Write-Host 'icon: resources\win32\code.ico replaced'
}

Write-Host "Done. In ${vscode}: pnpm install (first time, tens of minutes), then ..\Start-OllysDesk.ps1 -Demo"
