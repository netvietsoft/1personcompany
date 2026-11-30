import { NextResponse } from "next/server";
import { checkChairmanPin, getSystemControlState } from "@/lib/corp-service";
import {
  executeAgentTaskNow,
  getQueuedOrPendingTasksForAssignment,
  triggerTaskExecutionAsync,
} from "@/lib/agent-runner-service";
import { ceoCascadeAssignmentToAgents } from "@/lib/work-service";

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

    if (taskId) {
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
      // Execute the primary lead task (avoid duplicating identical report twice)
      const primaryTask = tasks[0];
      if (!primaryTask) {
        return NextResponse.json({ ok: false, error: "Không có đầu việc chờ chạy cho lệnh CEO này." }, { status: 400 });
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
    return NextResponse.json({ ok: false, error: err?.message || "Lỗi khởi chạy Agent" }, { status: 400 });
  }
}
