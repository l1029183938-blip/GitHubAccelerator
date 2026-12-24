param([string]$d)

$d = $d.TrimEnd('"').TrimEnd('\')
$taskName = "GitHubAcceleratorAutoStart"
$vbsPath  = Join-Path $d "startup.vbs"
$vbsPathXml = [System.Security.SecurityElement]::Escape($vbsPath)

Unregister-ScheduledTask -TaskName $taskName -Confirm:$false -ErrorAction SilentlyContinue

$xml = '<?xml version="1.0" encoding="UTF-16"?><Task version="1.2" xmlns="http://schemas.microsoft.com/windows/2004/02/mit/task"><RegistrationInfo><Description>GitHubAccelerator Auto Start</Description></RegistrationInfo><Triggers><LogonTrigger><Enabled>true</Enabled><Delay>PT5S</Delay></LogonTrigger></Triggers><Principals><Principal id="Author"><LogonType>InteractiveToken</LogonType><RunLevel>LeastPrivilege</RunLevel></Principal></Principals><Settings><MultipleInstancesPolicy>IgnoreNew</MultipleInstancesPolicy><DisallowStartIfOnBatteries>false</DisallowStartIfOnBatteries><StopIfGoingOnBatteries>false</StopIfGoingOnBatteries><ExecutionTimeLimit>PT0S</ExecutionTimeLimit><StartWhenAvailable>true</StartWhenAvailable></Settings><Actions Context="Author"><Exec><Command>wscript.exe</Command><Arguments>"{0}"</Arguments></Exec></Actions></Task>' -f $vbsPathXml

$tmpXml = Join-Path ([System.IO.Path]::GetTempPath()) ([guid]::NewGuid().ToString('N') + '.xml')
[System.IO.File]::WriteAllText($tmpXml, $xml, [System.Text.Encoding]::Unicode)

$out = & schtasks.exe /create /tn $taskName /xml $tmpXml /f 2>&1
Remove-Item $tmpXml -Force -ErrorAction SilentlyContinue

if ($LASTEXITCODE -eq 0) { Write-Host "OK"; exit 0 } else { Write-Host "FAIL: $out"; exit 1 }
