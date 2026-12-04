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

import crypto from "node:crypto";
import fs from "node:fs";
import http from "node:http";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { execFile, execFileSync, spawn } from "node:child_process";
import { fileURLToPath } from "node:url";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const SUPERVISOR_SOURCE_SHA256 = (() => {
  try {
    return crypto.createHash("sha256").update(fs.readFileSync(__filename)).digest("hex");
  } catch {
    return "";
  }
})();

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

function readDotEnvKey(envFilePath, keyName) {
  try {
    if (!envFilePath || !fs.existsSync(envFilePath)) return "";
    const lines = fs.readFileSync(envFilePath, "utf-8").split(/\r?\n/);
    for (const rawLine of lines) {
      const line = rawLine.trim();
      if (!line || line.startsWith("#")) continue;
      const eqIdx = line.indexOf("=");
      if (eqIdx <= 0) continue;
      const k = line.slice(0, eqIdx).trim();
      if (k !== keyName) continue;
      let val = line.slice(eqIdx + 1).trim();
      if ((val.startsWith('"') && val.endsWith('"')) || (val.startsWith("'") && val.endsWith("'"))) {
        val = val.slice(1, -1);
      }
      return val.trim();
    }
  } catch {}
  return "";
}

function resolvePortalChairmanPin(spec) {
  if (spec && typeof spec.authPin === "string" && spec.authPin.trim()) {
    return spec.authPin.trim();
  }
  if (spec?.cwd) {
    const fromDotEnv = readDotEnvKey(path.join(spec.cwd, ".env.local"), "CHAIRMAN_ACCESS_PIN");
    if (fromDotEnv) return fromDotEnv;
  }
  return String(process.env.CHAIRMAN_ACCESS_PIN || "").trim();
}

function buildInternalAuthHeaders(spec) {
  const pin = resolvePortalChairmanPin(spec);
  return pin ? { "x-chairman-pin": pin } : {};
}

function httpProbe(url, opts = {}) {
  const { method = "GET", body = null, timeoutMs = 6000, headers = {} } = opts;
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
      const reqHeaders = { ...headers };
      if (payload !== null) {
        reqHeaders["Content-Type"] = reqHeaders["Content-Type"] || "application/json";
        reqHeaders["Content-Length"] = Buffer.byteLength(payload);
      }
      const req = http.request(
        {
          hostname: u.hostname,
          port: u.port || (u.protocol === "https:" ? 443 : 80),
          path: `${u.pathname}${u.search}`,
          method,
          timeout: timeoutMs,
          headers: reqHeaders,
        },
        (res) => {
          let raw = "";
          res.setEncoding("utf-8");
          res.on("data", (c) => {
            if (raw.length < 65536) raw += c;
          });
          res.on("end", () => {
            const status = res.statusCode || 0;
            const httpOk = status >= 200 && status < 300;
            let parsedJson = null;
            const contentType = String(res.headers?.["content-type"] || "").toLowerCase();
            if (raw && (contentType.includes("json") || raw.trim().startsWith("{"))) {
              try {
                parsedJson = JSON.parse(raw);
              } catch {}
            }
            // BGS v2.7 P1-03 / P2-03: Reject HTTP 200 responses that explicitly report application-level failure `{ ok: false }`!
            const appOk = !(parsedJson && typeof parsedJson === "object" && parsedJson.ok === false);
            const ok = httpOk && appOk;
            const error = !httpOk
              ? (parsedJson && parsedJson.error) || `HTTP_${status}`
              : !appOk
              ? String(parsedJson.error || "APP_ERROR")
              : undefined;
            finish({ ok, status, body: raw, json: parsedJson, ...(error ? { error } : {}) });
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

function normPathForMatch(p) {
  return String(p || "")
    .replace(/\\/g, "/")
    .replace(/\/+$/, "")
    .toLowerCase();
}

// BGS v2.8.1 P2-03: Strict path boundary matching so `web-portal` NEVER matches `web-portal-backup`!
function matchesPathBoundary(haystackNorm, targetNorm) {
  if (!haystackNorm || !targetNorm) return false;
  const cleanTarget = targetNorm.replace(/\/+$/, "");
  if (!cleanTarget) return false;
  let idx = haystackNorm.indexOf(cleanTarget);
  while (idx !== -1) {
    const before = idx === 0 ? " " : haystackNorm[idx - 1];
    const afterIdx = idx + cleanTarget.length;
    const after = afterIdx >= haystackNorm.length ? "" : haystackNorm[afterIdx];
    const leftOk = before === " " || before === '"' || before === "'" || before === "=" || before === "\t";
    const rightOk = after === "" || after === "/" || after === " " || after === '"' || after === "'" || after === "\t";
    if (leftOk && rightOk) return true;
    idx = haystackNorm.indexOf(cleanTarget, idx + 1);
  }
  return false;
}

function matchesServiceIdentity(spec, procInfo) {
  if (!spec || !procInfo) return false;
  const pid = Number(procInfo.pid);
  if (!Number.isInteger(pid) || pid <= 0) return false;
  const name = String(procInfo.name || "").toLowerCase();
  const cmd = normPathForMatch(procInfo.commandLine || "");
  const exe = normPathForMatch(procInfo.executablePath || "");
  const combined = `${name} ${exe} ${cmd}`;
  const cwdNorm = normPathForMatch(spec.cwd || "");
  const cmdNorm = normPathForMatch(spec.cmd || "");
  const firstArgNorm = normPathForMatch(Array.isArray(spec.args) ? spec.args[0] || "" : "");
  const portStr = String(spec.port || "");

  if (spec.id === "mysql-8.4" || spec.probeType === "tcp") {
    const isMysqld = name.includes("mysqld") || exe.includes("mysqld") || cmd.includes("mysqld");
    if (!isMysqld) return false;
    if (cwdNorm && (exe || cmd)) {
      return matchesPathBoundary(exe, cwdNorm) || matchesPathBoundary(cmd, cwdNorm) || (cmdNorm && exe === cmdNorm);
    }
    return true;
  }
  if (spec.role === "daemon") {
    if (!combined.includes("nextai-daemon.mjs")) return false;
    if (firstArgNorm) return matchesPathBoundary(cmd, firstArgNorm);
    if (cwdNorm) return matchesPathBoundary(cmd, cwdNorm);
    return Boolean(portStr && cmd.includes(portStr));
  }
  if (spec.role === "coordinator") {
    if (!combined.includes("runtime-coordinator.mjs")) return false;
    if (firstArgNorm) return matchesPathBoundary(cmd, firstArgNorm);
    if (cwdNorm) return matchesPathBoundary(cmd, cwdNorm);
    return Boolean(portStr && cmd.includes(portStr));
  }
  if (spec.role === "portal") {
    const looksLikeNext =
      combined.includes("next-server") ||
      (combined.includes("node") &&
        (combined.includes("next/dist/bin/next") || combined.includes("next start")));
    if (!looksLikeNext) return false;
    // BGS BanDev1609 + v2.8.1 P2-03: Require exact path boundary match against `spec.cwd` or `spec.args[0]`
    // so `X:/fixture-nextai/web-portal` NEVER matches sibling `X:/fixture-nextai/web-portal-backup`!
    if (cwdNorm) {
      const pathMatches =
        matchesPathBoundary(cmd, cwdNorm) || (firstArgNorm && matchesPathBoundary(cmd, firstArgNorm));
      if (!pathMatches) return false;
    } else if (firstArgNorm) {
      if (!matchesPathBoundary(cmd, firstArgNorm)) return false;
    } else {
      return false;
    }
    if (portStr && !cmd.includes(portStr) && !combined.includes("next-server")) {
      return false;
    }
    return true;
  }
  return false;
}

function inspectPortListenersWin32(port) {
  if (process.platform !== "win32") return [];
  try {
    const ps = [
      `$conns = Get-NetTCPConnection -LocalPort ${Number(port)} -State Listen -ErrorAction SilentlyContinue;`,
      `$pids = $conns | Select-Object -ExpandProperty OwningProcess -Unique;`,
      `$out = @();`,
      `foreach ($p in $pids) {`,
      `  $proc = Get-CimInstance Win32_Process -Filter "ProcessId = $p" -ErrorAction SilentlyContinue;`,
      `  if ($proc) { $out += [PSCustomObject]@{ pid = [int]$proc.ProcessId; name = [string]$proc.Name; executablePath = [string]$proc.ExecutablePath; commandLine = [string]$proc.CommandLine } }`,
      `};`,
      `$out | ConvertTo-Json -Compress`,
    ].join(" ");
    const raw = execFileSync(
      "powershell",
      ["-NoProfile", "-ExecutionPolicy", "Bypass", "-Command", ps],
      { windowsHide: true, encoding: "utf-8", timeout: 8000 }
    ).trim();
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : parsed ? [parsed] : [];
  } catch {
    return [];
  }
}

function parseVnTimeToMs(vnStr) {
  if (!vnStr || typeof vnStr !== "string") return NaN;
  const m = vnStr.trim().match(/^(\d{4}-\d{2}-\d{2})[ T](\d{2}:\d{2}:\d{2})$/);
  if (!m) return Date.parse(vnStr);
  return Date.parse(`${m[1]}T${m[2]}+07:00`);
}

function evaluateSupervisorStatusReport(params) {
  const {
    supervisorAlive,
    lock,
    savedStatus,
    services,
    paseoUp,
    nowMs = Date.now(),
    maxWatchdogAgeMs = 5 * 60 * 1000,
    expectedServiceIds = null,
    requirePortalService = true,
  } = params;

  const issues = [];
  const svcList = Array.isArray(services) ? services : [];
  if (!supervisorAlive) {
    issues.push("SUPERVISOR_NOT_RUNNING");
  }
  if (svcList.length === 0) {
    issues.push("NO_SERVICES_DETECTED");
  }
  const presentIds = new Set(svcList.map((s) => s.id));
  const requiredIds =
    Array.isArray(expectedServiceIds) && expectedServiceIds.length > 0
      ? expectedServiceIds
      : Array.isArray(savedStatus?.required_service_ids) && savedStatus.required_service_ids.length > 0
      ? savedStatus.required_service_ids
      : null;
  if (requiredIds) {
    for (const expId of requiredIds) {
      if (!presentIds.has(expId)) {
        issues.push(`MISSING_REQUIRED_SERVICE:${expId}`);
      }
    }
  }
  for (const s of svcList) {
    if (!s.healthy) issues.push(`SERVICE_UNHEALTHY:${s.id}`);
    if (s.port_conflict) issues.push(`PORT_CONFLICT:${s.id}`);
  }

  const savedServices = Array.isArray(savedStatus?.services) ? savedStatus.services : [];
  const savedById = new Map(savedServices.map((x) => [x.id, x]));
  const portalServices = svcList.filter((s) => s.role === "portal" || String(s.id || "").endsWith("-portal"));
  if (requirePortalService && portalServices.length === 0) {
    issues.push("NO_PORTAL_SERVICE_DETECTED");
  }

  const lastWdStr = savedStatus?.last_watchdog_tick_at || null;
  const lastWdMs = parseVnTimeToMs(lastWdStr);
  const startedMs = parseVnTimeToMs(lock?.started_at || savedStatus?.started_at || "");
  const withinStartupGrace = Number.isFinite(startedMs) && nowMs - startedMs < 90_000;

  if (
    supervisorAlive &&
    lock?.pid &&
    savedStatus?.supervisor_pid &&
    Number(lock.pid) !== Number(savedStatus.supervisor_pid) &&
    !withinStartupGrace
  ) {
    issues.push("SUPERVISOR_STATUS_PID_MISMATCH");
  }

  // BGS BanDev1609 P2: Verify EACH portal's individual boot sync AND individual Watchdog heartbeat freshness
  // (NEVER let one healthy portal mask another portal whose Watchdog stalled for > 1 hour!)
  let watchdogHealthy = true;
  let bootSyncHealthy = true;
  if (portalServices.length > 0) {
    if (!lastWdStr || !Number.isFinite(lastWdMs)) {
      if (!withinStartupGrace) {
        watchdogHealthy = false;
        issues.push("WATCHDOG_HEARTBEAT_MISSING");
      }
    } else if (nowMs - lastWdMs > maxWatchdogAgeMs) {
      watchdogHealthy = false;
      issues.push("WATCHDOG_HEARTBEAT_STALE");
    }
    for (const ps of portalServices) {
      const saved = savedById.get(ps.id);
      const portalSyncFlag = ps.synced_on_boot !== undefined && ps.synced_on_boot !== null
        ? ps.synced_on_boot
        : saved?.synced_on_boot;
      if (portalSyncFlag !== true && !withinStartupGrace) {
        bootSyncHealthy = false;
        issues.push(`BOOT_SYNC_INCOMPLETE:${ps.id}`);
      }
      const portalWdOk = ps.last_watchdog_ok !== undefined && ps.last_watchdog_ok !== null
        ? ps.last_watchdog_ok
        : saved?.last_watchdog_ok;
      if (portalWdOk === false) {
        watchdogHealthy = false;
        issues.push(`WATCHDOG_LAST_TICK_FAILED:${ps.id}`);
      }
      const portalWdTickStr = ps.last_watchdog_tick_at || saved?.last_watchdog_tick_at || null;
      const portalWdTickMs = parseVnTimeToMs(portalWdTickStr);
      if (portalWdTickStr) {
        if (!Number.isFinite(portalWdTickMs) || nowMs - portalWdTickMs > maxWatchdogAgeMs) {
          watchdogHealthy = false;
          issues.push(`WATCHDOG_PORTAL_STALE:${ps.id}`);
        }
      } else if (!withinStartupGrace) {
        watchdogHealthy = false;
        issues.push(`WATCHDOG_PORTAL_HEARTBEAT_MISSING:${ps.id}`);
      }
    }
  }

  const allHealthy =
    supervisorAlive &&
    issues.length === 0 &&
    svcList.length > 0 &&
    (!requirePortalService || portalServices.length > 0) &&
    svcList.every((x) => Boolean(x.healthy) && !x.port_conflict) &&
    watchdogHealthy &&
    bootSyncHealthy;

  return {
    checked_at: nowVnStr(),
    supervisor: {
      alive: supervisorAlive,
      pid: lock?.pid || null,
      started_at: lock?.started_at || null,
      source_sha256: lock?.source_sha256 || savedStatus?.source_sha256 || SUPERVISOR_SOURCE_SHA256 || null,
      last_watchdog_tick_at: lastWdStr,
    },
    paseo_daemon_6767: Boolean(paseoUp),
    watchdog_healthy: watchdogHealthy,
    boot_sync_healthy: bootSyncHealthy,
    services_count: svcList.length,
    issues,
    all_healthy: allHealthy,
    services: svcList,
  };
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

const DEPLOYMENT_CLUSTERS = [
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

// BGS v2.8.1 P2-03: Required deployment inventory comes from explicit deployment configuration
// (NEVER derived merely from whichever services happen to remain auto-detected!).
function getRequiredDeploymentServiceIds() {
  const envOverride = String(process.env.NEXTAI_REQUIRED_SERVICES || "").trim();
  if (envOverride) {
    return envOverride.split(",").map((s) => s.trim()).filter(Boolean);
  }
  const ids = ["mysql-8.4"];
  for (const c of DEPLOYMENT_CLUSTERS) {
    ids.push(`${c.prefix}-daemon`, `${c.prefix}-coordinator`, `${c.prefix}-portal`);
  }
  return ids;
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

  const clusters = DEPLOYMENT_CLUSTERS;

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
  const savedStatus = readJsonSafe(STATUS_PATH, {});
  const savedById = new Map((Array.isArray(savedStatus?.services) ? savedStatus.services : []).map((x) => [x.id, x]));
  const services = [];
  for (const s of specs) {
    const h = await checkServiceHealth(s);
    const saved = savedById.get(s.id);
    services.push({
      id: s.id,
      label: s.label,
      role: s.role || (s.requiredBeforePortals ? "database" : "service"),
      port: s.port,
      healthy: h.ok,
      http_status: h.status,
      port_conflict: Boolean(saved?.port_conflict),
      synced_on_boot: saved?.synced_on_boot ?? null,
      last_watchdog_ok: saved?.last_watchdog_ok ?? null,
      last_watchdog_tick_at: saved?.last_watchdog_tick_at ?? null,
    });
  }
  const paseoUp = await tcpProbe("127.0.0.1", 6767, 1500);
  const expectedServiceIds = getRequiredDeploymentServiceIds();
  const report = evaluateSupervisorStatusReport({
    supervisorAlive,
    lock,
    savedStatus,
    services,
    paseoUp,
    expectedServiceIds,
  });
  console.log(JSON.stringify(report, null, 2));
  process.exit(report.all_healthy ? 0 : 1);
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

function createSupervisorController(specs, deps = {}) {
  const checkHealthFn = deps.checkServiceHealth || checkServiceHealth;
  const tcpProbeFn = deps.tcpProbe || tcpProbe;
  const httpProbeFn = deps.httpProbe || httpProbe;
  const isPidAliveFn = deps.isPidAlive || isPidAlive;
  const spawnServiceFn = deps.spawnService;
  const killPidTreeSyncFn = deps.killPidTreeSync || killPidTreeSync;
  const inspectPortListenersFn = deps.inspectPortListeners || inspectPortListenersWin32;
  const sleepFn = deps.sleep || sleep;
  const logFn = deps.logLine || logLine;
  const persistStatusFn = deps.persistStatus || (() => {});
  const authHeadersFn = deps.buildInternalAuthHeaders || buildInternalAuthHeaders;

  const stateMap = new Map();
  for (const s of specs) {
    stateMap.set(s.id, {
      id: s.id,
      label: s.label,
      role: s.role || (s.requiredBeforePortals ? "database" : "service"),
      port: s.port,
      managed_pid: null,
      adopted: false,
      port_conflict: false,
      healthy: false,
      consecutive_failures: 0,
      recent_restarts: 0,
      restarts: 0,
      last_started_at: null,
      last_healthy_at: null,
      last_error: "",
      synced_on_boot: false,
      last_sync_error: "",
      last_watchdog_tick_at: null,
      last_watchdog_ok: null,
      backoff_until_ms: 0,
    });
  }

  // BGS v2.7 P2-02: Per-service lock prevents overlapping health passes from spawning duplicate processes!
  const serviceInFlight = new Set();
  let watchdogTickInFlight = false;
  let lastWatchdogTickAt = null;

  const ensureServiceRunning = async (spec, waitReady = false) => {
    const st = stateMap.get(spec.id);
    if (!st) return false;
    if (serviceInFlight.has(spec.id)) {
      logFn(`[lock] ${spec.id} health/restart check already in flight — skipping overlapping pass.`);
      return false;
    }
    serviceInFlight.add(spec.id);
    try {
      const health = await checkHealthFn(spec);
      if (health.ok) {
        st.healthy = true;
        st.port_conflict = false;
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
      const managedAlive = Boolean(st.managed_pid && isPidAliveFn(st.managed_pid));
      const portStillOpen = !managedAlive && spec.probeType === "http" ? await tcpProbeFn("127.0.0.1", spec.port, 1500) : false;

      if (managedAlive || portStillOpen) {
        st.consecutive_failures += 1;
        st.last_error = health.error || `HTTP_${health.status}`;
        if (st.consecutive_failures < maxFails) {
          logFn(
            `[warn] ${spec.id} (${managedAlive ? `PID ${st.managed_pid}` : `adopted port ${spec.port}`}) failed health check (${st.consecutive_failures}/${maxFails}): ${st.last_error}`
          );
          return false;
        }
        if (managedAlive) {
          logFn(`[restart] ${spec.id} PID ${st.managed_pid} failed ${maxFails} consecutive health checks — recycling process.`);
          killPidTreeSyncFn(st.managed_pid);
          st.managed_pid = null;
        } else {
          // BGS v2.7 P2-03: NEVER kill an adopted port listener without verifying process identity!
          const listeners = inspectPortListenersFn(spec.port);
          const verifiedNextAiPids = listeners.filter((p) => matchesServiceIdentity(spec, p)).map((p) => Number(p.pid));
          const foreignListeners = listeners.filter((p) => !matchesServiceIdentity(spec, p));
          if (verifiedNextAiPids.length === 0 || foreignListeners.length > 0) {
            const desc =
              foreignListeners.length > 0
                ? foreignListeners.map((p) => `${p.name || "unknown"} (PID ${p.pid})`).join(", ")
                : `unverified listener on port ${spec.port}`;
            st.port_conflict = true;
            st.last_error = `PORT_CONFLICT: refusing to kill foreign process on port ${spec.port} (${desc})`;
            st.backoff_until_ms = Date.now() + 30_000;
            logFn(`[port-conflict] ${spec.id}: ${st.last_error}`);
            return false;
          }
          logFn(
            `[restart] ${spec.id} verified adopted listener PID(s) ${verifiedNextAiPids.join(",")} on port ${spec.port} failed ${maxFails} consecutive checks — recycling.`
          );
          for (const vpid of verifiedNextAiPids) {
            killPidTreeSyncFn(vpid);
          }
        }
        await sleepFn(1500);
      }

      st.port_conflict = false;
      st.restarts += 1;
      st.recent_restarts += 1;
      const backoffMs = Math.min(30_000, 3_000 * Math.min(st.recent_restarts, 6));
      st.backoff_until_ms = Date.now() + backoffMs;
      spawnServiceFn(spec, st);

      if (waitReady) {
        const deadline = Date.now() + (spec.waitAfterStartMs || 15_000);
        while (Date.now() < deadline) {
          await sleepFn(1000);
          const h2 = await checkHealthFn(spec);
          if (h2.ok) {
            st.healthy = true;
            st.consecutive_failures = 0;
            st.last_healthy_at = nowVnStr();
            st.backoff_until_ms = 0;
            logFn(`[ready] ${spec.id} is HEALTHY on port ${spec.port}.`);
            return true;
          }
        }
        logFn(`[warn] ${spec.id} did not become healthy within ${spec.waitAfterStartMs}ms; supervisor will keep retrying.`);
      }
      return false;
    } finally {
      serviceInFlight.delete(spec.id);
    }
  };

  const triggerWatchdogAndSync = async (sourceLabel) => {
    if (watchdogTickInFlight) return;
    watchdogTickInFlight = true;
    try {
      for (const spec of specs) {
        if (spec.role !== "portal") continue;
        const st = stateMap.get(spec.id);
        if (!st?.healthy) continue;

        const authHeaders = authHeadersFn(spec);

        // 1. BGS v2.7 P1-03: Run boot-time DB sync and ONLY set `synced_on_boot = true` when API explicitly confirms
        //    `ok === true && db_sync?.synced === true && db_sync?.db_status?.connected !== false`!
        if (!st.synced_on_boot && spec.syncUrl) {
          const sRes = await httpProbeFn(spec.syncUrl, {
            method: "POST",
            body: {},
            headers: authHeaders,
            timeoutMs: 20_000,
          });
          let syncJson = sRes.json || null;
          if (!syncJson && typeof sRes.body === "string" && sRes.body.trim().startsWith("{")) {
            try {
              syncJson = JSON.parse(sRes.body);
            } catch {}
          }
          const dbConfirmedSynced = Boolean(
            sRes.ok &&
              syncJson &&
              syncJson.ok === true &&
              syncJson.db_sync?.synced === true &&
              syncJson.db_sync?.db_status?.connected !== false
          );
          if (dbConfirmedSynced) {
            st.synced_on_boot = true;
            st.last_sync_error = "";
            logFn(`[sync] ${spec.id} POST /api/sync -> HTTP ${sRes.status} DB_SYNCED=true`);
          } else {
            st.synced_on_boot = false;
            st.last_sync_error =
              syncJson?.error ||
              sRes.error ||
              (syncJson?.db_sync?.synced === false ? "DB_SYNC_FALSE" : `HTTP_${sRes.status}`);
            logFn(
              `[sync-retry] ${spec.id} POST /api/sync not yet confirmed synced (${st.last_sync_error}) — will retry next tick.`
            );
          }
        }

        // 2. Wake & tick Watchdog actively so Ads Watchdog (1h + 07:30/12:00/20:00) NEVER sleeps!
        if (spec.watchdogUrl) {
          const wRes = await httpProbeFn(spec.watchdogUrl, {
            method: "POST",
            body: { action: "TICK_NOW", source: sourceLabel },
            headers: authHeaders,
            timeoutMs: 35_000,
          });
          st.last_watchdog_tick_at = nowVnStr();
          st.last_watchdog_ok = Boolean(wRes.ok && (!wRes.json || wRes.json.ok !== false));
          if (!st.last_watchdog_ok) {
            logFn(`[watchdog] ${spec.id} TICK_NOW failed (HTTP ${wRes.status} ${wRes.error || ""})`);
          }
        }
      }
      lastWatchdogTickAt = nowVnStr();
      persistStatusFn(lastWatchdogTickAt);
    } finally {
      watchdogTickInFlight = false;
    }
  };

  return {
    stateMap,
    ensureServiceRunning,
    triggerWatchdogAndSync,
    getLastWatchdogTickAt: () => lastWatchdogTickAt,
  };
}

function acquireSupervisorLock(lockPath, opts = {}) {
  const pid = Number(opts.pid ?? process.pid);
  const startedAt = opts.startedAt || nowVnStr();
  const startedUnixMs = Number(opts.startedUnixMs ?? Date.now());
  const script = opts.script || __filename;
  const pidAliveFn = opts.isPidAliveFn || isPidAlive;
  const payload = JSON.stringify(
    { pid, started_at: startedAt, started_unix_ms: startedUnixMs, source_sha256: SUPERVISOR_SOURCE_SHA256, script },
    null,
    2
  );

  fs.mkdirSync(path.dirname(lockPath), { recursive: true });

  for (let attempt = 0; attempt < 4; attempt++) {
    try {
      const fd = fs.openSync(lockPath, "wx");
      try {
        fs.writeFileSync(fd, payload, "utf-8");
      } finally {
        fs.closeSync(fd);
      }
      return { acquired: true, pid, started_at: startedAt, started_unix_ms: startedUnixMs, source_sha256: SUPERVISOR_SOURCE_SHA256 };
    } catch (err) {
      if (err?.code !== "EEXIST") throw err;
      const existing = readJsonSafe(lockPath, null);
      if (!existing || !existing.pid) {
        // Initialization grace: another process may have just created the lockfile via `wx` and is mid-write!
        try {
          const st = fs.statSync(lockPath);
          if (Date.now() - st.mtimeMs < 2000) {
            return { acquired: false, holderPid: null, existing: null };
          }
        } catch {}
      }
      const holderPid = Number(existing?.pid || 0);
      if (holderPid === pid) {
        return { acquired: true, pid, started_at: existing?.started_at || startedAt, started_unix_ms: existing?.started_unix_ms || startedUnixMs };
      }
      if (holderPid > 0 && pidAliveFn(holderPid)) {
        return { acquired: false, holderPid, existing };
      }
      // Existing lock holder is dead/stale — atomically unlink stale lock and retry wx create!
      try {
        fs.unlinkSync(lockPath);
      } catch {}
    }
  }
  const finalHolder = readJsonSafe(lockPath, null);
  return { acquired: false, holderPid: Number(finalHolder?.pid || 0) || null, existing: finalHolder };
}

async function runSupervisorLoop() {
  ensureDirs();
  // Ensure NORMAL process/I/O priority even when launched from Windows Task Scheduler (which defaults to BelowNormal/7!)
  try {
    os.setPriority(process.pid, os.constants.priority.PRIORITY_NORMAL);
  } catch {}

  // Atomic OS-level exclusive single-instance lockfile (`O_CREAT | O_EXCL` via `wx`)
  const lockRes = acquireSupervisorLock(LOCK_PATH, { pid: process.pid, script: __filename });
  if (!lockRes.acquired) {
    logLine(`Another supervisor PID ${lockRes.holderPid} is already active; exiting duplicate PID ${process.pid}.`);
    process.exit(0);
  }
  const startedAt = lockRes.started_at;
  logLine(`=== NextAI OS Supervisor STARTED (PID ${process.pid}) ===`);

  const specs = buildServiceSpecs();
  let shuttingDown = false;
  let healthPassInFlight = false;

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

  let controller;
  const persistStatus = (tickAtOverride) => {
    writeJsonAtomic(STATUS_PATH, {
      supervisor_pid: process.pid,
      started_at: startedAt,
      source_sha256: SUPERVISOR_SOURCE_SHA256,
      required_service_ids: getRequiredDeploymentServiceIds(),
      updated_at: nowVnStr(),
      last_watchdog_tick_at: tickAtOverride ?? controller?.getLastWatchdogTickAt() ?? null,
      services: Array.from(controller.stateMap.values()),
    });
  };

  controller = createSupervisorController(specs, {
    spawnService,
    persistStatus,
  });
  const { ensureServiceRunning, triggerWatchdogAndSync } = controller;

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

  // Continuous 30s health & self-heal loop (serialized via healthPassInFlight + per-service lock!)
  const healthTimer = setInterval(async () => {
    if (shuttingDown || healthPassInFlight) return;
    if (!ownsLock()) {
      logLine(`[fence] Lockfile now owned by another supervisor PID — exiting stale supervisor PID ${process.pid}.`);
      shuttingDown = true;
      clearInterval(healthTimer);
      clearInterval(watchdogTimer);
      process.exit(0);
    }
    healthPassInFlight = true;
    try {
      for (const s of specs) {
        await ensureServiceRunning(s, false);
      }
      await ensurePaseoDaemonUp();
      persistStatus();
    } catch (err) {
      logLine(`[health-loop-err] ${err?.message || err}`);
    } finally {
      healthPassInFlight = false;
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

export {
  httpProbe,
  readDotEnvKey,
  resolvePortalChairmanPin,
  buildInternalAuthHeaders,
  matchesPathBoundary,
  matchesServiceIdentity,
  getRequiredDeploymentServiceIds,
  evaluateSupervisorStatusReport,
  acquireSupervisorLock,
  createSupervisorController,
  SUPERVISOR_SOURCE_SHA256,
};

const isMainModule =
  Boolean(process.argv[1]) && path.resolve(process.argv[1]) === path.resolve(__filename);

if (isMainModule) {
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
}
