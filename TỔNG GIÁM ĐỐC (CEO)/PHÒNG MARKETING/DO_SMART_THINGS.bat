@echo off
chcp 65001 >nul
setlocal
set "DEPT_DIR=%~dp0"
echo ============================================================================
echo [NEXTAI — PHONG MARKETING ORCHESTRATOR] Kich hoat 34+ AI Agents ("do smart things")
echo Thu muc phong: %DEPT_DIR%
echo ============================================================================
python "%DEPT_DIR%SOURCE\scripts\one_company_34_agents_runner.py"
echo.
echo Dang mo Man Hinh Chi Huy Phong Marketing (TRUNG_TAM_CHI_HUY_1COMPANY.html)...
start "" "%DEPT_DIR%TRUNG_TAM_CHI_HUY_1COMPANY.html"
endlocal
