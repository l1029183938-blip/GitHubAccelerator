param($d)

# Build shortcut path from env (avoid batch parameter parsing issues)
$p = Join-Path $env:APPDATA "Microsoft\Windows\Start Menu\Programs\Startup\ProxySwitch.lnk"

# Ensure startup directory exists
$startupDir = Split-Path $p -Parent
if (-not (Test-Path $startupDir)) {
    New-Item -ItemType Directory -Path $startupDir -Force | Out-Null
}

$w = New-Object -ComObject WScript.Shell
$s = $w.CreateShortcut($p)

# Use full path to powershell.exe, call start-proxy.ps1 directly (skip wscript+vbs middle layers)
$psPath = Join-Path $env:SystemRoot "System32\WindowsPowerShell\v1.0\powershell.exe"
if (-not (Test-Path $psPath)) { $psPath = "powershell.exe" }
$s.TargetPath = $psPath
$ps1Path = Join-Path $d "start-proxy.ps1"
$s.Arguments = "-NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -File `"$ps1Path`""
$s.WorkingDirectory = $d
$s.WindowStyle = 7
$s.IconLocation = "shell32.dll,15"
$s.Save()

if (Test-Path $p) { exit 0 } else { exit 1 }
