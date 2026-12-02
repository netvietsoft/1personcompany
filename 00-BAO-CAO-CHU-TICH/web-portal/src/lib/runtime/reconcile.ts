/**
 * NextAI Runtime Reconciler (Sections 7.2, 7.3, AC-03, AC-04, AC-09)
 * - Recovers runs whose create/send response was lost without blindly creating duplicates
 * - Attaches exact 1 correlation match; keeps RECONCILING if ambiguous (>1) or unprovable (0)
 * - Syncs cursor history + detects epoch replacement / rewind safely
 */

import type { AgentRuntimeAdapter, RuntimeRunRecord, SessionRef } from "./contracts";
import { drainRuntimeOutbox } from "./event-projector";
import type { RuntimeStore } from "./store";

export interface ReconcileResult {
  run_id: string;
  action: "ATTACHED" | "UPDATED" | "KEPT_RECONCILING" | "AMBIGUOUS_CONFLICT" | "NOOP";
  run: RuntimeRunRecord;
  candidates?: string[];
  detail: string;
}

export async function reconcileRunWithBackend(params: {
  store: RuntimeStore;
  adapter: AgentRuntimeAdapter;
  runId: string;
  observerOwner?: string;
  fencingToken?: number;
  sourceEpoch?: number;
  checkEpochOnSucceeded?: boolean;
}): Promise<ReconcileResult> {
  const { store, adapter, runId, observerOwner = "coordinator:reconcile", fencingToken } = params;
  const run = store.getRun(runId);
  if (!run) {
    throw new Error(`Run '${runId}' not found for reconciliation.`);
  }
  const existingSession = run.session_id ? store.getSession(run.session_id) : null;
  const prevObsCheck = existingSession ? store.getObservation(existingSession.id) : null;
  const epochAdvanceRequested =
    params.sourceEpoch !== undefined &&
    prevObsCheck !== null &&
    params.sourceEpoch > prevObsCheck.source_epoch;

  if (
    run.run_state === "FAILED" ||
    run.run_state === "CANCELLED" ||
    (run.run_state === "SUCCEEDED" && !epochAdvanceRequested && !params.checkEpochOnSucceeded)
  ) {
    return { run_id: runId, action: "NOOP", run, detail: `Run đã ở trạng thái cuối ${run.run_state}.` };
  }

  let session = run.session_id ? store.getSession(run.session_id) : null;

  // Case 1: Session missing (lost response after createSession) -> findSessions via correlation!
  if (!session) {
    const matches = await adapter.findSessions({ run_id: run.id, task_id: run.task_id });
    if (matches.length === 1) {
      const m = matches[0];
      const attached = store.upsertSession({
        host_id: run.host_id,
        external_agent_id: m.external_agent_id,
        employee_id: run.employee_id,
        department_id: run.department_id,
        workspace_id: run.workspace_id,
        provider: String(run.policy_snapshot?.provider || ""),
        model: String(run.policy_snapshot?.model || ""),
      });
      const updatedRun = store.transitionRun(run.id, {
        run_state: m.state === "COMPLETED" ? "SUCCEEDED" : m.state === "FAILED" ? "FAILED" : m.state === "CANCELLED" ? "CANCELLED" : "RUNNING",
        acceptance_state: m.state === "COMPLETED" ? "PENDING" : undefined,
        observation_state: "FRESH",
        session_id: attached.id,
        external_turn_id: m.external_turn_id || run.external_turn_id,
        fencing_token: fencingToken,
        event_type: "RECONCILE_ATTACHED",
        event_payload: { external_agent_id: m.external_agent_id, observed_state: m.state },
      });
      return {
        run_id: runId,
        action: "ATTACHED",
        run: updatedRun,
        detail: `Đã gắn lại đúng 1 phiên backend '${m.external_agent_id}' qua correlation label (không tạo trùng).`,
      };
    }

    if (matches.length > 1) {
      const candidateIds = matches.map((m) => m.external_agent_id);
      const updatedRun = store.transitionRun(run.id, {
        run_state: "RECONCILING",
        observation_state: "STALE",
        fencing_token: fencingToken,
        event_type: "RECONCILE_AMBIGUOUS_SESSIONS",
        event_payload: { candidates: candidateIds },
      });
      return {
        run_id: runId,
        action: "AMBIGUOUS_CONFLICT",
        run: updatedRun,
        candidates: candidateIds,
        detail: `Phát hiện ${candidateIds.length} phiên trùng khớp (${candidateIds.join(", ")}) — giữ RECONCILING chờ người có quyền xử lý, không chọn tùy ý.`,
      };
    }

    // 0 matches does NOT prove session was never created -> keep RECONCILING, NEVER blind duplicate fallback!
    const keptRun = store.transitionRun(run.id, {
      run_state: "RECONCILING",
      observation_state: "STALE",
      fencing_token: fencingToken,
      event_type: "RECONCILE_UNPROVEN_STATE",
      event_payload: { reason: "Backend trả 0 phiên khi đối soát — giữ RECONCILING để tránh tạo trùng." },
    });
    return {
      run_id: runId,
      action: "KEPT_RECONCILING",
      run: keptRun,
      detail: "Chưa tìm thấy phiên xác nhận — giữ RECONCILING, tuyệt đối không fallback tạo trùng.",
    };
  }

  // Case 2: Known session -> inspect + readHistory cursor catch-up!
  const ref: SessionRef = {
    host_id: run.host_id,
    session_id: session.id,
    external_agent_id: session.external_agent_id,
    external_turn_id: run.external_turn_id,
  };

  const prevObs = store.getObservation(session.id);
  const effectiveEpoch = params.sourceEpoch ?? prevObs?.source_epoch ?? 1;
  const prevCursor = prevObs?.last_cursor || undefined;

  const snap = await adapter.inspectSession(ref);
  const hist = await adapter.readHistory(ref, prevCursor);
  const nextSourceSeq =
    effectiveEpoch > (prevObs?.source_epoch ?? 1)
      ? hist.events.length
      : (prevObs?.source_seq ?? 0) + hist.events.length;
  const nextCursor = hist.next_cursor ?? prevObs?.last_cursor ?? null;

  let epochInvalidated = false;
  if (hist.events.length > 0 || effectiveEpoch > (prevObs?.source_epoch ?? 1) || nextCursor !== (prevObs?.last_cursor ?? null)) {
    const commitRes = store.commitObservationEvents({
      session_id: session.id,
      run_id: run.id,
      observer_owner: observerOwner,
      source_epoch: effectiveEpoch,
      source_seq: nextSourceSeq,
      last_cursor: nextCursor,
      history_complete: hist.history_complete,
      events: hist.events,
    });
    if (commitRes.acceptance_invalidated) {
      epochInvalidated = true;
      drainRuntimeOutbox(store);
    }
  }

  if (run.run_state === "SUCCEEDED") {
    const latestRun = store.getRun(run.id) || run;
    return {
      run_id: runId,
      action: epochInvalidated ? "UPDATED" : "NOOP",
      run: latestRun,
      detail: epochInvalidated
        ? `Timeline epoch thay đổi (${effectiveEpoch}) — đã thu hồi nghiệm thu & chiếu hoàn tác về task nghiệp vụ.`
        : "Đã kiểm tra lịch sử phiên SUCCEEDED — không có thay đổi epoch.",
    };
  }

  if (snap.state === "UNKNOWN") {
    const staleRun = store.transitionRun(run.id, {
      run_state: "RECONCILING",
      observation_state: "DISCONNECTED",
      fencing_token: fencingToken,
      event_type: "OBSERVATION_DISCONNECTED",
      event_payload: { external_agent_id: session.external_agent_id },
    });
    return { run_id: runId, action: "KEPT_RECONCILING", run: staleRun, detail: "Backend không trả trạng thái rõ — giữ RECONCILING." };
  }

  // Note (Section 7.3): Never deduce completion solely from IDLE snapshot when history is incomplete!
  if (snap.state === "IDLE" && !hist.history_complete) {
    const r = store.transitionRun(run.id, {
      run_state: "RECONCILING",
      observation_state: "STALE",
      fencing_token: fencingToken,
      event_type: "IDLE_WITHOUT_COMPLETE_HISTORY",
      event_payload: { note: "Không suy hoàn thành chỉ từ snapshot IDLE khi thiếu lịch sử turn." },
    });
    return { run_id: runId, action: "KEPT_RECONCILING", run: r, detail: "IDLE nhưng thiếu history_complete — giữ RECONCILING." };
  }

  if (snap.state === "COMPLETED") {
    const doneRun = store.transitionRun(run.id, {
      run_state: "SUCCEEDED",
      acceptance_state: "PENDING",
      observation_state: "FRESH",
      fencing_token: fencingToken,
      event_type: "TECHNICAL_SUCCEEDED",
      event_payload: { output_preview: (snap.output_text || "").slice(0, 600) },
    });
    store.releaseSessionClaim(session.id, run.id);
    return { run_id: runId, action: "UPDATED", run: doneRun, detail: "Đã xác nhận hoàn tất kỹ thuật (chờ nghiệm thu artifact)." };
  }

  if (snap.state === "FAILED") {
    const failRun = store.transitionRun(run.id, {
      run_state: "FAILED",
      observation_state: "FRESH",
      error_code: "BACKEND_EXECUTION_FAILED",
      error_message: snap.error || "Backend báo lỗi thực thi.",
      fencing_token: fencingToken,
      event_type: "TECHNICAL_FAILED",
      event_payload: { error: snap.error || "" },
    });
    store.releaseSessionClaim(session.id, run.id);
    store.releaseTaskClaim(run.task_id, run.id);
    return { run_id: runId, action: "UPDATED", run: failRun, detail: "Đã xác nhận thất bại kỹ thuật." };
  }

  if (snap.state === "CANCELLED") {
    const cancRun = store.transitionRun(run.id, {
      run_state: "CANCELLED",
      observation_state: "FRESH",
      fencing_token: fencingToken,
      event_type: "CANCEL_CONFIRMED",
      event_payload: { external_agent_id: session.external_agent_id },
    });
    store.releaseSessionClaim(session.id, run.id);
    store.releaseTaskClaim(run.task_id, run.id);
    return { run_id: runId, action: "UPDATED", run: cancRun, detail: "Đã xác nhận hủy phiên từ backend." };
  }

  const freshRun = store.transitionRun(run.id, {
    run_state: snap.state === "WAITING_PERMISSION" ? "WAITING_PERMISSION" : "RUNNING",
    observation_state: "FRESH",
    fencing_token: fencingToken,
  });
  return { run_id: runId, action: "UPDATED", run: freshRun, detail: `Đã đối soát phiên đang ${freshRun.run_state}.` };
}
