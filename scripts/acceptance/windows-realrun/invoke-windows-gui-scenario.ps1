[CmdletBinding()]
param(
  [Parameter(Mandatory = $false)]
  [string]$Scenario = 'ctrl-p-ctrl-f-session-search',

  [Parameter(Mandatory = $true)]
  [string]$TestedSha,

  [Parameter(Mandatory = $true)]
  [string]$InstallerPath,

  [Parameter(Mandatory = $true)]
  [string]$InstallerSha256,

  [Parameter(Mandatory = $false)]
  [string]$InstalledExePath = '',

  [Parameter(Mandatory = $true)]
  [string]$DataDir,

  [Parameter(Mandatory = $true)]
  [string]$OutDir,

  [Parameter(Mandatory = $false)]
  [string]$EdgeDriverPath = '',

  [Parameter(Mandatory = $false)]
  [string]$WebView2VersionOverride = '',

  [Parameter(Mandatory = $false)]
  [string]$LoopbackStubUrl = ''
)

Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8

$scriptRoot = Split-Path -Parent $MyInvocation.MyCommand.Path
$specPath = Join-Path $scriptRoot 'scenario-spec.json'
$spec = Get-Content -Path $specPath -Raw -Encoding UTF8 | ConvertFrom-Json

$screenshotsDir = Join-Path $OutDir 'screenshots'
$diagnosticsDir = Join-Path $OutDir 'diagnostics'
$appLogsOutDir = Join-Path $diagnosticsDir 'app-logs'
$scenarioLogPath = Join-Path $diagnosticsDir 'scenario.log'
$tasklistOutPath = Join-Path $diagnosticsDir 'tasklist.txt'
$nativeWindowsOutPath = Join-Path $diagnosticsDir 'native-windows.json'
$resultJsonPath = Join-Path $OutDir 'result.json'

New-Item -ItemType Directory -Path $screenshotsDir -Force | Out-Null
New-Item -ItemType Directory -Path $appLogsOutDir -Force | Out-Null

$utf8NoBom = [System.Text.UTF8Encoding]::new($false)

function Write-Utf8NoBom {
  param(
    [string]$Path,
    [string]$Content
  )
  [System.IO.File]::WriteAllText($Path, $Content, $utf8NoBom)
}

function Write-ScenarioLog {
  param([string]$Message)
  $line = "[$([DateTime]::UtcNow.ToString('o'))] $Message"
  [System.IO.File]::AppendAllText($scenarioLogPath, "$line`n", $utf8NoBom)
  Write-Host $line
}

function Parse-FourPartVersion {
  param([string]$RawText)
  if ([string]::IsNullOrWhiteSpace($RawText)) { return $null }
  $m = [regex]::Match($RawText, '(\d+)\.(\d+)\.(\d+)\.(\d+)')
  if (-not $m.Success) { return $null }
  return [pscustomobject]@{
    Full  = "$($m.Groups[1].Value).$($m.Groups[2].Value).$($m.Groups[3].Value).$($m.Groups[4].Value)"
    Major = [int]$m.Groups[1].Value
    Build = "$($m.Groups[1].Value).$($m.Groups[2].Value).$($m.Groups[3].Value)"
  }
}

function Get-FreeLoopbackPort {
  $listener = [System.Net.Sockets.TcpListener]::new([System.Net.IPAddress]::Loopback, 0)
  $listener.Start()
  try {
    return ([System.Net.IPEndPoint]$listener.LocalEndpoint).Port
  } finally {
    $listener.Stop()
  }
}

function Resolve-InstalledAppExe {
  param([string]$ExplicitPath)
  if (-not [string]::IsNullOrWhiteSpace($ExplicitPath)) {
    if (-not (Test-Path -LiteralPath $ExplicitPath)) {
      throw "Explicit InstalledExePath does not exist: $ExplicitPath"
    }
    return (Resolve-Path -LiteralPath $ExplicitPath).Path
  }

  $candidateDirs = [System.Collections.Generic.List[string]]::new()
  $uninstallRoots = @(
    'HKCU:\Software\Microsoft\Windows\CurrentVersion\Uninstall\*',
    'HKLM:\Software\Microsoft\Windows\CurrentVersion\Uninstall\*'
  )
  foreach ($regPath in $uninstallRoots) {
    $entries = Get-ItemProperty -Path $regPath -ErrorAction SilentlyContinue |
      Where-Object {
        ($_.PSObject.Properties['DisplayName'] -and $_.DisplayName -like '*Agent Neo*') -or
        ($_.PSObject.Properties['UninstallString'] -and $_.UninstallString -like '*Agent Neo*')
      }
    foreach ($entry in $entries) {
      if ($entry.PSObject.Properties['InstallLocation'] -and -not [string]::IsNullOrWhiteSpace($entry.InstallLocation)) {
        $candidateDirs.Add($entry.InstallLocation.Trim('"'))
      }
      if ($entry.PSObject.Properties['DisplayIcon'] -and -not [string]::IsNullOrWhiteSpace($entry.DisplayIcon)) {
        $iconExe = ($entry.DisplayIcon -split ',')[0].Trim('"')
        if ((Test-Path -LiteralPath $iconExe) -and ($iconExe -notmatch 'uninstall')) {
          return (Resolve-Path -LiteralPath $iconExe).Path
        }
      }
    }
  }

  if ($env:LOCALAPPDATA) {
    $candidateDirs.Add((Join-Path $env:LOCALAPPDATA 'Agent Neo'))
    $candidateDirs.Add((Join-Path (Join-Path $env:LOCALAPPDATA 'Programs') 'Agent Neo'))
  }

  foreach ($dir in $candidateDirs) {
    foreach ($exeName in @('Agent Neo.exe', 'code-agent-tauri.exe')) {
      $candidate = Join-Path $dir $exeName
      if (Test-Path -LiteralPath $candidate) {
        return (Resolve-Path -LiteralPath $candidate).Path
      }
    }
  }
  throw 'Unable to locate installed Agent Neo executable after NSIS installation'
}

function Get-InstalledWebView2Version {
  param([string]$OverrideVersion)
  if (-not [string]::IsNullOrWhiteSpace($OverrideVersion)) {
    return $OverrideVersion.Trim()
  }
  $regKeys = @(
    'HKLM:\SOFTWARE\WOW6432Node\Microsoft\EdgeUpdate\Clients\{F3017226-FE2A-4295-8BDF-00C3A9A7E4C5}',
    'HKCU:\Software\Microsoft\EdgeUpdate\Clients\{F3017226-FE2A-4295-8BDF-00C3A9A7E4C5}',
    'HKLM:\SOFTWARE\Microsoft\EdgeUpdate\Clients\{F3017226-FE2A-4295-8BDF-00C3A9A7E4C5}'
  )
  foreach ($key in $regKeys) {
    $item = Get-ItemProperty -Path $key -ErrorAction SilentlyContinue
    if ($item -and $item.PSObject.Properties['pv'] -and -not [string]::IsNullOrWhiteSpace($item.pv) -and $item.pv -ne '0.0.0.0') {
      return [string]$item.pv
    }
  }
  throw 'WebView2 Evergreen Runtime version not found in registry'
}

function Resolve-MatchingEdgeDriver {
  param(
    [string]$ExplicitDriverPath,
    [pscustomobject]$RuntimeVersion
  )
  if (-not [string]::IsNullOrWhiteSpace($ExplicitDriverPath)) {
    if (-not (Test-Path -LiteralPath $ExplicitDriverPath)) {
      throw "Explicit EdgeDriverPath does not exist: $ExplicitDriverPath"
    }
    $verOut = (& $ExplicitDriverPath --version 2>&1 | Out-String).Trim()
    $parsed = Parse-FourPartVersion -RawText $verOut
    return [pscustomobject]@{ Path = (Resolve-Path -LiteralPath $ExplicitDriverPath).Path; Version = $parsed; Raw = $verOut }
  }

  $existingCandidates = [System.Collections.Generic.List[string]]::new()
  if ($env:EDGEWEBDRIVER) {
    $existingCandidates.Add((Join-Path $env:EDGEWEBDRIVER 'msedgedriver.exe'))
  }
  $cmdDriver = Get-Command 'msedgedriver.exe' -ErrorAction SilentlyContinue
  if ($cmdDriver) {
    $existingCandidates.Add($cmdDriver.Source)
  }

  foreach ($cand in $existingCandidates) {
    if (Test-Path -LiteralPath $cand) {
      $verOut = (& $cand --version 2>&1 | Out-String).Trim()
      $parsed = Parse-FourPartVersion -RawText $verOut
      if ($parsed -and $parsed.Build -eq $RuntimeVersion.Build) {
        return [pscustomobject]@{ Path = (Resolve-Path -LiteralPath $cand).Path; Version = $parsed; Raw = $verOut }
      }
    }
  }

  $driverCacheDir = Join-Path $env:TEMP "neo-realrun-edgedriver-$($RuntimeVersion.Full)"
  $downloadedExe = Join-Path $driverCacheDir 'msedgedriver.exe'
  if (-not (Test-Path -LiteralPath $downloadedExe)) {
    New-Item -ItemType Directory -Path $driverCacheDir -Force | Out-Null
    $zipPath = Join-Path $driverCacheDir 'edgedriver_win64.zip'
    $targetVer = $RuntimeVersion.Full
    $directUrl = "https://msedgedriver.microsoft.com/$targetVer/edgedriver_win64.zip"
    try {
      Write-ScenarioLog "Downloading matching EdgeDriver from $directUrl"
      Invoke-WebRequest -Uri $directUrl -OutFile $zipPath -UseBasicParsing -TimeoutSec 60
    } catch {
      $latestMetaUrl = "https://msedgedriver.microsoft.com/LATEST_RELEASE_$($RuntimeVersion.Major)_WINDOWS"
      Write-ScenarioLog "Exact EdgeDriver $targetVer unavailable; resolving major release from $latestMetaUrl"
      $resp = Invoke-WebRequest -Uri $latestMetaUrl -UseBasicParsing -TimeoutSec 30
      $content = if ($resp.Content -is [byte[]]) { [System.Text.Encoding]::UTF8.GetString($resp.Content) } else { [string]$resp.Content }
      $fallback = Parse-FourPartVersion -RawText $content
      if (-not $fallback -or $fallback.Build -ne $RuntimeVersion.Build) {
        throw "No EdgeDriver for WebView2 build $($RuntimeVersion.Build); release endpoint returned '$content'"
      }
      $targetVer = $fallback.Full
      $fallbackUrl = "https://msedgedriver.microsoft.com/$targetVer/edgedriver_win64.zip"
      Write-ScenarioLog "Downloading matching EdgeDriver from $fallbackUrl"
      Invoke-WebRequest -Uri $fallbackUrl -OutFile $zipPath -UseBasicParsing -TimeoutSec 60
    }
    Expand-Archive -LiteralPath $zipPath -DestinationPath $driverCacheDir -Force
  }
  if (-not (Test-Path -LiteralPath $downloadedExe)) {
    throw "Failed to acquire msedgedriver.exe under $driverCacheDir"
  }
  $finalVerOut = (& $downloadedExe --version 2>&1 | Out-String).Trim()
  $finalParsed = Parse-FourPartVersion -RawText $finalVerOut
  return [pscustomobject]@{ Path = $downloadedExe; Version = $finalParsed; Raw = $finalVerOut }
}

function Initialize-GuiAutomation {
  Add-Type -AssemblyName UIAutomationClient
  Add-Type -AssemblyName UIAutomationTypes
  Add-Type -AssemblyName System.Windows.Forms
  Add-Type -AssemblyName System.Drawing

  Add-Type @"
using System;
using System.Runtime.InteropServices;
public static class NeoWin32Gui {
  [DllImport("user32.dll")]
  public static extern bool SetProcessDPIAware();
  [DllImport("user32.dll")]
  public static extern bool SetForegroundWindow(IntPtr hWnd);
  [DllImport("user32.dll")]
  public static extern IntPtr GetForegroundWindow();
  [DllImport("user32.dll")]
  public static extern bool ShowWindow(IntPtr hWnd, int nCmdShow);
  [DllImport("user32.dll")]
  public static extern bool IsWindow(IntPtr hWnd);
  [DllImport("user32.dll")]
  public static extern bool IsWindowVisible(IntPtr hWnd);
  [DllImport("user32.dll")]
  public static extern bool IsIconic(IntPtr hWnd);
}
"@
  [void][NeoWin32Gui]::SetProcessDPIAware()
}

$nativeSnapshots = [System.Collections.Generic.List[object]]::new()
$stepResults = [System.Collections.Generic.List[object]]::new()
$appProcess = $null
$driverProcess = $null
$driverSessionId = $null
$driverBaseUrl = $null
$failureStage = $null
$errorCode = $null
$errorMessage = $null
$scenarioPassed = $false
$resolvedRuntimeVerStr = $null
$liveRuntimeVerStr = $null
$tasklistExitCode = $null
$resolvedDriverVerStr = $null
$appVersionStr = $null
$osVersionStr = [System.Environment]::OSVersion.VersionString
$residentDaemonProcess = $null
$tasklistAfterStopExitCode = $null
$residentExtraPayload = $null
$harnessCleanupState = [ordered]@{
  killedAppProcess    = $false
  killedDaemonProcess = $false
  removedDaemonPid    = $false
}

function Get-NativeWindowObservation {
  param([string]$Label)
  $root = [System.Windows.Automation.AutomationElement]::RootElement
  $children = $root.FindAll(
    [System.Windows.Automation.TreeScope]::Children,
    [System.Windows.Automation.Condition]::TrueCondition
  )
  $observed = [System.Collections.Generic.List[object]]::new()
  $printDetected = $false

  for ($i = 0; $i -lt $children.Count; $i++) {
    $el = $children.Item($i)
    try {
      $name = [string]$el.Current.Name
      $className = [string]$el.Current.ClassName
      $procId = [int]$el.Current.ProcessId
      $ctrlType = [string]$el.Current.ControlType.ProgrammaticName
      $isPrint = $false
      if ($className -eq '#32770' -and $name -match '(?i)(^print$|打印|print to pdf)') {
        $isPrint = $true
      } elseif ($name -match '(?i)(^print$|^打印$|microsoft print|system print)') {
        $isPrint = $true
      }
      if ($isPrint) { $printDetected = $true }
      $observed.Add([ordered]@{
        name        = $name
        className   = $className
        processId   = $procId
        handle      = [long]$el.Current.NativeWindowHandle
        controlType = $ctrlType
        isPrint     = $isPrint
      })

      if ($appProcess -and $procId -eq $appProcess.Id) {
        $ownedDialogs = $el.FindAll(
          [System.Windows.Automation.TreeScope]::Descendants,
          (New-Object System.Windows.Automation.PropertyCondition(
            [System.Windows.Automation.AutomationElement]::ControlTypeProperty,
            [System.Windows.Automation.ControlType]::Window
          ))
        )
        for ($j = 0; $j -lt $ownedDialogs.Count; $j++) {
          $sub = $ownedDialogs.Item($j)
          $subName = [string]$sub.Current.Name
          $subClass = [string]$sub.Current.ClassName
          $isNeoQuitDialog = ($subClass -eq '#32770') -and ($subName -in @('确定要退出 Agent Neo 吗？', 'Quit Agent Neo?'))
          $subIsPrint = ((-not $isNeoQuitDialog) -and ($subClass -eq '#32770')) -or ($subName -match '(?i)(^print$|^打印$|print dialog|microsoft print)')
          if ($subIsPrint) { $printDetected = $true }
          $observed.Add([ordered]@{
            name        = $subName
            className   = $subClass
            processId   = [int]$sub.Current.ProcessId
            handle      = [long]$sub.Current.NativeWindowHandle
            controlType = 'ControlType.Window(Owned)'
            isPrint     = $subIsPrint
          })
        }
      }
    } catch {
      # Transient window closed during enumeration; continue scanning remaining windows.
    }
  }

  $record = [ordered]@{
    label               = $Label
    capturedAt          = [DateTime]::UtcNow.ToString('o')
    printDialogDetected = $printDetected
    checkedWindowCount  = $observed.Count
    observedWindows     = $observed.ToArray()
  }
  $nativeSnapshots.Add($record)
  return $record
}

function Save-FullScreenPng {
  param([string]$RelativePath)
  $fullPath = Join-Path $OutDir ($RelativePath -replace '/', '\')
  New-Item -ItemType Directory -Path (Split-Path -Parent $fullPath) -Force | Out-Null
  $bounds = [System.Windows.Forms.Screen]::PrimaryScreen.Bounds
  if ($bounds.Width -lt 800 -or $bounds.Height -lt 600) {
    throw "Primary screen bounds $($bounds.Width)x$($bounds.Height) smaller than required full-screen minimum"
  }
  $bmp = New-Object System.Drawing.Bitmap($bounds.Width, $bounds.Height)
  $gfx = [System.Drawing.Graphics]::FromImage($bmp)
  try {
    $gfx.CopyFromScreen($bounds.Location, [System.Drawing.Point]::Empty, $bounds.Size)
    $bmp.Save($fullPath, [System.Drawing.Imaging.ImageFormat]::Png)
  } finally {
    $gfx.Dispose()
    $bmp.Dispose()
  }
  if (-not (Test-Path -LiteralPath $fullPath) -or (Get-Item -LiteralPath $fullPath).Length -le 0) {
    throw "Failed to save full-screen PNG at $fullPath"
  }
  $hash = (Get-FileHash -Algorithm SHA256 -LiteralPath $fullPath).Hash.ToLowerInvariant()
  return [ordered]@{
    path   = $RelativePath
    sha256 = $hash
    width  = $bounds.Width
    height = $bounds.Height
  }
}

function Invoke-WebDriverRequest {
  param(
    [string]$Method,
    [string]$Path,
    [object]$Body = $null
  )
  $uri = "$driverBaseUrl$Path"
  $params = @{
    Method          = $Method
    Uri             = $uri
    UseBasicParsing = $true
    TimeoutSec      = 30
    ContentType     = 'application/json; charset=utf-8'
  }
  if ($null -ne $Body) {
    $jsonBody = $Body | ConvertTo-Json -Depth 10 -Compress
    $params['Body'] = [System.Text.Encoding]::UTF8.GetBytes($jsonBody)
  }
  $resp = Invoke-RestMethod @params
  return $resp
}

function Invoke-DomScript {
  param(
    [string]$Script,
    [object[]]$Arguments = @()
  )
  $res = Invoke-WebDriverRequest -Method 'POST' -Path "/session/$driverSessionId/execute/sync" -Body @{
    script = $Script
    args   = $Arguments
  }
  return $res.value
}

function Focus-AppWindow {
  if (-not $appProcess) { throw 'Application process is not running' }
  $appProcess.Refresh()
  if ($appProcess.HasExited) {
    throw "Installed Agent Neo exited prematurely with code $($appProcess.ExitCode)"
  }
  $hwnd = $appProcess.MainWindowHandle
  if ($hwnd -eq [IntPtr]::Zero) {
    throw 'Installed Agent Neo MainWindowHandle is zero'
  }
  [void][NeoWin32Gui]::ShowWindow($hwnd, 9)
  [void][NeoWin32Gui]::SetForegroundWindow($hwnd)
  $deadline = [DateTime]::UtcNow.AddSeconds(3)
  while ([NeoWin32Gui]::GetForegroundWindow() -ne $hwnd -and [DateTime]::UtcNow -lt $deadline) {
    Start-Sleep -Milliseconds 50
  }
  if ([NeoWin32Gui]::GetForegroundWindow() -ne $hwnd) {
    throw "Agent Neo window $hwnd could not acquire foreground"
  }
}

function Send-AppKeys {
  param(
    [string]$Keys,
    [IntPtr]$ExpectedWindowHandle = [IntPtr]::Zero
  )
  $appProcess.Refresh()
  $expected = if ($ExpectedWindowHandle -ne [IntPtr]::Zero) { $ExpectedWindowHandle } else { $appProcess.MainWindowHandle }
  $actual = [NeoWin32Gui]::GetForegroundWindow()
  if ($expected -eq [IntPtr]::Zero -or $actual -ne $expected) {
    throw "Refusing to send keys: foreground window $actual is not the launched Neo window $expected"
  }
  [System.Windows.Forms.SendKeys]::SendWait($Keys)
  return [ordered]@{
    appProcessId = $appProcess.Id
    appWindowHandle = $expected.ToInt64()
    foregroundWindowHandle = $actual.ToInt64()
  }
}

try {
  $failureStage = 'scenario-validation'
  Write-ScenarioLog "scenario=$Scenario testedSha=$TestedSha installerSha256=$InstallerSha256"
  $allowed = @($spec.allowedScenarios)
  if ($allowed -cnotcontains $Scenario) {
    $errorCode = 'UNKNOWN_SCENARIO'
    throw "Scenario '$Scenario' is not in allowlist: $($allowed -join ', ')"
  }

  $failureStage = 'driver-preflight'
  $exePath = Resolve-InstalledAppExe -ExplicitPath $InstalledExePath
  $appVersionStr = [System.Diagnostics.FileVersionInfo]::GetVersionInfo($exePath).ProductVersion
  $rawRuntimeVer = Get-InstalledWebView2Version -OverrideVersion $WebView2VersionOverride
  $parsedRuntime = Parse-FourPartVersion -RawText $rawRuntimeVer
  if (-not $parsedRuntime) {
    $errorCode = 'WEBVIEW2_RUNTIME_VERSION_INVALID'
    throw "Unable to parse WebView2 runtime version '$rawRuntimeVer'"
  }
  $resolvedRuntimeVerStr = $parsedRuntime.Full

  $driverInfo = Resolve-MatchingEdgeDriver -ExplicitDriverPath $EdgeDriverPath -RuntimeVersion $parsedRuntime
  if (-not $driverInfo.Version) {
    $errorCode = 'EDGEDRIVER_VERSION_INVALID'
    throw "Unable to parse EdgeDriver version from '$($driverInfo.Raw)'"
  }
  $resolvedDriverVerStr = $driverInfo.Version.Full
  Write-ScenarioLog "installedExe=$exePath appVersion=$appVersionStr webview2Runtime=$resolvedRuntimeVerStr edgeDriver=$resolvedDriverVerStr edgeDriverPath=$($driverInfo.Path)"

  if ($parsedRuntime.Build -ne $driverInfo.Version.Build) {
    $errorCode = 'WEBVIEW2_DRIVER_MISMATCH'
    throw "WebView2 runtime $resolvedRuntimeVerStr mismatches EdgeDriver $resolvedDriverVerStr"
  }

  $failureStage = 'gui-preflight'
  Initialize-GuiAutomation
  if ($Scenario -in @('resident-host-quit-cim-baseline', 'resident-host-attach-lifecycle', 'resident-host-nonascii-path', 'stop-and-quit-resume')) {
    . (Join-Path $scriptRoot 'invoke-windows-resident-host-scenarios.ps1')
    $residentExtraPayload = Invoke-ResidentHostScenario
  } else {
  # Match WEBVIEW2_DEBUG_PORT in build-unsigned-tauri-overlay.mjs.
  $debugPort = 9339
  $driverPort = Get-FreeLoopbackPort

  $psi = [System.Diagnostics.ProcessStartInfo]::new($exePath)
  $psi.UseShellExecute = $false
  $psi.WorkingDirectory = Split-Path -Parent $exePath
  $psi.EnvironmentVariables['CODE_AGENT_DATA_DIR'] = $DataDir
  $psi.EnvironmentVariables['WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS'] = "--remote-debugging-port=$debugPort"
  $appProcess = [System.Diagnostics.Process]::Start($psi)
  Write-ScenarioLog "Launched installed Agent Neo pid=$($appProcess.Id) with process-local CODE_AGENT_DATA_DIR=$DataDir and loopback debugPort=$debugPort"
  $windowDeadline = [DateTime]::UtcNow.AddSeconds(75)
  $lastCdpError = 'none'
  $lastTargetUrls = 'no response'
  $lastWindowHandle = 0
  $webviewReady = $false
  while ([DateTime]::UtcNow -lt $windowDeadline) {
    $appProcess.Refresh()
    if ($appProcess.HasExited) {
      $errorCode = 'APP_EXITED_DURING_BOOT'
      throw "Installed Agent Neo exited during startup with code $($appProcess.ExitCode)"
    }
    $lastWindowHandle = $appProcess.MainWindowHandle.ToInt64()
    if ($lastWindowHandle -ne 0) {
      try {
        $targets = Invoke-RestMethod -Uri "http://127.0.0.1:$debugPort/json/list" -UseBasicParsing -TimeoutSec 3
        $lastTargetUrls = ($targets | ForEach-Object { $_.url }) -join ', '
        $mainTarget = @($targets) | Where-Object { $_.type -eq 'page' -and $_.url -like 'http://localhost:8180*' } | Select-Object -First 1
        if ($mainTarget) {
          $verJson = Invoke-RestMethod -Uri "http://127.0.0.1:$debugPort/json/version" -UseBasicParsing -TimeoutSec 3
          $liveVer = Parse-FourPartVersion -RawText ([string]$verJson.Browser)
          if ($liveVer) {
            $liveRuntimeVerStr = $liveVer.Full
            Write-ScenarioLog "liveWebview2Runtime=$liveRuntimeVerStr edgeDriver=$resolvedDriverVerStr"
            if ($liveVer.Build -ne $driverInfo.Version.Build) {
              $errorCode = 'WEBVIEW2_DRIVER_MISMATCH'
              throw "Running WebView2 runtime $liveRuntimeVerStr mismatches EdgeDriver $resolvedDriverVerStr"
            }
            $webviewReady = $true
            break
          }
        }
      } catch {
        if ($errorCode -eq 'WEBVIEW2_DRIVER_MISMATCH') { throw }
        $lastCdpError = $_.Exception.Message -replace '[\r\n]+', ' '
      }
    }
    Start-Sleep -Milliseconds 500
  }
  if (-not $webviewReady) {
    $errorCode = 'WEBVIEW2_TARGET_TIMEOUT'
    try {
      . (Join-Path $scriptRoot 'webview2-timeout-diagnostics.ps1')
      $details = Get-WebView2TimeoutDiagnostics $lastWindowHandle $psi $appProcess $debugPort
    } catch { $details = "mainWindowHandle=$lastWindowHandle diagnosticsError=$($_.Exception.Message)" }
    throw "Timed out waiting for foreground Agent Neo window and WebView2 target on 127.0.0.1:$debugPort (last CDP error=$lastCdpError, target URLs=[$($lastTargetUrls -replace '[\r\n]+', ' ')]) $details"
  }
  Focus-AppWindow

  $driverPsi = [System.Diagnostics.ProcessStartInfo]::new($driverInfo.Path, "--port=$driverPort")
  $driverPsi.UseShellExecute = $false
  $driverPsi.CreateNoWindow = $true
  $driverProcess = [System.Diagnostics.Process]::Start($driverPsi)
  $driverBaseUrl = "http://127.0.0.1:$driverPort"

  $driverReady = $false
  $driverDeadline = [DateTime]::UtcNow.AddSeconds(20)
  while ([DateTime]::UtcNow -lt $driverDeadline) {
    try {
      $statusResp = Invoke-RestMethod -Uri "$driverBaseUrl/status" -UseBasicParsing -TimeoutSec 2
      if ($statusResp.value.ready -eq $true) {
        $driverReady = $true
        break
      }
    } catch {}
    Start-Sleep -Milliseconds 250
  }
  if (-not $driverReady) {
    $errorCode = 'EDGEDRIVER_START_TIMEOUT'
    throw "Timed out waiting for msedgedriver readiness on $driverBaseUrl"
  }

  # Attach EdgeDriver using Microsoft's documented WebView2 attach capabilities (EdgeOptions.UseWebView + DebuggerAddress).
  $attachResp = Invoke-WebDriverRequest -Method 'POST' -Path '/session' -Body @{
    capabilities = @{
      alwaysMatch = @{
        browserName      = 'webview2'
        'ms:edgeOptions' = @{
          debuggerAddress = "127.0.0.1:$debugPort"
        }
      }
    }
  }
  $driverSessionId = [string]$attachResp.value.sessionId
  if ([string]::IsNullOrWhiteSpace($driverSessionId)) {
    $errorCode = 'EDGEDRIVER_ATTACH_FAILED'
    throw 'EdgeDriver returned an empty sessionId when attaching to WebView2'
  }
  Write-ScenarioLog "Attached EdgeDriver session=$driverSessionId to WebView2 debuggerAddress=127.0.0.1:$debugPort"

  $handlesResp = Invoke-WebDriverRequest -Method 'GET' -Path "/session/$driverSessionId/window/handles"
  foreach ($handle in @($handlesResp.value)) {
    [void](Invoke-WebDriverRequest -Method 'POST' -Path "/session/$driverSessionId/window" -Body @{ handle = $handle })
    $urlResp = Invoke-WebDriverRequest -Method 'GET' -Path "/session/$driverSessionId/url"
    if ([string]$urlResp.value -like 'http://localhost:8180*') {
      break
    }
  }

  $seedTitle = [string]$spec.seededConversation.title
  $seedSessionId = [string]$spec.seededConversation.sessionId
  $knownPhrase = [string]$spec.seededConversation.knownPhrase

  # Wait for production renderer hydration, dismiss any startup modal via Escape, and select seeded conversation.
  $hydrateDeadline = [DateTime]::UtcNow.AddSeconds(30)
  $conversationReady = $false
  while ([DateTime]::UtcNow -lt $hydrateDeadline) {
    Focus-AppWindow
    $prepState = Invoke-DomScript -Arguments @($seedSessionId, $knownPhrase) -Script @"
      const [sessionId, targetPhrase] = arguments;
      const openDialogs = Array.from(document.querySelectorAll('[role="dialog"]'));
      if (openDialogs.length > 0) {
        return { stage: 'modal-open', dialogCount: openDialogs.length };
      }
      const expandBtn = document.querySelector('button[aria-label="展开侧栏"], button[aria-label="Expand sidebar"]');
      if (expandBtn) {
        expandBtn.click();
        return { stage: 'expanding-sidebar' };
      }
      const chat = document.querySelector('[data-current-session-id]');
      const messages = chat?.querySelector('[data-virtuoso-first-item-index]');
      if (chat?.getAttribute('data-current-session-id') === sessionId && messages?.innerText.includes(targetPhrase)) {
        return { stage: 'ready' };
      }
      const row = Array.from(document.querySelectorAll('[data-session-id]'))
        .find((el) => el.getAttribute('data-session-id') === sessionId);
      if (row && chat?.getAttribute('data-current-session-id') !== sessionId) {
        row.click();
        return { stage: 'clicked-session' };
      }
      return { stage: 'waiting-for-seed' };
"@
    if ($prepState.stage -eq 'modal-open') {
      [void](Send-AppKeys -Keys '{ESC}')
      Start-Sleep -Milliseconds 350
      continue
    }
    if ($prepState.stage -eq 'ready') {
      $conversationReady = $true
      break
    }
    Start-Sleep -Milliseconds 400
  }
  if (-not $conversationReady) {
    $errorCode = 'SEEDED_CONVERSATION_NOT_READY'
    throw "Seeded conversation '$seedTitle' with phrase '$knownPhrase' did not become active in renderer"
  }

  $failureStage = 'step-execution'
  $scenarioSpec = $spec.scenarios.$Scenario

  # Watch through the delayed startup auth check, then do a read-only final check.
  $authProbe = @"
    const titles = ['注册', '登录', 'Sign up', 'Sign in'];
    const dialog = Array.from(document.querySelectorAll('[role="dialog"]'))
      .find(el => titles.includes(el.getAttribute('aria-label')));
    const close = dialog?.querySelector('button[aria-label="关闭"], button[aria-label="Close"]');
    if (arguments[0] && close) close.click();
    return { open: Boolean(dialog), clicked: Boolean(arguments[0] && close) };
"@
  for ($poll = 0; $poll -lt 16; $poll++) {
    $auth = Invoke-DomScript -Script $authProbe -Arguments @($true)
    if ($auth.clicked) { Write-ScenarioLog 'Clicked startup auth dialog close button' }
    Start-Sleep -Milliseconds 250
  }
  if ((Invoke-DomScript -Script $authProbe -Arguments @($false)).open) {
    $errorCode = 'AUTH_DIALOG_NOT_DISMISSED'
    throw 'Startup auth dialog still open before Ctrl+P'
  }

  # Step 1: Ctrl+P with expanded sidebar
  $step1Spec = $scenarioSpec.steps[0]
  Focus-AppWindow
  [void](Invoke-DomScript -Script 'if (document.activeElement && document.activeElement.blur) document.activeElement.blur(); return true;')
  Start-Sleep -Milliseconds 150
  $foreground1 = Send-AppKeys -Keys $step1Spec.accelerator
  Start-Sleep -Milliseconds 650

  $native1 = Get-NativeWindowObservation -Label $step1Spec.id
  $dom1 = Invoke-DomScript -Arguments @($seedTitle) -Script @"
    const [targetTitle] = arguments;
    const searchInput = document.querySelector('input[aria-label="搜索会话标题与消息内容"], input[aria-label="Search session titles and message content"]');
    const dialog = searchInput ? searchInput.closest('[role="dialog"]') : null;
    const collapseBtn = document.querySelector('button[aria-label="收起侧栏"], button[aria-label="Collapse sidebar"]');
    const expandBtn = document.querySelector('button[aria-label="展开侧栏"], button[aria-label="Expand sidebar"]');
    const sidebarHost = collapseBtn ? collapseBtn.closest('div[aria-hidden]') : null;
    const sidebarCollapsed = sidebarHost
      ? sidebarHost.getAttribute('aria-hidden') === 'true'
      : Boolean(expandBtn);
    const dialogText = dialog ? (dialog.innerText || '') : '';
    return {
      sidebarCollapsed,
      sessionSearchDialogOpen: Boolean(dialog && searchInput),
      inputFocused: Boolean(searchInput && document.activeElement === searchInput),
      activeElementAriaLabel: document.activeElement ? (document.activeElement.getAttribute('aria-label') || '') : '',
      seededConversationListed: dialogText.includes(targetTitle)
    };
"@
  Write-ScenarioLog "step=$($step1Spec.id) dom=$($dom1 | ConvertTo-Json -Compress) foreground=$($foreground1 | ConvertTo-Json -Compress) nativePrint=$($native1.printDialogDetected) checkedWindows=$($native1.checkedWindowCount)"
  $shot1 = Save-FullScreenPng -RelativePath $step1Spec.screenshot
  $step1Passed = ($dom1.sidebarCollapsed -eq $false) -and ($dom1.sessionSearchDialogOpen -eq $true) -and ($dom1.inputFocused -eq $true) -and ($dom1.seededConversationListed -eq $true) -and ($native1.printDialogDetected -eq $false)
  $stepResults.Add([ordered]@{
    id                   = $step1Spec.id
    assertedScreen       = $step1Spec.assertedScreen
    passed               = [bool]$step1Passed
    screenshot           = $shot1.path
    screenshotSha256     = $shot1.sha256
    screenshotDimensions = [ordered]@{ width = $shot1.width; height = $shot1.height }
    dom                  = $dom1
    foreground           = $foreground1
    nativeWindow         = $native1
    observedAt           = [DateTime]::UtcNow.ToString('o')
  })
  if (-not $step1Passed) {
    $errorCode = 'STEP_1_ASSERTION_FAILED'
    throw "Step $($step1Spec.id) failed: dom=$($dom1 | ConvertTo-Json -Compress) nativePrint=$($native1.printDialogDetected)"
  }

  # Close session search modal and collapse sidebar for Step 2
  Focus-AppWindow
  [void](Send-AppKeys -Keys '{ESC}')
  Start-Sleep -Milliseconds 350
  $collapsedOk = Invoke-DomScript -Script @"
    const collapseBtn = document.querySelector('button[aria-label="收起侧栏"], button[aria-label="Collapse sidebar"]');
    if (!collapseBtn) return false;
    collapseBtn.click();
    return true;
"@
  if (-not $collapsedOk) {
    $errorCode = 'SIDEBAR_COLLAPSE_CONTROL_MISSING'
    throw 'Could not locate sidebar collapse button before Step 2'
  }
  Start-Sleep -Milliseconds 400

  # Step 2: Ctrl+P with collapsed sidebar
  $step2Spec = $scenarioSpec.steps[1]
  Focus-AppWindow
  $foreground2 = Send-AppKeys -Keys $step2Spec.accelerator
  Start-Sleep -Milliseconds 650

  $native2 = Get-NativeWindowObservation -Label $step2Spec.id
  $dom2 = Invoke-DomScript -Arguments @($seedTitle) -Script @"
    const [targetTitle] = arguments;
    const searchInput = document.querySelector('input[aria-label="搜索会话标题与消息内容"], input[aria-label="Search session titles and message content"]');
    const dialog = searchInput ? searchInput.closest('[role="dialog"]') : null;
    const collapseBtn = document.querySelector('button[aria-label="收起侧栏"], button[aria-label="Collapse sidebar"]');
    const expandBtn = document.querySelector('button[aria-label="展开侧栏"], button[aria-label="Expand sidebar"]');
    const sidebarHost = collapseBtn ? collapseBtn.closest('div[aria-hidden]') : null;
    const sidebarCollapsed = sidebarHost
      ? sidebarHost.getAttribute('aria-hidden') === 'true' && Boolean(expandBtn)
      : Boolean(expandBtn);
    const dialogText = dialog ? (dialog.innerText || '') : '';
    return {
      sidebarCollapsed,
      sessionSearchDialogOpen: Boolean(dialog && searchInput),
      inputFocused: Boolean(searchInput && document.activeElement === searchInput),
      activeElementAriaLabel: document.activeElement ? (document.activeElement.getAttribute('aria-label') || '') : '',
      seededConversationListed: dialogText.includes(targetTitle)
    };
"@
  Write-ScenarioLog "step=$($step2Spec.id) dom=$($dom2 | ConvertTo-Json -Compress) foreground=$($foreground2 | ConvertTo-Json -Compress) nativePrint=$($native2.printDialogDetected) checkedWindows=$($native2.checkedWindowCount)"
  $shot2 = Save-FullScreenPng -RelativePath $step2Spec.screenshot
  $step2Passed = ($dom2.sidebarCollapsed -eq $true) -and ($dom2.sessionSearchDialogOpen -eq $true) -and ($dom2.inputFocused -eq $true) -and ($dom2.seededConversationListed -eq $true) -and ($native2.printDialogDetected -eq $false)
  $stepResults.Add([ordered]@{
    id                   = $step2Spec.id
    assertedScreen       = $step2Spec.assertedScreen
    passed               = [bool]$step2Passed
    screenshot           = $shot2.path
    screenshotSha256     = $shot2.sha256
    screenshotDimensions = [ordered]@{ width = $shot2.width; height = $shot2.height }
    dom                  = $dom2
    foreground           = $foreground2
    nativeWindow         = $native2
    observedAt           = [DateTime]::UtcNow.ToString('o')
  })
  if (-not $step2Passed) {
    $errorCode = 'STEP_2_ASSERTION_FAILED'
    throw "Step $($step2Spec.id) failed: dom=$($dom2 | ConvertTo-Json -Compress) nativePrint=$($native2.printDialogDetected)"
  }

  # Close session search modal while keeping the same meeting-notes conversation active
  Focus-AppWindow
  [void](Send-AppKeys -Keys '{ESC}')
  Start-Sleep -Milliseconds 350

  # Step 3: Ctrl+F in-session find on the same conversation
  $step3Spec = $scenarioSpec.steps[2]
  Focus-AppWindow
  $foreground3 = Send-AppKeys -Keys $step3Spec.accelerator
  Start-Sleep -Milliseconds 450
  [void](Send-AppKeys -Keys $knownPhrase)
  Start-Sleep -Milliseconds 500

  $native3 = Get-NativeWindowObservation -Label $step3Spec.id
  $dom3 = Invoke-DomScript -Arguments @($knownPhrase) -Script @"
    const [targetPhrase] = arguments;
    const chat = document.querySelector('[data-current-session-id]');
    const messages = chat?.querySelector('[data-virtuoso-first-item-index]');
    const findInput = chat?.querySelector('input[placeholder="搜索当前会话…"], input[placeholder="Search this session…"]');
    const rect = findInput?.getBoundingClientRect();
    const hit = rect && document.elementFromPoint?.(rect.left + rect.width / 2, rect.top + rect.height / 2);
    const findContainer = findInput ? findInput.parentElement : null;
    const counterSpan = findContainer
      ? Array.from(findContainer.querySelectorAll('span')).find((el) => /\d+\/\d+/.test((el.textContent || '').trim()))
      : null;
    const counterText = counterSpan ? (counterSpan.textContent || '').trim() : '';
    const countMatch = counterText.match(/(\d+)\/(\d+)/);
    const matchCount = countMatch ? Number.parseInt(countMatch[2], 10) : 0;
    return {
      activeSessionId: chat?.getAttribute('data-current-session-id') ?? null,
      conversationContainsKnownMessage: Boolean(messages?.innerText.includes(targetPhrase)),
      findBarOpen: Boolean(findInput),
      findBarCenterHitsInput: Boolean(hit && findInput.contains(hit)),
      otherDialogCount: document.querySelectorAll('[role="dialog"]').length,
      inputFocused: Boolean(findInput && document.activeElement === findInput),
      searchQuery: findInput ? findInput.value : '',
      matchCount,
      matchSummaryText: counterText
    };
"@
  Write-ScenarioLog "step=$($step3Spec.id) dom=$($dom3 | ConvertTo-Json -Compress) foreground=$($foreground3 | ConvertTo-Json -Compress) nativePrint=$($native3.printDialogDetected) checkedWindows=$($native3.checkedWindowCount)"
  $shot3 = Save-FullScreenPng -RelativePath $step3Spec.screenshot
  $step3Passed = ($dom3.activeSessionId -ceq $seedSessionId) -and ($dom3.conversationContainsKnownMessage -eq $true) -and ($dom3.findBarOpen -eq $true) -and ($dom3.findBarCenterHitsInput -eq $true) -and ($dom3.otherDialogCount -eq 0) -and ($dom3.inputFocused -eq $true) -and ($dom3.searchQuery -eq $knownPhrase) -and ($dom3.matchCount -ge 1) -and ($native3.printDialogDetected -eq $false)
  $stepResults.Add([ordered]@{
    id                   = $step3Spec.id
    assertedScreen       = $step3Spec.assertedScreen
    passed               = [bool]$step3Passed
    screenshot           = $shot3.path
    screenshotSha256     = $shot3.sha256
    screenshotDimensions = [ordered]@{ width = $shot3.width; height = $shot3.height }
    dom                  = $dom3
    foreground           = $foreground3
    nativeWindow         = $native3
    observedAt           = [DateTime]::UtcNow.ToString('o')
  })
  if (-not $step3Passed) {
    $errorCode = 'STEP_3_ASSERTION_FAILED'
    throw "Step $($step3Spec.id) failed: dom=$($dom3 | ConvertTo-Json -Compress) nativePrint=$($native3.printDialogDetected)"
  }
  }

  $failureStage = $null
  $errorCode = $null
  $scenarioPassed = $true
} catch {
  $errorMessage = $_.Exception.Message
  if ([string]::IsNullOrWhiteSpace($errorCode)) {
    $errorCode = 'SCENARIO_EXECUTION_ERROR'
  }
  Write-ScenarioLog "ERROR stage=$failureStage code=$errorCode message=$errorMessage"
  try {
    [void](Save-FullScreenPng -RelativePath 'screenshots/99-failure-state.png')
  } catch {}
} finally {
  try {
    if ($nativeSnapshots.Count -eq 0) {
      [void](Get-NativeWindowObservation -Label 'fallback-final')
    }
    $anyPrint = @($nativeSnapshots | Where-Object { $_.printDialogDetected -eq $true }).Count -gt 0
    $nativeJson = ([ordered]@{
      capturedAt          = [DateTime]::UtcNow.ToString('o')
      printDialogDetected = [bool]$anyPrint
      snapshots           = $nativeSnapshots.ToArray()
    } | ConvertTo-Json -Depth 8)
    Write-Utf8NoBom -Path $nativeWindowsOutPath -Content "$nativeJson`n"
  } catch {
    Write-ScenarioLog "WARN failed writing native-windows.json: $($_.Exception.Message)"
  }

  try {
    if ($null -eq $tasklistExitCode -or -not (Test-Path -LiteralPath $tasklistOutPath)) {
      $tlOut = (& tasklist.exe /v /fo csv 2>&1 | Out-String)
      $tasklistExitCode = $LASTEXITCODE
      Write-Utf8NoBom -Path $tasklistOutPath -Content $tlOut
    }
    if ($tasklistExitCode -ne 0) {
      throw "tasklist.exe exited with status $tasklistExitCode"
    }
  } catch {
    Write-ScenarioLog "WARN failed capturing tasklist: $($_.Exception.Message)"
    if ($scenarioPassed) {
      $scenarioPassed = $false
      $failureStage = 'evidence-capture'
      $errorCode = 'TASKLIST_CAPTURE_FAILED'
      $errorMessage = $_.Exception.Message
    }
  }

  try {
    $logSources = @(
      @{ Name = 'host'; Path = (Join-Path $DataDir 'logs') },
      @{ Name = 'shell-roaming'; Path = (Join-Path (Join-Path $env:APPDATA 'com.linchen.code-agent') 'logs') },
      @{ Name = 'shell-local'; Path = (Join-Path (Join-Path $env:LOCALAPPDATA 'com.linchen.code-agent') 'logs') }
    )
    foreach ($src in $logSources) {
      if ($src.Path -and (Test-Path -LiteralPath $src.Path)) {
        $dest = Join-Path $appLogsOutDir $src.Name
        New-Item -ItemType Directory -Path $dest -Force | Out-Null
        Copy-Item -Path (Join-Path $src.Path '*') -Destination $dest -Recurse -Force -ErrorAction SilentlyContinue
      }
    }
  } catch {
    Write-ScenarioLog "WARN failed copying Neo logs: $($_.Exception.Message)"
  }

  if ($driverSessionId -and $driverBaseUrl) {
    try {
      [void](Invoke-WebDriverRequest -Method 'DELETE' -Path "/session/$driverSessionId")
    } catch {}
  }
  if ($driverProcess -and -not $driverProcess.HasExited) {
    try {
      & taskkill.exe /PID $driverProcess.Id /T /F 2>&1 | Out-Null
    } catch {}
  }
  if ($appProcess -and -not $appProcess.HasExited) {
    $harnessCleanupState.killedAppProcess = $true
    try {
      & taskkill.exe /PID $appProcess.Id /T /F 2>&1 | Out-Null
    } catch {}
  }
  if ($residentDaemonProcess -and -not $residentDaemonProcess.HasExited) {
    $harnessCleanupState.killedDaemonProcess = $true
    try {
      & taskkill.exe /PID $residentDaemonProcess.Id /T /F 2>&1 | Out-Null
    } catch {}
  }

  $collectedLogs = @()
  if (Test-Path -LiteralPath $appLogsOutDir) {
    $collectedLogs = @(Get-ChildItem -LiteralPath $appLogsOutDir -File -Recurse | ForEach-Object {
      $_.FullName.Substring($OutDir.Length).TrimStart('\', '/') -replace '\\', '/'
    })
  }

  $resultPayload = [ordered]@{
    schemaVersion      = 1
    key                = "$($TestedSha.ToLowerInvariant()):$($InstallerSha256.ToLowerInvariant()):$Scenario"
    testedSha          = $TestedSha.ToLowerInvariant()
    installerSha256    = $InstallerSha256.ToLowerInvariant()
    scenario           = $Scenario
    status             = $(if ($scenarioPassed) { 'passed' } else { 'failed' })
    failureStage       = $failureStage
    errorCode          = $errorCode
    errorMessage       = $errorMessage
    versions           = [ordered]@{
      webview2Runtime = $resolvedRuntimeVerStr
      liveWebview2Runtime = $liveRuntimeVerStr
      edgeDriver      = $resolvedDriverVerStr
      appVersion      = $appVersionStr
      osVersion       = $osVersionStr
    }
    seededConversation = [ordered]@{
      sessionId   = $spec.seededConversation.sessionId
      title       = $spec.seededConversation.title
      knownPhrase = $spec.seededConversation.knownPhrase
    }
    steps              = $stepResults.ToArray()
    artifacts          = [ordered]@{
      screenshots   = @($stepResults | ForEach-Object { $_.screenshot })
      scenarioLog   = 'diagnostics/scenario.log'
      tasklistExitCode = $tasklistExitCode
      tasklist      = 'diagnostics/tasklist.txt'
      nativeWindows = 'diagnostics/native-windows.json'
      appLogsDir    = 'diagnostics/app-logs'
      appLogFiles   = $collectedLogs
    }
    completedAt        = [DateTime]::UtcNow.ToString('o')
  }
  if ($null -ne $residentExtraPayload) {
    foreach ($entryKey in $residentExtraPayload.Keys) {
      if ($entryKey -eq 'extraArtifacts') {
        foreach ($artKey in $residentExtraPayload.extraArtifacts.Keys) {
          $resultPayload.artifacts[$artKey] = $residentExtraPayload.extraArtifacts[$artKey]
        }
      } else {
        $resultPayload[$entryKey] = $residentExtraPayload[$entryKey]
      }
    }
    $resultPayload['harnessCleanup'] = $harnessCleanupState
    if ($null -ne $tasklistAfterStopExitCode) {
      $resultPayload.artifacts['tasklistAfterStopExitCode'] = $tasklistAfterStopExitCode
    }
  }
  $resultJson = ($resultPayload | ConvertTo-Json -Depth 12)
  Write-Utf8NoBom -Path $resultJsonPath -Content "$resultJson`n"
}

if (-not $scenarioPassed) {
  exit 1
}
exit 0
