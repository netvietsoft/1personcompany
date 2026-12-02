import { NextRequest, NextResponse } from "next/server";
import { RuntimeApiError } from "@/lib/runtime/contracts";
import { getRuntimeCoordinator } from "@/lib/runtime/coordinator";
import {
  getCorrelationId,
  getIdempotencyKey,
  handleRuntimeApiError,
  parseJsonBody,
} from "@/lib/runtime/http-helpers";
import { authenticateRuntimeRequest, authorizeDepartmentAccess } from "@/lib/runtime/policy";
import { toLegacyCompatibleRunView } from "@/lib/runtime/state-machine";

export const dynamic = "force-dynamic";

function getCoordinatorDaemonUrl(): string {
  return process.env.NEXTAI_COORDINATOR_URL || "http://127.0.0.1:4790";
}

function getConfiguredSupportedBackends(): string[] {
  const raw = (process.env.NEXTAI_COORDINATOR_BACKENDS || "").trim();
  if (raw) {
    return raw
      .split(",")
      .map((s) => s.trim().toLowerCase())
      .filter(Boolean);
  }
  const list = ["native"];
  if (process.env.NEXTAI_ENABLE_PASEO_WORKER === "1" || (process.env.NEXTAI_PASEO_URL || "").trim()) {
    list.push("paseo");
  }
  return list;
}

async function resolveActiveCoordinatorBackends(): Promise<{ daemonOnline: boolean; supported: string[] }> {
  try {
    const res = await fetch(`${getCoordinatorDaemonUrl()}/health?liveness=1`, {
      cache: "no-store",
      signal: AbortSignal.timeout(1200),
    });
    const data: any = await res.json().catch(() => null);
    if (Array.isArray(data?.supported_backends) && data.supported_backends.length > 0) {
      return { daemonOnline: true, supported: data.supported_backends.map((s: any) => String(s).toLowerCase()) };
    }
  } catch {}
  return { daemonOnline: false, supported: getConfiguredSupportedBackends() };
}

async function pokeCoordinatorDaemon(): Promise<boolean> {
  try {
    const res = await fetch(`${getCoordinatorDaemonUrl()}/dispatch-once`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      signal: AbortSignal.timeout(1200),
    });
    return res.ok;
  } catch {
    return false;
  }
}

export async function GET(req: NextRequest) {
  const correlationId = getCorrelationId(req);
  try {
    const principal = authenticateRuntimeRequest(req.headers, "runtime:read");
    const coordinator = getRuntimeCoordinator();
    const sp = req.nextUrl.searchParams;
    const requestedDept = sp.get("department_id") || undefined;
    if (requestedDept) {
      authorizeDepartmentAccess(principal, requestedDept, "list_runs");
    }
    const runs = coordinator.store.listRuns({
      task_id: sp.get("task_id") || undefined,
      state: sp.get("state") || undefined,
      department_id: requestedDept,
      allowed_departments: principal.allowed_departments,
      parent_run_id: sp.get("parent_run_id") || undefined,
      limit: sp.get("limit") ? Number(sp.get("limit")) : 50,
    });
    const metrics = coordinator.store.getDashboardMetrics(principal.allowed_departments);
    return NextResponse.json(
      {
        ok: true,
        correlation_id: correlationId,
        metrics,
        runs: runs.map((r) => ({
          ...r,
          legacy_view: toLegacyCompatibleRunView(r),
        })),
      },
      { headers: { "X-Correlation-Id": correlationId } }
    );
  } catch (err) {
    return handleRuntimeApiError(err, correlationId);
  }
}

export async function POST(req: NextRequest) {
  const correlationId = getCorrelationId(req);
  try {
    const body = await parseJsonBody<Record<string, any>>(req);
    const principal = authenticateRuntimeRequest(req.headers, "runtime:run", {
      departmentId: body.department_id,
      isMutation: true,
    });
    const idempotencyKey = getIdempotencyKey(req, body);
    const coordinator = getRuntimeCoordinator();

    const requestedRuntime = String(body.runtime || "native").trim().toLowerCase();
    // Priority 2 (F-05/F-06): Fail fast BEFORE accepting 202 when requested backend has NO active queue consumer!
    if (requestedRuntime !== "mock" && body.dispatch !== false && body.wait_dispatch !== true) {
      const activeBackends = await resolveActiveCoordinatorBackends();
      if (!activeBackends.supported.includes(requestedRuntime)) {
        throw new RuntimeApiError(
          422,
          "UNSUPPORTED_CAPABILITY",
          `Backend '${requestedRuntime}' chưa có worker consumer hoạt động trên coordinator (đang phục vụ: ${activeBackends.supported.join(", ")}).`
        );
      }
    }

    const created = coordinator.submitRun(principal, {
      task_id: String(body.task_id || ""),
      task_revision: Number(body.task_revision || 1),
      runtime: requestedRuntime as any,
      host_id: body.host_id,
      department_id: body.department_id,
      employee_id: body.employee_id,
      provider: body.provider,
      model: body.model,
      effort: body.effort,
      permission_mode: body.permission_mode,
      workspace_id: body.workspace_id ?? null,
      workspace_policy_id: body.workspace_policy_id,
      parent_run_id: body.parent_run_id ?? null,
      origin_run_id: body.origin_run_id ?? null,
      prompt: body.prompt,
      deadline: body.deadline ?? null,
      handoff_id: body.handoff_id ?? null,
      required_checks: Array.isArray(body.required_checks) ? body.required_checks : undefined,
      required_artifact_roles: Array.isArray(body.required_artifact_roles) ? body.required_artifact_roles : undefined,
      idempotency_key: idempotencyKey,
    });

    // F-05: API commits durable receipt (202) and wakes standalone Coordinator Daemon (:4790);
    // only falls back to in-process dispatch if daemon is offline or wait_dispatch=true is explicitly requested.
    if (!created.replayed && body.dispatch !== false) {
      if (body.wait_dispatch === true) {
        await coordinator.dispatchRun(created.run.id, created.command.id, created.fencing_token);
      } else {
        void pokeCoordinatorDaemon().then((poked) => {
          if (!poked) {
            return coordinator.dispatchRun(created.run.id, created.command.id, created.fencing_token).catch(() => {});
          }
        });
      }
    }

    const latestRun = coordinator.store.getRun(created.run.id) || created.run;
    const latestCmd = coordinator.store.getCommand(created.command.id) || created.command;

    return NextResponse.json(
      {
        ok: true,
        correlation_id: correlationId,
        replayed: created.replayed,
        run: latestRun,
        legacy_view: toLegacyCompatibleRunView(latestRun),
        command: latestCmd,
      },
      {
        status: created.replayed ? 200 : 202,
        headers: { "X-Correlation-Id": correlationId },
      }
    );
  } catch (err) {
    return handleRuntimeApiError(err, correlationId);
  }
}
