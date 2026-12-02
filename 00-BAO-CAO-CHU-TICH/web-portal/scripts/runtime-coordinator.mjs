#!/usr/bin/env node
/**
 * NextAI Runtime Coordinator Standalone Daemon v2.1 (RT-04 · F-05 / U-03)
 * - Runs completely independently of Next.js HTTP handlers (port 4790 by default)
 * - Closing / restarting the Web Portal NEVER drops committed `202 QUEUED` runs!
 * - Owns:
 *   1. Startup `recoveryScan()`: takes over expired claims (fencing_token + 1) & reconciles active/starting/reconciling runs
 *   2. Active Queue Dispatcher: atomically reserves capacity slots (`<= NEXTAI_RUNTIME_MAX_CONCURRENT`) inside BEGIN IMMEDIATE
 *      and dispatches `native` runs to NextAI Durable Session Daemon (`:4789`), writing DB-independent recovery checkpoints
 *   3. Reconciler: polls `:4789/jobs/<id>` for active native runs, persists cursor observations, updates terminal states honestly
 *   4. Verified Outbox Projector: drains `runtime_outbox` -> `<dept>/YEU-CAU/agent_tasks.json` under `wx` file lock with
 *      anti-stale attempt guard + read-back verification + claim release ONLY after verified `APPLIED`
 *   5. Maintenance: renews active leases, marks stale observations (>30s), expires permissions & queued messages
 */

import http from "node:http";
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";

const PORT = Number(process.env.NEXTAI_COORDINATOR_PORT || 4790);
const HOST = process.env.NEXTAI_COORDINATOR_HOST || "127.0.0.1";
const DAEMON_URL = process.env.NEXTAI_DAEMON_URL || "http://127.0.0.1:4789";
const GROUP_ROOT = path.resolve(
  process.env.NEXTAI_GROUP_ROOT || path.resolve(process.cwd(), "..", "..")
);
const DB_PATH = path.join(GROUP_ROOT, "00-BAO-CAO-CHU-TICH", "runtime_v2.sqlite");
const LATCH_PATH = path.join(GROUP_ROOT, "00-BAO-CAO-CHU-TICH", "RUNTIME_EMERGENCY_LATCH.json");
const SYS_CTRL_PATH = path.join(GROUP_ROOT, "00-BAO-CAO-CHU-TICH", "SYSTEM_CONTROL_STATE.json");
const CHECKPOINTS_PATH = path.join(GROUP_ROOT, "00-BAO-CAO-CHU-TICH", "RUNTIME_RECOVERY_CHECKPOINTS.json");
const OWNER_ID = `coordinator-daemon:${process.pid}`;
const FAST_LOOP_MS = Number(process.env.NEXTAI_COORDINATOR_LOOP_MS || 3_000);
const LEASE_TTL_MS = 30_000;
const STALE_THRESHOLD_MS = 30_000;
const LOCK_STALE_MS = 15_000;

function maxConcurrentRuns() {
  const n = Number(process.env.NEXTAI_RUNTIME_MAX_CONCURRENT || 2);
  return Number.isFinite(n) && n >= 1 ? Math.floor(n) : 2;
}

const startedAt = new Date().toISOString();
let lastTickAt = startedAt;
let lastRecoveryScanAt = "";
let tickCount = 0;
let dispatchedTotal = 0;
let reconciledTotal = 0;
let projectedTotal = 0;
let lastError = "";
let cycleRunning = false;

function genId(prefix) {
  return `${prefix}-${Date.now().toString(36).toUpperCase()}-${crypto.randomBytes(4).toString("hex").toUpperCase()}`;
}

function nowVnStr() {
  const vn = new Date(Date.now() + 7 * 60 * 60 * 1000);
  const pad = (n) => String(n).padStart(2, "0");
  return `${vn.getUTCFullYear()}-${pad(vn.getUTCMonth() + 1)}-${pad(vn.getUTCDate())} ${pad(vn.getUTCHours())}:${pad(vn.getUTCMinutes())}:${pad(vn.getUTCSeconds())}`;
}

function openDbReadWrite() {
  if (!fs.existsSync(DB_PATH)) return null;
  const sqliteMod = process.getBuiltinModule?.("node:sqlite");
  if (!sqliteMod?.DatabaseSync) return null;
  const db = new sqliteMod.DatabaseSync(DB_PATH);
  db.exec("PRAGMA busy_timeout = 5000;");
  db.exec("PRAGMA journal_mode = WAL;");
  return db;
}

function readJsonSafe(filePath, fallback) {
  try {
    if (!fs.existsSync(filePath)) return fallback;
    return JSON.parse(fs.readFileSync(filePath, "utf-8"));
  } catch {
    return fallback;
  }
}

function writeJsonAtomic(filePath, data) {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  const tmp = `${filePath}.tmp.${process.pid}.${Date.now()}`;
  fs.writeFileSync(tmp, JSON.stringify(data, null, 2), "utf-8");
  fs.renameSync(tmp, filePath);
}

function withFileLock(targetPath, fn) {
  const lockPath = `${targetPath}.lock`;
  fs.mkdirSync(path.dirname(lockPath), { recursive: true });
  const deadline = Date.now() + 5000;
  let fd = null;
  while (Date.now() < deadline) {
    try {
      fd = fs.openSync(lockPath, "wx");
      fs.writeFileSync(fd, JSON.stringify({ pid: process.pid, at: Date.now() }), "utf-8");
      break;
    } catch (err) {
      if (err?.code !== "EEXIST") throw err;
      try {
        const st = fs.statSync(lockPath);
        if (Date.now() - st.mtimeMs > LOCK_STALE_MS) {
          fs.unlinkSync(lockPath);
          continue;
        }
      } catch {}
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 25);
    }
  }
  if (fd === null) {
    throw new Error(`Lock timeout on ${path.basename(targetPath)}`);
  }
  try {
    return fn();
  } finally {
    try {
      fs.closeSync(fd);
    } catch {}
    try {
      fs.unlinkSync(lockPath);
    } catch {}
  }
}

function getEmergencyLatch() {
  const latch = readJsonSafe(LATCH_PATH, null);
  const sysCtrl = readJsonSafe(SYS_CTRL_PATH, {});
  if (latch?.active) return { active: true, reason: latch.reason || "", actor: latch.actor || "" };
  if (sysCtrl?.emergency_stop) {
    return { active: true, reason: sysCtrl.reason || "", actor: sysCtrl.updated_by || "" };
  }
  return { active: false, reason: "", actor: "" };
}

function saveRecoveryCheckpoint(cp) {
  const store = readJsonSafe(CHECKPOINTS_PATH, { checkpoints: {} });
  store.checkpoints[cp.run_id] = cp;
  writeJsonAtomic(CHECKPOINTS_PATH, store);
}

function appendRunEvent(db, runId, eventType, payload, sourceEventKey = null) {
  if (sourceEventKey) {
    const dup = db
      .prepare("SELECT 1 FROM runtime_events WHERE run_id = ? AND source_event_key = ?")
      .get(runId, sourceEventKey);
    if (dup) return;
  }
  const row = db.prepare("SELECT COALESCE(MAX(event_seq), 0) AS s FROM runtime_events WHERE run_id = ?").get(runId);
  const nextSeq = Number(row?.s || 0) + 1;
  const now = new Date().toISOString();
  db.prepare(
    `INSERT INTO runtime_events (event_id, run_id, event_seq, event_type, source_event_key, source_cursor, payload, occurred_at, received_at)
     VALUES (?, ?, ?, ?, ?, NULL, ?, ?, ?)`
  ).run(genId("EVT"), runId, nextSeq, eventType, sourceEventKey, JSON.stringify(payload || {}), now, now);
  db.prepare("UPDATE runtime_runs SET last_event_seq = ?, updated_at = ? WHERE id = ?").run(nextSeq, now, runId);
}

function mapProviderToCliTool(provider, model) {
  const p = String(provider || "").toLowerCase();
  const m = String(model || "").toLowerCase();
  if (p === "codex" || p === "openai" || /^(gpt-|o3|o4|codex)/i.test(m)) return "codex";
  if (p === "claude" || p === "anthropic") {
    return /^claude-(opus|sonnet)-5-5/i.test(m) ? "agy" : "claude";
  }
  return "agy";
}

function parseJsonCol(raw, fallback) {
  if (!raw) return fallback;
  if (typeof raw === "object") return raw;
  try {
    return JSON.parse(String(raw));
  } catch {
    return fallback;
  }
}

async function fetchJsonSafe(url, opts = {}) {
  try {
    const res = await fetch(url, { ...opts, signal: AbortSignal.timeout(opts.timeoutMs || 4000) });
    const data = await res.json().catch(() => null);
    return { ok: res.ok, status: res.status, data };
  } catch (err) {
    return { ok: false, status: 0, error: String(err?.message || err) };
  }
}

/**
 * 1. Startup / Periodic Lease Takeover & Recovery Scan (F-05, AC-04)
 */
function takeoverExpiredClaims(db) {
  const nowIso = new Date().toISOString();
  const expired = db.prepare("SELECT * FROM runtime_claims WHERE lease_until <= ?").all(nowIso);
  let taken = 0;
  for (const c of expired) {
    const run = db.prepare("SELECT * FROM runtime_runs WHERE id = ?").get(c.run_id);
    if (!run) continue;
    if (["FAILED", "CANCELLED"].includes(run.run_state)) continue;
    if (run.run_state === "SUCCEEDED" && ["PASSED", "FAILED", "SUPERSEDED"].includes(run.acceptance_state)) continue;
    const nextToken = Number(c.fencing_token || 1) + 1;
    const nextLease = new Date(Date.now() + LEASE_TTL_MS).toISOString();
    db.prepare(
      "UPDATE runtime_claims SET owner_id = ?, lease_until = ?, fencing_token = ?, updated_at = ? WHERE task_id = ? AND fencing_token = ?"
    ).run(OWNER_ID, nextLease, nextToken, nowIso, c.task_id, c.fencing_token);
    appendRunEvent(db, run.id, "LEASE_TAKEN_OVER", {
      previous_owner: c.owner_id,
      new_owner: OWNER_ID,
      fencing_token: nextToken,
    });
    taken++;
  }
  return taken;
}

function renewOwnLeases(db) {
  const nowIso = new Date().toISOString();
  const nextLease = new Date(Date.now() + LEASE_TTL_MS).toISOString();
  db.prepare("UPDATE runtime_claims SET lease_until = ?, updated_at = ? WHERE owner_id = ?").run(nextLease, nowIso, OWNER_ID);
  db.prepare("UPDATE runtime_session_claims SET lease_until = ?, updated_at = ? WHERE owner_id = ?").run(nextLease, nowIso, OWNER_ID);
}

/**
 * 2. Reconcile Active / Stale Native Runs against NextAI Durable Session Daemon (:4789)
 */
async function reconcileActiveNativeRuns(db) {
  const activeRuns = db
    .prepare(
      `SELECT * FROM runtime_runs
       WHERE runtime = 'native'
         AND run_state IN ('STARTING','RUNNING','WAITING_PERMISSION','CANCEL_REQUESTED','RECONCILING')
       ORDER BY updated_at ASC LIMIT 25`
    )
    .all();

  let updated = 0;
  for (const run of activeRuns) {
    const jobId = run.external_turn_id || `turn:${run.id}:1`;
    let resp = await fetchJsonSafe(`${DAEMON_URL}/jobs/${encodeURIComponent(jobId)}`);
    let job = resp.ok ? resp.data?.job : null;

    // If not found by turn id, try correlation search by run_id
    if (!job) {
      const listResp = await fetchJsonSafe(`${DAEMON_URL}/jobs?limit=60`);
      const jobs = Array.isArray(listResp.data?.jobs) ? listResp.data.jobs : [];
      const matches = jobs.filter((j) => j.job_id === run.id || j.meta?.run_id === run.id);
      if (matches.length === 1) {
        job = matches[0];
      } else if (matches.length > 1) {
        appendRunEvent(db, run.id, "RECONCILE_AMBIGUOUS_SESSIONS", { candidates: matches.map((m) => m.job_id) });
        continue;
      }
    }

    if (!job) {
      if (run.run_state === "STARTING" && Date.now() - Date.parse(run.updated_at) > STALE_THRESHOLD_MS) {
        db.prepare(
          "UPDATE runtime_runs SET run_state = 'RECONCILING', observation_state = 'STALE', version = version + 1, updated_at = ? WHERE id = ?"
        ).run(new Date().toISOString(), run.id);
        appendRunEvent(db, run.id, "RECONCILE_UNPROVEN_STATE", { reason: "Job not found on :4789 after startup" });
      }
      continue;
    }

    const st = String(job.status || "").toUpperCase();
    const nowIso = new Date().toISOString();
    const evKey = `daemon:${job.job_id}:${st}`;
    appendRunEvent(
      db,
      run.id,
      `BACKEND_STATE_${st}`,
      { job_id: job.job_id, status: st, output_preview: String(job.result_text || "").slice(0, 400), error: job.error || "" },
      evKey
    );

    if (st === "COMPLETED") {
      db.prepare(
        `UPDATE runtime_runs
         SET run_state = 'SUCCEEDED', acceptance_state = CASE WHEN acceptance_state = 'NOT_READY' THEN 'PENDING' ELSE acceptance_state END,
             observation_state = 'FRESH', external_turn_id = ?, finished_at = COALESCE(finished_at, ?), version = version + 1, updated_at = ?
         WHERE id = ?`
      ).run(job.job_id, nowIso, nowIso, run.id);
      if (run.session_id) {
        db.prepare("DELETE FROM runtime_session_claims WHERE session_id = ? AND run_id = ?").run(run.session_id, run.id);
      }
      updated++;
    } else if (st === "FAILED") {
      db.prepare(
        `UPDATE runtime_runs
         SET run_state = 'FAILED', observation_state = 'FRESH', error_code = 'BACKEND_EXECUTION_FAILED',
             error_message = ?, finished_at = COALESCE(finished_at, ?), version = version + 1, updated_at = ?
         WHERE id = ?`
      ).run(String(job.error || "Daemon job failed").slice(0, 500), nowIso, nowIso, run.id);
      if (run.session_id) {
        db.prepare("DELETE FROM runtime_session_claims WHERE session_id = ? AND run_id = ?").run(run.session_id, run.id);
      }
      db.prepare("DELETE FROM runtime_claims WHERE task_id = ? AND run_id = ?").run(run.task_id, run.id);
      updated++;
    } else if (st === "CANCELLED") {
      db.prepare(
        `UPDATE runtime_runs
         SET run_state = 'CANCELLED', observation_state = 'FRESH', finished_at = COALESCE(finished_at, ?), version = version + 1, updated_at = ?
         WHERE id = ?`
      ).run(nowIso, nowIso, run.id);
      if (run.session_id) {
        db.prepare("DELETE FROM runtime_session_claims WHERE session_id = ? AND run_id = ?").run(run.session_id, run.id);
      }
      db.prepare("DELETE FROM runtime_claims WHERE task_id = ? AND run_id = ?").run(run.task_id, run.id);
      updated++;
    } else if (st === "RUNNING" || st === "QUEUED") {
      db.prepare(
        `UPDATE runtime_runs
         SET run_state = CASE WHEN run_state = 'CANCEL_REQUESTED' THEN 'CANCEL_REQUESTED' ELSE 'RUNNING' END,
             observation_state = 'FRESH', external_turn_id = ?, started_at = COALESCE(started_at, ?), version = version + 1, updated_at = ?
         WHERE id = ?`
      ).run(job.job_id, nowIso, nowIso, run.id);
      updated++;
    }
  }
  reconciledTotal += updated;
  return updated;
}

/**
 * 3. Active Queue Dispatcher (F-05 / F-07):
 *    Dispatches durable `QUEUED` native runs independently of Portal HTTP lifecycle while enforcing `maxConcurrentRuns()`!
 */
async function dispatchQueuedNativeRuns(db) {
  const latch = getEmergencyLatch();
  if (latch.active) return 0;

  const cap = maxConcurrentRuns();
  const queued = db
    .prepare("SELECT * FROM runtime_runs WHERE run_state = 'QUEUED' AND runtime = 'native' ORDER BY created_at ASC LIMIT 10")
    .all();

  if (queued.length === 0) return 0;

  // Verify :4789 daemon is reachable before reserving slots
  const health = await fetchJsonSafe(`${DAEMON_URL}/health`, { timeoutMs: 2000 });
  if (!health.ok) return 0;

  let dispatched = 0;
  for (const run of queued) {
    // Re-check emergency stop before each dispatch
    if (getEmergencyLatch().active) break;

    let reserved = false;
    let cmd = null;
    const nowIso = new Date().toISOString();

    db.exec("BEGIN IMMEDIATE;");
    try {
      const freshRun = db.prepare("SELECT * FROM runtime_runs WHERE id = ?").get(run.id);
      if (!freshRun || freshRun.run_state !== "QUEUED") {
        db.exec("ROLLBACK;");
        continue;
      }
      const activeRow = db
        .prepare(
          "SELECT COUNT(*) AS cnt FROM runtime_runs WHERE id != ? AND run_state IN ('STARTING','RUNNING','WAITING_PERMISSION','CANCEL_REQUESTED','RECONCILING')"
        )
        .get(run.id);
      if (Number(activeRow?.cnt || 0) >= cap) {
        db.exec("ROLLBACK;");
        break;
      }

      // Acquire or refresh claim under daemon owner
      const claim = db.prepare("SELECT * FROM runtime_claims WHERE task_id = ?").get(run.task_id);
      const nextLease = new Date(Date.now() + LEASE_TTL_MS).toISOString();
      if (claim && claim.run_id === run.id) {
        const nextTok = Number(claim.fencing_token || 1) + 1;
        db.prepare("UPDATE runtime_claims SET owner_id = ?, lease_until = ?, fencing_token = ?, updated_at = ? WHERE task_id = ?")
          .run(OWNER_ID, nextLease, nextTok, nowIso, run.task_id);
      } else if (!claim) {
        db.prepare("INSERT INTO runtime_claims (task_id, run_id, owner_id, lease_until, fencing_token, updated_at) VALUES (?, ?, ?, ?, 1, ?)")
          .run(run.task_id, run.id, OWNER_ID, nextLease, nowIso);
      } else {
        db.exec("ROLLBACK;");
        continue;
      }

      cmd = db
        .prepare("SELECT * FROM runtime_commands WHERE run_id = ? AND operation = 'CREATE_RUN' ORDER BY created_at DESC LIMIT 1")
        .get(run.id);

      db.prepare("UPDATE runtime_runs SET run_state = 'STARTING', version = version + 1, updated_at = ? WHERE id = ?")
        .run(nowIso, run.id);
      if (cmd) {
        db.prepare("UPDATE runtime_commands SET dispatch_state = 'DISPATCHING', version = version + 1, updated_at = ? WHERE id = ?")
          .run(nowIso, cmd.id);
      }
      appendRunEvent(db, run.id, "DAEMON_RUN_STARTING", { owner_id: OWNER_ID, capacity_limit: cap });
      db.exec("COMMIT;");
      reserved = true;
    } catch (err) {
      try {
        db.exec("ROLLBACK;");
      } catch {}
      throw err;
    }

    if (!reserved) continue;

    // Create durable session mapping + checkpoint before external enqueue
    const policy = parseJsonCol(run.policy_snapshot, {});
    const payload = parseJsonCol(cmd?.payload_json, {});
    const ws = run.workspace_id ? db.prepare("SELECT * FROM runtime_workspaces WHERE id = ?").get(run.workspace_id) : null;
    const extAgentId = `native:${run.id}`;
    const turnJobId = `turn:${run.id}:1`;
    let ses = db.prepare("SELECT * FROM runtime_sessions WHERE host_id = ? AND external_agent_id = ?").get(run.host_id, extAgentId);
    if (!ses) {
      const sesId = genId("SES");
      db.prepare(
        `INSERT INTO runtime_sessions (id, host_id, external_agent_id, employee_id, department_id, workspace_id, provider, model, parent_session_id, depth, status, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, NULL, 0, 'ACTIVE', ?, ?)`
      ).run(
        sesId,
        run.host_id,
        extAgentId,
        run.employee_id,
        run.department_id,
        run.workspace_id || null,
        String(policy.provider || ""),
        String(policy.model || ""),
        nowIso,
        nowIso
      );
      ses = { id: sesId, external_agent_id: extAgentId };
    }

    const sesLease = new Date(Date.now() + LEASE_TTL_MS).toISOString();
    db.prepare(
      `INSERT INTO runtime_session_claims (session_id, run_id, owner_id, lease_until, fencing_token, updated_at)
       VALUES (?, ?, ?, ?, 1, ?)
       ON CONFLICT(session_id) DO UPDATE SET run_id=excluded.run_id, owner_id=excluded.owner_id, lease_until=excluded.lease_until, updated_at=excluded.updated_at`
    ).run(ses.id, run.id, OWNER_ID, sesLease, nowIso);

    saveRecoveryCheckpoint({
      run_id: run.id,
      host_id: run.host_id,
      backend: "native",
      session_id: ses.id,
      external_agent_id: extAgentId,
      external_turn_id: turnJobId,
      command_id: cmd?.id || "",
      version: Number(run.version || 1) + 1,
      updated_at: nowIso,
    });

    const cliTool = mapProviderToCliTool(policy.provider, policy.model);
    const enqResp = await fetchJsonSafe(`${DAEMON_URL}/jobs/enqueue`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        job_id: turnJobId,
        scope: ses.id,
        kind: "task",
        session_key: extAgentId,
        persist_session: false,
        cli_tool: cliTool,
        model: String(policy.model || "gemini-4-neon-medium"),
        effort: String(policy.effort || "medium"),
        permission_mode: policy.permission_mode || "read-only",
        prompt: String(payload.prompt || `Thực thi tác vụ ${run.task_id}`),
        cwd: ws?.canonical_path || GROUP_ROOT,
        timeout_ms: 240_000,
        meta: { run_id: run.id, command_id: cmd?.id || "", session_id: ses.id },
      }),
      timeoutMs: 5000,
    });

    const afterIso = new Date().toISOString();
    if (enqResp.ok) {
      const finalJobId = enqResp.data?.job_id || turnJobId;
      db.prepare(
        `UPDATE runtime_runs
         SET run_state = 'RUNNING', observation_state = 'FRESH', session_id = ?, external_turn_id = ?,
             started_at = COALESCE(started_at, ?), version = version + 1, updated_at = ?
         WHERE id = ?`
      ).run(ses.id, finalJobId, afterIso, afterIso, run.id);
      if (cmd) {
        db.prepare(
          `UPDATE runtime_commands
           SET dispatch_state = 'CONFIRMED', target_session_id = ?, target_turn_id = ?, backend_receipt = ?, version = version + 1, updated_at = ?
           WHERE id = ?`
        ).run(ses.id, finalJobId, JSON.stringify(enqResp.data || {}), afterIso, cmd.id);
      }
      appendRunEvent(db, run.id, "RUN_STARTED", { session_id: ses.id, external_turn_id: finalJobId, dispatched_by: OWNER_ID });
      dispatched++;
      dispatchedTotal++;
    } else if (enqResp.status === 0) {
      // Transport loss -> RECONCILING + command UNKNOWN (NEVER blind retry!)
      db.prepare(
        `UPDATE runtime_runs
         SET run_state = 'RECONCILING', observation_state = 'STALE', session_id = ?, external_turn_id = ?, version = version + 1, updated_at = ?
         WHERE id = ?`
      ).run(ses.id, turnJobId, afterIso, run.id);
      if (cmd) {
        db.prepare(
          `UPDATE runtime_commands
           SET dispatch_state = 'UNKNOWN', target_session_id = ?, target_turn_id = ?, error_message = ?, version = version + 1, updated_at = ?
           WHERE id = ?`
        ).run(ses.id, turnJobId, enqResp.error || "Transport error to :4789", afterIso, cmd.id);
      }
      appendRunEvent(db, run.id, "SEND_RESPONSE_LOST", { error: enqResp.error || "" });
    } else {
      db.prepare(
        `UPDATE runtime_runs
         SET run_state = 'FAILED', error_code = 'BACKEND_UNAVAILABLE', error_message = ?, finished_at = ?, version = version + 1, updated_at = ?
         WHERE id = ?`
      ).run(`Daemon enqueue HTTP ${enqResp.status}`, afterIso, afterIso, run.id);
      if (cmd) {
        db.prepare(
          `UPDATE runtime_commands
           SET dispatch_state = 'FAILED', error_code = 'BACKEND_UNAVAILABLE', error_message = ?, version = version + 1, updated_at = ?
           WHERE id = ?`
        ).run(`Daemon enqueue HTTP ${enqResp.status}`, afterIso, cmd.id);
      }
      db.prepare("DELETE FROM runtime_session_claims WHERE session_id = ? AND run_id = ?").run(ses.id, run.id);
      db.prepare("DELETE FROM runtime_claims WHERE task_id = ? AND run_id = ?").run(run.task_id, run.id);
      appendRunEvent(db, run.id, "SEND_FAILED", { status: enqResp.status });
    }
  }

  return dispatched;
}

/**
 * 4. Verified Outbox Projector (F-04 / F-05):
 *    NEVER marks APPLIED when target file/task is absent; verifies read-back & releases claim only on verified write!
 */
function locateTaskJsonFile(taskId, departmentId) {
  const cfgPath = [
    path.join(GROUP_ROOT, "00-HE-THONG-THONG-TIN-CHUNG", "01-DINH-HUONG-TAM-NHIN", "company.config.json"),
    path.join(GROUP_ROOT, "company.config.json"),
  ].find((p) => fs.existsSync(p));
  if (cfgPath) {
    const cfg = readJsonSafe(cfgPath, { departments_registry: [] });
    const depts = Array.isArray(cfg.departments_registry) ? cfg.departments_registry : [];
    const ordered = departmentId
      ? [
          ...depts.filter((d) => d.id === departmentId || d.code === departmentId),
          ...depts.filter((d) => d.id !== departmentId && d.code !== departmentId),
        ]
      : depts;
    for (const d of ordered) {
      if (!d?.path) continue;
      const candidate = path.join(GROUP_ROOT, d.path, "YEU-CAU", "agent_tasks.json");
      if (!fs.existsSync(candidate)) continue;
      const s = readJsonSafe(candidate, { tasks: [] });
      if ((s.tasks || []).some((t) => t.task_id === taskId)) return candidate;
    }
    return "";
  }
  const fallback = path.join(GROUP_ROOT, "agent_tasks.json");
  return fs.existsSync(fallback) ? fallback : "";
}

function drainOutboxVerified(db) {
  const pending = db
    .prepare("SELECT * FROM runtime_outbox WHERE delivery_state = 'PENDING' ORDER BY created_at ASC LIMIT 30")
    .all();
  let applied = 0;

  for (const op of pending) {
    const already = db.prepare("SELECT 1 FROM runtime_applied_operations WHERE operation_id = ?").get(op.operation_id);
    const payload = parseJsonCol(op.payload, {});
    const nowIso = new Date().toISOString();

    if (already) {
      db.prepare("UPDATE runtime_outbox SET delivery_state = 'APPLIED', attempts = attempts + 1, updated_at = ? WHERE operation_id = ?")
        .run(nowIso, op.operation_id);
      if (payload.task_id && payload.run_id) {
        db.prepare("DELETE FROM runtime_claims WHERE task_id = ? AND run_id = ?").run(String(payload.task_id), String(payload.run_id));
      }
      continue;
    }

    if (op.target !== "AGENT_TASK_PROJECTION") {
      db.prepare("INSERT OR IGNORE INTO runtime_applied_operations (operation_id, target, applied_at) VALUES (?, ?, ?)").run(
        op.operation_id,
        op.target,
        nowIso
      );
      db.prepare("UPDATE runtime_outbox SET delivery_state = 'APPLIED', attempts = attempts + 1, updated_at = ? WHERE operation_id = ?")
        .run(nowIso, op.operation_id);
      applied++;
      continue;
    }

    const taskId = String(payload.task_id || "").trim();
    if (!taskId) {
      db.prepare("UPDATE runtime_outbox SET delivery_state = 'FAILED', attempts = attempts + 1, last_error = ?, updated_at = ? WHERE operation_id = ?")
        .run("Missing task_id in outbox payload", nowIso, op.operation_id);
      continue;
    }

    const targetPath = locateTaskJsonFile(taskId, payload.department_id);
    if (!targetPath) {
      db.prepare("UPDATE runtime_outbox SET attempts = attempts + 1, last_error = ?, updated_at = ? WHERE operation_id = ?")
        .run(`Target agent_tasks.json missing for task ${taskId}`, nowIso, op.operation_id);
      continue;
    }

    try {
      const outcome = withFileLock(targetPath, () => {
        const s = readJsonSafe(targetPath, { schema_version: "1.1.0", tasks: [], applied_operations: [] });
        if (Array.isArray(s.applied_operations) && s.applied_operations.includes(op.operation_id)) {
          return { status: "APPLIED" };
        }
        const idx = (s.tasks || []).findIndex((t) => t.task_id === taskId);
        if (idx === -1) {
          return { status: "RETRY", error: `Task '${taskId}' not found in ${targetPath}` };
        }
        const existing = s.tasks[idx];
        const incAttempt = Number(payload.attempt_no || 0);
        const prevAttempt = Number(existing.last_projected_attempt_no || 0);
        if (incAttempt > 0 && prevAttempt > 0 && incAttempt < prevAttempt) {
          return { status: "CONFLICT", error: `Stale attempt ${incAttempt} < ${prevAttempt}` };
        }
        const task = { ...existing };
        if (payload.decision === "PASSED") {
          task.status = "COMPLETED";
          task.execution_stage = "SUCCEEDED";
          task.progress_pct = 100;
          task.issue_reason = "";
          task.output_summary = `Đã nghiệm thu đạt (${payload.acceptance_id}) bởi ${payload.actor} · Run ${payload.run_id}.`;
        } else if (payload.decision === "FAILED") {
          task.status = "AGENT_ERROR";
          task.execution_stage = "FAILED";
          task.issue_reason = `Nghiệm thu không đạt (${payload.acceptance_id}): ${payload.reason || "kiểm tra artifact"}.`;
        }
        task.last_projected_run_id = String(payload.run_id || "");
        task.last_acceptance_id = String(payload.acceptance_id || "");
        if (incAttempt > 0) task.last_projected_attempt_no = incAttempt;
        task.updated_at = nowVnStr();
        s.tasks[idx] = task;
        s.applied_operations = [...(Array.isArray(s.applied_operations) ? s.applied_operations.slice(-200) : []), op.operation_id];
        writeJsonAtomic(targetPath, s);

        const verify = readJsonSafe(targetPath, null);
        const okOp = Array.isArray(verify?.applied_operations) && verify.applied_operations.includes(op.operation_id);
        const okTask = Array.isArray(verify?.tasks) && verify.tasks.some((t) => t.task_id === taskId && t.last_projected_run_id === String(payload.run_id || ""));
        if (!okOp || !okTask) return { status: "RETRY", error: "Read-back verification failed" };
        return { status: "APPLIED" };
      });

      if (outcome.status === "APPLIED") {
        db.exec("BEGIN IMMEDIATE;");
        db.prepare("INSERT OR IGNORE INTO runtime_applied_operations (operation_id, target, applied_at) VALUES (?, ?, ?)").run(
          op.operation_id,
          op.target,
          nowIso
        );
        db.prepare("UPDATE runtime_outbox SET delivery_state = 'APPLIED', attempts = attempts + 1, updated_at = ? WHERE operation_id = ?")
          .run(nowIso, op.operation_id);
        db.exec("COMMIT;");
        const stillPending = db
          .prepare("SELECT 1 FROM runtime_outbox WHERE aggregate_id = ? AND delivery_state = 'PENDING' LIMIT 1")
          .get(taskId);
        if (!stillPending && payload.run_id) {
          db.prepare("DELETE FROM runtime_claims WHERE task_id = ? AND run_id = ?").run(taskId, String(payload.run_id));
        }
        applied++;
        projectedTotal++;
      } else if (outcome.status === "CONFLICT") {
        db.prepare("UPDATE runtime_outbox SET delivery_state = 'FAILED', attempts = attempts + 1, last_error = ?, updated_at = ? WHERE operation_id = ?")
          .run(String(outcome.error || "Conflict").slice(0, 500), nowIso, op.operation_id);
      } else {
        db.prepare("UPDATE runtime_outbox SET attempts = attempts + 1, last_error = ?, updated_at = ? WHERE operation_id = ?")
          .run(String(outcome.error || "Retry").slice(0, 500), nowIso, op.operation_id);
      }
    } catch (err) {
      db.prepare("UPDATE runtime_outbox SET attempts = attempts + 1, last_error = ?, updated_at = ? WHERE operation_id = ?")
        .run(String(err?.message || err).slice(0, 500), nowIso, op.operation_id);
    }
  }
  return applied;
}

/**
 * 5. Maintenance + Stale Marking + Safe Orphan Claim Cleanup (respects pending outbox!)
 */
function runMaintenance(db) {
  const nowIso = new Date().toISOString();
  const staleBeforeIso = new Date(Date.now() - STALE_THRESHOLD_MS).toISOString();

  db.prepare(
    `UPDATE runtime_runs
     SET observation_state = 'STALE', updated_at = ?
     WHERE run_state IN ('STARTING','RUNNING','WAITING_PERMISSION','CANCEL_REQUESTED')
       AND observation_state = 'FRESH'
       AND updated_at < ?`
  ).run(nowIso, staleBeforeIso);

  db.prepare(
    `UPDATE runtime_permissions
     SET status = 'EXPIRED', version = version + 1, updated_at = ?
     WHERE status = 'PENDING' AND expires_at <= ?`
  ).run(nowIso, nowIso);

  db.prepare(
    `UPDATE runtime_messages
     SET delivery_state = 'EXPIRED', updated_at = ?
     WHERE mode = 'queue' AND delivery_state = 'ACCEPTED' AND expires_at IS NOT NULL AND expires_at <= ?`
  ).run(nowIso, nowIso);

  // Only remove orphaned claims for finalized runs that have NO pending outbox projections!
  db.prepare(
    `DELETE FROM runtime_claims
     WHERE run_id IN (
       SELECT r.id FROM runtime_runs r
       WHERE (r.run_state IN ('FAILED','CANCELLED')
          OR (r.run_state = 'SUCCEEDED' AND r.acceptance_state IN ('PASSED','FAILED','SUPERSEDED')))
         AND NOT EXISTS (
           SELECT 1 FROM runtime_outbox o
           WHERE o.aggregate_id = r.task_id AND o.delivery_state = 'PENDING'
         )
     )`
  ).run();
}

async function runCoordinatorCycle(isStartupRecovery = false) {
  if (cycleRunning) return { skipped: true };
  cycleRunning = true;
  lastTickAt = new Date().toISOString();
  tickCount += 1;
  let db = null;
  let summary = { takenOver: 0, reconciled: 0, dispatched: 0, projected: 0 };
  try {
    db = openDbReadWrite();
    if (!db) return summary;
    if (isStartupRecovery) {
      lastRecoveryScanAt = lastTickAt;
    }
    summary.takenOver = takeoverExpiredClaims(db);
    renewOwnLeases(db);
    summary.reconciled = await reconcileActiveNativeRuns(db);
    summary.dispatched = await dispatchQueuedNativeRuns(db);
    summary.projected = drainOutboxVerified(db);
    runMaintenance(db);
    lastError = "";
  } catch (err) {
    lastError = String(err?.message || err);
  } finally {
    try {
      db?.close();
    } catch {}
    cycleRunning = false;
  }
  return summary;
}

function collectHealthMetrics() {
  const latch = getEmergencyLatch();
  const base = {
    ok: true,
    service: "nextai-runtime-coordinator",
    version: "2.1.0",
    owner_id: OWNER_ID,
    group_root: GROUP_ROOT,
    db_path: DB_PATH,
    db_present: fs.existsSync(DB_PATH),
    daemon_url: DAEMON_URL,
    max_concurrent_runs: maxConcurrentRuns(),
    started_at: startedAt,
    last_recovery_scan_at: lastRecoveryScanAt,
    last_tick_at: lastTickAt,
    tick_count: tickCount,
    dispatched_total: dispatchedTotal,
    reconciled_total: reconciledTotal,
    projected_total: projectedTotal,
    last_error: lastError,
    emergency_stop: latch.active,
    emergency_reason: latch.reason,
    metrics: {
      queue_depth: 0,
      active_runs: 0,
      stale_or_reconciling: 0,
      pending_acceptance: 0,
      error_count: 0,
      projection_backlog: 0,
      unresolved_commands: 0,
      pending_permissions: 0,
      expired_claims: 0,
    },
  };

  let db = null;
  try {
    db = openDbReadWrite();
    if (!db) return base;
    const counts = db
      .prepare(
        `SELECT
           SUM(CASE WHEN run_state = 'QUEUED' THEN 1 ELSE 0 END) AS queued,
           SUM(CASE WHEN run_state IN ('STARTING','RUNNING','WAITING_PERMISSION','CANCEL_REQUESTED') THEN 1 ELSE 0 END) AS active,
           SUM(CASE WHEN run_state = 'RECONCILING' OR observation_state != 'FRESH' THEN 1 ELSE 0 END) AS stale_or_reconciling,
           SUM(CASE WHEN run_state = 'SUCCEEDED' AND acceptance_state = 'PENDING' THEN 1 ELSE 0 END) AS pending_acceptance,
           SUM(CASE WHEN run_state = 'FAILED' THEN 1 ELSE 0 END) AS failed
         FROM runtime_runs`
      )
      .get();
    const outboxPending = db.prepare("SELECT COUNT(*) AS cnt FROM runtime_outbox WHERE delivery_state = 'PENDING'").get();
    const unresolvedCmds = db
      .prepare("SELECT COUNT(*) AS cnt FROM runtime_commands WHERE dispatch_state IN ('UNKNOWN','WAITING_EXTERNAL')")
      .get();
    const pendingPerms = db.prepare("SELECT COUNT(*) AS cnt FROM runtime_permissions WHERE status = 'PENDING'").get();
    const expiredClaims = db.prepare("SELECT COUNT(*) AS cnt FROM runtime_claims WHERE lease_until <= ?").get(new Date().toISOString());

    base.metrics = {
      queue_depth: Number(counts?.queued || 0),
      active_runs: Number(counts?.active || 0),
      stale_or_reconciling: Number(counts?.stale_or_reconciling || 0),
      pending_acceptance: Number(counts?.pending_acceptance || 0),
      error_count: Number(counts?.failed || 0),
      projection_backlog: Number(outboxPending?.cnt || 0),
      unresolved_commands: Number(unresolvedCmds?.cnt || 0),
      pending_permissions: Number(pendingPerms?.cnt || 0),
      expired_claims: Number(expiredClaims?.cnt || 0),
    };
  } catch (err) {
    base.ok = false;
    base.last_error = String(err?.message || err);
  } finally {
    try {
      db?.close();
    } catch {}
  }
  return base;
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url || "/", `http://${HOST}:${PORT}`);
  res.setHeader("Content-Type", "application/json; charset=utf-8");

  if (req.method === "GET" && (url.pathname === "/health" || url.pathname === "/")) {
    const health = collectHealthMetrics();
    res.writeHead(health.ok ? 200 : 503);
    res.end(JSON.stringify(health, null, 2));
    return;
  }

  if (req.method === "POST" && (url.pathname === "/tick" || url.pathname === "/dispatch-once")) {
    const cycle = await runCoordinatorCycle(false);
    const health = collectHealthMetrics();
    res.writeHead(200);
    res.end(JSON.stringify({ ...health, cycle }, null, 2));
    return;
  }

  res.writeHead(404);
  res.end(JSON.stringify({ ok: false, error: "Not Found" }));
});

const timer = setInterval(() => {
  void runCoordinatorCycle(false);
}, FAST_LOOP_MS);

void runCoordinatorCycle(true);

server.listen(PORT, HOST, () => {
  console.log(
    JSON.stringify({
      event: "RUNTIME_COORDINATOR_STARTED",
      version: "2.1.0",
      host: HOST,
      port: PORT,
      owner_id: OWNER_ID,
      group_root: GROUP_ROOT,
      db_path: DB_PATH,
      daemon_url: DAEMON_URL,
      max_concurrent_runs: maxConcurrentRuns(),
    })
  );
});

for (const sig of ["SIGINT", "SIGTERM"]) {
  process.on(sig, () => {
    clearInterval(timer);
    server.close(() => process.exit(0));
  });
}
