# Shared PowerShell helpers for Windows resident-host quit confirmation, CIM identity probe,
# and resident daemon attach lifecycle scenarios.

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

function Get-HostQuitGuardSnapshot {
  $tokenPath = Join-Path $DataDir '.dev-token'
  if (-not (Test-Path -LiteralPath $tokenPath)) { throw "Missing host auth token at $tokenPath" }
  $token = (Get-Content -LiteralPath $tokenPath -Raw -Encoding UTF8).Trim()
  return Invoke-RestMethod -Method 'GET' -Uri 'http://127.0.0.1:8180/api/quit-guard' -Headers @{
    Authorization = "Bearer $token"
  } -UseBasicParsing -TimeoutSec 5
}

function Start-AndAttachNeoShell {
  param([string]$LaunchExePath, [System.Collections.Generic.List[object]]$Invocations)
  Stop-ActiveEdgeDriver
  $debugPort = Get-FreeLoopbackPort
  $driverPort = Get-FreeLoopbackPort

  $psi = [System.Diagnostics.ProcessStartInfo]::new($LaunchExePath)
  $psi.UseShellExecute = $false
  $psi.WorkingDirectory = Split-Path -Parent $LaunchExePath
  $psi.EnvironmentVariables['CODE_AGENT_DATA_DIR'] = $DataDir
  $psi.EnvironmentVariables['WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS'] = "--remote-debugging-port=$debugPort"
  $launched = [System.Diagnostics.Process]::Start($psi)
  $script:appProcess = $launched
  $Invocations.Add([ordered]@{ shellPid = [int]$launched.Id; dataDir = $DataDir; launchedAt = [DateTime]::UtcNow.ToString('o') })
  Write-ScenarioLog "Launched staged Agent Neo pid=$($launched.Id) exe=$LaunchExePath dataDir=$DataDir debugPort=$debugPort"

  $windowDeadline = [DateTime]::UtcNow.AddSeconds(75)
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
      }
    }
    Start-Sleep -Milliseconds 500
  }
  if (-not $webviewReady) {
    $script:errorCode = 'WEBVIEW2_TARGET_TIMEOUT'
    throw "Timed out waiting for Agent Neo WebView2 target on 127.0.0.1:$debugPort"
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
    } catch {}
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

    if ($domActive.activeSessionId -eq $sessionId -and $domActive.stopVisible -eq $true -and [int]$stubStatus.activeCount -ge 1 -and [int]$quitGuard.activeRuns -ge 1 -and $runningRow) {
      $runId = [string]$runningRow.runId
      [void]$KnownRunIds.Add($runId)
      return [ordered]@{
        sessionId = $sessionId; runId = $runId; prompt = $PromptText
        quitGuardActiveRuns = [int]$quitGuard.activeRuns; loopbackActiveRequests = [int]$stubStatus.activeCount
      }
    }
    Start-Sleep -Milliseconds 300
  }
  throw "Timed out waiting for controlled task '$PromptText' to become active"
}

function Invoke-ProductionCimProbe {
  param([int]$TargetPid, [string]$NonAsciiMarker)
  $probeScript = '$p = Get-CimInstance Win32_Process -Filter "ProcessId=' + $TargetPid + '"; if ($p) { $p.CreationDate.ToUniversalTime().ToString(''o'') + '' '' + $p.CommandLine }'
  $psi = [System.Diagnostics.ProcessStartInfo]::new('powershell.exe')
  $psi.UseShellExecute = $false; $psi.CreateNoWindow = $true
  $psi.RedirectStandardOutput = $true; $psi.RedirectStandardError = $true
  foreach ($a in @('-NoProfile', '-NonInteractive', '-Command', $probeScript)) { [void]$psi.ArgumentList.Add($a) }
  $proc = [System.Diagnostics.Process]::Start($psi)
  $rawStdout = $proc.StandardOutput.ReadToEnd()
  $rawStderr = $proc.StandardError.ReadToEnd()
  $proc.WaitForExit(15000) | Out-Null
  $exitCode = [int]$proc.ExitCode

  Write-Utf8NoBom -Path (Join-Path $diagnosticsDir 'cim-probe-stdout.txt') -Content $rawStdout
  Write-Utf8NoBom -Path (Join-Path $diagnosticsDir 'cim-probe-stderr.txt') -Content $rawStderr

  $trimmed = $rawStdout.Trim()
  $match = [regex]::Match($trimmed, '^(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,7})?Z)\s+(\S.*)$')
  $nonAsciiPreserved = $trimmed.Contains($NonAsciiMarker) -and (-not $trimmed.Contains([char]0xFFFD))
  if ($exitCode -ne 0 -or (-not $match.Success) -or (-not $nonAsciiPreserved)) {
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
  param([string]$RunId)
  Start-Sleep -Milliseconds 400
  $sessionId = [string]$spec.controlledTask.sessionId
  $qg = Get-HostQuitGuardSnapshot
  $db = Invoke-LoopbackStub -Method 'GET' -Path "/__stub/db-snapshot?sessionId=$sessionId"
  $row = @($db.runs) | Where-Object { [string]$_.runId -eq $RunId } | Select-Object -Last 1
  return ($null -ne $row) -and ([string]$row.status -eq 'running') -and ([int]$qg.activeRuns -ge 1)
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
  Stop-ActiveEdgeDriver
  if ($script:appProcess -and (-not $script:appProcess.HasExited)) { [void]$script:appProcess.WaitForExit(20000) }
}

function Start-StandalonePackagedDaemon {
  param([string]$StageDir)
  $candidates = @(
    @{ Node = (Join-Path $StageDir '_up_\dist\bundled-node\node.exe'); Script = (Join-Path $StageDir '_up_\dist\web\webServer.cjs'); Root = (Join-Path $StageDir '_up_') },
    @{ Node = (Join-Path $StageDir 'dist\bundled-node\node.exe'); Script = (Join-Path $StageDir 'dist\web\webServer.cjs'); Root = $StageDir }
  )
  $picked = $null
  foreach ($c in $candidates) {
    if ((Test-Path -LiteralPath $c.Node) -and (Test-Path -LiteralPath $c.Script)) { $picked = $c; break }
  }
  if (-not $picked) { throw "Could not locate bundled node.exe and webServer.cjs under $StageDir" }
  $psi = [System.Diagnostics.ProcessStartInfo]::new($picked.Node)
  $psi.UseShellExecute = $false; $psi.CreateNoWindow = $true; $psi.WorkingDirectory = $picked.Root
  [void]$psi.ArgumentList.Add($picked.Script)
  $psi.EnvironmentVariables['CODE_AGENT_DATA_DIR'] = $DataDir
  $psi.EnvironmentVariables['AGENT_NEO_BUNDLED_RUNTIME_ROOT'] = $picked.Root
  $psi.EnvironmentVariables['NODE_ENV'] = 'production'
  $psi.EnvironmentVariables['WEB_PORT'] = '8180'
  $proc = [System.Diagnostics.Process]::Start($psi)
  $script:residentDaemonProcess = $proc

  $lockPath = Join-Path $DataDir 'daemon.pid'
  $deadline = [DateTime]::UtcNow.AddSeconds(45)
  while ([DateTime]::UtcNow -lt $deadline) {
    if ($proc.HasExited) { throw "Standalone packaged resident daemon exited prematurely with code $($proc.ExitCode)" }
    if (Test-Path -LiteralPath $lockPath) {
      try {
        if (Invoke-RestMethod -Uri 'http://127.0.0.1:8180/health' -UseBasicParsing -TimeoutSec 2) { return $proc }
      } catch {}
    }
    Start-Sleep -Milliseconds 300
  }
  throw 'Timed out waiting for standalone packaged resident daemon health and daemon.pid'
}
