import fs from "fs";
import path from "path";
import {
  appendActivityLog,
  getCompanyConfig,
  getExecutiveReport,
  getGroupRoot,
  readJsonSafe,
  writeJsonSafe,
} from "./corp-service";
import { buildCompliantFileName, recordPostTaskCompliance } from "./rules-service";
import {
  buildScopedAiContextForDepartment,
  ensureStructuredBusinessDataDirs,
  getDepartmentDataSlug,
} from "./business-data-service";
import {
  getRuntimeConfig,
  launchPaseoFullToolAgent,
  needsFullToolExecution,
} from "./agent-runtime-base";
import { getModelRoutingConfig } from "./autonomy-service";
import { clearLiveTaskRunning, markLiveTaskRunning } from "./live-execution-state";
import { executeViaSelectedCli } from "./nextai-daemon-service";
import { getSystemSettings } from "./system-settings-service";
import {
  type AgentTask,
  type CeoBoardStore,
  type DeptTasksStore,
  syncWorkTablesToMySql,
} from "./work-service";
import { generateDesignImagesForTask, isVisualDesignTask, type GeneratedDesignAsset } from "./design-image-service";
import { appendAgentDeliveryToChat } from "./ceo-chat-service";
import { withFileLock } from "./runtime/event-projector";
import { getRuntimeStore } from "./runtime/store";
import { dispatchManagedBusinessTask, isManagedV2Default } from "./runtime/work-dispatch";

const RUNNING_TASK_IDS = new Set<string>();
const MAX_CONCURRENT_CLI_TASKS = 2;
let activeCliTaskCount = 0;
const cliTaskWaitQueue: Array<() => void> = [];

async function acquireCliExecutionSlot(): Promise<void> {
  if (activeCliTaskCount < MAX_CONCURRENT_CLI_TASKS) {
    activeCliTaskCount++;
    return;
  }
  await new Promise<void>((resolve) => cliTaskWaitQueue.push(resolve));
  activeCliTaskCount++;
}

function releaseCliExecutionSlot(): void {
  activeCliTaskCount = Math.max(0, activeCliTaskCount - 1);
  const next = cliTaskWaitQueue.shift();
  if (next) next();
}

function nowStr(): string {
  const d = new Date();
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
}

function readEnvLocalMap(): Record<string, string> {
  const out: Record<string, string> = {};
  const candidates = [
    path.join(process.cwd(), ".env.local"),
    path.join(getGroupRoot(), "00-BAO-CAO-CHU-TICH", "web-portal", ".env.local"),
  ];
  for (const p of candidates) {
    if (!fs.existsSync(p)) continue;
    for (const line of fs.readFileSync(p, "utf-8").split(/\r?\n/)) {
      const m = line.match(/^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)\s*$/);
      if (m && m[2].trim()) out[m[1]] = m[2].trim().replace(/^["']|["']$/g, "");
    }
    break;
  }
  return out;
}

function getEnvVal(key: string, envMap: Record<string, string>): string {
  return (process.env[key] || envMap[key] || "").trim();
}

function getCeoBoardPath(): string {
  return path.join(getGroupRoot(), "TỔNG GIÁM ĐỐC (CEO)", "YEU-CAU", "ceo_work_board.json");
}

function getDeptTasksPath(deptRelPath: string): string {
  return path.join(getGroupRoot(), deptRelPath, "YEU-CAU", "agent_tasks.json");
}

function findTaskLocation(taskId: string): {
  dept: any;
  tasksPath: string;
  store: DeptTasksStore;
  index: number;
} | null {
  const cfg = getCompanyConfig();
  for (const d of cfg.departments_registry || []) {
    const p = getDeptTasksPath(d.path);
    const s = readJsonSafe<DeptTasksStore>(p, { schema_version: "1.1.0", department_id: d.id, tasks: [] });
    const idx = (s.tasks || []).findIndex((t) => t.task_id === taskId);
    if (idx !== -1) {
      return { dept: d, tasksPath: p, store: s, index: idx };
    }
  }
  return null;
}

function syncParentProgress(ceoAssignmentId: string | null, noteOverride?: string) {
  if (!ceoAssignmentId) return;
  const ceoPath = getCeoBoardPath();
  const board = readJsonSafe<CeoBoardStore>(ceoPath, {
    schema_version: "1.1.0",
    chairman_requests: [],
    ceo_assignments: [],
  });
  const asgIdx = board.ceo_assignments.findIndex((a) => a.assignment_id === ceoAssignmentId);
  if (asgIdx === -1) return;

  const cfg = getCompanyConfig();
  const linkedTasks: AgentTask[] = [];
  for (const d of cfg.departments_registry || []) {
    const s = readJsonSafe<DeptTasksStore>(getDeptTasksPath(d.path), { schema_version: "1.1.0", department_id: d.id, tasks: [] });
    for (const t of s.tasks || []) {
      if (t.ceo_assignment_id === ceoAssignmentId) linkedTasks.push(t);
    }
  }
  if (linkedTasks.length === 0) return;

  const avgPct = Math.round(linkedTasks.reduce((acc, t) => acc + (t.progress_pct || 0), 0) / linkedTasks.length);
  const asg = { ...board.ceo_assignments[asgIdx] };
  asg.progress_pct = avgPct;
  asg.updated_at = nowStr();

  if (linkedTasks.every((t) => t.status === "COMPLETED" || t.status === "DIRECTOR_RESOLVED")) {
    asg.status = "COMPLETED";
    asg.progress_pct = 100;
  } else if (linkedTasks.some((t) => t.status === "AGENT_ERROR" || t.status === "CANNOT_HANDLE")) {
    asg.status = "BLOCKED_ISSUE";
    asg.escalation_note =
      linkedTasks.find((t) => t.issue_reason)?.issue_reason || "Có Agent báo lỗi khi thực thi.";
  } else {
    asg.status = "IN_PROGRESS";
  }

  if (noteOverride) {
    const baseDesc = (asg.description || "").replace(/\n?\[Hàng đợi QUEUED[\s\S]*?\]/g, "").replace(/\n?\[Đang chạy RUNNING[\s\S]*?\]/g, "").replace(/\n?\[HOÀN THÀNH[\s\S]*?\]/g, "").trim();
    asg.description = `${baseDesc}\n${noteOverride}`.trim();
  }
  board.ceo_assignments[asgIdx] = asg;

  if (asg.chairman_request_id) {
    const reqIdx = board.chairman_requests.findIndex((r) => r.request_id === asg.chairman_request_id);
    if (reqIdx !== -1) {
      const siblingAsgs = board.ceo_assignments.filter((a) => a.chairman_request_id === asg.chairman_request_id);
      const reqAvg = Math.round(siblingAsgs.reduce((acc, a) => acc + (a.progress_pct || 0), 0) / siblingAsgs.length);
      board.chairman_requests[reqIdx].progress_pct = reqAvg;
      if (reqAvg >= 100) board.chairman_requests[reqIdx].status = "COMPLETED";
      else if (siblingAsgs.some((a) => a.status === "BLOCKED_ISSUE" || a.status === "DELAYED")) {
        board.chairman_requests[reqIdx].status = "DELAYED";
      } else {
        board.chairman_requests[reqIdx].status = "IN_PROGRESS";
      }
    }
  }
  writeJsonSafe(ceoPath, board);
}

/**
 * Pull LIVE Meta Graph API insights for this_month if Meta token & ad accounts are configured
 * and the task relates to advertising / revenue / profit.
 */
async function fetchLiveMetaAdsContext(envMap: Record<string, string>): Promise<string> {
  const token = getEnvVal("META_ADS_ACCESS_TOKEN", envMap) || getEnvVal("FACEBOOK_PAGE_ACCESS_TOKEN", envMap);
  const rawAccounts = getEnvVal("META_AD_ACCOUNT_IDS", envMap) || getEnvVal("META_AD_ACCOUNT_ID", envMap);
  if (!token || !rawAccounts) return "";

  const accountIds = rawAccounts
    .split(/[,\s]+/)
    .map((x) => x.trim())
    .filter(Boolean)
    .map((x) => (x.startsWith("act_") ? x : `act_${x}`));

  const apiVer = getEnvVal("META_API_VERSION", envMap) || "v21.0";
  const blocks: string[] = [];

  for (const actId of accountIds.slice(0, 3)) {
    try {
      const fields = "campaign_name,spend,impressions,reach,clicks,ctr,cpm,actions,action_values";
      const rows: any[] = [];
      let nextUrl: string | null = `https://graph.facebook.com/${apiVer}/${encodeURIComponent(actId)}/insights?level=campaign&date_preset=this_month&limit=200&fields=${encodeURIComponent(fields)}&access_token=${encodeURIComponent(token)}`;
      for (let page = 0; page < 4 && nextUrl; page++) {
        const ctrl = new AbortController();
        const timer = setTimeout(() => ctrl.abort(), 12000);
        const resp = await fetch(nextUrl, { signal: ctrl.signal });
        clearTimeout(timer);
        if (!resp.ok) break;
        const json: any = await resp.json();
        if (Array.isArray(json?.data)) rows.push(...json.data);
        nextUrl = json?.paging?.next || null;
      }
      if (rows.length === 0) continue;

      let totalSpend = 0;
      let totalMsgs = 0;
      let totalPurchases = 0;
      let totalRev = 0;
      const topLines: string[] = [];

      rows.sort((a: any, b: any) => Number(b.spend || 0) - Number(a.spend || 0));
      for (const r of rows) {
        const sp = Number(r.spend || 0);
        totalSpend += sp;
        const acts = Array.isArray(r.actions) ? r.actions : [];
        const vals = Array.isArray(r.action_values) ? r.action_values : [];
        const msg = Number(acts.find((a: any) => a.action_type === "onsite_conversion.messaging_conversation_started_7d")?.value || 0);
        const pur = Number(acts.find((a: any) => a.action_type === "omni_purchase" || a.action_type === "purchase")?.value || 0);
        const rev = Number(vals.find((a: any) => a.action_type === "omni_purchase" || a.action_type === "purchase")?.value || 0);
        totalMsgs += msg;
        totalPurchases += pur;
        totalRev += rev;
        if (topLines.length < 12 && sp > 0) {
          const roas = sp > 0 && rev > 0 ? (rev / sp).toFixed(2) + "x" : "0.00x";
          topLines.push(`  - ${r.campaign_name}: Spend=${Math.round(sp).toLocaleString("en-US")} VND | Tin nhắn=${msg} | Đơn=${pur} | DT=${Math.round(rev).toLocaleString("en-US")} VND | ROAS=${roas}`);
        }
      }

      blocks.push(
        `### LIVE Meta Graph API (${actId} — this_month)\n` +
          `- Tổng Spend gốc: ${Math.round(totalSpend).toLocaleString("en-US")} VND | Tin nhắn: ${totalMsgs} | Đơn (omni_purchase): ${totalPurchases} | DT Meta: ${Math.round(totalRev).toLocaleString("en-US")} VND | ROAS: ${totalSpend > 0 ? (totalRev / totalSpend).toFixed(2) : "0.00"}x\n` +
          topLines.join("\n")
      );
    } catch {
      // Non-fatal
    }
  }
  return blocks.join("\n\n");
}

function collectCorporateContext(task: AgentTask, dept: any): string {
  const root = getGroupRoot();
  const cfg = getCompanyConfig();
  const execRep = getExecutiveReport();
  const deptId = String(dept?.id || "");
  const parts: string[] = [
    `Công ty: ${cfg.legal_display_name || cfg.company_name || "Doanh nghiệp"}`,
    `Phòng ban thực thi: ${dept.name} (Mã: PHONG-${dept.code})`,
    `Nhân sự AI phụ trách: ${task.agent_display_name} (${task.employee_code})`,
    `KPI Tập đoàn hiện tại: ${execRep?.executive_kpis?.group_kpi_avg_pct ?? "N/A"}%`,
  ];

  // Extract any explicitly referenced BUSINESS DATA paths (including URL-encoded portal export links!)
  const descText = `${task.title || ""}\n${task.description || ""}`;
  const explicitPaths: string[] = [];
  const addExplicit = (rawPath: string) => {
    const clean = rawPath.replace(/[.,;:]+$/, "").trim();
    if (clean && !explicitPaths.includes(clean)) explicitPaths.push(clean);
  };
  const pathRegex = /BUSINESS DATA\/[^\s)\]`"'<>]+/gi;
  let m: RegExpExecArray | null;
  while ((m = pathRegex.exec(descText)) !== null) {
    addExplicit(m[0]);
  }
  const urlPathRegex = /[?&]path=([^&\s)\]`"'<>]+)/gi;
  while ((m = urlPathRegex.exec(descText)) !== null) {
    try {
      const decoded = decodeURIComponent(m[1]).replace(/\\/g, "/");
      if (/^BUSINESS DATA\//i.test(decoded)) addExplicit(decoded);
    } catch {}
  }

  // Inline key content of explicitly referenced markdown/text reports (e.g. linked via /api/deliverables/export?path=...)
  const rootResolved = path.resolve(root);
  for (const rel of explicitPaths) {
    if (!/\.(?:md|txt|csv|json)$/i.test(rel)) continue;
    const abs = path.resolve(root, rel.replace(/\\/g, "/").replace(/^\/+/, ""));
    if (!abs.startsWith(rootResolved + path.sep) || !fs.existsSync(abs)) continue;
    try {
      const st = fs.statSync(abs);
      if (st.isFile() && st.size > 0 && st.size <= 300_000) {
        const snippet = fs.readFileSync(abs, "utf-8").slice(0, 7500);
        parts.push(`### Nội dung tệp được Chủ tịch dẫn chiếu trực tiếp (${rel})\n${snippet}`);
      }
    } catch {}
  }

  // Scoped Fashion Supply Chain slice (strictly filtered by department to avoid burning tokens!)
  const scPath = path.join(root, "00-HE-THONG-THONG-TIN-CHUNG", "07-THOI-TRANG-MINH-CHAU", "fashion_supply_chain.json");
  if (fs.existsSync(scPath)) {
    const sc = readJsonSafe<any>(scPath, null);
    if (sc) {
      const scBlocks: string[] = [];
      const needSupply = ["orch-ceo", "orch-vp-chu-tich", "orch-ban-giam-sat", "orch-san-xuat", "orch-thiet-ke", "orch-tai-chinh"].includes(deptId);
      const needFabric = ["orch-ceo", "orch-nhap-khau", "orch-thiet-ke", "orch-san-xuat"].includes(deptId);
      const needStockVtp = ["orch-ceo", "orch-kho-dong-don", "orch-kinh-doanh-online", "orch-tai-chinh"].includes(deptId);

      if (needSupply && Array.isArray(sc.partners)) {
        scBlocks.push(
          `Đối tác SX (${sc.partners.length}):\n` +
            sc.partners.map((p: any) => `  - ${p.partner_id} | ${p.name} | Chuyên: ${p.specialty} | Công suất: ${p.capacity_per_week} sp/tuần`).join("\n")
        );
      }
      if (needSupply && Array.isArray(sc.production_orders)) {
        scBlocks.push(
          `Lệnh SX đang chạy (${sc.production_orders.length}):\n` +
            sc.production_orders
              .map((po: any) => `  - ${po.po_id} | Xưởng: ${po.partner_name} | Mẫu: ${po.design_code} | ${po.completed_qty}/${po.total_qty} sp | ${po.stage} | Hạn: ${po.due_date}${po.issue_flag ? ` | CẢNH BÁO: ${po.issue_flag}` : ""}`)
              .join("\n")
        );
      }
      if (needFabric && Array.isArray(sc.fabrics)) {
        scBlocks.push(
          `Vải đầu vào (${sc.fabrics.length}):\n` +
            sc.fabrics.map((f: any) => `  - ${f.fabric_id} | ${f.name} | Tồn: ${f.stock_qty}/${f.min_threshold} ${f.unit} | NCC: ${f.supplier} | QC: ${f.qc_status}`).join("\n")
        );
      }
      if (needStockVtp && Array.isArray(sc.warehouse_skus)) {
        scBlocks.push(
          `Tồn kho SKU (${sc.warehouse_skus.length}):\n` +
            sc.warehouse_skus.map((s: any) => `  - ${s.sku} | Kho thực: ${s.physical_stock} | Pancake: ${s.pancake_stock} | Shopee: ${s.shopee_stock} | TikTok: ${s.tiktok_stock} | ${s.status}`).join("\n")
        );
      }
      if (needStockVtp && Array.isArray(sc.shipments_vtp)) {
        scBlocks.push(
          `Vận đơn Viettel Post (${sc.shipments_vtp.length}):\n` +
            sc.shipments_vtp.map((v: any) => `  - ${v.tracking_code} | ${v.order_code} | COD: ${v.cod_amount}đ | ${v.vtp_status} | ${v.vtp_note}`).join("\n")
        );
      }
      if (scBlocks.length > 0) {
        parts.push(`### Dữ liệu Vận hành đúng phạm vi phòng (${dept.code})\n${scBlocks.join("\n")}`);
      }
    }
  }

  // Strictly Token-Budgeted Scoped Context from BUSINESS DATA (IN/<dept>, allowed data-sync, own OUT, IN/chung Index-Only)
  const scoped = buildScopedAiContextForDepartment(deptId, descText, explicitPaths);
  parts.push(
    `### Kho Dữ Liệu Phân Vùng Tiết Kiệm Token (${scoped.estimated_tokens_used}/${scoped.token_budget} tokens · Tiết kiệm ~${scoped.savings_pct}%)\n` +
      `Phạm vi đọc được cấp quyền: ${scoped.allowed_folders.join(", ")}\n` +
      (scoped.context_text || "(Chưa có tệp mới trong kho riêng của phòng).")
  );

  return parts.join("\n\n");
}

async function callGeminiApi(model: string, prompt: string, apiKey: string): Promise<{ ok: boolean; text: string; error?: string }> {
  try {
    const safeModel = model.includes("veo") || model.includes("imagen") ? "gemini-2.5-flash" : model;
    const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(safeModel)}:generateContent?key=${encodeURIComponent(apiKey)}`;
    const resp = await fetch(url, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ contents: [{ parts: [{ text: prompt }] }] }),
    });
    const j: any = await resp.json();
    if (!resp.ok) return { ok: false, text: "", error: j?.error?.message || `HTTP ${resp.status}` };
    const txt = j?.candidates?.[0]?.content?.parts?.map((p: any) => p.text || "").join("\n").trim() || "";
    return txt ? { ok: true, text: txt } : { ok: false, text: "", error: "Gemini API trả về nội dung rỗng" };
  } catch (e: any) {
    return { ok: false, text: "", error: e?.message || "Gemini API error" };
  }
}

async function callAnthropicApi(model: string, prompt: string, apiKey: string): Promise<{ ok: boolean; text: string; error?: string }> {
  try {
    const resp = await fetch("https://api.anthropic.com/v1/messages", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "x-api-key": apiKey,
        "anthropic-version": "2023-06-01",
      },
      body: JSON.stringify({
        model,
        max_tokens: 3500,
        messages: [{ role: "user", content: prompt }],
      }),
    });
    const j: any = await resp.json();
    if (!resp.ok) return { ok: false, text: "", error: j?.error?.message || `HTTP ${resp.status}` };
    const txt = (j?.content || []).map((c: any) => c.text || "").join("\n").trim();
    return txt ? { ok: true, text: txt } : { ok: false, text: "", error: "Anthropic API trả về rỗng" };
  } catch (e: any) {
    return { ok: false, text: "", error: e?.message || "Anthropic API error" };
  }
}

async function callOpenAiApi(model: string, prompt: string, apiKey: string): Promise<{ ok: boolean; text: string; error?: string }> {
  try {
    const safeModel = model.includes("codex") ? "gpt-4.1-mini" : model;
    const resp = await fetch("https://api.openai.com/v1/chat/completions", {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${apiKey}` },
      body: JSON.stringify({ model: safeModel, messages: [{ role: "user", content: prompt }] }),
    });
    const j: any = await resp.json();
    if (!resp.ok) return { ok: false, text: "", error: j?.error?.message || `HTTP ${resp.status}` };
    const txt = j?.choices?.[0]?.message?.content?.trim() || "";
    return txt ? { ok: true, text: txt } : { ok: false, text: "", error: "OpenAI API trả về rỗng" };
  } catch (e: any) {
    return { ok: false, text: "", error: e?.message || "OpenAI API error" };
  }
}

async function runLiveModelWithFailover(
  preferredProvider: string,
  preferredModel: string,
  prompt: string,
  envMap: Record<string, string>,
  opts: {
    departmentId?: string;
    taskId?: string;
    agentId?: string;
    employeeCode?: string;
    title?: string;
    images?: string[];
  } = {}
): Promise<{ ok: boolean; content: string; executedModel: string; notes: string }> {
  const errors: string[] = [];
  const tried = new Set<string>();
  const attempts: Array<{ id: string; label: string; run: () => Promise<{ ok: boolean; text: string; engine?: string; error?: string }> }> = [];

  const geminiKey = getEnvVal("GEMINI_API_KEY", envMap);
  const anthropicKey = getEnvVal("ANTHROPIC_API_KEY", envMap);
  const openaiKey = getEnvVal("OPENAI_API_KEY", envMap);
  const settings = getSystemSettings();
  const preferDaemon = settings.execution_engine_mode !== "DIRECT_CLI_API";
  const root = getGroupRoot();
  const images = Array.isArray(opts.images) ? opts.images : [];
  const isAuditDept = opts.departmentId === "orch-ban-giam-sat";
  const taskMeta = {
    task_id: opts.taskId || "",
    agent_id: opts.agentId || "",
    employee_code: opts.employeeCode || "",
    department_id: opts.departmentId || "",
    title: opts.title || "",
  };

  const pushAgyAttempt = (id: string, model: string, effort: string) => {
    if (tried.has(id)) return;
    tried.add(id);
    attempts.push({
      id,
      label: `antigravity/${model}`,
      run: async () => {
        const r = await executeViaSelectedCli({
          job_id: opts.taskId ? `TASK-${opts.taskId}-${id}` : undefined,
          scope: opts.departmentId || "",
          kind: "task",
          persist_session: false,
          meta: taskMeta,
          cli_tool: "agy",
          model,
          effort,
          permission_mode: "read-only",
          prompt,
          images,
          cwd: root,
          timeout_ms: 240000,
          prefer_daemon: preferDaemon,
        });
        return r.ok && (r.text || "").trim().length > 20
          ? { ok: true, text: r.text!.trim(), engine: r.engine }
          : { ok: false, text: "", error: r.error || "agy CLI failed" };
      },
    });
  };

  const pushCodexAttempt = (model: string, effort = "low") => {
    if (tried.has("codex-cli")) return;
    tried.add("codex-cli");
    attempts.push({
      id: "codex-cli",
      label: `codex/${model || "default"}`,
      run: async () => {
        const r = await executeViaSelectedCli({
          job_id: opts.taskId ? `TASK-${opts.taskId}-codex` : undefined,
          scope: opts.departmentId || "",
          kind: "task",
          persist_session: false,
          meta: taskMeta,
          cli_tool: "codex",
          model: model || "codex-oauth",
          effort,
          permission_mode: "read-only",
          prompt,
          images,
          cwd: root,
          timeout_ms: 300000,
          prefer_daemon: preferDaemon,
        });
        return r.ok && (r.text || "").trim().length > 20
          ? { ok: true, text: r.text!.trim(), engine: r.engine }
          : { ok: false, text: "", error: r.error || "Codex CLI failed" };
      },
    });
  };

  const pushClaudeCliAttempt = (model: string) => {
    if (tried.has("claude-cli")) return;
    tried.add("claude-cli");
    attempts.push({
      id: "claude-cli",
      label: `claude/${model}`,
      run: async () => {
        const r = await executeViaSelectedCli({
          job_id: opts.taskId ? `TASK-${opts.taskId}-claude` : undefined,
          scope: opts.departmentId || "",
          kind: "task",
          persist_session: false,
          meta: taskMeta,
          cli_tool: "claude",
          model,
          effort: "medium",
          permission_mode: "read-only",
          prompt,
          cwd: root,
          timeout_ms: 240000,
          prefer_daemon: preferDaemon,
        });
        return r.ok && (r.text || "").trim().length > 20
          ? { ok: true, text: r.text!.trim(), engine: r.engine }
          : { ok: false, text: "", error: r.error || "Claude CLI failed" };
      },
    });
  };

  const pushProviderAttempts = (provRaw: string, modRaw: string) => {
    const prov = String(provRaw || "").toLowerCase();
    const mod = String(modRaw || "").trim();

    if (prov === "antigravity" || prov === "google") {
      const agyTarget = mod && !/imagen|veo/i.test(mod) ? mod : "gemini-4-neon-medium";
      pushAgyAttempt(`agy-${agyTarget}`, agyTarget, "medium");
      if (geminiKey && !tried.has("google-api")) {
        tried.add("google-api");
        attempts.push({ id: "google-api", label: `google/${mod || "gemini-2.5-flash"}`, run: () => callGeminiApi(mod || "gemini-2.5-flash", prompt, geminiKey) });
      }
      return;
    }

    if (prov === "openai" || prov === "codex") {
      if (openaiKey && !tried.has("openai-api")) {
        tried.add("openai-api");
        attempts.push({ id: "openai-api", label: `openai/${mod || "gpt-4.1-mini"}`, run: () => callOpenAiApi(mod || "gpt-4.1-mini", prompt, openaiKey) });
      }
      pushCodexAttempt(mod, "low");
      return;
    }

    if (prov === "anthropic" || prov === "claude") {
      const agyClaudeModel = /opus/i.test(mod) ? "claude-opus-5-5-medium" : "claude-sonnet-5-5-medium";
      pushAgyAttempt(`agy-${agyClaudeModel}`, agyClaudeModel, "medium");
      pushClaudeCliAttempt(mod || "claude-sonnet-4-6");
      if (anthropicKey && !tried.has("anthropic-api")) {
        tried.add("anthropic-api");
        attempts.push({ id: "anthropic-api", label: `anthropic/${mod || "claude-sonnet-4-6"}`, run: () => callAnthropicApi(mod || "claude-sonnet-4-6", prompt, anthropicKey) });
      }
      return;
    }
  };

  // 1. Try preferred department/routing provider first
  pushProviderAttempts(preferredProvider, preferredModel);

  // 2. Smart failover keeping Cross-Model Audit independence for Ban Giam Sat
  if (isAuditDept) {
    pushCodexAttempt("codex-oauth", "low");
    pushAgyAttempt("agy-claude-opus-5-5-medium", "claude-opus-5-5-medium", "medium");
    pushAgyAttempt("agy-gemini-4-neon-medium", "gemini-4-neon-medium", "medium");
  } else {
    pushAgyAttempt("agy-gemini-4-neon-medium", "gemini-4-neon-medium", "medium");
    pushAgyAttempt("agy-claude-sonnet-5-5-medium", "claude-sonnet-5-5-medium", "medium");
    pushCodexAttempt("codex-oauth", "low");
  }

  for (const att of attempts) {
    const res = await att.run();
    if (res.ok && res.text.trim()) {
      const usedEngine = res.engine || att.label;
      const failoverNote = errors.length > 0 ? ` (tự chuyển dự phòng sau khi: ${errors.join("; ")})` : "";
      return {
        ok: true,
        content: res.text.trim(),
        executedModel: usedEngine,
        notes: `Thực thi AI LIVE bằng ${usedEngine}${failoverNote}`,
      };
    }
    errors.push(`${att.label}: ${res.error || "failed"}`);
  }

  return {
    ok: false,
    content: "",
    executedModel: "",
    notes: `Tất cả model/CLI đều không phản hồi (${errors.join(" | ")})`,
  };
}

export async function executeAgentTaskNow(
  taskId: string,
  opts?: { allowLegacyExplicit?: boolean }
): Promise<{
  ok: boolean;
  task: AgentTask;
  run_id?: string;
  execution_engine?: "managed_v2" | "legacy";
  output_file?: string;
  executed_model?: string;
  error?: string;
}> {
  if (RUNNING_TASK_IDS.has(taskId)) {
    const loc0 = findTaskLocation(taskId);
    if (!loc0) throw new Error(`Không tìm thấy đầu việc '${taskId}'`);
    return { ok: true, task: loc0.store.tasks[loc0.index] };
  }

  const loc = findTaskLocation(taskId);
  if (!loc) throw new Error(`Không tìm thấy đầu việc '${taskId}'`);

  // Priority 1 & CRIT-04: Both engines MUST share & enforce Runtime v2 task claim ownership (FAIL-CLOSED)!
  let runtimeStore;
  try {
    runtimeStore = getRuntimeStore();
  } catch (err: any) {
    return {
      ok: false,
      task: loc.store.tasks[loc.index],
      error: `Không thể truy cập Runtime v2 claim store để xác minh khóa đầu việc '${taskId}' (fail-closed): ${err?.message || err}`,
    };
  }
  runtimeStore.reapExpiredExternalClaims(taskId);
  const activeClaim = runtimeStore.getTaskClaim(taskId);
  if (activeClaim) {
    return {
      ok: false,
      task: loc.store.tasks[loc.index],
      run_id: activeClaim.run_id,
      execution_engine: "managed_v2",
      error: `Đầu việc '${taskId}' đang được giữ quyền xử lý bởi '${activeClaim.owner_id}' (run ${activeClaim.run_id}) — từ chối chạy trùng.`,
    };
  }

  // Priority 1: Unless caller explicitly chose legacy engine, route transparently through Managed Runtime v2!
  if (!opts?.allowLegacyExplicit && isManagedV2Default()) {
    const dispatched = await dispatchManagedBusinessTask({ taskId });
    const latestLoc = findTaskLocation(taskId);
    return {
      ok: true,
      task: latestLoc ? latestLoc.store.tasks[latestLoc.index] : loc.store.tasks[loc.index],
      run_id: dispatched.run_id,
      execution_engine: "managed_v2",
    };
  }

  // CRIT-04: Acquire a REAL shared claim row in `runtime_claims` BEFORE executing legacy runner!
  const legacyClaimRunId = `LEGACY-${Date.now().toString(36).toUpperCase()}-${Math.random().toString(36).slice(2, 6).toUpperCase()}`;
  const acquired = runtimeStore.acquireExternalTaskClaim(taskId, legacyClaimRunId, "legacy-runner", 600_000);
  if (!acquired.ok) {
    return {
      ok: false,
      task: loc.store.tasks[loc.index],
      run_id: acquired.existing_run_id,
      execution_engine: "managed_v2",
      error: `Không thể chiếm khóa đầu việc '${taskId}' — đang bị giữ bởi '${acquired.existing_owner}' (${acquired.existing_run_id}).`,
    };
  }

  RUNNING_TASK_IDS.add(taskId);
  try {
    const { dept, tasksPath, store, index } = loc;
    const task = { ...store.tasks[index] };
    markLiveTaskRunning({
      task_id: task.task_id,
      agent_id: task.agent_id,
      employee_code: task.employee_code,
      department_id: dept.id,
      title: task.title,
    });
    const envMap = readEnvLocalMap();
    const routing = await getModelRoutingConfig();
    const deptProf = routing.department_model_profiles[dept.id];
    const prefProvider = deptProf?.resolution?.effective_provider || routing.effective_ceo_brain.provider || "openai";
    const prefModel = deptProf?.resolution?.effective_model || routing.effective_ceo_brain.model || "gpt-5-codex";

    // Mark RUNNING immediately on disk so live UI sees spinner & active progress
    task.status = "IN_PROGRESS";
    task.execution_stage = "RUNNING";
    task.progress_pct = Math.max(25, task.progress_pct || 0);
    task.planned_model = `${prefProvider}/${prefModel}`;
    task.updated_at = nowStr();
    store.tasks[index] = task;
    writeJsonSafe(tasksPath, store);
    syncParentProgress(
      task.ceo_assignment_id,
      `[Đang chạy RUNNING · Đang gọi Agent thực thi (${prefProvider}/${prefModel}) lúc ${task.updated_at}]`
    );

    // Gather grounded company context + LIVE Meta Ads if task relates to ads/revenue/profit
    const corpContext = collectCorporateContext(task, dept);
    const wantsAds = /quảng cáo|ads|doanh thu|lợi nhuận|roas|pancake|marketing|bán hàng/i.test(
      `${task.title} ${task.description}`
    );
    const liveMetaBlock = wantsAds ? await fetchLiveMetaAdsContext(envMap) : "";

    // Advance progress to 55% while model generates deliverable
    const freshLocMid = findTaskLocation(taskId);
    if (freshLocMid) {
      freshLocMid.store.tasks[freshLocMid.index].progress_pct = 55;
      freshLocMid.store.tasks[freshLocMid.index].updated_at = nowStr();
      writeJsonSafe(freshLocMid.tasksPath, freshLocMid.store);
    }

    const isDesignTask = isVisualDesignTask(dept.id, task.title, task.description);

    // For visual / fashion design tasks, IMMEDIATELY generate real high-res design PNG plates!
    let generatedDesigns: GeneratedDesignAsset[] = [];
    if (isDesignTask) {
      try {
        generatedDesigns = await generateDesignImagesForTask({
          dept,
          agentName: task.agent_display_name || "Nhật Minh",
          employeeCode: task.employee_code || "NV-AI-015",
          taskTitle: task.title,
          taskDescription: task.description,
          envMap,
        });
      } catch {
        generatedDesigns = [];
      }
    }

    const designContextBlock =
      generatedDesigns.length > 0
        ? `\n=== BỘ ${generatedDesigns.length} ẢNH THIẾT KẾ THẬT ĐÃ XUẤT XONG NGAY HÔM NAY ===\n` +
          generatedDesigns
            .map((d, idx) => `${idx + 1}. ${d.code} — ${d.name} | ${d.tier} | Giá mục tiêu: ${d.target_price} | Vải: ${d.fabric_name} | File ảnh: ${d.relative_path} | Tóm tắt: ${d.summary}`)
            .join("\n")
        : "";

    const imgPaths: string[] = [];
    const rxImg = /BUSINESS DATA\/[^\s)\]`"'<>]+\.(?:png|jpe?g|webp|gif)/gi;
    let imMatch: RegExpExecArray | null;
    while ((imMatch = rxImg.exec(`${task.title}\n${task.description}`)) !== null) {
      if (!imgPaths.includes(imMatch[0])) imgPaths.push(imMatch[0]);
    }
    const rootAbs = path.resolve(getGroupRoot());
    const imgAbsPaths = imgPaths
      .map((rel) => path.resolve(rootAbs, rel.replace(/\\/g, "/").replace(/^\/+/, "")))
      .filter((abs) => abs.startsWith(rootAbs + path.sep) && fs.existsSync(abs))
      .slice(0, 3);

    const prompt = [
      `Bạn là AI Agent chính thức của doanh nghiệp, tuân thủ tuyệt đối luật không báo cáo ảo (ERR-003) và LUẬT TỐC ĐỘ THỜI GIAN THỰC:`,
      `- TUYỆT ĐỐI KHÔNG hẹn ngày mai, KHÔNG hẹn 2–3 ngày sau, KHÔNG viết "em đề xuất sẽ làm vào ngày...". Toàn bộ nội dung sản phẩm/thiết kế PHẢI HOÀN THÀNH NGAY LẬP TỨC trong báo cáo này!`,
      `- TUYỆT ĐỐI KHÔNG chạy lệnh shell, KHÔNG đọc thêm file ngoài — dùng đúng dữ liệu đã cung cấp sẵn bên dưới${imgAbsPaths.length > 0 ? " (chỉ được phép xem ảnh đính kèm đã chỉ định)" : ""}.`,
      `Nhiệm vụ cần hoàn thành NGAY:`,
      `- Mã việc: ${task.task_id}`,
      `- Tiêu đề: ${task.title}`,
      `- Yêu cầu chi tiết: ${task.description}`,
      `- Phòng ban: ${dept.name} (PHONG-${dept.code})`,
      `- Nhân sự phụ trách: ${task.agent_display_name} (${task.employee_code})`,
      `- Thời điểm hoàn thành: ${nowStr()}`,
      ``,
      `=== NGỮ CẢNH & DỮ LIỆU THẬT CỦA DOANH NGHIỆP ===`,
      corpContext,
      liveMetaBlock ? `\n=== DỮ LIỆU META ADS LIVE VỪA KÉO TRỰC TIẾP TỪ GRAPH API ===\n${liveMetaBlock}` : "",
      designContextBlock,
      ``,
      `Hãy xuất BÁO CÁO / HỒ SƠ THÀNH PHẨM HOÀN CHỈNH bằng tiếng Việt (Markdown rõ ràng có bảng thông số/số liệu, phân tích chi tiết từng hạng mục, đối chiếu lỗi sai nếu có, kiểm soát rủi ro và đề xuất phương án triển khai ngay cho Chủ tịch). Chỉ trả về nội dung Markdown hoàn chỉnh.`,
    ].join("\n");

    // FULL-TOOL PASEO ENGINE: Automatically route Chrome / DevTools / Playwright / LDPlayer / Code tasks to live Paseo Agent!
    const rtCfg = getRuntimeConfig();
    const shouldUsePaseo =
      rtCfg.paseo.enabled &&
      (rtCfg.execution_mode === "PASEO_FULL_TOOL" ||
        (rtCfg.execution_mode === "AUTO" && needsFullToolExecution(`${task.title} ${task.description}`)));

    if (shouldUsePaseo) {
      const paseoRes = await launchPaseoFullToolAgent({
        title: `[PHONG-${dept.code}] ${task.title}`,
        prompt,
        department_id: dept.id,
        task_id: task.task_id,
        image_relative_paths: imgPaths,
        wait_for_completion: false,
      });

      if (paseoRes.ok && paseoRes.paseo_agent_id) {
        const runningLoc = findTaskLocation(taskId);
        if (runningLoc) {
          const rtTask = { ...runningLoc.store.tasks[runningLoc.index] };
          rtTask.status = "IN_PROGRESS";
          rtTask.execution_stage = "RUNNING";
          // RT-01: Do NOT fabricate fake 65% progress — keep real measured progress_pct (0 if unmeasured)
          rtTask.progress_pct = Math.max(0, rtTask.progress_pct || 0);
          rtTask.executed_model = `${paseoRes.provider_used} (Paseo Full-Tool)`;
          rtTask.output_summary = `Đang chạy trên Paseo Full-Tool Agent (${paseoRes.paseo_agent_id.slice(0, 8)}) — tiến độ thực sẽ cập nhật khi có bằng chứng hoàn thành/artifact.`;
          rtTask.updated_at = nowStr();
          runningLoc.store.tasks[runningLoc.index] = rtTask;
          writeJsonSafe(runningLoc.tasksPath, runningLoc.store);
          syncParentProgress(
            rtTask.ceo_assignment_id,
            `[Đang chạy FULL-TOOL trên Paseo Agent ${paseoRes.paseo_agent_id.slice(0, 8)} · ${paseoRes.provider_used}]`
          );
          await syncWorkTablesToMySql();
          return {
            ok: true,
            task: rtTask,
            executed_model: `${paseoRes.provider_used} (Paseo Full-Tool)`,
          };
        }
      }
    }

    let aiRes: { ok: boolean; content: string; executedModel: string; notes: string };
    await acquireCliExecutionSlot();
    try {
      aiRes = await runLiveModelWithFailover(prefProvider, prefModel, prompt, envMap, {
        departmentId: dept.id,
        taskId: task.task_id,
        agentId: task.agent_id,
        employeeCode: task.employee_code,
        title: task.title,
        images: imgAbsPaths,
      });
    } finally {
      releaseCliExecutionSlot();
    }

    const finalLoc = findTaskLocation(taskId);
    if (!finalLoc) throw new Error(`Đầu việc '${taskId}' bị thay đổi trong lúc chạy.`);
    const finalTask = { ...finalLoc.store.tasks[finalLoc.index] };

    if (!aiRes.ok && generatedDesigns.length === 0) {
      finalTask.status = "AGENT_ERROR";
      finalTask.execution_stage = "FAILED";
      finalTask.reported_to_director = true;
      finalTask.escalated_level = "DIRECTOR";
      finalTask.issue_reason = aiRes.notes;
      finalTask.updated_at = nowStr();
      finalLoc.store.tasks[finalLoc.index] = finalTask;
      writeJsonSafe(finalLoc.tasksPath, finalLoc.store);
      syncParentProgress(finalTask.ceo_assignment_id);
      return { ok: false, task: finalTask, error: aiRes.notes };
    }

    // Build visual design gallery section if design PNG images were generated
    const designGalleryMd =
      generatedDesigns.length > 0
        ? [
            `# BỘ ${generatedDesigns.length} ẢNH THIẾT KẾ HOÀN CHỈNH TRÌNH CHỦ TỊCH`,
            ``,
            `| STT | Mã mẫu | Tên thiết kế | Phân khúc | Giá mục tiêu | Chất liệu chính |`,
            `|---:|---|---|---|---|---|`,
            ...generatedDesigns.map(
              (d, idx) => `| ${idx + 1} | **${d.code}** | ${d.name} | ${d.tier} | **${d.target_price}** | ${d.fabric_name} |`
            ),
            ``,
            ...generatedDesigns.flatMap((d, idx) => [
              `## Mẫu ${idx + 1}: ${d.code} — ${d.name}`,
              `![${d.code} — ${d.name} (${d.target_price})](${d.preview_url})`,
              `- **Phân khúc:** ${d.tier} · **Giá bán mục tiêu:** ${d.target_price}`,
              `- **Tóm tắt kỹ thuật:** ${d.summary}`,
              `- **Tệp ảnh thiết kế gốc:** \`${d.relative_path}\``,
              ``,
            ]),
            `---`,
            ``,
          ].join("\n")
        : "";

    const effectiveExecutedModel = aiRes.ok
      ? generatedDesigns.length > 0
        ? `${aiRes.executedModel} + ${generatedDesigns[0].engine}`
        : aiRes.executedModel
      : generatedDesigns[0]?.engine || "Atelier Design Renderer";

    const finalMarkdownBody = designGalleryMd + (aiRes.ok ? aiRes.content : "");

    // Build rule-compliant filename & save report into BOTH department BAO-CAO and BUSINESS DATA/OUT
    const cleanTitle = task.title
      .replace(/^\[.*?\]\s*/g, "")
      .replace(/^Điều phối:\s*/i, "")
      .replace(/^Thực thi & kiểm chứng:\s*/i, "")
      .trim() || "BaoCaoThucThi";
    const fileName = buildCompliantFileName({
      title: cleanTitle,
      agent: task.agent_display_name || "Agent",
      dept_code: dept.code,
      ext: "md",
    });
    const root = getGroupRoot();
    ensureStructuredBusinessDataDirs();
    const deptOutSlug = getDepartmentDataSlug(dept);
    const deptReportPath = path.join(root, dept.path, "BAO-CAO", fileName);
    const bizOutPath = path.join(root, "BUSINESS DATA", "OUT", deptOutSlug, fileName);

    const reportHeader =
      `<!-- Generated LIVE by ${effectiveExecutedModel} | Task: ${task.task_id} | At: ${nowStr()} -->\n\n`;
    const relBizOut = `BUSINESS DATA/OUT/${deptOutSlug}/${fileName}`;

    // CRIT-04: Verify we STILL hold our exact shared SQLite claim BEFORE writing ANY files to BAO-CAO/ or BUSINESS DATA/OUT/!
    const preWriteClaim = runtimeStore.getTaskClaim(taskId);
    if (!preWriteClaim || preWriteClaim.run_id !== legacyClaimRunId) {
      return {
        ok: false,
        task: finalTask,
        execution_engine: "managed_v2",
        error: `Legacy runner đã mất quyền sở hữu claim cho đầu việc '${taskId}' (hiện thuộc ${preWriteClaim?.run_id || "none"}) — hủy ghi tệp BAO-CAO/OUT và không đánh dấu COMPLETED.`,
      };
    }

    fs.mkdirSync(path.dirname(deptReportPath), { recursive: true });
    fs.mkdirSync(path.dirname(bizOutPath), { recursive: true });
    fs.writeFileSync(deptReportPath, reportHeader + finalMarkdownBody + "\n", "utf-8");
    fs.writeFileSync(bizOutPath, reportHeader + finalMarkdownBody + "\n", "utf-8");

    // Priority 1 & CRIT-04: Re-verify our exact claim under file lock BEFORE updating agent_tasks.json (fail-closed)!
    let claimBlocked = false;
    withFileLock(finalLoc.tasksPath, () => {
      const liveClaim = runtimeStore.getTaskClaim(taskId);
      if (!liveClaim || liveClaim.run_id !== legacyClaimRunId) {
        claimBlocked = true;
        return;
      }
      const latestStore = readJsonSafe<DeptTasksStore>(finalLoc.tasksPath, finalLoc.store);
      const latestIdx = (latestStore.tasks || []).findIndex((t) => t.task_id === taskId);
      if (latestIdx === -1) return;
      finalTask.status = "COMPLETED";
      finalTask.execution_stage = "SUCCEEDED";
      finalTask.execution_engine = "legacy";
      finalTask.progress_pct = 100;
      finalTask.executed_model = effectiveExecutedModel;
      finalTask.output_artifact_path = relBizOut;
      finalTask.output_summary =
        generatedDesigns.length > 0
          ? `Hoàn thành NGAY ${generatedDesigns.length} ảnh thiết kế (.png) + hồ sơ kỹ thuật chi tiết tại ${relBizOut}.`
          : `${aiRes.notes}. Đã xuất báo cáo chuẩn luật cứng tại ${relBizOut}.`;
      finalTask.issue_reason = "";
      finalTask.data_origin = "LIVE";
      finalTask.updated_at = nowStr();
      latestStore.tasks[latestIdx] = finalTask;
      writeJsonSafe(finalLoc.tasksPath, latestStore);
    });
    if (claimBlocked) {
      return {
        ok: false,
        task: finalTask,
        execution_engine: "managed_v2",
        error: `Đầu việc '${taskId}' đã mất khóa hoặc thuộc quyền quản lý Runtime Coordinator v2 — chặn legacy runner ghi đè COMPLETED.`,
      };
    }

    syncParentProgress(
      finalTask.ceo_assignment_id,
      `[HOÀN THÀNH 100% · Thực thi bởi ${effectiveExecutedModel} · Báo cáo: ${relBizOut}${generatedDesigns.length > 0 ? ` · ${generatedDesigns.length} ảnh thiết kế .png` : ""}]`
    );

    // AUTO-DELIVER COMPLETED DESIGN IMAGES / RESULTS STRAIGHT BACK INTO DEPARTMENT CHAT!
    if (generatedDesigns.length > 0) {
      try {
        const chatAtts = generatedDesigns.map((d) => ({
          id: d.id,
          filename: `${d.code} — ${d.name}.png`,
          stored_name: d.stored_name,
          mime_type: "image/png",
          size_bytes: d.size_bytes,
          is_image: true,
          relative_path: d.relative_path,
          explorer_path: d.explorer_path,
          preview_url: d.preview_url,
        }));
        const reportActionLink = `[📄 Xem & Duyệt Hồ sơ Thiết kế](/api/deliverables?path=${encodeURIComponent(relBizOut)})`;
        const galleryActionLink = `[🖼️ Mở Thư viện Ảnh Mẫu (${generatedDesigns.length} ảnh)](/du-lieu-doanh-nghiep?folder=${encodeURIComponent(`OUT/${deptOutSlug}/designs`)})`;
        const summaryLines = [
          `**${dept.name} — BÀN GIAO NGAY ${generatedDesigns.length} ẢNH THIẾT KẾ HOÀN CHỈNH (Mã việc \`${finalTask.task_id}\`):**`,
          `Dạ thưa Chủ tịch, em vừa hoàn tất **${generatedDesigns.length} bản vẽ thiết kế mặt trước + mặt sau kèm bảng vải, bảng màu, thông số size S/M/L và tiêu chí chống hoàn** trình Chủ tịch duyệt ngay bên trên (bấm trực tiếp vào từng ảnh để phóng to sắc nét trên Web/Mobile ạ):`,
          ``,
          ...generatedDesigns.map(
            (d, idx) => `- **Mẫu ${idx + 1} (${d.code}) — ${d.name}:** ${d.tier} · Giá mục tiêu **${d.target_price}** · Vải: ${d.fabric_name}.`
          ),
          ``,
          `${reportActionLink}  ${galleryActionLink}`,
          `Chủ tịch duyệt mẫu nào em cho ra rập & may mẫu ngay lập tức ạ!`,
        ].join("\n");

        appendAgentDeliveryToChat(dept.id, {
          content: summaryLines,
          attachments: chatAtts,
          brainUsed: effectiveExecutedModel,
        });
        // If order originated from Chairman->CEO board, mirror design images into Chairman Chat too!
        if (finalTask.ceo_assignment_id && !/^\[PHÒNG\]/i.test(finalTask.title || "")) {
          appendAgentDeliveryToChat("chu-tich", {
            content: summaryLines,
            attachments: chatAtts,
            brainUsed: effectiveExecutedModel,
            speakerOverride: {
              label: `${finalTask.agent_display_name} (${finalTask.employee_code}) · ${dept.code}`,
              name: finalTask.agent_display_name,
              title: dept.name,
              code: finalTask.employee_code,
            },
          });
        }
      } catch {
        // non-fatal
      }
    }

    await appendActivityLog({
      agent_id: finalTask.agent_id,
      employee_code: finalTask.employee_code,
      display_name: finalTask.agent_display_name,
      department_id: dept.id,
      department_name: dept.name,
      previous_status: "IN_PROGRESS",
      new_status: "COMPLETED",
      action_note: `[${finalTask.task_id}] Hoàn thành thực thi AI (${effectiveExecutedModel}) -> ${fileName}${generatedDesigns.length > 0 ? ` + ${generatedDesigns.length} ảnh thiết kế` : ""}`,
      actor: `${finalTask.agent_display_name} (${effectiveExecutedModel})`,
    });

    // Mandatory 6-item Post-Task Compliance Record
    try {
      recordPostTaskCompliance({
        department_id: dept.id,
        agent: `${finalTask.employee_code}-${finalTask.agent_display_name}`,
        task_id: finalTask.task_id,
        status: "COMPLETED",
        summary: `Hoàn tất tự động đầu việc '${finalTask.title}' bằng ${effectiveExecutedModel}${generatedDesigns.length > 0 ? ` (kèm ${generatedDesigns.length} ảnh thiết kế .png)` : ""}.`,
        memory: `Đã tổng hợp dữ liệu thật${liveMetaBlock ? " + Meta Graph API LIVE" : ""} và xuất báo cáo ${fileName}${generatedDesigns.length > 0 ? ` cùng ${generatedDesigns.length} ảnh thiết kế vào OUT/${deptOutSlug}/designs/` : ""} vào BAO-CAO & BUSINESS DATA/OUT.`,
        error: "NONE",
        lesson_learned: `Động cơ tự thực thi tức thì kèm render ảnh thiết kế đảm bảo đầu việc trả thành phẩm trực quan ngay không kéo dài thời gian.`,
        model_used: effectiveExecutedModel,
        output_file: relBizOut,
      });
    } catch {
      // non-fatal
    }

    await syncWorkTablesToMySql();
    return {
      ok: true,
      task: finalTask,
      output_file: relBizOut,
      executed_model: effectiveExecutedModel,
    };
  } finally {
    try {
      runtimeStore.releaseExternalTaskClaim(taskId, legacyClaimRunId);
    } catch {}
    RUNNING_TASK_IDS.delete(taskId);
    clearLiveTaskRunning(taskId);
  }
}

export function triggerTaskExecutionAsync(taskId: string, opts?: { allowLegacyExplicit?: boolean }): void {
  if (RUNNING_TASK_IDS.has(taskId)) return;
  setTimeout(() => {
    executeAgentTaskNow(taskId, opts).catch(() => {
      // Error already recorded on task record inside executeAgentTaskNow
    });
  }, 50);
}

export function getQueuedOrPendingTasksForAssignment(assignmentId: string): AgentTask[] {
  const cfg = getCompanyConfig();
  const out: AgentTask[] = [];
  for (const d of cfg.departments_registry || []) {
    const s = readJsonSafe<DeptTasksStore>(getDeptTasksPath(d.path), { schema_version: "1.1.0", department_id: d.id, tasks: [] });
    for (const t of s.tasks || []) {
      if (t.ceo_assignment_id === assignmentId && t.status !== "COMPLETED" && t.status !== "DIRECTOR_RESOLVED") {
        out.push(t);
      }
    }
  }
  return out;
}
