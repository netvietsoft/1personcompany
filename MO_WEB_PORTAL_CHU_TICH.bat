@echo off
chcp 65001 >nul
setlocal
set "GROUP_DIR=%~dp0"
set "PORTAL_DIR=%GROUP_DIR%00-BAO-CAO-CHU-TICH\web-portal"
echo ============================================================================
echo [NEXTAI GROUP OS v5.5] Khoi dong Web Portal Chu Tich (Node.js + Next.js + MySQL)
echo Tap doan: %GROUP_DIR%
echo Dia chi Webserver: http://127.0.0.1:3000  (San sang cho Cloudflare Tunnel)
echo ============================================================================
echo [*] Kiem tra va dong tien trinh cu tren cong 3000 (tranh loi chunk cu)...
powershell -NoProfile -ExecutionPolicy Bypass -Command "Get-NetTCPConnection -LocalPort 3000 -State Listen -ErrorAction SilentlyContinue | ForEach-Object { Stop-Process -Id $_.OwningProcess -Force -ErrorAction SilentlyContinue }"
python "%GROUP_DIR%00-TAI-NGUYEN-TAP-DOAN\TOOLS\corporate_engine.py"
cd /d "%PORTAL_DIR%"
if not exist "node_modules" (
    echo [*] Dang cai dat thu vien Node.js / Next.js / MySQL2 / Three.js...
    call npm install
)
if not exist ".next" (
    echo [*] Dang build ban production Next.js...
    call npm run build
)
start "" "http://127.0.0.1:3000"
call npm run start
pause
endlocal
