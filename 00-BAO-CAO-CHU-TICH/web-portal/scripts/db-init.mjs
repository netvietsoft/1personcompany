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
  multipleStatements: true,
};

async function main() {
  const schemaPath = path.join(process.cwd(), "database", "schema.sql");
  const sql = fs.readFileSync(schemaPath, "utf-8");
  const conn = await mysql.createConnection(cfg);
  try {
    await conn.query(sql);
    console.log(`[OK] Initialized MySQL database schema at ${cfg.host}:${cfg.port}/${process.env.MYSQL_DATABASE || "nextai_corp"}`);
  } finally {
    await conn.end();
  }
}

main().catch((err) => {
  console.error("[ERR] Failed to initialize MySQL:", err.message);
  process.exit(1);
});
