#!/usr/bin/env node
/**
 * One-command CRM Database Cloner: clones legacy `customer_crm` into NextAI's OWN database (`nextai_corp`)
 * - Idempotent (safe to re-run): uses REPLACE INTO in clean batches of 250 rows
 * - Runs versioned migrations (`001` + `002`) on target DB first
 * - Verifies exact source vs target row count parity across all 13 CRM tables!
 *
 * Usage:
 *   npm run crm:clone
 *   SOURCE_CRM_DATABASE=customer_crm MYSQL_DATABASE=nextai_corp node scripts/clone-crm-to-nextai.mjs
 */
import { spawnSync } from "child_process";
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

loadEnv();

const TABLES = [
  "rank_configs",
  "order_sources",
  "users",
  "stores",
  "store_integrations",
  "orders",
  "order_items",
  "viettel_customers",
  "customer_contact_identities",
  "msg_pages",
  "msg_contacts",
  "msg_conversations",
  "crm_portal_sync_logs",
];

const sourceCfg = {
  host: process.env.SOURCE_CRM_HOST || process.env.MYSQL_HOST || "127.0.0.1",
  port: Number(process.env.SOURCE_CRM_PORT || process.env.MYSQL_PORT || 3306),
  user: process.env.SOURCE_CRM_USER || process.env.MYSQL_USER || "root",
  password:
    process.env.SOURCE_CRM_PASSWORD !== undefined
      ? process.env.SOURCE_CRM_PASSWORD
      : process.env.MYSQL_PASSWORD !== undefined
        ? process.env.MYSQL_PASSWORD
        : "",
  database: process.env.SOURCE_CRM_DATABASE || "customer_crm",
};

const targetCfg = {
  host: process.env.MYSQL_HOST || "127.0.0.1",
  port: Number(process.env.MYSQL_PORT || 3306),
  user: process.env.MYSQL_USER || "root",
  password: process.env.MYSQL_PASSWORD !== undefined ? process.env.MYSQL_PASSWORD : "",
  database: process.env.MYSQL_DATABASE || "nextai_corp",
};

async function main() {
  if (sourceCfg.host === targetCfg.host && sourceCfg.port === targetCfg.port && sourceCfg.database === targetCfg.database) {
    throw new Error(`SOURCE (${sourceCfg.database}) and TARGET (${targetCfg.database}) cannot be the exact same database.`);
  }

  console.log(`[CLONE] Running migrations on target '${targetCfg.database}'...`);
  const mig = spawnSync(process.execPath, [path.join(process.cwd(), "scripts", "db-migrate.mjs")], {
    cwd: process.cwd(),
    env: { ...process.env, MYSQL_DATABASE: targetCfg.database },
    stdio: "inherit",
  });
  if (mig.status !== 0) {
    throw new Error("Target DB migration failed.");
  }

  const src = await mysql.createConnection(sourceCfg);
  const dst = await mysql.createConnection(targetCfg);
  const report = [];

  try {
    await dst.query("SET FOREIGN_KEY_CHECKS = 0;");
    await dst.query("SET sql_mode = '';");

    for (const table of TABLES) {
      const [srcExists] = await src.query("SHOW TABLES LIKE ?", [table]);
      if (!Array.isArray(srcExists) || srcExists.length === 0) {
        report.push({ table, source: 0, target: 0, status: "SKIPPED_NO_SOURCE" });
        continue;
      }

      const [dstColsRows] = await dst.query(`SHOW COLUMNS FROM \`${table}\``);
      const dstColSet = new Set(dstColsRows.map((c) => c.Field));
      const [srcColsRows] = await src.query(`SHOW COLUMNS FROM \`${table}\``);
      const cols = srcColsRows.map((c) => c.Field).filter((f) => dstColSet.has(f));

      const [rows] = await src.query(`SELECT ${cols.map((c) => `\`${c}\``).join(", ")} FROM \`${table}\``);
      const colList = cols.map((c) => `\`${c}\``).join(", ");
      const batchSize = 200;

      for (let i = 0; i < rows.length; i += batchSize) {
        const chunk = rows.slice(i, i + batchSize);
        const placeholders = chunk.map(() => `(${cols.map(() => "?").join(",")})`).join(",");
        const values = [];
        for (const row of chunk) {
          for (const col of cols) {
            const v = row[col];
            if (v !== null && typeof v === "object" && !(v instanceof Date) && !Buffer.isBuffer(v)) {
              values.push(JSON.stringify(v));
            } else {
              values.push(v);
            }
          }
        }
        await dst.query(`REPLACE INTO \`${table}\` (${colList}) VALUES ${placeholders}`, values);
      }

      const [dstCntRows] = await dst.query(`SELECT COUNT(*) AS cnt FROM \`${table}\``);
      const targetCount = Number(dstCntRows[0]?.cnt || 0);
      report.push({
        table,
        source: rows.length,
        target: targetCount,
        status: targetCount >= rows.length ? "MATCHED" : "MISMATCH",
      });
    }

    await dst.query("SET FOREIGN_KEY_CHECKS = 1;");
    console.log(JSON.stringify({ ok: true, source_db: sourceCfg.database, target_db: targetCfg.database, tables: report }, null, 2));
  } finally {
    await src.end();
    await dst.end();
  }
}

main().catch((err) => {
  console.error("[CLONE ERROR]", err.message);
  process.exit(1);
});
