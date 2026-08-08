param($d)

# 清理 setup.bat 传入时因 %~dp0 末尾 \ 导致的多余引号和斜杠
$d = $d.TrimEnd('"').TrimEnd('\')

# Build shortcut path from env (avoid batch parameter parsing issues)
$p = Join-Path $env:APPDATA "Microsoft\Windows\Start Menu\Programs\Startup\GitHubAccelerator.lnk"

# Ensure startup directory exists
$startupDir = Split-Path $p -Parent
if (-not (Test-Path $startupDir)) {
    New-Item -ItemType Directory -Path $startupDir -Force | Out-Null
}

$w = New-Object -ComObject WScript.Shell
$s = $w.CreateShortcut($p)

# Use wscript.exe + startup.vbs as middle layer to avoid AV false positive (Trojan/LNK.Agent.b)
$s.TargetPath = "wscript.exe"
$vbsPath = Join-Path $d "startup.vbs"
$s.Arguments = "`"$vbsPath`""
$s.WorkingDirectory = $d
$s.WindowStyle = 7
$s.IconLocation = "shell32.dll,15"
$s.Save()

if (Test-Path $p) { exit 0 } else { exit 1 }
