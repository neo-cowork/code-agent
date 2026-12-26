function Focus-AppWindow {
  if (-not $appProcess) { throw 'Application process is not running' }
  # On cold attach WebView2 can replace the initial window during startup.
  # Re-read the launched process's handle on every attempt. Never send keys here.
  $deadline = [DateTime]::UtcNow.AddSeconds(10)
  do {
    $appProcess.Refresh()
    if ($appProcess.HasExited) { throw "Agent Neo exited while acquiring foreground" }
    $hwnd = $appProcess.MainWindowHandle
    if ($hwnd -ne [IntPtr]::Zero -and [NeoWin32Gui]::IsWindow($hwnd)) {
      [void][NeoWin32Gui]::ShowWindow($hwnd, 9)
      [void][NeoWin32Gui]::SetForegroundWindow($hwnd)
      if ([NeoWin32Gui]::GetForegroundWindow() -ne $hwnd) {
        try {
          $window = [System.Windows.Automation.AutomationElement]::FromHandle($hwnd)
          if ($window.Current.ProcessId -eq $appProcess.Id) { $window.SetFocus() }
        } catch [System.Windows.Automation.ElementNotAvailableException] {
          # Wait for the replacement window.
        } catch [System.InvalidOperationException] {
          # Not focusable yet. Keep checking the actual foreground handle.
        }
      }
      if ([NeoWin32Gui]::GetForegroundWindow() -eq $hwnd) { return }
    }
    Start-Sleep -Milliseconds 200
  } while ([DateTime]::UtcNow -lt $deadline)
  throw "Agent Neo pid=$($appProcess.Id) window $hwnd could not acquire foreground (actual=$([NeoWin32Gui]::GetForegroundWindow()))"
}
