param($taskFile)
$task = Get-Content $taskFile -Raw -Encoding UTF8 | ConvertFrom-Json
Start-Sleep 1
if (-not $task.file) { exit 0 }
$d = Get-Content $task.file -Raw -Encoding UTF8 | ConvertFrom-Json
if ($d.server -and $task.server -and ($d.server -ne $task.server)) { $d.server = $task.server }

# 测延迟 (ms)
$t1 = [Environment]::TickCount
$lat = -1
try { $null = Invoke-RestMethod -Uri "http://www.gstatic.com/generate_204" -Proxy "http://127.0.0.1:7890" -TimeoutSec 5 -ErrorAction SilentlyContinue; $lat = [Environment]::TickCount - $t1 } catch { $lat = -1 }
if ($lat -lt 0) { $lat = 0 }
$d | Add-Member -MemberType NoteProperty -Name latency -Value $lat -Force

# 查归属地
try {
    $r = Invoke-RestMethod -Uri ("http://ip-api.com/json/"+$task.server+"?fields=country,city&lang=zh-CN") -Proxy "http://127.0.0.1:7890" -TimeoutSec 5
    if ($r.country) { $d.location = $r.city+", "+$r.country }
} catch {}

$d | ConvertTo-Json | Out-File $task.file -Encoding UTF8
