import fs from "fs";
import path from "path";
import mysql, { Pool } from "mysql2/promise";
import type { DbStatus } from "./types";

let pool: Pool | null = null;
let crmPool: Pool | null = null;
let lastProbe: { at: number; status: DbStatus } | null = null;
let lastCrmProbe: { at: number; status: DbStatus } | null = null;

function parseMySqlUrl(rawUrl: string): {
  host: string;
  port: number;
  user: string;
  password: string;
  database: string;
  ssl: boolean;
} | null {
  try {
    const cleaned = rawUrl.trim().replace(/^["']|["']$/g, "");
    if (!/^mysql:\/\//i.test(cleaned)) return null;
    const u = new URL(cleaned);
    return {
      host: u.hostname || "127.0.0.1",
      port: Number(u.port || 3306),
      user: decodeURIComponent(u.username || "root"),
      password: decodeURIComponent(u.password || ""),
      database: (u.pathname || "/nextai_corp").replace(/^\/+/, "") || "nextai_corp",
      ssl: /ssl-mode=REQUIRED|ssl=true/i.test(cleaned),
    };
  } catch {
    return null;
  }
}

function buildSslOption(enabled: boolean) {
  if (!enabled) return undefined;
  return { rejectUnauthorized: process.env.MYSQL_SSL_REJECT_UNAUTHORIZED !== "false" };
}

/**
 * Unified NextAI MySQL Config (100% Cloud-Portable: Local Laragon / Docker / VPS / AWS RDS / Aiven / TiDB).
 * Zero dependency on local D:\SetupC\WWW\crm paths!
 */
export function getMySqlConfig() {
  const url = (process.env.DATABASE_URL || process.env.MYSQL_URL || "").trim();
  const parsed = url ? parseMySqlUrl(url) : null;
  if (parsed) {
    return {
      host: parsed.host,
      port: parsed.port,
      user: parsed.user,
      password: parsed.password,
      database: parsed.database,
      ssl: parsed.ssl || process.env.MYSQL_SSL === "true" || process.env.MYSQL_SSL === "1",
    };
  }
  return {
    host: process.env.MYSQL_HOST || "127.0.0.1",
    port: Number(process.env.MYSQL_PORT || 3306),
    user: process.env.MYSQL_USER || "root",
    password: process.env.MYSQL_PASSWORD !== undefined ? process.env.MYSQL_PASSWORD : "",
    database: process.env.MYSQL_DATABASE || "nextai_corp",
    ssl: process.env.MYSQL_SSL === "true" || process.env.MYSQL_SSL === "1",
  };
}

/**
 * Customer Data Hub DB Config — uses NextAI's OWN unified MySQL DB (`nextai_corp`) by default
 * (can optionally override with CRM_MYSQL_* if hosting CRM on a separate cloud shard).
 */
export function getCrmMySqlConfig() {
  if (process.env.CRM_MYSQL_URL) {
    const parsed = parseMySqlUrl(process.env.CRM_MYSQL_URL);
    if (parsed) return parsed;
  }
  if (process.env.CRM_MYSQL_DATABASE || process.env.CRM_MYSQL_HOST) {
    const base = getMySqlConfig();
    return {
      host: process.env.CRM_MYSQL_HOST || base.host,
      port: Number(process.env.CRM_MYSQL_PORT || base.port),
      user: process.env.CRM_MYSQL_USER || base.user,
      password: process.env.CRM_MYSQL_PASSWORD !== undefined ? process.env.CRM_MYSQL_PASSWORD : base.password,
      database: process.env.CRM_MYSQL_DATABASE || base.database,
      ssl: process.env.CRM_MYSQL_SSL === "true" || base.ssl,
    };
  }
  return getMySqlConfig();
}

export function getPool(): Pool {
  if (!pool) {
    const cfg = getMySqlConfig();
    pool = mysql.createPool({
      host: cfg.host,
      port: cfg.port,
      user: cfg.user,
      password: cfg.password,
      database: cfg.database,
      ssl: buildSslOption(cfg.ssl),
      waitForConnections: true,
      connectionLimit: 10,
      connectTimeout: 4000,
      charset: "utf8mb4",
      multipleStatements: true,
    });
  }
  return pool;
}

export function getCrmPool(): Pool {
  if (!crmPool) {
    const cfg = getCrmMySqlConfig();
    crmPool = mysql.createPool({
      host: cfg.host,
      port: cfg.port,
      user: cfg.user,
      password: cfg.password,
      database: cfg.database,
      ssl: buildSslOption(cfg.ssl),
      waitForConnections: true,
      connectionLimit: 10,
      connectTimeout: 4000,
      charset: "utf8mb4",
    });
  }
  return crmPool;
}

export async function probeMySql(force = false): Promise<DbStatus> {
  const now = Date.now();
  if (!force && lastProbe && now - lastProbe.at < 8000) {
    return lastProbe.status;
  }
  const cfg = getMySqlConfig();
  try {
    const p = getPool();
    const [rows] = await p.query("SELECT VERSION() AS ver");
    const ver = Array.isArray(rows) && rows[0] ? (rows[0] as { ver?: string }).ver : "8.x";
    const status: DbStatus = {
      engine: "MySQL",
      connected: true,
      host: cfg.host,
      port: cfg.port,
      database: cfg.database,
      mode: "MYSQL_LIVE",
      detail: `Đã kết nối MySQL ${ver} (${cfg.host}:${cfg.port}/${cfg.database}${cfg.ssl ? " · SSL" : ""})`,
    };
    lastProbe = { at: now, status };
    return status;
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    const status: DbStatus = {
      engine: "MySQL",
      connected: false,
      host: cfg.host,
      port: cfg.port,
      database: cfg.database,
      mode: "JSON_FALLBACK",
      detail: `MySQL chưa kết nối (${cfg.host}:${cfg.port}/${cfg.database}) — JSON Fallback. [${msg.slice(0, 80)}]`,
    };
    lastProbe = { at: now, status };
    return status;
  }
}

export async function probeCrmMySql(force = false): Promise<DbStatus> {
  const now = Date.now();
  if (!force && lastCrmProbe && now - lastCrmProbe.at < 5000) {
    return lastCrmProbe.status;
  }
  const cfg = getCrmMySqlConfig();
  try {
    const p = getCrmPool();
    const [rows] = await p.query("SELECT VERSION() AS ver");
    const ver = Array.isArray(rows) && rows[0] ? (rows[0] as { ver?: string }).ver : "8.x";
    const status: DbStatus = {
      engine: "MySQL",
      connected: true,
      host: cfg.host,
      port: cfg.port,
      database: cfg.database,
      mode: "MYSQL_LIVE",
      detail: `Kết nối LIVE MySQL ${ver} (${cfg.host}:${cfg.port}/${cfg.database}${cfg.ssl ? " · SSL" : ""} · NextAI Unified DB)`,
    };
    lastCrmProbe = { at: now, status };
    return status;
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    const status: DbStatus = {
      engine: "MySQL",
      connected: false,
      host: cfg.host,
      port: cfg.port,
      database: cfg.database,
      mode: "JSON_FALLBACK",
      detail: `Chưa kết nối được MySQL (${cfg.host}:${cfg.port}/${cfg.database}): ${msg.slice(0, 100)}`,
    };
    lastCrmProbe = { at: now, status };
    return status;
  }
}

export async function closeAllPools(): Promise<void> {
  if (pool) {
    const p = pool;
    pool = null;
    try {
      await p.end();
    } catch {}
  }
  if (crmPool) {
    const p = crmPool;
    crmPool = null;
    try {
      await p.end();
    } catch {}
  }
}

export async function initMySqlSchema(): Promise<{ ok: boolean; detail: string }> {
  const cfg = getMySqlConfig();
  const schemaPath = path.join(process.cwd(), "database", "schema.sql");
  const sql = fs.readFileSync(schemaPath, "utf-8");
  const conn = await mysql.createConnection({
    host: cfg.host,
    port: cfg.port,
    user: cfg.user,
    password: cfg.password,
    ssl: buildSslOption(cfg.ssl),
    multipleStatements: true,
    connectTimeout: 5000,
  });
  try {
    await conn.query(sql);
    return { ok: true, detail: `Đã khởi tạo đầy đủ bảng MySQL trong database '${cfg.database}'.` };
  } finally {
    await conn.end();
  }
}
