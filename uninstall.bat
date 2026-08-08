@echo off
title GitHubAccelerator Uninstall
echo.

REM Check admin rights, auto-elevate if needed
net session >nul 2>&1
if %errorlevel% neq 0 (
    echo Requesting administrator privileges...
    powershell.exe -NoProfile -ExecutionPolicy Bypass -Command "Start-Process '%~f0' -Verb RunAs"
    exit /b
)

echo ========================================
echo   GitHubAccelerator Uninstall
echo ========================================
echo.

echo [1/3] Stopping services...
echo ----------------------------------------
taskkill /f /im clash.meta-windows-386.exe >nul 2>&1

REM Read helper PID and kill it
if exist "%~dp0clash_helper.pid" (
    set /p helper_pid=<"%~dp0clash_helper.pid"
    powershell.exe -NoProfile -ExecutionPolicy Bypass -Command "& { $p=(Get-Content -LiteralPath $args[0] -Raw).Trim(); if($p -match '^\d+$'){ Stop-Process -Id ([int]$p) -Force -ErrorAction SilentlyContinue } }" "%~dp0clash_helper.pid"
    del "%~dp0clash_helper.pid" >nul 2>&1
)
REM Fallback: kill any helper running this project's clash-helper.ps1
powershell.exe -NoProfile -ExecutionPolicy Bypass -Command "Get-CimInstance Win32_Process -ErrorAction SilentlyContinue | Where-Object { $_.CommandLine -like '*clash-helper.ps1*' -and $_.ProcessId -ne $PID } | ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }"
echo Clash and helper stopped

echo.
echo [2/3] Remove auto-start...
echo ----------------------------------------
REM Remove scheduled task
schtasks /delete /tn "GitHubAcceleratorAutoStart" /f >nul 2>&1

REM Remove startup shortcut (fallback cleanup)
set "sp=%APPDATA%\Microsoft\Windows\Start Menu\Programs\Startup\GitHubAccelerator.lnk"
if exist "%sp%" del /f /q "%sp%" >nul 2>&1

echo Auto-start removed

echo.
echo [3/3] Remove Extension
echo ----------------------------------------
echo Open chrome://extensions or edge://extensions
echo Find GitHubAccelerator and click Remove
echo.
echo ========================================
set /p del=Delete all files in this folder? (y/n):
if /i "%del%"=="y" (
    cd /d "%~dp0.."
    rmdir /s /q "%~dp0" 2>nul
    echo Files deleted.
) else (
    echo Files kept. You can delete this folder manually.
)
echo Done.
pause
