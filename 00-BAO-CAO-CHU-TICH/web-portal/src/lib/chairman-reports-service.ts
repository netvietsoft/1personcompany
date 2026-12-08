import fs from "fs";
import path from "path";
import { getCompanyConfig, getGroupRoot, getLiveEscalations, readJsonSafe } from "./corp-service";
import { getCompletedDeliverablesOverview, type DeliverableArtifact, type CompletedTaskWithEvidence } from "./deliverables-service";
import { getDepartmentTasks, type AgentTask } from "./work-service";
import { slugifyVietnamese } from "./seo-routes";
import { getHumanLaborCostSnapshotForPnl } from "./human-payroll-service";

export interface DailyBusinessRow {
  date: string;
  revenue_vnd: number;
  ads_spend_vnd: number;
  est_cogs_vnd: number;
  est_ship_vnd: number;
  daily_human_labor_vnd: number;
  total_cost_vnd: number;
  est_net_profit_vnd: number;
  net_profit_after_human_labor_vnd: number;
  orders: number;
  messages: number;
  cost_per_msg_vnd: number;
  cost_per_order_vnd: number;
  roas: number;
  ads_to_rev_pct: number;
  data_source_type?: "LIVE_INTRADAY" | "LIVE_SETTLED" | "HISTORY_CSV";
  data_source_label?: string;
  updated_at?: string;
}

export interface ProductPnlRow {
  product: string;
  spend_vnd: number;
  msg: number;
  confirmed: number;
  delivered: number;
  returned: number;
  return_rate_pct: number;
  aov_vnd: number;
  rev_delivered_vnd: number;
  rev_est_delivered_vnd: number;
  ship_fee_vnd: number;
  est_real_roas: number;
  unit_costbase_vnd?: number;
  real_cogs_pct?: number;
  costbase_source?: "COSTBASE_REAL" | "EST_30_PCT";
  net_profit_gv30_vnd?: number;
  net_profit_vnd: number;
  verdict: string;
}

export interface SellerPerformanceRow {
  seller: string;
  total_created: number;
  confirmed: number;
  share_pct: number;
  delivered: number;
  returned: number;
  return_rate_pct: number;
  net_success_pct: number;
  aov_vnd: number;
  rev_delivered_vnd: number;
  rev_est_delivered_vnd: number;
}

export interface ChairmanReportDoc {
  id: string;
  seo_slug: string;
  seo_url: string;
  category:
    | "doanh-thu-hang-ngay"
    | "chi-phi-hang-ngay"
    | "kinh-doanh-nhan-vien"
    | "san-xuat-kho-xuong"
    | "ho-so-trinh-duyet";
  category_label: string;
  title: string;
  department_id: string;
  department_name: string;
  department_code: string;
  author_label: string;
  filename: string;
  relative_path: string;
  updated_at: string;
  size_bytes: number;
  is_read: boolean;
  is_binary_office: boolean;
  source_zone: "OUT" | "DEPT" | "CHAIRMAN" | "DAILY_ADS_IN";
}

export interface DepartmentEmployeeReportsBundle {
  department_id: string;
  department_name: string;
  department_code: string;
  department_slug: string;
  artifacts: DeliverableArtifact[];
  submitted_docs: ChairmanReportDoc[];
  completed_tasks: CompletedTaskWithEvidence[];
  agent_reports_summary: Array<{
    agent_id: string;
    employee_code: string;
    display_name: string;
    completed_count: number;
    in_progress_count: number;
    issue_count: number;
    latest_report_summary: string;
    latest_artifact_path: string;
    latest_updated_at: string;
  }>;
  post_task_logs: any[];
  total_reports: number;
  unread_reports: number;
}

function parseCsvLines(filePath: string): Array<Record<string, string>> {
  if (!fs.existsSync(filePath)) return [];
  try {
    const raw = fs.readFileSync(filePath, "utf-8").replace(/^\uFEFF/, "");
    const lines = raw.split(/\r?\n/).filter((l) => l.trim().length > 0);
    if (lines.length < 2) return [];
    const splitRow = (line: string): string[] => {
      const out: string[] = [];
      let cur = "";
      let inQuotes = false;
      for (let i = 0; i < line.length; i++) {
        const ch = line[i];
        if (ch === '"') {
          if (inQuotes && line[i + 1] === '"') {
            cur += '"';
            i++;
          } else {
            inQuotes = !inQuotes;
          }
        } else if (ch === "," && !inQuotes) {
          out.push(cur.trim());
          cur = "";
        } else {
          cur += ch;
        }
      }
      out.push(cur.trim());
      return out;
    };
    const headers = splitRow(lines[0]);
    const rows: Array<Record<string, string>> = [];
    for (let i = 1; i < lines.length; i++) {
      const vals = splitRow(lines[i]);
      const obj: Record<string, string> = {};
      headers.forEach((h, idx) => {
        obj[h] = vals[idx] ?? "";
      });
      rows.push(obj);
    }
    return rows;
  } catch {
    return [];
  }
}

function toNum(v: any): number {
  const n = Number(v);
  return Number.isFinite(n) ? n : 0;
}

function extractDeptCodeFromFilename(filename: string): string {
  const m = filename.match(/PHONG-([A-Z0-9-]+)/i);
  return m ? m[1].toUpperCase() : "";
}

function extractAuthorFromFilename(filename: string): string {
  const noExt = filename.replace(/\.[^.]+$/, "");
  const m = noExt.match(/^.+?_([^_]+)_PHONG-/i);
  return m ? m[1].replace(/-/g, " ") : "Nhân sự AI";
}

function humanizeFilename(filename: string): string {
  const noExt = filename.replace(/\.[^.]+$/, "");
  const head = noExt.split("_PHONG-")[0];
  return head
    .replace(/_/g, " · ")
    .replace(/-/g, " ")
    .replace(/([a-z])([A-Z])/g, "$1 $2")
    .trim();
}

function classifyReportCategory(filename: string, deptCode: string): {
  category: ChairmanReportDoc["category"];
  label: string;
} {
  const low = filename.toLowerCase();
  const code = deptCode.toUpperCase();
  if (low.includes("doanh_thu") || low.includes("doanhthu") || low.includes("daily_report") || low.includes("tong_ket")) {
    return { category: "doanh-thu-hang-ngay", label: "Kinh doanh & Doanh thu" };
  }
  if (low.includes("chi_phi") || low.includes("lai_lo") || low.includes("lailo") || low.includes("loi_nhuan") || low.includes("loinhuan") || low.includes("quang_cao") || low.includes("quangcao") || low.includes("creative") || code === "TCKT" || code === "MKT") {
    return { category: "chi-phi-hang-ngay", label: "Chi phí · Ads · Lợi nhuận" };
  }
  if (low.includes("nhan_vien") || low.includes("crm") || low.includes("hoan") || code === "KDOL" || code === "KD") {
    return { category: "kinh-doanh-nhan-vien", label: "Kinh doanh & Chốt đơn" };
  }
  if (low.includes("xuong") || low.includes("cung_ung") || low.includes("kho") || low.includes("vai") || code === "QLSX" || code === "NK" || code === "KHO" || code === "TK") {
    return { category: "san-xuat-kho-xuong", label: "Sản xuất · Xưởng · Kho" };
  }
  return { category: "ho-so-trinh-duyet", label: "Tờ trình & Hồ sơ Chủ tịch" };
}

export function getDepartmentEmployeeReports(departmentId: string): DepartmentEmployeeReportsBundle {
  const root = getGroupRoot();
  const cfg = getCompanyConfig();
  const dept = (cfg.departments_registry || []).find((d: any) => d.id === departmentId);
  if (!dept) {
    throw new Error(`Không tìm thấy phòng ban '${departmentId}'`);
  }

  const ov = getCompletedDeliverablesOverview();
  const deptCodeUpper = String(dept.code || "").toUpperCase();
  const dt = getDepartmentTasks(departmentId);

  // Match artifacts directly in this department OR in BUSINESS DATA/OUT tagged with PHONG-<dept.code>
  const matchedArtifacts = ov.artifacts.filter((a) => {
    if (a.department_id === departmentId) return true;
    const fnCode = extractDeptCodeFromFilename(a.filename);
    if (fnCode && deptCodeUpper && (fnCode === deptCodeUpper || fnCode.startsWith(deptCodeUpper) || deptCodeUpper.startsWith(fnCode))) {
      return true;
    }
    return false;
  });

  const submittedDocs: ChairmanReportDoc[] = matchedArtifacts
    .filter((a) => !["department_report.json", "kpi.json", "resources.json", "tools.json"].includes(a.filename))
    .map((a) => {
      const cat = classifyReportCategory(a.filename, deptCodeUpper);
      return {
        id: a.id,
        seo_slug: a.seo_slug,
        seo_url: a.seo_url,
        category: cat.category,
        category_label: cat.label,
        title: humanizeFilename(a.filename),
        department_id: departmentId,
        department_name: dept.name,
        department_code: deptCodeUpper,
        author_label: extractAuthorFromFilename(a.filename),
        filename: a.filename,
        relative_path: a.relative_path,
        updated_at: a.updated_at,
        size_bytes: a.size_bytes,
        is_read: a.is_read,
        is_binary_office: a.is_binary_office,
        source_zone: (a.folder_kind === "BUSINESS-OUT" ? "OUT" : "DEPT") as ChairmanReportDoc["source_zone"],
      };
    })
    .sort((a, b) => b.updated_at.localeCompare(a.updated_at));

  // Auto-prune department POST_TASK_LOGS.jsonl entries older than 48 hours before reading
  let withLogLock: (<T>(p: string, fn: () => T) => T) | null = null;
  try {
    const { pruneExpiredDepartmentPostTaskLogs, withPostTaskLogLockSync } = require("./rules-service");
    withLogLock = withPostTaskLogLockSync;
    pruneExpiredDepartmentPostTaskLogs(departmentId, 48);
  } catch {}

  // Read department-specific POST_TASK_LOGS.jsonl under the shared cross-process lock (V27-LOW-02)
  const deptLogsPath = path.join(root, dept.path, "BAO-CAO", "POST_TASK_LOGS.jsonl");
  const deptPostLogs: any[] = [];
  if (fs.existsSync(deptLogsPath)) {
    const readLogs = () => {
      if (!fs.existsSync(deptLogsPath)) return;
      for (const line of fs.readFileSync(deptLogsPath, "utf-8").split(/\r?\n/)) {
        if (!line.trim()) continue;
        try {
          deptPostLogs.push(JSON.parse(line));
        } catch {}
      }
    };
    if (withLogLock) withLogLock(deptLogsPath, readLogs);
    else readLogs();
  }
  deptPostLogs.reverse();

  // Summarize reports per agent in this department
  const byAgentMap = new Map<string, AgentTask[]>();
  for (const t of dt.tasks) {
    const arr = byAgentMap.get(t.agent_id) || [];
    arr.push(t);
    byAgentMap.set(t.agent_id, arr);
  }
  const agentReportsSummary = Array.from(byAgentMap.entries()).map(([agentId, tasks]) => {
    const sorted = [...tasks].sort((a, b) => (b.updated_at || "").localeCompare(a.updated_at || ""));
    const latestWithOutput = sorted.find((t) => t.output_summary || t.output_artifact_path) || sorted[0];
    return {
      agent_id: agentId,
      employee_code: sorted[0]?.employee_code || "",
      display_name: sorted[0]?.agent_display_name || agentId,
      completed_count: tasks.filter((t) => t.status === "COMPLETED" || t.status === "DIRECTOR_RESOLVED").length,
      in_progress_count: tasks.filter((t) => t.status === "IN_PROGRESS" || t.status === "TODO").length,
      issue_count: tasks.filter((t) => t.status === "DELAYED" || t.status === "AGENT_ERROR" || t.status === "CANNOT_HANDLE").length,
      latest_report_summary: latestWithOutput?.output_summary || latestWithOutput?.director_action_note || latestWithOutput?.title || "",
      latest_artifact_path: latestWithOutput?.output_artifact_path || "",
      latest_updated_at: latestWithOutput?.updated_at || "",
    };
  });

  const completedTasks = ov.completed_tasks.filter((t) => t.department_id === departmentId);

  return {
    department_id: departmentId,
    department_name: dept.name,
    department_code: deptCodeUpper,
    department_slug: slugifyVietnamese(dept.name),
    artifacts: matchedArtifacts,
    submitted_docs: submittedDocs,
    completed_tasks: completedTasks,
    agent_reports_summary: agentReportsSummary,
    post_task_logs: deptPostLogs.slice(0, 30),
    total_reports: submittedDocs.length + completedTasks.length,
    unread_reports: matchedArtifacts.filter((a) => !a.is_read).length,
  };
}

export function getChairmanExecutiveReportsHub() {
  const root = getGroupRoot();
  const cfg = getCompanyConfig();
  const ov = getCompletedDeliverablesOverview();
  const escalations = getLiveEscalations();

  // 1. Parse REAL daily revenue & cost history (read-only baseline from BUSINESS DATA/IN)
  //    + merge LIVE daily financials from DAILY_ADS_WATCHDOG.json (Meta Graph API × Pancake POS)
  const adsDataDir = path.join(root, "BUSINESS DATA", "IN", "ADS OPTIMEZATION", "data");
  const dailyCsvPath = path.join(adsDataDir, "history", "daily_account_history.csv");
  const dailyRaw = parseCsvLines(dailyCsvPath);

  // Real Human Staff Payroll & Insurance Snapshot (Đóng gói/Kho vận + Ra rập/May mẫu)
  const humanLaborSummary = getHumanLaborCostSnapshotForPnl();
  const dailyHumanLabor = humanLaborSummary.daily_prorated_cost_vnd || 0;

  interface DailyMergeCandidate {
    date: string;
    revenue_vnd: number;
    ads_spend_vnd: number;
    orders: number;
    messages: number;
    cost_per_msg_vnd?: number;
    cost_per_order_vnd?: number;
    roas?: number;
    priority: number; // 1=HISTORY_CSV, 2=LIVE_INTRADAY, 4=LIVE_SETTLED (ADS_0730 full-day close)
    pos_ok: boolean;
    timestamp_ms: number;
    data_source_type: "LIVE_INTRADAY" | "LIVE_SETTLED" | "HISTORY_CSV";
    data_source_label: string;
    updated_at: string;
  }

  const isIsoDate = (d: string) => /^\d{4}-\d{2}-\d{2}$/.test(d);
  const parseTsMs = (raw?: string): number => {
    const s = String(raw || "").trim();
    if (!s) return 0;
    const normalized = /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}(:\d{2})?$/.test(s)
      ? `${s.replace(" ", "T")}${s.length === 16 ? ":00" : ""}+07:00`
      : s;
    const ms = Date.parse(normalized);
    return Number.isFinite(ms) ? ms : 0;
  };

  const dailyByDate = new Map<string, DailyMergeCandidate>();
  const upsertDaily = (cand: DailyMergeCandidate) => {
    if (!isIsoDate(cand.date)) return;
    const prev = dailyByDate.get(cand.date);
    if (!prev) {
      dailyByDate.set(cand.date, cand);
      return;
    }
    if (cand.priority > prev.priority) {
      dailyByDate.set(cand.date, cand);
      return;
    }
    if (cand.priority < prev.priority) return;

    // Same priority (e.g., two LIVE_INTRADAY or two LIVE_SETTLED records):
    // Never let a POS-degraded snapshot overwrite a healthy POS snapshot on the same day.
    if (prev.pos_ok && !cand.pos_ok) return;
    if (cand.pos_ok && !prev.pos_ok) {
      dailyByDate.set(cand.date, cand);
      return;
    }
    if (cand.timestamp_ms > prev.timestamp_ms) {
      dailyByDate.set(cand.date, cand);
      return;
    }
    if (cand.timestamp_ms === prev.timestamp_ms && cand.ads_spend_vnd + cand.revenue_vnd > prev.ads_spend_vnd + prev.revenue_vnd) {
      dailyByDate.set(cand.date, cand);
    }
  };

  // 1a. Historical baseline from BUSINESS DATA/IN (read-only)
  for (const r of dailyRaw) {
    const date = String(r.date_start || "").trim();
    if (!isIsoDate(date)) continue;
    upsertDaily({
      date,
      revenue_vnd: Math.round(toNum(r.purchase_value)),
      ads_spend_vnd: Math.round(toNum(r.spend)),
      orders: Math.round(toNum(r.purchases)),
      messages: Math.round(toNum(r.msg_connections)),
      cost_per_msg_vnd: Math.round(toNum(r.cost_per_msg)),
      cost_per_order_vnd: Math.round(toNum(r.cost_per_purchase)),
      roas: Number(toNum(r.roas).toFixed(2)),
      priority: 1,
      pos_ok: true,
      timestamp_ms: parseTsMs(`${date} 23:59:59`),
      data_source_type: "HISTORY_CSV",
      data_source_label: "Lịch sử CHY (CSV)",
      updated_at: `${date} 23:59`,
    });
  }

  // 1b. Merge LIVE daily financials from DAILY_ADS_WATCHDOG.json (Meta Graph API × Pancake POS)
  const watchdogPath = path.join(root, "00-BAO-CAO-CHU-TICH", "DAILY_ADS_WATCHDOG.json");
  const watchdogState = readJsonSafe<any>(watchdogPath, null);
  let liveFinancialsUpdatedAt = "";

  if (watchdogState && typeof watchdogState === "object") {
    for (const run of Array.isArray(watchdogState.runs) ? watchdogState.runs : []) {
      const m = run?.metrics_snapshot;
      if (!m || typeof m !== "object") continue;
      const srcStr = String(m.data_source || "");
      if (!/LIVE/i.test(srcStr) || /Chưa chạy/i.test(srcStr)) continue;
      const refDate = String(m.reference_date || "").trim();
      if (!isIsoDate(refDate)) continue;

      const revenue = Math.round(toNum(m.revenue_vnd));
      const adsSpend = Math.round(toNum(m.spend_vnd));
      const orders = Math.round(toNum(m.orders));
      const messages = Math.round(toNum(m.messages));
      if (revenue <= 0 && adsSpend <= 0 && orders <= 0 && messages <= 0) continue;

      const slotId = String(run.slot_id || "");
      const isSettledFullDay = slotId === "ADS_0730" && refDate < String(run.date || "9999-99-99");
      const posOk = !/Thiếu Pancake POS/i.test(srcStr);
      const updatedRaw = String(run.generated_at || run.updated_at || "");
      const tsMs = parseTsMs(updatedRaw);
      if (updatedRaw && updatedRaw > liveFinancialsUpdatedAt) {
        liveFinancialsUpdatedAt = updatedRaw;
      }

      upsertDaily({
        date: refDate,
        revenue_vnd: revenue,
        ads_spend_vnd: adsSpend,
        orders,
        messages,
        priority: isSettledFullDay ? 4 : 2,
        pos_ok: posOk,
        timestamp_ms: tsMs,
        data_source_type: isSettledFullDay ? "LIVE_SETTLED" : "LIVE_INTRADAY",
        data_source_label: isSettledFullDay
          ? "Meta × POS (Chốt ngày)"
          : slotId === "ADS_2000"
          ? "LIVE 20:00 (Meta × POS)"
          : "LIVE 12:00 (Meta × POS)",
        updated_at: updatedRaw,
      });
    }

    for (const h of Array.isArray(watchdogState.hourly_runs) ? watchdogState.hourly_runs : []) {
      const hDate = String(h?.date || "").trim();
      if (!isIsoDate(hDate)) continue;
      const networks = Array.isArray(h?.networks) ? h.networks : [];
      const hasLiveNet = networks.some((n: any) => n?.status === "LIVE_CONNECTED");
      const posSummary = h?.pos_store_summary;
      const posOk = Boolean(posSummary?.ok);
      if (!hasLiveNet && !posOk) continue;

      const adsSpend = Math.round(toNum(h?.totals?.spend_vnd));
      const messages = Math.round(toNum(h?.totals?.messages));
      // Use full-store Pancake POS confirmed revenue/orders when healthy (exact parity with ADS_0730 settlement)
      const revenue = Math.round(
        posOk && Number.isFinite(Number(posSummary.confirmed_revenue_vnd))
          ? toNum(posSummary.confirmed_revenue_vnd)
          : toNum(h?.totals?.revenue_vnd)
      );
      const orders = Math.round(
        posOk && Number.isFinite(Number(posSummary.confirmed_orders))
          ? toNum(posSummary.confirmed_orders)
          : toNum(h?.totals?.orders)
      );
      if (revenue <= 0 && adsSpend <= 0 && orders <= 0 && messages <= 0) continue;

      const executedAt = String(h?.executed_at || "");
      const tsMs = toNum(h?.executed_ms) || parseTsMs(executedAt);
      if (executedAt && executedAt > liveFinancialsUpdatedAt) {
        liveFinancialsUpdatedAt = executedAt;
      }
      const hhmm = executedAt.length >= 16 ? executedAt.slice(11, 16) : String(h?.hour_label || "1h");

      upsertDaily({
        date: hDate,
        revenue_vnd: revenue,
        ads_spend_vnd: adsSpend,
        orders,
        messages,
        priority: 2,
        pos_ok: posOk,
        timestamp_ms: tsMs,
        data_source_type: "LIVE_INTRADAY",
        data_source_label: `LIVE ${hhmm} (Meta × POS)`,
        updated_at: executedAt || `${hDate} ${hhmm}`,
      });
    }
  }

  const dailyMetrics: DailyBusinessRow[] = Array.from(dailyByDate.values())
    .map((c) => {
      const revenue = c.revenue_vnd;
      const adsSpend = c.ads_spend_vnd;
      const orders = c.orders;
      const messages = c.messages;
      // Real CHY unit economics: ~30% COGS of revenue + ~25,000 VND avg shipping/order
      const estCogs = Math.round(revenue * 0.3);
      const estShip = orders * 25000;
      const totalCost = adsSpend + estCogs + estShip;
      const estNet = revenue - totalCost;
      const netAfterHuman = estNet - dailyHumanLabor;
      const costPerMsg = c.cost_per_msg_vnd ?? (messages > 0 ? Math.round(adsSpend / messages) : 0);
      const costPerOrder = c.cost_per_order_vnd ?? (orders > 0 ? Math.round(adsSpend / orders) : 0);
      const roas = c.roas ?? (adsSpend > 0 ? Number((revenue / adsSpend).toFixed(2)) : 0);
      return {
        date: c.date,
        revenue_vnd: revenue,
        ads_spend_vnd: adsSpend,
        est_cogs_vnd: estCogs,
        est_ship_vnd: estShip,
        daily_human_labor_vnd: dailyHumanLabor,
        total_cost_vnd: totalCost,
        est_net_profit_vnd: estNet,
        net_profit_after_human_labor_vnd: netAfterHuman,
        orders,
        messages,
        cost_per_msg_vnd: costPerMsg,
        cost_per_order_vnd: costPerOrder,
        roas,
        ads_to_rev_pct: revenue > 0 ? Number(((adsSpend / revenue) * 100).toFixed(1)) : 0,
        data_source_type: c.data_source_type,
        data_source_label: c.data_source_label,
        updated_at: c.updated_at,
      };
    })
    .filter((x) => x.date)
    .sort((a, b) => b.date.localeCompare(a.date));

  const totals = dailyMetrics.reduce(
    (acc, d) => {
      acc.revenue_vnd += d.revenue_vnd;
      acc.ads_spend_vnd += d.ads_spend_vnd;
      acc.est_cogs_vnd += d.est_cogs_vnd;
      acc.est_ship_vnd += d.est_ship_vnd;
      acc.human_labor_vnd += d.daily_human_labor_vnd;
      acc.total_cost_vnd += d.total_cost_vnd;
      acc.est_net_profit_vnd += d.est_net_profit_vnd;
      acc.net_profit_after_human_labor_vnd += d.net_profit_after_human_labor_vnd;
      acc.orders += d.orders;
      acc.messages += d.messages;
      return acc;
    },
    {
      revenue_vnd: 0,
      ads_spend_vnd: 0,
      est_cogs_vnd: 0,
      est_ship_vnd: 0,
      human_labor_vnd: 0,
      total_cost_vnd: 0,
      est_net_profit_vnd: 0,
      net_profit_after_human_labor_vnd: 0,
      orders: 0,
      messages: 0,
    }
  );
  const latestDay = dailyMetrics[0] || null;
  const previousDay = dailyMetrics[1] || null;

  // 2. Parse REAL Product P&L (T11 full) & join LIVE per-SKU CostBase (product_costbase_db.json + sku_costbase_reference.json)
  const normSku = (s: string) =>
    String(s || "")
      .normalize("NFD")
      .replace(/[\u0300-\u036f]/g, "")
      .replace(/đ/gi, "d")
      .toUpperCase()
      .replace(/[^A-Z0-9]+/g, " ")
      .trim();

  const costbaseByKey = new Map<string, number>();
  const fashionDir = path.join(root, "00-HE-THONG-THONG-TIN-CHUNG", "07-THOI-TRANG-MINH-CHAU");
  const refCostbase = readJsonSafe<any>(path.join(fashionDir, "sku_costbase_reference.json"), null);
  if (refCostbase?.sku_lookup && typeof refCostbase.sku_lookup === "object") {
    for (const [k, v] of Object.entries<any>(refCostbase.sku_lookup)) {
      const c = Math.round(toNum(v?.unit_costbase_vnd));
      if (c > 0) costbaseByKey.set(normSku(k), c);
    }
  }
  const liveCostbaseDb = readJsonSafe<any>(path.join(fashionDir, "product_costbase_db.json"), null);
  const liveCostbaseRecords: any[] = Array.isArray(liveCostbaseDb?.records) ? liveCostbaseDb.records : [];
  for (const rec of liveCostbaseRecords) {
    const c = Math.round(toNum(rec?.cost_breakdown_per_unit?.total_costbase_per_unit_vnd));
    if (c <= 0) continue;
    const codeKey = normSku(rec.product_code || "");
    const nameKey = normSku(String(rec.product_name || "").split("(")[0].split("/")[0]);
    if (codeKey) costbaseByKey.set(codeKey, c);
    if (nameKey) costbaseByKey.set(nameKey, c);
  }

  const lookupUnitCostbase = (prodName: string): number => {
    const k = normSku(prodName);
    if (!k) return 0;
    if (costbaseByKey.has(k)) return costbaseByKey.get(k) || 0;
    const stripped = k.replace(/\b(SET|DRESS|SUIT|TWEED|BLAZER|SKIRT|DO|TRANG|LACE)\b/g, "").replace(/\s+/g, " ").trim();
    if (stripped && costbaseByKey.has(stripped)) return costbaseByKey.get(stripped) || 0;
    return 0;
  };

  const productCsvPath = path.join(adsDataDir, "reports", "loi_nhuan_theo_ma_ads_T11_full.csv");
  const productPnl: ProductPnlRow[] = parseCsvLines(productCsvPath).map((r) => {
    const product = r.product || "";
    const spend = Math.round(toNum(r.spend));
    const aov = Math.round(toNum(r.aov));
    const revDelivered = Math.round(toNum(r.rev_delivered));
    const revEst = Math.round(toNum(r.rev_est_delivered));
    const shipFee = Math.round(toNum(r.ship_fee));
    const netGv30 = Math.round(toNum(r.net_profit_gv30));
    const contribRaw = toNum(r.contrib_after_ads_ship);
    const contrib = contribRaw !== 0 ? contribRaw : revEst - spend - shipFee;

    const unitCostbase = lookupUnitCostbase(product);
    const hasRealCostbase = unitCostbase > 0 && aov > 0 && revEst > 0;
    const realCogsPct = unitCostbase > 0 && aov > 0 ? Number(((unitCostbase / aov) * 100).toFixed(1)) : 30;
    const realNetProfit = hasRealCostbase
      ? Math.round(contrib - (revEst / aov) * unitCostbase)
      : netGv30;

    return {
      product,
      spend_vnd: spend,
      msg: Math.round(toNum(r.msg)),
      confirmed: Math.round(toNum(r.confirmed)),
      delivered: Math.round(toNum(r.delivered)),
      returned: Math.round(toNum(r.returned)),
      return_rate_pct: Number(toNum(r.return_rate_pct).toFixed(1)),
      aov_vnd: aov,
      rev_delivered_vnd: revDelivered,
      rev_est_delivered_vnd: revEst,
      ship_fee_vnd: shipFee,
      est_real_roas: Number(toNum(r.est_real_roas).toFixed(2)),
      unit_costbase_vnd: unitCostbase,
      real_cogs_pct: realCogsPct,
      costbase_source: unitCostbase > 0 ? "COSTBASE_REAL" : "EST_30_PCT",
      net_profit_gv30_vnd: netGv30,
      net_profit_vnd: realNetProfit,
      verdict: r.verdict || "",
    };
  });

  // 3. Parse REAL Employee Sales Performance (T11 full)
  const sellerCsvPath = path.join(adsDataDir, "reports", "hieu_suat_nhan_vien_T11_full.csv");
  const sellerPerformance: SellerPerformanceRow[] = parseCsvLines(sellerCsvPath).map((r) => ({
    seller: r.seller || "",
    total_created: Math.round(toNum(r.total_created)),
    confirmed: Math.round(toNum(r.confirmed)),
    share_pct: Number(toNum(r.share_pct).toFixed(1)),
    delivered: Math.round(toNum(r.delivered)),
    returned: Math.round(toNum(r.returned)),
    return_rate_pct: Number(toNum(r.return_rate_pct).toFixed(1)),
    net_success_pct: Number(toNum(r.net_success_pct).toFixed(1)),
    aov_vnd: Math.round(toNum(r.aov)),
    rev_delivered_vnd: Math.round(toNum(r.rev_delivered)),
    rev_est_delivered_vnd: Math.round(toNum(r.rev_est_delivered)),
  }));

  // 4. Parse REAL Pancake 7-day reconciliation snapshot (latest date folder)
  let pancake7d: any = null;
  const snapDir = path.join(adsDataDir, "snapshots");
  if (fs.existsSync(snapDir)) {
    const dirs = fs
      .readdirSync(snapDir, { withFileTypes: true })
      .filter((d) => d.isDirectory())
      .map((d) => d.name)
      .sort()
      .reverse();
    for (const dName of dirs) {
      const pFile = path.join(snapDir, dName, "pancake_7d_reconciliation.json");
      if (fs.existsSync(pFile)) {
        const raw = readJsonSafe<any>(pFile, null);
        if (raw) {
          pancake7d = {
            snapshot_date: dName,
            total_meta_spend: raw.total_meta_spend || 0,
            totals: raw.totals || {},
            rev_totals: raw.rev_totals || {},
            global_return_rate_pct: raw.global_return_rate_pct || 0,
            est_delivered_rev: raw.est_delivered_rev || 0,
            est_real_roas: raw.est_real_roas || 0,
            confirmed_roas: raw.confirmed_roas || 0,
            lead_phones_unique: raw.lead_phones_unique || 0,
            unclosed_unique_lead_phones: raw.unclosed_unique_lead_phones || 0,
          };
          break;
        }
      }
    }
  }

  // 5. Fashion Supply Chain & Production Partner Summary (if Minh Châu store exists)
  const scPath = path.join(root, "00-HE-THONG-THONG-TIN-CHUNG", "07-THOI-TRANG-MINH-CHAU", "fashion_supply_chain.json");
  const sc = readJsonSafe<any>(scPath, null);
  const supplyChainSummary = sc
    ? {
        has_fashion_data: true,
        fabrics_total: (sc.fabrics || []).length,
        fabrics_low_stock: (sc.fabrics || []).filter((f: any) => f.stock_qty <= f.min_threshold).length,
        partners_total: (sc.partners || []).length,
        production_orders_total: (sc.production_orders || []).length,
        production_orders: sc.production_orders || [],
        warehouse_skus_total: (sc.warehouse_skus || []).length,
        warehouse_skus: sc.warehouse_skus || [],
        shipments_vtp: sc.shipments_vtp || [],
        fabrics: sc.fabrics || [],
      }
    : { has_fashion_data: false };

  // 6. All reports submitted to Chairman (BUSINESS DATA/OUT + Department reports + Daily Ads Markdown reports)
  const deptByCode = new Map<string, any>();
  for (const d of cfg.departments_registry || []) {
    deptByCode.set(String(d.code || "").toUpperCase(), d);
  }

  const submittedReports: ChairmanReportDoc[] = [];
  const seenRel = new Set<string>();

  for (const a of ov.artifacts) {
    if (["department_report.json", "kpi.json", "resources.json", "tools.json", "EXECUTIVE_REPORT_CHAIRMAN.json", "ESCALATIONS_CHU_TICH.json", "Output_Business_data.txt"].includes(a.filename)) {
      continue;
    }
    const fnCode = extractDeptCodeFromFilename(a.filename);
    const mappedDept = fnCode ? deptByCode.get(fnCode) : null;
    const effectiveDeptId = mappedDept?.id || a.department_id;
    const effectiveDeptName = mappedDept?.name || a.department_name;
    const effectiveDeptCode = mappedDept?.code || fnCode || a.department_code;
    const cat = classifyReportCategory(a.filename, effectiveDeptCode);
    seenRel.add(a.relative_path);
    submittedReports.push({
      id: a.id,
      seo_slug: a.seo_slug,
      seo_url: a.seo_url,
      category: cat.category,
      category_label: cat.label,
      title: humanizeFilename(a.filename),
      department_id: effectiveDeptId,
      department_name: effectiveDeptName,
      department_code: effectiveDeptCode,
      author_label: extractAuthorFromFilename(a.filename),
      filename: a.filename,
      relative_path: a.relative_path,
      updated_at: a.updated_at,
      size_bytes: a.size_bytes,
      is_read: a.is_read,
      is_binary_office: a.is_binary_office,
      source_zone: a.folder_kind === "BUSINESS-OUT" ? "OUT" : a.folder_kind === "CHU-TICH" ? "CHAIRMAN" : "DEPT",
    });
  }

  // Also expose key read-only executive markdown reports inside BUSINESS DATA/IN/ADS OPTIMEZATION/data/reports
  const inReportsDir = path.join(adsDataDir, "reports");
  if (fs.existsSync(inReportsDir)) {
    const mdFiles = fs
      .readdirSync(inReportsDir, { withFileTypes: true })
      .filter((e) => e.isFile() && e.name.toLowerCase().endsWith(".md"))
      .map((e) => {
        const abs = path.join(inReportsDir, e.name);
        const st = fs.statSync(abs);
        return { name: e.name, abs, st };
      })
      .sort((a, b) => b.st.mtimeMs - a.st.mtimeMs)
      .slice(0, 10);

    for (const f of mdFiles) {
      const rel = path.relative(root, f.abs).replace(/\\/g, "/");
      if (seenRel.has(rel)) continue;
      seenRel.add(rel);
      const slug = slugifyVietnamese(`in-report-${f.name.replace(/\.md$/i, "")}`);
      const cat = classifyReportCategory(f.name, "MKT");
      const d = f.st.mtime;
      const pad = (n: number) => String(n).padStart(2, "0");
      submittedReports.push({
        id: `IN-RPT-${f.name}`,
        seo_slug: slug,
        seo_url: `/ban-chu-tich/bao-cao/xem/${slug}`,
        category: cat.category,
        category_label: cat.label,
        title: humanizeFilename(f.name),
        department_id: "orch-marketing",
        department_name: "Dữ liệu Kinh doanh · Ads & Pancake (LIVE)",
        department_code: "ADS-LIVE",
        author_label: "Hệ thống Đối soát CHY",
        filename: f.name,
        relative_path: rel,
        updated_at: `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`,
        size_bytes: f.st.size,
        is_read: false,
        is_binary_office: false,
        source_zone: "DAILY_ADS_IN",
      });
    }
  }

  // Sort strictly newest-first so default page 1 always displays the 10 most recent reports
  submittedReports.sort((a, b) => b.updated_at.localeCompare(a.updated_at));

  // 7. Per-department roll-up so Chairman can see every department's submitted reports at a glance
  const departmentRollup = (cfg.departments_registry || []).map((d: any) => {
    const deptDocs = submittedReports.filter((r) => r.department_id === d.id);
    const deptCompleted = ov.completed_tasks.filter((t) => t.department_id === d.id);
    return {
      department_id: d.id,
      department_name: d.name,
      department_code: d.code,
      department_slug: slugifyVietnamese(d.name),
      submitted_docs_count: deptDocs.length,
      completed_tasks_count: deptCompleted.length,
      unread_count: deptDocs.filter((r) => !r.is_read).length,
      latest_doc: deptDocs[0] || null,
    };
  });

  return {
    generated_at: new Date().toISOString(),
    live_financials_updated_at: liveFinancialsUpdatedAt || (latestDay?.updated_at || ""),
    company_name: cfg.company_name || "NextAI",
    has_real_daily_financials: dailyMetrics.length > 0,
    latest_day: latestDay,
    previous_day: previousDay,
    period_totals: {
      ...totals,
      days_count: dailyMetrics.length,
      avg_roas: totals.ads_spend_vnd > 0 ? Number((totals.revenue_vnd / totals.ads_spend_vnd).toFixed(2)) : 0,
      avg_ads_to_rev_pct: totals.revenue_vnd > 0 ? Number(((totals.ads_spend_vnd / totals.revenue_vnd) * 100).toFixed(1)) : 0,
      profit_margin_pct: totals.revenue_vnd > 0 ? Number(((totals.est_net_profit_vnd / totals.revenue_vnd) * 100).toFixed(1)) : 0,
      net_margin_after_human_pct:
        totals.revenue_vnd > 0
          ? Number(((totals.net_profit_after_human_labor_vnd / totals.revenue_vnd) * 100).toFixed(1))
          : 0,
    },
    human_labor_summary: humanLaborSummary,
    daily_metrics: dailyMetrics,
    product_pnl: productPnl,
    seller_performance: sellerPerformance,
    pancake_7d: pancake7d,
    supply_chain_summary: supplyChainSummary,
    pending_decisions: escalations.filter((e) => e.status === "PENDING"),
    all_decisions: escalations,
    submitted_reports: submittedReports,
    unread_submitted_count: submittedReports.filter((r) => !r.is_read).length,
    department_rollup: departmentRollup,
  };
}
