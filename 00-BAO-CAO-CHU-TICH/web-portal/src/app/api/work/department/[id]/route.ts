import crypto from "crypto";
import { NextResponse } from "next/server";
import { checkChairmanPin, getSystemControlState } from "@/lib/corp-service";
import { RuntimeApiError } from "@/lib/runtime/contracts";
import { createDepartmentAgentTask, getDepartmentTasks } from "@/lib/work-service";
import { triggerTaskExecutionAsync } from "@/lib/agent-runner-service";
import {
  assertRequestedRuntimeServed,
  buildScopedChildHeaders,
  computeWorkRequestHash,
  dispatchManagedBusinessTask,
  extractWorkIdempotencyKey,
  findBusinessTaskById,
  shouldUseManagedV2,
  waitForInProgressWorkIdempotency,
} from "@/lib/runtime/work-dispatch";
import { getRuntimeStore } from "@/lib/runtime/store";
import { getDepartmentEmployeeReports } from "@/lib/chairman-reports-service";

export const dynamic = "force-dynamic";

export async function GET(_req: Request, context: { params: Promise<{ id: string }> }) {
  try {
    const { id } = await context.params;
    const data = getDepartmentTasks(id);
    let employee_reports: any = null;
    try {
      employee_reports = getDepartmentEmployeeReports(id);
    } catch {}
    return NextResponse.json({ ok: true, ...data, employee_reports });
  } catch (err) {
    return NextResponse.json({ ok: false, error: err instanceof Error ? err.message : String(err) }, { status: 404 });
  }
}

export async function POST(req: Request, context: { params: Promise<{ id: string }> }) {
  const auth = checkChairmanPin(req.headers);
  if (!auth.ok) return NextResponse.json({ ok: false, error: auth.error }, { status: 401 });
  // MED-05: Route-level Emergency Stop guard returning HTTP 423 consistently!
  const sysCtrl = getSystemControlState();
  if (sysCtrl.emergency_stop) {
    return NextResponse.json({ ok: false, code: "EMERGENCY_STOP_ACTIVE", error: `Hệ thống đang Dừng khẩn: ${sysCtrl.reason}` }, { status: 423 });
  }

  let idemScope = "";
  let idemKey = "";
  const idemOwnerId = `req-${crypto.randomUUID()}`;
  let ownsIdemSlot = false;
  let partialState: Record<string, any> = {};
  const store = getRuntimeStore();

  try {
    const { id } = await context.params;
    const body = await req.json();
    if (!body.agent_id || !body.title || !String(body.title).trim()) {
      return NextResponse.json({ ok: false, error: "Vui lòng chọn Agent phụ trách và nhập tên công việc." }, { status: 400 });
    }

    const useManagedV2 = shouldUseManagedV2({
      execution_engine: body.execution_engine,
      managed_v2: body.managed_v2,
    });

    // MED-01: Pre-flight check requested runtime BEFORE reserving/creating tasks so unsupported runtimes never leave orphan tasks!
    if (body.auto_run !== false && useManagedV2) {
      await assertRequestedRuntimeServed(body.runtime);
    }

    // v2.4 Finding #1 (CRIT-01 & CRIT-02): Reserve Idempotency-Key in ACID SQLite with exclusive owner_id + lease BEFORE creating any task!
    idemKey = extractWorkIdempotencyKey(req.headers, body);
    idemScope = `work:dept:${id}`;
    const requestHash = computeWorkRequestHash({
      department_id: id,
      agent_id: String(body.agent_id),
      ceo_assignment_id: body.ceo_assignment_id || null,
      title: String(body.title).trim(),
      description: String(body.description || "").trim(),
      task_type: body.task_type === "DAILY_RECURRING" ? "DAILY_RECURRING" : "ONE_TIME",
      schedule_label: body.schedule_label || "",
      priority: body.priority || "",
      deadline: body.deadline || "",
      task_kind: body.task_kind || "",
      required_checks: Array.isArray(body.required_checks) ? body.required_checks : null,
      required_artifact_roles: Array.isArray(body.required_artifact_roles) ? body.required_artifact_roles : null,
      criteria_version: body.criteria_version ? Number(body.criteria_version) : null,
      auto_run: body.auto_run !== false,
      execution_engine: useManagedV2 ? "managed_v2" : "legacy",
      runtime: String(body.runtime || "native").trim().toLowerCase(),
      permission_mode: body.permission_mode || "read-only",
      workspace_id: body.workspace_id ?? null,
    });

    if (idemKey) {
      const reserved = store.reserveWorkIdempotency(idemScope, idemKey, requestHash, idemOwnerId);
      if (reserved.status === "REPLAY") {
        return NextResponse.json({ ...reserved.response, replayed: true }, { status: reserved.http_status || 200 });
      }
      if (reserved.status === "ACQUIRED") {
        ownsIdemSlot = true;
      } else if (reserved.status === "IN_PROGRESS") {
        const waited = await waitForInProgressWorkIdempotency(store, idemScope, idemKey, idemOwnerId);
        if (waited.status === "REPLAY") {
          return NextResponse.json({ ...waited.response, replayed: true }, { status: waited.http_status || 200 });
        }
        ownsIdemSlot = true;
        partialState = waited.partial_state || {};
      }
    }

    // Reuse previously created task if resuming an interrupted request; NEVER create a 2nd duplicate task!
    let task: any = null;
    if (partialState.task_id) {
      task = findBusinessTaskById(String(partialState.task_id))?.task || partialState.task || null;
    }
    if (!task) {
      task = await createDepartmentAgentTask({
        department_id: id,
        agent_id: String(body.agent_id),
        ceo_assignment_id: body.ceo_assignment_id || null,
        title: String(body.title),
        description: String(body.description || ""),
        task_type: body.task_type === "DAILY_RECURRING" ? "DAILY_RECURRING" : "ONE_TIME",
        schedule_label: body.schedule_label,
        priority: body.priority,
        deadline: body.deadline,
        task_kind: body.task_kind,
        required_checks: Array.isArray(body.required_checks) ? body.required_checks : undefined,
        required_artifact_roles: Array.isArray(body.required_artifact_roles) ? body.required_artifact_roles : undefined,
        criteria_version: body.criteria_version ? Number(body.criteria_version) : undefined,
        source_idempotency_key: idemKey ? `${idemScope}:${idemKey}` : undefined,
      });
      if (idemKey && ownsIdemSlot) {
        partialState = { task_id: task.task_id, task };
        store.updateWorkIdempotencyPartial(idemScope, idemKey, partialState, idemOwnerId);
      }
    }

    let managedRunId: string | undefined;
    let managedRun: any = undefined;
    if (body.auto_run !== false) {
      if (useManagedV2) {
        const childKey = idemKey ? `${idemKey}:dept:${id}:task:${task.task_id}` : undefined;
        const childHeaders = buildScopedChildHeaders(req.headers, childKey);
        const d = await dispatchManagedBusinessTask({
          taskId: task.task_id,
          headers: childHeaders,
          runtime: body.runtime,
          permissionMode: body.permission_mode,
          workspaceId: body.workspace_id ?? null,
          idempotencyKey: childKey,
          dispatchNow: body.dispatch !== false,
        });
        task.run_id = d.run_id;
        managedRunId = d.run_id;
        managedRun = d.run;
      } else {
        triggerTaskExecutionAsync(task.task_id, { allowLegacyExplicit: true });
      }
    }

    const responsePayload = {
      ok: true,
      task,
      execution_engine: useManagedV2 ? "managed_v2" : "legacy",
      run_id: managedRunId,
      run: managedRun,
      auto_execution_started: body.auto_run !== false,
      replayed: false,
    };

    if (idemKey && ownsIdemSlot) {
      store.completeWorkIdempotency(idemScope, idemKey, responsePayload, 200, idemOwnerId);
    }

    return NextResponse.json(responsePayload);
  } catch (err) {
    // CRIT-01: ONLY the owning invocation (`ownsIdemSlot === true`) may touch/release its idempotency slot!
    if (idemKey && idemScope && ownsIdemSlot) {
      if (partialState && Object.keys(partialState).length > 0) {
        try {
          store.updateWorkIdempotencyPartial(
            idemScope,
            idemKey,
            {
              ...partialState,
              interrupted: true,
              last_error: err instanceof Error ? err.message : String(err),
            },
            idemOwnerId
          );
        } catch {}
      } else {
        try {
          store.releaseWorkIdempotencyIfEmpty(idemScope, idemKey, idemOwnerId);
        } catch {}
      }
    }
    if (err instanceof RuntimeApiError) {
      return NextResponse.json(
        { ok: false, code: err.code, retryable: err.retryable, error: err.message },
        { status: err.httpStatus }
      );
    }
    return NextResponse.json({ ok: false, error: err instanceof Error ? err.message : String(err) }, { status: 400 });
  }
}
