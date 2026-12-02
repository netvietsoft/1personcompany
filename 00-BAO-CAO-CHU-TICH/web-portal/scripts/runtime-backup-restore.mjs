#!/usr/bin/env node
/**
 * NextAI SQLite Runtime State + Checkpoints + Emergency Latch Backup & Restore Tool (F-11)
 * - Uses SQLite online `VACUUM INTO` for atomic, WAL-safe snapshot even while Coordinator/Portal are running!
 * - Bundles runtime_v2.sqlite + RUNTIME_RECOVERY_CHECKPOINTS.json + RUNTIME_EMERGENCY_LATCH.json + RUNTIME_EMERGENCY_JOURNAL.jsonl
 *   with a SHA-256 verified manifest.json.
 *
 * Usage:
 *   node scripts/runtime-backup-restore.mjs backup [output-dir] [--root <groupRoot>]
 *   node scripts/runtime-backup-restore.mjs restore <backup-dir> [--root <targetGroupRoot>]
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

const SIDE_FILES = [
  "RUNTIME_RECOVERY_CHECKPOINTS.json",
  "RUNTIME_EMERGENCY_LATCH.json",
  "RUNTIME_EMERGENCY_JOURNAL.jsonl",
  "RUNTIME_CLIENT_TOKENS.json",
];

function main() {
  const mode = process.argv[2] || "backup";
  const groupRoot = path.resolve(
    argVal("--root") || process.env.NEXTAI_GROUP_ROOT || path.resolve(process.cwd(), "..", "..")
  );
  const stateDir = path.join(groupRoot, "00-BAO-CAO-CHU-TICH");
  const dbPath = path.join(stateDir, "runtime_v2.sqlite");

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

    const sqliteMod = process.getBuiltinModule?.("node:sqlite");
    if (!sqliteMod?.DatabaseSync) {
      throw new Error("Node runtime lacks node:sqlite");
    }
    const db = new sqliteMod.DatabaseSync(dbPath);
    let runsCount = 0;
    try {
      db.exec("PRAGMA busy_timeout = 5000;");
      const row = db.prepare("SELECT COUNT(*) AS cnt FROM runtime_runs").get();
      runsCount = Number(row?.cnt || 0);
      const escaped = outDb.replace(/'/g, "''");
      db.exec(`VACUUM INTO '${escaped}';`);
    } finally {
      db.close();
    }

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
      format: "nextai-runtime-sqlite-bundle-v1",
      created_at: new Date().toISOString(),
      source_group_root: groupRoot,
      runs_count: runsCount,
      files,
    };
    fs.writeFileSync(path.join(outDir, "manifest.json"), JSON.stringify(manifest, null, 2), "utf-8");
    console.log(JSON.stringify({ ok: true, mode: "backup", out_dir: outDir, runs_count: runsCount, files: Object.keys(files) }, null, 2));
    return;
  }

  if (mode === "restore") {
    const inDir = path.resolve(process.argv[3] || "");
    const manifestPath = path.join(inDir, "manifest.json");
    if (!fs.existsSync(manifestPath)) {
      throw new Error(`Missing manifest.json inside '${inDir}'`);
    }
    const manifest = JSON.parse(fs.readFileSync(manifestPath, "utf-8"));
    // Verify EVERY file's SHA-256 BEFORE touching target directory (fail-closed!)
    for (const [fname, meta] of Object.entries(manifest.files || {})) {
      const p = path.join(inDir, fname);
      if (!fs.existsSync(p)) {
        throw new Error(`Backup missing file '${fname}'`);
      }
      const actual = sha256File(p);
      if (actual !== meta.sha256) {
        throw new Error(`Checksum mismatch on '${fname}': expected ${meta.sha256}, got ${actual}`);
      }
    }

    fs.mkdirSync(stateDir, { recursive: true });
    // Remove stale WAL/SHM sidecars if restoring fresh SQLite file
    for (const suffix of ["-wal", "-shm"]) {
      const side = dbPath + suffix;
      if (fs.existsSync(side)) fs.unlinkSync(side);
    }

    for (const fname of Object.keys(manifest.files || {})) {
      fs.copyFileSync(path.join(inDir, fname), path.join(stateDir, fname));
    }

    // Verify restored SQLite opens cleanly and matches runs_count!
    const sqliteMod = process.getBuiltinModule?.("node:sqlite");
    const checkDb = new sqliteMod.DatabaseSync(dbPath);
    let restoredRuns = 0;
    try {
      const row = checkDb.prepare("SELECT COUNT(*) AS cnt FROM runtime_runs").get();
      restoredRuns = Number(row?.cnt || 0);
    } finally {
      checkDb.close();
    }
    if (restoredRuns !== Number(manifest.runs_count || 0)) {
      throw new Error(`Restored runs_count mismatch: expected ${manifest.runs_count}, got ${restoredRuns}`);
    }

    console.log(
      JSON.stringify(
        {
          ok: true,
          mode: "restore",
          target_root: groupRoot,
          restored_runs: restoredRuns,
          files: Object.keys(manifest.files || {}),
        },
        null,
        2
      )
    );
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
