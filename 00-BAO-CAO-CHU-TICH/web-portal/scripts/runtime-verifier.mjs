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
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const PORTAL_ROOT_DEFAULT = path.resolve(__dirname, "..");
const GROUP_ROOT_DEFAULT = path.resolve(PORTAL_ROOT_DEFAULT, "..", "..");
let _cachedTrustedTs = undefined;
function getTrustedTypeScriptModule() {
  if (_cachedTrustedTs !== undefined) return _cachedTrustedTs;
  try {
    const req = createRequire(path.join(PORTAL_ROOT_DEFAULT, "package.json"));
    _cachedTrustedTs = req("typescript");
  } catch {
    _cachedTrustedTs = null;
  }
  return _cachedTrustedTs;
}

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

function realpathNative(p) {
  const resolved = path.resolve(p);
  return fs.realpathSync.native ? fs.realpathSync.native(resolved) : fs.realpathSync(resolved);
}

function isPathContainedReal(baseDir, candidatePath) {
  try {
    const baseReal = realpathNative(baseDir);
    const candReal = realpathNative(candidatePath);
    const bNorm = process.platform === "win32" ? baseReal.toLowerCase() : baseReal;
    const cNorm = process.platform === "win32" ? candReal.toLowerCase() : candReal;
    const rel = path.relative(bNorm, cNorm);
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

const TEST_FILE_RE = /\.(test|spec)\.(m|c)?[jt]sx?$/i;
const TS_SOURCE_RE = /\.(m|c)?tsx?$/i;
const JS_OR_TS_FILE_RE = /\.(m|c)?[jt]sx?$/i;

// V26-HIGH-01: NEVER trust untrusted package.json `name` — ONLY canonical realpath equality against trusted PORTAL_ROOT_DEFAULT!
function isPortalSelfCwd(verifyCwd) {
  try {
    const a = realpathNative(verifyCwd);
    const b = realpathNative(PORTAL_ROOT_DEFAULT);
    return process.platform === "win32" ? a.toLowerCase() === b.toLowerCase() : a === b;
  } catch {
    return false;
  }
}

function collectTsFilesRecursive(baseDir, relDir, out) {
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
      collectTsFilesRecursive(baseDir, rel, out);
    } else if (ent.isFile() && TS_SOURCE_RE.test(ent.name) && !/\.d\.(m|c)?ts$/i.test(ent.name)) {
      out.push(path.join(baseDir, rel));
    }
  }
}

function collectTestFilesRecursive(baseDir, relDir, out, excludePortalMetaSuite = false) {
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
      collectTestFilesRecursive(baseDir, rel, out, excludePortalMetaSuite);
    } else if (ent.isFile() && TEST_FILE_RE.test(ent.name) && !/\.d\.(m|c)?ts$/i.test(ent.name)) {
      if (excludePortalMetaSuite && /^runtime-v2\.test\.(m|c)?[jt]s$/i.test(ent.name)) continue;
      out.push(rel);
    }
  }
}

function collectAllRunnableFilesInDir(baseDir, relDir, out, excludePortalMetaSuite = false) {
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
      collectAllRunnableFilesInDir(baseDir, rel, out, excludePortalMetaSuite);
    } else if (ent.isFile() && JS_OR_TS_FILE_RE.test(ent.name) && !/\.d\.(m|c)?ts$/i.test(ent.name)) {
      if (excludePortalMetaSuite && /^runtime-v2\.test\.(m|c)?[jt]s$/i.test(ent.name)) continue;
      out.push(rel);
    }
  }
}

function splitShellArgsSimple(segment) {
  const tokens = [];
  const re = /"([^"]*)"|'([^']*)'|(\S+)/g;
  let m;
  while ((m = re.exec(segment)) !== null) {
    tokens.push(m[1] !== undefined ? m[1] : m[2] !== undefined ? m[2] : m[3]);
  }
  return tokens;
}

/**
 * v2.6 + Red-Team Fix (P1 #2, V26-HIGH-03):
 * Strictly validates EVERY shell segment in `package.json` `scripts.test`!
 * Rejects unsupported runners (vitest/jest/mocha/etc.), shell substitution/pipes/OR, AND compound unverified
 * commands (`node --test && node custom.mjs`), AND extracts ALL positional JS/TS targets (including non-`.test.` names!).
 */
function inspectDeclaredTestSuite(verifyCwd, excludePortalMetaSuite) {
  const result = {
    unsupported_reason: "",
    declared_test_targets: [],
    declared_test_globs: [],
    script_text: "",
  };
  if (excludePortalMetaSuite) return result;
  const pkgPath = path.join(verifyCwd, "package.json");
  if (!fs.existsSync(pkgPath)) return result;
  let pkg = null;
  try {
    pkg = JSON.parse(fs.readFileSync(pkgPath, "utf-8"));
  } catch (err) {
    result.unsupported_reason = `Invalid package.json in '${verifyCwd}': ${err?.message || err}`;
    return result;
  }
  const rawScript = String(pkg?.scripts?.test || "").trim();
  if (!rawScript) return result;
  result.script_text = rawScript;

  if (/no test specified/i.test(rawScript)) {
    result.unsupported_reason = `Workspace package.json scripts.test is unconfigured placeholder ('${rawScript}').`;
    return result;
  }

  const unsupportedRunnerMatch = rawScript.match(
    /\b(vitest|jest|mocha|ava|tap|pytest|playwright|cypress|karma|jasmine|bun\s+test|deno\s+test|cargo\s+test|go\s+test|rspec|phpunit|uvu|tape|qunit)\b/i
  );
  if (unsupportedRunnerMatch) {
    result.unsupported_reason = `Workspace package.json scripts.test declares unsupported runner '${unsupportedRunnerMatch[1]}' ('${rawScript}'); isolated node:test verifier fails closed instead of skipping declared tests.`;
    return result;
  }

  // Block command substitution, pipes, redirections, OR-fallback, or backgrounding
  if (/`|\$\(|\|\||(?<![|])\|(?![|])|[<>]|\r|\n/.test(rawScript)) {
    result.unsupported_reason = `Workspace package.json scripts.test ('${rawScript}') contains unsupported shell operators/pipes/substitutions; fail-closed.`;
    return result;
  }

  const segments = rawScript
    .split(/\s*(?:&&|;)\s*/)
    .map((s) => s.trim())
    .filter(Boolean);
  if (segments.length === 0) return result;

  let sawAllowlistedTestSegment = false;
  const flagsTakingValue = new Set([
    "--test-name-pattern",
    "--test-reporter",
    "--test-reporter-destination",
    "--test-concurrency",
    "--test-shard",
    "--test-timeout",
    "--test-isolation",
    "--conditions",
    "-C",
  ]);
  const forbiddenNodeFlags = new Set(["-e", "--eval", "-p", "--print", "-r", "--require", "--import", "--loader", "--experimental-loader"]);

  for (const seg of segments) {
    const tokens = splitShellArgsSimple(seg);
    if (tokens.length === 0) continue;
    let idx = 0;
    if (tokens[0] === "npx") idx = 1;
    const cmd = String(tokens[idx] || "").toLowerCase();
    const rest = tokens.slice(idx + 1);

    // Allow harmless `tsc` compile/typecheck segment ahead of `node --test`
    if (cmd === "tsc") {
      continue;
    }

    // Allow ONLY `node ... --test ...` or `tsx ... --test ...` with NO eval/preload flags!
    if ((cmd === "node" || cmd === "tsx") && rest.includes("--test")) {
      sawAllowlistedTestSegment = true;
      for (let i = 0; i < rest.length; i++) {
        const tok = rest[i];
        if (forbiddenNodeFlags.has(tok) || /^(--eval|--print|--require|--import|--loader)=/i.test(tok)) {
          result.unsupported_reason = `Workspace package.json scripts.test uses disallowed node flag '${tok}' in '${seg}'; fail-closed.`;
          return result;
        }
        if (flagsTakingValue.has(tok)) {
          i += 1;
          continue;
        }
        if (tok.startsWith("-")) continue;
        // V26-R2-MED-01: Capture BOTH concrete targets AND workspace-relative glob patterns (e.g. `tests/*.mjs`)!
        if (/[*?]/.test(tok)) {
          result.declared_test_globs.push(tok);
        } else {
          result.declared_test_targets.push(tok);
        }
      }
      continue;
    }

    // ANY other segment (e.g. `node scripts/custom.mjs`, `npm run test:e2e`, `python ...`) FAILS CLOSED!
    result.unsupported_reason = `Workspace package.json scripts.test segment '${seg}' is not an allowlisted node:test command; isolated verifier fails closed.`;
    return result;
  }

  if (!sawAllowlistedTestSegment) {
    result.unsupported_reason = `Workspace package.json scripts.test ('${rawScript}') has no allowlisted node --test segment; fail-closed.`;
  }
  return result;
}

function globPatternToRegex(globStr) {
  const clean = String(globStr || "").replace(/\\/g, "/").replace(/^\.\//, "");
  let reStr = "^";
  for (let i = 0; i < clean.length; i++) {
    const ch = clean[i];
    if (ch === "*" && clean[i + 1] === "*") {
      if (clean[i + 2] === "/") {
        reStr += "(?:.+/)?";
        i += 2;
      } else {
        reStr += ".*";
        i += 1;
      }
    } else if (ch === "*") {
      reStr += "[^/]*";
    } else if (ch === "?") {
      reStr += "[^/]";
    } else {
      reStr += ch.replace(/[.+^${}()|[\]\\]/g, "\\$&");
    }
  }
  reStr += "$";
  return new RegExp(reStr, "i");
}

/**
 * V26-CRIT-01: Resolve `tsc` STRICTLY from trusted `PORTAL_ROOT_DEFAULT` (NEVER execute untrusted `verifyCwd/node_modules/typescript/bin/tsc`!).
 */
function findTrustedTscBinary() {
  const trusted = path.join(PORTAL_ROOT_DEFAULT, "node_modules", "typescript", "bin", "tsc");
  return fs.existsSync(trusted) ? trusted : "";
}

/**
 * v2.7 Red-Team (V27-MED-03 + V27-R2-CRIT-01): Strictly validate & resolve a Windows junction / symlinked workspace
 * `node_modules` directory pointing outside `realVerifyCwd`:
 * - Active `groupRoot` AND default `GROUP_ROOT_DEFAULT` AND `PORTAL_ROOT_DEFAULT` are ALL rejected (only exact
 *   canonical trusted `realTscNodeModules` is fast-pathed!).
 * - ZERO basename short-circuits (even dirs named `node_modules` undergo full strict auditing!).
 * - Strict top-level dot-entry allowlist (rejects `.npmrc`, `.env*`, `.git*`, `.ssh`, `.aws`, etc.).
 * - Recursively audits symlinks/junctions & secret files inside `realWsNm`, failing CLOSED if ANY symlink/junction
 *   escapes `realWsNm` (closes Windows NTFS junction `--permission` escape!).
 */
const ALLOWED_NM_DOT_ENTRIES = new Set([
  ".bin",
  ".cache",
  ".pnpm",
  ".vite",
  ".package-lock.json",
  ".modules.yaml",
  ".yarn-integrity",
  ".yarn-state.yml",
]);
const FORBIDDEN_NM_SECRET_RE = /^(\.env(\..+)?|\.npmrc|\.pypirc|\.netrc|\.git-credentials|\.aws|\.ssh|id_rsa|id_ed25519|RUNTIME_ATTESTATION\.key)$/i;

function auditExternalNodeModulesSubtree(dirAbs, rootReal, depth, budget) {
  // V27-R3-CRIT-01: FAIL CLOSED on excessive nesting depth OR entry budget overflow (NEVER `return true`!).
  if (depth > 20) return false;
  if (budget.count > 20000) return false;
  let entries = [];
  try {
    entries = fs.readdirSync(dirAbs, { withFileTypes: true });
  } catch {
    return false;
  }
  for (const ent of entries) {
    budget.count += 1;
    if (budget.count > 20000) return false;
    if (FORBIDDEN_NM_SECRET_RE.test(ent.name)) return false;
    const childAbs = path.join(dirAbs, ent.name);
    let lst;
    try {
      lst = fs.lstatSync(childAbs);
    } catch {
      return false;
    }
    if (lst.isSymbolicLink()) {
      // Every symlink/junction inside an external node_modules tree MUST resolve strictly within `rootReal`!
      let targetReal = "";
      try {
        targetReal = realpathNative(childAbs);
      } catch {
        return false; // broken symlink -> fail closed
      }
      if (!isPathContainedReal(rootReal, targetReal)) return false;
      continue;
    }
    if (lst.isDirectory()) {
      if (!auditExternalNodeModulesSubtree(childAbs, rootReal, depth + 1, budget)) return false;
    }
  }
  return true;
}

function resolveSafeWorkspaceNodeModulesReadDir(realVerifyCwd, realTscNodeModules = "", groupRoot = GROUP_ROOT_DEFAULT) {
  const wsNm = path.join(realVerifyCwd, "node_modules");
  let wsNmLstat;
  try {
    wsNmLstat = fs.lstatSync(wsNm);
  } catch {
    return null;
  }
  if (!wsNmLstat.isSymbolicLink() && !wsNmLstat.isDirectory()) return null;
  let realWsNm = "";
  try {
    realWsNm = realpathNative(wsNm);
    if (!fs.statSync(realWsNm).isDirectory()) return null;
  } catch {
    return null;
  }
  if (isPathContainedReal(realVerifyCwd, realWsNm)) return null; // Already covered by --allow-fs-read=realVerifyCwd

  const normCmp = (p) => (process.platform === "win32" ? path.resolve(p).toLowerCase() : path.resolve(p));
  if (realTscNodeModules && normCmp(realWsNm) === normCmp(realTscNodeModules)) {
    return realWsNm;
  }

  // Reject ANY path inside OR ancestor of active `groupRoot`, `GROUP_ROOT_DEFAULT`, `PORTAL_ROOT_DEFAULT`, or `os.homedir()`!
  const realPortalRoot = realpathNative(PORTAL_ROOT_DEFAULT);
  const realGroupRootDefault = fs.existsSync(GROUP_ROOT_DEFAULT) ? realpathNative(GROUP_ROOT_DEFAULT) : GROUP_ROOT_DEFAULT;
  const activeGroupRoot = groupRoot ? path.resolve(groupRoot) : realGroupRootDefault;
  const realActiveGroupRoot = fs.existsSync(activeGroupRoot) ? realpathNative(activeGroupRoot) : activeGroupRoot;
  const realHomeDir = (() => {
    try { return realpathNative(os.homedir()); } catch { return ""; }
  })();

  const blockedRoots = [realActiveGroupRoot, realGroupRootDefault, realPortalRoot].filter(Boolean);
  for (const bRoot of blockedRoots) {
    if (isPathContainedReal(bRoot, realWsNm) || isPathContainedReal(realWsNm, bRoot)) {
      return null;
    }
  }
  if (isPathContainedReal(realWsNm, realVerifyCwd)) return null;
  if (realHomeDir && (normCmp(realWsNm) === normCmp(realHomeDir) || isPathContainedReal(realWsNm, realHomeDir))) {
    return null;
  }

  // Strict top-level + subtree audit (NO `basename === "node_modules"` short-circuit!)
  let entries = [];
  try {
    entries = fs.readdirSync(realWsNm, { withFileTypes: true });
  } catch {
    return null;
  }
  const budget = { count: 0 };
  let pkgCount = 0;

  for (const ent of entries) {
    const childAbs = path.join(realWsNm, ent.name);
    if (FORBIDDEN_NM_SECRET_RE.test(ent.name)) return null;

    let lst;
    try {
      lst = fs.lstatSync(childAbs);
    } catch {
      return null;
    }

    if (ent.name.startsWith(".")) {
      if (!ALLOWED_NM_DOT_ENTRIES.has(ent.name)) return null;
      if (lst.isSymbolicLink()) {
        try {
          if (!isPathContainedReal(realWsNm, realpathNative(childAbs))) return null;
        } catch {
          return null;
        }
      } else if (lst.isDirectory()) {
        if (!auditExternalNodeModulesSubtree(childAbs, realWsNm, 1, budget)) return null;
      }
      continue;
    }

    // Reject loose top-level regular files AND any top-level symlink/junction escaping realWsNm!
    let targetDir = childAbs;
    if (lst.isSymbolicLink()) {
      try {
        targetDir = realpathNative(childAbs);
        if (!isPathContainedReal(realWsNm, targetDir)) return null;
        if (!fs.statSync(targetDir).isDirectory()) return null;
      } catch {
        return null;
      }
    } else if (!lst.isDirectory()) {
      return null;
    }

    if (ent.name.startsWith("@")) {
      // Scoped namespace: every child MUST stay strictly inside realWsNm and be a valid package with package.json
      let scopeKids = [];
      try {
        scopeKids = fs.readdirSync(targetDir, { withFileTypes: true });
      } catch {
        return null;
      }
      let scopePkgs = 0;
      for (const sk of scopeKids) {
        if (FORBIDDEN_NM_SECRET_RE.test(sk.name)) return null;
        const skAbs = path.join(targetDir, sk.name);
        let skLst;
        try {
          skLst = fs.lstatSync(skAbs);
        } catch {
          return null;
        }
        let skTarget = skAbs;
        if (skLst.isSymbolicLink()) {
          try {
            skTarget = realpathNative(skAbs);
            if (!isPathContainedReal(realWsNm, skTarget)) return null;
            if (!fs.statSync(skTarget).isDirectory()) return null;
          } catch {
            return null;
          }
        } else if (!skLst.isDirectory()) {
          return null;
        }
        if (!fs.existsSync(path.join(skTarget, "package.json"))) return null;
        if (!auditExternalNodeModulesSubtree(skTarget, realWsNm, 2, budget)) return null;
        scopePkgs += 1;
      }
      if (scopePkgs === 0) return null;
      pkgCount += scopePkgs;
    } else {
      if (!fs.existsSync(path.join(targetDir, "package.json"))) return null;
      if (!auditExternalNodeModulesSubtree(targetDir, realWsNm, 1, budget)) return null;
      pkgCount += 1;
    }
  }

  return pkgCount > 0 ? realWsNm : null;
}

/**
 * v2.7 Red-Team (V27-R3-CRIT-01): Fail-closed pre-execution symlink/junction audit across the ENTIRE `realVerifyCwd`.
 * On Windows Node.js 24, `--permission --allow-fs-read=<ws>` checks lexical path prefix BEFORE NTFS follows directory
 * junctions inside `<ws>`. Therefore, ANY rejected `node_modules` junction OR ANY escaping/broken symlink/junction
 * anywhere inside `realVerifyCwd` (including inside `.git`, `dist`, `node_modules`, etc.) MUST abort execution BEFORE
 * `tsc` or any test process is spawned!
 */
function auditWorkspaceSymlinksBeforeExec(realVerifyCwd, realTscNodeModules = "", groupRoot = GROUP_ROOT_DEFAULT, excludePortalMetaSuite = false) {
  const normCmp = (p) => (process.platform === "win32" ? path.resolve(p).toLowerCase() : path.resolve(p));
  const budget = { count: 0 };
  let safeWsNodeModules = null;

  const walk = (dirAbs, relDir, depth) => {
    if (depth > 20) {
      return { ok: false, reason: `[FAIL-CLOSED] Workspace directory nesting exceeds safe audit depth (20) at '${relDir}'.` };
    }
    if (budget.count > 50000) {
      return { ok: false, reason: `[FAIL-CLOSED] Workspace entry count exceeds safe symlink audit budget (50000).` };
    }
    let entries = [];
    try {
      entries = fs.readdirSync(dirAbs, { withFileTypes: true });
    } catch (err) {
      return { ok: false, reason: `[FAIL-CLOSED] Unable to read workspace directory '${relDir || "."}' for symlink audit: ${err?.message || err}` };
    }
    for (const ent of entries) {
      budget.count += 1;
      if (budget.count > 50000) {
        return { ok: false, reason: `[FAIL-CLOSED] Workspace entry count exceeds safe symlink audit budget (50000).` };
      }
      const rel = relDir ? path.join(relDir, ent.name) : ent.name;
      const childAbs = path.join(dirAbs, ent.name);
      let lst;
      try {
        lst = fs.lstatSync(childAbs);
      } catch {
        return { ok: false, reason: `[FAIL-CLOSED] Unable to lstat workspace entry '${rel}'; refusing execution.` };
      }

      if (depth === 0 && ent.name === "node_modules") {
        if (lst.isSymbolicLink()) {
          let targetReal = "";
          try {
            targetReal = realpathNative(childAbs);
          } catch {
            return { ok: false, reason: `[FAIL-CLOSED] Workspace 'node_modules' symlink/junction is broken; refusing execution.` };
          }
          if (isPathContainedReal(realVerifyCwd, targetReal)) {
            continue;
          }
          const safeNm = resolveSafeWorkspaceNodeModulesReadDir(realVerifyCwd, realTscNodeModules, groupRoot);
          if (!safeNm) {
            return {
              ok: false,
              reason: `[FAIL-CLOSED] Workspace 'node_modules' symlink/junction rejected by security policy (unsafe target, forbidden secret file, or escaping nested symlink).`,
            };
          }
          safeWsNodeModules = safeNm;
          continue;
        }
        if (lst.isDirectory() && excludePortalMetaSuite && realTscNodeModules) {
          try {
            if (normCmp(realpathNative(childAbs)) === normCmp(realTscNodeModules)) {
              continue;
            }
          } catch {}
        }
      }

      if (lst.isSymbolicLink()) {
        let targetReal = "";
        try {
          targetReal = realpathNative(childAbs);
        } catch {
          return { ok: false, reason: `[FAIL-CLOSED] Workspace contains broken symlink/junction '${rel}'; refusing execution.` };
        }
        if (!isPathContainedReal(realVerifyCwd, targetReal)) {
          if (!(realTscNodeModules && normCmp(targetReal) === normCmp(realTscNodeModules))) {
            return {
              ok: false,
              reason: `[FAIL-CLOSED] Workspace contains escaping symlink/junction '${rel}' pointing outside workspace; refusing execution.`,
            };
          }
        }
        continue;
      }

      if (lst.isDirectory()) {
        if (excludePortalMetaSuite && depth === 0 && (ent.name === ".next" || ent.name === ".git" || ent.name === "backups")) {
          continue;
        }
        const sub = walk(childAbs, rel, depth + 1);
        if (!sub.ok) return sub;
      }
    }
    return { ok: true };
  };

  const res = walk(realVerifyCwd, "", 0);
  if (!res.ok) return res;
  return { ok: true, safeWsNodeModules };
}

/**
 * v2.7 Red-Team (V27-HIGH-04): Parse JSONC `tsconfig.json` (line/block comments, trailing commas, and local
 * `extends` chains strictly inside `realVerifyCwd`) using trusted TypeScript's own `parseConfigFileTextToJson` so
 * valid JSONC configs (e.g. `"module": "NodeNext"` + `"moduleResolution": "NodeNext"`) NEVER trigger `TS5109`!
 */
function stripJsoncFallback(raw) {
  let out = "";
  let inStr = false;
  let esc = false;
  for (let i = 0; i < raw.length; i++) {
    const ch = raw[i];
    const nxt = raw[i + 1];
    if (inStr) {
      out += ch;
      if (esc) {
        esc = false;
      } else if (ch === "\\") {
        esc = true;
      } else if (ch === '"') {
        inStr = false;
      }
      continue;
    }
    if (ch === '"') {
      inStr = true;
      out += ch;
      continue;
    }
    if (ch === "/" && nxt === "/") {
      while (i < raw.length && raw[i] !== "\n") i++;
      out += "\n";
      continue;
    }
    if (ch === "/" && nxt === "*") {
      i += 2;
      while (i < raw.length && !(raw[i] === "*" && raw[i + 1] === "/")) i++;
      i++;
      continue;
    }
    out += ch;
  }
  return out.replace(/,\s*([}\]])/g, "$1");
}

function parseTsconfigJsoncFile(filePath) {
  const raw = fs.readFileSync(filePath, "utf-8");
  const ts = getTrustedTypeScriptModule();
  if (ts && typeof ts.parseConfigFileTextToJson === "function") {
    const parsed = ts.parseConfigFileTextToJson(filePath, raw);
    if (parsed && !parsed.error && parsed.config && typeof parsed.config === "object") {
      return parsed.config;
    }
  }
  return JSON.parse(stripJsoncFallback(raw));
}

function resolveWorkspaceTsconfigCompilerOptions(tsconfigPath, realVerifyCwd, depth = 0, visited = new Set()) {
  if (depth > 5 || !fs.existsSync(tsconfigPath)) return {};
  const realCfg = realpathNative(tsconfigPath);
  if (visited.has(realCfg) || !isPathContainedReal(realVerifyCwd, realCfg)) return {};
  visited.add(realCfg);
  let cfg = null;
  try {
    cfg = parseTsconfigJsoncFile(realCfg);
  } catch {
    return {};
  }
  let merged = {};
  const extSpec = cfg?.extends;
  const extList = Array.isArray(extSpec) ? extSpec : typeof extSpec === "string" ? [extSpec] : [];
  for (const spec of extList) {
    if (typeof spec !== "string" || !spec.startsWith(".")) continue;
    const baseCand = path.resolve(path.dirname(realCfg), spec);
    const cand = fs.existsSync(baseCand) && fs.statSync(baseCand).isFile()
      ? baseCand
      : fs.existsSync(`${baseCand}.json`)
      ? `${baseCand}.json`
      : "";
    if (cand) {
      merged = { ...merged, ...resolveWorkspaceTsconfigCompilerOptions(cand, realVerifyCwd, depth + 1, visited) };
    }
  }
  if (cfg?.compilerOptions && typeof cfg.compilerOptions === "object") {
    merged = { ...merged, ...cfg.compilerOptions };
  }
  return merged;
}

const TOP_LEVEL_AWAIT_RE = /^\s*(?:export\s+)?(?:const|let|var)\s+[^=\n]+=\s*await\b|^\s*await\s+|^\s*for\s+await\s*\(/m;
function workspaceHasAsyncMjsModules(realVerifyCwd, relDir = "", depth = 0) {
  if (depth > 5) return false;
  const absDir = relDir ? path.join(realVerifyCwd, relDir) : realVerifyCwd;
  if (!fs.existsSync(absDir)) return false;
  let entries = [];
  try {
    entries = fs.readdirSync(absDir, { withFileTypes: true });
  } catch {
    return false;
  }
  for (const ent of entries) {
    if (VERIFIER_IGNORED_DIRS.has(ent.name) || ent.isSymbolicLink()) continue;
    const rel = relDir ? path.join(relDir, ent.name) : ent.name;
    if (ent.isDirectory()) {
      if (workspaceHasAsyncMjsModules(realVerifyCwd, rel, depth + 1)) return true;
    } else if (ent.isFile() && /\.mjs$/i.test(ent.name)) {
      try {
        const src = fs.readFileSync(path.join(realVerifyCwd, rel), "utf-8");
        if (TOP_LEVEL_AWAIT_RE.test(src)) return true;
      } catch {}
    }
  }
  return false;
}

function buildTscSpawnArgs(tscBin, tscArgs, realVerifyCwd, realScratchTmp, groupRoot = GROUP_ROOT_DEFAULT) {
  const nodeMajor = Number(String(process.versions.node || "0").split(".")[0] || 0);
  const realPortalRoot = realpathNative(PORTAL_ROOT_DEFAULT);
  const realTscBin = realpathNative(tscBin);
  // Support Windows junction / symlinked `node_modules` pointing outside checkout while still restricting reads strictly
  // to trusted Portal root, real `node_modules` hosting trusted `tsc`, validated workspace `node_modules` junction,
  // workspace, and scratch dir!
  const realTscNodeModules = path.resolve(realTscBin, "..", "..", "..");
  const safeWsNodeModules = resolveSafeWorkspaceNodeModulesReadDir(realVerifyCwd, realTscNodeModules, groupRoot);
  if (nodeMajor >= 22) {
    const readDirs = Array.from(
      new Set([realPortalRoot, realTscNodeModules, safeWsNodeModules, realVerifyCwd, realScratchTmp].filter(Boolean))
    );
    return [
      "--permission",
      ...readDirs.map((d) => `--allow-fs-read=${d}`),
      `--allow-fs-write=${realScratchTmp}`,
      realTscBin,
      ...tscArgs,
    ];
  }
  return [realTscBin, ...tscArgs];
}

/**
 * BGS v2.6 P2 #3 + BGS v2.7 P2-06:
 * Mirror local workspace JS/MJS/CJS/JSON support modules AND relative test fixture data files
 * (e.g. `../calculator.mjs`, `prices.csv`, `.txt`, `.yaml`, `.xml`, `.sql`, `.snap`, sample images)
 * into `tsOutDir` WITHOUT overwriting freshly emitted `.js` from `tsc`, root `package.json`, `tsconfig*.json`,
 * or copying `.ts`/`.tsx` sources or `.env*` secrets — so compiled TypeScript tests reading sibling fixtures
 * resolve cleanly inside the sandbox!
 */
const WORKSPACE_SUPPORT_FILE_RE =
  /\.(m|c)?js$|\.(json|csv|tsv|txt|md|ya?ml|xml|html|css|sql|ini|toml|svg|png|jpe?g|gif|webp|snap|fixture|dat|bin|graphql|proto)$/i;
const WORKSPACE_SKIP_SECRET_OR_BUILD_RE = /^(\.env(\..+)?|package-lock\.json|yarn\.lock|pnpm-lock\.yaml)$/i;
const MAX_MIRRORED_SUPPORT_FILES = 400;
function mirrorWorkspaceSupportFilesToScratch(realVerifyCwd, tsOutDir, relDir = "", counter = { copied: 0 }) {
  if (counter.copied >= MAX_MIRRORED_SUPPORT_FILES) return;
  const absDir = relDir ? path.join(realVerifyCwd, relDir) : realVerifyCwd;
  if (!fs.existsSync(absDir)) return;
  let entries = [];
  try {
    entries = fs.readdirSync(absDir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name));
  } catch {
    return;
  }
  for (const ent of entries) {
    if (counter.copied >= MAX_MIRRORED_SUPPORT_FILES) break;
    if (VERIFIER_IGNORED_DIRS.has(ent.name) || ent.isSymbolicLink()) continue;
    const rel = relDir ? path.join(relDir, ent.name) : ent.name;
    const srcAbs = path.join(realVerifyCwd, rel);
    const dstAbs = path.join(tsOutDir, rel);
    if (ent.isDirectory()) {
      mirrorWorkspaceSupportFilesToScratch(realVerifyCwd, tsOutDir, rel, counter);
    } else if (ent.isFile() && WORKSPACE_SUPPORT_FILE_RE.test(ent.name)) {
      // Never copy .env* secrets or lockfiles; never clobber root `_ts_compiled/package.json` or any JS freshly emitted by `tsc`
      if (WORKSPACE_SKIP_SECRET_OR_BUILD_RE.test(ent.name)) continue;
      if (!relDir && ent.name.toLowerCase() === "package.json") continue;
      if (!relDir && /^tsconfig.*\.json$/i.test(ent.name)) continue;
      if (fs.existsSync(dstAbs)) continue;
      try {
        const st = fs.statSync(srcAbs);
        if (st.size > 4 * 1024 * 1024) continue;
        fs.mkdirSync(path.dirname(dstAbs), { recursive: true });
        fs.copyFileSync(srcAbs, dstAbs);
        counter.copied += 1;
      } catch {}
    }
  }
}

/**
 * Compiles discovered/locked TypeScript test files into `scratchTmp/_ts_compiled` using TRUSTED sandboxed `tsc`
 * without mutating `verifyCwd`, enforcing `noCheck: false` & `composite: false` (V26-CRIT-01, V26-HIGH-02, V26-MED-01).
 */
function compileTsTestsToScratch(realVerifyCwd, realScratchTmp, tsTestFiles, excludePortalMetaSuite, sandboxEnv, groupRoot = GROUP_ROOT_DEFAULT) {
  const tscBin = findTrustedTscBinary();
  if (!tscBin) {
    return {
      ok: false,
      compiled_files: [],
      stdout: "",
      stderr: `Trusted TypeScript compiler 'tsc' not found in PORTAL_ROOT_DEFAULT; cannot verify TS test file(s): ${tsTestFiles.join(", ")}`,
    };
  }

  const tsOutDir = path.join(realScratchTmp, "_ts_compiled");
  fs.mkdirSync(tsOutDir, { recursive: true });

  // Detect whether workspace or any TS file (including transitive `src/*.ts -> .mjs` imports — V27-R2-MED-01)
  // requires ESM (`"type": "module"`, `.mts`, `import.meta`, top-level `await`, or async local `.mjs` modules)!
  let usesEsmSyntax = false;
  const wsPkgPath = path.join(realVerifyCwd, "package.json");
  if (fs.existsSync(wsPkgPath)) {
    try {
      const wsPkg = JSON.parse(fs.readFileSync(wsPkgPath, "utf-8"));
      if (String(wsPkg?.type || "").toLowerCase() === "module") {
        usesEsmSyntax = true;
      }
    } catch {}
  }
  if (!usesEsmSyntax) {
    let referencesLocalMjs = false;
    const allWsTsFiles = [];
    collectTsFilesRecursive(realVerifyCwd, "", allWsTsFiles);
    const scanFiles = Array.from(new Set([...tsTestFiles, ...allWsTsFiles]));
    for (const rel of scanFiles) {
      if (/\.mts$/i.test(rel)) {
        usesEsmSyntax = true;
        break;
      }
      try {
        const fileAbs = path.isAbsolute(rel) ? rel : path.join(realVerifyCwd, rel);
        const src = fs.readFileSync(fileAbs, "utf-8");
        if (/\bimport\.meta\b/.test(src) || TOP_LEVEL_AWAIT_RE.test(src)) {
          usesEsmSyntax = true;
          break;
        }
        if (/(?:from\s+["'][^"']+\.mjs["']|import\s*\(\s*["'][^"']+\.mjs["']\s*\))/.test(src)) {
          referencesLocalMjs = true;
        }
      } catch {}
    }
    if (!usesEsmSyntax && referencesLocalMjs && workspaceHasAsyncMjsModules(realVerifyCwd)) {
      usesEsmSyntax = true;
    }
  }

  // Use `ESNext` + `Bundler` when ESM is required so `tsc` ALWAYS emits pure ESM `import` statements
  // into `tsOutDir` (whose `package.json` has `"type": "module"`) even when `realVerifyCwd/package.json`
  // omits `"type": "module"` (prevents NodeNext emitting CJS `require()` into an ESM scratch dir!).
  const moduleMode = usesEsmSyntax ? "ESNext" : "CommonJS";
  const moduleResMode = usesEsmSyntax ? "Bundler" : "Node";
  fs.writeFileSync(
    path.join(tsOutDir, "package.json"),
    JSON.stringify({ type: usesEsmSyntax ? "module" : "commonjs" }),
    "utf-8"
  );

  const toPosix = (p) => String(p || "").replace(/\\/g, "/");
  const realVerifyPosix = toPosix(realVerifyCwd);
  const tsOutPosix = toPosix(tsOutDir);
  const typeRoots = [];
  const wsTypes = path.join(realVerifyCwd, "node_modules", "@types");
  const portalTypes = path.join(PORTAL_ROOT_DEFAULT, "node_modules", "@types");
  if (fs.existsSync(wsTypes)) typeRoots.push(toPosix(realpathNative(wsTypes)));
  if (fs.existsSync(portalTypes)) {
    const realPortalTypes = toPosix(realpathNative(portalTypes));
    if (!typeRoots.includes(realPortalTypes)) typeRoots.push(realPortalTypes);
  }

  const wsTsconfigPath = path.join(realVerifyCwd, "tsconfig.json");
  const hasWsTsconfig = fs.existsSync(wsTsconfigPath);
  const excludeList = [
    `${realVerifyPosix}/node_modules`,
    `${realVerifyPosix}/.next`,
    `${realVerifyPosix}/dist`,
    `${realVerifyPosix}/backups`,
    `${realVerifyPosix}/coverage`,
    `${realVerifyPosix}/.tmp-runtime-test`,
  ];
  if (excludePortalMetaSuite) {
    excludeList.push(`${realVerifyPosix}/tests/runtime-v2.test.ts`);
  }

  // V26-HIGH-02 & V26-MED-01 + BGS v2.6 P2 #3:
  // Explicitly force `noCheck: false`, `composite: false`, and `allowJs: true` so strict TS projects importing local
  // `.mjs`/`.js`/`.cjs` modules (e.g. `../calculator.mjs`) compile & mirror cleanly into `tsOutDir`!
  const compilerOptions = {
    noCheck: false,
    composite: false,
    allowJs: true,
    noEmit: false,
    emitDeclarationOnly: false,
    declaration: false,
    declarationMap: false,
    sourceMap: false,
    incremental: false,
    verbatimModuleSyntax: false,
    isolatedModules: false,
    allowImportingTsExtensions: true,
    rewriteRelativeImportExtensions: true,
    module: moduleMode,
    moduleResolution: moduleResMode,
    target: "ES2022",
    esModuleInterop: true,
    allowSyntheticDefaultImports: true,
    resolveJsonModule: true,
    skipLibCheck: true,
    rootDir: realVerifyPosix,
    outDir: tsOutPosix,
    ...(typeRoots.length > 0 ? { typeRoots } : {}),
  };

  const verifierTsconfig = {
    ...(hasWsTsconfig ? { extends: toPosix(wsTsconfigPath) } : {}),
    compilerOptions,
    include: [
      `${realVerifyPosix}/**/*.ts`,
      `${realVerifyPosix}/**/*.tsx`,
      `${realVerifyPosix}/**/*.mts`,
      `${realVerifyPosix}/**/*.cts`,
    ],
    exclude: excludeList,
  };
  const verifierTsconfigPath = path.join(realScratchTmp, "tsconfig.verifier.json");
  fs.writeFileSync(verifierTsconfigPath, JSON.stringify(verifierTsconfig, null, 2), "utf-8");

  const compileRes = spawnSync(
    process.execPath,
    buildTscSpawnArgs(tscBin, ["-p", verifierTsconfigPath], realVerifyCwd, realScratchTmp, groupRoot),
    {
      cwd: realVerifyCwd,
      env: sandboxEnv,
      encoding: "utf-8",
      timeout: 120_000,
      windowsHide: true,
      maxBuffer: 8 * 1024 * 1024,
    }
  );

  const compileExit = compileRes.status === null ? 1 : Number(compileRes.status);
  const compileStdout = String(compileRes.stdout || "");
  const compileStderr = String(compileRes.stderr || "") + (compileRes.error ? `\n${compileRes.error.message}` : "");
  if (compileExit !== 0) {
    return {
      ok: false,
      compiled_files: [],
      stdout: compileStdout,
      stderr: `[FAIL-CLOSED] TypeScript test compilation failed (exit ${compileExit}):\n${compileStdout}\n${compileStderr}`.trim(),
    };
  }

  // Mirror local JS/MJS/CJS/JSON modules into tsOutDir AFTER `tsc` emit (never overwriting emitted JS files)
  mirrorWorkspaceSupportFilesToScratch(realVerifyCwd, tsOutDir);

  // v2.7 Red-Team (V27-MED-03 + V27-R2-CRIT-01): Link workspace `node_modules` into `tsOutDir/node_modules` so ESM compiled TS tests
  // (which ignore `NODE_PATH`) resolve workspace dependencies cleanly (normal OR validated Windows junctioned `node_modules`)!
  const wsNodeModulesDir = path.join(realVerifyCwd, "node_modules");
  if (fs.existsSync(wsNodeModulesDir)) {
    const realTscNodeModules = path.resolve(realpathNative(tscBin), "..", "..", "..");
    const wsNmReal = realpathNative(wsNodeModulesDir);
    const allowedWsNm =
      isPathContainedReal(realVerifyCwd, wsNmReal)
        ? wsNmReal
        : resolveSafeWorkspaceNodeModulesReadDir(realVerifyCwd, realTscNodeModules, groupRoot);
    if (allowedWsNm) {
      const scratchNmLink = path.join(tsOutDir, "node_modules");
      if (!fs.existsSync(scratchNmLink)) {
        try {
          fs.symlinkSync(allowedWsNm, scratchNmLink, process.platform === "win32" ? "junction" : "dir");
        } catch {}
      }
    }
  }

  const compiledFiles = [];
  const missingCompiled = [];
  for (const relTs of tsTestFiles) {
    const baseNoExt = relTs.replace(/\.(m|c)?tsx?$/i, "");
    const extLower = path.extname(relTs).toLowerCase();
    const candidates =
      extLower === ".mts"
        ? [`${baseNoExt}.mjs`, `${baseNoExt}.js`]
        : extLower === ".cts"
        ? [`${baseNoExt}.cjs`, `${baseNoExt}.js`]
        : [`${baseNoExt}.js`, `${baseNoExt}.cjs`, `${baseNoExt}.mjs`];
    const found = candidates
      .map((c) => path.join(tsOutDir, c))
      .find((abs) => fs.existsSync(abs));
    if (found) {
      compiledFiles.push({ label: relTs, absPath: found });
    } else {
      missingCompiled.push(relTs);
    }
  }

  if (missingCompiled.length > 0) {
    return {
      ok: false,
      compiled_files: [],
      stdout: compileStdout,
      stderr: `[FAIL-CLOSED] TypeScript compiler succeeded but failed to emit compiled test file(s) for: ${missingCompiled.join(", ")}`,
    };
  }

  return {
    ok: true,
    compiled_files: compiledFiles,
    stdout: compileStdout,
    stderr: compileStderr,
  };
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
    const ws = db.prepare("SELECT canonical_path FROM runtime_workspaces WHERE id = ?").get(run.workspace_id);
    if (ws?.canonical_path) {
      if (isAllowedCwd(ws.canonical_path)) {
        return realpathNative(ws.canonical_path);
      }
      throw new Error(
        `Bound workspace '${ws.canonical_path}' for run '${run.id}' does not exist or escapes allowed boundaries; fail-closed.`
      );
    }
  }
  const envDir = String(process.env.NEXTAI_VERIFIER_TARGET_DIR || "").trim();
  if (envDir && isAllowedCwd(envDir)) return path.resolve(envDir);
  const portalInRoot = path.join(groupRoot, "00-BAO-CAO-CHU-TICH", "web-portal");
  if (fs.existsSync(path.join(portalInRoot, "tsconfig.json"))) return portalInRoot;
  if (fs.existsSync(path.join(groupRoot, "tsconfig.json"))) return groupRoot;
  return PORTAL_ROOT_DEFAULT;
}

function runMachineCheckCommand(checkName, verifyCwd, policySnap = {}, groupRoot = GROUP_ROOT_DEFAULT) {
  const startedMs = Date.now();
  const normalized = String(checkName || "").trim().toLowerCase();
  const childEnv = buildSanitizedChildEnv();
  const excludePortalMetaSuite = isPortalSelfCwd(verifyCwd);

  if (normalized === "typecheck_pass") {
    const tsconfigPath = path.join(verifyCwd, "tsconfig.json");
    const tscBin = findTrustedTscBinary();
    const realVerifyCwd = realpathNative(verifyCwd);
    const realTscNodeModules = tscBin ? path.resolve(realpathNative(tscBin), "..", "..", "..") : "";
    const wsSymlinkAudit = auditWorkspaceSymlinksBeforeExec(realVerifyCwd, realTscNodeModules, groupRoot, excludePortalMetaSuite);
    if (!wsSymlinkAudit.ok) {
      return {
        check_name: checkName,
        command: "tsc --noEmit (blocked by symlink security audit)",
        exit_code: 1,
        passed: false,
        duration_ms: Date.now() - startedMs,
        stdout: "",
        stderr: wsSymlinkAudit.reason,
      };
    }
    const tsFiles = [];
    collectTsFilesRecursive(realVerifyCwd, "", tsFiles);
    const jsFiles = [];
    collectJsFilesRecursive(realVerifyCwd, "", jsFiles);

    if (tsFiles.length === 0 && jsFiles.length === 0 && !fs.existsSync(tsconfigPath)) {
      return {
        check_name: checkName,
        command: "tsc --noEmit (no tsconfig.json or JS/TS files found)",
        exit_code: 1,
        passed: false,
        duration_ms: Date.now() - startedMs,
        stdout: "",
        stderr: `No tsconfig.json or JS/TS files found in '${verifyCwd}'`,
      };
    }

    let worstExit = 0;
    const outParts = [];
    const errParts = [];
    const cmdParts = [];

    // 1. Run trusted, sandboxed `tsc` whenever tsconfig.json or *.ts files exist (V26-CRIT-01, V26-HIGH-02)
    if (fs.existsSync(tsconfigPath) || tsFiles.length > 0) {
      if (!tscBin) {
        return {
          check_name: checkName,
          command: "tsc --noEmit (trusted tsc missing)",
          exit_code: 1,
          passed: false,
          duration_ms: Date.now() - startedMs,
          stdout: "",
          stderr: "Trusted TypeScript compiler not found in PORTAL_ROOT_DEFAULT.",
        };
      }
      const tcScratch = fs.mkdtempSync(path.join(os.tmpdir(), "nextai-typecheck-"));
      const realTcScratch = realpathNative(tcScratch);
      const tcEnv = buildSanitizedChildEnv(realTcScratch);
      try {
        let tscArgs;
        if (excludePortalMetaSuite && fs.existsSync(tsconfigPath)) {
          tscArgs = ["--noEmit", "--incremental", "false", "--noCheck", "false"];
          cmdParts.push("tsc --noEmit --incremental false --noCheck false");
        } else {
          // Always generate an isolated tsconfig overriding `noCheck: false`, `composite: false`, and explicit `include`
          // covering ALL workspace TS files so `tsconfig.json` cannot disable typechecking via noCheck/files:[]/exclude!
          const toPosix = (p) => String(p || "").replace(/\\/g, "/");
          const realVerifyPosix = toPosix(realVerifyCwd);
          const typeRoots = [];
          const wsTypes = path.join(realVerifyCwd, "node_modules", "@types");
          const portalTypes = path.join(PORTAL_ROOT_DEFAULT, "node_modules", "@types");
          if (fs.existsSync(wsTypes)) typeRoots.push(toPosix(realpathNative(wsTypes)));
          if (fs.existsSync(portalTypes)) {
            const realPortalTypes = toPosix(realpathNative(portalTypes));
            if (!typeRoots.includes(realPortalTypes)) typeRoots.push(realPortalTypes);
          }

          // v2.7 Red-Team (V27-HIGH-04): Parse JSONC `tsconfig.json` (comments, trailing commas, local extends)
          // using trusted TypeScript parser so valid NodeNext/Node16 configs NEVER hit `TS5109`!
          let wsHasModuleResolution = false;
          let wsHasEsModuleInterop = false;
          let wsHasAllowSynthetic = false;
          let wsHasAllowImportingTsExtensions = false;
          let wsModuleLower = "";
          if (fs.existsSync(tsconfigPath)) {
            const wsOpts = resolveWorkspaceTsconfigCompilerOptions(tsconfigPath, realVerifyCwd);
            wsHasModuleResolution = wsOpts.moduleResolution !== undefined;
            wsHasEsModuleInterop = wsOpts.esModuleInterop !== undefined;
            wsHasAllowSynthetic = wsOpts.allowSyntheticDefaultImports !== undefined;
            wsHasAllowImportingTsExtensions = wsOpts.allowImportingTsExtensions !== undefined;
            wsModuleLower = String(wsOpts.module || "").toLowerCase();
          }

          const tcCfgPath = path.join(realTcScratch, "tsconfig.typecheck.json");
          const fallbackModuleResolution =
            wsModuleLower === "nodenext" || wsModuleLower === "node18" || wsModuleLower === "node20"
              ? "NodeNext"
              : wsModuleLower === "node16"
              ? "Node16"
              : wsModuleLower === "preserve"
              ? "Bundler"
              : "Node";
          const tcCfg = {
            ...(fs.existsSync(tsconfigPath) ? { extends: toPosix(path.join(realVerifyCwd, "tsconfig.json")) } : {}),
            compilerOptions: {
              noCheck: false,
              composite: false,
              noEmit: true,
              incremental: false,
              ...(!fs.existsSync(tsconfigPath)
                ? {
                    target: "ES2022",
                    module: "CommonJS",
                    moduleResolution: "Node",
                    allowJs: true,
                    allowImportingTsExtensions: true,
                    esModuleInterop: true,
                    allowSyntheticDefaultImports: true,
                    skipLibCheck: true,
                  }
                : {
                    ...(!wsHasModuleResolution ? { moduleResolution: fallbackModuleResolution } : {}),
                    ...(!wsHasEsModuleInterop ? { esModuleInterop: true } : {}),
                    ...(!wsHasAllowSynthetic ? { allowSyntheticDefaultImports: true } : {}),
                    ...(!wsHasAllowImportingTsExtensions ? { allowImportingTsExtensions: true } : {}),
                  }),
              ...(typeRoots.length > 0 ? { typeRoots } : {}),
            },
            include: [
              `${realVerifyPosix}/**/*.ts`,
              `${realVerifyPosix}/**/*.tsx`,
              `${realVerifyPosix}/**/*.mts`,
              `${realVerifyPosix}/**/*.cts`,
            ],
            exclude: [
              `${realVerifyPosix}/node_modules`,
              `${realVerifyPosix}/.next`,
              `${realVerifyPosix}/dist`,
              `${realVerifyPosix}/backups`,
              `${realVerifyPosix}/coverage`,
              `${realVerifyPosix}/.tmp-runtime-test`,
            ],
          };
          fs.writeFileSync(tcCfgPath, JSON.stringify(tcCfg, null, 2), "utf-8");
          tscArgs = ["-p", tcCfgPath, "--noEmit", "--incremental", "false", "--noCheck", "false"];
          cmdParts.push(`tsc --noEmit --noCheck false (${tsFiles.length} ts files)`);
        }

        const res = spawnSync(
          process.execPath,
          buildTscSpawnArgs(tscBin, tscArgs, realVerifyCwd, realTcScratch, groupRoot),
          {
            cwd: realVerifyCwd,
            env: tcEnv,
            encoding: "utf-8",
            timeout: 120_000,
            windowsHide: true,
            maxBuffer: 8 * 1024 * 1024,
          }
        );
        const exitCode = res.status === null ? 1 : Number(res.status);
        if (exitCode !== 0) worstExit = exitCode;
        if (res.stdout) outParts.push(String(res.stdout));
        if (res.stderr || res.error) {
          errParts.push(String(res.stderr || "") + (res.error ? `\n${res.error.message}` : ""));
        }
      } finally {
        try {
          fs.rmSync(tcScratch, { recursive: true, force: true });
        } catch {}
      }
    }

    // 2. V26-HIGH-02: ALSO syntax-check ALL .js/.mjs/.cjs files (never let 1 valid .ts file hide syntax-broken JS!)
    if (jsFiles.length > 0) {
      cmdParts.push(`node --check (${jsFiles.length} js files)`);
      for (const jf of jsFiles) {
        const r = spawnSync(process.execPath, ["--check", jf], {
          cwd: realVerifyCwd,
          env: childEnv,
          encoding: "utf-8",
          timeout: 20_000,
          windowsHide: true,
        });
        if (r.status !== 0 && worstExit === 0) worstExit = r.status || 1;
        if (r.stdout) outParts.push(String(r.stdout));
        if (r.stderr) errParts.push(String(r.stderr));
      }
    }

    return {
      check_name: checkName,
      command: cmdParts.join(" && "),
      exit_code: worstExit,
      passed: worstExit === 0,
      duration_ms: Date.now() - startedMs,
      stdout: outParts.join("\n").trim() || `Checked ${tsFiles.length} TS + ${jsFiles.length} JS file(s): OK`,
      stderr: errParts.join("\n").trim(),
    };
  }

  if (normalized === "unit_tests_pass") {
    // v2.5 + v2.6 + Red-Team Fix (P1 #2, V26-CRIT-01, V26-HIGH-01..04):
    // 1. Honor explicit locked `verification_target.test_files` from policy_snapshot (fail closed if missing/escaping).
    // 2. Otherwise honor NEXTAI_VERIFIER_UNIT_TEST_FILE (supports comma-separated list, fail closed if invalid).
    // 3. Otherwise strictly audit package.json `scripts.test` (FAIL CLOSED on unsupported/custom/compound runners!),
    //    include ALL positional file/dir targets declared in `scripts.test`, AND recursively discover ALL
    //    `*.{test,spec}.{ts,tsx,mts,cts,mjs,js,cjs}` across the ENTIRE `verifyCwd`!
    // 4. Compile ALL TypeScript test files using trusted sandboxed `tsc` into scratchTmp AND execute EVERY SINGLE
    //    JS & compiled TS test file in its OWN isolated `--permission` child process with a private random nonce sentinel!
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
      const declaredAudit = inspectDeclaredTestSuite(verifyCwd, excludePortalMetaSuite);
      if (declaredAudit.unsupported_reason) {
        return {
          check_name: checkName,
          command: `node --test (unsupported scripts.test runner)`,
          exit_code: 1,
          passed: false,
          duration_ms: Date.now() - startedMs,
          stdout: "",
          stderr: `[FAIL-CLOSED] ${declaredAudit.unsupported_reason}`,
        };
      }

      const discovered = [];
      const missingDeclared = [];
      for (const targetTok of declaredAudit.declared_test_targets) {
        const resolved = path.resolve(verifyCwd, targetTok);
        if (!fs.existsSync(resolved) || !isPathContainedReal(verifyCwd, resolved)) {
          missingDeclared.push(targetTok);
          continue;
        }
        const st = fs.lstatSync(resolved);
        if (st.isDirectory()) {
          const relDir = path.relative(verifyCwd, resolved);
          collectAllRunnableFilesInDir(verifyCwd, relDir, discovered, excludePortalMetaSuite);
        } else if (st.isFile() && JS_OR_TS_FILE_RE.test(resolved)) {
          discovered.push(path.relative(verifyCwd, resolved));
        } else {
          missingDeclared.push(targetTok);
        }
      }
      if (missingDeclared.length > 0) {
        return {
          check_name: checkName,
          command: `node --test (missing declared scripts.test files)`,
          exit_code: 1,
          passed: false,
          duration_ms: Date.now() - startedMs,
          stdout: "",
          stderr: `[FAIL-CLOSED] package.json scripts.test references missing or out-of-workspace target(s): ${missingDeclared.join(", ")}`,
        };
      }

      // V26-R2-MED-01: Expand workspace-contained glob targets in scripts.test (e.g. `node --test tests/*.mjs`)
      // so non-`.test.` files matched by declared globs are NEVER silently skipped!
      if (declaredAudit.declared_test_globs.length > 0) {
        const allWorkspaceRunnable = [];
        collectAllRunnableFilesInDir(verifyCwd, "", allWorkspaceRunnable, excludePortalMetaSuite);
        for (const globTok of declaredAudit.declared_test_globs) {
          const normGlob = String(globTok || "").replace(/\\/g, "/");
          if (normGlob.includes("..") || normGlob.startsWith("/") || /^[A-Za-z]:/.test(normGlob)) {
            return {
              check_name: checkName,
              command: `node --test (unsafe declared glob)`,
              exit_code: 1,
              passed: false,
              duration_ms: Date.now() - startedMs,
              stdout: "",
              stderr: `[FAIL-CLOSED] package.json scripts.test contains unsafe or out-of-workspace glob '${globTok}'.`,
            };
          }
          const rx = globPatternToRegex(normGlob);
          const matched = allWorkspaceRunnable.filter((rel) => rx.test(rel.replace(/\\/g, "/")));
          if (matched.length === 0) {
            return {
              check_name: checkName,
              command: `node --test (empty declared glob)`,
              exit_code: 1,
              passed: false,
              duration_ms: Date.now() - startedMs,
              stdout: "",
              stderr: `[FAIL-CLOSED] package.json scripts.test glob '${globTok}' matched 0 runnable JS/TS files inside '${verifyCwd}'.`,
            };
          }
          discovered.push(...matched);
        }
      }

      // V26-HIGH-03: Recursively discover ALL *.{test,spec}.* across the ENTIRE workspace (not just 4 hardcoded dirs!)
      collectTestFilesRecursive(verifyCwd, "", discovered, excludePortalMetaSuite);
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
        stderr: `No *.test.{ts,tsx,mts,cts,mjs,js,cjs} or *.spec.* files found in '${verifyCwd}'`,
      };
    }

    // V25-MED-03 + v2.6 + v2.7 Red-Team Fix (V26-CRIT-01, V26-HIGH-04, V26-R2-HIGH-01, V27-R3-CRIT-01):
    // 1. Fail-closed pre-execution symlink/junction audit across ENTIRE `realVerifyCwd` BEFORE spawning any child!
    const realVerifyCwd = realpathNative(verifyCwd);
    const trustedTscBin = findTrustedTscBinary();
    const realTscNodeModules = trustedTscBin ? path.resolve(realpathNative(trustedTscBin), "..", "..", "..") : "";
    const wsSymlinkAudit = auditWorkspaceSymlinksBeforeExec(realVerifyCwd, realTscNodeModules, groupRoot, excludePortalMetaSuite);
    if (!wsSymlinkAudit.ok) {
      return {
        check_name: checkName,
        command: "node --test (blocked by symlink security audit)",
        exit_code: 1,
        passed: false,
        duration_ms: Date.now() - startedMs,
        stdout: "",
        stderr: wsSymlinkAudit.reason,
      };
    }

    // 2. Sandbox ALL untrusted workspace tests (JS + compiled TS), executing EACH file in its own isolated `--permission` child:
    // - Pass the per-file cryptographic random nonce strictly via stdin (NEVER in execArgv/argv/env/disk!)
    // - Capture bound OS-level `fs.writeSync(1, ...)`, `process.exit`, and `JSON.stringify` BEFORE loading untrusted test code
    //   so neither `process.execArgv` scraping nor `process.stdout.write`/`process.exitCode` monkey-patching can forge PASS!
    const scratchTmp = fs.mkdtempSync(path.join(os.tmpdir(), "nextai-verify-sandbox-"));
    const realScratchTmp = realpathNative(scratchTmp);
    const sandboxEnv = buildSanitizedChildEnv(realScratchTmp);
    const nodeMajor = Number(String(process.versions.node || "0").split(".")[0] || 0);
    const safeWsNodeModules = wsSymlinkAudit.safeWsNodeModules;
    const wsNodeModules = path.join(realVerifyCwd, "node_modules");
    if (safeWsNodeModules) {
      sandboxEnv.NODE_PATH = safeWsNodeModules;
    } else if (fs.existsSync(wsNodeModules) && isPathContainedReal(realVerifyCwd, wsNodeModules)) {
      sandboxEnv.NODE_PATH = wsNodeModules;
    }

    const jsTestFiles = testFiles.filter((f) => !TS_SOURCE_RE.test(f));
    const tsTestFiles = testFiles.filter((f) => TS_SOURCE_RE.test(f));
    const cmdLabel =
      tsTestFiles.length > 0
        ? `tsc + node --test ${testFiles.join(" ")}`
        : `node --test ${testFiles.join(" ")}`;

    const allStdout = [];
    const allStderr = [];
    let overallFailed = false;
    let totalPassedTests = 0;
    let totalFailedTests = 0;

    try {
      let compiledEntries = [];
      if (tsTestFiles.length > 0) {
        const comp = compileTsTestsToScratch(
          realVerifyCwd,
          realScratchTmp,
          tsTestFiles,
          excludePortalMetaSuite,
          sandboxEnv,
          groupRoot
        );
        if (!comp.ok) {
          return {
            check_name: checkName,
            command: cmdLabel,
            exit_code: 1,
            passed: false,
            duration_ms: Date.now() - startedMs,
            stdout: comp.stdout,
            stderr: comp.stderr,
          };
        }
        compiledEntries = comp.compiled_files;
      }

      const targetsToRun = [
        ...jsTestFiles.map((rel) => ({ label: rel, absPath: path.resolve(realVerifyCwd, rel) })),
        ...compiledEntries,
      ];

      for (const target of targetsToRun) {
        const nonce = crypto.randomBytes(16).toString("hex");
        const inlineRunner = [
          "(() => {",
          '  const fsMod = require("node:fs");',
          '  const { run } = require("node:test");',
          '  const { spec } = require("node:test/reporters");',
          "  const rawWriteSync = fsMod.writeSync.bind(fsMod);",
          "  const rawExit = process.exit.bind(process);",
          "  const rawStringify = JSON.stringify;",
          '  const NONCE = fsMod.readFileSync(0, "utf-8").trim();',
          "  if (!NONCE) rawExit(1);",
          "  let passed = 0, failed = 0, hadError = false;",
          `  const stream = run({ files: [${JSON.stringify(target.absPath)}], isolation: "none" });`,
          '  stream.on("test:pass", (ev) => { if (!ev?.skip && !ev?.todo) passed += 1; });',
          '  stream.on("test:fail", () => { failed += 1; });',
          '  stream.on("error", (err) => { hadError = true; try { rawWriteSync(2, String(err) + "\\n"); } catch {} });',
          "  const out = stream.compose(spec);",
          "  out.pipe(process.stdout);",
          '  out.on("end", () => {',
          '    rawWriteSync(1, "\\n__NEXTAI_VERIFIER_DONE__:" + NONCE + ":" + rawStringify({ passed, failed, hadError }) + "\\n");',
          "    rawExit(hadError || failed > 0 || passed === 0 ? 1 : 0);",
          "  });",
          "})();",
        ].join("\n");

        const unitReadDirs = Array.from(
          new Set([realVerifyCwd, realScratchTmp, safeWsNodeModules].filter(Boolean))
        );
        const nodeArgs =
          nodeMajor >= 22
            ? [
                "--permission",
                ...unitReadDirs.map((d) => `--allow-fs-read=${d}`),
                `--allow-fs-write=${realScratchTmp}`,
                "-e",
                inlineRunner,
              ]
            : ["-e", inlineRunner];

        const res = spawnSync(process.execPath, nodeArgs, {
          cwd: realVerifyCwd,
          env: sandboxEnv,
          input: nonce,
          encoding: "utf-8",
          timeout: 120_000,
          windowsHide: true,
          maxBuffer: 8 * 1024 * 1024,
        });

        const rawExit = res.status === null ? 1 : Number(res.status);
        const rawOut = String(res.stdout || "");
        const rawErr = String(res.stderr || "") + (res.error ? `\n${res.error.message}` : "");
        const sentinelRe = new RegExp(`__NEXTAI_VERIFIER_DONE__:${nonce}:(\\{[^\\n]+\\})`);
        const sm = rawOut.match(sentinelRe);
        const cleanOut = rawOut.replace(sentinelRe, "").trim();
        allStdout.push(`--- [${target.label}] ---\n${cleanOut}`);
        if (rawErr.trim()) allStderr.push(`[${target.label}] ${rawErr.trim()}`);

        if (!sm) {
          overallFailed = true;
          allStderr.push(
            `[FAIL-CLOSED] Test file '${target.label}' exited without completing runner sentinel (possible premature process.exit(0) or crash; exit=${rawExit}).`
          );
          continue;
        }
        let parsed = null;
        try {
          parsed = JSON.parse(sm[1]);
        } catch {
          overallFailed = true;
          allStderr.push(`[FAIL-CLOSED] Test file '${target.label}' emitted malformed sentinel payload.`);
          continue;
        }
        const fPassed = Number(parsed?.passed || 0);
        const fFailed = Number(parsed?.failed || 0);
        const fErr = Boolean(parsed?.hadError);
        totalPassedTests += fPassed;
        totalFailedTests += fFailed;
        if (rawExit !== 0 || fErr || fFailed > 0 || fPassed === 0 || /skipping running files/i.test(`${rawOut}\n${rawErr}`)) {
          overallFailed = true;
          if (fPassed === 0 && fFailed === 0) {
            allStderr.push(`[FAIL-CLOSED] Test file '${target.label}' executed 0 passing tests.`);
          }
        }
      }
    } finally {
      try {
        const scratchNmLink = path.join(realScratchTmp, "_ts_compiled", "node_modules");
        if (fs.existsSync(scratchNmLink)) fs.unlinkSync(scratchNmLink);
      } catch {}
      try {
        fs.rmSync(scratchTmp, { recursive: true, force: true });
      } catch {}
    }

    const effectiveExit = overallFailed || totalPassedTests === 0 || totalFailedTests > 0 ? 1 : 0;
    allStdout.push(`\nℹ tests ${totalPassedTests + totalFailedTests}\nℹ pass ${totalPassedTests}\nℹ fail ${totalFailedTests}`);
    return {
      check_name: checkName,
      command: cmdLabel,
      exit_code: effectiveExit,
      passed: effectiveExit === 0,
      duration_ms: Date.now() - startedMs,
      stdout: allStdout.join("\n"),
      stderr: allStderr.join("\n"),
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
      const res = runMachineCheckCommand(chk, verifyCwd, policySnap, groupRoot);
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
