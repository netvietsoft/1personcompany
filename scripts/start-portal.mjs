#!/usr/bin/env node
import fs from "fs";
import path from "path";
import { spawn, spawnSync } from "child_process";
import { fileURLToPath } from "url";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT = path.resolve(__dirname, "..");
const PORTAL_DIR = path.join(ROOT, "00-BAO-CAO-CHU-TICH", "web-portal");
const PORT = process.env.PORT || "3000";
const isWin = process.platform === "win32";

// Ensure installed & built before starting
const buildIdFile = path.join(PORTAL_DIR, ".next", "BUILD_ID");
const nextCli = path.join(PORTAL_DIR, "node_modules", "next", "dist", "bin", "next");
if (!fs.existsSync(nextCli) || !fs.existsSync(buildIdFile)) {
  console.log("[NextAI] Phat hien chua build Web Portal — dang chay setup tu dong...");
  const setupRes = spawnSync(process.execPath, [path.join(__dirname, "setup.mjs")], {
    cwd: ROOT,
    stdio: "inherit",
  });
  if (setupRes.status !== 0) process.exit(setupRes.status || 1);
}

// Stop stale process on PORT on Windows so browser never hits ChunkLoadError
if (isWin) {
  spawnSync(
    "powershell",
    [
      "-NoProfile",
      "-ExecutionPolicy",
      "Bypass",
      "-Command",
      `Get-NetTCPConnection -LocalPort ${PORT} -State Listen -ErrorAction SilentlyContinue | ForEach-Object { Stop-Process -Id $_.OwningProcess -Force -ErrorAction SilentlyContinue }`,
    ],
    { stdio: "ignore" }
  );
}

console.log("=================================================================");
console.log(`  NEXTAI 1-PERSON COMPANY OS — http://127.0.0.1:${PORT}`);
console.log("=================================================================");

const child = spawn(process.execPath, [nextCli, "start", "-H", "0.0.0.0", "-p", String(PORT)], {
  cwd: PORTAL_DIR,
  stdio: "inherit",
  env: { ...process.env, NEXTAI_GROUP_ROOT: process.env.NEXTAI_GROUP_ROOT || ROOT },
});

child.on("exit", (code) => process.exit(code ?? 0));
process.on("SIGINT", () => child.kill("SIGINT"));
process.on("SIGTERM", () => child.kill("SIGTERM"));
