# Skip if Clash already listening on port 7890
$check = netstat -ano 2>$null | Select-String ":7890.*LISTENING"
if ($check) { exit 0 }

$d = Split-Path -Parent $MyInvocation.MyCommand.Path
$cfg = Join-Path $d "clash\config.yaml"
$def = Join-Path $d "config.default.yaml"
if (-not (Test-Path $cfg) -and (Test-Path $def)) { Copy-Item $def $cfg -Force }
$clash = Join-Path $d "clash\clash.meta-windows-386.exe"
$cdir = Join-Path $d "clash"
Start-Process -FilePath $clash -ArgumentList "-d",$cdir -WindowStyle Hidden
Start-Sleep 2
$hlp = Join-Path $d "clash-helper.ps1"
Start-Process -FilePath "powershell.exe" -ArgumentList "-NoProfile","-ExecutionPolicy","Bypass","-WindowStyle","Hidden","-File",$hlp -WindowStyle Hidden
