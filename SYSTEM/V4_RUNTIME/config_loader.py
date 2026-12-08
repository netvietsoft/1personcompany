"""Configuration loader for the 1STUDIO-APP V4 Runtime Platform.

Resolves workspace root strictly via explicit override, NEXTAI_WORKSPACE_ROOT,
or upward discovery of CONFIG/paths.json — never hardcoded drive letters or
brittle fixed relative directory depths.
"""

from __future__ import annotations

import json
import os
from dataclasses import dataclass
from pathlib import Path
from typing import Any, Dict, Optional


class ConfigResolutionError(RuntimeError):
    """Raised when workspace root or canonical CONFIG files cannot be resolved."""


def _find_van_hanh_root(start: Path) -> Optional[Path]:
    """Walk upward from `start` until a directory containing CONFIG/paths.json is found."""
    cur = start.resolve()
    if cur.is_file():
        cur = cur.parent
    for candidate in (cur, *cur.parents):
        if (candidate / "CONFIG" / "paths.json").is_file():
            return candidate
        if (candidate / "VAN-HANH" / "CONFIG" / "paths.json").is_file():
            return candidate / "VAN-HANH"
    return None


def resolve_workspace_root(explicit_root: Optional[str | Path] = None) -> Path:
    """Resolve the canonical VAN-HANH repository root directory."""
    if explicit_root is not None:
        root = Path(explicit_root).resolve()
        if (root / "CONFIG" / "paths.json").is_file():
            return root
        if (root / "VAN-HANH" / "CONFIG" / "paths.json").is_file():
            return root / "VAN-HANH"
        raise ConfigResolutionError(
            f"Explicit workspace root '{root}' does not contain CONFIG/paths.json"
        )

    env_root = os.environ.get("NEXTAI_WORKSPACE_ROOT")
    if env_root:
        candidate = Path(env_root).resolve()
        if (candidate / "CONFIG" / "paths.json").is_file():
            return candidate
        if (candidate / "VAN-HANH" / "CONFIG" / "paths.json").is_file():
            return candidate / "VAN-HANH"
        raise ConfigResolutionError(
            f"NEXTAI_WORKSPACE_ROOT='{env_root}' does not contain CONFIG/paths.json"
        )

    discovered = _find_van_hanh_root(Path(__file__))
    if discovered is not None:
        return discovered

    cwd_discovered = _find_van_hanh_root(Path.cwd())
    if cwd_discovered is not None:
        return cwd_discovered

    raise ConfigResolutionError(
        "Unable to locate CONFIG/paths.json via NEXTAI_WORKSPACE_ROOT or upward discovery."
    )


def _read_json(path: Path) -> Dict[str, Any]:
    if not path.is_file():
        raise ConfigResolutionError(f"Required config file not found: {path}")
    try:
        with path.open("r", encoding="utf-8-sig") as fh:
            data = json.load(fh)
    except (OSError, json.JSONDecodeError) as exc:
        raise ConfigResolutionError(f"Invalid JSON in config file {path}: {exc}") from exc
    if not isinstance(data, dict):
        raise ConfigResolutionError(f"Config file {path} must contain a JSON object.")
    return data


@dataclass(frozen=True)
class RuntimeConfig:
    """Read-only snapshot of canonical 1COMPANY V4 workspace configuration."""

    van_hanh_root: Path
    company_root: Path
    paths_config: Dict[str, Any]
    runtime_config: Dict[str, Any]
    cli_registry: Dict[str, Any]
    resource_policies: Dict[str, Any]

    def resolve_path(self, key: str) -> Path:
        """Resolve a named path key from CONFIG/paths.json['paths']."""
        paths_map = self.paths_config.get("paths", {})
        if key not in paths_map:
            raise ConfigResolutionError(f"Unknown path key '{key}' in CONFIG/paths.json")
        rel = paths_map[key]
        return (self.van_hanh_root / rel).resolve()

    @property
    def default_db_path(self) -> Path:
        return (self.van_hanh_root / "DATA" / "V4_RUNTIME" / "v4_state.db").resolve()

    @property
    def default_probe_report_path(self) -> Path:
        return (self.van_hanh_root / "DATA" / "V4_RUNTIME" / "cli_probe_report.json").resolve()

    @property
    def resource_catalog_path(self) -> Path:
        catalog_rel = self.resource_policies.get(
            "catalog", "COMPANY_RESOURCES/00_RESOURCE_CATALOG/resources.json"
        )
        return (self.van_hanh_root / catalog_rel).resolve()

    @property
    def inbox_path(self) -> Path:
        return (self.resolve_path("company_input") / "00_INBOX").resolve()

    @property
    def default_workspaces_root(self) -> Path:
        override = os.environ.get("V4_RUNTIME_WORKSPACES_ROOT")
        if override:
            return Path(override).resolve()
        return (self.van_hanh_root / "DATA" / "V4_RUNTIME" / "WORKSPACES").resolve()

    @property
    def default_checkpoints_root(self) -> Path:
        override = os.environ.get("V4_RUNTIME_CHECKPOINTS_ROOT")
        if override:
            return Path(override).resolve()
        return (self.van_hanh_root / "DATA" / "V4_RUNTIME" / "CHECKPOINTS").resolve()


def load_runtime_config(explicit_root: Optional[str | Path] = None) -> RuntimeConfig:
    """Load canonical read-only configuration from CONFIG/*.json."""
    van_hanh_root = resolve_workspace_root(explicit_root)
    config_dir = van_hanh_root / "CONFIG"

    paths_cfg = _read_json(config_dir / "paths.json")
    if "paths" not in paths_cfg or not isinstance(paths_cfg["paths"], dict):
        raise ConfigResolutionError("CONFIG/paths.json missing required 'paths' object.")

    runtime_cfg = _read_json(config_dir / "runtime.json")
    cli_reg = _read_json(config_dir / "cli_registry.json")
    res_pol = _read_json(config_dir / "resource_policies.json")

    ws_rel = paths_cfg.get("workspace_root", "..")
    company_root = (van_hanh_root / ws_rel).resolve()

    return RuntimeConfig(
        van_hanh_root=van_hanh_root,
        company_root=company_root,
        paths_config=paths_cfg,
        runtime_config=runtime_cfg,
        cli_registry=cli_reg,
        resource_policies=res_pol,
    )
