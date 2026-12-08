# ADR-001: 1STUDIO-APP V4 Runtime Core Contracts (Lease vs Audit/Publish Lifecycle, Effect Ledger Idempotency, and SQLite WAL State Authority)

- **ADR ID**: ADR-001
- **Status**: ACCEPTED_FOR_IMPLEMENTATION (Pending Independent Verity Audit — AGENT_49)
- **Date**: 2026-12-08
- **Implementation Owners**: AGENT_45 (Atlas — Kernel, State DB, Lease/Fencing), AGENT_46 (Sentinel — Watchdog, CLI Probing/Adapters, Failover), AGENT_47 (Harbor — Resource Broker), AGENT_48 (Hermes — Output Publisher/Handoffs), AGENT_21 (Audit Gateway / Mission Control)
- **Independent Auditor**: AGENT_49 (Verity)
- **Supervisory Profile**: AGENT_02 (Toby) under CEO AGENT_01 (Simon)
- **Governing Sources**:
  - `COMPANY_RULES.md` (R01–R40)
  - `DOCS/ARCHITECTURE/V4_1COMPANY_INTEGRATION.md`
  - `DOCS/ARCHITECTURE/V4_RUNTIME_OWNERSHIP.md`
  - `DOCS/ARCHITECTURE/1STUDIO-APP_V4_Master_Architecture_Setup.txt` (Sections 04–10, 15–18)
  - `CONFIG/paths.json`, `CONFIG/runtime.json`, `CONFIG/cli_registry.json`, `CONFIG/resource_policies.json`

---

## 1. Context

`DOCS/ARCHITECTURE/V4_1COMPANY_INTEGRATION.md` explicitly identifies two architectural contracts that MUST be formalized in an ADR prior to implementing the V4 runtime, plus the single-host durable persistence and reconciliation boundary required for `HOST-CURRENT-WINDOWS`:

1. **Lease vs Audit/Publish Conflict**: A naive lease model requires an attempt's execution lease to remain `ACTIVE` until the task reaches `APPROVED` or `PUBLISHED`. In reality, a CLI worker (AGY, Codex, Claude) finishes execution, submits its artifact(s) (`SUBMITTED`), and exits cleanly. Releasing the execution lease upon `SUBMITTED` must **not** invalidate the submitted artifact for downstream independent Audit and Output Publishing—yet any *stale, expired, or superseded* attempt must still be strictly blocked from overwriting, submitting, mutating external systems, or publishing.
2. **Duplicate Irreversible Side Effects Across Retry/Failover**: When an attempt fails or times out during an external side-effecting operation (e.g., store upload, ads write, production deploy, webhook/billing mutation) and failover moves execution to another attempt or CLI provider (AGY → Codex → Claude), minting a fresh idempotency key or blindly retrying causes duplicate irreversible external mutations.
3. **Durable Single-Host State Authority Without Heavy Infrastructure**: `HOST-CURRENT-WINDOWS` has a strict disk constraint on `F:\` (~0.66 GB free) and zero external orchestrator daemon certified yet. The V4 Kernel must establish a single ACID source of truth on disk (`DATA/V4_RUNTIME/v4_state.db`) with transactional outbox delivery, crash/restart reconciliation, and a clean architectural seam for future multi-host scale-out (PostgreSQL + Temporal) without rewriting domain contracts.

---

## 2. Decision 1 (Contract A): Execution Lease Lifecycle vs Kernel Audit/Publish Lifecycle

We strictly separate **Worker Execution Lease** (owned by an active attempt while running a CLI process) from **Artifact Audit & Publish Authority** (owned exclusively by the Kernel, Independent Audit Gateway, and Output Publisher).

### 2.1 Monotonic Fencing & Single-Active-Lease Guarantee

- A dedicated single-row counter table `fencing_counter` generates strictly monotonically increasing integer `fencing_token` values inside SQLite `BEGIN IMMEDIATE` transactions.
- The `leases` table enforces single active ownership at the database engine level via a partial unique index:
  ```sql
  CREATE UNIQUE INDEX idx_leases_one_active_per_task
      ON leases(task_id)
      WHERE status = 'ACTIVE';
  ```
- Atomically claiming a `READY` / `QUEUED` task creates:
  1. An `attempts` row (`status = 'CLAIMED'`, `fencing_token = N`),
  2. A `leases` row (`status = 'ACTIVE'`, `fencing_token = N`, `expires_at = now + ttl`),
  3. An update to `tasks.current_fencing_token = N`, `tasks.status = 'CLAIMED'`.
- Any concurrent worker racing to claim the same task fails atomically with `TaskAlreadyClaimedError` without launching a second CLI process (satisfies B06, R06, R07).

### 2.2 Clean Lease Release on `SUBMITTED` vs Stale Attempt Fencing

| Lifecycle Phase | Owner | Active Execution Lease Required? | Required Fencing & Integrity Checks |
|---|---|---|---|
| `CLAIMED → STARTING → RUNNING` | Worker CLI Attempt `A` | **YES** (`leases.status = 'ACTIVE'` and `expires_at > now`) | `attempt.fencing_token == task.current_fencing_token`; lease PID + process start time bound. |
| `RUNNING → SUBMITTED` (`submit_artifact`) | Worker CLI Attempt `A` via Kernel | **YES** (verified atomically before release) | Active lease + matching `fencing_token`; file exists; real SHA-256 computed; `SecretScanner` passes (else `QUARANTINED`); immutable `artifacts` row created with `(version, sha256, build_binding_json, fencing_token)`. Execution lease is then **cleanly transitioned to `RELEASED`** (`released_at = now`). |
| `SUBMITTED → AUDIT → APPROVED / REJECTED` | Independent Audit Gateway (Kernel + Auditor) | **NO** (CLI process has cleanly exited) | Artifact `status = 'SUBMITTED'`; on-disk file SHA-256 **re-verified** against `artifacts.sha256`; `artifact.fencing_token == task.current_fencing_token` AND `attempt.status NOT IN ('FENCED','REVOKED','QUARANTINED')`; **`author_id != auditor_id`** enforced in Python AND SQL `CHECK(author_id != auditor_id)`; `build_binding_json` verified against expected build; hard-gate failure (`hard_gate_passed = 0`) strictly blocks `PASS` regardless of numeric score (R10, R11, E01–E03). |
| `APPROVED → PUBLISHED → HANDOFF_PENDING / COMPLETED` | Output Publisher (Kernel) | **NO** | Artifact `status = 'APPROVED'`; on-disk SHA-256 re-verified; `artifact.fencing_token == task.current_fencing_token`; `INTERNAL` scope is default; **`PUBLIC` scope requires a valid non-expired `approvals` record** (`scope = 'PUBLIC_PUBLISH'`) (R24, R26, A14, E07). |
| Zombie / Late Write / Late Submit by Old Attempt `A` after Failover to `B` | Blocked by Kernel | Rejected | `A.fencing_token < task.current_fencing_token` (or `A`'s lease is `EXPIRED`/`REVOKED`) → immediately raises `StaleFencingTokenError` and writes zero mutations (B07, D07, R07, R15). |

### 2.3 Lifecycle State Separation Diagram

```mermaid
stateDiagram-v2
    state "Execution Lease Lifecycle (Worker CLI)" as LeaseLC {
        [*] --> LEASE_ACTIVE : atomic claim (fencing_token = N)
        LEASE_ACTIVE --> LEASE_ACTIVE : heartbeat renew (expires_at extended)
        LEASE_ACTIVE --> LEASE_RELEASED : submit_artifact() succeeds cleanly
        LEASE_ACTIVE --> LEASE_EXPIRED : TTL elapsed -> Watchdog reclaim
        LEASE_ACTIVE --> LEASE_REVOKED : Process killed / Stalled / Failover / Emergency Stop
    }

    state "Kernel Artifact & Publish Lifecycle (Independent of CLI Process)" as ArtifactLC {
        [*] --> SUBMITTED : fenced submit (SHA-256 + build_binding + secret scan)
        SUBMITTED --> QUARANTINED : secret/PII leak detected
        SUBMITTED --> APPROVED : independent audit PASS (author != auditor, hard_gate=1, SHA-256 & token match)
        SUBMITTED --> REJECTED : audit FAIL -> REWORK_REQUIRED (new attempt N+1)
        APPROVED --> PUBLISHED : Output Publisher (INTERNAL or approved PUBLIC) + transactional handoff
        APPROVED --> REVOKED : upstream/security defect invalidation
        PUBLISHED --> REVOKED : post-publish defect -> marks downstream impacted
    }
```

### 2.4 Immutability & Versioning Rule (R27, E04)

- Approved or published artifacts are **immutable**. Any rework or subsequent revision inserts a new row with `version = prev_version + 1`, retaining prior artifact rows, hashes, and audit verdicts for complete provenance.

---

## 3. Decision 2 (Contract B): Stable `operation_intent_id` + Effect Ledger

Every task that may invoke an external side effect carries a **permanent, stable `operation_intent_id`** generated once at task creation (`tasks.operation_intent_id`, format `INTENT-<task_id>-<uuid12>` or caller-provided deterministic key).

### 3.1 Stability Across Retries and Multi-CLI Failover

- When Attempt 1 (e.g., AGY) crashes, times out, or fails QC and the Kernel creates Attempt 2 (Codex) or Attempt 3 (Claude), Attempt 2 and Attempt 3 **inherit the exact same `operation_intent_id`** from the `tasks` record.
- The runtime **MUST NEVER** mint a new `operation_intent_id` solely because an attempt retried or failed over to another provider.

### 3.2 Effect Ledger State Machine (`effect_ledger`)

Primary key: `operation_intent_id`. Allowed states:

| Status | Meaning | Action Gateway Behavior on Invocation |
|---|---|---|
| *(absent)* | Never attempted | Verify active lease + `fencing_token` + environment/approval policy → insert `PENDING` in short DB transaction → execute external call outside DB lock. |
| `PENDING` | In-flight or crashed before completion | If owned by another active attempt/token → reject (`DuplicateEffectError`). If previous attempt is dead/expired → transition to `UNKNOWN` and require reconciliation. |
| `SUCCEEDED` | Verified applied externally (`external_id` recorded) | **Idempotent short-circuit**: return cached `(SUCCEEDED, external_id)` immediately without calling external API again! |
| `UNKNOWN` | Timeout / connection drop / crash with ambiguous external outcome | **BLOCK blind retry** (`ReconciliationRequiredError`). Transition task to `NEEDS_RECONCILIATION` with `owner`, `reason`, `next_action`, `next_check_at`. Operator or reconciler MUST query external system and call `reconcile_effect(operation_intent_id, verified_status, external_id)`. |
| `FAILED` | Verified NOT applied externally (explicit rejection or post-reconciliation confirmation) | Safe to retry under the same `operation_intent_id` by the current fenced attempt (`FAILED → PENDING`). |

### 3.3 Action Gateway Authorization Guard (A11, A14, R24)

Before writing `PENDING` or calling any external executor:
1. `assert_fencing(task_id, attempt_id, fencing_token, require_active_lease=True)` MUST pass.
2. Emergency stop controls MUST NOT be active for the global/project/task scope.
3. Any action targeting `environment = 'production'` OR `action_type IN ('ads_write', 'store_publish', 'production_deploy', 'billing_mutation')` MUST present a valid, non-expired `approval_id` in the `approvals` table. Missing or revoked approval immediately rejects the call with `UnauthorizedActionError`.

---

## 4. Decision 3 (Contract C): Single-Host SQLite WAL State Authority, Transactional Outbox & Temporal Scale-Out Boundary

### 4.1 SQLite WAL Authority Configuration

- Default database file: `<WORKSPACE_ROOT>/DATA/V4_RUNTIME/v4_state.db` (overridable via config/parameter for isolated test runs on `C:\` scratch).
- Required connection settings on every open connection:
  - `PRAGMA journal_mode = WAL;`
  - `PRAGMA synchronous = FULL;`
  - `PRAGMA foreign_keys = ON;`
  - `PRAGMA busy_timeout = 5000;`
- All mutating operations use explicit `BEGIN IMMEDIATE` short transactions and commit/rollback cleanly. **No SQLite transaction is ever held open while a CLI subprocess, network probe, or external API call runs** (Section 10.5).
- Schema changes are strictly versioned in `schema_migrations` (`version`, `name`, `applied_at`, `checksum`) with idempotent startup migration (R38).
- **Fail-Closed DB Outage Guard (B12)**: Before every Kernel dispatch or Watchdog tick, `db.ping()` verifies read/write health. If SQLite is unavailable, locked beyond timeout, or corrupted, services emit a structured error and **halt all state-dependent actions** (zero blind execution) until connectivity is restored.

### 4.2 Transactional Outbox & Consumer Deduplication (C04, C05)

- Every state transition that triggers asynchronous downstream work writes both the domain row update AND an `outbox_events(event_id, idempotency_key UNIQUE, topic, payload_json, status='PENDING')` row inside the **exact same ACID transaction**.
- Consumers record `(consumer_id, idempotency_key)` in `processed_events` inside the consumer's transaction. Duplicate replays, crash recoveries, or out-of-order event deliveries cannot duplicate tasks, handoffs, or output publications.

### 4.3 Startup & Crash Reconciliation Protocol (B09–B11, R36)

On service boot or host restart, `Kernel.reconcile_on_startup()` executes deterministically BEFORE resuming normal dispatch:
1. Check `emergency_controls`: if active, keep dispatch halted and revoke any residual active leases/grants in scope.
2. Inspect all `ACTIVE` leases and `CLAIMED/STARTING/RUNNING` attempts:
   - Verify OS process liveness using `(pid, process_start_time)` via `psutil` to prevent PID-reuse misidentification.
   - If lease expired OR process is dead → revoke/expire lease, mark attempt `FAILED`/`TIMEOUT`, create `incident`, transition task to `READY` (within retry/budget limit) or `ESCALATED` (with `owner`, `reason`, `next_action`, `next_check_at`).
   - If process is still alive AND lease is valid → retain running state without blind restart!
3. Reclaim expired `resource_reservations` and wake newly unblocked `WAITING_RESOURCE` tasks (`READY` + `ResourceAvailable` outbox event).
4. Replay `PENDING` outbox events idempotently via consumer dedup.
5. Check `APPROVED` tasks missing handoffs and overdue `PENDING` handoffs past `ack_deadline`.

### 4.4 Explicit Boundary vs Future Temporal / PostgreSQL Scale-Out

| Capability | Phase 0–4 Single-Host Runtime (Current) | Future Multi-Host Scale-Out (Temporal + PostgreSQL) |
|---|---|---|
| State Store | SQLite 3 WAL (`DATA/V4_RUNTIME/v4_state.db`) | PostgreSQL 16+ with row-level `SELECT FOR UPDATE SKIP LOCKED` |
| Event Bus | SQLite `outbox_events` + `processed_events` polling/wake | Transactional outbox → Temporal signals / NATS / Redis Streams |
| Workflow Engine | Deterministic Python `CompanyKernel` + DAG validator | Temporal Workflows hosting identical Task/Attempt/Audit state machine |
| Worker Supervision | OS service supervisor (`ServiceSupervisor` / Windows Service) + `Watchdog` | Temporal Activity Workers across multiple hosts (Windows/Mac/Linux) |
| Unchanged Contracts | Task Contract, Monotonic Fencing Token, Lease vs Audit/Publish split, `operation_intent_id` Effect Ledger, Resource Broker ACL/Quota, Artifact SHA-256 + Build Binding, CLI Adapter Interface | **100% Preserved** — storage and transport swap behind `StateDB` / `CompanyKernel` ports without changing domain invariants |

**Trigger criteria for migrating to PostgreSQL + Temporal**: >1 physical execution host (e.g., adding a Mac iOS build runner), >25 concurrent active CLI workers, or HA failover requirement across hosts.

---

## 5. Decision 4: Real CLI Capability Probing, Workspace Isolation & Secret Hygiene

1. **Zero Invented Flags**: `cli_adapters.py` discovers `agy`, `codex`, `claude` on host `PATH`, resolves `.cmd` npm shims directly to underlying native executables (`agy.EXE`, `node.exe + codex.js`, `claude.exe`) to run with `shell=False` and prevent shell-metacharacter injection, parses observed `--version` and `--help` output, and runs a bounded read-only non-interactive smoke test.
2. **Honest Status Classification**: Probe results persist to `cli_providers` and `DATA/V4_RUNTIME/cli_probe_report.json` with exact status (`LIVE_VERIFIED`, `BLOCKED_AUTH`, `BLOCKED_QUOTA`, `FAILED`, `TIMEOUT`, `NOT_INSTALLED`). Mocked or failed probes are NEVER upgraded to `LIVE_VERIFIED`.
3. **Secret & Prompt-Injection Defense**:
   - `SecretScanner` scans untrusted intake briefs, CLI stdout/stderr logs, checkpoints, resource metadata, and submitted artifacts for API keys, Bearer/JWT tokens, PEM private keys, cookies, passwords, OTPs, and configured canary secrets.
   - Untrusted input attempting policy override/privilege escalation is quarantined (`intake_submissions.status = 'QUARANTINED'`) with an incident logged and zero changes to company policies or rules (A04, F09).
   - Failover revokes old attempt resource grants before issuing fresh scoped grants by `secret_ref` handle only—never copying raw secrets between CLI attempts (A13, R22).

---

## 6. Compliance & Traceability Matrix

| Requirement / Acceptance Group | Enforced By |
|---|---|
| R01, R02, B01–B05, B13–B14 | `watchdog.py` (LLM-independent process/progress/idle/wake-up engine) |
| R03, R04, C09 | `kernel.py` + `db.py` non-terminal task invariant (`owner`, `reason`, `next_action`, `next_check_at`) |
| R05, B09–B12, C04–C05, R36 | `db.py` (SQLite WAL + migrations + outbox + dedup) + `kernel.py` startup reconciler |
| R06, R07, B06–B08, D07, R15 | `leases` partial unique index + monotonic `fencing_token` + `assert_fencing()` |
| R08, B03–B05 | Separate `last_heartbeat_at`, `last_progress_at` (evidence-only), `external_wait_deadline`, `log_lines_seen` |
| R09–R12, D14, E01–E04 | `kernel.py` artifact SHA-256 + `build_binding_json` + `CHECK(author_id != auditor_id)` + hard-gate block |
| R13–R17 | `cli_adapters.py` real probe + workspace isolation + process-tree cancel + portable checkpoint |
| R18–R19, C01–C02, C06–C08 | `kernel.py` DAG cycle/missing validator + transactional handoff ACK + independent branch continuity |
| R21–R24, A01–A15 | `intake.py` checksum/injection guard + `resource_broker.py` catalog/exclusive/quota/expiry/ACL/secret redaction |
| R25, D12 | `effect_ledger` stable `operation_intent_id` + `UNKNOWN` reconciliation block |
| R26–R27, E07, G07 | `kernel.py` Output Publisher approval scope check + `emergency_controls` stop & revoke |

---

## 7. Rollback & Non-Destructive Guarantee

- All V4 Runtime code resides under `SYSTEM/V4_RUNTIME/`, runtime state under `DATA/V4_RUNTIME/`, and tests under `TESTS/V4_RUNTIME/`.
- Existing `CONFIG/*.json` flags (`automatic_dispatch_enabled: false`, `v4_services: NOT_IMPLEMENTED_IN_THIS_MIGRATION`), `SOURCE/NextAIStudio/`, `PROJECTS/NEXTAI-STUDIO/`, and legacy registries remain untouched until CEO AGENT_01 Simon updates `CONFIG/` following independent Verity (AGENT_49) audit.
- Rollback requires only stopping any V4 runtime process and archiving `DATA/V4_RUNTIME/v4_state.db`; zero legacy state is mutated.
