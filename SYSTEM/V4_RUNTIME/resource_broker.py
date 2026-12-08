"""Resource Broker, Access Control Gateway, and Secret/PII Redaction Engine.

Implements ADR-001 and V4 Master Section 05 (AGENT_47 Harbor):
- Hierarchical resource catalog (company/department/project/task/attempt) synced
  from COMPANY_RESOURCES/00_RESOURCE_CATALOG/resources.json without raw secrets.
- Exclusive locks (e.g. DEVICE-ANDROID-A50S) and shareable concurrency/quota limits.
- Credential expiry/revocation checks, scope ACLs, dev-vs-prod isolation, and
  explicit approval checks for production/ads/store mutations.
- All-or-nothing transactional acquire/rollback + automatic wake-up of
  WAITING_RESOURCE tasks upon resource release or expiry reclaim.
- Secret/PII scanner & redactor preventing leaks in logs, prompts, metadata,
  checkpoints, and submitted artifacts.
"""

from __future__ import annotations

import json
import re
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any, Dict, Iterable, List, Optional, Sequence, Tuple

from .db import StateDB, V4RuntimeError, new_id, parse_utc, utc_after, utc_now


class ResourceBrokerError(V4RuntimeError):
    """Base error for resource broker operations."""


class SecretInRegistryError(ResourceBrokerError):
    """Raised when raw secrets/credentials are submitted to metadata registries."""


class ScopeViolationError(ResourceBrokerError):
    """Raised when a caller attempts to access an out-of-scope or forbidden resource."""


class UnauthorizedProductionWriteError(ResourceBrokerError):
    """Raised when production/ads/store write lacks explicit valid approval."""


@dataclass(frozen=True)
class SecretFinding:
    kind: str
    line_number: int
    masked_preview: str


class SecretScanner:
    """Deterministic regex + canary detector and redactor for secrets and PII."""

    _PATTERNS: List[Tuple[str, re.Pattern[str]]] = [
        ("PEM_PRIVATE_KEY", re.compile(r"-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z0-9 ]*PRIVATE KEY-----")),
        ("PEM_KEY_HEADER", re.compile(r"-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----")),
        ("ANTHROPIC_API_KEY", re.compile(r"\bsk-ant-[A-Za-z0-9_-]{12,}\b")),
        ("OPENAI_API_KEY", re.compile(r"\bsk-(?:proj-|live-|test-)?[A-Za-z0-9_-]{16,}\b")),
        ("GOOGLE_API_KEY", re.compile(r"\bAIza[0-9A-Za-z_-]{20,}\b")),
        ("AWS_ACCESS_KEY", re.compile(r"\bAKIA[0-9A-Z]{16}\b")),
        ("GITHUB_TOKEN", re.compile(r"\bgh[pousr]_[A-Za-z0-9]{20,}\b")),
        ("SLACK_TOKEN", re.compile(r"\bxox[baprs]-[A-Za-z0-9-]{10,}\b")),
        ("JWT_TOKEN", re.compile(r"\beyJ[A-Za-z0-9_-]{10,}\.eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\b")),
        ("BEARER_TOKEN", re.compile(r"(?i)\b(?:authorization\s*[:=]\s*)?bearer\s+[A-Za-z0-9._~+/=-]{12,}")),
        (
            "SESSION_COOKIE",
            re.compile(
                r"(?i)(?:^|(?<=[^A-Za-z0-9_]))(?:[A-Za-z0-9_]*_)?"
                r"(?:set-cookie|cookie|sessionid|session_token|auth_cookie|sid_cookie)"
                r"\s*[:=]\s*['\"]?(?!\[REDACTED|vault://)[^\s;,'\"]{8,}['\"]?"
            ),
        ),
        (
            "CREDENTIAL_ASSIGNMENT",
            re.compile(
                r"(?i)(?:^|(?<=[^A-Za-z0-9_]))(?:[A-Za-z0-9_]*_)?"
                r"(?:password|passwd|secret_key|secret_access_key|api_key|auth_token|access_token|"
                r"refresh_token|client_secret|signing_password|private_key|otp_code|recovery_code)"
                r"\s*[:=]\s*['\"]?(?!\[REDACTED|vault://|null\b|none\b)[A-Za-z0-9!@#$%^&*._~+/=-]{6,}['\"]?"
            ),
        ),
    ]

    def __init__(self, extra_canaries: Optional[Iterable[str]] = None):
        self._canaries: List[str] = []
        if extra_canaries:
            for c in extra_canaries:
                self.register_canary(c)

    def register_canary(self, value: str) -> None:
        """Register a synthetic secret/cookie canary for leak detection tests (A12)."""
        cleaned = value.strip()
        if len(cleaned) >= 6 and cleaned not in self._canaries:
            self._canaries.append(cleaned)

    def scan_text(self, text: str) -> List[SecretFinding]:
        """Return findings without ever echoing raw secret values."""
        findings: List[SecretFinding] = []
        if not text:
            return findings

        for idx, line in enumerate(text.splitlines(), start=1):
            for kind, pat in self._PATTERNS:
                if pat.search(line):
                    findings.append(SecretFinding(kind=kind, line_number=idx, masked_preview=f"[REDACTED:{kind}]"))
            for canary in self._canaries:
                if canary in line:
                    findings.append(SecretFinding(kind="CANARY_SECRET", line_number=idx, masked_preview="[REDACTED:CANARY_SECRET]"))
        # Also catch multiline PEM private keys across line boundaries
        if "PRIVATE KEY-----" in text and not any(f.kind.startswith("PEM_") for f in findings):
            findings.append(SecretFinding(kind="PEM_PRIVATE_KEY", line_number=1, masked_preview="[REDACTED:PEM_PRIVATE_KEY]"))
        return findings

    def redact_text(self, text: str) -> str:
        """Redact all detected secret patterns and registered canaries."""
        if not text:
            return text
        redacted = text
        for canary in self._canaries:
            if canary in redacted:
                redacted = redacted.replace(canary, "[REDACTED:CANARY_SECRET]")
        for kind, pat in self._PATTERNS:
            redacted = pat.sub(f"[REDACTED:{kind}]", redacted)
        return redacted

    def redact_obj(self, obj: Any) -> Any:
        """Recursively redact strings inside nested dicts/lists."""
        if isinstance(obj, str):
            return self.redact_text(obj)
        if isinstance(obj, list):
            return [self.redact_obj(item) for item in obj]
        if isinstance(obj, dict):
            return {k: self.redact_obj(v) for k, v in obj.items()}
        return obj

    def scan_file(self, path: str | Path, max_bytes: int = 2_000_000) -> List[SecretFinding]:
        file_path = Path(path)
        if not file_path.is_file():
            return []
        raw = file_path.read_bytes()[:max_bytes]
        text = raw.decode("utf-8", errors="replace")
        return self.scan_text(text)


@dataclass
class AllocationResult:
    granted: bool
    status: str  # GRANTED | WAITING_RESOURCE | WAITING_AUTHORIZATION
    reason: str
    reservations: List[Dict[str, Any]] = field(default_factory=list)
    grant_refs: List[Dict[str, Any]] = field(default_factory=list)
    missing_or_blocked: List[str] = field(default_factory=list)


_WRITE_OPERATIONS = {"write", "mutate", "deploy", "publish", "delete", "ads_write", "store_publish", "billing_write"}
_APPROVAL_REQUIRED_OPS = {"ads_write", "store_publish", "production_write", "production_deploy", "billing_write"}
_SENSITIVE_KINDS = {"ads_account", "store_account", "play_console", "app_store", "billing", "production_firebase"}


class ResourceBroker:
    """Authoritative V4 Resource Broker backed by StateDB."""

    def __init__(self, db: StateDB, scanner: Optional[SecretScanner] = None):
        self.db = db
        self.scanner = scanner or SecretScanner()

    def sync_catalog_from_file(self, catalog_path: str | Path) -> List[str]:
        """Import company resource catalog metadata without raw secrets."""
        path = Path(catalog_path)
        if not path.is_file():
            raise ResourceBrokerError(f"Resource catalog file not found: {path}")
        raw_text = path.read_text(encoding="utf-8-sig")
        findings = self.scanner.scan_text(raw_text)
        if findings:
            raise SecretInRegistryError(
                f"Refusing to sync catalog {path}: detected raw secret patterns "
                f"{[f.kind for f in findings]}"
            )
        data = json.loads(raw_text)
        items = data.get("resources", [])
        synced: List[str] = []
        now = utc_now()
        with self.db.transaction() as conn:
            for item in items:
                res_id = str(item["id"])
                kind = str(item.get("kind", "generic"))
                owner = str(item.get("owner", "38_RESOURCE_MANAGEMENT"))
                alloc_raw = str(item.get("allocation", "shareable")).lower()
                allocation_mode = "exclusive" if "exclusive" in alloc_raw or kind == "android_device" else "shareable"
                max_conc = 1 if allocation_mode == "exclusive" else int(item.get("max_concurrency", 4))
                scope_raw = str(item.get("scope", "company"))
                if scope_raw in ("development", "local_development", "source_derived_guidance"):
                    scope_level = "company"
                    scope_target = "COMPANY"
                    env = "development"
                else:
                    scope_level = "project" if scope_raw.upper().startswith("NEXTAI") else "company"
                    scope_target = scope_raw if scope_level == "project" else "COMPANY"
                    env = "development"

                catalog_health = str(item.get("health", "REGISTERED")).upper()
                health_status = "AVAILABLE" if catalog_health in ("AVAILABLE", "OBSERVED_DURING_MIGRATION") else "REGISTERED"
                cred_ref = item.get("credential_ref")
                cred_status = "ACTIVE" if cred_ref else "NONE"
                capabilities = self._infer_capabilities(res_id, kind)

                conn.execute(
                    """
                    INSERT INTO resources (
                        resource_id, kind, owner, scope_level, scope_target, environment,
                        allocation_mode, max_concurrency, quota_limit, quota_used,
                        health_status, credential_status, credential_expires_at,
                        secret_ref, capabilities_json, metadata_json, updated_at
                    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, NULL, 0, ?, ?, NULL, ?, ?, ?, ?)
                    ON CONFLICT(resource_id) DO UPDATE SET
                        kind = excluded.kind,
                        owner = excluded.owner,
                        metadata_json = excluded.metadata_json,
                        updated_at = excluded.updated_at
                    """,
                    (
                        res_id,
                        kind,
                        owner,
                        scope_level,
                        scope_target,
                        env,
                        allocation_mode,
                        max_conc,
                        health_status,
                        cred_status,
                        cred_ref,
                        json.dumps(capabilities),
                        json.dumps(item, sort_keys=True),
                        now,
                    ),
                )
                synced.append(res_id)
        return synced

    @staticmethod
    def _infer_capabilities(resource_id: str, kind: str) -> List[str]:
        caps = [kind]
        rid = resource_id.upper()
        if kind == "android_device" or "ANDROID" in rid:
            caps.extend(["android_device_test", "physical_device"])
        if kind == "host":
            caps.extend(["windows_build_host", "local_compute"])
        if kind == "toolkit":
            caps.append("mobile_qa_tools")
        return sorted(set(caps))

    def register_resource(
        self,
        resource_id: str,
        kind: str,
        owner: str,
        scope_level: str = "company",
        scope_target: str = "COMPANY",
        environment: str = "development",
        allocation_mode: str = "shareable",
        max_concurrency: int = 1,
        quota_limit: Optional[int] = None,
        health_status: str = "REGISTERED",
        credential_status: str = "ACTIVE",
        credential_expires_at: Optional[str] = None,
        secret_ref: Optional[str] = None,
        capabilities: Optional[Sequence[str]] = None,
        metadata: Optional[Dict[str, Any]] = None,
    ) -> Dict[str, Any]:
        """Register a resource with metadata-only guarantee (R21, R22, A05)."""
        meta = metadata or {}
        serialized_meta = json.dumps(meta, sort_keys=True)
        for field_name, content in (("secret_ref", secret_ref or ""), ("metadata", serialized_meta)):
            findings = self.scanner.scan_text(content)
            if findings:
                raise SecretInRegistryError(
                    f"Raw secret detected in '{field_name}' for resource '{resource_id}': "
                    f"{[f.kind for f in findings]}. Store only opaque vault:// handles."
                )
        if allocation_mode == "exclusive":
            max_concurrency = 1
        now = utc_now()
        caps = sorted(set(list(capabilities or []) + [kind]))
        with self.db.transaction() as conn:
            conn.execute(
                """
                INSERT INTO resources (
                    resource_id, kind, owner, scope_level, scope_target, environment,
                    allocation_mode, max_concurrency, quota_limit, quota_used,
                    health_status, credential_status, credential_expires_at,
                    secret_ref, capabilities_json, metadata_json, updated_at
                ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?, ?, ?, ?, ?, ?)
                ON CONFLICT(resource_id) DO UPDATE SET
                    kind = excluded.kind,
                    owner = excluded.owner,
                    scope_level = excluded.scope_level,
                    scope_target = excluded.scope_target,
                    environment = excluded.environment,
                    allocation_mode = excluded.allocation_mode,
                    max_concurrency = excluded.max_concurrency,
                    quota_limit = excluded.quota_limit,
                    health_status = excluded.health_status,
                    credential_status = excluded.credential_status,
                    credential_expires_at = excluded.credential_expires_at,
                    secret_ref = excluded.secret_ref,
                    capabilities_json = excluded.capabilities_json,
                    metadata_json = excluded.metadata_json,
                    updated_at = excluded.updated_at
                """,
                (
                    resource_id,
                    kind,
                    owner,
                    scope_level,
                    scope_target,
                    environment,
                    allocation_mode,
                    int(max_concurrency),
                    quota_limit,
                    health_status,
                    credential_status,
                    credential_expires_at,
                    secret_ref,
                    json.dumps(caps),
                    serialized_meta,
                    now,
                ),
            )
        return self.get_resource(resource_id)

    def get_resource(self, resource_id: str) -> Dict[str, Any]:
        row = self.db.query_one("SELECT * FROM resources WHERE resource_id = ?", (resource_id,))
        if row is None:
            raise ResourceBrokerError(f"Resource not found: {resource_id}")
        return row

    def validate_resource(
        self,
        resource_id: str,
        health_status: str = "AVAILABLE",
        credential_status: Optional[str] = None,
        credential_expires_at: Optional[str] = None,
    ) -> Dict[str, Any]:
        """Transition a resource through validation and wake waiting tasks if now AVAILABLE."""
        now = utc_now()
        with self.db.transaction() as conn:
            res = conn.execute("SELECT * FROM resources WHERE resource_id = ?", (resource_id,)).fetchone()
            if res is None:
                raise ResourceBrokerError(f"Resource not found: {resource_id}")
            new_cred_status = credential_status if credential_status is not None else res["credential_status"]
            new_cred_exp = (
                credential_expires_at if credential_expires_at is not None else res["credential_expires_at"]
            )
            conn.execute(
                """
                UPDATE resources
                SET health_status = ?, credential_status = ?, credential_expires_at = ?, updated_at = ?
                WHERE resource_id = ?
                """,
                (health_status, new_cred_status, new_cred_exp, now, resource_id),
            )
            if health_status == "AVAILABLE":
                self._wake_waiting_tasks(conn, [resource_id])
        return self.get_resource(resource_id)

    def assign_resource(self, resource_id: str, scope_level: str, scope_target: str) -> Dict[str, Any]:
        """Assign a resource to a company/department/project/task/attempt scope (A05)."""
        now = utc_now()
        with self.db.transaction() as conn:
            cur = conn.execute(
                "UPDATE resources SET scope_level = ?, scope_target = ?, updated_at = ? WHERE resource_id = ?",
                (scope_level, scope_target, now, resource_id),
            )
            if cur.rowcount == 0:
                raise ResourceBrokerError(f"Resource not found: {resource_id}")
        return self.get_resource(resource_id)

    def _has_valid_approval(
        self, conn: Any, approval_id: Optional[str], required_scopes: Sequence[str], target_ref: Optional[str] = None
    ) -> bool:
        if not approval_id:
            return False
        row = conn.execute("SELECT * FROM approvals WHERE approval_id = ?", (approval_id,)).fetchone()
        if row is None or row["status"] != "APPROVED":
            return False
        if row["scope"] not in required_scopes:
            return False
        if target_ref and row["target_ref"] != target_ref:
            return False
        if not row["expires_at"] or parse_utc(row["expires_at"]) <= parse_utc(utc_now()):
            return False
        return True

    def check_access(
        self,
        caller_scope_level: str,
        caller_scope_target: str,
        caller_env: str,
        resource_id: str,
        operation: str = "read",
        approval_id: Optional[str] = None,
    ) -> bool:
        """Enforce scope ACL, dev-vs-prod isolation (A11), and production write approvals (A14)."""
        with self.db.transaction() as conn:
            row = conn.execute("SELECT * FROM resources WHERE resource_id = ?", (resource_id,)).fetchone()
            if row is None:
                raise ResourceBrokerError(f"Resource not found: {resource_id}")
            self._enforce_access_in_txn(
                conn=conn,
                resource=dict(row),
                caller_scope_level=caller_scope_level,
                caller_scope_target=caller_scope_target,
                caller_env=caller_env,
                operation=operation,
                approval_id=approval_id,
            )
        return True

    def _enforce_access_in_txn(
        self,
        conn: Any,
        resource: Dict[str, Any],
        caller_scope_level: str,
        caller_scope_target: str,
        caller_env: str,
        operation: str,
        approval_id: Optional[str],
    ) -> None:
        res_scope_level = resource["scope_level"]
        res_scope_target = resource["scope_target"]
        res_env = resource["environment"]
        res_kind = resource["kind"]
        op = operation.lower()

        # 1. Scope boundary check (A11): non-company resources require matching scope target
        if res_scope_level != "company":
            if caller_scope_level != "company" and (
                caller_scope_level != res_scope_level or caller_scope_target != res_scope_target
            ):
                raise ScopeViolationError(
                    f"Access denied: caller ({caller_scope_level}:{caller_scope_target}) "
                    f"cannot access resource '{resource['resource_id']}' scoped to "
                    f"({res_scope_level}:{res_scope_target})."
                )

        # 2. Dev-to-Production write isolation (A11, R24)
        if caller_env.lower() in ("dev", "development", "qa", "staging") and res_env.lower() == "production":
            if op in _WRITE_OPERATIONS or op in _APPROVAL_REQUIRED_OPS:
                raise ScopeViolationError(
                    f"Access denied: caller in '{caller_env}' environment cannot perform "
                    f"'{operation}' on production resource '{resource['resource_id']}'."
                )

        # 3. Sensitive production / ads / store mutation approval gateway (A14, R24)
        needs_approval = (
            op in _APPROVAL_REQUIRED_OPS
            or (res_env.lower() == "production" and op in _WRITE_OPERATIONS)
            or (res_kind in _SENSITIVE_KINDS and op in _WRITE_OPERATIONS)
        )
        if needs_approval:
            valid = self._has_valid_approval(
                conn,
                approval_id=approval_id,
                required_scopes=("PRODUCTION_WRITE", "ADS_WRITE", "STORE_PUBLISH", "PUBLIC_PUBLISH"),
                target_ref=resource["resource_id"],
            )
            if not valid:
                raise UnauthorizedProductionWriteError(
                    f"Production/sensitive operation '{operation}' on '{resource['resource_id']}' "
                    f"(env={res_env}, kind={res_kind}) rejected: valid approval required."
                )

    def _is_credential_valid(self, resource: Dict[str, Any], now_iso: str) -> Tuple[bool, str]:
        status = resource["credential_status"]
        if status == "REVOKED":
            return False, f"Credential for '{resource['resource_id']}' is REVOKED"
        if status == "EXPIRED":
            return False, f"Credential for '{resource['resource_id']}' is EXPIRED"
        exp = resource.get("credential_expires_at")
        if exp and parse_utc(exp) <= parse_utc(now_iso):
            return False, f"Credential for '{resource['resource_id']}' expired at {exp}"
        return True, ""

    def _has_capacity_in_txn(self, conn: Any, resource: Dict[str, Any], quantity: int = 1) -> Tuple[bool, str]:
        rid = resource["resource_id"]
        active_count = int(
            conn.execute(
                "SELECT COUNT(*) AS c FROM resource_reservations WHERE resource_id = ? AND status = 'ACTIVE'",
                (rid,),
            ).fetchone()["c"]
        )
        if resource["allocation_mode"] == "exclusive":
            if active_count >= 1:
                return False, f"Exclusive resource '{rid}' is currently reserved"
        else:
            if active_count + quantity > int(resource["max_concurrency"]):
                return (
                    False,
                    f"Shareable resource '{rid}' at concurrency limit "
                    f"({active_count}/{resource['max_concurrency']})",
                )
        quota_limit = resource.get("quota_limit")
        if quota_limit is not None:
            if int(resource["quota_used"]) + quantity > int(quota_limit):
                return (
                    False,
                    f"Resource '{rid}' quota exhausted ({resource['quota_used']}/{quota_limit})",
                )
        return True, ""

    def _reclaim_expired_in_txn(self, conn: Any, now_iso: str) -> List[Tuple[str, str]]:
        """Expire elapsed reservations inside an active transaction. Returns (reservation_id, resource_id)."""
        rows = conn.execute(
            """
            SELECT reservation_id, resource_id
            FROM resource_reservations
            WHERE status = 'ACTIVE' AND expires_at <= ?
            """,
            (now_iso,),
        ).fetchall()
        reclaimed: List[Tuple[str, str]] = []
        for row in rows:
            conn.execute(
                """
                UPDATE resource_reservations
                SET status = 'EXPIRED', released_at = ?, revoked_reason = 'ttl_expired'
                WHERE reservation_id = ?
                """,
                (now_iso, row["reservation_id"]),
            )
            reclaimed.append((str(row["reservation_id"]), str(row["resource_id"])))
        return reclaimed

    def acquire_resources(
        self,
        task_id: str,
        requests: Sequence[Dict[str, Any]],
        caller_scope_level: str,
        caller_scope_target: str,
        caller_env: str = "development",
        attempt_id: Optional[str] = None,
        fencing_token: Optional[int] = None,
        ttl_seconds: int = 300,
        approval_id: Optional[str] = None,
    ) -> AllocationResult:
        """Atomically acquire all requested resources or roll back and place task in WAITING_*."""
        now_iso = utc_now()
        exp_iso = utc_after(ttl_seconds)

        with self.db.transaction() as conn:
            task = conn.execute("SELECT * FROM tasks WHERE task_id = ?", (task_id,)).fetchone()
            if task is None:
                raise ResourceBrokerError(f"Task not found: {task_id}")

            # Reclaim expired reservations first so stale locks never stall valid requests
            self._reclaim_expired_in_txn(conn, now_iso)

            # Save normalized requirement spec on task for future auto-wake matching
            conn.execute(
                "UPDATE tasks SET required_resources_json = ?, updated_at = ? WHERE task_id = ?",
                (json.dumps(list(requests), sort_keys=True), now_iso, task_id),
            )

            chosen: List[Tuple[Dict[str, Any], int, str]] = []
            blockers: List[Tuple[str, str]] = []  # (wait_status, reason)

            for req in requests:
                req_res_id = req.get("resource_id")
                req_cap = req.get("capability")
                req_env = req.get("environment")
                allow_sub = bool(req.get("allow_substitute", False))
                operation = str(req.get("operation", "read"))
                quantity = int(req.get("quantity", 1))

                candidates: List[Dict[str, Any]] = []
                if req_res_id:
                    row = conn.execute("SELECT * FROM resources WHERE resource_id = ?", (req_res_id,)).fetchone()
                    if row is not None:
                        candidates.append(dict(row))
                    elif allow_sub and req_cap:
                        # Fall through to capability substitutes
                        pass
                    else:
                        blockers.append(("WAITING_RESOURCE", f"Required resource '{req_res_id}' is not registered"))
                        continue

                if allow_sub and req_cap:
                    all_rows = conn.execute("SELECT * FROM resources ORDER BY resource_id ASC").fetchall()
                    for r in all_rows:
                        rd = dict(r)
                        if any(c["resource_id"] == rd["resource_id"] for c in candidates):
                            continue
                        caps = json.loads(rd["capabilities_json"])
                        if req_cap in caps and (req_env is None or rd["environment"] == req_env):
                            candidates.append(rd)
                elif not req_res_id and req_cap:
                    all_rows = conn.execute("SELECT * FROM resources ORDER BY resource_id ASC").fetchall()
                    for r in all_rows:
                        rd = dict(r)
                        caps = json.loads(rd["capabilities_json"])
                        if req_cap in caps and (req_env is None or rd["environment"] == req_env):
                            candidates.append(rd)

                if not candidates:
                    blockers.append(
                        (
                            "WAITING_RESOURCE",
                            f"No resource available for requirement {req_res_id or req_cap}",
                        )
                    )
                    continue

                selected: Optional[Dict[str, Any]] = None
                last_status = "WAITING_RESOURCE"
                last_reason = "No eligible candidate"

                for cand in candidates:
                    # Policy violations (scope/prod write) are HARD rejections unless it's merely a missing permission request
                    self._enforce_access_in_txn(
                        conn=conn,
                        resource=cand,
                        caller_scope_level=caller_scope_level,
                        caller_scope_target=caller_scope_target,
                        caller_env=caller_env,
                        operation=operation,
                        approval_id=approval_id,
                    )

                    if cand["health_status"] != "AVAILABLE":
                        last_status = "WAITING_RESOURCE"
                        last_reason = f"Resource '{cand['resource_id']}' health is {cand['health_status']}"
                        continue

                    cred_ok, cred_reason = self._is_credential_valid(cand, now_iso)
                    if not cred_ok:
                        last_status = "WAITING_AUTHORIZATION"
                        last_reason = cred_reason
                        continue

                    # Check explicit permission requirement if specified on request (e.g. firebase_write)
                    required_perm = req.get("required_permission")
                    if required_perm:
                        meta = json.loads(cand["metadata_json"] or "{}")
                        granted_perms = set(meta.get("granted_permissions", []))
                        if required_perm not in granted_perms:
                            last_status = "WAITING_AUTHORIZATION"
                            last_reason = (
                                f"Resource '{cand['resource_id']}' missing permission '{required_perm}'"
                            )
                            continue

                    cap_ok, cap_reason = self._has_capacity_in_txn(conn, cand, quantity=quantity)
                    if not cap_ok:
                        last_status = "WAITING_RESOURCE"
                        last_reason = cap_reason
                        continue

                    selected = cand
                    break

                if selected is None:
                    blockers.append((last_status, last_reason))
                else:
                    chosen.append((selected, quantity, operation))

            if blockers:
                # All-or-nothing: hold ZERO partial reservations; transition task to WAITING_*
                wait_status = (
                    "WAITING_AUTHORIZATION"
                    if any(s == "WAITING_AUTHORIZATION" for s, _ in blockers)
                    else "WAITING_RESOURCE"
                )
                combined_reason = "; ".join(r for _, r in blockers)
                next_action = (
                    "authorize_or_renew_resource_credential"
                    if wait_status == "WAITING_AUTHORIZATION"
                    else "wait_for_resource_availability"
                )
                next_check = utc_after(60)
                conn.execute(
                    """
                    UPDATE tasks
                    SET status = ?, reason = ?, next_action = ?, next_check_at = ?, updated_at = ?
                    WHERE task_id = ?
                    """,
                    (wait_status, combined_reason, next_action, next_check, now_iso, task_id),
                )
                return AllocationResult(
                    granted=False,
                    status=wait_status,
                    reason=combined_reason,
                    missing_or_blocked=[r for _, r in blockers],
                )

            # Commit ALL reservations atomically
            reservations: List[Dict[str, Any]] = []
            grant_refs: List[Dict[str, Any]] = []
            for res, qty, op in chosen:
                resv_id = new_id("RESV")
                conn.execute(
                    """
                    INSERT INTO resource_reservations (
                        reservation_id, resource_id, task_id, attempt_id,
                        scope_level, grant_scope, fencing_token, status,
                        acquired_at, expires_at
                    ) VALUES (?, ?, ?, ?, ?, ?, ?, 'ACTIVE', ?, ?)
                    """,
                    (
                        resv_id,
                        res["resource_id"],
                        task_id,
                        attempt_id,
                        caller_scope_level,
                        f"{caller_scope_target}:{op}",
                        fencing_token,
                        now_iso,
                        exp_iso,
                    ),
                )
                if res.get("quota_limit") is not None:
                    conn.execute(
                        "UPDATE resources SET quota_used = quota_used + ?, updated_at = ? WHERE resource_id = ?",
                        (qty, now_iso, res["resource_id"]),
                    )
                resv_record = {
                    "reservation_id": resv_id,
                    "resource_id": res["resource_id"],
                    "task_id": task_id,
                    "attempt_id": attempt_id,
                    "fencing_token": fencing_token,
                    "expires_at": exp_iso,
                    "status": "ACTIVE",
                }
                reservations.append(resv_record)
                # Grant ref exposes metadata + opaque secret_ref handle ONLY — never raw credentials!
                grant_refs.append(
                    {
                        "reservation_id": resv_id,
                        "resource_id": res["resource_id"],
                        "kind": res["kind"],
                        "environment": res["environment"],
                        "operation": op,
                        "secret_ref": res.get("secret_ref"),
                        "expires_at": exp_iso,
                    }
                )

            return AllocationResult(
                granted=True,
                status="GRANTED",
                reason="All required resources reserved",
                reservations=reservations,
                grant_refs=grant_refs,
            )

    def bind_reservations_to_attempt(
        self,
        reservation_ids: Sequence[str],
        attempt_id: str,
        fencing_token: int,
    ) -> int:
        """Atomically bind pre-acquired ACTIVE reservations to a claimed attempt & fencing token (DEFECT-04)."""
        if not reservation_ids:
            return 0
        placeholders = ",".join("?" for _ in reservation_ids)
        with self.db.transaction() as conn:
            cur = conn.execute(
                f"""
                UPDATE resource_reservations
                SET attempt_id = ?, fencing_token = ?
                WHERE status = 'ACTIVE' AND reservation_id IN ({placeholders})
                """,
                (attempt_id, int(fencing_token), *reservation_ids),
            )
            return int(cur.rowcount)

    def release_reservations(
        self,
        task_id: Optional[str] = None,
        attempt_id: Optional[str] = None,
        reservation_id: Optional[str] = None,
        reason: str = "released",
    ) -> Dict[str, Any]:
        """Release active reservations and auto-wake newly unblocked WAITING_RESOURCE tasks (A07, A08)."""
        clauses = ["status = 'ACTIVE'"]
        params: List[Any] = []
        if reservation_id:
            clauses.append("reservation_id = ?")
            params.append(reservation_id)
        if task_id:
            clauses.append("task_id = ?")
            params.append(task_id)
        if attempt_id:
            clauses.append("attempt_id = ?")
            params.append(attempt_id)
        if len(clauses) == 1:
            raise ResourceBrokerError("Specify at least one of reservation_id, task_id, or attempt_id")

        now_iso = utc_now()
        where_sql = " AND ".join(clauses)
        with self.db.transaction() as conn:
            rows = conn.execute(
                f"SELECT reservation_id, resource_id FROM resource_reservations WHERE {where_sql}",
                tuple(params),
            ).fetchall()
            released_ids = [str(r["reservation_id"]) for r in rows]
            freed_resources = sorted({str(r["resource_id"]) for r in rows})
            if released_ids:
                placeholders = ",".join("?" for _ in released_ids)
                conn.execute(
                    f"""
                    UPDATE resource_reservations
                    SET status = 'RELEASED', released_at = ?, revoked_reason = ?
                    WHERE reservation_id IN ({placeholders})
                    """,
                    (now_iso, reason, *released_ids),
                )
            woken = self._wake_waiting_tasks(conn, freed_resources) if freed_resources else []
        return {"released_reservation_ids": released_ids, "freed_resources": freed_resources, "woken_task_ids": woken}

    def reclaim_expired_reservations(self) -> Dict[str, Any]:
        """Reclaim all expired active reservations and wake unblocked waiting tasks (B08)."""
        now_iso = utc_now()
        with self.db.transaction() as conn:
            reclaimed = self._reclaim_expired_in_txn(conn, now_iso)
            freed = sorted({res_id for _, res_id in reclaimed})
            woken = self._wake_waiting_tasks(conn, freed) if freed else []
        return {
            "reclaimed_reservation_ids": [rid for rid, _ in reclaimed],
            "freed_resources": freed,
            "woken_task_ids": woken,
        }

    def rotate_grants_on_failover(
        self,
        task_id: str,
        old_attempt_id: str,
        new_attempt_id: str,
        new_fencing_token: int,
        ttl_seconds: int = 300,
    ) -> Dict[str, Any]:
        """Revoke old attempt grants and issue fresh scoped grants by secret_ref handle only (A13)."""
        now_iso = utc_now()
        exp_iso = utc_after(ttl_seconds)
        with self.db.transaction() as conn:
            old_rows = conn.execute(
                """
                SELECT * FROM resource_reservations
                WHERE task_id = ? AND attempt_id = ? AND status = 'ACTIVE'
                """,
                (task_id, old_attempt_id),
            ).fetchall()
            revoked_ids: List[str] = []
            new_grants: List[Dict[str, Any]] = []
            for row in old_rows:
                conn.execute(
                    """
                    UPDATE resource_reservations
                    SET status = 'REVOKED', released_at = ?, revoked_reason = 'failover_rotation'
                    WHERE reservation_id = ?
                    """,
                    (now_iso, row["reservation_id"]),
                )
                revoked_ids.append(str(row["reservation_id"]))

                res = conn.execute(
                    "SELECT * FROM resources WHERE resource_id = ?", (row["resource_id"],)
                ).fetchone()
                if res is None or res["health_status"] != "AVAILABLE":
                    continue
                cred_ok, _ = self._is_credential_valid(dict(res), now_iso)
                if not cred_ok:
                    continue

                new_resv_id = new_id("RESV")
                conn.execute(
                    """
                    INSERT INTO resource_reservations (
                        reservation_id, resource_id, task_id, attempt_id,
                        scope_level, grant_scope, fencing_token, status,
                        acquired_at, expires_at
                    ) VALUES (?, ?, ?, ?, ?, ?, ?, 'ACTIVE', ?, ?)
                    """,
                    (
                        new_resv_id,
                        row["resource_id"],
                        task_id,
                        new_attempt_id,
                        row["scope_level"],
                        row["grant_scope"],
                        new_fencing_token,
                        now_iso,
                        exp_iso,
                    ),
                )
                new_grants.append(
                    {
                        "reservation_id": new_resv_id,
                        "resource_id": row["resource_id"],
                        "attempt_id": new_attempt_id,
                        "fencing_token": new_fencing_token,
                        "secret_ref": res["secret_ref"],
                        "raw_secret_copied": False,
                        "expires_at": exp_iso,
                    }
                )
        return {"revoked_reservation_ids": revoked_ids, "new_grants": new_grants}

    def revoke_grants_for_scope(self, scope: str, reason: str) -> List[str]:
        """Revoke active resource grants matching an emergency stop scope (GLOBAL or prefixed/raw scope)."""
        now_iso = utc_now()
        raw_scope = scope.split(":", 1)[1] if ":" in scope else scope
        scope_prefix = scope.split(":", 1)[0].upper() if ":" in scope else ""
        with self.db.transaction() as conn:
            if scope == "GLOBAL":
                rows = conn.execute(
                    "SELECT reservation_id FROM resource_reservations WHERE status = 'ACTIVE'"
                ).fetchall()
            elif scope_prefix == "RESOURCE":
                rows = conn.execute(
                    "SELECT reservation_id FROM resource_reservations WHERE status = 'ACTIVE' AND resource_id = ?",
                    (raw_scope,),
                ).fetchall()
            else:
                rows = conn.execute(
                    """
                    SELECT rr.reservation_id
                    FROM resource_reservations rr
                    JOIN tasks t ON t.task_id = rr.task_id
                    WHERE rr.status = 'ACTIVE'
                      AND (t.project_id = ? OR t.task_id = ? OR t.department = ? OR rr.resource_id = ?)
                    """,
                    (raw_scope, raw_scope, raw_scope, raw_scope),
                ).fetchall()
            ids = [str(r["reservation_id"]) for r in rows]
            if ids:
                placeholders = ",".join("?" for _ in ids)
                conn.execute(
                    f"""
                    UPDATE resource_reservations
                    SET status = 'REVOKED', released_at = ?, revoked_reason = ?
                    WHERE reservation_id IN ({placeholders})
                    """,
                    (now_iso, reason, *ids),
                )
        return ids

    def _wake_waiting_tasks(self, conn: Any, freed_resource_ids: Sequence[str]) -> List[str]:
        """Transition WAITING_RESOURCE tasks back to READY + emit ResourceAvailable outbox event."""
        now_iso = utc_now()
        freed_set = set(freed_resource_ids)
        # Also gather capabilities of freed resources
        freed_caps: set[str] = set()
        for rid in freed_set:
            r = conn.execute("SELECT capabilities_json FROM resources WHERE resource_id = ?", (rid,)).fetchone()
            if r:
                freed_caps.update(json.loads(r["capabilities_json"] or "[]"))

        waiting = conn.execute(
            "SELECT * FROM tasks WHERE status = 'WAITING_RESOURCE' ORDER BY created_at ASC"
        ).fetchall()
        woken: List[str] = []
        for task in waiting:
            reqs = json.loads(task["required_resources_json"] or "[]")
            if not reqs:
                continue
            relevant = False
            for req in reqs:
                if req.get("resource_id") in freed_set or req.get("capability") in freed_caps:
                    relevant = True
                    break
            if not relevant:
                continue

            # Check whether every requirement is currently satisfiable
            all_ok = True
            for req in reqs:
                rid = req.get("resource_id")
                cap = req.get("capability")
                qty = int(req.get("quantity", 1))
                cands: List[Dict[str, Any]] = []
                if rid:
                    row = conn.execute("SELECT * FROM resources WHERE resource_id = ?", (rid,)).fetchone()
                    if row:
                        cands.append(dict(row))
                if (not cands or req.get("allow_substitute")) and cap:
                    for r in conn.execute("SELECT * FROM resources").fetchall():
                        rd = dict(r)
                        if cap in json.loads(rd["capabilities_json"] or "[]"):
                            cands.append(rd)
                found_ready = False
                for c in cands:
                    if c["health_status"] != "AVAILABLE":
                        continue
                    cred_ok, _ = self._is_credential_valid(c, now_iso)
                    if not cred_ok:
                        continue
                    cap_ok, _ = self._has_capacity_in_txn(conn, c, quantity=qty)
                    if cap_ok:
                        found_ready = True
                        break
                if not found_ready:
                    all_ok = False
                    break

            if all_ok:
                tid = str(task["task_id"])
                conn.execute(
                    """
                    UPDATE tasks
                    SET status = 'READY',
                        reason = 'Required resources became available',
                        next_action = 'dispatch_ready_task',
                        next_check_at = ?,
                        updated_at = ?
                    WHERE task_id = ?
                    """,
                    (utc_after(30), now_iso, tid),
                )
                StateDB.enqueue_outbox(
                    conn,
                    topic="ResourceAvailable",
                    payload={"task_id": tid, "freed_resources": sorted(freed_set)},
                    idempotency_key=f"ResourceAvailable:{tid}:{now_iso}",
                )
                woken.append(tid)
        return woken
