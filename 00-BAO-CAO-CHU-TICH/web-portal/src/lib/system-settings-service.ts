import os from "os";
import path from "path";
import { getCompanyConfig, getGroupRoot, readJsonSafe, writeJsonSafe } from "./corp-service";
import { probeMySql } from "./db";
import { discoverLocalCliProviders, type DiscoveredCliProvider } from "./local-cli-discovery";
import {
  hibernateDaemonSessions,
  probeNextAiDaemon,
  resetDaemonSession,
  startNextAiDaemon,
  stopNextAiDaemon,
  type NextAiDaemonHealth,
} from "./nextai-daemon-service";

export type ReasoningEffort = "low" | "medium" | "high" | "xhigh" | "max" | "ultra";
export type ChatPermissionMode = "full-access" | "standard" | "read-only";
export type ExecutionEngineMode = "AUTO" | "NEXTAI_DAEMON" | "DIRECT_CLI_API";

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

export interface ProbedProviderCard extends DiscoveredCliProvider {
  enabled: boolean;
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
  daemon: NextAiDaemonHealth;
  daemon_answer_title: string;
  daemon_answer_summary: string;
  total_discovered_models: number;
  live_cli_providers_count: number;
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
  default_provider: "antigravity",
  default_model: "gemini-4-neon-xhigh",
  default_effort: "xhigh",
  default_permission: "full-access",
  auto_open_reports_new_tab: true,
  hide_internal_logs_in_reports: true,
  enabled_providers: {
    antigravity: true,
    codex: true,
    claude: true,
    google_api: true,
    ollama: false,
    copilot: false,
    opencode: false,
  },
  updated_at: "",
};

export function getSystemSettings(): SystemSettingsConfig {
  const saved = readJsonSafe<Partial<SystemSettingsConfig>>(getSettingsPath(), {});
  // Migrate legacy paseo mode labels cleanly to independent NextAI daemon modes
  let mode: ExecutionEngineMode = "AUTO";
  if (saved.execution_engine_mode === "NEXTAI_DAEMON" || saved.execution_engine_mode === ("PASEO_DAEMON_FULL_TOOL" as any)) {
    mode = "NEXTAI_DAEMON";
  } else if (saved.execution_engine_mode === "DIRECT_CLI_API" || saved.execution_engine_mode === ("DIRECT_WEB_NO_DAEMON" as any)) {
    mode = "DIRECT_CLI_API";
  }
  return {
    ...DEFAULT_SETTINGS,
    ...saved,
    execution_engine_mode: mode,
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

export async function probeHostAndProviders(forceRefreshCli = false): Promise<HostProbeSnapshot> {
  const settings = getSystemSettings();
  const cfg = getCompanyConfig();

  const [mysql, daemon, cliDiscovery] = await Promise.all([
    probeMySql().catch(() => ({ connected: false, host: "127.0.0.1", port: 3306, database: "nextai", error: "" })),
    probeNextAiDaemon(),
    discoverLocalCliProviders(forceRefreshCli),
  ]);

  const providers: ProbedProviderCard[] = cliDiscovery.providers.map((p) => ({
    ...p,
    enabled: settings.enabled_providers[p.id] ?? p.status_ok,
  }));

  const daemonAnswerTitle = daemon.online
    ? `NextAI Durable Session Daemon v2 ĐỘC LẬP đang ONLINE (PID ${daemon.pid} · cổng ${daemon.port})`
    : `NextAI Durable Session Daemon v2 đang TẮT — sẽ tự khởi chạy khi có phiên mới hoặc bấm "Bật NextAI Daemon"`;

  const daemonAnswerSummary =
    "• Kiến trúc Durable Detached Host v2 (học chuẩn OrchestratorInc): mọi phiên chat & tác vụ chạy độc lập trong NextAI Daemon (cổng 4789), kể cả khi khởi động lại Web Portal vẫn tự phục hồi nguyên vẹn câu trả lời.\n" +
    "• Giữ phiên ấm (Warm Stream Host) cho Antigravity (`agy`) nhanh gấp ~2x & tái sử dụng Prompt Cache (>85%), tự động ngủ đông sau 5 phút rảnh để tiết kiệm RAM và tự đánh thức nối đúng ngữ cảnh (`--conversation` / `codex exec resume`).\n" +
    "• Trạng thái `Đang làm / Chờ việc` trên toàn Portal luôn suy diễn trực tiếp từ tiến trình thực trên Daemon (`OBSERVE -> DURABLE FACTS -> DERIVE`), không bao giờ lệch cờ tĩnh.";

  return {
    hostname: os.hostname(),
    platform: `${os.platform()} ${os.release()} (${os.arch()})`,
    node_version: process.version,
    group_root: getGroupRoot(),
    company_name: cfg.company_name || "NextAI",
    departments_count: Array.isArray(cfg.departments_registry) ? cfg.departments_registry.length : 0,
    mysql_connected: Boolean(mysql.connected),
    mysql_label: mysql.connected ? `Đã kết nối (${mysql.host}:${mysql.port}/${mysql.database})` : "JSON Sync (MySQL đang tắt)",
    daemon,
    daemon_answer_title: daemonAnswerTitle,
    daemon_answer_summary: daemonAnswerSummary,
    total_discovered_models: cliDiscovery.total_models,
    live_cli_providers_count: cliDiscovery.live_providers,
    providers,
    probed_at: cliDiscovery.probed_at,
  };
}

export async function controlNextAiDaemon(
  action: "START" | "STOP" | "RESTART" | "HIBERNATE_SESSIONS" | "RESET_SESSIONS",
  sessionKey = ""
): Promise<{
  ok: boolean;
  message: string;
}> {
  if (action === "HIBERNATE_SESSIONS") {
    const res = await hibernateDaemonSessions(sessionKey);
    return { ok: res.ok, message: res.message };
  }
  if (action === "RESET_SESSIONS") {
    await resetDaemonSession(sessionKey);
    return { ok: true, message: "Đã làm mới toàn bộ phiên lưu trữ trên NextAI Daemon." };
  }
  if (action === "STOP") {
    const res = await stopNextAiDaemon();
    return { ok: res.ok, message: res.message };
  }
  if (action === "RESTART") {
    await stopNextAiDaemon();
    const res = await startNextAiDaemon();
    return { ok: res.ok, message: res.message };
  }
  const res = await startNextAiDaemon();
  return { ok: res.ok, message: res.message };
}
