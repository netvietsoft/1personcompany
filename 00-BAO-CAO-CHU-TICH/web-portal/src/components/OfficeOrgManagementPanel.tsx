"use client";

import React, { useCallback, useEffect, useMemo, useState } from "react";
import {
  Building2,
  CheckCircle2,
  Cpu,
  Database,
  FolderTree,
  Megaphone,
  Pencil,
  Plus,
  RefreshCw,
  Search,
  Shield,
  Trash2,
  UserCheck,
  Users,
  X,
} from "lucide-react";
import type {
  OfficeDepartmentView,
  OrgDirectorInput,
  OrgEmployeeInput,
  OrgSyncReceipt,
} from "@/lib/org-management-service";

interface OfficeOrgManagementPanelProps {
  onNotify: (msg: string, err?: boolean) => void;
  onDataChanged: () => Promise<void>;
}

const DEFAULT_AI_MODEL_OPTIONS: Array<{ provider: string; model: string; label: string }> = [
  { provider: "google", model: "gemini-4-neon", label: "Google · Gemini 4 Neon (Low · Medium · High · XHigh)" },
  { provider: "google", model: "gemini-4-hydrogen", label: "Google · Gemini 4 Hydrogen (Frontier Agentic)" },
  { provider: "google", model: "gemini-4-argon", label: "Google · Gemini 4 Argon (High-Speed Executive)" },
  { provider: "google", model: "gemini-4-carbon", label: "Google · Gemini 4 Carbon (Deep Reasoning)" },
  { provider: "google", model: "gemini-3.8-flash", label: "Google · Gemini 3.8 Flash (Ultra-Fast)" },
  { provider: "google", model: "gemini-3.1-pro-preview", label: "Google · Gemini 3.1 Pro" },
  { provider: "google", model: "gemini-3-pro-image-preview", label: "Google · Nano Banana Pro (Sinh ảnh Lookbook)" },
  { provider: "google", model: "imagen-4.0-generate-001", label: "Google · Imagen 4 (Studio Photorealistic)" },
  { provider: "google", model: "veo-3.1-generate-001", label: "Google · Veo 3.1 (Video + Audio)" },
  { provider: "openai", model: "gpt-5.4", label: "OpenAI · GPT-5.4 (Điều hành / Chiến lược)" },
  { provider: "openai", model: "gpt-5-codex", label: "OpenAI · GPT-5 Codex (Code / Tự động hóa)" },
  { provider: "openai", model: "o3", label: "OpenAI · o3 (Deep Audit)" },
  { provider: "anthropic", model: "claude-opus-4-6", label: "Claude · Opus 4.6 (Phân tích sâu / Điều hành)" },
  { provider: "anthropic", model: "claude-sonnet-4-6", label: "Claude · Sonnet 4.6 (Đa năng tốc độ cao)" },
  { provider: "anthropic", model: "claude-haiku-4-5", label: "Claude · Haiku 4.5 (Siêu nhanh)" },
  { provider: "deepseek", model: "deepseek-reasoner", label: "DeepSeek · Reasoner (Kiểm toán / Đối soát)" },
];

interface FormEmployeeDraft {
  agent_id?: string;
  employee_code?: string;
  display_name: string;
  job_title: string;
  team: string;
  functions: string;
  duties: string;
  skillsText: string;
  ai_provider: string;
  ai_model: string;
}

interface DeptFormState {
  id?: string;
  name: string;
  code: string;
  description: string;
  reports_to: string;
  tier: string;
  director: {
    agent_id?: string;
    employee_code?: string;
    display_name: string;
    job_title: string;
    authority: string;
    duties: string;
    skillsText: string;
    ai_provider: string;
    ai_model: string;
  };
  employees: FormEmployeeDraft[];
}

function emptyEmployee(): FormEmployeeDraft {
  return {
    display_name: "",
    job_title: "",
    team: "",
    functions: "",
    duties: "",
    skillsText: "",
    ai_provider: "google",
    ai_model: "gemini-2.5-flash",
  };
}

function emptyForm(): DeptFormState {
  return {
    name: "",
    code: "",
    description: "",
    reports_to: "TỔNG GIÁM ĐỐC (CEO)",
    tier: "PHONG-BAN-CHUC-NANG",
    director: {
      display_name: "",
      job_title: "Giám đốc phòng",
      authority: "Điều hành toàn diện nhân sự phòng, phê duyệt báo cáo chuyên môn trình CEO & Chủ tịch.",
      duties: "Nhận chỉ thị từ Chủ tịch/CEO, phân bổ công việc cho nhân viên AI, kiểm soát tiến độ & KPI phòng.",
      skillsText: "Quản trị phòng ban, Phân rã mục tiêu, Kiểm soát KPI, Tổng hợp báo cáo",
      ai_provider: "openai",
      ai_model: "gpt-5.4",
    },
    employees: [
      {
        display_name: "",
        job_title: "Chuyên viên AI",
        team: "",
        functions: "",
        duties: "",
        skillsText: "Phân tích dữ liệu, Tự động hóa tác vụ, Báo cáo chuẩn 6 hạng mục",
        ai_provider: "google",
        ai_model: "gemini-2.5-flash",
      },
    ],
  };
}

function deptToForm(d: OfficeDepartmentView): DeptFormState {
  return {
    id: d.id,
    name: d.name,
    code: d.code,
    description: d.description,
    reports_to: d.reports_to || "TỔNG GIÁM ĐỐC (CEO)",
    tier: d.tier || "PHONG-BAN-CHUC-NANG",
    director: {
      agent_id: d.director.agent_id,
      employee_code: d.director.employee_code,
      display_name: d.director.display_name || "",
      job_title: d.director.job_title || `Giám đốc ${d.name}`,
      authority: d.director.authority || "",
      duties: d.director.duties || "",
      skillsText: (d.director.skills || []).join(", "),
      ai_provider: d.director.ai_provider || "openai",
      ai_model: d.director.ai_model || "gpt-5.4",
    },
    employees: (d.employees || []).map((e) => ({
      agent_id: e.agent_id,
      employee_code: e.employee_code,
      display_name: e.display_name || "",
      job_title: e.job_title || "",
      team: e.team || d.name,
      functions: e.functions || "",
      duties: e.duties || "",
      skillsText: (e.skills || []).join(", "),
      ai_provider: e.ai_provider || "google",
      ai_model: e.ai_model || "gemini-2.5-flash",
    })),
  };
}

function parseSkillsText(txt: string): string[] {
  return txt
    .split(/[,;\n]+/)
    .map((s) => s.trim())
    .filter(Boolean);
}

export default function OfficeOrgManagementPanel({
  onNotify,
  onDataChanged,
}: OfficeOrgManagementPanelProps) {
  const [departments, setDepartments] = useState<OfficeDepartmentView[]>([]);
  const [companyName, setCompanyName] = useState("");
  const [totalAgents, setTotalAgents] = useState(0);
  const [loading, setLoading] = useState(true);
  const [search, setSearch] = useState("");
  const [busy, setBusy] = useState(false);

  const [modalMode, setModalMode] = useState<"CREATE" | "EDIT" | null>(null);
  const [form, setForm] = useState<DeptFormState>(emptyForm());
  const [lastReceipt, setLastReceipt] = useState<OrgSyncReceipt | null>(null);
  const [modelOptions, setModelOptions] = useState(DEFAULT_AI_MODEL_OPTIONS);

  useEffect(() => {
    fetch("/api/providers/live-models", { cache: "no-store" })
      .then((r) => r.json())
      .then((res) => {
        if (!res.ok || !Array.isArray(res.providers)) return;
        const dynamicList: Array<{ provider: string; model: string; label: string }> = [];
        const seen = new Set<string>();
        for (const p of res.providers) {
          for (const m of p.models || []) {
            const key = `${p.id}|${m.id}`;
            if (seen.has(key)) continue;
            seen.add(key);
            dynamicList.push({
              provider: p.id,
              model: m.id,
              label: `${p.id.toUpperCase()} · ${m.label || m.id} (${m.id})`,
            });
          }
        }
        if (dynamicList.length > 0) setModelOptions(dynamicList);
      })
      .catch(() => {});
  }, []);

  const loadDepartments = useCallback(async () => {
    try {
      const res = await fetch("/api/org/departments", { cache: "no-store" }).then((r) => r.json());
      if (res.ok) {
        setDepartments(res.departments || []);
        setCompanyName(res.company_name || "");
        setTotalAgents(res.total_agents || 0);
      }
    } catch {
      onNotify("Không tải được danh sách khối văn phòng.", true);
    } finally {
      setLoading(false);
    }
  }, [onNotify]);

  useEffect(() => {
    loadDepartments();
  }, [loadDepartments]);

  const filteredDepts = useMemo(() => {
    if (!search.trim()) return departments;
    const q = search.toLowerCase();
    return departments.filter((d) => {
      const empStr = d.employees.map((e) => `${e.display_name} ${e.job_title} ${e.team || ""} ${e.functions} ${e.duties} ${e.skills.join(" ")}`).join(" ");
      const blob = `${d.name} ${d.code} ${d.description} ${d.director.display_name} ${d.director.job_title} ${d.director.authority} ${d.director.duties} ${d.director.skills.join(" ")} ${empStr}`.toLowerCase();
      return blob.includes(q);
    });
  }, [departments, search]);

  const openCreateModal = () => {
    setForm(emptyForm());
    setModalMode("CREATE");
  };

  const openEditModal = (d: OfficeDepartmentView) => {
    setForm(deptToForm(d));
    setModalMode("EDIT");
  };

  const addEmployeeRow = () => {
    setForm((prev) => ({
      ...prev,
      employees: [...prev.employees, emptyEmployee()],
    }));
  };

  const removeEmployeeRow = (index: number) => {
    setForm((prev) => ({
      ...prev,
      employees: prev.employees.filter((_, idx) => idx !== index),
    }));
  };

  const updateEmployeeField = <K extends keyof FormEmployeeDraft>(
    index: number,
    key: K,
    value: FormEmployeeDraft[K]
  ) => {
    setForm((prev) => {
      const next = [...prev.employees];
      next[index] = { ...next[index], [key]: value };
      return { ...prev, employees: next };
    });
  };

  const handleSaveDepartment = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!form.name.trim()) {
      onNotify("Vui lòng nhập Tên phòng ban.", true);
      return;
    }
    if (!form.description.trim()) {
      onNotify("Vui lòng nhập Mô tả chức năng phòng ban.", true);
      return;
    }
    if (!form.director.display_name.trim()) {
      onNotify("Vui lòng nhập Họ tên Giám đốc phòng.", true);
      return;
    }

    setBusy(true);
    try {
      const directorPayload: OrgDirectorInput = {
        agent_id: form.director.agent_id,
        employee_code: form.director.employee_code,
        display_name: form.director.display_name.trim(),
        job_title: form.director.job_title.trim() || `Giám đốc ${form.name.trim()}`,
        authority: form.director.authority.trim(),
        duties: form.director.duties.trim(),
        skills: parseSkillsText(form.director.skillsText),
        ai_provider: form.director.ai_provider,
        ai_model: form.director.ai_model,
      };

      const employeesPayload: OrgEmployeeInput[] = form.employees
        .filter((emp) => emp.display_name.trim().length > 0)
        .map((emp) => ({
          agent_id: emp.agent_id,
          employee_code: emp.employee_code,
          display_name: emp.display_name.trim(),
          job_title: emp.job_title.trim() || `Chuyên viên ${form.name.trim()}`,
          team: emp.team.trim() || form.name.trim(),
          functions: emp.functions.trim(),
          duties: emp.duties.trim(),
          skills: parseSkillsText(emp.skillsText),
          ai_provider: emp.ai_provider,
          ai_model: emp.ai_model,
        }));

      const res = await fetch("/api/org/departments", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: modalMode === "EDIT" ? "UPDATE" : "CREATE",
          department_id: form.id,
          department: {
            id: form.id,
            name: form.name.trim(),
            code: form.code.trim(),
            description: form.description.trim(),
            reports_to: form.reports_to.trim() || "TỔNG GIÁM ĐỐC (CEO)",
            tier: form.tier || "PHONG-BAN-CHUC-NANG",
            director: directorPayload,
            employees: employeesPayload,
          },
        }),
      }).then((r) => r.json());

      if (!res.ok) throw new Error(res.error || "Không lưu được phòng ban.");

      setLastReceipt(res.receipt || null);
      setModalMode(null);
      onNotify(
        modalMode === "EDIT"
          ? `Đã cập nhật ${res.department?.name || form.name} và đồng bộ tự động DB · Thư mục · CEO & ${res.receipt?.broadcast_departments_count || 0} phòng ban.`
          : `Đã thành lập ${res.department?.name || form.name} và tự động khởi tạo DB · Cây thư mục · AI Agents · Khai báo CEO & ${res.receipt?.broadcast_departments_count || 0} phòng ban.`
      );
      await loadDepartments();
      await onDataChanged();
    } catch (err: any) {
      onNotify(err?.message || "Lỗi đồng bộ phòng ban", true);
    } finally {
      setBusy(false);
    }
  };

  const handleDeleteDepartment = async (d: OfficeDepartmentView) => {
    if (d.is_core_protected) {
      onNotify("Không thể xóa khối điều hành lõi của Tập đoàn.", true);
      return;
    }
    const ok = window.confirm(
      `Xác nhận XÓA PHÒNG BAN "${d.name}" (${d.code})?\n\nHệ thống sẽ tự động:\n- Xóa dữ liệu phòng & ${d.total_staff} AI Agents khỏi DB / Sổ bộ Nhân sự\n- Xóa cây thư mục "${d.path}" & thư mục BUSINESS DATA liên quan\n- Thông báo giải thể tới CEO và toàn bộ các phòng ban còn lại.`
    );
    if (!ok) return;

    setBusy(true);
    try {
      const res = await fetch(`/api/org/departments?id=${encodeURIComponent(d.id)}`, {
        method: "DELETE",
      }).then((r) => r.json());
      if (!res.ok) throw new Error(res.error || "Không xóa được phòng ban.");
      setLastReceipt(res.receipt || null);
      onNotify(`Đã xóa phòng "${d.name}", dọn sạch thư mục/DB và báo cáo đồng bộ tới CEO.`);
      await loadDepartments();
      await onDataChanged();
    } catch (err: any) {
      onNotify(err?.message || "Lỗi xóa phòng ban", true);
    } finally {
      setBusy(false);
    }
  };

  const syncedFolderCount = departments.filter((d) => d.folder_exists).length;

  return (
    <div style={{ display: "grid", gap: 16 }}>
      {/* TOP KPI METRICS */}
      <div className="metric-grid" style={{ marginBottom: 0 }}>
        <div className="metric-card">
          <div className="metric-label">Tổng số phòng ban Khối Văn phòng</div>
          <div className="metric-value" style={{ color: "var(--accent-blue)" }}>{departments.length}</div>
          <div className="metric-sub">{companyName || "Tập đoàn"} · Đồng bộ 100% cơ cấu tổ chức</div>
        </div>
        <div className="metric-card">
          <div className="metric-label">Tổng nhân sự AI biên chế</div>
          <div className="metric-value" style={{ color: "var(--signal-ok)" }}>{totalAgents}</div>
          <div className="metric-sub">Gồm Giám đốc phòng &amp; Chuyên viên AI (mã NV-AI)</div>
        </div>
        <div className="metric-card">
          <div className="metric-label">Cây thư mục &amp; Luật cứng</div>
          <div className="metric-value">{syncedFolderCount}/{departments.length}</div>
          <div className="metric-sub">Tự tạo / đổi tên / xóa thư mục + BUSINESS DATA</div>
        </div>
        <div className="metric-card">
          <div className="metric-label">Khai báo liên phòng &amp; CEO</div>
          <div className="metric-value" style={{ color: "#135638" }}>Tự động</div>
          <div className="metric-sub">Cập nhật DB · CEO Chat · Hợp đồng liên phòng</div>
        </div>
      </div>

      {/* LIVE SYNC RECEIPT AFTER CREATE / UPDATE / DELETE */}
      {lastReceipt && (
        <div
          className="card"
          style={{
            background: "#ffffff",
            border: "1px solid #cbd5e1",
          }}
        >
          <div className="row-head" style={{ alignItems: "flex-start" }}>
            <div style={{ display: "grid", gap: 6 }}>
              <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
                <CheckCircle2 size={16} color="#15803d" />
                <b style={{ color: "#14532d" }}>
                  Biên bản đồng bộ tự động:{" "}
                  {lastReceipt.action === "CREATE"
                    ? "THÀNH LẬP PHÒNG BAN MỚI"
                    : lastReceipt.action === "UPDATE"
                      ? "CẬP NHẬT PHÒNG BAN"
                      : "XÓA / GIẢI THỂ PHÒNG BAN"}{" "}
                  — {lastReceipt.department_name} ({lastReceipt.department_code})
                </b>
                <span className="pill pill-ok">{lastReceipt.timestamp}</span>
              </div>
              <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(220px, 1fr))", gap: 8, fontSize: "0.8rem" }}>
                <div>
                  <Database size={12} style={{ verticalAlign: "-2px" }} /> <b>Database:</b> {lastReceipt.db_sync.detail}
                </div>
                <div>
                  <FolderTree size={12} style={{ verticalAlign: "-2px" }} /> <b>Cây thư mục ({lastReceipt.folders_synced.length}):</b>{" "}
                  <code>{lastReceipt.folder_path}</code>
                </div>
                <div>
                  <Users size={12} style={{ verticalAlign: "-2px" }} /> <b>Nhân sự AI ({lastReceipt.hr_agents_registered.length}):</b>{" "}
                  {lastReceipt.hr_agents_registered.map((a) => `${a.display_name} (${a.employee_code})`).join(", ") || "Không có"}
                </div>
                <div>
                  <Megaphone size={12} style={{ verticalAlign: "-2px" }} /> <b>Khai báo toàn Tập đoàn:</b>{" "}
                  {lastReceipt.declared_to_ceo ? "Đã báo CEO Chat" : ""} · Thông báo tới <b>{lastReceipt.broadcast_departments_count} phòng ban khác</b> &amp; cập nhật Hợp đồng liên phòng.
                </div>
              </div>
            </div>
            <button className="btn btn-ghost btn-sm" onClick={() => setLastReceipt(null)}>
              <X size={15} />
            </button>
          </div>
        </div>
      )}

      {/* MAIN TOOLBAR & DEPARTMENT LIST */}
      <div className="card">
        <div className="card-head">
          <h2 style={{ display: "flex", alignItems: "center", gap: 8 }}>
            <Building2 size={18} /> Khối Văn Phòng ({filteredDepts.length})
          </h2>
          <div className="btn-row">
            <div style={{ position: "relative" }}>
              <Search size={14} style={{ position: "absolute", left: 10, top: "50%", transform: "translateY(-50%)", color: "var(--text-muted)" }} />
              <input
                placeholder="Tìm phòng ban, giám đốc, nhân viên..."
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                style={{ paddingLeft: 30, minWidth: 230 }}
              />
            </div>
            <button className="btn btn-secondary btn-sm" disabled={loading} onClick={() => loadDepartments()}>
              <RefreshCw size={13} /> Làm mới
            </button>
            <button className="btn btn-primary btn-sm" onClick={openCreateModal}>
              <Plus size={14} /> Thêm phòng ban mới
            </button>
          </div>
        </div>

        {loading ? (
          <p className="muted">Đang tải danh sách phòng ban và sơ đồ nhân sự AI...</p>
        ) : filteredDepts.length === 0 ? (
          <p className="muted">Không có phòng ban nào khớp từ khóa tìm kiếm.</p>
        ) : (
          <div
            style={{
              display: "grid",
              gridTemplateColumns: "repeat(auto-fill, minmax(min(100%, 440px), 1fr))",
              gap: 14,
            }}
          >
            {filteredDepts.map((d) => (
              <div
                key={d.id}
                className="org-dept-card"
                style={{
                  borderRadius: 14,
                  padding: 16,
                  display: "flex",
                  flexDirection: "column",
                  gap: 12,
                }}
              >
                {/* Department Card Header */}
                <div className="row-head" style={{ alignItems: "flex-start", gap: 10 }}>
                  <div style={{ minWidth: 0 }}>
                    <div style={{ display: "flex", alignItems: "center", gap: 6, flexWrap: "wrap" }}>
                      <span className="pill" style={{ fontWeight: 700 }}>{d.code}</span>
                      <b style={{ fontSize: "0.98rem", color: "var(--text-primary)" }}>{d.name}</b>
                    </div>
                    <div className="muted" style={{ fontSize: "0.82rem", marginTop: 4, lineHeight: 1.45 }}>
                      {d.description}
                    </div>
                  </div>
                  <div className="btn-row" style={{ flexWrap: "nowrap", gap: 5, flexShrink: 0 }}>
                    <button
                      className="btn btn-secondary btn-sm"
                      disabled={busy}
                      onClick={() => openEditModal(d)}
                    >
                      <Pencil size={12} /> Sửa
                    </button>
                    {d.is_core_protected ? (
                      <span className="pill" title="Khối điều hành lõi không thể xóa">
                        <Shield size={11} /> Khối lõi
                      </span>
                    ) : (
                      <button
                        className="btn btn-danger btn-sm"
                        disabled={busy}
                        onClick={() => handleDeleteDepartment(d)}
                      >
                        <Trash2 size={12} /> Xóa
                      </button>
                    )}
                  </div>
                </div>

                {/* Director Box */}
                <div
                  style={{
                    background: "#f8fafc",
                    border: "1px solid var(--border-hairline)",
                    borderRadius: 10,
                    padding: "10px 12px",
                    display: "grid",
                    gap: 5,
                  }}
                >
                  <div className="row-head" style={{ alignItems: "center" }}>
                    <div style={{ display: "flex", alignItems: "center", gap: 6, flexWrap: "wrap" }}>
                      <UserCheck size={14} color="#0284c7" />
                      <b style={{ fontSize: "0.86rem" }}>Giám đốc: {d.director.display_name}</b>
                      {d.director.employee_code && <code>{d.director.employee_code}</code>}
                      <span className="muted" style={{ fontSize: "0.78rem" }}>— {d.director.job_title}</span>
                    </div>
                    <span className="pill pill-blue" style={{ fontSize: "0.7rem" }}>
                      <Cpu size={10} /> {d.director.ai_model || "gpt-5.4"}
                    </span>
                  </div>
                  <div style={{ fontSize: "0.8rem", color: "#334155", lineHeight: 1.45 }}>
                    <b>Quyền hạn:</b> {d.director.authority || "Điều hành & phê duyệt đầu ra phòng"}
                  </div>
                  <div style={{ fontSize: "0.8rem", color: "#334155", lineHeight: 1.45 }}>
                    <b>Nhiệm vụ:</b> {d.director.duties || "Quản trị KPI & điều phối nhân sự AI"}
                  </div>
                  {d.director.skills && d.director.skills.length > 0 && (
                    <div style={{ display: "flex", gap: 5, flexWrap: "wrap", marginTop: 2 }}>
                      {d.director.skills.map((sk, i) => (
                        <span key={i} className="pill" style={{ fontSize: "0.71rem" }}>{sk}</span>
                      ))}
                    </div>
                  )}
                </div>

                {/* Employees Box (Grouped by Sub-Team / Nhóm chuyên môn) */}
                <div style={{ display: "grid", gap: 8 }}>
                  <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", flexWrap: "wrap", gap: 6 }}>
                    <span style={{ fontSize: "0.8rem", fontWeight: 700, color: "#475569" }}>
                      <Users size={13} style={{ verticalAlign: "-2px" }} /> Nhân sự phòng ({d.employees.length})
                      {Array.isArray(d.teams_summary) && d.teams_summary.length > 1 && (
                        <span className="pill" style={{ marginLeft: 6, fontSize: "0.69rem" }}>
                          {d.teams_summary.length} nhóm chuyên môn
                        </span>
                      )}
                    </span>
                    <span className="muted" style={{ fontSize: "0.74rem" }}>
                      Báo cáo: {d.reports_to}
                    </span>
                  </div>
                  {d.employees.length === 0 ? (
                    <div className="muted" style={{ fontSize: "0.78rem", fontStyle: "italic" }}>
                      Chưa có nhân viên bổ sung — bấm <b>Sửa</b> để thêm nhân viên phòng.
                    </div>
                  ) : (() => {
                    const grouped = new Map<string, typeof d.employees>();
                    for (const emp of d.employees) {
                      const t = (emp.team || d.name).trim() || d.name;
                      if (!grouped.has(t)) grouped.set(t, []);
                      grouped.get(t)!.push(emp);
                    }
                    const showTeamHeaders = grouped.size > 1;
                    return (
                      <div style={{ display: "grid", gap: 8 }}>
                        {Array.from(grouped.entries()).map(([teamName, members]) => (
                          <div
                            key={teamName}
                            style={{
                              display: "grid",
                              gap: 5,
                              ...(showTeamHeaders
                                ? {
                                    border: "1px solid #e2e8f0",
                                    borderRadius: 10,
                                    padding: "8px 10px",
                                    background: "#f8fafc",
                                  }
                                : {}),
                            }}
                          >
                            {showTeamHeaders && (
                              <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 6 }}>
                                <b style={{ fontSize: "0.79rem", color: "#0f172a" }}>{teamName}</b>
                                <span className="pill" style={{ fontSize: "0.68rem" }}>{members.length} nhân sự</span>
                              </div>
                            )}
                            {members.map((emp, eIdx) => (
                              <div
                                key={emp.agent_id || eIdx}
                                style={{
                                  border: "1px solid #e2e8f0",
                                  borderRadius: 9,
                                  padding: "8px 10px",
                                  background: "#ffffff",
                                  fontSize: "0.79rem",
                                  display: "grid",
                                  gap: 3,
                                }}
                              >
                                <div className="row-head" style={{ alignItems: "center" }}>
                                  <div>
                                    <b>{emp.display_name}</b>{" "}
                                    {emp.employee_code && <code>{emp.employee_code}</code>}{" "}
                                    <span className="muted">· {emp.job_title}</span>
                                  </div>
                                  <span className="pill" style={{ fontSize: "0.69rem" }}>{emp.ai_model || "gemini-2.5-flash"}</span>
                                </div>
                                <div><b>Chức năng:</b> {emp.functions || "Chuyên trách mảng nghiệp vụ"}</div>
                                <div><b>Nhiệm vụ:</b> {emp.duties || "Thực thi tác vụ & nộp báo cáo"}</div>
                                {emp.skills && emp.skills.length > 0 && (
                                  <div style={{ display: "flex", gap: 4, flexWrap: "wrap", marginTop: 2 }}>
                                    {emp.skills.map((s, si) => (
                                      <span key={si} className="pill" style={{ fontSize: "0.68rem" }}>{s}</span>
                                    ))}
                                  </div>
                                )}
                              </div>
                            ))}
                          </div>
                        ))}
                      </div>
                    );
                  })()}
                </div>

                {/* Sync Metadata Footer */}
                <div
                  style={{
                    borderTop: "1px solid var(--border-hairline)",
                    paddingTop: 8,
                    display: "flex",
                    alignItems: "center",
                    justifyContent: "space-between",
                    flexWrap: "wrap",
                    gap: 6,
                    fontSize: "0.73rem",
                    color: "var(--text-muted)",
                  }}
                >
                  <span>
                    <FolderTree size={11} style={{ verticalAlign: "-2px" }} /> <code>{d.path}</code>
                  </span>
                  <span className={`pill ${d.folder_exists ? "pill-ok" : "pill-warn"}`} style={{ fontSize: "0.69rem" }}>
                    {d.folder_exists ? "Thư mục & DB đồng bộ" : "Chưa tạo thư mục"}
                  </span>
                </div>
              </div>
            ))}
          </div>
        )}
      </div>

      {/* ADD / EDIT DEPARTMENT MODAL */}
      {modalMode && (
        <div className="modal-backdrop" onClick={() => !busy && setModalMode(null)}>
          <div
            className="modal-sheet"
            style={{ width: "min(980px, calc(100vw - 24px))" }}
            onClick={(e) => e.stopPropagation()}
          >
            <div className="modal-header">
              <h2 style={{ margin: 0 }}>
                {modalMode === "CREATE" ? "Thêm Phòng Ban" : `Sửa Phòng: ${form.name}`}
              </h2>
              <button className="btn btn-ghost btn-sm" disabled={busy} onClick={() => setModalMode(null)}>
                <X size={16} />
              </button>
            </div>

            <form onSubmit={handleSaveDepartment}>
              <div className="modal-body form-stack" style={{ maxHeight: "74vh", overflowY: "auto", display: "grid", gap: 18 }}>
                {/* SECTION 1: DEPARTMENT INFO */}
                <div style={{ border: "1px solid var(--border-hairline)", borderRadius: 12, padding: 16, display: "grid", gap: 12, background: "#ffffff" }}>
                  <h3 style={{ margin: 0, fontSize: "0.95rem", color: "#0f172a" }}>1. Thông tin &amp; Mô tả Phòng ban</h3>
                  <div className="org-grid-3">
                    <label className="org-form-field">
                      <span>Tên phòng ban *</span>
                      <input
                        required
                        placeholder="VD: PHÒNG PHÁP CHẾ & SỞ HỮU TRÍ TUỆ"
                        value={form.name}
                        onChange={(e) => setForm({ ...form, name: e.target.value })}
                      />
                    </label>
                    <label className="org-form-field">
                      <span>Mã phòng (viết tắt)</span>
                      <input
                        placeholder="VD: PC (tự sinh nếu trống)"
                        value={form.code}
                        onChange={(e) => setForm({ ...form, code: e.target.value.toUpperCase() })}
                      />
                    </label>
                    <label className="org-form-field">
                      <span>Trực thuộc / Báo cáo cho</span>
                      <input
                        value={form.reports_to}
                        onChange={(e) => setForm({ ...form, reports_to: e.target.value })}
                      />
                    </label>
                  </div>
                  <label className="org-form-field">
                    <span>Mô tả phòng ban (Chức năng tổng thể &amp; Sứ mệnh) *</span>
                    <textarea
                      required
                      rows={3}
                      placeholder="Mô tả rõ vai trò, phạm vi trách nhiệm và giá trị đầu ra của phòng ban trong Tập đoàn..."
                      value={form.description}
                      onChange={(e) => setForm({ ...form, description: e.target.value })}
                    />
                  </label>
                </div>

                {/* SECTION 2: DIRECTOR */}
                <div style={{ border: "1px solid #bae6fd", background: "#f8fafc", borderRadius: 12, padding: 16, display: "grid", gap: 12 }}>
                  <h3 style={{ margin: 0, fontSize: "0.95rem", color: "#0369a1", display: "flex", alignItems: "center", gap: 6 }}>
                    <UserCheck size={16} /> 2. Giám đốc phòng (Quyền hạn · Nhiệm vụ · Kỹ năng)
                  </h3>
                  <div className="org-grid-3">
                    <label className="org-form-field">
                      <span>Tên Giám đốc phòng *</span>
                      <input
                        required
                        placeholder="VD: Minh Quân"
                        value={form.director.display_name}
                        onChange={(e) =>
                          setForm({ ...form, director: { ...form.director, display_name: e.target.value } })
                        }
                      />
                    </label>
                    <label className="org-form-field">
                      <span>Chức vụ chính thức *</span>
                      <input
                        required
                        placeholder="VD: Giám đốc Pháp chế"
                        value={form.director.job_title}
                        onChange={(e) =>
                          setForm({ ...form, director: { ...form.director, job_title: e.target.value } })
                        }
                      />
                    </label>
                    <label className="org-form-field">
                      <span>Model AI phụ trách</span>
                      <select
                        value={`${form.director.ai_provider}|${form.director.ai_model}`}
                        onChange={(e) => {
                          const [ai_provider, ai_model] = e.target.value.split("|");
                          setForm({ ...form, director: { ...form.director, ai_provider, ai_model } });
                        }}
                      >
                        {modelOptions.map((m) => (
                          <option key={`${m.provider}|${m.model}`} value={`${m.provider}|${m.model}`}>
                            {m.label}
                          </option>
                        ))}
                      </select>
                    </label>
                  </div>
                  <div className="org-grid-2">
                    <label className="org-form-field">
                      <span>Quyền hạn Giám đốc *</span>
                      <textarea
                        required
                        rows={3}
                        placeholder="VD: Ký duyệt hợp đồng mẫu, phân công nhân sự AI trong phòng, đề xuất ngân sách phòng..."
                        value={form.director.authority}
                        onChange={(e) =>
                          setForm({ ...form, director: { ...form.director, authority: e.target.value } })
                        }
                      />
                    </label>
                    <label className="org-form-field">
                      <span>Nhiệm vụ Giám đốc *</span>
                      <textarea
                        required
                        rows={3}
                        placeholder="VD: Nhận lệnh từ CEO/Chủ tịch, soát xét rủi ro pháp lý, báo cáo định kỳ..."
                        value={form.director.duties}
                        onChange={(e) =>
                          setForm({ ...form, director: { ...form.director, duties: e.target.value } })
                        }
                      />
                    </label>
                  </div>
                  <label className="org-form-field">
                    <span>Kỹ năng Giám đốc (cách nhau bằng dấu phẩy)</span>
                    <input
                      placeholder="VD: Luật doanh nghiệp, Quản trị hợp đồng, Điều phối AI Agents, Kiểm soát rủi ro"
                      value={form.director.skillsText}
                      onChange={(e) =>
                        setForm({ ...form, director: { ...form.director, skillsText: e.target.value } })
                      }
                    />
                  </label>
                </div>

                {/* SECTION 3: EMPLOYEES */}
                <div style={{ border: "1px solid var(--border-hairline)", borderRadius: 12, padding: 16, display: "grid", gap: 12, background: "#ffffff" }}>
                  <div className="row-head" style={{ alignItems: "center" }}>
                    <h3 style={{ margin: 0, fontSize: "0.95rem", color: "#0f172a", display: "flex", alignItems: "center", gap: 6 }}>
                      <Users size={16} /> 3. Nhân viên phòng ({form.employees.length}) — Chức năng · Nhiệm vụ · Kỹ năng
                    </h3>
                    <button type="button" className="btn btn-secondary btn-sm" onClick={addEmployeeRow}>
                      <Plus size={13} /> Thêm nhân viên
                    </button>
                  </div>

                  {form.employees.length === 0 ? (
                    <p className="muted" style={{ margin: 0 }}>
                      Chưa có nhân viên phụ trách riêng. Bấm <b>Thêm nhân viên</b> để bổ sung nhân sự AI cho phòng.
                    </p>
                  ) : (
                    <div style={{ display: "grid", gap: 12 }}>
                      {form.employees.map((emp, idx) => (
                        <div
                          key={idx}
                          style={{
                            border: "1px solid #e2e8f0",
                            borderRadius: 10,
                            padding: 14,
                            background: "#f8fafc",
                            display: "grid",
                            gap: 10,
                          }}
                        >
                          <div className="row-head" style={{ alignItems: "center" }}>
                            <b style={{ fontSize: "0.85rem", color: "#0f172a" }}>
                              Nhân viên #{idx + 1} {emp.employee_code ? `(${emp.employee_code})` : "(Sẽ tự cấp mã NV-AI)"}
                            </b>
                            <button
                              type="button"
                              className="btn btn-danger btn-sm"
                              onClick={() => removeEmployeeRow(idx)}
                            >
                              <Trash2 size={12} /> Xóa dòng
                            </button>
                          </div>

                          <div className="org-grid-3">
                            <label className="org-form-field">
                              <span>Tên nhân viên AI *</span>
                              <input
                                placeholder="VD: Thảo Vy"
                                value={emp.display_name}
                                onChange={(e) => updateEmployeeField(idx, "display_name", e.target.value)}
                              />
                            </label>
                            <label className="org-form-field">
                              <span>Chức danh / Vị trí</span>
                              <input
                                placeholder="VD: Chuyên viên Hợp đồng & Sở hữu trí tuệ"
                                value={emp.job_title}
                                onChange={(e) => updateEmployeeField(idx, "job_title", e.target.value)}
                              />
                            </label>
                            <label className="org-form-field">
                              <span>Model AI</span>
                              <select
                                value={`${emp.ai_provider}|${emp.ai_model}`}
                                onChange={(e) => {
                                  const [prov, mod] = e.target.value.split("|");
                                  updateEmployeeField(idx, "ai_provider", prov);
                                  updateEmployeeField(idx, "ai_model", mod);
                                }}
                              >
                                {modelOptions.map((m) => (
                                  <option key={`${m.provider}|${m.model}`} value={`${m.provider}|${m.model}`}>
                                    {m.label}
                                  </option>
                                ))}
                              </select>
                            </label>
                          </div>

                          <div className="org-grid-2">
                            <label className="org-form-field">
                              <span>Chức năng nhân viên</span>
                              <textarea
                                rows={2}
                                placeholder="VD: Soạn thảo & rà soát hợp đồng gia công, hồ sơ đăng ký nhãn hiệu..."
                                value={emp.functions}
                                onChange={(e) => updateEmployeeField(idx, "functions", e.target.value)}
                              />
                            </label>
                            <label className="org-form-field">
                              <span>Nhiệm vụ cụ thể</span>
                              <textarea
                                rows={2}
                                placeholder="VD: Kiểm tra điều khoản thanh toán, lập báo cáo rủi ro hàng tuần..."
                                value={emp.duties}
                                onChange={(e) => updateEmployeeField(idx, "duties", e.target.value)}
                              />
                            </label>
                          </div>

                          <div className="org-grid-2">
                            <label className="org-form-field">
                              <span>Nhóm chuyên môn</span>
                              <input
                                placeholder="VD: Nhóm Quảng Cáo, Nhóm Nghiên Cứu & Tìm Kiếm (RnD), Nhóm Làm Content..."
                                value={emp.team}
                                onChange={(e) => updateEmployeeField(idx, "team", e.target.value)}
                              />
                            </label>
                            <label className="org-form-field">
                              <span>Kỹ năng nhân viên (cách nhau bằng dấu phẩy)</span>
                              <input
                                placeholder="VD: Meta/Google/TikTok/Zalo Ads, Phân tích Adset, Báo cáo 6 hạng mục"
                                value={emp.skillsText}
                                onChange={(e) => updateEmployeeField(idx, "skillsText", e.target.value)}
                              />
                            </label>
                          </div>
                        </div>
                      ))}
                    </div>
                  )}
                </div>

                {/* AUTO-SYNC GUARANTEE BOX */}
                <div
                  style={{
                    background: "#f0f9ff",
                    border: "1px solid #bae6fd",
                    borderRadius: 10,
                    padding: "10px 14px",
                    fontSize: "0.8rem",
                    color: "#0c4a6e",
                    lineHeight: 1.5,
                  }}
                >
                  <b>Đồng bộ tự động 1-Click khi lưu:</b> Hệ thống sẽ tự động cập nhật <b>Database (MySQL + JSON Store)</b>, khởi tạo/đổi tên <b>cây thư mục phòng ban</b> (<code>AGENTS.md</code>, <code>KPI/</code>, <code>YEU-CAU/</code>, <code>BAO-CAO/</code>, <code>SAN-PHAM/</code>, <code>Rule_for_Agents/</code>, <code>BUSINESS DATA/IN &amp; OUT</code>), cấp mã <b>NV-AI</b> tại Phòng Nhân sự, và gửi thông báo khai báo tới <b>CEO &amp; toàn bộ các phòng ban còn lại</b>.
                </div>
              </div>

              <div className="modal-footer">
                <button type="button" className="btn btn-secondary" disabled={busy} onClick={() => setModalMode(null)}>
                  Hủy
                </button>
                <button type="submit" className="btn btn-primary" disabled={busy}>
                  {busy
                    ? "Đang đồng bộ DB · Thư mục · CEO..."
                    : modalMode === "CREATE"
                      ? "Tạo phòng ban & Đồng bộ toàn Tập đoàn"
                      : "Lưu thay đổi & Đồng bộ toàn Tập đoàn"}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
}
