"""Acceptance & Integration Test Suite for 1STUDIO-APP V4 Runtime Platform (Phase 4–7).

Covers Section 16 Acceptance Criteria:
- C03..C09: Handoff contract & SHA-256 gate, outbox replay recovery, duplicate/reordered
  event dedup, corrupted input defect after ACK, unawakened consumer watchdog, targeted
  upstream artifact revocation, and SLA overdue reporting.
- D01..D14: Multi-CLI failover router (start fail, transient retry, quota circuit breaker,
  missing output Rework Pack, audit fail rotation, redacted checkpoint without old secrets,
  live old process kill + fencing, all-3-ineligible BLOCKED, budget/attempt exhaustion,
  non-resume fresh checkpoint, shared resource blocker no-rotation, UNKNOWN effect
  reconciliation block, classification filtering, author != auditor).
- E01..E09: Hard-gate non-overrideable, manifest/SHA-256 rejection, stale build binding
  rejection, immutable v1/v2 lineage, canonical refs, FINAL_REPORT with real evidence,
  INTERNAL vs PUBLIC approval scope, secret quarantine, missing/invalid reference verdicts.
- F01..F09: Repo distillation provenance, unverified candidate not mandatory, RCA ->
  regression test blocking recurrence, maturity tiers, deprecated exclusion, ACL/classification
  filtering, benchmark+audit+approval skill upgrade, rollback, governance mutation block.
- G01..G08: Live Web/CLI state parity, Web shutdown independence, unmanaged CLI rejection,
  shortages/critical path/failover visibility, online backup & restore drill, DB outage 503,
  Emergency Stop API, and MEASURED/ESTIMATED/UNKNOWN cost ledger.
"""

from __future__ import annotations

import json
import shutil
import subprocess
import sys
import tempfile
import unittest
import urllib.error
import urllib.request
from datetime import datetime, timedelta, timezone
from pathlib import Path
from typing import Any, Dict, List

VAN_HANH_ROOT = Path(__file__).resolve().parents[2]
if str(VAN_HANH_ROOT) not in sys.path:
    sys.path.insert(0, str(VAN_HANH_ROOT))

from SYSTEM.V4_RUNTIME.audit_gateway import AuditCriterion, IndependentAuditGateway
from SYSTEM.V4_RUNTIME.cli_adapters import CLIProcessAdapter, get_process_start_time, terminate_process_tree
from SYSTEM.V4_RUNTIME.db import StateDB, utc_after, utc_now
from SYSTEM.V4_RUNTIME.failover_router import FailoverRouter, RoutingPolicy
from SYSTEM.V4_RUNTIME.handoff_engine import HandoffContractError, HandoffEngine
from SYSTEM.V4_RUNTIME.kernel import (
    ArtifactIntegrityError,
    CompanyKernel,
    EmergencyStopActiveError,
    HardGateViolationError,
    ReconciliationRequiredError,
    SecretLeakError,
    SelfApprovalError,
    StaleFencingTokenError,
    UnauthorizedPublishError,
)
from SYSTEM.V4_RUNTIME.learning_loop import (
    FailureIntelligenceEngine,
    GovernanceViolationError,
    KnowledgeValidationError,
    RegressionGateError,
)
from SYSTEM.V4_RUNTIME.mission_control import (
    MissionControlServer,
    backup_state_db,
    build_mission_control_snapshot,
    record_cost_entry,
    restore_and_verify_backup,
)
from SYSTEM.V4_RUNTIME.publisher import OutputPublisher, PublishGateError
from SYSTEM.V4_RUNTIME.resource_broker import ResourceBroker, SecretScanner

SCRATCH_BASE = Path(tempfile.gettempdir()) / "nextai_v4_runtime_test_phase4_to_7"


class V4RuntimePhase4To7Tests(unittest.TestCase):
    def setUp(self) -> None:
        SCRATCH_BASE.mkdir(parents=True, exist_ok=True)
        self.tmp_dir = Path(tempfile.mkdtemp(prefix="v4_p47_", dir=str(SCRATCH_BASE)))
        self.db_path = self.tmp_dir / "v4_state.db"
        self.scanner = SecretScanner()
        self.db = StateDB(self.db_path)
        self.broker = ResourceBroker(self.db, scanner=self.scanner)
        self.kernel = CompanyKernel(self.db, scanner=self.scanner, broker=self.broker)
        self.handoffs = HandoffEngine(self.db, self.kernel)
        self.audit = IndependentAuditGateway(self.db, self.kernel, scanner=self.scanner)
        self.learning = FailureIntelligenceEngine(self.db, scanner=self.scanner)
        self.adapter = CLIProcessAdapter(scanner=self.scanner)
        self.router = FailoverRouter(
            self.db, self.kernel, self.broker, adapter=self.adapter, learning_loop=self.learning, scanner=self.scanner
        )
        self.publisher = OutputPublisher(self.db, self.kernel, scanner=self.scanner)
        self.servers: List[MissionControlServer] = []
        self.child_procs: List[subprocess.Popen[Any]] = []
        self._seed_providers()

    def tearDown(self) -> None:
        for srv in self.servers:
            try:
                srv.stop()
            except Exception:
                pass
        for p in self.child_procs:
            try:
                if p.poll() is None:
                    terminate_process_tree(p.pid, grace_seconds=0.5)
                p.wait(timeout=3.0)
            except Exception:
                pass
        self.db.close_all()
        shutil.rmtree(self.tmp_dir, ignore_errors=True)

    def _seed_providers(self, claude_open: bool = False) -> None:
        now = utc_now()
        with self.db.transaction() as conn:
            for pid, smoke, cb, caps in (
                ("AGY", "LIVE_VERIFIED", "CLOSED", ["noninteractive_print", "structured_json_output", "session_resume"]),
                ("CODEX", "LIVE_VERIFIED", "CLOSED", ["noninteractive_exec", "structured_jsonl_output"]),
                (
                    "CLAUDE",
                    "BLOCKED_AUTH" if claude_open else "LIVE_VERIFIED",
                    "OPEN" if claude_open else "CLOSED",
                    ["noninteractive_print", "structured_json_output", "session_resume"],
                ),
            ):
                conn.execute(
                    """
                    INSERT OR REPLACE INTO cli_providers (
                        provider_id, binary_path, version, auth_status, smoke_status,
                        smoke_latency_ms, supported_flags_json, capabilities_json,
                        circuit_breaker_state, failure_count, last_probed_at, raw_probe_summary_json
                    ) VALUES (?, ?, '1.0', 'AUTHENTICATED', ?, 100, '[]', ?, ?, 0, ?, '{}')
                    """,
                    (pid, f"/bin/{pid.lower()}", smoke, json.dumps(caps), cb, now),
                )

    def _mk_task(
        self,
        task_id: str,
        project_id: str = "PRJ-P47",
        owner: str = "AGENT_12",
        status: str = "READY",
        classification: str = "internal",
        max_attempts: int = 3,
        budget_limit: float = 100.0,
        deadline: str | None = None,
    ) -> Dict[str, Any]:
        if self.db.query_one("SELECT 1 FROM projects WHERE project_id = ?", (project_id,)) is None:
            self.kernel.create_project(f"Project {project_id}", "V4 Phase 4-7 Test", "AGENT_01", 500.0, project_id=project_id)
        return self.kernel.create_task(
            project_id=project_id,
            task_id=task_id,
            department="12_ANDROID_DEVELOPMENT",
            owner=owner,
            objective=f"Deliver {task_id}",
            input_version="v1",
            output_contract={"required": ["deliverable"]},
            acceptance_version="acc-v1",
            budget_limit=budget_limit,
            deadline=deadline or utc_after(86400),
            status=status,
            reason="Test init",
            next_action="claim_and_execute",
            next_check_at=utc_after(60),
            classification=classification,
            max_attempts=max_attempts,
        )

    def _produce_approved_artifact(
        self, task_id: str, kind: str = "report", content: str = "Clean verified deliverable", build_id: str = "b1"
    ) -> Dict[str, Any]:
        claim = self.kernel.claim_task(task_id, "AGY", "AGENT_12", str(self.tmp_dir / f"ws_{task_id}"))
        f = self.tmp_dir / f"{task_id}_{kind}_{claim['fencing_token']}.txt"
        f.write_text(content, encoding="utf-8")
        art = self.kernel.submit_artifact(
            task_id, claim["attempt_id"], claim["fencing_token"], kind, f, {"build_id": build_id}, "AGENT_12"
        )
        res = self.audit.evaluate_artifact(
            art["artifact_id"],
            auditor_id="AGENT_49",
            auditor_run_id=f"AUD-{claim['attempt_id']}",
            criteria=[AuditCriterion("tests_pass", True, hard_gate=True, evidence_ref="EV-1")],
            expected_build_binding={"build_id": build_id},
            score=95.0,
        )
        self.assertEqual(res.status, "PASS")
        return self.db.query_one("SELECT * FROM artifacts WHERE artifact_id = ?", (art["artifact_id"],)) or {}

    # ==================================================================
    # SECTION C: HANDOFF ENGINE (C03..C09)
    # ==================================================================

    def test_C03_worker_done_missing_artifact_blocks_dependency_release(self) -> None:
        self._mk_task("T-C03-UP")
        self._mk_task("T-C03-DN")
        self.kernel.add_dependencies([("T-C03-DN", "T-C03-UP", "report")])
        claim = self.kernel.claim_task("T-C03-UP", "AGY", "AGENT_12", str(self.tmp_dir))
        # Worker exited without submitting artifact -> trying to deliver missing artifact fails!
        with self.assertRaises(HandoffContractError):
            self.handoffs.deliver_handoff("T-C03-UP", "T-C03-DN", "ART-MISSING")
        self.assertEqual(self.kernel.resolve_ready_tasks(), [])
        self.assertEqual(self.kernel.get_task("T-C03-DN")["status"], "WAITING_DEPENDENCIES")
        self.assertIsNotNone(claim["attempt_id"])

    def test_C04_approved_crash_before_delivery_recovered_by_outbox_replay(self) -> None:
        self._mk_task("T-C04-UP")
        self._mk_task("T-C04-DN")
        self.kernel.add_dependencies([("T-C04-DN", "T-C04-UP", "report")])
        art = self._produce_approved_artifact("T-C04-UP", kind="report")
        # Crash happens RIGHT AFTER approval before handoff delivery: handoffs table is empty, outbox has ArtifactApproved!
        self.assertEqual(self.db.query_one("SELECT COUNT(*) AS c FROM handoffs")["c"], 0)
        # Re-open DB simulating restart and replay outbox!
        rep = self.handoffs.replay_outbox_handoffs()
        self.assertGreaterEqual(rep["processed"], 1)
        self.assertEqual(self.db.query_one("SELECT COUNT(*) AS c FROM handoffs")["c"], 1)
        ho = self.db.query_one("SELECT * FROM handoffs")
        self.assertEqual(ho["artifact_id"], art["artifact_id"])

    def test_C05_duplicate_or_reordered_events_no_duplicate_handoff_or_publish(self) -> None:
        self._mk_task("T-C05-UP")
        self._mk_task("T-C05-DN")
        self.kernel.add_dependencies([("T-C05-DN", "T-C05-UP", "report")])
        art = self._produce_approved_artifact("T-C05-UP")
        r1 = self.handoffs.deliver_handoff("T-C05-UP", "T-C05-DN", art["artifact_id"])
        r2 = self.handoffs.deliver_handoff("T-C05-UP", "T-C05-DN", art["artifact_id"])
        self.assertTrue(r1["created"])
        self.assertFalse(r2["created"])
        self.assertTrue(r2["deduplicated"])
        # Replay outbox twice
        self.handoffs.replay_outbox_handoffs(consumer_id="c5")
        with self.db.transaction() as conn:
            conn.execute("UPDATE outbox_events SET status = 'PENDING'")
        r_dup = self.handoffs.replay_outbox_handoffs(consumer_id="c5")
        self.assertEqual(r_dup["processed"], 0)
        self.assertEqual(self.db.query_one("SELECT COUNT(*) AS c FROM handoffs")["c"], 1)

    def test_C06_handoff_acked_with_corrupted_input_triggers_rework_not_execution(self) -> None:
        self._mk_task("T-C06-UP")
        self._mk_task("T-C06-DN")
        self.kernel.add_dependencies([("T-C06-DN", "T-C06-UP", "report")])
        art = self._produce_approved_artifact("T-C06-UP")
        pub = self.kernel.publish_artifact(art["artifact_id"], "AGENT_48")
        ho_id = pub["handoff_ids"][0]

        # Corrupt artifact file on disk before consumer runs!
        Path(art["file_path"]).write_text("CORRUPTED BYTES", encoding="utf-8")
        val = self.handoffs.ack_and_validate_input(ho_id, consumer_id="AGENT_21")
        self.assertFalse(val["valid"])
        self.assertEqual(val["status"], "REJECTED")
        self.assertEqual(self.kernel.get_task("T-C06-DN")["status"], "REWORK_REQUIRED")
        inc = self.db.query_one("SELECT * FROM incidents WHERE category = 'HANDOFF_INPUT_DEFECT'")
        self.assertIsNotNone(inc)

    def test_C07_unawakened_consumer_cli_triggered_by_handoff_watchdog(self) -> None:
        self._mk_task("T-C07-UP")
        self._mk_task("T-C07-DN")
        self.kernel.add_dependencies([("T-C07-DN", "T-C07-UP", "report")])
        art = self._produce_approved_artifact("T-C07-UP")
        pub = self.kernel.publish_artifact(art["artifact_id"], "AGENT_48")
        ho_id = pub["handoff_ids"][0]
        self.handoffs.ack_and_validate_input(ho_id, "AGENT_21")

        # Consumer is READY and INPUT_VALIDATED but has not started -> Handoff Watchdog wakes it!
        woken: List[str] = []
        res = self.handoffs.run_handoff_watchdog(wake_consumer_fn=lambda t, h: woken.append(t["task_id"]))
        self.assertEqual(woken, ["T-C07-DN"])
        self.assertEqual(res["woken_consumers"], ["T-C07-DN"])

    def test_C08_upstream_artifact_revoked_marks_only_impacted_downstream(self) -> None:
        self._mk_task("T-C08-UP")
        self._mk_task("T-C08-IMPACTED")
        self._mk_task("T-C08-UNRELATED")
        self.kernel.add_dependencies([("T-C08-IMPACTED", "T-C08-UP", "report")])
        art = self._produce_approved_artifact("T-C08-UP")
        self.kernel.publish_artifact(art["artifact_id"], "AGENT_48")

        rev = self.handoffs.revoke_upstream_artifact(art["artifact_id"], "Critical defect found", "AGENT_49")
        self.assertEqual(rev["impacted_tasks"], ["T-C08-IMPACTED"])
        self.assertEqual(self.kernel.get_task("T-C08-IMPACTED")["status"], "BLOCKED")
        self.assertEqual(self.kernel.get_task("T-C08-UNRELATED")["status"], "READY")

    def test_C09_overdue_waiting_task_carries_owner_reason_next_action_and_incident(self) -> None:
        past_dl = (datetime.now(timezone.utc) - timedelta(hours=1)).strftime("%Y-%m-%dT%H:%M:%S.%fZ")
        t = self._mk_task("T-C09-LATE", owner="AGENT_12", deadline=past_dl)
        self.assertTrue(t["owner"] and t["reason"] and t["next_action"] and t["next_check_at"])
        res = self.handoffs.run_handoff_watchdog()
        self.assertIn("T-C09-LATE", res["overdue_tasks"])
        inc = self.db.query_one("SELECT * FROM incidents WHERE category = 'SLA_OVERDUE' AND task_id = 'T-C09-LATE'")
        self.assertIsNotNone(inc)
        self.assertEqual(inc["owner"], "AGENT_12")

    # ==================================================================
    # SECTION D: MULTI-CLI FAILOVER / REWORK (D01..D14)
    # ==================================================================

    def test_D01_agy_start_failure_routes_to_codex(self) -> None:
        self._mk_task("T-D01")
        c1 = self.kernel.claim_task("T-D01", "AGY", "AGENT_12", str(self.tmp_dir / "w1"))
        cls = self.router.classify_failure(start_failed=True)
        res = self.router.handle_failure_and_failover(
            "T-D01", c1["attempt_id"], cls, checkpoint_root=self.tmp_dir / "CP", workspace_root=self.tmp_dir / "WS"
        )
        self.assertEqual(res["action"], "FAILED_OVER")
        self.assertEqual(res["to_provider"], "CODEX")
        self.assertEqual(res["operation_intent_id"], c1["operation_intent_id"])

    def test_D02_agy_transient_exit_bounded_retry_within_budget(self) -> None:
        self._mk_task("T-D02", max_attempts=3)
        c1 = self.kernel.claim_task("T-D02", "AGY", "AGENT_12", str(self.tmp_dir / "w1"))
        cls = self.router.classify_failure(exit_code=137, error_text="transient network blip")
        r1 = self.router.handle_failure_and_failover(
            "T-D02", c1["attempt_id"], cls, checkpoint_root=self.tmp_dir / "CP", workspace_root=self.tmp_dir / "WS"
        )
        self.assertEqual(r1["action"], "RETRIED_SAME_PROVIDER")
        self.assertEqual(r1["to_provider"], "AGY")
        # Second transient exit exceeds max_same_provider_transient_retries=1 -> rotates to CODEX!
        r2 = self.router.handle_failure_and_failover(
            "T-D02", r1["to_attempt_id"], cls, checkpoint_root=self.tmp_dir / "CP", workspace_root=self.tmp_dir / "WS"
        )
        self.assertEqual(r2["action"], "FAILED_OVER")
        self.assertEqual(r2["to_provider"], "CODEX")

    def test_D03_agy_quota_opens_circuit_breaker_and_fails_over(self) -> None:
        self._mk_task("T-D03")
        c1 = self.kernel.claim_task("T-D03", "AGY", "AGENT_12", str(self.tmp_dir / "w1"))
        cls = self.router.classify_failure(exit_code=1, error_text="429 insufficient_quota rate limit exceeded")
        res = self.router.handle_failure_and_failover(
            "T-D03", c1["attempt_id"], cls, checkpoint_root=self.tmp_dir / "CP", workspace_root=self.tmp_dir / "WS"
        )
        self.assertEqual(res["to_provider"], "CODEX")
        agy_row = self.db.query_one("SELECT circuit_breaker_state FROM cli_providers WHERE provider_id = 'AGY'")
        self.assertEqual(agy_row["circuit_breaker_state"], "OPEN")

    def test_D04_agy_missing_output_qc_fail_creates_rework_pack_calls_codex(self) -> None:
        self._mk_task("T-D04")
        c1 = self.kernel.claim_task("T-D04", "AGY", "AGENT_12", str(self.tmp_dir / "w1"))
        cls = self.router.classify_failure(missing_output=True)
        res = self.router.handle_failure_and_failover(
            "T-D04",
            c1["attempt_id"],
            cls,
            findings=[{"code": "MISSING_OUTPUT", "detail": "Required artifact not produced"}],
            checkpoint_root=self.tmp_dir / "CP",
            workspace_root=self.tmp_dir / "WS",
        )
        self.assertEqual(res["to_provider"], "CODEX")
        self.assertTrue((Path(res["rework_pack_path"]) / "AUDIT_FINDINGS.json").is_file())
        self.assertTrue((Path(res["rework_pack_path"]) / "TASK_CONTRACT.json").is_file())

    def test_D05_codex_audit_fail_routes_to_eligible_claude_within_budget(self) -> None:
        self._mk_task("T-D05", max_attempts=3)
        c1 = self.kernel.claim_task("T-D05", "CODEX", "AGENT_12", str(self.tmp_dir / "w1"))
        # Mark AGY circuit breaker OPEN so CLAUDE is next eligible provider
        with self.db.transaction() as conn:
            conn.execute("UPDATE cli_providers SET circuit_breaker_state = 'OPEN' WHERE provider_id = 'AGY'")
        cls = self.router.classify_failure(audit_failed=True)
        res = self.router.handle_failure_and_failover(
            "T-D05", c1["attempt_id"], cls, findings=[{"criterion": "layout_overlap"}],
            checkpoint_root=self.tmp_dir / "CP", workspace_root=self.tmp_dir / "WS"
        )
        self.assertEqual(res["to_provider"], "CLAUDE")

    def test_D06_alternate_cli_gets_redacted_rework_pack_no_old_raw_secrets(self) -> None:
        canary = "sk-proj-OldAttemptRawSecret9988776655443322"
        self._mk_task("T-D06")
        c1 = self.kernel.claim_task("T-D06", "AGY", "AGENT_12", str(self.tmp_dir / "w1"))
        cls = self.router.classify_failure(audit_failed=True)
        res = self.router.handle_failure_and_failover(
            "T-D06",
            c1["attempt_id"],
            cls,
            findings=[{"detail": f"Test failed with token {canary}"}],
            rework_instructions=f"Do not leak {canary}",
            checkpoint_root=self.tmp_dir / "CP",
            workspace_root=self.tmp_dir / "WS",
        )
        pack_dir = Path(res["rework_pack_path"])
        for f in pack_dir.rglob("*"):
            if f.is_file():
                txt = f.read_text(encoding="utf-8")
                self.assertNotIn(canary, txt)
        self.assertIn("[REDACTED:", (pack_dir / "AUDIT_FINDINGS.json").read_text(encoding="utf-8"))

    def test_D07_live_old_process_after_cancel_killed_and_fenced_from_publish(self) -> None:
        self._mk_task("T-D07")
        proc = subprocess.Popen([sys.executable, "-B", "-c", "import time; time.sleep(30)"])
        self.child_procs.append(proc)
        c1 = self.kernel.claim_task("T-D07", "AGY", "AGENT_12", str(self.tmp_dir / "w1"), owner_pid=proc.pid, process_start_time=get_process_start_time(proc.pid))
        cls = self.router.classify_failure(audit_failed=True)
        res = self.router.handle_failure_and_failover(
            "T-D07", c1["attempt_id"], cls, checkpoint_root=self.tmp_dir / "CP", workspace_root=self.tmp_dir / "WS"
        )
        proc.wait(timeout=5)
        self.assertIsNotNone(proc.poll())  # Old OS process terminated!
        self.assertGreater(res["fencing_token"], c1["fencing_token"])
        # Old attempt strictly blocked from writing/submitting!
        stale_f = self.tmp_dir / "zombie.txt"
        stale_f.write_text("zombie output", encoding="utf-8")
        with self.assertRaises(StaleFencingTokenError):
            self.kernel.submit_artifact("T-D07", c1["attempt_id"], c1["fencing_token"], "report", stale_f, {}, "AGENT_12")

    def test_D08_all_three_clis_ineligible_transitions_blocked_never_fakes_success(self) -> None:
        self._mk_task("T-D08")
        c1 = self.kernel.claim_task("T-D08", "AGY", "AGENT_12", str(self.tmp_dir / "w1"))
        cls = self.router.classify_failure(start_failed=True)
        res = self.router.handle_failure_and_failover(
            "T-D08",
            c1["attempt_id"],
            cls,
            required_capabilities=["ios_xcode_signed_build"],  # NONE of AGY/CODEX/CLAUDE has this!
            checkpoint_root=self.tmp_dir / "CP",
            workspace_root=self.tmp_dir / "WS",
        )
        self.assertEqual(res["action"], "BLOCKED_NO_ELIGIBLE_PROVIDER")
        self.assertEqual(self.kernel.get_task("T-D08")["status"], "BLOCKED")

    def test_D09_exhausted_attempts_or_budget_stops_and_escalates_with_owner(self) -> None:
        self._mk_task("T-D09", max_attempts=1, budget_limit=10.0)
        c1 = self.kernel.claim_task("T-D09", "AGY", "AGENT_12", str(self.tmp_dir / "w1"))
        cls = self.router.classify_failure(audit_failed=True)
        res = self.router.handle_failure_and_failover(
            "T-D09", c1["attempt_id"], cls, checkpoint_root=self.tmp_dir / "CP", workspace_root=self.tmp_dir / "WS"
        )
        self.assertEqual(res["action"], "ESCALATED")
        t = self.kernel.get_task("T-D09")
        self.assertEqual(t["status"], "ESCALATED")
        self.assertTrue(t["owner"] and t["next_action"] and t["next_check_at"])

    def test_D10_provider_without_resume_launches_fresh_attempt_from_checkpoint(self) -> None:
        self._mk_task("T-D10")
        c1 = self.kernel.claim_task("T-D10", "AGY", "AGENT_12", str(self.tmp_dir / "w1"))
        cls = self.router.classify_failure(missing_output=True)
        res = self.router.handle_failure_and_failover(
            "T-D10", c1["attempt_id"], cls, checkpoint_root=self.tmp_dir / "CP", workspace_root=self.tmp_dir / "WS"
        )
        self.assertEqual(res["to_provider"], "CODEX")
        strat = json.loads((Path(res["rework_pack_path"]) / "RESUME_STRATEGY.json").read_text(encoding="utf-8"))
        self.assertEqual(strat["strategy"], "fresh_attempt_from_portable_checkpoint")
        self.assertFalse(strat["target_provider_supports_resume"])

    def test_D11_shared_resource_permission_blocker_waits_without_rotating_cli(self) -> None:
        self._mk_task("T-D11")
        c1 = self.kernel.claim_task("T-D11", "AGY", "AGENT_12", str(self.tmp_dir / "w1"))
        cls = self.router.classify_failure(shared_resource_blocker=True, error_text="Missing Firebase permission")
        res = self.router.handle_failure_and_failover(
            "T-D11", c1["attempt_id"], cls, checkpoint_root=self.tmp_dir / "CP", workspace_root=self.tmp_dir / "WS"
        )
        self.assertEqual(res["action"], "WAITING_SHARED_BLOCKER")
        self.assertFalse(res["rotated"])
        self.assertEqual(self.kernel.get_task("T-D11")["status"], "WAITING_AUTHORIZATION")
        # Confirmed ZERO second attempt created!
        self.assertEqual(self.db.query_one("SELECT COUNT(*) AS c FROM attempts WHERE task_id = 'T-D11'")["c"], 1)

    def test_D12_external_timeout_unknown_blocks_failover_retry_until_reconciled(self) -> None:
        t = self._mk_task("T-D12")
        c1 = self.kernel.claim_task("T-D12", "AGY", "AGENT_12", str(self.tmp_dir / "w1"))
        with self.assertRaises(ReconciliationRequiredError):
            self.kernel.execute_external_action(
                "T-D12", c1["attempt_id"], c1["fencing_token"], "webhook", "development", {"k": 1},
                lambda i, p: (_ for _ in ()).throw(TimeoutError("network timeout"))
            )
        cls = self.router.classify_failure(external_timeout_unknown=True)
        res = self.router.handle_failure_and_failover(
            "T-D12", c1["attempt_id"], cls, checkpoint_root=self.tmp_dir / "CP", workspace_root=self.tmp_dir / "WS"
        )
        self.assertEqual(res["action"], "NEEDS_RECONCILIATION")
        self.assertEqual(res["operation_intent_id"], t["operation_intent_id"])

    def test_D13_router_filters_providers_disallowed_for_data_classification(self) -> None:
        t = self._mk_task("T-D13", classification="confidential")
        # Default RoutingPolicy allows confidential ONLY on AGY, NOT CODEX/CLAUDE!
        self.assertEqual(self.router.select_provider(t), "AGY")
        self.assertIsNone(self.router.select_provider(t, excluded_providers=["AGY"]))

    def test_D14_author_cannot_self_audit_own_artifact(self) -> None:
        self._mk_task("T-D14")
        c = self.kernel.claim_task("T-D14", "AGY", "AGENT_12", str(self.tmp_dir))
        f = self.tmp_dir / "out.txt"
        f.write_text("my artifact", encoding="utf-8")
        art = self.kernel.submit_artifact("T-D14", c["attempt_id"], c["fencing_token"], "report", f, {}, "AGENT_12")
        with self.assertRaises(SelfApprovalError):
            self.audit.evaluate_artifact(art["artifact_id"], auditor_id="AGENT_12", auditor_run_id="AUD-1", criteria=[])
        with self.assertRaises(SelfApprovalError):
            self.audit.evaluate_artifact(art["artifact_id"], auditor_id="AGENT_49", auditor_run_id=c["attempt_id"], criteria=[])

    # ==================================================================
    # SECTION E: AUDIT GATEWAY & OUTPUT PUBLISHER (E01..E09)
    # ==================================================================

    def test_E01_hard_gate_fail_with_high_score_cannot_approve_or_publish(self) -> None:
        self._mk_task("T-E01")
        c = self.kernel.claim_task("T-E01", "AGY", "AGENT_12", str(self.tmp_dir))
        f = self.tmp_dir / "e01.txt"
        f.write_text("good copy but crash bug", encoding="utf-8")
        art = self.kernel.submit_artifact("T-E01", c["attempt_id"], c["fencing_token"], "build", f, {"b": 1}, "AGENT_12")

        with self.assertRaises(HardGateViolationError):
            self.audit.evaluate_artifact(
                art["artifact_id"], "AGENT_49", "AUD-E01-BAD",
                criteria=[AuditCriterion("no_crash", False, hard_gate=True)], score=99.5, override_status="PASS"
            )
        ev = self.audit.evaluate_artifact(
            art["artifact_id"], "AGENT_49", "AUD-E01",
            criteria=[AuditCriterion("no_crash", False, hard_gate=True)], score=98.0
        )
        self.assertEqual(ev.status, "FAIL")
        self.assertFalse(ev.hard_gate_passed)
        with self.assertRaises(PublishGateError):
            self.publisher.publish_final_package("PRJ-P47", "v1.0", [art["artifact_id"]], self.tmp_dir / "OUT")

    def test_E02_bad_manifest_version_or_sha256_rejected(self) -> None:
        self._mk_task("T-E02")
        c = self.kernel.claim_task("T-E02", "AGY", "AGENT_12", str(self.tmp_dir))
        f = self.tmp_dir / "e02.txt"
        f.write_text("original", encoding="utf-8")
        art = self.kernel.submit_artifact("T-E02", c["attempt_id"], c["fencing_token"], "build", f, {}, "AGENT_12")
        with self.assertRaises(ArtifactIntegrityError):
            self.audit.evaluate_artifact(art["artifact_id"], "AGENT_49", "AUD-1", criteria=[], expected_version=99)
        f.write_text("tampered!", encoding="utf-8")
        with self.assertRaises(ArtifactIntegrityError):
            self.audit.evaluate_artifact(art["artifact_id"], "AGENT_49", "AUD-2", criteria=[])

    def test_E03_stale_build_report_rejected_by_version_binding(self) -> None:
        self._mk_task("T-E03")
        c = self.kernel.claim_task("T-E03", "AGY", "AGENT_12", str(self.tmp_dir))
        f = self.tmp_dir / "e03.txt"
        f.write_text("test report for old commit", encoding="utf-8")
        art = self.kernel.submit_artifact("T-E03", c["attempt_id"], c["fencing_token"], "test_report", f, {"commit": "OLD111"}, "AGENT_12")
        with self.assertRaises(ArtifactIntegrityError):
            self.audit.evaluate_artifact(
                art["artifact_id"], "AGENT_49", "AUD-E03", criteria=[], expected_build_binding={"commit": "NEW222"}
            )

    def test_E04_approved_v1_preserved_traceable_when_v2_produced(self) -> None:
        self._mk_task("T-E04")
        v1 = self._produce_approved_artifact("T-E04", kind="build", content="v1 content", build_id="b1")
        # Create revision v2 -> transition task back to READY for v2 rework
        self.kernel.transition_task("T-E04", "READY", "Create v2 revision", "claim_and_execute", utc_after(60))
        v2 = self._produce_approved_artifact("T-E04", kind="build", content="v2 updated", build_id="b2")
        hist = self.audit.get_artifact_history("T-E04", "build")
        self.assertEqual([h["version"] for h in hist], [1, 2])
        self.assertEqual(hist[0]["artifact_id"], v1["artifact_id"])
        self.assertEqual(hist[1]["artifact_id"], v2["artifact_id"])
        self.assertNotEqual(hist[0]["sha256"], hist[1]["sha256"])

    def test_E05_E06_E07_E09_publisher_canonical_bundle_report_and_scope_gate(self) -> None:
        self._mk_task("T-E05")
        art = self._produce_approved_artifact("T-E05", kind="release_pkg", content="Canonical app deliverable")
        record_cost_entry(self.db, "T-E05", art["attempt_id"], "AGY", 0.042, measurement_status="MEASURED", input_tokens=500, output_tokens=120)

        # E07: PUBLIC publish blocked without explicit approval
        with self.assertRaises(UnauthorizedPublishError):
            self.publisher.publish_final_package("PRJ-P47", "v1.0", [art["artifact_id"]], self.tmp_dir / "OUT_PUB", approval_scope="PUBLIC")

        # E05/E06/E09: INTERNAL publish succeeds with canonical refs, KPI actuals, cost ledger, and readable bundle
        pub = self.publisher.publish_final_package(
            project_id="PRJ-P47",
            release_version="v1.0-internal",
            artifact_ids=[art["artifact_id"]],
            output_root=self.tmp_dir / "OUT_INT",
            approval_scope="INTERNAL",
            kpi_records=[{"kpi": "audit_pass", "target": 1, "actual": 1, "evidence": art["artifact_id"]}],
            known_issues=["CLAUDE CLI key 401 on host"],
        )
        manifest = json.loads(Path(pub["manifest_path"]).read_text(encoding="utf-8"))
        report = json.loads(Path(pub["final_report_json"]).read_text(encoding="utf-8"))
        self.assertEqual(manifest["canonical_artifacts"][0]["department_ref"], manifest["canonical_artifacts"][0]["company_ref"])
        self.assertEqual(report["cost_ledger"]["measured_entries"], 1)
        self.assertEqual(len(report["kpi_actuals"]), 1)
        self.assertTrue((Path(pub["bundle_dir"]) / manifest["canonical_artifacts"][0]["canonical_file"]).is_file())
        self.assertTrue(Path(pub["final_report_md"]).is_file())

    def test_E08_and_missing_invalid_reference_verdicts(self) -> None:
        # Missing reference -> NOT_EVALUATED; Invalid JSON reference -> INVALID_REFERENCE (never PASS!)
        self._mk_task("T-REF1")
        c1 = self.kernel.claim_task("T-REF1", "AGY", "AGENT_12", str(self.tmp_dir))
        f1 = self.tmp_dir / "r1.txt"
        f1.write_text("clean", encoding="utf-8")
        a1 = self.kernel.submit_artifact("T-REF1", c1["attempt_id"], c1["fencing_token"], "report", f1, {}, "AGENT_12")
        ev1 = self.audit.evaluate_artifact(a1["artifact_id"], "AGENT_49", "AUD-R1", criteria=[], require_reference=True, reference_path=self.tmp_dir / "missing.json")
        self.assertEqual(ev1.status, "NOT_EVALUATED")

        self._mk_task("T-REF2")
        c2 = self.kernel.claim_task("T-REF2", "AGY", "AGENT_12", str(self.tmp_dir))
        f2 = self.tmp_dir / "r2.txt"
        f2.write_text("clean", encoding="utf-8")
        bad_ref = self.tmp_dir / "bad_ref.json"
        bad_ref.write_text("{corrupt json", encoding="utf-8")
        a2 = self.kernel.submit_artifact("T-REF2", c2["attempt_id"], c2["fencing_token"], "report", f2, {}, "AGENT_12")
        ev2 = self.audit.evaluate_artifact(a2["artifact_id"], "AGENT_49", "AUD-R2", criteria=[], require_reference=True, reference_path=bad_ref)
        self.assertEqual(ev2.status, "INVALID_REFERENCE")

        # E08: Secret injected into file AFTER submit -> audit quarantines!
        self._mk_task("T-E08")
        c3 = self.kernel.claim_task("T-E08", "AGY", "AGENT_12", str(self.tmp_dir))
        f3 = self.tmp_dir / "clean_then_secret.txt"
        f3.write_text("clean initially", encoding="utf-8")
        a3 = self.kernel.submit_artifact("T-E08", c3["attempt_id"], c3["fencing_token"], "report", f3, {}, "AGENT_12")
        # Rewrite with secret AND update stored sha to specifically test audit scanner independently
        f3.write_text("leaked key: AIzaSyDummySecretKey1234567890ABCD", encoding="utf-8")
        import hashlib
        new_sha = hashlib.sha256(f3.read_bytes()).hexdigest()
        with self.db.transaction() as conn:
            conn.execute("UPDATE artifacts SET sha256 = ? WHERE artifact_id = ?", (new_sha, a3["artifact_id"]))
        with self.assertRaises(SecretLeakError):
            self.audit.evaluate_artifact(a3["artifact_id"], "AGENT_49", "AUD-E08", criteria=[])
        self.assertEqual(self.db.query_one("SELECT status FROM artifacts WHERE artifact_id = ?", (a3["artifact_id"],))["status"], "QUARANTINED")

    # ==================================================================
    # SECTION F: FAILURE INTELLIGENCE / KNOWLEDGE / GOVERNANCE (F01..F09)
    # ==================================================================

    def test_F01_to_F06_knowledge_distillation_maturity_regression_deprecation_acl(self) -> None:
        # F01: Repo distillation with URL, commit, SPDX license, evidence
        src = self.learning.distill_repository(
            repo_url="https://github.com/example/sample-lib",
            version_commit="abc123def",
            license_spdx="MIT",
            evidence={"tests_passed": True},
            classification="internal",
            acl_scope="PRJ-A",
        )
        self.assertEqual(src["validation_status"], "VALIDATED")
        with self.assertRaises(KnowledgeValidationError):
            self.learning.distill_repository("", "abc", "MIT", {})

        # F02 & F04: Observation / Hypothesis NOT enforced as mandatory rules
        obs = self.learning.record_error_experience("FP-001", "Observed crash", maturity="OBSERVATION", scope_project="PRJ-A")
        hyp = self.learning.record_error_experience("FP-002", "Suspected OOM", maturity="HYPOTHESIS", scope_project="PRJ-A")
        self.assertEqual(obs["maturity"], "OBSERVATION")
        self.assertEqual(hyp["maturity"], "HYPOTHESIS")
        ctx_before = self.learning.load_context_for_task("PRJ-A")
        self.assertEqual(len(ctx_before["mandatory_rules"]), 0)

        # F03: Promote to VALIDATED_LESSON with regression test -> blocks recurrence!
        val = self.learning.promote_to_validated_lesson(obs["knowledge_id"], "Always check null", "test_null_guard")
        self.assertEqual(val["maturity"], "VALIDATED_LESSON")
        with self.assertRaises(RegressionGateError):
            self.learning.run_regression_gate("PRJ-A", test_executor=lambda fp, ref: False)
        self.assertTrue(self.learning.run_regression_gate("PRJ-A", test_executor=lambda fp, ref: True)["passed"])

        # F06: ACL & classification isolation (PRJ-B cannot read PRJ-A's internal lesson/source!)
        self.learning.record_error_experience(
            "FP-CONF", "Confidential RCA", maturity="VALIDATED_LESSON",
            prevention_rule="Secret guard", regression_test_ref="test_sec",
            scope_project="PRJ-A", classification="confidential"
        )
        ctx_b = self.learning.load_context_for_task("PRJ-B", allowed_classifications=("public", "internal"))
        self.assertEqual(len(ctx_b["mandatory_rules"]), 0)
        self.assertEqual(len(ctx_b["validated_sources"]), 0)
        ctx_a_internal = self.learning.load_context_for_task("PRJ-A", allowed_classifications=("public", "internal"))
        self.assertEqual([r["fingerprint"] for r in ctx_a_internal["mandatory_rules"]], ["FP-001"])

        # F05: Deprecated lesson excluded from default context loader
        self.learning.deprecate_lesson(obs["knowledge_id"])
        ctx_after_dep = self.learning.load_context_for_task("PRJ-A")
        self.assertEqual(len(ctx_after_dep["mandatory_rules"]), 0)

    def test_F07_F08_F09_skill_upgrade_rollback_and_governance_block(self) -> None:
        # F07: Unapproved upgrade stays BENCHMARKED (not ACTIVE); approved+audited becomes ACTIVE
        u1 = self.learning.propose_and_activate_skill_upgrade(
            "android_qa", "v1 content", benchmark_score=91.0, benchmark_passed=True, author_id="AGENT_12", auditor_id="AGENT_49"
        )
        self.assertEqual(u1["status"], "BENCHMARKED")

        apr = self.kernel.grant_approval("SKILL_UPGRADE", "android_qa", approved_by="CHAIRMAN")
        u2 = self.learning.propose_and_activate_skill_upgrade(
            "android_qa", "v2 improved", benchmark_score=95.0, benchmark_passed=True,
            author_id="AGENT_12", auditor_id="AGENT_49", approval_id=apr["approval_id"]
        )
        self.assertEqual(u2["status"], "ACTIVE")
        u3 = self.learning.propose_and_activate_skill_upgrade(
            "android_qa", "v3 regressed", benchmark_score=92.0, benchmark_passed=True,
            author_id="AGENT_12", auditor_id="AGENT_49", approval_id=apr["approval_id"]
        )
        self.assertEqual(u3["status"], "ACTIVE")

        # F08: Rollback v3 -> v2 cleanly
        rb = self.learning.rollback_skill_upgrade("android_qa", target_version=2)
        self.assertEqual(rb["version"], 2)
        self.assertEqual(rb["status"], "ACTIVE")

        # F09: Agents blocked from mutating budget/rules/acceptance/approval policy
        for pol in ("budget", "company_rules", "acceptance_criteria", "approval_policy"):
            with self.assertRaises(GovernanceViolationError):
                self.learning.enforce_governance_mutation("ANDROID_DEV_AGENT", pol)
        self.assertTrue(self.learning.enforce_governance_mutation("CHAIRMAN", "budget"))

    # ==================================================================
    # SECTION G: MISSION CONTROL / BACKUP-RESTORE / COST (G01..G08)
    # ==================================================================

    def test_G01_to_G08_mission_control_api_parity_shutdown_backup_estop_and_cost(self) -> None:
        self._mk_task("T-G1")
        self._mk_task("T-G2")
        self.kernel.add_dependencies([("T-G2", "T-G1", "report")])
        c1 = self.kernel.claim_task("T-G1", "AGY", "AGENT_12", str(self.tmp_dir))
        record_cost_entry(self.db, "T-G1", c1["attempt_id"], "AGY", 0.05, measurement_status="MEASURED", input_tokens=100, output_tokens=50)
        record_cost_entry(self.db, "T-G1", c1["attempt_id"], "AGY", 0.01, measurement_status="ESTIMATED")
        record_cost_entry(self.db, "T-G1", c1["attempt_id"], "AGY", 0.0, measurement_status="UNKNOWN")

        srv = MissionControlServer(db=self.db, kernel=self.kernel, broker=self.broker, port=0)
        self.servers.append(srv)
        host, port = srv.start()
        base = f"http://{host}:{port}"
        opener = urllib.request.build_opener(urllib.request.ProxyHandler({}))

        # G01 & G04 & G08: Web HTML + API /api/snapshot match live SQLite DB exactly!
        with opener.open(f"{base}/") as resp:
            self.assertEqual(resp.status, 200)
            html = resp.read().decode("utf-8")
            self.assertIn("1STUDIO-APP V4", html)

        with opener.open(f"{base}/api/snapshot") as resp:
            self.assertEqual(resp.status, 200)
            web_snap = json.loads(resp.read().decode("utf-8"))
        cli_snap = build_mission_control_snapshot(self.db)
        self.assertEqual(web_snap["critical_path"], ["T-G1", "T-G2"])
        self.assertEqual(web_snap["summary"]["tasks_total"], cli_snap["summary"]["tasks_total"])
        self.assertEqual(web_snap["summary"]["cost_summary"]["measured_count"], 1)
        self.assertEqual(web_snap["summary"]["cost_summary"]["estimated_count"], 1)
        self.assertEqual(web_snap["summary"]["cost_summary"]["unknown_count"], 1)

        # G03: Manual unmanaged CLI rejected with HTTP 403
        req_unmanaged = urllib.request.Request(
            f"{base}/api/commands",
            data=json.dumps({"command": "unmanaged_claim", "role": "UNMANAGED", "actor": "rogue"}).encode("utf-8"),
            headers={"Content-Type": "application/json"},
            method="POST",
        )
        with self.assertRaises(urllib.error.HTTPError) as ctx:
            opener.open(req_unmanaged)
        self.assertEqual(ctx.exception.code, 403)
        ctx.exception.close()

        # G07: Emergency Stop via Mission Control API requires valid server-side Bearer token (DEFECT-03)
        req_unauth_estop = urllib.request.Request(
            f"{base}/api/commands",
            data=json.dumps({"command": "emergency_stop", "role": "CHAIRMAN", "scope": "GLOBAL", "reason": "Spoof"}).encode("utf-8"),
            headers={"Content-Type": "application/json"},
            method="POST",
        )
        with self.assertRaises(urllib.error.HTTPError) as ctx_unauth:
            opener.open(req_unauth_estop)
        self.assertEqual(ctx_unauth.exception.code, 401)
        ctx_unauth.exception.close()

        req_estop = urllib.request.Request(
            f"{base}/api/commands",
            data=json.dumps({"command": "emergency_stop", "scope": "GLOBAL", "reason": "Drill"}).encode("utf-8"),
            headers={
                "Content-Type": "application/json",
                "Authorization": f"Bearer {srv.default_chairman_token}",
            },
            method="POST",
        )
        with opener.open(req_estop) as resp:
            estop_body = json.loads(resp.read().decode("utf-8"))
            self.assertTrue(estop_body["ok"])
            self.assertEqual(len(estop_body["result"]["revoked_leases"]), 1)
        with self.assertRaises(EmergencyStopActiveError):
            self.kernel.claim_task("T-G1", "CODEX", "AGENT_12", str(self.tmp_dir))

        # G06: Health endpoint detects DB outage honestly (HTTP 503)
        self.db.set_outage(True, "Host DB unavailable")
        with self.assertRaises(urllib.error.HTTPError) as ctx_h:
            opener.open(f"{base}/api/health")
        self.assertEqual(ctx_h.exception.code, 503)
        ctx_h.exception.close()
        self.db.set_outage(False)

        # G05: Online SQLite backup + isolated restore verification
        bak_path = self.tmp_dir / "backups" / "v4_backup.db"
        backup_state_db(self.db, bak_path)
        restored = restore_and_verify_backup(bak_path, self.tmp_dir / "restored" / "v4_restored.db")
        self.assertTrue(restored["ok"])
        self.assertEqual(restored["tasks_count"], 2)

        # G02: Stopping Mission Control Web server leaves DB state & workflow intact!
        srv.stop()
        self.assertEqual(self.kernel.get_task("T-G2")["status"], "WAITING_DEPENDENCIES")


if __name__ == "__main__":
    unittest.main(verbosity=2)
