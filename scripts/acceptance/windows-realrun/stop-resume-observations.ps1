function Save-StopJson($Name, $Value) {
  Write-Utf8NoBom -Path (Join-Path $diagnosticsDir $Name) -Content (ConvertTo-Json -InputObject $Value -Depth 14)
}

function Get-StopDom([string]$Action = 'observe') {
  return Invoke-DomScript -Script $domSource -Arguments @($Action, $sessionId)
}

function Save-StopScreen($Dom, $Dialog = '') {
  $step = $config.steps[$stepResults.Count]
  $native = Get-NativeWindowObservation -Label $step.id
  $shot = Save-FullScreenPng -RelativePath $step.screenshot
  Audit-StepUserScreenHygiene -StepId $step.id -DialogText $Dialog -Findings $findings
  $screens.Add(@{ id = $step.id; dom = $Dom; dialog = $Dialog; hash = $shot.sha256 })
  $stepResults.Add(@{
    id = $step.id; assertedScreen = $step.assertedScreen; passed = $true
    screenshot = $shot.path; screenshotSha256 = $shot.sha256
    screenshotDimensions = @{ width = $shot.width; height = $shot.height }
    nativeWindow = $native; observedAt = [DateTime]::UtcNow.ToString('o')
  })
  Write-ScenarioLog "step=$($step.id) session=$sessionId sha256=$($shot.sha256)"
}

function Get-ChecklistRun {
  $db = Invoke-LoopbackStub GET "/__stub/db-snapshot?sessionId=$sessionId"
  if (@($db.runs).Count -ne 1 -or $db.runs[0].sessionId -cne $sessionId) { throw 'Expected one seeded run' }
  return $db.runs[0]
}

function Read-WriterReceipts {
  Get-Content -LiteralPath $eventsFile -Encoding UTF8 | ForEach-Object { ($_ | ConvertFrom-Json).event }
}

function Wait-ChecklistWriter {
  $deadline = [DateTime]::UtcNow.AddSeconds(35)
  while ([DateTime]::UtcNow -lt $deadline) {
    $events = @(Read-WriterReceipts)
    $tools = @($events | Where-Object type -eq 'tool_call_start')
    $requests = @($events | Where-Object type -eq 'permission_request')
    if ($tools.Count -or $requests.Count) {
      $model = Invoke-LoopbackStub GET '/__stub/status'
      $call = $model.writerCall.call
      $arguments = $call.function.arguments | ConvertFrom-Json
      $tasks = @($events | Where-Object type -eq 'task_start')
      if ($tasks.Count -ne 1 -or $tasks[0].data.runId -cne $obs.skill.runId -or
          $tools.Count -ne 1 -or !$tools[0].data.turnId -or $tools[0].data.id -cne $call.id -or $tools[0].data.name -cne 'Bash' -or
          $tools[0].data.arguments.command -cne $config.command -or $tools[0].data.arguments.run_in_background -ne $false -or
          $arguments.command -cne $config.command -or $arguments.run_in_background -ne $false -or
          (Get-ChecklistRun).runId -ne $obs.skill.runId) { throw 'Unmatched writer receipt' }
    }
    if ($requests.Count -gt 0 -and !$obs.approval) {
      $request = $requests[0].data
      if ($requests.Count -ne 1 -or $request.tool -cne 'Bash' -or $request.type -ne 'command' -or
          $request.details.command -cne $config.command -or !$request.id -or
          (Get-FileHash $writer).Hash -ne (Get-FileHash (Join-Path $scriptRoot 'verify-release-checklist.cjs')).Hash) {
        throw 'Unexpected approval request'
      }
      Start-Sleep -Milliseconds 500
      Focus-AppWindow
      $card = Get-StopDom approve
      $shot = Save-FullScreenPng 'screenshots/approval.png'
      $element = $card.element.'element-6066-11e4-a52e-4f735466cecf'
      if (!$element) { throw 'Missing one-time approval element' }
      $card.PSObject.Properties.Remove('element')
      [void](Invoke-WebDriverRequest POST "/session/$driverSessionId/element/$element/click" @{})
      $obs.approval = @{ requestId = $request.id; toolId = $call.id; card = $card; hash = $shot.sha256 }
      Save-StopJson 'approval.json' $obs.approval
    }
    if ($tools.Count -eq 1 -and (Test-Path -LiteralPath $progress)) {
      $tool = $tools[0].data
      Write-ScenarioLog "run=$($obs.skill.runId) toolStart=$($tools[0] | ConvertTo-Json -Compress -Depth 8)"
      return $tool.turnId
    }
    Start-Sleep -Milliseconds 200
  }
  throw 'No active foreground checklist writer'
}

function Add-StopSample([int]$Second) {
  $at = [DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds()
  $bytes = (Get-Item -LiteralPath $progress).Length
  $rows = @(& tasklist.exe /fo csv /nh)
  if ($LASTEXITCODE -ne 0 -or !$rows.Count) { throw 'tasklist failed' }
  $owned = @(Get-CimInstance Win32_Process -Filter "ProcessId=$installedShellPid OR ProcessId=$serverId" -ErrorAction Stop |
    ForEach-Object { @{ pid = [int]$_.ProcessId; image = $_.Name; started = $_.CreationDate.ToUniversalTime().ToString('o') } })
  $samples.Add(@{ second = $Second; at = $at; bytes = $bytes; processes = $owned; tasklist = $rows })
  Write-ScenarioLog "second=$Second at=$at bytes=$bytes owned=$(ConvertTo-Json -InputObject $owned -Compress)"
}

function Set-StopVerdict([string]$Phase) {
  $raw = & node (Join-Path $scriptRoot 'stop-resume-verdict.mjs') $diagnosticsDir $installedShellPid $serverId $Phase
  if ($LASTEXITCODE -ne 0) { throw 'Unable to read shutdown observations' }
  $measured = $raw | ConvertFrom-Json
  $verdict.shellExited = $script:appProcess.HasExited -and $measured.shellExited
  $verdict.hostExited = $measured.hostExited
  $verdict.growthStopped = $measured.growthStopped
  $verdict.finalBytes = $measured.finalBytes
  $verdict.noSidecars = $measured.noSidecars
}

function Measure-StopExit {
  foreach ($second in 1..10) {
    $delay = $obs.clickedAt + 1000 * $second - [DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds()
    if ($delay -gt 0) { Start-Sleep -Milliseconds $delay }
    Add-StopSample $second
    Save-StopJson 'timeline.json' $samples.ToArray()
  }
  Set-StopVerdict 'exit'
  if (!$verdict.shellExited -or !$verdict.hostExited) { throw 'Owned process still active' }
  Stop-ActiveEdgeDriver
  Save-PostStopTasklistSnapshot
  $files = @(Get-ChildItem -LiteralPath $DataDir -File -Recurse -Force -ErrorAction Stop |
    ForEach-Object { $_.FullName.Substring($DataDir.Length + 1) })
  Save-StopJson 'before-reopen.json' @{ dataDir = $DataDir; files = $files; at = [DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds() }
  Set-StopVerdict 'directory'
  if (!$verdict.noSidecars) {
    Get-ChildItem -LiteralPath $DataDir -Filter 'code-agent.db*' -File | ForEach-Object {
      Write-ScenarioLog "before-reopen name=$($_.Name) bytes=$($_.Length) modified=$($_.LastWriteTimeUtc.ToString('o'))"
    }
    throw 'Stale SQLite sidecars before reopen'
  }
  if (!$verdict.growthStopped) { throw 'Checklist still growing' }
  Copy-Item -LiteralPath $progress -Destination (Join-Path $diagnosticsDir 'progress-checklist.md')
}
