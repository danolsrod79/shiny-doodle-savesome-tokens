# Demo: prints a made-up agenda in the shape Ollys Desk expects. Calls nothing.
[Console]::OutputEncoding = [Text.Encoding]::UTF8
[ordered]@{
  connected   = $true
  account     = 'root@localhost'
  freeMinutes = 95
  events      = @(
    [ordered]@{ start = '09:15'; end = '09:30'; subject = 'Standup (45 minutes)'; location = 'Standing' }
    [ordered]@{ start = '10:00'; end = '11:00'; subject = 'Meeting that could have been an email'; location = 'Room: Cache Invalidation' }
    [ordered]@{ start = '11:30'; end = '12:00'; subject = 'Sync about the sync'; location = 'Online' }
    [ordered]@{ start = '13:00'; end = '13:45'; subject = 'Planning poker (everything is a 13)'; location = 'Room: Off By One' }
    [ordered]@{ start = '15:00'; end = '16:00'; subject = 'Architecture review of the YAML'; location = 'Room: Naming Things' }
    [ordered]@{ start = '16:45'; end = '17:00'; subject = 'Quick Friday deploy (optional, mandatory)'; location = 'Production' }
  )
  tasks       = @(
    [ordered]@{ id = 'demo-1'; listId = 'demo'; listName = 'Work'; title = 'Rotate the API key that is in the README'; importance = 'high'; bucket = 'overdue' }
    [ordered]@{ id = 'demo-2'; listId = 'demo'; listName = 'Work'; title = 'Answer the email marked URGENT from last month'; importance = 'normal'; bucket = 'overdue' }
    [ordered]@{ id = 'demo-3'; listId = 'demo'; listName = 'Work'; title = 'Write tests (for the tests)'; importance = 'normal'; bucket = 'today' }
    [ordered]@{ id = 'demo-4'; listId = 'demo'; listName = 'Life'; title = 'Drink water, not only coffee'; importance = 'high'; bucket = 'today' }
  )
  errors      = @()
} | ConvertTo-Json -Depth 6
