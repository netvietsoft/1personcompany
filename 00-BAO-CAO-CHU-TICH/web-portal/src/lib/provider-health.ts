import fs from "fs";
import path from "path";
import { execFile } from "child_process";
import { promisify } from "util";
import { getPool, probeMySql } from "./db";
import {
  appendActivityLog,
  getAiProvidersRegistry,
  getAllAgentsMaster,
  getCompanyConfig,
  getGroupRoot,
  readJsonSafe,
  runPythonCorporateSync,
  syncAllToMySql,
  writeJsonSafe,
} from "./corp-service";
import type { AiProviderInfo } from "./types";

const execFileAsync = promisify(execFile);

export type ProviderHealthState =
  | "AVAILABLE"
  | "CONFIGURED"
  | "CLI_UNVERIFIED"
  | "HEALTHY"
  | "KEY_MISSING"
  | "AUTH_LOGGED_OUT"
  | "TOKEN_EXHAUSTED"
  | "RATE_LIMITED"
  | "ERROR";

export interface ProviderHealthReport {
  provider_id: string;
  provider_name: string;
  env_key: string;
  cli_command: string;
  status: ProviderHealthState;
  verification_basis: "LOCAL_RUNTIME" | "ENV_KEY_CONFIGURED" | "CLI_BINARY_UNVERIFIED" | "LIVE_VERIFIED" | "MISSING" | "INCIDENT_REPORTED";
  severity: "NONE" | "WARNING" | "CRITICAL";
  key_configured: boolean;
  key_masked: string;
  cli_installed: boolean;
  affected_agents_count: number;
  affected_departments: string[];
  message: string;
  reauth_command: string;
  recommended_fallback: string;
  checked_at: string;
}

export interface ProviderIncident {
  incident_id: string;
  provider_id: string;
  provider_name: string;
  status: ProviderHealthState;
  affected_agents_count: number;
  message: string;
  resolved: boolean;
  resolution_note: string;
  created_at: string;
  resolved_at: string | null;
}

function nowStr(): string {
  const d = new Date();
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
}

function getEnvLocalPath(): string {
  return path.join(process.cwd(), ".env.local");
}

function getIncidentStatePath(): string {
  return path.join(getGroupRoot(), "00-BAO-CAO-CHU-TICH", "PROVIDER_HEALTH_STATE.json");
}

function readEnvFileMap(): Record<string, string> {
  const out: Record<string, string> = {};
  const p = getEnvLocalPath();
  if (!fs.existsSync(p)) return out;
  for (const line of fs.readFileSync(p, "utf-8").split(/\r?\n/)) {
    const m = line.match(/^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)\s*$/);
    if (m) out[m[1]] = m[2].replace(/^["']|["']$/g, "");
  }
  return out;
}

export function saveEnvKeySecurely(envKey: string, value: string): void {
  const p = getEnvLocalPath();
  const lines = fs.existsSync(p) ? fs.readFileSync(p, "utf-8").split(/\r?\n/) : [];
  let updated = false;
  const cleanVal = value.trim().replace(/[\r\n]/g, "");
  const nextLines = lines.map((line) => {
    const m = line.match(/^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=/);
    if (m && m[1] === envKey) {
      updated = true;
      return `${envKey}=${cleanVal}`;
    }
    return line;
  });
  if (!updated) nextLines.push(`${envKey}=${cleanVal}`);
  fs.writeFileSync(p, nextLines.filter((l, i, arr) => !(i === arr.length - 1 && l === "")).join("\n") + "\n", "utf-8");
  process.env[envKey] = cleanVal;
}

function maskKey(val: string): string {
  if (!val) return "";
  if (val.length <= 8) return "••••••••";
  return `${val.slice(0, 4)}••••${val.slice(-4)}`;
}

async function checkCliPresent(cmd: string): Promise<boolean> {
  if (!cmd) return false;
  try {
    const tool = process.platform === "win32" ? "where" : "which";
    await execFileAsync(tool, [cmd], { timeout: 2500 });
    return true;
  } catch {
    return false;
  }
}

const REAUTH_HINTS: Record<string, string> = {
  google: "Cập nhật GEMINI_API_KEY hoặc chạy: gemini",
  openai: "Cập nhật OPENAI_API_KEY hoặc chạy: codex login",
  anthropic: "Cập nhật ANTHROPIC_API_KEY hoặc chạy: claude login",
  deepseek: "Cập nhật DEEPSEEK_API_KEY tại platform.deepseek.com",
  muse: "Cập nhật MUSE_API_KEY & MUSE_API_BASE_URL",
  xai: "Cập nhật XAI_API_KEY tại console.x.ai",
  qwen: "Cập nhật DASHSCOPE_API_KEY hoặc chạy: qwen",
  local: "Kiểm tra Python / FFmpeg / Ollama cục bộ (127.0.0.1:11434)",
};

export async function inspectAllProvidersHealth(): Promise<{
  checked_at: string;
  overall_status: "HEALTHY" | "DEGRADED" | "CRITICAL_OUTAGE";
  critical_count: number;
  warning_count: number;
  total_affected_agents: number;
  providers: ProviderHealthReport[];
  incidents: ProviderIncident[];
}> {
  const reg = getAiProvidersRegistry();
  const agents = getAllAgentsMaster();
  const envMap = readEnvFileMap();
  const stateStore = readJsonSafe<{
    overrides?: Record<string, { status: ProviderHealthState; message: string; updated_at: string }>;
    incidents?: ProviderIncident[];
  }>(getIncidentStatePath(), { overrides: {}, incidents: [] });

  const overrides = stateStore.overrides || {};
  const now = nowStr();
  const reports: ProviderHealthReport[] = [];

  for (const p of (reg.providers || []) as AiProviderInfo[]) {
    const envVal = (process.env[p.env_key] || envMap[p.env_key] || "").trim();
    const keyConfigured = p.id === "local" ? true : Boolean(envVal);
    const cliInstalled = await checkCliPresent(p.cli_command);

    const affected = agents.filter((a) => a.ai_provider === p.id && a.status !== "PAUSED");
    const affectedDepts = Array.from(new Set(affected.map((a) => a.department_name || a.department_id)));

    let status: ProviderHealthState = "CONFIGURED";
    let verificationBasis: ProviderHealthReport["verification_basis"] = "ENV_KEY_CONFIGURED";
    let message = "";

    if (p.id === "local") {
      status = cliInstalled ? "AVAILABLE" : "ERROR";
      verificationBasis = "LOCAL_RUNTIME";
      message = cliInstalled
        ? "Runtime cục bộ sẵn sàng (Python / FFmpeg / 0-Token đã kiểm tra có lệnh trong PATH)."
        : "Không tìm thấy lệnh Python/runtime cục bộ trong PATH.";
    } else if (keyConfigured) {
      status = "CONFIGURED";
      verificationBasis = "ENV_KEY_CONFIGURED";
      message = `Đã có API Key (${maskKey(envVal)})${cliInstalled ? ` · CLI '${p.cli_command}' đã cài` : ""} — trạng thái cấu hình (chưa đo gọi thực tế).`;
    } else if (cliInstalled) {
      status = "CLI_UNVERIFIED";
      verificationBasis = "CLI_BINARY_UNVERIFIED";
      message = `Chưa nhập ${p.env_key}; chỉ phát hiện tệp CLI '${p.cli_command}' trên máy (chưa xác minh phiên đăng nhập / quota thực tế).`;
    } else {
      status = "KEY_MISSING";
      verificationBasis = "MISSING";
      message = `Chưa cấu hình ${p.env_key} và chưa cài CLI '${p.cli_command || "API"}' — nhân sự dùng hãng này không thể thực thi.`;
    }

    // Respect live runtime incident reports (e.g., detected 401 AUTH_LOGGED_OUT or 429 TOKEN_EXHAUSTED)
    const ov = overrides[p.id];
    if (ov) {
      if (ov.status === "HEALTHY" || ov.status === "AVAILABLE") {
        status = "AVAILABLE";
        verificationBasis = "LIVE_VERIFIED";
        message = ov.message || "Đã xác minh kết nối sống và khôi phục hoạt động.";
      } else {
        status = ov.status;
        verificationBasis = "INCIDENT_REPORTED";
        message = ov.message;
      }
    }

    const severity: "NONE" | "WARNING" | "CRITICAL" =
      status === "TOKEN_EXHAUSTED" || status === "AUTH_LOGGED_OUT" || status === "ERROR"
        ? "CRITICAL"
        : status === "KEY_MISSING" || status === "RATE_LIMITED" || status === "CLI_UNVERIFIED"
        ? affected.length > 0
          ? "WARNING"
          : "NONE"
        : "NONE";

    const fallback = p.id === "google" ? "openai" : p.id === "anthropic" ? "google" : "google";

    reports.push({
      provider_id: p.id,
      provider_name: p.name,
      env_key: p.env_key,
      cli_command: p.cli_command,
      status,
      verification_basis: verificationBasis,
      severity,
      key_configured: keyConfigured,
      key_masked: maskKey(envVal),
      cli_installed: cliInstalled,
      affected_agents_count: affected.length,
      affected_departments: affectedDepts,
      message,
      reauth_command: REAUTH_HINTS[p.id] || "Kiểm tra lại API key và phiên đăng nhập.",
      recommended_fallback: fallback,
      checked_at: now,
    });
  }

  const criticalCount = reports.filter((r) => r.severity === "CRITICAL").length;
  const warningCount = reports.filter((r) => r.severity === "WARNING").length;
  const blockedAgents = reports
    .filter((r) => r.severity === "CRITICAL" || r.status === "KEY_MISSING")
    .reduce((acc, r) => acc + r.affected_agents_count, 0);

  const overall: "HEALTHY" | "DEGRADED" | "CRITICAL_OUTAGE" =
    criticalCount > 0 ? "CRITICAL_OUTAGE" : warningCount > 0 ? "DEGRADED" : "HEALTHY";

  return {
    checked_at: now,
    overall_status: overall,
    critical_count: criticalCount,
    warning_count: warningCount,
    total_affected_agents: blockedAgents,
    providers: reports,
    incidents: (stateStore.incidents || []).slice(0, 30),
  };
}

/**
 * Record an active incident (TOKEN_EXHAUSTED / AUTH_LOGGED_OUT / RATE_LIMITED) or clear it to HEALTHY
 */
export async function reportProviderIncident(
  providerId: string,
  status: ProviderHealthState,
  message: string
): Promise<ProviderIncident | null> {
  const reg = getAiProvidersRegistry();
  const prov = (reg.providers || []).find((p) => p.id === providerId);
  if (!prov) throw new Error(`Không tìm thấy nhà cung cấp '${providerId}'`);

  const storePath = getIncidentStatePath();
  const store = readJsonSafe<{
    overrides: Record<string, { status: ProviderHealthState; message: string; updated_at: string }>;
    incidents: ProviderIncident[];
  }>(storePath, { overrides: {}, incidents: [] });

  const now = nowStr();
  if (status === "HEALTHY") {
    delete store.overrides[providerId];
    for (const inc of store.incidents || []) {
      if (inc.provider_id === providerId && !inc.resolved) {
        inc.resolved = true;
        inc.resolution_note = message || "Đã khôi phục kết nối / nạp lại token.";
        inc.resolved_at = now;
      }
    }
    writeJsonSafe(storePath, store);
    return null;
  }

  const affectedCount = getAllAgentsMaster().filter((a) => a.ai_provider === providerId && a.status !== "PAUSED").length;
  store.overrides[providerId] = { status, message, updated_at: now };

  const inc: ProviderIncident = {
    incident_id: `INC-${String((store.incidents || []).length + 1).padStart(4, "0")}`,
    provider_id: providerId,
    provider_name: prov.name,
    status,
    affected_agents_count: affectedCount,
    message,
    resolved: false,
    resolution_note: "",
    created_at: now,
    resolved_at: null,
  };
  store.incidents = [inc, ...(store.incidents || [])].slice(0, 60);
  writeJsonSafe(storePath, store);

  // Sync to MySQL if live
  const dbStatus = await probeMySql();
  if (dbStatus.connected) {
    try {
      await getPool().execute(
        `INSERT INTO agent_activity_logs (agent_id, employee_code, department_id, previous_status, new_status, action_note, actor, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
        [
          `PROVIDER_${providerId.toUpperCase()}`,
          "SYSTEM",
          "orch-ban-giam-sat",
          "HEALTHY",
          status,
          `[CẢNH BÁO HỆ THỐNG] ${prov.name}: ${message} (${affectedCount} nhân sự AI bị ảnh hưởng)`,
          "Provider Health Watchdog",
          now,
        ]
      );
    } catch {}
  }

  return inc;
}

/**
 * 1-Click Emergency Failover: Move ALL AI Agents currently on a failing/exhausted provider
 * to a healthy backup provider + model so the entire 1-Person Company NEVER stalls!
 */
export async function failoverProviderAgents(
  fromProvider: string,
  toProvider: string,
  toModel: string
): Promise<{ moved_count: number; affected_departments: string[] }> {
  const root = getGroupRoot();
  const cfg = getCompanyConfig();
  const now = nowStr();
  let movedCount = 0;
  const affectedDepts: string[] = [];

  for (const d of cfg.departments_registry || []) {
    const mp = path.join(root, d.path, "department.manifest.json");
    const m = readJsonSafe<Record<string, any>>(mp, {});
    const agents = Array.isArray(m.agents) ? m.agents : [];
    let touched = false;

    for (const ag of agents) {
      if (ag.ai_provider === fromProvider) {
        ag.ai_provider = toProvider;
        ag.ai_model = toModel;
        ag.model_tier = `${toProvider} / ${toModel}`;
        ag.last_action_at = now;
        if (ag.work_status === "ON_BREAK" || ag.work_status === "IDLE") {
          ag.work_status = "WORKING";
        }
        movedCount += 1;
        touched = true;
      }
    }

    if (touched) {
      m.updated_at = now;
      writeJsonSafe(mp, m);
      affectedDepts.push(d.name);
    }
  }

  if (movedCount > 0) {
    await appendActivityLog({
      agent_id: `FAILOVER_${fromProvider}_TO_${toProvider}`,
      employee_code: "SYSTEM",
      display_name: `Failover ${fromProvider} -> ${toProvider}`,
      department_id: "orch-nhan-su",
      department_name: "Toàn Tập Đoàn",
      previous_status: fromProvider.toUpperCase(),
      new_status: `${toProvider}/${toModel}`,
      action_note: `Chủ tịch chuyển nóng ${movedCount} nhân sự AI từ ${fromProvider} sang ${toProvider} (${toModel}) để hệ thống tiếp tục vận hành không đình trệ.`,
      actor: "Chủ tịch / Khôi phục khẩn cấp",
    });
    await reportProviderIncident(
      fromProvider,
      "HEALTHY",
      `Đã chuyển nóng ${movedCount} nhân sự sang dự phòng ${toProvider}/${toModel}.`
    );
    await runPythonCorporateSync(false);
    await syncAllToMySql();
  }

  return { moved_count: movedCount, affected_departments: affectedDepts };
}
