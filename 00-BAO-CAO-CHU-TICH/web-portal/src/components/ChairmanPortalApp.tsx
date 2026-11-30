"use client";

import React, { useCallback, useEffect, useState } from "react";
import VirtualOffice3D from "./VirtualOffice3D";
import type { ActivityLogEntry, AgentRecord, AiProviderInfo, DbStatus, DepartmentSummary, HrRequisition, RequisitionType, WorkStatus } from "@/lib/types";

type TabKey =
  | "executive"
  | "action"
  | "office3d"
  | "hr"
  | "departments"
  | "intervene"
  | "handoffs"
  | "knowledge"
  | "blueprint";

const WORK_STATUS_META: Record<WorkStatus, { label: string; cls: string }> = {
  WORKING: { label: "Đang làm việc", cls: "pill-working" },
  IDLE: { label: "Chờ việc", cls: "pill-idle" },
  ON_BREAK: { label: "Đang nghỉ", cls: "pill-break" },
  OFFLINE: { label: "Ngoại tuyến", cls: "pill-offline" },
  PAUSED: { label: "Tạm dừng", cls: "pill-err" },
};

export default function ChairmanPortalApp() {
  const [tab, setTab] = useState<TabKey>("executive");
  const [toast, setToast] = useState<{ msg: string; err?: boolean } | null>(null);
  const [busy, setBusy] = useState(false);

  const [dbStatus, setDbStatus] = useState<DbStatus | null>(null);
  const [execRep, setExecRep] = useState<any>(null);
  const [presets, setPresets] = useState<Record<string, any>>({});
  const [allAgents, setAllAgents] = useState<AgentRecord[]>([]);
  const [actionSummary, setActionSummary] = useState<any>(null);
  const [activityLogs, setActivityLogs] = useState<ActivityLogEntry[]>([]);
  const [providers, setProviders] = useState<AiProviderInfo[]>([]);
  const [requisitions, setRequisitions] = useState<HrRequisition[]>([]);

  // Filters for Action & HR
  const [actionDeptFilter, setActionDeptFilter] = useState("");
  const [actionStatusFilter, setActionStatusFilter] = useState("");
  const [actionSearch, setActionSearch] = useState("");
  const [hrDeptFilter, setHrDeptFilter] = useState("");
  const [hrProviderFilter, setHrProviderFilter] = useState("");
  const [hrSearch, setHrSearch] = useState("");

  // Department drill-down
  const [selectedDeptId, setSelectedDeptId] = useState("orch-nhan-su");
  const [deptDetail, setDeptDetail] = useState<any>(null);

  // Handoffs & Knowledge
  const [handoffsData, setHandoffsData] = useState<any>(null);
  const [knowledgeData, setKnowledgeData] = useState<any>(null);
  const [knowSubtab, setKnowSubtab] = useState<"vision" | "errors" | "playbooks">("vision");

  // Modals: HR Edit, HR Hire, Department Requisition Request, HR Process Requisition
  const [editingAgent, setEditingAgent] = useState<AgentRecord | null>(null);
  const [showHireModal, setShowHireModal] = useState(false);
  const [showReqModal, setShowReqModal] = useState(false);
  const [fulfillingReq, setFulfillingReq] = useState<HrRequisition | null>(null);
  const [fulfillForm, setFulfillForm] = useState({
    display_name: "",
    codename: "",
    job_title: "",
    level: "Specialist",
    ai_provider: "google",
    ai_model: "gemini-2.5-flash",
    work_status: "WORKING" as WorkStatus,
    target_department_id: "orch-marketing",
    hr_note: "",
  });
  const [reqForm, setReqForm] = useState({
    request_type: "REQUEST_HIRE" as RequisitionType,
    requesting_department: "orch-marketing",
    target_department: "orch-marketing",
    target_agent_id: "",
    requested_job_title: "",
    requested_level: "Specialist",
    preferred_provider: "google",
    preferred_model: "gemini-2.5-flash",
    quantity: 1,
    justification: "",
  });

  // Intervene form
  const [ivDept, setIvDept] = useState("orch-marketing");
  const [ivAgent, setIvAgent] = useState("");
  const [ivAction, setIvAction] = useState("DIRECTIVE");
  const [ivAdapter, setIvAdapter] = useState("local");
  const [ivMessage, setIvMessage] = useState("");
  const [dispatchResult, setDispatchResult] = useState<string>("");

  // Blueprint form
  const [bpName, setBpName] = useState("NextAI Studio 02");
  const [bpChairman, setBpChairman] = useState("Tony Phạm");
  const [bpPreset, setBpPreset] = useState("tech_media_ai");
  const [bpOutputDir, setBpOutputDir] = useState("");
  const [bpResult, setBpResult] = useState("");

  // Error / Playbook forms
  const [errForm, setErrForm] = useState({ title: "", department: "orch-ceo", severity: "HIGH", symptom: "", root_cause: "", guardrail: "" });
  const [pbForm, setPbForm] = useState({ name: "", owner_department: "orch-van-hanh-ho-tro", category: "OPERATIONS", summary: "", expected_impact: "" });

  // Hire form
  const [hireForm, setHireForm] = useState({
    department_id: "orch-marketing",
    display_name: "",
    codename: "",
    job_title: "",
    level: "Specialist",
    team: "Mở rộng chuyên sâu",
    ai_provider: "google",
    ai_model: "gemini-2.5-flash",
    model_tier: "google / gemini-2.5-flash",
    task: "",
    work_status: "WORKING" as WorkStatus,
  });

  const getModelsForProvider = (providerId: string) =>
    providers.find((p) => p.id === providerId)?.models || [];

  const notify = useCallback((msg: string, err = false) => {
    setToast({ msg, err });
    setTimeout(() => setToast(null), 4200);
  }, []);

  const loadAll = useCallback(async () => {
    try {
      const [ovRes, actRes, provRes, reqRes] = await Promise.all([
        fetch("/api/overview").then((r) => r.json()),
        fetch("/api/action").then((r) => r.json()),
        fetch("/api/providers").then((r) => r.json()),
        fetch("/api/hr/requisitions").then((r) => r.json()),
      ]);
      if (ovRes.ok) {
        setDbStatus(ovRes.db_status);
        setExecRep(ovRes.executive_report);
        setPresets(ovRes.industry_presets || {});
      }
      if (actRes.ok) {
        setAllAgents(actRes.agents || []);
        setActionSummary(actRes.summary || null);
        setActivityLogs(actRes.logs || []);
      }
      if (provRes.ok) setProviders(provRes.providers || []);
      if (reqRes.ok) setRequisitions(reqRes.requisitions || []);
    } catch (e: any) {
      notify(`Lỗi tải dữ liệu: ${e?.message || e}`, true);
    }
  }, [notify]);

  const loadDepartmentDetail = useCallback(async (deptId: string) => {
    setSelectedDeptId(deptId);
    try {
      const res = await fetch(`/api/departments/${encodeURIComponent(deptId)}`).then((r) => r.json());
      if (res.ok) setDeptDetail(res.department);
    } catch {}
  }, []);

  const loadHandoffs = useCallback(async () => {
    const res = await fetch("/api/handoffs").then((r) => r.json());
    if (res.ok) setHandoffsData(res);
  }, []);

  const loadKnowledge = useCallback(async () => {
    const res = await fetch("/api/knowledge").then((r) => r.json());
    if (res.ok) setKnowledgeData(res);
  }, []);

  useEffect(() => {
    loadAll();
    loadDepartmentDetail("orch-nhan-su");
  }, [loadAll, loadDepartmentDetail]);

  useEffect(() => {
    if (tab === "handoffs") loadHandoffs();
    if (tab === "knowledge") loadKnowledge();
  }, [tab, loadHandoffs, loadKnowledge]);

  const handleSync = async (runMarketing = false, initSchema = false) => {
    setBusy(true);
    try {
      const res = await fetch("/api/sync", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ run_marketing_runner: runMarketing, init_schema: initSchema }),
      }).then((r) => r.json());
      if (!res.ok) throw new Error(res.error);
      await loadAll();
      await loadDepartmentDetail(selectedDeptId);
      const dbTag = res.db_sync?.synced ? "MySQL LIVE (Đã đẩy DB!)" : "JSON Sync (MySQL đang tắt)";
      notify(`Đồng bộ 10 Orchestrators thành công · DB: ${dbTag}`);
    } catch (e: any) {
      notify(e?.message || "Lỗi đồng bộ", true);
    } finally {
      setBusy(false);
    }
  };

  const handleChangeWorkStatus = async (agentId: string, workStatus: WorkStatus) => {
    try {
      const res = await fetch("/api/action", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ agent_id: agentId, work_status: workStatus }),
      }).then((r) => r.json());
      if (!res.ok) throw new Error(res.error);
      notify(`Đã chuyển ${res.agent.display_name} (${res.agent.employee_code}) sang [${WORK_STATUS_META[workStatus].label}].`);
      await loadAll();
      await loadDepartmentDetail(selectedDeptId);
    } catch (e: any) {
      notify(e?.message || "Lỗi cập nhật trạng thái", true);
    }
  };

  const handleSaveHrEdit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!editingAgent) return;
    setBusy(true);
    try {
      const res = await fetch(`/api/hr/agents/${encodeURIComponent(editingAgent.id)}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          display_name: editingAgent.display_name,
          codename: editingAgent.name,
          job_title: editingAgent.job_title,
          level: editingAgent.level,
          team: editingAgent.team,
          ai_provider: editingAgent.ai_provider,
          ai_model: editingAgent.ai_model,
          model_tier: `${editingAgent.ai_provider} / ${editingAgent.ai_model}`,
          current_task: editingAgent.current_task,
          work_status: editingAgent.work_status,
          target_department_id: editingAgent.department_id,
          actor: "Phòng Nhân sự (orch-nhan-su) & Chủ tịch",
        }),
      }).then((r) => r.json());
      if (!res.ok) throw new Error(res.error);
      notify(`Phòng Nhân sự đã cập nhật hồ sơ '${res.agent.display_name}' (${res.agent.job_title}).`);
      setEditingAgent(null);
      await loadAll();
      await loadDepartmentDetail(selectedDeptId);
    } catch (err: any) {
      notify(err?.message || "Lỗi lưu hồ sơ HR", true);
    } finally {
      setBusy(false);
    }
  };

  const handleHireSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    try {
      const res = await fetch("/api/hr/roster", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(hireForm),
      }).then((r) => r.json());
      if (!res.ok) throw new Error(res.error);
      notify(`Phòng Nhân sự đã tuyển mới ${res.agent.employee_code} — ${res.agent.display_name} (${res.agent.job_title}).`);
      setShowHireModal(false);
      setHireForm({ ...hireForm, display_name: "", codename: "", job_title: "", task: "" });
      await loadAll();
      await loadDepartmentDetail(selectedDeptId);
    } catch (err: any) {
      notify(err?.message || "Lỗi tuyển nhân sự AI", true);
    } finally {
      setBusy(false);
    }
  };

  const handleSubmitRequisition = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    try {
      const res = await fetch("/api/hr/requisitions", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(reqForm),
      }).then((r) => r.json());
      if (!res.ok) throw new Error(res.error);
      notify(`Đã gửi phiếu ${res.requisition.req_id} sang PHÒNG NHÂN SỰ chờ cấp mã NV & bổ nhiệm.`);
      setShowReqModal(false);
      setReqForm({ ...reqForm, requested_job_title: "", justification: "", target_agent_id: "" });
      await loadAll();
    } catch (err: any) {
      notify(err?.message || "Lỗi gửi yêu cầu nhân sự", true);
    } finally {
      setBusy(false);
    }
  };

  const openFulfillModal = (r: HrRequisition) => {
    setFulfillingReq(r);
    setFulfillForm({
      display_name: "",
      codename: `${r.preferred_provider || "google"}_${(r.preferred_model || "agent").replace(/[^a-z0-9]+/gi, "_")}`,
      job_title: r.requested_job_title,
      level: r.requested_level || "Specialist",
      ai_provider: r.preferred_provider || "google",
      ai_model: r.preferred_model || "gemini-2.5-flash",
      work_status: "WORKING",
      target_department_id: r.target_department || r.requesting_department,
      hr_note: "",
    });
  };

  const handleProcessRequisition = async (reqId: string, decision: "FULFILL" | "REJECT") => {
    setBusy(true);
    try {
      const payload =
        decision === "REJECT"
          ? { decision: "REJECT", hr_note: window.prompt("Lý do Phòng Nhân sự từ chối phiếu:", "Chưa đủ chỉ tiêu ngân sách") || "Từ chối" }
          : { decision: "FULFILL", ...fulfillForm };
      const res = await fetch(`/api/hr/requisitions/${encodeURIComponent(reqId)}/process`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      }).then((r) => r.json());
      if (!res.ok) throw new Error(res.error);
      notify(
        decision === "FULFILL"
          ? `Phòng Nhân sự đã cấp mã ${res.agent?.employee_code || ""} (${res.agent?.display_name || ""}) bàn giao về ${res.agent?.department_name || ""}!`
          : `Đã từ chối phiếu ${reqId}.`
      );
      setFulfillingReq(null);
      await loadAll();
      await loadDepartmentDetail(selectedDeptId);
    } catch (err: any) {
      notify(err?.message || "Lỗi xử lý phiếu nhân sự", true);
    } finally {
      setBusy(false);
    }
  };

  const handleInterveneSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    try {
      const res = await fetch("/api/intervene", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          department_id: ivDept,
          agent_id: ivAgent || null,
          action: ivAction,
          adapter: ivAdapter,
          message: ivMessage,
        }),
      }).then((r) => r.json());
      if (!res.ok) throw new Error(res.error);
      setDispatchResult(JSON.stringify(res, null, 2));
      notify(`Đã gửi lệnh [${ivAction}] qua kênh ${ivAdapter} (${res.dispatch?.dispatch_status}).`);
      await loadAll();
      await loadDepartmentDetail(selectedDeptId);
    } catch (err: any) {
      notify(err?.message || "Lỗi can thiệp", true);
    } finally {
      setBusy(false);
    }
  };

  const handleEscalationDecision = async (escId: string, decision: "APPROVED" | "REJECTED") => {
    const note = window.prompt(`Nhập ghi chú của Chủ tịch cho ${escId} (${decision}):`, "") ?? "";
    setBusy(true);
    try {
      const res = await fetch("/api/escalations", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ escalation_id: escId, decision, note }),
      }).then((r) => r.json());
      if (!res.ok) throw new Error(res.error);
      notify(`Đã ${decision} yêu cầu ${escId}.`);
      await loadAll();
    } catch (err: any) {
      notify(err?.message || "Lỗi duyệt Escalation", true);
    } finally {
      setBusy(false);
    }
  };

  const jumpIntervene = (deptId: string, agentId = "") => {
    setIvDept(deptId);
    setIvAgent(agentId);
    setTab("intervene");
  };

  const departments: DepartmentSummary[] = execRep?.department_reports_summary || [];
  const k = execRep?.executive_kpis || {};

  const filteredActionAgents = allAgents.filter((a) => {
    if (actionDeptFilter && a.department_id !== actionDeptFilter) return false;
    if (actionStatusFilter === "RESTING" && !["ON_BREAK", "OFFLINE", "PAUSED"].includes(a.work_status)) return false;
    if (actionStatusFilter && actionStatusFilter !== "RESTING" && a.work_status !== actionStatusFilter) return false;
    if (actionSearch.trim()) {
      const q = actionSearch.toLowerCase();
      if (!`${a.employee_code} ${a.display_name} ${a.name} ${a.job_title} ${a.department_name} ${a.current_task}`.toLowerCase().includes(q)) return false;
    }
    return true;
  });

  const filteredHrAgents = allAgents.filter((a) => {
    if (hrDeptFilter && a.department_id !== hrDeptFilter) return false;
    if (hrProviderFilter && a.ai_provider !== hrProviderFilter) return false;
    if (hrSearch.trim()) {
      const q = hrSearch.toLowerCase();
      if (!`${a.employee_code} ${a.id} ${a.display_name} ${a.name} ${a.job_title} ${a.level} ${a.department_name} ${a.team} ${a.ai_provider} ${a.ai_model}`.toLowerCase().includes(q)) return false;
    }
    return true;
  });

  const pendingReqs = requisitions.filter((r) => r.status === "PENDING");

  const tabTitles: Record<TabKey, string> = {
    executive: "👑 Báo Cáo Điều Hành Riêng Của Chủ Tịch",
    action: "⚡ Mục Action — Trạng Thái Nhân Sự Đang Làm Việc / Đang Nghỉ",
    office3d: "🧊 Văn Phòng 3D Ảo Tập Đoàn NextAI (Interactive Three.js)",
    hr: "👥 Phòng Nhân Sự — Sổ Bộ, Đặt Tên & Bổ Nhiệm Chức Vụ AI Agents",
    departments: "🏢 Sơ Đồ 10 Orchestrators & Báo Cáo Riêng Từng Phòng Ban",
    intervene: "🎯 Can Thiệp Tức Thời Đa Kênh (Web / ao / paseo / CLI)",
    handoffs: "🔗 Liên Thông Liên Phòng Ban (CT-01..CT-08 — Không Dẫm Chân)",
    knowledge: "🧠 Hệ Thống Thông Tin Chung & Chưng Cất Lỗi / Quy Trình",
    blueprint: "🏭 Nhà Máy Nhân Bản Công Ty Mẫu 1 Người",
  };

  return (
    <div className="app-shell">
      <aside className="sidebar">
        <div className="brand-box">
          <div className="brand-logo">N</div>
          <div>
            <div className="brand-name">{execRep?.company_name || "NextAI"}</div>
            <div className="brand-sub">Next.js · Node · MySQL · 3D</div>
          </div>
        </div>

        <div className="chairman-chip">
          <span className="dot-live" />
          <div>
            <div className="chairman-label">CHỦ TỊCH TẬP ĐOÀN</div>
            <div className="chairman-name">{execRep?.chairman?.name || "Tony Phạm"}</div>
          </div>
        </div>

        <div className="db-chip">
          <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: 4 }}>
            <b>MySQL Database</b>
            <span className={`pill ${dbStatus?.connected ? "pill-working" : "pill-idle"}`}>
              {dbStatus?.connected ? "LIVE" : "STANDBY"}
            </span>
          </div>
          <div className="muted" style={{ fontSize: "0.73rem" }}>
            {dbStatus?.connected
              ? `${dbStatus.host}:${dbStatus.port}/${dbStatus.database}`
              : "JSON Fallback · Chạy docker compose up -d để bật MySQL"}
          </div>
        </div>

        <nav className="nav-menu">
          <button className={`nav-btn ${tab === "executive" ? "active" : ""}`} onClick={() => setTab("executive")}>
            <span>👑 Báo Cáo Chủ Tịch</span>
          </button>
          <button className={`nav-btn ${tab === "action" ? "active" : ""}`} onClick={() => setTab("action")}>
            <span>⚡ Action (Làm / Nghỉ)</span>
            <span className="pill pill-working">{actionSummary?.working ?? 0}</span>
          </button>
          <button className={`nav-btn ${tab === "office3d" ? "active" : ""}`} onClick={() => setTab("office3d")}>
            <span>🧊 Văn Phòng 3D Ảo</span>
            <span className="pill pill-info">3D</span>
          </button>
          <button className={`nav-btn ${tab === "hr" ? "active" : ""}`} onClick={() => setTab("hr")}>
            <span>👥 Phòng Nhân Sự</span>
            <span className={`pill ${pendingReqs.length > 0 ? "pill-idle" : "pill-info"}`}>
              {pendingReqs.length > 0 ? `${pendingReqs.length} phiếu` : allAgents.length}
            </span>
          </button>
          <button className={`nav-btn ${tab === "departments" ? "active" : ""}`} onClick={() => setTab("departments")}>
            <span>🏢 10 Phòng / Khối</span>
          </button>
          <button className={`nav-btn ${tab === "intervene" ? "active" : ""}`} onClick={() => setTab("intervene")}>
            <span>🎯 Can Thiệp Đa Kênh</span>
          </button>
          <button className={`nav-btn ${tab === "handoffs" ? "active" : ""}`} onClick={() => setTab("handoffs")}>
            <span>🔗 Liên Thông Phòng</span>
          </button>
          <button className={`nav-btn ${tab === "knowledge" ? "active" : ""}`} onClick={() => setTab("knowledge")}>
            <span>🧠 Thông Tin &amp; Chưng Cất</span>
          </button>
          <button className={`nav-btn ${tab === "blueprint" ? "active" : ""}`} onClick={() => setTab("blueprint")}>
            <span>🏭 Nhân Bản Công Ty</span>
          </button>
        </nav>

        <div className="sidebar-section-title">10 ORCHESTRATORS</div>
        <div className="quick-dept-list">
          {departments.map((d) => (
            <button
              key={d.department_id}
              className="quick-dept-item"
              onClick={() => {
                setTab("departments");
                loadDepartmentDetail(d.department_id);
              }}
            >
              <span>{d.parent_id === "orch-ceo" ? "↳ " : ""}{d.department_name}</span>
              <span className="quick-dept-count">{d.agents_summary.total}</span>
            </button>
          ))}
        </div>
      </aside>

      <main className="main-area">
        <header className="topbar">
          <div>
            <h1>{tabTitles[tab]}</h1>
            <div className="topbar-meta">
              {execRep?.legal_display_name || "Tập đoàn NextAI"} · {k.total_orchestrators ?? 10} Orchestrators ·{" "}
              <b style={{ color: "#34d399" }}>{actionSummary?.working ?? 0} đang làm</b> ·{" "}
              <b style={{ color: "#c084fc" }}>{actionSummary?.resting_total ?? 0} đang nghỉ/dừng</b> · Cloudflare Tunnel Ready
            </div>
          </div>
          <div className="topbar-actions">
            <button className="btn btn-secondary" disabled={busy} onClick={() => handleSync(false, false)}>
              ⟳ Đồng Bộ &amp; Đẩy MySQL
            </button>
            <button className="btn btn-primary" disabled={busy} onClick={() => handleSync(true, false)}>
              ▶ Chạy Marketing + Đồng Bộ
            </button>
          </div>
        </header>

        {toast && (
          <div className="toast" style={{ borderColor: toast.err ? "#ef4444" : "#38bdf8" }}>
            {toast.msg}
          </div>
        )}

        {/* TAB 1: EXECUTIVE CHAIRMAN REPORT */}
        {tab === "executive" && (
          <>
            <div className="kpi-grid">
              <div className="kpi-card">
                <div className="kpi-label">Orchestrators</div>
                <div className="kpi-value">{k.active_orchestrators ?? 0}/{k.total_orchestrators ?? 10}</div>
                <div className="kpi-sub">Bao gồm Phòng Nhân sự độc lập</div>
              </div>
              <div className="kpi-card">
                <div className="kpi-label">Đang Làm Việc</div>
                <div className="kpi-value" style={{ color: "#34d399" }}>{actionSummary?.working ?? 0}</div>
                <div className="kpi-sub">Trên tổng {actionSummary?.total ?? 0} AI Agents</div>
              </div>
              <div className="kpi-card">
                <div className="kpi-label">Đang Nghỉ / Chờ</div>
                <div className="kpi-value" style={{ color: "#c084fc" }}>
                  {(actionSummary?.resting_total ?? 0) + (actionSummary?.idle ?? 0)}
                </div>
                <div className="kpi-sub">{actionSummary?.idle ?? 0} chờ việc · {actionSummary?.on_break ?? 0} nghỉ</div>
              </div>
              <div className="kpi-card">
                <div className="kpi-label">KPI Tập Đoàn TB</div>
                <div className="kpi-value">{k.group_kpi_avg_pct ?? 0}%</div>
                <div className="kpi-sub">Phân bổ xuống 10 phòng</div>
              </div>
              <div className="kpi-card">
                <div className="kpi-label">Ban Giám Sát</div>
                <div className="kpi-value" style={{ fontSize: "1.15rem" }}>{k.audit_verdict || "—"}</div>
                <div className="kpi-sub">{k.audit_findings_count ?? 0} điểm lưu ý</div>
              </div>
              <div className="kpi-card">
                <div className="kpi-label">Tri Thức Chưng Cất</div>
                <div className="kpi-value">{k.distilled_errors_count ?? 0} / {k.proven_playbooks_count ?? 0}</div>
                <div className="kpi-sub">Lỗi cấm lặp / Quy trình mẫu</div>
              </div>
            </div>

            <div className="card card-accent-blue">
              <div className="card-head">
                <h2>🌐 Hạ Tầng Webserver &amp; MySQL DB (Sẵn Sàng Cloudflare Tunnel)</h2>
                <div className="btn-row">
                  <span className={`pill ${dbStatus?.connected ? "pill-working" : "pill-idle"}`}>
                    {dbStatus?.connected ? "MySQL 8.x LIVE" : "MySQL STANDBY (JSON Fallback)"}
                  </span>
                  <button className="btn btn-secondary btn-sm" disabled={busy} onClick={() => handleSync(false, true)}>
                    🗄️ Khởi Tạo Schema &amp; Đẩy MySQL
                  </button>
                </div>
              </div>
              <div className="muted">
                {dbStatus?.detail} · Hướng dẫn trỏ domain Cloudflare Tunnel: <code>00-BAO-CAO-CHU-TICH/web-portal/cloudflare/HUONG_DAN_CLOUDFLARE_TUNNEL.md</code>
              </div>
            </div>

            <div className="grid-2">
              <div className="card card-accent-red">
                <div className="card-head">
                  <h2>🚨 Escalations Chờ Chủ Tịch Quyết</h2>
                  <span className="pill pill-idle">{k.pending_escalations ?? 0} chờ duyệt</span>
                </div>
                {(execRep?.escalations || []).map((e: any) => (
                  <div className="item-box" key={e.escalation_id}>
                    <div className="item-box-head">
                      <div><code>{e.escalation_id}</code> <b>{e.title || e.from_agent}</b></div>
                      <span className={`pill ${e.status === "APPROVED" ? "pill-working" : e.status === "REJECTED" ? "pill-err" : "pill-idle"}`}>{e.status}</span>
                    </div>
                    <div className="muted">{e.from_agent}</div>
                    <div style={{ margin: "6px 0" }}>{e.question}</div>
                    <div className="btn-row">
                      <button className="btn btn-success btn-sm" onClick={() => handleEscalationDecision(e.escalation_id, "APPROVED")}>✓ APPROVE</button>
                      <button className="btn btn-danger btn-sm" onClick={() => handleEscalationDecision(e.escalation_id, "REJECTED")}>✕ REJECT</button>
                      <button className="btn btn-secondary btn-sm" onClick={() => jumpIntervene(e.from_department)}>⚡ Can thiệp</button>
                    </div>
                  </div>
                ))}
              </div>

              <div className="card card-accent-amber">
                <div className="card-head">
                  <h2>🛡️ Báo Cáo Kiểm Toán Độc Lập (Ban Giám Sát)</h2>
                  <span className="pill pill-info">{execRep?.independent_audit?.overall_verdict}</span>
                </div>
                {(execRep?.independent_audit?.checks_passed || []).map((c: string, i: number) => (
                  <div key={i} style={{ color: "#86efac", fontSize: "0.82rem", marginBottom: 4 }}>✓ {c}</div>
                ))}
                {(execRep?.independent_audit?.findings || []).map((f: any) => (
                  <div className="item-box" key={f.audit_id} style={{ marginTop: 8 }}>
                    <div className="item-box-head">
                      <b>{f.title}</b>
                      <span className={`pill ${f.severity === "CRITICAL" || f.severity === "HIGH" ? "pill-err" : "pill-idle"}`}>{f.severity}</span>
                    </div>
                    <div className="muted">{(f.details || []).join(" · ")}</div>
                  </div>
                ))}
              </div>
            </div>

            <div className="card">
              <h2>📊 KPI Tập Đoàn Phân Bổ Xuống Các Phòng</h2>
              {(execRep?.group_kpis || []).map((gk: any) => {
                const pct = Math.min(100, Math.round((Number(gk.current || 0) / Number(gk.target || 1)) * 100));
                return (
                  <div className="item-box" key={gk.id}>
                    <div className="item-box-head">
                      <div><code>{gk.id}</code> <b>{gk.name}</b> <span className="muted">({gk.owner_department})</span></div>
                      <div><b>{gk.current}/{gk.target} {gk.unit}</b></div>
                    </div>
                    <div className="progress-track"><div className="progress-fill" style={{ width: `${pct}%` }} /></div>
                  </div>
                );
              })}
            </div>
          </>
        )}

        {/* TAB 2: ACTION — LIVE WORKING / RESTING STAFF */}
        {tab === "action" && (
          <>
            <div className="kpi-grid">
              <div className="kpi-card" style={{ borderTop: "3px solid #10b981" }}>
                <div className="kpi-label">🟢 Đang Làm Việc (WORKING)</div>
                <div className="kpi-value" style={{ color: "#34d399" }}>{actionSummary?.working ?? 0}</div>
                <div className="kpi-sub">Đang xử lý tác vụ thực tế</div>
              </div>
              <div className="kpi-card" style={{ borderTop: "3px solid #f59e0b" }}>
                <div className="kpi-label">🟡 Chờ Việc (IDLE)</div>
                <div className="kpi-value" style={{ color: "#fbbf24" }}>{actionSummary?.idle ?? 0}</div>
                <div className="kpi-sub">Sẵn sàng nhận lệnh ngay</div>
              </div>
              <div className="kpi-card" style={{ borderTop: "3px solid #a855f7" }}>
                <div className="kpi-label">🟣 Đang Nghỉ (ON_BREAK)</div>
                <div className="kpi-value" style={{ color: "#c084fc" }}>{actionSummary?.on_break ?? 0}</div>
                <div className="kpi-sub">Nghỉ ca tiết kiệm token</div>
              </div>
              <div className="kpi-card" style={{ borderTop: "3px solid #64748b" }}>
                <div className="kpi-label">⚪ Ngoại Tuyến (OFFLINE)</div>
                <div className="kpi-value" style={{ color: "#cbd5e1" }}>{actionSummary?.offline ?? 0}</div>
                <div className="kpi-sub">Tắt ca hoàn toàn</div>
              </div>
              <div className="kpi-card" style={{ borderTop: "3px solid #ef4444" }}>
                <div className="kpi-label">🔴 Tạm Dừng (PAUSED)</div>
                <div className="kpi-value" style={{ color: "#f87171" }}>{actionSummary?.paused ?? 0}</div>
                <div className="kpi-sub">Dừng theo lệnh Chủ tịch</div>
              </div>
            </div>

            <div className="card">
              <div className="card-head">
                <h2>⚡ Bảng Giám Sát Action Thời Gian Thực ({filteredActionAgents.length}/{allAgents.length} nhân sự)</h2>
                <div className="btn-row">
                  <select value={actionStatusFilter} onChange={(e) => setActionStatusFilter(e.target.value)}>
                    <option value="">Tất cả trạng thái</option>
                    <option value="WORKING">🟢 Chỉ Đang làm việc</option>
                    <option value="IDLE">🟡 Chỉ Chờ việc</option>
                    <option value="RESTING">🟣 Đang nghỉ / Ngoại tuyến / Tạm dừng</option>
                    <option value="ON_BREAK">☕ Đang nghỉ (ON_BREAK)</option>
                    <option value="OFFLINE">⚪ Ngoại tuyến (OFFLINE)</option>
                    <option value="PAUSED">🔴 Tạm dừng (PAUSED)</option>
                  </select>
                  <select value={actionDeptFilter} onChange={(e) => setActionDeptFilter(e.target.value)}>
                    <option value="">Tất cả 10 phòng ban</option>
                    {departments.map((d) => (
                      <option key={d.department_id} value={d.department_id}>{d.department_name}</option>
                    ))}
                  </select>
                  <input placeholder="Tìm tên nhân sự, chức vụ, việc đang làm..." value={actionSearch} onChange={(e) => setActionSearch(e.target.value)} />
                  <button className="btn btn-primary btn-sm" onClick={() => setTab("office3d")}>🧊 Xem Trên Văn Phòng 3D</button>
                </div>
              </div>

              <div className="action-card-grid">
                {filteredActionAgents.map((a) => {
                  const meta = WORK_STATUS_META[a.work_status] || WORK_STATUS_META.WORKING;
                  return (
                    <div key={a.id} className={`agent-action-card st-${a.work_status}`}>
                      <div>
                        <div className="item-box-head">
                          <div>
                            <code>{a.employee_code}</code> <b>{a.display_name}</b>
                          </div>
                          <span className={`pill ${meta.cls}`}>
                            <span className={`pulse-dot ${a.work_status === "WORKING" ? "animate" : ""}`} />
                            {meta.label}
                          </span>
                        </div>
                        <div className="muted" style={{ fontSize: "0.8rem" }}>
                          {a.job_title} · <b>{a.department_name}</b>
                        </div>
                        <div style={{ marginTop: 6, fontSize: "0.82rem", color: "#e2e8f0" }}>
                          📌 {a.current_task || a.task}
                        </div>
                      </div>
                      <div className="btn-row">
                        <button className="btn btn-success btn-sm" onClick={() => handleChangeWorkStatus(a.id, "WORKING")}>▶ Làm việc</button>
                        <button className="btn btn-warn btn-sm" onClick={() => handleChangeWorkStatus(a.id, "ON_BREAK")}>☕ Nghỉ</button>
                        <button className="btn btn-danger btn-sm" onClick={() => handleChangeWorkStatus(a.id, "PAUSED")}>⏸ Dừng</button>
                        <button className="btn btn-secondary btn-sm" onClick={() => setEditingAgent(a)}>✏️ HR</button>
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>

            <div className="card">
              <h2>🕒 Nhật Ký Biến Động Action Gần Đây (Đồng Bộ MySQL `agent_activity_logs`)</h2>
              {activityLogs.length === 0 ? (
                <p className="muted">Chưa có biến động mới trong phiên này. Bấm nút Làm việc / Nghỉ / Dừng ở trên để ghi nhận trực tiếp.</p>
              ) : (
                activityLogs.slice(0, 15).map((l, idx) => (
                  <div className="item-box" key={idx}>
                    <div className="item-box-head">
                      <div><code>{l.employee_code}</code> <b>{l.display_name || l.agent_id}</b> ({l.department_name || l.department_id})</div>
                      <div>
                        <span className="pill pill-offline">{l.previous_status}</span> ➔ <span className="pill pill-info">{l.new_status}</span>
                      </div>
                    </div>
                    <div>{l.action_note}</div>
                    <div className="muted">{l.created_at} · Thực hiện bởi: {l.actor}</div>
                  </div>
                ))
              )}
            </div>
          </>
        )}

        {/* TAB 3: VIRTUAL 3D OFFICE */}
        {tab === "office3d" && (
          <div className="card card-accent-blue">
            <div className="card-head">
              <div>
                <h2>🧊 Văn Phòng 3D Ảo Tập Đoàn NextAI ({allAgents.length} Nhân Sự AI Tại 10 Khu Phòng Ban)</h2>
                <div className="muted">Mỗi bàn làm việc đồng bộ trực tiếp tọa độ 3D từ Phòng Nhân sự &amp; đèn trạng thái thực từ mục Action.</div>
              </div>
              <button className="btn btn-success btn-sm" onClick={() => setShowHireModal(true)}>➕ Tuyển Thêm Nhân Sự Vào Văn Phòng 3D</button>
            </div>
            <VirtualOffice3D
              agents={allAgents}
              onChangeWorkStatus={handleChangeWorkStatus}
              onOpenHrEdit={(ag) => setEditingAgent(ag)}
              onJumpIntervene={jumpIntervene}
            />
          </div>
        )}

        {/* TAB 4: PHÒNG NHÂN SỰ (HR CONTROL CENTER + REQUISITIONS + MULTI-MODEL) */}
        {tab === "hr" && (
          <>
            <div className="card card-accent-amber">
              <div className="card-head">
                <div>
                  <h2>📥 Phiếu Yêu Cầu Nhân Sự Từ Các Orchestrator Phòng Ban (Hợp đồng `CT-08`)</h2>
                  <div className="muted">Orchestrator phòng ban gửi phiếu xin cấp người / bổ nhiệm / điều chuyển ➔ Phòng Nhân sự trực tiếp cấp mã NV, đặt tên, gán Model AI &amp; theo dõi Action.</div>
                </div>
                <div className="btn-row">
                  <span className={`pill ${pendingReqs.length > 0 ? "pill-idle" : "pill-working"}`}>{pendingReqs.length} phiếu chờ xử lý</span>
                  <button className="btn btn-secondary btn-sm" onClick={() => setShowReqModal(true)}>📩 Tạo Phiếu Yêu Cầu Từ Phòng Ban</button>
                </div>
              </div>
              {requisitions.length === 0 ? (
                <p className="muted">Chưa có phiếu yêu cầu nhân sự nào.</p>
              ) : (
                requisitions.map((r) => (
                  <div className="item-box" key={r.req_id}>
                    <div className="item-box-head">
                      <div>
                        <code>{r.req_id}</code> <span className="pill pill-info">{r.request_type}</span>{" "}
                        <b>{r.requested_job_title}</b> ({r.requested_level})
                      </div>
                      <span className={`pill ${r.status === "FULFILLED" ? "pill-working" : r.status === "REJECTED" ? "pill-err" : "pill-idle"}`}>{r.status}</span>
                    </div>
                    <div className="muted">
                      Phòng yêu cầu: <b>{r.requesting_department}</b> · Model đề xuất: <code>{r.preferred_provider} / {r.preferred_model}</code> · Ngày gửi: {r.created_at}
                    </div>
                    <div style={{ margin: "5px 0" }}>{r.justification}</div>
                    {r.hr_note && <div style={{ color: "#86efac", fontSize: "0.82rem" }}>📝 Phòng Nhân sự: {r.hr_note}</div>}
                    {r.status === "PENDING" && (
                      <div className="btn-row" style={{ marginTop: 8 }}>
                        <button className="btn btn-success btn-sm" onClick={() => openFulfillModal(r)}>✓ Phòng Nhân Sự Cấp Mã NV, Đặt Tên &amp; Bổ Nhiệm</button>
                        <button className="btn btn-danger btn-sm" onClick={() => handleProcessRequisition(r.req_id, "REJECT")}>✕ Từ Chối</button>
                      </div>
                    )}
                  </div>
                ))
              )}
            </div>

            <div className="card card-accent-blue">
              <div className="card-head">
                <h2>🤖 Phân Bổ Hệ Sinh Thái Đa-Model Dùng Chung ({providers.length} Nhà Cung Cấp)</h2>
                <span className="muted">Cấu hình chung: <code>ai_providers_registry.json</code></span>
              </div>
              <div className="btn-row">
                <button className={`btn btn-sm ${hrProviderFilter === "" ? "btn-primary" : "btn-secondary"}`} onClick={() => setHrProviderFilter("")}>
                  Tất cả ({allAgents.length})
                </button>
                {providers.map((p) => {
                  const cnt = allAgents.filter((a) => a.ai_provider === p.id).length;
                  return (
                    <button
                      key={p.id}
                      className={`btn btn-sm ${hrProviderFilter === p.id ? "btn-primary" : "btn-secondary"}`}
                      onClick={() => setHrProviderFilter(p.id)}
                    >
                      {p.name} ({cnt})
                    </button>
                  );
                })}
              </div>
            </div>

            <div className="card card-accent-pink">
              <div className="card-head">
                <div>
                  <h2>👥 Sổ Bộ Nhân Sự AI Toàn Tập Đoàn (`HR_AGENT_ROSTER_MASTER.json`)</h2>
                  <div className="muted">Hiển thị {filteredHrAgents.length}/{allAgents.length} nhân sự — Không giới hạn số lượng.</div>
                </div>
                <div className="btn-row">
                  <select value={hrDeptFilter} onChange={(e) => setHrDeptFilter(e.target.value)}>
                    <option value="">Tất cả 10 phòng ban</option>
                    {departments.map((d) => (
                      <option key={d.department_id} value={d.department_id}>{d.department_name}</option>
                    ))}
                  </select>
                  <input placeholder="Tìm mã NV, tên, chức vụ, model..." value={hrSearch} onChange={(e) => setHrSearch(e.target.value)} />
                  <button className="btn btn-primary" onClick={() => setShowHireModal(true)}>➕ Cấp Trực Tiếp (HR)</button>
                </div>
              </div>

              <div style={{ overflowX: "auto" }}>
                <table>
                  <thead>
                    <tr>
                      <th>Mã NV</th>
                      <th>Tên Nhân Sự &amp; Codename</th>
                      <th>Chức Vụ &amp; Cấp Bậc</th>
                      <th>Phòng Ban</th>
                      <th>Nhà Cung Cấp &amp; Model AI</th>
                      <th>Trạng Thái Action</th>
                      <th>Vị Trí 3D</th>
                      <th>Thao Tác Phòng Nhân Sự</th>
                    </tr>
                  </thead>
                  <tbody>
                    {filteredHrAgents.map((a) => {
                      const meta = WORK_STATUS_META[a.work_status] || WORK_STATUS_META.WORKING;
                      return (
                        <tr key={a.id}>
                          <td><code>{a.employee_code}</code><div className="muted" style={{ fontSize: "0.72rem" }}>{a.id}</div></td>
                          <td><b>{a.display_name}</b><div className="muted" style={{ fontSize: "0.76rem" }}>{a.name}</div></td>
                          <td><b>{a.job_title}</b><div className="muted" style={{ fontSize: "0.76rem" }}>{a.level} · {a.team}</div></td>
                          <td>{a.department_name}</td>
                          <td><span className="pill pill-info">{a.ai_provider}</span> <code>{a.ai_model}</code></td>
                          <td><span className={`pill ${meta.cls}`}>{meta.label}</span></td>
                          <td><code>({a.desk_position?.x}, {a.desk_position?.z})</code></td>
                          <td>
                            <div className="btn-row">
                              <button className="btn btn-primary btn-sm" onClick={() => setEditingAgent(a)}>✏️ Sửa HR</button>
                              <button className="btn btn-secondary btn-sm" onClick={() => jumpIntervene(a.department_id, a.id)}>⚡ Lệnh</button>
                            </div>
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            </div>
          </>
        )}

        {/* TAB 5: DEPARTMENTS DRILL-DOWN */}
        {tab === "departments" && (
          <div className="dept-layout">
            <div className="card">
              <h2>🏛️ 10 Orchestrators</h2>
              {departments.map((d) => (
                <div
                  key={d.department_id}
                  className={`tree-node ${d.parent_id === "orch-ceo" ? "child" : ""} ${selectedDeptId === d.department_id ? "selected" : ""}`}
                  onClick={() => loadDepartmentDetail(d.department_id)}
                >
                  <div className="item-box-head">
                    <b>{d.department_name}</b>
                    <span className={`pill ${d.status === "PAUSED" ? "pill-err" : "pill-working"}`}>{d.status}</span>
                  </div>
                  <div className="muted">
                    🤖 {d.agents_summary.total} Agents (🟢 {d.agents_summary.working ?? 0} làm) · 📊 KPI {d.kpi_summary.avg_progress_pct}%
                  </div>
                </div>
              ))}
            </div>

            <div>
              {deptDetail && (
                <>
                  <div className="card card-accent-blue">
                    <div className="card-head">
                      <div>
                        <h2>{deptDetail.manifest?.name} <code>{deptDetail.manifest?.id}</code></h2>
                        <div className="muted">{deptDetail.manifest?.orchestrator?.name} · Báo cáo: {deptDetail.manifest?.reports_to}</div>
                      </div>
                      <div className="btn-row">
                        <button className="btn btn-primary btn-sm" onClick={() => jumpIntervene(deptDetail.manifest.id)}>⚡ Can Thiệp Phòng Này</button>
                        <button
                          className="btn btn-success btn-sm"
                          onClick={() => {
                            setReqForm({
                              ...reqForm,
                              requesting_department: deptDetail.manifest.id,
                              target_department: deptDetail.manifest.id,
                            });
                            setShowReqModal(true);
                          }}
                        >
                          📩 Gửi Yêu Cầu Xin Cấp Nhân Sự Sang Phòng Nhân Sự
                        </button>
                      </div>
                    </div>
                    <p>{deptDetail.manifest?.mission}</p>
                  </div>

                  <div className="card">
                    <h2>🤖 Nhân Sự AI Thuộc Phòng ({(deptDetail.manifest?.agents || []).length} Agents)</h2>
                    <table>
                      <thead><tr><th>Mã NV</th><th>Tên Nhân Sự</th><th>Chức Vụ</th><th>Model</th><th>Action</th><th>Thao tác</th></tr></thead>
                      <tbody>
                        {(deptDetail.manifest?.agents || []).map((a: AgentRecord) => {
                          const meta = WORK_STATUS_META[a.work_status || "WORKING"];
                          return (
                            <tr key={a.id}>
                              <td><code>{a.employee_code}</code></td>
                              <td><b>{a.display_name || a.name}</b><div className="muted">{a.name}</div></td>
                              <td>{a.job_title || a.role}</td>
                              <td><code>{a.model_tier}</code></td>
                              <td><span className={`pill ${meta.cls}`}>{meta.label}</span></td>
                              <td>
                                <div className="btn-row">
                                  <button className="btn btn-secondary btn-sm" onClick={() => setEditingAgent({ ...a, department_id: deptDetail.manifest.id, department_name: deptDetail.manifest.name })}>✏️ HR</button>
                                  <button className="btn btn-success btn-sm" onClick={() => handleChangeWorkStatus(a.id, a.work_status === "WORKING" ? "ON_BREAK" : "WORKING")}>
                                    {a.work_status === "WORKING" ? "☕ Nghỉ" : "▶ Làm"}
                                  </button>
                                </div>
                              </td>
                            </tr>
                          );
                        })}
                      </tbody>
                    </table>
                  </div>

                  <div className="grid-2">
                    <div className="card">
                      <h2>📊 KPI Phòng Ban</h2>
                      {(deptDetail.kpi?.kpis || []).map((kp: any) => (
                        <div className="item-box" key={kp.id}>
                          <div className="item-box-head">
                            <b>{kp.name}</b>
                            <span><b>{kp.current}/{kp.target} {kp.unit}</b></span>
                          </div>
                        </div>
                      ))}
                    </div>
                    <div className="card">
                      <h2>📦 Tài Nguyên &amp; Sản Phẩm (`SAN-PHAM/`)</h2>
                      <ul>
                        {(deptDetail.resources?.allocated_resources || []).map((r: any) => (
                          <li key={r.id}><b>{r.name}</b> <span className="pill pill-info">{r.type}</span></li>
                        ))}
                      </ul>
                      <h2 style={{ marginTop: 12 }}>✅ Sản Phẩm</h2>
                      <ul>
                        {(deptDetail.deliverables?.deliverables || []).map((dl: any) => (
                          <li key={dl.id}><b>{dl.name}</b> · <code>{dl.path}</code></li>
                        ))}
                      </ul>
                    </div>
                  </div>
                </>
              )}
            </div>
          </div>
        )}

        {/* TAB 6: MULTI-CHANNEL INTERVENTION */}
        {tab === "intervene" && (
          <div className="grid-2">
            <div className="card card-accent-blue">
              <h2>🎯 Gửi Lệnh Can Thiệp Trực Tiếp Của Chủ Tịch</h2>
              <form className="form-stack" onSubmit={handleInterveneSubmit}>
                <label>
                  Phòng ban mục tiêu
                  <select value={ivDept} onChange={(e) => { setIvDept(e.target.value); setIvAgent(""); }}>
                    {departments.map((d) => (
                      <option key={d.department_id} value={d.department_id}>{d.department_name}</option>
                    ))}
                  </select>
                </label>
                <label>
                  Nhân sự AI cụ thể (để trống = toàn phòng)
                  <select value={ivAgent} onChange={(e) => setIvAgent(e.target.value)}>
                    <option value="">— Toàn bộ Orchestrator phòng —</option>
                    {allAgents.filter((a) => a.department_id === ivDept).map((a) => (
                      <option key={a.id} value={a.id}>{a.employee_code} — {a.display_name} ({a.job_title})</option>
                    ))}
                  </select>
                </label>
                <div className="form-row-2">
                  <label>
                    Hành động
                    <select value={ivAction} onChange={(e) => setIvAction(e.target.value)}>
                      <option value="DIRECTIVE">Gửi Chỉ thị gấp (CHAIRMAN_OVERRIDE)</option>
                      <option value="RUN_DO_SMART_THINGS">Chạy chu trình phòng ngay</option>
                      <option value="PAUSE">Tạm dừng khẩn cấp (PAUSE)</option>
                      <option value="RESUME">Mở hoạt động lại (RESUME)</option>
                      <option value="AUDIT_NOW">Lệnh Kiểm toán đột xuất</option>
                      <option value="ALLOCATE_RESOURCE">Cấp bổ sung Tài nguyên</option>
                    </select>
                  </label>
                  <label>
                    Kênh điều khiển (Adapter)
                    <select value={ivAdapter} onChange={(e) => setIvAdapter(e.target.value)}>
                      <option value="local">Web Portal Local + MySQL</option>
                      <option value="ao">Agent Orchestrator (ao)</option>
                      <option value="paseo">Paseo Daemon (paseo)</option>
                      <option value="custom_cli">Custom CLI / Webhook</option>
                    </select>
                  </label>
                </div>
                <label>
                  Nội dung chỉ thị / Yêu cầu xử lý
                  <textarea rows={4} required value={ivMessage} onChange={(e) => setIvMessage(e.target.value)} placeholder="Nhập yêu cầu can thiệp của Chủ tịch..." />
                </label>
                <button className="btn btn-primary" type="submit" disabled={busy}>⚡ Thực Thi Lệnh Can Thiệp</button>
              </form>
            </div>
            <div className="card">
              <h2>📡 Kết Quả Điều Phối &amp; Lệnh CLI</h2>
              <div className="terminal-box">{dispatchResult || "Chọn phòng/nhân sự và gửi lệnh để xem phản hồi thực tế từ Web / ao / paseo."}</div>
            </div>
          </div>
        )}

        {/* TAB 7: HANDOFFS */}
        {tab === "handoffs" && (
          <>
            <div className="card">
              <h2>🔗 Hợp Đồng Liên Phòng Ban (`CT-01`..`CT-08`)</h2>
              <p className="muted">{handoffsData?.contracts_meta?.principle}</p>
              <table>
                <thead><tr><th>Mã</th><th>Phòng Giao</th><th>Phòng Nhận</th><th>Loại Đầu Ra</th><th>Quy Tắc Không Dẫm Chân</th></tr></thead>
                <tbody>
                  {(handoffsData?.contracts_meta?.contracts || []).map((c: any) => (
                    <tr key={c.contract_id}>
                      <td><code>{c.contract_id}</code></td>
                      <td><b>{c.from_department}</b></td>
                      <td><b>{c.to_department}</b></td>
                      <td><span className="pill pill-info">{c.artifact_type}</span></td>
                      <td style={{ color: "#fde68a" }}>{c.no_overlap_rule}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <div className="card">
              <h2>📨 Phiếu Bàn Giao Thực Tế</h2>
              {(handoffsData?.handoffs || []).map((h: any) => (
                <div className="item-box" key={h.handoff_id}>
                  <div className="item-box-head">
                    <div><code>{h.handoff_id}</code> <b>{h.title}</b></div>
                    <span className="pill pill-working">{h.status}</span>
                  </div>
                  <div className="muted">{h.from_department} ➔ {h.to_department} · <code>{h.deliverable_path}</code></div>
                </div>
              ))}
            </div>
          </>
        )}

        {/* TAB 8: KNOWLEDGE & DISTILLATION */}
        {tab === "knowledge" && (
          <>
            <div className="btn-row" style={{ marginBottom: 14 }}>
              <button className={`btn ${knowSubtab === "vision" ? "btn-primary" : "btn-secondary"}`} onClick={() => setKnowSubtab("vision")}>🎯 Tầm Nhìn &amp; Sản Phẩm</button>
              <button className={`btn ${knowSubtab === "errors" ? "btn-primary" : "btn-secondary"}`} onClick={() => setKnowSubtab("errors")}>🧯 Kho Chưng Cất Lỗi</button>
              <button className={`btn ${knowSubtab === "playbooks" ? "btn-primary" : "btn-secondary"}`} onClick={() => setKnowSubtab("playbooks")}>📘 Kho Quy Trình Mẫu</button>
            </div>
            {knowSubtab === "vision" && (
              <div className="card"><pre style={{ whiteSpace: "pre-wrap", fontFamily: "inherit", margin: 0 }}>{knowledgeData?.vision_markdown}</pre></div>
            )}
            {knowSubtab === "errors" && (
              <div className="grid-2">
                <div className="card">
                  <h2>🧯 Lỗi Đã Chưng Cất (Kế Thừa Cho Công Ty Mới)</h2>
                  {(knowledgeData?.errors_registry?.errors || []).map((e: any) => (
                    <div className="item-box" key={e.id}>
                      <div className="item-box-head"><b><code>{e.id}</code> {e.title}</b><span className="pill pill-err">{e.severity}</span></div>
                      <div className="muted">Triệu chứng: {e.symptom}</div>
                      <div style={{ color: "#86efac", marginTop: 4 }}>Guardrail: {e.guardrail}</div>
                    </div>
                  ))}
                </div>
                <div className="card card-accent-amber">
                  <h2>➕ Chưng Cất Lỗi Mới</h2>
                  <form className="form-stack" onSubmit={async (ev) => {
                    ev.preventDefault();
                    const r = await fetch("/api/knowledge", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ kind: "error", ...errForm }) }).then((x) => x.json());
                    if (r.ok) { notify(`Đã lưu ${r.item.id} vào Kho Lỗi & MySQL.`); setErrForm({ title: "", department: "orch-ceo", severity: "HIGH", symptom: "", root_cause: "", guardrail: "" }); loadKnowledge(); loadAll(); }
                  }}>
                    <label>Tên lỗi <input required value={errForm.title} onChange={(e) => setErrForm({ ...errForm, title: e.target.value })} /></label>
                    <label>Triệu chứng <textarea rows={2} required value={errForm.symptom} onChange={(e) => setErrForm({ ...errForm, symptom: e.target.value })} /></label>
                    <label>Nguyên nhân gốc <textarea rows={2} required value={errForm.root_cause} onChange={(e) => setErrForm({ ...errForm, root_cause: e.target.value })} /></label>
                    <label>Rào chắn bắt buộc <textarea rows={2} required value={errForm.guardrail} onChange={(e) => setErrForm({ ...errForm, guardrail: e.target.value })} /></label>
                    <button className="btn btn-primary" type="submit">Lưu Vào Kho Chưng Cất</button>
                  </form>
                </div>
              </div>
            )}
            {knowSubtab === "playbooks" && (
              <div className="grid-2">
                <div className="card">
                  <h2>📘 Quy Trình Hiệu Quả Đã Đóng Gói Thành Mẫu</h2>
                  {(knowledgeData?.playbooks_registry?.playbooks || []).map((p: any) => (
                    <div className="item-box" key={p.id}>
                      <div className="item-box-head"><b><code>{p.id}</code> {p.name}</b><span className="pill pill-working">{p.category}</span></div>
                      <div>{p.summary}</div>
                      <div style={{ color: "#38bdf8", marginTop: 4 }}>Hiệu quả: {p.expected_impact}</div>
                    </div>
                  ))}
                </div>
                <div className="card card-accent-green">
                  <h2>➕ Lưu Quy Trình Chuẩn Mới</h2>
                  <form className="form-stack" onSubmit={async (ev) => {
                    ev.preventDefault();
                    const r = await fetch("/api/knowledge", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ kind: "playbook", ...pbForm }) }).then((x) => x.json());
                    if (r.ok) { notify(`Đã lưu ${r.item.id} vào Kho Quy Trình Mẫu & MySQL.`); setPbForm({ name: "", owner_department: "orch-van-hanh-ho-tro", category: "OPERATIONS", summary: "", expected_impact: "" }); loadKnowledge(); loadAll(); }
                  }}>
                    <label>Tên quy trình <input required value={pbForm.name} onChange={(e) => setPbForm({ ...pbForm, name: e.target.value })} /></label>
                    <label>Tóm tắt quy trình <textarea rows={3} required value={pbForm.summary} onChange={(e) => setPbForm({ ...pbForm, summary: e.target.value })} /></label>
                    <label>Hiệu quả kỳ vọng <textarea rows={2} required value={pbForm.expected_impact} onChange={(e) => setPbForm({ ...pbForm, expected_impact: e.target.value })} /></label>
                    <button className="btn btn-primary" type="submit">Lưu Quy Trình Mẫu</button>
                  </form>
                </div>
              </div>
            )}
          </>
        )}

        {/* TAB 9: BLUEPRINT FACTORY */}
        {tab === "blueprint" && (
          <div className="grid-2">
            <div className="card card-accent-purple">
              <h2>🏭 Nhân Bản Công Ty Mẫu 1 Người (Từ Chuẩn NextAI)</h2>
              <form className="form-stack" onSubmit={async (e) => {
                e.preventDefault();
                if (!bpOutputDir.trim()) { notify("Nhập đường dẫn thư mục đích để sinh công ty mới.", true); return; }
                const r = await fetch("/api/blueprint", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ mode: "generate", company_name: bpName, chairman_name: bpChairman, preset_key: bpPreset, output_dir: bpOutputDir }) }).then((x) => x.json());
                if (r.ok) { setBpResult(JSON.stringify(r.result, null, 2)); notify(`Đã nhân bản công ty tại ${r.result.output_dir}`); } else notify(r.error, true);
              }}>
                <div className="form-row-2">
                  <label>Tên công ty mới <input required value={bpName} onChange={(e) => setBpName(e.target.value)} /></label>
                  <label>Chủ tịch (1 người) <input required value={bpChairman} onChange={(e) => setBpChairman(e.target.value)} /></label>
                </div>
                <label>
                  Mẫu ngành nghề
                  <select value={bpPreset} onChange={(e) => setBpPreset(e.target.value)}>
                    {Object.entries(presets).map(([key, val]: any) => (
                      <option key={key} value={key}>{val.label}</option>
                    ))}
                  </select>
                </label>
                <label>Thư mục đích <input placeholder="VD: F:\COMPANIES\NEXTAI_STUDIO_02" value={bpOutputDir} onChange={(e) => setBpOutputDir(e.target.value)} /></label>
                <div className="btn-row">
                  <button type="button" className="btn btn-secondary" onClick={async () => {
                    const r = await fetch("/api/blueprint", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ mode: "preview", company_name: bpName, chairman_name: bpChairman, preset_key: bpPreset }) }).then((x) => x.json());
                    if (r.ok) setBpResult(JSON.stringify(r.result, null, 2));
                  }}>👁️ Xem Trước</button>
                  <button type="submit" className="btn btn-primary">🚀 Khởi Tạo Công Ty Mới</button>
                </div>
              </form>
            </div>
            <div className="card">
              <h2>📐 Bản Thiết Kế Công Ty Nhân Bản</h2>
              <div className="terminal-box">{bpResult || "Bấm Xem Trước để xem cấu trúc phòng ban & lệnh nhân bản."}</div>
            </div>
          </div>
        )}
      </main>

      {/* MODAL: PHÒNG NHÂN SỰ — ĐẶT TÊN / BỔ NHIỆM CHỨC VỤ / ĐIỀU CHUYỂN */}
      {editingAgent && (
        <div className="modal">
          <div className="modal-card">
            <div className="card-head">
              <h2>✏️ Phòng Nhân Sự — Hồ Sơ {editingAgent.employee_code}</h2>
              <button className="btn btn-secondary btn-sm" onClick={() => setEditingAgent(null)}>✕</button>
            </div>
            <form className="form-stack" onSubmit={handleSaveHrEdit}>
              <div className="form-row-2">
                <label>Tên nhân sự chính thức <input required value={editingAgent.display_name} onChange={(e) => setEditingAgent({ ...editingAgent, display_name: e.target.value })} /></label>
                <label>Codename kỹ thuật <input required value={editingAgent.name} onChange={(e) => setEditingAgent({ ...editingAgent, name: e.target.value })} /></label>
              </div>
              <label>Chức vụ (Job Title) <input required value={editingAgent.job_title} onChange={(e) => setEditingAgent({ ...editingAgent, job_title: e.target.value })} /></label>
              <div className="form-row-2">
                <label>
                  Cấp bậc (Level)
                  <select value={editingAgent.level} onChange={(e) => setEditingAgent({ ...editingAgent, level: e.target.value })}>
                    <option value="C-Level / Director">C-Level / Director</option>
                    <option value="Manager / Lead">Manager / Lead</option>
                    <option value="Senior Specialist">Senior Specialist</option>
                    <option value="Specialist">Specialist</option>
                  </select>
                </label>
                <label>
                  Phòng ban (Điều chuyển)
                  <select value={editingAgent.department_id} onChange={(e) => setEditingAgent({ ...editingAgent, department_id: e.target.value })}>
                    {departments.map((d) => (
                      <option key={d.department_id} value={d.department_id}>{d.department_name}</option>
                    ))}
                  </select>
                </label>
              </div>
              <div className="form-row-2">
                <label>
                  Nhà cung cấp AI (Google / ChatGPT / Claude / DeepSeek / Muse / Grok...)
                  <select
                    value={editingAgent.ai_provider || "google"}
                    onChange={(e) => {
                      const p = e.target.value;
                      const ms = getModelsForProvider(p);
                      setEditingAgent({ ...editingAgent, ai_provider: p, ai_model: ms[0]?.id || "" });
                    }}
                  >
                    {providers.map((p) => (
                      <option key={p.id} value={p.id}>{p.name}</option>
                    ))}
                  </select>
                </label>
                <label>
                  Model AI cụ thể
                  <select
                    value={editingAgent.ai_model || ""}
                    onChange={(e) => setEditingAgent({ ...editingAgent, ai_model: e.target.value })}
                  >
                    {getModelsForProvider(editingAgent.ai_provider || "google").map((m) => (
                      <option key={m.id} value={m.id}>{m.id} — {m.tier}</option>
                    ))}
                  </select>
                </label>
              </div>
              <label>
                Trạng thái Action (Làm việc / Nghỉ / Tạm dừng)
                <select value={editingAgent.work_status} onChange={(e) => setEditingAgent({ ...editingAgent, work_status: e.target.value as WorkStatus })}>
                  <option value="WORKING">🟢 Đang làm việc (WORKING)</option>
                  <option value="IDLE">🟡 Chờ việc (IDLE)</option>
                  <option value="ON_BREAK">🟣 Đang nghỉ (ON_BREAK)</option>
                  <option value="OFFLINE">⚪ Ngoại tuyến (OFFLINE)</option>
                  <option value="PAUSED">🔴 Tạm dừng (PAUSED)</option>
                </select>
              </label>
              <label>Công việc hiện tại <textarea rows={2} value={editingAgent.current_task} onChange={(e) => setEditingAgent({ ...editingAgent, current_task: e.target.value })} /></label>
              <div className="btn-row">
                <button type="button" className="btn btn-secondary" onClick={() => setEditingAgent(null)}>Hủy</button>
                <button type="submit" className="btn btn-primary" disabled={busy}>Lưu Hồ Sơ &amp; Đồng Bộ MySQL</button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* MODAL: PHÒNG NHÂN SỰ — TUYỂN NHÂN SỰ AI MỚI (KHÔNG GIỚI HẠN) */}
      {showHireModal && (
        <div className="modal">
          <div className="modal-card">
            <div className="card-head">
              <h2>➕ Phòng Nhân Sự — Tuyển Nhân Sự AI Mới (Không Giới Hạn)</h2>
              <button className="btn btn-secondary btn-sm" onClick={() => setShowHireModal(false)}>✕</button>
            </div>
            <form className="form-stack" onSubmit={handleHireSubmit}>
              <label>
                Phòng ban tiếp nhận
                <select value={hireForm.department_id} onChange={(e) => setHireForm({ ...hireForm, department_id: e.target.value })}>
                  {departments.map((d) => (
                    <option key={d.department_id} value={d.department_id}>{d.department_name}</option>
                  ))}
                </select>
              </label>
              <div className="form-row-2">
                <label>Tên nhân sự (Phòng Nhân sự đặt) <input required placeholder="VD: Minh Anh" value={hireForm.display_name} onChange={(e) => setHireForm({ ...hireForm, display_name: e.target.value })} /></label>
                <label>Codename kỹ thuật <input required placeholder="VD: TikTok_Live_Bot" value={hireForm.codename} onChange={(e) => setHireForm({ ...hireForm, codename: e.target.value })} /></label>
              </div>
              <label>Chức vụ bổ nhiệm <input required placeholder="VD: Chuyên viên Tối ưu Livestream TikTok" value={hireForm.job_title} onChange={(e) => setHireForm({ ...hireForm, job_title: e.target.value })} /></label>
              <div className="form-row-2">
                <label>
                  Nhà cung cấp AI
                  <select
                    value={hireForm.ai_provider}
                    onChange={(e) => {
                      const p = e.target.value;
                      const ms = getModelsForProvider(p);
                      setHireForm({ ...hireForm, ai_provider: p, ai_model: ms[0]?.id || "" });
                    }}
                  >
                    {providers.map((p) => (
                      <option key={p.id} value={p.id}>{p.name}</option>
                    ))}
                  </select>
                </label>
                <label>
                  Model AI
                  <select value={hireForm.ai_model} onChange={(e) => setHireForm({ ...hireForm, ai_model: e.target.value })}>
                    {getModelsForProvider(hireForm.ai_provider).map((m) => (
                      <option key={m.id} value={m.id}>{m.id} — {m.tier}</option>
                    ))}
                  </select>
                </label>
              </div>
              <div className="form-row-2">
                <label>
                  Cấp bậc
                  <select value={hireForm.level} onChange={(e) => setHireForm({ ...hireForm, level: e.target.value })}>
                    <option value="C-Level / Director">C-Level / Director</option>
                    <option value="Manager / Lead">Manager / Lead</option>
                    <option value="Senior Specialist">Senior Specialist</option>
                    <option value="Specialist">Specialist</option>
                  </select>
                </label>
                <label>
                  Trạng thái khởi tạo
                  <select value={hireForm.work_status} onChange={(e) => setHireForm({ ...hireForm, work_status: e.target.value as WorkStatus })}>
                    <option value="WORKING">🟢 Đang làm việc</option>
                    <option value="IDLE">🟡 Chờ việc</option>
                    <option value="ON_BREAK">🟣 Đang nghỉ</option>
                  </select>
                </label>
              </div>
              <label>Nhiệm vụ giao ban đầu <textarea rows={2} required value={hireForm.task} onChange={(e) => setHireForm({ ...hireForm, task: e.target.value })} /></label>
              <div className="btn-row">
                <button type="button" className="btn btn-secondary" onClick={() => setShowHireModal(false)}>Hủy</button>
                <button type="submit" className="btn btn-primary" disabled={busy}>Cấp Mã NV &amp; Tuyển Vào Văn Phòng 3D</button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* MODAL: ORCHESTRATOR PHÒNG BAN GỬI PHIẾU YÊU CẦU NHÂN SỰ SANG PHÒNG NHÂN SỰ */}
      {showReqModal && (
        <div className="modal">
          <div className="modal-card">
            <div className="card-head">
              <h2>📩 Gửi Phiếu Yêu Cầu Nhân Sự Sang Phòng Nhân Sự (`CT-08`)</h2>
              <button className="btn btn-secondary btn-sm" onClick={() => setShowReqModal(false)}>✕</button>
            </div>
            <form className="form-stack" onSubmit={handleSubmitRequisition}>
              <div className="form-row-2">
                <label>
                  Loại yêu cầu
                  <select value={reqForm.request_type} onChange={(e) => setReqForm({ ...reqForm, request_type: e.target.value as RequisitionType })}>
                    <option value="REQUEST_HIRE">Xin cấp thêm Nhân sự AI mới</option>
                    <option value="REQUEST_PROMOTE">Xin bổ nhiệm chức vụ / đổi Model AI</option>
                    <option value="REQUEST_TRANSFER">Xin điều chuyển nhân sự sang phòng khác</option>
                  </select>
                </label>
                <label>
                  Phòng ban gửi yêu cầu
                  <select value={reqForm.requesting_department} onChange={(e) => setReqForm({ ...reqForm, requesting_department: e.target.value, target_department: e.target.value })}>
                    {departments.map((d) => (
                      <option key={d.department_id} value={d.department_id}>{d.department_name}</option>
                    ))}
                  </select>
                </label>
              </div>
              {reqForm.request_type !== "REQUEST_HIRE" && (
                <div className="form-row-2">
                  <label>
                    Nhân sự AI cần bổ nhiệm / điều chuyển
                    <select value={reqForm.target_agent_id} onChange={(e) => setReqForm({ ...reqForm, target_agent_id: e.target.value })}>
                      <option value="">— Chọn nhân sự —</option>
                      {allAgents.map((a) => (
                        <option key={a.id} value={a.id}>{a.employee_code} — {a.display_name} ({a.department_name})</option>
                      ))}
                    </select>
                  </label>
                  <label>
                    Phòng ban đích
                    <select value={reqForm.target_department} onChange={(e) => setReqForm({ ...reqForm, target_department: e.target.value })}>
                      {departments.map((d) => (
                        <option key={d.department_id} value={d.department_id}>{d.department_name}</option>
                      ))}
                    </select>
                  </label>
                </div>
              )}
              <div className="form-row-2">
                <label>Chức vụ đề xuất <input required placeholder="VD: Chuyên viên SEO & Traffic YouTube" value={reqForm.requested_job_title} onChange={(e) => setReqForm({ ...reqForm, requested_job_title: e.target.value })} /></label>
                <label>
                  Cấp bậc đề xuất
                  <select value={reqForm.requested_level} onChange={(e) => setReqForm({ ...reqForm, requested_level: e.target.value })}>
                    <option value="C-Level / Director">C-Level / Director</option>
                    <option value="Manager / Lead">Manager / Lead</option>
                    <option value="Senior Specialist">Senior Specialist</option>
                    <option value="Specialist">Specialist</option>
                  </select>
                </label>
              </div>
              <div className="form-row-2">
                <label>
                  Hãng AI đề xuất (Google / ChatGPT / Claude / DeepSeek / Muse / Grok...)
                  <select
                    value={reqForm.preferred_provider}
                    onChange={(e) => {
                      const p = e.target.value;
                      const ms = getModelsForProvider(p);
                      setReqForm({ ...reqForm, preferred_provider: p, preferred_model: ms[0]?.id || "" });
                    }}
                  >
                    {providers.map((p) => (
                      <option key={p.id} value={p.id}>{p.name}</option>
                    ))}
                  </select>
                </label>
                <label>
                  Model đề xuất
                  <select value={reqForm.preferred_model} onChange={(e) => setReqForm({ ...reqForm, preferred_model: e.target.value })}>
                    {getModelsForProvider(reqForm.preferred_provider).map((m) => (
                      <option key={m.id} value={m.id}>{m.id}</option>
                    ))}
                  </select>
                </label>
              </div>
              <label>Lý do / Nhiệm vụ cần bổ sung <textarea rows={3} required value={reqForm.justification} onChange={(e) => setReqForm({ ...reqForm, justification: e.target.value })} /></label>
              <div className="btn-row">
                <button type="button" className="btn btn-secondary" onClick={() => setShowReqModal(false)}>Hủy</button>
                <button type="submit" className="btn btn-primary" disabled={busy}>Gửi Phiếu Sang Phòng Nhân Sự</button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* MODAL: PHÒNG NHÂN SỰ DUYỆT & CẤP MÃ NV / ĐẶT TÊN / BỔ NHIỆM TỪ PHIẾU YÊU CẦU */}
      {fulfillingReq && (
        <div className="modal">
          <div className="modal-card">
            <div className="card-head">
              <h2>✓ Phòng Nhân Sự Cấp Phát Theo Phiếu {fulfillingReq.req_id}</h2>
              <button className="btn btn-secondary btn-sm" onClick={() => setFulfillingReq(null)}>✕</button>
            </div>
            <div className="item-box">
              <b>Phòng yêu cầu:</b> {fulfillingReq.requesting_department} · <b>Loại:</b> {fulfillingReq.request_type}<br />
              <span className="muted">{fulfillingReq.justification}</span>
            </div>
            <form
              className="form-stack"
              onSubmit={(e) => {
                e.preventDefault();
                handleProcessRequisition(fulfillingReq.req_id, "FULFILL");
              }}
            >
              <div className="form-row-2">
                <label>Đặt tên nhân sự chính thức <input required placeholder="VD: Thiên Ân" value={fulfillForm.display_name} onChange={(e) => setFulfillForm({ ...fulfillForm, display_name: e.target.value })} /></label>
                <label>Codename kỹ thuật <input required value={fulfillForm.codename} onChange={(e) => setFulfillForm({ ...fulfillForm, codename: e.target.value })} /></label>
              </div>
              <div className="form-row-2">
                <label>Bổ nhiệm chức vụ <input required value={fulfillForm.job_title} onChange={(e) => setFulfillForm({ ...fulfillForm, job_title: e.target.value })} /></label>
                <label>
                  Cấp bậc
                  <select value={fulfillForm.level} onChange={(e) => setFulfillForm({ ...fulfillForm, level: e.target.value })}>
                    <option value="C-Level / Director">C-Level / Director</option>
                    <option value="Manager / Lead">Manager / Lead</option>
                    <option value="Senior Specialist">Senior Specialist</option>
                    <option value="Specialist">Specialist</option>
                  </select>
                </label>
              </div>
              <div className="form-row-2">
                <label>
                  Gán Nhà cung cấp AI
                  <select
                    value={fulfillForm.ai_provider}
                    onChange={(e) => {
                      const p = e.target.value;
                      const ms = getModelsForProvider(p);
                      setFulfillForm({ ...fulfillForm, ai_provider: p, ai_model: ms[0]?.id || "" });
                    }}
                  >
                    {providers.map((p) => (
                      <option key={p.id} value={p.id}>{p.name}</option>
                    ))}
                  </select>
                </label>
                <label>
                  Gán Model AI
                  <select value={fulfillForm.ai_model} onChange={(e) => setFulfillForm({ ...fulfillForm, ai_model: e.target.value })}>
                    {getModelsForProvider(fulfillForm.ai_provider).map((m) => (
                      <option key={m.id} value={m.id}>{m.id}</option>
                    ))}
                  </select>
                </label>
              </div>
              <div className="form-row-2">
                <label>
                  Phòng bàn giao
                  <select value={fulfillForm.target_department_id} onChange={(e) => setFulfillForm({ ...fulfillForm, target_department_id: e.target.value })}>
                    {departments.map((d) => (
                      <option key={d.department_id} value={d.department_id}>{d.department_name}</option>
                    ))}
                  </select>
                </label>
                <label>
                  Trạng thái Action ban đầu
                  <select value={fulfillForm.work_status} onChange={(e) => setFulfillForm({ ...fulfillForm, work_status: e.target.value as WorkStatus })}>
                    <option value="WORKING">🟢 Đang làm việc</option>
                    <option value="IDLE">🟡 Chờ việc</option>
                    <option value="ON_BREAK">🟣 Đang nghỉ</option>
                  </select>
                </label>
              </div>
              <label>Ghi chú quyết định bổ nhiệm <input value={fulfillForm.hr_note} onChange={(e) => setFulfillForm({ ...fulfillForm, hr_note: e.target.value })} placeholder="VD: Đã duyệt cấp mã NV-AI mới & bàn giao về phòng" /></label>
              <div className="btn-row">
                <button type="button" className="btn btn-secondary" onClick={() => setFulfillingReq(null)}>Hủy</button>
                <button type="submit" className="btn btn-success" disabled={busy}>✓ Cấp Mã NV, Bổ Nhiệm &amp; Đẩy MySQL</button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
}
