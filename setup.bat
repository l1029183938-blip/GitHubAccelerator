@echo off
title GitHubAccelerator Setup
echo.

REM Check admin rights, auto-elevate if needed
net session >nul 2>&1
if %errorlevel% neq 0 (
    echo Requesting administrator privileges...
    powershell.exe -NoProfile -ExecutionPolicy Bypass -Command "Start-Process '%~f0' -Verb RunAs"
    exit /b
)

echo ========================================
echo   GitHubAccelerator Setup
echo ========================================
echo.
if not exist "%~dp0manifest.json" (echo [ERR] manifest.json not found & pause & exit /b 1)
if not exist "%~dp0clash\clash.meta-windows-386.exe" (echo [ERR] clash.exe not found & pause & exit /b 1)

if not exist "%~dp0clash-core.ps1" (echo [ERR] clash-core.ps1 not found & pause & exit /b 1)
if not exist "%~dp0clash-helper.ps1" (echo [ERR] clash-helper.ps1 not found & pause & exit /b 1)
if not exist "%~dp0feeds.ps1" (echo [ERR] feeds.ps1 not found & pause & exit /b 1)
if not exist "%~dp0optimizer.ps1" (echo [ERR] optimizer.ps1 not found & pause & exit /b 1)
if not exist "%~dp0vendor\YamlDotNet.dll" (echo [ERR] YAML library missing. Extract the entire archive. & pause & exit /b 1)
echo [1/3] Starting Clash and Helper...
echo ----------------------------------------
powershell.exe -NoProfile -ExecutionPolicy Bypass -File "%~dp0start-proxy.ps1" -Upgrade
if errorlevel 1 (
    echo [WARN] Startup incomplete. See %TEMP%\GitHubAccelerator_start.log
    pause
    exit /b 1
)

echo.
echo [2/3] Auto-start (scheduled task)...
echo ----------------------------------------
set "result="
set "sp=%APPDATA%\Microsoft\Windows\Start Menu\Programs\Startup\GitHubAccelerator.lnk"
for /f "tokens=*" %%r in ('powershell.exe -NoProfile -ExecutionPolicy Bypass -File "%~dp0register-task.ps1" -d "%~dp0"') do set result=%%r
if "%result%"=="OK" (
    echo Auto-start task registered successfully
) else (
    echo [WARN] Scheduled task failed, using Startup shortcut as fallback...
    if exist "%sp%" del /f /q "%sp%" >nul 2>&1
    powershell.exe -NoProfile -ExecutionPolicy Bypass -File "%~dp0create-shortcut.ps1" -d "%~dp0"
    if exist "%sp%" (echo Startup shortcut created) else (echo [ERR] Both methods failed)
)

echo.
echo [3/3] Load Extension
echo ----------------------------------------
echo 1. Open chrome://extensions or edge://extensions
echo 2. Enable Developer Mode
echo 3. Load unpacked: %~dp0
echo.
echo ========================================
echo Done. Reload an existing extension after upgrading.
echo ========================================
pause
