@echo off
chcp 65001 >nul
setlocal
set "PORTAL_DIR=%~dp000-BAO-CAO-CHU-TICH\web-portal"
echo ============================================================================
echo [NEXTAI MYSQL 8.4 + ADMINER] Khoi chay Database & Day du lieu Tap doan vao DB
echo ============================================================================
cd /d "%PORTAL_DIR%"
docker compose up -d mysql adminer
echo [*] Doi MySQL khoi dong 8 giay...
timeout /t 8 /nobreak >nul
call npm run db:init
echo [OK] MySQL 8.4 dang chay tai 127.0.0.1:3306 (Adminer: http://127.0.0.1:8089)
echo [!] Hay mo Web Portal (MO_WEB_PORTAL_CHU_TICH.bat) va bam 'Dong Bo & Day MySQL'.
pause
endlocal
