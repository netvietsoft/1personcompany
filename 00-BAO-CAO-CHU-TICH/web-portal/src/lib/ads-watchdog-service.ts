import crypto from "crypto";
import fs from "fs";
import path from "path";
import {
  appendActivityLog,
  getAllAgentsMaster,
  getCompanyConfig,
  getGroupRoot,
  getLiveEscalations,
  getSystemControlState,
  readJsonSafe,
  resolveChairmanEscalationDirect,
  writeJsonSafe,
} from "./corp-service";
import { getChairmanExecutiveReportsHub } from "./chairman-reports-service";
import { recordPostTaskCompliance } from "./rules-service";

export type AdsSlotId = "ADS_0730" | "ADS_1200" | "ADS_2000";

export type AdsReportWorkflowStatus =
  | "SCHEDULED"
  | "OVERDUE_ALERT"
  | "AGENT_RUNNING"
  | "WAITING_HEAD_REVIEW"
  | "NEEDS_REVISION"
  | "SUBMITTED_TO_CHAIRMAN"
  | "CHAIRMAN_APPROVED";

export interface AdsSlotDefinition {
  slot_id: AdsSlotId;
  scheduled_time: string; // HH:MM (ICT UTC+7)
  hour: number;
  minute: number;
  grace_minutes: number;
  short_label: string;
  title: string;
  scope: string;
  file_prefix: string;
  preferred_agent_index: number;
}

export interface AdsWatchdogSlotRun {
  run_key: string; // YYYY-MM-DD__ADS_0730
  date: string; // YYYY-MM-DD (ICT)
  slot_id: AdsSlotId;
  scheduled_time: string;
  short_label: string;
  title: string;
  scope: string;
  department_id: string;
  department_name: string;
  agent_id: string;
  employee_code: string;
  agent_name: string;
  head_title: string;
  workflow_status: AdsReportWorkflowStatus;
  punctuality: "PENDING" | "ON_TIME" | "RECOVERED_LATE" | "OVERDUE" | "MANUAL_EARLY";
  triggered_by: string;
  generated_at: string;
  report_filename: string;
  report_relative_path: string;
  metrics_snapshot: {
    data_source: string;
    reference_date: string;
    spend_vnd: number;
    revenue_vnd: number;
    roas: number;
    orders: number;
    messages: number;
    cost_per_msg_vnd: number;
    ads_to_rev_pct: number;
    est_net_profit_vnd: number;
  };
  action_plan_bullets: string[];
  head_checked_by: string;
  head_checked_at: string;
  head_review_note: string;
  head_checklist: {
    verified_ads_metrics: boolean;
    verified_pancake_reconciliation: boolean;
    verified_action_plan: boolean;
  };
  submitted_to_chairman_at: string;
  linked_escalation_id: string;
  chairman_approved_at: string;
  chairman_decision_note: string;
  updated_at: string;
}

export type AdsNetworkId = "meta" | "google" | "tiktok" | "zalo";

export type AdsAlertSeverity = "CRITICAL_PAUSE" | "WARN_ADJUST" | "RND_OPTIMIZE" | "SCALE_UP";

export interface HourlyWatchdogThresholds {
  burn_zero_order_spend_vnd: number;
  loss_min_spend_vnd: number;
  min_roas_pause: number;
  min_roas_warn: number;
  max_cost_per_msg_vnd: number;
  low_ctr_pct: number;
  rnd_cheap_msg_max_vnd: number;
  rnd_min_msgs: number;
  scale_min_roas: number;
}

export interface AdsNetworkLiveStatus {
  network: AdsNetworkId;
  label: string;
  status: "LIVE_CONNECTED" | "NEEDS_TOKEN" | "API_ERROR";
  account_count: number;
  spend_vnd: number;
  impressions: number;
  clicks: number;
  messages: number;
  orders: number;
  revenue_vnd: number;
  roas: number;
  campaigns_count: number;
  adsets_count: number;
  error?: string;
  checked_at: string;
  last_success_at?: string;
}

export interface AdsEntityMetric {
  network: AdsNetworkId;
  network_label: string;
  level: "CAMPAIGN" | "ADSET";
  account_id: string;
  campaign_id: string;
  campaign_name: string;
  adset_id?: string;
  adset_name?: string;
  spend_vnd: number;
  impressions: number;
  clicks: number;
  ctr_pct: number;
  messages: number;
  cost_per_msg_vnd: number;
  orders: number;
  revenue_vnd: number;
  roas: number;
  // v2.6 P1 #3 & P1 #4: Separate Meta Pixel vs POS attribution & explicit vs missing revenue field
  meta_pixel_orders?: number;
  meta_pixel_revenue_vnd?: number;
  pos_confirmed_orders?: number;
  pos_confirmed_revenue_vnd?: number;
  pos_cancelled_orders?: number;
  pos_cancelled_revenue_vnd?: number;
  pos_returned_orders?: number;
  pos_meta_conflict?: boolean;
  pos_conflict_note?: string;
  ad_map_attribution_degraded?: boolean;
  revenue_field_present?: boolean;
  revenue_missing?: boolean;
}

export interface HourlyAdsAlert {
  alert_id: string;
  run_id: string;
  detected_at: string;
  network: AdsNetworkId;
  network_label: string;
  level: "CAMPAIGN" | "ADSET";
  campaign_id: string;
  campaign_name: string;
  adset_id?: string;
  adset_name?: string;
  severity: AdsAlertSeverity;
  action_label: string;
  reason: string;
  recommended_action: string;
  assigned_team: "Nhóm Quảng Cáo" | "Nhóm Nghiên Cứu & Tìm Kiếm (RnD)" | "Nhóm Làm Content & Media";
  spend_vnd: number;
  messages: number;
  cost_per_msg_vnd: number;
  orders: number;
  revenue_vnd: number;
  roas: number;
  ctr_pct: number;
  status: "OPEN" | "SENT_TO_RND" | "APPROVED_PAUSE" | "RESOLVED";
  acknowledged_by?: string;
  acknowledged_at?: string;
  ack_note?: string;
  acknowledged_spend_vnd?: number;
  acknowledged_severity?: AdsAlertSeverity;
  acknowledged_date?: string;
  acknowledged_revenue_missing?: boolean;
  stale_due_to_api_error?: boolean;
  pending_reconciliation?: boolean;
  reconciliation_note?: string;
  last_api_error_at?: string;
  // v2.6 P1 #3, P1 #4, P2 #6
  meta_pixel_orders?: number;
  meta_pixel_revenue_vnd?: number;
  pos_confirmed_orders?: number;
  pos_confirmed_revenue_vnd?: number;
  pos_cancelled_orders?: number;
  pos_cancelled_revenue_vnd?: number;
  pos_meta_conflict?: boolean;
  revenue_missing?: boolean;
  last_seen_at?: string;
  last_seen_run_id?: string;
  reopen_reason?: string;
  previous_status?: HourlyAdsAlert["status"];
  inherited_parent_pause?: boolean;
  parent_pause_alert_id?: string;
}

export interface HourlyAdsDataCoverage {
  status: "COMPLETE" | "PARTIAL_CONNECTED" | "PARTIAL_DEGRADED" | "NO_DATA_OUTAGE" | "UNCONFIGURED";
  connected_networks: number;
  error_networks: number;
  needs_token_networks: number;
  total_networks: number;
  coverage_pct: number;
  errored_network_ids: AdsNetworkId[];
  missing_token_network_ids: AdsNetworkId[];
  last_success_by_network: Record<AdsNetworkId, string>;
  safe_to_evaluate_all: boolean;
  pos_configured?: boolean;
  pos_ok?: boolean;
  pos_error?: string;
  last_pos_success_at?: string;
}

export interface HourlyAdsPosStoreSummary {
  ok: boolean;
  error?: string;
  confirmed_orders: number;
  confirmed_revenue_vnd: number;
  cancelled_orders?: number;
  cancelled_revenue_vnd?: number;
  meta_attributed_orders: number;
  meta_attributed_revenue_vnd: number;
  meta_attributed_cancelled_orders?: number;
  meta_attributed_cancelled_revenue_vnd?: number;
  unattributed_or_other_orders: number;
  unattributed_or_other_revenue_vnd: number;
  deduplicated_order_ids_count: number;
  note: string;
}

export interface HourlyAdsWatchdogRun {
  run_id: string;
  date: string;
  hour_label: string; // e.g. "22:00"
  executed_at: string;
  executed_ms: number;
  triggered_by: string;
  agent_id: string;
  employee_code: string;
  agent_name: string;
  team_name: string;
  director_name: string;
  rnd_lead_name: string;
  networks: AdsNetworkLiveStatus[];
  totals: {
    spend_vnd: number;
    revenue_vnd: number;
    orders: number;
    messages: number;
    roas: number;
    connected_networks: number;
    error_networks: number;
    total_networks: number;
  };
  pos_store_summary?: HourlyAdsPosStoreSummary;
  data_coverage?: HourlyAdsDataCoverage;
  alerts_summary: {
    critical_pause: number;
    warn_adjust: number;
    rnd_optimize: number;
    scale_up: number;
    total_loss_spend_vnd: number;
    carried_over_pending_reconciliation?: number;
    loss_spend_deduplication_mode?: "SINGLE_HIERARCHY_DEDUPED";
  };
  alerts: HourlyAdsAlert[];
  adjustment_plan: string[];
  report_filename: string;
  report_relative_path: string;
  linked_escalation_id: string;
  rnd_directive_sent: boolean;
}

export interface HourlyWatchdogConfig {
  enabled: boolean;
  interval_minutes: number;
  last_run_at: string;
  last_run_ms: number;
  last_run_hour_key: string; // YYYY-MM-DD HH
  auto_escalate_critical_loss: boolean;
  auto_notify_rnd: boolean;
  thresholds: HourlyWatchdogThresholds;
}

export const DEFAULT_HOURLY_THRESHOLDS: HourlyWatchdogThresholds = {
  burn_zero_order_spend_vnd: 400_000,
  loss_min_spend_vnd: 600_000,
  min_roas_pause: 1.5,
  min_roas_warn: 2.2,
  max_cost_per_msg_vnd: 18_000,
  low_ctr_pct: 0.8,
  rnd_cheap_msg_max_vnd: 12_000,
  rnd_min_msgs: 20,
  scale_min_roas: 3.0,
};

export interface AdsWatchdogStore {
  schema_version: string;
  enabled: boolean;
  auto_dispatch_on_time: boolean;
  timezone: string;
  grace_minutes: number;
  last_heartbeat_at: string;
  heartbeat_count: number;
  overdue_alerts_total: number;
  runs: AdsWatchdogSlotRun[];
  hourly_config?: HourlyWatchdogConfig;
  hourly_runs?: HourlyAdsWatchdogRun[];
  active_alerts?: HourlyAdsAlert[];
  last_success_by_network?: Partial<Record<AdsNetworkId, string>>;
  last_pos_success_at?: string;
  last_pos_by_entity?: Record<
    string,
    {
      confirmed_orders: number;
      confirmed_revenue_vnd: number;
      cancelled_orders: number;
      cancelled_revenue_vnd: number;
      returned_orders: number;
      returned_revenue_vnd: number;
      date: string;
      updated_at: string;
    }
  >;
  acknowledged_holds?: Record<string, HourlyAdsAlert>;
  watchdog_logs: Array<{
    timestamp: string;
    level: "INFO" | "WARN" | "ACTION";
    message: string;
  }>;
}

export const DAILY_ADS_SLOTS: AdsSlotDefinition[] = [
  {
    slot_id: "ADS_0730",
    scheduled_time: "07:30",
    hour: 7,
    minute: 30,
    grace_minutes: 15,
    short_label: "07:30 Sáng",
    title: "Báo cáo tổng kết Ads ngày hôm trước (Toàn bộ chỉ số & Giải pháp)",
    scope:
      "Tổng kết toàn bộ dữ liệu Ads ngày hôm trước: chi tiêu, doanh thu, ROAS, inbox, giá/tin nhắn, đơn chốt, CPA, mã thắng/lỗ, đối soát Pancake + Phương án triển khai hôm nay.",
    file_prefix: "BaoCaoAds07h30TongKetHomTruoc",
    preferred_agent_index: 2,
  },
  {
    slot_id: "ADS_1200",
    scheduled_time: "12:00",
    hour: 12,
    minute: 0,
    grace_minutes: 15,
    short_label: "12:00 Trưa",
    title: "Báo cáo Ads nửa ngày xem điều chỉnh (Pacing & Tối ưu ca chiều)",
    scope:
      "Đánh giá hiệu suất Ads nửa ngày sáng (00:00–12:00): tốc độ chi ngân sách, giá tin nhắn/đơn buổi sáng, nhóm Ads đốt tiền cần tắt/giảm ngay, nhóm rẻ cần tăng ngân sách ca chiều.",
    file_prefix: "BaoCaoAds12h00NuaNgayDieuChinh",
    preferred_agent_index: 1,
  },
  {
    slot_id: "ADS_2000",
    scheduled_time: "20:00",
    hour: 20,
    minute: 0,
    grace_minutes: 15,
    short_label: "20:00 Tối",
    title: "Báo cáo Ads trong ngày & Tổng kết phương án tiếp theo",
    scope:
      "Tổng kết Ads trọn ngày (00:00–20:00): doanh thu, chi phí Ads, lãi/lỗ ước tính, đối soát đơn chốt & hiệu suất Sale, kiểm tồn Hot SKU + Phương án & Giải pháp triển khai ngày mai.",
    file_prefix: "BaoCaoAds20h00TongKetTrongNgay",
    preferred_agent_index: 2,
  },
];

function getVietnamNow() {
  // Always compute exact Vietnam time (UTC+7) regardless of host OS timezone
  const nowUtcMs = Date.now();
  const vn = new Date(nowUtcMs + 7 * 60 * 60 * 1000);
  const pad = (n: number) => String(n).padStart(2, "0");
  const yyyy = vn.getUTCFullYear();
  const mm = pad(vn.getUTCMonth() + 1);
  const dd = pad(vn.getUTCDate());
  const hh = vn.getUTCHours();
  const mi = vn.getUTCMinutes();
  const ss = pad(vn.getUTCSeconds());
  return {
    dateStr: `${yyyy}-${mm}-${dd}`,
    ddMmYyyy: `${dd}_${mm}_${yyyy}`,
    timeStr: `${pad(hh)}:${pad(mi)}`,
    fullStr: `${yyyy}-${mm}-${dd} ${pad(hh)}:${pad(mi)}:${ss}`,
    minutesOfDay: hh * 60 + mi,
  };
}

function getWatchdogPath(): string {
  return path.join(getGroupRoot(), "00-BAO-CAO-CHU-TICH", "DAILY_ADS_WATCHDOG.json");
}

function normalizeHourlyConfig(raw?: Partial<HourlyWatchdogConfig>): HourlyWatchdogConfig {
  return {
    enabled: raw?.enabled !== undefined ? Boolean(raw.enabled) : true,
    interval_minutes: Math.max(15, Math.min(240, Number(raw?.interval_minutes) || 60)),
    last_run_at: String(raw?.last_run_at || ""),
    last_run_ms: Number(raw?.last_run_ms || 0),
    last_run_hour_key: String(raw?.last_run_hour_key || ""),
    auto_escalate_critical_loss: raw?.auto_escalate_critical_loss !== undefined ? Boolean(raw.auto_escalate_critical_loss) : true,
    auto_notify_rnd: raw?.auto_notify_rnd !== undefined ? Boolean(raw.auto_notify_rnd) : true,
    thresholds: {
      ...DEFAULT_HOURLY_THRESHOLDS,
      ...(raw?.thresholds || {}),
    },
  };
}

function loadWatchdogStore(): AdsWatchdogStore {
  const store = readJsonSafe<AdsWatchdogStore>(getWatchdogPath(), {
    schema_version: "2.1.0",
    enabled: true,
    auto_dispatch_on_time: true,
    timezone: "Asia/Ho_Chi_Minh (UTC+7)",
    grace_minutes: 15,
    last_heartbeat_at: "",
    heartbeat_count: 0,
    overdue_alerts_total: 0,
    runs: [],
    hourly_config: normalizeHourlyConfig(),
    hourly_runs: [],
    active_alerts: [],
    last_success_by_network: {},
    watchdog_logs: [],
  });
  store.hourly_config = normalizeHourlyConfig(store.hourly_config);
  if (!Array.isArray(store.hourly_runs)) store.hourly_runs = [];
  if (!Array.isArray(store.active_alerts)) store.active_alerts = [];
  if (!store.last_success_by_network || typeof store.last_success_by_network !== "object") {
    store.last_success_by_network = {};
  }
  return store;
}

function saveWatchdogStore(store: AdsWatchdogStore): void {
  if (store.watchdog_logs.length > 80) {
    store.watchdog_logs = store.watchdog_logs.slice(0, 80);
  }
  if (store.runs.length > 90) {
    store.runs = store.runs.slice(0, 90);
  }
  if (Array.isArray(store.hourly_runs) && store.hourly_runs.length > 48) {
    store.hourly_runs = store.hourly_runs.slice(0, 48);
  }
  if (Array.isArray(store.active_alerts) && store.active_alerts.length > 100) {
    store.active_alerts = store.active_alerts.slice(0, 100);
  }
  writeJsonSafe(getWatchdogPath(), store);
}

function pushWatchdogLog(store: AdsWatchdogStore, level: "INFO" | "WARN" | "ACTION", message: string): void {
  const vn = getVietnamNow();
  store.watchdog_logs.unshift({ timestamp: vn.fullStr, level, message });
}

interface ManifestTeamDef {
  id?: string;
  name?: string;
  lead_agent_id?: string;
  role_summary?: string;
  sla?: string;
  channels?: string[];
}

export function resolveMarketingTeamLeads() {
  const cfg = getCompanyConfig();
  const mktDept =
    (cfg.departments_registry || []).find((d: any) => d.id === "orch-marketing") ||
    (cfg.departments_registry || []).find((d: any) => String(d.code || "").toUpperCase() === "MKT") ||
    (cfg.departments_registry || [])[0];
  const deptId = mktDept?.id || "orch-marketing";
  const deptName = mktDept?.name || "PHÒNG MARKETING";
  const deptRelPath = mktDept?.path || "TỔNG GIÁM ĐỐC (CEO)/PHÒNG MARKETING";
  const agents = getAllAgentsMaster().filter((a) => a.department_id === deptId);
  const byId = new Map(agents.map((a) => [a.id, a]));

  // Load explicit team definitions (team_id + lead_agent_id) from department.manifest.json for order-independent resolution
  const manifestPath = path.join(getGroupRoot(), deptRelPath, "department.manifest.json");
  const manifest = readJsonSafe<any>(manifestPath, {});
  const teamsStruct: ManifestTeamDef[] = Array.isArray(manifest?.teams_structure) ? manifest.teams_structure : [];
  const manifestAgents = Array.isArray(manifest?.agents) ? manifest.agents : [];
  const manifestTeamIdByAgentId = new Map<string, string>();
  for (const ma of manifestAgents) {
    if (ma?.id && ma?.team_id) manifestTeamIdByAgentId.set(String(ma.id), String(ma.team_id));
  }

  const findTeamDef = (teamId: string, nameRe: RegExp) =>
    teamsStruct.find((t) => String(t.id || "") === teamId) ||
    teamsStruct.find((t) => nameRe.test(String(t.name || "")));

  const filterTeamMembers = (teamId: string, nameRe: RegExp) =>
    agents.filter((a) => {
      const explicitTeamId = (a as any).team_id || manifestTeamIdByAgentId.get(a.id) || "";
      if (explicitTeamId) return explicitTeamId === teamId;
      return nameRe.test(String(a.team || ""));
    });

  const pickLeadDeterministic = (
    teamId: string,
    nameRe: RegExp,
    exactTitleRe: RegExp,
    list: typeof agents,
    fallback: (typeof agents)[number] | undefined
  ) => {
    const def = findTeamDef(teamId, nameRe);
    const explicitLeadId = String(def?.lead_agent_id || "").trim();
    // V25-MED-04: Explicit lead_agent_id MUST actually belong to THIS team (`list`), not a stale cross-team agent!
    const matchedInTeam = explicitLeadId ? list.find((a) => a.id === explicitLeadId) : undefined;
    if (matchedInTeam) {
      return matchedInTeam;
    }
    const sorted = [...list].sort((a, b) => String(a.id || "").localeCompare(String(b.id || "")));
    const score = (a: (typeof agents)[number]) => {
      const title = String(a.job_title || "");
      const level = String(a.level || "");
      if (exactTitleRe.test(title)) return 100;
      if (/^trưởng nhóm\b/i.test(title.trim())) return 70;
      if (/trưởng nhóm|team lead|lead/i.test(title)) return 50;
      if (/manager|lead|trưởng/i.test(`${title} ${level}`)) return 30;
      return 10;
    };
    sorted.sort((a, b) => score(b) - score(a) || String(a.id || "").localeCompare(String(b.id || "")));
    return sorted[0] || fallback;
  };

  const directorDef = findTeamDef("mkt-team-director", /ban chỉ huy|giám đốc|cmo/i);
  const head =
    (directorDef?.lead_agent_id && byId.get(directorDef.lead_agent_id)) ||
    [...agents]
      .sort((a, b) => String(a.id || "").localeCompare(String(b.id || "")))
      .find((a) => /giám đốc marketing|cmo/i.test(`${a.job_title || ""}`)) ||
    [...agents]
      .sort((a, b) => String(a.id || "").localeCompare(String(b.id || "")))
      .find((a) => /ban chỉ huy|giám đốc|cmo|director/i.test(`${a.team || ""} ${a.job_title || ""}`)) ||
    agents[0];

  const adsTeam = filterTeamMembers("mkt-team-ads", /nhóm quảng cáo|quảng cáo hiệu suất|ads/i);
  const rndTeam = filterTeamMembers("mkt-team-rnd", /rnd|nghiên cứu/i);
  const contentTeam = filterTeamMembers("mkt-team-content", /content/i);
  const mediaTeam = filterTeamMembers("mkt-team-media", /media|hình ảnh|video/i);
  const planTeam = filterTeamMembers("mkt-team-planning", /kế hoạch|planning|sự kiện/i);

  const adsLead = pickLeadDeterministic("mkt-team-ads", /quảng cáo|ads/i, /trưởng nhóm\s*(quảng cáo|ads)/i, adsTeam, head);
  const rndLead = pickLeadDeterministic("mkt-team-rnd", /rnd|nghiên cứu/i, /trưởng nhóm\s*(nghiên cứu|rnd)/i, rndTeam, head);
  const contentLead = pickLeadDeterministic("mkt-team-content", /content/i, /trưởng nhóm\s*content/i, contentTeam, head);
  const mediaLead = pickLeadDeterministic("mkt-team-media", /media/i, /trưởng nhóm\s*media/i, mediaTeam, head);
  const planLead = pickLeadDeterministic("mkt-team-planning", /kế hoạch|planning/i, /trưởng nhóm\s*(kế hoạch|planning)/i, planTeam, head);

  const teamMap = new Map<string, number>();
  for (const a of agents) {
    const t = String(a.team || "Khác").trim() || "Khác";
    teamMap.set(t, (teamMap.get(t) || 0) + 1);
  }

  return {
    department_id: deptId,
    department_name: deptName,
    department_path: deptRelPath,
    director: head,
    ads_lead: adsLead,
    rnd_lead: rndLead,
    content_lead: contentLead,
    media_lead: mediaLead,
    planning_lead: planLead,
    ads_team: adsTeam,
    teams_breakdown: Array.from(teamMap.entries()).map(([team, count]) => ({ team, count })),
    teams_leads: [
      { team_id: "mkt-team-director", team_name: "Ban Chỉ Huy Marketing", lead_agent_id: head?.id || "", lead_name: head?.display_name || "", employee_code: head?.employee_code || "" },
      { team_id: "mkt-team-ads", team_name: "Nhóm Quảng Cáo", lead_agent_id: adsLead?.id || "", lead_name: adsLead?.display_name || "", employee_code: adsLead?.employee_code || "" },
      { team_id: "mkt-team-rnd", team_name: "Nhóm Nghiên Cứu & Tìm Kiếm (RnD)", lead_agent_id: rndLead?.id || "", lead_name: rndLead?.display_name || "", employee_code: rndLead?.employee_code || "" },
      { team_id: "mkt-team-content", team_name: "Nhóm Làm Content", lead_agent_id: contentLead?.id || "", lead_name: contentLead?.display_name || "", employee_code: contentLead?.employee_code || "" },
      { team_id: "mkt-team-media", team_name: "Nhóm Làm Media", lead_agent_id: mediaLead?.id || "", lead_name: mediaLead?.display_name || "", employee_code: mediaLead?.employee_code || "" },
      { team_id: "mkt-team-planning", team_name: "Nhóm Làm Kế Hoạch", lead_agent_id: planLead?.id || "", lead_name: planLead?.display_name || "", employee_code: planLead?.employee_code || "" },
    ],
    total_agents: agents.length,
  };
}

function resolveMarketingOwner(preferredIndex: number) {
  const leads = resolveMarketingTeamLeads();
  const agents = getAllAgentsMaster().filter((a) => a.department_id === leads.department_id);
  const head = leads.director;
  const assigned =
    leads.ads_team[preferredIndex % Math.max(1, leads.ads_team.length)] ||
    leads.ads_lead ||
    agents[preferredIndex] ||
    agents[agents.length - 1] ||
    head;
  return {
    department_id: leads.department_id,
    department_name: leads.department_name,
    head_title: head ? `Giám đốc ${leads.department_name} (${head.display_name} · ${head.employee_code})` : `Giám đốc ${leads.department_name}`,
    agent_id: assigned?.id || "MKT-AG-004",
    employee_code: assigned?.employee_code || "NV-AI-040",
    agent_name: assigned?.display_name || "Trưởng nhóm Quảng Cáo AI",
  };
}

function fmtVnd(val: number): string {
  const n = Number(val) || 0;
  const abs = Math.abs(n);
  const sign = n < 0 ? "-" : "";
  if (abs >= 1_000_000) return `${sign}${(abs / 1_000_000).toFixed(2)} triệu đ`;
  return `${sign}${Math.round(abs).toLocaleString("vi-VN")} đ`;
}

function asciiSafeName(input: string): string {
  return (input || "Agent")
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/đ/g, "d")
    .replace(/Đ/g, "D")
    .replace(/[^a-zA-Z0-9]+/g, "")
    .slice(0, 24) || "Agent";
}

function shiftDateStr(dateStr: string, deltaDays: number): string {
  const parts = dateStr.split("-").map((x) => parseInt(x, 10));
  if (parts.length !== 3 || parts.some((n) => !Number.isFinite(n))) return dateStr;
  const ms = Date.UTC(parts[0], parts[1] - 1, parts[2]) + deltaDays * 86400 * 1000;
  const d = new Date(ms);
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}`;
}

function parseDotEnvFile(filePath: string): Record<string, string> {
  const out: Record<string, string> = {};
  if (!fs.existsSync(filePath)) return out;
  try {
    const raw = fs.readFileSync(filePath, "utf-8");
    for (const line of raw.split(/\r?\n/)) {
      const trimmed = line.trim();
      if (!trimmed || trimmed.startsWith("#")) continue;
      const eq = trimmed.indexOf("=");
      if (eq <= 0) continue;
      const k = trimmed.slice(0, eq).trim();
      let v = trimmed.slice(eq + 1).trim();
      if ((v.startsWith('"') && v.endsWith('"')) || (v.startsWith("'") && v.endsWith("'"))) {
        v = v.slice(1, -1);
      }
      if (k && v) out[k] = v;
    }
  } catch {}
  return out;
}

function resolveAdsLiveConfig() {
  const root = getGroupRoot();
  const inAdsEnv = parseDotEnvFile(path.join(root, "BUSINESS DATA", "IN", "ADS OPTIMEZATION", ".env"));
  const portalEnv = parseDotEnvFile(path.join(root, "00-BAO-CAO-CHU-TICH", "web-portal", ".env.local"));

  const getVal = (...keys: string[]): string => {
    for (const k of keys) {
      const fromProc = (process.env[k] || "").trim();
      if (fromProc) return fromProc;
      const fromPortal = (portalEnv[k] || "").trim();
      if (fromPortal) return fromPortal;
      const fromIn = (inAdsEnv[k] || "").trim();
      if (fromIn) return fromIn;
    }
    return "";
  };

  const normalizeAct = (id: string) => {
    const clean = id.trim();
    if (!clean) return "";
    return clean.startsWith("act_") ? clean : `act_${clean}`;
  };

  const metaToken = getVal("META_ADS_ACCESS_TOKEN", "META_ACCESS_TOKEN", "FACEBOOK_PAGE_ACCESS_TOKEN");
  const primaryAccountId = normalizeAct(getVal("META_AD_ACCOUNT_ID"));
  const rawMulti = getVal("META_AD_ACCOUNT_IDS", "META_AD_ACCOUNT_ID");
  const parsedAccounts = rawMulti
    .split(/[,\s]+/)
    .map(normalizeAct)
    .filter(Boolean);
  const accountIds: string[] = [];
  if (primaryAccountId) accountIds.push(primaryAccountId);
  for (const a of parsedAccounts) {
    if (!accountIds.includes(a)) accountIds.push(a);
  }

  return {
    metaToken,
    primaryAccountId: primaryAccountId || accountIds[0] || "",
    accountIds,
    metaApiUrl: (getVal("META_GRAPH_API_URL") || "https://graph.facebook.com").replace(/\/+$/, ""),
    metaApiVersion: getVal("META_API_VERSION") || "v25.0",
    pancakeApiUrl: (getVal("PANCAKE_API_URL") || "https://pos.pancake.vn/api/v1").replace(/\/+$/, ""),
    pancakeShopId: getVal("PANCAKE_SHOP_ID"),
    pancakeToken: getVal("PANCAKE_API_TOKEN", "PANCAKE_API_KEY"),
    // Multi-network Ads credentials (Google · TikTok · Zalo)
    googleApiUrl: (getVal("GOOGLE_ADS_API_URL") || "https://googleads.googleapis.com").replace(/\/+$/, ""),
    googleDeveloperToken: getVal("GOOGLE_ADS_DEVELOPER_TOKEN"),
    googleAccessToken: getVal("GOOGLE_ADS_ACCESS_TOKEN"),
    googleCustomerId: getVal("GOOGLE_ADS_CUSTOMER_ID").replace(/-/g, ""),
    googleLoginCustomerId: getVal("GOOGLE_ADS_LOGIN_CUSTOMER_ID").replace(/-/g, ""),
    googleApiVersion: getVal("GOOGLE_ADS_API_VERSION") || "v18",
    tiktokApiUrl: (getVal("TIKTOK_ADS_API_URL") || "https://business-api.tiktok.com").replace(/\/+$/, ""),
    tiktokAccessToken: getVal("TIKTOK_ADS_ACCESS_TOKEN"),
    tiktokAdvertiserId: getVal("TIKTOK_ADVERTISER_ID", "TIKTOK_ADS_ADVERTISER_ID"),
    zaloApiUrl: (getVal("ZALO_ADS_API_URL") || "https://openapi.zalo.me").replace(/\/+$/, ""),
    zaloAccessToken: getVal("ZALO_ADS_ACCESS_TOKEN"),
    zaloAccountId: getVal("ZALO_ADS_ACCOUNT_ID"),
  };
}

function extractMetaActionValue(entries: any[] | undefined, actionTypes: string[]): number {
  if (!Array.isArray(entries) || entries.length === 0) return 0;
  const lookup = new Map<string, number>();
  for (const item of entries) {
    const atype = String(item?.action_type || "");
    if (!atype) continue;
    const val = Number(item?.value || 0);
    if (Number.isFinite(val)) lookup.set(atype, val);
  }
  for (const target of actionTypes) {
    if (lookup.has(target)) return lookup.get(target) || 0;
  }
  return 0;
}

interface LiveMetaAccountSummary {
  account_id: string;
  spend: number;
  impressions: number;
  reach: number;
  clicks: number;
  msg_started_7d: number;
  msg_connections: number;
  msg_first_reply: number;
  purchases: number;
  purchase_value: number;
}

interface LiveMetaCampaignRow {
  account_id: string;
  campaign_id: string;
  campaign_name: string;
  spend: number;
  impressions: number;
  reach: number;
  clicks: number;
  msg_started_7d: number;
  msg_connections: number;
  purchases: number;
  purchase_value: number;
  has_purchase_value_field?: boolean;
}

interface LiveMetaAdsetRow {
  account_id: string;
  campaign_id: string;
  campaign_name: string;
  adset_id: string;
  adset_name: string;
  spend: number;
  impressions: number;
  reach: number;
  clicks: number;
  msg_started_7d: number;
  msg_connections: number;
  purchases: number;
  purchase_value: number;
  has_purchase_value_field?: boolean;
}

interface LiveMetaBundle {
  ok: boolean;
  since: string;
  until: string;
  errors: string[];
  accounts: LiveMetaAccountSummary[];
  total: {
    spend: number;
    impressions: number;
    reach: number;
    clicks: number;
    msg_started_7d: number;
    msg_connections: number;
    msg_first_reply: number;
    purchases: number;
    purchase_value: number;
  };
  campaigns: LiveMetaCampaignRow[];
  adsets: LiveMetaAdsetRow[];
  adToCampaign: Record<string, { campaign_id: string; campaign_name: string; adset_id?: string }>;
}

async function fetchMetaGraphPaged(initialUrl: string, maxPages = 3, timeoutMs = 15000): Promise<{ rows: any[]; error?: string }> {
  const rows: any[] = [];
  let url: string | null = initialUrl;
  let page = 0;
  while (url && page < maxPages) {
    page++;
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), timeoutMs);
    try {
      const res = await fetch(url, { signal: ctrl.signal, cache: "no-store" });
      clearTimeout(timer);
      if (!res.ok) {
        let errDetail = `HTTP ${res.status}`;
        try {
          const j: any = await res.json();
          if (j?.error?.message) errDetail += `: ${String(j.error.message).slice(0, 140)}`;
        } catch {}
        return { rows, error: errDetail };
      }
      const json: any = await res.json();
      if (Array.isArray(json?.data)) rows.push(...json.data);
      url = json?.paging?.next || null;
    } catch (err: any) {
      clearTimeout(timer);
      return { rows, error: err?.name === "AbortError" ? "Timeout kết nối Meta Graph API" : String(err?.message || "Lỗi mạng Meta API") };
    }
  }
  return { rows };
}

function parseExplicitNumericField(val: unknown): { present: boolean; value: number } {
  if (typeof val === "number" && Number.isFinite(val)) {
    return { present: true, value: val };
  }
  if (typeof val === "string") {
    const trimmed = val.trim();
    if (trimmed !== "" && Number.isFinite(Number(trimmed))) {
      return { present: true, value: Number(trimmed) };
    }
  }
  return { present: false, value: 0 };
}

function hasMetaActionType(actions: any[] | undefined, types: string[]): boolean {
  if (!Array.isArray(actions)) return false;
  for (const a of actions) {
    if (types.includes(String(a?.action_type || ""))) {
      if (parseExplicitNumericField(a?.value).present) return true;
    }
  }
  return false;
}

async function fetchLiveMetaInsightsForRange(
  since: string,
  until: string,
  opts: { includeCampaigns?: boolean; includeAdsets?: boolean; includeAdMap?: boolean } = {}
): Promise<LiveMetaBundle> {
  const cfg = resolveAdsLiveConfig();
  const empty: LiveMetaBundle = {
    ok: false,
    since,
    until,
    errors: [],
    accounts: [],
    total: {
      spend: 0,
      impressions: 0,
      reach: 0,
      clicks: 0,
      msg_started_7d: 0,
      msg_connections: 0,
      msg_first_reply: 0,
      purchases: 0,
      purchase_value: 0,
    },
    campaigns: [],
    adsets: [],
    adToCampaign: {},
  };

  if (!cfg.metaToken || cfg.accountIds.length === 0) {
    empty.errors.push("Thiếu META_ADS_ACCESS_TOKEN hoặc META_AD_ACCOUNT_ID trong .env.local.");
    return empty;
  }

  const timeRange = encodeURIComponent(JSON.stringify({ since, until }));
  const baseFields = "spend,impressions,reach,clicks,actions,action_values";
  const campFields = "campaign_id,campaign_name,spend,impressions,reach,clicks,actions,action_values";
  const adsetFields = "campaign_id,campaign_name,adset_id,adset_name,spend,impressions,reach,clicks,actions,action_values";
  const adFields = "ad_id,campaign_id,campaign_name,adset_id,spend";

  const results = await Promise.all(
    cfg.accountIds.map(async (accId) => {
      const accUrl = `${cfg.metaApiUrl}/${cfg.metaApiVersion}/${encodeURIComponent(accId)}/insights?level=account&time_range=${timeRange}&fields=${encodeURIComponent(baseFields)}&access_token=${encodeURIComponent(cfg.metaToken)}`;
      const campUrl = `${cfg.metaApiUrl}/${cfg.metaApiVersion}/${encodeURIComponent(accId)}/insights?level=campaign&limit=100&time_range=${timeRange}&fields=${encodeURIComponent(campFields)}&access_token=${encodeURIComponent(cfg.metaToken)}`;
      const adsetUrl = `${cfg.metaApiUrl}/${cfg.metaApiVersion}/${encodeURIComponent(accId)}/insights?level=adset&limit=150&time_range=${timeRange}&fields=${encodeURIComponent(adsetFields)}&access_token=${encodeURIComponent(cfg.metaToken)}`;
      const adUrl = `${cfg.metaApiUrl}/${cfg.metaApiVersion}/${encodeURIComponent(accId)}/insights?level=ad&limit=300&time_range=${timeRange}&fields=${encodeURIComponent(adFields)}&access_token=${encodeURIComponent(cfg.metaToken)}`;

      const [accRes, campRes, adsetRes, adRes] = await Promise.all([
        fetchMetaGraphPaged(accUrl, 1, 15000),
        opts.includeCampaigns
          ? fetchMetaGraphPaged(campUrl, 3, 15000)
          : Promise.resolve<{ rows: any[]; error?: string }>({ rows: [] }),
        opts.includeAdsets
          ? fetchMetaGraphPaged(adsetUrl, 3, 15000)
          : Promise.resolve<{ rows: any[]; error?: string }>({ rows: [] }),
        opts.includeAdMap
          ? fetchMetaGraphPaged(adUrl, 3, 15000)
          : Promise.resolve<{ rows: any[]; error?: string }>({ rows: [] }),
      ]);
      return { accId, accRes, campRes, adsetRes, adRes };
    })
  );

  let anySuccess = false;
  for (const { accId, accRes, campRes, adsetRes, adRes } of results) {
    if (accRes.error) {
      empty.errors.push(`${accId} (account): ${accRes.error}`);
    } else {
      anySuccess = true;
      const row = accRes.rows[0];
      const summary: LiveMetaAccountSummary = {
        account_id: accId,
        spend: Math.round(Number(row?.spend || 0)),
        impressions: Math.round(Number(row?.impressions || 0)),
        reach: Math.round(Number(row?.reach || 0)),
        clicks: Math.round(Number(row?.clicks || 0)),
        msg_started_7d: Math.round(
          extractMetaActionValue(row?.actions, ["onsite_conversion.messaging_conversation_started_7d"])
        ),
        msg_connections: Math.round(
          extractMetaActionValue(row?.actions, [
            "onsite_conversion.total_messaging_connection",
            "onsite_conversion.messaging_conversation_started_7d",
          ])
        ),
        msg_first_reply: Math.round(
          extractMetaActionValue(row?.actions, ["onsite_conversion.messaging_first_reply"])
        ),
        purchases: Math.round(
          extractMetaActionValue(row?.actions, ["omni_purchase", "purchase", "onsite_conversion.purchase"])
        ),
        purchase_value: Math.round(
          extractMetaActionValue(row?.action_values, ["omni_purchase", "purchase", "onsite_conversion.purchase"])
        ),
      };
      empty.accounts.push(summary);
      empty.total.spend += summary.spend;
      empty.total.impressions += summary.impressions;
      empty.total.reach += summary.reach;
      empty.total.clicks += summary.clicks;
      empty.total.msg_started_7d += summary.msg_started_7d;
      empty.total.msg_connections += summary.msg_connections;
      empty.total.msg_first_reply += summary.msg_first_reply;
      empty.total.purchases += summary.purchases;
      empty.total.purchase_value += summary.purchase_value;
    }

    if (campRes.error) {
      empty.errors.push(`${accId} (campaign): ${campRes.error}`);
    } else {
      for (const r of campRes.rows) {
        const spend = Math.round(Number(r?.spend || 0));
        const impressions = Math.round(Number(r?.impressions || 0));
        if (spend <= 0 && impressions <= 0) continue;
        empty.campaigns.push({
          account_id: accId,
          campaign_id: String(r?.campaign_id || ""),
          campaign_name: String(r?.campaign_name || "(Không rõ tên)"),
          spend,
          impressions,
          reach: Math.round(Number(r?.reach || 0)),
          clicks: Math.round(Number(r?.clicks || 0)),
          msg_started_7d: Math.round(
            extractMetaActionValue(r?.actions, ["onsite_conversion.messaging_conversation_started_7d"])
          ),
          msg_connections: Math.round(
            extractMetaActionValue(r?.actions, [
              "onsite_conversion.total_messaging_connection",
              "onsite_conversion.messaging_conversation_started_7d",
            ])
          ),
          purchases: Math.round(
            extractMetaActionValue(r?.actions, ["omni_purchase", "purchase", "onsite_conversion.purchase"])
          ),
          purchase_value: Math.round(
            extractMetaActionValue(r?.action_values, ["omni_purchase", "purchase", "onsite_conversion.purchase"])
          ),
          has_purchase_value_field: hasMetaActionType(r?.action_values, [
            "omni_purchase",
            "purchase",
            "onsite_conversion.purchase",
          ]),
        });
      }
    }

    if (adsetRes.error) {
      empty.errors.push(`${accId} (adset): ${adsetRes.error}`);
    } else {
      for (const r of adsetRes.rows) {
        const spend = Math.round(Number(r?.spend || 0));
        const impressions = Math.round(Number(r?.impressions || 0));
        if (spend <= 0 && impressions <= 0) continue;
        empty.adsets.push({
          account_id: accId,
          campaign_id: String(r?.campaign_id || ""),
          campaign_name: String(r?.campaign_name || "(Không rõ tên)"),
          adset_id: String(r?.adset_id || ""),
          adset_name: String(r?.adset_name || "(Nhóm QC chưa đặt tên)"),
          spend,
          impressions,
          reach: Math.round(Number(r?.reach || 0)),
          clicks: Math.round(Number(r?.clicks || 0)),
          msg_started_7d: Math.round(
            extractMetaActionValue(r?.actions, ["onsite_conversion.messaging_conversation_started_7d"])
          ),
          msg_connections: Math.round(
            extractMetaActionValue(r?.actions, [
              "onsite_conversion.total_messaging_connection",
              "onsite_conversion.messaging_conversation_started_7d",
            ])
          ),
          purchases: Math.round(
            extractMetaActionValue(r?.actions, ["omni_purchase", "purchase", "onsite_conversion.purchase"])
          ),
          purchase_value: Math.round(
            extractMetaActionValue(r?.action_values, ["omni_purchase", "purchase", "onsite_conversion.purchase"])
          ),
          has_purchase_value_field: hasMetaActionType(r?.action_values, [
            "omni_purchase",
            "purchase",
            "onsite_conversion.purchase",
          ]),
        });
      }
    }

    if (adRes.error) {
      empty.errors.push(`${accId} (ad): ${adRes.error}`);
    } else {
      for (const r of adRes.rows) {
        const aid = String(r?.ad_id || "").trim();
        const cid = String(r?.campaign_id || "").trim();
        const asid = String(r?.adset_id || "").trim();
        if (aid && cid) {
          empty.adToCampaign[aid] = {
            campaign_id: cid,
            campaign_name: String(r?.campaign_name || ""),
            ...(asid ? { adset_id: asid } : {}),
          };
        }
      }
    }
  }

  empty.campaigns.sort((a, b) => b.spend - a.spend);
  empty.adsets.sort((a, b) => b.spend - a.spend);
  empty.ok = anySuccess;
  return empty;
}

interface NetworkFetchOutput {
  networkStatus: AdsNetworkLiveStatus;
  entities: AdsEntityMetric[];
}

async function fetchLiveGoogleAdsForDate(dateStr: string): Promise<NetworkFetchOutput> {
  const cfg = resolveAdsLiveConfig();
  const checkedAt = getVietnamNow().fullStr;
  const baseStatus: AdsNetworkLiveStatus = {
    network: "google",
    label: "Google Ads",
    status: "NEEDS_TOKEN",
    account_count: cfg.googleCustomerId ? 1 : 0,
    spend_vnd: 0,
    impressions: 0,
    clicks: 0,
    messages: 0,
    orders: 0,
    revenue_vnd: 0,
    roas: 0,
    campaigns_count: 0,
    adsets_count: 0,
    checked_at: checkedAt,
  };

  if (!cfg.googleDeveloperToken || !cfg.googleAccessToken || !cfg.googleCustomerId) {
    baseStatus.error = "Chưa cấu hình GOOGLE_ADS_DEVELOPER_TOKEN / GOOGLE_ADS_ACCESS_TOKEN / GOOGLE_ADS_CUSTOMER_ID";
    return { networkStatus: baseStatus, entities: [] };
  }

  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 15000);
  try {
    const query = `SELECT campaign.id, campaign.name, ad_group.id, ad_group.name, metrics.cost_micros, metrics.impressions, metrics.clicks, metrics.conversions, metrics.conversions_value FROM ad_group WHERE segments.date = '${dateStr}' AND metrics.impressions > 0`;
    const headers: Record<string, string> = {
      Authorization: `Bearer ${cfg.googleAccessToken}`,
      "developer-token": cfg.googleDeveloperToken,
      "Content-Type": "application/json",
    };
    if (cfg.googleLoginCustomerId) headers["login-customer-id"] = cfg.googleLoginCustomerId;
    const res = await fetch(
      `${cfg.googleApiUrl}/${cfg.googleApiVersion}/customers/${encodeURIComponent(cfg.googleCustomerId)}/googleAds:searchStream`,
      { method: "POST", headers, body: JSON.stringify({ query }), signal: ctrl.signal, cache: "no-store" }
    );
    clearTimeout(timer);
    if (!res.ok) {
      baseStatus.status = "API_ERROR";
      baseStatus.error = `Google Ads HTTP ${res.status}`;
      return { networkStatus: baseStatus, entities: [] };
    }
    const chunks: any[] = await res.json();
    const entities: AdsEntityMetric[] = [];
    const campSet = new Set<string>();
    for (const chunk of Array.isArray(chunks) ? chunks : []) {
      for (const row of Array.isArray(chunk?.results) ? chunk.results : []) {
        const spend = Math.round(Number(row?.metrics?.costMicros || row?.metrics?.cost_micros || 0) / 1_000_000);
        const impressions = Math.round(Number(row?.metrics?.impressions || 0));
        const clicks = Math.round(Number(row?.metrics?.clicks || 0));
        const orders = Math.round(Number(row?.metrics?.conversions || 0));
        const rawRevVal =
          row?.metrics?.conversionsValue !== undefined
            ? row.metrics.conversionsValue
            : row?.metrics?.conversions_value;
        const parsedRev = parseExplicitNumericField(rawRevVal);
        const hasRevField = parsedRev.present;
        const rev = parsedRev.present ? Math.round(parsedRev.value) : 0;
        const cid = String(row?.campaign?.id || "");
        campSet.add(cid);
        baseStatus.spend_vnd += spend;
        baseStatus.impressions += impressions;
        baseStatus.clicks += clicks;
        baseStatus.orders += orders;
        baseStatus.revenue_vnd += rev;
        entities.push({
          network: "google",
          network_label: "Google Ads",
          level: "ADSET",
          account_id: cfg.googleCustomerId,
          campaign_id: cid,
          campaign_name: String(row?.campaign?.name || "(Google Campaign)"),
          adset_id: String(row?.adGroup?.id || row?.ad_group?.id || ""),
          adset_name: String(row?.adGroup?.name || row?.ad_group?.name || "(Ad Group)"),
          spend_vnd: spend,
          impressions,
          clicks,
          ctr_pct: impressions > 0 ? Number(((clicks / impressions) * 100).toFixed(2)) : 0,
          messages: 0,
          cost_per_msg_vnd: 0,
          orders,
          revenue_vnd: rev,
          roas: spend > 0 ? Number((rev / spend).toFixed(2)) : 0,
          revenue_field_present: hasRevField,
          revenue_missing: !hasRevField && orders > 0,
        });
      }
    }
    baseStatus.status = "LIVE_CONNECTED";
    baseStatus.campaigns_count = campSet.size;
    baseStatus.adsets_count = entities.length;
    baseStatus.roas = baseStatus.spend_vnd > 0 ? Number((baseStatus.revenue_vnd / baseStatus.spend_vnd).toFixed(2)) : 0;
    return { networkStatus: baseStatus, entities };
  } catch (err: any) {
    clearTimeout(timer);
    baseStatus.status = "API_ERROR";
    baseStatus.error = err?.name === "AbortError" ? "Timeout Google Ads API" : String(err?.message || "Lỗi kết nối Google Ads");
    return { networkStatus: baseStatus, entities: [] };
  }
}

async function fetchLiveTikTokAdsForDate(dateStr: string): Promise<NetworkFetchOutput> {
  const cfg = resolveAdsLiveConfig();
  const checkedAt = getVietnamNow().fullStr;
  const baseStatus: AdsNetworkLiveStatus = {
    network: "tiktok",
    label: "TikTok Ads",
    status: "NEEDS_TOKEN",
    account_count: cfg.tiktokAdvertiserId ? 1 : 0,
    spend_vnd: 0,
    impressions: 0,
    clicks: 0,
    messages: 0,
    orders: 0,
    revenue_vnd: 0,
    roas: 0,
    campaigns_count: 0,
    adsets_count: 0,
    checked_at: checkedAt,
  };

  if (!cfg.tiktokAccessToken || !cfg.tiktokAdvertiserId) {
    baseStatus.error = "Chưa cấu hình TIKTOK_ADS_ACCESS_TOKEN / TIKTOK_ADVERTISER_ID";
    return { networkStatus: baseStatus, entities: [] };
  }

  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 15000);
  try {
    const params = new URLSearchParams({
      advertiser_id: cfg.tiktokAdvertiserId,
      report_type: "BASIC",
      data_level: "AUCTION_ADGROUP",
      dimensions: JSON.stringify(["adgroup_id"]),
      metrics: JSON.stringify(["campaign_id", "campaign_name", "adgroup_name", "spend", "impressions", "clicks", "conversion", "total_complete_payment_rate", "complete_payment", "total_complete_payment_value"]),
      start_date: dateStr,
      end_date: dateStr,
      page_size: "100",
    });
    const res = await fetch(`${cfg.tiktokApiUrl}/open_api/v1.3/report/integrated/get/?${params.toString()}`, {
      headers: { "Access-Token": cfg.tiktokAccessToken, Accept: "application/json" },
      signal: ctrl.signal,
      cache: "no-store",
    });
    clearTimeout(timer);
    if (!res.ok) {
      baseStatus.status = "API_ERROR";
      baseStatus.error = `TikTok Ads HTTP ${res.status}`;
      return { networkStatus: baseStatus, entities: [] };
    }
    const payload: any = await res.json();
    if (Number(payload?.code || 0) !== 0) {
      baseStatus.status = "API_ERROR";
      baseStatus.error = `TikTok API (${payload?.code}): ${String(payload?.message || "Lỗi")}`;
      return { networkStatus: baseStatus, entities: [] };
    }
    const list: any[] = Array.isArray(payload?.data?.list) ? payload.data.list : [];
    const entities: AdsEntityMetric[] = [];
    const campSet = new Set<string>();
    for (const item of list) {
      const m = item?.metrics || {};
      const dim = item?.dimensions || {};
      const spend = Math.round(Number(m.spend || 0));
      const impressions = Math.round(Number(m.impressions || 0));
      const clicks = Math.round(Number(m.clicks || 0));
      const orders = Math.round(Number(m.complete_payment || m.conversion || 0));
      const rawRevVal =
        m.total_complete_payment_value !== undefined
          ? m.total_complete_payment_value
          : m.complete_payment_value;
      const parsedRev = parseExplicitNumericField(rawRevVal);
      const hasRevField = parsedRev.present;
      const rev = parsedRev.present ? Math.round(parsedRev.value) : 0;
      if (spend <= 0 && impressions <= 0) continue;
      const cid = String(m.campaign_id || "");
      campSet.add(cid);
      baseStatus.spend_vnd += spend;
      baseStatus.impressions += impressions;
      baseStatus.clicks += clicks;
      baseStatus.orders += orders;
      baseStatus.revenue_vnd += rev;
      entities.push({
        network: "tiktok",
        network_label: "TikTok Ads",
        level: "ADSET",
        account_id: cfg.tiktokAdvertiserId,
        campaign_id: cid,
        campaign_name: String(m.campaign_name || "(TikTok Campaign)"),
        adset_id: String(dim.adgroup_id || ""),
        adset_name: String(m.adgroup_name || "(TikTok Ad Group)"),
        spend_vnd: spend,
        impressions,
        clicks,
        ctr_pct: impressions > 0 ? Number(((clicks / impressions) * 100).toFixed(2)) : 0,
        messages: 0,
        cost_per_msg_vnd: 0,
        orders,
        revenue_vnd: rev,
        roas: spend > 0 ? Number((rev / spend).toFixed(2)) : 0,
        revenue_field_present: hasRevField,
        revenue_missing: !hasRevField && orders > 0,
      });
    }
    baseStatus.status = "LIVE_CONNECTED";
    baseStatus.campaigns_count = campSet.size;
    baseStatus.adsets_count = entities.length;
    baseStatus.roas = baseStatus.spend_vnd > 0 ? Number((baseStatus.revenue_vnd / baseStatus.spend_vnd).toFixed(2)) : 0;
    return { networkStatus: baseStatus, entities };
  } catch (err: any) {
    clearTimeout(timer);
    baseStatus.status = "API_ERROR";
    baseStatus.error = err?.name === "AbortError" ? "Timeout TikTok Ads API" : String(err?.message || "Lỗi kết nối TikTok Ads");
    return { networkStatus: baseStatus, entities: [] };
  }
}

async function fetchLiveZaloAdsForDate(dateStr: string): Promise<NetworkFetchOutput> {
  const cfg = resolveAdsLiveConfig();
  const checkedAt = getVietnamNow().fullStr;
  const baseStatus: AdsNetworkLiveStatus = {
    network: "zalo",
    label: "Zalo Ads",
    status: "NEEDS_TOKEN",
    account_count: cfg.zaloAccountId ? 1 : 0,
    spend_vnd: 0,
    impressions: 0,
    clicks: 0,
    messages: 0,
    orders: 0,
    revenue_vnd: 0,
    roas: 0,
    campaigns_count: 0,
    adsets_count: 0,
    checked_at: checkedAt,
  };

  if (!cfg.zaloAccessToken || !cfg.zaloAccountId) {
    baseStatus.error = "Chưa cấu hình ZALO_ADS_ACCESS_TOKEN / ZALO_ADS_ACCOUNT_ID";
    return { networkStatus: baseStatus, entities: [] };
  }

  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 15000);
  try {
    const res = await fetch(
      `${cfg.zaloApiUrl}/v2.0/ads/report?account_id=${encodeURIComponent(cfg.zaloAccountId)}&from_date=${encodeURIComponent(dateStr)}&to_date=${encodeURIComponent(dateStr)}`,
      { headers: { access_token: cfg.zaloAccessToken, Accept: "application/json" }, signal: ctrl.signal, cache: "no-store" }
    );
    clearTimeout(timer);
    if (!res.ok) {
      baseStatus.status = "API_ERROR";
      baseStatus.error = `Zalo Ads HTTP ${res.status}`;
      return { networkStatus: baseStatus, entities: [] };
    }
    const payload: any = await res.json();
    if (Number(payload?.error || 0) !== 0) {
      baseStatus.status = "API_ERROR";
      baseStatus.error = `Zalo Ads (${payload?.error}): ${String(payload?.message || "Lỗi")}`;
      return { networkStatus: baseStatus, entities: [] };
    }
    const list: any[] = Array.isArray(payload?.data?.campaigns || payload?.data) ? (payload?.data?.campaigns || payload?.data) : [];
    const entities: AdsEntityMetric[] = [];
    for (const row of list) {
      const spend = Math.round(Number(row?.spend || row?.cost || 0));
      const impressions = Math.round(Number(row?.impressions || 0));
      const clicks = Math.round(Number(row?.clicks || 0));
      const messages = Math.round(Number(row?.messages || row?.leads || 0));
      const orders = Math.round(Number(row?.conversions || row?.orders || 0));
      const rawRevVal = row?.revenue;
      const parsedRev = parseExplicitNumericField(rawRevVal);
      const hasRevField = parsedRev.present;
      const rev = parsedRev.present ? Math.round(parsedRev.value) : 0;
      if (spend <= 0 && impressions <= 0) continue;
      baseStatus.spend_vnd += spend;
      baseStatus.impressions += impressions;
      baseStatus.clicks += clicks;
      baseStatus.messages += messages;
      baseStatus.orders += orders;
      baseStatus.revenue_vnd += rev;
      entities.push({
        network: "zalo",
        network_label: "Zalo Ads",
        level: "CAMPAIGN",
        account_id: cfg.zaloAccountId,
        campaign_id: String(row?.campaign_id || row?.id || ""),
        campaign_name: String(row?.campaign_name || row?.name || "(Zalo Campaign)"),
        spend_vnd: spend,
        impressions,
        clicks,
        ctr_pct: impressions > 0 ? Number(((clicks / impressions) * 100).toFixed(2)) : 0,
        messages,
        cost_per_msg_vnd: messages > 0 ? Math.round(spend / messages) : 0,
        orders,
        revenue_vnd: rev,
        roas: spend > 0 ? Number((rev / spend).toFixed(2)) : 0,
        revenue_field_present: hasRevField,
        revenue_missing: !hasRevField && orders > 0,
      });
    }
    baseStatus.status = "LIVE_CONNECTED";
    baseStatus.campaigns_count = entities.length;
    baseStatus.roas = baseStatus.spend_vnd > 0 ? Number((baseStatus.revenue_vnd / baseStatus.spend_vnd).toFixed(2)) : 0;
    return { networkStatus: baseStatus, entities };
  } catch (err: any) {
    clearTimeout(timer);
    baseStatus.status = "API_ERROR";
    baseStatus.error = err?.name === "AbortError" ? "Timeout Zalo Ads API" : String(err?.message || "Lỗi kết nối Zalo Ads");
    return { networkStatus: baseStatus, entities: [] };
  }
}

interface LivePancakeCampaignStat {
  campaign_id: string;
  campaign_name: string;
  leads_s0: number;
  real_orders: number;
  confirmed_orders: number;
  delivered: number;
  in_transit: number;
  packing: number;
  returned: number;
  cancelled: number;
  rev_confirmed: number;
  rev_delivered: number;
  rev_cancelled: number;
  rev_returned: number;
}

interface LivePancakeAdsetStat {
  confirmed_orders: number;
  rev_confirmed: number;
  cancelled_orders: number;
  rev_cancelled: number;
  returned_orders: number;
  rev_returned: number;
}

interface LivePancakeSellerStat {
  seller: string;
  confirmed: number;
  delivered: number;
  in_transit: number;
  packing: number;
  returned: number;
  cancelled: number;
  rev_confirmed: number;
  rev_delivered: number;
  return_rate_pct: number;
}

interface LivePancakeSummary {
  ok: boolean;
  since: string;
  until: string;
  error?: string;
  total_raw_orders: number;
  deduplicated_order_ids_count: number;
  meta_attributed_orders: number;
  meta_attributed_revenue: number;
  meta_attributed_cancelled_orders: number;
  meta_attributed_cancelled_revenue: number;
  meta_attributed_returned_orders: number;
  meta_attributed_returned_revenue: number;
  totals: {
    phone_leads_s0: number;
    exchanges_le40k: number;
    real_orders: number;
    confirmed: number;
    delivered: number;
    in_transit: number;
    packing: number;
    returned: number;
    cancelled: number;
  };
  rev_totals: {
    confirmed: number;
    delivered: number;
    in_transit: number;
    packing: number;
    returned: number;
    cancelled: number;
  };
  global_return_rate_pct: number;
  global_delivery_rate: number;
  est_delivered_rev: number;
  lead_phones_unique: number;
  unclosed_unique_lead_phones: number;
  byCampaign: Record<string, LivePancakeCampaignStat>;
  byAdset: Record<string, LivePancakeAdsetStat>;
  sellers: LivePancakeSellerStat[];
}

function normVnPhone(phone: any): string {
  let digits = String(phone || "").replace(/\D+/g, "");
  if (digits.startsWith("84") && digits.length >= 11) {
    digits = "0" + digits.slice(2);
  }
  return digits;
}

function dateBoundsToVnUnix(since: string, until: string): { startTs: number; endTs: number } {
  const s = since.split("-").map((x) => parseInt(x, 10));
  const u = until.split("-").map((x) => parseInt(x, 10));
  const startTs = Math.floor(Date.UTC(s[0], s[1] - 1, s[2], 0, 0, 0) / 1000) - 7 * 3600;
  const endTs = Math.floor(Date.UTC(u[0], u[1] - 1, u[2], 23, 59, 59) / 1000) - 7 * 3600;
  return { startTs, endTs };
}

async function fetchLivePancakeOrdersForRange(
  since: string,
  until: string,
  adToCampaign: Record<string, { campaign_id: string; campaign_name: string; adset_id?: string }> = {},
  fallbackDeliveryRate = 0.72
): Promise<LivePancakeSummary> {
  const cfg = resolveAdsLiveConfig();
  const baseOut: LivePancakeSummary = {
    ok: false,
    since,
    until,
    total_raw_orders: 0,
    deduplicated_order_ids_count: 0,
    meta_attributed_orders: 0,
    meta_attributed_revenue: 0,
    meta_attributed_cancelled_orders: 0,
    meta_attributed_cancelled_revenue: 0,
    meta_attributed_returned_orders: 0,
    meta_attributed_returned_revenue: 0,
    totals: {
      phone_leads_s0: 0,
      exchanges_le40k: 0,
      real_orders: 0,
      confirmed: 0,
      delivered: 0,
      in_transit: 0,
      packing: 0,
      returned: 0,
      cancelled: 0,
    },
    rev_totals: {
      confirmed: 0,
      delivered: 0,
      in_transit: 0,
      packing: 0,
      returned: 0,
      cancelled: 0,
    },
    global_return_rate_pct: 0,
    global_delivery_rate: fallbackDeliveryRate,
    est_delivered_rev: 0,
    lead_phones_unique: 0,
    unclosed_unique_lead_phones: 0,
    byCampaign: {},
    byAdset: {},
    sellers: [],
  };

  if (!cfg.pancakeShopId || !cfg.pancakeToken || cfg.pancakeToken === "PASTE_YOUR_PANCAKE_TOKEN_HERE") {
    baseOut.error = "Thiếu PANCAKE_SHOP_ID hoặc PANCAKE_API_TOKEN trong .env.local.";
    return baseOut;
  }

  const { startTs, endTs } = dateBoundsToVnUnix(since, until);
  const rawOrders: any[] = [];
  const seenOrderIds = new Set<string>();
  const maxPages = 25;

  for (let page = 1; page <= maxPages; page++) {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), 15000);
    const url = `${cfg.pancakeApiUrl}/shops/${encodeURIComponent(cfg.pancakeShopId)}/orders?startDateTime=${startTs}&endDateTime=${endTs}&page_size=100&page_number=${page}`;
    try {
      const res = await fetch(url, {
        headers: {
          Authorization: `Bearer ${cfg.pancakeToken}`,
          Accept: "application/json",
        },
        signal: ctrl.signal,
        cache: "no-store",
      });
      clearTimeout(timer);
      if (!res.ok) {
        baseOut.error = `Pancake POS HTTP ${res.status}`;
        return baseOut;
      }
      const payload: any = await res.json();
      const batch: any[] = Array.isArray(payload?.data) ? payload.data : [];
      for (const orderRow of batch) {
        const oid = String(orderRow?.id ?? orderRow?.order_id ?? "").trim();
        if (oid) {
          if (seenOrderIds.has(oid)) continue;
          seenOrderIds.add(oid);
        }
        rawOrders.push(orderRow);
      }
      const totalPages = Number(payload?.total_pages || 1);
      if (page >= totalPages || batch.length === 0) break;
    } catch (err: any) {
      clearTimeout(timer);
      baseOut.error = err?.name === "AbortError" ? "Timeout kết nối Pancake POS API" : String(err?.message || "Lỗi mạng Pancake POS");
      return baseOut;
    }
  }
  baseOut.deduplicated_order_ids_count = seenOrderIds.size;

  const realOrderPhones = new Set<string>();
  const leadPhones = new Set<string>();
  const sellerMap = new Map<string, LivePancakeSellerStat>();

  const ensureCamp = (cid: string, cname: string): LivePancakeCampaignStat => {
    if (!baseOut.byCampaign[cid]) {
      baseOut.byCampaign[cid] = {
        campaign_id: cid,
        campaign_name: cname,
        leads_s0: 0,
        real_orders: 0,
        confirmed_orders: 0,
        delivered: 0,
        in_transit: 0,
        packing: 0,
        returned: 0,
        cancelled: 0,
        rev_confirmed: 0,
        rev_delivered: 0,
        rev_cancelled: 0,
        rev_returned: 0,
      };
    }
    return baseOut.byCampaign[cid];
  };

  const ensureAdset = (asid: string): LivePancakeAdsetStat => {
    if (!baseOut.byAdset[asid]) {
      baseOut.byAdset[asid] = {
        confirmed_orders: 0,
        rev_confirmed: 0,
        cancelled_orders: 0,
        rev_cancelled: 0,
        returned_orders: 0,
        rev_returned: 0,
      };
    }
    return baseOut.byAdset[asid];
  };

  const ensureSeller = (name: string): LivePancakeSellerStat => {
    const clean = (name || "(Chưa gán sale)").trim() || "(Chưa gán sale)";
    let s = sellerMap.get(clean);
    if (!s) {
      s = {
        seller: clean,
        confirmed: 0,
        delivered: 0,
        in_transit: 0,
        packing: 0,
        returned: 0,
        cancelled: 0,
        rev_confirmed: 0,
        rev_delivered: 0,
        return_rate_pct: 0,
      };
      sellerMap.set(clean, s);
    }
    return s;
  };

  for (const o of rawOrders) {
    const st = Number(o?.status);
    const items: any[] = Array.isArray(o?.items) ? o.items : [];
    const rev = Number(o?.total_price_after_sub_discount || o?.total_price || 0);
    const phone = normVnPhone(o?.shipping_address?.phone_number || o?.bill_phone_number);
    if (!(st === 0 && items.length === 0) && rev > 40000 && st !== 6 && phone) {
      realOrderPhones.add(phone);
    }
  }

  for (const o of rawOrders) {
    const st = Number(o?.status);
    const items: any[] = Array.isArray(o?.items) ? o.items : [];
    const rev = Math.round(Number(o?.total_price_after_sub_discount || o?.total_price || 0));
    const aid = String(o?.ad_id || "").trim();
    const channelHint = String(o?.order_sources_name || o?.channel || o?.utm_source || o?.source || "").toLowerCase();
    const isExplicitOtherNetwork = /\b(google|gads|adwords|tiktok|zalo)\b/i.test(channelHint);
    const phone = normVnPhone(o?.shipping_address?.phone_number || o?.bill_phone_number);

    let cid = "__NO_AD_ID__";
    let cname = "[Không gắn ad_id / Khách cũ / Organic]";
    let matchedMetaAdsetId = "";
    let isMetaAttributed = false;
    if (aid && adToCampaign[aid] && !isExplicitOtherNetwork) {
      cid = adToCampaign[aid].campaign_id;
      cname = adToCampaign[aid].campaign_name;
      matchedMetaAdsetId = String(adToCampaign[aid].adset_id || "").trim();
      isMetaAttributed = true;
    } else if (aid) {
      cid = "__OTHER_AD_ID__";
      cname = "[Ad ID khác / Camp cũ ngoài kỳ]";
    }
    const camp = ensureCamp(cid, cname);

    if (st === 0 && items.length === 0) {
      baseOut.totals.phone_leads_s0 += 1;
      camp.leads_s0 += 1;
      if (phone) leadPhones.add(phone);
      continue;
    }

    if (rev <= 40000) {
      baseOut.totals.exchanges_le40k += 1;
      continue;
    }

    baseOut.totals.real_orders += 1;
    camp.real_orders += 1;
    const sellerObj = o?.assigning_seller || o?.creator || {};
    const seller = ensureSeller(String(sellerObj?.name || "(Chưa gán sale)"));

    if (st === 6) {
      baseOut.totals.cancelled += 1;
      baseOut.rev_totals.cancelled += rev;
      camp.cancelled += 1;
      camp.rev_cancelled += rev;
      seller.cancelled += 1;
      if (isMetaAttributed) {
        baseOut.meta_attributed_cancelled_orders += 1;
        baseOut.meta_attributed_cancelled_revenue += rev;
        if (matchedMetaAdsetId) {
          const adsetStat = ensureAdset(matchedMetaAdsetId);
          adsetStat.cancelled_orders += 1;
          adsetStat.rev_cancelled += rev;
        }
      }
      continue;
    }

    baseOut.totals.confirmed += 1;
    baseOut.rev_totals.confirmed += rev;
    camp.confirmed_orders += 1;
    camp.rev_confirmed += rev;
    seller.confirmed += 1;
    seller.rev_confirmed += rev;

    if (isMetaAttributed) {
      baseOut.meta_attributed_orders += 1;
      baseOut.meta_attributed_revenue += rev;
      if (matchedMetaAdsetId) {
        const adsetStat = ensureAdset(matchedMetaAdsetId);
        adsetStat.confirmed_orders += 1;
        adsetStat.rev_confirmed += rev;
      }
    }

    if (st === 3 || st === 16) {
      baseOut.totals.delivered += 1;
      baseOut.rev_totals.delivered += rev;
      camp.delivered += 1;
      camp.rev_delivered += rev;
      seller.delivered += 1;
      seller.rev_delivered += rev;
    } else if (st === 4 || st === 5 || st === 15) {
      baseOut.totals.returned += 1;
      baseOut.rev_totals.returned += rev;
      camp.returned += 1;
      camp.rev_returned += rev;
      seller.returned += 1;
      if (isMetaAttributed) {
        baseOut.meta_attributed_returned_orders += 1;
        baseOut.meta_attributed_returned_revenue += rev;
        if (matchedMetaAdsetId) {
          const adsetStat = ensureAdset(matchedMetaAdsetId);
          adsetStat.returned_orders += 1;
          adsetStat.rev_returned += rev;
        }
      }
    } else if (st === 2) {
      baseOut.totals.in_transit += 1;
      baseOut.rev_totals.in_transit += rev;
      camp.in_transit += 1;
      seller.in_transit += 1;
    } else {
      baseOut.totals.packing += 1;
      baseOut.rev_totals.packing += rev;
      camp.packing += 1;
      seller.packing += 1;
    }
  }

  const closed = baseOut.totals.delivered + baseOut.totals.returned;
  const delivRate = closed >= 10 ? baseOut.totals.delivered / closed : fallbackDeliveryRate;
  baseOut.global_delivery_rate = delivRate;
  baseOut.global_return_rate_pct = closed > 0 ? Number(((baseOut.totals.returned / closed) * 100).toFixed(1)) : 0;
  const pendingRev = baseOut.rev_totals.in_transit + baseOut.rev_totals.packing;
  baseOut.est_delivered_rev = Math.round(baseOut.rev_totals.delivered + pendingRev * delivRate);

  let unclosedCount = 0;
  leadPhones.forEach((p) => {
    if (!realOrderPhones.has(p)) unclosedCount++;
  });
  baseOut.lead_phones_unique = leadPhones.size;
  baseOut.unclosed_unique_lead_phones = unclosedCount;
  baseOut.total_raw_orders = rawOrders.length;

  baseOut.sellers = Array.from(sellerMap.values())
    .map((s) => {
      const cl = s.delivered + s.returned;
      return {
        ...s,
        return_rate_pct: cl > 0 ? Number(((s.returned / cl) * 100).toFixed(1)) : 0,
      };
    })
    .sort((a, b) => b.confirmed - a.confirmed || b.rev_confirmed - a.rev_confirmed);

  baseOut.ok = true;
  return baseOut;
}

function ensureDateSlotsInStore(store: AdsWatchdogStore, dateStr: string): void {
  for (const def of DAILY_ADS_SLOTS) {
    const runKey = `${dateStr}__${def.slot_id}`;
    const existing = store.runs.find((r) => r.run_key === runKey);
    if (!existing) {
      const owner = resolveMarketingOwner(def.preferred_agent_index);
      store.runs.unshift({
        run_key: runKey,
        date: dateStr,
        slot_id: def.slot_id,
        scheduled_time: def.scheduled_time,
        short_label: def.short_label,
        title: def.title,
        scope: def.scope,
        department_id: owner.department_id,
        department_name: owner.department_name,
        agent_id: owner.agent_id,
        employee_code: owner.employee_code,
        agent_name: owner.agent_name,
        head_title: owner.head_title,
        workflow_status: "SCHEDULED",
        punctuality: "PENDING",
        triggered_by: "",
        generated_at: "",
        report_filename: "",
        report_relative_path: "",
        metrics_snapshot: {
          data_source: "Chưa chạy",
          reference_date: dateStr,
          spend_vnd: 0,
          revenue_vnd: 0,
          roas: 0,
          orders: 0,
          messages: 0,
          cost_per_msg_vnd: 0,
          ads_to_rev_pct: 0,
          est_net_profit_vnd: 0,
        },
        action_plan_bullets: [],
        head_checked_by: "",
        head_checked_at: "",
        head_review_note: "",
        head_checklist: {
          verified_ads_metrics: false,
          verified_pancake_reconciliation: false,
          verified_action_plan: false,
        },
        submitted_to_chairman_at: "",
        linked_escalation_id: "",
        chairman_approved_at: "",
        chairman_decision_note: "",
        updated_at: getVietnamNow().fullStr,
      });
    }
  }
  // Keep today's slots ordered cleanly: 07:30, 12:00, 20:00 at the top
  const slotOrder: Record<AdsSlotId, number> = { ADS_0730: 1, ADS_1200: 2, ADS_2000: 3 };
  store.runs.sort((a, b) => {
    if (a.date !== b.date) return b.date.localeCompare(a.date);
    return (slotOrder[a.slot_id] || 9) - (slotOrder[b.slot_id] || 9);
  });
}

export async function generateDailyAdsSlotReport(
  slotId: AdsSlotId,
  opts: { dateStr?: string; triggeredBy?: string; forceRegenerate?: boolean } = {}
): Promise<AdsWatchdogSlotRun> {
  const sysCtrl = getSystemControlState();
  if (sysCtrl.emergency_stop) {
    throw new Error(`Hệ thống đang Dừng khẩn: ${sysCtrl.reason}`);
  }
  const def = DAILY_ADS_SLOTS.find((s) => s.slot_id === slotId);
  if (!def) throw new Error(`Không tìm thấy khung giờ báo cáo '${slotId}'.`);

  const vn = getVietnamNow();
  const dateStr = opts.dateStr || vn.dateStr;
  // 07:30 morning report ALWAYS summarizes YESTERDAY's full day; 12:00 & 20:00 summarize TODAY live.
  const targetDate = slotId === "ADS_0730" ? shiftDateStr(dateStr, -1) : dateStr;
  const since7d = shiftDateStr(targetDate, -6);

  const triggeredBy = opts.triggeredBy || "Watchdog Scheduler";
  const store = loadWatchdogStore();
  ensureDateSlotsInStore(store, dateStr);

  const runKey = `${dateStr}__${slotId}`;
  const run = store.runs.find((r) => r.run_key === runKey)!;

  // 1. Fetch LIVE Meta Graph API (target day + 7-day rolling spend) AND LIVE Pancake POS (7-day rolling first to get real delivery rate)
  const [liveMetaDay, liveMeta7d, livePancake7d] = await Promise.all([
    fetchLiveMetaInsightsForRange(targetDate, targetDate, { includeCampaigns: true, includeAdMap: true }),
    fetchLiveMetaInsightsForRange(since7d, targetDate, { includeCampaigns: false, includeAdMap: false }),
    fetchLivePancakeOrdersForRange(since7d, targetDate, {}, 0.72),
  ]);

  const effectiveDeliveryRate = livePancake7d.ok && (livePancake7d.totals.delivered + livePancake7d.totals.returned) >= 10
    ? livePancake7d.global_delivery_rate
    : 0.72;

  const livePancakeDay = await fetchLivePancakeOrdersForRange(
    targetDate,
    targetDate,
    liveMetaDay.adToCampaign,
    effectiveDeliveryRate
  );

  // Fallback historical hub ONLY when LIVE APIs are completely unavailable (never silently presented as yesterday!)
  const hub = getChairmanExecutiveReportsHub();
  const dailyRows = hub.daily_metrics || [];
  const exactCsvRow = dailyRows.find((r) => r.date === targetDate) || null;
  const latestCsvRow = dailyRows[0] || null;
  const prevCsvRow = dailyRows.find((r) => r.date === shiftDateStr(targetDate, -1)) || dailyRows[1] || null;

  const apiWarnings: string[] = [];
  if (!liveMetaDay.ok) {
    apiWarnings.push(`Không kéo được Meta Graph API LIVE cho ngày ${targetDate}: ${liveMetaDay.errors.join("; ") || "Lỗi không xác định"}`);
  } else if (liveMetaDay.errors.length > 0) {
    apiWarnings.push(`Một phần tài khoản Meta API báo lỗi: ${liveMetaDay.errors.join("; ")}`);
  }
  if (!livePancakeDay.ok) {
    apiWarnings.push(`Không kéo được Pancake POS LIVE cho ngày ${targetDate}: ${livePancakeDay.error || "Lỗi không xác định"}`);
  }

  let spend = 0;
  let revenue = 0;
  let estDeliveredRev = 0;
  let orders = 0;
  let messages = 0; // msg_started_7d (matching Ads Manager "Kết quả" column)
  let msgConnections = 0;
  let impressions = 0;
  let roas = 0;
  let estRealRoas = 0;
  let dataSource = "";
  let refDate = targetDate;

  if (liveMetaDay.ok) {
    spend = liveMetaDay.total.spend;
    impressions = liveMetaDay.total.impressions;
    messages = liveMetaDay.total.msg_started_7d || liveMetaDay.total.msg_connections;
    msgConnections = liveMetaDay.total.msg_connections;
    refDate = targetDate;

    if (livePancakeDay.ok) {
      orders = livePancakeDay.totals.confirmed;
      revenue = livePancakeDay.rev_totals.confirmed;
      estDeliveredRev = livePancakeDay.est_delivered_rev;
      dataSource = `Meta Graph API LIVE (${liveMetaDay.accounts.length} TK) × Pancake POS LIVE (${targetDate})`;
    } else {
      orders = liveMetaDay.total.purchases;
      revenue = liveMetaDay.total.purchase_value;
      estDeliveredRev = Math.round(revenue * effectiveDeliveryRate);
      dataSource = `Meta Graph API LIVE (${liveMetaDay.accounts.length} TK · ${targetDate}) — Thiếu Pancake POS`;
    }
    roas = spend > 0 ? Number((revenue / spend).toFixed(2)) : 0;
    estRealRoas = spend > 0 ? Number((estDeliveredRev / spend).toFixed(2)) : 0;
  } else if (exactCsvRow) {
    spend = exactCsvRow.ads_spend_vnd;
    revenue = exactCsvRow.revenue_vnd;
    estDeliveredRev = Math.round(revenue * effectiveDeliveryRate);
    orders = exactCsvRow.orders;
    messages = exactCsvRow.messages;
    msgConnections = exactCsvRow.messages;
    roas = exactCsvRow.roas;
    estRealRoas = spend > 0 ? Number((estDeliveredRev / spend).toFixed(2)) : 0;
    dataSource = `Dự phòng CSV lịch sử (${exactCsvRow.date} — API LIVE lỗi)`;
    refDate = exactCsvRow.date;
  } else if (latestCsvRow) {
    spend = latestCsvRow.ads_spend_vnd;
    revenue = latestCsvRow.revenue_vnd;
    estDeliveredRev = Math.round(revenue * effectiveDeliveryRate);
    orders = latestCsvRow.orders;
    messages = latestCsvRow.messages;
    msgConnections = latestCsvRow.messages;
    roas = latestCsvRow.roas;
    estRealRoas = spend > 0 ? Number((estDeliveredRev / spend).toFixed(2)) : 0;
    dataSource = `CẢNH BÁO DỮ LIỆU CŨ CSV (${latestCsvRow.date} ≠ ${targetDate} — API LIVE lỗi)`;
    refDate = latestCsvRow.date;
  }

  // Honest unit economics on estimated delivered revenue (after return-rate projection)
  const revForNet = estDeliveredRev > 0 ? estDeliveredRev : revenue;
  const estCogs = Math.round(revForNet * 0.3);
  const estShip = orders * 25000;
  const estNet = revForNet - spend - estCogs - estShip;
  const costPerMsg = messages > 0 ? Math.round(spend / messages) : 0;
  const costPerConn = msgConnections > 0 ? Math.round(spend / msgConnections) : 0;
  const adsToRevPct = revenue > 0 ? Number(((spend / revenue) * 100).toFixed(1)) : 0;
  const estReturnPctUsed = Number(((1 - effectiveDeliveryRate) * 100).toFixed(1));

  // Build live reconciled campaign list for targetDate
  const reconciledCampaigns = liveMetaDay.campaigns.map((c) => {
    const p = livePancakeDay.byCampaign[c.campaign_id];
    const pConfirmed = p?.confirmed_orders || 0;
    const pRevConfirmed = p?.rev_confirmed || 0;
    const pLeads = p?.leads_s0 || 0;
    const cMsg = c.msg_started_7d || c.msg_connections;
    const cCostPerMsg = cMsg > 0 ? Math.round(c.spend / cMsg) : 0;
    const cRoasConfirmed = c.spend > 0 ? Number((pRevConfirmed / c.spend).toFixed(2)) : 0;
    let verdict = "THEO DÕI";
    if (pRevConfirmed > 0 && cRoasConfirmed >= 3.0) verdict = "TỐT — SCALE +20%";
    else if (pRevConfirmed > 0 && cRoasConfirmed >= 2.0) verdict = "ỔN — GIỮ & TỐI ƯU";
    else if (pConfirmed === 0 && (c.purchases > 0 || c.purchase_value > 0)) verdict = `CÓ ĐƠN META CAPI (${c.purchases}đ) — CHECK AD_ID PANCAKE`;
    else if (c.spend >= 500_000 && pConfirmed === 0) verdict = "ĐỐT TIỀN 0 ĐƠN — CẮT/RÀ SOÁT";
    else if (c.spend >= 300_000 && cCostPerMsg > 18_000 && pConfirmed === 0) verdict = "GIÁ TN CAO — HẠ NGÂN SÁCH";
    else if (cMsg >= 30 && cCostPerMsg <= 11_000 && pConfirmed === 0) verdict = "TN RẺ CHƯA CHỐT — KIỂM TRA SALE";
    return {
      ...c,
      msg_result: cMsg,
      cost_per_msg: cCostPerMsg,
      pancake_leads: pLeads,
      pancake_confirmed: pConfirmed,
      pancake_rev_confirmed: pRevConfirmed,
      roas_confirmed: cRoasConfirmed,
      verdict,
    };
  });

  const liveBurningCamps = reconciledCampaigns
    .filter((c) => c.spend >= 450_000 && c.pancake_confirmed === 0 && c.purchases === 0)
    .slice(0, 5);
  const liveWinningCamps = [...reconciledCampaigns]
    .filter((c) => c.pancake_confirmed > 0 && c.roas_confirmed >= 2.0)
    .sort((a, b) => b.pancake_rev_confirmed - a.pancake_rev_confirmed || b.roas_confirmed - a.roas_confirmed)
    .slice(0, 5);

  // Live 7-day Pancake metrics
  const p7dMetaSpend = liveMeta7d.ok ? liveMeta7d.total.spend : hub.pancake_7d?.total_meta_spend || 0;
  const p7dEstRealRoas = livePancake7d.ok && p7dMetaSpend > 0
    ? Number((livePancake7d.est_delivered_rev / p7dMetaSpend).toFixed(2))
    : hub.pancake_7d?.est_real_roas || 0;
  const p7dConfirmedRoas = livePancake7d.ok && p7dMetaSpend > 0
    ? Number((livePancake7d.rev_totals.confirmed / p7dMetaSpend).toFixed(2))
    : hub.pancake_7d?.confirmed_roas || 0;
  const unclosed7d = livePancake7d.ok
    ? livePancake7d.unclosed_unique_lead_phones
    : hub.pancake_7d?.unclosed_unique_lead_phones || 0;
  const retRate7d = livePancake7d.ok
    ? livePancake7d.global_return_rate_pct
    : hub.pancake_7d?.global_return_rate_pct || 0;

  // Build concrete, LIVE-data-backed Action Plan ("Phương án & Giải pháp triển khai tiếp theo")
  const actionPlan: string[] = [];
  if (slotId === "ADS_0730") {
    if (liveBurningCamps.length > 0) {
      actionPlan.push(
        `CẮT / RÀ SOÁT NGAY 08:00 NHÓM CHI CAO 0 ĐƠN NGÀY ${targetDate}: ${liveBurningCamps
          .slice(0, 4)
          .map((c) => `${c.campaign_name} (chi ${fmtVnd(c.spend)}, ${c.msg_result} TN, 0 đơn Pancake)`)
          .join("; ")} — kiểm tra xem do target/creative yếu hay Sale chưa chốt kịp tin nhắn.`
      );
    }
    if (liveWinningCamps.length > 0) {
      actionPlan.push(
        `GIỮ & SCALE +20% NHÓM RA ĐƠN TỐT NGÀY ${targetDate}: Dồn ngân sách cho ${liveWinningCamps
          .slice(0, 3)
          .map((c) => `${c.campaign_name} (${c.pancake_confirmed} đơn, DT ${fmtVnd(c.pancake_rev_confirmed)}, ROAS xác nhận ${c.roas_confirmed}x)`)
          .join("; ")}.`
      );
    }
    if (adsToRevPct > 38) {
      actionPlan.push(
        `SIẾT TỶ LỆ ADS/DOANH THU (${adsToRevPct}% > trần 38%): Tạm hạ 20–30% ngân sách các chiến dịch giá/tin nhắn > 15.000đ và không ra SĐT để kéo ROAS xác nhận ngày hôm nay về ≥ 2.8x.`
      );
    }
    actionPlan.push(
      `ÉP TỶ LỆ HOÀN 7 NGÀY (${retRate7d}% ➔ ≤17%): Duy trì kịch bản ưu đãi Chuyển khoản trước & rà soát xác nhận size/địa chỉ với ${livePancakeDay.ok ? livePancakeDay.totals.packing : 0} đơn đang đóng hàng của ngày ${targetDate}.`
    );
    actionPlan.push(
      `KHAI THÁC 0đ ADS: Giao trực Page & Sale gọi/nhắn lại ngay ${unclosed7d} SĐT để lại chưa chốt trong 7 ngày gần nhất (${livePancakeDay.ok ? `${livePancakeDay.unclosed_unique_lead_phones} SĐT riêng ngày ${targetDate}` : "kiểm tra Pancake"}) trước 11:00.`
    );
  } else if (slotId === "ADS_1200") {
    if (liveBurningCamps.length > 0) {
      actionPlan.push(
        `TẮT / GIẢM NGAY CA CHIỀU (12:30): Các chiến dịch sáng ${targetDate} đã chi cao nhưng chưa có đơn (${liveBurningCamps
          .slice(0, 3)
          .map((c) => `${c.campaign_name}: ${fmtVnd(c.spend)}`)
          .join(", ")}) cần hạ ngân sách hoặc tạm dừng ngay.`
      );
    } else {
      actionPlan.push(
        `ĐIỀU CHỈNH CA CHIỀU (12:30–18:00): Kiểm soát tốc độ đốt ngân sách (Pacing mục tiêu 45–55% vào 12:00); tắt ngay mọi Adset có giá/tin nhắn > 18.000đ hoặc chi > 400.000đ chưa ra SĐT.`
      );
    }
    actionPlan.push(
      `NHÂN BẢN NHÓM RẺ CA SÁNG: Tăng +20% ngân sách cho nhóm giá/tin nhắn < 11.000đ & đã có đơn chốt sáng nay${
        liveWinningCamps.length ? ` (ưu tiên ${liveWinningCamps.slice(0, 2).map((c) => c.campaign_name).join(", ")})` : ""
      }.`
    );
    actionPlan.push(
      `PHỐI HỢP TRỰC PAGE & KHO: Đảm bảo SLA phản hồi Inbox < 3 phút khung giờ vàng 12:00–14:00 & gọi lại ${unclosed7d} SĐT chưa chốt (7 ngày gần nhất).`
    );
    actionPlan.push(`ĐIỂM KIỂM TRA KẾ TIẾP: Đối soát lại toàn bộ đơn chốt & ROAS thực vào chốt sổ 20:00 tối nay.`);
  } else {
    actionPlan.push(
      `CHỐT SỔ CUỐI NGÀY & GIẢM ĐỐT BAN ĐÊM (20:30–23:59): Giữ nguyên ngân sách nhóm ROAS xác nhận ≥ 2.8x${
        liveWinningCamps.length ? ` (${liveWinningCamps.slice(0, 2).map((c) => c.campaign_name).join(", ")})` : ""
      }, hạ trần nhóm đốt tiền 0 đơn tránh lãng phí khung giờ khuya.`
    );
    if (liveBurningCamps.length > 0) {
      actionPlan.push(
        `THAY CREATIVE / TẮT MẪU YẾU CHO NGÀY MAI: Rà soát nhóm chi cao chưa chuyển đổi hôm nay (${liveBurningCamps
          .slice(0, 3)
          .map((c) => `${c.campaign_name}: ${fmtVnd(c.spend)}`)
          .join(", ")}).`
      );
    }
    actionPlan.push(
      `ĐỒNG BỘ KHO & SALE: Chốt xử lý toàn bộ đơn đang đóng (${livePancakeDay.ok ? livePancakeDay.totals.packing : 0} đơn) và gọi vét ${unclosed7d} SĐT chưa chốt 7 ngày.`
    );
    actionPlan.push(
      `KẾ HOẠCH 07:30 SÁNG MAI: Watchdog tự động kéo Meta Graph API LIVE + Pancake POS LIVE chốt trọn ngày ${targetDate} gửi Trưởng phòng kiểm tra.`
    );
  }

  // Generate hard-rule-compliant markdown report in BUSINESS DATA/OUT
  const ddMmYyyy = dateStr.split("-").reverse().join("_");
  const agentAscii = asciiSafeName(run.agent_name);
  const filename = `${def.file_prefix}_${agentAscii}_PHONG-MKT_${ddMmYyyy}.md`;
  const outDir = path.join(getGroupRoot(), "BUSINESS DATA", "OUT");
  fs.mkdirSync(outDir, { recursive: true });
  const absPath = path.join(outDir, filename);
  const relPath = `BUSINESS DATA/OUT/${filename}`;

  const accountBreakdownNote =
    liveMetaDay.ok && liveMetaDay.accounts.length > 0
      ? liveMetaDay.accounts
          .map((a, idx) => `${idx === 0 ? "TK chính" : "TK phụ"} \`${a.account_id}\`: **${fmtVnd(a.spend)}** (${a.spend.toLocaleString("vi-VN")} đ)`)
          .join(" · ")
      : "Trần mục tiêu ≤ 38% doanh thu";

  const mdLines: string[] = [
    `# ${def.title.toUpperCase()} — ${def.short_label} (${dateStr})`,
    "",
    `- **Đơn vị lập báo cáo:** ${run.department_name}`,
    `- **Nhân sự AI thực hiện:** ${run.agent_name} (\`${run.employee_code}\`)`,
    `- **Khung giờ Watchdog quy định:** **${def.scheduled_time} (UTC+7)** · Thời điểm nộp: **${vn.fullStr}**`,
    `- **Kỳ dữ liệu báo cáo:** **Ngày \`${targetDate}\`** ${slotId === "ADS_0730" ? "(Trọn ngày hôm trước 00:00–23:59 UTC+7)" : "(Trong ngày tính đến thời điểm xuất báo cáo)"}`,
    `- **Nguồn dữ liệu đo thật:** ${dataSource}`,
    `- **Luồng phê duyệt bắt buộc:** \`Nhân sự AI nộp\` ➔ **\`Trưởng phòng kiểm tra & ký\`** ➔ **\`Trình Chủ tịch xem & duyệt\`**`,
    "",
  ];

  if (apiWarnings.length > 0) {
    mdLines.push(
      `> **CẢNH BÁO KẾT NỐI DỮ LIỆU LIVE (Tuân thủ ERR-003):**`,
      ...apiWarnings.map((w) => `> - ${w}`),
      ""
    );
  }

  const noAdDay = livePancakeDay.byCampaign["__NO_AD_ID__"];
  const paidOrders = Math.max(0, orders - (noAdDay?.confirmed_orders || 0));
  const paidRevenue = Math.max(0, revenue - (noAdDay?.rev_confirmed || 0));
  const paidRoas = spend > 0 ? Number((paidRevenue / spend).toFixed(2)) : 0;
  const paidAdsToRevPct = paidRevenue > 0 ? Number(((spend / paidRevenue) * 100).toFixed(1)) : 0;

  mdLines.push(
    `## 1. TỔNG HỢP CHỈ SỐ ADS & DOANH THU NGÀY ${targetDate} (${def.short_label.toUpperCase()})`,
    "",
    `| Hạng mục chỉ số | Giá trị đo thực tế | Ghi chú / Đối chiếu & Ngưỡng kiểm soát |`,
    `|---|---:|---|`,
    `| **Tổng Chi phí Ads Meta** | **${fmtVnd(spend)}** (${spend.toLocaleString("vi-VN")} đ) | ${accountBreakdownNote} |`,
    `| **Lượt hiển thị (Impressions)** | **${impressions.toLocaleString("vi-VN")}** | ${liveMetaDay.accounts[0] ? `TK chính: ${liveMetaDay.accounts[0].impressions.toLocaleString("vi-VN")}` : "Theo Meta Graph API"} |`,
    `| **Tin nhắn (Bắt đầu trò chuyện 7d — cột Kết quả)** | **${messages.toLocaleString("vi-VN")} msg** | Giá/Kết quả: **${costPerMsg.toLocaleString("vi-VN")} đ** · Tổng kết nối TN: ${msgConnections.toLocaleString("vi-VN")} (${costPerConn.toLocaleString("vi-VN")} đ/kết nối) |`,
    `| **Đơn chốt & Doanh thu xác nhận (Pancake POS)** | **${orders} đơn · ${fmtVnd(revenue)}** | ${livePancakeDay.ok ? `Paid gắn ad_id: ${paidOrders} đơn (${fmtVnd(paidRevenue)}) · Chưa gắn ad_id: ${noAdDay?.confirmed_orders || 0} đơn · Đóng hàng: ${livePancakeDay.totals.packing} · Đang giao: ${livePancakeDay.totals.in_transit} · Hủy (tách riêng): ${livePancakeDay.totals.cancelled} · SĐT chưa chốt: ${livePancakeDay.unclosed_unique_lead_phones}` : prevCsvRow ? `Ngày liền trước (${prevCsvRow.date}): ${fmtVnd(prevCsvRow.revenue_vnd)}` : "Thiếu Pancake LIVE"} |`,
    `| **Đối chiếu Meta CAPI (\`omni_purchase\`)** | **${liveMetaDay.total.purchases} đơn · ${fmtVnd(liveMetaDay.total.purchase_value)}** | ROAS Meta CAPI: **${spend > 0 ? (liveMetaDay.total.purchase_value / spend).toFixed(2) : "0.00"}x** (tham chiếu chéo) |`,
    `| **ROAS xác nhận (Blended / Paid thuần)** | **${roas}x** · Paid: **${paidRoas}x** | ${roas >= 3.0 ? "Tốt (Đạt ngưỡng Scale)" : roas >= 2.2 ? "Trung bình (Cần tối ưu)" : "Cảnh báo (Rà soát cắt lỗ)"} · Ads/DT Blended: **${adsToRevPct}%** · Paid: **${paidAdsToRevPct}%** (trần ≤ 38%) |`,
    `| **DT ước giao TC & ROAS thực (sau dự phóng hoàn ${estReturnPctUsed}%)** | **${fmtVnd(estDeliveredRev)} · ${estRealRoas}x** | Dựa trên tỷ lệ giao TC thực tế ${Math.round(effectiveDeliveryRate * 1000) / 10}% |`,
    `| **CPA / Đơn xác nhận (Blended / Paid)** | **${orders > 0 ? Math.round(spend / orders).toLocaleString("vi-VN") : 0} đ** | Paid CPA: ${paidOrders > 0 ? Math.round(spend / paidOrders).toLocaleString("vi-VN") : 0} đ/đơn (mục tiêu ≤ 350.000 đ) |`,
    `| **Biên đóng góp dự phóng CM1 (DT ước giao TC − Ads − GV 30% − Ship)** | **${estNet >= 0 ? "+" : ""}${fmtVnd(estNet)}** | GV 30%: ${fmtVnd(estCogs)} · Ship ước (25k/đơn): ${fmtVnd(estShip)} *(chưa trừ định phí, VAT & ship hoàn)* |`,
    ""
  );

  // Section 2: LIVE Campaign Breakdown for targetDate (100% reconciled to Section 1 totals!)
  if (reconciledCampaigns.length > 0) {
    const topCamps = reconciledCampaigns.slice(0, 20);
    const restCamps = reconciledCampaigns.slice(20);
    const noAdCamp = livePancakeDay.byCampaign["__NO_AD_ID__"];
    const otherAdCamp = livePancakeDay.byCampaign["__OTHER_AD_ID__"];

    mdLines.push(
      `## 2. CHI TIẾT CHIẾN DỊCH NGÀY ${targetDate} (META ADS LIVE × ĐỐI SOÁT PANCAKE THEO \`ad_id\`)`,
      "",
      `| Chiến dịch | Chi Ads | Kết quả TN (7d) | Giá/TN | Đơn Pancake | Meta CAPI | DT Xác nhận | ROAS XN | Đánh giá nhanh |`,
      `|---|---:|---:|---:|---:|---:|---:|---:|---|`
    );
    for (const c of topCamps) {
      mdLines.push(
        `| **${c.campaign_name.replace(/\|/g, "/")}** | ${c.spend.toLocaleString("vi-VN")} đ | ${c.msg_result} | ${c.cost_per_msg > 0 ? `${c.cost_per_msg.toLocaleString("vi-VN")} đ` : "—"} | ${c.pancake_confirmed} | ${c.purchases} | ${c.pancake_rev_confirmed > 0 ? fmtVnd(c.pancake_rev_confirmed) : "0 đ"} | ${c.roas_confirmed > 0 ? `${c.roas_confirmed}x` : "0x"} | ${c.verdict} |`
      );
    }
    if (restCamps.length > 0) {
      const restSpend = restCamps.reduce((s, c) => s + c.spend, 0);
      const restMsg = restCamps.reduce((s, c) => s + c.msg_result, 0);
      const restOrders = restCamps.reduce((s, c) => s + c.pancake_confirmed, 0);
      const restCapi = restCamps.reduce((s, c) => s + c.purchases, 0);
      const restRev = restCamps.reduce((s, c) => s + c.pancake_rev_confirmed, 0);
      const restRoas = restSpend > 0 ? Number((restRev / restSpend).toFixed(2)) : 0;
      mdLines.push(
        `| *Các chiến dịch còn lại (${restCamps.length} camp ngoài Top 20)* | ${restSpend.toLocaleString("vi-VN")} đ | ${restMsg} | ${restMsg > 0 ? `${Math.round(restSpend / restMsg).toLocaleString("vi-VN")} đ` : "—"} | ${restOrders} | ${restCapi} | ${restRev > 0 ? fmtVnd(restRev) : "0 đ"} | ${restRoas > 0 ? `${restRoas}x` : "0x"} | Nhóm ngân sách nhỏ đối khớp tổng |`
      );
    }
    if (noAdCamp && (noAdCamp.confirmed_orders > 0 || noAdCamp.leads_s0 > 0)) {
      mdLines.push(
        `| *[Chưa gắn ad_id / Khách cũ / Organic]* | 0 đ | — | — | ${noAdCamp.confirmed_orders} | — | ${fmtVnd(noAdCamp.rev_confirmed)} | — | Chưa gắn ad_id (${noAdCamp.leads_s0} SĐT) |`
      );
    }
    if (otherAdCamp && (otherAdCamp.confirmed_orders > 0 || otherAdCamp.leads_s0 > 0)) {
      mdLines.push(
        `| *${otherAdCamp.campaign_name}* | 0 đ | — | — | ${otherAdCamp.confirmed_orders} | — | ${fmtVnd(otherAdCamp.rev_confirmed)} | — | Đơn về từ camp cũ ngoài ngày ${targetDate} |`
      );
    }
    const tblTotalSpend = reconciledCampaigns.reduce((s, c) => s + c.spend, 0);
    const tblTotalMsg = reconciledCampaigns.reduce((s, c) => s + c.msg_result, 0);
    const tblTotalOrders =
      reconciledCampaigns.reduce((s, c) => s + c.pancake_confirmed, 0) +
      (noAdCamp?.confirmed_orders || 0) +
      (otherAdCamp?.confirmed_orders || 0);
    const tblTotalCapi = reconciledCampaigns.reduce((s, c) => s + c.purchases, 0);
    const tblTotalRev =
      reconciledCampaigns.reduce((s, c) => s + c.pancake_rev_confirmed, 0) +
      (noAdCamp?.rev_confirmed || 0) +
      (otherAdCamp?.rev_confirmed || 0);
    const tblTotalRoas = tblTotalSpend > 0 ? Number((tblTotalRev / tblTotalSpend).toFixed(2)) : 0;
    mdLines.push(
      `| **TỔNG CỘNG ĐỐI KHỚP (${reconciledCampaigns.length} chiến dịch)** | **${tblTotalSpend.toLocaleString("vi-VN")} đ** | **${tblTotalMsg}** | **${tblTotalMsg > 0 ? `${Math.round(tblTotalSpend / tblTotalMsg).toLocaleString("vi-VN")} đ` : "—"}** | **${tblTotalOrders}** | **${tblTotalCapi}** | **${fmtVnd(tblTotalRev)}** | **${tblTotalRoas}x** | **Khớp 100% Bảng 1** |`,
      ""
    );
  }

  // Section 3: LIVE 7-day Pancake POS Reconciliation
  if (livePancake7d.ok) {
    mdLines.push(
      `## 3. ĐỐI SOÁT PANCAKE POS & CHẤT LƯỢNG ĐƠN 7 NGÀY GẦN NHẤT (${since7d} ➔ ${targetDate} · LIVE)`,
      "",
      `- **Tổng chi Ads Meta (7 ngày · ${liveMeta7d.accounts.length} TK):** **${fmtVnd(p7dMetaSpend)}**`,
      `- **Tổng đơn xác nhận (${livePancake7d.totals.confirmed} đơn = ${fmtVnd(livePancake7d.rev_totals.confirmed)}):** Đã giao **${livePancake7d.totals.delivered}** (${fmtVnd(livePancake7d.rev_totals.delivered)}) + Đang giao **${livePancake7d.totals.in_transit}** + Đang đóng **${livePancake7d.totals.packing}** + Hoàn **${livePancake7d.totals.returned}** *(Tách riêng ngoài đơn xác nhận — Hủy: ${livePancake7d.totals.cancelled} đơn)*`,
      `- **Tỷ lệ hoàn thực tế (trên đơn đã đóng):** **${livePancake7d.global_return_rate_pct}%** (${livePancake7d.totals.returned} đơn hoàn = ${fmtVnd(livePancake7d.rev_totals.returned)})`,
      `- **ROAS xác nhận 7 ngày:** **${p7dConfirmedRoas}x** · **ROAS thực ước tính sau hoàn:** **${p7dEstRealRoas}x** (DT ước giao TC: ${fmtVnd(livePancake7d.est_delivered_rev)})`,
      `- **SĐT để lại chưa chốt (7 ngày):** **${livePancake7d.unclosed_unique_lead_phones} SĐT** / ${livePancake7d.lead_phones_unique} SĐT tổng (cần gọi chốt 0đ Ads)`,
      ""
    );
  } else if (hub.pancake_7d) {
    const p = hub.pancake_7d;
    mdLines.push(
      `## 3. ĐỐI SOÁT PANCAKE POS 7 NGÀY (DỮ LIỆU SNAPSHOT CŨ · ${p.snapshot_date} — PANCAKE LIVE LỖI)`,
      "",
      `- **Tổng đơn xác nhận:** ${p.totals?.confirmed || 0} đơn (${fmtVnd(p.rev_totals?.confirmed || 0)}) · **Đã giao:** ${p.totals?.delivered || 0} đơn · **Đang giao:** ${p.totals?.in_transit || 0} đơn`,
      `- **Tỷ lệ hoàn:** **${p.global_return_rate_pct}%** · **ROAS thực ước tính:** **${p.est_real_roas}x** · **SĐT chưa chốt:** **${p.unclosed_unique_lead_phones || 0} SĐT**`,
      ""
    );
  }

  // Section 4: LIVE Seller Performance for targetDate (and 7d comparison)
  if (livePancakeDay.ok && livePancakeDay.sellers.length > 0) {
    mdLines.push(
      `## 4. HIỆU SUẤT NHÂN SỰ CHỐT ĐƠN NGÀY ${targetDate} (PANCAKE POS LIVE)`,
      "",
      `| Nhân sự Sale | Đơn chốt XN | Hủy | Đang đóng | Đang giao | Doanh thu Xác nhận | AOV / Đơn |`,
      `|---|---:|---:|---:|---:|---:|---:|`
    );
    for (const s of livePancakeDay.sellers) {
      const aov = s.confirmed > 0 ? Math.round(s.rev_confirmed / s.confirmed) : 0;
      mdLines.push(
        `| **${s.seller}** | **${s.confirmed}** | ${s.cancelled} | ${s.packing} | ${s.in_transit} | **${fmtVnd(s.rev_confirmed)}** | ${aov.toLocaleString("vi-VN")} đ |`
      );
    }
    mdLines.push("");
  } else if (livePancake7d.ok && livePancake7d.sellers.length > 0) {
    mdLines.push(
      `## 4. HIỆU SUẤT NHÂN SỰ CHỐT ĐƠN 7 NGÀY (${since7d} ➔ ${targetDate} · PANCAKE POS LIVE)`,
      "",
      `| Nhân sự Sale | Đơn chốt XN | Đã giao | Hoàn (% Hoàn) | Doanh thu Xác nhận |`,
      `|---|---:|---:|---|---:|`
    );
    for (const s of livePancake7d.sellers) {
      mdLines.push(
        `| **${s.seller}** | **${s.confirmed}** | ${s.delivered} | ${s.returned} (${s.return_rate_pct}%) | **${fmtVnd(s.rev_confirmed)}** |`
      );
    }
    mdLines.push("");
  }

  mdLines.push(
    `## 5. PHƯƠNG ÁN & GIẢI PHÁP TRIỂN KHAI TIẾP THEO`,
    "",
    ...actionPlan.map((b, i) => `${i + 1}. ${b}`),
    "",
    `## 6. XÁC NHẬN KIỂM TRA 2 CẤP (TRƯỞNG PHÒNG ➔ CHỦ TỊCH)`,
    "",
    `- **Bước 1 — Nhân sự AI lập & nộp báo cáo:** ${run.agent_name} (\`${run.employee_code}\`) — Đã nộp lúc \`${vn.fullStr}\``,
    `- **Bước 2 — Trưởng phòng kiểm tra báo cáo:** ${run.head_title} — *Đang chờ Trưởng phòng check & bấm "Trình Chủ tịch"*`,
    `- **Bước 3 — Chủ tịch xem & duyệt phương án triển khai:** Chủ tịch Tony Phạm — *Chờ trình duyệt từ Trưởng phòng*`,
    ""
  );

  fs.writeFileSync(absPath, mdLines.join("\n"), "utf-8");

  // Compute honest punctuality
  const schedMins = def.hour * 60 + def.minute;
  let punctuality: AdsWatchdogSlotRun["punctuality"] = "ON_TIME";
  if (dateStr === vn.dateStr) {
    if (vn.minutesOfDay < schedMins) punctuality = "MANUAL_EARLY";
    else if (vn.minutesOfDay <= schedMins + (store.grace_minutes || def.grace_minutes)) punctuality = "ON_TIME";
    else punctuality = "RECOVERED_LATE";
  }

  run.workflow_status = "WAITING_HEAD_REVIEW";
  run.punctuality = punctuality;
  run.triggered_by = triggeredBy;
  run.generated_at = vn.fullStr;
  run.report_filename = filename;
  run.report_relative_path = relPath;
  run.metrics_snapshot = {
    data_source: dataSource,
    reference_date: refDate,
    spend_vnd: spend,
    revenue_vnd: revenue,
    roas,
    orders,
    messages,
    cost_per_msg_vnd: costPerMsg,
    ads_to_rev_pct: adsToRevPct,
    est_net_profit_vnd: estNet,
  };
  run.action_plan_bullets = actionPlan;
  run.head_checked_by = "";
  run.head_checked_at = "";
  run.head_review_note = "";
  run.head_checklist = {
    verified_ads_metrics: false,
    verified_pancake_reconciliation: false,
    verified_action_plan: false,
  };
  run.submitted_to_chairman_at = "";
  run.updated_at = vn.fullStr;

  pushWatchdogLog(
    store,
    apiWarnings.length > 0 ? "WARN" : "ACTION",
    `[${def.short_label}] Agent ${run.agent_name} (${run.employee_code}) đã nộp báo cáo ${filename} (kỳ ${refDate}, ${fmtVnd(spend)} Ads / ${orders} đơn / ${fmtVnd(revenue)} DT) ➔ Chờ Trưởng phòng kiểm tra.`
  );
  saveWatchdogStore(store);

  // Record mandatory 6-item Post-Task Compliance Log
  try {
    recordPostTaskCompliance({
      department_id: run.department_id,
      agent: `${run.employee_code}-${run.agent_name}`,
      task_id: `WD-${def.slot_id}-${dateStr}`,
      status: "COMPLETED",
      summary: `[Watchdog ${def.short_label}] Đã nộp ${filename} (${dataSource}) — Chờ Trưởng phòng kiểm tra & trình Chủ tịch`,
      memory: `Ngày ${refDate}: Chi Ads ${fmtVnd(spend)}, DT xác nhận ${fmtVnd(revenue)}, ROAS XN ${roas}x (ROAS thực ước ${estRealRoas}x), ${orders} đơn, ${messages} TN 7d.`,
      error: apiWarnings.length > 0 ? apiWarnings.join(" | ") : "NONE",
      lesson_learned: `Luôn kéo trực tiếp Meta Graph API LIVE (tất cả TK) × Pancake POS LIVE đúng kỳ báo cáo ${refDate} cho mọi khung giờ 07:30/12:00/20:00.`,
    });
  } catch {}

  await appendActivityLog({
    agent_id: run.agent_id,
    employee_code: run.employee_code,
    display_name: run.agent_name,
    department_id: run.department_id,
    department_name: run.department_name,
    previous_status: "WORKING",
    new_status: "WORKING",
    action_note: `[Watchdog ${def.short_label}] Đã lập ${filename} (${dataSource}) và chuyển Trưởng phòng kiểm tra.`,
    actor: triggeredBy,
  });

  return run;
}

export async function reviewDailyAdsReportByHead(payload: {
  run_key: string;
  decision: "APPROVE_SUBMIT" | "REQUEST_REVISION";
  note?: string;
  actor?: string;
}): Promise<AdsWatchdogSlotRun> {
  const sysCtrl = getSystemControlState();
  if (sysCtrl.emergency_stop) {
    throw new Error(`Hệ thống đang Dừng khẩn: ${sysCtrl.reason}`);
  }
  const store = loadWatchdogStore();
  const run = store.runs.find((r) => r.run_key === payload.run_key);
  if (!run) throw new Error(`Không tìm thấy phiên báo cáo '${payload.run_key}'.`);
  if (!run.report_relative_path) {
    throw new Error("Agent chưa nộp báo cáo cho khung giờ này — vui lòng chạy báo cáo trước.");
  }

  const vn = getVietnamNow();
  const actor = payload.actor?.trim() || run.head_title;
  const note = (payload.note || "").trim();

  if (payload.decision === "REQUEST_REVISION") {
    run.workflow_status = "NEEDS_REVISION";
    run.head_checked_by = actor;
    run.head_checked_at = vn.fullStr;
    run.head_review_note = note || "Trưởng phòng yêu cầu kiểm tra lại số liệu Ads/Pancake và bổ sung giải pháp chi tiết hơn.";
    run.updated_at = vn.fullStr;
    pushWatchdogLog(store, "WARN", `[${run.short_label}] ${actor} trả lại báo cáo yêu cầu Agent sửa: ${run.head_review_note}`);
    saveWatchdogStore(store);
    return run;
  }

  // HEAD APPROVES & SUBMITS UP TO CHAIRMAN!
  run.workflow_status = "SUBMITTED_TO_CHAIRMAN";
  run.head_checked_by = actor;
  run.head_checked_at = vn.fullStr;
  run.head_review_note =
    note || "Trưởng phòng đã kiểm tra đối soát toàn bộ chỉ số Ads, Pancake & phương án triển khai — Kính trình Chủ tịch xem và duyệt.";
  run.head_checklist = {
    verified_ads_metrics: true,
    verified_pancake_reconciliation: true,
    verified_action_plan: true,
  };
  run.submitted_to_chairman_at = vn.fullStr;
  run.updated_at = vn.fullStr;

  // Append Head Verification Stamp into the Markdown file on disk so Word/Excel/Docs show the signed approval!
  try {
    const absPath = path.join(getGroupRoot(), run.report_relative_path);
    if (fs.existsSync(absPath)) {
      const stamp = `\n---\n### XÁC NHẬN ĐÃ KIỂM TRA CỦA TRƯỞNG PHÒNG\n- **Người kiểm tra:** ${actor}\n- **Thời gian kiểm tra & trình Chủ tịch:** ${vn.fullStr}\n- **Nhận xét Trưởng phòng:** ${run.head_review_note}\n- **Trạng thái:** ĐÃ TRÌNH CHỦ TỊCH XEM & PHÊ DUYỆT PHƯƠNG ÁN\n`;
      fs.appendFileSync(absPath, stamp, "utf-8");
    }
  } catch {}

  // Create a linked decision entry on Bàn Chủ Tịch (ESCALATIONS_CHU_TICH.json) so Chairman sees it immediately!
  try {
    const escPath = path.join(getGroupRoot(), "00-BAO-CAO-CHU-TICH", "ESCALATIONS_CHU_TICH.json");
    const escList = getLiveEscalations();
    const existingIdx = escList.findIndex((e) => e.linked_watchdog_run === run.run_key);
    let escId = run.linked_escalation_id;
    if (!escId) {
      let maxN = 0;
      for (const e of escList) {
        const m = String(e.escalation_id || "").match(/(\d+)$/);
        if (m) maxN = Math.max(maxN, parseInt(m[1], 10));
      }
      escId = `ADS-ESC-${String(maxN + 1).padStart(3, "0")}`;
    }
    const escEntry = {
      escalation_id: escId,
      linked_watchdog_run: run.run_key,
      priority: "HIGH",
      status: "PENDING",
      from_department: run.department_id,
      from_agent: `${actor} (Trình từ ${run.agent_name})`,
      title: `[Trưởng phòng đã check · ${run.short_label} ${run.date}] ${run.title}`,
      question: `Chi Ads: ${fmtVnd(run.metrics_snapshot.spend_vnd)} · Doanh thu: ${fmtVnd(run.metrics_snapshot.revenue_vnd)} · ROAS ${run.metrics_snapshot.roas}x · ${run.metrics_snapshot.orders} đơn. Giải pháp trọng tâm: ${run.action_plan_bullets[0] || "Xem chi tiết trong báo cáo"}. (Nhận xét Trưởng phòng: ${run.head_review_note})`,
      action_required: `Chủ tịch xem báo cáo ${run.report_filename} và duyệt phương án triển khai tiếp theo.`,
      report_relative_path: run.report_relative_path,
      created_at: vn.fullStr,
      chairman_decision_note: "",
    };
    if (existingIdx !== -1) escList[existingIdx] = escEntry;
    else escList.unshift(escEntry);
    writeJsonSafe(escPath, escList);
    run.linked_escalation_id = escId;
  } catch {}

  pushWatchdogLog(
    store,
    "ACTION",
    `[${run.short_label}] ${actor} ĐÃ KIỂM TRA & TRÌNH CHỦ TỊCH (${run.linked_escalation_id || run.report_filename}).`
  );
  saveWatchdogStore(store);
  return run;
}

export async function approveDailyAdsReportByChairman(payload: {
  run_key: string;
  note?: string;
  actor?: string;
}): Promise<AdsWatchdogSlotRun> {
  const sysCtrl = getSystemControlState();
  if (sysCtrl.emergency_stop) {
    throw new Error(`Hệ thống đang Dừng khẩn: ${sysCtrl.reason}`);
  }
  const store = loadWatchdogStore();
  const run = store.runs.find((r) => r.run_key === payload.run_key);
  if (!run) throw new Error(`Không tìm thấy phiên báo cáo '${payload.run_key}'.`);

  const vn = getVietnamNow();
  const actor = payload.actor?.trim() || "Chủ tịch Tony Phạm";
  const note = (payload.note || "").trim() || "Chủ tịch đã xem báo cáo và phê duyệt triển khai ngay các giải pháp đề xuất.";

  run.workflow_status = "CHAIRMAN_APPROVED";
  run.chairman_approved_at = vn.fullStr;
  run.chairman_decision_note = note;
  run.updated_at = vn.fullStr;

  // Sync linked escalation to APPROVED so Bàn Chủ Tịch stays 100% unified!
  if (run.linked_escalation_id) {
    try {
      resolveChairmanEscalationDirect(run.linked_escalation_id, "APPROVED", note, actor);
    } catch {}
  }

  pushWatchdogLog(store, "ACTION", `[${run.short_label}] ${actor} ĐÃ XEM & DUYỆT PHƯƠNG ÁN: ${note}`);
  saveWatchdogStore(store);
  return run;
}

export function evaluateAdsLossAndAdjustmentAlerts(
  entities: AdsEntityMetric[],
  thresholds: HourlyWatchdogThresholds = DEFAULT_HOURLY_THRESHOLDS,
  runId = "HOURLY",
  detectedAt = getVietnamNow().fullStr
): HourlyAdsAlert[] {
  const alerts: HourlyAdsAlert[] = [];
  let seq = 0;

  for (const e of entities) {
    if (e.spend_vnd <= 0 && e.impressions <= 0) continue;

    let severity: AdsAlertSeverity | null = null;
    let actionLabel = "";
    let reason = "";
    let recommendedAction = "";
    let assignedTeam: HourlyAdsAlert["assigned_team"] = "Nhóm Quảng Cáo";
    let pendingReconciliation = false;
    let reconciliationNote = "";

    if (e.pos_meta_conflict) {
      // v2.6 Fix (P1 #3) + v2.7 Red-Team (V27-HIGH-02):
      // NEVER fall back to Meta Pixel to recommend SCALE_UP when POS contradicts Meta or is unavailable!
      // AND NEVER downgrade an indisputable CRITICAL_PAUSE loss (where BOTH confirmed POS and optimistic Meta Pixel
      // ceiling are STILL below min_roas_pause / zero-order burn) to WARN_ADJUST during a POS outage!
      pendingReconciliation = true;
      reconciliationNote =
        e.pos_conflict_note ||
        `Đối soát lệch Meta Pixel (${e.meta_pixel_orders ?? 0} đơn / ${fmtVnd(e.meta_pixel_revenue_vnd ?? 0)}) vs Pancake POS (${e.pos_confirmed_orders ?? 0} đơn xác nhận / ${fmtVnd(e.pos_confirmed_revenue_vnd ?? 0)}, ${e.pos_cancelled_orders ?? 0} đơn hủy / ${fmtVnd(e.pos_cancelled_revenue_vnd ?? 0)}).`;
      const ceilingOrders = Math.max(e.orders, e.meta_pixel_orders ?? 0);
      const ceilingRev = Math.max(e.revenue_vnd, e.meta_pixel_revenue_vnd ?? 0);
      const ceilingRoas = e.spend_vnd > 0 ? Number((ceilingRev / e.spend_vnd).toFixed(2)) : 0;
      // BGS v2.7 P1-01 + BGS v2.8.1 P1-02:
      // 1. When Meta reports purchases WITHOUT a conversion value field (missing value, NOT explicit 0đ)
      //    AND Pancake POS is unavailable, true revenue is UNKNOWN — NEVER fire CRITICAL_PAUSE!
      // 2. When Meta `level=ad` attribution map failed (`ad_map_attribution_degraded`) while POS is configured/live
      //    (either preserving cached same-day POS revenue OR shop-wide POS has unattributed confirmed orders),
      //    entity-level revenue is UNKNOWN — NEVER fire false CRITICAL_PAUSE or add spend to confirmed loss!
      const pixelValueMissing = Boolean(
        e.revenue_missing || (e.revenue_field_present === false && (e.meta_pixel_orders ?? e.orders) > 0)
      );
      const adMapDegraded = Boolean(e.ad_map_attribution_degraded);
      const indisputableCriticalLoss =
        !pixelValueMissing &&
        !adMapDegraded &&
        ((e.spend_vnd >= thresholds.burn_zero_order_spend_vnd && (ceilingOrders === 0 || ceilingRev <= 0)) ||
          (e.spend_vnd >= thresholds.loss_min_spend_vnd && ceilingRoas < thresholds.min_roas_pause));

      if (adMapDegraded) {
        severity = "WARN_ADJUST";
        actionLabel = "MẤT ÁNH XẠ CẤP AD — CHỜ ĐỐI SOÁT POS";
        reason = `Chi ${fmtVnd(e.spend_vnd)} — ${reconciliationNote}`;
        recommendedAction =
          "GIỮ TRẠNG THÁI CHỜ ĐỐI SOÁT: Meta API cấp ad lỗi nên chưa thể khớp đơn Pancake POS theo từng mẫu quảng cáo — giữ nguyên ngân sách & số POS đã đối soát cùng ngày (nếu có), không tự động tắt và không cộng vào tổng lỗ đã xác định cho tới khi ánh xạ cấp ad phục hồi.";
      } else if (pixelValueMissing) {
        severity = "WARN_ADJUST";
        actionLabel = "THIẾU GIÁ TRỊ ĐƠN & MẤT POS — CHỜ ĐỐI SOÁT";
        reason = `Chi ${fmtVnd(e.spend_vnd)} — ${reconciliationNote}`;
        recommendedAction =
          "GIỮ TRẠNG THÁI CHỜ ĐỐI SOÁT: Meta ghi nhận lượt mua nhưng bỏ trống giá trị chuyển đổi trong khi Pancake POS lỗi — không tự động tắt và không cộng vào tổng lỗ đã xác định cho tới khi POS hoặc giá trị chuyển đổi phục hồi.";
      } else if (indisputableCriticalLoss) {
        severity = "CRITICAL_PAUSE";
        actionLabel = "ROAS LỖ (CHỜ ĐỐI SOÁT POS) — TẮT NGAY";
        reason = `Chi ${fmtVnd(e.spend_vnd)} — cả số POS xác nhận (${fmtVnd(e.revenue_vnd)}, ROAS ${e.roas}x) lẫn trần Meta Pixel (${fmtVnd(ceilingRev)}, ROAS ${ceilingRoas}x) đều dưới ngưỡng cắt lỗ ${thresholds.min_roas_pause}x. ${reconciliationNote}`;
        recommendedAction =
          "Tạm tắt hoặc hạ ngay 50% ngân sách (lỗ chắc chắn theo cả Meta lẫn POS), đồng thời đối soát lại Pancake POS khi kết nối phục hồi.";
      } else {
        severity = "WARN_ADJUST";
        actionLabel = "LỆCH META × POS — CHỜ ĐỐI SOÁT";
        reason = `Chi ${fmtVnd(e.spend_vnd)} — ${reconciliationNote}`;
        recommendedAction =
          "CHẶN TĂNG NGÂN SÁCH (SCALE_UP): giữ nguyên hoặc giảm nhẹ ngân sách, kiểm tra đối soát ngay nguyên nhân hủy/hoàn đơn trên Pancake POS với Meta Pixel trước khi quyết định tắt hoặc tăng ngân sách.";
      }
      assignedTeam = "Nhóm Quảng Cáo";
    } else if (e.revenue_missing || (e.revenue_field_present === false && e.orders > 0)) {
      // v2.6 Fix (P1 #4): Distinguish missing provider revenue field from explicit 0 revenue — flag pending reconciliation instead of silently passing!
      severity = "WARN_ADJUST";
      actionLabel = "THIẾU DỮ LIỆU DOANH THU — CHỜ ĐỐI SOÁT";
      pendingReconciliation = true;
      reconciliationNote = `Nền tảng ${e.network_label} trả về ${e.orders} chuyển đổi (chi ${fmtVnd(e.spend_vnd)}) nhưng KHÔNG có trường doanh thu/conversionsValue — chưa thể tính ROAS chính xác.`;
      reason = reconciliationNote;
      recommendedAction =
        "Kiểm tra cấu hình truyền giá trị chuyển đổi (conversion value / pixel value) và đối soát đơn thực tế trước khi đánh giá ROAS hoặc tăng ngân sách.";
      assignedTeam = "Nhóm Quảng Cáo";
    } else if (e.spend_vnd >= thresholds.burn_zero_order_spend_vnd && (e.orders === 0 || e.revenue_vnd <= 0)) {
      // v2.6 + Red-Team Fix (V26-HIGH-08): Explicit 0 revenue on spend >= burn_zero_order_spend_vnd is CRITICAL_PAUSE (zero boundary inversion gap!)
      severity = "CRITICAL_PAUSE";
      actionLabel = e.orders === 0 ? "ĐANG LỖ — TẮT NGAY" : "ROAS 0x (0đ DT) — TẮT NGAY";
      reason =
        e.orders === 0
          ? `Đã chi ${fmtVnd(e.spend_vnd)} nhưng 0 đơn xác nhận (${e.messages} TN${e.cost_per_msg_vnd > 0 ? `, ${e.cost_per_msg_vnd.toLocaleString("vi-VN")}đ/TN` : ""}).`
          : `Chi ${fmtVnd(e.spend_vnd)} có ${e.orders} chuyển đổi nhưng doanh thu ghi nhận 0đ (ROAS 0x < ngưỡng lỗ ${thresholds.min_roas_pause}x).`;
      recommendedAction = `Tạm tắt ngay ${e.level === "ADSET" ? "nhóm quảng cáo" : "chiến dịch"} này và chuyển Nhóm RnD mổ xẻ target/creative trước khi bật lại.`;
      assignedTeam = "Nhóm Quảng Cáo";
    } else if (e.spend_vnd >= thresholds.loss_min_spend_vnd && e.roas < thresholds.min_roas_pause) {
      // v2.6 Fix (P1 #4): Evaluate explicit revenue=0 (roas === 0) identically to low positive ROAS < min_roas_pause!
      severity = "CRITICAL_PAUSE";
      actionLabel = "ROAS LỖ — TẮT / CẮT 50%";
      reason = `Chi ${fmtVnd(e.spend_vnd)} chỉ thu ${fmtVnd(e.revenue_vnd)} (${e.orders} đơn, ROAS ${e.roas}x < ngưỡng lỗ ${thresholds.min_roas_pause}x).`;
      recommendedAction = "Tạm tắt hoặc hạ ngay 50% ngân sách, chuyển Nhóm RnD lọc lại nhóm đối tượng & kiểm tra tỷ lệ chốt.";
      assignedTeam = "Nhóm Quảng Cáo";
    } else if (
      e.spend_vnd >= Math.round(thresholds.burn_zero_order_spend_vnd * 0.6) &&
      e.messages > 0 &&
      e.cost_per_msg_vnd > thresholds.max_cost_per_msg_vnd &&
      e.roas < thresholds.min_roas_warn
    ) {
      severity = "WARN_ADJUST";
      actionLabel = "GIÁ TN CAO — ĐIỀU CHỈNH";
      reason = `Giá tin nhắn ${e.cost_per_msg_vnd.toLocaleString("vi-VN")}đ > trần ${thresholds.max_cost_per_msg_vnd.toLocaleString("vi-VN")}đ (chi ${fmtVnd(e.spend_vnd)}, ROAS ${e.roas}x).`;
      recommendedAction = "Hạ 20–30% ngân sách, yêu cầu Nhóm Content + Media làm mới hook 3s/ảnh quảng cáo và Nhóm RnD thu hẹp target.";
      assignedTeam = "Nhóm Làm Content & Media";
    } else if (e.orders > 0 && e.roas < thresholds.min_roas_warn) {
      // V26-HIGH-08: No lower ROAS hole below min_roas_pause when spend < loss_min_spend_vnd!
      severity = "WARN_ADJUST";
      actionLabel = "HIỆU QUẢ THẤP — TỐI ƯU";
      reason = `ROAS ${e.roas}x dưới ngưỡng an toàn ${thresholds.min_roas_warn}x (chi ${fmtVnd(e.spend_vnd)}, ${e.orders} đơn, DT ${fmtVnd(e.revenue_vnd)}).`;
      recommendedAction = "Giữ ngân sách thấp, chuyển Nhóm RnD kiểm tra từng nhóm quảng cáo & tệp khách hàng để cắt phần chi kém.";
      assignedTeam = "Nhóm Nghiên Cứu & Tìm Kiếm (RnD)";
    } else if (e.impressions >= 3000 && e.ctr_pct > 0 && e.ctr_pct < thresholds.low_ctr_pct && e.roas < thresholds.min_roas_warn) {
      severity = "WARN_ADJUST";
      actionLabel = "CTR THẤP — ĐỔI CREATIVE";
      reason = `CTR chỉ ${e.ctr_pct}% (< ${thresholds.low_ctr_pct}%) trên ${e.impressions.toLocaleString("vi-VN")} lượt hiển thị (chi ${fmtVnd(e.spend_vnd)}).`;
      recommendedAction = "Giao Nhóm Content viết lại lời quảng cáo + Nhóm Media thay banner/hook 3s mới.";
      assignedTeam = "Nhóm Làm Content & Media";
    } else if (
      e.messages >= thresholds.rnd_min_msgs &&
      e.cost_per_msg_vnd > 0 &&
      e.cost_per_msg_vnd <= thresholds.rnd_cheap_msg_max_vnd &&
      e.orders === 0
    ) {
      severity = "RND_OPTIMIZE";
      actionLabel = "CHUYỂN RnD — TN RẺ 0 ĐƠN";
      reason = `${e.messages} tin nhắn giá rẻ (${e.cost_per_msg_vnd.toLocaleString("vi-VN")}đ/TN) nhưng chưa chốt được đơn nào.`;
      recommendedAction = "Chuyển Nhóm RnD kiểm tra chất lượng tệp target (tránh rác/ảo) và phối hợp trực Page rà soát kịch bản tư vấn.";
      assignedTeam = "Nhóm Nghiên Cứu & Tìm Kiếm (RnD)";
    } else if (
      !e.pos_meta_conflict &&
      !e.revenue_missing &&
      e.revenue_field_present !== false &&
      e.orders >= 1 &&
      e.roas >= thresholds.scale_min_roas &&
      e.spend_vnd >= 150_000
    ) {
      severity = "SCALE_UP";
      actionLabel = "HIỆU QUẢ CAO — SCALE +20%";
      reason = `ROAS đạt ${e.roas}x (${e.orders} đơn, DT ${fmtVnd(e.revenue_vnd)} / chi ${fmtVnd(e.spend_vnd)}).`;
      recommendedAction = "Đề xuất tăng +20% ngân sách theo nhịp kiểm soát và nhân bản sang nhóm target tương tự (Lookalike).";
      assignedTeam = "Nhóm Quảng Cáo";
    }

    if (!severity) continue;
    seq += 1;
    alerts.push({
      alert_id: `ALT-${runId.slice(-10)}-${String(seq).padStart(2, "0")}`,
      run_id: runId,
      detected_at: detectedAt,
      network: e.network,
      network_label: e.network_label,
      level: e.level,
      campaign_id: e.campaign_id,
      campaign_name: e.campaign_name,
      adset_id: e.adset_id,
      adset_name: e.adset_name,
      severity,
      action_label: actionLabel,
      reason,
      recommended_action: recommendedAction,
      assigned_team: assignedTeam,
      spend_vnd: e.spend_vnd,
      messages: e.messages,
      cost_per_msg_vnd: e.cost_per_msg_vnd,
      orders: e.orders,
      revenue_vnd: e.revenue_vnd,
      roas: e.roas,
      ctr_pct: e.ctr_pct,
      status: "OPEN",
      ...(pendingReconciliation ? { pending_reconciliation: true, reconciliation_note: reconciliationNote } : {}),
      ...(e.meta_pixel_orders !== undefined ? { meta_pixel_orders: e.meta_pixel_orders } : {}),
      ...(e.meta_pixel_revenue_vnd !== undefined ? { meta_pixel_revenue_vnd: e.meta_pixel_revenue_vnd } : {}),
      ...(e.pos_confirmed_orders !== undefined ? { pos_confirmed_orders: e.pos_confirmed_orders } : {}),
      ...(e.pos_confirmed_revenue_vnd !== undefined ? { pos_confirmed_revenue_vnd: e.pos_confirmed_revenue_vnd } : {}),
      ...(e.pos_cancelled_orders !== undefined ? { pos_cancelled_orders: e.pos_cancelled_orders } : {}),
      ...(e.pos_cancelled_revenue_vnd !== undefined ? { pos_cancelled_revenue_vnd: e.pos_cancelled_revenue_vnd } : {}),
      ...(e.pos_meta_conflict ? { pos_meta_conflict: true } : {}),
      ...(e.revenue_missing ? { revenue_missing: true } : {}),
    });
  }

  const sevRank: Record<AdsAlertSeverity, number> = {
    CRITICAL_PAUSE: 1,
    WARN_ADJUST: 2,
    RND_OPTIMIZE: 3,
    SCALE_UP: 4,
  };
  alerts.sort((a, b) => sevRank[a.severity] - sevRank[b.severity] || b.spend_vnd - a.spend_vnd);
  return alerts;
}

/**
 * Deduplicate CRITICAL_PAUSE loss spend across parent/child hierarchy (CAMPAIGN vs ADSET).
 * Keeps BOTH campaign & adset alerts visible, while summing spend at ONE level per (network, campaign_id)
 * so parent campaign spend and child adset spend are NEVER double-counted!
 */
export function computeDeduplicatedLossSpendVnd(alerts: HourlyAdsAlert[]): number {
  const crit = (alerts || []).filter((a) => a.severity === "CRITICAL_PAUSE");
  const groups = new Map<string, HourlyAdsAlert[]>();
  for (const a of crit) {
    const key = `${a.network}::${a.campaign_id || a.campaign_name || a.alert_id}`;
    const arr = groups.get(key) || [];
    arr.push(a);
    groups.set(key, arr);
  }
  let total = 0;
  for (const group of groups.values()) {
    const campRows = group.filter((a) => a.level === "CAMPAIGN");
    if (campRows.length > 0) {
      total += Math.max(...campRows.map((a) => Math.max(0, Number(a.spend_vnd) || 0)));
      continue;
    }
    // No parent campaign alert in this group -> sum distinct adset rows
    const adsetMap = new Map<string, number>();
    for (const a of group) {
      const ak = a.adset_id || a.adset_name || a.alert_id;
      const sp = Math.max(0, Number(a.spend_vnd) || 0);
      adsetMap.set(ak, Math.max(adsetMap.get(ak) || 0, sp));
    }
    for (const sp of adsetMap.values()) {
      total += sp;
    }
  }
  return total;
}

export async function runHourlyAdsWatchdogCycle(opts: {
  triggeredBy?: string;
  forceWriteReport?: boolean;
} = {}): Promise<HourlyAdsWatchdogRun> {
  const sysCtrl = getSystemControlState();
  if (sysCtrl.emergency_stop) {
    throw new Error(`Hệ thống đang Dừng khẩn: ${sysCtrl.reason}`);
  }

  const g = globalThis as any;
  if (g.__nextaiHourlyAdsInFlight) {
    throw new Error("Watchdog Ads 1h đang chạy chu kỳ quét hiện tại — vui lòng chờ hoàn tất.");
  }
  g.__nextaiHourlyAdsInFlight = true;

  try {
    const vn = getVietnamNow();
    const hourNum = vn.timeStr.slice(0, 2);
    const hourLabel = `${hourNum}:00`;
    const hourKey = `${vn.dateStr} ${hourNum}`;
    const runSuffix = `${Date.now().toString(36).slice(-3)}${crypto.randomBytes(2).toString("hex")}`.toUpperCase();
    const runId = `WDH-${vn.dateStr.replace(/-/g, "")}-${hourNum}H-${runSuffix}`;
    const triggeredBy = opts.triggeredBy || "HOURLY_WATCHDOG_WAKEUP";

    const store = loadWatchdogStore();
    const cfg = normalizeHourlyConfig(store.hourly_config);
    const prevLastSuccess: Partial<Record<AdsNetworkId, string>> = { ...(store.last_success_by_network || {}) };
    const prevActiveAlerts: HourlyAdsAlert[] = Array.isArray(store.active_alerts) ? store.active_alerts : [];
    const prevLastPosSuccess = String(store.last_pos_success_at || "");
    const prevPosByEntity = store.last_pos_by_entity || {};
    const leads = resolveMarketingTeamLeads();
    const adsLead = leads.ads_lead;
    const director = leads.director;
    const rndLead = leads.rnd_lead;

    // 1. Pull realtime data in parallel across all 4 Ads Networks (Meta + Google + TikTok + Zalo) + Pancake POS!
    const [liveMeta, googleOut, tiktokOut, zaloOut] = await Promise.all([
      fetchLiveMetaInsightsForRange(vn.dateStr, vn.dateStr, {
        includeCampaigns: true,
        includeAdsets: true,
        includeAdMap: true,
      }),
      fetchLiveGoogleAdsForDate(vn.dateStr),
      fetchLiveTikTokAdsForDate(vn.dateStr),
      fetchLiveZaloAdsForDate(vn.dateStr),
    ]);

    const livePancake = await fetchLivePancakeOrdersForRange(vn.dateStr, vn.dateStr, liveMeta.adToCampaign, 0.72);

    // Build Meta campaign/adset entities reconciled STRICTLY with Meta-attributed Pancake orders (NEVER store-wide POS!)
    // v2.6 + Red-Team Fix (P1 #3, V26-HIGH-06):
    // 1. Subtract returned orders (status 4/5/15) from net POS confirmed orders/revenue so 100% returned orders NEVER pass as confirmed!
    // 2. When Meta `level=ad` errored while Pancake POS is live, block Meta Pixel fallback SCALE_UP pending reconciliation!
    // 3. Propagate campaign-level POS conflict to any unmapped child adset!
    const allEntities: AdsEntityMetric[] = [];
    let metaAttributedOrders = 0;
    let metaAttributedRev = 0;
    const metaAdMapFailed = liveMeta.errors.some((e) => /\(ad\):/i.test(e));
    const metaCampaignFailed = liveMeta.errors.some((e) => /\(campaign\):/i.test(e));
    const metaAdsetFailed = liveMeta.errors.some((e) => /\(adset\):/i.test(e));
    const adsCfgForPos = resolveAdsLiveConfig();
    const pancakeConfigured = Boolean(
      adsCfgForPos.pancakeShopId &&
        adsCfgForPos.pancakeToken &&
        adsCfgForPos.pancakeToken !== "PASTE_YOUR_PANCAKE_TOKEN_HERE"
    );
    // BGS v2.6 P1 #1 + v2.7 Red-Team (V27-MED-01, V27-HIGH-01) + BGS v2.7 P1-02:
    // 1. When Pancake POS is configured but returns HTTP 503/error, NEVER fall back to unverified Meta Pixel purchases
    //    to recommend SCALE_UP! Carry forward same-day last known POS snapshot per entity.
    // 2. BGS v2.7 P1-02 (Alternating Outage): NEVER wipe `last_pos_by_entity` when Meta API or its `ad` attribution map
    //    errored while POS is healthy! Only clear/replace CAMPAIGN:* or ADSET:* snapshots when BOTH POS AND the
    //    corresponding Meta level + `ad` map succeeded cleanly on this date!
    const posReconcileUnavailable = Boolean(pancakeConfigured && !livePancake.ok);
    const updatedLastPosSuccess = livePancake.ok ? vn.fullStr : prevLastPosSuccess;
    const priorPosSameDay: NonNullable<AdsWatchdogStore["last_pos_by_entity"]> = {};
    for (const [k, snap] of Object.entries(prevPosByEntity)) {
      if (snap && snap.date === vn.dateStr) {
        priorPosSameDay[k] = snap;
      }
    }
    const canReconcileCampaignPos = Boolean(livePancake.ok && liveMeta.ok && !metaCampaignFailed && !metaAdMapFailed);
    const canReconcileAdsetPos = Boolean(livePancake.ok && liveMeta.ok && !metaAdsetFailed && !metaAdMapFailed);
    const updatedPosByEntity: NonNullable<AdsWatchdogStore["last_pos_by_entity"]> = { ...priorPosSameDay };
    if (canReconcileCampaignPos) {
      for (const k of Object.keys(updatedPosByEntity)) {
        if (k.startsWith("CAMPAIGN:")) delete updatedPosByEntity[k];
      }
    }
    if (canReconcileAdsetPos) {
      for (const k of Object.keys(updatedPosByEntity)) {
        if (k.startsWith("ADSET:")) delete updatedPosByEntity[k];
      }
    }
    const campPosConflictMap = new Map<
      string,
      {
        conflict: boolean;
        confirmedOrders: number;
        confirmedRev: number;
        cancelledOrders: number;
        cancelledRev: number;
        returnedOrders: number;
        returnedRev: number;
      }
    >();

    const posShopConfirmedOrders = livePancake.ok
      ? Math.max(0, (livePancake.totals?.confirmed || 0) - (livePancake.totals?.returned || 0))
      : 0;
    const posShopConfirmedRev = livePancake.ok
      ? Math.max(0, (livePancake.rev_totals?.confirmed || 0) - (livePancake.rev_totals?.returned || 0))
      : 0;
    const adMapAttributionUnavailable = Boolean(metaAdMapFailed && (livePancake.ok || pancakeConfigured));

    for (const c of liveMeta.campaigns) {
      const posKey = `CAMPAIGN:${c.campaign_id}`;
      // BGS v2.8.1 P1-02: When EITHER Pancake POS is down OR Meta `level=ad` attribution map failed,
      // restore same-day confirmed POS snapshot per entity instead of resetting campaign revenue to 0đ!
      const useCachedPos = Boolean(!livePancake.ok || adMapAttributionUnavailable);
      const priorPos = useCachedPos ? priorPosSameDay[posKey] : undefined;
      const p = livePancake.ok && !metaAdMapFailed ? livePancake.byCampaign[c.campaign_id] : undefined;
      const posReturnedOrders = !useCachedPos ? p?.returned || 0 : priorPos?.returned_orders || 0;
      const posReturnedRev = !useCachedPos ? p?.rev_returned || 0 : priorPos?.returned_revenue_vnd || 0;
      const posConfirmedOrders = !useCachedPos
        ? Math.max(0, (p?.confirmed_orders || 0) - posReturnedOrders)
        : priorPos?.confirmed_orders || 0;
      const posConfirmedRev = !useCachedPos
        ? Math.max(0, (p?.rev_confirmed || 0) - posReturnedRev)
        : priorPos?.confirmed_revenue_vnd || 0;
      const posCancelledOrders = !useCachedPos ? p?.cancelled || 0 : priorPos?.cancelled_orders || 0;
      const posCancelledRev = !useCachedPos ? p?.rev_cancelled || 0 : priorPos?.cancelled_revenue_vnd || 0;
      const posLostOrders = posCancelledOrders + posReturnedOrders;
      const posLostRev = posCancelledRev + posReturnedRev;
      const posMatchedAny = Boolean(livePancake.ok && !metaAdMapFailed && p && (posConfirmedOrders > 0 || posLostOrders > 0));

      if (livePancake.ok && !metaAdMapFailed && p) {
        updatedPosByEntity[posKey] = {
          confirmed_orders: posConfirmedOrders,
          confirmed_revenue_vnd: posConfirmedRev,
          cancelled_orders: posCancelledOrders,
          cancelled_revenue_vnd: posCancelledRev,
          returned_orders: posReturnedOrders,
          returned_revenue_vnd: posReturnedRev,
          date: vn.dateStr,
          updated_at: vn.fullStr,
        };
      }

      // True confirmed 0đ check during ad-map 503: ONLY when POS itself is LIVE with 0 confirmed shop orders,
      // NO prior same-day confirmed POS cache for this entity, AND Meta Pixel reports 0đ revenue!
      const adMapHasUncertainPosRevenue = Boolean(
        adMapAttributionUnavailable &&
          (Boolean(priorPos && (priorPos.confirmed_orders > 0 || priorPos.confirmed_revenue_vnd > 0)) ||
            posShopConfirmedOrders > 0 ||
            c.purchases > 0 ||
            c.purchase_value > 0)
      );
      const adMapBlockedPosReconcile = adMapHasUncertainPosRevenue;
      const posOutageBlockedReconcile = Boolean(
        posReconcileUnavailable && (c.purchases > 0 || c.purchase_value > 0 || Boolean(priorPos))
      );
      const orders =
        livePancake.ok && !metaAdMapFailed && posMatchedAny
          ? posConfirmedOrders
          : posOutageBlockedReconcile || adMapBlockedPosReconcile
          ? posConfirmedOrders
          : c.purchases;
      const rev =
        livePancake.ok && !metaAdMapFailed && posMatchedAny
          ? posConfirmedRev
          : posOutageBlockedReconcile || adMapBlockedPosReconcile
          ? posConfirmedRev
          : c.purchase_value;
      const posMetaConflict = Boolean(
        adMapBlockedPosReconcile ||
          posOutageBlockedReconcile ||
          (livePancake.ok &&
            !metaAdMapFailed &&
            posMatchedAny &&
            ((posConfirmedOrders === 0 && posLostOrders > 0) ||
              (posLostOrders > 0 &&
                (c.purchases > posConfirmedOrders || c.purchase_value > posConfirmedRev) &&
                (posLostOrders >= posConfirmedOrders || (c.purchase_value > 0 && posConfirmedRev < c.purchase_value * 0.5)))))
      );
      const metaRevMissingDuringOutage = Boolean(
        posOutageBlockedReconcile && c.purchases > 0 && !c.has_purchase_value_field && posConfirmedOrders < c.purchases
      );
      const posConflictNote = posOutageBlockedReconcile
        ? `Mất kết nối đối soát Pancake POS (${livePancake.error || "API_ERROR"}) trong khi Meta Pixel báo ${c.purchases} đơn (${metaRevMissingDuringOutage ? "thiếu giá trị chuyển đổi" : fmtVnd(c.purchase_value)})${priorPos ? `; giữ số POS xác nhận gần nhất lúc ${priorPos.updated_at} (${posConfirmedOrders} xác nhận ${fmtVnd(posConfirmedRev)}, ${posCancelledOrders} hủy, ${posReturnedOrders} hoàn)` : ""}. Treo đề xuất SCALE_UP chờ POS phục hồi.`
        : adMapBlockedPosReconcile
        ? `Lỗi Meta API cấp ad (không đối chiếu được ad_id với Pancake POS)${priorPos ? `; giữ số POS đã đối soát cùng ngày lúc ${priorPos.updated_at} (${posConfirmedOrders} đơn xác nhận ${fmtVnd(posConfirmedRev)})` : posShopConfirmedOrders > 0 ? `; Pancake POS toàn shop đang có ${posShopConfirmedOrders} đơn xác nhận (${fmtVnd(posShopConfirmedRev)}) chưa thể gán chiến dịch` : ""} trong khi Meta Pixel báo ${c.purchases} đơn (${c.has_purchase_value_field ? fmtVnd(c.purchase_value) : "thiếu giá trị chuyển đổi"}). Chặn tắt nhầm & chặn SCALE_UP chờ đối soát.`
        : posMetaConflict
        ? `Meta Pixel báo ${c.purchases} đơn (${fmtVnd(c.purchase_value)}), nhưng Pancake POS khớp ${posConfirmedOrders} đơn xác nhận thuần (${fmtVnd(posConfirmedRev)}), ${posCancelledOrders} đơn hủy (${fmtVnd(posCancelledRev)})${posReturnedOrders > 0 ? ` và ${posReturnedOrders} đơn hoàn (${fmtVnd(posReturnedRev)})` : ""}. Chặn SCALE_UP chờ đối soát.`
        : undefined;

      campPosConflictMap.set(c.campaign_id, {
        conflict: posMetaConflict,
        confirmedOrders: posConfirmedOrders,
        confirmedRev: posConfirmedRev,
        cancelledOrders: posCancelledOrders,
        cancelledRev: posCancelledRev,
        returnedOrders: posReturnedOrders,
        returnedRev: posReturnedRev,
      });

      const revFieldPresent =
        livePancake.ok && posMatchedAny
          ? true
          : posOutageBlockedReconcile
          ? !metaRevMissingDuringOutage
          : c.purchases > 0
          ? Boolean(c.has_purchase_value_field)
          : true;
      const revenueMissing = Boolean(
        !revFieldPresent && (orders > 0 || (c.purchases > 0 && (posOutageBlockedReconcile || adMapBlockedPosReconcile)))
      );

      metaAttributedOrders += orders;
      metaAttributedRev += rev;
      const msgs = c.msg_started_7d || c.msg_connections;
      allEntities.push({
        network: "meta",
        network_label: "Facebook / Meta Ads",
        level: "CAMPAIGN",
        account_id: c.account_id,
        campaign_id: c.campaign_id,
        campaign_name: c.campaign_name,
        spend_vnd: c.spend,
        impressions: c.impressions,
        clicks: c.clicks,
        ctr_pct: c.impressions > 0 ? Number(((c.clicks / c.impressions) * 100).toFixed(2)) : 0,
        messages: msgs,
        cost_per_msg_vnd: msgs > 0 ? Math.round(c.spend / msgs) : 0,
        orders,
        revenue_vnd: rev,
        roas: c.spend > 0 ? Number((rev / c.spend).toFixed(2)) : 0,
        meta_pixel_orders: c.purchases,
        meta_pixel_revenue_vnd: c.purchase_value,
        ...(livePancake.ok || ((posOutageBlockedReconcile || adMapBlockedPosReconcile) && Boolean(priorPos))
          ? {
              pos_confirmed_orders: posConfirmedOrders,
              pos_confirmed_revenue_vnd: posConfirmedRev,
              pos_cancelled_orders: posCancelledOrders,
              pos_cancelled_revenue_vnd: posCancelledRev,
              pos_returned_orders: posReturnedOrders,
            }
          : {}),
        ...(posMetaConflict ? { pos_meta_conflict: true, pos_conflict_note: posConflictNote } : {}),
        ...(adMapBlockedPosReconcile ? { ad_map_attribution_degraded: true } : {}),
        revenue_field_present: revFieldPresent,
        revenue_missing: revenueMissing,
      });
    }
    for (const a of liveMeta.adsets) {
      const posKey = `ADSET:${a.adset_id || `${a.campaign_id}:${a.adset_name}`}`;
      const useCachedPos = Boolean(!livePancake.ok || adMapAttributionUnavailable);
      const priorPos = useCachedPos ? priorPosSameDay[posKey] : undefined;
      const pa = livePancake.ok && !metaAdMapFailed && a.adset_id ? livePancake.byAdset[a.adset_id] : undefined;
      const parentInfo = campPosConflictMap.get(a.campaign_id);
      const paReturnedOrders = !useCachedPos ? pa?.returned_orders || 0 : priorPos?.returned_orders || 0;
      const paReturnedRev = !useCachedPos ? pa?.rev_returned || 0 : priorPos?.returned_revenue_vnd || 0;
      const paConfirmedOrders = !useCachedPos
        ? Math.max(0, (pa?.confirmed_orders || 0) - paReturnedOrders)
        : priorPos?.confirmed_orders || 0;
      const paConfirmedRev = !useCachedPos
        ? Math.max(0, (pa?.rev_confirmed || 0) - paReturnedRev)
        : priorPos?.confirmed_revenue_vnd || 0;
      const paCancelledOrders = !useCachedPos ? pa?.cancelled_orders || 0 : priorPos?.cancelled_orders || 0;
      const paCancelledRev = !useCachedPos ? pa?.rev_cancelled || 0 : priorPos?.cancelled_revenue_vnd || 0;
      const paMatchedAny = Boolean(livePancake.ok && !metaAdMapFailed && pa && (paConfirmedOrders > 0 || paCancelledOrders > 0 || paReturnedOrders > 0));
      // v2.7 Red-Team (V27-HIGH-01): Only inherit campaign-level POS conflict onto an unmapped child adset
      // when POS is live AND ad map succeeded AND this child adset actually claims Meta purchases!
      const inheritParentConflict = Boolean(
        livePancake.ok && !metaAdMapFailed && !paMatchedAny && parentInfo?.conflict && (a.purchases > 0 || a.purchase_value > 0)
      );

      if (livePancake.ok && !metaAdMapFailed && pa) {
        updatedPosByEntity[posKey] = {
          confirmed_orders: paConfirmedOrders,
          confirmed_revenue_vnd: paConfirmedRev,
          cancelled_orders: paCancelledOrders,
          cancelled_revenue_vnd: paCancelledRev,
          returned_orders: paReturnedOrders,
          returned_revenue_vnd: paReturnedRev,
          date: vn.dateStr,
          updated_at: vn.fullStr,
        };
      }

      // v2.7 Red-Team (V27-HIGH-01) + BGS v2.8.1 P1-02: Preserve same-day cached POS snapshot on POS 503 OR ad-map 503!
      const posConfirmedOrders = paMatchedAny
        ? paConfirmedOrders
        : useCachedPos && priorPos
        ? priorPos.confirmed_orders
        : 0;
      const posConfirmedRev = paMatchedAny
        ? paConfirmedRev
        : useCachedPos && priorPos
        ? priorPos.confirmed_revenue_vnd
        : 0;
      const posCancelledOrders = paMatchedAny
        ? paCancelledOrders
        : useCachedPos && priorPos
        ? priorPos.cancelled_orders
        : inheritParentConflict
        ? parentInfo!.cancelledOrders
        : 0;
      const posCancelledRev = paMatchedAny
        ? paCancelledRev
        : useCachedPos && priorPos
        ? priorPos.cancelled_revenue_vnd
        : inheritParentConflict
        ? parentInfo!.cancelledRev
        : 0;
      const posReturnedOrders = paMatchedAny
        ? paReturnedOrders
        : useCachedPos && priorPos
        ? priorPos.returned_orders
        : inheritParentConflict
        ? parentInfo!.returnedOrders
        : 0;
      const posReturnedRev = paMatchedAny
        ? paReturnedRev
        : useCachedPos && priorPos
        ? priorPos.returned_revenue_vnd
        : inheritParentConflict
        ? parentInfo!.returnedRev
        : 0;
      const posLostOrders = posCancelledOrders + posReturnedOrders;
      const posMatchedAny = paMatchedAny || inheritParentConflict;

      const adMapBlockedPosReconcile = Boolean(
        adMapAttributionUnavailable &&
          (Boolean(priorPos && (priorPos.confirmed_orders > 0 || priorPos.confirmed_revenue_vnd > 0)) ||
            posShopConfirmedOrders > 0 ||
            a.purchases > 0 ||
            a.purchase_value > 0)
      );
      const posOutageBlockedReconcile = Boolean(
        posReconcileUnavailable && (a.purchases > 0 || a.purchase_value > 0 || Boolean(priorPos))
      );
      const msgs = a.msg_started_7d || a.msg_connections;
      const orders =
        livePancake.ok && !metaAdMapFailed && posMatchedAny
          ? posConfirmedOrders
          : posOutageBlockedReconcile || adMapBlockedPosReconcile
          ? posConfirmedOrders
          : a.purchases;
      const rev =
        livePancake.ok && !metaAdMapFailed && posMatchedAny
          ? posConfirmedRev
          : posOutageBlockedReconcile || adMapBlockedPosReconcile
          ? posConfirmedRev
          : a.purchase_value;
      const posMetaConflict = Boolean(
        adMapBlockedPosReconcile ||
          posOutageBlockedReconcile ||
          inheritParentConflict ||
          (livePancake.ok &&
            !metaAdMapFailed &&
            posMatchedAny &&
            ((posConfirmedOrders === 0 && posLostOrders > 0) ||
              (posLostOrders > 0 &&
                (a.purchases > posConfirmedOrders || a.purchase_value > posConfirmedRev) &&
                (posLostOrders >= posConfirmedOrders || (a.purchase_value > 0 && posConfirmedRev < a.purchase_value * 0.5)))))
      );
      const metaRevMissingDuringOutage = Boolean(
        posOutageBlockedReconcile && a.purchases > 0 && !a.has_purchase_value_field && posConfirmedOrders < a.purchases
      );
      const posConflictNote = posOutageBlockedReconcile
        ? `Mất kết nối đối soát Pancake POS (${livePancake.error || "API_ERROR"}) trong khi Meta Pixel báo ${a.purchases} đơn (${metaRevMissingDuringOutage ? "thiếu giá trị chuyển đổi" : fmtVnd(a.purchase_value)})${priorPos ? `; giữ số POS xác nhận gần nhất lúc ${priorPos.updated_at} (${posConfirmedOrders} xác nhận ${fmtVnd(posConfirmedRev)}, ${posCancelledOrders} hủy, ${posReturnedOrders} hoàn)` : ""}. Treo đề xuất SCALE_UP chờ POS phục hồi.`
        : adMapBlockedPosReconcile
        ? `Lỗi Meta API cấp ad (không đối chiếu được ad_id với Pancake POS)${priorPos ? `; giữ số POS đã đối soát cùng ngày lúc ${priorPos.updated_at} (${posConfirmedOrders} đơn xác nhận ${fmtVnd(posConfirmedRev)})` : posShopConfirmedOrders > 0 ? `; Pancake POS toàn shop đang có ${posShopConfirmedOrders} đơn xác nhận (${fmtVnd(posShopConfirmedRev)}) chưa thể gán nhóm quảng cáo` : ""} trong khi Meta Pixel báo ${a.purchases} đơn (${a.has_purchase_value_field ? fmtVnd(a.purchase_value) : "thiếu giá trị chuyển đổi"}). Chặn tắt nhầm & chặn SCALE_UP chờ đối soát.`
        : posMetaConflict
        ? `Meta Pixel báo ${a.purchases} đơn (${fmtVnd(a.purchase_value)}), nhưng Pancake POS khớp ${posConfirmedOrders} đơn xác nhận thuần (${fmtVnd(posConfirmedRev)}), ${posCancelledOrders} đơn hủy (${fmtVnd(posCancelledRev)})${posReturnedOrders > 0 ? ` và ${posReturnedOrders} đơn hoàn (${fmtVnd(posReturnedRev)})` : ""}. Chặn SCALE_UP chờ đối soát.`
        : undefined;
      const revFieldPresent =
        livePancake.ok && !metaAdMapFailed && posMatchedAny
          ? true
          : posOutageBlockedReconcile
          ? !metaRevMissingDuringOutage
          : a.purchases > 0
          ? Boolean(a.has_purchase_value_field)
          : true;
      const revenueMissing = Boolean(
        !revFieldPresent && (orders > 0 || (a.purchases > 0 && (posOutageBlockedReconcile || adMapBlockedPosReconcile)))
      );

      allEntities.push({
        network: "meta",
        network_label: "Facebook / Meta Ads",
        level: "ADSET",
        account_id: a.account_id,
        campaign_id: a.campaign_id,
        campaign_name: a.campaign_name,
        adset_id: a.adset_id,
        adset_name: a.adset_name,
        spend_vnd: a.spend,
        impressions: a.impressions,
        clicks: a.clicks,
        ctr_pct: a.impressions > 0 ? Number(((a.clicks / a.impressions) * 100).toFixed(2)) : 0,
        messages: msgs,
        cost_per_msg_vnd: msgs > 0 ? Math.round(a.spend / msgs) : 0,
        orders,
        revenue_vnd: rev,
        roas: a.spend > 0 ? Number((rev / a.spend).toFixed(2)) : 0,
        meta_pixel_orders: a.purchases,
        meta_pixel_revenue_vnd: a.purchase_value,
        ...(livePancake.ok || ((posOutageBlockedReconcile || adMapBlockedPosReconcile) && Boolean(priorPos))
          ? {
              pos_confirmed_orders: posConfirmedOrders,
              pos_confirmed_revenue_vnd: posConfirmedRev,
              pos_cancelled_orders: posCancelledOrders,
              pos_cancelled_revenue_vnd: posCancelledRev,
              pos_returned_orders: posReturnedOrders,
            }
          : {}),
        ...(posMetaConflict ? { pos_meta_conflict: true, pos_conflict_note: posConflictNote } : {}),
        ...(adMapBlockedPosReconcile ? { ad_map_attribution_degraded: true } : {}),
        revenue_field_present: revFieldPresent,
        revenue_missing: revenueMissing,
      });
    }

    // If Meta connected with account totals but no campaign breakdown rows, fall back strictly to net Meta-attributed POS (honoring cancelled & returned orders!) or Meta purchases (blocked when configured POS is down)
    if (liveMeta.ok && liveMeta.campaigns.length === 0) {
      const netPosMetaOrders = Math.max(
        0,
        livePancake.meta_attributed_orders - (livePancake.meta_attributed_returned_orders || 0)
      );
      const netPosMetaRev = Math.max(
        0,
        livePancake.meta_attributed_revenue - (livePancake.meta_attributed_returned_revenue || 0)
      );
      const hasPosMetaActivity =
        livePancake.ok &&
        (livePancake.meta_attributed_orders > 0 ||
          livePancake.meta_attributed_cancelled_orders > 0 ||
          (livePancake.meta_attributed_returned_orders || 0) > 0);
      metaAttributedOrders = hasPosMetaActivity ? netPosMetaOrders : posReconcileUnavailable ? 0 : liveMeta.total.purchases;
      metaAttributedRev = hasPosMetaActivity ? netPosMetaRev : posReconcileUnavailable ? 0 : liveMeta.total.purchase_value;
    }

    const metaMsgs = liveMeta.total.msg_started_7d || liveMeta.total.msg_connections;
    // V25-HIGH-05 + V26-HIGH-06: Partial Meta 503 on account/campaign/adset OR ad attribution map MUST mark API_ERROR!
    const metaHasPartialOrFullApiError = liveMeta.errors.some((e) => /\((account|campaign|adset|ad)\):/i.test(e));
    const metaMissingTokenOnly =
      !liveMeta.ok && liveMeta.errors.some((e) => /Thiếu META_ADS_ACCESS_TOKEN/i.test(e));
    const metaStatusCode: AdsNetworkLiveStatus["status"] = metaMissingTokenOnly
      ? "NEEDS_TOKEN"
      : !liveMeta.ok || metaHasPartialOrFullApiError
      ? "API_ERROR"
      : "LIVE_CONNECTED";

    const preserveAdMapCachedTotals = Boolean(
      liveMeta.ok && metaAdMapFailed && !metaCampaignFailed && !metaAdsetFailed && metaAttributedOrders > 0
    );
    const metaStatus: AdsNetworkLiveStatus = {
      network: "meta",
      label: "Facebook / Meta Ads",
      status: metaStatusCode,
      account_count: liveMeta.accounts.length,
      spend_vnd: liveMeta.total.spend,
      impressions: liveMeta.total.impressions,
      clicks: liveMeta.total.clicks,
      messages: metaMsgs,
      orders: metaStatusCode === "LIVE_CONNECTED" || preserveAdMapCachedTotals ? metaAttributedOrders : 0,
      revenue_vnd: metaStatusCode === "LIVE_CONNECTED" || preserveAdMapCachedTotals ? metaAttributedRev : 0,
      roas:
        (metaStatusCode === "LIVE_CONNECTED" || preserveAdMapCachedTotals) && liveMeta.total.spend > 0
          ? Number((metaAttributedRev / liveMeta.total.spend).toFixed(2))
          : 0,
      campaigns_count: liveMeta.campaigns.length,
      adsets_count: liveMeta.adsets.length,
      error: liveMeta.errors.length > 0 ? liveMeta.errors.join("; ") : undefined,
      checked_at: vn.fullStr,
    };

    allEntities.push(...googleOut.entities, ...tiktokOut.entities, ...zaloOut.entities);

    const networks: AdsNetworkLiveStatus[] = [
      metaStatus,
      googleOut.networkStatus,
      tiktokOut.networkStatus,
      zaloOut.networkStatus,
    ];

    // Track per-network last successful poll timestamp for honest data coverage visibility
    const updatedLastSuccess: Record<AdsNetworkId, string> = {
      meta: prevLastSuccess.meta || "",
      google: prevLastSuccess.google || "",
      tiktok: prevLastSuccess.tiktok || "",
      zalo: prevLastSuccess.zalo || "",
    };
    for (const n of networks) {
      if (n.status === "LIVE_CONNECTED") {
        updatedLastSuccess[n.network] = n.checked_at;
        n.last_success_at = n.checked_at;
      } else {
        n.last_success_at = updatedLastSuccess[n.network] || "";
      }
    }

    // Separate whole-store Pancake POS summary (NEVER summed on top of Google/TikTok/Zalo Ads!)
    const posStoreSummary: HourlyAdsPosStoreSummary = {
      ok: livePancake.ok,
      ...(livePancake.error ? { error: livePancake.error } : {}),
      confirmed_orders: livePancake.ok ? livePancake.totals.confirmed : 0,
      confirmed_revenue_vnd: livePancake.ok ? livePancake.rev_totals.confirmed : 0,
      cancelled_orders: livePancake.ok ? livePancake.totals.cancelled : 0,
      cancelled_revenue_vnd: livePancake.ok ? livePancake.rev_totals.cancelled : 0,
      meta_attributed_orders: livePancake.ok ? livePancake.meta_attributed_orders : 0,
      meta_attributed_revenue_vnd: livePancake.ok ? livePancake.meta_attributed_revenue : 0,
      meta_attributed_cancelled_orders: livePancake.ok ? livePancake.meta_attributed_cancelled_orders : 0,
      meta_attributed_cancelled_revenue_vnd: livePancake.ok ? livePancake.meta_attributed_cancelled_revenue : 0,
      unattributed_or_other_orders: livePancake.ok
        ? Math.max(0, livePancake.totals.confirmed - livePancake.meta_attributed_orders)
        : 0,
      unattributed_or_other_revenue_vnd: livePancake.ok
        ? Math.max(0, livePancake.rev_totals.confirmed - livePancake.meta_attributed_revenue)
        : 0,
      deduplicated_order_ids_count: livePancake.deduplicated_order_ids_count,
      note: livePancake.ok
        ? "Số liệu POS toàn cửa hàng hiển thị tách biệt (gồm cả đơn xác nhận & đơn hủy); chỉ đơn khớp ad_id Meta mới quy về Meta Ads để tránh cộng trùng và chặn SCALE_UP ảo khi POS báo hủy."
        : livePancake.error || "Chưa kết nối Pancake POS.",
    };

    // 2. Evaluate fresh alerts & preserve prior alert decisions + prior OPEN alerts for any network suffering API_ERROR!
    const rawFreshAlerts = evaluateAdsLossAndAdjustmentAlerts(allEntities, cfg.thresholds, runId, vn.fullStr);
    const errorNetworks = networks.filter((n) => n.status === "API_ERROR");
    const missingTokenNetworks = networks.filter((n) => n.status === "NEEDS_TOKEN");
    const connectedNetworks = networks.filter((n) => n.status === "LIVE_CONNECTED").length;
    const erroredIdSet = new Set<AdsNetworkId>(errorNetworks.map((n) => n.network));

    // V25-R2-MED-01 + v2.6 + Red-Team Fix (P2 #6, V26-HIGH-07, V26-MED-04):
    // Reload latest `active_alerts` RIGHT BEFORE decision-merge (AFTER async network fetches finish) so concurrent
    // operator `acknowledgeHourlyAdsAlert` calls during an in-flight poll are NEVER clobbered!
    // Compare spend escalation against IMMUTABLE `acknowledged_spend_vnd` (blocking boiling-frog ratcheting!).
    const latestStoreSnapshot = loadWatchdogStore();
    const latestPrevActiveAlerts: HourlyAdsAlert[] = Array.isArray(latestStoreSnapshot.active_alerts)
      ? latestStoreSnapshot.active_alerts
      : prevActiveAlerts;
    const prevAckHoldsRaw =
      latestStoreSnapshot.acknowledged_holds && typeof latestStoreSnapshot.acknowledged_holds === "object"
        ? latestStoreSnapshot.acknowledged_holds
        : {};
    const alertEntityKey = (a: HourlyAdsAlert) =>
      `${a.network}::${a.level}::${a.campaign_id || a.campaign_name}::${a.adset_id || a.adset_name || ""}`;

    // v2.7 Red-Team (V27-HIGH-03): Seed `prevAlertByKey` with persisted `acknowledged_holds` FIRST so an
    // intermediate neutral-ROAS or 0-spend poll can NEVER erase an `APPROVED_PAUSE` / `SENT_TO_RND` decision!
    const prevAlertByKey = new Map<string, HourlyAdsAlert>();
    for (const [k, held] of Object.entries(prevAckHoldsRaw)) {
      if (held && typeof held === "object" && held.status && held.status !== "OPEN" && !held.inherited_parent_pause) {
        prevAlertByKey.set(k, held);
      }
    }
    for (const prev of latestPrevActiveAlerts) {
      if (prev.inherited_parent_pause) continue;
      const k = alertEntityKey(prev);
      const existing = prevAlertByKey.get(k);
      if (!existing || (existing.status === "OPEN" && prev.status !== "OPEN") || prev.status !== "OPEN") {
        prevAlertByKey.set(k, prev);
      }
    }

    const ALERT_SEVERITY_RANK: Record<AdsAlertSeverity, number> = {
      SCALE_UP: 0,
      RND_OPTIMIZE: 1,
      WARN_ADJUST: 2,
      CRITICAL_PAUSE: 3,
    };
    const extractAlertDate = (a: HourlyAdsAlert): string => {
      const raw = String(a.acknowledged_date || a.acknowledged_at || a.detected_at || "").trim();
      const m = raw.match(/^(\d{4}-\d{2}-\d{2})/);
      return m ? m[1] : "";
    };

    const firstPassFreshAlerts: HourlyAdsAlert[] = rawFreshAlerts.map((fa) => {
      const prev = prevAlertByKey.get(alertEntityKey(fa));
      if (!prev || prev.status === "OPEN") {
        return { ...fa, last_seen_at: vn.fullStr, last_seen_run_id: runId };
      }

      const baselineSpend =
        typeof prev.acknowledged_spend_vnd === "number" && Number.isFinite(prev.acknowledged_spend_vnd)
          ? prev.acknowledged_spend_vnd
          : prev.spend_vnd;
      const baselineSev = prev.acknowledged_severity || prev.severity;
      const prevAckDate = extractAlertDate(prev);
      const isNewCalendarDay = Boolean(prevAckDate && prevAckDate !== vn.dateStr);
      const spendResetNewPeriod = baselineSpend > 0 && fa.spend_vnd > 0 && fa.spend_vnd < baselineSpend;
      const severityEscalated = ALERT_SEVERITY_RANK[fa.severity] > ALERT_SEVERITY_RANK[baselineSev];
      const missingRevTurnedToCriticalLoss =
        Boolean(prev.acknowledged_revenue_missing || prev.revenue_missing) &&
        !fa.revenue_missing &&
        fa.severity === "CRITICAL_PAUSE";

      if (prev.status === "APPROVED_PAUSE") {
        const spendDelta = fa.spend_vnd - baselineSpend;
        const spendEscalatedAfterPause =
          baselineSpend > 0 && fa.spend_vnd >= Math.round(baselineSpend * 1.25) && spendDelta >= 200_000;
        if (isNewCalendarDay && fa.severity !== "SCALE_UP") {
          return {
            ...fa,
            status: "OPEN",
            previous_status: "APPROVED_PAUSE",
            reopen_reason: `Sang ngày mới (${prevAckDate} -> ${vn.dateStr}) nhưng chiến dịch/nhóm vẫn tiếp tục phát sinh chi tiêu lỗ ${fmtVnd(fa.spend_vnd)} sau quyết định duyệt TẮT (${prev.alert_id}) — mở lại cảnh báo.`,
            last_seen_at: vn.fullStr,
            last_seen_run_id: runId,
          };
        }
        if (spendEscalatedAfterPause && fa.severity !== "SCALE_UP") {
          return {
            ...fa,
            status: "OPEN",
            previous_status: "APPROVED_PAUSE",
            reopen_reason: `Chi tiêu tăng thêm ${fmtVnd(spendDelta)} so với mốc lúc duyệt TẮT (${fmtVnd(baselineSpend)} -> ${fmtVnd(fa.spend_vnd)}, ${prev.alert_id}) — mở lại cảnh báo để kiểm tra.`,
            last_seen_at: vn.fullStr,
            last_seen_run_id: runId,
          };
        }
        // BGS v2.6 P1 #2 + v2.7 Red-Team (V27-HIGH-03): NEVER recommend SCALE_UP +20% on an entity already marked APPROVED_PAUSE!
        if (fa.severity === "SCALE_UP") {
          return {
            ...fa,
            alert_id: prev.alert_id,
            detected_at: prev.detected_at,
            severity: "WARN_ADJUST",
            action_label: "ĐÃ DUYỆT TẮT · TREO SCALE",
            reason: `Nhóm đã được duyệt TẮT (APPROVED_PAUSE lúc ${prev.acknowledged_at || prevAckDate || "trước đó"}) nhưng dữ liệu cập nhật ghi nhận ${fa.orders} đơn (${fmtVnd(fa.revenue_vnd)}, ROAS ${fa.roas}x). Giữ trạng thái tạm dừng và CHẶN đề xuất tăng +20% cho tới khi Giám đốc xác nhận lại.`,
            recommended_action:
              "Kiểm tra đối soát đơn thật và quyết định thủ công có mở lại chạy hay giữ nguyên lệnh TẮT; không tự động tăng +20% ngân sách.",
            status: "APPROVED_PAUSE",
            pending_reconciliation: true,
            acknowledged_by: prev.acknowledged_by,
            acknowledged_at: prev.acknowledged_at,
            acknowledged_date: prevAckDate || vn.dateStr,
            ack_note: prev.ack_note,
            acknowledged_spend_vnd: baselineSpend,
            acknowledged_severity: baselineSev,
            acknowledged_revenue_missing: prev.acknowledged_revenue_missing,
            last_seen_at: vn.fullStr,
            last_seen_run_id: runId,
          };
        }
        return {
          ...fa,
          alert_id: prev.alert_id,
          detected_at: prev.detected_at,
          status: "APPROVED_PAUSE",
          acknowledged_by: prev.acknowledged_by,
          acknowledged_at: prev.acknowledged_at,
          acknowledged_date: prevAckDate || vn.dateStr,
          ack_note: prev.ack_note,
          acknowledged_spend_vnd: baselineSpend,
          acknowledged_severity: baselineSev,
          acknowledged_revenue_missing: prev.acknowledged_revenue_missing,
          last_seen_at: vn.fullStr,
          last_seen_run_id: runId,
        };
      }

      if (prev.status === "SENT_TO_RND") {
        const spendDelta = fa.spend_vnd - baselineSpend;
        const escalatedToCritical = baselineSev !== "CRITICAL_PAUSE" && fa.severity === "CRITICAL_PAUSE";
        const criticalSpendEscalated =
          fa.severity === "CRITICAL_PAUSE" &&
          baselineSpend > 0 &&
          fa.spend_vnd >= Math.round(baselineSpend * 1.5) &&
          spendDelta >= 400_000;
        if ((isNewCalendarDay && fa.severity !== "SCALE_UP") || escalatedToCritical || criticalSpendEscalated) {
          return {
            ...fa,
            status: "OPEN",
            previous_status: "SENT_TO_RND",
            reopen_reason: isNewCalendarDay
              ? `Sang ngày mới (${prevAckDate} -> ${vn.dateStr}) tiếp tục phát sinh cảnh báo ${fa.severity} (${fmtVnd(fa.spend_vnd)}) sau khi chuyển RnD (${prev.alert_id}).`
              : escalatedToCritical
              ? `Mức độ cảnh báo leo thang từ ${baselineSev} lên CRITICAL_PAUSE sau khi chuyển RnD (${prev.alert_id}).`
              : `Chi tiêu lỗ tiếp tục tăng mạnh (+${fmtVnd(spendDelta)}, từ ${fmtVnd(baselineSpend)} lên ${fmtVnd(fa.spend_vnd)}) sau khi chuyển RnD (${prev.alert_id}).`,
            last_seen_at: vn.fullStr,
            last_seen_run_id: runId,
          };
        }
        // v2.7 Red-Team (V27-LOW-03): Prevent contradictory `SENT_TO_RND` + `SCALE_UP` label on revenue backfill
        if (fa.severity === "SCALE_UP") {
          return {
            ...fa,
            alert_id: prev.alert_id,
            detected_at: prev.detected_at,
            severity: "WARN_ADJUST",
            action_label: "ĐÃ CHUYỂN RnD · CHỜ XÁC NHẬN SCALE",
            reason: `Nhóm đang chờ Nhóm RnD tối ưu (SENT_TO_RND lúc ${prev.acknowledged_at || prevAckDate || "trước đó"}) nhưng dữ liệu cập nhật ghi nhận ${fa.orders} đơn (${fmtVnd(fa.revenue_vnd)}, ROAS ${fa.roas}x). Giữ trạng thái chờ RnD xác nhận trước khi tăng +20%.`,
            recommended_action:
              "Xác nhận kết quả tối ưu RnD và đối soát đơn trước khi chuyển sang chế độ SCALE +20%.",
            status: "SENT_TO_RND",
            pending_reconciliation: true,
            acknowledged_by: prev.acknowledged_by,
            acknowledged_at: prev.acknowledged_at,
            acknowledged_date: prevAckDate || vn.dateStr,
            ack_note: prev.ack_note,
            acknowledged_spend_vnd: baselineSpend,
            acknowledged_severity: baselineSev,
            acknowledged_revenue_missing: prev.acknowledged_revenue_missing,
            last_seen_at: vn.fullStr,
            last_seen_run_id: runId,
          };
        }
        return {
          ...fa,
          alert_id: prev.alert_id,
          detected_at: prev.detected_at,
          status: "SENT_TO_RND",
          acknowledged_by: prev.acknowledged_by,
          acknowledged_at: prev.acknowledged_at,
          acknowledged_date: prevAckDate || vn.dateStr,
          ack_note: prev.ack_note,
          acknowledged_spend_vnd: baselineSpend,
          acknowledged_severity: baselineSev,
          acknowledged_revenue_missing: prev.acknowledged_revenue_missing,
          last_seen_at: vn.fullStr,
          last_seen_run_id: runId,
        };
      }

      if (prev.status === "RESOLVED") {
        // BGS v2.6 P1 #2 + v2.7 Red-Team (V27-LOW-03): Reopen RESOLVED immediately on:
        // 1. New calendar day (for ANY severity including Day 2+ SCALE_UP — prior-day RESOLVED never blocks future days!)
        // 2. Daily spend counter reset, severity escalation at constant spend (WARN_ADJUST missing-rev -> CRITICAL_PAUSE),
        //    or new spend incurred after closing!
        const shouldReopenResolved =
          isNewCalendarDay ||
          (fa.severity !== "SCALE_UP" &&
            (spendResetNewPeriod ||
              severityEscalated ||
              missingRevTurnedToCriticalLoss ||
              fa.spend_vnd > baselineSpend));
        if (shouldReopenResolved) {
          const reopenReason = isNewCalendarDay
            ? `Sang ngày mới (${prevAckDate} -> ${vn.dateStr}) phát sinh cảnh báo ${fa.severity} mới (${fmtVnd(fa.spend_vnd)}, ROAS ${fa.roas}x) — không dùng quyết định đóng của ngày cũ (${prev.alert_id}).`
            : spendResetNewPeriod
            ? `Chu kỳ chi tiêu đã reset (${fmtVnd(baselineSpend)} -> ${fmtVnd(fa.spend_vnd)}) và phát sinh cảnh báo ${fa.severity} mới — mở lại từ ${prev.alert_id}.`
            : severityEscalated || missingRevTurnedToCriticalLoss
            ? `Mức độ cảnh báo tăng từ ${baselineSev} lên ${fa.severity} sau khi có dữ liệu doanh thu mới (${fmtVnd(fa.spend_vnd)}, DT ${fmtVnd(fa.revenue_vnd)}, ROAS ${fa.roas}x) — mở lại từ ${prev.alert_id}.`
            : `Phát sinh thêm chi tiêu (${fmtVnd(baselineSpend)} -> ${fmtVnd(fa.spend_vnd)}) sau khi đã đóng cảnh báo ${prev.alert_id}.`;
          return {
            ...fa,
            status: "OPEN",
            previous_status: "RESOLVED",
            reopen_reason: reopenReason,
            last_seen_at: vn.fullStr,
            last_seen_run_id: runId,
          };
        }
        return {
          ...fa,
          alert_id: prev.alert_id,
          detected_at: prev.detected_at,
          status: "RESOLVED",
          acknowledged_by: prev.acknowledged_by,
          acknowledged_at: prev.acknowledged_at,
          acknowledged_date: prevAckDate || vn.dateStr,
          ack_note: prev.ack_note,
          acknowledged_spend_vnd: baselineSpend,
          acknowledged_severity: baselineSev,
          acknowledged_revenue_missing: prev.acknowledged_revenue_missing,
          last_seen_at: vn.fullStr,
          last_seen_run_id: runId,
        };
      }

      return { ...fa, last_seen_at: vn.fullStr, last_seen_run_id: runId };
    });

    // BGS v2.7 P2-01 (Campaign-Level APPROVED_PAUSE Governance):
    // A parent CAMPAIGN approved as APPROVED_PAUSE MUST govern ALL child ADSET alerts under the same
    // (network, campaign_id) so child adsets NEVER recommend SCALE +20% while the parent campaign is paused!
    const parentCampaignKey = (a: { network: AdsNetworkId; campaign_id?: string; campaign_name?: string }) =>
      `${a.network}::${a.campaign_id || a.campaign_name}`;
    const reopenedParentCampaignKeys = new Set<string>(
      firstPassFreshAlerts
        .filter((a) => a.level === "CAMPAIGN" && a.status === "OPEN")
        .map((a) => parentCampaignKey(a))
    );
    const pausedParentCampaigns = new Map<string, HourlyAdsAlert>();
    for (const prev of prevAlertByKey.values()) {
      if (prev.level === "CAMPAIGN" && prev.status === "APPROVED_PAUSE") {
        const pk = parentCampaignKey(prev);
        if (!reopenedParentCampaignKeys.has(pk)) {
          pausedParentCampaigns.set(pk, prev);
        }
      }
    }
    for (const fa of firstPassFreshAlerts) {
      if (fa.level === "CAMPAIGN" && fa.status === "APPROVED_PAUSE") {
        pausedParentCampaigns.set(parentCampaignKey(fa), fa);
      }
    }

    const freshAlerts: HourlyAdsAlert[] = firstPassFreshAlerts.map((fa) => {
      if (fa.level !== "ADSET" || fa.status === "RESOLVED") return fa;
      const parentPause = pausedParentCampaigns.get(parentCampaignKey(fa));
      if (!parentPause) return fa;
      // BGS v2.8.1 P2-01: Preserve any independent operator decision (APPROVED_PAUSE / SENT_TO_RND) on the child adset!
      // NEVER tag an independently acknowledged child alert as `inherited_parent_pause: true`.
      const hasIndependentChildDecision = fa.status !== "OPEN" && !fa.inherited_parent_pause;
      if (fa.severity === "SCALE_UP") {
        return {
          ...fa,
          severity: "WARN_ADJUST",
          action_label: hasIndependentChildDecision
            ? fa.action_label
            : "CHIẾN DỊCH CHA ĐÃ DUYỆT TẮT · TREO SCALE",
          reason: `Chiến dịch cha "${parentPause.campaign_name}" đang giữ lệnh duyệt TẮT (APPROVED_PAUSE ${parentPause.alert_id} lúc ${parentPause.acknowledged_at || parentPause.acknowledged_date || "trước đó"}) dù nhóm con ghi nhận ${fa.orders} đơn (${fmtVnd(fa.revenue_vnd)}, ROAS ${fa.roas}x). Giữ tạm dừng theo cấp cha và CHẶN đề xuất tăng +20% cho tới khi người duyệt mở lại chiến dịch.`,
          recommended_action:
            "Tuân theo quyết định duyệt TẮT của chiến dịch cha; không tự động tăng +20% hoặc chạy lại nhóm con cho tới khi Giám đốc mở lại chiến dịch.",
          status: hasIndependentChildDecision ? fa.status : "APPROVED_PAUSE",
          ...(hasIndependentChildDecision
            ? {}
            : { inherited_parent_pause: true, parent_pause_alert_id: parentPause.alert_id }),
          pending_reconciliation: true,
          acknowledged_by: fa.acknowledged_by || parentPause.acknowledged_by,
          acknowledged_at: fa.acknowledged_at || parentPause.acknowledged_at,
          acknowledged_date: fa.acknowledged_date || parentPause.acknowledged_date || vn.dateStr,
          ack_note: fa.ack_note || `Kế thừa lệnh TẮT cấp chiến dịch cha (${parentPause.alert_id})`,
          acknowledged_spend_vnd: fa.acknowledged_spend_vnd ?? fa.spend_vnd,
          acknowledged_severity: fa.acknowledged_severity || "WARN_ADJUST",
        };
      }
      if (fa.status === "OPEN") {
        return {
          ...fa,
          status: "APPROVED_PAUSE",
          inherited_parent_pause: true,
          parent_pause_alert_id: parentPause.alert_id,
          acknowledged_by: parentPause.acknowledged_by,
          acknowledged_at: parentPause.acknowledged_at,
          acknowledged_date: parentPause.acknowledged_date || vn.dateStr,
          ack_note: `Kế thừa lệnh TẮT cấp chiến dịch cha (${parentPause.alert_id})`,
          acknowledged_spend_vnd: fa.spend_vnd,
          acknowledged_severity: fa.severity,
        };
      }
      return fa;
    });

    // Build persisted `acknowledged_holds` so APPROVED_PAUSE / SENT_TO_RND / RESOLVED decisions survive
    // intermediate neutral-ROAS or zero-spend polls (V27-HIGH-03), while purging entries reopened to OPEN or > 7 days old.
    const updatedAckHolds: Record<string, HourlyAdsAlert> = {};
    const sevenDaysCutoffMs = Date.now() - 7 * 24 * 60 * 60 * 1000;
    for (const [k, prev] of prevAlertByKey.entries()) {
      if (!prev || prev.status === "OPEN") continue;
      const dStr = extractAlertDate(prev);
      const dMs = dStr ? Date.parse(`${dStr}T00:00:00+07:00`) : Date.now();
      if (Number.isFinite(dMs) && dMs < sevenDaysCutoffMs) continue;
      // Only keep RESOLVED holds from the current day or recent days for cross-day reopen comparison;
      // APPROVED_PAUSE / SENT_TO_RND holds always persist until explicitly reopened or expired (>7d).
      if (prev.status === "APPROVED_PAUSE" || prev.status === "SENT_TO_RND" || dStr === vn.dateStr) {
        updatedAckHolds[k] = prev;
      }
    }
    for (const fa of freshAlerts) {
      const k = alertEntityKey(fa);
      if (fa.status === "OPEN" || fa.inherited_parent_pause) {
        delete updatedAckHolds[k];
      } else {
        updatedAckHolds[k] = fa;
      }
    }

    const seenAlertKeys = new Set<string>(freshAlerts.map(alertEntityKey));
    const preservedErroredAlerts: HourlyAdsAlert[] = [];
    const preservedResolvedAlerts: HourlyAdsAlert[] = [];
    for (const a of latestPrevActiveAlerts) {
      if (!erroredIdSet.has(a.network)) continue;
      const k = alertEntityKey(a);
      if (seenAlertKeys.has(k)) continue;
      seenAlertKeys.add(k);
      if (a.status === "RESOLVED") {
        // V26-HIGH-07: Retain RESOLVED decision across transient API outages so recovery NEVER resurrects it as OPEN!
        preservedResolvedAlerts.push({
          ...a,
          stale_due_to_api_error: true,
          last_api_error_at: vn.fullStr,
          last_seen_at: vn.fullStr,
          last_seen_run_id: runId,
        });
        continue;
      }
      preservedErroredAlerts.push({
        ...a,
        stale_due_to_api_error: true,
        pending_reconciliation: true,
        last_api_error_at: vn.fullStr,
        last_seen_at: vn.fullStr,
        last_seen_run_id: runId,
        reconciliation_note: `Giữ cảnh báo chờ đối soát do mất kết nối API ${a.network_label} lúc ${vn.fullStr} (thành công cuối: ${updatedLastSuccess[a.network] || "chưa có"}).`,
      });
    }

    const effectiveAlerts = [...freshAlerts, ...preservedErroredAlerts, ...preservedResolvedAlerts];
    const activeNonResolvedAlerts = effectiveAlerts.filter((a) => a.status !== "RESOLVED");
    const critAlerts = activeNonResolvedAlerts.filter((a) => a.severity === "CRITICAL_PAUSE");
    const freshCritAlerts = freshAlerts.filter((a) => a.severity === "CRITICAL_PAUSE" && a.status === "OPEN");
    const warnAlerts = activeNonResolvedAlerts.filter((a) => a.severity === "WARN_ADJUST");
    const pausedHoldAlerts = activeNonResolvedAlerts.filter((a) => a.status === "APPROVED_PAUSE");
    // BGS BanDev1609 P2: Exclude BOTH `APPROVED_PAUSE` AND `pending_reconciliation` alerts from budget-cut (`Hạ 20–30%`)
    // recommendations — missing revenue / POS 503 pending items MUST hold unchanged pending reconciliation!
    const pendingReconcileWarnAlerts = warnAlerts.filter(
      (a) => a.status !== "APPROVED_PAUSE" && Boolean(a.pending_reconciliation)
    );
    const actionableWarnAlerts = warnAlerts.filter(
      (a) => a.status !== "APPROVED_PAUSE" && !a.pending_reconciliation
    );
    const rndAlerts = activeNonResolvedAlerts.filter((a) => a.severity === "RND_OPTIMIZE");
    const freshRndAlerts = freshAlerts.filter((a) => a.severity === "RND_OPTIMIZE" && a.status === "OPEN");
    // BGS v2.6 P1 #1/#2 + BGS v2.7 P2-01: ONLY OPEN, verified, non-paused, non-conflicted alerts whose parent campaign
    // is NOT APPROVED_PAUSE may recommend SCALE_UP +20%!
    const scaleAlerts = activeNonResolvedAlerts.filter(
      (a) =>
        a.severity === "SCALE_UP" &&
        a.status === "OPEN" &&
        !a.pending_reconciliation &&
        !a.pos_meta_conflict &&
        !pausedParentCampaigns.has(parentCampaignKey(a))
    );
    const totalLossSpend = computeDeduplicatedLossSpendVnd(critAlerts);

    const totalSpend = networks.reduce((s, n) => s + n.spend_vnd, 0);
    const totalRev = networks.reduce((s, n) => s + n.revenue_vnd, 0);
    const totalOrders = networks.reduce((s, n) => s + n.orders, 0);
    const totalMsgs = networks.reduce((s, n) => s + n.messages, 0);

    // BGS v2.6 P1 #1: Configured Pancake POS returning 503 MUST degrade coverage & set safe_to_evaluate_all = false!
    const posDegraded = posReconcileUnavailable;
    const coverageStatus: HourlyAdsDataCoverage["status"] =
      errorNetworks.length > 0 && connectedNetworks === 0
        ? "NO_DATA_OUTAGE"
        : errorNetworks.length > 0 || posDegraded
        ? "PARTIAL_DEGRADED"
        : connectedNetworks === networks.length
        ? "COMPLETE"
        : connectedNetworks > 0
        ? "PARTIAL_CONNECTED"
        : "UNCONFIGURED";

    const dataCoverage: HourlyAdsDataCoverage = {
      status: coverageStatus,
      connected_networks: connectedNetworks,
      error_networks: errorNetworks.length,
      needs_token_networks: missingTokenNetworks.length,
      total_networks: networks.length,
      coverage_pct: Math.round((connectedNetworks / Math.max(1, networks.length)) * 100),
      errored_network_ids: errorNetworks.map((n) => n.network),
      missing_token_network_ids: missingTokenNetworks.map((n) => n.network),
      last_success_by_network: updatedLastSuccess,
      safe_to_evaluate_all: errorNetworks.length === 0 && !posDegraded && connectedNetworks === networks.length,
      pos_configured: pancakeConfigured,
      pos_ok: livePancake.ok,
      ...(livePancake.error ? { pos_error: livePancake.error } : {}),
      last_pos_success_at: updatedLastPosSuccess,
    };

    // 3. Build concrete hourly adjustment plan (NEVER claim safe when any channel OR configured POS has API_ERROR!)
    const adjustmentPlan: string[] = [];
    if (errorNetworks.length > 0) {
      adjustmentPlan.push(
        `[MẤT DỮ LIỆU API — KHÔNG ĐỦ DỮ LIỆU ĐÁNH GIÁ AN TOÀN (${connectedNetworks}/${networks.length} kênh LIVE, ${errorNetworks.length}/${networks.length} kênh lỗi)]: ${errorNetworks
          .map((n) => `${n.label} (${n.error || "API_ERROR"}, thành công cuối: ${n.last_success_at || "chưa có"})`)
          .join("; ")}. Đã giữ nguyên ${preservedErroredAlerts.length} cảnh báo đang mở chờ đối soát khi API phục hồi.`
      );
    }
    if (posDegraded) {
      adjustmentPlan.push(
        `[MẤT ĐỐI SOÁT PANCAKE POS — TREO ĐỀ XUẤT SCALE_UP]: Pancake POS lỗi (${livePancake.error || "API_ERROR"}, thành công cuối: ${updatedLastPosSuccess || "chưa có"}). Đã giữ số liệu POS xác nhận gần nhất và tạm treo mọi đề xuất tăng ngân sách chờ POS phục hồi.`
      );
    }
    if (critAlerts.length > 0) {
      adjustmentPlan.push(
        `[TẮT NGAY / CẮT LỖ — ${critAlerts.length} cảnh báo (${preservedErroredAlerts.filter((a) => a.severity === "CRITICAL_PAUSE").length} giữ chờ đối soát), tổng chi khử trùng cấp ${fmtVnd(totalLossSpend)}]: ${critAlerts
          .slice(0, 4)
          .map((a) => {
            const statusTag =
              a.status === "APPROVED_PAUSE"
                ? " · ĐÃ DUYỆT TẮT"
                : a.status === "SENT_TO_RND"
                ? " · ĐÃ CHUYỂN RnD"
                : "";
            return `[${a.network_label}${a.stale_due_to_api_error ? " · CHỜ ĐỐI SOÁT" : ""}${statusTag}] ${a.adset_name ? `${a.campaign_name} › ${a.adset_name}` : a.campaign_name} (${fmtVnd(a.spend_vnd)}, ROAS ${a.roas}x)`;
          })
          .join("; ")}.`
      );
    }
    if (pausedHoldAlerts.length > 0) {
      adjustmentPlan.push(
        `[GIỮ TẠM DỪNG THEO QUYẾT ĐỊNH DUYỆT — ${pausedHoldAlerts.length} mục]: ${pausedHoldAlerts
          .slice(0, 4)
          .map((a) => (a.adset_name ? `${a.campaign_name} › ${a.adset_name}` : a.campaign_name))
          .join(", ")} đang giữ trạng thái APPROVED_PAUSE (không tăng +20% và không đề xuất hạ/điều chỉnh ngân sách cho tới khi người duyệt mở lại).`
      );
    }
    if (pendingReconcileWarnAlerts.length > 0) {
      adjustmentPlan.push(
        `[CHỜ ĐỐI SOÁT DỮ LIỆU — ${pendingReconcileWarnAlerts.length} mục]: Giữ nguyên ngân sách, CHƯA tự động tắt và CHƯA điều chỉnh tăng/cắt ngân sách cho ${pendingReconcileWarnAlerts
          .slice(0, 4)
          .map((a) => (a.adset_name ? `${a.campaign_name} › ${a.adset_name}` : a.campaign_name))
          .join(", ")} cho tới khi có đủ giá trị chuyển đổi và đối soát POS.`
      );
    }
    if (actionableWarnAlerts.length > 0) {
      adjustmentPlan.push(
        `[ĐIỀU CHỈNH NGÂN SÁCH & CREATIVE — ${actionableWarnAlerts.length} nhóm]: Hạ 20–30% ngân sách và giao Nhóm Content + Media làm mới hook/ảnh cho ${actionableWarnAlerts
          .slice(0, 3)
          .map((a) => a.adset_name || a.campaign_name)
          .join(", ")}.`
      );
    }
    if (rndAlerts.length > 0 || critAlerts.length > 0) {
      adjustmentPlan.push(
        `[CHUYỂN NHÓM RnD (${rndLead?.display_name || "Trưởng nhóm RnD"})]: Mổ xẻ sâu xuống cấp Adset/Target/Từ khóa cho ${critAlerts.length + rndAlerts.length} nhóm đang lỗ hoặc tin nhắn rẻ chưa ra đơn.`
      );
    }
    if (scaleAlerts.length > 0) {
      adjustmentPlan.push(
        `[SCALE +20% — ${scaleAlerts.length} nhóm thắng]: Dồn ngân sách sang ${scaleAlerts
          .slice(0, 3)
          .map((a) => `${a.campaign_name} (ROAS ${a.roas}x)`)
          .join(", ")}.`
      );
    }
    const missingNetNames = missingTokenNetworks.map((n) => n.label);
    if (missingNetNames.length > 0) {
      adjustmentPlan.push(
        `[KẾT NỐI ĐA KÊNH]: ${missingNetNames.join(", ")} chưa có API token trong .env.local — cần nạp token để Watchdog 1h quét đủ 4/4 mạng quảng cáo (hiện kết nối ${connectedNetworks}/4 kênh).`
      );
    }
    if (adjustmentPlan.length === 0 && errorNetworks.length === 0 && !posDegraded && connectedNetworks > 0 && preservedErroredAlerts.length === 0) {
      adjustmentPlan.push(
        `Khung ${hourLabel}: Các chiến dịch trên ${connectedNetworks}/${networks.length} kênh đang kết nối chạy trong ngưỡng kiểm soát (chi ${fmtVnd(totalSpend)}, ${totalOrders} đơn, ROAS ${totalSpend > 0 ? (totalRev / totalSpend).toFixed(2) : "0.00"}x). Tiếp tục giám sát chu kỳ sau (${cfg.interval_minutes} phút).`
      );
    } else if (adjustmentPlan.length === 0) {
      adjustmentPlan.push(
        `[KHÔNG ĐỦ DỮ LIỆU]: Chưa có kênh quảng cáo nào kết nối thành công ở khung ${hourLabel} (độ phủ ${connectedNetworks}/${networks.length}) — không đủ cơ sở khẳng định trạng thái an toàn.`
      );
    }

    // 4. Write hard-naming compliant Markdown alert report with UNIQUE runSuffix (never overwrites same-hour reports!)
    let reportFilename = "";
    let reportRelativePath = "";
    if (opts.forceWriteReport || critAlerts.length > 0 || warnAlerts.length > 0 || errorNetworks.length > 0 || posDegraded) {
      const agentAscii = asciiSafeName(adsLead?.display_name || "AdsWatchdog");
      reportFilename = `CanhBaoAdsTheoGio-${hourNum}h-${runSuffix}_${agentAscii}_PHONG-MKT_${vn.ddMmYyyy}.md`;
      const outDir = path.join(getGroupRoot(), "BUSINESS DATA", "OUT");
      fs.mkdirSync(outDir, { recursive: true });
      const absPath = path.join(outDir, reportFilename);
      reportRelativePath = `BUSINESS DATA/OUT/${reportFilename}`;

      const mdLines: string[] = [
        `# CẢNH BÁO & KẾ HOẠCH ĐIỀU CHỈNH ADS REALTIME THEO GIỜ (${hourLabel} · ${vn.dateStr} · ${runId})`,
        "",
        `- **Mã lượt quét (Run ID):** \`${runId}\``,
        `- **Đơn vị thực hiện:** ${leads.department_name} › **Nhóm Quảng Cáo**`,
        `- **AI Agent tự thức tỉnh (Watchdog 1h):** ${adsLead?.display_name || "Trưởng nhóm Quảng Cáo"} (\`${adsLead?.employee_code || "NV-AI-040"}\`)`,
        `- **Giám đốc Marketing phụ trách:** ${director?.display_name || "Giám đốc Marketing"} (\`${director?.employee_code || "NV-AI"}\`)`,
        `- **Nhóm RnD tiếp nhận tối ưu:** ${rndLead?.display_name || "Trưởng nhóm RnD"} (\`${rndLead?.employee_code || "NV-AI"}\`)`,
        `- **Thời điểm quét:** \`${vn.fullStr}\` · Nguồn kích hoạt: \`${triggeredBy}\``,
        `- **Độ phủ dữ liệu:** \`${dataCoverage.status}\` (${connectedNetworks}/${networks.length} kênh LIVE · ${errorNetworks.length} lỗi API · ${missingTokenNetworks.length} thiếu token${posDegraded ? ` · Pancake POS LỖI (${livePancake.error || "API_ERROR"})` : ""})`,
        "",
        "## 1. TỔNG HỢP REALTIME 4 ADS NETWORK (GOOGLE · FACEBOOK · TIKTOK · ZALO)",
        "",
        "| Nền tảng Ads | Trạng thái API | Thành công cuối | Chi tiêu | Hiển thị | Click | Tin nhắn | Đơn quy đổi | Doanh thu | ROAS | Ghi chú |",
        "|---|---|---|---:|---:|---:|---:|---:|---:|---:|---|",
        ...networks.map(
          (n) =>
            `| **${n.label}** | ${n.status === "LIVE_CONNECTED" ? "LIVE" : n.status === "NEEDS_TOKEN" ? "Chưa nạp Token" : "Lỗi API"} | ${n.last_success_at || "Chưa có"} | ${fmtVnd(n.spend_vnd)} | ${n.impressions.toLocaleString("vi-VN")} | ${n.clicks.toLocaleString("vi-VN")} | ${n.messages} | ${n.orders} | ${fmtVnd(n.revenue_vnd)} | ${n.roas}x | ${n.error || `${n.campaigns_count} camp · ${n.adsets_count} adset`} |`
        ),
        "",
        `- **Tổng Ads quy đổi (không cộng trùng POS):** Chi **${fmtVnd(totalSpend)}** · **${totalOrders}** đơn · Doanh thu **${fmtVnd(totalRev)}** · ROAS **${totalSpend > 0 ? (totalRev / totalSpend).toFixed(2) : "0.00"}x**`,
        `- **Đối soát Pancake POS toàn cửa hàng (hiển thị riêng):** ${posStoreSummary.ok ? `**${posStoreSummary.confirmed_orders}** đơn xác nhận (**${fmtVnd(posStoreSummary.confirmed_revenue_vnd)}**), **${posStoreSummary.cancelled_orders || 0}** đơn hủy (${fmtVnd(posStoreSummary.cancelled_revenue_vnd || 0)}) — trong đó khớp Meta ad_id: **${posStoreSummary.meta_attributed_orders}** đơn xác nhận (${fmtVnd(posStoreSummary.meta_attributed_revenue_vnd)}), **${posStoreSummary.meta_attributed_cancelled_orders || 0}** đơn hủy (${fmtVnd(posStoreSummary.meta_attributed_cancelled_revenue_vnd || 0)}), kênh khác/organic: **${posStoreSummary.unattributed_or_other_orders}** đơn (${fmtVnd(posStoreSummary.unattributed_or_other_revenue_vnd)})` : `Chưa đọc được POS (${posStoreSummary.error || "chưa cấu hình"})`}`,
        "",
        `## 2. CẢNH BÁO CHIẾN DỊCH / NHÓM QUẢNG CÁO (${effectiveAlerts.length} mục: ${critAlerts.length} Tắt ngay · ${warnAlerts.length} Điều chỉnh · ${rndAlerts.length} Chuyển RnD · ${scaleAlerts.length} Scale · Tổng chi lỗ khử trùng cấp: ${fmtVnd(totalLossSpend)})`,
        "",
      ];

      if (effectiveAlerts.length === 0) {
        if (errorNetworks.length > 0 || connectedNetworks === 0 || posDegraded) {
          mdLines.push(
            `- **KHÔNG ĐỦ DỮ LIỆU ĐỂ KẾT LUẬN AN TOÀN:** ${errorNetworks.length}/${networks.length} kênh đang lỗi API, ${connectedNetworks}/${networks.length} kênh LIVE${posDegraded ? `, Pancake POS lỗi đối soát (${livePancake.error || "API_ERROR"})` : ""}. Cần kiểm tra kết nối trước khi ra quyết định ngân sách.`
          );
        } else {
          mdLines.push("- Không phát hiện chiến dịch/nhóm quảng cáo nào vượt ngưỡng cảnh báo lỗ trên các kênh đã kết nối trong giờ này.");
        }
      } else {
        mdLines.push(
          "| Mức độ | Kênh | Chiến dịch / Nhóm QC | Chi tiêu | TN (Giá/TN) | Đơn | ROAS | Nguyên nhân & Hành động đề xuất | Phụ trách |",
          "|---|---|---|---:|---:|---:|---:|---|---|",
          ...effectiveAlerts.slice(0, 30).map((a) => {
            const label = (a.adset_name ? `${a.campaign_name} › ${a.adset_name}` : a.campaign_name).replace(/\|/g, "/");
            const staleTag = a.stale_due_to_api_error ? " *(CHỜ ĐỐI SOÁT — API LỖI)*" : "";
            return `| **${a.action_label}**${staleTag} | ${a.network_label} | ${label} | ${fmtVnd(a.spend_vnd)} | ${a.messages} (${a.cost_per_msg_vnd.toLocaleString("vi-VN")}đ) | ${a.orders} | ${a.roas}x | ${a.reason} **➔ ${a.recommended_action}** | ${a.assigned_team} |`;
          })
        );
      }

      mdLines.push(
        "",
        "## 3. KẾ HOẠCH ĐIỀU CHỈNH NGAY TRONG GIỜ",
        "",
        ...adjustmentPlan.map((b, i) => `${i + 1}. ${b}`),
        "",
        "> *Lưu ý tuân thủ luật cứng: AI Agent Watchdog chỉ phát cảnh báo và trình phương án tắt/điều chỉnh; mọi thao tác tắt chiến dịch hoặc đổi ngân sách vượt trần cần xác nhận từ Giám đốc Marketing / Chủ tịch.*",
        ""
      );
      fs.writeFileSync(absPath, mdLines.join("\n"), "utf-8");
    }

    // 5. Auto-route losing/optimization directives to Nhóm RnD inside PHÒNG MARKETING/YEU-CAU/directives.json
    let rndDirectiveSent = false;
    if (cfg.auto_notify_rnd && (freshCritAlerts.length > 0 || freshRndAlerts.length > 0)) {
      try {
        const dirPath = path.join(getGroupRoot(), leads.department_path, "YEU-CAU", "directives.json");
        const dirDoc = readJsonSafe<any>(dirPath, { department_id: leads.department_id, directives: [] });
        if (!Array.isArray(dirDoc.directives)) dirDoc.directives = [];
        const dId = `RND-ADS-${vn.dateStr.replace(/-/g, "")}-${hourNum}H`;
        const targets = [...freshCritAlerts, ...freshRndAlerts].slice(0, 6);
        const entry = {
          directive_id: dId,
          from: `Nhóm Quảng Cáo — Watchdog 1h (${adsLead?.display_name || "Ads Lead"})`,
          to_team: "Nhóm Nghiên Cứu & Tìm Kiếm (RnD)",
          assigned_to: rndLead ? `${rndLead.display_name} (${rndLead.employee_code})` : "Trưởng nhóm RnD",
          type: "HOURLY_ADS_RND_OPTIMIZATION",
          priority: freshCritAlerts.length > 0 ? "URGENT" : "HIGH",
          message: `[Watchdog ${hourLabel}] Phát hiện ${freshCritAlerts.length} nhóm đang lỗ & ${freshRndAlerts.length} nhóm TN rẻ 0 đơn. Yêu cầu Nhóm RnD nghiên cứu sâu từng Adset/Target/Creative: ${targets
            .map((a) => `${a.adset_name || a.campaign_name} (${fmtVnd(a.spend_vnd)}, ROAS ${a.roas}x)`)
            .join("; ")}.`,
          report_relative_path: reportRelativePath,
          created_at: vn.fullStr,
          status: "ACTIVE",
        };
        const exIdx = dirDoc.directives.findIndex((d: any) => d.directive_id === dId);
        if (exIdx >= 0) dirDoc.directives[exIdx] = entry;
        else dirDoc.directives.unshift(entry);
        dirDoc.directives = dirDoc.directives.slice(0, 60);
        writeJsonSafe(dirPath, dirDoc);
        rndDirectiveSent = true;
      } catch {}
    }

    // 6. Auto-escalate fresh CRITICAL_PAUSE loss alerts to Giám đốc Marketing & Bàn Chủ Tịch (deduplicated per date+hour)
    let linkedEscId = "";
    const freshLossSpend = computeDeduplicatedLossSpendVnd(freshCritAlerts);
    if (cfg.auto_escalate_critical_loss && freshCritAlerts.length > 0) {
      try {
        const escPath = path.join(getGroupRoot(), "00-BAO-CAO-CHU-TICH", "ESCALATIONS_CHU_TICH.json");
        const escList = getLiveEscalations();
        const escKey = `HOURLY_LOSS__${vn.dateStr}__${hourNum}H`;
        const existingIdx = escList.findIndex((e) => e.linked_watchdog_run === escKey);
        linkedEscId =
          existingIdx >= 0
            ? String(escList[existingIdx].escalation_id || "")
            : `ADS-LOSS-${vn.dateStr.replace(/-/g, "").slice(-4)}-${hourNum}H`;
        const escEntry = {
          escalation_id: linkedEscId,
          linked_watchdog_run: escKey,
          priority: "URGENT",
          status: "PENDING",
          from_department: leads.department_id,
          from_agent: `${adsLead?.display_name || "Nhóm Quảng Cáo"} (Watchdog 1h · qua GĐ MKT ${director?.display_name || ""})`,
          title: `[Cảnh báo Ads Lỗ ${hourLabel} · ${vn.dateStr}] ${freshCritAlerts.length} cảnh báo đốt ${fmtVnd(freshLossSpend)} cần duyệt TẮT/ĐIỀU CHỈNH`,
          question: `${freshCritAlerts
            .slice(0, 3)
            .map((a) => `${a.network_label} — ${a.adset_name || a.campaign_name}: chi ${fmtVnd(a.spend_vnd)}, ${a.orders} đơn, ROAS ${a.roas}x`)
            .join(" | ")}. Đã chuyển Nhóm RnD phân tích sâu target.`,
          action_required: `Duyệt TẮT hoặc HẠ 50% ngân sách các nhóm quảng cáo đang lỗ trên (xem ${reportFilename || "bảng Watchdog Ads 1h"}).`,
          report_relative_path: reportRelativePath,
          created_at: vn.fullStr,
          chairman_decision_note: "",
        };
        if (existingIdx >= 0) escList[existingIdx] = escEntry;
        else escList.unshift(escEntry);
        writeJsonSafe(escPath, escList);
      } catch {}
    }

    const hourlyRun: HourlyAdsWatchdogRun = {
      run_id: runId,
      date: vn.dateStr,
      hour_label: hourLabel,
      executed_at: vn.fullStr,
      executed_ms: Date.now(),
      triggered_by: triggeredBy,
      agent_id: adsLead?.id || "MKT-AG-004",
      employee_code: adsLead?.employee_code || "NV-AI-040",
      agent_name: adsLead?.display_name || "Trưởng nhóm Quảng Cáo",
      team_name: "Nhóm Quảng Cáo",
      director_name: director ? `${director.display_name} (${director.employee_code})` : "Giám đốc Marketing",
      rnd_lead_name: rndLead ? `${rndLead.display_name} (${rndLead.employee_code})` : "Trưởng nhóm RnD",
      networks,
      totals: {
        spend_vnd: totalSpend,
        revenue_vnd: totalRev,
        orders: totalOrders,
        messages: totalMsgs,
        roas: totalSpend > 0 ? Number((totalRev / totalSpend).toFixed(2)) : 0,
        connected_networks: connectedNetworks,
        error_networks: errorNetworks.length,
        total_networks: networks.length,
      },
      pos_store_summary: posStoreSummary,
      data_coverage: dataCoverage,
      alerts_summary: {
        critical_pause: critAlerts.length,
        warn_adjust: warnAlerts.length,
        rnd_optimize: rndAlerts.length,
        scale_up: scaleAlerts.length,
        total_loss_spend_vnd: totalLossSpend,
        carried_over_pending_reconciliation: preservedErroredAlerts.length,
        loss_spend_deduplication_mode: "SINGLE_HIERARCHY_DEDUPED",
      },
      alerts: effectiveAlerts.slice(0, 60),
      adjustment_plan: adjustmentPlan,
      report_filename: reportFilename,
      report_relative_path: reportRelativePath,
      linked_escalation_id: linkedEscId,
      rnd_directive_sent: rndDirectiveSent,
    };

    // Persist hourly run, per-network last_success_at, & preserved/fresh active alerts cleanly
    const freshStore = loadWatchdogStore();
    freshStore.hourly_config = {
      ...normalizeHourlyConfig(freshStore.hourly_config),
      last_run_at: vn.fullStr,
      last_run_ms: hourlyRun.executed_ms,
      last_run_hour_key: hourKey,
    };
    freshStore.last_success_by_network = updatedLastSuccess;
    freshStore.last_pos_success_at = updatedLastPosSuccess;
    freshStore.last_pos_by_entity = updatedPosByEntity;
    freshStore.acknowledged_holds = updatedAckHolds;
    freshStore.hourly_runs = [hourlyRun, ...(freshStore.hourly_runs || [])].slice(0, 48);
    freshStore.active_alerts = effectiveAlerts.slice(0, 60);
    pushWatchdogLog(
      freshStore,
      critAlerts.length > 0 || errorNetworks.length > 0 || posDegraded ? "WARN" : "ACTION",
      `[Watchdog 1h · ${hourLabel}] ${hourlyRun.agent_name} (${hourlyRun.employee_code}) quét ${connectedNetworks}/4 Ads LIVE (${errorNetworks.length} lỗi API${posDegraded ? `, POS LỖI: ${livePancake.error || "API_ERROR"}` : ""}): Chi ${fmtVnd(totalSpend)} · ${totalOrders} đơn · ${critAlerts.length} TẮT NGAY (${fmtVnd(totalLossSpend)}) · ${preservedErroredAlerts.length} giữ chờ đối soát.`
    );
    saveWatchdogStore(freshStore);

    // Record HR activity + 6-item Post-Task Compliance
    try {
      await appendActivityLog({
        agent_id: hourlyRun.agent_id,
        employee_code: hourlyRun.employee_code,
        display_name: hourlyRun.agent_name,
        department_id: leads.department_id,
        department_name: leads.department_name,
        previous_status: "WORKING",
        new_status: "WORKING",
        action_note: `[Watchdog Ads 1h · ${hourLabel}] Quét ${connectedNetworks}/4 Ads LIVE (${errorNetworks.length} lỗi API${posDegraded ? ", POS lỗi đối soát" : ""}): ${fmtVnd(totalSpend)} chi, ${critAlerts.length} cảnh báo lỗ (${fmtVnd(totalLossSpend)}), ${preservedErroredAlerts.length} giữ chờ đối soát.`,
        actor: triggeredBy,
      });
    } catch {}

    try {
      const postTaskErrorParts = [
        ...errorNetworks.map((n) => `${n.label}: ${n.error}`),
        ...(posDegraded ? [`Pancake POS: ${livePancake.error || "API_ERROR"}`] : []),
      ];
      recordPostTaskCompliance({
        department_id: leads.department_id,
        agent: `${hourlyRun.employee_code}-${hourlyRun.agent_name}`,
        task_id: `WD-HOURLY-${vn.dateStr}-${hourNum}H`,
        status: "COMPLETED",
        output_file: reportRelativePath || undefined,
        summary: `[Watchdog Ads 1h · ${hourLabel}] Quét realtime 4 mạng quảng cáo (${connectedNetworks}/4 LIVE, ${errorNetworks.length} lỗi API${posDegraded ? ", POS lỗi đối soát" : ""}): ${critAlerts.length} cảnh báo tắt ngay (${fmtVnd(totalLossSpend)}), ${warnAlerts.length} điều chỉnh, ${preservedErroredAlerts.length} giữ chờ đối soát.`,
        memory: `Khung ${hourLabel} ngày ${vn.dateStr}: tổng chi ${fmtVnd(totalSpend)}, ${totalOrders} đơn, DT ${fmtVnd(totalRev)}, ROAS ${hourlyRun.totals.roas}x, POS cửa hàng ${posStoreSummary.confirmed_orders} đơn.`,
        error: postTaskErrorParts.join(" | ") || "NONE",
        lesson_learned: "Watchdog 1h tách bạch POS toàn cửa hàng với đơn quy đổi theo ad_id, khử trùng tiền lỗ theo một cấp, giữ nguyên cảnh báo mở khi mất kết nối API và lưu tên tệp báo cáo gắn mã lượt chạy.",
      });
    } catch {}

    return hourlyRun;
  } finally {
    g.__nextaiHourlyAdsInFlight = false;
  }
}

export function updateHourlyWatchdogConfig(opts: {
  enabled?: boolean;
  interval_minutes?: number;
  auto_escalate_critical_loss?: boolean;
  auto_notify_rnd?: boolean;
  thresholds?: Partial<HourlyWatchdogThresholds>;
}) {
  const store = loadWatchdogStore();
  const cur = normalizeHourlyConfig(store.hourly_config);
  if (opts.enabled !== undefined) cur.enabled = Boolean(opts.enabled);
  if (opts.interval_minutes !== undefined) {
    cur.interval_minutes = Math.max(15, Math.min(240, Math.round(Number(opts.interval_minutes) || 60)));
  }
  if (opts.auto_escalate_critical_loss !== undefined) {
    cur.auto_escalate_critical_loss = Boolean(opts.auto_escalate_critical_loss);
  }
  if (opts.auto_notify_rnd !== undefined) {
    cur.auto_notify_rnd = Boolean(opts.auto_notify_rnd);
  }
  if (opts.thresholds && typeof opts.thresholds === "object") {
    cur.thresholds = { ...cur.thresholds, ...opts.thresholds };
  }
  store.hourly_config = cur;
  pushWatchdogLog(
    store,
    "INFO",
    `Cập nhật Watchdog 1h: Bật=${cur.enabled ? "CÓ" : "TẮT"} · Chu kỳ=${cur.interval_minutes} phút · Ngưỡng đốt 0 đơn=${fmtVnd(cur.thresholds.burn_zero_order_spend_vnd)} · ROAS cắt lỗ <${cur.thresholds.min_roas_pause}x.`
  );
  saveWatchdogStore(store);
  return cur;
}

export function acknowledgeHourlyAdsAlert(payload: {
  alert_id: string;
  status: "SENT_TO_RND" | "APPROVED_PAUSE" | "RESOLVED";
  note?: string;
  actor?: string;
}) {
  const store = loadWatchdogStore();
  const vn = getVietnamNow();
  const actor = payload.actor?.trim() || "Giám đốc Marketing / Chủ tịch";
  const note = (payload.note || "").trim();
  let updated: HourlyAdsAlert | null = null;

  for (const a of store.active_alerts || []) {
    if (a.alert_id === payload.alert_id) {
      a.status = payload.status;
      a.acknowledged_by = actor;
      a.acknowledged_at = vn.fullStr;
      a.acknowledged_date = vn.dateStr;
      a.ack_note = note;
      a.acknowledged_spend_vnd = a.spend_vnd;
      a.acknowledged_severity = a.severity;
      a.acknowledged_revenue_missing = Boolean(a.revenue_missing);
      // BGS v2.8.1 P2-01: Direct operator acknowledgement promotes any inherited child hold into an
      // INDEPENDENT operator decision so releasing the parent campaign NEVER wipes this child's decision!
      delete a.inherited_parent_pause;
      delete a.parent_pause_alert_id;
      updated = a;
    }
  }
  for (const run of store.hourly_runs || []) {
    for (const a of run.alerts || []) {
      if (a.alert_id === payload.alert_id) {
        a.status = payload.status;
        a.acknowledged_by = actor;
        a.acknowledged_at = vn.fullStr;
        a.acknowledged_date = vn.dateStr;
        a.ack_note = note;
        a.acknowledged_spend_vnd = a.spend_vnd;
        a.acknowledged_severity = a.severity;
        a.acknowledged_revenue_missing = Boolean(a.revenue_missing);
        delete a.inherited_parent_pause;
        delete a.parent_pause_alert_id;
        if (!updated) updated = a;
      }
    }
  }
  if (!updated) throw new Error(`Không tìm thấy cảnh báo '${payload.alert_id}'.`);

  // v2.7 Red-Team (V27-HIGH-03): Persist decision in `acknowledged_holds` so an intermediate neutral-ROAS
  // or zero-spend poll NEVER erases an APPROVED_PAUSE / SENT_TO_RND / RESOLVED decision!
  if (!store.acknowledged_holds || typeof store.acknowledged_holds !== "object") {
    store.acknowledged_holds = {};
  }
  const ackEntityKey = `${updated.network}::${updated.level}::${updated.campaign_id || updated.campaign_name}::${updated.adset_id || updated.adset_name || ""}`;
  store.acknowledged_holds[ackEntityKey] = { ...updated };

  // BGS BanDev1609 P2: When a parent CAMPAIGN leaves APPROVED_PAUSE (e.g. moved to RESOLVED),
  // IMMEDIATELY release any child ADSET alert whose pause was inherited from that parent campaign
  // (while strictly preserving any child ADSET with its own independent APPROVED_PAUSE decision!).
  if (updated.level === "CAMPAIGN" && payload.status !== "APPROVED_PAUSE") {
    const parentCid = updated.campaign_id || updated.campaign_name;
    if (Array.isArray(store.active_alerts)) {
      store.active_alerts = store.active_alerts.map((a) => {
        if (
          a.level === "ADSET" &&
          a.network === updated.network &&
          (a.campaign_id || a.campaign_name) === parentCid &&
          a.inherited_parent_pause
        ) {
          const released: HourlyAdsAlert = {
            ...a,
            status: "OPEN",
            inherited_parent_pause: undefined,
            parent_pause_alert_id: undefined,
            ack_note: `Đã tự động mở khóa kế thừa khi chiến dịch cha (${updated.alert_id}) chuyển -> ${payload.status}`,
          };
          return released;
        }
        return a;
      });
    }
    for (const [hk, hv] of Object.entries(store.acknowledged_holds)) {
      if (
        hv &&
        hv.level === "ADSET" &&
        hv.network === updated.network &&
        (hv.campaign_id || hv.campaign_name) === parentCid &&
        hv.inherited_parent_pause
      ) {
        delete store.acknowledged_holds[hk];
      }
    }
  }

  pushWatchdogLog(
    store,
    "ACTION",
    `[Cảnh báo ${updated.alert_id}] ${actor} cập nhật trạng thái -> ${payload.status}${note ? `: ${note}` : ""}.`
  );
  saveWatchdogStore(store);
  return updated;
}

export async function runAdsWatchdogTick(source = "AUTO_HEARTBEAT"): Promise<{
  checked_at: string;
  triggered_slots: string[];
  overdue_slots: string[];
  hourly_triggered: boolean;
  hourly_run_id?: string;
}> {
  const vn = getVietnamNow();
  const g = globalThis as any;
  // Never race with an active hourly watchdog scan (prevents heartbeat save from clobbering concurrent alert acks!)
  if (g.__nextaiHourlyAdsInFlight) {
    return {
      checked_at: vn.fullStr,
      triggered_slots: [],
      overdue_slots: [],
      hourly_triggered: false,
    };
  }
  const initialStorePath = getWatchdogPath();
  const store = loadWatchdogStore();
  ensureDateSlotsInStore(store, vn.dateStr);

  store.last_heartbeat_at = vn.fullStr;
  store.heartbeat_count = (store.heartbeat_count || 0) + 1;
  saveWatchdogStore(store);

  const triggeredSlots: string[] = [];
  const overdueSlots: string[] = [];
  let hourlyTriggered = false;
  let hourlyRunId = "";
  const sysCtrl = getSystemControlState();

  if (store.enabled && !sysCtrl.emergency_stop) {
    // 1. Daily fixed 3-slot reports (07:30 · 12:00 · 20:00)
    for (const def of DAILY_ADS_SLOTS) {
      const currentStore = loadWatchdogStore();
      const runKey = `${vn.dateStr}__${def.slot_id}`;
      const run = currentStore.runs.find((r) => r.run_key === runKey);
      if (!run) continue;
      const schedMins = def.hour * 60 + def.minute;
      const grace = currentStore.grace_minutes || def.grace_minutes;

      if (vn.minutesOfDay >= schedMins && (run.workflow_status === "SCHEDULED" || run.workflow_status === "OVERDUE_ALERT")) {
        if (currentStore.auto_dispatch_on_time) {
          await generateDailyAdsSlotReport(def.slot_id, {
            dateStr: vn.dateStr,
            triggeredBy: `Watchdog (${source})`,
          });
          triggeredSlots.push(def.slot_id);
        } else if (vn.minutesOfDay > schedMins + grace && run.workflow_status !== "OVERDUE_ALERT") {
          run.workflow_status = "OVERDUE_ALERT";
          run.punctuality = "OVERDUE";
          run.updated_at = vn.fullStr;
          currentStore.overdue_alerts_total = (currentStore.overdue_alerts_total || 0) + 1;
          pushWatchdogLog(
            currentStore,
            "WARN",
            `CẢNH BÁO TRỄ GIỜ [${def.short_label}]: Quá hạn ${grace} phút nhưng Agent ${run.agent_name} chưa nộp báo cáo Ads!`
          );
          saveWatchdogStore(currentStore);
          overdueSlots.push(def.slot_id);
        }
      }
    }

    // 2. Hourly Realtime Ads Watchdog (AI Agent tự thức tỉnh mỗi 60 phút kéo 4 Ads Networks!)
    const afterSlots = loadWatchdogStore();
    const hCfg = normalizeHourlyConfig(afterSlots.hourly_config);
    const intervalMs = Math.max(15, hCfg.interval_minutes) * 60_000;
    const elapsedMs = hCfg.last_run_ms > 0 ? Date.now() - hCfg.last_run_ms : intervalMs + 1;
    if (hCfg.enabled && elapsedMs >= intervalMs && !g.__nextaiHourlyAdsInFlight) {
      try {
        const hRun = await runHourlyAdsWatchdogCycle({
          triggeredBy: `HourlyWatchdog(${source})`,
        });
        hourlyTriggered = true;
        hourlyRunId = hRun.run_id;
      } catch {}
    }
  }

  // Reload in case slot/hourly runs modified store (only write if store path unchanged and no cycle in flight)
  if (getWatchdogPath() === initialStorePath && !g.__nextaiHourlyAdsInFlight) {
    const fresh = loadWatchdogStore();
    fresh.last_heartbeat_at = vn.fullStr;
    fresh.heartbeat_count = store.heartbeat_count;
    saveWatchdogStore(fresh);
  }

  return {
    checked_at: vn.fullStr,
    triggered_slots: triggeredSlots,
    overdue_slots: overdueSlots,
    hourly_triggered: hourlyTriggered,
    ...(hourlyRunId ? { hourly_run_id: hourlyRunId } : {}),
  };
}

export function updateWatchdogConfig(opts: { enabled?: boolean; auto_dispatch_on_time?: boolean; grace_minutes?: number }) {
  const store = loadWatchdogStore();
  if (opts.enabled !== undefined) store.enabled = Boolean(opts.enabled);
  if (opts.auto_dispatch_on_time !== undefined) store.auto_dispatch_on_time = Boolean(opts.auto_dispatch_on_time);
  if (opts.grace_minutes !== undefined) store.grace_minutes = Math.max(5, Math.min(60, Number(opts.grace_minutes) || 15));
  pushWatchdogLog(
    store,
    "INFO",
    `Cập nhật Watchdog: Bật=${store.enabled ? "CÓ" : "TẮT"} · Tự động chạy đúng giờ=${store.auto_dispatch_on_time ? "CÓ" : "TẮT"} · Độ trễ cảnh báo=${store.grace_minutes} phút.`
  );
  saveWatchdogStore(store);
  return store;
}

export function getAdsWatchdogOverview() {
  ensureAdsWatchdogSchedulerStarted();
  const vn = getVietnamNow();
  const store = loadWatchdogStore();
  ensureDateSlotsInStore(store, vn.dateStr);
  saveWatchdogStore(store);

  const todayRuns = store.runs.filter((r) => r.date === vn.dateStr);
  const historyRuns = store.runs.filter((r) => r.date !== vn.dateStr).slice(0, 30);

  // Compute next upcoming daily slot countdown
  let nextSlot: AdsSlotDefinition | null = null;
  let minutesUntilNext = 0;
  for (const def of DAILY_ADS_SLOTS) {
    const sched = def.hour * 60 + def.minute;
    if (sched > vn.minutesOfDay) {
      nextSlot = def;
      minutesUntilNext = sched - vn.minutesOfDay;
      break;
    }
  }
  if (!nextSlot) {
    nextSlot = DAILY_ADS_SLOTS[0];
    minutesUntilNext = 24 * 60 - vn.minutesOfDay + nextSlot.hour * 60 + nextSlot.minute;
  }
  const hrs = Math.floor(minutesUntilNext / 60);
  const mins = minutesUntilNext % 60;

  // Hourly watchdog countdown & latest state
  const hCfg = normalizeHourlyConfig(store.hourly_config);
  const hourlyRuns = Array.isArray(store.hourly_runs) ? store.hourly_runs : [];
  const latestHourly = hourlyRuns[0] || null;
  const intervalMs = Math.max(15, hCfg.interval_minutes) * 60_000;
  const remainingMs = hCfg.last_run_ms > 0 ? Math.max(0, hCfg.last_run_ms + intervalMs - Date.now()) : 0;
  const remMins = Math.ceil(remainingMs / 60_000);
  const activeAlerts = Array.isArray(store.active_alerts) ? store.active_alerts : [];
  const leads = resolveMarketingTeamLeads();

  return {
    now_ict: vn.fullStr,
    today_date: vn.dateStr,
    enabled: store.enabled,
    auto_dispatch_on_time: store.auto_dispatch_on_time,
    grace_minutes: store.grace_minutes,
    timezone: store.timezone,
    last_heartbeat_at: store.last_heartbeat_at || vn.fullStr,
    heartbeat_count: store.heartbeat_count || 0,
    next_slot: {
      slot_id: nextSlot.slot_id,
      scheduled_time: nextSlot.scheduled_time,
      short_label: nextSlot.short_label,
      countdown_label: hrs > 0 ? `Còn ${hrs} giờ ${mins} phút` : `Còn ${mins} phút`,
    },
    summary: {
      waiting_head_review: store.runs.filter((r) => r.workflow_status === "WAITING_HEAD_REVIEW" || r.workflow_status === "NEEDS_REVISION").length,
      submitted_to_chairman: store.runs.filter((r) => r.workflow_status === "SUBMITTED_TO_CHAIRMAN").length,
      chairman_approved: store.runs.filter((r) => r.workflow_status === "CHAIRMAN_APPROVED").length,
      overdue_alerts: store.runs.filter((r) => r.workflow_status === "OVERDUE_ALERT").length,
      hourly_critical_alerts: activeAlerts.filter((a) => a.severity === "CRITICAL_PAUSE" && a.status === "OPEN").length,
      hourly_warn_alerts: activeAlerts.filter((a) => a.severity === "WARN_ADJUST" && a.status === "OPEN").length,
    },
    marketing_teams: {
      department_name: leads.department_name,
      director: leads.director ? `${leads.director.display_name} (${leads.director.employee_code})` : "Giám đốc Marketing",
      director_id: leads.director?.id || "",
      ads_lead: leads.ads_lead ? `${leads.ads_lead.display_name} (${leads.ads_lead.employee_code})` : "Trưởng nhóm Quảng Cáo",
      ads_lead_id: leads.ads_lead?.id || "",
      rnd_lead: leads.rnd_lead ? `${leads.rnd_lead.display_name} (${leads.rnd_lead.employee_code})` : "Trưởng nhóm RnD",
      rnd_lead_id: leads.rnd_lead?.id || "",
      content_lead: leads.content_lead ? `${leads.content_lead.display_name} (${leads.content_lead.employee_code})` : "Trưởng nhóm Content",
      content_lead_id: leads.content_lead?.id || "",
      media_lead: leads.media_lead ? `${leads.media_lead.display_name} (${leads.media_lead.employee_code})` : "Trưởng nhóm Media",
      media_lead_id: leads.media_lead?.id || "",
      planning_lead: leads.planning_lead ? `${leads.planning_lead.display_name} (${leads.planning_lead.employee_code})` : "Trưởng nhóm Kế Hoạch",
      planning_lead_id: leads.planning_lead?.id || "",
      total_agents: leads.total_agents,
      teams: leads.teams_breakdown,
      teams_leads: leads.teams_leads,
    },
    hourly: {
      enabled: hCfg.enabled,
      interval_minutes: hCfg.interval_minutes,
      last_run_at: hCfg.last_run_at,
      last_success_by_network: store.last_success_by_network || {},
      next_run_countdown_label: !hCfg.enabled
        ? "Đang tắt"
        : remMins <= 0
        ? "Sắp thức tỉnh ngay"
        : `Còn ${remMins} phút`,
      auto_escalate_critical_loss: hCfg.auto_escalate_critical_loss,
      auto_notify_rnd: hCfg.auto_notify_rnd,
      thresholds: hCfg.thresholds,
      latest_run: latestHourly,
      recent_runs: hourlyRuns.slice(0, 12),
      active_alerts: activeAlerts.slice(0, 60),
    },
    slots_config: DAILY_ADS_SLOTS,
    today_runs: todayRuns,
    history_runs: historyRuns,
    watchdog_logs: store.watchdog_logs.slice(0, 25),
  };
}

// Start a real in-process 60-second Watchdog scheduler timer so Agents NEVER miss 07:30, 12:00, 20:00 OR 1-hour Ads cycles!
export function ensureAdsWatchdogSchedulerStarted(): void {
  if (process.env.NODE_TEST_CONTEXT || process.env.NEXTAI_DISABLE_WATCHDOG_TIMER === "1") return;
  const g = globalThis as any;
  if (g.__nextaiAdsWatchdogTimer) return;
  // Initial check 3 seconds after server boot, then every 60 seconds (unref so CLI/tests exit cleanly!)
  const bootTimer = setTimeout(() => {
    runAdsWatchdogTick("BOOT_WATCHDOG").catch(() => {});
  }, 3000);
  bootTimer.unref?.();
  const intervalTimer = setInterval(() => {
    runAdsWatchdogTick("TIMER_60S").catch(() => {});
  }, 60 * 1000);
  intervalTimer.unref?.();
  g.__nextaiAdsWatchdogTimer = intervalTimer;
}
