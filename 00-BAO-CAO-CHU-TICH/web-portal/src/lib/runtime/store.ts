/**
 * NextAI Runtime v2 ACID Transactional Store (RT-03)
 * - Uses Node 24 built-in `node:sqlite` (WAL mode + BEGIN IMMEDIATE transactions) for 100% real local ACID guarantees
 *   even when MySQL 8.4 is offline, keeping exact schema parity with `database/migrations/001_runtime_v2_core.sql`.
 * - Enforces all Section 5.2 & 5.3 uniqueness, claim/lease/fencing_token, idempotency, cursor, and outbox invariants!
 */

import crypto from "crypto";
import fs from "fs";
import path from "path";
import { getGroupRoot } from "../corp-service";
import {
  RuntimeApiError,
  type AcceptanceState,
  type CommandState,
  type DeliveryState,
  type MessageMode,
  type ObservationState,
  type RunState,
  type RuntimeAcceptanceRecord,
  type RuntimeArtifactRecord,
  type RuntimeBackendKind,
  type RuntimeCheckReceiptRecord,
  type RuntimeCommandRecord,
  type RuntimeEventRecord,
  type RuntimeHostRecord,
  type RuntimeMessageRecord,
  type RuntimePermissionRecord,
  type RuntimeRunRecord,
  type RuntimeWorkspaceRecord,
  type TriggerRuleRecord,
  type WorkspaceKind,
} from "./contracts";
import { assertRunTransition, canTransitionAcceptance } from "./state-machine";

type SqliteDb = {
  exec: (sql: string) => void;
  prepare: (sql: string) => {
    run: (...params: any[]) => { changes: number; lastInsertRowid: number | bigint };
    get: (...params: any[]) => any;
    all: (...params: any[]) => any[];
  };
  close: () => void;
};

function openSqlite(dbPath: string): SqliteDb {
  const builtin = (process as any).getBuiltinModule?.("node:sqlite");
  if (!builtin?.DatabaseSync) {
    throw new RuntimeApiError(503, "STORE_UNAVAILABLE", "Node runtime thiếu module node:sqlite (yêu cầu Node >= 22.5).");
  }
  fs.mkdirSync(path.dirname(dbPath), { recursive: true });
  const db: SqliteDb = new builtin.DatabaseSync(dbPath);
  db.exec("PRAGMA journal_mode = WAL;");
  db.exec("PRAGMA busy_timeout = 5000;");
  db.exec("PRAGMA synchronous = NORMAL;");
  return db;
}

export function utcNowIso(): string {
  return new Date().toISOString();
}

export function genId(prefix: string): string {
  return `${prefix}-${Date.now().toString(36).toUpperCase()}-${crypto.randomBytes(4).toString("hex").toUpperCase()}`;
}

function parseJsonCol<T>(raw: any, fallback: T): T {
  if (raw === null || raw === undefined || raw === "") return fallback;
  if (typeof raw === "object") return raw as T;
  try {
    return JSON.parse(String(raw)) as T;
  } catch {
    return fallback;
  }
}

const SCHEMA_SQL = `
CREATE TABLE IF NOT EXISTS schema_migrations (
  version TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  checksum TEXT NOT NULL,
  applied_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS runtime_hosts (
  host_id TEXT PRIMARY KEY,
  backend TEXT NOT NULL,
  version TEXT NOT NULL DEFAULT '',
  capability_snapshot TEXT NOT NULL,
  secret_ref TEXT NOT NULL DEFAULT '',
  health_status TEXT NOT NULL DEFAULT 'UNKNOWN',
  last_seen TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS runtime_workspaces (
  id TEXT PRIMARY KEY,
  repo_id TEXT NOT NULL DEFAULT '',
  backend_workspace_id TEXT NOT NULL DEFAULT '',
  kind TEXT NOT NULL,
  canonical_path TEXT NOT NULL,
  base_commit TEXT NOT NULL DEFAULT '',
  branch TEXT NOT NULL DEFAULT '',
  task_id TEXT NOT NULL,
  department_id TEXT NOT NULL DEFAULT '',
  lifecycle TEXT NOT NULL DEFAULT 'ACTIVE',
  version INTEGER NOT NULL DEFAULT 1,
  retention_until TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS runtime_sessions (
  id TEXT PRIMARY KEY,
  host_id TEXT NOT NULL,
  external_agent_id TEXT NOT NULL,
  employee_id TEXT NOT NULL,
  department_id TEXT NOT NULL,
  workspace_id TEXT,
  provider TEXT NOT NULL DEFAULT '',
  model TEXT NOT NULL DEFAULT '',
  parent_session_id TEXT,
  depth INTEGER NOT NULL DEFAULT 0,
  status TEXT NOT NULL DEFAULT 'ACTIVE',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  UNIQUE(host_id, external_agent_id)
);

CREATE TABLE IF NOT EXISTS runtime_runs (
  id TEXT PRIMARY KEY,
  task_id TEXT NOT NULL,
  task_revision INTEGER NOT NULL DEFAULT 1,
  attempt_no INTEGER NOT NULL DEFAULT 1,
  runtime TEXT NOT NULL,
  host_id TEXT NOT NULL,
  department_id TEXT NOT NULL DEFAULT '',
  employee_id TEXT NOT NULL DEFAULT '',
  session_id TEXT,
  external_turn_id TEXT,
  workspace_id TEXT,
  parent_run_id TEXT,
  origin_run_id TEXT,
  run_state TEXT NOT NULL DEFAULT 'QUEUED',
  acceptance_state TEXT NOT NULL DEFAULT 'NOT_READY',
  observation_state TEXT NOT NULL DEFAULT 'FRESH',
  actor TEXT NOT NULL DEFAULT '',
  policy_snapshot TEXT NOT NULL DEFAULT '{}',
  deadline TEXT,
  version INTEGER NOT NULL DEFAULT 1,
  last_event_seq INTEGER NOT NULL DEFAULT 0,
  error_code TEXT NOT NULL DEFAULT '',
  error_message TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL,
  started_at TEXT,
  finished_at TEXT,
  updated_at TEXT NOT NULL,
  UNIQUE(task_id, attempt_no)
);

CREATE TABLE IF NOT EXISTS runtime_commands (
  id TEXT PRIMARY KEY,
  company_id TEXT NOT NULL,
  actor_id TEXT NOT NULL,
  operation TEXT NOT NULL,
  idempotency_key TEXT NOT NULL,
  request_hash TEXT NOT NULL,
  payload_json TEXT NOT NULL,
  run_id TEXT,
  target_session_id TEXT,
  target_turn_id TEXT,
  successor_run_id TEXT,
  dispatch_state TEXT NOT NULL DEFAULT 'ACCEPTED',
  backend_receipt TEXT,
  result_json TEXT,
  error_code TEXT NOT NULL DEFAULT '',
  error_message TEXT NOT NULL DEFAULT '',
  version INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  UNIQUE(company_id, actor_id, operation, idempotency_key)
);

CREATE TABLE IF NOT EXISTS runtime_claims (
  task_id TEXT PRIMARY KEY,
  run_id TEXT NOT NULL UNIQUE,
  owner_id TEXT NOT NULL,
  lease_until TEXT NOT NULL,
  fencing_token INTEGER NOT NULL DEFAULT 1,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS runtime_session_claims (
  session_id TEXT PRIMARY KEY,
  run_id TEXT NOT NULL,
  owner_id TEXT NOT NULL,
  lease_until TEXT NOT NULL,
  fencing_token INTEGER NOT NULL DEFAULT 1,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS runtime_events (
  event_id TEXT PRIMARY KEY,
  run_id TEXT NOT NULL,
  event_seq INTEGER NOT NULL,
  event_type TEXT NOT NULL,
  source_event_key TEXT,
  source_cursor TEXT,
  payload TEXT NOT NULL DEFAULT '{}',
  occurred_at TEXT NOT NULL,
  received_at TEXT NOT NULL,
  UNIQUE(run_id, event_seq),
  UNIQUE(run_id, source_event_key)
);

CREATE TABLE IF NOT EXISTS runtime_messages (
  message_id TEXT PRIMARY KEY,
  command_id TEXT NOT NULL,
  source_session_id TEXT,
  target_session_id TEXT,
  source_run_id TEXT,
  target_run_id TEXT NOT NULL,
  resulting_run_id TEXT,
  handoff_id TEXT,
  mode TEXT NOT NULL,
  payload_hash TEXT NOT NULL,
  body_text TEXT NOT NULL,
  delivery_state TEXT NOT NULL DEFAULT 'ACCEPTED',
  receipt TEXT,
  expires_at TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS runtime_observations (
  session_id TEXT PRIMARY KEY,
  observer_owner TEXT NOT NULL,
  source_epoch INTEGER NOT NULL DEFAULT 1,
  source_seq INTEGER NOT NULL DEFAULT 0,
  last_cursor TEXT,
  projection_version INTEGER NOT NULL DEFAULT 1,
  history_complete INTEGER NOT NULL DEFAULT 1,
  last_observed_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS runtime_permissions (
  permission_id TEXT PRIMARY KEY,
  session_id TEXT NOT NULL,
  run_id TEXT NOT NULL,
  turn_id TEXT NOT NULL DEFAULT '',
  request_hash TEXT NOT NULL,
  summary TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'PENDING',
  expires_at TEXT NOT NULL,
  decision_actor TEXT,
  decision_receipt TEXT,
  version INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS runtime_finish_subscriptions (
  subscription_id TEXT PRIMARY KEY,
  parent_session_id TEXT,
  parent_run_id TEXT NOT NULL,
  child_session_id TEXT,
  child_run_id TEXT NOT NULL,
  ownership_policy TEXT NOT NULL DEFAULT 'PARENT_OBSERVES',
  observed_outcome_version INTEGER NOT NULL DEFAULT 0,
  notification_id TEXT,
  delivery_state TEXT NOT NULL DEFAULT 'ACTIVE',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  UNIQUE(parent_run_id, child_run_id)
);

CREATE TABLE IF NOT EXISTS runtime_artifacts (
  id TEXT PRIMARY KEY,
  run_id TEXT NOT NULL,
  output_relative_path TEXT NOT NULL,
  media_type TEXT NOT NULL DEFAULT 'text/markdown',
  byte_size INTEGER NOT NULL DEFAULT 0,
  sha256 TEXT NOT NULL,
  validation_result TEXT NOT NULL DEFAULT '{}',
  exporter_version TEXT NOT NULL DEFAULT '2.0.0',
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS runtime_acceptance (
  id TEXT PRIMARY KEY,
  run_id TEXT NOT NULL,
  criteria_version INTEGER NOT NULL DEFAULT 1,
  artifact_hashes TEXT NOT NULL DEFAULT '[]',
  checks TEXT NOT NULL DEFAULT '[]',
  decision TEXT NOT NULL,
  reason TEXT NOT NULL DEFAULT '',
  successor_run_id TEXT,
  actor TEXT NOT NULL,
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS runtime_outbox (
  operation_id TEXT PRIMARY KEY,
  aggregate_id TEXT NOT NULL,
  aggregate_version INTEGER NOT NULL DEFAULT 1,
  target TEXT NOT NULL,
  payload TEXT NOT NULL,
  delivery_state TEXT NOT NULL DEFAULT 'PENDING',
  attempts INTEGER NOT NULL DEFAULT 0,
  last_error TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS runtime_applied_operations (
  operation_id TEXT PRIMARY KEY,
  target TEXT NOT NULL,
  applied_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS integration_events (
  event_id TEXT PRIMARY KEY,
  source TEXT NOT NULL,
  connector_id TEXT NOT NULL,
  external_event_id TEXT NOT NULL,
  event_type TEXT NOT NULL,
  payload_hash TEXT NOT NULL,
  sanitized_payload TEXT NOT NULL,
  correlation_id TEXT,
  origin_run_id TEXT,
  status TEXT NOT NULL DEFAULT 'RECEIVED',
  occurred_at TEXT NOT NULL,
  received_at TEXT NOT NULL,
  UNIQUE(connector_id, external_event_id)
);

CREATE TABLE IF NOT EXISTS trigger_rules (
  rule_id TEXT PRIMARY KEY,
  version INTEGER NOT NULL DEFAULT 1,
  name TEXT NOT NULL,
  source TEXT NOT NULL,
  connector_id TEXT NOT NULL,
  event_types TEXT NOT NULL DEFAULT '[]',
  filter_spec TEXT NOT NULL DEFAULT '[]',
  task_template_id TEXT NOT NULL,
  allowed_scope TEXT NOT NULL,
  enabled INTEGER NOT NULL DEFAULT 0,
  dedup_policy TEXT NOT NULL DEFAULT 'DELIVERY_ID',
  expiry_seconds INTEGER NOT NULL DEFAULT 3600,
  max_concurrency INTEGER NOT NULL DEFAULT 2,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS trigger_runs (
  id TEXT PRIMARY KEY,
  event_id TEXT NOT NULL,
  rule_id TEXT NOT NULL,
  rule_version INTEGER NOT NULL,
  match_result TEXT NOT NULL,
  task_id TEXT,
  run_id TEXT,
  status TEXT NOT NULL,
  receipt TEXT,
  created_at TEXT NOT NULL,
  UNIQUE(event_id, rule_id, rule_version)
);
`;

export class RuntimeStore {
  readonly dbPath: string;
  readonly root: string;
  private db: SqliteDb;
  private txDepth = 0;

  constructor(root: string, dbFilePath?: string) {
    this.root = path.resolve(root);
    this.dbPath = dbFilePath || path.join(this.root, "00-BAO-CAO-CHU-TICH", "runtime_v2.sqlite");
    this.db = openSqlite(this.dbPath);
    this.migrate();
  }

  private migrate(): void {
    this.db.exec(SCHEMA_SQL);
    const checksum001 = crypto.createHash("sha256").update(SCHEMA_SQL).digest("hex");
    const row001 = this.db.prepare("SELECT version, checksum FROM schema_migrations WHERE version = ?").get("001");
    if (!row001) {
      this.db
        .prepare("INSERT INTO schema_migrations (version, name, checksum, applied_at) VALUES (?, ?, ?, ?)")
        .run("001", "001_runtime_v2_core.sql", checksum001, utcNowIso());
    }
    // Incremental migration 002 (F-10 / F-11): add persistent last_cursor column on runtime_observations if absent
    const obsCols = this.db.prepare("PRAGMA table_info(runtime_observations)").all();
    const hasLastCursor = obsCols.some((c: any) => String(c.name) === "last_cursor");
    if (!hasLastCursor) {
      this.db.exec("ALTER TABLE runtime_observations ADD COLUMN last_cursor TEXT;");
    }
    const row002 = this.db.prepare("SELECT version FROM schema_migrations WHERE version = ?").get("002");
    if (!row002) {
      const checksum002 = crypto.createHash("sha256").update("ALTER TABLE runtime_observations ADD COLUMN last_cursor TEXT;").digest("hex");
      this.db
        .prepare("INSERT INTO schema_migrations (version, name, checksum, applied_at) VALUES (?, ?, ?, ?)")
        .run("002", "002_runtime_observation_cursor.sql", checksum002, utcNowIso());
    }
    // Incremental migration 003 (Priority 1 / F-01 / F-03): persist department_id on runtime_workspaces
    const wsCols = this.db.prepare("PRAGMA table_info(runtime_workspaces)").all();
    const hasWsDept = wsCols.some((c: any) => String(c.name) === "department_id");
    if (!hasWsDept) {
      this.db.exec("ALTER TABLE runtime_workspaces ADD COLUMN department_id TEXT NOT NULL DEFAULT '';");
    }
    const row003 = this.db.prepare("SELECT version FROM schema_migrations WHERE version = ?").get("003");
    if (!row003) {
      const checksum003 = crypto
        .createHash("sha256")
        .update("ALTER TABLE runtime_workspaces ADD COLUMN department_id TEXT NOT NULL DEFAULT '';")
        .digest("hex");
      this.db
        .prepare("INSERT INTO schema_migrations (version, name, checksum, applied_at) VALUES (?, ?, ?, ?)")
        .run("003", "003_runtime_workspace_department.sql", checksum003, utcNowIso());
    }
    // Incremental migration 004 (v2.3 P2/P5): artifact_role + runtime_check_receipts + runtime_worker_heartbeats
    const artCols = this.db.prepare("PRAGMA table_info(runtime_artifacts)").all();
    const hasArtRole = artCols.some((c: any) => String(c.name) === "artifact_role");
    if (!hasArtRole) {
      this.db.exec("ALTER TABLE runtime_artifacts ADD COLUMN artifact_role TEXT NOT NULL DEFAULT 'primary_report';");
    }
    const migration004Sql = `
      CREATE TABLE IF NOT EXISTS runtime_check_receipts (
        id TEXT PRIMARY KEY,
        run_id TEXT NOT NULL,
        task_id TEXT NOT NULL,
        task_revision INTEGER NOT NULL DEFAULT 1,
        check_name TEXT NOT NULL,
        check_kind TEXT NOT NULL DEFAULT 'MACHINE',
        passed INTEGER NOT NULL DEFAULT 0,
        command TEXT NOT NULL DEFAULT '',
        exit_code INTEGER,
        artifact_sha256 TEXT NOT NULL DEFAULT '',
        reviewer_actor TEXT NOT NULL DEFAULT '',
        output_digest TEXT NOT NULL DEFAULT '',
        detail TEXT NOT NULL DEFAULT '',
        recorded_at TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_check_receipts_run ON runtime_check_receipts (run_id, check_name);
      CREATE TABLE IF NOT EXISTS runtime_worker_heartbeats (
        owner_id TEXT PRIMARY KEY,
        updated_at TEXT NOT NULL
      );
    `;
    this.db.exec(migration004Sql);
    const row004 = this.db.prepare("SELECT version FROM schema_migrations WHERE version = ?").get("004");
    if (!row004) {
      const checksum004 = crypto.createHash("sha256").update(migration004Sql).digest("hex");
      this.db
        .prepare("INSERT INTO schema_migrations (version, name, checksum, applied_at) VALUES (?, ?, ?, ?)")
        .run("004", "004_runtime_check_receipts_and_roles.sql", checksum004, utcNowIso());
    }

    // Incremental migration 005 (v2.4):
    // - work_dispatch_idempotency table (atomic reservation BEFORE creating tasks/assignments; per-dept child keys)
    // - artifact_catalog_sha256, execution_id, commit_sha, tree_digest on runtime_check_receipts
    const chkCols = this.db.prepare("PRAGMA table_info(runtime_check_receipts)").all();
    const chkColNames = new Set(chkCols.map((c: any) => String(c.name)));
    if (!chkColNames.has("artifact_catalog_sha256")) {
      this.db.exec("ALTER TABLE runtime_check_receipts ADD COLUMN artifact_catalog_sha256 TEXT NOT NULL DEFAULT '';");
    }
    if (!chkColNames.has("execution_id")) {
      this.db.exec("ALTER TABLE runtime_check_receipts ADD COLUMN execution_id TEXT NOT NULL DEFAULT '';");
    }
    if (!chkColNames.has("commit_sha")) {
      this.db.exec("ALTER TABLE runtime_check_receipts ADD COLUMN commit_sha TEXT NOT NULL DEFAULT '';");
    }
    if (!chkColNames.has("tree_digest")) {
      this.db.exec("ALTER TABLE runtime_check_receipts ADD COLUMN tree_digest TEXT NOT NULL DEFAULT '';");
    }
    const migration005Sql = `
      CREATE TABLE IF NOT EXISTS work_dispatch_idempotency (
        scope TEXT NOT NULL,
        idempotency_key TEXT NOT NULL,
        request_hash TEXT NOT NULL,
        state TEXT NOT NULL DEFAULT 'IN_PROGRESS',
        owner_id TEXT NOT NULL DEFAULT '',
        lease_until TEXT,
        partial_state_json TEXT NOT NULL DEFAULT '{}',
        response_json TEXT,
        http_status INTEGER NOT NULL DEFAULT 200,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        PRIMARY KEY (scope, idempotency_key)
      );
      CREATE INDEX IF NOT EXISTS idx_work_idem_updated ON work_dispatch_idempotency (updated_at);
    `;
    this.db.exec(migration005Sql);
    const wIdemCols = this.db.prepare("PRAGMA table_info(work_dispatch_idempotency)").all();
    const wIdemColNames = new Set(wIdemCols.map((c: any) => String(c.name)));
    if (!wIdemColNames.has("owner_id")) {
      this.db.exec("ALTER TABLE work_dispatch_idempotency ADD COLUMN owner_id TEXT NOT NULL DEFAULT '';");
    }
    if (!wIdemColNames.has("lease_until")) {
      this.db.exec("ALTER TABLE work_dispatch_idempotency ADD COLUMN lease_until TEXT;");
    }
    const row005 = this.db.prepare("SELECT version FROM schema_migrations WHERE version = ?").get("005");
    if (!row005) {
      const checksum005 = crypto.createHash("sha256").update(migration005Sql).digest("hex");
      this.db
        .prepare("INSERT INTO schema_migrations (version, name, checksum, applied_at) VALUES (?, ?, ?, ?)")
        .run("005", "005_v24_work_idempotency_and_verifier_receipts.sql", checksum005, utcNowIso());
    }
  }

  close(): void {
    try {
      this.db.close();
    } catch {}
  }

  withTransaction<T>(fn: () => T): T {
    const isOuter = this.txDepth === 0;
    const spName = `sp_${this.txDepth}`;
    if (isOuter) {
      this.db.exec("BEGIN IMMEDIATE;");
    } else {
      this.db.exec(`SAVEPOINT ${spName};`);
    }
    this.txDepth += 1;
    try {
      const res = fn();
      this.txDepth -= 1;
      if (isOuter) {
        this.db.exec("COMMIT;");
      } else {
        this.db.exec(`RELEASE SAVEPOINT ${spName};`);
      }
      return res;
    } catch (err) {
      this.txDepth -= 1;
      try {
        if (isOuter) {
          this.db.exec("ROLLBACK;");
        } else {
          this.db.exec(`ROLLBACK TO SAVEPOINT ${spName};`);
          this.db.exec(`RELEASE SAVEPOINT ${spName};`);
        }
      } catch {}
      throw err;
    }
  }

  /* -------- HOSTS -------- */
  upsertHost(host: Omit<RuntimeHostRecord, "last_seen"> & { secret_ref?: string }): RuntimeHostRecord {
    const now = utcNowIso();
    this.db
      .prepare(
        `INSERT INTO runtime_hosts (host_id, backend, version, capability_snapshot, secret_ref, health_status, last_seen, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(host_id) DO UPDATE SET
           backend=excluded.backend,
           version=excluded.version,
           capability_snapshot=excluded.capability_snapshot,
           health_status=excluded.health_status,
           last_seen=excluded.last_seen,
           updated_at=excluded.updated_at`
      )
      .run(
        host.host_id,
        host.backend,
        host.version,
        JSON.stringify(host.capability_snapshot),
        host.secret_ref || "",
        host.health_status,
        now,
        now,
        now
      );
    return { ...host, last_seen: now };
  }

  listHosts(): RuntimeHostRecord[] {
    const rows = this.db.prepare("SELECT * FROM runtime_hosts ORDER BY host_id ASC").all();
    return rows.map((r) => ({
      host_id: r.host_id,
      backend: r.backend,
      version: r.version,
      capability_snapshot: parseJsonCol(r.capability_snapshot, {} as any),
      health_status: r.health_status,
      last_seen: r.last_seen,
    }));
  }

  /* -------- COMMANDS & IDEMPOTENCY (AC-02, AC-24) -------- */
  findCommandByIdempotency(
    companyId: string,
    actorId: string,
    operation: string,
    idempotencyKey: string
  ): RuntimeCommandRecord | null {
    const r = this.db
      .prepare(
        "SELECT * FROM runtime_commands WHERE company_id = ? AND actor_id = ? AND operation = ? AND idempotency_key = ?"
      )
      .get(companyId, actorId, operation, idempotencyKey);
    return r ? this.mapCommand(r) : null;
  }

  getCommand(commandId: string): RuntimeCommandRecord | null {
    const r = this.db.prepare("SELECT * FROM runtime_commands WHERE id = ?").get(commandId);
    return r ? this.mapCommand(r) : null;
  }

  private mapCommand(r: any): RuntimeCommandRecord {
    return {
      id: r.id,
      company_id: r.company_id,
      actor_id: r.actor_id,
      operation: r.operation,
      idempotency_key: r.idempotency_key,
      request_hash: r.request_hash,
      payload_json: parseJsonCol(r.payload_json, {}),
      run_id: r.run_id ?? null,
      target_session_id: r.target_session_id ?? null,
      target_turn_id: r.target_turn_id ?? null,
      successor_run_id: r.successor_run_id ?? null,
      dispatch_state: r.dispatch_state,
      backend_receipt: parseJsonCol(r.backend_receipt, null),
      result_json: parseJsonCol(r.result_json, null),
      error_code: r.error_code || "",
      error_message: r.error_message || "",
      version: Number(r.version || 1),
      created_at: r.created_at,
      updated_at: r.updated_at,
    };
  }

  createCommand(input: {
    company_id: string;
    actor_id: string;
    operation: string;
    idempotency_key: string;
    request_hash: string;
    payload_json: Record<string, any>;
    run_id?: string | null;
    target_session_id?: string | null;
    target_turn_id?: string | null;
    dispatch_state?: CommandState;
  }): { command: RuntimeCommandRecord; replayed: boolean } {
    return this.withTransaction(() => {
      const existing = this.findCommandByIdempotency(
        input.company_id,
        input.actor_id,
        input.operation,
        input.idempotency_key
      );
      if (existing) {
        if (existing.request_hash !== input.request_hash) {
          throw new RuntimeApiError(
            409,
            "IDEMPOTENCY_CONFLICT",
            `Idempotency-Key '${input.idempotency_key}' đã được sử dụng với nội dung request khác.`
          );
        }
        return { command: existing, replayed: true };
      }
      const id = genId("CMD");
      const now = utcNowIso();
      this.db
        .prepare(
          `INSERT INTO runtime_commands (id, company_id, actor_id, operation, idempotency_key, request_hash, payload_json, run_id, target_session_id, target_turn_id, dispatch_state, version, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?)`
        )
        .run(
          id,
          input.company_id,
          input.actor_id,
          input.operation,
          input.idempotency_key,
          input.request_hash,
          JSON.stringify(input.payload_json),
          input.run_id ?? null,
          input.target_session_id ?? null,
          input.target_turn_id ?? null,
          input.dispatch_state || "ACCEPTED",
          now,
          now
        );
      return { command: this.getCommand(id)!, replayed: false };
    });
  }

  updateCommand(
    commandId: string,
    patch: {
      dispatch_state?: CommandState;
      run_id?: string | null;
      target_session_id?: string | null;
      target_turn_id?: string | null;
      successor_run_id?: string | null;
      backend_receipt?: Record<string, any> | null;
      result_json?: Record<string, any> | null;
      error_code?: string;
      error_message?: string;
    }
  ): RuntimeCommandRecord {
    const cur = this.getCommand(commandId);
    if (!cur) throw new RuntimeApiError(404, "RESOURCE_NOT_FOUND", `Không tìm thấy command '${commandId}'.`);
    const now = utcNowIso();
    this.db
      .prepare(
        `UPDATE runtime_commands
         SET dispatch_state = ?, run_id = ?, target_session_id = ?, target_turn_id = ?, successor_run_id = ?,
             backend_receipt = ?, result_json = ?, error_code = ?, error_message = ?, version = version + 1, updated_at = ?
         WHERE id = ?`
      )
      .run(
        patch.dispatch_state ?? cur.dispatch_state,
        patch.run_id !== undefined ? patch.run_id : cur.run_id,
        patch.target_session_id !== undefined ? patch.target_session_id : cur.target_session_id,
        patch.target_turn_id !== undefined ? patch.target_turn_id : cur.target_turn_id,
        patch.successor_run_id !== undefined ? patch.successor_run_id : cur.successor_run_id,
        patch.backend_receipt !== undefined ? JSON.stringify(patch.backend_receipt) : JSON.stringify(cur.backend_receipt),
        patch.result_json !== undefined ? JSON.stringify(patch.result_json) : JSON.stringify(cur.result_json),
        patch.error_code ?? cur.error_code,
        patch.error_message ?? cur.error_message,
        now,
        commandId
      );
    return this.getCommand(commandId)!;
  }

  /* -------- RUNS + ATOMIC CLAIMS & FENCING TOKENS (AC-02, AC-04, AC-23) -------- */
  private mapRun(r: any): RuntimeRunRecord {
    return {
      id: r.id,
      task_id: r.task_id,
      task_revision: Number(r.task_revision || 1),
      attempt_no: Number(r.attempt_no || 1),
      runtime: r.runtime as RuntimeBackendKind,
      host_id: r.host_id,
      department_id: r.department_id || "",
      employee_id: r.employee_id || "",
      session_id: r.session_id ?? null,
      external_turn_id: r.external_turn_id ?? null,
      workspace_id: r.workspace_id ?? null,
      parent_run_id: r.parent_run_id ?? null,
      origin_run_id: r.origin_run_id ?? null,
      run_state: r.run_state as RunState,
      acceptance_state: r.acceptance_state as AcceptanceState,
      observation_state: r.observation_state as ObservationState,
      actor: r.actor || "",
      policy_snapshot: parseJsonCol(r.policy_snapshot, {}),
      deadline: r.deadline ?? null,
      version: Number(r.version || 1),
      last_event_seq: Number(r.last_event_seq || 0),
      error_code: r.error_code || "",
      error_message: r.error_message || "",
      created_at: r.created_at,
      started_at: r.started_at ?? null,
      finished_at: r.finished_at ?? null,
      updated_at: r.updated_at,
    };
  }

  getRun(runId: string): RuntimeRunRecord | null {
    const r = this.db.prepare("SELECT * FROM runtime_runs WHERE id = ?").get(runId);
    return r ? this.mapRun(r) : null;
  }

  listRuns(filters: {
    task_id?: string;
    state?: string;
    department_id?: string;
    allowed_departments?: string[] | "*";
    parent_run_id?: string;
    limit?: number;
  } = {}): RuntimeRunRecord[] {
    const clauses: string[] = [];
    const params: any[] = [];
    if (filters.allowed_departments && filters.allowed_departments !== "*") {
      if (filters.allowed_departments.length === 0) return [];
      const placeholders = filters.allowed_departments.map(() => "?").join(", ");
      clauses.push(`department_id IN (${placeholders})`);
      params.push(...filters.allowed_departments);
    }
    if (filters.task_id) {
      clauses.push("task_id = ?");
      params.push(filters.task_id);
    }
    if (filters.state) {
      clauses.push("run_state = ?");
      params.push(filters.state);
    }
    if (filters.department_id) {
      clauses.push("department_id = ?");
      params.push(filters.department_id);
    }
    if (filters.parent_run_id) {
      clauses.push("parent_run_id = ?");
      params.push(filters.parent_run_id);
    }
    const where = clauses.length > 0 ? `WHERE ${clauses.join(" AND ")}` : "";
    const lim = Math.min(200, Math.max(1, Number(filters.limit || 50)));
    params.push(lim);
    const rows = this.db
      .prepare(`SELECT * FROM runtime_runs ${where} ORDER BY created_at DESC, id DESC LIMIT ?`)
      .all(...params);
    return rows.map((r) => this.mapRun(r));
  }

  listQueuedRuns(limit = 20): RuntimeRunRecord[] {
    const rows = this.db
      .prepare("SELECT * FROM runtime_runs WHERE run_state = 'QUEUED' ORDER BY created_at ASC, id ASC LIMIT ?")
      .all(Math.min(100, Math.max(1, limit)));
    return rows.map((r) => this.mapRun(r));
  }

  findLatestCommandForRun(runId: string, operation?: string): RuntimeCommandRecord | null {
    const row = operation
      ? this.db
          .prepare("SELECT * FROM runtime_commands WHERE run_id = ? AND operation = ? ORDER BY created_at DESC LIMIT 1")
          .get(runId, operation)
      : this.db
          .prepare("SELECT * FROM runtime_commands WHERE run_id = ? ORDER BY created_at DESC LIMIT 1")
          .get(runId);
    return row ? this.mapCommand(row) : null;
  }

  countActiveRuns(excludeRunId?: string): number {
    const row = excludeRunId
      ? this.db
          .prepare(
            "SELECT COUNT(*) AS cnt FROM runtime_runs WHERE id != ? AND run_state IN ('STARTING','RUNNING','WAITING_PERMISSION','CANCEL_REQUESTED','RECONCILING')"
          )
          .get(excludeRunId)
      : this.db
          .prepare(
            "SELECT COUNT(*) AS cnt FROM runtime_runs WHERE run_state IN ('STARTING','RUNNING','WAITING_PERMISSION','CANCEL_REQUESTED','RECONCILING')"
          )
          .get();
    return Number(row?.cnt || 0);
  }

  /**
   * Atomically reserves a concurrency slot and transitions QUEUED -> STARTING inside BEGIN IMMEDIATE (F-07 / PROBE-08).
   * Guarantees concurrent active runs NEVER exceed `max_concurrent`!
   */
  reserveDispatchSlot(params: {
    run_id: string;
    task_id: string;
    owner_id: string;
    fencing_token: number;
    max_concurrent: number;
    throw_on_capacity?: boolean;
  }): { acquired: boolean; run: RuntimeRunRecord; active_count: number } {
    return this.withTransaction(() => {
      const cur = this.getRun(params.run_id);
      if (!cur) {
        throw new RuntimeApiError(404, "RESOURCE_NOT_FOUND", `Không tìm thấy run '${params.run_id}'.`);
      }
      this.assertFencingToken(params.task_id, params.fencing_token, {
        ownerId: params.owner_id,
        runId: cur.id,
        checkExpiry: true,
      });
      const activeCount = this.countActiveRuns(cur.id);
      if (activeCount >= params.max_concurrent) {
        if (params.throw_on_capacity) {
          throw new RuntimeApiError(
            429,
            "CAPACITY_LIMIT",
            `Đã đạt trần concurrency tối đa (${activeCount}/${params.max_concurrent}) — giữ run '${cur.id}' ở QUEUED.`
          );
        }
        this.appendEventInternal(
          cur.id,
          "DISPATCH_DEFERRED_CAPACITY",
          `cap:${cur.id}:${activeCount}:${params.max_concurrent}`,
          null,
          { active_count: activeCount, max_concurrent: params.max_concurrent }
        );
        return { acquired: false, run: this.getRun(cur.id)!, active_count: activeCount };
      }
      const started = this.transitionRun(cur.id, {
        run_state: "STARTING",
        fencing_token: params.fencing_token,
        owner_id: params.owner_id,
        event_type: "RUN_STARTING",
        event_payload: {
          owner_id: params.owner_id,
          fencing_token: params.fencing_token,
          active_slot: activeCount + 1,
          max_concurrent: params.max_concurrent,
        },
      });
      return { acquired: true, run: started, active_count: activeCount + 1 };
    });
  }

  /**
   * Atomically checks idempotency -> active task claim -> creates run + command + initial claim in ONE transaction!
   */
  createRunWithIdempotentCommand(input: {
    company_id: string;
    actor_id: string;
    idempotency_key: string;
    request_hash: string;
    task_id: string;
    task_revision: number;
    runtime: RuntimeBackendKind;
    host_id: string;
    department_id: string;
    employee_id: string;
    workspace_id?: string | null;
    parent_run_id?: string | null;
    origin_run_id?: string | null;
    policy_snapshot: Record<string, any>;
    deadline?: string | null;
    payload_json: Record<string, any>;
    owner_id?: string;
    lease_ms?: number;
    skip_claim?: boolean;
  }): { run: RuntimeRunRecord; command: RuntimeCommandRecord; replayed: boolean; fencing_token: number } {
    return this.withTransaction(() => {
      const existingCmd = this.findCommandByIdempotency(
        input.company_id,
        input.actor_id,
        "CREATE_RUN",
        input.idempotency_key
      );
      if (existingCmd) {
        if (existingCmd.request_hash !== input.request_hash) {
          throw new RuntimeApiError(
            409,
            "IDEMPOTENCY_CONFLICT",
            `Idempotency-Key '${input.idempotency_key}' đã tồn tại với payload khác.`
          );
        }
        const existingRun = existingCmd.run_id ? this.getRun(existingCmd.run_id) : null;
        if (!existingRun) {
          throw new RuntimeApiError(409, "IDEMPOTENCY_CONFLICT", "Command cũ không có run liên kết.");
        }
        const claim = this.getTaskClaim(existingRun.task_id);
        return {
          run: existingRun,
          command: existingCmd,
          replayed: true,
          fencing_token: claim?.fencing_token || 1,
        };
      }

      // Invariant 1 & NEW-HIGH-03: Reap expired crashed external claims (e.g. legacy-runner) before checking!
      if (!input.skip_claim) {
        this.reapExpiredExternalClaims(input.task_id);
        const existingClaim = this.getTaskClaim(input.task_id);
        if (existingClaim) {
          throw new RuntimeApiError(
            409,
            "ACTIVE_RUN_EXISTS",
            `Task '${input.task_id}' đang có run '${existingClaim.run_id}' chưa kết thúc/nghiệm thu.`,
            { extra: { run_id: existingClaim.run_id } }
          );
        }
      }

      const maxRow = this.db
        .prepare("SELECT COALESCE(MAX(attempt_no), 0) AS max_att FROM runtime_runs WHERE task_id = ?")
        .get(input.task_id);
      const attemptNo = Number(maxRow?.max_att || 0) + 1;
      const runId = genId("RUN");
      const cmdId = genId("CMD");
      const now = utcNowIso();
      const leaseUntil = new Date(Date.now() + (input.lease_ms || 30_000)).toISOString();

      this.db
        .prepare(
          `INSERT INTO runtime_runs (
             id, task_id, task_revision, attempt_no, runtime, host_id, department_id, employee_id,
             workspace_id, parent_run_id, origin_run_id, run_state, acceptance_state, observation_state,
             actor, policy_snapshot, deadline, version, last_event_seq, created_at, updated_at
           ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'QUEUED', 'NOT_READY', 'FRESH', ?, ?, ?, 1, 0, ?, ?)`
        )
        .run(
          runId,
          input.task_id,
          input.task_revision,
          attemptNo,
          input.runtime,
          input.host_id,
          input.department_id,
          input.employee_id,
          input.workspace_id ?? null,
          input.parent_run_id ?? null,
          input.origin_run_id ?? runId,
          input.actor_id,
          JSON.stringify(input.policy_snapshot),
          input.deadline ?? null,
          now,
          now
        );

      let fencingToken = 1;
      if (!input.skip_claim) {
        this.db
          .prepare(
            `INSERT INTO runtime_claims (task_id, run_id, owner_id, lease_until, fencing_token, updated_at)
             VALUES (?, ?, ?, ?, 1, ?)`
          )
          .run(input.task_id, runId, input.owner_id || "coordinator:primary", leaseUntil, now);
      } else {
        fencingToken = 0;
      }

      this.db
        .prepare(
          `INSERT INTO runtime_commands (
             id, company_id, actor_id, operation, idempotency_key, request_hash, payload_json,
             run_id, dispatch_state, result_json, version, created_at, updated_at
           ) VALUES (?, ?, ?, 'CREATE_RUN', ?, ?, ?, ?, 'ACCEPTED', ?, 1, ?, ?)`
        )
        .run(
          cmdId,
          input.company_id,
          input.actor_id,
          input.idempotency_key,
          input.request_hash,
          JSON.stringify(input.payload_json),
          runId,
          JSON.stringify({ run_id: runId, run_state: "QUEUED", attempt_no: attemptNo }),
          now,
          now
        );

      this.appendEventInternal(runId, "RUN_QUEUED", `init:${runId}`, null, {
        task_id: input.task_id,
        attempt_no: attemptNo,
        runtime: input.runtime,
        actor: input.actor_id,
      });

      return {
        run: this.getRun(runId)!,
        command: this.getCommand(cmdId)!,
        replayed: false,
        fencing_token: fencingToken,
      };
    });
  }

  getTaskClaim(taskId: string): { task_id: string; run_id: string; owner_id: string; lease_until: string; fencing_token: number } | null {
    const r = this.db.prepare("SELECT * FROM runtime_claims WHERE task_id = ?").get(taskId);
    if (!r) return null;
    return {
      task_id: r.task_id,
      run_id: r.run_id,
      owner_id: r.owner_id,
      lease_until: r.lease_until,
      fencing_token: Number(r.fencing_token),
    };
  }

  /**
   * NEW-HIGH-03: Evicts expired external claims (e.g. crashed `legacy-runner` / `LEGACY-*` claims with no row in `runtime_runs`)
   * so a server crash can NEVER permanently deadlock a task!
   */
  reapExpiredExternalClaims(taskId?: string): number {
    const now = utcNowIso();
    const info = taskId
      ? this.db
          .prepare(
            `DELETE FROM runtime_claims
             WHERE task_id = ?
               AND lease_until <= ?
               AND (owner_id = 'legacy-runner' OR run_id LIKE 'LEGACY-%')
               AND NOT EXISTS (SELECT 1 FROM runtime_runs r WHERE r.id = runtime_claims.run_id)`
          )
          .run(taskId, now)
      : this.db
          .prepare(
            `DELETE FROM runtime_claims
             WHERE lease_until <= ?
               AND (owner_id = 'legacy-runner' OR run_id LIKE 'LEGACY-%')
               AND NOT EXISTS (SELECT 1 FROM runtime_runs r WHERE r.id = runtime_claims.run_id)`
          )
          .run(now);
    return Number(info?.changes || 0);
  }

  /**
   * CRIT-04 & NEW-HIGH-03: Atomic cross-engine task claim for explicit legacy runner invocations.
   * Ensures legacy runner and Runtime Coordinator v2 share ONE mutual-exclusion lock in SQLite,
   * while automatically reaping expired external claims on retry!
   */
  acquireExternalTaskClaim(
    taskId: string,
    externalRunId: string,
    ownerId = "legacy-runner",
    leaseMs = 600_000
  ): { ok: true; fencing_token: number } | { ok: false; existing_run_id: string; existing_owner: string } {
    return this.withTransaction(() => {
      this.reapExpiredExternalClaims(taskId);
      const existing = this.getTaskClaim(taskId);
      if (existing) {
        return { ok: false as const, existing_run_id: existing.run_id, existing_owner: existing.owner_id };
      }
      const now = utcNowIso();
      const leaseUntil = new Date(Date.now() + Math.max(50, leaseMs)).toISOString();
      this.db
        .prepare(
          `INSERT INTO runtime_claims (task_id, run_id, owner_id, lease_until, fencing_token, updated_at)
           VALUES (?, ?, ?, ?, 1, ?)`
        )
        .run(taskId, externalRunId, ownerId, leaseUntil, now);
      return { ok: true as const, fencing_token: 1 };
    });
  }

  releaseExternalTaskClaim(taskId: string, externalRunId: string): boolean {
    const info = this.db
      .prepare("DELETE FROM runtime_claims WHERE task_id = ? AND run_id = ?")
      .run(taskId, externalRunId);
    return Number(info?.changes || 0) > 0;
  }

  /**
   * Takeover expired lease (AC-04): increments fencing_token atomically so stale worker writes are rejected!
   */
  takeoverExpiredClaim(taskId: string, newOwnerId: string, leaseMs = 30_000): {
    acquired: boolean;
    fencing_token: number;
    run_id?: string;
  } {
    return this.withTransaction(() => {
      const claim = this.getTaskClaim(taskId);
      if (!claim) return { acquired: false, fencing_token: 0 };
      const nowIso = utcNowIso();
      if (claim.owner_id !== newOwnerId && Date.parse(claim.lease_until) > Date.now()) {
        return { acquired: false, fencing_token: claim.fencing_token, run_id: claim.run_id };
      }
      const nextToken = claim.fencing_token + 1;
      const nextLease = new Date(Date.now() + leaseMs).toISOString();
      this.db
        .prepare("UPDATE runtime_claims SET owner_id = ?, lease_until = ?, fencing_token = ?, updated_at = ? WHERE task_id = ?")
        .run(newOwnerId, nextLease, nextToken, nowIso, taskId);
      return { acquired: true, fencing_token: nextToken, run_id: claim.run_id };
    });
  }

  renewClaim(taskId: string, ownerId: string, fencingToken: number, leaseMs = 30_000): boolean {
    const nextLease = new Date(Date.now() + leaseMs).toISOString();
    const res = this.db
      .prepare(
        "UPDATE runtime_claims SET lease_until = ?, updated_at = ? WHERE task_id = ? AND owner_id = ? AND fencing_token = ?"
      )
      .run(nextLease, utcNowIso(), taskId, ownerId, fencingToken);
    return res.changes === 1;
  }

  assertFencingToken(
    taskId: string,
    expectedToken: number,
    opts: { ownerId?: string; runId?: string; checkExpiry?: boolean } = {}
  ): void {
    const claim = this.getTaskClaim(taskId);
    if (!claim || claim.fencing_token !== expectedToken) {
      throw new RuntimeApiError(
        409,
        "VERSION_CONFLICT",
        `Fencing token cũ (${expectedToken}) bị từ chối cho task '${taskId}' (token hiện tại: ${claim?.fencing_token ?? "none"}).`
      );
    }
    if (opts.ownerId && claim.owner_id !== opts.ownerId) {
      throw new RuntimeApiError(
        409,
        "VERSION_CONFLICT",
        `Owner '${opts.ownerId}' không còn giữ claim cho task '${taskId}' (owner hiện tại: '${claim.owner_id}').`
      );
    }
    if (opts.runId && claim.run_id !== opts.runId) {
      throw new RuntimeApiError(
        409,
        "VERSION_CONFLICT",
        `Claim cho task '${taskId}' thuộc run '${claim.run_id}', không khớp run '${opts.runId}'.`
      );
    }
    if (opts.checkExpiry && Date.parse(claim.lease_until) <= Date.now()) {
      throw new RuntimeApiError(
        409,
        "VERSION_CONFLICT",
        `Lease của task '${taskId}' đã hết hạn (${claim.lease_until}) — yêu cầu renew/takeover trước khi ghi.`
      );
    }
  }

  releaseTaskClaim(taskId: string, runId?: string): void {
    if (runId) {
      this.db.prepare("DELETE FROM runtime_claims WHERE task_id = ? AND run_id = ?").run(taskId, runId);
    } else {
      this.db.prepare("DELETE FROM runtime_claims WHERE task_id = ?").run(taskId);
    }
  }

  transferTaskClaimToSuccessor(taskId: string, oldRunId: string, newRunId: string, ownerId: string, leaseMs = 30_000): number {
    return this.withTransaction(() => {
      const claim = this.getTaskClaim(taskId);
      const nextToken = (claim?.fencing_token || 0) + 1;
      const now = utcNowIso();
      const leaseUntil = new Date(Date.now() + leaseMs).toISOString();
      if (claim) {
        if (claim.run_id !== oldRunId) {
          throw new RuntimeApiError(409, "STALE_TARGET", `Claim của task '${taskId}' đã chuyển sang run '${claim.run_id}'.`);
        }
        this.db
          .prepare("UPDATE runtime_claims SET run_id = ?, owner_id = ?, lease_until = ?, fencing_token = ?, updated_at = ? WHERE task_id = ?")
          .run(newRunId, ownerId, leaseUntil, nextToken, now, taskId);
      } else {
        this.db
          .prepare("INSERT INTO runtime_claims (task_id, run_id, owner_id, lease_until, fencing_token, updated_at) VALUES (?, ?, ?, ?, ?, ?)")
          .run(taskId, newRunId, ownerId, leaseUntil, nextToken, now);
      }
      return nextToken;
    });
  }

  /* -------- SESSION CLAIMS (Invariant 2: one active foreground turn per session, F-07) -------- */
  acquireSessionClaim(
    sessionId: string,
    runId: string,
    ownerId: string,
    leaseMs = 30_000,
    opts: { reconciled?: boolean } = {}
  ): boolean {
    return this.withTransaction(() => {
      const existing = this.db.prepare("SELECT * FROM runtime_session_claims WHERE session_id = ?").get(sessionId);
      const now = utcNowIso();
      const leaseUntil = new Date(Date.now() + leaseMs).toISOString();
      if (!existing) {
        this.db
          .prepare(
            "INSERT INTO runtime_session_claims (session_id, run_id, owner_id, lease_until, fencing_token, updated_at) VALUES (?, ?, ?, ?, 1, ?)"
          )
          .run(sessionId, runId, ownerId, leaseUntil, now);
        return true;
      }
      if (existing.run_id === runId) {
        this.db
          .prepare("UPDATE runtime_session_claims SET owner_id = ?, lease_until = ?, updated_at = ? WHERE session_id = ?")
          .run(ownerId, leaseUntil, now, sessionId);
        return true;
      }
      if (Date.parse(existing.lease_until) <= Date.now()) {
        // F-07: Expired lease does NOT prove backend stopped! Only reuse if previous run is terminal OR explicitly reconciled!
        const prevRun = this.getRun(existing.run_id);
        const prevTerminal = !prevRun || ["SUCCEEDED", "FAILED", "CANCELLED"].includes(prevRun.run_state);
        if (!prevTerminal && !opts.reconciled) {
          return false;
        }
        this.db
          .prepare(
            "UPDATE runtime_session_claims SET run_id = ?, owner_id = ?, lease_until = ?, fencing_token = fencing_token + 1, updated_at = ? WHERE session_id = ?"
          )
          .run(runId, ownerId, leaseUntil, now, sessionId);
        return true;
      }
      return false;
    });
  }

  releaseSessionClaim(sessionId: string, runId?: string): void {
    if (runId) {
      this.db.prepare("DELETE FROM runtime_session_claims WHERE session_id = ? AND run_id = ?").run(sessionId, runId);
    } else {
      this.db.prepare("DELETE FROM runtime_session_claims WHERE session_id = ?").run(sessionId);
    }
  }

  /* -------- TRANSITION RUN WITH CAS VERSION & OPTIONAL FENCING TOKEN -------- */
  transitionRun(
    runId: string,
    patch: {
      run_state?: RunState;
      acceptance_state?: AcceptanceState;
      observation_state?: ObservationState;
      session_id?: string | null;
      external_turn_id?: string | null;
      workspace_id?: string | null;
      error_code?: string;
      error_message?: string;
      expected_version?: number;
      fencing_token?: number;
      owner_id?: string;
      event_type?: string;
      event_payload?: Record<string, any>;
      source_event_key?: string | null;
    }
  ): RuntimeRunRecord {
    return this.withTransaction(() => {
      const cur = this.getRun(runId);
      if (!cur) throw new RuntimeApiError(404, "RESOURCE_NOT_FOUND", `Không tìm thấy run '${runId}'.`);
      if (patch.expected_version !== undefined && cur.version !== patch.expected_version) {
        throw new RuntimeApiError(
          409,
          "VERSION_CONFLICT",
          `Run '${runId}' đang ở version ${cur.version}, không khớp expected_version ${patch.expected_version}.`
        );
      }
      if (patch.fencing_token !== undefined) {
        this.assertFencingToken(cur.task_id, patch.fencing_token, {
          ownerId: patch.owner_id,
          runId: cur.id,
        });
      }

      const nextState = patch.run_state ?? cur.run_state;
      assertRunTransition(cur.run_state, nextState);

      const nextAcc = patch.acceptance_state ?? cur.acceptance_state;
      if (!canTransitionAcceptance(cur.acceptance_state, nextAcc)) {
        throw new RuntimeApiError(409, "VERSION_CONFLICT", `Invalid acceptance transition ${cur.acceptance_state} -> ${nextAcc}`);
      }

      const now = utcNowIso();
      const startedAt = cur.started_at || (nextState === "RUNNING" ? now : null);
      const finishedAt =
        cur.finished_at || (nextState === "SUCCEEDED" || nextState === "FAILED" || nextState === "CANCELLED" ? now : null);

      this.db
        .prepare(
          `UPDATE runtime_runs
           SET run_state = ?, acceptance_state = ?, observation_state = ?,
               session_id = ?, external_turn_id = ?, workspace_id = ?,
               error_code = ?, error_message = ?,
               started_at = ?, finished_at = ?, version = version + 1, updated_at = ?
           WHERE id = ? AND version = ?`
        )
        .run(
          nextState,
          nextAcc,
          patch.observation_state ?? cur.observation_state,
          patch.session_id !== undefined ? patch.session_id : cur.session_id,
          patch.external_turn_id !== undefined ? patch.external_turn_id : cur.external_turn_id,
          patch.workspace_id !== undefined ? patch.workspace_id : cur.workspace_id,
          patch.error_code ?? cur.error_code,
          patch.error_message ?? cur.error_message,
          startedAt,
          finishedAt,
          now,
          runId,
          cur.version
        );

      if (patch.event_type) {
        this.appendEventInternal(runId, patch.event_type, patch.source_event_key ?? null, null, patch.event_payload || {
          from: cur.run_state,
          to: nextState,
          acceptance_state: nextAcc,
        });
      }

      return this.getRun(runId)!;
    });
  }

  /* -------- SESSIONS -------- */
  upsertSession(input: {
    id?: string;
    host_id: string;
    external_agent_id: string;
    employee_id: string;
    department_id: string;
    workspace_id?: string | null;
    provider: string;
    model: string;
    parent_session_id?: string | null;
    depth?: number;
  }): { id: string; external_agent_id: string; host_id: string } {
    return this.withTransaction(() => {
      const existing = this.db
        .prepare("SELECT * FROM runtime_sessions WHERE host_id = ? AND external_agent_id = ?")
        .get(input.host_id, input.external_agent_id);
      const now = utcNowIso();
      if (existing) {
        this.db.prepare("UPDATE runtime_sessions SET updated_at = ? WHERE id = ?").run(now, existing.id);
        return { id: existing.id, external_agent_id: existing.external_agent_id, host_id: existing.host_id };
      }
      const id = input.id || genId("SES");
      this.db
        .prepare(
          `INSERT INTO runtime_sessions (id, host_id, external_agent_id, employee_id, department_id, workspace_id, provider, model, parent_session_id, depth, status, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'ACTIVE', ?, ?)`
        )
        .run(
          id,
          input.host_id,
          input.external_agent_id,
          input.employee_id,
          input.department_id,
          input.workspace_id ?? null,
          input.provider,
          input.model,
          input.parent_session_id ?? null,
          input.depth || 0,
          now,
          now
        );
      return { id, external_agent_id: input.external_agent_id, host_id: input.host_id };
    });
  }

  getSession(sessionId: string): any | null {
    return this.db.prepare("SELECT * FROM runtime_sessions WHERE id = ?").get(sessionId) || null;
  }

  /* -------- EVENTS & CURSOR OBSERVATION (AC-09) -------- */
  private appendEventInternal(
    runId: string,
    eventType: string,
    sourceEventKey: string | null,
    sourceCursor: string | null,
    payload: Record<string, any>,
    occurredAt?: string
  ): RuntimeEventRecord {
    if (sourceEventKey) {
      const dup = this.db
        .prepare("SELECT * FROM runtime_events WHERE run_id = ? AND source_event_key = ?")
        .get(runId, sourceEventKey);
      if (dup) return this.mapEvent(dup);
    }
    const maxSeqRow = this.db
      .prepare("SELECT COALESCE(MAX(event_seq), 0) AS s FROM runtime_events WHERE run_id = ?")
      .get(runId);
    const nextSeq = Number(maxSeqRow?.s || 0) + 1;
    const now = utcNowIso();
    const id = genId("EVT");
    this.db
      .prepare(
        `INSERT INTO runtime_events (event_id, run_id, event_seq, event_type, source_event_key, source_cursor, payload, occurred_at, received_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(id, runId, nextSeq, eventType, sourceEventKey, sourceCursor, JSON.stringify(payload), occurredAt || now, now);
    this.db.prepare("UPDATE runtime_runs SET last_event_seq = ?, updated_at = ? WHERE id = ?").run(nextSeq, now, runId);
    return {
      event_id: id,
      run_id: runId,
      event_seq: nextSeq,
      event_type: eventType,
      source_event_key: sourceEventKey,
      source_cursor: sourceCursor,
      payload,
      occurred_at: occurredAt || now,
      received_at: now,
    };
  }

  appendEvent(
    runId: string,
    eventType: string,
    payload: Record<string, any>,
    opts: { sourceEventKey?: string | null; sourceCursor?: string | null; occurredAt?: string } = {}
  ): RuntimeEventRecord {
    return this.withTransaction(() =>
      this.appendEventInternal(runId, eventType, opts.sourceEventKey ?? null, opts.sourceCursor ?? null, payload, opts.occurredAt)
    );
  }

  private mapEvent(r: any): RuntimeEventRecord {
    return {
      event_id: r.event_id,
      run_id: r.run_id,
      event_seq: Number(r.event_seq),
      event_type: r.event_type,
      source_event_key: r.source_event_key ?? null,
      source_cursor: r.source_cursor ?? null,
      payload: parseJsonCol(r.payload, {}),
      occurred_at: r.occurred_at,
      received_at: r.received_at,
    };
  }

  listEventsAfter(runId: string, afterSeq = 0, limit = 200): RuntimeEventRecord[] {
    const rows = this.db
      .prepare("SELECT * FROM runtime_events WHERE run_id = ? AND event_seq > ? ORDER BY event_seq ASC LIMIT ?")
      .all(runId, afterSeq, limit);
    return rows.map((r) => this.mapEvent(r));
  }

  getObservation(sessionId: string): {
    session_id: string;
    observer_owner: string;
    source_epoch: number;
    source_seq: number;
    last_cursor: string | null;
    projection_version: number;
    history_complete: boolean;
    last_observed_at: string;
  } | null {
    const r = this.db.prepare("SELECT * FROM runtime_observations WHERE session_id = ?").get(sessionId);
    if (!r) return null;
    return {
      session_id: r.session_id,
      observer_owner: r.observer_owner,
      source_epoch: Number(r.source_epoch || 1),
      source_seq: Number(r.source_seq || 0),
      last_cursor: r.last_cursor ?? null,
      projection_version: Number(r.projection_version || 1),
      history_complete: Boolean(r.history_complete),
      last_observed_at: r.last_observed_at,
    };
  }

  commitObservationEvents(params: {
    session_id: string;
    run_id: string;
    observer_owner: string;
    source_epoch: number;
    source_seq: number;
    last_cursor?: string | null;
    history_complete: boolean;
    events: Array<{
      source_event_key: string;
      source_cursor: string;
      event_type: string;
      payload: Record<string, any>;
      occurred_at: string;
    }>;
  }): { inserted: number; epoch_replaced: boolean; acceptance_invalidated: boolean } {
    return this.withTransaction(() => {
      const prev = this.db.prepare("SELECT * FROM runtime_observations WHERE session_id = ?").get(params.session_id);
      const now = utcNowIso();
      let epochReplaced = false;
      let acceptanceInvalidated = false;
      let projVer = prev ? Number(prev.projection_version || 1) : 1;

      if (prev && params.source_epoch > Number(prev.source_epoch || 1)) {
        epochReplaced = true;
        projVer += 1;
        this.appendEventInternal(params.run_id, "TIMELINE_EPOCH_REPLACED", `epoch:${params.source_epoch}`, null, {
          previous_epoch: prev.source_epoch,
          new_epoch: params.source_epoch,
          projection_version: projVer,
        });

        // F-10: Retire prior artifacts & invalidate prior PASSED acceptance from the replaced timeline epoch!
        const priorArtifacts = this.listArtifactsForRun(params.run_id);
        for (const art of priorArtifacts) {
          const nextValidation = {
            ...art.validation_result,
            superseded_by_epoch: params.source_epoch,
          };
          this.db
            .prepare("UPDATE runtime_artifacts SET validation_result = ? WHERE id = ?")
            .run(JSON.stringify(nextValidation), art.id);
        }
        const curRun = this.getRun(params.run_id);
        if (curRun && curRun.acceptance_state === "PASSED") {
          acceptanceInvalidated = true;
          const prevAccRow = this.db
            .prepare("SELECT id FROM runtime_acceptance WHERE run_id = ? AND decision = 'PASSED' ORDER BY created_at DESC LIMIT 1")
            .get(params.run_id);
          const invalidatedAcceptanceId = prevAccRow ? String(prevAccRow.id) : "";
          this.db
            .prepare("UPDATE runtime_runs SET acceptance_state = 'PENDING', version = version + 1, updated_at = ? WHERE id = ?")
            .run(now, params.run_id);
          this.appendEventInternal(
            params.run_id,
            "ACCEPTANCE_INVALIDATED_BY_EPOCH",
            `acc-inv-epoch:${params.run_id}:${params.source_epoch}`,
            null,
            {
              previous_epoch: prev.source_epoch,
              new_epoch: params.source_epoch,
              invalidated_acceptance_id: invalidatedAcceptanceId,
              reason: "Timeline epoch đã bị thay thế — nghiệm thu cũ hết hiệu lực, cần xuất & nghiệm thu lại.",
            }
          );
          // Priority 4/5 (F-10): Enqueue compensating outbox projection carrying exact run_id + attempt_no + invalidated_acceptance_id!
          this.enqueueOutboxInternal({
            aggregate_id: curRun.task_id,
            aggregate_version: curRun.version + 1,
            target: "AGENT_TASK_PROJECTION",
            payload: {
              task_id: curRun.task_id,
              task_revision: curRun.task_revision,
              attempt_no: curRun.attempt_no,
              department_id: curRun.department_id,
              run_id: curRun.id,
              invalidated_acceptance_id: invalidatedAcceptanceId,
              decision: "INVALIDATED_BY_EPOCH",
              previous_epoch: Number(prev.source_epoch || 1),
              new_epoch: params.source_epoch,
              actor: params.observer_owner,
            },
          });
          // Only re-acquire task claim if NO newer attempt exists for this task (protects newer runs!)
          const newerAttempt = this.db
            .prepare("SELECT id FROM runtime_runs WHERE task_id = ? AND attempt_no > ? LIMIT 1")
            .get(curRun.task_id, curRun.attempt_no);
          const existingClaim = this.getTaskClaim(curRun.task_id);
          if (!existingClaim && !newerAttempt) {
            const nextLease = new Date(Date.now() + 30_000).toISOString();
            this.db
              .prepare(
                "INSERT INTO runtime_claims (task_id, run_id, owner_id, lease_until, fencing_token, updated_at) VALUES (?, ?, ?, ?, 1, ?)"
              )
              .run(curRun.task_id, curRun.id, params.observer_owner, nextLease, now);
          }
        }
      }

      let inserted = 0;
      let latestCursor = params.last_cursor ?? prev?.last_cursor ?? null;
      for (const ev of params.events) {
        if (ev.source_cursor) latestCursor = ev.source_cursor;
        const dup = this.db
          .prepare("SELECT 1 FROM runtime_events WHERE run_id = ? AND source_event_key = ?")
          .get(params.run_id, ev.source_event_key);
        if (!dup) {
          this.appendEventInternal(params.run_id, ev.event_type, ev.source_event_key, ev.source_cursor, ev.payload, ev.occurred_at);
          inserted++;
        }
      }

      this.db
        .prepare(
          `INSERT INTO runtime_observations (session_id, observer_owner, source_epoch, source_seq, last_cursor, projection_version, history_complete, last_observed_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?)
           ON CONFLICT(session_id) DO UPDATE SET
             observer_owner=excluded.observer_owner,
             source_epoch=excluded.source_epoch,
             source_seq=excluded.source_seq,
             last_cursor=excluded.last_cursor,
             projection_version=excluded.projection_version,
             history_complete=excluded.history_complete,
             last_observed_at=excluded.last_observed_at`
        )
        .run(
          params.session_id,
          params.observer_owner,
          params.source_epoch,
          params.source_seq,
          latestCursor,
          projVer,
          params.history_complete ? 1 : 0,
          now
        );

      return { inserted, epoch_replaced: epochReplaced, acceptance_invalidated: acceptanceInvalidated };
    });
  }

  /* -------- WORKSPACES -------- */
  createWorkspace(input: {
    repo_id: string;
    backend_workspace_id?: string;
    kind: WorkspaceKind;
    canonical_path: string;
    base_commit?: string;
    branch?: string;
    task_id: string;
    department_id?: string;
    retention_until?: string | null;
  }): RuntimeWorkspaceRecord {
    const id = genId("WS");
    const now = utcNowIso();
    this.db
      .prepare(
        `INSERT INTO runtime_workspaces (id, repo_id, backend_workspace_id, kind, canonical_path, base_commit, branch, task_id, department_id, lifecycle, version, retention_until, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'ACTIVE', 1, ?, ?, ?)`
      )
      .run(
        id,
        input.repo_id,
        input.backend_workspace_id || id,
        input.kind,
        input.canonical_path,
        input.base_commit || "",
        input.branch || "",
        input.task_id,
        input.department_id || "",
        input.retention_until ?? null,
        now,
        now
      );
    return this.getWorkspace(id)!;
  }

  getWorkspace(id: string): RuntimeWorkspaceRecord | null {
    const r = this.db.prepare("SELECT * FROM runtime_workspaces WHERE id = ?").get(id);
    if (!r) return null;
    return {
      id: r.id,
      repo_id: r.repo_id,
      backend_workspace_id: r.backend_workspace_id,
      kind: r.kind,
      canonical_path: r.canonical_path,
      base_commit: r.base_commit,
      branch: r.branch,
      task_id: r.task_id,
      department_id: r.department_id || "",
      lifecycle: r.lifecycle,
      version: Number(r.version),
      retention_until: r.retention_until ?? null,
      created_at: r.created_at,
      updated_at: r.updated_at,
    };
  }

  listWorkspaces(taskId?: string, allowedDepartments?: string[] | "*"): RuntimeWorkspaceRecord[] {
    const rows = taskId
      ? this.db.prepare("SELECT * FROM runtime_workspaces WHERE task_id = ? ORDER BY created_at DESC").all(taskId)
      : this.db.prepare("SELECT * FROM runtime_workspaces ORDER BY created_at DESC LIMIT 100").all();
    const list = rows.map((r) => this.getWorkspace(r.id)!);
    if (!allowedDepartments || allowedDepartments === "*") return list;
    const allowed = new Set(allowedDepartments);
    return list.filter((ws) => {
      if (ws.department_id) return allowed.has(ws.department_id);
      const wsRuns = this.listRunsByWorkspace(ws.id);
      return wsRuns.length > 0 && wsRuns.every((r) => allowed.has(r.department_id));
    });
  }

  updateWorkspaceLifecycle(id: string, lifecycle: "ACTIVE" | "ARCHIVED" | "CLEANED", expectedVersion?: number): RuntimeWorkspaceRecord {
    return this.withTransaction(() => {
      const cur = this.getWorkspace(id);
      if (!cur) throw new RuntimeApiError(404, "RESOURCE_NOT_FOUND", `Không tìm thấy workspace '${id}'.`);
      if (expectedVersion !== undefined && cur.version !== expectedVersion) {
        throw new RuntimeApiError(409, "VERSION_CONFLICT", `Workspace version ${cur.version} != ${expectedVersion}.`);
      }
      this.db
        .prepare("UPDATE runtime_workspaces SET lifecycle = ?, version = version + 1, updated_at = ? WHERE id = ?")
        .run(lifecycle, utcNowIso(), id);
      return this.getWorkspace(id)!;
    });
  }

  /* -------- ARTIFACTS & ACCEPTANCE (AC-10, AC-12) -------- */
  recordArtifact(input: Omit<RuntimeArtifactRecord, "id" | "created_at">): RuntimeArtifactRecord {
    const id = genId("ART");
    const now = utcNowIso();
    const role = (input.artifact_role || "primary_report").trim() || "primary_report";
    this.db
      .prepare(
        `INSERT INTO runtime_artifacts (id, run_id, output_relative_path, artifact_role, media_type, byte_size, sha256, validation_result, exporter_version, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        id,
        input.run_id,
        input.output_relative_path,
        role,
        input.media_type,
        input.byte_size,
        input.sha256,
        JSON.stringify(input.validation_result),
        input.exporter_version,
        now
      );
    this.appendEvent(input.run_id, "ARTIFACT_EXPORTED", {
      artifact_id: id,
      artifact_role: role,
      path: input.output_relative_path,
      sha256: input.sha256,
      valid: input.validation_result.valid,
    });
    return { id, ...input, artifact_role: role, created_at: now };
  }

  listArtifactsForRun(runId: string): RuntimeArtifactRecord[] {
    const rows = this.db.prepare("SELECT * FROM runtime_artifacts WHERE run_id = ? ORDER BY created_at ASC").all(runId);
    return rows.map((r) => ({
      id: r.id,
      run_id: r.run_id,
      output_relative_path: r.output_relative_path,
      artifact_role: r.artifact_role || "primary_report",
      media_type: r.media_type,
      byte_size: Number(r.byte_size),
      sha256: r.sha256,
      validation_result: parseJsonCol(r.validation_result, { valid: false, checks: [], errors: [] }),
      exporter_version: r.exporter_version,
      created_at: r.created_at,
    }));
  }

  findArtifactByOutputPath(outputRelativePath: string): RuntimeArtifactRecord | null {
    const r = this.db
      .prepare("SELECT * FROM runtime_artifacts WHERE LOWER(output_relative_path) = LOWER(?) ORDER BY created_at DESC LIMIT 1")
      .get(outputRelativePath);
    if (!r) return null;
    return {
      id: r.id,
      run_id: r.run_id,
      output_relative_path: r.output_relative_path,
      artifact_role: r.artifact_role || "primary_report",
      media_type: r.media_type,
      byte_size: Number(r.byte_size),
      sha256: r.sha256,
      validation_result: parseJsonCol(r.validation_result, { valid: false, checks: [], errors: [] }),
      exporter_version: r.exporter_version,
      created_at: r.created_at,
    };
  }

  /* -------- CHECK RECEIPTS (v2.3 Priority 2 + v2.4 Verifier & Catalog Binding) -------- */
  recordCheckReceipt(input: Omit<RuntimeCheckReceiptRecord, "id" | "recorded_at">): RuntimeCheckReceiptRecord {
    const id = genId("CHK");
    const now = utcNowIso();
    this.db
      .prepare(
        `INSERT INTO runtime_check_receipts (
           id, run_id, task_id, task_revision, check_name, check_kind, passed, command, exit_code,
           artifact_sha256, artifact_catalog_sha256, execution_id, commit_sha, tree_digest,
           reviewer_actor, output_digest, detail, recorded_at
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        id,
        input.run_id,
        input.task_id,
        input.task_revision,
        input.check_name,
        input.check_kind,
        input.passed ? 1 : 0,
        input.command || "",
        input.exit_code ?? null,
        input.artifact_sha256 || "",
        input.artifact_catalog_sha256 || "",
        input.execution_id || "",
        input.commit_sha || "",
        input.tree_digest || "",
        input.reviewer_actor || "",
        input.output_digest || "",
        input.detail || "",
        now
      );
    this.appendEvent(input.run_id, "CHECK_RECEIPT_RECORDED", {
      receipt_id: id,
      check_name: input.check_name,
      check_kind: input.check_kind,
      passed: input.passed,
      task_revision: input.task_revision,
      artifact_sha256: input.artifact_sha256 || "",
      artifact_catalog_sha256: input.artifact_catalog_sha256 || "",
      execution_id: input.execution_id || "",
      commit_sha: input.commit_sha || "",
      tree_digest: input.tree_digest || "",
      reviewer_actor: input.reviewer_actor || "",
    });
    return {
      id,
      ...input,
      artifact_catalog_sha256: input.artifact_catalog_sha256 || "",
      execution_id: input.execution_id || "",
      commit_sha: input.commit_sha || "",
      tree_digest: input.tree_digest || "",
      recorded_at: now,
    };
  }

  listCheckReceiptsForRun(runId: string): RuntimeCheckReceiptRecord[] {
    const rows = this.db
      .prepare("SELECT * FROM runtime_check_receipts WHERE run_id = ? ORDER BY recorded_at ASC, rowid ASC")
      .all(runId);
    return rows.map((r) => ({
      id: r.id,
      run_id: r.run_id,
      task_id: r.task_id,
      task_revision: Number(r.task_revision || 1),
      check_name: r.check_name,
      check_kind: (r.check_kind === "MANUAL" ? "MANUAL" : "MACHINE") as "MACHINE" | "MANUAL",
      passed: Boolean(r.passed),
      command: r.command || "",
      exit_code: r.exit_code !== null && r.exit_code !== undefined ? Number(r.exit_code) : null,
      artifact_sha256: r.artifact_sha256 || "",
      artifact_catalog_sha256: r.artifact_catalog_sha256 || "",
      execution_id: r.execution_id || "",
      commit_sha: r.commit_sha || "",
      tree_digest: r.tree_digest || "",
      reviewer_actor: r.reviewer_actor || "",
      output_digest: r.output_digest || "",
      detail: r.detail || "",
      recorded_at: r.recorded_at,
    }));
  }

  /* -------- WORK DISPATCH IDEMPOTENCY (v2.4 Finding #1) -------- */
  reserveWorkIdempotency(
    scope: string,
    idempotencyKey: string,
    requestHash: string,
    ownerId = `req-${crypto.randomBytes(6).toString("hex")}`,
    leaseMs = 30_000
  ):
    | { status: "ACQUIRED"; owner_id: string; partial_state: Record<string, any> }
    | { status: "REPLAY"; response: Record<string, any>; http_status: number }
    | { status: "IN_PROGRESS"; owner_id: string; lease_until: string | null; partial_state: Record<string, any>; updated_at: string } {
    return this.withTransaction(() => {
      const existing = this.db
        .prepare("SELECT * FROM work_dispatch_idempotency WHERE scope = ? AND idempotency_key = ?")
        .get(scope, idempotencyKey);
      if (existing) {
        if (String(existing.request_hash) !== requestHash) {
          throw new RuntimeApiError(
            409,
            "IDEMPOTENCY_CONFLICT",
            `Idempotency-Key '${idempotencyKey}' đã được sử dụng cho một yêu cầu giao việc khác (payload hash không khớp).`
          );
        }
        if (existing.state === "COMPLETED" && existing.response_json) {
          return {
            status: "REPLAY" as const,
            response: parseJsonCol(existing.response_json, {}),
            http_status: Number(existing.http_status || 200),
          };
        }
        return {
          status: "IN_PROGRESS" as const,
          owner_id: String(existing.owner_id || ""),
          lease_until: existing.lease_until ? String(existing.lease_until) : null,
          partial_state: parseJsonCol(existing.partial_state_json, {}),
          updated_at: String(existing.updated_at || ""),
        };
      }
      const now = utcNowIso();
      const leaseUntil = new Date(Date.now() + Math.max(5_000, leaseMs)).toISOString();
      this.db
        .prepare(
          `INSERT INTO work_dispatch_idempotency (scope, idempotency_key, request_hash, state, owner_id, lease_until, partial_state_json, response_json, http_status, created_at, updated_at)
           VALUES (?, ?, ?, 'IN_PROGRESS', ?, ?, '{}', NULL, 200, ?, ?)`
        )
        .run(scope, idempotencyKey, requestHash, ownerId, leaseUntil, now, now);
      return { status: "ACQUIRED" as const, owner_id: ownerId, partial_state: {} };
    });
  }

  claimWorkIdempotencyResume(
    scope: string,
    idempotencyKey: string,
    newOwnerId: string,
    leaseMs = 30_000
  ): { claimed: boolean; partial_state: Record<string, any> } {
    return this.withTransaction(() => {
      const r = this.db
        .prepare("SELECT * FROM work_dispatch_idempotency WHERE scope = ? AND idempotency_key = ?")
        .get(scope, idempotencyKey);
      if (!r || r.state !== "IN_PROGRESS") {
        return { claimed: false, partial_state: {} };
      }
      const partial = parseJsonCol<Record<string, any>>(r.partial_state_json, {});
      const leaseExpired =
        !r.lease_until || Number.isNaN(Date.parse(String(r.lease_until))) || Date.parse(String(r.lease_until)) <= Date.now();
      if (partial.interrupted !== true && !leaseExpired) {
        return { claimed: false, partial_state: partial };
      }
      const cleanedPartial = { ...partial, interrupted: false };
      const now = utcNowIso();
      const leaseUntil = new Date(Date.now() + Math.max(5_000, leaseMs)).toISOString();
      this.db
        .prepare(
          `UPDATE work_dispatch_idempotency
           SET owner_id = ?, lease_until = ?, partial_state_json = ?, updated_at = ?
           WHERE scope = ? AND idempotency_key = ? AND state = 'IN_PROGRESS'`
        )
        .run(newOwnerId, leaseUntil, JSON.stringify(cleanedPartial), now, scope, idempotencyKey);
      return { claimed: true, partial_state: cleanedPartial };
    });
  }

  getWorkIdempotency(scope: string, idempotencyKey: string): {
    state: string;
    request_hash: string;
    owner_id: string;
    lease_until: string | null;
    partial_state: Record<string, any>;
    response: Record<string, any> | null;
    http_status: number;
    updated_at: string;
  } | null {
    const r = this.db
      .prepare("SELECT * FROM work_dispatch_idempotency WHERE scope = ? AND idempotency_key = ?")
      .get(scope, idempotencyKey);
    if (!r) return null;
    return {
      state: String(r.state || "IN_PROGRESS"),
      request_hash: String(r.request_hash || ""),
      owner_id: String(r.owner_id || ""),
      lease_until: r.lease_until ? String(r.lease_until) : null,
      partial_state: parseJsonCol(r.partial_state_json, {}),
      response: r.response_json ? parseJsonCol(r.response_json, null) : null,
      http_status: Number(r.http_status || 200),
      updated_at: String(r.updated_at || ""),
    };
  }

  updateWorkIdempotencyPartial(
    scope: string,
    idempotencyKey: string,
    partialState: Record<string, any>,
    ownerId?: string,
    leaseMs = 30_000
  ): boolean {
    return this.withTransaction(() => {
      const leaseUntil = new Date(Date.now() + Math.max(5_000, leaseMs)).toISOString();
      const res = ownerId
        ? this.db
            .prepare(
              "UPDATE work_dispatch_idempotency SET partial_state_json = ?, lease_until = ?, updated_at = ? WHERE scope = ? AND idempotency_key = ? AND state = 'IN_PROGRESS' AND (owner_id = ? OR owner_id = '')"
            )
            .run(JSON.stringify(partialState), leaseUntil, utcNowIso(), scope, idempotencyKey, ownerId)
        : this.db
            .prepare(
              "UPDATE work_dispatch_idempotency SET partial_state_json = ?, lease_until = ?, updated_at = ? WHERE scope = ? AND idempotency_key = ? AND state = 'IN_PROGRESS'"
            )
            .run(JSON.stringify(partialState), leaseUntil, utcNowIso(), scope, idempotencyKey);
      return Number(res.changes || 0) > 0;
    });
  }

  completeWorkIdempotency(
    scope: string,
    idempotencyKey: string,
    response: Record<string, any>,
    httpStatus = 200,
    ownerId?: string
  ): boolean {
    return this.withTransaction(() => {
      const res = ownerId
        ? this.db
            .prepare(
              "UPDATE work_dispatch_idempotency SET state = 'COMPLETED', response_json = ?, http_status = ?, updated_at = ? WHERE scope = ? AND idempotency_key = ? AND (owner_id = ? OR owner_id = '')"
            )
            .run(JSON.stringify(response), httpStatus, utcNowIso(), scope, idempotencyKey, ownerId)
        : this.db
            .prepare(
              "UPDATE work_dispatch_idempotency SET state = 'COMPLETED', response_json = ?, http_status = ?, updated_at = ? WHERE scope = ? AND idempotency_key = ?"
            )
            .run(JSON.stringify(response), httpStatus, utcNowIso(), scope, idempotencyKey);
      return Number(res.changes || 0) > 0;
    });
  }

  releaseWorkIdempotencyIfEmpty(scope: string, idempotencyKey: string, ownerId?: string): boolean {
    return this.withTransaction(() => {
      const r = this.db
        .prepare("SELECT state, owner_id, partial_state_json FROM work_dispatch_idempotency WHERE scope = ? AND idempotency_key = ?")
        .get(scope, idempotencyKey);
      if (!r || r.state !== "IN_PROGRESS") return false;
      // CRIT-01: NEVER let a non-owning request delete another in-flight request's idempotency row!
      if (ownerId && r.owner_id && String(r.owner_id) !== ownerId) return false;
      const partial = parseJsonCol<Record<string, any>>(r.partial_state_json, {});
      if (Object.keys(partial).length === 0) {
        const res = ownerId
          ? this.db
              .prepare("DELETE FROM work_dispatch_idempotency WHERE scope = ? AND idempotency_key = ? AND (owner_id = ? OR owner_id = '')")
              .run(scope, idempotencyKey, ownerId)
          : this.db
              .prepare("DELETE FROM work_dispatch_idempotency WHERE scope = ? AND idempotency_key = ?")
              .run(scope, idempotencyKey);
        return Number(res.changes || 0) > 0;
      }
      return false;
    });
  }

  listCommandsForRun(runId: string): RuntimeCommandRecord[] {
    const rows = this.db
      .prepare("SELECT * FROM runtime_commands WHERE run_id = ? ORDER BY created_at DESC")
      .all(runId);
    return rows.map((r) => ({
      id: r.id,
      company_id: r.company_id,
      actor_id: r.actor_id,
      operation: r.operation,
      idempotency_key: r.idempotency_key,
      request_hash: r.request_hash,
      payload_json: parseJsonCol(r.payload_json, {}),
      run_id: r.run_id ?? null,
      target_session_id: r.target_session_id ?? null,
      target_turn_id: r.target_turn_id ?? null,
      successor_run_id: r.successor_run_id ?? null,
      dispatch_state: r.dispatch_state,
      backend_receipt: parseJsonCol(r.backend_receipt, null),
      result_json: parseJsonCol(r.result_json, null),
      error_code: r.error_code || "",
      error_message: r.error_message || "",
      version: Number(r.version),
      created_at: r.created_at,
      updated_at: r.updated_at,
    }));
  }

  listPendingCancelCommandsForRun(runId: string): RuntimeCommandRecord[] {
    const rows = this.db
      .prepare(
        "SELECT * FROM runtime_commands WHERE run_id = ? AND operation = 'CANCEL_RUN' AND dispatch_state IN ('ACCEPTED','DISPATCHING','WAITING_EXTERNAL','UNKNOWN') ORDER BY created_at DESC"
      )
      .all(runId);
    return rows.map((r) => ({
      id: r.id,
      company_id: r.company_id,
      actor_id: r.actor_id,
      operation: r.operation,
      idempotency_key: r.idempotency_key,
      request_hash: r.request_hash,
      payload_json: parseJsonCol(r.payload_json, {}),
      run_id: r.run_id ?? null,
      target_session_id: r.target_session_id ?? null,
      target_turn_id: r.target_turn_id ?? null,
      successor_run_id: r.successor_run_id ?? null,
      dispatch_state: r.dispatch_state,
      backend_receipt: parseJsonCol(r.backend_receipt, null),
      result_json: parseJsonCol(r.result_json, null),
      error_code: r.error_code || "",
      error_message: r.error_message || "",
      version: Number(r.version),
      created_at: r.created_at,
      updated_at: r.updated_at,
    }));
  }

  recordAcceptance(input: Omit<RuntimeAcceptanceRecord, "id" | "created_at"> & { expected_run_version?: number }): {
    receipt: RuntimeAcceptanceRecord;
    run: RuntimeRunRecord;
    outbox_operation_id: string | null;
  } {
    return this.withTransaction(() => {
      const run = this.getRun(input.run_id);
      if (!run) throw new RuntimeApiError(404, "RESOURCE_NOT_FOUND", `Không tìm thấy run '${input.run_id}'.`);
      if (input.expected_run_version !== undefined && run.version !== input.expected_run_version) {
        throw new RuntimeApiError(409, "VERSION_CONFLICT", `Run version ${run.version} != ${input.expected_run_version}.`);
      }

      const id = genId("ACC");
      const now = utcNowIso();
      this.db
        .prepare(
          `INSERT INTO runtime_acceptance (id, run_id, criteria_version, artifact_hashes, checks, decision, reason, successor_run_id, actor, created_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
        )
        .run(
          id,
          input.run_id,
          input.criteria_version,
          JSON.stringify(input.artifact_hashes),
          JSON.stringify(input.checks),
          input.decision,
          input.reason,
          input.successor_run_id,
          input.actor,
          now
        );

      const nextRun = this.transitionRun(input.run_id, {
        acceptance_state: input.decision,
        event_type: `ACCEPTANCE_${input.decision}`,
        event_payload: {
          acceptance_id: id,
          decision: input.decision,
          actor: input.actor,
          artifact_hashes: input.artifact_hashes,
          successor_run_id: input.successor_run_id,
        },
      });

      let outboxOpId: string | null = null;
      if (input.decision === "PASSED" || input.decision === "FAILED") {
        outboxOpId = this.enqueueOutboxInternal({
          aggregate_id: run.task_id,
          aggregate_version: nextRun.version,
          target: "AGENT_TASK_PROJECTION",
          payload: {
            task_id: run.task_id,
            task_revision: run.task_revision,
            attempt_no: run.attempt_no,
            department_id: run.department_id,
            run_id: run.id,
            acceptance_id: id,
            decision: input.decision,
            reason: input.reason,
            artifact_hashes: input.artifact_hashes,
            actor: input.actor,
          },
        });
        // F-02 / F-04: Do NOT release active task claim prematurely before outbox projection verifies read-back!
      }

      return {
        receipt: { id, ...input, created_at: now },
        run: nextRun,
        outbox_operation_id: outboxOpId,
      };
    });
  }

  listAcceptancesForRun(runId: string): RuntimeAcceptanceRecord[] {
    const rows = this.db.prepare("SELECT * FROM runtime_acceptance WHERE run_id = ? ORDER BY created_at DESC").all(runId);
    return rows.map((r) => ({
      id: r.id,
      run_id: r.run_id,
      criteria_version: Number(r.criteria_version),
      artifact_hashes: parseJsonCol(r.artifact_hashes, []),
      checks: parseJsonCol(r.checks, []),
      decision: r.decision,
      reason: r.reason || "",
      successor_run_id: r.successor_run_id ?? null,
      actor: r.actor,
      created_at: r.created_at,
    }));
  }

  /* -------- PERMISSIONS -------- */
  createPermissionRequest(input: {
    session_id: string;
    run_id: string;
    turn_id: string;
    request_hash: string;
    summary: string;
    expires_in_ms?: number;
  }): RuntimePermissionRecord {
    const id = genId("PRM");
    const now = utcNowIso();
    const expiresAt = new Date(Date.now() + (input.expires_in_ms || 15 * 60 * 1000)).toISOString();
    this.db
      .prepare(
        `INSERT INTO runtime_permissions (permission_id, session_id, run_id, turn_id, request_hash, summary, status, expires_at, version, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, 'PENDING', ?, 1, ?, ?)`
      )
      .run(id, input.session_id, input.run_id, input.turn_id, input.request_hash, input.summary, expiresAt, now, now);
    return this.getPermission(id)!;
  }

  getPermission(permissionId: string): RuntimePermissionRecord | null {
    const r = this.db.prepare("SELECT * FROM runtime_permissions WHERE permission_id = ?").get(permissionId);
    if (!r) return null;
    return {
      permission_id: r.permission_id,
      session_id: r.session_id,
      run_id: r.run_id,
      turn_id: r.turn_id,
      request_hash: r.request_hash,
      summary: r.summary,
      status: r.status,
      expires_at: r.expires_at,
      decision_actor: r.decision_actor ?? null,
      decision_receipt: parseJsonCol(r.decision_receipt, null),
      version: Number(r.version),
      created_at: r.created_at,
      updated_at: r.updated_at,
    };
  }

  listPermissionsForRun(runId: string): RuntimePermissionRecord[] {
    const rows = this.db.prepare("SELECT * FROM runtime_permissions WHERE run_id = ? ORDER BY created_at DESC").all(runId);
    return rows.map((r) => this.getPermission(r.permission_id)!);
  }

  decidePermission(permissionId: string, decision: "allow" | "deny", actor: string, receipt: Record<string, any>, expectedVersion?: number): RuntimePermissionRecord {
    return this.withTransaction(() => {
      const cur = this.getPermission(permissionId);
      if (!cur) throw new RuntimeApiError(404, "RESOURCE_NOT_FOUND", `Không tìm thấy permission '${permissionId}'.`);
      if (expectedVersion !== undefined && cur.version !== expectedVersion) {
        throw new RuntimeApiError(409, "VERSION_CONFLICT", `Permission version ${cur.version} != ${expectedVersion}.`);
      }
      if (cur.status !== "PENDING") {
        throw new RuntimeApiError(409, "STALE_TARGET", `Permission '${permissionId}' đã ở trạng thái ${cur.status}.`);
      }
      if (decision === "allow" && Date.parse(cur.expires_at) < Date.now()) {
        this.db.prepare("UPDATE runtime_permissions SET status = 'EXPIRED', version = version + 1, updated_at = ? WHERE permission_id = ?").run(utcNowIso(), permissionId);
        throw new RuntimeApiError(409, "STALE_TARGET", `Permission '${permissionId}' đã hết hạn, không thể áp cho lượt mới.`);
      }
      const nextStatus = decision === "allow" ? "ALLOWED" : "DENIED";
      this.db
        .prepare(
          "UPDATE runtime_permissions SET status = ?, decision_actor = ?, decision_receipt = ?, version = version + 1, updated_at = ? WHERE permission_id = ?"
        )
        .run(nextStatus, actor, JSON.stringify(receipt), utcNowIso(), permissionId);
      return this.getPermission(permissionId)!;
    });
  }

  /* -------- MESSAGES & PARENT-CHILD SUBSCRIPTIONS (RT-08) -------- */
  createMessage(input: {
    command_id: string;
    source_session_id?: string | null;
    target_session_id?: string | null;
    source_run_id?: string | null;
    target_run_id: string;
    resulting_run_id?: string | null;
    handoff_id?: string | null;
    mode: MessageMode;
    payload_hash: string;
    body_text: string;
    delivery_state?: DeliveryState;
    receipt?: Record<string, any> | null;
    expires_at?: string | null;
  }): RuntimeMessageRecord {
    const id = genId("MSG");
    const now = utcNowIso();
    this.db
      .prepare(
        `INSERT INTO runtime_messages (
          message_id, command_id, source_session_id, target_session_id, source_run_id, target_run_id,
          resulting_run_id, handoff_id, mode, payload_hash, body_text, delivery_state, receipt, expires_at, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        id,
        input.command_id,
        input.source_session_id ?? null,
        input.target_session_id ?? null,
        input.source_run_id ?? null,
        input.target_run_id,
        input.resulting_run_id ?? null,
        input.handoff_id ?? null,
        input.mode,
        input.payload_hash,
        input.body_text,
        input.delivery_state || "ACCEPTED",
        input.receipt ? JSON.stringify(input.receipt) : null,
        input.expires_at ?? null,
        now,
        now
      );
    return this.getMessage(id)!;
  }

  getMessage(messageId: string): RuntimeMessageRecord | null {
    const r = this.db.prepare("SELECT * FROM runtime_messages WHERE message_id = ?").get(messageId);
    if (!r) return null;
    return {
      message_id: r.message_id,
      command_id: r.command_id,
      source_session_id: r.source_session_id ?? null,
      target_session_id: r.target_session_id ?? null,
      source_run_id: r.source_run_id ?? null,
      target_run_id: r.target_run_id,
      resulting_run_id: r.resulting_run_id ?? null,
      handoff_id: r.handoff_id ?? null,
      mode: r.mode as MessageMode,
      payload_hash: r.payload_hash,
      body_text: r.body_text,
      delivery_state: r.delivery_state as DeliveryState,
      receipt: parseJsonCol(r.receipt, null),
      expires_at: r.expires_at ?? null,
      created_at: r.created_at,
      updated_at: r.updated_at,
    };
  }

  updateMessage(messageId: string, patch: { delivery_state?: DeliveryState; resulting_run_id?: string | null; receipt?: Record<string, any> | null }): RuntimeMessageRecord {
    const cur = this.getMessage(messageId);
    if (!cur) throw new RuntimeApiError(404, "RESOURCE_NOT_FOUND", `Không tìm thấy message '${messageId}'.`);
    this.db
      .prepare("UPDATE runtime_messages SET delivery_state = ?, resulting_run_id = ?, receipt = ?, updated_at = ? WHERE message_id = ?")
      .run(
        patch.delivery_state ?? cur.delivery_state,
        patch.resulting_run_id !== undefined ? patch.resulting_run_id : cur.resulting_run_id,
        patch.receipt !== undefined ? JSON.stringify(patch.receipt) : JSON.stringify(cur.receipt),
        utcNowIso(),
        messageId
      );
    return this.getMessage(messageId)!;
  }

  listMessagesForRun(runId: string): RuntimeMessageRecord[] {
    const rows = this.db.prepare("SELECT * FROM runtime_messages WHERE target_run_id = ? ORDER BY created_at ASC").all(runId);
    return rows.map((r) => this.getMessage(r.message_id)!);
  }

  createFinishSubscription(input: {
    parent_session_id?: string | null;
    parent_run_id: string;
    child_session_id?: string | null;
    child_run_id: string;
    ownership_policy?: string;
  }): { subscription_id: string } {
    const existing = this.db
      .prepare("SELECT subscription_id FROM runtime_finish_subscriptions WHERE parent_run_id = ? AND child_run_id = ?")
      .get(input.parent_run_id, input.child_run_id);
    if (existing) return { subscription_id: existing.subscription_id };
    const id = genId("SUB");
    const now = utcNowIso();
    this.db
      .prepare(
        `INSERT INTO runtime_finish_subscriptions (subscription_id, parent_session_id, parent_run_id, child_session_id, child_run_id, ownership_policy, delivery_state, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, 'ACTIVE', ?, ?)`
      )
      .run(id, input.parent_session_id ?? null, input.parent_run_id, input.child_session_id ?? null, input.child_run_id, input.ownership_policy || "PARENT_OBSERVES", now, now);
    return { subscription_id: id };
  }

  listActiveChildren(parentRunId: string): RuntimeRunRecord[] {
    const rows = this.db
      .prepare("SELECT * FROM runtime_runs WHERE parent_run_id = ? AND run_state NOT IN ('SUCCEEDED','FAILED','CANCELLED')")
      .all(parentRunId);
    return rows.map((r) => this.mapRun(r));
  }

  listChildren(parentRunId: string): RuntimeRunRecord[] {
    const rows = this.db
      .prepare("SELECT * FROM runtime_runs WHERE parent_run_id = ? ORDER BY created_at ASC")
      .all(parentRunId);
    return rows.map((r) => this.mapRun(r));
  }

  listRunsByWorkspace(workspaceId: string): RuntimeRunRecord[] {
    const rows = this.db
      .prepare("SELECT * FROM runtime_runs WHERE workspace_id = ? ORDER BY created_at DESC")
      .all(workspaceId);
    return rows.map((r) => this.mapRun(r));
  }

  listExpiredClaims(nowIso = utcNowIso()): Array<{ task_id: string; run_id: string; owner_id: string; lease_until: string; fencing_token: number }> {
    const rows = this.db
      .prepare("SELECT * FROM runtime_claims WHERE lease_until <= ?")
      .all(nowIso);
    return rows.map((r) => ({
      task_id: r.task_id,
      run_id: r.run_id,
      owner_id: r.owner_id,
      lease_until: r.lease_until,
      fencing_token: Number(r.fencing_token),
    }));
  }

  listAllActiveClaims(): Array<{ task_id: string; run_id: string; owner_id: string; lease_until: string; fencing_token: number }> {
    const rows = this.db.prepare("SELECT * FROM runtime_claims").all();
    return rows.map((r) => ({
      task_id: r.task_id,
      run_id: r.run_id,
      owner_id: r.owner_id,
      lease_until: r.lease_until,
      fencing_token: Number(r.fencing_token),
    }));
  }

  listFinishSubscriptionsForChild(childRunId: string): Array<{
    subscription_id: string;
    parent_run_id: string;
    child_run_id: string;
    delivery_state: string;
  }> {
    return this.db
      .prepare("SELECT subscription_id, parent_run_id, child_run_id, delivery_state FROM runtime_finish_subscriptions WHERE child_run_id = ?")
      .all(childRunId);
  }

  markFinishSubscriptionNotified(subscriptionId: string, outcomeVersion: number, notificationId: string): void {
    this.db
      .prepare(
        "UPDATE runtime_finish_subscriptions SET observed_outcome_version = ?, notification_id = ?, delivery_state = 'NOTIFIED', updated_at = ? WHERE subscription_id = ?"
      )
      .run(outcomeVersion, notificationId, utcNowIso(), subscriptionId);
  }

  /* -------- OUTBOX & APPLIED OPERATIONS (AC-13) -------- */
  private enqueueOutboxInternal(input: {
    aggregate_id: string;
    aggregate_version: number;
    target: string;
    payload: Record<string, any>;
  }): string {
    const opId = genId("OUT");
    const now = utcNowIso();
    this.db
      .prepare(
        `INSERT INTO runtime_outbox (operation_id, aggregate_id, aggregate_version, target, payload, delivery_state, attempts, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, 'PENDING', 0, ?, ?)`
      )
      .run(opId, input.aggregate_id, input.aggregate_version, input.target, JSON.stringify(input.payload), now, now);
    return opId;
  }

  enqueueOutbox(input: { aggregate_id: string; aggregate_version: number; target: string; payload: Record<string, any> }): string {
    return this.enqueueOutboxInternal(input);
  }

  listPendingOutbox(limit = 50): Array<{
    operation_id: string;
    aggregate_id: string;
    aggregate_version: number;
    target: string;
    payload: Record<string, any>;
    attempts: number;
  }> {
    const rows = this.db
      .prepare("SELECT * FROM runtime_outbox WHERE delivery_state = 'PENDING' ORDER BY created_at ASC LIMIT ?")
      .all(limit);
    return rows.map((r) => ({
      operation_id: r.operation_id,
      aggregate_id: r.aggregate_id,
      aggregate_version: Number(r.aggregate_version),
      target: r.target,
      payload: parseJsonCol(r.payload, {}),
      attempts: Number(r.attempts),
    }));
  }

  isOperationApplied(operationId: string): boolean {
    return Boolean(this.db.prepare("SELECT 1 FROM runtime_applied_operations WHERE operation_id = ?").get(operationId));
  }

  markOutboxApplied(operationId: string, target: string): void {
    this.withTransaction(() => {
      const now = utcNowIso();
      this.db
        .prepare("INSERT OR IGNORE INTO runtime_applied_operations (operation_id, target, applied_at) VALUES (?, ?, ?)")
        .run(operationId, target, now);
      this.db
        .prepare("UPDATE runtime_outbox SET delivery_state = 'APPLIED', attempts = attempts + 1, updated_at = ? WHERE operation_id = ?")
        .run(now, operationId);
    });
  }

  markOutboxRetryError(operationId: string, errorMsg: string): void {
    this.db
      .prepare("UPDATE runtime_outbox SET attempts = attempts + 1, last_error = ?, updated_at = ? WHERE operation_id = ?")
      .run(errorMsg.slice(0, 500), utcNowIso(), operationId);
  }

  markOutboxFailedPermanent(operationId: string, errorMsg: string): void {
    this.db
      .prepare("UPDATE runtime_outbox SET delivery_state = 'FAILED', attempts = attempts + 1, last_error = ?, updated_at = ? WHERE operation_id = ?")
      .run(errorMsg.slice(0, 500), utcNowIso(), operationId);
  }

  hasPendingOutboxForAggregate(aggregateId: string): boolean {
    const row = this.db
      .prepare("SELECT 1 FROM runtime_outbox WHERE aggregate_id = ? AND delivery_state = 'PENDING' LIMIT 1")
      .get(aggregateId);
    return Boolean(row);
  }

  /* -------- TRIGGERS & INTEGRATION EVENTS (RT-09, AC-17) -------- */
  createTriggerRule(input: Omit<TriggerRuleRecord, "rule_id" | "version" | "created_at" | "updated_at">): TriggerRuleRecord {
    const id = genId("TRG");
    const now = utcNowIso();
    this.db
      .prepare(
        `INSERT INTO trigger_rules (rule_id, version, name, source, connector_id, event_types, filter_spec, task_template_id, allowed_scope, enabled, dedup_policy, expiry_seconds, max_concurrency, created_at, updated_at)
         VALUES (?, 1, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        id,
        input.name,
        input.source,
        input.connector_id,
        JSON.stringify(input.event_types),
        JSON.stringify(input.filter_spec),
        input.task_template_id,
        input.allowed_scope,
        input.enabled ? 1 : 0,
        input.dedup_policy || "DELIVERY_ID",
        input.expiry_seconds || 3600,
        input.max_concurrency || 2,
        now,
        now
      );
    return this.getTriggerRule(id)!;
  }

  private mapTriggerRule(r: any): TriggerRuleRecord {
    return {
      rule_id: r.rule_id,
      version: Number(r.version),
      name: r.name,
      source: r.source,
      connector_id: r.connector_id,
      event_types: parseJsonCol(r.event_types, []),
      filter_spec: parseJsonCol(r.filter_spec, []),
      task_template_id: r.task_template_id,
      allowed_scope: r.allowed_scope,
      enabled: Boolean(r.enabled),
      dedup_policy: r.dedup_policy,
      expiry_seconds: Number(r.expiry_seconds),
      max_concurrency: Number(r.max_concurrency),
      created_at: r.created_at,
      updated_at: r.updated_at,
    };
  }

  getTriggerRule(ruleId: string): TriggerRuleRecord | null {
    const r = this.db.prepare("SELECT * FROM trigger_rules WHERE rule_id = ?").get(ruleId);
    return r ? this.mapTriggerRule(r) : null;
  }

  listTriggerRules(enabledOnly?: boolean): TriggerRuleRecord[] {
    const rows =
      enabledOnly === undefined
        ? this.db.prepare("SELECT * FROM trigger_rules ORDER BY created_at DESC").all()
        : this.db.prepare("SELECT * FROM trigger_rules WHERE enabled = ? ORDER BY created_at DESC").all(enabledOnly ? 1 : 0);
    return rows.map((r) => this.mapTriggerRule(r));
  }

  patchTriggerRule(ruleId: string, expectedVersion: number, patch: Partial<TriggerRuleRecord>): TriggerRuleRecord {
    return this.withTransaction(() => {
      const cur = this.getTriggerRule(ruleId);
      if (!cur) throw new RuntimeApiError(404, "RESOURCE_NOT_FOUND", `Không tìm thấy trigger rule '${ruleId}'.`);
      if (cur.version !== expectedVersion) {
        throw new RuntimeApiError(409, "VERSION_CONFLICT", `Trigger rule '${ruleId}' version ${cur.version} != If-Match ${expectedVersion}.`);
      }
      this.db
        .prepare(
          `UPDATE trigger_rules
           SET name = ?, event_types = ?, filter_spec = ?, task_template_id = ?, allowed_scope = ?,
               enabled = ?, dedup_policy = ?, expiry_seconds = ?, max_concurrency = ?, version = version + 1, updated_at = ?
           WHERE rule_id = ?`
        )
        .run(
          patch.name ?? cur.name,
          JSON.stringify(patch.event_types ?? cur.event_types),
          JSON.stringify(patch.filter_spec ?? cur.filter_spec),
          patch.task_template_id ?? cur.task_template_id,
          patch.allowed_scope ?? cur.allowed_scope,
          patch.enabled !== undefined ? (patch.enabled ? 1 : 0) : cur.enabled ? 1 : 0,
          patch.dedup_policy ?? cur.dedup_policy,
          patch.expiry_seconds ?? cur.expiry_seconds,
          patch.max_concurrency ?? cur.max_concurrency,
          utcNowIso(),
          ruleId
        );
      return this.getTriggerRule(ruleId)!;
    });
  }

  recordIntegrationEvent(input: {
    source: string;
    connector_id: string;
    external_event_id: string;
    event_type: string;
    payload_hash: string;
    sanitized_payload: Record<string, any>;
    correlation_id?: string | null;
    origin_run_id?: string | null;
    status?: string;
    occurred_at?: string;
  }): { event_id: string; duplicate: boolean; status: string } {
    return this.withTransaction(() => {
      const existing = this.db
        .prepare("SELECT * FROM integration_events WHERE connector_id = ? AND external_event_id = ?")
        .get(input.connector_id, input.external_event_id);
      if (existing) {
        if (existing.payload_hash !== input.payload_hash) {
          throw new RuntimeApiError(
            409,
            "IDEMPOTENCY_CONFLICT",
            `External event '${input.external_event_id}' trên connector '${input.connector_id}' có payload hash khác bản gốc.`
          );
        }
        return { event_id: existing.event_id, duplicate: true, status: existing.status };
      }
      const id = genId("IEVT");
      const now = utcNowIso();
      this.db
        .prepare(
          `INSERT INTO integration_events (event_id, source, connector_id, external_event_id, event_type, payload_hash, sanitized_payload, correlation_id, origin_run_id, status, occurred_at, received_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
        )
        .run(
          id,
          input.source,
          input.connector_id,
          input.external_event_id,
          input.event_type,
          input.payload_hash,
          JSON.stringify(input.sanitized_payload),
          input.correlation_id ?? null,
          input.origin_run_id ?? null,
          input.status || "RECEIVED",
          input.occurred_at || now,
          now
        );
      return { event_id: id, duplicate: false, status: input.status || "RECEIVED" };
    });
  }

  recordTriggerRun(input: {
    event_id: string;
    rule_id: string;
    rule_version: number;
    match_result: string;
    task_id?: string | null;
    run_id?: string | null;
    status: string;
    receipt?: Record<string, any> | null;
  }): { id: string; duplicate: boolean } {
    return this.withTransaction(() => {
      const existing = this.db
        .prepare("SELECT id FROM trigger_runs WHERE event_id = ? AND rule_id = ? AND rule_version = ?")
        .get(input.event_id, input.rule_id, input.rule_version);
      if (existing) return { id: existing.id, duplicate: true };
      const id = genId("TRUN");
      this.db
        .prepare(
          `INSERT INTO trigger_runs (id, event_id, rule_id, rule_version, match_result, task_id, run_id, status, receipt, created_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
        )
        .run(
          id,
          input.event_id,
          input.rule_id,
          input.rule_version,
          input.match_result,
          input.task_id ?? null,
          input.run_id ?? null,
          input.status,
          input.receipt ? JSON.stringify(input.receipt) : null,
          utcNowIso()
        );
      return { id, duplicate: false };
    });
  }

  updateIntegrationEventStatus(eventId: string, status: string): void {
    this.db.prepare("UPDATE integration_events SET status = ? WHERE event_id = ?").run(status, eventId);
  }

  listTriggerRuns(limit = 50): Array<{
    id: string;
    event_id: string;
    rule_id: string;
    rule_version: number;
    match_result: string;
    task_id: string | null;
    run_id: string | null;
    status: string;
    receipt: Record<string, any> | null;
    created_at: string;
  }> {
    const rows = this.db.prepare("SELECT * FROM trigger_runs ORDER BY created_at DESC LIMIT ?").all(limit);
    return rows.map((r) => ({
      id: r.id,
      event_id: r.event_id,
      rule_id: r.rule_id,
      rule_version: Number(r.rule_version),
      match_result: r.match_result,
      task_id: r.task_id ?? null,
      run_id: r.run_id ?? null,
      status: r.status,
      receipt: parseJsonCol(r.receipt, null),
      created_at: r.created_at,
    }));
  }

  countActiveRunsForTriggerRule(ruleId: string): number {
    const row = this.db
      .prepare(
        `SELECT COUNT(*) AS cnt
         FROM trigger_runs tr
         JOIN runtime_runs rr ON tr.run_id = rr.id
         WHERE tr.rule_id = ?
           AND rr.run_state IN ('QUEUED','STARTING','RUNNING','WAITING_PERMISSION','CANCEL_REQUESTED','RECONCILING')`
      )
      .get(ruleId);
    return Number(row?.cnt || 0);
  }

  listIntegrationEvents(limit = 50): Array<any> {
    const rows = this.db.prepare("SELECT * FROM integration_events ORDER BY received_at DESC LIMIT ?").all(limit);
    return rows.map((r) => ({
      ...r,
      sanitized_payload: parseJsonCol(r.sanitized_payload, {}),
    }));
  }

  getDashboardMetrics(allowedDepartments?: string[] | "*") {
    let deptWhere = "";
    const deptParams: any[] = [];
    if (allowedDepartments && allowedDepartments !== "*") {
      if (allowedDepartments.length === 0) {
        return {
          queue_depth: 0,
          active_runs: 0,
          stale_or_reconciling: 0,
          pending_acceptance: 0,
          error_count: 0,
          projection_backlog: 0,
          unresolved_commands: 0,
          pending_permissions: 0,
        };
      }
      deptWhere = `WHERE department_id IN (${allowedDepartments.map(() => "?").join(", ")})`;
      deptParams.push(...allowedDepartments);
    }
    const counts = this.db
      .prepare(
        `SELECT
          SUM(CASE WHEN run_state = 'QUEUED' THEN 1 ELSE 0 END) AS queued,
          SUM(CASE WHEN run_state IN ('STARTING','RUNNING','WAITING_PERMISSION','CANCEL_REQUESTED') THEN 1 ELSE 0 END) AS active,
          SUM(CASE WHEN run_state = 'RECONCILING' OR observation_state != 'FRESH' THEN 1 ELSE 0 END) AS stale_or_reconciling,
          SUM(CASE WHEN run_state = 'SUCCEEDED' AND acceptance_state = 'PENDING' THEN 1 ELSE 0 END) AS pending_acceptance,
          SUM(CASE WHEN run_state = 'FAILED' THEN 1 ELSE 0 END) AS failed
         FROM runtime_runs ${deptWhere}`
      )
      .get(...deptParams);
    const outboxPending =
      deptParams.length > 0
        ? this.db
            .prepare(
              `SELECT COUNT(*) AS cnt FROM runtime_outbox o
               WHERE o.delivery_state = 'PENDING'
                 AND EXISTS (SELECT 1 FROM runtime_runs r WHERE r.task_id = o.aggregate_id AND r.department_id IN (${allowedDepartments && allowedDepartments !== "*" ? allowedDepartments.map(() => "?").join(", ") : "''"}))`
            )
            .get(...deptParams)
        : this.db.prepare("SELECT COUNT(*) AS cnt FROM runtime_outbox WHERE delivery_state = 'PENDING'").get();
    const unresolvedCmds =
      deptParams.length > 0
        ? this.db
            .prepare(
              `SELECT COUNT(*) AS cnt FROM runtime_commands c
               JOIN runtime_runs r ON c.run_id = r.id
               WHERE c.dispatch_state IN ('UNKNOWN','WAITING_EXTERNAL')
                 AND r.department_id IN (${allowedDepartments && allowedDepartments !== "*" ? allowedDepartments.map(() => "?").join(", ") : "''"})`
            )
            .get(...deptParams)
        : this.db
            .prepare("SELECT COUNT(*) AS cnt FROM runtime_commands WHERE dispatch_state IN ('UNKNOWN','WAITING_EXTERNAL')")
            .get();
    const pendingPerms =
      deptParams.length > 0
        ? this.db
            .prepare(
              `SELECT COUNT(*) AS cnt FROM runtime_permissions p
               JOIN runtime_runs r ON p.run_id = r.id
               WHERE p.status = 'PENDING'
                 AND r.department_id IN (${allowedDepartments && allowedDepartments !== "*" ? allowedDepartments.map(() => "?").join(", ") : "''"})`
            )
            .get(...deptParams)
        : this.db.prepare("SELECT COUNT(*) AS cnt FROM runtime_permissions WHERE status = 'PENDING'").get();
    return {
      queue_depth: Number(counts?.queued || 0),
      active_runs: Number(counts?.active || 0),
      stale_or_reconciling: Number(counts?.stale_or_reconciling || 0),
      pending_acceptance: Number(counts?.pending_acceptance || 0),
      error_count: Number(counts?.failed || 0),
      projection_backlog: Number(outboxPending?.cnt || 0),
      unresolved_commands: Number(unresolvedCmds?.cnt || 0),
      pending_permissions: Number(pendingPerms?.cnt || 0),
    };
  }
}

const storeCache = new Map<string, RuntimeStore>();

export function getRuntimeStore(root?: string): RuntimeStore {
  const resolved = path.resolve(root || getGroupRoot());
  let inst = storeCache.get(resolved);
  if (!inst) {
    inst = new RuntimeStore(resolved);
    storeCache.set(resolved, inst);
  }
  return inst;
}
