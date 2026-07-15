@echo off
title ProxySwitch Setup
echo.
echo ========================================
echo   ProxySwitch Setup
echo ========================================
echo.
if not exist "%~dp0manifest.json" (echo [ERR] manifest.json not found & pause & exit /b 1)
if not exist "%~dp0clash\clash.meta-windows-386.exe" (echo [ERR] clash.exe not found & pause & exit /b 1)

echo [1/3] Starting Clash...
echo ----------------------------------------
REM Copy default config if no config exists
if not exist "%~dp0clash\config.yaml" (
    if exist "%~dp0config.default.yaml" (
        copy "%~dp0config.default.yaml" "%~dp0clash\config.yaml" >nul
        echo Default config copied
    )
)
REM Start Clash
REM Start Clash hidden
start "" /min powershell.exe -NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -File "%~dp0start-proxy.ps1"
echo Waiting for Clash...
set /a n=0
:wait
timeout /t 1 /nobreak >nul
set /a n+=1
netstat -ano | findstr ":7890" | findstr "LISTENING" >nul
if %errorlevel% equ 0 goto ready
if %n% lss 10 goto wait
echo [WARN] Clash not ready after 10s, may need admin or check antivirus
goto next
:ready
echo Clash running on port 7890
:next

echo.
echo [2/3] Auto-start...
echo ----------------------------------------
REM Create startup shortcut (powershell -> start-proxy.ps1 directly)
set "sp=%APPDATA%\Microsoft\Windows\Start Menu\Programs\Startup\ProxySwitch.lnk"
if exist "%sp%" del /f /q "%sp%" >nul 2>&1
powershell.exe -NoProfile -ExecutionPolicy Bypass -File "%~dp0create-shortcut.ps1" -d "%~dp0"
if exist "%sp%" (echo Startup shortcut created) else (echo [WARN] Failed - right click setup.bat, Run as Admin)

echo.
echo [3/3] Load Extension
echo ----------------------------------------
echo 1. Open chrome://extensions or edge://extensions
echo 2. Enable Developer Mode
echo 3. Load unpacked: %~dp0
echo.
echo ========================================
echo Done. Click extension icon to use.
echo ========================================
pause
