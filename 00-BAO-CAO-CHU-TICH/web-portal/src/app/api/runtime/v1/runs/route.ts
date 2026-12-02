import { NextRequest, NextResponse } from "next/server";
import { getRuntimeCoordinator } from "@/lib/runtime/coordinator";
import {
  getCorrelationId,
  getIdempotencyKey,
  handleRuntimeApiError,
  parseJsonBody,
} from "@/lib/runtime/http-helpers";
import { authenticateRuntimeRequest } from "@/lib/runtime/policy";
import { toLegacyCompatibleRunView } from "@/lib/runtime/state-machine";

export const dynamic = "force-dynamic";

export async function GET(req: NextRequest) {
  const correlationId = getCorrelationId(req);
  try {
    authenticateRuntimeRequest(req.headers, "runtime:read");
    const coordinator = getRuntimeCoordinator();
    const sp = req.nextUrl.searchParams;
    const runs = coordinator.store.listRuns({
      task_id: sp.get("task_id") || undefined,
      state: sp.get("state") || undefined,
      department_id: sp.get("department_id") || undefined,
      parent_run_id: sp.get("parent_run_id") || undefined,
      limit: sp.get("limit") ? Number(sp.get("limit")) : 50,
    });
    const metrics = coordinator.store.getDashboardMetrics();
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

    const created = coordinator.submitRun(principal, {
      task_id: String(body.task_id || ""),
      task_revision: Number(body.task_revision || 1),
      runtime: (body.runtime || "native") as any,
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
      idempotency_key: idempotencyKey,
    });

    // Optional async dispatch trigger (non-blocking 202 semantics; set dispatch=false to keep QUEUED)
    if (!created.replayed && body.dispatch !== false) {
      if (body.wait_dispatch === true) {
        await coordinator.dispatchRun(created.run.id, created.command.id, created.fencing_token);
      } else {
        void coordinator.dispatchRun(created.run.id, created.command.id, created.fencing_token).catch(() => {});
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
