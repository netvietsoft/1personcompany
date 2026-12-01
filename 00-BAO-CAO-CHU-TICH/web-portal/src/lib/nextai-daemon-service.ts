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
    const args = ["--model", req.model, "--disable-slash-commands", "--output-format", "text"];
    if (req.permission_mode === "full-access") args.push("--dangerously-skip-permissions");
    else if (req.permission_mode === "read-only") args.push("--mode", "plan");
    else args.push("--mode", "accept-edits");

    const safePrompt = req.prompt.length > 26000 ? req.prompt.slice(0, 26000) : req.prompt;
    args.push(`--print=${safePrompt}`);

    return await new Promise<CliExecResponse>((resolve) => {
      const child = spawn(bin.path, args, { cwd, shell: false, windowsHide: true });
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
          resolve({ ok: false, engine: `antigravity/${req.model}`, error: `Timeout sau ${Math.round(timeoutMs / 1000)}s khi gọi agy CLI`, via_daemon: false });
        }
      }, timeoutMs);
      child.stdout?.on("data", (d) => { stdout += d.toString("utf-8"); });
      child.stderr?.on("data", (d) => { stderr += d.toString("utf-8"); });
      child.on("error", (err) => {
        if (!done) {
          done = true;
          clearTimeout(timer);
          activeLocalJobs.delete(jobId);
          resolve({ ok: false, engine: `antigravity/${req.model}`, error: err.message, via_daemon: false });
        }
      });
      child.on("close", (code) => {
        if (!done) {
          done = true;
          clearTimeout(timer);
          activeLocalJobs.delete(jobId);
          if (wasCancelled) {
            resolve({ ok: false, cancelled: true, engine: `antigravity/${req.model}`, error: "Chủ tịch đã dừng phiên trả lời.", via_daemon: false });
            return;
          }
          const text = stdout.trim();
          if (code === 0 && text) {
            resolve({ ok: true, text, engine: `antigravity/${req.model} (LIVE CLI)`, via_daemon: false });
          } else {
            resolve({ ok: false, engine: `antigravity/${req.model}`, error: stderr.trim() || text || `agy exit ${code}`, via_daemon: false });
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
    const tmpOut = path.join(os.tmpdir(), `nextai_codex_${Date.now()}_${Math.random().toString(36).slice(2, 6)}.txt`);
    const sandbox =
      req.permission_mode === "full-access"
        ? "danger-full-access"
        : req.permission_mode === "standard"
        ? "workspace-write"
        : "read-only";
    const safeEffort = ["low", "medium", "high", "xhigh", "max", "ultra"].includes(String(req.effort || "").toLowerCase())
      ? String(req.effort).toLowerCase()
      : "medium";
    const codexArgs = [
      "exec",
      "--skip-git-repo-check",
      "--sandbox",
      sandbox,
      "-c",
      `model_reasoning_effort="${safeEffort}"`,
      "-o",
      tmpOut,
    ];
    if (req.model && !/^codex-oauth$/i.test(req.model)) {
      codexArgs.push("-m", req.model);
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
          resolve({ ok: false, engine: `codex/${req.model}`, error: `Timeout sau ${Math.round(timeoutMs / 1000)}s khi gọi codex CLI`, via_daemon: false });
        }
      }, timeoutMs);
      child.stderr?.on("data", (d) => { stderr += d.toString("utf-8"); });
      child.on("error", (err) => {
        if (!done) {
          done = true;
          clearTimeout(timer);
          activeLocalJobs.delete(jobId);
          resolve({ ok: false, engine: `codex/${req.model}`, error: err.message, via_daemon: false });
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
          if (wasCancelled) {
            resolve({ ok: false, cancelled: true, engine: `codex/${req.model}`, error: "Chủ tịch đã dừng phiên trả lời.", via_daemon: false });
            return;
          }
          if (code === 0 && reply) {
            resolve({ ok: true, text: reply, engine: `codex/${req.model} (${safeEffort}) (LIVE CLI)`, via_daemon: false });
          } else {
            resolve({ ok: false, engine: `codex/${req.model}`, error: stderr.trim() || `codex exit ${code}`, via_daemon: false });
          }
        }
      });
      try {
        child.stdin?.write(req.prompt, "utf-8");
        child.stdin?.end();
      } catch {}
    });
  }

  // Claude CLI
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
        if (code === 0 && text && !/invalid api key/i.test(text)) {
          resolve({ ok: true, text, engine: `claude/${req.model} (LIVE CLI)`, via_daemon: false });
        } else {
          resolve({ ok: false, engine: `claude/${req.model}`, error: text || stderr.trim() || `claude exit ${code}`, via_daemon: false });
        }
      }
    });
    try {
      child.stdin?.write(req.prompt, "utf-8");
      child.stdin?.end();
    } catch {}
  });
}
