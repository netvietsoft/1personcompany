import { NextResponse } from "next/server";
import { checkChairmanPin } from "@/lib/corp-service";
import { createDepartmentAgentTask, getDepartmentTasks } from "@/lib/work-service";
import { triggerTaskExecutionAsync } from "@/lib/agent-runner-service";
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
    });
    if (body.auto_run !== false) {
      triggerTaskExecutionAsync(task.task_id);
    }
    return NextResponse.json({ ok: true, task, auto_execution_started: body.auto_run !== false });
  } catch (err) {
    return NextResponse.json({ ok: false, error: err instanceof Error ? err.message : String(err) }, { status: 400 });
  }
}
