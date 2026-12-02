/**
 * Unified Live Execution State Registry (OBSERVE -> DURABLE FACTS -> DERIVE STATUS).
 * Inspired by OrchestratorInc/agent-orchestrator:
 *   Display status ("WORKING", "Đang chạy thực tế") is NEVER trusted from static JSON flags.
 *   It is ALWAYS derived at read-time by combining:
 *     1. Live in-process workers inside Next.js (`globalThis`)
 *     2. Live durable facts from NextAI Durable Session Daemon (`NEXTAI_DAEMON_STATE.json`)
 *        verified via fresh heartbeat (< 55s) so status survives Next.js portal restarts!
 */

import fs from "fs";
import path from "path";

export interface LiveRunningTaskEntry {
  task_id: string;
  agent_id: string;
  employee_code: string;
  department_id: string;
  title: string;
  started_at: number;
}

export interface LiveRunningChatEntry {
  job_id: string;
  scope: string;
  department_id: string;
  employee_code: string;
  title: string;
  started_at: number;
}

interface GlobalLiveExecStore {
  tasks: Map<string, LiveRunningTaskEntry>;
  chats: Map<string, LiveRunningChatEntry>;
}

function getStore(): GlobalLiveExecStore {
  const g = globalThis as unknown as { __NEXTAI_LIVE_EXEC_STATE__?: GlobalLiveExecStore };
  if (!g.__NEXTAI_LIVE_EXEC_STATE__) {
    g.__NEXTAI_LIVE_EXEC_STATE__ = {
      tasks: new Map<string, LiveRunningTaskEntry>(),
      chats: new Map<string, LiveRunningChatEntry>(),
    };
  }
  return g.__NEXTAI_LIVE_EXEC_STATE__;
}

const MAX_LIVE_AGE_MS = 10 * 60 * 1000; // Auto-expire orphaned in-process entries after 10 minutes
const DAEMON_HEARTBEAT_FRESH_MS = 55_000;

function pruneExpired(store: GlobalLiveExecStore): void {
  const now = Date.now();
  for (const [k, v] of store.tasks.entries()) {
    if (now - v.started_at > MAX_LIVE_AGE_MS) store.tasks.delete(k);
  }
  for (const [k, v] of store.chats.entries()) {
    if (now - v.started_at > MAX_LIVE_AGE_MS) store.chats.delete(k);
  }
}

function resolveGroupRootLight(): string {
  if (process.env.NEXTAI_GROUP_ROOT && fs.existsSync(process.env.NEXTAI_GROUP_ROOT)) {
    return path.resolve(process.env.NEXTAI_GROUP_ROOT);
  }
  return path.resolve(process.cwd(), "..", "..");
}

/**
 * Reads live RUNNING jobs from NextAI Durable Daemon state file if heartbeat is fresh.
 * Pure read-only observation — zero network wait, works synchronously across all SSR/API routes!
 */
function observeLiveDaemonActiveJobs(): Array<Record<string, any>> {
  try {
    const statePath = path.join(resolveGroupRootLight(), "00-BAO-CAO-CHU-TICH", "NEXTAI_DAEMON_STATE.json");
    if (!fs.existsSync(statePath)) return [];
    const data = JSON.parse(fs.readFileSync(statePath, "utf-8"));
    const hbMs = Number(data?.heartbeat_ms || 0);
    if (data?.status !== "ONLINE" || !hbMs || Date.now() - hbMs > DAEMON_HEARTBEAT_FRESH_MS) {
      return [];
    }
    return Array.isArray(data.active_jobs) ? data.active_jobs : [];
  } catch {
    return [];
  }
}

/**
 * Observes genuinely active Runtime Coordinator v2 runs directly from durable SQLite store (read-only).
 * Only counts runs with FRESH observation and active execution state (never QUEUED/SUCCEEDED/FAILED/CANCELLED).
 */
function observeLiveRuntimeV2ActiveRuns(): Array<{ task_id: string; employee_id: string; department_id: string; run_state: string }> {
  try {
    const dbPath = path.join(resolveGroupRootLight(), "00-BAO-CAO-CHU-TICH", "runtime_v2.sqlite");
    if (!fs.existsSync(dbPath)) return [];
    const sqliteMod = (process as any).getBuiltinModule?.("node:sqlite");
    if (!sqliteMod?.DatabaseSync) return [];
    const db = new sqliteMod.DatabaseSync(dbPath, { open: true, readOnly: true });
    try {
      const rows = db
        .prepare(
          `SELECT task_id, employee_id, department_id, run_state
           FROM runtime_runs
           WHERE run_state IN ('STARTING','RUNNING','WAITING_PERMISSION','CANCEL_REQUESTED')
             AND observation_state = 'FRESH'`
        )
        .all();
      return Array.isArray(rows) ? rows : [];
    } finally {
      db.close();
    }
  } catch {
    return [];
  }
}

export function markLiveTaskRunning(entry: Omit<LiveRunningTaskEntry, "started_at">): void {
  const store = getStore();
  store.tasks.set(entry.task_id, { ...entry, started_at: Date.now() });
}

export function clearLiveTaskRunning(taskId: string): void {
  getStore().tasks.delete(taskId);
}

export function isLiveTaskRunning(taskId: string): boolean {
  const store = getStore();
  pruneExpired(store);
  if (store.tasks.has(taskId)) return true;
  for (const j of observeLiveDaemonActiveJobs()) {
    if (j?.meta?.task_id === taskId) return true;
  }
  for (const r of observeLiveRuntimeV2ActiveRuns()) {
    if (r.task_id === taskId) return true;
  }
  return false;
}

export function markLiveChatRunning(entry: Omit<LiveRunningChatEntry, "started_at">): void {
  const store = getStore();
  store.chats.set(entry.job_id, { ...entry, started_at: Date.now() });
}

export function clearLiveChatRunning(jobId: string): void {
  getStore().chats.delete(jobId);
}

export function getLiveRunningTaskIds(): Set<string> {
  const store = getStore();
  pruneExpired(store);
  const ids = new Set<string>(store.tasks.keys());
  for (const j of observeLiveDaemonActiveJobs()) {
    const tid = String(j?.meta?.task_id || "").trim();
    if (tid) ids.add(tid);
  }
  for (const r of observeLiveRuntimeV2ActiveRuns()) {
    if (r.task_id) ids.add(r.task_id);
  }
  return ids;
}

/**
 * Returns ONLY agents genuinely executing a real task or background chat right now
 * (derived from live Next.js workers + live NextAI Daemon active processes + Runtime Coordinator v2).
 * Map keys: agent_id, employee_code, and `director:<department_id>`.
 */
export function getLiveWorkingAgentsMap(): Map<string, string> {
  const store = getStore();
  pruneExpired(store);
  const map = new Map<string, string>();
  for (const t of store.tasks.values()) {
    if (t.agent_id) map.set(t.agent_id, t.title);
    if (t.employee_code) map.set(t.employee_code, t.title);
  }
  for (const c of store.chats.values()) {
    if (c.employee_code) map.set(c.employee_code, c.title);
    if (c.department_id) map.set(`director:${c.department_id}`, c.title);
  }
  for (const j of observeLiveDaemonActiveJobs()) {
    const meta = j?.meta || {};
    const label = String(meta.title || `Đang chạy ${j.cli_tool}/${j.model} (NextAI Daemon)`).slice(0, 90);
    if (meta.agent_id) map.set(String(meta.agent_id), label);
    if (meta.employee_code) map.set(String(meta.employee_code), label);
    if (j.kind === "chat" && meta.department_id) {
      map.set(`director:${meta.department_id}`, label);
    }
  }
  for (const r of observeLiveRuntimeV2ActiveRuns()) {
    if (r.employee_id) {
      map.set(r.employee_id, `Runtime v2 [${r.run_state}] · ${r.task_id}`);
    }
  }
  return map;
}
