#!/usr/bin/env node
/**
 * Cross-platform (Windows + Linux) automated test runner for NextAI Runtime Coordinator v2 (RT-10).
 * Compiles TypeScript runtime modules + test suite into `.tmp-runtime-test/` and executes via Node built-in `node:test`.
 */

import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";

const cwd = process.cwd();
const outDir = path.join(cwd, ".tmp-runtime-test");

function cleanup() {
  try {
    fs.rmSync(outDir, { recursive: true, force: true });
  } catch {}
}

cleanup();

const tscBin = path.join(cwd, "node_modules", "typescript", "bin", "tsc");
const compile = spawnSync(process.execPath, [tscBin, "-p", "tsconfig.runtime-test.json"], {
  cwd,
  stdio: "inherit",
});

if (compile.status !== 0) {
  cleanup();
  process.exit(compile.status || 1);
}

const unitTestFile = path.join(cwd, "tests", "runtime-unit.test.mjs");
const testFile = path.join(outDir, "tests", "runtime-v2.test.js");
const run = spawnSync(process.execPath, ["--test", unitTestFile, testFile], {
  cwd,
  stdio: "inherit",
});

cleanup();
process.exit(run.status ?? 1);
