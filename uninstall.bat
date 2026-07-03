@echo off
title ProxySwitch Uninstall
echo.
echo ========================================
echo   ProxySwitch Uninstall
echo ========================================
echo.

echo [1/2] Stopping services...
echo ----------------------------------------
taskkill /f /im clash.meta-windows-386.exe >nul 2>&1
taskkill /f /im powershell.exe >nul 2>&1
echo Clash stopped
del /f /q "%APPDATA%\Microsoft\Windows\Start Menu\Programs\Startup\ProxySwitch.lnk" >nul 2>&1
echo Auto-start removed

echo.
echo [2/2] Remove Extension
echo ----------------------------------------
echo Open chrome://extensions or edge://extensions
echo Find ProxySwitch and click Remove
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
