param(
  [string]$Adb = 'adb',
  [int]$Port = 4177
)

# Re-applies the adb reverse rule whenever the USB connection resets.
function Log($message) {
  Write-Host "$(Get-Date -Format 'yyyy-MM-dd HH:mm:ss')  $message"
}

if (-not (Get-Command $Adb -ErrorAction SilentlyContinue)) {
  Log "adb not found ('$Adb'). Use -Adb to give the full path to adb.exe."
  Read-Host 'Press Enter to close'
  exit 1
}

Log "Watching for a USB device; keeping tcp:$Port reversed."
$ruleActive = $false

while ($true) {
  if (-not $ruleActive) { Log 'Waiting for USB device...' }
  & $Adb wait-for-usb-device
  if (-not (& $Adb reverse --list | Select-String "tcp:$Port")) {
    $output = & $Adb reverse "tcp:$Port" "tcp:$Port" 2>&1
    if ($LASTEXITCODE -eq 0) {
      Log "Device connected; reverse tcp:$Port set."
      $ruleActive = $true
    } else {
      Log "Failed to set reverse rule: $output"
      $ruleActive = $false
    }
  }
  Start-Sleep 5
}
