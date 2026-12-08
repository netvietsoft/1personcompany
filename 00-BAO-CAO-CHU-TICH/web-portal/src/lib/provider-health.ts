import fs from "fs";
import os from "os";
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
import { readCachedV4CliProbe, type V4CliProbeProvider } from "./v4-runtime-bridge";

const execFileAsync = promisify(execFile);

export type ProviderHealthState =
  | "LIVE_OAUTH"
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
  is_live: boolean;
  is_selected_active: boolean;
  default_model: string;
  auth_method: "OAUTH_URL" | "API_KEY" | "LOCAL_RUNTIME" | "NONE";
  auth_login_url: string;
  oauth_session_detected: boolean;
  oauth_session_source: string;
  verification_basis:
    | "LOCAL_RUNTIME"
    | "OAUTH_SESSION_DETECTED"
    | "OAUTH_URL_CONNECTED"
    | "ENV_KEY_CONFIGURED"
    | "CLI_BINARY_UNVERIFIED"
    | "LIVE_VERIFIED"
    | "MISSING"
    | "INCIDENT_REPORTED";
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
  v4_smoke_probe?: {
    cli_provider_id: string;
    version: string;
    auth_status: string;
    auth_detail: string;
    smoke_status: string;
    smoke_latency_ms: number | null;
    smoke_output_preview: string;
    probed_at: string;
  } | null;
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

interface ProviderStateStore {
  overrides?: Record<string, { status: ProviderHealthState; message: string; updated_at: string }>;
  oauth_sessions?: Record<string, { connected: boolean; auth_url: string; connected_at: string; note?: string }>;
  incidents?: ProviderIncident[];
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

function getProvidersRegistryPath(): string {
  return path.join(getGroupRoot(), "00-TAI-NGUYEN-TAP-DOAN", "TOOLS", "ai_providers_registry.json");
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

export const AUTH_LOGIN_URLS: Record<string, string> = {
  anthropic: "https://claude.ai/login",
  openai: "https://chatgpt.com/auth/login",
  google: "https://aistudio.google.com/",
  deepseek: "https://chat.deepseek.com/",
  xai: "https://grok.com/",
  qwen: "https://chat.qwen.ai/",
  muse: "https://muse.ai/login",
  local: "http://127.0.0.1:11434",
};

const REAUTH_HINTS: Record<string, string> = {
  google: "Đăng nhập qua Auth URL (Google / Antigravity OAuth), chạy 'gemini', hoặc nhập GEMINI_API_KEY",
  openai: "Đăng nhập qua Auth URL (ChatGPT / Codex OAuth: 'codex login') hoặc nhập OPENAI_API_KEY",
  anthropic: "Đăng nhập qua Auth URL (Claude OAuth: 'claude login') hoặc nhập ANTHROPIC_API_KEY",
  deepseek: "Đăng nhập qua Auth URL tại chat.deepseek.com hoặc nhập DEEPSEEK_API_KEY",
  muse: "Đăng nhập qua Auth URL tại muse.ai hoặc nhập MUSE_API_KEY",
  xai: "Đăng nhập qua Auth URL tại grok.com hoặc nhập XAI_API_KEY",
  qwen: "Đăng nhập qua Auth URL tại chat.qwen.ai / 'qwen' hoặc nhập DASHSCOPE_API_KEY",
  local: "Kiểm tra Python / FFmpeg / Ollama cục bộ (127.0.0.1:11434)",
};

/**
 * Checks ONLY existence & non-empty size of standard OAuth credential files (NEVER reads or logs secret values).
 */
function detectLocalOAuthSession(providerId: string): { detected: boolean; source: string } {
  const home = (process.env.USERPROFILE || process.env.HOME || os.homedir() || "").replace(/[\\/]+$/, "");
  if (!home) return { detected: false, source: "" };
  const sep = path.sep;
  const candidates: Record<string, Array<{ parts: string[]; label: string }>> = {
    anthropic: [
      { parts: [".claude", ".credentials.json"], label: "~/.claude/.credentials.json (Claude OAuth)" },
      { parts: [".claude.json"], label: "~/.claude.json (Claude Session)" },
    ],
    openai: [
      { parts: [".codex", "auth.json"], label: "~/.codex/auth.json (Codex OAuth)" },
    ],
    google: [
      { parts: [".gemini", "oauth_creds.json"], label: "~/.gemini/oauth_creds.json (Gemini OAuth)" },
      { parts: [".gemini", "google_accounts.json"], label: "~/.gemini/google_accounts.json (Google Account)" },
      { parts: [".gemini", "antigravity-cli", "oauth_creds.json"], label: "~/.gemini/antigravity-cli (Antigravity OAuth)" },
      { parts: [".gemini", "antigravity-cli", "jetski_state.pbtxt"], label: "~/.gemini/antigravity-cli (Google Antigravity LIVE Session)" },
      { parts: [".gemini", "settings.json"], label: "~/.gemini/settings.json (Gemini / Antigravity Config)" },
    ],
    qwen: [
      { parts: [".qwen", "oauth_creds.json"], label: "~/.qwen/oauth_creds.json (Qwen OAuth)" },
    ],
  };

  for (const c of candidates[providerId] || []) {
    try {
      const full = [home, ...c.parts].join(sep);
      if (fs.existsSync(full) && fs.statSync(full).size > 2) {
        return { detected: true, source: c.label };
      }
    } catch {}
  }
  return { detected: false, source: "" };
}

export async function inspectAllProvidersHealth(): Promise<{
  checked_at: string;
  overall_status: "HEALTHY" | "DEGRADED" | "CRITICAL_OUTAGE";
  live_count: number;
  critical_count: number;
  warning_count: number;
  total_affected_agents: number;
  active_ceo_provider: string;
  active_ceo_model: string;
  providers: ProviderHealthReport[];
  incidents: ProviderIncident[];
}> {
  const reg = getAiProvidersRegistry();
  const rawReg = readJsonSafe<any>(getProvidersRegistryPath(), {});
  const activeCeoProvider = rawReg?.ceo_dispatch_policy?.ceo_master_provider || "anthropic";
  const activeCeoModel = rawReg?.ceo_dispatch_policy?.ceo_master_model || "claude-opus-4-6";

  const agents = getAllAgentsMaster();
  const envMap = readEnvFileMap();
  const stateStore = readJsonSafe<ProviderStateStore>(getIncidentStatePath(), {
    overrides: {},
    oauth_sessions: {},
    incidents: [],
  });

  const overrides = stateStore.overrides || {};
  const oauthSessions = stateStore.oauth_sessions || {};
  const v4ProbeReport = readCachedV4CliProbe();
  const v4ProbeByProviderId: Record<string, V4CliProbeProvider> = {};
  const v4Map: Record<string, string> = { AGY: "google", CODEX: "openai", CLAUDE: "anthropic" };
  for (const item of v4ProbeReport?.providers || []) {
    const mapped = v4Map[String(item.provider_id || "").toUpperCase()];
    if (mapped) v4ProbeByProviderId[mapped] = item;
  }
  const parseTsMs = (ts?: string | null): number => {
    if (!ts) return 0;
    const normalized = ts.includes("T") ? ts : ts.replace(" ", "T");
    const ms = Date.parse(normalized);
    return Number.isFinite(ms) ? ms : 0;
  };
  const now = nowStr();
  const reports: ProviderHealthReport[] = [];

  for (const p of (reg.providers || []) as AiProviderInfo[]) {
    const envVal = (process.env[p.env_key] || envMap[p.env_key] || "").trim();
    const keyConfigured = p.id === "local" ? true : Boolean(envVal);
    const cliInstalled = await checkCliPresent(p.cli_command);
    const localOAuth = detectLocalOAuthSession(p.id);
    const manualOAuth = oauthSessions[p.id];
    const oauthConnected = Boolean(localOAuth.detected || manualOAuth?.connected);
    const authLoginUrl = manualOAuth?.auth_url || AUTH_LOGIN_URLS[p.id] || "";
    const oauthSource = localOAuth.detected
      ? localOAuth.source
      : manualOAuth?.connected
      ? `Auth URL (${authLoginUrl})`
      : "";

    const affected = agents.filter((a) => a.ai_provider === p.id && a.status !== "PAUSED");
    const affectedDepts = Array.from(new Set(affected.map((a) => a.department_name || a.department_id)));

    let status: ProviderHealthState = "KEY_MISSING";
    let authMethod: ProviderHealthReport["auth_method"] = "NONE";
    let verificationBasis: ProviderHealthReport["verification_basis"] = "MISSING";
    let message = "";

    if (p.id === "local") {
      status = cliInstalled ? "AVAILABLE" : "ERROR";
      authMethod = "LOCAL_RUNTIME";
      verificationBasis = "LOCAL_RUNTIME";
      message = cliInstalled
        ? "Runtime cục bộ LIVE 0-Token (Python / FFmpeg / Ollama sẵn sàng trong PATH)."
        : "Không tìm thấy lệnh Python/runtime cục bộ trong PATH.";
    } else if (oauthConnected) {
      status = "LIVE_OAUTH";
      authMethod = "OAUTH_URL";
      verificationBasis = localOAuth.detected ? "OAUTH_SESSION_DETECTED" : "OAUTH_URL_CONNECTED";
      message = localOAuth.detected
        ? `Đang LIVE qua phiên đăng nhập Authentication URL / OAuth (${localOAuth.source})${keyConfigured ? ` · kèm Key ${maskKey(envVal)}` : " — không cần API Key"}.`
        : `Đang LIVE qua liên kết Authentication URL (${authLoginUrl})${manualOAuth?.note ? ` · ${manualOAuth.note}` : " — không cần API Key"}.`;
    } else if (keyConfigured) {
      status = "CONFIGURED";
      authMethod = "API_KEY";
      verificationBasis = "ENV_KEY_CONFIGURED";
      message = `Đang LIVE qua API Key (${maskKey(envVal)})${cliInstalled ? ` · CLI '${p.cli_command}' đã cài` : ""}.`;
    } else if (cliInstalled) {
      status = "CLI_UNVERIFIED";
      authMethod = "NONE";
      verificationBasis = "CLI_BINARY_UNVERIFIED";
      message = `Đã có CLI '${p.cli_command}' — hãy đăng nhập qua Link Authentication URL hoặc nhập ${p.env_key} để bật LIVE.`;
    } else {
      status = "KEY_MISSING";
      authMethod = "NONE";
      verificationBasis = "MISSING";
      message = `Chưa đăng nhập Auth URL và chưa có ${p.env_key} — bấm "Đăng nhập Auth URL / Key" để kết nối.`;
    }

    // Cross-check real V4 CLI Smoke Probe telemetry (ADR-001 + ERR-003 honesty)
    const v4Probe = v4ProbeByProviderId[p.id] || null;
    const v4ProbeTime = parseTsMs(v4Probe?.probed_at || v4ProbeReport?.generated_at);
    const v4Summary = v4Probe
      ? {
          cli_provider_id: String(v4Probe.provider_id || ""),
          version: String(v4Probe.version || ""),
          auth_status: String(v4Probe.auth_status || ""),
          auth_detail: String(v4Probe.auth_detail || "").slice(0, 320),
          smoke_status: String(v4Probe.smoke_status || ""),
          smoke_latency_ms: typeof v4Probe.smoke_latency_ms === "number" ? v4Probe.smoke_latency_ms : null,
          smoke_output_preview: String(v4Probe.smoke_output_preview || "").slice(0, 260),
          probed_at: String(v4Probe.probed_at || v4ProbeReport?.generated_at || ""),
        }
      : null;

    if (v4Probe) {
      if (v4Probe.smoke_status === "LIVE_VERIFIED") {
        status = oauthConnected ? "LIVE_OAUTH" : "AVAILABLE";
        if (authMethod === "NONE") authMethod = "OAUTH_URL";
        verificationBasis = "LIVE_VERIFIED";
        const latStr = typeof v4Probe.smoke_latency_ms === "number" ? ` · ${v4Probe.smoke_latency_ms}ms` : "";
        const verStr = v4Probe.version ? ` ${v4Probe.version}` : "";
        message = `Đã xác minh LIVE thật qua V4 CLI Smoke Probe (${v4Probe.provider_id}${verStr}${latStr})${
          localOAuth.detected ? ` · ${localOAuth.source}` : ""
        }.`;
      } else if (v4Probe.smoke_status === "BLOCKED_AUTH") {
        status = "AUTH_LOGGED_OUT";
        verificationBasis = "LIVE_VERIFIED";
        const detail = String(v4Probe.smoke_output_preview || v4Probe.auth_detail || "Lỗi xác thực CLI").slice(0, 180);
        message = `V4 CLI Smoke Probe phát hiện lỗi xác thực thật (${v4Probe.provider_id}): ${detail}`;
      } else if (v4Probe.smoke_status === "BLOCKED_QUOTA") {
        status = "TOKEN_EXHAUSTED";
        verificationBasis = "LIVE_VERIFIED";
        const detail = String(v4Probe.smoke_output_preview || v4Probe.auth_detail || "Hết quota").slice(0, 180);
        message = `V4 CLI Smoke Probe phát hiện hết hạn mức quota (${v4Probe.provider_id}): ${detail}`;
      }
    }

    // Respect live runtime incident reports / manual Chairman overrides when newer than V4 CLI probe
    const ov = overrides[p.id];
    const ovTime = parseTsMs(ov?.updated_at);
    if (ov) {
      const probeIsNewerAndBlocking =
        v4Probe &&
        (v4Probe.smoke_status === "BLOCKED_AUTH" || v4Probe.smoke_status === "BLOCKED_QUOTA") &&
        v4ProbeTime > ovTime;
      const probeIsNewerAndLive =
        v4Probe && v4Probe.smoke_status === "LIVE_VERIFIED" && v4ProbeTime > ovTime;

      if (ov.status === "HEALTHY" || ov.status === "AVAILABLE") {
        if (!probeIsNewerAndBlocking) {
          status = oauthConnected ? "LIVE_OAUTH" : "AVAILABLE";
          if (authMethod === "NONE") authMethod = "OAUTH_URL";
          verificationBasis = "LIVE_VERIFIED";
          message = ov.message || "Đã xác minh kết nối LIVE và sẵn sàng chọn chạy.";
        }
      } else if (!probeIsNewerAndLive) {
        status = ov.status;
        verificationBasis = "INCIDENT_REPORTED";
        message = ov.message;
      }
    }

    const isLive =
      status === "LIVE_OAUTH" ||
      status === "AVAILABLE" ||
      status === "CONFIGURED";

    const impactsActiveOps = affected.length > 0 || p.id === activeCeoProvider;
    const isBroken =
      status === "TOKEN_EXHAUSTED" || status === "AUTH_LOGGED_OUT" || status === "ERROR";
    const severity: "NONE" | "WARNING" | "CRITICAL" =
      isBroken && impactsActiveOps
        ? "CRITICAL"
        : !isLive && impactsActiveOps
        ? "WARNING"
        : "NONE";

    const fallback = p.id === "google" ? "openai" : p.id === "anthropic" ? "google" : "google";

    reports.push({
      provider_id: p.id,
      provider_name: p.name,
      env_key: p.env_key,
      cli_command: p.cli_command,
      status,
      is_live: isLive,
      is_selected_active: p.id === activeCeoProvider,
      default_model: p.models?.[0]?.id || "",
      auth_method: authMethod,
      auth_login_url: authLoginUrl,
      oauth_session_detected: oauthConnected,
      oauth_session_source: oauthSource,
      verification_basis: verificationBasis,
      severity,
      key_configured: keyConfigured,
      key_masked: maskKey(envVal),
      cli_installed: cliInstalled,
      affected_agents_count: affected.length,
      affected_departments: affectedDepts,
      message,
      reauth_command: REAUTH_HINTS[p.id] || "Đăng nhập qua Link Authentication URL hoặc cập nhật API Key.",
      recommended_fallback: fallback,
      checked_at: now,
      v4_smoke_probe: v4Summary,
    });
  }

  // Sort LIVE providers cleanly first while keeping stable order
  const liveCount = reports.filter((r) => r.is_live).length;
  const criticalCount = reports.filter((r) => r.severity === "CRITICAL").length;
  const warningCount = reports.filter((r) => r.severity === "WARNING").length;
  const blockedAgents = reports
    .filter((r) => r.severity === "CRITICAL" || !r.is_live)
    .reduce((acc, r) => acc + r.affected_agents_count, 0);

  const overall: "HEALTHY" | "DEGRADED" | "CRITICAL_OUTAGE" =
    criticalCount > 0 ? "CRITICAL_OUTAGE" : warningCount > 0 ? "DEGRADED" : "HEALTHY";

  return {
    checked_at: now,
    overall_status: overall,
    live_count: liveCount,
    critical_count: criticalCount,
    warning_count: warningCount,
    total_affected_agents: blockedAgents,
    active_ceo_provider: activeCeoProvider,
    active_ceo_model: activeCeoModel,
    providers: reports,
    incidents: (stateStore.incidents || []).slice(0, 30),
  };
}

export async function connectProviderOAuthUrl(
  providerId: string,
  authUrl?: string,
  note?: string
): Promise<void> {
  const reg = getAiProvidersRegistry();
  const prov = (reg.providers || []).find((p) => p.id === providerId);
  if (!prov) throw new Error(`Không tìm thấy nhà cung cấp '${providerId}'`);

  const storePath = getIncidentStatePath();
  const store = readJsonSafe<ProviderStateStore>(storePath, {
    overrides: {},
    oauth_sessions: {},
    incidents: [],
  });
  store.oauth_sessions = store.oauth_sessions || {};
  store.overrides = store.overrides || {};
  const finalUrl = (authUrl || "").trim() || AUTH_LOGIN_URLS[providerId] || "";
  const now = nowStr();

  store.oauth_sessions[providerId] = {
    connected: true,
    auth_url: finalUrl,
    connected_at: now,
    note: (note || "").trim() || "Đã xác nhận đăng nhập qua Link Authentication URL",
  };
  delete store.overrides[providerId];
  for (const inc of store.incidents || []) {
    if (inc.provider_id === providerId && !inc.resolved) {
      inc.resolved = true;
      inc.resolution_note = `Đã đăng nhập LIVE qua Auth URL (${finalUrl}).`;
      inc.resolved_at = now;
    }
  }
  writeJsonSafe(storePath, store);
}

export async function selectActiveLiveProvider(
  providerId: string,
  modelId?: string
): Promise<{ provider_id: string; provider_name: string; model_id: string }> {
  const health = await inspectAllProvidersHealth();
  const target = health.providers.find((p) => p.provider_id === providerId);
  if (!target) throw new Error(`Không tìm thấy hãng AI '${providerId}'.`);
  if (!target.is_live) {
    throw new Error(`${target.provider_name} chưa LIVE. Hãy đăng nhập qua Link Authentication URL hoặc nhập API Key trước khi chọn.`);
  }

  const regPath = getProvidersRegistryPath();
  const rawReg = readJsonSafe<any>(regPath, {});
  const provEntry = (rawReg.providers || []).find((p: any) => p.id === providerId);
  const chosenModel =
    (modelId || "").trim() ||
    provEntry?.models?.[0]?.id ||
    target.default_model ||
    "default";

  rawReg.ceo_dispatch_policy = {
    ...(rawReg.ceo_dispatch_policy || {
      mode: "MULTI_MODEL_AUTO_FALLBACK",
      auto_fallback_to_ceo_when_missing: true,
      auto_cascade_to_department_agents: true,
    }),
    ceo_master_provider: providerId,
    ceo_master_model: chosenModel,
  };
  rawReg.department_model_profiles = rawReg.department_model_profiles || {};
  rawReg.department_model_profiles["orch-ceo"] = {
    ...(rawReg.department_model_profiles["orch-ceo"] || {
      fallback_provider: "openai",
      fallback_model: "gpt-5",
      task_overrides: {},
      notes: "",
    }),
    primary_provider: providerId,
    primary_model: chosenModel,
  };
  writeJsonSafe(regPath, rawReg);

  return { provider_id: providerId, provider_name: target.provider_name, model_id: chosenModel };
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
  const store = readJsonSafe<ProviderStateStore>(storePath, { overrides: {}, oauth_sessions: {}, incidents: [] });
  store.overrides = store.overrides || {};
  store.incidents = store.incidents || [];

  const now = nowStr();
  if (status === "HEALTHY") {
    delete store.overrides[providerId];
    for (const inc of store.incidents) {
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
    incident_id: `INC-${String(store.incidents.length + 1).padStart(4, "0")}`,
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
  store.incidents = [inc, ...store.incidents].slice(0, 60);
  writeJsonSafe(storePath, store);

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

  // Also reroute CEO master, department profiles & capability routes away from fromProvider
  const regPath = getProvidersRegistryPath();
  const rawReg = readJsonSafe<Record<string, any>>(regPath, {});
  let routingChanged = false;
  if (rawReg?.ceo_dispatch_policy?.ceo_master_provider === fromProvider) {
    rawReg.ceo_dispatch_policy.ceo_master_provider = toProvider;
    rawReg.ceo_dispatch_policy.ceo_master_model = toModel;
    routingChanged = true;
  }
  if (rawReg?.department_model_profiles && typeof rawReg.department_model_profiles === "object") {
    for (const deptId of Object.keys(rawReg.department_model_profiles)) {
      const prof = rawReg.department_model_profiles[deptId];
      if (prof && prof.primary_provider === fromProvider) {
        prof.primary_provider = toProvider;
        prof.primary_model = toModel;
        routingChanged = true;
      }
    }
  }
  if (Array.isArray(rawReg?.capability_routes)) {
    for (const route of rawReg.capability_routes) {
      if (route && route.primary_provider === fromProvider) {
        route.primary_provider = toProvider;
        route.primary_model = toModel;
        routingChanged = true;
      }
    }
  }
  if (routingChanged) {
    writeJsonSafe(regPath, rawReg);
  }

  // Resolve open failover incidents for fromProvider without faking broken CLI probe as HEALTHY
  const storePath = getIncidentStatePath();
  const store = readJsonSafe<ProviderStateStore>(storePath, { overrides: {}, oauth_sessions: {}, incidents: [] });
  let incidentTouched = false;
  for (const inc of store.incidents || []) {
    if (inc.provider_id === fromProvider && !inc.resolved) {
      inc.resolved = true;
      inc.resolution_note = `Đã chuyển nóng ${movedCount} nhân sự sang dự phòng ${toProvider}/${toModel}.`;
      inc.resolved_at = now;
      incidentTouched = true;
    }
  }
  if (incidentTouched) {
    writeJsonSafe(storePath, store);
  }

  if (movedCount > 0 || routingChanged) {
    await appendActivityLog({
      agent_id: `FAILOVER_${fromProvider}_TO_${toProvider}`,
      employee_code: "SYSTEM",
      display_name: `Failover ${fromProvider} -> ${toProvider}`,
      department_id: "orch-nhan-su",
      department_name: "Toàn Tập Đoàn",
      previous_status: fromProvider.toUpperCase(),
      new_status: `${toProvider}/${toModel}`,
      action_note: `Chủ tịch chuyển nóng ${movedCount} nhân sự AI${
        routingChanged ? " và cấu hình định tuyến" : ""
      } từ ${fromProvider} sang ${toProvider} (${toModel}) để hệ thống tiếp tục vận hành không đình trệ.`,
      actor: "Chủ tịch / Khôi phục khẩn cấp",
    });
    await runPythonCorporateSync(false);
    await syncAllToMySql();
  }

  return { moved_count: movedCount, affected_departments: affectedDepts };
}
