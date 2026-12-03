-- ============================================================================
-- NEXTAI GROUP OS v5.1 — MYSQL 8.x PRODUCTION DATABASE SCHEMA
-- Phuc vu Web Portal Next.js + Phong Nhan Su + Muc Action + Van Phong 3D Ao
-- ============================================================================

CREATE DATABASE IF NOT EXISTS nextai_corp
  CHARACTER SET utf8mb4
  COLLATE utf8mb4_unicode_ci;

USE nextai_corp;

-- 1. Thong tin Tap doan / Cong ty Mau
CREATE TABLE IF NOT EXISTS companies (
  id VARCHAR(80) PRIMARY KEY,
  company_name VARCHAR(160) NOT NULL,
  legal_display_name VARCHAR(255) NOT NULL,
  chairman_name VARCHAR(160) NOT NULL,
  is_reference_template TINYINT(1) NOT NULL DEFAULT 1,
  package_root VARCHAR(160) DEFAULT 'com.nextai.solution',
  config_json JSON,
  updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- 2. Danh muc 10+ Phong ban / Khoi Orchestrator (kem toa do khu vuc Van phong 3D)
CREATE TABLE IF NOT EXISTS departments (
  id VARCHAR(80) PRIMARY KEY,
  code VARCHAR(24) NOT NULL,
  name VARCHAR(200) NOT NULL,
  rel_path VARCHAR(300) NOT NULL,
  parent_id VARCHAR(80) NOT NULL,
  tier VARCHAR(60) NOT NULL,
  reports_to VARCHAR(160) NOT NULL,
  status ENUM('ACTIVE', 'PAUSED') NOT NULL DEFAULT 'ACTIVE',
  health VARCHAR(60) NOT NULL DEFAULT 'HEALTHY',
  mission TEXT,
  orchestrator_name VARCHAR(200),
  orchestrator_model VARCHAR(120),
  kpi_avg_pct DECIMAL(5,1) NOT NULL DEFAULT 0.0,
  zone_x DECIMAL(8,2) NOT NULL DEFAULT 0.00,
  zone_z DECIMAL(8,2) NOT NULL DEFAULT 0.00,
  zone_color VARCHAR(20) NOT NULL DEFAULT '#38bdf8',
  owns_json JSON,
  forbidden_json JSON,
  resources_json JSON,
  tools_json JSON,
  deliverables_json JSON,
  updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- 3. So bo Nhan su AI toan Tap doan (do PHONG NHAN SU quan ly — khong gioi han so luong)
CREATE TABLE IF NOT EXISTS agents (
  id VARCHAR(80) PRIMARY KEY,
  employee_code VARCHAR(40) NOT NULL UNIQUE,
  department_id VARCHAR(80) NOT NULL,
  display_name VARCHAR(160) NOT NULL,
  codename VARCHAR(160) NOT NULL,
  job_title VARCHAR(220) NOT NULL,
  level VARCHAR(80) NOT NULL DEFAULT 'Specialist',
  team VARCHAR(140) DEFAULT 'Chung',
  ai_provider VARCHAR(40) NOT NULL DEFAULT 'google',
  ai_model VARCHAR(100) NOT NULL DEFAULT 'gemini-2.5-flash',
  model_tier VARCHAR(100) DEFAULT 'Haiku / Flash',
  account_status ENUM('ACTIVE', 'PAUSED') NOT NULL DEFAULT 'ACTIVE',
  work_status ENUM('WORKING', 'IDLE', 'ON_BREAK', 'OFFLINE', 'PAUSED') NOT NULL DEFAULT 'WORKING',
  task_description TEXT,
  current_task TEXT,
  avatar_color VARCHAR(20) DEFAULT '#38bdf8',
  desk_x DECIMAL(8,2) NOT NULL DEFAULT 0.00,
  desk_y DECIMAL(8,2) NOT NULL DEFAULT 0.00,
  desk_z DECIMAL(8,2) NOT NULL DEFAULT 0.00,
  desk_zone VARCHAR(160) DEFAULT '',
  managed_by_hr VARCHAR(80) NOT NULL DEFAULT 'orch-nhan-su',
  last_action_at DATETIME DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  INDEX idx_agents_dept (department_id),
  INDEX idx_agents_work_status (work_status),
  CONSTRAINT fk_agents_dept FOREIGN KEY (department_id) REFERENCES departments(id) ON UPDATE CASCADE ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- 4. Luong Action Live (Lich su trang thai Lam viec / Nghi / Can thiep cua tung nhan su)
CREATE TABLE IF NOT EXISTS agent_activity_logs (
  id BIGINT AUTO_INCREMENT PRIMARY KEY,
  agent_id VARCHAR(80) NOT NULL,
  employee_code VARCHAR(40) NOT NULL,
  department_id VARCHAR(80) NOT NULL,
  previous_status VARCHAR(30),
  new_status VARCHAR(30) NOT NULL,
  action_note TEXT,
  actor VARCHAR(120) NOT NULL DEFAULT 'Phòng Nhân sự / Chủ tịch',
  created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
  INDEX idx_activity_agent (agent_id),
  INDEX idx_activity_created (created_at)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- 5. KPI Tap doan & KPI Phong ban
CREATE TABLE IF NOT EXISTS kpis (
  id VARCHAR(80) PRIMARY KEY,
  scope ENUM('GROUP', 'DEPARTMENT') NOT NULL,
  department_id VARCHAR(80) NOT NULL,
  name VARCHAR(300) NOT NULL,
  target_value DECIMAL(14,2) NOT NULL DEFAULT 100,
  current_value DECIMAL(14,2) NOT NULL DEFAULT 0,
  unit VARCHAR(60) DEFAULT '%',
  status VARCHAR(30) NOT NULL DEFAULT 'ON_TRACK',
  updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  INDEX idx_kpis_dept (department_id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- 6. Lich su Bao cao rieng tung Phong ban
CREATE TABLE IF NOT EXISTS department_reports (
  id BIGINT AUTO_INCREMENT PRIMARY KEY,
  department_id VARCHAR(80) NOT NULL,
  generated_at DATETIME NOT NULL,
  status VARCHAR(30) NOT NULL,
  health VARCHAR(40) NOT NULL,
  total_agents INT NOT NULL DEFAULT 0,
  working_agents INT NOT NULL DEFAULT 0,
  resting_agents INT NOT NULL DEFAULT 0,
  kpi_avg_pct DECIMAL(5,1) NOT NULL DEFAULT 0.0,
  report_json JSON,
  INDEX idx_dept_rep_dept_time (department_id, generated_at)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- 7. Lich su Bao cao rieng cua Chu tich (Executive Snapshot)
CREATE TABLE IF NOT EXISTS chairman_reports (
  id BIGINT AUTO_INCREMENT PRIMARY KEY,
  generated_at DATETIME NOT NULL,
  total_orchestrators INT NOT NULL DEFAULT 0,
  total_agents INT NOT NULL DEFAULT 0,
  working_agents INT NOT NULL DEFAULT 0,
  resting_agents INT NOT NULL DEFAULT 0,
  group_kpi_avg_pct DECIMAL(5,1) NOT NULL DEFAULT 0.0,
  audit_verdict VARCHAR(40) NOT NULL,
  pending_escalations INT NOT NULL DEFAULT 0,
  report_json JSON,
  INDEX idx_chair_rep_time (generated_at)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- 8. Hang doi Escalation cho Chu tich duyet
CREATE TABLE IF NOT EXISTS escalations (
  escalation_id VARCHAR(60) PRIMARY KEY,
  priority VARCHAR(20) NOT NULL DEFAULT 'HIGH',
  status VARCHAR(30) NOT NULL DEFAULT 'PENDING',
  from_department VARCHAR(80) NOT NULL,
  from_agent VARCHAR(200),
  title VARCHAR(300),
  question TEXT,
  action_required TEXT,
  chairman_decision_note TEXT,
  created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
  decided_at DATETIME NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- 9. Nhat ky Can thiep Truc tiep cua Chu tich (Web / ao / paseo / CLI)
CREATE TABLE IF NOT EXISTS interventions (
  intervention_id VARCHAR(60) PRIMARY KEY,
  department_id VARCHAR(80) NOT NULL,
  department_name VARCHAR(200),
  agent_id VARCHAR(80),
  action VARCHAR(60) NOT NULL,
  adapter VARCHAR(40) NOT NULL DEFAULT 'local',
  message TEXT,
  dispatch_status VARCHAR(80),
  command_preview TEXT,
  dispatch_output TEXT,
  created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
  INDEX idx_interventions_dept (department_id),
  INDEX idx_interventions_created (created_at)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- 10. Hop dong & Phieu Ban Giao Lien Phong
CREATE TABLE IF NOT EXISTS department_contracts (
  contract_id VARCHAR(40) PRIMARY KEY,
  from_department VARCHAR(80) NOT NULL,
  to_department VARCHAR(80) NOT NULL,
  artifact_type VARCHAR(120) NOT NULL,
  description TEXT,
  no_overlap_rule TEXT
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS handoffs (
  handoff_id VARCHAR(60) PRIMARY KEY,
  contract_id VARCHAR(40) NOT NULL,
  from_department VARCHAR(80) NOT NULL,
  to_department VARCHAR(80) NOT NULL,
  title VARCHAR(300) NOT NULL,
  deliverable_path VARCHAR(400),
  status VARCHAR(40) NOT NULL DEFAULT 'OPEN',
  constraints_json JSON,
  created_at DATETIME DEFAULT CURRENT_TIMESTAMP
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- 11. Kho Chung Cat Loi (Errors Registry) & 12. Kho Chung Cat Quy Trinh (Playbooks)
CREATE TABLE IF NOT EXISTS distilled_errors (
  id VARCHAR(40) PRIMARY KEY,
  title VARCHAR(300) NOT NULL,
  department VARCHAR(80) NOT NULL,
  severity VARCHAR(24) NOT NULL DEFAULT 'HIGH',
  symptom TEXT,
  root_cause TEXT,
  guardrail TEXT,
  reusable_for_future_companies TINYINT(1) NOT NULL DEFAULT 1,
  status VARCHAR(40) NOT NULL DEFAULT 'DISTILLED_ACTIVE',
  recorded_at DATETIME DEFAULT CURRENT_TIMESTAMP
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS proven_playbooks (
  id VARCHAR(40) PRIMARY KEY,
  name VARCHAR(300) NOT NULL,
  owner_department VARCHAR(80) NOT NULL,
  category VARCHAR(80) NOT NULL,
  summary TEXT,
  expected_impact TEXT,
  reusable_for_future_companies TINYINT(1) NOT NULL DEFAULT 1,
  status VARCHAR(40) NOT NULL DEFAULT 'PROVEN_BLUEPRINT',
  recorded_at DATETIME DEFAULT CURRENT_TIMESTAMP
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- 13. Phieu Yeu Cau Nhan Su (Orchestrator phong ban gui sang PHONG NHAN SU cap ma/chuc vu/dieu chuyen)
CREATE TABLE IF NOT EXISTS hr_requisitions (
  req_id VARCHAR(60) PRIMARY KEY,
  request_type ENUM('REQUEST_HIRE', 'REQUEST_TRANSFER', 'REQUEST_PROMOTE') NOT NULL DEFAULT 'REQUEST_HIRE',
  requesting_department VARCHAR(80) NOT NULL,
  target_department VARCHAR(80) DEFAULT NULL,
  target_agent_id VARCHAR(80) DEFAULT NULL,
  requested_job_title VARCHAR(220) NOT NULL,
  requested_level VARCHAR(80) DEFAULT 'Specialist',
  preferred_provider VARCHAR(40) DEFAULT 'google',
  preferred_model VARCHAR(100) DEFAULT 'gemini-2.5-flash',
  quantity INT NOT NULL DEFAULT 1,
  justification TEXT,
  status ENUM('PENDING', 'FULFILLED', 'REJECTED') NOT NULL DEFAULT 'PENDING',
  fulfilled_agent_id VARCHAR(80) DEFAULT NULL,
  fulfilled_employee_code VARCHAR(40) DEFAULT NULL,
  hr_note TEXT,
  created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
  processed_at DATETIME NULL,
  INDEX idx_hr_req_status (status),
  INDEX idx_hr_req_dept (requesting_department)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- 14. Yeu cau tu Chu tich gui xuong CEO
CREATE TABLE IF NOT EXISTS chairman_requests (
  request_id VARCHAR(60) PRIMARY KEY,
  title VARCHAR(300) NOT NULL,
  description TEXT,
  priority ENUM('LOW', 'MEDIUM', 'HIGH', 'URGENT') NOT NULL DEFAULT 'HIGH',
  deadline DATE NULL,
  status ENUM('OPEN', 'IN_PROGRESS', 'COMPLETED', 'DELAYED') NOT NULL DEFAULT 'IN_PROGRESS',
  progress_pct INT NOT NULL DEFAULT 0,
  created_by VARCHAR(120) NOT NULL DEFAULT 'Chủ tịch Tony Phạm',
  created_at DATETIME DEFAULT CURRENT_TIMESTAMP
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- 15. Bang phan cong cua CEO xuong tung Khoi / Phong ban
CREATE TABLE IF NOT EXISTS ceo_assignments (
  assignment_id VARCHAR(60) PRIMARY KEY,
  chairman_request_id VARCHAR(60) DEFAULT NULL,
  department_id VARCHAR(80) NOT NULL,
  department_name VARCHAR(200) NOT NULL,
  director_name VARCHAR(160) DEFAULT '',
  title VARCHAR(300) NOT NULL,
  description TEXT,
  priority ENUM('LOW', 'MEDIUM', 'HIGH', 'URGENT') NOT NULL DEFAULT 'HIGH',
  progress_pct INT NOT NULL DEFAULT 0,
  deadline DATE NULL,
  status ENUM('NOT_STARTED', 'IN_PROGRESS', 'COMPLETED', 'DELAYED', 'BLOCKED_ISSUE', 'ESCALATED_TO_CHAIRMAN') NOT NULL DEFAULT 'IN_PROGRESS',
  escalation_note TEXT,
  created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  INDEX idx_ceo_assign_dept (department_id),
  INDEX idx_ceo_assign_status (status)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- 16. Bang phan cong cong viec cho tung AI Agent trong tung Phong ban (Viec 1 lan & Lap hang ngay)
CREATE TABLE IF NOT EXISTS agent_tasks (
  task_id VARCHAR(60) PRIMARY KEY,
  ceo_assignment_id VARCHAR(60) DEFAULT NULL,
  department_id VARCHAR(80) NOT NULL,
  agent_id VARCHAR(80) NOT NULL,
  employee_code VARCHAR(40) NOT NULL,
  agent_display_name VARCHAR(160) NOT NULL,
  title VARCHAR(300) NOT NULL,
  description TEXT,
  task_type ENUM('ONE_TIME', 'DAILY_RECURRING') NOT NULL DEFAULT 'ONE_TIME',
  schedule_label VARCHAR(120) DEFAULT '',
  priority ENUM('LOW', 'MEDIUM', 'HIGH', 'URGENT') NOT NULL DEFAULT 'MEDIUM',
  progress_pct INT NOT NULL DEFAULT 0,
  deadline VARCHAR(60) DEFAULT '',
  status ENUM('TODO', 'IN_PROGRESS', 'COMPLETED', 'DELAYED', 'AGENT_ERROR', 'CANNOT_HANDLE', 'DIRECTOR_RESOLVED', 'ESCALATED_TO_CEO') NOT NULL DEFAULT 'IN_PROGRESS',
  issue_reason TEXT,
  reported_to_director TINYINT(1) NOT NULL DEFAULT 0,
  director_action_note TEXT,
  escalated_level ENUM('NONE', 'DIRECTOR', 'CEO', 'CHAIRMAN') NOT NULL DEFAULT 'NONE',
  created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  INDEX idx_agent_tasks_dept (department_id),
  INDEX idx_agent_tasks_agent (agent_id),
  INDEX idx_agent_tasks_status (status)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- 17. Cau hinh dinh tuyen Da-Model linh hoat (CEO=Claude, Code=Codex, Image=Gemini, Video=Veo 3)
CREATE TABLE IF NOT EXISTS model_routing_profiles (
  route_key VARCHAR(80) PRIMARY KEY,
  route_scope ENUM('CAPABILITY','DEPARTMENT') NOT NULL,
  primary_provider VARCHAR(40) NOT NULL,
  primary_model VARCHAR(120) NOT NULL,
  fallback_provider VARCHAR(40) DEFAULT '',
  fallback_model VARCHAR(120) DEFAULT '',
  overrides_json JSON NULL,
  updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- 18. Danh muc cam MCP / API / Token / Webhook cho tung phong ban
CREATE TABLE IF NOT EXISTS external_connectors (
  connector_id VARCHAR(80) PRIMARY KEY,
  name VARCHAR(255) NOT NULL,
  kind ENUM('MCP_SERVER','REST_API','OAUTH_TOKEN','WEBHOOK','BROWSER_CLI') NOT NULL,
  endpoint_or_command VARCHAR(500) NOT NULL,
  env_token_key VARCHAR(120) DEFAULT '',
  assigned_departments_json JSON NULL,
  enabled TINYINT(1) DEFAULT 1,
  last_status VARCHAR(40) DEFAULT 'UNCHECKED',
  last_message TEXT,
  updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- 19. Kho Skills & GitHub Repos Agent tu tim / cai dat (Do Smart Things)
CREATE TABLE IF NOT EXISTS agent_autonomy_assets (
  asset_id VARCHAR(120) PRIMARY KEY,
  asset_type ENUM('SKILL','GITHUB_REPO') NOT NULL,
  name VARCHAR(255) NOT NULL,
  source_url VARCHAR(500) DEFAULT '',
  license VARCHAR(60) DEFAULT 'MIT',
  local_path VARCHAR(500) DEFAULT '',
  assigned_departments_json JSON NULL,
  installed_by VARCHAR(120) DEFAULT 'Agent',
  created_at VARCHAR(40) DEFAULT ''
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- 20. Mirror Luat cung (Rule_for_Agents) & Tam nhin (File Markdown tren dia la Source of Truth, DB la Mirror/Audit)
CREATE TABLE IF NOT EXISTS corporate_knowledge_docs (
  doc_key VARCHAR(120) PRIMARY KEY,
  doc_type ENUM('CORE_RULE','DEPT_RULE','VISION') NOT NULL,
  department_id VARCHAR(80) DEFAULT NULL,
  rel_path VARCHAR(300) NOT NULL,
  title VARCHAR(255) NOT NULL,
  content_md MEDIUMTEXT NOT NULL,
  sha256 CHAR(64) NOT NULL,
  version INT NOT NULL DEFAULT 1,
  updated_by VARCHAR(120) NOT NULL DEFAULT 'Chủ tịch',
  updated_at DATETIME DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  INDEX idx_ckd_type (doc_type),
  INDEX idx_ckd_dept (department_id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- 21. Lich su phien ban chinh sua Luat cung & Tam nhin tren Web Portal (ho tro xem lich su & khoi phuc)
CREATE TABLE IF NOT EXISTS corporate_knowledge_revisions (
  id BIGINT AUTO_INCREMENT PRIMARY KEY,
  doc_key VARCHAR(120) NOT NULL,
  version INT NOT NULL DEFAULT 1,
  sha256 CHAR(64) NOT NULL,
  content_md MEDIUMTEXT NOT NULL,
  updated_by VARCHAR(120) NOT NULL DEFAULT 'Chủ tịch',
  note VARCHAR(300) DEFAULT '',
  created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
  INDEX idx_ckr_doc_ver (doc_key, version)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
