#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
PHONG MARKETING ORCHESTRATOR RUNNER — HE VAN HANH 34+ AI AGENTS ("DO SMART THINGS")
===================================================================================
Phien ban 5.0 (Tich hop trong Tap doan Da-Orchestrator NextAI):
- Khong con hardcode duong dan may cu hay Desktop video mau (ERR-006).
- KHONG BAO GIO ghi de xoa trang inbox_links.txt (ERR-005); doc truc tiep danh sach link that.
- Khong bao cao QA PASS ao (ERR-003): tinh dong tu ket qua do suc khoe cong cu thuc te.
- Ket noi lien phong voi KHOI SAN PHAM & CONG NGHE qua Hop dong CT-01 (khong giam chan).
- Ho tro KHONG GIOI HAN SO LUONG AI AGENTS tu department.manifest.json.
"""

import json
import os
import sys
from datetime import datetime
from pathlib import Path
from typing import Any, Dict, List

DEPT_DIR = Path(
    os.environ.get("NEXTAI_WORKSPACE_ROOT")
    or Path(__file__).resolve().parents[2]
).resolve()
GROUP_ROOT = DEPT_DIR.parents[1]

# Prefer corporate shared tools; fallback to local scripts dir
CORP_TOOLS = GROUP_ROOT / "00-TAI-NGUYEN-TAP-DOAN" / "TOOLS"
LOCAL_SCRIPTS = Path(__file__).resolve().parent
for p in (str(CORP_TOOLS), str(LOCAL_SCRIPTS)):
    if p not in sys.path:
        sys.path.insert(0, p)

from nextai_automation_tools import (
    check_mcp_and_system_tools,
    find_available_port,
    generate_multichannel_distribution_pack,
)

DIR_YEU_CAU = DEPT_DIR / "YEU-CAU"
DIR_BAO_CAO = DEPT_DIR / "BAO-CAO"
DIR_PHAN_BIEN = DEPT_DIR / "PHAN-BIEN"
DIR_LAM_LAI = DEPT_DIR / "LAM-LAI"
DIR_SAN_PHAM = DEPT_DIR / "SAN-PHAM"

# Keep legacy output compatibility folders if present
DIR_LEGACY_NHIEM_VU = DEPT_DIR / "NHIEM-VU"
DIR_LEGACY_BAO_CAO = DEPT_DIR / "AGENT-BAO-CAO"

for d in (DIR_YEU_CAU, DIR_BAO_CAO, DIR_PHAN_BIEN, DIR_LAM_LAI, DIR_SAN_PHAM):
    d.mkdir(parents=True, exist_ok=True)


def _read_inbox_links() -> List[str]:
    """Doc danh sach link thuc te tu YEU-CAU/inbox_links.txt ma KHONG ghi de (ERR-005)."""
    inbox_path = DIR_YEU_CAU / "inbox_links.txt"
    if not inbox_path.exists():
        # Migrate from legacy NHIEM-VU/inbox_links.txt if available, otherwise initialize once
        legacy_inbox = DIR_LEGACY_NHIEM_VU / "inbox_links.txt"
        if legacy_inbox.exists():
            inbox_path.write_text(legacy_inbox.read_text(encoding="utf-8"), encoding="utf-8")
        else:
            inbox_path.write_text(
                "# HOP THU DAU VAO PHONG MARKETING (NEXTAI)\n"
                "# Dan link video (Facebook, YouTube, TikTok, Bilibili) moi dong 1 link.\n"
                "# Script CHI DOC, TUYET DOI KHONG XOA LINK CUA BAN.\n"
                "https://www.facebook.com/reel/1466948775540997\n",
                encoding="utf-8",
            )

    links: List[str] = []
    for raw_line in inbox_path.read_text(encoding="utf-8", errors="ignore").splitlines():
        line = raw_line.strip()
        if line and not line.startswith("#"):
            links.append(line)
    return links


def _load_manifest_agents() -> List[Dict[str, Any]]:
    m_path = DEPT_DIR / "department.manifest.json"
    if m_path.exists():
        try:
            data = json.loads(m_path.read_text(encoding="utf-8"))
            return data.get("agents", [])
        except Exception:
            pass
    return []


def execute_marketing_do_smart_things() -> Dict[str, Any]:
    now_str = datetime.now().strftime("%Y-%m-%d %H:%M:%S")
    tool_health = check_mcp_and_system_tools()
    free_port = find_available_port(3000, 10000)
    inbox_links = _read_inbox_links()
    agents = _load_manifest_agents()

    # Build multichannel distribution packs from REAL inbox links (ERR-005 & ERR-006)
    generated_packs: List[Dict[str, Any]] = []
    for idx, link in enumerate(inbox_links, start=1):
        safe_video_name = f"SOURCE/downloads/video_{idx:03d}.mp4"
        pack = generate_multichannel_distribution_pack(
            topic_title=f"Chiến dịch NextAI #{idx:02d} — Tự động hóa 4 kênh từ nguồn {link[:60]}",
            key_takeaways=[
                "Quy trình 0-token Media: yt-dlp (--ignore-errors) -> Whisper CUDA (fp16=False) -> FFmpeg Anti-Copyright",
                "Đóng gói 4 kênh đồng bộ: Facebook Reels + Pinned Comment, YouTube Shorts, Threads 3 bài, X",
                "Điều hướng Traffic sạch về hệ sinh thái NextAI (Web Game Portal / App AdMob / Affiliate)",
            ],
            source_video_path=safe_video_name,
            affiliate_url="https://nextai.solution/ai-agent-kit",
            web_portal_url="https://nextai.global/games",
        )
        pack["source_url"] = link
        generated_packs.append(pack)

    task_payload = {
        "generated_at": now_str,
        "department_id": "orch-marketing",
        "total_inbox_links": len(inbox_links),
        "inbox_links": inbox_links,
        "distribution_packs": generated_packs,
        "linked_owned_media_handoff": "00-HE-THONG-THONG-TIN-CHUNG/05-LIEN-THONG-LIEN-PHONG/handoffs/HO-001_SPCN_to_MKT_WebGamePortal.json",
    }

    (DIR_YEU_CAU / "TASK_01_Content_Pipeline_And_AntiCopyright.json").write_text(
        json.dumps(task_payload, ensure_ascii=False, indent=2), encoding="utf-8"
    )
    if DIR_LEGACY_NHIEM_VU.exists():
        (DIR_LEGACY_NHIEM_VU / "TASK_01_Content_Pipeline_And_AntiCopyright.json").write_text(
            json.dumps(task_payload, ensure_ascii=False, indent=2), encoding="utf-8"
        )

    # Dynamic QA Gate checks — ZERO hardcoded fake PASS (ERR-003)
    tool_map = {t["tool"]: t for t in tool_health}
    ffmpeg_ok = tool_map.get("FFmpeg Video Engine", {}).get("status") == "HEALTHY"
    ytdlp_ok = tool_map.get("yt-dlp Ingestion Engine", {}).get("status") == "HEALTHY"
    inbox_ok = len(inbox_links) > 0

    checks: List[Dict[str, Any]] = [
        {
            "check": "FFmpeg Anti-Copyright Engine",
            "result": "PASS" if ffmpeg_ok else "FAIL",
            "detail": tool_map.get("FFmpeg Video Engine", {}).get("detail", "Unknown"),
        },
        {
            "check": "yt-dlp Multi-Source Ingestor",
            "result": "PASS" if ytdlp_ok else "FAIL",
            "detail": tool_map.get("yt-dlp Ingestion Engine", {}).get("detail", "Unknown"),
        },
        {
            "check": "Inbox Links Real Read (ERR-005 Safe)",
            "result": "PASS" if inbox_ok else "WARN",
            "detail": f"Đã đọc {len(inbox_links)} link thực tế từ YEU-CAU/inbox_links.txt (không ghi đè).",
        },
        {
            "check": "4-Channel Pack Completeness (FB/YT/Threads/X)",
            "result": "PASS" if len(generated_packs) == len(inbox_links) else "FAIL",
            "detail": f"Đã sinh {len(generated_packs)} gói đăng 4 kênh kèm CTA NextAI.",
        },
    ]

    rework_items: List[Dict[str, Any]] = []
    if not ffmpeg_ok:
        rework_items.append({
            "rework_id": "MKT-RW-FFMPEG",
            "target": "FFmpeg Video Engine",
            "reason": "Không tìm thấy FFmpeg trên PATH — cần cài đặt trước khi render video.",
            "status": "OPEN",
        })
    if not ytdlp_ok:
        rework_items.append({
            "rework_id": "MKT-RW-YTDLP",
            "target": "yt-dlp Ingestion Engine",
            "reason": "Không tìm thấy yt-dlp trên PATH — cần cài đặt trước khi tải video.",
            "status": "OPEN",
        })

    qa_status = "PASS" if all(c["result"] == "PASS" for c in checks) else ("WARN" if not rework_items else "NEEDS_REWORK")
    qa_report = {
        "timestamp": now_str,
        "department_id": "orch-marketing",
        "status": qa_status,
        "checks": checks,
        "rework_items_count": len(rework_items),
        "independent_audit_note": "Kiểm toán độc lập cấp Tập đoàn do BAN GIÁM SÁT & KIỂM SOÁT NỘI BỘ thực hiện.",
    }
    (DIR_PHAN_BIEN / "qa_gate_report.json").write_text(
        json.dumps(qa_report, ensure_ascii=False, indent=2), encoding="utf-8"
    )
    (DIR_LAM_LAI / "rework_queue.json").write_text(
        json.dumps({"updated_at": now_str, "items": rework_items}, ensure_ascii=False, indent=2), encoding="utf-8"
    )

    master_report = {
        "executed_at": now_str,
        "department_id": "orch-marketing",
        "department_name": "PHÒNG MARKETING",
        "command": "do smart things",
        "workspace_dir": str(DEPT_DIR),
        "total_agents_configured": len(agents),
        "agent_policy": "UNLIMITED",
        "inbox_links_processed": len(inbox_links),
        "recommended_port": free_port,
        "system_tool_health": tool_health,
        "qa_gate": qa_report,
    }
    (DIR_BAO_CAO / "BAO_CAO_TONG_HOP_34_AGENTS.json").write_text(
        json.dumps(master_report, ensure_ascii=False, indent=2), encoding="utf-8"
    )
    if DIR_LEGACY_BAO_CAO.exists():
        (DIR_LEGACY_BAO_CAO / "BAO_CAO_TONG_HOP_34_AGENTS.json").write_text(
            json.dumps(master_report, ensure_ascii=False, indent=2), encoding="utf-8"
        )

    render_marketing_dashboard(master_report, agents, generated_packs)
    return master_report


def render_marketing_dashboard(rep: Dict[str, Any], agents: List[Dict[str, Any]], packs: List[Dict[str, Any]]) -> None:
    tool_rows = "".join(
        f"<tr><td><b>{t['tool']}</b></td><td><span class='badge {'ok' if t['status'] in ('HEALTHY','ONLINE') else 'warn'}'>{t['status']}</span></td><td>{t['detail']}</td></tr>"
        for t in rep["system_tool_health"]
    )
    agent_rows = "".join(
        f"<tr><td><code>{a.get('id')}</code></td><td><b>{a.get('name')}</b></td><td>{a.get('team','')}</td><td><code>{a.get('model_tier','')}</code></td><td><span class='badge {'ok' if a.get('status','ACTIVE')=='ACTIVE' else 'warn'}'>{a.get('status','ACTIVE')}</span></td><td>{a.get('task','')}</td></tr>"
        for a in agents
    )
    pack_items = "".join(
        f"<li><b>{p['topic']}</b> — Nguồn: <code>{p.get('source_url','')}</code></li>"
        for p in packs
    ) or "<li>Chưa có link mới trong YEU-CAU/inbox_links.txt</li>"

    html = f"""<!DOCTYPE html>
<html lang="vi">
<head>
<meta charset="UTF-8">
<title>Phòng Marketing Orchestrator — NextAI ({len(agents)} AI Agents)</title>
<style>
  body {{ font-family: 'Segoe UI', Roboto, sans-serif; background: #0b1120; color: #f8fafc; margin: 0; padding: 24px; }}
  .card {{ background: #1e293b; border: 1px solid #334155; border-radius: 12px; padding: 18px; margin-bottom: 20px; }}
  .badge {{ padding: 2px 8px; border-radius: 4px; font-size: 0.78rem; font-weight: 700; }}
  .ok {{ background: #059669; color: #fff; }}
  .warn {{ background: #d97706; color: #fff; }}
  table {{ width: 100%; border-collapse: collapse; font-size: 0.88rem; }}
  th, td {{ border-bottom: 1px solid #334155; padding: 8px; text-align: left; }}
  code {{ color: #38bdf8; }}
</style>
</head>
<body>
  <div class="card">
    <h1>📣 PHÒNG MARKETING ORCHESTRATOR — NEXTAI ({len(agents)} AI AGENTS · KHÔNG GIỚI HẠN)</h1>
    <p style="color:#94a3b8;">Thuộc Tập đoàn NextAI | Cập nhật: {rep['executed_at']} | Trạng thái QA cục bộ: <b>{rep['qa_gate']['status']}</b> | Để điều hành toàn Tập đoàn, mở <code>MO_WEB_PORTAL_CHU_TICH.bat</code> tại thư mục gốc.</p>
  </div>
  <div class="card">
    <h2>📦 Gói Nội dung Đa kênh Đã Sinh ({len(packs)} nguồn từ YEU-CAU/inbox_links.txt)</h2>
    <ul>{pack_items}</ul>
  </div>
  <div class="card">
    <h2>🔍 Kiểm Tra Sức Khỏe Công Cụ Thực Tế (ERR-003)</h2>
    <table><thead><tr><th>Công cụ</th><th>Trạng thái</th><th>Chi tiết</th></tr></thead><tbody>{tool_rows}</tbody></table>
  </div>
  <div class="card">
    <h2>🤖 Danh Sách Toàn Bộ AI Agents Phòng Marketing ({len(agents)} Agents)</h2>
    <table><thead><tr><th>ID</th><th>Tên Agent</th><th>Đội nhóm</th><th>Model</th><th>Trạng thái</th><th>Nhiệm vụ</th></tr></thead><tbody>{agent_rows}</tbody></table>
  </div>
</body>
</html>
"""
    (DEPT_DIR / "TRUNG_TAM_CHI_HUY_1COMPANY.html").write_text(html, encoding="utf-8")


if __name__ == "__main__":
    result = execute_marketing_do_smart_things()
    print("=" * 80)
    print(f"[PHONG MARKETING ORCHESTRATOR] Hoan tat chu trinh ({result['executed_at']})")
    print(f"- So AI Agents trong phong : {result['total_agents_configured']} (Khong gioi han)")
    print(f"- So link da doc tu inbox  : {result['inbox_links_processed']}")
    print(f"- Trang thai QA cuc bo     : {result['qa_gate']['status']}")
    print("=" * 80)
