/**
 * NextAI Unified Managed Work Dispatcher (v2.3 Priority 1 & 3)
 * - Single shared dispatch gate for ALL entrypoints:
 *   WorkDelegationPanel -> /api/work/run, /api/work/ceo, /api/work/department/[id], ceo-chat-service
 * - Default engine is MANAGED_V2 (`NEXTAI_WORK_USE_RUNTIME_V2 !== "0"`).
 * - Guarantees deterministic idempotent run reuse across retries & Portal restarts,
 *   strict Paseo fail-fast (requires BOTH flag AND valid URL), and NEVER marks a task COMPLETED before acceptance!
 */

import crypto from "crypto";
import path from "path";
import { getCompanyConfig, getGroupRoot, readJsonSafe, writeJsonSafe } from "../corp-service";
import { getDepartmentTasks, type AgentTask, type DeptTasksStore } from "../work-service";
import { RuntimeApiError, type RuntimeBackendKind, type RuntimeCommandRecord, type RuntimeRunRecord } from "./contracts";
import { getRuntimeCoordinator } from "./coordinator";
import { withFileLock } from "./event-projector";
import { authenticateRuntimeRequest } from "./policy";
import { toLegacyCompatibleRunView } from "./state-machine";
import type { RuntimeStore } from "./store";

function canonicalizeValue(v: any): any {
  if (v === null || v === undefined) return null;
  if (Array.isArray(v)) return v.map(canonicalizeValue);
  if (typeof v === "object") {
    const out: Record<string, any> = {};
    for (const k of Object.keys(v).sort()) {
      if (v[k] !== undefined) out[k] = canonicalizeValue(v[k]);
    }
    return out;
  }
  return v;
}

export function extractWorkIdempotencyKey(headers: Headers, body?: Record<string, any>): string {
  const h = (headers.get("idempotency-key") || headers.get("x-idempotency-key") || "").trim();
  if (h) return h;
  return String(body?.idempotency_key || "").trim();
}

export function computeWorkRequestHash(payload: Record<string, any>): string {
  return crypto.createHash("sha256").update(JSON.stringify(canonicalizeValue(payload)), "utf-8").digest("hex");
}

export function buildScopedChildHeaders(parentHeaders: Headers, childIdempotencyKey?: string): Headers {
  const cloned = new Headers();
  parentHeaders.forEach((value, key) => {
    const lower = key.toLowerCase();
    if (lower === "idempotency-key" || lower === "x-idempotency-key") return;
    cloned.set(key, value);
  });
  if (childIdempotencyKey) {
    cloned.set("idempotency-key", childIdempotencyKey);
  }
  return cloned;
}

export async function waitForInProgressWorkIdempotency(
  store: RuntimeStore,
  scope: string,
  idempotencyKey: string,
  newOwnerId: string,
  waitMs = 3500
): Promise<
  | { status: "REPLAY"; response: Record<string, any>; http_status: number }
  | { status: "RESUME"; partial_state: Record<string, any> }
> {
  const deadline = Date.now() + waitMs;
  while (Date.now() < deadline) {
    const cur = store.getWorkIdempotency(scope, idempotencyKey);
    if (!cur) {
      // Slot was released cleanly after pre-task error -> let caller retry cleanly (never silently bypass reserve!)
      throw new RuntimeApiError(
        409,
        "IDEMPOTENCY_IN_PROGRESS",
        `Yêu cầu với Idempotency-Key '${idempotencyKey}' vừa hủy giữa chừng — vui lòng thử lại ngay.`,
        { retryable: true }
      );
    }
    if (cur.state === "COMPLETED" && cur.response) {
      return { status: "REPLAY", response: cur.response, http_status: cur.http_status };
    }
    const leaseExpired = !cur.lease_until || Number.isNaN(Date.parse(cur.lease_until)) || Date.parse(cur.lease_until) <= Date.now();
    if (cur.partial_state?.interrupted === true || leaseExpired) {
      const claimed = store.claimWorkIdempotencyResume(scope, idempotencyKey, newOwnerId);
      if (claimed.claimed) {
        return { status: "RESUME", partial_state: claimed.partial_state };
      }
      // Another concurrent retry won the resume lease -> keep waiting for its completion!
    }
    await new Promise((r) => setTimeout(r, 60));
  }
  const latest = store.getWorkIdempotency(scope, idempotencyKey);
  if (latest?.state === "COMPLETED" && latest.response) {
    return { status: "REPLAY", response: latest.response, http_status: latest.http_status };
  }
  const latestExpired =
    !latest?.lease_until || Number.isNaN(Date.parse(latest.lease_until)) || Date.parse(latest.lease_until) <= Date.now();
  if (latest && (latest.partial_state?.interrupted === true || latestExpired)) {
    const claimed = store.claimWorkIdempotencyResume(scope, idempotencyKey, newOwnerId);
    if (claimed.claimed) {
      return { status: "RESUME", partial_state: claimed.partial_state };
    }
  }
  // CRIT-02: NEVER fall through to duplicate creation while another live owner holds an active lease!
  throw new RuntimeApiError(
    409,
    "IDEMPOTENCY_IN_PROGRESS",
    `Yêu cầu cùng Idempotency-Key '${idempotencyKey}' đang được xử lý bởi phiên khác — vui lòng thử lại sau giây lát.`,
    { retryable: true }
  );
}

export function isValidHttpUrl(raw: string | undefined): boolean {
  const s = String(raw || "").trim();
  if (!s) return false;
  try {
    const u = new URL(s);
    return u.protocol === "http:" || u.protocol === "https:";
  } catch {
    return false;
  }
}

export function isManagedV2Default(): boolean {
  return String(process.env.NEXTAI_WORK_USE_RUNTIME_V2 ?? "1").trim() !== "0";
}

export function shouldUseManagedV2(opts?: {
  execution_engine?: string;
  managed_v2?: boolean;
}): boolean {
  if (opts?.execution_engine === "legacy" || opts?.managed_v2 === false) return false;
  if (opts?.execution_engine === "managed_v2" || opts?.managed_v2 === true) return true;
  return isManagedV2Default();
}

export function findBusinessTaskById(taskId: string): { task: AgentTask; department: any; tasksPath: string } | null {
  const cfg = getCompanyConfig();
  const root = getGroupRoot();
  for (const d of cfg.departments_registry || []) {
    try {
      const view = getDepartmentTasks(d.id);
      const t = view.tasks.find((x: AgentTask) => x.task_id === taskId);
      if (t) {
        return {
          task: t,
          department: d,
          tasksPath: path.join(root, d.path, "YEU-CAU", "agent_tasks.json"),
        };
      }
    } catch {}
  }
  return null;
}

export function getConfiguredSupportedBackends(): string[] {
  const paseoEnabled = process.env.NEXTAI_ENABLE_PASEO_WORKER === "1" && isValidHttpUrl(process.env.NEXTAI_PASEO_URL);
  const raw = String(process.env.NEXTAI_COORDINATOR_BACKENDS || "").trim();
  if (raw) {
    return raw
      .split(",")
      .map((s) => s.trim().toLowerCase())
      .filter((b) => Boolean(b) && (b !== "paseo" || paseoEnabled));
  }
  return paseoEnabled ? ["native", "paseo"] : ["native"];
}

/**
 * NEW-MED-03: Single source of truth for active coordinator backends shared by BOTH
 * `/api/runtime/v1/runs` AND `dispatchManagedBusinessTask()` (`/api/work/*`).
 */
export async function resolveActiveCoordinatorBackends(): Promise<{ daemonOnline: boolean; supported: string[] }> {
  const coordUrl = process.env.NEXTAI_COORDINATOR_URL || "http://127.0.0.1:4790";
  try {
    const res = await fetch(`${coordUrl}/health?liveness=1`, {
      cache: "no-store",
      signal: AbortSignal.timeout(1200),
    });
    const data: any = await res.json().catch(() => null);
    if (Array.isArray(data?.supported_backends) && data.supported_backends.length > 0) {
      return {
        daemonOnline: true,
        supported: data.supported_backends.map((x: unknown) => String(x).toLowerCase()),
      };
    }
  } catch {}
  return { daemonOnline: false, supported: getConfiguredSupportedBackends() };
}

export async function assertRequestedRuntimeServed(runtimeRaw?: string): Promise<{ daemonOnline: boolean; supported: string[] }> {
  const runtime = String(runtimeRaw || "native").trim().toLowerCase() || "native";
  if (runtime === "mock") {
    return { daemonOnline: true, supported: ["mock"] };
  }
  const active = await resolveActiveCoordinatorBackends();
  if (!active.supported.includes(runtime)) {
    throw new RuntimeApiError(
      422,
      "UNSUPPORTED_CAPABILITY",
      `Backend '${runtime}' chưa có worker consumer hợp lệ trên coordinator (đang phục vụ: ${active.supported.join(", ")}; với Paseo cần NEXTAI_ENABLE_PASEO_WORKER=1 VÀ NEXTAI_PASEO_URL hợp lệ).`
    );
  }
  if (runtime === "paseo" && !active.daemonOnline) {
    throw new RuntimeApiError(
      503,
      "BACKEND_UNAVAILABLE",
      "Runtime Coordinator Daemon (:4790) chưa trực tuyến để điều phối cầu nối HTTP Paseo — từ chối fallback CLI cục bộ hoặc xếp hàng mồ côi."
    );
  }
  return active;
}

export interface ManagedDispatchResult {
  ok: true;
  mode: "MANAGED_V2";
  execution_engine: "managed_v2";
  replayed: boolean;
  task_id: string;
  run_id: string;
  run: RuntimeRunRecord;
  legacy_view: ReturnType<typeof toLegacyCompatibleRunView>;
  command: RuntimeCommandRecord;
  message: string;
}

const TECHNICAL_DEPARTMENT_IDS = new Set(
  String(process.env.NEXTAI_TECHNICAL_DEPARTMENTS || "orch-san-pham-cong-nghe")
    .split(",")
    .map((x) => x.trim())
    .filter(Boolean)
);
const ALLOWED_PERMISSION_MODES = new Set<string>(["read-only", "standard", "full-access"]);
type DispatchPermissionMode = "read-only" | "standard" | "full-access";

/** Department-aware default permission mode (see ERR-043). Never escalates to full-access implicitly. */
export function resolveDefaultPermissionMode(task: AgentTask, explicit?: string | null): DispatchPermissionMode {
  // Write modes are granted ONLY when the caller asks for them explicitly (API body `permission_mode`).
  // Task-record fields (permission_mode / task_kind) are agent-writable and are deliberately ignored:
  // a department agent must not be able to upgrade its own next run by editing agent_tasks.json.
  const ex = String(explicit || "").trim();
  if (ex && ALLOWED_PERMISSION_MODES.has(ex)) return ex as DispatchPermissionMode;
  // Operator-controlled per-department default (env NEXTAI_TECHNICAL_DEPARTMENTS). Even then the caller
  // must still supply an explicit workspace, otherwise dispatchManagedBusinessTask() falls back to read-only.
  const dept = String(task.department_id || "").trim();
  return TECHNICAL_DEPARTMENT_IDS.has(dept) ? "standard" : "read-only";
}

export async function dispatchManagedBusinessTask(params: {
  taskId: string;
  headers?: Headers;
  runtime?: RuntimeBackendKind;
  permissionMode?: "read-only" | "standard" | "full-access";
  workspaceId?: string | null;
  requiredChecks?: string[];
  requiredArtifactRoles?: string[];
  idempotencyKey?: string;
  dispatchNow?: boolean;
}): Promise<ManagedDispatchResult> {
  const located = findBusinessTaskById(params.taskId);
  if (!located) {
    throw new RuntimeApiError(404, "RESOURCE_NOT_FOUND", `Không tìm thấy đầu việc '${params.taskId}' trong hệ thống.`);
  }
  const { task, tasksPath } = located;
  const reqHeaders = params.headers || new Headers();
  const principal = authenticateRuntimeRequest(reqHeaders, "runtime:run", {
    departmentId: task.department_id,
    isMutation: Boolean(params.headers),
  });

  const requestedRuntime = (String(params.runtime || "native").trim().toLowerCase() || "native") as RuntimeBackendKind;
  await assertRequestedRuntimeServed(requestedRuntime);

  const coordinator = getRuntimeCoordinator();
  const taskRev = Math.max(1, Number(task.task_revision || 1));

  // Priority 1: Deterministic idempotency across retries, multiple UI clicks, and Portal restarts!
  // ERR-043 (21/12/2026): every department run defaulted to read-only → `agy --mode plan` / codex read-only sandbox,
  // so technical departments could never patch code or run a sync even when the CEO ordered it.
  // Precedence: explicit caller → task.permission_mode → department default (technical dept = "standard") → read-only.
  // Fail-closed (review 21/12/2026): a department default of "standard" would hand codex a workspace-write sandbox
  // rooted at GROUP_ROOT (the whole LIVE tree) when no explicit workspace is given. Only allow write modes with a workspace.
  const resolvedPermissionMode: DispatchPermissionMode = (() => {
    const resolved = resolveDefaultPermissionMode(task, params.permissionMode);
    if (resolved !== "read-only" && !params.permissionMode && !params.workspaceId) return "read-only";
    return resolved;
  })();

  const explicitKey =
    (reqHeaders.get("idempotency-key") || "").trim() || String(params.idempotencyKey || "").trim();
  let idemKey = explicitKey;
  if (!idemKey) {
    const existingRuns = coordinator.store.listRuns({ task_id: task.task_id });
    const sameRevRuns = existingRuns.filter((r) => r.task_revision === taskRev);
    const activeClaim = coordinator.store.getTaskClaim(task.task_id);
    const activeOrPendingRun =
      (activeClaim ? coordinator.store.getRun(activeClaim.run_id) : null) ||
      sameRevRuns.find(
        (r) =>
          !["FAILED", "CANCELLED"].includes(r.run_state) &&
          !(r.run_state === "SUCCEEDED" && ["FAILED", "SUPERSEDED"].includes(r.acceptance_state))
      );

    if (activeOrPendingRun && activeOrPendingRun.task_revision === taskRev) {
      const existingCmd = coordinator.store
        .listCommandsForRun(activeOrPendingRun.id)
        .find((c) => c.operation === "CREATE_RUN");
      if (existingCmd && existingCmd.actor_id === principal.actor_id) {
        // MED-05: Verify replay payload compatibility before reusing active run!
        const activePerm = String(activeOrPendingRun.policy_snapshot?.permission_mode || "read-only");
        // Only enforce a permission mismatch when the caller asked for a mode explicitly (avoid spurious 409 on legacy read-only runs).
        const requestedPerm = params.permissionMode ? resolvedPermissionMode : activePerm;
        const requestedWs = params.workspaceId ?? null;
        const activeWs = activeOrPendingRun.workspace_id ?? null;
        const payloadMatches =
          activeOrPendingRun.runtime === requestedRuntime &&
          activePerm === requestedPerm &&
          (requestedWs === null || requestedWs === activeWs);
        if (!payloadMatches) {
          throw new RuntimeApiError(
            409,
            "ACTIVE_RUN_EXISTS",
            `Đầu việc '${task.task_id}' đang có phiên '${activeOrPendingRun.id}' (${activeOrPendingRun.runtime}/${activePerm}) với tham số khác yêu cầu (${requestedRuntime}/${requestedPerm}) — không thể tái sử dụng âm thầm.`,
            { extra: { run_id: activeOrPendingRun.id } }
          );
        }
        // Replay exact same run_id cleanly instead of failing 409 or creating duplicate job!
        return {
          ok: true,
          mode: "MANAGED_V2",
          execution_engine: "managed_v2",
          replayed: true,
          task_id: task.task_id,
          run_id: activeOrPendingRun.id,
          run: activeOrPendingRun,
          legacy_view: toLegacyCompatibleRunView(activeOrPendingRun),
          command: existingCmd,
          message: `Đầu việc ${task.task_id} đã có phiên thực thi bền vững ${activeOrPendingRun.id} (${activeOrPendingRun.run_state}) — không tạo trùng job.`,
        };
      }
      idemKey = `managed-task:${task.task_id}:rev${taskRev}:a${activeOrPendingRun.attempt_no}`;
    } else if (sameRevRuns.length > 0) {
      const maxAttempt = Math.max(...sameRevRuns.map((r) => r.attempt_no));
      idemKey = `managed-task:${task.task_id}:rev${taskRev}:a${maxAttempt + 1}`;
    } else {
      idemKey = `managed-task:${task.task_id}:rev${taskRev}:a1`;
    }
  }

  const created = coordinator.submitRun(principal, {
    task_id: task.task_id,
    task_revision: taskRev,
    runtime: requestedRuntime,
    department_id: task.department_id,
    employee_id: task.employee_code || task.agent_id,
    permission_mode: resolvedPermissionMode,
    workspace_id: params.workspaceId ?? null,
    prompt: `${task.title}\n${task.description || ""}`.trim(),
    deadline: task.deadline || null,
    required_checks: Array.isArray(params.requiredChecks) ? params.requiredChecks : undefined,
    required_artifact_roles: Array.isArray(params.requiredArtifactRoles) ? params.requiredArtifactRoles : undefined,
    idempotency_key: idemKey,
  });

  // Persist durable run linkage on agent_tasks.json under shared file lock (NEVER sets COMPLETED!)
  try {
    withFileLock(tasksPath, () => {
      const s = readJsonSafe<DeptTasksStore>(tasksPath, {
        schema_version: "1.2.0",
        department_id: task.department_id,
        tasks: [],
      });
      const idx = (s.tasks || []).findIndex((t) => t.task_id === task.task_id);
      if (idx !== -1) {
        const cur = s.tasks[idx];
        s.tasks[idx] = {
          ...cur,
          run_id: created.run.id,
          execution_engine: "managed_v2",
          execution_stage:
            created.run.run_state === "QUEUED"
              ? "QUEUED"
              : created.run.run_state === "SUCCEEDED"
              ? "PENDING_ACCEPTANCE"
              : "RUNNING",
          status: cur.status === "COMPLETED" ? cur.status : "IN_PROGRESS",
        };
        writeJsonSafe(tasksPath, s);
      }
    });
  } catch {}

  const coordUrl = process.env.NEXTAI_COORDINATOR_URL || "http://127.0.0.1:4790";
  if (!created.replayed && params.dispatchNow !== false) {
    void fetch(`${coordUrl}/dispatch-once`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      signal: AbortSignal.timeout(1200),
    }).catch(() => {});
  }

  return {
    ok: true,
    mode: "MANAGED_V2",
    execution_engine: "managed_v2",
    replayed: created.replayed,
    task_id: task.task_id,
    run_id: created.run.id,
    run: created.run,
    legacy_view: toLegacyCompatibleRunView(created.run),
    command: created.command,
    message: created.replayed
      ? `Tái sử dụng phiên Runtime v2 bền vững ${created.run.id} cho đầu việc ${task.task_id} (không tạo trùng).`
      : `Đã đưa đầu việc ${task.task_id} vào hàng đợi bền vững Runtime Coordinator v2 (${created.run.id}) — chỉ hoàn tất sau khi nghiệm thu.`,
  };
}
