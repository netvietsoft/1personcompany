#!/usr/bin/env node
/**
 * NextAI Independent Local Host Daemon (Zero Paseo Dependency!)
 * - Runs as a standalone local background daemon on 127.0.0.1:<port> (default 4789)
 * - Auto-discovers installed AI CLIs & models (agy, codex, claude, ollama)
 * - Executes live AI agent turns directly via the EXACT selected CLI/model/effort/permission
 * - Tracks live active jobs & heartbeats in 00-BAO-CAO-CHU-TICH/NEXTAI_DAEMON_STATE.json
 */

import fs from "fs";
import http from "http";
import os from "os";
import path from "path";
import { execFile, spawn } from "child_process";
import { promisify } from "util";

const execFileAsync = promisify(execFile);

const PORT = Number(process.env.NEXTAI_DAEMON_PORT || 4789);
const HOST = "127.0.0.1";
const GROUP_ROOT = process.env.NEXTAI_GROUP_ROOT
  ? path.resolve(process.env.NEXTAI_GROUP_ROOT)
  : path.resolve(process.cwd(), "..", "..");
const STATE_PATH = path.join(GROUP_ROOT, "00-BAO-CAO-CHU-TICH", "NEXTAI_DAEMON_STATE.json");
const STARTED_AT = new Date().toISOString();

const activeJobs = new Map();
const activeProcs = new Map();
let totalExecuted = 0;

function nowStr() {
  const d = new Date();
  const pad = (n) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
}

function writeState(status = "ONLINE") {
  try {
    fs.mkdirSync(path.dirname(STATE_PATH), { recursive: true });
    const payload = {
      status,
      pid: process.pid,
      host: HOST,
      port: PORT,
      hostname: os.hostname(),
      group_root: GROUP_ROOT,
      started_at: STARTED_AT,
      heartbeat_at: nowStr(),
      uptime_sec: Math.round(process.uptime()),
      active_jobs: activeJobs.size,
      total_executed: totalExecuted,
    };
    fs.writeFileSync(STATE_PATH, JSON.stringify(payload, null, 2), "utf-8");
  } catch {}
}

async function resolveBinary(names) {
  const checker = process.platform === "win32" ? "where.exe" : "which";
  for (const name of names) {
    try {
      const { stdout } = await execFileAsync(checker, [name], { timeout: 2500, windowsHide: true });
      const lines = (stdout || "").split(/\r?\n/).map((s) => s.trim()).filter(Boolean);
      const best = lines.find((l) => /\.exe$/i.test(l)) || lines.find((l) => /\.cmd$/i.test(l)) || lines[0];
      if (best) return best;
    } catch {}
  }
  if (process.platform === "win32") {
    const localApp = process.env.LOCALAPPDATA || "";
    const appData = process.env.APPDATA || "";
    const map = {
      agy: [path.join(localApp, "agy", "bin", "agy.exe"), path.join(localApp, "agy", "bin", "agy.EXE")],
      codex: [path.join(appData, "npm", "codex.cmd")],
      claude: [path.join(appData, "npm", "claude.cmd")],
    };
    for (const name of names) {
      for (const p of map[name] || []) {
        if (fs.existsSync(p)) return p;
      }
    }
  }
  return "";
}

async function execAgy({ jobId, model, prompt, permissionMode, cwd, timeoutMs }) {
  const bin = await resolveBinary(["agy", "antigravity"]);
  if (!bin) return { ok: false, error: "Không tìm thấy lệnh `agy` (Antigravity CLI) trên máy.", engine: `antigravity/${model}` };

  const args = ["--model", model, "--disable-slash-commands", "--output-format", "text"];
  if (permissionMode === "full-access") {
    args.push("--dangerously-skip-permissions");
  } else if (permissionMode === "read-only") {
    args.push("--mode", "plan");
  } else {
    args.push("--mode", "accept-edits");
  }
  // Safe cap under Windows CreateProcess 32767-char limit
  const safePrompt = prompt.length > 26000 ? prompt.slice(0, 26000) : prompt;
  args.push(`--print=${safePrompt}`);
  const limitMs = timeoutMs || 360000;

  return await new Promise((resolve) => {
    const child = spawn(bin, args, {
      cwd: cwd && fs.existsSync(cwd) ? cwd : os.tmpdir(),
      shell: false,
      windowsHide: true,
    });
    let stdout = "";
    let stderr = "";
    let done = false;
    let cancelled = false;
    if (jobId) {
      activeProcs.set(jobId, () => {
        cancelled = true;
        try { child.kill("SIGKILL"); } catch {}
      });
    }
    const timer = setTimeout(() => {
      if (!done) {
        done = true;
        if (jobId) activeProcs.delete(jobId);
        try { child.kill("SIGKILL"); } catch {}
        resolve({ ok: false, error: `Timeout sau ${Math.round(limitMs / 1000)}s khi gọi agy/${model}`, engine: `antigravity/${model}` });
      }
    }, limitMs);

    child.stdout?.on("data", (d) => { stdout += d.toString("utf-8"); });
    child.stderr?.on("data", (d) => { stderr += d.toString("utf-8"); });
    child.on("error", (err) => {
      if (!done) {
        done = true;
        clearTimeout(timer);
        if (jobId) activeProcs.delete(jobId);
        resolve({ ok: false, error: err.message, engine: `antigravity/${model}` });
      }
    });
    child.on("close", (code) => {
      if (!done) {
        done = true;
        clearTimeout(timer);
        if (jobId) activeProcs.delete(jobId);
        if (cancelled) {
          resolve({ ok: false, cancelled: true, error: "Chủ tịch đã dừng phiên trả lời.", engine: `antigravity/${model}` });
          return;
        }
        const out = stdout.trim();
        if (code === 0 && out) {
          resolve({ ok: true, text: out, engine: `antigravity/${model} (LIVE · NextAI Daemon)` });
        } else {
          resolve({ ok: false, error: stderr.trim() || out || `agy exit code ${code}`, engine: `antigravity/${model}` });
        }
      }
    });
  });
}

async function execCodex({ jobId, model, effort, prompt, permissionMode, images, cwd, timeoutMs }) {
  const bin = await resolveBinary(["codex"]);
  if (!bin) return { ok: false, error: "Không tìm thấy lệnh `codex` (OpenAI Codex CLI) trên máy.", engine: `codex/${model}` };

  const tmpOut = path.join(os.tmpdir(), `nextai_codex_${Date.now()}_${Math.random().toString(36).slice(2, 6)}.txt`);
  const sandbox =
    permissionMode === "full-access"
      ? "danger-full-access"
      : permissionMode === "standard"
      ? "workspace-write"
      : "read-only";
  const safeEffort = ["low", "medium", "high", "xhigh", "max", "ultra"].includes(String(effort || "").toLowerCase())
    ? String(effort).toLowerCase()
    : "medium";
  const limitMs = timeoutMs || 360000;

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
  if (model && !/^codex-oauth$/i.test(model)) {
    codexArgs.push("-m", model);
  }
  for (const imgPath of Array.isArray(images) ? images.slice(0, 3) : []) {
    if (imgPath && fs.existsSync(imgPath)) {
      codexArgs.push("-i", imgPath);
    }
  }
  codexArgs.push("-");

  const isCmd = /\.cmd$/i.test(bin);
  const spawnCmd = isCmd ? "cmd.exe" : bin;
  const spawnArgs = isCmd ? ["/c", bin, ...codexArgs] : codexArgs;

  return await new Promise((resolve) => {
    const child = spawn(spawnCmd, spawnArgs, {
      cwd: cwd && fs.existsSync(cwd) ? cwd : os.tmpdir(),
      shell: false,
      windowsHide: true,
    });
    let stderr = "";
    let done = false;
    let cancelled = false;
    if (jobId) {
      activeProcs.set(jobId, () => {
        cancelled = true;
        try { child.kill("SIGKILL"); } catch {}
      });
    }
    const timer = setTimeout(() => {
      if (!done) {
        done = true;
        if (jobId) activeProcs.delete(jobId);
        try { child.kill("SIGKILL"); } catch {}
        try { if (fs.existsSync(tmpOut)) fs.unlinkSync(tmpOut); } catch {}
        resolve({ ok: false, error: `Timeout sau ${Math.round(limitMs / 1000)}s khi gọi codex/${model}`, engine: `codex/${model}` });
      }
    }, limitMs);

    child.stderr?.on("data", (d) => { stderr += d.toString("utf-8"); });
    child.on("error", (err) => {
      if (!done) {
        done = true;
        clearTimeout(timer);
        if (jobId) activeProcs.delete(jobId);
        resolve({ ok: false, error: err.message, engine: `codex/${model}` });
      }
    });
    child.on("close", (code) => {
      if (!done) {
        done = true;
        clearTimeout(timer);
        if (jobId) activeProcs.delete(jobId);
        let reply = "";
        if (fs.existsSync(tmpOut)) {
          try {
            reply = fs.readFileSync(tmpOut, "utf-8").trim();
            fs.unlinkSync(tmpOut);
          } catch {}
        }
        if (cancelled) {
          resolve({ ok: false, cancelled: true, error: "Chủ tịch đã dừng phiên trả lời.", engine: `codex/${model}` });
          return;
        }
        if (code === 0 && reply) {
          resolve({ ok: true, text: reply, engine: `codex/${model || "default"} (${safeEffort}) (LIVE · NextAI Daemon)` });
        } else {
          resolve({ ok: false, error: stderr.trim() || `codex exit code ${code}`, engine: `codex/${model}` });
        }
      }
    });
    try {
      child.stdin?.write(prompt, "utf-8");
      child.stdin?.end();
    } catch {}
  });
}

async function execClaude({ jobId, model, effort, prompt, permissionMode, cwd, timeoutMs }) {
  const bin = await resolveBinary(["claude"]);
  if (!bin) return { ok: false, error: "Không tìm thấy lệnh `claude` (Claude Code CLI) trên máy.", engine: `claude/${model}` };

  const args = ["-p", "--output-format", "text"];
  if (model) args.push("--model", model);
  if (effort && ["low", "medium", "high"].includes(String(effort).toLowerCase())) {
    args.push("--effort", String(effort).toLowerCase());
  }
  if (permissionMode === "full-access") {
    args.push("--dangerously-skip-permissions");
  }
  const isCmd = /\.cmd$/i.test(bin);
  const spawnCmd = isCmd ? "cmd.exe" : bin;
  const spawnArgs = isCmd ? ["/c", bin, ...args] : args;
  const limitMs = timeoutMs || 360000;

  return await new Promise((resolve) => {
    const child = spawn(spawnCmd, spawnArgs, {
      cwd: cwd && fs.existsSync(cwd) ? cwd : os.tmpdir(),
      shell: false,
      windowsHide: true,
    });
    let stdout = "";
    let stderr = "";
    let done = false;
    let cancelled = false;
    if (jobId) {
      activeProcs.set(jobId, () => {
        cancelled = true;
        try { child.kill("SIGKILL"); } catch {}
      });
    }
    const timer = setTimeout(() => {
      if (!done) {
        done = true;
        if (jobId) activeProcs.delete(jobId);
        try { child.kill("SIGKILL"); } catch {}
        resolve({ ok: false, error: `Timeout sau ${Math.round(limitMs / 1000)}s khi gọi claude/${model}`, engine: `claude/${model}` });
      }
    }, limitMs);

    child.stdout?.on("data", (d) => { stdout += d.toString("utf-8"); });
    child.stderr?.on("data", (d) => { stderr += d.toString("utf-8"); });
    child.on("error", (err) => {
      if (!done) {
        done = true;
        clearTimeout(timer);
        if (jobId) activeProcs.delete(jobId);
        resolve({ ok: false, error: err.message, engine: `claude/${model}` });
      }
    });
    child.on("close", (code) => {
      if (!done) {
        done = true;
        clearTimeout(timer);
        if (jobId) activeProcs.delete(jobId);
        if (cancelled) {
          resolve({ ok: false, cancelled: true, error: "Chủ tịch đã dừng phiên trả lời.", engine: `claude/${model}` });
          return;
        }
        const out = stdout.trim();
        if (code === 0 && out && !/invalid api key/i.test(out)) {
          resolve({ ok: true, text: out, engine: `claude/${model} (LIVE · NextAI Daemon)` });
        } else {
          resolve({ ok: false, error: out || stderr.trim() || `claude exit code ${code}`, engine: `claude/${model}` });
        }
      }
    });
    try {
      child.stdin?.write(prompt, "utf-8");
      child.stdin?.end();
    } catch {}
  });
}

function readJsonBody(req) {
  return new Promise((resolve, reject) => {
    let raw = "";
    req.on("data", (chunk) => {
      raw += chunk.toString("utf-8");
      if (raw.length > 2 * 1024 * 1024) reject(new Error("Body quá lớn"));
    });
    req.on("end", () => {
      try {
        resolve(raw ? JSON.parse(raw) : {});
      } catch (e) {
        reject(e);
      }
    });
    req.on("error", reject);
  });
}

const server = http.createServer(async (req, res) => {
  res.setHeader("Content-Type", "application/json; charset=utf-8");
  const url = new URL(req.url || "/", `http://${HOST}:${PORT}`);

  if (req.method === "GET" && url.pathname === "/health") {
    writeState("ONLINE");
    res.end(
      JSON.stringify({
        ok: true,
        daemon: "nextai-local-daemon",
        pid: process.pid,
        port: PORT,
        hostname: os.hostname(),
        group_root: GROUP_ROOT,
        started_at: STARTED_AT,
        uptime_sec: Math.round(process.uptime()),
        active_jobs: Array.from(activeJobs.values()),
        total_executed: totalExecuted,
      })
    );
    return;
  }

  if (req.method === "POST" && url.pathname === "/shutdown") {
    writeState("OFFLINE");
    res.end(JSON.stringify({ ok: true, message: "NextAI Local Daemon đang tắt an toàn." }));
    setTimeout(() => process.exit(0), 150);
    return;
  }

  if (req.method === "POST" && url.pathname === "/cancel") {
    try {
      const body = await readJsonBody(req);
      const targetId = String(body.job_id || "").trim();
      let cancelled = false;
      if (targetId && activeProcs.has(targetId)) {
        try {
          activeProcs.get(targetId)();
          cancelled = true;
        } catch {}
        activeProcs.delete(targetId);
        activeJobs.delete(targetId);
      } else if (!targetId) {
        for (const [k, killer] of activeProcs.entries()) {
          try { killer(); cancelled = true; } catch {}
          activeProcs.delete(k);
          activeJobs.delete(k);
        }
      }
      writeState("ONLINE");
      res.end(JSON.stringify({ ok: true, cancelled, job_id: targetId }));
    } catch (err) {
      res.statusCode = 500;
      res.end(JSON.stringify({ ok: false, error: err instanceof Error ? err.message : String(err) }));
    }
    return;
  }

  if (req.method === "POST" && url.pathname === "/exec") {
    try {
      const body = await readJsonBody(req);
      const jobId = String(body.job_id || `JOB-${Date.now().toString(36).toUpperCase()}`);
      const cliTool = String(body.cli_tool || "agy").toLowerCase();
      const model = String(body.model || "gemini-4-neon-xhigh");
      const effort = String(body.effort || "xhigh");
      const permissionMode = String(body.permission_mode || "full-access");
      const prompt = String(body.prompt || "");
      const images = Array.isArray(body.images) ? body.images : [];
      const cwd = String(body.cwd || GROUP_ROOT);
      const timeoutMs = Number(body.timeout_ms || 360000);

      activeJobs.set(jobId, {
        job_id: jobId,
        cli_tool: cliTool,
        model,
        effort,
        started_at: nowStr(),
      });
      writeState("ONLINE");

      let result;
      if (cliTool === "codex") {
        result = await execCodex({ jobId, model, effort, prompt, permissionMode, images, cwd, timeoutMs });
      } else if (cliTool === "claude") {
        result = await execClaude({ jobId, model, effort, prompt, permissionMode, cwd, timeoutMs });
      } else {
        result = await execAgy({ jobId, model, prompt, permissionMode, cwd, timeoutMs });
      }

      activeJobs.delete(jobId);
      totalExecuted += 1;
      writeState("ONLINE");

      res.statusCode = result.ok ? 200 : 502;
      res.end(JSON.stringify({ ...result, job_id: jobId, daemon_pid: process.pid }));
    } catch (err) {
      res.statusCode = 500;
      res.end(JSON.stringify({ ok: false, error: err instanceof Error ? err.message : String(err) }));
    }
    return;
  }

  res.statusCode = 404;
  res.end(JSON.stringify({ ok: false, error: "Not found" }));
});

server.on("error", (err) => {
  if (err && err.code === "EADDRINUSE") {
    console.error(`[NextAI Daemon] Port ${PORT} đã được sử dụng.`);
    process.exit(0);
  }
  console.error("[NextAI Daemon] Error:", err);
  process.exit(1);
});

server.listen(PORT, HOST, () => {
  writeState("ONLINE");
  setInterval(() => writeState("ONLINE"), 15000).unref();
  console.log(`[NextAI Local Daemon] ONLINE at http://${HOST}:${PORT} (PID ${process.pid})`);
});

process.on("SIGINT", () => {
  writeState("OFFLINE");
  process.exit(0);
});
process.on("SIGTERM", () => {
  writeState("OFFLINE");
  process.exit(0);
});
