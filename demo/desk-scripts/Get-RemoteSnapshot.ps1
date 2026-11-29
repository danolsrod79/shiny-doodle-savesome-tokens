# Demo: prints made-up pull requests and pipeline runs for the repos Ollys Desk asks about. Calls nothing.
# The input file is a JSON array of { key, org, project, repo }; `key` is returned unchanged.
param([Parameter(Mandatory)][string]$ReposFile)
[Console]::OutputEncoding = [Text.Encoding]::UTF8
$now = (Get-Date).ToUniversalTime()
function Ago([double]$Hours) { $now.AddHours(-$Hours).ToString('yyyy-MM-ddTHH:mm:ssZ') }

function Pr($Item, [int]$Id, [string]$Title, [string]$Author, [string]$Source, [double]$Hours, [bool]$Mine = $false, [bool]$Reviewing = $false, [int]$Vote = 0, [int]$Approvals = 0, [bool]$Draft = $false) {
  [ordered]@{ id = $Id; title = $Title; author = $Author; mine = $Mine; source = $Source; target = 'main'; isDraft = $Draft; myVote = $Vote; approvals = $Approvals
              reviewing = $Reviewing; created = (Ago $Hours); url = "$($Item.org)/$($Item.project)/_git/$($Item.repo)/pullrequest/$Id" }
}
function Run($Item, [int]$Id, [string]$Name, [int]$Definition, [string]$Branch, [string]$Result, [double]$Hours, [string]$Status = 'completed') {
  [ordered]@{ id = $Id; name = $Name; definitionId = $Definition; branch = $Branch; status = $Status; result = $Result; finished = (Ago $Hours)
              url = "$($Item.org)/$($Item.project)/_build/results?buildId=$Id" }
}

$repos = foreach ($item in @(Get-Content $ReposFile -Raw | ConvertFrom-Json)) {
  switch ($item.repo) {
    'left-pad-enterprise' {
      [ordered]@{ key = $item.key; defaultBranch = 'main'
        prs  = @(
          (Pr $item 404 'Small change (4 812 lines)' 'Paige Fault' 'feature/blockchain-padding' 552 $false $true)
          (Pr $item 200 'Fix typo' 'Git Blameson' 'fix/the-fix' 26 $true $false 0 2)
          (Pr $item 418 'Pad with teapots' 'Al Gorithm' 'feature/right-pad-but-on-the-left' 70 $false $true 5 1 $true)
        )
        runs = @(
          (Run $item 8001 'CI' 11 'main' 'succeeded' 2)
          (Run $item 8000 'CI' 11 'fix/the-fix' 'failed' 5)
          (Run $item 7999 'CI' 11 'fix/the-fix' 'failed' 6)
          (Run $item 7998 'Deploy to prod (Fridays only)' 12 'main' 'failed' 30)
          (Run $item 7990 'Nightly: count the YAML' 13 'main' $null 0.2 'inProgress')
        ) }
    }
    'legacy-monolith' {
      [ordered]@{ key = $item.key; defaultBranch = 'main'
        prs  = @(
          (Pr $item 451 'Remove the code the lawyers asked about' 'Sue Do' 'rewrite/attempt-7' 216 $false $true -5)
          (Pr $item 302 'Move Utils to Utils2, temporarily' 'Bob Tables' 'utils/final' 72 $false $true 0 1)
        )
        runs = @(
          (Run $item 6502 'Build (takes 47 minutes)' 21 'main' 'succeeded' 20)
          (Run $item 6501 'Tests (3 of 3 000 enabled)' 22 'main' 'succeeded' 21)
          (Run $item 6500 'Build (takes 47 minutes)' 21 'rewrite/attempt-7' 'canceled' 50)
        ) }
    }
    default { [ordered]@{ key = $item.key; defaultBranch = 'main'; prs = @(); runs = @() } }
  }
}

[ordered]@{ me = 'root@localhost'; repos = @($repos); errors = @() } | ConvertTo-Json -Depth 6
