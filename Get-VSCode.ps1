<#
.SYNOPSIS
  Fetches the VS Code source at the commit core.patch was made against, into .\vscode (shallow, about 1 GB with dependencies).
#>
[CmdletBinding()]
param(
    [string]$VSCodePath = (Join-Path $PSScriptRoot 'vscode')
)
$ErrorActionPreference = 'Stop'

$commit = (Get-Content (Join-Path $PSScriptRoot 'VSCODE_COMMIT') -Raw).Trim()
if (Test-Path (Join-Path $VSCodePath '.git')) {
    Write-Host "$VSCodePath already holds a clone. Delete it to fetch again."
    return
}
New-Item -ItemType Directory -Path $VSCodePath -Force | Out-Null
git -C $VSCodePath init --quiet
git -C $VSCodePath remote add origin https://github.com/microsoft/vscode.git
git -C $VSCodePath fetch --depth 1 origin $commit
if ($LASTEXITCODE -ne 0) { throw 'git fetch failed.' }
git -C $VSCodePath checkout --quiet FETCH_HEAD
if ($LASTEXITCODE -ne 0) { throw 'git checkout failed.' }
Write-Host "VS Code source at $($commit.Substring(0, 8)) is in $VSCodePath. Next: .\Sync-ToVSCode.ps1"
