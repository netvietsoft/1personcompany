#!/usr/bin/env node
import path from "path";
import { spawnSync } from "child_process";
import { fileURLToPath } from "url";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT = path.resolve(__dirname, "..");

const [cmd = "help", ...rest] = process.argv.slice(2);

function runNode(scriptName, extraArgs = []) {
  const res = spawnSync(process.execPath, [path.join(__dirname, scriptName), ...extraArgs], {
    cwd: ROOT,
    stdio: "inherit",
  });
  process.exit(res.status ?? 0);
}

if (cmd === "setup" || cmd === "install") {
  runNode("setup.mjs", rest.includes("--force") ? ["--force"] : []);
} else if (cmd === "start") {
  runNode("start-portal.mjs");
} else if (cmd === "audit") {
  const py = process.platform === "win32" ? "python" : "python3";
  const res = spawnSync(py, ["Rule_for_Agents/validators/agent_rule_enforcer.py", "audit"], {
    cwd: ROOT,
    stdio: "inherit",
  });
  process.exit(res.status ?? 0);
} else {
  console.log(`
NextAI 1-Person Company OS (v5.8) CLI
-------------------------------------
Cach dung:
  1personcompany setup [--force]   Cai dat thu vien Web Portal, tao .env.local va build Next.js
  1personcompany start             Khoi dong Web Portal Chu Tich tai http://127.0.0.1:3000
  1personcompany audit             Chay kiem toan luat cung Rule_for_Agents/

Hoac dung truc tiep bang npm trong thu muc repo:
  npm install                      Tu dong cai & build toan bo he thong
  npm start                        Mo Web Portal Chu Tich (http://127.0.0.1:3000)
  npm run dev                      Chay che do lap trinh (hot reload)
  npm run audit:rules              Kiem toan tuan thu Rule_for_Agents
  npm run db:up                    Bat MySQL 8.4 + Adminer qua Docker
  npm run tunnel                   Mo Cloudflare Quick Tunnel
`);
}
