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

/**
 * HIGH-04: Confirms ALL pending CANCEL_RUN commands for a run (never leaves duplicate cancel commands stranded in UNKNOWN!).
 */
function confirmAllPendingCancelCommands(
  store: RuntimeStore,
  runId: string,
  patch: {
    target_session_id?: string | null;
    target_turn_id?: string | null;
    backend_receipt?: Record<string, any> | null;
    result_json: Record<string, any>;
  }
): void {
  const pending = store.listPendingCancelCommandsForRun(runId);
  for (const cmd of pending) {
    store.updateCommand(cmd.id, {
      dispatch_state: "CONFIRMED",
      ...(patch.target_session_id !== undefined ? { target_session_id: patch.target_session_id } : {}),
      ...(patch.target_turn_id !== undefined ? { target_turn_id: patch.target_turn_id } : {}),
      ...(patch.backend_receipt !== undefined ? { backend_receipt: patch.backend_receipt } : {}),
      result_json: patch.result_json,
    });
  }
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

      // Priority 3: If cancel was requested BEFORE session existed, NEVER revert to RUNNING — forward cancel immediately!
      if (run.run_state === "CANCEL_REQUESTED" && !["COMPLETED", "FAILED", "CANCELLED"].includes(m.state)) {
        const refForCancel: SessionRef = {
          host_id: run.host_id,
          session_id: attached.id,
          external_agent_id: m.external_agent_id,
          external_turn_id: m.external_turn_id || run.external_turn_id,
        };
        const pendingCancelCmds = store.listPendingCancelCommandsForRun(run.id);
        const primaryCancelCmd = pendingCancelCmds[0];
        const cancelReceipt = await adapter.cancel({
          run_id: run.id,
          command_id: primaryCancelCmd?.id || `reconcile-cancel:${run.id}`,
          ref: refForCancel,
          reason: String((primaryCancelCmd?.result_json as any)?.reason || "Chuyển tiếp lệnh hủy đã lưu trước khi có session."),
          include_children: Boolean((primaryCancelCmd?.result_json as any)?.include_children),
        });

        if (cancelReceipt.status === "CONFIRMED") {
          const cancelledRun = store.transitionRun(run.id, {
            run_state: "CANCELLED",
            observation_state: "FRESH",
            session_id: attached.id,
            external_turn_id: m.external_turn_id || run.external_turn_id,
            fencing_token: fencingToken,
            event_type: "CANCEL_FORWARDED_AND_CONFIRMED",
            event_payload: { external_agent_id: m.external_agent_id, command_id: primaryCancelCmd?.id || null },
          });
          store.releaseSessionClaim(attached.id, run.id);
          store.releaseTaskClaim(run.task_id, run.id);
          confirmAllPendingCancelCommands(store, run.id, {
            target_session_id: attached.id,
            target_turn_id: m.external_turn_id || run.external_turn_id,
            backend_receipt: cancelReceipt as any,
            result_json: { effect: "CANCELLED_ON_RECONCILE" },
          });
          return {
            run_id: runId,
            action: "UPDATED",
            run: cancelledRun,
            detail: `Đã tìm thấy phiên '${m.external_agent_id}', chuyển tiếp lệnh hủy và xác nhận CANCELLED.`,
          };
        }

        if (cancelReceipt.status === "ALREADY_FINISHED") {
          // HIGH-05: Strict terminal mapping in Case 1 — NEVER coerce UNKNOWN/non-terminal into SUCCEEDED,
          // and NEVER downgrade CANCEL_REQUESTED to RECONCILING!
          const snapAfter = await adapter.inspectSession(refForCancel);
          const realEnd =
            snapAfter.state === "COMPLETED"
              ? "SUCCEEDED"
              : snapAfter.state === "FAILED"
              ? "FAILED"
              : snapAfter.state === "CANCELLED"
              ? "CANCELLED"
              : null;
          if (!realEnd) {
            const unresolved = store.transitionRun(run.id, {
              run_state: "CANCEL_REQUESTED",
              observation_state: "STALE",
              session_id: attached.id,
              external_turn_id: m.external_turn_id || run.external_turn_id,
              fencing_token: fencingToken,
              event_type: "CANCEL_ALREADY_FINISHED_UNVERIFIED",
              event_payload: {
                external_agent_id: m.external_agent_id,
                observed_state: snapAfter.state,
              },
            });
            return {
              run_id: runId,
              action: "KEPT_RECONCILING",
              run: unresolved,
              detail: `Phiên '${m.external_agent_id}' báo ALREADY_FINISHED nhưng trạng thái đối soát là '${snapAfter.state}' — giữ CANCEL_REQUESTED/STALE, không tự suy diễn SUCCEEDED.`,
            };
          }
          const finRun = store.transitionRun(run.id, {
            run_state: realEnd,
            acceptance_state: realEnd === "SUCCEEDED" ? "PENDING" : undefined,
            observation_state: "FRESH",
            session_id: attached.id,
            external_turn_id: m.external_turn_id || run.external_turn_id,
            fencing_token: fencingToken,
            event_type: "CANCEL_ARRIVED_LATE",
            event_payload: { preserved_state: realEnd },
          });
          store.releaseSessionClaim(attached.id, run.id);
          if (realEnd === "FAILED" || realEnd === "CANCELLED") store.releaseTaskClaim(run.task_id, run.id);
          confirmAllPendingCancelCommands(store, run.id, {
            target_session_id: attached.id,
            target_turn_id: m.external_turn_id || run.external_turn_id,
            backend_receipt: cancelReceipt as any,
            result_json: { effect: "ALREADY_FINISHED", actual_state: realEnd },
          });
          return {
            run_id: runId,
            action: "UPDATED",
            run: finRun,
            detail: `Phiên '${m.external_agent_id}' đã hoàn tất trước khi lệnh hủy đến (${realEnd}).`,
          };
        }

        const stillCancelReq = store.transitionRun(run.id, {
          run_state: "CANCEL_REQUESTED",
          observation_state: "STALE",
          session_id: attached.id,
          external_turn_id: m.external_turn_id || run.external_turn_id,
          fencing_token: fencingToken,
          event_type: "CANCEL_FORWARD_PENDING",
          event_payload: { external_agent_id: m.external_agent_id, receipt_status: cancelReceipt.status },
        });
        return {
          run_id: runId,
          action: "ATTACHED",
          run: stillCancelReq,
          detail: `Đã gắn phiên '${m.external_agent_id}' và chuyển tiếp hủy (receipt=${cancelReceipt.status}) — giữ CANCEL_REQUESTED.`,
        };
      }

      const nextState =
        m.state === "COMPLETED"
          ? "SUCCEEDED"
          : m.state === "FAILED"
          ? "FAILED"
          : m.state === "CANCELLED"
          ? "CANCELLED"
          : run.run_state === "CANCEL_REQUESTED"
          ? "CANCEL_REQUESTED"
          : "RUNNING";
      const updatedRun = store.transitionRun(run.id, {
        run_state: nextState,
        acceptance_state: m.state === "COMPLETED" ? "PENDING" : undefined,
        observation_state: "FRESH",
        session_id: attached.id,
        external_turn_id: m.external_turn_id || run.external_turn_id,
        fencing_token: fencingToken,
        event_type: "RECONCILE_ATTACHED",
        event_payload: { external_agent_id: m.external_agent_id, observed_state: m.state },
      });
      if (nextState === "FAILED" || nextState === "CANCELLED") {
        store.releaseSessionClaim(attached.id, run.id);
        store.releaseTaskClaim(run.task_id, run.id);
      }
      if (nextState === "SUCCEEDED" || nextState === "FAILED" || nextState === "CANCELLED") {
        confirmAllPendingCancelCommands(store, run.id, {
          target_session_id: attached.id,
          target_turn_id: m.external_turn_id || run.external_turn_id,
          result_json:
            nextState === "CANCELLED"
              ? { effect: "CANCELLED_ON_RECONCILE" }
              : { effect: "ALREADY_FINISHED", actual_state: nextState },
        });
      }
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

  const pendingCancelCmdsEarly = store.listPendingCancelCommandsForRun(run.id);
  const hasCancelIntent = run.run_state === "CANCEL_REQUESTED" || pendingCancelCmdsEarly.length > 0;

  if (snap.state === "UNKNOWN") {
    const staleRun = store.transitionRun(run.id, {
      run_state: hasCancelIntent ? "CANCEL_REQUESTED" : "RECONCILING",
      observation_state: "DISCONNECTED",
      fencing_token: fencingToken,
      event_type: "OBSERVATION_DISCONNECTED",
      event_payload: { external_agent_id: session.external_agent_id },
    });
    return {
      run_id: runId,
      action: "KEPT_RECONCILING",
      run: staleRun,
      detail: hasCancelIntent
        ? "Backend không trả trạng thái rõ — giữ CANCEL_REQUESTED/DISCONNECTED."
        : "Backend không trả trạng thái rõ — giữ RECONCILING.",
    };
  }

  // Note (Section 7.3): Never deduce completion solely from IDLE snapshot when history is incomplete!
  if (snap.state === "IDLE" && !hist.history_complete) {
    const r = store.transitionRun(run.id, {
      run_state: hasCancelIntent ? "CANCEL_REQUESTED" : "RECONCILING",
      observation_state: "STALE",
      fencing_token: fencingToken,
      event_type: "IDLE_WITHOUT_COMPLETE_HISTORY",
      event_payload: { note: "Không suy hoàn thành chỉ từ snapshot IDLE khi thiếu lịch sử turn." },
    });
    return { run_id: runId, action: "KEPT_RECONCILING", run: r, detail: "IDLE nhưng thiếu history_complete — giữ nguyên trạng thái chờ đối soát." };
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
    confirmAllPendingCancelCommands(store, run.id, {
      target_session_id: session.id,
      target_turn_id: run.external_turn_id,
      result_json: { effect: "ALREADY_FINISHED", actual_state: "SUCCEEDED" },
    });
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
    confirmAllPendingCancelCommands(store, run.id, {
      target_session_id: session.id,
      target_turn_id: run.external_turn_id,
      result_json: { effect: "ALREADY_FINISHED", actual_state: "FAILED" },
    });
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
    confirmAllPendingCancelCommands(store, run.id, {
      target_session_id: session.id,
      target_turn_id: run.external_turn_id,
      result_json: { effect: "CANCELLED_ON_RECONCILE" },
    });
    return { run_id: runId, action: "UPDATED", run: cancRun, detail: "Đã xác nhận hủy phiên từ backend." };
  }

  // Priority 3 & HIGH-05: If run is CANCEL_REQUESTED OR has ANY pending CANCEL_RUN command while backend is active,
  // ALWAYS forward cancel and NEVER resurrect to RUNNING!
  const pendingCancelCmds = store.listPendingCancelCommandsForRun(run.id);
  if ((run.run_state === "CANCEL_REQUESTED" || pendingCancelCmds.length > 0) && !["COMPLETED", "FAILED", "CANCELLED"].includes(snap.state)) {
    const primaryCancelCmd = pendingCancelCmds[0];
    const cancelReceipt = await adapter.cancel({
      run_id: run.id,
      command_id: primaryCancelCmd?.id || `reconcile-cancel:${run.id}`,
      ref,
      reason: String((primaryCancelCmd?.result_json as any)?.reason || "Chuyển tiếp lệnh hủy trong reconcile."),
    });
    if (cancelReceipt.status === "CONFIRMED") {
      const cancRun = store.transitionRun(run.id, {
        run_state: "CANCELLED",
        observation_state: "FRESH",
        fencing_token: fencingToken,
        event_type: "CANCEL_CONFIRMED",
        event_payload: { external_agent_id: session.external_agent_id },
      });
      store.releaseSessionClaim(session.id, run.id);
      store.releaseTaskClaim(run.task_id, run.id);
      confirmAllPendingCancelCommands(store, run.id, {
        target_session_id: session.id,
        target_turn_id: run.external_turn_id,
        backend_receipt: cancelReceipt as any,
        result_json: { effect: "CANCELLED_ON_RECONCILE" },
      });
      return { run_id: runId, action: "UPDATED", run: cancRun, detail: "Đã chuyển tiếp lệnh hủy và xác nhận CANCELLED." };
    }
    if (cancelReceipt.status === "ACCEPTED") {
      const waitCancel = store.transitionRun(run.id, {
        run_state: "CANCEL_REQUESTED",
        observation_state: "FRESH",
        fencing_token: fencingToken,
        event_type: "CANCEL_ACCEPTED_WAITING_EXIT",
        event_payload: {
          external_agent_id: session.external_agent_id,
          detail: cancelReceipt.error || "Backend đã nhận lệnh hủy, đang chờ tiến trình thoát hẳn.",
        },
      });
      return {
        run_id: runId,
        action: "KEPT_RECONCILING",
        run: waitCancel,
        detail: "Backend đã nhận lệnh hủy (ACCEPTED), giữ CANCEL_REQUESTED chờ tiến trình thoát hẳn.",
      };
    }
    if (cancelReceipt.status === "ALREADY_FINISHED") {
      // v2.4 Finding #5 (HIGH-05): NEVER coerce UNKNOWN / non-terminal states into SUCCEEDED,
      // and NEVER downgrade CANCEL_REQUESTED -> RECONCILING!
      const snapAfter = await adapter.inspectSession(ref);
      const realEnd =
        snapAfter.state === "COMPLETED"
          ? "SUCCEEDED"
          : snapAfter.state === "FAILED"
          ? "FAILED"
          : snapAfter.state === "CANCELLED"
          ? "CANCELLED"
          : null;
      if (!realEnd) {
        const unresolved = store.transitionRun(run.id, {
          run_state: "CANCEL_REQUESTED",
          observation_state: "STALE",
          fencing_token: fencingToken,
          event_type: "CANCEL_ALREADY_FINISHED_UNVERIFIED",
          event_payload: {
            observed_state: snapAfter.state,
            detail: "Backend báo ALREADY_FINISHED nhưng inspectSession không trả trạng thái kết thúc xác thực.",
          },
        });
        return {
          run_id: runId,
          action: "KEPT_RECONCILING",
          run: unresolved,
          detail: `Backend báo ALREADY_FINISHED nhưng trạng thái đối soát là '${snapAfter.state}' — giữ CANCEL_REQUESTED/STALE, không tự suy diễn SUCCEEDED.`,
        };
      }
      const finRun = store.transitionRun(run.id, {
        run_state: realEnd,
        acceptance_state: realEnd === "SUCCEEDED" ? "PENDING" : undefined,
        observation_state: "FRESH",
        fencing_token: fencingToken,
        event_type: "CANCEL_ARRIVED_LATE",
        event_payload: { preserved_state: realEnd },
      });
      store.releaseSessionClaim(session.id, run.id);
      if (realEnd === "FAILED" || realEnd === "CANCELLED") store.releaseTaskClaim(run.task_id, run.id);
      confirmAllPendingCancelCommands(store, run.id, {
        target_session_id: session.id,
        target_turn_id: run.external_turn_id,
        backend_receipt: cancelReceipt as any,
        result_json: { effect: "ALREADY_FINISHED", actual_state: realEnd },
      });
      return {
        run_id: runId,
        action: "UPDATED",
        run: finRun,
        detail: `Phiên đã hoàn tất trước khi lệnh hủy đến (${realEnd}).`,
      };
    }
    const keptCancel = store.transitionRun(run.id, {
      run_state: "CANCEL_REQUESTED",
      observation_state: "STALE",
      fencing_token: fencingToken,
    });
    return { run_id: runId, action: "KEPT_RECONCILING", run: keptCancel, detail: "Giữ CANCEL_REQUESTED chờ backend xác nhận hủy." };
  }

  const freshRun = store.transitionRun(run.id, {
    run_state: snap.state === "WAITING_PERMISSION" ? "WAITING_PERMISSION" : "RUNNING",
    observation_state: "FRESH",
    fencing_token: fencingToken,
  });
  return { run_id: runId, action: "UPDATED", run: freshRun, detail: `Đã đối soát phiên đang ${freshRun.run_state}.` };
}
