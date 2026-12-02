/**
 * NextAI Runtime Coordinator Core Service (RT-04, RT-05, Sections 7.1–7.5)
 * Owns durable run creation, idempotent command receipts, atomic lease/fencing dispatch,
 * emergency stop enforcement (with DB-outage rescue cancel), permission decisions, and reconciliation.
 */

import fs from "fs";
import path from "path";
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
  authorizeDepartmentAccess,
  authorizeRunAccess,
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

export interface HrPolicyResolver {
  resolve(input: SubmitRunInput): {
    employeeId: string;
    departmentId: string;
    provider: string;
    model: string;
  };
  verifyHandoff(params: { handoffId: string; fromDepartment: string; toDepartment: string }): {
    valid: boolean;
    reason?: string;
  };
}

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
  required_checks?: string[];
  required_artifact_roles?: string[];
}

export class RuntimeCoordinator {
  readonly store: RuntimeStore;
  readonly ownerId: string;
  private adapters = new Map<RuntimeBackendKind, AgentRuntimeAdapter>();
  private hrPolicyResolver?: HrPolicyResolver;

  constructor(
    opts: {
      store?: RuntimeStore;
      ownerId?: string;
      adapters?: Partial<Record<RuntimeBackendKind, AgentRuntimeAdapter>>;
      hrPolicyResolver?: HrPolicyResolver;
    } = {}
  ) {
    this.store = opts.store || getRuntimeStore();
    this.ownerId = opts.ownerId || `coordinator:${process.pid}`;
    this.hrPolicyResolver = opts.hrPolicyResolver;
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

    const normalizedReqChecks = Array.isArray(input.required_checks)
      ? Array.from(new Set(input.required_checks.map((s) => String(s || "").trim()).filter(Boolean))).sort()
      : [];
    const normalizedReqRoles = Array.isArray(input.required_artifact_roles)
      ? Array.from(new Set(input.required_artifact_roles.map((s) => String(s || "").trim()).filter(Boolean))).sort()
      : [];

    // F-09 / PROBE-07: Include ALL semantic execution fields with normalized defaults in canonical idempotency hash!
    const requestHash = computeCanonicalRequestHash("CREATE_RUN", input.task_id, {
      task_id: input.task_id,
      task_revision: input.task_revision || 1,
      runtime: input.runtime,
      host_id: input.host_id || `local-${input.runtime}`,
      department_id: (input.department_id || "").trim(),
      employee_id: (input.employee_id || "").trim(),
      provider: (input.provider || "").trim(),
      model: (input.model || "").trim(),
      effort: (input.effort || "medium").trim(),
      permission_mode: input.permission_mode || "read-only",
      workspace_id: input.workspace_id || null,
      workspace_policy_id: (input.workspace_policy_id || "department-report-readonly").trim(),
      parent_run_id: input.parent_run_id || null,
      origin_run_id: input.origin_run_id || null,
      deadline: input.deadline || null,
      handoff_id: input.handoff_id || null,
      required_checks: normalizedReqChecks,
      required_artifact_roles: normalizedReqRoles,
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
      authorizeRunAccess(principal, existingRun, "CREATE_RUN_REPLAY");
      const claim = this.store.getTaskClaim(existingRun.task_id);
      return { run: existingRun, command: existingCmd, replayed: true, fencing_token: claim?.fencing_token || 1 };
    }

    // Step 2: Emergency Stop blocks ALL new run commands!
    assertNotEmergencyStopped("CREATE_RUN", this.store.root);

    // Step 3: Validate HR employee/department & parent-child depth/cap (AC-16, F-01, F-08)
    const { employeeId, departmentId, provider, model } = this.validateHrAndPolicy(input);
    authorizeDepartmentAccess(principal, departmentId, "CREATE_RUN");

    // Priority 1 & 2 (F-01/F-03/F-08): Resolve workspace & real business task ownership BEFORE creating run!
    if (input.workspace_id) {
      const ws = this.store.getWorkspace(input.workspace_id);
      if (!ws) {
        throw new RuntimeApiError(404, "RESOURCE_NOT_FOUND", `Không tìm thấy workspace '${input.workspace_id}'.`);
      }
      if (ws.lifecycle !== "ACTIVE") {
        throw new RuntimeApiError(409, "DEPENDENCY_ACTIVE", `Workspace '${ws.id}' không còn ACTIVE (${ws.lifecycle}).`);
      }
      // Priority 2: Legacy workspaces with empty department_id MUST still prove department ownership (fail closed!)
      let wsOwnerDept = String(ws.department_id || "").trim();
      if (!wsOwnerDept) {
        const wsRuns = this.store.listRunsByWorkspace(ws.id);
        const runDepts = Array.from(new Set(wsRuns.map((r) => r.department_id).filter(Boolean)));
        if (runDepts.length === 1) {
          wsOwnerDept = runDepts[0];
        } else if (ws.task_id) {
          const inferred = this.lookupBusinessTaskById(ws.task_id);
          if (inferred?.departmentId) wsOwnerDept = inferred.departmentId;
        }
      }
      if (!wsOwnerDept) {
        throw new RuntimeApiError(
          403,
          "SCOPE_DENIED",
          `Workspace cũ '${ws.id}' chưa có thông tin chủ sở hữu phòng ban — từ chối gắn vào run (fail-closed).`
        );
      }
      if (wsOwnerDept !== departmentId) {
        throw new RuntimeApiError(
          403,
          "SCOPE_DENIED",
          `Workspace '${ws.id}' thuộc phòng '${wsOwnerDept}', không khớp phòng '${departmentId}'.`
        );
      }
      if (ws.task_id && ws.task_id !== input.task_id) {
        throw new RuntimeApiError(
          403,
          "POLICY_BLOCKED",
          `Workspace '${ws.id}' được gán cho đầu việc '${ws.task_id}', không khớp đầu việc '${input.task_id}'.`
        );
      }
      if (ws.kind === "SHARED_READONLY" && input.permission_mode && input.permission_mode !== "read-only") {
        throw new RuntimeApiError(
          403,
          "POLICY_BLOCKED",
          `Workspace '${ws.id}' là SHARED_READONLY — cấm chạy ở chế độ '${input.permission_mode}'.`
        );
      }
    }

    const taskMeta = this.resolveBusinessTaskOwnershipAndCriteria(
      input.task_id,
      departmentId,
      employeeId,
      input.task_revision || 1
    );
    const lockedRequiredChecks = Array.from(
      new Set([...(taskMeta.requiredChecks || []), ...normalizedReqChecks])
    ).sort();
    const lockedRequiredRoles = Array.from(
      new Set([...(taskMeta.requiredArtifactRoles || []), ...normalizedReqRoles])
    ).sort();
    const lockedCriteriaVersion = taskMeta.criteriaVersion || 1;

    if (input.parent_run_id) {
      const parent = this.store.getRun(input.parent_run_id);
      if (!parent) {
        throw new RuntimeApiError(404, "RESOURCE_NOT_FOUND", `Không tìm thấy parent_run_id '${input.parent_run_id}'.`);
      }
      // Cross-department spawn requires a VERIFIED active handoff/contract record (AC-16 & F-08!)
      if (parent.department_id && departmentId && parent.department_id !== departmentId) {
        this.assertValidCrossDepartmentHandoff({
          handoffId: input.handoff_id || "",
          fromDepartment: parent.department_id,
          toDepartment: departmentId,
        });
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
        criteria_version: lockedCriteriaVersion,
        required_checks: lockedRequiredChecks,
        required_artifact_roles: lockedRequiredRoles,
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

  private lookupBusinessTaskById(taskId: string): {
    departmentId: string;
    task: any;
  } | null {
    const cfgPath = path.join(
      this.store.root,
      "00-HE-THONG-THONG-TIN-CHUNG",
      "01-DINH-HUONG-TAM-NHIN",
      "company.config.json"
    );
    if (!fs.existsSync(cfgPath)) return null;
    let cfg: any;
    try {
      cfg = JSON.parse(fs.readFileSync(cfgPath, "utf-8"));
    } catch {
      return null;
    }
    const depts: any[] = Array.isArray(cfg?.departments_registry) ? cfg.departments_registry : [];
    for (const d of depts) {
      if (!d?.path) continue;
      const tasksFile = path.join(this.store.root, d.path, "YEU-CAU", "agent_tasks.json");
      if (!fs.existsSync(tasksFile)) continue;
      let parsed: any;
      try {
        parsed = JSON.parse(fs.readFileSync(tasksFile, "utf-8"));
      } catch {
        continue;
      }
      const match = Array.isArray(parsed?.tasks) ? parsed.tasks.find((t: any) => t.task_id === taskId) : null;
      if (match) {
        return {
          departmentId: String(match.department_id || d.id || "").trim(),
          task: match,
        };
      }
    }
    return null;
  }

  private resolveBusinessTaskOwnershipAndCriteria(
    taskId: string,
    departmentId: string,
    employeeId: string,
    requestedRevision: number
  ): { found: boolean; requiredChecks: string[]; requiredArtifactRoles: string[]; criteriaVersion: number } {
    const cfgPath = path.join(
      this.store.root,
      "00-HE-THONG-THONG-TIN-CHUNG",
      "01-DINH-HUONG-TAM-NHIN",
      "company.config.json"
    );
    if (!fs.existsSync(cfgPath)) {
      throw new RuntimeApiError(
        403,
        "POLICY_BLOCKED",
        "Thiếu tệp cấu hình tập đoàn (company.config.json) để xác thực đầu việc nghiệp vụ (fail-closed)."
      );
    }
    const found = this.lookupBusinessTaskById(taskId);
    if (!found) {
      throw new RuntimeApiError(
        404,
        "RESOURCE_NOT_FOUND",
        `Không tìm thấy đầu việc nghiệp vụ '${taskId}' trong sổ YEU-CAU/agent_tasks.json của tập đoàn — từ chối nhận run ngoài sổ bộ.`
      );
    }

    const { departmentId: ownerDept, task: match } = found;
    if (ownerDept && ownerDept !== departmentId) {
      throw new RuntimeApiError(
        403,
        "SCOPE_DENIED",
        `Đầu việc '${taskId}' thuộc phòng '${ownerDept}', không thể giao chạy dưới phòng '${departmentId}'.`
      );
    }

    // Priority 2 & MED-01: Verify requested employee matches task assignee AND fail closed if assignee is blank!
    const assignedCode = String(match.employee_code || "").trim();
    const assignedAgentId = String(match.agent_id || "").trim();
    if (!assignedCode && !assignedAgentId) {
      throw new RuntimeApiError(
        403,
        "POLICY_BLOCKED",
        `Đầu việc '${taskId}' chưa có nhân sự phụ trách hợp lệ (employee_code/agent_id rỗng) — chạy 'npm run tasks:migrate' hoặc phân công nhân sự trước khi chạy.`
      );
    }
    const empClean = String(employeeId || "").trim();
    const assigneeMatches =
      (assignedCode && empClean === assignedCode) || (assignedAgentId && empClean === assignedAgentId);
    if (!assigneeMatches) {
      throw new RuntimeApiError(
        403,
        "POLICY_BLOCKED",
        `Đầu việc '${taskId}' được giao cho '${assignedCode || assignedAgentId}', không khớp nhân sự yêu cầu '${empClean}'.`
      );
    }

    // Priority 2: Require explicit task_revision on business task AND exact match!
    const taskRev = Number(match.task_revision);
    if (!Number.isFinite(taskRev) || taskRev < 1) {
      throw new RuntimeApiError(
        409,
        "VERSION_CONFLICT",
        `Đầu việc '${taskId}' chưa có task_revision hợp lệ (chạy 'npm run tasks:migrate' để chuẩn hóa schema).`
      );
    }
    if (taskRev !== requestedRevision) {
      throw new RuntimeApiError(
        409,
        "VERSION_CONFLICT",
        `Đầu việc '${taskId}' hiện ở task_revision=${taskRev}, không khớp yêu cầu (${requestedRevision}).`
      );
    }

    const reqChecks = Array.isArray(match.required_checks)
      ? match.required_checks.map((s: any) => String(s || "").trim()).filter(Boolean)
      : [];
    const reqRoles = Array.isArray(match.required_artifact_roles)
      ? match.required_artifact_roles.map((s: any) => String(s || "").trim()).filter(Boolean)
      : [];
    const critVer = Number(match.criteria_version || 1);
    return {
      found: true,
      requiredChecks: reqChecks,
      requiredArtifactRoles: reqRoles,
      criteriaVersion: Number.isFinite(critVer) && critVer >= 1 ? critVer : 1,
    };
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

  assertValidCrossDepartmentHandoff(params: { handoffId: string; fromDepartment: string; toDepartment: string }): void {
    const hId = String(params.handoffId || "").trim();
    if (!hId) {
      throw new RuntimeApiError(
        403,
        "POLICY_BLOCKED",
        `Giao việc chéo phòng (${params.fromDepartment} -> ${params.toDepartment}) bắt buộc phải có handoff_id hợp lệ.`
      );
    }

    if (this.hrPolicyResolver) {
      const check = this.hrPolicyResolver.verifyHandoff({
        handoffId: hId,
        fromDepartment: params.fromDepartment,
        toDepartment: params.toDepartment,
      });
      if (!check.valid) {
        throw new RuntimeApiError(
          403,
          "POLICY_BLOCKED",
          check.reason || `handoff_id '${hId}' không hợp lệ cho luồng ${params.fromDepartment} -> ${params.toDepartment}.`
        );
      }
      return;
    }

    const interDir = path.join(this.store.root, "00-HE-THONG-THONG-TIN-CHUNG", "05-LIEN-THONG-LIEN-PHONG");
    const safeId = path.basename(hId);
    if (safeId === hId && !hId.includes("..") && !/[\\/]/.test(hId)) {
      const handoffFile = path.join(interDir, "handoffs", `${safeId}.json`);
      if (fs.existsSync(handoffFile)) {
        let rec: any = null;
        try {
          rec = JSON.parse(fs.readFileSync(handoffFile, "utf-8"));
        } catch {
          throw new RuntimeApiError(403, "POLICY_BLOCKED", `Phiếu bàn giao '${hId}' bị lỗi định dạng JSON.`);
        }
        const status = String(rec?.status || "ACTIVE").toUpperCase();
        if (["CANCELLED", "EXPIRED", "REVOKED", "REJECTED"].includes(status)) {
          throw new RuntimeApiError(403, "POLICY_BLOCKED", `Phiếu bàn giao '${hId}' đã ở trạng thái '${status}', không còn hiệu lực.`);
        }
        if (rec?.expires_at && Date.parse(rec.expires_at) <= Date.now()) {
          throw new RuntimeApiError(403, "POLICY_BLOCKED", `Phiếu bàn giao '${hId}' đã hết hạn (${rec.expires_at}).`);
        }
        const fromOk = rec?.from_department === params.fromDepartment || rec?.from_department === "ALL_DEPARTMENTS";
        const toOk = rec?.to_department === params.toDepartment || rec?.to_department === "ALL_DEPARTMENTS";
        if (!fromOk || !toOk) {
          throw new RuntimeApiError(
            403,
            "POLICY_BLOCKED",
            `Phiếu bàn giao '${hId}' (${rec?.from_department} -> ${rec?.to_department}) không khớp hai bên (${params.fromDepartment} -> ${params.toDepartment}).`
          );
        }
        return;
      }
    }

    // Check corporate INTER_DEPARTMENT_CONTRACTS.json (e.g. CT-01..CT-09)
    const contractsPath = path.join(interDir, "INTER_DEPARTMENT_CONTRACTS.json");
    if (fs.existsSync(contractsPath)) {
      let parsed: any = null;
      try {
        parsed = JSON.parse(fs.readFileSync(contractsPath, "utf-8"));
      } catch {
        throw new RuntimeApiError(403, "POLICY_BLOCKED", "Không đọc được INTER_DEPARTMENT_CONTRACTS.json (fail-closed).");
      }
      const contracts: any[] = Array.isArray(parsed?.contracts) ? parsed.contracts : [];
      const match = contracts.find((c) => c.contract_id === hId);
      if (match) {
        const fromOk = match.from_department === params.fromDepartment || match.from_department === "ALL_DEPARTMENTS";
        const toOk = match.to_department === params.toDepartment || match.to_department === "ALL_DEPARTMENTS";
        if (fromOk && toOk) {
          return;
        }
        throw new RuntimeApiError(
          403,
          "POLICY_BLOCKED",
          `Hợp đồng liên phòng '${hId}' (${match.from_department} -> ${match.to_department}) không cấp phép luồng ${params.fromDepartment} -> ${params.toDepartment}.`
        );
      }
    }

    throw new RuntimeApiError(
      403,
      "POLICY_BLOCKED",
      `Không tìm thấy phiếu bàn giao hoặc hợp đồng liên phòng hợp lệ '${hId}' cho ${params.fromDepartment} -> ${params.toDepartment} (chặn handoff giả).`
    );
  }

  private validateHrAndPolicy(input: SubmitRunInput): {
    employeeId: string;
    departmentId: string;
    provider: string;
    model: string;
  } {
    if (this.hrPolicyResolver) {
      return this.hrPolicyResolver.resolve(input);
    }

    const empId = (input.employee_id || "").trim();
    const deptId = (input.department_id || "").trim();
    if (!empId && !deptId) {
      throw new RuntimeApiError(400, "INVALID_REQUEST", "Bắt buộc cung cấp employee_id hoặc department_id hợp lệ theo policy HR.");
    }

    const cfgPath = path.join(
      this.store.root,
      "00-HE-THONG-THONG-TIN-CHUNG",
      "01-DINH-HUONG-TAM-NHIN",
      "company.config.json"
    );
    const hasCompanyConfig = fs.existsSync(cfgPath);

    // Pure isolated mock harness without a company config tree (never available on native/paseo production runtimes!)
    if (!hasCompanyConfig && input.runtime === "mock") {
      if (!empId || !deptId) {
        throw new RuntimeApiError(400, "INVALID_REQUEST", "Mock isolated run yêu cầu đủ employee_id và department_id.");
      }
      return {
        employeeId: empId,
        departmentId: deptId,
        provider: input.provider || "antigravity",
        model: input.model || "gemini-4-neon-medium",
      };
    }

    // F-08 FAIL-CLOSED: Production runtimes & all corporate roots MUST load company.config.json + department manifests!
    if (!hasCompanyConfig) {
      throw new RuntimeApiError(
        403,
        "POLICY_BLOCKED",
        `Không tìm thấy company.config.json tại '${this.store.root}' — chặn tạo run theo nguyên tắc fail-closed (CT-08).`
      );
    }

    let cfg: any;
    try {
      cfg = JSON.parse(fs.readFileSync(cfgPath, "utf-8"));
    } catch (err: any) {
      throw new RuntimeApiError(
        403,
        "POLICY_BLOCKED",
        `Lỗi đọc company.config.json (fail-closed CT-08): ${String(err?.message || err).slice(0, 160)}`
      );
    }

    const departments: any[] = Array.isArray(cfg?.departments_registry) ? cfg.departments_registry : [];
    if (departments.length === 0) {
      throw new RuntimeApiError(403, "POLICY_BLOCKED", "Danh mục phòng ban rỗng trong company.config.json (fail-closed CT-08).");
    }

    const agents: Array<{
      id: string;
      employee_code: string;
      display_name: string;
      department_id: string;
      ai_provider: string;
      ai_model: string;
    }> = [];

    for (const d of departments) {
      if (!d?.path) continue;
      const manifestPath = path.join(this.store.root, d.path, "department.manifest.json");
      if (!fs.existsSync(manifestPath)) continue;
      let m: any;
      try {
        m = JSON.parse(fs.readFileSync(manifestPath, "utf-8"));
      } catch (err: any) {
        throw new RuntimeApiError(
          403,
          "POLICY_BLOCKED",
          `Lỗi đọc department.manifest.json của '${d.id}' (fail-closed CT-08): ${String(err?.message || err).slice(0, 140)}`
        );
      }
      for (const ag of Array.isArray(m?.agents) ? m.agents : []) {
        agents.push({
          id: String(ag.id || ""),
          employee_code: String(ag.employee_code || ag.id || ""),
          display_name: String(ag.display_name || ""),
          department_id: String(ag.department_id || d.id),
          ai_provider: String(ag.ai_provider || ""),
          ai_model: String(ag.ai_model || ""),
        });
      }
    }

    if (agents.length === 0) {
      throw new RuntimeApiError(403, "POLICY_BLOCKED", "Sổ bộ nhân sự AI rỗng — chặn tạo run (fail-closed CT-08).");
    }

    let resolvedDept: any = null;
    if (deptId) {
      resolvedDept = departments.find((d) => d.id === deptId || d.code === deptId);
      if (!resolvedDept) {
        throw new RuntimeApiError(403, "POLICY_BLOCKED", `Phòng ban '${deptId}' không tồn tại trong company.config.json.`);
      }
    }

    let foundAgent: (typeof agents)[number] | undefined;
    if (empId) {
      foundAgent = agents.find((a) => a.employee_code === empId || a.id === empId || a.display_name === empId);
      if (!foundAgent) {
        throw new RuntimeApiError(
          403,
          "POLICY_BLOCKED",
          `Nhân sự '${empId}' không tồn tại trong sổ bộ HR chính thức (CT-08: cấm sinh nhân sự ngầm hoặc tiền tố giả).`
        );
      }
      // F-08: Validate employee-department membership strictly!
      if (resolvedDept && foundAgent.department_id !== resolvedDept.id) {
        throw new RuntimeApiError(
          403,
          "POLICY_BLOCKED",
          `Nhân sự '${foundAgent.employee_code}' thuộc phòng '${foundAgent.department_id}', không thuộc phòng '${resolvedDept.id}'.`
        );
      }
    } else if (resolvedDept) {
      foundAgent = agents.find((a) => a.department_id === resolvedDept.id);
      if (!foundAgent) {
        throw new RuntimeApiError(
          403,
          "POLICY_BLOCKED",
          `Phòng ban '${resolvedDept.id}' chưa có nhân sự AI nào trong sổ bộ HR (CT-08).`
        );
      }
    }

    if (!foundAgent) {
      throw new RuntimeApiError(403, "POLICY_BLOCKED", "Không xác định được nhân sự AI hợp lệ trong sổ bộ HR.");
    }

    const finalDeptId = resolvedDept ? String(resolvedDept.id) : foundAgent.department_id;
    const assignedProvider = foundAgent.ai_provider || "antigravity";
    const assignedModel = foundAgent.ai_model || "gemini-4-neon-medium";
    const reqProvider = (input.provider || "").trim();
    const reqModel = (input.model || "").trim();

    // F-08: Validate explicit provider/model override against corporate ai_providers_registry.json when present!
    if ((reqProvider && reqProvider !== assignedProvider) || (reqModel && reqModel !== assignedModel)) {
      const provRegPath = path.join(this.store.root, "00-TAI-NGUYEN-TAP-DOAN", "TOOLS", "ai_providers_registry.json");
      if (fs.existsSync(provRegPath)) {
        let reg: any;
        try {
          reg = JSON.parse(fs.readFileSync(provRegPath, "utf-8"));
        } catch {
          throw new RuntimeApiError(403, "POLICY_BLOCKED", "Lỗi đọc ai_providers_registry.json (fail-closed routing).");
        }
        const providers: any[] = Array.isArray(reg?.providers) ? reg.providers : [];
        if (reqProvider) {
          const provMatch = providers.find(
            (p) =>
              p.id === reqProvider ||
              p.cli_command === reqProvider ||
              (reqProvider === "antigravity" && p.id === "google")
          );
          if (!provMatch) {
            throw new RuntimeApiError(
              403,
              "POLICY_BLOCKED",
              `Provider '${reqProvider}' không tồn tại trong ai_providers_registry.json.`
            );
          }
          if (reqModel) {
            const models: any[] = Array.isArray(provMatch.models) ? provMatch.models : [];
            if (models.length > 0 && !models.some((m) => m.id === reqModel)) {
              throw new RuntimeApiError(
                403,
                "POLICY_BLOCKED",
                `Model '${reqModel}' không nằm trong danh mục được cấp phép của provider '${reqProvider}'.`
              );
            }
          }
        } else if (reqModel) {
          const allModels = providers.flatMap((p) => (Array.isArray(p.models) ? p.models : []));
          if (allModels.length > 0 && !allModels.some((m) => m.id === reqModel)) {
            throw new RuntimeApiError(
              403,
              "POLICY_BLOCKED",
              `Model '${reqModel}' không nằm trong ai_providers_registry.json.`
            );
          }
        }
      }
    }

    return {
      employeeId: foundAgent.employee_code || foundAgent.id,
      departmentId: finalDeptId,
      provider: reqProvider || assignedProvider,
      model: reqModel || assignedModel,
    };
  }

  /**
   * Executes a QUEUED run with fencing-token protection, emergency-stop pre-check,
   * capability check, recovery checkpointing, and zero-blind-retry semantics!
   */
  async dispatchRun(
    runId: string,
    commandId: string,
    fencingToken: number,
    opts: { throwOnCapacity?: boolean } = {}
  ): Promise<RuntimeRunRecord> {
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
        owner_id: this.ownerId,
        event_type: "CAPABILITY_REJECTED",
      });
      this.store.releaseTaskClaim(run.task_id, run.id);
      return failed;
    }

    // F-07 / PROBE-08: Atomically reserve a concurrency slot (QUEUED -> STARTING) inside BEGIN IMMEDIATE!
    const slot = this.store.reserveDispatchSlot({
      run_id: runId,
      task_id: run.task_id,
      owner_id: this.ownerId,
      fencing_token: fencingToken,
      max_concurrent: RUNTIME_LIMITS.max_concurrent_runs,
      throw_on_capacity: opts.throwOnCapacity,
    });
    if (!slot.acquired) {
      // Backpressure queue: keep run safely QUEUED until an active slot frees up!
      return slot.run;
    }
    let curRun = slot.run;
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
      task_id: curRun.task_id,
      department_id: curRun.department_id,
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
        expected_version: curRun.version,
        fencing_token: fencingToken,
        owner_id: this.ownerId,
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
        expected_version: curRun.version,
        fencing_token: fencingToken,
        owner_id: this.ownerId,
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
      expected_version: curRun.version,
      fencing_token: fencingToken,
      owner_id: this.ownerId,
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
    let run = this.store.getRun(params.run_id);
    if (!run) throw new RuntimeApiError(404, "RESOURCE_NOT_FOUND", `Không tìm thấy run '${params.run_id}'.`);
    authorizeRunAccess(principal, run, "CANCEL_RUN");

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

    // CRIT-05: QUEUED local cancel shortcut MUST use CAS expected_version inside a transaction!
    // If a worker raced and promoted QUEUED -> STARTING (bumping version), fall through to CANCEL_REQUESTED
    // instead of falsely cancelling & deleting the claim while backend work is starting!
    if (run.run_state === "QUEUED" && !run.session_id) {
      const targetRunId = run.id;
      const expectedQueuedVersion = run.version;
      let localCancelled = false;
      try {
        this.store.withTransaction(() => {
          const fresh = this.store.getRun(targetRunId);
          if (!fresh || fresh.run_state !== "QUEUED" || fresh.session_id || fresh.version !== expectedQueuedVersion) {
            throw new RuntimeApiError(409, "VERSION_CONFLICT", "Run state changed concurrently before local QUEUED cancel.");
          }
          run = this.store.transitionRun(fresh.id, {
            run_state: "CANCELLED",
            expected_version: fresh.version,
            event_type: "CANCEL_CONFIRMED_LOCAL",
            event_payload: { reason: params.reason, actor: principal.actor_id },
          });
          this.store.releaseTaskClaim(run.task_id, run.id);
          localCancelled = true;
        });
      } catch (err) {
        if (err instanceof RuntimeApiError && err.code === "VERSION_CONFLICT") {
          const latest = this.store.getRun(targetRunId);
          if (!latest) throw new RuntimeApiError(404, "RESOURCE_NOT_FOUND", `Không tìm thấy run '${targetRunId}'.`);
          run = latest;
          if (run.run_state === "SUCCEEDED" || run.run_state === "FAILED" || run.run_state === "CANCELLED") {
            const updatedCmd = this.store.updateCommand(command.id, {
              dispatch_state: "CONFIRMED",
              result_json: { effect: "ALREADY_FINISHED", actual_state: run.run_state },
            });
            return { run, command: updatedCmd, replayed: false };
          }
          // Fall through below to transition STARTING/RUNNING -> CANCEL_REQUESTED safely!
        } else {
          throw err;
        }
      }
      if (localCancelled) {
        const updatedCmd = this.store.updateCommand(command.id, {
          dispatch_state: "CONFIRMED",
          result_json: { effect: "CANCELLED" },
        });
        return { run, command: updatedCmd, replayed: false };
      }
    }

    // Transition to CANCEL_REQUESTED BEFORE external call
    run = this.store.transitionRun(run.id, {
      run_state: "CANCEL_REQUESTED",
      event_type: "CANCEL_REQUESTED",
      event_payload: { reason: params.reason, actor: principal.actor_id },
    });

    const ses = run.session_id ? this.store.getSession(run.session_id) : null;
    if (!ses) {
      // Priority 3: Persist cancel intent cleanly so reconcile/worker forwards cancel as soon as backend job is discovered!
      const updatedCmd = this.store.updateCommand(command.id, {
        dispatch_state: "UNKNOWN",
        result_json: {
          pending_backend_cancel: true,
          reason: params.reason,
          include_children: Boolean(params.include_children),
          requested_by: principal.actor_id,
        },
        error_message: "Chưa có external session mapping — đã lưu ý định hủy để chuyển tiếp ngay khi đối soát tìm thấy job.",
      });
      this.store.appendEvent(run.id, "CANCEL_INTENT_PERSISTED_PRE_SESSION", {
        command_id: command.id,
        reason: params.reason,
        actor: principal.actor_id,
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
      // Natural completion beat cancel -> ONLY trust explicit COMPLETED/FAILED/CANCELLED; NEVER coerce UNKNOWN to SUCCEEDED!
      const snap = await adapter.inspectSession({
        host_id: run.host_id,
        session_id: ses.id,
        external_agent_id: ses.external_agent_id,
        external_turn_id: run.external_turn_id,
      });
      if (snap.state !== "COMPLETED" && snap.state !== "FAILED" && snap.state !== "CANCELLED") {
        // HIGH-05: Keep CANCEL_REQUESTED + STALE (NEVER downgrade CANCEL_REQUESTED to RECONCILING where cancel intent can be lost!)
        run = this.store.transitionRun(run.id, {
          run_state: "CANCEL_REQUESTED",
          observation_state: "STALE",
          event_type: "CANCEL_RECONCILE_INDETERMINATE",
          event_payload: { observed_state: snap.state },
        });
        const updatedCmd = this.store.updateCommand(command.id, {
          dispatch_state: "UNKNOWN",
          backend_receipt: receipt as any,
          error_message: `Backend trả ALREADY_FINISHED nhưng inspect trả '${snap.state}' — giữ CANCEL_REQUESTED/STALE, không tự suy diễn SUCCEEDED.`,
        });
        return { run, command: updatedCmd, replayed: false };
      }
      const realState =
        snap.state === "FAILED" ? "FAILED" : snap.state === "CANCELLED" ? "CANCELLED" : "SUCCEEDED";
      run = this.store.transitionRun(run.id, {
        run_state: realState,
        acceptance_state: realState === "SUCCEEDED" ? "PENDING" : undefined,
        event_type: "CANCEL_ARRIVED_LATE",
        event_payload: { preserved_state: realState, backend_state: snap.state },
      });
      this.store.releaseSessionClaim(ses.id, run.id);
      if (realState === "FAILED" || realState === "CANCELLED") this.store.releaseTaskClaim(run.task_id, run.id);
      const updatedCmd = this.store.updateCommand(command.id, {
        dispatch_state: "CONFIRMED",
        backend_receipt: receipt as any,
        result_json: { effect: "ALREADY_FINISHED", preserved_state: realState },
      });
      return { run, command: updatedCmd, replayed: false };
    }

    if (receipt.status === "ACCEPTED") {
      // v2.4 Finding #5: Backend accepted stop signal, waiting for actual process exit -> keep CANCEL_REQUESTED!
      const updatedCmd = this.store.updateCommand(command.id, {
        dispatch_state: "WAITING_EXTERNAL",
        backend_receipt: receipt as any,
        result_json: { effect: "CANCEL_ACCEPTED_AWAITING_EXIT" },
      });
      this.store.appendEvent(run.id, "CANCEL_ACCEPTED_AWAITING_EXIT", {
        reason: params.reason,
        actor: principal.actor_id,
      });
      if (params.include_children) {
        const parentRunId = run.id;
        for (const child of this.store.listActiveChildren(parentRunId)) {
          await this.cancelRun(principal, {
            run_id: child.id,
            reason: `Cascade cancel from parent ${parentRunId}: ${params.reason}`,
            include_children: true,
            idempotency_key: `${params.idempotency_key}:child:${child.id}`,
          }).catch((childErr) => {
            this.store.appendEvent(parentRunId, "CHILD_CANCEL_FAILED", {
              child_run_id: child.id,
              error: childErr instanceof Error ? childErr.message : String(childErr),
            });
          });
        }
      }
      return { run, command: updatedCmd, replayed: false };
    }

    if (receipt.status === "CONFIRMED") {
      // Re-verify run is still in CANCEL_REQUESTED after external I/O before transitioning to CANCELLED!
      const fresh = this.store.getRun(run.id);
      // LOW-02: Return early without emitting duplicate CANCEL_CONFIRMED if already CANCELLED concurrently!
      if (fresh && fresh.run_state === "CANCELLED") {
        const updatedCmd = this.store.updateCommand(command.id, {
          dispatch_state: "CONFIRMED",
          backend_receipt: receipt as any,
          result_json: { effect: "ALREADY_CANCELLED" },
        });
        return { run: fresh, command: updatedCmd, replayed: false };
      }
      if (fresh && fresh.run_state !== "CANCEL_REQUESTED") {
        const updatedCmd = this.store.updateCommand(command.id, {
          dispatch_state: "UNKNOWN",
          backend_receipt: receipt as any,
          error_message: `Trạng thái run đã đổi sang ${fresh.run_state} trong lúc chờ hủy.`,
        });
        return { run: fresh, command: updatedCmd, replayed: false };
      }
      run = this.store.transitionRun(run.id, {
        run_state: "CANCELLED",
        expected_version: fresh?.version,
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
        const parentRunId = run.id;
        for (const child of this.store.listActiveChildren(parentRunId)) {
          await this.cancelRun(principal, {
            run_id: child.id,
            reason: `Cascade cancel from parent ${parentRunId}: ${params.reason}`,
            include_children: true,
            idempotency_key: `${params.idempotency_key}:child:${child.id}`,
          }).catch((childErr) => {
            this.store.appendEvent(parentRunId, "CHILD_CANCEL_FAILED", {
              child_run_id: child.id,
              error: childErr instanceof Error ? childErr.message : String(childErr),
            });
          });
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
    authorizeRunAccess(principal, run, "DECIDE_PERMISSION");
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

  async reconcileRun(runId: string, fencingToken?: number, principal?: AuthenticatedPrincipal) {
    const run = this.store.getRun(runId);
    if (!run) throw new RuntimeApiError(404, "RESOURCE_NOT_FOUND", `Không tìm thấy run '${runId}'.`);
    if (principal) {
      authorizeRunAccess(principal, run, "RECONCILE_RUN");
    }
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
