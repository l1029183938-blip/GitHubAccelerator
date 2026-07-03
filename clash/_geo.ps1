param($taskFile)
$task = Get-Content $taskFile -Raw -Encoding UTF8 | ConvertFrom-Json
Start-Sleep 2
$d = Get-Content $task.file -Raw -Encoding UTF8 | ConvertFrom-Json

# 测延迟 (ms)
$t1 = [Environment]::TickCount
try { $null = Invoke-RestMethod -Uri "http://www.gstatic.com/generate_204" -Proxy "http://127.0.0.1:7890" -TimeoutSec 5 -ErrorAction SilentlyContinue } catch {}
$t2 = [Environment]::TickCount
$d | Add-Member -MemberType NoteProperty -Name latency -Value ($t2 - $t1) -Force

# 查归属地
try {
    $r = Invoke-RestMethod -Uri ("http://ip-api.com/json/"+$task.server+"?fields=country,city&lang=zh-CN") -Proxy "http://127.0.0.1:7890" -TimeoutSec 5
    if ($r.country) { $d.location = $r.city+", "+$r.country }
} catch {}

$d | ConvertTo-Json | Out-File $task.file -Encoding UTF8
