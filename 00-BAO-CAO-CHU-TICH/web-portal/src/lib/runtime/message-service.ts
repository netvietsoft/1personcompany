/**
 * NextAI Agent Messaging Service: queue · steer · interrupt + Parent-Child Notifications (RT-08 · Spec Sections 7.3, 8.2, AC-15, AC-16, AC-23)
 * - `queue`: deferred delivery with expiry & revalidation (task revision / policy / terminal state -> BLOCKED_REVALIDATION / EXPIRED).
 * - `steer`: strict target check (session_id + external_turn_id + run_version -> 409 STALE_TARGET on mismatch).
 * - `interrupt`: cancels old run FIRST; preserves real outcome (if old run naturally SUCCEEDED during cancel, keeps SUCCEEDED and records
 *   immutable acceptance SUPERSEDED receipt -> creates successor run and atomically transfers active task claim!).
 */

import {
  RuntimeApiError,
  type MessageMode,
  type RuntimeCommandRecord,
  type RuntimeMessageRecord,
  type RuntimeRunRecord,
  type SessionRef,
} from "./contracts";
import type { RuntimeCoordinator } from "./coordinator";
import {
  assertNotEmergencyStopped,
  authorizeRunAccess,
  computeCanonicalRequestHash,
  RUNTIME_LIMITS,
  sha256Hex,
  validatePromptAndPayload,
  type AuthenticatedPrincipal,
} from "./policy";

export interface SendMessageInput {
  mode: MessageMode;
  body_text: string;
  idempotency_key: string;
  source_run_id?: string | null;
  source_session_id?: string | null;
  handoff_id?: string | null;
  expected_session_id?: string;
  expected_turn_id?: string;
  expected_run_version?: number;
  expires_in_ms?: number;
  current_task_revision?: number;
}

export interface SendMessageResult {
  command: RuntimeCommandRecord;
  message: RuntimeMessageRecord;
  target_run: RuntimeRunRecord;
  successor_run?: RuntimeRunRecord | null;
  superseded_acceptance_id?: string | null;
  replayed: boolean;
}

export async function sendRuntimeMessage(
  coordinator: RuntimeCoordinator,
  principal: AuthenticatedPrincipal,
  targetRunId: string,
  input: SendMessageInput
): Promise<SendMessageResult> {
  const store = coordinator.store;

  if (!input.idempotency_key || input.idempotency_key.trim().length < 4) {
    throw new RuntimeApiError(400, "INVALID_REQUEST", "Thiếu header Idempotency-Key hợp lệ.");
  }
  if (!["queue", "steer", "interrupt"].includes(input.mode)) {
    throw new RuntimeApiError(400, "INVALID_REQUEST", `Chế độ gửi tin nhắn không hợp lệ: '${input.mode}'.`);
  }
  validatePromptAndPayload(input.body_text || "", 0);

  const reqHash = computeCanonicalRequestHash(`MESSAGE_${input.mode.toUpperCase()}`, targetRunId, {
    mode: input.mode,
    body_text: input.body_text,
    expected_session_id: input.expected_session_id || null,
    expected_turn_id: input.expected_turn_id || null,
    expected_run_version: input.expected_run_version ?? null,
    handoff_id: input.handoff_id || null,
  });

  // 1. Check Idempotency-Key BEFORE emergency stop (AC-24)
  const existingCmd = store.findCommandByIdempotency(
    principal.company_id,
    principal.actor_id,
    `MESSAGE_${input.mode.toUpperCase()}`,
    input.idempotency_key
  );
  if (existingCmd) {
    if (existingCmd.request_hash !== reqHash) {
      throw new RuntimeApiError(
        409,
        "IDEMPOTENCY_CONFLICT",
        `Idempotency-Key '${input.idempotency_key}' đã dùng cho payload tin nhắn khác.`
      );
    }
    const tgtRun = store.getRun(targetRunId);
    if (!tgtRun) {
      throw new RuntimeApiError(404, "RESOURCE_NOT_FOUND", `Không tìm thấy target run '${targetRunId}'.`);
    }
    authorizeRunAccess(principal, tgtRun, `MESSAGE_${input.mode.toUpperCase()}_REPLAY`);
    const msgs = store.listMessagesForRun(targetRunId);
    const existingMsg = msgs.find((m) => m.command_id === existingCmd.id) || msgs[msgs.length - 1];
    const succRun = existingCmd.successor_run_id ? store.getRun(existingCmd.successor_run_id) : null;
    return {
      command: existingCmd,
      message: existingMsg,
      target_run: tgtRun,
      successor_run: succRun,
      replayed: true,
    };
  }

  // 2. Enforce Emergency Stop on new message commands
  assertNotEmergencyStopped(`MESSAGE_${input.mode.toUpperCase()}`, store.root);

  const targetRun = store.getRun(targetRunId);
  if (!targetRun) {
    throw new RuntimeApiError(404, "RESOURCE_NOT_FOUND", `Không tìm thấy target run '${targetRunId}'.`);
  }
  authorizeRunAccess(principal, targetRun, `MESSAGE_${input.mode.toUpperCase()}`);

  // Cross-department messaging requires a VERIFIED active handoff/contract record (AC-16 & F-08!)
  if (input.source_run_id) {
    const srcRun = store.getRun(input.source_run_id);
    if (srcRun && srcRun.department_id && targetRun.department_id && srcRun.department_id !== targetRun.department_id) {
      coordinator.assertValidCrossDepartmentHandoff({
        handoffId: input.handoff_id || "",
        fromDepartment: srcRun.department_id,
        toDepartment: targetRun.department_id,
      });
    }
  }

  // 3. Capability check
  const adapter = coordinator.getAdapter(targetRun.runtime);
  const caps = await adapter.capabilities(targetRun.host_id);
  if (!caps.send_modes.includes(input.mode)) {
    throw new RuntimeApiError(
      422,
      "UNSUPPORTED_CAPABILITY",
      `Runtime '${targetRun.runtime}' hiện không hỗ trợ mode='${input.mode}' (khả dụng: ${caps.send_modes.join(", ") || "none"}).`
    );
  }

  const bodyHash = sha256Hex(input.body_text);

  /* ==================== MODE 1: QUEUE ==================== */
  if (input.mode === "queue") {
    const { command } = store.createCommand({
      company_id: principal.company_id,
      actor_id: principal.actor_id,
      operation: "MESSAGE_QUEUE",
      idempotency_key: input.idempotency_key,
      request_hash: reqHash,
      payload_json: {
        body_text: input.body_text,
        expected_task_revision: input.current_task_revision ?? targetRun.task_revision,
      },
      run_id: targetRun.id,
      target_session_id: targetRun.session_id,
      target_turn_id: targetRun.external_turn_id,
      dispatch_state: "ACCEPTED",
    });

    const expiresAt = new Date(Date.now() + (input.expires_in_ms || 3600_000)).toISOString();
    const msg = store.createMessage({
      command_id: command.id,
      source_session_id: input.source_session_id ?? null,
      target_session_id: targetRun.session_id,
      source_run_id: input.source_run_id ?? null,
      target_run_id: targetRun.id,
      handoff_id: input.handoff_id ?? null,
      mode: "queue",
      payload_hash: bodyHash,
      body_text: input.body_text,
      delivery_state: "ACCEPTED",
      expires_at: expiresAt,
    });

    store.appendEvent(targetRun.id, "MESSAGE_QUEUED", {
      message_id: msg.message_id,
      command_id: command.id,
      expires_at: expiresAt,
    });

    return { command, message: msg, target_run: targetRun, replayed: false };
  }

  /* ==================== MODE 2: STEER (AC-15 strict target check) ==================== */
  if (input.mode === "steer") {
    if (targetRun.run_state !== "RUNNING") {
      throw new RuntimeApiError(
        409,
        "STALE_TARGET",
        `Không thể steer khi run '${targetRun.id}' không ở trạng thái RUNNING (hiện tại: ${targetRun.run_state}).`
      );
    }
    if (input.expected_run_version !== undefined && targetRun.version !== input.expected_run_version) {
      throw new RuntimeApiError(
        409,
        "STALE_TARGET",
        `Steer bị chặn: run version hiện tại (${targetRun.version}) khác expected_run_version (${input.expected_run_version}).`
      );
    }
    if (input.expected_session_id && targetRun.session_id !== input.expected_session_id) {
      throw new RuntimeApiError(
        409,
        "STALE_TARGET",
        `Steer bị chặn: session hiện tại (${targetRun.session_id}) khác expected_session_id (${input.expected_session_id}).`
      );
    }
    if (input.expected_turn_id && targetRun.external_turn_id !== input.expected_turn_id) {
      throw new RuntimeApiError(
        409,
        "STALE_TARGET",
        `Steer bị chặn: turn hiện tại (${targetRun.external_turn_id}) khác expected_turn_id (${input.expected_turn_id}).`
      );
    }
    if (!targetRun.session_id) {
      throw new RuntimeApiError(409, "STALE_TARGET", `Run '${targetRun.id}' chưa có session gắn kết để steer.`);
    }

    const { command } = store.createCommand({
      company_id: principal.company_id,
      actor_id: principal.actor_id,
      operation: "MESSAGE_STEER",
      idempotency_key: input.idempotency_key,
      request_hash: reqHash,
      payload_json: {
        body_text: input.body_text,
        expected_session_id: targetRun.session_id,
        expected_turn_id: targetRun.external_turn_id,
        expected_run_version: targetRun.version,
      },
      run_id: targetRun.id,
      target_session_id: targetRun.session_id,
      target_turn_id: targetRun.external_turn_id,
      dispatch_state: "DISPATCHING",
    });

    const msg = store.createMessage({
      command_id: command.id,
      source_session_id: input.source_session_id ?? null,
      target_session_id: targetRun.session_id,
      source_run_id: input.source_run_id ?? null,
      target_run_id: targetRun.id,
      handoff_id: input.handoff_id ?? null,
      mode: "steer",
      payload_hash: bodyHash,
      body_text: input.body_text,
      delivery_state: "DISPATCHING",
    });

    const sessionRow = store.getSession(targetRun.session_id);
    const ref: SessionRef = {
      host_id: targetRun.host_id,
      session_id: targetRun.session_id,
      external_agent_id: sessionRow?.external_agent_id || targetRun.session_id,
      external_turn_id: targetRun.external_turn_id,
    };

    const receipt = await adapter.send({
      run_id: targetRun.id,
      command_id: command.id,
      ref,
      mode: "steer",
      prompt: input.body_text,
      provider: String(targetRun.policy_snapshot?.provider || "antigravity"),
      model: String(targetRun.policy_snapshot?.model || "gemini-4-neon-medium"),
      effort: String(targetRun.policy_snapshot?.effort || "medium"),
      permission_mode: targetRun.policy_snapshot?.permission_mode || "read-only",
    });

    if (receipt.status === "CONFIRMED" || receipt.status === "ACCEPTED") {
      const updatedCmd = store.updateCommand(command.id, {
        dispatch_state: "CONFIRMED",
        backend_receipt: receipt as any,
      });
      const updatedMsg = store.updateMessage(msg.message_id, {
        delivery_state: "DELIVERED",
        receipt: receipt as any,
      });
      store.appendEvent(targetRun.id, "MESSAGE_STEER_DELIVERED", {
        message_id: msg.message_id,
        turn_id: receipt.external_turn_id || targetRun.external_turn_id,
      });
      return { command: updatedCmd, message: updatedMsg, target_run: store.getRun(targetRun.id)!, replayed: false };
    }

    const failState = receipt.status === "UNKNOWN" ? "UNKNOWN" : "FAILED";
    const updatedCmd = store.updateCommand(command.id, {
      dispatch_state: failState,
      backend_receipt: receipt as any,
      error_code: receipt.error_code || "",
      error_message: receipt.error || "",
    });
    const updatedMsg = store.updateMessage(msg.message_id, {
      delivery_state: receipt.status === "UNKNOWN" ? "UNKNOWN" : "REJECTED",
      receipt: receipt as any,
    });
    return { command: updatedCmd, message: updatedMsg, target_run: store.getRun(targetRun.id)!, replayed: false };
  }

  /* ==================== MODE 3: INTERRUPT (AC-15 & AC-23) ==================== */
  const { command } = store.createCommand({
    company_id: principal.company_id,
    actor_id: principal.actor_id,
    operation: "MESSAGE_INTERRUPT",
    idempotency_key: input.idempotency_key,
    request_hash: reqHash,
    payload_json: {
      body_text: input.body_text,
      target_run_id: targetRun.id,
    },
    run_id: targetRun.id,
    target_session_id: targetRun.session_id,
    target_turn_id: targetRun.external_turn_id,
    dispatch_state: "DISPATCHING",
  });

  const msg = store.createMessage({
    command_id: command.id,
    source_session_id: input.source_session_id ?? null,
    target_session_id: targetRun.session_id,
    source_run_id: input.source_run_id ?? null,
    target_run_id: targetRun.id,
    handoff_id: input.handoff_id ?? null,
    mode: "interrupt",
    payload_hash: bodyHash,
    body_text: input.body_text,
    delivery_state: "DISPATCHING",
  });

  // Step A: Cancel active old run first (if not already terminal)
  let oldRun = store.getRun(targetRun.id)!;
  if (!["SUCCEEDED", "FAILED", "CANCELLED"].includes(oldRun.run_state)) {
    const cancelRes = await coordinator.cancelRun(principal, {
      run_id: oldRun.id,
      idempotency_key: `int-cancel:${command.id}`,
      reason: `Interrupt requested by ${principal.actor_id}`,
    });
    oldRun = cancelRes.run;
  }

  // Step B: If old run did NOT reach a confirmed terminal state, NEVER create successor run (prevents dual active runs!)
  if (!["SUCCEEDED", "FAILED", "CANCELLED"].includes(oldRun.run_state)) {
    const updatedCmd = store.updateCommand(command.id, {
      dispatch_state: "UNKNOWN",
      error_code: "BACKEND_UNAVAILABLE",
      error_message: `Chưa xác nhận dừng hẳn run cũ '${oldRun.id}' (state=${oldRun.run_state}); chưa tạo successor run.`,
    });
    const updatedMsg = store.updateMessage(msg.message_id, {
      delivery_state: "UNKNOWN",
      receipt: { old_run_state: oldRun.run_state, reason: "Cancel chưa được xác nhận" },
    });
    return { command: updatedCmd, message: updatedMsg, target_run: oldRun, successor_run: null, replayed: false };
  }

  // Step C: Create successor run (skip_claim initially, then atomically transfer task claim!)
  const succCreated = store.createRunWithIdempotentCommand({
    company_id: principal.company_id,
    actor_id: principal.actor_id,
    idempotency_key: `int-succ:${command.id}`,
    request_hash: computeCanonicalRequestHash("CREATE_RUN", oldRun.task_id, {
      interrupt_command_id: command.id,
      parent_or_old: oldRun.id,
      prompt: input.body_text,
    }),
    task_id: oldRun.task_id,
    task_revision: input.current_task_revision ?? oldRun.task_revision,
    runtime: oldRun.runtime,
    host_id: oldRun.host_id,
    department_id: oldRun.department_id,
    employee_id: oldRun.employee_id,
    workspace_id: oldRun.workspace_id,
    parent_run_id: oldRun.parent_run_id,
    origin_run_id: oldRun.origin_run_id || oldRun.id,
    policy_snapshot: {
      ...oldRun.policy_snapshot,
      interrupted_from_run_id: oldRun.id,
    },
    deadline: oldRun.deadline,
    payload_json: {
      prompt: input.body_text,
      task_id: oldRun.task_id,
      interrupted_from_run_id: oldRun.id,
    },
    owner_id: coordinator.ownerId,
    lease_ms: RUNTIME_LIMITS.lease_ttl_ms,
    skip_claim: true,
  });

  const successorRun = succCreated.run;
  let supersededAcceptanceId: string | null = null;

  // Step D (AC-23!): If old run finished naturally as SUCCEEDED during interrupt,
  // KEEP oldRun.run_state === 'SUCCEEDED' and record immutable SUPERSEDED acceptance receipt linking successorRun!
  if (oldRun.run_state === "SUCCEEDED" && oldRun.acceptance_state !== "SUPERSEDED") {
    const acc = store.recordAcceptance({
      run_id: oldRun.id,
      criteria_version: Number(oldRun.policy_snapshot?.criteria_version || 1),
      artifact_hashes: store.listArtifactsForRun(oldRun.id).map((a) => a.sha256),
      checks: [{ name: "interrupt_superseded_natural_success", passed: true }],
      decision: "SUPERSEDED",
      reason: `Run hoàn tất tự nhiên ngay khi có lệnh interrupt; đã nhường quyền cho successor '${successorRun.id}'.`,
      successor_run_id: successorRun.id,
      actor: principal.actor_id,
    });
    oldRun = acc.run;
    supersededAcceptanceId = acc.receipt.id;
  }

  // Step E: Atomically transfer active task claim from oldRun -> successorRun!
  store.transferTaskClaimToSuccessor(
    oldRun.task_id,
    oldRun.id,
    successorRun.id,
    coordinator.ownerId,
    RUNTIME_LIMITS.lease_ttl_ms
  );

  const updatedCmd = store.updateCommand(command.id, {
    dispatch_state: "CONFIRMED",
    successor_run_id: successorRun.id,
    result_json: {
      old_run_id: oldRun.id,
      old_run_state: oldRun.run_state,
      old_acceptance_state: oldRun.acceptance_state,
      successor_run_id: successorRun.id,
      superseded_acceptance_id: supersededAcceptanceId,
    },
  });

  const updatedMsg = store.updateMessage(msg.message_id, {
    delivery_state: "DELIVERED",
    resulting_run_id: successorRun.id,
    receipt: {
      old_run_state: oldRun.run_state,
      successor_run_id: successorRun.id,
      superseded_acceptance_id: supersededAcceptanceId,
    },
  });

  store.appendEvent(oldRun.id, "RUN_INTERRUPTED_TO_SUCCESSOR", {
    successor_run_id: successorRun.id,
    preserved_old_state: oldRun.run_state,
    superseded_acceptance_id: supersededAcceptanceId,
  });

  return {
    command: updatedCmd,
    message: updatedMsg,
    target_run: oldRun,
    successor_run: successorRun,
    superseded_acceptance_id: supersededAcceptanceId,
    replayed: false,
  };
}

/**
 * Revalidates queued messages before deferred dispatch (AC-15):
 * - Expires past expires_at -> EXPIRED
 * - Blocks if emergency stop active, task revision changed, or target run was CANCELLED/FAILED -> BLOCKED_REVALIDATION
 * - Otherwise marks DELIVERED (or dispatches follow-up input)
 */
export async function processQueuedMessagesForRun(
  coordinator: RuntimeCoordinator,
  runId: string,
  opts: { current_task_revision?: number; now_ms?: number } = {}
): Promise<Array<{ message_id: string; delivery_state: string; reason?: string }>> {
  const store = coordinator.store;
  const run = store.getRun(runId);
  if (!run) {
    throw new RuntimeApiError(404, "RESOURCE_NOT_FOUND", `Không tìm thấy run '${runId}'.`);
  }

  const nowMs = opts.now_ms ?? Date.now();
  const queued = store.listMessagesForRun(runId).filter((m) => m.mode === "queue" && m.delivery_state === "ACCEPTED");
  const results: Array<{ message_id: string; delivery_state: string; reason?: string }> = [];

  for (const m of queued) {
    const cmd = store.getCommand(m.command_id);
    const expectedRev = Number(cmd?.payload_json?.expected_task_revision ?? run.task_revision);

    // Check expiry
    if (m.expires_at && Date.parse(m.expires_at) <= nowMs) {
      store.updateMessage(m.message_id, {
        delivery_state: "EXPIRED",
        receipt: { reason: "Quá hạn expires_at trước khi dequeue." },
      });
      if (cmd) {
        store.updateCommand(cmd.id, {
          dispatch_state: "BLOCKED_REVALIDATION",
          error_code: "STALE_TARGET",
          error_message: "Tin nhắn hàng đợi đã quá hạn (EXPIRED).",
        });
      }
      results.push({ message_id: m.message_id, delivery_state: "EXPIRED", reason: "EXPIRED" });
      continue;
    }

    // Revalidate emergency stop, task revision, and terminal cancelled/failed run
    let blockReason = "";
    try {
      assertNotEmergencyStopped("DEQUEUE_MESSAGE", store.root);
    } catch (e: any) {
      blockReason = e.message || "EMERGENCY_STOP_ACTIVE";
    }
    if (!blockReason && opts.current_task_revision !== undefined && opts.current_task_revision !== expectedRev) {
      blockReason = `task_revision đã đổi (${expectedRev} -> ${opts.current_task_revision}).`;
    }
    if (!blockReason && (run.run_state === "CANCELLED" || run.run_state === "FAILED")) {
      blockReason = `Target run đã kết thúc với trạng thái ${run.run_state}.`;
    }

    if (blockReason) {
      store.updateMessage(m.message_id, {
        delivery_state: "BLOCKED_REVALIDATION",
        receipt: { reason: blockReason },
      });
      if (cmd) {
        store.updateCommand(cmd.id, {
          dispatch_state: "BLOCKED_REVALIDATION",
          error_code: "POLICY_BLOCKED",
          error_message: blockReason,
        });
      }
      results.push({ message_id: m.message_id, delivery_state: "BLOCKED_REVALIDATION", reason: blockReason });
      continue;
    }

    // Validated -> deliver
    store.updateMessage(m.message_id, {
      delivery_state: "DELIVERED",
      receipt: { revalidated_at: new Date(nowMs).toISOString(), task_revision: expectedRev },
    });
    if (cmd) {
      store.updateCommand(cmd.id, { dispatch_state: "CONFIRMED" });
    }
    results.push({ message_id: m.message_id, delivery_state: "DELIVERED" });
  }

  return results;
}
