#!/usr/bin/env node
/**
 * NextAI Business Tasks Governance Migration (v2.3 Priority 2)
 * - Idempotently populates `task_revision`, `criteria_version`, `required_checks`,
 *   `required_artifact_roles`, and `execution_engine` on ALL existing tasks across all departments.
 * - Uses atomic file writes + lock file compatible with `event-projector.ts` & `work-service.ts`.
 *
 * Usage:
 *   node scripts/migrate-business-tasks.mjs [--root <groupRoot>] [--dry-run]
 */
import fs from "node:fs";
import path from "node:path";

function argVal(flag) {
  const idx = process.argv.indexOf(flag);
  return idx !== -1 && process.argv[idx + 1] ? process.argv[idx + 1] : "";
}

const dryRun = process.argv.includes("--dry-run");
const groupRoot = path.resolve(
  argVal("--root") || process.env.NEXTAI_GROUP_ROOT || path.resolve(process.cwd(), "..", "..")
);

function inferDefaultGovernance(deptId, title = "") {
  const isCode =
    deptId === "orch-san-pham-cong-nghe" &&
    /(^|[\s([\-_/])(code|api|app|backend|frontend|build|test|fix|bug|runtime|portal|kotlin|next\.?js|typescript|sql|migration|refactor|daemon|cli|apk|orchestrator|webhook)([\s)\]\-_/.:,]|$)|(\.(ts|tsx|mjs|js)\b)|(kiểm\s*thử|live-execution-state)/i.test(
      title
    );
  if (isCode) {
    return {
      isCode: true,
      task_revision: 1,
      criteria_version: 1,
      required_checks: ["typecheck_pass", "unit_tests_pass", "manual_review"],
      required_artifact_roles: ["primary_report", "verification_log"],
    };
  }
  return {
    isCode: false,
    task_revision: 1,
    criteria_version: 1,
    required_checks: ["manual_review"],
    required_artifact_roles: ["primary_report"],
  };
}

function writeJsonAtomic(filePath, data) {
  const tmp = `${filePath}.tmp.${process.pid}.${Date.now()}`;
  fs.writeFileSync(tmp, JSON.stringify(data, null, 2), "utf-8");
  fs.renameSync(tmp, filePath);
}

function withLock(targetPath, fn) {
  const lockPath = `${targetPath}.lock`;
  let acquired = false;
  for (let i = 0; i < 40; i++) {
    try {
      const fd = fs.openSync(lockPath, "wx");
      fs.writeSync(fd, `${process.pid}:${Date.now()}`);
      fs.closeSync(fd);
      acquired = true;
      break;
    } catch {
      const end = Date.now() + 30;
      while (Date.now() < end) {}
    }
  }
  try {
    return fn();
  } finally {
    if (acquired) {
      try { fs.unlinkSync(lockPath); } catch {}
    }
  }
}

function main() {
  const cfgPath = path.join(groupRoot, "00-HE-THONG-THONG-TIN-CHUNG", "01-DINH-HUONG-TAM-NHIN", "company.config.json");
  if (!fs.existsSync(cfgPath)) {
    throw new Error(`Missing company.config.json at '${cfgPath}'`);
  }
  const cfg = JSON.parse(fs.readFileSync(cfgPath, "utf-8"));
  const depts = Array.isArray(cfg.departments_registry) ? cfg.departments_registry : [];
  const hrRosterPath = path.join(
    groupRoot,
    "TỔNG GIÁM ĐỐC (CEO)",
    "PHÒNG NHÂN SỰ",
    "SAN-PHAM",
    "HR_AGENT_ROSTER_MASTER.json"
  );
  const hrAgents = fs.existsSync(hrRosterPath)
    ? JSON.parse(fs.readFileSync(hrRosterPath, "utf-8")).agents || []
    : [];
  const agentsByDept = new Map();
  for (const ag of hrAgents) {
    if (!ag?.department_id) continue;
    if (!agentsByDept.has(ag.department_id)) agentsByDept.set(ag.department_id, []);
    agentsByDept.get(ag.department_id).push(ag);
  }

  let totalTasks = 0;
  let updatedTasks = 0;
  let hrRepairedTasks = 0;
  let codeUpgradedTasks = 0;
  let withRevision = 0;
  let withCriteriaVersion = 0;
  let withChecks = 0;
  let withRoles = 0;
  const perDept = [];

  for (const d of depts) {
    if (!d?.path) continue;
    const tPath = path.join(groupRoot, d.path, "YEU-CAU", "agent_tasks.json");
    if (!fs.existsSync(tPath)) continue;

    const deptRoster = agentsByDept.get(d.id) || [];
    const leadAgent = deptRoster[0] || null;
    let deptUpdated = 0;
    let deptCount = 0;
    withLock(tPath, () => {
      const store = JSON.parse(fs.readFileSync(tPath, "utf-8"));
      const tasks = Array.isArray(store.tasks) ? store.tasks : [];
      deptCount = tasks.length;
      for (const t of tasks) {
        totalTasks++;
        const gov = inferDefaultGovernance(String(t.department_id || d.id), String(t.title || ""));
        let changed = false;

        // MED-01: Verify BOTH employee_code AND agent_id match an active agent in THIS department's HR roster!
        if (deptRoster.length > 0) {
          const curEmp = String(t.employee_code || "").trim();
          const curAg = String(t.agent_id || "").trim();
          const exactMatch = deptRoster.find((a) => a.employee_code === curEmp && a.id === curAg);
          if (!exactMatch) {
            const byId = curAg ? deptRoster.find((a) => a.id === curAg) : null;
            const byCode = curEmp ? deptRoster.find((a) => a.employee_code === curEmp) : null;
            const target = byId || byCode || leadAgent;
            if (target) {
              t.agent_id = target.id;
              t.employee_code = target.employee_code;
              if (target.display_name) {
                t.agent_display_name = target.display_name;
              }
              hrRepairedTasks++;
              changed = true;
            }
          } else if (exactMatch.display_name && t.agent_display_name !== exactMatch.display_name) {
            t.agent_display_name = exactMatch.display_name;
            hrRepairedTasks++;
            changed = true;
          }
        }

        if (!Number.isFinite(Number(t.task_revision)) || Number(t.task_revision) < 1) {
          t.task_revision = gov.task_revision;
          changed = true;
        }
        if (!Number.isFinite(Number(t.criteria_version)) || Number(t.criteria_version) < 1) {
          t.criteria_version = gov.criteria_version;
          changed = true;
        }
        if (!Array.isArray(t.required_checks) || t.required_checks.length === 0) {
          t.required_checks = gov.required_checks;
          changed = true;
        } else if (
          gov.isCode &&
          t.required_checks.length === 1 &&
          t.required_checks[0] === "manual_review"
        ) {
          t.required_checks = gov.required_checks;
          t.required_artifact_roles = gov.required_artifact_roles;
          codeUpgradedTasks++;
          changed = true;
        }
        if (!Array.isArray(t.required_artifact_roles) || t.required_artifact_roles.length === 0) {
          t.required_artifact_roles = gov.required_artifact_roles;
          changed = true;
        }
        if (!t.execution_engine) {
          t.execution_engine = "managed_v2";
          changed = true;
        }
        if (changed) {
          deptUpdated++;
          updatedTasks++;
        }
        if (Number(t.task_revision) >= 1) withRevision++;
        if (Number(t.criteria_version) >= 1) withCriteriaVersion++;
        if (Array.isArray(t.required_checks) && t.required_checks.length > 0) withChecks++;
        if (Array.isArray(t.required_artifact_roles) && t.required_artifact_roles.length > 0) withRoles++;
      }
      if (deptUpdated > 0 && !dryRun) {
        store.schema_version = "1.2.0";
        writeJsonAtomic(tPath, store);
      }
    });

    perDept.push({ department_id: d.id, tasks: deptCount, updated: deptUpdated });
  }

  console.log(
    JSON.stringify(
      {
        ok: true,
        dry_run: dryRun,
        group_root: groupRoot,
        depts: perDept.length,
        total_tasks: totalTasks,
        updated_tasks: updatedTasks,
        hr_repaired_tasks: hrRepairedTasks,
        code_upgraded_tasks: codeUpgradedTasks,
        coverage: {
          withRevision,
          withCriteriaVersion,
          withChecks,
          withRoles,
        },
        per_department: perDept,
      },
      null,
      2
    )
  );
}

try {
  main();
} catch (err) {
  console.error("[MIGRATE-TASKS ERROR]", err?.message || err);
  process.exit(1);
}
