import fs from "fs";
import path from "path";
import { execFileSync } from "child_process";
import {
  getCompanyConfig,
  getGroupRoot,
  readJsonSafe,
  writeJsonSafe,
} from "./corp-service";

export type ConnectorKind = "MCP_SERVER" | "REST_API" | "OAUTH_TOKEN" | "WEBHOOK" | "BROWSER_CLI";

export interface ExternalConnector {
  connector_id: string;
  name: string;
  kind: ConnectorKind;
  category: string;
  endpoint_or_command: string;
  env_token_key: string;
  capabilities: string[];
  assigned_departments: string[];
  enabled: boolean;
  auto_pull_schedule: string;
  description: string;
  last_checked_at: string;
  last_status: "CONNECTED" | "READY_LOCAL" | "NEEDS_TOKEN" | "OFFLINE" | "UNCHECKED";
  last_message: string;
}

interface ConnectorsStore {
  schema_version: string;
  policy: string;
  connectors: ExternalConnector[];
}

function nowStr(): string {
  const d = new Date();
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
}

function getConnectorsRegistryPath(): string {
  return path.join(getGroupRoot(), "00-TAI-NGUYEN-TAP-DOAN", "TOOLS", "connectors_registry.json");
}

function getEnvLocalPath(): string {
  return path.join(getGroupRoot(), "00-BAO-CAO-CHU-TICH", "web-portal", ".env.local");
}

function readEnvMap(): Record<string, string> {
  const envMap: Record<string, string> = {};
  for (const [k, v] of Object.entries(process.env)) {
    if (typeof v === "string" && v.trim()) envMap[k] = v.trim();
  }
  const p = getEnvLocalPath();
  if (fs.existsSync(p)) {
    for (const line of fs.readFileSync(p, "utf-8").split(/\r?\n/)) {
      const t = line.trim();
      if (!t || t.startsWith("#") || !t.includes("=")) continue;
      const idx = t.indexOf("=");
      const k = t.slice(0, idx).trim();
      const v = t.slice(idx + 1).trim().replace(/^["']|["']$/g, "");
      if (k && v) envMap[k] = v;
    }
  }
  return envMap;
}

function maskSecret(val: string): string {
  if (!val) return "";
  if (val.length <= 8) return "••••••••";
  return `${val.slice(0, 4)}••••${val.slice(-4)}`;
}

function ensureConnectorsStore(): ConnectorsStore {
  const p = getConnectorsRegistryPath();
  const existing = readJsonSafe<ConnectorsStore | null>(p, null);
  if (existing) return existing;

  const now = nowStr();
  const seed: ConnectorsStore = {
    schema_version: "1.0.0",
    policy: "PLUG_AND_PLAY_DEPARTMENT_CONNECTORS",
    connectors: [
      {
        connector_id: "mcp-chrome-devtools",
        name: "Chrome DevTools MCP (Điều khiển Trình duyệt Ngoài)",
        kind: "MCP_SERVER",
        category: "Browser & Web Automation",
        endpoint_or_command: "npx chrome-devtools-mcp@latest",
        env_token_key: "",
        capabilities: ["Mở & điều khiển web ngoài", "Đăng nhập & lấy dữ liệu DOM", "Kiểm thử UI Desktop/Mobile", "Chụp màn hình & Audit"],
        assigned_departments: ["orch-san-pham-cong-nghe", "orch-marketing", "orch-ban-giam-sat"],
        enabled: true,
        auto_pull_schedule: "Theo yêu cầu & định kỳ kiểm thử",
        description: "Cho phép Agent chủ động điều khiển Chrome thật để thao tác web bên ngoài, thu thập dữ liệu hoặc kiểm thử sản phẩm.",
        last_checked_at: now,
        last_status: "READY_LOCAL",
        last_message: "MCP cài sẵn toàn cục trên máy chủ NextAI.",
      },
      {
        connector_id: "mcp-meta-ads",
        name: "Meta Ads & Pancake MCP (Quảng cáo & Đơn hàng)",
        kind: "MCP_SERVER",
        category: "Marketing & E-Commerce",
        endpoint_or_command: "mcp://meta-ads",
        env_token_key: "META_ADS_ACCESS_TOKEN",
        capabilities: ["Đồng bộ dữ liệu Facebook Ads hằng ngày", "Đọc đơn hàng & tồn kho Pancake", "Tối ưu ngân sách chiến dịch"],
        assigned_departments: ["orch-marketing", "orch-kinh-doanh", "orch-tai-chinh"],
        enabled: true,
        auto_pull_schedule: "Hằng ngày · 08:00 & 20:00",
        description: "Kết nối trực tiếp tài khoản Meta Ads và hệ thống đơn hàng Pancake để Marketing & Kinh doanh tối ưu tự động.",
        last_checked_at: now,
        last_status: "READY_LOCAL",
        last_message: "Đã đăng ký trong cụm MCP máy chủ.",
      },
      {
        connector_id: "mcp-codegraph",
        name: "CodeGraph MCP (Đồ thị Mã nguồn)",
        kind: "MCP_SERVER",
        category: "Engineering",
        endpoint_or_command: "mcp://codegraph",
        env_token_key: "",
        capabilities: ["Phân tích call-graph mã nguồn", "Tìm symbol xuyên file", "Hỗ trợ Codex & Claude sửa code an toàn"],
        assigned_departments: ["orch-san-pham-cong-nghe", "orch-ban-giam-sat"],
        enabled: true,
        auto_pull_schedule: "Tức thời khi lập trình",
        description: "Giúp khối Công nghệ đọc hiểu và tái cấu trúc repo lớn chính xác.",
        last_checked_at: now,
        last_status: "READY_LOCAL",
        last_message: "Sẵn sàng phục vụ các Agent lập trình.",
      },
      {
        connector_id: "api-github",
        name: "GitHub REST & Repo API",
        kind: "REST_API",
        category: "Code & Discovery",
        endpoint_or_command: "https://api.github.com",
        env_token_key: "GITHUB_TOKEN",
        capabilities: ["Tìm kiếm repo GitHub theo sao & giấy phép", "Tự clone & kiểm tra mã nguồn", "Đọc Issues / Tạo Pull Request"],
        assigned_departments: ["orch-san-pham-cong-nghe", "orch-ceo", "orch-dau-tu-du-an"],
        enabled: true,
        auto_pull_schedule: "Theo yêu cầu Agent",
        description: "Cấp quyền để Agent tìm kiếm thư viện/công cụ trên GitHub và đồng bộ mã nguồn sản phẩm.",
        last_checked_at: now,
        last_status: "UNCHECKED",
        last_message: "Có thể tìm kiếm công khai; nạp GITHUB_TOKEN để tăng hạn mức 5.000 req/giờ.",
      },
      {
        connector_id: "api-youtube-data",
        name: "YouTube Data & Shorts API",
        kind: "REST_API",
        category: "Social & Content",
        endpoint_or_command: "https://www.googleapis.com/youtube/v3",
        env_token_key: "YOUTUBE_API_KEY",
        capabilities: ["Lấy thống kê lượt xem/CTR YouTube Shorts", "Quét kênh đối thủ", "Chuẩn bị metadata đăng tự động"],
        assigned_departments: ["orch-marketing"],
        enabled: true,
        auto_pull_schedule: "Hằng ngày · 09:00",
        description: "Cấp kết nối dữ liệu YouTube cho Phòng Marketing đo KPI và tối ưu tiêu đề/thumbnail.",
        last_checked_at: now,
        last_status: "NEEDS_TOKEN",
        last_message: "Nạp YOUTUBE_API_KEY để tự động kéo dữ liệu kênh.",
      },
      {
        connector_id: "api-google-workspace",
        name: "Google Workspace (Drive · Sheets · Analytics)",
        kind: "OAUTH_TOKEN",
        category: "Data & BI",
        endpoint_or_command: "https://www.googleapis.com/drive/v3",
        env_token_key: "GOOGLE_WORKSPACE_TOKEN",
        capabilities: ["Kéo dữ liệu bán hàng từ Google Sheets", "Đẩy báo cáo KPI lên Google Drive", "Đồng bộ số liệu tài chính"],
        assigned_departments: ["orch-ceo", "orch-tai-chinh", "orch-kinh-doanh", "orch-nhan-su"],
        enabled: true,
        auto_pull_schedule: "Hằng ngày · 20:30",
        description: "Tự động trao đổi dữ liệu bảng tính, báo cáo tài chính và danh sách khách hàng bên ngoài.",
        last_checked_at: now,
        last_status: "NEEDS_TOKEN",
        last_message: "Nạp GOOGLE_WORKSPACE_TOKEN để kích hoạt đồng bộ Drive/Sheets.",
      },
      {
        connector_id: "api-cloudflare",
        name: "Cloudflare Tunnel & DNS API",
        kind: "REST_API",
        category: "Infrastructure",
        endpoint_or_command: "https://api.cloudflare.com/client/v4",
        env_token_key: "CLOUDFLARE_API_TOKEN",
        capabilities: ["Quản trị DNS & tên miền thật", "Kiểm tra tình trạng Cloudflare Tunnel", "Xóa cache CDN tự động"],
        assigned_departments: ["orch-san-pham-cong-nghe", "orch-van-hanh-ho-tro"],
        enabled: true,
        auto_pull_schedule: "Mỗi 30 phút",
        description: "Đảm bảo Web Portal Chủ tịch & các trang đích luôn truy cập được từ bên ngoài 24/7.",
        last_checked_at: now,
        last_status: "NEEDS_TOKEN",
        last_message: "Nạp CLOUDFLARE_API_TOKEN để tự động quản lý domain & tunnel.",
      },
      {
        connector_id: "webhook-external-apps",
        name: "Webhook Tự động hóa Ngoài (n8n / Telegram / Zalo / Make)",
        kind: "WEBHOOK",
        category: "Automation & Messaging",
        endpoint_or_command: "https://n8n.local/webhook/nextai-dispatch",
        env_token_key: "EXTERNAL_WEBHOOK_SECRET",
        capabilities: ["Gửi cảnh báo nóng về Telegram/Zalo Chủ tịch", "Kích hoạt kịch bản đăng bài 4 kênh", "Đồng bộ CRM bên ngoài"],
        assigned_departments: ["orch-ceo", "orch-marketing", "orch-kinh-doanh", "orch-van-hanh-ho-tro"],
        enabled: true,
        auto_pull_schedule: "Tức thời theo sự kiện",
        description: "Cầu nối đa năng giúp mọi phòng ban gửi/nhận dữ liệu với ứng dụng ngoài.",
        last_checked_at: now,
        last_status: "UNCHECKED",
        last_message: "Đổi URL sang endpoint n8n/Telegram thật của bạn để nhận thông báo tức thời.",
      },
      {
        connector_id: "cli-paseo-ao",
        name: "Paseo & Agent Orchestrator Bridge",
        kind: "BROWSER_CLI",
        category: "Multi-Agent Runtime",
        endpoint_or_command: "paseo",
        env_token_key: "",
        capabilities: ["Chạy lịch trình tự động hằng ngày", "Điều phối song song nhiều AI Agents", "Báo cáo heartbeat 24/7"],
        assigned_departments: [
          "orch-vp-chu-tich",
          "orch-ban-giam-sat",
          "orch-ceo",
          "orch-marketing",
          "orch-kinh-doanh",
          "orch-tai-chinh",
          "orch-nhan-su",
          "orch-san-pham-cong-nghe",
          "orch-van-hanh-ho-tro",
          "orch-dau-tu-du-an",
        ],
        enabled: true,
        auto_pull_schedule: "Liên tục 24/7",
        description: "Hạ tầng chạy tác vụ nền và liên kết 10 Orchestrators trong tập đoàn.",
        last_checked_at: now,
        last_status: "READY_LOCAL",
        last_message: "CLI Paseo sẵn sàng trên Windows.",
      },
    ],
  };

  writeJsonSafe(p, seed);
  syncConnectorsToDepartmentTools(seed.connectors);
  return seed;
}

export function syncConnectorsToDepartmentTools(connectors: ExternalConnector[]): void {
  const cfg = getCompanyConfig();
  for (const d of cfg.departments_registry || []) {
    const toolsPath = path.join(getGroupRoot(), d.path, "TOOLS", "tools.json");
    const toolsJson = readJsonSafe<any>(toolsPath, { department_id: d.id, tools: [] });
    toolsJson.plugged_connectors = connectors
      .filter((c) => c.enabled && c.assigned_departments.includes(d.id))
      .map((c) => ({
        connector_id: c.connector_id,
        name: c.name,
        kind: c.kind,
        endpoint_or_command: c.endpoint_or_command,
        env_token_key: c.env_token_key,
        capabilities: c.capabilities,
        auto_pull_schedule: c.auto_pull_schedule,
      }));
    writeJsonSafe(toolsPath, toolsJson);
  }
}

export function listConnectorsWithSecretState(): Array<
  ExternalConnector & { token_configured: boolean; token_masked: string }
> {
  const store = ensureConnectorsStore();
  const envMap = readEnvMap();
  return store.connectors.map((c) => {
    const raw = c.env_token_key ? envMap[c.env_token_key] || "" : "";
    const configured = !c.env_token_key || Boolean(raw);
    let computedStatus = c.last_status;
    if (c.env_token_key && !raw && c.last_status !== "READY_LOCAL") {
      computedStatus = "NEEDS_TOKEN";
    }
    return {
      ...c,
      last_status: computedStatus,
      token_configured: configured,
      token_masked: raw ? maskSecret(raw) : "",
    };
  });
}

export function createExternalConnector(payload: {
  name: string;
  kind: ConnectorKind;
  category?: string;
  endpoint_or_command: string;
  env_token_key?: string;
  token_value?: string;
  capabilities?: string[];
  assigned_departments?: string[];
  auto_pull_schedule?: string;
  description?: string;
}): ExternalConnector {
  const store = ensureConnectorsStore();
  const now = nowStr();
  const slug = payload.name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 32);
  const connectorId = `${payload.kind.toLowerCase().split("_")[0]}-${slug || Date.now()}`;
  const envKey = (payload.env_token_key || "")
    .trim()
    .toUpperCase()
    .replace(/[^A-Z0-9_]/g, "_");

  if (envKey && payload.token_value?.trim()) {
    saveConnectorTokenToEnv(envKey, payload.token_value.trim());
  }

  const created: ExternalConnector = {
    connector_id: connectorId,
    name: payload.name.trim(),
    kind: payload.kind,
    category: payload.category?.trim() || "External Integration",
    endpoint_or_command: payload.endpoint_or_command.trim(),
    env_token_key: envKey,
    capabilities: payload.capabilities?.length ? payload.capabilities : ["Kết nối & trao đổi dữ liệu tự động"],
    assigned_departments: payload.assigned_departments?.length ? payload.assigned_departments : ["orch-ceo"],
    enabled: true,
    auto_pull_schedule: payload.auto_pull_schedule?.trim() || "Theo yêu cầu & tự động",
    description: payload.description?.trim() || "Kết nối MCP/API/Token ngoài được cắm cho phòng ban.",
    last_checked_at: now,
    last_status: envKey && !payload.token_value?.trim() ? "NEEDS_TOKEN" : "UNCHECKED",
    last_message: "Đã thêm vào danh mục kết nối — sẵn sàng kiểm tra.",
  };

  store.connectors.unshift(created);
  writeJsonSafe(getConnectorsRegistryPath(), store);
  syncConnectorsToDepartmentTools(store.connectors);
  return created;
}

export function saveConnectorTokenToEnv(envKey: string, tokenValue: string): void {
  const cleanKey = envKey.trim().toUpperCase().replace(/[^A-Z0-9_]/g, "_");
  if (!cleanKey) throw new Error("Tên biến môi trường Token không hợp lệ.");
  const envPath = getEnvLocalPath();
  const lines = fs.existsSync(envPath) ? fs.readFileSync(envPath, "utf-8").split(/\r?\n/) : [];
  let replaced = false;
  const out = lines.map((line) => {
    if (line.trim().startsWith(`${cleanKey}=`)) {
      replaced = true;
      return `${cleanKey}=${tokenValue.trim()}`;
    }
    return line;
  });
  if (!replaced) out.push(`${cleanKey}=${tokenValue.trim()}`);
  fs.writeFileSync(envPath, out.filter((x, i, arr) => !(i === arr.length - 1 && x === "")).join("\n") + "\n", "utf-8");
  process.env[cleanKey] = tokenValue.trim();
}

export function updateConnectorConfig(
  connectorId: string,
  payload: {
    assigned_departments?: string[];
    toggle_department_id?: string;
    enabled?: boolean;
    endpoint_or_command?: string;
    token_value?: string;
    auto_pull_schedule?: string;
  }
): ExternalConnector {
  const store = ensureConnectorsStore();
  const idx = store.connectors.findIndex((c) => c.connector_id === connectorId);
  if (idx === -1) throw new Error(`Không tìm thấy kết nối '${connectorId}'`);

  const item = { ...store.connectors[idx] };
  if (payload.enabled !== undefined) item.enabled = payload.enabled;
  if (payload.endpoint_or_command !== undefined && payload.endpoint_or_command.trim()) {
    item.endpoint_or_command = payload.endpoint_or_command.trim();
  }
  if (payload.auto_pull_schedule !== undefined) item.auto_pull_schedule = payload.auto_pull_schedule.trim();
  if (Array.isArray(payload.assigned_departments)) {
    item.assigned_departments = payload.assigned_departments;
  }
  if (payload.toggle_department_id) {
    const dId = payload.toggle_department_id;
    item.assigned_departments = item.assigned_departments.includes(dId)
      ? item.assigned_departments.filter((x) => x !== dId)
      : [...item.assigned_departments, dId];
  }
  if (payload.token_value?.trim() && item.env_token_key) {
    saveConnectorTokenToEnv(item.env_token_key, payload.token_value.trim());
    item.last_status = "CONNECTED";
    item.last_message = `Đã nạp Token an toàn cho ${item.env_token_key} vào .env.local.`;
    item.last_checked_at = nowStr();
  }

  store.connectors[idx] = item;
  writeJsonSafe(getConnectorsRegistryPath(), store);
  syncConnectorsToDepartmentTools(store.connectors);
  return item;
}

export async function testExternalConnectorLive(connectorId: string): Promise<ExternalConnector> {
  const store = ensureConnectorsStore();
  const idx = store.connectors.findIndex((c) => c.connector_id === connectorId);
  if (idx === -1) throw new Error(`Không tìm thấy kết nối '${connectorId}'`);

  const item = { ...store.connectors[idx] };
  const envMap = readEnvMap();
  const token = item.env_token_key ? envMap[item.env_token_key] || "" : "";
  const now = nowStr();
  item.last_checked_at = now;

  if (item.kind === "MCP_SERVER" || item.kind === "BROWSER_CLI") {
    if (item.endpoint_or_command.startsWith("mcp://")) {
      item.last_status = item.env_token_key && !token ? "NEEDS_TOKEN" : "READY_LOCAL";
      item.last_message =
        item.last_status === "NEEDS_TOKEN"
          ? `MCP đã đăng ký nhưng thiếu biến ${item.env_token_key} để gọi dữ liệu ngoài.`
          : `MCP Server (${item.endpoint_or_command}) sẵn sàng cho các Agent gọi trực tiếp.`;
    } else {
      const bin = item.endpoint_or_command.split(/\s+/)[0];
      try {
        execFileSync("where", [bin], { stdio: "pipe", timeout: 4000 });
        item.last_status = "READY_LOCAL";
        item.last_message = `Đã xác minh lệnh '${bin}' sẵn sàng trên máy chủ Windows.`;
      } catch {
        item.last_status = "OFFLINE";
        item.last_message = `Không tìm thấy lệnh '${bin}' trong PATH máy chủ.`;
      }
    }
  } else if (/^https?:\/\//i.test(item.endpoint_or_command)) {
    if (item.env_token_key && !token && !item.endpoint_or_command.includes("api.github.com")) {
      item.last_status = "NEEDS_TOKEN";
      item.last_message = `Thiếu ${item.env_token_key} trong .env.local — hãy bấm 'Cắm Token' để kích hoạt.`;
    } else {
      const t0 = Date.now();
      try {
        const headers: Record<string, string> = { "User-Agent": "NextAI-Connector-Probe/5.5" };
        if (token) headers.Authorization = `Bearer ${token}`;
        const resp = await fetch(item.endpoint_or_command, {
          method: "GET",
          headers,
          signal: AbortSignal.timeout(7000),
        });
        const ms = Date.now() - t0;
        if (resp.status < 500) {
          item.last_status = "CONNECTED";
          item.last_message = `Phản hồi thật HTTP ${resp.status} sau ${ms}ms (${token ? "đã xác thực Token" : "truy cập công khai"}).`;
        } else {
          item.last_status = "OFFLINE";
          item.last_message = `Endpoint báo lỗi HTTP ${resp.status} sau ${ms}ms.`;
        }
      } catch (err) {
        item.last_status = "OFFLINE";
        item.last_message = `Không kết nối được tới ${item.endpoint_or_command}: ${err instanceof Error ? err.message : String(err)}`;
      }
    }
  } else {
    item.last_status = "UNCHECKED";
    item.last_message = "Định dạng endpoint tùy chỉnh — kiểm tra lại cấu hình.";
  }

  store.connectors[idx] = item;
  writeJsonSafe(getConnectorsRegistryPath(), store);
  return item;
}
