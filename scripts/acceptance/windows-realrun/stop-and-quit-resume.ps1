. (Join-Path $scriptRoot 'stop-resume-observations.ps1')

function Invoke-StopAndQuitResume {
  $config = $spec.scenarios.$Scenario
  $sessionId = $spec.seededConversation.sessionId
  $eventsFile = Join-Path $diagnosticsDir 'writer.ndjson'
  $domSource = Get-Content (Join-Path $scriptRoot 'stop-resume-dom.txt') -Raw -Encoding UTF8
  $writer = Join-Path $DataDir 'checklist-workspace\verify-release-checklist.cjs'
  $progress = Join-Path $DataDir 'checklist-workspace\progress-checklist.md'
  $launches = [System.Collections.Generic.List[object]]::new()
  $screens = [System.Collections.Generic.List[object]]::new()
  $samples = [System.Collections.Generic.List[object]]::new()
  $findings = [System.Collections.Generic.List[object]]::new()
  $obs = @{ approval = $null }
  [void](Start-AndAttachNeoShell -LaunchExePath $exePath -Invocations $launches)
  $installedShellPid = $script:appProcess.Id
  $serverId = Get-LatestOwnedHostPidForShell $installedShellPid
  # Publish the mutable verdict before any assertions can throw. Unknown checks remain null.
  $verdict = @{
    sessionId = $sessionId; shellPid = $installedShellPid; hostPid = $serverId
    shellExited = $null; hostExited = $null; growthStopped = $null; noSidecars = $null; continued = $null
  }
  $script:residentExtraPayload = [ordered]@{
    phase = $config.phase; dataDir = $DataDir; shellInvocations = $launches.ToArray()
    stopResume = $verdict
    extraArtifacts = @{ tasklistAfterStop = 'diagnostics/tasklist-after-stop.txt'; timeline = 'diagnostics/timeline.json'
      observations = 'diagnostics/observations.json'; directory = 'diagnostics/before-reopen.json'
      events = 'diagnostics/writer.ndjson'; model = 'diagnostics/loopback-model-stub.json' }
  }
  $script:failureStage = 'step-execution'
  $observerArgs = @((Join-Path $scriptRoot 'observe-checklist.mjs'), $script:hostRoot, $DataDir, $eventsFile, $sessionId) |
    ForEach-Object { '"{0}"' -f $_ }
  $observer = Start-Process node.exe -ArgumentList $observerArgs -WindowStyle Hidden -PassThru
  try {
    $deadline = [DateTime]::UtcNow.AddSeconds(10)
    while (!(Test-Path -LiteralPath $eventsFile)) {
      if ($observer.HasExited -or [DateTime]::UtcNow -gt $deadline) { throw 'Event observer unavailable' }
      Start-Sleep -Milliseconds 100
    }

    Focus-AppWindow
    # A char-by-char leading slash can be consumed by the shortcut menu.
    # Insert one edit through the focused WebView and verify its visible value before Enter.
    [void](Get-StopDom focus)
    $inserted = Invoke-DomScript -Arguments @($config.prompt) -Script @"
      const editor = document.querySelector('[data-testid="chat-composer-textarea"]');
      return !!editor && editor === document.activeElement && editor.isContentEditable &&
        document.execCommand('insertText', false, arguments[0]);
"@
    if (!$inserted) { throw 'Unable to enter skill in focused composer' }
    $deadline = [DateTime]::UtcNow.AddSeconds(3)
    do {
      Start-Sleep -Milliseconds 100
      $obs.prompt = (Get-StopDom).composer
    } until ($obs.prompt -ceq $config.prompt -or [DateTime]::UtcNow -gt $deadline)
    if ($obs.prompt -cne $config.prompt) { throw 'Wrong skill prompt' }
    [void](Send-AppKeys -Keys '{ENTER}')
    $deadline = [DateTime]::UtcNow.AddSeconds(30)
    do {
      Start-Sleep -Milliseconds 250
      $status = Invoke-LoopbackStub GET '/__stub/status'
      $dom = Get-StopDom
      if ([DateTime]::UtcNow -gt $deadline) { throw 'No active skill request' }
    } until ($dom.active -and $status.activeCount -eq 1 -and $status.activeRequests[0].requestId -eq $status.skillRequestId)
    $obs.skill = Get-ChecklistRun
    if ($obs.skill.status -ne 'running') { throw 'Skill not running' }
    $obs.skillRequestId = $status.skillRequestId
    Save-StopScreen $dom
    [void](Get-StopDom focus)
    [void](Send-AppKeys -Keys $config.steer)
    Start-Sleep -Milliseconds 350
    $steer = Get-StopDom
    if ((Get-ChecklistRun).runId -ne $obs.skill.runId -or $steer.composer -cne $config.steer) { throw 'Active steer not visible' }
    Save-StopScreen $steer
    [void](Send-AppKeys -Keys '^{ENTER}')
    $obs.turnId = Wait-ChecklistWriter
    Add-StopSample -1
    Start-Sleep -Milliseconds 750
    Save-StopScreen (Get-StopDom)
    $dialog = Request-PackagedQuitAndWaitForDialog -ExpectedButtonCount 2
    $button = @($dialog.ButtonElements | Where-Object { $_.Label -in @('Stop and Quit', '停止并退出') })[0]
    $obs.dialog = @{ pid = $dialog.Element.Current.ProcessId; handle = $dialog.Handle.ToInt64()
      title = $dialog.Title; buttons = $dialog.Buttons; clicked = $button.Label; body = $dialog.BodyText }
    if ($obs.dialog.pid -ne $installedShellPid -or !$button.Element.Current.IsEnabled) { throw 'Wrong quit dialog' }
    Save-StopScreen (Get-StopDom) "$($dialog.Title) $($dialog.BodyText) $($dialog.Buttons)"
    $obs.active = Get-ChecklistRun
    $obs.guard = Get-HostQuitGuardSnapshot
    Add-StopSample 0
    $ends = @(Read-WriterReceipts | Where-Object type -eq 'tool_call_end')
    if ($ends.Count -or $obs.active.runId -ne $obs.skill.runId -or $obs.active.status -ne 'running' -or
        $obs.guard.activeRuns -lt 1 -or $samples[1].bytes -le $samples[0].bytes -or
        $samples[1].processes.Count -ne 2 -or $observer.HasExited) { throw 'Writer no longer active' }
    Write-ScenarioLog "Stop=$($obs.dialog | ConvertTo-Json -Compress) shell=$installedShellPid host=$serverId"
    $verdict.runId = $obs.skill.runId
    $verdict.turnId = $obs.turnId
    $verdict.button = $obs.dialog.clicked
    $obs.clickedAt = [DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds()
    Save-StopJson 'observations.json' $obs
    Invoke-UiaButton -ButtonElement $button.Element
    Measure-StopExit
  } finally {
    if (!$observer.HasExited) { $observer.Kill() }
  }

  [void](Start-AndAttachNeoShell -LaunchExePath $exePath -Invocations $launches)
  $obs.reopenedHost = Get-LatestOwnedHostPidForShell $script:appProcess.Id
  $deadline = [DateTime]::UtcNow.AddSeconds(25)
  do {
    Start-Sleep -Milliseconds 250
    $dom = Get-StopDom
    if ([DateTime]::UtcNow -gt $deadline) { throw 'Missing stopped notice or Continue' }
  } until ($dom.notice -and $dom.button -and $dom.composer -ceq '')
  $obs.parked = Get-ChecklistRun
  if ($obs.parked.interruptCause -cne 'user_stop' -or $obs.parked.status -ne 'waiting' -or $obs.parked.runId -ne $obs.skill.runId) { throw 'Wrong parked task' }
  Save-StopScreen $dom
  $obs.continueAt = [DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds()
  $obs.action = Get-StopDom continue
  $deadline = [DateTime]::UtcNow.AddSeconds(45)
  do {
    Start-Sleep -Milliseconds 300
    $obs.resumed = Get-ChecklistRun
    $dom = Get-StopDom
    if ([DateTime]::UtcNow -gt $deadline) { throw 'Original task did not complete after Continue' }
  } until ($obs.resumed.status -eq 'completed' -and !$dom.button -and !$dom.notice -and !$dom.active)
  Save-StopScreen $dom
  $obs.screens = $screens.ToArray()
  Save-StopJson 'observations.json' $obs
  Write-ScenarioLog "Continue session=$sessionId run=$($obs.resumed.runId) status=$($obs.resumed.status)"
  Invoke-IdleQuitNow
  $verdict.continued = $obs.resumed.runId -ceq $verdict.runId
  $script:residentExtraPayload.shellInvocations = $launches.ToArray()
  $script:residentExtraPayload.screenHygiene = @{
    checkedStepIds = @($config.steps | ForEach-Object { $_.id })
    findings = $findings.ToArray(); clean = !$findings.Count
  }
  return $script:residentExtraPayload
}
