@echo off
chcp 65001 >nul
setlocal
echo ============================================================================
echo [NEXTAI OS AUTO-START] Cai dat tu khoi dong cung Windows (MySQL + 2 Cum)
echo   - MySQL 8.4.3            : 127.0.0.1:3306
echo   - MINHCHAU Stack (LIVE)  : Daemon :4789 | Coordinator :4790 | Portal :9999
echo   - 1COMPANY Stack         : Daemon :4791 | Coordinator :4792 | Portal :3000
echo   - Watchdog Keepalive     : 60s tu dong giu nhip (khong bao gio ngu quen)
echo ============================================================================

set "SUP_SCRIPT=F:\1\1COMPANY\00-BAO-CAO-CHU-TICH\web-portal\scripts\nextai-os-supervisor.mjs"
if not exist "%SUP_SCRIPT%" set "SUP_SCRIPT=E:\MINHCHAU\00-BAO-CAO-CHU-TICH\web-portal\scripts\nextai-os-supervisor.mjs"

for /f "delims=" %%N in ('where node') do (
  set "NODE_BIN=%%N"
  goto :found_node
)
:found_node

set "STARTUP_VBS=%APPDATA%\Microsoft\Windows\Start Menu\Programs\Startup\NextAIStackAutoStart.vbs"
powershell -NoProfile -ExecutionPolicy Bypass -Command ^
  "$vbs = 'Set WshShell = CreateObject(\"WScript.Shell\")' + \"`r`n\" + 'WshShell.Run \"\"\"%NODE_BIN%\"\" \"\"%SUP_SCRIPT%\"\" --ensure-once\", 0, False' + \"`r`n\";" ^
  "[System.IO.File]::WriteAllText('%STARTUP_VBS%', $vbs, [System.Text.Encoding]::ASCII);" ^
  "$action = New-ScheduledTaskAction -Execute 'wscript.exe' -Argument '//B //Nologo \"%STARTUP_VBS%\"';" ^
  "$settings = New-ScheduledTaskSettingsSet -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -StartWhenAvailable -ExecutionTimeLimit ([TimeSpan]::Zero) -MultipleInstances IgnoreNew;" ^
  "$settings.Priority = 4;" ^
  "$principal = New-ScheduledTaskPrincipal -UserId $env:USERNAME -LogonType Interactive -RunLevel Limited;" ^
  "$tLogon = New-ScheduledTaskTrigger -AtLogOn -User $env:USERNAME;" ^
  "Register-ScheduledTask -TaskName 'NextAI_OS_AutoStart_Supervisor' -Action $action -Trigger $tLogon -Settings $settings -Principal $principal -Force | Out-Null;" ^
  "$tRepeat = New-ScheduledTaskTrigger -Once -At (Get-Date).AddMinutes(1) -RepetitionInterval (New-TimeSpan -Minutes 5) -RepetitionDuration (New-TimeSpan -Days 3650);" ^
  "Register-ScheduledTask -TaskName 'NextAI_OS_Supervisor_Keepalive_5min' -Action $action -Trigger $tRepeat -Settings $settings -Principal $principal -Force | Out-Null;" ^
  "Write-Output '[OK] Da cai dat Startup VBS + 2 Windows Scheduled Tasks (Priority=4 Normal)!'"

wscript.exe //B //Nologo "%STARTUP_VBS%"
timeout /t 4 /nobreak >nul
"%NODE_BIN%" "%SUP_SCRIPT%" --status
endlocal
