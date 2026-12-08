"""Transactional Handoff Engine & Handoff Watchdog for V4 Runtime (C01–C09).

Implements V4 Master Section 08.4 (AGENT_48 Hermes / AGENT_45 Atlas):
- Contract & SHA-256 artifact validation before releasing downstream dependencies (C03).
- Transactional handoff + outbox replay recovery with consumer deduplication (C04, C05).
- Consumer ACK + input integrity verification rejecting tampered/corrupted inputs (C06).
- Handoff Watchdog waking unstarted consumers and tracking SLA deadlines (C07, C09).
- Targeted upstream artifact revocation marking impacted downstream tasks for revalidation (C08).
"""

from __future__ import annotations

import json
from datetime import datetime
from typing import Any, Callable, Dict, List, Optional, Sequence

from .db import StateDB, V4RuntimeError, new_id, parse_utc, utc_after, utc_now
from .kernel import ArtifactIntegrityError, CompanyKernel, compute_file_sha256


class HandoffContractError(V4RuntimeError):
    """Raised when an artifact fails handoff contract verification (C03)."""


class HandoffEngine:
    """Manages verified, transactional, idempotent task-to-task handoffs."""

    def __init__(self, db: StateDB, kernel: CompanyKernel):
        self.db = db
        self.kernel = kernel

    def deliver_handoff(
        self,
        from_task_id: str,
        to_task_id: str,
        artifact_id: str,
        required_kinds: Optional[Sequence[str]] = None,
        ack_sla_seconds: int = 120,
    ) -> Dict[str, Any]:
        """Verify artifact contract + on-disk SHA-256 and create idempotent handoff + outbox event (C03)."""
        self.db.ping()
        now = utc_now()

        with self.db.transaction() as conn:
            art = conn.execute("SELECT * FROM artifacts WHERE artifact_id = ?", (artifact_id,)).fetchone()
            if art is None:
                raise HandoffContractError(f"Cannot deliver handoff: artifact '{artifact_id}' not found")
            if art["task_id"] != from_task_id:
                raise HandoffContractError(
                    f"Artifact '{artifact_id}' belongs to '{art['task_id']}', not '{from_task_id}'"
                )
            if art["status"] not in ("APPROVED", "PUBLISHED"):
                raise HandoffContractError(
                    f"Artifact '{artifact_id}' must be APPROVED/PUBLISHED before handoff (status={art['status']})"
                )
            if required_kinds and art["kind"] not in required_kinds:
                raise HandoffContractError(
                    f"Artifact kind '{art['kind']}' does not satisfy required kinds {list(required_kinds)}"
                )

            # Verify artifact file exists and SHA-256 matches recorded hash (C03)
            actual_sha = compute_file_sha256(art["file_path"])
            if actual_sha != art["sha256"]:
                raise ArtifactIntegrityError(
                    f"Artifact '{artifact_id}' SHA-256 mismatch at handoff delivery: "
                    f"expected {art['sha256']}, actual {actual_sha}"
                )

            ho_key = f"{from_task_id}:{artifact_id}:v{art['version']}:{to_task_id}"
            existing = conn.execute(
                "SELECT * FROM handoffs WHERE idempotency_key = ?", (ho_key,)
            ).fetchone()
            if existing is not None:
                return {"handoff": dict(existing), "created": False, "deduplicated": True}

            ho_id = new_id("HO")
            conn.execute(
                """
                INSERT INTO handoffs (
                    handoff_id, idempotency_key, from_task_id, to_task_id,
                    artifact_id, artifact_sha256, status, ack_deadline, created_at, updated_at
                ) VALUES (?, ?, ?, ?, ?, ?, 'DELIVERED', ?, ?, ?)
                """,
                (
                    ho_id,
                    ho_key,
                    from_task_id,
                    to_task_id,
                    artifact_id,
                    actual_sha,
                    utc_after(ack_sla_seconds),
                    now,
                    now,
                ),
            )
            StateDB.enqueue_outbox(
                conn,
                topic="HandoffDelivered",
                payload={
                    "handoff_id": ho_id,
                    "from_task_id": from_task_id,
                    "to_task_id": to_task_id,
                    "artifact_id": artifact_id,
                    "artifact_sha256": actual_sha,
                },
                idempotency_key=f"HandoffDelivered:{ho_key}",
            )

        ho_row = self.db.query_one("SELECT * FROM handoffs WHERE handoff_id = ?", (ho_id,))
        return {"handoff": ho_row, "created": True, "deduplicated": False}

    def replay_outbox_handoffs(
        self,
        consumer_id: str = "handoff_engine_consumer",
        on_handoff_delivered: Optional[Callable[[Dict[str, Any]], None]] = None,
    ) -> Dict[str, Any]:
        """Replay PENDING outbox events (e.g. after crash post-approval) without duplicating handoffs (C04, C05)."""
        delivered: List[str] = []

        def _handle_approved(payload: Dict[str, Any]) -> None:
            from_tid = payload["task_id"]
            art_id = payload["artifact_id"]
            downstream = self.db.query_all(
                "SELECT task_id, required_artifact_kind FROM task_dependencies WHERE depends_on_task_id = ?",
                (from_tid,),
            )
            for ds in downstream:
                req_k = [ds["required_artifact_kind"]] if ds["required_artifact_kind"] else None
                res = self.deliver_handoff(from_tid, ds["task_id"], art_id, required_kinds=req_k)
                if res["handoff"]:
                    delivered.append(str(res["handoff"]["handoff_id"]))

        def _handle_delivered(payload: Dict[str, Any]) -> None:
            ho_id = payload.get("handoff_id")
            if ho_id:
                delivered.append(str(ho_id))
            if on_handoff_delivered is not None:
                on_handoff_delivered(payload)

        stats = self.kernel.process_outbox(
            consumer_id=consumer_id,
            handlers={
                "ArtifactApproved": _handle_approved,
                "HandoffDelivered": _handle_delivered,
            },
        )
        return {**stats, "handoff_ids": delivered}

    def ack_and_validate_input(self, handoff_id: str, consumer_id: str) -> Dict[str, Any]:
        """Record consumer ACK, then validate artifact SHA-256 before execution (C06)."""
        self.kernel.ack_handoff(handoff_id)
        validation = self.kernel.validate_handoff_input(handoff_id)
        if not validation["valid"]:
            now = utc_now()
            ho = self.db.query_one("SELECT * FROM handoffs WHERE handoff_id = ?", (handoff_id,))
            with self.db.transaction() as conn:
                conn.execute(
                    """
                    INSERT INTO incidents (
                        incident_id, severity, category, task_id, summary, details_json, owner, status, created_at
                    ) VALUES (?, 'P1', 'HANDOFF_INPUT_DEFECT', ?, ?, ?, ?, 'OPEN', ?)
                    """,
                    (
                        new_id("INC"),
                        ho["to_task_id"] if ho else None,
                        f"Handoff {handoff_id} input corrupted after ACK by {consumer_id}",
                        json.dumps({"handoff_id": handoff_id, "reason": validation["reason"]}, sort_keys=True),
                        consumer_id,
                        now,
                    ),
                )
        return validation

    def mark_consumer_started(self, handoff_id: str) -> Dict[str, Any]:
        return self.kernel.mark_handoff_work_started(handoff_id)

    def revoke_upstream_artifact(self, artifact_id: str, reason: str, revoked_by: str) -> Dict[str, Any]:
        """Revoke upstream artifact and mark ONLY impacted downstream tasks for revalidation (C08)."""
        return self.kernel.revoke_artifact(artifact_id, reason=reason, revoked_by=revoked_by)

    def run_handoff_watchdog(
        self,
        wake_consumer_fn: Optional[Callable[[Dict[str, Any], Dict[str, Any]], Any]] = None,
        now_override: Optional[datetime] = None,
    ) -> Dict[str, Any]:
        """Detect unawakened consumers, un-ACKed overdue handoffs, and overdue tasks (C07, C09)."""
        self.db.ping()
        now_iso = now_override.strftime("%Y-%m-%dT%H:%M:%S.%fZ") if now_override else utc_now()
        now_dt = parse_utc(now_iso)

        woken_consumers: List[str] = []
        retried_unacked: List[str] = []
        overdue_tasks: List[str] = []

        # 1. Overdue PENDING/DELIVERED handoffs missing ACK -> replay event & optionally wake consumer
        unacked = self.db.query_all(
            "SELECT * FROM handoffs WHERE status IN ('PENDING','DELIVERED') AND ack_deadline IS NOT NULL"
        )
        for ho in unacked:
            if parse_utc(ho["ack_deadline"]) <= now_dt:
                retried_unacked.append(str(ho["handoff_id"]))
                with self.db.transaction() as conn:
                    StateDB.enqueue_outbox(
                        conn,
                        topic="HandoffDelivered",
                        payload={
                            "handoff_id": ho["handoff_id"],
                            "from_task_id": ho["from_task_id"],
                            "to_task_id": ho["to_task_id"],
                            "artifact_id": ho["artifact_id"],
                            "retry": True,
                        },
                        idempotency_key=f"HandoffRetry:{ho['handoff_id']}:{now_iso[:16]}",
                    )

        # 2. ACKED / INPUT_VALIDATED handoffs where consumer task is READY but hasn't started (C07)
        ready_unstarted = self.db.query_all(
            """
            SELECT h.*, t.status AS task_status
            FROM handoffs h
            JOIN tasks t ON t.task_id = h.to_task_id
            WHERE h.status IN ('PENDING','DELIVERED','ACKED','INPUT_VALIDATED')
              AND h.consumer_started_at IS NULL
              AND t.status = 'READY'
            """
        )
        for row in ready_unstarted:
            to_tid = str(row["to_task_id"])
            if wake_consumer_fn is not None:
                task_row = self.kernel.get_task(to_tid)
                wake_consumer_fn(task_row, dict(row))
                woken_consumers.append(to_tid)

        # 3. Overdue non-terminal tasks (past deadline) -> ensure incident + clear owner/next_action (C09)
        non_terminal = self.db.query_all(
            "SELECT * FROM tasks WHERE status NOT IN ('COMPLETED','CANCELLED','SUPERSEDED')"
        )
        for t in non_terminal:
            if parse_utc(t["deadline"]) <= now_dt:
                tid = str(t["task_id"])
                overdue_tasks.append(tid)
                existing_inc = self.db.query_one(
                    "SELECT incident_id FROM incidents WHERE task_id = ? AND category = 'SLA_OVERDUE' AND status = 'OPEN'",
                    (tid,),
                )
                if existing_inc is None:
                    with self.db.transaction() as conn:
                        conn.execute(
                            """
                            INSERT INTO incidents (
                                incident_id, severity, category, task_id, summary, details_json, owner, status, created_at
                            ) VALUES (?, 'P1', 'SLA_OVERDUE', ?, ?, ?, ?, 'OPEN', ?)
                            """,
                            (
                                new_id("INC"),
                                tid,
                                f"Task {tid} exceeded deadline {t['deadline']} in status {t['status']}",
                                json.dumps(
                                    {
                                        "status": t["status"],
                                        "reason": t["reason"],
                                        "next_action": t["next_action"],
                                        "next_check_at": t["next_check_at"],
                                    },
                                    sort_keys=True,
                                ),
                                str(t["owner"]),
                                now_iso,
                            ),
                        )

        return {
            "woken_consumers": woken_consumers,
            "retried_unacked_handoffs": retried_unacked,
            "overdue_tasks": overdue_tasks,
        }
