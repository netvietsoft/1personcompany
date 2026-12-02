import fs from "fs";
import os from "os";
import path from "path";
import { spawn } from "child_process";
import { getGroupRoot, readJsonSafe } from "./corp-service";
import { findCliBinary } from "./local-cli-discovery";

export const NEXTAI_DAEMON_PORT = Number(process.env.NEXTAI_DAEMON_PORT || 4789);
export const NEXTAI_DAEMON_URL = `http://127.0.0.1:${NEXTAI_DAEMON_PORT}`;

export interface NextAiDaemonHealth {
  online: boolean;
  pid: number | null;
  port: number;
  url: string;
  uptime_sec: number;
  active_jobs_count: number;
  total_executed: number;
  started_at: string;
  script_path: string;
  detail: string;
}

function getDaemonScriptPath(): string {
  const candidates = [
    path.join(process.cwd(), "scripts", "nextai-daemon.mjs"),
    path.join(getGroupRoot(), "00-BAO-CAO-CHU-TICH", "web-portal", "scripts", "nextai-daemon.mjs"),
  ];
  return candidates.find((p) => fs.existsSync(p)) || candidates[0];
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
      return {
        online: true,
        pid: Number(data.pid || 0) || null,
        port: Number(data.port || NEXTAI_DAEMON_PORT),
        url: NEXTAI_DAEMON_URL,
        uptime_sec: Number(data.uptime_sec || 0),
        active_jobs_count: Array.isArray(data.active_jobs) ? data.active_jobs.length : 0,
        total_executed: Number(data.total_executed || 0),
        started_at: String(data.started_at || ""),
        script_path: scriptPath,
        detail: `NextAI Local Daemon đang ONLINE độc lập tại ${NEXTAI_DAEMON_URL} (PID ${data.pid}, uptime ${data.uptime_sec}s, đã thực thi ${data.total_executed} lượt CLI).`,
      };
    }
  } catch {}

  const statePath = path.join(getGroupRoot(), "00-BAO-CAO-CHU-TICH", "NEXTAI_DAEMON_STATE.json");
  const lastState = readJsonSafe<any>(statePath, null);
  return {
    online: false,
    pid: null,
    port: NEXTAI_DAEMON_PORT,
    url: NEXTAI_DAEMON_URL,
    uptime_sec: 0,
    active_jobs_count: 0,
    total_executed: Number(lastState?.total_executed || 0),
    started_at: "",
    script_path: scriptPath,
    detail: `NextAI Local Daemon (cổng ${NEXTAI_DAEMON_PORT}) đang tắt — bấm "Bật NextAI Daemon" để tự khởi chạy độc lập không phụ thuộc ứng dụng ngoài.`,
  };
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

export async function cancelCliJob(jobId: string): Promise<{ ok: boolean; cancelled: boolean }> {
  let cancelled = false;
  const local = activeLocalJobs.get(jobId);
  if (local) {
    try {
      local.kill();
      cancelled = true;
    } catch {}
    activeLocalJobs.delete(jobId);
  }
  try {
    const res = await fetch(`${NEXTAI_DAEMON_URL}/cancel`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ job_id: jobId }),
      signal: AbortSignal.timeout(2000),
    });
    if (res.ok) {
      const d: any = await res.json();
      if (d?.cancelled) cancelled = true;
    }
  } catch {}
  return { ok: true, cancelled };
}

/**
 * Executes a single AI CLI turn either through our own NextAI Local Daemon (if online)
 * or directly by spawning the exact local CLI binary (`agy` / `codex` / `claude`).
 * NEVER silently swaps to another vendor!
 */
export async function executeViaSelectedCli(req: CliExecRequest): Promise<CliExecResponse> {
  const jobId = req.job_id || `JOB-${Date.now().toString(36).toUpperCase()}`;
  const timeoutMs = req.timeout_ms || 360000; // 6 minutes for deep reasoning models (e.g. gpt-6.2-astra / xhigh)

  // 1. Try our own independent NextAI Local Daemon first if online
  if (req.prefer_daemon !== false) {
    try {
      const h = await probeNextAiDaemon();
      if (h.online) {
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
  if (req.permission_mode === "full-access") claudeArgs.push("--dangerously-skip-permissions");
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
