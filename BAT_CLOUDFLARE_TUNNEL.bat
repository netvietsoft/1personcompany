@echo off
chcp 65001 >nul
setlocal
echo ============================================================================
echo [NEXTAI CLOUDFLARE TUNNEL] Mo ket noi HTTPS domain tu Cloudflare xuong :3000
echo ============================================================================
where cloudflared >nul 2>nul
if errorlevel 1 (
    echo [!] Chua cai cloudflared. Chay lenh sau de cai nhanh:
    echo     winget install --id Cloudflare.cloudflared
    echo     Hoac xem chi tiet tai: 00-BAO-CAO-CHU-TICH\web-portal\cloudflare\HUONG_DAN_CLOUDFLARE_TUNNEL.md
    pause
    exit /b 1
)
cloudflared tunnel --url http://127.0.0.1:3000
pause
endlocal
