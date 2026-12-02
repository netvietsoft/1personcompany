/**
 * NextAI Runtime Coordinator v2 — Comprehensive Automated & Audit-Regression Verification Suite (RT-10 + U-01..U-05)
 * - Uses REAL corporate directory schema (`00-HE-THONG-THONG-TIN-CHUNG/01-DINH-HUONG-TAM-NHIN/company.config.json`,
 *   `<dept>/department.manifest.json`, `<dept>/YEU-CAU/agent_tasks.json`, `05-LIEN-THONG-LIEN-PHONG/INTER_DEPARTMENT_CONTRACTS.json`)
 *   inside isolated temp directories (ZERO touches on real `BUSINESS DATA/IN` or live DB!).
 * - Covers AC-01..AC-19, AC-22..AC-24 AND ALL 8 Codex Audit Probes (PROBE-01..PROBE-08) + F-01..F-10!
 */

import assert from "node:assert/strict";
import { execFileSync, spawn, type ChildProcess } from "node:child_process";
import fs from "node:fs";
import http from "node:http";
import Module from "node:module";
import os from "node:os";
import path from "node:path";
import { after, describe, test } from "node:test";

import { PaseoRuntimeAdapter } from "../src/lib/runtime/adapters/paseo-adapter";
import { MockRuntimeAdapter } from "../src/lib/runtime/adapters/mock-adapter";
import { exportAndValidateArtifact, submitAcceptanceDecision } from "../src/lib/runtime/artifact-validator";
import { RuntimeApiError } from "../src/lib/runtime/contracts";
import { RuntimeCoordinator, type SubmitRunInput } from "../src/lib/runtime/coordinator";
import { processQueuedMessagesForRun, sendRuntimeMessage } from "../src/lib/runtime/message-service";
import {
  authenticateRuntimeRequest,
  authorizeCommandAccess,
  isPrincipalTokenValid,
  issueScopedClientToken,
  readEmergencyJournal,
  redactSensitiveData,
  revokeScopedClientToken,
  RUNTIME_LIMITS,
  setEmergencyStopLatch,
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
  archiveWorkspaceSafely,
  assertSafePathWithinRoot,
  createIsolatedWorkspace,
} from "../src/lib/runtime/workspace-service";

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

  // Real business task files: <dept>/YEU-CAU/agent_tasks.json
  const deptATasksPath = path.join(deptADir, "YEU-CAU", "agent_tasks.json");
  const deptBTasksPath = path.join(deptBDir, "YEU-CAU", "agent_tasks.json");
  fs.writeFileSync(
    deptATasksPath,
    JSON.stringify(
      {
        schema_version: "1.1.0",
        tasks: [
          { task_id: "TASK-ACC-10", status: "IN_PROGRESS", progress_pct: 0, title: "Test Task AC-10" },
          { task_id: "TASK-WT-11", status: "IN_PROGRESS", progress_pct: 0, title: "Worktree Task AC-11" },
          { task_id: "TASK-STALE-PROJ", status: "IN_PROGRESS", progress_pct: 0, title: "Stale Guard Task" },
          { task_id: "TASK-EPOCH-INV", status: "IN_PROGRESS", progress_pct: 0, title: "Epoch Invalidation Task" },
        ],
      },
      null,
      2
    )
  );
  fs.writeFileSync(
    deptBTasksPath,
    JSON.stringify(
      {
        schema_version: "1.1.0",
        tasks: [{ task_id: "TASK-DEPT-B-01", status: "IN_PROGRESS", progress_pct: 0, title: "Dept B Task" }],
      },
      null,
      2
    )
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

  after(() => {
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
      output_relative_path: "debug_meta.json",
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

    // PROBE-06: Acceptance for a task_id absent from agent_tasks.json MUST NOT report applied=1!
    const missingTaskRun = env.coordinator.submitRun(env.principal, {
      task_id: "TASK-NONEXISTENT-IN-JSON",
      task_revision: 1,
      runtime: "mock",
      department_id: DEPT_A_ID,
      employee_id: EMP_A_ID,
      prompt: "No business task row",
      idempotency_key: "idem-missing-proj",
    });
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

  function loadRouteInProcess(relativeUnderSrc: string): any {
    const buildRoot = path.resolve(__dirname, "..");
    const portalRoot = path.resolve(buildRoot, "..");
    const filename = path.join(portalRoot, "src", relativeUnderSrc);
    const ts = require(path.join(portalRoot, "node_modules", "typescript"));
    const js = ts.transpileModule(fs.readFileSync(filename, "utf-8"), {
      compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, esModuleInterop: true },
    }).outputText;
    const mod: any = new (Module as any)(filename, module);
    mod.filename = filename;
    mod.paths = (Module as any)._nodeModulePaths(path.dirname(filename));
    const baseReq = Module.createRequire(filename);
    mod.require = (id: string) => (id.startsWith("@/") ? require(path.join(buildRoot, "src", id.slice(2))) : baseReq(id));
    mod._compile(js, filename);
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
    const coordPort = await allocateFreePort();
    const child: ChildProcess = spawn(process.execPath, [path.join(portalRoot, "scripts", "runtime-coordinator.mjs")], {
      cwd: portalRoot,
      env: {
        ...process.env,
        NEXTAI_COORDINATOR_PORT: String(coordPort),
        NEXTAI_GROUP_ROOT: env.root,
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

      // 2. Initialize SQLite DB -> /ready & /health IMMEDIATELY flip to HTTP 200!
      const freshStore = new RuntimeStore(env.root);
      const readyAfter = await waitForHttp(`http://127.0.0.1:${coordPort}/ready`);
      assert.equal(readyAfter.status, 200);
      assert.equal(readyAfter.json?.ready, true);
      assert.equal(readyAfter.json?.db_writable, true);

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
    const fakeDaemon = startFakeDaemonServer({ enqueueDelayMs: 350 });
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
      // Wait 100ms so worker has reserved STARTING and is mid-await on fake daemon (350ms delay)
      await new Promise((r) => setTimeout(r, 120));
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

    // ALL locked required checks passed -> PASSED cleanly!
    const ok = submitAcceptanceDecision(env.store, env.principal, running.id, {
      decision: "PASSED",
      criteria_version: 2,
      checks: [
        { name: "unit_tests_pass", passed: true },
        { name: "security_scan_pass", passed: true },
      ],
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

      // Tamper backup -> restore MUST fail closed!
      fs.appendFileSync(path.join(bakDir, "runtime_v2.sqlite"), "CORRUPTED");
      assert.throws(() =>
        execFileSync(process.execPath, [path.join(portalRoot, "scripts", "runtime-backup-restore.mjs"), "restore", bakDir, "--root", restoreRoot], {
          cwd: portalRoot,
          stdio: "pipe",
        })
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
});
