import fs from "fs";
import path from "path";
import { spawn } from "child_process";
import {
  appendActivityLog,
  getCompanyConfig,
  getGroupRoot,
  readJsonSafe,
  writeJsonSafe,
} from "./corp-service";
import {
  buildScopedAiContextForDepartment,
  ensureStructuredBusinessDataDirs,
  getBusinessDataOverview,
  getDepartmentDataSlugById,
} from "./business-data-service";

export type RuntimeExecutionMode = "AUTO" | "PASEO_FULL_TOOL" | "LOCAL_API_CLI";

export interface RuntimeBaseConfig {
  schema_version: string;
  execution_mode: RuntimeExecutionMode;
  description?: string;
  paseo: {
    enabled: boolean;
    host: string;
    preferred_provider: string;
    fallback_providers: string[];
    mode: string;
    wait_timeout: string;
  };
  chrome_devtools: {
    enabled: boolean;
    cli_command: string;
  };
  playwright: {
    enabled: boolean;
    headless: boolean;
    chrome_executable: string;
    user_data_dir: string;
  };
  ldplayer: {
    enabled: boolean;
    ldconsole_path: string;
    adb_path: string;
    default_index: number;
  };
  safety: {
    stop_on_captcha_or_2fa: boolean;
    max_runtime_seconds: number;
  };
}

export interface RuntimeExecutionJob {
  job_id: string;
  kind: "paseo_agent" | "playwright_open" | "devtools_open" | "ldplayer_action";
  title: string;
  department_id: string;
  task_id?: string;
  status: "QUEUED_FOR_WORKER" | "RUNNING" | "CANCEL_REQUESTED" | "PENDING_VERIFY" | "COMPLETED" | "FAILED" | "STOPPED";
  engine: string;
  paseo_agent_id?: string;
  provider?: string;
  worker_name?: string;
  params?: Record<string, any>;
  screenshot_explorer_path?: string;
  screenshot_raw_url?: string;
  output_summary?: string;
  cancel_receipt?: {
    confirmed: boolean;
    state: "CONFIRMED" | "FAILED" | "UNKNOWN";
    exit_code: number;
    error?: string;
    observed_at: string;
  };
  result?: any;
  created_at: string;
  updated_at: string;
}

interface RuntimeJobsStore {
  schema_version: string;
  updated_at: string;
  workers_seen: Record<string, { worker_name: string; last_seen: string }>;
  jobs: RuntimeExecutionJob[];
}

const DEFAULT_CONFIG: RuntimeBaseConfig = {
  schema_version: "1.0.0",
  execution_mode: "AUTO",
  paseo: {
    enabled: true,
    host: "",
    preferred_provider: "antigravity",
    fallback_providers: ["antigravity", "codex", "claude"],
    mode: "full-access",
    wait_timeout: "8m",
  },
  chrome_devtools: {
    enabled: true,
    cli_command: "chrome-devtools",
  },
  playwright: {
    enabled: true,
    headless: false,
    chrome_executable: "",
    user_data_dir: "",
  },
  ldplayer: {
    enabled: true,
    ldconsole_path: "",
    adb_path: "",
    default_index: 0,
  },
  safety: {
    stop_on_captcha_or_2fa: true,
    max_runtime_seconds: 300,
  },
};

function nowStr(): string {
  const vn = new Date(Date.now() + 7 * 60 * 60 * 1000);
  const p = (n: number) => String(n).padStart(2, "0");
  return `${vn.getUTCFullYear()}-${p(vn.getUTCMonth() + 1)}-${p(vn.getUTCDate())} ${p(vn.getUTCHours())}:${p(vn.getUTCMinutes())}:${p(vn.getUTCSeconds())}`;
}

function getRuntimeBaseDir(): string {
  const dir = path.join(getGroupRoot(), "00-TAI-NGUYEN-TAP-DOAN", "TOOLS", "runtime_base");
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

export function getUniversalDriverPath(): string {
  return path.join(getRuntimeBaseDir(), "universal_driver.py");
}

function getRuntimeConfigPath(): string {
  return path.join(getRuntimeBaseDir(), "runtime_config.json");
}

function getRuntimeJobsPath(): string {
  return path.join(getGroupRoot(), "00-BAO-CAO-CHU-TICH", "RUNTIME_EXECUTION_JOBS.json");
}

export function getRuntimeConfig(): RuntimeBaseConfig {
  const loaded = readJsonSafe<Partial<RuntimeBaseConfig>>(getRuntimeConfigPath(), {});
  return {
    ...DEFAULT_CONFIG,
    ...loaded,
    paseo: { ...DEFAULT_CONFIG.paseo, ...(loaded.paseo || {}) },
    chrome_devtools: { ...DEFAULT_CONFIG.chrome_devtools, ...(loaded.chrome_devtools || {}) },
    playwright: { ...DEFAULT_CONFIG.playwright, ...(loaded.playwright || {}) },
    ldplayer: { ...DEFAULT_CONFIG.ldplayer, ...(loaded.ldplayer || {}) },
    safety: { ...DEFAULT_CONFIG.safety, ...(loaded.safety || {}) },
  };
}

export function saveRuntimeConfig(patch: Partial<RuntimeBaseConfig>): RuntimeBaseConfig {
  const cur = getRuntimeConfig();
  const next: RuntimeBaseConfig = {
    ...cur,
    ...patch,
    paseo: { ...cur.paseo, ...(patch.paseo || {}) },
    chrome_devtools: { ...cur.chrome_devtools, ...(patch.chrome_devtools || {}) },
    playwright: { ...cur.playwright, ...(patch.playwright || {}) },
    ldplayer: { ...cur.ldplayer, ...(patch.ldplayer || {}) },
    safety: { ...cur.safety, ...(patch.safety || {}) },
  };
  writeJsonSafe(getRuntimeConfigPath(), next);
  return next;
}

export function loadRuntimeJobsStore(): RuntimeJobsStore {
  return readJsonSafe<RuntimeJobsStore>(getRuntimeJobsPath(), {
    schema_version: "1.0.0",
    updated_at: nowStr(),
    workers_seen: {},
    jobs: [],
  });
}

function saveRuntimeJobsStore(store: RuntimeJobsStore): void {
  store.updated_at = nowStr();
  if (store.jobs.length > 100) {
    store.jobs = store.jobs.slice(0, 100);
  }
  writeJsonSafe(getRuntimeJobsPath(), store);
}

function upsertRuntimeJob(job: RuntimeExecutionJob): RuntimeExecutionJob {
  const store = loadRuntimeJobsStore();
  const idx = store.jobs.findIndex((j) => j.job_id === job.job_id);
  if (idx === -1) store.jobs.unshift(job);
  else store.jobs[idx] = job;
  saveRuntimeJobsStore(store);
  return job;
}

function spawnCapture(
  cmd: string,
  args: string[],
  timeoutMs = 60000,
  cwd?: string
): Promise<{ code: number; stdout: string; stderr: string }> {
  return new Promise((resolve) => {
    const child = spawn(cmd, args, {
      cwd: cwd || getGroupRoot(),
      shell: process.platform === "win32",
      windowsHide: true,
    });
    let stdout = "";
    let stderr = "";
    let done = false;

    const timer = setTimeout(() => {
      if (!done) {
        done = true;
        try {
          child.kill("SIGKILL");
        } catch {}
        resolve({ code: 124, stdout: stdout.trim(), stderr: `${stderr}\n[TIMEOUT ${Math.round(timeoutMs / 1000)}s]`.trim() });
      }
    }, timeoutMs);

    child.stdout?.on("data", (d) => {
      stdout += d.toString("utf-8");
    });
    child.stderr?.on("data", (d) => {
      stderr += d.toString("utf-8");
    });
    child.on("error", (err) => {
      if (!done) {
        done = true;
        clearTimeout(timer);
        resolve({ code: 1, stdout: stdout.trim(), stderr: err.message });
      }
    });
    child.on("close", (code) => {
      if (!done) {
        done = true;
        clearTimeout(timer);
        resolve({ code: code ?? 1, stdout: stdout.trim(), stderr: stderr.trim() });
      }
    });
  });
}

async function runDriverJson(driverArgs: string[], timeoutMs = 60000): Promise<any> {
  const driver = getUniversalDriverPath();
  if (!fs.existsSync(driver)) {
    return { ok: false, error: `Không tìm thấy driver tại ${driver}` };
  }
  const pyCmd = process.platform === "win32" ? "python" : "python3";
  const res = await spawnCapture(pyCmd, [`"${driver}"`, ...driverArgs], timeoutMs, getGroupRoot());
  const text = res.stdout || "";
  const firstBrace = text.indexOf("{");
  if (firstBrace !== -1) {
    try {
      return JSON.parse(text.slice(firstBrace));
    } catch {}
  }
  return {
    ok: res.code === 0,
    stdout: res.stdout.slice(0, 2000),
    error: res.stderr || res.stdout || `Driver thoát với mã ${res.code}`,
  };
}

/**
 * Determine whether a task/chat instruction requires a Full-Tool Agent (Paseo / Chrome / Playwright / LDPlayer / Code).
 */
export function needsFullToolExecution(text: string): boolean {
  const low = (text || "").toLowerCase();
  // Strip local portal URLs (127.0.0.1 / localhost) so pasting an internal report link does NOT trigger an external browser/Paseo run!
  const cleaned = low.replace(/https?:\/\/(?:127\.0\.0\.1|localhost)(?::\d+)?[^\s)'"`<>]*/gi, " ");
  return /(chrome|devtool|playwright|trình duyệt|trinh duyet|mở web|mo web|mở trang|mo trang|chụp màn hình|chup man hinh|screenshot|ldplayer|giả lập|gia lap|adb|android|paseo|scrape|cào dữ liệu|cao du lieu|auto click|đăng nhập|dang nhap|ads manager|adsmanager|shopee seller|banhang\.shopee|seller-vn\.tiktok|pancake\.vn|https?:\/\/|mở app|mo app|chạy script|chay script|sửa code|sua code|github|clone repo|cài skill|cai skill)/i.test(
    cleaned
  );
}

/**
 * Live real health probe of Paseo Daemon, Chrome DevTools, Playwright + Chrome, ADB & LDPlayer.
 */
export async function probeRuntimeBase() {
  const probe = await runDriverJson(["probe"], 35000);
  const store = loadRuntimeJobsStore();
  return {
    ...probe,
    config: getRuntimeConfig(),
    jobs: store.jobs.slice(0, 40),
    workers_seen: Object.values(store.workers_seen || {}),
  };
}

/**
 * Launch a REAL Paseo Full-Tool Agent (identical powers to running inside Paseo:
 * Chrome DevTools MCP, Meta Ads MCP, Playwright, Shell, Skills, ADB/LDPlayer!).
 */
export async function launchPaseoFullToolAgent(params: {
  title: string;
  prompt: string;
  department_id?: string;
  task_id?: string;
  provider?: string;
  model?: string;
  cwd?: string;
  strict_provider?: boolean;
  mode?: string;
  image_relative_paths?: string[];
  wait_for_completion?: boolean;
}): Promise<{
  ok: boolean;
  job?: RuntimeExecutionJob;
  paseo_agent_id?: string;
  provider_used?: string;
  output_text?: string;
  error?: string;
}> {
  const cfg = getRuntimeConfig();
  if (!cfg.paseo.enabled) {
    return { ok: false, error: "Paseo Full-Tool đang bị tắt trong runtime_config.json." };
  }

  const root = getGroupRoot();
  const deptId = params.department_id || "orch-ceo";
  const deptSlug = getDepartmentDataSlugById(deptId);
  const scoped = buildScopedAiContextForDepartment(deptId, params.prompt, params.image_relative_paths || []);
  const driverPath = getUniversalDriverPath();

  const fullPrompt = [
    params.prompt,
    "",
    `--- HƯỚNG DẪN CÔNG CỤ FULL-TOOL (CHẠY NGẦM TỪ WEB PORTAL QUA PASEO) ---`,
    `- Thư mục làm việc DUY NHẤT (TUYỆT ĐỐI chỉ đọc/ghi trong thư mục này, KHÔNG chạm thư mục dự án khác): ${root}`,
    `- Kho dữ liệu đầu vào đúng phạm vi phòng (tiết kiệm token): ${scoped.allowed_folders.join(", ")}`,
    `- Bắt buộc lưu thành phẩm/ảnh chụp màn hình/báo cáo vào: ${path.join(root, "BUSINESS DATA", "OUT", deptSlug)}`,
    `- Công cụ điều khiển trình duyệt & giả lập sẵn có trên máy:`,
    `  1. Playwright ĐÃ ĐĂNG NHẬP SẴN (đọc Cookie/Session Vault cho Facebook, Shopee, TikTok, Pancake, Viettel Post):`,
    `     \`node "${path.join(root, "00-TAI-NGUYEN-TAP-DOAN", "TOOLS", "playwright_auth_runner.mjs")}" --platform facebook --url "<URL>" --out-screenshot "${path.join(root, "BUSINESS DATA", "OUT", deptSlug, "capture.png")}"\``,
    `  2. Chrome DevTools MCP / CLI: \`chrome-devtools list_pages\`, \`new_page\`, \`take_snapshot\`, \`take_screenshot\`, \`click\`, \`fill\``,
    `  3. Playwright Chrome mặc định: \`python "${driverPath}" playwright --url "<URL>" --out-screenshot "BUSINESS DATA/OUT/${deptSlug}/capture.png"\``,
    `  4. LDPlayer / Android ADB: \`python "${driverPath}" ldplayer list|launch|open-app|screenshot\``,
    `- AN TOÀN ĐĂNG NHẬP: Tự dùng phiên Cookie/Session hoặc User+Pass trong Kho Tài Khoản AI (BROWSER_SESSIONS). Nếu gặp CAPTCHA / xác minh người thật / 2FA Checkpoint thì DỪNG LẠI, chụp ảnh màn hình và báo Chủ tịch xác minh/nạp lại Cookie (TUYỆT ĐỐI không bypass CAPTCHA).`,
    scoped.context_text ? `\n--- NGỮ CẢNH PHÂN VÙNG TIẾT KIỆM TOKEN (${scoped.estimated_tokens_used}/${scoped.token_budget} tok) ---\n${scoped.context_text.slice(0, 2600)}` : "",
  ]
    .filter(Boolean)
    .join("\n");

  const effectiveCwd = params.cwd && fs.existsSync(params.cwd) ? path.resolve(params.cwd) : root;
  const providersToTry = params.strict_provider && params.provider
    ? [params.provider]
    : Array.from(
        new Set([
          params.provider || cfg.paseo.preferred_provider || "antigravity",
          ...(cfg.paseo.fallback_providers || ["antigravity", "codex", "claude"]),
        ])
      ).filter(Boolean);

  const imageAbsPaths = (params.image_relative_paths || [])
    .map((rel) => path.resolve(root, rel.replace(/\\/g, "/").replace(/^\/+/, "")))
    .filter((abs) => abs.startsWith(path.resolve(root) + path.sep) && fs.existsSync(abs))
    .slice(0, 4);

  const host = (process.env.PASEO_HOST || cfg.paseo.host || "").trim();
  const modeForProvider = (prov: string): string => {
    if (params.mode) return params.mode;
    if (prov.startsWith("antigravity")) return "full-access";
    if (prov.startsWith("codex")) return "full-access";
    if (prov.startsWith("claude")) return "bypass";
    return cfg.paseo.mode || "full-access";
  };

  // Write prompt to a temporary file inside scratch? No — pass cleanly via spawn without shell escaping bugs!
  // On Windows, invoking `paseo.cmd` directly via spawn with shell:false on `cmd.exe /c` avoids prompt escaping issues,
  // OR even cleaner: write prompt file and invoke node/powershell reader so multi-line UTF-8 Vietnamese never breaks!
  const jobId = `JOB-PASEO-${Date.now().toString(36).toUpperCase()}`;
  const promptTmpDir = path.join(root, "00-BAO-CAO-CHU-TICH", "RUNTIME_PROMPTS");
  fs.mkdirSync(promptTmpDir, { recursive: true });
  const promptFile = path.join(promptTmpDir, `${jobId}.txt`);
  fs.writeFileSync(promptFile, fullPrompt, "utf-8");

  const errors: string[] = [];
  for (const prov of providersToTry) {
    const mode = modeForProvider(prov);
    // Use a tiny python launcher so multi-line Vietnamese prompt + --image + --json are passed as exact argv (zero cmd.exe escaping corruption!)
    const pyScript = `
import json, shutil, subprocess, sys
prompt = open(sys.argv[1], "r", encoding="utf-8").read()
paseo_exe = shutil.which("paseo.cmd") or shutil.which("paseo.exe") or shutil.which("paseo")
if not paseo_exe:
    print(json.dumps({"ok": False, "error": "paseo CLI not found"}))
    sys.exit(1)
cmd = [paseo_exe, "run", "--provider", sys.argv[2], "--mode", sys.argv[3], "--cwd", sys.argv[4], "--title", sys.argv[5], "--json"]
if sys.argv[6] == "1":
    cmd.append("--background")
else:
    cmd += ["--wait-timeout", sys.argv[7]]
if sys.argv[8]:
    cmd += ["--host", sys.argv[8]]
if len(sys.argv) > 10 and sys.argv[10]:
    cmd += ["--model", sys.argv[10]]
imgs = json.loads(sys.argv[9])
for im in imgs:
    cmd += ["--image", im]
cmd.append(prompt)
proc = subprocess.run(cmd, capture_output=True, text=True, encoding="utf-8", errors="replace", timeout=300)
print(json.dumps({"rc": proc.returncode, "stdout": proc.stdout, "stderr": proc.stderr}, ensure_ascii=False))
`;
    const pyCmd = process.platform === "win32" ? "python" : "python3";
    const bgFlag = params.wait_for_completion ? "0" : "1";
    const timeoutMs = params.wait_for_completion ? 240000 : 30000;

    const child = await new Promise<{ code: number; stdout: string; stderr: string }>((resolve) => {
      const p = spawn(
        pyCmd,
        [
          "-c",
          pyScript,
          promptFile,
          prov,
          mode,
          effectiveCwd,
          params.title.slice(0, 90),
          bgFlag,
          cfg.paseo.wait_timeout || "5m",
          host,
          JSON.stringify(imageAbsPaths),
          params.model || "",
        ],
        { cwd: effectiveCwd, shell: false, windowsHide: true }
      );
      let out = "";
      let err = "";
      let finished = false;
      const t = setTimeout(() => {
        if (!finished) {
          finished = true;
          try {
            p.kill("SIGKILL");
          } catch {}
          resolve({ code: 124, stdout: out, stderr: "Paseo spawn timeout" });
        }
      }, timeoutMs);
      p.stdout?.on("data", (d) => (out += d.toString("utf-8")));
      p.stderr?.on("data", (d) => (err += d.toString("utf-8")));
      p.on("error", (e) => {
        if (!finished) {
          finished = true;
          clearTimeout(t);
          resolve({ code: 1, stdout: out, stderr: e.message });
        }
      });
      p.on("close", (code) => {
        if (!finished) {
          finished = true;
          clearTimeout(t);
          resolve({ code: code ?? 1, stdout: out.trim(), stderr: err.trim() });
        }
      });
    });

    try {
      const wrapper = JSON.parse(child.stdout || "{}");
      if (wrapper.rc === 0) {
        let parsedOut: any = {};
        try {
          parsedOut = JSON.parse(wrapper.stdout || "{}");
        } catch {
          parsedOut = { raw: wrapper.stdout };
        }
        const agentId =
          parsedOut.agentId ||
          parsedOut.id ||
          parsedOut.agent?.id ||
          (String(wrapper.stdout || "").match(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i)?.[0] || "");

        // RT-01: NEVER mark COMPLETED solely from wait_for_completion + exit 0 without verifying output/acceptance!
        const verifiedDone = Boolean(
          params.wait_for_completion &&
            parsedOut &&
            typeof parsedOut === "object" &&
            String(parsedOut.status || "").toLowerCase() === "completed" &&
            !parsedOut.error
        );
        const job: RuntimeExecutionJob = {
          job_id: jobId,
          kind: "paseo_agent",
          title: params.title,
          department_id: deptId,
          task_id: params.task_id,
          status: verifiedDone ? "PENDING_VERIFY" : "RUNNING",
          engine: `paseo/${prov} (${mode})`,
          paseo_agent_id: agentId,
          provider: prov,
          output_summary: agentId
            ? `Đã khởi chạy Paseo Full-Tool Agent (${agentId.slice(0, 8)}) bằng ${prov} — ${verifiedDone ? "phiên kỹ thuật đã trả về, chờ nghiệm thu artifact" : "đang chạy nền"}.`
            : `Đã kích hoạt Paseo Agent bằng ${prov} (chờ đối soát session ID).`,
          result: parsedOut,
          created_at: nowStr(),
          updated_at: nowStr(),
        };
        upsertRuntimeJob(job);

        await appendActivityLog({
          agent_id: agentId || jobId,
          employee_code: "PASEO-FT",
          display_name: `Paseo Full-Tool (${prov})`,
          department_id: deptId,
          department_name: deptId,
          previous_status: "WORKING",
          new_status: "WORKING",
          action_note: `[${jobId}] Khởi chạy Paseo Full-Tool Agent (${agentId ? agentId.slice(0, 8) : "live"}): ${params.title}`,
          actor: "Web Portal ➔ Paseo Runtime Base",
        });

        try {
          fs.unlinkSync(promptFile);
        } catch {}

        return {
          ok: true,
          job,
          paseo_agent_id: agentId,
          provider_used: `paseo/${prov}`,
          output_text: typeof parsedOut.output === "string" ? parsedOut.output : wrapper.stdout,
        };
      }
      errors.push(`${prov}: ${(wrapper.stderr || wrapper.stdout || "exit non-zero").slice(0, 180)}`);
    } catch {
      errors.push(`${prov}: ${(child.stderr || child.stdout || "parse error").slice(0, 180)}`);
    }
  }

  try {
    fs.unlinkSync(promptFile);
  } catch {}
  return { ok: false, error: `Không khởi chạy được Paseo Full-Tool Agent (${errors.join(" | ")})` };
}

export async function getPaseoAgentLogs(agentId: string): Promise<{ ok: boolean; logs: string; status?: any; error?: string }> {
  const cfg = getRuntimeConfig();
  const host = (process.env.PASEO_HOST || cfg.paseo.host || "").trim();
  const hostArgs = host ? ["--host", host] : [];
  const [inspectRes, logsRes] = await Promise.all([
    spawnCapture("paseo", ["agent", "inspect", agentId, "--json", ...hostArgs], 15000),
    spawnCapture("paseo", ["agent", "logs", agentId, ...hostArgs], 15000),
  ]);
  let statusObj: any = null;
  try {
    statusObj = JSON.parse(inspectRes.stdout);
  } catch {}
  return {
    ok: logsRes.code === 0 || inspectRes.code === 0,
    logs: (logsRes.stdout || logsRes.stderr || "(Chưa có log mới)").slice(-8000),
    status: statusObj,
    error: logsRes.code !== 0 && inspectRes.code !== 0 ? logsRes.stderr || inspectRes.stderr : "",
  };
}

export async function sendPaseoFollowUp(agentId: string, prompt: string): Promise<{ ok: boolean; output: string; error?: string }> {
  const cfg = getRuntimeConfig();
  const host = (process.env.PASEO_HOST || cfg.paseo.host || "").trim();
  const hostArgs = host ? ["--host", host] : [];
  const pyCmd = process.platform === "win32" ? "python" : "python3";
  const script = `
import json, shutil, subprocess, sys
p = shutil.which("paseo.cmd") or shutil.which("paseo.exe") or shutil.which("paseo")
cmd = [p, "send", sys.argv[1], sys.argv[2]] + json.loads(sys.argv[3])
r = subprocess.run(cmd, capture_output=True, text=True, encoding="utf-8", errors="replace", timeout=30)
print(json.dumps({"rc": r.returncode, "out": r.stdout, "err": r.stderr}))
`;
  const res = await new Promise<{ code: number; stdout: string; stderr: string }>((resolve) => {
    const c = spawn(pyCmd, ["-c", script, agentId, prompt, JSON.stringify(hostArgs)], { shell: false, windowsHide: true });
    let o = "", e = "";
    c.stdout?.on("data", (d) => (o += d.toString("utf-8")));
    c.stderr?.on("data", (d) => (e += d.toString("utf-8")));
    c.on("close", (code) => resolve({ code: code ?? 1, stdout: o, stderr: e }));
  });
  try {
    const j = JSON.parse(res.stdout);
    return { ok: j.rc === 0, output: j.out || "Đã gửi lệnh tiếp cho Paseo Agent.", error: j.rc !== 0 ? j.err : "" };
  } catch {
    return { ok: false, output: "", error: res.stderr || "Lỗi gửi lệnh Paseo" };
  }
}

export async function stopPaseoAgent(agentId: string): Promise<{
  ok: boolean;
  receipt: {
    confirmed: boolean;
    state: "CONFIRMED" | "FAILED" | "UNKNOWN";
    exit_code: number;
    error?: string;
    observed_at: string;
  };
  error?: string;
}> {
  const cfg = getRuntimeConfig();
  const host = (process.env.PASEO_HOST || cfg.paseo.host || "").trim();
  const hostArgs = host ? ["--host", host] : [];
  const requestedAt = nowStr();

  // RT-01 / ERR-015: Record CANCEL_REQUESTED first, NEVER mark STOPPED before verifying backend result!
  const preStore = loadRuntimeJobsStore();
  for (const j of preStore.jobs) {
    if (j.paseo_agent_id === agentId || j.paseo_agent_id?.startsWith(agentId)) {
      if (j.status === "RUNNING" || j.status === "QUEUED_FOR_WORKER") {
        j.status = "CANCEL_REQUESTED";
        j.updated_at = requestedAt;
      }
    }
  }
  saveRuntimeJobsStore(preStore);

  const res = await spawnCapture("paseo", ["stop", agentId, ...hostArgs], 15000);
  const observedAt = nowStr();
  const isTimeout = res.code === 124 || /\[TIMEOUT/i.test(res.stderr || "");
  const confirmed = res.code === 0;
  const receipt: {
    confirmed: boolean;
    state: "CONFIRMED" | "FAILED" | "UNKNOWN";
    exit_code: number;
    error?: string;
    observed_at: string;
  } = {
    confirmed,
    state: confirmed ? "CONFIRMED" : isTimeout ? "UNKNOWN" : "FAILED",
    exit_code: res.code,
    error: confirmed ? undefined : (res.stderr || res.stdout || `paseo stop exit ${res.code}`).slice(0, 300),
    observed_at: observedAt,
  };

  const store = loadRuntimeJobsStore();
  for (const j of store.jobs) {
    if (j.paseo_agent_id === agentId || j.paseo_agent_id?.startsWith(agentId)) {
      j.cancel_receipt = receipt;
      j.updated_at = observedAt;
      if (confirmed) {
        j.status = "STOPPED";
        j.output_summary = `Đã xác nhận dừng phiên Paseo (${agentId.slice(0, 8)}) lúc ${observedAt}.`;
      } else {
        // Keep CANCEL_REQUESTED (NOT STOPPED!) so operator/UI sees honest unconfirmed stop state!
        j.status = "CANCEL_REQUESTED";
        j.output_summary = `Yêu cầu dừng chưa được xác nhận (${receipt.state}): ${receipt.error || "cần đối soát lại"}.`;
      }
    }
  }
  saveRuntimeJobsStore(store);
  return { ok: confirmed, receipt, error: receipt.error };
}

/**
 * Direct Playwright Chrome Execution -> Captures screenshot & text straight into BUSINESS DATA/OUT/<scope>/
 */
export async function runPlaywrightChromeCapture(params: {
  url: string;
  department_id?: string;
  headless?: boolean;
  wait_ms?: number;
}): Promise<{ ok: boolean; job: RuntimeExecutionJob; result: any; error?: string }> {
  ensureStructuredBusinessDataDirs();
  const root = getGroupRoot();
  const deptId = params.department_id || "chu-tich";
  const scopeSlug = getDepartmentDataSlugById(deptId);
  const stamp = Date.now().toString(36);
  const pngName = `PlaywrightCapture_${stamp}.png`;
  const mdName = `PlaywrightCapture_${stamp}.md`;
  const explorerPng = `OUT/${scopeSlug}/${pngName}`;
  const absPng = path.join(root, "BUSINESS DATA", "OUT", scopeSlug, pngName);
  const absMd = path.join(root, "BUSINESS DATA", "OUT", scopeSlug, mdName);

  const args = [
    "playwright",
    "--url",
    `"${params.url}"`,
    "--out-screenshot",
    `"${absPng}"`,
    "--out-text",
    `"${absMd}"`,
    "--wait-ms",
    String(params.wait_ms || 1800),
  ];
  if (params.headless) args.push("--headless");

  const result = await runDriverJson(args, 70000);
  const hasPng = fs.existsSync(absPng);
  const job: RuntimeExecutionJob = {
    job_id: `JOB-PW-${stamp.toUpperCase()}`,
    kind: "playwright_open",
    title: `Playwright Chrome: ${params.url}`,
    department_id: deptId,
    status: result.ok ? "COMPLETED" : "FAILED",
    engine: "playwright-chrome",
    params: { url: params.url, headless: Boolean(params.headless) },
    screenshot_explorer_path: hasPng ? explorerPng : undefined,
    screenshot_raw_url: hasPng ? `/api/business-data/raw?path=${encodeURIComponent(explorerPng)}` : undefined,
    output_summary: result.ok
      ? `Đã mở ${result.title || params.url} bằng Playwright Chrome (${result.headless ? "Headless" : "Cửa sổ thật"})${result.captcha_detected ? " — DỪNG AN TOÀN DO CAPTCHA" : ""}.`
      : result.error || "Lỗi chạy Playwright",
    result,
    created_at: nowStr(),
    updated_at: nowStr(),
  };
  upsertRuntimeJob(job);
  try {
    getBusinessDataOverview();
  } catch {}
  return { ok: Boolean(result.ok), job, result, error: result.ok ? undefined : result.error };
}

/**
 * Direct Chrome DevTools CLI Execution (list pages / open URL + screenshot into BUSINESS DATA/OUT/<scope>/)
 */
export async function runChromeDevToolsAction(params: {
  action: "list-pages" | "open" | "snapshot";
  url?: string;
  page?: string;
  department_id?: string;
}): Promise<{ ok: boolean; job: RuntimeExecutionJob; result: any; error?: string }> {
  ensureStructuredBusinessDataDirs();
  const root = getGroupRoot();
  const deptId = params.department_id || "chu-tich";
  const scopeSlug = getDepartmentDataSlugById(deptId);
  const stamp = Date.now().toString(36);
  const pngName = `DevToolsCapture_${stamp}.png`;
  const explorerPng = `OUT/${scopeSlug}/${pngName}`;
  const absPng = path.join(root, "BUSINESS DATA", "OUT", scopeSlug, pngName);

  const args = ["devtools", params.action];
  if (params.url) args.push("--url", `"${params.url}"`);
  if (params.page) args.push("--page", String(params.page));
  if (params.action === "open") args.push("--out-screenshot", `"${absPng}"`);

  const result = await runDriverJson(args, 45000);
  const hasPng = fs.existsSync(absPng);
  const job: RuntimeExecutionJob = {
    job_id: `JOB-CDT-${stamp.toUpperCase()}`,
    kind: "devtools_open",
    title: `Chrome DevTools (${params.action}): ${params.url || params.page || "list"}`,
    department_id: deptId,
    status: result.ok ? "COMPLETED" : "FAILED",
    engine: "chrome-devtools-cli",
    params,
    screenshot_explorer_path: hasPng ? explorerPng : undefined,
    screenshot_raw_url: hasPng ? `/api/business-data/raw?path=${encodeURIComponent(explorerPng)}` : undefined,
    output_summary: result.ok
      ? `Chrome DevTools '${params.action}' hoàn thành${hasPng ? ` · Ảnh: ${explorerPng}` : ""}.`
      : result.error || "Lỗi Chrome DevTools",
    result,
    created_at: nowStr(),
    updated_at: nowStr(),
  };
  upsertRuntimeJob(job);
  if (hasPng) {
    try {
      getBusinessDataOverview();
    } catch {}
  }
  return { ok: Boolean(result.ok), job, result, error: result.ok ? undefined : result.error };
}

/**
 * Direct LDPlayer / Android ADB Action
 */
export async function runLdPlayerAction(params: {
  action: "list" | "launch" | "quit" | "screenshot" | "open-app" | "tap";
  index?: number;
  serial?: string;
  packageName?: string;
  x?: number;
  y?: number;
  department_id?: string;
}): Promise<{ ok: boolean; job: RuntimeExecutionJob; result: any; error?: string }> {
  ensureStructuredBusinessDataDirs();
  const root = getGroupRoot();
  const deptId = params.department_id || "chu-tich";
  const scopeSlug = getDepartmentDataSlugById(deptId);
  const stamp = Date.now().toString(36);
  const pngName = `AndroidScreen_${stamp}.png`;
  const explorerPng = `OUT/${scopeSlug}/${pngName}`;
  const absPng = path.join(root, "BUSINESS DATA", "OUT", scopeSlug, pngName);

  const args = ["ldplayer", params.action];
  if (params.index !== undefined) args.push("--index", String(params.index));
  if (params.serial) args.push("--serial", `"${params.serial}"`);
  if (params.packageName) args.push("--package", `"${params.packageName}"`);
  if (params.action === "screenshot") args.push("--out-screenshot", `"${absPng}"`);
  if (params.action === "tap") {
    args.push("--x", String(params.x || 0), "--y", String(params.y || 0));
  }

  const result = await runDriverJson(args, 35000);
  const hasPng = fs.existsSync(absPng);
  const job: RuntimeExecutionJob = {
    job_id: `JOB-LD-${stamp.toUpperCase()}`,
    kind: "ldplayer_action",
    title: `LDPlayer/ADB (${params.action})${params.packageName ? `: ${params.packageName}` : ""}`,
    department_id: deptId,
    status: result.ok ? "COMPLETED" : "FAILED",
    engine: "ldplayer-adb",
    params,
    screenshot_explorer_path: hasPng ? explorerPng : undefined,
    screenshot_raw_url: hasPng ? `/api/business-data/raw?path=${encodeURIComponent(explorerPng)}` : undefined,
    output_summary: result.ok
      ? `LDPlayer/ADB '${params.action}' thành công.`
      : result.error || "LDPlayer/ADB chưa sẵn sàng",
    result,
    created_at: nowStr(),
    updated_at: nowStr(),
  };
  upsertRuntimeJob(job);
  return { ok: Boolean(result.ok), job, result, error: result.ok ? undefined : result.error };
}

/**
 * Cloud-to-Local Windows Worker Queue Methods
 */
export function enqueueCloudWorkerJob(params: {
  kind: RuntimeExecutionJob["kind"];
  title: string;
  department_id?: string;
  job_params?: Record<string, any>;
}): RuntimeExecutionJob {
  const job: RuntimeExecutionJob = {
    job_id: `JOB-CLD-${Date.now().toString(36).toUpperCase()}`,
    kind: params.kind,
    title: params.title,
    department_id: params.department_id || "chu-tich",
    status: "QUEUED_FOR_WORKER",
    engine: "cloud-to-local-worker",
    params: params.job_params || {},
    output_summary: "Đang chờ máy Windows Worker Node (cloud_local_worker.py) nhận việc...",
    created_at: nowStr(),
    updated_at: nowStr(),
  };
  return upsertRuntimeJob(job);
}

export function claimNextWorkerJob(workerName: string): RuntimeExecutionJob | null {
  const store = loadRuntimeJobsStore();
  store.workers_seen[workerName] = { worker_name: workerName, last_seen: nowStr() };
  const idx = store.jobs.findIndex((j) => j.status === "QUEUED_FOR_WORKER");
  if (idx === -1) {
    saveRuntimeJobsStore(store);
    return null;
  }
  store.jobs[idx].status = "RUNNING";
  store.jobs[idx].worker_name = workerName;
  store.jobs[idx].updated_at = nowStr();
  saveRuntimeJobsStore(store);
  return store.jobs[idx];
}

export function completeWorkerJob(jobId: string, workerName: string, ok: boolean, result: any): RuntimeExecutionJob | null {
  const store = loadRuntimeJobsStore();
  store.workers_seen[workerName] = { worker_name: workerName, last_seen: nowStr() };
  const idx = store.jobs.findIndex((j) => j.job_id === jobId);
  if (idx === -1) return null;
  store.jobs[idx].status = ok ? "COMPLETED" : "FAILED";
  store.jobs[idx].worker_name = workerName;
  store.jobs[idx].result = result;
  store.jobs[idx].output_summary = ok
    ? `Worker ${workerName} đã thực thi thành công.`
    : result?.error || `Worker ${workerName} báo lỗi.`;
  store.jobs[idx].updated_at = nowStr();
  saveRuntimeJobsStore(store);
  return store.jobs[idx];
}

export function getCompanyRootInfoForWorker() {
  const cfg = getCompanyConfig();
  return {
    company_name: cfg.company_name,
    portal_url: cfg.portal_url,
    worker_script: "00-TAI-NGUYEN-TAP-DOAN/TOOLS/runtime_base/cloud_local_worker.py",
  };
}
