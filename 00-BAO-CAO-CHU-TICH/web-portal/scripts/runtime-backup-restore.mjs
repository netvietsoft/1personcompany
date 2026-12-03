#!/usr/bin/env node
/**
 * NextAI Full Disaster Recovery Backup & Restore Tool (v2.4 — Finding #6 + Red-Team Hardened)
 *
 * Captures & restores a complete, self-sufficient DR bundle (`--scope full` default, or `--scope runtime-only`):
 *  1. `runtime_v2.sqlite` (online `VACUUM INTO` FIRST, then read-only verification on frozen snapshot)
 *  2. All runtime side files in `00-BAO-CAO-CHU-TICH/` (`RUNTIME_ATTESTATION.key`, checkpoints, latch, tokens, `SYSTEM_CONTROL_STATE.json`)
 *  3. Linked `BUSINESS DATA/OUT/...` artifact files referenced by `runtime_artifacts` inside the frozen DB
 *  4. Corporate config, HR roster, task & 6-item compliance ledgers (`company.config.json`, `department.manifest.json`,
 *     `CORPORATE_ERRORS.md`, `errors_registry.json`, `agent_tasks.json`, `ceo_work_board.json`,
 *     `ACTION_ACTIVITY_LOG.json`, `TASK_EXECUTION_LOGS.jsonl`, `CORPORATE_MEMORY.jsonl`, `LESSONS_LEARNED.json`, `POST_TASK_LOGS.jsonl`)
 *
 * Restore safety guarantees:
 *  1. Strict path-traversal allowlist + symlink/junction rejection (`lstatSync` + `realpathSync`) + SHA-256 verification
 *     of EVERY runtime & business file BEFORE touching target.
 *  2. Refuses overwrite unless `--allow-overwrite` is explicitly passed; blocks if coordinator PID lock or SQLite holds target DB.
 *  3. Stages snapshot in isolated temp dir; verifies `PRAGMA integrity_check === "ok"`, exact row counts (runs, events,
 *     artifacts, check_receipts), AND HMAC-SHA256 verification of stored `MACHINE` check receipts against staged `RUNTIME_ATTESTATION.key`.
 *  4. Post-swap verifies SHA-256 of EVERY runtime & business file + DB counts + HMAC receipts.
 *  5. Spotless Rollback: on ANY swap or post-swap error, unlinks `.swap.*` temps, deletes EVERY newly created target file,
 *     restores EVERY pre-existing target file, removes `.restore-rollback-*` (no plaintext secret leak!) when rollback succeeds,
 *     and prunes all newly created empty directories (including `00-BAO-CAO-CHU-TICH/` on clean target)!
 */
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";

function argVal(flag) {
  const idx = process.argv.indexOf(flag);
  return idx !== -1 && process.argv[idx + 1] ? process.argv[idx + 1] : "";
}

function sha256File(filePath) {
  return crypto.createHash("sha256").update(fs.readFileSync(filePath)).digest("hex");
}

function toPosixRel(rel) {
  return rel.replace(/\\/g, "/").replace(/^\/+/, "");
}

function isSafeRelativeBusinessPath(relPath) {
  if (!relPath || typeof relPath !== "string") return false;
  if (relPath.includes("\0")) return false;
  if (path.isAbsolute(relPath) || /^[a-zA-Z]:/.test(relPath) || relPath.startsWith("/") || relPath.startsWith("\\")) {
    return false;
  }
  const normalized = toPosixRel(relPath);
  const segments = normalized.split("/");
  if (segments.some((s) => !s || s === "." || s === "..")) return false;
  // NEVER write into read-only BUSINESS DATA/IN!
  if (/^BUSINESS DATA\/IN(\/|$)/i.test(normalized)) return false;
  return true;
}

/**
 * MED-03: Rejects symlinks/junctions anywhere along the path from rootDir down to targetAbs
 * AND verifies realpath containment of the deepest existing ancestor!
 */
function assertNoSymlinkEscape(rootDir, targetAbs) {
  const canonicalRoot = path.resolve(rootDir);
  const resolved = path.resolve(targetAbs);
  const rel = path.relative(canonicalRoot, resolved);
  if (!rel || rel.startsWith("..") || path.isAbsolute(rel)) {
    throw new Error(`Path '${targetAbs}' escapes root '${canonicalRoot}'.`);
  }
  if (!fs.existsSync(canonicalRoot)) return;
  const realpathNative = (p) => (fs.realpathSync.native ? fs.realpathSync.native(p) : fs.realpathSync(p));
  const rootReal = realpathNative(canonicalRoot);
  const parts = rel.split(path.sep).filter(Boolean);
  let cur = canonicalRoot;
  let deepestExisting = canonicalRoot;
  for (const part of parts) {
    cur = path.join(cur, part);
    // R2-LOW-01: Use lstatSync directly (catching ENOENT) so broken/dangling symlinks are ALSO detected and blocked!
    let lst;
    try {
      lst = fs.lstatSync(cur);
    } catch (err) {
      if (err?.code === "ENOENT") break;
      throw err;
    }
    if (lst.isSymbolicLink()) {
      throw new Error(`Symlink/junction blocked for security at '${cur}'.`);
    }
    deepestExisting = cur;
  }
  const deepestReal = realpathNative(deepestExisting);
  const rNorm = process.platform === "win32" ? rootReal.toLowerCase() : rootReal;
  const dNorm = process.platform === "win32" ? deepestReal.toLowerCase() : deepestReal;
  const relReal = path.relative(rNorm, dNorm);
  if (relReal.startsWith("..") || path.isAbsolute(relReal)) {
    throw new Error(`Realpath '${deepestReal}' escapes canonical root '${rootReal}'.`);
  }
}

function resolveInsideRoot(rootDir, relPath) {
  if (!isSafeRelativeBusinessPath(relPath)) {
    throw new Error(`Unsafe business file path rejected (path traversal/read-only blocked): '${relPath}'`);
  }
  const canonicalRoot = path.resolve(rootDir);
  const resolved = path.resolve(canonicalRoot, relPath);
  const relBack = path.relative(canonicalRoot, resolved);
  if (!relBack || relBack.startsWith("..") || path.isAbsolute(relBack)) {
    throw new Error(`Path '${relPath}' escapes root directory '${canonicalRoot}'.`);
  }
  assertNoSymlinkEscape(canonicalRoot, resolved);
  return resolved;
}

function inspectSnapshotDb(sqliteMod, filePath) {
  const db = new sqliteMod.DatabaseSync(filePath, { readOnly: true });
  try {
    const integrity = db.prepare("PRAGMA integrity_check").get();
    const integrityVal = String(integrity?.integrity_check || Object.values(integrity || {})[0] || "");
    if (integrityVal.toLowerCase() !== "ok") {
      throw new Error(`SQLite integrity_check failed on '${filePath}': ${integrityVal}`);
    }
    const runs = Number(db.prepare("SELECT COUNT(*) AS cnt FROM runtime_runs").get()?.cnt || 0);
    const events = Number(db.prepare("SELECT COUNT(*) AS cnt FROM runtime_events").get()?.cnt || 0);
    const artifacts = Number(db.prepare("SELECT COUNT(*) AS cnt FROM runtime_artifacts").get()?.cnt || 0);
    let checkReceipts = 0;
    try {
      checkReceipts = Number(db.prepare("SELECT COUNT(*) AS cnt FROM runtime_check_receipts").get()?.cnt || 0);
    } catch (err) {
      if (!/no such table:\s*runtime_check_receipts/i.test(String(err?.message || err))) {
        throw err;
      }
    }
    return {
      integrity: integrityVal,
      runs_count: runs,
      events_count: events,
      artifacts_count: artifacts,
      check_receipts_count: checkReceipts,
    };
  } finally {
    db.close();
  }
}

function verifyMachineReceiptsWithKey(sqliteMod, dbPath, keyPath, expectedCheckReceiptsCount = 0) {
  const db = new sqliteMod.DatabaseSync(dbPath, { readOnly: true });
  try {
    let rows = [];
    try {
      rows = db
        .prepare(
          `SELECT id, run_id, task_id, task_revision, check_name, check_kind, command, exit_code, passed, artifact_sha256, output_digest
           FROM runtime_check_receipts
           WHERE check_kind = 'MACHINE'`
        )
        .all();
    } catch (err) {
      // HIGH-07: Only tolerate missing table on legacy pre-004 DBs when manifest confirms 0 check receipts!
      if (/no such table:\s*runtime_check_receipts/i.test(String(err?.message || err)) && expectedCheckReceiptsCount === 0) {
        return { checked: 0, verified: 0, skipped: true };
      }
      throw new Error(`Failed reading runtime_check_receipts for HMAC verification: ${err?.message || err}`);
    }
    if (!rows.length) {
      return { checked: 0, verified: 0, skipped: false };
    }
    if (!fs.existsSync(keyPath)) {
      throw new Error(
        `Snapshot contains ${rows.length} MACHINE check receipt(s) but 'RUNTIME_ATTESTATION.key' is missing from bundle!`
      );
    }
    const secret = fs.readFileSync(keyPath, "utf-8").trim();
    if (secret.length < 32) {
      throw new Error("Restored RUNTIME_ATTESTATION.key is invalid (< 32 chars).");
    }
    let verified = 0;
    for (const r of rows) {
      if (r.exit_code === null || r.exit_code === undefined || !Number.isFinite(Number(r.exit_code))) {
        throw new Error(`MACHINE receipt '${r.id}' (${r.check_name}) has null/invalid exit_code.`);
      }
      const digest = String(r.output_digest || "").trim();
      const match = /^hmac-sha256:([a-f0-9]{64}):([a-f0-9]{64})$/i.exec(digest);
      if (!match) {
        throw new Error(`MACHINE receipt '${r.id}' (${r.check_name}) has malformed HMAC digest.`);
      }
      const payload = [
        String(r.run_id || ""),
        String(r.task_id || ""),
        String(Number(r.task_revision || 1)),
        String(r.check_name || ""),
        String(r.command || ""),
        String(Number(r.exit_code)),
        Number(r.passed) === 1 ? "1" : "0",
        String(r.artifact_sha256 || ""),
        match[1].toLowerCase(),
      ].join("|");
      const expectedSig = crypto.createHmac("sha256", secret).update(payload, "utf-8").digest("hex");
      const a = Buffer.from(match[2].toLowerCase(), "utf-8");
      const b = Buffer.from(expectedSig.toLowerCase(), "utf-8");
      if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) {
        throw new Error(
          `HMAC attestation verification FAILED for MACHINE receipt '${r.id}' (${r.check_name}) using restored RUNTIME_ATTESTATION.key!`
        );
      }
      verified += 1;
    }
    return { checked: rows.length, verified, skipped: false };
  } finally {
    db.close();
  }
}

/**
 * v2.5 Fix (P1 Full DR Completeness): Strictly audit EVERY required active valid row in `runtime_artifacts`
 * against actual files on disk (existence + symlink/path containment + SHA-256 verification)!
 * Never silently skip a missing or tampered artifact file.
 */
function auditRequiredArtifactsAgainstDisk(sqliteMod, dbPathToInspect, rootDir) {
  const canonicalRoot = path.resolve(rootDir);
  const missingArtifacts = [];
  const corruptedArtifacts = [];
  const verifiedPaths = new Set();
  const requiredPaths = new Set();

  const db = new sqliteMod.DatabaseSync(dbPathToInspect, { readOnly: true });
  try {
    // V25-MED-01: Query ALL runtime_artifacts rows (never omit blank paths or malformed validation_result!)
    const rows = db
      .prepare(
        `SELECT id, run_id, output_relative_path, artifact_role, sha256, byte_size, validation_result
         FROM runtime_artifacts`
      )
      .all();

    for (const row of rows) {
      let vr = {};
      let malformedValidation = false;
      try {
        vr = row.validation_result ? JSON.parse(String(row.validation_result)) : {};
      } catch {
        malformedValidation = true;
      }
      // Skip only explicitly invalid or epoch-superseded artifacts; all active valid (or malformed) rows are REQUIRED!
      if (!malformedValidation && (vr.valid === false || Boolean(vr.superseded_by_epoch))) continue;

      const rawRel = String(row.output_relative_path || "").trim();
      if (!rawRel) {
        missingArtifacts.push({
          artifact_id: row.id,
          run_id: row.run_id,
          artifact_role: row.artifact_role || "primary_report",
          output_relative_path: "",
          expected_sha256: String(row.sha256 || ""),
          reason: "EMPTY_OUTPUT_RELATIVE_PATH",
        });
        continue;
      }
      if (malformedValidation) {
        corruptedArtifacts.push({
          artifact_id: row.id,
          run_id: row.run_id,
          artifact_role: row.artifact_role || "primary_report",
          output_relative_path: toPosixRel(rawRel),
          expected_sha256: String(row.sha256 || ""),
          reason: "MALFORMED_VALIDATION_RESULT",
        });
        continue;
      }
      const posixRel = toPosixRel(rawRel);
      requiredPaths.add(posixRel);

      if (!isSafeRelativeBusinessPath(posixRel)) {
        missingArtifacts.push({
          artifact_id: row.id,
          run_id: row.run_id,
          artifact_role: row.artifact_role || "primary_report",
          output_relative_path: posixRel,
          expected_sha256: String(row.sha256 || ""),
          reason: "UNSAFE_RELATIVE_PATH",
        });
        continue;
      }

      let candidateAbs = "";
      try {
        candidateAbs = resolveInsideRoot(canonicalRoot, posixRel);
      } catch (err) {
        missingArtifacts.push({
          artifact_id: row.id,
          run_id: row.run_id,
          artifact_role: row.artifact_role || "primary_report",
          output_relative_path: posixRel,
          expected_sha256: String(row.sha256 || ""),
          reason: `PATH_OR_SYMLINK_REJECTED: ${err?.message || err}`,
        });
        continue;
      }

      if (!fs.existsSync(candidateAbs)) {
        missingArtifacts.push({
          artifact_id: row.id,
          run_id: row.run_id,
          artifact_role: row.artifact_role || "primary_report",
          output_relative_path: posixRel,
          expected_sha256: String(row.sha256 || ""),
          reason: "MISSING_ON_DISK",
        });
        continue;
      }

      try {
        const lst = fs.lstatSync(candidateAbs);
        if (!lst.isFile() || lst.isSymbolicLink()) {
          missingArtifacts.push({
            artifact_id: row.id,
            run_id: row.run_id,
            artifact_role: row.artifact_role || "primary_report",
            output_relative_path: posixRel,
            expected_sha256: String(row.sha256 || ""),
            reason: "NOT_REGULAR_FILE",
          });
          continue;
        }
      } catch (err) {
        missingArtifacts.push({
          artifact_id: row.id,
          run_id: row.run_id,
          artifact_role: row.artifact_role || "primary_report",
          output_relative_path: posixRel,
          expected_sha256: String(row.sha256 || ""),
          reason: `STAT_ERROR: ${err?.message || err}`,
        });
        continue;
      }

      const actualSha = sha256File(candidateAbs);
      const expectedSha = String(row.sha256 || "").trim().toLowerCase();
      // V25-MED-01: Require valid 64-hex SHA-256 on every required active artifact (never skip blank SHA!)
      if (!/^[a-f0-9]{64}$/.test(expectedSha)) {
        corruptedArtifacts.push({
          artifact_id: row.id,
          run_id: row.run_id,
          artifact_role: row.artifact_role || "primary_report",
          output_relative_path: posixRel,
          expected_sha256: expectedSha,
          actual_sha256: actualSha,
          reason: "MISSING_OR_INVALID_EXPECTED_SHA256",
        });
        continue;
      }
      if (actualSha.toLowerCase() !== expectedSha) {
        corruptedArtifacts.push({
          artifact_id: row.id,
          run_id: row.run_id,
          artifact_role: row.artifact_role || "primary_report",
          output_relative_path: posixRel,
          expected_sha256: expectedSha,
          actual_sha256: actualSha,
          reason: "SHA256_MISMATCH",
        });
        continue;
      }

      verifiedPaths.add(posixRel);
    }
  } finally {
    db.close();
  }

  return {
    complete: missingArtifacts.length === 0 && corruptedArtifacts.length === 0,
    required_count: requiredPaths.size,
    verified_count: verifiedPaths.size,
    required_paths: Array.from(requiredPaths).sort(),
    missing_artifacts: missingArtifacts,
    corrupted_artifacts: corruptedArtifacts,
  };
}

/**
 * v2.6 Fix (P1 #5 — Full Backup/Restore Task Ledger Completeness):
 * Strictly audit that EVERY department & task_id referenced by `runtime_runs` has a valid
 * `company.config.json` mapping AND an intact `<dept.path>/YEU-CAU/agent_tasks.json` containing that `task_id`!
 * Never silently skip a missing task ledger in full DR backups or restores.
 */
function auditRequiredTaskLedgers(sqliteMod, dbPathToInspect, rootDir) {
  const canonicalRoot = path.resolve(rootDir);
  const missingLedgers = [];
  const requiredLedgerPaths = new Set();
  const verifiedLedgerPaths = new Set();

  const db = new sqliteMod.DatabaseSync(dbPathToInspect, { readOnly: true });
  let runRows = [];
  try {
    runRows = db
      .prepare(
        `SELECT DISTINCT department_id, task_id
         FROM runtime_runs
         WHERE department_id IS NOT NULL AND department_id != '' AND task_id IS NOT NULL AND task_id != ''`
      )
      .all();
  } finally {
    db.close();
  }

  if (runRows.length === 0) {
    return {
      complete: true,
      required_count: 0,
      verified_count: 0,
      required_paths: [],
      missing_ledgers: [],
    };
  }

  const cfgRel = "00-HE-THONG-THONG-TIN-CHUNG/01-DINH-HUONG-TAM-NHIN/company.config.json";
  requiredLedgerPaths.add(cfgRel);
  let cfgAbs = "";
  let cfg = null;
  try {
    cfgAbs = resolveInsideRoot(canonicalRoot, cfgRel);
    if (!fs.existsSync(cfgAbs)) {
      missingLedgers.push({
        ledger_path: cfgRel,
        department_id: "*",
        task_ids: runRows.map((r) => String(r.task_id)),
        reason: "MISSING_COMPANY_CONFIG",
      });
    } else {
      const lst = fs.lstatSync(cfgAbs);
      if (!lst.isFile() || lst.isSymbolicLink()) {
        missingLedgers.push({
          ledger_path: cfgRel,
          department_id: "*",
          task_ids: runRows.map((r) => String(r.task_id)),
          reason: "COMPANY_CONFIG_NOT_REGULAR_FILE",
        });
      } else {
        cfg = JSON.parse(fs.readFileSync(cfgAbs, "utf-8"));
        verifiedLedgerPaths.add(cfgRel);
      }
    }
  } catch (err) {
    missingLedgers.push({
      ledger_path: cfgRel,
      department_id: "*",
      task_ids: runRows.map((r) => String(r.task_id)),
      reason: `INVALID_COMPANY_CONFIG: ${err?.message || err}`,
    });
  }

  if (!cfg) {
    return {
      complete: false,
      required_count: requiredLedgerPaths.size,
      verified_count: verifiedLedgerPaths.size,
      required_paths: Array.from(requiredLedgerPaths).sort(),
      missing_ledgers: missingLedgers,
    };
  }

  const deptById = new Map();
  for (const d of Array.isArray(cfg?.departments_registry) ? cfg.departments_registry : []) {
    if (d?.id) deptById.set(String(d.id), d);
  }

  const tasksByDept = new Map();
  for (const r of runRows) {
    const depId = String(r.department_id || "").trim();
    const tid = String(r.task_id || "").trim();
    if (!depId || !tid) continue;
    if (!tasksByDept.has(depId)) tasksByDept.set(depId, new Set());
    tasksByDept.get(depId).add(tid);
  }

  for (const [depId, taskIdSet] of tasksByDept.entries()) {
    const dept = deptById.get(depId);
    const taskList = Array.from(taskIdSet).sort();
    if (!dept || !dept.path) {
      missingLedgers.push({
        ledger_path: `${depId}/YEU-CAU/agent_tasks.json`,
        department_id: depId,
        task_ids: taskList,
        reason: "DEPARTMENT_NOT_FOUND_IN_CONFIG",
      });
      continue;
    }

    const ledgerRel = toPosixRel(path.join(String(dept.path), "YEU-CAU", "agent_tasks.json"));
    requiredLedgerPaths.add(ledgerRel);

    if (!isSafeRelativeBusinessPath(ledgerRel)) {
      missingLedgers.push({
        ledger_path: ledgerRel,
        department_id: depId,
        task_ids: taskList,
        reason: "UNSAFE_TASK_LEDGER_PATH",
      });
      continue;
    }

    let ledgerAbs = "";
    try {
      ledgerAbs = resolveInsideRoot(canonicalRoot, ledgerRel);
    } catch (err) {
      missingLedgers.push({
        ledger_path: ledgerRel,
        department_id: depId,
        task_ids: taskList,
        reason: `PATH_OR_SYMLINK_REJECTED: ${err?.message || err}`,
      });
      continue;
    }

    if (!fs.existsSync(ledgerAbs)) {
      missingLedgers.push({
        ledger_path: ledgerRel,
        department_id: depId,
        task_ids: taskList,
        reason: "MISSING_TASK_LEDGER_ON_DISK",
      });
      continue;
    }

    try {
      const lst = fs.lstatSync(ledgerAbs);
      if (!lst.isFile() || lst.isSymbolicLink()) {
        missingLedgers.push({
          ledger_path: ledgerRel,
          department_id: depId,
          task_ids: taskList,
          reason: "TASK_LEDGER_NOT_REGULAR_FILE",
        });
        continue;
      }
      const parsed = JSON.parse(fs.readFileSync(ledgerAbs, "utf-8"));
      const tasksArr = Array.isArray(parsed?.tasks) ? parsed.tasks : null;
      if (!tasksArr) {
        missingLedgers.push({
          ledger_path: ledgerRel,
          department_id: depId,
          task_ids: taskList,
          reason: "MALFORMED_TASK_LEDGER_NO_TASKS_ARRAY",
        });
        continue;
      }
      const presentIds = new Set(tasksArr.map((t) => String(t?.task_id || "").trim()).filter(Boolean));
      const absentTaskIds = taskList.filter((tid) => !presentIds.has(tid));
      if (absentTaskIds.length > 0) {
        missingLedgers.push({
          ledger_path: ledgerRel,
          department_id: depId,
          task_ids: absentTaskIds,
          reason: "TASK_IDS_MISSING_IN_LEDGER",
        });
        continue;
      }
      verifiedLedgerPaths.add(ledgerRel);
    } catch (err) {
      missingLedgers.push({
        ledger_path: ledgerRel,
        department_id: depId,
        task_ids: taskList,
        reason: `CORRUPTED_TASK_LEDGER: ${err?.message || err}`,
      });
    }
  }

  return {
    complete: missingLedgers.length === 0,
    required_count: requiredLedgerPaths.size,
    verified_count: verifiedLedgerPaths.size,
    required_paths: Array.from(requiredLedgerPaths).sort(),
    missing_ledgers: missingLedgers,
  };
}

function collectBusinessFilesToBackup(sqliteMod, frozenDbPath, groupRoot) {
  const canonicalRoot = path.resolve(groupRoot);
  const collected = new Map(); // relPath -> category

  const tryAddFile = (absOrRelPath, category) => {
    if (!absOrRelPath) return;
    const candidateAbs = path.isAbsolute(absOrRelPath)
      ? path.resolve(absOrRelPath)
      : path.resolve(canonicalRoot, absOrRelPath);
    const rel = path.relative(canonicalRoot, candidateAbs);
    if (!rel || rel.startsWith("..") || path.isAbsolute(rel)) return;
    const posixRel = toPosixRel(rel);
    if (!isSafeRelativeBusinessPath(posixRel)) return;
    if (!fs.existsSync(candidateAbs)) return;
    // MED-03: Block symlinks/junctions so backup NEVER exfiltrates files outside groupRoot!
    try {
      assertNoSymlinkEscape(canonicalRoot, candidateAbs);
      const lst = fs.lstatSync(candidateAbs);
      if (!lst.isFile() || lst.isSymbolicLink()) return;
    } catch {
      return;
    }
    if (!collected.has(posixRel)) {
      collected.set(posixRel, category);
    }
  };

  // 1. All artifact files referenced by frozen runtime_artifacts (HIGH-07: never swallow SQL errors!)
  const db = new sqliteMod.DatabaseSync(frozenDbPath, { readOnly: true });
  try {
    const rows = db
      .prepare(
        "SELECT DISTINCT output_relative_path FROM runtime_artifacts WHERE output_relative_path IS NOT NULL AND output_relative_path != ''"
      )
      .all();
    for (const row of rows) {
      const rel = String(row.output_relative_path || "").trim();
      if (!rel) continue;
      tryAddFile(rel, "artifact");
    }
  } finally {
    db.close();
  }

  // 2. Corporate config, HR roster, error registry, work & 6-item compliance ledgers (HIGH-07 complete full DR!)
  const fixedLedgers = [
    ["00-HE-THONG-THONG-TIN-CHUNG/01-DINH-HUONG-TAM-NHIN/company.config.json", "corp_config"],
    ["00-HE-THONG-THONG-TIN-CHUNG/02-CHUNG-CAT-LOI/CORPORATE_ERRORS.md", "compliance_ledger"],
    ["00-HE-THONG-THONG-TIN-CHUNG/02-CHUNG-CAT-LOI/errors_registry.json", "compliance_ledger"],
    ["00-HE-THONG-THONG-TIN-CHUNG/06-KY-UC-VA-KINH-NGHIEM/TASK_EXECUTION_LOGS.jsonl", "compliance_ledger"],
    ["00-HE-THONG-THONG-TIN-CHUNG/06-KY-UC-VA-KINH-NGHIEM/CORPORATE_MEMORY.jsonl", "compliance_ledger"],
    ["00-HE-THONG-THONG-TIN-CHUNG/06-KY-UC-VA-KINH-NGHIEM/LESSONS_LEARNED.json", "compliance_ledger"],
    ["TỔNG GIÁM ĐỐC (CEO)/YEU-CAU/ceo_work_board.json", "work_ledger"],
    ["TỔNG GIÁM ĐỐC (CEO)/PHÒNG NHÂN SỰ/BAO-CAO/ACTION_ACTIVITY_LOG.json", "hr_ledger"],
    ["TỔNG GIÁM ĐỐC (CEO)/PHÒNG NHÂN SỰ/SAN-PHAM/HR_AGENT_ROSTER_MASTER.json", "hr_ledger"],
  ];
  for (const [rel, cat] of fixedLedgers) {
    tryAddFile(rel, cat);
  }

  // 3. Department manifests + agent_tasks.json + POST_TASK_LOGS.jsonl from company.config.json
  const deptRelPaths = new Set();
  const cfgPath = path.join(
    canonicalRoot,
    "00-HE-THONG-THONG-TIN-CHUNG",
    "01-DINH-HUONG-TAM-NHIN",
    "company.config.json"
  );
  if (fs.existsSync(cfgPath)) {
    try {
      const cfg = JSON.parse(fs.readFileSync(cfgPath, "utf-8"));
      for (const d of Array.isArray(cfg?.departments_registry) ? cfg.departments_registry : []) {
        if (d?.path) deptRelPaths.add(String(d.path));
      }
    } catch {}
  }

  // Fallback scan of top-level & CEO sub-departments
  const scanDirs = [canonicalRoot, path.join(canonicalRoot, "TỔNG GIÁM ĐỐC (CEO)")];
  for (const base of scanDirs) {
    if (!fs.existsSync(base)) continue;
    try {
      for (const entry of fs.readdirSync(base, { withFileTypes: true })) {
        if (!entry.isDirectory() || entry.isSymbolicLink()) continue;
        if (entry.name.startsWith(".") || entry.name === "node_modules") continue;
        const absSub = path.join(base, entry.name);
        const relSub = toPosixRel(path.relative(canonicalRoot, absSub));
        if (
          fs.existsSync(path.join(absSub, "department.manifest.json")) ||
          fs.existsSync(path.join(absSub, "YEU-CAU", "agent_tasks.json")) ||
          fs.existsSync(path.join(absSub, "BAO-CAO", "POST_TASK_LOGS.jsonl"))
        ) {
          deptRelPaths.add(relSub);
        }
      }
    } catch {}
  }

  for (const deptRel of deptRelPaths) {
    tryAddFile(path.join(deptRel, "department.manifest.json"), "hr_manifest");
    tryAddFile(path.join(deptRel, "YEU-CAU", "agent_tasks.json"), "work_ledger");
    tryAddFile(path.join(deptRel, "BAO-CAO", "POST_TASK_LOGS.jsonl"), "compliance_ledger");
  }

  return collected;
}

function isPidAlive(pid) {
  if (!Number.isFinite(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return err?.code === "EPERM";
  }
}

function assertTargetNotInActiveUse(sqliteMod, stateDir, dbPath) {
  const lockFile = path.join(stateDir, "RUNTIME_COORDINATOR.lock");
  if (fs.existsSync(lockFile)) {
    try {
      const info = JSON.parse(fs.readFileSync(lockFile, "utf-8"));
      if (isPidAlive(Number(info?.pid))) {
        throw new Error(
          `Target DB '${dbPath}' is actively owned by running Runtime Coordinator (PID ${info.pid}). Stop coordinator before restoring!`
        );
      }
    } catch (err) {
      if (String(err?.message || "").includes("actively owned")) throw err;
    }
  }

  // HIGH-06: Probe EXCLUSIVE SQLite lock BEFORE unlinking -wal/-shm to catch live Web Portal / other WAL handles!
  if (fs.existsSync(dbPath)) {
    let probeDb = null;
    try {
      probeDb = new sqliteMod.DatabaseSync(dbPath);
      probeDb.exec("PRAGMA busy_timeout = 250;");
      probeDb.exec("BEGIN EXCLUSIVE;");
      probeDb.exec("ROLLBACK;");
    } catch (err) {
      throw new Error(
        `Target DB '${dbPath}' is actively locked by another live process (e.g. Web Portal / SQLite reader/writer). Stop all processes holding the DB before restoring! (${err?.message || err})`
      );
    } finally {
      try {
        probeDb?.close();
      } catch {}
    }
  }
}

function ensureDirTracked(dirPath, newlyCreatedDirs) {
  const target = path.resolve(dirPath);
  if (fs.existsSync(target)) return;
  const missingChain = [];
  let cur = target;
  while (!fs.existsSync(cur)) {
    missingChain.push(cur);
    const parent = path.dirname(cur);
    if (parent === cur) break;
    cur = parent;
  }
  fs.mkdirSync(target, { recursive: true });
  for (const d of missingChain) {
    if (!newlyCreatedDirs.includes(d)) newlyCreatedDirs.push(d);
  }
}

const SIDE_FILES = [
  "RUNTIME_RECOVERY_CHECKPOINTS.json",
  "RUNTIME_EMERGENCY_LATCH.json",
  "RUNTIME_EMERGENCY_JOURNAL.jsonl",
  "RUNTIME_CLIENT_TOKENS.json",
  "RUNTIME_ATTESTATION.key",
  "SYSTEM_CONTROL_STATE.json",
];
const ALLOWED_MANIFEST_FILES = new Set(["runtime_v2.sqlite", ...SIDE_FILES]);

function main() {
  const mode = process.argv[2] || "backup";
  const allowOverwrite = process.argv.includes("--allow-overwrite");
  const explicitScopeRaw = argVal("--scope");
  const requestedScope = explicitScopeRaw ? explicitScopeRaw.toLowerCase() : "";
  const scope = requestedScope || "full";
  const failAfterRaw = argVal("--fail-after-files") || process.env.NEXTAI_DR_SIMULATE_SWAP_FAIL_AFTER || "";
  const failAfterFiles = failAfterRaw !== "" ? Number(failAfterRaw) : -1;

  const groupRoot = path.resolve(
    argVal("--root") || process.env.NEXTAI_GROUP_ROOT || path.resolve(process.cwd(), "..", "..")
  );
  const stateDir = path.join(groupRoot, "00-BAO-CAO-CHU-TICH");
  const dbPath = path.join(stateDir, "runtime_v2.sqlite");

  const sqliteMod = process.getBuiltinModule?.("node:sqlite");
  if (!sqliteMod?.DatabaseSync) {
    throw new Error("Node runtime lacks node:sqlite");
  }

  if (mode === "backup") {
    const defaultBackupsRoot = path.resolve(groupRoot, "00-BAO-CAO-CHU-TICH", "web-portal", "backups");
    const outDir = path.resolve(
      process.argv[3] && !process.argv[3].startsWith("--")
        ? process.argv[3]
        : path.join(defaultBackupsRoot, `runtime_snapshot_${new Date().toISOString().replace(/[:.]/g, "-")}`)
    );
    if (!fs.existsSync(dbPath)) {
      throw new Error(`Runtime SQLite database not found at '${dbPath}'`);
    }
    const lstatOrNull = (p) => {
      try {
        return fs.lstatSync(p);
      } catch (err) {
        if (err?.code === "ENOENT") return null;
        throw err;
      }
    };
    const pathsOverlap = (a, b) => {
      const na = path.resolve(a).toLowerCase();
      const nb = path.resolve(b).toLowerCase();
      return na === nb || na.startsWith(nb + path.sep) || nb.startsWith(na + path.sep);
    };
    // V26-R2-HIGH-02: Allow default `npm run runtime:backup` leaf snapshot dirs strictly inside
    // `<groupRoot>/00-BAO-CAO-CHU-TICH/web-portal/backups/<snapshotLeaf>` while protecting 100% of live
    // corporate trees AND ALL registered/discovered root-level & CEO-level department folders!
    const isSafeDefaultBackupLeaf =
      path.resolve(path.dirname(outDir)).toLowerCase() === defaultBackupsRoot.toLowerCase() &&
      path.basename(outDir) !== "" &&
      path.basename(outDir) !== "." &&
      path.basename(outDir) !== "..";

    const protectedDirs = new Set([
      path.resolve(groupRoot, "00-BAO-CAO-CHU-TICH"),
      path.resolve(groupRoot, "BUSINESS DATA"),
      path.resolve(groupRoot, "00-HE-THONG-THONG-TIN-CHUNG"),
      path.resolve(groupRoot, "00-TAI-NGUYEN-TAP-DOAN"),
      path.resolve(groupRoot, "TỔNG GIÁM ĐỐC (CEO)"),
      path.resolve(groupRoot, "Rule_for_Agents"),
      path.resolve(groupRoot, "BAN GIÁM SÁT & KIỂM SOÁT NỘI BỘ"),
    ]);
    // Dynamically protect EVERY department path registered in company.config.json (including root-level departments!)
    const cfgForGuard = path.join(groupRoot, "00-HE-THONG-THONG-TIN-CHUNG", "01-DINH-HUONG-TAM-NHIN", "company.config.json");
    if (fs.existsSync(cfgForGuard)) {
      try {
        const parsedCfg = JSON.parse(fs.readFileSync(cfgForGuard, "utf-8"));
        for (const d of Array.isArray(parsedCfg?.departments_registry) ? parsedCfg.departments_registry : []) {
          if (d?.path) protectedDirs.add(path.resolve(groupRoot, String(d.path)));
        }
      } catch {}
    }
    // Also protect any existing top-level directory under groupRoot containing department/corporate markers
    try {
      for (const ent of fs.readdirSync(groupRoot, { withFileTypes: true })) {
        if (!ent.isDirectory() || ent.isSymbolicLink() || ent.name.startsWith(".")) continue;
        const absTop = path.join(groupRoot, ent.name);
        if (
          fs.existsSync(path.join(absTop, "department.manifest.json")) ||
          fs.existsSync(path.join(absTop, "YEU-CAU")) ||
          fs.existsSync(path.join(absTop, "BAO-CAO")) ||
          fs.existsSync(path.join(absTop, "AGENTS.md"))
        ) {
          protectedDirs.add(path.resolve(absTop));
        }
      }
    } catch {}

    if (
      outDir.toLowerCase() === groupRoot.toLowerCase() ||
      groupRoot.toLowerCase().startsWith(outDir.toLowerCase() + path.sep) ||
      (!isSafeDefaultBackupLeaf && Array.from(protectedDirs).some((p) => pathsOverlap(outDir, p)))
    ) {
      throw new Error(
        `Refusing unsafe backup destination '${outDir}' (overlaps protected corporate or department directory under '${groupRoot}').`
      );
    }
    // V26-LOW-01 + V26-R2-LOW-01: Reject pre-existing symlink (including DANGLING symlink!) or regular file at outDir!
    const preOutLst = lstatOrNull(outDir);
    if (preOutLst && (preOutLst.isSymbolicLink() || !preOutLst.isDirectory())) {
      throw new Error(`Refusing backup destination '${outDir}': path exists and is a symlink or non-directory.`);
    }

    // v2.6 Fix (P1 #1 — Non-Destructive Isolated Staging):
    // Build & verify the ENTIRE backup inside a sibling temp staging directory FIRST.
    // On ANY failure, delete ONLY stagingOutDir — NEVER touch or wipe pre-existing outDir or operator notes!
    const parentDir = path.dirname(outDir);
    fs.mkdirSync(parentDir, { recursive: true });
    const stagingStamp = `${process.pid}-${Date.now()}-${crypto.randomBytes(3).toString("hex")}`;
    const stagingOutDir = path.join(parentDir, `.${path.basename(outDir)}.staging-${stagingStamp}`);
    const prevBackupSwapDir = path.join(parentDir, `.${path.basename(outDir)}.prev-${stagingStamp}`);
    fs.mkdirSync(stagingOutDir, { recursive: true });

    const cleanupStaging = () => {
      try {
        if (fs.existsSync(stagingOutDir)) fs.rmSync(stagingOutDir, { recursive: true, force: true });
      } catch {}
    };

    const failBackupClosed = (failPayload) => {
      cleanupStaging();
      console.error(JSON.stringify(failPayload, null, 2));
      process.exit(1);
    };

    let published = false;
    try {
      const stagedOutDb = path.join(stagingOutDir, "runtime_v2.sqlite");

      // 1. Capture atomic online snapshot FIRST via VACUUM INTO inside stagingOutDir!
      const liveDb = new sqliteMod.DatabaseSync(dbPath);
      try {
        liveDb.exec("PRAGMA busy_timeout = 5000;");
        const escaped = stagedOutDb.replace(/'/g, "''");
        liveDb.exec(`VACUUM INTO '${escaped}';`);
      } finally {
        liveDb.close();
      }

      // 2. Verify counts & integrity_check directly from the FROZEN staged snapshot file!
      const snapStats = inspectSnapshotDb(sqliteMod, stagedOutDb);

      const files = {
        "runtime_v2.sqlite": {
          bytes: fs.statSync(stagedOutDb).size,
          sha256: sha256File(stagedOutDb),
        },
      };

      for (const fname of SIDE_FILES) {
        const src = path.join(stateDir, fname);
        if (!fs.existsSync(src)) continue;
        assertNoSymlinkEscape(stateDir, src);
        const srcLst = fs.lstatSync(src);
        if (srcLst.isSymbolicLink() || !srcLst.isFile()) {
          throw new Error(`Refusing non-regular side file '${fname}' at '${src}'.`);
        }
        const dst = path.join(stagingOutDir, fname);
        fs.copyFileSync(src, dst);
        files[fname] = {
          bytes: fs.statSync(dst).size,
          sha256: sha256File(dst),
        };
      }

      // 2b. v2.6 Fix (P1 #5 — Attestation Key Completeness):
      // Verify MACHINE check receipts against staged RUNTIME_ATTESTATION.key BEFORE claiming backup is complete/restorable!
      let backupAttest = { checked: 0, verified: 0, skipped: false };
      try {
        backupAttest = verifyMachineReceiptsWithKey(
          sqliteMod,
          stagedOutDb,
          path.join(stagingOutDir, "RUNTIME_ATTESTATION.key"),
          snapStats.check_receipts_count
        );
      } catch (attestErr) {
        failBackupClosed({
          ok: false,
          complete: false,
          mode: "backup",
          scope: scope === "runtime-only" ? "runtime-only" : "full",
          error: "MISSING_OR_INVALID_ATTESTATION_KEY",
          missing_files: files["RUNTIME_ATTESTATION.key"] ? [] : ["RUNTIME_ATTESTATION.key"],
          message: `Backup FAILED: ${attestErr?.message || attestErr}`,
          check_receipts_count: snapStats.check_receipts_count,
        });
      }

      // 3. v2.4 Finding #6, v2.5 P1 & v2.6 P1 #5 Full DR Completeness:
      // Audit EVERY required active artifact AND EVERY required department task ledger in frozen SQLite!
      const businessFiles = {};
      let artifactAudit = {
        complete: true,
        required_count: 0,
        verified_count: 0,
        required_paths: [],
        missing_artifacts: [],
        corrupted_artifacts: [],
      };
      let taskLedgerAudit = {
        complete: true,
        required_count: 0,
        verified_count: 0,
        required_paths: [],
        missing_ledgers: [],
      };
      if (scope !== "runtime-only") {
        artifactAudit = auditRequiredArtifactsAgainstDisk(sqliteMod, stagedOutDb, groupRoot);
        if (!artifactAudit.complete) {
          failBackupClosed({
            ok: false,
            complete: false,
            mode: "backup",
            scope: "full",
            error: "INCOMPLETE_REQUIRED_ARTIFACTS",
            message: `Full backup FAILED: ${artifactAudit.missing_artifacts.length} missing artifact(s), ${artifactAudit.corrupted_artifacts.length} SHA-256 mismatch(es) (${artifactAudit.verified_count}/${artifactAudit.required_count} verified).`,
            required_artifacts_count: artifactAudit.required_count,
            verified_artifacts_count: artifactAudit.verified_count,
            missing_artifacts: artifactAudit.missing_artifacts,
            corrupted_artifacts: artifactAudit.corrupted_artifacts,
          });
        }

        taskLedgerAudit = auditRequiredTaskLedgers(sqliteMod, stagedOutDb, groupRoot);
        if (!taskLedgerAudit.complete) {
          failBackupClosed({
            ok: false,
            complete: false,
            mode: "backup",
            scope: "full",
            error: "INCOMPLETE_REQUIRED_TASK_LEDGERS",
            message: `Full backup FAILED: ${taskLedgerAudit.missing_ledgers.length} missing/invalid task ledger(s) (${taskLedgerAudit.verified_count}/${taskLedgerAudit.required_count} verified): ${taskLedgerAudit.missing_ledgers
              .map((m) => `${m.ledger_path} (${m.reason})`)
              .join("; ")}`,
            required_task_ledgers_count: taskLedgerAudit.required_count,
            verified_task_ledgers_count: taskLedgerAudit.verified_count,
            missing_task_ledgers: taskLedgerAudit.missing_ledgers,
          });
        }

        const collected = collectBusinessFilesToBackup(sqliteMod, stagedOutDb, groupRoot);
        const businessOutRoot = path.join(stagingOutDir, "business");
        for (const [relPath, category] of collected.entries()) {
          const srcAbs = resolveInsideRoot(groupRoot, relPath);
          const dstAbs = resolveInsideRoot(businessOutRoot, relPath);
          fs.mkdirSync(path.dirname(dstAbs), { recursive: true });
          fs.copyFileSync(srcAbs, dstAbs);
          businessFiles[relPath] = {
            bytes: fs.statSync(dstAbs).size,
            sha256: sha256File(dstAbs),
            category,
          };
        }

        // Double-check every required artifact & required task ledger made it into staging/business AND passes post-copy audit (anti-TOCTOU)!
        const missingArtInBundle = artifactAudit.required_paths.filter((p) => !businessFiles[p]);
        const postCopyArtAudit = auditRequiredArtifactsAgainstDisk(sqliteMod, stagedOutDb, businessOutRoot);
        if (missingArtInBundle.length > 0 || !postCopyArtAudit.complete) {
          failBackupClosed({
            ok: false,
            complete: false,
            mode: "backup",
            scope: "full",
            error: "POST_COPY_ARTIFACT_VERIFICATION_FAILED",
            message: `Full backup post-copy artifact verification FAILED (missingInBundle=${missingArtInBundle.join(",") || "none"}, missing=${postCopyArtAudit.missing_artifacts.length}, corrupted=${postCopyArtAudit.corrupted_artifacts.length})`,
            missing_artifacts: postCopyArtAudit.missing_artifacts,
            corrupted_artifacts: postCopyArtAudit.corrupted_artifacts,
          });
        }

        const missingLedgerInBundle = taskLedgerAudit.required_paths.filter((p) => !businessFiles[p]);
        const postCopyLedgerAudit = auditRequiredTaskLedgers(sqliteMod, stagedOutDb, businessOutRoot);
        if (missingLedgerInBundle.length > 0 || !postCopyLedgerAudit.complete) {
          failBackupClosed({
            ok: false,
            complete: false,
            mode: "backup",
            scope: "full",
            error: "POST_COPY_TASK_LEDGER_VERIFICATION_FAILED",
            message: `Full backup post-copy task ledger verification FAILED (missingInBundle=${missingLedgerInBundle.join(",") || "none"}, missing=${postCopyLedgerAudit.missing_ledgers.length})`,
            missing_task_ledgers: postCopyLedgerAudit.missing_ledgers,
          });
        }
      }

      const manifest = {
        format: scope === "runtime-only" ? "nextai-runtime-sqlite-bundle-v2" : "nextai-runtime-dr-bundle-v3",
        scope: scope === "runtime-only" ? "runtime-only" : "full",
        complete: scope === "runtime-only" ? true : artifactAudit.complete && taskLedgerAudit.complete,
        created_at: new Date().toISOString(),
        source_group_root: groupRoot,
        integrity: snapStats.integrity,
        runs_count: snapStats.runs_count,
        events_count: snapStats.events_count,
        artifacts_count: snapStats.artifacts_count,
        required_artifacts_count: artifactAudit.required_count,
        verified_artifacts_count: artifactAudit.verified_count,
        required_artifact_paths: artifactAudit.required_paths,
        required_task_ledgers_count: taskLedgerAudit.required_count,
        verified_task_ledgers_count: taskLedgerAudit.verified_count,
        required_task_ledger_paths: taskLedgerAudit.required_paths,
        check_receipts_count: snapStats.check_receipts_count,
        verified_machine_receipts: backupAttest.verified,
        attestation_key_present: Boolean(files["RUNTIME_ATTESTATION.key"]),
        attestation_key_sha256_prefix: files["RUNTIME_ATTESTATION.key"]
          ? files["RUNTIME_ATTESTATION.key"].sha256.slice(0, 8)
          : null,
        files,
        business_files: businessFiles,
      };
      fs.writeFileSync(path.join(stagingOutDir, "manifest.json"), JSON.stringify(manifest, null, 2), "utf-8");

      // 4. Atomic publish stagingOutDir -> outDir (ONLY after 100% of validations succeeded!)
      // V26-HIGH-05: Never destructively wipe a pre-existing non-empty directory without explicit `--allow-overwrite`!
      let movedOldAside = false;
      try {
        const pubOutLst = lstatOrNull(outDir);
        if (pubOutLst) {
          if (pubOutLst.isSymbolicLink() || !pubOutLst.isDirectory()) {
            throw new Error(`Refusing publish to '${outDir}': destination is a symlink or non-directory.`);
          }
          const existingEntries = fs.readdirSync(outDir);
          if (existingEntries.length > 0 && !allowOverwrite) {
            throw new Error(
              `Backup destination '${outDir}' already exists and is non-empty (${existingEntries.length} item(s)). Refusing to overwrite existing backup/notes without '--allow-overwrite'.`
            );
          }
          fs.renameSync(outDir, prevBackupSwapDir);
          movedOldAside = true;
        }
        fs.renameSync(stagingOutDir, outDir);
        published = true;
      } catch (pubErr) {
        if (movedOldAside && fs.existsSync(prevBackupSwapDir) && !fs.existsSync(outDir)) {
          try {
            fs.renameSync(prevBackupSwapDir, outDir);
          } catch {}
        }
        throw pubErr;
      } finally {
        if (published && movedOldAside && fs.existsSync(prevBackupSwapDir)) {
          try {
            fs.rmSync(prevBackupSwapDir, { recursive: true, force: true });
          } catch {}
        }
      }

      console.log(
        JSON.stringify(
          {
            ok: true,
            complete: manifest.complete,
            mode: "backup",
            format: manifest.format,
            scope: manifest.scope,
            out_dir: outDir,
            integrity: snapStats.integrity,
            runs_count: snapStats.runs_count,
            events_count: snapStats.events_count,
            artifacts_count: snapStats.artifacts_count,
            required_artifacts_count: artifactAudit.required_count,
            verified_artifacts_count: artifactAudit.verified_count,
            required_task_ledgers_count: taskLedgerAudit.required_count,
            verified_task_ledgers_count: taskLedgerAudit.verified_count,
            check_receipts_count: snapStats.check_receipts_count,
            verified_machine_receipts: backupAttest.verified,
            files: Object.keys(files),
            business_files: Object.keys(businessFiles),
          },
          null,
          2
        )
      );
      return;
    } finally {
      if (!published) {
        cleanupStaging();
      }
    }
  }

  if (mode === "restore") {
    const inDir = path.resolve(process.argv[3] || "");
    const manifestPath = path.join(inDir, "manifest.json");
    if (!fs.existsSync(manifestPath)) {
      throw new Error(`Missing manifest.json inside '${inDir}'`);
    }
    const manifest = JSON.parse(fs.readFileSync(manifestPath, "utf-8"));
    const manifestFiles = manifest.files || {};
    const manifestBusinessFiles = manifest.business_files || {};
    if (!manifestFiles["runtime_v2.sqlite"]) {
      throw new Error("Backup manifest missing 'runtime_v2.sqlite'");
    }

    // 1. Strict manifest allowlist + symlink defense + SHA-256 verify for ALL runtime & business files BEFORE touching target!
    const canonicalInDir = path.resolve(inDir);
    for (const [fname, meta] of Object.entries(manifestFiles)) {
      if (!ALLOWED_MANIFEST_FILES.has(fname) || fname.includes("/") || fname.includes("\\") || fname.includes("..")) {
        throw new Error(`Manifest contains disallowed or unsafe file entry '${fname}' (path traversal blocked).`);
      }
      const p = path.resolve(canonicalInDir, fname);
      if (path.dirname(p) !== canonicalInDir) {
        throw new Error(`Manifest entry '${fname}' escapes backup directory.`);
      }
      assertNoSymlinkEscape(canonicalInDir, p);
      if (!fs.existsSync(p)) {
        throw new Error(`Backup missing file '${fname}'`);
      }
      const actual = sha256File(p);
      if (actual !== meta.sha256) {
        throw new Error(`Checksum mismatch on '${fname}': expected ${meta.sha256}, got ${actual}`);
      }
    }

    const businessInRoot = path.join(canonicalInDir, "business");
    // V26-HIGH-05: Guard `<inDir>/business` itself against symlink/junction escape BEFORE reading ANY business file!
    if (fs.existsSync(businessInRoot)) {
      assertNoSymlinkEscape(canonicalInDir, businessInRoot);
      const bizLst = fs.lstatSync(businessInRoot);
      if (bizLst.isSymbolicLink() || !bizLst.isDirectory()) {
        throw new Error(`Backup 'business' entry is a symlink or non-directory (blocked).`);
      }
    }
    for (const [relPath, meta] of Object.entries(manifestBusinessFiles)) {
      const srcAbs = resolveInsideRoot(businessInRoot, relPath);
      // Verify target path is safe & free of symlink/junction escapes too!
      resolveInsideRoot(groupRoot, relPath);
      if (!fs.existsSync(srcAbs)) {
        throw new Error(`Backup missing business file '${relPath}'`);
      }
      const actual = sha256File(srcAbs);
      if (actual !== meta.sha256) {
        throw new Error(`Checksum mismatch on business file '${relPath}': expected ${meta.sha256}, got ${actual}`);
      }
    }

    // V26-MED-02: Honor explicit `--scope full` on restore — NEVER silently accept a `runtime-only` bundle!
    const isFullRestoreBundle =
      String(manifest.scope || "").toLowerCase() === "full" ||
      manifest.format === "nextai-runtime-dr-bundle-v3";
    if (requestedScope === "full" && !isFullRestoreBundle) {
      throw new Error(
        `Refusing restore with '--scope full': backup bundle '${inDir}' has scope '${manifest.scope || "unknown"}' (format '${manifest.format || "unknown"}'), not a complete full DR bundle.`
      );
    }

    // 2. Guard live target BEFORE staging/swapping (coordinator PID lock + SQLite EXCLUSIVE probe)!
    const targetExists = fs.existsSync(dbPath);
    if (targetExists) {
      assertTargetNotInActiveUse(sqliteMod, stateDir, dbPath);
      if (!allowOverwrite) {
        throw new Error(
          `Target DB '${dbPath}' already exists. Refusing to overwrite live database without '--allow-overwrite'.`
        );
      }
    }

    // 3. Stage restore in isolated temp directory and VERIFY integrity + counts + HMAC receipts BEFORE touching target!
    const stateDirPreExisted = fs.existsSync(stateDir);
    fs.mkdirSync(stateDir, { recursive: true });
    const stamp = `${process.pid}-${Date.now()}`;
    const stagingDir = path.join(stateDir, `.restore-staging-${stamp}`);
    const rollbackDir = path.join(stateDir, `.restore-rollback-${stamp}`);
    fs.mkdirSync(stagingDir, { recursive: true });

    const createdSwapTmps = [];
    let swapAttempted = false;
    let swapSucceeded = false;
    try {
      for (const fname of Object.keys(manifestFiles)) {
        fs.copyFileSync(path.join(inDir, fname), path.join(stagingDir, fname));
      }
      const stagedDbPath = path.join(stagingDir, "runtime_v2.sqlite");
      const stagedStats = inspectSnapshotDb(sqliteMod, stagedDbPath);
      if (stagedStats.runs_count !== Number(manifest.runs_count || 0)) {
        throw new Error(
          `Staged runs_count mismatch BEFORE swap: expected ${manifest.runs_count}, got ${stagedStats.runs_count}`
        );
      }
      if (manifest.events_count !== undefined && stagedStats.events_count !== Number(manifest.events_count)) {
        throw new Error(
          `Staged events_count mismatch BEFORE swap: expected ${manifest.events_count}, got ${stagedStats.events_count}`
        );
      }
      if (manifest.artifacts_count !== undefined && stagedStats.artifacts_count !== Number(manifest.artifacts_count)) {
        throw new Error(
          `Staged artifacts_count mismatch BEFORE swap: expected ${manifest.artifacts_count}, got ${stagedStats.artifacts_count}`
        );
      }
      if (
        manifest.check_receipts_count !== undefined &&
        stagedStats.check_receipts_count !== Number(manifest.check_receipts_count)
      ) {
        throw new Error(
          `Staged check_receipts_count mismatch BEFORE swap: expected ${manifest.check_receipts_count}, got ${stagedStats.check_receipts_count}`
        );
      }
      // Verify MACHINE receipts against staged RUNTIME_ATTESTATION.key BEFORE touching target!
      const stagedAttest = verifyMachineReceiptsWithKey(
        sqliteMod,
        stagedDbPath,
        path.join(stagingDir, "RUNTIME_ATTESTATION.key"),
        Number(manifest.check_receipts_count || 0)
      );

      // v2.5 Fix (P1 Full DR Completeness) + v2.6 Fix (P1 #5 Required Task Ledgers):
      // For full bundles, verify EVERY required active artifact AND EVERY required task ledger in SQLite
      // exists inside bundle's `business/` AND matches SHA-256 + manifest.business_files BEFORE touching target!
      if (isFullRestoreBundle) {
        const stagedArtAudit = auditRequiredArtifactsAgainstDisk(sqliteMod, stagedDbPath, businessInRoot);
        const omittedFromManifest = stagedArtAudit.required_paths.filter((rel) => !manifestBusinessFiles[rel]);
        if (!stagedArtAudit.complete || omittedFromManifest.length > 0) {
          const detailObj = {
            ok: false,
            complete: false,
            mode: "restore",
            stage: "pre_swap_validation",
            error: "INCOMPLETE_REQUIRED_ARTIFACTS",
            required_artifacts_count: stagedArtAudit.required_count,
            verified_artifacts_count: stagedArtAudit.verified_count,
            missing_artifacts: stagedArtAudit.missing_artifacts,
            corrupted_artifacts: stagedArtAudit.corrupted_artifacts,
            omitted_from_manifest: omittedFromManifest,
          };
          throw new Error(
            `Full restore aborted BEFORE swap — backup bundle missing/corrupted required artifacts (${stagedArtAudit.verified_count}/${stagedArtAudit.required_count} verified): ${JSON.stringify(detailObj)}`
          );
        }

        const stagedLedgerAudit = auditRequiredTaskLedgers(sqliteMod, stagedDbPath, businessInRoot);
        const omittedLedgersFromManifest = stagedLedgerAudit.required_paths.filter((rel) => !manifestBusinessFiles[rel]);
        if (!stagedLedgerAudit.complete || omittedLedgersFromManifest.length > 0) {
          const detailObj = {
            ok: false,
            complete: false,
            mode: "restore",
            stage: "pre_swap_validation",
            error: "INCOMPLETE_REQUIRED_TASK_LEDGERS",
            required_task_ledgers_count: stagedLedgerAudit.required_count,
            verified_task_ledgers_count: stagedLedgerAudit.verified_count,
            missing_task_ledgers: stagedLedgerAudit.missing_ledgers,
            omitted_from_manifest: omittedLedgersFromManifest,
          };
          throw new Error(
            `Full restore aborted BEFORE swap — backup bundle missing/corrupted required task ledger(s) (${stagedLedgerAudit.verified_count}/${stagedLedgerAudit.required_count} verified): ${JSON.stringify(detailObj)}`
          );
        }
      }

      // 4. Snapshot ALL pre-existing target files (runtime + business) into rollbackDir BEFORE swapping!
      const backedUpEntries = []; // { label, targetAbs, backupAbs }
      const preExistingSet = new Set();
      const candidateRuntimeFiles = ["runtime_v2.sqlite", "runtime_v2.sqlite-wal", "runtime_v2.sqlite-shm", ...SIDE_FILES];

      const ensureRollbackDir = () => {
        if (!fs.existsSync(rollbackDir)) fs.mkdirSync(rollbackDir, { recursive: true });
      };

      for (const fname of candidateRuntimeFiles) {
        const curAbs = path.join(stateDir, fname);
        if (fs.existsSync(curAbs)) {
          ensureRollbackDir();
          const bakAbs = path.join(rollbackDir, "runtime", fname);
          fs.mkdirSync(path.dirname(bakAbs), { recursive: true });
          fs.copyFileSync(curAbs, bakAbs);
          backedUpEntries.push({ label: fname, targetAbs: curAbs, backupAbs: bakAbs });
          preExistingSet.add(path.resolve(curAbs));
        }
      }
      for (const relPath of Object.keys(manifestBusinessFiles)) {
        const curAbs = resolveInsideRoot(groupRoot, relPath);
        if (fs.existsSync(curAbs)) {
          ensureRollbackDir();
          const bakAbs = resolveInsideRoot(path.join(rollbackDir, "business"), relPath);
          fs.mkdirSync(path.dirname(bakAbs), { recursive: true });
          fs.copyFileSync(curAbs, bakAbs);
          backedUpEntries.push({ label: relPath, targetAbs: curAbs, backupAbs: bakAbs });
          preExistingSet.add(path.resolve(curAbs));
        }
      }

      // 5. Perform swap tracking EVERY newly created file & directory for spotless rollback!
      const newlyCreatedTargets = [];
      const newlyCreatedDirs = [];
      let installedCount = 0;

      const installWithRollbackTracking = (srcAbs, targetAbs, chmodMode = null) => {
        const resolvedTarget = path.resolve(targetAbs);
        ensureDirTracked(path.dirname(resolvedTarget), newlyCreatedDirs);
        if (!preExistingSet.has(resolvedTarget) && !newlyCreatedTargets.includes(resolvedTarget)) {
          newlyCreatedTargets.push(resolvedTarget);
        }
        const swapTmp = `${resolvedTarget}.swap.${stamp}`;
        createdSwapTmps.push(swapTmp);
        fs.copyFileSync(srcAbs, swapTmp);
        fs.renameSync(swapTmp, resolvedTarget);
        if (chmodMode !== null) {
          try {
            fs.chmodSync(resolvedTarget, chmodMode);
          } catch {}
        }
        installedCount += 1;
        if (failAfterFiles >= 0 && installedCount >= failAfterFiles) {
          throw new Error(`Simulated swap failure after installing ${installedCount} file(s) (--fail-after-files=${failAfterFiles}).`);
        }
      };

      try {
        swapAttempted = true;
        for (const suffix of ["-wal", "-shm"]) {
          const side = dbPath + suffix;
          if (fs.existsSync(side)) fs.unlinkSync(side);
        }
        // Remove stale SIDE_FILES present on target that were NOT in the snapshot!
        const removedStaleSideFiles = [];
        for (const sideName of SIDE_FILES) {
          if (!manifestFiles[sideName]) {
            const targetSide = path.join(stateDir, sideName);
            if (fs.existsSync(targetSide)) {
              fs.unlinkSync(targetSide);
              removedStaleSideFiles.push(sideName);
            }
          }
        }

        // Install runtime files (SQLite + SIDE_FILES)
        for (const fname of Object.keys(manifestFiles)) {
          const stagedFile = path.join(stagingDir, fname);
          const targetFile = path.join(stateDir, fname);
          installWithRollbackTracking(stagedFile, targetFile, fname === "RUNTIME_ATTESTATION.key" ? 0o600 : null);
        }

        // Install business files (linked artifacts + corp config + HR + task/compliance ledgers)
        for (const relPath of Object.keys(manifestBusinessFiles)) {
          const srcAbs = resolveInsideRoot(businessInRoot, relPath);
          const dstAbs = resolveInsideRoot(groupRoot, relPath);
          installWithRollbackTracking(srcAbs, dstAbs);
        }

        // 6. HIGH-07: Post-swap verification of EVERY runtime file SHA-256 + EVERY business file SHA-256 + DB counts + HMAC!
        for (const [fname, meta] of Object.entries(manifestFiles)) {
          const targetFile = path.join(stateDir, fname);
          if (!fs.existsSync(targetFile)) {
            throw new Error(`Post-swap runtime file missing: '${fname}'`);
          }
          const actualSha = sha256File(targetFile);
          if (actualSha !== meta.sha256) {
            throw new Error(`Post-swap SHA-256 mismatch on runtime file '${fname}': expected ${meta.sha256}, got ${actualSha}`);
          }
        }
        const finalStats = inspectSnapshotDb(sqliteMod, dbPath);
        if (finalStats.runs_count !== Number(manifest.runs_count || 0)) {
          throw new Error(`Post-swap runs_count mismatch: expected ${manifest.runs_count}, got ${finalStats.runs_count}`);
        }
        if (manifest.events_count !== undefined && finalStats.events_count !== Number(manifest.events_count)) {
          throw new Error(`Post-swap events_count mismatch: expected ${manifest.events_count}, got ${finalStats.events_count}`);
        }
        if (manifest.artifacts_count !== undefined && finalStats.artifacts_count !== Number(manifest.artifacts_count)) {
          throw new Error(`Post-swap artifacts_count mismatch: expected ${manifest.artifacts_count}, got ${finalStats.artifacts_count}`);
        }
        if (
          manifest.check_receipts_count !== undefined &&
          finalStats.check_receipts_count !== Number(manifest.check_receipts_count)
        ) {
          throw new Error(
            `Post-swap check_receipts_count mismatch: expected ${manifest.check_receipts_count}, got ${finalStats.check_receipts_count}`
          );
        }
        for (const [relPath, meta] of Object.entries(manifestBusinessFiles)) {
          const dstAbs = resolveInsideRoot(groupRoot, relPath);
          if (!fs.existsSync(dstAbs)) {
            throw new Error(`Post-swap business file missing: '${relPath}'`);
          }
          const actualSha = sha256File(dstAbs);
          if (actualSha !== meta.sha256) {
            throw new Error(`Post-swap SHA-256 mismatch on '${relPath}': expected ${meta.sha256}, got ${actualSha}`);
          }
        }
        const postSwapAttest = verifyMachineReceiptsWithKey(
          sqliteMod,
          dbPath,
          path.join(stateDir, "RUNTIME_ATTESTATION.key"),
          Number(manifest.check_receipts_count || 0)
        );
        let postSwapArtAudit = { complete: true, required_count: 0, verified_count: 0, missing_artifacts: [], corrupted_artifacts: [] };
        let postSwapLedgerAudit = { complete: true, required_count: 0, verified_count: 0, missing_ledgers: [] };
        if (isFullRestoreBundle) {
          postSwapArtAudit = auditRequiredArtifactsAgainstDisk(sqliteMod, dbPath, groupRoot);
          if (!postSwapArtAudit.complete) {
            throw new Error(
              `Post-swap required artifact verification FAILED (${postSwapArtAudit.verified_count}/${postSwapArtAudit.required_count} verified): ${JSON.stringify({
                missing_artifacts: postSwapArtAudit.missing_artifacts,
                corrupted_artifacts: postSwapArtAudit.corrupted_artifacts,
              })}`
            );
          }
          postSwapLedgerAudit = auditRequiredTaskLedgers(sqliteMod, dbPath, groupRoot);
          if (!postSwapLedgerAudit.complete) {
            throw new Error(
              `Post-swap required task ledger verification FAILED (${postSwapLedgerAudit.verified_count}/${postSwapLedgerAudit.required_count} verified): ${JSON.stringify({
                missing_task_ledgers: postSwapLedgerAudit.missing_ledgers,
              })}`
            );
          }
        }

        swapSucceeded = true;
        console.log(
          JSON.stringify(
            {
              ok: true,
              complete: true,
              mode: "restore",
              format: manifest.format || "nextai-runtime-sqlite-bundle-v2",
              target_root: groupRoot,
              staged_verified: true,
              rollback_backup: backedUpEntries.length > 0 ? rollbackDir : null,
              removed_stale_side_files: removedStaleSideFiles,
              integrity: finalStats.integrity,
              restored_runs: finalStats.runs_count,
              restored_events: finalStats.events_count,
              restored_artifacts: finalStats.artifacts_count,
              verified_required_artifacts: postSwapArtAudit.verified_count,
              required_artifacts_count: postSwapArtAudit.required_count,
              verified_required_task_ledgers: postSwapLedgerAudit.verified_count,
              required_task_ledgers_count: postSwapLedgerAudit.required_count,
              restored_check_receipts: finalStats.check_receipts_count,
              verified_machine_receipts: postSwapAttest.verified,
              staged_verified_machine_receipts: stagedAttest.verified,
              files: Object.keys(manifestFiles),
              business_files: Object.keys(manifestBusinessFiles),
            },
            null,
            2
          )
        );
      } catch (swapErr) {
        // v2.4 Finding #6 (HIGH-07): Spotless rollback — clean .swap.* FIRST, delete newly created files,
        // restore pre-existing files, remove rollbackDir when clean (no secret leak!), and prune empty newly created dirs!
        const rollbackErrors = [];

        // A. Unlink any leftover .swap.* temp files FIRST so step D can prune empty newly created dirs!
        for (const tmpFile of createdSwapTmps) {
          try {
            if (fs.existsSync(tmpFile)) fs.unlinkSync(tmpFile);
          } catch {}
        }

        // B. Delete EVERY newly created target file that did NOT exist before restore!
        for (const createdAbs of newlyCreatedTargets) {
          try {
            if (fs.existsSync(createdAbs)) fs.unlinkSync(createdAbs);
          } catch (delErr) {
            rollbackErrors.push(`delete ${createdAbs}: ${delErr?.message || delErr}`);
          }
        }

        // C. Restore EVERY pre-existing target file from rollbackDir!
        for (const entry of backedUpEntries) {
          try {
            fs.mkdirSync(path.dirname(entry.targetAbs), { recursive: true });
            fs.copyFileSync(entry.backupAbs, entry.targetAbs);
          } catch (rbErr) {
            rollbackErrors.push(`restore ${entry.label}: ${rbErr?.message || rbErr}`);
          }
        }

        // D. Remove newly created empty directories deepest-first
        for (const dirAbs of [...newlyCreatedDirs].sort((a, b) => b.length - a.length)) {
          try {
            if (fs.existsSync(dirAbs) && fs.readdirSync(dirAbs).length === 0) {
              fs.rmdirSync(dirAbs);
            }
          } catch {}
        }

        if (rollbackErrors.length > 0) {
          throw new Error(
            `Swap failed (${swapErr?.message || swapErr}) AND ROLLBACK INCOMPLETE (manual recovery from '${rollbackDir}' required): ${rollbackErrors.join("; ")}`
          );
        }

        // E. Rollback succeeded 100% cleanly -> remove .restore-rollback-* so NO plaintext key/DB copy leaks!
        try {
          if (fs.existsSync(rollbackDir)) fs.rmSync(rollbackDir, { recursive: true, force: true });
        } catch {}

        throw new Error(
          `Swap failed (previous target rolled back cleanly; ${newlyCreatedTargets.length} newly added file(s) removed): ${swapErr?.message || swapErr}`
        );
      }
    } finally {
      for (const tmpFile of createdSwapTmps) {
        try {
          if (fs.existsSync(tmpFile)) fs.unlinkSync(tmpFile);
        } catch {}
      }
      try {
        fs.rmSync(stagingDir, { recursive: true, force: true });
      } catch {}
      // R2-LOW-02: If error happened during pre-swap backup copy BEFORE swap started, remove rollbackDir so plaintext key never leaks!
      if (!swapAttempted && fs.existsSync(rollbackDir)) {
        try {
          fs.rmSync(rollbackDir, { recursive: true, force: true });
        } catch {}
      }
      // HIGH-07: On failed clean-target restore, remove empty newly created stateDir so target is 100% spotless!
      if (!swapSucceeded && !stateDirPreExisted && fs.existsSync(stateDir)) {
        try {
          if (fs.readdirSync(stateDir).length === 0) {
            fs.rmdirSync(stateDir);
          }
        } catch {}
      }
    }
    return;
  }

  throw new Error(`Unknown mode '${mode}'. Use 'backup' or 'restore'.`);
}

try {
  main();
} catch (err) {
  console.error("[RUNTIME-BACKUP-RESTORE ERROR]", err?.message || err);
  process.exit(1);
}
