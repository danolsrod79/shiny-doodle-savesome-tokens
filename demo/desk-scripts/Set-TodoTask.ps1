# Demo: pretends to write to Microsoft To Do and reports success. Calls nothing.
param([string]$InputFile, [string]$Title, [string]$Due, [string]$ListId, [string]$TaskId, [switch]$Complete)
[Console]::OutputEncoding = [Text.Encoding]::UTF8
$results = @()
if ($InputFile -and (Test-Path $InputFile)) {
  $results = @(Get-Content $InputFile -Raw | ConvertFrom-Json | ForEach-Object { [ordered]@{ key = $_.key; ok = $true; taskId = "demo-$($_.key)"; error = $null } })
}
[ordered]@{ ok = $true; listId = 'demo'; listName = 'Demo list (nothing was sent)'; results = @($results) } | ConvertTo-Json -Depth 5
