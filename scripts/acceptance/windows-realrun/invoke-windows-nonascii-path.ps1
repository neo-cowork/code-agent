# Use the installed runtime first so even a single-instance wake has a real
# desktop-shell-attached-daemon event for the continuing PID.
function Invoke-NonAsciiPathScenario {
  $config = $spec.scenarios.$Scenario
  $install = Get-Content -Raw -Encoding UTF8 -LiteralPath (Join-Path $OutDir $config.requiredArtifacts.installation) | ConvertFrom-Json
  if ($InstalledExePath -cne $exePath -or $install.installedExe -cne $exePath -or
      (Split-Path -Parent $exePath) -cne $config.installDir -or $install.dataDir -cne $DataDir -or
      $install.installerSha256 -ne $InstallerSha256 -or $install.arguments -cne "/S /D=$($config.installDir)" -or
      $install.exitCode -ne 0) { throw 'Unicode installation receipt mismatch' }

  $script:HYGIENE_LEAK_PATTERNS += @(
    @{ Category = 'internal-path'; Pattern = '[A-Za-z]:\\|CODE_AGENT_DATA_DIR' },
    @{ Category = 'raw-command'; Pattern = 'powershell(?:\.exe)?|tasklist\.exe|/D=' },
    @{ Category = 'internal-state'; Pattern = 'desktop-shell-|resident-daemon|TASK-ATTACH|runId' }
  )
  $daemon = Start-StandalonePackagedDaemon -StageDir $config.installDir
  $layout = @{ exePath = $exePath; nonAsciiMarker = $config.installDir }
  return Invoke-AttachResidentHostScenario -Staged $layout -InstalledDaemon $daemon -Installation $install
}

function Save-UnicodeObservation {
  param($Task, [string]$Moment, [int]$DaemonPid, [int]$ShellPid, [string]$Csv)
  [void](Record-ActiveTaskRequest -Task $Task -Action $Moment)
  $rows = @($Csv -split '\r?\n' | ConvertFrom-Csv -Header imageName,pid,session,number,memory,status,user,cpu,title |
    Where-Object { $_.pid -eq "$DaemonPid" -or $_.pid -eq "$ShellPid" } |
    ForEach-Object { [ordered]@{ imageName = $_.imageName; pid = [int]$_.pid } })
  if ($rows.Count -ne 2) { throw "Incomplete $Moment tasklist" }
  return $rows
}

function Complete-NonAsciiPathScenario {
  param($Payload, $Installation, $Before, $After, $Task)
  Invoke-IdleQuitNow
  if (-not $script:residentDaemonProcess.WaitForExit(15000)) { throw 'Attached daemon survived idle quit' }
  Save-PostStopTasklistSnapshot
  $Payload.installation = $Installation
  $Payload.lockPath = Join-Path $DataDir 'daemon.pid'
  $Payload.tasklistComparison = [ordered]@{ before = $Before; after = $After }
  $Payload.attach.tasks.continuingTask.prompt = $Task.prompt
  $Payload.attach.tasks.continuingTask.requestId = $Task.requestId
  $Payload.extraArtifacts.tasklistBeforeReopen = 'diagnostics/tasklist-before-reopen.txt'
  $Payload.extraArtifacts.installation = 'diagnostics/installation.json'
  return $Payload
}
