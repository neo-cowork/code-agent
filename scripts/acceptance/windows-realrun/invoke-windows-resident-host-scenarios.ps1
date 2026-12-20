# Focused scenario flows for Windows resident-host baseline and attach GUI realruns.
# Dot-sourced by invoke-windows-gui-scenario.ps1.

. (Join-Path $scriptRoot 'invoke-windows-resident-host-helpers.ps1')

function Invoke-BaselineResidentHostScenario {
  param($Staged)
  $scenarioSpec = $spec.scenarios.$Scenario
  $shellInvocations = [System.Collections.Generic.List[object]]::new()
  $hygieneFindings = [System.Collections.Generic.List[object]]::new()
  $knownRunIds = [System.Collections.Generic.HashSet[string]]::new()
  $lockPath = Join-Path $DataDir 'daemon.pid'

  [void](Start-AndAttachNeoShell -LaunchExePath $Staged.exePath -Invocations $shellInvocations)
  $firstShellPid = [int]$script:appProcess.Id
  $ownedHostPid = Get-LatestOwnedHostPidForShell -ShellPid $firstShellPid
  $cimObs = Invoke-ProductionCimProbe -TargetPid $ownedHostPid -NonAsciiMarker $Staged.nonAsciiMarker

  $script:failureStage = 'step-execution'
  $task1 = Start-ControlledMeetingNotesTask -PromptText ([string]$spec.controlledTask.baselinePrompts.continuity) -KnownRunIds $knownRunIds

  # Step 1: Two-button dialog + Cancel
  $s1Spec = $scenarioSpec.steps[0]
  $dlg1 = Request-PackagedQuitAndWaitForDialog -ExpectedButtonCount 2
  $native1 = Get-NativeWindowObservation -Label $s1Spec.id
  $shot1 = Save-FullScreenPng -RelativePath $s1Spec.screenshot
  Audit-StepUserScreenHygiene -StepId $s1Spec.id -DialogText "$($dlg1.Title)`n$($dlg1.BodyText)" -Findings $hygieneFindings
  $cancelBtn = @($dlg1.ButtonElements | Where-Object { $_.Label -in @('取消', 'Cancel') })[0]
  Invoke-UiaButton -ButtonElement $cancelBtn.Element
  $cancelClosed = Wait-QuitDialogDestroyed -Handle $dlg1.Handle
  $activeAfterCancel = Test-TaskRemainsActive -Task $task1
  [void](Get-NativeWindowObservation -Label "$($s1Spec.id)-after")
  $stepResults.Add([ordered]@{
    id                   = $s1Spec.id
    assertedScreen       = $s1Spec.assertedScreen
    passed               = [bool]($cancelClosed -and $activeAfterCancel)
    screenshot           = $shot1.path
    screenshotSha256     = $shot1.sha256
    screenshotDimensions = [ordered]@{ width = $shot1.width; height = $shot1.height }
    foreground           = [ordered]@{ appProcessId = $firstShellPid; appWindowHandle = $dlg1.Handle.ToInt64(); foregroundWindowHandle = $dlg1.Handle.ToInt64() }
    dialog               = [ordered]@{ detected = $true; className = '#32770'; processId = $firstShellPid; title = $dlg1.Title; buttons = $dlg1.Buttons; action = 'cancel-button' }
    dialogDismiss        = [ordered]@{ gesture = 'cancel-button'; dialogHandle = $dlg1.Handle.ToInt64(); dialogClosed = $cancelClosed; taskStillActive = [bool]$activeAfterCancel; activeRunId = $task1.runId }
    nativeWindow         = $native1
    observedAt           = [DateTime]::UtcNow.ToString('o')
  })

  # Step 2: Escape keeps task active
  $s2Spec = $scenarioSpec.steps[1]
  $dlg2 = Request-PackagedQuitAndWaitForDialog -ExpectedButtonCount 2
  [void](Get-NativeWindowObservation -Label "$($s2Spec.id)-before")
  Focus-DialogWindow -DialogHandle $dlg2.Handle
  $fgEsc = Send-AppKeys -Keys '{ESC}' -ExpectedWindowHandle $dlg2.Handle
  $closedAfterEsc = Wait-QuitDialogDestroyed -Handle $dlg2.Handle
  $activeAfterEsc = Test-TaskRemainsActive -Task $task1
  $native2 = Get-NativeWindowObservation -Label $s2Spec.id
  $shot2 = Save-FullScreenPng -RelativePath $s2Spec.screenshot
  Audit-StepUserScreenHygiene -StepId $s2Spec.id -DialogText '' -Findings $hygieneFindings
  $stepResults.Add([ordered]@{
    id                   = $s2Spec.id
    assertedScreen       = $s2Spec.assertedScreen
    passed               = [bool]($closedAfterEsc -and $activeAfterEsc)
    screenshot           = $shot2.path
    screenshotSha256     = $shot2.sha256
    screenshotDimensions = [ordered]@{ width = $shot2.width; height = $shot2.height }
    dialogDismiss        = [ordered]@{ gesture = 'escape'; dialogHandle = $dlg2.Handle.ToInt64(); foregroundBeforeKey = $fgEsc.foregroundWindowHandle; dialogClosed = $closedAfterEsc; taskStillActive = [bool]$activeAfterEsc; activeRunId = $task1.runId }
    nativeWindow         = $native2
    observedAt           = [DateTime]::UtcNow.ToString('o')
  })

  # Step 3: Title-bar X keeps task active, then complete continuityTask
  $s3Spec = $scenarioSpec.steps[2]
  $dlg3 = Request-PackagedQuitAndWaitForDialog -ExpectedButtonCount 2
  [void](Get-NativeWindowObservation -Label "$($s3Spec.id)-before")
  if ($dlg3.TitleCloseBtn) {
    Invoke-UiaButton -ButtonElement $dlg3.TitleCloseBtn
  } else {
    $winPat = $dlg3.Element.GetCurrentPattern([System.Windows.Automation.WindowPattern]::Pattern)
    ([System.Windows.Automation.WindowPattern]$winPat).Close()
  }
  $closedAfterX = Wait-QuitDialogDestroyed -Handle $dlg3.Handle
  $activeAfterX = Test-TaskRemainsActive -Task $task1
  $native3 = Get-NativeWindowObservation -Label $s3Spec.id
  $shot3 = Save-FullScreenPng -RelativePath $s3Spec.screenshot
  Audit-StepUserScreenHygiene -StepId $s3Spec.id -DialogText '' -Findings $hygieneFindings
  [void](Release-AndWaitTaskCompleted -RunId $task1.runId)
  $stepResults.Add([ordered]@{
    id                   = $s3Spec.id
    assertedScreen       = $s3Spec.assertedScreen
    passed               = [bool]($closedAfterX -and $activeAfterX)
    screenshot           = $shot3.path
    screenshotSha256     = $shot3.sha256
    screenshotDimensions = [ordered]@{ width = $shot3.width; height = $shot3.height }
    dialogDismiss        = [ordered]@{ gesture = 'titlebar-close-x'; dialogHandle = $dlg3.Handle.ToInt64(); dialogClosed = $closedAfterX; taskStillActive = [bool]$activeAfterX; activeRunId = $task1.runId }
    nativeWindow         = $native3
    observedAt           = [DateTime]::UtcNow.ToString('o')
  })

  # Step 4: Isolated default Enter attempt
  $s4Spec = $scenarioSpec.steps[3]
  $task2 = Start-ControlledMeetingNotesTask -PromptText ([string]$spec.controlledTask.baselinePrompts.enterAttempt) -KnownRunIds $knownRunIds
  $dlg4 = Request-PackagedQuitAndWaitForDialog -ExpectedButtonCount 2
  Focus-DialogWindow -DialogHandle $dlg4.Handle
  [void](Get-NativeWindowObservation -Label "$($s4Spec.id)-before")
  $enterAt = Record-ActiveTaskRequest -Task $task2 -Action 'baseline-enter'
  $fgEnter = Send-AppKeys -Keys '{ENTER}' -ExpectedWindowHandle $dlg4.Handle
  $appExitedEnter = $script:appProcess.WaitForExit(75000)
  Stop-ActiveEdgeDriver
  Start-Sleep -Milliseconds 800
  $hostExitedEnter = -not (Test-ProcessAliveInTasklist -TargetPid $ownedHostPid)
  $enterRequest = Wait-StoppedTaskRequest -Task $task2 -Action 'baseline-enter' -ActionAt $enterAt -DialogHandle ($dlg4.Handle.ToInt64())
  $native4 = Get-NativeWindowObservation -Label $s4Spec.id
  $shot4 = Save-FullScreenPng -RelativePath $s4Spec.screenshot
  Audit-StepUserScreenHygiene -StepId $s4Spec.id -DialogText '' -Findings $hygieneFindings
  $stepResults.Add([ordered]@{
    id                   = $s4Spec.id
    assertedScreen       = $s4Spec.assertedScreen
    passed               = [bool]($appExitedEnter -and $hostExitedEnter)
    screenshot           = $shot4.path
    screenshotSha256     = $shot4.sha256
    screenshotDimensions = [ordered]@{ width = $shot4.width; height = $shot4.height }
    stoppedRequest       = $enterRequest
    enterAttempt         = [ordered]@{ gesture = 'default-enter'; dialogHandle = $dlg4.Handle.ToInt64(); foregroundBeforeKey = $fgEnter.foregroundWindowHandle; activeRunId = $task2.runId; resolvedAction = 'stop-and-quit'; appExited = [bool]$appExitedEnter; hostExited = [bool]$hostExitedEnter }
    nativeWindow         = $native4
    observedAt           = [DateTime]::UtcNow.ToString('o')
  })

  # Step 5: Explicit Stop and Exit + clean reopen with no stale daemon cleanup
  $s5Spec = $scenarioSpec.steps[4]
  [void](Start-AndAttachNeoShell -LaunchExePath $Staged.exePath -Invocations $shellInvocations)
  $stopShellPid = [int]$script:appProcess.Id
  $stopHostPid = Get-LatestOwnedHostPidForShell -ShellPid $stopShellPid
  $task3 = Start-ControlledMeetingNotesTask -PromptText ([string]$spec.controlledTask.baselinePrompts.explicitStop) -KnownRunIds $knownRunIds
  $dlg5 = Request-PackagedQuitAndWaitForDialog -ExpectedButtonCount 2
  $quitBtn = @($dlg5.ButtonElements | Where-Object { $_.Label -in @('停止并退出', 'Stop and Quit') })[0]
  [void](Get-NativeWindowObservation -Label "$($s5Spec.id)-before")
  $stopAt = Record-ActiveTaskRequest -Task $task3 -Action 'baseline-stop'
  Invoke-UiaButton -ButtonElement $quitBtn.Element
  $appExitedStop = $script:appProcess.WaitForExit(75000)
  Stop-ActiveEdgeDriver
  Start-Sleep -Milliseconds 800
  $hostExitedStop = -not (Test-ProcessAliveInTasklist -TargetPid $stopHostPid)
  $stopRequest = Wait-StoppedTaskRequest -Task $task3 -Action 'baseline-stop' -ActionAt $stopAt -DialogHandle ($dlg5.Handle.ToInt64())
  Save-PostStopTasklistSnapshot

  [void](Start-AndAttachNeoShell -LaunchExePath $Staged.exePath -Invocations $shellInvocations)
  $reopenedAppPid = [int]$script:appProcess.Id
  $reopenedHostPid = Get-LatestOwnedHostPidForShell -ShellPid $reopenedAppPid
  $lockObserved = Test-Path -LiteralPath $lockPath
  $hasAttachEvent = @(Get-ShellEventsRecords | Where-Object { $_.event -eq 'desktop-shell-attached-daemon' }).Count -gt 0
  $noStaleCleanup = (-not $lockObserved) -and (-not $hasAttachEvent)
  $native5 = Get-NativeWindowObservation -Label $s5Spec.id
  $shot5 = Save-FullScreenPng -RelativePath $s5Spec.screenshot
  Audit-StepUserScreenHygiene -StepId $s5Spec.id -DialogText '' -Findings $hygieneFindings

  $tlLive = (& tasklist.exe /v /fo csv 2>&1 | Out-String)
  $script:tasklistExitCode = $LASTEXITCODE
  Write-Utf8NoBom -Path $tasklistOutPath -Content $tlLive
  Invoke-IdleQuitNow

  $step5Passed = $appExitedStop -and $hostExitedStop -and $noStaleCleanup
  $stepResults.Add([ordered]@{
    id                   = $s5Spec.id
    assertedScreen       = $s5Spec.assertedScreen
    passed               = [bool]$step5Passed
    screenshot           = $shot5.path
    screenshotSha256     = $shot5.sha256
    screenshotDimensions = [ordered]@{ width = $shot5.width; height = $shot5.height }
    stoppedRequest       = $stopRequest
    reopen               = [ordered]@{ dataDir = $DataDir; reopenedAppPid = $reopenedAppPid; reopenedHostPid = $reopenedHostPid; activeSessionId = [string]$spec.seededConversation.sessionId; daemonLockObserved = [bool]$lockObserved; noStaleDaemonCleanup = [bool]$noStaleCleanup }
    nativeWindow         = $native5
    observedAt           = [DateTime]::UtcNow.ToString('o')
  })

  return [ordered]@{
    phase            = 'baseline'
    dataDir          = $DataDir
    shellInvocations = $shellInvocations.ToArray()
    screenHygiene    = [ordered]@{
      checkedStepIds = @($scenarioSpec.steps | ForEach-Object { $_.id })
      clean          = ($hygieneFindings.Count -eq 0)
      findings       = $hygieneFindings.ToArray()
    }
    baseline         = [ordered]@{
      ownedHostPid         = $ownedHostPid
      daemonLockObserved   = [bool]$lockObserved
      noStaleDaemonCleanup = [bool]$noStaleCleanup
      cimProbe             = $cimObs
      tasks                = [ordered]@{
        continuityTask = [ordered]@{
          sessionId = $task1.sessionId; runId = $task1.runId; prompt = $task1.prompt
          activeAtQuitDecision = $true; quitGuardActiveRuns = $task1.quitGuardActiveRuns; loopbackActiveRequests = $task1.loopbackActiveRequests
          activeAfterCancel = [bool]$activeAfterCancel; activeAfterEscape = [bool]$activeAfterEsc; activeAfterTitleBarX = [bool]$activeAfterX
          terminalStatus = 'completed'; completionMarkerObserved = $true
        }
        enterAttemptTask = [ordered]@{
          sessionId = $task2.sessionId; runId = $task2.runId; prompt = $task2.prompt
          activeAtQuitDecision = $true; quitGuardActiveRuns = $task2.quitGuardActiveRuns
          defaultEnterAction = 'stop-and-quit'; appExitedOnEnter = [bool]$appExitedEnter; hostExitedOnEnter = [bool]$hostExitedEnter; terminalOutcome = $enterRequest.terminalOutcome; requestId = $task2.requestId
        }
        explicitStopTask = [ordered]@{
          sessionId = $task3.sessionId; runId = $task3.runId; prompt = $task3.prompt
          activeAtQuitDecision = $true; quitGuardActiveRuns = $task3.quitGuardActiveRuns
          explicitStopAppPid = $stopShellPid; explicitStopHostPid = $stopHostPid
          appExitedOnStop = [bool]$appExitedStop; hostExitedOnStop = [bool]$hostExitedStop; terminalOutcome = $stopRequest.terminalOutcome; requestId = $task3.requestId
        }
      }
    }
    extraArtifacts   = [ordered]@{
      tasklistAfterStop = 'diagnostics/tasklist-after-stop.txt'
      cimProbeStdout    = 'diagnostics/cim-probe-stdout.txt'
      cimProbeStderr    = 'diagnostics/cim-probe-stderr.txt'
      cimProbeExit      = 'diagnostics/cim-probe-exit.txt'
    }
  }
}

function Invoke-AttachResidentHostScenario {
  param($Staged, $InstalledDaemon, $Installation)
  $scenarioSpec = $spec.scenarios.$Scenario
  $shellInvocations = [System.Collections.Generic.List[object]]::new()
  $hygieneFindings = [System.Collections.Generic.List[object]]::new()
  $knownRunIds = [System.Collections.Generic.HashSet[string]]::new()
  $lockPath = Join-Path $DataDir 'daemon.pid'

  [void](Start-AndAttachNeoShell -LaunchExePath $Staged.exePath -Invocations $shellInvocations)
  $firstShellPid = [int]$script:appProcess.Id
  $daemonPid1 = if ($InstalledDaemon) { $InstalledDaemon.targetPid } else { Get-LatestOwnedHostPidForShell -ShellPid $firstShellPid }
  $cimBefore = Invoke-ProductionCimProbe -TargetPid $daemonPid1 -NonAsciiMarker $Staged.nonAsciiMarker -Capture cim-probe-before-reopen
  $lockBeforeRaw = Get-CheckedDaemonLock -ExpectedPid $daemonPid1 -Cim $cimBefore
  Write-Utf8NoBom -Path (Join-Path $diagnosticsDir 'daemon-pid-before-reopen.json') -Content $lockBeforeRaw
  $lockBefore = $lockBeforeRaw | ConvertFrom-Json

  $script:failureStage = 'step-execution'
  $prompts = $spec.controlledTask.attachPrompts
  $prompt = if ($InstalledDaemon) { $scenarioSpec.prompt } else { $prompts.backgroundContinue }
  $task1 = Start-ControlledMeetingNotesTask -PromptText $prompt -KnownRunIds $knownRunIds
  if ($InstalledDaemon) {
    $csv = (& tasklist.exe /v /fo csv 2>&1 | Out-String)
    if ($LASTEXITCODE -ne 0) { throw 'Before-reopen tasklist failed' }
    Write-Utf8NoBom -Path (Join-Path $diagnosticsDir 'tasklist-before-reopen.txt') -Content $csv
    $before = Save-UnicodeObservation $task1 'pre-reopen' $daemonPid1 $firstShellPid $csv
  }

  # Step 1: Three-button dialog + Continue in Background
  $s1Spec = $scenarioSpec.steps[0]
  $script:appProcess.Refresh()
  $shellHandle = $script:appProcess.MainWindowHandle
  $dlg1 = Request-PackagedQuitAndWaitForDialog -ExpectedButtonCount 3
  $native1 = Get-NativeWindowObservation -Label $s1Spec.id
  $shot1 = Save-FullScreenPng -RelativePath $s1Spec.screenshot
  Audit-StepUserScreenHygiene -StepId $s1Spec.id -DialogText "$($dlg1.Title)`n$($dlg1.BodyText)" -Findings $hygieneFindings
  $bgBtn = @($dlg1.ButtonElements | Where-Object { $_.Label -in @('后台继续', 'Keep Running in Background') })[0]
  Invoke-UiaButton -ButtonElement $bgBtn.Element
  Start-Sleep -Milliseconds 600
  $stepResults.Add([ordered]@{
    id                   = $s1Spec.id
    assertedScreen       = $s1Spec.assertedScreen
    passed               = $true
    screenshot           = $shot1.path
    screenshotSha256     = $shot1.sha256
    screenshotDimensions = [ordered]@{ width = $shot1.width; height = $shot1.height }
    foreground           = [ordered]@{ appProcessId = $firstShellPid; appWindowHandle = $dlg1.Handle.ToInt64(); foregroundWindowHandle = $dlg1.Handle.ToInt64() }
    dialog               = [ordered]@{ detected = $true; className = '#32770'; processId = $firstShellPid; title = $dlg1.Title; buttons = $dlg1.Buttons; action = 'continue-in-background' }
    nativeWindow         = $native1
    observedAt           = [DateTime]::UtcNow.ToString('o')
  })

  # Step 2: Close & reopen shell, verify same daemon PID + startTime and continuing task
  $s2Spec = $scenarioSpec.steps[1]
  $script:appProcess.Refresh()
  if (-not $script:appProcess.HasExited) {
    $relaunch = Wait-SingleInstanceWake -Handle $shellHandle -LaunchExePath $Staged.exePath -Invocations $shellInvocations
  } else {
    [void](Start-AndAttachNeoShell -LaunchExePath $Staged.exePath -Invocations $shellInvocations)
    $relaunch = [ordered]@{ mode = 'new-shell'; shellPid = [int]$script:appProcess.Id; launchPid = [int]$script:appProcess.Id }
  }

  $cimAfter = Invoke-ProductionCimProbe -TargetPid $daemonPid1 -NonAsciiMarker $Staged.nonAsciiMarker -Capture cim-probe-after-reopen
  $lockAfterRaw = Get-CheckedDaemonLock -ExpectedPid $daemonPid1 -Cim $cimAfter -PreviousStart $cimBefore.parsedTimestamp
  Write-Utf8NoBom -Path (Join-Path $diagnosticsDir 'daemon-pid-after-reopen.json') -Content $lockAfterRaw
  $lockAfter = $lockAfterRaw | ConvertFrom-Json
  $qgAfterReopen = Get-HostQuitGuardSnapshot
  $stillRunningAfterReopen = Test-TaskRemainsActive -Task $task1
  $tlContinuing = (& tasklist.exe /v /fo csv 2>&1 | Out-String)
  $script:tasklistExitCode = $LASTEXITCODE
  Write-Utf8NoBom -Path $tasklistOutPath -Content $tlContinuing
  if ($InstalledDaemon) {
    $after = Save-UnicodeObservation $task1 'post-reopen' $daemonPid1 $relaunch.shellPid $tlContinuing
  }

  $visibleSessionId = Invoke-DomScript -Script 'return document.querySelector("[data-current-session-id]")?.getAttribute("data-current-session-id");'
  $dom2 = [ordered]@{ activeSessionId = $visibleSessionId; taskStillRunning = [bool]$stillRunningAfterReopen }
  $native2 = Get-NativeWindowObservation -Label $s2Spec.id
  $shot2 = Save-FullScreenPng -RelativePath $s2Spec.screenshot
  Audit-StepUserScreenHygiene -StepId $s2Spec.id -DialogText '' -Findings $hygieneFindings
  $stepResults.Add([ordered]@{
    id                   = $s2Spec.id
    assertedScreen       = $s2Spec.assertedScreen
    passed               = [bool]($stillRunningAfterReopen -and ([int]$lockAfter.pid -eq $daemonPid1))
    screenshot           = $shot2.path
    screenshotSha256     = $shot2.sha256
    screenshotDimensions = [ordered]@{ width = $shot2.width; height = $shot2.height }
    dom                  = $dom2
    reopen               = [ordered]@{ daemonPid = [int]$lockAfter.pid; activeRunId = $task1.runId; relaunch = $relaunch }
    nativeWindow         = $native2
    observedAt           = [DateTime]::UtcNow.ToString('o')
  })

  # Step 3: Release continuing task and prove same-run completion
  $s3Spec = $scenarioSpec.steps[2]
  $dom3 = Release-AndWaitTaskCompleted -RunId $task1.runId
  $native3 = Get-NativeWindowObservation -Label $s3Spec.id
  $shot3 = Save-FullScreenPng -RelativePath $s3Spec.screenshot
  Audit-StepUserScreenHygiene -StepId $s3Spec.id -DialogText '' -Findings $hygieneFindings
  $stepResults.Add([ordered]@{
    id                   = $s3Spec.id
    assertedScreen       = $s3Spec.assertedScreen
    passed               = [bool]$dom3.completionMarkerVisible
    screenshot           = $shot3.path
    screenshotSha256     = $shot3.sha256
    screenshotDimensions = [ordered]@{ width = $shot3.width; height = $shot3.height }
    dom                  = $dom3
    completion           = [ordered]@{ runId = $task1.runId; terminalStatus = 'completed' }
    nativeWindow         = $native3
    observedAt           = [DateTime]::UtcNow.ToString('o')
  })

  $payload = [ordered]@{
    phase            = 'attach'
    dataDir          = $DataDir
    attach           = [ordered]@{
      cimBeforeReopen  = $cimBefore
      cimAfterReopen   = $cimAfter
      reopenIdentity   = [ordered]@{
        preReopen  = [ordered]@{ daemonPid = $daemonPid1; lockStartTime = [string]$lockBefore.startTime; cimStartTime = $cimBefore.parsedTimestamp }
        postReopen = [ordered]@{ daemonPid = [int]$lockAfter.pid; lockStartTime = [string]$lockAfter.startTime; cimStartTime = $cimAfter.parsedTimestamp }
      }
      tasks            = [ordered]@{
        continuingTask   = [ordered]@{
          sessionId = $task1.sessionId; preReopenRunId = $task1.runId; postReopenRunId = $task1.runId; completedRunId = $task1.runId
          activeAtQuitDecision = $true; quitGuardActiveRunsBeforeQuit = $task1.quitGuardActiveRuns; loopbackActiveRequestsBeforeQuit = $task1.loopbackActiveRequests
          activeAfterReopen = [bool]$stillRunningAfterReopen; quitGuardActiveRunsAfterReopen = [int]$qgAfterReopen.activeRuns
          terminalStatus = 'completed'; completionMarkerObserved = $true
        }
      }
    }
    extraArtifacts   = [ordered]@{
      tasklistAfterStop      = 'diagnostics/tasklist-after-stop.txt'
      cimBeforeReopenStdout  = 'diagnostics/cim-probe-before-reopen-stdout.txt'
      cimBeforeReopenStderr  = 'diagnostics/cim-probe-before-reopen-stderr.txt'
      cimBeforeReopenExit    = 'diagnostics/cim-probe-before-reopen-exit.txt'
      cimAfterReopenStdout   = 'diagnostics/cim-probe-after-reopen-stdout.txt'
      cimAfterReopenStderr   = 'diagnostics/cim-probe-after-reopen-stderr.txt'
      cimAfterReopenExit     = 'diagnostics/cim-probe-after-reopen-exit.txt'
      daemonLockBeforeReopen = 'diagnostics/daemon-pid-before-reopen.json'
      daemonLockAfterReopen  = 'diagnostics/daemon-pid-after-reopen.json'
    }
  }
  if ($InstalledDaemon) {
    Add-AttachObservations $payload $shellInvocations $hygieneFindings
    return Complete-NonAsciiPathScenario $payload $Installation $before $after $task1
  }

  # Ensure an attached shell (desktop-shell-attached-daemon) for Step 4 Stop and Exit
  $currentShellPid = [int]$script:appProcess.Id
  $alreadyAttached = @(Get-ShellEventsRecords | Where-Object {
    $_.event -eq 'desktop-shell-attached-daemon' -and [int]$_.pid -eq $currentShellPid
  }).Count -gt 0
  $expectedDaemon = $cimBefore
  if (-not $alreadyAttached) {
    Invoke-IdleQuitNow
    $expectedDaemon = Start-StandalonePackagedDaemon -StageDir $Staged.stageDir
    [void](Start-AndAttachNeoShell -LaunchExePath $Staged.exePath -Invocations $shellInvocations)
  }

  $attachedShellPid = [int]$script:appProcess.Id
  $cimAttached = Invoke-ProductionCimProbe -TargetPid $expectedDaemon.targetPid -NonAsciiMarker $Staged.nonAsciiMarker -Capture cim-attached
  $attachLock = (Get-CheckedDaemonLock -ExpectedPid $expectedDaemon.targetPid -Cim $cimAttached -PreviousStart $expectedDaemon.parsedTimestamp) | ConvertFrom-Json
  $attachedDaemonPid = [int]$attachLock.pid
  $attachedDaemonStart = [string]$attachLock.startTime

  # Step 4: Stop and Exit from attached shell with active task
  $s4Spec = $scenarioSpec.steps[3]
  $task2 = Start-ControlledMeetingNotesTask -PromptText ([string]$spec.controlledTask.attachPrompts.attachedStop) -KnownRunIds $knownRunIds
  $dlg4 = Request-PackagedQuitAndWaitForDialog -ExpectedButtonCount 3
  $native4 = Get-NativeWindowObservation -Label $s4Spec.id
  $shot4 = Save-FullScreenPng -RelativePath $s4Spec.screenshot
  Audit-StepUserScreenHygiene -StepId $s4Spec.id -DialogText "$($dlg4.Title)`n$($dlg4.BodyText)" -Findings $hygieneFindings
  $stopBtn = @($dlg4.ButtonElements | Where-Object { $_.Label -in @('停止并退出', 'Stop and Quit') })[0]
  $attachedStopAt = Record-ActiveTaskRequest -Task $task2 -Action 'attached-stop'
  Invoke-UiaButton -ButtonElement $stopBtn.Element

  $shellExited = $script:appProcess.WaitForExit(85000)
  Stop-ActiveEdgeDriver
  $daemonExitDeadline = [DateTime]::UtcNow.AddSeconds(10)
  while ((Test-ProcessAliveInTasklist -TargetPid $attachedDaemonPid) -and ([DateTime]::UtcNow -lt $daemonExitDeadline)) {
    Start-Sleep -Milliseconds 250
  }
  $daemonExitedByProduct = -not (Test-ProcessAliveInTasklist -TargetPid $attachedDaemonPid)
  if ($script:residentDaemonProcess) { $script:residentDaemonProcess.Refresh() }
  $attachedStopRequest = Wait-StoppedTaskRequest -Task $task2 -Action 'attached-stop' -ActionAt $attachedStopAt -DialogHandle ($dlg4.Handle.ToInt64())
  Save-PostStopTasklistSnapshot

  $stepResults.Add([ordered]@{
    id                   = $s4Spec.id
    assertedScreen       = $s4Spec.assertedScreen
    passed               = [bool]($shellExited -and $daemonExitedByProduct)
    screenshot           = $shot4.path
    screenshotSha256     = $shot4.sha256
    screenshotDimensions = [ordered]@{ width = $shot4.width; height = $shot4.height }
    foreground           = [ordered]@{ appProcessId = $attachedShellPid; appWindowHandle = $dlg4.Handle.ToInt64(); foregroundWindowHandle = $dlg4.Handle.ToInt64() }
    stoppedRequest       = $attachedStopRequest
    dialog               = [ordered]@{ detected = $true; className = '#32770'; processId = $attachedShellPid; title = $dlg4.Title; buttons = $dlg4.Buttons; action = 'stop-and-quit' }
    nativeWindow         = $native4
    observedAt           = [DateTime]::UtcNow.ToString('o')
  })

  # Step 5: Observe product cleanup of daemon.pid before harness teardown
  $s5Spec = $scenarioSpec.steps[4]
  $cleanupMechanism = 'direct-on-stop'
  if (Test-Path -LiteralPath $lockPath) {
    $cleanupMechanism = 'product-reopen-takeover-and-release'
    [void](Start-AndAttachNeoShell -LaunchExePath $Staged.exePath -Invocations $shellInvocations)
    Invoke-IdleQuitNow
  }
  $existsAfterProductCleanup = Test-Path -LiteralPath $lockPath

  $cleanupEv = @(Get-ShellEventsRecords | Where-Object {
    $_.event -eq 'desktop-shell-process-cleanup' -and [int]$_.pid -eq $attachedShellPid -and $_.process.owner -eq 'resident-daemon'
  }) | Select-Object -Last 1
  $exitReason = if ($cleanupEv) { [string]$cleanupEv.process.exitReason } else { '' }

  $native5 = Get-NativeWindowObservation -Label $s5Spec.id
  $shot5 = Save-FullScreenPng -RelativePath $s5Spec.screenshot
  Audit-StepUserScreenHygiene -StepId $s5Spec.id -DialogText '' -Findings $hygieneFindings
  $stepResults.Add([ordered]@{
    id                   = $s5Spec.id
    assertedScreen       = $s5Spec.assertedScreen
    passed               = [bool]($daemonExitedByProduct -and (-not $existsAfterProductCleanup) -and (-not [string]::IsNullOrWhiteSpace($exitReason)))
    screenshot           = $shot5.path
    screenshotSha256     = $shot5.sha256
    screenshotDimensions = [ordered]@{ width = $shot5.width; height = $shot5.height }
    nativeWindow         = $native5
    observedAt           = [DateTime]::UtcNow.ToString('o')
  })

  $payload.attach.tasks.attachedStopTask = [ordered]@{
    sessionId = $task2.sessionId; runId = $task2.runId; prompt = $task2.prompt; activeAtQuitDecision = $true
    quitGuardActiveRuns = $task2.quitGuardActiveRuns; terminalOutcome = $attachedStopRequest.terminalOutcome; requestId = $task2.requestId
  }
  $payload.attach.attachedCleanup = [ordered]@{
    attachedShellPid = $attachedShellPid; attachedDaemonPid = $attachedDaemonPid; attachedDaemonStartTime = $attachedDaemonStart
    exitReason = $exitReason; usedTaskkill = $exitReason.Contains('taskkill'); daemonExitedByProduct = [bool]$daemonExitedByProduct
  }
  $payload.attach.daemonPidCleanup = [ordered]@{
    lockPath = $lockPath; cleanupMechanism = $cleanupMechanism
    cleanedByProduct = (-not $existsAfterProductCleanup); existsAfterProductCleanup = [bool]$existsAfterProductCleanup
  }
  Add-AttachObservations $payload $shellInvocations $hygieneFindings
  return $payload
}

function Add-AttachObservations {
  param($Payload, $Invocations, $Findings)
  $Payload.shellInvocations = $Invocations.ToArray()
  $Payload.screenHygiene = [ordered]@{
    checkedStepIds = @($spec.scenarios.$Scenario.steps | ForEach-Object { $_.id })
    clean = ($Findings.Count -eq 0)
    findings = $Findings.ToArray()
  }
}

function Invoke-ResidentHostScenario {
  $phaseName = [string]$spec.scenarios.$Scenario.phase
  if ($Scenario -eq 'resident-host-nonascii-path') {
    . (Join-Path $scriptRoot 'invoke-windows-nonascii-path.ps1')
    return Invoke-NonAsciiPathScenario
  }
  if ($phaseName -eq 'stop-resume') {
    . (Join-Path $scriptRoot 'stop-and-quit-resume.ps1')
    return Invoke-StopAndQuitResume
  }
  $staged = Stage-NonAsciiInstalledApp -InstalledExe $exePath -PhaseName $phaseName
  if ($phaseName -eq 'baseline') { return Invoke-BaselineResidentHostScenario -Staged $staged }
  if ($phaseName -eq 'attach') { return Invoke-AttachResidentHostScenario -Staged $staged }
  throw "Unsupported resident-host scenario phase '$phaseName'"
}
