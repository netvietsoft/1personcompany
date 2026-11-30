@echo off
chcp 65001 >nul
setlocal
powershell -ExecutionPolicy Bypass -File "%~dp000-TAI-NGUYEN-TAP-DOAN\TOOLS\bootstrap_group_orchestrators.ps1" %*
pause
endlocal
