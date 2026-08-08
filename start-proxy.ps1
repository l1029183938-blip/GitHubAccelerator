param([string]$d = "")

$log = "$env:TEMP\GitHubAccelerator_start.log"
"$(Get-Date) - Starting start-proxy.ps1" | Out-File $log -Append

# 优先用调用方传入的目录参数，避免 wscript 启动时 MyCommand.Path 不可靠
if (-not $d -or -not (Test-Path $d)) {
    $d = Split-Path -Parent $MyInvocation.MyCommand.Path
}
"$(Get-Date) - WorkDir=$d" | Out-File $log -Append

# 如果 Clash 已在运行则跳过，避免重复启动
$existing = Get-Process -Name "clash.meta-windows-386" -ErrorAction SilentlyContinue
if ($existing) {
    "$(Get-Date) - Clash already running (PID $($existing.Id)), skipping." | Out-File $log -Append
    exit 0
}

$cfg = Join-Path $d "clash\config.yaml"
$def = Join-Path $d "config.default.yaml"
if (-not (Test-Path $cfg) -and (Test-Path $def)) { Copy-Item $def $cfg -Force }
$clash = Join-Path $d "clash\clash.meta-windows-386.exe"
$cdir = Join-Path $d "clash"
Start-Process -FilePath $clash -ArgumentList ('-d "' + $cdir + '"') -WindowStyle Hidden
Start-Sleep 2
$hlp = Join-Path $d "clash-helper.ps1"
Start-Process -FilePath "powershell.exe" -ArgumentList ('-NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -File "' + $hlp + '"') -WindowStyle Hidden
