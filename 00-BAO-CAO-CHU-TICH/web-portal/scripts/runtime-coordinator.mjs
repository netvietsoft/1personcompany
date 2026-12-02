#!/usr/bin/env node
/**
 * NextAI Runtime Coordinator Standalone Daemon v2.2 (RT-04 · Priorities 1–5 Hardened)
 * - Runs completely independently of Next.js HTTP handlers (port 4790 by default)
 * - Separates Liveness (`GET /live`) vs Readiness (`GET /ready` & `GET /health` -> HTTP 503 when DB missing/unwritable!)
 * - Explicitly advertises `supported_backends` (`["native"]` by default; adds `"paseo"` when NEXTAI_ENABLE_PASEO_WORKER=1 or NEXTAI_PASEO_URL is set)
 * - Enforces strict transactional CAS (`guardedUpdateRun`) on EVERY state mutation after network I/O:
 *   re-verifies `owner_id`, `fencing_token`, `lease_until`, `expected_version`, and `allowedCurrentStates` inside BEGIN IMMEDIATE
 *   so stale workers / late responses NEVER overwrite cancel or takeover decisions!
 * - Enforces strict department-only business projection (`YEU-CAU/agent_tasks.json`) + `INVALIDATED_BY_EPOCH` compensation + read-back verification!
 */

import http from "node:http";
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";

const PORT = Number(process.env.NEXTAI_COORDINATOR_PORT || 4790);
const HOST = process.env.NEXTAI_COORDINATOR_HOST || "127.0.0.1";
const DAEMON_URL = process.env.NEXTAI_DAEMON_URL || "http://127.0.0.1:4789";
const PASEO_URL = (process.env.NEXTAI_PASEO_URL || "").trim();
const GROUP_ROOT = path.resolve(
  process.env.NEXTAI_GROUP_ROOT || path.resolve(process.cwd(), "..", "..")
);
const DB_PATH = path.join(GROUP_ROOT, "00-BAO-CAO-CHU-TICH", "runtime_v2.sqlite");
const LATCH_PATH = path.join(GROUP_ROOT, "00-BAO-CAO-CHU-TICH", "RUNTIME_EMERGENCY_LATCH.json");
const SYS_CTRL_PATH = path.join(GROUP_ROOT, "00-BAO-CAO-CHU-TICH", "SYSTEM_CONTROL_STATE.json");
const CHECKPOINTS_PATH = path.join(GROUP_ROOT, "00-BAO-CAO-CHU-TICH", "RUNTIME_RECOVERY_CHECKPOINTS.json");
const OWNER_ID = process.env.NEXTAI_COORDINATOR_OWNER_ID || `coordinator-daemon:${process.pid}`;
const FAST_LOOP_MS = Number(process.env.NEXTAI_COORDINATOR_LOOP_MS || 3_000);
const LEASE_TTL_MS = 30_000;
const STALE_THRESHOLD_MS = 30_000;
const LOCK_STALE_MS = 15_000;

function getSupportedBackends() {
  const explicit = (process.env.NEXTAI_COORDINATOR_BACKENDS || "").trim();
  if (explicit) {
    return explicit
      .split(",")
      .map((s) => s.trim().toLowerCase())
      .filter(Boolean);
  }
  const list = ["native"];
  if (process.env.NEXTAI_ENABLE_PASEO_WORKER === "1" || Boolean(PASEO_URL)) {
    list.push("paseo");
  }
  return list;
}

function maxConcurrentRuns() {
  const n = Number(process.env.NEXTAI_RUNTIME_MAX_CONCURRENT || 2);
  return Number.isFinite(n) && n >= 1 ? Math.floor(n) : 2;
}

const startedAt = new Date().toISOString();
let lastTickAt = "";
let lastSuccessfulTickAt = "";
let lastRecoveryScanAt = "";
let tickCount = 0;
let dispatchedTotal = 0;
let reconciledTotal = 0;
let projectedTotal = 0;
let staleWritesRejected = 0;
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
 * Re-validates HR employee-department membership before promoting a QUEUED run (F-08 drift protection).
 */
function verifyHrBeforeDispatch(run) {
  const cfgPath = path.join(GROUP_ROOT, "00-HE-THONG-THONG-TIN-CHUNG", "01-DINH-HUONG-TAM-NHIN", "company.config.json");
  if (!fs.existsSync(cfgPath)) return { ok: true };
  try {
    const cfg = JSON.parse(fs.readFileSync(cfgPath, "utf-8"));
    const depts = Array.isArray(cfg?.departments_registry) ? cfg.departments_registry : [];
    const dept = depts.find((d) => d.id === run.department_id);
    if (!dept) return { ok: false, reason: `Phòng ban '${run.department_id}' không còn trong company.config.json.` };
    const manifestPath = path.join(GROUP_ROOT, dept.path, "department.manifest.json");
    if (!fs.existsSync(manifestPath)) return { ok: false, reason: `Thiếu department.manifest.json của '${dept.id}'.` };
    const manifest = JSON.parse(fs.readFileSync(manifestPath, "utf-8"));
    const agents = Array.isArray(manifest?.agents) ? manifest.agents : [];
    const found = agents.some((a) => a.employee_code === run.employee_id || a.id === run.employee_id);
    if (!found) {
      return { ok: false, reason: `Nhân sự '${run.employee_id}' không còn thuộc phòng '${dept.id}' trước khi dispatch.` };
    }
    return { ok: true };
  } catch (err) {
    return { ok: false, reason: `Lỗi đọc HR config trước dispatch: ${String(err?.message || err).slice(0, 120)}` };
  }
}

/**
 * Priority 3 (F-07): Atomic Post-I/O Guarded Transition!
 * EVERY mutation after network I/O re-checks owner_id, fencing_token, lease_until, expected_version, and allowedCurrentStates
 * inside BEGIN IMMEDIATE. Stale workers / late backend responses can NEVER overwrite cancel or takeover decisions!
 */
function guardedUpdateRun(db, params) {
  const {
    runId,
    taskId,
    expectedOwnerId,
    expectedFencingToken,
    expectedVersion,
    allowedCurrentStates,
    requireClaim = true,
    applyFn,
  } = params;

  db.exec("BEGIN IMMEDIATE;");
  try {
    const curRun = db.prepare("SELECT * FROM runtime_runs WHERE id = ?").get(runId);
    if (!curRun) {
      db.exec("ROLLBACK;");
      staleWritesRejected++;
      return { applied: false, reason: "RUN_NOT_FOUND" };
    }
    if (expectedVersion !== undefined && Number(curRun.version) !== Number(expectedVersion)) {
      db.exec("ROLLBACK;");
      staleWritesRejected++;
      return { applied: false, reason: `VERSION_CONFLICT:${curRun.version}!=${expectedVersion}` };
    }
    if (Array.isArray(allowedCurrentStates) && !allowedCurrentStates.includes(curRun.run_state)) {
      db.exec("ROLLBACK;");
      staleWritesRejected++;
      return { applied: false, reason: `STATE_CHANGED:${curRun.run_state}` };
    }

    if (requireClaim) {
      const claim = db.prepare("SELECT * FROM runtime_claims WHERE task_id = ?").get(taskId);
      if (
        !claim ||
        claim.run_id !== runId ||
        (expectedOwnerId && claim.owner_id !== expectedOwnerId) ||
        (expectedFencingToken !== undefined && Number(claim.fencing_token) !== Number(expectedFencingToken)) ||
        Date.parse(claim.lease_until) <= Date.now()
      ) {
        db.exec("ROLLBACK;");
        staleWritesRejected++;
        return { applied: false, reason: "STALE_LEASE_OR_FENCING" };
      }
    }

    const res = applyFn(curRun);
    db.exec("COMMIT;");
    return { applied: true, result: res };
  } catch (err) {
    try {
      db.exec("ROLLBACK;");
    } catch {}
    throw err;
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
    db.exec("BEGIN IMMEDIATE;");
    try {
      const freshClaim = db.prepare("SELECT * FROM runtime_claims WHERE task_id = ?").get(c.task_id);
      const run = freshClaim ? db.prepare("SELECT * FROM runtime_runs WHERE id = ?").get(freshClaim.run_id) : null;
      if (
        !freshClaim ||
        !run ||
        Date.parse(freshClaim.lease_until) > Date.now() ||
        ["FAILED", "CANCELLED"].includes(run.run_state) ||
        (run.run_state === "SUCCEEDED" && ["PASSED", "FAILED", "SUPERSEDED"].includes(run.acceptance_state))
      ) {
        db.exec("ROLLBACK;");
        continue;
      }
      const nextToken = Number(freshClaim.fencing_token || 1) + 1;
      const nextLease = new Date(Date.now() + LEASE_TTL_MS).toISOString();
      const upd = db
        .prepare(
          "UPDATE runtime_claims SET owner_id = ?, lease_until = ?, fencing_token = ?, updated_at = ? WHERE task_id = ? AND fencing_token = ?"
        )
        .run(OWNER_ID, nextLease, nextToken, nowIso, freshClaim.task_id, freshClaim.fencing_token);
      if (upd.changes === 1) {
        appendRunEvent(db, run.id, "LEASE_TAKEN_OVER", {
          previous_owner: freshClaim.owner_id,
          new_owner: OWNER_ID,
          fencing_token: nextToken,
        });
        taken++;
      }
      db.exec("COMMIT;");
    } catch (err) {
      try {
        db.exec("ROLLBACK;");
      } catch {}
      throw err;
    }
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
 * 2. Reconcile Active / Stale Runs for ALL Served Backends (`native` + optional `paseo`) with CAS guards!
 */
async function reconcileActiveRuns(db, supportedBackends) {
  const placeholders = supportedBackends.map(() => "?").join(", ");
  const activeRuns = db
    .prepare(
      `SELECT * FROM runtime_runs
       WHERE runtime IN (${placeholders})
         AND run_state IN ('STARTING','RUNNING','WAITING_PERMISSION','CANCEL_REQUESTED','RECONCILING')
       ORDER BY updated_at ASC LIMIT 25`
    )
    .all(...supportedBackends);

  let updated = 0;
  for (const run of activeRuns) {
    // Only reconcile runs owned by this daemon (or take over expired claims first!)
    let claim = db.prepare("SELECT * FROM runtime_claims WHERE task_id = ?").get(run.task_id);
    if (!claim || claim.run_id !== run.id) continue;
    if (claim.owner_id !== OWNER_ID) {
      if (Date.parse(claim.lease_until) > Date.now()) continue;
      // Expired claim -> take over atomically before reconciling
      const nowTake = new Date().toISOString();
      const nextTok = Number(claim.fencing_token || 1) + 1;
      const nextLease = new Date(Date.now() + LEASE_TTL_MS).toISOString();
      const r = db
        .prepare("UPDATE runtime_claims SET owner_id = ?, lease_until = ?, fencing_token = ?, updated_at = ? WHERE task_id = ? AND fencing_token = ?")
        .run(OWNER_ID, nextLease, nextTok, nowTake, run.task_id, claim.fencing_token);
      if (r.changes !== 1) continue;
      claim = db.prepare("SELECT * FROM runtime_claims WHERE task_id = ?").get(run.task_id);
    }

    const baseUrl = run.runtime === "paseo" ? PASEO_URL : DAEMON_URL;
    if (!baseUrl) continue;

    const expectedVersion = Number(run.version);
    const expectedFencingToken = Number(claim.fencing_token);
    const jobId = run.external_turn_id || `turn:${run.id}:1`;

    let resp = await fetchJsonSafe(`${baseUrl}/jobs/${encodeURIComponent(jobId)}`);
    let job = resp.ok ? resp.data?.job : null;

    if (!job) {
      const listResp = await fetchJsonSafe(`${baseUrl}/jobs?limit=60`);
      const jobs = Array.isArray(listResp.data?.jobs) ? listResp.data.jobs : [];
      const matches = jobs.filter((j) => j.job_id === run.id || j.meta?.run_id === run.id);
      if (matches.length === 1) {
        job = matches[0];
      } else if (matches.length > 1) {
        guardedUpdateRun(db, {
          runId: run.id,
          taskId: run.task_id,
          expectedOwnerId: OWNER_ID,
          expectedFencingToken,
          expectedVersion,
          allowedCurrentStates: ["STARTING", "RUNNING", "RECONCILING", "CANCEL_REQUESTED"],
          applyFn: () => {
            appendRunEvent(db, run.id, "RECONCILE_AMBIGUOUS_SESSIONS", { candidates: matches.map((m) => m.job_id) });
          },
        });
        continue;
      }
    }

    if (!job) {
      if (run.run_state === "STARTING" && Date.now() - Date.parse(run.updated_at) > STALE_THRESHOLD_MS) {
        guardedUpdateRun(db, {
          runId: run.id,
          taskId: run.task_id,
          expectedOwnerId: OWNER_ID,
          expectedFencingToken,
          expectedVersion,
          allowedCurrentStates: ["STARTING"],
          applyFn: (cur) => {
            const nowIso = new Date().toISOString();
            db.prepare(
              "UPDATE runtime_runs SET run_state = 'RECONCILING', observation_state = 'STALE', version = version + 1, updated_at = ? WHERE id = ? AND version = ?"
            ).run(nowIso, cur.id, cur.version);
            appendRunEvent(db, cur.id, "RECONCILE_UNPROVEN_STATE", { reason: `Job not found on ${baseUrl} after startup` });
          },
        });
      }
      continue;
    }

    const st = String(job.status || "").toUpperCase();
    const evKey = `daemon:${job.job_id}:${st}`;
    const guard = guardedUpdateRun(db, {
      runId: run.id,
      taskId: run.task_id,
      expectedOwnerId: OWNER_ID,
      expectedFencingToken,
      expectedVersion,
      allowedCurrentStates: ["STARTING", "RUNNING", "WAITING_PERMISSION", "CANCEL_REQUESTED", "RECONCILING"],
      applyFn: (cur) => {
        const nowIso = new Date().toISOString();
        appendRunEvent(
          db,
          cur.id,
          `BACKEND_STATE_${st}`,
          { job_id: job.job_id, status: st, output_preview: String(job.result_text || "").slice(0, 400), error: job.error || "" },
          evKey
        );

        if (st === "COMPLETED") {
          db.prepare(
            `UPDATE runtime_runs
             SET run_state = 'SUCCEEDED', acceptance_state = CASE WHEN acceptance_state = 'NOT_READY' THEN 'PENDING' ELSE acceptance_state END,
                 observation_state = 'FRESH', external_turn_id = ?, finished_at = COALESCE(finished_at, ?), version = version + 1, updated_at = ?
             WHERE id = ? AND version = ?`
          ).run(job.job_id, nowIso, nowIso, cur.id, cur.version);
          if (cur.session_id) {
            db.prepare("DELETE FROM runtime_session_claims WHERE session_id = ? AND run_id = ?").run(cur.session_id, cur.id);
          }
          return true;
        }
        if (st === "FAILED") {
          db.prepare(
            `UPDATE runtime_runs
             SET run_state = 'FAILED', observation_state = 'FRESH', error_code = 'BACKEND_EXECUTION_FAILED',
                 error_message = ?, finished_at = COALESCE(finished_at, ?), version = version + 1, updated_at = ?
             WHERE id = ? AND version = ?`
          ).run(String(job.error || "Daemon job failed").slice(0, 500), nowIso, nowIso, cur.id, cur.version);
          if (cur.session_id) {
            db.prepare("DELETE FROM runtime_session_claims WHERE session_id = ? AND run_id = ?").run(cur.session_id, cur.id);
          }
          db.prepare("DELETE FROM runtime_claims WHERE task_id = ? AND run_id = ?").run(cur.task_id, cur.id);
          return true;
        }
        if (st === "CANCELLED") {
          db.prepare(
            `UPDATE runtime_runs
             SET run_state = 'CANCELLED', observation_state = 'FRESH', finished_at = COALESCE(finished_at, ?), version = version + 1, updated_at = ?
             WHERE id = ? AND version = ?`
          ).run(nowIso, nowIso, cur.id, cur.version);
          if (cur.session_id) {
            db.prepare("DELETE FROM runtime_session_claims WHERE session_id = ? AND run_id = ?").run(cur.session_id, cur.id);
          }
          db.prepare("DELETE FROM runtime_claims WHERE task_id = ? AND run_id = ?").run(cur.task_id, cur.id);
          return true;
        }
        if (st === "RUNNING" || st === "QUEUED") {
          db.prepare(
            `UPDATE runtime_runs
             SET run_state = CASE WHEN run_state = 'CANCEL_REQUESTED' THEN 'CANCEL_REQUESTED' ELSE 'RUNNING' END,
                 observation_state = 'FRESH', external_turn_id = ?, started_at = COALESCE(started_at, ?), version = version + 1, updated_at = ?
             WHERE id = ? AND version = ?`
          ).run(job.job_id, nowIso, nowIso, cur.id, cur.version);
          return true;
        }
        return false;
      },
    });
    if (guard.applied && guard.result) updated++;
  }
  reconciledTotal += updated;
  return updated;
}

/**
 * 3. Active Queue Dispatcher for ALL Served Backends (`native` + optional `paseo`) with Atomic Capacity & Post-I/O CAS!
 */
async function dispatchQueuedRuns(db, supportedBackends) {
  if (getEmergencyLatch().active) return 0;
  const cap = maxConcurrentRuns();
  const placeholders = supportedBackends.map(() => "?").join(", ");
  const queued = db
    .prepare(`SELECT * FROM runtime_runs WHERE run_state = 'QUEUED' AND runtime IN (${placeholders}) ORDER BY created_at ASC LIMIT 12`)
    .all(...supportedBackends);

  if (queued.length === 0) return 0;

  // Probe backend availability once per cycle
  const backendReady = {};
  if (supportedBackends.includes("native")) {
    backendReady.native = (await fetchJsonSafe(`${DAEMON_URL}/health`, { timeoutMs: 2000 })).ok;
  }
  if (supportedBackends.includes("paseo")) {
    backendReady.paseo = PASEO_URL ? (await fetchJsonSafe(`${PASEO_URL}/health`, { timeoutMs: 2000 })).ok : false;
  }

  let dispatched = 0;
  for (const run of queued) {
    if (getEmergencyLatch().active) break;
    if (!backendReady[run.runtime]) continue;

    // F-08: Re-verify HR employee membership before reserving a dispatch slot!
    const hrCheck = verifyHrBeforeDispatch(run);
    if (!hrCheck.ok) {
      db.exec("BEGIN IMMEDIATE;");
      try {
        const fresh = db.prepare("SELECT * FROM runtime_runs WHERE id = ?").get(run.id);
        if (fresh && fresh.run_state === "QUEUED") {
          const nowIso = new Date().toISOString();
          db.prepare(
            "UPDATE runtime_runs SET run_state = 'FAILED', error_code = 'POLICY_BLOCKED', error_message = ?, finished_at = ?, version = version + 1, updated_at = ? WHERE id = ? AND version = ?"
          ).run(hrCheck.reason, nowIso, nowIso, fresh.id, fresh.version);
          db.prepare("DELETE FROM runtime_claims WHERE task_id = ? AND run_id = ?").run(fresh.task_id, fresh.id);
          appendRunEvent(db, fresh.id, "HR_DRIFT_BLOCKED", { reason: hrCheck.reason });
        }
        db.exec("COMMIT;");
      } catch {
        try { db.exec("ROLLBACK;"); } catch {}
      }
      continue;
    }

    // Check capability gate for Paseo git-worktree
    const policy = parseJsonCol(run.policy_snapshot, {});
    if (run.runtime === "paseo" && policy.workspace_policy_id === "git-worktree") {
      db.exec("BEGIN IMMEDIATE;");
      try {
        const fresh = db.prepare("SELECT * FROM runtime_runs WHERE id = ?").get(run.id);
        if (fresh && fresh.run_state === "QUEUED") {
          const nowIso = new Date().toISOString();
          db.prepare(
            "UPDATE runtime_runs SET run_state = 'FAILED', error_code = 'UNSUPPORTED_CAPABILITY', error_message = 'Paseo backend chưa hỗ trợ git-worktree', finished_at = ?, version = version + 1, updated_at = ? WHERE id = ? AND version = ?"
          ).run(nowIso, nowIso, fresh.id, fresh.version);
          db.prepare("DELETE FROM runtime_claims WHERE task_id = ? AND run_id = ?").run(fresh.task_id, fresh.id);
          appendRunEvent(db, fresh.id, "CAPABILITY_REJECTED", { backend: "paseo", capability: "supports_worktree" });
        }
        db.exec("COMMIT;");
      } catch {
        try { db.exec("ROLLBACK;"); } catch {}
      }
      continue;
    }

    let reserved = false;
    let startingVersion = 0;
    let fencingToken = 1;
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

      const claim = db.prepare("SELECT * FROM runtime_claims WHERE task_id = ?").get(run.task_id);
      const nextLease = new Date(Date.now() + LEASE_TTL_MS).toISOString();
      if (claim && claim.run_id === run.id) {
        fencingToken = Number(claim.fencing_token || 1) + 1;
        db.prepare("UPDATE runtime_claims SET owner_id = ?, lease_until = ?, fencing_token = ?, updated_at = ? WHERE task_id = ?")
          .run(OWNER_ID, nextLease, fencingToken, nowIso, run.task_id);
      } else if (!claim) {
        fencingToken = 1;
        db.prepare("INSERT INTO runtime_claims (task_id, run_id, owner_id, lease_until, fencing_token, updated_at) VALUES (?, ?, ?, ?, 1, ?)")
          .run(run.task_id, run.id, OWNER_ID, nextLease, nowIso);
      } else {
        db.exec("ROLLBACK;");
        continue;
      }

      cmd = db
        .prepare("SELECT * FROM runtime_commands WHERE run_id = ? AND operation = 'CREATE_RUN' ORDER BY created_at DESC LIMIT 1")
        .get(run.id);

      const upd = db
        .prepare("UPDATE runtime_runs SET run_state = 'STARTING', version = version + 1, updated_at = ? WHERE id = ? AND version = ?")
        .run(nowIso, run.id, freshRun.version);
      if (upd.changes !== 1) {
        db.exec("ROLLBACK;");
        continue;
      }
      startingVersion = Number(freshRun.version) + 1;
      if (cmd) {
        db.prepare("UPDATE runtime_commands SET dispatch_state = 'DISPATCHING', version = version + 1, updated_at = ? WHERE id = ?")
          .run(nowIso, cmd.id);
      }
      appendRunEvent(db, run.id, "DAEMON_RUN_STARTING", { owner_id: OWNER_ID, fencing_token: fencingToken, capacity_limit: cap });
      db.exec("COMMIT;");
      reserved = true;
    } catch (err) {
      try { db.exec("ROLLBACK;"); } catch {}
      throw err;
    }

    if (!reserved) continue;

    const payload = parseJsonCol(cmd?.payload_json, {});
    const ws = run.workspace_id ? db.prepare("SELECT * FROM runtime_workspaces WHERE id = ?").get(run.workspace_id) : null;
    const extAgentId = `${run.runtime}:${run.id}`;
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
      backend: run.runtime,
      session_id: ses.id,
      external_agent_id: extAgentId,
      external_turn_id: turnJobId,
      command_id: cmd?.id || "",
      version: startingVersion,
      updated_at: nowIso,
    });

    const targetBaseUrl = run.runtime === "paseo" ? PASEO_URL : DAEMON_URL;
    const cliTool = mapProviderToCliTool(policy.provider, policy.model);
    const enqResp = await fetchJsonSafe(`${targetBaseUrl}/jobs/enqueue`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        job_id: turnJobId,
        scope: ses.id,
        kind: "task",
        backend: run.runtime,
        department_id: run.department_id,
        task_id: run.task_id,
        session_key: extAgentId,
        persist_session: false,
        cli_tool: cliTool,
        model: String(policy.model || "gemini-4-neon-medium"),
        effort: String(policy.effort || "medium"),
        permission_mode: policy.permission_mode || "read-only",
        prompt: String(payload.prompt || `Thực thi tác vụ ${run.task_id}`),
        cwd: ws?.canonical_path || GROUP_ROOT,
        timeout_ms: 240_000,
        meta: { run_id: run.id, task_id: run.task_id, department_id: run.department_id, command_id: cmd?.id || "", session_id: ses.id },
      }),
      timeoutMs: 5000,
    });

    // Priority 3 (F-07): Guarded post-I/O transition! Rejects late write if cancelled or taken over during network I/O!
    if (enqResp.ok) {
      const finalJobId = enqResp.data?.job_id || turnJobId;
      const g = guardedUpdateRun(db, {
        runId: run.id,
        taskId: run.task_id,
        expectedOwnerId: OWNER_ID,
        expectedFencingToken: fencingToken,
        expectedVersion: startingVersion,
        allowedCurrentStates: ["STARTING"],
        applyFn: (cur) => {
          const afterIso = new Date().toISOString();
          db.prepare(
            `UPDATE runtime_runs
             SET run_state = 'RUNNING', observation_state = 'FRESH', session_id = ?, external_turn_id = ?,
                 started_at = COALESCE(started_at, ?), version = version + 1, updated_at = ?
             WHERE id = ? AND version = ?`
          ).run(ses.id, finalJobId, afterIso, afterIso, cur.id, cur.version);
          if (cmd) {
            db.prepare(
              `UPDATE runtime_commands
               SET dispatch_state = 'CONFIRMED', target_session_id = ?, target_turn_id = ?, backend_receipt = ?, version = version + 1, updated_at = ?
               WHERE id = ?`
            ).run(ses.id, finalJobId, JSON.stringify(enqResp.data || {}), afterIso, cmd.id);
          }
          appendRunEvent(db, cur.id, "RUN_STARTED", { session_id: ses.id, external_turn_id: finalJobId, dispatched_by: OWNER_ID });
        },
      });
      if (g.applied) {
        dispatched++;
        dispatchedTotal++;
      }
    } else if (enqResp.status === 0) {
      guardedUpdateRun(db, {
        runId: run.id,
        taskId: run.task_id,
        expectedOwnerId: OWNER_ID,
        expectedFencingToken: fencingToken,
        expectedVersion: startingVersion,
        allowedCurrentStates: ["STARTING"],
        applyFn: (cur) => {
          const afterIso = new Date().toISOString();
          db.prepare(
            `UPDATE runtime_runs
             SET run_state = 'RECONCILING', observation_state = 'STALE', session_id = ?, external_turn_id = ?, version = version + 1, updated_at = ?
             WHERE id = ? AND version = ?`
          ).run(ses.id, turnJobId, afterIso, cur.id, cur.version);
          if (cmd) {
            db.prepare(
              `UPDATE runtime_commands
               SET dispatch_state = 'UNKNOWN', target_session_id = ?, target_turn_id = ?, error_message = ?, version = version + 1, updated_at = ?
               WHERE id = ?`
            ).run(ses.id, turnJobId, enqResp.error || `Transport error to ${targetBaseUrl}`, afterIso, cmd.id);
          }
          appendRunEvent(db, cur.id, "SEND_RESPONSE_LOST", { error: enqResp.error || "" });
        },
      });
    } else {
      guardedUpdateRun(db, {
        runId: run.id,
        taskId: run.task_id,
        expectedOwnerId: OWNER_ID,
        expectedFencingToken: fencingToken,
        expectedVersion: startingVersion,
        allowedCurrentStates: ["STARTING"],
        applyFn: (cur) => {
          const afterIso = new Date().toISOString();
          db.prepare(
            `UPDATE runtime_runs
             SET run_state = 'FAILED', error_code = 'BACKEND_UNAVAILABLE', error_message = ?, finished_at = ?, version = version + 1, updated_at = ?
             WHERE id = ? AND version = ?`
          ).run(`Daemon enqueue HTTP ${enqResp.status}`, afterIso, afterIso, cur.id, cur.version);
          if (cmd) {
            db.prepare(
              `UPDATE runtime_commands
               SET dispatch_state = 'FAILED', error_code = 'BACKEND_UNAVAILABLE', error_message = ?, version = version + 1, updated_at = ?
               WHERE id = ?`
            ).run(`Daemon enqueue HTTP ${enqResp.status}`, afterIso, cmd.id);
          }
          db.prepare("DELETE FROM runtime_session_claims WHERE session_id = ? AND run_id = ?").run(ses.id, cur.id);
          db.prepare("DELETE FROM runtime_claims WHERE task_id = ? AND run_id = ?").run(cur.task_id, cur.id);
          appendRunEvent(db, cur.id, "SEND_FAILED", { status: enqResp.status });
        },
      });
    }
  }

  return dispatched;
}

/**
 * 4. Strict Department-Only Verified Outbox Projector (Priority 1 + Priority 5!)
 */
function locateTaskJsonFile(taskId, departmentId) {
  const cfgPath = [
    path.join(GROUP_ROOT, "00-HE-THONG-THONG-TIN-CHUNG", "01-DINH-HUONG-TAM-NHIN", "company.config.json"),
    path.join(GROUP_ROOT, "company.config.json"),
  ].find((p) => fs.existsSync(p));
  if (cfgPath) {
    const cfg = readJsonSafe(cfgPath, { departments_registry: [] });
    const depts = Array.isArray(cfg.departments_registry) ? cfg.departments_registry : [];
    const deptKey = String(departmentId || "").trim();
    // Priority 1: NEVER fall through to other departments when department_id is known!
    if (deptKey) {
      const owned = depts.find((d) => d.id === deptKey || d.code === deptKey);
      if (!owned?.path) return "";
      const candidate = path.join(GROUP_ROOT, owned.path, "YEU-CAU", "agent_tasks.json");
      return fs.existsSync(candidate) ? candidate : "";
    }
    for (const d of depts) {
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
    const dec = String(payload.decision || "");

    if (already) {
      db.prepare("UPDATE runtime_outbox SET delivery_state = 'APPLIED', attempts = attempts + 1, updated_at = ? WHERE operation_id = ?")
        .run(nowIso, op.operation_id);
      if (dec !== "INVALIDATED_BY_EPOCH" && payload.task_id && payload.run_id) {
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
        .run(`Target agent_tasks.json missing in owned department '${payload.department_id || ""}' for task ${taskId}`, nowIso, op.operation_id);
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
        const expectedDept = String(payload.department_id || "").trim();
        const taskOwnerDept = String(existing.department_id || s.department_id || "").trim();
        if (expectedDept && taskOwnerDept && expectedDept !== taskOwnerDept) {
          return { status: "CONFLICT", error: `Cross-department mismatch ${expectedDept} != ${taskOwnerDept}` };
        }
        if (
          payload.task_revision !== undefined &&
          existing.task_revision !== undefined &&
          Number(existing.task_revision) > Number(payload.task_revision)
        ) {
          return { status: "CONFLICT", error: `Stale task_revision ${payload.task_revision} < ${existing.task_revision}` };
        }
        const incAttempt = Number(payload.attempt_no || 0);
        const prevAttempt = Number(existing.last_projected_attempt_no || 0);
        if (dec !== "INVALIDATED_BY_EPOCH" && incAttempt > 0 && prevAttempt > 0 && incAttempt < prevAttempt) {
          return { status: "CONFLICT", error: `Stale attempt ${incAttempt} < ${prevAttempt}` };
        }

        const task = { ...existing };
        if (dec === "PASSED") {
          task.status = "COMPLETED";
          task.execution_stage = "SUCCEEDED";
          task.progress_pct = 100;
          task.issue_reason = "";
          task.output_summary = `Đã nghiệm thu đạt (${payload.acceptance_id}) bởi ${payload.actor} · Run ${payload.run_id}.`;
        } else if (dec === "FAILED") {
          task.status = "AGENT_ERROR";
          task.execution_stage = "FAILED";
          task.issue_reason = `Nghiệm thu không đạt (${payload.acceptance_id}): ${payload.reason || "kiểm tra artifact"}.`;
        } else if (dec === "INVALIDATED_BY_EPOCH") {
          task.status = "IN_PROGRESS";
          task.execution_stage = "PENDING_ACCEPTANCE";
          task.progress_pct = 0;
          task.issue_reason = `Timeline epoch đổi (${payload.previous_epoch} -> ${payload.new_epoch}) — nghiệm thu cũ bị thu hồi.`;
          task.last_acceptance_id = "";
        }
        task.last_projected_run_id = String(payload.run_id || "");
        if (payload.acceptance_id) task.last_acceptance_id = String(payload.acceptance_id);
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
        if (dec !== "INVALIDATED_BY_EPOCH" && !stillPending && payload.run_id) {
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
 * 5. Maintenance + Stale Marking + Safe Orphan Claim Cleanup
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
  const supportedBackends = getSupportedBackends();
  try {
    db = openDbReadWrite();
    if (!db) return summary;
    if (isStartupRecovery) {
      lastRecoveryScanAt = lastTickAt;
    }
    summary.takenOver = takeoverExpiredClaims(db);
    renewOwnLeases(db);
    summary.reconciled = await reconcileActiveRuns(db, supportedBackends);
    summary.dispatched = await dispatchQueuedRuns(db, supportedBackends);
    summary.projected = drainOutboxVerified(db);
    runMaintenance(db);
    lastSuccessfulTickAt = new Date().toISOString();
    lastError = "";
  } catch (err) {
    lastError = String(err?.message || err);
  } finally {
    try { db?.close(); } catch {}
    cycleRunning = false;
  }
  return summary;
}

function collectHealthMetrics() {
  const latch = getEmergencyLatch();
  const dbPresent = fs.existsSync(DB_PATH);
  const supportedBackends = getSupportedBackends();
  const base = {
    ok: false,
    alive: true,
    ready: false,
    service: "nextai-runtime-coordinator",
    version: "2.2.0",
    owner_id: OWNER_ID,
    group_root: GROUP_ROOT,
    db_path: DB_PATH,
    db_present: dbPresent,
    db_writable: false,
    daemon_url: DAEMON_URL,
    paseo_url: PASEO_URL || null,
    supported_backends: supportedBackends,
    max_concurrent_runs: maxConcurrentRuns(),
    started_at: startedAt,
    last_recovery_scan_at: lastRecoveryScanAt,
    last_tick_at: lastTickAt,
    last_successful_tick_at: lastSuccessfulTickAt,
    tick_count: tickCount,
    dispatched_total: dispatchedTotal,
    reconciled_total: reconciledTotal,
    projected_total: projectedTotal,
    stale_writes_rejected: staleWritesRejected,
    last_error: lastError,
    emergency_stop: latch.active,
    emergency_reason: latch.reason,
    readiness_reasons: [],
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

  if (!dbPresent) {
    base.readiness_reasons.push("SQLITE_DB_NOT_INITIALIZED");
    return base;
  }

  let db = null;
  try {
    db = openDbReadWrite();
    if (!db) {
      base.readiness_reasons.push("SQLITE_OPEN_FAILED");
      return base;
    }
    const check = db.prepare("SELECT 1 AS ok FROM runtime_runs LIMIT 1").all();
    void check;
    base.db_writable = true;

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
    base.ready = !lastError;
    base.ok = base.ready;
    if (lastError) base.readiness_reasons.push(`LAST_TICK_ERROR:${lastError}`);
  } catch (err) {
    base.ready = false;
    base.ok = false;
    base.last_error = String(err?.message || err);
    base.readiness_reasons.push(`DB_QUERY_FAILED:${base.last_error}`);
  } finally {
    try { db?.close(); } catch {}
  }
  return base;
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url || "/", `http://${HOST}:${PORT}`);
  res.setHeader("Content-Type", "application/json; charset=utf-8");

  // Liveness: process alive only (always 200)
  if (req.method === "GET" && url.pathname === "/live") {
    res.writeHead(200);
    res.end(
      JSON.stringify({
        alive: true,
        service: "nextai-runtime-coordinator",
        version: "2.2.0",
        owner_id: OWNER_ID,
        supported_backends: getSupportedBackends(),
        started_at: startedAt,
      })
    );
    return;
  }

  // Readiness & Health: HTTP 503 when DB is missing/unwritable or unready (unless ?liveness=1!)
  if (req.method === "GET" && (url.pathname === "/ready" || url.pathname === "/health" || url.pathname === "/")) {
    const health = collectHealthMetrics();
    const livenessMode = url.searchParams.get("liveness") === "1";
    const statusCode = livenessMode ? 200 : health.ready ? 200 : 503;
    res.writeHead(statusCode);
    res.end(JSON.stringify(health, null, 2));
    return;
  }

  if (req.method === "POST" && (url.pathname === "/tick" || url.pathname === "/dispatch-once")) {
    const cycle = await runCoordinatorCycle(false);
    const health = collectHealthMetrics();
    res.writeHead(health.ready ? 200 : 503);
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
      version: "2.2.0",
      host: HOST,
      port: PORT,
      owner_id: OWNER_ID,
      group_root: GROUP_ROOT,
      db_path: DB_PATH,
      daemon_url: DAEMON_URL,
      supported_backends: getSupportedBackends(),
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
