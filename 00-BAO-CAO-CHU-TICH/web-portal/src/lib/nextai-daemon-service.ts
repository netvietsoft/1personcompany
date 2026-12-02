import fs from "fs";
import os from "os";
import path from "path";
import { spawn } from "child_process";
import { getGroupRoot, readJsonSafe } from "./corp-service";
import { findCliBinary } from "./local-cli-discovery";

export const NEXTAI_DAEMON_PORT = Number(process.env.NEXTAI_DAEMON_PORT || 4789);
export const NEXTAI_DAEMON_URL = `http://127.0.0.1:${NEXTAI_DAEMON_PORT}`;

export interface DaemonSessionInfo {
  session_key: string;
  scope: string;
  cli_tool: string;
  model: string;
  state: "WARM_IDLE" | "BUSY" | "HIBERNATED" | "EXITED" | string;
  native_session_id: string;
  turns_count: number;
  warm_hits: number;
  cache_read_tokens_total: number;
  pid: number | null;
  last_active_at: string;
  hibernated_at: string;
}

export interface DurableDaemonJob {
  job_id: string;
  scope: string;
  kind: string;
  session_key: string;
  cli_tool: string;
  model: string;
  effort: string;
  status: "QUEUED" | "RUNNING" | "COMPLETED" | "FAILED" | "CANCELLED";
  activity_state: string;
  engine: string;
  native_session_id?: string;
  warm_hit?: boolean;
  resumed?: boolean;
  usage?: Record<string, any> | null;
  result_text?: string;
  error?: string;
  created_at: string;
  started_at?: string;
  started_ms?: number;
  updated_at?: string;
  finished_at?: string;
  elapsed_ms?: number;
  meta?: Record<string, any>;
}

export interface NextAiDaemonHealth {
  online: boolean;
  architecture: string;
  pid: number | null;
  port: number;
  url: string;
  uptime_sec: number;
  active_jobs_count: number;
  queued_jobs_count: number;
  warm_sessions_count: number;
  hibernated_sessions_count: number;
  total_executed: number;
  total_warm_hits: number;
  total_cache_read_tokens: number;
  hibernate_idle_sec: number;
  started_at: string;
  script_path: string;
  active_jobs: Array<Record<string, any>>;
  sessions: DaemonSessionInfo[];
  detail: string;
}

function getDaemonScriptPath(): string {
  const candidates = [
    path.join(process.cwd(), "scripts", "nextai-daemon.mjs"),
    path.join(getGroupRoot(), "00-BAO-CAO-CHU-TICH", "web-portal", "scripts", "nextai-daemon.mjs"),
  ];
  return candidates.find((p) => fs.existsSync(p)) || candidates[0];
}

export function readDurableDaemonJob(jobId: string): {
  job: DurableDaemonJob | null;
  daemonAlive: boolean;
} {
  if (!jobId) return { job: null, daemonAlive: false };
  const root = getGroupRoot();
  const statePath = path.join(root, "00-BAO-CAO-CHU-TICH", "NEXTAI_DAEMON_STATE.json");
  const jobsPath = path.join(root, "00-BAO-CAO-CHU-TICH", "NEXTAI_DAEMON_JOBS.json");
  const state = readJsonSafe<any>(statePath, null);
  const hbMs = Number(state?.heartbeat_ms || 0);
  const daemonAlive = Boolean(state?.status === "ONLINE" && hbMs > 0 && Date.now() - hbMs < 55_000);
  const store = readJsonSafe<{ jobs?: DurableDaemonJob[] }>(jobsPath, { jobs: [] });
  const job = (store.jobs || []).find((j) => j.job_id === jobId) || null;
  return { job, daemonAlive };
}

export async function probeNextAiDaemon(): Promise<NextAiDaemonHealth> {
  const scriptPath = getDaemonScriptPath();
  try {
    const res = await fetch(`${NEXTAI_DAEMON_URL}/health`, {
      cache: "no-store",
      signal: AbortSignal.timeout(1500),
    });
    if (res.ok) {
      const data: any = await res.json();
      const warmCnt = Number(data.warm_sessions_count || 0);
      const hibCnt = Number(data.hibernated_sessions_count || 0);
      const activeCnt = Array.isArray(data.active_jobs) ? data.active_jobs.length : Number(data.active_jobs_count || 0);
      const queuedCnt = Number(data.queued_jobs_count || 0);
      const totalExec = Number(data.total_executed || 0);
      const warmHits = Number(data.total_warm_hits || 0);
      const cacheTokens = Number(data.total_cache_read_tokens || 0);
      return {
        online: true,
        architecture: String(data.architecture || "durable-session-host-v2"),
        pid: Number(data.pid || 0) || null,
        port: Number(data.port || NEXTAI_DAEMON_PORT),
        url: NEXTAI_DAEMON_URL,
        uptime_sec: Number(data.uptime_sec || 0),
        active_jobs_count: activeCnt,
        queued_jobs_count: queuedCnt,
        warm_sessions_count: warmCnt,
        hibernated_sessions_count: hibCnt,
        total_executed: totalExec,
        total_warm_hits: warmHits,
        total_cache_read_tokens: cacheTokens,
        hibernate_idle_sec: Number(data.hibernate_idle_sec || 300),
        started_at: String(data.started_at || ""),
        script_path: scriptPath,
        active_jobs: Array.isArray(data.active_jobs) ? data.active_jobs : [],
        sessions: Array.isArray(data.sessions) ? data.sessions : [],
        detail: `NextAI Durable Daemon v2 ONLINE tại ${NEXTAI_DAEMON_URL} (PID ${data.pid} · ${warmCnt} phiên ấm · ${hibCnt} ngủ đông · ${activeCnt} đang chạy / ${queuedCnt} chờ · ${warmHits} warm-hit · ${cacheTokens.toLocaleString("vi-VN")} cache tokens).`,
      };
    }
  } catch {}

  const statePath = path.join(getGroupRoot(), "00-BAO-CAO-CHU-TICH", "NEXTAI_DAEMON_STATE.json");
  const lastState = readJsonSafe<any>(statePath, null);
  const sessionsStore = readJsonSafe<{ sessions?: DaemonSessionInfo[] }>(
    path.join(getGroupRoot(), "00-BAO-CAO-CHU-TICH", "NEXTAI_DAEMON_SESSIONS.json"),
    { sessions: [] }
  );
  return {
    online: false,
    architecture: "durable-session-host-v2",
    pid: null,
    port: NEXTAI_DAEMON_PORT,
    url: NEXTAI_DAEMON_URL,
    uptime_sec: 0,
    active_jobs_count: 0,
    queued_jobs_count: 0,
    warm_sessions_count: 0,
    hibernated_sessions_count: (sessionsStore.sessions || []).filter((s) => s.native_session_id).length,
    total_executed: Number(lastState?.total_executed || 0),
    total_warm_hits: Number(lastState?.total_warm_hits || 0),
    total_cache_read_tokens: Number(lastState?.total_cache_read_tokens || 0),
    hibernate_idle_sec: 300,
    started_at: "",
    script_path: scriptPath,
    active_jobs: [],
    sessions: sessionsStore.sessions || [],
    detail: `NextAI Durable Daemon (cổng ${NEXTAI_DAEMON_PORT}) đang tắt — tự động bật khi có phiên chat/tác vụ mới hoặc bấm "Bật NextAI Daemon".`,
  };
}

export async function hibernateDaemonSessions(sessionKey = ""): Promise<{ ok: boolean; hibernated: number; message: string }> {
  try {
    const res = await fetch(`${NEXTAI_DAEMON_URL}/sessions/hibernate`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ session_key: sessionKey }),
      signal: AbortSignal.timeout(3000),
    });
    if (res.ok) {
      const d: any = await res.json();
      return { ok: true, hibernated: Number(d.hibernated || 0), message: d.message || "Đã đưa các phiên rảnh vào ngủ đông." };
    }
  } catch {}
  return { ok: false, hibernated: 0, message: "NextAI Daemon hiện đang tắt." };
}

export async function resetDaemonSession(scope: string): Promise<void> {
  try {
    await fetch(`${NEXTAI_DAEMON_URL}/sessions/reset`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ scope, session_key: `chat:${scope}` }),
      signal: AbortSignal.timeout(2000),
    });
  } catch {}
}

let daemonAutoBootPromise: Promise<boolean> | null = null;
export async function ensureNextAiDaemonOnline(): Promise<boolean> {
  const h = await probeNextAiDaemon();
  if (h.online) return true;
  if (!daemonAutoBootPromise) {
    daemonAutoBootPromise = startNextAiDaemon()
      .then((r) => Boolean(r.ok && r.health.online))
      .catch(() => false)
      .finally(() => {
        setTimeout(() => {
          daemonAutoBootPromise = null;
        }, 5000);
      });
  }
  return daemonAutoBootPromise;
}

export async function startNextAiDaemon(): Promise<{ ok: boolean; message: string; health: NextAiDaemonHealth }> {
  const current = await probeNextAiDaemon();
  if (current.online) {
    return {
      ok: true,
      message: `NextAI Local Daemon đã đang ONLINE (PID ${current.pid}, cổng ${current.port}).`,
      health: current,
    };
  }

  const scriptPath = getDaemonScriptPath();
  if (!fs.existsSync(scriptPath)) {
    return {
      ok: false,
      message: `Không tìm thấy tệp daemon tại ${scriptPath}`,
      health: current,
    };
  }

  try {
    const child = spawn(process.execPath, [scriptPath], {
      cwd: path.dirname(path.dirname(scriptPath)),
      env: {
        ...process.env,
        NEXTAI_DAEMON_PORT: String(NEXTAI_DAEMON_PORT),
        NEXTAI_GROUP_ROOT: getGroupRoot(),
      },
      detached: true,
      stdio: "ignore",
      windowsHide: true,
    });
    child.unref();

    // Poll briefly up to 3s for HTTP health confirmation
    for (let i = 0; i < 10; i++) {
      await new Promise((r) => setTimeout(r, 300));
      const h = await probeNextAiDaemon();
      if (h.online) {
        return {
          ok: true,
          message: `Đã khởi chạy NextAI Local Daemon độc lập thành công (PID ${h.pid}, cổng ${h.port}).`,
          health: h,
        };
      }
    }

    const hAfter = await probeNextAiDaemon();
    return {
      ok: hAfter.online,
      message: hAfter.online
        ? `NextAI Local Daemon đã ONLINE (PID ${hAfter.pid}).`
        : "Đã gửi lệnh bật NextAI Local Daemon — bấm 'Kiểm tra lại' sau vài giây.",
      health: hAfter,
    };
  } catch (err) {
    return {
      ok: false,
      message: err instanceof Error ? err.message : String(err),
      health: await probeNextAiDaemon(),
    };
  }
}

export async function stopNextAiDaemon(): Promise<{ ok: boolean; message: string; health: NextAiDaemonHealth }> {
  const current = await probeNextAiDaemon();
  if (!current.online) {
    return { ok: true, message: "NextAI Local Daemon hiện đã tắt.", health: current };
  }
  try {
    await fetch(`${NEXTAI_DAEMON_URL}/shutdown`, {
      method: "POST",
      signal: AbortSignal.timeout(2500),
    });
    await new Promise((r) => setTimeout(r, 400));
  } catch {}
  const after = await probeNextAiDaemon();
  return {
    ok: !after.online,
    message: !after.online ? "Đã tắt NextAI Local Daemon an toàn." : "Đang chờ NextAI Local Daemon dừng...",
    health: after,
  };
}

export interface CliExecRequest {
  job_id?: string;
  scope?: string;
  kind?: "chat" | "task";
  session_key?: string;
  persist_session?: boolean;
  meta?: Record<string, any>;
  cli_tool: "agy" | "codex" | "claude";
  model: string;
  effort?: string;
  permission_mode?: "full-access" | "standard" | "read-only";
  prompt: string;
  images?: string[];
  cwd?: string;
  timeout_ms?: number;
  prefer_daemon?: boolean;
}

export interface CliExecResponse {
  ok: boolean;
  text?: string;
  engine: string;
  error?: string;
  cancelled?: boolean;
  via_daemon: boolean;
  native_session_id?: string;
  warm_hit?: boolean;
  resumed?: boolean;
  usage?: Record<string, any> | null;
}

// Track live locally-spawned child processes & abort controllers so Stop/Cancel kills immediately!
const activeLocalJobs = new Map<string, { kill: () => void }>();

export function cleanCliErrorOutput(stderr: string, stdout: string, fallback: string): string {
  const noiseRx =
    /^(?:[0-9T:.\-Z]+\s+(?:ERROR|WARN)\s+(?:codex_skills_extension|codex_core::session|rmcp::transport)|warning:\s*Exceeded skills context budget|OpenAI Codex v|-{4,}|(?:workdir|model|provider|approval|sandbox|reasoning effort|reasoning summaries|session id):|hook:\s|tokens used$|\d[\d,]*$|Reading additional input)/i;
  const pickMeaningful = (raw: string) =>
    String(raw || "")
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter((l) => l && !noiseRx.test(l))
      .slice(-6)
      .join(" | ");
  const fromErr = pickMeaningful(stderr);
  const fromOut = pickMeaningful(stdout);
  return (fromErr || fromOut || fallback || "CLI execution failed").slice(0, 420);
}

function getCodexCachedSlugs(): string[] {
  try {
    const p = path.join(os.homedir(), ".codex", "models_cache.json");
    if (!fs.existsSync(p)) return [];
    const raw = JSON.parse(fs.readFileSync(p, "utf-8"));
    const arr = Array.isArray(raw) ? raw : Array.isArray(raw?.models) ? raw.models : [];
    return arr
      .filter((m: any) => m && m.slug && (!m.visibility || m.visibility === "list"))
      .map((m: any) => String(m.slug));
  } catch {
    return [];
  }
}

export function resolveCodexCliModel(requested?: string): string {
  const clean = String(requested || "").trim();
  const cached = getCodexCachedSlugs();
  if (!clean || /^codex-oauth$/i.test(clean)) return cached[0] || "";
  if (cached.length === 0) {
    if (/^(o1|o3|o4|gpt-4|gpt-5$|gpt-5-codex)/i.test(clean)) return "";
    return clean;
  }
  const exact = cached.find((s) => s.toLowerCase() === clean.toLowerCase());
  if (exact) return exact;
  return cached[0] || "";
}

export function resolveAgyCliModel(requested?: string, effort?: string): string {
  const clean = String(requested || "").trim().toLowerCase();
  const eff = ["low", "medium", "high", "xhigh"].includes(String(effort || "").toLowerCase())
    ? String(effort).toLowerCase()
    : "medium";
  if (!clean) return `gemini-4-neon-${eff}`;
  if (/^(?:gemini-4-(?:neon|carbon|hydrogen)|claude-(?:opus|sonnet)-5-5)-(?:low|medium|high|xhigh)$/.test(clean)) {
    return clean;
  }
  if (/^gemini-pro-orchestrator/.test(clean)) return clean;
  if (/claude.*opus/.test(clean)) return `claude-opus-5-5-${eff === "xhigh" ? "high" : eff}`;
  if (/claude|sonnet|haiku/.test(clean)) return `claude-sonnet-5-5-${eff === "xhigh" ? "high" : eff}`;
  if (/carbon/.test(clean)) return `gemini-4-carbon-${eff === "xhigh" ? "high" : eff}`;
  if (/hydrogen/.test(clean)) return `gemini-4-hydrogen-${eff}`;
  if (/argon|flash|2\.5|3\.|gemini-4-neon/.test(clean)) return `gemini-4-neon-${eff}`;
  return clean;
}

export async function cancelCliJob(jobId: string): Promise<{
  ok: boolean;
  accepted: boolean;
  cancelled: boolean;
  process_exited?: boolean;
  already_finished?: boolean;
  status?: string;
}> {
  let cancelled = false;
  let accepted = false;
  let processExited: boolean | undefined;
  let alreadyFinished = false;
  let status: string | undefined;

  const local = activeLocalJobs.get(jobId);
  if (local) {
    try {
      local.kill();
      accepted = true;
    } catch {}
    activeLocalJobs.delete(jobId);
  }
  try {
    const res = await fetch(`${NEXTAI_DAEMON_URL}/cancel`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ job_id: jobId }),
      signal: AbortSignal.timeout(2500),
    });
    if (res.ok) {
      const d: any = await res.json();
      if (d?.accepted) accepted = true;
      if (d?.already_finished) alreadyFinished = true;
      if (typeof d?.process_exited === "boolean") processExited = d.process_exited;
      if (d?.status) status = String(d.status);
      if (d?.cancelled === true && d?.process_exited === true) cancelled = true;
    }
  } catch {}
  return { ok: true, accepted, cancelled, process_exited: processExited, already_finished: alreadyFinished, status };
}

/**
 * Executes a single AI CLI turn either through our own NextAI Local Daemon (if online)
 * or directly by spawning the exact local CLI binary (`agy` / `codex` / `claude`).
 * NEVER silently swaps to another vendor!
 */
export async function executeViaSelectedCli(req: CliExecRequest): Promise<CliExecResponse> {
  const jobId = req.job_id || `JOB-${Date.now().toString(36).toUpperCase()}`;
  const timeoutMs = req.timeout_ms || 360000; // 6 minutes for deep reasoning models (e.g. gpt-6.2-astra / xhigh)

  // 1. Auto-bootstrap & route through NextAI Durable Session Daemon v2 (survives Next.js rebuilds/restarts!)
  if (req.prefer_daemon !== false) {
    try {
      const daemonReady = await ensureNextAiDaemonOnline();
      if (daemonReady) {
        const ac = new AbortController();
        let wasCancelled = false;
        activeLocalJobs.set(jobId, {
          kill: () => {
            wasCancelled = true;
            try { ac.abort(); } catch {}
          },
        });
        const timer = setTimeout(() => {
          try { ac.abort(); } catch {}
        }, timeoutMs + 5000);
        try {
          const res = await fetch(`${NEXTAI_DAEMON_URL}/exec`, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ ...req, job_id: jobId, timeout_ms: timeoutMs }),
            signal: ac.signal,
          });
          clearTimeout(timer);
          activeLocalJobs.delete(jobId);
          const data: any = await res.json();
          return {
            ok: Boolean(data.ok),
            text: data.text || "",
            engine: data.engine || `${req.cli_tool}/${req.model} (NextAI Daemon)`,
            error: data.error,
            cancelled: Boolean(data.cancelled || wasCancelled),
            via_daemon: true,
            native_session_id: data.native_session_id || "",
            warm_hit: Boolean(data.warm_hit),
            resumed: Boolean(data.resumed),
            usage: data.usage || null,
          };
        } catch (err: any) {
          clearTimeout(timer);
          activeLocalJobs.delete(jobId);
          if (wasCancelled) {
            return { ok: false, cancelled: true, engine: `${req.cli_tool}/${req.model}`, error: "Chủ tịch đã dừng phiên trả lời.", via_daemon: true };
          }
          if (err?.name === "AbortError") {
            return { ok: false, engine: `${req.cli_tool}/${req.model}`, error: `Timeout sau ${Math.round(timeoutMs / 1000)}s`, via_daemon: true };
          }
        }
      }
    } catch {}
  }

  // 2. Direct spawn of the exact selected local CLI binary (no Paseo dependency!)
  const cwd = req.cwd && fs.existsSync(req.cwd) ? req.cwd : os.tmpdir();

  if (req.cli_tool === "agy") {
    const bin = await findCliBinary(["agy", "antigravity"]);
    if (!bin.installed) {
      return { ok: false, engine: `antigravity/${req.model}`, error: "Chưa cài đặt `agy` (Antigravity CLI) trên máy.", via_daemon: false };
    }
    const resolvedModel = resolveAgyCliModel(req.model, req.effort);
    const args = ["--model", resolvedModel, "--disable-slash-commands", "--output-format", "text"];
    if (req.permission_mode === "full-access") args.push("--dangerously-skip-permissions");
    else if (req.permission_mode === "read-only") args.push("--mode", "plan");
    else args.push("--mode", "accept-edits");

    const validImgs = (Array.isArray(req.images) ? req.images : []).filter((p) => p && fs.existsSync(p)).slice(0, 3);
    const promptWithImgs =
      validImgs.length > 0 && !validImgs.every((p) => req.prompt.includes(p))
        ? `${req.prompt}\n\n[Ảnh đính kèm trên đĩa cục bộ để đối chiếu]:\n${validImgs.map((p) => `- ${p}`).join("\n")}`
        : req.prompt;

    let tmpPromptFile = "";
    let cliPromptArg = promptWithImgs;
    if (promptWithImgs.length > 22000) {
      tmpPromptFile = path.join(os.tmpdir(), `nextai_agy_prompt_${Date.now()}_${Math.random().toString(36).slice(2, 6)}.txt`);
      fs.writeFileSync(tmpPromptFile, promptWithImgs, "utf-8");
      cliPromptArg = `Đọc toàn bộ yêu cầu & ngữ cảnh trong tệp "${tmpPromptFile}" rồi trả lời trực tiếp bằng tiếng Việt đúng yêu cầu.`;
    }
    args.push(`--print=${cliPromptArg}`);

    return await new Promise<CliExecResponse>((resolve) => {
      const child = spawn(bin.path, args, { cwd, shell: false, windowsHide: true });
      let stdout = "";
      let stderr = "";
      let done = false;
      let wasCancelled = false;
      const cleanup = () => {
        if (tmpPromptFile) {
          try { if (fs.existsSync(tmpPromptFile)) fs.unlinkSync(tmpPromptFile); } catch {}
        }
      };
      activeLocalJobs.set(jobId, {
        kill: () => {
          wasCancelled = true;
          try { child.kill("SIGKILL"); } catch {}
        },
      });
      const timer = setTimeout(() => {
        if (!done) {
          done = true;
          activeLocalJobs.delete(jobId);
          try { child.kill("SIGKILL"); } catch {}
          cleanup();
          resolve({ ok: false, engine: `antigravity/${resolvedModel}`, error: `Timeout sau ${Math.round(timeoutMs / 1000)}s khi gọi agy CLI`, via_daemon: false });
        }
      }, timeoutMs);
      child.stdout?.on("data", (d) => { stdout += d.toString("utf-8"); });
      child.stderr?.on("data", (d) => { stderr += d.toString("utf-8"); });
      child.on("error", (err) => {
        if (!done) {
          done = true;
          clearTimeout(timer);
          activeLocalJobs.delete(jobId);
          cleanup();
          resolve({ ok: false, engine: `antigravity/${resolvedModel}`, error: err.message, via_daemon: false });
        }
      });
      child.on("close", (code) => {
        if (!done) {
          done = true;
          clearTimeout(timer);
          activeLocalJobs.delete(jobId);
          cleanup();
          if (wasCancelled) {
            resolve({ ok: false, cancelled: true, engine: `antigravity/${resolvedModel}`, error: "Chủ tịch đã dừng phiên trả lời.", via_daemon: false });
            return;
          }
          const text = stdout.trim();
          if (code === 0 && text) {
            resolve({ ok: true, text, engine: `antigravity/${resolvedModel} (LIVE CLI)`, via_daemon: false });
          } else {
            resolve({ ok: false, engine: `antigravity/${resolvedModel}`, error: cleanCliErrorOutput(stderr, text, `agy exit ${code}`), via_daemon: false });
          }
        }
      });
    });
  }

  if (req.cli_tool === "codex") {
    const bin = await findCliBinary(["codex"]);
    if (!bin.installed) {
      return { ok: false, engine: `codex/${req.model}`, error: "Chưa cài đặt `codex` (OpenAI Codex CLI) trên máy.", via_daemon: false };
    }
    const resolvedModel = resolveCodexCliModel(req.model);
    const tmpOut = path.join(os.tmpdir(), `nextai_codex_${Date.now()}_${Math.random().toString(36).slice(2, 6)}.txt`);
    const sandbox =
      req.permission_mode === "full-access"
        ? "danger-full-access"
        : req.permission_mode === "standard"
        ? "workspace-write"
        : "read-only";
    const safeEffort = ["low", "medium", "high", "xhigh"].includes(String(req.effort || "").toLowerCase())
      ? String(req.effort).toLowerCase()
      : "low";
    const codexArgs = [
      "exec",
      "--skip-git-repo-check",
      "--sandbox",
      sandbox,
      "-c",
      `model_reasoning_effort=${safeEffort}`,
      "-o",
      tmpOut,
    ];
    if (resolvedModel) {
      codexArgs.push("-m", resolvedModel);
    }
    for (const imgPath of Array.isArray(req.images) ? req.images.slice(0, 3) : []) {
      if (imgPath && fs.existsSync(imgPath)) codexArgs.push("-i", imgPath);
    }
    codexArgs.push("-");

    const isCmd = /\.cmd$/i.test(bin.path);
    const spawnCmd = isCmd ? "cmd.exe" : bin.path;
    const spawnArgs = isCmd ? ["/c", bin.path, ...codexArgs] : codexArgs;

    return await new Promise<CliExecResponse>((resolve) => {
      const child = spawn(spawnCmd, spawnArgs, { cwd, shell: false, windowsHide: true });
      let stdout = "";
      let stderr = "";
      let done = false;
      let wasCancelled = false;
      activeLocalJobs.set(jobId, {
        kill: () => {
          wasCancelled = true;
          try { child.kill("SIGKILL"); } catch {}
        },
      });
      const timer = setTimeout(() => {
        if (!done) {
          done = true;
          activeLocalJobs.delete(jobId);
          try { child.kill("SIGKILL"); } catch {}
          try { if (fs.existsSync(tmpOut)) fs.unlinkSync(tmpOut); } catch {}
          resolve({ ok: false, engine: `codex/${resolvedModel || req.model}`, error: `Timeout sau ${Math.round(timeoutMs / 1000)}s khi gọi codex CLI`, via_daemon: false });
        }
      }, timeoutMs);
      child.stdout?.on("data", (d) => { stdout += d.toString("utf-8"); });
      child.stderr?.on("data", (d) => { stderr += d.toString("utf-8"); });
      child.on("error", (err) => {
        if (!done) {
          done = true;
          clearTimeout(timer);
          activeLocalJobs.delete(jobId);
          resolve({ ok: false, engine: `codex/${resolvedModel || req.model}`, error: err.message, via_daemon: false });
        }
      });
      child.on("close", (code) => {
        if (!done) {
          done = true;
          clearTimeout(timer);
          activeLocalJobs.delete(jobId);
          let reply = "";
          if (fs.existsSync(tmpOut)) {
            try {
              reply = fs.readFileSync(tmpOut, "utf-8").trim();
              fs.unlinkSync(tmpOut);
            } catch {}
          }
          if (!reply && code === 0 && stdout.trim()) {
            reply = stdout.trim();
          }
          if (wasCancelled) {
            resolve({ ok: false, cancelled: true, engine: `codex/${resolvedModel || req.model}`, error: "Chủ tịch đã dừng phiên trả lời.", via_daemon: false });
            return;
          }
          if (code === 0 && reply) {
            resolve({ ok: true, text: reply, engine: `codex/${resolvedModel || "default"} (${safeEffort}) (LIVE CLI)`, via_daemon: false });
          } else {
            resolve({ ok: false, engine: `codex/${resolvedModel || req.model}`, error: cleanCliErrorOutput(stderr, stdout, `codex exit ${code}`), via_daemon: false });
          }
        }
      });
      try {
        child.stdin?.write(req.prompt, "utf-8");
        child.stdin?.end();
      } catch {}
    });
  }

  // Claude CLI (strip ANTHROPIC_API_KEY so stale OS/User env key never blocks Claude OAuth login)
  const bin = await findCliBinary(["claude"]);
  if (!bin.installed) {
    return { ok: false, engine: `claude/${req.model}`, error: "Chưa cài đặt `claude` (Claude Code CLI) trên máy.", via_daemon: false };
  }
  const claudeArgs = ["-p", "--output-format", "text"];
  if (req.model) claudeArgs.push("--model", req.model);
  if (req.effort && ["low", "medium", "high"].includes(String(req.effort).toLowerCase())) {
    claudeArgs.push("--effort", String(req.effort).toLowerCase());
  }
  if (req.permission_mode === "full-access") {
    claudeArgs.push("--dangerously-skip-permissions");
  } else if (req.permission_mode === "read-only") {
    claudeArgs.push("--permission-mode", "plan");
  }
  const isCmd = /\.cmd$/i.test(bin.path);
  const spawnCmd = isCmd ? "cmd.exe" : bin.path;
  const spawnArgs = isCmd ? ["/c", bin.path, ...claudeArgs] : claudeArgs;
  const cleanEnv = { ...process.env };
  delete cleanEnv.ANTHROPIC_API_KEY;

  return await new Promise<CliExecResponse>((resolve) => {
    const child = spawn(spawnCmd, spawnArgs, { cwd, env: cleanEnv, shell: false, windowsHide: true });
    let stdout = "";
    let stderr = "";
    let done = false;
    let wasCancelled = false;
    activeLocalJobs.set(jobId, {
      kill: () => {
        wasCancelled = true;
        try { child.kill("SIGKILL"); } catch {}
      },
    });
    const timer = setTimeout(() => {
      if (!done) {
        done = true;
        activeLocalJobs.delete(jobId);
        try { child.kill("SIGKILL"); } catch {}
        resolve({ ok: false, engine: `claude/${req.model}`, error: `Timeout sau ${Math.round(timeoutMs / 1000)}s khi gọi claude CLI`, via_daemon: false });
      }
    }, timeoutMs);
    child.stdout?.on("data", (d) => { stdout += d.toString("utf-8"); });
    child.stderr?.on("data", (d) => { stderr += d.toString("utf-8"); });
    child.on("error", (err) => {
      if (!done) {
        done = true;
        clearTimeout(timer);
        activeLocalJobs.delete(jobId);
        resolve({ ok: false, engine: `claude/${req.model}`, error: err.message, via_daemon: false });
      }
    });
    child.on("close", (code) => {
      if (!done) {
        done = true;
        clearTimeout(timer);
        activeLocalJobs.delete(jobId);
        if (wasCancelled) {
          resolve({ ok: false, cancelled: true, engine: `claude/${req.model}`, error: "Chủ tịch đã dừng phiên trả lời.", via_daemon: false });
          return;
        }
        const text = stdout.trim();
        const badAuthOrBilling = /invalid api key|credit balance is too low|unauthorized|please run.*login/i.test(`${text} ${stderr}`);
        if (code === 0 && text && !badAuthOrBilling) {
          resolve({ ok: true, text, engine: `claude/${req.model} (LIVE CLI)`, via_daemon: false });
        } else {
          resolve({ ok: false, engine: `claude/${req.model}`, error: cleanCliErrorOutput(stderr, text, `claude exit ${code}`), via_daemon: false });
        }
      }
    });
    try {
      child.stdin?.write(req.prompt, "utf-8");
      child.stdin?.end();
    } catch {}
  });
}
