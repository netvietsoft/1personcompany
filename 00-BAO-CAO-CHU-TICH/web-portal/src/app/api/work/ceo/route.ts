import crypto from "crypto";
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
import { getRuntimeStore } from "@/lib/runtime/store";
import {
  assertRequestedRuntimeServed,
  buildScopedChildHeaders,
  computeWorkRequestHash,
  dispatchManagedBusinessTask,
  extractWorkIdempotencyKey,
  shouldUseManagedV2,
  waitForInProgressWorkIdempotency,
} from "@/lib/runtime/work-dispatch";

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

  const store = getRuntimeStore();
  let idemScope = "";
  let idemKey = "";
  const idemOwnerId = `req-${crypto.randomUUID()}`;
  let ownsIdemSlot = false;
  let partialState: Record<string, any> = {};

  try {
    const body = await req.json();
    const kind = body.kind || "chairman_request";

    const useManagedV2 = shouldUseManagedV2({
      execution_engine: body.execution_engine,
      managed_v2: body.managed_v2,
    });

    // MED-01: Pre-flight check requested runtime BEFORE reserving/creating requests/assignments/tasks!
    if (body.auto_run !== false && useManagedV2) {
      await assertRequestedRuntimeServed(body.runtime);
    }

    idemKey = extractWorkIdempotencyKey(req.headers, body);
    idemScope = `work:ceo:${kind}`;

    if (kind === "chairman_request") {
      if (!body.title || !String(body.title).trim()) {
        return NextResponse.json({ ok: false, error: "Vui lòng nhập tiêu đề yêu cầu của Chủ tịch." }, { status: 400 });
      }
      const deptList = Array.isArray(body.auto_assign_departments)
        ? body.auto_assign_departments.map((s: any) => String(s || "").trim()).filter(Boolean)
        : [];
      const requestHash = computeWorkRequestHash({
        kind,
        title: String(body.title).trim(),
        description: String(body.description || "").trim(),
        priority: body.priority || "",
        deadline: body.deadline || "",
        auto_assign_departments: deptList,
        auto_cascade_to_agents: body.auto_cascade_to_agents ?? null,
        auto_run: body.auto_run !== false,
        execution_engine: useManagedV2 ? "managed_v2" : "legacy",
        runtime: String(body.runtime || "native").trim().toLowerCase(),
        permission_mode: body.permission_mode || "read-only",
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

      // Reuse already-created chairman_request & per-department tasks if resuming mid-flight interruption!
      let created: any = partialState.created || null;
      if (!created) {
        created = await createChairmanRequest({
          title: String(body.title),
          description: String(body.description || ""),
          priority: body.priority,
          deadline: body.deadline,
          auto_assign_departments: deptList,
          auto_cascade_to_agents: body.auto_cascade_to_agents,
          source_idempotency_key: idemKey ? `${idemScope}:${idemKey}` : undefined,
        });
        if (idemKey && ownsIdemSlot) {
          partialState = { created, dispatched_by_task: {} };
          store.updateWorkIdempotencyPartial(idemScope, idemKey, partialState, idemOwnerId);
        }
      }

      // v2.4 Finding #1: Each child department gets its OWN deterministic child idempotency key!
      const dispatchedByTask: Record<string, string> = { ...(partialState.dispatched_by_task || {}) };
      let startedCount = 0;
      const runIds: string[] = [];
      if (body.auto_run !== false) {
        for (const dt of created.agent_tasks_dispatched || []) {
          if (dt.execution_stage !== "BLOCKED_CAPABILITY") {
            if (useManagedV2) {
              const childKey = idemKey ? `${idemKey}:dept:${dt.department_id}:task:${dt.task_id}` : undefined;
              const childHeaders = buildScopedChildHeaders(req.headers, childKey);
              const d = await dispatchManagedBusinessTask({
                taskId: dt.task_id,
                headers: childHeaders,
                runtime: body.runtime,
                permissionMode: body.permission_mode,
                idempotencyKey: childKey,
                dispatchNow: body.dispatch !== false,
              });
              dt.run_id = d.run_id;
              dispatchedByTask[dt.task_id] = d.run_id;
              runIds.push(d.run_id);
              if (idemKey && ownsIdemSlot) {
                partialState = { created, dispatched_by_task: dispatchedByTask };
                store.updateWorkIdempotencyPartial(idemScope, idemKey, partialState, idemOwnerId);
              }
            } else {
              triggerTaskExecutionAsync(dt.task_id, { allowLegacyExplicit: true });
            }
            startedCount += 1;
          }
        }
      }

      const responsePayload = {
        ok: true,
        ...created,
        execution_engine: useManagedV2 ? "managed_v2" : "legacy",
        run_ids: runIds,
        dispatched_by_task: dispatchedByTask,
        auto_execution_started: startedCount,
        replayed: false,
      };
      if (idemKey && ownsIdemSlot) {
        store.completeWorkIdempotency(idemScope, idemKey, responsePayload, 200, idemOwnerId);
      }
      return NextResponse.json(responsePayload);
    }

    if (kind === "ceo_assignment") {
      if (!body.department_id || !body.title || !String(body.title).trim()) {
        return NextResponse.json({ ok: false, error: "Thiếu phòng ban nhận việc hoặc tiêu đề đầu việc." }, { status: 400 });
      }
      const requestHash = computeWorkRequestHash({
        kind,
        chairman_request_id: body.chairman_request_id || null,
        department_id: String(body.department_id),
        title: String(body.title).trim(),
        description: String(body.description || "").trim(),
        priority: body.priority || "",
        deadline: body.deadline || "",
        auto_run: body.auto_run !== false,
        execution_engine: useManagedV2 ? "managed_v2" : "legacy",
        runtime: String(body.runtime || "native").trim().toLowerCase(),
        permission_mode: body.permission_mode || "read-only",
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

      let created: any = partialState.created || null;
      if (!created) {
        created = await createCeoAssignment({
          chairman_request_id: body.chairman_request_id || null,
          department_id: String(body.department_id),
          title: String(body.title),
          description: String(body.description || ""),
          priority: body.priority,
          deadline: body.deadline,
          source_idempotency_key: idemKey ? `${idemScope}:${idemKey}` : undefined,
        });
        if (idemKey && ownsIdemSlot) {
          partialState = { created, tasks_created: null };
          store.updateWorkIdempotencyPartial(idemScope, idemKey, partialState, idemOwnerId);
        }
      }

      let startedTaskId = "";
      let startedRunId = "";
      const runIds: string[] = [];
      if (body.auto_run !== false) {
        let tasksCreated: any[] = Array.isArray(partialState.tasks_created) ? partialState.tasks_created : [];
        // MED-01: Check strictly for null/undefined (NOT .length === 0) so legitimately empty cascade isn't re-invoked!
        if (partialState.tasks_created === undefined || partialState.tasks_created === null) {
          const cascaded = await ceoCascadeAssignmentToAgents(created.assignment_id);
          tasksCreated = cascaded.tasks_created || [];
          if (idemKey && ownsIdemSlot) {
            partialState = { created, tasks_created: tasksCreated };
            store.updateWorkIdempotencyPartial(idemScope, idemKey, partialState, idemOwnerId);
          }
        }
        for (const t of tasksCreated) {
          if (!startedTaskId) startedTaskId = t.task_id;
          if (useManagedV2) {
            const childKey = idemKey ? `${idemKey}:dept:${t.department_id}:task:${t.task_id}` : undefined;
            const childHeaders = buildScopedChildHeaders(req.headers, childKey);
            const d = await dispatchManagedBusinessTask({
              taskId: t.task_id,
              headers: childHeaders,
              runtime: body.runtime,
              permissionMode: body.permission_mode,
              idempotencyKey: childKey,
              dispatchNow: body.dispatch !== false,
            });
            t.run_id = d.run_id;
            if (!startedRunId) startedRunId = d.run_id;
            runIds.push(d.run_id);
          } else {
            triggerTaskExecutionAsync(t.task_id, { allowLegacyExplicit: true });
          }
        }
      }
      const responsePayload = {
        ok: true,
        assignment: created,
        execution_engine: useManagedV2 ? "managed_v2" : "legacy",
        auto_started_task_id: startedTaskId,
        run_id: startedRunId || undefined,
        run_ids: runIds,
        replayed: false,
      };
      if (idemKey && ownsIdemSlot) {
        store.completeWorkIdempotency(idemScope, idemKey, responsePayload, 200, idemOwnerId);
      }
      return NextResponse.json(responsePayload);
    }

    if (kind === "ceo_cascade_to_agents") {
      if (!body.assignment_id) {
        return NextResponse.json({ ok: false, error: "Thiếu assignment_id." }, { status: 400 });
      }
      const requestHash = computeWorkRequestHash({
        kind,
        assignment_id: String(body.assignment_id),
        auto_run: body.auto_run !== false,
        execution_engine: useManagedV2 ? "managed_v2" : "legacy",
        runtime: String(body.runtime || "native").trim().toLowerCase(),
        permission_mode: body.permission_mode || "read-only",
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

      let cascaded: any = partialState.cascaded || null;
      if (!cascaded) {
        cascaded = await ceoCascadeAssignmentToAgents(String(body.assignment_id));
        if (idemKey && ownsIdemSlot) {
          partialState = { cascaded };
          store.updateWorkIdempotencyPartial(idemScope, idemKey, partialState, idemOwnerId);
        }
      }

      let runId = "";
      const runIds: string[] = [];
      if (body.auto_run !== false) {
        for (const t of cascaded.tasks_created || []) {
          if (useManagedV2) {
            const childKey = idemKey ? `${idemKey}:dept:${t.department_id}:task:${t.task_id}` : undefined;
            const childHeaders = buildScopedChildHeaders(req.headers, childKey);
            const d = await dispatchManagedBusinessTask({
              taskId: t.task_id,
              headers: childHeaders,
              runtime: body.runtime,
              permissionMode: body.permission_mode,
              idempotencyKey: childKey,
              dispatchNow: body.dispatch !== false,
            });
            t.run_id = d.run_id;
            if (!runId) runId = d.run_id;
            runIds.push(d.run_id);
          } else {
            triggerTaskExecutionAsync(t.task_id, { allowLegacyExplicit: true });
          }
        }
      }
      const responsePayload = {
        ok: true,
        ...cascaded,
        execution_engine: useManagedV2 ? "managed_v2" : "legacy",
        run_id: runId || undefined,
        run_ids: runIds,
        auto_execution_started: body.auto_run !== false ? (cascaded.tasks_created || []).length : 0,
        replayed: false,
      };
      if (idemKey && ownsIdemSlot) {
        store.completeWorkIdempotency(idemScope, idemKey, responsePayload, 200, idemOwnerId);
      }
      return NextResponse.json(responsePayload);
    }

    return NextResponse.json({ ok: false, error: `Loại yêu cầu '${kind}' không hợp lệ.` }, { status: 400 });
  } catch (err) {
    // CRIT-01: ONLY the owning invocation (`ownsIdemSlot === true`) may mutate/release its idempotency slot!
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
