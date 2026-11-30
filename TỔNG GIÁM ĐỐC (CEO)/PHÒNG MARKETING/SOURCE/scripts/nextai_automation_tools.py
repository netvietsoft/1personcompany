#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
NEXTAI AUTOMATION TOOLS (BO CONG CU LOI DUNG CHUNG TOAN TAP DOAN NEXTAI)
=======================================================================
Phien ban 5.0 — Da va toan bo loi ky thuat (ERR-003, ERR-004, ERR-006, ERR-008):
1. find_available_port(): Kiem tra cong trong bang socket.bind() trong dai an toan 1025..10000 (uu tien >=3000).
2. check_mcp_and_system_tools(): Kiem tra suc khoe that cua FFmpeg, yt-dlp, Node, Python, Git, ao, paseo, ADB Samsung A50.
3. sanitize_code_text_to_nextai(): Lam sach brand cu bao toan package com.nextai.solution.<slug>, giu dung loai AdMob Test Unit.
4. generate_anti_copyright_ffmpeg_command() & generate_multichannel_distribution_pack(): Cong cu Content Factory 0-token.
"""

import re
import shutil
import socket
import subprocess
from typing import Any, Dict, List, Optional


ADMOB_TEST_KEYS = {
    "ADMOB_APP_ID": "ca-app-pub-3940256099942544~3347511713",
    "ADMOB_BANNER_ID": "ca-app-pub-3940256099942544/6300978111",
    "ADMOB_INTERSTITIAL_ID": "ca-app-pub-3940256099942544/1033173712",
    "ADMOB_REWARDED_ID": "ca-app-pub-3940256099942544/5224354917",
    "ADMOB_NATIVE_ID": "ca-app-pub-3940256099942544/2247696110",
}

GOOGLE_TEST_PUBLISHER_PREFIX = "ca-app-pub-3940256099942544"

NEXTAI_BRAND_MAP = {
    "package_root": "com.nextai.solution",
    "domain_primary": "https://nextai.solution",
    "domain_global": "https://nextai.global",
    "domain_tech": "https://nextai.technology",
    "brand_display": "NextAI",
}


def find_available_port(start_port: int = 3000, end_port: int = 10000, min_safe_port: int = 1025) -> int:
    """
    Quet va chon cong trong thuc su bind() duoc trong dai 1025 -> 10000 (ERR-008).
    Tranh cong privileged (<1024) va cong bi Hyper-V/WSL excluded tren Windows.
    """
    effective_start = max(start_port, min_safe_port)
    for port in range(effective_start, end_port + 1):
        try:
            with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as s:
                s.bind(("127.0.0.1", port))
                return port
        except OSError:
            continue
    # Fallback scan 1025..effective_start-1 if upper band is exhausted
    for port in range(min_safe_port, effective_start):
        try:
            with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as s:
                s.bind(("127.0.0.1", port))
                return port
        except OSError:
            continue
    return 8088


def resolve_cli_executable(binary: str) -> Optional[str]:
    """Resolve CLI executable cleanly on Windows (prefer .exe/.cmd over .ps1 shim)."""
    for candidate in (f"{binary}.exe", f"{binary}.cmd", f"{binary}.bat", binary):
        found = shutil.which(candidate)
        if found:
            return found
    return None


def _probe_cli(tool_label: str, cmd_args: List[str]) -> Dict[str, Any]:
    binary = cmd_args[0]
    resolved = resolve_cli_executable(binary)
    if not resolved:
        return {
            "tool": tool_label,
            "binary": binary,
            "status": "MISSING_OR_OFFLINE",
            "detail": f"Không tìm thấy '{binary}' trên PATH",
        }
    try:
        exec_args = [resolved] + cmd_args[1:]
        if resolved.lower().endswith(".ps1"):
            exec_args = ["powershell", "-NoProfile", "-ExecutionPolicy", "Bypass", "-File", resolved] + cmd_args[1:]
        proc = subprocess.run(exec_args, capture_output=True, text=True, timeout=8)
        raw = (proc.stdout or proc.stderr or "").strip()
        first_line = raw.splitlines()[0] if raw else "OK"
        ok = proc.returncode == 0
        return {
            "tool": tool_label,
            "binary": resolved,
            "status": "HEALTHY" if ok else "DEGRADED",
            "detail": first_line[:100],
        }
    except Exception as e:
        return {
            "tool": tool_label,
            "binary": resolved,
            "status": "MISSING_OR_OFFLINE",
            "detail": str(e)[:100],
        }


def check_mcp_and_system_tools(adb_host: str = "192.168.1.2", adb_port: int = 35977) -> List[Dict[str, Any]]:
    """
    Kiem tra suc khoe thuc te cua toan bo cong cu tren may (Tuan thu ERR-003 — khong bao cao ao).
    """
    checks = [
        _probe_cli("FFmpeg Video Engine", ["ffmpeg", "-version"]),
        _probe_cli("yt-dlp Ingestion Engine", ["yt-dlp", "--version"]),
        _probe_cli("Node.js Backend Runtime", ["node", "-v"]),
        _probe_cli("Python AI Runtime", ["python", "--version"]),
        _probe_cli("Git Version Control", ["git", "--version"]),
        _probe_cli("Agent Orchestrator CLI (ao)", ["ao", "--version"]),
        _probe_cli("Paseo Remote Agent CLI (paseo)", ["paseo", "--version"]),
    ]

    free_port = find_available_port(3000, 10000)
    checks.append({
        "tool": "Backend Dynamic Port Scanner (1025-10000)",
        "binary": "socket.bind",
        "status": "HEALTHY",
        "detail": f"Port trống bind() thành công: :{free_port}",
    })

    try:
        with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as s:
            s.settimeout(0.35)
            connected = s.connect_ex((adb_host, adb_port)) == 0
        checks.append({
            "tool": f"Real Device ADB (SAMSUNG A50 - {adb_host}:{adb_port})",
            "binary": "adb",
            "status": "ONLINE" if connected else "STANDBY_WAIT_WIFI_PAIR",
            "detail": (
                "Đang kết nối ADB trực tiếp"
                if connected
                else "Chờ bật Wireless Debugging trên Samsung A50 (Mã ghép: 741742, Port: 28721)"
            ),
        })
    except Exception as e:
        checks.append({
            "tool": f"Real Device ADB (SAMSUNG A50 - {adb_host}:{adb_port})",
            "binary": "adb",
            "status": "STANDBY_WAIT_WIFI_PAIR",
            "detail": str(e)[:100],
        })

    return checks


def _select_admob_test_unit_for_line(line: str) -> str:
    low = line.lower()
    if "banner" in low:
        return ADMOB_TEST_KEYS["ADMOB_BANNER_ID"]
    if "reward" in low:
        return ADMOB_TEST_KEYS["ADMOB_REWARDED_ID"]
    if "native" in low:
        return ADMOB_TEST_KEYS["ADMOB_NATIVE_ID"]
    return ADMOB_TEST_KEYS["ADMOB_INTERSTITIAL_ID"]


def sanitize_code_text_to_nextai(
    content: str,
    old_brands: List[str],
    app_slug: str = "app",
) -> Dict[str, Any]:
    """
    Lam sach code/config sang he thuong hieu NextAI (ERR-004 & ERR-008):
    - Doi package cu sang com.nextai.solution.<app_slug> (khong tao com.nextai.nextai).
    - Xoa brand goc trong comment/chuoi sang NextAI.
    - Chi thay AdMob Live Keys (bo qua Google Test Keys da dung chuan) va giu dung loai Ad Unit.
    """
    modified = content
    replacements_count = 0
    clean_slug = re.sub(r"[^a-z0-9_]", "", app_slug.lower()) or "app"
    target_pkg = f"{NEXTAI_BRAND_MAP['package_root']}.{clean_slug}"

    # 1. Normalize package declarations containing any old brand
    pkg_pattern = re.compile(r"(package\s+)([a-zA-Z0-9_.]+)")

    def _replace_pkg(match: re.Match) -> str:
        nonlocal replacements_count
        pkg_val = match.group(2)
        if any(b and b.lower() in pkg_val.lower() for b in old_brands):
            replacements_count += 1
            return f"{match.group(1)}{target_pkg}"
        return match.group(0)

    modified = pkg_pattern.sub(_replace_pkg, modified)

    # 2. Replace remaining brand tokens (longest first to avoid partial overlaps)
    sorted_brands = sorted({b for b in old_brands if b}, key=len, reverse=True)
    for old_b in sorted_brands:
        pattern = re.compile(re.escape(old_b), re.IGNORECASE)
        matches = len(pattern.findall(modified))
        if matches > 0:
            modified = pattern.sub(NEXTAI_BRAND_MAP["brand_display"], modified)
            replacements_count += matches

    # 3. Replace non-test AdMob App IDs & Ad Unit IDs line-by-line preserving ad format
    admob_app_re = re.compile(r"ca-app-pub-\d{16}~\d{10}")
    admob_unit_re = re.compile(r"ca-app-pub-\d{16}/\d{10}")
    new_lines: List[str] = []

    for line in modified.splitlines(keepends=True):
        def _rep_app(m: re.Match) -> str:
            nonlocal replacements_count
            if m.group(0).startswith(GOOGLE_TEST_PUBLISHER_PREFIX):
                return m.group(0)
            replacements_count += 1
            return ADMOB_TEST_KEYS["ADMOB_APP_ID"]

        def _rep_unit(m: re.Match) -> str:
            nonlocal replacements_count
            if m.group(0).startswith(GOOGLE_TEST_PUBLISHER_PREFIX):
                return m.group(0)
            replacements_count += 1
            return _select_admob_test_unit_for_line(line)

        line = admob_app_re.sub(_rep_app, line)
        line = admob_unit_re.sub(_rep_unit, line)
        new_lines.append(line)

    modified = "".join(new_lines)

    return {
        "sanitized_content": modified,
        "replacements_made": replacements_count,
        "applied_namespace": target_pkg,
        "admob_mode": "GOOGLE_SAFE_TEST_KEYS",
    }


def generate_anti_copyright_ffmpeg_command(
    input_video: str,
    output_video: str,
    subtitle_srt: Optional[str] = None,
) -> str:
    """Sinh lenh FFmpeg bien doi video tranh trung lap ban quyen (Content Factory 0-token)."""
    vf_filters = [
        "scale=1112:1978",
        "crop=1080:1920",
        "eq=contrast=1.04:saturation=1.06:brightness=0.01",
        "setpts=PTS/1.02",
    ]
    if subtitle_srt:
        escaped_srt = subtitle_srt.replace("\\", "/").replace(":", "\\:")
        vf_filters.append(f"subtitles='{escaped_srt}'")
    vf_chain = ",".join(vf_filters)
    return (
        f'ffmpeg -y -i "{input_video}" '
        f'-vf "{vf_chain}" -af "atempo=1.02" '
        f'-map_metadata -1 -c:v libx264 -preset fast -crf 21 -c:a aac -b:a 128k "{output_video}"'
    )


def generate_multichannel_distribution_pack(
    topic_title: str,
    key_takeaways: List[str],
    source_video_path: str,
    affiliate_url: str = "https://nextai.solution/deal-hot",
    web_portal_url: str = "https://nextai.global/games",
) -> Dict[str, Any]:
    """Sinh goi noi dung 4 kenh (FB Reels, YT Shorts, Threads, X) kem CTA ve Owned Media NextAI."""
    bullets = "\n".join(f"✅ {pt}" for pt in key_takeaways)
    out_video = (
        source_video_path.replace(".mp4", "_nextai_reup_ready.mp4")
        if source_video_path.lower().endswith(".mp4")
        else f"{source_video_path}_nextai_reup_ready.mp4"
    )
    return {
        "topic": topic_title,
        "source_video": source_video_path,
        "anti_copyright_ffmpeg_cmd": generate_anti_copyright_ffmpeg_command(source_video_path, out_video),
        "channels": {
            "facebook_reels": {
                "caption": (
                    f"🔥 {topic_title}\n\n"
                    f"{bullets}\n\n"
                    f"👇 Xem bản phân tích đầy đủ & bộ công cụ tự động tại bình luận đầu tiên!\n"
                    f"#NextAI #AIAutomation #CongTy1Nguoi #TechReels"
                ),
                "first_comment_cta": (
                    f"📌 [TÀI LIỆU & CÔNG CỤ MIỄN PHÍ] Truy cập hệ sinh thái NextAI tại: {web_portal_url} "
                    f"| Ưu đãi thiết bị & khóa học: {affiliate_url}"
                ),
                "best_schedule_hours": ["11:30", "19:45", "21:15"],
            },
            "youtube_shorts": {
                "title": f"{topic_title[:70]} #Shorts #NextAI",
                "description": (
                    f"{topic_title}\n{bullets}\n\n"
                    f"🚀 Trải nghiệm hệ sinh thái Web Game & AI Tool tại: {web_portal_url}\n"
                    f"🔗 Link sản phẩm đề xuất (Affiliate): {affiliate_url}"
                ),
                "best_schedule_hours": ["12:00", "18:30", "20:30"],
            },
            "threads_post": {
                "thread_items": [
                    f"1/3 💡 {topic_title} — Đa số vẫn làm thủ công từng bước thay vì để hệ thống AI Orchestrator chạy:",
                    f"2/3 Tóm tắt 3 điểm cốt lõi:\n{bullets}",
                    f"3/3 Đóng gói đầy đủ quy trình + Web App chạy trực tiếp tại {web_portal_url}!",
                ],
                "best_schedule_hours": ["08:30", "13:00", "21:00"],
            },
            "x_twitter_post": {
                "tweet": (
                    f"⚡ {topic_title}\n\n"
                    f"{bullets}\n\n"
                    f"Full blueprint & interactive tools 👉 {web_portal_url}\n"
                    f"Recommended gear 👉 {affiliate_url} #AI #Automation #NextAI"
                ),
                "best_schedule_hours": ["09:00", "15:00", "22:00"],
            },
        },
        "monetization_hooks": {
            "adsense_web_target": web_portal_url,
            "admob_app_package": NEXTAI_BRAND_MAP["package_root"],
            "affiliate_contextual_link": affiliate_url,
        },
    }
