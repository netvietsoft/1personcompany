/**
 * Coordinated Domain JSON Writer & Outbox Projector (RT-03, AC-13, F-04)
 * - Acquires a cross-process file lock (atomic `wx` lockfile with stale-lock reaper) before mutating agent_tasks.json
 * - Returns explicit typed outcomes: APPLIED | ALREADY_APPLIED | RETRYABLE_FAILURE | CONFLICT | PERMANENT_FAILURE
 * - NEVER marks APPLIED when target business file or task_id is missing (closes PROBE-06)!
 * - Verifies read-back of written JSON (`applied_operations` + `last_projected_run_id`) before marking APPLIED
 *   and releasing the held `runtime_claims` row!
 * - Rejects stale attempt receipts (`attempt_no < last_projected_attempt_no`) as CONFLICT.
 */

import fs from "fs";
import path from "path";
import { readJsonSafe, writeJsonSafe } from "../corp-service";
import type { RuntimeStore } from "./store";

const LOCK_STALE_MS = 15_000;

export type ProjectionOutcome =
  | "APPLIED"
  | "ALREADY_APPLIED"
  | "RETRYABLE_FAILURE"
  | "CONFLICT"
  | "PERMANENT_FAILURE";

export interface ProjectionItemResult {
  operation_id: string;
  outcome: ProjectionOutcome;
  target_path?: string;
  reason?: string;
}

export function withFileLock<T>(targetPath: string, fn: () => T): T {
  const lockPath = `${targetPath}.lock`;
  fs.mkdirSync(path.dirname(lockPath), { recursive: true });
  const deadline = Date.now() + 5000;
  let fd: number | null = null;

  while (Date.now() < deadline) {
    try {
      fd = fs.openSync(lockPath, "wx");
      fs.writeFileSync(fd, JSON.stringify({ pid: process.pid, at: Date.now() }), "utf-8");
      break;
    } catch (err: any) {
      if (err?.code !== "EEXIST") throw err;
      try {
        const st = fs.statSync(lockPath);
        if (Date.now() - st.mtimeMs > LOCK_STALE_MS) {
          fs.unlinkSync(lockPath);
          continue;
        }
      } catch {}
      // Synchronous micro-wait via Atomics.wait
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 25);
    }
  }

  if (fd === null) {
    throw new Error(`Could not acquire domain JSON lock for ${path.basename(targetPath)} within 5s.`);
  }

  try {
    return fn();
  } finally {
    try {
      fs.closeSync(fd);
    } catch {}
    try {
      fs.unlinkSync(lockPath);
    } catch {}
  }
}

function nowVnStr(): string {
  const vn = new Date(Date.now() + 7 * 60 * 60 * 1000);
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${vn.getUTCFullYear()}-${pad(vn.getUTCMonth() + 1)}-${pad(vn.getUTCDate())} ${pad(vn.getUTCHours())}:${pad(vn.getUTCMinutes())}:${pad(vn.getUTCSeconds())}`;
}

function nowDmyVn(): string {
  const vn = new Date(Date.now() + 7 * 60 * 60 * 1000);
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${pad(vn.getUTCDate())}_${pad(vn.getUTCMonth() + 1)}_${vn.getUTCFullYear()}`;
}

function projectHrAndPostTaskLedgers(
  root: string,
  task: Record<string, any>,
  payload: Record<string, any>,
  operationId: string,
  primaryArtifactPath: string
): void {
  const decision = String(payload.decision || "");
  if (decision !== "PASSED" && decision !== "FAILED") return;

  const cfgCandidates = [
    path.join(root, "00-HE-THONG-THONG-TIN-CHUNG", "01-DINH-HUONG-TAM-NHIN", "company.config.json"),
    path.join(root, "company.config.json"),
  ];
  const cfgPath = cfgCandidates.find((p) => fs.existsSync(p));
  if (!cfgPath) return;

  const cfg = readJsonSafe<any>(cfgPath, { departments_registry: [] });
  const depts: any[] = Array.isArray(cfg.departments_registry) ? cfg.departments_registry : [];
  const dept = depts.find(
    (d) => d.id === task.department_id || d.id === payload.department_id || d.code === task.department_id
  );
  const deptId = String(dept?.id || task.department_id || payload.department_id || "orch-san-pham-cong-nghe");
  const deptName = String(dept?.name || task.department_name || deptId);
  const ts = nowVnStr();
  const dmy = nowDmyVn();
  const runId = String(payload.run_id || task.last_projected_run_id || "");
  const acceptanceId = String(payload.acceptance_id || "");
  const reviewer = String(payload.actor || "chairman");
  const newStatus = decision === "PASSED" ? "COMPLETED" : "AGENT_ERROR";

  // 1. Project idempotently to HR Activity Log (PHÒNG NHÂN SỰ/BAO-CAO/ACTION_ACTIVITY_LOG.json)
  const hrLogPath = path.join(root, "TỔNG GIÁM ĐỐC (CEO)", "PHÒNG NHÂN SỰ", "BAO-CAO", "ACTION_ACTIVITY_LOG.json");
  const hasCorpLayout = fs.existsSync(path.join(root, "00-HE-THONG-THONG-TIN-CHUNG"));
  if (hasCorpLayout || fs.existsSync(path.dirname(hrLogPath))) {
    fs.mkdirSync(path.dirname(hrLogPath), { recursive: true });
    withFileLock(hrLogPath, () => {
      const hrData = readJsonSafe<{ logs: any[] }>(hrLogPath, { logs: [] });
      const logs = Array.isArray(hrData.logs) ? hrData.logs : [];
      const dup = logs.some((l) => l.operation_id === operationId || (acceptanceId && l.acceptance_id === acceptanceId));
      if (!dup) {
        logs.unshift({
          operation_id: operationId,
          task_id: task.task_id,
          run_id: runId,
          acceptance_id: acceptanceId,
          agent_id: task.agent_id || "",
          employee_code: task.employee_code || "",
          display_name: task.agent_display_name || task.employee_code || "",
          department_id: deptId,
          department_name: deptName,
          previous_status: "IN_PROGRESS",
          new_status: newStatus,
          action_note: `[${task.task_id} · ${runId}] Nghiệm thu ${decision} (${acceptanceId}) bởi ${reviewer}${primaryArtifactPath ? ` · ${primaryArtifactPath}` : ""}`,
          actor: reviewer,
          created_at: ts,
        });
        writeJsonSafe(hrLogPath, { logs: logs.slice(0, 300) });
      }
    });
  }

  // 2. Project idempotently to 6-Item Post-Task Compliance Ledgers (TASK_EXECUTION_LOGS + CORPORATE_MEMORY + LESSONS_LEARNED + dept POST_TASK_LOGS)
  const ledgerDir = path.join(root, "00-HE-THONG-THONG-TIN-CHUNG", "06-KY-UC-VA-KINH-NGHIEM");
  if (hasCorpLayout || fs.existsSync(ledgerDir)) {
    fs.mkdirSync(ledgerDir, { recursive: true });
    const centralLogPath = path.join(ledgerDir, "TASK_EXECUTION_LOGS.jsonl");
    const centralMemPath = path.join(ledgerDir, "CORPORATE_MEMORY.jsonl");
    const lessonsPath = path.join(ledgerDir, "LESSONS_LEARNED.json");
    const recordId = `POST-${operationId.slice(-14).replace(/[^A-Za-z0-9]/g, "")}`;
    const record = {
      record_id: recordId,
      operation_id: operationId,
      timestamp: ts,
      date_dmy: dmy,
      department_id: deptId,
      department_name: deptName,
      agent: `${task.employee_code || "NV-AI"}-${task.agent_display_name || task.agent_id || "Agent"}`,
      task_id: task.task_id,
      run_id: runId,
      acceptance_id: acceptanceId,
      reviewer_actor: reviewer,
      status: newStatus,
      model_used: task.executed_model || "runtime-v2-native",
      output_file: primaryArtifactPath,
      filename_compliant: true,
      summary: `[Runtime v2 ${decision}] ${task.title || task.task_id} (run=${runId}, acceptance=${acceptanceId}, reviewer=${reviewer})`,
      memory: `Task ${task.task_id} / Run ${runId} đã nghiệm thu ${decision} bởi ${reviewer}. Artifact chính: ${primaryArtifactPath || "N/A"}.`,
      error: decision === "FAILED" ? String(payload.reason || "ACCEPTANCE_FAILED") : "NONE",
      distilled_error_id: null,
      lesson_learned:
        decision === "PASSED"
          ? `Nghiệm thu độc lập ${acceptanceId} cho ${task.task_id} (${runId}) hoàn tất đầy đủ biên nhận & đồng bộ HR/hậu kiểm.`
          : `Đầu việc ${task.task_id} (${runId}) chưa đạt nghiệm thu: ${payload.reason || "kiểm tra lại tiêu chí"}.`,
    };

    withFileLock(centralLogPath, () => {
      // R2-HIGH-03: Check idempotency INDEPENDENTLY per ledger file so a partial crash finishes remaining ledgers on retry!
      const hasEntry = (text: string) =>
        text.includes(operationId) || (Boolean(acceptanceId) && text.includes(acceptanceId));

      const execText = fs.existsSync(centralLogPath) ? fs.readFileSync(centralLogPath, "utf-8") : "";
      if (!hasEntry(execText)) {
        fs.appendFileSync(centralLogPath, JSON.stringify(record) + "\n", "utf-8");
      }

      const memText = fs.existsSync(centralMemPath) ? fs.readFileSync(centralMemPath, "utf-8") : "";
      if (!hasEntry(memText)) {
        fs.appendFileSync(
          centralMemPath,
          JSON.stringify({
            timestamp: ts,
            operation_id: operationId,
            department_id: deptId,
            agent: record.agent,
            task_id: task.task_id,
            run_id: runId,
            acceptance_id: acceptanceId,
            memory: record.memory,
          }) + "\n",
          "utf-8"
        );
      }

      if (dept?.path) {
        const deptLogPath = path.join(root, dept.path, "BAO-CAO", "POST_TASK_LOGS.jsonl");
        withFileLock(deptLogPath, () => {
          fs.mkdirSync(path.dirname(deptLogPath), { recursive: true });
          const deptText = fs.existsSync(deptLogPath) ? fs.readFileSync(deptLogPath, "utf-8") : "";
          if (!hasEntry(deptText)) {
            fs.appendFileSync(deptLogPath, JSON.stringify(record) + "\n", "utf-8");
          }
        });
      }

      const lessonsStore = readJsonSafe<{ schema_version: string; lessons: any[] }>(lessonsPath, {
        schema_version: "1.0.0",
        lessons: [],
      });
      const lessons = Array.isArray(lessonsStore.lessons) ? lessonsStore.lessons : [];
      if (!lessons.some((l) => l.operation_id === operationId || (acceptanceId && l.acceptance_id === acceptanceId))) {
        lessons.push({
          lesson_id: `LSN-${String(lessons.length + 1).padStart(3, "0")}`,
          operation_id: operationId,
          acceptance_id: acceptanceId || undefined,
          timestamp: ts,
          department_id: deptId,
          department_name: deptName,
          agent: record.agent,
          task_id: task.task_id,
          run_id: runId,
          lesson: record.lesson_learned,
          related_error: record.error,
          distilled_error_id: null,
        });
        writeJsonSafe(lessonsPath, { ...lessonsStore, lessons });
      }
    });
  }
}

function locateTaskJsonFile(root: string, taskId: string, departmentId?: string): { targetPath: string; reason?: string } {
  const cfgCandidates = [
    path.join(root, "00-HE-THONG-THONG-TIN-CHUNG", "01-DINH-HUONG-TAM-NHIN", "company.config.json"),
    path.join(root, "company.config.json"),
  ];
  const cfgPath = cfgCandidates.find((p) => fs.existsSync(p));
  if (cfgPath) {
    const cfg = readJsonSafe<any>(cfgPath, { departments_registry: [] });
    const depts: any[] = Array.isArray(cfg.departments_registry) ? cfg.departments_registry : [];
    const deptKey = String(departmentId || "").trim();

    // Priority 1 (F-01/F-04): NEVER fall through to another department's agent_tasks.json when run owns a department!
    if (deptKey) {
      const ownedDept = depts.find((d) => d.id === deptKey || d.code === deptKey);
      if (!ownedDept || !ownedDept.path) {
        return {
          targetPath: "",
          reason: `Phòng ban sở hữu '${deptKey}' không tồn tại trong company.config.json (chặn chiếu chéo phòng).`,
        };
      }
      const candidate = path.join(root, ownedDept.path, "YEU-CAU", "agent_tasks.json");
      if (!fs.existsSync(candidate)) {
        return {
          targetPath: "",
          reason: `Không tìm thấy tệp YEU-CAU/agent_tasks.json trong đúng phòng '${ownedDept.id}' cho task '${taskId}'.`,
        };
      }
      return { targetPath: candidate };
    }

    // Only when no department_id is attached at all (legacy outbox), scan departments
    for (const d of depts) {
      if (!d?.path) continue;
      const candidate = path.join(root, d.path, "YEU-CAU", "agent_tasks.json");
      if (!fs.existsSync(candidate)) continue;
      const s = readJsonSafe<any>(candidate, { tasks: [] });
      if ((s.tasks || []).some((t: any) => t.task_id === taskId)) {
        return { targetPath: candidate };
      }
    }
    return {
      targetPath: "",
      reason: `Không tìm thấy tệp YEU-CAU/agent_tasks.json nào theo company.config.json cho task '${taskId}'.`,
    };
  }

  // Pure isolated fixture without company.config.json: require explicit root/agent_tasks.json to exist!
  const fixturePath = path.join(root, "agent_tasks.json");
  if (fs.existsSync(fixturePath)) {
    return { targetPath: fixturePath };
  }
  return {
    targetPath: "",
    reason: `Không tìm thấy tệp nghiệp vụ agent_tasks.json nào trong '${root}' cho task '${taskId}' — giữ PENDING để đối soát.`,
  };
}

/**
 * Processes pending outbox rows idempotently into department agent_tasks.json.
 * Supports test fault injection via `opts.simulateWriteFailure`.
 */
/** 21/12/2026 review: epoch invalidation AND "awaiting acceptance" projections must keep the task claim (no duplicate dispatch). */
function decisionKeepsTaskClaim(decision: string): boolean {
  return decision === "INVALIDATED_BY_EPOCH" || decision === "RUN_PENDING_ACCEPTANCE";
}

export function drainRuntimeOutbox(
  store: RuntimeStore,
  opts: { root?: string; simulateWriteFailure?: boolean } = {}
): {
  applied: number;
  failed: number;
  conflicts: number;
  permanent_failures: number;
  skipped_already_applied: number;
  details: ProjectionItemResult[];
} {
  const root = opts.root || store.root;
  const pending = store.listPendingOutbox(50);
  let applied = 0;
  let failed = 0;
  let conflicts = 0;
  let permanentFailures = 0;
  let skipped = 0;
  const details: ProjectionItemResult[] = [];

  for (const op of pending) {
    if (store.isOperationApplied(op.operation_id)) {
      store.markOutboxApplied(op.operation_id, op.target);
      // HIGH-05: NEVER release task claim on INVALIDATED_BY_EPOCH in already-applied fast-path!
      const alreadyDec = String(op.payload?.decision || "");
      if (
        !decisionKeepsTaskClaim(alreadyDec) &&
        op.payload?.task_id &&
        op.payload?.run_id &&
        !store.hasPendingOutboxForAggregate(String(op.payload.task_id))
      ) {
        store.releaseTaskClaim(String(op.payload.task_id), String(op.payload.run_id));
      }
      skipped++;
      details.push({ operation_id: op.operation_id, outcome: "ALREADY_APPLIED" });
      continue;
    }

    try {
      if (opts.simulateWriteFailure) {
        throw new Error("Simulated domain JSON write failure (AC-13 fault injection)");
      }

      if (op.target === "AGENT_TASK_PROJECTION") {
        let primaryArtifactPath = "";
        if (op.payload?.run_id) {
          try {
            const arts = store.listArtifactsForRun(String(op.payload.run_id));
            // V25-R2-MED-02: Prefer the NEWEST active, valid, non-superseded primary_report!
            const newestFirst = [...arts].reverse();
            const primary =
              newestFirst.find(
                (a) =>
                  a.validation_result?.valid &&
                  !(a.validation_result as any)?.superseded_by_epoch &&
                  (a.artifact_role || "primary_report") === "primary_report"
              ) ||
              newestFirst.find((a) => a.validation_result?.valid && !(a.validation_result as any)?.superseded_by_epoch);
            if (primary) primaryArtifactPath = primary.output_relative_path;
          } catch {}
        }
        const res = applyTaskProjection(root, op.payload, op.operation_id, primaryArtifactPath);
        details.push(res);

        if (res.outcome === "APPLIED" || res.outcome === "ALREADY_APPLIED") {
          // R2-HIGH-03: ALWAYS invoke idempotent HR & 6-item ledger projection OUTSIDE targetPath lock
          // BEFORE marking runtime_outbox = 'APPLIED' (including retries after ALREADY_APPLIED)!
          const dec = String(op.payload?.decision || "");
          if ((dec === "PASSED" || dec === "FAILED") && (res as any).projected_task) {
            projectHrAndPostTaskLedgers(root, (res as any).projected_task, op.payload, op.operation_id, primaryArtifactPath);
          }
          store.markOutboxApplied(op.operation_id, op.target);
          // Release active task claim ONLY AFTER business task JSON + HR/6-item ledgers succeeded
          // AND only for terminal acceptance decisions (NOT for INVALIDATED_BY_EPOCH which reverts back to PENDING!).
          if (
            !decisionKeepsTaskClaim(dec) &&
            op.payload?.task_id &&
            op.payload?.run_id &&
            !store.hasPendingOutboxForAggregate(String(op.payload.task_id))
          ) {
            store.releaseTaskClaim(String(op.payload.task_id), String(op.payload.run_id));
          }
          if (res.outcome === "APPLIED") applied++;
          else skipped++;
        } else if (res.outcome === "CONFLICT") {
          store.markOutboxFailedPermanent(op.operation_id, res.reason || "Projection conflict");
          // R2-HIGH-01: Release obsolete task claim on terminal projection CONFLICT so task never deadlocks!
          const dec = String(op.payload?.decision || "");
          if (
            !decisionKeepsTaskClaim(dec) &&
            op.payload?.task_id &&
            op.payload?.run_id &&
            !store.hasPendingOutboxForAggregate(String(op.payload.task_id))
          ) {
            store.releaseTaskClaim(String(op.payload.task_id), String(op.payload.run_id));
          }
          conflicts++;
          failed++;
        } else if (res.outcome === "PERMANENT_FAILURE") {
          store.markOutboxFailedPermanent(op.operation_id, res.reason || "Permanent projection failure");
          permanentFailures++;
          failed++;
        } else {
          // RETRYABLE_FAILURE -> keep delivery_state = 'PENDING' so operator/daemon can retry!
          store.markOutboxRetryError(op.operation_id, res.reason || "Retryable projection failure");
          failed++;
        }
      } else {
        store.markOutboxApplied(op.operation_id, op.target);
        applied++;
        details.push({ operation_id: op.operation_id, outcome: "APPLIED" });
      }
    } catch (err: any) {
      const msg = err instanceof Error ? err.message : String(err);
      store.markOutboxRetryError(op.operation_id, msg);
      failed++;
      details.push({ operation_id: op.operation_id, outcome: "RETRYABLE_FAILURE", reason: msg });
    }
  }

  return {
    applied,
    failed,
    conflicts,
    permanent_failures: permanentFailures,
    skipped_already_applied: skipped,
    details,
  };
}

function applyTaskProjection(
  root: string,
  payload: Record<string, any>,
  operationId: string,
  primaryArtifactPath = ""
): ProjectionItemResult {
  const taskId = String(payload.task_id || "").trim();
  if (!taskId) {
    return {
      operation_id: operationId,
      outcome: "PERMANENT_FAILURE",
      reason: "Outbox payload thiếu task_id.",
    };
  }

  const located = locateTaskJsonFile(root, taskId, payload.department_id ? String(payload.department_id) : undefined);
  if (!located.targetPath) {
    return {
      operation_id: operationId,
      outcome: "RETRYABLE_FAILURE",
      reason: located.reason || `Không tìm thấy agent_tasks.json cho task '${taskId}'.`,
    };
  }

  const targetPath = located.targetPath;

  return withFileLock<ProjectionItemResult & { projected_task?: any }>(targetPath, () => {
    const s = readJsonSafe<any>(targetPath, { schema_version: "1.1.0", tasks: [], applied_operations: [] });
    const idx = (s.tasks || []).findIndex((t: any) => t.task_id === taskId);
    if (Array.isArray(s.applied_operations) && s.applied_operations.includes(operationId)) {
      return {
        operation_id: operationId,
        outcome: "ALREADY_APPLIED",
        target_path: targetPath,
        projected_task: idx !== -1 ? s.tasks[idx] : undefined,
      };
    }
    if (idx === -1) {
      return {
        operation_id: operationId,
        outcome: "RETRYABLE_FAILURE",
        target_path: targetPath,
        reason: `Không tìm thấy task_id '${taskId}' trong '${targetPath}' — giữ PENDING để tránh báo applied giả.`,
      };
    }

    const existingTask = s.tasks[idx];
    // Priority 1 (F-01/F-04): Verify department ownership & task_revision identity BEFORE mutating!
    const expectedDept = String(payload.department_id || "").trim();
    const taskOwnerDept = String(existingTask.department_id || s.department_id || "").trim();
    if (expectedDept && taskOwnerDept && expectedDept !== taskOwnerDept) {
      return {
        operation_id: operationId,
        outcome: "CONFLICT",
        target_path: targetPath,
        reason: `Chặn chiếu chéo phòng: run thuộc '${expectedDept}' nhưng task '${taskId}' thuộc '${taskOwnerDept}'.`,
      };
    }
    if (
      payload.task_revision !== undefined &&
      existingTask.task_revision !== undefined &&
      Number(existingTask.task_revision) > Number(payload.task_revision)
    ) {
      return {
        operation_id: operationId,
        outcome: "CONFLICT",
        target_path: targetPath,
        reason: `Từ chối chiếu revision cũ (${payload.task_revision} < ${existingTask.task_revision}) cho task '${taskId}'.`,
      };
    }

    const incomingAttempt = Number(payload.attempt_no || 0);
    const prevAttempt = Number(existingTask.last_projected_attempt_no || 0);
    const decision = String(payload.decision || "");
    if (incomingAttempt > 0 && prevAttempt > 0 && incomingAttempt < prevAttempt) {
      return {
        operation_id: operationId,
        outcome: "CONFLICT",
        target_path: targetPath,
        reason: `Từ chối chiếu cũ (attempt ${incomingAttempt} < đã chiếu attempt ${prevAttempt}, decision=${decision}) cho task '${taskId}'.`,
      };
    }

    // Priority 4 & HIGH-05: Fail-CLOSED INVALIDATED_BY_EPOCH — MUST ONLY revert if task explicitly matches
    // the exact invalidated run_id AND (when present) invalidated_acceptance_id!
    if (decision === "INVALIDATED_BY_EPOCH") {
      const incomingRunId = String(payload.run_id || "").trim();
      const projectedRunId = String(existingTask.last_projected_run_id || "").trim();
      if (!incomingRunId || !projectedRunId || projectedRunId !== incomingRunId) {
        return {
          operation_id: operationId,
          outcome: "CONFLICT",
          target_path: targetPath,
          reason: `Chặn hoàn tác nhầm (fail-closed): task '${taskId}' đang phản ánh run '${projectedRunId || "(trống)"}', không khớp run bị thu hồi '${incomingRunId || "(trống)"}'.`,
        };
      }
      const invalidatedAccId = String(payload.invalidated_acceptance_id || "").trim();
      const currentAccId = String(existingTask.last_acceptance_id || "").trim();
      if (invalidatedAccId && (!currentAccId || currentAccId !== invalidatedAccId)) {
        return {
          operation_id: operationId,
          outcome: "CONFLICT",
          target_path: targetPath,
          reason: `Chặn hoàn tác nhầm (fail-closed): task '${taskId}' đang phản ánh biên nhận '${currentAccId || "(trống)"}', không khớp biên nhận bị thu hồi '${invalidatedAccId}'.`,
        };
      }
    }

    const task = { ...existingTask };
    if (decision === "PASSED") {
      task.status = "COMPLETED";
      task.execution_stage = "SUCCEEDED";
      task.progress_pct = 100;
      task.issue_reason = "";
      if (primaryArtifactPath) task.output_artifact_path = primaryArtifactPath;
      task.output_summary = `Đã nghiệm thu đạt (${payload.acceptance_id}) bởi ${payload.actor} · Run ${payload.run_id}.`;
    } else if (decision === "FAILED") {
      task.status = "AGENT_ERROR";
      task.execution_stage = "FAILED";
      task.issue_reason = `Nghiệm thu không đạt (${payload.acceptance_id}): ${payload.reason || "kiểm tra artifact"}.`;
    } else if (decision === "INVALIDATED_BY_EPOCH") {
      // Priority 5 (F-10): Revert business task from COMPLETED back to IN_PROGRESS pending re-acceptance!
      task.status = "IN_PROGRESS";
      task.execution_stage = "PENDING_ACCEPTANCE";
      task.progress_pct = 0;
      task.issue_reason = `Timeline epoch đổi (${payload.previous_epoch} -> ${payload.new_epoch}) — nghiệm thu cũ bị thu hồi, cần xuất & duyệt lại.`;
      task.output_summary = `Nghiệm thu trước đã bị thu hồi do lịch sử backend thay đổi (epoch ${payload.new_epoch}).`;
    } else if (decision === "RUN_FAILED") {
      // ERR-043 (21/12/2026): backend/timeout failures must surface on the board instead of leaving IN_PROGRESS/QUEUED 0%.
      if (String(existingTask.status || "") === "COMPLETED") {
        return { operation_id: operationId, outcome: "APPLIED", target_path: targetPath, projected_task: existingTask };
      }
      task.status = "AGENT_ERROR";
      task.execution_stage = payload.timed_out ? "TIMEOUT" : "FAILED";
      task.issue_reason = `${payload.timed_out ? "Quá thời gian" : "Lỗi thực thi"} (${payload.error_code || "BACKEND_EXECUTION_FAILED"}) · Run ${payload.run_id}: ${String(payload.reason || "").slice(0, 300)}`;
      task.output_summary = `Lượt chạy ${payload.run_id} (attempt ${incomingAttempt || "?"}) thất bại lúc ${nowVnStr()} — cần CEO/phòng xử lý hoặc chạy lại.`;
    } else if (decision === "RUN_PENDING_ACCEPTANCE") {
      // ERR-043: work finished & report exported — show "awaiting acceptance" honestly (never auto-COMPLETED).
      if (String(existingTask.status || "") === "COMPLETED") {
        return { operation_id: operationId, outcome: "APPLIED", target_path: targetPath, projected_task: existingTask };
      }
      task.status = "IN_PROGRESS";
      task.execution_stage = "PENDING_ACCEPTANCE";
      task.progress_pct = Math.max(Number(existingTask.progress_pct || 0), 90);
      task.issue_reason = "";
      if (primaryArtifactPath) task.output_artifact_path = primaryArtifactPath;
      task.output_summary = `Đã chạy xong (Run ${payload.run_id}) & xuất báo cáo${primaryArtifactPath ? ` tại ${primaryArtifactPath}` : ""} — CHỜ NGHIỆM THU.`;
    }
    task.last_projected_run_id = String(payload.run_id || "");
    if (payload.acceptance_id) {
      task.last_acceptance_id = String(payload.acceptance_id);
    } else if (decision === "INVALIDATED_BY_EPOCH") {
      task.last_acceptance_id = "";
    }
    if (incomingAttempt > 0) {
      task.last_projected_attempt_no = incomingAttempt;
    }
    if (payload.task_revision !== undefined) {
      task.last_projected_task_revision = Number(payload.task_revision);
    }
    task.record_version = Number(task.record_version || 1) + 1;
    task.updated_at = nowVnStr();
    s.tasks[idx] = task;
    s.applied_operations = [...(Array.isArray(s.applied_operations) ? s.applied_operations.slice(-200) : []), operationId];
    writeJsonSafe(targetPath, s);

    // F-04: Read-back verification BEFORE returning APPLIED!
    const verify = readJsonSafe<any>(targetPath, null);
    const verifiedTask = Array.isArray(verify?.tasks) ? verify.tasks.find((t: any) => t.task_id === taskId) : null;
    const verifiedOp = Array.isArray(verify?.applied_operations) && verify.applied_operations.includes(operationId);
    if (!verifiedOp || !verifiedTask || verifiedTask.last_projected_run_id !== String(payload.run_id || "")) {
      return {
        operation_id: operationId,
        outcome: "RETRYABLE_FAILURE",
        target_path: targetPath,
        reason: `Xác minh đọc lại tệp '${targetPath}' sau khi ghi không khớp operation_id '${operationId}'.`,
      };
    }

    // R2-HIGH-03: Return projected_task so caller projects HR & 6-item ledgers OUTSIDE targetPath lock before marking outbox APPLIED!
    return { operation_id: operationId, outcome: "APPLIED", target_path: targetPath, projected_task: verifiedTask };
  });
}
