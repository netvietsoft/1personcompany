#!/usr/bin/env node
/**
 * NextAI SQLite Runtime State + Checkpoints + Emergency Latch Backup & Restore Tool v2 (v2.3 Priority 4)
 * - Backup: runs online `VACUUM INTO` FIRST, closes live DB, THEN opens the FROZEN snapshot DB read-only
 *   to verify `PRAGMA integrity_check === "ok"` and record EXACT `runs_count`, `events_count`, `artifacts_count`!
 * - Restore:
 *   1. Verifies EVERY file's SHA-256 against manifest.json BEFORE touching target.
 *   2. Stages restore in an isolated temporary directory and verifies `PRAGMA integrity_check === "ok"`
 *      and exact table counts ON THE STAGED SNAPSHOT BEFORE modifying target!
 *   3. Protects existing live target: refuses overwrite unless `--allow-overwrite` is explicitly passed,
 *      refuses if an active coordinator lock holds the target DB, creates a timestamped `.rollback-*` backup
 *      of existing target files before atomic swap, and AUTOMATICALLY ROLLS BACK on any swap error!
 *
 * Usage:
 *   node scripts/runtime-backup-restore.mjs backup [output-dir] [--root <groupRoot>]
 *   node scripts/runtime-backup-restore.mjs restore <backup-dir> [--root <targetGroupRoot>] [--allow-overwrite]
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
    return { integrity: integrityVal, runs_count: runs, events_count: events, artifacts_count: artifacts };
  } finally {
    db.close();
  }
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

const SIDE_FILES = [
  "RUNTIME_RECOVERY_CHECKPOINTS.json",
  "RUNTIME_EMERGENCY_LATCH.json",
  "RUNTIME_EMERGENCY_JOURNAL.jsonl",
  "RUNTIME_CLIENT_TOKENS.json",
  "RUNTIME_ATTESTATION.key",
];
const ALLOWED_MANIFEST_FILES = new Set(["runtime_v2.sqlite", ...SIDE_FILES]);

function main() {
  const mode = process.argv[2] || "backup";
  const allowOverwrite = process.argv.includes("--allow-overwrite");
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
    const outDir = path.resolve(
      process.argv[3] && !process.argv[3].startsWith("--")
        ? process.argv[3]
        : path.join(process.cwd(), "backups", `runtime_snapshot_${new Date().toISOString().replace(/[:.]/g, "-")}`)
    );
    if (!fs.existsSync(dbPath)) {
      throw new Error(`Runtime SQLite database not found at '${dbPath}'`);
    }
    fs.mkdirSync(outDir, { recursive: true });
    const outDb = path.join(outDir, "runtime_v2.sqlite");
    if (fs.existsSync(outDb)) fs.unlinkSync(outDb);

    // 1. Capture atomic online snapshot FIRST via VACUUM INTO!
    const liveDb = new sqliteMod.DatabaseSync(dbPath);
    try {
      liveDb.exec("PRAGMA busy_timeout = 5000;");
      const escaped = outDb.replace(/'/g, "''");
      liveDb.exec(`VACUUM INTO '${escaped}';`);
    } finally {
      liveDb.close();
    }

    // 2. Priority 4: Read counts & integrity_check directly from the FROZEN snapshot file (NEVER pre-snapshot live DB)!
    const snapStats = inspectSnapshotDb(sqliteMod, outDb);

    const files = {
      "runtime_v2.sqlite": {
        bytes: fs.statSync(outDb).size,
        sha256: sha256File(outDb),
      },
    };

    for (const fname of SIDE_FILES) {
      const src = path.join(stateDir, fname);
      if (!fs.existsSync(src)) continue;
      const dst = path.join(outDir, fname);
      fs.copyFileSync(src, dst);
      files[fname] = {
        bytes: fs.statSync(dst).size,
        sha256: sha256File(dst),
      };
    }

    const manifest = {
      format: "nextai-runtime-sqlite-bundle-v2",
      created_at: new Date().toISOString(),
      source_group_root: groupRoot,
      integrity: snapStats.integrity,
      runs_count: snapStats.runs_count,
      events_count: snapStats.events_count,
      artifacts_count: snapStats.artifacts_count,
      files,
    };
    fs.writeFileSync(path.join(outDir, "manifest.json"), JSON.stringify(manifest, null, 2), "utf-8");
    console.log(
      JSON.stringify(
        {
          ok: true,
          mode: "backup",
          format: manifest.format,
          out_dir: outDir,
          integrity: snapStats.integrity,
          runs_count: snapStats.runs_count,
          events_count: snapStats.events_count,
          artifacts_count: snapStats.artifacts_count,
          files: Object.keys(files),
        },
        null,
        2
      )
    );
    return;
  }

  if (mode === "restore") {
    const inDir = path.resolve(process.argv[3] || "");
    const manifestPath = path.join(inDir, "manifest.json");
    if (!fs.existsSync(manifestPath)) {
      throw new Error(`Missing manifest.json inside '${inDir}'`);
    }
    const manifest = JSON.parse(fs.readFileSync(manifestPath, "utf-8"));
    const manifestFiles = manifest.files || {};
    if (!manifestFiles["runtime_v2.sqlite"]) {
      throw new Error("Backup manifest missing 'runtime_v2.sqlite'");
    }

    // 1. HIGH-06: Strict manifest filename allowlist (block path traversal!) + SHA-256 verify BEFORE touching anything!
    const canonicalInDir = path.resolve(inDir);
    for (const [fname, meta] of Object.entries(manifestFiles)) {
      if (!ALLOWED_MANIFEST_FILES.has(fname) || fname.includes("/") || fname.includes("\\") || fname.includes("..")) {
        throw new Error(`Manifest contains disallowed or unsafe file entry '${fname}' (path traversal blocked).`);
      }
      const p = path.resolve(canonicalInDir, fname);
      if (path.dirname(p) !== canonicalInDir) {
        throw new Error(`Manifest entry '${fname}' escapes backup directory.`);
      }
      if (!fs.existsSync(p)) {
        throw new Error(`Backup missing file '${fname}'`);
      }
      const actual = sha256File(p);
      if (actual !== meta.sha256) {
        throw new Error(`Checksum mismatch on '${fname}': expected ${meta.sha256}, got ${actual}`);
      }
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

    // 3. Stage restore in isolated temp directory and VERIFY integrity + exact counts BEFORE touching target!
    fs.mkdirSync(stateDir, { recursive: true });
    const stamp = `${process.pid}-${Date.now()}`;
    const stagingDir = path.join(stateDir, `.restore-staging-${stamp}`);
    const rollbackDir = path.join(stateDir, `.restore-rollback-${stamp}`);
    fs.mkdirSync(stagingDir, { recursive: true });

    const createdSwapTmps = [];
    try {
      for (const fname of Object.keys(manifestFiles)) {
        fs.copyFileSync(path.join(inDir, fname), path.join(stagingDir, fname));
      }
      const stagedStats = inspectSnapshotDb(sqliteMod, path.join(stagingDir, "runtime_v2.sqlite"));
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

      // 4. Backup existing target files (including side files that may be removed!) into rollbackDir BEFORE swapping!
      const backedUpFiles = [];
      const hadExistingTargetFiles =
        targetExists || SIDE_FILES.some((f) => fs.existsSync(path.join(stateDir, f)));
      if (hadExistingTargetFiles) {
        fs.mkdirSync(rollbackDir, { recursive: true });
        for (const fname of ["runtime_v2.sqlite", "runtime_v2.sqlite-wal", "runtime_v2.sqlite-shm", ...SIDE_FILES]) {
          const cur = path.join(stateDir, fname);
          if (fs.existsSync(cur)) {
            fs.copyFileSync(cur, path.join(rollbackDir, fname));
            backedUpFiles.push(fname);
          }
        }
      }

      // 5. Perform swap with automatic rollback & absent SIDE_FILES cleanup!
      try {
        for (const suffix of ["-wal", "-shm"]) {
          const side = dbPath + suffix;
          if (fs.existsSync(side)) fs.unlinkSync(side);
        }
        // HIGH-06: Remove stale SIDE_FILES present on target that were NOT in the snapshot!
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
        for (const fname of Object.keys(manifestFiles)) {
          const stagedFile = path.join(stagingDir, fname);
          const targetFile = path.join(stateDir, fname);
          const swapTmp = `${targetFile}.swap.${stamp}`;
          createdSwapTmps.push(swapTmp);
          fs.copyFileSync(stagedFile, swapTmp);
          fs.renameSync(swapTmp, targetFile);
          if (fname === "RUNTIME_ATTESTATION.key") {
            try {
              fs.chmodSync(targetFile, 0o600);
            } catch {}
          }
        }
        // HIGH-06: Verify ALL 3 counts (runs, events, artifacts) post-swap!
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
        console.log(
          JSON.stringify(
            {
              ok: true,
              mode: "restore",
              target_root: groupRoot,
              staged_verified: true,
              rollback_backup: backedUpFiles.length > 0 ? rollbackDir : null,
              removed_stale_side_files: removedStaleSideFiles,
              integrity: finalStats.integrity,
              restored_runs: finalStats.runs_count,
              restored_events: finalStats.events_count,
              restored_artifacts: finalStats.artifacts_count,
              files: Object.keys(manifestFiles),
            },
            null,
            2
          )
        );
      } catch (swapErr) {
        // Automatic rollback of previous target state — NEVER swallow rollback failures!
        const rollbackErrors = [];
        if (backedUpFiles.length > 0 && fs.existsSync(rollbackDir)) {
          for (const fname of backedUpFiles) {
            try {
              fs.copyFileSync(path.join(rollbackDir, fname), path.join(stateDir, fname));
            } catch (rbErr) {
              rollbackErrors.push(`${fname}: ${rbErr?.message || rbErr}`);
            }
          }
        }
        if (rollbackErrors.length > 0) {
          throw new Error(
            `Swap failed (${swapErr?.message || swapErr}) AND ROLLBACK INCOMPLETE (manual recovery from '${rollbackDir}' required): ${rollbackErrors.join("; ")}`
          );
        }
        throw new Error(`Swap failed (previous target rolled back cleanly): ${swapErr?.message || swapErr}`);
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
