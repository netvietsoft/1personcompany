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
import { assertRequestedRuntimeServed } from "@/lib/runtime/work-dispatch";

export const dynamic = "force-dynamic";

function getCoordinatorDaemonUrl(): string {
  return process.env.NEXTAI_COORDINATOR_URL || "http://127.0.0.1:4790";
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
    // Priority 2, CRIT-03 & NEW-MED-03: Unified fail-fast backend verification shared with work-dispatch.ts!
    await assertRequestedRuntimeServed(requestedRuntime);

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

    // F-05 & CRIT-03: API commits durable receipt (202) and wakes standalone Coordinator Daemon (:4790);
    // Paseo NEVER falls back to local CLI in-process!
    if (!created.replayed && body.dispatch !== false) {
      if (requestedRuntime === "paseo") {
        if (body.wait_dispatch === true) {
          await pokeCoordinatorDaemon();
        } else {
          void pokeCoordinatorDaemon();
        }
      } else if (body.wait_dispatch === true) {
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
