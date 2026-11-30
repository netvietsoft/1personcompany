@echo off
chcp 65001 >nul
echo ============================================================================
echo [NEXTAI] Khoi dong & Tich hop OrchestratorInc/agent-orchestrator
echo ============================================================================
powershell -ExecutionPolicy Bypass -File "%~dp0SOURCE\scripts\bootstrap_orchestrator.ps1" %*
pause
