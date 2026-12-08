"""1STUDIO-APP V4 Runtime Platform — Durable Core Package (Phase 0–3).

Uses PEP 562 lazy exports so `python -B -m SYSTEM.V4_RUNTIME.cli_adapters`
runs with zero RuntimeWarnings while top-level imports remain ergonomic.
"""

from __future__ import annotations

import importlib
from typing import Any, Dict, Tuple

V4_RUNTIME_VERSION = "0.2.0-phase0-7"

_EXPORTS: Dict[str, Tuple[str, str]] = {
    "ConfigResolutionError": ("config_loader", "ConfigResolutionError"),
    "RuntimeConfig": ("config_loader", "RuntimeConfig"),
    "load_runtime_config": ("config_loader", "load_runtime_config"),
    "resolve_workspace_root": ("config_loader", "resolve_workspace_root"),
    "DatabaseUnavailableError": ("db", "DatabaseUnavailableError"),
    "StateDB": ("db", "StateDB"),
    "V4RuntimeError": ("db", "V4RuntimeError"),
    "AllocationResult": ("resource_broker", "AllocationResult"),
    "ResourceBroker": ("resource_broker", "ResourceBroker"),
    "ResourceBrokerError": ("resource_broker", "ResourceBrokerError"),
    "ScopeViolationError": ("resource_broker", "ScopeViolationError"),
    "SecretInRegistryError": ("resource_broker", "SecretInRegistryError"),
    "SecretScanner": ("resource_broker", "SecretScanner"),
    "UnauthorizedProductionWriteError": ("resource_broker", "UnauthorizedProductionWriteError"),
    "ArtifactIntegrityError": ("kernel", "ArtifactIntegrityError"),
    "CompanyKernel": ("kernel", "CompanyKernel"),
    "DAGValidationError": ("kernel", "DAGValidationError"),
    "DuplicateEffectError": ("kernel", "DuplicateEffectError"),
    "EmergencyStopActiveError": ("kernel", "EmergencyStopActiveError"),
    "HardGateViolationError": ("kernel", "HardGateViolationError"),
    "ReconciliationRequiredError": ("kernel", "ReconciliationRequiredError"),
    "SecretLeakError": ("kernel", "SecretLeakError"),
    "SelfApprovalError": ("kernel", "SelfApprovalError"),
    "StaleFencingTokenError": ("kernel", "StaleFencingTokenError"),
    "TaskAlreadyClaimedError": ("kernel", "TaskAlreadyClaimedError"),
    "TaskContractError": ("kernel", "TaskContractError"),
    "UnauthorizedPublishError": ("kernel", "UnauthorizedPublishError"),
    "InputIntakeService": ("intake", "InputIntakeService"),
    "PromptInjectionScanner": ("intake", "PromptInjectionScanner"),
    "CLIProcessAdapter": ("cli_adapters", "CLIProcessAdapter"),
    "probe_all_providers": ("cli_adapters", "probe_all_providers"),
    "probe_provider": ("cli_adapters", "probe_provider"),
    "MasterWatchdog": ("watchdog", "MasterWatchdog"),
    "ServiceSupervisor": ("watchdog", "ServiceSupervisor"),
    "WatchdogPolicy": ("watchdog", "WatchdogPolicy"),
    "HandoffContractError": ("handoff_engine", "HandoffContractError"),
    "HandoffEngine": ("handoff_engine", "HandoffEngine"),
    "AuditCriterion": ("audit_gateway", "AuditCriterion"),
    "AuditEvaluationResult": ("audit_gateway", "AuditEvaluationResult"),
    "IndependentAuditGateway": ("audit_gateway", "IndependentAuditGateway"),
    "FailureClassification": ("failover_router", "FailureClassification"),
    "FailoverError": ("failover_router", "FailoverError"),
    "FailoverRouter": ("failover_router", "FailoverRouter"),
    "RoutingPolicy": ("failover_router", "RoutingPolicy"),
    "OutputPublisher": ("publisher", "OutputPublisher"),
    "PublishGateError": ("publisher", "PublishGateError"),
    "FailureIntelligenceEngine": ("learning_loop", "FailureIntelligenceEngine"),
    "GovernanceViolationError": ("learning_loop", "GovernanceViolationError"),
    "KnowledgeValidationError": ("learning_loop", "KnowledgeValidationError"),
    "RegressionGateError": ("learning_loop", "RegressionGateError"),
    "MissionControlServer": ("mission_control", "MissionControlServer"),
    "backup_state_db": ("mission_control", "backup_state_db"),
    "build_mission_control_snapshot": ("mission_control", "build_mission_control_snapshot"),
    "record_cost_entry": ("mission_control", "record_cost_entry"),
    "restore_and_verify_backup": ("mission_control", "restore_and_verify_backup"),
}

__all__ = ["V4_RUNTIME_VERSION", *_EXPORTS.keys()]


def __getattr__(name: str) -> Any:
    if name in _EXPORTS:
        mod_name, attr_name = _EXPORTS[name]
        mod = importlib.import_module(f".{mod_name}", __name__)
        return getattr(mod, attr_name)
    raise AttributeError(f"module {__name__!r} has no attribute {name!r}")
