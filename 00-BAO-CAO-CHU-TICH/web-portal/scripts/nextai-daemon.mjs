#!/usr/bin/env node
/**
 * NextAI Independent Durable Session & Job Orchestrator Daemon v2.0
 * Inspired by OrchestratorInc/agent-orchestrator's durable detached-host model:
 *  - OBSERVE -> UPDATE Durable Facts -> DERIVE Display Status (never trust stale flags)
 *  - Detached Async Jobs (`/jobs/enqueue`, `/jobs/:id`) survive Next.js portal rebuilds & restarts
 *  - Persistent Warm `agy` Streaming Sessions (`--input-format stream-json --output-format stream-json`)
 *    with ~2x faster warm turns & 85–95% prompt cache hits
 *  - Auto-Hibernation after idle lease (default 5 min) + Auto-Wake via `--conversation <id>` (agy)
 *    and `codex exec resume <session_id>` (codex) / `--resume <id>` (claude)
 *  - Per-session serialization + concurrency scheduler (prevents CPU thrash on parallel dispatches)
 *  - Zero external npm dependencies (pure Node.js standard library)
 */

import fs from "fs";
import http from "http";
import os from "os";
import path from "path";
import { execFile, execFileSync, spawn } from "child_process";
import { promisify } from "util";

const execFileAsync = promisify(execFile);

const PORT = Number(process.env.NEXTAI_DAEMON_PORT || 4789);
const HOST = "127.0.0.1";
const GROUP_ROOT = process.env.NEXTAI_GROUP_ROOT
  ? path.resolve(process.env.NEXTAI_GROUP_ROOT)
  : path.resolve(process.cwd(), "..", "..");

const REPORT_DIR = path.join(GROUP_ROOT, "00-BAO-CAO-CHU-TICH");
const STATE_PATH = path.join(REPORT_DIR, "NEXTAI_DAEMON_STATE.json");
const JOBS_PATH = path.join(REPORT_DIR, "NEXTAI_DAEMON_JOBS.json");
const SESSIONS_PATH = path.join(REPORT_DIR, "NEXTAI_DAEMON_SESSIONS.json");

const STARTED_AT = new Date().toISOString();
const HIBERNATE_IDLE_MS = Number(process.env.NEXTAI_HIBERNATE_IDLE_MS || 5 * 60 * 1000); // 5 minutes idle lease
const MAX_CONCURRENT_TOTAL = Number(process.env.NEXTAI_MAX_CONCURRENT || 3);
const MAX_CONCURRENT_CODEX = 2;
const MAX_STORED_JOBS = 120;

/* ============================================================================
   UTILITIES & ATOMIC DURABLE PERSISTENCE
   ============================================================================ */

function nowStr() {
  const vn = new Date(Date.now() + 7 * 60 * 60 * 1000);
  const pad = (n) => String(n).padStart(2, "0");
  return `${vn.getUTCFullYear()}-${pad(vn.getUTCMonth() + 1)}-${pad(vn.getUTCDate())} ${pad(vn.getUTCHours())}:${pad(vn.getUTCMinutes())}:${pad(vn.getUTCSeconds())}`;
}

function readJsonSafe(filePath, fallback) {
  try {
    if (!fs.existsSync(filePath)) return fallback;
    return JSON.parse(fs.readFileSync(filePath, "utf-8"));
  } catch {
    return fallback;
  }
}

function writeJsonAtomic(filePath, data) {
  try {
    fs.mkdirSync(path.dirname(filePath), { recursive: true });
    const tmp = `${filePath}.${process.pid}.${Date.now()}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(data, null, 2), "utf-8");
    fs.renameSync(tmp, filePath);
  } catch {
    try {
      fs.writeFileSync(filePath, JSON.stringify(data, null, 2), "utf-8");
    } catch {}
  }
}

function killChildProcessTree(child) {
  if (!child) return;
  if (process.platform === "win32" && Number.isFinite(child.pid) && child.pid > 0) {
    // HIGH-06: Run taskkill /T /F FIRST so cmd.exe wrapper isn't killed before taskkill walks grandchild tree;
    // fall back to child.kill("SIGKILL") in callback if still alive!
    try {
      execFile("taskkill", ["/PID", String(child.pid), "/T", "/F"], { windowsHide: true }, () => {
        try {
          if (child.exitCode === null) child.kill("SIGKILL");
        } catch {}
      });
      return;
    } catch {}
  }
  try {
    child.kill("SIGKILL");
  } catch {}
}

/**
 * ERR-044 (21/12/2026): when a CLI run is declared timed-out but the process still produces a result later,
 * persist it next to the daemon state so the department's report is never silently discarded.
 */
function persistLateOutput(jobId, text, engine) {
  try {
    const dir = path.join(path.dirname(STATE_PATH), ".runtime-outputs");
    fs.mkdirSync(dir, { recursive: true });
    const safeId = String(jobId || "nojob").replace(/[^A-Za-z0-9_.-]/g, "_");
    const file = path.join(dir, `LATE-${safeId}.txt`);
    fs.writeFileSync(file, `[LATE OUTPUT · ${engine} · ${new Date().toISOString()}]\n\n${text}\n`, "utf-8");
    const job = jobId ? jobsMap.get(jobId) : null;
    if (job) {
      job.late_output_path = file;
      job.late_output_preview = text.slice(0, 400);
      job.late_output_at = new Date().toISOString();
      persistJobsStore();
    }
    console.log(`[late-output] job ${jobId || "?"} produced ${text.length} chars after timeout -> ${file}`);
    return true;
  } catch (err) {
    console.warn(`[late-output] failed to persist late output for job ${jobId || "?"}: ${String(err?.message || err)}`);
    return false;
  }
}

/** ERR-043 (21/12/2026): MCP write tools are forbidden for every run that is not full-access (agy AND codex paths). */
function buildMcpWriteGuard(permissionMode) {
  return permissionMode === "full-access"
    ? ""
    : `[GIỚI HẠN CÔNG CỤ MCP]: Chỉ được dùng công cụ MCP ĐỌC dữ liệu (get_*, list_*, check_*, summary). TUYỆT ĐỐI KHÔNG gọi công cụ ghi/thay đổi (update_*, create_*, upload_*, rename_*, sync_daily_data) và KHÔNG BAO GIỜ đặt confirm=true. Mọi đề xuất thay đổi ngân sách/trạng thái quảng cáo phải ghi vào báo cáo để Chủ tịch duyệt.\n\n`;
}

function registerJobKiller(jobId, killer, childPid = null) {
  if (!jobId || typeof killer !== "function") return;
  activeKillers.set(jobId, killer);
  const job = jobsMap.get(jobId);
  if (job) {
    // V25-R2-LOW-01: Persist spawned child PID on job record so crash-boot recovery can verify/kill real orphan PIDs!
    if (Number.isFinite(childPid) && childPid > 0) {
      job.pid = childPid;
      persistJobsStore();
    }
    if (job.status === "CANCEL_REQUESTED") {
      try {
        killer();
      } catch {}
    }
  }
}

function cleanCliError(stderr, stdout, fallback) {
  const noiseRx =
    /^(?:[0-9T:.\-Z]+\s+(?:ERROR|WARN)\s+(?:codex_skills_extension|codex_core::session|rmcp::transport)|warning:\s*(?:Exceeded skills context budget|--mode plan has no effect)|OpenAI Codex v|-{4,}|(?:workdir|model|provider|approval|sandbox|reasoning effort|reasoning summaries|session id):|hook:\s|tokens used$|\d[\d,]*$|Reading additional input)/i;
  const pickMeaningful = (raw) =>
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

/* ============================================================================
   BINARY & MODEL RESOLUTION
   ============================================================================ */

const binaryCache = new Map();

async function resolveBinary(names) {
  const cacheKey = names.join("|");
  if (binaryCache.has(cacheKey)) {
    const cached = binaryCache.get(cacheKey);
    if (cached && fs.existsSync(cached)) return cached;
  }
  const checker = process.platform === "win32" ? "where.exe" : "which";
  for (const name of names) {
    try {
      const { stdout } = await execFileAsync(checker, [name], { timeout: 2500, windowsHide: true });
      const lines = (stdout || "").split(/\r?\n/).map((s) => s.trim()).filter(Boolean);
      const best = lines.find((l) => /\.exe$/i.test(l)) || lines.find((l) => /\.cmd$/i.test(l)) || lines[0];
      if (best) {
        binaryCache.set(cacheKey, best);
        return best;
      }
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
        if (fs.existsSync(p)) {
          binaryCache.set(cacheKey, p);
          return p;
        }
      }
    }
  }
  return "";
}

function getCodexCachedSlugs() {
  try {
    const p = path.join(os.homedir(), ".codex", "models_cache.json");
    if (!fs.existsSync(p)) return [];
    const raw = JSON.parse(fs.readFileSync(p, "utf-8"));
    const arr = Array.isArray(raw) ? raw : Array.isArray(raw?.models) ? raw.models : [];
    return arr
      .filter((m) => m && m.slug && (!m.visibility || m.visibility === "list"))
      .map((m) => String(m.slug));
  } catch {
    return [];
  }
}

function resolveCodexModel(requested) {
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

function resolveAgyModel(requested, effort) {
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
  // Fallback unknown third-party provider model names (e.g., qwen3-coder-plus, deepseek-*) to a valid agy model
  return `gemini-4-neon-${eff}`;
}

/* ============================================================================
   DURABLE STORES: JOBS & PERSISTENT SESSIONS
   ============================================================================ */

const jobsMap = new Map(); // job_id -> JobRecord
const jobOrder = []; // newest first
const jobCompletionWaiters = new Map(); // job_id -> Array<(job) => void>
const activeKillers = new Map(); // job_id -> () => void
const pendingQueue = []; // Array<{ job_id, req }>

const sessionsMeta = new Map(); // session_key -> DurableSessionRecord
const warmAgyHosts = new Map(); // session_key -> AgyWarmHost
const busySessionKeys = new Set(); // session_key currently running a turn

let runningTotal = 0;
let runningCodex = 0;
let totalExecuted = 0;
let totalWarmHits = 0;
let totalCacheReadTokens = 0;

function isPidAlive(pid) {
  if (!Number.isFinite(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return err?.code === "EPERM";
  }
}

function forceKillPidBestEffort(pid) {
  if (!isPidAlive(pid)) return true;
  try {
    if (process.platform === "win32") {
      execFileSync("taskkill", ["/PID", String(pid), "/T", "/F"], { windowsHide: true, stdio: "ignore", timeout: 3000 });
    } else {
      process.kill(pid, "SIGKILL");
    }
  } catch {}
  return !isPidAlive(pid);
}

function loadDurableStoresOnBoot() {
  const savedJobs = readJsonSafe(JOBS_PATH, { jobs: [] });
  let dirtyJobs = false;
  for (const j of Array.isArray(savedJobs.jobs) ? savedJobs.jobs : []) {
    if (!j || !j.job_id) continue;
    // Honest boot recovery (V25-LOW-03): verify any persisted child PID is dead before marking CANCELLED/process_exited!
    if (j.status === "CANCEL_REQUESTED") {
      const pid = Number(j.pid || 0);
      const exited = pid > 0 ? forceKillPidBestEffort(pid) : true;
      if (exited) {
        j.status = "CANCELLED";
        j.activity_state = "cancelled";
        j.process_exited = true;
        j.pid = null;
        j.error = j.error || "Tác vụ đã kết thúc do daemon khởi động lại sau lệnh hủy.";
        j.finished_at = nowStr();
        j.updated_at = j.finished_at;
        dirtyJobs = true;
      } else {
        j.process_exited = false;
        j.updated_at = nowStr();
        dirtyJobs = true;
      }
    } else if (j.status === "RUNNING" || j.status === "QUEUED") {
      const pid = Number(j.pid || 0);
      if (pid > 0) forceKillPidBestEffort(pid);
      j.status = "FAILED";
      j.activity_state = "failed";
      j.process_exited = true;
      j.pid = null;
      j.error = "NextAI Local Daemon đã khởi động lại trước khi tác vụ hoàn tất.";
      j.finished_at = nowStr();
      j.updated_at = j.finished_at;
      dirtyJobs = true;
    }
    jobsMap.set(j.job_id, j);
    jobOrder.push(j.job_id);
  }
  totalExecuted = Number(savedJobs.total_executed || 0);
  totalWarmHits = Number(savedJobs.total_warm_hits || 0);
  totalCacheReadTokens = Number(savedJobs.total_cache_read_tokens || 0);

  const savedSessions = readJsonSafe(SESSIONS_PATH, { sessions: [] });
  let dirtySessions = false;
  for (const s of Array.isArray(savedSessions.sessions) ? savedSessions.sessions : []) {
    if (!s || !s.session_key) continue;
    // Previous live child processes do not survive a daemon restart, but native_session_id DOES!
    if (s.state === "WARM_IDLE" || s.state === "BUSY") {
      s.state = s.native_session_id ? "HIBERNATED" : "EXITED";
      s.pid = null;
      if (s.state === "HIBERNATED" && !s.hibernated_at) s.hibernated_at = nowStr();
      dirtySessions = true;
    }
    sessionsMeta.set(s.session_key, s);
  }

  if (dirtyJobs) persistJobsStore();
  if (dirtySessions) persistSessionsStore();
}

function persistJobsStore() {
  while (jobOrder.length > MAX_STORED_JOBS) {
    const oldId = jobOrder.pop();
    if (oldId && !activeKillers.has(oldId)) {
      jobsMap.delete(oldId);
    }
  }
  const jobs = jobOrder.map((id) => jobsMap.get(id)).filter(Boolean);
  writeJsonAtomic(JOBS_PATH, {
    schema_version: "2.0.0",
    daemon_pid: process.pid,
    updated_at: nowStr(),
    total_executed: totalExecuted,
    total_warm_hits: totalWarmHits,
    total_cache_read_tokens: totalCacheReadTokens,
    jobs,
  });
}

function persistSessionsStore() {
  const sessions = Array.from(sessionsMeta.values()).sort((a, b) =>
    String(b.last_active_at || "").localeCompare(String(a.last_active_at || ""))
  );
  writeJsonAtomic(SESSIONS_PATH, {
    schema_version: "2.0.0",
    daemon_pid: process.pid,
    updated_at: nowStr(),
    sessions,
  });
}

function getDerivedHealthPayload(status = "ONLINE") {
  const activeJobs = [];
  const queuedJobs = [];
  for (const id of jobOrder) {
    const j = jobsMap.get(id);
    if (!j) continue;
    if (j.status === "RUNNING") {
      activeJobs.push({
        job_id: j.job_id,
        scope: j.scope,
        kind: j.kind,
        cli_tool: j.cli_tool,
        model: j.model,
        effort: j.effort,
        session_key: j.session_key,
        started_at: j.started_at,
        elapsed_ms: j.started_ms ? Date.now() - j.started_ms : 0,
        meta: j.meta || {},
      });
    } else if (j.status === "QUEUED") {
      queuedJobs.push({
        job_id: j.job_id,
        scope: j.scope,
        kind: j.kind,
        cli_tool: j.cli_tool,
        model: j.model,
        session_key: j.session_key,
        created_at: j.created_at,
      });
    }
  }

  let warmCount = 0;
  let busySessionsCount = 0;
  let hibernatedCount = 0;
  const sessionsSummary = [];
  for (const s of sessionsMeta.values()) {
    if (s.state === "WARM_IDLE") warmCount++;
    else if (s.state === "BUSY") busySessionsCount++;
    else if (s.state === "HIBERNATED") hibernatedCount++;
    sessionsSummary.push({
      session_key: s.session_key,
      scope: s.scope,
      cli_tool: s.cli_tool,
      model: s.model,
      state: s.state,
      native_session_id: s.native_session_id || "",
      turns_count: s.turns_count || 0,
      warm_hits: s.warm_hits || 0,
      cache_read_tokens_total: s.cache_read_tokens_total || 0,
      pid: s.pid || null,
      last_active_at: s.last_active_at || "",
      hibernated_at: s.hibernated_at || "",
    });
  }

  return {
    ok: status === "ONLINE",
    status,
    daemon: "nextai-local-daemon",
    architecture: "durable-session-host-v2",
    pid: process.pid,
    host: HOST,
    port: PORT,
    hostname: os.hostname(),
    group_root: GROUP_ROOT,
    started_at: STARTED_AT,
    heartbeat_at: nowStr(),
    heartbeat_ms: Date.now(),
    uptime_sec: Math.round(process.uptime()),
    active_jobs_count: activeJobs.length,
    queued_jobs_count: queuedJobs.length,
    active_jobs: activeJobs,
    queued_jobs: queuedJobs,
    warm_sessions_count: warmCount + busySessionsCount,
    hibernated_sessions_count: hibernatedCount,
    sessions: sessionsSummary,
    total_executed: totalExecuted,
    total_warm_hits: totalWarmHits,
    total_cache_read_tokens: totalCacheReadTokens,
    hibernate_idle_sec: Math.round(HIBERNATE_IDLE_MS / 1000),
  };
}

function writeState(status = "ONLINE") {
  writeJsonAtomic(STATE_PATH, getDerivedHealthPayload(status));
}

function upsertSessionMeta(sessionKey, patch) {
  if (!sessionKey) return null;
  const existing = sessionsMeta.get(sessionKey) || {
    session_key: sessionKey,
    scope: patch.scope || "",
    cli_tool: patch.cli_tool || "agy",
    model: patch.model || "",
    effort: patch.effort || "",
    permission_mode: patch.permission_mode || "full-access",
    cwd: patch.cwd || GROUP_ROOT,
    native_session_id: "",
    state: "WARM_IDLE",
    turns_count: 0,
    warm_hits: 0,
    cache_read_tokens_total: 0,
    pid: null,
    created_at: nowStr(),
    last_active_at: nowStr(),
    last_active_ms: Date.now(),
    hibernated_at: "",
  };
  const next = { ...existing, ...patch };
  sessionsMeta.set(sessionKey, next);
  persistSessionsStore();
  return next;
}

/* ============================================================================
   PERSISTENT WARM AGY SESSION HOST (`--input-format stream-json`)
   ============================================================================ */

class AgyWarmHost {
  constructor({ sessionKey, binPath, model, permissionMode, cwd, resumeConvId }) {
    this.sessionKey = sessionKey;
    this.binPath = binPath;
    this.model = model;
    this.permissionMode = permissionMode;
    this.cwd = cwd;
    this.resumeConvId = resumeConvId || "";
    this.conversationId = resumeConvId || "";
    this.child = null;
    this.stdoutBuf = "";
    this.stderrBuf = "";
    this.closed = false;
    this.busy = false;
    this.currentTurn = null;
    this.lastActivityMs = Date.now();
  }

  start() {
    const args = [
      "--model",
      this.model,
      "--disable-slash-commands",
      "--input-format",
      "stream-json",
      "--output-format",
      "stream-json",
    ];
    if (this.resumeConvId) {
      args.push("--conversation", this.resumeConvId);
    }
    if (this.permissionMode === "full-access") {
      args.push("--dangerously-skip-permissions");
    } else if (this.permissionMode === "read-only") {
      args.push("--mode", "plan");
    } else {
      args.push("--mode", "accept-edits");
    }

    this.child = spawn(this.binPath, args, {
      cwd: this.cwd && fs.existsSync(this.cwd) ? this.cwd : os.tmpdir(),
      shell: false,
      windowsHide: true,
    });

    this.child.stdout?.on("data", (chunk) => {
      this.stdoutBuf += chunk.toString("utf-8");
      let nlIdx;
      while ((nlIdx = this.stdoutBuf.indexOf("\n")) !== -1) {
        const line = this.stdoutBuf.slice(0, nlIdx).trim();
        this.stdoutBuf = this.stdoutBuf.slice(nlIdx + 1);
        if (!line) continue;
        this._handleJsonLine(line);
      }
    });

    this.child.stderr?.on("data", (chunk) => {
      this.stderrBuf += chunk.toString("utf-8");
      if (this.stderrBuf.length > 8000) this.stderrBuf = this.stderrBuf.slice(-4000);
    });

    this.child.on("error", (err) => {
      this._handleExit(-1, err.message);
    });

    this.child.on("close", (code) => {
      this._handleExit(code ?? 1, "");
    });
  }

  isAlive() {
    return Boolean(this.child && !this.closed && this.child.exitCode === null && !this.child.killed);
  }

  _handleJsonLine(line) {
    let obj;
    try {
      obj = JSON.parse(line);
    } catch {
      return;
    }
    if (obj?.conversation_id && !this.conversationId) {
      this.conversationId = String(obj.conversation_id);
    }
    if (obj?.event === "init" && obj?.conversation_id) {
      this.conversationId = String(obj.conversation_id);
      upsertSessionMeta(this.sessionKey, {
        native_session_id: this.conversationId,
        pid: this.child?.pid || null,
      });
    }
    if (obj?.event === "result" && this.currentTurn) {
      const turn = this.currentTurn;
      this.currentTurn = null;
      this.busy = false;
      this.lastActivityMs = Date.now();
      clearTimeout(turn.timer);

      const res = obj.result || {};
      if (res.conversation_id) {
        this.conversationId = String(res.conversation_id);
      }
      const status = String(res.status || "").toUpperCase();
      const responseText = String(res.response || "").trim();
      const usage = res.usage || {};

      if (status === "SUCCESS" && responseText) {
        turn.resolve({
          ok: true,
          text: responseText,
          conversationId: this.conversationId,
          usage,
          numTurns: Number(res.num_turns || 1),
        });
      } else {
        turn.resolve({
          ok: false,
          error: cleanCliError(res.error || this.stderrBuf, responseText, `agy status=${status || "ERROR"}`),
          conversationId: this.conversationId,
          usage,
        });
      }
    }
  }

  _handleExit(code, errMsg) {
    this.closed = true;
    warmAgyHosts.delete(this.sessionKey);
    if (this.currentTurn) {
      const turn = this.currentTurn;
      this.currentTurn = null;
      this.busy = false;
      clearTimeout(turn.timer);
      if (turn.cancelled) {
        turn.resolve({
          ok: false,
          cancelled: true,
          process_exited: true,
          exit_code: code,
          error: "Chủ tịch đã dừng phiên trả lời.",
          conversationId: this.conversationId,
        });
      } else {
        turn.resolve({
          ok: false,
          error: cleanCliError(errMsg || this.stderrBuf, "", `agy warm host exited (${code})`),
          conversationId: this.conversationId,
        });
      }
    }
    const meta = sessionsMeta.get(this.sessionKey);
    if (meta) {
      upsertSessionMeta(this.sessionKey, {
        state: this.conversationId ? "HIBERNATED" : "EXITED",
        native_session_id: this.conversationId || meta.native_session_id || "",
        pid: null,
        hibernated_at: this.conversationId ? nowStr() : meta.hibernated_at,
      });
    }
  }

  runTurn(promptText, timeoutMs, onCancelReady) {
    if (!this.isAlive()) {
      return Promise.resolve({ ok: false, error: "Warm agy host is not alive", needRespawn: true });
    }
    this.busy = true;
    this.lastActivityMs = Date.now();
    this.stderrBuf = "";

    return new Promise((resolve) => {
      const turn = {
        resolve,
        cancelled: false,
        timer: setTimeout(() => {
          if (this.currentTurn === turn) {
            this.currentTurn = null;
            this.busy = false;
            this.kill("SIGKILL");
            resolve({
              ok: false,
              error: `Timeout sau ${Math.round(timeoutMs / 1000)}s khi gọi agy/${this.model}`,
              conversationId: this.conversationId,
            });
          }
        }, timeoutMs),
      };
      this.currentTurn = turn;

      if (typeof onCancelReady === "function") {
        onCancelReady(() => {
          turn.cancelled = true;
          this.kill("SIGKILL");
        });
      }

      try {
        const line = JSON.stringify({ event: "user", message: { role: "user", content: promptText } }) + "\n";
        this.child.stdin.write(line, "utf-8");
      } catch (err) {
        clearTimeout(turn.timer);
        this.currentTurn = null;
        this.busy = false;
        this.kill("SIGKILL");
        resolve({
          ok: false,
          error: err instanceof Error ? err.message : String(err),
          needRespawn: true,
        });
      }
    });
  }

  hibernate() {
    if (!this.isAlive()) {
      warmAgyHosts.delete(this.sessionKey);
      return false;
    }
    this.closed = true;
    warmAgyHosts.delete(this.sessionKey);
    try {
      this.child.stdin?.end();
    } catch {}
    const proc = this.child;
    setTimeout(() => {
      try {
        if (proc && proc.exitCode === null) proc.kill("SIGTERM");
      } catch {}
    }, 300).unref();
    upsertSessionMeta(this.sessionKey, {
      state: this.conversationId ? "HIBERNATED" : "EXITED",
      native_session_id: this.conversationId || sessionsMeta.get(this.sessionKey)?.native_session_id || "",
      pid: null,
      hibernated_at: nowStr(),
    });
    return true;
  }

  kill(signal = "SIGKILL") {
    this.closed = true;
    warmAgyHosts.delete(this.sessionKey);
    if (signal === "SIGKILL") {
      killChildProcessTree(this.child);
    } else {
      try {
        this.child?.kill(signal);
      } catch {}
    }
  }
}

/* ============================================================================
   ADAPTER 1: ANTIGRAVITY (`agy`) — WARM PERSISTENT HOST + ONE-SHOT JSON
   ============================================================================ */

async function execAgy({ jobId, model, effort, prompt, permissionMode, images, cwd, timeoutMs, sessionKey, persistSession, scope }) {
  const bin = await resolveBinary(["agy", "antigravity"]);
  if (!bin) {
    return { ok: false, error: "Không tìm thấy lệnh `agy` (Antigravity CLI) trên máy.", engine: `antigravity/${model}` };
  }

  const resolvedModel = resolveAgyModel(model, effort);
  const validImgs = (Array.isArray(images) ? images : []).filter((p) => p && fs.existsSync(p)).slice(0, 3);
  const promptWithImgs =
    validImgs.length > 0 && !validImgs.every((p) => prompt.includes(p))
      ? `${prompt}\n\n[Ảnh đính kèm trên đĩa cục bộ để đối chiếu]:\n${validImgs.map((p) => `- ${p}`).join("\n")}`
      : prompt;
  const limitMs = timeoutMs || 360000;
  const resolvedCwd = cwd && fs.existsSync(cwd) ? cwd : os.tmpdir();

  // PATH A: Persistent Warm Host (Chat scopes & long-lived sessions!)
  if (persistSession && sessionKey) {
    let host = warmAgyHosts.get(sessionKey);
    let wasWarmHit = false;
    let wasResumed = false;

    // If model or permission changed on this scope, retire old host cleanly
    if (host && (!host.isAlive() || host.model !== resolvedModel || host.permissionMode !== permissionMode)) {
      host.hibernate();
      host = null;
    }

    if (host && host.isAlive() && !host.busy) {
      wasWarmHit = true;
    } else {
      const saved = sessionsMeta.get(sessionKey);
      const canResume = Boolean(
        saved &&
          saved.cli_tool === "agy" &&
          saved.model === resolvedModel &&
          saved.permission_mode === permissionMode &&
          saved.native_session_id
      );
      host = new AgyWarmHost({
        sessionKey,
        binPath: bin,
        model: resolvedModel,
        permissionMode,
        cwd: resolvedCwd,
        resumeConvId: canResume ? saved.native_session_id : "",
      });
      host.start();
      warmAgyHosts.set(sessionKey, host);
      wasResumed = canResume;
    }

    upsertSessionMeta(sessionKey, {
      scope: scope || sessionKey,
      cli_tool: "agy",
      model: resolvedModel,
      effort: effort || "",
      permission_mode: permissionMode,
      cwd: resolvedCwd,
      state: "BUSY",
      pid: host.child?.pid || null,
      last_active_at: nowStr(),
      last_active_ms: Date.now(),
      hibernated_at: "",
    });
    writeState("ONLINE");

    let res = await host.runTurn(promptWithImgs, limitMs, (killer) => {
      registerJobKiller(jobId, killer, host.child?.pid ?? null);
    });

    // If resuming an expired/stale native conversation failed, auto-recover once with a fresh warm host!
    if (!res.ok && !res.cancelled && wasResumed) {
      host.kill("SIGKILL");
      const freshHost = new AgyWarmHost({
        sessionKey,
        binPath: bin,
        model: resolvedModel,
        permissionMode,
        cwd: resolvedCwd,
        resumeConvId: "",
      });
      freshHost.start();
      warmAgyHosts.set(sessionKey, freshHost);
      wasResumed = false;
      wasWarmHit = false;
      res = await freshHost.runTurn(promptWithImgs, limitMs, (killer) => {
        registerJobKiller(jobId, killer, freshHost.child?.pid ?? null);
      });
      host = freshHost;
    }

    if (jobId) activeKillers.delete(jobId);

    const prevMeta = sessionsMeta.get(sessionKey);
    const cacheRead = Number(res.usage?.cache_read_tokens || 0);
    if (res.ok) {
      if (wasWarmHit) totalWarmHits += 1;
      if (cacheRead > 0) totalCacheReadTokens += cacheRead;
      upsertSessionMeta(sessionKey, {
        native_session_id: res.conversationId || host.conversationId || prevMeta?.native_session_id || "",
        state: host.isAlive() ? "WARM_IDLE" : "HIBERNATED",
        pid: host.isAlive() ? host.child?.pid || null : null,
        turns_count: (prevMeta?.turns_count || 0) + 1,
        warm_hits: (prevMeta?.warm_hits || 0) + (wasWarmHit ? 1 : 0),
        cache_read_tokens_total: (prevMeta?.cache_read_tokens_total || 0) + cacheRead,
        last_active_at: nowStr(),
        last_active_ms: Date.now(),
      });
      const modeTag = wasWarmHit ? "Warm Session" : wasResumed ? "Resumed Session" : "Persistent Host";
      return {
        ok: true,
        text: res.text,
        engine: `antigravity/${resolvedModel} (${modeTag} · NextAI Daemon)`,
        native_session_id: res.conversationId || host.conversationId || "",
        warm_hit: wasWarmHit,
        resumed: wasResumed,
        usage: res.usage || null,
      };
    }

    if (prevMeta) {
      upsertSessionMeta(sessionKey, {
        state: host.isAlive() ? "WARM_IDLE" : host.conversationId ? "HIBERNATED" : "EXITED",
        pid: host.isAlive() ? host.child?.pid || null : null,
        last_active_at: nowStr(),
        last_active_ms: Date.now(),
      });
    }
    return {
      ok: false,
      cancelled: Boolean(res.cancelled),
      process_exited: Boolean(res.process_exited),
      exit_code: res.exit_code ?? null,
      error: res.error || "agy warm host error",
      engine: `antigravity/${resolvedModel}`,
    };
  }

  // PATH B: Isolated One-Shot Execution (Department tasks — clean context, structured JSON output!)
  const args = ["--model", resolvedModel, "--disable-slash-commands", "--output-format", "json"];
  if (permissionMode === "full-access") args.push("--dangerously-skip-permissions");
  else if (permissionMode === "read-only") args.push("--mode", "plan");
  else args.push("--mode", "accept-edits");

  let tmpPromptFile = "";
  // 21/12/2026 (ERR-043): MCP write tools (ads budget/status/campaign/audience) are NEVER allowed for department runs
  // that are not full-access — defence in depth on top of the MCP server's own confirm=true guards.
  const mcpWriteGuard = buildMcpWriteGuard(permissionMode);
  const effectivePrompt =
    permissionMode === "read-only"
      ? `[CHẾ ĐỘ RUNTIME READ-ONLY HEADLESS]: Không gọi công cụ shell/command/terminal và không ghi tệp trực tiếp (hệ thống Runtime Coordinator và Verifier sẽ tự động xuất tệp ra BUSINESS DATA/OUT và chạy kiểm chứng độc lập). Hãy trả lời trực tiếp bằng văn bản Markdown rõ ràng, đầy đủ, đúng yêu cầu bên dưới.\n\n${mcpWriteGuard}${promptWithImgs}`
      : `${mcpWriteGuard}${promptWithImgs}`;
  let cliPromptArg = effectivePrompt;
  if (effectivePrompt.length > 22000) {
    tmpPromptFile = path.join(os.tmpdir(), `nextai_agy_prompt_${Date.now()}_${Math.random().toString(36).slice(2, 6)}.txt`);
    fs.writeFileSync(tmpPromptFile, effectivePrompt, "utf-8");
    cliPromptArg = `Đọc toàn bộ yêu cầu & ngữ cảnh trong tệp "${tmpPromptFile}" rồi trả lời trực tiếp bằng tiếng Việt đúng yêu cầu.`;
  }
  args.push(`--print=${cliPromptArg}`);

  return await new Promise((resolve) => {
    const child = spawn(bin, args, { cwd: resolvedCwd, shell: false, windowsHide: true });
    let stdout = "";
    let stderr = "";
    let done = false;
    let cancelled = false;
    const cleanup = () => {
      if (tmpPromptFile) {
        try { if (fs.existsSync(tmpPromptFile)) fs.unlinkSync(tmpPromptFile); } catch {}
      }
    };
    if (jobId) {
      registerJobKiller(
        jobId,
        () => {
          cancelled = true;
          killChildProcessTree(child);
        },
        child.pid ?? null
      );
    }
    const timer = setTimeout(() => {
      if (!done) {
        done = true;
        if (jobId) activeKillers.delete(jobId);
        // ERR-044 (21/12/2026): kill the whole process tree, not just the spawned wrapper.
        killChildProcessTree(child);
        cleanup();
        resolve({
          ok: false,
          timed_out: true,
          error: `Timeout sau ${Math.round(limitMs / 1000)}s khi gọi agy/${resolvedModel} (tiến trình đã bị dừng toàn bộ cây)`,
          engine: `antigravity/${resolvedModel}`,
        });
      }
    }, limitMs);

    child.stdout?.on("data", (d) => { stdout += d.toString("utf-8"); });
    child.stderr?.on("data", (d) => { stderr += d.toString("utf-8"); });
    child.on("error", (err) => {
      if (!done) {
        done = true;
        clearTimeout(timer);
        if (jobId) activeKillers.delete(jobId);
        cleanup();
        resolve({ ok: false, error: err.message, engine: `antigravity/${resolvedModel}` });
      }
    });
    child.on("close", (code, signal) => {
      if (!done) {
        done = true;
        clearTimeout(timer);
        if (jobId) activeKillers.delete(jobId);
        cleanup();
        if (cancelled) {
          resolve({
            ok: false,
            cancelled: true,
            process_exited: true,
            exit_code: code,
            exit_signal: signal || null,
            error: "Chủ tịch đã dừng phiên trả lời.",
            engine: `antigravity/${resolvedModel}`,
          });
          return;
        }
        const out = stdout.trim();
        let parsed = null;
        try {
          parsed = JSON.parse(out);
        } catch {}
        if (parsed && parsed.status === "SUCCESS" && parsed.response) {
          const cacheRead = Number(parsed.usage?.cache_read_tokens || 0);
          if (cacheRead > 0) totalCacheReadTokens += cacheRead;
          resolve({
            ok: true,
            text: String(parsed.response).trim(),
            engine: `antigravity/${resolvedModel} (LIVE · NextAI Daemon)`,
            native_session_id: String(parsed.conversation_id || ""),
            usage: parsed.usage || null,
          });
          return;
        }
        if (code === 0 && out && !parsed) {
          resolve({ ok: true, text: out, engine: `antigravity/${resolvedModel} (LIVE · NextAI Daemon)` });
        } else {
          resolve({
            ok: false,
            error: cleanCliError(parsed?.error || stderr, out, `agy exit code ${code}`),
            engine: `antigravity/${resolvedModel}`,
          });
        }
      }
    });
  });
}

/* ============================================================================
   ADAPTER 2: OPENAI CODEX (`codex`) — WITH NATIVE SESSION CAPTURE & RESUME
   ============================================================================ */

async function runSingleCodexProcess({ jobId, bin, resolvedModel, safeEffort, sandbox, images, cwd, timeoutMs, prompt, resumeSessionId }) {
  const tmpOut = path.join(os.tmpdir(), `nextai_codex_${Date.now()}_${Math.random().toString(36).slice(2, 6)}.txt`);
  // HIGH-03: NEVER drop `--sandbox read-only` via `resume --all` when sandbox === "read-only"!
  const effectiveResumeId = sandbox === "read-only" ? "" : resumeSessionId;
  const codexArgs = effectiveResumeId
    ? ["exec", "resume", "--skip-git-repo-check", "--all", "-c", `model_reasoning_effort=${safeEffort}`, "-o", tmpOut]
    : ["exec", "--skip-git-repo-check", "--sandbox", sandbox, "-c", `model_reasoning_effort=${safeEffort}`, "-o", tmpOut];

  if (!effectiveResumeId && resolvedModel) {
    codexArgs.push("-m", resolvedModel);
  }
  for (const imgPath of Array.isArray(images) ? images.slice(0, 3) : []) {
    if (imgPath && fs.existsSync(imgPath)) {
      codexArgs.push("-i", imgPath);
    }
  }
  if (effectiveResumeId) {
    codexArgs.push(effectiveResumeId);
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
    let stdout = "";
    let stderr = "";
    let done = false;
    let cancelled = false;
    if (jobId) {
      registerJobKiller(
        jobId,
        () => {
          cancelled = true;
          killChildProcessTree(child);
        },
        child.pid ?? null
      );
    }
    let timedOut = false;
    const timer = setTimeout(() => {
      if (!done) {
        done = true;
        timedOut = true;
        if (jobId) activeKillers.delete(jobId);
        // ERR-044 (21/12/2026): child is `cmd.exe /c codex.cmd` — child.kill() only killed the wrapper and the real
        // codex process survived as an orphan, kept acting on the system and wrote its report nowhere visible.
        // Kill the WHOLE tree, and keep tmpOut so a late result can still be salvaged in the close handler.
        killChildProcessTree(child);
        resolve({
          ok: false,
          timed_out: true,
          error: `Timeout sau ${Math.round(timeoutMs / 1000)}s khi gọi codex/${resolvedModel || "default"} (tiến trình đã bị dừng toàn bộ cây)`,
          sessionId: "",
        });
      }
    }, timeoutMs);

    child.stdout?.on("data", (d) => { stdout += d.toString("utf-8"); });
    child.stderr?.on("data", (d) => { stderr += d.toString("utf-8"); });
    child.on("error", (err) => {
      if (!done) {
        done = true;
        clearTimeout(timer);
        if (jobId) activeKillers.delete(jobId);
        resolve({ ok: false, error: err.message, sessionId: "" });
      }
    });
    child.on("close", (code, signal) => {
      if (done && timedOut) {
        // Late exit after timeout: salvage whatever codex managed to write so the report is never silently lost.
        try {
          if (fs.existsSync(tmpOut)) {
            const late = fs.readFileSync(tmpOut, "utf-8").trim();
            // Persist FIRST; only delete the temp copy once the salvage succeeded (never destroy the only copy).
            const saved = late ? persistLateOutput(jobId, late, `codex/${resolvedModel || "default"}`) : true;
            if (saved) fs.unlinkSync(tmpOut);
            else console.warn(`[late-output] kept raw late output for manual recovery at ${tmpOut}`);
          }
        } catch (err) {
          console.warn(`[late-output] salvage error for job ${jobId || "?"}: ${String(err?.message || err)}`);
        }
        return;
      }
      if (!done) {
        done = true;
        clearTimeout(timer);
        if (jobId) activeKillers.delete(jobId);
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
        const mSid = stderr.match(/session id:\s*([0-9a-fA-F-]{8,})/i);
        const capturedSid = mSid ? mSid[1] : resumeSessionId || "";
        if (cancelled) {
          resolve({
            ok: false,
            cancelled: true,
            process_exited: true,
            exit_code: code,
            exit_signal: signal || null,
            error: "Chủ tịch đã dừng phiên trả lời.",
            sessionId: capturedSid,
          });
          return;
        }
        if (code === 0 && reply) {
          resolve({ ok: true, text: reply, sessionId: capturedSid });
        } else {
          resolve({ ok: false, error: cleanCliError(stderr, stdout, `codex exit code ${code}`), sessionId: capturedSid });
        }
      }
    });
    try {
      child.stdin?.write(prompt, "utf-8");
      child.stdin?.end();
    } catch {}
  });
}

async function execCodex({ jobId, model, effort, prompt, permissionMode, images, cwd, timeoutMs, sessionKey, persistSession, scope }) {
  prompt = `${buildMcpWriteGuard(permissionMode)}${prompt}`;
  const bin = await resolveBinary(["codex"]);
  if (!bin) return { ok: false, error: "Không tìm thấy lệnh `codex` (OpenAI Codex CLI) trên máy.", engine: `codex/${model}` };

  const resolvedModel = resolveCodexModel(model);
  const sandbox =
    permissionMode === "full-access"
      ? "danger-full-access"
      : permissionMode === "standard"
      ? "workspace-write"
      : "read-only";
  const safeEffort = ["low", "medium", "high", "xhigh"].includes(String(effort || "").toLowerCase())
    ? String(effort).toLowerCase()
    : "low";
  const limitMs = timeoutMs || 360000;

  let resumeSid = "";
  if (persistSession && sessionKey) {
    const saved = sessionsMeta.get(sessionKey);
    if (saved && saved.cli_tool === "codex" && saved.model === (resolvedModel || "default") && saved.native_session_id) {
      resumeSid = saved.native_session_id;
    }
    upsertSessionMeta(sessionKey, {
      scope: scope || sessionKey,
      cli_tool: "codex",
      model: resolvedModel || "default",
      effort: safeEffort,
      permission_mode: permissionMode,
      cwd: cwd || GROUP_ROOT,
      state: "BUSY",
      last_active_at: nowStr(),
      last_active_ms: Date.now(),
    });
  }

  let res = await runSingleCodexProcess({
    jobId,
    bin,
    resolvedModel,
    safeEffort,
    sandbox,
    images,
    cwd,
    timeoutMs: limitMs,
    prompt,
    resumeSessionId: resumeSid,
  });

  let actuallyResumed = Boolean(resumeSid && res.ok);
  if (!res.ok && !res.cancelled && resumeSid) {
    // Auto-recover if old Codex session UUID expired or couldn't resume
    res = await runSingleCodexProcess({
      jobId,
      bin,
      resolvedModel,
      safeEffort,
      sandbox,
      images,
      cwd,
      timeoutMs: limitMs,
      prompt,
      resumeSessionId: "",
    });
    actuallyResumed = false;
  }

  if (persistSession && sessionKey) {
    const prev = sessionsMeta.get(sessionKey);
    upsertSessionMeta(sessionKey, {
      native_session_id: res.sessionId || prev?.native_session_id || "",
      state: res.sessionId ? "HIBERNATED" : "EXITED",
      pid: null,
      turns_count: (prev?.turns_count || 0) + (res.ok ? 1 : 0),
      last_active_at: nowStr(),
      last_active_ms: Date.now(),
      hibernated_at: res.sessionId ? nowStr() : "",
    });
  }

  if (res.ok) {
    return {
      ok: true,
      text: res.text,
      engine: `codex/${resolvedModel || "default"} (${safeEffort}${actuallyResumed ? " · Resumed" : ""}) (LIVE · NextAI Daemon)`,
      native_session_id: res.sessionId || "",
      resumed: actuallyResumed,
    };
  }
  return {
    ok: false,
    cancelled: Boolean(res.cancelled),
    process_exited: Boolean(res.process_exited),
    exit_code: res.exit_code ?? null,
    exit_signal: res.exit_signal ?? null,
    error: res.error,
    engine: `codex/${resolvedModel || model}`,
  };
}

/* ============================================================================
   ADAPTER 3: CLAUDE CODE (`claude`) — CLEAN OAUTH ENV + NATIVE RESUME
   ============================================================================ */

async function execClaude({ jobId, model, effort, prompt, permissionMode, cwd, timeoutMs, sessionKey, persistSession, scope }) {
  prompt = `${buildMcpWriteGuard(permissionMode)}${prompt}`;
  const bin = await resolveBinary(["claude"]);
  if (!bin) return { ok: false, error: "Không tìm thấy lệnh `claude` (Claude Code CLI) trên máy.", engine: `claude/${model}` };

  const saved = persistSession && sessionKey ? sessionsMeta.get(sessionKey) : null;
  const resumeSid = saved && saved.cli_tool === "claude" && saved.model === model && saved.native_session_id ? saved.native_session_id : "";

  const args = ["-p", "--output-format", "json"];
  if (model) args.push("--model", model);
  if (effort && ["low", "medium", "high"].includes(String(effort).toLowerCase())) {
    args.push("--effort", String(effort).toLowerCase());
  }
  if (resumeSid) args.push("--resume", resumeSid);
  if (permissionMode === "full-access") {
    args.push("--dangerously-skip-permissions");
  } else if (permissionMode === "read-only") {
    args.push("--permission-mode", "plan");
  }

  const isCmd = /\.cmd$/i.test(bin);
  const spawnCmd = isCmd ? "cmd.exe" : bin;
  const spawnArgs = isCmd ? ["/c", bin, ...args] : args;
  const limitMs = timeoutMs || 360000;

  // Strip ANTHROPIC_API_KEY so stale OS/User env keys never block Claude Code OAuth login
  const cleanEnv = { ...process.env };
  delete cleanEnv.ANTHROPIC_API_KEY;

  return await new Promise((resolve) => {
    const child = spawn(spawnCmd, spawnArgs, {
      cwd: cwd && fs.existsSync(cwd) ? cwd : os.tmpdir(),
      env: cleanEnv,
      shell: false,
      windowsHide: true,
    });
    let stdout = "";
    let stderr = "";
    let done = false;
    let cancelled = false;
    if (jobId) {
      registerJobKiller(
        jobId,
        () => {
          cancelled = true;
          killChildProcessTree(child);
        },
        child.pid ?? null
      );
    }
    const timer = setTimeout(() => {
      if (!done) {
        done = true;
        if (jobId) activeKillers.delete(jobId);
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
        if (jobId) activeKillers.delete(jobId);
        resolve({ ok: false, error: err.message, engine: `claude/${model}` });
      }
    });
    child.on("close", (code, signal) => {
      if (!done) {
        done = true;
        clearTimeout(timer);
        if (jobId) activeKillers.delete(jobId);
        if (cancelled) {
          resolve({
            ok: false,
            cancelled: true,
            process_exited: true,
            exit_code: code,
            exit_signal: signal || null,
            error: "Chủ tịch đã dừng phiên trả lời.",
            engine: `claude/${model}`,
          });
          return;
        }
        const out = stdout.trim();
        let parsed = null;
        try { parsed = JSON.parse(out); } catch {}
        const resultText = parsed ? String(parsed.result || "").trim() : out;
        const capturedSid = parsed ? String(parsed.session_id || "") : "";
        const badAuthOrBilling = /invalid api key|credit balance is too low|unauthorized|please run.*login/i.test(`${resultText} ${out} ${stderr}`);
        if (code === 0 && resultText && !badAuthOrBilling && !parsed?.is_error) {
          if (persistSession && sessionKey && capturedSid) {
            const prev = sessionsMeta.get(sessionKey);
            upsertSessionMeta(sessionKey, {
              scope: scope || sessionKey,
              cli_tool: "claude",
              model,
              effort: effort || "",
              permission_mode: permissionMode,
              cwd: cwd || GROUP_ROOT,
              native_session_id: capturedSid,
              state: "HIBERNATED",
              pid: null,
              turns_count: (prev?.turns_count || 0) + 1,
              last_active_at: nowStr(),
              last_active_ms: Date.now(),
              hibernated_at: nowStr(),
            });
          }
          resolve({
            ok: true,
            text: resultText,
            engine: `claude/${model}${resumeSid ? " (Resumed)" : ""} (LIVE · NextAI Daemon)`,
            native_session_id: capturedSid,
            resumed: Boolean(resumeSid),
          });
        } else {
          resolve({ ok: false, error: cleanCliError(stderr, resultText || out, `claude exit code ${code}`), engine: `claude/${model}` });
        }
      }
    });
    try {
      child.stdin?.write(prompt, "utf-8");
      child.stdin?.end();
    } catch {}
  });
}

/* ============================================================================
   DURABLE JOB QUEUE & CONCURRENCY SCHEDULER
   ============================================================================ */

function notifyJobComplete(job) {
  const waiters = jobCompletionWaiters.get(job.job_id);
  if (waiters) {
    jobCompletionWaiters.delete(job.job_id);
    for (const fn of waiters) {
      try { fn(job); } catch {}
    }
  }
}

function waitForJob(jobId) {
  const existing = jobsMap.get(jobId);
  if (existing && ["COMPLETED", "FAILED", "CANCELLED"].includes(existing.status)) {
    return Promise.resolve(existing);
  }
  return new Promise((resolve) => {
    const arr = jobCompletionWaiters.get(jobId) || [];
    arr.push(resolve);
    jobCompletionWaiters.set(jobId, arr);
  });
}

function enqueueDurableJob(reqBody) {
  const jobId = String(reqBody.job_id || `JOB-${Date.now().toString(36).toUpperCase()}-${Math.random().toString(36).slice(2, 5).toUpperCase()}`);
  const cliTool = String(reqBody.cli_tool || "agy").toLowerCase();
  const model = String(reqBody.model || "gemini-4-neon-xhigh");
  const effort = String(reqBody.effort || "medium");
  const permissionMode = String(reqBody.permission_mode || "full-access");
  const scope = String(reqBody.scope || reqBody.meta?.scope || "");
  const kind = String(reqBody.kind || (scope ? "chat" : "task"));
  const persistSession = Boolean(reqBody.persist_session);
  const sessionKey = String(reqBody.session_key || (persistSession && scope ? `${kind}:${scope}` : ""));

  const job = {
    job_id: jobId,
    scope,
    kind,
    session_key: sessionKey,
    persist_session: persistSession,
    cli_tool: cliTool,
    model,
    effort,
    permission_mode: permissionMode,
    status: "QUEUED",
    activity_state: "queued",
    pid: null,
    engine: `${cliTool}/${model}`,
    native_session_id: "",
    warm_hit: false,
    resumed: false,
    usage: null,
    result_text: "",
    error: "",
    created_at: nowStr(),
    started_at: "",
    started_ms: 0,
    updated_at: nowStr(),
    finished_at: "",
    elapsed_ms: 0,
    meta: reqBody.meta && typeof reqBody.meta === "object" ? reqBody.meta : {},
  };

  jobsMap.set(jobId, job);
  const oldIdx = jobOrder.indexOf(jobId);
  if (oldIdx !== -1) jobOrder.splice(oldIdx, 1);
  jobOrder.unshift(jobId);
  persistJobsStore();
  writeState("ONLINE");

  pendingQueue.push({
    job_id: jobId,
    req: {
      jobId,
      cliTool,
      model,
      effort,
      permissionMode,
      prompt: String(reqBody.prompt || ""),
      images: Array.isArray(reqBody.images) ? reqBody.images : [],
      cwd: String(reqBody.cwd || GROUP_ROOT),
      timeoutMs: Number(reqBody.timeout_ms || 360000),
      sessionKey,
      persistSession,
      scope,
    },
  });

  pumpQueue();
  return job;
}

function pumpQueue() {
  if (runningTotal >= MAX_CONCURRENT_TOTAL) return;
  for (let i = 0; i < pendingQueue.length; i++) {
    if (runningTotal >= MAX_CONCURRENT_TOTAL) break;
    const item = pendingQueue[i];
    const job = jobsMap.get(item.job_id);
    if (!job || job.status !== "QUEUED") {
      pendingQueue.splice(i, 1);
      i--;
      continue;
    }
    if (item.req.cliTool === "codex" && runningCodex >= MAX_CONCURRENT_CODEX) continue;
    if (item.req.sessionKey && busySessionKeys.has(item.req.sessionKey)) continue;

    pendingQueue.splice(i, 1);
    i--;
    startJobExecution(job, item.req);
  }
}

async function startJobExecution(job, req) {
  runningTotal += 1;
  if (req.cliTool === "codex") runningCodex += 1;
  if (req.sessionKey) busySessionKeys.add(req.sessionKey);

  job.status = "RUNNING";
  job.activity_state = "active";
  job.started_at = nowStr();
  job.started_ms = Date.now();
  job.updated_at = job.started_at;
  persistJobsStore();
  writeState("ONLINE");

  let result;
  try {
    if (job.status === "CANCEL_REQUESTED") {
      result = {
        ok: false,
        cancelled: true,
        process_exited: true,
        exit_code: null,
        exit_signal: null,
        error: "Chủ tịch đã dừng phiên trả lời trước khi khởi chạy tiến trình.",
        engine: `${req.cliTool}/${req.model}`,
      };
    } else if (req.cliTool === "codex") {
      result = await execCodex(req);
    } else if (req.cliTool === "claude") {
      result = await execClaude(req);
    } else {
      result = await execAgy(req);
    }
  } catch (err) {
    result = { ok: false, error: err instanceof Error ? err.message : String(err), engine: `${req.cliTool}/${req.model}` };
  } finally {
    runningTotal = Math.max(0, runningTotal - 1);
    if (req.cliTool === "codex") runningCodex = Math.max(0, runningCodex - 1);
    if (req.sessionKey) busySessionKeys.delete(req.sessionKey);
    activeKillers.delete(job.job_id);
    job.pid = null;
  }

  // v2.4 Finding #5: Transition CANCEL_REQUESTED -> CANCELLED ONLY HERE after child process has actually exited!
  if (job.status !== "CANCELLED") {
    const cancelWasRequested = job.status === "CANCEL_REQUESTED";
    job.finished_at = nowStr();
    job.updated_at = job.finished_at;
    job.elapsed_ms = job.started_ms ? Date.now() - job.started_ms : 0;
    job.engine = result.engine || job.engine;
    job.native_session_id = result.native_session_id || "";
    job.warm_hit = Boolean(result.warm_hit);
    job.resumed = Boolean(result.resumed);
    job.usage = result.usage || null;
    job.process_exited = true;
    job.exit_code = result.exit_code ?? null;
    job.exit_signal = result.exit_signal ?? null;
    // HIGH-06 / AC-07: Check natural completion (`result.ok && !result.cancelled`) BEFORE `cancelWasRequested`
    // so a late cancel arriving right as the CLI finishes NEVER erases a real COMPLETED result!
    if (result.ok && !result.cancelled) {
      job.status = "COMPLETED";
      job.activity_state = "completed";
      job.result_text = result.text || "";
      job.error = "";
    } else if (result.cancelled || cancelWasRequested) {
      job.status = "CANCELLED";
      job.activity_state = "cancelled";
      job.error = result.error || "Chủ tịch đã dừng phiên trả lời.";
    } else {
      job.status = "FAILED";
      job.activity_state = "failed";
      job.error = result.error || "CLI execution failed";
    }
  }

  totalExecuted += 1;
  persistJobsStore();
  writeState("ONLINE");
  notifyJobComplete(job);
  setImmediate(pumpQueue);
}

function cancelJobById(targetId) {
  if (targetId) {
    const job = jobsMap.get(targetId);
    // 0. Already terminal — return truthful terminal status without pretending to cancel!
    if (job && ["COMPLETED", "FAILED", "CANCELLED"].includes(job.status)) {
      return {
        cancelled: job.status === "CANCELLED",
        accepted: false,
        process_exited: true,
        already_finished: job.status !== "CANCELLED",
        status: job.status,
      };
    }

    // 1. Pre-spawn queued job: safe to mark CANCELLED immediately because no child process was spawned!
    const qIdx = pendingQueue.findIndex((x) => x.job_id === targetId);
    if (qIdx !== -1) {
      pendingQueue.splice(qIdx, 1);
      if (job) {
        job.status = "CANCELLED";
        job.activity_state = "cancelled";
        job.process_exited = true;
        job.error = "Chủ tịch đã dừng phiên trả lời (chưa khởi chạy).";
        job.finished_at = nowStr();
        job.updated_at = job.finished_at;
        job.elapsed_ms = 0;
        notifyJobComplete(job);
      }
      persistJobsStore();
      writeState("ONLINE");
      return {
        cancelled: true,
        accepted: true,
        process_exited: true,
        already_finished: false,
        status: "CANCELLED",
      };
    }

    // 2. Active running process: signal kill and mark CANCEL_REQUESTED (NOT CANCELLED until process exits!)
    const killer = activeKillers.get(targetId);
    if (killer || (job && (job.status === "RUNNING" || job.status === "CANCEL_REQUESTED"))) {
      if (job) {
        job.status = "CANCEL_REQUESTED";
        job.activity_state = "stopping";
        job.process_exited = false;
        job.cancel_requested_at = job.cancel_requested_at || nowStr();
        job.updated_at = nowStr();
      }
      if (killer) {
        try {
          killer();
        } catch {}
      }
      persistJobsStore();
      writeState("ONLINE");
      return {
        cancelled: false,
        accepted: true,
        process_exited: false,
        already_finished: false,
        status: "CANCEL_REQUESTED",
      };
    }

    return {
      cancelled: false,
      accepted: false,
      process_exited: false,
      already_finished: false,
      status: "NOT_FOUND",
    };
  }

  // Cancel all: queued jobs terminate immediately; running jobs enter CANCEL_REQUESTED until child closes!
  let anyStillRunning = false;
  let anyAccepted = false;
  let anyCancelledQueued = false;

  for (const [k, killer] of activeKillers.entries()) {
    const j = jobsMap.get(k);
    if (j && (j.status === "RUNNING" || j.status === "CANCEL_REQUESTED")) {
      j.status = "CANCEL_REQUESTED";
      j.activity_state = "stopping";
      j.process_exited = false;
      j.cancel_requested_at = j.cancel_requested_at || nowStr();
      j.updated_at = nowStr();
      anyStillRunning = true;
      anyAccepted = true;
    }
    try {
      killer();
    } catch {}
  }
  while (pendingQueue.length > 0) {
    const it = pendingQueue.pop();
    const j = jobsMap.get(it.job_id);
    if (j && j.status === "QUEUED") {
      j.status = "CANCELLED";
      j.activity_state = "cancelled";
      j.process_exited = true;
      j.finished_at = nowStr();
      j.updated_at = j.finished_at;
      notifyJobComplete(j);
      anyCancelledQueued = true;
      anyAccepted = true;
    }
  }
  persistJobsStore();
  writeState("ONLINE");
  return {
    cancelled: anyCancelledQueued && !anyStillRunning,
    accepted: anyAccepted,
    process_exited: !anyStillRunning,
    already_finished: false,
    status: anyStillRunning ? "CANCEL_REQUESTED" : anyCancelledQueued ? "CANCELLED" : "IDLE",
  };
}

/* ============================================================================
   AUTO-HIBERNATION SWEEPER (30s interval — saves RAM when chats go idle!)
   ============================================================================ */

function sweepIdleSessions(forceAll = false) {
  const now = Date.now();
  let count = 0;
  for (const [key, host] of warmAgyHosts.entries()) {
    if (host.busy) continue;
    if (forceAll || now - host.lastActivityMs >= HIBERNATE_IDLE_MS) {
      if (host.hibernate()) count++;
    }
  }
  if (count > 0) {
    writeState("ONLINE");
  }
  return count;
}

/* ============================================================================
   HTTP SERVER (127.0.0.1:4789 — LOOPBACK ONLY)
   ============================================================================ */

function readJsonBody(req) {
  return new Promise((resolve, reject) => {
    let raw = "";
    req.on("data", (chunk) => {
      raw += chunk.toString("utf-8");
      if (raw.length > 4 * 1024 * 1024) reject(new Error("Body quá lớn"));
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

loadDurableStoresOnBoot();

const server = http.createServer(async (req, res) => {
  res.setHeader("Content-Type", "application/json; charset=utf-8");
  const url = new URL(req.url || "/", `http://${HOST}:${PORT}`);

  if (req.method === "GET" && url.pathname === "/health") {
    const payload = getDerivedHealthPayload("ONLINE");
    writeJsonAtomic(STATE_PATH, payload);
    res.end(JSON.stringify(payload));
    return;
  }

  if (req.method === "GET" && url.pathname === "/sessions") {
    const payload = getDerivedHealthPayload("ONLINE");
    res.end(JSON.stringify({ ok: true, warm_sessions_count: payload.warm_sessions_count, hibernated_sessions_count: payload.hibernated_sessions_count, sessions: payload.sessions }));
    return;
  }

  if (req.method === "POST" && url.pathname === "/sessions/hibernate") {
    try {
      const body = await readJsonBody(req);
      const targetKey = String(body.session_key || "").trim();
      let hibernated = 0;
      if (targetKey) {
        const host = warmAgyHosts.get(targetKey);
        if (host && !host.busy && host.hibernate()) hibernated = 1;
      } else {
        hibernated = sweepIdleSessions(true);
      }
      res.end(JSON.stringify({ ok: true, hibernated, message: `Đã đưa ${hibernated} phiên rảnh vào ngủ đông (giữ nguyên ID nối phiên).` }));
    } catch (err) {
      res.statusCode = 500;
      res.end(JSON.stringify({ ok: false, error: err instanceof Error ? err.message : String(err) }));
    }
    return;
  }

  if (req.method === "POST" && url.pathname === "/sessions/reset") {
    try {
      const body = await readJsonBody(req);
      const targetKey = String(body.session_key || "").trim();
      const targetScope = String(body.scope || "").trim();
      let cleared = 0;
      for (const [key, meta] of Array.from(sessionsMeta.entries())) {
        if ((targetKey && key === targetKey) || (targetScope && meta.scope === targetScope) || (!targetKey && !targetScope)) {
          const host = warmAgyHosts.get(key);
          if (host) host.kill("SIGKILL");
          sessionsMeta.delete(key);
          cleared++;
        }
      }
      persistSessionsStore();
      writeState("ONLINE");
      res.end(JSON.stringify({ ok: true, cleared }));
    } catch (err) {
      res.statusCode = 500;
      res.end(JSON.stringify({ ok: false, error: err instanceof Error ? err.message : String(err) }));
    }
    return;
  }

  if (req.method === "GET" && url.pathname === "/jobs") {
    const limit = Math.min(80, Math.max(1, Number(url.searchParams.get("limit") || 30)));
    const jobs = jobOrder.slice(0, limit).map((id) => {
      const j = jobsMap.get(id);
      if (!j) return null;
      return {
        ...j,
        elapsed_ms: (j.status === "RUNNING" || j.status === "CANCEL_REQUESTED") && j.started_ms ? Date.now() - j.started_ms : j.elapsed_ms,
        result_preview: (j.result_text || "").slice(0, 220),
      };
    }).filter(Boolean);
    res.end(JSON.stringify({ ok: true, count: jobs.length, jobs }));
    return;
  }

  if (req.method === "GET" && url.pathname.startsWith("/jobs/")) {
    const jobId = decodeURIComponent(url.pathname.slice("/jobs/".length));
    const j = jobsMap.get(jobId);
    if (!j) {
      res.statusCode = 404;
      res.end(JSON.stringify({ ok: false, error: "Không tìm thấy job_id" }));
      return;
    }
    res.end(JSON.stringify({
      ok: true,
      job: {
        ...j,
        elapsed_ms: (j.status === "RUNNING" || j.status === "CANCEL_REQUESTED") && j.started_ms ? Date.now() - j.started_ms : j.elapsed_ms,
      },
    }));
    return;
  }

  if (req.method === "POST" && url.pathname === "/jobs/enqueue") {
    try {
      const body = await readJsonBody(req);
      const job = enqueueDurableJob(body);
      res.statusCode = 202;
      res.end(JSON.stringify({ ok: true, job_id: job.job_id, status: job.status, session_key: job.session_key, daemon_pid: process.pid }));
    } catch (err) {
      res.statusCode = 500;
      res.end(JSON.stringify({ ok: false, error: err instanceof Error ? err.message : String(err) }));
    }
    return;
  }

  if (req.method === "POST" && url.pathname.startsWith("/jobs/") && url.pathname.endsWith("/cancel")) {
    const jobId = decodeURIComponent(url.pathname.slice("/jobs/".length, -"/cancel".length));
    const cancelRes = cancelJobById(jobId);
    res.end(JSON.stringify({ ok: true, ...cancelRes, job_id: jobId }));
    return;
  }

  if (req.method === "POST" && url.pathname === "/cancel") {
    try {
      const body = await readJsonBody(req);
      const targetId = String(body.job_id || "").trim();
      const cancelRes = cancelJobById(targetId);
      res.end(JSON.stringify({ ok: true, ...cancelRes, job_id: targetId }));
    } catch (err) {
      res.statusCode = 500;
      res.end(JSON.stringify({ ok: false, error: err instanceof Error ? err.message : String(err) }));
    }
    return;
  }

  if (req.method === "POST" && url.pathname === "/exec") {
    try {
      const body = await readJsonBody(req);
      const job = enqueueDurableJob(body);
      const finalJob = await waitForJob(job.job_id);
      const ok = finalJob.status === "COMPLETED";
      res.statusCode = ok ? 200 : 502;
      res.end(JSON.stringify({
        ok,
        text: finalJob.result_text || "",
        engine: finalJob.engine,
        error: finalJob.error || "",
        cancelled: finalJob.status === "CANCELLED",
        job_id: finalJob.job_id,
        native_session_id: finalJob.native_session_id || "",
        warm_hit: Boolean(finalJob.warm_hit),
        resumed: Boolean(finalJob.resumed),
        usage: finalJob.usage || null,
        daemon_pid: process.pid,
      }));
    } catch (err) {
      res.statusCode = 500;
      res.end(JSON.stringify({ ok: false, error: err instanceof Error ? err.message : String(err) }));
    }
    return;
  }

  if (req.method === "POST" && url.pathname === "/shutdown") {
    sweepIdleSessions(true);
    for (const host of warmAgyHosts.values()) {
      host.hibernate();
    }
    writeState("OFFLINE");
    res.end(JSON.stringify({ ok: true, message: "NextAI Local Daemon v2 đã ngủ đông các phiên và tắt an toàn." }));
    setTimeout(() => process.exit(0), 150);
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
  setInterval(() => sweepIdleSessions(false), 30000).unref();
  console.log(`[NextAI Durable Session Daemon v2] ONLINE at http://${HOST}:${PORT} (PID ${process.pid})`);
});

const gracefulShutdown = () => {
  sweepIdleSessions(true);
  writeState("OFFLINE");
  process.exit(0);
};
process.on("SIGINT", gracefulShutdown);
process.on("SIGTERM", gracefulShutdown);
