"""Output Publisher & Final Delivery Report Builder (AGENT_48 Hermes — E05–E09).

Enforces V4 Master Section 07 & COMPANY_RULES R26–R28:
- ONLY Output Publisher produces official final delivery bundles and FINAL_REPORTs.
- Every included artifact MUST hold an APPROVED/PUBLISHED state with a PASS audit
  verdict (`hard_gate_passed = 1`), verified on-disk SHA-256, and clean SecretScanner scan.
- INTERNAL approvals never auto-publish PUBLIC without explicit PUBLIC_PUBLISH approval.
- Writes canonical product bundle + DELIVERY_MANIFEST.json + FINAL_REPORT.json / .md
  containing real KPI actuals/evidence, CLI attempt & failover lineage, cost ledger
  (explicitly tagged MEASURED / ESTIMATED / UNKNOWN), and known issues.
"""

from __future__ import annotations

import json
import shutil
from pathlib import Path
from typing import Any, Dict, List, Optional, Sequence

from .db import StateDB, V4RuntimeError, utc_now
from .kernel import (
    ArtifactIntegrityError,
    CompanyKernel,
    SecretLeakError,
    UnauthorizedPublishError,
    compute_file_sha256,
)
from .resource_broker import SecretScanner


class PublishGateError(V4RuntimeError):
    """Raised when an artifact fails pre-publish audit or integrity checks."""


class OutputPublisher:
    """Authoritative Output Publisher (AGENT_48 Hermes)."""

    def __init__(
        self,
        db: StateDB,
        kernel: CompanyKernel,
        scanner: Optional[SecretScanner] = None,
    ):
        self.db = db
        self.kernel = kernel
        self.scanner = scanner or SecretScanner()

    def publish_final_package(
        self,
        project_id: str,
        release_version: str,
        artifact_ids: Sequence[str],
        output_root: str | Path,
        publisher_id: str = "AGENT_48",
        approval_scope: str = "INTERNAL",
        approval_id: Optional[str] = None,
        kpi_records: Optional[Sequence[Dict[str, Any]]] = None,
        known_issues: Optional[Sequence[str]] = None,
        staging_tag: str = "STAGING_INTERNAL",
    ) -> Dict[str, Any]:
        """Verify all gates and publish canonical deliverables + FINAL_REPORT."""
        self.db.ping()
        if not artifact_ids:
            raise PublishGateError("Cannot publish empty artifact list")

        project = self.kernel.get_project(project_id)
        verified_items: List[Dict[str, Any]] = []

        # 1. Pre-flight verification of EVERY artifact before creating delivery bundle
        for art_id in artifact_ids:
            art = self.db.query_one("SELECT * FROM artifacts WHERE artifact_id = ?", (art_id,))
            if art is None:
                raise ArtifactIntegrityError(f"Artifact not found: {art_id}")
            if art["status"] not in ("APPROVED", "PUBLISHED"):
                raise PublishGateError(
                    f"Artifact '{art_id}' is not APPROVED/PUBLISHED (status={art['status']})"
                )
            verdict = self.db.query_one(
                """
                SELECT * FROM audit_verdicts
                WHERE artifact_id = ? AND status = 'PASS' AND hard_gate_passed = 1
                ORDER BY created_at DESC LIMIT 1
                """,
                (art_id,),
            )
            if verdict is None:
                raise PublishGateError(
                    f"Artifact '{art_id}' lacks an independent PASS verdict with hard_gate_passed=1 (E01)"
                )

            actual_sha = compute_file_sha256(art["file_path"])
            if actual_sha != art["sha256"]:
                raise ArtifactIntegrityError(
                    f"Artifact '{art_id}' SHA-256 mismatch before final publish"
                )

            leaks = self.scanner.scan_file(art["file_path"])
            if leaks:
                raise SecretLeakError(
                    f"Output Publisher blocked '{art_id}': secret/PII leak {[f.kind for f in leaks]}"
                )

            # Transition APPROVED -> PUBLISHED via Kernel, OR promote INTERNAL -> PUBLIC atomically (DEFECT-01)!
            if art["status"] == "APPROVED":
                self.kernel.publish_artifact(
                    art_id, publisher_id=publisher_id, approval_scope=approval_scope, approval_id=approval_id
                )
            elif approval_scope == "PUBLIC" and art["approval_scope"] != "PUBLIC":
                self.kernel.promote_artifact_to_public(
                    art_id, publisher_id=publisher_id, approval_id=approval_id
                )
            elif approval_scope == "INTERNAL":
                task_row = self.kernel.get_task(str(art["task_id"]))
                estop = self.kernel.is_task_under_emergency_stop(task_row)
                if estop is not None:
                    from .kernel import EmergencyStopActiveError
                    raise EmergencyStopActiveError(
                        f"Publish blocked by emergency stop '{estop['control_id']}' (scope={estop['scope']})"
                    )
            # Re-read updated artifact so manifest reflects live committed DB state
            art = self.db.query_one("SELECT * FROM artifacts WHERE artifact_id = ?", (art_id,)) or art

            verified_items.append({"artifact": art, "verdict": verdict, "sha256": actual_sha})

        # 2. Assemble canonical delivery bundle directory
        bundle_dir = (Path(output_root).resolve() / project_id / release_version).resolve()
        art_out_dir = bundle_dir / "ARTIFACTS"
        art_out_dir.mkdir(parents=True, exist_ok=True)

        canonical_refs: List[Dict[str, Any]] = []
        for item in verified_items:
            art = item["artifact"]
            src = Path(art["file_path"])
            dest_name = f"{art['artifact_id']}_v{art['version']}_{src.name}"
            dest = art_out_dir / dest_name
            shutil.copy2(src, dest)
            copied_sha = compute_file_sha256(dest)
            if copied_sha != item["sha256"]:
                raise ArtifactIntegrityError(f"Copied artifact '{dest}' checksum mismatch")
            canonical_refs.append(
                {
                    "artifact_id": art["artifact_id"],
                    "task_id": art["task_id"],
                    "attempt_id": art["attempt_id"],
                    "kind": art["kind"],
                    "version": art["version"],
                    "canonical_file": f"ARTIFACTS/{dest_name}",
                    "department_ref": f"canonical://{project_id}/{art['artifact_id']}/v{art['version']}",
                    "project_ref": f"canonical://{project_id}/{art['artifact_id']}/v{art['version']}",
                    "company_ref": f"canonical://{project_id}/{art['artifact_id']}/v{art['version']}",
                    "sha256": copied_sha,
                    "audit_verdict_id": item["verdict"]["verdict_id"],
                    "auditor_id": item["verdict"]["auditor_id"],
                    "approval_scope": approval_scope,
                }
            )

        # 3. Aggregate real DB evidence for FINAL_REPORT (E06, G08)
        tasks = self.db.query_all("SELECT * FROM tasks WHERE project_id = ? ORDER BY created_at ASC", (project_id,))
        task_ids = [t["task_id"] for t in tasks]
        attempts = (
            self.db.query_all(
                f"SELECT * FROM attempts WHERE task_id IN ({','.join('?' for _ in task_ids)}) ORDER BY started_at ASC",
                tuple(task_ids),
            )
            if task_ids
            else []
        )
        failovers = (
            self.db.query_all(
                f"SELECT * FROM failover_events WHERE task_id IN ({','.join('?' for _ in task_ids)}) ORDER BY created_at ASC",
                tuple(task_ids),
            )
            if task_ids
            else []
        )
        costs = (
            self.db.query_all(
                f"SELECT * FROM cost_ledger WHERE task_id IN ({','.join('?' for _ in task_ids)}) ORDER BY recorded_at ASC",
                tuple(task_ids),
            )
            if task_ids
            else []
        )
        incidents = (
            self.db.query_all(
                f"SELECT * FROM incidents WHERE task_id IN ({','.join('?' for _ in task_ids)}) ORDER BY created_at ASC",
                tuple(task_ids),
            )
            if task_ids
            else []
        )

        cost_summary = {
            "total_usd": round(sum(float(c["cost_usd"]) for c in costs), 6),
            "measured_entries": sum(1 for c in costs if c["measurement_status"] == "MEASURED"),
            "estimated_entries": sum(1 for c in costs if c["measurement_status"] == "ESTIMATED"),
            "unknown_entries": sum(1 for c in costs if c["measurement_status"] == "UNKNOWN"),
            "entries": costs,
        }

        now = utc_now()
        manifest = {
            "schema_version": 1,
            "project_id": project_id,
            "release_version": release_version,
            "staging_tag": staging_tag,
            "approval_scope": approval_scope,
            "publisher_id": publisher_id,
            "published_at": now,
            "canonical_artifacts": canonical_refs,
        }
        final_report = {
            "schema_version": 1,
            "project_id": project_id,
            "project_name": project["name"],
            "objective": project["objective"],
            "release_version": release_version,
            "release_state": "PUBLISHED_PUBLIC" if approval_scope == "PUBLIC" else f"INTERNAL_{staging_tag}",
            "publisher_id": publisher_id,
            "generated_at": now,
            "kpi_actuals": list(kpi_records or []),
            "canonical_artifacts": canonical_refs,
            "tasks_summary": [
                {"task_id": t["task_id"], "status": t["status"], "owner": t["owner"], "approved_artifact_id": t["approved_artifact_id"]}
                for t in tasks
            ],
            "cli_attempts": [
                {
                    "attempt_id": a["attempt_id"],
                    "task_id": a["task_id"],
                    "provider_id": a["provider_id"],
                    "status": a["status"],
                    "fencing_token": a["fencing_token"],
                    "exit_code": a["exit_code"],
                    "error_class": a["error_class"],
                }
                for a in attempts
            ],
            "failover_history": failovers,
            "cost_ledger": cost_summary,
            "incidents_count": len(incidents),
            "known_issues": list(known_issues or []),
        }

        # Redact final JSON before writing so zero secret/PII ever leaks into reports
        manifest = self.scanner.redact_obj(manifest)
        final_report = self.scanner.redact_obj(final_report)

        manifest_path = bundle_dir / "DELIVERY_MANIFEST.json"
        report_json_path = bundle_dir / "FINAL_REPORT.json"
        report_md_path = bundle_dir / "FINAL_REPORT.md"

        manifest_path.write_text(json.dumps(manifest, indent=2, ensure_ascii=False), encoding="utf-8")
        report_json_path.write_text(json.dumps(final_report, indent=2, ensure_ascii=False), encoding="utf-8")
        report_md_path.write_text(self._render_markdown(final_report), encoding="utf-8")

        return {
            "bundle_dir": str(bundle_dir),
            "manifest_path": str(manifest_path),
            "final_report_json": str(report_json_path),
            "final_report_md": str(report_md_path),
            "manifest": manifest,
            "final_report": final_report,
        }

    @staticmethod
    def _render_markdown(report: Dict[str, Any]) -> str:
        lines = [
            f"# FINAL REPORT — {report['project_id']} ({report['release_version']})",
            "",
            f"- **Objective**: {report['objective']}",
            f"- **Release State**: `{report['release_state']}`",
            f"- **Publisher**: `{report['publisher_id']}`",
            f"- **Generated At**: `{report['generated_at']}`",
            "",
            "## Canonical Artifacts",
        ]
        for a in report["canonical_artifacts"]:
            lines.append(
                f"- `{a['artifact_id']}` v{a['version']} (`{a['kind']}`) — SHA-256: `{a['sha256']}` | Auditor: `{a['auditor_id']}`"
            )
        lines.extend(["", "## CLI Attempts & Failovers"])
        for att in report["cli_attempts"]:
            lines.append(
                f"- `{att['attempt_id']}` ({att['task_id']}) via `{att['provider_id']}` -> `{att['status']}` (token={att['fencing_token']}, exit={att['exit_code']}, err={att['error_class']})"
            )
        cost = report["cost_ledger"]
        lines.extend(
            [
                "",
                "## Cost Ledger",
                f"- Total USD: `{cost['total_usd']}` (MEASURED={cost['measured_entries']}, ESTIMATED={cost['estimated_entries']}, UNKNOWN={cost['unknown_entries']})",
                "",
                "## Known Issues",
            ]
        )
        for ki in report["known_issues"] or ["None recorded."]:
            lines.append(f"- {ki}")
        return "\n".join(lines) + "\n"
