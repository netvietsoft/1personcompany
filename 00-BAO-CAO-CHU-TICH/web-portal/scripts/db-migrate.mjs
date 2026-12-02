#!/usr/bin/env node
/**
 * Versioned MySQL 8.4 Migration Runner (RT-03)
 * - Uses advisory lock (GET_LOCK) to prevent concurrent migration races
 * - Verifies SHA-256 checksum of previously applied migrations
 * - Idempotent across re-runs; never silently drops data on rollback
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
      if (m && !process.env[m[1]]) process.env[m[1]] = m[2].replace(/^["']|["']$/g, "");
    }
  }
}

loadEnv();

const cfg = {
  host: process.env.MYSQL_HOST || "127.0.0.1",
  port: Number(process.env.MYSQL_PORT || 3306),
  user: process.env.MYSQL_USER || "nextai",
  password: process.env.MYSQL_PASSWORD || "nextai_pass_2026",
  database: process.env.MYSQL_DATABASE || "nextai_corp",
  multipleStatements: true,
};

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

  const conn = await mysql.createConnection(cfg);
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
          throw new Error(`Checksum mismatch for already-applied migration ${file}! Create a new version instead of editing applied SQL.`);
        }
        console.log(`[SKIP] ${file} (already applied, checksum verified)`);
        continue;
      }

      console.log(`[APPLY] ${file}...`);
      await conn.query(sql);
      await conn.query(
        "INSERT INTO schema_migrations (version, name, checksum) VALUES (?, ?, ?)",
        [version, file, checksum]
      );
      appliedCount++;
      console.log(`[OK] ${file} applied.`);
    }

    await conn.query("SELECT RELEASE_LOCK('nextai_schema_migrate')");
    console.log(`[DONE] Migrations complete (${appliedCount} newly applied, ${files.length} total).`);
  } finally {
    await conn.end();
  }
}

main().catch((err) => {
  console.error("[ERR] Migration failed:", err.message);
  process.exit(1);
});
