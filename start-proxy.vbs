Set sh = CreateObject("Shell.Application")
cur = CreateObject("Scripting.FileSystemObject").GetParentFolderName(WScript.ScriptFullName)
Set fs = CreateObject("Scripting.FileSystemObject")
defCfg = cur & "\config.default.yaml"
cfg = cur & "\clash\config.yaml"
If Not fs.FileExists(cfg) And fs.FileExists(defCfg) Then fs.CopyFile defCfg, cfg, True
sh.ShellExecute """" & cur & "\clash\clash.meta-windows-386.exe""", ""-d """ & cur & "\clash""""", """", ""open"", 0
sh.ShellExecute "powershell.exe", ""-NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -File """ & cur & "\clash-helper.ps1"""", """", ""open"", 0
