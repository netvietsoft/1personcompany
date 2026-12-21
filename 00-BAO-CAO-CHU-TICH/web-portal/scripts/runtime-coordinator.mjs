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
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";

const VERIFIER_SCRIPT_PATH = path.join(path.dirname(fileURLToPath(import.meta.url)), "runtime-verifier.mjs");
const MAX_CONCURRENT_VERIFIERS = Math.max(1, Number(process.env.NEXTAI_MAX_CONCURRENT_VERIFIERS || 2));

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
const LOCK_PATH = path.join(GROUP_ROOT, "00-BAO-CAO-CHU-TICH", "RUNTIME_COORDINATOR.lock");
const OWNER_ID = process.env.NEXTAI_COORDINATOR_OWNER_ID || `coordinator-daemon:${process.pid}`;
const FAST_LOOP_MS = Number(process.env.NEXTAI_COORDINATOR_LOOP_MS || 3_000);
const LEASE_TTL_MS = 30_000;
const STALE_THRESHOLD_MS = Math.max(50, Number(process.env.NEXTAI_STALE_MS || 30_000));
const LOCK_STALE_MS = 15_000;

function isValidHttpUrl(raw) {
  const s = String(raw || "").trim();
  if (!s) return false;
  try {
    const u = new URL(s);
    return u.protocol === "http:" || u.protocol === "https:";
  } catch {
    return false;
  }
}

function getBackendsConfig() {
  const paseoUrlValid = isValidHttpUrl(PASEO_URL);
  const paseoFlag = process.env.NEXTAI_ENABLE_PASEO_WORKER === "1";
  const misconfigured = [];
  const explicit = (process.env.NEXTAI_COORDINATOR_BACKENDS || "").trim();
  if (explicit) {
    const requested = explicit
      .split(",")
      .map((s) => s.trim().toLowerCase())
      .filter(Boolean);
    const supported = [];
    for (const b of requested) {
      if (b === "paseo" && !paseoUrlValid) {
        misconfigured.push({
          backend: "paseo",
          reason: "NEXTAI_COORDINATOR_BACKENDS chứa 'paseo' nhưng thiếu NEXTAI_PASEO_URL hợp lệ (http/https).",
        });
        continue;
      }
      supported.push(b);
    }
    return { supported, misconfigured };
  }
  const supported = ["native"];
  if (paseoFlag && paseoUrlValid) {
    supported.push("paseo");
  } else if (paseoFlag && !paseoUrlValid) {
    misconfigured.push({
      backend: "paseo",
      reason: "NEXTAI_ENABLE_PASEO_WORKER=1 nhưng thiếu NEXTAI_PASEO_URL hợp lệ — không quảng cáo consumer Paseo.",
    });
  }
  return { supported, misconfigured };
}

function getSupportedBackends() {
  return getBackendsConfig().supported;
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
let lastWatchdogPingMs = 0;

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
  db.prepare("UPDATE runtime_runs SET last_event_seq = ? WHERE id = ?").run(nextSeq, runId);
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
  if (process.env.NEXTAI_RUNTIME_STRICT_HR === "0") return { ok: true };
  const cfgPath = path.join(GROUP_ROOT, "00-HE-THONG-THONG-TIN-CHUNG", "01-DINH-HUONG-TAM-NHIN", "company.config.json");
  if (!fs.existsSync(cfgPath)) {
    // LOW-01: Fail CLOSED when corporate HR configuration is missing!
    return {
      ok: false,
      reason: "Thiếu tệp cấu hình tập đoàn (company.config.json) để xác thực nhân sự HR trước khi dispatch (fail-closed).",
    };
  }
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
 * Atomic single-transaction lease takeover helper (Priority 3: reused in BOTH takeoverExpiredClaims AND reconcileActiveRuns!)
 */
function tryTakeoverExpiredClaimAtomic(db, taskId, expectedRunId = null) {
  const nowIso = new Date().toISOString();
  db.exec("BEGIN IMMEDIATE;");
  try {
    const freshClaim = db.prepare("SELECT * FROM runtime_claims WHERE task_id = ?").get(taskId);
    if (!freshClaim) {
      db.exec("ROLLBACK;");
      return { taken: false, claim: null };
    }
    if (expectedRunId && freshClaim.run_id !== expectedRunId) {
      db.exec("ROLLBACK;");
      return { taken: false, claim: null };
    }
    if (freshClaim.owner_id === OWNER_ID) {
      db.exec("COMMIT;");
      return { taken: false, claim: freshClaim };
    }
    const run = db.prepare("SELECT * FROM runtime_runs WHERE id = ?").get(freshClaim.run_id);
    if (
      !run ||
      freshClaim.lease_until > nowIso ||
      ["FAILED", "CANCELLED"].includes(run.run_state) ||
      (run.run_state === "SUCCEEDED" && ["PASSED", "FAILED", "SUPERSEDED"].includes(run.acceptance_state))
    ) {
      db.exec("ROLLBACK;");
      return { taken: false, claim: null };
    }
    const nextToken = Number(freshClaim.fencing_token || 1) + 1;
    const nextLease = new Date(Date.now() + LEASE_TTL_MS).toISOString();
    const upd = db
      .prepare(
        "UPDATE runtime_claims SET owner_id = ?, lease_until = ?, fencing_token = ?, updated_at = ? WHERE task_id = ? AND fencing_token = ? AND lease_until <= ?"
      )
      .run(OWNER_ID, nextLease, nextToken, nowIso, freshClaim.task_id, freshClaim.fencing_token, nowIso);
    if (upd.changes !== 1) {
      db.exec("ROLLBACK;");
      return { taken: false, claim: null };
    }
    appendRunEvent(db, run.id, "LEASE_TAKEN_OVER", {
      previous_owner: freshClaim.owner_id,
      new_owner: OWNER_ID,
      fencing_token: nextToken,
    });
    const updatedClaim = db.prepare("SELECT * FROM runtime_claims WHERE task_id = ?").get(taskId);
    db.exec("COMMIT;");
    return { taken: true, claim: updatedClaim };
  } catch (err) {
    try { db.exec("ROLLBACK;"); } catch {}
    throw err;
  }
}

/**
 * 1. Startup / Periodic Lease Takeover & Recovery Scan (F-05, AC-04, v2.3 Priority 3)
 */
function takeoverExpiredClaims(db) {
  const nowIso = new Date().toISOString();
  const expired = db.prepare("SELECT task_id, run_id FROM runtime_claims WHERE lease_until <= ?").all(nowIso);
  let taken = 0;
  for (const c of expired) {
    const res = tryTakeoverExpiredClaimAtomic(db, c.task_id, c.run_id);
    if (res.taken) taken++;
  }
  return taken;
}

function renewOwnLeases(db) {
  const nowIso = new Date().toISOString();
  const nextLease = new Date(Date.now() + LEASE_TTL_MS).toISOString();
  db.prepare("UPDATE runtime_claims SET lease_until = ?, updated_at = ? WHERE owner_id = ?").run(nextLease, nowIso, OWNER_ID);
  db.prepare("UPDATE runtime_session_claims SET lease_until = ?, updated_at = ? WHERE owner_id = ?").run(nextLease, nowIso, OWNER_ID);
}

function markPendingCancelCommandsConfirmed(db, runId, receiptObj, resultObj) {
  const nowIso = new Date().toISOString();
  db.prepare(
    `UPDATE runtime_commands
     SET dispatch_state = 'CONFIRMED', backend_receipt = ?, result_json = ?, version = version + 1, updated_at = ?
     WHERE run_id = ? AND operation = 'CANCEL_RUN' AND dispatch_state IN ('ACCEPTED','DISPATCHING','UNKNOWN')`
  ).run(JSON.stringify(receiptObj || {}), JSON.stringify(resultObj || {}), nowIso, runId);
}

/**
 * 2. Reconcile Active / Stale Runs for ALL Served Backends (`native` + optional `paseo`) with Atomic Takeover & Cancel Forwarding!
 */
async function reconcileActiveRuns(db, supportedBackends) {
  if (supportedBackends.length === 0) return 0;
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
    // Priority 3: Use single atomic BEGIN IMMEDIATE lease takeover (NEVER split check & update!)
    let claim = db.prepare("SELECT * FROM runtime_claims WHERE task_id = ?").get(run.task_id);
    if (!claim || claim.run_id !== run.id) continue;
    if (claim.owner_id !== OWNER_ID) {
      const takeover = tryTakeoverExpiredClaimAtomic(db, run.task_id, run.id);
      if (!takeover.claim || takeover.claim.owner_id !== OWNER_ID) continue;
      claim = takeover.claim;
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
      const staleAgeMs = Date.now() - Date.parse(run.updated_at);
      if (run.run_state === "STARTING" && staleAgeMs > STALE_THRESHOLD_MS) {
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
      } else if (run.run_state === "CANCEL_REQUESTED" && staleAgeMs > STALE_THRESHOLD_MS) {
        // HIGH-04 & NEW-HIGH-04: Keep `run_state = 'CANCEL_REQUESTED'` (NEVER overwrite to RECONCILING which could resurrect RUNNING!)
        // Mark observation_state = 'STALE' + emit explicit audit event so operator/reconciler sees unproven cancel cleanly.
        guardedUpdateRun(db, {
          runId: run.id,
          taskId: run.task_id,
          expectedOwnerId: OWNER_ID,
          expectedFencingToken,
          expectedVersion,
          allowedCurrentStates: ["CANCEL_REQUESTED"],
          applyFn: (cur) => {
            const nowIso = new Date().toISOString();
            db.prepare(
              "UPDATE runtime_runs SET observation_state = 'STALE', version = version + 1, updated_at = ? WHERE id = ? AND version = ?"
            ).run(nowIso, cur.id, cur.version);
            appendRunEvent(
              db,
              cur.id,
              "CANCEL_UNPROVEN_NO_BACKEND_JOB",
              { reason: `Backend ${baseUrl} returned 0 matching jobs after ${Math.round(staleAgeMs / 1000)}s while CANCEL_REQUESTED — keeping CANCEL_REQUESTED/STALE (unproven cancel).` },
              `cancel_unproven:${cur.id}`
            );
          },
        });
      }
      continue;
    }

    let st = String(job.status || "").toUpperCase();
    const pendingCancelExists = Boolean(
      db
        .prepare(
          "SELECT 1 FROM runtime_commands WHERE run_id = ? AND operation = 'CANCEL_RUN' AND dispatch_state IN ('ACCEPTED','DISPATCHING','WAITING_EXTERNAL','UNKNOWN') LIMIT 1"
        )
        .get(run.id)
    );

    // Priority 3 & NEW-HIGH-04: If run is CANCEL_REQUESTED OR has ANY pending CANCEL_RUN command,
    // NEVER resurrect RUNNING — IMMEDIATELY forward cancel to backend!
    if ((run.run_state === "CANCEL_REQUESTED" || pendingCancelExists) && !["COMPLETED", "FAILED", "CANCELLED"].includes(st)) {
      const cancelResp = await fetchJsonSafe(`${baseUrl}/jobs/${encodeURIComponent(job.job_id)}/cancel`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ run_id: run.id, reason: "Forwarded pre-session cancel intent on reconcile" }),
        timeoutMs: 4000,
      });
      if (cancelResp.ok && cancelResp.data?.cancelled === true && cancelResp.data?.process_exited === true) {
        st = "CANCELLED";
      } else {
        const recheck = await fetchJsonSafe(`${baseUrl}/jobs/${encodeURIComponent(job.job_id)}`);
        if (recheck.ok && recheck.data?.job) {
          job = recheck.data.job;
          st = String(job.status || "").toUpperCase();
        }
      }
    }

    const evKey = `daemon:${job.job_id}:${st}`;
    // v2.5 Fix (P1 Full Deliverable + V25-HIGH-02): Persist FULL UNTRUNCATED UTF-8 worker output to disk with SHA-256 BEFORE marking COMPLETED!
    let persistedOutputMeta = null;
    if (st === "COMPLETED") {
      try {
        const fullText = String(job.result_text || "");
        const outputsDir = path.join(GROUP_ROOT, "00-BAO-CAO-CHU-TICH", ".runtime-outputs");
        fs.mkdirSync(outputsDir, { recursive: true });
        const safeFileName = `${String(run.id || "RUN").replace(/[^A-Za-z0-9._-]/g, "_")}.txt`;
        const absOutPath = path.join(outputsDir, safeFileName);
        const tmpOutPath = `${absOutPath}.${process.pid}.${Date.now()}.tmp`;
        const buf = Buffer.from(fullText, "utf-8");
        fs.writeFileSync(tmpOutPath, buf);
        fs.renameSync(tmpOutPath, absOutPath);
        persistedOutputMeta = {
          output_file_rel: `00-BAO-CAO-CHU-TICH/.runtime-outputs/${safeFileName}`,
          output_sha256: crypto.createHash("sha256").update(buf).digest("hex"),
          output_chars: fullText.length,
          output_bytes: buf.byteLength,
        };
      } catch (persistErr) {
        // V25-HIGH-02: Fail closed on disk write error — log and retry next reconcile tick instead of silently truncating to 400 chars!
        lastError = `PersistFullOutput(${run.id}): ${persistErr?.message || persistErr}`;
        continue;
      }
    }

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
          {
            job_id: job.job_id,
            status: st,
            output_preview: String(job.result_text || "").slice(0, 400),
            ...(persistedOutputMeta || {}),
            error: job.error || "",
          },
          evKey
        );

        if (st === "COMPLETED") {
          db.prepare(
            `UPDATE runtime_runs
             SET run_state = 'SUCCEEDED', acceptance_state = CASE WHEN acceptance_state = 'NOT_READY' THEN 'PENDING' ELSE acceptance_state END,
                 observation_state = 'FRESH', external_turn_id = ?, finished_at = COALESCE(finished_at, ?), version = version + 1, updated_at = ?
             WHERE id = ? AND version = ?`
          ).run(job.job_id, nowIso, nowIso, cur.id, cur.version);
          if (cur.run_state === "CANCEL_REQUESTED" || pendingCancelExists) {
            markPendingCancelCommandsConfirmed(db, cur.id, { job_id: job.job_id, status: st }, { effect: "ALREADY_FINISHED", actual_state: "SUCCEEDED" });
          }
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
          if (cur.run_state === "CANCEL_REQUESTED" || pendingCancelExists) {
            markPendingCancelCommandsConfirmed(db, cur.id, { job_id: job.job_id, status: st }, { effect: "ALREADY_FINISHED", actual_state: "FAILED" });
          }
          if (cur.session_id) {
            db.prepare("DELETE FROM runtime_session_claims WHERE session_id = ? AND run_id = ?").run(cur.session_id, cur.id);
          }
          db.prepare("DELETE FROM runtime_claims WHERE task_id = ? AND run_id = ?").run(cur.task_id, cur.id);
          // ERR-043 (21/12/2026): FAILED runs were never reflected on agent_tasks.json, so the board kept showing
          // IN_PROGRESS/QUEUED 0% and the CEO concluded "queue not running". Project the failure honestly.
          enqueueRunStateProjection(db, cur, {
            decision: "RUN_FAILED",
            reason: String(job.error || "Daemon job failed").slice(0, 500),
            error_code: "BACKEND_EXECUTION_FAILED",
            timed_out: /timeout|quá thời gian|timed out/i.test(String(job.error || "")),
            job_id: job.job_id,
          });
          return true;
        }
        if (st === "CANCELLED") {
          db.prepare(
            `UPDATE runtime_runs
             SET run_state = 'CANCELLED', observation_state = 'FRESH', external_turn_id = ?, finished_at = COALESCE(finished_at, ?), version = version + 1, updated_at = ?
             WHERE id = ? AND version = ?`
          ).run(job.job_id, nowIso, nowIso, cur.id, cur.version);
          markPendingCancelCommandsConfirmed(db, cur.id, { job_id: job.job_id, status: "CANCELLED" }, { effect: "CANCELLED_ON_RECONCILE" });
          if (cur.session_id) {
            db.prepare("DELETE FROM runtime_session_claims WHERE session_id = ? AND run_id = ?").run(cur.session_id, cur.id);
          }
          db.prepare("DELETE FROM runtime_claims WHERE task_id = ? AND run_id = ?").run(cur.task_id, cur.id);
          return true;
        }
        if (st === "RUNNING" || st === "QUEUED" || st === "CANCEL_REQUESTED") {
          const keepCancelRequested = st === "CANCEL_REQUESTED" || cur.run_state === "CANCEL_REQUESTED" || pendingCancelExists;
          db.prepare(
            `UPDATE runtime_runs
             SET run_state = ?,
                 observation_state = 'FRESH', external_turn_id = ?, started_at = COALESCE(started_at, ?), version = version + 1, updated_at = ?
             WHERE id = ? AND version = ?`
          ).run(keepCancelRequested ? "CANCEL_REQUESTED" : "RUNNING", job.job_id, nowIso, nowIso, cur.id, cur.version);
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
const RUN_TIMEOUT_DEFAULT_MS = Number(process.env.NEXTAI_RUN_TIMEOUT_DEFAULT_MS || 480_000);
const RUN_TIMEOUT_CODEX_MS = Number(process.env.NEXTAI_RUN_TIMEOUT_CODEX_MS || 720_000);
const RUN_TIMEOUT_MAX_MS = 1_800_000;
function resolveRunTimeoutMs(policy, cliTool) {
  const fromPolicy = Number(policy?.timeout_ms || policy?.timeout_seconds * 1000 || 0);
  if (Number.isFinite(fromPolicy) && fromPolicy >= 60_000) return Math.min(fromPolicy, RUN_TIMEOUT_MAX_MS);
  if (String(cliTool || "").toLowerCase() === "codex") return RUN_TIMEOUT_CODEX_MS;
  return RUN_TIMEOUT_DEFAULT_MS;
}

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
        // ERR-044 (21/12/2026): 240s was shorter than real sync/reconcile work (280-320s) and produced false FAILED runs.
        // Honour the task policy first, then a per-runtime default (codex code work needs the most headroom).
        timeout_ms: resolveRunTimeoutMs(policy, cliTool),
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
      } else {
        // Priority 3: If run transitioned to CANCEL_REQUESTED (or CANCELLED) while enqueue HTTP was in flight,
        // immediately forward cancel to backend so the newly created job does not run orphaned!
        const curAfterReject = db.prepare("SELECT * FROM runtime_runs WHERE id = ?").get(run.id);
        if (curAfterReject && ["CANCEL_REQUESTED", "CANCELLED"].includes(curAfterReject.run_state)) {
          const cancelAfterEnq = await fetchJsonSafe(`${targetBaseUrl}/jobs/${encodeURIComponent(finalJobId)}/cancel`, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ run_id: run.id, reason: "Cancel arrived mid-enqueue" }),
            timeoutMs: 3000,
          });
          if (curAfterReject.run_state === "CANCEL_REQUESTED") {
            const afterCancelIso = new Date().toISOString();
            const confirmedExited =
              cancelAfterEnq.ok &&
              cancelAfterEnq.data?.cancelled === true &&
              cancelAfterEnq.data?.process_exited === true;
            // v2.4 Finding #5 (HIGH-06): Enforce FULL post-I/O ownership + fencing_token + unexpired lease_until check!
            db.exec("BEGIN IMMEDIATE;");
            try {
              const recheck = db.prepare("SELECT * FROM runtime_runs WHERE id = ?").get(run.id);
              const claimRecheck = db.prepare("SELECT * FROM runtime_claims WHERE task_id = ?").get(run.task_id);
              const leaseAlive =
                Boolean(claimRecheck?.lease_until) && Date.parse(String(claimRecheck.lease_until)) > Date.now();
              const ownsClaim =
                Boolean(claimRecheck) &&
                claimRecheck.run_id === run.id &&
                claimRecheck.owner_id === OWNER_ID &&
                Number(claimRecheck.fencing_token) === Number(fencingToken) &&
                leaseAlive;
              if (recheck && recheck.run_state === "CANCEL_REQUESTED" && ownsClaim) {
                if (confirmedExited) {
                  db.prepare(
                    "UPDATE runtime_runs SET run_state = 'CANCELLED', session_id = COALESCE(session_id, ?), external_turn_id = ?, observation_state = 'FRESH', finished_at = COALESCE(finished_at, ?), version = version + 1, updated_at = ? WHERE id = ? AND version = ?"
                  ).run(ses.id, finalJobId, afterCancelIso, afterCancelIso, recheck.id, recheck.version);
                  markPendingCancelCommandsConfirmed(db, recheck.id, cancelAfterEnq.data, { effect: "CANCELLED_MID_ENQUEUE" });
                  db.prepare("DELETE FROM runtime_session_claims WHERE session_id = ? AND run_id = ?").run(ses.id, recheck.id);
                  db.prepare("DELETE FROM runtime_claims WHERE task_id = ? AND run_id = ?").run(recheck.task_id, recheck.id);
                  appendRunEvent(db, recheck.id, "CANCEL_FORWARDED_MID_ENQUEUE", { external_turn_id: finalJobId, process_exited: true });
                } else {
                  db.prepare(
                    "UPDATE runtime_runs SET session_id = COALESCE(session_id, ?), external_turn_id = COALESCE(external_turn_id, ?), observation_state = 'FRESH', version = version + 1, updated_at = ? WHERE id = ? AND version = ? AND run_state = 'CANCEL_REQUESTED'"
                  ).run(ses.id, finalJobId, afterCancelIso, recheck.id, recheck.version);
                  appendRunEvent(db, recheck.id, "CANCEL_ACCEPTED_AWAITING_EXIT_MID_ENQUEUE", {
                    external_turn_id: finalJobId,
                    accepted: Boolean(cancelAfterEnq.data?.accepted),
                    backend_status: cancelAfterEnq.data?.status || "",
                  });
                }
              }
              db.exec("COMMIT;");
            } catch {
              try { db.exec("ROLLBACK;"); } catch {}
            }
          }
        }
      }
    } else if (enqResp.status === 0) {
      const lostRes = guardedUpdateRun(db, {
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
      // HIGH-04 & HIGH-06: Enforce unexpired lease_until + owner_id + fencing_token!
      if (!lostRes.applied) {
        db.exec("BEGIN IMMEDIATE;");
        try {
          const curNow = db.prepare("SELECT * FROM runtime_runs WHERE id = ?").get(run.id);
          const claimNow = db.prepare("SELECT * FROM runtime_claims WHERE task_id = ?").get(run.task_id);
          const leaseNowAlive =
            Boolean(claimNow?.lease_until) && Date.parse(String(claimNow.lease_until)) > Date.now();
          if (
            curNow &&
            curNow.run_state === "CANCEL_REQUESTED" &&
            claimNow &&
            claimNow.run_id === run.id &&
            claimNow.owner_id === OWNER_ID &&
            Number(claimNow.fencing_token) === Number(fencingToken) &&
            leaseNowAlive
          ) {
            const afterIso = new Date().toISOString();
            db.prepare(
              `UPDATE runtime_runs
               SET session_id = COALESCE(session_id, ?), external_turn_id = COALESCE(external_turn_id, ?),
                   observation_state = 'STALE', version = version + 1, updated_at = ?
               WHERE id = ? AND version = ?`
            ).run(ses.id, turnJobId, afterIso, curNow.id, curNow.version);
            if (cmd) {
              db.prepare(
                `UPDATE runtime_commands
                 SET dispatch_state = 'UNKNOWN', target_session_id = ?, target_turn_id = ?, error_message = ?, version = version + 1, updated_at = ?
                 WHERE id = ?`
              ).run(ses.id, turnJobId, enqResp.error || `Transport error to ${targetBaseUrl} while CANCEL_REQUESTED`, afterIso, cmd.id);
            }
            appendRunEvent(db, curNow.id, "SEND_RESPONSE_LOST_WHILE_CANCEL_REQUESTED", {
              session_id: ses.id,
              external_turn_id: turnJobId,
              error: enqResp.error || "",
            });
          }
          db.exec("COMMIT;");
        } catch {
          try { db.exec("ROLLBACK;"); } catch {}
        }
      }
    } else {
      const failRes = guardedUpdateRun(db, {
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
      // HIGH-06: If CANCEL_REQUESTED arrived while enqueue HTTP returned 4xx/5xx (no backend job was started),
      // transition cleanly to CANCELLED & mark CREATE_RUN FAILED so neither stays stuck!
      if (!failRes.applied) {
        guardedUpdateRun(db, {
          runId: run.id,
          taskId: run.task_id,
          expectedOwnerId: OWNER_ID,
          expectedFencingToken: fencingToken,
          allowedCurrentStates: ["CANCEL_REQUESTED"],
          applyFn: (cur) => {
            const afterIso = new Date().toISOString();
            db.prepare(
              `UPDATE runtime_runs
               SET run_state = 'CANCELLED', observation_state = 'FRESH', finished_at = COALESCE(finished_at, ?), version = version + 1, updated_at = ?
               WHERE id = ? AND version = ?`
            ).run(afterIso, afterIso, cur.id, cur.version);
            if (cmd) {
              db.prepare(
                `UPDATE runtime_commands
                 SET dispatch_state = 'FAILED', error_code = 'BACKEND_UNAVAILABLE', error_message = ?, version = version + 1, updated_at = ?
                 WHERE id = ?`
              ).run(`Daemon enqueue HTTP ${enqResp.status} while CANCEL_REQUESTED`, afterIso, cmd.id);
            }
            markPendingCancelCommandsConfirmed(db, cur.id, { status: enqResp.status }, { effect: "CANCELLED_ON_ENQUEUE_REJECTED" });
            db.prepare("DELETE FROM runtime_session_claims WHERE session_id = ? AND run_id = ?").run(ses.id, cur.id);
            db.prepare("DELETE FROM runtime_claims WHERE task_id = ? AND run_id = ?").run(cur.task_id, cur.id);
            appendRunEvent(db, cur.id, "CANCEL_CONFIRMED_ENQUEUE_REJECTED", { status: enqResp.status });
          },
        });
      }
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

/**
 * ERR-043/ERR-044 (21/12/2026): honest board projection for non-acceptance run states.
 * Idempotent via operation_id PRIMARY KEY. Only the LATEST run of a task is ever projected by the sweep.
 */
function enqueueRunStateProjection(db, run, extra) {
  if (!run?.id || !run?.task_id) return false;
  const decision = String(extra?.decision || "");
  if (!decision) return false;
  const opId = `proj:${decision.toLowerCase()}:${run.id}`;
  const nowIso = new Date().toISOString();
  const payload = {
    decision,
    task_id: run.task_id,
    department_id: run.department_id || "",
    run_id: run.id,
    attempt_no: Number(run.attempt_no || 0),
    task_revision: run.task_revision,
    actor: "runtime-coordinator",
    ...extra,
  };
  const r = db
    .prepare(
      `INSERT OR IGNORE INTO runtime_outbox (operation_id, aggregate_id, aggregate_version, target, payload, delivery_state, attempts, created_at, updated_at)
       VALUES (?, ?, 1, 'AGENT_TASK_PROJECTION', ?, 'PENDING', 0, ?, ?)`
    )
    .run(opId, run.task_id, JSON.stringify(payload), nowIso, nowIso);
  return r.changes > 0;
}

function sweepRunStateProjections(db) {
  let queued = 0;
  try {
    // Latest run per task (by created_at) within the last 7 days.
    const rows = db
      .prepare(
        `SELECT r.* FROM runtime_runs r
         WHERE r.created_at = (SELECT MAX(r2.created_at) FROM runtime_runs r2 WHERE r2.task_id = r.task_id)
           AND r.created_at >= datetime('now', '-7 days')
           AND (
             r.run_state = 'FAILED'
             OR (r.run_state = 'SUCCEEDED' AND r.acceptance_state = 'PENDING'
                 AND EXISTS (SELECT 1 FROM runtime_events e WHERE e.run_id = r.id AND e.event_type = 'VERIFIER_COMPLETED'))
           )`
      )
      .all();
    // 21/12/2026 review: respect the verifier's verdict — only "all machine checks passed" counts as awaiting acceptance.
    const verifierPassed = db.prepare(
      `SELECT json_extract(payload, '$.all_machine_checks_passed') AS passed FROM runtime_events
       WHERE run_id = ? AND event_type = 'VERIFIER_COMPLETED' ORDER BY event_seq DESC LIMIT 1`
    );
    for (const run of rows) {
      if (run.run_state === "FAILED") {
        const ok = enqueueRunStateProjection(db, run, {
          decision: "RUN_FAILED",
          reason: String(run.error_message || run.error_code || "Run failed").slice(0, 500),
          error_code: String(run.error_code || "BACKEND_EXECUTION_FAILED"),
          timed_out: /timeout|quá thời gian|timed out/i.test(String(run.error_message || "")),
        });
        if (ok) queued++;
      } else {
        const vp = verifierPassed.get(run.id);
        const passed = vp ? (vp.passed === 1 || vp.passed === true || vp.passed === "true" || vp.passed === null) : true;
        const ok = passed
          ? enqueueRunStateProjection(db, run, {
              decision: "RUN_PENDING_ACCEPTANCE",
              reason: "Đã chạy xong & xuất báo cáo — chờ Chủ tịch/CEO nghiệm thu.",
            })
          : enqueueRunStateProjection(db, run, {
              decision: "RUN_FAILED",
              reason: "Kiểm chứng máy (verifier) KHÔNG đạt — cần phòng sửa lại trước khi nghiệm thu.",
              error_code: "VERIFIER_CHECKS_FAILED",
              timed_out: false,
            });
        if (ok) queued++;
      }
    }
  } catch (err) {
    console.log(`[projection-sweep] ${String(err?.message || err)}`);
  }
  return queued;
}

/** 21/12/2026 review: a run awaiting human acceptance must KEEP its task claim (like epoch invalidation) to prevent duplicate dispatch. */
function decisionKeepsClaim(dec) {
  return dec === "INVALIDATED_BY_EPOCH" || dec === "RUN_PENDING_ACCEPTANCE";
}
const AUTO_PROJECTION_MAX_ATTEMPTS = 20;
function isAutoProjectionExhausted(op) {
  return String(op?.operation_id || "").startsWith("proj:") && Number(op?.attempts || 0) + 1 >= AUTO_PROJECTION_MAX_ATTEMPTS;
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
      if (!decisionKeepsClaim(dec) && payload.task_id && payload.run_id) {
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
      db.prepare(`UPDATE runtime_outbox SET attempts = attempts + 1, last_error = ?, updated_at = ?, delivery_state = CASE WHEN ? THEN 'FAILED' ELSE delivery_state END WHERE operation_id = ?`)
        .run(`Target agent_tasks.json missing in owned department '${payload.department_id || ""}' for task ${taskId}`, nowIso, isAutoProjectionExhausted(op) ? 1 : 0, op.operation_id);
      continue;
    }

    try {
      const outcome = withFileLock(targetPath, () => {
        const s = readJsonSafe(targetPath, { schema_version: "1.1.0", tasks: [], applied_operations: [] });
        const idx = (s.tasks || []).findIndex((t) => t.task_id === taskId);
        // R2-MED-01: Select ONLY active, valid, non-superseded artifacts!
        const primaryArtifactPath = (() => {
          const existingTask = idx !== -1 ? s.tasks[idx] : null;
          if (!payload.run_id) return String(existingTask?.output_artifact_path || "");
          try {
            const artRows = db
              .prepare(
                "SELECT output_relative_path, artifact_role, validation_result FROM runtime_artifacts WHERE run_id = ? ORDER BY CASE WHEN artifact_role = 'primary_report' THEN 0 ELSE 1 END, created_at DESC"
              )
              .all(String(payload.run_id));
            const validRow = artRows.find((a) => {
              const vr = parseJsonCol(a.validation_result, {});
              return vr.valid === true && !vr.superseded_by_epoch;
            });
            return validRow?.output_relative_path
              ? String(validRow.output_relative_path)
              : String(existingTask?.output_artifact_path || "");
          } catch {
            return String(existingTask?.output_artifact_path || "");
          }
        })();
        // R2-HIGH-03: Even on retry after agent_tasks.json recorded applied_operations,
        // return existing task + primaryArtifactPath so HR & 6-item ledgers ALWAYS complete before marking outbox APPLIED!
        if (Array.isArray(s.applied_operations) && s.applied_operations.includes(op.operation_id)) {
          return { status: "APPLIED", projectedTask: idx !== -1 ? s.tasks[idx] : null, primaryArtifactPath };
        }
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
        if (incAttempt > 0 && prevAttempt > 0 && incAttempt < prevAttempt) {
          return { status: "CONFLICT", error: `Stale attempt ${incAttempt} < ${prevAttempt} (${dec})` };
        }
        // Priority 4 & HIGH-05: Fail-CLOSED INVALIDATED_BY_EPOCH — MUST ONLY revert if task explicitly matches
        // the exact invalidated run_id AND (when present) invalidated_acceptance_id!
        if (dec === "INVALIDATED_BY_EPOCH") {
          const incomingRunId = String(payload.run_id || "").trim();
          const projectedRunId = String(existing.last_projected_run_id || "").trim();
          if (!incomingRunId || !projectedRunId || projectedRunId !== incomingRunId) {
            return {
              status: "CONFLICT",
              error: `Epoch invalidation run mismatch/missing '${incomingRunId || "(empty)"}' != '${projectedRunId || "(empty)"}'`,
            };
          }
          const invalidatedAccId = String(payload.invalidated_acceptance_id || "").trim();
          const currentAccId = String(existing.last_acceptance_id || "").trim();
          if (invalidatedAccId && (!currentAccId || currentAccId !== invalidatedAccId)) {
            return {
              status: "CONFLICT",
              error: `Epoch invalidation acceptance mismatch/missing '${invalidatedAccId}' != '${currentAccId || "(empty)"}'`,
            };
          }
        }

        const task = { ...existing };
        if (dec === "PASSED") {
          task.status = "COMPLETED";
          task.execution_stage = "SUCCEEDED";
          task.progress_pct = 100;
          task.issue_reason = "";
          if (primaryArtifactPath) task.output_artifact_path = primaryArtifactPath;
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
        } else if (dec === "RUN_FAILED") {
          // ERR-043: honest failure surface (no acceptance involved). Never downgrade a task already COMPLETED.
          if (String(existing.status || "") === "COMPLETED") {
            return { status: "APPLIED", projectedTask: existing, primaryArtifactPath };
          }
          task.status = "AGENT_ERROR";
          task.execution_stage = payload.timed_out ? "TIMEOUT" : "FAILED";
          task.issue_reason = `${payload.timed_out ? "Quá thời gian" : "Lỗi thực thi"} (${payload.error_code || "BACKEND_EXECUTION_FAILED"}) · Run ${payload.run_id}: ${String(payload.reason || "").slice(0, 300)}`;
          task.output_summary = `Lượt chạy ${payload.run_id} (attempt ${incAttempt || "?"}) thất bại lúc ${nowVnStr()} — cần CEO/phòng xử lý hoặc chạy lại.`;
        } else if (dec === "RUN_PENDING_ACCEPTANCE") {
          if (String(existing.status || "") === "COMPLETED") {
            return { status: "APPLIED", projectedTask: existing, primaryArtifactPath };
          }
          task.status = "IN_PROGRESS";
          task.execution_stage = "PENDING_ACCEPTANCE";
          task.progress_pct = Math.max(Number(existing.progress_pct || 0), 90);
          task.issue_reason = "";
          if (primaryArtifactPath) task.output_artifact_path = primaryArtifactPath;
          task.output_summary = `Đã chạy xong (Run ${payload.run_id}) & xuất báo cáo${primaryArtifactPath ? ` tại ${primaryArtifactPath}` : ""} — CHỜ NGHIỆM THU.`;
        }
        task.last_projected_run_id = String(payload.run_id || "");
        if (payload.acceptance_id) task.last_acceptance_id = String(payload.acceptance_id);
        if (incAttempt > 0) task.last_projected_attempt_no = incAttempt;
        if (payload.task_revision !== undefined) task.last_projected_task_revision = Number(payload.task_revision);
        task.record_version = Number(task.record_version || 1) + 1;
        task.updated_at = nowVnStr();
        s.tasks[idx] = task;
        s.applied_operations = [...(Array.isArray(s.applied_operations) ? s.applied_operations.slice(-200) : []), op.operation_id];
        writeJsonAtomic(targetPath, s);

        const verify = readJsonSafe(targetPath, null);
        const okOp = Array.isArray(verify?.applied_operations) && verify.applied_operations.includes(op.operation_id);
        const okTask = Array.isArray(verify?.tasks) && verify.tasks.some((t) => t.task_id === taskId && t.last_projected_run_id === String(payload.run_id || ""));
        if (!okOp || !okTask) return { status: "RETRY", error: "Read-back verification failed" };
        return { status: "APPLIED", projectedTask: task, primaryArtifactPath };
      });

      if (outcome.status === "APPLIED") {
        // HIGH-01 & R2-HIGH-03: Standalone coordinator ALWAYS projects HR ACTION_ACTIVITY_LOG.json + 6-item Post-Task ledgers
        // BEFORE marking runtime_outbox = APPLIED (including retries after agent_tasks.json already applied!)
        if ((dec === "PASSED" || dec === "FAILED") && outcome.projectedTask) {
          projectHrAndPostTaskLedgersInWorker(
            GROUP_ROOT,
            op.operation_id,
            outcome.projectedTask,
            payload,
            dec,
            outcome.primaryArtifactPath || ""
          );
        }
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
        if (!decisionKeepsClaim(dec) && !stillPending && payload.run_id) {
          db.prepare("DELETE FROM runtime_claims WHERE task_id = ? AND run_id = ?").run(taskId, String(payload.run_id));
        }
        applied++;
        projectedTotal++;
      } else if (outcome.status === "CONFLICT") {
        db.prepare("UPDATE runtime_outbox SET delivery_state = 'FAILED', attempts = attempts + 1, last_error = ?, updated_at = ? WHERE operation_id = ?")
          .run(String(outcome.error || "Conflict").slice(0, 500), nowIso, op.operation_id);
        // R2-HIGH-01: Release obsolete task claim on terminal conflict so task can NEVER permanently deadlock!
        if (!decisionKeepsClaim(dec) && payload.run_id) {
          const stillPending = db
            .prepare("SELECT 1 FROM runtime_outbox WHERE aggregate_id = ? AND delivery_state = 'PENDING' LIMIT 1")
            .get(taskId);
          if (!stillPending) {
            db.prepare("DELETE FROM runtime_claims WHERE task_id = ? AND run_id = ?").run(taskId, String(payload.run_id));
          }
        }
      } else {
        // 21/12/2026 review: automatic (sweep) projections must not retry forever when the task no longer exists.
        db.prepare(`UPDATE runtime_outbox SET attempts = attempts + 1, last_error = ?, updated_at = ?, delivery_state = CASE WHEN ? THEN 'FAILED' ELSE delivery_state END WHERE operation_id = ?`)
          .run(String(outcome.error || "Retry").slice(0, 500), nowIso, isAutoProjectionExhausted(op) ? 1 : 0, op.operation_id);
      }
    } catch (err) {
      db.prepare("UPDATE runtime_outbox SET attempts = attempts + 1, last_error = ?, updated_at = ? WHERE operation_id = ?")
        .run(String(err?.message || err).slice(0, 500), nowIso, op.operation_id);
    }
  }
  return applied;
}

function projectHrAndPostTaskLedgersInWorker(root, operationId, task, payload, decision, primaryArtifactPath) {
  const d = new Date();
  const p = (n) => String(n).padStart(2, "0");
  const ts = `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`;
  const dmy = `${p(d.getDate())}_${p(d.getMonth() + 1)}_${d.getFullYear()}`;
  const runId = String(payload.run_id || "");
  const acceptanceId = String(payload.acceptance_id || "");
  const reviewer = String(payload.actor || "Người duyệt độc lập");
  const newStatus = decision === "PASSED" ? "COMPLETED" : "AGENT_ERROR";

  const cfgPath = [
    path.join(root, "00-HE-THONG-THONG-TIN-CHUNG", "01-DINH-HUONG-TAM-NHIN", "company.config.json"),
    path.join(root, "company.config.json"),
  ].find((fp) => fs.existsSync(fp));
  const cfg = cfgPath ? readJsonSafe(cfgPath, { departments_registry: [] }) : { departments_registry: [] };
  const dept = (cfg.departments_registry || []).find(
    (x) => x.id === (task.department_id || payload.department_id) || x.code === (task.department_id || payload.department_id)
  );
  const deptId = dept?.id || task.department_id || payload.department_id || "";
  const deptName = dept?.name || deptId || "Phòng ban";
  const hasCorpLayout = fs.existsSync(path.join(root, "00-HE-THONG-THONG-TIN-CHUNG"));

  // 1. HR ACTION_ACTIVITY_LOG.json
  const hrLogPath = path.join(root, "TỔNG GIÁM ĐỐC (CEO)", "PHÒNG NHÂN SỰ", "BAO-CAO", "ACTION_ACTIVITY_LOG.json");
  if (hasCorpLayout || fs.existsSync(path.dirname(hrLogPath))) {
    fs.mkdirSync(path.dirname(hrLogPath), { recursive: true });
    withFileLock(hrLogPath, () => {
      const hrData = readJsonSafe(hrLogPath, { logs: [] });
      const logs = Array.isArray(hrData.logs) ? hrData.logs : [];
      const dup = logs.some((l) => l.operation_id === operationId || (acceptanceId && l.acceptance_id === acceptanceId));
      if (!dup) {
        logs.unshift({
          operation_id: operationId,
          task_id: task.task_id,
          run_id: runId,
          acceptance_id: acceptanceId,
          agent_id: task.agent_id || "",
          employee_code: task.employee_code || "",
          display_name: task.agent_display_name || task.employee_code || "",
          department_id: deptId,
          department_name: deptName,
          previous_status: "IN_PROGRESS",
          new_status: newStatus,
          action_note: `[${task.task_id} · ${runId}] Nghiệm thu ${decision} (${acceptanceId}) bởi ${reviewer}${primaryArtifactPath ? ` · ${primaryArtifactPath}` : ""}`,
          actor: reviewer,
          created_at: ts,
        });
        writeJsonAtomic(hrLogPath, { logs: logs.slice(0, 300) });
      }
    });
  }

  // 2. 6-Item Post-Task Compliance Ledgers
  const ledgerDir = path.join(root, "00-HE-THONG-THONG-TIN-CHUNG", "06-KY-UC-VA-KINH-NGHIEM");
  if (hasCorpLayout || fs.existsSync(ledgerDir)) {
    fs.mkdirSync(ledgerDir, { recursive: true });
    const centralLogPath = path.join(ledgerDir, "TASK_EXECUTION_LOGS.jsonl");
    const centralMemPath = path.join(ledgerDir, "CORPORATE_MEMORY.jsonl");
    const lessonsPath = path.join(ledgerDir, "LESSONS_LEARNED.json");
    const recordId = `POST-${operationId.slice(-14).replace(/[^A-Za-z0-9]/g, "")}`;
    const record = {
      record_id: recordId,
      operation_id: operationId,
      timestamp: ts,
      date_dmy: dmy,
      department_id: deptId,
      department_name: deptName,
      agent: `${task.employee_code || "NV-AI"}-${task.agent_display_name || task.agent_id || "Agent"}`,
      task_id: task.task_id,
      run_id: runId,
      acceptance_id: acceptanceId,
      reviewer_actor: reviewer,
      status: newStatus,
      model_used: task.executed_model || "runtime-v2-native",
      output_file: primaryArtifactPath,
      filename_compliant: true,
      summary: `[Runtime v2 ${decision}] ${task.title || task.task_id} (run=${runId}, acceptance=${acceptanceId}, reviewer=${reviewer})`,
      memory: `Task ${task.task_id} / Run ${runId} đã nghiệm thu ${decision} bởi ${reviewer}. Artifact chính: ${primaryArtifactPath || "N/A"}.`,
      error: decision === "FAILED" ? String(payload.reason || "ACCEPTANCE_FAILED") : "NONE",
      distilled_error_id: null,
      lesson_learned:
        decision === "PASSED"
          ? `Nghiệm thu độc lập ${acceptanceId} cho ${task.task_id} (${runId}) hoàn tất đầy đủ biên nhận & đồng bộ HR/hậu kiểm.`
          : `Đầu việc ${task.task_id} (${runId}) chưa đạt nghiệm thu: ${payload.reason || "kiểm tra lại tiêu chí"}.`,
    };
    withFileLock(centralLogPath, () => {
      // R2-HIGH-03: Check idempotency INDEPENDENTLY per ledger file so partial crashes finish all remaining ledgers on retry!
      const hasEntry = (text) =>
        text.includes(operationId) || (Boolean(acceptanceId) && text.includes(acceptanceId));

      const execText = fs.existsSync(centralLogPath) ? fs.readFileSync(centralLogPath, "utf-8") : "";
      if (!hasEntry(execText)) {
        fs.appendFileSync(centralLogPath, JSON.stringify(record) + "\n", "utf-8");
      }

      const memText = fs.existsSync(centralMemPath) ? fs.readFileSync(centralMemPath, "utf-8") : "";
      if (!hasEntry(memText)) {
        fs.appendFileSync(
          centralMemPath,
          JSON.stringify({
            timestamp: ts,
            operation_id: operationId,
            department_id: deptId,
            agent: record.agent,
            task_id: task.task_id,
            run_id: runId,
            acceptance_id: acceptanceId,
            memory: record.memory,
          }) + "\n",
          "utf-8"
        );
      }

      if (dept?.path) {
        const deptLogPath = path.join(root, dept.path, "BAO-CAO", "POST_TASK_LOGS.jsonl");
        withFileLock(deptLogPath, () => {
          fs.mkdirSync(path.dirname(deptLogPath), { recursive: true });
          const deptText = fs.existsSync(deptLogPath) ? fs.readFileSync(deptLogPath, "utf-8") : "";
          if (!hasEntry(deptText)) {
            fs.appendFileSync(deptLogPath, JSON.stringify(record) + "\n", "utf-8");
          }
        });
      }

      const lessonsStore = readJsonSafe(lessonsPath, { schema_version: "1.0.0", lessons: [] });
      const lessons = Array.isArray(lessonsStore.lessons) ? lessonsStore.lessons : [];
      if (!lessons.some((l) => l.operation_id === operationId || (acceptanceId && l.acceptance_id === acceptanceId))) {
        lessons.push({
          lesson_id: `LSN-${String(lessons.length + 1).padStart(3, "0")}`,
          operation_id: operationId,
          acceptance_id: acceptanceId || undefined,
          timestamp: ts,
          department_id: deptId,
          department_name: deptName,
          agent: record.agent,
          task_id: task.task_id,
          run_id: runId,
          lesson: record.lesson_learned,
          related_error: record.error,
          distilled_error_id: null,
        });
        writeJsonAtomic(lessonsPath, { ...lessonsStore, lessons });
      }
    });
  }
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

  // NEW-HIGH-03: Evict expired external claims (e.g. crashed legacy-runner) so they never permanently deadlock tasks!
  db.prepare(
    `DELETE FROM runtime_claims
     WHERE lease_until <= ?
       AND (owner_id = 'legacy-runner' OR run_id LIKE 'LEGACY-%')
       AND NOT EXISTS (SELECT 1 FROM runtime_runs r WHERE r.id = runtime_claims.run_id)`
  ).run(nowIso);

  // Auto-prune per-department POST_TASK_LOGS.jsonl entries older than 48 hours (runs at most once every 10 minutes)
  pruneExpiredDeptPostTaskLogsBestEffort();
}

let lastPostLogPruneMs = 0;
function pruneExpiredDeptPostTaskLogsBestEffort() {
  const nowMs = Date.now();
  if (nowMs - lastPostLogPruneMs < 10 * 60 * 1000) return;
  lastPostLogPruneMs = nowMs;
  try {
    const cfgPath = path.join(GROUP_ROOT, "00-HE-THONG-THONG-TIN-CHUNG", "01-DINH-HUONG-TAM-NHIN", "company.config.json");
    if (!fs.existsSync(cfgPath)) return;
    const cfg = JSON.parse(fs.readFileSync(cfgPath, "utf-8"));
    const depts = Array.isArray(cfg?.departments_registry) ? cfg.departments_registry : [];
    const cutoffMs = nowMs - 48 * 60 * 60 * 1000;
    for (const d of depts) {
      if (!d?.path) continue;
      const logsPath = path.join(GROUP_ROOT, d.path, "BAO-CAO", "POST_TASK_LOGS.jsonl");
      if (!fs.existsSync(logsPath)) continue;
      withFileLock(logsPath, () => {
        if (!fs.existsSync(logsPath)) return;
        const lines = fs.readFileSync(logsPath, "utf-8").split(/\r?\n/).filter((l) => l.trim());
        const kept = [];
        let removed = 0;
        for (const line of lines) {
          try {
            const obj = JSON.parse(line);
            const rawTs = String(obj?.timestamp || "").trim();
            let tsMs = NaN;
            if (/^\d{4}-\d{2}-\d{2}\s+\d{2}:\d{2}:\d{2}$/.test(rawTs)) {
              tsMs = Date.parse(rawTs.replace(" ", "T") + "+07:00");
            } else if (rawTs) {
              tsMs = Date.parse(rawTs);
            }
            if (Number.isFinite(tsMs) && tsMs < cutoffMs) {
              removed++;
              continue;
            }
            kept.push(obj);
          } catch {
            removed++;
          }
        }
        if (removed > 0) {
          const tmp = `${logsPath}.tmp.${process.pid}.${Date.now()}.${crypto.randomBytes(3).toString("hex")}`;
          const sab = new SharedArrayBuffer(4);
          const ia = new Int32Array(sab);
          try {
            fs.writeFileSync(tmp, kept.length > 0 ? kept.map((r) => JSON.stringify(r)).join("\n") + "\n" : "", "utf-8");
            for (let attempt = 0; attempt < 6; attempt++) {
              try {
                fs.renameSync(tmp, logsPath);
                break;
              } catch (e) {
                if ((e?.code !== "EPERM" && e?.code !== "EBUSY" && e?.code !== "EACCES") || attempt === 5) throw e;
                try {
                  Atomics.wait(ia, 0, 0, 20 * (attempt + 1));
                } catch {}
              }
            }
          } finally {
            try {
              if (fs.existsSync(tmp)) fs.unlinkSync(tmp);
            } catch {}
          }
        }
      });
    }
  } catch {}
}

const verifyingRunIds = new Set();
const verifierKeyRetryAfterMs = new Map();
const VERIFIER_CHILD_TIMEOUT_MS = Math.max(30_000, Number(process.env.NEXTAI_VERIFIER_TIMEOUT_MS || 300_000));

function findRunsNeedingVerification(db) {
  if (String(process.env.NEXTAI_DISABLE_AUTO_VERIFY || "").trim() === "1") return [];
  if (verifyingRunIds.size >= MAX_CONCURRENT_VERIFIERS) return [];
  // R2-MED-02 & v2.5 Hardening (V25-HIGH-04): Pick up BOTH never-verified runs AND runs whose epoch (`TIMELINE_EPOCH_REPLACED`) or completion changed AFTER last VERIFIER_COMPLETED!
  const rows = db
    .prepare(
      `SELECT r.id, r.task_id, r.runtime, r.policy_snapshot,
              COALESCE((SELECT MAX(e.event_seq) FROM runtime_events e WHERE e.run_id = r.id AND e.event_type = 'VERIFIER_COMPLETED'), 0) AS last_verified_seq,
              COALESCE((SELECT MAX(e.event_seq) FROM runtime_events e WHERE e.run_id = r.id AND e.event_type IN ('BACKEND_STATE_COMPLETED', 'TIMELINE_EPOCH_REPLACED', 'EPOCH_CHANGED', 'ACCEPTANCE_INVALIDATED_BY_EPOCH')), 0) AS last_trigger_seq
       FROM runtime_runs r
       WHERE r.run_state = 'SUCCEEDED'
         AND r.acceptance_state = 'PENDING'
         AND r.runtime IN ('native', 'paseo')
         AND (
           NOT EXISTS (
             SELECT 1 FROM runtime_events e
             WHERE e.run_id = r.id
               AND e.event_type = 'VERIFIER_COMPLETED'
           )
           OR COALESCE((SELECT MAX(e.event_seq) FROM runtime_events e WHERE e.run_id = r.id AND e.event_type IN ('BACKEND_STATE_COMPLETED', 'TIMELINE_EPOCH_REPLACED', 'EPOCH_CHANGED', 'ACCEPTANCE_INVALIDATED_BY_EPOCH')), 0)
              > COALESCE((SELECT MAX(e.event_seq) FROM runtime_events e WHERE e.run_id = r.id AND e.event_type = 'VERIFIER_COMPLETED'), 0)
         )
       ORDER BY r.updated_at ASC
       LIMIT 50`
    )
    .all();
  const candidates = [];
  const nowMs = Date.now();
  for (const r of rows) {
    if (verifyingRunIds.has(r.id)) continue;
    const retryAfter = verifierKeyRetryAfterMs.get(r.id) || 0;
    if (retryAfter > nowMs) continue;
    if (verifyingRunIds.size + candidates.length >= MAX_CONCURRENT_VERIFIERS) break;
    const ev = db
      .prepare(
        "SELECT payload FROM runtime_events WHERE run_id = ? AND event_type = 'BACKEND_STATE_COMPLETED' ORDER BY event_seq DESC LIMIT 1"
      )
      .get(r.id);
    let outputPreview = "";
    let outputFileRel = "";
    let outputSha256 = "";
    if (ev?.payload) {
      try {
        const parsed = JSON.parse(ev.payload);
        outputPreview = String(parsed?.output_preview || "");
        outputFileRel = String(parsed?.output_file_rel || "");
        outputSha256 = String(parsed?.output_sha256 || "");
      } catch {}
    }
    const forceReverify = Number(r.last_verified_seq || 0) > 0 && Number(r.last_trigger_seq || 0) > Number(r.last_verified_seq || 0);
    candidates.push({ runId: r.id, outputPreview, outputFileRel, outputSha256, force: forceReverify });
  }
  return candidates;
}

/**
 * HIGH-02 & R2-HIGH-02 & v2.5 Full Deliverable: Non-blocking child process verifier launcher!
 * - Passes FULL untruncated output via `--output-file` + `--output-sha256` (NEVER truncates deliverables to 400 chars!).
 * - Uses `stdio: ["ignore", "ignore", "pipe"]` so Windows 4 KB stdout pipe buffer can NEVER deadlock the child!
 * - Strips NUL bytes and wraps `spawn(...)` in try/catch so sync spawn throws can NEVER leak `verifyingRunIds`!
 * - Enforces a bounded watchdog timeout so wedged verifier children cannot occupy slots permanently!
 */
function spawnBackgroundVerifier(item) {
  if (verifyingRunIds.has(item.runId) || verifyingRunIds.size >= MAX_CONCURRENT_VERIFIERS) return false;
  verifyingRunIds.add(item.runId);
  const safeRunId = String(item.runId || "").replace(/\0/g, "");
  const args = [VERIFIER_SCRIPT_PATH, "--root", GROUP_ROOT, "--run-id", safeRunId];
  if (item.outputFileRel) {
    const absOut = path.resolve(GROUP_ROOT, String(item.outputFileRel).replace(/\0/g, ""));
    args.push("--output-file", absOut);
    if (item.outputSha256) {
      args.push("--output-sha256", String(item.outputSha256).replace(/\0/g, ""));
    }
  } else {
    const safePreview = String(item.outputPreview || "").replace(/\0/g, "").slice(0, 2000);
    if (safePreview) {
      args.push("--output-preview", safePreview);
    }
  }
  if (item.force) {
    args.push("--force");
  }
  let stderrBuf = "";
  let child;
  try {
    child = spawn(process.execPath, args, {
      cwd: path.dirname(VERIFIER_SCRIPT_PATH),
      env: { ...process.env, NEXTAI_GROUP_ROOT: GROUP_ROOT },
      stdio: ["ignore", "ignore", "pipe"],
      windowsHide: true,
    });
  } catch (spawnErr) {
    verifyingRunIds.delete(item.runId);
    verifierKeyRetryAfterMs.set(item.runId, Date.now() + 15_000);
    lastError = `VerifierSpawnSync(${item.runId}): ${spawnErr?.message || spawnErr}`;
    return false;
  }

  let finished = false;
  const finishChild = (ok, detail) => {
    if (finished) return;
    finished = true;
    clearTimeout(watchdog);
    verifyingRunIds.delete(item.runId);
    if (ok) {
      verifierKeyRetryAfterMs.delete(item.runId);
    } else {
      verifierKeyRetryAfterMs.set(item.runId, Date.now() + 15_000);
      lastError = detail;
    }
  };

  const watchdog = setTimeout(() => {
    try {
      child.kill("SIGKILL");
    } catch {}
    finishChild(false, `Verifier(${item.runId}) timed out after ${VERIFIER_CHILD_TIMEOUT_MS}ms`);
  }, VERIFIER_CHILD_TIMEOUT_MS);
  watchdog.unref();

  child.stderr?.on("data", (d) => {
    if (stderrBuf.length < 1500) {
      stderrBuf += d.toString("utf-8").slice(0, 1500 - stderrBuf.length);
    }
  });
  child.on("error", (err) => {
    finishChild(false, `VerifierSpawn(${item.runId}): ${err?.message || err}`);
  });
  child.on("close", (code) => {
    finishChild(code === 0, `Verifier(${item.runId}) exited ${code}: ${stderrBuf.trim().slice(0, 260)}`);
  });
  return true;
}

async function runCoordinatorCycle(isStartupRecovery = false) {
  if (cycleRunning) return { skipped: true };
  cycleRunning = true;
  lastTickAt = new Date().toISOString();
  tickCount += 1;
  let db = null;
  let summary = { takenOver: 0, reconciled: 0, dispatched: 0, projected: 0, verifiersSpawned: 0 };
  let verifyQueue = [];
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
    summary.stateProjectionsQueued = sweepRunStateProjections(db);
    summary.projected = drainOutboxVerified(db);
    verifyQueue = findRunsNeedingVerification(db);
    runMaintenance(db);
    lastSuccessfulTickAt = new Date().toISOString();
    lastError = "";
  } catch (err) {
    lastError = String(err?.message || err);
  } finally {
    try { db?.close(); } catch {}
    cycleRunning = false;
  }

  // HIGH-02: Fire background child verifier(s) non-blockingly so tick returns immediately!
  for (const item of verifyQueue) {
    if (spawnBackgroundVerifier(item)) {
      summary.verifiersSpawned += 1;
    }
  }

  // Hourly Ads Watchdog durable wake-up ping: nudge local Web Portal every 10 minutes so the
  // 1-hour Ads Watchdog scheduler stays awake even when no browser tab is open!
  const portalUrl = String(process.env.NEXTAI_PORTAL_URL || "").trim();
  if (portalUrl && Date.now() - lastWatchdogPingMs >= 10 * 60 * 1000) {
    lastWatchdogPingMs = Date.now();
    fetch(`${portalUrl.replace(/\/+$/, "")}/api/watchdog`, {
      method: "GET",
      signal: AbortSignal.timeout(4000),
    }).catch(() => {});
  }
  return summary;
}

let cachedBackendHealth = { checkedAtMs: 0, byBackend: {} };

async function probeBackendsHealth(supportedBackends, forceRefresh = false) {
  if (!forceRefresh && Date.now() - cachedBackendHealth.checkedAtMs < 2000 && Object.keys(cachedBackendHealth.byBackend).length > 0) {
    return cachedBackendHealth.byBackend;
  }
  const nowIso = new Date().toISOString();
  const byBackend = {};

  // Native backend probe
  const nativeEnabled = supportedBackends.includes("native");
  const nativeProbe = await fetchJsonSafe(`${DAEMON_URL}/health`, { timeoutMs: 1200 });
  byBackend.native = {
    configured: isValidHttpUrl(DAEMON_URL),
    enabled: nativeEnabled,
    url: DAEMON_URL,
    reachable: nativeProbe.ok,
    status: nativeProbe.ok ? "ONLINE" : "OFFLINE",
    checked_at: nowIso,
    error: nativeProbe.ok ? "" : nativeProbe.error || `HTTP ${nativeProbe.status}`,
  };

  // Paseo backend probe (honest config + live probe!)
  const paseoUrlValid = isValidHttpUrl(PASEO_URL);
  const paseoEnabled = supportedBackends.includes("paseo");
  if (paseoEnabled && paseoUrlValid) {
    const paseoProbe = await fetchJsonSafe(`${PASEO_URL}/health`, { timeoutMs: 1200 });
    byBackend.paseo = {
      configured: true,
      enabled: true,
      url: PASEO_URL,
      reachable: paseoProbe.ok,
      status: paseoProbe.ok ? "ONLINE" : "OFFLINE",
      checked_at: nowIso,
      error: paseoProbe.ok ? "" : paseoProbe.error || `HTTP ${paseoProbe.status}`,
    };
  } else {
    byBackend.paseo = {
      configured: paseoUrlValid,
      enabled: false,
      url: PASEO_URL || null,
      reachable: false,
      status: process.env.NEXTAI_ENABLE_PASEO_WORKER === "1" && !paseoUrlValid ? "MISCONFIGURED" : "DISABLED",
      checked_at: nowIso,
      error:
        process.env.NEXTAI_ENABLE_PASEO_WORKER === "1" && !paseoUrlValid
          ? "NEXTAI_ENABLE_PASEO_WORKER=1 nhưng thiếu NEXTAI_PASEO_URL hợp lệ"
          : "",
    };
  }

  cachedBackendHealth = { checkedAtMs: Date.now(), byBackend };
  return byBackend;
}

function probeDbWritableReal(db) {
  const nowIso = new Date().toISOString();
  db.exec("BEGIN IMMEDIATE;");
  try {
    db.exec(
      "CREATE TABLE IF NOT EXISTS runtime_worker_heartbeats (owner_id TEXT PRIMARY KEY, updated_at TEXT NOT NULL);"
    );
    db.prepare(
      "INSERT INTO runtime_worker_heartbeats (owner_id, updated_at) VALUES (?, ?) ON CONFLICT(owner_id) DO UPDATE SET updated_at=excluded.updated_at"
    ).run(OWNER_ID, nowIso);
    db.exec("COMMIT;");
    return { writable: true, error: "" };
  } catch (err) {
    try { db.exec("ROLLBACK;"); } catch {}
    return { writable: false, error: String(err?.message || err) };
  }
}

async function collectHealthMetrics(opts = {}) {
  const latch = getEmergencyLatch();
  const dbPresent = fs.existsSync(DB_PATH);
  const { supported: supportedBackends, misconfigured: misconfiguredBackends } = getBackendsConfig();
  const byBackend = await probeBackendsHealth(supportedBackends, Boolean(opts.forceBackendProbe));
  const allSupportedBackendsReachable =
    supportedBackends.length > 0 && supportedBackends.every((b) => byBackend[b]?.reachable === true);
  const tickAgeMs = lastSuccessfulTickAt ? Math.max(0, Date.now() - Date.parse(lastSuccessfulTickAt)) : null;
  const startAgeMs = Math.max(0, Date.now() - Date.parse(startedAt));
  // NEW-HIGH-01: `lastSuccessfulTickAt` is initialized to "" (not null) — check `!lastSuccessfulTickAt`!
  const neverTickedTooLong = !lastSuccessfulTickAt && startAgeMs > Math.max(FAST_LOOP_MS * 3, 10_000);
  const workerStale = (tickAgeMs !== null && tickAgeMs > Math.max(FAST_LOOP_MS * 4, 60_000)) || neverTickedTooLong;

  const base = {
    ok: false,
    alive: true,
    ready: false,
    service: "nextai-runtime-coordinator",
    version: "2.3.0",
    owner_id: OWNER_ID,
    group_root: GROUP_ROOT,
    db_path: DB_PATH,
    db_present: dbPresent,
    db_writable: false,
    daemon_url: DAEMON_URL,
    paseo_url: isValidHttpUrl(PASEO_URL) ? PASEO_URL : null,
    supported_backends: supportedBackends,
    misconfigured_backends: misconfiguredBackends,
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
    store: {
      ok: false,
      present: dbPresent,
      writable: false,
      db_path: DB_PATH,
      error: "",
    },
    worker: {
      ok: !lastError && !workerStale,
      owner_id: OWNER_ID,
      last_recovery_scan_at: lastRecoveryScanAt,
      last_tick_at: lastTickAt,
      last_successful_tick_at: lastSuccessfulTickAt,
      tick_age_ms: tickAgeMs,
      stale: workerStale,
      last_error: lastError,
    },
    backends: {
      all_reachable: allSupportedBackendsReachable,
      supported_backends: supportedBackends,
      misconfigured_backends: misconfiguredBackends,
      by_backend: byBackend,
    },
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
    base.store.error = "SQLITE_DB_NOT_INITIALIZED";
    base.readiness_reasons.push("SQLITE_DB_NOT_INITIALIZED");
    return base;
  }

  let db = null;
  try {
    db = openDbReadWrite();
    if (!db) {
      base.store.error = "SQLITE_OPEN_FAILED";
      base.readiness_reasons.push("SQLITE_OPEN_FAILED");
      return base;
    }

    // Priority 5: REAL write probe (NOT just SELECT!) to honestly verify db_writable!
    const writeCheck = probeDbWritableReal(db);
    base.db_writable = writeCheck.writable;
    base.store.writable = writeCheck.writable;
    if (!writeCheck.writable) {
      base.store.error = writeCheck.error;
      base.readiness_reasons.push(`SQLITE_NOT_WRITABLE:${writeCheck.error}`);
      return base;
    }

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
    base.store.ok = true;
    const requireBackends = opts.requireBackends !== false;
    const backendsOk = !requireBackends || allSupportedBackendsReachable;
    const misconfigOk = misconfiguredBackends.length === 0;
    if (requireBackends && !allSupportedBackendsReachable) {
      base.readiness_reasons.push("BACKENDS_UNREACHABLE");
    }
    if (!misconfigOk) {
      const names = misconfiguredBackends.map((m) => (typeof m === "string" ? m : m?.backend || "unknown"));
      base.readiness_reasons.push(`MISCONFIGURED_BACKENDS:${names.join(",")}`);
    }
    if (supportedBackends.length === 0) {
      base.readiness_reasons.push("NO_SUPPORTED_BACKENDS");
    }
    if (workerStale) {
      base.readiness_reasons.push(neverTickedTooLong ? "WORKER_NEVER_TICKED" : "WORKER_STALE");
    }
    if (lastError) {
      base.readiness_reasons.push(`LAST_TICK_ERROR:${lastError}`);
    }
    // CRIT-06: Honest readiness MUST check store + worker (!workerStale && !lastError) + backends + zero misconfig!
    base.worker.ok = !lastError && !workerStale;
    base.ready =
      base.store.ok &&
      base.worker.ok &&
      supportedBackends.length > 0 &&
      backendsOk &&
      misconfigOk;
    base.ok = base.ready;
  } catch (err) {
    base.ready = false;
    base.ok = false;
    base.store.ok = false;
    base.store.error = String(err?.message || err);
    base.last_error = base.store.error;
    base.readiness_reasons.push(`DB_QUERY_FAILED:${base.store.error}`);
  } finally {
    try { db?.close(); } catch {}
  }
  return base;
}

function isPidAlive(pid) {
  if (!Number.isFinite(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return err?.code === "EPERM";
  }
}

function acquireCoordinatorLock() {
  // HIGH-06: Exclusive lock file with live PID check — NEVER clobber an actively running coordinator lock!
  fs.mkdirSync(path.dirname(LOCK_PATH), { recursive: true });
  const payload = JSON.stringify({ pid: process.pid, owner_id: OWNER_ID, started_at: startedAt }, null, 2);
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const fd = fs.openSync(LOCK_PATH, "wx");
      try {
        fs.writeSync(fd, payload, null, "utf-8");
      } finally {
        fs.closeSync(fd);
      }
      return;
    } catch (err) {
      if (err?.code !== "EEXIST") throw err;
      const cur = readJsonSafe(LOCK_PATH, null);
      const curPid = Number(cur?.pid || 0);
      if (curPid && curPid !== process.pid && isPidAlive(curPid)) {
        if (process.env.NEXTAI_ALLOW_MULTI_COORDINATOR === "1") {
          // Multi-worker test mode (e.g. fencing takeover test): keep separate per-owner lock untouched
          return;
        }
        throw new Error(
          `Runtime Coordinator lock '${LOCK_PATH}' is already held by live PID ${curPid} (${cur?.owner_id || "unknown"}).`
        );
      }
      try {
        fs.unlinkSync(LOCK_PATH);
      } catch {}
    }
  }
}

function releaseCoordinatorLock() {
  try {
    if (fs.existsSync(LOCK_PATH)) {
      const cur = readJsonSafe(LOCK_PATH, null);
      if (!cur || Number(cur.pid) === process.pid) {
        fs.unlinkSync(LOCK_PATH);
      }
    }
  } catch {}
}

acquireCoordinatorLock();

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url || "/", `http://${HOST}:${PORT}`);
  res.setHeader("Content-Type", "application/json; charset=utf-8");

  // Liveness: process alive only (always 200)
  if (req.method === "GET" && url.pathname === "/live") {
    const cfg = getBackendsConfig();
    res.writeHead(200);
    res.end(
      JSON.stringify({
        alive: true,
        service: "nextai-runtime-coordinator",
        version: "2.3.0",
        owner_id: OWNER_ID,
        supported_backends: cfg.supported,
        misconfigured_backends: cfg.misconfigured,
        started_at: startedAt,
      })
    );
    return;
  }

  // Readiness & Health (CRIT-06): Defaults to require_backends=1 (pass ?require_backends=0 for DB/worker-only check).
  // Returns HTTP 503 whenever store is unwritable, worker is stale/errored, backends are unreachable, or misconfigured!
  if (req.method === "GET" && (url.pathname === "/ready" || url.pathname === "/health" || url.pathname === "/")) {
    const requireBackends = url.searchParams.get("require_backends") !== "0";
    const health = await collectHealthMetrics({ requireBackends });
    const livenessMode = url.searchParams.get("liveness") === "1";
    const statusCode = livenessMode ? 200 : health.ready ? 200 : 503;
    res.writeHead(statusCode);
    res.end(JSON.stringify(health, null, 2));
    return;
  }

  if (req.method === "POST" && (url.pathname === "/tick" || url.pathname === "/dispatch-once")) {
    const cycle = await runCoordinatorCycle(false);
    const health = await collectHealthMetrics({ forceBackendProbe: true });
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
  const cfg = getBackendsConfig();
  console.log(
    JSON.stringify({
      event: "RUNTIME_COORDINATOR_STARTED",
      version: "2.3.0",
      host: HOST,
      port: PORT,
      owner_id: OWNER_ID,
      group_root: GROUP_ROOT,
      db_path: DB_PATH,
      daemon_url: DAEMON_URL,
      supported_backends: cfg.supported,
      misconfigured_backends: cfg.misconfigured,
      max_concurrent_runs: maxConcurrentRuns(),
    })
  );
});

process.on("exit", () => releaseCoordinatorLock());
for (const sig of ["SIGINT", "SIGTERM"]) {
  process.on(sig, () => {
    clearInterval(timer);
    releaseCoordinatorLock();
    server.close(() => process.exit(0));
  });
}
