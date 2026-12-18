function Get-WebView2TimeoutDiagnostics {
  param($LastHandle, $StartInfo, $App, $Port)

  try {
    $handle = ([long]$LastHandle).ToString()
  } catch {
    $handle = "error: $($_.Exception.Message)"
  }

  try {
    $launchArgs = $StartInfo.EnvironmentVariables['WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS']
  } catch {
    $launchArgs = "error: $($_.Exception.Message)"
  }

  try {
    $filter = "Name = 'msedgewebview2.exe' AND ParentProcessId = $($App.Id)"
    $children = @(Get-CimInstance Win32_Process -Filter $filter -OperationTimeoutSec 3 -ErrorAction Stop)
    $commandLines = if ($children.Count) {
      ($children | ForEach-Object {
        if ($_.CommandLine) { $_.CommandLine } else { 'error: command line unavailable' }
      }) -join ' | '
    } else {
      'none found'
    }
  } catch {
    $commandLines = "error: $($_.Exception.Message)"
  }

  try {
    $targets = Invoke-RestMethod -Uri "http://127.0.0.1:$Port/json/list" -UseBasicParsing -TimeoutSec 3 -ErrorAction Stop
    $urls = ($targets | ForEach-Object { $_.url }) -join ', '
    $finalProbe = "[$urls]"
  } catch {
    $finalProbe = "error: $($_.Exception.Message)"
  }

  return "mainWindowHandle=$handle WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS=$launchArgs webView2CommandLines=$commandLines finalTargetUrls=$finalProbe" -replace '[\r\n]+', ' '
}
