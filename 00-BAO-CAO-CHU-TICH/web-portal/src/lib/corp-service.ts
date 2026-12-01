import fs from "fs";
import path from "path";
import { execFile } from "child_process";
import { promisify } from "util";
import { getPool, probeMySql } from "./db";
import type { ActivityLogEntry, AgentRecord, AiProviderInfo, HrRequisition, RequisitionType, WorkStatus } from "./types";

const execFileAsync = promisify(execFile);

export function getGroupRoot(): string {
  if (process.env.NEXTAI_GROUP_ROOT && fs.existsSync(process.env.NEXTAI_GROUP_ROOT)) {
    return path.resolve(process.env.NEXTAI_GROUP_ROOT);
  }
  return path.resolve(process.cwd(), "..", "..");
}

function nowStr(): string {
  const d = new Date();
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
}

export function readJsonSafe<T>(filePath: string, fallback: T): T {
  try {
    if (!fs.existsSync(filePath)) return fallback;
    return JSON.parse(fs.readFileSync(filePath, "utf-8")) as T;
  } catch {
    return fallback;
  }
}

export function writeJsonSafe(filePath: string, payload: unknown): void {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  const tmpPath = `${filePath}.${process.pid}.${Date.now()}.${Math.random().toString(36).slice(2, 7)}.tmp`;
  fs.writeFileSync(tmpPath, JSON.stringify(payload, null, 2), "utf-8");
  fs.renameSync(tmpPath, filePath);
}

export function getRuntimeMode(): "LIVE" | "DEMO" {
  const envMode = (process.env.NEXTAI_ENV_MODE || "").trim().toUpperCase();
  if (envMode === "LIVE" || envMode === "DEMO") return envMode;
  const cfg = getCompanyConfig();
  return String(cfg.runtime_mode || "DEMO").toUpperCase() === "LIVE" ? "LIVE" : "DEMO";
}

export interface SystemControlState {
  emergency_stop: boolean;
  reason: string;
  updated_by: string;
  updated_at: string;
}

export function getSystemControlState(): SystemControlState {
  const p = path.join(getGroupRoot(), "00-BAO-CAO-CHU-TICH", "SYSTEM_CONTROL_STATE.json");
  return readJsonSafe<SystemControlState>(p, {
    emergency_stop: false,
    reason: "",
    updated_by: "Hệ thống",
    updated_at: "",
  });
}

export function setEmergencyStop(active: boolean, reason = "", actor = "Chủ tịch Tony Phạm"): SystemControlState {
  const p = path.join(getGroupRoot(), "00-BAO-CAO-CHU-TICH", "SYSTEM_CONTROL_STATE.json");
  const next: SystemControlState = {
    emergency_stop: Boolean(active),
    reason: reason.trim() || (active ? "Chủ tịch kích hoạt Dừng khẩn toàn hệ thống." : "Chủ tịch mở hoạt động lại."),
    updated_by: actor,
    updated_at: nowStr(),
  };
  writeJsonSafe(p, next);
  return next;
}

export function checkChairmanPin(reqHeaders: Headers): { ok: boolean; error?: string } {
  const requiredPin = (process.env.CHAIRMAN_ACCESS_PIN || "").trim();
  const cfIp = (reqHeaders.get("cf-connecting-ip") || "").trim();
  const fwdFor = (reqHeaders.get("x-forwarded-for") || "").trim();
  const firstFwd = fwdFor.split(",")[0].trim();
  const isFwdLoopback =
    !firstFwd || firstFwd === "127.0.0.1" || firstFwd === "::1" || firstFwd === "::ffff:127.0.0.1";
  const host = (reqHeaders.get("host") || "").toLowerCase();
  const isLocalHost =
    host === "" ||
    host.startsWith("127.0.0.1") ||
    host.startsWith("localhost") ||
    host.startsWith("[::1]");
  const isRemoteRequest = Boolean(cfIp || !isFwdLoopback || !isLocalHost);

  if (!requiredPin) {
    if (isRemoteRequest) {
      return {
        ok: false,
        error:
          "BẢO MẬT BẮT BUỘC: Chặn thao tác ghi từ xa (Tunnel/Remote) khi chưa đặt CHAIRMAN_ACCESS_PIN trong .env.local.",
      };
    }
    return { ok: true };
  }
  const provided = (reqHeaders.get("x-chairman-pin") || "").trim();
  if (provided === requiredPin) return { ok: true };
  return { ok: false, error: "Yêu cầu mã PIN Chủ tịch (CHAIRMAN_ACCESS_PIN) hợp lệ để thực hiện thao tác này." };
}

export function getCompanyConfig() {
  const root = getGroupRoot();
  return readJsonSafe<Record<string, any>>(
    path.join(root, "00-HE-THONG-THONG-TIN-CHUNG", "01-DINH-HUONG-TAM-NHIN", "company.config.json"),
    { company_name: "NextAI", departments_registry: [] }
  );
}

export function getLiveEscalations(): any[] {
  const root = getGroupRoot();
  const escPath = path.join(root, "00-BAO-CAO-CHU-TICH", "ESCALATIONS_CHU_TICH.json");
  const list = readJsonSafe<any[]>(escPath, []);
  return Array.isArray(list) ? list : [];
}

export function resolveChairmanEscalationDirect(
  escalationId: string,
  decision: "APPROVED" | "REJECTED",
  note = "",
  actor = "Chủ tịch Tony Phạm"
): any {
  const root = getGroupRoot();
  const escPath = path.join(root, "00-BAO-CAO-CHU-TICH", "ESCALATIONS_CHU_TICH.json");
  const list = getLiveEscalations();
  const idx = list.findIndex((e) => e.escalation_id === escalationId);
  if (idx === -1) {
    throw new Error(`Không tìm thấy quyết định '${escalationId}' trong ESCALATIONS_CHU_TICH.json`);
  }
  const ts = nowStr();
  const item = {
    ...list[idx],
    status: decision,
    resolved_at: ts,
    resolved_by: actor,
    chairman_decision_note: note.trim() || list[idx].chairman_decision_note || (decision === "APPROVED" ? `Đã phê duyệt bởi ${actor}` : `Đã từ chối bởi ${actor}`),
  };
  list[idx] = item;
  writeJsonSafe(escPath, list);

  // Immediately keep EXECUTIVE_REPORT_CHAIRMAN.json synchronized as well
  const execPath = path.join(root, "00-BAO-CAO-CHU-TICH", "EXECUTIVE_REPORT_CHAIRMAN.json");
  if (fs.existsSync(execPath)) {
    const execRep = readJsonSafe<Record<string, any>>(execPath, {});
    execRep.escalations = list;
    execRep.kpis = {
      ...(execRep.kpis || {}),
      pending_escalations: list.filter((e) => e.status === "PENDING").length,
    };
    writeJsonSafe(execPath, execRep);
  }
  return item;
}

export function getExecutiveReport() {
  const root = getGroupRoot();
  const rep = readJsonSafe<Record<string, any>>(
    path.join(root, "00-BAO-CAO-CHU-TICH", "EXECUTIVE_REPORT_CHAIRMAN.json"),
    {}
  );
  // Always merge live ESCALATIONS_CHU_TICH.json so Realtime / Chairman decisions are 100% instant & unified!
  const liveEsc = getLiveEscalations();
  if (liveEsc.length > 0 || Array.isArray(rep.escalations)) {
    rep.escalations = liveEsc;
    rep.kpis = {
      ...(rep.kpis || {}),
      pending_escalations: liveEsc.filter((e) => e.status === "PENDING").length,
    };
  }
  return rep;
}

export function getAllAgentsMaster(): AgentRecord[] {
  const root = getGroupRoot();
  const cfg = getCompanyConfig();
  const ctrl = getSystemControlState();

  // Build live active-execution lookup from real running department tasks & runtime jobs (ERR-003: zero fake WORKING!)
  const liveWorkingByAgent = new Map<string, string>();
  const liveWorkingByDept = new Map<string, string>();
  const nowMs = Date.now();

  for (const d of cfg.departments_registry || []) {
    const tasksPath = path.join(root, d.path, "YEU-CAU", "agent_tasks.json");
    const taskDoc = readJsonSafe<{ tasks?: any[] }>(tasksPath, { tasks: [] });
    for (const t of Array.isArray(taskDoc.tasks) ? taskDoc.tasks : []) {
      const st = String(t.status || "").toUpperCase();
      const stage = String(t.execution_stage || "").toUpperCase();
      const isActivelyRunning =
        st === "IN_PROGRESS" &&
        (stage === "RUNNING" || stage === "EXECUTING" || stage === "PASEO_RUNNING");
      if (isActivelyRunning) {
        const label = String(t.title || t.task_id || "Đang thực thi tác vụ").trim();
        if (t.assigned_agent_id) liveWorkingByAgent.set(String(t.assigned_agent_id), label);
        if (t.assigned_employee_code) liveWorkingByAgent.set(String(t.assigned_employee_code), label);
      }
    }
  }

  const jobsPath = path.join(root, "00-BAO-CAO-CHU-TICH", "RUNTIME_EXECUTION_JOBS.json");
  const jobsDoc = readJsonSafe<{ jobs?: any[] }>(jobsPath, { jobs: [] });
  for (const j of Array.isArray(jobsDoc.jobs) ? jobsDoc.jobs : []) {
    const st = String(j.status || "").toUpperCase();
    if (st !== "RUNNING" && st !== "QUEUED") continue;
    const updatedMs = Date.parse(String(j.updated_at || j.started_at || j.created_at || "").replace(" ", "T"));
    if (Number.isFinite(updatedMs) && nowMs - updatedMs > 30 * 60 * 1000) continue; // ignore stale >30m jobs
    const label = String(j.title || j.prompt || "Đang xử lý lệnh nền").slice(0, 120);
    if (j.agent_id) liveWorkingByAgent.set(String(j.agent_id), label);
    if (j.employee_code) liveWorkingByAgent.set(String(j.employee_code), label);
    if (j.department_id) liveWorkingByDept.set(String(j.department_id), label);
  }

  const list: AgentRecord[] = [];
  for (const d of cfg.departments_registry || []) {
    const manifestPath = path.join(root, d.path, "department.manifest.json");
    const m = readJsonSafe<Record<string, any>>(manifestPath, {});
    const zone = m.office_3d_zone || { x: 0, z: 0, color: "#38bdf8", label: d.name };
    const agents = Array.isArray(m.agents) ? m.agents : [];
    agents.forEach((ag: any, idx: number) => {
      const empCode = ag.employee_code || `NV-AI-${String(list.length + 1).padStart(3, "0")}`;
      const isDirector =
        String(ag.level || "").toLowerCase().includes("director") ||
        String(ag.level || "").toLowerCase().includes("ceo") ||
        idx === 0;
      const liveTask =
        liveWorkingByAgent.get(String(ag.id || "")) ||
        liveWorkingByAgent.get(empCode) ||
        (isDirector ? liveWorkingByDept.get(d.id) : undefined);

      let computedWorkStatus: WorkStatus;
      let computedCurrentTask: string;
      if (ctrl.emergency_stop || ag.status === "PAUSED") {
        computedWorkStatus = "PAUSED";
        computedCurrentTask = ctrl.emergency_stop ? "Đang tạm dừng (Emergency Stop)" : "Đang tạm dừng";
      } else if (liveTask) {
        computedWorkStatus = "WORKING";
        computedCurrentTask = liveTask;
      } else if (ag.work_status === "ON_BREAK" || ag.work_status === "OFFLINE" || ag.work_status === "PAUSED") {
        computedWorkStatus = ag.work_status as WorkStatus;
        computedCurrentTask = ag.work_status === "ON_BREAK" ? "Đang nghỉ giải lao" : ag.work_status === "OFFLINE" ? "Ngoại tuyến" : "Đang tạm dừng";
      } else {
        computedWorkStatus = "IDLE";
        computedCurrentTask = "Sẵn sàng nhận lệnh";
      }

      list.push({
        id: ag.id,
        employee_code: empCode,
        department_id: d.id,
        department_name: d.name,
        department_code: d.code || "",
        display_name: ag.display_name || ag.name,
        name: ag.name,
        job_title: ag.job_title || ag.role || "Chuyên viên AI",
        role: ag.role || ag.job_title || "Chuyên viên AI",
        level: ag.level || "Specialist",
        team: ag.team || "Chung",
        ai_provider: ag.ai_provider || "google",
        ai_model: ag.ai_model || "gemini-2.5-flash",
        model_tier: ag.model_tier || "Haiku / Flash",
        status: ag.status === "PAUSED" ? "PAUSED" : "ACTIVE",
        work_status: computedWorkStatus,
        task: ag.task || "",
        current_task: computedCurrentTask,
        avatar_color: ag.avatar_color || zone.color || "#38bdf8",
        desk_position: ag.desk_position || {
          x: Number(zone.x || 0) + (idx % 4) * 2.4,
          y: 0,
          z: Number(zone.z || 0) + Math.floor(idx / 4) * 2.2,
          zone: zone.label || d.name,
        },
        managed_by_hr: ag.managed_by_hr || "orch-nhan-su",
        last_action_at: ag.last_action_at || m.updated_at || nowStr(),
      });
    });
  }
  return list;
}

export function getActivityLogs(): ActivityLogEntry[] {
  const root = getGroupRoot();
  const logPath = path.join(root, "TỔNG GIÁM ĐỐC (CEO)", "PHÒNG NHÂN SỰ", "BAO-CAO", "ACTION_ACTIVITY_LOG.json");
  const data = readJsonSafe<{ logs: ActivityLogEntry[] }>(logPath, { logs: [] });
  return data.logs || [];
}

export async function appendActivityLog(entry: Omit<ActivityLogEntry, "created_at">): Promise<ActivityLogEntry> {
  const root = getGroupRoot();
  const logPath = path.join(root, "TỔNG GIÁM ĐỐC (CEO)", "PHÒNG NHÂN SỰ", "BAO-CAO", "ACTION_ACTIVITY_LOG.json");
  const data = readJsonSafe<{ logs: ActivityLogEntry[] }>(logPath, { logs: [] });
  const full: ActivityLogEntry = { ...entry, created_at: nowStr() };
  data.logs = [full, ...(data.logs || [])].slice(0, 250);
  writeJsonSafe(logPath, data);

  const dbStatus = await probeMySql();
  if (dbStatus.connected) {
    try {
      await getPool().execute(
        `INSERT INTO agent_activity_logs (agent_id, employee_code, department_id, previous_status, new_status, action_note, actor, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
        [
          full.agent_id,
          full.employee_code,
          full.department_id,
          full.previous_status,
          full.new_status,
          full.action_note,
          full.actor,
          full.created_at,
        ]
      );
    } catch {
      // Non-fatal if DB table not initialized yet
    }
  }
  return full;
}

export async function runPythonCorporateSync(withMarketing = false): Promise<{ ok: boolean; stdout: string }> {
  const root = getGroupRoot();
  const enginePy = path.join(root, "00-TAI-NGUYEN-TAP-DOAN", "TOOLS", "corporate_engine.py");
  const args = [enginePy];
  if (withMarketing) args.push("--with-marketing");
  const { stdout } = await execFileAsync("python", args, { cwd: root, timeout: 40000 });
  return { ok: true, stdout };
}

/**
 * Push ALL corporate reports, 10 departments, unlimited HR agents, KPIs,
 * escalations, interventions, handoffs & distilled knowledge into MySQL DB.
 */
export async function syncAllToMySql(): Promise<{ synced: boolean; db_status: Awaited<ReturnType<typeof probeMySql>>; counts: Record<string, number> }> {
  const dbStatus = await probeMySql(true);
  const root = getGroupRoot();
  const cfg = getCompanyConfig();
  const execRep = getExecutiveReport();
  const allAgents = getAllAgentsMaster();
  const contracts = readJsonSafe<Record<string, any>>(
    path.join(root, "00-HE-THONG-THONG-TIN-CHUNG", "05-LIEN-THONG-LIEN-PHONG", "INTER_DEPARTMENT_CONTRACTS.json"),
    { contracts: [] }
  );
  const errorsReg = readJsonSafe<Record<string, any>>(
    path.join(root, "00-HE-THONG-THONG-TIN-CHUNG", "02-CHUNG-CAT-LOI", "errors_registry.json"),
    { errors: [] }
  );
  const playbooksReg = readJsonSafe<Record<string, any>>(
    path.join(root, "00-HE-THONG-THONG-TIN-CHUNG", "03-CHUNG-CAT-QUY-TRINH", "playbooks_registry.json"),
    { playbooks: [] }
  );

  const counts = {
    departments: (cfg.departments_registry || []).length,
    agents: allAgents.length,
    escalations: (execRep.escalations || []).length,
    errors: (errorsReg.errors || []).length,
    playbooks: (playbooksReg.playbooks || []).length,
  };

  if (!dbStatus.connected) {
    return { synced: false, db_status: dbStatus, counts };
  }

  const pool = getPool();
  // 1. Company
  await pool.execute(
    `INSERT INTO companies (id, company_name, legal_display_name, chairman_name, is_reference_template, package_root, config_json)
     VALUES (?, ?, ?, ?, ?, ?, ?)
     ON DUPLICATE KEY UPDATE company_name=VALUES(company_name), legal_display_name=VALUES(legal_display_name),
       chairman_name=VALUES(chairman_name), config_json=VALUES(config_json)`,
    [
      cfg.company_id || "nextai-group-template",
      cfg.company_name || "NextAI",
      cfg.legal_display_name || "Tập đoàn NextAI",
      cfg.chairman?.name || "Tony Phạm",
      cfg.is_reference_template ? 1 : 0,
      cfg.brand?.package_root || "com.nextai.solution",
      JSON.stringify(cfg),
    ]
  );

  // 2. Departments + per-dept KPIs + department_reports
  for (const d of cfg.departments_registry || []) {
    const deptDir = path.join(root, d.path);
    const m = readJsonSafe<Record<string, any>>(path.join(deptDir, "department.manifest.json"), {});
    const rep = readJsonSafe<Record<string, any>>(path.join(deptDir, "BAO-CAO", "department_report.json"), {});
    const res = readJsonSafe<Record<string, any>>(path.join(deptDir, "TAI-NGUYEN", "resources.json"), {});
    const tools = readJsonSafe<Record<string, any>>(path.join(deptDir, "TOOLS", "tools.json"), {});
    const deliv = readJsonSafe<Record<string, any>>(path.join(deptDir, "SAN-PHAM", "deliverables.json"), {});
    const kpiData = readJsonSafe<Record<string, any>>(path.join(deptDir, "KPI", "kpi.json"), { kpis: [] });
    const zone = m.office_3d_zone || { x: 0, z: 0, color: "#38bdf8" };

    await pool.execute(
      `INSERT INTO departments (id, code, name, rel_path, parent_id, tier, reports_to, status, health, mission,
        orchestrator_name, orchestrator_model, kpi_avg_pct, zone_x, zone_z, zone_color,
        owns_json, forbidden_json, resources_json, tools_json, deliverables_json)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON DUPLICATE KEY UPDATE name=VALUES(name), status=VALUES(status), health=VALUES(health),
        kpi_avg_pct=VALUES(kpi_avg_pct), resources_json=VALUES(resources_json),
        tools_json=VALUES(tools_json), deliverables_json=VALUES(deliverables_json)`,
      [
        d.id,
        d.code || "",
        d.name,
        d.path,
        d.parent_id || "orch-ceo",
        d.tier || "DEPARTMENT",
        d.reports_to || "",
        m.status === "PAUSED" ? "PAUSED" : "ACTIVE",
        rep.health || "HEALTHY",
        m.mission || "",
        m.orchestrator?.name || "",
        m.orchestrator?.model_tier || "",
        Number(rep.kpi_summary?.avg_progress_pct || 0),
        Number(zone.x || 0),
        Number(zone.z || 0),
        zone.color || "#38bdf8",
        JSON.stringify(m.owns || []),
        JSON.stringify(m.forbidden || []),
        JSON.stringify(res.allocated_resources || []),
        JSON.stringify(tools.tools || []),
        JSON.stringify(deliv.deliverables || []),
      ]
    );

    for (const k of kpiData.kpis || []) {
      await pool.execute(
        `INSERT INTO kpis (id, scope, department_id, name, target_value, current_value, unit, status)
         VALUES (?, 'DEPARTMENT', ?, ?, ?, ?, ?, ?)
         ON DUPLICATE KEY UPDATE name=VALUES(name), target_value=VALUES(target_value), current_value=VALUES(current_value), status=VALUES(status)`,
        [k.id, d.id, k.name, Number(k.target || 100), Number(k.current || 0), k.unit || "%", k.status || "ON_TRACK"]
      );
    }

    await pool.execute(
      `INSERT INTO department_reports (department_id, generated_at, status, health, total_agents, working_agents, resting_agents, kpi_avg_pct, report_json)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        d.id,
        rep.generated_at || nowStr(),
        rep.status || "ACTIVE",
        rep.health || "HEALTHY",
        Number(rep.agents_summary?.total || 0),
        Number(rep.agents_summary?.working || 0),
        Number(rep.agents_summary?.resting || 0),
        Number(rep.kpi_summary?.avg_progress_pct || 0),
        JSON.stringify(rep),
      ]
    );
  }

  // 3. Agents (HR Master Roster)
  for (const ag of allAgents) {
    await pool.execute(
      `INSERT INTO agents (id, employee_code, department_id, display_name, codename, job_title, level, team, ai_provider, ai_model, model_tier,
        account_status, work_status, task_description, current_task, avatar_color, desk_x, desk_y, desk_z, desk_zone, managed_by_hr, last_action_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON DUPLICATE KEY UPDATE department_id=VALUES(department_id), display_name=VALUES(display_name),
        codename=VALUES(codename), job_title=VALUES(job_title), level=VALUES(level), team=VALUES(team),
        ai_provider=VALUES(ai_provider), ai_model=VALUES(ai_model), model_tier=VALUES(model_tier),
        account_status=VALUES(account_status), work_status=VALUES(work_status),
        current_task=VALUES(current_task), desk_x=VALUES(desk_x), desk_y=VALUES(desk_y), desk_z=VALUES(desk_z),
        desk_zone=VALUES(desk_zone), last_action_at=VALUES(last_action_at)`,
      [
        ag.id,
        ag.employee_code,
        ag.department_id,
        ag.display_name,
        ag.name,
        ag.job_title,
        ag.level,
        ag.team,
        ag.ai_provider || "google",
        ag.ai_model || "gemini-2.5-flash",
        ag.model_tier,
        ag.status,
        ag.work_status,
        ag.task,
        ag.current_task,
        ag.avatar_color,
        Number(ag.desk_position?.x || 0),
        Number(ag.desk_position?.y || 0),
        Number(ag.desk_position?.z || 0),
        ag.desk_position?.zone || "",
        ag.managed_by_hr || "orch-nhan-su",
        ag.last_action_at || nowStr(),
      ]
    );
  }

  // 3b. HR Requisitions
  for (const r of getHrRequisitions()) {
    await pool.execute(
      `INSERT INTO hr_requisitions (req_id, request_type, requesting_department, target_department, target_agent_id,
        requested_job_title, requested_level, preferred_provider, preferred_model, quantity, justification, status,
        fulfilled_agent_id, fulfilled_employee_code, hr_note, created_at, processed_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON DUPLICATE KEY UPDATE status=VALUES(status), fulfilled_agent_id=VALUES(fulfilled_agent_id),
        fulfilled_employee_code=VALUES(fulfilled_employee_code), hr_note=VALUES(hr_note), processed_at=VALUES(processed_at)`,
      [
        r.req_id,
        r.request_type,
        r.requesting_department,
        r.target_department,
        r.target_agent_id,
        r.requested_job_title,
        r.requested_level,
        r.preferred_provider,
        r.preferred_model,
        Number(r.quantity || 1),
        r.justification || "",
        r.status,
        r.fulfilled_agent_id,
        r.fulfilled_employee_code,
        r.hr_note || "",
        r.created_at || nowStr(),
        r.processed_at || null,
      ]
    );
  }

  // 4. Group KPIs + Chairman Report Snapshot + Escalations
  for (const gk of execRep.group_kpis || []) {
    await pool.execute(
      `INSERT INTO kpis (id, scope, department_id, name, target_value, current_value, unit, status)
       VALUES (?, 'GROUP', ?, ?, ?, ?, ?, ?)
       ON DUPLICATE KEY UPDATE name=VALUES(name), target_value=VALUES(target_value), current_value=VALUES(current_value), status=VALUES(status)`,
      [gk.id, gk.owner_department || "orch-ceo", gk.name, Number(gk.target || 100), Number(gk.current || 0), gk.unit || "%", gk.status || "ON_TRACK"]
    );
  }

  const ek = execRep.executive_kpis || {};
  await pool.execute(
    `INSERT INTO chairman_reports (generated_at, total_orchestrators, total_agents, working_agents, resting_agents, group_kpi_avg_pct, audit_verdict, pending_escalations, report_json)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [
      execRep.generated_at || nowStr(),
      Number(ek.total_orchestrators || 0),
      Number(ek.total_ai_agents || 0),
      Number(ek.working_ai_agents || 0),
      Number(ek.resting_ai_agents || 0),
      Number(ek.group_kpi_avg_pct || 0),
      ek.audit_verdict || "UNKNOWN",
      Number(ek.pending_escalations || 0),
      JSON.stringify(execRep),
    ]
  );

  for (const esc of execRep.escalations || []) {
    await pool.execute(
      `INSERT INTO escalations (escalation_id, priority, status, from_department, from_agent, title, question, action_required, chairman_decision_note)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON DUPLICATE KEY UPDATE status=VALUES(status), chairman_decision_note=VALUES(chairman_decision_note)`,
      [
        esc.escalation_id,
        esc.priority || "HIGH",
        esc.status || "PENDING",
        esc.from_department || "orch-ceo",
        esc.from_agent || "",
        esc.title || "",
        esc.question || "",
        esc.action_required || "",
        esc.chairman_decision_note || "",
      ]
    );
  }

  for (const c of contracts.contracts || []) {
    await pool.execute(
      `INSERT INTO department_contracts (contract_id, from_department, to_department, artifact_type, description, no_overlap_rule)
       VALUES (?, ?, ?, ?, ?, ?)
       ON DUPLICATE KEY UPDATE description=VALUES(description), no_overlap_rule=VALUES(no_overlap_rule)`,
      [c.contract_id, c.from_department, c.to_department, c.artifact_type, c.description || "", c.no_overlap_rule || ""]
    );
  }

  for (const e of errorsReg.errors || []) {
    await pool.execute(
      `INSERT INTO distilled_errors (id, title, department, severity, symptom, root_cause, guardrail, reusable_for_future_companies, status)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON DUPLICATE KEY UPDATE title=VALUES(title), guardrail=VALUES(guardrail), status=VALUES(status)`,
      [e.id, e.title, e.department, e.severity || "HIGH", e.symptom || "", e.root_cause || "", e.guardrail || "", e.reusable_for_future_companies ? 1 : 0, e.status || "DISTILLED_ACTIVE"]
    );
  }

  for (const pb of playbooksReg.playbooks || []) {
    await pool.execute(
      `INSERT INTO proven_playbooks (id, name, owner_department, category, summary, expected_impact, reusable_for_future_companies, status)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)
       ON DUPLICATE KEY UPDATE name=VALUES(name), summary=VALUES(summary), status=VALUES(status)`,
      [pb.id, pb.name, pb.owner_department, pb.category || "OPERATIONS", pb.summary || "", pb.expected_impact || "", pb.reusable_for_future_companies ? 1 : 0, pb.status || "PROVEN_BLUEPRINT"]
    );
  }

  return { synced: true, db_status: dbStatus, counts };
}

/**
 * HR Operation: Hire a brand-new AI Agent (UNLIMITED) with HR Employee Code, Display Name, Title & 3D Seat
 */
export async function hrHireAgent(payload: {
  department_id: string;
  display_name: string;
  codename: string;
  job_title: string;
  level?: string;
  team?: string;
  ai_provider?: string;
  ai_model?: string;
  model_tier?: string;
  task?: string;
  work_status?: WorkStatus;
}): Promise<AgentRecord> {
  const root = getGroupRoot();
  const cfg = getCompanyConfig();
  const dept = (cfg.departments_registry || []).find((d: any) => d.id === payload.department_id);
  if (!dept) throw new Error(`Không tìm thấy phòng ban '${payload.department_id}'`);

  const manifestPath = path.join(root, dept.path, "department.manifest.json");
  const manifest = readJsonSafe<Record<string, any>>(manifestPath, { agents: [] });
  const existingAll = getAllAgentsMaster();
  const maxEmpNum = existingAll.reduce((acc, item) => {
    const m = String(item.employee_code || "").match(/(\d+)$/);
    return Math.max(acc, m ? Number(m[1]) : 0);
  }, existingAll.length);
  const nextEmpNum = maxEmpNum + 1;
  const deptAgents = Array.isArray(manifest.agents) ? manifest.agents : [];
  const zone = manifest.office_3d_zone || { x: 0, z: 0, color: "#38bdf8", label: dept.name };
  const idx = deptAgents.length;
  const cols = deptAgents.length >= 12 ? 6 : 4;
  const ws: WorkStatus = payload.work_status || "WORKING";

  const newAgent: AgentRecord = {
    id: `${dept.code || "AG"}-AG-${String(idx + 1).padStart(3, "0")}`,
    employee_code: `NV-AI-${String(nextEmpNum).padStart(3, "0")}`,
    department_id: dept.id,
    department_name: dept.name,
    department_code: dept.code || "",
    display_name: payload.display_name.trim(),
    name: payload.codename.trim() || payload.display_name.trim().replace(/\s+/g, "_"),
    job_title: payload.job_title.trim(),
    role: payload.job_title.trim(),
    level: payload.level || "Specialist",
    team: payload.team?.trim() || "Mở rộng",
    ai_provider: payload.ai_provider || "google",
    ai_model: payload.ai_model || "gemini-2.5-flash",
    model_tier: payload.model_tier || `${payload.ai_provider || "google"} / ${payload.ai_model || "gemini-2.5-flash"}`,
    status: ws === "PAUSED" ? "PAUSED" : "ACTIVE",
    work_status: ws,
    task: payload.task?.trim() || payload.job_title.trim(),
    current_task: payload.task?.trim() || payload.job_title.trim(),
    avatar_color: zone.color || "#38bdf8",
    desk_position: {
      x: Number((Number(zone.x || 0) + ((idx % cols) - (cols - 1) / 2) * 2.4).toFixed(2)),
      y: 0,
      z: Number((Number(zone.z || 0) + Math.floor(idx / cols) * 2.2).toFixed(2)),
      zone: zone.label || dept.name,
    },
    managed_by_hr: "orch-nhan-su",
    last_action_at: nowStr(),
    added_at: nowStr(),
  };

  deptAgents.push(newAgent);
  manifest.agents = deptAgents;
  manifest.updated_at = nowStr();
  writeJsonSafe(manifestPath, manifest);

  await appendActivityLog({
    agent_id: newAgent.id,
    employee_code: newAgent.employee_code,
    display_name: newAgent.display_name,
    department_id: dept.id,
    department_name: dept.name,
    previous_status: "NEW_HIRE",
    new_status: ws,
    action_note: `Phòng Nhân sự cấp mã ${newAgent.employee_code}, đặt tên '${newAgent.display_name}', bổ nhiệm '${newAgent.job_title}' (${newAgent.ai_provider}/${newAgent.ai_model}) vào ${dept.name}.`,
    actor: "Phòng Nhân sự (orch-nhan-su)",
  });

  await runPythonCorporateSync(false);
  await syncAllToMySql();
  return newAgent;
}

/**
 * HR Operation: Rename Agent, Change Job Title / Level / Team / Model / Provider, Transfer Department, or Change Work Status
 */
export async function hrUpdateAgent(
  agentId: string,
  updates: {
    display_name?: string;
    codename?: string;
    job_title?: string;
    level?: string;
    team?: string;
    ai_provider?: string;
    ai_model?: string;
    model_tier?: string;
    task?: string;
    current_task?: string;
    work_status?: WorkStatus;
    target_department_id?: string;
    actor?: string;
  }
): Promise<AgentRecord> {
  const root = getGroupRoot();
  const cfg = getCompanyConfig();
  let sourceDept: any = null;
  let sourceManifest: Record<string, any> | null = null;
  let sourceManifestPath = "";
  let agentIdx = -1;

  for (const d of cfg.departments_registry || []) {
    const mp = path.join(root, d.path, "department.manifest.json");
    const m = readJsonSafe<Record<string, any>>(mp, {});
    const idx = (m.agents || []).findIndex((a: any) => a.id === agentId || a.employee_code === agentId);
    if (idx !== -1) {
      sourceDept = d;
      sourceManifest = m;
      sourceManifestPath = mp;
      agentIdx = idx;
      break;
    }
  }

  if (!sourceDept || !sourceManifest || agentIdx === -1) {
    throw new Error(`Không tìm thấy nhân sự AI '${agentId}' trong Tập đoàn.`);
  }

  const ag = { ...sourceManifest.agents[agentIdx] };
  const prevWorkStatus = ag.work_status || "WORKING";

  if (updates.display_name !== undefined && updates.display_name.trim()) ag.display_name = updates.display_name.trim();
  if (updates.codename !== undefined && updates.codename.trim()) ag.name = updates.codename.trim();
  if (updates.job_title !== undefined && updates.job_title.trim()) {
    ag.job_title = updates.job_title.trim();
    ag.role = updates.job_title.trim();
  }
  if (updates.level !== undefined && updates.level.trim()) ag.level = updates.level.trim();
  if (updates.team !== undefined && updates.team.trim()) ag.team = updates.team.trim();
  if (updates.ai_provider !== undefined && updates.ai_provider.trim()) ag.ai_provider = updates.ai_provider.trim();
  if (updates.ai_model !== undefined && updates.ai_model.trim()) ag.ai_model = updates.ai_model.trim();
  if (updates.model_tier !== undefined && updates.model_tier.trim()) ag.model_tier = updates.model_tier.trim();
  if (updates.task !== undefined) ag.task = updates.task.trim();
  if (updates.current_task !== undefined) ag.current_task = updates.current_task.trim();
  if (updates.work_status !== undefined) {
    ag.work_status = updates.work_status;
    ag.status = updates.work_status === "PAUSED" ? "PAUSED" : "ACTIVE";
  }
  ag.last_action_at = nowStr();

  let finalDept = sourceDept;
  // Department transfer handled cleanly by HR!
  if (updates.target_department_id && updates.target_department_id !== sourceDept.id) {
    const targetDept = (cfg.departments_registry || []).find((d: any) => d.id === updates.target_department_id);
    if (!targetDept) throw new Error(`Không tìm thấy phòng chuyển đến '${updates.target_department_id}'`);
    const targetMp = path.join(root, targetDept.path, "department.manifest.json");
    const targetManifest = readJsonSafe<Record<string, any>>(targetMp, { agents: [] });
    const targetZone = targetManifest.office_3d_zone || { x: 0, z: 0, color: "#38bdf8", label: targetDept.name };
    const newIdx = (targetManifest.agents || []).length;
    const cols = newIdx >= 12 ? 6 : 4;
    ag.avatar_color = targetZone.color || "#38bdf8";
    ag.desk_position = {
      x: Number((Number(targetZone.x || 0) + ((newIdx % cols) - (cols - 1) / 2) * 2.4).toFixed(2)),
      y: 0,
      z: Number((Number(targetZone.z || 0) + Math.floor(newIdx / cols) * 2.2).toFixed(2)),
      zone: targetZone.label || targetDept.name,
    };

    sourceManifest.agents.splice(agentIdx, 1);
    sourceManifest.updated_at = nowStr();
    writeJsonSafe(sourceManifestPath, sourceManifest);

    targetManifest.agents = [...(targetManifest.agents || []), ag];
    targetManifest.updated_at = nowStr();
    writeJsonSafe(targetMp, targetManifest);
    finalDept = targetDept;
  } else {
    sourceManifest.agents[agentIdx] = ag;
    sourceManifest.updated_at = nowStr();
    writeJsonSafe(sourceManifestPath, sourceManifest);
  }

  await appendActivityLog({
    agent_id: ag.id,
    employee_code: ag.employee_code || ag.id,
    display_name: ag.display_name || ag.name,
    department_id: finalDept.id,
    department_name: finalDept.name,
    previous_status: prevWorkStatus,
    new_status: ag.work_status || "WORKING",
    action_note:
      updates.current_task ||
      `Cập nhật hồ sơ nhân sự (${ag.display_name} — ${ag.job_title} · ${finalDept.name} · Trạng thái: ${ag.work_status})`,
    actor: updates.actor || "Phòng Nhân sự (orch-nhan-su)",
  });

  await runPythonCorporateSync(false);
  await syncAllToMySql();

  return {
    ...ag,
    department_id: finalDept.id,
    department_name: finalDept.name,
    department_code: finalDept.code || "",
  };
}

export function getAiProvidersRegistry(): { policy: string; providers: AiProviderInfo[]; cross_model_governance_rules: string[] } {
  const root = getGroupRoot();
  return readJsonSafe(
    path.join(root, "00-TAI-NGUYEN-TAP-DOAN", "TOOLS", "ai_providers_registry.json"),
    { policy: "MODEL_AGNOSTIC_UNIVERSAL_STANDARD", providers: [], cross_model_governance_rules: [] }
  );
}

function getHrRequisitionsPath(): string {
  return path.join(getGroupRoot(), "TỔNG GIÁM ĐỐC (CEO)", "PHÒNG NHÂN SỰ", "YEU-CAU", "hr_requisitions.json");
}

export function getHrRequisitions(): HrRequisition[] {
  const data = readJsonSafe<{ requisitions: HrRequisition[] }>(getHrRequisitionsPath(), { requisitions: [] });
  return data.requisitions || [];
}

/**
 * Step 1 of CT-08: Any Department Orchestrator submits a staffing requisition to PHÒNG NHÂN SỰ
 */
export async function submitHrRequisition(payload: {
  request_type?: RequisitionType;
  requesting_department: string;
  target_department?: string | null;
  target_agent_id?: string | null;
  requested_job_title: string;
  requested_level?: string;
  preferred_provider?: string;
  preferred_model?: string;
  quantity?: number;
  justification?: string;
}): Promise<HrRequisition> {
  const reqPath = getHrRequisitionsPath();
  const data = readJsonSafe<{ schema_version: string; owner_department: string; requisitions: HrRequisition[] }>(reqPath, {
    schema_version: "1.0.0",
    owner_department: "orch-nhan-su",
    requisitions: [],
  });
  const list = data.requisitions || [];
  const nextNum = list.length + 1;
  const item: HrRequisition = {
    req_id: `HR-REQ-${String(nextNum).padStart(4, "0")}`,
    request_type: payload.request_type || "REQUEST_HIRE",
    requesting_department: payload.requesting_department,
    target_department: payload.target_department || payload.requesting_department,
    target_agent_id: payload.target_agent_id || null,
    requested_job_title: payload.requested_job_title.trim(),
    requested_level: payload.requested_level || "Specialist",
    preferred_provider: payload.preferred_provider || "google",
    preferred_model: payload.preferred_model || "gemini-2.5-flash",
    quantity: Math.max(1, Number(payload.quantity || 1)),
    justification: (payload.justification || "").trim(),
    status: "PENDING",
    fulfilled_agent_id: null,
    fulfilled_employee_code: null,
    hr_note: "",
    created_at: nowStr(),
    processed_at: null,
  };
  data.requisitions = [item, ...list];
  writeJsonSafe(reqPath, data);
  await syncAllToMySql();
  return item;
}

/**
 * Step 2 of CT-08: PHÒNG NHÂN SỰ (orch-nhan-su) fulfills or rejects a Department's Staffing Requisition
 * -> Issues NV-AI-* employee code, official display_name, job_title, level, ai_provider/ai_model, 3D seat & Action tracking!
 */
export async function processHrRequisition(
  reqId: string,
  decision: "FULFILL" | "REJECT",
  hrPayload: {
    display_name?: string;
    codename?: string;
    job_title?: string;
    level?: string;
    team?: string;
    ai_provider?: string;
    ai_model?: string;
    work_status?: WorkStatus;
    target_department_id?: string;
    hr_note?: string;
  }
): Promise<{ requisition: HrRequisition; agent: AgentRecord | null }> {
  const reqPath = getHrRequisitionsPath();
  const data = readJsonSafe<{ schema_version: string; owner_department: string; requisitions: HrRequisition[] }>(reqPath, {
    schema_version: "1.0.0",
    owner_department: "orch-nhan-su",
    requisitions: [],
  });
  const target = (data.requisitions || []).find((r) => r.req_id === reqId);
  if (!target) throw new Error(`Không tìm thấy phiếu yêu cầu nhân sự '${reqId}'`);

  let affectedAgent: AgentRecord | null = null;

  if (decision === "REJECT") {
    target.status = "REJECTED";
    target.hr_note = hrPayload.hr_note || "Phòng Nhân sự từ chối phiếu yêu cầu.";
    target.processed_at = nowStr();
    writeJsonSafe(reqPath, data);
    await syncAllToMySql();
    return { requisition: target, agent: null };
  }

  // FULFILL
  const provider = hrPayload.ai_provider || target.preferred_provider || "google";
  const model = hrPayload.ai_model || target.preferred_model || "gemini-2.5-flash";
  const title = hrPayload.job_title?.trim() || target.requested_job_title;
  const level = hrPayload.level || target.requested_level || "Specialist";
  const destDept = hrPayload.target_department_id || target.target_department || target.requesting_department;

  if (target.request_type === "REQUEST_HIRE") {
    const autoName = hrPayload.display_name?.trim() || `Nhân sự ${target.req_id}`;
    affectedAgent = await hrHireAgent({
      department_id: destDept,
      display_name: autoName,
      codename: hrPayload.codename?.trim() || `${provider}_${model.replace(/[^a-z0-9]+/gi, "_")}_Agent`,
      job_title: title,
      level,
      team: hrPayload.team || "Cấp phát theo HR Requisition",
      ai_provider: provider,
      ai_model: model,
      model_tier: `${provider} / ${model}`,
      task: target.justification || title,
      work_status: hrPayload.work_status || "WORKING",
    });
  } else if (target.target_agent_id) {
    affectedAgent = await hrUpdateAgent(target.target_agent_id, {
      display_name: hrPayload.display_name,
      job_title: title,
      level,
      ai_provider: provider,
      ai_model: model,
      model_tier: `${provider} / ${model}`,
      target_department_id: destDept,
      work_status: hrPayload.work_status,
      actor: `Phòng Nhân sự xử lý phiếu ${reqId}`,
    });
  }

  target.status = "FULFILLED";
  target.fulfilled_agent_id = affectedAgent?.id || null;
  target.fulfilled_employee_code = affectedAgent?.employee_code || null;
  target.hr_note =
    hrPayload.hr_note ||
    (affectedAgent
      ? `Phòng Nhân sự đã cấp mã ${affectedAgent.employee_code} (${affectedAgent.display_name} — ${affectedAgent.job_title}, ${provider}/${model}) bàn giao về ${destDept}.`
      : "Đã hoàn tất xử lý phiếu.");
  target.processed_at = nowStr();
  writeJsonSafe(reqPath, data);
  await syncAllToMySql();

  return { requisition: target, agent: affectedAgent };
}
