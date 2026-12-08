"""SQLite WAL durable state store and versioned schema migrations for V4 Runtime.

Single-host durable authority (ADR-001 Contract C):
- WAL mode + synchronous=FULL + foreign_keys=ON + busy_timeout=5000.
- Short atomic BEGIN IMMEDIATE write transactions (never held across CLI runs).
- Partial unique index guarantees at most one ACTIVE lease per task.
- DB-level CHECK constraints enforce author != auditor separation and status domains.
- Fail-closed DB health checks prevent blind execution during DB outages (B12).
"""

from __future__ import annotations

import hashlib
import json
import sqlite3
import threading
import uuid
from contextlib import contextmanager
from datetime import datetime, timedelta, timezone
from pathlib import Path
from typing import Any, Dict, Iterator, List, Optional, Tuple


class V4RuntimeError(Exception):
    """Base error for V4 Runtime."""


class DatabaseUnavailableError(V4RuntimeError):
    """Raised when the state DB cannot be reached or is in an outage state."""


class MigrationError(V4RuntimeError):
    """Raised when a schema migration fails or checksum mismatches."""


def utc_now() -> str:
    """Return current UTC timestamp in ISO-8601 format with microsecond precision."""
    return datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%S.%fZ")


def utc_after(seconds: float, base: Optional[datetime] = None) -> str:
    """Return UTC ISO-8601 timestamp offset by `seconds`."""
    ref = base if base is not None else datetime.now(timezone.utc)
    return (ref + timedelta(seconds=seconds)).strftime("%Y-%m-%dT%H:%M:%S.%fZ")


def parse_utc(ts: str) -> datetime:
    """Parse an ISO-8601 UTC timestamp string into an aware datetime."""
    if ts.endswith("Z"):
        ts = ts[:-1] + "+00:00"
    dt = datetime.fromisoformat(ts)
    if dt.tzinfo is None:
        dt = dt.replace(tzinfo=timezone.utc)
    return dt


def new_id(prefix: str) -> str:
    """Generate a compact globally unique identifier with a readable prefix."""
    return f"{prefix}-{uuid.uuid4().hex[:12].upper()}"


MIGRATION_001_SQL = """
CREATE TABLE IF NOT EXISTS fencing_counter (
    id INTEGER PRIMARY KEY CHECK (id = 1),
    next_token INTEGER NOT NULL
);
INSERT OR IGNORE INTO fencing_counter (id, next_token) VALUES (1, 0);

CREATE TABLE IF NOT EXISTS projects (
    project_id TEXT PRIMARY KEY,
    submission_id TEXT UNIQUE,
    name TEXT NOT NULL,
    objective TEXT NOT NULL,
    owner TEXT NOT NULL,
    status TEXT NOT NULL,
    budget_limit REAL NOT NULL CHECK (budget_limit >= 0),
    classification TEXT NOT NULL DEFAULT 'internal',
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS intake_submissions (
    submission_id TEXT PRIMARY KEY,
    source_path TEXT,
    manifest_sha256 TEXT,
    status TEXT NOT NULL CHECK (status IN ('VALIDATED','NEEDS_CLARIFICATION','QUARANTINED','REJECTED')),
    reason TEXT NOT NULL,
    project_id TEXT,
    task_id TEXT,
    findings_json TEXT NOT NULL DEFAULT '[]',
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS tasks (
    task_id TEXT PRIMARY KEY,
    project_id TEXT NOT NULL REFERENCES projects(project_id),
    department TEXT NOT NULL DEFAULT '00_GENERAL',
    owner TEXT NOT NULL CHECK (length(trim(owner)) > 0),
    objective TEXT NOT NULL CHECK (length(trim(objective)) > 0),
    input_version TEXT NOT NULL CHECK (length(trim(input_version)) > 0),
    output_contract_json TEXT NOT NULL,
    acceptance_version TEXT NOT NULL CHECK (length(trim(acceptance_version)) > 0),
    budget_limit REAL NOT NULL CHECK (budget_limit > 0),
    budget_spent REAL NOT NULL DEFAULT 0.0 CHECK (budget_spent >= 0),
    deadline TEXT NOT NULL CHECK (length(trim(deadline)) > 0),
    status TEXT NOT NULL,
    reason TEXT NOT NULL CHECK (length(trim(reason)) > 0),
    next_action TEXT NOT NULL CHECK (length(trim(next_action)) > 0),
    next_check_at TEXT,
    operation_intent_id TEXT NOT NULL CHECK (length(trim(operation_intent_id)) > 0),
    required_resources_json TEXT NOT NULL DEFAULT '[]',
    allowed_cli_json TEXT NOT NULL DEFAULT '["AGY","CODEX","CLAUDE"]',
    classification TEXT NOT NULL DEFAULT 'internal',
    max_attempts INTEGER NOT NULL DEFAULT 3 CHECK (max_attempts >= 1),
    current_fencing_token INTEGER NOT NULL DEFAULT 0,
    approved_artifact_id TEXT,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_tasks_status ON tasks(status);
CREATE INDEX IF NOT EXISTS idx_tasks_project ON tasks(project_id);
CREATE INDEX IF NOT EXISTS idx_tasks_department_status ON tasks(department, status);

CREATE TABLE IF NOT EXISTS task_dependencies (
    task_id TEXT NOT NULL REFERENCES tasks(task_id),
    depends_on_task_id TEXT NOT NULL REFERENCES tasks(task_id),
    required_artifact_kind TEXT,
    PRIMARY KEY (task_id, depends_on_task_id),
    CHECK (task_id != depends_on_task_id)
);

CREATE INDEX IF NOT EXISTS idx_task_deps_upstream ON task_dependencies(depends_on_task_id);

CREATE TABLE IF NOT EXISTS attempts (
    attempt_id TEXT PRIMARY KEY,
    task_id TEXT NOT NULL REFERENCES tasks(task_id),
    provider_id TEXT NOT NULL,
    profile_id TEXT NOT NULL,
    workspace_path TEXT NOT NULL,
    status TEXT NOT NULL,
    fencing_token INTEGER NOT NULL UNIQUE,
    pid INTEGER,
    host_id TEXT,
    process_start_time REAL,
    started_at TEXT NOT NULL,
    finished_at TEXT,
    exit_code INTEGER,
    error_class TEXT,
    last_heartbeat_at TEXT,
    last_progress_at TEXT,
    progress_evidence_ref TEXT,
    external_wait_deadline TEXT,
    log_lines_seen INTEGER NOT NULL DEFAULT 0,
    cost_usd REAL NOT NULL DEFAULT 0.0,
    cost_status TEXT NOT NULL DEFAULT 'UNKNOWN' CHECK (cost_status IN ('MEASURED','ESTIMATED','UNKNOWN')),
    checkpoint_path TEXT
);

CREATE INDEX IF NOT EXISTS idx_attempts_task ON attempts(task_id, started_at);
CREATE INDEX IF NOT EXISTS idx_attempts_status ON attempts(status);

CREATE TABLE IF NOT EXISTS leases (
    lease_id TEXT PRIMARY KEY,
    task_id TEXT NOT NULL REFERENCES tasks(task_id),
    attempt_id TEXT NOT NULL REFERENCES attempts(attempt_id),
    fencing_token INTEGER NOT NULL UNIQUE,
    owner_pid INTEGER,
    host_id TEXT,
    process_start_time REAL,
    acquired_at TEXT NOT NULL,
    heartbeat_at TEXT NOT NULL,
    expires_at TEXT NOT NULL,
    released_at TEXT,
    status TEXT NOT NULL CHECK (status IN ('ACTIVE','RELEASED','EXPIRED','REVOKED'))
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_leases_one_active_per_task
    ON leases(task_id)
    WHERE status = 'ACTIVE';

CREATE INDEX IF NOT EXISTS idx_leases_status_expires ON leases(status, expires_at);

CREATE TABLE IF NOT EXISTS resources (
    resource_id TEXT PRIMARY KEY,
    kind TEXT NOT NULL,
    owner TEXT NOT NULL,
    scope_level TEXT NOT NULL CHECK (scope_level IN ('company','department','project','task','attempt')),
    scope_target TEXT NOT NULL,
    environment TEXT NOT NULL DEFAULT 'development',
    allocation_mode TEXT NOT NULL CHECK (allocation_mode IN ('exclusive','shareable')),
    max_concurrency INTEGER NOT NULL DEFAULT 1 CHECK (max_concurrency >= 1),
    quota_limit INTEGER,
    quota_used INTEGER NOT NULL DEFAULT 0 CHECK (quota_used >= 0),
    health_status TEXT NOT NULL DEFAULT 'AVAILABLE'
        CHECK (health_status IN ('REGISTERED','VALIDATING','AVAILABLE','DEGRADED','UNAVAILABLE','QUARANTINED','RETIRED')),
    credential_status TEXT NOT NULL DEFAULT 'ACTIVE'
        CHECK (credential_status IN ('ACTIVE','EXPIRED','REVOKED','NONE')),
    credential_expires_at TEXT,
    secret_ref TEXT,
    capabilities_json TEXT NOT NULL DEFAULT '[]',
    metadata_json TEXT NOT NULL DEFAULT '{}',
    updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS resource_reservations (
    reservation_id TEXT PRIMARY KEY,
    resource_id TEXT NOT NULL REFERENCES resources(resource_id),
    task_id TEXT NOT NULL REFERENCES tasks(task_id),
    attempt_id TEXT,
    scope_level TEXT NOT NULL CHECK (scope_level IN ('company','department','project','task','attempt')),
    grant_scope TEXT NOT NULL,
    fencing_token INTEGER,
    status TEXT NOT NULL CHECK (status IN ('ACTIVE','RELEASED','EXPIRED','REVOKED','QUARANTINED')),
    acquired_at TEXT NOT NULL,
    expires_at TEXT NOT NULL,
    released_at TEXT,
    revoked_reason TEXT
);

CREATE INDEX IF NOT EXISTS idx_res_resv_resource_status ON resource_reservations(resource_id, status);
CREATE INDEX IF NOT EXISTS idx_res_resv_task_status ON resource_reservations(task_id, status);
CREATE INDEX IF NOT EXISTS idx_res_resv_attempt ON resource_reservations(attempt_id, status);

CREATE TABLE IF NOT EXISTS artifacts (
    artifact_id TEXT PRIMARY KEY,
    task_id TEXT NOT NULL REFERENCES tasks(task_id),
    attempt_id TEXT NOT NULL REFERENCES attempts(attempt_id),
    version INTEGER NOT NULL CHECK (version >= 1),
    kind TEXT NOT NULL,
    file_path TEXT NOT NULL,
    sha256 TEXT NOT NULL,
    build_binding_json TEXT NOT NULL,
    classification TEXT NOT NULL DEFAULT 'internal',
    status TEXT NOT NULL CHECK (status IN ('DRAFT','SUBMITTED','APPROVED','REJECTED','PUBLISHED','REVOKED','QUARANTINED')),
    approval_scope TEXT NOT NULL DEFAULT 'INTERNAL' CHECK (approval_scope IN ('INTERNAL','PUBLIC')),
    fencing_token INTEGER NOT NULL,
    producer_id TEXT NOT NULL,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    UNIQUE (task_id, kind, version)
);

CREATE INDEX IF NOT EXISTS idx_artifacts_task_status ON artifacts(task_id, status);

CREATE TABLE IF NOT EXISTS audit_verdicts (
    verdict_id TEXT PRIMARY KEY,
    artifact_id TEXT NOT NULL REFERENCES artifacts(artifact_id),
    attempt_id TEXT NOT NULL REFERENCES attempts(attempt_id),
    author_id TEXT NOT NULL,
    auditor_id TEXT NOT NULL,
    status TEXT NOT NULL CHECK (status IN ('PASS','FAIL','BLOCKED','NOT_RUN','NOT_EVALUATED')),
    hard_gate_passed INTEGER NOT NULL CHECK (hard_gate_passed IN (0, 1)),
    score REAL,
    findings_json TEXT NOT NULL DEFAULT '[]',
    created_at TEXT NOT NULL,
    CHECK (author_id != auditor_id)
);

CREATE INDEX IF NOT EXISTS idx_audit_artifact ON audit_verdicts(artifact_id);

CREATE TABLE IF NOT EXISTS handoffs (
    handoff_id TEXT PRIMARY KEY,
    idempotency_key TEXT UNIQUE NOT NULL,
    from_task_id TEXT NOT NULL REFERENCES tasks(task_id),
    to_task_id TEXT NOT NULL REFERENCES tasks(task_id),
    artifact_id TEXT NOT NULL REFERENCES artifacts(artifact_id),
    artifact_sha256 TEXT NOT NULL,
    status TEXT NOT NULL CHECK (status IN ('PENDING','DELIVERED','ACKED','INPUT_VALIDATED','WORK_STARTED','REJECTED','INVALIDATED')),
    ack_deadline TEXT,
    consumer_started_at TEXT,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_handoffs_to_status ON handoffs(to_task_id, status);

CREATE TABLE IF NOT EXISTS effect_ledger (
    operation_intent_id TEXT PRIMARY KEY,
    task_id TEXT NOT NULL REFERENCES tasks(task_id),
    attempt_id TEXT NOT NULL,
    fencing_token INTEGER NOT NULL,
    action_type TEXT NOT NULL,
    target_environment TEXT NOT NULL DEFAULT 'development',
    status TEXT NOT NULL CHECK (status IN ('PENDING','SUCCEEDED','UNKNOWN','FAILED')),
    external_id TEXT,
    payload_hash TEXT,
    error_detail TEXT,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    reconciled_at TEXT
);

CREATE TABLE IF NOT EXISTS outbox_events (
    event_id TEXT PRIMARY KEY,
    idempotency_key TEXT UNIQUE NOT NULL,
    topic TEXT NOT NULL,
    payload_json TEXT NOT NULL,
    status TEXT NOT NULL CHECK (status IN ('PENDING','PROCESSED','FAILED')),
    created_at TEXT NOT NULL,
    processed_at TEXT
);

CREATE INDEX IF NOT EXISTS idx_outbox_status ON outbox_events(status, created_at);

CREATE TABLE IF NOT EXISTS processed_events (
    consumer_id TEXT NOT NULL,
    idempotency_key TEXT NOT NULL,
    processed_at TEXT NOT NULL,
    PRIMARY KEY (consumer_id, idempotency_key)
);

CREATE TABLE IF NOT EXISTS cost_ledger (
    entry_id TEXT PRIMARY KEY,
    task_id TEXT NOT NULL REFERENCES tasks(task_id),
    attempt_id TEXT NOT NULL REFERENCES attempts(attempt_id),
    provider_id TEXT NOT NULL,
    input_tokens INTEGER,
    output_tokens INTEGER,
    cost_usd REAL NOT NULL DEFAULT 0.0 CHECK (cost_usd >= 0),
    measurement_status TEXT NOT NULL CHECK (measurement_status IN ('MEASURED','ESTIMATED','UNKNOWN')),
    recorded_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_cost_task ON cost_ledger(task_id);

CREATE TABLE IF NOT EXISTS incidents (
    incident_id TEXT PRIMARY KEY,
    severity TEXT NOT NULL CHECK (severity IN ('P0','P1','P2','P3')),
    category TEXT NOT NULL,
    task_id TEXT,
    attempt_id TEXT,
    resource_id TEXT,
    fingerprint TEXT,
    summary TEXT NOT NULL,
    details_json TEXT NOT NULL DEFAULT '{}',
    owner TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'OPEN' CHECK (status IN ('OPEN','INVESTIGATING','RESOLVED','MITIGATED')),
    created_at TEXT NOT NULL,
    resolved_at TEXT
);

CREATE INDEX IF NOT EXISTS idx_incidents_status ON incidents(status, severity);

CREATE TABLE IF NOT EXISTS error_knowledge (
    knowledge_id TEXT PRIMARY KEY,
    incident_id TEXT REFERENCES incidents(incident_id),
    fingerprint TEXT NOT NULL,
    rca_summary TEXT NOT NULL,
    maturity TEXT NOT NULL CHECK (maturity IN ('OBSERVATION','HYPOTHESIS','VALIDATED_LESSON')),
    prevention_rule TEXT,
    regression_test_ref TEXT,
    deprecated INTEGER NOT NULL DEFAULT 0 CHECK (deprecated IN (0, 1)),
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_error_knowledge_fp ON error_knowledge(fingerprint, deprecated);

CREATE TABLE IF NOT EXISTS cli_providers (
    provider_id TEXT PRIMARY KEY,
    binary_path TEXT,
    version TEXT,
    auth_status TEXT NOT NULL,
    smoke_status TEXT NOT NULL DEFAULT 'NOT_RUN',
    smoke_latency_ms INTEGER,
    supported_flags_json TEXT NOT NULL DEFAULT '[]',
    capabilities_json TEXT NOT NULL DEFAULT '[]',
    circuit_breaker_state TEXT NOT NULL DEFAULT 'CLOSED'
        CHECK (circuit_breaker_state IN ('CLOSED','OPEN','HALF_OPEN')),
    failure_count INTEGER NOT NULL DEFAULT 0,
    last_error TEXT,
    last_probed_at TEXT,
    raw_probe_summary_json TEXT NOT NULL DEFAULT '{}'
);

CREATE TABLE IF NOT EXISTS emergency_controls (
    control_id TEXT PRIMARY KEY,
    scope TEXT NOT NULL,
    active INTEGER NOT NULL CHECK (active IN (0, 1)),
    reason TEXT NOT NULL,
    triggered_by TEXT NOT NULL,
    triggered_at TEXT NOT NULL,
    cleared_at TEXT
);

CREATE INDEX IF NOT EXISTS idx_emergency_active ON emergency_controls(active, scope);

CREATE TABLE IF NOT EXISTS approvals (
    approval_id TEXT PRIMARY KEY,
    scope TEXT NOT NULL,
    target_ref TEXT NOT NULL,
    approved_by TEXT NOT NULL,
    status TEXT NOT NULL CHECK (status IN ('APPROVED','REVOKED','EXPIRED')),
    expires_at TEXT,
    created_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_approvals_scope ON approvals(scope, target_ref, status);
"""

MIGRATION_002_SQL = """
CREATE TABLE IF NOT EXISTS audit_verdicts_v2 (
    verdict_id TEXT PRIMARY KEY,
    artifact_id TEXT NOT NULL REFERENCES artifacts(artifact_id),
    attempt_id TEXT NOT NULL REFERENCES attempts(attempt_id),
    author_id TEXT NOT NULL,
    auditor_id TEXT NOT NULL,
    auditor_run_id TEXT,
    status TEXT NOT NULL CHECK (status IN ('PASS','FAIL','BLOCKED','NOT_RUN','NOT_EVALUATED','INVALID_REFERENCE')),
    hard_gate_passed INTEGER NOT NULL CHECK (hard_gate_passed IN (0, 1)),
    score REAL,
    findings_json TEXT NOT NULL DEFAULT '[]',
    created_at TEXT NOT NULL,
    CHECK (author_id != auditor_id),
    CHECK (auditor_run_id IS NULL OR auditor_run_id != attempt_id)
);

INSERT INTO audit_verdicts_v2 (
    verdict_id, artifact_id, attempt_id, author_id, auditor_id,
    auditor_run_id, status, hard_gate_passed, score, findings_json, created_at
)
SELECT verdict_id, artifact_id, attempt_id, author_id, auditor_id,
       NULL, status, hard_gate_passed, score, findings_json, created_at
FROM audit_verdicts;

DROP TABLE audit_verdicts;
ALTER TABLE audit_verdicts_v2 RENAME TO audit_verdicts;
CREATE INDEX IF NOT EXISTS idx_audit_artifact ON audit_verdicts(artifact_id);

ALTER TABLE error_knowledge ADD COLUMN scope_project TEXT NOT NULL DEFAULT 'COMPANY';
ALTER TABLE error_knowledge ADD COLUMN classification TEXT NOT NULL DEFAULT 'internal';

CREATE TABLE IF NOT EXISTS knowledge_sources (
    source_id TEXT PRIMARY KEY,
    repo_url TEXT NOT NULL,
    version_commit TEXT NOT NULL,
    license_spdx TEXT NOT NULL,
    validation_status TEXT NOT NULL CHECK (validation_status IN ('PENDING','VALIDATED','REJECTED')),
    evidence_json TEXT NOT NULL DEFAULT '{}',
    classification TEXT NOT NULL DEFAULT 'internal',
    acl_scope TEXT NOT NULL DEFAULT 'COMPANY',
    created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS skill_upgrades (
    upgrade_id TEXT PRIMARY KEY,
    skill_name TEXT NOT NULL,
    version INTEGER NOT NULL CHECK (version >= 1),
    previous_version INTEGER,
    benchmark_score REAL,
    benchmark_passed INTEGER NOT NULL CHECK (benchmark_passed IN (0, 1)),
    author_id TEXT NOT NULL,
    auditor_id TEXT,
    approval_id TEXT,
    status TEXT NOT NULL CHECK (status IN ('PROPOSED','BENCHMARKED','ACTIVE','ROLLED_BACK','REJECTED')),
    content_sha256 TEXT NOT NULL,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    UNIQUE (skill_name, version),
    CHECK (auditor_id IS NULL OR author_id != auditor_id)
);

CREATE TABLE IF NOT EXISTS failover_events (
    failover_id TEXT PRIMARY KEY,
    task_id TEXT NOT NULL REFERENCES tasks(task_id),
    from_attempt_id TEXT NOT NULL,
    to_attempt_id TEXT,
    from_provider TEXT NOT NULL,
    to_provider TEXT,
    failure_class TEXT NOT NULL,
    reason TEXT NOT NULL,
    rework_pack_path TEXT,
    operation_intent_id TEXT NOT NULL,
    created_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_failover_task ON failover_events(task_id, created_at);
"""

MIGRATION_003_SQL = """
CREATE TABLE IF NOT EXISTS audit_verdicts_v3 (
    verdict_id TEXT PRIMARY KEY,
    artifact_id TEXT NOT NULL REFERENCES artifacts(artifact_id),
    attempt_id TEXT NOT NULL REFERENCES attempts(attempt_id),
    author_id TEXT NOT NULL,
    auditor_id TEXT NOT NULL,
    auditor_run_id TEXT,
    status TEXT NOT NULL CHECK (status IN ('PASS','FAIL','BLOCKED','NOT_RUN','NOT_EVALUATED','INVALID_REFERENCE')),
    hard_gate_passed INTEGER NOT NULL CHECK (hard_gate_passed IN (0, 1)),
    score REAL,
    findings_json TEXT NOT NULL DEFAULT '[]',
    created_at TEXT NOT NULL,
    CHECK (lower(trim(author_id)) != lower(trim(auditor_id))),
    CHECK (auditor_run_id IS NULL OR lower(trim(auditor_run_id)) != lower(trim(attempt_id))),
    CHECK (NOT (status = 'PASS' AND hard_gate_passed = 0))
);

INSERT INTO audit_verdicts_v3 (
    verdict_id, artifact_id, attempt_id, author_id, auditor_id,
    auditor_run_id, status, hard_gate_passed, score, findings_json, created_at
)
SELECT verdict_id, artifact_id, attempt_id, author_id, auditor_id,
       auditor_run_id, status, hard_gate_passed, score, findings_json, created_at
FROM audit_verdicts;

DROP TABLE audit_verdicts;
ALTER TABLE audit_verdicts_v3 RENAME TO audit_verdicts;
CREATE INDEX IF NOT EXISTS idx_audit_artifact ON audit_verdicts(artifact_id);
"""

MIGRATIONS: List[Tuple[int, str, str]] = [
    (1, "001_v4_core_schema", MIGRATION_001_SQL),
    (2, "002_phase4_7_extensions", MIGRATION_002_SQL),
    (3, "003_security_hardening", MIGRATION_003_SQL),
]


class StateDB:
    """Thread-safe SQLite WAL durable state manager with migrations and health guard."""

    def __init__(self, db_path: str | Path, auto_migrate: bool = True, busy_timeout_ms: int = 5000):
        self.db_path = Path(db_path).resolve()
        self.busy_timeout_ms = busy_timeout_ms
        self._local = threading.local()
        self._outage_flag = False
        self._outage_reason = ""
        self._all_conns_lock = threading.Lock()
        self._all_conns: List[sqlite3.Connection] = []

        self.db_path.parent.mkdir(parents=True, exist_ok=True)
        if auto_migrate:
            self.migrate()

    def set_outage(self, active: bool, reason: str = "Simulated DB outage") -> None:
        """Toggle outage guard for controlled resilience testing (B12)."""
        self._outage_flag = active
        self._outage_reason = reason if active else ""
        if active:
            self.close_all()

    def _ensure_available(self) -> None:
        if self._outage_flag:
            raise DatabaseUnavailableError(self._outage_reason or "Database outage active")

    def _get_connection(self) -> sqlite3.Connection:
        self._ensure_available()
        conn: Optional[sqlite3.Connection] = getattr(self._local, "conn", None)
        if conn is not None:
            return conn
        try:
            conn = sqlite3.connect(
                str(self.db_path),
                timeout=self.busy_timeout_ms / 1000.0,
                isolation_level=None,
                check_same_thread=False,
            )
            conn.row_factory = sqlite3.Row
            conn.execute("PRAGMA journal_mode = WAL;")
            conn.execute("PRAGMA synchronous = FULL;")
            conn.execute("PRAGMA foreign_keys = ON;")
            conn.execute(f"PRAGMA busy_timeout = {int(self.busy_timeout_ms)};")
        except sqlite3.Error as exc:
            raise DatabaseUnavailableError(f"Failed to connect to {self.db_path}: {exc}") from exc

        self._local.conn = conn
        with self._all_conns_lock:
            self._all_conns.append(conn)
        return conn

    def close(self) -> None:
        """Close the current thread's SQLite connection."""
        conn: Optional[sqlite3.Connection] = getattr(self._local, "conn", None)
        if conn is not None:
            try:
                conn.close()
            except sqlite3.Error:
                pass
            self._local.conn = None
            with self._all_conns_lock:
                if conn in self._all_conns:
                    self._all_conns.remove(conn)

    def close_all(self) -> None:
        """Close all tracked SQLite connections across threads."""
        with self._all_conns_lock:
            conns = list(self._all_conns)
            self._all_conns.clear()
        for conn in conns:
            try:
                conn.close()
            except sqlite3.Error:
                pass
        if hasattr(self._local, "conn"):
            self._local.conn = None

    def ping(self) -> Dict[str, Any]:
        """Verify DB connectivity, WAL mode, and integrity; fail closed on errors."""
        self._ensure_available()
        try:
            conn = self._get_connection()
            mode = conn.execute("PRAGMA journal_mode;").fetchone()[0]
            fk = conn.execute("PRAGMA foreign_keys;").fetchone()[0]
            one = conn.execute("SELECT 1;").fetchone()[0]
            if one != 1:
                raise DatabaseUnavailableError("Unexpected ping result")
            return {
                "ok": True,
                "db_path": str(self.db_path),
                "journal_mode": str(mode).lower(),
                "foreign_keys": bool(fk),
            }
        except sqlite3.Error as exc:
            raise DatabaseUnavailableError(f"Database health ping failed: {exc}") from exc

    @contextmanager
    def transaction(self) -> Iterator[sqlite3.Connection]:
        """Execute an atomic BEGIN IMMEDIATE write transaction (or nested SAVEPOINT)."""
        conn = self._get_connection()
        if conn.in_transaction:
            sp_name = f"sp_{uuid.uuid4().hex[:8]}"
            conn.execute(f"SAVEPOINT {sp_name};")
            try:
                yield conn
                conn.execute(f"RELEASE SAVEPOINT {sp_name};")
            except Exception:
                try:
                    conn.execute(f"ROLLBACK TO SAVEPOINT {sp_name};")
                    conn.execute(f"RELEASE SAVEPOINT {sp_name};")
                except sqlite3.Error:
                    pass
                raise
            return

        started = False
        try:
            conn.execute("BEGIN IMMEDIATE;")
            started = True
            yield conn
            conn.execute("COMMIT;")
        except sqlite3.OperationalError as exc:
            if started:
                try:
                    conn.execute("ROLLBACK;")
                except sqlite3.Error:
                    pass
            msg = str(exc).lower()
            if any(k in msg for k in ("unable to open", "disk i/o", "readonly", "malformed", "locked", "busy")):
                raise DatabaseUnavailableError(f"SQLite operational failure: {exc}") from exc
            raise
        except Exception:
            if started:
                try:
                    conn.execute("ROLLBACK;")
                except sqlite3.Error:
                    pass
            raise

    def query_all(self, sql: str, params: Tuple[Any, ...] = ()) -> List[Dict[str, Any]]:
        conn = self._get_connection()
        try:
            rows = conn.execute(sql, params).fetchall()
            return [dict(r) for r in rows]
        except sqlite3.Error as exc:
            raise DatabaseUnavailableError(f"Query failed: {exc}") from exc

    def query_one(self, sql: str, params: Tuple[Any, ...] = ()) -> Optional[Dict[str, Any]]:
        conn = self._get_connection()
        try:
            row = conn.execute(sql, params).fetchone()
            return dict(row) if row is not None else None
        except sqlite3.Error as exc:
            raise DatabaseUnavailableError(f"Query failed: {exc}") from exc

    def migrate(self) -> List[int]:
        """Apply any pending versioned schema migrations idempotently."""
        applied_now: List[int] = []
        conn = self._get_connection()
        conn.execute(
            """
            CREATE TABLE IF NOT EXISTS schema_migrations (
                version INTEGER PRIMARY KEY,
                name TEXT NOT NULL,
                applied_at TEXT NOT NULL,
                checksum TEXT NOT NULL
            );
            """
        )
        existing = {
            row["version"]: row["checksum"]
            for row in conn.execute("SELECT version, checksum FROM schema_migrations").fetchall()
        }

        for version, name, sql_body in MIGRATIONS:
            checksum = hashlib.sha256(sql_body.encode("utf-8")).hexdigest()
            if version in existing:
                if existing[version] != checksum:
                    raise MigrationError(
                        f"Migration {version} ({name}) checksum mismatch: "
                        f"db={existing[version]} vs code={checksum}"
                    )
                continue
            try:
                conn.execute("BEGIN IMMEDIATE;")
                for statement in _split_sql_statements(sql_body):
                    conn.execute(statement)
                conn.execute(
                    "INSERT INTO schema_migrations (version, name, applied_at, checksum) VALUES (?, ?, ?, ?)",
                    (version, name, utc_now(), checksum),
                )
                conn.execute("COMMIT;")
                applied_now.append(version)
            except Exception as exc:
                try:
                    conn.execute("ROLLBACK;")
                except sqlite3.Error:
                    pass
                raise MigrationError(f"Migration {version} ({name}) failed: {exc}") from exc
        return applied_now

    @staticmethod
    def next_fencing_token(conn: sqlite3.Connection) -> int:
        """Allocate the next strictly monotonic fencing token inside a transaction."""
        conn.execute("UPDATE fencing_counter SET next_token = next_token + 1 WHERE id = 1;")
        row = conn.execute("SELECT next_token FROM fencing_counter WHERE id = 1;").fetchone()
        if row is None:
            raise V4RuntimeError("fencing_counter row missing")
        return int(row["next_token"])

    @staticmethod
    def enqueue_outbox(
        conn: sqlite3.Connection,
        topic: str,
        payload: Dict[str, Any],
        idempotency_key: str,
    ) -> str:
        """Insert a transactional outbox event idempotently inside the active transaction."""
        event_id = new_id("EVT")
        conn.execute(
            """
            INSERT OR IGNORE INTO outbox_events
                (event_id, idempotency_key, topic, payload_json, status, created_at)
            VALUES (?, ?, ?, ?, 'PENDING', ?)
            """,
            (event_id, idempotency_key, topic, json.dumps(payload, sort_keys=True), utc_now()),
        )
        row = conn.execute(
            "SELECT event_id FROM outbox_events WHERE idempotency_key = ?",
            (idempotency_key,),
        ).fetchone()
        return str(row["event_id"]) if row else event_id


def _split_sql_statements(script: str) -> List[str]:
    """Split SQL DDL script into individual statements safely."""
    statements: List[str] = []
    buf: List[str] = []
    for line in script.splitlines():
        stripped = line.strip()
        if not stripped or stripped.startswith("--"):
            continue
        buf.append(line)
        joined = "\n".join(buf)
        if sqlite3.complete_statement(joined):
            stmt = joined.strip()
            if stmt:
                statements.append(stmt)
            buf = []
    leftover = "\n".join(buf).strip()
    if leftover:
        statements.append(leftover)
    return statements
