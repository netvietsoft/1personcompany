@echo off
chcp 65001 >nul
set "SUP_SCRIPT=F:\1\1COMPANY\00-BAO-CAO-CHU-TICH\web-portal\scripts\nextai-os-supervisor.mjs"
if not exist "%SUP_SCRIPT%" set "SUP_SCRIPT=E:\MINHCHAU\00-BAO-CAO-CHU-TICH\web-portal\scripts\nextai-os-supervisor.mjs"
node "%SUP_SCRIPT%" --status
pause
