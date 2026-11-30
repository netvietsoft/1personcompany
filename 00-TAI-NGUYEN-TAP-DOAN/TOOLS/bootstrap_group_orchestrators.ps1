param(
    [string]$GroupRoot = (Resolve-Path (Join-Path $PSScriptRoot "..\..")).Path,
    [string]$ProjectId = "nextai-group-corp"
)

$ErrorActionPreference = "Stop"
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8

Write-Host "============================================================================" -ForegroundColor Cyan
Write-Host "  NEXTAI GROUP — MULTI-ORCHESTRATOR BOOTSTRAP (ao + paseo + Web Portal)" -ForegroundColor Cyan
Write-Host "  Group Root: $GroupRoot" -ForegroundColor Gray
Write-Host "============================================================================" -ForegroundColor Cyan

# 1. Sync corporate reports first
python (Join-Path $GroupRoot "00-TAI-NGUYEN-TAP-DOAN\TOOLS\corporate_engine.py")

# 2. Register with Agent Orchestrator (ao) if available
$aoCmd = Get-Command ao -ErrorAction SilentlyContinue
if ($aoCmd) {
    Write-Host "[OK] Tim thay ao CLI: $($aoCmd.Source)" -ForegroundColor Green
    $aoReady = $false
    try {
        $null = & ao status --json 2>$null
        if ($LASTEXITCODE -eq 0) { $aoReady = $true }
    } catch {}

    if ($aoReady) {
        Write-Host "[*] Dang dong bo du an Tap doan NextAI vao Agent Orchestrator (ao)..." -ForegroundColor Cyan
        & ao project add --path $GroupRoot --id $ProjectId --name "NextAI Group 1-Person Corp" 2>$null | Out-Null
        & ao project set-config $ProjectId `
            --default-branch main `
            --agent-rules-file "AGENTS.md" `
            --orchestrator-rules "Vận hành Tập đoàn NextAI theo mô hình Đa-Orchestrator (mỗi phòng 1 Orchestrator, không giới hạn AI Agents). Tuân thủ ranh giới sở hữu phòng ban tại 00-HE-THONG-THONG-TIN-CHUNG/05-LIEN-THONG-LIEN-PHONG/INTER_DEPARTMENT_CONTRACTS.json và kho lỗi CORPORATE_ERRORS.md." 2>$null | Out-Null
        Write-Host "[OK] Da cau hinh Project '$ProjectId' trong ao." -ForegroundColor Green
    } else {
        Write-Host "[!] ao CLI da cai nhung daemon chua bat. Hay mo app Orchestrator Desktop roi chay lai script nay de dong bo Cues/Cron." -ForegroundColor Yellow
    }
} else {
    Write-Host "[--] Chua tim thay ao CLI tren PATH." -ForegroundColor Yellow
}

# 3. Register with Paseo if available
$paseoCmd = Get-Command paseo -ErrorAction SilentlyContinue
if ($paseoCmd) {
    Write-Host "[OK] Tim thay paseo CLI: $($paseoCmd.Source)" -ForegroundColor Green
    $paseoReady = $false
    try {
        $null = & paseo status --json 2>$null
        if ($LASTEXITCODE -eq 0) { $paseoReady = $true }
    } catch {}

    if ($paseoReady) {
        Write-Host "[*] Dang dang ky Tap doan NextAI vao Paseo daemon..." -ForegroundColor Cyan
        & paseo project create $GroupRoot 2>$null | Out-Null
        Write-Host "[OK] Da dang ky project trong Paseo (su dung 'paseo script start portal' hoac 'paseo script start sync-all')." -ForegroundColor Green
    } else {
        Write-Host "[!] paseo CLI da cai nhung daemon chua bat. Chay 'paseo start' de dung Paseo dieu khien tu xa." -ForegroundColor Yellow
    }
} else {
    Write-Host "[--] Chua tim thay paseo CLI tren PATH." -ForegroundColor Yellow
}

Write-Host "============================================================================" -ForegroundColor Green
Write-Host "  SAN SANG! Ban co the chay MO_WEB_PORTAL_CHU_TICH.bat de mo Web Portal." -ForegroundColor Green
Write-Host "============================================================================" -ForegroundColor Green
