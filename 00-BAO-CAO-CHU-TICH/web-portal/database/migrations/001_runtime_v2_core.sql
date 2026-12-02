-- Migration 001: NextAI Runtime Coordinator & Agent Orchestration v2 Core Tables
-- Target: MySQL 8.4+ (UTF8MB4, UTC timestamps)
-- Spec: DacTaPhatTrienNextAIRuntimeVaDieuPhoiAgents_Codex_PHONG-BGS_02_12_2026.md (Section 5.2)

CREATE TABLE IF NOT EXISTS schema_migrations (
  version VARCHAR(64) PRIMARY KEY,
  name VARCHAR(255) NOT NULL,
  checksum VARCHAR(64) NOT NULL,
  applied_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS runtime_hosts (
  host_id VARCHAR(64) PRIMARY KEY,
  backend VARCHAR(32) NOT NULL,
  version VARCHAR(64) NOT NULL DEFAULT '',
  capability_snapshot JSON NOT NULL,
  secret_ref VARCHAR(255) NOT NULL DEFAULT '',
  health_status VARCHAR(32) NOT NULL DEFAULT 'UNKNOWN',
  last_seen DATETIME(3) NULL,
  created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  updated_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS runtime_workspaces (
  id VARCHAR(64) PRIMARY KEY,
  repo_id VARCHAR(128) NOT NULL DEFAULT '',
  backend_workspace_id VARCHAR(128) NOT NULL DEFAULT '',
  kind VARCHAR(32) NOT NULL,
  canonical_path VARCHAR(1024) NOT NULL,
  base_commit VARCHAR(64) NOT NULL DEFAULT '',
  branch VARCHAR(255) NOT NULL DEFAULT '',
  task_id VARCHAR(64) NOT NULL,
  lifecycle VARCHAR(32) NOT NULL DEFAULT 'ACTIVE',
  version INT NOT NULL DEFAULT 1,
  retention_until DATETIME(3) NULL,
  created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  updated_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
  INDEX idx_rw_task (task_id),
  INDEX idx_rw_lifecycle (lifecycle)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS runtime_sessions (
  id VARCHAR(64) PRIMARY KEY,
  host_id VARCHAR(64) NOT NULL,
  external_agent_id VARCHAR(128) NOT NULL,
  employee_id VARCHAR(64) NOT NULL,
  department_id VARCHAR(64) NOT NULL,
  workspace_id VARCHAR(64) NULL,
  provider VARCHAR(64) NOT NULL DEFAULT '',
  model VARCHAR(128) NOT NULL DEFAULT '',
  parent_session_id VARCHAR(64) NULL,
  depth INT NOT NULL DEFAULT 0,
  status VARCHAR(32) NOT NULL DEFAULT 'ACTIVE',
  created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  updated_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
  UNIQUE KEY uq_rs_host_ext (host_id, external_agent_id),
  INDEX idx_rs_parent (parent_session_id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS runtime_runs (
  id VARCHAR(64) PRIMARY KEY,
  task_id VARCHAR(64) NOT NULL,
  task_revision INT NOT NULL DEFAULT 1,
  attempt_no INT NOT NULL DEFAULT 1,
  runtime VARCHAR(32) NOT NULL,
  host_id VARCHAR(64) NOT NULL,
  department_id VARCHAR(64) NOT NULL DEFAULT '',
  employee_id VARCHAR(64) NOT NULL DEFAULT '',
  session_id VARCHAR(64) NULL,
  external_turn_id VARCHAR(128) NULL,
  workspace_id VARCHAR(64) NULL,
  parent_run_id VARCHAR(64) NULL,
  origin_run_id VARCHAR(64) NULL,
  run_state VARCHAR(32) NOT NULL DEFAULT 'QUEUED',
  acceptance_state VARCHAR(32) NOT NULL DEFAULT 'NOT_READY',
  observation_state VARCHAR(32) NOT NULL DEFAULT 'FRESH',
  actor VARCHAR(128) NOT NULL DEFAULT '',
  policy_snapshot JSON NOT NULL,
  deadline DATETIME(3) NULL,
  version INT NOT NULL DEFAULT 1,
  last_event_seq BIGINT NOT NULL DEFAULT 0,
  error_code VARCHAR(64) NOT NULL DEFAULT '',
  error_message TEXT NULL,
  created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  started_at DATETIME(3) NULL,
  finished_at DATETIME(3) NULL,
  updated_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
  UNIQUE KEY uq_rr_task_attempt (task_id, attempt_no),
  INDEX idx_rr_state (run_state),
  INDEX idx_rr_dept (department_id),
  INDEX idx_rr_parent (parent_run_id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS runtime_commands (
  id VARCHAR(64) PRIMARY KEY,
  company_id VARCHAR(64) NOT NULL,
  actor_id VARCHAR(128) NOT NULL,
  operation VARCHAR(64) NOT NULL,
  idempotency_key VARCHAR(128) NOT NULL,
  request_hash VARCHAR(64) NOT NULL,
  payload_json JSON NOT NULL,
  run_id VARCHAR(64) NULL,
  target_session_id VARCHAR(64) NULL,
  target_turn_id VARCHAR(128) NULL,
  successor_run_id VARCHAR(64) NULL,
  dispatch_state VARCHAR(32) NOT NULL DEFAULT 'ACCEPTED',
  backend_receipt JSON NULL,
  result_json JSON NULL,
  error_code VARCHAR(64) NOT NULL DEFAULT '',
  error_message TEXT NULL,
  version INT NOT NULL DEFAULT 1,
  created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  updated_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
  UNIQUE KEY uq_rc_idem (company_id, actor_id, operation, idempotency_key),
  INDEX idx_rc_run (run_id),
  INDEX idx_rc_state (dispatch_state)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS runtime_claims (
  task_id VARCHAR(64) PRIMARY KEY,
  run_id VARCHAR(64) NOT NULL,
  owner_id VARCHAR(128) NOT NULL,
  lease_until DATETIME(3) NOT NULL,
  fencing_token BIGINT NOT NULL DEFAULT 1,
  updated_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
  UNIQUE KEY uq_rclaim_run (run_id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS runtime_session_claims (
  session_id VARCHAR(64) PRIMARY KEY,
  run_id VARCHAR(64) NOT NULL,
  owner_id VARCHAR(128) NOT NULL,
  lease_until DATETIME(3) NOT NULL,
  fencing_token BIGINT NOT NULL DEFAULT 1,
  updated_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS runtime_events (
  event_id VARCHAR(64) PRIMARY KEY,
  run_id VARCHAR(64) NOT NULL,
  event_seq BIGINT NOT NULL,
  event_type VARCHAR(64) NOT NULL,
  source_event_key VARCHAR(128) NULL,
  source_cursor VARCHAR(128) NULL,
  payload JSON NOT NULL,
  occurred_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  received_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  UNIQUE KEY uq_re_run_seq (run_id, event_seq),
  UNIQUE KEY uq_re_run_src (run_id, source_event_key)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS runtime_messages (
  message_id VARCHAR(64) PRIMARY KEY,
  command_id VARCHAR(64) NOT NULL,
  source_session_id VARCHAR(64) NULL,
  target_session_id VARCHAR(64) NULL,
  source_run_id VARCHAR(64) NULL,
  target_run_id VARCHAR(64) NOT NULL,
  resulting_run_id VARCHAR(64) NULL,
  handoff_id VARCHAR(64) NULL,
  mode VARCHAR(32) NOT NULL,
  payload_hash VARCHAR(64) NOT NULL,
  body_text MEDIUMTEXT NOT NULL,
  delivery_state VARCHAR(32) NOT NULL DEFAULT 'ACCEPTED',
  receipt JSON NULL,
  expires_at DATETIME(3) NULL,
  created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  updated_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
  INDEX idx_rm_target (target_run_id),
  INDEX idx_rm_state (delivery_state)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS runtime_observations (
  session_id VARCHAR(64) PRIMARY KEY,
  observer_owner VARCHAR(128) NOT NULL,
  source_epoch INT NOT NULL DEFAULT 1,
  source_seq BIGINT NOT NULL DEFAULT 0,
  projection_version INT NOT NULL DEFAULT 1,
  history_complete TINYINT(1) NOT NULL DEFAULT 1,
  last_observed_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS runtime_permissions (
  permission_id VARCHAR(64) PRIMARY KEY,
  session_id VARCHAR(64) NOT NULL,
  run_id VARCHAR(64) NOT NULL,
  turn_id VARCHAR(128) NOT NULL DEFAULT '',
  request_hash VARCHAR(64) NOT NULL,
  summary VARCHAR(512) NOT NULL DEFAULT '',
  status VARCHAR(32) NOT NULL DEFAULT 'PENDING',
  expires_at DATETIME(3) NOT NULL,
  decision_actor VARCHAR(128) NULL,
  decision_receipt JSON NULL,
  version INT NOT NULL DEFAULT 1,
  created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  updated_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
  INDEX idx_rp_run (run_id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS runtime_finish_subscriptions (
  subscription_id VARCHAR(64) PRIMARY KEY,
  parent_session_id VARCHAR(64) NULL,
  parent_run_id VARCHAR(64) NOT NULL,
  child_session_id VARCHAR(64) NULL,
  child_run_id VARCHAR(64) NOT NULL,
  ownership_policy VARCHAR(64) NOT NULL DEFAULT 'PARENT_OBSERVES',
  observed_outcome_version INT NOT NULL DEFAULT 0,
  notification_id VARCHAR(64) NULL,
  delivery_state VARCHAR(32) NOT NULL DEFAULT 'ACTIVE',
  created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  updated_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
  UNIQUE KEY uq_rfs_pair (parent_run_id, child_run_id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS runtime_artifacts (
  id VARCHAR(64) PRIMARY KEY,
  run_id VARCHAR(64) NOT NULL,
  output_relative_path VARCHAR(1024) NOT NULL,
  media_type VARCHAR(128) NOT NULL DEFAULT 'text/markdown',
  byte_size BIGINT NOT NULL DEFAULT 0,
  sha256 VARCHAR(64) NOT NULL,
  validation_result JSON NOT NULL,
  exporter_version VARCHAR(32) NOT NULL DEFAULT '2.0.0',
  created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  INDEX idx_ra_run (run_id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS runtime_acceptance (
  id VARCHAR(64) PRIMARY KEY,
  run_id VARCHAR(64) NOT NULL,
  criteria_version INT NOT NULL DEFAULT 1,
  artifact_hashes JSON NOT NULL,
  checks JSON NOT NULL,
  decision VARCHAR(32) NOT NULL,
  reason TEXT NULL,
  successor_run_id VARCHAR(64) NULL,
  actor VARCHAR(128) NOT NULL,
  created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  INDEX idx_racc_run (run_id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS runtime_outbox (
  operation_id VARCHAR(64) PRIMARY KEY,
  aggregate_id VARCHAR(64) NOT NULL,
  aggregate_version INT NOT NULL DEFAULT 1,
  target VARCHAR(64) NOT NULL,
  payload JSON NOT NULL,
  delivery_state VARCHAR(32) NOT NULL DEFAULT 'PENDING',
  attempts INT NOT NULL DEFAULT 0,
  last_error TEXT NULL,
  created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  updated_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
  INDEX idx_ro_state (delivery_state)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS runtime_applied_operations (
  operation_id VARCHAR(64) PRIMARY KEY,
  target VARCHAR(64) NOT NULL,
  applied_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS integration_events (
  event_id VARCHAR(64) PRIMARY KEY,
  source VARCHAR(64) NOT NULL,
  connector_id VARCHAR(64) NOT NULL,
  external_event_id VARCHAR(128) NOT NULL,
  event_type VARCHAR(128) NOT NULL,
  payload_hash VARCHAR(64) NOT NULL,
  sanitized_payload JSON NOT NULL,
  correlation_id VARCHAR(128) NULL,
  origin_run_id VARCHAR(64) NULL,
  status VARCHAR(32) NOT NULL DEFAULT 'RECEIVED',
  occurred_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  received_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  UNIQUE KEY uq_ie_conn_ext (connector_id, external_event_id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS trigger_rules (
  rule_id VARCHAR(64) PRIMARY KEY,
  version INT NOT NULL DEFAULT 1,
  name VARCHAR(255) NOT NULL,
  source VARCHAR(64) NOT NULL,
  connector_id VARCHAR(64) NOT NULL,
  event_types JSON NOT NULL,
  filter_spec JSON NOT NULL,
  task_template_id VARCHAR(128) NOT NULL,
  allowed_scope VARCHAR(128) NOT NULL,
  enabled TINYINT(1) NOT NULL DEFAULT 0,
  dedup_policy VARCHAR(64) NOT NULL DEFAULT 'DELIVERY_ID',
  expiry_seconds INT NOT NULL DEFAULT 3600,
  max_concurrency INT NOT NULL DEFAULT 2,
  created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  updated_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS trigger_runs (
  id VARCHAR(64) PRIMARY KEY,
  event_id VARCHAR(64) NOT NULL,
  rule_id VARCHAR(64) NOT NULL,
  rule_version INT NOT NULL,
  match_result VARCHAR(32) NOT NULL,
  task_id VARCHAR(64) NULL,
  run_id VARCHAR(64) NULL,
  status VARCHAR(32) NOT NULL,
  receipt JSON NULL,
  created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  UNIQUE KEY uq_tr_event_rule (event_id, rule_id, rule_version)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
