"""LLM-Independent Watchdog, Wake-Up Scheduler, and Process Supervisor (AGENT_46 Sentinel).

Implements V4 Master Section 10 & ADR-001:
- Completely deterministic and independent of any LLM/CLI process (R01, R02).
- Fail-closed DB outage guard: stops state-dependent actions during DB outage and
  recovers cleanly when DB returns (B12).
- Wakes READY tasks automatically when all CLIs are idle (B01), and stays idle with
  zero CLI/token invocations when no useful READY work exists (B14).
- Detects killed worker PIDs (B02), expired leases & resource reservations (B08),
  stalled processes with alive PIDs (B03), and log/token spam without real artifact
  evidence (B05), while protecting valid long builds with active external progress (B04).
- Escalates department READY backlogs lacking workers to the proper owner (B13).
- Includes ServiceSupervisor for automatic OS-level process restart on crash (B09, B10).
"""

from __future__ import annotations

import json
import subprocess
import threading
import time
from dataclasses import dataclass, field
from datetime import datetime
from typing import Any, Callable, Dict, List, Optional, Sequence

from .cli_adapters import terminate_process_tree
from .db import DatabaseUnavailableError, StateDB, new_id, parse_utc, utc_after, utc_now
from .kernel import (
    CompanyKernel,
    EmergencyStopActiveError,
    TaskAlreadyClaimedError,
    TaskContractError,
    is_os_process_alive,
)
from .resource_broker import ResourceBroker


@dataclass
class WatchdogPolicy:
    lease_ttl_s: int = 120
    stall_timeout_s: float = 300.0
    department_backlog_sla_s: float = 300.0
    handoff_ack_sla_s: float = 120.0
    poll_interval_s: float = 5.0


class MasterWatchdog:
    """Deterministic Watchdog & Wake-Up Engine backed by SQLite WAL StateDB."""

    def __init__(
        self,
        db: StateDB,
        kernel: Optional[CompanyKernel] = None,
        broker: Optional[ResourceBroker] = None,
        policy: Optional[WatchdogPolicy] = None,
        process_checker: Optional[Callable[[Optional[int], Optional[float]], bool]] = None,
        process_killer: Optional[Callable[[int], Dict[str, Any]]] = None,
    ):
        self.db = db
        self.broker = broker or ResourceBroker(db)
        self.kernel = kernel or CompanyKernel(db, broker=self.broker)
        self.policy = policy or WatchdogPolicy()
        self.process_checker = process_checker or is_os_process_alive
        self.process_killer = process_killer or terminate_process_tree
        self._stop_event = threading.Event()
        self._thread: Optional[threading.Thread] = None

    def run_cycle(
        self,
        dispatcher_fn: Optional[Callable[[Dict[str, Any], Dict[str, Any], str], Any]] = None,
        available_providers: Optional[Sequence[str]] = None,
        now_override: Optional[datetime] = None,
    ) -> Dict[str, Any]:
        """Run one full deterministic Watchdog & Wake-Up pass."""
        # 1. DB Outage Guard (B12): fail closed, execute ZERO blind actions!
        try:
            self.db.ping()
        except DatabaseUnavailableError as exc:
            return {
                "status": "DB_UNAVAILABLE",
                "error": str(exc),
                "dispatched": [],
                "llm_invocations": 0,
            }

        now_iso = now_override.strftime("%Y-%m-%dT%H:%M:%S.%fZ") if now_override else utc_now()
        now_dt = parse_utc(now_iso)

        # 2. Emergency stop check (G07)
        estop = self.db.query_one(
            "SELECT control_id, reason FROM emergency_controls WHERE active = 1 AND scope = 'GLOBAL' LIMIT 1"
        )
        if estop is not None:
            return {
                "status": "EMERGENCY_STOPPED",
                "control_id": estop["control_id"],
                "reason": estop["reason"],
                "dispatched": [],
                "llm_invocations": 0,
            }

        expired_leases: List[str] = []
        killed_detected: List[str] = []
        stalled_detected: List[Dict[str, Any]] = []
        protected_long_builds: List[str] = []
        backlog_incidents: List[str] = []
        dispatched: List[Dict[str, Any]] = []
        overdue_handoffs: List[str] = []
        skipped_emergency_stop: List[str] = []

        # 3 & 4 & 5. Inspect ACTIVE leases and running attempts
        active_rows = self.db.query_all(
            """
            SELECT l.lease_id, l.task_id, l.attempt_id, l.fencing_token, l.owner_pid,
                   l.process_start_time, l.expires_at,
                   a.status AS attempt_status, a.last_heartbeat_at, a.last_progress_at,
                   a.progress_evidence_ref, a.external_wait_deadline, a.log_lines_seen,
                   a.provider_id
            FROM leases l
            JOIN attempts a ON a.attempt_id = l.attempt_id
            WHERE l.status = 'ACTIVE'
            """
        )

        for row in active_rows:
            lease_id = str(row["lease_id"])
            task_id = str(row["task_id"])
            attempt_id = str(row["attempt_id"])
            pid = row["owner_pid"]

            # 3. Expired Lease Reclaim (B08)
            if parse_utc(row["expires_at"]) <= now_dt:
                if pid:
                    self.process_killer(int(pid))
                self._fail_attempt_and_recover(
                    lease_id=lease_id,
                    task_id=task_id,
                    attempt_id=attempt_id,
                    lease_final_status="EXPIRED",
                    attempt_final_status="TIMEOUT",
                    error_class="LEASE_EXPIRED",
                    incident_category="LEASE_EXPIRED",
                    summary=f"Lease {lease_id} expired at {row['expires_at']}",
                    details={"lease_id": lease_id, "pid": pid},
                    now_iso=now_iso,
                )
                expired_leases.append(lease_id)
                continue

            # 4. Dead / Killed Process Detection (B02)
            if pid is not None and not self.process_checker(int(pid), row["process_start_time"]):
                self._fail_attempt_and_recover(
                    lease_id=lease_id,
                    task_id=task_id,
                    attempt_id=attempt_id,
                    lease_final_status="REVOKED",
                    attempt_final_status="FAILED",
                    error_class="PROCESS_KILLED",
                    incident_category="PROCESS_KILLED",
                    summary=f"Worker process PID {pid} died unexpectedly during attempt {attempt_id}",
                    details={"lease_id": lease_id, "pid": pid, "provider_id": row["provider_id"]},
                    now_iso=now_iso,
                )
                killed_detected.append(attempt_id)
                continue

            # 5. Progress vs Stall & Log-Spam Detection (B03, B04, B05)
            if row["attempt_status"] == "RUNNING":
                ext_wait = row["external_wait_deadline"]
                if ext_wait and parse_utc(ext_wait) > now_dt:
                    # Valid long build with declared active external wait -> DO NOT KILL (B04)!
                    protected_long_builds.append(attempt_id)
                    continue

                last_prog_str = row["last_progress_at"] or row["last_heartbeat_at"]
                if last_prog_str:
                    idle_s = (now_dt - parse_utc(last_prog_str)).total_seconds()
                    if idle_s > self.policy.stall_timeout_s:
                        log_lines = int(row["log_lines_seen"] or 0)
                        log_spam = log_lines > 0 and not row["progress_evidence_ref"]
                        err_cls = "LOG_SPAM_WITHOUT_EVIDENCE" if log_spam else "PROGRESS_STALL"
                        if pid:
                            self.process_killer(int(pid))
                        self._fail_attempt_and_recover(
                            lease_id=lease_id,
                            task_id=task_id,
                            attempt_id=attempt_id,
                            lease_final_status="REVOKED",
                            attempt_final_status="STALLED",
                            error_class=err_cls,
                            incident_category="PROGRESS_STALL",
                            summary=(
                                f"Attempt {attempt_id} stalled ({idle_s:.1f}s without verified evidence; "
                                f"log_lines={log_lines}, log_spam={log_spam})"
                            ),
                            details={
                                "lease_id": lease_id,
                                "pid": pid,
                                "idle_seconds": round(idle_s, 2),
                                "log_lines_seen": log_lines,
                                "progress_evidence_ref": row["progress_evidence_ref"],
                                "log_spam_without_evidence": log_spam,
                            },
                            now_iso=now_iso,
                        )
                        stalled_detected.append(
                            {
                                "attempt_id": attempt_id,
                                "task_id": task_id,
                                "error_class": err_cls,
                                "log_spam_without_evidence": log_spam,
                            }
                        )

        # Reclaim expired resource reservations & promote satisfied dependencies
        reclaimed_res = self.broker.reclaim_expired_reservations()
        promoted_deps = self.kernel.resolve_ready_tasks()

        # Check overdue PENDING handoffs (C07)
        pending_hos = self.db.query_all(
            "SELECT * FROM handoffs WHERE status = 'PENDING' AND ack_deadline IS NOT NULL"
        )
        for ho in pending_hos:
            if parse_utc(ho["ack_deadline"]) <= now_dt:
                overdue_handoffs.append(str(ho["handoff_id"]))
                with self.db.transaction() as conn:
                    StateDB.enqueue_outbox(
                        conn,
                        topic="HandoffRetry",
                        payload={"handoff_id": ho["handoff_id"], "to_task_id": ho["to_task_id"]},
                        idempotency_key=f"HandoffRetry:{ho['handoff_id']}:{now_iso[:16]}",
                    )

        # 6. Wake-Up READY tasks & detect unstaffed department backlogs (B01, B13, B14)
        ready_tasks = self.db.query_all("SELECT * FROM tasks WHERE status = 'READY' ORDER BY created_at ASC")
        if not ready_tasks:
            return {
                "status": "IDLE",
                "expired_leases": expired_leases,
                "killed_detected": killed_detected,
                "stalled_detected": stalled_detected,
                "protected_long_builds": protected_long_builds,
                "reclaimed_reservations": reclaimed_res["reclaimed_reservation_ids"],
                "woken_waiting_resource": reclaimed_res["woken_task_ids"],
                "promoted_dependencies": promoted_deps,
                "overdue_handoffs": overdue_handoffs,
                "backlog_incidents": backlog_incidents,
                "dispatched": [],
                "llm_invocations": 0,
            }

        # Determine open circuit breakers from cli_providers table
        open_breakers = {
            str(r["provider_id"]).upper()
            for r in self.db.query_all("SELECT provider_id FROM cli_providers WHERE circuit_breaker_state = 'OPEN'")
        }

        for task in ready_tasks:
            tid = str(task["task_id"])

            # Skip tasks frozen by scoped emergency stop without crashing or starving other projects (DEFECT-05)
            if self.kernel.is_task_under_emergency_stop(task) is not None:
                skipped_emergency_stop.append(tid)
                continue

            allowed = [str(p).upper() for p in json.loads(task["allowed_cli_json"] or '["AGY","CODEX","CLAUDE"]')]
            if available_providers is not None:
                avail_set = {str(p).upper() for p in available_providers}
                candidates = [p for p in allowed if p in avail_set and p not in open_breakers]
            else:
                candidates = [p for p in allowed if p not in open_breakers]

            # Filter out any provider individually halted by PROVIDER:<id> emergency stop
            candidates = [p for p in candidates if self.kernel.is_task_under_emergency_stop(task, provider_id=p) is None]

            if not candidates or dispatcher_fn is None:
                # Department has READY backlog without an eligible worker (B13)
                wait_age = (now_dt - parse_utc(task["updated_at"])).total_seconds()
                if wait_age >= self.policy.department_backlog_sla_s:
                    inc_id = self._record_backlog_incident_if_needed(task, now_iso, wait_age)
                    if inc_id:
                        backlog_incidents.append(inc_id)
                continue

            # Acquire required resources if declared, then atomically bind to claimed attempt/token (DEFECT-04)
            req_resources = json.loads(task["required_resources_json"] or "[]")
            acquired_resv_ids: List[str] = []
            if req_resources:
                alloc = self.broker.acquire_resources(
                    task_id=tid,
                    requests=req_resources,
                    caller_scope_level="project",
                    caller_scope_target=str(task["project_id"]),
                    caller_env="development",
                    ttl_seconds=self.policy.lease_ttl_s,
                )
                if not alloc.granted:
                    continue
                acquired_resv_ids = [str(r["reservation_id"]) for r in alloc.reservations]

            provider_id = candidates[0]
            try:
                claim = self.kernel.claim_task(
                    task_id=tid,
                    provider_id=provider_id,
                    profile_id=str(task["owner"]),
                    workspace_path=f"WORKSPACES/{task['project_id']}/{tid}",
                    lease_ttl_seconds=self.policy.lease_ttl_s,
                )
            except (TaskAlreadyClaimedError, EmergencyStopActiveError, TaskContractError) as exc:
                # Roll back any pre-acquired reservations immediately so ZERO exclusive locks leak (DEFECT-04)
                for rid in acquired_resv_ids:
                    self.broker.release_reservations(reservation_id=rid, reason="claim_aborted_rollback")
                if isinstance(exc, EmergencyStopActiveError):
                    skipped_emergency_stop.append(tid)
                continue
            except Exception:
                for rid in acquired_resv_ids:
                    self.broker.release_reservations(reservation_id=rid, reason="claim_error_rollback")
                raise

            if acquired_resv_ids:
                self.broker.bind_reservations_to_attempt(
                    acquired_resv_ids, claim["attempt_id"], claim["fencing_token"]
                )

            dispatch_result = dispatcher_fn(task, claim, provider_id)
            dispatched.append(
                {
                    "task_id": tid,
                    "attempt_id": claim["attempt_id"],
                    "fencing_token": claim["fencing_token"],
                    "provider_id": provider_id,
                    "dispatch_result": dispatch_result,
                }
            )

        return {
            "status": "ACTIVE" if dispatched else "MONITORING",
            "expired_leases": expired_leases,
            "killed_detected": killed_detected,
            "stalled_detected": stalled_detected,
            "protected_long_builds": protected_long_builds,
            "reclaimed_reservations": reclaimed_res["reclaimed_reservation_ids"],
            "woken_waiting_resource": reclaimed_res["woken_task_ids"],
            "promoted_dependencies": promoted_deps,
            "overdue_handoffs": overdue_handoffs,
            "backlog_incidents": backlog_incidents,
            "skipped_emergency_stop": skipped_emergency_stop,
            "dispatched": dispatched,
            "llm_invocations": len(dispatched),
        }

    def _fail_attempt_and_recover(
        self,
        lease_id: str,
        task_id: str,
        attempt_id: str,
        lease_final_status: str,
        attempt_final_status: str,
        error_class: str,
        incident_category: str,
        summary: str,
        details: Dict[str, Any],
        now_iso: str,
    ) -> None:
        with self.db.transaction() as conn:
            conn.execute(
                "UPDATE leases SET status = ?, released_at = ? WHERE lease_id = ?",
                (lease_final_status, now_iso, lease_id),
            )
            conn.execute(
                "UPDATE attempts SET status = ?, finished_at = ?, error_class = ? WHERE attempt_id = ?",
                (attempt_final_status, now_iso, error_class, attempt_id),
            )
            conn.execute(
                """
                INSERT INTO incidents (
                    incident_id, severity, category, task_id, attempt_id,
                    summary, details_json, owner, status, created_at
                ) VALUES (?, 'P1', ?, ?, ?, ?, ?, 'AGENT_46', 'OPEN', ?)
                """,
                (new_id("INC"), incident_category, task_id, attempt_id, summary, json.dumps(details, sort_keys=True), now_iso),
            )
            task = conn.execute(
                "SELECT max_attempts, budget_spent, budget_limit FROM tasks WHERE task_id = ?", (task_id,)
            ).fetchone()
            att_count = int(
                conn.execute("SELECT COUNT(*) AS c FROM attempts WHERE task_id = ?", (task_id,)).fetchone()["c"]
            )
            can_retry = (
                task is not None
                and att_count < int(task["max_attempts"])
                and float(task["budget_spent"]) < float(task["budget_limit"])
            )
            new_state = "READY" if can_retry else "ESCALATED"
            next_act = "reassign_or_failover_attempt" if can_retry else "escalate_after_watchdog_recovery"
            conn.execute(
                """
                UPDATE tasks
                SET status = ?, reason = ?, next_action = ?, next_check_at = ?, updated_at = ?
                WHERE task_id = ?
                """,
                (new_state, summary, next_act, utc_after(30 if can_retry else 300), now_iso, task_id),
            )
            if can_retry:
                StateDB.enqueue_outbox(
                    conn,
                    topic="TaskReady",
                    payload={"task_id": task_id, "recovered_from_attempt": attempt_id, "error_class": error_class},
                    idempotency_key=f"TaskReady:{task_id}:watchdog:{attempt_id}",
                )
        self.broker.release_reservations(attempt_id=attempt_id, reason=f"watchdog:{error_class}")

    def _record_backlog_incident_if_needed(self, task: Dict[str, Any], now_iso: str, wait_age_s: float) -> Optional[str]:
        tid = str(task["task_id"])
        existing = self.db.query_one(
            "SELECT incident_id FROM incidents WHERE task_id = ? AND category = 'BACKLOG_NO_WORKER' AND status = 'OPEN'",
            (tid,),
        )
        if existing is not None:
            return None
        inc_id = new_id("INC")
        with self.db.transaction() as conn:
            conn.execute(
                """
                INSERT INTO incidents (
                    incident_id, severity, category, task_id, summary, details_json, owner, status, created_at
                ) VALUES (?, 'P2', 'BACKLOG_NO_WORKER', ?, ?, ?, ?, 'OPEN', ?)
                """,
                (
                    inc_id,
                    tid,
                    f"Department {task['department']} has READY task {tid} waiting {wait_age_s:.0f}s with no available worker",
                    json.dumps({"department": task["department"], "wait_seconds": round(wait_age_s, 1)}, sort_keys=True),
                    str(task["owner"]),
                    now_iso,
                ),
            )
        return inc_id

    def start_background(
        self,
        dispatcher_fn: Optional[Callable[[Dict[str, Any], Dict[str, Any], str], Any]] = None,
        available_providers: Optional[Sequence[str]] = None,
    ) -> None:
        """Start periodic watchdog loop on a background daemon thread."""
        self._stop_event.clear()

        def _loop() -> None:
            while not self._stop_event.is_set():
                self.run_cycle(dispatcher_fn=dispatcher_fn, available_providers=available_providers)
                self._stop_event.wait(self.policy.poll_interval_s)

        self._thread = threading.Thread(target=_loop, name="v4-master-watchdog", daemon=True)
        self._thread.start()

    def stop_background(self, timeout_s: float = 5.0) -> None:
        self._stop_event.set()
        if self._thread is not None:
            self._thread.join(timeout=timeout_s)
            self._thread = None


@dataclass
class ServiceSupervisor:
    """OS-level child service supervisor that auto-restarts crashed Kernel/Watchdog processes (B09, B10)."""

    service_name: str
    argv: List[str]
    cwd: Optional[str] = None
    max_restarts: int = 5
    restart_backoff_s: float = 0.2
    restart_count: int = 0
    pid_history: List[int] = field(default_factory=list)
    _proc: Optional[subprocess.Popen[str]] = field(default=None, repr=False)
    _stop_event: threading.Event = field(default_factory=threading.Event, repr=False)
    _monitor_thread: Optional[threading.Thread] = field(default=None, repr=False)
    _lock: threading.Lock = field(default_factory=threading.Lock, repr=False)

    def _reap_proc(self, proc: Optional[subprocess.Popen[str]]) -> None:
        if proc is None:
            return
        try:
            proc.wait(timeout=2.0)
        except subprocess.TimeoutExpired:
            terminate_process_tree(proc.pid, grace_seconds=0.5)
            try:
                proc.wait(timeout=2.0)
            except subprocess.TimeoutExpired:
                pass
        for stream in (proc.stdout, proc.stderr, proc.stdin):
            if stream is not None:
                try:
                    stream.close()
                except OSError:
                    pass

    def _spawn(self) -> int:
        proc = subprocess.Popen(
            self.argv,
            cwd=self.cwd,
            stdin=subprocess.DEVNULL,
            stdout=subprocess.DEVNULL,
            stderr=subprocess.DEVNULL,
            shell=False,
        )
        self._proc = proc
        self.pid_history.append(proc.pid)
        return proc.pid

    def start(self) -> int:
        self._stop_event.clear()
        with self._lock:
            pid = self._spawn()

        def _watch() -> None:
            while not self._stop_event.is_set():
                with self._lock:
                    proc = self._proc
                if proc is not None and proc.poll() is not None:
                    self._reap_proc(proc)
                    if self._stop_event.is_set():
                        break
                    if self.restart_count >= self.max_restarts:
                        break
                    time.sleep(self.restart_backoff_s)
                    if self._stop_event.is_set():
                        break
                    with self._lock:
                        self.restart_count += 1
                        self._spawn()
                self._stop_event.wait(0.1)

        self._monitor_thread = threading.Thread(target=_watch, name=f"supervisor-{self.service_name}", daemon=True)
        self._monitor_thread.start()
        return pid

    @property
    def current_pid(self) -> Optional[int]:
        with self._lock:
            return self._proc.pid if self._proc is not None and self._proc.poll() is None else None

    def kill_child_for_test(self) -> Optional[int]:
        """Simulate an unexpected crash (SIGKILL/terminate) of the supervised service."""
        with self._lock:
            proc = self._proc
            if proc is None:
                return None
            killed_pid = proc.pid
            terminate_process_tree(killed_pid, grace_seconds=0.5)
            return killed_pid

    def stop(self) -> None:
        self._stop_event.set()
        with self._lock:
            proc = self._proc
        if proc is not None:
            if proc.poll() is None:
                terminate_process_tree(proc.pid, grace_seconds=1.0)
            self._reap_proc(proc)
        if self._monitor_thread is not None:
            self._monitor_thread.join(timeout=3.0)
            self._monitor_thread = None
