#!/usr/bin/env node
/**
 * Versioned MySQL 8.4 Migration Runner (RT-03 + Cloud Portable CRM 002)
 * - Supports single `DATABASE_URL` (Cloud PaaS) OR `MYSQL_HOST/PORT/USER/PASSWORD/DATABASE` + `MYSQL_SSL=true`
 * - Auto-creates target database if permitted (`CREATE DATABASE IF NOT EXISTS`)
 * - Uses advisory lock (`GET_LOCK`) and SHA-256 checksum verification
 */
import crypto from "crypto";
import fs from "fs";
import path from "path";
import mysql from "mysql2/promise";

function loadEnv() {
  for (const fname of [".env.local", ".env"]) {
    const p = path.join(process.cwd(), fname);
    if (!fs.existsSync(p)) continue;
    for (const line of fs.readFileSync(p, "utf-8").split(/\r?\n/)) {
      const m = line.match(/^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)\s*$/);
      if (m && process.env[m[1]] === undefined) {
        process.env[m[1]] = m[2].replace(/^["']|["']$/g, "");
      }
    }
  }
}

function resolveMySqlConfig() {
  const urlStr = (process.env.DATABASE_URL || process.env.MYSQL_URL || "").trim();
  const sslEnabled =
    process.env.MYSQL_SSL === "true" ||
    process.env.MYSQL_SSL === "1" ||
    /ssl-mode=REQUIRED|ssl=true/i.test(urlStr);

  if (/^mysql:\/\//i.test(urlStr)) {
    const u = new URL(urlStr);
    return {
      host: u.hostname || "127.0.0.1",
      port: Number(u.port || 3306),
      user: decodeURIComponent(u.username || "root"),
      password: decodeURIComponent(u.password || ""),
      database: (u.pathname || "/nextai_corp").replace(/^\/+/, "") || "nextai_corp",
      ssl: sslEnabled ? { rejectUnauthorized: process.env.MYSQL_SSL_REJECT_UNAUTHORIZED !== "false" } : undefined,
    };
  }

  return {
    host: process.env.MYSQL_HOST || "127.0.0.1",
    port: Number(process.env.MYSQL_PORT || 3306),
    user: process.env.MYSQL_USER || "root",
    password: process.env.MYSQL_PASSWORD !== undefined ? process.env.MYSQL_PASSWORD : "",
    database: process.env.MYSQL_DATABASE || "nextai_corp",
    ssl: sslEnabled ? { rejectUnauthorized: process.env.MYSQL_SSL_REJECT_UNAUTHORIZED !== "false" } : undefined,
  };
}

loadEnv();

async function main() {
  const migDir = path.join(process.cwd(), "database", "migrations");
  if (!fs.existsSync(migDir)) {
    console.log("[MIGRATE] No database/migrations directory found.");
    return;
  }

  const files = fs
    .readdirSync(migDir)
    .filter((f) => /^\d+_.*\.sql$/i.test(f))
    .sort();

  const cfg = resolveMySqlConfig();

  // Auto-create database if user has CREATE privilege (gracefully ignored on managed DBs where DB already exists)
  try {
    const adminConn = await mysql.createConnection({
      host: cfg.host,
      port: cfg.port,
      user: cfg.user,
      password: cfg.password,
      ssl: cfg.ssl,
      connectTimeout: 5000,
    });
    await adminConn.query(
      `CREATE DATABASE IF NOT EXISTS \`${cfg.database.replace(/`/g, "")}\` CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci`
    );
    await adminConn.end();
  } catch {}

  const conn = await mysql.createConnection({
    ...cfg,
    multipleStatements: true,
    connectTimeout: 8000,
  });

  try {
    const [lockRows] = await conn.query("SELECT GET_LOCK('nextai_schema_migrate', 15) AS acquired");
    const acquired = Array.isArray(lockRows) && Number(lockRows[0]?.acquired || 0) === 1;
    if (!acquired) {
      throw new Error("Could not acquire MySQL migration lock 'nextai_schema_migrate'.");
    }

    await conn.query(`
      CREATE TABLE IF NOT EXISTS schema_migrations (
        version VARCHAR(64) PRIMARY KEY,
        name VARCHAR(255) NOT NULL,
        checksum VARCHAR(64) NOT NULL,
        applied_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3)
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
    `);

    const [appliedRows] = await conn.query("SELECT version, checksum FROM schema_migrations");
    const appliedMap = new Map(
      (Array.isArray(appliedRows) ? appliedRows : []).map((r) => [String(r.version), String(r.checksum)])
    );

    let appliedCount = 0;
    for (const file of files) {
      const version = file.split("_")[0];
      const sql = fs.readFileSync(path.join(migDir, file), "utf-8");
      const checksum = crypto.createHash("sha256").update(sql).digest("hex");

      if (appliedMap.has(version)) {
        if (appliedMap.get(version) !== checksum) {
          throw new Error(
            `Checksum mismatch for already-applied migration ${file}! Create a new version instead of editing applied SQL.`
          );
        }
        console.log(`[SKIP] ${file} (already applied, checksum verified)`);
        continue;
      }

      console.log(`[APPLY] ${file} -> ${cfg.host}:${cfg.port}/${cfg.database}...`);
      await conn.query(sql);
      await conn.query("INSERT INTO schema_migrations (version, name, checksum) VALUES (?, ?, ?)", [
        version,
        file,
        checksum,
      ]);
      appliedCount++;
      console.log(`[OK] ${file} applied.`);
    }

    await conn.query("SELECT RELEASE_LOCK('nextai_schema_migrate')");
    console.log(
      `[DONE] Migrations complete on ${cfg.database} (${appliedCount} newly applied, ${files.length} total).`
    );
  } finally {
    await conn.end();
  }
}

main().catch((err) => {
  console.error("[ERR] Migration failed:", err.message);
  process.exit(1);
});
