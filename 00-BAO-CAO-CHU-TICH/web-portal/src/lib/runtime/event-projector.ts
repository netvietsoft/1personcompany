/**
 * Coordinated Domain JSON Writer & Outbox Projector (RT-03, AC-13)
 * - Acquires a cross-process file lock (atomic `wx` lockfile with stale-lock reaper) before mutating agent_tasks.json
 * - Applies each outbox `operation_id` at most once (checks `runtime_applied_operations`)
 * - If JSON write fails, keeps outbox row `PENDING` (`projection_pending`) for safe retry — NEVER re-runs the agent!
 */

import fs from "fs";
import path from "path";
import { getCompanyConfig, readJsonSafe, writeJsonSafe } from "../corp-service";
import type { RuntimeStore } from "./store";

const LOCK_STALE_MS = 15_000;

export function withFileLock<T>(targetPath: string, fn: () => T): T {
  const lockPath = `${targetPath}.lock`;
  fs.mkdirSync(path.dirname(lockPath), { recursive: true });
  const deadline = Date.now() + 5000;
  let fd: number | null = null;

  while (Date.now() < deadline) {
    try {
      fd = fs.openSync(lockPath, "wx");
      fs.writeFileSync(fd, JSON.stringify({ pid: process.pid, at: Date.now() }), "utf-8");
      break;
    } catch (err: any) {
      if (err?.code !== "EEXIST") throw err;
      try {
        const st = fs.statSync(lockPath);
        if (Date.now() - st.mtimeMs > LOCK_STALE_MS) {
          fs.unlinkSync(lockPath);
          continue;
        }
      } catch {}
      // Synchronous micro-wait via Atomics.wait
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 25);
    }
  }

  if (fd === null) {
    throw new Error(`Could not acquire domain JSON lock for ${path.basename(targetPath)} within 5s.`);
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

function nowVnStr(): string {
  const vn = new Date(Date.now() + 7 * 60 * 60 * 1000);
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${vn.getUTCFullYear()}-${pad(vn.getUTCMonth() + 1)}-${pad(vn.getUTCDate())} ${pad(vn.getUTCHours())}:${pad(vn.getUTCMinutes())}:${pad(vn.getUTCSeconds())}`;
}

/**
 * Processes pending outbox rows idempotently into department agent_tasks.json.
 * Supports test fault injection via `opts.simulateWriteFailure`.
 */
export function drainRuntimeOutbox(
  store: RuntimeStore,
  opts: { root?: string; simulateWriteFailure?: boolean } = {}
): { applied: number; failed: number; skipped_already_applied: number } {
  const root = opts.root || store.root;
  const pending = store.listPendingOutbox(50);
  let applied = 0;
  let failed = 0;
  let skipped = 0;

  for (const op of pending) {
    if (store.isOperationApplied(op.operation_id)) {
      store.markOutboxApplied(op.operation_id, op.target);
      skipped++;
      continue;
    }

    try {
      if (opts.simulateWriteFailure) {
        throw new Error("Simulated domain JSON write failure (AC-13 fault injection)");
      }
      if (op.target === "AGENT_TASK_PROJECTION") {
        applyTaskProjection(root, op.payload, op.operation_id);
      }
      store.markOutboxApplied(op.operation_id, op.target);
      applied++;
    } catch (err: any) {
      store.markOutboxRetryError(op.operation_id, err instanceof Error ? err.message : String(err));
      failed++;
    }
  }

  return { applied, failed, skipped_already_applied: skipped };
}

function applyTaskProjection(root: string, payload: Record<string, any>, operationId: string): void {
  const taskId = String(payload.task_id || "");
  if (!taskId) return;

  // Locate agent_tasks.json via company.config.json (or fixture fallback)
  let targetPath = "";
  const cfgPath = path.join(root, "00-HE-THONG-THONG-TIN-CHUNG", "01-DINH-HUONG-TAM-NHIN", "company.config.json");
  if (fs.existsSync(cfgPath)) {
    const cfg = readJsonSafe<any>(cfgPath, { departments_registry: [] });
    for (const d of cfg.departments_registry || []) {
      const candidate = path.join(root, d.path, "YEU-CAU", "agent_tasks.json");
      if (!fs.existsSync(candidate)) continue;
      const s = readJsonSafe<any>(candidate, { tasks: [] });
      if ((s.tasks || []).some((t: any) => t.task_id === taskId)) {
        targetPath = candidate;
        break;
      }
    }
  } else {
    // Support isolated test fixtures
    const fixturePath = path.join(root, "agent_tasks.json");
    if (fs.existsSync(fixturePath)) targetPath = fixturePath;
  }

  if (!targetPath) return;

  withFileLock(targetPath, () => {
    const s = readJsonSafe<any>(targetPath, { schema_version: "1.1.0", tasks: [], applied_operations: [] });
    if (Array.isArray(s.applied_operations) && s.applied_operations.includes(operationId)) {
      return; // Already projected safely
    }
    const idx = (s.tasks || []).findIndex((t: any) => t.task_id === taskId);
    if (idx === -1) return;

    const decision = String(payload.decision || "");
    const task = { ...s.tasks[idx] };
    if (decision === "PASSED") {
      task.status = "COMPLETED";
      task.execution_stage = "SUCCEEDED";
      task.progress_pct = 100;
      task.issue_reason = "";
      task.output_summary = `Đã nghiệm thu đạt (${payload.acceptance_id}) bởi ${payload.actor} · Run ${payload.run_id}.`;
    } else if (decision === "FAILED") {
      task.status = "AGENT_ERROR";
      task.execution_stage = "FAILED";
      task.issue_reason = `Nghiệm thu không đạt (${payload.acceptance_id}): ${payload.reason || "kiểm tra artifact"}.`;
    }
    task.updated_at = nowVnStr();
    s.tasks[idx] = task;
    s.applied_operations = [...(Array.isArray(s.applied_operations) ? s.applied_operations.slice(-200) : []), operationId];
    writeJsonSafe(targetPath, s);
  });
}
