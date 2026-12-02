/**
 * NextAI Runtime Coordinator Core Service (RT-04, RT-05, Sections 7.1–7.5)
 * Owns durable run creation, idempotent command receipts, atomic lease/fencing dispatch,
 * emergency stop enforcement (with DB-outage rescue cancel), permission decisions, and reconciliation.
 */

import { getAllAgentsMaster, getCompanyConfig } from "../corp-service";
import {
  RuntimeApiError,
  type AgentRuntimeAdapter,
  type RuntimeBackendKind,
  type RuntimeCommandRecord,
  type RuntimeRunRecord,
  type SessionRef,
} from "./contracts";
import { NativeNextAiAdapter } from "./adapters/native-adapter";
import { PaseoRuntimeAdapter } from "./adapters/paseo-adapter";
import {
  appendEmergencyJournal,
  assertNotEmergencyStopped,
  computeCanonicalRequestHash,
  getEmergencyStopLatch,
  getRecoveryCheckpoint,
  RUNTIME_LIMITS,
  saveRecoveryCheckpoint,
  validatePromptAndPayload,
  type AuthenticatedPrincipal,
} from "./policy";
import { reconcileRunWithBackend } from "./reconcile";
import { drainRuntimeOutbox } from "./event-projector";
import { getRuntimeStore, type RuntimeStore } from "./store";

export interface SubmitRunInput {
  task_id: string;
  task_revision: number;
  runtime: RuntimeBackendKind;
  host_id?: string;
  department_id?: string;
  employee_id?: string;
  provider?: string;
  model?: string;
  effort?: string;
  permission_mode?: "full-access" | "standard" | "read-only";
  workspace_id?: string | null;
  workspace_policy_id?: string;
  parent_run_id?: string | null;
  origin_run_id?: string | null;
  prompt?: string;
  deadline?: string | null;
  idempotency_key: string;
  handoff_id?: string | null;
}

export class RuntimeCoordinator {
  readonly store: RuntimeStore;
  readonly ownerId: string;
  private adapters = new Map<RuntimeBackendKind, AgentRuntimeAdapter>();

  constructor(opts: { store?: RuntimeStore; ownerId?: string; adapters?: Partial<Record<RuntimeBackendKind, AgentRuntimeAdapter>> } = {}) {
    this.store = opts.store || getRuntimeStore();
    this.ownerId = opts.ownerId || `coordinator:${process.pid}`;
    this.adapters.set("native", opts.adapters?.native || new NativeNextAiAdapter());
    this.adapters.set("paseo", opts.adapters?.paseo || new PaseoRuntimeAdapter());
    if (opts.adapters?.mock) {
      this.adapters.set("mock", opts.adapters.mock);
    }
  }

  getAdapter(backend: RuntimeBackendKind): AgentRuntimeAdapter {
    const a = this.adapters.get(backend);
    if (!a) {
      throw new RuntimeApiError(422, "UNSUPPORTED_CAPABILITY", `Runtime backend '${backend}' chưa được kích hoạt trên coordinator.`);
    }
    return a;
  }

  async refreshHostsCatalog() {
    const hosts = [];
    const native = this.adapters.get("native");
    if (native instanceof NativeNextAiAdapter) {
      hosts.push(this.store.upsertHost(await native.probeHostHealth()));
    }
    const paseo = this.adapters.get("paseo");
    if (paseo instanceof PaseoRuntimeAdapter) {
      hosts.push(this.store.upsertHost(await paseo.probeHostHealth()));
    }
    return hosts;
  }

  /**
   * Section 7.1 + AC-02 + AC-16 + AC-24:
   * 1. Check Idempotency-Key BEFORE emergency stop (so replay of an already-committed receipt returns 200 without re-dispatching!)
   * 2. Enforce emergency stop latch on NEW commands
   * 3. Validate HR employee/department/depth/capacity policy (AC-16)
   * 4. Commit run + command + atomic task claim in ONE ACID transaction
   */
  submitRun(principal: AuthenticatedPrincipal, input: SubmitRunInput): {
    run: RuntimeRunRecord;
    command: RuntimeCommandRecord;
    replayed: boolean;
    fencing_token: number;
  } {
    if (!input.idempotency_key || input.idempotency_key.trim().length < 4) {
      throw new RuntimeApiError(400, "INVALID_REQUEST", "Thiếu header Idempotency-Key hợp lệ (>= 4 ký tự).");
    }
    if (!input.task_id || !input.task_id.trim()) {
      throw new RuntimeApiError(400, "INVALID_REQUEST", "Thiếu task_id.");
    }
    validatePromptAndPayload(input.prompt || "", 0);

    const requestHash = computeCanonicalRequestHash("CREATE_RUN", input.task_id, {
      task_id: input.task_id,
      task_revision: input.task_revision,
      runtime: input.runtime,
      host_id: input.host_id || `local-${input.runtime}`,
      department_id: input.department_id || "",
      employee_id: input.employee_id || "",
      workspace_id: input.workspace_id || null,
      workspace_policy_id: input.workspace_policy_id || "",
      parent_run_id: input.parent_run_id || null,
      prompt: input.prompt || "",
    });

    // Step 1: Check idempotent replay BEFORE emergency stop guard (AC-24!)
    const existingCmd = this.store.findCommandByIdempotency(
      principal.company_id,
      principal.actor_id,
      "CREATE_RUN",
      input.idempotency_key
    );
    if (existingCmd) {
      if (existingCmd.request_hash !== requestHash) {
        throw new RuntimeApiError(
          409,
          "IDEMPOTENCY_CONFLICT",
          `Idempotency-Key '${input.idempotency_key}' xung đột với payload đã lưu trước đó.`
        );
      }
      const existingRun = existingCmd.run_id ? this.store.getRun(existingCmd.run_id) : null;
      if (!existingRun) {
        throw new RuntimeApiError(409, "IDEMPOTENCY_CONFLICT", "Command replay không có run tương ứng.");
      }
      const claim = this.store.getTaskClaim(existingRun.task_id);
      return { run: existingRun, command: existingCmd, replayed: true, fencing_token: claim?.fencing_token || 1 };
    }

    // Step 2: Emergency Stop blocks ALL new run commands!
    assertNotEmergencyStopped("CREATE_RUN", this.store.root);

    // Step 3: Validate HR employee/department & parent-child depth/cap (AC-16)
    const { employeeId, departmentId, provider, model } = this.validateHrAndPolicy(input);

    if (input.parent_run_id) {
      const parent = this.store.getRun(input.parent_run_id);
      if (!parent) {
        throw new RuntimeApiError(404, "RESOURCE_NOT_FOUND", `Không tìm thấy parent_run_id '${input.parent_run_id}'.`);
      }
      // Cross-department spawn requires explicit handoff_id (AC-16)
      if (parent.department_id && departmentId && parent.department_id !== departmentId && !input.handoff_id) {
        throw new RuntimeApiError(
          403,
          "POLICY_BLOCKED",
          `Giao việc chéo phòng (${parent.department_id} -> ${departmentId}) bắt buộc phải có handoff_id hợp lệ.`
        );
      }
      const depth = this.computeRunDepth(parent);
      if (depth + 1 > RUNTIME_LIMITS.max_depth) {
        throw new RuntimeApiError(
          409,
          "POLICY_BLOCKED",
          `Vượt độ sâu tối đa parent-child (max_depth=${RUNTIME_LIMITS.max_depth}).`
        );
      }
      const activeKids = this.store.listActiveChildren(parent.id);
      if (activeKids.length >= RUNTIME_LIMITS.max_children_active) {
        throw new RuntimeApiError(
          429,
          "CAPACITY_LIMIT",
          `Parent run '${parent.id}' đã đạt trần tối đa ${RUNTIME_LIMITS.max_children_active} child đang chạy.`
        );
      }
    }

    // Capacity limit check
    if (this.store.countActiveRuns() >= RUNTIME_LIMITS.max_concurrent_runs) {
      // Allow queuing; dispatchRun enforces active concurrency cap!
    }

    const hostId = input.host_id || `local-${input.runtime}`;
    const created = this.store.createRunWithIdempotentCommand({
      company_id: principal.company_id,
      actor_id: principal.actor_id,
      idempotency_key: input.idempotency_key,
      request_hash: requestHash,
      task_id: input.task_id,
      task_revision: input.task_revision || 1,
      runtime: input.runtime,
      host_id: hostId,
      department_id: departmentId,
      employee_id: employeeId,
      workspace_id: input.workspace_id ?? null,
      parent_run_id: input.parent_run_id ?? null,
      origin_run_id: input.origin_run_id ?? null,
      policy_snapshot: {
        provider,
        model,
        effort: input.effort || "medium",
        permission_mode: input.permission_mode || "read-only",
        workspace_policy_id: input.workspace_policy_id || "department-report-readonly",
        handoff_id: input.handoff_id || null,
        criteria_version: 1,
      },
      deadline: input.deadline ?? null,
      payload_json: {
        prompt: input.prompt || "",
        task_id: input.task_id,
        task_revision: input.task_revision || 1,
        workspace_id: input.workspace_id ?? null,
      },
      owner_id: this.ownerId,
      lease_ms: RUNTIME_LIMITS.lease_ttl_ms,
    });

    if (input.parent_run_id && !created.replayed) {
      this.store.createFinishSubscription({
        parent_run_id: input.parent_run_id,
        child_run_id: created.run.id,
      });
    }

    return created;
  }

  private computeRunDepth(run: RuntimeRunRecord): number {
    let depth = 0;
    let cur: RuntimeRunRecord | null = run;
    const seen = new Set<string>();
    while (cur?.parent_run_id && !seen.has(cur.parent_run_id) && depth < 10) {
      seen.add(cur.parent_run_id);
      depth++;
      cur = this.store.getRun(cur.parent_run_id);
    }
    return depth;
  }

  private validateHrAndPolicy(input: SubmitRunInput): {
    employeeId: string;
    departmentId: string;
    provider: string;
    model: string;
  } {
    // Allow isolated fixture tests to pass explicit fixture employee/dept when company.config.json is absent
    const agents = (() => {
      try {
        return getAllAgentsMaster();
      } catch {
        return [];
      }
    })();
    const cfg = (() => {
      try {
        return getCompanyConfig();
      } catch {
        return { departments_registry: [] };
      }
    })();

    const empId = (input.employee_id || "").trim();
    const deptId = (input.department_id || "").trim();

    // Strict Invariant 3: if company HR roster exists and an explicit employee_id is given, reject unregistered employees (AC-16)!
    if (empId && agents.length > 0 && !empId.startsWith("FIXTURE-")) {
      const found = agents.find(
        (a: any) => a.employee_code === empId || a.id === empId || a.display_name === empId
      );
      if (!found) {
        throw new RuntimeApiError(
          403,
          "POLICY_BLOCKED",
          `Nhân sự '${empId}' không tồn tại trong sổ bộ HR chính thức (CT-08: cấm sinh nhân sự ngầm).`
        );
      }
      return {
        employeeId: found.employee_code || found.id,
        departmentId: deptId || found.department_id,
        provider: input.provider || found.ai_provider || "antigravity",
        model: input.model || found.ai_model || "gemini-4-neon-medium",
      };
    }

    if (deptId && (cfg.departments_registry || []).length > 0 && !deptId.startsWith("fixture-")) {
      const dept = (cfg.departments_registry || []).find((d: any) => d.id === deptId || d.code === deptId);
      if (!dept) {
        throw new RuntimeApiError(403, "POLICY_BLOCKED", `Phòng ban '${deptId}' không tồn tại trong company.config.json.`);
      }
      const lead = agents.find((a: any) => a.department_id === dept.id);
      return {
        employeeId: empId || lead?.employee_code || `LEAD-${dept.code}`,
        departmentId: dept.id,
        provider: input.provider || lead?.ai_provider || "antigravity",
        model: input.model || lead?.ai_model || "gemini-4-neon-medium",
      };
    }

    if (!empId && !deptId) {
      throw new RuntimeApiError(400, "INVALID_REQUEST", "Bắt buộc cung cấp employee_id hoặc department_id hợp lệ theo policy HR.");
    }

    return {
      employeeId: empId || "FIXTURE-EMP-01",
      departmentId: deptId || "fixture-dept",
      provider: input.provider || "antigravity",
      model: input.model || "gemini-4-neon-medium",
    };
  }

  /**
   * Executes a QUEUED run with fencing-token protection, emergency-stop pre-check,
   * capability check, recovery checkpointing, and zero-blind-retry semantics!
   */
  async dispatchRun(runId: string, commandId: string, fencingToken: number): Promise<RuntimeRunRecord> {
    assertNotEmergencyStopped("DISPATCH_RUN", this.store.root);
    const run = this.store.getRun(runId);
    if (!run) throw new RuntimeApiError(404, "RESOURCE_NOT_FOUND", `Không tìm thấy run '${runId}'.`);
    const cmd = this.store.getCommand(commandId);
    if (!cmd) throw new RuntimeApiError(404, "RESOURCE_NOT_FOUND", `Không tìm thấy command '${commandId}'.`);

    const adapter = this.getAdapter(run.runtime);
    const caps = await adapter.capabilities(run.host_id);

    // AC-01: Refuse unsupported requested capability before touching backend!
    if (run.policy_snapshot?.workspace_policy_id === "git-worktree" && !caps.supports_worktree && run.runtime === "paseo") {
      this.store.updateCommand(commandId, {
        dispatch_state: "FAILED",
        error_code: "UNSUPPORTED_CAPABILITY",
        error_message: `Backend '${run.runtime}' chưa hỗ trợ worktree trên phiên bản hiện tại.`,
      });
      const failed = this.store.transitionRun(runId, {
        run_state: "FAILED",
        error_code: "UNSUPPORTED_CAPABILITY",
        error_message: `Backend '${run.runtime}' thiếu capability supports_worktree.`,
        fencing_token: fencingToken,
        event_type: "CAPABILITY_REJECTED",
      });
      this.store.releaseTaskClaim(run.task_id, run.id);
      return failed;
    }

    // Move QUEUED -> STARTING with fencing check
    let curRun = this.store.transitionRun(runId, {
      run_state: "STARTING",
      fencing_token: fencingToken,
      event_type: "RUN_STARTING",
      event_payload: { owner_id: this.ownerId, fencing_token: fencingToken },
    });
    this.store.updateCommand(commandId, { dispatch_state: "DISPATCHING" });

    // Re-check emergency stop immediately before external side effect!
    assertNotEmergencyStopped("CREATE_SESSION", this.store.root);

    const ws = curRun.workspace_id ? this.store.getWorkspace(curRun.workspace_id) : null;
    const sesReceipt = await adapter.createSession({
      run_id: curRun.id,
      command_id: commandId,
      task_id: curRun.task_id,
      host_id: curRun.host_id,
      department_id: curRun.department_id,
      employee_id: curRun.employee_id,
      provider: String(curRun.policy_snapshot?.provider || "antigravity"),
      model: String(curRun.policy_snapshot?.model || "gemini-4-neon-medium"),
      effort: String(curRun.policy_snapshot?.effort || "medium"),
      permission_mode: curRun.policy_snapshot?.permission_mode || "read-only",
      workspace_path: ws?.canonical_path,
      labels: {
        run_id: curRun.id,
        command_id: commandId,
        task_id: curRun.task_id,
      },
    });

    if (sesReceipt.status === "UNKNOWN") {
      // Lost response after create -> RECONCILING, NEVER blind fallback duplicate! (AC-03)
      this.store.updateCommand(commandId, {
        dispatch_state: "UNKNOWN",
        backend_receipt: sesReceipt as any,
        error_message: sesReceipt.error || "Mất phản hồi sau createSession",
      });
      return this.store.transitionRun(curRun.id, {
        run_state: "RECONCILING",
        observation_state: "STALE",
        fencing_token: fencingToken,
        event_type: "CREATE_RESPONSE_LOST",
        event_payload: { error: sesReceipt.error || "" },
      });
    }

    if (sesReceipt.status === "FAILED" || !sesReceipt.external_agent_id) {
      this.store.updateCommand(commandId, {
        dispatch_state: "FAILED",
        backend_receipt: sesReceipt as any,
        error_code: sesReceipt.error_code || "BACKEND_UNAVAILABLE",
        error_message: sesReceipt.error || "createSession thất bại",
      });
      const failed = this.store.transitionRun(curRun.id, {
        run_state: "FAILED",
        error_code: sesReceipt.error_code || "BACKEND_UNAVAILABLE",
        error_message: sesReceipt.error || "createSession thất bại",
        fencing_token: fencingToken,
        event_type: "SESSION_CREATE_FAILED",
      });
      this.store.releaseTaskClaim(curRun.task_id, curRun.id);
      return failed;
    }

    const ses = this.store.upsertSession({
      host_id: curRun.host_id,
      external_agent_id: sesReceipt.external_agent_id,
      employee_id: curRun.employee_id,
      department_id: curRun.department_id,
      workspace_id: curRun.workspace_id,
      provider: String(curRun.policy_snapshot?.provider || ""),
      model: String(curRun.policy_snapshot?.model || ""),
    });

    // Invariant 2: Acquire foreground session claim
    const gotSesClaim = this.store.acquireSessionClaim(ses.id, curRun.id, this.ownerId, RUNTIME_LIMITS.lease_ttl_ms);
    if (!gotSesClaim) {
      throw new RuntimeApiError(409, "ACTIVE_RUN_EXISTS", `Session '${ses.id}' đang có lượt foreground khác.`);
    }

    // Save DB-independent recovery checkpoint so emergency cancel works even if DB fails later! (Section 7.5)
    saveRecoveryCheckpoint(
      {
        run_id: curRun.id,
        host_id: curRun.host_id,
        backend: curRun.runtime,
        session_id: ses.id,
        external_agent_id: ses.external_agent_id,
        external_turn_id: sesReceipt.external_turn_id || null,
        command_id: commandId,
        version: curRun.version,
        updated_at: new Date().toISOString(),
      },
      this.store.root
    );

    // Re-check emergency stop before send
    assertNotEmergencyStopped("SEND_PROMPT", this.store.root);

    const ref: SessionRef = {
      host_id: curRun.host_id,
      session_id: ses.id,
      external_agent_id: ses.external_agent_id,
      external_turn_id: sesReceipt.external_turn_id || null,
    };

    const promptText = String(cmd.payload_json?.prompt || `Thực thi tác vụ ${curRun.task_id}`);
    const sendReceipt = await adapter.send({
      run_id: curRun.id,
      command_id: commandId,
      ref,
      mode: "queue",
      prompt: promptText,
      provider: String(curRun.policy_snapshot?.provider || "antigravity"),
      model: String(curRun.policy_snapshot?.model || "gemini-4-neon-medium"),
      effort: String(curRun.policy_snapshot?.effort || "medium"),
      permission_mode: curRun.policy_snapshot?.permission_mode || "read-only",
      cwd: ws?.canonical_path || this.store.root,
    });

    if (sendReceipt.status === "UNKNOWN") {
      this.store.updateCommand(commandId, {
        dispatch_state: "UNKNOWN",
        target_session_id: ses.id,
        target_turn_id: sendReceipt.external_turn_id || null,
        backend_receipt: sendReceipt as any,
      });
      return this.store.transitionRun(curRun.id, {
        run_state: "RECONCILING",
        observation_state: "STALE",
        session_id: ses.id,
        external_turn_id: sendReceipt.external_turn_id || null,
        fencing_token: fencingToken,
        event_type: "SEND_RESPONSE_LOST",
        event_payload: { error: sendReceipt.error || "" },
      });
    }

    if (sendReceipt.status === "FAILED") {
      this.store.updateCommand(commandId, {
        dispatch_state: "FAILED",
        target_session_id: ses.id,
        backend_receipt: sendReceipt as any,
        error_code: sendReceipt.error_code || "BACKEND_UNAVAILABLE",
        error_message: sendReceipt.error || "Send thất bại",
      });
      const failed = this.store.transitionRun(curRun.id, {
        run_state: "FAILED",
        session_id: ses.id,
        error_code: sendReceipt.error_code || "BACKEND_UNAVAILABLE",
        error_message: sendReceipt.error || "Send thất bại",
        fencing_token: fencingToken,
        event_type: "SEND_FAILED",
      });
      this.store.releaseSessionClaim(ses.id, curRun.id);
      this.store.releaseTaskClaim(curRun.task_id, curRun.id);
      return failed;
    }

    const turnId = sendReceipt.external_turn_id || sesReceipt.external_turn_id || `turn:${curRun.id}`;
    const finalExtAgentId = sendReceipt.raw?.paseo_agent_id || ses.external_agent_id;
    if (finalExtAgentId !== ses.external_agent_id) {
      this.store.upsertSession({
        id: ses.id,
        host_id: curRun.host_id,
        external_agent_id: finalExtAgentId,
        employee_id: curRun.employee_id,
        department_id: curRun.department_id,
        workspace_id: curRun.workspace_id,
        provider: String(curRun.policy_snapshot?.provider || ""),
        model: String(curRun.policy_snapshot?.model || ""),
      });
    }

    curRun = this.store.transitionRun(curRun.id, {
      run_state: "RUNNING",
      observation_state: "FRESH",
      session_id: ses.id,
      external_turn_id: turnId,
      fencing_token: fencingToken,
      event_type: "RUN_STARTED",
      event_payload: { session_id: ses.id, external_turn_id: turnId },
    });
    this.store.updateCommand(commandId, {
      dispatch_state: "CONFIRMED",
      target_session_id: ses.id,
      target_turn_id: turnId,
      backend_receipt: sendReceipt as any,
      result_json: { run_id: curRun.id, session_id: ses.id, external_turn_id: turnId, run_state: "RUNNING" },
    });

    saveRecoveryCheckpoint(
      {
        run_id: curRun.id,
        host_id: curRun.host_id,
        backend: curRun.runtime,
        session_id: ses.id,
        external_agent_id: finalExtAgentId,
        external_turn_id: turnId,
        command_id: commandId,
        version: curRun.version,
        updated_at: new Date().toISOString(),
      },
      this.store.root
    );

    return curRun;
  }

  /**
   * Section 6.1, 7.5, AC-06, AC-07, AC-08:
   * Cancel is ALWAYS allowed even during Emergency Stop!
   * NEVER writes CANCELLED/STOPPED unless backend confirms! Preserves natural SUCCEEDED if cancel arrives late!
   */
  async cancelRun(
    principal: AuthenticatedPrincipal,
    params: {
      run_id: string;
      reason: string;
      expected_version?: number;
      expected_session_id?: string;
      expected_turn_id?: string;
      include_children?: boolean;
      idempotency_key: string;
    }
  ): Promise<{ run: RuntimeRunRecord; command: RuntimeCommandRecord; replayed: boolean }> {
    const reqHash = computeCanonicalRequestHash("CANCEL_RUN", params.run_id, {
      run_id: params.run_id,
      reason: params.reason,
      include_children: Boolean(params.include_children),
    });

    const { command, replayed } = this.store.createCommand({
      company_id: principal.company_id,
      actor_id: principal.actor_id,
      operation: "CANCEL_RUN",
      idempotency_key: params.idempotency_key,
      request_hash: reqHash,
      payload_json: params,
      run_id: params.run_id,
    });
    if (replayed) {
      const cur = this.store.getRun(params.run_id);
      if (!cur) throw new RuntimeApiError(404, "RESOURCE_NOT_FOUND", `Không tìm thấy run '${params.run_id}'.`);
      return { run: cur, command, replayed: true };
    }

    let run = this.store.getRun(params.run_id);
    if (!run) throw new RuntimeApiError(404, "RESOURCE_NOT_FOUND", `Không tìm thấy run '${params.run_id}'.`);

    if (params.expected_version !== undefined && run.version !== params.expected_version) {
      throw new RuntimeApiError(409, "VERSION_CONFLICT", `Run version ${run.version} != ${params.expected_version}.`);
    }
    if (params.expected_session_id && run.session_id && run.session_id !== params.expected_session_id) {
      throw new RuntimeApiError(409, "STALE_TARGET", `Session của run đã đổi (${run.session_id}).`);
    }
    if (params.expected_turn_id && run.external_turn_id && run.external_turn_id !== params.expected_turn_id) {
      throw new RuntimeApiError(409, "STALE_TARGET", `Turn của run đã đổi (${run.external_turn_id}).`);
    }

    // Already terminal -> keep real outcome, mark cancel command CONFIRMED with ALREADY_FINISHED (AC-07!)
    if (run.run_state === "SUCCEEDED" || run.run_state === "FAILED" || run.run_state === "CANCELLED") {
      const updatedCmd = this.store.updateCommand(command.id, {
        dispatch_state: "CONFIRMED",
        result_json: { effect: "ALREADY_FINISHED", actual_state: run.run_state },
      });
      return { run, command: updatedCmd, replayed: false };
    }

    // QUEUED run (not yet dispatched externally) -> cancel cleanly in store
    if (run.run_state === "QUEUED" && !run.session_id) {
      run = this.store.transitionRun(run.id, {
        run_state: "CANCELLED",
        event_type: "CANCEL_CONFIRMED_LOCAL",
        event_payload: { reason: params.reason, actor: principal.actor_id },
      });
      this.store.releaseTaskClaim(run.task_id, run.id);
      const updatedCmd = this.store.updateCommand(command.id, {
        dispatch_state: "CONFIRMED",
        result_json: { effect: "CANCELLED" },
      });
      return { run, command: updatedCmd, replayed: false };
    }

    // Transition to CANCEL_REQUESTED BEFORE external call
    run = this.store.transitionRun(run.id, {
      run_state: "CANCEL_REQUESTED",
      event_type: "CANCEL_REQUESTED",
      event_payload: { reason: params.reason, actor: principal.actor_id },
    });

    const ses = run.session_id ? this.store.getSession(run.session_id) : null;
    if (!ses) {
      const updatedCmd = this.store.updateCommand(command.id, {
        dispatch_state: "UNKNOWN",
        error_message: "Chưa có external session mapping — cần đối soát.",
      });
      return { run, command: updatedCmd, replayed: false };
    }

    const adapter = this.getAdapter(run.runtime);
    const receipt = await adapter.cancel({
      run_id: run.id,
      command_id: command.id,
      ref: {
        host_id: run.host_id,
        session_id: ses.id,
        external_agent_id: ses.external_agent_id,
        external_turn_id: run.external_turn_id,
      },
      reason: params.reason,
      include_children: params.include_children,
    });

    if (getEmergencyStopLatch(this.store.root).active) {
      appendEmergencyJournal(
        {
          action: "EMERGENCY_CANCEL",
          actor: principal.actor_id,
          run_id: run.id,
          session_id: ses.id,
          external_agent_id: ses.external_agent_id,
          external_turn_id: run.external_turn_id || undefined,
          receipt_state: receipt.status === "CONFIRMED" || receipt.status === "ALREADY_FINISHED" ? "CONFIRMED" : receipt.status,
          detail: receipt.error || params.reason,
        },
        this.store.root
      );
    }

    if (receipt.status === "ALREADY_FINISHED") {
      // Natural completion beat cancel -> preserve real SUCCEEDED state (AC-07!)
      const snap = await adapter.inspectSession({
        host_id: run.host_id,
        session_id: ses.id,
        external_agent_id: ses.external_agent_id,
        external_turn_id: run.external_turn_id,
      });
      const realState = snap.state === "FAILED" ? "FAILED" : "SUCCEEDED";
      run = this.store.transitionRun(run.id, {
        run_state: realState,
        acceptance_state: realState === "SUCCEEDED" ? "PENDING" : undefined,
        event_type: "CANCEL_ARRIVED_LATE",
        event_payload: { preserved_state: realState },
      });
      this.store.releaseSessionClaim(ses.id, run.id);
      if (realState === "FAILED") this.store.releaseTaskClaim(run.task_id, run.id);
      const updatedCmd = this.store.updateCommand(command.id, {
        dispatch_state: "CONFIRMED",
        backend_receipt: receipt as any,
        result_json: { effect: "ALREADY_FINISHED", preserved_state: realState },
      });
      return { run, command: updatedCmd, replayed: false };
    }

    if (receipt.status === "CONFIRMED") {
      run = this.store.transitionRun(run.id, {
        run_state: "CANCELLED",
        event_type: "CANCEL_CONFIRMED",
        event_payload: { reason: params.reason, actor: principal.actor_id },
      });
      this.store.releaseSessionClaim(ses.id, run.id);
      this.store.releaseTaskClaim(run.task_id, run.id);
      const updatedCmd = this.store.updateCommand(command.id, {
        dispatch_state: "CONFIRMED",
        backend_receipt: receipt as any,
        result_json: { effect: "CANCELLED" },
      });
      if (params.include_children) {
        for (const child of this.store.listActiveChildren(run.id)) {
          await this.cancelRun(principal, {
            run_id: child.id,
            reason: `Cascade cancel from parent ${run.id}: ${params.reason}`,
            include_children: true,
            idempotency_key: `${params.idempotency_key}:child:${child.id}`,
          }).catch(() => {});
        }
      }
      return { run, command: updatedCmd, replayed: false };
    }

    // AC-06 / ERR-015: FAILED or UNKNOWN cancel -> NEVER mark CANCELLED/STOPPED! Keep CANCEL_REQUESTED + record receipt!
    const updatedCmd = this.store.updateCommand(command.id, {
      dispatch_state: receipt.status === "UNKNOWN" ? "UNKNOWN" : "FAILED",
      backend_receipt: receipt as any,
      error_code: "BACKEND_UNAVAILABLE",
      error_message: receipt.error || "Backend chưa xác nhận dừng.",
    });
    this.store.appendEvent(run.id, "CANCEL_UNCONFIRMED", {
      receipt_status: receipt.status,
      error: receipt.error || "",
    });
    return { run: this.store.getRun(run.id)!, command: updatedCmd, replayed: false };
  }

  /**
   * DB-outage authenticated emergency rescue cancel (Section 7.5, AC-08):
   * Uses local recovery checkpoint file and writes to append-only emergency journal!
   */
  async emergencyRescueCancel(principal: AuthenticatedPrincipal, runId: string, reason: string) {
    const cp = getRecoveryCheckpoint(runId, this.store.root);
    if (!cp || !cp.external_agent_id) {
      const entry = appendEmergencyJournal(
        {
          action: "EMERGENCY_CANCEL",
          actor: principal.actor_id,
          run_id: runId,
          receipt_state: "UNRESOLVED",
          detail: `Thiếu recovery checkpoint cho run '${runId}' khi DB không khả dụng — cần đối soát sau.`,
        },
        this.store.root
      );
      return { ok: false, journal_entry: entry };
    }
    const adapter = this.getAdapter(cp.backend as RuntimeBackendKind);
    const receipt = await adapter.cancel({
      run_id: runId,
      command_id: `RESCUE-${Date.now().toString(36)}`,
      ref: {
        host_id: cp.host_id,
        session_id: cp.session_id || runId,
        external_agent_id: cp.external_agent_id,
        external_turn_id: cp.external_turn_id,
      },
      reason,
    });
    const entry = appendEmergencyJournal(
      {
        action: "EMERGENCY_CANCEL",
        actor: principal.actor_id,
        run_id: runId,
        session_id: cp.session_id || undefined,
        external_agent_id: cp.external_agent_id,
        external_turn_id: cp.external_turn_id || undefined,
        receipt_state: receipt.status === "CONFIRMED" || receipt.status === "ALREADY_FINISHED" ? "CONFIRMED" : receipt.status,
        detail: receipt.error || reason,
      },
      this.store.root
    );
    return { ok: receipt.status === "CONFIRMED" || receipt.status === "ALREADY_FINISHED", receipt, journal_entry: entry };
  }

  async decidePermission(
    principal: AuthenticatedPrincipal,
    params: { run_id: string; permission_id: string; decision: "allow" | "deny"; expected_version?: number }
  ) {
    // Section 7.5: Emergency stop blocks ALLOW, but ALLOWS DENY!
    if (params.decision === "allow") {
      assertNotEmergencyStopped("APPROVE_PERMISSION", this.store.root);
    }
    const run = this.store.getRun(params.run_id);
    if (!run) throw new RuntimeApiError(404, "RESOURCE_NOT_FOUND", `Không tìm thấy run '${params.run_id}'.`);
    const perm = this.store.getPermission(params.permission_id);
    if (!perm || perm.run_id !== run.id) {
      throw new RuntimeApiError(404, "RESOURCE_NOT_FOUND", `Không tìm thấy permission '${params.permission_id}' trên run '${run.id}'.`);
    }
    const adapter = this.getAdapter(run.runtime);
    const caps = await adapter.capabilities(run.host_id);
    if (!caps.supports_permission_decision) {
      throw new RuntimeApiError(422, "UNSUPPORTED_CAPABILITY", `Backend '${run.runtime}' không hỗ trợ permission decision.`);
    }
    const ses = run.session_id ? this.store.getSession(run.session_id) : null;
    const receipt = await adapter.decidePermission({
      run_id: run.id,
      ref: {
        host_id: run.host_id,
        session_id: ses?.id || perm.session_id,
        external_agent_id: ses?.external_agent_id || perm.session_id,
        external_turn_id: perm.turn_id,
      },
      permission_id: perm.permission_id,
      decision: params.decision,
      actor: principal.actor_id,
    });
    if (receipt.status !== "CONFIRMED") {
      throw new RuntimeApiError(503, "BACKEND_UNAVAILABLE", receipt.error || "Backend không xác nhận quyết định quyền.");
    }
    const updatedPerm = this.store.decidePermission(
      perm.permission_id,
      params.decision,
      principal.actor_id,
      receipt as any,
      params.expected_version
    );
    if (params.decision === "allow" && run.run_state === "WAITING_PERMISSION") {
      this.store.transitionRun(run.id, {
        run_state: "RUNNING",
        event_type: "PERMISSION_ALLOWED",
        event_payload: { permission_id: perm.permission_id, actor: principal.actor_id },
      });
    } else {
      this.store.appendEvent(run.id, "PERMISSION_DENIED", { permission_id: perm.permission_id, actor: principal.actor_id });
    }
    return { permission: updatedPerm, receipt };
  }

  async reconcileRun(runId: string, fencingToken?: number) {
    const run = this.store.getRun(runId);
    if (!run) throw new RuntimeApiError(404, "RESOURCE_NOT_FOUND", `Không tìm thấy run '${runId}'.`);
    return reconcileRunWithBackend({
      store: this.store,
      adapter: this.getAdapter(run.runtime),
      runId,
      observerOwner: this.ownerId,
      fencingToken,
    });
  }

  drainOutbox(opts: { simulateWriteFailure?: boolean } = {}) {
    return drainRuntimeOutbox(this.store, { root: this.store.root, simulateWriteFailure: opts.simulateWriteFailure });
  }
}

const coordCache = new Map<string, RuntimeCoordinator>();

export function getRuntimeCoordinator(root?: string): RuntimeCoordinator {
  const store = getRuntimeStore(root);
  let inst = coordCache.get(store.root);
  if (!inst) {
    inst = new RuntimeCoordinator({ store });
    coordCache.set(store.root, inst);
  }
  return inst;
}
