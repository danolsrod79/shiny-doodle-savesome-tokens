<#
.SYNOPSIS
  Starts the Ollys Desk build of VS Code. Works from any folder.
.EXAMPLE
  .\Start-OllysDesk.ps1 -Demo
  Opens the generated demo desk with a profile of its own, so your settings are not touched.
.EXAMPLE
  .\Start-OllysDesk.ps1 -Folder C:\Work\my-desk
  Opens your own desk folder (the one holding CLAUDE.md and .claude).
#>
[CmdletBinding()]
param(
    [string]$Folder,
    [switch]$Demo
)
$ErrorActionPreference = 'Stop'

$code = Join-Path $PSScriptRoot 'vscode\scripts\code.bat'
if (-not (Test-Path $code)) { throw 'No VS Code clone in .\vscode yet. Run Get-VSCode.ps1 and Sync-ToVSCode.ps1 first (see README.md).' }

if ($Demo) {
    $desk = Join-Path $PSScriptRoot 'demo-desk'
    if (-not (Test-Path $desk)) { & (Join-Path $PSScriptRoot 'demo\New-DemoDesk.ps1') }
    $desk = (Resolve-Path $desk).Path
    & $code $desk "--user-data-dir=$desk\.profile" "--extensions-dir=$desk\.profile\extensions" --disable-workspace-trust
    return
}
if (-not $Folder) { throw 'Give -Folder <your desk folder>, or use -Demo.' }
& $code (Resolve-Path $Folder).Path
