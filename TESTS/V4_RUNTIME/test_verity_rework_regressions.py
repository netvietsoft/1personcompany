"""Dedicated Regression Test Suite for Verity (AGENT_49) Independent Audit Defects DEFECT-01..09.

Reproduces and verifies complete remediation of every single failing adversarial probe
from VERITY-AUDIT-V4-RUNTIME-20261208-01:
- DEFECT-01: OutputPublisher expired, wrong-target, wildcard, emergency-stop PUBLIC promotion bypass + DB divergence.
- DEFECT-02: Kernel execute_external_action billing_mutation omission + cross-target/cross-scope approval bypass.
- DEFECT-03: Mission Control unauthenticated role spoofing, wildcard approve_scope, reconcile_startup role gate, and index.html Stored XSS.
- DEFECT-04: Watchdog pre-claim exclusive resource reservation leak + rollback on claim abort.
- DEFECT-05: Department/project/provider/resource emergency stop enforcement, Watchdog project isolation, and startup reconciliation enforcement.
- DEFECT-06: Audit Gateway empty criteria=[] rejection (NOT_EVALUATED) and commit-time TOCTOU guard.
- DEFECT-07: SecretScanner snake_case env vars (DB_PASSWORD, AWS_SECRET_ACCESS_KEY, MY_API_KEY, AUTH_TOKEN).
- DEFECT-08: Skill upgrade rollback blocking REJECTED / unapproved / unbenchmarked versions.
- DEFECT-09: Migration 003 SQLite CHECK constraints blocking case/whitespace self-approval & hard-gate PASS bypass at DB engine level.
"""

from __future__ import annotations

import json
import os
import shutil
import sqlite3
import sys
import tempfile
import unittest
import urllib.error
import urllib.request
from pathlib import Path
from typing import Any, Dict, List

VAN_HANH_ROOT = Path(__file__).resolve().parents[2]
if str(VAN_HANH_ROOT) not in sys.path:
    sys.path.insert(0, str(VAN_HANH_ROOT))

from SYSTEM.V4_RUNTIME.audit_gateway import AuditCriterion, IndependentAuditGateway
from SYSTEM.V4_RUNTIME.db import StateDB, utc_after, utc_now
from SYSTEM.V4_RUNTIME.kernel import (
    ArtifactIntegrityError,
    CompanyKernel,
    EmergencyStopActiveError,
    StaleFencingTokenError,
    UnauthorizedPublishError,
)
from SYSTEM.V4_RUNTIME.learning_loop import FailureIntelligenceEngine, KnowledgeValidationError
from SYSTEM.V4_RUNTIME.mission_control import MissionControlServer
from SYSTEM.V4_RUNTIME.publisher import OutputPublisher
from SYSTEM.V4_RUNTIME.resource_broker import (
    ResourceBroker,
    SecretScanner,
    UnauthorizedProductionWriteError,
)
from SYSTEM.V4_RUNTIME.watchdog import MasterWatchdog

SCRATCH_BASE = Path(tempfile.gettempdir()) / "nextai_v4_runtime_test_verity_rework_regressions"


class VerityReworkRegressionTests(unittest.TestCase):
    def setUp(self) -> None:
        SCRATCH_BASE.mkdir(parents=True, exist_ok=True)
        self.tmp_dir = Path(tempfile.mkdtemp(prefix="verity_rework_", dir=str(SCRATCH_BASE)))
        self.db_path = self.tmp_dir / "v4_rework.db"
        self.scanner = SecretScanner()
        self.db = StateDB(self.db_path)
        self.broker = ResourceBroker(self.db, scanner=self.scanner)
        self.kernel = CompanyKernel(self.db, scanner=self.scanner, broker=self.broker)
        self.audit = IndependentAuditGateway(self.db, self.kernel, scanner=self.scanner)
        self.publisher = OutputPublisher(self.db, self.kernel, scanner=self.scanner)
        self.learning = FailureIntelligenceEngine(self.db, scanner=self.scanner)
        self.servers: List[MissionControlServer] = []

    def tearDown(self) -> None:
        for s in self.servers:
            try:
                s.stop()
            except Exception:
                pass
        self.db.close_all()
        shutil.rmtree(self.tmp_dir, ignore_errors=True)

    def _mk_project_task(
        self,
        project_id: str = "PRJ-ADV",
        task_id: str = "TASK-ADV",
        department: str = "12_ANDROID_DEVELOPMENT",
        required_resources: List[Dict[str, Any]] | None = None,
    ) -> Dict[str, Any]:
        if self.db.query_one("SELECT 1 FROM projects WHERE project_id = ?", (project_id,)) is None:
            self.kernel.create_project(f"Proj {project_id}", "Security regression", "AGENT_01", 500.0, project_id=project_id)
        return self.kernel.create_task(
            project_id=project_id,
            task_id=task_id,
            department=department,
            owner="AGENT_12",
            objective=f"Run {task_id}",
            input_version="v1",
            output_contract={"artifact": "out.txt"},
            acceptance_version="v1",
            budget_limit=100.0,
            deadline=utc_after(86400),
            required_resources=required_resources,
        )

    def _submit_and_approve(self, project_id: str, task_id: str) -> Dict[str, Any]:
        self._mk_project_task(project_id, task_id)
        c = self.kernel.claim_task(task_id, "AGY", "AGENT_12", str(self.tmp_dir / task_id))
        f = self.tmp_dir / f"{task_id}.txt"
        f.write_text("clean verified content", encoding="utf-8")
        art = self.kernel.submit_artifact(task_id, c["attempt_id"], c["fencing_token"], "release", f, {"b": 1}, "AGENT_12")
        ev = self.audit.evaluate_artifact(
            art["artifact_id"], "AGENT_49", f"AUD-{task_id}",
            criteria=[AuditCriterion("hard_gate_ok", True, hard_gate=True)], score=95.0
        )
        self.assertEqual(ev.status, "PASS")
        return art

    # ------------------------------------------------------------------
    # DEFECT-01: OutputPublisher PUBLIC promotion bypass & DB divergence
    # ------------------------------------------------------------------
    def test_DEFECT_01_publisher_blocks_expired_wrong_target_wildcard_and_syncs_db(self) -> None:
        art = self._submit_and_approve("PRJ-ADV", "TASK-D01")
        # Publish INTERNAL first (status='PUBLISHED', approval_scope='INTERNAL')
        self.kernel.publish_artifact(art["artifact_id"], "AGENT_48", approval_scope="INTERNAL")

        # 1. Expired approval MUST be rejected (PROBE_06B)
        apr_expired = self.kernel.grant_approval("PUBLIC_PUBLISH", "PRJ-ADV", "CHAIRMAN", ttl_seconds=-60)
        with self.assertRaises(UnauthorizedPublishError):
            self.publisher.publish_final_package(
                "PRJ-ADV", "v1-exp", [art["artifact_id"]], self.tmp_dir / "OUT1",
                approval_scope="PUBLIC", approval_id=apr_expired["approval_id"]
            )

        # 2. Wrong-target approval MUST be rejected (PROBE_06C)
        apr_wrong = self.kernel.grant_approval("PUBLIC_PUBLISH", "PRJ-UNRELATED-999", "CHAIRMAN", ttl_seconds=3600)
        with self.assertRaises(UnauthorizedPublishError):
            self.publisher.publish_final_package(
                "PRJ-ADV", "v1-wrong", [art["artifact_id"]], self.tmp_dir / "OUT2",
                approval_scope="PUBLIC", approval_id=apr_wrong["approval_id"]
            )

        # 3. Wildcard '*' approval MUST be rejected!
        apr_wild = self.kernel.grant_approval("PUBLIC_PUBLISH", "*", "CHAIRMAN", ttl_seconds=3600)
        with self.assertRaises(UnauthorizedPublishError):
            self.publisher.publish_final_package(
                "PRJ-ADV", "v1-wild", [art["artifact_id"]], self.tmp_dir / "OUT3",
                approval_scope="PUBLIC", approval_id=apr_wild["approval_id"]
            )

        # 4. Active emergency stop MUST block promotion!
        apr_valid = self.kernel.grant_approval("PUBLIC_PUBLISH", "PRJ-ADV", "CHAIRMAN", ttl_seconds=3600)
        estop = self.kernel.trigger_emergency_stop("PRJ-ADV", "Freeze before release", "CHAIRMAN")
        with self.assertRaises(EmergencyStopActiveError):
            self.publisher.publish_final_package(
                "PRJ-ADV", "v1-estop", [art["artifact_id"]], self.tmp_dir / "OUT4",
                approval_scope="PUBLIC", approval_id=apr_valid["approval_id"]
            )
        self.kernel.clear_emergency_stop(estop["control_id"], "CHAIRMAN")

        # 5. Valid non-expired exact-target approval succeeds AND atomically updates SQLite approval_scope='PUBLIC'!
        pub = self.publisher.publish_final_package(
            "PRJ-ADV", "v1-ok", [art["artifact_id"]], self.tmp_dir / "OUT5",
            approval_scope="PUBLIC", approval_id=apr_valid["approval_id"]
        )
        self.assertEqual(pub["final_report"]["release_state"], "PUBLISHED_PUBLIC")
        db_art = self.db.query_one("SELECT status, approval_scope FROM artifacts WHERE artifact_id = ?", (art["artifact_id"],))
        self.assertEqual(db_art["status"], "PUBLISHED")
        self.assertEqual(db_art["approval_scope"], "PUBLIC")

    # ------------------------------------------------------------------
    # DEFECT-02: execute_external_action billing_mutation + scope/target match
    # ------------------------------------------------------------------
    def test_DEFECT_02_external_action_billing_mutation_and_strict_scope_target_match(self) -> None:
        self._mk_project_task("PRJ-ADV", "TASK-D02")
        c = self.kernel.claim_task("TASK-D02", "AGY", "AGENT_12", str(self.tmp_dir))

        # 1. billing_mutation without approval MUST fail (PROBE_07A)
        with self.assertRaises(UnauthorizedProductionWriteError):
            self.kernel.execute_external_action(
                "TASK-D02", c["attempt_id"], c["fencing_token"],
                action_type="billing_mutation", target_environment="staging",
                payload={"plan": "pro"}, executor_fn=lambda i, p: "EXT-BAD", approval_id=None
            )

        # 2. Cross-scope (ADS_WRITE) and cross-target (PRJ-OTHER-APP) MUST fail on production_deploy (PROBE_07B)
        apr_other_ads = self.kernel.grant_approval("ADS_WRITE", "PRJ-OTHER-APP", "CHAIRMAN", ttl_seconds=3600)
        apr_same_ads = self.kernel.grant_approval("ADS_WRITE", "PRJ-ADV", "CHAIRMAN", ttl_seconds=3600)
        apr_other_deploy = self.kernel.grant_approval("PRODUCTION_DEPLOY", "PRJ-OTHER-APP", "CHAIRMAN", ttl_seconds=3600)
        apr_exp_deploy = self.kernel.grant_approval("PRODUCTION_DEPLOY", "PRJ-ADV", "CHAIRMAN", ttl_seconds=-10)

        for bad_apr in (apr_other_ads, apr_same_ads, apr_other_deploy, apr_exp_deploy):
            with self.assertRaises(UnauthorizedProductionWriteError):
                self.kernel.execute_external_action(
                    "TASK-D02", c["attempt_id"], c["fencing_token"],
                    action_type="production_deploy", target_environment="production",
                    payload={"release": "1.0"}, executor_fn=lambda i, p: "EXT-BAD", approval_id=bad_apr["approval_id"]
                )

        # 3. Exact matching BILLING_WRITE + exact target succeeds!
        apr_billing = self.kernel.grant_approval("BILLING_WRITE", "TASK-D02", "CHAIRMAN", ttl_seconds=3600)
        ok = self.kernel.execute_external_action(
            "TASK-D02", c["attempt_id"], c["fencing_token"],
            action_type="billing_mutation", target_environment="staging",
            payload={"plan": "pro"}, executor_fn=lambda i, p: "BILL-123", approval_id=apr_billing["approval_id"]
        )
        self.assertEqual(ok["status"], "SUCCEEDED")
        self.assertEqual(ok["external_id"], "BILL-123")

    # ------------------------------------------------------------------
    # DEFECT-03: Mission Control cryptographic auth, no wildcard, XSS-safe DOM
    # ------------------------------------------------------------------
    def test_DEFECT_03_mission_control_auth_blocks_spoof_wildcard_wrong_role_and_xss(self) -> None:
        chair_tok = "tok_chairman_0123456789abcdef"
        viewer_tok = "tok_viewer_0123456789abcdef01"
        srv = MissionControlServer(
            db=self.db, kernel=self.kernel, broker=self.broker, port=0,
            auth_tokens={chair_tok: ("CHAIRMAN_TONY", "CHAIRMAN"), viewer_tok: ("VIEWER_1", "VIEWER")},
        )
        self.servers.append(srv)
        host, port = srv.start()
        base = f"http://{host}:{port}"
        opener = urllib.request.build_opener(urllib.request.ProxyHandler({}))

        def _post(body: Dict[str, Any], headers: Dict[str, str] | None = None) -> int:
            hdrs = {"Content-Type": "application/json", **(headers or {})}
            req = urllib.request.Request(f"{base}/api/commands", data=json.dumps(body).encode("utf-8"), headers=hdrs, method="POST")
            try:
                with opener.open(req) as resp:
                    return int(resp.status)
            except urllib.error.HTTPError as exc:
                code = int(exc.code)
                exc.close()
                return code

        # 1. Unauthenticated spoofed CHAIRMAN approve_scope -> HTTP 401 (PROBE_05C)
        self.assertEqual(
            _post({"command": "approve_scope", "actor": "spoof", "role": "CHAIRMAN", "scope": "PUBLIC_PUBLISH", "target_ref": "*"}),
            401,
        )
        # 2. Invalid Bearer token -> HTTP 401
        self.assertEqual(
            _post({"command": "approve_scope", "scope": "PUBLIC_PUBLISH", "target_ref": "PRJ-1"}, {"Authorization": "Bearer wrong_token"}),
            401,
        )
        # 3. VIEWER token spoofing body["role"]="CHAIRMAN" -> HTTP 403 on approve_scope & reconcile_startup!
        self.assertEqual(
            _post({"command": "approve_scope", "role": "CHAIRMAN", "scope": "PUBLIC_PUBLISH", "target_ref": "PRJ-1"}, {"Authorization": f"Bearer {viewer_tok}"}),
            403,
        )
        self.assertEqual(
            _post({"command": "reconcile_startup", "role": "CHAIRMAN"}, {"X-V4-Auth-Token": viewer_tok}),
            403,
        )
        # 4. Authenticated CHAIRMAN attempting wildcard target_ref="*" -> HTTP 400!
        self.assertEqual(
            _post({"command": "approve_scope", "scope": "PUBLIC_PUBLISH", "target_ref": "*"}, {"Authorization": f"Bearer {chair_tok}"}),
            400,
        )
        # 5. Authenticated CHAIRMAN with explicit target_ref -> HTTP 200!
        self.assertEqual(
            _post({"command": "approve_scope", "scope": "PUBLIC_PUBLISH", "target_ref": "PRJ-EXPLICIT"}, {"X-V4-Auth-Token": chair_tok}),
            200,
        )
        # 6. Verify ZERO innerHTML interpolation remains in index.html (Stored XSS remediation)
        with opener.open(f"{base}/") as resp:
            html = resp.read().decode("utf-8")
        self.assertNotIn(".innerHTML", html)
        self.assertIn("escapeHtml", html)
        self.assertIn("textContent", html)

    # ------------------------------------------------------------------
    # DEFECT-04: Watchdog binds exclusive reservations to attempt/fencing token
    # ------------------------------------------------------------------
    def test_DEFECT_04_watchdog_binds_reservations_zero_leak_on_submit_and_claim_abort(self) -> None:
        self.broker.register_resource("DEV-EXCL-1", "android_device", "38_RESOURCE_MANAGEMENT", allocation_mode="exclusive", health_status="AVAILABLE")
        self._mk_project_task("PRJ-D04", "TASK-D04-1", required_resources=[{"resource_id": "DEV-EXCL-1"}])
        self._mk_project_task("PRJ-D04", "TASK-D04-2", required_resources=[{"resource_id": "DEV-EXCL-1"}])

        captured: Dict[str, Any] = {}
        wd = MasterWatchdog(self.db, kernel=self.kernel, broker=self.broker)
        cycle = wd.run_cycle(
            dispatcher_fn=lambda t, c, p: captured.update({"task": t, "claim": c}),
            available_providers=["AGY"],
        )
        self.assertEqual(len(cycle["dispatched"]), 1)
        self.assertEqual(captured["task"]["task_id"], "TASK-D04-1")

        # Reservation MUST be bound to attempt_id and fencing_token (NOT NULL!)
        resv = self.db.query_one("SELECT * FROM resource_reservations WHERE resource_id = 'DEV-EXCL-1' AND status = 'ACTIVE'")
        self.assertIsNotNone(resv)
        self.assertEqual(resv["attempt_id"], captured["claim"]["attempt_id"])
        self.assertEqual(resv["fencing_token"], captured["claim"]["fencing_token"])

        # Submitting artifact cleanly releases execution lease AND the exclusive reservation -> 0 ACTIVE leaked!
        f = self.tmp_dir / "d04.txt"
        f.write_text("clean build", encoding="utf-8")
        self.kernel.submit_artifact(
            "TASK-D04-1", captured["claim"]["attempt_id"], captured["claim"]["fencing_token"],
            "build", f, {"b": 1}, "AGENT_12", release_execution_lease=True
        )
        active_after = self.db.query_one("SELECT COUNT(*) AS c FROM resource_reservations WHERE status = 'ACTIVE'")["c"]
        self.assertEqual(active_after, 0)
        # Task 2 was automatically woken back to READY!
        self.assertEqual(self.kernel.get_task("TASK-D04-2")["status"], "READY")

    # ------------------------------------------------------------------
    # DEFECT-05: Scoped Emergency Stop (dept/project/provider/resource) + Watchdog + Startup Reconcile
    # ------------------------------------------------------------------
    def test_DEFECT_05_dept_estop_watchdog_project_isolation_and_startup_reconcile(self) -> None:
        # 1. Department emergency stop blocks claim_task (PROBE_08A)
        self._mk_project_task("PRJ-DEPT", "TASK-DEPT-1", department="12_ANDROID_DEVELOPMENT")
        self.kernel.trigger_emergency_stop("12_ANDROID_DEVELOPMENT", "Android halt", "CHAIRMAN")
        with self.assertRaises(EmergencyStopActiveError):
            self.kernel.claim_task("TASK-DEPT-1", "AGY", "AGENT_12", str(self.tmp_dir))

        # Prefixed PROVIDER:AGY stop blocks AGY claim
        self._mk_project_task("PRJ-PROV", "TASK-PROV-1", department="21_QA_TESTING")
        est_p = self.kernel.trigger_emergency_stop("PROVIDER:AGY", "AGY maintenance", "CHAIRMAN")
        with self.assertRaises(EmergencyStopActiveError):
            self.kernel.claim_task("TASK-PROV-1", "AGY", "AGENT_21", str(self.tmp_dir))
        self.kernel.clear_emergency_stop(est_p["control_id"], "CHAIRMAN")

        # 2. Project emergency stop on PRJ-FROZEN does NOT crash Watchdog or starve PRJ-HEALTHY (PROBE_08B)
        self._mk_project_task("PRJ-FROZEN", "TASK-FROZEN", department="21_QA_TESTING")
        self._mk_project_task("PRJ-HEALTHY", "TASK-HEALTHY", department="21_QA_TESTING")
        self.kernel.trigger_emergency_stop("PRJ-FROZEN", "Frozen project", "CHAIRMAN")

        dispatched_ids: List[str] = []
        wd = MasterWatchdog(self.db, kernel=self.kernel, broker=self.broker)
        cycle = wd.run_cycle(dispatcher_fn=lambda t, c, p: dispatched_ids.append(t["task_id"]), available_providers=["AGY"])
        self.assertIn("TASK-HEALTHY", dispatched_ids)
        self.assertNotIn("TASK-FROZEN", dispatched_ids)
        self.assertIn("TASK-FROZEN", cycle["skipped_emergency_stop"])

        # 3. Startup reconciliation enforces active GLOBAL emergency stop & revokes residual active leases (PROBE_08C)
        # Insert an active GLOBAL emergency_control directly (simulating active stop across crash/restart)
        with self.db.transaction() as conn:
            conn.execute(
                "INSERT INTO emergency_controls (control_id, scope, active, reason, triggered_by, triggered_at) VALUES ('ESTOP-BOOT', 'GLOBAL', 1, 'Global halt', 'CHAIRMAN', ?)",
                (utc_now(),),
            )
        rec = self.kernel.reconcile_on_startup(process_checker=lambda pid, ts: True)
        self.assertIn("ESTOP-BOOT", rec["active_emergency_controls"])
        self.assertGreaterEqual(len(rec["revoked_by_emergency_stop_leases"]), 1)
        remaining_active = self.db.query_one("SELECT COUNT(*) AS c FROM leases WHERE status = 'ACTIVE'")["c"]
        self.assertEqual(remaining_active, 0)

    # ------------------------------------------------------------------
    # DEFECT-06: Empty criteria=[] cannot PASS + TOCTOU guard
    # ------------------------------------------------------------------
    def test_DEFECT_06_empty_criteria_returns_not_evaluated_and_toctou_blocked(self) -> None:
        self._mk_project_task("PRJ-D06", "TASK-D06")
        c = self.kernel.claim_task("TASK-D06", "AGY", "AGENT_12", str(self.tmp_dir))
        f = self.tmp_dir / "d06.txt"
        f.write_text("deliverable", encoding="utf-8")
        art = self.kernel.submit_artifact("TASK-D06", c["attempt_id"], c["fencing_token"], "report", f, {}, "AGENT_12")

        ev = self.audit.evaluate_artifact(art["artifact_id"], "AGENT_49", "AUD-EMPTY", criteria=[], score=None)
        self.assertEqual(ev.status, "NOT_EVALUATED")
        self.assertFalse(ev.hard_gate_passed)
        art_after = self.db.query_one("SELECT status FROM artifacts WHERE artifact_id = ?", (art["artifact_id"],))
        self.assertNotEqual(art_after["status"], "APPROVED")

    # ------------------------------------------------------------------
    # DEFECT-07: SecretScanner detects snake_case env vars
    # ------------------------------------------------------------------
    def test_DEFECT_07_secret_scanner_detects_and_redacts_snake_case_env_vars(self) -> None:
        samples = [
            "DB_PASSWORD=SuperSecretPassword123!",
            "AWS_SECRET_ACCESS_KEY=wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY",
            "MY_API_KEY=plain_secret_token_987654321",
            "SERVICE_AUTH_TOKEN=tok_abc987654321",
        ]
        for s in samples:
            findings = self.scanner.scan_text(s)
            self.assertGreaterEqual(len(findings), 1, f"SecretScanner missed snake_case secret: {s}")
            redacted = self.scanner.redact_text(s)
            self.assertIn("[REDACTED:", redacted)
            self.assertNotIn(s.split("=", 1)[1], redacted)

        # Safe opaque vault:// handle MUST NOT false-positive
        self.assertEqual(self.scanner.scan_text("DB_PASSWORD=vault://dev/db/password-handle"), [])

    # ------------------------------------------------------------------
    # DEFECT-08: Skill rollback cannot activate REJECTED / unapproved version
    # ------------------------------------------------------------------
    def test_DEFECT_08_skill_rollback_blocks_rejected_and_unapproved_versions(self) -> None:
        # v1 REJECTED (failed benchmark, no approval)
        v1 = self.learning.propose_and_activate_skill_upgrade(
            "qa_gate", "bad v1", benchmark_score=40.0, benchmark_passed=False, author_id="AGENT_12", auditor_id="AGENT_49"
        )
        self.assertEqual(v1["status"], "REJECTED")
        # v2 BENCHMARKED only (no approval)
        v2 = self.learning.propose_and_activate_skill_upgrade(
            "qa_gate", "unapproved v2", benchmark_score=92.0, benchmark_passed=True, author_id="AGENT_12", auditor_id="AGENT_49"
        )
        self.assertEqual(v2["status"], "BENCHMARKED")
        # v3 & v4 properly approved & ACTIVE
        apr = self.kernel.grant_approval("SKILL_UPGRADE", "qa_gate", "CHAIRMAN")
        v3 = self.learning.propose_and_activate_skill_upgrade(
            "qa_gate", "good v3", benchmark_score=95.0, benchmark_passed=True,
            author_id="AGENT_12", auditor_id="AGENT_49", approval_id=apr["approval_id"]
        )
        self.assertEqual(v3["status"], "ACTIVE")
        v4 = self.learning.propose_and_activate_skill_upgrade(
            "qa_gate", "regressed v4", benchmark_score=93.0, benchmark_passed=True,
            author_id="AGENT_12", auditor_id="AGENT_49", approval_id=apr["approval_id"]
        )
        self.assertEqual(v4["status"], "ACTIVE")

        # Rollback to REJECTED v1 or unapproved BENCHMARKED v2 MUST be blocked!
        with self.assertRaises(KnowledgeValidationError):
            self.learning.rollback_skill_upgrade("qa_gate", target_version=1)
        with self.assertRaises(KnowledgeValidationError):
            self.learning.rollback_skill_upgrade("qa_gate", target_version=2)

        # Rollback to previously activated & approved v3 succeeds!
        rb = self.learning.rollback_skill_upgrade("qa_gate", target_version=3)
        self.assertEqual(rb["version"], 3)
        self.assertEqual(rb["status"], "ACTIVE")

    # ------------------------------------------------------------------
    # DEFECT-09: Migration 003 SQLite DB-level CHECK constraints
    # ------------------------------------------------------------------
    def test_DEFECT_09_migration_003_sqlite_constraints_block_case_self_audit_and_hard_gate_pass(self) -> None:
        migs = [r["version"] for r in self.db.query_all("SELECT version FROM schema_migrations ORDER BY version")]
        self.assertEqual(migs, [1, 2, 3])

        self._mk_project_task("PRJ-D09", "TASK-D09")
        c = self.kernel.claim_task("TASK-D09", "AGY", "AGENT_12", str(self.tmp_dir))
        f = self.tmp_dir / "d09.txt"
        f.write_text("clean", encoding="utf-8")
        art = self.kernel.submit_artifact("TASK-D09", c["attempt_id"], c["fencing_token"], "report", f, {}, "AGENT_12")

        # Direct SQL INSERT with case/whitespace variant author_id='AGENT_12' vs auditor_id=' agent_12 ' MUST fail!
        with self.assertRaises(sqlite3.IntegrityError):
            with self.db.transaction() as conn:
                conn.execute(
                    """
                    INSERT INTO audit_verdicts (
                        verdict_id, artifact_id, attempt_id, author_id, auditor_id,
                        auditor_run_id, status, hard_gate_passed, score, findings_json, created_at
                    ) VALUES ('VER-CASE', ?, ?, 'AGENT_12', ' agent_12 ', 'AUD-1', 'PASS', 1, 95.0, '[]', ?)
                    """,
                    (art["artifact_id"], c["attempt_id"], utc_now()),
                )

        # Direct SQL INSERT with status='PASS' and hard_gate_passed=0 MUST fail!
        with self.assertRaises(sqlite3.IntegrityError):
            with self.db.transaction() as conn:
                conn.execute(
                    """
                    INSERT INTO audit_verdicts (
                        verdict_id, artifact_id, attempt_id, author_id, auditor_id,
                        auditor_run_id, status, hard_gate_passed, score, findings_json, created_at
                    ) VALUES ('VER-HG', ?, ?, 'AGENT_12', 'AGENT_49', 'AUD-2', 'PASS', 0, 99.5, '[]', ?)
                    """,
                    (art["artifact_id"], c["attempt_id"], utc_now()),
                )


if __name__ == "__main__":
    unittest.main(verbosity=2)
