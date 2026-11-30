#!/usr/bin/env node
import fs from "fs";
import path from "path";
import { spawnSync } from "child_process";
import { fileURLToPath } from "url";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT = path.resolve(__dirname, "..");
const PORTAL_DIR = path.join(ROOT, "00-BAO-CAO-CHU-TICH", "web-portal");

if (process.env.NEXTAI_IN_SETUP === "1" || process.env.SKIP_NEXTAI_POSTINSTALL === "1") {
  process.exit(0);
}

const args = new Set(process.argv.slice(2));
const force = args.has("--force");
const fromPostinstall = args.has("--from-postinstall");
const isWin = process.platform === "win32";

function buildCleanEnv() {
  const cleanEnv = { ...process.env, NEXTAI_IN_SETUP: "1" };
  for (const key of Object.keys(cleanEnv)) {
    if (key.toLowerCase().startsWith("npm_")) {
      delete cleanEnv[key];
    }
  }
  delete cleanEnv.INIT_CWD;
  return cleanEnv;
}

function runNpmStep(label, npmArgs, cwd) {
  console.log(`\n[NextAI Setup] ${label}...`);
  const cmd = isWin ? process.env.ComSpec || "cmd.exe" : "npm";
  const cmdArgs = isWin ? ["/d", "/s", "/c", `npm ${npmArgs.join(" ")}`] : npmArgs;
  const res = spawnSync(cmd, cmdArgs, {
    cwd,
    stdio: "inherit",
    shell: false,
    env: buildCleanEnv(),
  });
  if (res.status !== 0) {
    console.error(`[NextAI Setup] Loi o buoc: ${label} (exit ${res.status ?? 1})`);
    process.exit(res.status || 1);
  }
}

console.log("=================================================================");
console.log("  NEXTAI 1-PERSON COMPANY OS (v5.8) — AUTO SETUP VIA NPM");
console.log("=================================================================");
console.log(`Thu muc Tap doan : ${ROOT}`);
console.log(`Thu muc WebPortal: ${PORTAL_DIR}`);

// 1. Ensure .env.local exists from .env.example (never overwrite existing secrets!)
const envExample = path.join(PORTAL_DIR, ".env.example");
const envLocal = path.join(PORTAL_DIR, ".env.local");
if (!fs.existsSync(envLocal) && fs.existsSync(envExample)) {
  fs.copyFileSync(envExample, envLocal);
  console.log("[NextAI Setup] Da tao .env.local tu .env.example (hay dien API Key & CHAIRMAN_ACCESS_PIN neu mo Tunnel).");
} else if (fs.existsSync(envLocal)) {
  console.log("[NextAI Setup] Giu nguyen .env.local hien co.");
}

// 2. Install Web Portal dependencies if missing or --force
const nextBinCheck = path.join(PORTAL_DIR, "node_modules", "next", "package.json");
if (force || !fs.existsSync(nextBinCheck)) {
  runNpmStep(
    "Cai dat thu vien Web Portal (Next.js, React, MySQL2, Three.js, Lucide)",
    ["install", "--no-audit", "--no-fund"],
    PORTAL_DIR
  );
} else {
  console.log("[NextAI Setup] Thu vien Web Portal (node_modules) da san sang.");
}

// 3. Build Next.js production bundle if missing or --force
const buildIdFile = path.join(PORTAL_DIR, ".next", "BUILD_ID");
if (force || !fs.existsSync(buildIdFile)) {
  runNpmStep("Build ban production Next.js Web Portal", ["run", "build"], PORTAL_DIR);
} else {
  console.log("[NextAI Setup] Ban build production (.next) da san sang.");
}

// 4. Optional rule compliance verification (if python is available)
const pyCmd = isWin ? "python" : "python3";
const auditRes = spawnSync(pyCmd, ["Rule_for_Agents/validators/agent_rule_enforcer.py", "audit"], {
  cwd: ROOT,
  encoding: "utf-8",
});
if (auditRes.status === 0 && auditRes.stdout) {
  try {
    const parsed = JSON.parse(auditRes.stdout);
    console.log(`[NextAI Setup] Kiem toan Rule_for_Agents: ${parsed.verdict} (Logs: ${parsed.total_post_task_logs}, Lessons: ${parsed.total_lessons_learned})`);
  } catch {
    // Non-fatal
  }
} else if (!fromPostinstall) {
  console.log("[NextAI Setup] Bo qua buoc kiem toan Python (chua cai Python — Web Portal Node.js van chay binh thuong).");
}

console.log("\n[NextAI Setup] HOAN TAT! Chay lenh sau de mo Web Portal Chu Tich:");
console.log("  npm start   ->  http://127.0.0.1:3000\n");
