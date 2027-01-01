# Shared PowerShell helpers for Windows resident-host quit confirmation, CIM identity probe,
# and resident daemon attach lifecycle scenarios.

$script:activeStopRuns = @{}
$script:QUIT_DIALOG_TITLES = @('确定要退出 Agent Neo 吗？', 'Quit Agent Neo?')
$script:HYGIENE_LEAK_PATTERNS = @(
  @{ Category = 'raw-command'; Pattern = 'Get-CimInstance|Win32_Process|taskkill\.exe' },
  @{ Category = 'internal-path'; Pattern = 'webServer\.cjs|daemon\.pid|AppData\\Local\\com\.linchen\.code-agent' },
  @{ Category = 'internal-tool'; Pattern = '\bmcp__[A-Za-z0-9_]+\b|\bread_file\b|\bwrite_file\b' },
  @{ Category = 'internal-state'; Pattern = 'WINDOWS_ATTACH_ENABLED|WINDOWS_LOCK_ENABLED|QuitAnswerAction|terminate_attached_daemon_windows|durable_runs' }
)

function Stop-ActiveEdgeDriver {
  if ($script:driverSessionId -and $script:driverBaseUrl) {
    try {
      [void](Invoke-WebDriverRequest -Method 'DELETE' -Path "/session/$($script:driverSessionId)")
    } catch {}
  }
  $script:driverSessionId = $null
  $script:driverBaseUrl = $null
  if ($script:driverProcess -and -not $script:driverProcess.HasExited) {
    try {
      & taskkill.exe /PID $script:driverProcess.Id /T /F 2>&1 | Out-Null
    } catch {}
  }
  $script:driverProcess = $null
}

function Stage-NonAsciiInstalledApp {
  param([string]$InstalledExe, [string]$PhaseName)
  $srcDir = Split-Path -Parent $InstalledExe
  $exeLeaf = Split-Path -Leaf $InstalledExe
  $nonAsciiLeaf = "AgentNeo-中文路径-$PhaseName"
  $stageDir = Join-Path (Split-Path -Parent $DataDir) $nonAsciiLeaf
  if (Test-Path -LiteralPath $stageDir) {
    Remove-Item -LiteralPath $stageDir -Recurse -Force
  }
  New-Item -ItemType Directory -Path $stageDir -Force | Out-Null
  Copy-Item -Path (Join-Path $srcDir '*') -Destination $stageDir -Recurse -Force
  $stagedExe = Join-Path $stageDir $exeLeaf
  if (-not (Test-Path -LiteralPath $stagedExe)) {
    throw "Failed staging installed app into non-ASCII path: $stagedExe"
  }
  return [ordered]@{ exePath = $stagedExe; stageDir = $stageDir; nonAsciiMarker = $nonAsciiLeaf }
}

function Get-ShellEventsRecords {
  $candidates = @(
    (Join-Path (Join-Path $env:LOCALAPPDATA 'com.linchen.code-agent') 'logs\desktop-shell-events.ndjson'),
    (Join-Path (Join-Path $env:APPDATA 'com.linchen.code-agent') 'logs\desktop-shell-events.ndjson')
  )
  $records = [System.Collections.Generic.List[object]]::new()
  foreach ($candidate in $candidates) {
    if ($candidate -and (Test-Path -LiteralPath $candidate)) {
      $lines = Get-Content -LiteralPath $candidate -Encoding UTF8 -ErrorAction SilentlyContinue
      foreach ($line in @($lines)) {
        if (-not [string]::IsNullOrWhiteSpace($line)) {
          try { $records.Add(($line | ConvertFrom-Json)) } catch {}
        }
      }
    }
  }
  return $records.ToArray()
}

function Get-LatestOwnedHostPidForShell {
  param([int]$ShellPid)
  $deadline = [DateTime]::UtcNow.AddSeconds(15)
  while ([DateTime]::UtcNow -lt $deadline) {
    $events = @(Get-ShellEventsRecords | Where-Object {
      $_.event -eq 'desktop-shell-process-started' -and [int]$_.pid -eq $ShellPid -and $_.PSObject.Properties['webServerPid']
    })
    if ($events.Count -gt 0) { return [int]$events[$events.Count - 1].webServerPid }
    Start-Sleep -Milliseconds 250
  }
  throw "Timed out locating desktop-shell-process-started webServerPid for shell pid=$ShellPid"
}

function Test-ProcessAliveInTasklist {
  param([int]$TargetPid)
  $raw = (& tasklist.exe /FI "PID eq $TargetPid" /FO CSV /NH 2>&1 | Out-String)
  foreach ($line in ($raw -split "\r?\n")) {
    $m = [regex]::Match($line.Trim(), '^"([^"]+)","(\d+)"')
    if ($m.Success -and [int]$m.Groups[2].Value -eq $TargetPid) { return $true }
  }
  return $false
}

function Save-PostStopTasklistSnapshot {
  $postStopPath = Join-Path $diagnosticsDir 'tasklist-after-stop.txt'
  $raw = (& tasklist.exe /v /fo csv 2>&1 | Out-String)
  $script:tasklistAfterStopExitCode = $LASTEXITCODE
  Write-Utf8NoBom -Path $postStopPath -Content $raw
  if ($script:tasklistAfterStopExitCode -ne 0) {
    throw "tasklist.exe after Stop and Exit failed with code $($script:tasklistAfterStopExitCode)"
  }
}

function Invoke-LoopbackStub {
  param([string]$Method, [string]$Path, [object]$Body = $null)
  if ([string]::IsNullOrWhiteSpace($LoopbackStubUrl)) {
    throw 'LoopbackStubUrl is required for resident-host scenarios'
  }
  $params = @{
    Method = $Method; Uri = "$LoopbackStubUrl$Path"; UseBasicParsing = $true
    TimeoutSec = 15; ContentType = 'application/json; charset=utf-8'
  }
  if ($null -ne $Body) {
    $params['Body'] = [System.Text.Encoding]::UTF8.GetBytes(($Body | ConvertTo-Json -Depth 8 -Compress))
  }
  return Invoke-RestMethod @params
}

function Resolve-StagedHostRoot {
  param([string]$Stage, [string]$Launch)
  # Only ASCII layout names cross the Windows PowerShell native output boundary.
  $layout = & node (Join-Path $scriptRoot 'resident-preflight.mjs') layout $Stage $Launch
  if ($LASTEXITCODE -ne 0) { throw 'HOST_ROOT_MISSING' }
  if ($layout -eq 'nested') { return (Join-Path $Stage '_up_') }
  if ($layout -eq 'flat') { return $Stage }
  throw 'HOST_ROOT_MISSING'
}

function Get-HostQuitGuardSnapshot {
  $json = & node (Join-Path $scriptRoot 'resident-preflight.mjs') snapshot $script:hostRoot $DataDir
  if ($LASTEXITCODE -ne 0) { throw 'HOST_QUIT_GUARD_UNAVAILABLE' }
  return ($json | ConvertFrom-Json)
}

function Start-IsolatedNeoShell {
  param([string]$LaunchExePath, [System.Collections.Generic.List[object]]$Invocations, [int]$DebugPort = 0)
  if (-not $script:residentDaemonProcess -or $script:residentDaemonProcess.HasExited) {
    $script:hostRoot = Resolve-StagedHostRoot (Split-Path -Parent $LaunchExePath) 'shell'
  }
  $psi = [System.Diagnostics.ProcessStartInfo]::new($LaunchExePath)
  $psi.UseShellExecute = $false
  $psi.WorkingDirectory = Split-Path -Parent $LaunchExePath
  $psi.EnvironmentVariables['CODE_AGENT_DATA_DIR'] = $DataDir
  if ($DebugPort -gt 0) {
    $psi.EnvironmentVariables['WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS'] = "--remote-debugging-port=$DebugPort"
  }
  $launched = [System.Diagnostics.Process]::Start($psi)
  $Invocations.Add([ordered]@{
    shellPid = [int]$launched.Id; exePath = $psi.FileName; dataDir = $psi.EnvironmentVariables['CODE_AGENT_DATA_DIR']
    launchedAt = [DateTime]::UtcNow.ToString('o')
  })
  Write-ScenarioLog "Launched Agent Neo pid=$($launched.Id) exe=$LaunchExePath dataDir=$DataDir debugPort=$DebugPort"
  return $launched
}

function Get-ShellWindowState {
  param([IntPtr]$Handle)
  return [ordered]@{
    handle = $Handle.ToInt64()
    exists = [NeoWin32Gui]::IsWindow($Handle)
    visible = [NeoWin32Gui]::IsWindowVisible($Handle)
    minimized = [NeoWin32Gui]::IsIconic($Handle)
  }
}

function Wait-SingleInstanceWake {
  param([IntPtr]$Handle, [string]$LaunchExePath, [System.Collections.Generic.List[object]]$Invocations)
  $before = Get-ShellWindowState -Handle $Handle
  $deadline = [DateTime]::UtcNow.AddSeconds(10)
  while ($before.exists -and $before.visible -and (-not $before.minimized) -and [DateTime]::UtcNow -lt $deadline) {
    Start-Sleep -Milliseconds 100
    $before = Get-ShellWindowState -Handle $Handle
  }
  if (-not $before.exists -or ($before.visible -and (-not $before.minimized))) {
    throw 'Continue in Background did not leave a hidden or minimized shell to wake'
  }
  $wake = Start-IsolatedNeoShell -LaunchExePath $LaunchExePath -Invocations $Invocations
  if (-not $wake.WaitForExit(15000)) {
    # A failed wake can leave a second owned process alive. Clean up that PID only.
    if (-not $wake.HasExited) { $wake.Kill() }
    throw 'Single-instance wake process did not exit'
  }
  if ($wake.ExitCode -ne 0) { throw "Single-instance wake process exited with code $($wake.ExitCode)" }
  $deadline = [DateTime]::UtcNow.AddSeconds(10)
  do {
    $after = Get-ShellWindowState -Handle $Handle
    if ($after.exists -and $after.visible -and (-not $after.minimized)) {
      return [ordered]@{
        mode = 'single-instance'; shellPid = [int]$script:appProcess.Id; launchPid = [int]$wake.Id
        exitCode = [int]$wake.ExitCode; beforeWindow = $before; afterWindow = $after
      }
    }
    Start-Sleep -Milliseconds 100
  } while ([DateTime]::UtcNow -lt $deadline)
  throw 'Single-instance wake did not restore the existing shell window without harness focus'
}

function Wait-QuitDialogDestroyed {
  param([IntPtr]$Handle)
  $deadline = [DateTime]::UtcNow.AddSeconds(5)
  while ([NeoWin32Gui]::IsWindow($Handle) -and [DateTime]::UtcNow -lt $deadline) {
    Start-Sleep -Milliseconds 100
  }
  return (-not [NeoWin32Gui]::IsWindow($Handle))
}

function Start-AndAttachNeoShell {
  param([string]$LaunchExePath, [System.Collections.Generic.List[object]]$Invocations)
  Stop-ActiveEdgeDriver
  # Match WEBVIEW2_DEBUG_PORT in build-unsigned-tauri-overlay.mjs.
  $debugPort = 9339
  $driverPort = Get-FreeLoopbackPort
  $script:appProcess = Start-IsolatedNeoShell -LaunchExePath $LaunchExePath -Invocations $Invocations -DebugPort $debugPort

  $windowDeadline = [DateTime]::UtcNow.AddSeconds(75)
  $lastCdpError = 'none'
  $lastTargetUrls = 'no response'
  $webviewReady = $false
  while ([DateTime]::UtcNow -lt $windowDeadline) {
    $script:appProcess.Refresh()
    if ($script:appProcess.HasExited) {
      $script:errorCode = 'APP_EXITED_DURING_BOOT'
      throw "Agent Neo pid=$($script:appProcess.Id) exited during startup with code $($script:appProcess.ExitCode)"
    }
    if ($script:appProcess.MainWindowHandle -ne [IntPtr]::Zero) {
      try {
        $targets = Invoke-RestMethod -Uri "http://127.0.0.1:$debugPort/json/list" -UseBasicParsing -TimeoutSec 3
        $lastTargetUrls = ($targets | ForEach-Object { $_.url }) -join ', '
        $mainTarget = @($targets) | Where-Object { $_.type -eq 'page' -and $_.url -like 'http://localhost:8180*' } | Select-Object -First 1
        if ($mainTarget) {
          $verJson = Invoke-RestMethod -Uri "http://127.0.0.1:$debugPort/json/version" -UseBasicParsing -TimeoutSec 3
          $liveVer = Parse-FourPartVersion -RawText ([string]$verJson.Browser)
          if ($liveVer) {
            $script:liveRuntimeVerStr = $liveVer.Full
            Write-ScenarioLog "liveWebview2Runtime=$($script:liveRuntimeVerStr) edgeDriver=$resolvedDriverVerStr"
            if ($liveVer.Build -ne $driverInfo.Version.Build) {
              $script:errorCode = 'WEBVIEW2_DRIVER_MISMATCH'
              throw "Running WebView2 runtime $($script:liveRuntimeVerStr) mismatches EdgeDriver $resolvedDriverVerStr"
            }
            $webviewReady = $true
            break
          }
        }
      } catch {
        if ($script:errorCode -eq 'WEBVIEW2_DRIVER_MISMATCH') { throw }
        $lastCdpError = $_.Exception.Message -replace '[\r\n]+', ' '
      }
    }
    Start-Sleep -Milliseconds 500
  }
  if (-not $webviewReady) {
    $script:errorCode = 'WEBVIEW2_TARGET_TIMEOUT'
    throw "Timed out waiting for Agent Neo WebView2 target on 127.0.0.1:$debugPort (last CDP error=$lastCdpError, target URLs=[$($lastTargetUrls -replace '[\r\n]+', ' ')])"
  }

  Focus-AppWindow
  $driverPsi = [System.Diagnostics.ProcessStartInfo]::new($driverInfo.Path, "--port=$driverPort")
  $driverPsi.UseShellExecute = $false
  $driverPsi.CreateNoWindow = $true
  $script:driverProcess = [System.Diagnostics.Process]::Start($driverPsi)
  $script:driverBaseUrl = "http://127.0.0.1:$driverPort"

  $driverReady = $false
  $driverDeadline = [DateTime]::UtcNow.AddSeconds(20)
  while ([DateTime]::UtcNow -lt $driverDeadline) {
    try {
      $statusResp = Invoke-RestMethod -Uri "$($script:driverBaseUrl)/status" -UseBasicParsing -TimeoutSec 2
      if ($statusResp.value.ready -eq $true) { $driverReady = $true; break }
    } catch {}
    Start-Sleep -Milliseconds 250
  }
  if (-not $driverReady) {
    $script:errorCode = 'EDGEDRIVER_START_TIMEOUT'
    throw "Timed out waiting for msedgedriver readiness on $($script:driverBaseUrl)"
  }

  $attachResp = Invoke-WebDriverRequest -Method 'POST' -Path '/session' -Body @{
    capabilities = @{ alwaysMatch = @{ browserName = 'webview2'; 'ms:edgeOptions' = @{ debuggerAddress = "127.0.0.1:$debugPort" } } }
  }
  $script:driverSessionId = [string]$attachResp.value.sessionId
  if ([string]::IsNullOrWhiteSpace($script:driverSessionId)) {
    $script:errorCode = 'EDGEDRIVER_ATTACH_FAILED'
    throw 'EdgeDriver returned empty sessionId'
  }

  $handlesResp = Invoke-WebDriverRequest -Method 'GET' -Path "/session/$($script:driverSessionId)/window/handles"
  foreach ($handle in @($handlesResp.value)) {
    [void](Invoke-WebDriverRequest -Method 'POST' -Path "/session/$($script:driverSessionId)/window" -Body @{ handle = $handle })
    $urlResp = Invoke-WebDriverRequest -Method 'GET' -Path "/session/$($script:driverSessionId)/url"
    if ([string]$urlResp.value -like 'http://localhost:8180*') { break }
  }

  $seedSessionId = [string]$spec.seededConversation.sessionId
  $knownPhrase = [string]$spec.seededConversation.knownPhrase
  $hydrateDeadline = [DateTime]::UtcNow.AddSeconds(30)
  $ready = $false
  while ([DateTime]::UtcNow -lt $hydrateDeadline) {
    Focus-AppWindow
    $prep = Invoke-DomScript -Arguments @($seedSessionId, $knownPhrase) -Script @"
      const [sessionId, targetPhrase] = arguments;
      if (document.querySelectorAll('[role="dialog"]').length > 0) return { stage: 'modal-open' };
      const expandBtn = document.querySelector('button[aria-label="展开侧栏"], button[aria-label="Expand sidebar"]');
      if (expandBtn) { expandBtn.click(); return { stage: 'expanding-sidebar' }; }
      const chat = document.querySelector('[data-current-session-id]');
      const messages = chat?.querySelector('[data-virtuoso-first-item-index]');
      if (chat?.getAttribute('data-current-session-id') === sessionId && messages?.innerText.includes(targetPhrase)) return { stage: 'ready' };
      const row = Array.from(document.querySelectorAll('[data-session-id]')).find((el) => el.getAttribute('data-session-id') === sessionId);
      if (row && chat?.getAttribute('data-current-session-id') !== sessionId) { row.click(); return { stage: 'clicked-session' }; }
      return { stage: 'waiting' };
"@
    if ($prep.stage -eq 'modal-open') { [void](Send-AppKeys -Keys '{ESC}'); Start-Sleep -Milliseconds 300; continue }
    if ($prep.stage -eq 'ready') { $ready = $true; break }
    Start-Sleep -Milliseconds 350
  }
  if (-not $ready) {
    $script:errorCode = 'SEEDED_CONVERSATION_NOT_READY'
    throw "Seeded conversation $seedSessionId did not become ready in renderer"
  }
  return $debugPort
}

function Audit-StepUserScreenHygiene {
  param([string]$StepId, [string]$DialogText, [System.Collections.Generic.List[object]]$Findings)
  $surfaces = [System.Collections.Generic.List[object]]::new()
  if (-not [string]::IsNullOrWhiteSpace($DialogText)) {
    $surfaces.Add(@{ Surface = 'native-dialog'; Text = $DialogText })
  }
  if ($script:driverSessionId -and $script:appProcess -and (-not $script:appProcess.HasExited)) {
    try {
      $visibleDomText = [string](Invoke-DomScript -Script 'return document.body ? (document.body.innerText || "") : "";')
      if (-not [string]::IsNullOrWhiteSpace($visibleDomText)) {
        $surfaces.Add(@{ Surface = 'renderer-dom'; Text = $visibleDomText })
      }
    } catch {
      if ($Scenario -eq 'resident-host-nonascii-path') { throw }
    }
    if ($Scenario -eq 'resident-host-nonascii-path' -and [string]::IsNullOrWhiteSpace($visibleDomText)) {
      throw 'Empty visible DOM during screen audit'
    }
  }
  foreach ($surf in $surfaces) {
    foreach ($rule in $script:HYGIENE_LEAK_PATTERNS) {
      $m = [regex]::Match($surf.Text, $rule.Pattern)
      if ($m.Success) {
        $Findings.Add([ordered]@{ stepId = $StepId; surface = $surf.Surface; category = $rule.Category; excerpt = $m.Value })
      }
    }
  }
}

function Start-ControlledMeetingNotesTask {
  param([string]$PromptText, [System.Collections.Generic.HashSet[string]]$KnownRunIds)
  $sessionId = [string]$spec.controlledTask.sessionId
  [void](Invoke-LoopbackStub -Method 'POST' -Path '/__stub/control' -Body @{ action = 'hold'; promptSubstring = $PromptText })

  Focus-AppWindow
  $populated = Invoke-DomScript -Arguments @($PromptText) -Script @"
    const [promptText] = arguments;
    const editor = document.querySelector('[data-testid="chat-composer-textarea"]');
    if (!editor) return { ok: false, reason: 'missing-composer' };
    editor.focus();
    editor.textContent = promptText;
    editor.dispatchEvent(new InputEvent('input', { bubbles: true, inputType: 'insertText', data: promptText }));
    return { ok: true, plainText: editor.getAttribute('data-plain-text') || editor.textContent || '' };
"@
  if (-not $populated.ok) { throw "Unable to populate chat composer: $($populated.reason)" }
  Start-Sleep -Milliseconds 250

  $submitted = Invoke-DomScript -Script @"
    const actions = document.querySelector('[data-testid="composer-core-actions"]');
    const btn = actions
      ? actions.querySelector('button[type="submit"]:not([disabled])')
      : document.querySelector('button[type="submit"]:not([disabled])');
    if (!btn) return { clicked: false };
    btn.click();
    return { clicked: true };
"@
  if (-not $submitted.clicked) { Focus-AppWindow; [void](Send-AppKeys -Keys '{ENTER}') }

  $deadline = [DateTime]::UtcNow.AddSeconds(30)
  while ([DateTime]::UtcNow -lt $deadline) {
    $domActive = Invoke-DomScript -Arguments @($sessionId) -Script @"
      const [expectedSession] = arguments;
      const chat = document.querySelector('[data-current-session-id]');
      return {
        activeSessionId: chat?.getAttribute('data-current-session-id') ?? null,
        stopVisible: Boolean(document.querySelector('[data-testid="composer-stop-button"]'))
      };
"@
    $stubStatus = Invoke-LoopbackStub -Method 'GET' -Path '/__stub/status'
    $quitGuard = Get-HostQuitGuardSnapshot
    $dbSnap = Invoke-LoopbackStub -Method 'GET' -Path "/__stub/db-snapshot?sessionId=$sessionId"
    $runningRow = @($dbSnap.runs) | Where-Object { $_.status -eq 'running' -and (-not $KnownRunIds.Contains([string]$_.runId)) } | Select-Object -Last 1

    $heldRequests = @($stubStatus.activeRequests | Where-Object { $_.matchedControlledPrompt -eq $true })
    if ($stubStatus.holdSubstring -eq $PromptText -and $heldRequests.Count -eq 1 -and $domActive.activeSessionId -eq $sessionId -and $domActive.stopVisible -eq $true -and [int]$stubStatus.activeCount -ge 1 -and [int]$quitGuard.activeRuns -ge 1 -and $runningRow) {
      $runId = [string]$runningRow.runId
      [void]$KnownRunIds.Add($runId)
      return [ordered]@{
        sessionId = $sessionId; runId = $runId; prompt = $PromptText; requestId = [string]$heldRequests[0].requestId
        quitGuardActiveRuns = [int]$quitGuard.activeRuns; loopbackActiveRequests = [int]$stubStatus.activeCount
      }
    }
    Start-Sleep -Milliseconds 300
  }
  throw "Timed out waiting for controlled task '$PromptText' to become active"
}

function Record-ActiveTaskRequest {
  param($Task, [string]$Action)
  $dbResponse = Invoke-WebRequest -Uri "$LoopbackStubUrl/__stub/db-snapshot?sessionId=$($Task.sessionId)" -UseBasicParsing -TimeoutSec 5
  $db = $dbResponse.Content | ConvertFrom-Json
  Write-Utf8NoBom -Path (Join-Path $diagnosticsDir "task-request-$Action-run-before.json") -Content $dbResponse.Content
  $run = @($db.runs | Where-Object { $_.runId -eq $Task.runId -and $_.sessionId -eq $Task.sessionId }) | Select-Object -First 1
  $response = Invoke-WebRequest -Uri "$LoopbackStubUrl/__stub/status" -UseBasicParsing -TimeoutSec 5
  $status = $response.Content | ConvertFrom-Json
  Write-Utf8NoBom -Path (Join-Path $diagnosticsDir "task-request-$Action-before.json") -Content $response.Content
  $request = @($status.activeRequests | Where-Object { $_.requestId -eq $Task.requestId -and $_.matchedControlledPrompt -eq $true }) | Select-Object -First 1
  if (-not $run -or $run.status -ne 'running' -or -not $request -or $status.holdSubstring -ne $Task.prompt) {
    throw "Task run $($Task.runId) and controlled request $($Task.requestId) must both be active before $Action"
  }
  $script:activeStopRuns[$Action] = $run
  return [DateTime]::UtcNow.ToString('o')
}

function Wait-StoppedTaskRequest {
  param($Task, [string]$Action, [string]$ActionAt, [long]$DialogHandle)
  $deadline = [DateTime]::UtcNow.AddSeconds(10)
  do {
    $response = Invoke-WebRequest -Uri "$LoopbackStubUrl/__stub/status" -UseBasicParsing -TimeoutSec 5
    $status = $response.Content | ConvertFrom-Json
    $request = @($status.completedRequests | Where-Object { $_.requestId -eq $Task.requestId }) | Select-Object -First 1
    if ($request) { break }
    Start-Sleep -Milliseconds 200
  } while ([DateTime]::UtcNow -lt $deadline)
  Write-Utf8NoBom -Path (Join-Path $diagnosticsDir "task-request-$Action.json") -Content $response.Content
  if (-not $request -or $request.outcome -ne 'client-aborted' -or
      ([DateTimeOffset]$request.endedAt -lt [DateTimeOffset]$ActionAt)) {
    throw "No observed client abort after $Action for run $($Task.runId), request $($Task.requestId)"
  }
  return [ordered]@{
    action = $Action; actionAt = $ActionAt; dialogHandle = $DialogHandle
    runId = $Task.runId; activeRun = $script:activeStopRuns[$Action]
    requestId = $Task.requestId; terminalOutcome = [string]$request.outcome
  }
}

function Invoke-ProductionCimProbe {
  param([int]$TargetPid, [string]$NonAsciiMarker, [string]$Capture = 'cim-probe')
  $probeScript = 'if ([Console]::IsOutputRedirected) { $writer = [IO.StreamWriter]::new([Console]::OpenStandardOutput(), [Text.UTF8Encoding]::new($false)); $writer.AutoFlush = $true } else { [Console]::OutputEncoding=[System.Text.Encoding]::UTF8; $OutputEncoding=[System.Text.Encoding]::UTF8; $writer = [Console]::Out }; $ProgressPreference=''SilentlyContinue''; $p = Get-CimInstance Win32_Process -Filter "ProcessId=' + $TargetPid + '"; if ($p) { $writer.WriteLine($p.CreationDate.ToUniversalTime().ToString(''o'') + '' '' + $p.CommandLine) }'
  # Windows PowerShell 5.1 runs on .NET Framework. EncodedCommand transports the
  # exact production script as one argument, and the script sets stdout to UTF-8.
  $encoded = [Convert]::ToBase64String([System.Text.Encoding]::Unicode.GetBytes($probeScript))
  $psi = [System.Diagnostics.ProcessStartInfo]::new('powershell.exe', "-NoProfile -NonInteractive -EncodedCommand $encoded")
  $psi.UseShellExecute = $false; $psi.CreateNoWindow = $true
  $psi.RedirectStandardOutput = $true; $psi.RedirectStandardError = $true
  $proc = [System.Diagnostics.Process]::Start($psi)
  $stdout = [System.IO.MemoryStream]::new()
  $stderr = [System.IO.MemoryStream]::new()
  try {
    $copyOut = $proc.StandardOutput.BaseStream.CopyToAsync($stdout)
    $copyErr = $proc.StandardError.BaseStream.CopyToAsync($stderr)
    if (-not $proc.WaitForExit(15000)) {
      $proc.Kill()
      throw "CIM probe timed out for pid=$TargetPid"
    }
    $exitCode = [int]$proc.ExitCode
    [void]$copyOut.GetAwaiter().GetResult()
    [void]$copyErr.GetAwaiter().GetResult()
    $outBytes = $stdout.ToArray()
    $errBytes = $stderr.ToArray()
    [System.IO.File]::WriteAllBytes((Join-Path $diagnosticsDir "$Capture-stdout.txt"), $outBytes)
    [System.IO.File]::WriteAllBytes((Join-Path $diagnosticsDir "$Capture-stderr.txt"), $errBytes)
    Write-Utf8NoBom -Path (Join-Path $diagnosticsDir "$Capture-exit.txt") -Content ([string]$exitCode)
    $rawStdout = [System.Text.Encoding]::UTF8.GetString($outBytes)
    $rawStderr = [System.Text.Encoding]::UTF8.GetString($errBytes)
  } finally {
    $stdout.Dispose()
    $stderr.Dispose()
    $proc.Dispose()
  }

  if ($Scenario -eq 'resident-host-nonascii-path') {
    [IO.File]::AppendAllText($scenarioLogPath, "$Capture pid=$TargetPid stdout:`n$rawStdout", $utf8NoBom)
  }
  $trimmed = $rawStdout.Trim()
  $match = [regex]::Match($trimmed, '^(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,7})?Z)\s+(\S.*)$')
  $nonAsciiPreserved = $trimmed.Contains($NonAsciiMarker) -and (-not $trimmed.Contains([char]0xFFFD))
  if ($exitCode -ne 0 -or $rawStderr.Length -ne 0 -or (-not $match.Success) -or (-not $nonAsciiPreserved)) {
    $script:failureStage = 'evidence-validation'
    $script:errorCode = 'CIM_PROBE_CONTRACT_MISMATCH'
    throw "Production CIM probe mismatch on pid=$TargetPid (exit=$exitCode, regexMatch=$($match.Success), nonAsciiPreserved=$nonAsciiPreserved): $trimmed"
  }
  return [ordered]@{
    targetPid = $TargetPid; probeScript = $probeScript; exitCode = $exitCode
    rawStdout = $rawStdout; rawStderr = $rawStderr; nonAsciiPath = $NonAsciiMarker
    parsedTimestamp = $match.Groups[1].Value; parsedCommand = $match.Groups[2].Value
  }
}

function Find-OwnedQuitDialog {
  param([int]$ExpectedButtonCount)
  $root = [System.Windows.Automation.AutomationElement]::RootElement
  $deadline = [DateTime]::UtcNow.AddSeconds(15)
  while ([DateTime]::UtcNow -lt $deadline) {
    $script:appProcess.Refresh()
    $topWindows = $root.FindAll([System.Windows.Automation.TreeScope]::Children, [System.Windows.Automation.Condition]::TrueCondition)
    for ($i = 0; $i -lt $topWindows.Count; $i++) {
      $top = $topWindows.Item($i)
      try {
        if ([int]$top.Current.ProcessId -ne $script:appProcess.Id) { continue }
        $candidates = [System.Collections.Generic.List[object]]::new()
        if ([string]$top.Current.ClassName -eq '#32770' -and ($script:QUIT_DIALOG_TITLES -contains [string]$top.Current.Name)) {
          $candidates.Add($top)
        }
        $subWins = $top.FindAll(
          [System.Windows.Automation.TreeScope]::Descendants,
          (New-Object System.Windows.Automation.PropertyCondition([System.Windows.Automation.AutomationElement]::ControlTypeProperty, [System.Windows.Automation.ControlType]::Window))
        )
        for ($j = 0; $j -lt $subWins.Count; $j++) {
          $sub = $subWins.Item($j)
          if ([string]$sub.Current.ClassName -eq '#32770' -and ($script:QUIT_DIALOG_TITLES -contains [string]$sub.Current.Name)) {
            $candidates.Add($sub)
          }
        }
        foreach ($dlg in $candidates) {
          $btnElements = $dlg.FindAll(
            [System.Windows.Automation.TreeScope]::Descendants,
            (New-Object System.Windows.Automation.PropertyCondition([System.Windows.Automation.AutomationElement]::ControlTypeProperty, [System.Windows.Automation.ControlType]::Button))
          )
          $actionBtns = [System.Collections.Generic.List[object]]::new()
          $titleCloseBtn = $null
          $walker = [System.Windows.Automation.TreeWalker]::ControlViewWalker
          for ($b = 0; $b -lt $btnElements.Count; $b++) {
            $btn = $btnElements.Item($b)
            $parent = $walker.GetParent($btn)
            $inTitleBar = $parent -and ($parent.Current.ControlType -eq [System.Windows.Automation.ControlType]::TitleBar)
            if ($inTitleBar -or [string]$btn.Current.AutomationId -eq 'Close') {
              $titleCloseBtn = $btn
            } elseif (-not [string]::IsNullOrWhiteSpace([string]$btn.Current.Name)) {
              $actionBtns.Add([pscustomobject]@{ Label = [string]$btn.Current.Name; Element = $btn })
            }
          }
          if ($actionBtns.Count -ne $ExpectedButtonCount) {
            $script:errorCode = if ($ExpectedButtonCount -eq 3) { 'THREE_BUTTON_DIALOG_REQUIRED' } else { 'TWO_BUTTON_DIALOG_REQUIRED' }
            throw "Expected $ExpectedButtonCount quit dialog buttons, observed $($actionBtns.Count)"
          }
          $textEls = $dlg.FindAll(
            [System.Windows.Automation.TreeScope]::Descendants,
            (New-Object System.Windows.Automation.PropertyCondition([System.Windows.Automation.AutomationElement]::ControlTypeProperty, [System.Windows.Automation.ControlType]::Text))
          )
          $texts = [System.Collections.Generic.List[string]]::new()
          for ($t = 0; $t -lt $textEls.Count; $t++) { $texts.Add([string]$textEls.Item($t).Current.Name) }
          return [pscustomobject]@{
            Element = $dlg; Handle = [IntPtr]::new([long]$dlg.Current.NativeWindowHandle)
            Title = [string]$dlg.Current.Name; BodyText = ($texts -join "`n")
            Buttons = @($actionBtns | ForEach-Object { $_.Label })
            ButtonElements = $actionBtns; TitleCloseBtn = $titleCloseBtn
          }
        }
      } catch {
        if ($script:errorCode -in @('THREE_BUTTON_DIALOG_REQUIRED', 'TWO_BUTTON_DIALOG_REQUIRED')) { throw }
      }
    }
    Start-Sleep -Milliseconds 200
  }
  throw "Timed out waiting for native #32770 quit confirmation dialog owned by pid=$($script:appProcess.Id)"
}

function Request-PackagedQuitAndWaitForDialog {
  param([int]$ExpectedButtonCount)
  [void](Invoke-DomScript -Script "void window.__TAURI_INTERNALS__.invoke('plugin:process|exit', { code: 0 }); return { requested: true };")
  return Find-OwnedQuitDialog -ExpectedButtonCount $ExpectedButtonCount
}

function Invoke-UiaButton {
  param([System.Windows.Automation.AutomationElement]$ButtonElement)
  $pattern = $ButtonElement.GetCurrentPattern([System.Windows.Automation.InvokePattern]::Pattern)
  ([System.Windows.Automation.InvokePattern]$pattern).Invoke()
}

function Focus-DialogWindow {
  param([IntPtr]$DialogHandle)
  if ($DialogHandle -eq [IntPtr]::Zero) { throw 'Native quit dialog NativeWindowHandle is zero' }
  [void][NeoWin32Gui]::SetForegroundWindow($DialogHandle)
  $deadline = [DateTime]::UtcNow.AddSeconds(3)
  while ([NeoWin32Gui]::GetForegroundWindow() -ne $DialogHandle -and [DateTime]::UtcNow -lt $deadline) {
    Start-Sleep -Milliseconds 50
  }
  if ([NeoWin32Gui]::GetForegroundWindow() -ne $DialogHandle) {
    throw "Quit dialog window $DialogHandle could not acquire foreground"
  }
}

function Test-TaskRemainsActive {
  param($Task)
  Start-Sleep -Milliseconds 400
  $qg = Get-HostQuitGuardSnapshot
  $db = Invoke-LoopbackStub -Method 'GET' -Path "/__stub/db-snapshot?sessionId=$($Task.sessionId)"
  $row = @($db.runs) | Where-Object { $_.runId -eq $Task.runId -and $_.sessionId -eq $Task.sessionId } | Select-Object -Last 1
  $stubStatus = Invoke-LoopbackStub -Method 'GET' -Path '/__stub/status'
  $request = @($stubStatus.activeRequests | Where-Object { $_.requestId -eq $Task.requestId -and $_.matchedControlledPrompt -eq $true })
  return ($null -ne $row) -and ($row.status -eq 'running') -and ([int]$qg.activeRuns -ge 1) -and ($request.Count -eq 1)
}

function Release-AndWaitTaskCompleted {
  param([string]$RunId)
  $sessionId = [string]$spec.controlledTask.sessionId
  $marker = [string]$spec.controlledTask.completionMarker
  [void](Invoke-LoopbackStub -Method 'POST' -Path '/__stub/control' -Body @{ action = 'release-all' })
  $deadline = [DateTime]::UtcNow.AddSeconds(30)
  while ([DateTime]::UtcNow -lt $deadline) {
    $db = Invoke-LoopbackStub -Method 'GET' -Path "/__stub/db-snapshot?sessionId=$sessionId"
    $row = @($db.runs) | Where-Object { [string]$_.runId -eq $RunId } | Select-Object -Last 1
    $dom = Invoke-DomScript -Arguments @($sessionId, $marker) -Script @"
      const [expectedSession, completionMarker] = arguments;
      const chat = document.querySelector('[data-current-session-id]');
      return {
        activeSessionId: chat?.getAttribute('data-current-session-id') ?? null,
        completionMarkerVisible: Boolean(chat && (chat.innerText || '').includes(completionMarker))
      };
"@
    if ($row -and [string]$row.status -eq 'completed' -and $dom.activeSessionId -eq $sessionId -and $dom.completionMarkerVisible -eq $true) {
      return $dom
    }
    Start-Sleep -Milliseconds 300
  }
  throw "Timed out waiting for continuing task runId=$RunId to reach completed with marker $marker"
}

function Invoke-IdleQuitNow {
  if ($script:driverSessionId -and $script:appProcess -and (-not $script:appProcess.HasExited)) {
    try { [void](Invoke-DomScript -Script "void window.__TAURI_INTERNALS__.invoke('plugin:process|exit', { code: 0 }); return true;") } catch {}
  }
  if ($script:appProcess -and (-not $script:appProcess.HasExited) -and (-not $script:appProcess.WaitForExit(20000))) {
    throw 'Idle packaged shell did not exit'
  }
  Stop-ActiveEdgeDriver
}

function Get-CheckedDaemonLock {
  param([int]$ExpectedPid, $Cim, [string]$PreviousStart)
  if (-not (Test-Path -LiteralPath (Join-Path $DataDir 'daemon.pid'))) {
    $script:errorCode = 'DAEMON_PID_LOCK_MISSING'
    throw $script:errorCode
  }
  if ($Cim.targetPid -ne $ExpectedPid -or $Cim.parsedCommand -notmatch 'node') {
    $script:errorCode = 'DAEMON_PID_LOCK_MISMATCH'
    throw $script:errorCode
  }
  if (-not $PreviousStart) { $PreviousStart = $Cim.parsedTimestamp }
  $raw = & node (Join-Path $scriptRoot 'resident-preflight.mjs') lock $DataDir $ExpectedPid $Cim.parsedTimestamp $PreviousStart
  if ($LASTEXITCODE -ne 0) {
    $script:errorCode = 'DAEMON_PID_LOCK_MISMATCH'
    throw $script:errorCode
  }
  return $raw
}

function Start-StandalonePackagedDaemon {
  param([string]$StageDir)
  $script:hostRoot = Resolve-StagedHostRoot $StageDir 'standalone'
  $picked = @{
    Node = (Join-Path $script:hostRoot 'dist\bundled-node\node.exe')
    Script = (Join-Path $script:hostRoot 'dist\web\webServer.cjs')
  }
  $scriptArgument = '"' + $picked.Script + '"'
  $psi = [System.Diagnostics.ProcessStartInfo]::new($picked.Node, $scriptArgument)
  $psi.UseShellExecute = $false; $psi.CreateNoWindow = $true; $psi.WorkingDirectory = $script:hostRoot
  $psi.EnvironmentVariables['CODE_AGENT_DATA_DIR'] = $DataDir
  $psi.EnvironmentVariables['AGENT_NEO_BUNDLED_RUNTIME_ROOT'] = $script:hostRoot
  $psi.EnvironmentVariables['NODE_ENV'] = 'production'
  $psi.EnvironmentVariables['WEB_PORT'] = '8180'
  $proc = [System.Diagnostics.Process]::Start($psi)
  $script:residentDaemonProcess = $proc

  $deadline = [DateTime]::UtcNow.AddSeconds(45)
  while ([DateTime]::UtcNow -lt $deadline) {
    if ($proc.HasExited) { throw "Standalone packaged resident daemon exited prematurely with code $($proc.ExitCode)" }
    $ready = $false
    try { $ready = Invoke-RestMethod -Uri 'http://127.0.0.1:8180/api/health' -UseBasicParsing -TimeoutSec 2 } catch {}
    if ($ready) {
      $cim = Invoke-ProductionCimProbe -TargetPid $proc.Id -NonAsciiMarker $StageDir -Capture cim-standalone
      [void](Get-CheckedDaemonLock -ExpectedPid $proc.Id -Cim $cim)
      return $cim
    }
    Start-Sleep -Milliseconds 300
  }
  throw 'Timed out waiting for standalone packaged resident daemon health'
}

function Get-ResidentStep {
  param([string]$Id)
  $found = @($spec.scenarios.$Scenario.steps | Where-Object { $_.id -eq $Id })
  if ($found.Count -ne 1) { throw "Missing or duplicate step $Id" }
  return $found[0]
}

function Save-CompletedRequest {
  param($Task, [string]$Action)
  $response = Invoke-WebRequest -Uri "$LoopbackStubUrl/__stub/status" -UseBasicParsing -TimeoutSec 5
  Write-Utf8NoBom -Path (Join-Path $diagnosticsDir "task-request-$Action.json") -Content $response.Content
  $status = $response.Content | ConvertFrom-Json
  $done = @($status.completedRequests | Where-Object { $_.requestId -eq $Task.requestId -and $_.outcome -eq 'completed' })
  if ($done.Count -ne 1) { throw "Held request did not complete for $Action" }
  $db = Invoke-WebRequest -Uri "$LoopbackStubUrl/__stub/db-snapshot?sessionId=$($Task.sessionId)" -UseBasicParsing -TimeoutSec 5
  Write-Utf8NoBom -Path (Join-Path $diagnosticsDir "task-request-$Action-run.json") -Content $db.Content
}

function Save-ColdIdentity {
  param([string]$Label, [int]$OldShell, $Previous, $Task)
  $csv = (& tasklist.exe /v /fo csv 2>&1 | Out-String)
  if ($LASTEXITCODE -ne 0 -or (Test-ProcessAliveInTasklist $OldShell) -or $script:residentDaemonProcess.HasExited) {
    throw "Shell loss or daemon survival unproven at $Label"
  }
  Write-Utf8NoBom -Path (Join-Path $diagnosticsDir "tasklist-$Label.txt") -Content $csv
  $probe = Invoke-ProductionCimProbe -TargetPid $Previous.targetPid -NonAsciiMarker $Previous.nonAsciiPath -Capture $Label
  $lock = Get-CheckedDaemonLock -ExpectedPid $Previous.targetPid -Cim $probe -PreviousStart $Previous.parsedTimestamp
  Write-Utf8NoBom -Path (Join-Path $diagnosticsDir "daemon-pid-$Label.json") -Content $lock
  [void](Record-ActiveTaskRequest -Task $Task -Action $Label)
  if (-not (Test-TaskRemainsActive $Task)) { throw "Task lost at $Label" }
}

function Assert-WorkingDaemonAttachment {
  param([int]$ShellPid, [int]$DaemonPid)
  $events = @(Get-ShellEventsRecords | Where-Object { [int]$_.pid -eq $ShellPid })
  $attached = @($events | Where-Object { $_.event -eq 'desktop-shell-attached-daemon' -and [int]$_.details.daemonPid -eq $DaemonPid })
  if ($attached.Count -ne 1 -or $script:appProcess.Id -ne $ShellPid -or $events.event -contains 'desktop-shell-process-started') {
    throw 'New shell must attach to the working daemon without spawning a host'
  }
}
