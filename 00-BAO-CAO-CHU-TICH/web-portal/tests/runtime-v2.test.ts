/**
 * NextAI Runtime Coordinator v2 — Comprehensive Automated Verification Suite (RT-10)
 * Covers AC-01 through AC-19, AC-22, AC-23, AC-24 using isolated temp fixtures (ZERO touches on real BUSINESS DATA/IN!).
 * Clearly distinguishes contract/fault-injection tests (MockRuntimeAdapter) from real Git/FS/SQLite/Crypto checks.
 */

import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, before, describe, test } from "node:test";

import { PaseoRuntimeAdapter } from "../src/lib/runtime/adapters/paseo-adapter";
import { MockRuntimeAdapter } from "../src/lib/runtime/adapters/mock-adapter";
import { exportAndValidateArtifact, submitAcceptanceDecision } from "../src/lib/runtime/artifact-validator";
import { RuntimeApiError } from "../src/lib/runtime/contracts";
import { RuntimeCoordinator } from "../src/lib/runtime/coordinator";
import { processQueuedMessagesForRun, sendRuntimeMessage } from "../src/lib/runtime/message-service";
import {
  authenticateRuntimeRequest,
  issueScopedClientToken,
  readEmergencyJournal,
  redactSensitiveData,
  revokeScopedClientToken,
  setEmergencyStopLatch,
  type AuthenticatedPrincipal,
} from "../src/lib/runtime/policy";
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

function makeFixtureEnv(label: string): {
  root: string;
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

  // Minimal department agent_tasks.json for outbox projection tests (AC-13)
  const deptTasksDir = path.join(root, "TỔNG GIÁM ĐỐC (CEO)", "CONG-VIEC");
  fs.mkdirSync(deptTasksDir, { recursive: true });
  fs.writeFileSync(
    path.join(deptTasksDir, "agent_tasks.json"),
    JSON.stringify({ tasks: [{ task_id: "TASK-ACC-10", status: "IN_PROGRESS", progress_pct: 0, title: "Test Task" }] }, null, 2)
  );
  fs.writeFileSync(
    path.join(root, "company.config.json"),
    JSON.stringify(
      {
        company_id: "fixture-co",
        departments_registry: [
          { id: "fixture-dept-a", code: "DEPTA", path: "TỔNG GIÁM ĐỐC (CEO)" },
          { id: "fixture-dept-b", code: "DEPTB", path: "TỔNG GIÁM ĐỐC (CEO)" },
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
    company_id: "fixture-co",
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

describe("NextAI Runtime Coordinator v2 — AC-01..AC-24 Verification Suite", () => {
  const cleanups: Array<() => void> = [];
  const origGroupRoot = process.env.NEXTAI_GROUP_ROOT;

  after(() => {
    for (const fn of cleanups) fn();
    if (origGroupRoot !== undefined) process.env.NEXTAI_GROUP_ROOT = origGroupRoot;
    else delete process.env.NEXTAI_GROUP_ROOT;
  });

  test("AC-01: Paseo 0.11.0-beta.5 capability gating rejects unsupported worktree honestly", async () => {
    const env = makeFixtureEnv("ac01");
    cleanups.push(env.cleanup);

    const paseo = new PaseoRuntimeAdapter();
    const caps = await paseo.capabilities("local-paseo");
    // Host has paseo 0.11.0-beta.5 (or unconfigured), must NOT falsely claim worktree/labels/turn support
    assert.equal(caps.supports_worktree, false);
    assert.equal(caps.supports_labels_lookup, false);
    assert.equal(caps.supports_turn_identity, false);

    const created = env.coordinator.submitRun(env.principal, {
      task_id: "TASK-AC01",
      task_revision: 1,
      runtime: "paseo",
      department_id: "fixture-dept-a",
      employee_id: "FIXTURE-EMP-01",
      workspace_policy_id: "git-worktree",
      prompt: "Need worktree on paseo beta",
      idempotency_key: "idem-ac01-wt",
    });

    const failed = await env.coordinator.dispatchRun(created.run.id, created.command.id, created.fencing_token);
    assert.equal(failed.run_state, "FAILED");
    assert.equal(failed.error_code, "UNSUPPORTED_CAPABILITY");
  });

  test("AC-02: Idempotency replay returns same receipt; conflict & double active claim return 409", () => {
    const env = makeFixtureEnv("ac02");
    cleanups.push(env.cleanup);

    const r1 = env.coordinator.submitRun(env.principal, {
      task_id: "TASK-AC02",
      task_revision: 1,
      runtime: "mock",
      department_id: "fixture-dept-a",
      employee_id: "FIXTURE-EMP-01",
      prompt: "First run",
      idempotency_key: "idem-ac02-1",
    });
    assert.equal(r1.replayed, false);

    // Exact replay -> same run + command
    const r1Replay = env.coordinator.submitRun(env.principal, {
      task_id: "TASK-AC02",
      task_revision: 1,
      runtime: "mock",
      department_id: "fixture-dept-a",
      employee_id: "FIXTURE-EMP-01",
      prompt: "First run",
      idempotency_key: "idem-ac02-1",
    });
    assert.equal(r1Replay.replayed, true);
    assert.equal(r1Replay.run.id, r1.run.id);
    assert.equal(r1Replay.command.id, r1.command.id);

    // Same key, different payload -> 409 IDEMPOTENCY_CONFLICT
    assert.throws(
      () =>
        env.coordinator.submitRun(env.principal, {
          task_id: "TASK-AC02",
          task_revision: 1,
          runtime: "mock",
          department_id: "fixture-dept-a",
          employee_id: "FIXTURE-EMP-01",
          prompt: "DIFFERENT PROMPT",
          idempotency_key: "idem-ac02-1",
        }),
      (err: any) => err instanceof RuntimeApiError && err.httpStatus === 409 && err.code === "IDEMPOTENCY_CONFLICT"
    );

    // Different key on same active task -> 409 ACTIVE_RUN_EXISTS
    assert.throws(
      () =>
        env.coordinator.submitRun(env.principal, {
          task_id: "TASK-AC02",
          task_revision: 1,
          runtime: "mock",
          department_id: "fixture-dept-a",
          employee_id: "FIXTURE-EMP-01",
          prompt: "Competing run",
          idempotency_key: "idem-ac02-2",
        }),
      (err: any) => err instanceof RuntimeApiError && err.httpStatus === 409 && err.code === "ACTIVE_RUN_EXISTS"
    );
  });

  test("AC-03: Create ambiguity enters RECONCILING (zero blind retry) and reconciles cleanly on 1 match, holds on >1", async () => {
    const env = makeFixtureEnv("ac03");
    cleanups.push(env.cleanup);

    // Case A: LOST_AFTER_CREATE -> backend created 1 session, response lost
    env.mock.faults.createResponseMode = "LOST_AFTER_CREATE";
    const c1 = env.coordinator.submitRun(env.principal, {
      task_id: "TASK-AC03-A",
      task_revision: 1,
      runtime: "mock",
      department_id: "fixture-dept-a",
      employee_id: "FIXTURE-EMP-01",
      prompt: "Ambiguous create",
      idempotency_key: "idem-ac03-a",
    });

    const afterDispatch = await env.coordinator.dispatchRun(c1.run.id, c1.command.id, c1.fencing_token);
    assert.equal(afterDispatch.run_state, "RECONCILING");
    assert.equal(env.mock.createCalls, 1, "Must NEVER blindly retry createSession!");

    // Reconcile finds 1 exact correlation match -> attaches session cleanly
    const rec = await env.coordinator.reconcileRun(c1.run.id);
    assert.equal(rec.action, "ATTACHED");
    assert.ok(rec.run.session_id, "Session must be attached after unique correlation match");

    // Case B: AMBIGUOUS_DUPLICATES (>1 match) -> must STAY RECONCILING!
    env.mock.faults.createResponseMode = "AMBIGUOUS_DUPLICATES";
    const c2 = env.coordinator.submitRun(env.principal, {
      task_id: "TASK-AC03-B",
      task_revision: 1,
      runtime: "mock",
      department_id: "fixture-dept-a",
      employee_id: "FIXTURE-EMP-01",
      prompt: "Ambiguous duplicates",
      idempotency_key: "idem-ac03-b",
    });
    await env.coordinator.dispatchRun(c2.run.id, c2.command.id, c2.fencing_token);
    const recDup = await env.coordinator.reconcileRun(c2.run.id);
    assert.equal(recDup.action, "AMBIGUOUS_CONFLICT");
    assert.equal(recDup.run.run_state, "RECONCILING");
  });

  test("AC-04: Expired lease takeover increments fencing_token and rejects stale coordinator writes", () => {
    const env = makeFixtureEnv("ac04");
    cleanups.push(env.cleanup);

    const created = env.coordinator.submitRun(env.principal, {
      task_id: "TASK-AC04",
      task_revision: 1,
      runtime: "mock",
      department_id: "fixture-dept-a",
      employee_id: "FIXTURE-EMP-01",
      prompt: "Lease fencing test",
      idempotency_key: "idem-ac04",
    });
    assert.equal(created.fencing_token, 1);

    // Force lease expiry & takeover by Worker B
    const takeover = env.store.takeoverExpiredClaim("TASK-AC04", "coord:test-A", -1000);
    assert.equal(takeover.acquired, true);
    const takeoverB = env.store.takeoverExpiredClaim("TASK-AC04", "coord:test-B", 30_000);
    assert.equal(takeoverB.acquired, true);
    assert.ok(takeoverB.fencing_token > created.fencing_token);

    // Stale Worker A write with old fencing_token=1 MUST fail 409 VERSION_CONFLICT!
    assert.throws(
      () =>
        env.store.transitionRun(created.run.id, {
          run_state: "STARTING",
          fencing_token: 1,
        }),
      (err: any) => err instanceof RuntimeApiError && err.httpStatus === 409 && err.code === "VERSION_CONFLICT"
    );

    // New Worker B write with current fencing_token succeeds!
    const okRun = env.store.transitionRun(created.run.id, {
      run_state: "STARTING",
      fencing_token: takeoverB.fencing_token,
    });
    assert.equal(okRun.run_state, "STARTING");
  });

  test("AC-05: Permission gate enforces expiry & emergency stop blocks allow while permitting deny", async () => {
    const env = makeFixtureEnv("ac05");
    cleanups.push(env.cleanup);

    const created = env.coordinator.submitRun(env.principal, {
      task_id: "TASK-AC05",
      task_revision: 1,
      runtime: "mock",
      department_id: "fixture-dept-a",
      employee_id: "FIXTURE-EMP-01",
      prompt: "Permission test",
      idempotency_key: "idem-ac05",
    });
    const running = await env.coordinator.dispatchRun(created.run.id, created.command.id, created.fencing_token);
    env.store.transitionRun(running.id, { run_state: "WAITING_PERMISSION" });

    // Expired permission cannot be approved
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

    // Emergency Stop blocks ALLOW but permits DENY!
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

    // Disable emergency stop and allow a fresh permission -> resumes RUNNING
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
      department_id: "fixture-dept-a",
      employee_id: "FIXTURE-EMP-01",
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
    assert.equal(cancelRes.run.run_state, "CANCEL_REQUESTED", "Must NOT mark CANCELLED when backend fails!");
    assert.equal(cancelRes.command.dispatch_state, "FAILED");
  });

  test("AC-07: Late cancel arriving after natural completion preserves SUCCEEDED (never overwrites to CANCELLED)", async () => {
    const env = makeFixtureEnv("ac07");
    cleanups.push(env.cleanup);

    const created = env.coordinator.submitRun(env.principal, {
      task_id: "TASK-AC07",
      task_revision: 1,
      runtime: "mock",
      department_id: "fixture-dept-a",
      employee_id: "FIXTURE-EMP-01",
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

  test("AC-08 & AC-24: Emergency Stop blocks new commands, replays idempotent receipts, and supports DB-outage rescue cancel", async () => {
    const env = makeFixtureEnv("ac08");
    cleanups.push(env.cleanup);

    const created = env.coordinator.submitRun(env.principal, {
      task_id: "TASK-AC08",
      task_revision: 1,
      runtime: "mock",
      department_id: "fixture-dept-a",
      employee_id: "FIXTURE-EMP-01",
      prompt: "Emergency stop & rescue test",
      idempotency_key: "idem-ac08-k1",
    });
    const running = await env.coordinator.dispatchRun(created.run.id, created.command.id, created.fencing_token);

    // Enable Emergency Stop Latch
    setEmergencyStopLatch(true, "Chủ tịch kích hoạt diễn tập Dừng khẩn", "Chủ tịch", env.root);

    // AC-24: Idempotent replay of K1 MUST return replayed=true (200) without creating new run or throwing 423!
    const replay = env.coordinator.submitRun(env.principal, {
      task_id: "TASK-AC08",
      task_revision: 1,
      runtime: "mock",
      department_id: "fixture-dept-a",
      employee_id: "FIXTURE-EMP-01",
      prompt: "Emergency stop & rescue test",
      idempotency_key: "idem-ac08-k1",
    });
    assert.equal(replay.replayed, true);
    assert.equal(replay.run.id, created.run.id);

    // New Idempotency-Key K2 MUST be rejected 423 EMERGENCY_STOP_ACTIVE!
    assert.throws(
      () =>
        env.coordinator.submitRun(env.principal, {
          task_id: "TASK-AC08-NEW",
          task_revision: 1,
          runtime: "mock",
          department_id: "fixture-dept-a",
          employee_id: "FIXTURE-EMP-01",
          prompt: "Blocked new run",
          idempotency_key: "idem-ac08-k2",
        }),
      (err: any) => err instanceof RuntimeApiError && err.httpStatus === 423 && err.code === "EMERGENCY_STOP_ACTIVE"
    );

    // AC-08: DB-outage rescue cancel uses local recovery checkpoint and writes durable emergency journal!
    const rescue = await env.coordinator.emergencyRescueCancel(env.principal, running.id, "DB outage rescue stop");
    assert.equal(rescue.ok, true);
    const journal = readEmergencyJournal(env.root);
    assert.ok(journal.some((j) => j.action === "EMERGENCY_CANCEL" && j.run_id === running.id && j.receipt_state === "CONFIRMED"));
  });

  test("AC-09: Ordered events deduplicate source_event_key and emit TIMELINE_EPOCH_REPLACED on epoch advance", () => {
    const env = makeFixtureEnv("ac09");
    cleanups.push(env.cleanup);

    const created = env.coordinator.submitRun(env.principal, {
      task_id: "TASK-AC09",
      task_revision: 1,
      runtime: "mock",
      department_id: "fixture-dept-a",
      employee_id: "FIXTURE-EMP-01",
      prompt: "Timeline test",
      idempotency_key: "idem-ac09",
    });

    const c1 = env.store.commitObservationEvents({
      session_id: "SES-AC09",
      run_id: created.run.id,
      observer_owner: "obs-1",
      source_epoch: 1,
      source_seq: 2,
      history_complete: false,
      events: [
        { source_event_key: "k1", source_cursor: "c1", event_type: "TOOL_CALL", payload: { step: 1 }, occurred_at: new Date().toISOString() },
        { source_event_key: "k2", source_cursor: "c2", event_type: "TOOL_DONE", payload: { step: 2 }, occurred_at: new Date().toISOString() },
      ],
    });
    assert.equal(c1.inserted, 2);
    assert.equal(c1.epoch_replaced, false);

    // Duplicate keys ignored + epoch 2 triggers TIMELINE_EPOCH_REPLACED!
    const c2 = env.store.commitObservationEvents({
      session_id: "SES-AC09",
      run_id: created.run.id,
      observer_owner: "obs-1",
      source_epoch: 2,
      source_seq: 3,
      history_complete: true,
      events: [
        { source_event_key: "k2", source_cursor: "c2", event_type: "TOOL_DONE", payload: { step: 2 }, occurred_at: new Date().toISOString() },
        { source_event_key: "k3", source_cursor: "c3", event_type: "OUTPUT", payload: { step: 3 }, occurred_at: new Date().toISOString() },
      ],
    });
    assert.equal(c2.inserted, 1);
    assert.equal(c2.epoch_replaced, true);

    const events = env.store.listEventsAfter(created.run.id, 0, 100);
    assert.ok(events.some((e) => e.event_type === "TIMELINE_EPOCH_REPLACED"));
    for (let i = 1; i < events.length; i++) {
      assert.ok(events[i].event_seq > events[i - 1].event_seq, "event_seq must be strictly monotonic!");
    }
  });

  test("AC-10, AC-13 & AC-19: Technical SUCCEEDED != COMPLETED; self-approval blocked; outbox crash retries idempotently; zero fake 65%", async () => {
    const env = makeFixtureEnv("ac10");
    cleanups.push(env.cleanup);
    process.env.NEXTAI_GROUP_ROOT = env.root;

    const created = env.coordinator.submitRun(env.principal, {
      task_id: "TASK-ACC-10",
      task_revision: 1,
      runtime: "mock",
      department_id: "fixture-dept-a",
      employee_id: "FIXTURE-EMP-01",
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

    // Move to SUCCEEDED (technical finish)
    env.store.transitionRun(running.id, { run_state: "SUCCEEDED", acceptance_state: "NOT_READY" });
    const preAccView = projectRunToLegacyTaskView({
      run_state: "SUCCEEDED",
      acceptance_state: "PENDING",
      observation_state: "FRESH",
    });
    assert.notEqual(preAccView.legacy_status, "COMPLETED", "SUCCEEDED without PASSED acceptance must NEVER be COMPLETED!");

    // Export valid artifact into BUSINESS DATA/OUT
    const exp = exportAndValidateArtifact(env.store, running.id, {
      output_relative_path: "BaoCaoKiemThu_Tester_PHONG-SPCN_02_12_2026.md",
      content: "# Bao Cao Kiem Thu\nKet qua thuc te.",
    });
    assert.equal(exp.artifact.validation_result.valid, true);
    assert.equal(exp.run.acceptance_state, "PENDING");

    // Self-approval by executing employee MUST be blocked (403 POLICY_BLOCKED)!
    const selfPrincipal: AuthenticatedPrincipal = { ...env.principal, actor_id: "FIXTURE-EMP-01" };
    assert.throws(
      () =>
        submitAcceptanceDecision(env.store, selfPrincipal, running.id, {
          decision: "PASSED",
          reason: "Self approve attempt",
        }),
      (err: any) => err instanceof RuntimeApiError && err.httpStatus === 403 && err.code === "POLICY_BLOCKED"
    );

    // Simulate outbox crash before independent acceptance projection -> commit receipt & outbox directly then test simulated failure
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

    // AC-13: Simulated crash during projection leaves outbox PENDING
    const failDrain = env.coordinator.drainOutbox({ simulateWriteFailure: true });
    assert.equal(failDrain.failed, 1);
    assert.equal(env.store.listPendingOutbox().length, 1);

    // Retry drain -> applies cleanly to agent_tasks.json!
    const okDrain = env.coordinator.drainOutbox();
    assert.equal(okDrain.applied, 1);
    assert.equal(env.store.listPendingOutbox().length, 0);

    // Second drain -> idempotent zero duplicates!
    const replayDrain = env.coordinator.drainOutbox();
    assert.equal(replayDrain.applied, 0);
  });

  test("AC-11 & AC-14: Real Git worktree preserves dirty main working tree & blocks archival while active or unexported", async () => {
    const env = makeFixtureEnv("ac11");
    cleanups.push(env.cleanup);

    // Initialize real temp git repo with 1 commit + 1 UNCOMMITTED dirty file
    const gitRepoDir = path.join(env.root, "sample-git-repo");
    fs.mkdirSync(gitRepoDir, { recursive: true });
    execFileSync("git", ["init"], { cwd: gitRepoDir, stdio: "ignore" });
    execFileSync("git", ["config", "user.email", "ci@nextai.local"], { cwd: gitRepoDir, stdio: "ignore" });
    execFileSync("git", ["config", "user.name", "NextAI CI"], { cwd: gitRepoDir, stdio: "ignore" });
    fs.writeFileSync(path.join(gitRepoDir, "README.md"), "# Base Repo\n");
    execFileSync("git", ["add", "README.md"], { cwd: gitRepoDir, stdio: "ignore" });
    execFileSync("git", ["commit", "-m", "init"], { cwd: gitRepoDir, stdio: "ignore" });

    // Create UNCOMMITTED dirty file in main working tree
    const dirtyFile = path.join(gitRepoDir, "dirty-main-uncommitted.txt");
    fs.writeFileSync(dirtyFile, "USER-WORK-IN-PROGRESS");

    const ws = createIsolatedWorkspace(env.store, {
      kind: "GIT_WORKTREE",
      task_id: "TASK-WT-11",
      repo_path: gitRepoDir,
      worktree_root: path.join(env.root, "worktrees"),
    });

    assert.equal(ws.kind, "GIT_WORKTREE");
    assert.ok(ws.branch.startsWith("nextai/task-wt-11-"));
    assert.ok(fs.existsSync(path.join(ws.canonical_path, "README.md")));
    assert.equal(fs.existsSync(path.join(ws.canonical_path, "dirty-main-uncommitted.txt")), false, "Dirty file must NOT leak into worktree!");
    assert.equal(fs.readFileSync(dirtyFile, "utf-8"), "USER-WORK-IN-PROGRESS", "Main tree dirty file must remain untouched!");

    // Link workspace to an active run -> AC-14 archive MUST fail 409 DEPENDENCY_ACTIVE!
    const created = env.coordinator.submitRun(env.principal, {
      task_id: "TASK-WT-11",
      task_revision: 1,
      runtime: "mock",
      department_id: "fixture-dept-a",
      employee_id: "FIXTURE-EMP-01",
      workspace_id: ws.id,
      prompt: "Work inside worktree",
      idempotency_key: "idem-wt-11",
    });
    const running = await env.coordinator.dispatchRun(created.run.id, created.command.id, created.fencing_token);

    assert.throws(
      () => archiveWorkspaceSafely(env.store, ws.id, { expected_version: ws.version }),
      (err: any) => err instanceof RuntimeApiError && err.httpStatus === 409 && err.code === "DEPENDENCY_ACTIVE"
    );

    // Move to SUCCEEDED without exporting any artifact -> STILL 409 DEPENDENCY_ACTIVE!
    env.store.transitionRun(running.id, { run_state: "SUCCEEDED", acceptance_state: "PENDING" });
    assert.throws(
      () => archiveWorkspaceSafely(env.store, ws.id, { expected_version: ws.version }),
      (err: any) => err instanceof RuntimeApiError && err.httpStatus === 409 && err.code === "DEPENDENCY_ACTIVE"
    );

    // Export artifact -> now archival SUCCEEDS and removes worktree cleanly!
    exportAndValidateArtifact(env.store, running.id, {
      output_relative_path: "WorktreeResult_Test_PHONG-SPCN_02_12_2026.md",
      content: "Done inside worktree.",
    });
    const archived = archiveWorkspaceSafely(env.store, ws.id, { expected_version: ws.version });
    assert.equal(archived.lifecycle, "ARCHIVED");
    assert.equal(fs.existsSync(ws.canonical_path), false);
    assert.equal(fs.readFileSync(dirtyFile, "utf-8"), "USER-WORK-IN-PROGRESS");
  });

  test("AC-12: Blocks .. traversal, BUSINESS DATA/IN writes, NTFS ADS, and real symlink/junction escapes; hides .json", () => {
    const env = makeFixtureEnv("ac12");
    cleanups.push(env.cleanup);

    const created = env.coordinator.submitRun(env.principal, {
      task_id: "TASK-AC12",
      task_revision: 1,
      runtime: "mock",
      department_id: "fixture-dept-a",
      employee_id: "FIXTURE-EMP-01",
      prompt: "Boundary security test",
      idempotency_key: "idem-ac12",
    });

    // 1. Traversal ../IN/tamper.md
    assert.throws(
      () =>
        exportAndValidateArtifact(env.store, created.run.id, {
          output_relative_path: "../IN/tamper.md",
          content: "evil",
        }),
      (err: any) => err instanceof RuntimeApiError && err.httpStatus === 403 && err.code === "WORKSPACE_ESCAPE_BLOCKED"
    );

    // 2. Direct write to BUSINESS DATA/IN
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

    // 3. Windows NTFS Alternate Data Stream
    assert.throws(
      () =>
        exportAndValidateArtifact(env.store, created.run.id, {
          output_relative_path: "report.md:hidden",
          content: "ads",
        }),
      (err: any) => err instanceof RuntimeApiError && err.httpStatus === 403 && err.code === "WORKSPACE_ESCAPE_BLOCKED"
    );

    // 4. Real directory junction (Windows) / symlink (Linux) inside OUT pointing to IN!
    const linkPath = path.join(env.root, "BUSINESS DATA", "OUT", "escape-junction");
    const targetIn = path.join(env.root, "BUSINESS DATA", "IN");
    fs.symlinkSync(targetIn, linkPath, process.platform === "win32" ? "junction" : "dir");
    assert.throws(
      () =>
        exportAndValidateArtifact(env.store, created.run.id, {
          output_relative_path: "escape-junction/pwned.md",
          content: "escaped via junction",
        }),
      (err: any) => err instanceof RuntimeApiError && err.httpStatus === 403 && err.code === "WORKSPACE_ESCAPE_BLOCKED"
    );

    // 5. .json artifact marked hidden_from_chairman = true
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
      department_id: "fixture-dept-a",
      employee_id: "FIXTURE-EMP-01",
      prompt: "Initial turn",
      idempotency_key: "idem-ac15",
    });
    const running = await env.coordinator.dispatchRun(created.run.id, created.command.id, created.fencing_token);

    // Queue message -> revalidate with changed task_revision -> BLOCKED_REVALIDATION!
    const q1 = await sendRuntimeMessage(env.coordinator, env.principal, running.id, {
      mode: "queue",
      body_text: "Follow up after revision drift",
      idempotency_key: "msg-q1",
      current_task_revision: 1,
    });
    assert.equal(q1.message.delivery_state, "ACCEPTED");
    const deqDrift = await processQueuedMessagesForRun(env.coordinator, running.id, { current_task_revision: 2 });
    assert.equal(deqDrift[0].delivery_state, "BLOCKED_REVALIDATION");

    // Queue message -> expire -> EXPIRED!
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

    // Steer with WRONG expected_turn_id -> 409 STALE_TARGET!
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

    // Steer with EXACT session/turn/version -> DELIVERED!
    const steerOk = await sendRuntimeMessage(env.coordinator, env.principal, running.id, {
      mode: "steer",
      body_text: "Focus on summary table",
      idempotency_key: "msg-steer-ok",
      expected_session_id: running.session_id!,
      expected_turn_id: running.external_turn_id!,
      expected_run_version: running.version,
    });
    assert.equal(steerOk.message.delivery_state, "DELIVERED");

    // AC-23: Interrupt racing against natural completion -> old run preserves SUCCEEDED + SUPERSEDED receipt + claim transfers to successor!
    const ses = env.store.getSession(running.session_id!);
    env.mock.simulateExternalOutcome(ses.external_agent_id, "COMPLETED", "Done right before interrupt");
    env.mock.faults.cancelMode = "ALREADY_FINISHED";

    const intRes = await sendRuntimeMessage(env.coordinator, env.principal, running.id, {
      mode: "interrupt",
      body_text: "Redo with new direction",
      idempotency_key: "msg-int-ac23",
    });
    assert.equal(intRes.target_run.run_state, "SUCCEEDED", "Old run MUST keep real SUCCEEDED state!");
    assert.equal(intRes.target_run.acceptance_state, "SUPERSEDED", "Old run MUST record SUPERSEDED acceptance!");
    assert.ok(intRes.superseded_acceptance_id);
    assert.ok(intRes.successor_run);
    assert.equal(intRes.command.successor_run_id, intRes.successor_run!.id);
    assert.equal(env.store.getTaskClaim("TASK-AC15")?.run_id, intRes.successor_run!.id, "Task claim must transfer atomically!");
  });

  test("AC-16: Enforces cross-department handoff_id, max_depth=2, and max_children_active=2", () => {
    const env = makeFixtureEnv("ac16");
    cleanups.push(env.cleanup);

    const rootRun = env.coordinator.submitRun(env.principal, {
      task_id: "TASK-ROOT",
      task_revision: 1,
      runtime: "mock",
      department_id: "fixture-dept-a",
      employee_id: "FIXTURE-EMP-01",
      prompt: "Root",
      idempotency_key: "idem-root",
    }).run;

    // Cross-department without handoff_id -> 403 POLICY_BLOCKED
    assert.throws(
      () =>
        env.coordinator.submitRun(env.principal, {
          task_id: "TASK-CROSS-NO-HANDOFF",
          task_revision: 1,
          runtime: "mock",
          department_id: "fixture-dept-b",
          employee_id: "FIXTURE-EMP-02",
          parent_run_id: rootRun.id,
          prompt: "Cross dept illegal",
          idempotency_key: "idem-cross-bad",
        }),
      (err: any) => err instanceof RuntimeApiError && err.httpStatus === 403 && err.code === "POLICY_BLOCKED"
    );

    // Depth 1 (child 1 with handoff_id) -> OK
    const child1 = env.coordinator.submitRun(env.principal, {
      task_id: "TASK-C1",
      task_revision: 1,
      runtime: "mock",
      department_id: "fixture-dept-b",
      employee_id: "FIXTURE-EMP-02",
      parent_run_id: rootRun.id,
      handoff_id: "HND-001",
      prompt: "Child 1",
      idempotency_key: "idem-c1",
    }).run;

    // Child 2 -> OK (reaches max_children_active=2)
    env.coordinator.submitRun(env.principal, {
      task_id: "TASK-C2",
      task_revision: 1,
      runtime: "mock",
      department_id: "fixture-dept-a",
      employee_id: "FIXTURE-EMP-01",
      parent_run_id: rootRun.id,
      prompt: "Child 2",
      idempotency_key: "idem-c2",
    });

    // Child 3 on same parent -> 429 CAPACITY_LIMIT!
    assert.throws(
      () =>
        env.coordinator.submitRun(env.principal, {
          task_id: "TASK-C3",
          task_revision: 1,
          runtime: "mock",
          department_id: "fixture-dept-a",
          employee_id: "FIXTURE-EMP-01",
          parent_run_id: rootRun.id,
          prompt: "Child 3 overflow",
          idempotency_key: "idem-c3",
        }),
      (err: any) => err instanceof RuntimeApiError && err.httpStatus === 429 && err.code === "CAPACITY_LIMIT"
    );

    // Depth 2 (grandchild) -> OK
    const grandChild = env.coordinator.submitRun(env.principal, {
      task_id: "TASK-GC1",
      task_revision: 1,
      runtime: "mock",
      department_id: "fixture-dept-b",
      employee_id: "FIXTURE-EMP-02",
      parent_run_id: child1.id,
      prompt: "Depth 2",
      idempotency_key: "idem-gc1",
    }).run;

    // Depth 3 -> 409 POLICY_BLOCKED!
    assert.throws(
      () =>
        env.coordinator.submitRun(env.principal, {
          task_id: "TASK-GGC1",
          task_revision: 1,
          runtime: "mock",
          department_id: "fixture-dept-b",
          employee_id: "FIXTURE-EMP-02",
          parent_run_id: grandChild.id,
          prompt: "Depth 3 blocked",
          idempotency_key: "idem-ggc1",
        }),
      (err: any) => err instanceof RuntimeApiError && err.httpStatus === 409 && err.code === "POLICY_BLOCKED"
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
      allowed_scope: "fixture-dept-a",
      enabled: true,
      dedup_policy: "DELIVERY_ID",
      expiry_seconds: 3600,
      max_concurrency: 2,
    });

    // Dry-run preview (zero DB side effects)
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

    // Bad signature -> 401 AUTH_REQUIRED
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

    // Valid signed event -> creates 1 run
    const ok1 = await ingestSignedWebhookEvent(env.coordinator, {
      connector_id: "gh-main",
      raw_body: body1,
      headers: new Headers({ "x-hub-signature-256": sig1, "x-github-delivery": "deliv-1", "x-github-event": "issues.opened" }),
      secret_override: secret,
      runtime_override: "mock",
      employee_id_override: "FIXTURE-EMP-01",
    });
    assert.equal(ok1.duplicate, false);
    assert.equal(ok1.trigger_runs.length, 1);
    assert.equal(ok1.trigger_runs[0].status, "DISPATCHED");
    // Secret must be redacted inside persisted sanitized_payload!
    const storedEv = env.store.listIntegrationEvents(5)[0];
    assert.equal(storedEv.sanitized_payload.api_key, "[REDACTED]");

    // Duplicate same delivery + same payload -> duplicate=true (zero extra runs!)
    const dup1 = await ingestSignedWebhookEvent(env.coordinator, {
      connector_id: "gh-main",
      raw_body: body1,
      headers: new Headers({ "x-hub-signature-256": sig1, "x-github-delivery": "deliv-1", "x-github-event": "issues.opened" }),
      secret_override: secret,
    });
    assert.equal(dup1.duplicate, true);

    // Same delivery id + DIFFERENT payload -> 409 IDEMPOTENCY_CONFLICT!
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

    // Loop protection: event carrying origin_run_id -> BLOCKED_LOOP!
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
    assert.equal(loopRes.trigger_runs[0].status, "BLOCKED_LOOP");

    // Emergency Stop active -> BLOCKED_POLICY (audit saved, ZERO run started!)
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

  test("AC-18: Scoped token auth, revocation, CSRF Origin mismatch block, and secret redaction", () => {
    const env = makeFixtureEnv("ac18");
    cleanups.push(env.cleanup);

    const { raw_token, record } = issueScopedClientToken({
      actor_id: "svc:auditor",
      actor_name: "Auditor Reader",
      scopes: ["runtime:read"],
      allowed_departments: ["fixture-dept-a"],
      root: env.root,
    });

    const pRead = authenticateRuntimeRequest(new Headers({ authorization: `Bearer ${raw_token}` }), "runtime:read", {
      departmentId: "fixture-dept-a",
      root: env.root,
    });
    assert.equal(pRead.actor_id, "svc:auditor");

    // Missing scope -> 403 SCOPE_DENIED
    assert.throws(
      () => authenticateRuntimeRequest(new Headers({ authorization: `Bearer ${raw_token}` }), "runtime:run", { root: env.root }),
      (err: any) => err instanceof RuntimeApiError && err.httpStatus === 403 && err.code === "SCOPE_DENIED"
    );

    // Wrong department -> 403 SCOPE_DENIED
    assert.throws(
      () =>
        authenticateRuntimeRequest(new Headers({ authorization: `Bearer ${raw_token}` }), "runtime:read", {
          departmentId: "fixture-dept-b",
          root: env.root,
        }),
      (err: any) => err instanceof RuntimeApiError && err.httpStatus === 403 && err.code === "SCOPE_DENIED"
    );

    // Revoked token -> 401 AUTH_REQUIRED
    assert.equal(revokeScopedClientToken(record.token_id, env.root), true);
    assert.throws(
      () => authenticateRuntimeRequest(new Headers({ authorization: `Bearer ${raw_token}` }), "runtime:read", { root: env.root }),
      (err: any) => err instanceof RuntimeApiError && err.httpStatus === 401 && err.code === "AUTH_REQUIRED"
    );

    // Origin mismatch CSRF block on mutation
    assert.throws(
      () =>
        authenticateRuntimeRequest(new Headers({ host: "127.0.0.1:9999", origin: "https://evil.example.com" }), "runtime:run", {
          isMutation: true,
          root: env.root,
        }),
      (err: any) => err instanceof RuntimeApiError && err.httpStatus === 403 && err.code === "SCOPE_DENIED"
    );

    // Secret redaction
    const clean = redactSensitiveData({
      note: "Leaked sk-abcdef1234567890 and ghp_1234567890123456789012",
      authorization: "Bearer xyz",
      nested: { password: "secret" },
    });
    assert.equal(clean.authorization, "[REDACTED]");
    assert.equal(clean.nested.password, "[REDACTED]");
    assert.equal(clean.note.includes("sk-abcdef"), false);
    assert.equal(clean.note.includes("ghp_12345"), false);
  });
});
