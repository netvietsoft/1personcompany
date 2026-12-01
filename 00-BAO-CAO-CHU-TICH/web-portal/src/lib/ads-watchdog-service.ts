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

function loadWatchdogStore(): AdsWatchdogStore {
  return readJsonSafe<AdsWatchdogStore>(getWatchdogPath(), {
    schema_version: "1.0.0",
    enabled: true,
    auto_dispatch_on_time: true,
    timezone: "Asia/Ho_Chi_Minh (UTC+7)",
    grace_minutes: 15,
    last_heartbeat_at: "",
    heartbeat_count: 0,
    overdue_alerts_total: 0,
    runs: [],
    watchdog_logs: [],
  });
}

function saveWatchdogStore(store: AdsWatchdogStore): void {
  if (store.watchdog_logs.length > 60) {
    store.watchdog_logs = store.watchdog_logs.slice(0, 60);
  }
  if (store.runs.length > 90) {
    store.runs = store.runs.slice(0, 90);
  }
  writeJsonSafe(getWatchdogPath(), store);
}

function pushWatchdogLog(store: AdsWatchdogStore, level: "INFO" | "WARN" | "ACTION", message: string): void {
  const vn = getVietnamNow();
  store.watchdog_logs.unshift({ timestamp: vn.fullStr, level, message });
}

function resolveMarketingOwner(preferredIndex: number) {
  const cfg = getCompanyConfig();
  const mktDept =
    (cfg.departments_registry || []).find((d: any) => d.id === "orch-marketing") ||
    (cfg.departments_registry || []).find((d: any) => String(d.code || "").toUpperCase() === "MKT") ||
    (cfg.departments_registry || [])[0];
  const deptId = mktDept?.id || "orch-marketing";
  const deptName = mktDept?.name || "PHÒNG MARKETING";
  const agents = getAllAgentsMaster().filter((a) => a.department_id === deptId);
  const head = agents[0];
  const assigned = agents[preferredIndex] || agents[agents.length - 1] || head;
  return {
    department_id: deptId,
    department_name: deptName,
    head_title: head ? `Trưởng phòng ${deptName} (${head.display_name} · ${head.employee_code})` : `Trưởng phòng ${deptName}`,
    agent_id: assigned?.id || "MKT-AG-002",
    employee_code: assigned?.employee_code || "NV-AI-037",
    agent_name: assigned?.display_name || "Chuyên viên Ads AI",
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

async function fetchLiveMetaAdsToday(): Promise<{
  ok: boolean;
  spend: number;
  revenue: number;
  orders: number;
  messages: number;
  roas: number;
  date: string;
} | null> {
  const token = (process.env.META_ACCESS_TOKEN || "").trim();
  const rawAcc = (process.env.META_AD_ACCOUNT_ID || "").trim();
  if (!token || !rawAcc) return null;
  const accId = rawAcc.startsWith("act_") ? rawAcc : `act_${rawAcc}`;
  try {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), 5000);
    const url = `https://graph.facebook.com/v21.0/${accId}/insights?date_preset=today&fields=spend,impressions,clicks,actions,action_values&access_token=${encodeURIComponent(token)}`;
    const res = await fetch(url, { signal: ctrl.signal, cache: "no-store" });
    clearTimeout(timer);
    if (!res.ok) return null;
    const json = await res.json();
    const row = json?.data?.[0];
    if (!row) return null;
    const spend = Math.round(Number(row.spend || 0));
    const actions: any[] = Array.isArray(row.actions) ? row.actions : [];
    const actionVals: any[] = Array.isArray(row.action_values) ? row.action_values : [];
    const messages = Math.round(
      Number(
        actions.find((a) => a.action_type === "onsite_conversion.messaging_conversation_started_7d")?.value ||
          actions.find((a) => String(a.action_type || "").includes("messaging_first_reply"))?.value ||
          0
      )
    );
    const orders = Math.round(
      Number(
        actions.find((a) => a.action_type === "omni_purchase")?.value ||
          actions.find((a) => a.action_type === "purchase")?.value ||
          0
      )
    );
    const revenue = Math.round(
      Number(
        actionVals.find((a) => a.action_type === "omni_purchase")?.value ||
          actionVals.find((a) => a.action_type === "purchase")?.value ||
          0
      )
    );
    return {
      ok: true,
      spend,
      revenue,
      orders,
      messages,
      roas: spend > 0 ? Number((revenue / spend).toFixed(2)) : 0,
      date: row.date_start || getVietnamNow().dateStr,
    };
  } catch {
    return null;
  }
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
  const triggeredBy = opts.triggeredBy || "Watchdog Scheduler";
  const store = loadWatchdogStore();
  ensureDateSlotsInStore(store, dateStr);

  const runKey = `${dateStr}__${slotId}`;
  const run = store.runs.find((r) => r.run_key === runKey)!;

  // Gather REAL metrics from live Meta API (if mid-day/evening) + CHY daily financial history & P&L
  const hub = getChairmanExecutiveReportsHub();
  const liveMeta = slotId !== "ADS_0730" ? await fetchLiveMetaAdsToday() : null;
  const dailyRows = hub.daily_metrics || [];
  const refRow = dailyRows[0] || null;
  const prevRow = dailyRows[1] || null;
  const topWin = (hub.product_pnl || []).filter((p) => p.net_profit_vnd > 0).slice(0, 5);
  const topLose = [...(hub.product_pnl || [])].filter((p) => p.net_profit_vnd < 0).sort((a, b) => a.net_profit_vnd - b.net_profit_vnd).slice(0, 5);
  const sellers = hub.seller_performance || [];
  const pancake7d = hub.pancake_7d;

  let spend = 0;
  let revenue = 0;
  let orders = 0;
  let messages = 0;
  let roas = 0;
  let dataSource = "BUSINESS DATA (Lịch sử thật)";
  let refDate = refRow?.date || dateStr;

  if (liveMeta && liveMeta.ok && (liveMeta.spend > 0 || liveMeta.messages > 0)) {
    spend = liveMeta.spend;
    revenue = liveMeta.revenue;
    orders = liveMeta.orders;
    messages = liveMeta.messages;
    roas = liveMeta.roas;
    dataSource = "Meta Graph API LIVE (Hôm nay)";
    refDate = liveMeta.date;
  } else if (refRow) {
    // Use latest verified real day from daily_account_history.csv (for 07:30 = yesterday's full closing!)
    const basis = slotId === "ADS_0730" ? refRow : refRow;
    spend = basis.ads_spend_vnd;
    revenue = basis.revenue_vnd;
    orders = basis.orders;
    messages = basis.messages;
    roas = basis.roas;
    dataSource = `Dữ liệu thực CHY (${basis.date} · Meta Ads & Pancake POS)`;
    refDate = basis.date;
  }

  const estCogs = Math.round(revenue * 0.3);
  const estShip = orders * 25000;
  const estNet = revenue - spend - estCogs - estShip;
  const costPerMsg = messages > 0 ? Math.round(spend / messages) : 0;
  const adsToRevPct = revenue > 0 ? Number(((spend / revenue) * 100).toFixed(1)) : 0;

  // Build concrete, data-backed Action Plan ("Phương án & Giải pháp triển khai tiếp theo")
  const actionPlan: string[] = [];
  if (slotId === "ADS_0730") {
    if (topLose.length > 0) {
      actionPlan.push(
        `CẮT / SIẾT NGÂN SÁCH NGAY 08:00: Tạm dừng hoặc hạ 50% ngân sách nhóm mã đang lỗ nặng nhất (${topLose.slice(0, 3).map((x) => `${x.product} (${fmtVnd(x.net_profit_vnd)})`).join(", ")}).`
      );
    }
    if (topWin.length > 0) {
      actionPlan.push(
        `SCALE NGÂN SÁCH +20–30% CHO NHÓM LÃI DẪN ĐẦU: Dồn ngân sách sang ${topWin.slice(0, 3).map((x) => `${x.product} (+${fmtVnd(x.net_profit_vnd)}, ROAS ${x.est_real_roas}x)`).join(", ")}.`
      );
    }
    actionPlan.push(
      `ÉP TỶ LỆ HOÀN XUỐNG ≤17%: Duy trì kịch bản ưu đãi Chuyển khoản trước ≥75% (tỷ lệ hoàn chỉ 0,74% vs 36,33% COD) & áp tệp loại trừ 1.935 SĐT Bom/Hoàn cứng.`
    );
    actionPlan.push(
      `KHAI THÁC 0đ ADS: Giao Bộ phận Trực Page & Pancake gọi/nhắn lại ${pancake7d?.unclosed_unique_lead_phones || 37} SĐT để lại chưa chốt trong 7 ngày qua trước 11:00.`
    );
  } else if (slotId === "ADS_1200") {
    actionPlan.push(
      `ĐIỀU CHỈNH CA CHIỀU (12:30–18:00): Kiểm soát tốc độ đốt ngân sách (Pacing mục tiêu 45–55% vào 12:00); tắt ngay mọi Adset có giá/tin nhắn > 18.000đ hoặc chi > 400.000đ chưa ra SĐT.`
    );
    actionPlan.push(
      `NHÂN BẢN NHÓM RẺ CA SÁNG: Tăng +20% ngân sách cho các nhóm có giá/tin nhắn < 11.000đ & ROAS mục tiêu ≥ 3.0x${topWin.length ? ` (ưu tiên ${topWin.slice(0, 2).map((x) => x.product).join(", ")})` : ""}.`
    );
    actionPlan.push(
      `PHỐI HỢP TRỰC PAGE & KHO: Đảm bảo SLA phản hồi Inbox < 3 phút khung giờ vàng 12:00–14:00 & kiểm tồn kho size M/L trước khi đẩy ngân sách buổi tối.`
    );
    actionPlan.push(
      `ĐIỂM KIỂM TRA KẾ TIẾP: Đối soát lại toàn bộ đơn chốt & ROAS thực vào chốt sổ 20:00 tối nay.`
    );
  } else {
    actionPlan.push(
      `CHỐT SỔ CUỐI NGÀY & GIẢM ĐỐT BAN ĐÊM (20:30–23:59): Giữ nguyên ngân sách các nhóm ROAS ≥ 3.0x, hạ trần nhóm CPA cao trên 350.000đ/đơn để tránh lãng phí khung giờ khuya.`
    );
    if (topLose.length > 0) {
      actionPlan.push(
        `THAY CREATIVE / TẮT MẪU YẾU CHO NGÀY MAI: Lên 3–5 video/ảnh góc quay mới thay thế nhóm suy giảm (${topLose.slice(0, 3).map((x) => x.product).join(", ")}) và đẩy tệp Lookalike 4.166 khách VIP.`
      );
    }
    actionPlan.push(
      `ĐỒNG BỘ KHO & XƯỞNG SX: Rà soát tồn thực các Hot SKU bán mạnh hôm nay (${topWin.slice(0, 2).map((x) => x.product).join(", ") || "mã chủ lực"}), phát lệnh tái SX sớm trước khi cháy size.`
    );
    actionPlan.push(
      `KẾ HOẠCH 07:30 SÁNG MAI: Watchdog tự động đối soát toàn bộ đơn chốt cuối ngày trên Pancake POS + Viettel Post và tổng hợp báo cáo chốt ngày gửi Trưởng phòng kiểm tra.`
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

  const mdLines: string[] = [
    `# ${def.title.toUpperCase()} — ${def.short_label} (${dateStr})`,
    "",
    `- **Đơn vị lập báo cáo:** ${run.department_name}`,
    `- **Nhân sự AI thực hiện:** ${run.agent_name} (\`${run.employee_code}\`)`,
    `- **Khung giờ Watchdog quy định:** **${def.scheduled_time} (UTC+7)** · Thời điểm nộp: **${vn.fullStr}**`,
    `- **Nguồn dữ liệu đo thật:** ${dataSource} (Ngày dữ liệu tham chiếu: \`${refDate}\`)`,
    `- **Luồng phê duyệt bắt buộc:** \`Nhân sự AI nộp\` ➔ **\`Trưởng phòng kiểm tra & ký\`** ➔ **\`Trình Chủ tịch xem & duyệt\`**`,
    "",
    `## 1. TỔNG HỢP CHỈ SỐ ADS (${def.short_label.toUpperCase()})`,
    "",
    `| Hạng mục chỉ số | Giá trị đo thực tế | Đánh giá / Ngưỡng kiểm soát |`,
    `|---|---:|---|`,
    `| **Chi phí Ads** | **${fmtVnd(spend)}** | Trần mục tiêu ≤ 38% doanh thu |`,
    `| **Doanh thu ghi nhận** | **${fmtVnd(revenue)}** | ${prevRow ? `Ngày liền trước (${prevRow.date}): ${fmtVnd(prevRow.revenue_vnd)}` : "Theo dõi liên tục"} |`,
    `| **ROAS (Doanh thu / Ads)** | **${roas}x** | ${roas >= 3.0 ? "Tốt (Đạt ngưỡng Scale)" : roas >= 2.2 ? "Trung bình (Cần tối ưu)" : "Cảnh báo (Rà soát cắt lỗ)"} |`,
    `| **Tỷ lệ Ads / Doanh thu** | **${adsToRevPct}%** | ${adsToRevPct <= 35 ? "An toàn" : adsToRevPct <= 45 ? "Cận biên" : "Vượt trần — Cần siết ngay"} |`,
    `| **Tổng tin nhắn Inbox (Msg)** | **${messages.toLocaleString("vi-VN")} msg** | Giá/Tin nhắn: **${costPerMsg.toLocaleString("vi-VN")} đ** |`,
    `| **Tổng đơn chốt ghi nhận** | **${orders} đơn** | CPA/Đơn: **${orders > 0 ? Math.round(spend / orders).toLocaleString("vi-VN") : 0} đ** |`,
    `| **Ước tính Lãi ròng (sau Ads + GV 30% + Ship)** | **${estNet >= 0 ? "+" : ""}${fmtVnd(estNet)}** | Theo định mức vận hành chuẩn |`,
    "",
  ];

  if (pancake7d) {
    mdLines.push(
      `## 2. ĐỐI SOÁT PANCAKE POS & CHẤT LƯỢNG ĐƠN (7 NGÀY GẦN NHẤT · ${pancake7d.snapshot_date})`,
      "",
      `- **Tổng đơn xác nhận:** ${pancake7d.totals?.confirmed || 0} đơn (${fmtVnd(pancake7d.rev_totals?.confirmed || 0)}) · **Đã giao:** ${pancake7d.totals?.delivered || 0} đơn · **Đang giao:** ${pancake7d.totals?.in_transit || 0} đơn`,
      `- **Tỷ lệ hoàn toàn hệ thống:** **${pancake7d.global_return_rate_pct}%** (${pancake7d.totals?.returned || 0} đơn hoàn = ${fmtVnd(pancake7d.rev_totals?.returned || 0)})`,
      `- **ROAS thực ước tính sau hoàn:** **${pancake7d.est_real_roas}x** · **SĐT để lại chưa chốt:** **${pancake7d.unclosed_unique_lead_phones || 0} SĐT** (cần gọi chốt 0đ Ads)`,
      ""
    );
  }

  if (topWin.length > 0 || topLose.length > 0) {
    mdLines.push(`## 3. PHÂN HẠNG MÃ SẢN PHẨM ADS (NHÓM SCALE MẠNH VS NHÓM CẮT LỖ)`, "");
    if (topWin.length > 0) {
      mdLines.push(`### Top 5 Mã Đang Gánh Lãi (Ưu tiên giữ & tăng ngân sách)`, "");
      mdLines.push(`| Mã SP | Chi Ads | Chốt / Hoàn (% Hoàn) | ROAS thực | Lãi ròng (GV 30%) | Khuyến nghị |`);
      mdLines.push(`|---|---:|---|---:|---:|---|`);
      for (const w of topWin) {
        mdLines.push(`| **${w.product}** | ${fmtVnd(w.spend_vnd)} | ${w.confirmed} / ${w.returned} (${w.return_rate_pct}%) | ${w.est_real_roas}x | **+${fmtVnd(w.net_profit_vnd)}** | ${w.verdict} |`);
      }
      mdLines.push("");
    }
    if (topLose.length > 0) {
      mdLines.push(`### Top 5 Mã Đốt Ads Lỗ (Cảnh báo cắt / giảm ngay)`, "");
      mdLines.push(`| Mã SP | Chi Ads | Chốt / Hoàn (% Hoàn) | ROAS thực | Lỗ ròng (GV 30%) | Khuyến nghị |`);
      mdLines.push(`|---|---:|---|---:|---:|---|`);
      for (const l of topLose) {
        mdLines.push(`| **${l.product}** | ${fmtVnd(l.spend_vnd)} | ${l.confirmed} / ${l.returned} (${l.return_rate_pct}%) | ${l.est_real_roas}x | **${fmtVnd(l.net_profit_vnd)}** | ${l.verdict} |`);
      }
      mdLines.push("");
    }
  }

  if (sellers.length > 0) {
    mdLines.push(`## 4. HIỆU SUẤT NHÂN SỰ CHỐT ĐƠN TRỰC PAGE / PANCAKE`, "");
    mdLines.push(`| Nhân sự Sale | Đơn chốt | % Hoàn | % Thành công ròng | Doanh thu ước TC |`);
    mdLines.push(`|---|---:|---:|---:|---:|`);
    for (const s of sellers) {
      mdLines.push(`| **${s.seller}** | ${s.confirmed} | ${s.return_rate_pct}% | **${s.net_success_pct}%** | ${fmtVnd(s.rev_est_delivered_vnd)} |`);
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
    "ACTION",
    `[${def.short_label}] Agent ${run.agent_name} (${run.employee_code}) đã nộp báo cáo ${filename} (${punctuality}) ➔ Chờ Trưởng phòng kiểm tra.`
  );
  saveWatchdogStore(store);

  // Record mandatory 6-item Post-Task Compliance Log
  try {
    recordPostTaskCompliance({
      department_id: run.department_id,
      agent: `${run.employee_code}-${run.agent_name}`,
      task_id: `WD-${def.slot_id}-${dateStr}`,
      status: "COMPLETED",
      summary: `[Watchdog ${def.short_label}] Đã nộp ${filename} — Chờ Trưởng phòng kiểm tra & trình Chủ tịch`,
      memory: `Chi Ads ${fmtVnd(spend)}, Doanh thu ${fmtVnd(revenue)}, ROAS ${roas}x, ${orders} đơn. Đề xuất ${actionPlan.length} giải pháp triển khai tiếp theo.`,
      error: "NONE",
      lesson_learned: `Watchdog giữ kỷ luật báo cáo Ads đúng khung giờ ${def.scheduled_time} (${punctuality}).`,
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
    action_note: `[Watchdog ${def.short_label}] Đã lập ${filename} và chuyển Trưởng phòng kiểm tra.`,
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

export async function runAdsWatchdogTick(source = "AUTO_HEARTBEAT"): Promise<{
  checked_at: string;
  triggered_slots: string[];
  overdue_slots: string[];
}> {
  const vn = getVietnamNow();
  const store = loadWatchdogStore();
  ensureDateSlotsInStore(store, vn.dateStr);

  store.last_heartbeat_at = vn.fullStr;
  store.heartbeat_count = (store.heartbeat_count || 0) + 1;
  saveWatchdogStore(store);

  const triggeredSlots: string[] = [];
  const overdueSlots: string[] = [];
  const sysCtrl = getSystemControlState();

  if (store.enabled && !sysCtrl.emergency_stop) {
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
  }

  // Reload in case generateDailyAdsSlotReport modified store
  const fresh = loadWatchdogStore();
  fresh.last_heartbeat_at = vn.fullStr;
  fresh.heartbeat_count = store.heartbeat_count;
  saveWatchdogStore(fresh);

  return {
    checked_at: vn.fullStr,
    triggered_slots: triggeredSlots,
    overdue_slots: overdueSlots,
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

  // Compute next upcoming slot countdown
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
    },
    slots_config: DAILY_ADS_SLOTS,
    today_runs: todayRuns,
    history_runs: historyRuns,
    watchdog_logs: store.watchdog_logs.slice(0, 20),
  };
}

// Start a real in-process 60-second Watchdog scheduler timer so Agents NEVER miss 07:30, 12:00, 20:00!
export function ensureAdsWatchdogSchedulerStarted(): void {
  const g = globalThis as any;
  if (g.__nextaiAdsWatchdogTimer) return;
  // Initial check 3 seconds after server boot, then every 60 seconds
  setTimeout(() => {
    runAdsWatchdogTick("BOOT_WATCHDOG").catch(() => {});
  }, 3000);
  g.__nextaiAdsWatchdogTimer = setInterval(() => {
    runAdsWatchdogTick("TIMER_60S").catch(() => {});
  }, 60 * 1000);
}
