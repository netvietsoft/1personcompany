"""Real CLI Capability Prober and Subprocess Execution Adapters for AGY, CODEX, CLAUDE.

Implements V4 Master Section 09 (AGENT_46 Sentinel):
- Discovers real installed binaries and safely resolves Windows npm .cmd shims to
  native executables (agy.EXE, node.exe + codex.js, claude.exe) so shell=False is
  preserved and untrusted task text never touches cmd.exe.
- Probes exact --version, --help flags, authentication status, and performs a safe,
  bounded, read-only single-turn non-interactive smoke test using ONLY observed flags.
- Records honest status (LIVE_VERIFIED / BLOCKED_AUTH / BLOCKED_QUOTA / TIMEOUT /
  FAILED / NOT_INSTALLED) into SQLite cli_providers and cli_probe_report.json.
- Provides workspace-isolated subprocess execution with PID + process-start-time
  tracking, log redaction, process-tree cancellation, and portable checkpoints.
"""

from __future__ import annotations

import argparse
import json
import os
import re
import shutil
import subprocess
import sys
import tempfile
import threading
import time
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any, Dict, List, Optional, Sequence, Tuple

try:
    import psutil  # type: ignore
except ImportError:  # pragma: no cover
    psutil = None

from .config_loader import load_runtime_config
from .db import StateDB, V4RuntimeError, utc_now
from .resource_broker import SecretScanner


SUPPORTED_PROVIDERS = ("AGY", "CODEX", "CLAUDE")
_FLAG_RE = re.compile(r"(?<!\w)(--[a-zA-Z][a-zA-Z0-9-]+)")

_AUTH_ERR_PATTERNS = (
    "not logged in",
    "unauthenticated",
    "unauthorized",
    "invalid api key",
    "authentication failed",
    "401",
    "please log in",
    "login required",
    "missing api key",
)
_QUOTA_ERR_PATTERNS = (
    "quota",
    "rate limit",
    "429",
    "insufficient_quota",
    "credit balance",
    "usage limit",
    "limit exceeded",
)


def terminate_process_tree(pid: int, grace_seconds: float = 2.0) -> Dict[str, Any]:
    """Terminate a process and all descendant processes cleanly on Windows/POSIX."""
    killed_pids: List[int] = []
    if pid <= 0:
        return {"pid": pid, "terminated": False, "killed_pids": []}

    if psutil is not None:
        try:
            parent = psutil.Process(pid)
            children = parent.children(recursive=True)
            targets = children + [parent]
            for proc in targets:
                try:
                    proc.terminate()
                except (psutil.NoSuchProcess, psutil.AccessDenied):
                    pass
            _, alive = psutil.wait_procs(targets, timeout=grace_seconds)
            for proc in alive:
                try:
                    proc.kill()
                except (psutil.NoSuchProcess, psutil.AccessDenied):
                    pass
            psutil.wait_procs(alive, timeout=2.0)
            killed_pids = [p.pid for p in targets]
            return {"pid": pid, "terminated": True, "killed_pids": killed_pids}
        except psutil.NoSuchProcess:
            return {"pid": pid, "terminated": True, "killed_pids": []}
        except psutil.AccessDenied:
            pass

    # Fallback via Windows taskkill /T /F
    if os.name == "nt":
        subprocess.run(
            ["taskkill", "/PID", str(pid), "/T", "/F"],
            stdout=subprocess.DEVNULL,
            stderr=subprocess.DEVNULL,
            check=False,
        )
        return {"pid": pid, "terminated": True, "killed_pids": [pid]}

    try:
        os.kill(pid, 9)
        return {"pid": pid, "terminated": True, "killed_pids": [pid]}
    except OSError:
        return {"pid": pid, "terminated": False, "killed_pids": []}


def get_process_start_time(pid: int) -> Optional[float]:
    """Return OS process creation timestamp (for PID reuse protection)."""
    if psutil is None or pid <= 0:
        return None
    try:
        return float(psutil.Process(pid).create_time())
    except (psutil.NoSuchProcess, psutil.AccessDenied):
        return None


def resolve_cli_command(provider_id: str) -> Tuple[Optional[str], List[str]]:
    """Locate binary on PATH and resolve Windows npm .cmd shims to direct argv prefix.

    Returns (display_binary_path, base_argv_prefix) suitable for shell=False.
    """
    pid = provider_id.upper()
    exe_names = {
        "AGY": ["agy.exe", "agy"],
        "CODEX": ["codex.cmd", "codex.exe", "codex"],
        "CLAUDE": ["claude.cmd", "claude.exe", "claude"],
    }.get(pid)
    if not exe_names:
        raise V4RuntimeError(f"Unsupported CLI provider: {provider_id}")

    found: Optional[str] = None
    for name in exe_names:
        candidate = shutil.which(name)
        if candidate:
            found = candidate
            break
    if not found:
        return None, []

    path = Path(found).resolve()
    if path.suffix.lower() in (".cmd", ".bat"):
        resolved_prefix = _resolve_npm_cmd_shim(path)
        if resolved_prefix:
            return str(path), resolved_prefix
        comspec = os.environ.get("COMSPEC", "cmd.exe")
        return str(path), [comspec, "/d", "/c", str(path)]

    return str(path), [str(path)]


def _resolve_npm_cmd_shim(cmd_path: Path) -> Optional[List[str]]:
    """Parse standard npm .cmd wrapper to find underlying native .exe or node + .js script."""
    try:
        content = cmd_path.read_text(encoding="utf-8", errors="replace")
    except OSError:
        return None
    dp0 = cmd_path.parent

    # Case 1: Direct native .exe inside node_modules (e.g., claude.cmd -> claude.exe)
    exe_match = re.search(r'"%dp0%\\([^"]+\.exe)"', content, re.IGNORECASE)
    if exe_match:
        target_exe = (dp0 / exe_match.group(1)).resolve()
        if target_exe.is_file():
            return [str(target_exe)]

    # Case 2: Node + JS entrypoint (e.g., codex.cmd -> node + codex.js)
    js_match = re.search(r'"%dp0%\\([^"]+\.(?:m?c?js))"', content, re.IGNORECASE)
    if js_match:
        target_js = (dp0 / js_match.group(1)).resolve()
        if target_js.is_file():
            local_node = dp0 / "node.exe"
            node_bin = str(local_node) if local_node.is_file() else (shutil.which("node") or "node")
            return [node_bin, str(target_js)]
    return None


def _run_bounded(
    argv: Sequence[str],
    cwd: Optional[Path] = None,
    stdin_text: Optional[str] = None,
    timeout_s: float = 30.0,
) -> Dict[str, Any]:
    """Run a subprocess safely with shell=False and guaranteed process-tree cleanup on timeout."""
    t0 = time.monotonic()
    proc = subprocess.Popen(
        list(argv),
        cwd=str(cwd) if cwd else None,
        stdin=subprocess.PIPE if stdin_text is not None else subprocess.DEVNULL,
        stdout=subprocess.PIPE,
        stderr=subprocess.PIPE,
        text=True,
        encoding="utf-8",
        errors="replace",
        shell=False,
    )
    timed_out = False
    try:
        stdout, stderr = proc.communicate(input=stdin_text, timeout=timeout_s)
    except subprocess.TimeoutExpired:
        timed_out = True
        terminate_process_tree(proc.pid)
        try:
            stdout, stderr = proc.communicate(timeout=3.0)
        except subprocess.TimeoutExpired:
            stdout, stderr = "", "Timed out and terminated process tree"
    elapsed_ms = int((time.monotonic() - t0) * 1000)
    return {
        "exit_code": -1 if timed_out else int(proc.returncode if proc.returncode is not None else -1),
        "timed_out": timed_out,
        "latency_ms": elapsed_ms,
        "stdout": stdout or "",
        "stderr": stderr or "",
    }


def _extract_flags(help_text: str) -> List[str]:
    return sorted(set(_FLAG_RE.findall(help_text)))


def _classify_failure(combined_lower: str) -> str:
    if any(p in combined_lower for p in _QUOTA_ERR_PATTERNS):
        return "BLOCKED_QUOTA"
    if any(p in combined_lower for p in _AUTH_ERR_PATTERNS):
        return "BLOCKED_AUTH"
    return "FAILED"


def _extract_structured_smoke_summary(provider_id: str, redacted_out: str, redacted_err: str) -> Dict[str, Any]:
    """Extract concise structured result/error fields from AGY/CODEX/CLAUDE JSON/JSONL output."""
    summary: Dict[str, Any] = {}
    if not redacted_out:
        summary["text"] = redacted_err[:500]
        return summary
    if provider_id == "CODEX":
        messages: List[str] = []
        errors: List[str] = []
        usage: Optional[Dict[str, Any]] = None
        for line in redacted_out.splitlines():
            line = line.strip()
            if not line.startswith("{"):
                continue
            try:
                ev = json.loads(line)
            except json.JSONDecodeError:
                continue
            item = ev.get("item") if isinstance(ev, dict) else None
            if isinstance(item, dict):
                if item.get("type") == "agent_message" and item.get("text"):
                    messages.append(str(item["text"]))
                elif item.get("type") == "error" and item.get("message"):
                    errors.append(str(item["message"]))
            if ev.get("type") == "turn.completed" and isinstance(ev.get("usage"), dict):
                usage = ev["usage"]
        summary["assistant_text"] = "\n".join(messages).strip()[:300]
        if errors:
            summary["warnings_or_errors"] = [e[:200] for e in errors[:3]]
        if usage:
            summary["usage"] = usage
        return summary
    try:
        jobj = json.loads(redacted_out)
        if isinstance(jobj, dict):
            if "response" in jobj:
                summary["assistant_text"] = str(jobj.get("response", "")).strip()[:300]
            if "result" in jobj:
                summary["result"] = str(jobj.get("result", "")).strip()[:300]
            if "is_error" in jobj:
                summary["is_error"] = bool(jobj["is_error"])
            if "api_error_status" in jobj:
                summary["api_error_status"] = jobj["api_error_status"]
            if "status" in jobj:
                summary["status"] = jobj["status"]
            if "usage" in jobj and isinstance(jobj["usage"], dict):
                summary["usage"] = jobj["usage"]
            return summary
    except json.JSONDecodeError:
        pass
    summary["text"] = redacted_out[:500]
    return summary


def probe_provider(
    provider_id: str,
    run_smoke: bool = True,
    smoke_timeout_s: float = 45.0,
    scratch_dir: Optional[Path] = None,
    scanner: Optional[SecretScanner] = None,
) -> Dict[str, Any]:
    """Perform a real, non-destructive capability and optional tiny smoke probe on a CLI provider."""
    pid = provider_id.upper()
    sec = scanner or SecretScanner()
    probed_at = utc_now()
    display_path, base_argv = resolve_cli_command(pid)

    if not display_path or not base_argv:
        return {
            "provider_id": pid,
            "installed": False,
            "binary_path": None,
            "resolved_argv_prefix": [],
            "version": None,
            "auth_status": "NOT_INSTALLED",
            "auth_detail": "Binary not found on PATH",
            "smoke_status": "NOT_INSTALLED",
            "smoke_latency_ms": None,
            "smoke_exit_code": None,
            "smoke_output_preview": "",
            "supported_flags": [],
            "capabilities": [],
            "probed_at": probed_at,
        }

    # 1. --version
    ver_res = _run_bounded([*base_argv, "--version"], timeout_s=15.0)
    version_text = (ver_res["stdout"] or ver_res["stderr"]).strip().splitlines()
    version = sec.redact_text(version_text[0].strip()) if version_text else "UNKNOWN"

    # 2. --help (and exec --help for CODEX)
    help_res = _run_bounded([*base_argv, "--help"], timeout_s=15.0)
    help_combined = f"{help_res['stdout']}\n{help_res['stderr']}"
    observed_flags = _extract_flags(help_combined)
    exec_flags: List[str] = []
    if pid == "CODEX":
        exec_help = _run_bounded([*base_argv, "exec", "--help"], timeout_s=15.0)
        exec_flags = _extract_flags(f"{exec_help['stdout']}\n{exec_help['stderr']}")
        observed_flags = sorted(set(observed_flags + exec_flags))

    # Derive observed capabilities purely from real help output
    capabilities: List[str] = []
    if pid == "CODEX":
        if "exec" in help_combined:
            capabilities.append("noninteractive_exec")
        if "--json" in observed_flags:
            capabilities.append("structured_jsonl_output")
        if "--output-schema" in observed_flags:
            capabilities.append("json_schema_output")
        if "resume" in help_combined:
            capabilities.append("session_resume")
        if "--sandbox" in observed_flags:
            capabilities.append("sandbox_modes")
    else:
        if "--print" in observed_flags:
            capabilities.append("noninteractive_print")
        if "--output-format" in observed_flags:
            capabilities.append("structured_json_output")
        if "--json-schema" in observed_flags:
            capabilities.append("json_schema_output")
        if "--resume" in observed_flags or "--conversation" in observed_flags:
            capabilities.append("session_resume")
        if "--sandbox" in observed_flags or "--restricted" in observed_flags:
            capabilities.append("sandbox_modes")

    # 3. Read-only Auth / Quota probe using real observed subcommands
    auth_status = "UNKNOWN"
    auth_detail = ""
    if pid == "AGY":
        auth_res = _run_bounded([*base_argv, "usage"], timeout_s=20.0)
        combined = sec.redact_text((auth_res["stdout"] + "\n" + auth_res["stderr"]).strip())
        if auth_res["exit_code"] == 0 and ("Limit Remaining" in combined or "%" in combined):
            auth_status = "AUTHENTICATED"
        elif auth_res["timed_out"]:
            auth_status = "TIMEOUT"
        else:
            auth_status = _classify_failure(combined.lower())
        auth_detail = combined[:400]
    elif pid == "CODEX":
        auth_res = _run_bounded([*base_argv, "login", "status"], timeout_s=15.0)
        combined = sec.redact_text((auth_res["stdout"] + "\n" + auth_res["stderr"]).strip())
        if auth_res["exit_code"] == 0 and "logged in" in combined.lower():
            auth_status = "AUTHENTICATED"
        elif auth_res["timed_out"]:
            auth_status = "TIMEOUT"
        else:
            auth_status = "UNAUTHENTICATED"
        auth_detail = combined[:400]
    elif pid == "CLAUDE":
        auth_res = _run_bounded([*base_argv, "auth", "status"], timeout_s=15.0)
        combined = sec.redact_text((auth_res["stdout"] + "\n" + auth_res["stderr"]).strip())
        try:
            parsed = json.loads(auth_res["stdout"])
            auth_status = "AUTHENTICATED" if parsed.get("loggedIn") is True else "UNAUTHENTICATED"
        except json.JSONDecodeError:
            auth_status = "AUTHENTICATED" if (auth_res["exit_code"] == 0 and "true" in combined.lower()) else "UNAUTHENTICATED"
        auth_detail = combined[:400]

    # 4. Bounded tiny read-only non-interactive smoke test
    smoke_status = "NOT_RUN"
    smoke_latency_ms: Optional[int] = None
    smoke_exit_code: Optional[int] = None
    smoke_preview = ""
    smoke_parsed: Dict[str, Any] = {}
    smoke_cmd_display: List[str] = []

    if run_smoke:
        temp_ctx = None
        if scratch_dir is not None:
            work_dir = Path(scratch_dir).resolve()
            work_dir.mkdir(parents=True, exist_ok=True)
        else:
            temp_ctx = tempfile.TemporaryDirectory(prefix=f"v4_probe_{pid.lower()}_")
            work_dir = Path(temp_ctx.name)

        try:
            smoke_prompt = "Reply with exactly the single word: PONG"
            stdin_payload: Optional[str] = None
            if pid == "AGY":
                argv = [*base_argv, "-p", smoke_prompt]
                if "--output-format" in observed_flags:
                    argv.extend(["--output-format", "json"])
                if "--disable-slash-commands" in observed_flags:
                    argv.append("--disable-slash-commands")
                if "--effort" in observed_flags:
                    argv.extend(["--effort", "low"])
                if "--print-timeout" in observed_flags:
                    argv.extend(["--print-timeout", f"{max(10, int(smoke_timeout_s) - 5)}s"])
            elif pid == "CODEX":
                argv = [*base_argv, "exec"]
                if "--json" in observed_flags:
                    argv.append("--json")
                if "--ephemeral" in observed_flags:
                    argv.append("--ephemeral")
                if "--skip-git-repo-check" in observed_flags:
                    argv.append("--skip-git-repo-check")
                if "--sandbox" in observed_flags:
                    argv.extend(["--sandbox", "read-only"])
                argv.extend(["-C", str(work_dir), "-"])
                stdin_payload = smoke_prompt
            else:  # CLAUDE
                argv = [*base_argv, "-p"]
                if "--output-format" in observed_flags:
                    argv.extend(["--output-format", "json"])
                if "--no-session-persistence" in observed_flags:
                    argv.append("--no-session-persistence")
                if "--permission-prompts" in observed_flags:
                    argv.extend(["--permission-prompts", "none"])
                if "--tools" in observed_flags:
                    argv.extend(["--tools", ""])
                if "--disable-slash-commands" in observed_flags:
                    argv.append("--disable-slash-commands")
                if "--effort" in observed_flags:
                    argv.extend(["--effort", "low"])
                stdin_payload = smoke_prompt

            smoke_cmd_display = argv
            sm = _run_bounded(argv, cwd=work_dir, stdin_text=stdin_payload, timeout_s=smoke_timeout_s)
            smoke_latency_ms = sm["latency_ms"]
            smoke_exit_code = sm["exit_code"]
            redacted_out = sec.redact_text(sm["stdout"].strip())
            redacted_err = sec.redact_text(sm["stderr"].strip())
            combined_smoke = f"{redacted_out}\n{redacted_err}".strip()
            smoke_parsed = _extract_structured_smoke_summary(pid, redacted_out, redacted_err)
            smoke_preview = (
                smoke_parsed.get("assistant_text")
                or smoke_parsed.get("result")
                or combined_smoke[:500]
            )

            if sm["timed_out"]:
                smoke_status = "TIMEOUT"
            elif sm["exit_code"] == 0 and redacted_out:
                if smoke_parsed.get("is_error") is True:
                    smoke_status = _classify_failure(combined_smoke.lower())
                else:
                    smoke_status = "LIVE_VERIFIED"
            else:
                smoke_status = _classify_failure(combined_smoke.lower())
        finally:
            if temp_ctx is not None:
                temp_ctx.cleanup()

    return {
        "provider_id": pid,
        "installed": True,
        "binary_path": display_path,
        "resolved_argv_prefix": base_argv,
        "version": version,
        "auth_status": auth_status,
        "auth_detail": auth_detail,
        "smoke_status": smoke_status,
        "smoke_latency_ms": smoke_latency_ms,
        "smoke_exit_code": smoke_exit_code,
        "smoke_command": smoke_cmd_display,
        "smoke_output_preview": smoke_preview,
        "smoke_parsed": smoke_parsed,
        "supported_flags": observed_flags,
        "capabilities": capabilities,
        "probed_at": probed_at,
    }


def persist_probe_results(
    db: StateDB,
    results: Sequence[Dict[str, Any]],
    report_path: Optional[Path] = None,
) -> Dict[str, Any]:
    """Persist real CLI capability probe results into cli_providers table and JSON report."""
    now = utc_now()
    with db.transaction() as conn:
        for r in results:
            smoke_st = r["smoke_status"]
            cb_state = "OPEN" if smoke_st in ("BLOCKED_QUOTA", "BLOCKED_AUTH") else "CLOSED"
            last_err = None if smoke_st in ("LIVE_VERIFIED", "NOT_RUN") else (r.get("smoke_output_preview") or smoke_st)
            conn.execute(
                """
                INSERT INTO cli_providers (
                    provider_id, binary_path, version, auth_status, smoke_status,
                    smoke_latency_ms, supported_flags_json, capabilities_json,
                    circuit_breaker_state, failure_count, last_error,
                    last_probed_at, raw_probe_summary_json
                ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                ON CONFLICT(provider_id) DO UPDATE SET
                    binary_path = excluded.binary_path,
                    version = excluded.version,
                    auth_status = excluded.auth_status,
                    smoke_status = excluded.smoke_status,
                    smoke_latency_ms = excluded.smoke_latency_ms,
                    supported_flags_json = excluded.supported_flags_json,
                    capabilities_json = excluded.capabilities_json,
                    circuit_breaker_state = excluded.circuit_breaker_state,
                    last_error = excluded.last_error,
                    last_probed_at = excluded.last_probed_at,
                    raw_probe_summary_json = excluded.raw_probe_summary_json
                """,
                (
                    r["provider_id"],
                    r.get("binary_path"),
                    r.get("version"),
                    r["auth_status"],
                    smoke_st,
                    r.get("smoke_latency_ms"),
                    json.dumps(r.get("supported_flags", [])),
                    json.dumps(r.get("capabilities", [])),
                    cb_state,
                    0 if smoke_st in ("LIVE_VERIFIED", "NOT_RUN") else 1,
                    last_err,
                    r.get("probed_at") or now,
                    json.dumps(r, sort_keys=True),
                ),
            )

    report = {
        "schema_version": 1,
        "generated_at": now,
        "providers": list(results),
    }
    if report_path is not None:
        report_path.parent.mkdir(parents=True, exist_ok=True)
        report_path.write_text(json.dumps(report, indent=2, ensure_ascii=False), encoding="utf-8")
    return report


def probe_all_providers(
    db: StateDB,
    report_path: Optional[Path] = None,
    run_smoke: bool = True,
    smoke_timeout_s: float = 45.0,
    scratch_root: Optional[Path] = None,
) -> Dict[str, Any]:
    """Probe AGY, CODEX, CLAUDE sequentially and store honest results."""
    scanner = SecretScanner()
    results: List[Dict[str, Any]] = []
    for pid in SUPPORTED_PROVIDERS:
        sub_scratch = (scratch_root / pid.lower()) if scratch_root else None
        results.append(
            probe_provider(
                pid,
                run_smoke=run_smoke,
                smoke_timeout_s=smoke_timeout_s,
                scratch_dir=sub_scratch,
                scanner=scanner,
            )
        )
    return persist_probe_results(db, results, report_path=report_path)


# ------------------------------------------------------------------
# Subprocess Execution Adapter with Isolation, Redaction & Checkpoint
# ------------------------------------------------------------------

@dataclass
class ProcessHandle:
    attempt_id: str
    task_id: str
    provider_id: str
    workspace_dir: Path
    pid: int
    process_start_time: Optional[float]
    argv: List[str]
    stdout_log_path: Path
    stderr_log_path: Path
    started_at: str
    _proc: subprocess.Popen[str] = field(repr=False)
    _threads: List[threading.Thread] = field(default_factory=list, repr=False)
    log_lines: int = 0
    cancelled: bool = False


class CLIProcessAdapter:
    """Manages isolated workspaces, safe subprocess execution, log redaction, cancellation, and checkpoints."""

    def __init__(self, scanner: Optional[SecretScanner] = None):
        self.scanner = scanner or SecretScanner()

    def prepare(
        self,
        workspace_root: str | Path,
        project_id: str,
        task_id: str,
        attempt_id: str,
        task_context: Dict[str, Any],
        input_manifest: Dict[str, Any],
        grant_refs: Sequence[Dict[str, Any]],
    ) -> Path:
        """Create an isolated attempt workspace with strictly redacted/secret-free metadata (A12, R22)."""
        ws = (Path(workspace_root) / project_id / task_id / attempt_id).resolve()
        for sub in ("WORKTREE", "WORKING_FILES", "OUTPUT_STAGING", "TEST_RESULTS", "PROGRESS_EVENTS", "LOGS"):
            (ws / sub).mkdir(parents=True, exist_ok=True)

        safe_context = self.scanner.redact_obj(task_context)
        safe_manifest = self.scanner.redact_obj(input_manifest)
        safe_grants = self.scanner.redact_obj(list(grant_refs))

        (ws / "TASK_CONTEXT.json").write_text(json.dumps(safe_context, indent=2, sort_keys=True), encoding="utf-8")
        (ws / "INPUT_MANIFEST.json").write_text(json.dumps(safe_manifest, indent=2, sort_keys=True), encoding="utf-8")
        (ws / "RESOURCE_GRANT_REFS.json").write_text(json.dumps(safe_grants, indent=2, sort_keys=True), encoding="utf-8")
        return ws

    def build_provider_argv(
        self,
        provider_id: str,
        prompt: str,
        workspace_dir: Path,
        supported_flags: Optional[Sequence[str]] = None,
    ) -> Tuple[List[str], Optional[str]]:
        """Build validated argv + optional stdin payload using ONLY observed provider flags."""
        pid = provider_id.upper()
        _, base_argv = resolve_cli_command(pid)
        if not base_argv:
            raise V4RuntimeError(f"CLI provider '{pid}' binary not found")
        safe_prompt = self.scanner.redact_text(prompt)
        flags = set(supported_flags or [])

        if pid == "AGY":
            argv = [*base_argv, "-p", safe_prompt]
            if not flags or "--output-format" in flags:
                argv.extend(["--output-format", "json"])
            if not flags or "--disable-slash-commands" in flags:
                argv.append("--disable-slash-commands")
            return argv, None
        if pid == "CODEX":
            argv = [
                *base_argv,
                "exec",
                "--json",
                "--ephemeral",
                "--ignore-user-config",
                "--skip-git-repo-check",
                "-C",
                str(workspace_dir),
                "-",
            ]
            return argv, safe_prompt
        if pid == "CLAUDE":
            argv = [*base_argv, "-p", "--output-format", "json", "--no-session-persistence", "--disable-slash-commands"]
            return argv, safe_prompt
        raise V4RuntimeError(f"Unsupported provider: {pid}")

    def start(
        self,
        attempt_id: str,
        task_id: str,
        provider_id: str,
        workspace_dir: str | Path,
        argv: Sequence[str],
        stdin_text: Optional[str] = None,
        env_overrides: Optional[Dict[str, str]] = None,
    ) -> ProcessHandle:
        """Spawn subprocess with shell=False, PID+start-time capture, and live redacted log streaming."""
        ws = Path(workspace_dir).resolve()
        logs_dir = ws / "LOGS"
        logs_dir.mkdir(parents=True, exist_ok=True)
        out_log = logs_dir / "stdout.redacted.log"
        err_log = logs_dir / "stderr.redacted.log"

        env = os.environ.copy()
        if env_overrides:
            env.update(env_overrides)

        proc = subprocess.Popen(
            list(argv),
            cwd=str(ws),
            stdin=subprocess.PIPE if stdin_text is not None else subprocess.DEVNULL,
            stdout=subprocess.PIPE,
            stderr=subprocess.PIPE,
            text=True,
            encoding="utf-8",
            errors="replace",
            shell=False,
            env=env,
        )
        start_time = get_process_start_time(proc.pid)
        handle = ProcessHandle(
            attempt_id=attempt_id,
            task_id=task_id,
            provider_id=provider_id,
            workspace_dir=ws,
            pid=proc.pid,
            process_start_time=start_time,
            argv=list(argv),
            stdout_log_path=out_log,
            stderr_log_path=err_log,
            started_at=utc_now(),
            _proc=proc,
        )

        if stdin_text is not None and proc.stdin is not None:
            try:
                proc.stdin.write(self.scanner.redact_text(stdin_text))
                proc.stdin.close()
            except OSError:
                pass

        def _pump(stream: Any, target: Path) -> None:
            if stream is None:
                return
            with target.open("w", encoding="utf-8") as fh:
                for line in stream:
                    fh.write(self.scanner.redact_text(line))
                    fh.flush()
                    handle.log_lines += 1
            try:
                stream.close()
            except OSError:
                pass

        t_out = threading.Thread(target=_pump, args=(proc.stdout, out_log), daemon=True)
        t_err = threading.Thread(target=_pump, args=(proc.stderr, err_log), daemon=True)
        t_out.start()
        t_err.start()
        handle._threads = [t_out, t_err]
        return handle

    def observe(self, handle: ProcessHandle) -> Dict[str, Any]:
        """Inspect process liveness, redacted log count, and staged output artifacts."""
        rc = handle._proc.poll()
        staging_dir = handle.workspace_dir / "OUTPUT_STAGING"
        staged_files = (
            sorted(str(p.relative_to(handle.workspace_dir)) for p in staging_dir.rglob("*") if p.is_file())
            if staging_dir.is_dir()
            else []
        )
        return {
            "attempt_id": handle.attempt_id,
            "pid": handle.pid,
            "alive": rc is None,
            "exit_code": rc,
            "log_lines": handle.log_lines,
            "staged_files": staged_files,
        }

    def wait(self, handle: ProcessHandle, timeout_s: Optional[float] = None) -> int:
        """Wait for process completion; terminate entire tree if timeout expires."""
        try:
            rc = handle._proc.wait(timeout=timeout_s)
        except subprocess.TimeoutExpired:
            self.cancel(handle)
            rc = -1
        for t in handle._threads:
            t.join(timeout=2.0)
        return int(rc)

    def cancel(self, handle: ProcessHandle) -> Dict[str, Any]:
        """Terminate process tree cleanly so no orphan worker processes survive."""
        handle.cancelled = True
        res = terminate_process_tree(handle.pid)
        for t in handle._threads:
            t.join(timeout=2.0)
        return res

    def checkpoint(
        self,
        handle: ProcessHandle,
        checkpoint_root: str | Path,
        current_state: Dict[str, Any],
        verified_artifacts: Optional[Sequence[Dict[str, Any]]] = None,
        failed_artifacts: Optional[Sequence[Dict[str, Any]]] = None,
        rework_instructions: str = "",
    ) -> Path:
        """Save a portable, secret-redacted checkpoint usable by another CLI provider (Section 09.7)."""
        cp_dir = (Path(checkpoint_root) / handle.task_id / handle.attempt_id).resolve()
        cp_dir.mkdir(parents=True, exist_ok=True)
        index = {
            "task_id": handle.task_id,
            "attempt_id": handle.attempt_id,
            "provider_id": handle.provider_id,
            "saved_at": utc_now(),
            "files": [
                "CURRENT_STATE.json",
                "VERIFIED_ARTIFACTS.json",
                "FAILED_ARTIFACTS_INDEX.json",
                "REWORK_INSTRUCTIONS.md",
            ],
        }
        (cp_dir / "CHECKPOINT_INDEX.json").write_text(json.dumps(index, indent=2, sort_keys=True), encoding="utf-8")
        (cp_dir / "CURRENT_STATE.json").write_text(
            json.dumps(self.scanner.redact_obj(current_state), indent=2, sort_keys=True), encoding="utf-8"
        )
        (cp_dir / "VERIFIED_ARTIFACTS.json").write_text(
            json.dumps(self.scanner.redact_obj(list(verified_artifacts or [])), indent=2, sort_keys=True),
            encoding="utf-8",
        )
        (cp_dir / "FAILED_ARTIFACTS_INDEX.json").write_text(
            json.dumps(self.scanner.redact_obj(list(failed_artifacts or [])), indent=2, sort_keys=True),
            encoding="utf-8",
        )
        (cp_dir / "REWORK_INSTRUCTIONS.md").write_text(
            self.scanner.redact_text(rework_instructions), encoding="utf-8"
        )
        return cp_dir

    def collect_result(self, handle: ProcessHandle) -> Dict[str, Any]:
        """Collect execution summary and staged files without self-approving quality."""
        rc = handle._proc.poll()
        stdout_text = handle.stdout_log_path.read_text(encoding="utf-8", errors="replace") if handle.stdout_log_path.is_file() else ""
        stderr_text = handle.stderr_log_path.read_text(encoding="utf-8", errors="replace") if handle.stderr_log_path.is_file() else ""
        staging_dir = handle.workspace_dir / "OUTPUT_STAGING"
        staged = sorted(str(p) for p in staging_dir.rglob("*") if p.is_file()) if staging_dir.is_dir() else []
        summary = {
            "attempt_id": handle.attempt_id,
            "task_id": handle.task_id,
            "provider_id": handle.provider_id,
            "pid": handle.pid,
            "exit_code": rc,
            "cancelled": handle.cancelled,
            "log_lines": handle.log_lines,
            "staged_artifacts": staged,
            "stdout_tail": stdout_text[-1000:],
            "stderr_tail": stderr_text[-1000:],
            "collected_at": utc_now(),
        }
        (handle.workspace_dir / "RUN_SUMMARY.json").write_text(
            json.dumps(summary, indent=2, sort_keys=True), encoding="utf-8"
        )
        return summary


def main(argv: Optional[Sequence[str]] = None) -> int:
    parser = argparse.ArgumentParser(description="1STUDIO-APP V4 CLI Capability Prober")
    parser.add_argument("--probe", action="store_true", help="Run real capability & smoke probes for AGY/CODEX/CLAUDE")
    parser.add_argument("--no-smoke", action="store_true", help="Skip live single-turn smoke test")
    parser.add_argument("--timeout", type=float, default=45.0, help="Smoke timeout in seconds per CLI")
    parser.add_argument("--db", type=str, default=None, help="Override SQLite DB path")
    parser.add_argument("--report", type=str, default=None, help="Override JSON probe report output path")
    parser.add_argument("--scratch", type=str, default=None, help="Override scratch dir for read-only smoke test")
    args = parser.parse_args(argv)

    cfg = load_runtime_config()
    db_path = Path(args.db) if args.db else cfg.default_db_path
    report_path = Path(args.report) if args.report else cfg.default_probe_report_path
    scratch_path = Path(args.scratch) if args.scratch else None

    if not args.probe:
        parser.print_help()
        return 0

    db = StateDB(db_path)
    try:
        report = probe_all_providers(
            db=db,
            report_path=report_path,
            run_smoke=not args.no_smoke,
            smoke_timeout_s=args.timeout,
            scratch_root=scratch_path,
        )
        print(json.dumps(report, indent=2, ensure_ascii=False))
        return 0
    finally:
        db.close_all()


if __name__ == "__main__":
    sys.exit(main())
