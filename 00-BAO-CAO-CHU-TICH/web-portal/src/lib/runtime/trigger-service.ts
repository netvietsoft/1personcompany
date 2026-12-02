/**
 * NextAI Signed Webhook Ingress & Event Trigger Service (RT-09 · Spec Sections 7.7, 8.2, AC-17)
 * - Strict HMAC-SHA256 verification on RAW request bytes (supports X-Hub-Signature-256 & X-NextAI-Signature)
 * - Timestamp replay protection (X-NextAI-Timestamp window <= 300s)
 * - Deduplication via UNIQUE(connector_id, external_event_id) + payload_hash comparison (200 replay vs 409 conflict)
 * - Safe allowlisted filter evaluator (eq, neq, contains, starts_with, in, exists) — ZERO eval/Function!
 * - Loop protection via origin_run_id (blocks self-trigger cascades!)
 * - Emergency Stop guard: persists integration_events & trigger_runs as BLOCKED_POLICY without starting any run!
 */

import crypto from "crypto";
import fs from "fs";
import path from "path";
import { RuntimeApiError, type TriggerRuleRecord } from "./contracts";
import type { RuntimeCoordinator } from "./coordinator";
import { withFileLock } from "./event-projector";
import {
  getEmergencyStopLatch,
  redactSensitiveData,
  sha256Hex,
  type AuthenticatedPrincipal,
} from "./policy";

const FORBIDDEN_PATH_SEGMENTS = new Set(["__proto__", "prototype", "constructor"]);
const ALLOWED_FILTER_OPS = new Set(["eq", "neq", "contains", "starts_with", "in", "exists"]);
const REPLAY_WINDOW_SECONDS = 300;

export function signWebhookPayload(rawBody: string | Buffer, secret: string): string {
  const hmac = crypto.createHmac("sha256", secret).update(rawBody).digest("hex");
  return `sha256=${hmac}`;
}

export function verifyWebhookSignature(params: {
  rawBody: string | Buffer;
  signatureHeader: string | null;
  secret: string;
  timestampHeader?: string | null;
  nowMs?: number;
}): { ok: boolean; error?: string } {
  if (!params.secret || !params.secret.trim()) {
    return { ok: false, error: "Connector webhook secret chưa được cấu hình (fail-closed)." };
  }
  const sig = (params.signatureHeader || "").trim();
  if (!sig.startsWith("sha256=")) {
    return { ok: false, error: "Thiếu chữ ký HMAC hợp lệ (X-Hub-Signature-256 hoặc X-NextAI-Signature)." };
  }

  // Optional timestamp replay check
  if (params.timestampHeader) {
    const tsNum = Number(params.timestampHeader);
    const nowSec = Math.floor((params.nowMs ?? Date.now()) / 1000);
    if (!Number.isFinite(tsNum) || Math.abs(nowSec - tsNum) > REPLAY_WINDOW_SECONDS) {
      return { ok: false, error: `Timestamp webhook vượt quá cửa sổ chống replay (${REPLAY_WINDOW_SECONDS}s).` };
    }
  }

  const expected = signWebhookPayload(params.rawBody, params.secret);
  const sigBuf = Buffer.from(sig, "utf-8");
  const expBuf = Buffer.from(expected, "utf-8");
  if (sigBuf.length !== expBuf.length || !crypto.timingSafeEqual(sigBuf, expBuf)) {
    return { ok: false, error: "Chữ ký HMAC-SHA256 không khớp." };
  }
  return { ok: true };
}

function resolveSafeField(obj: any, dottedField: string): unknown {
  const parts = String(dottedField || "").split(".").filter(Boolean);
  let cur: any = obj;
  for (const seg of parts) {
    if (FORBIDDEN_PATH_SEGMENTS.has(seg)) return undefined;
    if (cur === null || cur === undefined || typeof cur !== "object") return undefined;
    if (!Object.prototype.hasOwnProperty.call(cur, seg)) return undefined;
    cur = cur[seg];
  }
  return cur;
}

export function validateFilterSpec(filterSpec: TriggerRuleRecord["filter_spec"]): void {
  if (!Array.isArray(filterSpec)) {
    throw new RuntimeApiError(400, "INVALID_REQUEST", "filter_spec phải là mảng rule.");
  }
  for (const cond of filterSpec) {
    if (!cond || typeof cond.field !== "string" || !cond.field.trim()) {
      throw new RuntimeApiError(400, "INVALID_REQUEST", "Mỗi điều kiện filter_spec cần trường 'field' hợp lệ.");
    }
    const segs = cond.field.split(".");
    if (segs.some((s) => FORBIDDEN_PATH_SEGMENTS.has(s))) {
      throw new RuntimeApiError(400, "INVALID_REQUEST", `Trường filter '${cond.field}' không được phép.`);
    }
    if (!ALLOWED_FILTER_OPS.has(cond.op)) {
      throw new RuntimeApiError(
        400,
        "INVALID_REQUEST",
        `Toán tử filter '${cond.op}' không thuộc allowlist (${Array.from(ALLOWED_FILTER_OPS).join(", ")}).`
      );
    }
  }
}

export function evaluateFilterSpec(
  filterSpec: TriggerRuleRecord["filter_spec"],
  payload: Record<string, any>
): { matched: boolean; details: Array<{ field: string; op: string; passed: boolean }> } {
  const details: Array<{ field: string; op: string; passed: boolean }> = [];
  for (const cond of filterSpec || []) {
    const val = resolveSafeField(payload, cond.field);
    let passed = false;
    switch (cond.op) {
      case "eq":
        passed = val === cond.value;
        break;
      case "neq":
        passed = val !== cond.value;
        break;
      case "contains":
        passed =
          typeof val === "string"
            ? val.includes(String(cond.value))
            : Array.isArray(val)
              ? val.includes(cond.value)
              : false;
        break;
      case "starts_with":
        passed = typeof val === "string" && val.startsWith(String(cond.value));
        break;
      case "in":
        passed = Array.isArray(cond.value) && cond.value.includes(val);
        break;
      case "exists":
        passed = Boolean(cond.value) ? val !== undefined && val !== null : val === undefined || val === null;
        break;
      default:
        passed = false;
    }
    details.push({ field: cond.field, op: cond.op, passed });
  }
  return { matched: details.every((d) => d.passed), details };
}

export function dryRunTriggerRule(
  rule: TriggerRuleRecord,
  sample: { event_type: string; payload: Record<string, any> }
): {
  matched: boolean;
  event_type_matched: boolean;
  filter_details: Array<{ field: string; op: string; passed: boolean }>;
  would_dispatch_task_template: string | null;
} {
  const eventTypeMatched =
    rule.event_types.length === 0 || rule.event_types.includes("*") || rule.event_types.includes(sample.event_type);
  const evalRes = evaluateFilterSpec(rule.filter_spec, sample.payload || {});
  const matched = eventTypeMatched && evalRes.matched;
  return {
    matched,
    event_type_matched: eventTypeMatched,
    filter_details: evalRes.details,
    would_dispatch_task_template: matched ? rule.task_template_id : null,
  };
}

export function resolveConnectorSecret(connectorId: string, overrideSecret?: string): string {
  if (overrideSecret) return overrideSecret;
  const envKey = `NEXTAI_WEBHOOK_SECRET_${connectorId.toUpperCase().replace(/[^A-Z0-9]+/g, "_")}`;
  return (process.env[envKey] || process.env.NEXTAI_WEBHOOK_SECRET || "").trim();
}

export interface IngestWebhookInput {
  connector_id: string;
  source?: string;
  raw_body: string;
  headers: Headers;
  secret_override?: string;
  auto_dispatch?: boolean;
  runtime_override?: "native" | "paseo" | "mock";
  employee_id_override?: string;
  department_id_override?: string;
}

export interface IngestWebhookResult {
  event_id: string;
  duplicate: boolean;
  status: string;
  matched_rules: number;
  trigger_runs: Array<{
    trigger_run_id: string;
    rule_id: string;
    status: string;
    run_id: string | null;
    task_id: string | null;
  }>;
}

export async function ingestSignedWebhookEvent(
  coordinator: RuntimeCoordinator,
  input: IngestWebhookInput
): Promise<IngestWebhookResult> {
  const store = coordinator.store;
  const secret = resolveConnectorSecret(input.connector_id, input.secret_override);
  const sigHeader =
    input.headers.get("x-hub-signature-256") ||
    input.headers.get("x-nextai-signature") ||
    input.headers.get("x-signature-256");
  const tsHeader = input.headers.get("x-nextai-timestamp");

  const sigCheck = verifyWebhookSignature({
    rawBody: input.raw_body,
    signatureHeader: sigHeader,
    secret,
    timestampHeader: tsHeader,
  });
  if (!sigCheck.ok) {
    throw new RuntimeApiError(401, "AUTH_REQUIRED", sigCheck.error || "Chữ ký webhook không hợp lệ.");
  }

  let parsedPayload: Record<string, any> = {};
  try {
    parsedPayload = JSON.parse(input.raw_body || "{}");
  } catch {
    throw new RuntimeApiError(400, "INVALID_REQUEST", "Payload webhook không phải JSON hợp lệ.");
  }

  const externalEventId = (
    input.headers.get("x-github-delivery") ||
    input.headers.get("x-nextai-delivery") ||
    input.headers.get("x-event-id") ||
    parsedPayload.event_id ||
    parsedPayload.delivery_id ||
    ""
  )
    .toString()
    .trim();

  if (!externalEventId) {
    throw new RuntimeApiError(400, "INVALID_REQUEST", "Thiếu external_event_id / X-GitHub-Delivery / X-NextAI-Delivery.");
  }

  const eventType = (
    input.headers.get("x-github-event") ||
    input.headers.get("x-nextai-event") ||
    parsedPayload.event_type ||
    parsedPayload.type ||
    "generic.event"
  )
    .toString()
    .trim();

  const originRunId = (
    input.headers.get("x-nextai-origin-run-id") ||
    parsedPayload.origin_run_id ||
    parsedPayload.metadata?.origin_run_id ||
    null
  ) as string | null;

  const payloadHash = sha256Hex(input.raw_body);
  const sanitized = redactSensitiveData(parsedPayload) as Record<string, any>;

  // Deduplication check (throws 409 IDEMPOTENCY_CONFLICT if same external_event_id has different payload_hash!)
  const rec = store.recordIntegrationEvent({
    source: input.source || (input.headers.get("x-github-event") ? "github" : "webhook"),
    connector_id: input.connector_id,
    external_event_id: externalEventId,
    event_type: eventType,
    payload_hash: payloadHash,
    sanitized_payload: sanitized,
    correlation_id: (input.headers.get("x-correlation-id") || parsedPayload.correlation_id || null) as string | null,
    origin_run_id: originRunId,
    status: "RECEIVED",
  });

  if (rec.duplicate) {
    return {
      event_id: rec.event_id,
      duplicate: true,
      status: rec.status,
      matched_rules: 0,
      trigger_runs: [],
    };
  }

  const rules = store
    .listTriggerRules(true)
    .filter((r) => r.connector_id === input.connector_id || r.connector_id === "*");

  const latch = getEmergencyStopLatch(store.root);
  const triggerRuns: IngestWebhookResult["trigger_runs"] = [];
  let matchedCount = 0;

  const systemPrincipal: AuthenticatedPrincipal = {
    actor_id: `trigger:${input.connector_id}`,
    actor_name: `Webhook Trigger (${input.connector_id})`,
    company_id: "default",
    scopes: new Set(["runtime:read", "runtime:run"]),
    allowed_departments: "*",
    auth_kind: "scoped_token",
  };

  for (const rule of rules) {
    const evalOut = dryRunTriggerRule(rule, { event_type: eventType, payload: parsedPayload });
    if (!evalOut.matched) continue;
    matchedCount++;

    // Loop protection (AC-17): block event originating from an existing runtime run!
    if (originRunId) {
      const originRun = store.getRun(originRunId);
      if (originRun || originRunId.startsWith("RUN-")) {
        const tr = store.recordTriggerRun({
          event_id: rec.event_id,
          rule_id: rule.rule_id,
          rule_version: rule.version,
          match_result: "MATCHED",
          status: "BLOCKED_LOOP",
          receipt: { reason: `Chặn vòng lặp tự kích hoạt từ origin_run_id='${originRunId}'.` },
        });
        triggerRuns.push({
          trigger_run_id: tr.id,
          rule_id: rule.rule_id,
          status: "BLOCKED_LOOP",
          run_id: null,
          task_id: null,
        });
        continue;
      }
    }

    // Emergency Stop guard (AC-17): keep audit trail as BLOCKED_POLICY, NEVER dispatch run!
    if (latch.active) {
      const tr = store.recordTriggerRun({
        event_id: rec.event_id,
        rule_id: rule.rule_id,
        rule_version: rule.version,
        match_result: "MATCHED",
        status: "BLOCKED_POLICY",
        receipt: { reason: `Dừng khẩn đang bật: ${latch.reason}` },
      });
      triggerRuns.push({
        trigger_run_id: tr.id,
        rule_id: rule.rule_id,
        status: "BLOCKED_POLICY",
        run_id: null,
        task_id: null,
      });
      continue;
    }

    // Concurrency cap per rule
    if (store.countActiveRunsForTriggerRule(rule.rule_id) >= rule.max_concurrency) {
      const tr = store.recordTriggerRun({
        event_id: rec.event_id,
        rule_id: rule.rule_id,
        rule_version: rule.version,
        match_result: "MATCHED",
        status: "RATE_LIMITED",
        receipt: { reason: `Đạt trần max_concurrency=${rule.max_concurrency}.` },
      });
      triggerRuns.push({
        trigger_run_id: tr.id,
        rule_id: rule.rule_id,
        status: "RATE_LIMITED",
        run_id: null,
        task_id: null,
      });
      continue;
    }

    const taskId = `TRG-${rule.task_template_id}-${rec.event_id}`;
    const targetDeptId = input.department_id_override || rule.allowed_scope;
    // Register real business task in department's YEU-CAU/agent_tasks.json BEFORE submitRun so ownership/revision/projection are 100% real!
    try {
      const cfgPath = path.join(
        store.root,
        "00-HE-THONG-THONG-TIN-CHUNG",
        "01-DINH-HUONG-TAM-NHIN",
        "company.config.json"
      );
      if (fs.existsSync(cfgPath)) {
        const cfg = JSON.parse(fs.readFileSync(cfgPath, "utf-8"));
        const dept = (cfg?.departments_registry || []).find((d: any) => d.id === targetDeptId || d.code === targetDeptId);
        if (dept?.path) {
          const tasksFile = path.join(store.root, dept.path, "YEU-CAU", "agent_tasks.json");
          fs.mkdirSync(path.dirname(tasksFile), { recursive: true });
          withFileLock(tasksFile, () => {
            const existing = fs.existsSync(tasksFile)
              ? JSON.parse(fs.readFileSync(tasksFile, "utf-8"))
              : { schema_version: "1.2.0", department_id: dept.id, tasks: [] };
            if (!Array.isArray(existing.tasks)) existing.tasks = [];
            if (!existing.tasks.some((t: any) => t.task_id === taskId)) {
              existing.tasks.unshift({
                task_id: taskId,
                ceo_assignment_id: null,
                department_id: dept.id,
                department_name: dept.name || dept.id,
                agent_id: input.employee_id_override || "",
                employee_code: input.employee_id_override || "",
                agent_display_name: input.employee_id_override || "Webhook Trigger Agent",
                title: `[Webhook ${input.connector_id}/${eventType}] ${rule.name}`,
                description: `Triggered by ${externalEventId} (rule ${rule.rule_id})`,
                task_type: "ONE_TIME",
                schedule_label: "Webhook Trigger",
                priority: "HIGH",
                progress_pct: 0,
                deadline: new Date(Date.now() + 86400_000).toISOString().slice(0, 10),
                status: "IN_PROGRESS",
                execution_stage: "QUEUED",
                execution_engine: "managed_v2",
                task_revision: 1,
                criteria_version: 1,
                required_checks: ["manual_review"],
                required_artifact_roles: ["primary_report"],
                issue_reason: "",
                reported_to_director: false,
                director_action_note: "",
                escalated_level: "NONE",
                created_at: new Date().toISOString(),
                updated_at: new Date().toISOString(),
              });
              fs.writeFileSync(tasksFile, JSON.stringify(existing, null, 2), "utf-8");
            }
          });
        }
      }
    } catch {}

    const created = coordinator.submitRun(systemPrincipal, {
      task_id: taskId,
      task_revision: 1,
      runtime: input.runtime_override || "native",
      department_id: targetDeptId,
      employee_id: input.employee_id_override,
      origin_run_id: null,
      prompt: `[Webhook ${input.connector_id}/${eventType}] Rule: ${rule.name}\nEvent ID: ${externalEventId}\nPayload:\n${JSON.stringify(sanitized, null, 2)}`,
      idempotency_key: `trigger:${rec.event_id}:${rule.rule_id}:v${rule.version}`,
    });

    if (input.auto_dispatch) {
      await coordinator.dispatchRun(created.run.id, created.command.id, created.fencing_token);
    }

    const tr = store.recordTriggerRun({
      event_id: rec.event_id,
      rule_id: rule.rule_id,
      rule_version: rule.version,
      match_result: "MATCHED",
      task_id: taskId,
      run_id: created.run.id,
      status: "DISPATCHED",
      receipt: { command_id: created.command.id, run_id: created.run.id },
    });
    triggerRuns.push({
      trigger_run_id: tr.id,
      rule_id: rule.rule_id,
      status: "DISPATCHED",
      run_id: created.run.id,
      task_id: taskId,
    });
  }

  const finalStatus =
    matchedCount === 0
      ? "IGNORED"
      : latch.active
        ? "BLOCKED_POLICY"
        : triggerRuns.every((t) => t.status === "BLOCKED_LOOP")
          ? "BLOCKED_LOOP"
          : "PROCESSED";

  store.updateIntegrationEventStatus(rec.event_id, finalStatus);

  return {
    event_id: rec.event_id,
    duplicate: false,
    status: finalStatus,
    matched_rules: matchedCount,
    trigger_runs: triggerRuns,
  };
}
