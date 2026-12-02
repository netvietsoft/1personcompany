import { NextResponse } from "next/server";
import { checkChairmanPin, getSystemControlState } from "@/lib/corp-service";
import { RuntimeApiError } from "@/lib/runtime/contracts";
import { createDepartmentAgentTask, getDepartmentTasks } from "@/lib/work-service";
import { triggerTaskExecutionAsync } from "@/lib/agent-runner-service";
import { dispatchManagedBusinessTask, shouldUseManagedV2 } from "@/lib/runtime/work-dispatch";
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

  try {
    const { id } = await context.params;
    const body = await req.json();
    if (!body.agent_id || !body.title || !String(body.title).trim()) {
      return NextResponse.json({ ok: false, error: "Vui lòng chọn Agent phụ trách và nhập tên công việc." }, { status: 400 });
    }
    const task = await createDepartmentAgentTask({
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
    });
    const useManagedV2 = shouldUseManagedV2({
      execution_engine: body.execution_engine,
      managed_v2: body.managed_v2,
    });
    let managedRunId: string | undefined;
    let managedRun: any = undefined;
    if (body.auto_run !== false) {
      if (useManagedV2) {
        const d = await dispatchManagedBusinessTask({
          taskId: task.task_id,
          headers: req.headers,
          runtime: body.runtime,
          permissionMode: body.permission_mode,
          workspaceId: body.workspace_id ?? null,
          idempotencyKey: body.idempotency_key,
          dispatchNow: body.dispatch !== false,
        });
        task.run_id = d.run_id;
        managedRunId = d.run_id;
        managedRun = d.run;
      } else {
        triggerTaskExecutionAsync(task.task_id, { allowLegacyExplicit: true });
      }
    }
    return NextResponse.json({
      ok: true,
      task,
      execution_engine: useManagedV2 ? "managed_v2" : "legacy",
      run_id: managedRunId,
      run: managedRun,
      auto_execution_started: body.auto_run !== false,
    });
  } catch (err) {
    if (err instanceof RuntimeApiError) {
      return NextResponse.json({ ok: false, code: err.code, error: err.message }, { status: err.httpStatus });
    }
    return NextResponse.json({ ok: false, error: err instanceof Error ? err.message : String(err) }, { status: 400 });
  }
}
