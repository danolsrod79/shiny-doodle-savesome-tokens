# Read-only snapshot of your Azure DevOps work, as JSON: your work items, PRs to review and your own PRs.
# Used by Ollys Desk's Work page: pwsh -File scripts/Get-WorkSnapshot.ps1
# The organization comes from: az devops configure --defaults organization=https://dev.azure.com/<org>
$ErrorActionPreference = 'Continue'
[Console]::OutputEncoding = [Text.Encoding]::UTF8
$errors = [System.Collections.Generic.List[string]]::new()
$errFile = New-TemporaryFile

function Invoke-AzJson([string]$Label, [string[]]$AzArgs) {
  $out = & az @AzArgs -o json 2>$errFile
  if ($LASTEXITCODE -ne 0) {
    $msg = (Get-Content $errFile -Raw) -split "`n" | Where-Object { $_ -match '\S' -and $_ -notmatch '^WARNING' } | Select-Object -First 1
    $errors.Add("${Label}: $msg"); return @()
  }
  try { return @(($out | Out-String) | ConvertFrom-Json) } catch { $errors.Add("${Label}: could not parse output"); return @() }
}

$me = (az account show --query user.name -o tsv 2>$null)
if (-not $me) { $errors.Add('az: not signed in (run az login)') }
$org = ((az devops configure --list 2>$null) | Select-String 'organization\s*=\s*(\S+)').Matches.Groups[1].Value
if (-not $org) { $errors.Add('Azure DevOps: no organization. Run: az devops configure --defaults organization=https://dev.azure.com/<org>'); $org = '' }
$org = $org.TrimEnd('/')

$wiql = "SELECT [System.Id],[System.Title],[System.State],[System.WorkItemType],[System.TeamProject],[Microsoft.VSTS.Common.Priority] " +
        "FROM WorkItems WHERE [System.AssignedTo] = @Me AND [System.State] NOT IN ('Done','Closed','Removed') " +
        "ORDER BY [Microsoft.VSTS.Common.Priority]"
$workItems = Invoke-AzJson 'Work items' @('boards', 'query', '--wiql', $wiql) | ForEach-Object {
  $f = $_.fields; $proj = $f.'System.TeamProject'
  [pscustomobject]@{
    id       = $_.id
    title    = $f.'System.Title'
    state    = $f.'System.State'
    type     = $f.'System.WorkItemType'
    project  = $proj
    priority = $f.'Microsoft.VSTS.Common.Priority'
    url      = "$org/$([uri]::EscapeDataString($proj))/_workitems/edit/$($_.id)"
  }
}

function ConvertTo-Pr($pr) {
  $proj = $pr.repository.project.name
  $myVote = ($pr.reviewers | Where-Object { $_.uniqueName -eq $me } | Select-Object -First 1).vote
  [pscustomobject]@{
    id       = $pr.pullRequestId
    title    = $pr.title
    repo     = $pr.repository.name
    project  = $proj
    author   = $pr.createdBy.displayName
    ageDays  = [int][math]::Floor(((Get-Date) - [datetime]$pr.creationDate).TotalDays)
    isDraft  = [bool]$pr.isDraft
    myVote   = [int]($myVote ?? 0)
    approvals = @($pr.reviewers | Where-Object { $_.vote -ge 5 }).Count
    url      = "$org/$([uri]::EscapeDataString($proj))/_git/$([uri]::EscapeDataString($pr.repository.name))/pullrequest/$($pr.pullRequestId)"
  }
}

$reviews = @()
$mine = @()
if ($me) {
  $reviews = Invoke-AzJson 'PRs to review' @('repos', 'pr', 'list', '--reviewer', $me, '--status', 'active') |
             Where-Object { $_.createdBy.uniqueName -ne $me } | ForEach-Object { ConvertTo-Pr $_ }
  $mine    = Invoke-AzJson 'My PRs' @('repos', 'pr', 'list', '--creator', $me, '--status', 'active') |
             ForEach-Object { ConvertTo-Pr $_ }
}
Remove-Item $errFile -ErrorAction SilentlyContinue

[pscustomobject]@{
  org       = $org
  me        = $me
  workItems = @($workItems)
  reviews   = @($reviews | Sort-Object ageDays -Descending)
  mine      = @($mine)
  errors    = @($errors)
} | ConvertTo-Json -Depth 6
