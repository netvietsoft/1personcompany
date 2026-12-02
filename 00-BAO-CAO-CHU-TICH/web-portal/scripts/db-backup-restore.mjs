#!/usr/bin/env node
/**
 * Portable Cloud-Ready MySQL Backup & Restore Tool (Zero dependency on mysqldump.exe!)
 * Exports/Restores all NextAI + CRM tables as gzipped JSON snapshot (`backups/nextai_db_<date>.json.gz`)
 * Works identically on Windows, Linux, Docker, AWS RDS, Aiven, PlanetScale, DigitalOcean Managed MySQL.
 *
 * Usage:
 *   node scripts/db-backup-restore.mjs backup [output-file.json.gz]
 *   node scripts/db-backup-restore.mjs restore <backup-file.json.gz>
 */
import fs from "fs";
import path from "path";
import zlib from "zlib";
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

function resolveCfg() {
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
  const mode = process.argv[2] || "backup";
  const cfg = resolveCfg();
  const conn = await mysql.createConnection(cfg);

  try {
    if (mode === "backup") {
      const outPath =
        process.argv[3] ||
        path.join(process.cwd(), "backups", `nextai_${cfg.database}_${new Date().toISOString().slice(0, 10)}.json.gz`);
      fs.mkdirSync(path.dirname(outPath), { recursive: true });

      const [tRows] = await conn.query("SHOW TABLES");
      const tableNames = tRows.map((r) => Object.values(r)[0]).filter((t) => t !== "schema_migrations");
      const dump = {
        format: "nextai-mysql-portable-v1",
        database: cfg.database,
        exported_at: new Date().toISOString(),
        tables: {},
      };

      let totalRows = 0;
      for (const t of tableNames) {
        const [rows] = await conn.query(`SELECT * FROM \`${t}\``);
        dump.tables[t] = rows;
        totalRows += rows.length;
      }

      const gz = zlib.gzipSync(Buffer.from(JSON.stringify(dump), "utf-8"));
      fs.writeFileSync(outPath, gz);
      console.log(
        JSON.stringify({ ok: true, mode: "backup", database: cfg.database, file: outPath, tables: tableNames.length, total_rows: totalRows, bytes: gz.length }, null, 2)
      );
      return;
    }

    if (mode === "restore") {
      const inPath = process.argv[3];
      if (!inPath || !fs.existsSync(inPath)) {
        throw new Error("Missing backup file path. Usage: node scripts/db-backup-restore.mjs restore <file.json.gz>");
      }
      const raw = inPath.endsWith(".gz")
        ? zlib.gunzipSync(fs.readFileSync(inPath)).toString("utf-8")
        : fs.readFileSync(inPath, "utf-8");
      const dump = JSON.parse(raw);

      await conn.query("SET FOREIGN_KEY_CHECKS = 0;");
      await conn.query("SET sql_mode = '';");
      let restoredRows = 0;
      const summary = {};

      for (const [table, rows] of Object.entries(dump.tables || {})) {
        if (!Array.isArray(rows) || rows.length === 0) {
          summary[table] = 0;
          continue;
        }
        const [colRows] = await conn.query(`SHOW COLUMNS FROM \`${table}\``).catch(() => [[]]);
        const validCols = new Set(colRows.map((c) => c.Field));
        if (validCols.size === 0) continue;
        const cols = Object.keys(rows[0]).filter((c) => validCols.has(c));
        const colSql = cols.map((c) => `\`${c}\``).join(", ");
        const batchSize = 200;

        for (let i = 0; i < rows.length; i += batchSize) {
          const chunk = rows.slice(i, i + batchSize);
          const ph = chunk.map(() => `(${cols.map(() => "?").join(",")})`).join(",");
          const vals = [];
          for (const r of chunk) {
            for (const c of cols) {
              const v = r[c];
              if (v !== null && typeof v === "object") vals.push(JSON.stringify(v));
              else if (typeof v === "string" && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}/.test(v)) vals.push(new Date(v));
              else vals.push(v);
            }
          }
          await conn.query(`REPLACE INTO \`${table}\` (${colSql}) VALUES ${ph}`, vals);
        }
        summary[table] = rows.length;
        restoredRows += rows.length;
      }

      await conn.query("SET FOREIGN_KEY_CHECKS = 1;");
      console.log(JSON.stringify({ ok: true, mode: "restore", database: cfg.database, restored_rows: restoredRows, tables: summary }, null, 2));
      return;
    }

    throw new Error(`Unknown mode '${mode}'. Use 'backup' or 'restore'.`);
  } finally {
    await conn.end();
  }
}

main().catch((err) => {
  console.error("[DB-BACKUP-RESTORE ERROR]", err.message);
  process.exit(1);
});
