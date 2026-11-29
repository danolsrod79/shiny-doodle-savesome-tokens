# Demo: prints made-up work items and pull requests in the shape Ollys Desk expects. Calls nothing.
[Console]::OutputEncoding = [Text.Encoding]::UTF8
$org = 'https://dev.azure.com/devdesk-demo-does-not-exist'
function Pr([int]$Id, [string]$Title, [string]$Repo, [string]$Author, [int]$Age, [int]$Vote = 0, [int]$Approvals = 0, [bool]$Draft = $false) {
  [ordered]@{ id = $Id; title = $Title; repo = $Repo; project = 'Skunkworks'; author = $Author; ageDays = $Age; isDraft = $Draft; myVote = $Vote; approvals = $Approvals
              url = "$org/Skunkworks/_git/$Repo/pullrequest/$Id" }
}
function Item([int]$Id, [string]$Title, [string]$State, [string]$Type, [int]$Priority) {
  [ordered]@{ id = $Id; title = $Title; state = $State; type = $Type; project = 'Skunkworks'; priority = $Priority; url = "$org/Skunkworks/_workitems/edit/$Id" }
}
[ordered]@{
  org       = $org
  me        = 'root@localhost'
  workItems = @(
    (Item 1337 'As a user, I want the button to be more blue' 'Active' 'User Story' 1)
    (Item 418 'The teapot endpoint refuses to brew coffee' 'New' 'Bug' 2)
    (Item 500 'Something went wrong (no repro steps, "it just broke")' 'Active' 'Bug' 1)
    (Item 9001 'Estimate the estimation process' 'Blocked' 'Task' 3)
    (Item 1970 'Find out what the cron job on the old server does' 'New' 'Task' 4)
    (Item 404 'Requirements' 'New' 'User Story' 2)
  )
  reviews   = @(
    (Pr 404 'Small change (4 812 lines)' 'left-pad-enterprise' 'Paige Fault' 23)
    (Pr 451 'Remove the code the lawyers asked about' 'legacy-monolith' 'Sue Do' 9 -5)
    (Pr 302 'Move Utils to Utils2, temporarily' 'legacy-monolith' 'Bob Tables' 3 0 1)
  )
  mine      = @(
    (Pr 200 'Fix typo' 'left-pad-enterprise' 'Git Blameson' 1 0 2)
    (Pr 503 'WIP: do not merge (merge when ready)' 'yaml-engineering' 'Git Blameson' 14 0 0 $true)
  )
  errors    = @()
} | ConvertTo-Json -Depth 6
