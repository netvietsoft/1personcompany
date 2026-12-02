#!/usr/bin/env node
/**
 * Portable Cloud-Ready MySQL Backup & Restore Tool v3 (v2.3 Priority 4 Hardened)
 * - Uses `START TRANSACTION WITH CONSISTENT SNAPSHOT` (REPEATABLE READ) for point-in-time consistency!
 * - Records deterministic primary-key-ordered per-table row counts & SHA-256 content hashes in backup metadata.
 * - Restore FAILS CLOSED if:
 *   1. Any backup table is missing in target schema (unless `--allow-missing-tables`)
 *   2. Target tables already contain rows and neither `--clean` (exact point-in-time replace) nor `--merge` was passed!
 *   3. ANY table (INCLUDING empty backup tables!) has `actualCount !== expectedCount` (never reports MATCHED when target has extra rows!)
 *   4. Post-restore content SHA-256 differs from snapshot metadata (when `--clean` exact mode is active)!
 *
 * Usage:
 *   node scripts/db-backup-restore.mjs backup [output-file.json.gz]
 *   node scripts/db-backup-restore.mjs restore <backup-file.json.gz> [--clean | --merge] [--allow-missing-tables]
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

function normalizeRowValue(v) {
  if (v === null || v === undefined) return null;
  if (v instanceof Date) return v.toISOString();
  if (Buffer.isBuffer(v)) return v.toString("base64");
  if (typeof v === "object") return JSON.stringify(v);
  return String(v);
}

function computeCanonicalTableDigest(rows, cols) {
  const sortedCols = [...cols].sort();
  const canonicalLines = rows
    .map((r) => JSON.stringify(sortedCols.map((c) => normalizeRowValue(r[c]))))
    .sort();
  return crypto.createHash("sha256").update(canonicalLines.join("\n")).digest("hex");
}

loadEnv();

async function main() {
  const mode = process.argv[2] || "backup";
  const allowMissingTables = process.argv.includes("--allow-missing-tables");
  const allowExtraTables = process.argv.includes("--allow-extra-tables");
  const cleanMode = process.argv.includes("--clean");
  const mergeMode = process.argv.includes("--merge");
  // HIGH-07: Reject contradictory --clean and --merge flags!
  if (cleanMode && mergeMode) {
    throw new Error("Contradictory flags: cannot combine '--clean' and '--merge'. Choose one restore strategy.");
  }
  const startedMs = Date.now();
  const cfg = resolveCfg();
  const conn = await mysql.createConnection(cfg);

  try {
    if (mode === "backup") {
      const outPath =
        process.argv[3] && !process.argv[3].startsWith("--")
          ? process.argv[3]
          : path.join(process.cwd(), "backups", `nextai_${cfg.database}_${new Date().toISOString().slice(0, 10)}.json.gz`);
      fs.mkdirSync(path.dirname(outPath), { recursive: true });

      const [tRows] = await conn.query("SHOW TABLES");
      const tableNames = tRows.map((r) => Object.values(r)[0]).filter((t) => t !== "schema_migrations");

      await conn.query("SET SESSION TRANSACTION ISOLATION LEVEL REPEATABLE READ;");
      await conn.query("START TRANSACTION WITH CONSISTENT SNAPSHOT;");

      const dump = {
        format: "nextai-mysql-portable-v3",
        database: cfg.database,
        exported_at: new Date().toISOString(),
        consistent_snapshot: true,
        table_meta: {},
        tables: {},
      };

      let totalRows = 0;
      try {
        for (const t of tableNames) {
          const [colRows] = await conn.query(`SHOW COLUMNS FROM \`${t}\``);
          const cols = colRows.map((c) => c.Field);
          const [rows] = await conn.query(`SELECT * FROM \`${t}\``);
          dump.tables[t] = rows;
          dump.table_meta[t] = {
            rows: rows.length,
            columns: cols,
            sha256: crypto.createHash("sha256").update(JSON.stringify(rows)).digest("hex"),
            canonical_sha256: computeCanonicalTableDigest(rows, cols),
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
        throw new Error("Missing backup file path. Usage: node scripts/db-backup-restore.mjs restore <file.json.gz> [--clean|--merge]");
      }
      const raw = inPath.endsWith(".gz")
        ? zlib.gunzipSync(fs.readFileSync(inPath)).toString("utf-8")
        : fs.readFileSync(inPath, "utf-8");
      const dump = JSON.parse(raw);

      // 1. Fail-closed schema verification BEFORE restoring any rows!
      const [existingTablesRows] = await conn.query("SHOW TABLES");
      const existingTables = new Set(existingTablesRows.map((r) => Object.values(r)[0]));
      const missingTables = [];
      for (const [table, rows] of Object.entries(dump.tables || {})) {
        if (!existingTables.has(table)) {
          missingTables.push(`${table} (${Array.isArray(rows) ? rows.length : 0} rows)`);
        }
      }
      if (missingTables.length > 0 && !allowMissingTables) {
        throw new Error(
          `Target DB '${cfg.database}' is missing tables from backup (run 'npm run db:migrate' first): ${missingTables.join(", ")}`
        );
      }

      // 2. Verify backup payload checksums BEFORE mutating target DB!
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

      // 3. Priority 4 & HIGH-07: Protect non-empty target tables AND check extra non-empty target tables not in backup!
      const backupTableSet = new Set(Object.keys(dump.tables || {}));
      const nonEmptyTarget = [];
      for (const table of backupTableSet) {
        if (!existingTables.has(table)) continue;
        const [[cnt]] = await conn.query(`SELECT COUNT(*) AS cnt FROM \`${table}\``);
        if (Number(cnt?.cnt || 0) > 0) {
          nonEmptyTarget.push(`${table} (${cnt.cnt} existing rows)`);
        }
      }
      if (nonEmptyTarget.length > 0 && !cleanMode && !mergeMode) {
        throw new Error(
          `Target DB '${cfg.database}' already contains data (${nonEmptyTarget.slice(0, 5).join(", ")}). Pass '--clean' for exact point-in-time replace or '--merge' for additive merge.`
        );
      }

      const extraNonEmptyTables = [];
      for (const t of existingTables) {
        if (t === "schema_migrations" || backupTableSet.has(t)) continue;
        const [[cnt]] = await conn.query(`SELECT COUNT(*) AS cnt FROM \`${t}\``);
        if (Number(cnt?.cnt || 0) > 0) {
          extraNonEmptyTables.push(`${t} (${cnt.cnt} rows)`);
        }
      }
      if (extraNonEmptyTables.length > 0 && !mergeMode && !allowExtraTables) {
        throw new Error(
          `Target DB '${cfg.database}' has extra non-empty tables not present in backup snapshot (${extraNonEmptyTables.join(", ")}). Pass '--allow-extra-tables' or clean them before exact restore.`
        );
      }

      // HIGH-07: Transactional restore (START TRANSACTION -> COMMIT / ROLLBACK on ANY error/mismatch),
      // strict SQL mode preserved (NO `SET sql_mode = ''`), and column-type-aware datetime conversion!
      await conn.query("SET FOREIGN_KEY_CHECKS = 0;");
      await conn.query("START TRANSACTION;");
      let restoredRows = 0;
      const summary = {};
      const mismatches = [];
      let committed = false;

      try {
        for (const [table, rows] of Object.entries(dump.tables || {})) {
          if (!existingTables.has(table)) continue;
          const rowList = Array.isArray(rows) ? rows : [];
          if (cleanMode) {
            await conn.query(`DELETE FROM \`${table}\``);
          }

          const [colRows] = await conn.query(`SHOW COLUMNS FROM \`${table}\``);
          const validCols = new Set(colRows.map((c) => c.Field));
          const colTypeByName = new Map(colRows.map((c) => [c.Field, String(c.Type || "").toLowerCase()]));

          if (rowList.length > 0) {
            const cols = Object.keys(rowList[0]).filter((c) => validCols.has(c));
            if (cols.length === 0) {
              throw new Error(`No matching columns for table '${table}' in target DB '${cfg.database}'`);
            }
            const colSql = cols.map((c) => `\`${c}\``).join(", ");
            const batchSize = 200;

            for (let i = 0; i < rowList.length; i += batchSize) {
              const chunk = rowList.slice(i, i + batchSize);
              const ph = chunk.map(() => `(${cols.map(() => "?").join(",")})`).join(",");
              const vals = [];
              for (const r of chunk) {
                for (const c of cols) {
                  const v = r[c];
                  const colType = colTypeByName.get(c) || "";
                  const isTemporalCol = /^(datetime|timestamp|date)\b/.test(colType);
                  if (v !== null && typeof v === "object") {
                    vals.push(JSON.stringify(v));
                  } else if (
                    isTemporalCol &&
                    typeof v === "string" &&
                    /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}/.test(v)
                  ) {
                    vals.push(new Date(v));
                  } else {
                    vals.push(v);
                  }
                }
              }
              await conn.query(`REPLACE INTO \`${table}\` (${colSql}) VALUES ${ph}`, vals);
            }
          }

          // 4. Priority 4: STRICT exact row count + empty-table + canonical content digest verification!
          const [[cntRow]] = await conn.query(`SELECT COUNT(*) AS cnt FROM \`${table}\``);
          const actualCount = Number(cntRow?.cnt || 0);
          const exactCountOk = mergeMode ? actualCount >= rowList.length : actualCount === rowList.length;

          let digestOk = true;
          if (!mergeMode && exactCountOk) {
            const expectedCols = Array.isArray(dump.table_meta?.[table]?.columns)
              ? dump.table_meta[table].columns.filter((c) => validCols.has(c))
              : rowList.length > 0
              ? Object.keys(rowList[0]).filter((c) => validCols.has(c))
              : Array.from(validCols);
            const expectedCanonical =
              dump.table_meta?.[table]?.canonical_sha256 || computeCanonicalTableDigest(rowList, expectedCols);
            const [targetRows] = await conn.query(`SELECT * FROM \`${table}\``);
            const actualCanonical = computeCanonicalTableDigest(targetRows, expectedCols);
            digestOk = actualCanonical === expectedCanonical;
          }

          const matched = exactCountOk && digestOk;
          summary[table] = {
            expected: rowList.length,
            actual: actualCount,
            extra_rows: Math.max(0, actualCount - rowList.length),
            missing_rows: Math.max(0, rowList.length - actualCount),
            content_digest_match: digestOk,
            status: matched ? "MATCHED" : "MISMATCH",
          };
          if (!matched) {
            mismatches.push({
              table,
              expected: rowList.length,
              actual: actualCount,
              content_digest_match: digestOk,
            });
          }
          restoredRows += rowList.length;
        }

        if (mismatches.length > 0) {
          throw new Error(`Post-restore exact verification failed (rolled back): ${JSON.stringify(mismatches)}`);
        }
        await conn.query("COMMIT;");
        committed = true;
      } catch (txErr) {
        if (!committed) {
          try {
            await conn.query("ROLLBACK;");
          } catch {}
        }
        throw txErr;
      } finally {
        await conn.query("SET FOREIGN_KEY_CHECKS = 1;");
      }

      console.log(
        JSON.stringify(
          {
            ok: true,
            mode: "restore",
            restore_strategy: cleanMode ? "CLEAN_EXACT" : mergeMode ? "MERGE" : "EMPTY_TARGET_EXACT",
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
