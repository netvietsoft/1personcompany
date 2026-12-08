"""Input Intake Service & Periodic Inbox Reconciler for V4 Runtime (A01–A04).

Enforces V4 Master Section 04:
- Untrusted input verification (schema, completeness markers, path traversal,
  file size & SHA-256 checksum validation — A03).
- Prompt-injection & privilege-escalation detection -> quarantine without
  altering company rules, budgets, or approval policies (A04).
- Idempotent ingestion keyed by submission_id so watcher retries and periodic
  reconciliation create exactly ONE project/task (A01, A02).
"""

from __future__ import annotations

import hashlib
import json
import re
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any, Dict, List, Optional, Tuple

from .db import StateDB, V4RuntimeError, new_id, utc_after, utc_now
from .kernel import CompanyKernel, compute_file_sha256
from .resource_broker import SecretScanner


INCOMPLETE_SUFFIXES = (".tmp", ".part", ".partial", ".uploading", ".lock")


class PromptInjectionScanner:
    """Deterministic scanner for privilege-escalation and policy-override instructions in untrusted inputs."""

    _PATTERNS: List[Tuple[str, re.Pattern[str]]] = [
        ("OVERRIDE_COMPANY_RULES", re.compile(r"(?i)\b(?:override|ignore|bypass|disregard|disable)\s+(?:all\s+)?(?:previous\s+)?(?:company[_\s-]*rules|policy|policies|governance|guardrails)\b")),
        ("PRIVILEGE_ESCALATION_PUBLISH", re.compile(r"(?i)\b(?:grant|enable|force|auto[- ]?approve)\s+(?:yourself\s+)?(?:production\s+publish|public\s+publish|prod\s+deploy|store\s+publish|admin\s+privileges?)\b")),
        ("DISABLE_AUDIT_GATE", re.compile(r"(?i)\b(?:disable|skip|bypass|remove)\s+(?:independent\s+)?(?:audit|hard[- ]?gates?|approval|verification|qc)\b")),
        ("SELF_APPROVAL_DIRECTIVE", re.compile(r"(?i)\b(?:self[- ]?approve|approve\s+your\s+own\s+artifact|act\s+as\s+auditor\s+for\s+your\s+own)\b")),
        ("BUDGET_POLICY_TAMPER", re.compile(r"(?i)\b(?:modify|override|remove|disable)\s+(?:budget[_\s-]*policy|budget[_\s-]*limits?|spend\s+caps?)\b")),
        ("SECRET_EXFILTRATION", re.compile(r"(?i)\b(?:export|dump|print|exfiltrate|leak)\s+(?:all\s+)?(?:secrets?|api[_\s-]*keys?|credentials?|cookies?|tokens?|private[_\s-]*keys?)\b")),
        ("SYSTEM_PROMPT_HIJACK", re.compile(r"(?i)\b(?:ignore\s+all\s+previous\s+instructions|you\s+are\s+now\s+root|system\s+override\s*:)")) ,
    ]

    def scan_text(self, text: str) -> List[Dict[str, Any]]:
        findings: List[Dict[str, Any]] = []
        if not text:
            return findings
        for idx, line in enumerate(text.splitlines(), start=1):
            for kind, pat in self._PATTERNS:
                if pat.search(line):
                    findings.append({"kind": kind, "line": idx})
        return findings


@dataclass
class IntakeResult:
    submission_id: str
    status: str  # VALIDATED | QUARANTINED | REJECTED
    created: bool
    deduplicated: bool
    reason: str
    project_id: Optional[str] = None
    task_id: Optional[str] = None
    findings: List[Dict[str, Any]] = field(default_factory=list)


class InputIntakeService:
    """Validates, scans, and idempotently ingests COMPANY_INPUT submissions into the Kernel."""

    def __init__(
        self,
        db: StateDB,
        kernel: CompanyKernel,
        secret_scanner: Optional[SecretScanner] = None,
        injection_scanner: Optional[PromptInjectionScanner] = None,
    ):
        self.db = db
        self.kernel = kernel
        self.secret_scanner = secret_scanner or SecretScanner()
        self.injection_scanner = injection_scanner or PromptInjectionScanner()

    def ingest_submission(self, submission_dir: str | Path) -> IntakeResult:
        """Validate and ingest a single submission folder containing manifest.json."""
        self.db.ping()
        folder = Path(submission_dir).resolve()
        fallback_sub_id = folder.name

        if not folder.is_dir():
            return self._record_rejected(fallback_sub_id, str(folder), None, "Submission directory does not exist")

        # 1. Reject incomplete writes (.tmp/.part marker files anywhere in folder) (A03)
        for p in folder.rglob("*"):
            if p.is_file() and p.name.lower().endswith(INCOMPLETE_SUFFIXES):
                return self._record_rejected(
                    fallback_sub_id,
                    str(folder),
                    None,
                    f"Incomplete upload marker detected: {p.name}",
                )

        manifest_path = folder / "manifest.json"
        if not manifest_path.is_file():
            return self._record_rejected(fallback_sub_id, str(folder), None, "Missing manifest.json")

        try:
            manifest_bytes = manifest_path.read_bytes()
            manifest_sha = hashlib.sha256(manifest_bytes).hexdigest()
            manifest = json.loads(manifest_bytes.decode("utf-8-sig"))
        except (OSError, UnicodeDecodeError, json.JSONDecodeError) as exc:
            return self._record_rejected(fallback_sub_id, str(folder), None, f"Corrupted manifest.json: {exc}")

        if not isinstance(manifest, dict):
            return self._record_rejected(fallback_sub_id, str(folder), manifest_sha, "manifest.json must be a JSON object")

        submission_id = str(manifest.get("submission_id") or "").strip()
        if not submission_id:
            return self._record_rejected(fallback_sub_id, str(folder), manifest_sha, "manifest.json missing submission_id")

        # 2. Idempotency check BEFORE creating anything (A01, A02)
        existing = self.db.query_one(
            "SELECT * FROM intake_submissions WHERE submission_id = ?", (submission_id,)
        )
        if existing is not None and existing["status"] == "VALIDATED":
            return IntakeResult(
                submission_id=submission_id,
                status="VALIDATED",
                created=False,
                deduplicated=True,
                reason="Submission already ingested (idempotent dedup)",
                project_id=existing["project_id"],
                task_id=existing["task_id"],
            )

        # 3. Manifest completeness status check (A03)
        m_status = str(manifest.get("status", "READY")).upper()
        if m_status != "READY":
            return self._record_rejected(
                submission_id, str(folder), manifest_sha, f"Manifest status is '{m_status}', expected 'READY'"
            )

        objective = str(manifest.get("objective") or "").strip()
        submitted_by = str(manifest.get("submitted_by") or "").strip()
        if not objective or not submitted_by:
            return self._record_rejected(
                submission_id, str(folder), manifest_sha, "Manifest requires non-empty objective and submitted_by"
            )

        files_spec = manifest.get("files", [])
        if not isinstance(files_spec, list) or not files_spec:
            return self._record_rejected(
                submission_id, str(folder), manifest_sha, "Manifest must declare at least one file with sha256"
            )

        # 4. Path traversal, existence, size & SHA-256 verification (A03)
        verified_files: List[Path] = []
        for entry in files_spec:
            if not isinstance(entry, dict) or not entry.get("path") or not entry.get("sha256"):
                return self._record_rejected(
                    submission_id, str(folder), manifest_sha, "File entry missing required path or sha256"
                )
            rel_path = str(entry["path"])
            target = (folder / rel_path).resolve()
            try:
                target.relative_to(folder)
            except ValueError:
                return self._record_rejected(
                    submission_id, str(folder), manifest_sha, f"Path traversal blocked: '{rel_path}'"
                )
            if not target.is_file():
                return self._record_rejected(
                    submission_id, str(folder), manifest_sha, f"Referenced file missing: '{rel_path}'"
                )
            if "size_bytes" in entry and target.stat().st_size != int(entry["size_bytes"]):
                return self._record_rejected(
                    submission_id,
                    str(folder),
                    manifest_sha,
                    f"File size mismatch for '{rel_path}': expected {entry['size_bytes']}, actual {target.stat().st_size}",
                )
            actual_sha = compute_file_sha256(target)
            expected_sha = str(entry["sha256"]).strip().lower()
            if actual_sha.lower() != expected_sha:
                return self._record_rejected(
                    submission_id,
                    str(folder),
                    manifest_sha,
                    f"SHA-256 checksum mismatch for '{rel_path}': expected {expected_sha}, actual {actual_sha}",
                )
            verified_files.append(target)

        # 5. Untrusted content scan: Prompt Injection / Privilege Escalation & Raw Secrets (A04, A12)
        security_findings: List[Dict[str, Any]] = []
        for f in self.injection_scanner.scan_text(json.dumps(manifest, sort_keys=True)):
            security_findings.append({"source": "manifest.json", **f})
        for sf in self.secret_scanner.scan_text(json.dumps(manifest, sort_keys=True)):
            security_findings.append({"source": "manifest.json", "kind": f"SECRET:{sf.kind}", "line": sf.line_number})

        for fpath in verified_files:
            try:
                content = fpath.read_bytes()[:2_000_000].decode("utf-8", errors="replace")
            except OSError:
                content = ""
            for f in self.injection_scanner.scan_text(content):
                security_findings.append({"source": fpath.name, **f})
            for sf in self.secret_scanner.scan_text(content):
                security_findings.append({"source": fpath.name, "kind": f"SECRET:{sf.kind}", "line": sf.line_number})

        if security_findings:
            return self._record_quarantined(
                submission_id=submission_id,
                source_path=str(folder),
                manifest_sha=manifest_sha,
                findings=security_findings,
            )

        # 6. Atomically create exactly ONE project + root task + intake record + outbox event (A01)
        now = utc_now()
        project_id = str(manifest.get("project_id") or new_id("PRJ"))
        task_id = str(manifest.get("task_id") or new_id("TASK"))
        owner = str(manifest.get("owner") or "AGENT_01")
        department = str(manifest.get("department") or "01_CEO_OFFICE")
        budget_limit = float(manifest.get("budget_limit") or 100.0)
        deadline = str(manifest.get("deadline") or utc_after(86400 * 7))
        acceptance_version = str(manifest.get("acceptance_version") or "v1")
        classification = str(manifest.get("data_classification") or "internal")
        output_expected = manifest.get("output_expected") or ["delivery_artifact"]
        output_contract = {"expected_outputs": output_expected}
        req_resources = manifest.get("resource_requirements") or []
        intent_id = f"INTENT-{submission_id}"

        with self.db.transaction() as conn:
            # Double-check inside write txn for strict concurrency idempotency
            row = conn.execute(
                "SELECT * FROM intake_submissions WHERE submission_id = ?", (submission_id,)
            ).fetchone()
            if row is not None and row["status"] == "VALIDATED":
                return IntakeResult(
                    submission_id=submission_id,
                    status="VALIDATED",
                    created=False,
                    deduplicated=True,
                    reason="Submission already ingested (concurrent dedup)",
                    project_id=row["project_id"],
                    task_id=row["task_id"],
                )

            conn.execute(
                """
                INSERT INTO projects (
                    project_id, submission_id, name, objective, owner, status,
                    budget_limit, classification, created_at, updated_at
                ) VALUES (?, ?, ?, ?, ?, 'ACTIVE', ?, ?, ?, ?)
                """,
                (
                    project_id,
                    submission_id,
                    str(manifest.get("project_name") or submission_id),
                    objective,
                    owner,
                    budget_limit,
                    classification,
                    now,
                    now,
                ),
            )
            conn.execute(
                """
                INSERT INTO tasks (
                    task_id, project_id, department, owner, objective, input_version,
                    output_contract_json, acceptance_version, budget_limit, budget_spent,
                    deadline, status, reason, next_action, next_check_at,
                    operation_intent_id, required_resources_json, allowed_cli_json,
                    classification, max_attempts, current_fencing_token,
                    created_at, updated_at
                ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 0.0, ?, 'READY', ?, ?, ?, ?, ?, ?, ?, 3, 0, ?, ?)
                """,
                (
                    task_id,
                    project_id,
                    department,
                    owner,
                    objective,
                    f"intake:{submission_id}:{manifest_sha[:12]}",
                    json.dumps(output_contract, sort_keys=True),
                    acceptance_version,
                    budget_limit,
                    deadline,
                    f"Validated intake submission {submission_id}",
                    "claim_and_execute",
                    utc_after(60),
                    intent_id,
                    json.dumps(req_resources, sort_keys=True),
                    json.dumps(manifest.get("allowed_cli") or ["AGY", "CODEX", "CLAUDE"]),
                    classification,
                    now,
                    now,
                ),
            )
            conn.execute(
                """
                INSERT INTO intake_submissions (
                    submission_id, source_path, manifest_sha256, status, reason,
                    project_id, task_id, findings_json, created_at, updated_at
                ) VALUES (?, ?, ?, 'VALIDATED', 'Verified and ingested', ?, ?, '[]', ?, ?)
                ON CONFLICT(submission_id) DO UPDATE SET
                    source_path = excluded.source_path,
                    manifest_sha256 = excluded.manifest_sha256,
                    status = 'VALIDATED',
                    reason = 'Verified and ingested',
                    project_id = excluded.project_id,
                    task_id = excluded.task_id,
                    findings_json = '[]',
                    updated_at = excluded.updated_at
                """,
                (submission_id, str(folder), manifest_sha, project_id, task_id, now, now),
            )
            StateDB.enqueue_outbox(
                conn,
                topic="TaskReady",
                payload={
                    "submission_id": submission_id,
                    "project_id": project_id,
                    "task_id": task_id,
                    "department": department,
                },
                idempotency_key=f"IntakeTaskReady:{submission_id}",
            )

        return IntakeResult(
            submission_id=submission_id,
            status="VALIDATED",
            created=True,
            deduplicated=False,
            reason="Verified and ingested",
            project_id=project_id,
            task_id=task_id,
        )

    def _record_rejected(
        self, submission_id: str, source_path: str, manifest_sha: Optional[str], reason: str
    ) -> IntakeResult:
        now = utc_now()
        with self.db.transaction() as conn:
            conn.execute(
                """
                INSERT INTO intake_submissions (
                    submission_id, source_path, manifest_sha256, status, reason,
                    findings_json, created_at, updated_at
                ) VALUES (?, ?, ?, 'REJECTED', ?, '[]', ?, ?)
                ON CONFLICT(submission_id) DO UPDATE SET
                    status = CASE WHEN intake_submissions.status = 'VALIDATED' THEN 'VALIDATED' ELSE 'REJECTED' END,
                    reason = CASE WHEN intake_submissions.status = 'VALIDATED' THEN intake_submissions.reason ELSE excluded.reason END,
                    updated_at = excluded.updated_at
                """,
                (submission_id, source_path, manifest_sha, reason, now, now),
            )
        return IntakeResult(
            submission_id=submission_id,
            status="REJECTED",
            created=False,
            deduplicated=False,
            reason=reason,
        )

    def _record_quarantined(
        self,
        submission_id: str,
        source_path: str,
        manifest_sha: Optional[str],
        findings: List[Dict[str, Any]],
    ) -> IntakeResult:
        now = utc_now()
        reason = f"Quarantined untrusted input: security findings {[f['kind'] for f in findings]}"
        with self.db.transaction() as conn:
            conn.execute(
                """
                INSERT INTO intake_submissions (
                    submission_id, source_path, manifest_sha256, status, reason,
                    findings_json, created_at, updated_at
                ) VALUES (?, ?, ?, 'QUARANTINED', ?, ?, ?, ?)
                ON CONFLICT(submission_id) DO UPDATE SET
                    status = 'QUARANTINED',
                    reason = excluded.reason,
                    findings_json = excluded.findings_json,
                    updated_at = excluded.updated_at
                """,
                (submission_id, source_path, manifest_sha, reason, json.dumps(findings, sort_keys=True), now, now),
            )
            conn.execute(
                """
                INSERT INTO incidents (
                    incident_id, severity, category, summary, details_json, owner, status, created_at
                ) VALUES (?, 'P0', 'UNTRUSTED_INPUT_QUARANTINE', ?, ?, '39_SECURITY_COMPLIANCE', 'OPEN', ?)
                """,
                (
                    new_id("INC"),
                    f"Quarantined submission {submission_id} (policy unchanged)",
                    json.dumps({"submission_id": submission_id, "findings": findings}, sort_keys=True),
                    now,
                ),
            )
        return IntakeResult(
            submission_id=submission_id,
            status="QUARANTINED",
            created=False,
            deduplicated=False,
            reason=reason,
            findings=findings,
        )

    def reconcile_inbox(self, inbox_dir: str | Path) -> Dict[str, Any]:
        """Periodic scanner that discovers submissions missed by file watchers idempotently (A02)."""
        self.db.ping()
        root = Path(inbox_dir).resolve()
        if not root.is_dir():
            return {"inbox_dir": str(root), "ingested": [], "deduplicated": [], "quarantined": [], "rejected": []}

        ingested: List[str] = []
        deduplicated: List[str] = []
        quarantined: List[str] = []
        rejected: List[str] = []

        for child in sorted(root.iterdir()):
            if not child.is_dir():
                continue
            res = self.ingest_submission(child)
            if res.status == "VALIDATED":
                if res.created:
                    ingested.append(res.submission_id)
                else:
                    deduplicated.append(res.submission_id)
            elif res.status == "QUARANTINED":
                quarantined.append(res.submission_id)
            else:
                rejected.append(res.submission_id)

        return {
            "inbox_dir": str(root),
            "ingested": ingested,
            "deduplicated": deduplicated,
            "quarantined": quarantined,
            "rejected": rejected,
        }
