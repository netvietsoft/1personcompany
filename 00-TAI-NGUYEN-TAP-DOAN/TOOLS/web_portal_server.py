#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
NEXTAI CHAIRMAN COMMAND WEB PORTAL SERVER (LIVE FULL-STACK LOCAL API)
=====================================================================
Chay khong can thu vien ngoai (chi dung Python stdlib), tu dong chon cong trong
bind() duoc trong dai 8088..10000 (hoac 1025..10000) va phuc vu:
- Bao cao rieng Chu tich + Bao cao tung phong ban + Kiem toan doc lap Ban Giam sat
- Drill-down tu Tap doan -> Khoi -> Phong ban -> Tung AI Agent (khong gioi han)
- Can thiep truc tiep tuc thoi (Web Local / ao / paseo / Custom CLI)
- He thong thong tin chung (Tam nhin, Kho Chung cat Loi, Kho Chung cat Quy trinh)
- Nha may Nhan ban Cong ty Mau 1 Nguoi (Blueprint Factory)
"""

import argparse
import json
import mimetypes
import sys
import threading
import urllib.parse
import webbrowser
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from typing import Any, Dict

TOOLS_DIR = Path(__file__).resolve().parent
GROUP_ROOT = TOOLS_DIR.parents[1]
PORTAL_DIR = GROUP_ROOT / "00-BAO-CAO-CHU-TICH" / "portal"
BLUEPRINT_DIR = GROUP_ROOT / "00-HE-THONG-THONG-TIN-CHUNG" / "04-MAU-NHAN-BAN-CONG-TY"

for p in (str(TOOLS_DIR), str(BLUEPRINT_DIR)):
    if p not in sys.path:
        sys.path.insert(0, p)

from corporate_engine import (
    CONFIG_PATH,
    CONTRACTS_PATH,
    ERRORS_JSON_PATH,
    EXEC_REPORT_PATH,
    GROUP_RESOURCES_PATH,
    PLAYBOOKS_JSON_PATH,
    VISION_PATH,
    add_agent_to_department,
    add_distilled_error,
    add_distilled_playbook,
    apply_chairman_intervention,
    get_department_detail,
    load_all_handoffs,
    load_json,
    resolve_escalation,
    sync_entire_corporation,
    toggle_agent_status,
)
from nextai_automation_tools import find_available_port
from company_blueprint_generator import generate_company_instance, preview_blueprint


class NextAIPortalHandler(BaseHTTPRequestHandler):
    server_version = "NextAI-Chairman-Portal/5.0"

    def log_message(self, format: str, *args: Any) -> None:
        # Clean concise stdout log
        sys.stdout.write(f"[PORTAL] {self.address_string()} - {format % args}\n")

    def _send_json(self, payload: Any, status: int = 200) -> None:
        raw = json.dumps(payload, ensure_ascii=False).encode("utf-8")
        self.send_response(status)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(raw)))
        self.send_header("Cache-Control", "no-store")
        self.end_headers()
        self.wfile.write(raw)

    def _read_json_body(self) -> Dict[str, Any]:
        length = int(self.headers.get("Content-Length") or 0)
        if length <= 0:
            return {}
        raw = self.rfile.read(length)
        return json.loads(raw.decode("utf-8"))

    def _serve_static(self, rel_path: str) -> None:
        clean = rel_path.lstrip("/") or "index.html"
        target = (PORTAL_DIR / clean).resolve()
        if not str(target).startswith(str(PORTAL_DIR.resolve())) or not target.is_file():
            self.send_error(404, "Not Found")
            return
        ctype, _ = mimetypes.guess_type(str(target))
        if target.suffix == ".js":
            ctype = "application/javascript; charset=utf-8"
        elif target.suffix == ".css":
            ctype = "text/css; charset=utf-8"
        elif target.suffix == ".html":
            ctype = "text/html; charset=utf-8"
        data = target.read_bytes()
        self.send_response(200)
        self.send_header("Content-Type", ctype or "application/octet-stream")
        self.send_header("Content-Length", str(len(data)))
        self.send_header("Cache-Control", "no-store")
        self.end_headers()
        self.wfile.write(data)

    def do_GET(self) -> None:
        parsed = urllib.parse.urlparse(self.path)
        path = parsed.path

        try:
            if path == "/api/health":
                self._send_json({"ok": True, "service": "NextAI Chairman Web Portal", "root": str(GROUP_ROOT)})
                return

            if path == "/api/overview":
                rep = load_json(EXEC_REPORT_PATH, None)
                if not rep:
                    rep = sync_entire_corporation(run_marketing_runner=False)
                cfg = load_json(CONFIG_PATH, {})
                res = load_json(GROUP_RESOURCES_PATH, {})
                presets = load_json(BLUEPRINT_DIR / "industry_presets.json", {"presets": {}})
                self._send_json({
                    "ok": True,
                    "executive_report": rep,
                    "company_config": cfg,
                    "group_resources": res,
                    "industry_presets": presets.get("presets", {}),
                })
                return

            if path.startswith("/api/department/"):
                dept_id = urllib.parse.unquote(path.split("/api/department/", 1)[1]).strip("/")
                detail = get_department_detail(dept_id)
                if not detail:
                    self._send_json({"ok": False, "error": f"Không tìm thấy phòng ban '{dept_id}'"}, status=404)
                    return
                self._send_json({"ok": True, "department": detail})
                return

            if path == "/api/handoffs":
                contracts = load_json(CONTRACTS_PATH, {"contracts": []})
                handoffs = load_all_handoffs()
                self._send_json({"ok": True, "contracts_meta": contracts, "handoffs": handoffs})
                return

            if path == "/api/knowledge":
                vision_md = VISION_PATH.read_text(encoding="utf-8") if VISION_PATH.exists() else ""
                errors = load_json(ERRORS_JSON_PATH, {"errors": []})
                playbooks = load_json(PLAYBOOKS_JSON_PATH, {"playbooks": []})
                self._send_json({
                    "ok": True,
                    "vision_markdown": vision_md,
                    "errors_registry": errors,
                    "playbooks_registry": playbooks,
                })
                return

            self._serve_static(path)
        except Exception as e:
            self._send_json({"ok": False, "error": str(e)}, status=500)

    def do_POST(self) -> None:
        parsed = urllib.parse.urlparse(self.path)
        path = parsed.path

        try:
            body = self._read_json_body()

            if path == "/api/sync":
                rep = sync_entire_corporation(run_marketing_runner=bool(body.get("run_marketing_runner", False)))
                self._send_json({"ok": True, "executive_report": rep})
                return

            if path == "/api/intervene":
                res = apply_chairman_intervention(
                    department_id=body["department_id"],
                    action=body.get("action", "DIRECTIVE"),
                    message=body.get("message", "").strip() or "Yêu cầu rà soát và báo cáo ngay.",
                    adapter=body.get("adapter", "local"),
                    agent_id=body.get("agent_id") or None,
                    extra=body.get("extra") or {},
                )
                self._send_json(res)
                return

            if path == "/api/agents/add":
                agent = add_agent_to_department(
                    department_id=body["department_id"],
                    name=body["name"],
                    role=body["role"],
                    model_tier=body.get("model_tier", "Haiku / Flash"),
                    team=body.get("team", "Mở rộng"),
                    task=body.get("task", ""),
                )
                self._send_json({"ok": True, "agent": agent})
                return

            if path == "/api/agents/toggle":
                agent = toggle_agent_status(
                    department_id=body["department_id"],
                    agent_id=body["agent_id"],
                    new_status=body.get("status"),
                )
                self._send_json({"ok": True, "agent": agent})
                return

            if path == "/api/escalations/resolve":
                esc = resolve_escalation(
                    escalation_id=body["escalation_id"],
                    decision=body.get("decision", "APPROVED"),
                    note=body.get("note", ""),
                )
                self._send_json({"ok": True, "escalation": esc})
                return

            if path == "/api/knowledge/add-error":
                err = add_distilled_error(
                    title=body["title"],
                    department=body.get("department", "orch-ceo"),
                    severity=body.get("severity", "HIGH"),
                    symptom=body.get("symptom", ""),
                    root_cause=body.get("root_cause", ""),
                    guardrail=body.get("guardrail", ""),
                )
                self._send_json({"ok": True, "error_item": err})
                return

            if path == "/api/knowledge/add-playbook":
                pb = add_distilled_playbook(
                    name=body["name"],
                    owner_department=body.get("owner_department", "orch-van-hanh-ho-tro"),
                    category=body.get("category", "OPERATIONS"),
                    summary=body.get("summary", ""),
                    expected_impact=body.get("expected_impact", ""),
                )
                self._send_json({"ok": True, "playbook_item": pb})
                return

            if path == "/api/blueprint/preview":
                plan = preview_blueprint(
                    company_name=body.get("company_name", "NewCorp"),
                    chairman_name=body.get("chairman_name", "Tony Phạm"),
                    preset_key=body.get("preset_key", "tech_media_ai"),
                    selected_departments=body.get("departments") or None,
                )
                self._send_json({"ok": True, "plan": plan})
                return

            if path == "/api/blueprint/generate":
                out_path_str = (body.get("output_dir") or "").strip()
                if not out_path_str:
                    raise ValueError("Vui lòng nhập đường dẫn thư mục đích để sinh công ty mới.")
                res = generate_company_instance(
                    company_name=body.get("company_name", "NewCorp"),
                    chairman_name=body.get("chairman_name", "Tony Phạm"),
                    output_dir=Path(out_path_str),
                    preset_key=body.get("preset_key", "tech_media_ai"),
                    selected_departments=body.get("departments") or None,
                )
                self._send_json({"ok": True, "generated": res})
                return

            self._send_json({"ok": False, "error": f"Unknown API endpoint: {path}"}, status=404)
        except Exception as e:
            self._send_json({"ok": False, "error": str(e)}, status=400)


def main() -> None:
    parser = argparse.ArgumentParser(description="NextAI Chairman Command Web Portal Server")
    parser.add_argument("--port", type=int, default=0, help="Cổng chạy (0 = tự tìm cổng trống 8088..10000)")
    parser.add_argument("--no-browser", action="store_true", help="Không tự mở trình duyệt")
    args = parser.parse_args()

    # Sync reports on startup so Chairman always sees fresh real data
    sync_entire_corporation(run_marketing_runner=False)

    port = args.port if args.port > 0 else find_available_port(8088, 10000)
    server = ThreadingHTTPServer(("127.0.0.1", port), NextAIPortalHandler)
    url = f"http://127.0.0.1:{port}/"
    print("=" * 84)
    print(f"NEXTAI CHAIRMAN COMMAND WEB PORTAL DANG CHAY TAI: {url}")
    print(f"Tap doan goc: {GROUP_ROOT}")
    print("Nhan Ctrl+C de dung server.")
    print("=" * 84)

    if not args.no_browser:
        threading.Timer(0.8, lambda: webbrowser.open(url)).start()

    try:
        server.serve_forever()
    except KeyboardInterrupt:
        print("\n[PORTAL] Da dung server Web Portal Chu tich.")
    finally:
        server.server_close()


if __name__ == "__main__":
    main()
