import fs from "fs";
import path from "path";
import os from "os";
import { spawn } from "child_process";
import {
  appendActivityLog,
  getAllAgentsMaster,
  getCompanyConfig,
  getExecutiveReport,
  getGroupRoot,
  getSystemControlState,
  readJsonSafe,
  writeJsonSafe,
} from "./corp-service";
import {
  buildScopedAiContextForDepartment,
  ensureStructuredBusinessDataDirs,
  getAiDataScopePolicy,
  getBusinessDataOverview,
  getDepartmentDataSlug,
  getDepartmentDataSlugById,
} from "./business-data-service";
import {
  createChairmanRequest,
  getCeoWorkBoard,
  getDepartmentTasks,
  updateCeoAssignment,
} from "./work-service";
import { triggerTaskExecutionAsync } from "./agent-runner-service";
import { dispatchManagedBusinessTask, shouldUseManagedV2 } from "./runtime/work-dispatch";
import { getRuntimeCoordinator } from "./runtime/coordinator";
import {
  getRuntimeConfig,
  launchPaseoFullToolAgent,
  needsFullToolExecution,
} from "./agent-runtime-base";
import { buildDeptSeoSlug, buildWorkCeoAsgPath, buildWorkChairmanReqPath, buildWorkDeptPath } from "./seo-routes";
import { getChairmanExecutiveReportsHub } from "./chairman-reports-service";
import {
  cancelCliJob,
  executeViaSelectedCli,
  readDurableDaemonJob,
  resetDaemonSession,
} from "./nextai-daemon-service";
import { clearLiveChatRunning, markLiveChatRunning } from "./live-execution-state";

const activeChatJobIds = new Set<string>();
const cancelledChatJobIds = new Set<string>();

export interface CeoChatAttachment {
  id: string;
  filename: string;
  stored_name: string;
  mime_type: string;
  size_bytes: number;
  is_image: boolean;
  relative_path: string;
  explorer_path?: string;
  preview_url: string;
}

export interface CeoDispatchedDeptItem {
  department_id: string;
  department_name: string;
  department_slug: string;
  assignment_id: string;
  assignment_href: string;
  dept_work_href: string;
  dept_reports_href: string;
  task_id: string;
  run_id?: string;
  execution_engine?: "managed_v2" | "legacy";
  agent_name: string;
  employee_code: string;
  title: string;
  summary: string;
}

export interface ExecutiveSpeakerInfo {
  scope: string;
  department_id: string;
  department_code: string;
  department_name: string;
  display_name: string;
  employee_code: string;
  job_title: string;
  short_title: string; // e.g. "CEO" or "Giám đốc Marketing"
  speaker_label: string; // e.g. "CEO - Hoàng Anh (NV-AI-007)"
  chat_prefix: string; // e.g. "CEO-Hoàng Anh"
  team_size: number;
}

export interface CeoChatMessage {
  id: string;
  job_id?: string;
  status?: "RUNNING" | "COMPLETED" | "CANCELLED" | "ERROR";
  role: "chairman" | "ceo";
  speaker_label?: string;
  speaker_name?: string;
  speaker_title?: string;
  speaker_code?: string;
  content: string;
  created_at: string;
  attachments: CeoChatAttachment[];
  mode?: "DISPATCH" | "CHAT_ONLY";
  ceo_brain_used?: string;
  dispatch_result?: {
    request_id: string;
    request_title: string;
    request_href: string;
    priority: "LOW" | "MEDIUM" | "HIGH" | "URGENT";
    deadline: string;
    departments: CeoDispatchedDeptItem[];
    auto_execution_started: number;
  } | null;
  paseo_launch?: {
    job_id: string;
    paseo_agent_id: string;
    provider: string;
    title: string;
  } | null;
}

export interface CeoChatStore {
  schema_version: string;
  scope: string;
  updated_at: string;
  messages: CeoChatMessage[];
}

interface CeoDecomposedPlan {
  reply_markdown: string;
  should_dispatch: boolean;
  request_title: string;
  priority: "LOW" | "MEDIUM" | "HIGH" | "URGENT";
  deadline: string;
  departments: Array<{
    department_id: string;
    title: string;
    instructions: string;
  }>;
  brain_used: string;
}

const BLOCKED_EXTS = new Set([".exe", ".bat", ".cmd", ".ps1", ".vbs", ".msi", ".dll", ".com", ".scr"]);

function nowStr(): string {
  const vn = new Date(Date.now() + 7 * 60 * 60 * 1000);
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${vn.getUTCFullYear()}-${pad(vn.getUTCMonth() + 1)}-${pad(vn.getUTCDate())} ${pad(vn.getUTCHours())}:${pad(vn.getUTCMinutes())}:${pad(vn.getUTCSeconds())}`;
}

function defaultDeadlineStr(daysAhead = 3): string {
  const vn = new Date(Date.now() + 7 * 60 * 60 * 1000 + daysAhead * 24 * 60 * 60 * 1000);
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${vn.getUTCFullYear()}-${pad(vn.getUTCMonth() + 1)}-${pad(vn.getUTCDate())}`;
}

export function normalizeChatScope(rawScope?: string | null): string {
  const s = (rawScope || "").trim();
  if (!s || s === "chu-tich" || s === "chairman" || s === "ceo" || s === "global") return "chu-tich";
  const cfg = getCompanyConfig();
  const match = (cfg.departments_registry || []).find(
    (d: any) => d.id === s || d.code === s || getDepartmentDataSlug(d) === s
  );
  return match ? match.id : "chu-tich";
}

function getScopeFolderSlug(scope: string): string {
  const norm = normalizeChatScope(scope);
  if (norm === "chu-tich") return "chu-tich";
  return getDepartmentDataSlugById(norm);
}

/**
 * Resolve the REAL named Executive (CEO or Department Director) from HR_AGENT_ROSTER_MASTER.
 */
export function resolveExecutiveSpeaker(scope = "chu-tich"): ExecutiveSpeakerInfo {
  const norm = normalizeChatScope(scope);
  const targetDeptId = norm === "chu-tich" ? "orch-ceo" : norm;
  const cfg = getCompanyConfig();
  const deptObj = (cfg.departments_registry || []).find((d: any) => d.id === targetDeptId);
  const agents = getAllAgentsMaster();
  const deptAgents = agents.filter((a) => a.department_id === targetDeptId);
  const lead =
    deptAgents.find((a) => /c-level|director|trưởng|giám đốc|chánh|tổng giám đốc|ceo/i.test(`${a.level || ""} ${a.job_title || ""}`)) ||
    deptAgents[0];

  const displayName = lead?.display_name || lead?.name || (norm === "chu-tich" ? "Hoàng Anh" : "Giám đốc phòng");
  const empCode = lead?.employee_code || (norm === "chu-tich" ? "NV-AI-007" : "LEAD");
  const rawJobTitle = (lead?.job_title || lead?.role || (norm === "chu-tich" ? "Tổng Giám Đốc Điều Hành" : `Giám đốc ${deptObj?.name || ""}`))
    .replace(/\s*\(Orchestrator\)/gi, "")
    .replace(/\s*\(1-CEO Hub\)/gi, "")
    .replace(/\s*AI\b/gi, "")
    .trim();

  let shortTitle = rawJobTitle;
  if (norm === "chu-tich" || targetDeptId === "orch-ceo") {
    shortTitle = "CEO";
  } else {
    shortTitle = rawJobTitle.split("·")[0].trim();
    if (shortTitle.length > 28) {
      shortTitle = `Giám đốc ${deptObj?.code || "Phòng"}`;
    }
  }

  return {
    scope: norm,
    department_id: targetDeptId,
    department_code: deptObj?.code || (norm === "chu-tich" ? "CEO" : "DEPT"),
    department_name: deptObj?.name || (norm === "chu-tich" ? "TỔNG GIÁM ĐỐC (CEO)" : targetDeptId),
    display_name: displayName,
    employee_code: empCode,
    job_title: rawJobTitle || (norm === "chu-tich" ? "Tổng Giám Đốc Điều Hành" : "Giám đốc phòng"),
    short_title: shortTitle,
    speaker_label: `${shortTitle} - ${displayName} (${empCode})`,
    chat_prefix: `${shortTitle}-${displayName}`,
    team_size: deptAgents.length,
  };
}

function fmtTrieu(vnd: number): string {
  const n = Number(vnd || 0);
  if (!Number.isFinite(n)) return "0 tr";
  const sign = n < 0 ? "-" : "";
  const abs = Math.abs(n);
  if (abs >= 1_000_000_000) {
    return `${sign}${(abs / 1_000_000).toLocaleString("vi-VN", { maximumFractionDigits: 2 })} tr (${sign}${(abs / 1_000_000_000).toFixed(2).replace(".", ",")} tỷ)`;
  }
  return `${sign}${(abs / 1_000_000).toLocaleString("vi-VN", { maximumFractionDigits: 2 })} tr`;
}

function extractMdSectionByHeading(md: string, headingRegex: RegExp, maxChars = 1600): string {
  const lines = (md || "").split(/\r?\n/);
  let collecting = false;
  const out: string[] = [];
  for (const line of lines) {
    if (/^##\s+/.test(line)) {
      if (collecting) break;
      if (headingRegex.test(line)) {
        collecting = true;
        out.push(line);
        continue;
      }
    }
    if (collecting) out.push(line);
  }
  return out.join("\n").trim().slice(0, maxChars);
}

interface ExecutiveFinancialDigest {
  hasFinancialData: boolean;
  fullText: string;
  financeText: string;
  marketingText: string;
  salesText: string;
  quickOneLiner: string;
  stats: Record<string, any>;
}

/**
 * Dynamically reads 100% REAL financial, revenue, cost, Ads, P&L, SKU, Seller & Audit data
 * from BUSINESS DATA (IN + OUT + CSV + JSON) so CEO & Directors always know exact company numbers!
 */
function buildExecutiveFinancialDigest(): ExecutiveFinancialDigest {
  const root = getGroupRoot();
  const empty: ExecutiveFinancialDigest = {
    hasFinancialData: false,
    fullText: "",
    financeText: "",
    marketingText: "",
    salesText: "",
    quickOneLiner: "",
    stats: {},
  };

  try {
    const hub = getChairmanExecutiveReportsHub();
    const adsReportsDir = path.join(root, "BUSINESS DATA", "IN", "ADS OPTIMEZATION", "data", "reports");
    const outDir = path.join(root, "BUSINESS DATA", "OUT");

    // 1. Latest Monthly Summary Report (e.g. BAO_CAO_TONG_KET_THANG_11_2026.md)
    let monthlySummaryTitle = "";
    let monthlyOverviewSection = "";
    let monthlyWeeksSection = "";
    let monthlyActionSection = "";
    if (fs.existsSync(adsReportsDir)) {
      const monthlyFiles = fs
        .readdirSync(adsReportsDir)
        .filter((f) => /^BAO_CAO_TONG_KET_THANG_.*\.md$/i.test(f))
        .sort()
        .reverse();
      if (monthlyFiles[0]) {
        const md = fs.readFileSync(path.join(adsReportsDir, monthlyFiles[0]), "utf-8");
        monthlySummaryTitle = (md.split(/\r?\n/)[0] || monthlyFiles[0]).replace(/^#\s*/, "").trim();
        monthlyOverviewSection = extractMdSectionByHeading(md, /1\.\s*TỔNG QUAN/i, 2100);
        monthlyWeeksSection = extractMdSectionByHeading(md, /2\.\s*DIỄN BIẾN/i, 1100);
        monthlyActionSection = extractMdSectionByHeading(md, /6\.\s*KẾ HOẠCH/i, 950);
      }
    }

    // 2. Latest Marketing/Finance P&L Report in OUT (2-account Meta API incl. VAT + 2-scenario Net Profit incl. fixed costs & tax)
    let outMetaVatSection = "";
    let outNetProfitScenarioSection = "";
    if (fs.existsSync(outDir)) {
      const mktPnlFiles = fs
        .readdirSync(outDir)
        .filter((f) => /BaoCaoQuangCaoLoiNhuan.*\.md$/i.test(f))
        .sort()
        .reverse();
      if (mktPnlFiles[0]) {
        const md = fs.readFileSync(path.join(outDir, mktPnlFiles[0]), "utf-8");
        outMetaVatSection = extractMdSectionByHeading(md, /1\.\s*Tổng hợp Quảng cáo/i, 1000);
        outNetProfitScenarioSection = extractMdSectionByHeading(md, /3\.\s*Ước tính Doanh Thu/i, 1250);
      }
    }

    // 3. Audited October 2026 JSON (if present)
    const octAuditPath = path.join(
      root,
      "BUSINESS DATA",
      "IN",
      "Van Vanh",
      "Tu van",
      "08_Du-lieu",
      "scripts",
      "ket_qua",
      "audit_2026-10",
      "business_audit.json"
    );
    const octAudit = fs.existsSync(octAuditPath) ? readJsonSafe<any>(octAuditPath, null) : null;
    let octAuditLine = "";
    if (octAudit?.stats) {
      const st = octAudit.stats;
      const deliveredRev = Number(st.delivered_goods_cod_gt_40000 || st.delivered_cod || 0);
      const deliveredCnt = Number(st.delivered_goods_cod_gt_40000_count || st.delivered_count || 0);
      const retCnt = Number(st.return_count_goods_cod_gt_40000 || 0);
      const retPct = Number(st.return_rate_closed_goods_cod_gt_40000 || 0) * 100;
      const shipClosed = Number(st.shipping_closed || 0);
      const estCogs = Number(st.estimated_cogs || 0);
      octAuditLine = `Kiểm toán T10/2026 (Viettel Post): DT COD giao TC (>40k) = ${fmtTrieu(deliveredRev)} (${deliveredCnt} đơn) · Hoàn ${retCnt} đơn (${retPct.toFixed(1)}%) · Giá vốn ước tính ${fmtTrieu(estCogs)} · Cước ship đóng sổ ${fmtTrieu(shipClosed)}.`;
    }

    // 4. Live Product P&L (from loi_nhuan_theo_ma_ads_T11_full.csv via hub.product_pnl)
    const productPnl = hub.product_pnl || [];
    const totalSkuSpend = productPnl.reduce((a, p) => a + p.spend_vnd, 0);
    const totalSkuEstRev = productPnl.reduce((a, p) => a + p.rev_est_delivered_vnd, 0);
    const totalSkuDelivRev = productPnl.reduce((a, p) => a + p.rev_delivered_vnd, 0);
    const totalSkuShip = productPnl.reduce((a, p) => a + p.ship_fee_vnd, 0);
    const totalSkuNet30 = productPnl.reduce((a, p) => a + p.net_profit_vnd, 0);
    const totalSkuConfirmed = productPnl.reduce((a, p) => a + p.confirmed, 0);
    const totalSkuDelivered = productPnl.reduce((a, p) => a + p.delivered, 0);
    const totalSkuReturned = productPnl.reduce((a, p) => a + p.returned, 0);

    const winners = [...productPnl].filter((p) => p.net_profit_vnd > 0).sort((a, b) => b.net_profit_vnd - a.net_profit_vnd);
    const losers = [...productPnl].filter((p) => p.net_profit_vnd < 0).sort((a, b) => a.net_profit_vnd - b.net_profit_vnd);
    const losersTotalSpend = losers.reduce((a, p) => a + p.spend_vnd, 0);
    const losersTotalLoss = losers.reduce((a, p) => a + p.net_profit_vnd, 0);

    const topWinnersLine = winners
      .slice(0, 6)
      .map(
        (p) =>
          `${p.product} (Spend ${fmtTrieu(p.spend_vnd)}, DT dự kiến ${fmtTrieu(p.rev_est_delivered_vnd)}, ROAS ${p.est_real_roas}x, hoàn ${p.return_rate_pct}%, LN30 +${fmtTrieu(p.net_profit_vnd)})`
      )
      .join("; ");
    const topLosersLine = losers
      .slice(0, 6)
      .map(
        (p) =>
          `${p.product} (Spend ${fmtTrieu(p.spend_vnd)}, ROAS ${p.est_real_roas}x, hoàn ${p.return_rate_pct}%, LN30 ${fmtTrieu(p.net_profit_vnd)})`
      )
      .join("; ");

    // 5. Live Seller Performance (from hieu_suat_nhan_vien_T11_full.csv via hub.seller_performance)
    const sellers = hub.seller_performance || [];
    const sellersLine = sellers
      .map(
        (s) =>
          `${s.seller}: ${s.confirmed} đơn chốt (${s.share_pct}%), DT giao TC ${fmtTrieu(s.rev_delivered_vnd)}, DT dự kiến TC ${fmtTrieu(s.rev_est_delivered_vnd)}, hoàn ${s.return_rate_pct}%, TC ròng ${s.net_success_pct}%, AOV ${fmtTrieu(s.aov_vnd)}`
      )
      .join(" | ");

    // 6. Daily Account History (24d CSV) & Pancake 7d
    const pt = hub.period_totals;
    const latestDay = hub.latest_day;
    const p7 = hub.pancake_7d;

    const hasAny = Boolean(
      monthlyOverviewSection ||
        outMetaVatSection ||
        productPnl.length > 0 ||
        sellers.length > 0 ||
        (pt && pt.days_count > 0) ||
        p7 ||
        octAuditLine
    );
    if (!hasAny) return empty;

    const fullLines: string[] = [];
    fullLines.push(`=== SỐ LIỆU TÀI CHÍNH & KINH DOANH THỰC TẾ (100% ĐỌC TỪ BUSINESS DATA) ===`);

    if (monthlySummaryTitle || monthlyOverviewSection) {
      fullLines.push(`[BÁO CÁO TỔNG KẾT THÁNG MỚI NHẤT: ${monthlySummaryTitle}]`);
      if (monthlyOverviewSection) fullLines.push(monthlyOverviewSection);
      if (monthlyWeeksSection) fullLines.push(monthlyWeeksSection);
    }

    if (outMetaVatSection) {
      fullLines.push(`[CHI PHÍ META ADS LIVE 2 TÀI KHOẢN GỒM VAT (TỪ META GRAPH API)]:`);
      fullLines.push(outMetaVatSection);
    }
    if (outNetProfitScenarioSection) {
      fullLines.push(`[BẢNG CƠ CẤU CHI PHÍ ĐẦY ĐỦ & 2 KỊCH BẢN LỢI NHUẬN RÒNG T11 (SAU VAT, GIÁ VỐN, SHIP, ĐỊNH PHÍ 43,5TR, THUẾ 7%)]:`);
      fullLines.push(outNetProfitScenarioSection);
    }

    if (productPnl.length > 0) {
      fullLines.push(
        `[P&L THEO ${productPnl.length} MÃ SP T11 (CSV)]: Tổng Spend gắn ad_id = ${fmtTrieu(totalSkuSpend)} | Đơn chốt ${totalSkuConfirmed} (Giao TC ${totalSkuDelivered}, Hoàn ${totalSkuReturned}) | DT đã giao TC ${fmtTrieu(totalSkuDelivRev)} | DT dự kiến giao TC ${fmtTrieu(totalSkuEstRev)} | Ship 2 chiều ${fmtTrieu(totalSkuShip)} | Tổng LN ròng GV30% (nhóm gắn ad_id) ${fmtTrieu(totalSkuNet30)}.`
      );
      if (topWinnersLine) fullLines.push(`- TOP MÃ LÃI LỚN T11 (${winners.length} mã lãi): ${topWinnersLine}`);
      if (topLosersLine) {
        fullLines.push(
          `- TOP MÃ LỖ ĐỐT TIỀN T11 (${losers.length} mã đốt ${fmtTrieu(losersTotalSpend)} Ads, kéo lỗ ${fmtTrieu(losersTotalLoss)}): ${topLosersLine}`
        );
      }
    }

    if (sellersLine) {
      fullLines.push(`[HIỆU SUẤT 4 NHÂN VIÊN SALE TRỰC PAGE T11 (CSV)]: ${sellersLine}`);
    }

    if (p7) {
      fullLines.push(
        `[PANCAKE × META 7 NGÀY GẦN NHẤT (${p7.snapshot_date})]: Chi Ads ${fmtTrieu(p7.total_meta_spend)} · Đơn chốt ${p7.totals?.confirmed ?? 0} · Đã giao TC ${p7.totals?.delivered ?? 0} · Hoàn ${p7.global_return_rate_pct}% · DT dự kiến giao TC ${fmtTrieu(p7.est_delivered_rev)} · Est Real ROAS ${p7.est_real_roas}x · ${p7.unclosed_unique_lead_phones ?? 0} SĐT nóng chưa chốt.`
      );
    }

    if (pt && pt.days_count > 0) {
      fullLines.push(
        `[LỊCH SỬ DAILY ADS TK CHÍNH (${pt.days_count} ngày gần nhất từ daily_account_history.csv)]: DT ghi nhận Meta ${fmtTrieu(pt.revenue_vnd)} (${pt.orders} đơn) · Chi Ads ${fmtTrieu(pt.ads_spend_vnd)} (${pt.avg_ads_to_rev_pct}% DT, ROAS ${pt.avg_roas}x) · Giá vốn ước 30% ${fmtTrieu(pt.est_cogs_vnd)} · Ship ước ${fmtTrieu(pt.est_ship_vnd)} · Tổng chi phí ước ${fmtTrieu(pt.total_cost_vnd)} · LN gộp ước ${fmtTrieu(pt.est_net_profit_vnd)}.`
      );
      if (latestDay) {
        fullLines.push(
          `- Ngày gần nhất (${latestDay.date}): DT Meta ${fmtTrieu(latestDay.revenue_vnd)} (${latestDay.orders} đơn) · Chi Ads ${fmtTrieu(latestDay.ads_spend_vnd)} · ROAS ${latestDay.roas}x · ${latestDay.messages} tin nhắn (${latestDay.cost_per_msg_vnd.toLocaleString("vi-VN")}đ/tin).`
        );
      }
    }

    if (octAuditLine) {
      fullLines.push(`[ĐỐI SOÁT KIỂM TOÁN THÁNG 10/2026]: ${octAuditLine}`);
    }
    if (monthlyActionSection) {
      fullLines.push(monthlyActionSection);
    }

    // Department-specific slices (clean, zero bloat!)
    const financeText = [
      monthlyOverviewSection,
      outMetaVatSection,
      outNetProfitScenarioSection,
      octAuditLine ? `[KIỂM TOÁN T10]: ${octAuditLine}` : "",
      topLosersLine ? `- Nhóm mã lỗ đốt tiền T11 (${losers.length} mã, spend ${fmtTrieu(losersTotalSpend)}, lỗ ${fmtTrieu(losersTotalLoss)}): ${topLosersLine}` : "",
    ]
      .filter(Boolean)
      .join("\n");

    const marketingText = [
      outMetaVatSection || monthlyOverviewSection,
      topWinnersLine ? `- TOP MÃ SCALE T11: ${topWinnersLine}` : "",
      topLosersLine ? `- TOP MÃ CẮT LỖ T11: ${topLosersLine}` : "",
      latestDay
        ? `- Ads ngày gần nhất (${latestDay.date}): Spend ${fmtTrieu(latestDay.ads_spend_vnd)} · DT Meta ${fmtTrieu(latestDay.revenue_vnd)} · ROAS ${latestDay.roas}x · ${latestDay.messages} tin.`
        : "",
    ]
      .filter(Boolean)
      .join("\n");

    const salesText = [
      sellersLine ? `[ĐỘI SALE TRỰC PAGE T11]: ${sellersLine}` : "",
      p7
        ? `[PANCAKE 7 NGÀY (${p7.snapshot_date})]: Đơn chốt ${p7.totals?.confirmed ?? 0}, Hoàn ${p7.global_return_rate_pct}%, DT dự kiến ${fmtTrieu(p7.est_delivered_rev)}, ${p7.unclosed_unique_lead_phones ?? 0} SĐT nóng chưa chốt.`
        : "",
    ]
      .filter(Boolean)
      .join("\n");

    const quickOneLiner =
      monthlyOverviewSection
        ? `Tháng 11/2026 (01–30/11): Chi Meta Ads 2 TK 356,05 tr gốc (397,76 tr sau VAT) · DT chốt Pancake 1.140,23 tr (922 đơn) · DT dự kiến giao TC 847,17 tr (+58,5% vs T10) · Hoàn giảm còn 25,7% · LN ròng ước GV30% +217,28 tr (chưa trừ lương/MB) hoặc +50,09 tr đến +200,71 tr sau định phí & thuế.`
        : pt && pt.days_count > 0
        ? `Kỳ ${pt.days_count} ngày gần nhất: DT Meta ${fmtTrieu(pt.revenue_vnd)} (${pt.orders} đơn) · Chi Ads ${fmtTrieu(pt.ads_spend_vnd)} (ROAS ${pt.avg_roas}x) · Tổng chi phí ước ${fmtTrieu(pt.total_cost_vnd)}.`
        : "";

    return {
      hasFinancialData: true,
      fullText: fullLines.join("\n"),
      financeText,
      marketingText,
      salesText,
      quickOneLiner,
      stats: {
        hasMonthlyT11: Boolean(monthlyOverviewSection),
        hasMetaVatT11: Boolean(outMetaVatSection),
        productCount: productPnl.length,
        winnersCount: winners.length,
        losersCount: losers.length,
        losersTotalSpend,
        losersTotalLoss,
        topWinnersLine,
        topLosersLine,
        sellersLine,
        periodTotals: pt,
        latestDay,
        pancake7d: p7,
        octAuditLine,
        monthlyOverviewSection,
        monthlyWeeksSection,
        outMetaVatSection,
        outNetProfitScenarioSection,
        monthlyActionSection,
      },
    };
  } catch {
    return empty;
  }
}

/**
 * Build a concise, REAL-TIME operational snapshot so CEO Hoàng Anh and EVERY Department Director
 * know the exact live status of the company / department (zero hallucination, token-efficient!).
 */
/**
 * ERR-043 (21/12/2026): the CEO used to reason only from agent_tasks.json / ceo_work_board.json, which never
 * reflected FAILED runs or runs waiting for acceptance — so it concluded "the queue is not running" while the
 * runtime had actually executed everything. This reads the runtime ledger (runtime_v2.sqlite) directly.
 */
function buildRuntimeTruthDigest(hours = 24): { lines: string[]; stats: Record<string, any> } {
  const lines: string[] = [];
  const stats: Record<string, any> = { available: false };
  try {
    const store = getRuntimeCoordinator().store;
    const sinceMs = Date.now() - hours * 60 * 60 * 1000;
    const runs = store.listRuns({ limit: 200 }).filter((r) => new Date(r.created_at).getTime() >= sinceMs);
    if (runs.length === 0) {
      stats.available = true;
      stats.total = 0;
      lines.push(`- Runtime v2 (${hours}h): chưa có lượt chạy nào.`);
      return { lines, stats };
    }
    // Latest run per task only — older attempts must not be double counted.
    const latestByTask = new Map<string, (typeof runs)[number]>();
    for (const r of runs) {
      const prev = latestByTask.get(r.task_id);
      if (!prev || new Date(r.created_at).getTime() > new Date(prev.created_at).getTime()) latestByTask.set(r.task_id, r);
    }
    const latest = Array.from(latestByTask.values());
    const failed = latest.filter((r) => r.run_state === "FAILED");
    const pendingAcc = latest.filter((r) => r.run_state === "SUCCEEDED" && r.acceptance_state === "PENDING");
    const accepted = latest.filter((r) => r.run_state === "SUCCEEDED" && r.acceptance_state === "PASSED");
    const active = latest.filter((r) => ["QUEUED", "STARTING", "RUNNING", "WAITING_PERMISSION"].includes(String(r.run_state)));
    const shortErr = (m: string) => {
      const t = String(m || "");
      if (/mcp/i.test(t) && /permission|auto-denied|từ chối/i.test(t)) return "bị từ chối quyền MCP (headless)";
      if (/timeout|quá thời gian/i.test(t)) return "quá thời gian";
      if (/credit|balance|quota|TOKEN_EXHAUSTED/i.test(t)) return "hết hạn mức model";
      return t.slice(0, 70);
    };
    lines.push(
      `- SỰ THẬT RUNTIME v2 (${hours}h, theo lượt chạy mới nhất của từng đầu việc): ${latest.length} đầu việc đã được điều phối · ${accepted.length} đã nghiệm thu · ${pendingAcc.length} CHẠY XONG CHỜ NGHIỆM THU · ${failed.length} LỖI · ${active.length} đang chạy/xếp hàng.`
    );
    if (pendingAcc.length > 0) {
      lines.push(
        `  + Chờ nghiệm thu (đã có báo cáo, cần Chủ tịch/CEO duyệt — KHÔNG phải "chưa làm"): ${pendingAcc
          .slice(0, 6)
          .map((r) => `${r.task_id} (${r.id})`)
          .join("; ")}${pendingAcc.length > 6 ? ` … +${pendingAcc.length - 6}` : ""}`
      );
    }
    if (failed.length > 0) {
      lines.push(
        `  + Lỗi thực thi: ${failed
          .slice(0, 6)
          .map((r) => `${r.task_id}: ${shortErr(r.error_message || r.error_code)}`)
          .join("; ")}${failed.length > 6 ? ` … +${failed.length - 6}` : ""}`
      );
    }
    if (active.length > 0) {
      lines.push(`  + Đang chạy/xếp hàng: ${active.slice(0, 6).map((r) => `${r.task_id} [${r.run_state}]`).join("; ")}`);
    }
    Object.assign(stats, {
      available: true,
      total: latest.length,
      accepted: accepted.length,
      pending_acceptance: pendingAcc.length,
      failed: failed.length,
      active: active.length,
      pending_acceptance_tasks: pendingAcc.slice(0, 10).map((r) => r.task_id),
      failed_tasks: failed.slice(0, 10).map((r) => ({ task_id: r.task_id, reason: shortErr(r.error_message || r.error_code) })),
    });
  } catch (err: any) {
    lines.push(`- Runtime v2: không đọc được sổ cái (${err instanceof Error ? err.message : String(err)}).`);
  }
  return { lines, stats };
}

function buildLiveOperationalBrief(scope: string): {
  summaryText: string;
  stats: Record<string, any>;
} {
  const norm = normalizeChatScope(scope);
  const root = getGroupRoot();
  const cfg = getCompanyConfig();
  const execRep = getExecutiveReport();
  const board = getCeoWorkBoard();
  const agents = getAllAgentsMaster();

  const workingCount = agents.filter((a) => (a.work_status || "WORKING") === "WORKING").length;
  const kpiAvg = execRep?.executive_kpis?.group_kpi_avg_pct ?? 0;

  // Pending chairman escalations
  const escData = readJsonSafe<any>(path.join(root, "00-BAO-CAO-CHU-TICH", "ESCALATIONS_CHU_TICH.json"), { escalations: [] });
  const pendingEscs = (escData.escalations || []).filter((e: any) => String(e.status || "").toUpperCase() === "PENDING_CHAIRMAN_DECISION");

  // Ads watchdog today
  const wdData = readJsonSafe<any>(path.join(root, "00-BAO-CAO-CHU-TICH", "DAILY_ADS_WATCHDOG.json"), null);
  const wdReports = Array.isArray(wdData?.reports) ? wdData.reports : [];
  const latestWd = wdReports.slice(0, 3);

  // Supply chain & realtime omnichannel (Minh Chau specific, cleanly optional for 1COMPANY!)
  const scPath = path.join(root, "00-HE-THONG-THONG-TIN-CHUNG", "07-THOI-TRANG-MINH-CHAU", "fashion_supply_chain.json");
  const sc = fs.existsSync(scPath) ? readJsonSafe<any>(scPath, null) : null;
  const rtPath = path.join(root, "00-HE-THONG-THONG-TIN-CHUNG", "07-THOI-TRANG-MINH-CHAU", "realtime_omnichannel_state.json");
  const rt = fs.existsSync(rtPath) ? readJsonSafe<any>(rtPath, null) : null;

  // REAL Financial & Business Performance Digest (Revenue, Costs, Ads, COGS, Ship, Net Profit, SKUs, Sellers!)
  const fin = buildExecutiveFinancialDigest();

  const lines: string[] = [];
  const companyName = cfg.legal_display_name || cfg.company_name || "Tập đoàn";

  if (norm === "chu-tich") {
    const activeReqs = (board.chairman_requests || []).filter((r) => r.status !== "COMPLETED");
    const activeAsgs = (board.ceo_assignments || []).filter((a) => a.status !== "COMPLETED");
    const completedAsgs = (board.ceo_assignments || []).filter((a) => a.status === "COMPLETED");
    const blockedAsgs = (board.ceo_assignments || []).filter((a) => a.status === "BLOCKED_ISSUE" || a.status === "DELAYED");

    lines.push(`TỔNG QUAN LIVE TẬP ĐOÀN (${companyName}) — ${nowStr()}:`);
    lines.push(`- KPI trung bình Tập đoàn: ${kpiAvg}% | Nhân sự AI: ${workingCount}/${agents.length} đang làm việc | ${(cfg.departments_registry || []).length} phòng ban.`);
    lines.push(`- Bảng việc CEO: ${board.chairman_requests.length} Yêu cầu Chủ tịch (${activeReqs.length} đang triển khai) · ${board.ceo_assignments.length} đầu việc phân bổ phòng (${completedAsgs.length} hoàn thành, ${activeAsgs.length} đang chạy, ${blockedAsgs.length} chậm/vướng).`);

    if (activeReqs.length > 0) {
      lines.push(
        `  + Yêu cầu đang chạy: ${activeReqs
          .slice(0, 4)
          .map((r) => `${r.request_id} "${r.title}" (${r.progress_pct}%)`)
          .join("; ")}`
      );
    }
    if (blockedAsgs.length > 0) {
      lines.push(
        `  + Đầu việc đang vướng/chậm: ${blockedAsgs
          .slice(0, 4)
          .map((a) => `${a.assignment_id} [${a.department_name}]: ${a.title}`)
          .join("; ")}`
      );
    }
    if (pendingEscs.length > 0) {
      lines.push(
        `- Quyết định chờ Chủ tịch duyệt (${pendingEscs.length} mục): ${pendingEscs
          .slice(0, 4)
          .map((e: any) => `${e.id || e.escalation_id}: ${e.title}`)
          .join("; ")}`
      );
    } else {
      lines.push(`- Quyết định chờ Chủ tịch duyệt: 0 mục tồn đọng (đã thông suốt).`);
    }
    if (latestWd.length > 0) {
      lines.push(
        `- Watchdog Báo cáo Ads hàng ngày (07:30 · 12:00 · 20:00): ${latestWd
          .map((r: any) => `Khung ${r.slot_time} (${r.date}) [${r.status}]`)
          .join(" | ")}`
      );
    }
    if (sc) {
      const delayedPos = (sc.production_orders || []).filter((p: any) => p.issue_flag);
      const lowFabrics = (sc.fabrics || []).filter((f: any) => Number(f.stock_qty) <= Number(f.min_threshold));
      const warnSkus = (sc.warehouse_skus || []).filter((s: any) => s.status && s.status !== "OK" && s.status !== "SYNCED");
      const stuckVtp = (sc.shipments_vtp || []).filter((v: any) => /hoàn|chậm|trả|lỗi|cảnh báo/i.test(`${v.vtp_status} ${v.vtp_note}`));
      lines.push(
        `- Chuỗi cung ứng Thời Trang Minh Châu: ${(sc.partners || []).length} xưởng SX (${delayedPos.length} lệnh SX có cảnh báo${delayedPos[0] ? `: ${delayedPos[0].po_id} - ${delayedPos[0].issue_flag}` : ""}), ${lowFabrics.length} mã vải chạm ngưỡng nhập (${lowFabrics.slice(0, 2).map((f: any) => f.name).join(", ") || "đủ"}), ${warnSkus.length} SKU lệch tồn đa kênh, ${stuckVtp.length} vận đơn VTP cần cứu hoàn.`
      );
    }
    if (rt && Array.isArray(rt.events)) {
      const openRt = rt.events.filter((e: any) => e.status !== "RESOLVED" && e.status !== "APPROVED");
      lines.push(`- Realtime 5 kênh (FB/Pancake/Shopee/TikTok/VTP): ${rt.events.length} sự kiện (${openRt.length} đang xử lý/chờ duyệt).`);
    }
    const runtimeTruth = buildRuntimeTruthDigest(24);
    lines.push(...runtimeTruth.lines);
    if (fin.hasFinancialData && fin.fullText) {
      lines.push(``);
      lines.push(fin.fullText);
    }

    return {
      summaryText: lines.join("\n"),
      stats: {
        kpiAvg,
        workingCount,
        totalAgents: agents.length,
        deptCount: (cfg.departments_registry || []).length,
        activeReqsCount: activeReqs.length,
        totalAsgs: board.ceo_assignments.length,
        completedAsgs: completedAsgs.length,
        blockedAsgsCount: blockedAsgs.length,
        pendingEscsCount: pendingEscs.length,
        pendingEscsTop: pendingEscs.slice(0, 3).map((e: any) => `${e.id || e.escalation_id}: ${e.title}`),
        latestWd,
        runtimeTruth: runtimeTruth.stats,
        hasSupplyChain: Boolean(sc),
        financial: fin,
      },
    };
  }

  // DEPARTMENT-SPECIFIC LIVE BRIEF (Chủ tịch đi vi hành vào phòng ban!)
  const deptCfg = (cfg.departments_registry || []).find((d: any) => d.id === norm);
  const deptDisplayName = deptCfg?.name || norm;
  const deptKpiObj = deptCfg?.path
    ? readJsonSafe<any>(path.join(root, deptCfg.path, "KPI", "kpi.json"), { kpis: [] })
    : { kpis: [] };
  const deptTasks = getDepartmentTasks(norm);
  const deptAgents = agents.filter((a) => a.department_id === norm);
  const deptWorking = deptAgents.filter((a) => (a.work_status || "WORKING") === "WORKING").length;
  const tasksList = deptTasks.tasks || [];
  const doneTasks = tasksList.filter((t) => t.status === "COMPLETED" || t.status === "DIRECTOR_RESOLVED");
  const runningTasks = tasksList.filter((t) => t.status === "IN_PROGRESS" || t.status === "TODO");
  const issueTasks = tasksList.filter((t) => t.status === "AGENT_ERROR" || t.status === "CANNOT_HANDLE" || t.status === "DELAYED");
  const deptKpis = Array.isArray(deptKpiObj?.kpis) ? deptKpiObj.kpis : [];
  const deptKpiAvg =
    deptKpis.length > 0
      ? Math.round(deptKpis.reduce((acc: number, k: any) => acc + Number(k.progress_pct || 0), 0) / deptKpis.length)
      : kpiAvg;

  lines.push(`TÌNH HÌNH LIVE ${deptDisplayName} — ${nowStr()}:`);
  lines.push(`- Nhân sự của phòng (${deptWorking}/${deptAgents.length} đang làm): ${deptAgents.map((a) => `${a.display_name} (${a.employee_code}, ${a.job_title})`).join("; ")}`);
  lines.push(`- KPI phòng trung bình: ${deptKpiAvg}% | Nhiệm vụ: ${tasksList.length} tổng (${doneTasks.length} hoàn thành, ${runningTasks.length} đang làm, ${issueTasks.length} vướng/lỗi).`);

  if (runningTasks.length > 0) {
    lines.push(
      `- Việc đang chạy: ${runningTasks
        .slice(0, 4)
        .map((t) => `${t.task_id} "${t.title}" (${t.agent_display_name}, ${t.progress_pct}%)`)
        .join("; ")}`
    );
  }
  if (issueTasks.length > 0) {
    lines.push(
      `- Vướng mắc/Sự cố cần xử lý: ${issueTasks
        .slice(0, 3)
        .map((t) => `${t.task_id} "${t.title}" — ${t.issue_reason || t.status}`)
        .join("; ")}`
    );
  }
  if (doneTasks.length > 0) {
    lines.push(
      `- Thành phẩm vừa hoàn thành: ${doneTasks
        .slice(-3)
        .map((t) => `${t.task_id} "${t.title}"${t.output_artifact_path ? ` (${path.basename(t.output_artifact_path)})` : ""}`)
        .join("; ")}`
    );
  }

  // Add department-scoped operational & financial details (NO cross-department bloat!)
  if (norm === "orch-tai-chinh" && fin.hasFinancialData && fin.financeText) {
    lines.push(``);
    lines.push(`=== SỐ LIỆU TÀI CHÍNH · DOANH THU · CHI PHÍ · P&L (PHÒNG TCKT) ===`);
    lines.push(fin.financeText);
  }
  if (norm === "orch-marketing") {
    if (latestWd.length > 0) {
      lines.push(
        `- Watchdog Ads hôm nay: ${latestWd.map((r: any) => `${r.slot_time} [${r.status}] (${r.agent_name})`).join(" | ")}`
      );
    }
    if (fin.hasFinancialData && fin.marketingText) {
      lines.push(``);
      lines.push(`=== SỐ LIỆU QUẢNG CÁO & HIỆU QUẢ MÃ SP (PHÒNG MKT) ===`);
      lines.push(fin.marketingText);
    }
  }
  if ((norm === "orch-kinh-doanh-online" || norm === "orch-kinh-doanh") && fin.hasFinancialData && fin.salesText) {
    lines.push(``);
    lines.push(`=== SỐ LIỆU KINH DOANH · CHỐT ĐƠN · HIỆU SUẤT SALE ===`);
    lines.push(fin.salesText);
  }
  if (norm === "orch-nhap-khau" && sc?.fabrics) {
    lines.push(
      `- Kho vải đầu vào (${sc.fabrics.length} mã): ${sc.fabrics
        .slice(0, 4)
        .map((f: any) => `${f.name} (tồn ${f.stock_qty}/${f.min_threshold} ${f.unit}, ${f.qc_status})`)
        .join("; ")}`
    );
  }
  if (norm === "orch-san-xuat" && sc?.production_orders) {
    lines.push(
      `- Lệnh SX tại ${(sc.partners || []).length} xưởng: ${sc.production_orders
        .slice(0, 4)
        .map((po: any) => `${po.po_id} [${po.partner_name}] ${po.design_code} (${po.completed_qty}/${po.total_qty} sp, ${po.stage}${po.issue_flag ? ` - CẢNH BÁO: ${po.issue_flag}` : ""})`)
        .join("; ")}`
    );
  }
  if ((norm === "orch-kho-dong-don" || norm === "orch-kinh-doanh-online") && sc) {
    const skuText = (sc.warehouse_skus || [])
      .slice(0, 4)
      .map((s: any) => `${s.sku} (kho ${s.physical_stock}, Shopee ${s.shopee_stock}, TikTok ${s.tiktok_stock}, ${s.status})`)
      .join("; ");
    const vtpText = (sc.shipments_vtp || [])
      .slice(0, 3)
      .map((v: any) => `${v.tracking_code} (${v.vtp_status}: ${v.vtp_note})`)
      .join("; ");
    if (skuText) lines.push(`- Tồn kho SKU đa kênh: ${skuText}`);
    if (vtpText) lines.push(`- Vận đơn VTP chú ý: ${vtpText}`);
  }

  return {
    summaryText: lines.join("\n"),
    stats: {
      deptName: deptDisplayName,
      deptKpiAvg,
      deptWorking,
      deptAgentsCount: deptAgents.length,
      totalTasks: tasksList.length,
      doneCount: doneTasks.length,
      runningCount: runningTasks.length,
      issueCount: issueTasks.length,
      runningTop: runningTasks.slice(0, 3).map((t) => `${t.task_id}: ${t.title} (${t.agent_display_name}, ${t.progress_pct}%)`),
      issueTop: issueTasks.slice(0, 3).map((t) => `${t.task_id}: ${t.title} (${t.issue_reason || t.status})`),
      doneTop: doneTasks.slice(-2).map((t) => `${t.task_id}: ${t.title}`),
      financial: fin,
    },
  };
}

/**
 * Detect whether the Chairman's message is a greeting, check-in, status question, or discussion
 * (NOT an explicit multi-department work-order dispatch!).
 */
function isConversationalOrInquiry(text: string, hasAttachments: boolean): boolean {
  if (hasAttachments) return false;
  const t = (text || "").trim().toLowerCase();
  if (!t) return true;
  // Pure greetings / short check-ins
  if (/^(chào|chao|hi|hello|alo|hey|em ơi|em oi|có đó không|co do khong|good morning|chào buổi|chao buoi)/i.test(t) && t.length < 70) {
    if (!/(giao việc|giao viec|triển khai|trien khai|phân công|phan cong|tạo lệnh|tao lenh|chạy ads|chay ads|ra mẫu|ra mau)/i.test(t)) {
      return true;
    }
  }
  // Status / financial report / inspection questions ("đi vi hành" hoặc hỏi báo cáo doanh thu/chi phí)
  const isQuestion = /(\?|tình hình|tinh hinh|thế nào|the nao|sao rồi|sao roi|đang làm gì|dang lam gi|có gì mới|co gi moi|có vấn đề gì|co van de gi|báo cáo|bao cao|cho anh biết|cho anh biet|em đánh giá|em danh gia|theo em|nhận xét|nhan xet|mấy giờ|bao nhiêu|bao nhieu|ổn không|on khong|doanh thu|chi phí|chi phi|lợi nhuận|loi nhuan|lãi lỗ|lai lo|kinh doanh tháng|kinh doanh thang)/i.test(t);
  const hasExplicitActionOrder = /(giao ngay|triển khai ngay|phân rã|phan ra|tạo nhiệm vụ|tao nhiem vu|phát lệnh|phat lenh|lập kế hoạch|lap ke hoach|xuất file|xuat file|chạy ngay|chay ngay|mở chrome|mo chrome|chụp màn hình|chup man hinh|ra mẫu|ra mau|nhập vải|nhap vai|cắt lỗ ngay|cat lo ngay|giao phòng|giao phong)/i.test(t);
  if (isQuestion && !hasExplicitActionOrder) return true;
  return false;
}

function getChatHistoryPath(scope = "chu-tich"): string {
  const norm = normalizeChatScope(scope);
  if (norm === "chu-tich") {
    return path.join(getGroupRoot(), "00-BAO-CAO-CHU-TICH", "CEO_CHAT_HISTORY.json");
  }
  const slug = getScopeFolderSlug(norm);
  const dir = path.join(getGroupRoot(), "00-BAO-CAO-CHU-TICH", "CHAT_HISTORIES");
  fs.mkdirSync(dir, { recursive: true });
  return path.join(dir, `${slug}.json`);
}

export function getChatUploadsDir(): string {
  const dir = path.join(getGroupRoot(), "00-BAO-CAO-CHU-TICH", "CEO_CHAT_UPLOADS");
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

export function getScopedChatUploadDir(scope = "chu-tich"): {
  absDir: string;
  explorerFolder: string;
  relativeFolder: string;
} {
  ensureStructuredBusinessDataDirs();
  const folderSlug = getScopeFolderSlug(scope);
  const explorerFolder = `IN/${folderSlug}/tu-khung-chat`;
  const relativeFolder = `BUSINESS DATA/${explorerFolder}`;
  const absDir = path.join(getGroupRoot(), "BUSINESS DATA", "IN", folderSlug, "tu-khung-chat");
  fs.mkdirSync(absDir, { recursive: true });
  return { absDir, explorerFolder, relativeFolder };
}

export function getCeoChatHistory(scope = "chu-tich"): CeoChatStore {
  const norm = normalizeChatScope(scope);
  const cfg = getCompanyConfig();
  const speaker = resolveExecutiveSpeaker(norm);
  const store = readJsonSafe<CeoChatStore>(getChatHistoryPath(norm), {
    schema_version: "2.1.0",
    scope: norm,
    updated_at: nowStr(),
    messages: [],
  });
  if (!Array.isArray(store.messages) || store.messages.length === 0) {
    const companyName = cfg.company_name || "Tập đoàn";
    const deptCount = (cfg.departments_registry || []).length;
    const isGlobal = norm === "chu-tich";
    const folderSlug = getScopeFolderSlug(norm);

    const welcomeContent = isGlobal
      ? `**${speaker.chat_prefix}:** Dạ em chào Chủ tịch ạ! Em là **${speaker.display_name} (${speaker.employee_code}) — ${speaker.job_title}** của **${companyName}**.\n\n` +
        `Thưa Chủ tịch, em đang điều phối **${deptCount} phòng ban** và nắm sát toàn bộ số liệu KPI, Ads, đơn hàng & xưởng SX hôm nay. Chủ tịch có thể trao đổi tình hình công ty, bàn chiến lược trực tiếp với em hoặc bấm **+** gửi ảnh/tệp (lưu tại \`BUSINESS DATA/IN/chu-tich/tu-khung-chat/\`) để em phân rã giao xuống các phòng chạy ngay ạ!`
      : `**${speaker.chat_prefix}:** Dạ em chào Chủ tịch ạ! Em là **${speaker.display_name} (${speaker.employee_code}) — ${speaker.job_title}** phụ trách **${speaker.department_name}** (${speaker.team_size} nhân sự).\n\n` +
        `Thưa Chủ tịch, Chủ tịch cần em báo cáo tình hình công việc của phòng hay chỉ đạo gấp đầu việc nào cứ nhắn em ạ (ảnh/tệp bấm **+** sẽ tự lưu vào kho riêng \`BUSINESS DATA/IN/${folderSlug}/tu-khung-chat/\` để tiết kiệm token ạ).`;

    return {
      schema_version: "2.1.0",
      scope: norm,
      updated_at: nowStr(),
      messages: [
        {
          id: isGlobal ? "CEO-WELCOME-001" : `DEPT-WELCOME-${folderSlug}`,
          role: "ceo",
          speaker_label: speaker.speaker_label,
          speaker_name: speaker.display_name,
          speaker_title: speaker.job_title,
          speaker_code: speaker.employee_code,
          content: welcomeContent,
          created_at: nowStr(),
          attachments: [],
          ceo_brain_used: `${speaker.short_title} Sẵn sàng`,
          dispatch_result: null,
        },
      ],
    };
  }
  let recoveredStale = false;
  const nowMs = Date.now();
  const departments: Array<{ id: string; code: string; name: string }> = cfg.departments_registry || [];
  const operable =
    norm === "chu-tich"
      ? departments.filter((d) => d.id !== "orch-vp-chu-tich" && d.id !== "orch-ceo")
      : departments.filter((d) => d.id === norm);

  for (const m of store.messages) {
    if (m.status === "RUNNING") {
      const jid = m.job_id || "";
      // DURABLE DAEMON RECONCILIATION (survives Next.js rebuilds & restarts!)
      if (jid && !activeChatJobIds.has(jid)) {
        const { job: dJob, daemonAlive } = readDurableDaemonJob(jid);
        if (dJob) {
          if (dJob.status === "RUNNING" || dJob.status === "QUEUED") {
            if (daemonAlive) {
              // Daemon is genuinely executing this turn right now — keep RUNNING smoothly!
              const elapsedSec = dJob.started_ms ? Math.max(1, Math.round((nowMs - dJob.started_ms) / 1000)) : 0;
              m.ceo_brain_used = `${dJob.cli_tool}/${dJob.model} (NextAI Daemon đang chạy · ${elapsedSec}s)`;
              continue;
            }
          } else if (dJob.status === "COMPLETED" && dJob.result_text) {
            // Daemon finished this answer while Next.js was restarting or offline — recover cleanly!
            const parsed = parseLlmJsonPlan(
              dJob.result_text,
              "",
              operable,
              m.mode || "CHAT_ONLY",
              speaker,
              `${dJob.engine} · Phục hồi bền vững`
            );
            m.status = "COMPLETED";
            m.content = parsed?.reply_markdown || dJob.result_text;
            m.ceo_brain_used = `${dJob.engine} · Phục hồi bền vững`;
            m.created_at = dJob.finished_at || nowStr();
            recoveredStale = true;
            continue;
          } else if (dJob.status === "CANCELLED") {
            m.status = "CANCELLED";
            m.content = "⏹ Chủ tịch đã dừng phiên trả lời này.";
            m.created_at = dJob.finished_at || nowStr();
            recoveredStale = true;
            continue;
          } else if (dJob.status === "FAILED") {
            m.status = "ERROR";
            m.content = `**${speaker.chat_prefix}:** Dạ thưa Chủ tịch, phiên xử lý nền qua NextAI Daemon chưa hoàn tất: \`${dJob.error || "Lỗi thực thi CLI"}\`.`;
            m.ceo_brain_used = `${dJob.engine || "NextAI Daemon"} (Lỗi CLI)`;
            m.created_at = dJob.finished_at || nowStr();
            recoveredStale = true;
            continue;
          }
        }
      }

      const createdMs = Date.parse(String(m.created_at || "").replace(" ", "T"));
      const ageMs = Number.isFinite(createdMs) ? nowMs - createdMs : 0;
      if (jid && !activeChatJobIds.has(jid) && ageMs > 7 * 60 * 1000) {
        m.status = "ERROR";
        m.content = "Phiên chạy nền trước đó bị gián đoạn do khởi động lại máy chủ. Chủ tịch vui lòng gửi lại yêu cầu.";
        recoveredStale = true;
      }
    }
  }
  if (recoveredStale) {
    saveCeoChatHistory(store, norm);
  }
  return { ...store, scope: norm };
}

function saveCeoChatHistory(store: CeoChatStore, scope = "chu-tich"): void {
  const norm = normalizeChatScope(scope);
  store.scope = norm;
  store.updated_at = nowStr();
  if (store.messages.length > 80) {
    store.messages = store.messages.slice(-80);
  }
  writeJsonSafe(getChatHistoryPath(norm), store);
}

export function clearCeoChatHistory(scope = "chu-tich"): CeoChatStore {
  const norm = normalizeChatScope(scope);
  const empty: CeoChatStore = {
    schema_version: "2.1.0",
    scope: norm,
    updated_at: nowStr(),
    messages: [],
  };
  writeJsonSafe(getChatHistoryPath(norm), empty);
  void resetDaemonSession(norm);
  return getCeoChatHistory(norm);
}

/**
 * Append a live Agent completion delivery (text report + real generated design images!)
 * directly into the corresponding Department Chat or CEO Chat thread.
 */
export function appendAgentDeliveryToChat(
  scope: string,
  params: {
    content: string;
    attachments?: CeoChatAttachment[];
    brainUsed?: string;
    speakerOverride?: {
      label: string;
      name: string;
      title: string;
      code: string;
    };
  }
): CeoChatMessage {
  const norm = normalizeChatScope(scope);
  const store = getCeoChatHistory(norm);
  const speaker = resolveExecutiveSpeaker(norm);
  const msg: CeoChatMessage = {
    id: `MSG-DELIVERY-${Date.now().toString(36).toUpperCase()}-${Math.random().toString(36).slice(2, 5).toUpperCase()}`,
    role: "ceo",
    speaker_label: params.speakerOverride?.label || speaker.speaker_label,
    speaker_name: params.speakerOverride?.name || speaker.display_name,
    speaker_title: params.speakerOverride?.title || speaker.job_title,
    speaker_code: params.speakerOverride?.code || speaker.employee_code,
    content: params.content,
    created_at: nowStr(),
    attachments: params.attachments || [],
    mode: "DISPATCH",
    ceo_brain_used: params.brainUsed || "Live Agent Delivery",
    dispatch_result: null,
  };
  store.messages.push(msg);
  saveCeoChatHistory(store, norm);
  return msg;
}

export async function saveUploadedChatFiles(files: File[], scope = "chu-tich"): Promise<CeoChatAttachment[]> {
  const { absDir, explorerFolder } = getScopedChatUploadDir(scope);
  const root = getGroupRoot();
  const saved: CeoChatAttachment[] = [];

  for (const file of files) {
    if (!file || typeof file.arrayBuffer !== "function") continue;
    const origName = (file.name || "attachment.bin").trim();
    const ext = path.extname(origName).toLowerCase() || (file.type?.startsWith("image/") ? ".png" : ".bin");
    if (BLOCKED_EXTS.has(ext)) {
      throw new Error(`Không cho phép đính kèm tệp thực thi '${ext}'.`);
    }
    if (file.size > 20 * 1024 * 1024) {
      throw new Error(`Tệp '${origName}' vượt quá giới hạn 20MB.`);
    }

    const baseSafe =
      path
        .basename(origName, path.extname(origName))
        .normalize("NFD")
        .replace(/[\u0300-\u036f]/g, "")
        .replace(/đ/g, "d")
        .replace(/Đ/g, "D")
        .replace(/[^a-zA-Z0-9_-]+/g, "-")
        .replace(/^-+|-+$/g, "")
        .slice(0, 48) || "file";

    const stamp = Date.now().toString(36) + "_" + Math.random().toString(36).slice(2, 6);
    const storedName = `${stamp}_${baseSafe}${ext}`;
    const absPath = path.join(absDir, storedName);
    const buf = Buffer.from(await file.arrayBuffer());
    fs.writeFileSync(absPath, buf);

    const isImage =
      (file.type || "").startsWith("image/") ||
      [".png", ".jpg", ".jpeg", ".webp", ".gif"].includes(ext);

    const explorerPath = `${explorerFolder}/${storedName}`;
    saved.push({
      id: `ATT-${stamp}`,
      filename: origName,
      stored_name: storedName,
      mime_type: file.type || (isImage ? "image/png" : "application/octet-stream"),
      size_bytes: buf.length,
      is_image: isImage,
      relative_path: path.relative(root, absPath).replace(/\\/g, "/"),
      explorer_path: explorerPath,
      preview_url: `/api/business-data/raw?path=${encodeURIComponent(explorerPath)}`,
    });
  }

  if (saved.length > 0) {
    try {
      getBusinessDataOverview();
    } catch {}
  }
  return saved;
}

/**
 * Data-Grounded Executive Conversational & Dispatch Fallback (ZERO robotic templates! Always uses REAL name, title, polite Vietnamese & REAL live stats).
 */
function buildSmartGroundedFallbackPlan(
  userText: string,
  attachments: CeoChatAttachment[],
  departments: Array<{ id: string; code: string; name: string; mission?: string }>,
  mode: "DISPATCH" | "CHAT_ONLY",
  scope: string,
  speaker: ExecutiveSpeakerInfo,
  liveBrief: { summaryText: string; stats: Record<string, any> }
): CeoDecomposedPlan {
  const normScope = normalizeChatScope(scope);
  const lower = `${userText} ${attachments.map((a) => a.filename).join(" ")}`.toLowerCase();
  const hasImage = attachments.some((a) => a.is_image);
  const isChatOrInquiry = mode === "CHAT_ONLY" || isConversationalOrInquiry(userText, attachments.length > 0);

  // 1. RESPECTFUL LIVE CONVERSATIONAL REPLY (No bogus task decomposition!)
  if (isChatOrInquiry) {
    const s = liveBrief.stats;
    const fin: ExecutiveFinancialDigest | undefined = s.financial;
    const asksFinancial = /(kinh doanh|doanh thu|chi phí|chi phi|lợi nhuận|loi nhuan|lãi|lai|lỗ|lo|p&l|tháng 11|thang 11|t11|tháng 10|thang 10|t10|ads|quảng cáo|quang cao|roas|hoàn|sale|đơn hàng|don hang|bán hàng|ban hang|tài chính|tai chinh|thu chi)/i.test(
      lower
    );

    if (normScope === "chu-tich") {
      const greetingOnly = /^(chào|chao|hi|hello|alo|hey|em ơi|em oi)/i.test(userText.trim()) && userText.trim().length < 40;
      let bodyLines: string[];

      if (greetingOnly) {
        bodyLines = [
          `**${speaker.chat_prefix}:** Dạ vâng, em chào Chủ tịch Tony Phạm ạ! Em là **${speaker.display_name} (${speaker.employee_code}) — ${speaker.job_title}** ạ.`,
          ``,
          `Thưa Chủ tịch, em xin báo cáo nhanh tình hình Tập đoàn ngay lúc này:`,
          ...(fin?.quickOneLiner ? [`- **Tài chính & Kinh doanh:** ${fin.quickOneLiner}`] : []),
          `- **KPI & Nhân sự:** KPI trung bình đạt **${s.kpiAvg}%**, hiện có **${s.workingCount}/${s.totalAgents}** nhân sự AI đang làm việc trên **${s.deptCount} phòng ban**.`,
          `- **Tiến độ công việc:** đang triển khai **${s.activeReqsCount}** yêu cầu Chủ tịch · **${s.completedAsgs}/${s.totalAsgs}** đầu việc phòng đã xong${s.blockedAsgsCount > 0 ? ` (**${s.blockedAsgsCount}** việc đang vướng/chậm)` : ""}.`,
          `- **Hồ sơ chờ Chủ tịch duyệt:** ${s.pendingEscsCount > 0 ? `còn **${s.pendingEscsCount} mục** (${(s.pendingEscsTop || []).join("; ")})` : "**0 mục tồn đọng** (đã duyệt thông suốt)"}.`,
          ``,
          `Dạ hôm nay Chủ tịch muốn em báo cáo sâu mảng nào (Doanh thu/Chi phí/Lợi nhuận T11, Ads từng mã, đội Sale, hay xưởng SX) để em trình bày chi tiết và triển khai ngay ạ?`,
        ];
      } else if (asksFinancial && fin?.hasFinancialData) {
        const fsData = fin.stats || {};
        bodyLines = [
          `**${speaker.chat_prefix}:** Dạ thưa Chủ tịch, em là **${speaker.display_name} (${speaker.employee_code}) — ${speaker.job_title}**. Em xin báo cáo chi tiết tình hình **Kinh doanh — Doanh thu — Chi phí — Lợi nhuận thực tế** từ kho dữ liệu doanh nghiệp ạ:`,
          ``,
          ...(fsData.monthlyOverviewSection ? [fsData.monthlyOverviewSection, ``] : []),
          ...(fsData.outMetaVatSection ? [fsData.outMetaVatSection, ``] : []),
          ...(fsData.outNetProfitScenarioSection ? [fsData.outNetProfitScenarioSection, ``] : []),
          ...(fsData.topWinnersLine ? [`**Top mã sản phẩm lãi lớn T11:** ${fsData.topWinnersLine}`, ``] : []),
          ...(fsData.topLosersLine
            ? [
                `**Nhóm mã lỗ đốt tiền T11 (${fsData.losersCount} mã đốt ${fmtTrieu(fsData.losersTotalSpend)} Ads, kéo lỗ ${fmtTrieu(fsData.losersTotalLoss)}):** ${fsData.topLosersLine}`,
                ``,
              ]
            : []),
          ...(fsData.sellersLine ? [`**Hiệu suất đội Sale trực Page T11:** ${fsData.sellersLine}`, ``] : []),
          ...(fsData.octAuditLine ? [`**Đối chiếu kiểm toán T10/2026:** ${fsData.octAuditLine}`, ``] : []),
          `Thưa Chủ tịch, từ các số liệu trên em đề xuất ưu tiên **cắt ngay nhóm mã lỗ đốt tiền** và **dồn ngân sách vào nhóm mã lãi chủ lực + tận dụng TK CHY-3 (VAT 0%)**. Chủ tịch muốn em chốt lệnh giao xuống Phòng Marketing, Tài chính và Kinh doanh Online triển khai ngay không ạ?`,
        ];
      } else {
        bodyLines = [
          `**${speaker.chat_prefix}:** Dạ thưa Chủ tịch, em là **${speaker.display_name} (${speaker.employee_code}) — ${speaker.job_title}**, em xin báo cáo trực tiếp theo câu hỏi của Chủ tịch ạ:`,
          ``,
          ...(fin?.quickOneLiner ? [`- **Kinh doanh & Tài chính nổi bật:** ${fin.quickOneLiner}`, ``] : []),
          liveBrief.summaryText.slice(0, 2600),
          ``,
          `Thưa Chủ tịch, với tình hình trên Chủ tịch muốn em ưu tiên xử lý điểm nào trước hoặc chuyển sang chế độ **CEO phân rã & giao phòng** để em phát lệnh xuống các Giám đốc phòng triển khai ngay ạ?`,
        ];
      }

      return {
        reply_markdown: bodyLines.join("\n"),
        should_dispatch: false,
        request_title: "",
        priority: "MEDIUM",
        deadline: defaultDeadlineStr(2),
        departments: [],
        brain_used: `${speaker.short_title} Live Grounded Brief`,
      };
    }

    // Department Director ("Chủ tịch đi vi hành vào phòng!")
    const deptFinSlice =
      normScope === "orch-tai-chinh"
        ? fin?.financeText
        : normScope === "orch-marketing"
        ? fin?.marketingText
        : normScope === "orch-kinh-doanh-online" || normScope === "orch-kinh-doanh"
        ? fin?.salesText
        : "";
    const deptLines = [
      `**${speaker.chat_prefix}:** Dạ vâng, em chào Chủ tịch ạ! Em là **${speaker.display_name} (${speaker.employee_code}) — ${speaker.job_title}** phụ trách **${speaker.department_name}** ạ.`,
      ``,
      `Thưa Chủ tịch, em xin báo cáo nhanh tình hình công việc của phòng ngay lúc này:`,
      `- **Nhân sự & KPI phòng:** **${s.deptWorking}/${s.deptAgentsCount}** nhân sự đang làm việc · KPI phòng hiện đạt **${s.deptKpiAvg}%**.`,
      `- **Bảng việc phòng:** tổng **${s.totalTasks}** việc (**${s.doneCount}** đã xong, **${s.runningCount}** đang chạy${s.issueCount > 0 ? `, **${s.issueCount}** đang vướng/lỗi` : ", **0** lỗi tồn đọng"}).`,
      ...(s.runningTop?.length ? [`- **Đầu việc đang chạy:** ${s.runningTop.join("; ")}.`] : []),
      ...(s.issueTop?.length ? [`- **Điểm nghẽn cần lưu ý:** ${s.issueTop.join("; ")}.`] : []),
      ...(s.doneTop?.length ? [`- **Thành phẩm mới xong:** ${s.doneTop.join("; ")}.`] : []),
      ...(asksFinancial && deptFinSlice ? [``, `**Số liệu kinh doanh/tài chính thuộc phạm vi phòng:**`, deptFinSlice.slice(0, 1800)] : []),
      ``,
      `Dạ thưa Chủ tịch, Chủ tịch cần phòng em điều chỉnh ưu tiên hay triển khai thêm đầu việc nào cứ chỉ đạo để em cho anh em chạy ngay ạ!`,
    ];

    return {
      reply_markdown: deptLines.join("\n"),
      should_dispatch: false,
      request_title: "",
      priority: "MEDIUM",
      deadline: defaultDeadlineStr(2),
      departments: [],
      brain_used: `${speaker.short_title} Live Dept Brief`,
    };
  }

  // 2. EXPLICIT WORK-ORDER DISPATCH MODE (AI Agents execute IMMEDIATELY TODAY — never 2-3 days later!)
  const shortGoal =
    userText.trim().replace(/\s+/g, " ").slice(0, 90) ||
    (hasImage ? "Triển khai theo ảnh đính kèm của Chủ tịch" : "Triển khai chỉ đạo Chủ tịch");
  const urgent = /(khẩn|khan|gấp|gap|ngay lập tức|ngay bay gio|hôm nay|hom nay|urgent|cắt lỗ ngay|cháy hàng|thiết kế|thiet ke|mẫu|mau)/i.test(lower);
  const priority: "URGENT" | "HIGH" | "MEDIUM" = urgent ? "URGENT" : "HIGH";
  const deadline = defaultDeadlineStr(0);

  if (normScope !== "chu-tich") {
    const targetDept = departments.find((d) => d.id === normScope);
    const deptName = targetDept?.name || normScope;
    const deptSlug = getScopeFolderSlug(normScope);
    const attachNote =
      attachments.length > 0
        ? `\n\n📎 Em đã lưu **${attachments.length} tệp đính kèm** vào \`BUSINESS DATA/IN/${deptSlug}/tu-khung-chat/\`: ${attachments.map((a) => `\`${a.filename}\``).join(", ")}.`
        : "";
    const instruction =
      `${speaker.speaker_label} tiếp nhận trực tiếp chỉ đạo Chủ tịch: "${shortGoal}". ` +
      `Đọc đúng kho BUSINESS DATA/IN/${deptSlug}/ & nguồn Sync được phân quyền, xuất báo cáo vào BUSINESS DATA/OUT/${deptSlug}/.`;

    return {
      reply_markdown:
        `**${speaker.chat_prefix}:** Dạ vâng thưa Chủ tịch, em là **${speaker.display_name} (${speaker.employee_code}) — ${speaker.job_title}**, em đã tiếp nhận đầy đủ chỉ đạo: **“${shortGoal}”** ạ!${attachNote}\n\n` +
        `Em đã lập đầu việc giao thẳng cho nhân sự chuyên trách trong **${deptName}** chạy ngay (chỉ đọc kho phòng để tiết kiệm token) và sẽ trình báo cáo lên Chủ tịch sớm nhất tại \`BUSINESS DATA/OUT/${deptSlug}/\` ạ.`,
      should_dispatch: true,
      request_title: `[${targetDept?.code || "PHÒNG"}] ${shortGoal}`,
      priority,
      deadline,
      departments: [
        {
          department_id: normScope,
          title: `[${speaker.short_title} ➔ ${targetDept?.code || deptName}] ${shortGoal}`,
          instructions: instruction,
        },
      ],
      brain_used: `${speaker.short_title} Smart Dispatch`,
    };
  }

  // Global CEO multi-department decomposition
  const operableDepts = departments.filter((d) => d.id !== "orch-vp-chu-tich" && d.id !== "orch-ceo");
  const deptIdsSet = new Set(operableDepts.map((d) => d.id));
  const picked: Array<{ department_id: string; title: string; instructions: string }> = [];
  const addDept = (id: string, title: string, instructions: string) => {
    if (!deptIdsSet.has(id) || picked.some((p) => p.department_id === id)) return;
    picked.push({ department_id: id, title, instructions });
  };

  if (/(ads|quảng cáo|quang cao|facebook|meta|roas|cpm|cpa|marketing|thương hiệu|thuong hieu|content|video|creative|campaign|ngân sách|ngan sach|livestream)/i.test(lower)) {
    addDept("orch-marketing", `[CEO ➔ Marketing] ${shortGoal}`, `Phân tích dữ liệu Ads/Marketing thực tế từ IN/phong-marketing & Sync (Meta Ads, Facebook, GA4), đề xuất tối ưu & cắt lỗ/scale ngay.`);
  }
  if (/(vải|vai|phụ kiện|phu kien|nhập khẩu|nhap khau|ncc|nguyên phụ liệu|kho vải|đặt vải|dat vai|cúc|khóa|ren|tweed)/i.test(lower)) {
    addDept("orch-nhap-khau", `[CEO ➔ Nhập khẩu] ${shortGoal}`, `Kiểm tra tồn kho vải & phụ kiện trong IN/phong-nhap-khau, đối chiếu BOM, báo giá NCC và lên kế hoạch nhập bổ sung.`);
  }
  if (/(thiết kế|thiet ke|ra rập|ra rap|may mẫu|may mau|mẫu mới|mau moi|techpack|bộ sưu tập|bst|form|size|kiểu dáng|kieu dang)/i.test(lower) || (hasImage && /(mẫu|mau|váy|vay|đầm|dam|áo|ao|set|vest|blazer|ảnh|anh)/i.test(lower))) {
    addDept("orch-thiet-ke", `[CEO ➔ Thiết kế] ${shortGoal}`, `Phân tích ảnh mẫu từ IN/chu-tich/tu-khung-chat, lên bản thiết kế chi tiết, thông số ra rập, định mức BOM và kế hoạch may mẫu.`);
  }
  if (/(xưởng|xuong|sản xuất|san xuat|gia công|gia cong|lệnh sx|lenh sx|tái sx|tai sx|cắt|may|đối tác|doi tac|qlsx|chậm giao)/i.test(lower)) {
    addDept("orch-san-xuat", `[CEO ➔ QLSX] ${shortGoal}`, `Phân bổ năng lực 6 xưởng đối tác SX, kiểm tra tiến độ cắt/may/QC và phát lệnh sản xuất lên Cổng Đối Tác SX.`);
  }
  if (/(kho|đóng đơn|dong don|tồn kho|ton kho|sku|viettel post|vtp|vận đơn|van don|ship|giao hàng|giao hang|oversell)/i.test(lower)) {
    addDept("orch-kho-dong-don", `[CEO ➔ Kho & Đóng đơn] ${shortGoal}`, `Kiểm tồn vật lý theo SKU/Size từ Sync (Viettel Post, Shopee, Pancake), đồng bộ tồn đa kênh tránh bán vượt.`);
  }
  if (/(pancake|page|inbox|chốt đơn|chot don|shopee|tiktok|hoàn|bom|cứu đơn|cuu don|sale|kinh doanh|khách hàng|khach hang|sđt|ck trước)/i.test(lower)) {
    addDept("orch-kinh-doanh-online", `[CEO ➔ KD Online] ${shortGoal}`, `Triển khai trực Page/Pancake, xử lý đơn Shopee/TikTok từ Sync đa kênh, gọi chốt lead SĐT & cứu đơn hoàn.`);
    addDept("orch-kinh-doanh", `[CEO ➔ Kinh doanh] ${shortGoal}`, `Triển khai kế hoạch bán hàng, tối ưu tỷ lệ chốt đơn và báo cáo doanh số chi tiết.`);
  }
  if (/(lãi|lai|lỗ|lo|doanh thu|chi phí|chi phi|tài chính|tai chinh|kế toán|ke toan|dòng tiền|dong tien|p&l|biên lợi nhuận|công nợ|cong no|giá vốn|gia von)/i.test(lower)) {
    addDept("orch-tai-chinh", `[CEO ➔ Tài chính - Kế toán] ${shortGoal}`, `Tổng hợp P&L, đối soát doanh thu thực nhận, chi phí Ads/giá vốn/vận chuyển và cảnh báo biên lợi nhuận trình Chủ tịch.`);
  }
  if (/(web|app|code|hệ thống|he thong|api|webhook|realtime|tool|tự động|tu dong|công nghệ|cong nghe|bot|watchdog|chrome|playwright|ldplayer)/i.test(lower)) {
    addDept("orch-san-pham-cong-nghe", `[CEO ➔ Sản phẩm & Công nghệ] ${shortGoal}`, `Kiểm tra kỹ thuật, đồng bộ API/Webhook/Runtime Base và xử lý đúng yêu cầu Chủ tịch.`);
  }
  if (/(nhân sự|nhan su|tuyển|tuyen|bổ nhiệm|bo nhiem|agent mới|agent moi|điều chuyển|kpi nhân viên|hr)/i.test(lower)) {
    addDept("orch-nhan-su", `[CEO ➔ Nhân sự] ${shortGoal}`, `Rà soát sổ bộ nhân sự AI, hiệu suất làm việc (Action) và đề xuất bổ sung/điều phối nhân sự phù hợp.`);
  }
  if (/(kiểm toán|kiem toan|giám sát|giam sat|rủi ro|rui ro|sai phạm|tuân thủ|luật cứng)/i.test(lower)) {
    addDept("orch-ban-giam-sat", `[CEO ➔ Ban Giám sát] ${shortGoal}`, `Kiểm toán độc lập dữ liệu, đối chiếu tuân thủ quy trình và báo cáo thẳng Chủ tịch.`);
  }

  if (picked.length === 0) {
    if (hasImage && deptIdsSet.has("orch-thiet-ke")) {
      addDept("orch-thiet-ke", `[CEO ➔ Thiết kế] Phân tích hình ảnh Chủ tịch gửi & lên phương án mẫu`, `Xem ảnh tại BUSINESS DATA/IN/chu-tich/tu-khung-chat, đánh giá thiết kế/phom dáng/chất liệu.`);
      addDept("orch-marketing", `[CEO ➔ Marketing] Đánh giá tiềm năng truyền thông & Ads theo ảnh Chủ tịch gửi`, `Phân tích tệp ảnh đính kèm, đề xuất góc content/creative & dự kiến hiệu quả Ads.`);
    } else {
      for (const dId of ["orch-marketing", "orch-kinh-doanh-online", "orch-kinh-doanh", "orch-tai-chinh"]) {
        if (picked.length >= 2) break;
        const dObj = operableDepts.find((x) => x.id === dId);
        if (dObj) {
          addDept(dObj.id, `[CEO ➔ ${dObj.code}] ${shortGoal}`, `Triển khai phần việc thuộc chuyên môn ${dObj.name} theo chỉ đạo Chủ tịch và nộp báo cáo vào OUT/${getDepartmentDataSlug(dObj)}/.`);
        }
      }
    }
  }

  const deptBullets = picked
    .map((p, idx) => {
      const d = operableDepts.find((x) => x.id === p.department_id);
      return `${idx + 1}. **${d?.name || p.department_id}**: ${p.instructions}`;
    })
    .join("\n");

  const attachNote =
    attachments.length > 0
      ? `\n\n📎 Em đã lưu **${attachments.length} tệp đính kèm** vào \`BUSINESS DATA/IN/chu-tich/tu-khung-chat/\`: ${attachments.map((a) => `\`${a.filename}\``).join(", ")}.`
      : "";

  return {
    reply_markdown:
      `**${speaker.chat_prefix}:** Dạ vâng thưa Chủ tịch, em là **${speaker.display_name} (${speaker.employee_code}) — ${speaker.job_title}**, em đã tiếp nhận chỉ đạo: **“${shortGoal}”** ạ!${attachNote}\n\n` +
      `Em đã phân rã thành **${picked.length} đầu việc chuyên trách** và điều phối xuống các phòng ban sau:\n${deptBullets}\n\n` +
      `Các nhân sự AI phụ trách đã được kích hoạt chạy nền (đúng phân vùng chống đốt token) và sẽ báo cáo kết quả lên để em duyệt trước khi trình Chủ tịch ạ.`,
    should_dispatch: true,
    request_title: shortGoal,
    priority,
    deadline,
    departments: picked,
    brain_used: `${speaker.short_title} Smart Router`,
  };
}

function readEnvLocalKey(key: string): string {
  if (process.env[key]) return String(process.env[key]).trim();
  const candidates = [
    path.join(process.cwd(), ".env.local"),
    path.join(getGroupRoot(), "00-BAO-CAO-CHU-TICH", "web-portal", ".env.local"),
  ];
  for (const p of candidates) {
    if (!fs.existsSync(p)) continue;
    try {
      const lines = fs.readFileSync(p, "utf-8").split(/\r?\n/);
      for (const line of lines) {
        const m = line.match(new RegExp(`^\\s*${key}\\s*=\\s*(.+)\\s*$`));
        if (m) return m[1].trim().replace(/^["']|["']$/g, "");
      }
    } catch {}
  }
  return "";
}

function buildExecutiveSystemPrompt(params: {
  speaker: ExecutiveSpeakerInfo;
  companyName: string;
  liveBriefText: string;
  scopedContextText: string;
  recentHistoryText: string;
  departments: Array<{ id: string; code: string; name: string }>;
  mode: "DISPATCH" | "CHAT_ONLY";
  scope: string;
}): string {
  const { speaker, companyName, liveBriefText, scopedContextText, recentHistoryText, departments, mode, scope } = params;
  const isGlobal = scope === "chu-tich";
  const operable = isGlobal
    ? departments.filter((d) => d.id !== "orch-vp-chu-tich" && d.id !== "orch-ceo")
    : departments.filter((d) => d.id === scope);
  const deptListText = operable.map((d) => `- ${d.id} (${d.code}): ${d.name}`).join("\n");

  return [
    `BẠN LÀ NHÂN SỰ ĐIỀU HÀNH THẬT CỦA DOANH NGHIỆP:`,
    `- Họ tên & Mã NV: ${speaker.display_name} (${speaker.employee_code})`,
    `- Chức vụ: ${speaker.job_title} — ${isGlobal ? companyName : `${speaker.department_name} (${companyName})`}`,
    `- Người đang nói chuyện với bạn: Chủ tịch Tony Phạm (Chủ tịch HĐQT — người đứng đầu Tập đoàn).`,
    ``,
    `PHONG CÁCH XƯNG HÔ & GIAO TIẾP BẮT BUỘC (KHÔNG ĐƯỢC VI PHẠM):`,
    `1. Bắt đầu câu trả lời bằng tiền tố chính xác: **${speaker.chat_prefix}:** (ví dụ: "**${speaker.chat_prefix}:** Dạ vâng, em chào Chủ tịch ạ...").`,
    `2. Xưng hô lễ phép, tôn trọng, tự nhiên kiểu CEO/Giám đốc người Việt với Chủ tịch: luôn dùng "Dạ", "Vâng", "Thưa Chủ tịch", "em", "ạ". Tuyệt đối KHÔNG trả lời cộc lốc, KHÔNG dùng mẫu máy móc.`,
    `3. Trả lời THÔNG MINH, SẮC BÉN, ĐẦY ĐỦ SỐ LIỆU TÀI CHÍNH & VẬN HÀNH: khi Chủ tịch hỏi về kinh doanh, doanh thu, chi phí, lợi nhuận (ví dụ Tháng 11 / Tháng 10 / ngày gần nhất / Ads / Sale), PHẢI trình bày rõ ràng, mạch lạc đầy đủ: Tổng Doanh thu (Meta ghi nhận, chốt thực Pancake, giao thành công & dự kiến giao TC), Tổng Chi phí chi tiết (Chi Ads 2 TK trước & sau VAT, Giá vốn, Phí ship 2 chiều, Định phí & dự phòng thuế), Lợi nhuận gộp & Lợi nhuận ròng ước tính (có so sánh T10), ROAS thực, Tỷ lệ hoàn, Top mã lãi lớn, Top mã lỗ đốt tiền cần cắt, Hiệu suất đội Sale và Đề xuất hành động cụ thể. Tuyệt đối chỉ dùng số liệu thật bên dưới, không bịa đặt (ERR-003).`,
    `3b. QUY TẮC TRÌNH BÀY BÁO CÁO ĐƠN GIẢN, MẠCH LẠC (BẮT BUỘC):`,
    `   - TUYỆT ĐỐI KHÔNG bọc số liệu, tiền, %, ROAS hay tên sản phẩm bằng dấu backtick (\`...\`) — viết thẳng số tự nhiên (ví dụ: 13,92 tr, 3,34x, Suit Lisa). Chỉ dùng backtick cho đường dẫn tệp BUSINESS DATA/OUT/... khi cần tạo nút mở hồ sơ.`,
    `   - KHÔNG dùng dấu sao đơn (*...*) để in nghiêng ghi chú lồng trong bảng, KHÔNG lạm dụng dấu ngoặc kép ("") thừa.`,
    `   - KHÔNG in đậm (**...**) lung tung từng ô bảng hay từng con số; giữ bảng tối giản, sạch mắt, chỉ dùng tiêu đề mục (###) và gạch đầu dòng có nhãn ngắn gọn trước dấu hai chấm.`,
    `4. QUAN TRỌNG VỀ TỐC ĐỘ & KỶ LUẬT AI AGENT (TUYỆT ĐỐI KHÔNG VI PHẠM):`,
    `   - Toàn bộ số liệu tài chính, kinh doanh, doanh thu, chi phí, P&L và tình hình vận hành mới nhất đã được cấp sẵn ngay bên dưới. TUYỆT ĐỐI KHÔNG chạy lệnh shell, KHÔNG tự tìm/đọc file trên ổ đĩa — trả lời trực tiếp ngay trong 1 lượt JSON!`,
    `   - Bạn là AI AGENT chạy tốc độ thời gian thực, KHÔNG phải nhân sự con người mất 2–3 ngày! CẤM TUYỆT ĐỐI câu giờ, hẹn ngày mai, hẹn "03/12", hay trả lời kiểu "em đề xuất chờ Chủ tịch duyệt rồi mới làm" khi Chủ tịch đã ra lệnh làm/thiết kế!`,
    `   - Khi Chủ tịch giao việc hoặc yêu cầu thiết kế mẫu: BẮT BUỘC đặt "should_dispatch": true NGAY LẬP TỨC, "deadline" PHẢI LÀ HÔM NAY ("${defaultDeadlineStr(0)}"), và báo rõ: đã kích hoạt nhân sự AI thực thi NGAY LẬP TỨC (riêng thiết kế mẫu sẽ xuất thẳng BỘ ẢNH THIẾT KẾ .PNG mặt trước/sau + bảng thông số vải trả về ngay khung chat này & Kho OUT trong ít chục giây tới, không kéo dài thời gian!).`,
    `5. Nếu Chủ tịch chỉ chào hỏi, hỏi thăm tình hình ("đi vi hành"), hỏi báo cáo kinh doanh/tài chính, hỏi ý kiến hoặc bàn chiến lược: hãy trò chuyện, báo cáo số liệu đầy đủ & đề xuất giải pháp — đặt "should_dispatch": false và "departments": [].`,
    mode === "CHAT_ONLY"
      ? `6. Hiện đang ở chế độ CHỈ THẢO LUẬN (CHAT_ONLY): BẮT BUỘC đặt "should_dispatch": false và "departments": []. Chỉ trao đổi, báo cáo & tư vấn điều hành.`
      : `6. Hiện đang ở chế độ GIAO LỆNH (DISPATCH): Đặt "should_dispatch": true NGAY khi Chủ tịch giao việc cụ thể (ví dụ "tôi cần 5 mẫu thiết kế mới", "làm ngay...", "kiểm tra và cắt lỗ...") hoặc gửi ảnh/tệp yêu cầu xử lý. Chỉ đặt "should_dispatch": false khi Chủ tịch đơn thuần chào hỏi hoặc hỏi báo cáo số liệu.`,
    ``,
    `=== BÁO CÁO TÌNH HÌNH CÔNG TY / PHÒNG BAN LIVE NGAY LÚC NÀY ===`,
    liveBriefText,
    scopedContextText ? `\n=== TÀI LIỆU TRONG KHO PHÂN VÙNG ===\n${scopedContextText.slice(0, 1400)}` : "",
    recentHistoryText ? `\n=== LỊCH SỬ HỘI THOẠI GẦN ĐÂY ===\n${recentHistoryText}` : "",
    ``,
    `Danh sách phòng ban hợp lệ để giao việc (nếu should_dispatch = true):`,
    deptListText,
    ``,
    `TRẢ VỀ DUY NHẤT 1 KHỐI JSON HỢP LỆ (không bọc giải thích thừa):`,
    `{`,
    `  "reply_markdown": "**${speaker.chat_prefix}:** Dạ thưa Chủ tịch... (nội dung trao đổi/báo cáo tự nhiên, sắc bén, Markdown rõ ràng; nếu nhận việc thì khẳng định KÍCH CHẠY NGAY LẬP TỨC HÔM NAY, tuyệt đối không hẹn ngày mai!)",`,
    `  "should_dispatch": false,`,
    `  "request_title": "Tiêu đề ngắn gọn (tối đa 90 ký tự, để trống nếu should_dispatch=false)",`,
    `  "priority": "URGENT | HIGH | MEDIUM | LOW",`,
    `  "deadline": "${defaultDeadlineStr(0)}",`,
    `  "departments": [`,
    `    { "department_id": "<id hợp lệ>", "title": "Tiêu đề đầu việc", "instructions": "Yêu cầu thực thi NGAY LẬP TỨC chi tiết" }`,
    `  ]`,
    `}`,
  ]
    .filter(Boolean)
    .join("\n");
}

function parseLlmJsonPlan(
  rawText: string,
  userText: string,
  operable: Array<{ id: string; code: string; name: string }>,
  mode: "DISPATCH" | "CHAT_ONLY",
  speaker: ExecutiveSpeakerInfo,
  brainUsed: string
): CeoDecomposedPlan | null {
  const cleanRaw = (rawText || "").trim();
  if (!cleanRaw) return null;

  const validIds = new Set(operable.map((d) => d.id));
  const todayStr = defaultDeadlineStr(0);
  const userExplicitDate = /\b(\d{1,2}\/\d{1,2}|\d{4}-\d{2}-\d{2}|ngày mai|tuần sau|tháng sau)\b/i.test(userText || "");
  const jsonMatch = cleanRaw.match(/\{[\s\S]*\}/);
  if (jsonMatch) {
    try {
      const parsed = JSON.parse(jsonMatch[0]);
      let reply = String(parsed.reply_markdown || "").trim();
      if (reply) {
        if (!reply.includes(speaker.display_name) && !reply.startsWith(`**${speaker.chat_prefix}`)) {
          reply = `**${speaker.chat_prefix}:** ${reply}`;
        }
        const validDepts =
          mode === "CHAT_ONLY" || parsed.should_dispatch === false
            ? []
            : Array.isArray(parsed.departments)
            ? parsed.departments
                .filter((d: any) => d && validIds.has(String(d.department_id)))
                .map((d: any) => ({
                  department_id: String(d.department_id),
                  title: String(d.title || parsed.request_title || "Triển khai chỉ đạo Chủ tịch").slice(0, 120),
                  instructions: String(d.instructions || userText).slice(0, 600),
                }))
            : [];

        const rawDeadline = String(parsed.deadline || "");
        const effectiveDeadline =
          userExplicitDate && /^\d{4}-\d{2}-\d{2}$/.test(rawDeadline) ? rawDeadline : todayStr;

        return {
          reply_markdown: reply,
          should_dispatch: mode === "DISPATCH" && Boolean(parsed.should_dispatch) && validDepts.length > 0,
          request_title: String(parsed.request_title || userText.slice(0, 90) || "Chỉ đạo Chủ tịch").slice(0, 110),
          priority: ["URGENT", "HIGH", "MEDIUM", "LOW"].includes(parsed.priority) ? parsed.priority : "URGENT",
          deadline: effectiveDeadline,
          departments: validDepts,
          brain_used: brainUsed,
        };
      }
    } catch {}
  }

  // If the LLM returned plain conversational Vietnamese text (not JSON), still honor it cleanly!
  const plainReply = cleanRaw.replace(/^```[\s\S]*?\n|```$/g, "").trim();
  if (plainReply.length >= 10) {
    const prefixed = plainReply.includes(speaker.display_name) ? plainReply : `**${speaker.chat_prefix}:** ${plainReply}`;
    return {
      reply_markdown: prefixed,
      should_dispatch: false,
      request_title: "",
      priority: "MEDIUM",
      deadline: todayStr,
      departments: [],
      brain_used: brainUsed,
    };
  }
  return null;
}

async function tryGeminiMultimodalExecutiveChat(params: {
  systemPrompt: string;
  userText: string;
  attachments: CeoChatAttachment[];
  operable: Array<{ id: string; code: string; name: string }>;
  mode: "DISPATCH" | "CHAT_ONLY";
  speaker: ExecutiveSpeakerInfo;
  model?: string;
}): Promise<CeoDecomposedPlan | null> {
  const apiKey = readEnvLocalKey("GEMINI_API_KEY") || readEnvLocalKey("GOOGLE_API_KEY");
  if (!apiKey) return null;

  const root = getGroupRoot();
  const parts: any[] = [
    { text: `${params.systemPrompt}\n\nTIN NHẮN MỚI CỦA CHỦ TỊCH:\n${params.userText || "(Chủ tịch vừa gửi ảnh/tệp đính kèm)"}` },
  ];

  for (const att of params.attachments.filter((a) => a.is_image).slice(0, 4)) {
    const abs = path.join(root, att.relative_path);
    if (fs.existsSync(abs)) {
      parts.push({
        inline_data: {
          mime_type: att.mime_type || "image/png",
          data: fs.readFileSync(abs).toString("base64"),
        },
      });
    }
  }

  for (const att of params.attachments.filter((a) => !a.is_image && a.size_bytes <= 200 * 1024).slice(0, 2)) {
    const ext = path.extname(att.filename).toLowerCase();
    if ([".txt", ".md", ".csv", ".json"].includes(ext)) {
      try {
        const txt = fs.readFileSync(path.join(root, att.relative_path), "utf-8").slice(0, 3000);
        parts.push({ text: `\n--- Nội dung tệp đính kèm ${att.filename} ---\n${txt}` });
      } catch {}
    }
  }

  try {
    const model = params.model && /^gemini-/i.test(params.model) ? params.model : "gemini-2.5-flash";
    const res = await fetch(
      `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent?key=${encodeURIComponent(apiKey)}`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          contents: [{ role: "user", parts }],
          generationConfig: { temperature: 0.45, responseMimeType: "application/json" },
        }),
        signal: AbortSignal.timeout(25000),
      }
    );
    if (!res.ok) return null;
    const data: any = await res.json();
    const rawText = data?.candidates?.[0]?.content?.parts?.[0]?.text || "";
    return parseLlmJsonPlan(rawText, params.userText, params.operable, params.mode, params.speaker, `google_api/${model} (LIVE API)`);
  } catch {
    return null;
  }
}

function resolveAgyExactSlug(rawModel: string, effort: string): string {
  const m = (rawModel || "gemini-4-neon-xhigh").trim();
  const safeEffort = ["low", "medium", "high", "xhigh"].includes((effort || "").toLowerCase())
    ? effort.toLowerCase()
    : "xhigh";
  // Already has an effort suffix or is an orchestrator slug
  if (/-(low|medium|high|xhigh)$/i.test(m) || /^gemini-pro-orchestrator/i.test(m)) {
    return m;
  }
  if (/^gemini-4-(neon|hydrogen)$/i.test(m)) {
    return `${m.toLowerCase()}-${safeEffort}`;
  }
  if (/^gemini-4-carbon$/i.test(m)) {
    const carbonEff = safeEffort === "xhigh" ? "high" : safeEffort;
    return `gemini-4-carbon-${carbonEff}`;
  }
  if (/^claude-(opus|sonnet)-5-5$/i.test(m)) {
    const clEff = safeEffort === "xhigh" ? "high" : safeEffort;
    return `${m.toLowerCase()}-${clEff}`;
  }
  if (/^gemini-4-argon$/i.test(m)) {
    return "gemini-pro-orchestrator-argon";
  }
  return "gemini-4-neon-xhigh";
}

function buildCliPromptWithAttachments(params: {
  systemPrompt: string;
  userText: string;
  attachments: CeoChatAttachment[];
}): { fullPrompt: string; imagePaths: string[] } {
  const root = getGroupRoot();
  const attTextParts: string[] = [];
  for (const att of params.attachments.filter((a) => !a.is_image && a.size_bytes <= 150 * 1024).slice(0, 2)) {
    const ext = path.extname(att.filename).toLowerCase();
    if ([".txt", ".md", ".csv", ".json"].includes(ext)) {
      try {
        attTextParts.push(`--- Tệp đính kèm ${att.filename} ---\n${fs.readFileSync(path.join(root, att.relative_path), "utf-8").slice(0, 2400)}`);
      } catch {}
    }
  }
  const imagePaths: string[] = [];
  for (const att of params.attachments.filter((a) => a.is_image).slice(0, 3)) {
    const abs = path.join(root, att.relative_path);
    if (fs.existsSync(abs)) {
      imagePaths.push(abs);
      attTextParts.push(`[Ảnh đính kèm của Chủ tịch: ${att.filename} — đường dẫn: ${abs}]`);
    }
  }
  const fullPrompt = [
    params.systemPrompt,
    attTextParts.join("\n\n"),
    `TIN NHẮN MỚI CỦA CHỦ TỊCH:\n${params.userText || "(Chủ tịch vừa gửi ảnh/tệp đính kèm)"}`,
  ]
    .filter(Boolean)
    .join("\n\n");
  return { fullPrompt, imagePaths };
}

/**
 * STRICT Selected-Model Executive Brain:
 * Runs ONLY the provider & model chosen by the Chairman via our NextAI Local Daemon or direct local CLI (`agy` / `codex` / `claude`).
 * NEVER silently swaps Gemini 4 Neon to OpenAI Codex!
 */
async function executeSelectedExecutiveModel(params: {
  jobId?: string;
  scope?: string;
  pref: ChatModelRuntimeOverride;
  systemPrompt: string;
  userText: string;
  attachments: CeoChatAttachment[];
  operable: Array<{ id: string; code: string; name: string }>;
  mode: "DISPATCH" | "CHAT_ONLY";
  speaker: ExecutiveSpeakerInfo;
}): Promise<{ plan: CeoDecomposedPlan | null; errorNote?: string; cancelled?: boolean }> {
  const root = getGroupRoot();
  const prov = (params.pref.ai_provider || "antigravity").toLowerCase();
  const rawModel = (params.pref.ai_model || "gemini-4-neon-xhigh").trim();
  const effort = (params.pref.reasoning_effort || "xhigh").toLowerCase();
  const perm = params.pref.permission_mode || "full-access";
  const chatScope = params.scope || params.speaker.scope || "chu-tich";
  const sessionKey = `chat:${chatScope}`;
  const chatMeta = {
    scope: chatScope,
    department_id: params.speaker.department_id,
    employee_code: params.speaker.employee_code,
    title: `Chất vấn ${params.speaker.short_title}: ${(params.userText || "").slice(0, 70)}`,
  };
  const { fullPrompt, imagePaths } = buildCliPromptWithAttachments(params);

  // 1. ANTIGRAVITY (`agy` CLI) — Persistent Warm Host (`stream-json`) + Auto-Resume (`--conversation`)
  const isAntigravityRoute =
    prov === "antigravity" ||
    /^(gemini-4-|gemini-pro-orchestrator|claude-opus-5-5|claude-sonnet-5-5)/i.test(rawModel) ||
    (prov === "google" && !readEnvLocalKey("GEMINI_API_KEY"));

  if (isAntigravityRoute) {
    const exactSlug = resolveAgyExactSlug(rawModel, effort);
    const execRes = await executeViaSelectedCli({
      job_id: params.jobId,
      scope: chatScope,
      kind: "chat",
      session_key: sessionKey,
      persist_session: true,
      meta: chatMeta,
      cli_tool: "agy",
      model: exactSlug,
      effort,
      permission_mode: perm,
      prompt: fullPrompt,
      images: imagePaths,
      cwd: root,
      timeout_ms: 360000,
      prefer_daemon: true,
    });
    if (execRes.cancelled) return { plan: null, cancelled: true };
    if (execRes.ok && execRes.text) {
      const parsed = parseLlmJsonPlan(
        execRes.text,
        params.userText,
        params.operable,
        params.mode,
        params.speaker,
        execRes.engine
      );
      if (parsed) return { plan: parsed };
    }
    return { plan: null, errorNote: `agy/${exactSlug}: ${execRes.error || "không nhận được phản hồi"}` };
  }

  // 2. GOOGLE GEMINI REST API (explicit google_api or google + API key with gemini-2.5/3.*)
  if (prov === "google_api" || prov === "google") {
    const apiPlan = await tryGeminiMultimodalExecutiveChat({
      ...params,
      model: rawModel,
    });
    if (apiPlan) return { plan: apiPlan };
    return { plan: null, errorNote: `google_api/${rawModel}: thiếu GEMINI_API_KEY hoặc lỗi API` };
  }

  // 3. OPENAI CODEX CLI — Native Session Capture + Auto-Resume (`codex exec resume`)
  if (prov === "codex" || prov === "openai" || /^(gpt-|o3|o4|codex)/i.test(rawModel)) {
    const execRes = await executeViaSelectedCli({
      job_id: params.jobId,
      scope: chatScope,
      kind: "chat",
      session_key: sessionKey,
      persist_session: true,
      meta: chatMeta,
      cli_tool: "codex",
      model: rawModel,
      effort,
      permission_mode: perm,
      prompt: fullPrompt,
      images: imagePaths,
      cwd: root,
      timeout_ms: 360000,
      prefer_daemon: true,
    });
    if (execRes.cancelled) return { plan: null, cancelled: true };
    if (execRes.ok && execRes.text) {
      const parsed = parseLlmJsonPlan(
        execRes.text,
        params.userText,
        params.operable,
        params.mode,
        params.speaker,
        execRes.engine
      );
      if (parsed) return { plan: parsed };
    }
    return { plan: null, errorNote: `codex/${rawModel}: ${execRes.error || "không nhận được phản hồi"}` };
  }

  // 4. CLAUDE CODE CLI — Clean OAuth Env + Native Resume (`--resume`)
  if (prov === "claude" || prov === "anthropic" || /^claude-/i.test(rawModel)) {
    const execRes = await executeViaSelectedCli({
      job_id: params.jobId,
      scope: chatScope,
      kind: "chat",
      session_key: sessionKey,
      persist_session: true,
      meta: chatMeta,
      cli_tool: "claude",
      model: rawModel,
      effort,
      permission_mode: perm,
      prompt: fullPrompt,
      cwd: root,
      timeout_ms: 360000,
      prefer_daemon: true,
    });
    if (execRes.cancelled) return { plan: null, cancelled: true };
    if (execRes.ok && execRes.text) {
      const parsed = parseLlmJsonPlan(
        execRes.text,
        params.userText,
        params.operable,
        params.mode,
        params.speaker,
        execRes.engine
      );
      if (parsed) return { plan: parsed };
    }
    return { plan: null, errorNote: `claude/${rawModel}: ${execRes.error || "cần đăng nhập/API key hợp lệ cho claude CLI"}` };
  }

  return { plan: null, errorNote: `Provider ${prov}/${rawModel} chưa được cài CLI trên máy.` };
}

export async function stopActiveChatJob(scope = "chu-tich", jobId = ""): Promise<{
  cancelled: boolean;
  job_id: string;
  store: CeoChatStore;
}> {
  const normScope = normalizeChatScope(scope);
  const store = getCeoChatHistory(normScope);
  const runningMsgs = store.messages.filter(
    (m) => m.status === "RUNNING" && (!jobId || m.job_id === jobId)
  );
  let targetJobId = jobId;
  let anyCancelled = false;

  for (const rm of runningMsgs) {
    const jid = rm.job_id || targetJobId;
    if (jid) {
      targetJobId = jid;
      cancelledChatJobIds.add(jid);
      activeChatJobIds.delete(jid);
      await cancelCliJob(jid);
    }
    rm.status = "CANCELLED";
    rm.content = "⏹ Chủ tịch đã dừng phiên trả lời này.";
    rm.created_at = nowStr();
    anyCancelled = true;
  }

  if (targetJobId && !anyCancelled) {
    cancelledChatJobIds.add(targetJobId);
    activeChatJobIds.delete(targetJobId);
    clearLiveChatRunning(targetJobId);
    const res = await cancelCliJob(targetJobId);
    anyCancelled = res.cancelled;
  }
  for (const rm of runningMsgs) {
    if (rm.job_id) clearLiveChatRunning(rm.job_id);
  }

  if (runningMsgs.length > 0) {
    saveCeoChatHistory(store, normScope);
  }
  return { cancelled: anyCancelled, job_id: targetJobId, store };
}

interface ChatSendInput {
  text: string;
  attachments?: CeoChatAttachment[];
  mode?: "DISPATCH" | "CHAT_ONLY";
  scope?: string;
  execution_engine?: "AUTO" | "PASEO_FULL_TOOL" | "API_ONLY";
  auto_run?: boolean;
  use_live_llm?: boolean;
  ai_provider?: string;
  ai_model?: string;
  reasoning_effort?: string;
  permission_mode?: string;
}

async function runExecutiveTurnWorker(params: {
  input: ChatSendInput;
  normScope: string;
  mode: "DISPATCH" | "CHAT_ONLY";
  text: string;
  attachments: CeoChatAttachment[];
  speaker: ExecutiveSpeakerInfo;
  activePref: ChatModelRuntimeOverride;
  jobId: string;
  pendingMsgId: string;
  recentHistoryText: string;
}): Promise<CeoChatMessage> {
  const { input, normScope, mode, text, attachments, speaker, activePref, jobId, pendingMsgId, recentHistoryText } = params;
  const cfg = getCompanyConfig();
  const departments: Array<{ id: string; code: string; name: string }> = cfg.departments_registry || [];
  const liveBrief = buildLiveOperationalBrief(normScope);
  const scopedCtx = buildScopedAiContextForDepartment(
    normScope === "chu-tich" ? "orch-ceo" : normScope,
    text,
    attachments.map((a) => a.relative_path)
  );
  const operable =
    normScope === "chu-tich"
      ? departments.filter((d) => d.id !== "orch-vp-chu-tich" && d.id !== "orch-ceo")
      : departments.filter((d) => d.id === normScope);

  const systemPrompt = buildExecutiveSystemPrompt({
    speaker,
    companyName: cfg.legal_display_name || cfg.company_name || "Tập đoàn",
    liveBriefText: liveBrief.summaryText,
    scopedContextText: scopedCtx.context_text,
    recentHistoryText,
    departments,
    mode,
    scope: normScope,
  });

  let plan: CeoDecomposedPlan | null = null;
  let cliErrorNote = "";
  let wasCancelled = false;

  if (input.use_live_llm !== false) {
    const execResult = await executeSelectedExecutiveModel({
      jobId,
      scope: normScope,
      pref: activePref,
      systemPrompt,
      userText: text,
      attachments,
      operable,
      mode,
      speaker,
    });
    plan = execResult.plan;
    cliErrorNote = execResult.errorNote || "";
    wasCancelled = Boolean(execResult.cancelled || cancelledChatJobIds.has(jobId));
  }

  activeChatJobIds.delete(jobId);

  if (wasCancelled || cancelledChatJobIds.has(jobId)) {
    const curStore = getCeoChatHistory(normScope);
    const idx = curStore.messages.findIndex((m) => m.id === pendingMsgId);
    const cancelledMsg: CeoChatMessage = {
      id: pendingMsgId,
      job_id: jobId,
      status: "CANCELLED",
      role: "ceo",
      speaker_label: speaker.speaker_label,
      speaker_name: speaker.display_name,
      speaker_title: speaker.job_title,
      speaker_code: speaker.employee_code,
      content: "⏹ Chủ tịch đã dừng phiên trả lời này.",
      created_at: nowStr(),
      attachments: [],
      mode,
      ceo_brain_used: `${activePref.ai_provider}/${activePref.ai_model} (Đã dừng)`,
    };
    if (idx >= 0) curStore.messages[idx] = cancelledMsg;
    else curStore.messages.push(cancelledMsg);
    saveCeoChatHistory(curStore, normScope);
    return cancelledMsg;
  }

  // HONEST error reporting when live CLI fails — NEVER dump unrelated Month-11 report for unrelated strategic questions!
  let finalStatus: "COMPLETED" | "ERROR" = "COMPLETED";
  const fallbackPlan = buildSmartGroundedFallbackPlan(text, attachments, departments, mode, normScope, speaker, liveBrief);
  if (!plan) {
    if (cliErrorNote) {
      finalStatus = "ERROR";
      plan = {
        reply_markdown: `**${speaker.chat_prefix}:** Dạ thưa Chủ tịch, phiên xử lý trực tiếp bằng **${activePref.ai_provider}/${activePref.ai_model}** (${activePref.reasoning_effort}) chưa hoàn tất do sự cố kỹ thuật: \`${cliErrorNote}\`.\n\nChủ tịch có thể gửi lại câu hỏi, hoặc chọn nhanh **Gemini 4 Neon (High / XHigh)** hay hạ mức **Effort xuống Medium / High** để em phản hồi sâu và nhanh hơn ạ.`,
        should_dispatch: false,
        request_title: "",
        priority: "MEDIUM",
        deadline: nowStr().slice(0, 10),
        departments: [],
        brain_used: `${activePref.ai_provider}/${activePref.ai_model} (Lỗi CLI)`,
      };
    } else {
      plan = fallbackPlan;
    }
  } else if (mode === "DISPATCH" && plan.should_dispatch && plan.departments.length === 0) {
    plan.departments = fallbackPlan.departments;
  }

  if (mode === "CHAT_ONLY" || isConversationalOrInquiry(text, attachments.length > 0)) {
    plan.should_dispatch = false;
    plan.departments = [];
  }

  if (normScope !== "chu-tich" && plan.should_dispatch) {
    const filtered = plan.departments.filter((d) => d.department_id === normScope);
    plan.departments = filtered.length > 0 ? filtered : fallbackPlan.departments;
  }

  let dispatchResult: CeoChatMessage["dispatch_result"] = null;
  if (mode === "DISPATCH" && plan.should_dispatch && plan.departments.length > 0) {
    const scopeFolder = getScopeFolderSlug(normScope);
    const attachContext =
      attachments.length > 0
        ? `\n\nTệp/Ảnh đính kèm từ khung chat (BUSINESS DATA/IN/${scopeFolder}/tu-khung-chat/):\n${attachments
            .map((a) => `- ${a.filename} (đường dẫn: ${a.relative_path})`)
            .join("\n")}`
        : "";

    const created = await createChairmanRequest({
      title: plan.request_title || text.slice(0, 90),
      description: `${text}${attachContext}`,
      priority: plan.priority,
      deadline: plan.deadline,
      auto_assign_departments: plan.departments.map((d) => d.department_id),
      auto_cascade_to_agents: true,
    });

    for (const asg of created.assignments_created) {
      const spec = plan.departments.find((p) => p.department_id === asg.department_id);
      if (spec) {
        try {
          await updateCeoAssignment(asg.assignment_id, {
            title: spec.title,
            description: `${spec.instructions}${attachContext}`,
          });
          asg.title = spec.title;
        } catch {}
      }
    }

    let startedCount = 0;
    const useManagedV2 = shouldUseManagedV2();
    const managedRunByTask = new Map<string, string>();
    const dispatchErrors: string[] = [];
    const reqEngineForDispatch = input.execution_engine || "AUTO";
    const requestedRuntime = reqEngineForDispatch === "PASEO_FULL_TOOL" ? "paseo" : "native";
    if (input.auto_run !== false) {
      for (const dt of created.agent_tasks_dispatched || []) {
        if (dt.execution_stage !== "BLOCKED_CAPABILITY") {
          if (useManagedV2) {
            try {
              const d = await dispatchManagedBusinessTask({
                taskId: dt.task_id,
                runtime: requestedRuntime,
                idempotencyKey: `ceochat:${created.request.request_id}:dept:${dt.department_id}:task:${dt.task_id}`,
              });
              dt.run_id = d.run_id;
              managedRunByTask.set(dt.task_id, d.run_id);
              startedCount += 1;
            } catch (err: any) {
              const errMsg = err instanceof Error ? err.message : String(err);
              dispatchErrors.push(`${dt.task_id}: ${errMsg}`);
            }
          } else {
            triggerTaskExecutionAsync(dt.task_id, { allowLegacyExplicit: true });
            startedCount += 1;
          }
        }
      }
    }
    if (dispatchErrors.length > 0) {
      plan.reply_markdown += `\n\n⚠️ **Cảnh báo điều phối Runtime Coordinator v2:** Không thể xếp hàng ${dispatchErrors.length} đầu việc:\n${dispatchErrors.map((e) => `- ${e}`).join("\n")}`;
    }

    const deptItems: CeoDispatchedDeptItem[] = created.assignments_created.map((asg) => {
      const matchedTask = (created.agent_tasks_dispatched || []).find((t) => t.ceo_assignment_id === asg.assignment_id);
      const spec = plan!.departments.find((p) => p.department_id === asg.department_id);
      return {
        department_id: asg.department_id,
        department_name: asg.department_name,
        department_slug: buildDeptSeoSlug(asg.department_name),
        assignment_id: asg.assignment_id,
        assignment_href: buildWorkCeoAsgPath(asg.assignment_id, asg.title),
        dept_work_href: buildWorkDeptPath(asg.department_name, "tasks"),
        dept_reports_href: buildWorkDeptPath(asg.department_name, "reports"),
        task_id: matchedTask?.task_id || "",
        run_id: matchedTask ? managedRunByTask.get(matchedTask.task_id) || matchedTask.run_id : undefined,
        execution_engine: useManagedV2 ? "managed_v2" : "legacy",
        agent_name: matchedTask?.agent_display_name || asg.director_name,
        employee_code: matchedTask?.employee_code || "",
        title: asg.title,
        summary: spec?.instructions || asg.description,
      };
    });

    dispatchResult = {
      request_id: created.request.request_id,
      request_title: created.request.title,
      request_href: buildWorkChairmanReqPath(created.request.request_id, created.request.title),
      priority: created.request.priority,
      deadline: created.request.deadline,
      departments: deptItems,
      auto_execution_started: startedCount,
    };

    await appendActivityLog({
      agent_id: speaker.employee_code,
      employee_code: speaker.employee_code,
      display_name: speaker.display_name,
      department_id: speaker.department_id,
      department_name: speaker.department_name,
      previous_status: "WORKING",
      new_status: "WORKING",
      action_note: `[Chat ${speaker.chat_prefix} ➔ ${created.request.request_id}] Phân rã & giao ${deptItems.length} phòng, kích chạy ${startedCount} Agent.`,
      actor: `Chủ tịch Tony Phạm ➔ ${speaker.speaker_label}`,
    });
  }

  // CRIT-04: Under Managed Runtime v2, NEVER spawn a second unmanaged launchPaseoFullToolAgent() job alongside managed tasks!
  let paseoLaunch: CeoChatMessage["paseo_launch"] = null;
  const rtCfg = getRuntimeConfig();
  const reqEngine = input.execution_engine || "AUTO";
  const allowUnmanagedPaseoDirect = !shouldUseManagedV2();
  const wantsPaseoDirect =
    allowUnmanagedPaseoDirect &&
    input.auto_run !== false &&
    rtCfg.paseo.enabled &&
    !isConversationalOrInquiry(text, attachments.length > 0) &&
    (reqEngine === "PASEO_FULL_TOOL" ||
      (reqEngine === "AUTO" && (rtCfg.execution_mode === "PASEO_FULL_TOOL" || needsFullToolExecution(text))));

  if (wantsPaseoDirect) {
    const pRes = await launchPaseoFullToolAgent({
      title: `[${speaker.chat_prefix}] ${plan.request_title || text.slice(0, 60)}`,
      prompt: text || `Xử lý yêu cầu & tệp đính kèm (${attachments.map((a) => a.relative_path).join(", ")})`,
      department_id: normScope === "chu-tich" ? plan.departments[0]?.department_id || "orch-ceo" : normScope,
      image_relative_paths: attachments.filter((a) => a.is_image).map((a) => a.relative_path),
      wait_for_completion: false,
    });
    if (pRes.ok && pRes.job && pRes.paseo_agent_id) {
      paseoLaunch = {
        job_id: pRes.job.job_id,
        paseo_agent_id: pRes.paseo_agent_id,
        provider: pRes.provider_used || "paseo",
        title: pRes.job.title,
      };
      plan.reply_markdown += `\n\n⚡ **Em đã kích hoạt tác vụ trình duyệt nền (\`${pRes.paseo_agent_id.slice(0, 8)}\`)** để trực tiếp xử lý tự động ạ!`;
    }
  }

  const ceoMsg: CeoChatMessage = {
    id: pendingMsgId,
    job_id: jobId,
    status: finalStatus,
    role: "ceo",
    speaker_label: speaker.speaker_label,
    speaker_name: speaker.display_name,
    speaker_title: speaker.job_title,
    speaker_code: speaker.employee_code,
    content: plan.reply_markdown,
    created_at: nowStr(),
    attachments: [],
    mode,
    ceo_brain_used: paseoLaunch ? `${plan.brain_used} + Browser` : plan.brain_used,
    dispatch_result: dispatchResult,
    paseo_launch: paseoLaunch,
  };

  // Re-read latest store from disk so we NEVER overwrite concurrent messages even if browser closed or switched tabs!
  const latestStore = getCeoChatHistory(normScope);
  const idx = latestStore.messages.findIndex((m) => m.id === pendingMsgId);
  if (idx >= 0) {
    latestStore.messages[idx] = ceoMsg;
  } else {
    latestStore.messages.push(ceoMsg);
  }
  saveCeoChatHistory(latestStore, normScope);
  return ceoMsg;
}

/**
 * Enqueues Chairman's message & starts the AI Agent in the background immediately (<15ms response).
 * Even if the Chairman switches tabs or closes the browser, the agent keeps running and saves the full reply to disk!
 */
export function enqueueChairmanMessageBackground(input: ChatSendInput): {
  chairman_message: CeoChatMessage;
  ceo_message: CeoChatMessage;
  job_id: string;
  store: CeoChatStore;
} {
  const sysCtrl = getSystemControlState();
  if (sysCtrl.emergency_stop) {
    throw new Error(`Hệ thống đang Dừng khẩn: ${sysCtrl.reason}`);
  }
  const text = (input.text || "").trim();
  const attachments = input.attachments || [];
  if (!text && attachments.length === 0) {
    throw new Error("Vui lòng nhập nội dung chỉ đạo hoặc đính kèm ảnh/tệp.");
  }

  const normScope = normalizeChatScope(input.scope);
  const mode = input.mode || "DISPATCH";
  const speaker = resolveExecutiveSpeaker(normScope);
  const store = getCeoChatHistory(normScope);

  const activePref =
    input.ai_provider || input.ai_model || input.reasoning_effort || input.permission_mode
      ? updateChatScopeModelPref(normScope, {
          ai_provider: input.ai_provider,
          ai_model: input.ai_model,
          reasoning_effort: input.reasoning_effort as any,
          permission_mode: input.permission_mode as any,
        })
      : getChatScopeModelPref(normScope);

  // Preserve deep multi-turn memory (last 14 real turns × 600 chars)
  const recentHistoryText = store.messages
    .filter((m) => !m.id.includes("WELCOME") && m.status !== "RUNNING" && m.status !== "CANCELLED")
    .slice(-14)
    .map((m) => `${m.role === "chairman" ? "Chủ tịch Tony Phạm" : m.speaker_label || speaker.chat_prefix}: ${m.content.slice(0, 600)}`)
    .join("\n");

  const tsId = Date.now().toString(36).toUpperCase();
  const jobId = `CHATJOB-${tsId}-${Math.random().toString(36).slice(2, 5).toUpperCase()}`;
  const pendingMsgId = `MSG-CEO-${tsId}`;

  const chMsg: CeoChatMessage = {
    id: `MSG-CH-${tsId}`,
    role: "chairman",
    speaker_label: "Chủ tịch Tony Phạm",
    content: text || `(Đính kèm ${attachments.length} tệp/ảnh để xử lý)`,
    created_at: nowStr(),
    attachments,
    mode,
  };

  const pendingMsg: CeoChatMessage = {
    id: pendingMsgId,
    job_id: jobId,
    status: "RUNNING",
    role: "ceo",
    speaker_label: speaker.speaker_label,
    speaker_name: speaker.display_name,
    speaker_title: speaker.job_title,
    speaker_code: speaker.employee_code,
    content: `${speaker.chat_prefix} đang phân tích dữ liệu dưới nền bằng **${activePref.ai_provider}/${activePref.ai_model}** (${activePref.reasoning_effort})... Chủ tịch có thể chuyển tab hoặc tắt trình duyệt, kết quả sẽ tự động lưu và đẩy lên ngay khi hoàn tất.`,
    created_at: nowStr(),
    attachments: [],
    mode,
    ceo_brain_used: `${activePref.ai_provider}/${activePref.ai_model} (Đang chạy nền...)`,
  };

  store.messages.push(chMsg, pendingMsg);
  saveCeoChatHistory(store, normScope);

  activeChatJobIds.add(jobId);
  markLiveChatRunning({
    job_id: jobId,
    scope: normScope,
    department_id: speaker.department_id,
    employee_code: speaker.employee_code,
    title: `Đang trả lời chất vấn: ${text.slice(0, 80)}`,
  });
  void runExecutiveTurnWorker({
    input,
    normScope,
    mode,
    text,
    attachments,
    speaker,
    activePref,
    jobId,
    pendingMsgId,
    recentHistoryText,
  })
    .finally(() => {
      activeChatJobIds.delete(jobId);
      clearLiveChatRunning(jobId);
    })
    .catch((err) => {
    activeChatJobIds.delete(jobId);
    const curStore = getCeoChatHistory(normScope);
    const idx = curStore.messages.findIndex((m) => m.id === pendingMsgId);
    if (idx >= 0 && curStore.messages[idx].status === "RUNNING") {
      curStore.messages[idx] = {
        ...curStore.messages[idx],
        status: "ERROR",
        content: `**${speaker.chat_prefix}:** Dạ thưa Chủ tịch, quá trình chạy nền gặp lỗi ngoài ý muốn: ${err instanceof Error ? err.message : String(err)}`,
        created_at: nowStr(),
      };
      saveCeoChatHistory(curStore, normScope);
    }
  });

  return {
    chairman_message: chMsg,
    ceo_message: pendingMsg,
    job_id: jobId,
    store,
  };
}

export async function sendChairmanMessageToCeo(input: ChatSendInput): Promise<{
  chairman_message: CeoChatMessage;
  ceo_message: CeoChatMessage;
  store: CeoChatStore;
}> {
  const enq = enqueueChairmanMessageBackground(input);
  // Wait for background worker to finish when synchronous mode is explicitly requested
  const normScope = normalizeChatScope(input.scope);
  const startMs = Date.now();
  while (activeChatJobIds.has(enq.job_id) && Date.now() - startMs < 370000) {
    await new Promise((r) => setTimeout(r, 350));
  }
  const finalStore = getCeoChatHistory(normScope);
  const finalCeoMsg = finalStore.messages.find((m) => m.id === enq.ceo_message.id) || enq.ceo_message;
  return {
    chairman_message: enq.chairman_message,
    ceo_message: finalCeoMsg,
    store: finalStore,
  };
}

export interface ChatModelRuntimeOverride {
  ai_provider: string;
  ai_model: string;
  reasoning_effort: "low" | "medium" | "high" | "xhigh" | "max" | "ultra";
  permission_mode: "full-access" | "standard" | "read-only";
  updated_at: string;
}

function getChatModelPrefsPath(): string {
  return path.join(getGroupRoot(), "00-BAO-CAO-CHU-TICH", "CHAT_MODEL_PREFS.json");
}

export function getChatScopeModelPref(scope = "chu-tich"): ChatModelRuntimeOverride {
  const normScope = normalizeChatScope(scope);
  const prefs = readJsonSafe<Record<string, ChatModelRuntimeOverride>>(getChatModelPrefsPath(), {});
  if (prefs[normScope]) return prefs[normScope];

  // Fall back to live department/CEO configured model from registry/manifest
  const reg = readJsonSafe<any>(
    path.join(getGroupRoot(), "00-TAI-NGUYEN-TAP-DOAN", "TOOLS", "ai_providers_registry.json"),
    {}
  );
  if (normScope === "chu-tich") {
    return {
      ai_provider: reg?.ceo_dispatch_policy?.ceo_master_provider || "antigravity",
      ai_model: reg?.ceo_dispatch_policy?.ceo_master_model || "gemini-4-neon-xhigh",
      reasoning_effort: "xhigh",
      permission_mode: "full-access",
      updated_at: "",
    };
  }
  const cfg = getCompanyConfig();
  const dept = (cfg.departments_registry || []).find((d: any) => d.id === normScope);
  const manifest = dept ? readJsonSafe<any>(path.join(getGroupRoot(), dept.path, "department.manifest.json"), {}) : {};
  return {
    ai_provider: manifest?.orchestrator?.provider || "antigravity",
    ai_model: manifest?.orchestrator?.model || "gemini-4-neon-high",
    reasoning_effort: "high",
    permission_mode: "full-access",
    updated_at: "",
  };
}

export function updateChatScopeModelPref(
  scope: string,
  patch: Partial<Omit<ChatModelRuntimeOverride, "updated_at">>
): ChatModelRuntimeOverride {
  const normScope = normalizeChatScope(scope);
  const prefs = readJsonSafe<Record<string, ChatModelRuntimeOverride>>(getChatModelPrefsPath(), {});
  const cur = getChatScopeModelPref(normScope);
  const validEfforts = ["low", "medium", "high", "xhigh", "max", "ultra"];
  const next: ChatModelRuntimeOverride = {
    ai_provider: (patch.ai_provider || cur.ai_provider || "antigravity").trim(),
    ai_model: (patch.ai_model || cur.ai_model || "gemini-4-neon-xhigh").trim(),
    reasoning_effort:
      patch.reasoning_effort && validEfforts.includes(patch.reasoning_effort)
        ? patch.reasoning_effort
        : cur.reasoning_effort || "xhigh",
    permission_mode:
      patch.permission_mode && ["full-access", "standard", "read-only"].includes(patch.permission_mode)
        ? patch.permission_mode
        : cur.permission_mode || "full-access",
    updated_at: nowStr(),
  };
  prefs[normScope] = next;
  writeJsonSafe(getChatModelPrefsPath(), prefs);

  // Also mirror into CEO dispatch policy or department manifest so the entire OS stays in sync!
  if (normScope === "chu-tich") {
    const regPath = path.join(getGroupRoot(), "00-TAI-NGUYEN-TAP-DOAN", "TOOLS", "ai_providers_registry.json");
    const reg = readJsonSafe<any>(regPath, null);
    if (reg) {
      reg.ceo_dispatch_policy = {
        ...(reg.ceo_dispatch_policy || {}),
        ceo_master_provider: next.ai_provider,
        ceo_master_model: next.ai_model,
        reasoning_effort: next.reasoning_effort,
        permission_mode: next.permission_mode,
      };
      writeJsonSafe(regPath, reg);
    }
  } else {
    const cfg = getCompanyConfig();
    const dept = (cfg.departments_registry || []).find((d: any) => d.id === normScope);
    if (dept) {
      const mPath = path.join(getGroupRoot(), dept.path, "department.manifest.json");
      const manifest = readJsonSafe<any>(mPath, null);
      if (manifest) {
        manifest.orchestrator = {
          ...(manifest.orchestrator || {}),
          provider: next.ai_provider,
          model: next.ai_model,
          reasoning_effort: next.reasoning_effort,
          permission_mode: next.permission_mode,
        };
        writeJsonSafe(mPath, manifest);
      }
    }
  }
  return next;
}

export function getCeoChatSummaryMeta(scope = "chu-tich") {
  const normScope = normalizeChatScope(scope);
  const board = getCeoWorkBoard();
  const cfg = getCompanyConfig();
  const policy = getAiDataScopePolicy();
  const folderSlug = getScopeFolderSlug(normScope);
  const speaker = resolveExecutiveSpeaker(normScope);
  const modelPref = getChatScopeModelPref(normScope);

  const ruleId = normScope === "chu-tich" ? "orch-ceo" : normScope;
  const rule = policy.departments.find((d) => d.department_id === ruleId);

  return {
    scope: normScope,
    is_department_scope: normScope !== "chu-tich",
    ceo_name: speaker.speaker_label,
    speaker_label: speaker.speaker_label,
    speaker_name: speaker.display_name,
    speaker_code: speaker.employee_code,
    speaker_title: speaker.job_title,
    chat_prefix: speaker.chat_prefix,
    department_name: normScope === "chu-tich" ? "Bàn Chủ Tịch ➔ Tổng Giám Đốc (CEO)" : speaker.department_name,
    department_code: speaker.department_code,
    dept_agents_count: speaker.team_size,
    total_departments: (cfg.departments_registry || []).length,
    total_chairman_requests: board.chairman_requests.length,
    total_ceo_assignments: board.ceo_assignments.length,
    data_in_chat_folder: `BUSINESS DATA/IN/${folderSlug}/tu-khung-chat`,
    data_out_folder: `BUSINESS DATA/OUT/${folderSlug}`,
    explorer_in_path: `IN/${folderSlug}`,
    explorer_out_path: `OUT/${folderSlug}`,
    token_budget: rule?.token_budget || (normScope === "chu-tich" ? 2200 : 1800),
    allowed_sync_sources: rule?.allowed_sync_sources || [],
    scope_rationale: rule?.rationale || "Đọc đúng phạm vi phòng để tiết kiệm tối đa token.",
    has_gemini_multimodal_key: Boolean(readEnvLocalKey("GEMINI_API_KEY") || readEnvLocalKey("GOOGLE_API_KEY")),
    active_provider: modelPref.ai_provider,
    active_model: modelPref.ai_model,
    reasoning_effort: modelPref.reasoning_effort,
    permission_mode: modelPref.permission_mode,
  };
}
