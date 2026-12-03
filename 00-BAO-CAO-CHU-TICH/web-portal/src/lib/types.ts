export type WorkStatus = "WORKING" | "IDLE" | "ON_BREAK" | "OFFLINE" | "PAUSED";

export interface DeskPosition {
  x: number;
  y: number;
  z: number;
  zone: string;
}

export interface AgentRecord {
  id: string;
  employee_code: string;
  department_id: string;
  department_name?: string;
  department_code?: string;
  display_name: string;
  name: string; // codename
  job_title: string;
  role: string;
  level: string;
  team: string;
  team_id?: string;
  ai_provider: string;
  ai_model: string;
  model_tier: string;
  status: "ACTIVE" | "PAUSED";
  work_status: WorkStatus;
  task: string;
  current_task: string;
  avatar_color: string;
  desk_position: DeskPosition;
  managed_by_hr?: string;
  last_action_at?: string;
  added_at?: string;
}

export interface DepartmentSummary {
  department_id: string;
  department_code: string;
  department_name: string;
  path: string;
  parent_id: string;
  tier: string;
  reports_to: string;
  status: "ACTIVE" | "PAUSED";
  health: string;
  orchestrator?: {
    name?: string;
    model_tier?: string;
    ao_project_id?: string;
    paseo_workspace_path?: string;
  };
  agents_summary: {
    total: number;
    active: number;
    paused: number;
    working?: number;
    idle?: number;
    resting?: number;
  };
  kpi_summary: {
    avg_progress_pct: number;
    on_track: number;
    at_risk: number;
    off_track: number;
    total: number;
  };
  resources_count: number;
  tools_count: number;
  deliverables_count: number;
  open_directives_count: number;
  open_reworks_count: number;
  highlights?: string;
}

export interface ActivityLogEntry {
  id?: number;
  agent_id: string;
  employee_code: string;
  display_name?: string;
  department_id: string;
  department_name?: string;
  previous_status: string;
  new_status: string;
  action_note: string;
  actor: string;
  created_at: string;
}

export interface DbStatus {
  engine: "MySQL";
  connected: boolean;
  host: string;
  port: number;
  database: string;
  mode: "MYSQL_LIVE" | "JSON_FALLBACK";
  detail: string;
}

export interface AiModelOption {
  id: string;
  tier: string;
  recommended_for: string;
}

export interface AiProviderInfo {
  id: string;
  name: string;
  api_protocol: string;
  env_key: string;
  cli_command: string;
  models: AiModelOption[];
}

export type RequisitionType = "REQUEST_HIRE" | "REQUEST_TRANSFER" | "REQUEST_PROMOTE";
export type RequisitionStatus = "PENDING" | "FULFILLED" | "REJECTED";

export interface HrRequisition {
  req_id: string;
  request_type: RequisitionType;
  requesting_department: string;
  target_department: string | null;
  target_agent_id: string | null;
  requested_job_title: string;
  requested_level: string;
  requested_team?: string | null;
  preferred_provider: string;
  preferred_model: string;
  quantity: number;
  justification: string;
  status: RequisitionStatus;
  fulfilled_agent_id: string | null;
  fulfilled_employee_code: string | null;
  hr_note: string;
  created_at: string;
  processed_at: string | null;
}
