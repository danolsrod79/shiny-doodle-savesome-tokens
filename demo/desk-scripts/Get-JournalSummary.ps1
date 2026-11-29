# Demo: writes a canned "summary" instead of asking Claude, in the shape Ollys Desk expects.
param([string]$Range = 'week', [string]$Question)
[Console]::OutputEncoding = [Text.Encoding]::UTF8
$root = Split-Path $PSScriptRoot
$days = @(Get-ChildItem (Join-Path $root 'journal\daily') -Filter *.md -ErrorAction SilentlyContinue)
$dir = New-Item -ItemType Directory -Path (Join-Path $root 'journal\summaries') -Force
$stamp = Get-Date -Format 'yyyy-MM-dd-HHmmss'
$file = Join-Path $dir ($(if ($Question) { "ask-$stamp.md" } else { "$Range-$stamp.md" }))

$body = if ($Question) {
@"
# $Question

Short answer: it was DNS.

Longer answer: the journal mentions DNS twice, the flaky test four times and the rewrite every day,
always with the words "not starting". The evidence suggests the rewrite has started.

*Demo answer. In a real desk, Claude reads the journal and answers the question you asked.*
"@
} else {
@"
# Summary ($Range)

- **Read:** $($days.Count) day file(s).
- **What happened:** a deploy, a DNS incident, and a duck that outperformed the team.
- **What did not happen:** the documentation.
- **Carry over:** the flaky test. It is not a bug any more; it is a tradition.

*Demo summary. In a real desk, Claude reads the journal and writes this.*
"@
}
[IO.File]::WriteAllText($file, $body + "`n", [Text.UTF8Encoding]::new($false))
[ordered]@{ ok = $true; file = $file; entries = $days.Count; error = $null } | ConvertTo-Json
