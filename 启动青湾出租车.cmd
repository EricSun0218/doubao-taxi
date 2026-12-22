@echo off
setlocal
cd /d "%~dp0backend"
pwsh.exe -NoLogo -NoProfile -NonInteractive -File scripts\local.ps1
if errorlevel 1 pause
endlocal
