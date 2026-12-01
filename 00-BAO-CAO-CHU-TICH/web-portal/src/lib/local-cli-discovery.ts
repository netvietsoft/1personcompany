import fs from "fs";
import os from "os";
import path from "path";
import { execFile } from "child_process";
import { promisify } from "util";
import { getGroupRoot } from "./corp-service";

const execFileAsync = promisify(execFile);

export interface DiscoveredCliModel {
  id: string;
  label: string;
  provider_id: string;
  provider_name: string;
  cli_tool: "agy" | "codex" | "claude" | "gemini" | "ollama" | "api";
  effort?: string;
  effort_levels?: string[];
  source: string;
}

export interface DiscoveredCliProvider {
  id: string;
  name: string;
  subtitle: string;
  cli_command: string;
  cli_installed: boolean;
  cli_path: string;
  cli_version: string;
  api_key_env: string;
  api_key_configured: boolean;
  auth_detected: boolean;
  auth_detail: string;
  status_ok: boolean;
  status_label: string;
  discovery_source: string;
  models: DiscoveredCliModel[];
}

export interface LocalCliDiscoveryResult {
  probed_at: string;
  hostname: string;
  total_providers: number;
  live_providers: number;
  total_models: number;
  providers: DiscoveredCliProvider[];
  flat_models: DiscoveredCliModel[];
}

function nowStr(): string {
  const d = new Date();
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
}

let cachedResult: { at: number; data: LocalCliDiscoveryResult } | null = null;
const CACHE_TTL_MS = 60_000;

function readEnvKeysSet(): Set<string> {
  const keys = new Set<string>();
  for (const [k, v] of Object.entries(process.env)) {
    if (v && v.trim().length > 4) keys.add(k);
  }
  const envFile = path.join(getGroupRoot(), "00-BAO-CAO-CHU-TICH", "web-portal", ".env.local");
  if (fs.existsSync(envFile)) {
    try {
      for (const line of fs.readFileSync(envFile, "utf-8").split(/\r?\n/)) {
        const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.+)\s*$/);
        if (m && m[2] && m[2].replace(/^["']|["']$/g, "").trim().length > 4) {
          keys.add(m[1]);
        }
      }
    } catch {}
  }
  return keys;
}

export async function findCliBinary(candidates: string[]): Promise<{ installed: boolean; command: string; path: string }> {
  const checker = process.platform === "win32" ? "where.exe" : "which";
  for (const cmd of candidates) {
    try {
      const { stdout } = await execFileAsync(checker, [cmd], { timeout: 2500, windowsHide: true });
      const lines = (stdout || "")
        .split(/\r?\n/)
        .map((s) => s.trim())
        .filter(Boolean);
      // Prefer .exe or .cmd over .ps1 on Windows so Node spawn(shell:false) works cleanly
      const preferred =
        lines.find((l) => /\.exe$/i.test(l)) ||
        lines.find((l) => /\.cmd$/i.test(l)) ||
        lines[0];
      if (preferred) {
        return { installed: true, command: cmd, path: preferred };
      }
    } catch {}
  }
  // Fallback direct Windows default install paths
  if (process.platform === "win32") {
    const localApp = process.env.LOCALAPPDATA || "";
    const appData = process.env.APPDATA || "";
    const fallbacks: Record<string, string[]> = {
      agy: [path.join(localApp, "agy", "bin", "agy.exe"), path.join(localApp, "agy", "bin", "agy.EXE")],
      codex: [path.join(appData, "npm", "codex.cmd")],
      claude: [path.join(appData, "npm", "claude.cmd")],
    };
    for (const cmd of candidates) {
      for (const p of fallbacks[cmd] || []) {
        if (p && fs.existsSync(p)) {
          return { installed: true, command: cmd, path: p };
        }
      }
    }
  }
  return { installed: false, command: candidates[0] || "", path: "" };
}

function inferEffortFromSlug(slug: string): string | undefined {
  const m = slug.match(/-(xhigh|high|medium|low|max|ultra)$/i);
  return m ? m[1].toLowerCase() : undefined;
}

async function discoverAntigravityModels(binPath: string): Promise<{ models: DiscoveredCliModel[]; version: string; source: string }> {
  const models: DiscoveredCliModel[] = [];
  let version = "installed";
  try {
    const { stdout } = await execFileAsync(binPath, ["models"], { timeout: 12000, windowsHide: true });
    for (const rawLine of (stdout || "").split(/\r?\n/)) {
      const line = rawLine.trim();
      if (!line || /^fetching/i.test(line) || /^available/i.test(line)) continue;
      // Format: "<slug>\t<Display Name>" or "<slug>   <Display Name>"
      const parts = line.split(/\t+|\s{2,}/).map((s) => s.trim()).filter(Boolean);
      const id = parts[0];
      if (!id || !/^[a-z0-9][a-z0-9._-]+$/i.test(id)) continue;
      const label = parts[1] || id;
      models.push({
        id,
        label,
        provider_id: "antigravity",
        provider_name: "Antigravity",
        cli_tool: "agy",
        effort: inferEffortFromSlug(id),
        source: "agy models (live CLI)",
      });
    }
  } catch {}
  return {
    models,
    version,
    source: models.length > 0 ? `Tự động quét từ CLI: agy models (${models.length} models)` : "agy CLI",
  };
}

function discoverCodexCachedModels(): { models: DiscoveredCliModel[]; authDetected: boolean; source: string } {
  const home = os.homedir();
  const cachePath = path.join(home, ".codex", "models_cache.json");
  const authPath = path.join(home, ".codex", "auth.json");
  const authDetected = fs.existsSync(authPath);
  const models: DiscoveredCliModel[] = [];

  if (fs.existsSync(cachePath)) {
    try {
      const raw = JSON.parse(fs.readFileSync(cachePath, "utf-8"));
      const arr = Array.isArray(raw) ? raw : Array.isArray(raw?.models) ? raw.models : [];
      for (const m of arr) {
        if (!m || !m.slug) continue;
        if (m.visibility && m.visibility !== "list") continue;
        const efforts: string[] = Array.isArray(m.supported_reasoning_levels)
          ? m.supported_reasoning_levels
              .map((lvl: any) => (typeof lvl === "string" ? lvl : String(lvl?.effort || "")))
              .filter(Boolean)
          : ["low", "medium", "high", "xhigh"];
        models.push({
          id: String(m.slug),
          label: String(m.display_name || m.slug),
          provider_id: "codex",
          provider_name: "OpenAI Codex",
          cli_tool: "codex",
          effort: String(m.default_reasoning_level || efforts[0] || "high"),
          effort_levels: efforts,
          source: ".codex/models_cache.json (live CLI cache)",
        });
      }
    } catch {}
  }

  return {
    models,
    authDetected,
    source:
      models.length > 0
        ? `Tự động quét từ Codex CLI cache (${models.length} models)`
        : "Codex CLI chưa có models_cache.json",
  };
}

async function discoverClaudeCli(binPath: string, apiKeyReady: boolean): Promise<{
  version: string;
  authDetected: boolean;
  authDetail: string;
  models: DiscoveredCliModel[];
  source: string;
}> {
  const home = os.homedir();
  let version = "";
  try {
    const cmd = /\.cmd$/i.test(binPath) ? "cmd.exe" : binPath;
    const args = /\.cmd$/i.test(binPath) ? ["/c", binPath, "--version"] : ["--version"];
    const { stdout } = await execFileAsync(cmd, args, { timeout: 5000, windowsHide: true });
    version = (stdout || "").trim().split(/\r?\n/)[0] || "";
  } catch {}

  const credPath = path.join(home, ".claude", ".credentials.json");
  const hasCredFile = fs.existsSync(credPath);
  const authDetected = apiKeyReady || hasCredFile;
  const authDetail = apiKeyReady
    ? "ANTHROPIC_API_KEY đã cấu hình"
    : hasCredFile
    ? "Đã cài Claude CLI (.credentials.json cục bộ)"
    : "Chưa đăng nhập Claude CLI / thiếu ANTHROPIC_API_KEY";

  const models: DiscoveredCliModel[] = [
    {
      id: "claude-opus-4-6",
      label: "Claude Opus 4.6",
      provider_id: "claude",
      provider_name: "Claude Code",
      cli_tool: "claude",
      effort: "high",
      effort_levels: ["low", "medium", "high"],
      source: "claude CLI",
    },
    {
      id: "claude-sonnet-4-6",
      label: "Claude Sonnet 4.6",
      provider_id: "claude",
      provider_name: "Claude Code",
      cli_tool: "claude",
      effort: "high",
      effort_levels: ["low", "medium", "high"],
      source: "claude CLI",
    },
    {
      id: "claude-haiku-4-5",
      label: "Claude Haiku 4.5",
      provider_id: "claude",
      provider_name: "Claude Code",
      cli_tool: "claude",
      effort: "medium",
      effort_levels: ["low", "medium", "high"],
      source: "claude CLI",
    },
  ];

  return {
    version: version || "installed",
    authDetected,
    authDetail,
    models,
    source: `Claude Code CLI (${version || "installed"})`,
  };
}

async function discoverOllamaModels(binPath: string): Promise<DiscoveredCliModel[]> {
  const out: DiscoveredCliModel[] = [];
  try {
    const { stdout } = await execFileAsync(binPath, ["list"], { timeout: 4000, windowsHide: true });
    const lines = (stdout || "").split(/\r?\n/).slice(1);
    for (const ln of lines) {
      const name = ln.trim().split(/\s+/)[0];
      if (!name) continue;
      out.push({
        id: name,
        label: `${name} (Local Ollama)`,
        provider_id: "ollama",
        provider_name: "Local / Ollama",
        cli_tool: "ollama",
        source: "ollama list (live CLI)",
      });
    }
  } catch {}
  return out;
}

async function discoverGeminiRestApiModels(apiKey: string): Promise<DiscoveredCliModel[]> {
  if (!apiKey) return [];
  try {
    const res = await fetch(
      `https://generativelanguage.googleapis.com/v1beta/models?key=${encodeURIComponent(apiKey)}&pageSize=30`,
      { signal: AbortSignal.timeout(5000) }
    );
    if (!res.ok) return [];
    const data: any = await res.json();
    const list = Array.isArray(data?.models) ? data.models : [];
    return list
      .filter((m: any) => Array.isArray(m.supportedGenerationMethods) && m.supportedGenerationMethods.includes("generateContent"))
      .slice(0, 18)
      .map((m: any) => {
        const id = String(m.name || "").replace(/^models\//, "");
        return {
          id,
          label: String(m.displayName || id),
          provider_id: "google_api",
          provider_name: "Google Gemini API",
          cli_tool: "api" as const,
          source: "Gemini API /v1beta/models (live)",
        };
      });
  } catch {
    return [];
  }
}

export async function discoverLocalCliProviders(forceRefresh = false): Promise<LocalCliDiscoveryResult> {
  if (!forceRefresh && cachedResult && Date.now() - cachedResult.at < CACHE_TTL_MS) {
    return cachedResult.data;
  }

  const envKeys = readEnvKeysSet();
  const [agyBin, codexBin, claudeBin, geminiBin, copilotBin, opencodeBin, ollamaBin] = await Promise.all([
    findCliBinary(["agy", "antigravity"]),
    findCliBinary(["codex"]),
    findCliBinary(["claude"]),
    findCliBinary(["gemini"]),
    findCliBinary(["copilot", "gh"]),
    findCliBinary(["opencode"]),
    findCliBinary(["ollama"]),
  ]);

  const providers: DiscoveredCliProvider[] = [];

  // 1. ANTIGRAVITY CLI (`agy`) — LIVE `agy models`!
  const agyData = agyBin.installed
    ? await discoverAntigravityModels(agyBin.path)
    : { models: [], version: "", source: "Chưa cài agy CLI" };

  providers.push({
    id: "antigravity",
    name: "Antigravity (Gemini 4 Neon · Hydrogen · Carbon · Claude 5.5)",
    subtitle: "Quét trực tiếp từ lệnh `agy models` dưới máy — chạy thật bằng CLI `agy --model <slug>`",
    cli_command: "agy",
    cli_installed: agyBin.installed,
    cli_path: agyBin.path,
    cli_version: agyData.version,
    api_key_env: "GEMINI_API_KEY",
    api_key_configured: envKeys.has("GEMINI_API_KEY"),
    auth_detected: agyBin.installed && agyData.models.length > 0,
    auth_detail: agyData.models.length > 0 ? `LIVE OAuth (${agyData.models.length} models từ agy CLI)` : "Chưa đăng nhập agy CLI",
    status_ok: agyBin.installed && agyData.models.length > 0,
    status_label:
      agyBin.installed && agyData.models.length > 0
        ? `LIVE CLI (${agyData.models.length} models)`
        : agyBin.installed
        ? "Đã cài CLI (chưa lấy được danh sách model)"
        : "Chưa cài CLI trên máy",
    discovery_source: agyData.source,
    models: agyData.models,
  });

  // 2. OPENAI CODEX CLI (`codex`) — LIVE `.codex/models_cache.json`!
  const codexData = discoverCodexCachedModels();
  const codexOk = codexBin.installed && (codexData.authDetected || envKeys.has("OPENAI_API_KEY"));
  providers.push({
    id: "codex",
    name: "OpenAI Codex (GPT-6.2 · GPT-6.1 · GPT-6 · GPT-5.6)",
    subtitle: "Quét trực tiếp từ Codex CLI (`~/.codex/models_cache.json`) — chạy thật bằng `codex exec -m <slug>`",
    cli_command: "codex",
    cli_installed: codexBin.installed,
    cli_path: codexBin.path,
    cli_version: codexBin.installed ? "installed" : "",
    api_key_env: "OPENAI_API_KEY",
    api_key_configured: envKeys.has("OPENAI_API_KEY"),
    auth_detected: codexData.authDetected || envKeys.has("OPENAI_API_KEY"),
    auth_detail: codexData.authDetected ? "LIVE OAuth (~/.codex/auth.json)" : envKeys.has("OPENAI_API_KEY") ? "OPENAI_API_KEY" : "Chưa đăng nhập Codex",
    status_ok: codexOk,
    status_label: codexOk
      ? `LIVE CLI (${codexData.models.length} models)`
      : codexBin.installed
      ? "Đã cài CLI (cần đăng nhập codex login)"
      : "Chưa cài CLI trên máy",
    discovery_source: codexData.source,
    models: codexData.models,
  });

  // 3. CLAUDE CODE CLI (`claude`)
  const claudeData = claudeBin.installed
    ? await discoverClaudeCli(claudeBin.path, envKeys.has("ANTHROPIC_API_KEY"))
    : { version: "", authDetected: false, authDetail: "Chưa cài claude CLI", models: [], source: "Chưa cài claude CLI" };
  providers.push({
    id: "claude",
    name: "Anthropic Claude Code CLI",
    subtitle: "Chạy trực tiếp qua lệnh `claude -p --model <slug>` dưới máy hoặc ANTHROPIC_API_KEY",
    cli_command: "claude",
    cli_installed: claudeBin.installed,
    cli_path: claudeBin.path,
    cli_version: claudeData.version,
    api_key_env: "ANTHROPIC_API_KEY",
    api_key_configured: envKeys.has("ANTHROPIC_API_KEY"),
    auth_detected: claudeData.authDetected,
    auth_detail: claudeData.authDetail,
    status_ok: claudeBin.installed && claudeData.authDetected,
    status_label:
      claudeBin.installed && claudeData.authDetected
        ? `CLI ${claudeData.version}`
        : claudeBin.installed
        ? `Đã cài CLI (${claudeData.version}) — cần API Key / đăng nhập`
        : "Chưa cài CLI trên máy",
    discovery_source: claudeData.source,
    models: claudeData.models,
  });

  // 4. GOOGLE GEMINI REST API (if GEMINI_API_KEY configured)
  const geminiKey = (process.env.GEMINI_API_KEY || process.env.GOOGLE_API_KEY || "").trim();
  const geminiApiModels = geminiKey ? await discoverGeminiRestApiModels(geminiKey) : [];
  if (geminiBin.installed || geminiKey) {
    providers.push({
      id: "google_api",
      name: "Google Gemini API / CLI",
      subtitle: "Gọi trực tiếp Google Generative Language API khi có GEMINI_API_KEY",
      cli_command: "gemini",
      cli_installed: geminiBin.installed,
      cli_path: geminiBin.path,
      cli_version: geminiBin.installed ? "installed" : "",
      api_key_env: "GEMINI_API_KEY",
      api_key_configured: Boolean(geminiKey),
      auth_detected: Boolean(geminiKey) || geminiBin.installed,
      auth_detail: geminiKey ? "GEMINI_API_KEY sẵn sàng" : "gemini CLI",
      status_ok: Boolean(geminiKey) || geminiBin.installed,
      status_label: geminiKey ? `API LIVE (${geminiApiModels.length} models)` : "Đã cài gemini CLI",
      discovery_source: geminiApiModels.length > 0 ? "Google API /v1beta/models" : "gemini CLI",
      models: geminiApiModels,
    });
  }

  // 5. OLLAMA LOCAL (if installed)
  const ollamaModels = ollamaBin.installed ? await discoverOllamaModels(ollamaBin.path) : [];
  providers.push({
    id: "ollama",
    name: "Local / Ollama (0-Token)",
    subtitle: "Quét tự động bằng `ollama list` — chạy cục bộ hoàn toàn không tốn token",
    cli_command: "ollama",
    cli_installed: ollamaBin.installed,
    cli_path: ollamaBin.path,
    cli_version: ollamaBin.installed ? "installed" : "",
    api_key_env: "OLLAMA_HOST",
    api_key_configured: envKeys.has("OLLAMA_HOST"),
    auth_detected: ollamaBin.installed,
    auth_detail: ollamaBin.installed ? `${ollamaModels.length} local models` : "Chưa cài Ollama trên máy",
    status_ok: ollamaBin.installed && ollamaModels.length > 0,
    status_label: ollamaBin.installed ? `CLI (${ollamaModels.length} models)` : "Chưa cài trên máy",
    discovery_source: ollamaBin.installed ? "ollama list" : "Chưa cài đặt",
    models: ollamaModels,
  });

  // 6. GITHUB COPILOT / OPENCODE (honest presence check)
  providers.push({
    id: "copilot",
    name: "GitHub Copilot CLI",
    subtitle: "Tự nhận diện lệnh `copilot` / `gh copilot` trên máy",
    cli_command: "copilot",
    cli_installed: copilotBin.installed,
    cli_path: copilotBin.path,
    cli_version: copilotBin.installed ? "installed" : "",
    api_key_env: "GITHUB_TOKEN",
    api_key_configured: envKeys.has("GITHUB_TOKEN"),
    auth_detected: copilotBin.installed && envKeys.has("GITHUB_TOKEN"),
    auth_detail: copilotBin.installed ? `Đã tìm thấy ${copilotBin.command}` : "Chưa cài đặt trên máy",
    status_ok: false,
    status_label: copilotBin.installed ? `Đã cài ${copilotBin.command}` : "Chưa cài trên máy",
    discovery_source: copilotBin.installed ? copilotBin.path : "Chưa cài đặt",
    models: [],
  });

  providers.push({
    id: "opencode",
    name: "OpenCode CLI",
    subtitle: "Tự nhận diện lệnh `opencode` trên máy",
    cli_command: "opencode",
    cli_installed: opencodeBin.installed,
    cli_path: opencodeBin.path,
    cli_version: opencodeBin.installed ? "installed" : "",
    api_key_env: "OPENCODE_API_KEY",
    api_key_configured: envKeys.has("OPENCODE_API_KEY"),
    auth_detected: opencodeBin.installed,
    auth_detail: opencodeBin.installed ? opencodeBin.path : "Chưa cài đặt trên máy",
    status_ok: opencodeBin.installed,
    status_label: opencodeBin.installed ? "Đã cài CLI" : "Chưa cài trên máy",
    discovery_source: opencodeBin.installed ? opencodeBin.path : "Chưa cài đặt",
    models: [],
  });

  const flat_models = providers.flatMap((p) => p.models);
  const result: LocalCliDiscoveryResult = {
    probed_at: nowStr(),
    hostname: os.hostname(),
    total_providers: providers.length,
    live_providers: providers.filter((p) => p.status_ok).length,
    total_models: flat_models.length,
    providers,
    flat_models,
  };

  cachedResult = { at: Date.now(), data: result };
  return result;
}
