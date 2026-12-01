import fs from "fs";
import os from "os";
import path from "path";
import { execFile, spawn } from "child_process";
import { promisify } from "util";
import { getAiProvidersRegistry, getCompanyConfig, getGroupRoot, readJsonSafe, writeJsonSafe } from "./corp-service";
import { probeMySql } from "./db";

export type ReasoningEffort = "low" | "medium" | "high" | "xhigh";
export type ChatPermissionMode = "full-access" | "standard" | "read-only";

const execFileAsync = promisify(execFile);

export type ExecutionEngineMode = "AUTO" | "DIRECT_WEB_NO_DAEMON" | "PASEO_DAEMON_FULL_TOOL";

export interface SystemSettingsConfig {
  language: "vi" | "en";
  theme_density: "compact" | "comfortable";
  chat_font_scale: "normal" | "large";
  send_shortcut: "Enter" | "Ctrl+Enter";
  default_send_mode: "steer" | "queue";
  execution_engine_mode: ExecutionEngineMode;
  default_provider: string;
  default_model: string;
  default_effort: ReasoningEffort;
  default_permission: ChatPermissionMode;
  auto_open_reports_new_tab: boolean;
  hide_internal_logs_in_reports: boolean;
  enabled_providers: Record<string, boolean>;
  updated_at: string;
}

export interface ProbedProviderCard {
  id: string;
  name: string;
  subtitle: string;
  cli_command: string;
  cli_installed: boolean;
  cli_path: string;
  api_key_env: string;
  api_key_configured: boolean;
  enabled: boolean;
  models: Array<{
    id: string;
    label: string;
    tier?: string;
    effort_levels?: string[];
  }>;
  status_label: string;
  status_ok: boolean;
}

export interface HostProbeSnapshot {
  hostname: string;
  platform: string;
  node_version: string;
  group_root: string;
  company_name: string;
  departments_count: number;
  mysql_connected: boolean;
  mysql_label: string;
  paseo_cli_installed: boolean;
  paseo_cli_version: string;
  paseo_daemon_online: boolean;
  paseo_daemon_detail: string;
  daemon_required_now: boolean;
  daemon_answer_title: string;
  daemon_answer_summary: string;
  providers: ProbedProviderCard[];
  probed_at: string;
}

function nowStr(): string {
  const d = new Date();
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
}

function getSettingsPath(): string {
  return path.join(getGroupRoot(), "00-BAO-CAO-CHU-TICH", "SYSTEM_SETTINGS.json");
}

const DEFAULT_SETTINGS: SystemSettingsConfig = {
  language: "vi",
  theme_density: "compact",
  chat_font_scale: "normal",
  send_shortcut: "Enter",
  default_send_mode: "steer",
  execution_engine_mode: "AUTO",
  default_provider: "google",
  default_model: "gemini-4-neon",
  default_effort: "xhigh",
  default_permission: "full-access",
  auto_open_reports_new_tab: true,
  hide_internal_logs_in_reports: true,
  enabled_providers: {
    google: true,
    openai: true,
    anthropic: true,
    deepseek: true,
    copilot: false,
    opencode: false,
    muse: true,
    grok: false,
    qwen: false,
    local_ollama: true,
  },
  updated_at: "",
};

export function getSystemSettings(): SystemSettingsConfig {
  const saved = readJsonSafe<Partial<SystemSettingsConfig>>(getSettingsPath(), {});
  return {
    ...DEFAULT_SETTINGS,
    ...saved,
    enabled_providers: {
      ...DEFAULT_SETTINGS.enabled_providers,
      ...(saved.enabled_providers || {}),
    },
    updated_at: saved.updated_at || nowStr(),
  };
}

export function saveSystemSettings(patch: Partial<SystemSettingsConfig>): SystemSettingsConfig {
  const current = getSystemSettings();
  const next: SystemSettingsConfig = {
    ...current,
    ...patch,
    enabled_providers: {
      ...current.enabled_providers,
      ...(patch.enabled_providers || {}),
    },
    updated_at: nowStr(),
  };
  writeJsonSafe(getSettingsPath(), next);
  return next;
}

async function detectCommand(cmd: string): Promise<{ installed: boolean; location: string }> {
  const checker = process.platform === "win32" ? "where.exe" : "which";
  try {
    const { stdout } = await execFileAsync(checker, [cmd], { timeout: 2500, windowsHide: true });
    const first = stdout
      .split(/\r?\n/)
      .map((s) => s.trim())
      .find(Boolean);
    return { installed: Boolean(first), location: first || "" };
  } catch {
    return { installed: false, location: "" };
  }
}

async function probePaseoDaemon(): Promise<{
  cliInstalled: boolean;
  cliVersion: string;
  daemonOnline: boolean;
  daemonDetail: string;
}> {
  const cli = await detectCommand("paseo");
  if (!cli.installed) {
    return {
      cliInstalled: false,
      cliVersion: "",
      daemonOnline: false,
      daemonDetail: "Chưa cài đặt Paseo CLI trên máy này (Web Portal vẫn chạy độc lập bình thường không cần Daemon).",
    };
  }

  let cliVersion = "";
  try {
    const { stdout } = await execFileAsync("paseo", ["--version"], { timeout: 3000, windowsHide: true });
    cliVersion = (stdout || "").trim().split(/\r?\n/)[0] || "installed";
  } catch {
    cliVersion = "installed";
  }

  // Probe Paseo daemon status safely
  try {
    const { stdout, stderr } = await execFileAsync("paseo", ["daemon", "status"], { timeout: 3500, windowsHide: true });
    const text = `${stdout || ""} ${stderr || ""}`.trim();
    const online =
      /\b(running|online|active|listening|connected|pid)\b/i.test(text) &&
      !/\b(not running|stopped|offline|error|failed|not started)\b/i.test(text);
    return {
      cliInstalled: true,
      cliVersion,
      daemonOnline: online,
      daemonDetail: text ? text.slice(0, 220) : online ? "Paseo Daemon đang chạy." : "Paseo Daemon đang tắt.",
    };
  } catch (err: any) {
    const raw = `${err?.stdout || ""} ${err?.stderr || ""} ${err?.message || ""}`.trim();
    return {
      cliInstalled: true,
      cliVersion,
      daemonOnline: false,
      daemonDetail: raw
        ? raw.slice(0, 220)
        : "Paseo Daemon đang tắt — chỉ cần bật nếu muốn chạy agent nền bền vững / ghép đôi điện thoại.",
    };
  }
}

function readEnvKeysSet(): Set<string> {
  const keys = new Set<string>();
  for (const [k, v] of Object.entries(process.env)) {
    if (v && v.trim().length > 4) keys.add(k);
  }
  const envFile = path.join(getGroupRoot(), "00-BAO-CAO-CHU-TICH", "web-portal", ".env.local");
  if (fs.existsSync(envFile)) {
    try {
      const lines = fs.readFileSync(envFile, "utf-8").split(/\r?\n/);
      for (const line of lines) {
        const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.+)\s*$/);
        if (m && m[2] && m[2].replace(/^["']|["']$/g, "").trim().length > 4) {
          keys.add(m[1]);
        }
      }
    } catch {}
  }
  return keys;
}

export async function probeHostAndProviders(): Promise<HostProbeSnapshot> {
  const settings = getSystemSettings();
  const cfg = getCompanyConfig();
  const reg = getAiProvidersRegistry();
  const envKeys = readEnvKeysSet();

  const [mysql, paseo, cliGemini, cliCodex, cliClaude, cliCopilot, cliOpencode, cliOllama] = await Promise.all([
    probeMySql().catch(() => ({ connected: false, host: "127.0.0.1", port: 3306, database: "nextai", error: "" })),
    probePaseoDaemon(),
    detectCommand("gemini"),
    detectCommand("codex"),
    detectCommand("claude"),
    detectCommand("gh"),
    detectCommand("opencode"),
    detectCommand("ollama"),
  ]);

  const regById = new Map<string, any>();
  for (const p of reg.providers || []) {
    regById.set(String(p.id), p);
  }

  const providerSpecs: Array<{
    id: string;
    name: string;
    subtitle: string;
    cliCmd: string;
    cli: { installed: boolean; location: string };
    envKey: string;
    fallbackModels: Array<{ id: string; label: string; tier?: string; effort_levels?: string[] }>;
  }> = [
    {
      id: "google",
      name: "Google Gemini / Antigravity",
      subtitle: "Gemini 4 Neon (low · medium · high · xhigh), Gemini 4 Hydrogen/Argon/Carbon, Gemini 2.5 Pro/Image, Veo 3",
      cliCmd: "gemini",
      cli: cliGemini,
      envKey: "GEMINI_API_KEY",
      fallbackModels: [
        { id: "gemini-4-neon", label: "Gemini 4 Neon", tier: "Frontier Fast", effort_levels: ["low", "medium", "high", "xhigh"] },
        { id: "gemini-4-hydrogen", label: "Gemini 4 Hydrogen", tier: "Reasoning", effort_levels: ["low", "medium", "high", "xhigh"] },
        { id: "gemini-4-argon", label: "Gemini 4 Argon", tier: "Balanced", effort_levels: ["low", "medium", "high", "xhigh"] },
        { id: "gemini-4-carbon", label: "Gemini 4 Carbon", tier: "Fast", effort_levels: ["low", "medium", "high", "xhigh"] },
        { id: "gemini-2.5-pro", label: "Gemini 2.5 Pro", tier: "Pro" },
        { id: "gemini-2.5-flash", label: "Gemini 2.5 Flash", tier: "Fast" },
        { id: "gemini-2.5-flash-image", label: "Gemini 2.5 Flash Image", tier: "Image Gen" },
      ],
    },
    {
      id: "openai",
      name: "OpenAI Codex / ChatGPT",
      subtitle: "GPT-5.4, GPT-5 Codex, o3 — lập trình, điều phối hệ thống & kiểm toán độc lập",
      cliCmd: "codex",
      cli: cliCodex,
      envKey: "OPENAI_API_KEY",
      fallbackModels: [
        { id: "gpt-5.4", label: "GPT-5.4", tier: "Flagship", effort_levels: ["low", "medium", "high", "xhigh"] },
        { id: "gpt-5-codex", label: "GPT-5 Codex", tier: "Coding", effort_levels: ["low", "medium", "high", "xhigh"] },
        { id: "o3", label: "OpenAI o3", tier: "Reasoning" },
      ],
    },
    {
      id: "anthropic",
      name: "Anthropic Claude",
      subtitle: "Claude Opus 4.6, Claude Sonnet 4.6 — điều hành CEO, phân tích kinh doanh & viết báo cáo",
      cliCmd: "claude",
      cli: cliClaude,
      envKey: "ANTHROPIC_API_KEY",
      fallbackModels: [
        { id: "claude-opus-4-6", label: "Claude Opus 4.6", tier: "Flagship" },
        { id: "claude-sonnet-4-6", label: "Claude Sonnet 4.6", tier: "Balanced" },
        { id: "claude-haiku-4-5", label: "Claude Haiku 4.5", tier: "Fast" },
      ],
    },
    {
      id: "deepseek",
      name: "DeepSeek",
      subtitle: "DeepSeek Reasoner (R1) & DeepSeek Chat (V3) — chi phí tối ưu cho phân tích tài chính & chuỗi cung ứng",
      cliCmd: "deepseek",
      cli: { installed: false, location: "" },
      envKey: "DEEPSEEK_API_KEY",
      fallbackModels: [
        { id: "deepseek-reasoner", label: "DeepSeek Reasoner (R1)", tier: "Reasoning" },
        { id: "deepseek-chat", label: "DeepSeek Chat (V3)", tier: "Fast" },
      ],
    },
    {
      id: "copilot",
      name: "GitHub Copilot",
      subtitle: "Tích hợp GitHub CLI / Copilot coding assistant",
      cliCmd: "gh",
      cli: cliCopilot,
      envKey: "GITHUB_TOKEN",
      fallbackModels: [{ id: "copilot-gpt-5", label: "Copilot GPT-5", tier: "Coding" }],
    },
    {
      id: "opencode",
      name: "OpenCode",
      subtitle: "CLI coding agent mã nguồn mở đa model",
      cliCmd: "opencode",
      cli: cliOpencode,
      envKey: "OPENCODE_API_KEY",
      fallbackModels: [{ id: "opencode-default", label: "OpenCode Default", tier: "Coding" }],
    },
    {
      id: "muse",
      name: "Muse Code",
      subtitle: "Model sáng tạo nội dung & kịch bản thương hiệu",
      cliCmd: "muse",
      cli: { installed: false, location: "" },
      envKey: "MUSE_API_KEY",
      fallbackModels: [{ id: "muse-spark", label: "Muse Spark", tier: "Creative" }],
    },
    {
      id: "local_ollama",
      name: "Local / Ollama (0-Token)",
      subtitle: "Chạy cục bộ không tốn token cho batch media, phân loại & xử lý nội bộ",
      cliCmd: "ollama",
      cli: cliOllama,
      envKey: "OLLAMA_HOST",
      fallbackModels: [
        { id: "qwen2.5:14b", label: "Qwen 2.5 14B (Local)", tier: "Local" },
        { id: "llama3.3:latest", label: "Llama 3.3 (Local)", tier: "Local" },
      ],
    },
  ];

  const providers: ProbedProviderCard[] = providerSpecs.map((spec) => {
    const regEntry = regById.get(spec.id);
    const models =
      Array.isArray(regEntry?.models) && regEntry.models.length > 0
        ? regEntry.models.map((m: any) => ({
            id: String(m.id),
            label: String(m.label || m.id),
            tier: m.tier ? String(m.tier) : undefined,
            effort_levels: Array.isArray(m.effort_levels) ? m.effort_levels : undefined,
          }))
        : spec.fallbackModels;

    const apiReady = envKeys.has(spec.envKey);
    const cliReady = spec.cli.installed;
    const enabled = settings.enabled_providers[spec.id] ?? (apiReady || cliReady);

    let statusLabel = "Chưa cấu hình (cần API Key hoặc cài CLI)";
    let statusOk = false;
    if (cliReady && apiReady) {
      statusLabel = `Sẵn sàng (CLI + API Key)`;
      statusOk = true;
    } else if (cliReady) {
      statusLabel = `Đã cài CLI (${spec.cliCmd})`;
      statusOk = true;
    } else if (apiReady) {
      statusLabel = `Sẵn sàng qua API Key (${spec.envKey})`;
      statusOk = true;
    }

    return {
      id: spec.id,
      name: spec.name,
      subtitle: spec.subtitle,
      cli_command: spec.cliCmd,
      cli_installed: cliReady,
      cli_path: spec.cli.location,
      api_key_env: spec.envKey,
      api_key_configured: apiReady,
      enabled,
      models,
      status_label: statusLabel,
      status_ok: statusOk,
    };
  });

  const daemonRequiredNow = settings.execution_engine_mode === "PASEO_DAEMON_FULL_TOOL";
  const daemonAnswerTitle = daemonRequiredNow
    ? "Đang chọn chế độ Paseo Daemon Full-Tool (Cần bật Daemon)"
    : settings.execution_engine_mode === "DIRECT_WEB_NO_DAEMON"
    ? "Đang chạy trực tiếp qua Web Portal — KHÔNG cần bật Daemon"
    : paseo.daemonOnline
    ? "Chế độ Tự động (AUTO): Paseo Daemon đang ONLINE — sẵn sàng Full-Tool"
    : "Chế độ Tự động (AUTO): KHÔNG bắt buộc Daemon — Web Portal đang chạy trực tiếp bình thường";

  const daemonAnswerSummary =
    "• Dùng Web Portal trên máy này (chat CEO/Phòng ban, gọi API Gemini/OpenAI/Claude, tạo báo cáo, CostBase, xuất Word/Excel, chạy Playwright): KHÔNG CẦN BẬT DAEMON.\n" +
    "• Chỉ CẦN bật Paseo Daemon (`paseo daemon start`) khi bạn muốn chạy phiên Agent nền 24/7 nhiều vòng công cụ (Full-Tool Terminal) hoặc ghép đôi điều khiển từ xa trên điện thoại (Paseo Mobile).";

  return {
    hostname: os.hostname(),
    platform: `${os.platform()} ${os.release()} (${os.arch()})`,
    node_version: process.version,
    group_root: getGroupRoot(),
    company_name: cfg.company_name || "NextAI",
    departments_count: Array.isArray(cfg.departments_registry) ? cfg.departments_registry.length : 0,
    mysql_connected: Boolean(mysql.connected),
    mysql_label: mysql.connected ? `Đã kết nối (${mysql.host}:${mysql.port}/${mysql.database})` : "JSON Sync (MySQL đang tắt)",
    paseo_cli_installed: paseo.cliInstalled,
    paseo_cli_version: paseo.cliVersion,
    paseo_daemon_online: paseo.daemonOnline,
    paseo_daemon_detail: paseo.daemonDetail,
    daemon_required_now: daemonRequiredNow,
    daemon_answer_title: daemonAnswerTitle,
    daemon_answer_summary: daemonAnswerSummary,
    providers,
    probed_at: nowStr(),
  };
}

export async function startPaseoDaemonDetached(): Promise<{ ok: boolean; message: string }> {
  const cli = await detectCommand("paseo");
  if (!cli.installed) {
    return {
      ok: false,
      message: "Chưa tìm thấy lệnh `paseo` trên máy. Bạn vẫn có thể vận hành toàn bộ Web Portal bình thường ở chế độ Web Trực tiếp (không cần Daemon).",
    };
  }
  try {
    const child = spawn("paseo", ["daemon", "start"], {
      detached: true,
      stdio: "ignore",
      windowsHide: true,
    });
    child.unref();
    return {
      ok: true,
      message: "Đã gửi lệnh khởi động Paseo Daemon chạy ngầm. Nhấn 'Kiểm tra lại' sau 2–3 giây để xác nhận ONLINE.",
    };
  } catch (err) {
    return {
      ok: false,
      message: err instanceof Error ? err.message : String(err),
    };
  }
}
