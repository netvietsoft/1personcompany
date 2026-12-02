import { NextResponse } from "next/server";
import { checkChairmanPin, getSystemControlState } from "@/lib/corp-service";
import {
  executeAgentTaskNow,
  getQueuedOrPendingTasksForAssignment,
  triggerTaskExecutionAsync,
} from "@/lib/agent-runner-service";
import { ceoCascadeAssignmentToAgents, getDepartmentTasks, type AgentTask } from "@/lib/work-service";
import { getCompanyConfig } from "@/lib/corp-service";
import { getRuntimeCoordinator } from "@/lib/runtime/coordinator";
import { authenticateRuntimeRequest } from "@/lib/runtime/policy";
import { toLegacyCompatibleRunView } from "@/lib/runtime/state-machine";
import { RuntimeApiError } from "@/lib/runtime/contracts";

export const dynamic = "force-dynamic";

function findBusinessTaskById(taskId: string): { task: AgentTask; department: any } | null {
  const cfg = getCompanyConfig();
  for (const d of cfg.departments_registry || []) {
    const view = getDepartmentTasks(d.id);
    const t = view.tasks.find((x: AgentTask) => x.task_id === taskId);
    if (t) return { task: t, department: d };
  }
  return null;
}

async function assertRequestedRuntimeServed(runtime: string): Promise<void> {
  if (runtime !== "paseo") return;
  const coordUrl = process.env.NEXTAI_COORDINATOR_URL || "http://127.0.0.1:4790";
  let supported: string[] = [];
  try {
    const res = await fetch(`${coordUrl}/ready`, { signal: AbortSignal.timeout(1200) });
    const data = await res.json().catch(() => null);
    if (Array.isArray(data?.supported_backends)) {
      supported = data.supported_backends.map((x: unknown) => String(x).toLowerCase());
    }
  } catch {
    if (process.env.NEXTAI_ENABLE_PASEO_WORKER === "1" || process.env.NEXTAI_PASEO_URL) {
      supported = ["native", "paseo"];
    }
  }
  if (!supported.includes("paseo")) {
    throw new RuntimeApiError(
      422,
      "UNSUPPORTED_CAPABILITY",
      "Backend 'paseo' chưa có worker consumer hoạt động trên Runtime Coordinator. Từ chối xếp hàng QUEUED mồ côi."
    );
  }
}

async function dispatchBusinessTaskViaRuntimeV2(request: Request, taskId: string, body: Record<string, any>) {
  const located = findBusinessTaskById(taskId);
  if (!located) {
    return NextResponse.json({ ok: false, error: `Không tìm thấy đầu việc '${taskId}' trong hệ thống.` }, { status: 404 });
  }
  const { task } = located;
  const principal = authenticateRuntimeRequest(request.headers, "runtime:run", {
    departmentId: task.department_id,
    isMutation: true,
  });
  const requestedRuntime = String(body.runtime || "native").trim().toLowerCase();
  await assertRequestedRuntimeServed(requestedRuntime);
  const coordinator = getRuntimeCoordinator();
  const idemKey =
    (request.headers.get("idempotency-key") || "").trim() ||
    String(body.idempotency_key || "").trim() ||
    `work-run:${task.task_id}:${Date.now()}`;
  const created = coordinator.submitRun(principal, {
    task_id: task.task_id,
    task_revision: Number((task as any).task_revision || 1),
    runtime: requestedRuntime as any,
    department_id: task.department_id,
    employee_id: task.employee_code || task.agent_id,
    permission_mode: body.permission_mode || "read-only",
    workspace_id: body.workspace_id ?? null,
    prompt: `${task.title}\n${task.description || ""}`.trim(),
    deadline: task.deadline || null,
    required_checks: Array.isArray(body.required_checks) ? body.required_checks : undefined,
    idempotency_key: idemKey,
  });

  const coordUrl = process.env.NEXTAI_COORDINATOR_URL || "http://127.0.0.1:4790";
  if (!created.replayed && body.dispatch !== false) {
    void fetch(`${coordUrl}/dispatch-once`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      signal: AbortSignal.timeout(1200),
    }).catch(() => {});
  }

  return NextResponse.json(
    {
      ok: true,
      mode: "MANAGED_V2",
      replayed: created.replayed,
      task_id: task.task_id,
      run: created.run,
      legacy_view: toLegacyCompatibleRunView(created.run),
      command: created.command,
      message: `Đã đưa đầu việc ${task.task_id} vào hàng đợi bền vững Runtime Coordinator v2 (${created.run.id}).`,
    },
    { status: created.replayed ? 200 : 202 }
  );
}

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
    const useManagedV2 =
      body.execution_engine === "managed_v2" ||
      body.managed_v2 === true ||
      process.env.NEXTAI_WORK_USE_RUNTIME_V2 === "1";

    if (taskId) {
      if (useManagedV2) {
        return await dispatchBusinessTaskViaRuntimeV2(request, taskId, body);
      }
      if (runAsync) {
        triggerTaskExecutionAsync(taskId);
        return NextResponse.json({
          ok: true,
          mode: "ASYNC_RUNNING",
          task_id: taskId,
          message: `Đã kích hoạt Agent chạy thực tế cho đầu việc ${taskId} (kết quả sẽ tự cập nhật và lưu báo cáo vào BUSINESS DATA/OUT).`,
        });
      }
      const res = await executeAgentTaskNow(taskId);
      return NextResponse.json(res, { status: res.ok ? 200 : 500 });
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
        return await dispatchBusinessTaskViaRuntimeV2(request, primaryTask.task_id, body);
      }
      if (runAsync) {
        triggerTaskExecutionAsync(primaryTask.task_id);
        return NextResponse.json({
          ok: true,
          mode: "ASYNC_RUNNING",
          assignment_id: assignmentId,
          task_id: primaryTask.task_id,
          message: `Đã khởi chạy Agent ${primaryTask.agent_display_name} (${primaryTask.task_id}) thực thi ${assignmentId}.`,
        });
      }
      const res = await executeAgentTaskNow(primaryTask.task_id);
      return NextResponse.json(res, { status: res.ok ? 200 : 500 });
    }

    return NextResponse.json({ ok: false, error: "Cần truyền task_id hoặc assignment_id." }, { status: 400 });
  } catch (err: any) {
    return NextResponse.json({ ok: false, error: err?.message || "Lỗi khởi chạy Agent" }, { status: err?.httpStatus || 400 });
  }
}
