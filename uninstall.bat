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
powershell.exe -NoProfile -ExecutionPolicy Bypass -File "%~dp0start-proxy.ps1" -Stop
if errorlevel 1 (
    echo [ERROR] Could not stop this installation. Retry after any operation finishes.
    pause
    exit /b 1
)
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
set "del="
set /p del=Delete all files in this folder? (y/n):
if /i "%del%"=="y" (
    if not exist "%~dp0manifest.json" exit /b 1
    if not exist "%~dp0clash-core.ps1" exit /b 1
    cd /d "%~dp0.."
    rmdir /s /q "%~dp0" 2>nul
    echo Files deleted.
) else (
    echo Files kept. You can delete this folder manually.
)
echo Done.
pause
