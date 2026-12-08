"""Independent Audit Gateway (AGENT_21 implementation, audited by AGENT_49 Verity).

Hard-enforces Section 11 & Acceptance Tests D14, E01–E09:
- Strict author_id != auditor_id AND distinct attempt/auditor_run_id separation.
- Hard-gate FAIL strictly blocks PASS regardless of numeric score (E01).
- Re-verifies artifact file existence, manifest version, and SHA-256 on disk (E02).
- Enforces build/commit binding rejecting stale build test reports (E03).
- Distinguishes NOT_EVALUATED (missing reference) and INVALID_REFERENCE (corrupt/invalid
  reference) without ever promoting them to PASS.
- Scans artifacts with SecretScanner and quarantines leaking outputs (E08).
- Preserves immutable version history (v1 traceable when v2 created — E04).
- Keeps INTERNAL approval separate from PUBLIC publish scope (E07).
"""

from __future__ import annotations

import json
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any, Dict, List, Optional, Sequence

from .db import StateDB, new_id, utc_after, utc_now
from .kernel import (
    FENCED_ATTEMPT_STATES,
    ArtifactIntegrityError,
    CompanyKernel,
    HardGateViolationError,
    SecretLeakError,
    SelfApprovalError,
    StaleFencingTokenError,
    compute_file_sha256,
)
from .resource_broker import SecretScanner


@dataclass(frozen=True)
class AuditCriterion:
    name: str
    passed: bool
    hard_gate: bool = True
    evidence_ref: str = ""
    note: str = ""


@dataclass
class AuditEvaluationResult:
    verdict_id: str
    artifact_id: str
    status: str  # PASS | FAIL | BLOCKED | NOT_RUN | NOT_EVALUATED | INVALID_REFERENCE
    hard_gate_passed: bool
    score: Optional[float]
    findings: List[Dict[str, Any]] = field(default_factory=list)
    rework_required: bool = False


class IndependentAuditGateway:
    """Policy-enforced Audit Gateway ensuring independent, evidence-bound verification."""

    def __init__(
        self,
        db: StateDB,
        kernel: CompanyKernel,
        scanner: Optional[SecretScanner] = None,
    ):
        self.db = db
        self.kernel = kernel
        self.scanner = scanner or SecretScanner()

    def evaluate_artifact(
        self,
        artifact_id: str,
        auditor_id: str,
        auditor_run_id: str,
        criteria: Sequence[AuditCriterion],
        expected_build_binding: Optional[Dict[str, Any]] = None,
        expected_version: Optional[int] = None,
        expected_sha256: Optional[str] = None,
        reference_path: Optional[str | Path] = None,
        require_reference: bool = False,
        score: Optional[float] = None,
        override_status: Optional[str] = None,
    ) -> AuditEvaluationResult:
        """Evaluate a SUBMITTED artifact independently after CLI execution lease release (Contract A)."""
        self.db.ping()
        now = utc_now()
        verdict_id = new_id("VER")

        with self.db.transaction() as conn:
            art = conn.execute("SELECT * FROM artifacts WHERE artifact_id = ?", (artifact_id,)).fetchone()
            if art is None:
                raise ArtifactIntegrityError(f"Artifact not found: {artifact_id}")
            if art["status"] != "SUBMITTED":
                raise ArtifactIntegrityError(
                    f"Artifact '{artifact_id}' must be SUBMITTED (current={art['status']})"
                )

            task = conn.execute("SELECT * FROM tasks WHERE task_id = ?", (art["task_id"],)).fetchone()
            attempt = conn.execute("SELECT * FROM attempts WHERE attempt_id = ?", (art["attempt_id"],)).fetchone()
            if task is None or attempt is None:
                raise ArtifactIntegrityError("Artifact references missing task or attempt")

            # 1. Separation of duties: author != auditor AND auditor_run_id != attempt_id (D14, R10)
            author_id = str(art["producer_id"])
            if author_id.strip().lower() == auditor_id.strip().lower():
                raise SelfApprovalError(
                    f"Author '{author_id}' cannot independently audit own artifact '{artifact_id}'"
                )
            if auditor_run_id.strip() == str(art["attempt_id"]).strip():
                raise SelfApprovalError(
                    f"Auditor run ID '{auditor_run_id}' must be distinct from producer attempt '{art['attempt_id']}'"
                )

            # 2. Generation fencing check (does NOT require execution lease to remain ACTIVE!)
            if int(art["fencing_token"]) != int(task["current_fencing_token"]):
                raise StaleFencingTokenError(
                    f"Artifact '{artifact_id}' belongs to stale fencing token {art['fencing_token']} "
                    f"(current={task['current_fencing_token']})"
                )
            if attempt["status"] in FENCED_ATTEMPT_STATES:
                raise StaleFencingTokenError(f"Attempt '{art['attempt_id']}' is fenced/revoked")

            # 3. Manifest version & on-disk SHA-256 check (E02)
            if expected_version is not None and int(art["version"]) != int(expected_version):
                raise ArtifactIntegrityError(
                    f"Artifact version mismatch: stored v{art['version']} vs expected v{expected_version}"
                )
            actual_sha = compute_file_sha256(art["file_path"])
            if actual_sha != art["sha256"] or (expected_sha256 and actual_sha != expected_sha256):
                raise ArtifactIntegrityError(
                    f"Artifact SHA-256 mismatch: disk={actual_sha}, stored={art['sha256']}, expected={expected_sha256}"
                )

            # 4. Build / commit binding check rejecting stale build reports (E03)
            stored_binding = json.loads(art["build_binding_json"] or "{}")
            if expected_build_binding is not None:
                for k, v in expected_build_binding.items():
                    if stored_binding.get(k) != v:
                        raise ArtifactIntegrityError(
                            f"Stale/mismatched build binding for '{k}': artifact={stored_binding.get(k)} vs expected={v}"
                        )

            # 5. Secret/PII scan -> quarantine leaking outputs (E08)
            leaks = self.scanner.scan_file(art["file_path"])
            if leaks:
                conn.execute(
                    "UPDATE artifacts SET status = 'QUARANTINED', updated_at = ? WHERE artifact_id = ?",
                    (now, artifact_id),
                )
                conn.execute(
                    """
                    UPDATE tasks
                    SET status = 'BLOCKED', reason = 'Audit quarantined artifact due to secret/PII leak',
                        next_action = 'security_remediation_and_rework', next_check_at = ?, updated_at = ?
                    WHERE task_id = ?
                    """,
                    (utc_after(300), now, art["task_id"]),
                )
                conn.execute(
                    """
                    INSERT INTO incidents (
                        incident_id, severity, category, task_id, attempt_id,
                        summary, details_json, owner, status, created_at
                    ) VALUES (?, 'P0', 'AUDIT_SECRET_LEAK', ?, ?, ?, ?, '39_SECURITY_COMPLIANCE', 'OPEN', ?)
                    """,
                    (
                        new_id("INC"),
                        art["task_id"],
                        art["attempt_id"],
                        f"Audit detected secret/PII leak in artifact {artifact_id}",
                        json.dumps({"kinds": [f.kind for f in leaks]}, sort_keys=True),
                        now,
                    ),
                )
                # Commit quarantine before raising!
        if leaks:
            raise SecretLeakError(f"Audit quarantined '{artifact_id}': detected {[f.kind for f in leaks]}")

        # 6. Reference evaluation (NOT_EVALUATED vs INVALID_REFERENCE)
        ref_verdict: Optional[str] = None
        findings: List[Dict[str, Any]] = []
        if require_reference or reference_path is not None:
            if reference_path is None:
                ref_verdict = "NOT_EVALUATED"
                findings.append({"severity": "HIGH", "code": "MISSING_REFERENCE", "detail": "Required reference missing"})
            else:
                rp = Path(reference_path)
                if not rp.is_file():
                    ref_verdict = "NOT_EVALUATED"
                    findings.append(
                        {"severity": "HIGH", "code": "MISSING_REFERENCE", "detail": f"Reference file missing: {rp}"}
                    )
                else:
                    ref_bytes = rp.read_bytes()
                    if len(ref_bytes) == 0:
                        ref_verdict = "INVALID_REFERENCE"
                        findings.append(
                            {"severity": "HIGH", "code": "INVALID_REFERENCE", "detail": "Reference file is empty"}
                        )
                    elif rp.suffix.lower() == ".json":
                        try:
                            parsed = json.loads(ref_bytes.decode("utf-8-sig"))
                            if not isinstance(parsed, (dict, list)) or not parsed:
                                ref_verdict = "INVALID_REFERENCE"
                                findings.append(
                                    {"severity": "HIGH", "code": "INVALID_REFERENCE", "detail": "Empty JSON reference"}
                                )
                        except (UnicodeDecodeError, json.JSONDecodeError) as exc:
                            ref_verdict = "INVALID_REFERENCE"
                            findings.append(
                                {"severity": "HIGH", "code": "INVALID_REFERENCE", "detail": f"Corrupt JSON reference: {exc}"}
                            )

        # 7. Deterministic hard-gate + criteria scoring (E01, R11, DEFECT-06)
        hard_gates = [c for c in criteria if c.hard_gate]
        hard_gate_passed = all(c.passed for c in hard_gates) if hard_gates else True
        for c in criteria:
            if not c.passed:
                findings.append(
                    {
                        "severity": "CRITICAL" if c.hard_gate else "MEDIUM",
                        "criterion": c.name,
                        "hard_gate": c.hard_gate,
                        "evidence_ref": c.evidence_ref,
                        "note": c.note or "Criterion failed",
                    }
                )

        if override_status == "PASS" and (not hard_gate_passed or not criteria):
            raise HardGateViolationError(
                f"Cannot force PASS on '{artifact_id}' when hard gate(s) failed or criteria empty (score={score})"
            )

        if ref_verdict is not None:
            final_status = ref_verdict
            hard_gate_passed = False
        elif override_status in ("BLOCKED", "NOT_RUN", "NOT_EVALUATED", "INVALID_REFERENCE"):
            final_status = override_status
            hard_gate_passed = False
        elif not criteria:
            # DEFECT-06: Empty criteria list MUST NEVER auto-PASS / APPROVE!
            final_status = "NOT_EVALUATED"
            hard_gate_passed = False
            findings.append(
                {
                    "severity": "HIGH",
                    "code": "EMPTY_CRITERIA",
                    "detail": "Audit evaluation requires at least one criterion; empty criteria cannot PASS",
                }
            )
        elif not hard_gate_passed:
            final_status = "FAIL"
        elif any(not c.passed for c in criteria):
            final_status = "FAIL"
        else:
            final_status = "PASS"

        # 8. Persist verdict & update artifact/task atomically with TOCTOU re-verification (DEFECT-06)
        with self.db.transaction() as conn:
            art = conn.execute("SELECT * FROM artifacts WHERE artifact_id = ?", (artifact_id,)).fetchone()
            if art is None or art["status"] != "SUBMITTED":
                raise ArtifactIntegrityError(
                    f"TOCTOU guard: artifact '{artifact_id}' is no longer SUBMITTED at verdict commit "
                    f"(status={art['status'] if art else 'MISSING'})"
                )
            task = conn.execute("SELECT * FROM tasks WHERE task_id = ?", (art["task_id"],)).fetchone()
            attempt = conn.execute("SELECT * FROM attempts WHERE attempt_id = ?", (art["attempt_id"],)).fetchone()
            if task is None or attempt is None:
                raise ArtifactIntegrityError("TOCTOU guard: artifact task or attempt missing at commit")
            if int(art["fencing_token"]) != int(task["current_fencing_token"]) or attempt["status"] in FENCED_ATTEMPT_STATES:
                raise StaleFencingTokenError(
                    f"TOCTOU guard: artifact '{artifact_id}' became stale/fenced before verdict commit"
                )
            if compute_file_sha256(art["file_path"]) != art["sha256"]:
                raise ArtifactIntegrityError(
                    f"TOCTOU guard: artifact '{artifact_id}' file SHA-256 changed before verdict commit"
                )
            conn.execute(
                """
                INSERT INTO audit_verdicts (
                    verdict_id, artifact_id, attempt_id, author_id, auditor_id,
                    auditor_run_id, status, hard_gate_passed, score, findings_json, created_at
                ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                """,
                (
                    verdict_id,
                    artifact_id,
                    art["attempt_id"],
                    art["producer_id"],
                    auditor_id,
                    auditor_run_id,
                    final_status,
                    1 if hard_gate_passed else 0,
                    score,
                    json.dumps(findings, sort_keys=True),
                    now,
                ),
            )

            if final_status == "PASS":
                conn.execute(
                    "UPDATE artifacts SET status = 'APPROVED', approval_scope = 'INTERNAL', updated_at = ? WHERE artifact_id = ?",
                    (now, artifact_id),
                )
                conn.execute(
                    """
                    UPDATE tasks
                    SET status = 'APPROVED', approved_artifact_id = ?,
                        reason = ?, next_action = 'publish_approved_artifact',
                        next_check_at = ?, updated_at = ?
                    WHERE task_id = ?
                    """,
                    (artifact_id, f"Independent Audit PASS ({verdict_id}) by {auditor_id}", utc_after(30), now, art["task_id"]),
                )
                StateDB.enqueue_outbox(
                    conn,
                    topic="ArtifactApproved",
                    payload={"task_id": art["task_id"], "artifact_id": artifact_id, "verdict_id": verdict_id},
                    idempotency_key=f"ArtifactApproved:{artifact_id}",
                )
            elif final_status == "FAIL":
                conn.execute(
                    "UPDATE artifacts SET status = 'REJECTED', updated_at = ? WHERE artifact_id = ?",
                    (now, artifact_id),
                )
                conn.execute(
                    """
                    UPDATE tasks
                    SET status = 'REWORK_REQUIRED',
                        reason = ?, next_action = 'route_to_rework_or_failover',
                        next_check_at = ?, updated_at = ?
                    WHERE task_id = ?
                    """,
                    (f"Independent Audit FAIL ({verdict_id}): {len(findings)} finding(s)", utc_after(30), now, art["task_id"]),
                )
                StateDB.enqueue_outbox(
                    conn,
                    topic="AuditFailed",
                    payload={
                        "task_id": art["task_id"],
                        "artifact_id": artifact_id,
                        "verdict_id": verdict_id,
                        "findings": findings,
                    },
                    idempotency_key=f"AuditFailed:{verdict_id}",
                )
            else:
                # BLOCKED / NOT_RUN / NOT_EVALUATED / INVALID_REFERENCE preserved honestly
                conn.execute(
                    """
                    UPDATE tasks
                    SET status = 'BLOCKED',
                        reason = ?, next_action = 'resolve_audit_evaluation_blocker',
                        next_check_at = ?, updated_at = ?
                    WHERE task_id = ?
                    """,
                    (f"Audit status={final_status} ({verdict_id})", utc_after(120), now, art["task_id"]),
                )

        return AuditEvaluationResult(
            verdict_id=verdict_id,
            artifact_id=artifact_id,
            status=final_status,
            hard_gate_passed=hard_gate_passed,
            score=score,
            findings=findings,
            rework_required=(final_status == "FAIL"),
        )

    def get_artifact_history(self, task_id: str, kind: Optional[str] = None) -> List[Dict[str, Any]]:
        """Return immutable versioned artifact lineage for a task (E04)."""
        if kind:
            return self.db.query_all(
                "SELECT * FROM artifacts WHERE task_id = ? AND kind = ? ORDER BY version ASC",
                (task_id, kind),
            )
        return self.db.query_all(
            "SELECT * FROM artifacts WHERE task_id = ? ORDER BY kind ASC, version ASC",
            (task_id,),
        )
