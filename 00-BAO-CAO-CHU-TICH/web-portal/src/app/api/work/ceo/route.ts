import { NextResponse } from "next/server";
import { checkChairmanPin, getSystemControlState } from "@/lib/corp-service";
import { getModelRoutingConfig } from "@/lib/autonomy-service";
import {
  ceoCascadeAssignmentToAgents,
  createCeoAssignment,
  createChairmanRequest,
  deleteCeoAssignment,
  deleteChairmanRequest,
  getAllIssuesAcrossCorporation,
  getCeoWorkBoard,
  updateCeoAssignment,
  updateChairmanRequest,
} from "@/lib/work-service";
import { triggerTaskExecutionAsync } from "@/lib/agent-runner-service";
import { RuntimeApiError } from "@/lib/runtime/contracts";
import { dispatchManagedBusinessTask, shouldUseManagedV2 } from "@/lib/runtime/work-dispatch";

export const dynamic = "force-dynamic";

export async function GET() {
  try {
    const board = getCeoWorkBoard();
    const allIssues = getAllIssuesAcrossCorporation();
    const routing = await getModelRoutingConfig();
    return NextResponse.json({
      ok: true,
      chairman_requests: board.chairman_requests,
      ceo_assignments: board.ceo_assignments,
      all_issues_summary: board.all_issues_summary,
      all_issues: allIssues,
      ceo_dispatch_policy: routing.ceo_dispatch_policy,
      effective_ceo_brain: routing.effective_ceo_brain,
      healthy_providers: routing.healthy_providers,
    });
  } catch (err) {
    return NextResponse.json({ ok: false, error: err instanceof Error ? err.message : String(err) }, { status: 500 });
  }
}

export async function POST(req: Request) {
  const auth = checkChairmanPin(req.headers);
  if (!auth.ok) return NextResponse.json({ ok: false, error: auth.error }, { status: 401 });
  const sysCtrl = getSystemControlState();
  if (sysCtrl.emergency_stop) {
    return NextResponse.json({ ok: false, error: `Hệ thống đang Dừng khẩn: ${sysCtrl.reason}` }, { status: 423 });
  }

  try {
    const body = await req.json();
    const kind = body.kind || "chairman_request";

    const useManagedV2 = shouldUseManagedV2({
      execution_engine: body.execution_engine,
      managed_v2: body.managed_v2,
    });

    if (kind === "chairman_request") {
      if (!body.title || !String(body.title).trim()) {
        return NextResponse.json({ ok: false, error: "Vui lòng nhập tiêu đề yêu cầu của Chủ tịch." }, { status: 400 });
      }
      const created = await createChairmanRequest({
        title: String(body.title),
        description: String(body.description || ""),
        priority: body.priority,
        deadline: body.deadline,
        auto_assign_departments: Array.isArray(body.auto_assign_departments) ? body.auto_assign_departments : [],
        auto_cascade_to_agents: body.auto_cascade_to_agents,
      });
      // Dispatch through unified Managed Runtime Coordinator v2 by default (Priority 1)!
      let startedCount = 0;
      const runIds: string[] = [];
      if (body.auto_run !== false) {
        for (const dt of created.agent_tasks_dispatched || []) {
          if (dt.execution_stage !== "BLOCKED_CAPABILITY") {
            if (useManagedV2) {
              const d = await dispatchManagedBusinessTask({
                taskId: dt.task_id,
                headers: req.headers,
                runtime: body.runtime,
                permissionMode: body.permission_mode,
              });
              dt.run_id = d.run_id;
              runIds.push(d.run_id);
            } else {
              triggerTaskExecutionAsync(dt.task_id, { allowLegacyExplicit: true });
            }
            startedCount += 1;
          }
        }
      }
      return NextResponse.json({
        ok: true,
        ...created,
        execution_engine: useManagedV2 ? "managed_v2" : "legacy",
        run_ids: runIds,
        auto_execution_started: startedCount,
      });
    }

    if (kind === "ceo_assignment") {
      if (!body.department_id || !body.title || !String(body.title).trim()) {
        return NextResponse.json({ ok: false, error: "Thiếu phòng ban nhận việc hoặc tiêu đề đầu việc." }, { status: 400 });
      }
      const created = await createCeoAssignment({
        chairman_request_id: body.chairman_request_id || null,
        department_id: String(body.department_id),
        title: String(body.title),
        description: String(body.description || ""),
        priority: body.priority,
        deadline: body.deadline,
      });
      let startedTaskId = "";
      let startedRunId = "";
      const runIds: string[] = [];
      if (body.auto_run !== false) {
        const cascaded = await ceoCascadeAssignmentToAgents(created.assignment_id);
        for (const t of cascaded.tasks_created || []) {
          if (!startedTaskId) startedTaskId = t.task_id;
          if (useManagedV2) {
            const d = await dispatchManagedBusinessTask({
              taskId: t.task_id,
              headers: req.headers,
              runtime: body.runtime,
              permissionMode: body.permission_mode,
            });
            t.run_id = d.run_id;
            if (!startedRunId) startedRunId = d.run_id;
            runIds.push(d.run_id);
          } else {
            triggerTaskExecutionAsync(t.task_id, { allowLegacyExplicit: true });
          }
        }
      }
      return NextResponse.json({
        ok: true,
        assignment: created,
        execution_engine: useManagedV2 ? "managed_v2" : "legacy",
        auto_started_task_id: startedTaskId,
        run_id: startedRunId || undefined,
        run_ids: runIds,
      });
    }

    if (kind === "ceo_cascade_to_agents") {
      if (!body.assignment_id) {
        return NextResponse.json({ ok: false, error: "Thiếu assignment_id." }, { status: 400 });
      }
      const cascaded = await ceoCascadeAssignmentToAgents(String(body.assignment_id));
      let runId = "";
      const runIds: string[] = [];
      if (body.auto_run !== false) {
        for (const t of cascaded.tasks_created || []) {
          if (useManagedV2) {
            const d = await dispatchManagedBusinessTask({
              taskId: t.task_id,
              headers: req.headers,
              runtime: body.runtime,
              permissionMode: body.permission_mode,
            });
            t.run_id = d.run_id;
            if (!runId) runId = d.run_id;
            runIds.push(d.run_id);
          } else {
            triggerTaskExecutionAsync(t.task_id, { allowLegacyExplicit: true });
          }
        }
      }
      return NextResponse.json({
        ok: true,
        ...cascaded,
        execution_engine: useManagedV2 ? "managed_v2" : "legacy",
        run_id: runId || undefined,
        run_ids: runIds,
        auto_execution_started: body.auto_run !== false ? (cascaded.tasks_created || []).length : 0,
      });
    }

    return NextResponse.json({ ok: false, error: `Loại yêu cầu '${kind}' không hợp lệ.` }, { status: 400 });
  } catch (err) {
    if (err instanceof RuntimeApiError) {
      return NextResponse.json({ ok: false, code: err.code, error: err.message }, { status: err.httpStatus });
    }
    return NextResponse.json({ ok: false, error: err instanceof Error ? err.message : String(err) }, { status: 400 });
  }
}

export async function PATCH(req: Request) {
  const auth = checkChairmanPin(req.headers);
  if (!auth.ok) return NextResponse.json({ ok: false, error: auth.error }, { status: 401 });
  const sysCtrl = getSystemControlState();
  if (sysCtrl.emergency_stop) {
    return NextResponse.json({ ok: false, error: `Hệ thống đang Dừng khẩn: ${sysCtrl.reason}` }, { status: 423 });
  }

  try {
    const body = await req.json();
    const kind = body.kind || "ceo_assignment";

    if (kind === "chairman_request") {
      if (!body.request_id) {
        return NextResponse.json({ ok: false, error: "Thiếu request_id." }, { status: 400 });
      }
      const updated = await updateChairmanRequest(String(body.request_id), {
        title: body.title,
        description: body.description,
        priority: body.priority,
        deadline: body.deadline,
        status: body.status,
        progress_pct: body.progress_pct,
      });
      return NextResponse.json({ ok: true, request: updated });
    }

    if (!body.assignment_id) {
      return NextResponse.json({ ok: false, error: "Thiếu assignment_id." }, { status: 400 });
    }
    const updated = await updateCeoAssignment(String(body.assignment_id), {
      title: body.title,
      description: body.description,
      department_id: body.department_id,
      priority: body.priority,
      progress_pct: body.progress_pct,
      status: body.status,
      deadline: body.deadline,
      escalation_note: body.escalation_note,
    });
    return NextResponse.json({ ok: true, assignment: updated });
  } catch (err) {
    return NextResponse.json({ ok: false, error: err instanceof Error ? err.message : String(err) }, { status: 400 });
  }
}

export async function DELETE(req: Request) {
  const auth = checkChairmanPin(req.headers);
  if (!auth.ok) return NextResponse.json({ ok: false, error: auth.error }, { status: 401 });
  const sysCtrl = getSystemControlState();
  if (sysCtrl.emergency_stop) {
    return NextResponse.json({ ok: false, error: `Hệ thống đang Dừng khẩn: ${sysCtrl.reason}` }, { status: 423 });
  }

  try {
    const url = new URL(req.url);
    let body: any = {};
    try {
      body = await req.json();
    } catch {
      body = {};
    }
    const kind = body.kind || url.searchParams.get("kind") || "ceo_assignment";
    const cascade = body.cascade !== false && url.searchParams.get("cascade") !== "false";

    if (kind === "chairman_request") {
      const requestId = String(body.request_id || url.searchParams.get("request_id") || url.searchParams.get("id") || "").trim();
      if (!requestId) {
        return NextResponse.json({ ok: false, error: "Thiếu request_id cần xóa." }, { status: 400 });
      }
      const deleted = await deleteChairmanRequest(requestId, cascade);
      return NextResponse.json({ ok: true, ...deleted });
    }

    if (kind === "ceo_assignment") {
      const assignmentId = String(body.assignment_id || url.searchParams.get("assignment_id") || url.searchParams.get("id") || "").trim();
      if (!assignmentId) {
        return NextResponse.json({ ok: false, error: "Thiếu assignment_id cần xóa." }, { status: 400 });
      }
      const deleted = await deleteCeoAssignment(assignmentId, cascade);
      return NextResponse.json({ ok: true, ...deleted });
    }

    return NextResponse.json({ ok: false, error: `Loại xóa '${kind}' không hợp lệ.` }, { status: 400 });
  } catch (err) {
    return NextResponse.json({ ok: false, error: err instanceof Error ? err.message : String(err) }, { status: 400 });
  }
}
