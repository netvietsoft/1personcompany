"""1STUDIO-APP V4 Company Kernel — Durable State Machine, DAG, Lease/Fencing,
Artifact Audit/Publish Lifecycle, Effect Ledger, Outbox & Crash Reconciliation.

Implements ADR-001 (AGENT_45 Atlas / AGENT_48 Hermes / AGENT_21):
- Contract A: Clean separation of worker execution leases (released on SUBMITTED)
  from Kernel audit/publish authority (immutable SHA-256 + generation fencing +
  author != auditor + non-overrideable hard gates + INTERNAL vs PUBLIC scope).
- Contract B: Stable operation_intent_id across retries/failover + Effect Ledger
  (PENDING / SUCCEEDED / UNKNOWN / FAILED) blocking blind retries on UNKNOWN.
- Contract C: SQLite WAL authority, transactional outbox + consumer dedup,
  startup/crash reconciliation, and Emergency Stop.
"""

from __future__ import annotations

import hashlib
import json
import os
import socket
import sqlite3
from pathlib import Path
from typing import Any, Callable, Dict, List, Optional, Sequence, Tuple

try:
    import psutil  # type: ignore
except ImportError:  # pragma: no cover
    psutil = None

from .db import StateDB, V4RuntimeError, new_id, parse_utc, utc_after, utc_now
from .resource_broker import ResourceBroker, SecretScanner, UnauthorizedProductionWriteError


class TaskContractError(V4RuntimeError):
    """Raised when R03/R04 task contract invariants are violated."""


class DAGValidationError(V4RuntimeError):
    """Raised when task dependencies contain cycles or missing nodes (C01)."""


class TaskAlreadyClaimedError(V4RuntimeError):
    """Raised when an atomic claim fails because another worker owns the task (B06)."""


class StaleFencingTokenError(V4RuntimeError):
    """Raised when a stale, expired, or superseded attempt attempts a fenced action (B07)."""


class SelfApprovalError(V4RuntimeError):
    """Raised when an artifact author attempts to audit/approve their own artifact (D14)."""


class HardGateViolationError(V4RuntimeError):
    """Raised when audit attempts to PASS despite a failed hard gate (E01)."""


class ArtifactIntegrityError(V4RuntimeError):
    """Raised when an artifact file is missing, SHA-256 mismatched, or build-binding invalid (E02, E03)."""


class SecretLeakError(V4RuntimeError):
    """Raised when a submitted artifact contains unredacted secrets/PII (A12, E08)."""


class UnauthorizedPublishError(V4RuntimeError):
    """Raised when PUBLIC publish is requested without explicit valid approval (E07)."""


class ReconciliationRequiredError(V4RuntimeError):
    """Raised when an external action has UNKNOWN outcome and must be reconciled before retry (D12, R25)."""


class DuplicateEffectError(V4RuntimeError):
    """Raised when a concurrent attempt tries to invoke an already-PENDING external intent."""


class EmergencyStopActiveError(V4RuntimeError):
    """Raised when an emergency stop blocks new claims or side effects (G07)."""


TERMINAL_TASK_STATES = frozenset({"COMPLETED", "CANCELLED", "SUPERSEDED"})
FENCED_ATTEMPT_STATES = frozenset({"FENCED", "REVOKED", "QUARANTINED", "CANCELLED"})
SENSITIVE_EXTERNAL_ACTIONS = frozenset(
    {
        "ads_write",
        "store_publish",
        "production_deploy",
        "production_write",
        "billing_write",
        "billing_mutation",
    }
)
ACTION_REQUIRED_APPROVAL_SCOPES: Dict[str, Tuple[str, ...]] = {
    "ads_write": ("ADS_WRITE",),
    "store_publish": ("STORE_PUBLISH", "PUBLIC_PUBLISH"),
    "production_deploy": ("PRODUCTION_DEPLOY", "PRODUCTION_WRITE"),
    "production_write": ("PRODUCTION_WRITE", "PRODUCTION_DEPLOY"),
    "billing_write": ("BILLING_WRITE",),
    "billing_mutation": ("BILLING_WRITE",),
}


def compute_file_sha256(file_path: str | Path) -> str:
    """Compute hex SHA-256 digest of a file using streaming chunks."""
    path = Path(file_path)
    if not path.is_file():
        raise ArtifactIntegrityError(f"Artifact file does not exist: {path}")
    h = hashlib.sha256()
    with path.open("rb") as fh:
        while True:
            chunk = fh.read(65536)
            if not chunk:
                break
            h.update(chunk)
    return h.hexdigest()


def is_os_process_alive(pid: Optional[int], expected_start_time: Optional[float] = None) -> bool:
    """Verify OS process liveness with optional start-time guard against PID reuse."""
    if pid is None or pid <= 0:
        return False
    if psutil is not None:
        try:
            proc = psutil.Process(pid)
            if not proc.is_running() or proc.status() == psutil.STATUS_ZOMBIE:
                return False
            if expected_start_time is not None:
                if abs(proc.create_time() - expected_start_time) > 2.0:
                    return False
            return True
        except (psutil.NoSuchProcess, psutil.AccessDenied, psutil.ZombieProcess):
            return False
    # Fallback without psutil
    try:
        os.kill(pid, 0)
        return True
    except OSError:
        return False


class CompanyKernel:
    """Authoritative V4 Task/Workflow Kernel backed by SQLite WAL StateDB."""

    def __init__(
        self,
        db: StateDB,
        scanner: Optional[SecretScanner] = None,
        broker: Optional[ResourceBroker] = None,
        host_id: Optional[str] = None,
    ):
        self.db = db
        self.scanner = scanner or SecretScanner()
        self.broker = broker or ResourceBroker(db, scanner=self.scanner)
        self.host_id = host_id or socket.gethostname()

    # ------------------------------------------------------------------
    # Projects & Tasks (R03 / R04)
    # ------------------------------------------------------------------

    def create_project(
        self,
        name: str,
        objective: str,
        owner: str,
        budget_limit: float,
        project_id: Optional[str] = None,
        submission_id: Optional[str] = None,
        classification: str = "internal",
    ) -> Dict[str, Any]:
        self.db.ping()
        pid = project_id or new_id("PRJ")
        now = utc_now()
        with self.db.transaction() as conn:
            conn.execute(
                """
                INSERT INTO projects (
                    project_id, submission_id, name, objective, owner, status,
                    budget_limit, classification, created_at, updated_at
                ) VALUES (?, ?, ?, ?, ?, 'ACTIVE', ?, ?, ?, ?)
                """,
                (pid, submission_id, name, objective, owner, float(budget_limit), classification, now, now),
            )
        return self.get_project(pid)

    def get_project(self, project_id: str) -> Dict[str, Any]:
        row = self.db.query_one("SELECT * FROM projects WHERE project_id = ?", (project_id,))
        if row is None:
            raise V4RuntimeError(f"Project not found: {project_id}")
        return row

    @staticmethod
    def _validate_r04_fields(
        status: str, owner: str, reason: str, next_action: str, next_check_at: Optional[str]
    ) -> None:
        if not owner or not owner.strip():
            raise TaskContractError("R03/R04 violation: task owner is required")
        if not reason or not reason.strip():
            raise TaskContractError("R04 violation: task reason is required")
        if not next_action or not next_action.strip():
            raise TaskContractError("R04 violation: task next_action is required")
        if status not in TERMINAL_TASK_STATES and (not next_check_at or not next_check_at.strip()):
            raise TaskContractError(
                f"R04 violation: non-terminal task status '{status}' requires non-empty next_check_at"
            )

    def create_task(
        self,
        project_id: str,
        owner: str,
        objective: str,
        input_version: str,
        output_contract: Dict[str, Any],
        acceptance_version: str,
        budget_limit: float,
        deadline: str,
        status: str = "READY",
        reason: str = "Initial task creation",
        next_action: str = "claim_and_execute",
        next_check_at: Optional[str] = None,
        task_id: Optional[str] = None,
        department: str = "00_GENERAL",
        operation_intent_id: Optional[str] = None,
        required_resources: Optional[Sequence[Dict[str, Any]]] = None,
        allowed_cli: Optional[Sequence[str]] = None,
        classification: str = "internal",
        max_attempts: int = 3,
    ) -> Dict[str, Any]:
        """Create a task enforcing R03/R04 fields and stable operation_intent_id."""
        self.db.ping()
        if not objective or not objective.strip():
            raise TaskContractError("R03 violation: objective is required")
        if not input_version or not input_version.strip():
            raise TaskContractError("R03 violation: input_version is required")
        if not acceptance_version or not acceptance_version.strip():
            raise TaskContractError("R03 violation: acceptance_version is required")
        if not deadline or not deadline.strip():
            raise TaskContractError("R03 violation: deadline is required")
        if budget_limit <= 0:
            raise TaskContractError("R03 violation: budget_limit must be positive")
        if not isinstance(output_contract, dict) or not output_contract:
            raise TaskContractError("R03 violation: output_contract must be a non-empty dict")

        effective_next_check = next_check_at
        if status not in TERMINAL_TASK_STATES and effective_next_check is None:
            effective_next_check = utc_after(60)
        self._validate_r04_fields(status, owner, reason, next_action, effective_next_check)

        tid = task_id or new_id("TASK")
        intent_id = operation_intent_id or f"INTENT-{tid}-{new_id('OP').split('-')[1]}"
        now = utc_now()

        with self.db.transaction() as conn:
            conn.execute(
                """
                INSERT INTO tasks (
                    task_id, project_id, department, owner, objective, input_version,
                    output_contract_json, acceptance_version, budget_limit, budget_spent,
                    deadline, status, reason, next_action, next_check_at,
                    operation_intent_id, required_resources_json, allowed_cli_json,
                    classification, max_attempts, current_fencing_token,
                    created_at, updated_at
                ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 0.0, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?)
                """,
                (
                    tid,
                    project_id,
                    department,
                    owner.strip(),
                    objective.strip(),
                    input_version.strip(),
                    json.dumps(output_contract, sort_keys=True),
                    acceptance_version.strip(),
                    float(budget_limit),
                    deadline.strip(),
                    status,
                    reason.strip(),
                    next_action.strip(),
                    effective_next_check,
                    intent_id,
                    json.dumps(list(required_resources or []), sort_keys=True),
                    json.dumps(list(allowed_cli or ["AGY", "CODEX", "CLAUDE"])),
                    classification,
                    int(max_attempts),
                    now,
                    now,
                ),
            )
            if status == "READY":
                StateDB.enqueue_outbox(
                    conn,
                    topic="TaskReady",
                    payload={"task_id": tid, "project_id": project_id, "department": department},
                    idempotency_key=f"TaskReady:{tid}:created",
                )
        return self.get_task(tid)

    def get_task(self, task_id: str) -> Dict[str, Any]:
        row = self.db.query_one("SELECT * FROM tasks WHERE task_id = ?", (task_id,))
        if row is None:
            raise V4RuntimeError(f"Task not found: {task_id}")
        return row

    def transition_task(
        self,
        task_id: str,
        new_status: str,
        reason: str,
        next_action: str,
        next_check_at: Optional[str] = None,
        owner: Optional[str] = None,
        emit_topic: Optional[str] = None,
        idempotency_key: Optional[str] = None,
    ) -> Dict[str, Any]:
        """Transition task state while enforcing R04 metadata invariants."""
        self.db.ping()
        now = utc_now()
        with self.db.transaction() as conn:
            row = conn.execute("SELECT * FROM tasks WHERE task_id = ?", (task_id,)).fetchone()
            if row is None:
                raise V4RuntimeError(f"Task not found: {task_id}")
            eff_owner = owner if owner is not None else str(row["owner"])
            self._validate_r04_fields(new_status, eff_owner, reason, next_action, next_check_at)
            conn.execute(
                """
                UPDATE tasks
                SET status = ?, owner = ?, reason = ?, next_action = ?, next_check_at = ?, updated_at = ?
                WHERE task_id = ?
                """,
                (new_status, eff_owner.strip(), reason.strip(), next_action.strip(), next_check_at, now, task_id),
            )
            if emit_topic:
                idem = idempotency_key or f"{emit_topic}:{task_id}:{new_status}:{now}"
                StateDB.enqueue_outbox(
                    conn,
                    topic=emit_topic,
                    payload={"task_id": task_id, "status": new_status, "reason": reason},
                    idempotency_key=idem,
                )
        return self.get_task(task_id)

    # ------------------------------------------------------------------
    # DAG Validation & Independent Branch Resolution (C01, C02, R19)
    # ------------------------------------------------------------------

    def add_dependencies(self, edges: Sequence[Tuple[str, str, Optional[str]]]) -> None:
        """Atomically validate and add DAG edges (task_id, depends_on_task_id, required_artifact_kind).

        Rejects missing dependency nodes, self-loops, and cycles BEFORE committing (C01).
        """
        self.db.ping()
        now = utc_now()
        with self.db.transaction() as conn:
            existing_tasks = {
                str(r["task_id"]) for r in conn.execute("SELECT task_id FROM tasks").fetchall()
            }
            adj: Dict[str, List[str]] = {t: [] for t in existing_tasks}
            for r in conn.execute("SELECT task_id, depends_on_task_id FROM task_dependencies").fetchall():
                adj.setdefault(str(r["task_id"]), []).append(str(r["depends_on_task_id"]))

            for edge in edges:
                tid, dep_id = edge[0], edge[1]
                if tid not in existing_tasks:
                    raise DAGValidationError(f"Task '{tid}' does not exist")
                if dep_id not in existing_tasks:
                    raise DAGValidationError(f"Missing dependency task '{dep_id}' referenced by '{tid}'")
                if tid == dep_id:
                    raise DAGValidationError(f"Self-dependency cycle detected on task '{tid}'")
                adj[tid].append(dep_id)

            # 3-color DFS cycle detection across the entire resulting graph
            color: Dict[str, int] = {t: 0 for t in adj}  # 0=white, 1=gray, 2=black

            def dfs(node: str, stack: List[str]) -> None:
                color[node] = 1
                stack.append(node)
                for nxt in adj.get(node, []):
                    if color.get(nxt, 0) == 1:
                        cycle_start = stack.index(nxt)
                        cycle_path = " -> ".join(stack[cycle_start:] + [nxt])
                        raise DAGValidationError(f"Dependency cycle detected: {cycle_path}")
                    if color.get(nxt, 0) == 0:
                        dfs(nxt, stack)
                stack.pop()
                color[node] = 2

            for node in sorted(adj.keys()):
                if color[node] == 0:
                    dfs(node, [])

            # Commit validated edges and mark dependent tasks WAITING_DEPENDENCIES if upstream incomplete
            for edge in edges:
                tid, dep_id = edge[0], edge[1]
                req_kind = edge[2] if len(edge) > 2 else None
                conn.execute(
                    """
                    INSERT OR REPLACE INTO task_dependencies (task_id, depends_on_task_id, required_artifact_kind)
                    VALUES (?, ?, ?)
                    """,
                    (tid, dep_id, req_kind),
                )
                dep_row = conn.execute("SELECT status FROM tasks WHERE task_id = ?", (dep_id,)).fetchone()
                task_row = conn.execute("SELECT status FROM tasks WHERE task_id = ?", (tid,)).fetchone()
                if dep_row and dep_row["status"] != "COMPLETED" and task_row and task_row["status"] == "READY":
                    conn.execute(
                        """
                        UPDATE tasks
                        SET status = 'WAITING_DEPENDENCIES',
                            reason = ?,
                            next_action = 'wait_for_upstream_completion',
                            next_check_at = ?,
                            updated_at = ?
                        WHERE task_id = ?
                        """,
                        (f"Waiting on upstream dependency {dep_id}", utc_after(60), now, tid),
                    )

    def validate_dag(self, project_id: Optional[str] = None) -> Dict[str, Any]:
        """Validate DAG acyclicity, node existence, and return topological order + roots."""
        self.db.ping()
        if project_id:
            tasks = self.db.query_all("SELECT task_id FROM tasks WHERE project_id = ?", (project_id,))
        else:
            tasks = self.db.query_all("SELECT task_id FROM tasks")
        task_ids = {t["task_id"] for t in tasks}
        deps = self.db.query_all("SELECT task_id, depends_on_task_id FROM task_dependencies")
        in_degree: Dict[str, int] = {t: 0 for t in task_ids}
        dependents: Dict[str, List[str]] = {t: [] for t in task_ids}

        for d in deps:
            tid, dep_id = d["task_id"], d["depends_on_task_id"]
            if tid in task_ids:
                if dep_id not in task_ids:
                    raise DAGValidationError(f"Task '{tid}' depends on missing/external task '{dep_id}'")
                in_degree[tid] += 1
                dependents[dep_id].append(tid)

        queue = sorted([t for t, deg in in_degree.items() if deg == 0])
        roots = list(queue)
        topo: List[str] = []
        while queue:
            cur = queue.pop(0)
            topo.append(cur)
            for child in sorted(dependents[cur]):
                in_degree[child] -= 1
                if in_degree[child] == 0:
                    queue.append(child)
        if len(topo) != len(task_ids):
            raise DAGValidationError("DAG contains a cycle")
        return {"valid": True, "roots": roots, "topological_order": topo}

    def _dependencies_satisfied_in_txn(self, conn: sqlite3.Connection, task_id: str) -> Tuple[bool, List[str]]:
        """Verify all upstream tasks are COMPLETED and have required non-revoked artifact (C03)."""
        deps = conn.execute(
            "SELECT depends_on_task_id, required_artifact_kind FROM task_dependencies WHERE task_id = ?",
            (task_id,),
        ).fetchall()
        unmet: List[str] = []
        for dep in deps:
            up_id = str(dep["depends_on_task_id"])
            req_kind = dep["required_artifact_kind"]
            up = conn.execute("SELECT status, approved_artifact_id FROM tasks WHERE task_id = ?", (up_id,)).fetchone()
            if up is None or up["status"] != "COMPLETED":
                unmet.append(f"{up_id}:status={up['status'] if up else 'MISSING'}")
                continue
            if req_kind:
                art = conn.execute(
                    """
                    SELECT artifact_id FROM artifacts
                    WHERE task_id = ? AND kind = ? AND status IN ('APPROVED','PUBLISHED')
                    ORDER BY version DESC LIMIT 1
                    """,
                    (up_id, req_kind),
                ).fetchone()
                if art is None:
                    unmet.append(f"{up_id}:missing_artifact:{req_kind}")
            elif up["approved_artifact_id"]:
                art = conn.execute(
                    "SELECT status FROM artifacts WHERE artifact_id = ?",
                    (up["approved_artifact_id"],),
                ).fetchone()
                if art is None or art["status"] not in ("APPROVED", "PUBLISHED"):
                    unmet.append(f"{up_id}:artifact_not_approved")
        return len(unmet) == 0, unmet

    def resolve_ready_tasks(self, project_id: Optional[str] = None) -> List[str]:
        """Promote WAITING_DEPENDENCIES tasks whose upstreams are COMPLETED to READY (C02, R19)."""
        self.db.ping()
        now = utc_now()
        promoted: List[str] = []
        with self.db.transaction() as conn:
            if project_id:
                rows = conn.execute(
                    "SELECT task_id, project_id, department FROM tasks WHERE status = 'WAITING_DEPENDENCIES' AND project_id = ?",
                    (project_id,),
                ).fetchall()
            else:
                rows = conn.execute(
                    "SELECT task_id, project_id, department FROM tasks WHERE status = 'WAITING_DEPENDENCIES'"
                ).fetchall()
            for r in rows:
                tid = str(r["task_id"])
                if self._find_active_emergency_stop_in_txn(
                    conn, str(r["project_id"]), tid, department=str(r["department"])
                ) is not None:
                    continue
                ok, _ = self._dependencies_satisfied_in_txn(conn, tid)
                if ok:
                    conn.execute(
                        """
                        UPDATE tasks
                        SET status = 'READY',
                            reason = 'All upstream dependencies satisfied',
                            next_action = 'claim_and_execute',
                            next_check_at = ?,
                            updated_at = ?
                        WHERE task_id = ?
                        """,
                        (utc_after(30), now, tid),
                    )
                    StateDB.enqueue_outbox(
                        conn,
                        topic="TaskReady",
                        payload={"task_id": tid, "project_id": r["project_id"], "department": r["department"]},
                        idempotency_key=f"TaskReady:{tid}:deps_resolved",
                    )
                    promoted.append(tid)
        return promoted

    # ------------------------------------------------------------------
    # Emergency Stop Guard (G07)
    # ------------------------------------------------------------------

    def _matching_emergency_scopes(
        self,
        project_id: str,
        task_id: str,
        department: Optional[str] = None,
        provider_id: Optional[str] = None,
        resource_ids: Optional[Sequence[str]] = None,
    ) -> List[str]:
        scopes = ["GLOBAL", project_id, f"PROJECT:{project_id}", task_id, f"TASK:{task_id}"]
        if department:
            scopes.extend([department, f"DEPARTMENT:{department}"])
        if provider_id:
            p = provider_id.upper()
            scopes.extend([p, f"PROVIDER:{p}"])
        for rid in resource_ids or ():
            scopes.extend([rid, f"RESOURCE:{rid}"])
        return sorted(set(scopes))

    def _find_active_emergency_stop_in_txn(
        self,
        conn: sqlite3.Connection,
        project_id: str,
        task_id: str,
        department: Optional[str] = None,
        provider_id: Optional[str] = None,
        resource_ids: Optional[Sequence[str]] = None,
    ) -> Optional[sqlite3.Row]:
        scopes = self._matching_emergency_scopes(
            project_id, task_id, department=department, provider_id=provider_id, resource_ids=resource_ids
        )
        placeholders = ",".join("?" for _ in scopes)
        return conn.execute(
            f"""
            SELECT control_id, scope, reason FROM emergency_controls
            WHERE active = 1 AND scope IN ({placeholders})
            LIMIT 1
            """,
            tuple(scopes),
        ).fetchone()

    def _assert_no_emergency_stop_in_txn(
        self,
        conn: sqlite3.Connection,
        project_id: str,
        task_id: str,
        department: Optional[str] = None,
        provider_id: Optional[str] = None,
        resource_ids: Optional[Sequence[str]] = None,
    ) -> None:
        row = self._find_active_emergency_stop_in_txn(
            conn, project_id, task_id, department=department, provider_id=provider_id, resource_ids=resource_ids
        )
        if row is not None:
            raise EmergencyStopActiveError(
                f"Emergency stop '{row['control_id']}' active for scope '{row['scope']}': {row['reason']}"
            )

    def is_task_under_emergency_stop(
        self,
        task: Dict[str, Any],
        provider_id: Optional[str] = None,
    ) -> Optional[Dict[str, Any]]:
        """Public check whether a task (or its project/department/provider/resources) is halted by emergency stop."""
        req_res = [
            str(r["resource_id"])
            for r in json.loads(task.get("required_resources_json") or "[]")
            if isinstance(r, dict) and r.get("resource_id")
        ]
        with self.db.transaction() as conn:
            row = self._find_active_emergency_stop_in_txn(
                conn,
                str(task["project_id"]),
                str(task["task_id"]),
                department=str(task.get("department") or ""),
                provider_id=provider_id,
                resource_ids=req_res,
            )
            return dict(row) if row is not None else None

    def _revoke_scope_in_txn(
        self, conn: sqlite3.Connection, control_id: str, scope: str, reason: str, now: str
    ) -> Tuple[List[str], List[str]]:
        """Revoke active leases and flag pending effects matching an emergency stop scope."""
        revoked_leases: List[str] = []
        flagged_effects: List[str] = []
        raw_scope = scope.split(":", 1)[1] if ":" in scope else scope
        prefix = scope.split(":", 1)[0].upper() if ":" in scope else ""

        if scope == "GLOBAL":
            lease_rows = conn.execute("SELECT lease_id, task_id, attempt_id FROM leases WHERE status = 'ACTIVE'").fetchall()
        elif prefix == "PROVIDER":
            lease_rows = conn.execute(
                """
                SELECT l.lease_id, l.task_id, l.attempt_id
                FROM leases l JOIN attempts a ON a.attempt_id = l.attempt_id
                WHERE l.status = 'ACTIVE' AND upper(a.provider_id) = upper(?)
                """,
                (raw_scope,),
            ).fetchall()
        elif prefix == "RESOURCE":
            lease_rows = conn.execute(
                """
                SELECT DISTINCT l.lease_id, l.task_id, l.attempt_id
                FROM leases l
                JOIN resource_reservations rr ON rr.task_id = l.task_id AND rr.status = 'ACTIVE'
                WHERE l.status = 'ACTIVE' AND rr.resource_id = ?
                """,
                (raw_scope,),
            ).fetchall()
        else:
            lease_rows = conn.execute(
                """
                SELECT l.lease_id, l.task_id, l.attempt_id
                FROM leases l
                JOIN tasks t ON t.task_id = l.task_id
                JOIN attempts a ON a.attempt_id = l.attempt_id
                WHERE l.status = 'ACTIVE'
                  AND (t.project_id = ? OR t.task_id = ? OR t.department = ? OR upper(a.provider_id) = upper(?))
                """,
                (raw_scope, raw_scope, raw_scope, raw_scope),
            ).fetchall()

        for lr in lease_rows:
            conn.execute(
                "UPDATE leases SET status = 'REVOKED', released_at = ? WHERE lease_id = ?",
                (now, lr["lease_id"]),
            )
            conn.execute(
                "UPDATE attempts SET status = 'REVOKED', finished_at = ?, error_class = 'EMERGENCY_STOP' WHERE attempt_id = ?",
                (now, lr["attempt_id"]),
            )
            conn.execute(
                """
                UPDATE tasks
                SET status = 'BLOCKED', reason = ?, next_action = 'await_emergency_stop_clearance',
                    next_check_at = ?, updated_at = ?
                WHERE task_id = ?
                """,
                (f"Emergency stop ({control_id}): {reason}", utc_after(300), now, lr["task_id"]),
            )
            revoked_leases.append(str(lr["lease_id"]))

        if scope == "GLOBAL":
            eff_rows = conn.execute("SELECT operation_intent_id, task_id FROM effect_ledger WHERE status = 'PENDING'").fetchall()
        else:
            eff_rows = conn.execute(
                """
                SELECT e.operation_intent_id, e.task_id
                FROM effect_ledger e JOIN tasks t ON t.task_id = e.task_id
                WHERE e.status = 'PENDING' AND (t.project_id = ? OR t.task_id = ? OR t.department = ?)
                """,
                (raw_scope, raw_scope, raw_scope),
            ).fetchall()
        for er in eff_rows:
            conn.execute(
                "UPDATE effect_ledger SET status = 'UNKNOWN', error_detail = ?, updated_at = ? WHERE operation_intent_id = ?",
                (f"Interrupted by emergency stop {control_id}", now, er["operation_intent_id"]),
            )
            flagged_effects.append(str(er["operation_intent_id"]))

        return revoked_leases, flagged_effects

    def trigger_emergency_stop(self, scope: str, reason: str, triggered_by: str) -> Dict[str, Any]:
        """Halt new claims, revoke active leases/grants in scope, flag in-flight effects, log P0 incident (G07)."""
        self.db.ping()
        now = utc_now()
        control_id = new_id("ESTOP")
        incident_id = new_id("INC")

        with self.db.transaction() as conn:
            conn.execute(
                """
                INSERT INTO emergency_controls (control_id, scope, active, reason, triggered_by, triggered_at)
                VALUES (?, ?, 1, ?, ?, ?)
                """,
                (control_id, scope, reason, triggered_by, now),
            )
            revoked_leases, flagged_effects = self._revoke_scope_in_txn(conn, control_id, scope, reason, now)
            conn.execute(
                """
                INSERT INTO incidents (
                    incident_id, severity, category, summary, details_json, owner, status, created_at
                ) VALUES (?, 'P0', 'EMERGENCY_STOP', ?, ?, ?, 'OPEN', ?)
                """,
                (
                    incident_id,
                    f"Emergency stop activated for scope={scope}: {reason}",
                    json.dumps(
                        {
                            "control_id": control_id,
                            "triggered_by": triggered_by,
                            "revoked_leases": revoked_leases,
                            "flagged_effects": flagged_effects,
                        },
                        sort_keys=True,
                    ),
                    triggered_by,
                    now,
                ),
            )
            StateDB.enqueue_outbox(
                conn,
                topic="EmergencyStop",
                payload={"control_id": control_id, "scope": scope, "reason": reason},
                idempotency_key=f"EmergencyStop:{control_id}",
            )

        revoked_grants = self.broker.revoke_grants_for_scope(scope, f"emergency_stop:{control_id}")
        return {
            "control_id": control_id,
            "incident_id": incident_id,
            "revoked_leases": revoked_leases,
            "revoked_grants": revoked_grants,
            "flagged_effects": flagged_effects,
        }

    def clear_emergency_stop(self, control_id: str, cleared_by: str) -> None:
        self.db.ping()
        now = utc_now()
        with self.db.transaction() as conn:
            cur = conn.execute(
                "UPDATE emergency_controls SET active = 0, cleared_at = ? WHERE control_id = ?",
                (now, control_id),
            )
            if cur.rowcount == 0:
                raise V4RuntimeError(f"Emergency control not found: {control_id}")
            StateDB.enqueue_outbox(
                conn,
                topic="EmergencyStopCleared",
                payload={"control_id": control_id, "cleared_by": cleared_by},
                idempotency_key=f"EmergencyStopCleared:{control_id}:{now}",
            )

    # ------------------------------------------------------------------
    # Atomic Task Claim, Lease & Fencing (B06, B07, Contract A)
    # ------------------------------------------------------------------

    def claim_task(
        self,
        task_id: str,
        provider_id: str,
        profile_id: str,
        workspace_path: str,
        owner_pid: Optional[int] = None,
        process_start_time: Optional[float] = None,
        lease_ttl_seconds: int = 120,
    ) -> Dict[str, Any]:
        """Atomically claim a READY/QUEUED task with a monotonic fencing token and exclusive lease."""
        self.db.ping()
        now = utc_now()
        exp = utc_after(lease_ttl_seconds)

        with self.db.transaction() as conn:
            task = conn.execute("SELECT * FROM tasks WHERE task_id = ?", (task_id,)).fetchone()
            if task is None:
                raise V4RuntimeError(f"Task not found: {task_id}")
            req_res_ids = [
                str(r["resource_id"])
                for r in json.loads(task["required_resources_json"] or "[]")
                if isinstance(r, dict) and r.get("resource_id")
            ]
            self._assert_no_emergency_stop_in_txn(
                conn,
                str(task["project_id"]),
                task_id,
                department=str(task["department"]),
                provider_id=provider_id,
                resource_ids=req_res_ids,
            )

            if task["status"] not in ("READY", "QUEUED"):
                raise TaskAlreadyClaimedError(
                    f"Task '{task_id}' cannot be claimed in status '{task['status']}'"
                )

            deps_ok, unmet = self._dependencies_satisfied_in_txn(conn, task_id)
            if not deps_ok:
                raise TaskContractError(f"Task '{task_id}' has unmet dependencies: {unmet}")

            if float(task["budget_spent"]) >= float(task["budget_limit"]):
                conn.execute(
                    """
                    UPDATE tasks
                    SET status = 'WAITING_BUDGET', reason = 'Task budget exhausted',
                        next_action = 'request_budget_increase', next_check_at = ?, updated_at = ?
                    WHERE task_id = ?
                    """,
                    (utc_after(300), now, task_id),
                )
                raise TaskContractError(f"Task '{task_id}' budget exhausted")

            att_count = int(
                conn.execute("SELECT COUNT(*) AS c FROM attempts WHERE task_id = ?", (task_id,)).fetchone()["c"]
            )
            if att_count >= int(task["max_attempts"]):
                conn.execute(
                    """
                    UPDATE tasks
                    SET status = 'ESCALATED', reason = 'Max attempts reached',
                        next_action = 'escalate_to_cto_review', next_check_at = ?, updated_at = ?
                    WHERE task_id = ?
                    """,
                    (utc_after(300), now, task_id),
                )
                raise TaskContractError(f"Task '{task_id}' reached max_attempts={task['max_attempts']}")

            active_lease = conn.execute(
                "SELECT lease_id FROM leases WHERE task_id = ? AND status = 'ACTIVE'",
                (task_id,),
            ).fetchone()
            if active_lease is not None:
                raise TaskAlreadyClaimedError(f"Task '{task_id}' already has active lease {active_lease['lease_id']}")

            fencing_token = StateDB.next_fencing_token(conn)
            attempt_id = new_id("ATT")
            lease_id = new_id("LEASE")

            try:
                conn.execute(
                    """
                    INSERT INTO attempts (
                        attempt_id, task_id, provider_id, profile_id, workspace_path,
                        status, fencing_token, pid, host_id, process_start_time,
                        started_at, last_heartbeat_at, last_progress_at
                    ) VALUES (?, ?, ?, ?, ?, 'CLAIMED', ?, ?, ?, ?, ?, ?, ?)
                    """,
                    (
                        attempt_id,
                        task_id,
                        provider_id,
                        profile_id,
                        workspace_path,
                        fencing_token,
                        owner_pid,
                        self.host_id,
                        process_start_time,
                        now,
                        now,
                        now,
                    ),
                )
                conn.execute(
                    """
                    INSERT INTO leases (
                        lease_id, task_id, attempt_id, fencing_token, owner_pid,
                        host_id, process_start_time, acquired_at, heartbeat_at,
                        expires_at, status
                    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'ACTIVE')
                    """,
                    (
                        lease_id,
                        task_id,
                        attempt_id,
                        fencing_token,
                        owner_pid,
                        self.host_id,
                        process_start_time,
                        now,
                        now,
                        exp,
                    ),
                )
                conn.execute(
                    """
                    UPDATE tasks
                    SET status = 'CLAIMED',
                        current_fencing_token = ?,
                        reason = ?,
                        next_action = 'start_attempt_execution',
                        next_check_at = ?,
                        updated_at = ?
                    WHERE task_id = ?
                    """,
                    (fencing_token, f"Claimed by {provider_id}/{profile_id}", exp, now, task_id),
                )
                StateDB.enqueue_outbox(
                    conn,
                    topic="TaskClaimed",
                    payload={
                        "task_id": task_id,
                        "attempt_id": attempt_id,
                        "lease_id": lease_id,
                        "fencing_token": fencing_token,
                        "provider_id": provider_id,
                    },
                    idempotency_key=f"TaskClaimed:{attempt_id}",
                )
            except sqlite3.IntegrityError as exc:
                raise TaskAlreadyClaimedError(f"Concurrent claim conflict for task '{task_id}': {exc}") from exc

        return {
            "task_id": task_id,
            "attempt_id": attempt_id,
            "lease_id": lease_id,
            "fencing_token": fencing_token,
            "expires_at": exp,
            "operation_intent_id": str(task["operation_intent_id"]),
        }

    def _assert_fencing_in_txn(
        self,
        conn: sqlite3.Connection,
        task_id: str,
        attempt_id: str,
        fencing_token: int,
        require_active_lease: bool = True,
    ) -> Tuple[Dict[str, Any], Dict[str, Any]]:
        """Enforce monotonic fencing token + optional active execution lease (ADR-001 Contract A)."""
        task = conn.execute("SELECT * FROM tasks WHERE task_id = ?", (task_id,)).fetchone()
        if task is None:
            raise V4RuntimeError(f"Task not found: {task_id}")
        attempt = conn.execute("SELECT * FROM attempts WHERE attempt_id = ?", (attempt_id,)).fetchone()
        if attempt is None or attempt["task_id"] != task_id:
            raise StaleFencingTokenError(f"Attempt '{attempt_id}' does not belong to task '{task_id}'")
        if int(attempt["fencing_token"]) != int(fencing_token):
            raise StaleFencingTokenError(
                f"Fencing token mismatch for attempt '{attempt_id}': got {fencing_token}, expected {attempt['fencing_token']}"
            )
        if int(task["current_fencing_token"]) != int(fencing_token):
            raise StaleFencingTokenError(
                f"Stale fencing token {fencing_token} for task '{task_id}': current active token is {task['current_fencing_token']}"
            )
        if attempt["status"] in FENCED_ATTEMPT_STATES:
            raise StaleFencingTokenError(
                f"Attempt '{attempt_id}' is fenced/revoked (status={attempt['status']})"
            )

        if require_active_lease:
            lease = conn.execute(
                "SELECT * FROM leases WHERE attempt_id = ? AND fencing_token = ?",
                (attempt_id, fencing_token),
            ).fetchone()
            if lease is None or lease["status"] != "ACTIVE":
                raise StaleFencingTokenError(
                    f"Execution lease for attempt '{attempt_id}' is not ACTIVE "
                    f"(status={lease['status'] if lease else 'MISSING'})"
                )
            if parse_utc(lease["expires_at"]) <= parse_utc(utc_now()):
                raise StaleFencingTokenError(
                    f"Execution lease '{lease['lease_id']}' expired at {lease['expires_at']}"
                )
        return dict(task), dict(attempt)

    def assert_fencing(
        self, task_id: str, attempt_id: str, fencing_token: int, require_active_lease: bool = True
    ) -> bool:
        """Public fencing verification gate for workers, merge/write gateways, and tests (B07)."""
        self.db.ping()
        with self.db.transaction() as conn:
            self._assert_fencing_in_txn(conn, task_id, attempt_id, fencing_token, require_active_lease)
        return True

    def start_attempt(
        self,
        task_id: str,
        attempt_id: str,
        fencing_token: int,
        pid: Optional[int] = None,
        process_start_time: Optional[float] = None,
    ) -> Dict[str, Any]:
        """Transition CLAIMED -> RUNNING with PID binding under active fencing token."""
        self.db.ping()
        now = utc_now()
        with self.db.transaction() as conn:
            self._assert_fencing_in_txn(conn, task_id, attempt_id, fencing_token, require_active_lease=True)
            conn.execute(
                """
                UPDATE attempts
                SET status = 'RUNNING', pid = COALESCE(?, pid),
                    process_start_time = COALESCE(?, process_start_time),
                    last_heartbeat_at = ?, last_progress_at = ?
                WHERE attempt_id = ?
                """,
                (pid, process_start_time, now, now, attempt_id),
            )
            conn.execute(
                """
                UPDATE leases
                SET owner_pid = COALESCE(?, owner_pid),
                    process_start_time = COALESCE(?, process_start_time),
                    heartbeat_at = ?
                WHERE attempt_id = ? AND status = 'ACTIVE'
                """,
                (pid, process_start_time, now, attempt_id),
            )
            conn.execute(
                """
                UPDATE tasks
                SET status = 'RUNNING', reason = 'Worker CLI process running',
                    next_action = 'monitor_progress_evidence', next_check_at = ?, updated_at = ?
                WHERE task_id = ?
                """,
                (utc_after(60), now, task_id),
            )
        return self.db.query_one("SELECT * FROM attempts WHERE attempt_id = ?", (attempt_id,)) or {}

    def heartbeat_attempt(
        self,
        task_id: str,
        attempt_id: str,
        fencing_token: int,
        extend_ttl_seconds: int = 120,
        progress_evidence_ref: Optional[str] = None,
        external_wait_deadline: Optional[str] = None,
        log_lines_delta: int = 0,
    ) -> Dict[str, Any]:
        """Renew execution lease and record verified progress separately from log output (R08, B04, B05)."""
        self.db.ping()
        now = utc_now()
        new_exp = utc_after(extend_ttl_seconds)
        with self.db.transaction() as conn:
            _, attempt = self._assert_fencing_in_txn(
                conn, task_id, attempt_id, fencing_token, require_active_lease=True
            )
            conn.execute(
                "UPDATE leases SET heartbeat_at = ?, expires_at = ? WHERE attempt_id = ? AND status = 'ACTIVE'",
                (now, new_exp, attempt_id),
            )
            # CRITICAL (R08/B05): log_lines_delta NEVER advances last_progress_at!
            # Only a genuinely new progress_evidence_ref advances last_progress_at.
            new_progress_at = attempt["last_progress_at"]
            new_evidence_ref = attempt["progress_evidence_ref"]
            if progress_evidence_ref and progress_evidence_ref != attempt["progress_evidence_ref"]:
                new_progress_at = now
                new_evidence_ref = progress_evidence_ref

            new_ext_wait = external_wait_deadline if external_wait_deadline is not None else attempt["external_wait_deadline"]
            conn.execute(
                """
                UPDATE attempts
                SET last_heartbeat_at = ?,
                    last_progress_at = ?,
                    progress_evidence_ref = ?,
                    external_wait_deadline = ?,
                    log_lines_seen = log_lines_seen + ?
                WHERE attempt_id = ?
                """,
                (now, new_progress_at, new_evidence_ref, new_ext_wait, int(log_lines_delta), attempt_id),
            )
        return {
            "attempt_id": attempt_id,
            "lease_expires_at": new_exp,
            "last_heartbeat_at": now,
            "last_progress_at": new_progress_at,
            "progress_evidence_ref": new_evidence_ref,
        }

    def revoke_attempt_lease(
        self,
        task_id: str,
        attempt_id: str,
        reason: str,
        error_class: str = "REVOKED",
        requeue_if_allowed: bool = True,
    ) -> Dict[str, Any]:
        """Revoke/fence an attempt lease and transition task to READY or ESCALATED."""
        self.db.ping()
        now = utc_now()
        with self.db.transaction() as conn:
            task = conn.execute("SELECT * FROM tasks WHERE task_id = ?", (task_id,)).fetchone()
            if task is None:
                raise V4RuntimeError(f"Task not found: {task_id}")
            conn.execute(
                "UPDATE leases SET status = 'REVOKED', released_at = ? WHERE attempt_id = ? AND status = 'ACTIVE'",
                (now, attempt_id),
            )
            conn.execute(
                "UPDATE attempts SET status = 'FENCED', finished_at = ?, error_class = ? WHERE attempt_id = ?",
                (now, error_class, attempt_id),
            )
            att_count = int(
                conn.execute("SELECT COUNT(*) AS c FROM attempts WHERE task_id = ?", (task_id,)).fetchone()["c"]
            )
            can_retry = (
                requeue_if_allowed
                and att_count < int(task["max_attempts"])
                and float(task["budget_spent"]) < float(task["budget_limit"])
            )
            new_status = "READY" if can_retry else "ESCALATED"
            next_action = "retry_or_failover_claim" if can_retry else "escalate_failed_task"
            conn.execute(
                """
                UPDATE tasks
                SET status = ?, reason = ?, next_action = ?, next_check_at = ?, updated_at = ?
                WHERE task_id = ?
                """,
                (new_status, reason, next_action, utc_after(30 if can_retry else 300), now, task_id),
            )
            if can_retry:
                StateDB.enqueue_outbox(
                    conn,
                    topic="TaskReady",
                    payload={"task_id": task_id, "recovered_from_attempt": attempt_id, "reason": reason},
                    idempotency_key=f"TaskReady:{task_id}:recover:{attempt_id}",
                )
        self.broker.release_reservations(attempt_id=attempt_id, reason=f"attempt_revoked:{error_class}")
        return {"task_id": task_id, "attempt_id": attempt_id, "new_task_status": new_status}

    # ------------------------------------------------------------------
    # Artifact Submit, Independent Audit, Publish & Revocation (Contract A)
    # ------------------------------------------------------------------

    def submit_artifact(
        self,
        task_id: str,
        attempt_id: str,
        fencing_token: int,
        kind: str,
        file_path: str | Path,
        build_binding: Dict[str, Any],
        producer_id: str,
        classification: str = "internal",
        release_execution_lease: bool = True,
    ) -> Dict[str, Any]:
        """Submit immutable artifact under active fencing token and cleanly release execution lease (Contract A)."""
        self.db.ping()
        resolved_path = Path(file_path).resolve()
        sha256 = compute_file_sha256(resolved_path)
        secret_findings = self.scanner.scan_file(resolved_path)
        now = utc_now()
        artifact_id = new_id("ART")

        if secret_findings:
            with self.db.transaction() as conn:
                self._assert_fencing_in_txn(conn, task_id, attempt_id, fencing_token, require_active_lease=True)
                row = conn.execute(
                    "SELECT COALESCE(MAX(version), 0) AS max_v FROM artifacts WHERE task_id = ? AND kind = ?",
                    (task_id, kind),
                ).fetchone()
                next_version = int(row["max_v"]) + 1
                conn.execute(
                    """
                    INSERT INTO artifacts (
                        artifact_id, task_id, attempt_id, version, kind, file_path, sha256,
                        build_binding_json, classification, status, approval_scope,
                        fencing_token, producer_id, created_at, updated_at
                    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'QUARANTINED', 'INTERNAL', ?, ?, ?, ?)
                    """,
                    (
                        artifact_id,
                        task_id,
                        attempt_id,
                        next_version,
                        kind,
                        str(resolved_path),
                        sha256,
                        json.dumps(build_binding, sort_keys=True),
                        classification,
                        fencing_token,
                        producer_id,
                        now,
                        now,
                    ),
                )
                conn.execute(
                    """
                    INSERT INTO incidents (
                        incident_id, severity, category, task_id, attempt_id,
                        summary, details_json, owner, status, created_at
                    ) VALUES (?, 'P0', 'SECRET_LEAK', ?, ?, ?, ?, '39_SECURITY_COMPLIANCE', 'OPEN', ?)
                    """,
                    (
                        new_id("INC"),
                        task_id,
                        attempt_id,
                        f"Secret/PII leak detected in submitted artifact {artifact_id}",
                        json.dumps({"kinds": [f.kind for f in secret_findings]}, sort_keys=True),
                        now,
                    ),
                )
                conn.execute(
                    """
                    UPDATE tasks
                    SET status = 'BLOCKED', reason = 'Submitted artifact quarantined due to secret/PII leak',
                        next_action = 'security_clearance_and_remediation', next_check_at = ?, updated_at = ?
                    WHERE task_id = ?
                    """,
                    (utc_after(300), now, task_id),
                )
                conn.execute(
                    "UPDATE leases SET status = 'REVOKED', released_at = ? WHERE attempt_id = ? AND status = 'ACTIVE'",
                    (now, attempt_id),
                )
                conn.execute(
                    "UPDATE attempts SET status = 'QUARANTINED', finished_at = ?, error_class = 'SECRET_LEAK' WHERE attempt_id = ?",
                    (now, attempt_id),
                )
            raise SecretLeakError(
                f"Artifact '{artifact_id}' quarantined due to secret/PII patterns: {[f.kind for f in secret_findings]}"
            )

        with self.db.transaction() as conn:
            self._assert_fencing_in_txn(conn, task_id, attempt_id, fencing_token, require_active_lease=True)
            row = conn.execute(
                "SELECT COALESCE(MAX(version), 0) AS max_v FROM artifacts WHERE task_id = ? AND kind = ?",
                (task_id, kind),
            ).fetchone()
            next_version = int(row["max_v"]) + 1
            conn.execute(
                """
                INSERT INTO artifacts (
                    artifact_id, task_id, attempt_id, version, kind, file_path, sha256,
                    build_binding_json, classification, status, approval_scope,
                    fencing_token, producer_id, created_at, updated_at
                ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'SUBMITTED', 'INTERNAL', ?, ?, ?, ?)
                """,
                (
                    artifact_id,
                    task_id,
                    attempt_id,
                    next_version,
                    kind,
                    str(resolved_path),
                    sha256,
                    json.dumps(build_binding, sort_keys=True),
                    classification,
                    fencing_token,
                    producer_id,
                    now,
                    now,
                ),
            )
            conn.execute(
                """
                UPDATE attempts
                SET status = 'SUBMITTED', finished_at = ?, exit_code = COALESCE(exit_code, 0),
                    last_progress_at = ?, progress_evidence_ref = ?
                WHERE attempt_id = ?
                """,
                (now, now, f"{artifact_id}:v{next_version}", attempt_id),
            )
            if release_execution_lease:
                # ADR-001 Contract A: Clean lease release WITHOUT invalidating artifact for Audit/Publish!
                conn.execute(
                    "UPDATE leases SET status = 'RELEASED', released_at = ? WHERE attempt_id = ? AND status = 'ACTIVE'",
                    (now, attempt_id),
                )
            conn.execute(
                """
                UPDATE tasks
                SET status = 'SUBMITTED',
                    reason = ?,
                    next_action = 'run_independent_audit',
                    next_check_at = ?,
                    updated_at = ?
                WHERE task_id = ?
                """,
                (f"Artifact {artifact_id} v{next_version} submitted for audit", utc_after(60), now, task_id),
            )
            StateDB.enqueue_outbox(
                conn,
                topic="AuditRequested",
                payload={"task_id": task_id, "attempt_id": attempt_id, "artifact_id": artifact_id, "sha256": sha256},
                idempotency_key=f"AuditRequested:{artifact_id}",
            )

        if release_execution_lease:
            self.broker.release_reservations(attempt_id=attempt_id, reason="attempt_submitted")

        return self.db.query_one("SELECT * FROM artifacts WHERE artifact_id = ?", (artifact_id,)) or {}

    def record_audit_verdict(
        self,
        artifact_id: str,
        auditor_id: str,
        status: str,
        hard_gate_passed: bool,
        score: Optional[float] = None,
        findings: Optional[Sequence[Dict[str, Any]]] = None,
        expected_build_binding: Optional[Dict[str, Any]] = None,
    ) -> Dict[str, Any]:
        """Record independent audit verdict on a SUBMITTED artifact (works after CLI exits & releases lease!)."""
        self.db.ping()
        now = utc_now()
        verdict_id = new_id("VER")

        with self.db.transaction() as conn:
            art = conn.execute("SELECT * FROM artifacts WHERE artifact_id = ?", (artifact_id,)).fetchone()
            if art is None:
                raise ArtifactIntegrityError(f"Artifact not found: {artifact_id}")
            if art["status"] != "SUBMITTED":
                raise ArtifactIntegrityError(
                    f"Artifact '{artifact_id}' must be SUBMITTED for audit (current status={art['status']})"
                )

            task = conn.execute("SELECT * FROM tasks WHERE task_id = ?", (art["task_id"],)).fetchone()
            attempt = conn.execute("SELECT * FROM attempts WHERE attempt_id = ?", (art["attempt_id"],)).fetchone()
            if task is None or attempt is None:
                raise ArtifactIntegrityError("Artifact references missing task or attempt")

            # Generation / fencing check (NOT active execution lease — CLI may have cleanly exited!)
            if int(art["fencing_token"]) != int(task["current_fencing_token"]):
                raise StaleFencingTokenError(
                    f"Artifact '{artifact_id}' belongs to superseded fencing token {art['fencing_token']} "
                    f"(current={task['current_fencing_token']})"
                )
            if attempt["status"] in FENCED_ATTEMPT_STATES:
                raise StaleFencingTokenError(
                    f"Artifact '{artifact_id}' attempt '{attempt['attempt_id']}' was fenced/revoked"
                )

            # Tamper / SHA-256 verification on disk (E02)
            actual_sha = compute_file_sha256(art["file_path"])
            if actual_sha != art["sha256"]:
                raise ArtifactIntegrityError(
                    f"Artifact '{artifact_id}' SHA-256 mismatch: expected {art['sha256']}, actual {actual_sha}"
                )

            # Build binding check (E03)
            if expected_build_binding is not None:
                stored_binding = json.loads(art["build_binding_json"])
                for k, v in expected_build_binding.items():
                    if stored_binding.get(k) != v:
                        raise ArtifactIntegrityError(
                            f"Build binding mismatch for '{k}': artifact={stored_binding.get(k)} vs expected={v}"
                        )

            # Author != Auditor separation (D14, R10)
            author_id = str(art["producer_id"])
            if author_id.strip().lower() == auditor_id.strip().lower():
                raise SelfApprovalError(
                    f"Separation of duties violated: author '{author_id}' cannot audit own artifact '{artifact_id}'"
                )

            # Hard-gate non-overrideable invariant (E01, R11)
            if status == "PASS" and not hard_gate_passed:
                raise HardGateViolationError(
                    f"Hard gate FAIL cannot be overridden to PASS (score={score}) for artifact '{artifact_id}'"
                )

            conn.execute(
                """
                INSERT INTO audit_verdicts (
                    verdict_id, artifact_id, attempt_id, author_id, auditor_id,
                    status, hard_gate_passed, score, findings_json, created_at
                ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                """,
                (
                    verdict_id,
                    artifact_id,
                    art["attempt_id"],
                    author_id,
                    auditor_id,
                    status,
                    1 if hard_gate_passed else 0,
                    score,
                    json.dumps(list(findings or []), sort_keys=True),
                    now,
                ),
            )

            if status == "PASS":
                conn.execute(
                    "UPDATE artifacts SET status = 'APPROVED', approval_scope = 'INTERNAL', updated_at = ? WHERE artifact_id = ?",
                    (now, artifact_id),
                )
                conn.execute(
                    """
                    UPDATE tasks
                    SET status = 'APPROVED', approved_artifact_id = ?,
                        reason = ?, next_action = 'publish_approved_artifact',
                        next_check_at = ?, updated_at = ?
                    WHERE task_id = ?
                    """,
                    (artifact_id, f"Audit PASS ({verdict_id}) by {auditor_id}", utc_after(30), now, art["task_id"]),
                )
                StateDB.enqueue_outbox(
                    conn,
                    topic="ArtifactApproved",
                    payload={"task_id": art["task_id"], "artifact_id": artifact_id, "verdict_id": verdict_id},
                    idempotency_key=f"ArtifactApproved:{artifact_id}",
                )
            elif status == "FAIL":
                conn.execute(
                    "UPDATE artifacts SET status = 'REJECTED', updated_at = ? WHERE artifact_id = ?",
                    (now, artifact_id),
                )
                conn.execute(
                    """
                    UPDATE tasks
                    SET status = 'REWORK_REQUIRED',
                        reason = ?, next_action = 'create_rework_pack_and_retry',
                        next_check_at = ?, updated_at = ?
                    WHERE task_id = ?
                    """,
                    (f"Audit FAIL ({verdict_id}) by {auditor_id}", utc_after(30), now, art["task_id"]),
                )
                StateDB.enqueue_outbox(
                    conn,
                    topic="AuditFailed",
                    payload={"task_id": art["task_id"], "artifact_id": artifact_id, "verdict_id": verdict_id},
                    idempotency_key=f"AuditFailed:{verdict_id}",
                )
            else:
                # BLOCKED / NOT_RUN / NOT_EVALUATED preserved honestly — NEVER promoted to PASS
                conn.execute(
                    """
                    UPDATE tasks
                    SET status = 'BLOCKED',
                        reason = ?, next_action = 'resolve_audit_blocker_and_rerun',
                        next_check_at = ?, updated_at = ?
                    WHERE task_id = ?
                    """,
                    (f"Audit verdict {status} ({verdict_id}) by {auditor_id}", utc_after(120), now, art["task_id"]),
                )

        return self.db.query_one("SELECT * FROM audit_verdicts WHERE verdict_id = ?", (verdict_id,)) or {}

    def grant_approval(
        self, scope: str, target_ref: str, approved_by: str, ttl_seconds: int = 3600
    ) -> Dict[str, Any]:
        """Register an explicit approval record (e.g., PUBLIC_PUBLISH, PRODUCTION_WRITE, ADS_WRITE)."""
        self.db.ping()
        approval_id = new_id("APR")
        now = utc_now()
        exp = utc_after(ttl_seconds)
        with self.db.transaction() as conn:
            conn.execute(
                """
                INSERT INTO approvals (approval_id, scope, target_ref, approved_by, status, expires_at, created_at)
                VALUES (?, ?, ?, ?, 'APPROVED', ?, ?)
                """,
                (approval_id, scope, target_ref, approved_by, exp, now),
            )
        return self.db.query_one("SELECT * FROM approvals WHERE approval_id = ?", (approval_id,)) or {}

    def publish_artifact(
        self,
        artifact_id: str,
        publisher_id: str,
        approval_scope: str = "INTERNAL",
        approval_id: Optional[str] = None,
    ) -> Dict[str, Any]:
        """Publish an APPROVED artifact, create transactional handoffs, and unblock downstream tasks."""
        self.db.ping()
        now = utc_now()
        created_handoffs: List[str] = []
        unblocked_tasks: List[str] = []

        with self.db.transaction() as conn:
            art = conn.execute("SELECT * FROM artifacts WHERE artifact_id = ?", (artifact_id,)).fetchone()
            if art is None:
                raise ArtifactIntegrityError(f"Artifact not found: {artifact_id}")
            if art["status"] != "APPROVED":
                raise ArtifactIntegrityError(
                    f"Only APPROVED artifacts can be published (artifact={artifact_id}, status={art['status']})"
                )

            task = conn.execute("SELECT * FROM tasks WHERE task_id = ?", (art["task_id"],)).fetchone()
            if task is None:
                raise V4RuntimeError(f"Task not found for artifact {artifact_id}")
            self._assert_no_emergency_stop_in_txn(
                conn, str(task["project_id"]), str(task["task_id"]), department=str(task["department"])
            )

            # Generation fencing check (prevents stale/superseded publish!)
            if int(art["fencing_token"]) != int(task["current_fencing_token"]):
                raise StaleFencingTokenError(
                    f"Cannot publish stale artifact '{artifact_id}' (token={art['fencing_token']} != {task['current_fencing_token']})"
                )

            # Re-verify SHA-256 on disk at publish time
            actual_sha = compute_file_sha256(art["file_path"])
            if actual_sha != art["sha256"]:
                raise ArtifactIntegrityError(f"Artifact '{artifact_id}' tampered before publish")

            if approval_scope == "PUBLIC":
                self._assert_valid_public_approval_in_txn(
                    conn,
                    approval_id=approval_id,
                    artifact_id=artifact_id,
                    task_id=str(art["task_id"]),
                    project_id=str(task["project_id"]),
                    now=now,
                )

            conn.execute(
                "UPDATE artifacts SET status = 'PUBLISHED', approval_scope = ?, updated_at = ? WHERE artifact_id = ?",
                (approval_scope, now, artifact_id),
            )
            conn.execute(
                """
                UPDATE tasks
                SET status = 'COMPLETED', approved_artifact_id = ?,
                    reason = ?, next_action = 'none', next_check_at = NULL, updated_at = ?
                WHERE task_id = ?
                """,
                (artifact_id, f"Published by {publisher_id} (scope={approval_scope})", now, art["task_id"]),
            )
            StateDB.enqueue_outbox(
                conn,
                topic="ArtifactPublished",
                payload={
                    "task_id": art["task_id"],
                    "artifact_id": artifact_id,
                    "version": art["version"],
                    "sha256": art["sha256"],
                    "approval_scope": approval_scope,
                    "publisher_id": publisher_id,
                },
                idempotency_key=f"ArtifactPublished:{artifact_id}",
            )

            # Create transactional handoffs to all direct downstream dependent tasks
            downstream = conn.execute(
                "SELECT task_id FROM task_dependencies WHERE depends_on_task_id = ?",
                (art["task_id"],),
            ).fetchall()
            for ds in downstream:
                to_tid = str(ds["task_id"])
                ho_id = new_id("HO")
                ho_key = f"{art['task_id']}:{artifact_id}:v{art['version']}:{to_tid}"
                conn.execute(
                    """
                    INSERT OR IGNORE INTO handoffs (
                        handoff_id, idempotency_key, from_task_id, to_task_id,
                        artifact_id, artifact_sha256, status, ack_deadline, created_at, updated_at
                    ) VALUES (?, ?, ?, ?, ?, ?, 'PENDING', ?, ?, ?)
                    """,
                    (ho_id, ho_key, art["task_id"], to_tid, artifact_id, art["sha256"], utc_after(120), now, now),
                )
                real_ho = conn.execute("SELECT handoff_id FROM handoffs WHERE idempotency_key = ?", (ho_key,)).fetchone()
                actual_ho_id = str(real_ho["handoff_id"]) if real_ho else ho_id
                created_handoffs.append(actual_ho_id)

                StateDB.enqueue_outbox(
                    conn,
                    topic="HandoffDelivered",
                    payload={
                        "handoff_id": actual_ho_id,
                        "from_task_id": art["task_id"],
                        "to_task_id": to_tid,
                        "artifact_id": artifact_id,
                        "artifact_sha256": art["sha256"],
                    },
                    idempotency_key=f"HandoffDelivered:{ho_key}",
                )

                # Promote downstream task if ALL its dependencies are now satisfied
                ds_task = conn.execute("SELECT status, project_id, department FROM tasks WHERE task_id = ?", (to_tid,)).fetchone()
                if ds_task and ds_task["status"] == "WAITING_DEPENDENCIES":
                    ok, _ = self._dependencies_satisfied_in_txn(conn, to_tid)
                    if ok:
                        conn.execute(
                            """
                            UPDATE tasks
                            SET status = 'READY',
                                reason = ?, next_action = 'ack_handoff_and_execute',
                                next_check_at = ?, updated_at = ?
                            WHERE task_id = ?
                            """,
                            (f"Upstream {art['task_id']} published {artifact_id}", utc_after(30), now, to_tid),
                        )
                        StateDB.enqueue_outbox(
                            conn,
                            topic="TaskReady",
                            payload={"task_id": to_tid, "project_id": ds_task["project_id"], "department": ds_task["department"]},
                            idempotency_key=f"TaskReady:{to_tid}:from:{artifact_id}",
                        )
                        unblocked_tasks.append(to_tid)

        return {
            "artifact_id": artifact_id,
            "status": "PUBLISHED",
            "approval_scope": approval_scope,
            "handoff_ids": created_handoffs,
            "unblocked_task_ids": unblocked_tasks,
        }

    def _assert_valid_public_approval_in_txn(
        self,
        conn: sqlite3.Connection,
        approval_id: Optional[str],
        artifact_id: str,
        task_id: str,
        project_id: str,
        now: str,
    ) -> sqlite3.Row:
        """Strictly validate non-expired, exact-target PUBLIC_PUBLISH approval (no wildcard '*' — DEFECT-01)."""
        apr = conn.execute("SELECT * FROM approvals WHERE approval_id = ?", (approval_id or "",)).fetchone()
        allowed_targets = (artifact_id, task_id, project_id)
        valid = (
            apr is not None
            and apr["status"] == "APPROVED"
            and apr["scope"] == "PUBLIC_PUBLISH"
            and apr["target_ref"] in allowed_targets
            and bool(apr["expires_at"])
            and parse_utc(apr["expires_at"]) > parse_utc(now)
        )
        if not valid:
            raise UnauthorizedPublishError(
                f"PUBLIC publish/promotion of '{artifact_id}' blocked: valid, non-expired PUBLIC_PUBLISH approval "
                f"matching target {allowed_targets} required"
            )
        return apr

    def promote_artifact_to_public(
        self,
        artifact_id: str,
        publisher_id: str,
        approval_id: Optional[str],
    ) -> Dict[str, Any]:
        """Atomically promote an APPROVED/INTERNAL-PUBLISHED artifact to PUBLIC scope (DEFECT-01)."""
        self.db.ping()
        now = utc_now()
        with self.db.transaction() as conn:
            art = conn.execute("SELECT * FROM artifacts WHERE artifact_id = ?", (artifact_id,)).fetchone()
            if art is None:
                raise ArtifactIntegrityError(f"Artifact not found: {artifact_id}")
            if art["status"] not in ("APPROVED", "PUBLISHED"):
                raise ArtifactIntegrityError(
                    f"Artifact '{artifact_id}' cannot be promoted in status '{art['status']}'"
                )
            task = conn.execute("SELECT * FROM tasks WHERE task_id = ?", (art["task_id"],)).fetchone()
            if task is None:
                raise V4RuntimeError(f"Task not found for artifact {artifact_id}")

            self._assert_no_emergency_stop_in_txn(
                conn, str(task["project_id"]), str(task["task_id"]), department=str(task["department"])
            )
            if int(art["fencing_token"]) != int(task["current_fencing_token"]):
                raise StaleFencingTokenError(
                    f"Cannot promote stale artifact '{artifact_id}' (token={art['fencing_token']} != {task['current_fencing_token']})"
                )
            actual_sha = compute_file_sha256(art["file_path"])
            if actual_sha != art["sha256"]:
                raise ArtifactIntegrityError(f"Artifact '{artifact_id}' SHA-256 mismatch before PUBLIC promotion")

            verdict = conn.execute(
                """
                SELECT verdict_id FROM audit_verdicts
                WHERE artifact_id = ? AND status = 'PASS' AND hard_gate_passed = 1
                LIMIT 1
                """,
                (artifact_id,),
            ).fetchone()
            if verdict is None:
                raise ArtifactIntegrityError(
                    f"Artifact '{artifact_id}' lacks PASS audit verdict with hard_gate_passed=1"
                )

            apr = self._assert_valid_public_approval_in_txn(
                conn,
                approval_id=approval_id,
                artifact_id=artifact_id,
                task_id=str(art["task_id"]),
                project_id=str(task["project_id"]),
                now=now,
            )

            conn.execute(
                "UPDATE artifacts SET status = 'PUBLISHED', approval_scope = 'PUBLIC', updated_at = ? WHERE artifact_id = ?",
                (now, artifact_id),
            )
            StateDB.enqueue_outbox(
                conn,
                topic="ArtifactPromotedPublic",
                payload={
                    "artifact_id": artifact_id,
                    "task_id": art["task_id"],
                    "project_id": task["project_id"],
                    "approval_id": apr["approval_id"],
                    "publisher_id": publisher_id,
                    "sha256": actual_sha,
                },
                idempotency_key=f"ArtifactPromotedPublic:{artifact_id}:{apr['approval_id']}",
            )
        return {
            "artifact_id": artifact_id,
            "status": "PUBLISHED",
            "approval_scope": "PUBLIC",
            "approval_id": approval_id,
        }

    def revoke_artifact(self, artifact_id: str, reason: str, revoked_by: str) -> Dict[str, Any]:
        """Revoke an artifact and flag impacted downstream handoffs/tasks (C08)."""
        self.db.ping()
        now = utc_now()
        impacted: List[str] = []
        with self.db.transaction() as conn:
            art = conn.execute("SELECT * FROM artifacts WHERE artifact_id = ?", (artifact_id,)).fetchone()
            if art is None:
                raise ArtifactIntegrityError(f"Artifact not found: {artifact_id}")
            conn.execute(
                "UPDATE artifacts SET status = 'REVOKED', updated_at = ? WHERE artifact_id = ?",
                (now, artifact_id),
            )
            hos = conn.execute(
                "SELECT handoff_id, to_task_id FROM handoffs WHERE artifact_id = ?",
                (artifact_id,),
            ).fetchall()
            for ho in hos:
                conn.execute(
                    "UPDATE handoffs SET status = 'INVALIDATED', updated_at = ? WHERE handoff_id = ?",
                    (now, ho["handoff_id"]),
                )
                to_tid = str(ho["to_task_id"])
                impacted.append(to_tid)
                conn.execute(
                    """
                    UPDATE tasks
                    SET status = 'BLOCKED',
                        reason = ?, next_action = 'revalidate_after_upstream_revocation',
                        next_check_at = ?, updated_at = ?
                    WHERE task_id = ?
                    """,
                    (f"Upstream artifact {artifact_id} revoked by {revoked_by}: {reason}", utc_after(60), now, to_tid),
                )
            StateDB.enqueue_outbox(
                conn,
                topic="ArtifactRevoked",
                payload={"artifact_id": artifact_id, "impacted_tasks": impacted, "reason": reason},
                idempotency_key=f"ArtifactRevoked:{artifact_id}",
            )
        return {"artifact_id": artifact_id, "impacted_tasks": impacted}

    # ------------------------------------------------------------------
    # Stable operation_intent_id + Effect Ledger (ADR-001 Contract B)
    # ------------------------------------------------------------------

    def execute_external_action(
        self,
        task_id: str,
        attempt_id: str,
        fencing_token: int,
        action_type: str,
        target_environment: str,
        payload: Dict[str, Any],
        executor_fn: Callable[[str, Dict[str, Any]], str],
        approval_id: Optional[str] = None,
    ) -> Dict[str, Any]:
        """Execute an irreversible external action guarded by fencing, approvals, and stable operation_intent_id."""
        self.db.ping()
        now = utc_now()
        payload_hash = hashlib.sha256(json.dumps(payload, sort_keys=True).encode("utf-8")).hexdigest()

        with self.db.transaction() as conn:
            task, _ = self._assert_fencing_in_txn(conn, task_id, attempt_id, fencing_token, require_active_lease=True)
            self._assert_no_emergency_stop_in_txn(
                conn, str(task["project_id"]), task_id, department=str(task["department"])
            )

            act_lower = action_type.lower()
            env_lower = target_environment.lower()
            if env_lower == "production" or act_lower in SENSITIVE_EXTERNAL_ACTIONS:
                required_scopes = ACTION_REQUIRED_APPROVAL_SCOPES.get(
                    act_lower, ("PRODUCTION_WRITE", "PRODUCTION_DEPLOY")
                )
                allowed_targets = (task_id, str(task["project_id"]), str(task["operation_intent_id"]))
                apr = None
                if approval_id:
                    apr = conn.execute("SELECT * FROM approvals WHERE approval_id = ?", (approval_id,)).fetchone()
                valid = (
                    apr is not None
                    and apr["status"] == "APPROVED"
                    and apr["scope"] in required_scopes
                    and apr["target_ref"] in allowed_targets
                    and bool(apr["expires_at"])
                    and parse_utc(apr["expires_at"]) > parse_utc(now)
                )
                if not valid:
                    raise UnauthorizedProductionWriteError(
                        f"External action '{action_type}' on '{target_environment}' denied: "
                        f"requires non-expired approval in scopes {required_scopes} matching target {allowed_targets}"
                    )

            intent_id = str(task["operation_intent_id"])
            existing = conn.execute(
                "SELECT * FROM effect_ledger WHERE operation_intent_id = ?", (intent_id,)
            ).fetchone()

            if existing is not None:
                st = existing["status"]
                if st == "SUCCEEDED":
                    return {
                        "operation_intent_id": intent_id,
                        "status": "SUCCEEDED",
                        "external_id": existing["external_id"],
                        "deduplicated": True,
                    }
                if st == "UNKNOWN":
                    conn.execute(
                        """
                        UPDATE tasks
                        SET status = 'NEEDS_RECONCILIATION',
                            reason = ?, next_action = 'reconcile_external_effect_before_retry',
                            next_check_at = ?, updated_at = ?
                        WHERE task_id = ?
                        """,
                        (f"External intent {intent_id} has UNKNOWN status", utc_after(120), now, task_id),
                    )
                    raise ReconciliationRequiredError(
                        f"Intent '{intent_id}' is UNKNOWN and MUST be reconciled before retry (ADR-001 Contract B)"
                    )
                if st == "PENDING":
                    if int(existing["fencing_token"]) != int(fencing_token):
                        raise DuplicateEffectError(
                            f"Intent '{intent_id}' is already PENDING under token {existing['fencing_token']}"
                        )
                    raise ReconciliationRequiredError(
                        f"Intent '{intent_id}' is already PENDING; reconcile before retrying"
                    )
                # st == 'FAILED' -> safe to retry under the EXACT SAME operation_intent_id!
                conn.execute(
                    """
                    UPDATE effect_ledger
                    SET attempt_id = ?, fencing_token = ?, status = 'PENDING',
                        payload_hash = ?, error_detail = NULL, updated_at = ?
                    WHERE operation_intent_id = ?
                    """,
                    (attempt_id, fencing_token, payload_hash, now, intent_id),
                )
            else:
                conn.execute(
                    """
                    INSERT INTO effect_ledger (
                        operation_intent_id, task_id, attempt_id, fencing_token,
                        action_type, target_environment, status, payload_hash, created_at, updated_at
                    ) VALUES (?, ?, ?, ?, ?, ?, 'PENDING', ?, ?, ?)
                    """,
                    (intent_id, task_id, attempt_id, fencing_token, action_type, target_environment, payload_hash, now, now),
                )

        # Invoke external system OUTSIDE SQLite transaction (never hold DB lock during I/O!)
        try:
            external_id = executor_fn(intent_id, payload)
        except (TimeoutError, ConnectionError) as exc:
            err_now = utc_now()
            with self.db.transaction() as conn:
                conn.execute(
                    "UPDATE effect_ledger SET status = 'UNKNOWN', error_detail = ?, updated_at = ? WHERE operation_intent_id = ?",
                    (str(exc), err_now, intent_id),
                )
                conn.execute(
                    """
                    UPDATE tasks
                    SET status = 'NEEDS_RECONCILIATION',
                        reason = ?, next_action = 'reconcile_external_effect_before_retry',
                        next_check_at = ?, updated_at = ?
                    WHERE task_id = ?
                    """,
                    (f"External action timeout ({intent_id}): {exc}", utc_after(120), err_now, task_id),
                )
            raise ReconciliationRequiredError(
                f"External action '{intent_id}' timed out with UNKNOWN outcome: {exc}"
            ) from exc
        except Exception as exc:
            err_now = utc_now()
            with self.db.transaction() as conn:
                conn.execute(
                    "UPDATE effect_ledger SET status = 'FAILED', error_detail = ?, updated_at = ? WHERE operation_intent_id = ?",
                    (str(exc), err_now, intent_id),
                )
            raise

        done_now = utc_now()
        with self.db.transaction() as conn:
            conn.execute(
                "UPDATE effect_ledger SET status = 'SUCCEEDED', external_id = ?, updated_at = ? WHERE operation_intent_id = ?",
                (str(external_id), done_now, intent_id),
            )
        return {
            "operation_intent_id": intent_id,
            "status": "SUCCEEDED",
            "external_id": str(external_id),
            "deduplicated": False,
        }

    def reconcile_effect(
        self, operation_intent_id: str, verified_status: str, external_id: Optional[str] = None, note: str = ""
    ) -> Dict[str, Any]:
        """Reconcile an UNKNOWN external intent to SUCCEEDED or FAILED after checking external truth."""
        if verified_status not in ("SUCCEEDED", "FAILED"):
            raise V4RuntimeError("verified_status must be 'SUCCEEDED' or 'FAILED'")
        self.db.ping()
        now = utc_now()
        with self.db.transaction() as conn:
            row = conn.execute(
                "SELECT * FROM effect_ledger WHERE operation_intent_id = ?", (operation_intent_id,)
            ).fetchone()
            if row is None:
                raise V4RuntimeError(f"Effect intent not found: {operation_intent_id}")
            conn.execute(
                """
                UPDATE effect_ledger
                SET status = ?, external_id = COALESCE(?, external_id),
                    error_detail = ?, updated_at = ?, reconciled_at = ?
                WHERE operation_intent_id = ?
                """,
                (verified_status, external_id, note or row["error_detail"], now, now, operation_intent_id),
            )
            task = conn.execute("SELECT status FROM tasks WHERE task_id = ?", (row["task_id"],)).fetchone()
            if task and task["status"] == "NEEDS_RECONCILIATION":
                next_status = "READY" if verified_status == "FAILED" else "RUNNING"
                next_act = "retry_reconciled_intent" if verified_status == "FAILED" else "continue_after_verified_effect"
                conn.execute(
                    """
                    UPDATE tasks
                    SET status = ?, reason = ?, next_action = ?, next_check_at = ?, updated_at = ?
                    WHERE task_id = ?
                    """,
                    (next_status, f"Reconciled intent {operation_intent_id} -> {verified_status}", next_act, utc_after(30), now, row["task_id"]),
                )
        return self.db.query_one("SELECT * FROM effect_ledger WHERE operation_intent_id = ?", (operation_intent_id,)) or {}

    # ------------------------------------------------------------------
    # Handoffs & Transactional Outbox + Consumer Dedup (C04-C07)
    # ------------------------------------------------------------------

    def ack_handoff(self, handoff_id: str) -> Dict[str, Any]:
        """Record idempotent delivery ACK on a handoff."""
        self.db.ping()
        now = utc_now()
        with self.db.transaction() as conn:
            ho = conn.execute("SELECT * FROM handoffs WHERE handoff_id = ?", (handoff_id,)).fetchone()
            if ho is None:
                raise V4RuntimeError(f"Handoff not found: {handoff_id}")
            if ho["status"] in ("PENDING", "DELIVERED"):
                conn.execute(
                    "UPDATE handoffs SET status = 'ACKED', updated_at = ? WHERE handoff_id = ?",
                    (now, handoff_id),
                )
        return self.db.query_one("SELECT * FROM handoffs WHERE handoff_id = ?", (handoff_id,)) or {}

    def validate_handoff_input(self, handoff_id: str) -> Dict[str, Any]:
        """Validate handoff artifact SHA-256 before consumer runs; reject corrupted input (C06)."""
        self.db.ping()
        now = utc_now()
        with self.db.transaction() as conn:
            ho = conn.execute("SELECT * FROM handoffs WHERE handoff_id = ?", (handoff_id,)).fetchone()
            if ho is None:
                raise V4RuntimeError(f"Handoff not found: {handoff_id}")
            art = conn.execute("SELECT * FROM artifacts WHERE artifact_id = ?", (ho["artifact_id"],)).fetchone()
            corrupted_reason: Optional[str] = None
            if art is None or art["status"] not in ("APPROVED", "PUBLISHED"):
                corrupted_reason = f"Artifact {ho['artifact_id']} unavailable or revoked"
            else:
                try:
                    actual_sha = compute_file_sha256(art["file_path"])
                    if actual_sha != ho["artifact_sha256"]:
                        corrupted_reason = f"Input SHA-256 mismatch: expected {ho['artifact_sha256']}, actual {actual_sha}"
                except ArtifactIntegrityError as exc:
                    corrupted_reason = str(exc)

            if corrupted_reason:
                conn.execute(
                    "UPDATE handoffs SET status = 'REJECTED', updated_at = ? WHERE handoff_id = ?",
                    (now, handoff_id),
                )
                conn.execute(
                    """
                    UPDATE tasks
                    SET status = 'REWORK_REQUIRED',
                        reason = ?, next_action = 'fix_corrupted_handoff_input',
                        next_check_at = ?, updated_at = ?
                    WHERE task_id = ?
                    """,
                    (f"Handoff {handoff_id} input defect: {corrupted_reason}", utc_after(60), now, ho["to_task_id"]),
                )
                return {"handoff_id": handoff_id, "valid": False, "status": "REJECTED", "reason": corrupted_reason}

            conn.execute(
                "UPDATE handoffs SET status = 'INPUT_VALIDATED', updated_at = ? WHERE handoff_id = ?",
                (now, handoff_id),
            )
            return {"handoff_id": handoff_id, "valid": True, "status": "INPUT_VALIDATED"}

    def mark_handoff_work_started(self, handoff_id: str) -> Dict[str, Any]:
        self.db.ping()
        now = utc_now()
        with self.db.transaction() as conn:
            conn.execute(
                "UPDATE handoffs SET status = 'WORK_STARTED', consumer_started_at = ?, updated_at = ? WHERE handoff_id = ?",
                (now, now, handoff_id),
            )
        return self.db.query_one("SELECT * FROM handoffs WHERE handoff_id = ?", (handoff_id,)) or {}

    def process_outbox(
        self,
        consumer_id: str,
        handlers: Dict[str, Callable[[Dict[str, Any]], None]],
        limit: int = 100,
    ) -> Dict[str, Any]:
        """Deliver PENDING outbox events with consumer idempotency deduplication (C04, C05)."""
        self.db.ping()
        pending = self.db.query_all(
            "SELECT * FROM outbox_events WHERE status = 'PENDING' ORDER BY created_at ASC LIMIT ?",
            (int(limit),),
        )
        processed = 0
        skipped_dup = 0
        for ev in pending:
            idem = str(ev["idempotency_key"])
            topic = str(ev["topic"])
            payload = json.loads(ev["payload_json"])
            handler = handlers.get(topic)
            now = utc_now()
            with self.db.transaction() as conn:
                already = conn.execute(
                    "SELECT 1 FROM processed_events WHERE consumer_id = ? AND idempotency_key = ?",
                    (consumer_id, idem),
                ).fetchone()
                if already is not None:
                    conn.execute(
                        "UPDATE outbox_events SET status = 'PROCESSED', processed_at = COALESCE(processed_at, ?) WHERE event_id = ?",
                        (now, ev["event_id"]),
                    )
                    skipped_dup += 1
                    continue
                if handler is not None:
                    handler(payload)
                conn.execute(
                    "INSERT INTO processed_events (consumer_id, idempotency_key, processed_at) VALUES (?, ?, ?)",
                    (consumer_id, idem, now),
                )
                conn.execute(
                    "UPDATE outbox_events SET status = 'PROCESSED', processed_at = ? WHERE event_id = ?",
                    (now, ev["event_id"]),
                )
                processed += 1
        return {"processed": processed, "skipped_duplicates": skipped_dup}

    # ------------------------------------------------------------------
    # Startup / Crash Reconciliation (B11, R36)
    # ------------------------------------------------------------------

    def reconcile_on_startup(
        self,
        process_checker: Optional[Callable[[Optional[int], Optional[float]], bool]] = None,
    ) -> Dict[str, Any]:
        """Reconcile emergency controls, leases, PIDs, reservations, and outbox after crash/restart (B11, DEFECT-05)."""
        self.db.ping()
        check_alive = process_checker or is_os_process_alive
        now = utc_now()
        now_dt = parse_utc(now)

        recovered_tasks: List[str] = []
        retained_running: List[str] = []
        expired_leases: List[str] = []
        dead_pid_attempts: List[str] = []
        revoked_by_estop_leases: List[str] = []
        revoked_by_estop_grants: List[str] = []

        # STEP 1 (ADR-001 Sec 4.3 Step 1): Enforce ALL active emergency_controls FIRST!
        active_estops = self.db.query_all("SELECT * FROM emergency_controls WHERE active = 1 ORDER BY triggered_at ASC")
        global_estop_active = any(str(e["scope"]) == "GLOBAL" for e in active_estops)
        for estop in active_estops:
            cid = str(estop["control_id"])
            scope = str(estop["scope"])
            reason = str(estop["reason"])
            with self.db.transaction() as conn:
                r_leases, _ = self._revoke_scope_in_txn(conn, cid, scope, reason, now)
                revoked_by_estop_leases.extend(r_leases)
            r_grants = self.broker.revoke_grants_for_scope(scope, f"startup_reconcile_estop:{cid}")
            revoked_by_estop_grants.extend(r_grants)

        active_leases = self.db.query_all(
            """
            SELECT l.*, a.status AS attempt_status
            FROM leases l
            JOIN attempts a ON a.attempt_id = l.attempt_id
            WHERE l.status = 'ACTIVE'
            """
        )

        for lease in active_leases:
            lease_id = str(lease["lease_id"])
            task_id = str(lease["task_id"])
            attempt_id = str(lease["attempt_id"])
            is_expired = parse_utc(lease["expires_at"]) <= now_dt
            pid = lease["owner_pid"]
            pid_alive = check_alive(pid, lease["process_start_time"]) if pid is not None else False

            if not is_expired and pid is not None and pid_alive:
                retained_running.append(task_id)
                continue

            reason = "Lease expired during downtime" if is_expired else f"Worker PID {pid} not alive after restart"
            err_cls = "LEASE_EXPIRED" if is_expired else "PROCESS_DEAD_ON_RESTART"
            if is_expired:
                expired_leases.append(lease_id)
            else:
                dead_pid_attempts.append(attempt_id)

            with self.db.transaction() as conn:
                conn.execute(
                    "UPDATE leases SET status = ?, released_at = ? WHERE lease_id = ?",
                    ("EXPIRED" if is_expired else "REVOKED", now, lease_id),
                )
                conn.execute(
                    "UPDATE attempts SET status = ?, finished_at = ?, error_class = ? WHERE attempt_id = ?",
                    ("TIMEOUT" if is_expired else "FAILED", now, err_cls, attempt_id),
                )
                conn.execute(
                    """
                    INSERT INTO incidents (
                        incident_id, severity, category, task_id, attempt_id,
                        summary, details_json, owner, status, created_at
                    ) VALUES (?, 'P1', 'RESTART_RECONCILIATION', ?, ?, ?, ?, 'AGENT_46', 'OPEN', ?)
                    """,
                    (
                        new_id("INC"),
                        task_id,
                        attempt_id,
                        reason,
                        json.dumps({"lease_id": lease_id, "pid": pid}, sort_keys=True),
                        now,
                    ),
                )
                task = conn.execute(
                    "SELECT project_id, department, max_attempts, budget_spent, budget_limit FROM tasks WHERE task_id = ?",
                    (task_id,),
                ).fetchone()
                estop_hit = (
                    self._find_active_emergency_stop_in_txn(
                        conn, str(task["project_id"]), task_id, department=str(task["department"])
                    )
                    if task is not None
                    else None
                )
                att_count = int(
                    conn.execute("SELECT COUNT(*) AS c FROM attempts WHERE task_id = ?", (task_id,)).fetchone()["c"]
                )
                can_retry = (
                    task is not None
                    and estop_hit is None
                    and att_count < int(task["max_attempts"])
                    and float(task["budget_spent"]) < float(task["budget_limit"])
                )
                new_state = "BLOCKED" if estop_hit is not None else ("READY" if can_retry else "ESCALATED")
                next_act = (
                    "await_emergency_stop_clearance"
                    if estop_hit is not None
                    else ("resume_from_checkpoint" if can_retry else "escalate_after_restart")
                )
                conn.execute(
                    """
                    UPDATE tasks
                    SET status = ?, reason = ?, next_action = ?, next_check_at = ?, updated_at = ?
                    WHERE task_id = ?
                    """,
                    (
                        new_state,
                        f"Recovered on startup: {reason}",
                        next_act,
                        utc_after(30 if can_retry else 300),
                        now,
                        task_id,
                    ),
                )
                if can_retry:
                    StateDB.enqueue_outbox(
                        conn,
                        topic="TaskReady",
                        payload={"task_id": task_id, "recovered_on_startup": True},
                        idempotency_key=f"TaskReady:{task_id}:startup:{attempt_id}",
                    )
                recovered_tasks.append(task_id)

            self.broker.release_reservations(attempt_id=attempt_id, reason=f"startup_reconcile:{err_cls}")

        reclaimed_res = self.broker.reclaim_expired_reservations() if not global_estop_active else {
            "reclaimed_reservation_ids": [],
            "woken_task_ids": [],
        }
        promoted = [] if global_estop_active else self.resolve_ready_tasks()
        pending_outbox = self.db.query_one("SELECT COUNT(*) AS c FROM outbox_events WHERE status = 'PENDING'")
        pending_handoffs = self.db.query_one("SELECT COUNT(*) AS c FROM handoffs WHERE status = 'PENDING'")

        return {
            "active_emergency_controls": [str(e["control_id"]) for e in active_estops],
            "revoked_by_emergency_stop_leases": revoked_by_estop_leases,
            "revoked_by_emergency_stop_grants": revoked_by_estop_grants,
            "recovered_tasks": recovered_tasks,
            "retained_running": retained_running,
            "expired_leases": expired_leases,
            "dead_pid_attempts": dead_pid_attempts,
            "reclaimed_reservations": reclaimed_res["reclaimed_reservation_ids"],
            "woken_waiting_resource": reclaimed_res["woken_task_ids"],
            "promoted_waiting_dependencies": promoted,
            "pending_outbox_count": int(pending_outbox["c"]) if pending_outbox else 0,
            "pending_handoffs_count": int(pending_handoffs["c"]) if pending_handoffs else 0,
        }
