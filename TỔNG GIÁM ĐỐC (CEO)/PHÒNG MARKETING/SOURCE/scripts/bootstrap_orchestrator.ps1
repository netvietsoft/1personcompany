param(
    [switch]$DownloadInstaller,
    [string]$WorkspaceRoot = (Resolve-Path (Join-Path $PSScriptRoot "..\..")).Path,
    [string]$ProjectId = "nextai-orch-marketing"
)

$ErrorActionPreference = "Stop"
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8

Write-Host "============================================================================" -ForegroundColor Cyan
Write-Host "  NEXTAI 1-PERSON COMPANY x OrchestratorInc/agent-orchestrator BOOTSTRAP" -ForegroundColor Cyan
Write-Host "  Workspace: $WorkspaceRoot" -ForegroundColor Gray
Write-Host "============================================================================" -ForegroundColor Cyan

# 1. Tim kiem binary `ao` hoac Desktop app
function Resolve-AoCli {
    $cmd = Get-Command ao -ErrorAction SilentlyContinue
    if ($cmd) { return $cmd.Source }

    $candidates = @(
        "$env:LOCALAPPDATA\Programs\agent-orchestrator\resources\bin\ao.exe",
        "$env:LOCALAPPDATA\Programs\agent-orchestrator\ao.exe",
        "$env:LOCALAPPDATA\Programs\Orchestrator\resources\bin\ao.exe",
        "$env:USERPROFILE\.ao\bin\ao.exe"
    )
    foreach ($p in $candidates) {
        if (Test-Path $p) { return $p }
    }
    return $null
}

$aoExe = Resolve-AoCli
$installerDir = Join-Path $WorkspaceRoot "SOURCE\installer"
$installerPath = Join-Path $installerDir "agent-orchestrator-win32-x64.exe"
$installerUrl = "https://github.com/OrchestratorInc/agent-orchestrator/releases/latest/download/agent-orchestrator-win32-x64.exe"

if (-not $aoExe) {
    Write-Host "[!] Chua tim thay 'ao' CLI / Orchestrator Desktop tren may." -ForegroundColor Yellow

    $shouldDownload = $DownloadInstaller.IsPresent
    if (-not $shouldDownload) {
        $ans = Read-Host "Ban co muon tu dong tai bo cai Windows chinh thuc ($installerUrl) ngay bay gio khong? [Y/N]"
        if ($ans -match "^[Yy]") {
            $shouldDownload = $true
        }
    }

    if ($shouldDownload) {
        New-Item -ItemType Directory -Force -Path $installerDir | Out-Null
        Write-Host "[*] Dang tai $installerUrl -> $installerPath ..." -ForegroundColor Cyan
        Invoke-WebRequest -Uri $installerUrl -OutFile $installerPath -UseBasicParsing
        Write-Host "[OK] Da tai xong bo cai tai: $installerPath" -ForegroundColor Green
        Write-Host "Vui long mo file .exe nay de cai dat Orchestrator, sau do chay lai KHOI_DONG_ORCHESTRATOR.bat de tu dong nap Cues & Automations!" -ForegroundColor Yellow
        Start-Process -FilePath $installerPath
        exit 0
    } else {
        Write-Host "Huong dan thu cong:" -ForegroundColor Cyan
        Write-Host "  1. Tai ban Windows tu: https://github.com/OrchestratorInc/agent-orchestrator/releases/latest"
        Write-Host "     hoac chay lai voi co: powershell -ExecutionPolicy Bypass -File `"$PSCommandPath`" -DownloadInstaller"
        Write-Host "  2. Sau khi cai dat xong, chay lai KHOI_DONG_ORCHESTRATOR.bat."
        exit 0
    }
}

Write-Host "[OK] Tim thay ao CLI tai: $aoExe" -ForegroundColor Green

# 2. Kiem tra Daemon (`ao status --json`), neu chua chay thi goi `ao start`
function Test-AoDaemonReady {
    param([string]$AoBin)
    try {
        $out = & $AoBin status --json 2>$null
        if ($LASTEXITCODE -eq 0 -and $out) {
            return $true
        }
    } catch {}
    return $false
}

if (-not (Test-AoDaemonReady -AoBin $aoExe)) {
    Write-Host "[*] Daemon Orchestrator chua chay. Dang khoi dong ('ao start')..." -ForegroundColor Cyan
    & $aoExe start | Out-Null
    $ready = $false
    for ($i = 0; $i -lt 15; $i++) {
        Start-Sleep -Seconds 2
        if (Test-AoDaemonReady -AoBin $aoExe) {
            $ready = $true
            break
        }
        Write-Host "    Dang cho daemon san sang ($($i + 1)/15)..." -ForegroundColor Gray
    }
    if (-not $ready) {
        Write-Host "[!] Daemon chua phan hoi sau 30 giay. Hay mo ung dung Orchestrator tren Desktop va chay lai script." -ForegroundColor Red
        exit 1
    }
}
Write-Host "[OK] Orchestrator daemon dang hoat dong." -ForegroundColor Green

# Ham ho tro doc danh sach tu output JSON của `ao ... --json`
function Extract-JsonItems {
    param([string]$RawJson, [string[]]$PreferredKeys)
    if ([string]::IsNullOrWhiteSpace($RawJson)) { return @() }
    try {
        $parsed = $RawJson | ConvertFrom-Json
        if ($parsed -is [System.Array]) { return $parsed }
        foreach ($k in $PreferredKeys) {
            if ($null -ne $parsed.$k -and ($parsed.$k -is [System.Array])) {
                return $parsed.$k
            }
        }
        if ($parsed.psobject.Properties.Name -contains "id") { return @($parsed) }
    } catch {}
    return @()
}

# 3. Dang ky Project neu chua co
$projRaw = (& $aoExe project ls --json 2>$null) -join "`n"
$projects = Extract-JsonItems -RawJson $projRaw -PreferredKeys @("projects", "items", "data")
$normTarget = [System.IO.Path]::GetFullPath($WorkspaceRoot).TrimEnd('\').ToLowerInvariant()

$existingProj = $projects | Where-Object {
    ($_.id -eq $ProjectId) -or
    ($_.path -and ([System.IO.Path]::GetFullPath($_.path).TrimEnd('\').ToLowerInvariant() -eq $normTarget))
} | Select-Object -First 1

if (-not $existingProj) {
    Write-Host "[*] Dang dang ky project '$ProjectId' -> $WorkspaceRoot..." -ForegroundColor Cyan
    & $aoExe project add --path $WorkspaceRoot --id $ProjectId --name "NextAI 1-Person Company (VAN-HANH)"
    if ($LASTEXITCODE -ne 0) {
        Write-Host "[!] Dang ky project that bai. Kiem tra lai trang thai Git repo tai $WorkspaceRoot." -ForegroundColor Red
        exit 1
    }
} else {
    if ($existingProj.id) { $ProjectId = $existingProj.id }
    Write-Host "[OK] Project da duoc dang ky voi ID: $ProjectId" -ForegroundColor Green
}

# Cau hinh quy tac Project cho Orchestrator & Worker
Write-Host "[*] Dong bo cau hinh Project Rules (AGENTS.md & Orchestrator directives)..." -ForegroundColor Cyan
& $aoExe project set-config $ProjectId `
    --default-branch main `
    --agent-rules-file "AGENTS.md" `
    --orchestrator-rules "Đóng vai Chánh Văn Phòng Simon (Mô hình 34 Agent Allie K. Miller): đọc goals.md, yeu_cau.txt, Task.txt và CONTEXT-WIKI/PROJECT_ERROR.md trước khi hành động; chia việc song song qua ao spawn; đẩy quyết định Live Ads/Chi tiêu/Store qua ao report --needs-input và KE-HOACH-CEO/ESCALATION_CHO_SEP_DUYET.json." | Out-Null

# 4. Tao 4 Project Cues chuan cu phap `ao cue create` (Khong trung lap)
$cueRaw = (& $aoExe cue list --project $ProjectId --json 2>$null) -join "`n"
$existingCues = Extract-JsonItems -RawJson $cueRaw -PreferredKeys @("cues", "items", "data")
$existingCueNames = @($existingCues | ForEach-Object { $_.name })

$desiredCues = @(
    @{
        name = "1. Do Smart Things (Tu chu toan cong ty)"
        kind = "prompt"
        value = "Thực thi skill do-smart-things: đọc goals.md, CONTEXT-WIKI/PROJECT_ERROR.md và NHIEM-VU/inbox_links.txt, kiểm tra sức khỏe công cụ, tự động chia việc cho các worker cần thiết và báo cáo các mục cần Sếp quyết qua ao report --needs-input."
    },
    @{
        name = "2. Rebrand App/Game sang NextAI (Task.txt)"
        kind = "prompt"
        value = "Thực thi skill rebrand-nextai-app theo đúng 10 bước trong Task.txt, đảm bảo sạch 100% brand cũ sang com.nextai.solution, dùng AdMob Test Keys, dựng Backend TS/Node port 1000-10000 và qua cổng critic-qa-gate."
    },
    @{
        name = "3. San xuat & Dong goi Video 4 Kenh (yeu_cau.txt)"
        kind = "prompt"
        value = "Thực thi skill content-monetization-factory cho các link mới trong NHIEM-VU/inbox_links.txt bằng SOURCE/scripts/nextai_automation_tools.py, tạo gói đăng FB Reels, YT Shorts, Threads, X kèm CTA AdSense/AdMob/Affiliate."
    },
    @{
        name = "4. Chay Kiem Tra Nhanh He Thong (Command Cue)"
        kind = "command"
        value = "python SOURCE/scripts/one_company_34_agents_runner.py"
    }
)

foreach ($cue in $desiredCues) {
    if ($existingCueNames -contains $cue.name) {
        Write-Host "[SKIP] Cue da ton tai: $($cue.name)" -ForegroundColor Gray
        continue
    }
    Write-Host "[+] Tao Project Cue: $($cue.name)" -ForegroundColor Cyan
    if ($cue.kind -eq "prompt") {
        & $aoExe cue create --project $ProjectId --name $cue.name --prompt $cue.value --json | Out-Null
    } else {
        & $aoExe cue create --project $ProjectId --name $cue.name --command $cue.value --json | Out-Null
    }
}

# 5. Tao 2 lich tu hanh dinh ky (`ao automation create`) theo mui gio Asia/Ho_Chi_Minh
$autoRaw = (& $aoExe automation list --project $ProjectId --json 2>$null) -join "`n"
$existingAutos = Extract-JsonItems -RawJson $autoRaw -PreferredKeys @("automations", "items", "data")
$existingAutoNames = @($existingAutos | ForEach-Object { $_.name })

$desiredAutomations = @(
    @{
        name = "Ca sang 07:30 - Do Smart Things"
        cron = "30 7 * * *"
        prompt = "Thực thi skill do-smart-things: quét link mới trong NHIEM-VU/inbox_links.txt và NHIEM-VU-LAM-LAI/, phân bổ worker chạy tự động theo goals.md, báo cáo Escalation về App điện thoại nếu cần Sếp duyệt."
    },
    @{
        name = "Ca toi 20:30 - Ra soat & Bao cao CEO"
        cron = "30 20 * * *"
        prompt = "Chạy critic-qa-gate kiểm tra tiến độ trong ngày, cập nhật CONTEXT-WIKI/PROJECT_ERROR.md & ACQUIREMENTS.md, tổng hợp đề xuất 10x vào AGENT-BAO-CAO/ và báo cáo tổng kết cuối ngày qua ao report --needs-input."
    }
)

foreach ($auto in $desiredAutomations) {
    if ($existingAutoNames -contains $auto.name) {
        Write-Host "[SKIP] Automation da ton tai: $($auto.name)" -ForegroundColor Gray
        continue
    }
    Write-Host "[+] Tao Lich Tu Hanh ($($auto.cron) Asia/Ho_Chi_Minh): $($auto.name)" -ForegroundColor Cyan
    & $aoExe automation create `
        --project $ProjectId `
        --name $auto.name `
        --prompt $auto.prompt `
        --cron $auto.cron `
        --timezone "Asia/Ho_Chi_Minh" `
        --kind orchestrator `
        --json | Out-Null
}

Write-Host "============================================================================" -ForegroundColor Green
Write-Host "  HOAN TAT TICH HOP ORCHESTRATOR CHO CONG TY 1 NGUOI NEXTAI!" -ForegroundColor Green
Write-Host "  - Project ID: $ProjectId"
Write-Host "  - Hay mo app Orchestrator -> Settings -> Connect Mobile de quet QR ket noi dien thoai."
Write-Host "============================================================================" -ForegroundColor Green
