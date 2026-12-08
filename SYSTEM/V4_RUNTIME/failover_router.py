"""Multi-CLI Failover Router, Failure Classifier & Portable Rework Pack Generator (D01–D14).

Implements V4 Master Section 09.3–09.7 & ADR-001 (AGENT_46 Sentinel):
- Classifies failures cleanly: provider start/ACK, transient exit, quota/auth
  circuit breaker, missing output, audit FAIL, shared resource/permission blocker
  (D11 — waits instead of pointless provider rotation), external UNKNOWN timeout
  (D12 — reconciles before retry), capability/classification mismatch (D08, D13).
- Builds strictly redacted Portable Rework Packs with context, audit findings,
  remaining budget, Failure Intelligence rules, and fresh-attempt strategy when
  native resume is unsupported (D06, D10).
- Cancels & fences old attempts, rotates resource grants by secret_ref only,
  preserves stable operation_intent_id across failover, and logs failover_events.
"""

from __future__ import annotations

import json
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any, Callable, Dict, List, Optional, Sequence, Set, Tuple

from .cli_adapters import CLIProcessAdapter, ProcessHandle, terminate_process_tree
from .db import StateDB, V4RuntimeError, new_id, utc_after, utc_now
from .kernel import CompanyKernel
from .learning_loop import FailureIntelligenceEngine
from .resource_broker import ResourceBroker, SecretScanner


class FailoverError(V4RuntimeError):
    """Base error for failover routing."""


@dataclass
class RoutingPolicy:
    preferred_order: Tuple[str, ...] = ("AGY", "CODEX", "CLAUDE")
    max_same_provider_transient_retries: int = 1
    provider_classifications: Dict[str, Set[str]] = field(
        default_factory=lambda: {
            "AGY": {"public", "internal", "confidential"},
            "CODEX": {"public", "internal"},
            "CLAUDE": {"public", "internal"},
        }
    )


@dataclass(frozen=True)
class FailureClassification:
    failure_class: str
    retry_same_provider: bool
    open_circuit_breaker: bool
    rotate_provider: bool
    wait_shared_blocker: bool
    needs_reconciliation: bool
    reason: str


class FailoverRouter:
    """Routes task retries and multi-CLI failovers safely across AGY, CODEX, and CLAUDE."""

    def __init__(
        self,
        db: StateDB,
        kernel: CompanyKernel,
        broker: ResourceBroker,
        adapter: Optional[CLIProcessAdapter] = None,
        learning_loop: Optional[FailureIntelligenceEngine] = None,
        scanner: Optional[SecretScanner] = None,
        policy: Optional[RoutingPolicy] = None,
    ):
        self.db = db
        self.kernel = kernel
        self.broker = broker
        self.scanner = scanner or SecretScanner()
        self.adapter = adapter or CLIProcessAdapter(scanner=self.scanner)
        self.learning = learning_loop or FailureIntelligenceEngine(db, scanner=self.scanner)
        self.policy = policy or RoutingPolicy()

    def classify_failure(
        self,
        exit_code: Optional[int] = None,
        error_text: str = "",
        missing_output: bool = False,
        audit_failed: bool = False,
        start_failed: bool = False,
        shared_resource_blocker: bool = False,
        external_timeout_unknown: bool = False,
    ) -> FailureClassification:
        """Deterministically classify attempt failure mode."""
        low = (error_text or "").lower()
        if external_timeout_unknown:
            return FailureClassification(
                failure_class="EXTERNAL_TIMEOUT_UNKNOWN",
                retry_same_provider=False,
                open_circuit_breaker=False,
                rotate_provider=False,
                wait_shared_blocker=False,
                needs_reconciliation=True,
                reason="External side effect timed out with UNKNOWN outcome — reconcile before retry",
            )
        if shared_resource_blocker or any(
            k in low for k in ("waiting_resource", "waiting_authorization", "missing firebase permission", "device unavailable", "shared permission")
        ):
            return FailureClassification(
                failure_class="SHARED_RESOURCE_OR_PERMISSION",
                retry_same_provider=False,
                open_circuit_breaker=False,
                rotate_provider=False,
                wait_shared_blocker=True,
                needs_reconciliation=False,
                reason="Shared resource/permission missing across all providers — waiting instead of rotating CLI",
            )
        if any(k in low for k in ("quota", "rate limit", "429", "invalid api key", "401", "unauthenticated", "blocked_auth", "blocked_quota")):
            return FailureClassification(
                failure_class="PROVIDER_QUOTA_OR_AUTH",
                retry_same_provider=False,
                open_circuit_breaker=True,
                rotate_provider=True,
                wait_shared_blocker=False,
                needs_reconciliation=False,
                reason="Provider quota/auth failure — opening circuit breaker and failing over",
            )
        if start_failed:
            return FailureClassification(
                failure_class="PROVIDER_START_FAILURE",
                retry_same_provider=False,
                open_circuit_breaker=False,
                rotate_provider=True,
                wait_shared_blocker=False,
                needs_reconciliation=False,
                reason="Provider failed to start or ACK task — routing to alternate provider",
            )
        if missing_output:
            return FailureClassification(
                failure_class="MISSING_OR_INVALID_OUTPUT",
                retry_same_provider=False,
                open_circuit_breaker=False,
                rotate_provider=True,
                wait_shared_blocker=False,
                needs_reconciliation=False,
                reason="QC FAIL: missing or invalid output artifact — rotating with Rework Pack",
            )
        if audit_failed:
            return FailureClassification(
                failure_class="AUDIT_FAILURE",
                retry_same_provider=False,
                open_circuit_breaker=False,
                rotate_provider=True,
                wait_shared_blocker=False,
                needs_reconciliation=False,
                reason="Independent Audit FAIL — rotating to alternate eligible provider with findings",
            )
        return FailureClassification(
            failure_class="TRANSIENT_EXIT",
            retry_same_provider=True,
            open_circuit_breaker=False,
            rotate_provider=True,
            wait_shared_blocker=False,
            needs_reconciliation=False,
            reason=f"Transient process failure (exit_code={exit_code}) — bounded retry/failover",
        )

    def select_provider(
        self,
        task: Dict[str, Any],
        excluded_providers: Optional[Sequence[str]] = None,
        required_capabilities: Optional[Sequence[str]] = None,
        preferred_provider: Optional[str] = None,
    ) -> Optional[str]:
        """Select the highest-priority eligible CLI provider obeying health, circuit breaker, capabilities, and classification (D08, D13)."""
        allowed_cli = [str(p).upper() for p in json.loads(task["allowed_cli_json"] or '["AGY","CODEX","CLAUDE"]')]
        excluded = {str(p).upper() for p in (excluded_providers or [])}
        req_caps = set(required_capabilities or [])
        task_cls = str(task.get("classification", "internal")).lower()

        provider_rows = {
            str(r["provider_id"]).upper(): r
            for r in self.db.query_all("SELECT * FROM cli_providers")
        }

        order: List[str] = []
        if preferred_provider:
            order.append(preferred_provider.upper())
        for p in self.policy.preferred_order:
            if p.upper() not in order:
                order.append(p.upper())
        for p in allowed_cli:
            if p not in order:
                order.append(p)

        for pid in order:
            if pid not in allowed_cli or pid in excluded:
                continue
            # Data classification policy gate (D13)
            allowed_cls = self.policy.provider_classifications.get(pid, {"public", "internal"})
            if task_cls not in allowed_cls:
                continue

            prow = provider_rows.get(pid)
            if prow is not None:
                if prow["circuit_breaker_state"] == "OPEN":
                    continue
                if prow["smoke_status"] in ("BLOCKED_AUTH", "BLOCKED_QUOTA", "NOT_INSTALLED"):
                    continue
                caps = set(json.loads(prow["capabilities_json"] or "[]"))
                if req_caps and not req_caps.issubset(caps):
                    continue
            elif req_caps:
                # Provider not probed/registered so cannot prove required capability (D08)
                continue
            return pid
        return None

    def build_portable_rework_pack(
        self,
        task_id: str,
        failed_attempt_id: str,
        checkpoint_root: str | Path,
        failure_class: str,
        findings: Sequence[Dict[str, Any]],
        rework_instructions: str = "",
        candidate_patch_ref: Optional[str] = None,
        target_provider_supports_resume: bool = False,
    ) -> Path:
        """Create a strictly redacted portable Rework Pack for cross-CLI handoff (D06, D10)."""
        task = self.kernel.get_task(task_id)
        attempt = self.db.query_one("SELECT * FROM attempts WHERE attempt_id = ?", (failed_attempt_id,))
        verified_arts = self.db.query_all(
            "SELECT artifact_id, kind, version, sha256, status FROM artifacts WHERE task_id = ? AND status IN ('APPROVED','PUBLISHED')",
            (task_id,),
        )
        failed_arts = self.db.query_all(
            "SELECT artifact_id, kind, version, sha256, status FROM artifacts WHERE task_id = ? AND status IN ('REJECTED','QUARANTINED')",
            (task_id,),
        )
        knowledge_ctx = self.learning.load_context_for_task(
            str(task["project_id"]),
            allowed_classifications=("public", str(task.get("classification", "internal"))),
        )

        cp_dir = (Path(checkpoint_root) / task_id / failed_attempt_id).resolve()
        cp_dir.mkdir(parents=True, exist_ok=True)

        remaining_budget = max(0.0, float(task["budget_limit"]) - float(task["budget_spent"]))
        resume_strategy = (
            "native_session_resume"
            if target_provider_supports_resume
            else "fresh_attempt_from_portable_checkpoint"
        )

        files_payload: Dict[str, Any] = {
            "TASK_CONTRACT.json": {
                "task_id": task_id,
                "project_id": task["project_id"],
                "objective": task["objective"],
                "input_version": task["input_version"],
                "output_contract": json.loads(task["output_contract_json"]),
                "acceptance_version": task["acceptance_version"],
                "operation_intent_id": task["operation_intent_id"],
                "classification": task["classification"],
            },
            "CURRENT_STATE.json": {
                "failed_attempt_id": failed_attempt_id,
                "failed_provider": attempt["provider_id"] if attempt else "UNKNOWN",
                "failure_class": failure_class,
                "previous_progress_evidence_ref": attempt["progress_evidence_ref"] if attempt else None,
                "saved_at": utc_now(),
            },
            "CANDIDATE_PATCH_REF.json": {"candidate_patch_ref": candidate_patch_ref, "auto_merge_allowed": False},
            "VERIFIED_ARTIFACTS.json": verified_arts,
            "FAILED_ARTIFACTS_INDEX.json": failed_arts,
            "AUDIT_FINDINGS.json": list(findings),
            "RELEVANT_KNOWLEDGE_REFS.json": knowledge_ctx["mandatory_rules"],
            "REMAINING_BUDGET.json": {
                "budget_limit": float(task["budget_limit"]),
                "budget_spent": float(task["budget_spent"]),
                "remaining_budget": remaining_budget,
            },
            "RESUME_STRATEGY.json": {
                "strategy": resume_strategy,
                "target_provider_supports_resume": target_provider_supports_resume,
                "raw_secrets_transferred": False,
            },
        }

        for fname, obj in files_payload.items():
            redacted = self.scanner.redact_obj(obj)
            (cp_dir / fname).write_text(json.dumps(redacted, indent=2, sort_keys=True), encoding="utf-8")

        instr = rework_instructions or (
            f"# Rework Instructions for {task_id}\n\n"
            f"- Failure class: {failure_class}\n"
            f"- Findings count: {len(findings)}\n"
            f"- Resume strategy: {resume_strategy}\n"
            f"- Preserve operation_intent_id: {task['operation_intent_id']}\n"
        )
        (cp_dir / "REWORK_INSTRUCTIONS.md").write_text(self.scanner.redact_text(instr), encoding="utf-8")
        (cp_dir / "CHECKPOINT_INDEX.json").write_text(
            json.dumps({"task_id": task_id, "failed_attempt_id": failed_attempt_id, "files": sorted(files_payload.keys())}, indent=2),
            encoding="utf-8",
        )
        with self.db.transaction() as conn:
            conn.execute("UPDATE attempts SET checkpoint_path = ? WHERE attempt_id = ?", (str(cp_dir), failed_attempt_id))
        return cp_dir

    def handle_failure_and_failover(
        self,
        task_id: str,
        failed_attempt_id: str,
        classification: FailureClassification,
        findings: Sequence[Dict[str, Any]] = (),
        checkpoint_root: str | Path = ".",
        workspace_root: str | Path = ".",
        required_capabilities: Optional[Sequence[str]] = None,
        old_handle: Optional[ProcessHandle] = None,
        dispatch_fn: Optional[Callable[[Dict[str, Any], Dict[str, Any], str, Path, Path], Any]] = None,
        rework_instructions: str = "",
    ) -> Dict[str, Any]:
        """Fence old attempt, preserve operation_intent_id, build Rework Pack, and route to next eligible CLI."""
        self.db.ping()
        now = utc_now()
        task = self.kernel.get_task(task_id)
        old_attempt = self.db.query_one("SELECT * FROM attempts WHERE attempt_id = ?", (failed_attempt_id,))
        if old_attempt is None:
            raise FailoverError(f"Failed attempt not found: {failed_attempt_id}")
        old_provider = str(old_attempt["provider_id"]).upper()

        # 1. Cancel live old process tree & fence old lease immediately (D07, R15)
        if old_handle is not None:
            self.adapter.cancel(old_handle)
        elif old_attempt.get("pid"):
            terminate_process_tree(int(old_attempt["pid"]), grace_seconds=0.5)

        # Open circuit breaker if provider hit quota/auth failure (D03)
        if classification.open_circuit_breaker:
            with self.db.transaction() as conn:
                conn.execute(
                    """
                    UPDATE cli_providers
                    SET circuit_breaker_state = 'OPEN', failure_count = failure_count + 1,
                        last_error = ?, last_probed_at = ?
                    WHERE provider_id = ?
                    """,
                    (classification.reason, now, old_provider),
                )

        # 2. Check UNKNOWN external effect ledger BEFORE allowing any retry (D12, ADR-001 Contract B)
        eff = self.db.query_one(
            "SELECT * FROM effect_ledger WHERE operation_intent_id = ?", (task["operation_intent_id"],)
        )
        if classification.needs_reconciliation or (eff is not None and eff["status"] == "UNKNOWN"):
            self.kernel.revoke_attempt_lease(
                task_id, failed_attempt_id, classification.reason, error_class=classification.failure_class, requeue_if_allowed=False
            )
            self.kernel.transition_task(
                task_id,
                "NEEDS_RECONCILIATION",
                reason=f"External intent {task['operation_intent_id']} is UNKNOWN; reconcile before retry",
                next_action="reconcile_external_effect_state",
                next_check_at=utc_after(120),
            )
            return {"action": "NEEDS_RECONCILIATION", "task_id": task_id, "operation_intent_id": task["operation_intent_id"]}

        # 3. Shared resource / permission blocker: DO NOT fruitlessly rotate providers (D11, R17)
        if classification.wait_shared_blocker:
            self.kernel.revoke_attempt_lease(
                task_id, failed_attempt_id, classification.reason, error_class=classification.failure_class, requeue_if_allowed=False
            )
            self.kernel.transition_task(
                task_id,
                "WAITING_AUTHORIZATION",
                reason=classification.reason,
                next_action="resolve_shared_resource_or_permission",
                next_check_at=utc_after(120),
            )
            return {"action": "WAITING_SHARED_BLOCKER", "task_id": task_id, "rotated": False}

        # 4. Enforce shared attempt limit & task budget ledger (D09, R16)
        attempts_all = self.db.query_all("SELECT * FROM attempts WHERE task_id = ? ORDER BY started_at ASC", (task_id,))
        budget_left = float(task["budget_limit"]) - float(task["budget_spent"])
        if len(attempts_all) >= int(task["max_attempts"]) or budget_left <= 0:
            self.kernel.revoke_attempt_lease(
                task_id, failed_attempt_id, "Exhausted attempts or budget", error_class=classification.failure_class, requeue_if_allowed=False
            )
            final_state = "WAITING_BUDGET" if budget_left <= 0 else "ESCALATED"
            self.kernel.transition_task(
                task_id,
                final_state,
                reason=f"Stopped failover: attempts={len(attempts_all)}/{task['max_attempts']}, budget_left={budget_left:.2f}",
                next_action="escalate_to_cto_or_chairman",
                next_check_at=utc_after(300),
            )
            return {
                "action": final_state,
                "task_id": task_id,
                "attempts_used": len(attempts_all),
                "budget_left": budget_left,
            }

        # 5. Revoke old lease (putting task back to READY) before selecting next provider
        self.kernel.revoke_attempt_lease(
            task_id,
            failed_attempt_id,
            f"Fenced after {classification.failure_class}: {classification.reason}",
            error_class=classification.failure_class,
            requeue_if_allowed=True,
        )

        # Determine whether bounded transient same-provider retry is permitted (D02)
        same_provider_count = sum(1 for a in attempts_all if str(a["provider_id"]).upper() == old_provider)
        preferred_next: Optional[str] = None
        excluded: List[str] = []
        if classification.retry_same_provider and same_provider_count <= self.policy.max_same_provider_transient_retries:
            preferred_next = old_provider
        else:
            excluded.append(old_provider)

        next_provider = self.select_provider(
            task,
            excluded_providers=excluded,
            required_capabilities=required_capabilities,
            preferred_provider=preferred_next,
        )

        # Build Portable Rework Pack BEFORE starting next attempt (D06, D10)
        next_prow = (
            self.db.query_one("SELECT capabilities_json FROM cli_providers WHERE provider_id = ?", (next_provider,))
            if next_provider
            else None
        )
        supports_resume = (
            "session_resume" in json.loads(next_prow["capabilities_json"] or "[]")
            if next_prow
            else False
        )
        rework_pack_dir = self.build_portable_rework_pack(
            task_id=task_id,
            failed_attempt_id=failed_attempt_id,
            checkpoint_root=checkpoint_root,
            failure_class=classification.failure_class,
            findings=findings,
            rework_instructions=rework_instructions,
            target_provider_supports_resume=(supports_resume and next_provider == old_provider),
        )

        # 6. No eligible provider -> BLOCKED/ESCALATED, NEVER fake success (D08)
        if next_provider is None:
            self.kernel.transition_task(
                task_id,
                "BLOCKED",
                reason=f"No eligible CLI provider available for {task_id} (classification={task['classification']}, caps={required_capabilities})",
                next_action="escalate_no_eligible_provider",
                next_check_at=utc_after(300),
            )
            with self.db.transaction() as conn:
                conn.execute(
                    """
                    INSERT INTO failover_events (
                        failover_id, task_id, from_attempt_id, to_attempt_id, from_provider, to_provider,
                        failure_class, reason, rework_pack_path, operation_intent_id, created_at
                    ) VALUES (?, ?, ?, NULL, ?, NULL, ?, ?, ?, ?, ?)
                    """,
                    (
                        new_id("FO"),
                        task_id,
                        failed_attempt_id,
                        old_provider,
                        classification.failure_class,
                        "No eligible provider",
                        str(rework_pack_dir),
                        task["operation_intent_id"],
                        now,
                    ),
                )
            return {
                "action": "BLOCKED_NO_ELIGIBLE_PROVIDER",
                "task_id": task_id,
                "rework_pack_path": str(rework_pack_dir),
            }

        # 7. Claim fresh attempt with higher monotonic fencing token, rotate grants, prepare isolated workspace
        ws_preview = str((Path(workspace_root) / str(task["project_id"]) / task_id / "PENDING").resolve())
        new_claim = self.kernel.claim_task(
            task_id=task_id,
            provider_id=next_provider,
            profile_id=str(task["owner"]),
            workspace_path=ws_preview,
        )
        new_attempt_id = new_claim["attempt_id"]
        new_token = new_claim["fencing_token"]

        grant_rot = self.broker.rotate_grants_on_failover(
            task_id=task_id,
            old_attempt_id=failed_attempt_id,
            new_attempt_id=new_attempt_id,
            new_fencing_token=new_token,
        )
        new_ws = self.adapter.prepare(
            workspace_root=workspace_root,
            project_id=str(task["project_id"]),
            task_id=task_id,
            attempt_id=new_attempt_id,
            task_context={
                "task_id": task_id,
                "objective": task["objective"],
                "rework_pack_path": str(rework_pack_dir),
                "operation_intent_id": task["operation_intent_id"],
                "previous_failure_class": classification.failure_class,
            },
            input_manifest={"rework_pack_dir": str(rework_pack_dir)},
            grant_refs=grant_rot["new_grants"],
        )
        with self.db.transaction() as conn:
            conn.execute("UPDATE attempts SET workspace_path = ? WHERE attempt_id = ?", (str(new_ws), new_attempt_id))
            conn.execute(
                """
                INSERT INTO failover_events (
                    failover_id, task_id, from_attempt_id, to_attempt_id, from_provider, to_provider,
                    failure_class, reason, rework_pack_path, operation_intent_id, created_at
                ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                """,
                (
                    new_id("FO"),
                    task_id,
                    failed_attempt_id,
                    new_attempt_id,
                    old_provider,
                    next_provider,
                    classification.failure_class,
                    classification.reason,
                    str(rework_pack_dir),
                    task["operation_intent_id"],
                    now,
                ),
            )

        dispatch_res = None
        if dispatch_fn is not None:
            dispatch_res = dispatch_fn(task, new_claim, next_provider, new_ws, rework_pack_dir)

        return {
            "action": "FAILED_OVER" if next_provider != old_provider else "RETRIED_SAME_PROVIDER",
            "task_id": task_id,
            "from_attempt_id": failed_attempt_id,
            "to_attempt_id": new_attempt_id,
            "from_provider": old_provider,
            "to_provider": next_provider,
            "fencing_token": new_token,
            "operation_intent_id": new_claim["operation_intent_id"],
            "rework_pack_path": str(rework_pack_dir),
            "workspace_path": str(new_ws),
            "grant_rotation": grant_rot,
            "dispatch_result": dispatch_res,
        }
