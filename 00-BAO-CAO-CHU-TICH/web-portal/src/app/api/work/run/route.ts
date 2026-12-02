import { NextResponse } from "next/server";
import { checkChairmanPin, getSystemControlState } from "@/lib/corp-service";
import {
  executeAgentTaskNow,
  getQueuedOrPendingTasksForAssignment,
  triggerTaskExecutionAsync,
} from "@/lib/agent-runner-service";
import { ceoCascadeAssignmentToAgents } from "@/lib/work-service";
import { dispatchManagedBusinessTask, shouldUseManagedV2 } from "@/lib/runtime/work-dispatch";

export const dynamic = "force-dynamic";

export async function POST(request: Request) {
  const pin = checkChairmanPin(request.headers);
  if (!pin.ok) return NextResponse.json({ ok: false, error: pin.error }, { status: 401 });
  const sys = getSystemControlState();
  if (sys.emergency_stop) {
    return NextResponse.json({ ok: false, error: `Hệ thống đang Dừng khẩn: ${sys.reason}` }, { status: 423 });
  }

  try {
    const body = await request.json();
    const taskId = String(body.task_id || "").trim();
    const assignmentId = String(body.assignment_id || "").trim();
    const runAsync = body.async !== false;
    const useManagedV2 = shouldUseManagedV2({
      execution_engine: body.execution_engine,
      managed_v2: body.managed_v2,
    });

    if (taskId) {
      if (useManagedV2) {
        const res = await dispatchManagedBusinessTask({
          taskId,
          headers: request.headers,
          runtime: body.runtime,
          permissionMode: body.permission_mode,
          workspaceId: body.workspace_id ?? null,
          requiredChecks: Array.isArray(body.required_checks) ? body.required_checks : undefined,
          requiredArtifactRoles: Array.isArray(body.required_artifact_roles) ? body.required_artifact_roles : undefined,
          idempotencyKey: body.idempotency_key,
          dispatchNow: body.dispatch !== false,
        });
        return NextResponse.json(res, { status: res.replayed ? 200 : 202 });
      }
      if (runAsync) {
        triggerTaskExecutionAsync(taskId, { allowLegacyExplicit: true });
        return NextResponse.json({
          ok: true,
          mode: "ASYNC_RUNNING",
          execution_engine: "legacy",
          task_id: taskId,
          message: `[Legacy Engine] Đã kích hoạt Agent chạy cho đầu việc ${taskId}.`,
        });
      }
      const res = await executeAgentTaskNow(taskId, { allowLegacyExplicit: true });
      return NextResponse.json({ ...res, execution_engine: "legacy" }, { status: res.ok ? 200 : 500 });
    }

    if (assignmentId) {
      let tasks = getQueuedOrPendingTasksForAssignment(assignmentId);
      if (tasks.length === 0) {
        const cascaded = await ceoCascadeAssignmentToAgents(assignmentId);
        tasks = cascaded.tasks_created;
      }
      const primaryTask = tasks[0];
      if (!primaryTask) {
        return NextResponse.json({ ok: false, error: "Không có đầu việc chờ chạy cho lệnh CEO này." }, { status: 400 });
      }
      if (useManagedV2) {
        const res = await dispatchManagedBusinessTask({
          taskId: primaryTask.task_id,
          headers: request.headers,
          runtime: body.runtime,
          permissionMode: body.permission_mode,
          workspaceId: body.workspace_id ?? null,
          requiredChecks: Array.isArray(body.required_checks) ? body.required_checks : undefined,
          requiredArtifactRoles: Array.isArray(body.required_artifact_roles) ? body.required_artifact_roles : undefined,
          idempotencyKey: body.idempotency_key,
          dispatchNow: body.dispatch !== false,
        });
        return NextResponse.json({ ...res, assignment_id: assignmentId }, { status: res.replayed ? 200 : 202 });
      }
      if (runAsync) {
        triggerTaskExecutionAsync(primaryTask.task_id, { allowLegacyExplicit: true });
        return NextResponse.json({
          ok: true,
          mode: "ASYNC_RUNNING",
          execution_engine: "legacy",
          assignment_id: assignmentId,
          task_id: primaryTask.task_id,
          message: `[Legacy Engine] Đã khởi chạy Agent ${primaryTask.agent_display_name} (${primaryTask.task_id}) thực thi ${assignmentId}.`,
        });
      }
      const res = await executeAgentTaskNow(primaryTask.task_id, { allowLegacyExplicit: true });
      return NextResponse.json({ ...res, execution_engine: "legacy" }, { status: res.ok ? 200 : 500 });
    }

    return NextResponse.json({ ok: false, error: "Cần truyền task_id hoặc assignment_id." }, { status: 400 });
  } catch (err: any) {
    return NextResponse.json(
      { ok: false, error: err?.message || "Lỗi khởi chạy Agent", code: err?.code },
      { status: err?.httpStatus || 400 }
    );
  }
}
