# Read-only snapshot of Azure DevOps repos, as JSON: active pull requests and recent pipeline runs per repo.
# Used by Ollys Desk's Remotes page: pwsh -File scripts/Get-RemoteSnapshot.ps1 -ReposFile <json>
# The input file is a JSON array of { key, org, project, repo }. `key` is returned unchanged.
param([Parameter(Mandatory)][string]$ReposFile)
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

function Get-Branch([string]$Ref) { return ($Ref -replace '^refs/heads/', '') }

$wanted = @(Get-Content $ReposFile -Raw | ConvertFrom-Json)
$me = (az account show --query user.name -o tsv 2>$null)
if (-not $me) { $errors.Add('az: not signed in (run az login)') }

$result = [System.Collections.Generic.List[object]]::new()
foreach ($group in ($wanted | Group-Object org, project)) {
  $org = $group.Group[0].org.TrimEnd('/')
  $project = $group.Group[0].project
  $scope = @('--org', $org, '--project', $project)
  $projectUrl = "$org/$([uri]::EscapeDataString($project))"

  $repoList = Invoke-AzJson "Repos in $project" (@('repos', 'list') + $scope)
  $runs = Invoke-AzJson "Pipeline runs in $project" (@('pipelines', 'runs', 'list', '--top', '80') + $scope)

  foreach ($item in $group.Group) {
    $repo = $repoList | Where-Object { $_.name -eq $item.repo } | Select-Object -First 1
    $prs = Invoke-AzJson "PRs in $($item.repo)" (@('repos', 'pr', 'list', '--repository', $item.repo, '--status', 'active', '--top', '100') + $scope)
    $result.Add([pscustomobject]@{
      key           = $item.key
      defaultBranch = if ($repo) { Get-Branch $repo.defaultBranch } else { '' }
      prs           = @($prs | ForEach-Object {
        $pr = $_
        [pscustomobject]@{
          id      = $pr.pullRequestId
          title   = $pr.title
          author  = $pr.createdBy.displayName
          mine    = ($pr.createdBy.uniqueName -eq $me)
          source  = Get-Branch $pr.sourceRefName
          target  = Get-Branch $pr.targetRefName
          isDraft = [bool]$pr.isDraft
          myVote  = [int](($pr.reviewers | Where-Object { $_.uniqueName -eq $me } | Select-Object -First 1).vote ?? 0)
          approvals = @($pr.reviewers | Where-Object { $_.vote -ge 5 }).Count
          reviewing = [bool]($pr.reviewers | Where-Object { $_.uniqueName -eq $me })
          created = $pr.creationDate
          url     = "$projectUrl/_git/$([uri]::EscapeDataString($item.repo))/pullrequest/$($pr.pullRequestId)"
        }
      })
      runs          = @($runs | Where-Object { $repo -and $_.repository.id -eq $repo.id } | Select-Object -First 30 | ForEach-Object {
        [pscustomobject]@{
          id           = $_.id
          name         = $_.definition.name
          definitionId = $_.definition.id
          branch       = Get-Branch $_.sourceBranch
          status       = $_.status
          result       = $_.result
          finished     = ($_.finishTime ?? $_.queueTime)
          url          = "$projectUrl/_build/results?buildId=$($_.id)"
        }
      })
    })
  }
}
Remove-Item $errFile -ErrorAction SilentlyContinue

[pscustomobject]@{
  me     = $me
  repos  = @($result)
  errors = @($errors)
} | ConvertTo-Json -Depth 6
