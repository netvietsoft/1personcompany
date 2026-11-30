@echo off
chcp 65001 >nul
setlocal
set "GROUP_DIR=%~dp0"
echo ============================================================================
echo [NEXTAI GROUP OS v5.0] Khoi dong Web Portal Dieu Hanh Chu Tich...
echo Thu muc Tap doan: %GROUP_DIR%
echo ============================================================================
python "%GROUP_DIR%00-TAI-NGUYEN-TAP-DOAN\TOOLS\web_portal_server.py" %*
pause
endlocal
