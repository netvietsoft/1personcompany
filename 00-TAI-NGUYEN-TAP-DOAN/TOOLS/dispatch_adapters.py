#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
MULTI-CHANNEL CHAIRMAN INTERVENTION DISPATCHER (Web / ao / paseo / Custom CLI)
==============================================================================
Cho phep Chu tich can thiep tuc thoi tu Web Portal (hoac CLI) xuong bat ky
Phong ban Orchestrator hoac tung AI Agent cu the qua nhieu kenh dieu khien.
Tuan thu ERR-003: luon bao cao trang thai thuc te cua daemon (khong bao ao).
"""

import json
import re
import shutil
import subprocess
from datetime import datetime
from pathlib import Path
from typing import Any, Dict, Optional


GROUP_ROOT = Path(__file__).resolve().parents[2]
ADAPTER_CFG_PATH = Path(__file__).resolve().parent / "dispatch_adapters.json"
HISTORY_PATH = GROUP_ROOT / "00-BAO-CAO-CHU-TICH" / "INTERVENTION_HISTORY.json"


def _load_json(path: Path, default: Any) -> Any:
    if not path.exists():
        return default
    try:
        with open(path, "r", encoding="utf-8") as f:
            return json.load(f)
    except Exception:
        return default


def _save_json(path: Path, payload: Any) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    with open(path, "w", encoding="utf-8") as f:
        json.dump(payload, f, ensure_ascii=False, indent=2)


def _resolve_bin(binary: str) -> Optional[str]:
    for candidate in (f"{binary}.exe", f"{binary}.cmd", f"{binary}.bat", binary):
        found = shutil.which(candidate)
        if found:
            return found
    return None


def _build_exec_cmd(resolved_bin: str, args: list) -> list:
    if resolved_bin.lower().endswith(".ps1"):
        return ["powershell", "-NoProfile", "-ExecutionPolicy", "Bypass", "-File", resolved_bin] + args
    return [resolved_bin] + args


def probe_adapters() -> Dict[str, Any]:
    """Kiem tra tinh trang san sang thuc te cua cac kenh dieu khien."""
    cfg = _load_json(ADAPTER_CFG_PATH, {"adapters": {}})
    ao_bin = _resolve_bin("ao")
    paseo_bin = _resolve_bin("paseo")

    ao_daemon_up = False
    if ao_bin:
        try:
            r = subprocess.run(_build_exec_cmd(ao_bin, ["status", "--json"]), capture_output=True, text=True, timeout=4)
            ao_daemon_up = r.returncode == 0
        except Exception:
            ao_daemon_up = False

    paseo_daemon_up = False
    if paseo_bin:
        try:
            r = subprocess.run(_build_exec_cmd(paseo_bin, ["status", "--json"]), capture_output=True, text=True, timeout=4)
            paseo_daemon_up = r.returncode == 0
        except Exception:
            paseo_daemon_up = False

    return {
        "local": {
            "available": True,
            "daemon_running": True,
            "status": "READY",
            "label": cfg.get("adapters", {}).get("local", {}).get("label", "Web Local Engine"),
        },
        "ao": {
            "available": bool(ao_bin),
            "binary": ao_bin,
            "daemon_running": ao_daemon_up,
            "status": "LIVE_DAEMON" if ao_daemon_up else ("CLI_INSTALLED_DAEMON_STOPPED" if ao_bin else "NOT_INSTALLED"),
            "label": cfg.get("adapters", {}).get("ao", {}).get("label", "Agent Orchestrator (ao)"),
        },
        "paseo": {
            "available": bool(paseo_bin),
            "binary": paseo_bin,
            "daemon_running": paseo_daemon_up,
            "status": "LIVE_DAEMON" if paseo_daemon_up else ("CLI_INSTALLED_DAEMON_STOPPED" if paseo_bin else "NOT_INSTALLED"),
            "label": cfg.get("adapters", {}).get("paseo", {}).get("label", "Paseo CLI"),
        },
        "custom_cli": {
            "available": True,
            "daemon_running": False,
            "status": "CONFIGURABLE",
            "label": cfg.get("adapters", {}).get("custom_cli", {}).get("label", "Custom CLI / Webhook"),
        },
    }


def dispatch_to_channel(
    adapter: str,
    department_id: str,
    department_rel_path: str,
    action: str,
    message: str,
    agent_id: Optional[str] = None,
    execute_live: bool = True,
) -> Dict[str, Any]:
    """
    Thuc thi / sinh lenh ban truc tiep qua kenh da chon (local | ao | paseo | custom_cli).
    """
    cfg = _load_json(ADAPTER_CFG_PATH, {"adapters": {}})
    adapters_state = probe_adapters()
    slug = re.sub(r"[^a-z0-9-]+", "-", f"{department_id}-{action.lower()}").strip("-")[:40]
    target_scope = f"Phòng {department_id}" + (f" / Agent {agent_id}" if agent_id else "")
    full_prompt = (
        f"[CHỈ THỊ TRỰC TIẾP TỪ CHỦ TỊCH — {action}] Mục tiêu: {target_scope} "
        f"(Thư mục: {department_rel_path}). Nội dung: {message}. "
        f"Hãy đọc {department_rel_path}/AGENTS.md và {department_rel_path}/YEU-CAU/directives.json, "
        f"xử lý ngay và cập nhật báo cáo vào {department_rel_path}/BAO-CAO/department_report.json."
    )

    if adapter == "local":
        return {
            "adapter": "local",
            "dispatch_status": "EXECUTED_LOCALLY",
            "command_preview": f"local-runtime://{department_id}/{action}",
            "output": "Đã ghi trực tiếp vào YEU-CAU/directives.json và áp dụng ngay trên hệ thống Tập đoàn.",
        }

    if adapter == "ao":
        project_id = cfg.get("adapters", {}).get("ao", {}).get("project_id", "nextai-group-corp")
        ao_bin = adapters_state["ao"].get("binary") or _resolve_bin("ao") or "ao"
        cmd_list = _build_exec_cmd(ao_bin, ["spawn", "--project", project_id, "--name", slug, "--prompt", full_prompt])
        cmd_str = f'ao spawn --project {project_id} --name "{slug}" --prompt "{full_prompt}"'
        if execute_live and adapters_state["ao"]["daemon_running"]:
            try:
                proc = subprocess.run(cmd_list, cwd=str(GROUP_ROOT), capture_output=True, text=True, timeout=12)
                return {
                    "adapter": "ao",
                    "dispatch_status": "DISPATCHED_TO_AO" if proc.returncode == 0 else "AO_COMMAND_FAILED",
                    "command_preview": cmd_str,
                    "output": ((proc.stdout or "") + "\n" + (proc.stderr or "")).strip()[:500],
                }
            except Exception as e:
                return {
                    "adapter": "ao",
                    "dispatch_status": "AO_ERROR",
                    "command_preview": cmd_str,
                    "output": str(e)[:300],
                }
        return {
            "adapter": "ao",
            "dispatch_status": "QUEUED_AO_DAEMON_OFFLINE",
            "command_preview": cmd_str,
            "output": "Chỉ thị đã lưu vào phòng ban. AO daemon hiện chưa chạy — bật Orchestrator Desktop hoặc chạy KHOI_DONG_ORCHESTRATORS.bat để nhận lệnh tự động.",
        }

    if adapter == "paseo":
        provider = cfg.get("adapters", {}).get("paseo", {}).get("default_provider", "")
        paseo_bin = adapters_state["paseo"].get("binary") or _resolve_bin("paseo") or "paseo"
        paseo_args = ["run"]
        if provider:
            paseo_args.extend(["--provider", provider])
        paseo_args.append(full_prompt)
        cmd_list = _build_exec_cmd(paseo_bin, paseo_args)
        cmd_str = f'paseo run' + (f' --provider {provider}' if provider else '') + f' "{full_prompt}"'
        if execute_live and adapters_state["paseo"]["daemon_running"]:
            try:
                proc = subprocess.run(cmd_list, cwd=str(GROUP_ROOT), capture_output=True, text=True, timeout=12)
                return {
                    "adapter": "paseo",
                    "dispatch_status": "DISPATCHED_TO_PASEO" if proc.returncode == 0 else "PASEO_COMMAND_FAILED",
                    "command_preview": cmd_str,
                    "output": ((proc.stdout or "") + "\n" + (proc.stderr or "")).strip()[:500],
                }
            except Exception as e:
                return {
                    "adapter": "paseo",
                    "dispatch_status": "PASEO_ERROR",
                    "command_preview": cmd_str,
                    "output": str(e)[:300],
                }
        return {
            "adapter": "paseo",
            "dispatch_status": "QUEUED_PASEO_DAEMON_OFFLINE",
            "command_preview": cmd_str,
            "output": "Chỉ thị đã lưu vào phòng ban. Paseo daemon hiện chưa bật — chạy `paseo start` hoặc copy lệnh bên trên để kích hoạt ngay.",
        }

    # Custom CLI / Webhook adapter
    custom_cfg = cfg.get("adapters", {}).get("custom_cli", {})
    tpl = custom_cfg.get("command_template", "").strip()
    if tpl:
        rendered = tpl.replace("{department}", department_id).replace("{action}", action).replace("{prompt}", full_prompt)
        return {
            "adapter": "custom_cli",
            "dispatch_status": "READY_CUSTOM_CMD",
            "command_preview": rendered,
            "output": "Đã sinh lệnh theo mẫu custom_cli trong dispatch_adapters.json.",
        }
    return {
        "adapter": "custom_cli",
        "dispatch_status": "QUEUED_GENERIC",
        "command_preview": f'python "00-TAI-NGUYEN-TAP-DOAN/TOOLS/corporate_engine.py" --dept {department_id}',
        "output": "Chỉ thị đã ghi vào phòng ban. Bạn có thể cấu hình command_template / webhook_url trong dispatch_adapters.json để nối Telegram, Claude Code, Codex hoặc công cụ riêng.",
    }


def record_intervention(entry: Dict[str, Any]) -> Dict[str, Any]:
    history = _load_json(HISTORY_PATH, {"interventions": []})
    entry = dict(entry)
    entry.setdefault("timestamp", datetime.now().strftime("%Y-%m-%d %H:%M:%S"))
    entry.setdefault("intervention_id", f"INT-{len(history.get('interventions', [])) + 1:04d}")
    history.setdefault("interventions", []).insert(0, entry)
    history["interventions"] = history["interventions"][:200]
    _save_json(HISTORY_PATH, history)
    return entry
