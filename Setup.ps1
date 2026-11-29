<#
.SYNOPSIS
  One command from a fresh clone to a runnable Ollys Desk: checks the tools, fetches the VS Code source,
  puts Ollys Desk into it, installs the dependencies and builds the demo desk.
.DESCRIPTION
  Safe to run again: every step is skipped when it is already done. Nothing is installed for you;
  when a tool is missing the script says which one and how to get it, and stops.
.EXAMPLE
  .\Setup.ps1 -CheckOnly   # only check the tools
.EXAMPLE
  .\Setup.ps1 -Start       # set everything up, then open the demo
#>
[CmdletBinding()]
param(
    [switch]$CheckOnly,
    [switch]$Start
)
$ErrorActionPreference = 'Stop'
$root = $PSScriptRoot
$vscode = Join-Path $root 'vscode'

function Step([string]$Text) { Write-Host "`n== $Text" -ForegroundColor Cyan }
function Find([string]$Name) { (Get-Command $Name -ErrorAction SilentlyContinue | Select-Object -First 1).Source }

# ---------------------------------------------------------------- 1. tools

Step 'Checking the tools'
$problems = [System.Collections.Generic.List[string]]::new()
function Check([string]$Label, [bool]$Ok, [string]$Found, [string]$Fix) {
    if ($Ok) { Write-Host ("  ok       {0,-28} {1}" -f $Label, $Found) }
    else { Write-Host ("  MISSING  {0,-28} {1}" -f $Label, $Found) -ForegroundColor Yellow; $problems.Add("${Label}: $Fix") }
}

Check 'Windows 10 or 11' ($IsWindows -or $env:OS -eq 'Windows_NT') ([Environment]::OSVersion.VersionString) 'Ollys Desk is Windows only for now.'
Check 'PowerShell 7' ($PSVersionTable.PSVersion.Major -ge 7) "$($PSVersionTable.PSVersion)" 'winget install Microsoft.PowerShell, then run this script with pwsh.'
Check 'Git' ([bool](Find git)) "$(if (Find git) { (git --version) -replace 'git version ' })" 'winget install Git.Git'
Check 'Python 3' ([bool](Find python)) "$(if (Find python) { (python --version 2>&1) -replace 'Python ' })" 'winget install Python.Python.3.12 (needed to build native modules)'

# VS Code pins its Node.js version in .nvmrc and its pnpm version in package.json. Both are known once the source is fetched.
$wantNode = if (Test-Path (Join-Path $vscode '.nvmrc')) { (Get-Content (Join-Path $vscode '.nvmrc') -Raw).Trim() } else { $null }
$haveNode = if (Find node) { (node --version).TrimStart('v') } else { '' }
$nodeOk = [bool]$haveNode -and (-not $wantNode -or $haveNode -eq $wantNode)
Check 'Node.js' $nodeOk "$(if ($haveNode) { $haveNode } else { 'not found' })$(if ($wantNode) { " (VS Code wants $wantNode)" })" "Install Node.js $(if ($wantNode) { $wantNode } else { '(the version in vscode\.nvmrc, shown after the source is fetched)' }), for example with nvm-windows or fnm."
Check 'pnpm' ([bool](Find pnpm)) "$(if (Find pnpm) { pnpm --version })" 'npm install -g pnpm (the exact version is in vscode\package.json, "packageManager")'

$vswhere = Join-Path ${env:ProgramFiles(x86)} 'Microsoft Visual Studio\Installer\vswhere.exe'
$buildTools = if (Test-Path $vswhere) { & $vswhere -products * -requires Microsoft.VisualStudio.Workload.VCTools -property installationPath | Select-Object -First 1 }
$spectre = if (Test-Path $vswhere) { & $vswhere -products * -requires Microsoft.VisualStudio.Component.VC.Runtimes.x86.x64.Spectre -property installationPath | Select-Object -First 1 }
$vsFix = 'winget install Microsoft.VisualStudio.2022.BuildTools --override "--add Microsoft.VisualStudio.Workload.VCTools --add Microsoft.VisualStudio.Component.VC.Runtimes.x86.x64.Spectre --add Microsoft.VisualStudio.Component.VC.ATL.Spectre --add Microsoft.VisualStudio.Component.VC.ATLMFC.Spectre --includeRecommended --passive"'
Check 'C++ build tools' ([bool]$buildTools) "$(if ($buildTools) { 'found' } else { 'not found' })" $vsFix
Check 'Spectre-mitigated libraries' ([bool]$spectre) "$(if ($spectre) { 'found' } else { 'not found (pnpm install fails with MSB8040 without them)' })" $vsFix

$free = [math]::Round((Get-PSDrive -Name (Split-Path $root -Qualifier).TrimEnd(':')).Free / 1GB)
Check 'Free disk space' ($free -ge 10 -or (Test-Path (Join-Path $vscode 'node_modules'))) "$free GB free" 'The VS Code source with its dependencies and build output takes about 6.5 GB. Free up to 10 GB.'

if ($problems.Count) {
    Write-Host "`nFix these first, then run Setup.ps1 again:" -ForegroundColor Yellow
    $problems | ForEach-Object { Write-Host "  - $_" }
    exit 1
}
if ($CheckOnly) { Write-Host "`nAll tools are in place."; return }

# ---------------------------------------------------------------- 2. VS Code source

Step 'Fetching the VS Code source'
& (Join-Path $root 'Get-VSCode.ps1')

$wantNode = (Get-Content (Join-Path $vscode '.nvmrc') -Raw).Trim()
if ($haveNode -ne $wantNode) {
    Write-Host "`nVS Code wants Node.js $wantNode and you have $haveNode. Switch to $wantNode (nvm-windows or fnm), then run Setup.ps1 again." -ForegroundColor Yellow
    exit 1
}

# ---------------------------------------------------------------- 3. Ollys Desk into the source

Step 'Putting Ollys Desk into the source'
& (Join-Path $root 'Sync-ToVSCode.ps1')

# ---------------------------------------------------------------- 4. dependencies

if (Test-Path (Join-Path $vscode 'node_modules')) {
    Step 'Dependencies: already installed'
} else {
    Step 'Installing dependencies with pnpm (tens of minutes the first time)'
    Push-Location $vscode
    try {
        pnpm install
        if ($LASTEXITCODE -ne 0) { throw 'pnpm install failed. The most common cause is missing Spectre-mitigated libraries (error MSB8040).' }
    } finally { Pop-Location }
}

# ---------------------------------------------------------------- 5. demo desk

if (Test-Path (Join-Path $root 'demo-desk')) {
    Step 'Demo desk: already built (rebuild with demo\New-DemoDesk.ps1 -Force)'
} else {
    Step 'Building the demo desk'
    & (Join-Path $root 'demo\New-DemoDesk.ps1')
}

Write-Host "`nReady." -ForegroundColor Green
Write-Host 'Start the demo with:  .\Start-OllysDesk.ps1 -Demo'
Write-Host 'The first start downloads Electron and compiles VS Code, which takes several more minutes. Later starts are quick.'
if ($Start) { & (Join-Path $root 'Start-OllysDesk.ps1') -Demo }
