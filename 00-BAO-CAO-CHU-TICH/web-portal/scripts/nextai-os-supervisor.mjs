#!/usr/bin/env node
/**
 * NextAI OS Auto-Start Supervisor & Watchdog Keepalive v1.0
 * =========================================================
 * Independent Windows OS-level supervisor (detached from any CLI / terminal / Paseo session):
 *  1. Starts & supervises ALL 7 core corporate services in dependency order:
 *     - MySQL 8.4.3 (127.0.0.1:3306)
 *     - MINHCHAU Durable Session Daemon (127.0.0.1:4789)
 *     - MINHCHAU Runtime Coordinator   (127.0.0.1:4790)
 *     - MINHCHAU Web Portal            (0.0.0.0:9999)
 *     - 1COMPANY Durable Session Daemon(127.0.0.1:4791)
 *     - 1COMPANY Runtime Coordinator   (127.0.0.1:4792)
 *     - 1COMPANY Web Portal            (0.0.0.0:3000)
 *  2. Auto-heals any crashed / hung service with backoff + rotating per-service logs.
 *  3. Keeps Paseo daemon reachable (127.0.0.1:6767) if installed.
 *  4. Active Watchdog Keepalive Loop (on boot + every 60s):
 *     - Calls POST /api/sync on boot so MySQL & JSON stay synchronized immediately after OS restart.
 *     - Calls POST /api/watchdog { action: "TICK_NOW" } every 60s on BOTH MINHCHAU (:9999) & 1COMPANY (:3000)
 *       so Watchdog (1h Ads scanner + 07:30 / 12:00 / 20:00 daily reports) NEVER sleeps!
 *
 * Modes:
 *  - (default)      Run foreground supervisor loop (spawned detached by VBS / Task Scheduler / --ensure-once)
 *  - --ensure-once  Single-instance launcher: if supervisor is already alive, exit 0 immediately;
 *                   otherwise spawn a detached hidden supervisor process and exit 0.
 *  - --status       Print live health JSON of supervisor + all 7 services + Watchdog heartbeats.
 *  - --stop         Gracefully stop running supervisor (leaves managed services unless --stop-all).
 */

import fs from "node:fs";
import http from "node:http";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { execFile, execFileSync, spawn } from "node:child_process";
import { fileURLToPath } from "node:url";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const ARGS = new Set(process.argv.slice(2));
const LOCAL_APP_DATA = process.env.LOCALAPPDATA || path.join(os.homedir(), "AppData", "Local");
const STATE_DIR = path.join(LOCAL_APP_DATA, "NextAI");
const LOG_DIR = path.join(STATE_DIR, "logs");
const LOCK_PATH = path.join(STATE_DIR, "os-supervisor.lock");
const STATUS_PATH = path.join(STATE_DIR, "supervisor-status.json");
const SUPERVISOR_LOG = path.join(LOG_DIR, "supervisor.log");

const MAX_LOG_BYTES = 5 * 1024 * 1024; // 5 MB per log file
const HEALTH_POLL_MS = 30_000;
const WATCHDOG_TICK_MS = 60_000;

function ensureDirs() {
  fs.mkdirSync(LOG_DIR, { recursive: true });
}

function nowVnStr() {
  const vn = new Date(Date.now() + 7 * 60 * 60 * 1000);
  const pad = (n) => String(n).padStart(2, "0");
  return `${vn.getUTCFullYear()}-${pad(vn.getUTCMonth() + 1)}-${pad(vn.getUTCDate())} ${pad(vn.getUTCHours())}:${pad(vn.getUTCMinutes())}:${pad(vn.getUTCSeconds())}`;
}

function rotateIfNeeded(filePath) {
  try {
    if (fs.existsSync(filePath) && fs.statSync(filePath).size > MAX_LOG_BYTES) {
      const bak = `${filePath}.1`;
      try {
        if (fs.existsSync(bak)) fs.unlinkSync(bak);
      } catch {}
      fs.renameSync(filePath, bak);
    }
  } catch {}
}

function logLine(msg) {
  ensureDirs();
  rotateIfNeeded(SUPERVISOR_LOG);
  const line = `[${nowVnStr()}] [PID:${process.pid}] ${msg}\n`;
  try {
    fs.appendFileSync(SUPERVISOR_LOG, line, "utf-8");
  } catch {}
  if (process.stdout.isTTY || ARGS.has("--verbose")) {
    try {
      process.stdout.write(line);
    } catch {}
  }
}

function isPidAlive(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return err?.code === "EPERM";
  }
}

function readJsonSafe(filePath, fallback = null) {
  try {
    if (!fs.existsSync(filePath)) return fallback;
    return JSON.parse(fs.readFileSync(filePath, "utf-8"));
  } catch {
    return fallback;
  }
}

function writeJsonAtomic(filePath, data) {
  ensureDirs();
  const tmp = `${filePath}.${process.pid}.${Date.now()}.tmp`;
  try {
    fs.writeFileSync(tmp, JSON.stringify(data, null, 2), "utf-8");
    fs.renameSync(tmp, filePath);
  } catch {
    try {
      fs.writeFileSync(filePath, JSON.stringify(data, null, 2), "utf-8");
    } catch {}
  } finally {
    try {
      if (fs.existsSync(tmp)) fs.unlinkSync(tmp);
    } catch {}
  }
}

function tcpProbe(host, port, timeoutMs = 2000) {
  return new Promise((resolve) => {
    let done = false;
    const finish = (ok) => {
      if (done) return;
      done = true;
      resolve(ok);
    };
    const sock = net.createConnection({ host, port });
    sock.setTimeout(timeoutMs);
    sock.on("connect", () => {
      sock.destroy();
      finish(true);
    });
    sock.on("timeout", () => {
      sock.destroy();
      finish(false);
    });
    sock.on("error", () => {
      sock.destroy();
      finish(false);
    });
  });
}

function httpProbe(url, opts = {}) {
  const { method = "GET", body = null, timeoutMs = 6000 } = opts;
  return new Promise((resolve) => {
    let done = false;
    const finish = (res) => {
      if (done) return;
      done = true;
      resolve(res);
    };
    try {
      const u = new URL(url);
      const payload = body !== null ? (typeof body === "string" ? body : JSON.stringify(body)) : null;
      const req = http.request(
        {
          hostname: u.hostname,
          port: u.port || (u.protocol === "https:" ? 443 : 80),
          path: `${u.pathname}${u.search}`,
          method,
          timeout: timeoutMs,
          headers: payload
            ? {
                "Content-Type": "application/json",
                "Content-Length": Buffer.byteLength(payload),
              }
            : {},
        },
        (res) => {
          let raw = "";
          res.setEncoding("utf-8");
          res.on("data", (c) => {
            if (raw.length < 4096) raw += c;
          });
          res.on("end", () => {
            finish({ ok: res.statusCode >= 200 && res.statusCode < 300, status: res.statusCode || 0, body: raw });
          });
        }
      );
      req.on("timeout", () => {
        req.destroy();
        finish({ ok: false, status: 0, error: "TIMEOUT" });
      });
      req.on("error", (err) => {
        finish({ ok: false, status: 0, error: err?.message || "ERR" });
      });
      if (payload) req.write(payload);
      req.end();
    } catch (err) {
      finish({ ok: false, status: 0, error: err?.message || "URL_ERR" });
    }
  });
}

function detectMysqlBinary() {
  const candidates = [
    process.env.NEXTAI_MYSQLD_BIN,
    "D:\\SetupC\\laragon\\bin\\mysql\\mysql-8.4.3-winx64\\bin\\mysqld.exe",
    "C:\\laragon\\bin\\mysql\\mysql-8.4.3-winx64\\bin\\mysqld.exe",
    "D:\\laragon\\bin\\mysql\\mysql-8.4.3-winx64\\bin\\mysqld.exe",
    "E:\\laragon\\bin\\mysql\\mysql-8.4.3-winx64\\bin\\mysqld.exe",
  ].filter(Boolean);

  for (const bin of candidates) {
    if (fs.existsSync(bin)) {
      const mysqlRoot = path.resolve(path.dirname(bin), "..");
      const myIni = path.join(mysqlRoot, "my.ini");
      return {
        bin,
        cwd: mysqlRoot,
        args: fs.existsSync(myIni) ? [`--defaults-file=${myIni}`] : [],
      };
    }
  }
  return null;
}

function buildServiceSpecs() {
  const specs = [];
  const mysql = detectMysqlBinary();
  if (mysql) {
    specs.push({
      id: "mysql-8.4",
      label: "MySQL 8.4.3 (Laragon)",
      port: 3306,
      probeType: "tcp",
      cmd: mysql.bin,
      args: mysql.args,
      cwd: mysql.cwd,
      env: {},
      waitAfterStartMs: 45_000,
      maxConsecutiveFailures: 6,
      requiredBeforePortals: true,
    });
  }

  const clusters = [
    {
      prefix: "minhchau",
      title: "MINHCHAU",
      groupRoot: "E:\\MINHCHAU",
      daemonPort: 4789,
      coordPort: 4790,
      portalPort: 9999,
    },
    {
      prefix: "1company",
      title: "1COMPANY",
      groupRoot: "F:\\1\\1COMPANY",
      daemonPort: 4791,
      coordPort: 4792,
      portalPort: 3000,
    },
  ];

  for (const c of clusters) {
    const portalDir = path.join(c.groupRoot, "00-BAO-CAO-CHU-TICH", "web-portal");
    const daemonScript = path.join(portalDir, "scripts", "nextai-daemon.mjs");
    const coordScript = path.join(portalDir, "scripts", "runtime-coordinator.mjs");
    const nextBin = path.join(portalDir, "node_modules", "next", "dist", "bin", "next");
    const buildId = path.join(portalDir, ".next", "BUILD_ID");

    if (fs.existsSync(daemonScript)) {
      specs.push({
        id: `${c.prefix}-daemon`,
        label: `${c.title} Durable Session Daemon`,
        cluster: c.prefix,
        role: "daemon",
        port: c.daemonPort,
        probeType: "http",
        probeUrl: `http://127.0.0.1:${c.daemonPort}/health`,
        cmd: process.execPath,
        args: [daemonScript],
        cwd: portalDir,
        env: {
          NEXTAI_DAEMON_PORT: String(c.daemonPort),
          NEXTAI_GROUP_ROOT: c.groupRoot,
        },
        waitAfterStartMs: 12_000,
      });
    }

    if (fs.existsSync(coordScript)) {
      specs.push({
        id: `${c.prefix}-coordinator`,
        label: `${c.title} Runtime Coordinator`,
        cluster: c.prefix,
        role: "coordinator",
        port: c.coordPort,
        probeType: "http",
        probeUrl: `http://127.0.0.1:${c.coordPort}/ready?require_backends=1`,
        cmd: process.execPath,
        args: [coordScript],
        cwd: portalDir,
        env: {
          NEXTAI_COORDINATOR_PORT: String(c.coordPort),
          NEXTAI_DAEMON_URL: `http://127.0.0.1:${c.daemonPort}`,
          NEXTAI_PORTAL_URL: `http://127.0.0.1:${c.portalPort}`,
          NEXTAI_GROUP_ROOT: c.groupRoot,
        },
        waitAfterStartMs: 15_000,
      });
    }

    if (fs.existsSync(nextBin) && fs.existsSync(buildId)) {
      specs.push({
        id: `${c.prefix}-portal`,
        label: `${c.title} Web Portal`,
        cluster: c.prefix,
        role: "portal",
        port: c.portalPort,
        probeType: "http",
        probeUrl: `http://127.0.0.1:${c.portalPort}/robots.txt`,
        syncUrl: `http://127.0.0.1:${c.portalPort}/api/sync`,
        watchdogUrl: `http://127.0.0.1:${c.portalPort}/api/watchdog`,
        cmd: process.execPath,
        args: [nextBin, "start", "-H", "0.0.0.0", "-p", String(c.portalPort)],
        cwd: portalDir,
        env: {
          PORT: String(c.portalPort),
          NEXTAI_GROUP_ROOT: c.groupRoot,
          NEXTAI_DAEMON_URL: `http://127.0.0.1:${c.daemonPort}`,
          NEXTAI_COORDINATOR_URL: `http://127.0.0.1:${c.coordPort}`,
        },
        waitAfterStartMs: 25_000,
      });
    }
  }

  return specs;
}

async function checkServiceHealth(spec) {
  if (spec.probeType === "tcp") {
    const ok = await tcpProbe("127.0.0.1", spec.port, 3000);
    return { ok, status: ok ? 200 : 0 };
  }
  return httpProbe(spec.probeUrl, { method: "GET", timeoutMs: 12_000 });
}

function killPidTree(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return;
  if (process.platform === "win32") {
    try {
      execFile("taskkill", ["/PID", String(pid), "/T", "/F"], { windowsHide: true }, () => {});
    } catch {}
  } else {
    try {
      process.kill(pid, "SIGTERM");
    } catch {}
  }
}

async function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

async function handleEnsureOnce() {
  ensureDirs();
  const lock = readJsonSafe(LOCK_PATH, null);
  if (lock?.pid && isPidAlive(Number(lock.pid))) {
    const msg = `NextAI OS Supervisor already running (PID ${lock.pid}, started ${lock.started_at || "unknown"}).`;
    logLine(`[ensure-once] ${msg}`);
    console.log(JSON.stringify({ ok: true, already_running: true, pid: lock.pid, started_at: lock.started_at }));
    process.exit(0);
  }

  // On Windows, delegate to `pythonw.exe nextai-silent-launcher.pyw` (GUI subsystem + CREATE_NO_WINDOW)
  // so ZERO console / conhost windows are ever created on screen!
  const pyLauncher = path.join(__dirname, "nextai-silent-launcher.pyw");
  const pythonwCandidates = ["C:\\Python314\\pythonw.exe", "C:\\Python313\\pythonw.exe", "C:\\Python312\\pythonw.exe"];
  const pythonwBin = process.platform === "win32" ? pythonwCandidates.find((p) => fs.existsSync(p)) : "";
  if (pythonwBin && fs.existsSync(pyLauncher)) {
    const child = spawn(pythonwBin, [pyLauncher], {
      cwd: __dirname,
      detached: false,
      windowsHide: true,
      stdio: "ignore",
      env: { ...process.env },
    });
    child.unref();
    logLine(`[ensure-once] Triggered silent pythonw launcher (${pyLauncher}).`);
    console.log(JSON.stringify({ ok: true, already_running: false, launcher: "pythonw" }));
    process.exit(0);
  }

  // Fallback (non-Windows or pythonw unavailable)
  const outFd = fs.openSync(SUPERVISOR_LOG, "a");
  const child = spawn(process.execPath, [__filename], {
    cwd: __dirname,
    detached: process.platform !== "win32",
    windowsHide: true,
    stdio: ["ignore", outFd, outFd],
    env: { ...process.env },
  });
  child.unref();
  try {
    fs.closeSync(outFd);
  } catch {}
  logLine(`[ensure-once] Spawned NextAI OS Supervisor (PID ${child.pid}).`);
  console.log(JSON.stringify({ ok: true, already_running: false, spawned_pid: child.pid }));
  process.exit(0);
}

async function handleStatus() {
  const lock = readJsonSafe(LOCK_PATH, null);
  const supervisorAlive = Boolean(lock?.pid && isPidAlive(Number(lock.pid)));
  const specs = buildServiceSpecs();
  const services = [];
  for (const s of specs) {
    const h = await checkServiceHealth(s);
    services.push({
      id: s.id,
      label: s.label,
      port: s.port,
      healthy: h.ok,
      http_status: h.status,
    });
  }
  const paseoUp = await tcpProbe("127.0.0.1", 6767, 1500);
  const savedStatus = readJsonSafe(STATUS_PATH, {});
  console.log(
    JSON.stringify(
      {
        checked_at: nowVnStr(),
        supervisor: {
          alive: supervisorAlive,
          pid: lock?.pid || null,
          started_at: lock?.started_at || null,
          last_watchdog_tick_at: savedStatus?.last_watchdog_tick_at || null,
        },
        paseo_daemon_6767: paseoUp,
        all_healthy: services.every((x) => x.healthy),
        services,
      },
      null,
      2
    )
  );
  process.exit(services.every((x) => x.healthy) ? 0 : 1);
}

function killPidSync(pid, includeTree = false) {
  if (!Number.isInteger(pid) || pid <= 0) return;
  if (process.platform === "win32") {
    try {
      const flags = includeTree ? ["/PID", String(pid), "/T", "/F"] : ["/PID", String(pid), "/F"];
      execFileSync("taskkill", flags, { windowsHide: true, stdio: "ignore", timeout: 8000 });
    } catch {}
  } else {
    try {
      process.kill(pid, "SIGTERM");
    } catch {}
  }
}

function killPidTreeSync(pid) {
  killPidSync(pid, true);
}

async function handleStop() {
  const lock = readJsonSafe(LOCK_PATH, null);
  const stopAll = ARGS.has("--stop-all");
  if (lock?.pid && isPidAlive(Number(lock.pid))) {
    killPidSync(Number(lock.pid), stopAll);
    logLine(`[stop] Stopped NextAI OS Supervisor PID ${lock.pid} (stopAll=${stopAll})`);
  }
  try {
    if (fs.existsSync(LOCK_PATH)) fs.unlinkSync(LOCK_PATH);
  } catch {}
  console.log(JSON.stringify({ ok: true, stopped_pid: lock?.pid || null, stop_all: stopAll }));
  process.exit(0);
}

async function ensurePaseoDaemonUp() {
  const up = await tcpProbe("127.0.0.1", 6767, 1500);
  if (up) return true;
  const paseoJs = path.join(os.homedir(), "AppData", "Roaming", "npm", "node_modules", "@getpaseo", "cli", "bin", "paseo");
  if (!fs.existsSync(paseoJs)) return false;
  try {
    // Invoke Paseo CLI directly via Node with CREATE_NO_WINDOW (`detached: false, windowsHide: true`) — NEVER cmd.exe!
    const child = spawn(process.execPath, ["--disable-warning=DEP0040", paseoJs, "daemon", "start"], {
      detached: false,
      windowsHide: true,
      stdio: "ignore",
    });
    child.unref();
    logLine("[paseo] Paseo daemon was offline on :6767 — triggered silent `paseo daemon start`.");
  } catch (err) {
    logLine(`[paseo] Failed to start Paseo daemon: ${err?.message || err}`);
  }
  return false;
}

async function runSupervisorLoop() {
  ensureDirs();
  // Ensure NORMAL process/I/O priority even when launched from Windows Task Scheduler (which defaults to BelowNormal/7!)
  try {
    os.setPriority(process.pid, os.constants.priority.PRIORITY_NORMAL);
  } catch {}

  // Atomic single-instance lockfile check
  const existing = readJsonSafe(LOCK_PATH, null);
  if (existing?.pid && Number(existing.pid) !== process.pid && isPidAlive(Number(existing.pid))) {
    logLine(`Another supervisor PID ${existing.pid} is already active; exiting duplicate PID ${process.pid}.`);
    process.exit(0);
  }
  const startedAt = nowVnStr();
  writeJsonAtomic(LOCK_PATH, { pid: process.pid, started_at: startedAt, script: __filename });
  logLine(`=== NextAI OS Supervisor STARTED (PID ${process.pid}) ===`);

  const specs = buildServiceSpecs();
  const stateMap = new Map();
  for (const s of specs) {
    stateMap.set(s.id, {
      id: s.id,
      label: s.label,
      port: s.port,
      managed_pid: null,
      adopted: false,
      healthy: false,
      consecutive_failures: 0,
      recent_restarts: 0,
      restarts: 0,
      last_started_at: null,
      last_healthy_at: null,
      last_error: "",
      synced_on_boot: false,
      last_watchdog_tick_at: null,
      last_watchdog_ok: null,
      backoff_until_ms: 0,
    });
  }

  let shuttingDown = false;
  let lastWatchdogTickAt = null;
  let watchdogTickInFlight = false;

  const persistStatus = () => {
    writeJsonAtomic(STATUS_PATH, {
      supervisor_pid: process.pid,
      started_at: startedAt,
      updated_at: nowVnStr(),
      last_watchdog_tick_at: lastWatchdogTickAt,
      services: Array.from(stateMap.values()),
    });
  };

  const spawnService = (spec, st) => {
    const svcLog = path.join(LOG_DIR, `${spec.id}.log`);
    rotateIfNeeded(svcLog);
    const fd = fs.openSync(svcLog, "a");
    try {
      fs.writeSync(fd, `\n[${nowVnStr()}] === Starting ${spec.label} (port ${spec.port}) ===\n`);
    } catch {}

    // CRITICAL ON WINDOWS: `detached: false` + `windowsHide: true` makes libuv pass Win32 `CREATE_NO_WINDOW` (0x08000000)
    // to CreateProcessW -> ZERO console window, ZERO `conhost.exe`, ZERO desktop flash for mysqld/node/next!
    // (`detached: true` on Windows sets DETACHED_PROCESS instead of CREATE_NO_WINDOW and pops up console windows!)
    const child = spawn(spec.cmd, spec.args, {
      cwd: spec.cwd,
      detached: process.platform !== "win32",
      windowsHide: true,
      stdio: ["ignore", fd, fd],
      env: { ...process.env, ...spec.env },
    });
    child.unref();
    try {
      fs.closeSync(fd);
    } catch {}

    st.managed_pid = child.pid || null;
    if (st.managed_pid) {
      try {
        os.setPriority(st.managed_pid, os.constants.priority.PRIORITY_NORMAL);
      } catch {}
    }
    st.adopted = false;
    st.last_started_at = nowVnStr();
    st.consecutive_failures = 0;
    st.last_error = "";
    logLine(`[start] Spawned ${spec.id} (port ${spec.port}) -> PID ${st.managed_pid}`);

    child.on("exit", (code, sig) => {
      if (st.managed_pid === child.pid) {
        st.managed_pid = null;
      }
      if (!shuttingDown) {
        logLine(`[exit] Service ${spec.id} exited (code=${code}, signal=${sig || "none"}). Will auto-heal.`);
      }
    });
  };

  const ensureServiceRunning = async (spec, waitReady = false) => {
    const st = stateMap.get(spec.id);
    const health = await checkServiceHealth(spec);
    if (health.ok) {
      st.healthy = true;
      st.consecutive_failures = 0;
      st.recent_restarts = 0;
      st.last_healthy_at = nowVnStr();
      st.last_error = "";
      if (!st.managed_pid) st.adopted = true;
      return true;
    }

    st.healthy = false;
    const nowMs = Date.now();
    if (nowMs < st.backoff_until_ms) {
      return false;
    }

    // Check if an existing process (managed OR adopted) is still listening on the TCP port so a transient slow HTTP
    // response NEVER triggers an immediate EADDRINUSE duplicate spawn!
    const maxFails = spec.maxConsecutiveFailures || 3;
    const managedAlive = Boolean(st.managed_pid && isPidAlive(st.managed_pid));
    const portStillOpen = !managedAlive && spec.probeType === "http" ? await tcpProbe("127.0.0.1", spec.port, 1500) : false;

    if (managedAlive || portStillOpen) {
      st.consecutive_failures += 1;
      st.last_error = health.error || `HTTP_${health.status}`;
      if (st.consecutive_failures < maxFails) {
        logLine(
          `[warn] ${spec.id} (${managedAlive ? `PID ${st.managed_pid}` : `adopted port ${spec.port}`}) failed health check (${st.consecutive_failures}/${maxFails}): ${st.last_error}`
        );
        return false;
      }
      if (managedAlive) {
        logLine(`[restart] ${spec.id} PID ${st.managed_pid} failed ${maxFails} consecutive health checks — recycling process.`);
        killPidTreeSync(st.managed_pid);
        st.managed_pid = null;
      } else {
        logLine(`[restart] ${spec.id} adopted port ${spec.port} failed ${maxFails} consecutive health checks — freeing wedged listener.`);
        if (process.platform === "win32") {
          try {
            execFileSync(
              "powershell",
              [
                "-NoProfile",
                "-ExecutionPolicy",
                "Bypass",
                "-Command",
                `Get-NetTCPConnection -LocalPort ${spec.port} -State Listen -ErrorAction SilentlyContinue | ForEach-Object { Stop-Process -Id $_.OwningProcess -Force -ErrorAction SilentlyContinue }`,
              ],
              { windowsHide: true, stdio: "ignore", timeout: 8000 }
            );
          } catch {}
        }
      }
      await sleep(1500);
    }

    st.restarts += 1;
    st.recent_restarts += 1;
    const backoffMs = Math.min(30_000, 3_000 * Math.min(st.recent_restarts, 6));
    st.backoff_until_ms = Date.now() + backoffMs;
    spawnService(spec, st);

    if (waitReady) {
      const deadline = Date.now() + (spec.waitAfterStartMs || 15_000);
      while (Date.now() < deadline) {
        await sleep(1000);
        const h2 = await checkServiceHealth(spec);
        if (h2.ok) {
          st.healthy = true;
          st.consecutive_failures = 0;
          st.last_healthy_at = nowVnStr();
          st.backoff_until_ms = 0;
          logLine(`[ready] ${spec.id} is HEALTHY on port ${spec.port}.`);
          return true;
        }
      }
      logLine(`[warn] ${spec.id} did not become healthy within ${spec.waitAfterStartMs}ms; supervisor will keep retrying.`);
    }
    return false;
  };

  const triggerWatchdogAndSync = async (sourceLabel) => {
    if (watchdogTickInFlight) return;
    watchdogTickInFlight = true;
    try {
      for (const spec of specs) {
        if (spec.role !== "portal") continue;
        const st = stateMap.get(spec.id);
        if (!st?.healthy) continue;

        // 1. Run boot-time DB sync once after startup so MySQL & JSON are synced immediately
        if (!st.synced_on_boot && spec.syncUrl) {
          const sRes = await httpProbe(spec.syncUrl, { method: "POST", body: {}, timeoutMs: 20_000 });
          if (sRes.ok) {
            st.synced_on_boot = true;
            logLine(`[sync] ${spec.id} POST /api/sync -> HTTP ${sRes.status} OK`);
          }
        }

        // 2. Wake & tick Watchdog actively so Ads Watchdog (1h + 07:30/12:00/20:00) NEVER sleeps!
        if (spec.watchdogUrl) {
          const wRes = await httpProbe(spec.watchdogUrl, {
            method: "POST",
            body: { action: "TICK_NOW", source: sourceLabel },
            timeoutMs: 35_000,
          });
          st.last_watchdog_tick_at = nowVnStr();
          st.last_watchdog_ok = wRes.ok;
          if (!wRes.ok) {
            logLine(`[watchdog] ${spec.id} TICK_NOW failed (HTTP ${wRes.status} ${wRes.error || ""})`);
          }
        }
      }
      lastWatchdogTickAt = nowVnStr();
      persistStatus();
    } finally {
      watchdogTickInFlight = false;
    }
  };

  // Boot sequence: MySQL first -> Daemons -> Coordinators -> Web Portals -> Paseo check -> Boot Sync & Watchdog Wake!
  const mysqlSpecs = specs.filter((s) => s.requiredBeforePortals);
  const daemonSpecs = specs.filter((s) => s.role === "daemon");
  const coordSpecs = specs.filter((s) => s.role === "coordinator");
  const portalSpecs = specs.filter((s) => s.role === "portal");

  for (const s of mysqlSpecs) await ensureServiceRunning(s, true);
  for (const s of daemonSpecs) await ensureServiceRunning(s, true);
  for (const s of coordSpecs) await ensureServiceRunning(s, true);
  for (const s of portalSpecs) await ensureServiceRunning(s, true);
  await ensurePaseoDaemonUp();
  persistStatus();

  // Immediately run boot sync + Watchdog tick so nothing misses a beat right after OS restart!
  await triggerWatchdogAndSync("OS_SUPERVISOR_BOOT");

  const ownsLock = () => {
    const cur = readJsonSafe(LOCK_PATH, null);
    return !cur || Number(cur.pid) === process.pid;
  };

  // Continuous 30s health & self-heal loop
  const healthTimer = setInterval(async () => {
    if (shuttingDown) return;
    if (!ownsLock()) {
      logLine(`[fence] Lockfile now owned by another supervisor PID — exiting stale supervisor PID ${process.pid}.`);
      shuttingDown = true;
      clearInterval(healthTimer);
      clearInterval(watchdogTimer);
      process.exit(0);
    }
    try {
      for (const s of specs) {
        await ensureServiceRunning(s, false);
      }
      await ensurePaseoDaemonUp();
      persistStatus();
    } catch (err) {
      logLine(`[health-loop-err] ${err?.message || err}`);
    }
  }, HEALTH_POLL_MS);

  // Continuous 60s Watchdog keepalive loop (guarantees zero sleep even with 0 browsers open!)
  const watchdogTimer = setInterval(() => {
    if (shuttingDown || !ownsLock()) return;
    triggerWatchdogAndSync("OS_SUPERVISOR_60S").catch((err) => {
      logLine(`[watchdog-loop-err] ${err?.message || err}`);
    });
  }, WATCHDOG_TICK_MS);

  const shutdown = (sig) => {
    if (shuttingDown) return;
    shuttingDown = true;
    clearInterval(healthTimer);
    clearInterval(watchdogTimer);
    logLine(`Supervisor shutting down on ${sig}.`);
    try {
      const cur = readJsonSafe(LOCK_PATH, null);
      if (cur?.pid === process.pid) fs.unlinkSync(LOCK_PATH);
    } catch {}
    process.exit(0);
  };
  process.on("SIGINT", () => shutdown("SIGINT"));
  process.on("SIGTERM", () => shutdown("SIGTERM"));
}

if (ARGS.has("--ensure-once")) {
  handleEnsureOnce();
} else if (ARGS.has("--status")) {
  handleStatus();
} else if (ARGS.has("--stop")) {
  handleStop();
} else {
  runSupervisorLoop().catch((err) => {
    logLine(`[fatal] ${err?.stack || err}`);
    process.exit(1);
  });
}
