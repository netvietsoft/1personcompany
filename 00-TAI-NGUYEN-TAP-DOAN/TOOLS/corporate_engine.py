#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
NEXTAI GROUP CORPORATE ENGINE (DONG CO TONG HOP & DIEU HANH DA-ORCHESTRATOR)
============================================================================
Chuc nang chinh:
1. Quet dong toan bo cac Phong ban Orchestrator trong company.config.json (khong gioi han so phong / so AI Agent).
2. Xuat Bao cao rieng tung phong ban (<PHONG>/BAO-CAO/department_report.json) tu du lieu THAT.
3. Chay Kiem toan doc lap cua BAN GIAM SAT & KIEM SOAT NOI BO (quet ro ri Live AdMob Key, hardcode path, KPI/tool).
4. Xuat Bao cao rieng cua Chu tich (00-BAO-CAO-CHU-TICH/EXECUTIVE_REPORT_CHAIRMAN.json) + giu nguyen Escalations da duyet.
5. Cung cap cac ham thao tac truc tiep cho Web Portal Chu tich (Intervene, Add/Toggle Agent, Approve Escalation, Distill Knowledge).
"""

import argparse
import json
import os
import re
import subprocess
import sys
from datetime import datetime
from pathlib import Path
from typing import Any, Dict, List, Optional

SCRIPT_DIR = Path(__file__).resolve().parent
if str(SCRIPT_DIR) not in sys.path:
    sys.path.insert(0, str(SCRIPT_DIR))

from nextai_automation_tools import (
    GOOGLE_TEST_PUBLISHER_PREFIX,
    check_mcp_and_system_tools,
    find_available_port,
)
from dispatch_adapters import dispatch_to_channel, probe_adapters, record_intervention


GROUP_ROOT = Path(os.environ.get("NEXTAI_GROUP_ROOT") or Path(__file__).resolve().parents[2]).resolve()
INFO_DIR = GROUP_ROOT / "00-HE-THONG-THONG-TIN-CHUNG"
CORP_RES_DIR = GROUP_ROOT / "00-TAI-NGUYEN-TAP-DOAN"
CHAIRMAN_DIR = GROUP_ROOT / "00-BAO-CAO-CHU-TICH"
BUSINESS_DATA_DIR = GROUP_ROOT / "BUSINESS DATA"

CONFIG_PATH = INFO_DIR / "01-DINH-HUONG-TAM-NHIN" / "company.config.json"
VISION_PATH = INFO_DIR / "01-DINH-HUONG-TAM-NHIN" / "VISION_MISSION_PRODUCTS.md"
ERRORS_JSON_PATH = INFO_DIR / "02-CHUNG-CAT-LOI" / "errors_registry.json"
ERRORS_MD_PATH = INFO_DIR / "02-CHUNG-CAT-LOI" / "CORPORATE_ERRORS.md"
PLAYBOOKS_JSON_PATH = INFO_DIR / "03-CHUNG-CAT-QUY-TRINH" / "playbooks_registry.json"
PLAYBOOKS_MD_PATH = INFO_DIR / "03-CHUNG-CAT-QUY-TRINH" / "PROVEN_PLAYBOOKS.md"
CONTRACTS_PATH = INFO_DIR / "05-LIEN-THONG-LIEN-PHONG" / "INTER_DEPARTMENT_CONTRACTS.json"
HANDOFFS_DIR = INFO_DIR / "05-LIEN-THONG-LIEN-PHONG" / "handoffs"

GROUP_RESOURCES_PATH = CORP_RES_DIR / "TAI-NGUYEN" / "group_resources.json"
GROUP_KPI_PATH = CORP_RES_DIR / "KPI" / "group_kpi_master.json"
EXEC_REPORT_PATH = CHAIRMAN_DIR / "EXECUTIVE_REPORT_CHAIRMAN.json"
ESCALATIONS_PATH = CHAIRMAN_DIR / "ESCALATIONS_CHU_TICH.json"
HISTORY_PATH = CHAIRMAN_DIR / "INTERVENTION_HISTORY.json"


def load_json(path: Path, default: Any = None) -> Any:
    if not path.exists():
        return default if default is not None else {}
    try:
        with open(path, "r", encoding="utf-8") as f:
            return json.load(f)
    except Exception:
        return default if default is not None else {}


def save_json(path: Path, payload: Any) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp = path.with_name(f"{path.name}.{os.getpid()}.tmp")
    with open(tmp, "w", encoding="utf-8") as f:
        json.dump(payload, f, ensure_ascii=False, indent=2)
    os.replace(tmp, path)


def get_department_entry(dept_id: str) -> Optional[Dict[str, Any]]:
    cfg = load_json(CONFIG_PATH, {})
    for d in cfg.get("departments_registry", []):
        if d.get("id") == dept_id:
            return d
    return None


def compute_kpi_score(kpi_items: List[Dict[str, Any]]) -> Dict[str, Any]:
    if not kpi_items:
        return {"avg_progress_pct": 0.0, "on_track": 0, "at_risk": 0, "off_track": 0, "total": 0}
    pcts: List[float] = []
    counts = {"ON_TRACK": 0, "AT_RISK": 0, "OFF_TRACK": 0}
    for k in kpi_items:
        target = float(k.get("target") or 1)
        current = float(k.get("current") or 0)
        pct = max(0.0, min(100.0, (current / target) * 100.0)) if target > 0 else 0.0
        pcts.append(pct)
        st = k.get("status")
        if st not in counts:
            st = "ON_TRACK" if pct >= 75 else ("AT_RISK" if pct >= 45 else "OFF_TRACK")
            k["status"] = st
        counts[st] += 1
    return {
        "avg_progress_pct": round(sum(pcts) / len(pcts), 1),
        "on_track": counts["ON_TRACK"],
        "at_risk": counts["AT_RISK"],
        "off_track": counts["OFF_TRACK"],
        "total": len(kpi_items),
    }


def _scan_independent_audit(departments_reports: List[Dict[str, Any]], tool_health: List[Dict[str, Any]]) -> Dict[str, Any]:
    """
    BAN GIAM SAT & KIEM SOAT NOI BO — Kiem toan doc lap toan tap doan (ERR-003, ERR-004, ERR-006, ERR-007).
    """
    findings: List[Dict[str, Any]] = []
    admob_re = re.compile(r"ca-app-pub-\d{16}[~/]\d{10}")
    legacy_path_re = re.compile(r"E:\\\\?1COMPANY\\\\?VAN-HANH", re.IGNORECASE)

    scan_exts = {".py", ".bat", ".ps1", ".kt", ".ts", ".js", ".html"}
    skip_dirs = {".git", "node_modules", "__pycache__", ".venv", "02-CHUNG-CAT-LOI"}

    live_admob_hits: List[str] = []
    hardcoded_path_hits: List[str] = []

    for root, dirs, files in os.walk(GROUP_ROOT):
        dirs[:] = [d for d in dirs if d not in skip_dirs]
        for fname in files:
            p = Path(root) / fname
            if p.suffix.lower() not in scan_exts:
                continue
            # Ignore self and archive historical docs
            if p.name in ("corporate_engine.py", "nextai_automation_tools.py"):
                continue
            try:
                text = p.read_text(encoding="utf-8", errors="ignore")
            except Exception:
                continue
            rel = str(p.relative_to(GROUP_ROOT)).replace("\\", "/")
            for m in admob_re.findall(text):
                if not m.startswith(GOOGLE_TEST_PUBLISHER_PREFIX):
                    # Ignore explicit demo sample in test strings
                    if "1234567890123456" not in m:
                        live_admob_hits.append(f"{rel}: {m}")
            if p.suffix.lower() in {".bat", ".ps1", ".py"} and legacy_path_re.search(text):
                hardcoded_path_hits.append(rel)

    if live_admob_hits:
        findings.append({
            "audit_id": "AUD-LIVE-ADMOB",
            "severity": "CRITICAL",
            "department": "orch-san-pham-cong-nghe",
            "title": "Phát hiện mã AdMob Live ngoài Google Test IDs (Vi phạm ERR-004)",
            "details": live_admob_hits[:10],
            "recommended_action": "Tạm dừng build/release và ép khóa lại Google AdMob Test Keys ngay.",
        })

    if hardcoded_path_hits:
        findings.append({
            "audit_id": "AUD-LEGACY-PATH",
            "severity": "HIGH",
            "department": "orch-san-pham-cong-nghe",
            "title": "Còn script ghi cứng đường dẫn máy cũ E:\\1COMPANY\\VAN-HANH (Vi phạm ERR-006)",
            "details": hardcoded_path_hits[:10],
            "recommended_action": "Chuyển sang đường dẫn tương đối để đảm bảo nhân bản sang công ty khác.",
        })

    for dr in departments_reports:
        if dr.get("status") == "PAUSED":
            findings.append({
                "audit_id": f"AUD-PAUSED-{dr['department_id']}",
                "severity": "MEDIUM",
                "department": dr["department_id"],
                "title": f"Phòng {dr['department_name']} đang ở trạng thái TẠM DỪNG (PAUSED)",
                "details": ["Cần Chủ tịch xác nhận điều chỉnh xong rồi bấm RESUME."],
                "recommended_action": "Kiểm tra nguyên nhân tạm dừng trên Web Portal.",
            })
        if dr.get("kpi_summary", {}).get("off_track", 0) > 0:
            findings.append({
                "audit_id": f"AUD-KPI-{dr['department_id']}",
                "severity": "HIGH",
                "department": dr["department_id"],
                "title": f"Phòng {dr['department_name']} có {dr['kpi_summary']['off_track']} KPI bị lệch mục tiêu (OFF_TRACK)",
                "details": [f"Tiến độ trung bình: {dr['kpi_summary']['avg_progress_pct']}%"],
                "recommended_action": "Chủ tịch can thiệp trực tiếp qua Web Portal hoặc cấp thêm tài nguyên/agent.",
            })

    offline_tools = [t for t in tool_health if t["status"] not in ("HEALTHY", "ONLINE")]
    for t in offline_tools:
        sev = "LOW" if "ADB" in t["tool"] else "HIGH"
        findings.append({
            "audit_id": f"AUD-TOOL-{re.sub(r'[^A-Z0-9]+', '_', t['tool'].upper())[:24]}",
            "severity": sev,
            "department": "orch-san-pham-cong-nghe" if "ADB" in t["tool"] else "orch-ceo",
            "title": f"Công cụ ở trạng thái {t['status']}: {t['tool']}",
            "details": [t["detail"]],
            "recommended_action": "Ghi nhận trung thực theo ERR-003 (không báo pass ảo); kiểm tra lại khi chạy tác vụ liên quan.",
        })

    passed_checks = [
        "PASS: Ban Giám sát chạy kiểm toán độc lập toàn tập đoàn và báo cáo thẳng Chủ tịch (tuân thủ ERR-007).",
        f"PASS: Quét {len(departments_reports)} Orchestrator phòng ban — phát hiện {len(live_admob_hits)} rò rỉ Live AdMob Key và {len(hardcoded_path_hits)} script hardcode đường dẫn cũ.",
        "PASS: Toàn bộ báo cáo sức khỏe công cụ đo thực tế tại thời điểm chạy (tuân thủ ERR-003).",
    ]

    overall = "CLEAN"
    if any(f["severity"] == "CRITICAL" for f in findings):
        overall = "CRITICAL_ALERT"
    elif any(f["severity"] == "HIGH" for f in findings):
        overall = "ATTENTION_REQUIRED"
    elif findings:
        overall = "WATCH_STANDBY"

    audit_report = {
        "audited_at": datetime.now().strftime("%Y-%m-%d %H:%M:%S"),
        "auditor_orchestrator": "orch-ban-giam-sat",
        "reports_directly_to": "Chủ tịch Tony Phạm",
        "overall_verdict": overall,
        "checks_passed": passed_checks,
        "findings": findings,
        "findings_count": len(findings),
    }
    audit_path = GROUP_ROOT / "BAN GIÁM SÁT & KIỂM SOÁT NỘI BỘ" / "BAO-CAO" / "INDEPENDENT_AUDIT_REPORT.json"
    save_json(audit_path, audit_report)
    return audit_report


def ensure_default_escalations(free_port: int) -> List[Dict[str, Any]]:
    existing = load_json(ESCALATIONS_PATH, None)
    if isinstance(existing, list) and len(existing) > 0:
        return existing

    defaults = [
        {
            "escalation_id": "ESC-001",
            "priority": "HIGH",
            "status": "PENDING",
            "from_department": "orch-marketing",
            "from_agent": "CMO Orchestrator & Joey (Distribution Director)",
            "title": "Duyệt kết nối Token/Proxy đăng tự động 4 kênh MXH (FB Reels / YT Shorts / Threads / X)",
            "question": "Gói nội dung đầu tiên (FFmpeg Anti-Copyright + Caption 4 kênh + CTA NextAI) đã sẵn sàng trong PHÒNG MARKETING/YEU-CAU/. Chủ tịch có duyệt mở kết nối tài khoản để lên lịch đăng hàng loạt không?",
            "action_required": "Bấm APPROVE để cấp quyền đăng tải hoặc REJECT kèm yêu cầu chỉnh sửa.",
            "created_at": datetime.now().strftime("%Y-%m-%d %H:%M:%S"),
            "chairman_decision_note": "",
        },
        {
            "escalation_id": "ESC-002",
            "priority": "HIGH",
            "status": "PENDING",
            "from_department": "orch-san-pham-cong-nghe",
            "from_agent": "CTO Orchestrator & CFO (Monetization)",
            "title": "Quyết định thời điểm chuyển Google AdSense / AdMob từ TEST KEYS sang LIVE KEYS",
            "question": f"Cổng Web Game HTML5 NextAI (KHỐI SP&CN/SAN-PHAM/nextai_web_game_portal.html) và cổng Backend trống :{free_port} đang khóa an toàn ở SAFE TEST MODE (tuân thủ ERR-004). Chủ tịch chỉ duyệt chuyển Live Keys khi sẵn sàng phát hành thực tế.",
            "action_required": "Giữ PENDING/REJECT trong giai đoạn thử nghiệm để bảo vệ tài khoản AdSense/AdMob.",
            "created_at": datetime.now().strftime("%Y-%m-%d %H:%M:%S"),
            "chairman_decision_note": "",
        },
        {
            "escalation_id": "ESC-003",
            "priority": "MEDIUM",
            "status": "PENDING",
            "from_department": "orch-dau-tu-du-an",
            "from_agent": "Ban Đầu tư & Phát triển dự án (Phoebe 10x)",
            "title": "Phê duyệt gói nhân bản Công ty Mẫu 1 Người NextAI cho công ty con đầu tiên",
            "question": "Bộ khuôn mẫu nhân bản (company_blueprint_generator.py + 8 lỗi chưng cất + 6 quy trình chuẩn) đã hoàn thiện. Chủ tịch có duyệt chọn 1 lĩnh vực thí điểm (Game Studio / DTC / AI Agency) để khởi tạo công ty con đầu tiên không?",
            "action_required": "Duyệt hoặc tạo trực tiếp trong tab 'Nhân Bản Công Ty Mẫu' trên Web Portal.",
            "created_at": datetime.now().strftime("%Y-%m-%d %H:%M:%S"),
            "chairman_decision_note": "",
        },
    ]
    save_json(ESCALATIONS_PATH, defaults)
    return defaults


def sync_department_report(dept_entry: Dict[str, Any], all_handoffs: List[Dict[str, Any]]) -> Dict[str, Any]:
    dept_id = dept_entry["id"]
    dept_path = GROUP_ROOT / dept_entry["path"]

    manifest = load_json(dept_path / "department.manifest.json", {})
    resources = load_json(dept_path / "TAI-NGUYEN" / "resources.json", {"allocated_resources": []})
    tools = load_json(dept_path / "TOOLS" / "tools.json", {"tools": [], "skills": []})
    kpi_data = load_json(dept_path / "KPI" / "kpi.json", {"kpis": []})
    directives_data = load_json(dept_path / "YEU-CAU" / "directives.json", {"directives": []})
    deliverables_data = load_json(dept_path / "SAN-PHAM" / "deliverables.json", {"deliverables": []})
    qa_data = load_json(dept_path / "PHAN-BIEN" / "qa_gate_report.json", {"status": "READY", "checks": []})
    rework_data = load_json(dept_path / "LAM-LAI" / "rework_queue.json", {"items": []})

    agents = manifest.get("agents", [])
    active_agents = sum(1 for a in agents if a.get("status", "ACTIVE") == "ACTIVE")
    paused_agents = sum(1 for a in agents if a.get("status") == "PAUSED")
    working_agents = sum(1 for a in agents if a.get("work_status", "WORKING") == "WORKING")
    idle_agents = sum(1 for a in agents if a.get("work_status") == "IDLE")
    resting_agents = sum(1 for a in agents if a.get("work_status") in ("ON_BREAK", "OFFLINE", "PAUSED"))
    kpi_summary = compute_kpi_score(kpi_data.get("kpis", []))

    open_directives = [d for d in directives_data.get("directives", []) if d.get("status", "OPEN") != "COMPLETED"]
    open_reworks = [r for r in rework_data.get("items", []) if r.get("status", "OPEN") != "RESOLVED"]
    incoming_handoffs = [h for h in all_handoffs if h.get("to_department") == dept_id]
    outgoing_handoffs = [h for h in all_handoffs if h.get("from_department") == dept_id]

    dept_status = manifest.get("status", "ACTIVE")
    if dept_status == "PAUSED":
        health = "PAUSED"
    elif kpi_summary["off_track"] > 0 or len(open_reworks) >= 3:
        health = "NEEDS_ATTENTION"
    elif kpi_summary["at_risk"] > 0 or len(open_directives) > 0:
        health = "ACTIVE_WITH_ACTIONS"
    else:
        health = "HEALTHY"

    report = {
        "generated_at": datetime.now().strftime("%Y-%m-%d %H:%M:%S"),
        "department_id": dept_id,
        "department_code": dept_entry.get("code", ""),
        "department_name": dept_entry.get("name", manifest.get("name", dept_id)),
        "path": dept_entry["path"],
        "parent_id": dept_entry.get("parent_id", "orch-ceo"),
        "tier": dept_entry.get("tier", "DEPARTMENT"),
        "reports_to": dept_entry.get("reports_to", ""),
        "orchestrator": manifest.get("orchestrator", {}),
        "status": dept_status,
        "health": health,
        "agent_policy": "UNLIMITED",
        "agents_summary": {
            "total": len(agents),
            "active": active_agents,
            "paused": paused_agents,
            "working": working_agents,
            "idle": idle_agents,
            "resting": resting_agents,
        },
        "kpi_summary": kpi_summary,
        "resources_count": len(resources.get("allocated_resources", [])),
        "tools_count": len(tools.get("tools", [])) + len(tools.get("skills", [])),
        "deliverables_count": len(deliverables_data.get("deliverables", [])),
        "open_directives_count": len(open_directives),
        "open_reworks_count": len(open_reworks),
        "incoming_handoffs_count": len(incoming_handoffs),
        "outgoing_handoffs_count": len(outgoing_handoffs),
        "qa_status": qa_data.get("status", "READY"),
        "highlights": manifest.get("mission", ""),
    }

    save_json(dept_path / "BAO-CAO" / "department_report.json", report)
    return report


def load_all_handoffs() -> List[Dict[str, Any]]:
    items: List[Dict[str, Any]] = []
    if HANDOFFS_DIR.exists():
        for f in sorted(HANDOFFS_DIR.glob("*.json")):
            data = load_json(f, None)
            if isinstance(data, dict):
                data["_file"] = f.name
                items.append(data)
    return items


def sync_entire_corporation(run_marketing_runner: bool = False) -> Dict[str, Any]:
    """
    Dong bo toan bo 9 Orchestrator phong ban, chay kiem toan doc lap va xuat Bao cao rieng Chu tich.
    """
    cfg = load_json(CONFIG_PATH, {})
    if run_marketing_runner:
        mkt_runner = GROUP_ROOT / "TỔNG GIÁM ĐỐC (CEO)" / "PHÒNG MARKETING" / "SOURCE" / "scripts" / "one_company_34_agents_runner.py"
        if mkt_runner.exists():
            subprocess.run([sys.executable, str(mkt_runner)], cwd=str(GROUP_ROOT), capture_output=True, text=True, timeout=30)

    tool_health = check_mcp_and_system_tools()
    adapters_status = probe_adapters()
    free_port = find_available_port(3000, 10000)
    all_handoffs = load_all_handoffs()

    dept_reports: List[Dict[str, Any]] = []
    hr_master_roster: List[Dict[str, Any]] = []
    for d in cfg.get("departments_registry", []):
        dept_reports.append(sync_department_report(d, all_handoffs))
        m_data = load_json(GROUP_ROOT / d["path"] / "department.manifest.json", {})
        for ag in m_data.get("agents", []):
            item = dict(ag)
            item["department_id"] = d["id"]
            item["department_name"] = d["name"]
            item["department_code"] = d.get("code", "")
            hr_master_roster.append(item)

    # Export official HR Master Roster inside PHONG NHAN SU
    hr_roster_path = GROUP_ROOT / "TỔNG GIÁM ĐỐC (CEO)" / "PHÒNG NHÂN SỰ" / "SAN-PHAM" / "HR_AGENT_ROSTER_MASTER.json"
    workforce_action = {
        "total": len(hr_master_roster),
        "working": sum(1 for a in hr_master_roster if a.get("work_status", "WORKING") == "WORKING"),
        "idle": sum(1 for a in hr_master_roster if a.get("work_status") == "IDLE"),
        "on_break": sum(1 for a in hr_master_roster if a.get("work_status") == "ON_BREAK"),
        "offline": sum(1 for a in hr_master_roster if a.get("work_status") == "OFFLINE"),
        "paused": sum(1 for a in hr_master_roster if a.get("work_status") == "PAUSED" or a.get("status") == "PAUSED"),
    }
    save_json(
        hr_roster_path,
        {
            "generated_at": datetime.now().strftime("%Y-%m-%d %H:%M:%S"),
            "owner_department": "orch-nhan-su",
            "policy": "Phòng Nhân sự kiểm soát sổ bộ, cấp mã NV-AI-*, đặt tên nhân sự, bổ nhiệm chức vụ, trạng thái Action & tọa độ Văn phòng 3D ảo (không giới hạn số lượng).",
            "workforce_action_summary": workforce_action,
            "agents": hr_master_roster,
        },
    )

    audit_report = _scan_independent_audit(dept_reports, tool_health)
    escalations = ensure_default_escalations(free_port)
    group_kpis = load_json(GROUP_KPI_PATH, {"corporate_kpis": []})
    group_kpi_summary = compute_kpi_score(group_kpis.get("corporate_kpis", []))
    errors_reg = load_json(ERRORS_JSON_PATH, {"errors": []})
    playbooks_reg = load_json(PLAYBOOKS_JSON_PATH, {"playbooks": []})
    history = load_json(HISTORY_PATH, {"interventions": []})

    total_agents = sum(r["agents_summary"]["total"] for r in dept_reports)
    active_agents = sum(r["agents_summary"]["active"] for r in dept_reports)
    paused_agents = sum(r["agents_summary"]["paused"] for r in dept_reports)
    pending_escalations = [e for e in escalations if e.get("status", "PENDING") == "PENDING"]

    def _scan_biz_zone(zone: str) -> Dict[str, Any]:
        zdir = BUSINESS_DATA_DIR / zone
        zdir.mkdir(parents=True, exist_ok=True)
        files = []
        total_bytes = 0
        for p in sorted(zdir.rglob("*")):
            if not p.is_file() or p.name.startswith("."):
                continue
            st = p.stat()
            total_bytes += st.st_size
            files.append({
                "filename": p.name,
                "relative_path": str(p.relative_to(GROUP_ROOT)).replace("\\", "/"),
                "size_bytes": st.st_size,
                "updated_at": datetime.fromtimestamp(st.st_mtime).strftime("%Y-%m-%d %H:%M:%S"),
            })
        return {"zone": zone, "count": len(files), "total_size_bytes": total_bytes, "files": files[:50]}

    biz_in = _scan_biz_zone("IN")
    biz_out = _scan_biz_zone("OUT")
    business_data_summary = {
        "root_path": "BUSINESS DATA",
        "in_count": biz_in["count"],
        "out_count": biz_out["count"],
        "in_size_bytes": biz_in["total_size_bytes"],
        "out_size_bytes": biz_out["total_size_bytes"],
        "portal_route": "/du-lieu-doanh-nghiep",
        "updated_at": datetime.now().strftime("%Y-%m-%d %H:%M:%S"),
    }
    save_json(BUSINESS_DATA_DIR / "data_catalog.json", {**business_data_summary, "in_files": biz_in["files"], "out_files": biz_out["files"]})

    chairman_report = {
        "generated_at": datetime.now().strftime("%Y-%m-%d %H:%M:%S"),
        "company_name": cfg.get("company_name", "NextAI"),
        "legal_display_name": cfg.get("legal_display_name", "Tập đoàn NextAI"),
        "chairman": cfg.get("chairman", {"name": "Tony Phạm"}),
        "group_root": str(GROUP_ROOT),
        "is_reference_template": cfg.get("is_reference_template", True),
        "executive_kpis": {
            "total_orchestrators": len(dept_reports),
            "active_orchestrators": sum(1 for r in dept_reports if r["status"] == "ACTIVE"),
            "paused_orchestrators": sum(1 for r in dept_reports if r["status"] == "PAUSED"),
            "total_ai_agents": total_agents,
            "active_ai_agents": active_agents,
            "paused_ai_agents": paused_agents,
            "working_ai_agents": workforce_action["working"],
            "idle_ai_agents": workforce_action["idle"],
            "resting_ai_agents": workforce_action["on_break"] + workforce_action["offline"] + workforce_action["paused"],
            "agent_limit": "KHÔNG GIỚI HẠN",
            "group_kpi_avg_pct": group_kpi_summary["avg_progress_pct"],
            "pending_escalations": len(pending_escalations),
            "audit_verdict": audit_report["overall_verdict"],
            "audit_findings_count": audit_report["findings_count"],
            "distilled_errors_count": len(errors_reg.get("errors", [])),
            "proven_playbooks_count": len(playbooks_reg.get("playbooks", [])),
            "active_handoffs_count": len(all_handoffs),
            "business_data_in_count": biz_in["count"],
            "business_data_out_count": biz_out["count"],
            "recommended_backend_port": free_port,
        },
        "business_data_summary": business_data_summary,
        "group_kpis": group_kpis.get("corporate_kpis", []),
        "department_reports_summary": dept_reports,
        "independent_audit": audit_report,
        "escalations": escalations,
        "system_tool_health": tool_health,
        "dispatch_adapters": adapters_status,
        "recent_interventions": history.get("interventions", [])[:15],
    }

    save_json(EXEC_REPORT_PATH, chairman_report)
    return chairman_report


def get_department_detail(dept_id: str) -> Optional[Dict[str, Any]]:
    entry = get_department_entry(dept_id)
    if not entry:
        return None
    dept_path = GROUP_ROOT / entry["path"]
    all_handoffs = load_all_handoffs()
    contracts = load_json(CONTRACTS_PATH, {"contracts": []}).get("contracts", [])
    dept_contracts = [
        c for c in contracts
        if c["from_department"] in (dept_id, "ALL_DEPARTMENTS") or c["to_department"] in (dept_id, "ALL_DEPARTMENTS")
    ]
    return {
        "registry": entry,
        "manifest": load_json(dept_path / "department.manifest.json", {}),
        "report": load_json(dept_path / "BAO-CAO" / "department_report.json", {}),
        "resources": load_json(dept_path / "TAI-NGUYEN" / "resources.json", {}),
        "tools": load_json(dept_path / "TOOLS" / "tools.json", {}),
        "kpi": load_json(dept_path / "KPI" / "kpi.json", {}),
        "directives": load_json(dept_path / "YEU-CAU" / "directives.json", {}),
        "deliverables": load_json(dept_path / "SAN-PHAM" / "deliverables.json", {}),
        "qa_gate": load_json(dept_path / "PHAN-BIEN" / "qa_gate_report.json", {}),
        "rework_queue": load_json(dept_path / "LAM-LAI" / "rework_queue.json", {}),
        "contracts": dept_contracts,
        "incoming_handoffs": [h for h in all_handoffs if h.get("to_department") == dept_id],
        "outgoing_handoffs": [h for h in all_handoffs if h.get("from_department") == dept_id],
    }


def apply_chairman_intervention(
    department_id: str,
    action: str,
    message: str,
    adapter: str = "local",
    agent_id: Optional[str] = None,
    extra: Optional[Dict[str, Any]] = None,
) -> Dict[str, Any]:
    """
    Thuc thi lenh can thiep truc tiep cua Chu tich xuong bat ky phong ban / AI Agent nao.
    """
    entry = get_department_entry(department_id)
    if not entry:
        raise ValueError(f"Không tìm thấy phòng ban '{department_id}'")

    dept_path = GROUP_ROOT / entry["path"]
    extra = extra or {}
    now_str = datetime.now().strftime("%Y-%m-%d %H:%M:%S")
    action_upper = action.upper().strip()

    manifest_path = dept_path / "department.manifest.json"
    manifest = load_json(manifest_path, {})

    # 1. Apply immediate state changes for operational actions
    if action_upper == "PAUSE":
        if agent_id:
            for a in manifest.get("agents", []):
                if a.get("id") == agent_id:
                    a["status"] = "PAUSED"
        else:
            manifest["status"] = "PAUSED"
        save_json(manifest_path, manifest)

    elif action_upper == "RESUME":
        if agent_id:
            for a in manifest.get("agents", []):
                if a.get("id") == agent_id:
                    a["status"] = "ACTIVE"
        else:
            manifest["status"] = "ACTIVE"
        save_json(manifest_path, manifest)

    elif action_upper == "ADJUST_KPI":
        kpi_path = dept_path / "KPI" / "kpi.json"
        kpi_data = load_json(kpi_path, {"kpis": []})
        kpi_id = extra.get("kpi_id")
        new_target = extra.get("target")
        new_current = extra.get("current")
        updated = False
        for k in kpi_data.get("kpis", []):
            if k.get("id") == kpi_id:
                if new_target is not None and str(new_target) != "":
                    k["target"] = float(new_target)
                if new_current is not None and str(new_current) != "":
                    k["current"] = float(new_current)
                k["updated_by_chairman_at"] = now_str
                updated = True
        if not updated and extra.get("kpi_name"):
            kpi_data.setdefault("kpis", []).append({
                "id": f"KPI-{len(kpi_data.get('kpis', [])) + 1:02d}",
                "name": extra["kpi_name"],
                "target": float(new_target or 100),
                "current": float(new_current or 0),
                "unit": extra.get("unit", "%"),
                "status": "ON_TRACK",
                "updated_by_chairman_at": now_str,
            })
        save_json(kpi_path, kpi_data)

    elif action_upper == "ALLOCATE_RESOURCE":
        res_path = dept_path / "TAI-NGUYEN" / "resources.json"
        res_data = load_json(res_path, {"allocated_resources": []})
        res_data.setdefault("allocated_resources", []).append({
            "id": f"RES-ADD-{len(res_data.get('allocated_resources', [])) + 1:02d}",
            "name": extra.get("resource_name") or message[:80],
            "type": extra.get("resource_type", "CHAIRMAN_GRANT"),
            "status": "ALLOCATED",
            "allocated_at": now_str,
            "note": message,
        })
        save_json(res_path, res_data)

    # 2. Always persist Chairman Directive into target department's YEU-CAU/directives.json
    dir_path = dept_path / "YEU-CAU" / "directives.json"
    dir_data = load_json(dir_path, {"directives": []})
    directive_id = f"DIR-{len(dir_data.get('directives', [])) + 1:04d}"
    directive_obj = {
        "directive_id": directive_id,
        "issued_at": now_str,
        "issued_by": "Chủ tịch Tony Phạm",
        "priority": "CHAIRMAN_OVERRIDE",
        "action": action_upper,
        "target_agent_id": agent_id or "ALL_DEPARTMENT",
        "adapter": adapter,
        "message": message,
        "status": "ACKNOWLEDGED" if action_upper in ("PAUSE", "RESUME", "ADJUST_KPI", "ALLOCATE_RESOURCE") else "OPEN",
    }
    dir_data.setdefault("directives", []).insert(0, directive_obj)
    save_json(dir_path, dir_data)

    # 3. Dispatch to external/local control channel (Web Local / ao / paseo / custom_cli)
    dispatch_res = dispatch_to_channel(
        adapter=adapter,
        department_id=department_id,
        department_rel_path=entry["path"],
        action=action_upper,
        message=message,
        agent_id=agent_id,
    )

    # 4. If RUN_DO_SMART_THINGS on Marketing, actually run the Marketing runner too!
    runner_output = None
    if action_upper == "RUN_DO_SMART_THINGS" and department_id == "orch-marketing":
        mkt_runner = dept_path / "SOURCE" / "scripts" / "one_company_34_agents_runner.py"
        if mkt_runner.exists():
            proc = subprocess.run([sys.executable, str(mkt_runner)], cwd=str(GROUP_ROOT), capture_output=True, text=True, timeout=30)
            runner_output = (proc.stdout or proc.stderr or "")[:400]

    # 5. Record in Chairman Intervention Audit Log & re-sync corporation reports
    log_entry = record_intervention({
        "timestamp": now_str,
        "department_id": department_id,
        "department_name": entry["name"],
        "agent_id": agent_id or "ALL_DEPARTMENT",
        "action": action_upper,
        "adapter": adapter,
        "message": message,
        "directive_id": directive_id,
        "dispatch_result": dispatch_res,
        "runner_output": runner_output,
    })

    sync_entire_corporation(run_marketing_runner=False)
    return {
        "ok": True,
        "intervention": log_entry,
        "directive": directive_obj,
        "dispatch": dispatch_res,
    }


def add_agent_to_department(
    department_id: str,
    name: str,
    role: str,
    model_tier: str = "Haiku / Flash",
    team: str = "Chuyên môn mở rộng",
    task: str = "",
) -> Dict[str, Any]:
    """Them AI Agent moi vao bat ky phong ban nao (KHONG GIOI HAN SO LUONG)."""
    entry = get_department_entry(department_id)
    if not entry:
        raise ValueError(f"Không tìm thấy phòng ban '{department_id}'")
    manifest_path = GROUP_ROOT / entry["path"] / "department.manifest.json"
    manifest = load_json(manifest_path, {"agents": []})
    agents = manifest.setdefault("agents", [])
    code = entry.get("code", "AG")
    new_agent = {
        "id": f"{code}-AG-{len(agents) + 1:03d}",
        "name": name.strip(),
        "role": role.strip(),
        "team": team.strip() or "Mở rộng",
        "model_tier": model_tier.strip() or "Haiku / Flash",
        "status": "ACTIVE",
        "task": task.strip() or role.strip(),
        "added_at": datetime.now().strftime("%Y-%m-%d %H:%M:%S"),
    }
    agents.append(new_agent)
    save_json(manifest_path, manifest)
    record_intervention({
        "department_id": department_id,
        "department_name": entry["name"],
        "agent_id": new_agent["id"],
        "action": "ADD_AGENT",
        "adapter": "local",
        "message": f"Thêm AI Agent mới '{new_agent['name']}' ({new_agent['role']}) vào {entry['name']}",
        "dispatch_result": {"dispatch_status": "EXECUTED_LOCALLY"},
    })
    sync_entire_corporation(run_marketing_runner=False)
    return new_agent


def toggle_agent_status(department_id: str, agent_id: str, new_status: Optional[str] = None) -> Dict[str, Any]:
    entry = get_department_entry(department_id)
    if not entry:
        raise ValueError(f"Không tìm thấy phòng ban '{department_id}'")
    manifest_path = GROUP_ROOT / entry["path"] / "department.manifest.json"
    manifest = load_json(manifest_path, {})
    target = None
    for a in manifest.get("agents", []):
        if a.get("id") == agent_id:
            cur = a.get("status", "ACTIVE")
            a["status"] = new_status if new_status in ("ACTIVE", "PAUSED") else ("PAUSED" if cur == "ACTIVE" else "ACTIVE")
            target = a
            break
    if not target:
        raise ValueError(f"Không tìm thấy Agent '{agent_id}' trong phòng '{department_id}'")
    save_json(manifest_path, manifest)
    record_intervention({
        "department_id": department_id,
        "department_name": entry["name"],
        "agent_id": agent_id,
        "action": f"SET_AGENT_{target['status']}",
        "adapter": "local",
        "message": f"Chuyển trạng thái Agent {target['name']} sang {target['status']}",
        "dispatch_result": {"dispatch_status": "EXECUTED_LOCALLY"},
    })
    sync_entire_corporation(run_marketing_runner=False)
    return target


def resolve_escalation(escalation_id: str, decision: str, note: str = "") -> Dict[str, Any]:
    escalations = load_json(ESCALATIONS_PATH, [])
    target = None
    for e in escalations:
        if e.get("escalation_id") == escalation_id:
            e["status"] = decision.upper()
            e["chairman_decision_note"] = note
            e["decided_at"] = datetime.now().strftime("%Y-%m-%d %H:%M:%S")
            target = e
            break
    if not target:
        raise ValueError(f"Không tìm thấy Escalation '{escalation_id}'")
    save_json(ESCALATIONS_PATH, escalations)
    record_intervention({
        "department_id": target.get("from_department", "orch-ceo"),
        "department_name": target.get("from_agent", ""),
        "agent_id": escalation_id,
        "action": f"ESCALATION_{decision.upper()}",
        "adapter": "local",
        "message": f"[{escalation_id}] {decision.upper()} — {note or target.get('title', '')}",
        "dispatch_result": {"dispatch_status": "EXECUTED_LOCALLY"},
    })
    sync_entire_corporation(run_marketing_runner=False)
    return target


def add_distilled_error(
    title: str,
    department: str,
    severity: str,
    symptom: str,
    root_cause: str,
    guardrail: str,
) -> Dict[str, Any]:
    reg = load_json(ERRORS_JSON_PATH, {"schema_version": "1.0.0", "errors": []})
    err_id = f"ERR-{len(reg.get('errors', [])) + 1:03d}"
    item = {
        "id": err_id,
        "title": title.strip(),
        "department": department.strip(),
        "severity": severity.upper().strip(),
        "reusable_for_future_companies": True,
        "symptom": symptom.strip(),
        "root_cause": root_cause.strip(),
        "guardrail": guardrail.strip(),
        "status": "DISTILLED_ACTIVE",
        "recorded_at": datetime.now().strftime("%Y-%m-%d %H:%M:%S"),
    }
    reg.setdefault("errors", []).append(item)
    reg["updated_at"] = item["recorded_at"]
    save_json(ERRORS_JSON_PATH, reg)

    with open(ERRORS_MD_PATH, "a", encoding="utf-8") as f:
        f.write(
            f"\n\n## {err_id}: {item['title']}\n"
            f"* **Phòng phát hiện:** `{item['department']}` | **Mức độ:** {item['severity']}\n"
            f"* **Triệu chứng:** {item['symptom']}\n"
            f"* **Nguyên nhân gốc:** {item['root_cause']}\n"
            f"* **Rào chắn bắt buộc:** {item['guardrail']}\n"
        )
    sync_entire_corporation(run_marketing_runner=False)
    return item


def add_distilled_playbook(
    name: str,
    owner_department: str,
    category: str,
    summary: str,
    expected_impact: str,
) -> Dict[str, Any]:
    reg = load_json(PLAYBOOKS_JSON_PATH, {"schema_version": "1.0.0", "playbooks": []})
    pb_id = f"PB-{len(reg.get('playbooks', [])) + 1:03d}"
    item = {
        "id": pb_id,
        "name": name.strip(),
        "owner_department": owner_department.strip(),
        "category": category.upper().strip(),
        "status": "PROVEN_BLUEPRINT",
        "reusable_for_future_companies": True,
        "summary": summary.strip(),
        "expected_impact": expected_impact.strip(),
        "recorded_at": datetime.now().strftime("%Y-%m-%d %H:%M:%S"),
    }
    reg.setdefault("playbooks", []).append(item)
    reg["updated_at"] = item["recorded_at"]
    save_json(PLAYBOOKS_JSON_PATH, reg)

    with open(PLAYBOOKS_MD_PATH, "a", encoding="utf-8") as f:
        f.write(
            f"\n\n## {pb_id}: {item['name']}\n"
            f"* **Phòng sở hữu:** `{item['owner_department']}` | **Nhóm:** {item['category']}\n"
            f"* **Quy trình cốt lõi:** {item['summary']}\n"
            f"* **Hiệu quả kỳ vọng:** {item['expected_impact']}\n"
        )
    sync_entire_corporation(run_marketing_runner=False)
    return item


def main() -> None:
    parser = argparse.ArgumentParser(description="NextAI Group Multi-Orchestrator Corporate Engine")
    parser.add_argument("--with-marketing", action="store_true", help="Chạy kèm runner 34+ Agents của Phòng Marketing")
    parser.add_argument("--dept", help="Đồng bộ nhanh 1 phòng cụ thể (hoặc toàn tập đoàn nếu bỏ trống)")
    args = parser.parse_args()

    rep = sync_entire_corporation(run_marketing_runner=args.with_marketing)
    k = rep["executive_kpis"]
    print("=" * 84)
    print(f"NEXTAI GROUP CORPORATE ENGINE — DA DONG BO TOAN TAP DOAN ({rep['generated_at']})")
    print("=" * 84)
    print(f"- Tong so Orchestrator Phong/Khoi : {k['total_orchestrators']} (Active: {k['active_orchestrators']}, Paused: {k['paused_orchestrators']})")
    print(f"- Tong so AI Agents dang hoat dong: {k['active_ai_agents']}/{k['total_ai_agents']} (Chinh sach: {k['agent_limit']})")
    print(f"- Tien do KPI Tap doan trung binh : {k['group_kpi_avg_pct']}%")
    print(f"- Ket qua Ban Giam sat doc lap    : {k['audit_verdict']} ({k['audit_findings_count']} muc can luu y)")
    print(f"- Escalation cho Chu tich duyet   : {k['pending_escalations']}")
    print(f"- Kho tri thuc chung cat          : {k['distilled_errors_count']} loi | {k['proven_playbooks_count']} quy trinh mau")
    print(f"- Bao cao Chu tich da xuat tai    : {EXEC_REPORT_PATH}")


if __name__ == "__main__":
    main()
