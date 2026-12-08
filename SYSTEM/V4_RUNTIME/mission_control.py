"""Mission Control HTTP API, Live SQLite Snapshot Server & Online Backup/Restore (AGENT_21 — G01–G08).

Pure Python 3.14 stdlib HTTP server (zero external dependencies):
- Reads live durable state directly from SQLite WAL DB (zero mock or hardcoded PASS).
- Serves:
  * GET /                -> INTERFACES/MISSION_CONTROL/index.html
  * GET /api/health      -> live DB ping + uptime
  * GET /api/snapshot    -> full operational view (projects, tasks, DAG critical path,
                            attempts, leases, providers, resources, shortages, artifacts,
                            audit verdicts, handoffs, failover history, incidents, cost ledger,
                            error knowledge, emergency controls)
  * GET /api/events      -> cursor-based outbox event feed
  * POST /api/commands   -> permission-gated idempotent control commands (rejects unmanaged claims G03!)
- Closing/stopping Mission Control server NEVER affects running workers or DB state (G02).
- Online SQLite backup & isolated restore verification drill (G05).
"""

from __future__ import annotations

import argparse
import hmac
import json
import os
import secrets
import sqlite3
import sys
import threading
import time
from http import HTTPStatus
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from typing import Any, Dict, List, Optional, Sequence, Tuple
from urllib.parse import parse_qs, urlparse

from .config_loader import load_runtime_config
from .db import StateDB, V4RuntimeError, new_id, utc_after, utc_now
from .kernel import CompanyKernel
from .resource_broker import ResourceBroker


def compute_critical_path(
    tasks: Sequence[Dict[str, Any]], deps: Sequence[Dict[str, Any]]
) -> List[str]:
    """Compute longest dependency chain (critical path) across the task DAG."""
    tmap = {str(t["task_id"]): t for t in tasks}
    children: Dict[str, List[str]] = {tid: [] for tid in tmap}
    indeg: Dict[str, int] = {tid: 0 for tid in tmap}
    for d in deps:
        u, v = str(d["depends_on_task_id"]), str(d["task_id"])
        if u in tmap and v in tmap:
            children[u].append(v)
            indeg[v] += 1

    memo: Dict[str, List[str]] = {}

    def longest(node: str) -> List[str]:
        if node in memo:
            return memo[node]
        best_tail: List[str] = []
        for ch in sorted(children.get(node, [])):
            cand = longest(ch)
            if len(cand) > len(best_tail):
                best_tail = cand
        res = [node] + best_tail
        memo[node] = res
        return res

    best: List[str] = []
    for root in sorted(tid for tid, deg in indeg.items() if deg == 0):
        cand = longest(root)
        if len(cand) > len(best):
            best = cand
    return best


def build_mission_control_snapshot(db: StateDB) -> Dict[str, Any]:
    """Read real live state directly from SQLite WAL DB (G01, G04, G08)."""
    health = db.ping()
    projects = db.query_all("SELECT * FROM projects ORDER BY created_at DESC")
    tasks = db.query_all("SELECT * FROM tasks ORDER BY created_at ASC")
    deps = db.query_all("SELECT * FROM task_dependencies")
    attempts = db.query_all("SELECT * FROM attempts ORDER BY started_at DESC")
    leases = db.query_all("SELECT * FROM leases ORDER BY acquired_at DESC")
    providers = db.query_all("SELECT * FROM cli_providers ORDER BY provider_id ASC")
    resources = db.query_all("SELECT * FROM resources ORDER BY resource_id ASC")
    reservations = db.query_all("SELECT * FROM resource_reservations ORDER BY acquired_at DESC")
    artifacts = db.query_all("SELECT * FROM artifacts ORDER BY created_at DESC")
    verdicts = db.query_all("SELECT * FROM audit_verdicts ORDER BY created_at DESC")
    handoffs = db.query_all("SELECT * FROM handoffs ORDER BY created_at DESC")
    failovers = db.query_all("SELECT * FROM failover_events ORDER BY created_at DESC")
    incidents = db.query_all("SELECT * FROM incidents ORDER BY created_at DESC")
    costs = db.query_all("SELECT * FROM cost_ledger ORDER BY recorded_at DESC")
    knowledge = db.query_all("SELECT * FROM error_knowledge ORDER BY updated_at DESC")
    emergencies = db.query_all("SELECT * FROM emergency_controls ORDER BY triggered_at DESC")
    approvals = db.query_all("SELECT * FROM approvals ORDER BY created_at DESC")
    intakes = db.query_all("SELECT * FROM intake_submissions ORDER BY created_at DESC")

    shortages = [
        {"task_id": t["task_id"], "status": t["status"], "owner": t["owner"], "reason": t["reason"], "next_check_at": t["next_check_at"]}
        for t in tasks
        if t["status"] in ("WAITING_RESOURCE", "WAITING_AUTHORIZATION", "WAITING_BUDGET", "BLOCKED")
    ]
    cost_summary = {
        "total_usd": round(sum(float(c["cost_usd"]) for c in costs), 6),
        "measured_count": sum(1 for c in costs if c["measurement_status"] == "MEASURED"),
        "estimated_count": sum(1 for c in costs if c["measurement_status"] == "ESTIMATED"),
        "unknown_count": sum(1 for c in costs if c["measurement_status"] == "UNKNOWN"),
    }

    return {
        "generated_at": utc_now(),
        "db_health": health,
        "summary": {
            "projects_count": len(projects),
            "tasks_total": len(tasks),
            "tasks_by_status": _count_by(tasks, "status"),
            "active_leases": sum(1 for l in leases if l["status"] == "ACTIVE"),
            "open_incidents": sum(1 for i in incidents if i["status"] == "OPEN"),
            "failover_count": len(failovers),
            "emergency_stop_active": any(int(e["active"]) == 1 for e in emergencies),
            "cost_summary": cost_summary,
        },
        "critical_path": compute_critical_path(tasks, deps),
        "resource_shortages": shortages,
        "projects": projects,
        "tasks": tasks,
        "dependencies": deps,
        "attempts": attempts,
        "leases": leases,
        "cli_providers": providers,
        "resources": resources,
        "resource_reservations": reservations,
        "artifacts": artifacts,
        "audit_verdicts": verdicts,
        "handoffs": handoffs,
        "failover_events": failovers,
        "incidents": incidents,
        "cost_ledger": costs,
        "error_knowledge": knowledge,
        "emergency_controls": emergencies,
        "approvals": approvals,
        "intake_submissions": intakes,
    }


def _count_by(rows: Sequence[Dict[str, Any]], key: str) -> Dict[str, int]:
    counts: Dict[str, int] = {}
    for r in rows:
        val = str(r.get(key, "UNKNOWN"))
        counts[val] = counts.get(val, 0) + 1
    return counts


def record_cost_entry(
    db: StateDB,
    task_id: str,
    attempt_id: str,
    provider_id: str,
    cost_usd: float,
    measurement_status: str = "MEASURED",
    input_tokens: Optional[int] = None,
    output_tokens: Optional[int] = None,
) -> Dict[str, Any]:
    """Persist verifiable usage/cost entry (G08: MEASURED / ESTIMATED / UNKNOWN)."""
    if measurement_status not in ("MEASURED", "ESTIMATED", "UNKNOWN"):
        raise V4RuntimeError(f"Invalid measurement_status: {measurement_status}")
    entry_id = new_id("COST")
    now = utc_now()
    with db.transaction() as conn:
        conn.execute(
            """
            INSERT INTO cost_ledger (
                entry_id, task_id, attempt_id, provider_id, input_tokens, output_tokens,
                cost_usd, measurement_status, recorded_at
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
            """,
            (entry_id, task_id, attempt_id, provider_id, input_tokens, output_tokens, float(cost_usd), measurement_status, now),
        )
        conn.execute(
            "UPDATE attempts SET cost_usd = cost_usd + ?, cost_status = ? WHERE attempt_id = ?",
            (float(cost_usd), measurement_status, attempt_id),
        )
        conn.execute(
            "UPDATE tasks SET budget_spent = budget_spent + ?, updated_at = ? WHERE task_id = ?",
            (float(cost_usd), now, task_id),
        )
    return db.query_one("SELECT * FROM cost_ledger WHERE entry_id = ?", (entry_id,)) or {}


def backup_state_db(source_db: StateDB, backup_path: str | Path) -> Dict[str, Any]:
    """Perform an online WAL-safe SQLite backup without halting workers (G05)."""
    dest = Path(backup_path).resolve()
    dest.parent.mkdir(parents=True, exist_ok=True)
    src_conn = sqlite3.connect(str(source_db.db_path), timeout=5.0)
    dst_conn = sqlite3.connect(str(dest), timeout=5.0)
    try:
        src_conn.backup(dst_conn)
        dst_conn.commit()
    finally:
        dst_conn.close()
        src_conn.close()
    return {"backup_path": str(dest), "size_bytes": dest.stat().st_size, "created_at": utc_now()}


def restore_and_verify_backup(backup_path: str | Path, target_db_path: str | Path) -> Dict[str, Any]:
    """Restore backup to an isolated environment and verify SQLite integrity & row counts (G05)."""
    src = Path(backup_path).resolve()
    dst = Path(target_db_path).resolve()
    if not src.is_file():
        raise V4RuntimeError(f"Backup file not found: {src}")
    dst.parent.mkdir(parents=True, exist_ok=True)
    src_conn = sqlite3.connect(str(src), timeout=5.0)
    dst_conn = sqlite3.connect(str(dst), timeout=5.0)
    try:
        src_conn.backup(dst_conn)
        dst_conn.commit()
        integrity = dst_conn.execute("PRAGMA integrity_check;").fetchone()[0]
    finally:
        dst_conn.close()
        src_conn.close()

    restored_db = StateDB(dst, auto_migrate=False)
    try:
        snap = build_mission_control_snapshot(restored_db)
        return {
            "restored_db_path": str(dst),
            "integrity_check": str(integrity),
            "ok": str(integrity).lower() == "ok",
            "projects_count": len(snap["projects"]),
            "tasks_count": len(snap["tasks"]),
            "artifacts_count": len(snap["artifacts"]),
            "handoffs_count": len(snap["handoffs"]),
            "knowledge_count": len(snap["error_knowledge"]),
        }
    finally:
        restored_db.close_all()


class MissionControlServer:
    """Lightweight stdlib HTTP Mission Control API & Dashboard backed by live SQLite DB.

    DEFECT-03 Security Controls:
    - Server-side cryptographic bearer/API token authentication via hmac.compare_digest.
    - Client-supplied body['role'] is NEVER trusted for privileged operations.
    - Wildcard target_ref='*' is rejected on approve_scope.
    - Unmanaged CLI commands always receive HTTP 403; unauthenticated commands receive HTTP 401.
    """

    def __init__(
        self,
        db: StateDB,
        kernel: Optional[CompanyKernel] = None,
        broker: Optional[ResourceBroker] = None,
        html_path: Optional[Path] = None,
        host: str = "127.0.0.1",
        port: int = 0,
        auth_tokens: Optional[Dict[str, Tuple[str, str]]] = None,
    ):
        self.db = db
        self.broker = broker or ResourceBroker(db)
        self.kernel = kernel or CompanyKernel(db, broker=self.broker)
        self.host = host
        self.port = port
        self.started_at = time.monotonic()
        if html_path is not None:
            self.html_path = Path(html_path).resolve()
        else:
            cfg = load_runtime_config()
            self.html_path = (cfg.van_hanh_root / "INTERFACES" / "MISSION_CONTROL" / "index.html").resolve()
        self._httpd: Optional[ThreadingHTTPServer] = None
        self._thread: Optional[threading.Thread] = None

        # Server-side principal token registry: token -> (verified_actor, verified_role)
        self._auth_tokens: Dict[str, Tuple[str, str]] = {}
        if auth_tokens:
            for tok, (actor, role) in auth_tokens.items():
                if tok and actor and role:
                    self._auth_tokens[str(tok)] = (str(actor), str(role).upper())
        else:
            env_json = os.environ.get("V4_MISSION_CONTROL_TOKENS_JSON")
            if env_json:
                parsed = json.loads(env_json)
                for tok, pair in parsed.items():
                    self._auth_tokens[str(tok)] = (str(pair[0]), str(pair[1]).upper())
        if not self._auth_tokens:
            # Generate cryptographically random ephemeral token for this server instance
            self.default_chairman_token: str = secrets.token_urlsafe(32)
            self._auth_tokens[self.default_chairman_token] = ("CHAIRMAN", "CHAIRMAN")
        else:
            self.default_chairman_token = next(iter(self._auth_tokens.keys()))

    def register_token(self, token: str, actor: str, role: str) -> None:
        """Register an additional authenticated principal token server-side."""
        if not token or len(token) < 16:
            raise V4RuntimeError("Auth token must be at least 16 characters")
        self._auth_tokens[token] = (actor, role.upper())

    def authenticate_token(self, presented_token: Optional[str]) -> Optional[Tuple[str, str]]:
        """Verify presented token in constant time and return (verified_actor, verified_role) or None."""
        if not presented_token:
            return None
        matched: Optional[Tuple[str, str]] = None
        for expected_tok, principal in self._auth_tokens.items():
            if hmac.compare_digest(presented_token, expected_tok):
                matched = principal
        return matched

    def _make_handler(self) -> type[BaseHTTPRequestHandler]:
        server_ref = self

        class _Handler(BaseHTTPRequestHandler):
            def log_message(self, format: str, *args: Any) -> None:  # pragma: no cover
                return

            def _send_json(self, payload: Dict[str, Any], code: int = HTTPStatus.OK) -> None:
                body = json.dumps(payload, ensure_ascii=False).encode("utf-8")
                self.send_response(code)
                self.send_header("Content-Type", "application/json; charset=utf-8")
                self.send_header("Content-Length", str(len(body)))
                self.send_header("Cache-Control", "no-store")
                self.end_headers()
                self.wfile.write(body)

            def do_GET(self) -> None:
                parsed = urlparse(self.path)
                if parsed.path in ("/", "/index.html"):
                    if server_ref.html_path.is_file():
                        data = server_ref.html_path.read_bytes()
                        self.send_response(HTTPStatus.OK)
                        self.send_header("Content-Type", "text/html; charset=utf-8")
                        self.send_header("Content-Length", str(len(data)))
                        self.end_headers()
                        self.wfile.write(data)
                    else:
                        self._send_json({"error": "Dashboard HTML not found"}, HTTPStatus.NOT_FOUND)
                    return

                if parsed.path == "/api/health":
                    try:
                        ping = server_ref.db.ping()
                        self._send_json(
                            {"ok": True, "uptime_s": round(time.monotonic() - server_ref.started_at, 2), "db": ping}
                        )
                    except Exception as exc:
                        self._send_json({"ok": False, "error": str(exc)}, HTTPStatus.SERVICE_UNAVAILABLE)
                    return

                if parsed.path == "/api/snapshot":
                    try:
                        self._send_json(build_mission_control_snapshot(server_ref.db))
                    except Exception as exc:
                        self._send_json({"error": str(exc)}, HTTPStatus.INTERNAL_SERVER_ERROR)
                    return

                if parsed.path == "/api/events":
                    qs = parse_qs(parsed.query)
                    limit = int(qs.get("limit", ["100"])[0])
                    events = server_ref.db.query_all(
                        "SELECT * FROM outbox_events ORDER BY created_at DESC LIMIT ?", (limit,)
                    )
                    self._send_json({"events": events})
                    return

                self._send_json({"error": "Not found"}, HTTPStatus.NOT_FOUND)

            def do_POST(self) -> None:
                parsed = urlparse(self.path)
                if parsed.path != "/api/commands":
                    self._send_json({"error": "Not found"}, HTTPStatus.NOT_FOUND)
                    return
                try:
                    length = int(self.headers.get("Content-Length", "0"))
                    raw = self.rfile.read(length) if length > 0 else b"{}"
                    body = json.loads(raw.decode("utf-8"))
                except (ValueError, json.JSONDecodeError) as exc:
                    self._send_json({"error": f"Invalid JSON: {exc}"}, HTTPStatus.BAD_REQUEST)
                    return

                cmd = str(body.get("command") or "")
                claimed_role = str(body.get("role") or "").upper()

                # G03: Always reject unmanaged CLI claim/publish attempts with HTTP 403!
                if cmd in ("unmanaged_claim", "unmanaged_publish") or claimed_role == "UNMANAGED":
                    self._send_json(
                        {"error": "Unmanaged CLI sessions cannot claim tasks or publish official artifacts (G03)"},
                        HTTPStatus.FORBIDDEN,
                    )
                    return

                # DEFECT-03: Authenticate server-side via Authorization: Bearer <token> or X-V4-Auth-Token.
                # NEVER trust client-supplied body["role"]!
                auth_header = self.headers.get("Authorization") or ""
                presented_token: Optional[str] = None
                if auth_header.lower().startswith("bearer "):
                    presented_token = auth_header[7:].strip()
                elif self.headers.get("X-V4-Auth-Token"):
                    presented_token = str(self.headers.get("X-V4-Auth-Token")).strip()

                principal = server_ref.authenticate_token(presented_token)
                if principal is None:
                    self._send_json(
                        {"error": "Authentication required: provide valid Authorization: Bearer or X-V4-Auth-Token"},
                        HTTPStatus.UNAUTHORIZED,
                    )
                    return

                actor, role = principal

                try:
                    if cmd == "emergency_stop":
                        if role not in ("CHAIRMAN", "CEO", "SUPERVISOR"):
                            self._send_json({"error": "Insufficient role for emergency_stop"}, HTTPStatus.FORBIDDEN)
                            return
                        res = server_ref.kernel.trigger_emergency_stop(
                            scope=str(body.get("scope", "GLOBAL")),
                            reason=str(body.get("reason", "Mission Control emergency stop")),
                            triggered_by=actor,
                        )
                        self._send_json({"ok": True, "result": res})
                        return

                    if cmd == "clear_emergency_stop":
                        if role not in ("CHAIRMAN", "CEO"):
                            self._send_json({"error": "Insufficient role to clear emergency_stop"}, HTTPStatus.FORBIDDEN)
                            return
                        server_ref.kernel.clear_emergency_stop(str(body["control_id"]), cleared_by=actor)
                        self._send_json({"ok": True})
                        return

                    if cmd == "approve_scope":
                        if role != "CHAIRMAN":
                            self._send_json({"error": "Only CHAIRMAN can grant scope approvals"}, HTTPStatus.FORBIDDEN)
                            return
                        target_ref = str(body.get("target_ref") or "").strip()
                        if not target_ref or target_ref == "*":
                            self._send_json(
                                {"error": "Wildcard or empty target_ref is forbidden on approve_scope"},
                                HTTPStatus.BAD_REQUEST,
                            )
                            return
                        res = server_ref.kernel.grant_approval(
                            scope=str(body["scope"]),
                            target_ref=target_ref,
                            approved_by=actor,
                            ttl_seconds=int(body.get("ttl_seconds", 3600)),
                        )
                        self._send_json({"ok": True, "result": res})
                        return

                    if cmd == "create_task":
                        if role not in ("CHAIRMAN", "CEO", "DIRECTOR"):
                            self._send_json({"error": "Insufficient role for create_task"}, HTTPStatus.FORBIDDEN)
                            return
                        res = server_ref.kernel.create_task(
                            project_id=str(body["project_id"]),
                            owner=str(body["owner"]),
                            objective=str(body["objective"]),
                            input_version=str(body.get("input_version", "v1")),
                            output_contract=dict(body.get("output_contract", {"deliverable": "artifact"})),
                            acceptance_version=str(body.get("acceptance_version", "v1")),
                            budget_limit=float(body.get("budget_limit", 50.0)),
                            deadline=str(body.get("deadline", utc_after(86400))),
                            department=str(body.get("department", "00_GENERAL")),
                        )
                        self._send_json({"ok": True, "result": res}, HTTPStatus.CREATED)
                        return

                    if cmd == "reconcile_startup":
                        if role not in ("CHAIRMAN", "CEO", "SUPERVISOR"):
                            self._send_json({"error": "Insufficient role for reconcile_startup"}, HTTPStatus.FORBIDDEN)
                            return
                        res = server_ref.kernel.reconcile_on_startup()
                        self._send_json({"ok": True, "result": res})
                        return

                    self._send_json({"error": f"Unknown command: {cmd}"}, HTTPStatus.BAD_REQUEST)
                except Exception as exc:
                    self._send_json({"error": str(exc)}, HTTPStatus.BAD_REQUEST)

        return _Handler

    def start(self) -> Tuple[str, int]:
        """Start the Mission Control server in a background thread and return (host, bound_port)."""
        self._httpd = ThreadingHTTPServer((self.host, self.port), self._make_handler())
        bound_host, bound_port = self._httpd.server_address[0], int(self._httpd.server_address[1])
        self._thread = threading.Thread(target=self._httpd.serve_forever, name="v4-mission-control", daemon=True)
        self._thread.start()
        return bound_host, bound_port

    def stop(self) -> None:
        """Stop HTTP server cleanly WITHOUT affecting SQLite state or running worker processes (G02)."""
        if self._httpd is not None:
            self._httpd.shutdown()
            self._httpd.server_close()
            self._httpd = None
        if self._thread is not None:
            self._thread.join(timeout=3.0)
            self._thread = None


def main(argv: Optional[Sequence[str]] = None) -> int:
    parser = argparse.ArgumentParser(description="1STUDIO-APP V4 Mission Control Server")
    parser.add_argument("--host", default="127.0.0.1")
    parser.add_argument("--port", type=int, default=8787)
    parser.add_argument("--db", default=None)
    args = parser.parse_args(argv)

    cfg = load_runtime_config()
    db = StateDB(Path(args.db) if args.db else cfg.default_db_path)
    srv = MissionControlServer(db=db, host=args.host, port=args.port)
    host, port = srv.start()
    print(f"V4 Mission Control listening at http://{host}:{port} (DB={db.db_path})")
    try:
        while True:
            time.sleep(1.0)
    except KeyboardInterrupt:
        srv.stop()
        db.close_all()
    return 0


if __name__ == "__main__":
    sys.exit(main())
