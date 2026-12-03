#!/usr/bin/env node
/**
 * NextAI Runtime v2.4 Built-In Automated Report & Code Verifier (`scripts/runtime-verifier.mjs`)
 * - Strictly independent actor (`verifier-bot-01`, NEVER the executing employee_id).
 * - Automatically produces hard-naming-rule compliant `primary_report` AND (for code tasks)
 *   executes real machine checks (`tsc --noEmit`, `node --test`), writes a DISTINCT `verification_log`,
 *   captures commit_sha, tree_digest, execution_id, exit_code, stdout/stderr, and records HMAC-SHA256
 *   attested check receipts into `runtime_v2.sqlite` (or Portal `/api/runtime/v1/runs/[id]/checks`).
 * - Fail-closed attestation: refuses to sign if `RUNTIME_ATTESTATION.key` cannot be read/created securely.
 *
 * Usage (CLI):
 *   node scripts/runtime-verifier.mjs --run-id <RUN_ID> [--root <GROUP_ROOT>] [--cwd <VERIFY_CWD>]
 */

import { spawnSync } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const PORTAL_ROOT_DEFAULT = path.resolve(__dirname, "..");

function utcIso() {
  return new Date().toISOString();
}

function nowDmyVn() {
  const vn = new Date(Date.now() + 7 * 60 * 60 * 1000);
  const pad = (n) => String(n).padStart(2, "0");
  return `${pad(vn.getUTCDate())}_${pad(vn.getUTCMonth() + 1)}_${vn.getUTCFullYear()}`;
}

function genId(prefix) {
  return `${prefix}-${Date.now().toString(36).toUpperCase()}-${crypto.randomBytes(4).toString("hex").toUpperCase()}`;
}

function sha256Hex(data) {
  return crypto.createHash("sha256").update(data).digest("hex");
}

function sha256File(filePath) {
  return crypto.createHash("sha256").update(fs.readFileSync(filePath)).digest("hex");
}

function isManualCheckName(name) {
  // Unified canonical manual-check rule matching src/lib/runtime/artifact-validator.ts:147!
  return /^(manual_review|manual:|human:|director_review|chairman_review)/i.test(String(name || "").trim());
}

function isPathContainedReal(baseDir, candidatePath) {
  try {
    const baseReal = fs.realpathSync(path.resolve(baseDir));
    const candReal = fs.realpathSync(path.resolve(candidatePath));
    const rel = path.relative(baseReal, candReal);
    return rel === "" || (!rel.startsWith("..") && !path.isAbsolute(rel));
  } catch {
    return false;
  }
}

function parseValidationResult(raw) {
  if (!raw) return {};
  if (typeof raw === "object") return raw;
  try {
    return JSON.parse(String(raw));
  } catch {
    return {};
  }
}

function isActiveValidArtifactRow(row) {
  const vr = parseValidationResult(row?.validation_result);
  return vr.valid === true && !vr.superseded_by_epoch;
}

function ensureVerifierSchemaColumns(db) {
  try {
    const cols = db.prepare("PRAGMA table_info(runtime_check_receipts)").all();
    const names = new Set(cols.map((c) => String(c.name)));
    if (!names.has("artifact_catalog_sha256")) {
      db.exec("ALTER TABLE runtime_check_receipts ADD COLUMN artifact_catalog_sha256 TEXT NOT NULL DEFAULT '';");
    }
    if (!names.has("execution_id")) {
      db.exec("ALTER TABLE runtime_check_receipts ADD COLUMN execution_id TEXT NOT NULL DEFAULT '';");
    }
    if (!names.has("commit_sha")) {
      db.exec("ALTER TABLE runtime_check_receipts ADD COLUMN commit_sha TEXT NOT NULL DEFAULT '';");
    }
    if (!names.has("tree_digest")) {
      db.exec("ALTER TABLE runtime_check_receipts ADD COLUMN tree_digest TEXT NOT NULL DEFAULT '';");
    }
  } catch {}
}

function sanitizePascalToken(raw, fallback) {
  const ascii = String(raw || "")
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/đ/g, "d")
    .replace(/Đ/g, "D")
    .replace(/[^A-Za-z0-9]+/g, " ")
    .trim();
  if (!ascii) return fallback;
  const joined = ascii
    .split(/\s+/)
    .filter(Boolean)
    .map((w) => w.charAt(0).toUpperCase() + w.slice(1))
    .join("");
  return (joined || fallback).slice(0, 48);
}

function resolveDeptCode(groupRoot, departmentId) {
  const candidates = [
    path.join(groupRoot, "00-HE-THONG-THONG-TIN-CHUNG", "01-DINH-HUONG-TAM-NHIN", "company.config.json"),
    path.join(groupRoot, "company.config.json"),
  ];
  for (const cfgPath of candidates) {
    if (!fs.existsSync(cfgPath)) continue;
    try {
      const cfg = JSON.parse(fs.readFileSync(cfgPath, "utf-8"));
      const d = (cfg.departments_registry || []).find(
        (x) => x.id === departmentId || x.code === departmentId
      );
      if (d?.code) return String(d.code).toUpperCase().replace(/[^A-Z0-9]/g, "") || "SPCN";
    } catch {}
  }
  const map = {
    "orch-san-pham-cong-nghe": "SPCN",
    "orch-marketing": "MKT",
    "orch-kinh-doanh": "KD",
    "orch-ceo": "CEO",
    "orch-ban-giam-sat": "BGS",
    "orch-tai-chinh": "TCKT",
    "orch-nhan-su": "NS",
    "orch-van-hanh": "VHHT",
    "orch-dau-tu": "DTDA",
    "orch-van-phong-chu-tich": "VPCT",
  };
  return map[String(departmentId || "").trim()] || "SPCN";
}

/**
 * Fail-closed attestation secret loader matching `src/lib/runtime/policy.ts` (v2.4 Finding #4).
 * NEVER falls back to a predictable root-derived hash!
 */
export function loadFailClosedAttestationSecret(groupRoot) {
  const envKeyRaw = process.env.NEXTAI_RUNTIME_ATTESTATION_KEY;
  if (envKeyRaw !== undefined && String(envKeyRaw).trim().length > 0) {
    const envKey = String(envKeyRaw).trim();
    if (envKey.length >= 32) return envKey;
    const e = new Error(
      `ATTESTATION_KEY_UNAVAILABLE: Biến môi trường NEXTAI_RUNTIME_ATTESTATION_KEY ngắn hơn 32 ký tự (length=${envKey.length}). Từ chối ký để đảm bảo fail-closed.`
    );
    e.code = "ATTESTATION_KEY_UNAVAILABLE";
    throw e;
  }
  const keyPath = path.join(groupRoot, "00-BAO-CAO-CHU-TICH", "RUNTIME_ATTESTATION.key");
  try {
    if (fs.existsSync(keyPath)) {
      const existing = fs.readFileSync(keyPath, "utf-8").trim();
      if (existing.length >= 32) return existing;
      throw new Error(`Attestation key at '${keyPath}' is shorter than 32 chars.`);
    }
    fs.mkdirSync(path.dirname(keyPath), { recursive: true });
    const generated = crypto.randomBytes(32).toString("hex");
    try {
      fs.writeFileSync(keyPath, generated + "\n", { encoding: "utf-8", flag: "wx", mode: 0o600 });
      return generated;
    } catch (e) {
      if (e?.code === "EEXIST" && fs.existsSync(keyPath)) {
        const raced = fs.readFileSync(keyPath, "utf-8").trim();
        if (raced.length >= 32) return raced;
      }
      throw e;
    }
  } catch (err) {
    const code = err?.code || "KEY_IO_ERROR";
    const e = new Error(
      `ATTESTATION_KEY_UNAVAILABLE: Không thể đọc/khởi tạo khóa ký biên nhận tại '${keyPath}' (${code}). Dừng ký biên nhận để bảo vệ tính toàn vẹn.`
    );
    e.code = "ATTESTATION_KEY_UNAVAILABLE";
    throw e;
  }
}

export function computeMachineCheckAttestation(groupRoot, fields) {
  const secret = loadFailClosedAttestationSecret(groupRoot);
  const payload = [
    fields.run_id,
    fields.task_id,
    String(fields.task_revision),
    fields.check_name,
    fields.command,
    String(fields.exit_code),
    fields.passed ? "1" : "0",
    fields.artifact_sha256 || "",
    fields.raw_output_hash || "",
  ].join("|");
  const sig = crypto.createHmac("sha256", secret).update(payload, "utf-8").digest("hex");
  return `hmac-sha256:${fields.raw_output_hash}:${sig}`;
}

export function computeArtifactCatalogSha256(artifacts) {
  const active = (artifacts || [])
    .filter((a) => {
      const vr = typeof a.validation_result === "string"
        ? (() => { try { return JSON.parse(a.validation_result); } catch { return {}; } })()
        : (a.validation_result || {});
      return vr.valid === true && !vr.superseded_by_epoch;
    })
    .map((a) => [
      String(a.artifact_role || "primary_report"),
      String(a.output_relative_path || "").replace(/\\/g, "/"),
      String(a.sha256 || ""),
    ])
    .sort((x, y) => x.join("|").localeCompare(y.join("|")));
  return sha256Hex(JSON.stringify(active));
}

function computeCodeVersionFingerprint(verifyCwd) {
  let commitSha = "no-git";
  try {
    const g = spawnSync("git", ["rev-parse", "HEAD"], {
      cwd: verifyCwd,
      encoding: "utf-8",
      timeout: 5000,
      windowsHide: true,
    });
    if (g.status === 0 && g.stdout.trim()) {
      commitSha = g.stdout.trim();
    }
  } catch {}

  // Compute deterministic tree_digest over checked source files + git dirty status (max 5000 files, records truncated flag)
  let gitDirtyStatus = "";
  try {
    const st = spawnSync("git", ["status", "--porcelain"], {
      cwd: verifyCwd,
      encoding: "utf-8",
      timeout: 5000,
      windowsHide: true,
    });
    if (st.status === 0) gitDirtyStatus = String(st.stdout || "").trim();
  } catch {}

  const ignored = new Set(["node_modules", ".next", ".git", "backups", ".turbo", "dist", "coverage", ".tmp-runtime-test"]);
  const MAX_HASHED_FILES = 5000;
  let truncated = false;
  const fileEntries = [];
  function walk(dir, relPrefix) {
    if (fileEntries.length >= MAX_HASHED_FILES) {
      truncated = true;
      return;
    }
    let entries = [];
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name));
    } catch {
      return;
    }
    for (const ent of entries) {
      if (fileEntries.length >= MAX_HASHED_FILES) {
        truncated = true;
        break;
      }
      if (ignored.has(ent.name)) continue;
      const full = path.join(dir, ent.name);
      const rel = relPrefix ? `${relPrefix}/${ent.name}` : ent.name;
      if (ent.isDirectory()) {
        walk(full, rel);
      } else if (ent.isFile()) {
        const ext = path.extname(ent.name).toLowerCase();
        if ([".ts", ".tsx", ".js", ".mjs", ".cjs", ".json", ".sql"].includes(ext)) {
          try {
            const st = fs.statSync(full);
            if (st.size <= 2 * 1024 * 1024) {
              fileEntries.push(`${rel}:${sha256File(full)}`);
            }
          } catch {}
        }
      }
    }
  }
  walk(verifyCwd, "");
  const treeDigest = sha256Hex(`commit:${commitSha}\ndirty:${gitDirtyStatus}\n${fileEntries.join("\n")}`);
  return { commit_sha: commitSha, tree_digest: treeDigest, hashed_files_count: fileEntries.length, truncated };
}

function buildSanitizedChildEnv(scratchTmpDir = "") {
  const safe = {};
  const secretKeyRe = /(SECRET|TOKEN|PASSWORD|PASSWD|API_KEY|PRIVATE_KEY|ATTESTATION|CHAIRMAN_ACCESS_PIN|COOKIE|AUTH|CREDENTIAL)/i;
  // Strip ALL NEXTAI_* control paths/keys + secrets + nested node:test context vars (V25-MED-03 + nested test safety)
  const stripExactKeys = new Set(["NODE_TEST_CONTEXT", "TEST_CONTEXT"]);
  for (const [k, v] of Object.entries(process.env)) {
    if (v === undefined) continue;
    if (secretKeyRe.test(k)) continue;
    if (/^NEXTAI_/i.test(k)) continue;
    if (stripExactKeys.has(k)) continue;
    safe[k] = v;
  }
  if (scratchTmpDir) {
    safe.TMP = scratchTmpDir;
    safe.TEMP = scratchTmpDir;
    safe.TMPDIR = scratchTmpDir;
  }
  return safe;
}

const VERIFIER_IGNORED_DIRS = new Set([
  "node_modules",
  ".next",
  ".git",
  "backups",
  ".turbo",
  "dist",
  "coverage",
  ".tmp-runtime-test",
]);

function collectJsFilesRecursive(baseDir, relDir, out) {
  const absDir = relDir ? path.join(baseDir, relDir) : baseDir;
  if (!fs.existsSync(absDir)) return;
  let entries = [];
  try {
    entries = fs.readdirSync(absDir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name));
  } catch {
    return;
  }
  for (const ent of entries) {
    if (VERIFIER_IGNORED_DIRS.has(ent.name)) continue;
    const rel = relDir ? path.join(relDir, ent.name) : ent.name;
    if (ent.isDirectory()) {
      collectJsFilesRecursive(baseDir, rel, out);
    } else if (ent.isFile() && /\.(m|c)?js$/i.test(ent.name)) {
      out.push(path.join(baseDir, rel));
    }
  }
}

function collectTestFilesRecursive(baseDir, relDir, out) {
  const absDir = relDir ? path.join(baseDir, relDir) : baseDir;
  if (!fs.existsSync(absDir)) return;
  let entries = [];
  try {
    entries = fs.readdirSync(absDir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name));
  } catch {
    return;
  }
  for (const ent of entries) {
    if (VERIFIER_IGNORED_DIRS.has(ent.name)) continue;
    const rel = relDir ? path.join(relDir, ent.name) : ent.name;
    if (ent.isDirectory()) {
      collectTestFilesRecursive(baseDir, rel, out);
    } else if (ent.isFile()) {
      if (/\.test\.(m|c)?js$/i.test(ent.name) && ent.name !== "runtime-v2.test.mjs") {
        out.push(rel);
      }
    }
  }
}

function resolveVerifyCwd(db, groupRoot, run, explicitCwd, policySnap = {}) {
  const isAllowedCwd = (cand) =>
    Boolean(cand) &&
    fs.existsSync(cand) &&
    (isPathContainedReal(groupRoot, cand) || isPathContainedReal(PORTAL_ROOT_DEFAULT, cand));

  if (explicitCwd && isAllowedCwd(explicitCwd)) return path.resolve(explicitCwd);
  const targetCwd = String(policySnap?.verification_target?.cwd || "").trim();
  if (targetCwd) {
    const resolvedTarget = path.isAbsolute(targetCwd) ? path.resolve(targetCwd) : path.resolve(groupRoot, targetCwd);
    if (isAllowedCwd(resolvedTarget)) return resolvedTarget;
    throw new Error(`Locked verification_target.cwd '${targetCwd}' does not exist or escapes allowed workspace boundaries.`);
  }
  if (run.workspace_id) {
    try {
      const ws = db.prepare("SELECT canonical_path FROM runtime_workspaces WHERE id = ?").get(run.workspace_id);
      if (ws?.canonical_path && isAllowedCwd(ws.canonical_path)) {
        return path.resolve(ws.canonical_path);
      }
    } catch {}
  }
  const envDir = String(process.env.NEXTAI_VERIFIER_TARGET_DIR || "").trim();
  if (envDir && isAllowedCwd(envDir)) return path.resolve(envDir);
  const portalInRoot = path.join(groupRoot, "00-BAO-CAO-CHU-TICH", "web-portal");
  if (fs.existsSync(path.join(portalInRoot, "tsconfig.json"))) return portalInRoot;
  if (fs.existsSync(path.join(groupRoot, "tsconfig.json"))) return groupRoot;
  return PORTAL_ROOT_DEFAULT;
}

function findTscBinary(verifyCwd) {
  const candidates = [
    path.join(verifyCwd, "node_modules", "typescript", "bin", "tsc"),
    path.join(PORTAL_ROOT_DEFAULT, "node_modules", "typescript", "bin", "tsc"),
  ];
  return candidates.find((p) => fs.existsSync(p)) || "";
}

function runMachineCheckCommand(checkName, verifyCwd, policySnap = {}) {
  const startedMs = Date.now();
  const normalized = String(checkName || "").trim().toLowerCase();
  const childEnv = buildSanitizedChildEnv();

  if (normalized === "typecheck_pass") {
    const tsconfigPath = path.join(verifyCwd, "tsconfig.json");
    const tscBin = findTscBinary(verifyCwd);
    if (fs.existsSync(tsconfigPath) && tscBin) {
      const cmdLabel = "tsc --noEmit --incremental false";
      const res = spawnSync(process.execPath, [tscBin, "--noEmit", "--incremental", "false"], {
        cwd: verifyCwd,
        env: childEnv,
        encoding: "utf-8",
        timeout: 120_000,
        windowsHide: true,
        maxBuffer: 8 * 1024 * 1024,
      });
      const exitCode = res.status === null ? 1 : Number(res.status);
      const stdout = String(res.stdout || "");
      const stderr = String(res.stderr || "") + (res.error ? `\n${res.error.message}` : "");
      return {
        check_name: checkName,
        command: cmdLabel,
        exit_code: exitCode,
        passed: exitCode === 0,
        duration_ms: Date.now() - startedMs,
        stdout,
        stderr,
      };
    }
    // V25-HIGH-01: Fallback for pure JS workspace without tsconfig.json: RECURSIVELY syntax-check ALL .js/.mjs/.cjs files!
    const jsFiles = [];
    collectJsFilesRecursive(verifyCwd, "", jsFiles);
    if (jsFiles.length === 0) {
      return {
        check_name: checkName,
        command: "tsc --noEmit (no tsconfig.json or JS files found)",
        exit_code: 1,
        passed: false,
        duration_ms: Date.now() - startedMs,
        stdout: "",
        stderr: `No tsconfig.json or JS files found in '${verifyCwd}'`,
      };
    }
    let worstExit = 0;
    const outLines = [];
    const errLines = [];
    for (const jf of jsFiles) {
      const r = spawnSync(process.execPath, ["--check", jf], {
        cwd: verifyCwd,
        env: childEnv,
        encoding: "utf-8",
        timeout: 20_000,
        windowsHide: true,
      });
      if (r.status !== 0) worstExit = r.status || 1;
      if (r.stdout) outLines.push(r.stdout);
      if (r.stderr) errLines.push(r.stderr);
    }
    return {
      check_name: checkName,
      command: `node --check (${jsFiles.length} files)`,
      exit_code: worstExit,
      passed: worstExit === 0,
      duration_ms: Date.now() - startedMs,
      stdout: outLines.join("\n") || `Checked ${jsFiles.length} JS file(s): OK`,
      stderr: errLines.join("\n"),
    };
  }

  if (normalized === "unit_tests_pass") {
    // v2.5 Fix (P1 Verifier + V25-LOW-02 + V25-MED-03): NEVER short-circuit to runtime-unit.test.mjs!
    // 1. Honor explicit locked `verification_target.test_files` from policy_snapshot (fail closed if missing/escaping).
    // 2. Otherwise honor NEXTAI_VERIFIER_UNIT_TEST_FILE (supports comma-separated list, fail closed if invalid).
    // 3. Otherwise discover ALL *.test.{mjs,js,cjs} under tests/, test/, src/, and workspace root (excluding ONLY runtime-v2.test.mjs)!
    let testFiles = [];
    const lockedTestFiles = Array.isArray(policySnap?.verification_target?.test_files)
      ? policySnap.verification_target.test_files.map((s) => String(s || "").trim()).filter(Boolean)
      : [];

    if (lockedTestFiles.length > 0) {
      const missingLocked = [];
      for (const tf of lockedTestFiles) {
        const resolved = path.resolve(verifyCwd, tf);
        if (!fs.existsSync(resolved) || !isPathContainedReal(verifyCwd, resolved)) {
          missingLocked.push(tf);
        } else {
          testFiles.push(path.relative(verifyCwd, resolved));
        }
      }
      if (missingLocked.length > 0) {
        return {
          check_name: checkName,
          command: `node --test (missing locked verification_target.test_files)`,
          exit_code: 1,
          passed: false,
          duration_ms: Date.now() - startedMs,
          stdout: "",
          stderr: `Locked verification_target.test_files missing or outside '${verifyCwd}': ${missingLocked.join(", ")}`,
        };
      }
    }

    const envTestRaw = String(process.env.NEXTAI_VERIFIER_UNIT_TEST_FILE || "").trim();
    if (testFiles.length === 0 && envTestRaw) {
      const requested = envTestRaw.split(",").map((s) => s.trim()).filter(Boolean);
      const missingEnv = [];
      for (const tf of requested) {
        const resolved = path.resolve(verifyCwd, tf);
        if (fs.existsSync(resolved) && isPathContainedReal(verifyCwd, resolved)) {
          testFiles.push(path.relative(verifyCwd, resolved));
        } else {
          missingEnv.push(tf);
        }
      }
      if (missingEnv.length > 0) {
        return {
          check_name: checkName,
          command: `node --test (invalid NEXTAI_VERIFIER_UNIT_TEST_FILE)`,
          exit_code: 1,
          passed: false,
          duration_ms: Date.now() - startedMs,
          stdout: "",
          stderr: `NEXTAI_VERIFIER_UNIT_TEST_FILE missing or outside '${verifyCwd}': ${missingEnv.join(", ")}`,
        };
      }
    }

    if (testFiles.length === 0) {
      const discovered = [];
      for (const sub of ["tests", "test", "src"]) {
        if (fs.existsSync(path.join(verifyCwd, sub))) {
          collectTestFilesRecursive(verifyCwd, sub, discovered);
        }
      }
      try {
        for (const f of fs.readdirSync(verifyCwd)) {
          if (/\.test\.(m|c)?js$/i.test(f) && f !== "runtime-v2.test.mjs") {
            discovered.push(f);
          }
        }
      } catch {}
      testFiles = Array.from(new Set(discovered)).sort((a, b) => a.localeCompare(b));
    }

    if (testFiles.length === 0) {
      return {
        check_name: checkName,
        command: "node --test (no unit test files found)",
        exit_code: 1,
        passed: false,
        duration_ms: Date.now() - startedMs,
        stdout: "",
        stderr: `No *.test.mjs/*.test.js/*.test.cjs files found in '${verifyCwd}'`,
      };
    }

    // V25-MED-03: Sandbox untrusted workspace tests using Node's native `--permission` model (Node >=22)
    // with a dedicated scratch temp dir so child tests PHYSICALLY CANNOT read RUNTIME_ATTESTATION.key,
    // runtime_v2.sqlite, .env.local, or spawn arbitrary child processes!
    const scratchTmp = fs.mkdtempSync(path.join(os.tmpdir(), "nextai-verify-sandbox-"));
    const sandboxEnv = buildSanitizedChildEnv(scratchTmp);
    const nodeMajor = Number(String(process.versions.node || "0").split(".")[0] || 0);
    const realVerifyCwd = fs.realpathSync(verifyCwd);
    const realScratchTmp = fs.realpathSync(scratchTmp);
    const nodeArgs =
      nodeMajor >= 22
        ? [
            "--permission",
            `--allow-fs-read=${realVerifyCwd}`,
            `--allow-fs-read=${realScratchTmp}`,
            `--allow-fs-write=${realScratchTmp}`,
            "--test",
            "--test-isolation=none",
            ...testFiles,
          ]
        : ["--test", ...testFiles];

    const cmdLabel = `node --test ${testFiles.join(" ")}`;
    let res;
    try {
      res = spawnSync(process.execPath, nodeArgs, {
        cwd: verifyCwd,
        env: sandboxEnv,
        encoding: "utf-8",
        timeout: 120_000,
        windowsHide: true,
        maxBuffer: 8 * 1024 * 1024,
      });
    } finally {
      try {
        fs.rmSync(scratchTmp, { recursive: true, force: true });
      } catch {}
    }
    const rawExit = res.status === null ? 1 : Number(res.status);
    const stdoutText = String(res.stdout || "");
    const stderrText = String(res.stderr || "") + (res.error ? `\n${res.error.message}` : "");
    const combinedOut = `${stdoutText}\n${stderrText}`;
    const skippedRecursive = /skipping running files/i.test(combinedOut);
    const zeroTestsMatch = combinedOut.match(/(?:ℹ|#)\s*tests\s+(\d+)/i);
    const ranZeroTests = zeroTestsMatch ? Number(zeroTestsMatch[1]) === 0 : false;
    const effectiveExit = rawExit !== 0 ? rawExit : skippedRecursive || ranZeroTests ? 1 : 0;
    const extraErr = skippedRecursive
      ? "\n[FAIL-CLOSED] node:test skipped running test files due to nested test context."
      : ranZeroTests
      ? "\n[FAIL-CLOSED] node:test executed 0 tests."
      : "";
    return {
      check_name: checkName,
      command: cmdLabel,
      exit_code: effectiveExit,
      passed: effectiveExit === 0,
      duration_ms: Date.now() - startedMs,
      stdout: stdoutText,
      stderr: stderrText + extraErr,
    };
  }

  return {
    check_name: checkName,
    command: `unsupported:${checkName}`,
    exit_code: 1,
    passed: false,
    duration_ms: Date.now() - startedMs,
    stdout: "",
    stderr: `Check '${checkName}' không nằm trong danh sách kiểm thử máy allowlisted của runtime-verifier.`,
  };
}

function appendRunEventTx(db, runId, eventType, payload, sourceEventKey = null) {
  db.exec("BEGIN IMMEDIATE;");
  try {
    if (sourceEventKey) {
      const dup = db
        .prepare("SELECT event_id FROM runtime_events WHERE run_id = ? AND source_event_key = ?")
        .get(runId, sourceEventKey);
      if (dup) {
        db.exec("COMMIT;");
        return false;
      }
    }
    const row = db.prepare("SELECT COALESCE(MAX(event_seq), 0) AS mx FROM runtime_events WHERE run_id = ?").get(runId);
    const seq = Number(row?.mx || 0) + 1;
    const now = utcIso();
    db.prepare(
      `INSERT INTO runtime_events (event_id, run_id, event_seq, event_type, source_event_key, payload, occurred_at, received_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
    ).run(genId("EVT"), runId, seq, eventType, sourceEventKey, JSON.stringify(payload || {}), now, now);
    db.prepare("UPDATE runtime_runs SET last_event_seq = ?, updated_at = ? WHERE id = ?").run(seq, now, runId);
    db.exec("COMMIT;");
    return true;
  } catch (err) {
    try { db.exec("ROLLBACK;"); } catch {}
    throw err;
  }
}

function registerArtifactTx(db, { runId, relPath, artifactRole, absPath, supersedeOlderSameRole = false, executionId = "" }) {
  const buf = fs.readFileSync(absPath);
  const sha = sha256Hex(buf);
  const byteSize = buf.byteLength;
  const id = genId("ART");
  const now = utcIso();
  const validation = {
    valid: true,
    checks: ["file_exists", "non_empty", "hard_naming_rule", "verifier_generated"],
    errors: [],
  };
  db.exec("BEGIN IMMEDIATE;");
  try {
    // V25-R2-MED-02: When refreshing artifacts after code-tree change / forced re-verification,
    // supersede older active rows of the same artifact_role so catalog SHA & task projection ALWAYS use the fresh T2 artifact!
    if (supersedeOlderSameRole) {
      const olderRows = db
        .prepare("SELECT id, validation_result FROM runtime_artifacts WHERE run_id = ? AND artifact_role = ?")
        .all(runId, artifactRole);
      const supersededEpoch = Date.now();
      for (const old of olderRows) {
        const vr = parseValidationResult(old.validation_result);
        if (vr.superseded_by_epoch) continue;
        vr.superseded_by_epoch = supersededEpoch;
        if (executionId) vr.superseded_by_execution_id = executionId;
        db.prepare("UPDATE runtime_artifacts SET validation_result = ? WHERE id = ?").run(JSON.stringify(vr), old.id);
      }
    }
    db.prepare(
      `INSERT INTO runtime_artifacts (id, run_id, output_relative_path, artifact_role, media_type, byte_size, sha256, validation_result, exporter_version, created_at)
       VALUES (?, ?, ?, ?, 'text/markdown', ?, ?, ?, '2.5.0-verifier', ?)`
    ).run(id, runId, relPath.replace(/\\/g, "/"), artifactRole, byteSize, sha, JSON.stringify(validation), now);
    db.exec("COMMIT;");
  } catch (err) {
    try { db.exec("ROLLBACK;"); } catch {}
    throw err;
  }
  appendRunEventTx(db, runId, "ARTIFACT_EXPORTED", {
    artifact_id: id,
    artifact_role: artifactRole,
    output_relative_path: relPath.replace(/\\/g, "/"),
    sha256: sha,
    byte_size: byteSize,
  });
  return { id, output_relative_path: relPath.replace(/\\/g, "/"), artifact_role: artifactRole, sha256: sha, byte_size: byteSize, validation_result: validation };
}

/**
 * Main verifier entrypoint — called automatically by `runtime-coordinator.mjs` after a native run reaches SUCCEEDED,
 * or directly via CLI / tests.
 */
export async function verifyCompletedRun(opts) {
  const groupRoot = path.resolve(opts.groupRoot || process.env.NEXTAI_GROUP_ROOT || path.resolve(PORTAL_ROOT_DEFAULT, "..", ".."));
  const runId = String(opts.runId || "").trim();
  if (!runId) throw new Error("Missing runId for runtime-verifier");

  const verifierActor = String(opts.verifierActor || process.env.NEXTAI_VERIFIER_ACTOR || "verifier-bot-01").trim();
  const dbPath = opts.dbPath || path.join(groupRoot, "00-BAO-CAO-CHU-TICH", "runtime_v2.sqlite");
  const sqliteMod = process.getBuiltinModule?.("node:sqlite");
  if (!sqliteMod?.DatabaseSync) throw new Error("Node runtime lacks node:sqlite");

  const db = new sqliteMod.DatabaseSync(dbPath);
  db.exec("PRAGMA busy_timeout = 5000;");
  ensureVerifierSchemaColumns(db);

  try {
    const run = db.prepare("SELECT * FROM runtime_runs WHERE id = ?").get(runId);
    if (!run) throw new Error(`Run '${runId}' not found in '${dbPath}'`);
    if (run.run_state !== "SUCCEEDED") {
      return { ok: false, skipped: true, reason: `Run '${runId}' is in state ${run.run_state} (not SUCCEEDED)` };
    }
    if (run.employee_id && verifierActor === run.employee_id) {
      throw new Error(`Separation of duties violation: verifier actor '${verifierActor}' equals run employee_id`);
    }

    const policySnap = (() => {
      try { return JSON.parse(run.policy_snapshot || "{}"); } catch { return {}; }
    })();
    const requiredChecks = Array.isArray(policySnap.required_checks)
      ? policySnap.required_checks.map((s) => String(s || "").trim()).filter(Boolean)
      : ["manual_review"];
    const requiredRoles = Array.isArray(policySnap.required_artifact_roles)
      ? policySnap.required_artifact_roles.map((s) => String(s || "").trim()).filter(Boolean)
      : ["primary_report"];
    const machineChecks = requiredChecks.filter((c) => !isManualCheckName(c));

    // HIGH-03: Filter ONLY active, valid, non-superseded artifacts (never reuse epoch-superseded artifacts!)
    const allExistingArtifacts = db.prepare("SELECT * FROM runtime_artifacts WHERE run_id = ?").all(runId);
    const existingArtifacts = allExistingArtifacts.filter(isActiveValidArtifactRow);
    const existingReceipts = db
      .prepare("SELECT * FROM runtime_check_receipts WHERE run_id = ? AND task_revision = ?")
      .all(runId, Number(run.task_revision || 1));
    const activeRoles = new Set(existingArtifacts.map((a) => String(a.artifact_role || "primary_report")));
    const existingMachineNames = new Set(
      existingReceipts.filter((r) => r.check_kind === "MACHINE").map((r) => String(r.check_name))
    );
    const allRolesPresent = requiredRoles.every((r) => activeRoles.has(r));
    const allMachinePresent = machineChecks.every((c) => existingMachineNames.has(c));

    const executionId = genId("VER");
    const verifyCwd = resolveVerifyCwd(db, groupRoot, run, opts.verifyCwd, policySnap);
    const fp = computeCodeVersionFingerprint(verifyCwd);

    // v2.5 Hardening: Check whether existing machine receipts match CURRENT tree_digest!
    // If code tree changed since last verification, re-verify automatically AND refresh BOTH primary_report + verification_log (V25-HIGH-03)!
    const allMachineTreeFresh = machineChecks.every((chk) => {
      const latest = [...existingReceipts]
        .reverse()
        .find((r) => r.check_kind === "MACHINE" && String(r.check_name) === chk);
      if (!latest) return false;
      return !latest.tree_digest || String(latest.tree_digest) === fp.tree_digest;
    });
    const treeChanged = !allMachineTreeFresh && existingReceipts.length > 0;
    const refreshArtifacts = Boolean(opts.force || treeChanged);

    if (!opts.force && allRolesPresent && allMachinePresent && allMachineTreeFresh) {
      return {
        ok: true,
        already_verified: true,
        run_id: runId,
        artifacts_count: existingArtifacts.length,
        receipts_count: existingReceipts.length,
      };
    }

    // Fail-closed attestation key check BEFORE running/signing if machine checks are needed
    if (machineChecks.length > 0) {
      try {
        loadFailClosedAttestationSecret(groupRoot);
      } catch (keyErr) {
        appendRunEventTx(
          db,
          runId,
          "VERIFIER_ATTESTATION_KEY_UNAVAILABLE",
          { error_code: "ATTESTATION_KEY_UNAVAILABLE", message: String(keyErr?.message || keyErr) },
          `verifier:key-err:${runId}:${Date.now()}`
        );
        return {
          ok: false,
          error_code: "ATTESTATION_KEY_UNAVAILABLE",
          error: String(keyErr?.message || keyErr),
        };
      }
    }

    const deptCode = resolveDeptCode(groupRoot, run.department_id);
    const dmy = nowDmyVn();
    const outDir = path.join(groupRoot, "BUSINESS DATA", "OUT");
    fs.mkdirSync(outDir, { recursive: true });

    appendRunEventTx(db, runId, "VERIFIER_STARTED", {
      execution_id: executionId,
      verifier_actor: verifierActor,
      verify_cwd: verifyCwd,
      commit_sha: fp.commit_sha,
      tree_digest: fp.tree_digest,
      machine_checks: machineChecks,
      required_roles: requiredRoles,
    });

    // 1. Execute all required machine checks on the actual workspace code!
    const checkResults = [];
    for (const chk of machineChecks) {
      const res = runMachineCheckCommand(chk, verifyCwd, policySnap);
      checkResults.push(res);
    }

    // Resolve FULL UNTRUNCATED worker output (v2.5 Fix P1 + V25-HIGH-02):
    // STRICTLY confined to `<groupRoot>/00-BAO-CAO-CHU-TICH/.runtime-outputs/` (blocks exfil of RUNTIME_ATTESTATION.key / .env.local!)
    // AND fails CLOSED (throws) if an explicit output file / output_file_rel is missing, symlinked, or outside `.runtime-outputs/`!
    let resolvedFullOutput = "";
    let resolvedOutputSha = "";
    let resolvedOutputSource = "inline";
    let candidateOutputFile = String(opts.jobOutputFile || "").trim();
    let expectedOutputSha = String(opts.expectedOutputSha256 || "").trim().toLowerCase();

    if (!candidateOutputFile) {
      try {
        const compEv = db
          .prepare(
            "SELECT payload FROM runtime_events WHERE run_id = ? AND event_type = 'BACKEND_STATE_COMPLETED' ORDER BY event_seq DESC LIMIT 1"
          )
          .get(runId);
        if (compEv?.payload) {
          const p = JSON.parse(compEv.payload);
          if (p?.output_file_rel) {
            candidateOutputFile = path.resolve(groupRoot, String(p.output_file_rel));
          }
          if (!expectedOutputSha && p?.output_sha256) {
            expectedOutputSha = String(p.output_sha256).trim().toLowerCase();
          }
          if (!candidateOutputFile && !opts.jobOutputText && p?.output_preview) {
            resolvedFullOutput = String(p.output_preview);
          }
        }
      } catch {}
    }

    if (candidateOutputFile) {
      const allowedOutputsDir = path.join(groupRoot, "00-BAO-CAO-CHU-TICH", ".runtime-outputs");
      const absOut = path.isAbsolute(candidateOutputFile)
        ? path.resolve(candidateOutputFile)
        : path.resolve(groupRoot, candidateOutputFile);
      if (!fs.existsSync(absOut)) {
        throw new Error(`Backend full-output file missing on disk for run '${runId}': '${absOut}' (fail-closed, refusing truncated fallback).`);
      }
      const lst = fs.lstatSync(absOut);
      if (!lst.isFile() || lst.isSymbolicLink()) {
        throw new Error(`Backend full-output path rejected (not a regular non-symlink file): '${absOut}'`);
      }
      if (!fs.existsSync(allowedOutputsDir) || !isPathContainedReal(allowedOutputsDir, absOut)) {
        throw new Error(
          `Backend full-output path escapes allowed '.runtime-outputs' directory (secret exfiltration blocked): '${absOut}'`
        );
      }
      const rawBuf = fs.readFileSync(absOut);
      const actualSha = sha256Hex(rawBuf);
      if (expectedOutputSha && actualSha !== expectedOutputSha) {
        throw new Error(
          `Backend full-output SHA-256 mismatch for run '${runId}': expected ${expectedOutputSha}, got ${actualSha}`
        );
      }
      resolvedFullOutput = rawBuf.toString("utf-8");
      resolvedOutputSha = actualSha;
      resolvedOutputSource = path.relative(groupRoot, absOut).replace(/\\/g, "/");
    } else if (expectedOutputSha) {
      throw new Error(`Backend expectedOutputSha256 was provided without a valid output file for run '${runId}'.`);
    }
    if (!resolvedFullOutput && opts.jobOutputText) {
      resolvedFullOutput = String(opts.jobOutputText);
      resolvedOutputSha = sha256Hex(Buffer.from(resolvedFullOutput, "utf-8"));
    }

    // 2. Write & register `primary_report` (if not already present OR force OR code tree changed!)
    const createdArtifacts = [];
    const forceSuffix = refreshArtifacts ? `-${sanitizePascalToken(executionId.slice(-6), "R2")}` : "";
    const taskSlug = `${sanitizePascalToken(`${run.task_id} ${run.id.slice(-6)}`, "BaoCaoRun")}${forceSuffix}`;
    const agentToken = sanitizePascalToken(run.employee_id || "AgentAI", "AgentAI");

    if (!activeRoles.has("primary_report") || refreshArtifacts) {
      const reportFile = `BaoCao-${taskSlug}_${agentToken}_PHONG-${deptCode}_${dmy}.md`;
      const reportAbs = path.join(outDir, reportFile);
      const reportRel = `BUSINESS DATA/OUT/${reportFile}`;
      const rawBodyText = resolvedFullOutput.trim() || "(Đã hoàn tất phiên chạy native runtime)";
      // Auto-embed existing image files referenced by name inside the report (e.g., PHONG-TK lookbook PNGs) so Docs HTML always shows real photos, not bare links!
      const autoEmbedExistingImages = (mdText) => {
        const searchDirs = [
          path.join(groupRoot, "BUSINESS DATA", "OUT", "phong-thiet-ke", "designs"),
          path.join(groupRoot, "BUSINESS DATA", "OUT"),
        ];
        const outLines = [];
        for (const line of String(mdText || "").split(/\r?\n/)) {
          outLines.push(line);
          if (/!\[[^\]]*\]\([^)]+\)/.test(line)) continue;
          const m = line.match(/`([A-Za-z0-9._-]+\.(?:png|jpe?g|webp))`/i);
          if (!m) continue;
          const fname = m[1];
          if (mdText.includes(`designs%2F${encodeURIComponent(fname)}`) || mdText.includes(`OUT%2F${encodeURIComponent(fname)}`)) continue;
          for (const dir of searchDirs) {
            const candidate = path.join(dir, fname);
            if (fs.existsSync(candidate)) {
              const relFromBiz = path.relative(path.join(groupRoot, "BUSINESS DATA"), candidate).replace(/\\/g, "/");
              outLines.push(`![${fname.replace(/\.[^.]+$/, "")}](/api/business-data/raw?path=${encodeURIComponent(relFromBiz)})`);
              break;
            }
          }
        }
        return outLines.join("\n");
      };
      const fullBodyText = autoEmbedExistingImages(rawBodyText);
      const fullBodySha = resolvedOutputSha || sha256Hex(Buffer.from(rawBodyText, "utf-8"));
      const checksTable =
        checkResults.length > 0
          ? [
              "## Kết quả kiểm thử máy tự động (Independent Verifier)",
              "",
              "| Kiểm tra | Lệnh thực thi | Mã thoát | Trạng thái | Thời gian |",
              "|---|---|---:|---|---:|",
              ...checkResults.map(
                (c) => `| \`${c.check_name}\` | \`${c.command}\` | ${c.exit_code} | ${c.passed ? "PASS" : "FAIL"} | ${c.duration_ms}ms |`
              ),
              "",
            ].join("\n")
          : "## Kiểm tra tự động\n\n- Loại đầu việc: Báo cáo nghiệp vụ (yêu cầu duyệt tay bởi người duyệt độc lập).\n";

      const reportMd = [
        `# Báo cáo kết quả thực thi — ${run.task_id}`,
        "",
        `- **Run ID:** \`${run.id}\``,
        `- **Task ID / Revision:** \`${run.task_id}\` (rev ${run.task_revision})`,
        `- **Phòng ban:** \`${run.department_id}\` (PHONG-${deptCode})`,
        `- **Nhân sự thực thi:** \`${run.employee_id || "N/A"}\``,
        `- **Execution ID (Verifier):** \`${executionId}\``,
        `- **Verifier độc lập:** \`${verifierActor}\``,
        `- **Commit SHA:** \`${fp.commit_sha}\``,
        `- **Tree Digest (SHA-256):** \`${fp.tree_digest}\``,
        `- **Backend Output Length:** ${fullBodyText.length} ký tự (SHA-256: \`${fullBodySha}\` · Nguồn: \`${resolvedOutputSource}\`)`,
        `- **Thời điểm xuất (UTC):** ${utcIso()}`,
        "",
        "## Kết quả công việc từ Backend",
        "",
        fullBodyText,
        "",
        checksTable,
      ].join("\n");
      fs.writeFileSync(reportAbs, reportMd, "utf-8");
      const reg = registerArtifactTx(db, {
        runId,
        relPath: reportRel,
        artifactRole: "primary_report",
        absPath: reportAbs,
        supersedeOlderSameRole: refreshArtifacts,
        executionId,
      });
      createdArtifacts.push(reg);
      activeRoles.add("primary_report");
    }

    // 3. Write & register DISTINCT `verification_log` artifact (when required or machine checks executed, OR when code tree changed!)
    let verificationLogArtifact = existingArtifacts.find(
      (a) => String(a.artifact_role || "") === "verification_log"
    );
    if ((requiredRoles.includes("verification_log") || checkResults.length > 0) && (!verificationLogArtifact || refreshArtifacts)) {
      const logFile = `VerificationLog-${taskSlug}_VerifierBot_PHONG-${deptCode}_${dmy}.md`;
      const logAbs = path.join(outDir, logFile);
      const logRel = `BUSINESS DATA/OUT/${logFile}`;
      const sections = [
        `# Nhật ký kiểm chứng độc lập — ${run.task_id}`,
        "",
        `- **Execution ID:** \`${executionId}\``,
        `- **Run ID:** \`${run.id}\``,
        `- **Task ID / Revision:** \`${run.task_id}\` (rev ${run.task_revision})`,
        `- **Verifier Actor:** \`${verifierActor}\``,
        `- **Thư mục kiểm tra:** \`${verifyCwd}\``,
        `- **Commit SHA:** \`${fp.commit_sha}\``,
        `- **Tree Digest (SHA-256):** \`${fp.tree_digest}\` (${fp.hashed_files_count} tệp mã nguồn)`,
        `- **Thời điểm kiểm chứng (UTC):** ${utcIso()}`,
        "",
      ];
      for (const c of checkResults) {
        const rawOut = `${c.stdout}\n${c.stderr}`.trim();
        const rawHash = sha256Hex(rawOut || `${run.id}:${c.command}:${c.exit_code}`);
        sections.push(
          `## Check: \`${c.check_name}\``,
          `- **Command:** \`${c.command}\``,
          `- **Exit Code:** \`${c.exit_code}\``,
          `- **Verdict:** **${c.passed ? "PASS" : "FAIL"}**`,
          `- **Duration:** ${c.duration_ms} ms`,
          `- **Raw Output SHA-256:** \`${rawHash}\``,
          "",
          "```text",
          rawOut.slice(0, 12000) || "(empty output)",
          "```",
          ""
        );
      }
      fs.writeFileSync(logAbs, sections.join("\n"), "utf-8");
      verificationLogArtifact = registerArtifactTx(db, {
        runId,
        relPath: logRel,
        artifactRole: "verification_log",
        absPath: logAbs,
        supersedeOlderSameRole: refreshArtifacts,
        executionId,
      });
      createdArtifacts.push(verificationLogArtifact);
    }

    // 4. Compute current artifact_catalog_sha256 & persist HMAC-signed MACHINE check receipts!
    // R2-MED-01: Filter strictly to active valid non-superseded artifacts!
    const allArtifactsNow = db
      .prepare("SELECT * FROM runtime_artifacts WHERE run_id = ?")
      .all(runId)
      .filter(isActiveValidArtifactRow);
    const catalogSha = computeArtifactCatalogSha256(allArtifactsNow);
    const boundArtifactSha =
      verificationLogArtifact?.sha256 ||
      allArtifactsNow.find((a) => String(a.artifact_role || "") === "verification_log")?.sha256 ||
      allArtifactsNow[0]?.sha256 ||
      "";

    const recordedReceipts = [];
    for (const c of checkResults) {
      const rawOutputText = `${c.stdout}\n${c.stderr}`.trim() || `${run.id}:${c.command}:${c.exit_code}`;
      const rawOutputHash = sha256Hex(rawOutputText);
      const outputDigest = computeMachineCheckAttestation(groupRoot, {
        run_id: run.id,
        task_id: run.task_id,
        task_revision: Number(run.task_revision || 1),
        check_name: c.check_name,
        command: c.command.slice(0, 300),
        exit_code: c.exit_code,
        passed: c.passed,
        artifact_sha256: boundArtifactSha,
        raw_output_hash: rawOutputHash,
      });

      const chkId = genId("CHK");
      const now = utcIso();
      const detail = `exec=${executionId} commit=${fp.commit_sha.slice(0, 12)} tree=${fp.tree_digest.slice(0, 12)} cmd="${c.command}" exit=${c.exit_code} (${c.duration_ms}ms)`.slice(0, 500);
      db.exec("BEGIN IMMEDIATE;");
      try {
        db.prepare(
          `INSERT INTO runtime_check_receipts (
             id, run_id, task_id, task_revision, check_name, check_kind, passed, command, exit_code,
             artifact_sha256, artifact_catalog_sha256, execution_id, commit_sha, tree_digest,
             reviewer_actor, output_digest, detail, recorded_at
           ) VALUES (?, ?, ?, ?, ?, 'MACHINE', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
        ).run(
          chkId,
          run.id,
          run.task_id,
          Number(run.task_revision || 1),
          c.check_name,
          c.passed ? 1 : 0,
          c.command.slice(0, 300),
          c.exit_code,
          boundArtifactSha,
          catalogSha,
          executionId,
          fp.commit_sha,
          fp.tree_digest,
          verifierActor,
          outputDigest,
          detail,
          now
        );
        db.exec("COMMIT;");
      } catch (err) {
        try { db.exec("ROLLBACK;"); } catch {}
        throw err;
      }
      appendRunEventTx(db, runId, "CHECK_RECEIPT_RECORDED", {
        receipt_id: chkId,
        check_name: c.check_name,
        check_kind: "MACHINE",
        passed: c.passed,
        exit_code: c.exit_code,
        execution_id: executionId,
        commit_sha: fp.commit_sha,
        tree_digest: fp.tree_digest,
        task_revision: Number(run.task_revision || 1),
        artifact_sha256: boundArtifactSha,
        artifact_catalog_sha256: catalogSha,
        reviewer_actor: verifierActor,
      });
      recordedReceipts.push({
        id: chkId,
        check_name: c.check_name,
        passed: c.passed,
        exit_code: c.exit_code,
        execution_id: executionId,
        commit_sha: fp.commit_sha,
        tree_digest: fp.tree_digest,
        artifact_sha256: boundArtifactSha,
      });
    }

    const allPassed = checkResults.every((c) => c.passed);
    appendRunEventTx(db, runId, "VERIFIER_COMPLETED", {
      execution_id: executionId,
      verifier_actor: verifierActor,
      commit_sha: fp.commit_sha,
      tree_digest: fp.tree_digest,
      artifact_catalog_sha256: catalogSha,
      all_machine_checks_passed: allPassed,
      artifacts_created: createdArtifacts.map((a) => ({
        id: a.id,
        role: a.artifact_role,
        path: a.output_relative_path,
        sha256: a.sha256,
      })),
      receipts: recordedReceipts,
    });

    return {
      ok: true,
      run_id: runId,
      execution_id: executionId,
      verifier_actor: verifierActor,
      commit_sha: fp.commit_sha,
      tree_digest: fp.tree_digest,
      artifact_catalog_sha256: catalogSha,
      all_machine_checks_passed: allPassed,
      artifacts_created: createdArtifacts,
      receipts: recordedReceipts,
    };
  } finally {
    try { db.close(); } catch {}
  }
}

// CLI execution entrypoint
if (process.argv[1] && path.resolve(process.argv[1]) === __filename) {
  const arg = (flag) => {
    const idx = process.argv.indexOf(flag);
    return idx !== -1 && process.argv[idx + 1] ? process.argv[idx + 1] : "";
  };
  const runId = arg("--run-id");
  const groupRoot = arg("--root") || process.env.NEXTAI_GROUP_ROOT || path.resolve(PORTAL_ROOT_DEFAULT, "..", "..");
  const verifyCwd = arg("--cwd") || undefined;
  const jobOutputFile = arg("--output-file") || "";
  const expectedOutputSha256 = arg("--output-sha256") || "";
  const jobOutputText = arg("--output-preview") || "";
  const force = process.argv.includes("--force");

  verifyCompletedRun({ runId, groupRoot, verifyCwd, jobOutputFile, expectedOutputSha256, jobOutputText, force })
    .then((res) => {
      console.log(JSON.stringify(res, null, 2));
      process.exit(res.ok ? 0 : 1);
    })
    .catch((err) => {
      console.error(JSON.stringify({ ok: false, error: err?.message || String(err), code: err?.code || "VERIFIER_ERROR" }));
      process.exit(1);
    });
}
