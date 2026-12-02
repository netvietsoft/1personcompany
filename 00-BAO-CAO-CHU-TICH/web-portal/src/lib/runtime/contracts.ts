/**
 * NextAI Runtime Coordinator & Agent Orchestration v2 — Canonical Contracts (Sections 5, 6, 8, 9, 10)
 * Pure types, error codes, and capability structures — zero external dependencies.
 */

export type RuntimeBackendKind = "native" | "paseo" | "mock";

export type RunState =
  | "QUEUED"
  | "STARTING"
  | "RUNNING"
  | "WAITING_PERMISSION"
  | "CANCEL_REQUESTED"
  | "RECONCILING"
  | "SUCCEEDED"
  | "FAILED"
  | "CANCELLED";

export type AcceptanceState = "NOT_READY" | "PENDING" | "PASSED" | "FAILED" | "SUPERSEDED";

export type ObservationState = "FRESH" | "STALE" | "DISCONNECTED";

export type CommandState =
  | "ACCEPTED"
  | "DISPATCHING"
  | "WAITING_EXTERNAL"
  | "CONFIRMED"
  | "FAILED"
  | "UNKNOWN"
  | "BLOCKED_REVALIDATION";

export type MessageMode = "queue" | "steer" | "interrupt";

export type DeliveryState =
  | "ACCEPTED"
  | "DISPATCHING"
  | "DELIVERED"
  | "UNKNOWN"
  | "BLOCKED_REVALIDATION"
  | "REJECTED"
  | "EXPIRED";

export type WorkspaceKind = "GIT_WORKTREE" | "ARTIFACT_DIR" | "SHARED_READONLY";

export type RuntimeScope =
  | "runtime:read"
  | "runtime:run"
  | "runtime:message"
  | "runtime:cancel"
  | "runtime:permission"
  | "runtime:accept"
  | "runtime:worker_attest"
  | "triggers:manage";

export type RuntimeErrorCode =
  | "INVALID_REQUEST"
  | "UNSUPPORTED_CAPABILITY"
  | "AUTH_REQUIRED"
  | "SCOPE_DENIED"
  | "APPROVAL_REQUIRED"
  | "RESOURCE_NOT_FOUND"
  | "ACTIVE_RUN_EXISTS"
  | "VERSION_CONFLICT"
  | "STALE_TARGET"
  | "IDEMPOTENCY_CONFLICT"
  | "IDEMPOTENCY_IN_PROGRESS"
  | "POLICY_BLOCKED"
  | "EMERGENCY_STOP_ACTIVE"
  | "CAPACITY_LIMIT"
  | "STORE_UNAVAILABLE"
  | "BACKEND_UNAVAILABLE"
  | "ATTESTATION_KEY_UNAVAILABLE"
  | "WORKSPACE_ESCAPE_BLOCKED"
  | "DEPENDENCY_ACTIVE"
  | "CURSOR_EXPIRED"
  | "LOOP_DETECTED";

export interface RuntimeCapabilities {
  supports_worktree: boolean;
  supports_labels_lookup: boolean;
  supports_turn_identity: boolean;
  supports_history_cursor: boolean;
  send_modes: MessageMode[];
  supports_permission_decision: boolean;
  supports_confirmed_cancel: boolean;
  supports_parentage: boolean;
}

export interface RuntimeHostRecord {
  host_id: string;
  backend: RuntimeBackendKind;
  version: string;
  capability_snapshot: RuntimeCapabilities;
  health_status: "ONLINE" | "DEGRADED" | "OFFLINE" | "UNKNOWN";
  last_seen: string;
}

export interface RuntimeRunRecord {
  id: string;
  task_id: string;
  task_revision: number;
  attempt_no: number;
  runtime: RuntimeBackendKind;
  host_id: string;
  department_id: string;
  employee_id: string;
  session_id: string | null;
  external_turn_id: string | null;
  workspace_id: string | null;
  parent_run_id: string | null;
  origin_run_id: string | null;
  run_state: RunState;
  acceptance_state: AcceptanceState;
  observation_state: ObservationState;
  actor: string;
  policy_snapshot: Record<string, any>;
  deadline: string | null;
  version: number;
  last_event_seq: number;
  error_code: string;
  error_message: string;
  created_at: string;
  started_at: string | null;
  finished_at: string | null;
  updated_at: string;
}

export interface RuntimeCommandRecord {
  id: string;
  company_id: string;
  actor_id: string;
  operation: string;
  idempotency_key: string;
  request_hash: string;
  payload_json: Record<string, any>;
  run_id: string | null;
  target_session_id: string | null;
  target_turn_id: string | null;
  successor_run_id: string | null;
  dispatch_state: CommandState;
  backend_receipt: Record<string, any> | null;
  result_json: Record<string, any> | null;
  error_code: string;
  error_message: string;
  version: number;
  created_at: string;
  updated_at: string;
}

export interface RuntimeEventRecord {
  event_id: string;
  run_id: string;
  event_seq: number;
  event_type: string;
  source_event_key: string | null;
  source_cursor: string | null;
  payload: Record<string, any>;
  occurred_at: string;
  received_at: string;
}

export interface RuntimeWorkspaceRecord {
  id: string;
  repo_id: string;
  backend_workspace_id: string;
  kind: WorkspaceKind;
  canonical_path: string;
  base_commit: string;
  branch: string;
  task_id: string;
  department_id: string;
  lifecycle: "ACTIVE" | "ARCHIVED" | "CLEANED";
  version: number;
  retention_until: string | null;
  created_at: string;
  updated_at: string;
}

export interface RuntimeArtifactRecord {
  id: string;
  run_id: string;
  output_relative_path: string;
  artifact_role?: string;
  media_type: string;
  byte_size: number;
  sha256: string;
  validation_result: {
    valid: boolean;
    checks: string[];
    errors: string[];
    hidden_from_chairman?: boolean;
    superseded_by_epoch?: number;
  };
  exporter_version: string;
  created_at: string;
}

export interface RuntimeCheckReceiptRecord {
  id: string;
  run_id: string;
  task_id: string;
  task_revision: number;
  check_name: string;
  check_kind: "MACHINE" | "MANUAL";
  passed: boolean;
  command: string;
  exit_code: number | null;
  artifact_sha256: string;
  artifact_catalog_sha256?: string;
  execution_id?: string;
  commit_sha?: string;
  tree_digest?: string;
  reviewer_actor: string;
  output_digest: string;
  detail: string;
  recorded_at: string;
}

export interface RuntimeAcceptanceRecord {
  id: string;
  run_id: string;
  criteria_version: number;
  artifact_hashes: string[];
  checks: Array<{
    name: string;
    passed: boolean;
    detail?: string;
    check_kind?: "MACHINE" | "MANUAL";
    receipt_id?: string;
    reviewer_actor?: string;
  }>;
  decision: "PASSED" | "FAILED" | "SUPERSEDED";
  reason: string;
  successor_run_id: string | null;
  actor: string;
  created_at: string;
}

export interface RuntimePermissionRecord {
  permission_id: string;
  session_id: string;
  run_id: string;
  turn_id: string;
  request_hash: string;
  summary: string;
  status: "PENDING" | "ALLOWED" | "DENIED" | "EXPIRED";
  expires_at: string;
  decision_actor: string | null;
  decision_receipt: Record<string, any> | null;
  version: number;
  created_at: string;
  updated_at: string;
}

export interface RuntimeMessageRecord {
  message_id: string;
  command_id: string;
  source_session_id: string | null;
  target_session_id: string | null;
  source_run_id: string | null;
  target_run_id: string;
  resulting_run_id: string | null;
  handoff_id: string | null;
  mode: MessageMode;
  payload_hash: string;
  body_text: string;
  delivery_state: DeliveryState;
  receipt: Record<string, any> | null;
  expires_at: string | null;
  created_at: string;
  updated_at: string;
}

export interface TriggerRuleRecord {
  rule_id: string;
  version: number;
  name: string;
  source: string;
  connector_id: string;
  event_types: string[];
  filter_spec: Array<{
    field: string;
    op: "eq" | "neq" | "contains" | "starts_with" | "in" | "exists";
    value: any;
  }>;
  task_template_id: string;
  allowed_scope: string;
  enabled: boolean;
  dedup_policy: string;
  expiry_seconds: number;
  max_concurrency: number;
  created_at: string;
  updated_at: string;
}

export interface CorrelationKey {
  run_id: string;
  command_id?: string;
  task_id?: string;
  external_agent_id?: string;
}

export interface SessionRef {
  host_id: string;
  session_id: string;
  external_agent_id: string;
  external_turn_id?: string | null;
}

export interface SessionSnapshot {
  external_agent_id: string;
  host_id: string;
  state: "IDLE" | "RUNNING" | "WAITING_PERMISSION" | "COMPLETED" | "FAILED" | "CANCELLED" | "UNKNOWN";
  external_turn_id?: string;
  labels?: Record<string, string>;
  output_text?: string;
  error?: string;
  observed_at: string;
  raw?: Record<string, any>;
}

export interface SessionReceipt {
  status: "ACCEPTED" | "CONFIRMED" | "UNKNOWN" | "FAILED";
  external_agent_id?: string;
  external_turn_id?: string;
  error_code?: RuntimeErrorCode;
  error?: string;
  observed_at: string;
  raw?: Record<string, any>;
}

export interface DeliveryReceipt {
  status: "ACCEPTED" | "CONFIRMED" | "UNKNOWN" | "FAILED";
  external_turn_id?: string;
  output_text?: string;
  error_code?: RuntimeErrorCode;
  error?: string;
  observed_at: string;
  raw?: Record<string, any>;
}

export interface CancelReceipt {
  status: "ACCEPTED" | "CONFIRMED" | "ALREADY_FINISHED" | "FAILED" | "UNKNOWN";
  external_turn_id?: string;
  error?: string;
  observed_at: string;
  raw?: Record<string, any>;
}

export interface DecisionReceipt {
  status: "CONFIRMED" | "FAILED" | "UNKNOWN";
  error?: string;
  observed_at: string;
}

export interface ArchiveReceipt {
  status: "CONFIRMED" | "FAILED" | "UNKNOWN";
  error?: string;
  observed_at: string;
}

export interface AuthorizedSessionInput {
  run_id: string;
  command_id: string;
  task_id: string;
  host_id: string;
  department_id: string;
  employee_id: string;
  provider: string;
  model: string;
  effort?: string;
  permission_mode?: "full-access" | "standard" | "read-only";
  workspace_path?: string;
  parent_external_id?: string;
  labels: Record<string, string>;
}

export interface AuthorizedPromptCommand {
  run_id: string;
  command_id: string;
  task_id?: string;
  department_id?: string;
  ref: SessionRef;
  mode: MessageMode;
  prompt: string;
  images?: string[];
  timeout_ms?: number;
  provider: string;
  model: string;
  effort?: string;
  permission_mode?: "full-access" | "standard" | "read-only";
  cwd?: string;
}

export interface AuthorizedCancelCommand {
  run_id: string;
  command_id: string;
  ref: SessionRef;
  reason: string;
  include_children?: boolean;
}

export interface AuthorizedPermissionDecision {
  run_id: string;
  ref: SessionRef;
  permission_id: string;
  decision: "allow" | "deny";
  actor: string;
}

export interface AuthorizedArchiveCommand {
  ref: SessionRef;
  reason: string;
}

export interface HistoryPage {
  events: Array<{
    source_event_key: string;
    source_cursor: string;
    event_type: string;
    payload: Record<string, any>;
    occurred_at: string;
  }>;
  next_cursor: string | null;
  history_complete: boolean;
}

export interface AgentRuntimeAdapter {
  readonly backend: RuntimeBackendKind;
  capabilities(hostId: string): Promise<RuntimeCapabilities>;
  createSession(input: AuthorizedSessionInput): Promise<SessionReceipt>;
  findSessions(correlation: CorrelationKey): Promise<SessionSnapshot[]>;
  inspectSession(ref: SessionRef): Promise<SessionSnapshot>;
  send(input: AuthorizedPromptCommand): Promise<DeliveryReceipt>;
  cancel(input: AuthorizedCancelCommand): Promise<CancelReceipt>;
  decidePermission(input: AuthorizedPermissionDecision): Promise<DecisionReceipt>;
  readHistory(ref: SessionRef, cursor?: string): Promise<HistoryPage>;
  archive(input: AuthorizedArchiveCommand): Promise<ArchiveReceipt>;
}

export class RuntimeApiError extends Error {
  readonly httpStatus: number;
  readonly code: RuntimeErrorCode;
  readonly retryable: boolean;
  readonly extra: Record<string, any>;

  constructor(
    httpStatus: number,
    code: RuntimeErrorCode,
    message: string,
    opts: { retryable?: boolean; extra?: Record<string, any> } = {}
  ) {
    super(message);
    this.name = "RuntimeApiError";
    this.httpStatus = httpStatus;
    this.code = code;
    this.retryable = Boolean(opts.retryable);
    this.extra = opts.extra || {};
  }

  toResponseBody(correlationId = "") {
    return {
      error: {
        code: this.code,
        message: this.message,
        retryable: this.retryable,
        ...this.extra,
        ...(correlationId ? { correlation_id: correlationId } : {}),
      },
    };
  }
}
