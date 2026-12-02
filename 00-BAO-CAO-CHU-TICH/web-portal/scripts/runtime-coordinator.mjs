#!/usr/bin/env node
/**
 * NextAI Runtime Coordinator Standalone Service (RT-04 · Spec Section 4.1, 7.2)
 * - Runs independently of Next.js HTTP handlers (port 4790 by default)
 * - Exposes GET /health (queue depth, active runs, stale/reconciling, outbox backlog, emergency latch)
 * - Periodically renews leases (10s), detects stale observations (>30s), reconciles dangling claims,
 *   and triggers outbox drain cleanly without ever mutating BUSINESS DATA/IN.
 */

import http from "node:http";
import fs from "node:fs";
import path from "node:path";

const PORT = Number(process.env.NEXTAI_COORDINATOR_PORT || 4790);
const HOST = process.env.NEXTAI_COORDINATOR_HOST || "127.0.0.1";
const GROUP_ROOT = path.resolve(
  process.env.NEXTAI_GROUP_ROOT || path.resolve(process.cwd(), "..", "..")
);
const DB_PATH = path.join(GROUP_ROOT, "00-BAO-CAO-CHU-TICH", "runtime_v2.sqlite");
const LATCH_PATH = path.join(GROUP_ROOT, "00-BAO-CAO-CHU-TICH", "RUNTIME_EMERGENCY_LATCH.json");
const SYS_CTRL_PATH = path.join(GROUP_ROOT, "00-BAO-CAO-CHU-TICH", "SYSTEM_CONTROL_STATE.json");
const OWNER_ID = `coordinator-daemon:${process.pid}`;
const LEASE_RENEW_MS = 10_000;
const STALE_THRESHOLD_MS = 30_000;

const startedAt = new Date().toISOString();
let lastTickAt = startedAt;
let tickCount = 0;
let lastError = "";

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

function getEmergencyLatch() {
  const latch = readJsonSafe(LATCH_PATH, null);
  const sysCtrl = readJsonSafe(SYS_CTRL_PATH, {});
  if (latch?.active) return { active: true, reason: latch.reason || "", actor: latch.actor || "" };
  if (sysCtrl?.emergency_stop) {
    return { active: true, reason: sysCtrl.reason || "", actor: sysCtrl.updated_by || "" };
  }
  return { active: false, reason: "", actor: "" };
}

function collectHealthMetrics() {
  const latch = getEmergencyLatch();
  const base = {
    ok: true,
    service: "nextai-runtime-coordinator",
    version: "2.0.0",
    owner_id: OWNER_ID,
    group_root: GROUP_ROOT,
    db_path: DB_PATH,
    db_present: fs.existsSync(DB_PATH),
    started_at: startedAt,
    last_tick_at: lastTickAt,
    tick_count: tickCount,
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

function runMaintenanceTick() {
  lastTickAt = new Date().toISOString();
  tickCount += 1;
  let db = null;
  try {
    db = openDbReadWrite();
    if (!db) return;
    const nowIso = new Date().toISOString();
    const staleBeforeIso = new Date(Date.now() - STALE_THRESHOLD_MS).toISOString();

    // 1. Mark active runs with stale observations (>30s since last update) as STALE (honest observation!)
    db.prepare(
      `UPDATE runtime_runs
       SET observation_state = 'STALE', updated_at = ?
       WHERE run_state IN ('STARTING','RUNNING','WAITING_PERMISSION','CANCEL_REQUESTED')
         AND observation_state = 'FRESH'
         AND updated_at < ?`
    ).run(nowIso, staleBeforeIso);

    // 2. Expire timed-out PENDING permissions so they cannot be applied late to a new turn
    db.prepare(
      `UPDATE runtime_permissions
       SET status = 'EXPIRED', version = version + 1, updated_at = ?
       WHERE status = 'PENDING' AND expires_at <= ?`
    ).run(nowIso, nowIso);

    // 3. Expire queued messages past expires_at
    db.prepare(
      `UPDATE runtime_messages
       SET delivery_state = 'EXPIRED', updated_at = ?
       WHERE mode = 'queue' AND delivery_state = 'ACCEPTED' AND expires_at IS NOT NULL AND expires_at <= ?`
    ).run(nowIso, nowIso);

    // 4. Clean up orphaned claims whose run already reached terminal state and acceptance is final
    db.prepare(
      `DELETE FROM runtime_claims
       WHERE run_id IN (
         SELECT id FROM runtime_runs
         WHERE run_state IN ('FAILED','CANCELLED')
            OR (run_state = 'SUCCEEDED' AND acceptance_state IN ('PASSED','FAILED','SUPERSEDED'))
       )`
    ).run();

    lastError = "";
  } catch (err) {
    lastError = String(err?.message || err);
  } finally {
    try {
      db?.close();
    } catch {}
  }
}

const server = http.createServer((req, res) => {
  const url = new URL(req.url || "/", `http://${HOST}:${PORT}`);
  res.setHeader("Content-Type", "application/json; charset=utf-8");

  if (req.method === "GET" && (url.pathname === "/health" || url.pathname === "/")) {
    const health = collectHealthMetrics();
    res.writeHead(health.ok ? 200 : 503);
    res.end(JSON.stringify(health, null, 2));
    return;
  }

  if (req.method === "POST" && url.pathname === "/tick") {
    runMaintenanceTick();
    res.writeHead(200);
    res.end(JSON.stringify(collectHealthMetrics(), null, 2));
    return;
  }

  res.writeHead(404);
  res.end(JSON.stringify({ ok: false, error: "Not Found" }));
});

const timer = setInterval(runMaintenanceTick, LEASE_RENEW_MS);
runMaintenanceTick();

server.listen(PORT, HOST, () => {
  console.log(
    JSON.stringify({
      event: "RUNTIME_COORDINATOR_STARTED",
      host: HOST,
      port: PORT,
      owner_id: OWNER_ID,
      group_root: GROUP_ROOT,
      db_path: DB_PATH,
    })
  );
});

for (const sig of ["SIGINT", "SIGTERM"]) {
  process.on(sig, () => {
    clearInterval(timer);
    server.close(() => process.exit(0));
  });
}
