import fs from "fs";
import path from "path";
import { execFile } from "child_process";
import { promisify } from "util";
import { getPool, probeMySql } from "./db";
import { getLiveWorkingAgentsMap } from "./live-execution-state";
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

export type PayrollAccessRole = "CHAIRMAN" | "ACCOUNTING_VIEWER";

export function checkPayrollAccess(
  reqHeaders: Headers,
  mode: "READ" | "WRITE"
): { ok: boolean; status: number; role?: PayrollAccessRole; error?: string } {
  const chairmanPin = (process.env.CHAIRMAN_ACCESS_PIN || "").trim();
  const viewerPin = (process.env.ACCOUNTING_VIEWER_PIN || "").trim();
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

  const providedChairmanPin = (reqHeaders.get("x-chairman-pin") || "").trim();
  const providedViewerToken = (
    reqHeaders.get("x-accounting-token") ||
    reqHeaders.get("x-payroll-viewer-token") ||
    ""
  ).trim();
  const declaredRole = (reqHeaders.get("x-payroll-role") || reqHeaders.get("x-portal-role") || "")
    .trim()
    .toLowerCase();

  if (chairmanPin) {
    if (providedChairmanPin === chairmanPin) {
      return { ok: true, status: 200, role: "CHAIRMAN" };
    }
    const matchedViewer = Boolean(
      viewerPin &&
        ((providedViewerToken && providedViewerToken === viewerPin) ||
          (providedChairmanPin && providedChairmanPin === viewerPin))
    );
    if (matchedViewer) {
      if (mode === "READ") {
        return { ok: true, status: 200, role: "ACCOUNTING_VIEWER" };
      }
      return {
        ok: false,
        status: 403,
        role: "ACCOUNTING_VIEWER",
        error: "Tài khoản Kế toán xem/xuất (ACCOUNTING_VIEWER) chỉ có quyền đọc & xuất Excel, không có quyền ghi/sửa/xóa bảng lương (yêu cầu quyền Chủ tịch).",
      };
    }
    return {
      ok: false,
      status: 401,
      error: "Yêu cầu mã PIN Chủ tịch (x-chairman-pin) hoặc mã Kế toán xem/xuất (x-accounting-token) hợp lệ.",
    };
  }

  if (isRemoteRequest) {
    return {
      ok: false,
      status: 401,
      error:
        "BẢO MẬT BẮT BUỘC: Chặn truy cập/ghi sổ lương từ xa (Tunnel/Remote) khi chưa đặt CHAIRMAN_ACCESS_PIN trong .env.local.",
    };
  }

  if (declaredRole === "viewer" || declaredRole === "accounting_viewer") {
    if (mode === "READ") return { ok: true, status: 200, role: "ACCOUNTING_VIEWER" };
    return {
      ok: false,
      status: 403,
      role: "ACCOUNTING_VIEWER",
      error: "Vai trò Kế toán chỉ đọc (viewer) không được phép ghi/sửa/xóa sổ lương.",
    };
  }

  return { ok: true, status: 200, role: "CHAIRMAN" };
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

  // Single Source of Truth (ERR-003): ONLY genuinely live-executing workers & background chats count as WORKING!
  // Never infer WORKING from stale static JSON on disk when no process is actually executing.
  const liveWorkingMap = getLiveWorkingAgentsMap();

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
        liveWorkingMap.get(String(ag.id || "")) ||
        liveWorkingMap.get(empCode) ||
        (isDirector ? liveWorkingMap.get(`director:${d.id}`) : undefined);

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
        ...(ag.team_id ? { team_id: String(ag.team_id) } : {}),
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
  if (!fs.existsSync(enginePy)) {
    return { ok: true, stdout: "corporate_engine.py not present in groupRoot; JSON manifest synced directly." };
  }
  const args = [enginePy];
  if (withMarketing) args.push("--with-marketing");
  try {
    const { stdout } = await execFileAsync("python", args, { cwd: root, timeout: 40000 });
    return { ok: true, stdout };
  } catch (err: any) {
    return { ok: false, stdout: String(err?.message || err) };
  }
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
    knowledge_docs: 0,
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
        ag.employee_code || ag.id,
        ag.department_id || "",
        ag.display_name || ag.name || ag.id,
        ag.name || ag.display_name || ag.id,
        ag.job_title || ag.role || "AI Agent",
        ag.level || "Specialist",
        ag.team || "",
        ag.ai_provider || "google",
        ag.ai_model || "gemini-2.5-flash",
        ag.model_tier || `${ag.ai_provider || "google"} / ${ag.ai_model || "gemini-2.5-flash"}`,
        ag.status || "ACTIVE",
        ag.work_status || "WORKING",
        ag.task || "",
        ag.current_task || "",
        ag.avatar_color || "#0284c7",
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
        r.req_id || "",
        r.request_type || "REQUEST_HIRE",
        r.requesting_department || "",
        r.target_department ?? null,
        r.target_agent_id ?? null,
        r.requested_job_title || "",
        r.requested_level || "Specialist",
        r.preferred_provider || "google",
        r.preferred_model || "gemini-2.5-flash",
        Number(r.quantity || 1),
        r.justification || "",
        r.status || "PENDING",
        r.fulfilled_agent_id ?? null,
        r.fulfilled_employee_code ?? null,
        r.hr_note || "",
        r.created_at || nowStr(),
        r.processed_at ?? null,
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
       ON DUPLICATE KEY UPDATE title=VALUES(title), department=VALUES(department), severity=VALUES(severity), symptom=VALUES(symptom), root_cause=VALUES(root_cause), guardrail=VALUES(guardrail), status=VALUES(status)`,
      [e.id, e.title, e.department, e.severity || "HIGH", e.symptom || "", e.root_cause || "", e.guardrail || "", e.reusable_for_future_companies ? 1 : 0, e.status || "DISTILLED_ACTIVE"]
    );
  }

  for (const pb of playbooksReg.playbooks || []) {
    await pool.execute(
      `INSERT INTO proven_playbooks (id, name, owner_department, category, summary, expected_impact, reusable_for_future_companies, status)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)
       ON DUPLICATE KEY UPDATE name=VALUES(name), owner_department=VALUES(owner_department), category=VALUES(category), summary=VALUES(summary), expected_impact=VALUES(expected_impact), status=VALUES(status)`,
      [pb.id, pb.name, pb.owner_department, pb.category || "OPERATIONS", pb.summary || "", pb.expected_impact || "", pb.reusable_for_future_companies ? 1 : 0, pb.status || "PROVEN_BLUEPRINT"]
    );
  }

  // Mirror Rule_for_Agents/*.md & VISION_MISSION_PRODUCTS.md (Files = Source of Truth, MySQL = Read/Audit Mirror)
  try {
    const { syncKnowledgeDocsToMySql } = await import("./rules-service");
    const docSync = await syncKnowledgeDocsToMySql();
    counts.knowledge_docs = docSync.synced_count;
  } catch {}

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

  // V25-HIGH-06: Compute monotonic maxAgentNum across existing dept & HR IDs so deletions/transfers NEVER collide IDs!
  const codePrefix = String(dept.code || "AG").toUpperCase();
  const idRegex = new RegExp(`^${codePrefix.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}-AG-(\\d+)$`, "i");
  let maxAgentNum = 0;
  for (const existing of [...deptAgents, ...existingAll]) {
    const m = String(existing?.id || "").match(idRegex);
    if (m) maxAgentNum = Math.max(maxAgentNum, Number(m[1]));
  }
  const nextAgentId = `${codePrefix}-AG-${String(maxAgentNum + 1).padStart(3, "0")}`;

  const teamName = payload.team?.trim() || "Mở rộng";
  const matchedTeamDef = Array.isArray(manifest.teams_structure)
    ? manifest.teams_structure.find(
        (t: any) => String(t?.name || "").trim().toLowerCase() === teamName.toLowerCase()
      )
    : null;

  const newAgent: AgentRecord = {
    id: nextAgentId,
    employee_code: `NV-AI-${String(nextEmpNum).padStart(3, "0")}`,
    department_id: dept.id,
    department_name: dept.name,
    department_code: dept.code || "",
    display_name: payload.display_name.trim(),
    name: payload.codename.trim() || payload.display_name.trim().replace(/\s+/g, "_"),
    job_title: payload.job_title.trim(),
    role: payload.job_title.trim(),
    level: payload.level || "Specialist",
    team: teamName,
    ...(matchedTeamDef?.id ? { team_id: String(matchedTeamDef.id) } : {}),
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
  if (Array.isArray(manifest.employee_profiles)) {
    manifest.employee_profiles.push({
      agent_id: newAgent.id,
      employee_code: newAgent.employee_code,
      display_name: newAgent.display_name,
      job_title: newAgent.job_title,
      team: newAgent.team,
      ...(newAgent.team_id ? { team_id: newAgent.team_id } : {}),
      functions: newAgent.task,
      duties: newAgent.task,
      skills: [],
      ai_provider: newAgent.ai_provider,
      ai_model: newAgent.ai_model,
    });
  }
  manifest.updated_at = nowStr();
  writeJsonSafe(manifestPath, manifest);

  // Directly keep HR_AGENT_ROSTER_MASTER.json in sync even when corporate_engine.py is unavailable
  syncSingleAgentIntoHrMasterRoster(root, newAgent);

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

function syncSingleAgentIntoHrMasterRoster(root: string, agent: Record<string, any>): void {
  const hrRosterPath = path.join(root, "TỔNG GIÁM ĐỐC (CEO)", "PHÒNG NHÂN SỰ", "SAN-PHAM", "HR_AGENT_ROSTER_MASTER.json");
  // V26-HIGH-09: Bootstrap HR_AGENT_ROSTER_MASTER.json from all live manifests if the file doesn't exist yet!
  const hrDoc = fs.existsSync(hrRosterPath)
    ? readJsonSafe<Record<string, any>>(hrRosterPath, { agents: [] })
    : { agents: getAllAgentsMaster() };
  const prevAgents: any[] = Array.isArray(hrDoc.agents) ? hrDoc.agents : [];
  const nextAgents = prevAgents.filter(
    (a: any) => a?.id !== agent.id && !(agent.employee_code && a?.employee_code === agent.employee_code)
  );
  nextAgents.push({ ...agent });
  hrDoc.agents = nextAgents;
  hrDoc.total_agents = nextAgents.length;
  hrDoc.updated_at = nowStr();
  hrDoc.workforce_action_summary = {
    working: nextAgents.filter((a: any) => (a.work_status || "WORKING") === "WORKING").length,
    idle: nextAgents.filter((a: any) => a.work_status === "IDLE").length,
    on_break: nextAgents.filter((a: any) => a.work_status === "ON_BREAK").length,
    offline: nextAgents.filter((a: any) => a.work_status === "OFFLINE").length,
    paused: nextAgents.filter((a: any) => a.work_status === "PAUSED").length,
  };
  writeJsonSafe(hrRosterPath, hrDoc);
}

// V26-MED-03: Match by team name OR team id and return BOTH canonical `id` and `name` so passing a team_id canonicalizes `ag.team`!
function resolveTeamMatchFromManifest(
  manifest: Record<string, any>,
  teamNameOrId: string | undefined
): { id: string; name: string } | undefined {
  const raw = String(teamNameOrId || "").trim();
  if (!raw || !Array.isArray(manifest?.teams_structure)) return undefined;
  const lower = raw.toLowerCase();
  const matched = manifest.teams_structure.find(
    (t: any) =>
      String(t?.name || "").trim().toLowerCase() === lower ||
      String(t?.id || "").trim().toLowerCase() === lower
  );
  if (!matched?.id) return undefined;
  return {
    id: String(matched.id),
    name: String(matched.name || raw).trim() || raw,
  };
}

function buildCanonicalEmployeeProfile(
  ag: Record<string, any>,
  deptName: string,
  existing?: Record<string, any> | null
): Record<string, any> {
  const profile: Record<string, any> = {
    ...(existing || {}),
    agent_id: ag.id,
    employee_code: ag.employee_code,
    display_name: ag.display_name || ag.name,
    job_title: ag.job_title || ag.role || "Chuyên viên AI",
    team: ag.team || deptName,
    functions: existing?.functions || ag.functions || ag.task || ag.job_title || "",
    duties: existing?.duties || ag.duties || ag.task || "",
    skills: Array.isArray(existing?.skills) ? existing.skills : Array.isArray(ag.skills) ? ag.skills : [],
    ai_provider: ag.ai_provider || "google",
    ai_model: ag.ai_model || "gemini-2.5-flash",
  };
  if (ag.team_id) {
    profile.team_id = String(ag.team_id);
  } else {
    delete profile.team_id;
  }
  return profile;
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

  const ag: Record<string, any> = { ...sourceManifest.agents[agentIdx] };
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

  const isTransfer = Boolean(updates.target_department_id && updates.target_department_id !== sourceDept.id);
  let finalDept = sourceDept;

  // v2.6 Fix (P2 #7): Keep department_id/code/name, team_id, teams_structure.lead_agent_id,
  // employee_profiles, and HR_AGENT_ROSTER_MASTER.json 100% synchronized in BOTH MySQL & JSON_FALLBACK!
  if (isTransfer) {
    const targetDept = (cfg.departments_registry || []).find((d: any) => d.id === updates.target_department_id);
    if (!targetDept) throw new Error(`Không tìm thấy phòng chuyển đến '${updates.target_department_id}'`);
    const targetMp = path.join(root, targetDept.path, "department.manifest.json");
    const targetManifest = readJsonSafe<Record<string, any>>(targetMp, { agents: [] });
    const targetZone = targetManifest.office_3d_zone || { x: 0, z: 0, color: "#38bdf8", label: targetDept.name };
    const existingTargetAgents: any[] = Array.isArray(targetManifest.agents)
      ? targetManifest.agents.filter(
          (a: any) => a?.id !== ag.id && !(ag.employee_code && a?.employee_code === ag.employee_code)
        )
      : [];
    const newIdx = existingTargetAgents.length;
    const cols = newIdx >= 12 ? 6 : 4;

    ag.department_id = targetDept.id;
    ag.department_name = targetDept.name;
    ag.department_code = targetDept.code || "";
    const resolvedTargetTeam = resolveTeamMatchFromManifest(targetManifest, ag.team);
    if (resolvedTargetTeam) {
      ag.team = resolvedTargetTeam.name;
      ag.team_id = resolvedTargetTeam.id;
    } else {
      delete ag.team_id;
    }
    ag.avatar_color = targetZone.color || "#38bdf8";
    ag.desk_position = {
      x: Number((Number(targetZone.x || 0) + ((newIdx % cols) - (cols - 1) / 2) * 2.4).toFixed(2)),
      y: 0,
      z: Number((Number(targetZone.z || 0) + Math.floor(newIdx / cols) * 2.2).toFixed(2)),
      zone: targetZone.label || targetDept.name,
    };

    // Preserve any rich profile fields from source before removing from source manifest
    const prevSourceProfile = Array.isArray(sourceManifest.employee_profiles)
      ? sourceManifest.employee_profiles.find(
          (ep: any) => ep?.agent_id === ag.id || (ag.employee_code && ep?.employee_code === ag.employee_code)
        )
      : null;

    // 1. Cleanly remove transferred agent from source manifest (agents, employee_profiles, director_profile/orchestrator, teams_structure lead)
    sourceManifest.agents = (sourceManifest.agents || []).filter(
      (a: any) => a?.id !== ag.id && !(ag.employee_code && a?.employee_code === ag.employee_code)
    );
    if (Array.isArray(sourceManifest.employee_profiles)) {
      sourceManifest.employee_profiles = sourceManifest.employee_profiles.filter(
        (ep: any) => ep?.agent_id !== ag.id && !(ag.employee_code && ep?.employee_code === ag.employee_code)
      );
    }
    // V26-HIGH-09: If the transferred agent was the source department's director, clear stale director_profile/orchestrator links!
    if (
      sourceManifest.director_profile &&
      (sourceManifest.director_profile.agent_id === ag.id ||
        (ag.employee_code && sourceManifest.director_profile.employee_code === ag.employee_code))
    ) {
      const nextDir = (sourceManifest.agents || []).find((a: any) =>
        /director|giám đốc|trưởng phòng|trưởng ban|ceo|cmo|orchestrator/i.test(`${a.level || ""} ${a.job_title || ""}`)
      );
      if (nextDir) {
        sourceManifest.director_profile = {
          ...sourceManifest.director_profile,
          agent_id: nextDir.id,
          employee_code: nextDir.employee_code,
          display_name: nextDir.display_name || nextDir.name,
          job_title: nextDir.job_title || nextDir.role || `Giám đốc ${sourceDept.name}`,
          ai_provider: nextDir.ai_provider || "openai",
          ai_model: nextDir.ai_model || "gpt-5.4",
        };
      } else {
        delete sourceManifest.director_profile;
      }
    }
    if (
      sourceManifest.orchestrator &&
      ag.employee_code &&
      sourceManifest.orchestrator.employee_code === ag.employee_code
    ) {
      const nextDir = sourceManifest.director_profile;
      if (nextDir?.employee_code) {
        sourceManifest.orchestrator = {
          ...sourceManifest.orchestrator,
          name: `${nextDir.display_name} — ${nextDir.job_title}`,
          employee_code: nextDir.employee_code,
          provider: nextDir.ai_provider || sourceManifest.orchestrator.provider,
          model: nextDir.ai_model || sourceManifest.orchestrator.model,
        };
      } else {
        delete sourceManifest.orchestrator.employee_code;
      }
    }
    if (Array.isArray(sourceManifest.teams_structure)) {
      sourceManifest.teams_structure = sourceManifest.teams_structure.map((t: any) => {
        if (t?.lead_agent_id === ag.id) {
          const copy = { ...t };
          delete copy.lead_agent_id;
          return copy;
        }
        return t;
      });
    }
    sourceManifest.updated_at = nowStr();
    writeJsonSafe(sourceManifestPath, sourceManifest);

    // 2. Insert transferred agent into target manifest (agents + employee_profiles)
    targetManifest.agents = [...existingTargetAgents, ag];
    if (Array.isArray(targetManifest.employee_profiles)) {
      const cleanedTargetProfiles = targetManifest.employee_profiles.filter(
        (ep: any) => ep?.agent_id !== ag.id && !(ag.employee_code && ep?.employee_code === ag.employee_code)
      );
      cleanedTargetProfiles.push(buildCanonicalEmployeeProfile(ag, targetDept.name, prevSourceProfile));
      targetManifest.employee_profiles = cleanedTargetProfiles;
    }
    targetManifest.updated_at = nowStr();
    writeJsonSafe(targetMp, targetManifest);
    finalDept = targetDept;
  } else {
    ag.department_id = sourceDept.id;
    ag.department_name = sourceDept.name;
    ag.department_code = sourceDept.code || "";
    const resolvedSameDeptTeam = resolveTeamMatchFromManifest(sourceManifest, ag.team);
    if (resolvedSameDeptTeam) {
      ag.team = resolvedSameDeptTeam.name;
      ag.team_id = resolvedSameDeptTeam.id;
    } else if (Array.isArray(sourceManifest.teams_structure) && sourceManifest.teams_structure.length > 0) {
      delete ag.team_id;
    }

    sourceManifest.agents[agentIdx] = ag;

    // Clear stale lead_agent_id if this agent moved OUT of the team they previously led!
    if (Array.isArray(sourceManifest.teams_structure)) {
      sourceManifest.teams_structure = sourceManifest.teams_structure.map((t: any) => {
        if (t?.lead_agent_id !== ag.id) return t;
        const stillInTeam =
          (ag.team_id && t.id && String(ag.team_id) === String(t.id)) ||
          String(ag.team || "").trim().toLowerCase() === String(t.name || "").trim().toLowerCase();
        if (!stillInTeam) {
          const copy = { ...t };
          delete copy.lead_agent_id;
          return copy;
        }
        return t;
      });
    }

    // Keep director_profile / employee_profiles synchronized with updated team, team_id, title & model
    if (
      sourceManifest.director_profile &&
      (sourceManifest.director_profile.agent_id === ag.id ||
        (ag.employee_code && sourceManifest.director_profile.employee_code === ag.employee_code))
    ) {
      sourceManifest.director_profile = {
        ...sourceManifest.director_profile,
        display_name: ag.display_name || ag.name,
        job_title: ag.job_title || ag.role,
        ai_provider: ag.ai_provider,
        ai_model: ag.ai_model,
      };
    } else if (Array.isArray(sourceManifest.employee_profiles)) {
      const epIdx = sourceManifest.employee_profiles.findIndex(
        (ep: any) => ep?.agent_id === ag.id || (ag.employee_code && ep?.employee_code === ag.employee_code)
      );
      if (epIdx !== -1) {
        sourceManifest.employee_profiles[epIdx] = buildCanonicalEmployeeProfile(
          ag,
          sourceDept.name,
          sourceManifest.employee_profiles[epIdx]
        );
      } else {
        sourceManifest.employee_profiles.push(buildCanonicalEmployeeProfile(ag, sourceDept.name));
      }
    }

    sourceManifest.updated_at = nowStr();
    writeJsonSafe(sourceManifestPath, sourceManifest);
  }

  // Directly sync HR_AGENT_ROSTER_MASTER.json even when corporate_engine.py / MySQL are unavailable!
  syncSingleAgentIntoHrMasterRoster(root, {
    ...ag,
    department_id: finalDept.id,
    department_name: finalDept.name,
    department_code: finalDept.code || "",
  });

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
    ...(ag as AgentRecord),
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
  requested_team?: string | null;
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
  // V26-MED-04: Monotonic HR-REQ-* sequence (never collide with existing req_id after pruning!)
  let maxReqNum = 0;
  for (const r of list) {
    const m = String(r?.req_id || "").match(/HR-REQ-(\d+)/i);
    if (m) maxReqNum = Math.max(maxReqNum, Number(m[1]));
  }
  const nextNum = maxReqNum + 1;
  const reqType: RequisitionType = payload.request_type || "REQUEST_HIRE";
  const reqTeam = String(payload.requested_team || "").trim() || null;
  const isHire = reqType === "REQUEST_HIRE";
  const isTransferReq = reqType === "REQUEST_TRANSFER";
  const item: HrRequisition = {
    req_id: `HR-REQ-${String(nextNum).padStart(4, "0")}`,
    request_type: reqType,
    requesting_department: payload.requesting_department,
    // V26-R2-LOW-02: Only default target_department to requesting_department for REQUEST_HIRE / REQUEST_TRANSFER
    // so role/model change requisitions submitted by CEO/HR NEVER unintentionally transfer an agent!
    target_department: payload.target_department || (isHire || isTransferReq ? payload.requesting_department : null),
    target_agent_id: payload.target_agent_id || null,
    requested_job_title: (payload.requested_job_title || "").trim(),
    // V26-HIGH-09: Only populate default level/provider/model for REQUEST_HIRE so transfer/role-change requisitions
    // NEVER silently demote existing Lead/Director staff or downgrade GPT-5 -> Flash!
    requested_level: (payload.requested_level || "").trim() || (isHire ? "Specialist" : ""),
    requested_team: reqTeam,
    preferred_provider: (payload.preferred_provider || "").trim() || (isHire ? "google" : ""),
    preferred_model: (payload.preferred_model || "").trim() || (isHire ? "gemini-2.5-flash" : ""),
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

  // V26-HIGH-09: Freeze terminal requisition states (idempotent replay on same decision; reject contradictory state flips!)
  if (target.status === "FULFILLED") {
    if (decision === "FULFILL") {
      const existingAgent = target.fulfilled_agent_id
        ? getAllAgentsMaster().find((a) => a.id === target.fulfilled_agent_id) || null
        : null;
      return { requisition: target, agent: existingAgent };
    }
    throw new Error(`Phiếu yêu cầu nhân sự '${reqId}' đã ở trạng thái FULFILLED — không thể chuyển sang REJECTED.`);
  }
  if (target.status === "REJECTED") {
    if (decision === "REJECT") {
      return { requisition: target, agent: null };
    }
    throw new Error(`Phiếu yêu cầu nhân sự '${reqId}' đã bị REJECTED — không thể thực thi FULFILL.`);
  }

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
  const destDept = hrPayload.target_department_id || target.target_department || target.requesting_department;
  // v2.5 Fix (P2 HR Requisition): Inherit `requested_team` from requisition when HR fulfillment omits `team`!
  const inheritedTeam =
    String(hrPayload.team || "").trim() ||
    String(target.requested_team || "").trim() ||
    "Cấp phát theo HR Requisition";

  let noteProvider = "";
  let noteModel = "";

  if (target.request_type === "REQUEST_HIRE") {
    const provider = hrPayload.ai_provider?.trim() || target.preferred_provider?.trim() || "google";
    const model = hrPayload.ai_model?.trim() || target.preferred_model?.trim() || "gemini-2.5-flash";
    const title = hrPayload.job_title?.trim() || target.requested_job_title || "Chuyên viên AI";
    const level = hrPayload.level?.trim() || target.requested_level?.trim() || "Specialist";
    noteProvider = provider;
    noteModel = model;
    const autoName = hrPayload.display_name?.trim() || `Nhân sự ${target.req_id}`;
    affectedAgent = await hrHireAgent({
      department_id: destDept,
      display_name: autoName,
      codename: hrPayload.codename?.trim() || `${provider}_${model.replace(/[^a-z0-9]+/gi, "_")}_Agent`,
      job_title: title,
      level,
      team: inheritedTeam,
      ai_provider: provider,
      ai_model: model,
      model_tier: `${provider} / ${model}`,
      task: target.justification || title,
      work_status: hrPayload.work_status || "WORKING",
    });
  } else {
    // V26-HIGH-09: Non-hire requisitions MUST specify target_agent_id (NEVER silently mark FULFILLED as no-op!)
    if (!target.target_agent_id) {
      throw new Error(
        `Phiếu '${reqId}' (${target.request_type}) thiếu target_agent_id — không thể xác nhận FULFILLED khi chưa xác định nhân sự mục tiêu.`
      );
    }
    const explicitOrReqTeam =
      String(hrPayload.team || "").trim() || String(target.requested_team || "").trim() || undefined;
    const explicitTitle = hrPayload.job_title?.trim() || target.requested_job_title?.trim() || undefined;
    const explicitLevel = hrPayload.level?.trim() || target.requested_level?.trim() || undefined;
    const explicitProvider = hrPayload.ai_provider?.trim() || target.preferred_provider?.trim() || undefined;
    const explicitModel = hrPayload.ai_model?.trim() || target.preferred_model?.trim() || undefined;
    const explicitTargetDept =
      hrPayload.target_department_id?.trim() ||
      target.target_department?.trim() ||
      (target.request_type === "REQUEST_TRANSFER" ? destDept : undefined);
    affectedAgent = await hrUpdateAgent(target.target_agent_id, {
      ...(hrPayload.display_name?.trim() ? { display_name: hrPayload.display_name.trim() } : {}),
      ...(explicitTitle ? { job_title: explicitTitle } : {}),
      ...(explicitLevel ? { level: explicitLevel } : {}),
      ...(explicitOrReqTeam ? { team: explicitOrReqTeam } : {}),
      ...(explicitProvider ? { ai_provider: explicitProvider } : {}),
      ...(explicitModel ? { ai_model: explicitModel } : {}),
      ...(explicitProvider && explicitModel ? { model_tier: `${explicitProvider} / ${explicitModel}` } : {}),
      ...(explicitTargetDept ? { target_department_id: explicitTargetDept } : {}),
      ...(hrPayload.work_status ? { work_status: hrPayload.work_status } : {}),
      actor: `Phòng Nhân sự xử lý phiếu ${reqId}`,
    });
    noteProvider = affectedAgent.ai_provider;
    noteModel = affectedAgent.ai_model;
  }

  target.status = "FULFILLED";
  target.fulfilled_agent_id = affectedAgent?.id || null;
  target.fulfilled_employee_code = affectedAgent?.employee_code || null;
  target.hr_note =
    hrPayload.hr_note ||
    (affectedAgent
      ? `Phòng Nhân sự đã cập nhật/cấp mã ${affectedAgent.employee_code} (${affectedAgent.display_name} — ${affectedAgent.job_title}, ${noteProvider}/${noteModel}) bàn giao về ${destDept}.`
      : "Đã hoàn tất xử lý phiếu.");
  target.processed_at = nowStr();
  writeJsonSafe(reqPath, data);
  await syncAllToMySql();

  return { requisition: target, agent: affectedAgent };
}
