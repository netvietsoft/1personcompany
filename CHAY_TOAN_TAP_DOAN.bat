@echo off
chcp 65001 >nul
setlocal
set "GROUP_DIR=%~dp0"
echo ============================================================================
echo [NEXTAI GROUP OS v5.0] Dong bo toan bo 9 Orchestrator + Kiem toan Ban Giam sat
echo ============================================================================
python "%GROUP_DIR%00-TAI-NGUYEN-TAP-DOAN\TOOLS\corporate_engine.py" --with-marketing
pause
endlocal
