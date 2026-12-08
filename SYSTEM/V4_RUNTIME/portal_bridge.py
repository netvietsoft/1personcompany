"""Next.js Web Portal Bridge CLI for the V4 Runtime Platform.

Invoked strictly with shell=False and explicit argument arrays by the Next.js
Control Plane (`src/lib/v4-runtime-bridge.ts`). Sensitive text inputs (e.g., for
SecretScanner / PromptInjectionScanner) are passed via stdin JSON — never argv.
"""

from __future__ import annotations

import argparse
import dataclasses
import json
import shutil
import sys
import tempfile
from datetime import datetime, timezone
from pathlib import Path
from typing import Any, Dict, List, Optional

from .cli_adapters import probe_all_providers
from .config_loader import load_runtime_config
from .db import StateDB
from .intake import PromptInjectionScanner
from .kernel import CompanyKernel
from .mission_control import (
    backup_state_db,
    build_mission_control_snapshot,
    restore_and_verify_backup,
)
from .resource_broker import ResourceBroker, SecretScanner
from .watchdog import MasterWatchdog


def _configure_stdio() -> None:
    try:
        sys.stdout.reconfigure(encoding="utf-8")
        sys.stderr.reconfigure(encoding="utf-8")
    except Exception:
        pass


def _read_json_file(path: Path) -> Optional[Dict[str, Any]]:
    if not path.is_file():
        return None
    try:
        return json.loads(path.read_text(encoding="utf-8-sig"))
    except Exception:
        return None


def _ensure_catalog_synced(db: StateDB, catalog_path: Path) -> List[str]:
    row = db.query_one("SELECT COUNT(*) AS c FROM resources")
    if row and int(row["c"]) > 0:
        return []
    if not catalog_path.is_file():
        return []
    broker = ResourceBroker(db)
    return broker.sync_catalog_from_file(catalog_path)


def _cmd_snapshot(explicit_root: Optional[str]) -> Dict[str, Any]:
    cfg = load_runtime_config(explicit_root)
    db = StateDB(cfg.default_db_path)
    try:
        _ensure_catalog_synced(db, cfg.resource_catalog_path)
        db_health = db.ping()
        snap = build_mission_control_snapshot(db)
        probe_report = _read_json_file(cfg.default_probe_report_path)
        company_cfg = _read_json_file(cfg.van_hanh_root / "CONFIG" / "company.json") or {}
        v4_dir = cfg.van_hanh_root / "SYSTEM" / "V4_RUNTIME"
        modules = sorted(p.name for p in v4_dir.glob("*.py") if p.is_file()) if v4_dir.is_dir() else []
        backups_dir = cfg.van_hanh_root / "DATA" / "V4_RUNTIME" / "BACKUPS"
        backups: List[Dict[str, Any]] = []
        if backups_dir.is_dir():
            for bp in sorted(backups_dir.glob("*.db"), key=lambda x: x.stat().st_mtime, reverse=True)[:5]:
                st = bp.stat()
                backups.append(
                    {
                        "name": bp.name,
                        "size_bytes": st.st_size,
                        "modified_at": datetime.fromtimestamp(st.st_mtime, tz=timezone.utc).isoformat(),
                    }
                )
        return {
            "ok": True,
            "version": cfg.runtime_config.get("version", "0.2.0-phase0-7"),
            "workspace_root": str(cfg.van_hanh_root),
            "db_path": str(cfg.default_db_path),
            "db_health": db_health,
            "company": company_cfg,
            "runtime_config": cfg.runtime_config,
            "cli_probe": probe_report,
            "snapshot": snap,
            "v4_modules": modules,
            "recent_backups": backups,
        }
    finally:
        db.close_all()


def _cmd_probe_cli(explicit_root: Optional[str], no_smoke: bool, timeout_s: float) -> Dict[str, Any]:
    cfg = load_runtime_config(explicit_root)
    db = StateDB(cfg.default_db_path)
    scratch_root = Path(tempfile.gettempdir()) / "nextai_v4_cli_probe"
    scratch_root.mkdir(parents=True, exist_ok=True)
    try:
        report = probe_all_providers(
            db=db,
            report_path=cfg.default_probe_report_path,
            run_smoke=not no_smoke,
            smoke_timeout_s=timeout_s,
            scratch_root=scratch_root,
        )
        return {
            "ok": True,
            "probe_report_path": str(cfg.default_probe_report_path),
            "probe": report,
        }
    finally:
        db.close_all()


def _cmd_reconcile(explicit_root: Optional[str]) -> Dict[str, Any]:
    cfg = load_runtime_config(explicit_root)
    db = StateDB(cfg.default_db_path)
    try:
        broker = ResourceBroker(db)
        synced = broker.sync_catalog_from_file(cfg.resource_catalog_path) if cfg.resource_catalog_path.is_file() else []
        kernel = CompanyKernel(db, broker=broker)
        reconcile_res = kernel.reconcile_on_startup()
        watchdog = MasterWatchdog(db, kernel=kernel, broker=broker)
        wd_res = watchdog.run_cycle()
        snap = build_mission_control_snapshot(db)
        return {
            "ok": True,
            "synced_resources": synced,
            "reconcile": reconcile_res,
            "watchdog": wd_res,
            "snapshot": snap,
        }
    finally:
        db.close_all()


def _cmd_backup_drill(explicit_root: Optional[str]) -> Dict[str, Any]:
    cfg = load_runtime_config(explicit_root)
    db = StateDB(cfg.default_db_path)
    backups_dir = (cfg.van_hanh_root / "DATA" / "V4_RUNTIME" / "BACKUPS").resolve()
    backups_dir.mkdir(parents=True, exist_ok=True)
    ts = datetime.now(timezone.utc).strftime("%Y%m%d_%H%M%S")
    backup_path = backups_dir / f"v4_state_backup_{ts}.db"
    verify_dir = Path(tempfile.mkdtemp(prefix="v4_restore_verify_"))
    try:
        _ensure_catalog_synced(db, cfg.resource_catalog_path)
        backup_info = backup_state_db(db, backup_path)
        restore_info = restore_and_verify_backup(backup_path, verify_dir / "restored.db")
        # Keep only the 5 newest backup files so disk space stays bounded
        existing = sorted(backups_dir.glob("v4_state_backup_*.db"), key=lambda x: x.stat().st_mtime, reverse=True)
        for old_bp in existing[5:]:
            try:
                old_bp.unlink()
            except OSError:
                pass
        return {
            "ok": True,
            "backup": backup_info,
            "restore_verify": restore_info,
        }
    finally:
        db.close_all()
        shutil.rmtree(verify_dir, ignore_errors=True)


def _read_stdin_json() -> Dict[str, Any]:
    raw = sys.stdin.read()
    if not raw.strip():
        return {}
    data = json.loads(raw)
    return data if isinstance(data, dict) else {}


def _cmd_scan_security() -> Dict[str, Any]:
    payload = _read_stdin_json()
    text = str(payload.get("text") or "")
    secret_scanner = SecretScanner()
    pi_scanner = PromptInjectionScanner()

    secret_findings = [dataclasses.asdict(f) for f in secret_scanner.scan_text(text)]
    redacted_preview = secret_scanner.redact_text(text)
    pi_findings = pi_scanner.scan_text(text)

    return {
        "ok": True,
        "input_length": len(text),
        "secret_count": len(secret_findings),
        "secret_findings": secret_findings,
        "prompt_injection_count": len(pi_findings),
        "prompt_injection_findings": pi_findings,
        "quarantine_recommended": len(pi_findings) > 0,
        "secret_redaction_applied": len(secret_findings) > 0,
        "redacted_preview": redacted_preview,
    }


def _cmd_emergency_stop(explicit_root: Optional[str]) -> Dict[str, Any]:
    payload = _read_stdin_json()
    scope = str(payload.get("scope") or "global").strip() or "global"
    reason = str(payload.get("reason") or "Chairman activated V4 Emergency Stop").strip()
    actor = str(payload.get("actor") or "CHAIRMAN").strip() or "CHAIRMAN"

    cfg = load_runtime_config(explicit_root)
    db = StateDB(cfg.default_db_path)
    try:
        kernel = CompanyKernel(db)
        res = kernel.trigger_emergency_stop(scope=scope, reason=reason, triggered_by=actor)
        return {"ok": True, "emergency_stop": res}
    finally:
        db.close_all()


def _cmd_clear_emergency_stop(explicit_root: Optional[str]) -> Dict[str, Any]:
    payload = _read_stdin_json()
    control_id = str(payload.get("control_id") or "").strip()
    actor = str(payload.get("actor") or "CHAIRMAN").strip() or "CHAIRMAN"
    if not control_id:
        raise ValueError("control_id is required")

    cfg = load_runtime_config(explicit_root)
    db = StateDB(cfg.default_db_path)
    try:
        kernel = CompanyKernel(db)
        kernel.clear_emergency_stop(control_id=control_id, cleared_by=actor)
        return {"ok": True, "cleared_control_id": control_id}
    finally:
        db.close_all()


def main(argv: Optional[List[str]] = None) -> int:
    _configure_stdio()
    parser = argparse.ArgumentParser(description="NextAI V4 Runtime Web Portal Bridge")
    parser.add_argument(
        "action",
        choices=[
            "snapshot",
            "probe-cli",
            "reconcile",
            "backup-drill",
            "scan-security",
            "emergency-stop",
            "clear-emergency-stop",
        ],
    )
    parser.add_argument("--root", type=str, default=None, help="Explicit workspace root containing CONFIG/paths.json")
    parser.add_argument("--no-smoke", action="store_true", help="Skip live LLM smoke test during probe-cli")
    parser.add_argument("--timeout", type=float, default=45.0, help="Smoke timeout seconds per CLI")
    args = parser.parse_args(argv)

    try:
        if args.action == "snapshot":
            out = _cmd_snapshot(args.root)
        elif args.action == "probe-cli":
            out = _cmd_probe_cli(args.root, args.no_smoke, args.timeout)
        elif args.action == "reconcile":
            out = _cmd_reconcile(args.root)
        elif args.action == "backup-drill":
            out = _cmd_backup_drill(args.root)
        elif args.action == "scan-security":
            out = _cmd_scan_security()
        elif args.action == "emergency-stop":
            out = _cmd_emergency_stop(args.root)
        elif args.action == "clear-emergency-stop":
            out = _cmd_clear_emergency_stop(args.root)
        else:
            raise ValueError(f"Unsupported action: {args.action}")
        print(json.dumps(out, ensure_ascii=False))
        return 0
    except Exception as exc:
        print(json.dumps({"ok": False, "error": str(exc)}, ensure_ascii=False))
        return 1


if __name__ == "__main__":
    sys.exit(main())
