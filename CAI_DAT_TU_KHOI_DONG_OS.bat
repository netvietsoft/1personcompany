@echo off
chcp 65001 >nul
setlocal
echo ============================================================================
echo [NEXTAI OS AUTO-START] Cai dat tu khoi dong ngam 0-cua-so cung Windows
echo   - MySQL 8.4.3            : 127.0.0.1:3306
echo   - MINHCHAU Stack (LIVE)  : Daemon :4789 | Coordinator :4790 | Portal :9999
echo   - 1COMPANY Stack         : Daemon :4791 | Coordinator :4792 | Portal :3000
echo   - Watchdog Keepalive     : 60s tu dong giu nhip (chay ngam CREATE_NO_WINDOW)
echo ============================================================================

set "PY_LAUNCHER=F:\1\1COMPANY\00-BAO-CAO-CHU-TICH\web-portal\scripts\nextai-silent-launcher.pyw"
if not exist "%PY_LAUNCHER%" set "PY_LAUNCHER=E:\MINHCHAU\00-BAO-CAO-CHU-TICH\web-portal\scripts\nextai-silent-launcher.pyw"
set "SUP_SCRIPT=F:\1\1COMPANY\00-BAO-CAO-CHU-TICH\web-portal\scripts\nextai-os-supervisor.mjs"
if not exist "%SUP_SCRIPT%" set "SUP_SCRIPT=E:\MINHCHAU\00-BAO-CAO-CHU-TICH\web-portal\scripts\nextai-os-supervisor.mjs"

set "PYTHONW_BIN=C:\Python314\pythonw.exe"
if not exist "%PYTHONW_BIN%" (
  for /f "delims=" %%P in ('where pythonw') do (
    set "PYTHONW_BIN=%%P"
    goto :found_pyw
  )
)
:found_pyw

set "STARTUP_VBS=%APPDATA%\Microsoft\Windows\Start Menu\Programs\Startup\NextAIStackAutoStart.vbs"
powershell -NoProfile -ExecutionPolicy Bypass -Command ^
  "$vbs = 'Set WshShell = CreateObject(\"WScript.Shell\")' + \"`r`n\" + 'WshShell.Run \"\"\"%PYTHONW_BIN%\"\" \"\"%PY_LAUNCHER%\"\"\", 0, False' + \"`r`n\";" ^
  "[System.IO.File]::WriteAllText('%STARTUP_VBS%', $vbs, [System.Text.Encoding]::ASCII);" ^
  "$action = New-ScheduledTaskAction -Execute '%PYTHONW_BIN%' -Argument '\"%PY_LAUNCHER%\"';" ^
  "$settings = New-ScheduledTaskSettingsSet -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -StartWhenAvailable -ExecutionTimeLimit ([TimeSpan]::Zero) -MultipleInstances IgnoreNew;" ^
  "$settings.Priority = 4;" ^
  "$principal = New-ScheduledTaskPrincipal -UserId $env:USERNAME -LogonType Interactive -RunLevel Limited;" ^
  "$tLogon = New-ScheduledTaskTrigger -AtLogOn -User $env:USERNAME;" ^
  "Register-ScheduledTask -TaskName 'NextAI_OS_AutoStart_Supervisor' -Action $action -Trigger $tLogon -Settings $settings -Principal $principal -Force | Out-Null;" ^
  "$tRepeat = New-ScheduledTaskTrigger -Once -At (Get-Date).AddMinutes(1) -RepetitionInterval (New-TimeSpan -Minutes 5) -RepetitionDuration (New-TimeSpan -Days 3650);" ^
  "Register-ScheduledTask -TaskName 'NextAI_OS_Supervisor_Keepalive_5min' -Action $action -Trigger $tRepeat -Settings $settings -Principal $principal -Force | Out-Null;" ^
  "Write-Output '[OK] Da cai dat Startup VBS + 2 Windows Scheduled Tasks chay ngam 100% qua pythonw.exe (0 cua so CMD)!'"

"%PYTHONW_BIN%" "%PY_LAUNCHER%"
timeout /t 4 /nobreak >nul
node "%SUP_SCRIPT%" --status
endlocal
