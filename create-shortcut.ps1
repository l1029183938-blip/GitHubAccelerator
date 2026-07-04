param($d,$p)
$w=New-Object -ComObject WScript.Shell
$s=$w.CreateShortcut($p)
$s.TargetPath="wscript.exe"
$vbsPath = Join-Path $d "startup.vbs"
$s.Arguments = "`"$vbsPath`""
$s.WorkingDirectory=$d
$s.WindowStyle=7
$s.IconLocation="shell32.dll,15"
$s.Save()
if(Test-Path $p){exit 0}else{exit 1}
