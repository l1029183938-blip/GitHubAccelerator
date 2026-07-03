param($d,$p)
$w=New-Object -ComObject WScript.Shell
$s=$w.CreateShortcut($p)
$s.TargetPath="powershell.exe"
$s.Arguments="-NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -File ""$d"+"start-proxy.ps1"""
$s.WorkingDirectory=$d
$s.Save()
if(Test-Path $p){exit 0}else{exit 1}
