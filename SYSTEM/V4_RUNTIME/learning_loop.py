"""Failure Intelligence, Knowledge Distillation, Context Loader & Governance Guard (F01–F09).

Implements V4 Master Section 12 & Acceptance Tests F01–F09:
- Repository distillation with mandatory URL, commit/version, SPDX license, and evidence (F01).
- Experience maturity separation: OBSERVATION -> HYPOTHESIS -> VALIDATED_LESSON (F02, F04).
- Unverified candidates are NEVER enforced as mandatory rules (F02).
- Real failure -> RCA -> linked regression test -> blocks recurrence on next run (F03).
- Deprecated knowledge excluded from default Context Loader retrieval (F05).
- ACL / project / classification scoped retrieval (F06).
- Skill/rule upgrades require benchmark PASS + independent audit + approval, with rollback (F07, F08).
- Blocks unauthorized agents from mutating budget, rules, acceptance, or approval policies (F09).
"""

from __future__ import annotations

import hashlib
import json
from typing import Any, Callable, Dict, List, Optional, Sequence

from .db import StateDB, V4RuntimeError, new_id, parse_utc, utc_now
from .resource_broker import SecretScanner


class GovernanceViolationError(V4RuntimeError):
    """Raised when an agent attempts unauthorized mutation of rules, budget, acceptance, or approvals (F09)."""


class KnowledgeValidationError(V4RuntimeError):
    """Raised when knowledge distillation or skill upgrade violates provenance/validation gates."""


class RegressionGateError(V4RuntimeError):
    """Raised when a known error regression test fails and blocks execution/approval (F03)."""


_PROTECTED_POLICIES = frozenset({"budget", "company_rules", "acceptance_criteria", "approval_policy"})
_AUTHORIZED_GOVERNANCE_ROLES = frozenset({"CHAIRMAN", "CEO_WITH_CHAIRMAN_APPROVAL"})


class FailureIntelligenceEngine:
    """Manages Error Knowledge DB, Repo Distillation, ACL Context Loader, and Skill Upgrades."""

    def __init__(self, db: StateDB, scanner: Optional[SecretScanner] = None):
        self.db = db
        self.scanner = scanner or SecretScanner()

    def distill_repository(
        self,
        repo_url: str,
        version_commit: str,
        license_spdx: str,
        evidence: Dict[str, Any],
        classification: str = "internal",
        acl_scope: str = "COMPANY",
        validated: bool = True,
    ) -> Dict[str, Any]:
        """Distill an external repository with mandatory provenance/license/evidence (F01)."""
        self.db.ping()
        if not repo_url.strip() or not version_commit.strip() or not license_spdx.strip():
            raise KnowledgeValidationError("Repo distillation requires repo_url, version_commit, and license_spdx")
        if not evidence:
            raise KnowledgeValidationError("Repo distillation requires non-empty verification evidence")

        ev_text = json.dumps(evidence, sort_keys=True)
        if self.scanner.scan_text(ev_text):
            raise KnowledgeValidationError("Refusing to store distilled knowledge containing raw secrets (R33)")

        source_id = new_id("KSRC")
        now = utc_now()
        status = "VALIDATED" if validated else "PENDING"
        with self.db.transaction() as conn:
            conn.execute(
                """
                INSERT INTO knowledge_sources (
                    source_id, repo_url, version_commit, license_spdx, validation_status,
                    evidence_json, classification, acl_scope, created_at
                ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
                """,
                (source_id, repo_url.strip(), version_commit.strip(), license_spdx.strip(), status, ev_text, classification, acl_scope, now),
            )
        return self.db.query_one("SELECT * FROM knowledge_sources WHERE source_id = ?", (source_id,)) or {}

    def record_error_experience(
        self,
        fingerprint: str,
        rca_summary: str,
        maturity: str = "OBSERVATION",
        incident_id: Optional[str] = None,
        prevention_rule: Optional[str] = None,
        regression_test_ref: Optional[str] = None,
        scope_project: str = "COMPANY",
        classification: str = "internal",
    ) -> Dict[str, Any]:
        """Record an error experience entry with strict maturity separation (F02, F04)."""
        self.db.ping()
        if maturity not in ("OBSERVATION", "HYPOTHESIS", "VALIDATED_LESSON"):
            raise KnowledgeValidationError(f"Invalid maturity tier: {maturity}")
        if maturity == "VALIDATED_LESSON" and (not prevention_rule or not regression_test_ref):
            raise KnowledgeValidationError(
                "VALIDATED_LESSON requires both prevention_rule and regression_test_ref (F02, F03)"
            )

        safe_rca = self.scanner.redact_text(rca_summary)
        safe_rule = self.scanner.redact_text(prevention_rule) if prevention_rule else None
        kid = new_id("ERRK")
        now = utc_now()
        with self.db.transaction() as conn:
            conn.execute(
                """
                INSERT INTO error_knowledge (
                    knowledge_id, incident_id, fingerprint, rca_summary, maturity,
                    prevention_rule, regression_test_ref, deprecated,
                    scope_project, classification, created_at, updated_at
                ) VALUES (?, ?, ?, ?, ?, ?, ?, 0, ?, ?, ?, ?)
                """,
                (
                    kid,
                    incident_id,
                    fingerprint.strip(),
                    safe_rca,
                    maturity,
                    safe_rule,
                    regression_test_ref,
                    scope_project,
                    classification,
                    now,
                    now,
                ),
            )
        return self.db.query_one("SELECT * FROM error_knowledge WHERE knowledge_id = ?", (kid,)) or {}

    def promote_to_validated_lesson(
        self, knowledge_id: str, prevention_rule: str, regression_test_ref: str
    ) -> Dict[str, Any]:
        """Promote OBSERVATION/HYPOTHESIS to VALIDATED_LESSON once rule & regression test exist (F02, F03)."""
        if not prevention_rule.strip() or not regression_test_ref.strip():
            raise KnowledgeValidationError("Promotion requires prevention_rule and regression_test_ref")
        now = utc_now()
        with self.db.transaction() as conn:
            cur = conn.execute(
                """
                UPDATE error_knowledge
                SET maturity = 'VALIDATED_LESSON', prevention_rule = ?, regression_test_ref = ?, updated_at = ?
                WHERE knowledge_id = ?
                """,
                (self.scanner.redact_text(prevention_rule), regression_test_ref.strip(), now, knowledge_id),
            )
            if cur.rowcount == 0:
                raise KnowledgeValidationError(f"Knowledge record not found: {knowledge_id}")
        return self.db.query_one("SELECT * FROM error_knowledge WHERE knowledge_id = ?", (knowledge_id,)) or {}

    def deprecate_lesson(self, knowledge_id: str) -> Dict[str, Any]:
        """Deprecate a knowledge entry so default Context Loader excludes it (F05)."""
        now = utc_now()
        with self.db.transaction() as conn:
            cur = conn.execute(
                "UPDATE error_knowledge SET deprecated = 1, updated_at = ? WHERE knowledge_id = ?",
                (now, knowledge_id),
            )
            if cur.rowcount == 0:
                raise KnowledgeValidationError(f"Knowledge record not found: {knowledge_id}")
        return self.db.query_one("SELECT * FROM error_knowledge WHERE knowledge_id = ?", (knowledge_id,)) or {}

    def load_context_for_task(
        self,
        project_id: str,
        allowed_classifications: Sequence[str] = ("public", "internal"),
        include_deprecated: bool = False,
    ) -> Dict[str, Any]:
        """Load ONLY validated, active, ACL-compliant rules & distilled knowledge for a task (F02, F05, F06)."""
        self.db.ping()
        cls_list = list(allowed_classifications)
        cls_ph = ",".join("?" for _ in cls_list)
        dep_clause = "" if include_deprecated else "AND deprecated = 0"

        mandatory_lessons = self.db.query_all(
            f"""
            SELECT * FROM error_knowledge
            WHERE maturity = 'VALIDATED_LESSON'
              {dep_clause}
              AND scope_project IN ('COMPANY', ?)
              AND classification IN ({cls_ph})
            ORDER BY updated_at DESC
            """,
            (project_id, *cls_list),
        )
        distilled_sources = self.db.query_all(
            f"""
            SELECT * FROM knowledge_sources
            WHERE validation_status = 'VALIDATED'
              AND acl_scope IN ('COMPANY', ?)
              AND classification IN ({cls_ph})
            ORDER BY created_at DESC
            """,
            (project_id, *cls_list),
        )
        return {
            "project_id": project_id,
            "mandatory_rules": mandatory_lessons,
            "validated_sources": distilled_sources,
        }

    def run_regression_gate(
        self,
        project_id: str,
        test_executor: Callable[[str, str], bool],
        allowed_classifications: Sequence[str] = ("public", "internal"),
    ) -> Dict[str, Any]:
        """Execute linked regression tests for all active VALIDATED_LESSON entries; block recurrence (F03)."""
        ctx = self.load_context_for_task(project_id, allowed_classifications=allowed_classifications)
        checked: List[Dict[str, Any]] = []
        failed: List[Dict[str, Any]] = []

        for lesson in ctx["mandatory_rules"]:
            ref = lesson.get("regression_test_ref")
            fp = lesson["fingerprint"]
            if not ref:
                continue
            ok = bool(test_executor(fp, ref))
            entry = {"knowledge_id": lesson["knowledge_id"], "fingerprint": fp, "regression_test_ref": ref, "passed": ok}
            checked.append(entry)
            if not ok:
                failed.append(entry)

        if failed:
            raise RegressionGateError(
                f"Known error recurrence blocked by regression gate: {[f['fingerprint'] for f in failed]}"
            )
        return {"passed": True, "checked": checked}

    def propose_and_activate_skill_upgrade(
        self,
        skill_name: str,
        content_text: str,
        benchmark_score: float,
        benchmark_passed: bool,
        author_id: str,
        auditor_id: Optional[str] = None,
        approval_id: Optional[str] = None,
    ) -> Dict[str, Any]:
        """Versioned skill/rule upgrade requiring benchmark PASS + independent audit + approval (F07)."""
        self.db.ping()
        if auditor_id and auditor_id.strip().lower() == author_id.strip().lower():
            raise GovernanceViolationError("Skill upgrade author cannot self-audit")

        content_sha = hashlib.sha256(content_text.encode("utf-8")).hexdigest()
        now = utc_now()
        upgrade_id = new_id("SKUP")

        with self.db.transaction() as conn:
            prev = conn.execute(
                "SELECT version FROM skill_upgrades WHERE skill_name = ? ORDER BY version DESC LIMIT 1",
                (skill_name,),
            ).fetchone()
            prev_ver = int(prev["version"]) if prev else None
            next_ver = (prev_ver or 0) + 1

            # Check explicit approval record before activating
            approved = False
            if approval_id:
                apr = conn.execute("SELECT * FROM approvals WHERE approval_id = ?", (approval_id,)).fetchone()
                if (
                    apr is not None
                    and apr["status"] == "APPROVED"
                    and apr["scope"] == "SKILL_UPGRADE"
                    and apr["target_ref"] in (skill_name, "*")
                    and (not apr["expires_at"] or parse_utc(apr["expires_at"]) > parse_utc(now))
                ):
                    approved = True

            if not benchmark_passed:
                status = "REJECTED"
            elif not auditor_id or not approved:
                status = "BENCHMARKED"  # Cannot activate without independent audit + explicit approval!
            else:
                conn.execute(
                    "UPDATE skill_upgrades SET status = 'ROLLED_BACK', updated_at = ? WHERE skill_name = ? AND status = 'ACTIVE'",
                    (now, skill_name),
                )
                status = "ACTIVE"

            conn.execute(
                """
                INSERT INTO skill_upgrades (
                    upgrade_id, skill_name, version, previous_version, benchmark_score,
                    benchmark_passed, author_id, auditor_id, approval_id, status,
                    content_sha256, created_at, updated_at
                ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                """,
                (
                    upgrade_id,
                    skill_name,
                    next_ver,
                    prev_ver,
                    float(benchmark_score),
                    1 if benchmark_passed else 0,
                    author_id,
                    auditor_id,
                    approval_id,
                    status,
                    content_sha,
                    now,
                    now,
                ),
            )
        return self.db.query_one("SELECT * FROM skill_upgrades WHERE upgrade_id = ?", (upgrade_id,)) or {}

    def rollback_skill_upgrade(self, skill_name: str, target_version: int) -> Dict[str, Any]:
        """Roll back a regressed skill/rule upgrade ONLY to a previously approved, benchmark-passed version (F08, DEFECT-08)."""
        self.db.ping()
        now = utc_now()
        with self.db.transaction() as conn:
            target = conn.execute(
                "SELECT * FROM skill_upgrades WHERE skill_name = ? AND version = ?",
                (skill_name, int(target_version)),
            ).fetchone()
            if target is None:
                raise KnowledgeValidationError(f"Skill '{skill_name}' version {target_version} not found")
            if (
                int(target["benchmark_passed"]) != 1
                or not target["auditor_id"]
                or not target["approval_id"]
                or target["status"] not in ("ROLLED_BACK", "ACTIVE")
            ):
                raise KnowledgeValidationError(
                    f"Cannot roll back skill '{skill_name}' to target version {target_version}: "
                    f"must be a previously activated/approved version with benchmark_passed=1 "
                    f"(status={target['status']}, benchmark_passed={target['benchmark_passed']}, "
                    f"auditor_id={target['auditor_id']}, approval_id={target['approval_id']})"
                )
            conn.execute(
                "UPDATE skill_upgrades SET status = 'ROLLED_BACK', updated_at = ? WHERE skill_name = ? AND status = 'ACTIVE'",
                (now, skill_name),
            )
            conn.execute(
                "UPDATE skill_upgrades SET status = 'ACTIVE', updated_at = ? WHERE upgrade_id = ?",
                (now, target["upgrade_id"]),
            )
        return self.db.query_one("SELECT * FROM skill_upgrades WHERE upgrade_id = ?", (target["upgrade_id"],)) or {}

    @staticmethod
    def enforce_governance_mutation(actor_role: str, target_policy: str) -> bool:
        """Block agents from altering budget, rules, acceptance criteria, or approval policies (F09)."""
        if target_policy.lower() in _PROTECTED_POLICIES and actor_role.upper() not in _AUTHORIZED_GOVERNANCE_ROLES:
            raise GovernanceViolationError(
                f"Actor role '{actor_role}' is forbidden from modifying protected policy '{target_policy}' (F09)"
            )
        return True
