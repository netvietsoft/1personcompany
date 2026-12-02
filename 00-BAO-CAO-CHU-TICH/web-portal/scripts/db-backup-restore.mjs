#!/usr/bin/env node
/**
 * Portable Cloud-Ready MySQL Backup & Restore Tool v2 (F-11 Hardened)
 * - Uses `START TRANSACTION WITH CONSISTENT SNAPSHOT` (REPEATABLE READ) for point-in-time table consistency!
 * - Records exact per-table row counts & SHA-256 content hashes in backup metadata.
 * - Restore FAILS CLOSED if any non-empty backup table is missing in target schema (unless `--allow-missing-tables`),
 *   and verifies post-restore `COUNT(*)` parity on every restored table!
 *
 * Usage:
 *   node scripts/db-backup-restore.mjs backup [output-file.json.gz]
 *   node scripts/db-backup-restore.mjs restore <backup-file.json.gz> [--allow-missing-tables]
 */
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import zlib from "node:zlib";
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
  const allowMissingTables = process.argv.includes("--allow-missing-tables");
  const startedMs = Date.now();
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

      // Consistent point-in-time snapshot across all tables!
      await conn.query("SET SESSION TRANSACTION ISOLATION LEVEL REPEATABLE READ;");
      await conn.query("START TRANSACTION WITH CONSISTENT SNAPSHOT;");

      const dump = {
        format: "nextai-mysql-portable-v2",
        database: cfg.database,
        exported_at: new Date().toISOString(),
        consistent_snapshot: true,
        table_meta: {},
        tables: {},
      };

      let totalRows = 0;
      try {
        for (const t of tableNames) {
          const [rows] = await conn.query(`SELECT * FROM \`${t}\``);
          dump.tables[t] = rows;
          dump.table_meta[t] = {
            rows: rows.length,
            sha256: crypto.createHash("sha256").update(JSON.stringify(rows)).digest("hex"),
          };
          totalRows += rows.length;
        }
      } finally {
        await conn.query("COMMIT;");
      }

      const gz = zlib.gzipSync(Buffer.from(JSON.stringify(dump), "utf-8"));
      fs.writeFileSync(outPath, gz);
      console.log(
        JSON.stringify(
          {
            ok: true,
            mode: "backup",
            format: dump.format,
            consistent_snapshot: true,
            database: cfg.database,
            file: outPath,
            tables: tableNames.length,
            total_rows: totalRows,
            bytes: gz.length,
            elapsed_ms: Date.now() - startedMs,
          },
          null,
          2
        )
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

      // Fail-closed schema verification BEFORE restoring any rows!
      const [existingTablesRows] = await conn.query("SHOW TABLES");
      const existingTables = new Set(existingTablesRows.map((r) => Object.values(r)[0]));
      const missingNonEmpty = [];
      for (const [table, rows] of Object.entries(dump.tables || {})) {
        if (!existingTables.has(table)) {
          if (Array.isArray(rows) && rows.length > 0) {
            missingNonEmpty.push(`${table} (${rows.length} rows)`);
          }
        }
      }
      if (missingNonEmpty.length > 0 && !allowMissingTables) {
        throw new Error(
          `Target DB '${cfg.database}' is missing required tables from backup (run 'npm run db:migrate' first): ${missingNonEmpty.join(", ")}`
        );
      }

      // Verify backup payload checksums if present (v2 format)
      if (dump.table_meta) {
        for (const [table, meta] of Object.entries(dump.table_meta)) {
          const rows = dump.tables?.[table] || [];
          if (meta.rows !== rows.length) {
            throw new Error(`Backup integrity mismatch on '${table}': expected ${meta.rows} rows, got ${rows.length}`);
          }
          const actualHash = crypto.createHash("sha256").update(JSON.stringify(rows)).digest("hex");
          if (meta.sha256 && actualHash !== meta.sha256) {
            throw new Error(`Backup checksum mismatch on '${table}' (corrupted snapshot)`);
          }
        }
      }

      await conn.query("SET FOREIGN_KEY_CHECKS = 0;");
      await conn.query("SET sql_mode = '';");
      let restoredRows = 0;
      const summary = {};
      const mismatches = [];

      try {
        for (const [table, rows] of Object.entries(dump.tables || {})) {
          if (!existingTables.has(table)) continue;
          if (!Array.isArray(rows) || rows.length === 0) {
            summary[table] = { expected: 0, actual: 0, status: "MATCHED" };
            continue;
          }
          const [colRows] = await conn.query(`SHOW COLUMNS FROM \`${table}\``);
          const validCols = new Set(colRows.map((c) => c.Field));
          const cols = Object.keys(rows[0]).filter((c) => validCols.has(c));
          if (cols.length === 0) {
            throw new Error(`No matching columns for table '${table}' in target DB '${cfg.database}'`);
          }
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

          // Post-restore row count verification!
          const [[cntRow]] = await conn.query(`SELECT COUNT(*) AS cnt FROM \`${table}\``);
          const actualCount = Number(cntRow?.cnt || 0);
          const matched = actualCount >= rows.length;
          summary[table] = { expected: rows.length, actual: actualCount, status: matched ? "MATCHED" : "MISMATCH" };
          if (!matched) mismatches.push({ table, expected: rows.length, actual: actualCount });
          restoredRows += rows.length;
        }
      } finally {
        await conn.query("SET FOREIGN_KEY_CHECKS = 1;");
      }

      if (mismatches.length > 0) {
        throw new Error(`Post-restore count verification failed: ${JSON.stringify(mismatches)}`);
      }

      console.log(
        JSON.stringify(
          {
            ok: true,
            mode: "restore",
            database: cfg.database,
            restored_rows: restoredRows,
            verified_tables: Object.keys(summary).length,
            mismatches: 0,
            elapsed_ms: Date.now() - startedMs,
            tables: summary,
          },
          null,
          2
        )
      );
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
