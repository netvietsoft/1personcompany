import fs from "fs";
import path from "path";
import mysql, { Pool } from "mysql2/promise";
import type { DbStatus } from "./types";

let pool: Pool | null = null;
let lastProbe: { at: number; status: DbStatus } | null = null;

export function getMySqlConfig() {
  return {
    host: process.env.MYSQL_HOST || "127.0.0.1",
    port: Number(process.env.MYSQL_PORT || 3306),
    user: process.env.MYSQL_USER || "nextai",
    password: process.env.MYSQL_PASSWORD || "nextai_pass_2026",
    database: process.env.MYSQL_DATABASE || "nextai_corp",
  };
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
      waitForConnections: true,
      connectionLimit: 10,
      connectTimeout: 2500,
      charset: "utf8mb4",
      multipleStatements: true,
    });
  }
  return pool;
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
      detail: `Đã kết nối MySQL ${ver} (${cfg.host}:${cfg.port}/${cfg.database})`,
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
      detail: `MySQL chưa kết nối (${cfg.host}:${cfg.port}) — đang chạy JSON Sync Fallback. Chạy 'docker compose up -d' trong web-portal/ để bật MySQL 8.4. [${msg.slice(0, 80)}]`,
    };
    lastProbe = { at: now, status };
    return status;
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
    multipleStatements: true,
    connectTimeout: 4000,
  });
  try {
    await conn.query(sql);
    return { ok: true, detail: `Đã khởi tạo đầy đủ 12 bảng MySQL trong database '${cfg.database}'.` };
  } finally {
    await conn.end();
  }
}
