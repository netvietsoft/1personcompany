@echo off
chcp 65001 >nul
setlocal
echo ============================================================================
echo [NEXTAI x MY-OFFICE 3D] Khoi dong ban My Office 3D day du (MIT - khanh020905)
echo Dia chi: http://localhost:4310 (Chay song song voi Web Portal NextAI :3000)
echo ============================================================================
set OFFICE_LANG=vi
start "" "http://localhost:4310"
npx -y claude-my-office start
pause
endlocal
