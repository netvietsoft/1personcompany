import { NextResponse } from "next/server";
import { checkChairmanPin, getSystemControlState } from "@/lib/corp-service";
import { RuntimeApiError } from "@/lib/runtime/contracts";
import { deleteAgentTask, updateAgentTaskAction } from "@/lib/work-service";

export const dynamic = "force-dynamic";

export async function PATCH(req: Request, context: { params: Promise<{ taskId: string }> }) {
  const auth = checkChairmanPin(req.headers);
  if (!auth.ok) return NextResponse.json({ ok: false, error: auth.error }, { status: 401 });
  const sysCtrl = getSystemControlState();
  if (sysCtrl.emergency_stop) {
    return NextResponse.json({ ok: false, error: `Hệ thống đang Dừng khẩn: ${sysCtrl.reason}` }, { status: 423 });
  }

  try {
    const { taskId } = await context.params;
    const body = await req.json();
    const res = await updateAgentTaskAction(taskId, {
      action_mode: body.action_mode,
      title: body.title,
      description: body.description,
      task_type: body.task_type,
      schedule_label: body.schedule_label,
      priority: body.priority,
      deadline: body.deadline,
      status: body.status,
      progress_pct: body.progress_pct,
      issue_reason: body.issue_reason,
      director_action_note: body.director_action_note,
      new_agent_id: body.new_agent_id,
      escalate_to: body.escalate_to,
      output_artifact_path: body.output_artifact_path,
      output_summary: body.output_summary,
      executed_model: body.executed_model,
      required_checks: Array.isArray(body.required_checks) ? body.required_checks : undefined,
      required_artifact_roles: Array.isArray(body.required_artifact_roles) ? body.required_artifact_roles : undefined,
      criteria_version: body.criteria_version !== undefined ? Number(body.criteria_version) : undefined,
      expected_revision:
        body.expected_revision !== undefined && body.expected_revision !== null
          ? Number(body.expected_revision)
          : undefined,
      expected_record_version:
        body.expected_record_version !== undefined && body.expected_record_version !== null
          ? Number(body.expected_record_version)
          : undefined,
    });
    return NextResponse.json({ ok: true, ...res });
  } catch (err) {
    if (err instanceof RuntimeApiError) {
      return NextResponse.json({ ok: false, code: err.code, error: err.message }, { status: err.httpStatus });
    }
    return NextResponse.json({ ok: false, error: err instanceof Error ? err.message : String(err) }, { status: 400 });
  }
}

export async function DELETE(req: Request, context: { params: Promise<{ taskId: string }> }) {
  const auth = checkChairmanPin(req.headers);
  if (!auth.ok) return NextResponse.json({ ok: false, error: auth.error }, { status: 401 });
  const sysCtrl = getSystemControlState();
  if (sysCtrl.emergency_stop) {
    return NextResponse.json({ ok: false, error: `Hệ thống đang Dừng khẩn: ${sysCtrl.reason}` }, { status: 423 });
  }

  try {
    const { taskId } = await context.params;
    const res = await deleteAgentTask(taskId);
    return NextResponse.json({ ok: true, ...res });
  } catch (err) {
    return NextResponse.json({ ok: false, error: err instanceof Error ? err.message : String(err) }, { status: 400 });
  }
}
