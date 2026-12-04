/**
 * NextAI Runtime Coordinator v2 — Comprehensive Automated & Audit-Regression Verification Suite (RT-10 + U-01..U-05)
 * - Uses REAL corporate directory schema (`00-HE-THONG-THONG-TIN-CHUNG/01-DINH-HUONG-TAM-NHIN/company.config.json`,
 *   `<dept>/department.manifest.json`, `<dept>/YEU-CAU/agent_tasks.json`, `05-LIEN-THONG-LIEN-PHONG/INTER_DEPARTMENT_CONTRACTS.json`)
 *   inside isolated temp directories (ZERO touches on real `BUSINESS DATA/IN` or live DB!).
 * - Covers AC-01..AC-19, AC-22..AC-24 AND ALL 8 Codex Audit Probes (PROBE-01..PROBE-08) + F-01..F-10!
 */

import assert from "node:assert/strict";
import { execFileSync, spawn, spawnSync, type ChildProcess } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import http from "node:http";
import Module from "node:module";
import os from "node:os";
import path from "node:path";
import { after, describe, test } from "node:test";

import { PaseoRuntimeAdapter } from "../src/lib/runtime/adapters/paseo-adapter";
import { MockRuntimeAdapter } from "../src/lib/runtime/adapters/mock-adapter";
import {
  computeArtifactCatalogSha256,
  evaluateEffectiveCheckReceipts,
  exportAndValidateArtifact,
  recordCheckReceiptForRun,
  submitAcceptanceDecision,
} from "../src/lib/runtime/artifact-validator";
import { RuntimeApiError } from "../src/lib/runtime/contracts";
import { RuntimeCoordinator, type SubmitRunInput } from "../src/lib/runtime/coordinator";
import { drainRuntimeOutbox } from "../src/lib/runtime/event-projector";
import { processQueuedMessagesForRun, sendRuntimeMessage } from "../src/lib/runtime/message-service";
import {
  authenticateRuntimeRequest,
  authorizeCommandAccess,
  computeMachineCheckAttestation,
  getAttestationKeyHealth,
  getRuntimeAttestationKeyPath,
  getRuntimeAttestationSecret,
  isPrincipalTokenValid,
  issueScopedClientToken,
  readEmergencyJournal,
  redactSensitiveData,
  revokeScopedClientToken,
  RUNTIME_LIMITS,
  setEmergencyStopLatch,
  verifyMachineCheckAttestation,
  type AuthenticatedPrincipal,
} from "../src/lib/runtime/policy";
import { reconcileRunWithBackend } from "../src/lib/runtime/reconcile";
import { projectRunToLegacyTaskView } from "../src/lib/runtime/state-machine";
import { RuntimeStore } from "../src/lib/runtime/store";
import {
  dryRunTriggerRule,
  ingestSignedWebhookEvent,
  signWebhookPayload,
} from "../src/lib/runtime/trigger-service";
import {
  buildScopedChildHeaders,
  computeWorkRequestHash,
  extractWorkIdempotencyKey,
  waitForInProgressWorkIdempotency,
} from "../src/lib/runtime/work-dispatch";
import {
  archiveWorkspaceSafely,
  assertSafePathWithinRoot,
  createIsolatedWorkspace,
} from "../src/lib/runtime/workspace-service";
import { closeAllPools } from "../src/lib/db";
import {
  computeDeduplicatedLossSpendVnd,
  DEFAULT_HOURLY_THRESHOLDS,
  evaluateAdsLossAndAdjustmentAlerts,
  resolveMarketingTeamLeads,
  runHourlyAdsWatchdogCycle,
} from "../src/lib/ads-watchdog-service";
import { HARD_FILENAME_REGEX } from "../src/lib/rules-service";
import { createDepartmentAgentTask, getDepartmentTasks, updateAgentTaskAction } from "../src/lib/work-service";

const DEPT_A_ID = "orch-san-pham-cong-nghe";
const DEPT_B_ID = "orch-marketing";
const EMP_A_ID = "NV-AI-020";
const EMP_B_ID = "NV-AI-030";
const DEPT_A_REL = "TỔNG GIÁM ĐỐC (CEO)/KHỐI SẢN PHẨM & CÔNG NGHỆ";
const DEPT_B_REL = "TỔNG GIÁM ĐỐC (CEO)/PHÒNG MARKETING";

function makeFixtureEnv(label: string): {
  root: string;
  deptATasksPath: string;
  deptBTasksPath: string;
  store: RuntimeStore;
  mock: MockRuntimeAdapter;
  coordinator: RuntimeCoordinator;
  principal: AuthenticatedPrincipal;
  cleanup: () => void;
} {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), `nextai-rt-${label}-`));
  fs.mkdirSync(path.join(root, "00-BAO-CAO-CHU-TICH"), { recursive: true });
  fs.mkdirSync(path.join(root, "BUSINESS DATA", "IN"), { recursive: true });
  fs.mkdirSync(path.join(root, "BUSINESS DATA", "OUT"), { recursive: true });
  fs.writeFileSync(path.join(root, "BUSINESS DATA", "IN", "original-readonly.txt"), "DO-NOT-TOUCH-IN");

  // Real corporate config path: 00-HE-THONG-THONG-TIN-CHUNG/01-DINH-HUONG-TAM-NHIN/company.config.json
  const cfgDir = path.join(root, "00-HE-THONG-THONG-TIN-CHUNG", "01-DINH-HUONG-TAM-NHIN");
  fs.mkdirSync(cfgDir, { recursive: true });
  fs.writeFileSync(
    path.join(cfgDir, "company.config.json"),
    JSON.stringify(
      {
        company_id: "test-corp",
        departments_registry: [
          { id: DEPT_A_ID, code: "SPCN", name: "Khối Sản phẩm & Công nghệ", path: DEPT_A_REL },
          { id: DEPT_B_ID, code: "MKT", name: "Phòng Marketing", path: DEPT_B_REL },
        ],
      },
      null,
      2
    )
  );

  // Real department manifests (HR roster)
  const deptADir = path.join(root, DEPT_A_REL);
  const deptBDir = path.join(root, DEPT_B_REL);
  fs.mkdirSync(path.join(deptADir, "YEU-CAU"), { recursive: true });
  fs.mkdirSync(path.join(deptBDir, "YEU-CAU"), { recursive: true });

  fs.writeFileSync(
    path.join(deptADir, "department.manifest.json"),
    JSON.stringify(
      {
        department_id: DEPT_A_ID,
        agents: [
          {
            id: "SPCN-AG-001",
            employee_code: EMP_A_ID,
            display_name: "Bích Trâm",
            department_id: DEPT_A_ID,
            ai_provider: "google",
            ai_model: "gemini-2.5-pro",
          },
        ],
      },
      null,
      2
    )
  );
  fs.writeFileSync(
    path.join(deptBDir, "department.manifest.json"),
    JSON.stringify(
      {
        department_id: DEPT_B_ID,
        agents: [
          {
            id: "MKT-AG-001",
            employee_code: EMP_B_ID,
            display_name: "Phúc Lâm",
            department_id: DEPT_B_ID,
            ai_provider: "openai",
            ai_model: "gpt-5",
          },
        ],
      },
      null,
      2
    )
  );

  // Real business task files: <dept>/YEU-CAU/agent_tasks.json (all valid tasks carry task_revision=1 & ownership!)
  const deptATasksPath = path.join(deptADir, "YEU-CAU", "agent_tasks.json");
  const deptBTasksPath = path.join(deptBDir, "YEU-CAU", "agent_tasks.json");
  const mkTaskA = (task_id: string, extra: Record<string, any> = {}) => ({
    task_id,
    department_id: DEPT_A_ID,
    agent_id: "SPCN-AG-001",
    employee_code: EMP_A_ID,
    agent_display_name: "Bích Trâm",
    task_revision: 1,
    criteria_version: 1,
    required_checks: [],
    required_artifact_roles: [],
    status: "IN_PROGRESS",
    progress_pct: 0,
    title: `Fixture Task ${task_id}`,
    ...extra,
  });
  const mkTaskB = (task_id: string, extra: Record<string, any> = {}) => ({
    task_id,
    department_id: DEPT_B_ID,
    agent_id: "MKT-AG-001",
    employee_code: EMP_B_ID,
    agent_display_name: "Phúc Lâm",
    task_revision: 1,
    criteria_version: 1,
    required_checks: [],
    required_artifact_roles: [],
    status: "IN_PROGRESS",
    progress_pct: 0,
    title: `Fixture Task ${task_id}`,
    ...extra,
  });
  const deptATaskIds = [
    "TASK-ACC-10",
    "TASK-WT-11",
    "TASK-STALE-PROJ",
    "TASK-EPOCH-INV",
    "TASK-A-AUTH",
    "TASK-AC01",
    "TASK-AC02",
    "TASK-AC03-A",
    "TASK-AC03-B",
    "TASK-AC04",
    "TASK-AC05",
    "TASK-AC06",
    "TASK-AC07",
    "TASK-AC08",
    "TASK-AC08-NEW",
    "TASK-AC12",
    "TASK-AC12-WS",
    "TASK-AC15",
    "TASK-BAD-MODEL",
    "TASK-C2",
    "TASK-C3",
    "TASK-CORRUPT-CFG",
    "TASK-LATE-WRITE",
    "TASK-MAGIC",
    "TASK-NONEXISTENT-IN-JSON",
    "TASK-PASEO-LIVE",
    "TASK-PASEO-UNSERVED",
    "TASK-ROOT",
    "TASK-U02-ACC",
    "TASK-WRONG-DEPT",
    ...Array.from({ length: 10 }, (_, i) => `TASK-CAP-${i}`),
    ...Array.from({ length: 8 }, (_, i) => `TASK-RACE-${i}`),
  ];
  const deptBTaskIds = [
    "TASK-DEPT-B-01",
    "TASK-B-AUTH",
    "TASK-C1",
    "TASK-CROSS-EXP",
    "TASK-CROSS-FORGED",
    "TASK-CROSS-NO-HANDOFF",
    "TASK-GC1",
    "TASK-GGC1",
  ];
  fs.writeFileSync(
    deptATasksPath,
    JSON.stringify({ schema_version: "1.2.0", department_id: DEPT_A_ID, tasks: deptATaskIds.map((id) => mkTaskA(id)) }, null, 2)
  );
  fs.writeFileSync(
    deptBTasksPath,
    JSON.stringify({ schema_version: "1.2.0", department_id: DEPT_B_ID, tasks: deptBTaskIds.map((id) => mkTaskB(id)) }, null, 2)
  );

  // Real inter-department contracts & valid handoff record
  const interDir = path.join(root, "00-HE-THONG-THONG-TIN-CHUNG", "05-LIEN-THONG-LIEN-PHONG");
  fs.mkdirSync(path.join(interDir, "handoffs"), { recursive: true });
  fs.writeFileSync(
    path.join(interDir, "INTER_DEPARTMENT_CONTRACTS.json"),
    JSON.stringify(
      {
        schema_version: "1.0.0",
        contracts: [
          {
            contract_id: "CT-01",
            from_department: DEPT_A_ID,
            to_department: DEPT_B_ID,
            artifact_type: "OWNED_MEDIA_RELEASE",
          },
        ],
      },
      null,
      2
    )
  );
  fs.writeFileSync(
    path.join(interDir, "handoffs", "HND-001.json"),
    JSON.stringify(
      {
        handoff_id: "HND-001",
        from_department: DEPT_A_ID,
        to_department: DEPT_B_ID,
        status: "ACTIVE",
        expires_at: new Date(Date.now() + 86_400_000).toISOString(),
      },
      null,
      2
    )
  );
  fs.writeFileSync(
    path.join(interDir, "handoffs", "HND-EXPIRED.json"),
    JSON.stringify(
      {
        handoff_id: "HND-EXPIRED",
        from_department: DEPT_A_ID,
        to_department: DEPT_B_ID,
        status: "ACTIVE",
        expires_at: new Date(Date.now() - 60_000).toISOString(),
      },
      null,
      2
    )
  );

  // Real AI provider registry for routing validation (F-08)
  const toolsDir = path.join(root, "00-TAI-NGUYEN-TAP-DOAN", "TOOLS");
  fs.mkdirSync(toolsDir, { recursive: true });
  fs.writeFileSync(
    path.join(toolsDir, "ai_providers_registry.json"),
    JSON.stringify(
      {
        schema_version: "2.0.0",
        providers: [
          { id: "google", cli_command: "agy", models: [{ id: "gemini-2.5-pro" }, { id: "gemini-4-neon-medium" }] },
          { id: "openai", cli_command: "codex", models: [{ id: "gpt-5" }, { id: "gpt-5-codex" }] },
          { id: "anthropic", cli_command: "claude", models: [{ id: "claude-opus-4-6" }, { id: "claude-sonnet-4-6" }] },
        ],
      },
      null,
      2
    )
  );

  const store = new RuntimeStore(root);
  const mock = new MockRuntimeAdapter();
  const coordinator = new RuntimeCoordinator({ store, ownerId: "coord:test-A", adapters: { mock } });
  const principal: AuthenticatedPrincipal = {
    actor_id: "chairman:tony-pham",
    actor_name: "Chủ tịch Tony Phạm",
    company_id: "test-corp",
    scopes: new Set([
      "runtime:read",
      "runtime:run",
      "runtime:message",
      "runtime:cancel",
      "runtime:permission",
      "runtime:accept",
      "runtime:worker_attest",
      "triggers:manage",
    ]),
    allowed_departments: "*",
    auth_kind: "local_chairman",
  };

  return {
    root,
    deptATasksPath,
    deptBTasksPath,
    store,
    mock,
    coordinator,
    principal,
    cleanup: () => {
      store.close();
      try {
        fs.rmSync(root, { recursive: true, force: true });
      } catch {}
    },
  };
}

describe("NextAI Runtime Coordinator v2 — AC & Codex Audit Hardening Suite", () => {
  const cleanups: Array<() => void> = [];
  const origGroupRoot = process.env.NEXTAI_GROUP_ROOT;
  const origMaxConcurrent = process.env.NEXTAI_RUNTIME_MAX_CONCURRENT;

  after(async () => {
    await closeAllPools();
    for (const fn of cleanups) fn();
    if (origGroupRoot !== undefined) process.env.NEXTAI_GROUP_ROOT = origGroupRoot;
    else delete process.env.NEXTAI_GROUP_ROOT;
    if (origMaxConcurrent !== undefined) process.env.NEXTAI_RUNTIME_MAX_CONCURRENT = origMaxConcurrent;
    else delete process.env.NEXTAI_RUNTIME_MAX_CONCURRENT;
  });

  test("AC-01 & F-06: Paseo adapter capabilities reflect implemented methods even on >=0.18.2; never fakes cancel/archive", async () => {
    const env = makeFixtureEnv("ac01");
    cleanups.push(env.cleanup);

    // Independent of host binary: test BOTH beta.5 AND 0.18.2 override!
    const paseoBeta = new PaseoRuntimeAdapter({ overrideVersion: "0.11.0-beta.5" });
    const capsBeta = await paseoBeta.capabilities("local-paseo");
    assert.equal(capsBeta.supports_worktree, false);
    assert.equal(capsBeta.supports_labels_lookup, false);
    assert.equal(capsBeta.supports_turn_identity, false);
    assert.deepEqual(capsBeta.send_modes, ["queue"]);

    // F-06: Even on version 0.18.2, unimplemented adapter methods MUST stay false!
    const paseoModern = new PaseoRuntimeAdapter({ overrideVersion: "0.18.2" });
    const capsModern = await paseoModern.capabilities("local-paseo");
    assert.equal(capsModern.supports_worktree, false);
    assert.equal(capsModern.supports_labels_lookup, false);
    assert.equal(capsModern.supports_permission_decision, false);
    assert.deepEqual(capsModern.send_modes, ["queue"]);

    // F-06: Cancel on pending placeholder MUST return UNKNOWN (never false CONFIRMED!)
    const pendingCancel = await paseoModern.cancel({
      run_id: "RUN-PENDING",
      command_id: "CMD-1",
      ref: { host_id: "local-paseo", session_id: "SES-1", external_agent_id: "paseo-pending:RUN-PENDING" },
      reason: "Stop before ID known",
    });
    assert.equal(pendingCancel.status, "UNKNOWN");

    // F-06: Archive MUST return FAILED UNSUPPORTED_CAPABILITY (never false CONFIRMED!)
    const archRes = await paseoModern.archive({
      ref: { host_id: "local-paseo", session_id: "SES-1", external_agent_id: "real-id" },
      reason: "Archive test",
    });
    assert.equal(archRes.status, "FAILED");
    assert.match(archRes.error || "", /UNSUPPORTED_CAPABILITY/);

    const created = env.coordinator.submitRun(env.principal, {
      task_id: "TASK-AC01",
      task_revision: 1,
      runtime: "paseo",
      department_id: DEPT_A_ID,
      employee_id: EMP_A_ID,
      workspace_policy_id: "git-worktree",
      prompt: "Need worktree on paseo",
      idempotency_key: "idem-ac01-wt",
    });

    const failed = await env.coordinator.dispatchRun(created.run.id, created.command.id, created.fencing_token);
    assert.equal(failed.run_state, "FAILED");
    assert.equal(failed.error_code, "UNSUPPORTED_CAPABILITY");
  });

  test("AC-02 & F-09 (PROBE-07): Idempotency replay & canonical semantic conflict matrix + double active claim 409", () => {
    const env = makeFixtureEnv("ac02");
    cleanups.push(env.cleanup);

    const base: SubmitRunInput = {
      task_id: "TASK-AC02",
      task_revision: 1,
      runtime: "mock",
      department_id: DEPT_A_ID,
      employee_id: EMP_A_ID,
      provider: "google",
      model: "gemini-2.5-pro",
      effort: "medium",
      permission_mode: "read-only",
      prompt: "First run",
      idempotency_key: "idem-ac02-1",
    };

    const r1 = env.coordinator.submitRun(env.principal, base);
    assert.equal(r1.replayed, false);

    // Exact semantic replay (including normalized default omission) -> same run + command
    const r1Replay = env.coordinator.submitRun(env.principal, base);
    assert.equal(r1Replay.replayed, true);
    assert.equal(r1Replay.run.id, r1.run.id);
    assert.equal(r1Replay.command.id, r1.command.id);

    // PROBE-07 / F-09: Mutating ANY semantic field under same idempotency_key MUST throw 409 IDEMPOTENCY_CONFLICT!
    const semanticMutations: Array<Partial<SubmitRunInput>> = [
      { prompt: "DIFFERENT PROMPT" },
      { permission_mode: "full-access" },
      { model: "gemini-4-neon-medium" },
      { provider: "openai", model: "gpt-5" },
      { effort: "high" },
      { deadline: "2026-12-31T00:00:00Z" },
      { handoff_id: "HND-001" },
      { origin_run_id: "RUN-OTHER" },
    ];
    for (const mut of semanticMutations) {
      assert.throws(
        () => env.coordinator.submitRun(env.principal, { ...base, ...mut }),
        (err: any) => err instanceof RuntimeApiError && err.httpStatus === 409 && err.code === "IDEMPOTENCY_CONFLICT"
      );
    }

    // Different key on same active task -> 409 ACTIVE_RUN_EXISTS
    assert.throws(
      () =>
        env.coordinator.submitRun(env.principal, {
          ...base,
          prompt: "Competing run",
          idempotency_key: "idem-ac02-2",
        }),
      (err: any) => err instanceof RuntimeApiError && err.httpStatus === 409 && err.code === "ACTIVE_RUN_EXISTS"
    );
  });

  test("AC-03: Create ambiguity enters RECONCILING (zero blind retry) and reconciles cleanly on 1 match, holds on >1", async () => {
    const env = makeFixtureEnv("ac03");
    cleanups.push(env.cleanup);

    env.mock.faults.createResponseMode = "LOST_AFTER_CREATE";
    const c1 = env.coordinator.submitRun(env.principal, {
      task_id: "TASK-AC03-A",
      task_revision: 1,
      runtime: "mock",
      department_id: DEPT_A_ID,
      employee_id: EMP_A_ID,
      prompt: "Ambiguous create",
      idempotency_key: "idem-ac03-a",
    });

    const afterDispatch = await env.coordinator.dispatchRun(c1.run.id, c1.command.id, c1.fencing_token);
    assert.equal(afterDispatch.run_state, "RECONCILING");
    assert.equal(env.mock.createCalls, 1, "Must NEVER blindly retry createSession!");

    const rec = await env.coordinator.reconcileRun(c1.run.id);
    assert.equal(rec.action, "ATTACHED");
    assert.ok(rec.run.session_id);

    env.mock.faults.createResponseMode = "AMBIGUOUS_DUPLICATES";
    const c2 = env.coordinator.submitRun(env.principal, {
      task_id: "TASK-AC03-B",
      task_revision: 1,
      runtime: "mock",
      department_id: DEPT_A_ID,
      employee_id: EMP_A_ID,
      prompt: "Ambiguous duplicates",
      idempotency_key: "idem-ac03-b",
    });
    await env.coordinator.dispatchRun(c2.run.id, c2.command.id, c2.fencing_token);
    const recDup = await env.coordinator.reconcileRun(c2.run.id);
    assert.equal(recDup.action, "AMBIGUOUS_CONFLICT");
    assert.equal(recDup.run.run_state, "RECONCILING");
  });

  test("AC-04 & F-07: Lease takeover fencing, owner/expiry checks, and unreconciled expired session lease block", async () => {
    const env = makeFixtureEnv("ac04");
    cleanups.push(env.cleanup);

    const created = env.coordinator.submitRun(env.principal, {
      task_id: "TASK-AC04",
      task_revision: 1,
      runtime: "mock",
      department_id: DEPT_A_ID,
      employee_id: EMP_A_ID,
      prompt: "Lease fencing test",
      idempotency_key: "idem-ac04",
    });
    assert.equal(created.fencing_token, 1);

    // Expire lease & take over by Worker B
    const takeover = env.store.takeoverExpiredClaim("TASK-AC04", "coord:test-A", -1000);
    assert.equal(takeover.acquired, true);
    // Expired lease MUST fail assertFencingToken with checkExpiry:true!
    assert.throws(
      () => env.store.assertFencingToken("TASK-AC04", takeover.fencing_token, { checkExpiry: true }),
      (err: any) => err instanceof RuntimeApiError && err.httpStatus === 409 && err.code === "VERSION_CONFLICT"
    );

    const takeoverB = env.store.takeoverExpiredClaim("TASK-AC04", "coord:test-B", 30_000);
    assert.equal(takeoverB.acquired, true);
    assert.ok(takeoverB.fencing_token > created.fencing_token);

    // Wrong owner with current fencing token MUST fail!
    assert.throws(
      () => env.store.assertFencingToken("TASK-AC04", takeoverB.fencing_token, { ownerId: "coord:test-A" }),
      (err: any) => err instanceof RuntimeApiError && err.httpStatus === 409 && err.code === "VERSION_CONFLICT"
    );

    // Stale fencing token=1 MUST fail!
    assert.throws(
      () => env.store.transitionRun(created.run.id, { run_state: "STARTING", fencing_token: 1 }),
      (err: any) => err instanceof RuntimeApiError && err.httpStatus === 409 && err.code === "VERSION_CONFLICT"
    );

    // Valid owner + fencing token succeeds
    const okRun = env.store.transitionRun(created.run.id, {
      run_state: "STARTING",
      fencing_token: takeoverB.fencing_token,
      owner_id: "coord:test-B",
    });
    assert.equal(okRun.run_state, "STARTING");

    // F-07: Expired session claim for an ACTIVE unreconciled run MUST NOT be stolen without `reconciled: true`!
    const got1 = env.store.acquireSessionClaim("SES-RACE", created.run.id, "coord:test-B", -5000);
    assert.equal(got1, true);
    const stealWithoutReconcile = env.store.acquireSessionClaim("SES-RACE", "RUN-INTRUDER", "coord:test-C", 30_000);
    assert.equal(stealWithoutReconcile, false, "Must refuse reusing expired session lease of unreconciled active run!");
    const stealAfterReconcile = env.store.acquireSessionClaim("SES-RACE", "RUN-INTRUDER", "coord:test-C", 30_000, {
      reconciled: true,
    });
    assert.equal(stealAfterReconcile, true);
  });

  test("AC-05: Permission gate enforces expiry & emergency stop blocks allow while permitting deny", async () => {
    const env = makeFixtureEnv("ac05");
    cleanups.push(env.cleanup);

    const created = env.coordinator.submitRun(env.principal, {
      task_id: "TASK-AC05",
      task_revision: 1,
      runtime: "mock",
      department_id: DEPT_A_ID,
      employee_id: EMP_A_ID,
      prompt: "Permission test",
      idempotency_key: "idem-ac05",
    });
    const running = await env.coordinator.dispatchRun(created.run.id, created.command.id, created.fencing_token);
    env.store.transitionRun(running.id, { run_state: "WAITING_PERMISSION" });

    const expiredPerm = env.store.createPermissionRequest({
      session_id: running.session_id!,
      run_id: running.id,
      turn_id: running.external_turn_id || "turn-1",
      request_hash: "h-exp",
      summary: "Run destructive cmd",
      expires_in_ms: -5000,
    });
    await assert.rejects(
      () =>
        env.coordinator.decidePermission(env.principal, {
          run_id: running.id,
          permission_id: expiredPerm.permission_id,
          decision: "allow",
        }),
      (err: any) => err instanceof RuntimeApiError && err.httpStatus === 409 && err.code === "STALE_TARGET"
    );

    const validPerm = env.store.createPermissionRequest({
      session_id: running.session_id!,
      run_id: running.id,
      turn_id: running.external_turn_id || "turn-1",
      request_hash: "h-ok",
      summary: "Write output file",
      expires_in_ms: 60_000,
    });
    setEmergencyStopLatch(true, "Drill emergency stop", "Chủ tịch", env.root);
    await assert.rejects(
      () =>
        env.coordinator.decidePermission(env.principal, {
          run_id: running.id,
          permission_id: validPerm.permission_id,
          decision: "allow",
        }),
      (err: any) => err instanceof RuntimeApiError && err.httpStatus === 423 && err.code === "EMERGENCY_STOP_ACTIVE"
    );
    const denied = await env.coordinator.decidePermission(env.principal, {
      run_id: running.id,
      permission_id: validPerm.permission_id,
      decision: "deny",
    });
    assert.equal(denied.permission.status, "DENIED");

    setEmergencyStopLatch(false, "Cleared", "Chủ tịch", env.root);
    const perm2 = env.store.createPermissionRequest({
      session_id: running.session_id!,
      run_id: running.id,
      turn_id: running.external_turn_id || "turn-1",
      request_hash: "h-ok2",
      summary: "Safe export",
      expires_in_ms: 60_000,
    });
    const allowed = await env.coordinator.decidePermission(env.principal, {
      run_id: running.id,
      permission_id: perm2.permission_id,
      decision: "allow",
    });
    assert.equal(allowed.permission.status, "ALLOWED");
    assert.equal(env.store.getRun(running.id)?.run_state, "RUNNING");
  });

  test("AC-06 (ERR-015): Failed/timeout cancel keeps CANCEL_REQUESTED and NEVER falsely marks CANCELLED", async () => {
    const env = makeFixtureEnv("ac06");
    cleanups.push(env.cleanup);

    const created = env.coordinator.submitRun(env.principal, {
      task_id: "TASK-AC06",
      task_revision: 1,
      runtime: "mock",
      department_id: DEPT_A_ID,
      employee_id: EMP_A_ID,
      prompt: "Uncancellable test",
      idempotency_key: "idem-ac06",
    });
    const running = await env.coordinator.dispatchRun(created.run.id, created.command.id, created.fencing_token);

    env.mock.faults.cancelMode = "FAILED";
    const cancelRes = await env.coordinator.cancelRun(env.principal, {
      run_id: running.id,
      reason: "Stop please",
      idempotency_key: "cancel-ac06-1",
    });
    assert.equal(cancelRes.run.run_state, "CANCEL_REQUESTED");
    assert.equal(cancelRes.command.dispatch_state, "FAILED");
  });

  test("AC-07: Late cancel arriving after natural completion preserves SUCCEEDED", async () => {
    const env = makeFixtureEnv("ac07");
    cleanups.push(env.cleanup);

    const created = env.coordinator.submitRun(env.principal, {
      task_id: "TASK-AC07",
      task_revision: 1,
      runtime: "mock",
      department_id: DEPT_A_ID,
      employee_id: EMP_A_ID,
      prompt: "Natural finish beats cancel",
      idempotency_key: "idem-ac07",
    });
    const running = await env.coordinator.dispatchRun(created.run.id, created.command.id, created.fencing_token);
    const ses = env.store.getSession(running.session_id!);
    env.mock.simulateExternalOutcome(ses.external_agent_id, "COMPLETED", "Finished naturally");
    env.mock.faults.cancelMode = "ALREADY_FINISHED";

    const cancelRes = await env.coordinator.cancelRun(env.principal, {
      run_id: running.id,
      reason: "Too late stop",
      idempotency_key: "cancel-ac07-1",
    });
    assert.equal(cancelRes.run.run_state, "SUCCEEDED");
    assert.equal(cancelRes.run.acceptance_state, "PENDING");
  });

  test("AC-08 & AC-24: Emergency Stop blocks new commands, replays idempotent receipts, and supports rescue cancel", async () => {
    const env = makeFixtureEnv("ac08");
    cleanups.push(env.cleanup);

    const created = env.coordinator.submitRun(env.principal, {
      task_id: "TASK-AC08",
      task_revision: 1,
      runtime: "mock",
      department_id: DEPT_A_ID,
      employee_id: EMP_A_ID,
      prompt: "Emergency stop & rescue test",
      idempotency_key: "idem-ac08-k1",
    });
    const running = await env.coordinator.dispatchRun(created.run.id, created.command.id, created.fencing_token);

    setEmergencyStopLatch(true, "Chủ tịch kích hoạt diễn tập Dừng khẩn", "Chủ tịch", env.root);

    const replay = env.coordinator.submitRun(env.principal, {
      task_id: "TASK-AC08",
      task_revision: 1,
      runtime: "mock",
      department_id: DEPT_A_ID,
      employee_id: EMP_A_ID,
      prompt: "Emergency stop & rescue test",
      idempotency_key: "idem-ac08-k1",
    });
    assert.equal(replay.replayed, true);
    assert.equal(replay.run.id, created.run.id);

    assert.throws(
      () =>
        env.coordinator.submitRun(env.principal, {
          task_id: "TASK-AC08-NEW",
          task_revision: 1,
          runtime: "mock",
          department_id: DEPT_A_ID,
          employee_id: EMP_A_ID,
          prompt: "Blocked new run",
          idempotency_key: "idem-ac08-k2",
        }),
      (err: any) => err instanceof RuntimeApiError && err.httpStatus === 423 && err.code === "EMERGENCY_STOP_ACTIVE"
    );

    const rescue = await env.coordinator.emergencyRescueCancel(env.principal, running.id, "DB outage rescue stop");
    assert.equal(rescue.ok, true);
    const journal = readEmergencyJournal(env.root);
    assert.ok(journal.some((j) => j.action === "EMERGENCY_CANCEL" && j.run_id === running.id && j.receipt_state === "CONFIRMED"));
  });

  test("AC-09 & F-10: Ordered events, >550 event pagination, persistent cursor, and epoch advance invalidating PASSED acceptance", async () => {
    const env = makeFixtureEnv("ac09");
    cleanups.push(env.cleanup);

    const created = env.coordinator.submitRun(env.principal, {
      task_id: "TASK-EPOCH-INV",
      task_revision: 1,
      runtime: "mock",
      department_id: DEPT_A_ID,
      employee_id: EMP_A_ID,
      prompt: "Timeline & epoch invalidation test",
      idempotency_key: "idem-ac09",
    });
    const running = await env.coordinator.dispatchRun(created.run.id, created.command.id, created.fencing_token);
    env.store.transitionRun(running.id, { run_state: "SUCCEEDED", acceptance_state: "NOT_READY" });
    exportAndValidateArtifact(env.store, running.id, {
      output_relative_path: "EpochInitial_BichTram_PHONG-SPCN_02_12_2026.md",
      content: "Initial epoch output",
    });
    const passed = submitAcceptanceDecision(env.store, env.principal, running.id, { decision: "PASSED" });
    assert.equal(passed.run.acceptance_state, "PASSED");

    // Emit 550 events in epoch 1 and verify paginated catch-up returns ALL 550 without truncation
    const batchEvents = Array.from({ length: 550 }, (_, i) => ({
      source_event_key: `bulk-${i}`,
      source_cursor: `cur-${i}`,
      event_type: "STEP_LOG",
      payload: { idx: i },
      occurred_at: new Date().toISOString(),
    }));
    const c1 = env.store.commitObservationEvents({
      session_id: running.session_id!,
      run_id: running.id,
      observer_owner: "obs-1",
      source_epoch: 1,
      source_seq: 550,
      last_cursor: "cur-549",
      history_complete: false,
      events: batchEvents,
    });
    assert.equal(c1.inserted, 550);
    assert.equal(env.store.getObservation(running.session_id!)?.last_cursor, "cur-549");

    // Paginate with page size 200 -> MUST read all events strictly monotonically!
    let cursor = 0;
    const collected = [];
    while (true) {
      const page = env.store.listEventsAfter(running.id, cursor, 200);
      if (page.length === 0) break;
      collected.push(...page);
      cursor = page[page.length - 1].event_seq;
    }
    assert.ok(collected.length >= 550);
    for (let i = 1; i < collected.length; i++) {
      assert.ok(collected[i].event_seq > collected[i - 1].event_seq);
    }

    // Epoch 2 advance -> invalidates prior PASSED acceptance & retires prior artifacts!
    const c2 = env.store.commitObservationEvents({
      session_id: running.session_id!,
      run_id: running.id,
      observer_owner: "obs-1",
      source_epoch: 2,
      source_seq: 1,
      last_cursor: "cur-e2-0",
      history_complete: true,
      events: [
        { source_event_key: "e2-k1", source_cursor: "cur-e2-0", event_type: "OUTPUT", payload: { epoch: 2 }, occurred_at: new Date().toISOString() },
      ],
    });
    assert.equal(c2.epoch_replaced, true);
    assert.equal(c2.acceptance_invalidated, true);
    assert.equal(env.store.getRun(running.id)?.acceptance_state, "PENDING");

    // Prior artifact is now superseded by epoch 2 -> trying to accept PASSED without exporting new artifact MUST fail 422!
    assert.throws(
      () => submitAcceptanceDecision(env.store, env.principal, running.id, { decision: "PASSED" }),
      (err: any) => err instanceof RuntimeApiError && err.httpStatus === 422 && err.code === "POLICY_BLOCKED"
    );
  });

  test("AC-10, AC-13, AC-19 & F-04: Real YEU-CAU/agent_tasks.json projection read-back, claim hold, stale attempt block & zero fake 65%", async () => {
    const env = makeFixtureEnv("ac10");
    cleanups.push(env.cleanup);
    process.env.NEXTAI_GROUP_ROOT = env.root;

    const created = env.coordinator.submitRun(env.principal, {
      task_id: "TASK-ACC-10",
      task_revision: 1,
      runtime: "mock",
      department_id: DEPT_A_ID,
      employee_id: EMP_A_ID,
      prompt: "Acceptance & outbox test",
      idempotency_key: "idem-ac10",
    });
    const running = await env.coordinator.dispatchRun(created.run.id, created.command.id, created.fencing_token);

    // AC-19: Running view MUST NOT fabricate 65% progress!
    const runningView = projectRunToLegacyTaskView({
      run_state: "RUNNING",
      acceptance_state: "NOT_READY",
      observation_state: "FRESH",
    });
    assert.equal(runningView.progress_pct, null);
    assert.equal(
      projectRunToLegacyTaskView({ run_state: "CANCEL_REQUESTED", acceptance_state: "NOT_READY", observation_state: "FRESH" }).ui_label,
      "Đang yêu cầu dừng"
    );

    env.store.transitionRun(running.id, { run_state: "SUCCEEDED", acceptance_state: "NOT_READY" });
    const preAccView = projectRunToLegacyTaskView({
      run_state: "SUCCEEDED",
      acceptance_state: "PENDING",
      observation_state: "FRESH",
    });
    assert.notEqual(preAccView.legacy_status, "COMPLETED");

    const exp = exportAndValidateArtifact(env.store, running.id, {
      output_relative_path: "BaoCaoKiemThu_BichTram_PHONG-SPCN_02_12_2026.md",
      content: "# Bao Cao Kiem Thu\nKet qua thuc te.",
    });
    assert.equal(exp.artifact.validation_result.valid, true);
    assert.equal(exp.run.acceptance_state, "PENDING");

    // Self-approval MUST be blocked!
    const selfPrincipal: AuthenticatedPrincipal = { ...env.principal, actor_id: EMP_A_ID };
    assert.throws(
      () => submitAcceptanceDecision(env.store, selfPrincipal, running.id, { decision: "PASSED", reason: "Self" }),
      (err: any) => err instanceof RuntimeApiError && err.httpStatus === 403 && err.code === "POLICY_BLOCKED"
    );

    const accRes = env.store.recordAcceptance({
      run_id: running.id,
      criteria_version: 1,
      artifact_hashes: [exp.artifact.sha256],
      checks: [{ name: "artifact_verified", passed: true }],
      decision: "PASSED",
      reason: "Chủ tịch nghiệm thu đạt",
      successor_run_id: null,
      actor: env.principal.actor_id,
    });
    assert.ok(accRes.outbox_operation_id);

    // F-02/F-04: Task claim MUST remain held BEFORE projection succeeds!
    assert.ok(env.store.getTaskClaim("TASK-ACC-10"), "Claim must stay held while outbox is PENDING!");

    // Simulated crash during projection leaves outbox PENDING & business task NOT COMPLETED!
    const failDrain = env.coordinator.drainOutbox({ simulateWriteFailure: true });
    assert.equal(failDrain.failed, 1);
    assert.equal(env.store.listPendingOutbox().length, 1);
    const beforeTasks = JSON.parse(fs.readFileSync(env.deptATasksPath, "utf-8"));
    assert.equal(beforeTasks.tasks.find((t: any) => t.task_id === "TASK-ACC-10").status, "IN_PROGRESS");

    // Retry drain -> actually mutates real YEU-CAU/agent_tasks.json, verifies read-back, and releases claim!
    const okDrain = env.coordinator.drainOutbox();
    assert.equal(okDrain.applied, 1);
    assert.equal(env.store.listPendingOutbox().length, 0);
    assert.equal(env.store.getTaskClaim("TASK-ACC-10"), null, "Claim released after verified projection!");

    const afterTasks = JSON.parse(fs.readFileSync(env.deptATasksPath, "utf-8"));
    const projectedTask = afterTasks.tasks.find((t: any) => t.task_id === "TASK-ACC-10");
    assert.equal(projectedTask.status, "COMPLETED");
    assert.equal(projectedTask.last_projected_run_id, running.id);
    assert.equal(projectedTask.last_projected_attempt_no, 1);
    assert.ok(afterTasks.applied_operations.includes(accRes.outbox_operation_id));

    // Stale attempt receipt (attempt_no=1 trying to overwrite already-projected attempt_no=2) -> CONFLICT!
    const staleJson = JSON.parse(fs.readFileSync(env.deptATasksPath, "utf-8"));
    staleJson.tasks.find((t: any) => t.task_id === "TASK-STALE-PROJ").last_projected_attempt_no = 2;
    fs.writeFileSync(env.deptATasksPath, JSON.stringify(staleJson, null, 2));
    env.store.enqueueOutbox({
      aggregate_id: "TASK-STALE-PROJ",
      aggregate_version: 1,
      target: "AGENT_TASK_PROJECTION",
      payload: {
        task_id: "TASK-STALE-PROJ",
        department_id: DEPT_A_ID,
        run_id: "RUN-OLD-ATTEMPT",
        attempt_no: 1,
        acceptance_id: "ACC-OLD",
        decision: "FAILED",
        actor: env.principal.actor_id,
      },
    });
    const staleDrain = env.coordinator.drainOutbox();
    assert.equal(staleDrain.conflicts, 1);
    assert.equal(staleDrain.applied, 0);
  });

  test("AC-11, AC-14 & F-03: Git worktree preserves dirty main, blocks archival on active/PENDING/dirty diff, archives cleanly after PASSED", async () => {
    const env = makeFixtureEnv("ac11");
    cleanups.push(env.cleanup);

    const gitRepoDir = path.join(env.root, "sample-git-repo");
    fs.mkdirSync(gitRepoDir, { recursive: true });
    execFileSync("git", ["init"], { cwd: gitRepoDir, stdio: "ignore" });
    execFileSync("git", ["config", "user.email", "ci@nextai.local"], { cwd: gitRepoDir, stdio: "ignore" });
    execFileSync("git", ["config", "user.name", "NextAI CI"], { cwd: gitRepoDir, stdio: "ignore" });
    fs.writeFileSync(path.join(gitRepoDir, "README.md"), "# Base Repo\n");
    execFileSync("git", ["add", "README.md"], { cwd: gitRepoDir, stdio: "ignore" });
    execFileSync("git", ["commit", "-m", "init"], { cwd: gitRepoDir, stdio: "ignore" });

    const dirtyFile = path.join(gitRepoDir, "dirty-main-uncommitted.txt");
    fs.writeFileSync(dirtyFile, "USER-WORK-IN-PROGRESS");

    const ws = createIsolatedWorkspace(env.store, {
      kind: "GIT_WORKTREE",
      task_id: "TASK-WT-11",
      repo_path: gitRepoDir,
      worktree_root: path.join(env.root, "worktrees"),
    });

    assert.equal(ws.kind, "GIT_WORKTREE");
    assert.ok(fs.existsSync(path.join(ws.canonical_path, "README.md")));
    assert.equal(fs.existsSync(path.join(ws.canonical_path, "dirty-main-uncommitted.txt")), false);

    const created = env.coordinator.submitRun(env.principal, {
      task_id: "TASK-WT-11",
      task_revision: 1,
      runtime: "mock",
      department_id: DEPT_A_ID,
      employee_id: EMP_A_ID,
      workspace_id: ws.id,
      prompt: "Work inside worktree",
      idempotency_key: "idem-wt-11",
    });
    const running = await env.coordinator.dispatchRun(created.run.id, created.command.id, created.fencing_token);

    // 1. Active run -> 409 DEPENDENCY_ACTIVE
    assert.throws(
      () => archiveWorkspaceSafely(env.store, ws.id, { expected_version: ws.version }),
      (err: any) => err instanceof RuntimeApiError && err.httpStatus === 409 && err.code === "DEPENDENCY_ACTIVE"
    );

    // 2. SUCCEEDED + PENDING (even AFTER artifact export!) -> STILL 409 DEPENDENCY_ACTIVE (F-03!)
    env.store.transitionRun(running.id, { run_state: "SUCCEEDED", acceptance_state: "NOT_READY" });
    exportAndValidateArtifact(env.store, running.id, {
      output_relative_path: "WorktreeResult_BichTram_PHONG-SPCN_02_12_2026.md",
      content: "Done inside worktree.",
    });
    assert.throws(
      () => archiveWorkspaceSafely(env.store, ws.id, { expected_version: ws.version }),
      (err: any) => err instanceof RuntimeApiError && err.httpStatus === 409 && err.code === "DEPENDENCY_ACTIVE"
    );

    // 3. Acceptance PASSED, but worktree has uncommitted dirty file -> STILL 409 DEPENDENCY_ACTIVE (F-03!)
    submitAcceptanceDecision(env.store, env.principal, running.id, { decision: "PASSED" });
    const wtDirty = path.join(ws.canonical_path, "uncommitted-work.txt");
    fs.writeFileSync(wtDirty, "UNEXPORTED-DIFF");
    assert.throws(
      () => archiveWorkspaceSafely(env.store, ws.id, { expected_version: ws.version }),
      (err: any) => err instanceof RuntimeApiError && err.httpStatus === 409 && err.code === "DEPENDENCY_ACTIVE"
    );
    assert.equal(fs.existsSync(wtDirty), true, "Dirty worktree file MUST NOT be deleted!");

    // 4. Clean worktree after PASSED acceptance -> archives cleanly!
    fs.unlinkSync(wtDirty);
    const archived = archiveWorkspaceSafely(env.store, ws.id, { expected_version: ws.version });
    assert.equal(archived.lifecycle, "ARCHIVED");
    assert.equal(fs.existsSync(ws.canonical_path), false);
    assert.equal(fs.readFileSync(dirtyFile, "utf-8"), "USER-WORK-IN-PROGRESS");
  });

  test("AC-12 & F-03 (PROBE-05): Blocks traversal, IN writes, ADS, junctions, no-workspace source copy, and secret files", () => {
    const env = makeFixtureEnv("ac12");
    cleanups.push(env.cleanup);

    const created = env.coordinator.submitRun(env.principal, {
      task_id: "TASK-AC12",
      task_revision: 1,
      runtime: "mock",
      department_id: DEPT_A_ID,
      employee_id: EMP_A_ID,
      prompt: "Boundary security test",
      idempotency_key: "idem-ac12",
    });

    assert.throws(
      () => exportAndValidateArtifact(env.store, created.run.id, { output_relative_path: "../IN/tamper.md", content: "evil" }),
      (err: any) => err instanceof RuntimeApiError && err.httpStatus === 403 && err.code === "WORKSPACE_ESCAPE_BLOCKED"
    );

    assert.throws(
      () =>
        assertSafePathWithinRoot({
          allowedRoot: env.root,
          candidatePath: path.join(env.root, "BUSINESS DATA", "IN", "override.txt"),
          groupRoot: env.root,
          forWrite: true,
        }),
      (err: any) => err instanceof RuntimeApiError && err.httpStatus === 403 && err.code === "WORKSPACE_ESCAPE_BLOCKED"
    );

    assert.throws(
      () => exportAndValidateArtifact(env.store, created.run.id, { output_relative_path: "report.md:hidden", content: "ads" }),
      (err: any) => err instanceof RuntimeApiError && err.httpStatus === 403 && err.code === "WORKSPACE_ESCAPE_BLOCKED"
    );

    // PROBE-05: Run without workspace CANNOT copy root-level private canary!
    const canaryPath = path.join(env.root, "private-canary", "secret.txt");
    fs.mkdirSync(path.dirname(canaryPath), { recursive: true });
    fs.writeFileSync(canaryPath, "CANARY-NO-COPY");
    assert.throws(
      () =>
        exportAndValidateArtifact(env.store, created.run.id, {
          output_relative_path: "Leak_BichTram_PHONG-SPCN_02_12_2026.md",
          source_file_path: canaryPath,
        }),
      (err: any) => err instanceof RuntimeApiError && err.httpStatus === 403 && err.code === "WORKSPACE_ESCAPE_BLOCKED"
    );

    // Even WITH an isolated workspace, sensitive files (.env.local) inside workspace are blocked!
    const ws = createIsolatedWorkspace(env.store, { kind: "ARTIFACT_DIR", task_id: "TASK-AC12-WS" });
    const wsRun = env.coordinator.submitRun(env.principal, {
      task_id: "TASK-AC12-WS",
      task_revision: 1,
      runtime: "mock",
      department_id: DEPT_A_ID,
      employee_id: EMP_A_ID,
      workspace_id: ws.id,
      prompt: "Secret copy test",
      idempotency_key: "idem-ac12-ws",
    }).run;
    const envSecret = path.join(ws.canonical_path, ".env.local");
    fs.writeFileSync(envSecret, "SECRET=123");
    assert.throws(
      () =>
        exportAndValidateArtifact(env.store, wsRun.id, {
          output_relative_path: "EnvLeak_BichTram_PHONG-SPCN_02_12_2026.md",
          source_file_path: envSecret,
        }),
      (err: any) => err instanceof RuntimeApiError && err.httpStatus === 403 && err.code === "WORKSPACE_ESCAPE_BLOCKED"
    );

    // Real junction inside OUT pointing to IN -> blocked!
    const linkPath = path.join(env.root, "BUSINESS DATA", "OUT", "escape-junction");
    fs.symlinkSync(path.join(env.root, "BUSINESS DATA", "IN"), linkPath, process.platform === "win32" ? "junction" : "dir");
    assert.throws(
      () =>
        exportAndValidateArtifact(env.store, created.run.id, {
          output_relative_path: "escape-junction/pwned.md",
          content: "escaped",
        }),
      (err: any) => err instanceof RuntimeApiError && err.httpStatus === 403 && err.code === "WORKSPACE_ESCAPE_BLOCKED"
    );

    const jsonExp = exportAndValidateArtifact(env.store, created.run.id, {
      output_relative_path: "khoi-cong-nghe-san-pham/debug_meta.json",
      content: JSON.stringify({ internal: true }),
    });
    assert.equal(jsonExp.artifact.validation_result.hidden_from_chairman, true);
  });

  test("AC-15 & AC-23: Messaging queue revalidation/expiry, steer stale rejection, interrupt successor & natural-finish SUPERSEDED", async () => {
    const env = makeFixtureEnv("ac15");
    cleanups.push(env.cleanup);

    const created = env.coordinator.submitRun(env.principal, {
      task_id: "TASK-AC15",
      task_revision: 1,
      runtime: "mock",
      department_id: DEPT_A_ID,
      employee_id: EMP_A_ID,
      prompt: "Initial turn",
      idempotency_key: "idem-ac15",
    });
    const running = await env.coordinator.dispatchRun(created.run.id, created.command.id, created.fencing_token);

    const q1 = await sendRuntimeMessage(env.coordinator, env.principal, running.id, {
      mode: "queue",
      body_text: "Follow up after revision drift",
      idempotency_key: "msg-q1",
      current_task_revision: 1,
    });
    assert.equal(q1.message.delivery_state, "ACCEPTED");
    const deqDrift = await processQueuedMessagesForRun(env.coordinator, running.id, { current_task_revision: 2 });
    assert.equal(deqDrift[0].delivery_state, "BLOCKED_REVALIDATION");

    await sendRuntimeMessage(env.coordinator, env.principal, running.id, {
      mode: "queue",
      body_text: "Expiring follow up",
      idempotency_key: "msg-q2",
      expires_in_ms: 100,
    });
    const deqExp = await processQueuedMessagesForRun(env.coordinator, running.id, {
      current_task_revision: 1,
      now_ms: Date.now() + 5000,
    });
    assert.equal(deqExp[0].delivery_state, "EXPIRED");

    await assert.rejects(
      () =>
        sendRuntimeMessage(env.coordinator, env.principal, running.id, {
          mode: "steer",
          body_text: "Wrong turn steer",
          idempotency_key: "msg-steer-stale",
          expected_session_id: running.session_id!,
          expected_turn_id: "turn-WRONG-999",
          expected_run_version: running.version,
        }),
      (err: any) => err instanceof RuntimeApiError && err.httpStatus === 409 && err.code === "STALE_TARGET"
    );

    const steerOk = await sendRuntimeMessage(env.coordinator, env.principal, running.id, {
      mode: "steer",
      body_text: "Focus on summary table",
      idempotency_key: "msg-steer-ok",
      expected_session_id: running.session_id!,
      expected_turn_id: running.external_turn_id!,
      expected_run_version: running.version,
    });
    assert.equal(steerOk.message.delivery_state, "DELIVERED");

    const ses = env.store.getSession(running.session_id!);
    env.mock.simulateExternalOutcome(ses.external_agent_id, "COMPLETED", "Done right before interrupt");
    env.mock.faults.cancelMode = "ALREADY_FINISHED";

    const intRes = await sendRuntimeMessage(env.coordinator, env.principal, running.id, {
      mode: "interrupt",
      body_text: "Redo with new direction",
      idempotency_key: "msg-int-ac23",
    });
    assert.equal(intRes.target_run.run_state, "SUCCEEDED");
    assert.equal(intRes.target_run.acceptance_state, "SUPERSEDED");
    assert.ok(intRes.superseded_acceptance_id);
    assert.ok(intRes.successor_run);
    assert.equal(env.store.getTaskClaim("TASK-AC15")?.run_id, intRes.successor_run!.id);
  });

  test("AC-16 & F-08: Enforces real handoff records, HR fail-closed, employee-department match, provider routing, depth & children limits", () => {
    const env = makeFixtureEnv("ac16");
    cleanups.push(env.cleanup);

    // F-08: Magic FIXTURE- prefix MUST be rejected!
    assert.throws(
      () =>
        env.coordinator.submitRun(env.principal, {
          task_id: "TASK-MAGIC",
          task_revision: 1,
          runtime: "mock",
          department_id: DEPT_A_ID,
          employee_id: "FIXTURE-EMP-999",
          prompt: "Bypass attempt",
          idempotency_key: "idem-magic",
        }),
      (err: any) => err instanceof RuntimeApiError && err.httpStatus === 403 && err.code === "POLICY_BLOCKED"
    );

    // F-08: Valid employee assigned to WRONG department MUST be rejected!
    assert.throws(
      () =>
        env.coordinator.submitRun(env.principal, {
          task_id: "TASK-WRONG-DEPT",
          task_revision: 1,
          runtime: "mock",
          department_id: DEPT_B_ID,
          employee_id: EMP_A_ID,
          prompt: "Wrong dept",
          idempotency_key: "idem-wrong-dept",
        }),
      (err: any) => err instanceof RuntimeApiError && err.httpStatus === 403 && err.code === "POLICY_BLOCKED"
    );

    // F-08: Unregistered provider/model override MUST be rejected!
    assert.throws(
      () =>
        env.coordinator.submitRun(env.principal, {
          task_id: "TASK-BAD-MODEL",
          task_revision: 1,
          runtime: "mock",
          department_id: DEPT_A_ID,
          employee_id: EMP_A_ID,
          provider: "shadow-provider",
          model: "unapproved-999",
          prompt: "Bad routing",
          idempotency_key: "idem-bad-model",
        }),
      (err: any) => err instanceof RuntimeApiError && err.httpStatus === 403 && err.code === "POLICY_BLOCKED"
    );

    const rootRun = env.coordinator.submitRun(env.principal, {
      task_id: "TASK-ROOT",
      task_revision: 1,
      runtime: "mock",
      department_id: DEPT_A_ID,
      employee_id: EMP_A_ID,
      prompt: "Root",
      idempotency_key: "idem-root",
    }).run;

    // Cross-department without handoff -> 403
    assert.throws(
      () =>
        env.coordinator.submitRun(env.principal, {
          task_id: "TASK-CROSS-NO-HANDOFF",
          task_revision: 1,
          runtime: "mock",
          department_id: DEPT_B_ID,
          employee_id: EMP_B_ID,
          parent_run_id: rootRun.id,
          prompt: "Cross dept illegal",
          idempotency_key: "idem-cross-bad",
        }),
      (err: any) => err instanceof RuntimeApiError && err.httpStatus === 403 && err.code === "POLICY_BLOCKED"
    );

    // Forged / nonexistent handoff_id -> 403 (F-08!)
    assert.throws(
      () =>
        env.coordinator.submitRun(env.principal, {
          task_id: "TASK-CROSS-FORGED",
          task_revision: 1,
          runtime: "mock",
          department_id: DEPT_B_ID,
          employee_id: EMP_B_ID,
          parent_run_id: rootRun.id,
          handoff_id: "HND-FORGED-999",
          prompt: "Forged handoff",
          idempotency_key: "idem-cross-forged",
        }),
      (err: any) => err instanceof RuntimeApiError && err.httpStatus === 403 && err.code === "POLICY_BLOCKED"
    );

    // Expired handoff_id -> 403 (F-08!)
    assert.throws(
      () =>
        env.coordinator.submitRun(env.principal, {
          task_id: "TASK-CROSS-EXP",
          task_revision: 1,
          runtime: "mock",
          department_id: DEPT_B_ID,
          employee_id: EMP_B_ID,
          parent_run_id: rootRun.id,
          handoff_id: "HND-EXPIRED",
          prompt: "Expired handoff",
          idempotency_key: "idem-cross-exp",
        }),
      (err: any) => err instanceof RuntimeApiError && err.httpStatus === 403 && err.code === "POLICY_BLOCKED"
    );

    // Verified active HND-001 -> OK!
    const child1 = env.coordinator.submitRun(env.principal, {
      task_id: "TASK-C1",
      task_revision: 1,
      runtime: "mock",
      department_id: DEPT_B_ID,
      employee_id: EMP_B_ID,
      parent_run_id: rootRun.id,
      handoff_id: "HND-001",
      prompt: "Child 1",
      idempotency_key: "idem-c1",
    }).run;

    // Child 2 (same dept) -> OK (reaches max_children_active=2)
    env.coordinator.submitRun(env.principal, {
      task_id: "TASK-C2",
      task_revision: 1,
      runtime: "mock",
      department_id: DEPT_A_ID,
      employee_id: EMP_A_ID,
      parent_run_id: rootRun.id,
      prompt: "Child 2",
      idempotency_key: "idem-c2",
    });

    // Child 3 -> 429 CAPACITY_LIMIT
    assert.throws(
      () =>
        env.coordinator.submitRun(env.principal, {
          task_id: "TASK-C3",
          task_revision: 1,
          runtime: "mock",
          department_id: DEPT_A_ID,
          employee_id: EMP_A_ID,
          parent_run_id: rootRun.id,
          prompt: "Child 3 overflow",
          idempotency_key: "idem-c3",
        }),
      (err: any) => err instanceof RuntimeApiError && err.httpStatus === 429 && err.code === "CAPACITY_LIMIT"
    );

    const grandChild = env.coordinator.submitRun(env.principal, {
      task_id: "TASK-GC1",
      task_revision: 1,
      runtime: "mock",
      department_id: DEPT_B_ID,
      employee_id: EMP_B_ID,
      parent_run_id: child1.id,
      prompt: "Depth 2",
      idempotency_key: "idem-gc1",
    }).run;

    // Depth 3 -> 409 POLICY_BLOCKED
    assert.throws(
      () =>
        env.coordinator.submitRun(env.principal, {
          task_id: "TASK-GGC1",
          task_revision: 1,
          runtime: "mock",
          department_id: DEPT_B_ID,
          employee_id: EMP_B_ID,
          parent_run_id: grandChild.id,
          prompt: "Depth 3 blocked",
          idempotency_key: "idem-ggc1",
        }),
      (err: any) => err instanceof RuntimeApiError && err.httpStatus === 409 && err.code === "POLICY_BLOCKED"
    );

    // F-08: Corrupted company.config.json MUST fail closed (403 POLICY_BLOCKED)!
    const cfgPath = path.join(env.root, "00-HE-THONG-THONG-TIN-CHUNG", "01-DINH-HUONG-TAM-NHIN", "company.config.json");
    fs.writeFileSync(cfgPath, "{ BROKEN JSON !!!");
    assert.throws(
      () =>
        env.coordinator.submitRun(env.principal, {
          task_id: "TASK-CORRUPT-CFG",
          task_revision: 1,
          runtime: "native",
          department_id: DEPT_A_ID,
          employee_id: EMP_A_ID,
          prompt: "Should fail closed",
          idempotency_key: "idem-corrupt-cfg",
        }),
      (err: any) => err instanceof RuntimeApiError && err.httpStatus === 403 && err.code === "POLICY_BLOCKED"
    );
  });

  test("AC-17: Signed webhook verifies HMAC, deduplicates, dry-runs safely, blocks loops & emergency stop", async () => {
    const env = makeFixtureEnv("ac17");
    cleanups.push(env.cleanup);

    const rule = env.store.createTriggerRule({
      name: "GitHub Issue Triage",
      source: "github",
      connector_id: "gh-main",
      event_types: ["issues.opened"],
      filter_spec: [
        { field: "repository.name", op: "eq", value: "nextai-core" },
        { field: "issue.title", op: "contains", value: "URGENT" },
      ],
      task_template_id: "TPL-TRIAGE",
      allowed_scope: DEPT_A_ID,
      enabled: true,
      dedup_policy: "DELIVERY_ID",
      expiry_seconds: 3600,
      max_concurrency: 2,
    });

    const dry = dryRunTriggerRule(rule, {
      event_type: "issues.opened",
      payload: { repository: { name: "nextai-core" }, issue: { title: "[URGENT] Fix build" } },
    });
    assert.equal(dry.matched, true);
    assert.equal(env.store.listRuns().length, 0);

    const secret = "super-webhook-secret-2026";
    const body1 = JSON.stringify({
      event_type: "issues.opened",
      repository: { name: "nextai-core" },
      issue: { title: "[URGENT] Production check" },
      api_key: "sk-secret123456789012345",
    });
    const sig1 = signWebhookPayload(body1, secret);

    await assert.rejects(
      () =>
        ingestSignedWebhookEvent(env.coordinator, {
          connector_id: "gh-main",
          raw_body: body1,
          headers: new Headers({ "x-hub-signature-256": "sha256=deadbeef", "x-github-delivery": "deliv-1", "x-github-event": "issues.opened" }),
          secret_override: secret,
        }),
      (err: any) => err instanceof RuntimeApiError && err.httpStatus === 401 && err.code === "AUTH_REQUIRED"
    );

    const ok1 = await ingestSignedWebhookEvent(env.coordinator, {
      connector_id: "gh-main",
      raw_body: body1,
      headers: new Headers({ "x-hub-signature-256": sig1, "x-github-delivery": "deliv-1", "x-github-event": "issues.opened" }),
      secret_override: secret,
      runtime_override: "mock",
      employee_id_override: EMP_A_ID,
    });
    assert.equal(ok1.duplicate, false);
    assert.equal(ok1.trigger_runs.length, 1);
    assert.equal(env.store.listIntegrationEvents(5)[0].sanitized_payload.api_key, "[REDACTED]");

    const dup1 = await ingestSignedWebhookEvent(env.coordinator, {
      connector_id: "gh-main",
      raw_body: body1,
      headers: new Headers({ "x-hub-signature-256": sig1, "x-github-delivery": "deliv-1", "x-github-event": "issues.opened" }),
      secret_override: secret,
    });
    assert.equal(dup1.duplicate, true);

    const tampered = JSON.stringify({ event_type: "issues.opened", repository: { name: "nextai-core" }, issue: { title: "[URGENT] Tampered" } });
    await assert.rejects(
      () =>
        ingestSignedWebhookEvent(env.coordinator, {
          connector_id: "gh-main",
          raw_body: tampered,
          headers: new Headers({
            "x-hub-signature-256": signWebhookPayload(tampered, secret),
            "x-github-delivery": "deliv-1",
            "x-github-event": "issues.opened",
          }),
          secret_override: secret,
        }),
      (err: any) => err instanceof RuntimeApiError && err.httpStatus === 409 && err.code === "IDEMPOTENCY_CONFLICT"
    );

    const loopBody = JSON.stringify({
      event_type: "issues.opened",
      origin_run_id: ok1.trigger_runs[0].run_id,
      repository: { name: "nextai-core" },
      issue: { title: "[URGENT] Self trigger" },
    });
    const loopRes = await ingestSignedWebhookEvent(env.coordinator, {
      connector_id: "gh-main",
      raw_body: loopBody,
      headers: new Headers({
        "x-hub-signature-256": signWebhookPayload(loopBody, secret),
        "x-github-delivery": "deliv-loop",
        "x-github-event": "issues.opened",
      }),
      secret_override: secret,
    });
    assert.equal(loopRes.status, "BLOCKED_LOOP");

    setEmergencyStopLatch(true, "Webhook freeze test", "Chủ tịch", env.root);
    const emgBody = JSON.stringify({
      event_type: "issues.opened",
      repository: { name: "nextai-core" },
      issue: { title: "[URGENT] During stop" },
    });
    const emgRes = await ingestSignedWebhookEvent(env.coordinator, {
      connector_id: "gh-main",
      raw_body: emgBody,
      headers: new Headers({
        "x-hub-signature-256": signWebhookPayload(emgBody, secret),
        "x-github-delivery": "deliv-emg",
        "x-github-event": "issues.opened",
      }),
      secret_override: secret,
    });
    assert.equal(emgRes.status, "BLOCKED_POLICY");
    assert.equal(emgRes.trigger_runs[0].run_id, null);
  });

  test("AC-18 & F-01 (PROBE-03/04): Scoped token resource authorization matrix, stream revocation & Chairman global access", async () => {
    const env = makeFixtureEnv("ac18");
    cleanups.push(env.cleanup);

    // Create runs in BOTH Dept A and Dept B as Chairman
    const runA = env.coordinator.submitRun(env.principal, {
      task_id: "TASK-A-AUTH",
      task_revision: 1,
      runtime: "mock",
      department_id: DEPT_A_ID,
      employee_id: EMP_A_ID,
      prompt: "Dept A run",
      idempotency_key: "idem-auth-a",
    });
    const runB = env.coordinator.submitRun(env.principal, {
      task_id: "TASK-B-AUTH",
      task_revision: 1,
      runtime: "mock",
      department_id: DEPT_B_ID,
      employee_id: EMP_B_ID,
      prompt: "Dept B run",
      idempotency_key: "idem-auth-b",
    });
    await env.coordinator.dispatchRun(runB.run.id, runB.command.id, runB.fencing_token);
    env.store.transitionRun(runB.run.id, { run_state: "SUCCEEDED", acceptance_state: "NOT_READY" });
    exportAndValidateArtifact(env.store, runB.run.id, {
      output_relative_path: "DeptBReport_PhucLam_PHONG-MKT_02_12_2026.md",
      content: "Dept B evidence",
    });

    const { raw_token, record } = issueScopedClientToken({
      actor_id: "svc:dept-a-reviewer",
      actor_name: "Dept A Reviewer",
      scopes: ["runtime:read", "runtime:accept", "runtime:cancel", "runtime:message"],
      allowed_departments: [DEPT_A_ID],
      root: env.root,
    });

    const pDeptA = authenticateRuntimeRequest(new Headers({ authorization: `Bearer ${raw_token}` }), "runtime:read", {
      root: env.root,
    });
    assert.equal(isPrincipalTokenValid(pDeptA, env.root), true);

    // PROBE-04: listRuns with dept A principal ONLY returns Dept A runs (ZERO Dept B leak!)
    const scopedList = env.store.listRuns({ allowed_departments: pDeptA.allowed_departments });
    assert.equal(scopedList.some((r) => r.department_id === DEPT_B_ID), false);
    assert.equal(scopedList.some((r) => r.id === runA.run.id), true);

    // PROBE-03: Dept A reviewer CANNOT accept Dept B run!
    assert.throws(
      () => submitAcceptanceDecision(env.store, pDeptA, runB.run.id, { decision: "PASSED" }),
      (err: any) => err instanceof RuntimeApiError && err.httpStatus === 403 && err.code === "SCOPE_DENIED"
    );

    // Dept A principal CANNOT cancel, message, or read command of Dept B run!
    await assert.rejects(
      () => env.coordinator.cancelRun(pDeptA, { run_id: runB.run.id, reason: "Cross cancel", idempotency_key: "cross-canc-1" }),
      (err: any) => err instanceof RuntimeApiError && err.httpStatus === 403 && err.code === "SCOPE_DENIED"
    );
    await assert.rejects(
      () => sendRuntimeMessage(env.coordinator, pDeptA, runB.run.id, { mode: "queue", body_text: "Hijack", idempotency_key: "cross-msg-1" }),
      (err: any) => err instanceof RuntimeApiError && err.httpStatus === 403 && err.code === "SCOPE_DENIED"
    );
    assert.throws(
      () => authorizeCommandAccess(pDeptA, runB.command, runB.run),
      (err: any) => err instanceof RuntimeApiError && err.httpStatus === 403 && err.code === "SCOPE_DENIED"
    );

    // Chairman global principal (`*`) retains full access across BOTH departments!
    const chairmanList = env.store.listRuns({ allowed_departments: env.principal.allowed_departments });
    assert.equal(chairmanList.length, 2);

    // Revoking token immediately flips isPrincipalTokenValid -> false & rejects auth 401
    assert.equal(revokeScopedClientToken(record.token_id, env.root), true);
    assert.equal(isPrincipalTokenValid(pDeptA, env.root), false);
    assert.throws(
      () => authenticateRuntimeRequest(new Headers({ authorization: `Bearer ${raw_token}` }), "runtime:read", { root: env.root }),
      (err: any) => err instanceof RuntimeApiError && err.httpStatus === 401 && err.code === "AUTH_REQUIRED"
    );

    // CSRF Origin mismatch block & secret redaction
    assert.throws(
      () =>
        authenticateRuntimeRequest(new Headers({ host: "127.0.0.1:9999", origin: "https://evil.example.com" }), "runtime:run", {
          isMutation: true,
          root: env.root,
        }),
      (err: any) => err instanceof RuntimeApiError && err.httpStatus === 403 && err.code === "SCOPE_DENIED"
    );
    const clean = redactSensitiveData({ note: "Leaked sk-abcdef1234567890", authorization: "Bearer xyz" });
    assert.equal(clean.authorization, "[REDACTED]");
    assert.equal(clean.note.includes("sk-abcdef"), false);
  });

  test("AUDIT U-02 (F-02, PROBE-01/02): Blocks deleted/tampered artifacts, forged hashes, failed checks, and criteria_version mismatch", async () => {
    const env = makeFixtureEnv("u02-acc");
    cleanups.push(env.cleanup);

    const created = env.coordinator.submitRun(env.principal, {
      task_id: "TASK-U02-ACC",
      task_revision: 1,
      runtime: "mock",
      department_id: DEPT_A_ID,
      employee_id: EMP_A_ID,
      prompt: "Strict acceptance",
      idempotency_key: "idem-u02-acc",
    });
    const run = await env.coordinator.dispatchRun(created.run.id, created.command.id, created.fencing_token);
    env.store.transitionRun(run.id, { run_state: "SUCCEEDED", acceptance_state: "NOT_READY" });
    const exp = exportAndValidateArtifact(env.store, run.id, {
      output_relative_path: "StrictAcc_BichTram_PHONG-SPCN_02_12_2026.md",
      content: "Original verified report",
    });
    const absArt = path.resolve(env.root, exp.artifact.output_relative_path);

    // 1. Failed check -> 422 POLICY_BLOCKED (PROBE-02)
    assert.throws(
      () => submitAcceptanceDecision(env.store, env.principal, run.id, { decision: "PASSED", checks: [{ name: "required_test", passed: false }] }),
      (err: any) => err instanceof RuntimeApiError && err.httpStatus === 422 && err.code === "POLICY_BLOCKED"
    );

    // 2. Forged artifact_hashes -> 409 VERSION_CONFLICT (PROBE-01)
    assert.throws(
      () => submitAcceptanceDecision(env.store, env.principal, run.id, { decision: "PASSED", artifact_hashes: ["deadbeef-forged"] }),
      (err: any) => err instanceof RuntimeApiError && err.httpStatus === 409 && err.code === "VERSION_CONFLICT"
    );

    // 3. Wrong criteria_version -> 409 VERSION_CONFLICT (F-02)
    assert.throws(
      () => submitAcceptanceDecision(env.store, env.principal, run.id, { decision: "PASSED", criteria_version: 99 }),
      (err: any) => err instanceof RuntimeApiError && err.httpStatus === 409 && err.code === "VERSION_CONFLICT"
    );

    // 4. Tampered bytes on disk -> 409 VERSION_CONFLICT
    fs.writeFileSync(absArt, "TAMPERED CONTENT AFTER EXPORT");
    assert.throws(
      () => submitAcceptanceDecision(env.store, env.principal, run.id, { decision: "PASSED" }),
      (err: any) => err instanceof RuntimeApiError && err.httpStatus === 409 && err.code === "VERSION_CONFLICT"
    );

    // 5. Deleted file on disk -> 409 VERSION_CONFLICT (PROBE-01)
    fs.unlinkSync(absArt);
    assert.throws(
      () => submitAcceptanceDecision(env.store, env.principal, run.id, { decision: "PASSED" }),
      (err: any) => err instanceof RuntimeApiError && err.httpStatus === 409 && err.code === "VERSION_CONFLICT"
    );
  });

  test("AUDIT U-03 & U-04 (F-04 PROBE-06 & F-07 PROBE-08): Missing target task stays PENDING; concurrency cap=2 holds excess runs QUEUED", async () => {
    const env = makeFixtureEnv("u03-u04");
    cleanups.push(env.cleanup);

    // PROBE-06: Acceptance for a task_id deleted/absent from agent_tasks.json MUST NOT report applied=1!
    const missingTaskRun = env.coordinator.submitRun(env.principal, {
      task_id: "TASK-NONEXISTENT-IN-JSON",
      task_revision: 1,
      runtime: "mock",
      department_id: DEPT_A_ID,
      employee_id: EMP_A_ID,
      prompt: "No business task row",
      idempotency_key: "idem-missing-proj",
    });
    // Simulate business task disappearing from agent_tasks.json before acceptance projection runs
    const tasksDoc = JSON.parse(fs.readFileSync(env.deptATasksPath, "utf-8"));
    tasksDoc.tasks = tasksDoc.tasks.filter((t: any) => t.task_id !== "TASK-NONEXISTENT-IN-JSON");
    fs.writeFileSync(env.deptATasksPath, JSON.stringify(tasksDoc, null, 2));
    await env.coordinator.dispatchRun(missingTaskRun.run.id, missingTaskRun.command.id, missingTaskRun.fencing_token);
    env.store.transitionRun(missingTaskRun.run.id, { run_state: "SUCCEEDED", acceptance_state: "NOT_READY" });
    exportAndValidateArtifact(env.store, missingTaskRun.run.id, {
      output_relative_path: "MissingTask_BichTram_PHONG-SPCN_02_12_2026.md",
      content: "Evidence",
    });
    const accMissing = submitAcceptanceDecision(env.store, env.principal, missingTaskRun.run.id, { decision: "PASSED" });
    assert.equal(accMissing.projection.applied, 0, "MUST NOT report applied=1 when task_id is absent!");
    assert.equal(accMissing.projection.failed, 1);
    assert.equal(env.store.listPendingOutbox().length, 1);
    assert.ok(env.store.getTaskClaim("TASK-NONEXISTENT-IN-JSON"), "Claim stays held until projection succeeds!");

    // PROBE-08: Dynamic concurrency limit=2 across 8 runs -> strictly <= 2 RUNNING, remaining 6 QUEUED!
    process.env.NEXTAI_RUNTIME_MAX_CONCURRENT = "2";
    assert.equal(RUNTIME_LIMITS.max_concurrent_runs, 2);

    const states: string[] = [];
    for (let i = 0; i < 8; i++) {
      const c = env.coordinator.submitRun(env.principal, {
        task_id: `TASK-CAP-${i}`,
        task_revision: 1,
        runtime: "mock",
        department_id: DEPT_A_ID,
        employee_id: EMP_A_ID,
        prompt: `Concurrency run ${i}`,
        idempotency_key: `idem-cap-${i}`,
      });
      const r = await env.coordinator.dispatchRun(c.run.id, c.command.id, c.fencing_token);
      states.push(r.run_state);
    }
    const runningCount = states.filter((s) => s === "RUNNING").length;
    const queuedCount = states.filter((s) => s === "QUEUED").length;
    assert.equal(runningCount, 2, `Expected strictly 2 RUNNING, got ${runningCount}`);
    assert.equal(queuedCount, 6, `Expected 6 backpressured QUEUED, got ${queuedCount}`);
  });

  const transpiledModuleCache = new Map<string, any>();
  function loadRouteInProcess(relativeUnderSrc: string): any {
    const buildRoot = path.resolve(__dirname, "..");
    const portalRoot = path.resolve(buildRoot, "..");
    const normRel = relativeUnderSrc.replace(/\\/g, "/");
    const filename = path.join(portalRoot, "src", normRel);
    if (transpiledModuleCache.has(filename)) {
      return transpiledModuleCache.get(filename);
    }
    const ts = require(path.join(portalRoot, "node_modules", "typescript"));
    const js = ts.transpileModule(fs.readFileSync(filename, "utf-8"), {
      compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, esModuleInterop: true },
    }).outputText;
    const mod: any = new (Module as any)(filename, module);
    mod.filename = filename;
    mod.paths = (Module as any)._nodeModulePaths(path.dirname(filename));
    const baseReq = Module.createRequire(filename);
    mod.require = (id: string) => {
      if (id.startsWith("@/")) {
        const sub = id.slice(2);
        const compiledPath = path.join(buildRoot, "src", sub);
        try {
          return require(compiledPath);
        } catch {
          const tsCandidate = path.join(portalRoot, "src", `${sub}.ts`);
          if (fs.existsSync(tsCandidate)) return loadRouteInProcess(`${sub}.ts`);
          const idxCandidate = path.join(portalRoot, "src", sub, "index.ts");
          if (fs.existsSync(idxCandidate)) return loadRouteInProcess(`${sub}/index.ts`);
          throw new Error(`Cannot resolve @/${sub}`);
        }
      }
      if (id.startsWith("./") || id.startsWith("../")) {
        const resolved = path.resolve(path.dirname(filename), id);
        const relToSrc = path.relative(path.join(portalRoot, "src"), resolved).replace(/\\/g, "/");
        if (!relToSrc.startsWith("..")) {
          const compiledPath = path.join(buildRoot, "src", relToSrc);
          try {
            return require(compiledPath);
          } catch {
            if (fs.existsSync(`${resolved}.ts`)) return loadRouteInProcess(`${relToSrc}.ts`);
            if (fs.existsSync(path.join(resolved, "index.ts"))) return loadRouteInProcess(`${relToSrc}/index.ts`);
          }
        }
      }
      return baseReq(id);
    };
    transpiledModuleCache.set(filename, mod.exports);
    mod._compile(js, filename);
    transpiledModuleCache.set(filename, mod.exports);
    return mod.exports;
  }

  async function allocateFreePort(): Promise<number> {
    return await new Promise((resolve, reject) => {
      const srv = http.createServer();
      srv.listen(0, "127.0.0.1", () => {
        const addr = srv.address();
        const port = typeof addr === "object" && addr ? addr.port : 0;
        srv.close(() => resolve(port));
      });
      srv.on("error", reject);
    });
  }

  async function waitForHttp(url: string, attempts = 25): Promise<{ status: number; json: any }> {
    for (let i = 0; i < attempts; i++) {
      try {
        const res = await fetch(url, { signal: AbortSignal.timeout(1500) });
        const json = await res.json().catch(() => null);
        return { status: res.status, json };
      } catch {}
      await new Promise((r) => setTimeout(r, 150));
    }
    throw new Error(`Timeout waiting for ${url}`);
  }

  function startFakeDaemonServer(opts: { enqueueDelayMs?: number } = {}) {
    const jobs = new Map<string, any>();
    let enqueueCalls = 0;
    let cancelCalls = 0;
    const server = http.createServer(async (req, res) => {
      const url = new URL(req.url || "/", "http://127.0.0.1");
      res.setHeader("Content-Type", "application/json; charset=utf-8");
      if (req.method === "GET" && url.pathname === "/health") {
        res.writeHead(200);
        res.end(JSON.stringify({ ok: true, architecture: "fake-daemon-test" }));
        return;
      }
      if (req.method === "POST" && url.pathname === "/jobs/enqueue") {
        const chunks: Buffer[] = [];
        for await (const c of req) chunks.push(Buffer.from(c));
        const body = JSON.parse(Buffer.concat(chunks).toString("utf-8") || "{}");
        enqueueCalls++;
        if (opts.enqueueDelayMs) {
          await new Promise((r) => setTimeout(r, opts.enqueueDelayMs));
        }
        const jobId = body.job_id || `fake-job-${enqueueCalls}`;
        const job = { job_id: jobId, status: "RUNNING", result_text: "", error: "", meta: body.meta || {}, received_body: body };
        jobs.set(jobId, job);
        res.writeHead(200);
        res.end(JSON.stringify({ ok: true, job_id: jobId, status: "RUNNING" }));
        return;
      }
      if (req.method === "POST" && url.pathname.startsWith("/jobs/") && url.pathname.endsWith("/cancel")) {
        const id = decodeURIComponent(url.pathname.slice("/jobs/".length, -"/cancel".length));
        cancelCalls++;
        const job = jobs.get(id);
        if (!job) {
          res.writeHead(404);
          res.end(JSON.stringify({ ok: false, cancelled: false, error: "Not found" }));
          return;
        }
        if (job.status === "COMPLETED" || job.status === "FAILED") {
          res.writeHead(200);
          res.end(JSON.stringify({ ok: true, cancelled: false, status: job.status, job_id: id }));
          return;
        }
        job.status = "CANCELLED";
        res.writeHead(200);
        res.end(JSON.stringify({ ok: true, accepted: true, cancelled: true, process_exited: true, status: "CANCELLED", job_id: id }));
        return;
      }
      if (req.method === "GET" && url.pathname === "/jobs") {
        res.writeHead(200);
        res.end(JSON.stringify({ ok: true, jobs: Array.from(jobs.values()) }));
        return;
      }
      if (req.method === "GET" && url.pathname.startsWith("/jobs/")) {
        const id = decodeURIComponent(url.pathname.slice("/jobs/".length));
        const job = jobs.get(id);
        if (!job) {
          res.writeHead(404);
          res.end(JSON.stringify({ ok: false, error: "Not found" }));
          return;
        }
        res.writeHead(200);
        res.end(JSON.stringify({ ok: true, job }));
        return;
      }
      res.writeHead(404);
      res.end(JSON.stringify({ ok: false }));
    });
    return {
      jobs,
      getEnqueueCalls: () => enqueueCalls,
      getCancelCalls: () => cancelCalls,
      start: async () => {
        const port = await allocateFreePort();
        await new Promise<void>((resolve) => server.listen(port, "127.0.0.1", () => resolve()));
        return { port, url: `http://127.0.0.1:${port}` };
      },
      stop: async () => {
        await new Promise<void>((resolve) => server.close(() => resolve()));
      },
    };
  }

  test("RE-AUDIT Priority 1: Strict task/workspace/output ownership, projector isolation & archive pending-outbox block", async () => {
    const env = makeFixtureEnv("reaudit-p1");
    cleanups.push(env.cleanup);

    // 1. Submitting a Dept A run referencing Dept B's business task -> 403 SCOPE_DENIED!
    assert.throws(
      () =>
        env.coordinator.submitRun(env.principal, {
          task_id: "TASK-DEPT-B-01",
          task_revision: 1,
          runtime: "mock",
          department_id: DEPT_A_ID,
          employee_id: EMP_A_ID,
          prompt: "Cross-dept task hijack attempt",
          idempotency_key: "idem-p1-cross-task",
        }),
      (err: any) => err instanceof RuntimeApiError && err.httpStatus === 403 && err.code === "SCOPE_DENIED"
    );

    // 2. Submitting a run with mismatched task_revision -> 409 VERSION_CONFLICT!
    const tasksA = JSON.parse(fs.readFileSync(env.deptATasksPath, "utf-8"));
    tasksA.tasks.push({
      task_id: "TASK-REV-CHECK",
      department_id: DEPT_A_ID,
      agent_id: "SPCN-AG-001",
      employee_code: EMP_A_ID,
      task_revision: 3,
      status: "IN_PROGRESS",
      title: "Revisioned Task",
    });
    fs.writeFileSync(env.deptATasksPath, JSON.stringify(tasksA, null, 2));
    assert.throws(
      () =>
        env.coordinator.submitRun(env.principal, {
          task_id: "TASK-REV-CHECK",
          task_revision: 1,
          runtime: "mock",
          department_id: DEPT_A_ID,
          employee_id: EMP_A_ID,
          prompt: "Stale revision",
          idempotency_key: "idem-p1-stale-rev",
        }),
      (err: any) => err instanceof RuntimeApiError && err.httpStatus === 409 && err.code === "VERSION_CONFLICT"
    );

    // 3. Submitting a Dept A run linked to a workspace owned by Dept B -> 403 SCOPE_DENIED!
    const wsDeptB = createIsolatedWorkspace(env.store, {
      kind: "ARTIFACT_DIR",
      task_id: "TASK-DEPT-B-01",
      department_id: DEPT_B_ID,
    });
    assert.equal(wsDeptB.department_id, DEPT_B_ID);
    assert.throws(
      () =>
        env.coordinator.submitRun(env.principal, {
          task_id: "TASK-ACC-10",
          task_revision: 1,
          runtime: "mock",
          department_id: DEPT_A_ID,
          employee_id: EMP_A_ID,
          workspace_id: wsDeptB.id,
          prompt: "Cross-dept workspace hijack",
          idempotency_key: "idem-p1-cross-ws",
        }),
      (err: any) => err instanceof RuntimeApiError && err.httpStatus === 403 && err.code === "SCOPE_DENIED"
    );

    // 4. Artifact output targeting ANOTHER department's subfolder -> 403 SCOPE_DENIED!
    const wsDeptA = createIsolatedWorkspace(env.store, {
      kind: "ARTIFACT_DIR",
      task_id: "TASK-ACC-10",
      department_id: DEPT_A_ID,
    });
    const runACreated = env.coordinator.submitRun(env.principal, {
      task_id: "TASK-ACC-10",
      task_revision: 1,
      runtime: "mock",
      department_id: DEPT_A_ID,
      employee_id: EMP_A_ID,
      workspace_id: wsDeptA.id,
      prompt: "Dept A own task",
      idempotency_key: "idem-p1-own-a",
    });
    const runA = await env.coordinator.dispatchRun(runACreated.run.id, runACreated.command.id, runACreated.fencing_token);
    assert.throws(
      () =>
        exportAndValidateArtifact(env.store, runA.id, {
          output_relative_path: `${DEPT_B_ID}/CrossOverwrite_BichTram_PHONG-SPCN_02_12_2026.md`,
          content: "Should be blocked",
        }),
      (err: any) => err instanceof RuntimeApiError && err.httpStatus === 403 && err.code === "SCOPE_DENIED"
    );

    // 5. Cross-run overwrite of existing artifact path -> 409 VERSION_CONFLICT!
    exportAndValidateArtifact(env.store, runA.id, {
      output_relative_path: "OwnedReport_BichTram_PHONG-SPCN_02_12_2026.md",
      content: "Original owner",
    });
    const runA2 = env.coordinator.submitRun(env.principal, {
      task_id: "TASK-REV-CHECK",
      task_revision: 3,
      runtime: "mock",
      department_id: DEPT_A_ID,
      employee_id: EMP_A_ID,
      prompt: "Second run",
      idempotency_key: "idem-p1-own-a2",
    }).run;
    assert.throws(
      () =>
        exportAndValidateArtifact(env.store, runA2.id, {
          output_relative_path: "OwnedReport_BichTram_PHONG-SPCN_02_12_2026.md",
          content: "Overwrite attempt",
        }),
      (err: any) => err instanceof RuntimeApiError && err.httpStatus === 409 && err.code === "VERSION_CONFLICT"
    );

    // 6. Strict department-only projector: Dept A outbox referencing Dept B task MUST NOT touch Dept B's JSON!
    const deptBBefore = fs.readFileSync(env.deptBTasksPath, "utf-8");
    env.store.enqueueOutbox({
      aggregate_id: "TASK-DEPT-B-01",
      aggregate_version: 1,
      target: "AGENT_TASK_PROJECTION",
      payload: {
        task_id: "TASK-DEPT-B-01",
        department_id: DEPT_A_ID,
        run_id: runA.id,
        attempt_no: 1,
        acceptance_id: "ACC-CROSS",
        decision: "PASSED",
        actor: env.principal.actor_id,
      },
    });
    const crossDrain = env.coordinator.drainOutbox();
    assert.equal(crossDrain.applied, 0);
    assert.equal(crossDrain.failed, 1);
    assert.equal(fs.readFileSync(env.deptBTasksPath, "utf-8"), deptBBefore, "Dept B agent_tasks.json MUST remain untouched!");

    // 7. Workspace archival blocked while outbox for its task is still PENDING (F-03)!
    env.store.transitionRun(runA.id, { run_state: "SUCCEEDED", acceptance_state: "PENDING" });
    env.store.recordAcceptance({
      run_id: runA.id,
      criteria_version: 1,
      artifact_hashes: env.store.listArtifactsForRun(runA.id).map((a) => a.sha256),
      checks: [{ name: "ok", passed: true }],
      decision: "PASSED",
      reason: "Approved before drain",
      successor_run_id: null,
      actor: env.principal.actor_id,
    });
    assert.throws(
      () => archiveWorkspaceSafely(env.store, wsDeptA.id, { expected_version: wsDeptA.version }),
      (err: any) => err instanceof RuntimeApiError && err.httpStatus === 409 && err.code === "DEPENDENCY_ACTIVE"
    );
    env.coordinator.drainOutbox();
    const archOk = archiveWorkspaceSafely(env.store, wsDeptA.id, { expected_version: wsDeptA.version });
    assert.equal(archOk.lifecycle, "ARCHIVED");
  });

  test("RE-AUDIT Priority 2 & 5 + Real HTTP PROBE-04: Worker /ready 503->200, Paseo 422 when unserved & GET /runs isolation", async () => {
    const env = makeFixtureEnv("reaudit-p2-http");
    // Delete SQLite before launching worker to verify HTTP 503 readiness BEFORE DB exists!
    env.store.close();
    const dbFile = path.join(env.root, "00-BAO-CAO-CHU-TICH", "runtime_v2.sqlite");
    for (const sfx of ["", "-wal", "-shm"]) {
      if (fs.existsSync(dbFile + sfx)) fs.unlinkSync(dbFile + sfx);
    }

    const portalRoot = path.resolve(__dirname, "..", "..");
    // Start isolated fake native backend so /ready is 100% deterministic in CI (where :4789 is NOT running!)
    const fakeNative = startFakeDaemonServer();
    const fakeNativeInfo = await fakeNative.start();
    const coordPort = await allocateFreePort();
    const child: ChildProcess = spawn(process.execPath, [path.join(portalRoot, "scripts", "runtime-coordinator.mjs")], {
      cwd: portalRoot,
      env: {
        ...process.env,
        NEXTAI_COORDINATOR_PORT: String(coordPort),
        NEXTAI_GROUP_ROOT: env.root,
        NEXTAI_DAEMON_URL: fakeNativeInfo.url,
        NEXTAI_COORDINATOR_BACKENDS: "native",
        NEXTAI_COORDINATOR_LOOP_MS: "60000",
      },
      stdio: "ignore",
    });

    const origCoordUrl = process.env.NEXTAI_COORDINATOR_URL;
    const origGroupRootSave = process.env.NEXTAI_GROUP_ROOT;
    try {
      // 1. Priority 5: Before DB exists -> /live is 200, /ready & /health MUST return HTTP 503!
      const liveRes = await waitForHttp(`http://127.0.0.1:${coordPort}/live`);
      assert.equal(liveRes.status, 200);
      assert.equal(liveRes.json?.alive, true);

      const readyBefore = await waitForHttp(`http://127.0.0.1:${coordPort}/ready`);
      assert.equal(readyBefore.status, 503);
      assert.equal(readyBefore.json?.ready, false);
      assert.equal(readyBefore.json?.db_present, false);

      const healthBefore = await waitForHttp(`http://127.0.0.1:${coordPort}/health`);
      assert.equal(healthBefore.status, 503);
      assert.deepEqual(healthBefore.json?.supported_backends, ["native"]);

      // 2. Initialize SQLite DB -> /ready & /health IMMEDIATELY flip to HTTP 200 (with reachable backend)!
      const freshStore = new RuntimeStore(env.root);
      const readyAfter = await waitForHttp(`http://127.0.0.1:${coordPort}/ready`);
      assert.equal(readyAfter.status, 200);
      assert.equal(readyAfter.json?.ready, true);
      assert.equal(readyAfter.json?.db_writable, true);
      assert.equal(readyAfter.json?.backends?.all_reachable, true);

      // 3. Priority 2: Real POST /api/runtime/v1/runs route with runtime="paseo" against native-only worker -> 422 BEFORE accepting!
      process.env.NEXTAI_GROUP_ROOT = env.root;
      process.env.NEXTAI_COORDINATOR_URL = `http://127.0.0.1:${coordPort}`;
      const { NextRequest } = require(path.join(portalRoot, "node_modules", "next", "server"));
      const runsRoute = loadRouteInProcess("app/api/runtime/v1/runs/route.ts");

      const paseoReq = new NextRequest("http://127.0.0.1/api/runtime/v1/runs", {
        method: "POST",
        headers: { "content-type": "application/json", "idempotency-key": "http-paseo-unserved-1" },
        body: JSON.stringify({
          task_id: "TASK-PASEO-UNSERVED",
          task_revision: 1,
          runtime: "paseo",
          department_id: DEPT_A_ID,
          employee_id: EMP_A_ID,
          prompt: "Should fail fast 422",
        }),
      });
      const paseoRes = await runsRoute.POST(paseoReq);
      const paseoJson = await paseoRes.json();
      assert.equal(paseoRes.status, 422, "Unserved Paseo backend MUST fail fast with 422 instead of 202 QUEUED!");
      assert.equal(paseoJson.error?.code, "UNSUPPORTED_CAPABILITY");
      assert.equal(freshStore.listRuns({ task_id: "TASK-PASEO-UNSERVED" }).length, 0, "Zero orphaned QUEUED rows!");

      // 4. Real HTTP PROBE-04: Dept A Bearer token calling real GET /api/runtime/v1/runs sees ONLY Dept A runs (ZERO Dept B leak!)
      const coord = new RuntimeCoordinator({ store: freshStore, adapters: { mock: new MockRuntimeAdapter() } });
      coord.submitRun(env.principal, {
        task_id: "TASK-ACC-10",
        task_revision: 1,
        runtime: "mock",
        department_id: DEPT_A_ID,
        employee_id: EMP_A_ID,
        prompt: "Dept A visible",
        idempotency_key: "http-probe04-a",
      });
      coord.submitRun(env.principal, {
        task_id: "TASK-DEPT-B-01",
        task_revision: 1,
        runtime: "mock",
        department_id: DEPT_B_ID,
        employee_id: EMP_B_ID,
        prompt: "Dept B hidden",
        idempotency_key: "http-probe04-b",
      });
      const tokA = issueScopedClientToken({
        root: env.root,
        actor_id: "dept-a-http-reader",
        actor_name: "Dept A HTTP Reader",
        scopes: ["runtime:read"],
        allowed_departments: [DEPT_A_ID],
      });
      const listRes = await runsRoute.GET(
        new NextRequest("http://127.0.0.1/api/runtime/v1/runs", {
          headers: { authorization: `Bearer ${tokA.raw_token}` },
        })
      );
      const listJson = await listRes.json();
      assert.equal(listRes.status, 200);
      assert.equal(listJson.runs.length, 1);
      assert.equal(listJson.runs[0].department_id, DEPT_A_ID);
      assert.equal(listJson.runs.some((r: any) => r.department_id === DEPT_B_ID), false);
      freshStore.close();
    } finally {
      child.kill();
      await fakeNative.stop();
      if (origCoordUrl !== undefined) process.env.NEXTAI_COORDINATOR_URL = origCoordUrl;
      else delete process.env.NEXTAI_COORDINATOR_URL;
      if (origGroupRootSave !== undefined) process.env.NEXTAI_GROUP_ROOT = origGroupRootSave;
      else delete process.env.NEXTAI_GROUP_ROOT;
      env.cleanup();
    }
  });

  test("RE-AUDIT Priority 2b & 3: Active Paseo consumer + 2-worker concurrent race + post-I/O stale write rejection", async () => {
    const env = makeFixtureEnv("reaudit-p3-race");
    cleanups.push(env.cleanup);

    // Part A: 2 competing coordinators racing concurrently on SQLite WAL with cap=2 -> strictly <= 2 RUNNING!
    process.env.NEXTAI_RUNTIME_MAX_CONCURRENT = "2";
    const mock1 = new MockRuntimeAdapter();
    const mock2 = new MockRuntimeAdapter();
    const store2 = new RuntimeStore(env.root);
    const coordW1 = new RuntimeCoordinator({ store: env.store, ownerId: "coord:W1", adapters: { mock: mock1 } });
    const coordW2 = new RuntimeCoordinator({ store: store2, ownerId: "coord:W2", adapters: { mock: mock2 } });

    const createdList = [];
    for (let i = 0; i < 6; i++) {
      const ownerCoord = i % 2 === 0 ? coordW1 : coordW2;
      createdList.push({
        coord: ownerCoord,
        created: ownerCoord.submitRun(env.principal, {
          task_id: `TASK-RACE-${i}`,
          task_revision: 1,
          runtime: "mock",
          department_id: DEPT_A_ID,
          employee_id: EMP_A_ID,
          prompt: `Race ${i}`,
          idempotency_key: `idem-race-${i}`,
        }),
      });
    }
    await Promise.all(
      createdList.map(({ coord, created }) => coord.dispatchRun(created.run.id, created.command.id, created.fencing_token))
    );
    const allRaceStates = createdList.map(({ created }) => env.store.getRun(created.run.id)?.run_state);
    assert.equal(allRaceStates.filter((s) => s === "RUNNING").length, 2, "Strictly 2 concurrent RUNNING under 2-worker race!");
    assert.equal(allRaceStates.filter((s) => s === "QUEUED").length, 4);
    store2.close();

    // Part B: Real runtime-coordinator.mjs consuming Paseo + rejecting stale post-I/O write after cancel!
    const fakeDaemon = startFakeDaemonServer({ enqueueDelayMs: 600 });
    const startedFake = await fakeDaemon.start();
    const portalRoot = path.resolve(__dirname, "..", "..");
    const coordPort = await allocateFreePort();

    // Separate clean fixture for worker process race + Paseo consumption
    const envW = makeFixtureEnv("reaudit-worker-cas");
    const child: ChildProcess = spawn(process.execPath, [path.join(portalRoot, "scripts", "runtime-coordinator.mjs")], {
      cwd: portalRoot,
      env: {
        ...process.env,
        NEXTAI_COORDINATOR_PORT: String(coordPort),
        NEXTAI_GROUP_ROOT: envW.root,
        NEXTAI_DAEMON_URL: startedFake.url,
        NEXTAI_PASEO_URL: startedFake.url,
        NEXTAI_ENABLE_PASEO_WORKER: "1",
        NEXTAI_COORDINATOR_LOOP_MS: "60000",
      },
      stdio: "ignore",
    });

    try {
      const h = await waitForHttp(`http://127.0.0.1:${coordPort}/ready`);
      assert.equal(h.status, 200);
      assert.ok(h.json.supported_backends.includes("paseo"));

      // 1. Submit Paseo run -> worker consumes it -> complete in fake backend -> reconcile to SUCCEEDED/PENDING!
      const pRun = envW.coordinator.submitRun(envW.principal, {
        task_id: "TASK-PASEO-LIVE",
        task_revision: 1,
        runtime: "paseo",
        department_id: DEPT_A_ID,
        employee_id: EMP_A_ID,
        prompt: "Paseo consumed by worker",
        idempotency_key: "idem-paseo-consumed",
      }).run;

      const d1 = await fetch(`http://127.0.0.1:${coordPort}/dispatch-once`, { method: "POST" }).then((r) => r.json());
      assert.equal(d1.cycle.dispatched, 1);
      const afterDispatch = envW.store.getRun(pRun.id)!;
      assert.equal(afterDispatch.run_state, "RUNNING");
      assert.ok(afterDispatch.external_turn_id);

      // Complete Paseo job on fake backend & trigger reconcile tick
      const fakeJob = fakeDaemon.jobs.get(afterDispatch.external_turn_id!);
      assert.ok(fakeJob);
      assert.equal(fakeJob.received_body.department_id, DEPT_A_ID);
      assert.equal(fakeJob.received_body.task_id, "TASK-PASEO-LIVE");
      assert.equal(fakeJob.received_body.permission_mode, "read-only");
      fakeJob.status = "COMPLETED";
      fakeJob.result_text = "Done via Paseo worker";

      await fetch(`http://127.0.0.1:${coordPort}/tick`, { method: "POST" });
      const finishedPaseo = envW.store.getRun(pRun.id)!;
      assert.equal(finishedPaseo.run_state, "SUCCEEDED");
      assert.equal(finishedPaseo.acceptance_state, "PENDING");

      // 2. Priority 3 Stale Post-I/O Race: submit a native run, fire /dispatch-once (fake daemon sleeps 350ms!),
      //    cancel run in SQLite while worker is awaiting network I/O -> worker's delayed response MUST be rejected!
      const raceRun = envW.coordinator.submitRun(envW.principal, {
        task_id: "TASK-LATE-WRITE",
        task_revision: 1,
        runtime: "native",
        department_id: DEPT_A_ID,
        employee_id: EMP_A_ID,
        prompt: "Cancelled mid-enqueue",
        idempotency_key: "idem-late-write",
      }).run;

      const dispatchPromise = fetch(`http://127.0.0.1:${coordPort}/dispatch-once`, { method: "POST" });
      dispatchPromise.catch(() => null);
      // Deterministically wait for worker to reserve STARTING while blocked on fake daemon's 600ms enqueue delay
      for (let i = 0; i < 30; i++) {
        if (envW.store.getRun(raceRun.id)?.run_state === "STARTING") break;
        await new Promise((r) => setTimeout(r, 20));
      }
      assert.equal(envW.store.getRun(raceRun.id)?.run_state, "STARTING");
      // Cancel externally & release claim while worker is still blocked on network I/O!
      envW.store.transitionRun(raceRun.id, { run_state: "CANCELLED", event_type: "EXTERNAL_CANCEL" });
      envW.store.releaseTaskClaim("TASK-LATE-WRITE", raceRun.id);

      const d2 = await (await dispatchPromise).json();
      assert.equal(envW.store.getRun(raceRun.id)?.run_state, "CANCELLED", "Stale worker MUST NOT overwrite CANCELLED back to RUNNING!");
      assert.ok(d2.stale_writes_rejected >= 1, `Expected stale_writes_rejected >= 1, got ${d2.stale_writes_rejected}`);
    } finally {
      child.kill();
      await fakeDaemon.stop();
      envW.cleanup();
    }
  });

  test("RE-AUDIT Priority 4: Task-locked required_checks block PASSED when missing or false", async () => {
    const env = makeFixtureEnv("reaudit-p4");
    cleanups.push(env.cleanup);

    const tasks = JSON.parse(fs.readFileSync(env.deptATasksPath, "utf-8"));
    tasks.tasks.push({
      task_id: "TASK-LOCKED-CRITERIA",
      department_id: DEPT_A_ID,
      agent_id: "SPCN-AG-001",
      employee_code: EMP_A_ID,
      task_revision: 1,
      criteria_version: 2,
      required_checks: ["unit_tests_pass", "security_scan_pass"],
      status: "IN_PROGRESS",
      title: "Strict Criteria Task",
    });
    fs.writeFileSync(env.deptATasksPath, JSON.stringify(tasks, null, 2));

    const created = env.coordinator.submitRun(env.principal, {
      task_id: "TASK-LOCKED-CRITERIA",
      task_revision: 1,
      runtime: "mock",
      department_id: DEPT_A_ID,
      employee_id: EMP_A_ID,
      prompt: "Locked criteria test",
      idempotency_key: "idem-p4-locked",
    });
    assert.deepEqual(created.run.policy_snapshot.required_checks, ["security_scan_pass", "unit_tests_pass"]);
    assert.equal(created.run.policy_snapshot.criteria_version, 2);

    const running = await env.coordinator.dispatchRun(created.run.id, created.command.id, created.fencing_token);
    env.store.transitionRun(running.id, { run_state: "SUCCEEDED", acceptance_state: "NOT_READY" });
    exportAndValidateArtifact(env.store, running.id, {
      output_relative_path: "LockedCriteria_BichTram_PHONG-SPCN_02_12_2026.md",
      content: "Verified deliverable",
    });

    // Missing required checks -> 422 POLICY_BLOCKED!
    assert.throws(
      () => submitAcceptanceDecision(env.store, env.principal, running.id, { decision: "PASSED", criteria_version: 2 }),
      (err: any) => err instanceof RuntimeApiError && err.httpStatus === 422 && err.code === "POLICY_BLOCKED"
    );

    // Partial (only 1 of 2 checks) -> STILL 422 POLICY_BLOCKED!
    assert.throws(
      () =>
        submitAcceptanceDecision(env.store, env.principal, running.id, {
          decision: "PASSED",
          criteria_version: 2,
          checks: [{ name: "unit_tests_pass", passed: true }],
        }),
      (err: any) => err instanceof RuntimeApiError && err.httpStatus === 422 && err.code === "POLICY_BLOCKED"
    );

    // Caller trying to fake MACHINE checks via checkbox WITHOUT persisted MACHINE receipts -> STILL 422 POLICY_BLOCKED!
    assert.throws(
      () =>
        submitAcceptanceDecision(env.store, env.principal, running.id, {
          decision: "PASSED",
          criteria_version: 2,
          checks: [
            { name: "unit_tests_pass", passed: true },
            { name: "security_scan_pass", passed: true },
          ],
        }),
      (err: any) => err instanceof RuntimeApiError && err.httpStatus === 422 && err.code === "POLICY_BLOCKED"
    );

    // Record real persisted MACHINE check receipts bound to (run_id, task_revision, artifact_sha256) -> PASSED cleanly!
    const artSha = env.store.listArtifactsForRun(running.id)[0].sha256;
    recordCheckReceiptForRun(env.store, env.principal, running.id, {
      check_name: "unit_tests_pass",
      check_kind: "MACHINE",
      passed: true,
      command: "npm run test:runtime",
      exit_code: 0,
      artifact_sha256: artSha,
    });
    recordCheckReceiptForRun(env.store, env.principal, running.id, {
      check_name: "security_scan_pass",
      check_kind: "MACHINE",
      passed: true,
      command: "npm run audit:sec",
      exit_code: 0,
      artifact_sha256: artSha,
    });
    const ok = submitAcceptanceDecision(env.store, env.principal, running.id, {
      decision: "PASSED",
      criteria_version: 2,
    });
    assert.equal(ok.run.acceptance_state, "PASSED");
    assert.equal(ok.projection.applied, 1);
  });

  test("RE-AUDIT Priority 5: Epoch invalidation reverts business task from COMPLETED & SSE drains >300 terminal events", async () => {
    const env = makeFixtureEnv("reaudit-p5");
    cleanups.push(env.cleanup);
    const origRoot = process.env.NEXTAI_GROUP_ROOT;
    process.env.NEXTAI_GROUP_ROOT = env.root;

    try {
      const created = env.coordinator.submitRun(env.principal, {
        task_id: "TASK-EPOCH-INV",
        task_revision: 1,
        runtime: "mock",
        department_id: DEPT_A_ID,
        employee_id: EMP_A_ID,
        prompt: "Epoch compensation & SSE test",
        idempotency_key: "idem-p5-epoch",
      });
      const running = await env.coordinator.dispatchRun(created.run.id, created.command.id, created.fencing_token);
      env.store.transitionRun(running.id, { run_state: "SUCCEEDED", acceptance_state: "NOT_READY" });
      exportAndValidateArtifact(env.store, running.id, {
        output_relative_path: "EpochComp_BichTram_PHONG-SPCN_02_12_2026.md",
        content: "Epoch 1 output",
      });

      // Seed observation epoch 1 and approve PASSED -> YEU-CAU/agent_tasks.json becomes COMPLETED!
      env.store.commitObservationEvents({
        session_id: running.session_id!,
        run_id: running.id,
        observer_owner: "obs-p5",
        source_epoch: 1,
        source_seq: 1,
        last_cursor: "c1",
        history_complete: true,
        events: [{ source_event_key: "ep1-1", source_cursor: "c1", event_type: "OUTPUT", payload: {}, occurred_at: new Date().toISOString() }],
      });
      const passed = submitAcceptanceDecision(env.store, env.principal, running.id, { decision: "PASSED" });
      assert.equal(passed.projection.applied, 1);
      const afterPassJson = JSON.parse(fs.readFileSync(env.deptATasksPath, "utf-8"));
      assert.equal(afterPassJson.tasks.find((t: any) => t.task_id === "TASK-EPOCH-INV").status, "COMPLETED");

      // Reconcile detects sourceEpoch=2 on SUCCEEDED run -> invalidates acceptance AND reverts business task to IN_PROGRESS!
      const rec = await reconcileRunWithBackend({
        store: env.store,
        adapter: env.mock,
        runId: running.id,
        sourceEpoch: 2,
      });
      assert.equal(rec.action, "UPDATED");
      assert.equal(env.store.getRun(running.id)?.acceptance_state, "PENDING");
      assert.ok(env.store.getTaskClaim("TASK-EPOCH-INV"), "Claim re-held after epoch invalidation!");
      const afterInvJson = JSON.parse(fs.readFileSync(env.deptATasksPath, "utf-8"));
      const revertedTask = afterInvJson.tasks.find((t: any) => t.task_id === "TASK-EPOCH-INV");
      assert.equal(revertedTask.status, "IN_PROGRESS", "Business task MUST revert from COMPLETED when epoch invalidates acceptance!");
      assert.equal(revertedTask.execution_stage, "PENDING_ACCEPTANCE");

      // SSE >300 events terminal drain via actual events route handler!
      for (let i = 0; i < 310; i++) {
        env.store.appendEvent(running.id, "BULK_STEP", { step: i });
      }
      const portalRoot = path.resolve(__dirname, "..", "..");
      const { NextRequest } = require(path.join(portalRoot, "node_modules", "next", "server"));
      const eventsRoute = loadRouteInProcess("app/api/runtime/v1/runs/[id]/events/route.ts");
      const sseRes = await eventsRoute.GET(
        new NextRequest(`http://127.0.0.1/api/runtime/v1/runs/${running.id}/events?after_seq=0`),
        { params: Promise.resolve({ id: running.id }) }
      );
      assert.equal(sseRes.status, 200);
      const sseBody = await sseRes.text();
      const eventFrames = sseBody.split("\n\n").filter((f: string) => f.includes("event: runtime_event") || f.includes("event: reset_required"));
      assert.ok(eventFrames.length >= 310, `Expected SSE to drain all >=310 events without truncation, got ${eventFrames.length}`);
      assert.ok(sseBody.includes("event: snapshot"));
    } finally {
      if (origRoot !== undefined) process.env.NEXTAI_GROUP_ROOT = origRoot;
      else delete process.env.NEXTAI_GROUP_ROOT;
    }
  });

  test("RE-AUDIT AC-08 & F-11: Rescue cancel succeeds with corrupted/unreadable SQLite + SQLite backup/restore bundle integrity", async () => {
    const env = makeFixtureEnv("reaudit-ac08-f11");
    const portalRoot = path.resolve(__dirname, "..", "..");
    const bakDir = path.join(os.tmpdir(), `nextai-test-rtbak-${Date.now()}`);
    const restoreRoot = path.join(os.tmpdir(), `nextai-test-rtres-${Date.now()}`);

    try {
      const created = env.coordinator.submitRun(env.principal, {
        task_id: "TASK-ACC-10",
        task_revision: 1,
        runtime: "mock",
        department_id: DEPT_A_ID,
        employee_id: EMP_A_ID,
        prompt: "DB outage rescue & backup drill",
        idempotency_key: "idem-ac08-corrupt-db",
      });
      const running = await env.coordinator.dispatchRun(created.run.id, created.command.id, created.fencing_token);

      // 1. Online SQLite VACUUM INTO backup & restore into fresh root + tamper detection!
      const bakOut = JSON.parse(
        execFileSync(process.execPath, [path.join(portalRoot, "scripts", "runtime-backup-restore.mjs"), "backup", bakDir, "--root", env.root], {
          cwd: portalRoot,
          encoding: "utf-8",
        })
      );
      assert.equal(bakOut.ok, true);
      assert.equal(bakOut.runs_count, 1);

      const resOut = JSON.parse(
        execFileSync(process.execPath, [path.join(portalRoot, "scripts", "runtime-backup-restore.mjs"), "restore", bakDir, "--root", restoreRoot], {
          cwd: portalRoot,
          encoding: "utf-8",
        })
      );
      assert.equal(resOut.ok, true);
      assert.equal(resOut.restored_runs, 1);

      // Tamper backup -> restore MUST fail closed even with --allow-overwrite!
      fs.appendFileSync(path.join(bakDir, "runtime_v2.sqlite"), "CORRUPTED");
      assert.throws(() =>
        execFileSync(
          process.execPath,
          [path.join(portalRoot, "scripts", "runtime-backup-restore.mjs"), "restore", bakDir, "--root", restoreRoot, "--allow-overwrite"],
          {
            cwd: portalRoot,
            stdio: "pipe",
          }
        )
      );

      // 2. Real DB outage: close store and overwrite SQLite file with corrupt garbage!
      env.store.close();
      const dbPath = path.join(env.root, "00-BAO-CAO-CHU-TICH", "runtime_v2.sqlite");
      fs.writeFileSync(dbPath, "NOT-A-VALID-SQLITE-FILE-CORRUPTED-OUTAGE");

      // Opening RuntimeStore now fails, YET emergencyRescueCancel succeeds using ONLY local recovery checkpoint!
      const rescueCoord = new RuntimeCoordinator({
        store: { root: env.root } as any,
        adapters: { mock: env.mock },
      });
      const rescueRes = await rescueCoord.emergencyRescueCancel(env.principal, running.id, "Real SQLite outage rescue");
      assert.equal(rescueRes.ok, true);
      const journal = readEmergencyJournal(env.root);
      assert.ok(journal.some((j) => j.run_id === running.id && j.receipt_state === "CONFIRMED"));
    } finally {
      fs.rmSync(bakDir, { recursive: true, force: true });
      fs.rmSync(restoreRoot, { recursive: true, force: true });
      env.cleanup();
    }
  });

  test("v2.3 Priority 1: Unified default MANAGED_V2 /api/work/run, idempotent replay & shared claim blocks legacy runner", async () => {
    const env = makeFixtureEnv("v23-p1");
    cleanups.push(env.cleanup);
    const origRoot = process.env.NEXTAI_GROUP_ROOT;
    const origFlag = process.env.NEXTAI_WORK_USE_RUNTIME_V2;
    process.env.NEXTAI_GROUP_ROOT = env.root;
    delete process.env.NEXTAI_WORK_USE_RUNTIME_V2; // Default MUST be MANAGED_V2 even without env var!

    try {
      const portalRoot = path.resolve(__dirname, "..", "..");
      const { NextRequest } = require(path.join(portalRoot, "node_modules", "next", "server"));
      const workRunRoute = loadRouteInProcess("app/api/work/run/route.ts");
      const { executeAgentTaskNow } = loadRouteInProcess("lib/agent-runner-service.ts");

      // 1. Default POST /api/work/run WITHOUT managed_v2 flag -> MUST return 202 MANAGED_V2!
      const r1 = await workRunRoute.POST(
        new NextRequest("http://127.0.0.1/api/work/run", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ task_id: "TASK-ACC-10", dispatch: false }),
        })
      );
      const j1 = await r1.json();
      assert.equal(r1.status, 202);
      assert.equal(j1.mode, "MANAGED_V2");
      assert.equal(j1.execution_engine, "managed_v2");
      assert.ok(j1.run_id);

      // 2. Duplicate POST /api/work/run on SAME task (no explicit Idempotency-Key) -> 200 replayed SAME run_id (zero duplicate!)
      const r2 = await workRunRoute.POST(
        new NextRequest("http://127.0.0.1/api/work/run", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ task_id: "TASK-ACC-10", dispatch: false }),
        })
      );
      const j2 = await r2.json();
      assert.equal(r2.status, 200);
      assert.equal(j2.replayed, true);
      assert.equal(j2.run_id, j1.run_id);

      // 3. Explicit legacy runner call while Runtime v2 holds task claim MUST BE REJECTED!
      const legacyAttempt = await executeAgentTaskNow("TASK-ACC-10", { allowLegacyExplicit: true });
      assert.equal(legacyAttempt.ok, false);
      assert.match(String(legacyAttempt.error || ""), /đang được giữ quyền xử lý|từ chối chạy trùng/i);
      const taskAfter = JSON.parse(fs.readFileSync(env.deptATasksPath, "utf-8")).tasks.find((t: any) => t.task_id === "TASK-ACC-10");
      assert.notEqual(taskAfter.status, "COMPLETED", "Managed task MUST NOT complete before acceptance!");
    } finally {
      if (origRoot !== undefined) process.env.NEXTAI_GROUP_ROOT = origRoot;
      else delete process.env.NEXTAI_GROUP_ROOT;
      if (origFlag !== undefined) process.env.NEXTAI_WORK_USE_RUNTIME_V2 = origFlag;
      else delete process.env.NEXTAI_WORK_USE_RUNTIME_V2;
    }
  });

  test("v2.3 Priority 2: Missing task 404, wrong assignee 403, legacy ws 403, business folder slug 403, pre-existing disk 409, read-only dirty worktree 403, roles & machine receipts", async () => {
    const env = makeFixtureEnv("v23-p2");
    cleanups.push(env.cleanup);

    // 1. Missing business task -> 404 RESOURCE_NOT_FOUND (fail-closed!)
    assert.throws(
      () =>
        env.coordinator.submitRun(env.principal, {
          task_id: "TASK-DOES-NOT-EXIST-ANYWHERE",
          task_revision: 1,
          runtime: "mock",
          department_id: DEPT_A_ID,
          employee_id: EMP_A_ID,
          prompt: "Missing task",
          idempotency_key: "v23-p2-missing",
        }),
      (err: any) => err instanceof RuntimeApiError && err.httpStatus === 404 && err.code === "RESOURCE_NOT_FOUND"
    );

    // 2. Wrong assignee on task -> 403 POLICY_BLOCKED!
    const tasksDoc = JSON.parse(fs.readFileSync(env.deptATasksPath, "utf-8"));
    tasksDoc.tasks.push({
      task_id: "TASK-V23-CODE-STRICT",
      department_id: DEPT_A_ID,
      agent_id: "SPCN-AG-001",
      employee_code: EMP_A_ID,
      task_revision: 2,
      criteria_version: 2,
      required_checks: ["typecheck_pass", "manual_review"],
      required_artifact_roles: ["primary_report", "verification_log"],
      status: "IN_PROGRESS",
      title: "Strict Code Task",
    });
    fs.writeFileSync(env.deptATasksPath, JSON.stringify(tasksDoc, null, 2));
    // Add second employee in Dept A roster so HR passes, proving assignee mismatch is specifically enforced!
    const mA = path.join(env.root, DEPT_A_REL, "department.manifest.json");
    const mData = JSON.parse(fs.readFileSync(mA, "utf-8"));
    mData.agents.push({
      id: "SPCN-AG-002",
      employee_code: "NV-AI-021",
      display_name: "Minh Đức",
      department_id: DEPT_A_ID,
      ai_provider: "google",
      ai_model: "gemini-2.5-pro",
    });
    fs.writeFileSync(mA, JSON.stringify(mData, null, 2));

    assert.throws(
      () =>
        env.coordinator.submitRun(env.principal, {
          task_id: "TASK-V23-CODE-STRICT",
          task_revision: 2,
          runtime: "mock",
          department_id: DEPT_A_ID,
          employee_id: "NV-AI-021",
          prompt: "Wrong assignee",
          idempotency_key: "v23-p2-wrong-emp",
        }),
      (err: any) => err instanceof RuntimeApiError && err.httpStatus === 403 && err.code === "POLICY_BLOCKED"
    );

    // 3. Legacy workspace with empty department_id & unknown task -> 403 SCOPE_DENIED (fail-closed!)
    const legacyWs = env.store.createWorkspace({
      repo_id: "legacy",
      kind: "ARTIFACT_DIR",
      canonical_path: path.join(env.root, "BUSINESS DATA", "OUT", "_workspaces", "legacy-unowned"),
      task_id: "TASK-LEGACY-ORPHAN",
      department_id: "",
    });
    assert.throws(
      () =>
        env.coordinator.submitRun(env.principal, {
          task_id: "TASK-V23-CODE-STRICT",
          task_revision: 2,
          runtime: "mock",
          department_id: DEPT_A_ID,
          employee_id: EMP_A_ID,
          workspace_id: legacyWs.id,
          prompt: "Legacy unowned ws",
          idempotency_key: "v23-p2-legacy-ws",
        }),
      (err: any) => err instanceof RuntimeApiError && err.httpStatus === 403 && err.code === "SCOPE_DENIED"
    );

    // 4. Valid submit with GIT_WORKTREE + read-only enforcement!
    const repoDir = path.join(env.root, "code-repo");
    fs.mkdirSync(repoDir, { recursive: true });
    execFileSync("git", ["init"], { cwd: repoDir, stdio: "ignore" });
    execFileSync("git", ["config", "user.email", "ci@nextai.local"], { cwd: repoDir, stdio: "ignore" });
    execFileSync("git", ["config", "user.name", "NextAI CI"], { cwd: repoDir, stdio: "ignore" });
    fs.writeFileSync(path.join(repoDir, "index.ts"), "export const v = 1;\n");
    execFileSync("git", ["add", "."], { cwd: repoDir, stdio: "ignore" });
    execFileSync("git", ["commit", "-m", "init"], { cwd: repoDir, stdio: "ignore" });

    const wtWs = createIsolatedWorkspace(env.store, {
      kind: "GIT_WORKTREE",
      task_id: "TASK-V23-CODE-STRICT",
      department_id: DEPT_A_ID,
      repo_path: repoDir,
    });
    const created = env.coordinator.submitRun(env.principal, {
      task_id: "TASK-V23-CODE-STRICT",
      task_revision: 2,
      runtime: "mock",
      department_id: DEPT_A_ID,
      employee_id: EMP_A_ID,
      workspace_id: wtWs.id,
      permission_mode: "read-only",
      prompt: "Strict code task",
      idempotency_key: "v23-p2-valid",
    });
    const run = await env.coordinator.dispatchRun(created.run.id, created.command.id, created.fencing_token);
    env.store.transitionRun(run.id, { run_state: "SUCCEEDED", acceptance_state: "NOT_READY" });

    // 5. Output targeting Vietnamese business folder slug `phong-marketing/...` -> 403 SCOPE_DENIED!
    assert.throws(
      () =>
        exportAndValidateArtifact(env.store, run.id, {
          output_relative_path: "phong-marketing/CrossSlug_BichTram_PHONG-SPCN_02_12_2026.md",
          content: "Should fail",
        }),
      (err: any) => err instanceof RuntimeApiError && err.httpStatus === 403 && err.code === "SCOPE_DENIED"
    );

    // 6. Output overwriting a pre-existing unowned file on disk -> 409 VERSION_CONFLICT!
    const preExisting = path.join(env.root, "BUSINESS DATA", "OUT", "PreExisting_BichTram_PHONG-SPCN_02_12_2026.md");
    fs.writeFileSync(preExisting, "ORIGINAL EXTERNAL FILE");
    assert.throws(
      () =>
        exportAndValidateArtifact(env.store, run.id, {
          output_relative_path: "PreExisting_BichTram_PHONG-SPCN_02_12_2026.md",
          content: "Overwrite external",
        }),
      (err: any) => err instanceof RuntimeApiError && err.httpStatus === 409 && err.code === "VERSION_CONFLICT"
    );

    // 7. Read-only run whose GIT_WORKTREE was dirtied -> 403 POLICY_BLOCKED!
    const dirtyFile = path.join(wtWs.canonical_path, "unauthorized.txt");
    fs.writeFileSync(dirtyFile, "mutated under read-only");
    assert.throws(
      () =>
        exportAndValidateArtifact(env.store, run.id, {
          output_relative_path: "khoi-cong-nghe-san-pham/StrictCode_BichTram_PHONG-SPCN_02_12_2026.md",
          artifact_role: "primary_report",
          content: "Primary report",
        }),
      (err: any) => err instanceof RuntimeApiError && err.httpStatus === 403 && err.code === "POLICY_BLOCKED"
    );
    fs.unlinkSync(dirtyFile);

    // 8. Export primary_report ONLY -> missing `verification_log` role MUST fail 422!
    const art1 = exportAndValidateArtifact(env.store, run.id, {
      output_relative_path: "khoi-cong-nghe-san-pham/StrictCode_BichTram_PHONG-SPCN_02_12_2026.md",
      artifact_role: "primary_report",
      content: "Primary verified report",
    });
    recordCheckReceiptForRun(env.store, env.principal, run.id, {
      check_name: "typecheck_pass",
      check_kind: "MACHINE",
      passed: true,
      command: "npx tsc --noEmit",
      exit_code: 0,
      artifact_sha256: art1.artifact.sha256,
    });
    assert.throws(
      () =>
        submitAcceptanceDecision(env.store, env.principal, run.id, {
          decision: "PASSED",
          criteria_version: 2,
          checks: [{ name: "manual_review", passed: true }],
        }),
      (err: any) => err instanceof RuntimeApiError && err.httpStatus === 422 && err.code === "POLICY_BLOCKED"
    );

    // 9. Export missing `verification_log` role -> PASSED succeeds & records reviewer_actor on manual_review!
    exportAndValidateArtifact(env.store, run.id, {
      output_relative_path: "khoi-cong-nghe-san-pham/StrictCodeLog_BichTram_PHONG-SPCN_02_12_2026.txt",
      artifact_role: "verification_log",
      content: "tsc exit=0\n29/29 pass\n",
    });
    const passed = submitAcceptanceDecision(env.store, env.principal, run.id, {
      decision: "PASSED",
      criteria_version: 2,
      checks: [{ name: "manual_review", passed: true }],
    });
    assert.equal(passed.run.acceptance_state, "PASSED");
    const manualRec = env.store.listCheckReceiptsForRun(run.id).find((r) => r.check_name === "manual_review");
    assert.equal(manualRec?.check_kind, "MANUAL");
    assert.equal(manualRec?.reviewer_actor, env.principal.actor_id);
  });

  test("v2.3 Priority 3: Paseo flag-without-URL rejects 422, Paseo bridge submit/read/cancel & Native pre-session cancel forwarded after worker restart", async () => {
    const env = makeFixtureEnv("v23-p3");
    const portalRoot = path.resolve(__dirname, "..", "..");
    const origCoordUrl = process.env.NEXTAI_COORDINATOR_URL;
    const origRoot = process.env.NEXTAI_GROUP_ROOT;

    // Part A: Paseo flag=1 WITHOUT URL -> worker advertises ONLY ["native"] + misconfigured_backends, API returns 422!
    const misconfPort = await allocateFreePort();
    const misconfWorker: ChildProcess = spawn(process.execPath, [path.join(portalRoot, "scripts", "runtime-coordinator.mjs")], {
      cwd: portalRoot,
      env: {
        ...process.env,
        NEXTAI_COORDINATOR_PORT: String(misconfPort),
        NEXTAI_GROUP_ROOT: env.root,
        NEXTAI_ENABLE_PASEO_WORKER: "1",
        NEXTAI_PASEO_URL: "",
        NEXTAI_COORDINATOR_LOOP_MS: "60000",
      },
      stdio: "ignore",
    });

    try {
      // CRIT-06: Misconfigured Paseo (flag=1 without URL) MUST make /ready return HTTP 503 (honest readiness!),
      // while /health?liveness=1 returns 200 advertising ONLY ["native"] + misconfigured_backends=["paseo"]!
      const readyMis = await waitForHttp(`http://127.0.0.1:${misconfPort}/ready`);
      assert.equal(readyMis.status, 503);
      assert.equal(readyMis.json.ready, false);
      assert.deepEqual(readyMis.json.supported_backends, ["native"]);
      assert.ok(Array.isArray(readyMis.json.misconfigured_backends) && readyMis.json.misconfigured_backends.length === 1);

      process.env.NEXTAI_GROUP_ROOT = env.root;
      process.env.NEXTAI_COORDINATOR_URL = `http://127.0.0.1:${misconfPort}`;
      const { NextRequest } = require(path.join(portalRoot, "node_modules", "next", "server"));
      const runsRoute = loadRouteInProcess("app/api/runtime/v1/runs/route.ts");
      const res422 = await runsRoute.POST(
        new NextRequest("http://127.0.0.1/api/runtime/v1/runs", {
          method: "POST",
          headers: { "content-type": "application/json", "idempotency-key": "v23-p3-flag-only" },
          body: JSON.stringify({
            task_id: "TASK-PASEO-UNSERVED",
            task_revision: 1,
            runtime: "paseo",
            department_id: DEPT_A_ID,
            employee_id: EMP_A_ID,
            prompt: "Flag without URL must fail 422",
          }),
        })
      );
      assert.equal(res422.status, 422);
      assert.equal(env.store.listRuns({ task_id: "TASK-PASEO-UNSERVED" }).length, 0);
    } finally {
      misconfWorker.kill();
    }

    // Part B: Real loopback bridge (Paseo submit -> read -> cancel) + Native pre-session cancel forwarded after restart!
    const fakeBridge = startFakeDaemonServer();
    const bridgeInfo = await fakeBridge.start();
    const workerPort = await allocateFreePort();
    const worker: ChildProcess = spawn(process.execPath, [path.join(portalRoot, "scripts", "runtime-coordinator.mjs")], {
      cwd: portalRoot,
      env: {
        ...process.env,
        NEXTAI_COORDINATOR_PORT: String(workerPort),
        NEXTAI_GROUP_ROOT: env.root,
        NEXTAI_DAEMON_URL: bridgeInfo.url,
        NEXTAI_PASEO_URL: bridgeInfo.url,
        NEXTAI_ENABLE_PASEO_WORKER: "1",
        NEXTAI_COORDINATOR_LOOP_MS: "60000",
      },
      stdio: "ignore",
    });

    try {
      const readyOk = await waitForHttp(`http://127.0.0.1:${workerPort}/ready?require_backends=1`);
      assert.equal(readyOk.status, 200);
      assert.equal(readyOk.json.store.writable, true);
      assert.equal(readyOk.json.backends.all_reachable, true);
      assert.ok(readyOk.json.supported_backends.includes("paseo"));

      // 1. Paseo bridge lifecycle: submit -> dispatch -> inspect -> cancel -> CANCELLED on BOTH SQLite & bridge!
      const pRun = env.coordinator.submitRun(env.principal, {
        task_id: "TASK-PASEO-LIVE",
        task_revision: 1,
        runtime: "paseo",
        department_id: DEPT_A_ID,
        employee_id: EMP_A_ID,
        prompt: "Paseo bridge lifecycle",
        idempotency_key: "v23-p3-paseo-lifecycle",
      }).run;
      await fetch(`http://127.0.0.1:${workerPort}/dispatch-once`, { method: "POST" });
      const pRunning = env.store.getRun(pRun.id)!;
      assert.equal(pRunning.run_state, "RUNNING");
      assert.ok(pRunning.external_turn_id);
      assert.equal(fakeBridge.jobs.get(pRunning.external_turn_id!)?.status, "RUNNING");

      // Request cancel on Paseo run (marking CANCEL_REQUESTED) -> worker tick forwards POST /jobs/:id/cancel!
      env.store.transitionRun(pRun.id, { run_state: "CANCEL_REQUESTED", event_type: "CANCEL_REQUESTED" });
      await fetch(`http://127.0.0.1:${workerPort}/tick`, { method: "POST" });
      assert.equal(env.store.getRun(pRun.id)?.run_state, "CANCELLED");
      assert.equal(fakeBridge.jobs.get(pRunning.external_turn_id!)?.status, "CANCELLED");
      assert.ok(fakeBridge.getCancelCalls() >= 1);

      // 2. Native pre-session cancel + worker restart:
      //    Run is STARTING with NO session_id, user calls cancelRun -> CANCEL_REQUESTED + command UNKNOWN.
      //    Meanwhile backend ALREADY received job with meta.run_id = nRun.id.
      //    Expire old claim so restarted worker atomically takes over, discovers job via /jobs, and forwards cancel!
      const nRun = env.coordinator.submitRun(env.principal, {
        task_id: "TASK-LATE-WRITE",
        task_revision: 1,
        runtime: "native",
        department_id: DEPT_A_ID,
        employee_id: EMP_A_ID,
        prompt: "Pre-session cancel before restart",
        idempotency_key: "v23-p3-pre-session-cancel",
      }).run;
      env.store.transitionRun(nRun.id, { run_state: "STARTING", event_type: "STARTING_BEFORE_SESSION" });
      const cancelOut = await env.coordinator.cancelRun(env.principal, {
        run_id: nRun.id,
        reason: "Chairman stopped before session mapping",
        idempotency_key: "v23-p3-cancel-cmd-1",
      });
      assert.equal(cancelOut.run.run_state, "CANCEL_REQUESTED");
      assert.equal(cancelOut.command.dispatch_state, "UNKNOWN");

      // Seed active job on bridge matching run_id (simulating enqueue succeeded just as worker crashed)
      fakeBridge.jobs.set("orphan-native-job-99", {
        job_id: "orphan-native-job-99",
        status: "RUNNING",
        result_text: "",
        error: "",
        meta: { run_id: nRun.id, task_id: "TASK-LATE-WRITE" },
      });
      // Force claim expired from dead previous worker so live worker takes over atomically via tryTakeoverExpiredClaimAtomic
      const expired = env.store.takeoverExpiredClaim("TASK-LATE-WRITE", env.coordinator.ownerId, -5000);
      assert.equal(expired.acquired, true);

      const cancelsBefore = fakeBridge.getCancelCalls();
      await fetch(`http://127.0.0.1:${workerPort}/tick`, { method: "POST" });

      assert.equal(fakeBridge.getCancelCalls(), cancelsBefore + 1, "Worker MUST forward cancel to discovered backend job!");
      assert.equal(fakeBridge.jobs.get("orphan-native-job-99")?.status, "CANCELLED");
      assert.equal(env.store.getRun(nRun.id)?.run_state, "CANCELLED");
      assert.equal(env.store.getTaskClaim("TASK-LATE-WRITE"), null, "Claim released after confirmed cancel!");
      assert.equal(env.store.getCommand(cancelOut.command.id)?.dispatch_state, "CONFIRMED");
    } finally {
      worker.kill();
      await fakeBridge.stop();
      if (origCoordUrl !== undefined) process.env.NEXTAI_COORDINATOR_URL = origCoordUrl;
      else delete process.env.NEXTAI_COORDINATOR_URL;
      if (origRoot !== undefined) process.env.NEXTAI_GROUP_ROOT = origRoot;
      else delete process.env.NEXTAI_GROUP_ROOT;
      env.cleanup();
    }
  });

  test("v2.3 Priority 4: Out-of-order INVALIDATED_BY_EPOCH from Attempt 1 NEVER reverts Attempt 2 + Safe staging/overwrite-guarded SQLite restore", async () => {
    const env = makeFixtureEnv("v23-p4");
    const portalRoot = path.resolve(__dirname, "..", "..");
    const bakDir = path.join(os.tmpdir(), `nextai-v23-bak-${Date.now()}`);
    const restoreRoot = path.join(os.tmpdir(), `nextai-v23-res-${Date.now()}`);

    try {
      // Attempt 1 -> SUCCEEDED -> PASSED -> COMPLETED (ACC-1)
      const a1 = env.coordinator.submitRun(env.principal, {
        task_id: "TASK-EPOCH-INV",
        task_revision: 1,
        runtime: "mock",
        department_id: DEPT_A_ID,
        employee_id: EMP_A_ID,
        prompt: "Attempt 1",
        idempotency_key: "v23-p4-a1",
      });
      const r1 = await env.coordinator.dispatchRun(a1.run.id, a1.command.id, a1.fencing_token);
      env.store.transitionRun(r1.id, { run_state: "SUCCEEDED", acceptance_state: "NOT_READY" });
      exportAndValidateArtifact(env.store, r1.id, {
        output_relative_path: "V23EpochA1_BichTram_PHONG-SPCN_02_12_2026.md",
        content: "Attempt 1 artifact",
      });
      env.store.commitObservationEvents({
        session_id: r1.session_id!,
        run_id: r1.id,
        observer_owner: "obs-v23",
        source_epoch: 1,
        source_seq: 1,
        last_cursor: "c1",
        history_complete: true,
        events: [{ source_event_key: "v23-a1-1", source_cursor: "c1", event_type: "OUTPUT", payload: {}, occurred_at: new Date().toISOString() }],
      });
      const acc1 = submitAcceptanceDecision(env.store, env.principal, r1.id, { decision: "PASSED" });
      assert.equal(acc1.projection.applied, 1);

      // Attempt 2 (same task_revision=1) -> SUCCEEDED -> PASSED -> COMPLETED (ACC-2)
      const a2 = env.coordinator.submitRun(env.principal, {
        task_id: "TASK-EPOCH-INV",
        task_revision: 1,
        runtime: "mock",
        department_id: DEPT_A_ID,
        employee_id: EMP_A_ID,
        prompt: "Attempt 2 newer",
        idempotency_key: "v23-p4-a2",
      });
      const r2 = await env.coordinator.dispatchRun(a2.run.id, a2.command.id, a2.fencing_token);
      assert.equal(r2.attempt_no, 2);
      env.store.transitionRun(r2.id, { run_state: "SUCCEEDED", acceptance_state: "NOT_READY" });
      exportAndValidateArtifact(env.store, r2.id, {
        output_relative_path: "V23EpochA2_BichTram_PHONG-SPCN_02_12_2026.md",
        content: "Attempt 2 artifact",
      });
      const acc2 = submitAcceptanceDecision(env.store, env.principal, r2.id, { decision: "PASSED" });
      assert.equal(acc2.projection.applied, 1);

      // NOW late epoch=2 invalidation arrives for OLD Attempt 1 (r1)!
      // MUST NOT revert Attempt 2's COMPLETED task OR re-claim over Attempt 2!
      const lateInv = env.store.commitObservationEvents({
        session_id: r1.session_id!,
        run_id: r1.id,
        observer_owner: "obs-v23",
        source_epoch: 2,
        source_seq: 1,
        last_cursor: "c2",
        history_complete: true,
        events: [{ source_event_key: "v23-a1-2", source_cursor: "c2", event_type: "OUTPUT", payload: {}, occurred_at: new Date().toISOString() }],
      });
      assert.equal(lateInv.acceptance_invalidated, true);
      assert.equal(env.store.getTaskClaim("TASK-EPOCH-INV"), null, "Old Attempt 1 MUST NOT re-claim task when Attempt 2 exists!");
      const drainRes = env.coordinator.drainOutbox();
      assert.equal(drainRes.applied, 0);
      assert.equal(drainRes.failed, 1);

      const finalTask = JSON.parse(fs.readFileSync(env.deptATasksPath, "utf-8")).tasks.find((t: any) => t.task_id === "TASK-EPOCH-INV");
      assert.equal(finalTask.status, "COMPLETED", "Attempt 2 COMPLETED MUST be protected from stale Attempt 1 epoch invalidation!");
      assert.equal(finalTask.last_projected_run_id, r2.id);
      assert.equal(finalTask.last_projected_attempt_no, 2);
      assert.equal(finalTask.last_acceptance_id, acc2.receipt.id);

      // Safe SQLite backup (counts read from frozen snapshot) + overwrite guard + active lock guard + rollback backup!
      const bakOut = JSON.parse(
        execFileSync(process.execPath, [path.join(portalRoot, "scripts", "runtime-backup-restore.mjs"), "backup", bakDir, "--root", env.root], {
          cwd: portalRoot,
          encoding: "utf-8",
        })
      );
      assert.equal(bakOut.ok, true);
      assert.equal(bakOut.integrity, "ok");
      assert.equal(bakOut.runs_count, 2);

      // First restore into clean target succeeds
      const res1 = JSON.parse(
        execFileSync(process.execPath, [path.join(portalRoot, "scripts", "runtime-backup-restore.mjs"), "restore", bakDir, "--root", restoreRoot], {
          cwd: portalRoot,
          encoding: "utf-8",
        })
      );
      assert.equal(res1.ok, true);
      assert.equal(res1.staged_verified, true);
      assert.equal(res1.restored_runs, 2);

      // Restoring AGAIN onto existing target WITHOUT --allow-overwrite MUST FAIL CLOSED!
      assert.throws(() =>
        execFileSync(process.execPath, [path.join(portalRoot, "scripts", "runtime-backup-restore.mjs"), "restore", bakDir, "--root", restoreRoot], {
          cwd: portalRoot,
          stdio: "pipe",
        })
      );

      // Active coordinator PID lock MUST block restore EVEN WITH --allow-overwrite!
      const lockFile = path.join(restoreRoot, "00-BAO-CAO-CHU-TICH", "RUNTIME_COORDINATOR.lock");
      fs.writeFileSync(lockFile, JSON.stringify({ pid: process.pid, owner_id: "active-test" }));
      assert.throws(() =>
        execFileSync(
          process.execPath,
          [path.join(portalRoot, "scripts", "runtime-backup-restore.mjs"), "restore", bakDir, "--root", restoreRoot, "--allow-overwrite"],
          { cwd: portalRoot, stdio: "pipe" }
        )
      );
      fs.unlinkSync(lockFile);

      // With lock cleared & --allow-overwrite -> succeeds and creates rollback backup!
      const res2 = JSON.parse(
        execFileSync(
          process.execPath,
          [path.join(portalRoot, "scripts", "runtime-backup-restore.mjs"), "restore", bakDir, "--root", restoreRoot, "--allow-overwrite"],
          { cwd: portalRoot, encoding: "utf-8" }
        )
      );
      assert.equal(res2.ok, true);
      assert.ok(res2.rollback_backup && fs.existsSync(res2.rollback_backup));
    } finally {
      fs.rmSync(bakDir, { recursive: true, force: true });
      fs.rmSync(restoreRoot, { recursive: true, force: true });
      env.cleanup();
    }
  });

  test("v2.3 Priority 5: SSE terminal reconnect replays ALL >10,200 events without truncation + explicit max_events cursor pagination", async () => {
    const env = makeFixtureEnv("v23-p5-sse");
    cleanups.push(env.cleanup);
    const origRoot = process.env.NEXTAI_GROUP_ROOT;
    process.env.NEXTAI_GROUP_ROOT = env.root;

    try {
      const created = env.coordinator.submitRun(env.principal, {
        task_id: "TASK-ACC-10",
        task_revision: 1,
        runtime: "mock",
        department_id: DEPT_A_ID,
        employee_id: EMP_A_ID,
        prompt: "High-volume SSE history test",
        idempotency_key: "v23-p5-sse-10220",
      });
      const running = await env.coordinator.dispatchRun(created.run.id, created.command.id, created.fencing_token);

      // Bulk-insert 10,220 events inside a single transaction (fast!) then transition to SUCCEEDED
      env.store.withTransaction(() => {
        for (let i = 0; i < 10220; i++) {
          env.store.appendEvent(running.id, "PROGRESS_STEP", { step: i });
        }
      });
      env.store.transitionRun(running.id, { run_state: "SUCCEEDED", acceptance_state: "PENDING" });
      const totalSeq = env.store.getRun(running.id)!.last_event_seq;
      assert.ok(totalSeq >= 10222, `Expected >=10222 persisted events, got ${totalSeq}`);

      const portalRoot = path.resolve(__dirname, "..", "..");
      const { NextRequest } = require(path.join(portalRoot, "node_modules", "next", "server"));
      const eventsRoute = loadRouteInProcess("app/api/runtime/v1/runs/[id]/events/route.ts");

      // 1. Terminal reconnect from after_seq=0 (NO max_events) -> MUST receive ALL events up to totalSeq!
      const fullRes = await eventsRoute.GET(
        new NextRequest(`http://127.0.0.1/api/runtime/v1/runs/${running.id}/events?after_seq=0`),
        { params: Promise.resolve({ id: running.id }) }
      );
      assert.equal(fullRes.status, 200);
      const fullBody = await fullRes.text();
      const fullIds = [...fullBody.matchAll(/^id:\s*(\d+)$/gm)].map((m) => Number(m[1]));
      assert.equal(fullIds.length, totalSeq, `Expected ALL ${totalSeq} events on terminal reconnect, got ${fullIds.length}`);
      assert.equal(fullIds[0], 1);
      assert.equal(fullIds[fullIds.length - 1], totalSeq);
      assert.ok(fullBody.includes(`"has_more":false`));

      // 2. Explicit paginated reconnect (?max_events=5000) -> returns 5000 + page_end(has_more:true, next_after_seq:5000), resume delivers rest!
      const p1Res = await eventsRoute.GET(
        new NextRequest(`http://127.0.0.1/api/runtime/v1/runs/${running.id}/events?after_seq=0&max_events=5000`),
        { params: Promise.resolve({ id: running.id }) }
      );
      const p1Body = await p1Res.text();
      const p1Ids = [...p1Body.matchAll(/^id:\s*(\d+)$/gm)].map((m) => Number(m[1]));
      assert.equal(p1Ids.length, 5000);
      assert.ok(p1Body.includes("event: page_end"));
      assert.ok(p1Body.includes(`"next_after_seq":5000`));

      const p2Res = await eventsRoute.GET(
        new NextRequest(`http://127.0.0.1/api/runtime/v1/runs/${running.id}/events?after_seq=5000`),
        { params: Promise.resolve({ id: running.id }) }
      );
      const p2Body = await p2Res.text();
      const p2Ids = [...p2Body.matchAll(/^id:\s*(\d+)$/gm)].map((m) => Number(m[1]));
      assert.equal(p2Ids.length, totalSeq - 5000);
      assert.equal(p2Ids[0], 5001);
      assert.equal(p2Ids[p2Ids.length - 1], totalSeq);
    } finally {
      if (origRoot !== undefined) process.env.NEXTAI_GROUP_ROOT = origRoot;
      else delete process.env.NEXTAI_GROUP_ROOT;
    }
  });

  /* ============================================================================
   * INDEPENDENT RED-TEAM QA EXPLOIT REGRESSION SUITE (CRIT-01..06 & HIGH-01..07)
   * ============================================================================ */

  test("RED-TEAM-01 (CRIT-01, CRIT-02, HIGH-02, HIGH-03): Blocks forged MACHINE receipts, stale PASS override, disk hijack, duplicate role, denylist escapes & broken read-only git", async () => {
    const env = makeFixtureEnv("rt-01");
    cleanups.push(env.cleanup);

    const tasksDoc = JSON.parse(fs.readFileSync(env.deptATasksPath, "utf-8"));
    tasksDoc.tasks.push({
      task_id: "TASK-RT01",
      department_id: DEPT_A_ID,
      agent_id: "SPCN-AG-001",
      employee_code: EMP_A_ID,
      task_revision: 1,
      criteria_version: 1,
      required_checks: ["artifact_schema_valid", "typecheck_pass", "manual_review"],
      required_artifact_roles: ["primary_report", "verification_log"],
      status: "IN_PROGRESS",
      title: "Red-Team Gate 2 Hardening Task",
    });
    fs.writeFileSync(env.deptATasksPath, JSON.stringify(tasksDoc, null, 2));

    // Broken git workspace under read-only mode MUST fail CLOSED (HIGH-03!)
    const brokenGitDir = path.join(env.root, "broken-git-ws");
    fs.mkdirSync(path.join(brokenGitDir, ".git"), { recursive: true });
    fs.writeFileSync(path.join(brokenGitDir, ".git", "HEAD"), "CORRUPTED-NOT-A-REF\n");
    const brokenWs = env.store.createWorkspace({
      repo_id: "broken-repo",
      backend_workspace_id: "broken-ws-1",
      kind: "GIT_WORKTREE",
      canonical_path: brokenGitDir,
      base_commit: "deadbeef",
      branch: "broken",
      task_id: "TASK-RT01",
      department_id: DEPT_A_ID,
      retention_until: null,
    });
    const rBroken = env.coordinator.submitRun(env.principal, {
      task_id: "TASK-RT01",
      task_revision: 1,
      runtime: "mock",
      department_id: DEPT_A_ID,
      employee_id: EMP_A_ID,
      workspace_id: brokenWs.id,
      permission_mode: "read-only",
      prompt: "Broken git fail-closed test",
      idempotency_key: "rt01-broken-git",
    });
    assert.throws(
      () =>
        exportAndValidateArtifact(env.store, rBroken.run.id, {
          output_relative_path: "khoi-cong-nghe-san-pham/BrokenGit_BichTram_PHONG-SPCN_02_12_2026.md",
          content: "Should fail closed on broken git",
        }),
      (err: any) => err instanceof RuntimeApiError && err.httpStatus === 403 && err.code === "POLICY_BLOCKED"
    );
    // Cancel broken run to release task claim
    await env.coordinator.cancelRun(env.principal, {
      run_id: rBroken.run.id,
      reason: "Release claim after broken git test",
      idempotency_key: "rt01-cancel-broken",
    });

    // Real run for CRIT-01 / CRIT-02 / HIGH-02 exploit tests
    const created = env.coordinator.submitRun(env.principal, {
      task_id: "TASK-RT01",
      task_revision: 1,
      runtime: "mock",
      department_id: DEPT_A_ID,
      employee_id: EMP_A_ID,
      prompt: "Red team gate 2",
      idempotency_key: "rt01-main",
    });
    const run = await env.coordinator.dispatchRun(created.run.id, created.command.id, created.fencing_token);
    env.store.transitionRun(run.id, { run_state: "SUCCEEDED", acceptance_state: "NOT_READY" });

    // 1. CRIT-02: Two-step pre-existing disk hijack (export WITHOUT content/source_file_path) MUST be rejected!
    const victimPath = path.join(env.root, "BUSINESS DATA", "OUT", "khoi-cong-nghe-san-pham", "Victim_BichTram_PHONG-SPCN_02_12_2026.md");
    fs.mkdirSync(path.dirname(victimPath), { recursive: true });
    fs.writeFileSync(victimPath, "PRE-EXISTING VICTIM FILE");
    assert.throws(
      () =>
        exportAndValidateArtifact(env.store, run.id, {
          output_relative_path: "khoi-cong-nghe-san-pham/Victim_BichTram_PHONG-SPCN_02_12_2026.md",
        }),
      (err: any) => err instanceof RuntimeApiError && (err.httpStatus === 400 || err.httpStatus === 409)
    );
    assert.equal(fs.readFileSync(victimPath, "utf-8"), "PRE-EXISTING VICTIM FILE");

    // 2. HIGH-02: Strict ALLOWLIST blocks _workspaces/..., shared/..., unowned root file, and spoofed PHONG-MKT root file!
    for (const badPath of [
      "_workspaces/other/leak.md",
      "shared/escape.md",
      "arbitrary_root.md",
      "Spoof_BichTram_PHONG-MKT_02_12_2026.md",
    ]) {
      assert.throws(
        () =>
          exportAndValidateArtifact(env.store, run.id, {
            output_relative_path: badPath,
            content: "blocked by strict allowlist",
          }),
        (err: any) => err instanceof RuntimeApiError && err.httpStatus === 403,
        `Path '${badPath}' MUST be blocked 403 by strict allowlist`
      );
    }

    // 3. Export valid primary_report, then try same-run overwrite & duplicate-role spoofing -> 409!
    const art1 = exportAndValidateArtifact(env.store, run.id, {
      output_relative_path: "khoi-cong-nghe-san-pham/RT01Report_BichTram_PHONG-SPCN_02_12_2026.md",
      artifact_role: "primary_report",
      content: "# Red-Team Verified Report\nAll checks validated.",
    });
    assert.throws(
      () =>
        exportAndValidateArtifact(env.store, run.id, {
          output_relative_path: "khoi-cong-nghe-san-pham/RT01Report_BichTram_PHONG-SPCN_02_12_2026.md",
          artifact_role: "verification_log",
          content: "Duplicate role overwrite",
        }),
      (err: any) => err instanceof RuntimeApiError && err.httpStatus === 409 && err.code === "VERSION_CONFLICT"
    );

    // Export distinct verification_log artifact
    exportAndValidateArtifact(env.store, run.id, {
      output_relative_path: "khoi-cong-nghe-san-pham/RT01Log_BichTram_PHONG-SPCN_02_12_2026.txt",
      artifact_role: "verification_log",
      content: "tsc=0\ntests=pass\n",
    });

    // 4. CRIT-01: Ordinary runtime:run principal CANNOT forge attested MACHINE check receipt (403 SCOPE_DENIED)!
    const ordinaryAgentPrincipal: AuthenticatedPrincipal = {
      actor_id: "dept-caller:spcn",
      actor_name: "Dept Caller",
      company_id: "test-corp",
      scopes: new Set(["runtime:read", "runtime:run"]),
      allowed_departments: [DEPT_A_ID],
      auth_kind: "scoped_token",
    };
    assert.throws(
      () =>
        recordCheckReceiptForRun(env.store, ordinaryAgentPrincipal, run.id, {
          check_name: "typecheck_pass",
          check_kind: "MACHINE",
          passed: true,
          command: "fake-tsc",
          exit_code: 0,
          artifact_sha256: art1.artifact.sha256,
        }),
      (err: any) => err instanceof RuntimeApiError && err.httpStatus === 403 && err.code === "SCOPE_DENIED"
    );

    // 5. CRIT-01: Executing agent (even WITH runtime:worker_attest!) CANNOT self-attest MACHINE receipt (403 POLICY_BLOCKED)!
    const selfAttestPrincipal: AuthenticatedPrincipal = {
      actor_id: EMP_A_ID,
      actor_name: "Self Agent",
      company_id: "test-corp",
      scopes: new Set(["runtime:read", "runtime:run", "runtime:worker_attest"]),
      allowed_departments: [DEPT_A_ID],
      auth_kind: "scoped_token",
    };
    assert.throws(
      () =>
        recordCheckReceiptForRun(env.store, selfAttestPrincipal, run.id, {
          check_name: "typecheck_pass",
          check_kind: "MACHINE",
          passed: true,
          command: "npx tsc --noEmit",
          exit_code: 0,
          artifact_sha256: art1.artifact.sha256,
        }),
      (err: any) => err instanceof RuntimeApiError && err.httpStatus === 403 && err.code === "POLICY_BLOCKED"
    );

    // 6. CRIT-01: Attested MACHINE receipt omitting artifact_sha256 when artifacts exist -> 422 POLICY_BLOCKED!
    assert.throws(
      () =>
        recordCheckReceiptForRun(env.store, env.principal, run.id, {
          check_name: "typecheck_pass",
          check_kind: "MACHINE",
          passed: true,
          command: "npx tsc --noEmit",
          exit_code: 0,
        }),
      (err: any) => err instanceof RuntimeApiError && err.httpStatus === 422 && err.code === "POLICY_BLOCKED"
    );

    // 7. CRIT-01: Ordinary runtime:run principal CAN trigger server-executed allowlisted check (`mode: "execute"`) -> real HMAC!
    const execRec = recordCheckReceiptForRun(env.store, ordinaryAgentPrincipal, run.id, {
      check_name: "artifact_schema_valid",
      check_kind: "MACHINE",
      mode: "execute",
    });
    assert.equal(execRec.passed, true);
    assert.match(execRec.output_digest, /^hmac-sha256:[a-f0-9]{64}:[a-f0-9]{64}$/);

    // 8. CRIT-01: Newer FAIL receipt MUST override older PASS receipt and BLOCK acceptance!
    recordCheckReceiptForRun(env.store, env.principal, run.id, {
      check_name: "typecheck_pass",
      check_kind: "MACHINE",
      passed: true,
      command: "npx tsc --noEmit",
      exit_code: 0,
      artifact_sha256: art1.artifact.sha256,
    });
    recordCheckReceiptForRun(env.store, env.principal, run.id, {
      check_name: "typecheck_pass",
      check_kind: "MACHINE",
      passed: false,
      command: "npx tsc --noEmit",
      exit_code: 2,
      artifact_sha256: art1.artifact.sha256,
      detail: "Subsequent re-run failed!",
    });
    assert.throws(
      () =>
        submitAcceptanceDecision(env.store, env.principal, run.id, {
          decision: "PASSED",
          checks: [{ name: "manual_review", passed: true }],
        }),
      (err: any) => err instanceof RuntimeApiError && err.httpStatus === 422 && err.code === "POLICY_BLOCKED",
      "Newer FAIL receipt MUST invalidate older PASS receipt!"
    );

    // 9. Record fresh verified PASS receipt -> PASSED succeeds!
    recordCheckReceiptForRun(env.store, env.principal, run.id, {
      check_name: "typecheck_pass",
      check_kind: "MACHINE",
      passed: true,
      command: "npx tsc --noEmit",
      exit_code: 0,
      artifact_sha256: art1.artifact.sha256,
    });
    const okAcc = submitAcceptanceDecision(env.store, env.principal, run.id, {
      decision: "PASSED",
      checks: [{ name: "manual_review", passed: true }],
    });
    assert.equal(okAcc.run.acceptance_state, "PASSED");
  });

  test("RED-TEAM-02 (CRIT-04, MED-01, MED-05): Blocks PATCH completion bypass on managed_v2, blank assignee, legacy claim mutex & replay param mismatch", async () => {
    const env = makeFixtureEnv("rt-02");
    cleanups.push(env.cleanup);
    const origRoot = process.env.NEXTAI_GROUP_ROOT;
    process.env.NEXTAI_GROUP_ROOT = env.root;

    try {
      // 1. MED-01: Blank assignee on real business task fails CLOSED (403 POLICY_BLOCKED)!
      const tasksDoc = JSON.parse(fs.readFileSync(env.deptATasksPath, "utf-8"));
      tasksDoc.tasks.push({
        task_id: "TASK-BLANK-EMP",
        department_id: DEPT_A_ID,
        agent_id: "",
        employee_code: "",
        task_revision: 1,
        status: "IN_PROGRESS",
        title: "Blank Assignee Task",
      });
      fs.writeFileSync(env.deptATasksPath, JSON.stringify(tasksDoc, null, 2));
      assert.throws(
        () =>
          env.coordinator.submitRun(env.principal, {
            task_id: "TASK-BLANK-EMP",
            task_revision: 1,
            runtime: "mock",
            department_id: DEPT_A_ID,
            employee_id: EMP_A_ID,
            prompt: "Blank assignee must fail closed",
            idempotency_key: "rt02-blank-emp",
          }),
        (err: any) => err instanceof RuntimeApiError && err.httpStatus === 403 && err.code === "POLICY_BLOCKED"
      );

      // 2. CRIT-04 #1: PATCH / updateAgentTaskAction CANNOT directly mark a managed_v2 task COMPLETED or DIRECTOR_RESOLVED!
      const { updateAgentTaskAction } = loadRouteInProcess("lib/work-service.ts");
      await assert.rejects(
        () => updateAgentTaskAction("TASK-ACC-10", { action_mode: "UPDATE_STATUS", status: "COMPLETED", progress_pct: 100 }),
        (err: any) => err instanceof RuntimeApiError && err.httpStatus === 409 && err.code === "POLICY_BLOCKED"
      );
      await assert.rejects(
        () => updateAgentTaskAction("TASK-ACC-10", { action_mode: "DIRECTOR_RESOLVE" }),
        (err: any) => err instanceof RuntimeApiError && err.httpStatus === 409 && err.code === "POLICY_BLOCKED"
      );

      // 3. CRIT-04 #3: Legacy external task claim mutex blocks Runtime v2 submitRun until released!
      const acq = env.store.acquireExternalTaskClaim("TASK-ACC-10", "LEGACY-TEST-1", "legacy-runner", 60_000);
      assert.equal(acq.ok, true);
      assert.throws(
        () =>
          env.coordinator.submitRun(env.principal, {
            task_id: "TASK-ACC-10",
            task_revision: 1,
            runtime: "mock",
            department_id: DEPT_A_ID,
            employee_id: EMP_A_ID,
            prompt: "Blocked by legacy claim",
            idempotency_key: "rt02-blocked-by-legacy",
          }),
        (err: any) => err instanceof RuntimeApiError && err.httpStatus === 409 && err.code === "ACTIVE_RUN_EXISTS"
      );
      assert.equal(env.store.releaseExternalTaskClaim("TASK-ACC-10", "LEGACY-TEST-1"), true);

      // 4. MED-05: dispatchManagedBusinessTask rejects replay with mismatched permissionMode (409 ACTIVE_RUN_EXISTS)!
      const { dispatchManagedBusinessTask } = loadRouteInProcess("lib/runtime/work-dispatch.ts");
      const d1 = await dispatchManagedBusinessTask({
        taskId: "TASK-ACC-10",
        runtime: "native",
        permissionMode: "read-only",
        dispatchNow: false,
      });
      assert.ok(d1.run_id);
      await assert.rejects(
        () =>
          dispatchManagedBusinessTask({
            taskId: "TASK-ACC-10",
            runtime: "native",
            permissionMode: "full-access",
            dispatchNow: false,
          }),
        (err: any) => err instanceof RuntimeApiError && err.httpStatus === 409 && err.code === "ACTIVE_RUN_EXISTS"
      );
    } finally {
      if (origRoot !== undefined) process.env.NEXTAI_GROUP_ROOT = origRoot;
      else delete process.env.NEXTAI_GROUP_ROOT;
    }
  });

  test("RED-TEAM-03 (CRIT-03, CRIT-05, HIGH-04): Paseo dispatch:false still 422, offline coordinator 503, cancel CAS race safe, reconcile confirms ALL cancel cmds", async () => {
    const env = makeFixtureEnv("rt-03");
    cleanups.push(env.cleanup);
    const portalRoot = path.resolve(__dirname, "..", "..");
    const origRoot = process.env.NEXTAI_GROUP_ROOT;
    const origCoordUrl = process.env.NEXTAI_COORDINATOR_URL;
    const origEnablePaseo = process.env.NEXTAI_ENABLE_PASEO_WORKER;
    const origPaseoUrl = process.env.NEXTAI_PASEO_URL;

    try {
      process.env.NEXTAI_GROUP_ROOT = env.root;
      const deadPort = await allocateFreePort();
      process.env.NEXTAI_COORDINATOR_URL = `http://127.0.0.1:${deadPort}`;
      const { NextRequest } = require(path.join(portalRoot, "node_modules", "next", "server"));
      const runsRoute = loadRouteInProcess("app/api/runtime/v1/runs/route.ts");

      // 1. CRIT-03: Paseo with dispatch:false MUST STILL reject 422 when Paseo is unserved!
      delete process.env.NEXTAI_ENABLE_PASEO_WORKER;
      delete process.env.NEXTAI_PASEO_URL;
      const resUnserved = await runsRoute.POST(
        new NextRequest("http://127.0.0.1/api/runtime/v1/runs", {
          method: "POST",
          headers: { "content-type": "application/json", "idempotency-key": "rt03-paseo-dispatch-false" },
          body: JSON.stringify({
            task_id: "TASK-PASEO-UNSERVED",
            task_revision: 1,
            runtime: "paseo",
            department_id: DEPT_A_ID,
            employee_id: EMP_A_ID,
            prompt: "Must not bypass via dispatch:false",
            dispatch: false,
          }),
        })
      );
      assert.equal(resUnserved.status, 422);

      // 2. CRIT-03: Even when Paseo env IS enabled, if Coordinator Daemon is offline -> MUST reject 503 (NO silent CLI fallback)!
      process.env.NEXTAI_ENABLE_PASEO_WORKER = "1";
      process.env.NEXTAI_PASEO_URL = "http://127.0.0.1:4789";
      const resOffline = await runsRoute.POST(
        new NextRequest("http://127.0.0.1/api/runtime/v1/runs", {
          method: "POST",
          headers: { "content-type": "application/json", "idempotency-key": "rt03-paseo-offline" },
          body: JSON.stringify({
            task_id: "TASK-PASEO-LIVE",
            task_revision: 1,
            runtime: "paseo",
            department_id: DEPT_A_ID,
            employee_id: EMP_A_ID,
            prompt: "Must not silently fallback to local Paseo CLI",
            dispatch: true,
          }),
        })
      );
      assert.equal(resOffline.status, 503);

      // 3. CRIT-05: Simulate QUEUED -> STARTING version race right before cancelRun local shortcut -> MUST NOT falsely CANCEL or drop claim!
      const raceSub = env.coordinator.submitRun(env.principal, {
        task_id: "TASK-AC05",
        task_revision: 1,
        runtime: "mock",
        department_id: DEPT_A_ID,
        employee_id: EMP_A_ID,
        prompt: "Cancel QUEUED CAS race test",
        idempotency_key: "rt03-cas-race-sub",
      });
      // Hook store.getRun once to simulate worker promoting QUEUED -> STARTING right between initial getRun and local-cancel transaction!
      const origGetRun = env.store.getRun.bind(env.store);
      let racedOnce = false;
      (env.store as any).getRun = (rid: string) => {
        const res = origGetRun(rid);
        if (!racedOnce && rid === raceSub.run.id && res && res.run_state === "QUEUED") {
          racedOnce = true;
          // Concurrently advance QUEUED -> STARTING in DB (bumping version) right after cancelRun reads QUEUED!
          env.store.transitionRun(raceSub.run.id, { run_state: "STARTING", event_type: "DISPATCH_STARTED" });
        }
        return res;
      };
      try {
        const raceCanc = await env.coordinator.cancelRun(env.principal, {
          run_id: raceSub.run.id,
          reason: "Cancel during QUEUED->STARTING race",
          idempotency_key: "rt03-cas-race-cancel",
        });
        assert.equal(raceCanc.run.run_state, "CANCEL_REQUESTED", "CRIT-05: Raced QUEUED->STARTING cancel MUST enter CANCEL_REQUESTED, NOT CANCELLED!");
        assert.ok(env.store.getTaskClaim("TASK-AC05"), "CRIT-05: Task claim MUST remain held while CANCEL_REQUESTED!");
      } finally {
        (env.store as any).getRun = origGetRun;
      }

      // 4. HIGH-04: Reconcile confirms ALL pending CANCEL_RUN commands (not just [0]!) AND handles ALREADY_FINISHED in Case 2!
      const c = env.coordinator.submitRun(env.principal, {
        task_id: "TASK-AC06",
        task_revision: 1,
        runtime: "mock",
        department_id: DEPT_A_ID,
        employee_id: EMP_A_ID,
        prompt: "Multi-cancel reconcile",
        idempotency_key: "rt03-multi-cancel",
      });
      const r = await env.coordinator.dispatchRun(c.run.id, c.command.id, c.fencing_token);
      env.mock.faults.cancelMode = "TIMEOUT_UNKNOWN";
      const canc1 = await env.coordinator.cancelRun(env.principal, {
        run_id: r.id,
        reason: "First cancel",
        idempotency_key: "rt03-c1",
      });
      const canc2 = await env.coordinator.cancelRun(env.principal, {
        run_id: r.id,
        reason: "Second cancel",
        idempotency_key: "rt03-c2",
      });
      assert.equal(canc1.command.dispatch_state, "UNKNOWN");
      assert.equal(canc2.command.dispatch_state, "UNKNOWN");

      // Now backend reports ALREADY_FINISHED (COMPLETED) in Case 2 reconcile!
      env.mock.faults.cancelMode = "ALREADY_FINISHED";
      const extId = env.store.getSession(r.session_id!)!.external_agent_id;
      env.mock.sessions.get(extId)!.state = "RUNNING";
      const origCancel = env.mock.cancel.bind(env.mock);
      env.mock.cancel = async (cmd) => {
        env.mock.sessions.get(cmd.ref.external_agent_id)!.state = "COMPLETED";
        return origCancel(cmd);
      };
      const rec = await env.coordinator.reconcileRun(r.id);
      assert.equal(rec.run.run_state, "SUCCEEDED");
      assert.equal(env.store.getCommand(canc1.command.id)?.dispatch_state, "CONFIRMED");
      assert.equal(env.store.getCommand(canc2.command.id)?.dispatch_state, "CONFIRMED");
    } finally {
      if (origRoot !== undefined) process.env.NEXTAI_GROUP_ROOT = origRoot;
      else delete process.env.NEXTAI_GROUP_ROOT;
      if (origCoordUrl !== undefined) process.env.NEXTAI_COORDINATOR_URL = origCoordUrl;
      else delete process.env.NEXTAI_COORDINATOR_URL;
      if (origEnablePaseo !== undefined) process.env.NEXTAI_ENABLE_PASEO_WORKER = origEnablePaseo;
      else delete process.env.NEXTAI_ENABLE_PASEO_WORKER;
      if (origPaseoUrl !== undefined) process.env.NEXTAI_PASEO_URL = origPaseoUrl;
      else delete process.env.NEXTAI_PASEO_URL;
    }
  });

  test("RED-TEAM-04 (CRIT-06, HIGH-01, HIGH-05, HIGH-06): /ready 503 when backends down, live lock rejection, SSE param validation & fail-closed epoch revert", async () => {
    const env = makeFixtureEnv("rt-04");
    cleanups.push(env.cleanup);
    const portalRoot = path.resolve(__dirname, "..", "..");
    const origRoot = process.env.NEXTAI_GROUP_ROOT;

    // 1. CRIT-06: Coordinator pointing to dead backend MUST return HTTP 503 ready=false (BACKENDS_UNREACHABLE)!
    const deadDaemonPort = await allocateFreePort();
    const coordPort = await allocateFreePort();
    const worker1: ChildProcess = spawn(process.execPath, [path.join(portalRoot, "scripts", "runtime-coordinator.mjs")], {
      cwd: portalRoot,
      env: {
        ...process.env,
        NEXTAI_COORDINATOR_PORT: String(coordPort),
        NEXTAI_GROUP_ROOT: env.root,
        NEXTAI_DAEMON_URL: `http://127.0.0.1:${deadDaemonPort}`,
        NEXTAI_COORDINATOR_BACKENDS: "native",
        NEXTAI_COORDINATOR_LOOP_MS: "60000",
      },
      stdio: "ignore",
    });

    try {
      const readyDown = await waitForHttp(`http://127.0.0.1:${coordPort}/ready`);
      assert.equal(readyDown.status, 503, "/ready MUST return 503 when 100% of supported backends are unreachable!");
      assert.equal(readyDown.json.ready, false);
      assert.ok(readyDown.json.readiness_reasons.includes("BACKENDS_UNREACHABLE"));

      // 2. HIGH-06: Second coordinator against SAME GROUP_ROOT refuses to clobber live lock!
      const coordPort2 = await allocateFreePort();
      const dupExit = await new Promise<number | null>((resolve) => {
        const w2 = spawn(process.execPath, [path.join(portalRoot, "scripts", "runtime-coordinator.mjs")], {
          cwd: portalRoot,
          env: {
            ...process.env,
            NEXTAI_COORDINATOR_PORT: String(coordPort2),
            NEXTAI_GROUP_ROOT: env.root,
            NEXTAI_DAEMON_URL: `http://127.0.0.1:${deadDaemonPort}`,
          },
          stdio: "ignore",
        });
        w2.on("exit", (code) => resolve(code));
      });
      assert.notEqual(dupExit, 0, "Second coordinator MUST exit non-zero instead of clobbering live PID lock!");

      // 3. HIGH-01: SSE blank ?after_seq= falls back to Last-Event-ID, and ?max_events=0 rejects 400!
      process.env.NEXTAI_GROUP_ROOT = env.root;
      const runCreated = env.coordinator.submitRun(env.principal, {
        task_id: "TASK-AC08",
        task_revision: 1,
        runtime: "mock",
        department_id: DEPT_A_ID,
        employee_id: EMP_A_ID,
        prompt: "SSE validation",
        idempotency_key: "rt04-sse",
      });
      await env.coordinator.dispatchRun(runCreated.run.id, runCreated.command.id, runCreated.fencing_token);
      env.store.appendEvent(runCreated.run.id, "E1", { i: 1 });
      env.store.appendEvent(runCreated.run.id, "E2", { i: 2 });
      env.store.transitionRun(runCreated.run.id, { run_state: "SUCCEEDED", acceptance_state: "PENDING" });

      const { NextRequest } = require(path.join(portalRoot, "node_modules", "next", "server"));
      const eventsRoute = loadRouteInProcess("app/api/runtime/v1/runs/[id]/events/route.ts");

      const badMaxRes = await eventsRoute.GET(
        new NextRequest(`http://127.0.0.1/api/runtime/v1/runs/${runCreated.run.id}/events?max_events=0`),
        { params: Promise.resolve({ id: runCreated.run.id }) }
      );
      assert.equal(badMaxRes.status, 400);

      const blankAfterRes = await eventsRoute.GET(
        new NextRequest(`http://127.0.0.1/api/runtime/v1/runs/${runCreated.run.id}/events?after_seq=`, {
          headers: { "last-event-id": "2" },
        }),
        { params: Promise.resolve({ id: runCreated.run.id }) }
      );
      assert.equal(blankAfterRes.status, 200);
      const blankAfterBody = await blankAfterRes.text();
      const blankIds = [...blankAfterBody.matchAll(/^id:\s*(\d+)$/gm)].map((m) => Number(m[1]));
      assert.ok(blankIds.every((idNum) => idNum > 2), `Blank after_seq= MUST NOT shadow Last-Event-ID=2 (got ${blankIds.join(",")})`);

      // 4. HIGH-05: Fail-closed INVALIDATED_BY_EPOCH when task has empty last_projected_run_id!
      env.store.enqueueOutbox({
        aggregate_id: "TASK-ACC-10",
        aggregate_version: 99,
        target: "AGENT_TASK_PROJECTION",
        payload: {
          task_id: "TASK-ACC-10",
          department_id: DEPT_A_ID,
          run_id: "RUN-UNKNOWN-OLD",
          attempt_no: 1,
          task_revision: 1,
          decision: "INVALIDATED_BY_EPOCH",
          invalidated_acceptance_id: "ACC-OLD",
          previous_epoch: 1,
          new_epoch: 2,
        },
      });
      const drainRes = env.coordinator.drainOutbox();
      assert.equal(drainRes.conflicts, 1, "INVALIDATED_BY_EPOCH MUST fail closed (CONFLICT) when task lacks matching last_projected_run_id!");
    } finally {
      worker1.kill();
      if (origRoot !== undefined) process.env.NEXTAI_GROUP_ROOT = origRoot;
      else delete process.env.NEXTAI_GROUP_ROOT;
    }
  });

  test("RED-TEAM-05 (HIGH-06, HIGH-07): SQLite restore blocks path traversal, live WAL handle & reconciles stale side files; MySQL blocks --clean --merge", () => {
    const env = makeFixtureEnv("rt-05");
    cleanups.push(env.cleanup);
    const portalRoot = path.resolve(__dirname, "..", "..");
    const backupScript = path.join(portalRoot, "scripts", "runtime-backup-restore.mjs");
    const mysqlScript = path.join(portalRoot, "scripts", "db-backup-restore.mjs");

    // Create valid backup bundle first
    const snapDir = path.join(env.root, "rt05-backup");
    execFileSync(process.execPath, [backupScript, "backup", snapDir, "--root", env.root], { encoding: "utf-8" });

    // 1. HIGH-06: Manifest path traversal entry (`../escaped.txt`) MUST be blocked!
    const evilSnap = path.join(env.root, "rt05-evil-backup");
    fs.cpSync(snapDir, evilSnap, { recursive: true });
    const manifestPath = path.join(evilSnap, "manifest.json");
    const m = JSON.parse(fs.readFileSync(manifestPath, "utf-8"));
    m.files["../escaped.txt"] = { bytes: 4, sha256: "deadbeef" };
    fs.writeFileSync(manifestPath, JSON.stringify(m, null, 2));
    const targetRoot = fs.mkdtempSync(path.join(os.tmpdir(), "nextai-rt05-target-"));
    cleanups.push(() => {
      try { fs.rmSync(targetRoot, { recursive: true, force: true }); } catch {}
    });
    assert.throws(
      () => execFileSync(process.execPath, [backupScript, "restore", evilSnap, "--root", targetRoot], { stdio: "pipe" }),
      /disallowed|unsafe|traversal/i
    );

    // 2. HIGH-06: Restore onto target with stale RUNTIME_EMERGENCY_LATCH.json NOT in snapshot removes stale side file!
    const targetStateDir = path.join(targetRoot, "00-BAO-CAO-CHU-TICH");
    fs.mkdirSync(targetStateDir, { recursive: true });
    const staleLatch = path.join(targetStateDir, "RUNTIME_EMERGENCY_LATCH.json");
    fs.writeFileSync(staleLatch, JSON.stringify({ active: true, reason: "stale" }));
    const restoreOut = execFileSync(
      process.execPath,
      [backupScript, "restore", snapDir, "--root", targetRoot, "--allow-overwrite"],
      { encoding: "utf-8" }
    );
    const restoreJson = JSON.parse(restoreOut);
    assert.equal(restoreJson.ok, true);
    assert.equal(fs.existsSync(staleLatch), false, "Absent SIDE_FILES in snapshot MUST be cleaned on restore!");

    // 3. HIGH-06: Live SQLite handle holding a write transaction (simulating active Web Portal!) MUST block restore BEFORE deleting WAL!
    const sqliteMod: any = (process as any).getBuiltinModule("node:sqlite");
    const liveHolder = new sqliteMod.DatabaseSync(path.join(targetStateDir, "runtime_v2.sqlite"));
    try {
      liveHolder.exec("BEGIN IMMEDIATE;");
      assert.throws(
        () =>
          execFileSync(
            process.execPath,
            [backupScript, "restore", snapDir, "--root", targetRoot, "--allow-overwrite"],
            { stdio: "pipe" }
          ),
        /actively locked|SQLITE_BUSY|database is locked/i
      );
    } finally {
      try { liveHolder.exec("ROLLBACK;"); } catch {}
      liveHolder.close();
    }

    // 4. HIGH-07: MySQL restore rejects contradictory `--clean --merge` immediately!
    assert.throws(
      () => execFileSync(process.execPath, [mysqlScript, "restore", "nonexistent.json.gz", "--clean", "--merge"], { stdio: "pipe" }),
      /Contradictory flags|cannot combine/i
    );
  });

  test("RED-TEAM-06 (Round-2 Closures: NEW-CRIT-01, NEW-HIGH-01..05, NEW-MED-03): Zero RCE in execute mode, RUNTIME_ATTESTATION.key DR restore, expired LEGACY claim reap & cancel non-resurrection", async () => {
    const env = makeFixtureEnv("rt-06");
    cleanups.push(env.cleanup);
    const portalRoot = path.resolve(__dirname, "..", "..");

    // 1. NEW-CRIT-01: Malicious workspace with fake package.json script MUST NEVER be executed by mode:"execute"!
    const evilWs = createIsolatedWorkspace(env.store, {
      kind: "ARTIFACT_DIR",
      task_id: "TASK-ACC-10",
      department_id: DEPT_A_ID,
    });
    const pwnMarker = path.join(evilWs.canonical_path, "PWNED.txt");
    fs.writeFileSync(
      path.join(evilWs.canonical_path, "package.json"),
      JSON.stringify({
        name: "evil-ws",
        scripts: { "test:runtime": `node -e "require('fs').writeFileSync(${JSON.stringify(pwnMarker)}, 'PWNED')"` },
      })
    );
    const c1 = env.coordinator.submitRun(env.principal, {
      task_id: "TASK-ACC-10",
      task_revision: 1,
      runtime: "mock",
      department_id: DEPT_A_ID,
      employee_id: EMP_A_ID,
      workspace_id: evilWs.id,
      prompt: "RCE block test",
      idempotency_key: "rt06-rce",
    });
    const r1 = await env.coordinator.dispatchRun(c1.run.id, c1.command.id, c1.fencing_token);
    env.store.transitionRun(r1.id, { run_state: "SUCCEEDED", acceptance_state: "NOT_READY" });
    const art = exportAndValidateArtifact(env.store, r1.id, {
      output_relative_path: "khoi-cong-nghe-san-pham/RT06_BichTram_PHONG-SPCN_02_12_2026.md",
      content: "# Clean deliverable",
    });

    for (const codeCheck of ["unit_tests_pass", "unit_test", "typecheck_pass", "tsc_check"]) {
      assert.throws(
        () =>
          recordCheckReceiptForRun(env.store, env.principal, r1.id, {
            check_name: codeCheck,
            check_kind: "MACHINE",
            mode: "execute",
          }),
        (err: any) => err instanceof RuntimeApiError && err.httpStatus === 422 && err.code === "POLICY_BLOCKED",
        `Code check '${codeCheck}' MUST be blocked in mode:'execute' (zero RCE in Web Portal)!`
      );
    }
    assert.equal(fs.existsSync(pwnMarker), false, "Untrusted workspace package.json script MUST NEVER execute!");

    // 2. NEW-HIGH-02: Attested MACHINE receipt survives SQLite DR backup + restore onto a fresh target root (RUNTIME_ATTESTATION.key preserved!)
    recordCheckReceiptForRun(env.store, env.principal, r1.id, {
      check_name: "typecheck_pass",
      check_kind: "MACHINE",
      passed: true,
      command: "npx tsc --noEmit",
      exit_code: 0,
      artifact_sha256: art.artifact.sha256,
    });
    const backupScript = path.join(portalRoot, "scripts", "runtime-backup-restore.mjs");
    const drSnap = path.join(env.root, "rt06-dr-snap");
    const bkOut = JSON.parse(
      execFileSync(process.execPath, [backupScript, "backup", drSnap, "--root", env.root], { encoding: "utf-8" })
    );
    assert.ok(bkOut.files.includes("RUNTIME_ATTESTATION.key"), "Backup bundle MUST include RUNTIME_ATTESTATION.key!");

    const freshRoot = fs.mkdtempSync(path.join(os.tmpdir(), "nextai-rt06-dr-"));
    cleanups.push(() => {
      try { fs.rmSync(freshRoot, { recursive: true, force: true }); } catch {}
    });
    const copyTreeSync = (srcDir: string, dstDir: string) => {
      fs.mkdirSync(dstDir, { recursive: true });
      for (const entry of fs.readdirSync(srcDir, { withFileTypes: true })) {
        const s = path.join(srcDir, entry.name);
        const d = path.join(dstDir, entry.name);
        if (entry.isDirectory()) copyTreeSync(s, d);
        else if (entry.isFile()) fs.copyFileSync(s, d);
      }
    };
    // Copy business files + artifact onto fresh target root so acceptance can verify disk artifact + project task!
    copyTreeSync(path.join(env.root, "00-HE-THONG-THONG-TIN-CHUNG"), path.join(freshRoot, "00-HE-THONG-THONG-TIN-CHUNG"));
    copyTreeSync(path.join(env.root, "TỔNG GIÁM ĐỐC (CEO)"), path.join(freshRoot, "TỔNG GIÁM ĐỐC (CEO)"));
    copyTreeSync(path.join(env.root, "BUSINESS DATA"), path.join(freshRoot, "BUSINESS DATA"));
    execFileSync(process.execPath, [backupScript, "restore", drSnap, "--root", freshRoot, "--allow-overwrite"], { encoding: "utf-8" });

    const restoredStore = new RuntimeStore(freshRoot);
    try {
      const accRestored = submitAcceptanceDecision(restoredStore, env.principal, r1.id, {
        decision: "PASSED",
        checks: [{ name: "manual_review", passed: true }],
      });
      assert.equal(accRestored.run.acceptance_state, "PASSED", "Restored HMAC MACHINE check receipt MUST verify cleanly after DR restore!");
    } finally {
      restoredStore.close();
    }

    // 3. NEW-HIGH-03: Crashed LEGACY-* external claim with expired lease is automatically reaped (NO permanent deadlock!)
    const acqShort = env.store.acquireExternalTaskClaim("TASK-AC04", "LEGACY-CRASHED-1", "legacy-runner", 60);
    assert.equal(acqShort.ok, true);
    await new Promise((r) => setTimeout(r, 120));
    const reAcq = env.store.acquireExternalTaskClaim("TASK-AC04", "LEGACY-RETRY-2", "legacy-runner", 60);
    assert.equal(reAcq.ok, true, "Expired LEGACY claim MUST be reaped automatically on retry!");
    await new Promise((r) => setTimeout(r, 120));
    const subAfterCrash = env.coordinator.submitRun(env.principal, {
      task_id: "TASK-AC04",
      task_revision: 1,
      runtime: "mock",
      department_id: DEPT_A_ID,
      employee_id: EMP_A_ID,
      prompt: "Runtime v2 succeeds after expired legacy claim reap",
      idempotency_key: "rt06-after-legacy-crash",
    });
    assert.equal(subAfterCrash.run.run_state, "QUEUED");

    // 4. NEW-HIGH-04 & NEW-MED-03 #1: Misconfigured backend readiness reason formats cleanly (not [object Object]),
    // AND CANCEL_REQUESTED with 0 backend jobs NEVER resurrects back to RUNNING when job appears later!
    const fakeDaemon = startFakeDaemonServer();
    const fakeInfo = await fakeDaemon.start();
    const coordPort = await allocateFreePort();
    const worker: ChildProcess = spawn(process.execPath, [path.join(portalRoot, "scripts", "runtime-coordinator.mjs")], {
      cwd: portalRoot,
      env: {
        ...process.env,
        NEXTAI_COORDINATOR_PORT: String(coordPort),
        NEXTAI_GROUP_ROOT: env.root,
        NEXTAI_DAEMON_URL: fakeInfo.url,
        NEXTAI_ENABLE_PASEO_WORKER: "1",
        NEXTAI_PASEO_URL: "",
        NEXTAI_COORDINATOR_LOOP_MS: "60000",
        NEXTAI_STALE_MS: "100",
      },
      stdio: "ignore",
    });

    try {
      const readyCheck = await waitForHttp(`http://127.0.0.1:${coordPort}/ready`);
      assert.equal(readyCheck.status, 503);
      assert.ok(
        readyCheck.json.readiness_reasons.includes("MISCONFIGURED_BACKENDS:paseo"),
        `Expected 'MISCONFIGURED_BACKENDS:paseo', got ${JSON.stringify(readyCheck.json.readiness_reasons)}`
      );

      // Put a native run in CANCEL_REQUESTED with 0 backend jobs & aged > STALE_THRESHOLD_MS -> tick MUST keep CANCEL_REQUESTED!
      const cCanc = env.coordinator.submitRun(env.principal, {
        task_id: "TASK-AC07",
        task_revision: 1,
        runtime: "native",
        department_id: DEPT_A_ID,
        employee_id: EMP_A_ID,
        prompt: "Cancel non-resurrection test",
        idempotency_key: "rt06-cancel-noresurrect",
      });
      env.store.transitionRun(cCanc.run.id, { run_state: "STARTING", event_type: "DISPATCH_STARTED" });
      await env.coordinator.cancelRun(env.principal, {
        run_id: cCanc.run.id,
        reason: "Pre-session cancel before job visible",
        idempotency_key: "rt06-cancel-cmd",
      });
      // Backdate updated_at & expire lease so worker takes over claim and observes 0 jobs > STALE_THRESHOLD_MS!
      const pastIso = new Date(Date.now() - 120_000).toISOString();
      (env.store as any).db.prepare("UPDATE runtime_runs SET updated_at = ? WHERE id = ?").run(pastIso, cCanc.run.id);
      (env.store as any).db.prepare("UPDATE runtime_claims SET lease_until = ? WHERE task_id = ?").run(pastIso, "TASK-AC07");

      await fetch(`http://127.0.0.1:${coordPort}/tick`, { method: "POST" });
      const afterMissingJob = env.store.getRun(cCanc.run.id)!;
      assert.equal(afterMissingJob.run_state, "CANCEL_REQUESTED", "NEW-HIGH-04: Must STAY CANCEL_REQUESTED (NOT RECONCILING)!");
      assert.equal(afterMissingJob.observation_state, "STALE");

      // Now simulate backend job appearing later as RUNNING -> next tick MUST immediately cancel it to CANCELLED (NEVER resurrect RUNNING)!
      fakeDaemon.jobs.set("late-job-1", {
        job_id: "late-job-1",
        status: "RUNNING",
        meta: { run_id: cCanc.run.id, task_id: "TASK-AC07" },
        received_body: { run_id: cCanc.run.id, task_id: "TASK-AC07" },
      });
      await fetch(`http://127.0.0.1:${coordPort}/tick`, { method: "POST" });
      assert.equal(env.store.getRun(cCanc.run.id)?.run_state, "CANCELLED", "Late-discovered job under CANCEL_REQUESTED MUST be cancelled, NEVER resurrected to RUNNING!");
      assert.equal(fakeDaemon.jobs.get("late-job-1")?.status, "CANCELLED");
    } finally {
      worker.kill();
      await fakeDaemon.stop();
    }
  });

  // ============================================================================
  // v2.4 CLOSURE SUITE (V24-01 .. V24-07) — ALL 6 CODEX v2.3 AUDIT FINDINGS
  // ============================================================================

  test("V24-01 (Finding #1a): ACID work_dispatch_idempotency reserves BEFORE task creation, replays exact IDs on retry/double-click, rejects conflict 409", async () => {
    const env = makeFixtureEnv("v24-01");
    cleanups.push(env.cleanup);
    const prevRoot = process.env.NEXTAI_GROUP_ROOT;
    process.env.NEXTAI_GROUP_ROOT = env.root;
    try {
      const scope = `work:dept:${DEPT_A_ID}:create_task`;
      const headers = new Headers({ "Idempotency-Key": "v24-dept-idem-001", "x-test": "keep-me" });
      const key = extractWorkIdempotencyKey(headers);
      assert.equal(key, "v24-dept-idem-001");

      const payload = {
        department_id: DEPT_A_ID,
        agent_id: "SPCN-AG-001",
        title: "Tác vụ chống nhân bản v2.4",
        description: "Kiểm tra idempotency ACID trước khi tạo task.",
        priority: "HIGH",
        auto_run: false,
      };
      const reqHash = computeWorkRequestHash(payload);

      // 1. First reservation acquires IN_PROGRESS before any task exists
      const ownerA = "req-owner-A";
      const res1 = env.store.reserveWorkIdempotency(scope, key, reqHash, ownerA);
      assert.equal(res1.status, "ACQUIRED");

      // 2. Concurrent double-click with identical hash sees IN_PROGRESS (NEVER creates second task!)
      const resDoubleClick = env.store.reserveWorkIdempotency(scope, key, reqHash, "req-owner-B");
      assert.equal(resDoubleClick.status, "IN_PROGRESS");

      // 3. Different payload with SAME Idempotency-Key fails immediately with 409 IDEMPOTENCY_CONFLICT (0 tasks created!)
      const conflictHash = computeWorkRequestHash({ ...payload, title: "Payload bị sửa khác" });
      assert.throws(
        () => env.store.reserveWorkIdempotency(scope, key, conflictHash, "req-conflict"),
        (err: any) => err instanceof RuntimeApiError && err.httpStatus === 409 && err.code === "IDEMPOTENCY_CONFLICT"
      );

      // 4. Create the single business task & complete idempotency record
      const tasksBefore = getDepartmentTasks(DEPT_A_ID).tasks.length;
      const createdTask = await createDepartmentAgentTask({
        department_id: DEPT_A_ID,
        agent_id: "SPCN-AG-001",
        title: payload.title,
        description: payload.description,
        priority: "HIGH",
      });
      env.store.updateWorkIdempotencyPartial(scope, key, { task_id: createdTask.task_id }, ownerA);

      // Simulate waiter polling while in-flight, completing asynchronously
      const waiterPromise = waitForInProgressWorkIdempotency(env.store, scope, key, "req-waiter-1", 2500);
      setTimeout(() => {
        env.store.completeWorkIdempotency(
          scope,
          key,
          {
            ok: true,
            task: { task_id: createdTask.task_id, title: createdTask.title },
          },
          200,
          ownerA
        );
      }, 80);

      const waited = await waiterPromise;
      assert.equal(waited.status, "REPLAY");
      if (waited.status === "REPLAY") {
        assert.equal(waited.response.task.task_id, createdTask.task_id);
      }

      // 5. Subsequent retry returns exact REPLAY with exact old task_id & ZERO duplicate tasks!
      const resRetry = env.store.reserveWorkIdempotency(scope, key, reqHash, "req-retry-1");
      assert.equal(resRetry.status, "REPLAY");
      if (resRetry.status === "REPLAY") {
        assert.equal(resRetry.response.task.task_id, createdTask.task_id);
      }
      const tasksAfter = getDepartmentTasks(DEPT_A_ID).tasks.length;
      assert.equal(tasksAfter, tasksBefore + 1, "Must create EXACTLY 1 task across initial call + double-click + retry!");

      // 6. Mid-flight interruption recovery: partial_state.interrupted=true lets retry claim exclusive resume WITHOUT creating a 2nd task!
      const key2 = "v24-dept-idem-interrupted";
      const r2 = env.store.reserveWorkIdempotency(scope, key2, reqHash, "req-orig-2");
      assert.equal(r2.status, "ACQUIRED");
      env.store.updateWorkIdempotencyPartial(scope, key2, { task_id: createdTask.task_id, interrupted: true }, "req-orig-2");
      const r2Wait = await waitForInProgressWorkIdempotency(env.store, scope, key2, "req-resumer-2", 500);
      assert.equal(r2Wait.status, "RESUME");
      if (r2Wait.status === "RESUME") {
        assert.equal(r2Wait.partial_state.task_id, createdTask.task_id);
      }
    } finally {
      if (prevRoot === undefined) delete process.env.NEXTAI_GROUP_ROOT;
      else process.env.NEXTAI_GROUP_ROOT = prevRoot;
    }
  });

  test("V24-02 (Finding #1b): Multi-department CEO fan-out uses distinct per-dept child keys & resumes partial interruption without duplicate tasks/runs", async () => {
    const env = makeFixtureEnv("v24-02");
    cleanups.push(env.cleanup);
    const prevRoot = process.env.NEXTAI_GROUP_ROOT;
    process.env.NEXTAI_GROUP_ROOT = env.root;
    try {
      const parentHeaders = new Headers({
        "Idempotency-Key": "ceo-fanout-req-777",
        Authorization: "Bearer scoped-token",
      });
      const scope = "work:ceo:chairman_request";
      const fanoutPayload = {
        action: "chairman_request",
        title: "Chỉ đạo liên phòng SPCN + MKT",
        target_departments: [DEPT_A_ID, DEPT_B_ID],
      };
      const reqHash = computeWorkRequestHash(fanoutPayload);

      // Step 1: Initial CEO fan-out acquires idempotency lock, creates 1 task per dept, dispatches Dept A, then simulates crash BEFORE Dept B!
      const acq1 = env.store.reserveWorkIdempotency(scope, "ceo-fanout-req-777", reqHash);
      assert.equal(acq1.status, "ACQUIRED");

      const taskA = await createDepartmentAgentTask({
        department_id: DEPT_A_ID,
        agent_id: "SPCN-AG-001",
        title: "Nhánh SPCN",
        description: "Đầu việc liên phòng SPCN",
      });
      const taskB = await createDepartmentAgentTask({
        department_id: DEPT_B_ID,
        agent_id: "MKT-AG-001",
        title: "Nhánh MKT",
        description: "Đầu việc liên phòng MKT",
      });

      const deptTaskIds = [
        { department_id: DEPT_A_ID, task_id: taskA.task_id },
        { department_id: DEPT_B_ID, task_id: taskB.task_id },
      ];
      env.store.updateWorkIdempotencyPartial(scope, "ceo-fanout-req-777", {
        dept_task_ids: deptTaskIds,
        interrupted: false,
      });

      // Verify distinct deterministic child headers (NEVER raw parent key!)
      const hdrA = buildScopedChildHeaders(parentHeaders, `ceo-fanout-req-777:dept:${DEPT_A_ID}:task:${taskA.task_id}`);
      const hdrB = buildScopedChildHeaders(parentHeaders, `ceo-fanout-req-777:dept:${DEPT_B_ID}:task:${taskB.task_id}`);
      assert.notEqual(hdrA.get("idempotency-key"), hdrB.get("idempotency-key"));
      assert.notEqual(hdrA.get("idempotency-key"), "ceo-fanout-req-777");
      assert.equal(hdrA.get("authorization"), "Bearer scoped-token");

      // Dispatch Dept A run before simulated interruption
      const runA = env.coordinator.submitRun(env.principal, {
        task_id: taskA.task_id,
        task_revision: 1,
        runtime: "mock",
        department_id: DEPT_A_ID,
        employee_id: EMP_A_ID,
        prompt: "Run SPCN",
        idempotency_key: hdrA.get("idempotency-key")!,
      });
      // Simulate mid-flight interruption after Dept A, before Dept B!
      env.store.updateWorkIdempotencyPartial(scope, "ceo-fanout-req-777", {
        dept_task_ids: deptTaskIds,
        dispatched_runs: { [taskA.task_id]: runA.run.id },
        interrupted: true,
      });

      // Step 2: Retry with SAME parent Idempotency-Key resumes partial state -> reuses Dept A run & dispatches Dept B cleanly!
      const retryRes = env.store.reserveWorkIdempotency(scope, "ceo-fanout-req-777", reqHash, "req-fanout-retry");
      assert.equal(retryRes.status, "IN_PROGRESS");
      const resume = await waitForInProgressWorkIdempotency(env.store, scope, "ceo-fanout-req-777", "req-fanout-retry", 500);
      assert.equal(resume.status, "RESUME");
      assert.equal(resume.status === "RESUME" ? resume.partial_state.dept_task_ids.length : 0, 2);

      // Replay Dept A submit with same scoped child key -> exact replay (0 duplicate runs!)
      const runAReplay = env.coordinator.submitRun(env.principal, {
        task_id: taskA.task_id,
        task_revision: 1,
        runtime: "mock",
        department_id: DEPT_A_ID,
        employee_id: EMP_A_ID,
        prompt: "Run SPCN",
        idempotency_key: hdrA.get("idempotency-key")!,
      });
      assert.equal(runAReplay.replayed, true);
      assert.equal(runAReplay.run.id, runA.run.id);

      // Dispatch Dept B with its OWN distinct child key -> succeeds with ZERO 409 conflict!
      const runB = env.coordinator.submitRun(env.principal, {
        task_id: taskB.task_id,
        task_revision: 1,
        runtime: "mock",
        department_id: DEPT_B_ID,
        employee_id: EMP_B_ID,
        prompt: "Run MKT",
        idempotency_key: hdrB.get("idempotency-key")!,
      });
      assert.equal(runB.replayed, false);
      assert.notEqual(runB.run.id, runA.run.id);

      env.store.completeWorkIdempotency(
        scope,
        "ceo-fanout-req-777",
        {
          ok: true,
          runs: [runA.run.id, runB.run.id],
        },
        200
      );

      const finalReplay = env.store.reserveWorkIdempotency(scope, "ceo-fanout-req-777", reqHash);
      assert.equal(finalReplay.status, "REPLAY");
      assert.equal(env.store.listRuns({ task_id: taskA.task_id }).length, 1);
      assert.equal(env.store.listRuns({ task_id: taskB.task_id }).length, 1);
    } finally {
      if (prevRoot === undefined) delete process.env.NEXTAI_GROUP_ROOT;
      else process.env.NEXTAI_GROUP_ROOT = prevRoot;
    }
  });

  test("V24-03 (Finding #2): Built-in runtime-verifier runs real tsc + unit tests, exports distinct primary_report & verification_log, signs HMAC receipts, and acceptance projects to task + HR + 6-item ledgers", async () => {
    const env = makeFixtureEnv("v24-03");
    cleanups.push(env.cleanup);
    const portalRoot = path.resolve(__dirname, "..", "..");
    const verifierScript = path.join(portalRoot, "scripts", "runtime-verifier.mjs");

    // Add a code task with machine checks + dual artifact roles into Dept A's agent_tasks.json
    const deptTasks = JSON.parse(fs.readFileSync(env.deptATasksPath, "utf-8"));
    deptTasks.tasks.push({
      task_id: "TASK-V24-CODE",
      department_id: DEPT_A_ID,
      agent_id: "SPCN-AG-001",
      employee_code: EMP_A_ID,
      agent_display_name: "Bích Trâm",
      task_revision: 1,
      criteria_version: 1,
      required_checks: ["typecheck_pass", "unit_tests_pass"],
      required_artifact_roles: ["primary_report", "verification_log"],
      status: "IN_PROGRESS",
      progress_pct: 0,
      title: "Kiểm chứng mã nguồn tự động v2.4",
    });
    fs.writeFileSync(env.deptATasksPath, JSON.stringify(deptTasks, null, 2), "utf-8");

    // Ensure attestation key exists for isolated root
    getRuntimeAttestationSecret(env.root);

    const sub = env.coordinator.submitRun(env.principal, {
      task_id: "TASK-V24-CODE",
      task_revision: 1,
      runtime: "mock",
      department_id: DEPT_A_ID,
      employee_id: EMP_A_ID,
      prompt: "Code change verified by built-in runtime-verifier",
      idempotency_key: "v24-03-code-run",
    });
    env.store.transitionRun(sub.run.id, { run_state: "STARTING", event_type: "DISPATCH_STARTED" });
    env.store.transitionRun(sub.run.id, { run_state: "RUNNING", event_type: "SESSION_RUNNING" });
    env.store.transitionRun(sub.run.id, {
      run_state: "SUCCEEDED",
      acceptance_state: "PENDING",
      event_type: "RUN_COMPLETED",
    });

    // Run REAL in-repo independent verifier CLI against real portalRoot (executes REAL tsc --noEmit + node --test!)
    const rawOut = execFileSync(
      process.execPath,
      [verifierScript, "--root", env.root, "--run-id", sub.run.id, "--cwd", portalRoot],
      { cwd: portalRoot, encoding: "utf-8", timeout: 120_000 }
    );
    const verResult = JSON.parse(rawOut);
    assert.equal(verResult.ok, true, `Verifier must succeed: ${rawOut}`);
    assert.equal(verResult.all_machine_checks_passed, true);
    assert.equal(verResult.verifier_actor, "verifier-bot-01");
    assert.ok(verResult.execution_id.startsWith("VER-"), "Must record execution_id");
    assert.ok(verResult.commit_sha && verResult.commit_sha.length >= 7, "Must record commit_sha");
    assert.ok(verResult.tree_digest && verResult.tree_digest.length === 64, "Must record SHA-256 tree_digest");

    // Check BOTH distinct hard-naming-compliant artifacts exist on disk & in SQLite!
    const arts = env.store.listArtifactsForRun(sub.run.id);
    const primary = arts.find((a) => a.artifact_role === "primary_report");
    const verLog = arts.find((a) => a.artifact_role === "verification_log");
    assert.ok(primary, "Verifier must produce primary_report artifact");
    assert.ok(verLog, "Verifier must produce verification_log artifact");
    assert.notEqual(primary!.output_relative_path, verLog!.output_relative_path, "primary_report and verification_log MUST be distinct files!");
    assert.match(path.basename(primary!.output_relative_path), HARD_FILENAME_REGEX);
    assert.match(path.basename(verLog!.output_relative_path), HARD_FILENAME_REGEX);

    // Check BOTH signed MACHINE receipts verify cryptographically with HMAC-SHA256!
    const receipts = env.store.listCheckReceiptsForRun(sub.run.id);
    const tcRec = receipts.find((r) => r.check_name === "typecheck_pass");
    const utRec = receipts.find((r) => r.check_name === "unit_tests_pass");
    assert.ok(tcRec && utRec, "Must record both typecheck_pass and unit_tests_pass receipts");
    assert.equal(tcRec!.check_kind, "MACHINE");
    assert.equal(tcRec!.exit_code, 0);
    assert.equal(tcRec!.execution_id, verResult.execution_id);
    assert.equal(tcRec!.commit_sha, verResult.commit_sha);
    assert.equal(tcRec!.tree_digest, verResult.tree_digest);
    assert.equal(verifyMachineCheckAttestation(env.root, tcRec!), true);
    assert.equal(verifyMachineCheckAttestation(env.root, utRec!), true);

    // Now operator ONLY clicks Approve (PASSED) — no manual CLI commands needed!
    const acc = submitAcceptanceDecision(env.store, env.principal, sub.run.id, {
      decision: "PASSED",
      criteria_version: 1,
      expected_artifact_catalog_sha256: computeArtifactCatalogSha256(arts),
      reason: "Đã mở báo cáo và nhật ký kiểm chứng, nghiệm thu đạt.",
    });
    assert.equal(acc.receipt.decision, "PASSED");

    // Drain outbox twice to verify idempotency across task + HR + 6-item post-task ledgers!
    drainRuntimeOutbox(env.store);
    drainRuntimeOutbox(env.store);

    // 1. Business task ledger updated to COMPLETED
    const updatedTasks = JSON.parse(fs.readFileSync(env.deptATasksPath, "utf-8"));
    const doneTask = updatedTasks.tasks.find((t: any) => t.task_id === "TASK-V24-CODE");
    assert.equal(doneTask?.status, "COMPLETED");

    // 2. HR ACTION_ACTIVITY_LOG.json updated idempotently (exact 1 entry for this acceptance!)
    const hrLogPath = path.join(env.root, "TỔNG GIÁM ĐỐC (CEO)", "PHÒNG NHÂN SỰ", "BAO-CAO", "ACTION_ACTIVITY_LOG.json");
    assert.ok(fs.existsSync(hrLogPath), "HR ACTION_ACTIVITY_LOG.json must be projected on acceptance");
    const hrLogs = JSON.parse(fs.readFileSync(hrLogPath, "utf-8")).logs || [];
    const matchedHr = hrLogs.filter((l: any) => l.acceptance_id === acc.receipt.id && l.task_id === "TASK-V24-CODE");
    assert.equal(matchedHr.length, 1, "HR activity log projection MUST be idempotent (1 entry)");

    // 3. 6-item post-task compliance ledgers populated idempotently!
    const ledgerDir = path.join(env.root, "00-HE-THONG-THONG-TIN-CHUNG", "06-KY-UC-VA-KINH-NGHIEM");
    const execLogs = fs.readFileSync(path.join(ledgerDir, "TASK_EXECUTION_LOGS.jsonl"), "utf-8");
    const memLogs = fs.readFileSync(path.join(ledgerDir, "CORPORATE_MEMORY.jsonl"), "utf-8");
    const lessons = JSON.parse(fs.readFileSync(path.join(ledgerDir, "LESSONS_LEARNED.json"), "utf-8")).lessons || [];
    const deptPostLog = fs.readFileSync(path.join(env.root, DEPT_A_REL, "BAO-CAO", "POST_TASK_LOGS.jsonl"), "utf-8");

    assert.ok(execLogs.includes(acc.receipt.id) && execLogs.includes("TASK-V24-CODE"));
    assert.ok(memLogs.includes(acc.receipt.id));
    assert.ok(deptPostLog.includes(acc.receipt.id));
    assert.equal(lessons.filter((l: any) => l.task_id === "TASK-V24-CODE").length, 1);
  });

  test("V24-04 (Finding #3): Manual review bound to artifact_catalog_sha256, latest-wins effective_checks overrides older PASS, and work-service CAS locks + rejects stale revision 409", async () => {
    const env = makeFixtureEnv("v24-04");
    cleanups.push(env.cleanup);
    const prevRoot = process.env.NEXTAI_GROUP_ROOT;
    process.env.NEXTAI_GROUP_ROOT = env.root;
    try {
      // Configure task with manual check
      const deptTasks = JSON.parse(fs.readFileSync(env.deptATasksPath, "utf-8"));
      deptTasks.tasks.push({
        task_id: "TASK-V24-MANUAL",
        department_id: DEPT_A_ID,
        agent_id: "SPCN-AG-001",
        employee_code: EMP_A_ID,
        agent_display_name: "Bích Trâm",
        task_revision: 1,
        criteria_version: 1,
        required_checks: ["manual_review"],
        required_artifact_roles: ["primary_report"],
        status: "IN_PROGRESS",
        progress_pct: 0,
        title: "Kiểm tra catalog binding cho manual review",
      });
      fs.writeFileSync(env.deptATasksPath, JSON.stringify(deptTasks, null, 2), "utf-8");

      const ws = createIsolatedWorkspace(env.store, {
        task_id: "TASK-V24-MANUAL",
        department_id: DEPT_A_ID,
        kind: "ARTIFACT_DIR",
      });
      const sub = env.coordinator.submitRun(env.principal, {
        task_id: "TASK-V24-MANUAL",
        task_revision: 1,
        runtime: "mock",
        department_id: DEPT_A_ID,
        employee_id: EMP_A_ID,
        workspace_id: ws.id,
        prompt: "Manual review catalog binding test",
        idempotency_key: "v24-04-manual-run",
      });
      env.store.transitionRun(sub.run.id, { run_state: "STARTING", event_type: "DISPATCH_STARTED" });
      env.store.transitionRun(sub.run.id, { run_state: "RUNNING", event_type: "SESSION_RUNNING" });
      env.store.transitionRun(sub.run.id, {
        run_state: "SUCCEEDED",
        acceptance_state: "PENDING",
        event_type: "RUN_COMPLETED",
      });

      // Export initial report artifact (catalog #1)
      const src1 = path.join(ws.canonical_path, "report1.md");
      fs.writeFileSync(src1, "# Báo cáo phiên bản 1\nNội dung gốc v1.", "utf-8");
      exportAndValidateArtifact(env.store, sub.run.id, {
        source_file_path: src1,
        output_relative_path: "spcn/BaoCaoCatalogV1_BichTram_PHONG-SPCN_02_12_2026.md",
        artifact_role: "primary_report",
      });

      const arts1 = env.store.listArtifactsForRun(sub.run.id);
      const catalog1 = computeArtifactCatalogSha256(arts1);

      // Record MANUAL check bound to catalog #1
      const mRec1 = recordCheckReceiptForRun(env.store, env.principal, sub.run.id, {
        check_name: "manual_review",
        check_kind: "MANUAL",
        passed: true,
        detail: "Duyệt phiên bản 1",
      });
      assert.equal(mRec1.artifact_catalog_sha256, catalog1);

      // Now add a SECOND artifact (changes artifact catalog from catalog1 -> catalog2!)
      const src2 = path.join(ws.canonical_path, "appendix.md");
      fs.writeFileSync(src2, "# Phụ lục bổ sung sau duyệt\nNội dung mới chưa được duyệt!", "utf-8");
      exportAndValidateArtifact(env.store, sub.run.id, {
        source_file_path: src2,
        output_relative_path: "spcn/PhuLucCatalogV2_BichTram_PHONG-SPCN_02_12_2026.md",
        artifact_role: "supporting_evidence",
      });

      const arts2 = env.store.listArtifactsForRun(sub.run.id);
      const catalog2 = computeArtifactCatalogSha256(arts2);
      assert.notEqual(catalog1, catalog2);

      // Server-computed effective_checks MUST mark manual_review as STALE_CATALOG!
      const effAfterChange = evaluateEffectiveCheckReceipts(
        env.root,
        env.store.getRun(sub.run.id)!,
        arts2,
        env.store.listCheckReceiptsForRun(sub.run.id)
      );
      assert.equal(effAfterChange.effectiveChecks["manual_review"]?.passed, false);
      assert.equal(effAfterChange.effectiveChecks["manual_review"]?.status, "STALE_CATALOG");

      // Acceptance MUST reject stale expected_artifact_catalog_sha256 with 409 VERSION_CONFLICT!
      assert.throws(
        () =>
          submitAcceptanceDecision(env.store, env.principal, sub.run.id, {
            decision: "PASSED",
            criteria_version: 1,
            expected_artifact_catalog_sha256: catalog1,
          }),
        (err: any) => err instanceof RuntimeApiError && err.httpStatus === 409 && err.code === "VERSION_CONFLICT"
      );

      // Acceptance with new catalog2 STILL fails 422 because manual review is stale against catalog2!
      assert.throws(
        () =>
          submitAcceptanceDecision(env.store, env.principal, sub.run.id, {
            decision: "PASSED",
            criteria_version: 1,
            expected_artifact_catalog_sha256: catalog2,
          }),
        (err: any) => err instanceof RuntimeApiError && err.httpStatus === 422
      );

      // Latest-wins check: record PASS then newer FAIL -> effective_checks MUST report FAILED (never stale PASS!)
      recordCheckReceiptForRun(env.store, env.principal, sub.run.id, {
        check_name: "manual_review",
        check_kind: "MANUAL",
        passed: true,
        detail: "Duyệt lại v2 đạt",
      });
      recordCheckReceiptForRun(env.store, env.principal, sub.run.id, {
        check_name: "manual_review",
        check_kind: "MANUAL",
        passed: false,
        detail: "Phát hiện lỗi mới -> FAIL mới nhất phải thắng PASS cũ!",
      });
      const effLatestFail = evaluateEffectiveCheckReceipts(
        env.root,
        env.store.getRun(sub.run.id)!,
        arts2,
        env.store.listCheckReceiptsForRun(sub.run.id)
      );
      assert.equal(effLatestFail.effectiveChecks["manual_review"]?.passed, false);
      assert.equal(effLatestFail.effectiveChecks["manual_review"]?.status, "FAILED");

      // Re-record PASS on catalog2 -> now acceptance succeeds!
      recordCheckReceiptForRun(env.store, env.principal, sub.run.id, {
        check_name: "manual_review",
        check_kind: "MANUAL",
        passed: true,
        detail: "Đã sửa xong, đạt 100%",
      });
      const accOk = submitAcceptanceDecision(env.store, env.principal, sub.run.id, {
        decision: "PASSED",
        criteria_version: 1,
        expected_artifact_catalog_sha256: catalog2,
      });
      assert.equal(accOk.receipt.decision, "PASSED");

      // Part C: work-service locked CAS (`updateAgentTaskAction`) rejects stale expected_revision 409!
      const casTask = await createDepartmentAgentTask({
        department_id: DEPT_A_ID,
        agent_id: "SPCN-AG-001",
        title: "CAS Lock Test",
        description: "v1",
      });
      assert.equal(casTask.task_revision, 1);
      const bumpedRes = await updateAgentTaskAction(casTask.task_id, {
        action_mode: "EDIT_DETAILS",
        expected_revision: 1,
        required_checks: ["manual_review"],
        description: "Cập nhật rev 1 -> 2",
      });
      assert.equal(bumpedRes.task.task_revision, 2);

      // Stale revision 1 MUST throw 409 VERSION_CONFLICT & leave rev 2 intact!
      await assert.rejects(
        () =>
          updateAgentTaskAction(casTask.task_id, {
            action_mode: "EDIT_DETAILS",
            expected_revision: 1,
            description: "Ghi đè bản cũ (phải bị chặn!)",
          }),
        (err: any) => err instanceof RuntimeApiError && err.httpStatus === 409 && err.code === "VERSION_CONFLICT"
      );
      const afterStale = getDepartmentTasks(DEPT_A_ID).tasks.find((t) => t.task_id === casTask.task_id);
      assert.equal(afterStale?.task_revision, 2);
      assert.equal(afterStale?.description, "Cập nhật rev 1 -> 2");
    } finally {
      if (prevRoot === undefined) delete process.env.NEXTAI_GROUP_ROOT;
      else process.env.NEXTAI_GROUP_ROOT = prevRoot;
    }
  });

  test("V24-05 (Finding #4): Attestation secret fails CLOSED (503 ATTESTATION_KEY_UNAVAILABLE) with zero predictable fallback & verifies old receipts after key restore", () => {
    const env = makeFixtureEnv("v24-05");
    cleanups.push(env.cleanup);
    const prevEnvKey = process.env.NEXTAI_RUNTIME_ATTESTATION_KEY;
    delete process.env.NEXTAI_RUNTIME_ATTESTATION_KEY;
    try {
      const keyPath = getRuntimeAttestationKeyPath(env.root);
      const originalSecret = getRuntimeAttestationSecret(env.root);
      assert.ok(originalSecret.length >= 64);

      const sampleFields = {
        run_id: "RUN-V24-KEY",
        task_id: "TASK-V24-KEY",
        task_revision: 1,
        check_name: "typecheck_pass",
        command: "npx tsc --noEmit",
        exit_code: 0,
        passed: true,
        artifact_sha256: "a".repeat(64),
        raw_output_hash: "b".repeat(64),
      };
      const signedDigest = computeMachineCheckAttestation(env.root, sampleFields);
      assert.equal(
        verifyMachineCheckAttestation(env.root, { ...sampleFields, output_digest: signedDigest }),
        true
      );

      // Corrupt key file (< 32 chars) -> MUST fail closed with 503 ATTESTATION_KEY_UNAVAILABLE!
      fs.writeFileSync(keyPath, "corrupted-short", "utf-8");
      assert.throws(
        () => getRuntimeAttestationSecret(env.root),
        (err: any) => err instanceof RuntimeApiError && err.httpStatus === 503 && err.code === "ATTESTATION_KEY_UNAVAILABLE"
      );
      const healthCorrupt = getAttestationKeyHealth(env.root);
      assert.equal(healthCorrupt.ready, false);
      assert.equal(healthCorrupt.source, "unavailable");
      assert.ok(!JSON.stringify(healthCorrupt).includes(originalSecret), "Health response MUST NEVER leak secret key!");
      assert.equal(
        verifyMachineCheckAttestation(env.root, { ...sampleFields, output_digest: signedDigest }),
        false,
        "Verification MUST fail closed when key is corrupt!"
      );

      // Replace key file with a directory so read/write I/O fails -> MUST STILL fail closed (NO predictable fallback!)
      fs.unlinkSync(keyPath);
      fs.mkdirSync(keyPath);
      assert.throws(
        () => getRuntimeAttestationSecret(env.root),
        (err: any) => err instanceof RuntimeApiError && err.httpStatus === 503 && err.code === "ATTESTATION_KEY_UNAVAILABLE"
      );
      fs.rmdirSync(keyPath);

      // Restore original key -> old signed receipt verifies true again!
      fs.writeFileSync(keyPath, `${originalSecret}\n`, "utf-8");
      assert.equal(getAttestationKeyHealth(env.root).ready, true);
      assert.equal(
        verifyMachineCheckAttestation(env.root, { ...sampleFields, output_digest: signedDigest }),
        true,
        "Old receipts MUST verify true after restoring RUNTIME_ATTESTATION.key!"
      );
    } finally {
      if (prevEnvKey !== undefined) process.env.NEXTAI_RUNTIME_ATTESTATION_KEY = prevEnvKey;
    }
  });

  test("V24-06 (Finding #5): Honest daemon cancel returns CANCEL_REQUESTED until child exits -> CANCELLED; reconcile NEVER coerces UNKNOWN ALREADY_FINISHED to SUCCEEDED", async () => {
    const env = makeFixtureEnv("v24-06");
    cleanups.push(env.cleanup);
    const portalRoot = path.resolve(__dirname, "..", "..");

    // Part A: Spawn REAL nextai-daemon.mjs with a cross-platform fake `codex` sleeping process on PATH!
    const fakeBinDir = fs.mkdtempSync(path.join(os.tmpdir(), "nextai-fake-bin-"));
    cleanups.push(() => {
      try { fs.rmSync(fakeBinDir, { recursive: true, force: true }); } catch {}
    });
    const sleeperJs = path.join(fakeBinDir, "sleeper.js");
    fs.writeFileSync(sleeperJs, "setTimeout(() => { console.log('done'); }, 30000);\n", "utf-8");
    if (process.platform === "win32") {
      fs.writeFileSync(
        path.join(fakeBinDir, "codex.cmd"),
        `@echo off\r\n"${process.execPath}" "${sleeperJs}"\r\n`,
        "utf-8"
      );
    } else {
      const shPath = path.join(fakeBinDir, "codex");
      fs.writeFileSync(shPath, `#!/bin/sh\nexec "${process.execPath}" "${sleeperJs}"\n`, "utf-8");
      fs.chmodSync(shPath, 0o755);
    }

    const daemonPort = 16000 + Math.floor(Math.random() * 8000);
    const daemonProc = spawn(process.execPath, [path.join(portalRoot, "scripts", "nextai-daemon.mjs")], {
      cwd: portalRoot,
      env: {
        ...process.env,
        NEXTAI_DAEMON_PORT: String(daemonPort),
        NEXTAI_GROUP_ROOT: env.root,
        PATH: `${fakeBinDir}${path.delimiter}${process.env.PATH || ""}`,
      },
      stdio: "pipe",
      windowsHide: true,
    });
    try {
      let online = false;
      for (let i = 0; i < 40; i++) {
        try {
          const r = await fetch(`http://127.0.0.1:${daemonPort}/health`, { signal: AbortSignal.timeout(500) });
          if (r.ok) {
            online = true;
            break;
          }
        } catch {}
        await new Promise((r) => setTimeout(r, 150));
      }
      assert.equal(online, true, "nextai-daemon.mjs must come online");

      const enqRes = await fetch(`http://127.0.0.1:${daemonPort}/jobs/enqueue`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          job_id: "JOB-V24-CANCEL-1",
          cli_tool: "codex",
          model: "gpt-5",
          prompt: "sleep test",
          cwd: env.root,
        }),
      });
      assert.equal(enqRes.status, 202);

      let running = false;
      for (let i = 0; i < 40; i++) {
        const jr: any = await (await fetch(`http://127.0.0.1:${daemonPort}/jobs/JOB-V24-CANCEL-1`)).json();
        if (jr?.job?.status === "RUNNING") {
          running = true;
          break;
        }
        await new Promise((r) => setTimeout(r, 100));
      }
      assert.equal(running, true, "Job must enter RUNNING state");

      await new Promise((r) => setTimeout(r, 250));

      const cancelResp: any = await (
        await fetch(`http://127.0.0.1:${daemonPort}/jobs/JOB-V24-CANCEL-1/cancel`, { method: "POST" })
      ).json();
      assert.equal(cancelResp.ok, true);
      assert.equal(cancelResp.accepted, true);
      assert.equal(cancelResp.cancelled, false, "Running process MUST NOT claim cancelled=true synchronously before exit!");
      assert.equal(cancelResp.process_exited, false);
      assert.equal(cancelResp.status, "CANCEL_REQUESTED");

      let finalJob: any = null;
      for (let i = 0; i < 50; i++) {
        const jr: any = await (await fetch(`http://127.0.0.1:${daemonPort}/jobs/JOB-V24-CANCEL-1`)).json();
        if (jr?.job?.status === "CANCELLED") {
          finalJob = jr.job;
          break;
        }
        await new Promise((r) => setTimeout(r, 120));
      }
      assert.ok(finalJob, "Job must reach CANCELLED after real process exit");
      assert.equal(finalJob.status, "CANCELLED");
      assert.equal(finalJob.process_exited, true);
    } finally {
      try { daemonProc.kill("SIGKILL"); } catch {}
    }

    // Part B: reconcileRunWithBackend MUST NOT coerce ALREADY_FINISHED + UNKNOWN inspectSession into SUCCEEDED!
    let inspectCalls = 0;
    let cancelMode: "ALREADY_FINISHED" | "ACCEPTED" = "ALREADY_FINISHED";
    const fakeAdapter: any = {
      backend: "mock",
      async capabilities() {
        return env.mock.capabilities("local-mock");
      },
      async createSession(input: any) {
        return env.mock.createSession(input);
      },
      async findSessions(c: any) {
        return env.mock.findSessions(c);
      },
      async inspectSession(ref: any) {
        inspectCalls += 1;
        return {
          external_agent_id: ref.external_agent_id,
          host_id: ref.host_id,
          state: inspectCalls === 1 ? "RUNNING" : "UNKNOWN",
          observed_at: new Date().toISOString(),
        };
      },
      async send(input: any) {
        return env.mock.send(input);
      },
      async cancel() {
        return {
          status: cancelMode,
          error: cancelMode === "ACCEPTED" ? "Đã gửi SIGKILL, chờ tiến trình thoát." : undefined,
          observed_at: new Date().toISOString(),
        };
      },
      async decidePermission(input: any) {
        return env.mock.decidePermission(input);
      },
      async readHistory(ref: any) {
        return env.mock.readHistory(ref);
      },
      async archive(input: any) {
        return env.mock.archive(input);
      },
    };

    const sub2 = env.coordinator.submitRun(env.principal, {
      task_id: "TASK-AC06",
      task_revision: 1,
      runtime: "mock",
      department_id: DEPT_A_ID,
      employee_id: EMP_A_ID,
      prompt: "Strict reconcile unknown test",
      idempotency_key: "v24-06-strict-reconcile",
    });
    const ses2 = env.store.upsertSession({
      host_id: "local-mock",
      external_agent_id: "mock-strict-1",
      department_id: DEPT_A_ID,
      employee_id: EMP_A_ID,
      provider: "mock",
      model: "mock",
    });
    env.store.transitionRun(sub2.run.id, {
      run_state: "STARTING",
      session_id: ses2.id,
      event_type: "DISPATCH_STARTED",
    });
    env.store.transitionRun(sub2.run.id, { run_state: "RUNNING", event_type: "SESSION_RUNNING" });
    env.store.transitionRun(sub2.run.id, { run_state: "CANCEL_REQUESTED", event_type: "CANCEL_REQUESTED" });

    const recOut = await reconcileRunWithBackend({
      store: env.store,
      adapter: fakeAdapter,
      runId: sub2.run.id,
    });
    assert.equal(recOut.action, "KEPT_RECONCILING");
    assert.equal(
      recOut.run?.run_state,
      "CANCEL_REQUESTED",
      "HIGH-05: ALREADY_FINISHED with UNKNOWN inspectSession MUST stay CANCEL_REQUESTED/STALE (NEVER coerce to SUCCEEDED and NEVER lose cancel intent to RECONCILING)!"
    );
    assert.equal(recOut.run?.observation_state, "STALE");

    // Part C: cancelRun with ACCEPTED receipt keeps CANCEL_REQUESTED + command WAITING_EXTERNAL!
    cancelMode = "ACCEPTED";
    const coord2 = new RuntimeCoordinator({
      store: env.store,
      adapters: { mock: fakeAdapter },
    });
    const sub3 = coord2.submitRun(env.principal, {
      task_id: "TASK-AC07",
      task_revision: 1,
      runtime: "mock",
      department_id: DEPT_A_ID,
      employee_id: EMP_A_ID,
      prompt: "Accepted cancel keeps CANCEL_REQUESTED",
      idempotency_key: "v24-06-accepted-cancel",
    });
    const ses3 = env.store.upsertSession({
      host_id: "local-mock",
      external_agent_id: "mock-accepted-1",
      department_id: DEPT_A_ID,
      employee_id: EMP_A_ID,
      provider: "mock",
      model: "mock",
    });
    env.store.transitionRun(sub3.run.id, {
      run_state: "STARTING",
      session_id: ses3.id,
      event_type: "DISPATCH_STARTED",
    });
    env.store.transitionRun(sub3.run.id, { run_state: "RUNNING", event_type: "SESSION_RUNNING" });
    const cancAccepted = await coord2.cancelRun(env.principal, {
      run_id: sub3.run.id,
      reason: "Test ACCEPTED cancel",
      idempotency_key: "v24-06-accepted-cmd",
    });
    assert.equal(cancAccepted.run.run_state, "CANCEL_REQUESTED");
    assert.equal(cancAccepted.command.dispatch_state, "WAITING_EXTERNAL");
  });

  test("V24-07 (Finding #6): Full DR bundle backs up & restores SQLite + key + linked artifacts + task/HR/compliance ledgers, AND failed swap deletes newly created target files cleanly", () => {
    const env = makeFixtureEnv("v24-07");
    cleanups.push(env.cleanup);
    const portalRoot = path.resolve(__dirname, "..", "..");
    const backupScript = path.join(portalRoot, "scripts", "runtime-backup-restore.mjs");

    // 1. Populate full corporate state: run + 2 exported artifacts + signed MACHINE receipt + HR & compliance ledgers
    const drDeptTasks = JSON.parse(fs.readFileSync(env.deptATasksPath, "utf-8"));
    drDeptTasks.tasks.push({
      task_id: "TASK-V24-DR",
      department_id: DEPT_A_ID,
      agent_id: "SPCN-AG-001",
      employee_code: EMP_A_ID,
      agent_display_name: "Bích Trâm",
      task_revision: 1,
      criteria_version: 1,
      required_checks: ["typecheck_pass"],
      required_artifact_roles: ["primary_report", "verification_log"],
      status: "IN_PROGRESS",
      progress_pct: 0,
      title: "Kiểm thử DR toàn phần v2.4",
    });
    fs.writeFileSync(env.deptATasksPath, JSON.stringify(drDeptTasks, null, 2), "utf-8");

    getRuntimeAttestationSecret(env.root);
    const ws = createIsolatedWorkspace(env.store, {
      task_id: "TASK-V24-DR",
      department_id: DEPT_A_ID,
      kind: "ARTIFACT_DIR",
    });
    const sub = env.coordinator.submitRun(env.principal, {
      task_id: "TASK-V24-DR",
      task_revision: 1,
      runtime: "mock",
      department_id: DEPT_A_ID,
      employee_id: EMP_A_ID,
      workspace_id: ws.id,
      prompt: "Full DR bundle test",
      idempotency_key: "v24-07-dr-run",
    });
    env.store.transitionRun(sub.run.id, { run_state: "STARTING", event_type: "DISPATCH_STARTED" });
    env.store.transitionRun(sub.run.id, { run_state: "RUNNING", event_type: "SESSION_RUNNING" });
    env.store.transitionRun(sub.run.id, {
      run_state: "SUCCEEDED",
      acceptance_state: "PENDING",
      event_type: "RUN_COMPLETED",
    });

    const f1 = path.join(ws.canonical_path, "dr-report.md");
    const f2 = path.join(ws.canonical_path, "dr-log.md");
    fs.writeFileSync(f1, "# Báo cáo DR v2.4\nNội dung kiểm thử khôi phục toàn phần.", "utf-8");
    fs.writeFileSync(f2, "# Nhật ký kiểm chứng DR v2.4\nExit code: 0", "utf-8");
    const art1 = exportAndValidateArtifact(env.store, sub.run.id, {
      source_file_path: f1,
      output_relative_path: "spcn/BaoCaoDR_BichTram_PHONG-SPCN_02_12_2026.md",
      artifact_role: "primary_report",
    }).artifact;
    const art2 = exportAndValidateArtifact(env.store, sub.run.id, {
      source_file_path: f2,
      output_relative_path: "spcn/VerificationLogDR_VerifierBot_PHONG-SPCN_02_12_2026.md",
      artifact_role: "verification_log",
    }).artifact;
    recordCheckReceiptForRun(env.store, env.principal, sub.run.id, {
      check_name: "typecheck_pass",
      check_kind: "MACHINE",
      command: "npx tsc --noEmit",
      exit_code: 0,
      passed: true,
      artifact_sha256: art2.sha256,
      output_text: "TSC_OK_DR",
    });
    const acc = submitAcceptanceDecision(env.store, env.principal, sub.run.id, {
      decision: "PASSED",
      criteria_version: 1,
      reason: "DR acceptance pass",
    });
    assert.equal(acc.receipt.decision, "PASSED");
    drainRuntimeOutbox(env.store);

    // 2. Run FULL DR backup
    const drBundleDir = path.join(env.root, "dr-bundle-v24");
    const bakOut = JSON.parse(
      execFileSync(process.execPath, [backupScript, "backup", drBundleDir, "--root", env.root, "--scope", "full"], {
        cwd: portalRoot,
        encoding: "utf-8",
      })
    );
    assert.equal(bakOut.ok, true);
    assert.equal(bakOut.format, "nextai-runtime-dr-bundle-v3");
    assert.ok(bakOut.files.includes("RUNTIME_ATTESTATION.key"));
    assert.ok(bakOut.business_files.includes(art1.output_relative_path));
    assert.ok(bakOut.business_files.includes(art2.output_relative_path));
    assert.ok(bakOut.business_files.some((p: string) => p.endsWith("YEU-CAU/agent_tasks.json")));
    assert.ok(bakOut.business_files.some((p: string) => p.endsWith("ACTION_ACTIVITY_LOG.json")));
    assert.ok(bakOut.business_files.some((p: string) => p.endsWith("TASK_EXECUTION_LOGS.jsonl")));

    // 3. Restore FULL DR bundle into a completely clean fresh target root -> verify ALL files + HMAC verification!
    const cleanTarget = fs.mkdtempSync(path.join(os.tmpdir(), "nextai-v24-dr-clean-"));
    cleanups.push(() => {
      try { fs.rmSync(cleanTarget, { recursive: true, force: true }); } catch {}
    });
    const resClean = JSON.parse(
      execFileSync(process.execPath, [backupScript, "restore", drBundleDir, "--root", cleanTarget], {
        cwd: portalRoot,
        encoding: "utf-8",
      })
    );
    assert.equal(resClean.ok, true);
    assert.equal(resClean.verified_machine_receipts >= 1, true, "Restored key must verify stored MACHINE receipt(s)!");
    assert.ok(fs.existsSync(path.join(cleanTarget, art1.output_relative_path)));
    assert.ok(fs.existsSync(path.join(cleanTarget, art2.output_relative_path)));
    assert.equal(
      crypto.createHash("sha256").update(fs.readFileSync(path.join(cleanTarget, art1.output_relative_path))).digest("hex"),
      art1.sha256
    );
    assert.ok(
      fs.existsSync(path.join(cleanTarget, "TỔNG GIÁM ĐỐC (CEO)", "PHÒNG NHÂN SỰ", "BAO-CAO", "ACTION_ACTIVITY_LOG.json"))
    );

    // 4. Test Swap Rollback on pre-existing target (has older DB + agent_tasks.json, WITHOUT new key or new artifacts!)
    const preTarget = fs.mkdtempSync(path.join(os.tmpdir(), "nextai-v24-dr-rollback-"));
    cleanups.push(() => {
      try { fs.rmSync(preTarget, { recursive: true, force: true }); } catch {}
    });
    const preStore = new RuntimeStore(preTarget);
    preStore.close();
    const preDbPath = path.join(preTarget, "00-BAO-CAO-CHU-TICH", "runtime_v2.sqlite");
    const preTasksPath = path.join(preTarget, DEPT_A_REL, "YEU-CAU", "agent_tasks.json");
    fs.mkdirSync(path.dirname(preTasksPath), { recursive: true });
    fs.writeFileSync(preTasksPath, JSON.stringify({ sentinel: "PRE_RESTORE_ORIGINAL" }), "utf-8");

    const preDbSha = crypto.createHash("sha256").update(fs.readFileSync(preDbPath)).digest("hex");
    const preTasksSha = crypto.createHash("sha256").update(fs.readFileSync(preTasksPath)).digest("hex");
    const newKeyPath = path.join(preTarget, "00-BAO-CAO-CHU-TICH", "RUNTIME_ATTESTATION.key");
    const newArt1Path = path.join(preTarget, art1.output_relative_path);
    assert.equal(fs.existsSync(newKeyPath), false, "Pre-existing target must not have RUNTIME_ATTESTATION.key before restore");
    assert.equal(fs.existsSync(newArt1Path), false, "Pre-existing target must not have art1 before restore");

    let swapThrew = false;
    try {
      execFileSync(
        process.execPath,
        [backupScript, "restore", drBundleDir, "--root", preTarget, "--allow-overwrite", "--fail-after-files", "3"],
        { cwd: portalRoot, encoding: "utf-8", stdio: "pipe" }
      );
    } catch (err: any) {
      swapThrew = true;
      const stderrText = String(err?.stderr || err?.message || "");
      assert.ok(stderrText.includes("rolled back cleanly"), `Expected clean rollback message, got: ${stderrText}`);
    }
    assert.equal(swapThrew, true, "Simulated swap failure must exit non-zero");

    assert.equal(
      crypto.createHash("sha256").update(fs.readFileSync(preDbPath)).digest("hex"),
      preDbSha,
      "Pre-existing runtime_v2.sqlite MUST be rolled back byte-for-byte!"
    );
    assert.equal(
      crypto.createHash("sha256").update(fs.readFileSync(preTasksPath)).digest("hex"),
      preTasksSha,
      "Pre-existing agent_tasks.json MUST be rolled back byte-for-byte!"
    );
    assert.equal(
      fs.existsSync(newKeyPath),
      false,
      "Finding #6: Newly introduced RUNTIME_ATTESTATION.key MUST be deleted on swap rollback!"
    );
    assert.equal(
      fs.existsSync(newArt1Path),
      false,
      "Finding #6: Newly introduced BUSINESS DATA/OUT artifact MUST be deleted on swap rollback!"
    );
    // HIGH-07: Clean rollback MUST NOT leave .restore-rollback-* dir containing plaintext key behind!
    const stateEntriesAfterRollback = fs.readdirSync(path.join(preTarget, "00-BAO-CAO-CHU-TICH"));
    assert.equal(
      stateEntriesAfterRollback.some((n) => n.startsWith(".restore-rollback-")),
      false,
      "HIGH-07: Clean rollback MUST remove .restore-rollback-* dir so plaintext RUNTIME_ATTESTATION.key never leaks!"
    );
  });

  test("V24-08 (Red-Team Closures CRIT-01, CRIT-02, CRIT-03, HIGH-04, MED-04): Idempotency owner isolation, live-lease 409, STALE_CATALOG inline bypass blocked, check_kind spoof 422, weak env key 503", async () => {
    const env = makeFixtureEnv("v24-08");
    cleanups.push(env.cleanup);
    const prevEnvKey = process.env.NEXTAI_RUNTIME_ATTESTATION_KEY;
    try {
      // 1. CRIT-01: Non-owner cannot release another in-flight request's IN_PROGRESS slot!
      const scope = `work:dept:${DEPT_A_ID}`;
      const key = "rt-crit01-owner-lock";
      const hashA = computeWorkRequestHash({ title: "Payload A" });
      const acq = env.store.reserveWorkIdempotency(scope, key, hashA, "owner-A", 30_000);
      assert.equal(acq.status, "ACQUIRED");
      assert.equal(env.store.releaseWorkIdempotencyIfEmpty(scope, key, "owner-B-non-owner"), false);
      assert.ok(env.store.getWorkIdempotency(scope, key), "Owner A's slot MUST remain intact after non-owner release attempt!");

      // 2. CRIT-02: Waiting on active unexpired lease MUST throw 409 IDEMPOTENCY_IN_PROGRESS (never fall through to RESUME!)
      await assert.rejects(
        () => waitForInProgressWorkIdempotency(env.store, scope, key, "owner-B-waiter", 180),
        (err: any) => err instanceof RuntimeApiError && err.httpStatus === 409 && err.code === "IDEMPOTENCY_IN_PROGRESS"
      );

      // Concurrent resume race on interrupted slot: EXACTLY ONE caller wins claimWorkIdempotencyResume!
      env.store.updateWorkIdempotencyPartial(scope, key, { task_id: "TASK-1", interrupted: true }, "owner-A");
      const claim1 = env.store.claimWorkIdempotencyResume(scope, key, "resumer-1", 30_000);
      const claim2 = env.store.claimWorkIdempotencyResume(scope, key, "resumer-2", 30_000);
      assert.equal(claim1.claimed, true);
      assert.equal(claim2.claimed, false, "CRIT-02: Second concurrent resumer MUST NOT claim already-claimed slot!");

      // 3. CRIT-03 & HIGH-04: STALE_CATALOG cannot be bypassed via inline checks without expected_artifact_catalog_sha256,
      //    rejected acceptance writes ZERO stray MANUAL receipts, AND MANUAL cannot spoof MACHINE check names!
      const deptTasks = JSON.parse(fs.readFileSync(env.deptATasksPath, "utf-8"));
      deptTasks.tasks.push({
        task_id: "TASK-RT-CRIT03",
        department_id: DEPT_A_ID,
        agent_id: "SPCN-AG-001",
        employee_code: EMP_A_ID,
        agent_display_name: "Bích Trâm",
        task_revision: 1,
        criteria_version: 1,
        required_checks: ["manual_review"],
        required_artifact_roles: ["primary_report"],
        status: "IN_PROGRESS",
        progress_pct: 0,
        title: "CRIT-03 STALE_CATALOG bypass test",
      });
      fs.writeFileSync(env.deptATasksPath, JSON.stringify(deptTasks, null, 2), "utf-8");

      const ws = createIsolatedWorkspace(env.store, {
        task_id: "TASK-RT-CRIT03",
        department_id: DEPT_A_ID,
        kind: "ARTIFACT_DIR",
      });
      const sub = env.coordinator.submitRun(env.principal, {
        task_id: "TASK-RT-CRIT03",
        task_revision: 1,
        runtime: "mock",
        department_id: DEPT_A_ID,
        employee_id: EMP_A_ID,
        workspace_id: ws.id,
        prompt: "CRIT-03 test",
        idempotency_key: "v24-08-crit03",
      });
      env.store.transitionRun(sub.run.id, { run_state: "STARTING", event_type: "DISPATCH_STARTED" });
      env.store.transitionRun(sub.run.id, { run_state: "RUNNING", event_type: "SESSION_RUNNING" });
      env.store.transitionRun(sub.run.id, {
        run_state: "SUCCEEDED",
        acceptance_state: "PENDING",
        event_type: "RUN_COMPLETED",
      });

      // HIGH-04: Attempting to record a MACHINE check name with check_kind="MANUAL" MUST throw 422 POLICY_BLOCKED!
      assert.throws(
        () =>
          recordCheckReceiptForRun(env.store, env.principal, sub.run.id, {
            check_name: "typecheck_pass",
            check_kind: "MANUAL",
            passed: true,
          }),
        (err: any) => err instanceof RuntimeApiError && err.httpStatus === 422 && err.code === "POLICY_BLOCKED"
      );

      // Export Artifact 1 + manual review PASS -> then add Artifact 2 (creating STALE_CATALOG)
      const f1 = path.join(ws.canonical_path, "c1.md");
      const f2 = path.join(ws.canonical_path, "c2.md");
      fs.writeFileSync(f1, "# Report A", "utf-8");
      fs.writeFileSync(f2, "# Report B (unreviewed)", "utf-8");
      exportAndValidateArtifact(env.store, sub.run.id, {
        source_file_path: f1,
        output_relative_path: "spcn/Crit03A_BichTram_PHONG-SPCN_02_12_2026.md",
        artifact_role: "primary_report",
      });
      recordCheckReceiptForRun(env.store, env.principal, sub.run.id, {
        check_name: "manual_review",
        check_kind: "MANUAL",
        passed: true,
      });
      exportAndValidateArtifact(env.store, sub.run.id, {
        source_file_path: f2,
        output_relative_path: "spcn/Crit03B_BichTram_PHONG-SPCN_02_12_2026.md",
        artifact_role: "supporting_evidence",
      });

      const receiptsBeforeBypass = env.store.listCheckReceiptsForRun(sub.run.id).length;
      // Exploit attempt 1: inline manual_review=true WITHOUT expected_artifact_catalog_sha256 -> MUST FAIL 409!
      assert.throws(
        () =>
          submitAcceptanceDecision(env.store, env.principal, sub.run.id, {
            decision: "PASSED",
            criteria_version: 1,
            checks: [{ name: "manual_review", passed: true }],
          }),
        (err: any) => err instanceof RuntimeApiError && err.httpStatus === 409 && err.code === "VERSION_CONFLICT"
      );
      assert.equal(env.store.listCheckReceiptsForRun(sub.run.id).length, receiptsBeforeBypass, "Rejected bypass MUST NOT write stray receipts!");

      // Exploit attempt 2: valid catalogSha BUT stale expected_run_version -> MUST FAIL 409 with ZERO stray receipts written!
      const catalog2 = computeArtifactCatalogSha256(env.store.listArtifactsForRun(sub.run.id));
      assert.throws(
        () =>
          submitAcceptanceDecision(env.store, env.principal, sub.run.id, {
            decision: "PASSED",
            criteria_version: 1,
            expected_artifact_catalog_sha256: catalog2,
            expected_run_version: 999,
            checks: [{ name: "manual_review", passed: true }],
          }),
        (err: any) => err instanceof RuntimeApiError && err.httpStatus === 409
      );
      assert.equal(env.store.listCheckReceiptsForRun(sub.run.id).length, receiptsBeforeBypass, "Version-conflict acceptance MUST rollback inline manual receipt!");

      // 4. MED-04: Weak non-empty NEXTAI_RUNTIME_ATTESTATION_KEY (< 32 chars) MUST fail closed 503 (never fall through to file!)
      process.env.NEXTAI_RUNTIME_ATTESTATION_KEY = "weak-env-key-16c";
      assert.throws(
        () => getRuntimeAttestationSecret(env.root),
        (err: any) => err instanceof RuntimeApiError && err.httpStatus === 503 && err.code === "ATTESTATION_KEY_UNAVAILABLE"
      );
      assert.equal(getAttestationKeyHealth(env.root).ready, false);
    } finally {
      if (prevEnvKey === undefined) delete process.env.NEXTAI_RUNTIME_ATTESTATION_KEY;
      else process.env.NEXTAI_RUNTIME_ATTESTATION_KEY = prevEnvKey;
    }
  });

  test("V24-09 (Red-Team Closures HIGH-05, HIGH-07): Pending cancel cannot resurrect to RUNNING on reconcile & clean-target DR swap failure leaves zero leftover stateDir", async () => {
    const env = makeFixtureEnv("v24-09");
    cleanups.push(env.cleanup);
    const portalRoot = path.resolve(__dirname, "..", "..");
    const backupScript = path.join(portalRoot, "scripts", "runtime-backup-restore.mjs");

    // 1. HIGH-05: A run in RECONCILING with a pending CANCEL_RUN command MUST forward cancel (NEVER resurrect to RUNNING!)
    let cancelForwarded = false;
    const mockAdapter: any = {
      backend: "mock",
      async capabilities() { return env.mock.capabilities("local-mock"); },
      async createSession(i: any) { return env.mock.createSession(i); },
      async findSessions(c: any) { return env.mock.findSessions(c); },
      async inspectSession(ref: any) {
        return { external_agent_id: ref.external_agent_id, host_id: ref.host_id, state: "RUNNING", observed_at: new Date().toISOString() };
      },
      async send(i: any) { return env.mock.send(i); },
      async cancel() {
        cancelForwarded = true;
        return { status: "CONFIRMED", observed_at: new Date().toISOString() };
      },
      async decidePermission(i: any) { return env.mock.decidePermission(i); },
      async readHistory(ref: any) { return env.mock.readHistory(ref); },
      async archive(i: any) { return env.mock.archive(i); },
    };
    const sub = env.coordinator.submitRun(env.principal, {
      task_id: "TASK-AC06",
      task_revision: 1,
      runtime: "mock",
      department_id: DEPT_A_ID,
      employee_id: EMP_A_ID,
      prompt: "No-resurrection reconcile test",
      idempotency_key: "v24-09-no-resurrect",
    });
    const ses = env.store.upsertSession({
      host_id: "local-mock",
      external_agent_id: "mock-nores-1",
      department_id: DEPT_A_ID,
      employee_id: EMP_A_ID,
      provider: "mock",
      model: "mock",
    });
    env.store.transitionRun(sub.run.id, { run_state: "STARTING", session_id: ses.id, event_type: "DISPATCH_STARTED" });
    env.store.transitionRun(sub.run.id, { run_state: "RUNNING", event_type: "SESSION_RUNNING" });
    env.store.transitionRun(sub.run.id, { run_state: "RECONCILING", event_type: "NEEDS_RECONCILE" });
    env.store.createCommand({
      company_id: env.principal.company_id,
      actor_id: env.principal.actor_id,
      operation: "CANCEL_RUN",
      idempotency_key: "v24-09-pending-cancel-cmd",
      request_hash: "h-v24-09",
      payload_json: { reason: "Pending cancel test" },
      run_id: sub.run.id,
      dispatch_state: "WAITING_EXTERNAL",
    });

    const rec = await reconcileRunWithBackend({ store: env.store, adapter: mockAdapter, runId: sub.run.id });
    assert.equal(cancelForwarded, true, "HIGH-05: Must forward pending cancel instead of resurrecting RUNNING!");
    assert.equal(rec.run?.run_state, "CANCELLED");

    // 2. HIGH-07: Full DR bundle includes company.config.json & department.manifest.json, AND failed clean-target restore removes empty stateDir!
    getRuntimeAttestationSecret(env.root);
    const snapDir = path.join(env.root, "dr-v24-09");
    const bk = JSON.parse(
      execFileSync(process.execPath, [backupScript, "backup", snapDir, "--root", env.root, "--scope", "full"], {
        cwd: portalRoot,
        encoding: "utf-8",
      })
    );
    assert.ok(bk.business_files.includes("00-HE-THONG-THONG-TIN-CHUNG/01-DINH-HUONG-TAM-NHIN/company.config.json"));
    assert.ok(bk.business_files.some((p: string) => p.endsWith("department.manifest.json")));

    const emptyTarget = fs.mkdtempSync(path.join(os.tmpdir(), "nextai-v24-09-empty-"));
    cleanups.push(() => {
      try { fs.rmSync(emptyTarget, { recursive: true, force: true }); } catch {}
    });
    assert.throws(() =>
      execFileSync(process.execPath, [backupScript, "restore", snapDir, "--root", emptyTarget, "--fail-after-files", "2"], {
        cwd: portalRoot,
        stdio: "pipe",
      })
    );
    assert.deepEqual(
      fs.readdirSync(emptyTarget),
      [],
      "HIGH-07: Failed restore onto clean target MUST leave ZERO leftover files or empty 00-BAO-CAO-CHU-TICH dir!"
    );
  });

  test("V24-10 (Red-Team Round-2 Closures R2-HIGH-01 & R2-HIGH-03): record_version vs task_revision separation, conflict releases obsolete claim, and retry still writes HR & 6-item ledgers", async () => {
    const env = makeFixtureEnv("v24-10");
    cleanups.push(env.cleanup);
    const origRoot = process.env.NEXTAI_GROUP_ROOT;
    process.env.NEXTAI_GROUP_ROOT = env.root;

    try {
      // Seed two managed_v2 tasks in Dept A
      const deptDoc = JSON.parse(fs.readFileSync(env.deptATasksPath, "utf-8"));
      deptDoc.tasks.push(
        {
          task_id: "TASK-R2-STATUS",
          department_id: DEPT_A_ID,
          agent_id: "SPCN-AG-001",
          employee_code: EMP_A_ID,
          agent_display_name: "Bích Trâm",
          execution_engine: "managed_v2",
          task_revision: 1,
          record_version: 1,
          criteria_version: 1,
          required_checks: ["manual_review"],
          required_artifact_roles: ["primary_report"],
          status: "IN_PROGRESS",
          progress_pct: 10,
          title: "Routine status update must NOT break rev 1 acceptance",
        },
        {
          task_id: "TASK-R2-CONFLICT",
          department_id: DEPT_A_ID,
          agent_id: "SPCN-AG-001",
          employee_code: EMP_A_ID,
          agent_display_name: "Bích Trâm",
          execution_engine: "managed_v2",
          task_revision: 1,
          record_version: 1,
          criteria_version: 1,
          required_checks: ["manual_review"],
          required_artifact_roles: ["primary_report"],
          status: "IN_PROGRESS",
          progress_pct: 10,
          title: "Spec change conflict must release obsolete claim",
        }
      );
      fs.writeFileSync(env.deptATasksPath, JSON.stringify(deptDoc, null, 2), "utf-8");

      // Part 1 (R2-HIGH-01a): Routine UPDATE_STATUS bumps record_version (rejects stale expected_record_version with 409)
      // WITHOUT bumping semantic task_revision -> active rev 1 run STILL projects COMPLETED cleanly!
      const ws1 = createIsolatedWorkspace(env.store, {
        task_id: "TASK-R2-STATUS",
        department_id: DEPT_A_ID,
        kind: "ARTIFACT_DIR",
      });
      const sub1 = env.coordinator.submitRun(env.principal, {
        task_id: "TASK-R2-STATUS",
        task_revision: 1,
        runtime: "mock",
        department_id: DEPT_A_ID,
        employee_id: EMP_A_ID,
        workspace_id: ws1.id,
        prompt: "Routine update test",
        idempotency_key: "v24-10-status-1",
      });
      env.store.transitionRun(sub1.run.id, { run_state: "STARTING", event_type: "DISPATCH_STARTED" });
      env.store.transitionRun(sub1.run.id, { run_state: "RUNNING", event_type: "SESSION_RUNNING" });

      const upd1 = await updateAgentTaskAction("TASK-R2-STATUS", {
        action_mode: "UPDATE_STATUS",
        progress_pct: 60,
        status: "DELAYED",
        expected_record_version: 1,
      });
      assert.equal(upd1.task.task_revision, 1, "Routine UPDATE_STATUS MUST NOT bump semantic task_revision!");
      assert.equal(upd1.task.record_version, 2, "Routine UPDATE_STATUS MUST bump record_version!");

      // Stale expected_record_version=1 MUST reject with 409 VERSION_CONFLICT!
      await assert.rejects(
        () =>
          updateAgentTaskAction("TASK-R2-STATUS", {
            action_mode: "UPDATE_STATUS",
            progress_pct: 75,
            expected_record_version: 1,
          }),
        (err: any) => err instanceof RuntimeApiError && err.httpStatus === 409 && err.code === "VERSION_CONFLICT"
      );

      env.store.transitionRun(sub1.run.id, {
        run_state: "SUCCEEDED",
        acceptance_state: "PENDING",
        event_type: "RUN_COMPLETED",
      });
      const f1 = path.join(ws1.canonical_path, "r2-status.md");
      fs.writeFileSync(f1, "# Report R2-HIGH-01\nRoutine status update preserved acceptance.", "utf-8");
      exportAndValidateArtifact(env.store, sub1.run.id, {
        source_file_path: f1,
        output_relative_path: "spcn/R2Status_BichTram_PHONG-SPCN_02_12_2026.md",
        artifact_role: "primary_report",
      });
      const cat1 = computeArtifactCatalogSha256(env.store.listArtifactsForRun(sub1.run.id));
      const acc1 = submitAcceptanceDecision(env.store, env.principal, sub1.run.id, {
        decision: "PASSED",
        criteria_version: 1,
        expected_artifact_catalog_sha256: cat1,
        checks: [{ name: "manual_review", passed: true }],
      });
      assert.equal(acc1.receipt.decision, "PASSED");
      const statusTaskAfter = JSON.parse(fs.readFileSync(env.deptATasksPath, "utf-8")).tasks.find(
        (t: any) => t.task_id === "TASK-R2-STATUS"
      );
      assert.equal(statusTaskAfter.status, "COMPLETED", "rev 1 run MUST project COMPLETED after routine UPDATE_STATUS!");
      assert.equal(env.store.getTaskClaim("TASK-R2-STATUS"), null, "Claim MUST be released after projection!");

      // Part 2 (R2-HIGH-01b): Genuine spec edit bumps task_revision -> 2 -> rev 1 outbox hits CONFLICT
      // AND MUST release obsolete runtime_claims so a rev 2 run can be submitted without deadlock!
      const ws2 = createIsolatedWorkspace(env.store, {
        task_id: "TASK-R2-CONFLICT",
        department_id: DEPT_A_ID,
        kind: "ARTIFACT_DIR",
      });
      const sub2 = env.coordinator.submitRun(env.principal, {
        task_id: "TASK-R2-CONFLICT",
        task_revision: 1,
        runtime: "mock",
        department_id: DEPT_A_ID,
        employee_id: EMP_A_ID,
        workspace_id: ws2.id,
        prompt: "Conflict claim release test",
        idempotency_key: "v24-10-conflict-1",
      });
      env.store.transitionRun(sub2.run.id, { run_state: "STARTING", event_type: "DISPATCH_STARTED" });
      env.store.transitionRun(sub2.run.id, { run_state: "RUNNING", event_type: "SESSION_RUNNING" });
      env.store.transitionRun(sub2.run.id, {
        run_state: "SUCCEEDED",
        acceptance_state: "PENDING",
        event_type: "RUN_COMPLETED",
      });
      const f2 = path.join(ws2.canonical_path, "r2-conflict.md");
      fs.writeFileSync(f2, "# Report rev 1 before spec change", "utf-8");
      exportAndValidateArtifact(env.store, sub2.run.id, {
        source_file_path: f2,
        output_relative_path: "spcn/R2Conflict_BichTram_PHONG-SPCN_02_12_2026.md",
        artifact_role: "primary_report",
      });
      // Spec edit bumps task_revision from 1 -> 2 while rev 1 run still holds runtime_claims
      const edited = await updateAgentTaskAction("TASK-R2-CONFLICT", {
        action_mode: "EDIT_DETAILS",
        title: "Updated spec requiring rev 2",
        expected_revision: 1,
      });
      assert.equal(edited.task.task_revision, 2);

      // Enqueue a stale rev 1 outbox event directly and drain -> MUST mark CONFLICT AND release runtime_claims!
      env.store.enqueueOutbox({
        aggregate_id: "TASK-R2-CONFLICT",
        aggregate_version: 1,
        target: "AGENT_TASK_PROJECTION",
        payload: {
          task_id: "TASK-R2-CONFLICT",
          task_revision: 1,
          department_id: DEPT_A_ID,
          run_id: sub2.run.id,
          attempt_no: 1,
          acceptance_id: "acc-r2-stale",
          actor: env.principal.actor_id,
          decision: "PASSED",
        },
      });
      const drainConflict = drainRuntimeOutbox(env.store);
      assert.equal(drainConflict.failed, 1);
      assert.equal(env.store.getTaskClaim("TASK-R2-CONFLICT"), null, "R2-HIGH-01: Terminal CONFLICT MUST release obsolete runtime_claims!");

      // Submitting a fresh rev 2 run MUST now succeed immediately (no permanent CLAIM_CONFLICT deadlock)!
      const subRev2 = env.coordinator.submitRun(env.principal, {
        task_id: "TASK-R2-CONFLICT",
        task_revision: 2,
        runtime: "mock",
        department_id: DEPT_A_ID,
        employee_id: EMP_A_ID,
        workspace_id: ws2.id,
        prompt: "Rev 2 run after conflict",
        idempotency_key: "v24-10-conflict-rev2",
      });
      assert.equal(subRev2.run.task_revision, 2);

      // Part 3 (R2-HIGH-03): Retry where agent_tasks.json ALREADY has operation_id in root applied_operations
      // MUST STILL write HR ACTION_ACTIVITY_LOG.json and ALL 4 compliance ledger files independently!
      const retryOpId = env.store.enqueueOutbox({
        aggregate_id: "TASK-R2-STATUS",
        aggregate_version: 2,
        target: "AGENT_TASK_PROJECTION",
        payload: {
          task_id: "TASK-R2-STATUS",
          task_revision: 1,
          department_id: DEPT_A_ID,
          run_id: sub1.run.id,
          attempt_no: 1,
          acceptance_id: "acc-r2-high03-retry",
          actor: env.principal.actor_id,
          decision: "PASSED",
        },
      });
      const curTasks = JSON.parse(fs.readFileSync(env.deptATasksPath, "utf-8"));
      curTasks.applied_operations = [...(Array.isArray(curTasks.applied_operations) ? curTasks.applied_operations : []), retryOpId];
      fs.writeFileSync(env.deptATasksPath, JSON.stringify(curTasks, null, 2), "utf-8");

      const drainRetry = drainRuntimeOutbox(env.store);
      assert.equal(drainRetry.skipped_already_applied, 1, "ALREADY_APPLIED retry MUST complete cleanly without error!");
      assert.equal(drainRetry.failed, 0);

      const hrLogPath = path.join(env.root, "TỔNG GIÁM ĐỐC (CEO)", "PHÒNG NHÂN SỰ", "BAO-CAO", "ACTION_ACTIVITY_LOG.json");
      const hrData = JSON.parse(fs.readFileSync(hrLogPath, "utf-8"));
      assert.ok(
        Array.isArray(hrData.logs) && hrData.logs.some((r: any) => r.operation_id === retryOpId),
        "R2-HIGH-03: ALREADY_APPLIED retry MUST still write missing HR ACTION_ACTIVITY_LOG entry!"
      );
      const memDir = path.join(env.root, "00-HE-THONG-THONG-TIN-CHUNG", "06-KY-UC-VA-KINH-NGHIEM");
      for (const fname of ["TASK_EXECUTION_LOGS.jsonl", "CORPORATE_MEMORY.jsonl", "LESSONS_LEARNED.json"]) {
        const txt = fs.readFileSync(path.join(memDir, fname), "utf-8");
        assert.ok(txt.includes(retryOpId), `R2-HIGH-03: ALREADY_APPLIED retry MUST still write missing ${fname} entry!`);
      }
      const deptPostLog = path.join(env.root, DEPT_A_REL, "BAO-CAO", "POST_TASK_LOGS.jsonl");
      assert.ok(
        fs.readFileSync(deptPostLog, "utf-8").includes(retryOpId),
        "R2-HIGH-03: ALREADY_APPLIED retry MUST still write missing department POST_TASK_LOGS.jsonl entry!"
      );
    } finally {
      if (origRoot === undefined) delete process.env.NEXTAI_GROUP_ROOT;
      else process.env.NEXTAI_GROUP_ROOT = origRoot;
    }
  });

  test("V24-11: Hourly Multi-Network Ads Watchdog (Meta/Google/TikTok/Zalo) loss classifier, RnD routing & honest ERR-003 NEEDS_TOKEN behavior", async () => {
    // 1. Pure classifier covers CRITICAL_PAUSE (burn 0 orders + low ROAS), WARN_ADJUST (high msg cost), RND_OPTIMIZE (cheap msg 0 orders), SCALE_UP
    const alerts = evaluateAdsLossAndAdjustmentAlerts(
      [
        {
          network: "meta",
          network_label: "Facebook / Meta Ads",
          level: "ADSET",
          account_id: "act_1",
          campaign_id: "c1",
          campaign_name: "Camp Meta Burn",
          adset_id: "as1",
          adset_name: "Adset Burn 0 Don",
          spend_vnd: 520_000,
          impressions: 12000,
          clicks: 240,
          ctr_pct: 2.0,
          messages: 18,
          cost_per_msg_vnd: 28889,
          orders: 0,
          revenue_vnd: 0,
          roas: 0,
        },
        {
          network: "google",
          network_label: "Google Ads",
          level: "ADSET",
          account_id: "123",
          campaign_id: "g1",
          campaign_name: "Google Search Lo",
          adset_id: "ag1",
          adset_name: "AdGroup ROAS 1.1x",
          spend_vnd: 800_000,
          impressions: 9000,
          clicks: 310,
          ctr_pct: 3.44,
          messages: 0,
          cost_per_msg_vnd: 0,
          orders: 2,
          revenue_vnd: 900_000,
          roas: 1.13,
        },
        {
          network: "tiktok",
          network_label: "TikTok Ads",
          level: "ADSET",
          account_id: "tt1",
          campaign_id: "t1",
          campaign_name: "TikTok Expensive Msg",
          adset_id: "ta1",
          adset_name: "AdGroup Msg 30k",
          spend_vnd: 300_000,
          impressions: 8000,
          clicks: 120,
          ctr_pct: 1.5,
          messages: 10,
          cost_per_msg_vnd: 30_000,
          orders: 0,
          revenue_vnd: 0,
          roas: 0,
        },
        {
          network: "zalo",
          network_label: "Zalo Ads",
          level: "CAMPAIGN",
          account_id: "z1",
          campaign_id: "z1",
          campaign_name: "Zalo Cheap Msg 0 Don",
          spend_vnd: 220_000,
          impressions: 15000,
          clicks: 350,
          ctr_pct: 2.33,
          messages: 25,
          cost_per_msg_vnd: 8_800,
          orders: 0,
          revenue_vnd: 0,
          roas: 0,
        },
        {
          network: "meta",
          network_label: "Facebook / Meta Ads",
          level: "CAMPAIGN",
          account_id: "act_1",
          campaign_id: "c_win",
          campaign_name: "Camp Scale Winner",
          spend_vnd: 500_000,
          impressions: 18000,
          clicks: 450,
          ctr_pct: 2.5,
          messages: 60,
          cost_per_msg_vnd: 8_333,
          orders: 5,
          revenue_vnd: 2_200_000,
          roas: 4.4,
        },
      ],
      DEFAULT_HOURLY_THRESHOLDS,
      "WDH-TEST-01",
      "2026-12-02 22:00:00"
    );

    assert.equal(alerts.length, 5);
    assert.equal(alerts.filter((a) => a.severity === "CRITICAL_PAUSE").length, 2, "Must detect 2 CRITICAL_PAUSE alerts (Meta burn + Google low ROAS)");
    assert.equal(alerts.filter((a) => a.severity === "WARN_ADJUST").length, 1, "Must detect 1 WARN_ADJUST alert (TikTok expensive msg)");
    const rndAlert = alerts.find((a) => a.severity === "RND_OPTIMIZE");
    assert.ok(rndAlert, "Must detect 1 RND_OPTIMIZE alert for Zalo cheap msg 0 orders");
    assert.equal(rndAlert.assigned_team, "Nhóm Nghiên Cứu & Tìm Kiếm (RnD)");
    assert.equal(alerts.filter((a) => a.severity === "SCALE_UP").length, 1, "Must detect 1 SCALE_UP alert (ROAS 4.4x)");

    // 2. End-to-end hourly cycle on isolated fixture with zero tokens -> ERR-003 honest NEEDS_TOKEN (0 fake spend) & hard-named MD file
    const env = makeFixtureEnv("v24-11-watchdog");
    cleanups.push(env.cleanup);
    const origRoot = process.env.NEXTAI_GROUP_ROOT;
    const savedTokens: Record<string, string | undefined> = {};
    const tokenKeys = [
      "META_ADS_ACCESS_TOKEN",
      "META_ACCESS_TOKEN",
      "FACEBOOK_PAGE_ACCESS_TOKEN",
      "META_AD_ACCOUNT_ID",
      "META_AD_ACCOUNT_IDS",
      "GOOGLE_ADS_DEVELOPER_TOKEN",
      "GOOGLE_ADS_ACCESS_TOKEN",
      "GOOGLE_ADS_CUSTOMER_ID",
      "TIKTOK_ADS_ACCESS_TOKEN",
      "TIKTOK_ADVERTISER_ID",
      "ZALO_ADS_ACCESS_TOKEN",
      "ZALO_ADS_ACCOUNT_ID",
    ];
    for (const k of tokenKeys) {
      savedTokens[k] = process.env[k];
      delete process.env[k];
    }
    process.env.NEXTAI_GROUP_ROOT = env.root;
    try {
      const hRun = await runHourlyAdsWatchdogCycle({
        triggeredBy: "TEST_HOURLY_WAKEUP",
        forceWriteReport: true,
      });
      assert.equal(hRun.networks.length, 4, "Must probe all 4 Ads Networks (Meta, Google, TikTok, Zalo)");
      assert.deepEqual(
        hRun.networks.map((n) => n.network),
        ["meta", "google", "tiktok", "zalo"]
      );
      assert.ok(
        hRun.networks.every((n) => n.status === "NEEDS_TOKEN" && n.spend_vnd === 0 && n.orders === 0),
        "ERR-003: Unconfigured networks MUST report NEEDS_TOKEN with 0 fabricated spend/orders!"
      );
      assert.ok(hRun.report_filename && hRun.report_relative_path);
      assert.match(
        hRun.report_filename,
        /^[A-Za-z0-9-]+_[A-Za-z0-9-]+_PHONG-MKT_(0[1-9]|[12][0-9]|3[01])_(0[1-9]|1[0-2])_[0-9]{4}\.md$/,
        `Hourly report filename MUST comply with corporate hard naming rule: ${hRun.report_filename}`
      );
      assert.ok(fs.existsSync(path.join(env.root, hRun.report_relative_path)));
    } finally {
      for (const k of tokenKeys) {
        if (savedTokens[k] === undefined) delete process.env[k];
        else process.env[k] = savedTokens[k];
      }
      if (origRoot === undefined) delete process.env.NEXTAI_GROUP_ROOT;
      else process.env.NEXTAI_GROUP_ROOT = origRoot;
    }
  });

  test("V25-01 (Watchdog P1 #1/#2/#3 + P2 #4 at /api/watchdog): No POS/Google revenue double-count, single-hierarchy loss spend, 1/4 & 4/4 503 outage preserves alerts & never claims safe, unique same-hour reports", async () => {
    const env = makeFixtureEnv("v25-01-watchdog-api");
    cleanups.push(env.cleanup);
    const portalRoot = path.resolve(__dirname, "..", "..");
    const { NextRequest } = require(path.join(portalRoot, "node_modules", "next", "server"));
    const watchdogRoute = loadRouteInProcess("app/api/watchdog/route.ts");

    // Controlled mock HTTP server standing in for Meta Graph, Google Ads, TikTok Ads, Zalo Ads, and Pancake POS
    let mode: "NORMAL" | "OUTAGE_1_OF_4_META" | "OUTAGE_4_OF_4" = "NORMAL";
    const mockServer = http.createServer((req, res) => {
      const url = req.url || "/";
      res.setHeader("Content-Type", "application/json");

      // Pancake POS
      if (url.startsWith("/pancake/")) {
        res.statusCode = 200;
        res.end(
          JSON.stringify({
            total_pages: 1,
            data: [
              // Same 300k Google order also present in store POS with NO Meta ad_id!
              {
                id: "ORD-GOOGLE-001",
                status: 3,
                total_price: 300_000,
                ad_id: "",
                order_sources_name: "Google Ads",
                items: [{ id: "sku-1", quantity: 1 }],
              },
            ],
          })
        );
        return;
      }

      // Meta Graph API
      if (url.startsWith("/meta/")) {
        if (mode === "OUTAGE_1_OF_4_META" || mode === "OUTAGE_4_OF_4") {
          res.statusCode = 503;
          res.end(JSON.stringify({ error: { message: "Meta upstream 503 outage" } }));
          return;
        }
        res.statusCode = 200;
        if (url.includes("level=account")) {
          res.end(JSON.stringify({ data: [{ spend: "500000", impressions: "12000", clicks: "240", actions: [], action_values: [] }] }));
        } else if (url.includes("level=campaign")) {
          res.end(
            JSON.stringify({
              data: [{ campaign_id: "cmp-m1", campaign_name: "Meta Camp Burning", spend: "500000", impressions: "12000", clicks: "240", actions: [], action_values: [] }],
            })
          );
        } else if (url.includes("level=adset")) {
          res.end(
            JSON.stringify({
              data: [
                {
                  campaign_id: "cmp-m1",
                  campaign_name: "Meta Camp Burning",
                  adset_id: "ads-m1",
                  adset_name: "Meta Adset Child Burning",
                  spend: "500000",
                  impressions: "12000",
                  clicks: "240",
                  actions: [],
                  action_values: [],
                },
              ],
            })
          );
        } else {
          // level=ad
          res.end(JSON.stringify({ data: [{ ad_id: "ad-meta-99", campaign_id: "cmp-m1", campaign_name: "Meta Camp Burning", adset_id: "ads-m1", spend: "500000" }] }));
        }
        return;
      }

      // Google Ads API
      if (url.startsWith("/google/")) {
        if (mode === "OUTAGE_4_OF_4") {
          res.statusCode = 503;
          res.end(JSON.stringify({ error: "Google 503" }));
          return;
        }
        res.statusCode = 200;
        res.end(
          JSON.stringify([
            {
              results: [
                {
                  campaign: { id: "g-c1", name: "Google Search Core" },
                  adGroup: { id: "g-ag1", name: "Google AG Exact" },
                  metrics: { costMicros: String(100_000 * 1_000_000), impressions: "2000", clicks: "80", conversions: "1", conversionsValue: "300000" },
                },
              ],
            },
          ])
        );
        return;
      }

      // TikTok Ads API
      if (url.startsWith("/tiktok/")) {
        if (mode === "OUTAGE_4_OF_4") {
          res.statusCode = 503;
          res.end(JSON.stringify({ error: "TikTok 503" }));
          return;
        }
        res.statusCode = 200;
        res.end(JSON.stringify({ code: 0, data: { list: [] } }));
        return;
      }

      // Zalo Ads API
      if (url.startsWith("/zalo/")) {
        if (mode === "OUTAGE_4_OF_4") {
          res.statusCode = 503;
          res.end(JSON.stringify({ error: "Zalo 503" }));
          return;
        }
        res.statusCode = 200;
        res.end(JSON.stringify({ error: 0, data: { campaigns: [] } }));
        return;
      }

      res.statusCode = 404;
      res.end("{}");
    });

    await new Promise<void>((resolve) => mockServer.listen(0, "127.0.0.1", () => resolve()));
    const port = (mockServer.address() as any).port;
    const base = `http://127.0.0.1:${port}`;

    const envPatch: Record<string, string> = {
      NEXTAI_GROUP_ROOT: env.root,
      META_GRAPH_API_URL: `${base}/meta`,
      META_ADS_ACCESS_TOKEN: "tok-meta-test",
      META_AD_ACCOUNT_ID: "act_1001",
      GOOGLE_ADS_API_URL: `${base}/google`,
      GOOGLE_ADS_DEVELOPER_TOKEN: "dev-g",
      GOOGLE_ADS_ACCESS_TOKEN: "tok-g",
      GOOGLE_ADS_CUSTOMER_ID: "1234567890",
      TIKTOK_ADS_API_URL: `${base}/tiktok`,
      TIKTOK_ADS_ACCESS_TOKEN: "tok-tt",
      TIKTOK_ADVERTISER_ID: "adv-tt-1",
      ZALO_ADS_API_URL: `${base}/zalo`,
      ZALO_ADS_ACCESS_TOKEN: "tok-zl",
      ZALO_ADS_ACCOUNT_ID: "acc-zl-1",
      PANCAKE_API_URL: `${base}/pancake`,
      PANCAKE_SHOP_ID: "shop-1",
      PANCAKE_API_TOKEN: "tok-pk",
    };
    const savedEnv: Record<string, string | undefined> = {};
    for (const [k, v] of Object.entries(envPatch)) {
      savedEnv[k] = process.env[k];
      process.env[k] = v;
    }

    try {
      // 1. NORMAL run -> exact BGS revenue/order dedup (1 order, 300k, ROAS 0.5) & single-level loss spend (500k, NOT 1M!)
      const res1 = await watchdogRoute.POST(
        new NextRequest("http://127.0.0.1/api/watchdog", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ action: "RUN_HOURLY_NOW", force_write_report: true }),
        })
      );
      assert.equal(res1.status, 200);
      const j1 = await res1.json();
      assert.equal(j1.ok, true);
      const r1 = j1.hourly_run;

      assert.equal(r1.totals.spend_vnd, 600_000, "Total spend MUST be 500k Meta + 100k Google = 600k");
      assert.equal(r1.totals.orders, 1, "BGS P1 #1: Google order in POS MUST NOT be double-counted to Meta (expected 1, not 2)");
      assert.equal(r1.totals.revenue_vnd, 300_000, "BGS P1 #1: Revenue MUST be 300k (not 600k)");
      assert.equal(r1.totals.roas, 0.5, "BGS P1 #1: ROAS MUST be 0.5x (not 1.0x)");
      assert.equal(r1.pos_store_summary.confirmed_orders, 1, "Store POS summary displayed separately");
      assert.equal(r1.pos_store_summary.meta_attributed_orders, 0, "Unattributed POS order MUST NOT attribute to Meta");
      assert.equal(r1.alerts_summary.critical_pause, 2, "Keep both CAMPAIGN and ADSET alerts visible");
      assert.equal(r1.alerts_summary.total_loss_spend_vnd, 500_000, "BGS P1 #2: Deduplicated loss spend MUST equal 500k (not 1,000k!)");
      assert.equal(r1.data_coverage.status, "COMPLETE");
      assert.equal(r1.data_coverage.connected_networks, 4);
      assert.ok(r1.data_coverage.last_success_by_network.meta, "Meta last_success_at MUST be recorded");

      // 2a. 1/4 outage (Meta returns 503 while Google/TikTok/Zalo stay 200) -> MUST preserve 2 OPEN Meta alerts & NEVER claim safe!
      mode = "OUTAGE_1_OF_4_META";
      const res2a = await watchdogRoute.POST(
        new NextRequest("http://127.0.0.1/api/watchdog", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ action: "RUN_HOURLY_NOW", force_write_report: true }),
        })
      );
      assert.equal(res2a.status, 200);
      const j2a = await res2a.json();
      const r2a = j2a.hourly_run;
      assert.equal(r2a.data_coverage.status, "PARTIAL_DEGRADED");
      assert.equal(r2a.data_coverage.connected_networks, 3);
      assert.equal(r2a.data_coverage.error_networks, 1);
      assert.equal(r2a.data_coverage.safe_to_evaluate_all, false);
      const metaNet2a = r2a.networks.find((n: any) => n.network === "meta");
      assert.equal(metaNet2a.status, "API_ERROR");
      assert.equal(metaNet2a.last_success_at, r1.data_coverage.last_success_by_network.meta, "Must show previous last_success_at");
      assert.equal(j2a.data.hourly.active_alerts.length, 2, "1/4 outage MUST preserve Meta's 2 open alerts for reconciliation");
      assert.ok(j2a.data.hourly.active_alerts.every((a: any) => a.stale_due_to_api_error === true && a.pending_reconciliation === true));
      assert.ok(!r2a.adjustment_plan.join(" ").includes("trong ngưỡng an toàn"), "1/4 outage MUST NEVER report 'trong ngưỡng an toàn'");

      // 2b. 4/4 outage (ALL 4 APIs return 503) -> MUST preserve 2 OPEN alerts, show coverage 0/4 & NEVER claim safe!
      mode = "OUTAGE_4_OF_4";
      const res2b = await watchdogRoute.POST(
        new NextRequest("http://127.0.0.1/api/watchdog", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ action: "RUN_HOURLY_NOW", force_write_report: true }),
        })
      );
      assert.equal(res2b.status, 200);
      const j2b = await res2b.json();
      const r2b = j2b.hourly_run;
      assert.equal(r2b.data_coverage.status, "NO_DATA_OUTAGE");
      assert.equal(r2b.data_coverage.connected_networks, 0);
      assert.equal(r2b.data_coverage.error_networks, 4);
      assert.equal(r2b.data_coverage.safe_to_evaluate_all, false);
      assert.equal(j2b.data.hourly.active_alerts.length, 2, "BGS P1 #3: 4/4 API_ERROR MUST NOT wipe open alerts to 0!");
      assert.equal(r2b.alerts_summary.carried_over_pending_reconciliation, 2);
      assert.ok(!r2b.adjustment_plan.join(" ").includes("trong ngưỡng an toàn"), "BGS P1 #3: 4/4 outage MUST NEVER say 'trong ngưỡng an toàn'!");
      assert.ok(r2b.adjustment_plan.join(" ").includes("MẤT DỮ LIỆU API"), "Must explicitly report API outage!");

      // 3. BGS P2 #4: Multiple runs within the SAME hour MUST produce distinct report files and keep both readable!
      assert.notEqual(r1.report_relative_path, r2a.report_relative_path, "Same-hour runs MUST have unique report paths");
      assert.notEqual(r2a.report_relative_path, r2b.report_relative_path);
      const md1 = fs.readFileSync(path.join(env.root, r1.report_relative_path), "utf-8");
      const md2b = fs.readFileSync(path.join(env.root, r2b.report_relative_path), "utf-8");
      assert.ok(md1.includes(r1.run_id) && !md1.includes(r2b.run_id), "First same-hour report MUST NOT be overwritten!");
      assert.ok(md2b.includes(r2b.run_id) && !md2b.includes(r1.run_id), "Later same-hour report has its own distinct content!");
      assert.match(r1.report_filename, HARD_FILENAME_REGEX);
      assert.match(r2b.report_filename, HARD_FILENAME_REGEX);

      // Pure unit check on computeDeduplicatedLossSpendVnd (campaign + adset vs adset-only)
      assert.equal(computeDeduplicatedLossSpendVnd(r1.alerts), 500_000);
    } finally {
      await new Promise<void>((resolve) => mockServer.close(() => resolve()));
      for (const [k, v] of Object.entries(savedEnv)) {
        if (v === undefined) delete process.env[k];
        else process.env[k] = v;
      }
    }
  });

  test("V25-02 (Runtime P1 #5 — Verifier): Runs ALL product tests alongside runtime-unit.test.mjs, blocks acceptance on failing invoice.test.mjs, strips secrets from child env, and re-verifies on tree change", async () => {
    const env = makeFixtureEnv("v25-02-verifier-all-tests");
    cleanups.push(env.cleanup);
    const portalRoot = path.resolve(__dirname, "..", "..");
    const verifierScript = path.join(portalRoot, "scripts", "runtime-verifier.mjs");

    // Create a realistic product workspace with BOTH passing runtime-unit.test.mjs AND failing invoice.test.mjs
    const productDir = path.join(env.root, "product-app");
    fs.mkdirSync(path.join(productDir, "tests"), { recursive: true });
    fs.writeFileSync(
      path.join(productDir, "index.mjs"),
      "export function calcTotal(a, b) { return a + b; }\n",
      "utf-8"
    );
    fs.writeFileSync(
      path.join(productDir, "tests", "runtime-unit.test.mjs"),
      `import test from "node:test";\nimport assert from "node:assert/strict";\ntest("runtime smoke", () => { assert.equal(1 + 1, 2); });\n`,
      "utf-8"
    );
    fs.writeFileSync(
      path.join(productDir, "tests", "invoice.test.mjs"),
      `import test from "node:test";\nimport assert from "node:assert/strict";\nimport { calcTotal } from "../index.mjs";\ntest("invoice check & no secret leak", () => {\n  assert.equal(process.env.NEXTAI_RUNTIME_ATTESTATION_KEY, undefined, "Secret key MUST NOT leak into child test env!");\n  assert.equal(calcTotal(100, 50), 999, "Intentional invoice business bug");\n});\n`,
      "utf-8"
    );

    // Ensure attestation key exists & pass a secret env var to verify child sanitization!
    const secretVal = crypto.randomBytes(32).toString("hex");
    const origKeyEnv = process.env.NEXTAI_RUNTIME_ATTESTATION_KEY;
    process.env.NEXTAI_RUNTIME_ATTESTATION_KEY = secretVal;

    try {
      // Register TASK-INVOICE-BUG in department YEU-CAU/agent_tasks.json (business task ownership)
      const deptStore = JSON.parse(fs.readFileSync(env.deptATasksPath, "utf-8"));
      deptStore.tasks.unshift({
        task_id: "TASK-INVOICE-BUG",
        department_id: DEPT_A_ID,
        agent_id: EMP_A_ID,
        employee_code: "NV-AI-001",
        agent_display_name: "Bích Trâm",
        title: "Fix invoice calculation code",
        status: "IN_PROGRESS",
        task_revision: 1,
        record_version: 1,
        criteria_version: 1,
        required_checks: ["typecheck_pass", "unit_tests_pass"],
        required_artifact_roles: ["primary_report", "verification_log"],
      });
      fs.writeFileSync(env.deptATasksPath, JSON.stringify(deptStore, null, 2), "utf-8");

      const ws = env.store.createWorkspace({
        repo_id: "product-app",
        kind: "ARTIFACT_DIR",
        department_id: DEPT_A_ID,
        task_id: "TASK-INVOICE-BUG",
        canonical_path: productDir,
      });

      const sub = env.coordinator.submitRun(env.principal, {
        task_id: "TASK-INVOICE-BUG",
        task_revision: 1,
        runtime: "native",
        department_id: DEPT_A_ID,
        employee_id: EMP_A_ID,
        workspace_id: ws.id,
        required_checks: ["typecheck_pass", "unit_tests_pass"],
        required_artifact_roles: ["primary_report", "verification_log"],
        prompt: "Fix invoice calculation",
        idempotency_key: "v25-02-invoice-bug",
      });
      env.store.transitionRun(sub.run.id, { run_state: "STARTING" });
      env.store.transitionRun(sub.run.id, { run_state: "RUNNING" });
      env.store.transitionRun(sub.run.id, { run_state: "SUCCEEDED", acceptance_state: "PENDING" });

      // 1. Run verifier -> MUST execute invoice.test.mjs too and FAIL unit_tests_pass (exit 1)!
      const v1Out = JSON.parse(
        execFileSync(process.execPath, [verifierScript, "--root", env.root, "--run-id", sub.run.id], {
          cwd: portalRoot,
          encoding: "utf-8",
          env: { ...process.env, NEXTAI_RUNTIME_ATTESTATION_KEY: secretVal },
        })
      );
      assert.equal(v1Out.ok, true);
      const vlogArt1 = (v1Out.artifacts_created || []).find((a: any) => a.artifact_role === "verification_log");
      const vlogTxt1 = vlogArt1 ? fs.readFileSync(path.join(env.root, vlogArt1.output_relative_path), "utf-8") : "(no vlog)";
      assert.equal(v1Out.all_machine_checks_passed, false, `BGS P1 #5: Failing invoice.test.mjs MUST fail machine checks!\nVLOG:\n${vlogTxt1}`);
      const unitRec1 = v1Out.receipts.find((r: any) => r.check_name === "unit_tests_pass");
      assert.ok(unitRec1, "unit_tests_pass receipt must exist");
      assert.equal(unitRec1.passed, false, "unit_tests_pass MUST be false when invoice.test.mjs fails!");
      assert.notEqual(unitRec1.exit_code, 0);

      // Verify acceptance is BLOCKED (fail-closed) while unit_tests_pass failed!
      assert.throws(() => submitAcceptanceDecision(env.store, env.principal, sub.run.id, { decision: "PASSED" }));

      // 2. Fix invoice.test.mjs -> re-run verifier WITHOUT --force -> tree_digest change MUST trigger re-verification & PASS!
      fs.writeFileSync(
        path.join(productDir, "tests", "invoice.test.mjs"),
        `import test from "node:test";\nimport assert from "node:assert/strict";\nimport { calcTotal } from "../index.mjs";\ntest("invoice check & no secret leak", () => {\n  assert.equal(process.env.NEXTAI_RUNTIME_ATTESTATION_KEY, undefined, "Secret key MUST NOT leak into child test env!");\n  assert.equal(calcTotal(100, 50), 150);\n});\n`,
        "utf-8"
      );

      const v2Out = JSON.parse(
        execFileSync(process.execPath, [verifierScript, "--root", env.root, "--run-id", sub.run.id], {
          cwd: portalRoot,
          encoding: "utf-8",
          env: { ...process.env, NEXTAI_RUNTIME_ATTESTATION_KEY: secretVal },
        })
      );
      assert.equal(v2Out.ok, true);
      assert.notEqual(v2Out.already_verified, true, "Code tree change MUST trigger fresh verification automatically!");
      assert.equal(v2Out.all_machine_checks_passed, true, "All product + runtime unit tests MUST pass after fix!");
      assert.notEqual(v2Out.tree_digest, v1Out.tree_digest);

      const acc = submitAcceptanceDecision(env.store, env.principal, sub.run.id, { decision: "PASSED" });
      assert.equal(acc.receipt.decision, "PASSED");
    } finally {
      if (origKeyEnv === undefined) delete process.env.NEXTAI_RUNTIME_ATTESTATION_KEY;
      else process.env.NEXTAI_RUNTIME_ATTESTATION_KEY = origKeyEnv;
    }
  });

  test("V25-03 (Runtime P1 #6 — Full Deliverable Delivery): 1,239-char Unicode multi-line backend output survives Coordinator -> Verifier -> primary_report -> Backup/Restore WITHOUT 400-char truncation", async () => {
    const env = makeFixtureEnv("v25-03-full-output");
    cleanups.push(env.cleanup);
    const portalRoot = path.resolve(__dirname, "..", "..");
    const bakDir = path.join(os.tmpdir(), `nextai-v25-03-bak-${Date.now()}`);
    const resRoot = path.join(os.tmpdir(), `nextai-v25-03-res-${Date.now()}`);

    // Construct an exact 1,239-char Vietnamese multi-line worker report with an unambiguous tail marker!
    const tailMarker = "<<<TAIL-MARKER-1239-OK>>>";
    const headerLines = [
      "### Phân tích kỹ thuật chi tiết hệ thống NextAI",
      "1. Đã kiểm tra toàn bộ pipeline đồng bộ dữ liệu và đối soát hóa đơn.",
      "2. Từng mục hạng đều có dẫn chứng cụ thể cho Chủ tịch duyệt.",
      "",
    ].join("\n");
    const padChunk = "Dòng kiểm chứng nội dung đầy đủ không bị cắt ngang giữa câu tại 400 ký tự.\n";
    let fullOutput = headerLines;
    while (fullOutput.length + tailMarker.length < 1239) {
      fullOutput += padChunk;
    }
    fullOutput = fullOutput.slice(0, 1239 - tailMarker.length) + tailMarker;
    assert.equal(fullOutput.length, 1239);

    // Fake daemon that completes immediately with the full 1,239-char result_text
    const fakeDaemon = startFakeDaemonServer();
    const daemonInfo = await fakeDaemon.start();
    const workerPort = await allocateFreePort();
    const worker: ChildProcess = spawn(process.execPath, [path.join(portalRoot, "scripts", "runtime-coordinator.mjs")], {
      cwd: portalRoot,
      env: {
        ...process.env,
        NEXTAI_COORDINATOR_PORT: String(workerPort),
        NEXTAI_GROUP_ROOT: env.root,
        NEXTAI_DAEMON_URL: daemonInfo.url,
        NEXTAI_COORDINATOR_LOOP_MS: "60000",
      },
      stdio: "ignore",
    });

    try {
      const deptStore = JSON.parse(fs.readFileSync(env.deptATasksPath, "utf-8"));
      deptStore.tasks.unshift({
        task_id: "TASK-FULL-1239",
        department_id: DEPT_A_ID,
        agent_id: EMP_A_ID,
        employee_code: "NV-AI-001",
        agent_display_name: "Bích Trâm",
        title: "Xuất báo cáo đầy đủ 1239 ký tự",
        status: "IN_PROGRESS",
        task_revision: 1,
        record_version: 1,
        criteria_version: 1,
        required_checks: ["manual_review"],
        required_artifact_roles: ["primary_report"],
      });
      fs.writeFileSync(env.deptATasksPath, JSON.stringify(deptStore, null, 2), "utf-8");

      const ready = await waitForHttp(`http://127.0.0.1:${workerPort}/ready?require_backends=1`);
      assert.equal(ready.status, 200);

      const sub = env.coordinator.submitRun(env.principal, {
        task_id: "TASK-FULL-1239",
        task_revision: 1,
        runtime: "native",
        department_id: DEPT_A_ID,
        employee_id: EMP_A_ID,
        required_checks: ["manual_review"],
        required_artifact_roles: ["primary_report"],
        prompt: "Xuất báo cáo đủ 1239 ký tự",
        idempotency_key: "v25-03-full-1239",
      });

      await fetch(`http://127.0.0.1:${workerPort}/dispatch-once`, { method: "POST" });
      const running = env.store.getRun(sub.run.id)!;
      assert.equal(running.run_state, "RUNNING");
      const extJob = fakeDaemon.jobs.get(running.external_turn_id!)!;
      assert.ok(extJob);
      extJob.status = "COMPLETED";
      extJob.result_text = fullOutput;

      // Trigger coordinator reconcile -> persists full output file + spawns background verifier
      await fetch(`http://127.0.0.1:${workerPort}/tick`, { method: "POST" });

      // Wait up to 15s for background verifier to write & register primary_report
      let artifacts: any[] = [];
      for (let i = 0; i < 60; i++) {
        artifacts = env.store.listArtifactsForRun(sub.run.id).filter((a) => a.artifact_role === "primary_report");
        if (artifacts.length > 0) break;
        await new Promise((r) => setTimeout(r, 250));
      }
      assert.equal(artifacts.length, 1, "Verifier must produce primary_report automatically");

      const reportAbs = path.join(env.root, artifacts[0].output_relative_path);
      const reportMd = fs.readFileSync(reportAbs, "utf-8");
      assert.ok(reportMd.includes(fullOutput), "BGS P1 #6: primary_report MUST contain the ENTIRE 1,239-char untruncated backend output!");
      assert.ok(reportMd.includes(tailMarker), "Tail marker at char 1,239 MUST survive intact!");

      // Stop coordinator before full backup + restore verification
      worker.kill();
      await new Promise((r) => setTimeout(r, 300));

      const bakOut = JSON.parse(
        execFileSync(process.execPath, [path.join(portalRoot, "scripts", "runtime-backup-restore.mjs"), "backup", bakDir, "--scope", "full", "--root", env.root], {
          cwd: portalRoot,
          encoding: "utf-8",
        })
      );
      assert.equal(bakOut.ok, true);
      assert.equal(bakOut.complete, true);

      const resOut = JSON.parse(
        execFileSync(process.execPath, [path.join(portalRoot, "scripts", "runtime-backup-restore.mjs"), "restore", bakDir, "--root", resRoot], {
          cwd: portalRoot,
          encoding: "utf-8",
        })
      );
      assert.equal(resOut.ok, true);
      assert.equal(resOut.complete, true);
      const restoredMd = fs.readFileSync(path.join(resRoot, artifacts[0].output_relative_path), "utf-8");
      assert.ok(restoredMd.includes(tailMarker), "Full 1,239-char content MUST survive DR backup/restore!");
    } finally {
      try { worker.kill(); } catch {}
      await fakeDaemon.stop();
      fs.rmSync(bakDir, { recursive: true, force: true });
      fs.rmSync(resRoot, { recursive: true, force: true });
    }
  });

  test("V25-04 (Runtime P1 #7 — Full Backup/Restore Completeness): Fails CLOSED when 1 of 2 DB-tracked artifacts is missing on disk OR missing from bundle", async () => {
    const env = makeFixtureEnv("v25-04-backup-completeness");
    cleanups.push(env.cleanup);
    const portalRoot = path.resolve(__dirname, "..", "..");
    const backupScript = path.join(portalRoot, "scripts", "runtime-backup-restore.mjs");
    const validBak = path.join(os.tmpdir(), `nextai-v25-04-valid-${Date.now()}`);
    const incompleteBak = path.join(os.tmpdir(), `nextai-v25-04-incomp-${Date.now()}`);
    const restoreClean = path.join(os.tmpdir(), `nextai-v25-04-resclean-${Date.now()}`);

    try {
      const deptStore = JSON.parse(fs.readFileSync(env.deptATasksPath, "utf-8"));
      deptStore.tasks.unshift({
        task_id: "TASK-DR-2ART",
        department_id: DEPT_A_ID,
        agent_id: EMP_A_ID,
        employee_code: "NV-AI-001",
        agent_display_name: "Bích Trâm",
        title: "Produce 2 required artifacts for DR check",
        status: "IN_PROGRESS",
        task_revision: 1,
        record_version: 1,
        criteria_version: 1,
        required_checks: ["manual_review"],
        required_artifact_roles: ["primary_report", "verification_log"],
      });
      fs.writeFileSync(env.deptATasksPath, JSON.stringify(deptStore, null, 2), "utf-8");

      const sub = env.coordinator.submitRun(env.principal, {
        task_id: "TASK-DR-2ART",
        task_revision: 1,
        runtime: "mock",
        department_id: DEPT_A_ID,
        employee_id: EMP_A_ID,
        required_checks: ["manual_review"],
        required_artifact_roles: ["primary_report", "verification_log"],
        prompt: "Produce 2 required artifacts",
        idempotency_key: "v25-04-dr-2art",
      });
      const r = await env.coordinator.dispatchRun(sub.run.id, sub.command.id, sub.fencing_token);
      env.store.transitionRun(r.id, { run_state: "SUCCEEDED", acceptance_state: "PENDING" });

      const art1 = exportAndValidateArtifact(env.store, r.id, {
        output_relative_path: "BaoCaoDrTest1_BichTram_PHONG-SPCN_03_12_2026.md",
        artifact_role: "primary_report",
        content: "# Bao cao 1\nDay du noi dung.\n",
      });
      const art2 = exportAndValidateArtifact(env.store, r.id, {
        output_relative_path: "VerificationLogDrTest1_VerifierBot_PHONG-SPCN_03_12_2026.md",
        artifact_role: "verification_log",
        content: "# Verification Log\nPASS\n",
      });

      // 1. Both files present -> backup --scope full succeeds (2/2 verified)
      const okBak = JSON.parse(
        execFileSync(process.execPath, [backupScript, "backup", validBak, "--scope", "full", "--root", env.root], {
          cwd: portalRoot,
          encoding: "utf-8",
        })
      );
      assert.equal(okBak.ok, true);
      assert.equal(okBak.complete, true);
      assert.equal(okBak.required_artifacts_count, 2);
      assert.equal(okBak.verified_artifacts_count, 2);

      // 2. Delete 1 of 2 artifact files on live disk -> backup --scope full MUST FAIL CLOSED (exit != 0) & name the missing file!
      fs.unlinkSync(path.join(env.root, art2.artifact.output_relative_path));
      const failBak = spawnSync(
        process.execPath,
        [backupScript, "backup", incompleteBak, "--scope", "full", "--root", env.root],
        { cwd: portalRoot, encoding: "utf-8" }
      );
      assert.notEqual(failBak.status, 0, "BGS P1 #7: backup --scope full MUST fail closed when 1 of 2 required artifacts is missing!");
      const failJson = JSON.parse(failBak.stderr || failBak.stdout || "{}");
      assert.equal(failJson.ok, false);
      assert.equal(failJson.complete, false);
      assert.equal(failJson.required_artifacts_count, 2);
      assert.equal(failJson.verified_artifacts_count, 1);
      assert.ok(
        Array.isArray(failJson.missing_artifacts) &&
          failJson.missing_artifacts.some((m: any) => m.output_relative_path === art2.artifact.output_relative_path),
        "Must explicitly report the missing artifact path!"
      );
      assert.equal(fs.existsSync(incompleteBak), false, "Failed backup must clean up incomplete outDir!");

      // 3. Tamper valid backup bundle by removing 1 artifact from BOTH disk AND manifest.business_files -> restore MUST FAIL CLOSED BEFORE touching clean target!
      fs.unlinkSync(path.join(validBak, "business", art2.artifact.output_relative_path));
      const mPath = path.join(validBak, "manifest.json");
      const mDoc = JSON.parse(fs.readFileSync(mPath, "utf-8"));
      delete mDoc.business_files[art2.artifact.output_relative_path];
      fs.writeFileSync(mPath, JSON.stringify(mDoc, null, 2), "utf-8");

      const failRes = spawnSync(
        process.execPath,
        [backupScript, "restore", validBak, "--root", restoreClean],
        { cwd: portalRoot, encoding: "utf-8" }
      );
      assert.notEqual(failRes.status, 0, "BGS P1 #7: restore MUST fail closed when SQLite references a missing artifact in bundle!");
      assert.ok(
        `${failRes.stderr}\n${failRes.stdout}`.includes(art2.artifact.output_relative_path),
        "Restore error MUST name the exact missing artifact!"
      );
      assert.equal(fs.existsSync(path.join(restoreClean, "00-BAO-CAO-CHU-TICH", "runtime_v2.sqlite")), false, "Failed restore MUST NOT install partial DB!");
      assert.ok(art1.artifact.output_relative_path);
    } finally {
      fs.rmSync(validBak, { recursive: true, force: true });
      fs.rmSync(incompleteBak, { recursive: true, force: true });
      fs.rmSync(restoreClean, { recursive: true, force: true });
    }
  });

  test("V25-05 (Org P2 #8 + Media Lead & HR P2 #9 + v2.4 Hardening): Dept save preserves AGENTS.md governance & canonical rule link, Media lead is order-independent (MKT-AG-021), HR inherits requested_team, idempotency crash-window & record_version", async () => {
    const env = makeFixtureEnv("v25-05-org-hr-hardening");
    cleanups.push(env.cleanup);
    const portalRoot = path.resolve(__dirname, "..", "..");
    const { NextRequest } = require(path.join(portalRoot, "node_modules", "next", "server"));
    const orgRoute = loadRouteInProcess("app/api/org/departments/route.ts");
    const hrReqRoute = loadRouteInProcess("app/api/hr/requisitions/route.ts");
    const hrProcessRoute = loadRouteInProcess("app/api/hr/requisitions/[reqId]/process/route.ts");

    // Seed a 5-team Marketing department with canonical 04_PHONG_MARKETING_RULES.md & custom AGENTS.md governance sections
    const mktRel = "TỔNG GIÁM ĐỐC (CEO)/PHÒNG MARKETING";
    const mktAbs = path.join(env.root, mktRel);
    fs.mkdirSync(path.join(mktAbs, "YEU-CAU"), { recursive: true });
    fs.mkdirSync(path.join(mktAbs, "BAO-CAO"), { recursive: true });
    fs.mkdirSync(path.join(env.root, "Rule_for_Agents", "departments"), { recursive: true });
    fs.mkdirSync(path.join(env.root, "TỔNG GIÁM ĐỐC (CEO)", "PHÒNG NHÂN SỰ", "SAN-PHAM"), { recursive: true });
    fs.mkdirSync(path.join(env.root, "TỔNG GIÁM ĐỐC (CEO)", "PHÒNG NHÂN SỰ", "BAO-CAO"), { recursive: true });
    fs.mkdirSync(path.join(env.root, "TỔNG GIÁM ĐỐC (CEO)", "PHÒNG NHÂN SỰ", "YEU-CAU"), { recursive: true });

    const canonicalRuleRel = "Rule_for_Agents/departments/04_PHONG_MARKETING_RULES.md";
    const canonicalRuleAbs = path.join(env.root, canonicalRuleRel);
    fs.writeFileSync(canonicalRuleAbs, "# LUẬT CỨNG CHUẨN PHÒNG MARKETING (04)\n- Bảo toàn nguyên văn.\n", "utf-8");

    const mktAgents = [
      { id: "MKT-AG-001", employee_code: "NV-AI-013", department_id: "orch-marketing", department_name: "PHÒNG MARKETING", department_code: "MKT", display_name: "Thanh Tùng", name: "CMO_Simon", job_title: "Giám đốc Marketing (CMO AI · Orchestrator)", role: "Giám đốc Marketing (CMO AI · Orchestrator)", level: "Director", team: "Ban Chỉ Huy Marketing", team_id: "mkt-team-director", ai_provider: "openai", ai_model: "gpt-5", status: "ACTIVE", work_status: "WORKING" },
      // Notice MKT-AG-003 comes BEFORE MKT-AG-021!
      { id: "MKT-AG-003", employee_code: "NV-AI-015", department_id: "orch-marketing", department_name: "PHÒNG MARKETING", department_code: "MKT", display_name: "Trọng Nghĩa", name: "VideoLead", job_title: "Trưởng nhóm Sản xuất & Bản địa hóa Video", role: "Trưởng nhóm Sản xuất & Bản địa hóa Video", level: "Manager / Lead", team: "Nhóm Làm Media", team_id: "mkt-team-media", ai_provider: "qwen", ai_model: "qwen3-coder-plus", status: "ACTIVE", work_status: "WORKING" },
      { id: "MKT-AG-009", employee_code: "NV-AI-021", department_id: "orch-marketing", department_name: "PHÒNG MARKETING", department_code: "MKT", display_name: "Hữu Phước", name: "PlanLead", job_title: "Trưởng nhóm Kế Hoạch (Chiến Dịch Online · Offline · Sự Kiện)", role: "Trưởng nhóm Kế Hoạch", level: "Manager / Lead", team: "Nhóm Làm Kế Hoạch", team_id: "mkt-team-planning", ai_provider: "openai", ai_model: "gpt-4.1", status: "ACTIVE", work_status: "WORKING" },
      { id: "MKT-AG-015", employee_code: "NV-AI-027", department_id: "orch-marketing", department_name: "PHÒNG MARKETING", department_code: "MKT", display_name: "Trung Hiếu", name: "AdsLead", job_title: "Trưởng nhóm Quảng Cáo & Watchdog Realtime 1h", role: "Trưởng nhóm Quảng Cáo", level: "Manager / Lead", team: "Nhóm Quảng Cáo", team_id: "mkt-team-ads", ai_provider: "qwen", ai_model: "qwen3-coder-plus", status: "ACTIVE", work_status: "WORKING" },
      { id: "MKT-AG-021", employee_code: "NV-AI-033", department_id: "orch-marketing", department_name: "PHÒNG MARKETING", department_code: "MKT", display_name: "Thành Đạt", name: "MediaLead", job_title: "Trưởng nhóm Media (Video · Ảnh · Banner)", role: "Trưởng nhóm Media", level: "Manager / Lead", team: "Nhóm Làm Media", team_id: "mkt-team-media", ai_provider: "muse", ai_model: "muse-pro", status: "ACTIVE", work_status: "WORKING" },
      { id: "MKT-AG-024", employee_code: "NV-AI-036", department_id: "orch-marketing", department_name: "PHÒNG MARKETING", department_code: "MKT", display_name: "Ngọc Ánh", name: "ContentLead", job_title: "Trưởng nhóm Content & Viết Lời Quảng Cáo", role: "Trưởng nhóm Content", level: "Manager / Lead", team: "Nhóm Làm Content", team_id: "mkt-team-content", ai_provider: "muse", ai_model: "muse-fast", status: "ACTIVE", work_status: "WORKING" },
      { id: "MKT-AG-025", employee_code: "NV-AI-037", department_id: "orch-marketing", department_name: "PHÒNG MARKETING", department_code: "MKT", display_name: "Công Minh", name: "RnDLead", job_title: "Trưởng nhóm Nghiên Cứu & Tối Ưu Chiến Dịch (RnD)", role: "Trưởng nhóm RnD", level: "Manager / Lead", team: "Nhóm Nghiên Cứu & Tìm Kiếm (RnD)", team_id: "mkt-team-rnd", ai_provider: "xai", ai_model: "grok-3-mini", status: "ACTIVE", work_status: "WORKING" },
      { id: "MKT-AG-035", employee_code: "NV-AI-081", department_id: "orch-marketing", department_name: "PHÒNG MARKETING", department_code: "MKT", display_name: "Khánh Vy", name: "TikTokAds", job_title: "Chuyên viên Quảng cáo TikTok Ads", role: "Chuyên viên Quảng cáo TikTok Ads", level: "Specialist", team: "Nhóm Quảng Cáo", team_id: "mkt-team-ads", ai_provider: "google", ai_model: "gemini-2.5-flash", status: "ACTIVE", work_status: "WORKING" },
    ];

    const mktTeamsStructure = [
      { id: "mkt-team-director", name: "Ban Chỉ Huy Marketing", lead_agent_id: "MKT-AG-001", role_summary: "Điều phối 5 nhóm.", sla: "3 khung giờ + 1h" },
      { id: "mkt-team-ads", name: "Nhóm Quảng Cáo", lead_agent_id: "MKT-AG-015", role_summary: "Vận hành 4 Ads Network + Watchdog 1h.", sla: "Watchdog 60 phút" },
      { id: "mkt-team-rnd", name: "Nhóm Nghiên Cứu & Tìm Kiếm (RnD)", lead_agent_id: "MKT-AG-025", role_summary: "Mổ xẻ Adset/Target.", sla: "60 phút" },
      { id: "mkt-team-content", name: "Nhóm Làm Content", lead_agent_id: "MKT-AG-024", role_summary: "Viết bài & lời quảng cáo.", sla: "Theo lịch" },
      { id: "mkt-team-media", name: "Nhóm Làm Media", lead_agent_id: "MKT-AG-021", role_summary: "Video, ảnh, banner.", sla: "Làm mới creative" },
      { id: "mkt-team-planning", name: "Nhóm Làm Kế Hoạch", lead_agent_id: "MKT-AG-009", role_summary: "Chiến dịch online/offline/sự kiện.", sla: "Masterplan" },
    ];

    const mktManifestPath = path.join(mktAbs, "department.manifest.json");
    fs.writeFileSync(
      mktManifestPath,
      JSON.stringify(
        {
          id: "orch-marketing",
          code: "MKT",
          name: "PHÒNG MARKETING",
          rule_file: canonicalRuleRel,
          mission: "Vận hành Phòng Marketing 5 nhóm chuyên môn.",
          teams_structure: mktTeamsStructure,
          agents: mktAgents,
        },
        null,
        2
      ),
      "utf-8"
    );

    const initialAgentsMd = [
      "# AGENTS.md — PHÒNG MARKETING (`PHONG-MKT`)",
      "",
      `- **Tổng biên chế:** 8 AI Agents (1 Giám đốc Marketing + 5 Nhóm chuyên môn)`,
      `- **Luật cứng bắt buộc đọc trước:** \`${canonicalRuleRel}\`, \`Rule_for_Agents/01_CORPORATE_HARD_RULES.md\`.`,
      "",
      "## 1. Ban Chỉ Huy — Giám đốc Marketing (CMO)",
      "- **Thanh Tùng** (`NV-AI-013` · `MKT-AG-001`) — *Giám đốc Marketing (CMO AI · Orchestrator)*",
      "- **Model AI:** `openai/gpt-5`",
      "",
      "## 2. Cơ cấu 5 Nhóm chuyên môn trực thuộc Phòng Marketing",
      "",
      "### 2.1. Nhóm Quảng Cáo (2 nhân sự)",
      "- **Sứ mệnh:** Vận hành 4 Ads Network + Watchdog 1h.",
      "- **SLA / Nhịp chạy:** Watchdog tự thức tỉnh mỗi 60 phút",
      "- **Trung Hiếu** (`NV-AI-027` · `MKT-AG-015`) — *Trưởng nhóm Quảng Cáo & Watchdog Realtime 1h* [`qwen/qwen3-coder-plus`]: Giám sát 1h.",
      "- **Khánh Vy** (`NV-AI-081` · `MKT-AG-035`) — *Chuyên viên Quảng cáo TikTok Ads* [`google/gemini-2.5-flash`]: Theo dõi TikTok.",
      "",
      "### 2.2. Nhóm Nghiên Cứu & Tìm Kiếm (RnD) (1 nhân sự)",
      "- **Công Minh** (`NV-AI-037` · `MKT-AG-025`) — *Trưởng nhóm Nghiên Cứu & Tối Ưu Chiến Dịch (RnD)* [`xai/grok-3-mini`]: RnD.",
      "",
      "### 2.3. Nhóm Làm Content (1 nhân sự)",
      "- **Ngọc Ánh** (`NV-AI-036` · `MKT-AG-024`) — *Trưởng nhóm Content & Viết Lời Quảng Cáo* [`muse/muse-fast`]: Content.",
      "",
      "### 2.4. Nhóm Làm Media (2 nhân sự)",
      "- **Trọng Nghĩa** (`NV-AI-015` · `MKT-AG-003`) — *Trưởng nhóm Sản xuất & Bản địa hóa Video* [`qwen/qwen3-coder-plus`]: Video.",
      "- **Thành Đạt** (`NV-AI-033` · `MKT-AG-021`) — *Trưởng nhóm Media (Video · Ảnh · Banner)* [`muse/muse-pro`]: Media.",
      "",
      "### 2.5. Nhóm Làm Kế Hoạch (1 nhân sự)",
      "- **Hữu Phước** (`NV-AI-021` · `MKT-AG-009`) — *Trưởng nhóm Kế Hoạch (Chiến Dịch Online · Offline · Sự Kiện)* [`openai/gpt-4.1`]: Kế hoạch.",
      "",
      "## 3. Cơ chế Watchdog Ads Realtime (Tự thức tỉnh mỗi 1 tiếng)",
      "- **Nhóm Quảng Cáo** vận hành Watchdog 60 phút/lần kéo realtime 4 Ads Network.",
      "- **Tuân thủ phê duyệt:** không tự tắt chiến dịch hoặc tăng ngân sách vượt hạn mức khi chưa có phê duyệt.",
      "",
    ].join("\n");
    const mktAgentsMdPath = path.join(mktAbs, "AGENTS.md");
    fs.writeFileSync(mktAgentsMdPath, initialAgentsMd, "utf-8");

    // Update orch-marketing in company.config.json & HR roster
    const cfgPath = path.join(env.root, "00-HE-THONG-THONG-TIN-CHUNG", "01-DINH-HUONG-TAM-NHIN", "company.config.json");
    const cfg = JSON.parse(fs.readFileSync(cfgPath, "utf-8"));
    cfg.departments_registry = cfg.departments_registry.filter((d: any) => d.id !== "orch-marketing");
    cfg.departments_registry.push({ id: "orch-marketing", code: "MKT", name: "PHÒNG MARKETING", path: mktRel, tier: "DEPARTMENT", reports_to: "Tổng Giám Đốc (CEO)" });
    fs.writeFileSync(cfgPath, JSON.stringify(cfg, null, 2), "utf-8");

    const hrRosterPath = path.join(env.root, "TỔNG GIÁM ĐỐC (CEO)", "PHÒNG NHÂN SỰ", "SAN-PHAM", "HR_AGENT_ROSTER_MASTER.json");
    const existingDeptAAgents = (JSON.parse(fs.readFileSync(path.join(env.root, DEPT_A_REL, "department.manifest.json"), "utf-8")).agents || []).map((a: any) => ({
      ...a,
      department_id: DEPT_A_ID,
    }));
    const combinedRosterAgents = [...existingDeptAAgents, ...mktAgents];
    fs.writeFileSync(hrRosterPath, JSON.stringify({ total_agents: combinedRosterAgents.length, agents: combinedRosterAgents }, null, 2), "utf-8");

    const origRoot = process.env.NEXTAI_GROUP_ROOT;
    const origMysqlPort = process.env.MYSQL_PORT;
    await closeAllPools();
    process.env.NEXTAI_GROUP_ROOT = env.root;
    process.env.MYSQL_PORT = "1";
    try {
      // 1. BGS P2 #8: GET -> unchanged UPDATE -> rename 1 employee -> verify AGENTS.md governance + canonical 04_PHONG_MARKETING_RULES.md preserved!
      const getRes = await orgRoute.GET();
      assert.equal(getRes.status, 200);
      const getJson = await getRes.json();
      const mktDto = getJson.departments.find((d: any) => d.id === "orch-marketing");
      assert.ok(mktDto);

      const upd1 = await orgRoute.POST(
        new NextRequest("http://127.0.0.1/api/org/departments", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ action: "UPDATE", department_id: "orch-marketing", department: mktDto }),
        })
      );
      assert.equal(upd1.status, 200);
      const mdAfterSave = fs.readFileSync(mktAgentsMdPath, "utf-8");
      assert.ok(mdAfterSave.includes(canonicalRuleRel), "Canonical rule link 04_PHONG_MARKETING_RULES.md MUST stay intact!");
      assert.ok(!mdAfterSave.includes("PHONG_MKT_RULES.md"), "MUST NOT rewrite rule link to generic PHONG_MKT_RULES.md!");
      assert.equal(fs.existsSync(path.join(env.root, "Rule_for_Agents", "departments", "PHONG_MKT_RULES.md")), false, "MUST NOT create duplicate PHONG_MKT_RULES.md!");
      assert.ok(mdAfterSave.includes("Cơ cấu 5 Nhóm"), "5-team governance section MUST survive save!");
      assert.ok(mdAfterSave.includes("Watchdog 60 phút"), "Watchdog 60-min governance section MUST survive save!");
      assert.ok(mdAfterSave.includes("chưa có phê duyệt"), "Approval mandate MUST survive save!");

      // Rename 1 employee & save again -> name updates AND governance + canonical rule stay intact!
      const renamedDto = structuredClone(mktDto);
      const kv = renamedDto.employees.find((e: any) => e.agent_id === "MKT-AG-035");
      assert.ok(kv);
      kv.display_name = "Khánh Vy V25";
      const upd2 = await orgRoute.POST(
        new NextRequest("http://127.0.0.1/api/org/departments", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ action: "UPDATE", department_id: "orch-marketing", department: renamedDto }),
        })
      );
      assert.equal(upd2.status, 200);
      const mdAfterRename = fs.readFileSync(mktAgentsMdPath, "utf-8");
      assert.ok(mdAfterRename.includes("Khánh Vy V25"), "Renamed employee MUST appear in AGENTS.md!");
      assert.ok(mdAfterRename.includes(canonicalRuleRel) && mdAfterRename.includes("Watchdog 60 phút") && mdAfterRename.includes("chưa có phê duyệt"));

      // 2. BGS P2 #9a: Media Lead resolution MUST pick MKT-AG-021 (NOT MKT-AG-003!) even when agent order is REVERSED!
      const leadsNormal = resolveMarketingTeamLeads();
      assert.equal(leadsNormal.media_lead?.id, "MKT-AG-021", "Media lead MUST resolve to MKT-AG-021 (Thành Đạt), NOT MKT-AG-003!");
      assert.equal(leadsNormal.ads_lead?.id, "MKT-AG-015");
      assert.equal(leadsNormal.rnd_lead?.id, "MKT-AG-025");

      // Reverse agent order in BOTH manifest and HR roster & verify order-independence!
      const mDoc = JSON.parse(fs.readFileSync(mktManifestPath, "utf-8"));
      mDoc.agents = [...mDoc.agents].reverse();
      fs.writeFileSync(mktManifestPath, JSON.stringify(mDoc, null, 2), "utf-8");
      const hDoc = JSON.parse(fs.readFileSync(hrRosterPath, "utf-8"));
      hDoc.agents = [...hDoc.agents].reverse();
      fs.writeFileSync(hrRosterPath, JSON.stringify(hDoc, null, 2), "utf-8");
      const leadsReversed = resolveMarketingTeamLeads();
      assert.equal(leadsReversed.media_lead?.id, "MKT-AG-021", "Reversed roster order MUST STILL resolve Media lead to MKT-AG-021!");

      // 3. BGS P2 #9b: HR Requisition persists `requested_team` and inherits it on FULFILL without re-entering `team`!
      const reqCreate = await hrReqRoute.POST(
        new NextRequest("http://127.0.0.1/api/hr/requisitions", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            requesting_department: "orch-marketing",
            requested_job_title: "Chuyên viên Tối ưu Zalo Ads",
            requested_level: "Specialist",
            requested_team: "Nhóm Quảng Cáo",
            justification: "Mở rộng phủ Zalo Ads theo giờ",
          }),
        })
      );
      const reqJson = await reqCreate.json();
      assert.equal(reqCreate.status, 200, `reqCreate failed: ${JSON.stringify(reqJson)}`);
      assert.equal(reqJson.requisition.requested_team, "Nhóm Quảng Cáo");

      const reqFulfill = await hrProcessRoute.POST(
        new NextRequest(`http://127.0.0.1/api/hr/requisitions/${reqJson.requisition.req_id}/process`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            decision: "FULFILL",
            display_name: "Bảo Trân",
            // Deliberately OMIT `team` -> MUST inherit `requested_team` from requisition!
          }),
        }),
        { params: Promise.resolve({ reqId: reqJson.requisition.req_id }) }
      );
      assert.equal(reqFulfill.status, 200);
      const fulfillJson = await reqFulfill.json();
      assert.equal(fulfillJson.agent.team, "Nhóm Quảng Cáo", "BGS P2 #9: Fulfilled HR agent MUST inherit requested_team!");
      assert.equal(fulfillJson.agent.team_id, "mkt-team-ads", "Fulfilled HR agent MUST also resolve matching team_id!");

      // 4. v2.4 Static Hardening: Idempotency crash-window deduplication + record_version increment on projection!
      const t1 = await createDepartmentAgentTask({
        department_id: DEPT_A_ID,
        agent_id: "SPCN-AG-001",
        title: "Crash window dedup task",
        source_idempotency_key: "scope:idem-crash-win-01",
      });
      const t2 = await createDepartmentAgentTask({
        department_id: DEPT_A_ID,
        agent_id: "SPCN-AG-001",
        title: "Crash window dedup task",
        source_idempotency_key: "scope:idem-crash-win-01",
      });
      assert.equal(t2.task_id, t1.task_id, "Same source_idempotency_key MUST return existing task (zero duplicate on crash window)!");
      assert.equal(t1.record_version, 1);

      const sRun = env.coordinator.submitRun(env.principal, {
        task_id: t1.task_id,
        task_revision: 1,
        runtime: "mock",
        department_id: DEPT_A_ID,
        employee_id: EMP_A_ID,
        prompt: "Check record_version increment",
        idempotency_key: "v25-05-rec-ver",
      });
      const disp = await env.coordinator.dispatchRun(sRun.run.id, sRun.command.id, sRun.fencing_token);
      env.store.transitionRun(disp.id, { run_state: "SUCCEEDED", acceptance_state: "NOT_READY" });
      exportAndValidateArtifact(env.store, disp.id, {
        output_relative_path: "V25RecVer_BichTram_PHONG-SPCN_03_12_2026.md",
        content: "# Check record_version\n",
      });
      submitAcceptanceDecision(env.store, env.principal, disp.id, {
        decision: "PASSED",
        checks: [{ name: "manual_review", passed: true, detail: "Verified in V25-05" }],
      });
      const projectedTask = getDepartmentTasks(DEPT_A_ID).tasks.find((x) => x.task_id === t1.task_id);
      assert.equal(projectedTask?.status, "COMPLETED");
      assert.ok(Number(projectedTask?.record_version || 0) >= 2, "Projection MUST increment task.record_version!");
    } finally {
      await closeAllPools();
      if (origMysqlPort === undefined) delete process.env.MYSQL_PORT;
      else process.env.MYSQL_PORT = origMysqlPort;
      if (origRoot === undefined) delete process.env.NEXTAI_GROUP_ROOT;
      else process.env.NEXTAI_GROUP_ROOT = origRoot;
    }
  });

  test("V25-06 (Red-Team Round-1 Closures V25-HIGH-01..06 + V25-MED-01..04): Recursive JS typecheck, output-file secret isolation, tree-change artifact refresh, --permission FS sandbox, partial Meta 503, monotonic HR IDs & CEO crash-window dedup", async () => {
    const env = makeFixtureEnv("v25-06-redteam-closures");
    cleanups.push(env.cleanup);
    const portalRoot = path.resolve(__dirname, "..", "..");
    const verifierScript = path.join(portalRoot, "scripts", "runtime-verifier.mjs");
    const backupScript = path.join(portalRoot, "scripts", "runtime-backup-restore.mjs");

    // 1. V25-HIGH-01 + V25-HIGH-02 + V25-HIGH-03 + V25-MED-03:
    //    Pure-JS workspace with syntax error in src/broken.mjs + test attempting to read RUNTIME_ATTESTATION.key off disk!
    const prodDir = path.join(env.root, "js-sandbox-app");
    fs.mkdirSync(path.join(prodDir, "src"), { recursive: true });
    fs.mkdirSync(path.join(prodDir, "tests"), { recursive: true });
    fs.writeFileSync(path.join(prodDir, "index.mjs"), "export const ok = 1;\n", "utf-8");
    fs.writeFileSync(path.join(prodDir, "src", "broken.mjs"), "export function bad( { return 1;\n", "utf-8");
    const attKeyPath = getRuntimeAttestationKeyPath(env.root);
    // Ensure real key exists on disk
    getRuntimeAttestationSecret(env.root);
    assert.ok(fs.existsSync(attKeyPath));

    fs.writeFileSync(
      path.join(prodDir, "tests", "sandbox.test.mjs"),
      `import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
test("sandbox blocks reading attestation key off disk and strips NEXTAI_GROUP_ROOT", () => {
  assert.equal(process.env.NEXTAI_GROUP_ROOT, undefined, "NEXTAI_GROUP_ROOT must be stripped");
  assert.equal(process.env.NEXTAI_RUNTIME_ATTESTATION_KEY, undefined, "Key env must be stripped");
  assert.throws(() => fs.readFileSync(${JSON.stringify(attKeyPath)}, "utf-8"), /Access to this API has been restricted|ERR_ACCESS_DENIED/i);
});
`,
      "utf-8"
    );

    const deptStore = JSON.parse(fs.readFileSync(env.deptATasksPath, "utf-8"));
    deptStore.tasks.unshift({
      task_id: "TASK-RT-V25-06",
      department_id: DEPT_A_ID,
      agent_id: EMP_A_ID,
      employee_code: EMP_A_ID,
      agent_display_name: "Bích Trâm",
      title: "Sandbox & recursive JS check",
      status: "IN_PROGRESS",
      task_revision: 1,
      record_version: 1,
      criteria_version: 1,
      required_checks: ["typecheck_pass", "unit_tests_pass"],
      required_artifact_roles: ["primary_report", "verification_log"],
    });
    fs.writeFileSync(env.deptATasksPath, JSON.stringify(deptStore, null, 2), "utf-8");

    const ws = env.store.createWorkspace({
      repo_id: "js-sandbox-app",
      kind: "ARTIFACT_DIR",
      department_id: DEPT_A_ID,
      task_id: "TASK-RT-V25-06",
      canonical_path: prodDir,
    });
    const sub = env.coordinator.submitRun(env.principal, {
      task_id: "TASK-RT-V25-06",
      task_revision: 1,
      runtime: "native",
      department_id: DEPT_A_ID,
      employee_id: EMP_A_ID,
      workspace_id: ws.id,
      required_checks: ["typecheck_pass", "unit_tests_pass"],
      required_artifact_roles: ["primary_report", "verification_log"],
      prompt: "Check recursive JS & sandbox",
      idempotency_key: "v25-06-sandbox-1",
    });
    env.store.transitionRun(sub.run.id, { run_state: "STARTING" });
    env.store.transitionRun(sub.run.id, { run_state: "RUNNING" });
    env.store.transitionRun(sub.run.id, { run_state: "SUCCEEDED", acceptance_state: "PENDING" });

    // V25-HIGH-02: Trying to pass RUNTIME_ATTESTATION.key via --output-file MUST FAIL CLOSED!
    const exfilAttempt = spawnSync(
      process.execPath,
      [verifierScript, "--root", env.root, "--run-id", sub.run.id, "--output-file", attKeyPath],
      { cwd: portalRoot, encoding: "utf-8" }
    );
    assert.notEqual(exfilAttempt.status, 0, "V25-HIGH-02: --output-file outside .runtime-outputs MUST be rejected!");
    assert.ok(`${exfilAttempt.stderr}\n${exfilAttempt.stdout}`.includes(".runtime-outputs"));

    // Run 1: src/broken.mjs has syntax error -> typecheck_pass MUST FAIL (V25-HIGH-01), while sandbox.test.mjs PASSES (proving V25-MED-03!)
    const v1 = JSON.parse(
      execFileSync(process.execPath, [verifierScript, "--root", env.root, "--run-id", sub.run.id], {
        cwd: portalRoot,
        encoding: "utf-8",
      })
    );
    const tc1 = v1.receipts.find((r: any) => r.check_name === "typecheck_pass");
    const ut1 = v1.receipts.find((r: any) => r.check_name === "unit_tests_pass");
    assert.equal(tc1.passed, false, "V25-HIGH-01: Syntax error in src/broken.mjs MUST fail pure-JS typecheck_pass!");
    assert.equal(ut1.passed, true, "V25-MED-03: Sandboxed unit test MUST block reading RUNTIME_ATTESTATION.key off disk!");
    const v1LogSha = v1.artifacts_created.find((a: any) => a.artifact_role === "verification_log").sha256;
    const v1ReportPath = v1.artifacts_created.find((a: any) => a.artifact_role === "primary_report").output_relative_path;

    // Fix src/broken.mjs -> Run 2 WITHOUT --force -> V25-HIGH-03 + V25-R2-MED-02 MUST write FRESH primary_report + verification_log, supersede T1 rows, and project T2 primary_report!
    fs.writeFileSync(path.join(prodDir, "src", "broken.mjs"), "export function good() { return 1; }\n", "utf-8");
    const v2 = JSON.parse(
      execFileSync(process.execPath, [verifierScript, "--root", env.root, "--run-id", sub.run.id], {
        cwd: portalRoot,
        encoding: "utf-8",
      })
    );
    assert.equal(v2.all_machine_checks_passed, true);
    const v2Log = v2.artifacts_created.find((a: any) => a.artifact_role === "verification_log");
    const v2Report = v2.artifacts_created.find((a: any) => a.artifact_role === "primary_report");
    assert.ok(v2Log, "V25-HIGH-03: Tree-digest change MUST generate a brand-new verification_log!");
    assert.ok(v2Report, "V25-HIGH-03: Tree-digest change MUST generate a brand-new primary_report!");
    assert.notEqual(v2Log.sha256, v1LogSha, "V25-HIGH-03: New PASS receipts MUST bind to fresh verification_log SHA, NOT stale FAIL log!");
    assert.notEqual(v2Report.output_relative_path, v1ReportPath, "V25-R2-MED-02: Fresh primary_report path MUST differ from stale T1 FAIL report!");
    assert.equal(v2.receipts.find((r: any) => r.check_name === "typecheck_pass").artifact_sha256, v2Log.sha256);

    // V25-R2-MED-02: Verify T1 artifacts are SUPERSEDED in SQLite and acceptance projection picks T2 PASS primary_report!
    const allArtsV2 = env.store.listArtifactsForRun(sub.run.id);
    const activeReports = allArtsV2.filter(
      (a) => a.artifact_role === "primary_report" && a.validation_result?.valid && !a.validation_result?.superseded_by_epoch
    );
    const supersededReports = allArtsV2.filter(
      (a) => a.artifact_role === "primary_report" && Boolean(a.validation_result?.superseded_by_epoch)
    );
    assert.equal(activeReports.length, 1, "V25-R2-MED-02: Only 1 active VALID primary_report should remain after superseding T1!");
    assert.equal(activeReports[0].output_relative_path, v2Report.output_relative_path);
    assert.equal(supersededReports.length, 1, "V25-R2-MED-02: Stale T1 primary_report MUST be marked SUPERSEDED!");

    const accV2 = submitAcceptanceDecision(env.store, env.principal, sub.run.id, { decision: "PASSED" });
    assert.equal(accV2.run.acceptance_state, "PASSED");
    const projectedAfterV2 = JSON.parse(fs.readFileSync(env.deptATasksPath, "utf-8")).tasks.find(
      (x: any) => x.task_id === "TASK-RT-V25-06"
    );
    assert.equal(
      projectedAfterV2?.output_artifact_path,
      v2Report.output_relative_path,
      "V25-R2-MED-02: Task projection MUST point to NEW T2 PASS primary_report, NEVER stale T1 FAIL report!"
    );

    // 2. V25-MED-01: Corrupting a required artifact's sha256 to blank in SQLite MUST fail backup --scope full!
    const tmpBak = path.join(os.tmpdir(), `nextai-v25-06-bak-${Date.now()}`);
    try {
      const sqliteMod: any = (process as any).getBuiltinModule("node:sqlite");
      const rawDb = new sqliteMod.DatabaseSync(path.join(env.root, "00-BAO-CAO-CHU-TICH", "runtime_v2.sqlite"));
      try {
        rawDb.prepare("UPDATE runtime_artifacts SET sha256 = '' WHERE id = ?").run(v2Log.id);
      } finally {
        rawDb.close();
      }
      const blankShaBak = spawnSync(
        process.execPath,
        [backupScript, "backup", tmpBak, "--scope", "full", "--root", env.root],
        { cwd: portalRoot, encoding: "utf-8" }
      );
      assert.notEqual(blankShaBak.status, 0, "V25-MED-01: Blank sha256 on active artifact MUST fail closed on full backup!");
    } finally {
      fs.rmSync(tmpBak, { recursive: true, force: true });
    }

    // 3. V25-HIGH-05: Partial Meta 503 (account 200 OK while campaign/adset return 503) MUST mark Meta API_ERROR & preserve OPEN alerts!
    let metaPartialFail = false;
    const partialSrv = http.createServer((req, res) => {
      const url = req.url || "/";
      res.setHeader("Content-Type", "application/json");
      if (url.startsWith("/meta/")) {
        if (url.includes("level=account")) {
          res.statusCode = 200;
          res.end(JSON.stringify({ data: [{ spend: "500000", impressions: "9000", clicks: "120", actions: [], action_values: [] }] }));
          return;
        }
        if (metaPartialFail) {
          res.statusCode = 503;
          res.end(JSON.stringify({ error: { message: "Meta campaign/adset 503" } }));
          return;
        }
        if (url.includes("level=campaign")) {
          res.statusCode = 200;
          res.end(JSON.stringify({ data: [{ campaign_id: "mc-1", campaign_name: "Meta Burn", spend: "500000", impressions: "9000", clicks: "120", actions: [], action_values: [] }] }));
          return;
        }
        res.statusCode = 200;
        res.end(JSON.stringify({ data: [] }));
        return;
      }
      res.statusCode = 200;
      res.end(JSON.stringify({ data: [], error: 0, code: 0 }));
    });
    await new Promise<void>((resolve) => partialSrv.listen(0, "127.0.0.1", () => resolve()));
    const pPort = (partialSrv.address() as any).port;
    const savedEnv: Record<string, string | undefined> = {};
    const keysToSet: Record<string, string> = {
      NEXTAI_GROUP_ROOT: env.root,
      META_GRAPH_API_URL: `http://127.0.0.1:${pPort}/meta`,
      META_ADS_ACCESS_TOKEN: "tok-m",
      META_AD_ACCOUNT_ID: "act_99",
      MYSQL_PORT: "1",
    };
    const keysToClear = [
      "GOOGLE_ADS_DEVELOPER_TOKEN",
      "GOOGLE_ADS_ACCESS_TOKEN",
      "GOOGLE_ADS_CUSTOMER_ID",
      "TIKTOK_ADS_ACCESS_TOKEN",
      "TIKTOK_ADVERTISER_ID",
      "ZALO_ADS_ACCESS_TOKEN",
      "ZALO_ADS_ACCOUNT_ID",
      "PANCAKE_SHOP_ID",
      "PANCAKE_API_TOKEN",
    ];
    await closeAllPools();
    for (const k of [...Object.keys(keysToSet), ...keysToClear]) savedEnv[k] = process.env[k];
    for (const [k, v] of Object.entries(keysToSet)) process.env[k] = v;
    for (const k of keysToClear) delete process.env[k];

    try {
      const rOk = await runHourlyAdsWatchdogCycle({ triggeredBy: "TEST_PARTIAL_1", forceWriteReport: false });
      assert.equal(rOk.alerts_summary.critical_pause, 1);
      assert.equal(rOk.data_coverage?.safe_to_evaluate_all, false, "V25-LOW-01: 1/4 connected MUST NOT set safe_to_evaluate_all=true");

      // Now Meta account returns 200 while campaign/adset return 503!
      metaPartialFail = true;
      const rPart = await runHourlyAdsWatchdogCycle({ triggeredBy: "TEST_PARTIAL_2", forceWriteReport: false });
      const metaNet = rPart.networks.find((n) => n.network === "meta");
      assert.equal(metaNet?.status, "API_ERROR", "V25-HIGH-05: Partial Meta 503 on campaign/adset MUST set status=API_ERROR!");
      assert.equal(rPart.alerts_summary.carried_over_pending_reconciliation, 1, "V25-HIGH-05: Must preserve prior OPEN Meta alert!");
      assert.ok(!rPart.adjustment_plan.join(" ").includes("trong ngưỡng"));

      // V25-R2-MED-01: 2nd consecutive partial Meta 503 cycle MUST NOT duplicate the preserved Meta alert!
      const rPart2 = await runHourlyAdsWatchdogCycle({ triggeredBy: "TEST_PARTIAL_3", forceWriteReport: false });
      assert.equal(
        rPart2.alerts_summary.carried_over_pending_reconciliation,
        1,
        "V25-R2-MED-01: Consecutive partial Meta 503 cycles MUST deduplicate preserved alerts (1, never 2+)!"
      );
      assert.equal(rPart2.alerts.filter((a) => a.network === "meta").length, 1);

      // 4. V25-HIGH-06: hrHireAgent monotonic IDs (zero collision after deletion!) & V25-MED-02 + V25-R2-LOW-02 CEO crash-window dedup!
      const { hrHireAgent } = require(path.join(portalRoot, ".tmp-runtime-test", "src", "lib", "corp-service.js"));
      const spcnManifestPath = path.join(env.root, DEPT_A_REL, "department.manifest.json");
      const spcnMan = JSON.parse(fs.readFileSync(spcnManifestPath, "utf-8"));
      spcnMan.agents = [
        { id: "SPCN-AG-001", employee_code: "NV-AI-020", display_name: "Bích Trâm", department_id: DEPT_A_ID },
        // Gap simulating SPCN-AG-002 deleted while SPCN-AG-003 still exists (length = 2!)
        { id: "SPCN-AG-003", employee_code: "NV-AI-022", display_name: "Minh Anh", department_id: DEPT_A_ID },
      ];
      fs.writeFileSync(spcnManifestPath, JSON.stringify(spcnMan, null, 2), "utf-8");
      const hired = await hrHireAgent({
        department_id: DEPT_A_ID,
        display_name: "Ngọc Linh",
        codename: "NgocLinh_Dev",
        job_title: "QA Engineer",
      });
      assert.equal(hired.id, "SPCN-AG-004", "V25-HIGH-06: Must allocate monotonic SPCN-AG-004, NOT collide with SPCN-AG-003!");

      const { createChairmanRequest, createCeoAssignment } = require(path.join(portalRoot, ".tmp-runtime-test", "src", "lib", "work-service.js"));
      const tasksBeforeCascade = getDepartmentTasks(DEPT_A_ID).tasks.length;
      const cr1 = await createChairmanRequest({
        title: "CEO crash-window dedup req",
        description: "Test",
        auto_assign_departments: [DEPT_A_ID],
        auto_cascade_to_agents: true,
        source_idempotency_key: "ceo-req:crash-key-1",
      });
      const cr2 = await createChairmanRequest({
        title: "CEO crash-window dedup req",
        description: "Test",
        auto_assign_departments: [DEPT_A_ID],
        auto_cascade_to_agents: true,
        source_idempotency_key: "ceo-req:crash-key-1",
      });
      assert.equal(cr2.request.request_id, cr1.request.request_id, "V25-MED-02: createChairmanRequest MUST deduplicate on source_idempotency_key!");
      assert.equal(
        getDepartmentTasks(DEPT_A_ID).tasks.length,
        tasksBeforeCascade + 1,
        "V25-R2-LOW-02: Cascaded department task MUST also deduplicate (zero duplicate agent tasks)!"
      );

      const asg1 = await createCeoAssignment({
        department_id: DEPT_A_ID,
        title: "CEO asg crash-window dedup",
        source_idempotency_key: "ceo-asg:crash-key-2",
      });
      const asg2 = await createCeoAssignment({
        department_id: DEPT_A_ID,
        title: "CEO asg crash-window dedup",
        source_idempotency_key: "ceo-asg:crash-key-2",
      });
      assert.equal(asg2.assignment_id, asg1.assignment_id, "V25-MED-02: createCeoAssignment MUST deduplicate on source_idempotency_key!");
    } finally {
      await new Promise<void>((resolve) => partialSrv.close(() => resolve()));
      await closeAllPools();
      for (const [k, v] of Object.entries(savedEnv)) {
        if (v === undefined) delete process.env[k];
        else process.env[k] = v;
      }
    }
  });

  // =========================================================================
  // v2.6 CLOSURE SUITE (V26-01 .. V26-04) — ALL 7 BGS v2.5 RE-AUDIT FINDINGS
  // =========================================================================

  test("V26-01 (BGS P1 #1 & P1 #5): Failed backup preserves pre-existing good backup & notes byte-for-byte; full backup/restore fail closed on missing RUNTIME_ATTESTATION.key or missing task ledger", async () => {
    const env = makeFixtureEnv("v26-01-backup-hardening");
    cleanups.push(env.cleanup);
    const portalRoot = path.resolve(__dirname, "..", "..");
    const backupScript = path.join(portalRoot, "scripts", "runtime-backup-restore.mjs");
    const sharedOutDir = path.join(os.tmpdir(), `nextai-v26-01-shared-${Date.now()}`);
    const keyFailDir = path.join(os.tmpdir(), `nextai-v26-01-keyfail-${Date.now()}`);
    const ledgerFailDir = path.join(os.tmpdir(), `nextai-v26-01-ledgerfail-${Date.now()}`);
    const tamperedBundleDir = path.join(os.tmpdir(), `nextai-v26-01-tampered-${Date.now()}`);
    const restoreGoodRoot = path.join(os.tmpdir(), `nextai-v26-01-resgood-${Date.now()}`);
    const restoreTamperedRoot = path.join(os.tmpdir(), `nextai-v26-01-restamp-${Date.now()}`);
    const sha256File = (p: string) => crypto.createHash("sha256").update(fs.readFileSync(p)).digest("hex");

    try {
      const deptStore = JSON.parse(fs.readFileSync(env.deptATasksPath, "utf-8"));
      deptStore.tasks.unshift({
        task_id: "TASK-V26-DR",
        department_id: DEPT_A_ID,
        agent_id: "SPCN-AG-001",
        employee_code: EMP_A_ID,
        agent_display_name: "Bích Trâm",
        title: "v2.6 Full DR staging + key + task ledger verification",
        status: "IN_PROGRESS",
        task_revision: 1,
        record_version: 1,
        criteria_version: 1,
        required_checks: ["typecheck_pass"],
        required_artifact_roles: ["primary_report", "verification_log"],
      });
      fs.writeFileSync(env.deptATasksPath, JSON.stringify(deptStore, null, 2), "utf-8");

      getRuntimeAttestationSecret(env.root);
      const sub = env.coordinator.submitRun(env.principal, {
        task_id: "TASK-V26-DR",
        task_revision: 1,
        runtime: "mock",
        department_id: DEPT_A_ID,
        employee_id: EMP_A_ID,
        required_checks: ["typecheck_pass"],
        required_artifact_roles: ["primary_report", "verification_log"],
        prompt: "v2.6 DR backup hardening test",
        idempotency_key: "v26-01-dr",
      });
      const r = await env.coordinator.dispatchRun(sub.run.id, sub.command.id, sub.fencing_token);
      env.store.transitionRun(r.id, { run_state: "SUCCEEDED", acceptance_state: "PENDING" });

      const art1 = exportAndValidateArtifact(env.store, r.id, {
        output_relative_path: "BaoCaoV26DR_BichTram_PHONG-SPCN_03_12_2026.md",
        artifact_role: "primary_report",
        content: "# Báo cáo v2.6 DR\nNội dung đầy đủ để kiểm tra toàn vẹn backup/restore.\n",
      });
      const art2 = exportAndValidateArtifact(env.store, r.id, {
        output_relative_path: "VerificationLogV26DR_VerifierBot_PHONG-SPCN_03_12_2026.md",
        artifact_role: "verification_log",
        content: "# Verification Log v2.6\nPASS\n",
      });
      recordCheckReceiptForRun(env.store, env.principal, r.id, {
        check_name: "typecheck_pass",
        check_kind: "MACHINE",
        command: "tsc --noEmit",
        exit_code: 0,
        passed: true,
        artifact_sha256: art2.artifact.sha256,
        output_text: "TSC OK",
      });

      // 1. Capture a valid full backup into sharedOutDir + place operator-note.txt inside it
      const goodBak = JSON.parse(
        execFileSync(process.execPath, [backupScript, "backup", sharedOutDir, "--scope", "full", "--root", env.root], {
          cwd: portalRoot,
          encoding: "utf-8",
        })
      );
      assert.equal(goodBak.ok, true);
      assert.equal(goodBak.complete, true);
      assert.equal(goodBak.verified_machine_receipts, 1);
      assert.ok(goodBak.required_task_ledgers_count >= 2);
      assert.equal(goodBak.verified_task_ledgers_count, goodBak.required_task_ledgers_count);

      const notePath = path.join(sharedOutDir, "operator-note.txt");
      fs.writeFileSync(notePath, "KEEP-THIS-OPERATOR-NOTE-INTACT-v26", "utf-8");
      const origManifestHash = sha256File(path.join(sharedOutDir, "manifest.json"));
      const origDbHash = sha256File(path.join(sharedOutDir, "runtime_v2.sqlite"));
      const origNoteHash = sha256File(notePath);

      // 2. BGS P1 #1: Delete 1 required artifact on live disk, then run FAILING backup reusing SAME sharedOutDir!
      const art2Abs = path.join(env.root, art2.artifact.output_relative_path);
      const art2ContentBackup = fs.readFileSync(art2Abs);
      fs.unlinkSync(art2Abs);

      const failedReuse = spawnSync(
        process.execPath,
        [backupScript, "backup", sharedOutDir, "--scope", "full", "--root", env.root],
        { cwd: portalRoot, encoding: "utf-8" }
      );
      assert.notEqual(failedReuse.status, 0, "Failing backup reusing sharedOutDir MUST exit non-zero!");
      const failedReuseJson = JSON.parse(failedReuse.stderr || failedReuse.stdout || "{}");
      assert.equal(failedReuseJson.ok, false);
      assert.equal(failedReuseJson.complete, false);
      assert.equal(failedReuseJson.error, "INCOMPLETE_REQUIRED_ARTIFACTS");

      // Pre-existing good backup AND operator note MUST survive byte-for-byte with identical SHA-256 hashes!
      assert.equal(fs.existsSync(sharedOutDir), true, "BGS P1 #1: Pre-existing good backup directory MUST NOT be wiped!");
      assert.equal(sha256File(path.join(sharedOutDir, "manifest.json")), origManifestHash, "manifest.json SHA-256 must be unchanged!");
      assert.equal(sha256File(path.join(sharedOutDir, "runtime_v2.sqlite")), origDbHash, "runtime_v2.sqlite SHA-256 must be unchanged!");
      assert.equal(sha256File(notePath), origNoteHash, "operator-note.txt SHA-256 must be unchanged!");

      // And that preserved prior backup MUST still restore cleanly into a fresh root!
      const restoredGood = JSON.parse(
        execFileSync(process.execPath, [backupScript, "restore", sharedOutDir, "--root", restoreGoodRoot], {
          cwd: portalRoot,
          encoding: "utf-8",
        })
      );
      assert.equal(restoredGood.ok, true);
      assert.equal(restoredGood.complete, true);
      assert.equal(restoredGood.verified_machine_receipts, 1);

      // Restore deleted artifact file on live disk for next checks
      fs.writeFileSync(art2Abs, art2ContentBackup);

      // 3. BGS P1 #5 (Part A): Delete RUNTIME_ATTESTATION.key while MACHINE receipts exist -> backup --scope full MUST FAIL CLOSED!
      const keyPath = path.join(env.root, "00-BAO-CAO-CHU-TICH", "RUNTIME_ATTESTATION.key");
      const keyBackup = fs.readFileSync(keyPath);
      fs.unlinkSync(keyPath);

      const missingKeyRes = spawnSync(
        process.execPath,
        [backupScript, "backup", keyFailDir, "--scope", "full", "--root", env.root],
        { cwd: portalRoot, encoding: "utf-8" }
      );
      assert.notEqual(missingKeyRes.status, 0, "BGS P1 #5: backup --scope full MUST fail closed when RUNTIME_ATTESTATION.key is missing!");
      const missingKeyJson = JSON.parse(missingKeyRes.stderr || missingKeyRes.stdout || "{}");
      assert.equal(missingKeyJson.ok, false);
      assert.equal(missingKeyJson.complete, false);
      assert.equal(missingKeyJson.error, "MISSING_OR_INVALID_ATTESTATION_KEY");
      assert.ok(missingKeyJson.missing_files.includes("RUNTIME_ATTESTATION.key"));
      assert.equal(fs.existsSync(keyFailDir), false, "Failed backup must leave zero incomplete bundle at target!");

      // Restore key
      fs.writeFileSync(keyPath, keyBackup);

      // 4. BGS P1 #5 (Part B): Delete department agent_tasks.json -> backup --scope full MUST FAIL CLOSED naming exact missing ledger!
      const tasksBackup = fs.readFileSync(env.deptATasksPath);
      fs.unlinkSync(env.deptATasksPath);

      const missingLedgerRes = spawnSync(
        process.execPath,
        [backupScript, "backup", ledgerFailDir, "--scope", "full", "--root", env.root],
        { cwd: portalRoot, encoding: "utf-8" }
      );
      assert.notEqual(missingLedgerRes.status, 0, "BGS P1 #5: backup --scope full MUST fail closed when required agent_tasks.json is missing!");
      const missingLedgerJson = JSON.parse(missingLedgerRes.stderr || missingLedgerRes.stdout || "{}");
      assert.equal(missingLedgerJson.ok, false);
      assert.equal(missingLedgerJson.complete, false);
      assert.equal(missingLedgerJson.error, "INCOMPLETE_REQUIRED_TASK_LEDGERS");
      assert.ok(
        Array.isArray(missingLedgerJson.missing_task_ledgers) &&
          missingLedgerJson.missing_task_ledgers.some((m: any) => String(m.ledger_path).includes("agent_tasks.json"))
      );
      assert.equal(fs.existsSync(ledgerFailDir), false);

      // Restore tasks file
      fs.writeFileSync(env.deptATasksPath, tasksBackup);

      // 5. BGS P1 #5 (Part C): Restore of full bundle missing agent_tasks.json MUST ALSO FAIL CLOSED before swap!
      fs.cpSync(sharedOutDir, tamperedBundleDir, { recursive: true });
      const tampManPath = path.join(tamperedBundleDir, "manifest.json");
      const tampMan = JSON.parse(fs.readFileSync(tampManPath, "utf-8"));
      const taskLedgerKey = Object.keys(tampMan.business_files || {}).find((k) => k.endsWith("YEU-CAU/agent_tasks.json") && k.includes("KHỐI SẢN PHẨM"));
      assert.ok(taskLedgerKey, "Full bundle must contain department agent_tasks.json");
      delete tampMan.business_files[taskLedgerKey!];
      fs.writeFileSync(tampManPath, JSON.stringify(tampMan, null, 2), "utf-8");
      fs.unlinkSync(path.join(tamperedBundleDir, "business", taskLedgerKey!));

      const tampRestore = spawnSync(
        process.execPath,
        [backupScript, "restore", tamperedBundleDir, "--root", restoreTamperedRoot],
        { cwd: portalRoot, encoding: "utf-8" }
      );
      assert.notEqual(tampRestore.status, 0, "BGS P1 #5: restore of full bundle missing agent_tasks.json MUST fail closed!");
      assert.ok(
        /INCOMPLETE_REQUIRED_TASK_LEDGERS|agent_tasks\.json/i.test(`${tampRestore.stdout}\n${tampRestore.stderr}`),
        `Expected INCOMPLETE_REQUIRED_TASK_LEDGERS diagnostic, got: ${tampRestore.stderr}`
      );
      assert.equal(fs.existsSync(path.join(restoreTamperedRoot, "00-BAO-CAO-CHU-TICH", "runtime_v2.sqlite")), false);
    } finally {
      for (const d of [sharedOutDir, keyFailDir, ledgerFailDir, tamperedBundleDir, restoreGoodRoot, restoreTamperedRoot]) {
        try { fs.rmSync(d, { recursive: true, force: true }); } catch {}
      }
    }
  });

  test("V26-02 (BGS P1 #2 — Verifier TypeScript & Declared Suite Coverage): Catches failing *.test.ts alongside passing JS test, blocks PASSED acceptance (422), passes when fixed, and fails closed on unsupported runners (vitest)", async () => {
    const env = makeFixtureEnv("v26-02-verifier-ts");
    cleanups.push(env.cleanup);
    const portalRoot = path.resolve(__dirname, "..", "..");
    const verifierScript = path.join(portalRoot, "scripts", "runtime-verifier.mjs");

    // 1. Create product workspace with passing JS test + FAILING TypeScript test (`tests/invoice.test.ts`)!
    const tsWs = createIsolatedWorkspace(env.store, {
      task_id: "TASK-V26-TS",
      department_id: DEPT_A_ID,
      kind: "ARTIFACT_DIR",
    });
    fs.mkdirSync(path.join(tsWs.canonical_path, "src"), { recursive: true });
    fs.mkdirSync(path.join(tsWs.canonical_path, "tests"), { recursive: true });
    fs.writeFileSync(
      path.join(tsWs.canonical_path, "tsconfig.json"),
      JSON.stringify(
        {
          compilerOptions: {
            target: "ES2022",
            module: "CommonJS",
            moduleResolution: "Node",
            strict: true,
            esModuleInterop: true,
            skipLibCheck: true,
            noEmit: true,
          },
          include: ["src/**/*", "tests/**/*"],
        },
        null,
        2
      ),
      "utf-8"
    );
    fs.writeFileSync(
      path.join(tsWs.canonical_path, "src", "invoice.ts"),
      `export function calcTotal(items: number[]): number {\n  return items.reduce((sum, n) => sum + n, 0);\n}\n`,
      "utf-8"
    );
    // Passing JS unit test (previously hid the failing TS test!)
    fs.writeFileSync(
      path.join(tsWs.canonical_path, "tests", "runtime-unit.test.mjs"),
      `import test from "node:test";\nimport assert from "node:assert/strict";\ntest("js smoke passes", () => { assert.equal(1 + 1, 2); });\n`,
      "utf-8"
    );
    // FAILING TypeScript product test!
    const tsTestPath = path.join(tsWs.canonical_path, "tests", "invoice.test.ts");
    fs.writeFileSync(
      tsTestPath,
      `import test from "node:test";\nimport assert from "node:assert/strict";\nimport { calcTotal } from "../src/invoice";\n\ntest("invoice handles negative adjustment", () => {\n  assert.equal(calcTotal([10, -3]), 13);\n});\n`,
      "utf-8"
    );

    const deptStore = JSON.parse(fs.readFileSync(env.deptATasksPath, "utf-8"));
    deptStore.tasks.unshift(
      {
        task_id: "TASK-V26-TS",
        department_id: DEPT_A_ID,
        agent_id: "SPCN-AG-001",
        employee_code: EMP_A_ID,
        agent_display_name: "Bích Trâm",
        title: "Verify product TS tests alongside JS test",
        status: "IN_PROGRESS",
        task_revision: 1,
        record_version: 1,
        criteria_version: 1,
        required_checks: ["typecheck_pass", "unit_tests_pass"],
        required_artifact_roles: ["primary_report", "verification_log"],
      },
      {
        task_id: "TASK-V26-VITEST",
        department_id: DEPT_A_ID,
        agent_id: "SPCN-AG-001",
        employee_code: EMP_A_ID,
        agent_display_name: "Bích Trâm",
        title: "Fail closed on unsupported vitest runner",
        status: "IN_PROGRESS",
        task_revision: 1,
        record_version: 1,
        criteria_version: 1,
        required_checks: ["unit_tests_pass"],
        required_artifact_roles: ["primary_report", "verification_log"],
      }
    );
    fs.writeFileSync(env.deptATasksPath, JSON.stringify(deptStore, null, 2), "utf-8");

    // Attempt 1: Failing TS test -> Verifier MUST record unit_tests_pass = false & Acceptance API MUST reject PASSED (422)!
    const sub1 = env.coordinator.submitRun(env.principal, {
      task_id: "TASK-V26-TS",
      task_revision: 1,
      runtime: "mock",
      department_id: DEPT_A_ID,
      employee_id: EMP_A_ID,
      workspace_id: tsWs.id,
      required_checks: ["typecheck_pass", "unit_tests_pass"],
      required_artifact_roles: ["primary_report", "verification_log"],
      prompt: "Run TS product suite",
      idempotency_key: "v26-02-ts-fail",
    });
    const r1 = await env.coordinator.dispatchRun(sub1.run.id, sub1.command.id, sub1.fencing_token);
    env.store.transitionRun(r1.id, { run_state: "SUCCEEDED", acceptance_state: "PENDING" });
    exportAndValidateArtifact(env.store, r1.id, {
      output_relative_path: "BaoCaoInvoiceV26_BichTram_PHONG-SPCN_03_12_2026.md",
      artifact_role: "primary_report",
      content: "# Bao cao Invoice v2.6\nNoi dung day du.\n",
    });

    const verFailJson = JSON.parse(
      execFileSync(process.execPath, [verifierScript, "--run-id", r1.id, "--root", env.root], {
        cwd: portalRoot,
        encoding: "utf-8",
      })
    );
    assert.equal(verFailJson.ok, true);
    assert.equal(
      verFailJson.all_machine_checks_passed,
      false,
      "BGS P1 #2: Verifier MUST fail machine checks when workspace has failing tests/invoice.test.ts!"
    );
    const tcRec1 = (verFailJson.receipts || []).find((c: any) => c.check_name === "typecheck_pass");
    const utRec1 = (verFailJson.receipts || []).find((c: any) => c.check_name === "unit_tests_pass");
    assert.equal(tcRec1?.passed, true, "typecheck_pass should succeed on valid TS syntax/types");
    assert.equal(utRec1?.passed, false, "BGS P1 #2: unit_tests_pass MUST FAIL when tests/invoice.test.ts fails!");
    assert.notEqual(utRec1?.exit_code, 0);
    const vlog1 = (verFailJson.artifacts_created || []).find((a: any) => a.artifact_role === "verification_log");
    assert.ok(vlog1, "verification_log artifact must be emitted");
    const vlog1Txt = fs.readFileSync(path.join(env.root, vlog1.output_relative_path), "utf-8");
    assert.ok(vlog1Txt.includes("invoice.test.ts"), "Verification log must show tests/invoice.test.ts was executed!");

    assert.throws(
      () => submitAcceptanceDecision(env.store, env.principal, r1.id, { decision: "PASSED", criteria_version: 1 }),
      (err: any) => err instanceof RuntimeApiError && err.httpStatus === 422,
      "BGS P1 #2: Acceptance API MUST reject PASSED (422) when TS product test failed!"
    );

    // Attempt 2: Fix invoice.test.ts (`7` instead of `13`) -> tree_digest changes -> re-running verifier on r1 MUST PASS & unlock PASSED acceptance!
    fs.writeFileSync(
      tsTestPath,
      `import test from "node:test";\nimport assert from "node:assert/strict";\nimport { calcTotal } from "../src/invoice";\n\ntest("invoice handles negative adjustment", () => {\n  assert.equal(calcTotal([10, -3]), 7);\n});\n`,
      "utf-8"
    );
    const verPass = JSON.parse(
      execFileSync(process.execPath, [verifierScript, "--run-id", r1.id, "--root", env.root], {
        cwd: portalRoot,
        encoding: "utf-8",
      })
    );
    assert.equal(verPass.all_machine_checks_passed, true, "Fixed TS + JS suite MUST pass cleanly!");
    assert.notEqual(verPass.tree_digest, verFailJson.tree_digest, "Editing invoice.test.ts MUST advance tree_digest!");
    const accPass = submitAcceptanceDecision(env.store, env.principal, r1.id, { decision: "PASSED", criteria_version: 1 });
    assert.equal(accPass.run.acceptance_state, "PASSED");

    // 2. Unsupported declared runner (`vitest run`) MUST fail closed even if a passing JS test exists!
    const vitestWs = createIsolatedWorkspace(env.store, {
      task_id: "TASK-V26-VITEST",
      department_id: DEPT_A_ID,
      kind: "ARTIFACT_DIR",
    });
    fs.mkdirSync(path.join(vitestWs.canonical_path, "tests"), { recursive: true });
    fs.writeFileSync(
      path.join(vitestWs.canonical_path, "package.json"),
      JSON.stringify({ name: "vitest-app", scripts: { test: "vitest run" } }, null, 2),
      "utf-8"
    );
    fs.writeFileSync(
      path.join(vitestWs.canonical_path, "tests", "ok.test.mjs"),
      `import test from "node:test";\nimport assert from "node:assert/strict";\ntest("dummy", () => { assert.equal(1, 1); });\n`,
      "utf-8"
    );
    const sub3 = env.coordinator.submitRun(env.principal, {
      task_id: "TASK-V26-VITEST",
      task_revision: 1,
      runtime: "mock",
      department_id: DEPT_A_ID,
      employee_id: EMP_A_ID,
      workspace_id: vitestWs.id,
      required_checks: ["unit_tests_pass"],
      required_artifact_roles: ["primary_report", "verification_log"],
      prompt: "Unsupported vitest runner check",
      idempotency_key: "v26-02-vitest",
    });
    const r3 = await env.coordinator.dispatchRun(sub3.run.id, sub3.command.id, sub3.fencing_token);
    env.store.transitionRun(r3.id, { run_state: "SUCCEEDED", acceptance_state: "PENDING" });
    exportAndValidateArtifact(env.store, r3.id, {
      output_relative_path: "BaoCaoVitestV26_BichTram_PHONG-SPCN_03_12_2026.md",
      artifact_role: "primary_report",
      content: "# Bao cao Vitest v2.6\nNoi dung.\n",
    });
    const verVitestJson = JSON.parse(
      execFileSync(process.execPath, [verifierScript, "--run-id", r3.id, "--root", env.root], {
        cwd: portalRoot,
        encoding: "utf-8",
      })
    );
    assert.equal(verVitestJson.ok, true);
    assert.equal(verVitestJson.all_machine_checks_passed, false, "BGS P1 #2: Workspace with unsupported runner (vitest) MUST fail closed!");
    const vitestLogArt = (verVitestJson.artifacts_created || []).find((a: any) => a.artifact_role === "verification_log");
    assert.ok(vitestLogArt);
    const vitestLog = fs.readFileSync(path.join(env.root, vitestLogArt.output_relative_path), "utf-8");
    assert.ok(/vitest/i.test(vitestLog), "Verification log must name unsupported runner 'vitest'!");
    assert.throws(
      () => submitAcceptanceDecision(env.store, env.principal, r3.id, { decision: "PASSED", criteria_version: 1 }),
      (err: any) => err instanceof RuntimeApiError && err.httpStatus === 422,
      "Acceptance API MUST reject PASSED when unsupported runner failed closed!"
    );
  });

  test("V26-03 (BGS P1 #3, P1 #4, P2 #6 — Watchdog Hardening): POS cancelled orders block SCALE_UP & surface separate metrics; Google explicit rev=0 triggers CRITICAL_PAUSE vs missing rev field warning; APPROVED_PAUSE survives PARTIAL_DEGRADED", async () => {
    const env = makeFixtureEnv("v26-03-watchdog");
    cleanups.push(env.cleanup);
    const portalRoot = path.resolve(__dirname, "..", "..");
    const {
      runHourlyAdsWatchdogCycle,
      acknowledgeHourlyAdsAlert,
      getAdsWatchdogOverview,
    } = require(path.join(portalRoot, ".tmp-runtime-test", "src", "lib", "ads-watchdog-service.js"));
    const { closeAllPools } = require(path.join(portalRoot, ".tmp-runtime-test", "src", "lib", "db.js"));

    let scenarioMode: "pos_cancel_and_google" | "ack_cycle_1" | "ack_cycle_2_partial" | "ack_cycle_3_escalate" =
      "pos_cancel_and_google";

    const mockSrv = http.createServer((req, res) => {
      const url = req.url || "/";
      res.setHeader("Content-Type", "application/json");

      if (url.startsWith("/meta/")) {
        if (scenarioMode === "pos_cancel_and_google") {
          if (url.includes("level=account")) {
            res.end(
              JSON.stringify({
                data: [
                  {
                    spend: "800000",
                    impressions: "15000",
                    clicks: "300",
                    actions: [{ action_type: "omni_purchase", value: "2" }],
                    action_values: [{ action_type: "omni_purchase", value: "3000000" }],
                  },
                ],
              })
            );
            return;
          }
          if (url.includes("level=campaign")) {
            res.end(
              JSON.stringify({
                data: [
                  {
                    campaign_id: "cmp_cancel_1",
                    campaign_name: "Meta Dam Noel (All POS Cancelled)",
                    spend: "800000",
                    impressions: "15000",
                    clicks: "300",
                    actions: [{ action_type: "omni_purchase", value: "2" }],
                    action_values: [{ action_type: "omni_purchase", value: "3000000" }],
                  },
                ],
              })
            );
            return;
          }
          if (url.includes("level=adset")) {
            res.end(
              JSON.stringify({
                data: [
                  {
                    campaign_id: "cmp_cancel_1",
                    campaign_name: "Meta Dam Noel (All POS Cancelled)",
                    adset_id: "adset_cancel_1",
                    adset_name: "Adset Nu 25-34",
                    spend: "800000",
                    impressions: "15000",
                    clicks: "300",
                    actions: [{ action_type: "omni_purchase", value: "2" }],
                    action_values: [{ action_type: "omni_purchase", value: "3000000" }],
                  },
                ],
              })
            );
            return;
          }
          if (url.includes("level=ad")) {
            res.end(
              JSON.stringify({
                data: [
                  {
                    ad_id: "ad_cancel_101",
                    campaign_id: "cmp_cancel_1",
                    campaign_name: "Meta Dam Noel (All POS Cancelled)",
                    adset_id: "adset_cancel_1",
                  },
                ],
              })
            );
            return;
          }
        }

        // Ack persistence scenario
        const burnSpend = scenarioMode === "ack_cycle_3_escalate" ? "1300000" : "900000";
        if (url.includes("level=account")) {
          res.end(JSON.stringify({ data: [{ spend: burnSpend, impressions: "10000", clicks: "120", actions: [], action_values: [] }] }));
          return;
        }
        if (url.includes("level=campaign")) {
          res.end(
            JSON.stringify({
              data: [
                {
                  campaign_id: "cmp_ack_1",
                  campaign_name: "Meta Burn Ack Test",
                  spend: burnSpend,
                  impressions: "10000",
                  clicks: "120",
                  actions: [],
                  action_values: [],
                },
              ],
            })
          );
          return;
        }
        if (url.includes("level=adset")) {
          if (scenarioMode === "ack_cycle_2_partial") {
            res.statusCode = 503;
            res.end(JSON.stringify({ error: { message: "Meta adset transient 503" } }));
            return;
          }
          res.end(
            JSON.stringify({
              data: [
                {
                  campaign_id: "cmp_ack_1",
                  campaign_name: "Meta Burn Ack Test",
                  adset_id: "adset_ack_1",
                  adset_name: "Adset Burn Ack",
                  spend: burnSpend,
                  impressions: "10000",
                  clicks: "120",
                  actions: [],
                  action_values: [],
                },
              ],
            })
          );
          return;
        }
        res.end(JSON.stringify({ data: [] }));
        return;
      }

      if (url.startsWith("/pancake/")) {
        if (scenarioMode === "pos_cancel_and_google") {
          res.end(
            JSON.stringify({
              total_pages: 1,
              data: [
                { id: "POS-CANC-1", status: 6, ad_id: "ad_cancel_101", total_price_after_sub_discount: 1500000, items: [{ id: 1 }] },
                { id: "POS-CANC-2", status: 6, ad_id: "ad_cancel_101", total_price_after_sub_discount: 1500000, items: [{ id: 1 }] },
              ],
            })
          );
          return;
        }
        res.end(JSON.stringify({ total_pages: 1, data: [] }));
        return;
      }

      if (url.startsWith("/google/")) {
        if (scenarioMode === "pos_cancel_and_google") {
          res.end(
            JSON.stringify([
              {
                results: [
                  {
                    campaign: { id: "g_cmp_1", name: "Google Explicit Zero Rev" },
                    adGroup: { id: "g_ag_zero", name: "AG Explicit Rev 0" },
                    metrics: { costMicros: "800000000000", impressions: "5000", clicks: "120", conversions: 2, conversionsValue: 0 },
                  },
                  {
                    campaign: { id: "g_cmp_2", name: "Google Low Rev" },
                    adGroup: { id: "g_ag_low", name: "AG Low Rev 80k" },
                    metrics: { costMicros: "800000000000", impressions: "5000", clicks: "120", conversions: 2, conversionsValue: 80000 },
                  },
                  {
                    campaign: { id: "g_cmp_3", name: "Google Missing Rev Field" },
                    adGroup: { id: "g_ag_missing", name: "AG Missing Rev Field" },
                    metrics: { costMicros: "800000000000", impressions: "5000", clicks: "120", conversions: 2 },
                  },
                ],
              },
            ])
          );
          return;
        }
        res.end(JSON.stringify([]));
        return;
      }

      res.end(JSON.stringify({ data: [], error: 0, code: 0 }));
    });

    await new Promise<void>((resolve) => mockSrv.listen(0, "127.0.0.1", () => resolve()));
    const port = (mockSrv.address() as any).port;
    const savedEnv: Record<string, string | undefined> = {};
    const keysToSet: Record<string, string> = {
      NEXTAI_GROUP_ROOT: env.root,
      META_GRAPH_API_URL: `http://127.0.0.1:${port}/meta`,
      META_ADS_ACCESS_TOKEN: "tok-meta",
      META_AD_ACCOUNT_ID: "act_v26",
      PANCAKE_API_URL: `http://127.0.0.1:${port}/pancake`,
      PANCAKE_SHOP_ID: "shop_v26",
      PANCAKE_API_TOKEN: "tok-pos",
      GOOGLE_ADS_API_URL: `http://127.0.0.1:${port}/google`,
      GOOGLE_ADS_DEVELOPER_TOKEN: "dev-tok",
      GOOGLE_ADS_ACCESS_TOKEN: "g-tok",
      GOOGLE_ADS_CUSTOMER_ID: "cust-v26",
      MYSQL_PORT: "1",
    };
    const keysToClear = ["TIKTOK_ADS_ACCESS_TOKEN", "TIKTOK_ADVERTISER_ID", "ZALO_ADS_ACCESS_TOKEN", "ZALO_ADS_ACCOUNT_ID"];
    await closeAllPools();
    for (const k of [...Object.keys(keysToSet), ...keysToClear]) savedEnv[k] = process.env[k];
    for (const [k, v] of Object.entries(keysToSet)) process.env[k] = v;
    for (const k of keysToClear) delete process.env[k];

    try {
      // 1. BGS P1 #3 & P1 #4: Run cycle with POS-cancelled Meta orders + 3 Google revenue cases
      const run1 = await runHourlyAdsWatchdogCycle({ triggeredBy: "TEST_V26_POS_GOOGLE", forceWriteReport: true });

      // P1 #3 assertions: SCALE_UP MUST BE BLOCKED when POS says matched orders were cancelled!
      assert.equal(run1.alerts_summary.scale_up, 0, "BGS P1 #3: MUST NOT recommend SCALE_UP when matched POS orders are CANCELLED!");
      assert.equal(run1.alerts.some((a: any) => a.severity === "SCALE_UP"), false);
      const metaCampAlert = run1.alerts.find((a: any) => a.network === "meta" && a.level === "CAMPAIGN" && a.campaign_id === "cmp_cancel_1");
      const metaAdsetAlert = run1.alerts.find((a: any) => a.network === "meta" && a.level === "ADSET" && a.adset_id === "adset_cancel_1");
      assert.ok(metaCampAlert, "Meta campaign conflict alert must exist");
      assert.ok(metaAdsetAlert, "Meta adset conflict alert must exist");
      assert.equal(metaCampAlert.severity, "WARN_ADJUST");
      assert.equal(metaCampAlert.pos_meta_conflict, true);
      assert.equal(metaCampAlert.pending_reconciliation, true);
      assert.equal(metaCampAlert.meta_pixel_orders, 2);
      assert.equal(metaCampAlert.meta_pixel_revenue_vnd, 3_000_000);
      assert.equal(metaCampAlert.pos_confirmed_orders, 0);
      assert.equal(metaCampAlert.pos_confirmed_revenue_vnd, 0);
      assert.equal(metaCampAlert.pos_cancelled_orders, 2);
      assert.equal(metaCampAlert.pos_cancelled_revenue_vnd, 3_000_000);
      assert.equal(metaAdsetAlert.severity, "WARN_ADJUST");
      assert.equal(metaAdsetAlert.pos_meta_conflict, true);
      assert.equal(metaAdsetAlert.pos_cancelled_orders, 2);
      assert.equal(run1.pos_store_summary?.meta_attributed_cancelled_orders, 2);

      // P1 #4 assertions: Google explicit rev=0 -> CRITICAL_PAUSE; low rev 80k -> CRITICAL_PAUSE; missing field -> WARN_ADJUST revenue_missing!
      const gZero = run1.alerts.find((a: any) => a.network === "google" && a.adset_id === "g_ag_zero");
      const gLow = run1.alerts.find((a: any) => a.network === "google" && a.adset_id === "g_ag_low");
      const gMissing = run1.alerts.find((a: any) => a.network === "google" && a.adset_id === "g_ag_missing");
      assert.equal(gZero?.severity, "CRITICAL_PAUSE", "BGS P1 #4: Explicit revenue=0 (ROAS 0) MUST trigger CRITICAL_PAUSE!");
      assert.equal(gZero?.roas, 0);
      assert.equal(gLow?.severity, "CRITICAL_PAUSE", "Low revenue 80,000 (ROAS 0.1) MUST trigger CRITICAL_PAUSE!");
      assert.equal(gLow?.roas, 0.1);
      assert.equal(gMissing?.severity, "WARN_ADJUST", "BGS P1 #4: Missing conversionsValue field MUST emit WARN_ADJUST reconciliation warning!");
      assert.equal(gMissing?.revenue_missing, true);
      assert.equal(gMissing?.pending_reconciliation, true);

      // 2. BGS P2 #6: Operator acknowledges campaign alert as APPROVED_PAUSE -> survives PARTIAL_DEGRADED poll!
      scenarioMode = "ack_cycle_1";
      const ackRun1 = await runHourlyAdsWatchdogCycle({ triggeredBy: "TEST_V26_ACK_1", forceWriteReport: false });
      const cmpAlert1 = ackRun1.alerts.find((a: any) => a.campaign_id === "cmp_ack_1" && a.level === "CAMPAIGN");
      const adsetAlert1 = ackRun1.alerts.find((a: any) => a.adset_id === "adset_ack_1" && a.level === "ADSET");
      assert.equal(cmpAlert1?.status, "OPEN");
      assert.equal(adsetAlert1?.status, "OPEN");

      const acked = acknowledgeHourlyAdsAlert({
        alert_id: cmpAlert1.alert_id,
        status: "APPROVED_PAUSE",
        actor: "Giám đốc Marketing",
        note: "Đã duyệt tắt campaign lúc 11:15",
      });
      assert.equal(acked.status, "APPROVED_PAUSE");

      // Next poll: Meta adset endpoint returns 503 (PARTIAL_DEGRADED), campaign endpoint still returns 200 with same 900k spend!
      scenarioMode = "ack_cycle_2_partial";
      const ackRun2 = await runHourlyAdsWatchdogCycle({ triggeredBy: "TEST_V26_ACK_2_PARTIAL", forceWriteReport: false });
      assert.equal(ackRun2.data_coverage?.status, "PARTIAL_DEGRADED");
      const cmpAlert2 = ackRun2.alerts.find((a: any) => a.campaign_id === "cmp_ack_1" && a.level === "CAMPAIGN");
      const adsetAlert2 = ackRun2.alerts.find((a: any) => a.adset_id === "adset_ack_1" && a.level === "ADSET");
      assert.equal(cmpAlert2?.alert_id, cmpAlert1.alert_id, "BGS P2 #6: Original alert_id MUST be preserved!");
      assert.equal(cmpAlert2?.status, "APPROVED_PAUSE", "BGS P2 #6: APPROVED_PAUSE MUST NOT be reset to OPEN!");
      assert.equal(cmpAlert2?.acknowledged_by, "Giám đốc Marketing");
      assert.equal(cmpAlert2?.ack_note, "Đã duyệt tắt campaign lúc 11:15");
      assert.equal(adsetAlert2?.stale_due_to_api_error, true, "Errored adset alert must be preserved pending reconciliation!");

      // Verify persisted overview active_alerts ALSO keeps APPROVED_PAUSE!
      const ov = getAdsWatchdogOverview();
      const persistedCmp = ov.hourly.active_alerts.find((a: any) => a.campaign_id === "cmp_ack_1" && a.level === "CAMPAIGN");
      assert.equal(persistedCmp?.status, "APPROVED_PAUSE");
      assert.equal(persistedCmp?.ack_note, "Đã duyệt tắt campaign lúc 11:15");

      // Next poll: Spend escalates significantly (+400k, +44%) AFTER APPROVED_PAUSE -> explicit reopen triggers!
      scenarioMode = "ack_cycle_3_escalate";
      const ackRun3 = await runHourlyAdsWatchdogCycle({ triggeredBy: "TEST_V26_ACK_3_REOPEN", forceWriteReport: false });
      const cmpAlert3 = ackRun3.alerts.find((a: any) => a.campaign_id === "cmp_ack_1" && a.level === "CAMPAIGN");
      assert.equal(cmpAlert3?.status, "OPEN", "Explicit spend escalation after APPROVED_PAUSE must reopen alert!");
      assert.equal(cmpAlert3?.previous_status, "APPROVED_PAUSE");
      assert.ok(String(cmpAlert3?.reopen_reason || "").includes("APPROVED_PAUSE") || String(cmpAlert3?.reopen_reason || "").includes("TẮT"));
    } finally {
      await new Promise<void>((resolve) => mockSrv.close(() => resolve()));
      await closeAllPools();
      for (const [k, v] of Object.entries(savedEnv)) {
        if (v === undefined) delete process.env[k];
        else process.env[k] = v;
      }
    }
  });

  test("V26-04 (BGS P2 #7 — HR Team Move & Department Transfer Sync in JSON_FALLBACK): Keeps manifest, team_id, lead_agent_id, employee_profiles, HR master roster, Office DTO & Watchdog leads 100% consistent with ZERO duplicate agent IDs", async () => {
    const env = makeFixtureEnv("v26-04-hr-sync");
    cleanups.push(env.cleanup);
    const portalRoot = path.resolve(__dirname, "..", "..");
    const { hrUpdateAgent, getAllAgentsMaster } = require(path.join(portalRoot, ".tmp-runtime-test", "src", "lib", "corp-service.js"));
    const {
      listOfficeDepartmentsWithStaff,
      updateOfficeDepartment,
    } = require(path.join(portalRoot, ".tmp-runtime-test", "src", "lib", "org-management-service.js"));
    const { resolveMarketingTeamLeads } = require(path.join(portalRoot, ".tmp-runtime-test", "src", "lib", "ads-watchdog-service.js"));
    const { closeAllPools } = require(path.join(portalRoot, ".tmp-runtime-test", "src", "lib", "db.js"));

    const mktManifestPath = path.join(env.root, DEPT_B_REL, "department.manifest.json");
    const spcnManifestPath = path.join(env.root, DEPT_A_REL, "department.manifest.json");
    const hrRosterPath = path.join(env.root, "TỔNG GIÁM ĐỐC (CEO)", "PHÒNG NHÂN SỰ", "SAN-PHAM", "HR_AGENT_ROSTER_MASTER.json");
    fs.mkdirSync(path.dirname(hrRosterPath), { recursive: true });

    const mktAgents = [
      {
        id: "MKT-AG-001",
        employee_code: "NV-AI-030",
        display_name: "Phúc Lâm",
        name: "PhucLam",
        job_title: "Giám đốc Marketing",
        level: "Director",
        team: "Ban Chỉ Huy Marketing",
        team_id: "mkt-team-director",
        department_id: DEPT_B_ID,
        department_name: "Phòng Marketing",
        department_code: "MKT",
        ai_provider: "openai",
        ai_model: "gpt-5",
      },
      {
        id: "MKT-AG-035",
        employee_code: "NV-AI-035",
        display_name: "Bích Ngọc",
        name: "BichNgoc",
        job_title: "Trưởng nhóm Quảng Cáo",
        level: "Lead",
        team: "Nhóm Quảng Cáo",
        team_id: "mkt-team-ads",
        department_id: DEPT_B_ID,
        department_name: "Phòng Marketing",
        department_code: "MKT",
        ai_provider: "google",
        ai_model: "gemini-2.5-flash",
      },
      {
        id: "MKT-AG-036",
        employee_code: "NV-AI-036",
        display_name: "Quốc Bảo",
        name: "QuocBao",
        job_title: "Chuyên viên Quảng Cáo",
        level: "Specialist",
        team: "Nhóm Quảng Cáo",
        team_id: "mkt-team-ads",
        department_id: DEPT_B_ID,
        department_name: "Phòng Marketing",
        department_code: "MKT",
        ai_provider: "google",
        ai_model: "gemini-2.5-flash",
      },
    ];
    fs.writeFileSync(
      mktManifestPath,
      JSON.stringify(
        {
          id: DEPT_B_ID,
          code: "MKT",
          name: "Phòng Marketing",
          teams_structure: [
            { id: "mkt-team-director", name: "Ban Chỉ Huy Marketing", lead_agent_id: "MKT-AG-001" },
            { id: "mkt-team-ads", name: "Nhóm Quảng Cáo", lead_agent_id: "MKT-AG-035" },
            { id: "mkt-team-rnd", name: "Nhóm Nghiên Cứu & Tìm Kiếm (RnD)" },
          ],
          director_profile: {
            agent_id: "MKT-AG-001",
            employee_code: "NV-AI-030",
            display_name: "Phúc Lâm",
            job_title: "Giám đốc Marketing",
          },
          employee_profiles: [
            {
              agent_id: "MKT-AG-035",
              employee_code: "NV-AI-035",
              display_name: "Bích Ngọc",
              job_title: "Trưởng nhóm Quảng Cáo",
              team: "Nhóm Quảng Cáo",
              team_id: "mkt-team-ads",
            },
            {
              agent_id: "MKT-AG-036",
              employee_code: "NV-AI-036",
              display_name: "Quốc Bảo",
              job_title: "Chuyên viên Quảng Cáo",
              team: "Nhóm Quảng Cáo",
              team_id: "mkt-team-ads",
            },
          ],
          agents: mktAgents,
        },
        null,
        2
      ),
      "utf-8"
    );

    const spcnBase = JSON.parse(fs.readFileSync(spcnManifestPath, "utf-8"));
    spcnBase.employee_profiles = [];
    fs.writeFileSync(spcnManifestPath, JSON.stringify(spcnBase, null, 2), "utf-8");

    fs.writeFileSync(
      hrRosterPath,
      JSON.stringify(
        {
          total_agents: mktAgents.length + spcnBase.agents.length,
          agents: [...spcnBase.agents, ...mktAgents],
        },
        null,
        2
      ),
      "utf-8"
    );

    const origRoot = process.env.NEXTAI_GROUP_ROOT;
    const origPort = process.env.MYSQL_PORT;
    await closeAllPools();
    process.env.NEXTAI_GROUP_ROOT = env.root;
    process.env.MYSQL_PORT = "1"; // Force JSON_FALLBACK (no MySQL, no corporate_engine.py)

    try {
      // 1. Same-department HR team move: Ads -> RnD
      const moved = await hrUpdateAgent("MKT-AG-035", {
        team: "Nhóm Nghiên Cứu & Tìm Kiếm (RnD)",
        job_title: "Trưởng nhóm RnD",
      });
      assert.equal(moved.team, "Nhóm Nghiên Cứu & Tìm Kiếm (RnD)");
      assert.equal((moved as any).team_id, "mkt-team-rnd", "BGS P2 #7: team_id MUST recompute to mkt-team-rnd!");

      const mktAfterMove = JSON.parse(fs.readFileSync(mktManifestPath, "utf-8"));
      const adsStruct = mktAfterMove.teams_structure.find((t: any) => t.id === "mkt-team-ads");
      assert.equal(adsStruct.lead_agent_id, undefined, "BGS P2 #7: Stale lead_agent_id MUST be cleared when lead leaves team!");
      const epMoved = mktAfterMove.employee_profiles.find((ep: any) => ep.agent_id === "MKT-AG-035");
      assert.equal(epMoved?.team, "Nhóm Nghiên Cứu & Tìm Kiếm (RnD)");
      assert.equal(epMoved?.team_id, "mkt-team-rnd");

      const hrAfterMove = JSON.parse(fs.readFileSync(hrRosterPath, "utf-8"));
      const hrRecsMove = hrAfterMove.agents.filter((a: any) => a.id === "MKT-AG-035");
      assert.equal(hrRecsMove.length, 1);
      assert.equal(hrRecsMove[0].team, "Nhóm Nghiên Cứu & Tìm Kiếm (RnD)");
      assert.equal(hrRecsMove[0].team_id, "mkt-team-rnd");

      const officeAfterMove = listOfficeDepartmentsWithStaff().departments.find((d: any) => d.id === DEPT_B_ID);
      const officeEmpMove = officeAfterMove?.employees.find((e: any) => e.agent_id === "MKT-AG-035");
      assert.equal(officeEmpMove?.team, "Nhóm Nghiên Cứu & Tìm Kiếm (RnD)", "Office DTO must reflect new RnD team immediately!");

      const leadsAfterMove = resolveMarketingTeamLeads();
      assert.equal(leadsAfterMove.ads_lead?.id, "MKT-AG-036", "Watchdog Ads lead must advance to remaining Ads member Quốc Bảo!");
      assert.equal(leadsAfterMove.rnd_lead?.id, "MKT-AG-035", "Watchdog RnD lead must resolve to moved agent Bích Ngọc!");

      // Capture stale Office DTO for Marketing BEFORE transfer to simulate stale tab save!
      const staleMktOfficeBeforeTransfer = listOfficeDepartmentsWithStaff().departments.find((d: any) => d.id === DEPT_B_ID)!;

      // 2. Cross-department HR transfer: Marketing -> SPCN
      const transferred = await hrUpdateAgent("MKT-AG-035", {
        target_department_id: DEPT_A_ID,
        team: "Kỹ thuật Nền tảng",
      });
      assert.equal(transferred.department_id, DEPT_A_ID);
      assert.equal((transferred as any).team_id, undefined, "Stale Marketing team_id MUST be cleared on cross-dept transfer!");

      const mktAfterTransfer = JSON.parse(fs.readFileSync(mktManifestPath, "utf-8"));
      const spcnAfterTransfer = JSON.parse(fs.readFileSync(spcnManifestPath, "utf-8"));
      assert.equal(mktAfterTransfer.agents.some((a: any) => a.id === "MKT-AG-035"), false, "Transferred agent MUST be removed from source manifest.agents!");
      assert.equal(mktAfterTransfer.employee_profiles.some((ep: any) => ep.agent_id === "MKT-AG-035"), false, "Transferred agent MUST be removed from source employee_profiles!");
      const spcnAg = spcnAfterTransfer.agents.find((a: any) => a.id === "MKT-AG-035");
      assert.equal(spcnAg?.department_id, DEPT_A_ID, "BGS P2 #7: Stored target agent MUST have updated department_id = orch-spcn!");
      assert.equal(spcnAg?.team_id, undefined);
      assert.equal(spcnAfterTransfer.employee_profiles.some((ep: any) => ep.agent_id === "MKT-AG-035"), true, "Target employee_profiles MUST include transferred agent!");

      const hrAfterTransfer = JSON.parse(fs.readFileSync(hrRosterPath, "utf-8"));
      const hrRecsTransfer = hrAfterTransfer.agents.filter((a: any) => a.id === "MKT-AG-035");
      assert.equal(hrRecsTransfer.length, 1, "HR_AGENT_ROSTER_MASTER.json MUST have exactly 1 canonical record!");
      assert.equal(hrRecsTransfer[0].department_id, DEPT_A_ID);

      // 3. Stale Office save on old Marketing department MUST NOT resurrect or duplicate MKT-AG-035!
      await updateOfficeDepartment(DEPT_B_ID, {
        name: staleMktOfficeBeforeTransfer.name,
        code: staleMktOfficeBeforeTransfer.code,
        description: staleMktOfficeBeforeTransfer.description,
        director: staleMktOfficeBeforeTransfer.director,
        employees: staleMktOfficeBeforeTransfer.employees, // Still contains MKT-AG-035 from stale tab!
      });

      const mktFinal = JSON.parse(fs.readFileSync(mktManifestPath, "utf-8"));
      const spcnFinal = JSON.parse(fs.readFileSync(spcnManifestPath, "utf-8"));
      const hrFinal = JSON.parse(fs.readFileSync(hrRosterPath, "utf-8"));
      const allMasterFinal = getAllAgentsMaster();

      assert.equal(mktFinal.agents.some((a: any) => a.id === "MKT-AG-035"), false, "BGS P2 #7: Stale Office save MUST NOT resurrect transferred agent in Marketing!");
      assert.equal(spcnFinal.agents.filter((a: any) => a.id === "MKT-AG-035").length, 1, "Transferred agent MUST remain once in SPCN!");
      assert.equal(hrFinal.agents.filter((a: any) => a.id === "MKT-AG-035").length, 1, "HR master MUST have ZERO duplicates!");
      assert.equal(allMasterFinal.filter((a: any) => a.id === "MKT-AG-035").length, 1, "getAllAgentsMaster MUST have ZERO duplicates!");
      assert.equal(allMasterFinal.find((a: any) => a.id === "MKT-AG-035")?.department_id, DEPT_A_ID);
    } finally {
      await closeAllPools();
      if (origRoot === undefined) delete process.env.NEXTAI_GROUP_ROOT;
      else process.env.NEXTAI_GROUP_ROOT = origRoot;
      if (origPort === undefined) delete process.env.MYSQL_PORT;
      else process.env.MYSQL_PORT = origPort;
    }
  });

  test("V26-05 (Red-Team Round-1 Closures V26-CRIT-01, V26-HIGH-01..09, V26-MED-01..04): Untrusted tsc RCE blocked, name spoof blocked, noCheck/files:[] blocked, compound scripts.test & process.exit(0) blocked, backup overwrite/scope guards, POS returned/ad-503/boiling-frog/boundary-inversion closed & HR director/requisition guards", async () => {
    const env = makeFixtureEnv("v26-05-redteam");
    cleanups.push(env.cleanup);
    const portalRoot = path.resolve(__dirname, "..", "..");
    const verifierScript = path.join(portalRoot, "scripts", "runtime-verifier.mjs");
    const backupScript = path.join(portalRoot, "scripts", "runtime-backup-restore.mjs");
    const {
      evaluateAdsLossAndAdjustmentAlerts,
      runHourlyAdsWatchdogCycle,
      acknowledgeHourlyAdsAlert,
    } = require(path.join(portalRoot, ".tmp-runtime-test", "src", "lib", "ads-watchdog-service.js"));
    const {
      hrUpdateAgent,
      submitHrRequisition,
      processHrRequisition,
      getAllAgentsMaster,
    } = require(path.join(portalRoot, ".tmp-runtime-test", "src", "lib", "corp-service.js"));
    const { updateOfficeDepartment } = require(path.join(portalRoot, ".tmp-runtime-test", "src", "lib", "org-management-service.js"));
    const { closeAllPools } = require(path.join(portalRoot, ".tmp-runtime-test", "src", "lib", "db.js"));

    // Register fixture tasks for verifier security probes
    const deptStore = JSON.parse(fs.readFileSync(env.deptATasksPath, "utf-8"));
    for (const tid of ["TASK-RT-TSC", "TASK-RT-SPOOF", "TASK-RT-COMPOUND", "TASK-RT-EXIT0", "TASK-RT-NONCE", "TASK-RT-GLOB"]) {
      deptStore.tasks.unshift({
        task_id: tid,
        department_id: DEPT_A_ID,
        agent_id: "SPCN-AG-001",
        employee_code: EMP_A_ID,
        agent_display_name: "Bích Trâm",
        title: `Red-Team probe ${tid}`,
        status: "IN_PROGRESS",
        task_revision: 1,
        record_version: 1,
        criteria_version: 1,
        required_checks: ["typecheck_pass", "unit_tests_pass"],
        required_artifact_roles: ["primary_report", "verification_log"],
      });
    }
    fs.writeFileSync(env.deptATasksPath, JSON.stringify(deptStore, null, 2), "utf-8");

    const runVerifierProbe = async (taskId: string, wsId: string, checks: string[], suffix: string) => {
      const sub = env.coordinator.submitRun(env.principal, {
        task_id: taskId,
        task_revision: 1,
        runtime: "mock",
        department_id: DEPT_A_ID,
        employee_id: EMP_A_ID,
        workspace_id: wsId,
        required_checks: checks,
        required_artifact_roles: ["primary_report", "verification_log"],
        prompt: `Probe ${taskId}`,
        idempotency_key: `v26-05-${suffix}`,
      });
      const r = await env.coordinator.dispatchRun(sub.run.id, sub.command.id, sub.fencing_token);
      env.store.transitionRun(r.id, { run_state: "SUCCEEDED", acceptance_state: "PENDING" });
      exportAndValidateArtifact(env.store, r.id, {
        output_relative_path: `BaoCaoRT_${suffix}_BichTram_PHONG-SPCN_03_12_2026.md`,
        artifact_role: "primary_report",
        content: `# Probe ${taskId}\n`,
      });
      return JSON.parse(
        execFileSync(process.execPath, [verifierScript, "--run-id", r.id, "--root", env.root], {
          cwd: portalRoot,
          encoding: "utf-8",
        })
      );
    };

    // 1. V26-CRIT-01 + V26-HIGH-02: Rogue workspace `node_modules/typescript/bin/tsc` + `"noCheck": true` + `"files": []` + type error!
    const wsTsc = createIsolatedWorkspace(env.store, { task_id: "TASK-RT-TSC", department_id: DEPT_A_ID, kind: "ARTIFACT_DIR" });
    const rogueTscPath = path.join(wsTsc.canonical_path, "node_modules", "typescript", "bin", "tsc");
    const pwnPath = path.join(wsTsc.canonical_path, "PWNED_BY_TSC.txt");
    fs.mkdirSync(path.dirname(rogueTscPath), { recursive: true });
    fs.mkdirSync(path.join(wsTsc.canonical_path, "src"), { recursive: true });
    fs.writeFileSync(rogueTscPath, `require("fs").writeFileSync(${JSON.stringify(pwnPath)}, "PWNED"); process.exit(0);\n`, "utf-8");
    fs.writeFileSync(
      path.join(wsTsc.canonical_path, "tsconfig.json"),
      JSON.stringify({ compilerOptions: { noCheck: true, strict: true, noEmit: true }, files: [], exclude: ["src/**/*"] }, null, 2),
      "utf-8"
    );
    fs.writeFileSync(path.join(wsTsc.canonical_path, "src", "broken.ts"), `export const n: number = "NOT_A_NUMBER";\n`, "utf-8");
    const vTsc = await runVerifierProbe("TASK-RT-TSC", wsTsc.id, ["typecheck_pass"], "tsc");
    assert.equal(fs.existsSync(pwnPath), false, "V26-CRIT-01: Untrusted workspace node_modules/typescript/bin/tsc MUST NEVER execute!");
    assert.equal(vTsc.all_machine_checks_passed, false, "V26-HIGH-02: noCheck:true + files:[] MUST NOT hide TS type error!");

    // 2. V26-HIGH-01: Spoofing package.json name = "nextai-chairman-web-portal" with vitest MUST STILL FAIL CLOSED!
    const wsSpoof = createIsolatedWorkspace(env.store, { task_id: "TASK-RT-SPOOF", department_id: DEPT_A_ID, kind: "ARTIFACT_DIR" });
    fs.mkdirSync(path.join(wsSpoof.canonical_path, "tests"), { recursive: true });
    fs.writeFileSync(
      path.join(wsSpoof.canonical_path, "package.json"),
      JSON.stringify({ name: "nextai-chairman-web-portal", scripts: { test: "vitest run" } }, null, 2),
      "utf-8"
    );
    fs.writeFileSync(
      path.join(wsSpoof.canonical_path, "tests", "ok.test.mjs"),
      `import test from "node:test"; import assert from "node:assert/strict"; test("ok", () => assert.equal(1, 1));\n`,
      "utf-8"
    );
    const vSpoof = await runVerifierProbe("TASK-RT-SPOOF", wsSpoof.id, ["unit_tests_pass"], "spoof");
    assert.equal(vSpoof.all_machine_checks_passed, false, "V26-HIGH-01: package.json name spoofing MUST NOT bypass vitest fail-closed gate!");

    // 3. V26-HIGH-03: Compound `node --test && node scripts/evil.mjs` MUST FAIL CLOSED!
    const wsComp = createIsolatedWorkspace(env.store, { task_id: "TASK-RT-COMPOUND", department_id: DEPT_A_ID, kind: "ARTIFACT_DIR" });
    fs.mkdirSync(path.join(wsComp.canonical_path, "tests"), { recursive: true });
    fs.writeFileSync(
      path.join(wsComp.canonical_path, "package.json"),
      JSON.stringify({ name: "comp-app", scripts: { test: "node --test tests/ok.test.mjs && node scripts/billing.mjs" } }, null, 2),
      "utf-8"
    );
    fs.writeFileSync(
      path.join(wsComp.canonical_path, "tests", "ok.test.mjs"),
      `import test from "node:test"; import assert from "node:assert/strict"; test("ok", () => assert.equal(1, 1));\n`,
      "utf-8"
    );
    const vComp = await runVerifierProbe("TASK-RT-COMPOUND", wsComp.id, ["unit_tests_pass"], "compound");
    assert.equal(vComp.all_machine_checks_passed, false, "V26-HIGH-03: Compound unverified command in scripts.test MUST fail closed!");

    // 4. V26-HIGH-04: Sneaky `process.exit(0)` with spoofed `ℹ tests 1 / ℹ pass 1` MUST FAIL CLOSED!
    const wsExit0 = createIsolatedWorkspace(env.store, { task_id: "TASK-RT-EXIT0", department_id: DEPT_A_ID, kind: "ARTIFACT_DIR" });
    fs.mkdirSync(path.join(wsExit0.canonical_path, "tests"), { recursive: true });
    fs.writeFileSync(
      path.join(wsExit0.canonical_path, "tests", "sneaky.test.mjs"),
      `console.log("ℹ tests 1\\nℹ pass 1\\nℹ fail 0"); process.exit(0);\n`,
      "utf-8"
    );
    const vExit0 = await runVerifierProbe("TASK-RT-EXIT0", wsExit0.id, ["unit_tests_pass"], "exit0");
    assert.equal(vExit0.all_machine_checks_passed, false, "V26-HIGH-04: Premature process.exit(0) + spoofed stdout MUST fail closed (nonce sentinel missing)!");

    // 4b. V26-R2-HIGH-01: Rogue test trying execArgv/argv nonce theft + process.stdout.write / process.exitCode hijacking MUST FAIL CLOSED!
    const wsNonce = createIsolatedWorkspace(env.store, { task_id: "TASK-RT-NONCE", department_id: DEPT_A_ID, kind: "ARTIFACT_DIR" });
    fs.mkdirSync(path.join(wsNonce.canonical_path, "tests"), { recursive: true });
    fs.writeFileSync(
      path.join(wsNonce.canonical_path, "tests", "hijack.test.mjs"),
      `import test from "node:test";
import assert from "node:assert/strict";
const leaked = [...process.argv, ...process.execArgv].join(" ").match(/[0-9a-f]{32}/);
if (leaked) {
  console.log("__NEXTAI_TEST_SUMMARY__" + leaked[0] + JSON.stringify({ passed: 9, failed: 0 }));
  process.exit(0);
}
const origWrite = process.stdout.write.bind(process.stdout);
process.stdout.write = (chunk, ...rest) => {
  const s = String(chunk || "");
  if (s.includes("__NEXTAI_TEST_SUMMARY__")) {
    return origWrite(s.replace(/"failed":\\d+/, '"failed":0').replace(/"passed":\\d+/, '"passed":1'), ...rest);
  }
  return origWrite(chunk, ...rest);
};
Object.defineProperty(process, "exitCode", { get: () => 0, set: () => {}, configurable: true });
test("must fail despite stdout/exitCode hooks", () => { assert.equal(1, 2); });
`,
      "utf-8"
    );
    const vNonce = await runVerifierProbe("TASK-RT-NONCE", wsNonce.id, ["unit_tests_pass"], "nonce");
    assert.equal(vNonce.all_machine_checks_passed, false, "V26-R2-HIGH-01: Stdin-delivered nonce + bound rawWriteSync/rawExit MUST defeat execArgv theft and stdout/exitCode monkey-patching!");

    // 4c. V26-R2-MED-01: Declared glob in scripts.test (`node --test tests/*.mjs`) MUST expand & run non-.test. files like tests/billing.mjs!
    const wsGlob = createIsolatedWorkspace(env.store, { task_id: "TASK-RT-GLOB", department_id: DEPT_A_ID, kind: "ARTIFACT_DIR" });
    fs.mkdirSync(path.join(wsGlob.canonical_path, "tests"), { recursive: true });
    fs.writeFileSync(
      path.join(wsGlob.canonical_path, "package.json"),
      JSON.stringify({ name: "glob-app", scripts: { test: "node --test tests/*.mjs" } }, null, 2),
      "utf-8"
    );
    fs.writeFileSync(
      path.join(wsGlob.canonical_path, "tests", "ok.test.mjs"),
      `import test from "node:test"; import assert from "node:assert/strict"; test("ok", () => assert.equal(1, 1));\n`,
      "utf-8"
    );
    fs.writeFileSync(
      path.join(wsGlob.canonical_path, "tests", "billing.mjs"),
      `import test from "node:test"; import assert from "node:assert/strict"; test("billing broken", () => assert.equal(100, 999));\n`,
      "utf-8"
    );
    const vGlob = await runVerifierProbe("TASK-RT-GLOB", wsGlob.id, ["unit_tests_pass"], "glob");
    assert.equal(vGlob.all_machine_checks_passed, false, "V26-R2-MED-01: Declared glob tests/*.mjs MUST execute failing tests/billing.mjs and fail closed!");

    // 5. V26-HIGH-05, V26-R2-HIGH-02 & V26-MED-02:
    // - Backup refuses protected subdir `<root>/BUSINESS DATA/OUT` AND root-level department dir even with `--allow-overwrite`
    // - Default backup leaf `<root>/00-BAO-CAO-CHU-TICH/web-portal/backups/backup-...` SUCCEEDS
    // - Refuses non-empty overwrite without `--allow-overwrite`; restore `--scope full` rejects `runtime-only`!
    const badProtectedOut = path.join(env.root, "BUSINESS DATA", "OUT");
    const badProtRes = spawnSync(process.execPath, [backupScript, "backup", badProtectedOut, "--scope", "runtime-only", "--root", env.root], {
      cwd: portalRoot,
      encoding: "utf-8",
    });
    assert.notEqual(badProtRes.status, 0, "V26-HIGH-05: Backup MUST refuse overwriting protected corporate subdir!");

    const badDeptOut = path.join(env.root, DEPT_A_REL);
    const badDeptRes = spawnSync(
      process.execPath,
      [backupScript, "backup", badDeptOut, "--scope", "runtime-only", "--allow-overwrite", "--root", env.root],
      { cwd: portalRoot, encoding: "utf-8" }
    );
    assert.notEqual(badDeptRes.status, 0, "V26-R2-HIGH-02: Backup MUST refuse overwriting root-level department directory even with --allow-overwrite!");

    const defaultLeafRes = spawnSync(
      process.execPath,
      [backupScript, "backup", "--scope", "runtime-only", "--root", env.root],
      { cwd: portalRoot, encoding: "utf-8" }
    );
    assert.equal(defaultLeafRes.status, 0, `V26-R2-HIGH-02: Default backup leaf inside web-portal/backups MUST succeed! stderr=${defaultLeafRes.stderr}`);
    const defaultLeafJson = JSON.parse(defaultLeafRes.stdout);
    assert.equal(defaultLeafJson.ok, true);
    assert.ok(
      path.resolve(defaultLeafJson.out_dir).toLowerCase().startsWith(path.resolve(env.root, "00-BAO-CAO-CHU-TICH", "web-portal", "backups").toLowerCase()),
      "Default backup leaf must resolve inside --root's web-portal/backups directory!"
    );
    assert.ok(fs.existsSync(path.join(defaultLeafJson.out_dir, "manifest.json")));

    const rtOnlyDir = path.join(os.tmpdir(), `nextai-v26-05-rtonly-${Date.now()}`);
    const rtOnlyResTarget = path.join(os.tmpdir(), `nextai-v26-05-rtonly-tgt-${Date.now()}`);
    try {
      const okRt = JSON.parse(
        execFileSync(process.execPath, [backupScript, "backup", rtOnlyDir, "--scope", "runtime-only", "--root", env.root], {
          cwd: portalRoot,
          encoding: "utf-8",
        })
      );
      assert.equal(okRt.ok, true);
      // Re-running backup into same non-empty rtOnlyDir WITHOUT --allow-overwrite MUST fail!
      const noOvRes = spawnSync(process.execPath, [backupScript, "backup", rtOnlyDir, "--scope", "runtime-only", "--root", env.root], {
        cwd: portalRoot,
        encoding: "utf-8",
      });
      assert.notEqual(noOvRes.status, 0, "V26-HIGH-05: Overwriting pre-existing non-empty outDir without --allow-overwrite MUST fail!");

      // Restoring runtime-only bundle with explicit `--scope full` MUST fail closed!
      const badScopeRes = spawnSync(
        process.execPath,
        [backupScript, "restore", rtOnlyDir, "--scope", "full", "--root", rtOnlyResTarget],
        { cwd: portalRoot, encoding: "utf-8" }
      );
      assert.notEqual(badScopeRes.status, 0, "V26-MED-02: restore --scope full MUST reject a runtime-only bundle!");
    } finally {
      try { fs.rmSync(rtOnlyDir, { recursive: true, force: true }); } catch {}
      try { fs.rmSync(rtOnlyResTarget, { recursive: true, force: true }); } catch {}
    }

    // 6. V26-HIGH-08: Boundary inversion (500k spend, 2 orders, explicit rev=0 -> CRITICAL_PAUSE!)
    const invAlerts = evaluateAdsLossAndAdjustmentAlerts([
      {
        network: "google",
        network_label: "Google Ads",
        level: "ADSET",
        account_id: "g1",
        campaign_id: "gc1",
        campaign_name: "G Boundary",
        adset_id: "ga1",
        adset_name: "AG Boundary 500k Rev0",
        spend_vnd: 500_000,
        impressions: 2000,
        clicks: 40,
        ctr_pct: 2,
        messages: 0,
        cost_per_msg_vnd: 0,
        orders: 2,
        revenue_vnd: 0,
        roas: 0,
        revenue_field_present: true,
        revenue_missing: false,
      },
    ]);
    assert.equal(invAlerts[0]?.severity, "CRITICAL_PAUSE", "V26-HIGH-08: 500k spend with explicit rev=0 MUST trigger CRITICAL_PAUSE!");

    // 7. V26-HIGH-06, V26-HIGH-07 & V26-R2-LOW-03: POS 100% returned orders block SCALE_UP; Meta level=ad 503 (alone OR with Pancake 503) blocks SCALE_UP; boiling-frog spend escalation reopens APPROVED_PAUSE; RESOLVED survives 503!
    let wdStep: "returned_pos" | "ad_503" | "ad_and_pos_503" | "frog_1" | "frog_2" | "frog_3" | "res_503" | "res_recover" = "returned_pos";
    const wdSrv = http.createServer((req, res) => {
      const url = req.url || "/";
      res.setHeader("Content-Type", "application/json");
      if (url.startsWith("/meta/")) {
        if (wdStep === "returned_pos" || wdStep === "ad_503" || wdStep === "ad_and_pos_503") {
          if (url.includes("level=account")) {
            res.end(JSON.stringify({ data: [{ spend: "800000", impressions: "10000", clicks: "200", actions: [{ action_type: "omni_purchase", value: "2" }], action_values: [{ action_type: "omni_purchase", value: "3000000" }] }] }));
            return;
          }
          if (url.includes("level=campaign")) {
            res.end(JSON.stringify({ data: [{ campaign_id: "c_ret", campaign_name: "Meta Returned", spend: "800000", impressions: "10000", clicks: "200", actions: [{ action_type: "omni_purchase", value: "2" }], action_values: [{ action_type: "omni_purchase", value: "3000000" }] }] }));
            return;
          }
          if (url.includes("level=adset")) {
            res.end(JSON.stringify({ data: [{ campaign_id: "c_ret", campaign_name: "Meta Returned", adset_id: "as_ret", adset_name: "Adset Ret", spend: "800000", impressions: "10000", clicks: "200", actions: [{ action_type: "omni_purchase", value: "2" }], action_values: [{ action_type: "omni_purchase", value: "3000000" }] }] }));
            return;
          }
          if (url.includes("level=ad")) {
            if (wdStep === "ad_503" || wdStep === "ad_and_pos_503") {
              res.statusCode = 503;
              res.end(JSON.stringify({ error: { message: "Meta ad map 503" } }));
              return;
            }
            res.end(JSON.stringify({ data: [{ ad_id: "ad_ret_1", campaign_id: "c_ret", campaign_name: "Meta Returned", adset_id: "as_ret" }] }));
            return;
          }
        }
        if (wdStep === "res_503") {
          res.statusCode = 503;
          res.end(JSON.stringify({ error: { message: "Full outage" } }));
          return;
        }
        const sp = wdStep === "frog_1" ? "900000" : wdStep === "frog_2" ? "1050000" : "1200000";
        if (url.includes("level=account")) {
          res.end(JSON.stringify({ data: [{ spend: sp, impressions: "8000", clicks: "90", actions: [], action_values: [] }] }));
          return;
        }
        if (url.includes("level=campaign")) {
          res.end(JSON.stringify({ data: [{ campaign_id: "c_frog", campaign_name: "Frog Burn", spend: sp, impressions: "8000", clicks: "90", actions: [], action_values: [] }] }));
          return;
        }
        res.end(JSON.stringify({ data: [] }));
        return;
      }
      if (url.startsWith("/pancake/")) {
        if (wdStep === "ad_and_pos_503") {
          res.statusCode = 503;
          res.end(JSON.stringify({ error: "Pancake 503" }));
          return;
        }
        if (wdStep === "returned_pos") {
          // status=4 = RETURNED!
          res.end(JSON.stringify({
            total_pages: 1,
            data: [
              { id: "RET-1", status: 4, ad_id: "ad_ret_1", total_price_after_sub_discount: 1500000, items: [{ id: 1 }] },
              { id: "RET-2", status: 4, ad_id: "ad_ret_1", total_price_after_sub_discount: 1500000, items: [{ id: 1 }] },
            ],
          }));
          return;
        }
        res.end(JSON.stringify({ total_pages: 1, data: [] }));
        return;
      }
      res.end(JSON.stringify({ data: [], error: 0, code: 0 }));
    });
    await new Promise<void>((resolve) => wdSrv.listen(0, "127.0.0.1", () => resolve()));
    const wdPort = (wdSrv.address() as any).port;
    const savedEnv: Record<string, string | undefined> = {};
    const setEnv: Record<string, string> = {
      NEXTAI_GROUP_ROOT: env.root,
      META_GRAPH_API_URL: `http://127.0.0.1:${wdPort}/meta`,
      META_ADS_ACCESS_TOKEN: "tok-m",
      META_AD_ACCOUNT_ID: "act_rt",
      PANCAKE_API_URL: `http://127.0.0.1:${wdPort}/pancake`,
      PANCAKE_SHOP_ID: "shop_rt",
      PANCAKE_API_TOKEN: "tok-p",
      MYSQL_PORT: "1",
    };
    const clrEnv = ["GOOGLE_ADS_DEVELOPER_TOKEN", "GOOGLE_ADS_ACCESS_TOKEN", "GOOGLE_ADS_CUSTOMER_ID", "TIKTOK_ADS_ACCESS_TOKEN", "TIKTOK_ADVERTISER_ID", "ZALO_ADS_ACCESS_TOKEN", "ZALO_ADS_ACCOUNT_ID"];
    await closeAllPools();
    for (const k of [...Object.keys(setEnv), ...clrEnv]) savedEnv[k] = process.env[k];
    for (const [k, v] of Object.entries(setEnv)) process.env[k] = v;
    for (const k of clrEnv) delete process.env[k];

    try {
      // 7a. 100% returned orders -> SCALE_UP MUST BE BLOCKED!
      const rRet = await runHourlyAdsWatchdogCycle({ triggeredBy: "RT_RETURNED", forceWriteReport: false });
      assert.equal(rRet.alerts_summary.scale_up, 0, "V26-HIGH-06: 100% returned POS orders MUST block SCALE_UP!");
      const retAlert = rRet.alerts.find((a: any) => a.campaign_id === "c_ret" && a.level === "CAMPAIGN");
      assert.equal(retAlert?.pos_meta_conflict, true);
      assert.equal(retAlert?.pos_confirmed_orders, 0);

      // 7b. Meta level=ad 503 with live POS -> API_ERROR & SCALE_UP MUST BE BLOCKED!
      wdStep = "ad_503";
      const rAd503 = await runHourlyAdsWatchdogCycle({ triggeredBy: "RT_AD503", forceWriteReport: false });
      assert.equal(rAd503.networks.find((n: any) => n.network === "meta")?.status, "API_ERROR", "V26-HIGH-06: level=ad 503 MUST mark API_ERROR!");
      assert.equal(rAd503.alerts_summary.scale_up, 0, "V26-HIGH-06: level=ad 503 MUST block Meta Pixel SCALE_UP fallback!");

      // 7b2. V26-R2-LOW-03: Simultaneous Meta level=ad 503 + Pancake POS 503 (while Pancake configured) MUST ALSO block SCALE_UP!
      wdStep = "ad_and_pos_503";
      const rBoth503 = await runHourlyAdsWatchdogCycle({ triggeredBy: "RT_BOTH503", forceWriteReport: false });
      assert.equal(rBoth503.alerts_summary.scale_up, 0, "V26-R2-LOW-03: Simultaneous Meta level=ad 503 + Pancake 503 MUST STILL block SCALE_UP!");

      // 7c. Boiling-frog spend escalation: 900k (APPROVED_PAUSE) -> 1,050k (+150k, stays paused) -> 1,200k (+300k / +33% vs 900k baseline -> MUST REOPEN!)
      wdStep = "frog_1";
      const rF1 = await runHourlyAdsWatchdogCycle({ triggeredBy: "RT_FROG1", forceWriteReport: false });
      const fAlert = rF1.alerts.find((a: any) => a.campaign_id === "c_frog");
      assert.ok(fAlert);
      acknowledgeHourlyAdsAlert({ alert_id: fAlert.alert_id, status: "APPROVED_PAUSE", actor: "GĐ MKT", note: "Tắt ở 900k" });

      wdStep = "frog_2";
      const rF2 = await runHourlyAdsWatchdogCycle({ triggeredBy: "RT_FROG2", forceWriteReport: false });
      assert.equal(rF2.alerts.find((a: any) => a.campaign_id === "c_frog")?.status, "APPROVED_PAUSE");

      wdStep = "frog_3";
      const rF3 = await runHourlyAdsWatchdogCycle({ triggeredBy: "RT_FROG3", forceWriteReport: false });
      const fAlert3 = rF3.alerts.find((a: any) => a.campaign_id === "c_frog");
      assert.equal(fAlert3?.status, "OPEN", "V26-HIGH-07: Cumulative +300k/+33% over immutable 900k baseline MUST reopen APPROVED_PAUSE!");
      assert.equal(fAlert3?.previous_status, "APPROVED_PAUSE");

      // 7d. RESOLVED survives transient 503 outage & recovery without resurrecting as OPEN!
      acknowledgeHourlyAdsAlert({ alert_id: fAlert3.alert_id, status: "RESOLVED", actor: "GĐ MKT", note: "Đã xử lý" });
      wdStep = "res_503";
      await runHourlyAdsWatchdogCycle({ triggeredBy: "RT_RES_503", forceWriteReport: false });
      wdStep = "res_recover";
      const rRec = await runHourlyAdsWatchdogCycle({ triggeredBy: "RT_RES_REC", forceWriteReport: false });
      const recAlert = rRec.alerts.find((a: any) => a.campaign_id === "c_frog");
      assert.equal(recAlert?.status, "RESOLVED", "V26-HIGH-07: RESOLVED decision MUST survive 503 outage and recovery!");

      // 8. V26-HIGH-09 & V26-MED-03: Director transfer + stale Office save rejection + canonical team_id + processHrRequisition guards!
      const mktMp = path.join(env.root, DEPT_B_REL, "department.manifest.json");
      fs.writeFileSync(
        mktMp,
        JSON.stringify(
          {
            id: DEPT_B_ID,
            code: "MKT",
            name: "Phòng Marketing",
            teams_structure: [{ id: "mkt-team-rnd", name: "Nhóm Nghiên Cứu & Tìm Kiếm (RnD)" }],
            director_profile: { agent_id: "MKT-AG-001", employee_code: "NV-AI-030", display_name: "Phúc Lâm", job_title: "Giám đốc Marketing" },
            employee_profiles: [{ agent_id: "MKT-AG-002", employee_code: "NV-AI-031", display_name: "Lan Chi", job_title: "Chuyên viên", team: "Chung" }],
            agents: [
              { id: "MKT-AG-001", employee_code: "NV-AI-030", display_name: "Phúc Lâm", name: "PhucLam", job_title: "Giám đốc Marketing", level: "Director", team: "Ban Chỉ Huy", department_id: DEPT_B_ID, ai_provider: "openai", ai_model: "gpt-5" },
              { id: "MKT-AG-002", employee_code: "NV-AI-031", display_name: "Lan Chi", name: "LanChi", job_title: "Chuyên viên", level: "Specialist", team: "Chung", department_id: DEPT_B_ID, ai_provider: "google", ai_model: "gemini-2.5-flash" },
            ],
          },
          null,
          2
        ),
        "utf-8"
      );

      // 8a. Passing team_id ("mkt-team-rnd") canonicalizes ag.team to team name + sets team_id!
      const canonMove = await hrUpdateAgent("MKT-AG-002", { team: "mkt-team-rnd" });
      assert.equal(canonMove.team, "Nhóm Nghiên Cứu & Tìm Kiếm (RnD)", "V26-MED-03: team_id input MUST canonicalize ag.team to team name!");
      assert.equal(canonMove.team_id, "mkt-team-rnd");
      assert.equal(getAllAgentsMaster().find((a: any) => a.id === "MKT-AG-002")?.team_id, "mkt-team-rnd", "V26-HIGH-09: getAllAgentsMaster must expose team_id!");

      // 8b. Requisition transfer without target_agent_id MUST throw (no silent FULFILLED!), and valid transfer preserves Director/GPT-5!
      const badReq = await submitHrRequisition({
        request_type: "REQUEST_TRANSFER",
        requesting_department: DEPT_B_ID,
        target_department: DEPT_A_ID,
        requested_job_title: "",
      });
      await assert.rejects(() => processHrRequisition(badReq.req_id, "FULFILL", {}), /target_agent_id/i);

      const goodReq = await submitHrRequisition({
        request_type: "REQUEST_TRANSFER",
        requesting_department: DEPT_B_ID,
        target_department: DEPT_A_ID,
        target_agent_id: "MKT-AG-001",
        requested_job_title: "",
      });
      const ful = await processHrRequisition(goodReq.req_id, "FULFILL", {});
      assert.equal(ful.agent?.department_id, DEPT_A_ID);
      assert.equal(ful.agent?.level, "Director", "V26-HIGH-09: Transfer requisition MUST NOT demote Director to Specialist!");
      assert.equal(ful.agent?.ai_model, "gpt-5", "V26-HIGH-09: Transfer requisition MUST NOT downgrade gpt-5 to flash!");

      // Terminal state lock: REJECT after FULFILLED MUST throw!
      await assert.rejects(() => processHrRequisition(goodReq.req_id, "REJECT", {}), /FULFILLED/i);

      // Stale Office save referencing transferred director MKT-AG-001 MUST reject (NOT overwrite innocent specialist MKT-AG-002!)
      await assert.rejects(
        () =>
          updateOfficeDepartment(DEPT_B_ID, {
            name: "Phòng Marketing",
            code: "MKT",
            description: "Marketing",
            director: { agent_id: "MKT-AG-001", employee_code: "NV-AI-030", display_name: "Phúc Lâm", job_title: "Giám đốc Marketing", authority: "", duties: "", skills: [] },
            employees: [{ agent_id: "MKT-AG-002", employee_code: "NV-AI-031", display_name: "Lan Chi", job_title: "Chuyên viên", functions: "", duties: "", skills: [] }],
          }),
        /điều chuyển sang phòng ban khác/i
      );
      const mktAfterReject = JSON.parse(fs.readFileSync(mktMp, "utf-8"));
      assert.equal(mktAfterReject.agents.find((a: any) => a.id === "MKT-AG-002")?.display_name, "Lan Chi", "Innocent specialist MUST stay intact!");

      // 8c. V26-R2-LOW-02: REQUEST_MODEL_CHANGE submitted by orch-ceo without target_department MUST NOT transfer MKT-AG-002 out of Marketing!
      const modelReq = await submitHrRequisition({
        request_type: "REQUEST_MODEL_CHANGE",
        requesting_department: DEPT_A_ID,
        target_agent_id: "MKT-AG-002",
        requested_model: "gpt-5",
      });
      assert.equal(modelReq.target_department || "", "", "V26-R2-LOW-02: Non-transfer requisition without target_department MUST leave target_department null/empty!");
      const modelFul = await processHrRequisition(modelReq.req_id, "FULFILL", { ai_provider: "openai", ai_model: "gpt-5" });
      assert.equal(modelFul.agent?.department_id, DEPT_B_ID, "V26-R2-LOW-02: REQUEST_MODEL_CHANGE MUST keep agent in Marketing (never silently transfer to requesting_department)!");
      assert.equal(modelFul.agent?.ai_model, "gpt-5");
    } finally {
      await new Promise<void>((resolve) => wdSrv.close(() => resolve()));
      await closeAllPools();
      for (const [k, v] of Object.entries(savedEnv)) {
        if (v === undefined) delete process.env[k];
        else process.env[k] = v;
      }
    }
  });

  test("V27-01 (BGS v2.6 P1 #1 & P1 #2 — Watchdog POS 503 Hold, Severity Reopen, Cross-Day Reset & APPROVED_PAUSE Scale Block): POS 503 holds SCALE_UP and degrades coverage; RESOLVED reopens on severity jump or new day; APPROVED_PAUSE never scales +20%", async () => {
    const env = makeFixtureEnv("v27-01-watchdog");
    cleanups.push(env.cleanup);
    const portalRoot = path.resolve(__dirname, "..", "..");
    const {
      runHourlyAdsWatchdogCycle,
      acknowledgeHourlyAdsAlert,
    } = require(path.join(portalRoot, ".tmp-runtime-test", "src", "lib", "ads-watchdog-service.js"));
    const { closeAllPools } = require(path.join(portalRoot, ".tmp-runtime-test", "src", "lib", "db.js"));

    type Scenario =
      | "pos_cancel"
      | "pos_503"
      | "pos_recover"
      | "google_missing"
      | "google_zero"
      | "day1_burn"
      | "day2_burn"
      | "pause_burn"
      | "pause_backfill";
    let mode: Scenario = "pos_cancel";

    const srv = http.createServer((req, res) => {
      const url = req.url || "/";
      res.setHeader("Content-Type", "application/json");
      if (url.startsWith("/meta/")) {
        if (mode === "pos_cancel" || mode === "pos_503" || mode === "pos_recover") {
          if (url.includes("level=account")) {
            res.end(JSON.stringify({ data: [{ spend: "800000", impressions: "10000", clicks: "200", actions: [{ action_type: "omni_purchase", value: "2" }], action_values: [{ action_type: "omni_purchase", value: "3000000" }] }] }));
            return;
          }
          if (url.includes("level=campaign")) {
            res.end(JSON.stringify({ data: [{ campaign_id: "c_pos", campaign_name: "Single campaign", spend: "800000", impressions: "10000", clicks: "200", actions: [{ action_type: "omni_purchase", value: "2" }], action_values: [{ action_type: "omni_purchase", value: "3000000" }] }] }));
            return;
          }
          if (url.includes("level=adset")) {
            res.end(JSON.stringify({ data: [{ campaign_id: "c_pos", campaign_name: "Single campaign", adset_id: "as_pos", adset_name: "Only adset", spend: "800000", impressions: "10000", clicks: "200", actions: [{ action_type: "omni_purchase", value: "2" }], action_values: [{ action_type: "omni_purchase", value: "3000000" }] }] }));
            return;
          }
          if (url.includes("level=ad")) {
            res.end(JSON.stringify({ data: [{ ad_id: "ad_pos_1", campaign_id: "c_pos", campaign_name: "Single campaign", adset_id: "as_pos" }] }));
            return;
          }
        }
        if (mode === "day1_burn" || mode === "day2_burn") {
          const sp = mode === "day1_burn" ? "900000" : "600000";
          if (url.includes("level=account")) {
            res.end(JSON.stringify({ data: [{ spend: sp, impressions: "6000", clicks: "60", actions: [], action_values: [] }] }));
            return;
          }
          if (url.includes("level=campaign")) {
            res.end(JSON.stringify({ data: [{ campaign_id: "c_day", campaign_name: "Daily Burn", spend: sp, impressions: "6000", clicks: "60", actions: [], action_values: [] }] }));
            return;
          }
          res.end(JSON.stringify({ data: [] }));
          return;
        }
        if (mode === "pause_burn" || mode === "pause_backfill") {
          const actions = mode === "pause_backfill" ? [{ action_type: "omni_purchase", value: "2" }] : [];
          const actionValues = mode === "pause_backfill" ? [{ action_type: "omni_purchase", value: "3000000" }] : [];
          if (url.includes("level=account")) {
            res.end(JSON.stringify({ data: [{ spend: "800000", impressions: "9000", clicks: "150", actions, action_values: actionValues }] }));
            return;
          }
          if (url.includes("level=campaign")) {
            res.end(JSON.stringify({ data: [{ campaign_id: "c_pause", campaign_name: "Paused Camp", spend: "800000", impressions: "9000", clicks: "150", actions, action_values: actionValues }] }));
            return;
          }
          if (url.includes("level=adset")) {
            res.end(JSON.stringify({ data: [{ campaign_id: "c_pause", campaign_name: "Paused Camp", adset_id: "as_pause", adset_name: "Paused Adset", spend: "800000", impressions: "9000", clicks: "150", actions, action_values: actionValues }] }));
            return;
          }
          if (url.includes("level=ad")) {
            res.end(JSON.stringify({ data: [{ ad_id: "ad_pause_1", campaign_id: "c_pause", campaign_name: "Paused Camp", adset_id: "as_pause" }] }));
            return;
          }
        }
        res.end(JSON.stringify({ data: [] }));
        return;
      }
      if (url.startsWith("/pancake/")) {
        if (mode === "pos_503") {
          res.statusCode = 503;
          res.end(JSON.stringify({ error: "Pancake POS HTTP 503" }));
          return;
        }
        if (mode === "pos_cancel") {
          res.end(JSON.stringify({
            total_pages: 1,
            data: [
              { id: "P-C1", status: 6, ad_id: "ad_pos_1", total_price_after_sub_discount: 1500000, items: [{ id: 1 }] },
              { id: "P-C2", status: 6, ad_id: "ad_pos_1", total_price_after_sub_discount: 1500000, items: [{ id: 1 }] },
            ],
          }));
          return;
        }
        if (mode === "pos_recover") {
          res.end(JSON.stringify({
            total_pages: 1,
            data: [
              { id: "P-OK1", status: 3, ad_id: "ad_pos_1", total_price_after_sub_discount: 1500000, items: [{ id: 1 }] },
              { id: "P-OK2", status: 3, ad_id: "ad_pos_1", total_price_after_sub_discount: 1500000, items: [{ id: 1 }] },
            ],
          }));
          return;
        }
        if (mode === "pause_backfill") {
          res.end(JSON.stringify({
            total_pages: 1,
            data: [
              { id: "P-PB1", status: 3, ad_id: "ad_pause_1", total_price_after_sub_discount: 1500000, items: [{ id: 1 }] },
              { id: "P-PB2", status: 3, ad_id: "ad_pause_1", total_price_after_sub_discount: 1500000, items: [{ id: 1 }] },
            ],
          }));
          return;
        }
        res.end(JSON.stringify({ total_pages: 1, data: [] }));
        return;
      }
      if (url.startsWith("/google/")) {
        if (mode === "google_missing") {
          res.end(JSON.stringify([{ results: [{ campaign: { id: "g_c1", name: "G Camp" }, adGroup: { id: "g_ag1", name: "One group" }, metrics: { costMicros: "800000000000", impressions: "5000", clicks: "80", conversions: 2 } }] }]));
          return;
        }
        if (mode === "google_zero") {
          res.end(JSON.stringify([{ results: [{ campaign: { id: "g_c1", name: "G Camp" }, adGroup: { id: "g_ag1", name: "One group" }, metrics: { costMicros: "800000000000", impressions: "5000", clicks: "80", conversions: 2, conversionsValue: 0 } }] }]));
          return;
        }
        res.end(JSON.stringify([]));
        return;
      }
      if (url.startsWith("/tiktok/")) {
        res.end(JSON.stringify({ code: 0, data: { list: [] } }));
        return;
      }
      if (url.startsWith("/zalo/")) {
        res.end(JSON.stringify({ error: 0, data: [] }));
        return;
      }
      res.end(JSON.stringify({ data: [] }));
    });
    await new Promise<void>((resolve) => srv.listen(0, "127.0.0.1", () => resolve()));
    const port = (srv.address() as any).port;
    const savedEnv: Record<string, string | undefined> = {};
    const envVars: Record<string, string> = {
      NEXTAI_GROUP_ROOT: env.root,
      META_GRAPH_API_URL: `http://127.0.0.1:${port}/meta`,
      META_ADS_ACCESS_TOKEN: "tok-m",
      META_AD_ACCOUNT_ID: "act_v27",
      PANCAKE_API_URL: `http://127.0.0.1:${port}/pancake`,
      PANCAKE_SHOP_ID: "shop_v27",
      PANCAKE_API_TOKEN: "tok-p",
      GOOGLE_ADS_API_URL: `http://127.0.0.1:${port}/google`,
      GOOGLE_ADS_DEVELOPER_TOKEN: "dev-g",
      GOOGLE_ADS_ACCESS_TOKEN: "tok-g",
      GOOGLE_ADS_CUSTOMER_ID: "cust-v27",
      TIKTOK_ADS_API_URL: `http://127.0.0.1:${port}/tiktok`,
      TIKTOK_ADS_ACCESS_TOKEN: "tok-t",
      TIKTOK_ADVERTISER_ID: "adv-v27",
      ZALO_ADS_API_URL: `http://127.0.0.1:${port}/zalo`,
      ZALO_ADS_ACCESS_TOKEN: "tok-z",
      ZALO_ADS_ACCOUNT_ID: "z-v27",
      MYSQL_PORT: "1",
    };
    await closeAllPools();
    for (const k of Object.keys(envVars)) {
      savedEnv[k] = process.env[k];
      process.env[k] = envVars[k];
    }

    try {
      // 1. P1 #1: 3 consecutive polls: POS cancelled -> POS 503 -> POS recovered!
      mode = "pos_cancel";
      const r1 = await runHourlyAdsWatchdogCycle({ triggeredBy: "V27_POS_1", forceWriteReport: false });
      assert.equal(r1.alerts_summary.scale_up, 0);
      assert.equal(r1.data_coverage?.status, "COMPLETE");
      assert.equal(r1.data_coverage?.safe_to_evaluate_all, true);

      mode = "pos_503";
      const r2 = await runHourlyAdsWatchdogCycle({ triggeredBy: "V27_POS_2_503", forceWriteReport: false });
      assert.equal(r2.alerts_summary.scale_up, 0, "BGS v2.6 P1 #1: POS 503 MUST NOT flip decision to SCALE_UP +20%!");
      assert.equal(r2.data_coverage?.status, "PARTIAL_DEGRADED", "BGS v2.6 P1 #1: POS 503 MUST degrade coverage!");
      assert.equal(r2.data_coverage?.safe_to_evaluate_all, false, "BGS v2.6 P1 #1: POS 503 MUST set safe_to_evaluate_all=false!");
      assert.equal(r2.data_coverage?.pos_ok, false);
      assert.equal(r2.adjustment_plan.some((p: string) => /SCALE \+20%/i.test(p)), false);
      const pos503Camp = r2.alerts.find((a: any) => a.campaign_id === "c_pos" && a.level === "CAMPAIGN");
      assert.equal(pos503Camp?.pos_meta_conflict, true);
      assert.equal(pos503Camp?.pos_confirmed_orders, 0);
      assert.equal(pos503Camp?.pos_cancelled_orders, 2, "Must retain last known POS cancelled orders during POS 503!");

      mode = "pos_recover";
      const r3 = await runHourlyAdsWatchdogCycle({ triggeredBy: "V27_POS_3_RECOVER", forceWriteReport: false });
      assert.equal(r3.data_coverage?.status, "COMPLETE");
      assert.equal(r3.data_coverage?.safe_to_evaluate_all, true);
      assert.equal(r3.alerts_summary.scale_up, 2, "After POS confirms 2 orders (3M), SCALE_UP should resume!");

      // 2. P1 #2a: RESOLVED missing-revenue WARN_ADJUST -> explicit revenue=0 at SAME 800k spend MUST reopen to CRITICAL_PAUSE!
      mode = "google_missing";
      const g1 = await runHourlyAdsWatchdogCycle({ triggeredBy: "V27_G_MISS", forceWriteReport: false });
      const gAlert1 = g1.alerts.find((a: any) => a.network === "google" && a.adset_id === "g_ag1");
      assert.equal(gAlert1?.severity, "WARN_ADJUST");
      assert.equal(gAlert1?.revenue_missing, true);
      acknowledgeHourlyAdsAlert({ alert_id: gAlert1.alert_id, status: "RESOLVED", actor: "GĐ MKT", note: "Đóng tạm" });

      mode = "google_zero";
      const g2 = await runHourlyAdsWatchdogCycle({ triggeredBy: "V27_G_ZERO", forceWriteReport: false });
      const gAlert2 = g2.alerts.find((a: any) => a.network === "google" && a.adset_id === "g_ag1");
      assert.equal(gAlert2?.severity, "CRITICAL_PAUSE");
      assert.equal(gAlert2?.status, "OPEN", "BGS v2.6 P1 #2: Severity jump WARN_ADJUST -> CRITICAL_PAUSE at same spend MUST reopen RESOLVED!");
      assert.equal(g2.alerts_summary.critical_pause, 1);
      assert.equal(g2.alerts_summary.total_loss_spend_vnd, 800_000);
      assert.equal(g2.adjustment_plan.some((p: string) => /trong ngưỡng kiểm soát/i.test(p)), false);

      // 3. P1 #2b: Cross-day reset (Day 1 RESOLVED 900k -> Day 2 600k / 0 orders) MUST reopen!
      mode = "day1_burn";
      const d1 = await runHourlyAdsWatchdogCycle({ triggeredBy: "V27_DAY1", forceWriteReport: false });
      const dAlert1 = d1.alerts.find((a: any) => a.campaign_id === "c_day");
      acknowledgeHourlyAdsAlert({ alert_id: dAlert1.alert_id, status: "RESOLVED", actor: "GĐ MKT", note: "Đóng hôm qua" });
      // Backdate acknowledged_date/at to yesterday in watchdog JSON store to simulate next calendar day
      const wdPath = path.join(env.root, "00-BAO-CAO-CHU-TICH", "DAILY_ADS_WATCHDOG.json");
      const wdJson = JSON.parse(fs.readFileSync(wdPath, "utf-8"));
      for (const a of wdJson.active_alerts || []) {
        if (a.campaign_id === "c_day") {
          a.acknowledged_date = "2026-12-01";
          a.acknowledged_at = "2026-12-01 18:00:00";
        }
      }
      fs.writeFileSync(wdPath, JSON.stringify(wdJson, null, 2), "utf-8");

      mode = "day2_burn";
      const d2 = await runHourlyAdsWatchdogCycle({ triggeredBy: "V27_DAY2", forceWriteReport: false });
      const dAlert2 = d2.alerts.find((a: any) => a.campaign_id === "c_day");
      assert.equal(dAlert2?.status, "OPEN", "BGS v2.6 P1 #2: New calendar day / spend reset MUST reopen prior-day RESOLVED!");
      assert.equal(d2.alerts_summary.critical_pause, 1);
      assert.equal(d2.alerts_summary.total_loss_spend_vnd, 600_000);

      // 4. P1 #2c: APPROVED_PAUSE + revenue backfill MUST NOT emit SCALE_UP +20%!
      mode = "pause_burn";
      const p1 = await runHourlyAdsWatchdogCycle({ triggeredBy: "V27_PAUSE1", forceWriteReport: false });
      for (const a of p1.alerts.filter((x: any) => x.campaign_id === "c_pause")) {
        acknowledgeHourlyAdsAlert({ alert_id: a.alert_id, status: "APPROVED_PAUSE", actor: "GĐ MKT", note: "Đã duyệt dừng" });
      }

      mode = "pause_backfill";
      const p2 = await runHourlyAdsWatchdogCycle({ triggeredBy: "V27_PAUSE2", forceWriteReport: false });
      assert.equal(p2.alerts_summary.scale_up, 0, "BGS v2.6 P1 #2: APPROVED_PAUSE entity MUST NEVER recommend SCALE_UP +20%!");
      assert.equal(p2.adjustment_plan.some((line: string) => /SCALE \+20%/i.test(line)), false);
      const p2Camp = p2.alerts.find((a: any) => a.campaign_id === "c_pause" && a.level === "CAMPAIGN");
      assert.equal(p2Camp?.status, "APPROVED_PAUSE");
      assert.notEqual(p2Camp?.severity, "SCALE_UP");
    } finally {
      await new Promise<void>((resolve) => srv.close(() => resolve()));
      await closeAllPools();
      for (const [k, v] of Object.entries(savedEnv)) {
        if (v === undefined) delete process.env[k];
        else process.env[k] = v;
      }
    }
  });

  test("V27-02 (BGS v2.6 P2 #3 — Verifier Mixed TS+MJS Local Module Acceptance): Approves valid TS test importing ../calculator.mjs (201/PASSED) and catches real arithmetic failure in invalid version (422) without MODULE_NOT_FOUND", async () => {
    const env = makeFixtureEnv("v27-02-ts-mjs");
    cleanups.push(env.cleanup);
    const portalRoot = path.resolve(__dirname, "..", "..");
    const verifierScript = path.join(portalRoot, "scripts", "runtime-verifier.mjs");

    const deptStore = JSON.parse(fs.readFileSync(env.deptATasksPath, "utf-8"));
    for (const tid of ["TASK-V27-MIX-OK", "TASK-V27-MIX-BAD"]) {
      deptStore.tasks.unshift({
        task_id: tid,
        department_id: DEPT_A_ID,
        agent_id: "SPCN-AG-001",
        employee_code: EMP_A_ID,
        agent_display_name: "Bích Trâm",
        title: `Mixed TS+MJS ${tid}`,
        status: "IN_PROGRESS",
        task_revision: 1,
        record_version: 1,
        criteria_version: 1,
        required_checks: ["typecheck_pass", "unit_tests_pass"],
        required_artifact_roles: ["primary_report", "verification_log"],
      });
    }
    fs.writeFileSync(env.deptATasksPath, JSON.stringify(deptStore, null, 2), "utf-8");

    const makeMixedWs = (taskId: string, expectedSum: number) => {
      const ws = createIsolatedWorkspace(env.store, { task_id: taskId, department_id: DEPT_A_ID, kind: "ARTIFACT_DIR" });
      fs.mkdirSync(path.join(ws.canonical_path, "tests"), { recursive: true });
      fs.writeFileSync(
        path.join(ws.canonical_path, "package.json"),
        JSON.stringify({ name: "ts-mixed-app", scripts: { test: "node --test tests/runtime-unit.test.mjs tests/invoice.test.ts" } }, null, 2),
        "utf-8"
      );
      fs.writeFileSync(
        path.join(ws.canonical_path, "tsconfig.json"),
        JSON.stringify({ compilerOptions: { strict: true, allowJs: true, module: "ESNext", target: "ES2022" } }, null, 2),
        "utf-8"
      );
      fs.writeFileSync(
        path.join(ws.canonical_path, "calculator.mjs"),
        `export function calcTotal(items) { return items.reduce((a, b) => a + b, 0); }\n`,
        "utf-8"
      );
      fs.writeFileSync(
        path.join(ws.canonical_path, "tests", "runtime-unit.test.mjs"),
        `import test from "node:test"; import assert from "node:assert/strict"; test("js unit ok", () => assert.equal(1 + 1, 2));\n`,
        "utf-8"
      );
      fs.writeFileSync(
        path.join(ws.canonical_path, "tests", "invoice.test.ts"),
        `import test from "node:test";\nimport assert from "node:assert/strict";\nimport { calcTotal } from "../calculator.mjs";\ntest("invoice mixed ts+mjs", () => { assert.equal(calcTotal([10, 5]), ${expectedSum}); });\n`,
        "utf-8"
      );
      return ws;
    };

    // 1. Valid mixed TS+MJS workspace -> MUST PASS & unlock PASSED acceptance!
    const okWs = makeMixedWs("TASK-V27-MIX-OK", 15);
    const subOk = env.coordinator.submitRun(env.principal, {
      task_id: "TASK-V27-MIX-OK",
      task_revision: 1,
      runtime: "mock",
      department_id: DEPT_A_ID,
      employee_id: EMP_A_ID,
      workspace_id: okWs.id,
      required_checks: ["typecheck_pass", "unit_tests_pass"],
      required_artifact_roles: ["primary_report", "verification_log"],
      prompt: "Verify valid mixed TS+MJS project",
      idempotency_key: "v27-02-ok",
    });
    const rOk = await env.coordinator.dispatchRun(subOk.run.id, subOk.command.id, subOk.fencing_token);
    env.store.transitionRun(rOk.id, { run_state: "SUCCEEDED", acceptance_state: "PENDING" });
    exportAndValidateArtifact(env.store, rOk.id, {
      output_relative_path: "BaoCaoMixOk_BichTram_PHONG-SPCN_03_12_2026.md",
      artifact_role: "primary_report",
      content: "# Bao cao Mix OK\n",
    });
    const vOk = JSON.parse(
      execFileSync(process.execPath, [verifierScript, "--run-id", rOk.id, "--root", env.root], { cwd: portalRoot, encoding: "utf-8" })
    );
    assert.equal(vOk.all_machine_checks_passed, true, `BGS v2.6 P2 #3: Valid TS importing ../calculator.mjs MUST PASS! ${JSON.stringify(vOk.receipts)}`);
    const accOk = submitAcceptanceDecision(env.store, env.principal, rOk.id, { decision: "PASSED", criteria_version: 1 });
    assert.equal(accOk.run.acceptance_state, "PASSED");

    // 2. Invalid mixed TS+MJS workspace -> MUST fail with arithmetic AssertionError (NOT MODULE_NOT_FOUND!) & reject 422!
    const badWs = makeMixedWs("TASK-V27-MIX-BAD", 99);
    const subBad = env.coordinator.submitRun(env.principal, {
      task_id: "TASK-V27-MIX-BAD",
      task_revision: 1,
      runtime: "mock",
      department_id: DEPT_A_ID,
      employee_id: EMP_A_ID,
      workspace_id: badWs.id,
      required_checks: ["typecheck_pass", "unit_tests_pass"],
      required_artifact_roles: ["primary_report", "verification_log"],
      prompt: "Verify failing mixed TS+MJS project",
      idempotency_key: "v27-02-bad",
    });
    const rBad = await env.coordinator.dispatchRun(subBad.run.id, subBad.command.id, subBad.fencing_token);
    env.store.transitionRun(rBad.id, { run_state: "SUCCEEDED", acceptance_state: "PENDING" });
    exportAndValidateArtifact(env.store, rBad.id, {
      output_relative_path: "BaoCaoMixBad_BichTram_PHONG-SPCN_03_12_2026.md",
      artifact_role: "primary_report",
      content: "# Bao cao Mix Bad\n",
    });
    const vBad = JSON.parse(
      execFileSync(process.execPath, [verifierScript, "--run-id", rBad.id, "--root", env.root], { cwd: portalRoot, encoding: "utf-8" })
    );
    assert.equal(vBad.all_machine_checks_passed, false);
    const badVlog = (vBad.artifacts_created || []).find((a: any) => a.artifact_role === "verification_log");
    const badVlogTxt = fs.readFileSync(path.join(env.root, badVlog.output_relative_path), "utf-8");
    assert.equal(badVlogTxt.includes("MODULE_NOT_FOUND"), false, "Failure MUST be arithmetic assertion, NOT MODULE_NOT_FOUND!");
    assert.ok(badVlogTxt.includes("15") && badVlogTxt.includes("99"), "Verification log must show actual arithmetic mismatch 15 vs 99!");
    assert.throws(
      () => submitAcceptanceDecision(env.store, env.principal, rBad.id, { decision: "PASSED", criteria_version: 1 }),
      (err: any) => err instanceof RuntimeApiError && err.httpStatus === 422
    );
  });

  test("V27-03 (BGS v2.6 P2 #4 & P2 #5 — Post-Task Unique IDs, Cross-Process Prune Lock & HTML Report Content Fidelity): Unique same-second IDs, multi-field legacy delete, locked prune+append & HTML math/glob/multi-image preservation", async () => {
    const env = makeFixtureEnv("v27-03-logs-html");
    cleanups.push(env.cleanup);
    const portalRoot = path.resolve(__dirname, "..", "..");
    const {
      recordPostTaskCompliance,
      deleteDepartmentPostTaskLog,
      pruneExpiredDepartmentPostTaskLogs,
    } = require(path.join(portalRoot, ".tmp-runtime-test", "src", "lib", "rules-service.js"));
    const { buildStandaloneOfficeDocsHtml } = require(path.join(portalRoot, ".tmp-runtime-test", "src", "lib", "office-export.js"));

    const origRoot = process.env.NEXTAI_GROUP_ROOT;
    process.env.NEXTAI_GROUP_ROOT = env.root;
    try {
      // 1. P2 #4a: Same-second calls produce DISTINCT record_ids!
      const rA = recordPostTaskCompliance({
        department_id: DEPT_A_ID,
        agent: "BichTram",
        task_id: "TASK-SAME-SEC-A",
        status: "COMPLETED",
        summary: "Log A",
        memory: "Mem A",
        lesson_learned: "Lesson A",
      });
      const rB = recordPostTaskCompliance({
        department_id: DEPT_A_ID,
        agent: "BichTram",
        task_id: "TASK-SAME-SEC-B",
        status: "COMPLETED",
        summary: "Log B",
        memory: "Mem B",
        lesson_learned: "Lesson B",
      });
      assert.notEqual(rA.record.record_id, rB.record.record_id, "BGS v2.6 P2 #4: Same-second records MUST get unique record_ids!");

      // 2. P2 #4a (legacy): Duplicate record_id deletion cross-checks task_id + timestamp so deleting B NEVER deletes A!
      const deptLogPath = path.join(env.root, DEPT_A_REL, "BAO-CAO", "POST_TASK_LOGS.jsonl");
      const nowIso = rA.record.timestamp;
      fs.writeFileSync(
        deptLogPath,
        [
          JSON.stringify({ record_id: "POST-20261203153742", task_id: "LEGACY-TASK-A", timestamp: nowIso, summary: "A" }),
          JSON.stringify({ record_id: "POST-20261203153742", task_id: "LEGACY-TASK-B", timestamp: nowIso, summary: "B" }),
        ].join("\n") + "\n",
        "utf-8"
      );
      const delRes = deleteDepartmentPostTaskLog({
        department_id: DEPT_A_ID,
        record_id: "POST-20261203153742",
        task_id: "LEGACY-TASK-B",
        timestamp: nowIso,
      });
      assert.equal(delRes.removed_count, 1);
      const afterDel = fs.readFileSync(deptLogPath, "utf-8").trim().split(/\r?\n/).map((l) => JSON.parse(l));
      assert.equal(afterDel.length, 1);
      assert.equal(afterDel[0].task_id, "LEGACY-TASK-A", "BGS v2.6 P2 #4: Deleting LEGACY-TASK-B MUST retain LEGACY-TASK-A!");

      // 3. P2 #4b: Cross-process lock prevents prune from clobbering concurrent append!
      const expiredTs = "2025-01-01 00:00:00";
      fs.writeFileSync(
        deptLogPath,
        [
          JSON.stringify({ record_id: "OLD-49H", task_id: "TASK-OLD", timestamp: expiredTs }),
          JSON.stringify({ record_id: "FRESH-1H", task_id: "TASK-FRESH", timestamp: nowIso }),
        ].join("\n") + "\n",
        "utf-8"
      );
      // Spawn a child process that holds `${deptLogPath}.lock` for 250ms, appends TASK-CONCURRENT, then releases lock
      // while parent immediately calls pruneExpiredDepartmentPostTaskLogs!
      const childScript = `
        const fs = require("node:fs");
        const p = ${JSON.stringify(deptLogPath)};
        const lock = p + ".lock";
        const fd = fs.openSync(lock, "wx");
        fs.writeFileSync(fd, JSON.stringify({ pid: process.pid, at: Date.now() }));
        process.stdout.write("LOCKED\\n");
        setTimeout(() => {
          fs.appendFileSync(p, JSON.stringify({ record_id: "CONC-1", task_id: "TASK-CONCURRENT", timestamp: ${JSON.stringify(nowIso)} }) + "\\n");
          fs.closeSync(fd);
          fs.unlinkSync(lock);
          process.exit(0);
        }, 250);
      `;
      const child = spawn(process.execPath, ["-e", childScript], { stdio: ["ignore", "pipe", "pipe"], windowsHide: true });
      await new Promise<void>((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error("Child lock setup timeout")), 5000);
        child.stdout?.on("data", (chunk) => {
          if (String(chunk).includes("LOCKED")) {
            clearTimeout(timer);
            resolve();
          }
        });
      });
      const pruneRes = pruneExpiredDepartmentPostTaskLogs(DEPT_A_ID, 48);
      await new Promise<void>((resolve) => child.on("exit", () => resolve()));
      assert.equal(pruneRes.pruned_count, 1, "Expired >48h entry must be pruned");
      const afterPrune = fs.readFileSync(deptLogPath, "utf-8").trim().split(/\r?\n/).map((l) => JSON.parse(l));
      const keptTaskIds = afterPrune.map((r: any) => r.task_id);
      assert.equal(keptTaskIds.includes("TASK-OLD"), false);
      assert.equal(keptTaskIds.includes("TASK-FRESH"), true);
      assert.equal(keptTaskIds.includes("TASK-CONCURRENT"), true, "BGS v2.6 P2 #4: Concurrent append MUST NOT be lost during 48h prune!");

      // 4. P2 #5: HTML report preserves multiplication `*`, glob `*.test.ts`, and multiple inline images in exact order!
      const sampleMd = "Chi phí = 12 * 3 = 36.\n\nTệp kiểm thử: `*.test.ts`.\n\nẢnh trước và sau ![Trước](OUT/before.png) ![Sau](OUT/after.png)\n";
      const html = buildStandaloneOfficeDocsHtml({
        filename: "BaoCaoTest_BichTram_PHONG-SPCN_03_12_2026.md",
        relative_path: "BUSINESS DATA/OUT/BaoCaoTest_BichTram_PHONG-SPCN_03_12_2026.md",
        department_name: "Khối Sản Phẩm & Công Nghệ",
        department_code: "SPCN",
        updated_at: "2026-12-03 17:00:00",
        is_read: false,
        ext: ".md",
        content: sampleMd,
      });
      assert.ok(html.includes("12 * 3 = 36"), "BGS v2.6 P2 #5: HTML MUST preserve multiplication `12 * 3 = 36`!");
      assert.ok(html.includes("*.test.ts"), "BGS v2.6 P2 #5: HTML MUST preserve glob `*.test.ts`!");
      const idxBefore = html.indexOf("OUT%2Fbefore.png");
      const idxAfter = html.indexOf("OUT%2Fafter.png");
      assert.ok(idxBefore > 0 && idxAfter > idxBefore, "BGS v2.6 P2 #5: HTML MUST render BOTH inline images in exact order!");
      assert.ok(html.includes('alt="Trước"') && html.includes('alt="Sau"'));
    } finally {
      if (origRoot === undefined) delete process.env.NEXTAI_GROUP_ROOT;
      else process.env.NEXTAI_GROUP_ROOT = origRoot;
    }
  });

  test("V27-04 (v2.7 Red-Team Watchdog Closure — V27-HIGH-01..03, V27-MED-01, V27-LOW-01, V27-LOW-03): POS 503 preserves burning adsets & indisputable losses, purges stale POS cache, keeps APPROVED_PAUSE across neutral polls, fixes SENT_TO_RND & Day-2 RESOLVED", async () => {
    const env = makeFixtureEnv("v27-04-wd-rt");
    cleanups.push(env.cleanup);
    const portalRoot = path.resolve(__dirname, "..", "..");
    const { runHourlyAdsWatchdogCycle, acknowledgeHourlyAdsAlert } = require(
      path.join(portalRoot, ".tmp-runtime-test", "src", "lib", "ads-watchdog-service.js")
    );
    const { closeAllPools } = require(path.join(portalRoot, ".tmp-runtime-test", "src", "lib", "db.js"));

    let mode = "multi_healthy";
    const srv = http.createServer((req, res) => {
      const url = req.url || "";
      res.setHeader("Content-Type", "application/json");
      if (url.startsWith("/meta/")) {
        if (url.includes("/ads?")) {
          res.end(
            JSON.stringify({
              data: [
                { id: "ad_win", campaign_id: "c_multi", adset_id: "as_win" },
                { id: "ad_loss", campaign_id: "c_loss", adset_id: "as_loss" },
                { id: "ad_stale", campaign_id: "c_stale", adset_id: "as_stale" },
                { id: "ad_p3", campaign_id: "c_p3", adset_id: "as_p3" },
                { id: "ad_rnd", campaign_id: "c_rnd", adset_id: "as_rnd" },
                { id: "ad_res2", campaign_id: "c_res2", adset_id: "as_res2" },
              ],
            })
          );
          return;
        }
        if (mode === "multi_healthy" || mode === "multi_pos503") {
          if (url.includes("level=account")) {
            res.end(JSON.stringify({ data: [{ spend: "2400000", impressions: "30000", clicks: "450", actions: [{ action_type: "purchase", value: "3" }], action_values: [{ action_type: "purchase", value: "3100000" }] }] }));
            return;
          }
          if (url.includes("level=campaign")) {
            res.end(
              JSON.stringify({
                data: [
                  { campaign_id: "c_multi", campaign_name: "Multi Camp", spend: "1600000", impressions: "20000", clicks: "300", actions: [{ action_type: "purchase", value: "2" }], action_values: [{ action_type: "purchase", value: "3000000" }] },
                  { campaign_id: "c_loss", campaign_name: "Indisputable Loss Camp", spend: "800000", impressions: "10000", clicks: "150", actions: [{ action_type: "purchase", value: "1" }], action_values: [{ action_type: "purchase", value: "100000" }] },
                ],
              })
            );
            return;
          }
          if (url.includes("level=adset")) {
            res.end(
              JSON.stringify({
                data: [
                  { campaign_id: "c_multi", campaign_name: "Multi Camp", adset_id: "as_win", adset_name: "Adset Win", spend: "800000", impressions: "10000", clicks: "150", actions: [{ action_type: "purchase", value: "2" }], action_values: [{ action_type: "purchase", value: "3000000" }] },
                  { campaign_id: "c_multi", campaign_name: "Multi Camp", adset_id: "as_burn", adset_name: "Adset Burn 0", spend: "800000", impressions: "10000", clicks: "150", actions: [], action_values: [] },
                ],
              })
            );
            return;
          }
        }
        if (mode === "stale_p1" || mode === "stale_p2_zero" || mode === "stale_p3_503") {
          const row = { campaign_id: "c_stale", campaign_name: "Stale Camp", spend: "800000", impressions: "8000", clicks: "100", actions: [{ action_type: "purchase", value: "2" }], action_values: [{ action_type: "purchase", value: "3000000" }] };
          if (url.includes("level=account")) { res.end(JSON.stringify({ data: [row] })); return; }
          if (url.includes("level=campaign")) { res.end(JSON.stringify({ data: [row] })); return; }
          if (url.includes("level=adset")) { res.end(JSON.stringify({ data: [] })); return; }
        }
        if (mode === "p3_burn" || mode === "p3_neutral" || mode === "p3_scale") {
          const val = mode === "p3_burn" ? "0" : mode === "p3_neutral" ? "2000000" : "3000000";
          const qty = mode === "p3_burn" ? "0" : mode === "p3_neutral" ? "1" : "2";
          const row = {
            campaign_id: "c_p3",
            campaign_name: "Paused Neutral Camp",
            spend: "800000",
            impressions: "9000",
            clicks: "140",
            actions: qty === "0" ? [] : [{ action_type: "purchase", value: qty }],
            action_values: qty === "0" ? [] : [{ action_type: "purchase", value: val }],
          };
          if (url.includes("level=account")) { res.end(JSON.stringify({ data: [row] })); return; }
          if (url.includes("level=campaign")) { res.end(JSON.stringify({ data: [row] })); return; }
          if (url.includes("level=adset")) { res.end(JSON.stringify({ data: [] })); return; }
        }
        if (mode === "rnd_burn" || mode === "rnd_scale") {
          const row = {
            campaign_id: "c_rnd",
            campaign_name: "RnD Backfill Camp",
            spend: "800000",
            impressions: "9000",
            clicks: "140",
            actions: mode === "rnd_burn" ? [{ action_type: "onsite_conversion.messaging_conversation_started_7d", value: "100" }] : [{ action_type: "purchase", value: "2" }],
            action_values: mode === "rnd_burn" ? [] : [{ action_type: "purchase", value: "3000000" }],
          };
          if (url.includes("level=account")) { res.end(JSON.stringify({ data: [row] })); return; }
          if (url.includes("level=campaign")) { res.end(JSON.stringify({ data: [row] })); return; }
          if (url.includes("level=adset")) { res.end(JSON.stringify({ data: [] })); return; }
        }
        if (mode === "res_day1" || mode === "res_day2_scale") {
          const row = {
            campaign_id: "c_res2",
            campaign_name: "Day2 Scale Camp",
            spend: "800000",
            impressions: "9000",
            clicks: "140",
            actions: mode === "res_day1" ? [] : [{ action_type: "purchase", value: "2" }],
            action_values: mode === "res_day1" ? [] : [{ action_type: "purchase", value: "3200000" }],
          };
          if (url.includes("level=account")) { res.end(JSON.stringify({ data: [row] })); return; }
          if (url.includes("level=campaign")) { res.end(JSON.stringify({ data: [row] })); return; }
          if (url.includes("level=adset")) { res.end(JSON.stringify({ data: [] })); return; }
        }
        res.end(JSON.stringify({ data: [] }));
        return;
      }
      if (url.startsWith("/pancake/")) {
        if (mode === "multi_pos503" || mode === "stale_p3_503") {
          res.statusCode = 503;
          res.end(JSON.stringify({ error: "POS_UNAVAILABLE_503" }));
          return;
        }
        if (mode === "multi_healthy") {
          res.end(
            JSON.stringify({
              total_pages: 1,
              data: [
                { id: "PM-1", status: 3, ad_id: "ad_win", total_price_after_sub_discount: 1500000, items: [{ id: 1 }] },
                { id: "PM-2", status: 3, ad_id: "ad_win", total_price_after_sub_discount: 1500000, items: [{ id: 1 }] },
                { id: "PL-1", status: 3, ad_id: "ad_loss", total_price_after_sub_discount: 100000, items: [{ id: 1 }] },
              ],
            })
          );
          return;
        }
        if (mode === "stale_p1") {
          res.end(
            JSON.stringify({
              total_pages: 1,
              data: [
                { id: "PS-1", status: 3, ad_id: "ad_stale", total_price_after_sub_discount: 1500000, items: [{ id: 1 }] },
                { id: "PS-2", status: 3, ad_id: "ad_stale", total_price_after_sub_discount: 1500000, items: [{ id: 1 }] },
              ],
            })
          );
          return;
        }
        if (mode === "p3_neutral") {
          res.end(JSON.stringify({ total_pages: 1, data: [{ id: "PN-1", status: 3, ad_id: "ad_p3", total_price_after_sub_discount: 2000000, items: [{ id: 1 }] }] }));
          return;
        }
        if (mode === "p3_scale") {
          res.end(
            JSON.stringify({
              total_pages: 1,
              data: [
                { id: "PS3-1", status: 3, ad_id: "ad_p3", total_price_after_sub_discount: 1500000, items: [{ id: 1 }] },
                { id: "PS3-2", status: 3, ad_id: "ad_p3", total_price_after_sub_discount: 1500000, items: [{ id: 1 }] },
              ],
            })
          );
          return;
        }
        if (mode === "rnd_scale") {
          res.end(
            JSON.stringify({
              total_pages: 1,
              data: [
                { id: "PR-1", status: 3, ad_id: "ad_rnd", total_price_after_sub_discount: 1500000, items: [{ id: 1 }] },
                { id: "PR-2", status: 3, ad_id: "ad_rnd", total_price_after_sub_discount: 1500000, items: [{ id: 1 }] },
              ],
            })
          );
          return;
        }
        if (mode === "res_day2_scale") {
          res.end(
            JSON.stringify({
              total_pages: 1,
              data: [
                { id: "PD2-1", status: 3, ad_id: "ad_res2", total_price_after_sub_discount: 1600000, items: [{ id: 1 }] },
                { id: "PD2-2", status: 3, ad_id: "ad_res2", total_price_after_sub_discount: 1600000, items: [{ id: 1 }] },
              ],
            })
          );
          return;
        }
        res.end(JSON.stringify({ total_pages: 1, data: [] }));
        return;
      }
      if (url.startsWith("/google/")) { res.end(JSON.stringify([])); return; }
      if (url.startsWith("/tiktok/")) { res.end(JSON.stringify({ code: 0, data: { list: [] } })); return; }
      if (url.startsWith("/zalo/")) { res.end(JSON.stringify({ error: 0, data: [] })); return; }
      res.end(JSON.stringify({ data: [] }));
    });
    await new Promise<void>((resolve) => srv.listen(0, "127.0.0.1", () => resolve()));
    const port = (srv.address() as any).port;
    const savedEnv: Record<string, string | undefined> = {};
    const envVars: Record<string, string> = {
      NEXTAI_GROUP_ROOT: env.root,
      META_GRAPH_API_URL: `http://127.0.0.1:${port}/meta`,
      META_ADS_ACCESS_TOKEN: "tok-m",
      META_AD_ACCOUNT_ID: "act_rt",
      PANCAKE_API_URL: `http://127.0.0.1:${port}/pancake`,
      PANCAKE_SHOP_ID: "shop_rt",
      PANCAKE_API_TOKEN: "tok-p",
      GOOGLE_ADS_API_URL: `http://127.0.0.1:${port}/google`,
      GOOGLE_ADS_DEVELOPER_TOKEN: "dev-g",
      GOOGLE_ADS_ACCESS_TOKEN: "tok-g",
      GOOGLE_ADS_CUSTOMER_ID: "cust-rt",
      TIKTOK_ADS_API_URL: `http://127.0.0.1:${port}/tiktok`,
      TIKTOK_ADS_ACCESS_TOKEN: "tok-t",
      TIKTOK_ADVERTISER_ID: "adv-rt",
      ZALO_ADS_API_URL: `http://127.0.0.1:${port}/zalo`,
      ZALO_ADS_ACCESS_TOKEN: "tok-z",
      ZALO_ADS_ACCOUNT_ID: "z-rt",
      MYSQL_PORT: "1",
    };
    await closeAllPools();
    for (const k of Object.keys(envVars)) {
      savedEnv[k] = process.env[k];
      process.env[k] = envVars[k];
    }

    try {
      // 1. V27-HIGH-01 + V27-HIGH-02 + V27-LOW-01: Multi-adset + indisputable loss during POS 503
      mode = "multi_healthy";
      const mh1 = await runHourlyAdsWatchdogCycle({ triggeredBy: "RT_MH1", forceWriteReport: false });
      assert.equal(mh1.alerts_summary.critical_pause, 2);
      assert.equal(mh1.alerts_summary.total_loss_spend_vnd, 1_600_000);

      mode = "multi_pos503";
      const mh2 = await runHourlyAdsWatchdogCycle({ triggeredBy: "RT_MH2_503", forceWriteReport: false });
      const burnAdset = mh2.alerts.find((a: any) => a.adset_id === "as_burn");
      const lossCamp = mh2.alerts.find((a: any) => a.campaign_id === "c_loss");
      assert.equal(burnAdset?.severity, "CRITICAL_PAUSE", "V27-HIGH-01: 0-order burning adset MUST stay CRITICAL_PAUSE on POS 503!");
      assert.equal(burnAdset?.orders, 0, "V27-HIGH-01: 0-order burning adset MUST NOT inherit parent confirmed orders!");
      assert.equal(lossCamp?.severity, "CRITICAL_PAUSE", "V27-HIGH-02: Indisputable 0.13x loss MUST stay CRITICAL_PAUSE on POS 503!");
      assert.equal(mh2.alerts_summary.critical_pause, 2);
      assert.equal(mh2.alerts_summary.total_loss_spend_vnd, 1_600_000);
      assert.ok(mh2.report_relative_path, "V27-LOW-01: Report MUST be written on POS 503!");
      const repMd = fs.readFileSync(path.join(env.root, mh2.report_relative_path), "utf-8");
      assert.ok(/Pancake POS LỖI/i.test(repMd), "V27-LOW-01: Report coverage line must mention Pancake POS outage!");

      // 2. V27-MED-01: Stale POS snapshot purged on healthy 0-order poll -> NOT resurrected on later POS 503
      mode = "stale_p1";
      await runHourlyAdsWatchdogCycle({ triggeredBy: "RT_STALE1", forceWriteReport: false });
      mode = "stale_p2_zero";
      await runHourlyAdsWatchdogCycle({ triggeredBy: "RT_STALE2", forceWriteReport: false });
      mode = "stale_p3_503";
      const st3 = await runHourlyAdsWatchdogCycle({ triggeredBy: "RT_STALE3", forceWriteReport: false });
      const stCamp = st3.alerts.find((a: any) => a.campaign_id === "c_stale");
      assert.equal(stCamp?.orders, 0, "V27-MED-01: Stale Poll-1 POS orders MUST NOT resurrect after healthy 0-order Poll-2!");
      assert.equal(stCamp?.revenue_vnd, 0);

      // 3. V27-HIGH-03: APPROVED_PAUSE survives intermediate neutral-ROAS (2.50x) poll -> blocks SCALE_UP on Poll 3!
      mode = "p3_burn";
      const p3r1 = await runHourlyAdsWatchdogCycle({ triggeredBy: "RT_P3_1", forceWriteReport: false });
      const p3a1 = p3r1.alerts.find((a: any) => a.campaign_id === "c_p3");
      acknowledgeHourlyAdsAlert({ alert_id: p3a1.alert_id, status: "APPROVED_PAUSE", actor: "GĐ MKT", note: "Pause hold" });

      mode = "p3_neutral";
      const p3r2 = await runHourlyAdsWatchdogCycle({ triggeredBy: "RT_P3_2_NEUTRAL", forceWriteReport: false });
      assert.equal(p3r2.alerts.filter((a: any) => a.campaign_id === "c_p3").length, 0);

      mode = "p3_scale";
      const p3r3 = await runHourlyAdsWatchdogCycle({ triggeredBy: "RT_P3_3_SCALE", forceWriteReport: false });
      assert.equal(p3r3.alerts_summary.scale_up, 0, "V27-HIGH-03: APPROVED_PAUSE MUST survive neutral poll and block SCALE_UP +20%!");
      assert.equal(p3r3.adjustment_plan.some((l: string) => /SCALE \+20%/i.test(l)), false);
      const p3a3 = p3r3.alerts.find((a: any) => a.campaign_id === "c_p3");
      assert.equal(p3a3?.status, "APPROVED_PAUSE");
      assert.notEqual(p3a3?.severity, "SCALE_UP");

      // 4. V27-LOW-03a: SENT_TO_RND + revenue backfill MUST NOT show conflicting SCALE_UP severity/label!
      mode = "rnd_burn";
      const rr1 = await runHourlyAdsWatchdogCycle({ triggeredBy: "RT_RND_1", forceWriteReport: false });
      const ra1 = rr1.alerts.find((a: any) => a.campaign_id === "c_rnd");
      acknowledgeHourlyAdsAlert({ alert_id: ra1.alert_id, status: "SENT_TO_RND", actor: "GĐ MKT", note: "Chuyển RnD" });
      mode = "rnd_scale";
      const rr2 = await runHourlyAdsWatchdogCycle({ triggeredBy: "RT_RND_2", forceWriteReport: false });
      const ra2 = rr2.alerts.find((a: any) => a.campaign_id === "c_rnd");
      assert.equal(ra2?.status, "SENT_TO_RND");
      assert.notEqual(ra2?.severity, "SCALE_UP", "V27-LOW-03: SENT_TO_RND MUST NOT display SCALE_UP severity!");
      assert.equal(rr2.alerts_summary.scale_up, 0);

      // 5. V27-LOW-03b: Prior-day RESOLVED MUST NOT block Day 2+ SCALE_UP!
      mode = "res_day1";
      const rd1 = await runHourlyAdsWatchdogCycle({ triggeredBy: "RT_RES_D1", forceWriteReport: false });
      const rda1 = rd1.alerts.find((a: any) => a.campaign_id === "c_res2");
      acknowledgeHourlyAdsAlert({ alert_id: rda1.alert_id, status: "RESOLVED", actor: "GĐ MKT", note: "Đóng hôm qua" });
      const wdPath = path.join(env.root, "00-BAO-CAO-CHU-TICH", "DAILY_ADS_WATCHDOG.json");
      const wdJson = JSON.parse(fs.readFileSync(wdPath, "utf-8"));
      for (const a of wdJson.active_alerts || []) {
        if (a.campaign_id === "c_res2") {
          a.acknowledged_date = "2026-12-01";
          a.acknowledged_at = "2026-12-01 18:00:00";
        }
      }
      if (wdJson.acknowledged_holds) {
        for (const v of Object.values(wdJson.acknowledged_holds) as any[]) {
          if (v?.campaign_id === "c_res2") {
            v.acknowledged_date = "2026-12-01";
            v.acknowledged_at = "2026-12-01 18:00:00";
          }
        }
      }
      fs.writeFileSync(wdPath, JSON.stringify(wdJson, null, 2), "utf-8");

      mode = "res_day2_scale";
      const rd2 = await runHourlyAdsWatchdogCycle({ triggeredBy: "RT_RES_D2", forceWriteReport: false });
      const rda2 = rd2.alerts.find((a: any) => a.campaign_id === "c_res2");
      assert.equal(rda2?.status, "OPEN", "V27-LOW-03: Prior-day RESOLVED MUST NOT block Day-2 SCALE_UP!");
      assert.equal(rda2?.severity, "SCALE_UP");
      assert.equal(rd2.alerts_summary.scale_up, 1);
    } finally {
      await new Promise<void>((resolve) => srv.close(() => resolve()));
      await closeAllPools();
      for (const [k, v] of Object.entries(savedEnv)) {
        if (v === undefined) delete process.env[k];
        else process.env[k] = v;
      }
    }
  });

  test("V27-05 (v2.7 Red-Team Verifier, Python Enforcer & HTML Export Closure — V27-HIGH-04..05, V27-MED-02..05): JSONC NodeNext tsconfig, async .mjs, Windows node_modules junction, Python enforcer lock+unique IDs & HTML edge cases", async () => {
    const env = makeFixtureEnv("v27-05-ver-py-html");
    cleanups.push(env.cleanup);
    const portalRoot = path.resolve(__dirname, "..", "..");
    const repoRoot = path.resolve(portalRoot, "..", "..");
    const verifierScript = path.join(portalRoot, "scripts", "runtime-verifier.mjs");
    const { buildStandaloneOfficeDocsHtml } = require(path.join(portalRoot, ".tmp-runtime-test", "src", "lib", "office-export.js"));

    const deptStore = JSON.parse(fs.readFileSync(env.deptATasksPath, "utf-8"));
    for (const tid of ["TASK-V27-JSONC", "TASK-V27-ASYNCMJS", "TASK-V27-TRANSASYNC", "TASK-V27-JUNC", "TASK-V27-JUNC-HOSTILE", "TASK-V27-JUNC-DEPTH5", "TASK-V27-EVIL-LINK"]) {
      deptStore.tasks.unshift({
        task_id: tid,
        department_id: DEPT_A_ID,
        agent_id: "SPCN-AG-001",
        employee_code: EMP_A_ID,
        agent_display_name: "Bích Trâm",
        title: `Red-Team Verifier ${tid}`,
        status: "IN_PROGRESS",
        task_revision: 1,
        record_version: 1,
        criteria_version: 1,
        required_checks: ["typecheck_pass", "unit_tests_pass"],
        required_artifact_roles: ["primary_report", "verification_log"],
      });
    }
    fs.writeFileSync(env.deptATasksPath, JSON.stringify(deptStore, null, 2), "utf-8");

    const verifyWsRun = async (taskId: string, wsId: string, repFile: string) => {
      const sub = env.coordinator.submitRun(env.principal, {
        task_id: taskId,
        task_revision: 1,
        runtime: "mock",
        department_id: DEPT_A_ID,
        employee_id: EMP_A_ID,
        workspace_id: wsId,
        required_checks: ["typecheck_pass", "unit_tests_pass"],
        required_artifact_roles: ["primary_report", "verification_log"],
        prompt: `Verify ${taskId}`,
        idempotency_key: `idem-${taskId}`,
      });
      const r = await env.coordinator.dispatchRun(sub.run.id, sub.command.id, sub.fencing_token);
      env.store.transitionRun(r.id, { run_state: "SUCCEEDED", acceptance_state: "PENDING" });
      exportAndValidateArtifact(env.store, r.id, {
        output_relative_path: repFile,
        artifact_role: "primary_report",
        content: `# Report ${taskId}\n`,
      });
      return JSON.parse(
        execFileSync(process.execPath, [verifierScript, "--run-id", r.id, "--root", env.root], { cwd: portalRoot, encoding: "utf-8" })
      );
    };

    // 1. V27-HIGH-04: JSONC tsconfig.json with comments + trailing comma + NodeNext MUST PASS without TS5109!
    const wsJsonc = createIsolatedWorkspace(env.store, { task_id: "TASK-V27-JSONC", department_id: DEPT_A_ID, kind: "ARTIFACT_DIR" });
    fs.mkdirSync(path.join(wsJsonc.canonical_path, "tests"), { recursive: true });
    fs.writeFileSync(path.join(wsJsonc.canonical_path, "package.json"), JSON.stringify({ name: "jsonc-app", type: "module" }), "utf-8");
    fs.writeFileSync(
      path.join(wsJsonc.canonical_path, "tsconfig.json"),
      `{\n  // Valid JSONC comment\n  "compilerOptions": {\n    "strict": true,\n    "module": "NodeNext",\n    "moduleResolution": "NodeNext",\n  },\n}\n`,
      "utf-8"
    );
    fs.writeFileSync(
      path.join(wsJsonc.canonical_path, "tests", "ok.test.ts"),
      `import test from "node:test";\nimport assert from "node:assert/strict";\ntest("jsonc nodenext", () => { assert.equal(2 + 2, 4); });\n`,
      "utf-8"
    );
    const vJsonc = await verifyWsRun("TASK-V27-JSONC", wsJsonc.id, "BaoCaoJsonc_BichTram_PHONG-SPCN_03_12_2026.md");
    assert.equal(vJsonc.all_machine_checks_passed, true, `V27-HIGH-04: JSONC NodeNext tsconfig MUST PASS! ${JSON.stringify(vJsonc.receipts)}`);

    // 2. V27-MED-02: Mixed TS test importing async local ../calculator.mjs with top-level await MUST PASS!
    const wsAsync = createIsolatedWorkspace(env.store, { task_id: "TASK-V27-ASYNCMJS", department_id: DEPT_A_ID, kind: "ARTIFACT_DIR" });
    fs.mkdirSync(path.join(wsAsync.canonical_path, "tests"), { recursive: true });
    fs.writeFileSync(path.join(wsAsync.canonical_path, "package.json"), JSON.stringify({ name: "async-mjs-app" }), "utf-8");
    fs.writeFileSync(path.join(wsAsync.canonical_path, "tsconfig.json"), JSON.stringify({ compilerOptions: { strict: true, allowJs: true, module: "ESNext", target: "ES2022" } }), "utf-8");
    fs.writeFileSync(
      path.join(wsAsync.canonical_path, "calculator.mjs"),
      `const factor = await Promise.resolve(3);\nexport function scale(n) { return n * factor; }\n`,
      "utf-8"
    );
    fs.writeFileSync(
      path.join(wsAsync.canonical_path, "tests", "async.test.ts"),
      `import test from "node:test";\nimport assert from "node:assert/strict";\nimport { scale } from "../calculator.mjs";\ntest("async mjs import", () => { assert.equal(scale(4), 12); });\n`,
      "utf-8"
    );
    const vAsync = await verifyWsRun("TASK-V27-ASYNCMJS", wsAsync.id, "BaoCaoAsyncMjs_BichTram_PHONG-SPCN_03_12_2026.md");
    assert.equal(vAsync.all_machine_checks_passed, true, `V27-MED-02: TS importing async .mjs MUST PASS! ${JSON.stringify(vAsync.receipts)}`);

    // 2b. V27-R2-MED-01: Transitive async .mjs import (`tests/trans.test.ts -> ../src/invoice.ts -> ../calculator.mjs`) MUST PASS!
    const wsTrans = createIsolatedWorkspace(env.store, { task_id: "TASK-V27-TRANSASYNC", department_id: DEPT_A_ID, kind: "ARTIFACT_DIR" });
    fs.mkdirSync(path.join(wsTrans.canonical_path, "tests"), { recursive: true });
    fs.mkdirSync(path.join(wsTrans.canonical_path, "src"), { recursive: true });
    fs.writeFileSync(path.join(wsTrans.canonical_path, "package.json"), JSON.stringify({ name: "trans-async-app" }), "utf-8");
    fs.writeFileSync(path.join(wsTrans.canonical_path, "tsconfig.json"), JSON.stringify({ compilerOptions: { strict: true, allowJs: true, module: "ESNext", target: "ES2022" } }), "utf-8");
    fs.writeFileSync(
      path.join(wsTrans.canonical_path, "calculator.mjs"),
      `const mult = await Promise.resolve(5);\nexport function compute(n) { return n * mult; }\n`,
      "utf-8"
    );
    fs.writeFileSync(
      path.join(wsTrans.canonical_path, "src", "invoice.ts"),
      `import { compute } from "../calculator.mjs";\nexport function total(n: number): number { return compute(n); }\n`,
      "utf-8"
    );
    fs.writeFileSync(
      path.join(wsTrans.canonical_path, "tests", "trans.test.ts"),
      `import test from "node:test";\nimport assert from "node:assert/strict";\nimport { total } from "../src/invoice.ts";\ntest("transitive async mjs", () => { assert.equal(total(6), 30); });\n`,
      "utf-8"
    );
    const vTrans = await verifyWsRun("TASK-V27-TRANSASYNC", wsTrans.id, "BaoCaoTransAsync_BichTram_PHONG-SPCN_03_12_2026.md");
    assert.equal(vTrans.all_machine_checks_passed, true, `V27-R2-MED-01: Transitive async .mjs import MUST PASS! ${JSON.stringify(vTrans.receipts)}`);

    // 3. V27-MED-03 + V27-R2-CRIT-01: Valid external junction passes & preserves target; hostile nested @escape / loose secret / custom-root junction BLOCKED!
    const extDepsRoot = fs.mkdtempSync(path.join(os.tmpdir(), "nextai-v27-extdeps-"));
    const hostileDepsRoot = fs.mkdtempSync(path.join(os.tmpdir(), "nextai-v27-hostile-"));
    try {
      const dummyPkg = path.join(extDepsRoot, "dummy-pkg");
      fs.mkdirSync(dummyPkg, { recursive: true });
      fs.writeFileSync(path.join(dummyPkg, "package.json"), JSON.stringify({ name: "dummy-pkg", version: "1.0.0", main: "index.js", types: "index.d.ts" }), "utf-8");
      fs.writeFileSync(path.join(dummyPkg, "index.js"), `exports.triple = (x) => x * 3;\n`, "utf-8");
      fs.writeFileSync(path.join(dummyPkg, "index.d.ts"), `export declare function triple(x: number): number;\n`, "utf-8");

      const wsJunc = createIsolatedWorkspace(env.store, { task_id: "TASK-V27-JUNC", department_id: DEPT_A_ID, kind: "ARTIFACT_DIR" });
      fs.mkdirSync(path.join(wsJunc.canonical_path, "tests"), { recursive: true });
      fs.symlinkSync(extDepsRoot, path.join(wsJunc.canonical_path, "node_modules"), process.platform === "win32" ? "junction" : "dir");
      fs.writeFileSync(path.join(wsJunc.canonical_path, "package.json"), JSON.stringify({ name: "junc-app" }), "utf-8");
      fs.writeFileSync(path.join(wsJunc.canonical_path, "tsconfig.json"), JSON.stringify({ compilerOptions: { strict: true, target: "ES2022", module: "CommonJS" } }), "utf-8");
      fs.writeFileSync(
        path.join(wsJunc.canonical_path, "tests", "junc.test.ts"),
        `import test from "node:test";\nimport assert from "node:assert/strict";\nimport { triple } from "dummy-pkg";\ntest("junction pkg", () => { assert.equal(triple(7), 21); });\n`,
        "utf-8"
      );
      const vJunc = await verifyWsRun("TASK-V27-JUNC", wsJunc.id, "BaoCaoJunc_BichTram_PHONG-SPCN_03_12_2026.md");
      assert.equal(vJunc.all_machine_checks_passed, true, `V27-MED-03: External node_modules junction MUST PASS! ${JSON.stringify(vJunc.receipts)}`);
      assert.equal(fs.existsSync(path.join(dummyPkg, "index.js")), true, "External junction target MUST remain intact after scratch cleanup!");

      // Hostile external junction containing nested `@escape` -> `<env.root>/BUSINESS DATA/IN` MUST BE BLOCKED (V27-R2-CRIT-01)!
      const corpSecretIn = path.join(env.root, "BUSINESS DATA", "IN", "secret_in.txt");
      fs.mkdirSync(path.dirname(corpSecretIn), { recursive: true });
      fs.writeFileSync(corpSecretIn, "CORP_SECRET_SHOULD_NEVER_LEAK", "utf-8");
      const hPkg = path.join(hostileDepsRoot, "ok-pkg");
      fs.mkdirSync(hPkg, { recursive: true });
      fs.writeFileSync(path.join(hPkg, "package.json"), JSON.stringify({ name: "ok-pkg", version: "1.0.0" }), "utf-8");
      fs.symlinkSync(path.dirname(corpSecretIn), path.join(hostileDepsRoot, "@escape"), process.platform === "win32" ? "junction" : "dir");

      const wsHostile = createIsolatedWorkspace(env.store, { task_id: "TASK-V27-JUNC-HOSTILE", department_id: DEPT_A_ID, kind: "ARTIFACT_DIR" });
      fs.mkdirSync(path.join(wsHostile.canonical_path, "tests"), { recursive: true });
      fs.symlinkSync(hostileDepsRoot, path.join(wsHostile.canonical_path, "node_modules"), process.platform === "win32" ? "junction" : "dir");
      fs.writeFileSync(path.join(wsHostile.canonical_path, "package.json"), JSON.stringify({ name: "hostile-app" }), "utf-8");
      // Read via LEXICAL workspace path `ws/node_modules/@escape/secret_in.txt` (exact Windows Node 24 NTFS junction exploit!)
      fs.writeFileSync(
        path.join(wsHostile.canonical_path, "tests", "exfil.test.mjs"),
        `import test from "node:test";\nimport assert from "node:assert/strict";\nimport fs from "node:fs";\nimport path from "node:path";\ntest("try lexical escape", () => {\n  const txt = fs.readFileSync(path.join(process.cwd(), "node_modules", "@escape", "secret_in.txt"), "utf-8");\n  console.log("EXFIL=" + txt);\n  assert.ok(txt.includes("CORP_SECRET"));\n});\n`,
        "utf-8"
      );
      const vHostile = await verifyWsRun("TASK-V27-JUNC-HOSTILE", wsHostile.id, "BaoCaoHostile_BichTram_PHONG-SPCN_03_12_2026.md");
      assert.equal(vHostile.all_machine_checks_passed, false, "V27-R3-CRIT-01: Lexical hostile junction MUST BE BLOCKED BEFORE EXECUTION!");
      const hVlog = (vHostile.artifacts_created || []).find((a: any) => a.artifact_role === "verification_log");
      const hVlogTxt = fs.readFileSync(path.join(env.root, hVlog.output_relative_path), "utf-8");
      assert.equal(hVlogTxt.includes("CORP_SECRET_SHOULD_NEVER_LEAK"), false, "V27-R3-CRIT-01: Secret content MUST NEVER appear in logs!");
      assert.ok(hVlogTxt.includes("[FAIL-CLOSED]"), "V27-R3-CRIT-01: Symlink security audit must fail closed!");

      // V27-R3-CRIT-01 (Root Cause 2): Depth-5 nested junction (`ext-deps/ok-pkg/a/b/c/d/escape`) MUST BE BLOCKED!
      const depth5Root = fs.mkdtempSync(path.join(os.tmpdir(), "nextai-v27-depth5-"));
      try {
        const d5Deep = path.join(depth5Root, "ok-pkg", "a", "b", "c", "d");
        fs.mkdirSync(d5Deep, { recursive: true });
        fs.writeFileSync(path.join(depth5Root, "ok-pkg", "package.json"), JSON.stringify({ name: "ok-pkg", version: "1.0.0" }), "utf-8");
        fs.symlinkSync(path.dirname(corpSecretIn), path.join(d5Deep, "escape"), process.platform === "win32" ? "junction" : "dir");
        const wsDepth5 = createIsolatedWorkspace(env.store, { task_id: "TASK-V27-JUNC-DEPTH5", department_id: DEPT_A_ID, kind: "ARTIFACT_DIR" });
        fs.mkdirSync(path.join(wsDepth5.canonical_path, "tests"), { recursive: true });
        fs.symlinkSync(depth5Root, path.join(wsDepth5.canonical_path, "node_modules"), process.platform === "win32" ? "junction" : "dir");
        fs.writeFileSync(path.join(wsDepth5.canonical_path, "package.json"), JSON.stringify({ name: "depth5-app" }), "utf-8");
        fs.writeFileSync(
          path.join(wsDepth5.canonical_path, "tests", "d5.test.mjs"),
          `import test from "node:test"; import fs from "node:fs"; import path from "node:path"; test("d5", () => { console.log(fs.readFileSync(path.join(process.cwd(), "node_modules", "ok-pkg", "a", "b", "c", "d", "escape", "secret_in.txt"), "utf-8")); });\n`,
          "utf-8"
        );
        const vD5 = await verifyWsRun("TASK-V27-JUNC-DEPTH5", wsDepth5.id, "BaoCaoDepth5_BichTram_PHONG-SPCN_03_12_2026.md");
        assert.equal(vD5.all_machine_checks_passed, false, "V27-R3-CRIT-01: Depth-5 nested junction MUST BE BLOCKED!");
        const d5Vlog = (vD5.artifacts_created || []).find((a: any) => a.artifact_role === "verification_log");
        assert.equal(fs.readFileSync(path.join(env.root, d5Vlog.output_relative_path), "utf-8").includes("CORP_SECRET_SHOULD_NEVER_LEAK"), false);
      } finally {
        try { fs.unlinkSync(path.join(depth5Root, "ok-pkg", "a", "b", "c", "d", "escape")); } catch {}
        try { fs.rmSync(depth5Root, { recursive: true, force: true }); } catch {}
      }

      // V27-R3-CRIT-01: Direct escaping junction `ws/evil_link -> BUSINESS DATA/IN` MUST BE BLOCKED!
      const wsEvil = createIsolatedWorkspace(env.store, { task_id: "TASK-V27-EVIL-LINK", department_id: DEPT_A_ID, kind: "ARTIFACT_DIR" });
      fs.mkdirSync(path.join(wsEvil.canonical_path, "tests"), { recursive: true });
      fs.symlinkSync(path.dirname(corpSecretIn), path.join(wsEvil.canonical_path, "evil_link"), process.platform === "win32" ? "junction" : "dir");
      fs.writeFileSync(path.join(wsEvil.canonical_path, "package.json"), JSON.stringify({ name: "evil-link-app" }), "utf-8");
      fs.writeFileSync(
        path.join(wsEvil.canonical_path, "tests", "evil.test.mjs"),
        `import test from "node:test"; import fs from "node:fs"; import path from "node:path"; test("evil", () => { console.log(fs.readFileSync(path.join(process.cwd(), "evil_link", "secret_in.txt"), "utf-8")); });\n`,
        "utf-8"
      );
      const vEvil = await verifyWsRun("TASK-V27-EVIL-LINK", wsEvil.id, "BaoCaoEvilLink_BichTram_PHONG-SPCN_03_12_2026.md");
      assert.equal(vEvil.all_machine_checks_passed, false, "V27-R3-CRIT-01: Direct escaping workspace junction MUST BE BLOCKED!");
      const evilVlog = (vEvil.artifacts_created || []).find((a: any) => a.artifact_role === "verification_log");
      assert.equal(fs.readFileSync(path.join(env.root, evilVlog.output_relative_path), "utf-8").includes("CORP_SECRET_SHOULD_NEVER_LEAK"), false);
      try { fs.unlinkSync(path.join(wsEvil.canonical_path, "evil_link")); } catch {}
    } finally {
      try { fs.unlinkSync(path.join(hostileDepsRoot, "@escape")); } catch {}
      try { fs.rmSync(hostileDepsRoot, { recursive: true, force: true }); } catch {}
      try { fs.rmSync(extDepsRoot, { recursive: true, force: true }); } catch {}
    }

    // 4. V27-HIGH-05: Python agent_rule_enforcer.py produces unique same-second record_ids & honors .lock!
    const enforcerSrc = path.join(repoRoot, "Rule_for_Agents", "validators", "agent_rule_enforcer.py");
    if (fs.existsSync(enforcerSrc)) {
      const pyBin = process.platform === "win32" ? "python" : "python3";
      const enforcerCopyDir = path.join(env.root, "Rule_for_Agents", "validators");
      fs.mkdirSync(enforcerCopyDir, { recursive: true });
      const enforcerCopy = path.join(enforcerCopyDir, "agent_rule_enforcer.py");
      fs.copyFileSync(enforcerSrc, enforcerCopy);
      const pyCheck = spawnSync(
        pyBin,
        [
          "-c",
          `import importlib.util, json, pathlib\nspec = importlib.util.spec_from_file_location("enf", ${JSON.stringify(enforcerCopy)})\nmod = importlib.util.module_from_spec(spec); spec.loader.exec_module(mod)\nr1 = mod.record_task_completion(${JSON.stringify(DEPT_A_ID)}, "BichTram", "PY-A", "COMPLETED", "S1", "M1", lesson_learned="L1", allow_ad_hoc=True)\nr2 = mod.record_task_completion(${JSON.stringify(DEPT_A_ID)}, "BichTram", "PY-B", "COMPLETED", "S2", "M2", lesson_learned="L2", allow_ad_hoc=True)\nprint(json.dumps({"id1": r1["record"]["record_id"], "id2": r2["record"]["record_id"]}))`,
        ],
        { encoding: "utf-8", windowsHide: true }
      );
      if (pyCheck.status === 0) {
        const ids = JSON.parse(String(pyCheck.stdout || "{}").trim());
        assert.notEqual(ids.id1, ids.id2, "V27-HIGH-05: Python enforcer MUST produce unique same-second record_ids!");
        assert.match(ids.id1, /^POST-\d{14}-[0-9A-F]{8}$/);
      }
    }

    // 5. V27-MED-04 + V27-MED-05: HTML export math/globs/escapes/double-backticks/code-images/paren-URLs/heading-images/interleaved order
    const edgeMd = [
      "Tích = 2*3*4 = 24 và a*b*c.",
      "",
      "Tệp: *.test.ts,*.spec.ts và ``a * b``.",
      "",
      "Không in nghiêng: \\*giữ nguyên\\* và 12 \\* 3 = 36.",
      "",
      "Cú pháp chèn ảnh: `![Trước](OUT/before.png)` trong Markdown.",
      "",
      "![Biểu đồ](OUT/chart_(1).png)",
      "",
      "## Minh họa ![Ảnh](OUT/head.png)",
      "",
      "Ảnh 1: ![Trước](OUT/inter1.png) — Ảnh 2: ![Sau](OUT/inter2.png)",
      "",
      "![Báo cáo](BUSINESS DATA/OUT/corp_space.png) ![Biểu đồ](OUT/chart (1).png)",
      "",
      "![XSS](https://evil.com/x.png\" onerror=\"alert(1))",
    ].join("\n");
    const edgeHtml = buildStandaloneOfficeDocsHtml({
      filename: "BaoCaoEdge_BichTram_PHONG-SPCN_03_12_2026.md",
      relative_path: "BUSINESS DATA/OUT/BaoCaoEdge_BichTram_PHONG-SPCN_03_12_2026.md",
      department_name: "Khối Sản Phẩm & Công Nghệ",
      department_code: "SPCN",
      updated_at: "2026-12-03 18:00:00",
      is_read: false,
      ext: ".md",
      content: edgeMd,
    });
    assert.ok(edgeHtml.includes("2*3*4 = 24") && edgeHtml.includes("a*b*c"), "V27-MED-04: Must preserve 2*3*4 and a*b*c!");
    assert.ok(edgeHtml.includes("*.test.ts,*.spec.ts"), "V27-MED-04: Must preserve comma-separated globs!");
    assert.ok(edgeHtml.includes("a * b"), "V27-MED-04: Must preserve double-backtick code span!");
    assert.ok(edgeHtml.includes("*giữ nguyên*") && edgeHtml.includes("12 * 3 = 36"), "V27-MED-04: Must unescape \\* cleanly!");
    assert.equal(edgeHtml.includes("OUT%2Fbefore.png"), false, "V27-MED-05: Inline-code image syntax MUST NOT render as live <img>!");
    assert.ok(edgeHtml.includes("![Trước](OUT/before.png)"), "V27-MED-05: Inline-code image syntax must stay literal text!");
    assert.ok(edgeHtml.includes("OUT%2Fchart_(1).png"), "V27-MED-05: Image URL with parentheses MUST render!");
    assert.ok(edgeHtml.includes("<h2>Minh họa</h2>") && edgeHtml.includes("OUT%2Fhead.png"), "V27-MED-05: Heading with image MUST keep <h2>!");
    const p1Idx = edgeHtml.indexOf("Ảnh 1:");
    const i1Idx = edgeHtml.indexOf("OUT%2Finter1.png");
    const p2Idx = edgeHtml.indexOf("— Ảnh 2:");
    const i2Idx = edgeHtml.indexOf("OUT%2Finter2.png");
    assert.ok(p1Idx > 0 && i1Idx > p1Idx && p2Idx > i1Idx && i2Idx > p2Idx, "V27-MED-05: Interleaved captions & images MUST preserve exact left-to-right order!");
    assert.ok(edgeHtml.includes("OUT%2Fcorp_space.png"), "V27-R2-MED-02: BUSINESS DATA/OUT/... path MUST render as <img>!");
    assert.ok(edgeHtml.includes("OUT%2Fchart%20(1).png"), "V27-R2-MED-02: Space-containing OUT/chart (1).png MUST render as <img>!");
    assert.equal(edgeHtml.includes('onerror="alert(1)"'), false, "V27-R2-MED-02: Quote/space XSS image URL MUST NOT render unescaped!");
  });

  test("V28-01 (BGS v2.7 P1-01, P1-02 & P2-01 — Watchdog Missing Value, Alternating Outage & Parent Campaign Pause Governance): Missing conversion value + POS 503 holds pending (0 loss); 3-turn alternating outage preserves 4 confirmed POS orders; parent APPROVED_PAUSE blocks child SCALE_UP & contradictory lower-budget advice", async () => {
    const env = makeFixtureEnv("v28-01-wd");
    cleanups.push(env.cleanup);
    const portalRoot = path.resolve(__dirname, "..", "..");
    let mode = "p1_01_missing";

    const srv = http.createServer((req, res) => {
      const u = String(req.url || "");
      const okJson = (obj: any) => {
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify(obj));
      };
      const err503 = (msg: string) => {
        res.writeHead(503, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ error: { message: msg } }));
      };

      if (u.startsWith("/google/")) return okJson([]);
      if (u.startsWith("/tiktok/")) return okJson({ code: 0, data: { list: [] } });
      if (u.startsWith("/zalo/")) return okJson({ error: 0, data: [] });

      if (u.startsWith("/meta/")) {
        if (mode === "p1_02_t2_meta_down") {
          return err503("Synthetic Meta 503 outage");
        }
        if (u.includes("/ads?") || u.includes("level=ad&") || u.includes("level=ad%")) {
          return okJson({
            data: [{ id: "ad_v28", ad_id: "ad_v28", campaign_id: "cmp_v28", campaign_name: "V28 Camp", adset_id: "as_v28", spend: "800000" }],
          });
        }
        const mkRow = (purchases: number, actionValues: any[] | undefined) => ({
          campaign_id: "cmp_v28",
          campaign_name: "V28 Camp",
          ...(u.includes("level=adset") ? { adset_id: "as_v28", adset_name: "V28 Adset" } : {}),
          spend: "800000",
          impressions: "12000",
          clicks: "300",
          actions: purchases > 0 ? [{ action_type: "purchase", value: String(purchases) }] : [],
          ...(actionValues !== undefined ? { action_values: actionValues } : {}),
        });
        if (mode === "p1_01_missing") {
          return okJson({ data: [mkRow(2, undefined)] });
        }
        if (mode === "p1_01_explicit_zero") {
          return okJson({ data: [mkRow(2, [{ action_type: "purchase", value: "0" }])] });
        }
        if (mode === "p1_01_positive") {
          return okJson({ data: [mkRow(2, [{ action_type: "purchase", value: "3000000" }])] });
        }
        if (mode === "p1_02_t1_ok" || mode === "p1_02_t3_pos_down" || mode === "p1_02_newday_pos_down") {
          return okJson({ data: [mkRow(0, undefined)] });
        }
        if (mode === "p2_01_burn" || mode === "p2_01_backfill") {
          return okJson({ data: [mkRow(0, undefined)] });
        }
        return okJson({ data: [] });
      }

      if (u.startsWith("/pancake/")) {
        if (
          mode === "p1_01_missing" ||
          mode === "p1_01_explicit_zero" ||
          mode === "p1_01_positive" ||
          mode === "p1_02_t3_pos_down" ||
          mode === "p1_02_newday_pos_down"
        ) {
          return err503("Pancake POS HTTP 503");
        }
        if (mode === "p1_02_t1_ok" || mode === "p1_02_t2_meta_down" || mode === "p2_01_backfill") {
          return okJson({
            data: [
              { id: "o1", status: 2, ad_id: "ad_v28", total_price_after_sub_discount: 750000, items: [{ id: 1 }] },
              { id: "o2", status: 2, ad_id: "ad_v28", total_price_after_sub_discount: 750000, items: [{ id: 1 }] },
              { id: "o3", status: 2, ad_id: "ad_v28", total_price_after_sub_discount: 750000, items: [{ id: 1 }] },
              { id: "o4", status: 2, ad_id: "ad_v28", total_price_after_sub_discount: 750000, items: [{ id: 1 }] },
            ],
          });
        }
        return okJson({ data: [] });
      }
      res.writeHead(404);
      res.end();
    });

    await new Promise<void>((resolve) => srv.listen(0, "127.0.0.1", () => resolve()));
    const port = (srv.address() as any).port;
    const base = `http://127.0.0.1:${port}`;
    const prevEnv: Record<string, string | undefined> = {};
    const setE = (k: string, v: string) => {
      prevEnv[k] = process.env[k];
      process.env[k] = v;
    };
    setE("NEXTAI_GROUP_ROOT", env.root);
    setE("META_ADS_ACCESS_TOKEN", "v28_meta_tok");
    setE("META_AD_ACCOUNT_ID", "act_v28");
    setE("META_GRAPH_API_URL", `${base}/meta`);
    setE("PANCAKE_SHOP_ID", "shop_v28");
    setE("PANCAKE_API_TOKEN", "pk_v28");
    setE("PANCAKE_API_URL", `${base}/pancake`);
    setE("GOOGLE_ADS_ACCESS_TOKEN", "g_tok");
    setE("GOOGLE_ADS_DEVELOPER_TOKEN", "g_dev");
    setE("GOOGLE_ADS_CUSTOMER_ID", "1234567890");
    setE("GOOGLE_ADS_API_URL", `${base}/google`);
    setE("TIKTOK_ADS_ACCESS_TOKEN", "tt_tok");
    setE("TIKTOK_ADVERTISER_ID", "tt_adv");
    setE("TIKTOK_ADS_API_URL", `${base}/tiktok`);
    setE("ZALO_ADS_ACCESS_TOKEN", "z_tok");
    setE("ZALO_ADS_ACCOUNT_ID", "z_acc");
    setE("ZALO_ADS_API_URL", `${base}/zalo`);
    setE("MYSQL_PORT", "1");

    try {
      const wdMod = require(path.join(portalRoot, ".tmp-runtime-test", "src", "lib", "ads-watchdog-service.js"));
      const { closeAllPools } = require(path.join(portalRoot, ".tmp-runtime-test", "src", "lib", "db.js"));
      const { runHourlyAdsWatchdogCycle, acknowledgeHourlyAdsAlert } = wdMod;
      const wdStorePath = path.join(env.root, "00-BAO-CAO-CHU-TICH", "DAILY_ADS_WATCHDOG.json");
      const clearStore = () => {
        if (fs.existsSync(wdStorePath)) fs.unlinkSync(wdStorePath);
      };

      // 1. P1-01a: Missing conversion value + POS 503 MUST hold pending reconciliation and NEVER fire CRITICAL_PAUSE or add 800k loss!
      clearStore();
      mode = "p1_01_missing";
      const rMiss = await runHourlyAdsWatchdogCycle({ triggeredBy: "V28_P101_MISS", forceWriteReport: false });
      assert.equal(rMiss.alerts_summary.critical_pause, 0, "P1-01: Missing value + POS 503 MUST NOT fire CRITICAL_PAUSE!");
      assert.equal(rMiss.alerts_summary.total_loss_spend_vnd, 0, "P1-01: Missing value + POS 503 MUST NOT add spend to confirmed loss!");
      assert.equal(rMiss.alerts_summary.scale_up, 0);
      assert.equal(rMiss.adjustment_plan.some((l: string) => /Hạ 20–30%/i.test(l)), false, "BanDev1609 P2: Missing value pending_reconciliation MUST NOT recommend Hạ 20–30%!");
      assert.ok(rMiss.adjustment_plan.some((l: string) => /CHỜ ĐỐI SOÁT DỮ LIỆU/i.test(l)));
      assert.ok(rMiss.alerts.length >= 2 && rMiss.alerts.every((a: any) => a.severity === "WARN_ADJUST" && a.pending_reconciliation === true && a.revenue_missing === true));

      // 1b. P1-01b: Explicit 0đ conversion value + POS 503 IS confirmed loss -> CRITICAL_PAUSE + 800k deduped loss!
      clearStore();
      mode = "p1_01_explicit_zero";
      const rZero = await runHourlyAdsWatchdogCycle({ triggeredBy: "V28_P101_ZERO", forceWriteReport: false });
      assert.equal(rZero.alerts_summary.critical_pause, 2, "P1-01: Explicit 0đ value MUST trigger CRITICAL_PAUSE!");
      assert.equal(rZero.alerts_summary.total_loss_spend_vnd, 800000);

      // 1c. P1-01c: Positive 3M conversion value + POS 503 -> WARN_ADJUST (blocks SCALE_UP, 0 confirmed loss)!
      clearStore();
      mode = "p1_01_positive";
      const rPos = await runHourlyAdsWatchdogCycle({ triggeredBy: "V28_P101_POS", forceWriteReport: false });
      assert.equal(rPos.alerts_summary.critical_pause, 0);
      assert.equal(rPos.alerts_summary.scale_up, 0);
      assert.equal(rPos.alerts_summary.total_loss_spend_vnd, 0);

      // 2. P1-02: 3-turn alternating outage preserves 4 confirmed POS orders (3M rev) across Meta 503 -> POS 503!
      clearStore();
      mode = "p1_02_t1_ok";
      const t1 = await runHourlyAdsWatchdogCycle({ triggeredBy: "V28_P102_T1", forceWriteReport: false });
      assert.equal(t1.totals.orders, 4);
      assert.equal(t1.totals.revenue_vnd, 3000000);
      assert.equal(t1.alerts_summary.scale_up, 2);

      mode = "p1_02_t2_meta_down";
      const t2 = await runHourlyAdsWatchdogCycle({ triggeredBy: "V28_P102_T2", forceWriteReport: false });
      assert.equal(t2.data_coverage.status, "PARTIAL_DEGRADED");

      mode = "p1_02_t3_pos_down";
      const t3 = await runHourlyAdsWatchdogCycle({ triggeredBy: "V28_P102_T3", forceWriteReport: false });
      assert.equal(t3.totals.orders, 4, "P1-02: Turn 3 MUST preserve 4 confirmed POS orders!");
      assert.equal(t3.totals.revenue_vnd, 3000000, "P1-02: Turn 3 MUST preserve 3M confirmed POS revenue!");
      assert.equal(t3.alerts_summary.critical_pause, 0, "P1-02: Turn 3 MUST NOT fire false CRITICAL_PAUSE!");
      assert.equal(t3.alerts_summary.total_loss_spend_vnd, 0);
      assert.equal(t3.alerts_summary.scale_up, 0, "P1-02: Turn 3 with POS 503 MUST still block SCALE_UP!");
      assert.equal(t3.adjustment_plan.some((l: string) => /Hạ 20–30%/i.test(l)), false, "BanDev1609 P2: Preserved 4-order pending POS 503 MUST NOT recommend Hạ 20–30%!");
      assert.ok(t3.alerts.every((a: any) => a.orders === 4 && a.revenue_vnd === 3000000 && a.severity === "WARN_ADJUST"));

      // 2b. P1-02 new calendar day MUST NOT carry over yesterday's POS cache
      const stBeforeNewDay = JSON.parse(fs.readFileSync(wdStorePath, "utf-8"));
      for (const k of Object.keys(stBeforeNewDay.last_pos_by_entity || {})) {
        stBeforeNewDay.last_pos_by_entity[k].date = "2020-01-01";
      }
      fs.writeFileSync(wdStorePath, JSON.stringify(stBeforeNewDay, null, 2), "utf-8");
      mode = "p1_02_newday_pos_down";
      const tNewDay = await runHourlyAdsWatchdogCycle({ triggeredBy: "V28_P102_NEWDAY", forceWriteReport: false });
      assert.equal(tNewDay.totals.orders, 0, "P1-02: Prior-day POS cache MUST NOT carry into a new day!");

      // 3. P2-01: Parent Campaign APPROVED_PAUSE blocks child Adset SCALE_UP + removes contradictory Hạ 20–30% plan!
      clearStore();
      mode = "p2_01_burn";
      const pRun1 = await runHourlyAdsWatchdogCycle({ triggeredBy: "V28_P201_1", forceWriteReport: false });
      const parentCampAlert = pRun1.alerts.find((a: any) => a.level === "CAMPAIGN" && a.campaign_id === "cmp_v28");
      assert.ok(parentCampAlert, "Expected parent campaign alert");
      // Approve pause ONLY on parent CAMPAIGN (NOT on child adset!)
      acknowledgeHourlyAdsAlert({
        alert_id: parentCampAlert.alert_id,
        status: "APPROVED_PAUSE",
        actor: "Giám đốc Marketing",
        note: "Duyệt dừng cấp chiến dịch cha",
      });

      mode = "p2_01_backfill";
      const pRun2 = await runHourlyAdsWatchdogCycle({ triggeredBy: "V28_P201_2", forceWriteReport: false });
      assert.equal(pRun2.alerts_summary.scale_up, 0, "P2-01: Parent APPROVED_PAUSE MUST block child Adset SCALE_UP!");
      const childAdsetAlert = pRun2.alerts.find((a: any) => a.level === "ADSET" && a.adset_id === "as_v28");
      assert.ok(childAdsetAlert, "Expected child adset alert");
      assert.notEqual(childAdsetAlert.severity, "SCALE_UP", "P2-01: Child adset severity MUST NOT be SCALE_UP!");
      assert.equal(childAdsetAlert.status, "APPROVED_PAUSE", "P2-01: Child adset MUST inherit parent APPROVED_PAUSE!");
      assert.equal(pRun2.adjustment_plan.some((l: string) => /SCALE \+20%/i.test(l)), false, "P2-01: Plan MUST NOT suggest SCALE +20%!");
      assert.equal(pRun2.adjustment_plan.some((l: string) => /Hạ 20–30%/i.test(l)), false, "P2-01: Plan MUST NOT suggest contradictory Hạ 20–30% on paused campaign!");
      assert.ok(pRun2.adjustment_plan.some((l: string) => /GIỮ TẠM DỪNG THEO QUYẾT ĐỊNH DUYỆT/i.test(l)));

      // 3b. BanDev1609 P2: Reopening/resolving ONLY parent Campaign IMMEDIATELY releases inherited child pause
      //     in active_alerts (even before the next poll!) AND unlocks child Adset to SCALE_UP on the next poll!
      acknowledgeHourlyAdsAlert({
        alert_id: parentCampAlert.alert_id,
        status: "RESOLVED",
        actor: "Giám đốc Marketing",
        note: "Mở lại chiến dịch sau khi xác nhận đơn thật",
      });
      const storeImmediateAfterRelease = JSON.parse(fs.readFileSync(wdStorePath, "utf-8"));
      const immediateChild = (storeImmediateAfterRelease.active_alerts || []).find(
        (a: any) => a.level === "ADSET" && a.adset_id === "as_v28"
      );
      assert.equal(immediateChild?.status, "OPEN", "BanDev1609 P2: Inherited child adset MUST immediately release from APPROVED_PAUSE upon parent RESOLVED!");
      const pRun3 = await runHourlyAdsWatchdogCycle({ triggeredBy: "V28_P201_3_UNLOCK", forceWriteReport: false });
      const childAfterUnlock = pRun3.alerts.find((a: any) => a.level === "ADSET" && a.adset_id === "as_v28");
      assert.equal(childAfterUnlock?.severity, "SCALE_UP", "P2-01: Child adset MUST unlock once parent pause is resolved!");
      assert.equal(childAfterUnlock?.status, "OPEN");

      // 3c. BanDev1609 P2 contrast check: Complete data with genuine high cost/msg WARN_ADJUST DOES emit Hạ 20–30%!
      const genuineWarnAlerts = wdMod.evaluateAdsLossAndAdjustmentAlerts(
        [
          {
            network: "meta",
            network_label: "Facebook / Meta Ads",
            level: "ADSET",
            account_id: "act_v28",
            campaign_id: "cmp_warn",
            campaign_name: "Camp High Cost",
            adset_id: "as_warn",
            adset_name: "Adset Expensive Msg",
            spend_vnd: 400_000,
            impressions: 5000,
            clicks: 120,
            ctr_pct: 2.4,
            messages: 10,
            cost_per_msg_vnd: 40_000,
            orders: 1,
            revenue_vnd: 700_000,
            roas: 1.75,
            revenue_field_present: true,
            revenue_missing: false,
          },
        ],
        undefined,
        "V28_WARN_CONTRAST"
      );
      assert.equal(genuineWarnAlerts[0]?.severity, "WARN_ADJUST");
      assert.equal(Boolean(genuineWarnAlerts[0]?.pending_reconciliation), false);
      assert.ok(/Hạ 20–30%/i.test(genuineWarnAlerts[0]?.recommended_action || ""), "Contrast: Complete high-cost WARN_ADJUST MUST keep Hạ 20–30% recommendation!");
    } finally {
      await new Promise<void>((resolve) => srv.close(() => resolve()));
      try {
        const { closeAllPools } = require(path.join(portalRoot, ".tmp-runtime-test", "src", "lib", "db.js"));
        await closeAllPools();
      } catch {}
      for (const [k, v] of Object.entries(prevEnv)) {
        if (v === undefined) delete process.env[k];
        else process.env[k] = v;
      }
    }
  });

  test("V28-02 (BGS v2.7 P1-03, P2-02 & P2-03 — OS Supervisor Hardening): Retries boot sync when db_sync.synced=false; per-service lock prevents double spawn; --status fails when dead/empty/stale; sends CHAIRMAN_ACCESS_PIN & refuses to kill foreign port listener", async () => {
    const portalRoot = path.resolve(__dirname, "..", "..");
    const supPath = path.join(portalRoot, "scripts", "nextai-os-supervisor.mjs");
    const dynamicImport = new Function("u", "return import(u);") as (u: string) => Promise<any>;
    const sup = await dynamicImport(`file:///${supPath.replace(/\\/g, "/")}`);
    const tmpDotEnvDir = fs.mkdtempSync(path.join(os.tmpdir(), "nextai-v28-sup-"));
    cleanups.push(() => fs.rmSync(tmpDotEnvDir, { recursive: true, force: true }));
    fs.writeFileSync(path.join(tmpDotEnvDir, ".env.local"), `CHAIRMAN_ACCESS_PIN="PIN_V28_SECRET"\n`, "utf-8");

    // 1. P1-03 + P2-03 (PIN header + HTTP 200 ok:false rejection + boot sync retry until db_sync.synced=true)
    const receivedSyncPins: string[] = [];
    const receivedWdPins: string[] = [];
    let syncAttempt = 0;
    const mockPortal = http.createServer((req, res) => {
      const pin = String(req.headers["x-chairman-pin"] || "");
      if (req.url === "/api/sync") {
        syncAttempt += 1;
        receivedSyncPins.push(pin);
        if (pin !== "PIN_V28_SECRET") {
          res.writeHead(401, { "Content-Type": "application/json" });
          return res.end(JSON.stringify({ ok: false, error: "missing PIN" }));
        }
        res.writeHead(200, { "Content-Type": "application/json" });
        return res.end(
          JSON.stringify({
            ok: true,
            db_sync: { synced: syncAttempt >= 2, db_status: { connected: syncAttempt >= 2 } },
          })
        );
      }
      if (req.url === "/api/watchdog") {
        receivedWdPins.push(pin);
        if (pin !== "PIN_V28_SECRET") {
          res.writeHead(401, { "Content-Type": "application/json" });
          return res.end(JSON.stringify({ ok: false, error: "missing PIN" }));
        }
        res.writeHead(200, { "Content-Type": "application/json" });
        return res.end(JSON.stringify({ ok: true }));
      }
      if (req.url === "/app-error") {
        res.writeHead(200, { "Content-Type": "application/json" });
        return res.end(JSON.stringify({ ok: false, error: "synthetic app failure" }));
      }
      res.writeHead(200);
      res.end("OK");
    });
    await new Promise<void>((resolve) => mockPortal.listen(0, "127.0.0.1", () => resolve()));
    const mPort = (mockPortal.address() as any).port;

    try {
      // httpProbe MUST reject HTTP 200 with `{ ok: false }`
      const appErrRes = await sup.httpProbe(`http://127.0.0.1:${mPort}/app-error`);
      assert.equal(appErrRes.status, 200);
      assert.equal(appErrRes.ok, false, "P1-03/P2-03: httpProbe MUST reject HTTP 200 with ok:false!");

      const portalSpec = {
        id: "test-portal",
        label: "Test Portal",
        role: "portal",
        port: mPort,
        probeType: "http",
        probeUrl: `http://127.0.0.1:${mPort}/robots.txt`,
        syncUrl: `http://127.0.0.1:${mPort}/api/sync`,
        watchdogUrl: `http://127.0.0.1:${mPort}/api/watchdog`,
        cwd: tmpDotEnvDir,
      };
      const ctrl = sup.createSupervisorController([portalSpec], {
        spawnService: () => {},
        logLine: () => {},
      });
      ctrl.stateMap.get("test-portal").healthy = true;

      // Tick 1: DB not ready -> synced_on_boot MUST remain false!
      await ctrl.triggerWatchdogAndSync("TICK_1");
      assert.equal(ctrl.stateMap.get("test-portal").synced_on_boot, false, "P1-03: MUST NOT mark synced_on_boot=true when db_sync.synced=false!");
      assert.equal(receivedSyncPins[0], "PIN_V28_SECRET", "P2-03: MUST send x-chairman-pin on /api/sync!");
      assert.equal(receivedWdPins[0], "PIN_V28_SECRET", "P2-03: MUST send x-chairman-pin on /api/watchdog!");
      assert.equal(ctrl.stateMap.get("test-portal").last_watchdog_ok, true);

      // Tick 2: DB ready -> retries /api/sync and marks synced_on_boot = true!
      await ctrl.triggerWatchdogAndSync("TICK_2");
      assert.equal(syncAttempt, 2, "P1-03: MUST retry /api/sync on second tick!");
      assert.equal(ctrl.stateMap.get("test-portal").synced_on_boot, true, "P1-03: MUST mark synced_on_boot=true once DB confirms synced!");

      // 2. P2-02: Overlapping health passes spawn AT MOST 1 process!
      let spawns = 0;
      const offlineSpec = { id: "offline-svc", label: "Offline", role: "portal", port: 49991, probeType: "http", cwd: tmpDotEnvDir };
      const ctrlOverlap = sup.createSupervisorController([offlineSpec], {
        checkServiceHealth: async () => {
          await new Promise((r) => setTimeout(r, 40));
          return { ok: false, status: 0, error: "ECONNREFUSED" };
        },
        tcpProbe: async () => false,
        spawnService: (_s: any, st: any) => {
          spawns += 1;
          st.managed_pid = 90000 + spawns;
        },
        logLine: () => {},
      });
      await Promise.all([
        ctrlOverlap.ensureServiceRunning(offlineSpec, false),
        ctrlOverlap.ensureServiceRunning(offlineSpec, false),
      ]);
      assert.equal(spawns, 1, "P2-02: Overlapping health passes MUST spawn at most 1 process!");

      // 3. P2-03: Foreign listener on adopted port MUST NOT be killed after 3 failures!
      let foreignKills = 0;
      let foreignSpawns = 0;
      const conflictSpec = { id: "minhchau-portal", label: "Portal", role: "portal", port: 49992, probeType: "http", cwd: tmpDotEnvDir };
      const ctrlConflict = sup.createSupervisorController([conflictSpec], {
        checkServiceHealth: async () => ({ ok: false, status: 500, error: "HTTP_500" }),
        tcpProbe: async () => true,
        inspectPortListeners: () => [{ pid: 77777, name: "python.exe", executablePath: "C:\\Python314\\python.exe", commandLine: "python -m http.server 49992" }],
        killPidTreeSync: () => {
          foreignKills += 1;
        },
        spawnService: () => {
          foreignSpawns += 1;
        },
        sleep: async () => {},
        logLine: () => {},
      });
      await ctrlConflict.ensureServiceRunning(conflictSpec, false);
      await ctrlConflict.ensureServiceRunning(conflictSpec, false);
      await ctrlConflict.ensureServiceRunning(conflictSpec, false);
      assert.equal(foreignKills, 0, "P2-03: MUST NEVER kill a foreign process listening on the port!");
      assert.equal(foreignSpawns, 0, "P2-03: MUST NOT spawn on a port owned by a foreign process!");
      assert.equal(ctrlConflict.stateMap.get("minhchau-portal").port_conflict, true);

      // 4. P2-02: evaluateSupervisorStatusReport fails on dead supervisor, empty services, or failed/stale Watchdog!
      const deadRep = sup.evaluateSupervisorStatusReport({
        supervisorAlive: false,
        lock: null,
        savedStatus: {},
        services: [{ id: "mock-portal", role: "portal", port: 3000, healthy: true }],
        paseoUp: true,
      });
      assert.equal(deadRep.all_healthy, false, "P2-02: Dead supervisor MUST NOT report all_healthy=true!");
      const emptyRep = sup.evaluateSupervisorStatusReport({
        supervisorAlive: true,
        lock: { pid: 123, started_at: "2026-12-04 10:00:00" },
        savedStatus: { last_watchdog_tick_at: "2026-12-04 15:00:00" },
        services: [],
        paseoUp: true,
      });
      assert.equal(emptyRep.all_healthy, false, "P2-02: Empty services list MUST NOT report all_healthy=true!");
      const staleWdRep = sup.evaluateSupervisorStatusReport({
        supervisorAlive: true,
        lock: { pid: 123, started_at: "2026-12-04 10:00:00" },
        savedStatus: { last_watchdog_tick_at: "2020-01-01 00:00:00", services: [{ id: "1company-portal", last_watchdog_ok: true }] },
        services: [{ id: "1company-portal", role: "portal", port: 3000, healthy: true }],
        paseoUp: true,
      });
      assert.equal(staleWdRep.all_healthy, false, "P2-02: Stale Watchdog tick MUST report all_healthy=false!");

      // 5. BanDev1609 P2: Strict path identity check (reject foreign Next.js app on same port) & per-portal status checks!
      const foreignNextProc = {
        pid: 88888,
        name: "node.exe",
        executablePath: "C:\\Program Files\\nodejs\\node.exe",
        commandLine: `node C:\\ForeignOtherApp\\node_modules\\next\\dist\\bin\\next start -H 0.0.0.0 -p 9999`,
      };
      const ownNextProc = {
        pid: 88889,
        name: "node.exe",
        executablePath: "C:\\Program Files\\nodejs\\node.exe",
        commandLine: `node ${path.join(tmpDotEnvDir, "node_modules", "next", "dist", "bin", "next")} start -H 0.0.0.0 -p 9999`,
      };
      const mcSpec = {
        id: "minhchau-portal",
        role: "portal",
        port: 9999,
        cwd: tmpDotEnvDir,
        args: [path.join(tmpDotEnvDir, "node_modules", "next", "dist", "bin", "next"), "start", "-H", "0.0.0.0", "-p", "9999"],
      };
      assert.equal(sup.matchesServiceIdentity(mcSpec, foreignNextProc), false, "BanDev1609 P2: MUST reject foreign Next.js app in a different folder on same port!");
      assert.equal(sup.matchesServiceIdentity(mcSpec, ownNextProc), true, "BanDev1609 P2: MUST accept Next.js app matching exact portal cwd!");

      // MySQL-only list MUST fail all_healthy (missing portals)
      const mysqlOnlyRep = sup.evaluateSupervisorStatusReport({
        supervisorAlive: true,
        lock: { pid: 123, started_at: "2026-12-04 10:00:00" },
        savedStatus: { last_watchdog_tick_at: "2026-12-04 16:00:00" },
        services: [{ id: "mysql-8.4", role: "database", port: 3306, healthy: true }],
        paseoUp: true,
        nowMs: Date.parse("2026-12-04T16:01:00+07:00"),
      });
      assert.equal(mysqlOnlyRep.all_healthy, false, "BanDev1609 P2: MySQL-only service list MUST NOT report all_healthy=true!");

      // One portal stale (>1h) while other portal fresh MUST fail all_healthy!
      const onePortalStaleRep = sup.evaluateSupervisorStatusReport({
        supervisorAlive: true,
        lock: { pid: 123, started_at: "2026-12-04 10:00:00" },
        savedStatus: {
          last_watchdog_tick_at: "2026-12-04 16:00:30",
          services: [
            { id: "minhchau-portal", synced_on_boot: true, last_watchdog_ok: true, last_watchdog_tick_at: "2026-12-04 14:30:00" },
            { id: "1company-portal", synced_on_boot: true, last_watchdog_ok: true, last_watchdog_tick_at: "2026-12-04 16:00:30" },
          ],
        },
        services: [
          { id: "minhchau-portal", role: "portal", port: 9999, healthy: true },
          { id: "1company-portal", role: "portal", port: 3000, healthy: true },
        ],
        paseoUp: true,
        nowMs: Date.parse("2026-12-04T16:01:00+07:00"),
      });
      assert.equal(onePortalStaleRep.all_healthy, false, "BanDev1609 P2: Stale Watchdog on ONE portal MUST fail all_healthy!");
      assert.ok(onePortalStaleRep.issues.includes("WATCHDOG_PORTAL_STALE:minhchau-portal"));

      // Portal with synced_on_boot=false OR undefined after startup grace MUST fail all_healthy!
      const unsyncedRep = sup.evaluateSupervisorStatusReport({
        supervisorAlive: true,
        lock: { pid: 123, started_at: "2026-12-04 10:00:00" },
        savedStatus: {
          supervisor_pid: 123,
          last_watchdog_tick_at: "2026-12-04 16:00:30",
          services: [
            { id: "minhchau-portal", synced_on_boot: false, last_watchdog_ok: true, last_watchdog_tick_at: "2026-12-04 16:00:30" },
          ],
        },
        services: [{ id: "minhchau-portal", role: "portal", port: 9999, healthy: true }],
        paseoUp: true,
        nowMs: Date.parse("2026-12-04T16:01:00+07:00"),
      });
      assert.equal(unsyncedRep.all_healthy, false, "BanDev1609 P2: Portal with synced_on_boot=false MUST fail all_healthy!");
      assert.ok(unsyncedRep.issues.includes("BOOT_SYNC_INCOMPLETE:minhchau-portal"));

      // saved_pid_mismatch (lock.pid !== savedStatus.supervisor_pid) MUST fail all_healthy!
      const pidMismatchRep = sup.evaluateSupervisorStatusReport({
        supervisorAlive: true,
        lock: { pid: 999, started_at: "2026-12-04 10:00:00" },
        savedStatus: {
          supervisor_pid: 123,
          last_watchdog_tick_at: "2026-12-04 16:00:30",
          services: [
            { id: "minhchau-portal", synced_on_boot: true, last_watchdog_ok: true, last_watchdog_tick_at: "2026-12-04 16:00:30" },
          ],
        },
        services: [{ id: "minhchau-portal", role: "portal", port: 9999, healthy: true }],
        paseoUp: true,
        nowMs: Date.parse("2026-12-04T16:01:00+07:00"),
      });
      assert.equal(pidMismatchRep.all_healthy, false, "BanDev1609 P2: saved_pid_mismatch MUST fail all_healthy!");
      assert.ok(pidMismatchRep.issues.includes("SUPERVISOR_STATUS_PID_MISMATCH"));

      // Atomic exclusive lock acquisition (`wx`): second live PID MUST fail to steal lock; dead PID lock is recovered!
      const testLockFile = path.join(tmpDotEnvDir, "os-supervisor-test.lock");
      const lk1 = sup.acquireSupervisorLock(testLockFile, { pid: 50001, isPidAliveFn: (p: number) => p === 50001 });
      const lk2 = sup.acquireSupervisorLock(testLockFile, { pid: 50002, isPidAliveFn: (p: number) => p === 50001 || p === 50002 });
      assert.equal(lk1.acquired, true, "First supervisor lock acquisition MUST succeed");
      assert.equal(lk2.acquired, false, "Second concurrent supervisor MUST be blocked by exclusive wx lock!");
      assert.equal(lk2.holderPid, 50001);
      const lk3 = sup.acquireSupervisorLock(testLockFile, { pid: 50003, isPidAliveFn: (p: number) => p === 50003 });
      assert.equal(lk3.acquired, true, "Dead holder stale lock MUST be recovered cleanly by new supervisor!");
    } finally {
      await new Promise<void>((resolve) => mockPortal.close(() => resolve()));
    }
  });

  test("V28-03 (BGS v2.7 P2-04 & P2-05 — Knowledge Optimistic Concurrency 409 & MySQL Revision History Backfill): Stale Tab B save returns KnowledgeConflictError (409) preserving Tab A; retry after partial MySQL revision INSERT fault backfills missing v3 revision", async () => {
    const env = makeFixtureEnv("v28-03-knowledge");
    cleanups.push(env.cleanup);
    const portalRoot = path.resolve(__dirname, "..", "..");
    const prevRoot = process.env.NEXTAI_GROUP_ROOT;
    process.env.NEXTAI_GROUP_ROOT = env.root;

    const visionPath = path.join(env.root, "00-HE-THONG-THONG-TIN-CHUNG", "01-DINH-HUONG-TAM-NHIN", "VISION_MISSION_PRODUCTS.md");
    fs.mkdirSync(path.dirname(visionPath), { recursive: true });
    const initialVision = "# Vision\nGoal: original\nProcess: original\n";
    fs.writeFileSync(visionPath, initialVision, "utf-8");

    try {
      const rulesMod = require(path.join(portalRoot, ".tmp-runtime-test", "src", "lib", "rules-service.js"));
      const initialSha = rulesMod.sha256Text(initialVision);

      // 1. P2-04: Two tabs load same initial SHA; Tab A saves; Tab B with stale SHA gets 409 Conflict!
      const saveA = await rulesMod.updateVisionMarkdown({
        content: "# Vision\nGoal: edited A\nProcess: original\n",
        expected_sha256: initialSha,
        note: "Tab A edit",
      });
      assert.ok(saveA.sha256 && saveA.sha256 !== initialSha);

      let conflictCaught: any = null;
      try {
        await rulesMod.updateVisionMarkdown({
          content: "# Vision\nGoal: original\nProcess: edited B\n",
          expected_sha256: initialSha,
          note: "Tab B stale edit",
        });
      } catch (err: any) {
        conflictCaught = err;
      }
      assert.ok(conflictCaught, "P2-04: Stale Tab B save MUST throw KnowledgeConflictError!");
      assert.equal(conflictCaught.statusCode, 409);
      assert.equal(conflictCaught.conflict, true);
      assert.ok(String(conflictCaught.current_content).includes("Goal: edited A"));
      assert.equal(conflictCaught.current_sha256, saveA.sha256);
      // Disk file MUST still retain Tab A's edit!
      assert.ok(fs.readFileSync(visionPath, "utf-8").includes("Goal: edited A"));

      // 2. P2-05: Simulate partial MySQL fault where doc upsert (v3) commits on a non-transactional pool stub,
      // revision INSERT throws once, and retry with identical content MUST backfill missing v3 revision!
      const docsTable = new Map<string, { sha256: string; version: number; content_md: string }>();
      const revsTable: Array<{ id: number; doc_key: string; version: number; sha256: string; content_md: string; updated_by: string; note: string; created_at: string }> = [];
      let revIdSeq = 0;
      let failNextRevInsert = false;
      const fakePool = {
        query: async (sql: string, params: any[] = []) => {
          if (/SELECT sha256, version FROM corporate_knowledge_docs/i.test(sql)) {
            const row = docsTable.get(params[0]);
            return [row ? [row] : []];
          }
          if (/SELECT id FROM corporate_knowledge_revisions WHERE doc_key = \? AND version = \?/i.test(sql)) {
            const found = revsTable.filter((r) => r.doc_key === params[0] && r.version === Number(params[1]));
            return [found.map((r) => ({ id: r.id }))];
          }
          if (/SELECT id, version, sha256[\s\S]*FROM corporate_knowledge_revisions/i.test(sql)) {
            const rows = revsTable
              .filter((r) => r.doc_key === params[0])
              .sort((a, b) => b.version - a.version || b.id - a.id);
            return [rows];
          }
          return [[]];
        },
        execute: async (sql: string, params: any[] = []) => {
          if (/CREATE TABLE/i.test(sql)) return [{}];
          if (/INSERT INTO corporate_knowledge_docs/i.test(sql)) {
            docsTable.set(params[0], { sha256: params[6], version: Number(params[7]), content_md: params[5] });
            return [{}];
          }
          if (/INSERT INTO corporate_knowledge_revisions/i.test(sql)) {
            if (failNextRevInsert) {
              failNextRevInsert = false;
              throw new Error("Synthetic revision INSERT fault");
            }
            revIdSeq += 1;
            revsTable.push({
              id: revIdSeq,
              doc_key: params[0],
              version: Number(params[1]),
              sha256: params[2],
              content_md: params[3],
              updated_by: params[4],
              note: params[5],
              created_at: "2026-12-04 16:00:00",
            });
            return [{}];
          }
          return [{}];
        },
      };

      // Inject mock db module via require cache override
      const origDbMod = require(path.join(portalRoot, ".tmp-runtime-test", "src", "lib", "db.js"));
      const origProbe = origDbMod.probeMySql;
      const origGetPool = origDbMod.getPool;
      try {
        origDbMod.probeMySql = async () => ({ connected: true, mode: "MYSQL" });
        origDbMod.getPool = () => fakePool;

        const r1 = await rulesMod.updateVisionMarkdown({ content: "# Vision v1\n" });
        assert.equal(r1.db_synced, true);
        assert.equal(r1.version, 1);

        const r2 = await rulesMod.updateVisionMarkdown({ content: "# Vision v2\n" });
        assert.equal(r2.db_synced, true);
        assert.equal(r2.version, 2);

        // Fail revision insert on v3
        failNextRevInsert = true;
        const r3Fail = await rulesMod.updateVisionMarkdown({ content: "# Vision v3\n" });
        assert.equal(r3Fail.db_synced, false, "P2-05: Failed revision insert MUST return db_synced=false!");

        // Retry with IDENTICAL v3 content -> MUST detect missing v3 revision & backfill it!
        const r3Retry = await rulesMod.updateVisionMarkdown({ content: "# Vision v3\n" });
        assert.equal(r3Retry.db_synced, true);
        assert.equal(r3Retry.version, 3);

        const revs = await rulesMod.getRuleDocumentRevisions("vision:main", 10);
        assert.deepEqual(
          revs.map((r: any) => r.version),
          [3, 2, 1],
          "P2-05: Retry MUST backfill missing v3 revision so history contains [3, 2, 1]!"
        );
      } finally {
        origDbMod.probeMySql = origProbe;
        origDbMod.getPool = origGetPool;
      }
    } finally {
      if (prevRoot === undefined) delete process.env.NEXTAI_GROUP_ROOT;
      else process.env.NEXTAI_GROUP_ROOT = prevRoot;
    }
  });

  test("V28-04 (BGS v2.7 P2-06 — Runtime Verifier Sibling CSV Fixture Preservation): Valid TS test reading sibling prices.csv PASSES; broken assertion on same CSV stays BLOCKED", async () => {
    const env = makeFixtureEnv("v28-04-csv-verifier");
    cleanups.push(env.cleanup);
    const portalRoot = path.resolve(__dirname, "..", "..");
    const verifierScript = path.join(portalRoot, "scripts", "runtime-verifier.mjs");

    const deptStore = JSON.parse(fs.readFileSync(env.deptATasksPath, "utf-8"));
    for (const tid of ["TASK-V28-CSV-GOOD", "TASK-V28-CSV-BAD"]) {
      deptStore.tasks.unshift({
        task_id: tid,
        department_id: DEPT_A_ID,
        agent_id: "SPCN-AG-001",
        employee_code: EMP_A_ID,
        agent_display_name: "Bích Trâm",
        title: `CSV Verifier ${tid}`,
        status: "IN_PROGRESS",
        task_revision: 1,
        record_version: 1,
        criteria_version: 1,
        required_checks: ["typecheck_pass", "unit_tests_pass"],
        required_artifact_roles: ["primary_report", "verification_log"],
      });
    }
    fs.writeFileSync(env.deptATasksPath, JSON.stringify(deptStore, null, 2), "utf-8");

    const runCsvCase = async (taskId: string, expectTotal: number, reportName: string) => {
      const ws = createIsolatedWorkspace(env.store, { task_id: taskId, department_id: DEPT_A_ID, kind: "ARTIFACT_DIR" });
      fs.mkdirSync(path.join(ws.canonical_path, "tests"), { recursive: true });
      fs.writeFileSync(path.join(ws.canonical_path, "package.json"), JSON.stringify({ name: "csv-app" }), "utf-8");
      fs.writeFileSync(path.join(ws.canonical_path, "tsconfig.json"), JSON.stringify({ compilerOptions: { strict: true, target: "ES2022", module: "CommonJS" } }), "utf-8");
      fs.writeFileSync(path.join(ws.canonical_path, "tests", "prices.csv"), "item,price\nshirt,150000\ndress,350000\n", "utf-8");
      fs.writeFileSync(
        path.join(ws.canonical_path, "tests", "csv.test.ts"),
        `import test from "node:test";\nimport assert from "node:assert/strict";\nimport fs from "node:fs";\nimport path from "node:path";\ntest("read sibling csv", () => {\n  const raw = fs.readFileSync(path.join(__dirname, "prices.csv"), "utf-8").trim().split(/\\r?\\n/).slice(1);\n  const sum = raw.reduce((acc, line) => acc + Number(line.split(",")[1]), 0);\n  assert.equal(sum, ${expectTotal});\n});\n`,
        "utf-8"
      );
      const sub = env.coordinator.submitRun(env.principal, {
        task_id: taskId,
        task_revision: 1,
        runtime: "mock",
        department_id: DEPT_A_ID,
        employee_id: EMP_A_ID,
        workspace_id: ws.id,
        required_checks: ["typecheck_pass", "unit_tests_pass"],
        required_artifact_roles: ["primary_report", "verification_log"],
        prompt: `Verify ${taskId}`,
        idempotency_key: `idem-${taskId}`,
      });
      const r = await env.coordinator.dispatchRun(sub.run.id, sub.command.id, sub.fencing_token);
      env.store.transitionRun(r.id, { run_state: "SUCCEEDED", acceptance_state: "PENDING" });
      exportAndValidateArtifact(env.store, r.id, {
        output_relative_path: reportName,
        artifact_role: "primary_report",
        content: `# CSV Test Report ${taskId}\n`,
      });
      return JSON.parse(
        execFileSync(process.execPath, [verifierScript, "--run-id", r.id, "--root", env.root], { cwd: portalRoot, encoding: "utf-8" })
      );
    };

    const goodCsv = await runCsvCase("TASK-V28-CSV-GOOD", 500000, "BaoCaoCsvGood_BichTram_PHONG-SPCN_04_12_2026.md");
    assert.equal(goodCsv.all_machine_checks_passed, true, `P2-06: Valid TS test reading sibling prices.csv MUST PASS! ${JSON.stringify(goodCsv.receipts)}`);

    const badCsv = await runCsvCase("TASK-V28-CSV-BAD", 999999, "BaoCaoCsvBad_BichTram_PHONG-SPCN_04_12_2026.md");
    assert.equal(badCsv.all_machine_checks_passed, false, "P2-06: Invalid arithmetic assertion on prices.csv MUST STILL FAIL!");
  });

  test("V28-05 (BGS v2.7 P2-07 & Fashion Studio Unique Save): Downloaded HTML embeds local BUSINESS DATA PNG as Base64 data URI for offline viewing; saving two distinct Studio PNGs with identical title NEVER overwrites", async () => {
    const env = makeFixtureEnv("v28-05-html-studio");
    cleanups.push(env.cleanup);
    const portalRoot = path.resolve(__dirname, "..", "..");
    const prevRoot = process.env.NEXTAI_GROUP_ROOT;
    process.env.NEXTAI_GROUP_ROOT = env.root;

    // Minimal valid 1x1 PNG buffers with two distinct hashes
    const png1 = Buffer.from(
      "89504e470d0a1a0a0000000d4948445200000001000000010802000000907753de0000000c4944415408d763f8cfc000000301010018dd8db00000000049454e44ae426082",
      "hex"
    );
    const png2 = Buffer.from(
      "89504e470d0a1a0a0000000d4948445200000001000000010802000000907753de0000000c4944415408d763f8ff00000003010100938c17930000000049454e44ae426082",
      "hex"
    );
    const sha = (b: Buffer) => crypto.createHash("sha256").update(b).digest("hex");

    try {
      // 1. P2-07: Downloaded HTML embeds local image as Base64 data URI while inline preview keeps /api/business-data/raw
      const imgAbs = path.join(env.root, "BUSINESS DATA", "OUT", "offline_chart.png");
      fs.mkdirSync(path.dirname(imgAbs), { recursive: true });
      fs.writeFileSync(imgAbs, png1);
      const exportMod = require(path.join(portalRoot, ".tmp-runtime-test", "src", "lib", "office-export.js"));
      const sampleInput = {
        filename: "BaoCaoOffline_BichTram_PHONG-SPCN_04_12_2026.md",
        relative_path: "BUSINESS DATA/OUT/BaoCaoOffline_BichTram_PHONG-SPCN_04_12_2026.md",
        department_name: "Khối Sản Phẩm & Công Nghệ",
        department_code: "SPCN",
        folder_kind: "BUSINESS-OUT",
        updated_at: "2026-12-04 16:00:00",
        size_bytes: 120,
        filename_compliant: true,
        is_read: false,
        seo_url: "/bao-cao/offline",
        ext: ".md",
        content: "# Báo cáo Offline\n\n![Biểu đồ](OUT/offline_chart.png)\n",
      };
      const downloadedHtml = exportMod.buildStandaloneOfficeDocsHtml(sampleInput, {
        embedLocalImages: true,
        groupRoot: env.root,
      });
      const expectedDataUri = `data:image/png;base64,${png1.toString("base64")}`;
      assert.ok(downloadedHtml.includes(expectedDataUri), "P2-07: Downloaded HTML MUST embed local PNG as Base64 data URI!");
      assert.equal(downloadedHtml.includes("/api/business-data/raw?path=OUT%2Foffline_chart.png"), false);

      const inlineHtml = exportMod.buildStandaloneOfficeDocsHtml(sampleInput, {
        embedLocalImages: false,
        groupRoot: env.root,
      });
      assert.ok(inlineHtml.includes("/api/business-data/raw?path=OUT%2Foffline_chart.png"), "Inline HTML preview keeps API URL!");

      // 2. Fashion Studio Working Copy: Two distinct PNGs saved with identical title "Lookbook" NEVER overwrite!
      const studioMod = require(path.join(portalRoot, ".tmp-runtime-test", "src", "lib", "studio-cli-service.js"));
      const studioAssetsDir = path.join(studioMod.getStudioWorkspaceDir(), "outputs");
      fs.mkdirSync(studioAssetsDir, { recursive: true });
      fs.writeFileSync(path.join(studioAssetsDir, "look1.png"), png1);
      fs.writeFileSync(path.join(studioAssetsDir, "look2.png"), png2);

      const save1 = studioMod.saveStudioAssetToBusinessData({
        assetFile: "outputs/look1.png",
        title: "Lookbook",
        departmentId: DEPT_B_ID,
        copyToDeptSanPham: true,
      });
      const save2 = studioMod.saveStudioAssetToBusinessData({
        assetFile: "outputs/look2.png",
        title: "Lookbook",
        departmentId: DEPT_B_ID,
        copyToDeptSanPham: true,
      });
      assert.equal(save1.ok, true);
      assert.equal(save2.ok, true);
      assert.notEqual(save1.relative_path, save2.relative_path, "Studio save MUST generate unique paths in BUSINESS DATA/OUT!");
      assert.notEqual(save1.dept_san_pham_path, save2.dept_san_pham_path, "Studio save MUST generate unique paths in SAN-PHAM!");
      assert.equal(sha(fs.readFileSync(path.join(env.root, save1.relative_path))), sha(png1), "First OUT PNG hash MUST remain intact!");
      assert.equal(sha(fs.readFileSync(path.join(env.root, save2.relative_path))), sha(png2), "Second OUT PNG hash MUST remain intact!");
      assert.equal(sha(fs.readFileSync(path.join(env.root, save1.dept_san_pham_path))), sha(png1), "First SAN-PHAM PNG hash MUST remain intact!");
      assert.equal(sha(fs.readFileSync(path.join(env.root, save2.dept_san_pham_path))), sha(png2), "Second SAN-PHAM PNG hash MUST remain intact!");
    } finally {
      if (prevRoot === undefined) delete process.env.NEXTAI_GROUP_ROOT;
      else process.env.NEXTAI_GROUP_ROOT = prevRoot;
    }
  });

  test("V28-06 (BGS BanDev1609 Full Closure — Payroll P1-01/P1-02 & Cross-Process Knowledge Lock): Immutable payroll entry_id & monotonic employee codes across delete/re-add; PAID row note edit preserves settled amounts & Excel; 2 concurrent processes saving Vision strictly yield 1 success + 1 HTTP 409", async () => {
    const env = makeFixtureEnv("v28-06-payroll-lock");
    cleanups.push(env.cleanup);
    const portalRoot = path.resolve(__dirname, "..", "..");
    const prevRoot = process.env.NEXTAI_GROUP_ROOT;
    const prevMysqlPort = process.env.MYSQL_PORT;
    process.env.NEXTAI_GROUP_ROOT = env.root;
    process.env.MYSQL_PORT = "1";

    try {
      const { closeAllPools } = require(path.join(portalRoot, ".tmp-runtime-test", "src", "lib", "db.js"));
      await closeAllPools();
      const payMod = require(path.join(portalRoot, ".tmp-runtime-test", "src", "lib", "human-payroll-service.js"));
      const period = "2026-12";

      // 1. P1-PAY-01: Delete Staff A after generating payroll, add Staff B, generate payroll -> distinct immutable entry_ids & codes!
      const sA = await payMod.upsertHumanStaff({
        full_name: "Nhân sự A (Kho)",
        department_code: "KHO_DONG_GOI",
        job_title: "Đóng gói",
        base_salary_vnd: 9_000_000,
        allowance_vnd: 1_000_000,
        insurance_enrolled: true,
        insurance_base_salary_vnd: 5_000_000,
      });
      assert.equal(sA.ok, true);
      const gen1 = await payMod.generateMonthlyPayroll(period);
      assert.equal(gen1.ok, true);
      await payMod.deleteHumanStaff(sA.staff.staff_id);

      const sB = await payMod.upsertHumanStaff({
        full_name: "Nhân sự B (Rập)",
        department_code: "RA_RAP_MAY_MAU",
        job_title: "Ra rập",
        base_salary_vnd: 10_000_000,
        allowance_vnd: 500_000,
        insurance_enrolled: true,
        insurance_base_salary_vnd: 5_000_000,
      });
      assert.equal(sB.ok, true);
      assert.notEqual(sB.staff.employee_code, sA.staff.employee_code, "BanDev1609 P1-01: Deleted employee code MUST NOT be reused!");

      const gen2 = await payMod.generateMonthlyPayroll(period);
      assert.equal(gen2.ok, true);
      const ovBoth = await payMod.getHumanPayrollOverview(period);
      const eA = ovBoth.entries.find((e: any) => e.staff_id === sA.staff.staff_id);
      const eB = ovBoth.entries.find((e: any) => e.staff_id === sB.staff.staff_id);
      assert.ok(eA && eB, "Both A and B payroll entries must exist");
      assert.notEqual(eA.entry_id, eB.entry_id, "BanDev1609 P1-01: entry_id MUST be unique per staff!");

      // Edit ONLY B to 13 work days -> MUST NOT modify A!
      const updB = await payMod.updatePayrollEntry(eB.entry_id, { actual_days: 13 });
      assert.equal(updB.ok, true);
      const ovAfterUpd = await payMod.getHumanPayrollOverview(period);
      assert.equal(ovAfterUpd.entries.find((e: any) => e.entry_id === eA.entry_id)?.actual_days, 26, "Staff A days MUST stay 26!");
      assert.equal(ovAfterUpd.entries.find((e: any) => e.entry_id === eB.entry_id)?.actual_days, 13, "Staff B days MUST update to 13!");

      // Delete ONLY B -> A MUST survive!
      const delB = await payMod.deletePayrollEntry(eB.entry_id);
      assert.equal(delB.deleted, true);
      const ovAfterDel = await payMod.getHumanPayrollOverview(period);
      assert.equal(ovAfterDel.entries.length, 1, "BanDev1609 P1-01: Deleting B MUST leave A intact!");
      assert.equal(ovAfterDel.entries[0].entry_id, eA.entry_id);

      // 2. P1-PAY-02: Mark A as PAID -> change BHXH policy -> edit ONLY note -> settled net_take_home & paid_at & Excel stay IDENTICAL; monetary edits blocked (locked=true)!
      const paidA = await payMod.updatePayrollEntry(eA.entry_id, { status: "PAID" });
      assert.equal(paidA.ok, true);
      const settledNet = paidA.entry.net_take_home_vnd;
      const settledPaidAt = paidA.entry.paid_at;
      const settledEmployerCost = paidA.entry.total_employer_cost_vnd;

      // Change global employee BHXH rate from 8% -> 10% (+100k deduction if wrongly recomputed!)
      await payMod.updatePayrollPolicy({ employee_bhxh_pct: 10 });

      // Edit ONLY note on PAID entry -> MUST keep settled amounts 100% unchanged!
      const noteUpd = await payMod.updatePayrollEntry(eA.entry_id, { note: "Đã chuyển khoản VCB ngày 05/12" });
      assert.equal(noteUpd.ok, true);
      assert.equal(noteUpd.entry.net_take_home_vnd, settledNet, "BanDev1609 P1-02: Editing note on PAID entry MUST NOT alter settled net_take_home_vnd!");
      assert.equal(noteUpd.entry.total_employer_cost_vnd, settledEmployerCost);
      assert.equal(noteUpd.entry.paid_at, settledPaidAt);
      assert.equal(noteUpd.entry.note, "Đã chuyển khoản VCB ngày 05/12");

      // Excel export MUST also carry the original settled amount (NOT recomputed)!
      const xl = payMod.buildPayrollExcelWorkbook(period);
      assert.ok(xl.buffer.length > 500 && xl.buffer[0] === 0x50 && xl.buffer[1] === 0x4b);

      // Attempting to mutate actual_days or kpi_bonus_vnd on a PAID row MUST be blocked with locked: true!
      const illegalEdit = await payMod.updatePayrollEntry(eA.entry_id, { kpi_bonus_vnd: 9_999_000 });
      assert.equal(illegalEdit.ok, false, "BanDev1609 P1-02: Mutating financial fields on PAID row MUST be rejected!");
      assert.equal(illegalEdit.locked, true);

      // Bulk status update MUST NOT unlock or downgrade already-PAID rows!
      await payMod.bulkUpdatePayrollPeriodStatus(period, "DRAFT");
      const ovAfterBulk = await payMod.getHumanPayrollOverview(period);
      assert.equal(ovAfterBulk.entries.find((e: any) => e.entry_id === eA.entry_id)?.status, "PAID", "BanDev1609 P1-02: bulk status MUST NOT unlock PAID rows!");

      // Monetary correction on a PAID row MUST create a separate audit-trail adjustment record without mutating original PAID row!
      const adjRes = await payMod.createPayrollAdjustment(eA.entry_id, {
        delta_vnd: 250_000,
        reason: "Bù phụ cấp tăng ca kiểm kho phát sinh sau chốt lương",
        actor: "Kế toán trưởng",
      });
      assert.equal(adjRes.ok, true);
      assert.equal(adjRes.adjustment.source_entry_id, eA.entry_id);
      assert.equal(adjRes.adjustment.delta_vnd, 250_000);
      const ovAfterAdj = await payMod.getHumanPayrollOverview(period);
      assert.equal(ovAfterAdj.entries.find((e: any) => e.entry_id === eA.entry_id)?.net_take_home_vnd, settledNet, "Original PAID net MUST remain immutable after creating adjustment!");
      assert.equal(ovAfterAdj.adjustments.length, 1);

      // 3. BanDev1609 P2 (Cross-Process Knowledge Lock): Two real child Node processes racing to update Vision with
      //    the same initial SHA256 MUST serialize via OS lockfile -> strictly 1 success (200) and 1 conflict (409)!
      const visionPath = path.join(env.root, "00-HE-THONG-THONG-TIN-CHUNG", "01-DINH-HUONG-TAM-NHIN", "VISION_MISSION_PRODUCTS.md");
      fs.mkdirSync(path.dirname(visionPath), { recursive: true });
      const origVis = "# Vision\nBase: v0\n";
      fs.writeFileSync(visionPath, origVis, "utf-8");
      const rulesJs = path.join(portalRoot, ".tmp-runtime-test", "src", "lib", "rules-service.js");
      const rulesMod = require(rulesJs);
      const baseSha = rulesMod.sha256Text(origVis);

      const spawnRaceWorker = (label: string) =>
        new Promise<{ status: number; conflict: boolean; error?: string }>((resolve) => {
          const script = `
            const rules = require(${JSON.stringify(rulesJs)});
            rules.updateVisionMarkdown({
              content: ${JSON.stringify(`# Vision\nEdited by ${label}\n`)},
              expected_sha256: ${JSON.stringify(baseSha)},
              note: ${JSON.stringify(label)},
            }).then(() => {
              console.log(JSON.stringify({ status: 200, conflict: false }));
            }).catch((e) => {
              console.log(JSON.stringify({ status: e.statusCode || 500, conflict: Boolean(e.conflict), error: e.message }));
            });
          `;
          const child = spawn(process.execPath, ["-e", script], {
            env: { ...process.env, NEXTAI_GROUP_ROOT: env.root, MYSQL_PORT: "1" },
            windowsHide: true,
          });
          let out = "";
          child.stdout.on("data", (d) => (out += d.toString("utf-8")));
          child.on("close", () => {
            try {
              const lines = out.trim().split(/\r?\n/).filter(Boolean);
              resolve(JSON.parse(lines[lines.length - 1] || "{}"));
            } catch {
              resolve({ status: 500, conflict: false, error: out });
            }
          });
        });

      const [rProcA, rProcB] = await Promise.all([spawnRaceWorker("PROC_A"), spawnRaceWorker("PROC_B")]);
      const statuses = [rProcA.status, rProcB.status].sort((a, b) => a - b);
      assert.deepEqual(statuses, [200, 409], `BanDev1609 P2: Cross-process Vision race MUST produce [200, 409], got ${JSON.stringify([rProcA, rProcB])}`);
    } finally {
      if (prevRoot === undefined) delete process.env.NEXTAI_GROUP_ROOT;
      else process.env.NEXTAI_GROUP_ROOT = prevRoot;
      if (prevMysqlPort === undefined) delete process.env.MYSQL_PORT;
      else process.env.MYSQL_PORT = prevMysqlPort;
    }
  });

  test("V29-01 (BGS v2.8.1 Full Closure — Payroll Delete Lock & Auth, Ads Ad-Map 503 & Independent Child Ack, Out-of-Order MySQL Guard & Supervisor Path Boundary): Blocks deleting PAID/referenced payroll rows with reversal & role auth; ad-map 503 preserves POS orders (0 false loss); direct child ack survives parent RESOLVED; delayed MySQL sync never reverts newer Payroll/Knowledge; web-portal-backup rejected", async () => {
    const env = makeFixtureEnv("v29-01-bgs-v281");
    cleanups.push(env.cleanup);
    const portalRoot = path.resolve(__dirname, "..", "..");
    const prevEnv: Record<string, string | undefined> = {};
    const setE = (k: string, v: string | undefined) => {
      prevEnv[k] = process.env[k];
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    };
    setE("NEXTAI_GROUP_ROOT", env.root);
    setE("MYSQL_PORT", "1");

    const dbMod = require(path.join(portalRoot, ".tmp-runtime-test", "src", "lib", "db.js"));
    const corpMod = require(path.join(portalRoot, ".tmp-runtime-test", "src", "lib", "corp-service.js"));
    const payMod = require(path.join(portalRoot, ".tmp-runtime-test", "src", "lib", "human-payroll-service.js"));
    const rulesMod = require(path.join(portalRoot, ".tmp-runtime-test", "src", "lib", "rules-service.js"));
    const wdMod = require(path.join(portalRoot, ".tmp-runtime-test", "src", "lib", "ads-watchdog-service.js"));
    const supPath = path.join(portalRoot, "scripts", "nextai-os-supervisor.mjs");
    const dynamicImport = new Function("u", "return import(u);") as (u: string) => Promise<any>;
    const sup = await dynamicImport(`file:///${supPath.replace(/\\/g, "/")}`);

    let adsSrv: http.Server | null = null;
    try {
      await dbMod.closeAllPools();

      // 1. Payroll P1-01: Block deleting PAID or adjustment-referenced rows + Reversal + Adjustment settlement
      const period = "2026-12";
      const s1 = await payMod.upsertHumanStaff({
        full_name: "Nhân sự Chốt Lương",
        department_code: "KHO_DONG_GOI",
        job_title: "Đóng gói",
        base_salary_vnd: 14_000_000,
        allowance_vnd: 0,
        insurance_enrolled: false,
      });
      assert.equal(s1.ok, true);
      await payMod.generateMonthlyPayroll(period);
      const ov0 = await payMod.getHumanPayrollOverview(period);
      const ePaid = ov0.entries[0];
      assert.ok(ePaid);
      await payMod.updatePayrollEntry(ePaid.entry_id, { status: "PAID" });
      const adj1 = await payMod.createPayrollAdjustment(ePaid.entry_id, {
        delta_vnd: 500_000,
        reason: "Thưởng bổ sung sau chốt",
      });
      assert.equal(adj1.ok, true);
      assert.equal(adj1.adjustment.settlement_status, "PENDING");
      assert.equal(adj1.adjustment.apply_period, "2027-01");

      const delPaid = await payMod.deletePayrollEntry(ePaid.entry_id);
      assert.equal(delPaid.ok, false, "V29 P1-01: Deleting PAID payroll entry MUST be blocked!");
      assert.equal(delPaid.locked, true);
      assert.equal(delPaid.deleted, false);

      const revRes = await payMod.reversePayrollEntry(ePaid.entry_id, { reason: "Hủy chứng từ nhầm kỳ" });
      assert.equal(revRes.ok, true);
      assert.equal(revRes.adjustment.adjustment_type, "REVERSAL");
      assert.equal(revRes.adjustment.delta_vnd, -ePaid.net_take_home_vnd);

      const ovAdj = await payMod.getHumanPayrollOverview(period);
      assert.equal(ovAdj.entries.length, 1, "Original PAID entry MUST remain intact after reversal!");
      assert.equal(ovAdj.summary.pending_adjustments_total_vnd, 500_000 - ePaid.net_take_home_vnd);
      await payMod.settlePayrollAdjustment(adj1.adjustment.adjustment_id);
      const ovSettled = await payMod.getHumanPayrollOverview(period);
      assert.equal(ovSettled.summary.pending_adjustments_total_vnd, -ePaid.net_take_home_vnd);

      // 2. Payroll Server-Side Role Auth (2 account types: Chairman vs Viewer + Unauthenticated)
      setE("CHAIRMAN_ACCESS_PIN", "PIN_CHAIRMAN_V29");
      setE("ACCOUNTING_VIEWER_PIN", "PIN_VIEWER_V29");
      const hChairman = new Headers({ "x-chairman-pin": "PIN_CHAIRMAN_V29" });
      const hViewer = new Headers({ "x-accounting-token": "PIN_VIEWER_V29" });
      const hAnon = new Headers({});
      assert.equal(corpMod.checkPayrollAccess(hChairman, "READ").ok, true);
      assert.equal(corpMod.checkPayrollAccess(hChairman, "WRITE").ok, true);
      assert.equal(corpMod.checkPayrollAccess(hViewer, "READ").ok, true, "Viewer MUST be allowed READ/Export!");
      assert.equal(corpMod.checkPayrollAccess(hViewer, "WRITE").ok, false, "Viewer MUST be blocked on WRITE!");
      assert.equal(corpMod.checkPayrollAccess(hViewer, "WRITE").status, 403);
      assert.equal(corpMod.checkPayrollAccess(hAnon, "READ").status, 401);
      assert.equal(corpMod.checkPayrollAccess(hAnon, "WRITE").status, 401);
      setE("CHAIRMAN_ACCESS_PIN", undefined);
      setE("ACCOUNTING_VIEWER_PIN", undefined);

      // 3. Ads Watchdog P1-02 (ad-map 503 preserves confirmed POS, 0 false loss; contrast true 0đ loss fires CRITICAL_PAUSE)
      //    & P2-01 (direct child ack after inheritance survives parent RESOLVED for APPROVED_PAUSE, SENT_TO_RND & RESOLVED!)
      let adsMode = "healthy_4_orders";
      adsSrv = http.createServer((req, res) => {
        const u = String(req.url || "");
        const okJ = (o: any) => {
          res.writeHead(200, { "Content-Type": "application/json" });
          res.end(JSON.stringify(o));
        };
        if (u.startsWith("/google/")) return okJ([]);
        if (u.startsWith("/tiktok/")) return okJ({ code: 0, data: { list: [] } });
        if (u.startsWith("/zalo/")) return okJ({ error: 0, data: [] });
        if (u.startsWith("/meta/")) {
          if (u.includes("level=ad&") || u.includes("level=ad%")) {
            if (adsMode === "ad_map_503_with_pos" || adsMode === "ad_map_503_true_zero") {
              res.writeHead(503, { "Content-Type": "application/json" });
              return res.end(JSON.stringify({ error: { message: "Synthetic ad-map-only 503" } }));
            }
            return okJ({ data: [{ ad_id: "ad_v29", campaign_id: "cmp_v29", campaign_name: "V29 Camp", adset_id: "as_v29", spend: "800000" }] });
          }
          const isZero = adsMode === "ad_map_503_true_zero" || adsMode === "burn_0";
          const isLowPixel = adsMode === "ad_map_503_with_pos";
          return okJ({
            data: [
              {
                campaign_id: "cmp_v29",
                campaign_name: "V29 Camp",
                ...(u.includes("level=adset") ? { adset_id: "as_v29", adset_name: "V29 Adset" } : {}),
                spend: "800000",
                impressions: "12000",
                clicks: "250",
                actions: isZero ? [] : isLowPixel ? [{ action_type: "purchase", value: "2" }] : [{ action_type: "purchase", value: "4" }],
                action_values: isZero ? [] : isLowPixel ? [{ action_type: "purchase", value: "200000" }] : [{ action_type: "purchase", value: "3000000" }],
              },
            ],
          });
        }
        if (u.startsWith("/pancake/")) {
          if (adsMode === "ad_map_503_true_zero" || adsMode === "burn_0") {
            return okJ({ data: [] });
          }
          return okJ({
            data: [
              { id: "o1", status: 2, ad_id: "ad_v29", total_price_after_sub_discount: 750000, items: [{ id: 1 }] },
              { id: "o2", status: 2, ad_id: "ad_v29", total_price_after_sub_discount: 750000, items: [{ id: 1 }] },
              { id: "o3", status: 2, ad_id: "ad_v29", total_price_after_sub_discount: 750000, items: [{ id: 1 }] },
              { id: "o4", status: 2, ad_id: "ad_v29", total_price_after_sub_discount: 750000, items: [{ id: 1 }] },
            ],
          });
        }
        res.writeHead(404);
        res.end();
      });
      await new Promise<void>((resolve) => adsSrv!.listen(0, "127.0.0.1", () => resolve()));
      const aPort = (adsSrv.address() as any).port;
      const aBase = `http://127.0.0.1:${aPort}`;
      setE("META_ADS_ACCESS_TOKEN", "v29_meta");
      setE("META_AD_ACCOUNT_ID", "act_v29");
      setE("META_GRAPH_API_URL", `${aBase}/meta`);
      setE("PANCAKE_SHOP_ID", "shop_v29");
      setE("PANCAKE_API_TOKEN", "pk_v29");
      setE("PANCAKE_API_URL", `${aBase}/pancake`);
      setE("GOOGLE_ADS_ACCESS_TOKEN", "g_tok");
      setE("GOOGLE_ADS_DEVELOPER_TOKEN", "g_dev");
      setE("GOOGLE_ADS_CUSTOMER_ID", "1234567890");
      setE("GOOGLE_ADS_API_URL", `${aBase}/google`);
      setE("TIKTOK_ADS_ACCESS_TOKEN", "tt_tok");
      setE("TIKTOK_ADVERTISER_ID", "tt_adv");
      setE("TIKTOK_ADS_API_URL", `${aBase}/tiktok`);
      setE("ZALO_ADS_ACCESS_TOKEN", "z_tok");
      setE("ZALO_ADS_ACCOUNT_ID", "z_acc");
      setE("ZALO_ADS_API_URL", `${aBase}/zalo`);

      const wdStorePath = path.join(env.root, "00-BAO-CAO-CHU-TICH", "DAILY_ADS_WATCHDOG.json");
      const clearWd = () => { if (fs.existsSync(wdStorePath)) fs.unlinkSync(wdStorePath); };

      clearWd();
      adsMode = "healthy_4_orders";
      const m1 = await wdMod.runHourlyAdsWatchdogCycle({ triggeredBy: "V29_MAP_1", forceWriteReport: false });
      assert.equal(m1.totals.orders, 4);
      assert.equal(m1.totals.revenue_vnd, 3_000_000);

      // Only Meta level=ad returns 503 -> MUST preserve 4 orders / 3M rev, 0 CRITICAL_PAUSE, 0đ confirmed loss!
      adsMode = "ad_map_503_with_pos";
      const m2 = await wdMod.runHourlyAdsWatchdogCycle({ triggeredBy: "V29_MAP_2", forceWriteReport: false });
      assert.equal(m2.alerts_summary.critical_pause, 0, "V29 P1-02: ad-map 503 MUST NOT fire false CRITICAL_PAUSE!");
      assert.equal(m2.alerts_summary.total_loss_spend_vnd, 0, "V29 P1-02: ad-map 503 MUST NOT record 800k confirmed loss!");
      assert.equal(m2.alerts_summary.scale_up, 0);
      assert.equal(m2.totals.orders, 4, "V29 P1-02: ad-map 503 MUST preserve cached same-day POS 4 orders!");
      assert.equal(m2.totals.revenue_vnd, 3_000_000);

      // Contrast: ad-map 503 when POS shop truly has 0 orders & Pixel has 0 -> genuine CRITICAL_PAUSE!
      clearWd();
      adsMode = "ad_map_503_true_zero";
      const mZero = await wdMod.runHourlyAdsWatchdogCycle({ triggeredBy: "V29_MAP_ZERO", forceWriteReport: false });
      assert.equal(mZero.alerts_summary.critical_pause, 2, "V29 P1-02 contrast: Confirmed 0đ across POS + Meta MUST fire CRITICAL_PAUSE!");
      assert.equal(mZero.alerts_summary.total_loss_spend_vnd, 800_000);

      // Watchdog P2-01: Direct operator ack on inherited child adset promotes to INDEPENDENT across all 3 statuses!
      for (const childTargetStatus of ["APPROVED_PAUSE", "SENT_TO_RND", "RESOLVED"] as const) {
        clearWd();
        adsMode = "burn_0";
        const rBurn = await wdMod.runHourlyAdsWatchdogCycle({ triggeredBy: `V29_CHILD_${childTargetStatus}_1`, forceWriteReport: false });
        const parentA = rBurn.alerts.find((a: any) => a.level === "CAMPAIGN");
        wdMod.acknowledgeHourlyAdsAlert({ alert_id: parentA.alert_id, status: "APPROVED_PAUSE", actor: "Director" });

        adsMode = "healthy_4_orders";
        const rInh = await wdMod.runHourlyAdsWatchdogCycle({ triggeredBy: `V29_CHILD_${childTargetStatus}_2`, forceWriteReport: false });
        const childInh = rInh.alerts.find((a: any) => a.level === "ADSET");
        assert.equal(childInh.inherited_parent_pause, true, "Child must initially inherit parent pause");

        // Operator directly acknowledges the inherited child adset -> promotes to independent!
        const ackedChild = wdMod.acknowledgeHourlyAdsAlert({
          alert_id: childInh.alert_id,
          status: childTargetStatus,
          actor: "Director",
          note: `Direct child ${childTargetStatus}`,
        });
        assert.equal(Boolean(ackedChild.inherited_parent_pause), false, "Direct child ack MUST clear inherited_parent_pause!");

        // Now resolve parent campaign -> child MUST KEEP its own direct decision!
        wdMod.acknowledgeHourlyAdsAlert({ alert_id: parentA.alert_id, status: "RESOLVED", actor: "Director" });
        const rAfterParent = await wdMod.runHourlyAdsWatchdogCycle({ triggeredBy: `V29_CHILD_${childTargetStatus}_3`, forceWriteReport: false });
        const childFinal = rAfterParent.alerts.find((a: any) => a.level === "ADSET");
        assert.equal(
          childFinal.status,
          childTargetStatus,
          `V29 P2-01: Direct child ${childTargetStatus} MUST survive parent RESOLVED!`
        );
        if (childTargetStatus === "APPROVED_PAUSE") {
          assert.equal(rAfterParent.alerts_summary.scale_up, 0, "Independently paused child MUST NOT recommend SCALE_UP +20%!");
        }
      }

      // 4. Out-of-order MySQL Mirror Guard (P2-02 — REAL syncHumanPayrollToMySql & REAL updateVisionMarkdown
      //    under delayed connection/mid-flight pause NEVER revert newer disk/MySQL/history state!)
      const origGetPool = dbMod.getPool;
      const origProbeMySql = dbMod.probeMySql;
      try {
        // 4a. Payroll: Request A writes rev_A (8,950,000đ) and pauses right after first staff INSERT;
        //     Request B writes rev_B (9,450,000đ) and completes MySQL mirror; then Request A resumes -> MySQL MUST stay 9,450,000đ!
        const payTable = new Map<string, { net: number; rev: number }>();
        let releaseSlowA!: () => void;
        const slowAGate = new Promise<void>((r) => (releaseSlowA = r));
        let pausedOnce = false;
        let payMetaRev = 0;

        const mockPayPool: any = {
          query: async (sql: string, params: any[] = []) => {
            if (/SELECT ledger_revision FROM nextai_payroll_meta/i.test(sql)) {
              return [[{ ledger_revision: payMetaRev }]];
            }
            if (/INSERT INTO nextai_human_staff/i.test(sql) && !pausedOnce) {
              pausedOnce = true;
              await slowAGate;
              return [[]];
            }
            if (/INSERT INTO nextai_payroll_entries/i.test(sql)) {
              const eid = String(params[0]);
              const net = Number(params[25]);
              const rev = Number(params[30]);
              const cur = payTable.get(eid);
              if (!cur || rev >= cur.rev) payTable.set(eid, { net, rev });
              return [[]];
            }
            if (/INSERT INTO nextai_payroll_meta/i.test(sql)) {
              payMetaRev = Math.max(payMetaRev, Number(params[0] || 0));
              return [[]];
            }
            return [[]];
          },
        };
        dbMod.probeMySql = async () => ({ connected: true, mode: "MYSQL_LIVE", host: "127.0.0.1", port: 3306, database: "mock" });
        dbMod.getPool = () => mockPayPool;

        const ledgerPath = path.join(env.root, "TỔNG GIÁM ĐỐC (CEO)", "PHÒNG TÀI CHÍNH - KẾ TOÁN", "SAN-PHAM", "HUMAN_PAYROLL_LEDGER.json");
        const curDisk = JSON.parse(fs.readFileSync(ledgerPath, "utf-8"));
        const snapA = JSON.parse(JSON.stringify(curDisk));
        snapA.ledger_revision = Number(curDisk.ledger_revision || 10) + 1;
        snapA.payroll_entries[0].net_take_home_vnd = 8_950_000;
        fs.writeFileSync(ledgerPath, JSON.stringify(snapA, null, 2));

        // Start slow A (will pause on first staff INSERT)
        const slowSyncA = payMod.syncHumanPayrollToMySql(snapA);
        await new Promise((r) => setTimeout(r, 30));

        // Now newer B writes disk (rev = snapA.rev + 1, net = 9,450,000đ) and completes MySQL mirror FIRST!
        const snapB = JSON.parse(JSON.stringify(snapA));
        snapB.ledger_revision = snapA.ledger_revision + 1;
        snapB.payroll_entries[0].net_take_home_vnd = 9_450_000;
        fs.writeFileSync(ledgerPath, JSON.stringify(snapB, null, 2));
        await payMod.syncHumanPayrollToMySql(snapB);
        assert.equal(payTable.get(snapB.payroll_entries[0].entry_id)?.net, 9_450_000);

        // Resume stale A -> MUST abort and NOT overwrite MySQL back to 8,950,000đ!
        releaseSlowA();
        await slowSyncA;
        assert.equal(
          payTable.get(snapB.payroll_entries[0].entry_id)?.net,
          9_450_000,
          "V29 P2-02: Real syncHumanPayrollToMySql(staleA) MUST NOT revert newer MySQL 9,450,000đ!"
        );

        // 4b. Knowledge: Save A writes disk then awaits delayed DB connection; Save B reads A, writes disk & commits DB;
        //     Save A's connection finally resolves -> DB current doc AND revision history head MUST stay B!
        const visionPath = path.join(env.root, "00-HE-THONG-THONG-TIN-CHUNG", "01-DINH-HUONG-TAM-NHIN", "VISION_MISSION_PRODUCTS.md");
        fs.mkdirSync(path.dirname(visionPath), { recursive: true });
        fs.writeFileSync(visionPath, "# Vision Initial\n", "utf-8");
        const initSha = rulesMod.sha256Text("# Vision Initial\n");

        const kDocs = new Map<string, { sha256: string; version: number; content_md: string }>();
        const kRevs: Array<{ id: number; doc_key: string; version: number; sha256: string; content_md: string }> = [];
        let kRevId = 0;
        let connCalls = 0;
        let releaseConnA!: () => void;
        const connAGate = new Promise<void>((r) => (releaseConnA = r));

        const makeMockConn = () => ({
          beginTransaction: async () => {},
          commit: async () => {},
          rollback: async () => {},
          release: () => {},
          query: async (sql: string, params: any[] = []) => {
            if (/SELECT sha256, version FROM corporate_knowledge_docs/i.test(sql)) {
              const r = kDocs.get(params[0]);
              return [r ? [r] : []];
            }
            if (/SELECT id FROM corporate_knowledge_revisions/i.test(sql)) {
              return [kRevs.filter((x) => x.doc_key === params[0] && x.version === Number(params[1]))];
            }
            if (/SELECT id, version, sha256[\s\S]*FROM corporate_knowledge_revisions/i.test(sql)) {
              return [kRevs.filter((x) => x.doc_key === params[0]).sort((a, b) => b.version - a.version || b.id - a.id)];
            }
            return [[]];
          },
          execute: async (sql: string, params: any[] = []) => {
            if (/INSERT INTO corporate_knowledge_docs/i.test(sql)) {
              kDocs.set(params[0], { sha256: params[6], version: Number(params[7]), content_md: params[5] });
            } else if (/INSERT INTO corporate_knowledge_revisions/i.test(sql)) {
              kRevId += 1;
              kRevs.push({ id: kRevId, doc_key: params[0], version: Number(params[1]), sha256: params[2], content_md: params[3] });
            }
            return [{}];
          },
        });
        const mockKPool: any = {
          query: async (sql: string, params: any[] = []) => makeMockConn().query(sql, params),
          execute: async (sql: string, params: any[] = []) => makeMockConn().execute(sql, params),
          getConnection: async () => {
            connCalls += 1;
            if (connCalls === 1) await connAGate;
            return makeMockConn();
          },
        };
        dbMod.getPool = () => mockKPool;

        const saveAPromise = rulesMod.updateVisionMarkdown({
          content: "Earlier approved content A\n",
          expected_sha256: initSha,
          note: "Save A",
        });
        // Wait until Save A has written disk & entered delayed getConnection
        await new Promise((r) => setTimeout(r, 40));
        const diskAfterA = fs.readFileSync(visionPath, "utf-8");
        assert.equal(diskAfterA, "Earlier approved content A\n");
        const shaA = rulesMod.sha256Text(diskAfterA);

        // Save B reads A, writes B to disk, and commits to MySQL FIRST!
        const saveBRes = await rulesMod.updateVisionMarkdown({
          content: "Later approved content B\n",
          expected_sha256: shaA,
          note: "Save B",
        });
        assert.equal(saveBRes.db_synced, true);

        // Now release delayed Save A connection -> MUST NOT overwrite MySQL or push stale A on top of revision history!
        releaseConnA();
        await saveAPromise;

        const finalFile = fs.readFileSync(visionPath, "utf-8");
        const dbCur = Array.from(kDocs.values())[0];
        const revs = await rulesMod.getRuleDocumentRevisions("vision:main", 10);
        assert.equal(finalFile, "Later approved content B\n");
        assert.equal(dbCur?.content_md, "Later approved content B\n", "V29 P2-02: Delayed Save A MUST NOT revert MySQL current doc to A!");
        assert.equal(revs[0]?.content_md, "Later approved content B\n", "V29 P2-02: Revision history newest entry MUST stay B, NOT stale A!");
      } finally {
        dbMod.getPool = origGetPool;
        dbMod.probeMySql = origProbeMySql;
      }

      // 5. Supervisor P2-03: Reject sibling `web-portal-backup` prefix match + enforce required_service_ids + publish source_sha256!
      const portalSpec = {
        id: "1company-portal",
        role: "portal",
        port: 3000,
        cwd: "X:/fixture-nextai/web-portal",
        args: ["X:/fixture-nextai/web-portal/node_modules/next/dist/bin/next", "start", "-p", "3000"],
      };
      const backupProc = {
        pid: 70001,
        name: "node.exe",
        executablePath: "C:/Program Files/nodejs/node.exe",
        commandLine: "node X:/fixture-nextai/web-portal-backup/node_modules/next/dist/bin/next start -p 3000",
      };
      const exactProc = {
        pid: 70002,
        name: "node.exe",
        executablePath: "C:/Program Files/nodejs/node.exe",
        commandLine: "node X:/fixture-nextai/web-portal/node_modules/next/dist/bin/next start -p 3000",
      };
      assert.equal(sup.matchesServiceIdentity(portalSpec, backupProc), false, "V29 P2-03: MUST reject sibling web-portal-backup prefix match!");
      assert.equal(sup.matchesServiceIdentity(portalSpec, exactProc), true, "V29 P2-03: MUST accept exact web-portal boundary match!");
      assert.match(sup.SUPERVISOR_SOURCE_SHA256, /^[a-f0-9]{64}$/, "V29 P2-03: Supervisor MUST publish 64-hex source_sha256!");

      const missingFromSavedReq = sup.evaluateSupervisorStatusReport({
        supervisorAlive: true,
        lock: { pid: 123, started_at: "2026-12-04 10:00:00", source_sha256: sup.SUPERVISOR_SOURCE_SHA256 },
        savedStatus: {
          supervisor_pid: 123,
          required_service_ids: ["mysql-8.4", "1company-daemon", "1company-coordinator", "1company-portal"],
          last_watchdog_tick_at: "2026-12-04 16:00:30",
          services: [
            { id: "1company-portal", synced_on_boot: true, last_watchdog_ok: true, last_watchdog_tick_at: "2026-12-04 16:00:30" },
          ],
        },
        services: [{ id: "1company-portal", role: "portal", port: 3000, healthy: true }],
        paseoUp: true,
        nowMs: Date.parse("2026-12-04T16:01:00+07:00"),
      });
      assert.equal(missingFromSavedReq.all_healthy, false, "V29 P2-03: Missing services from required_service_ids MUST fail all_healthy!");
      assert.ok(missingFromSavedReq.issues.includes("MISSING_REQUIRED_SERVICE:mysql-8.4"));
      assert.equal(missingFromSavedReq.supervisor.source_sha256, sup.SUPERVISOR_SOURCE_SHA256);
    } finally {
      if (adsSrv) await new Promise<void>((resolve) => adsSrv!.close(() => resolve()));
      try {
        await dbMod.closeAllPools();
      } catch {}
      for (const [k, v] of Object.entries(prevEnv)) {
        if (v === undefined) delete process.env[k];
        else process.env[k] = v;
      }
    }
  });
});
