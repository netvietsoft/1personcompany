"use client";

import React, { useCallback, useEffect, useMemo, useState } from "react";
import {
  Check,
  Cpu,
  Download,
  GitBranch,
  KeyRound,
  Plug,
  Plus,
  RefreshCw,
  Search,
  ShieldCheck,
  SlidersHorizontal,
  Sparkles,
  Wrench,
  X,
  Zap,
} from "lucide-react";
import RuntimeAutomationPanel from "./RuntimeAutomationPanel";
import BrowserAuthVaultPanel from "./BrowserAuthVaultPanel";
import type { AiProviderInfo, DepartmentSummary } from "@/lib/types";
import type {
  CapabilityRoute,
  CeoDispatchMode,
  CeoDispatchPolicy,
  DepartmentAutonomyPermission,
  DepartmentModelProfile,
  EffectiveModelResolution,
  InstalledRepoRecord,
  InstalledSkillRecord,
} from "@/lib/autonomy-service";
import type { ConnectorKind, ExternalConnector } from "@/lib/connectors-service";

interface SmartAutonomyPanelProps {
  departments: DepartmentSummary[];
  providers: AiProviderInfo[];
  initialSubView?: "routing" | "connectors" | "discovery" | "runtime" | "vault";
  onNotify: (msg: string, err?: boolean) => void;
  onDataChanged: () => Promise<void>;
}

const KIND_LABELS: Record<ConnectorKind, string> = {
  MCP_SERVER: "MCP Server",
  REST_API: "REST API",
  OAUTH_TOKEN: "OAuth / Token",
  WEBHOOK: "Webhook",
  BROWSER_CLI: "Browser / CLI",
};

const CONN_STATUS_META: Record<string, { label: string; cls: string }> = {
  CONNECTED: { label: "Đã kết nối", cls: "pill-ok" },
  READY_LOCAL: { label: "Sẵn sàng máy chủ", cls: "pill-ok" },
  NEEDS_TOKEN: { label: "Cần nạp Token", cls: "pill-warn" },
  OFFLINE: { label: "Ngoại tuyến / Lỗi", cls: "pill-danger" },
  UNCHECKED: { label: "Chưa kiểm tra", cls: "pill" },
};

const MODALITY_LABELS: Record<string, string> = {
  text: "Lập luận / Văn bản",
  code: "Lập trình (Code)",
  image: "Sinh Ảnh (Image)",
  video: "Sinh Video (Veo 3)",
  media: "Media Local 0-Token",
};

export default function SmartAutonomyPanel({
  departments,
  providers,
  initialSubView = "routing",
  onNotify,
  onDataChanged,
}: SmartAutonomyPanelProps) {
  const [subView, setSubView] = useState<"routing" | "connectors" | "discovery" | "runtime" | "vault">(initialSubView);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (typeof window === "undefined") return;
    const t = new URLSearchParams(window.location.search).get("tab");
    if (t === "vault" || t === "runtime" || t === "connectors" || t === "discovery" || t === "routing") {
      setSubView(t);
    }
  }, []);

  // Routing state
  const [capRoutes, setCapRoutes] = useState<Array<CapabilityRoute & { resolution?: EffectiveModelResolution }>>([]);
  const [deptProfiles, setDeptProfiles] = useState<
    Record<string, DepartmentModelProfile & { resolution?: EffectiveModelResolution }>
  >({});
  const [routingProviders, setRoutingProviders] = useState<AiProviderInfo[]>(providers);
  const [ceoPolicy, setCeoPolicy] = useState<CeoDispatchPolicy | null>(null);
  const [effectiveCeoBrain, setEffectiveCeoBrain] = useState<{
    provider: string;
    model: string;
    is_configured_ceo_healthy: boolean;
  } | null>(null);
  const [healthyProviders, setHealthyProviders] = useState<Array<{ id: string; name: string; default_model: string }>>([]);

  // Connectors state
  const [connectors, setConnectors] = useState<
    Array<ExternalConnector & { token_configured?: boolean; token_masked?: string }>
  >([]);
  const [connDeptFilter, setConnDeptFilter] = useState("");
  const [connKindFilter, setConnKindFilter] = useState("");

  // Discovery (Skills & GitHub) state
  const [policy, setPolicy] = useState<any>(null);
  const [deptPerms, setDeptPerms] = useState<DepartmentAutonomyPermission[]>([]);
  const [skills, setSkills] = useState<InstalledSkillRecord[]>([]);
  const [repos, setRepos] = useState<InstalledRepoRecord[]>([]);
  const [ghQuery, setGhQuery] = useState("mcp server automation");
  const [ghResults, setGhResults] = useState<any[]>([]);
  const [ghSearching, setGhSearching] = useState(false);

  // Popups
  const [editingCap, setEditingCap] = useState<CapabilityRoute | null>(null);
  const [editingDeptRoute, setEditingDeptRoute] = useState<{
    department_id: string;
    department_name: string;
    primary_provider: string;
    primary_model: string;
    fallback_provider: string;
    fallback_model: string;
    notes: string;
    apply_to_agents: boolean;
  } | null>(null);
  const [showNewConnModal, setShowNewConnModal] = useState(false);
  const [editingConn, setEditingConn] = useState<
    (ExternalConnector & { token_value?: string }) | null
  >(null);
  const [showInstallSkillModal, setShowInstallSkillModal] = useState(false);

  // Popup forms
  const [newConnForm, setNewConnForm] = useState({
    name: "",
    kind: "MCP_SERVER" as ConnectorKind,
    category: "External App",
    endpoint_or_command: "",
    env_token_key: "",
    token_value: "",
    capabilities: "Kết nối dữ liệu, tự động thao tác ứng dụng ngoài",
    assigned_departments: ["orch-marketing", "orch-san-pham-cong-nghe"] as string[],
    auto_pull_schedule: "Hằng ngày · 09:00",
    description: "",
  });

  const [skillForm, setSkillForm] = useState({
    slug: "",
    name: "",
    description: "",
    source_url: "",
    instructions_markdown: "",
    assigned_departments: ["ALL_DEPARTMENTS"] as string[],
  });

  const effectiveProviders = routingProviders.length > 0 ? routingProviders : providers;

  const getModelsFor = useCallback(
    (provId: string) => effectiveProviders.find((p) => p.id === provId)?.models || [],
    [effectiveProviders]
  );

  const loadRouting = useCallback(async () => {
    try {
      const r = await fetch("/api/routing").then((x) => x.json());
      if (r.ok) {
        setCapRoutes(r.capability_routing || []);
        setDeptProfiles(r.department_model_profiles || {});
        if (r.providers?.length) setRoutingProviders(r.providers);
        if (r.ceo_dispatch_policy) setCeoPolicy(r.ceo_dispatch_policy);
        if (r.effective_ceo_brain) setEffectiveCeoBrain(r.effective_ceo_brain);
        if (r.healthy_providers) setHealthyProviders(r.healthy_providers);
      }
    } catch {}
  }, []);

  const loadConnectors = useCallback(async () => {
    try {
      const r = await fetch("/api/connectors").then((x) => x.json());
      if (r.ok) setConnectors(r.connectors || []);
    } catch {}
  }, []);

  const loadAutonomy = useCallback(async () => {
    try {
      const r = await fetch("/api/autonomy").then((x) => x.json());
      if (r.ok) {
        setPolicy(r.policy || null);
        setDeptPerms(r.department_permissions || []);
        setSkills(r.installed_skills || []);
        setRepos(r.installed_repos || []);
      }
    } catch {}
  }, []);

  useEffect(() => {
    loadRouting();
    loadConnectors();
    loadAutonomy();
  }, [loadRouting, loadConnectors, loadAutonomy]);

  useEffect(() => {
    setSubView(initialSubView);
  }, [initialSubView]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      setEditingCap(null);
      setEditingDeptRoute(null);
      setShowNewConnModal(false);
      setEditingConn(null);
      setShowInstallSkillModal(false);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  const filteredConnectors = useMemo(() => {
    return connectors.filter((c) => {
      if (connDeptFilter && !c.assigned_departments.includes(connDeptFilter)) return false;
      if (connKindFilter && c.kind !== connKindFilter) return false;
      return true;
    });
  }, [connectors, connDeptFilter, connKindFilter]);

  const deptNameMap = useMemo(() => {
    const m: Record<string, string> = {};
    for (const d of departments) m[d.department_id] = d.department_name;
    return m;
  }, [departments]);

  // Handlers
  const handleUpdateCeoPolicy = async (patch: Partial<CeoDispatchPolicy>) => {
    setBusy(true);
    try {
      const res = await fetch("/api/routing", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ kind: "ceo_policy", ...patch }),
      }).then((r) => r.json());
      if (!res.ok) throw new Error(res.error);
      if (res.ceo_dispatch_policy) setCeoPolicy(res.ceo_dispatch_policy);
      if (res.effective_ceo_brain) setEffectiveCeoBrain(res.effective_ceo_brain);
      if (res.capability_routing) setCapRoutes(res.capability_routing);
      if (res.department_model_profiles) setDeptProfiles(res.department_model_profiles);
      onNotify(
        patch.mode === "SINGLE_CEO_HUB"
          ? "Đã bật chế độ 1 CEO gọi phân công tập trung cho toàn bộ Agent bên dưới."
          : patch.mode === "MULTI_MODEL_AUTO_FALLBACK"
          ? "Đã bật chế độ Đa Model theo Setting (thiếu model chuyên biệt tự động lùi về CEO)."
          : "Đã cập nhật cấu hình CEO trung tâm."
      );
    } catch (err: any) {
      onNotify(err?.message || "Lỗi cập nhật chế độ CEO", true);
    } finally {
      setBusy(false);
    }
  };

  const handleSaveCapRoute = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!editingCap) return;
    setBusy(true);
    try {
      const res = await fetch("/api/routing", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          kind: "capability",
          capability_id: editingCap.capability_id,
          primary_provider: editingCap.primary_provider,
          primary_model: editingCap.primary_model,
          fallback_provider: editingCap.fallback_provider,
          fallback_model: editingCap.fallback_model,
        }),
      }).then((r) => r.json());
      if (!res.ok) throw new Error(res.error);
      onNotify(`Đã cập nhật model cho "${editingCap.label}" ➔ ${editingCap.primary_provider}/${editingCap.primary_model}.`);
      setEditingCap(null);
      await loadRouting();
    } catch (err: any) {
      onNotify(err?.message || "Lỗi cập nhật tuyến model", true);
    } finally {
      setBusy(false);
    }
  };

  const handleSaveDeptProfile = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!editingDeptRoute) return;
    setBusy(true);
    try {
      const res = await fetch("/api/routing", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          kind: "department",
          department_id: editingDeptRoute.department_id,
          primary_provider: editingDeptRoute.primary_provider,
          primary_model: editingDeptRoute.primary_model,
          fallback_provider: editingDeptRoute.fallback_provider,
          fallback_model: editingDeptRoute.fallback_model,
          notes: editingDeptRoute.notes,
          apply_to_agents: editingDeptRoute.apply_to_agents,
        }),
      }).then((r) => r.json());
      if (!res.ok) throw new Error(res.error);
      onNotify(
        `Đã cập nhật model cho ${editingDeptRoute.department_name} (${editingDeptRoute.primary_provider}/${editingDeptRoute.primary_model})` +
          (res.agents_updated > 0 ? ` và đồng bộ ${res.agents_updated} nhân sự.` : ".")
      );
      setEditingDeptRoute(null);
      await loadRouting();
      await onDataChanged();
    } catch (err: any) {
      onNotify(err?.message || "Lỗi lưu model phòng ban", true);
    } finally {
      setBusy(false);
    }
  };

  const handleCreateConnector = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    try {
      const res = await fetch("/api/connectors", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(newConnForm),
      }).then((r) => r.json());
      if (!res.ok) throw new Error(res.error);
      onNotify(`Đã cắm kết nối "${res.connector.name}" cho ${res.connector.assigned_departments.length} phòng ban.`);
      setShowNewConnModal(false);
      setNewConnForm({ ...newConnForm, name: "", endpoint_or_command: "", env_token_key: "", token_value: "", description: "" });
      await loadConnectors();
    } catch (err: any) {
      onNotify(err?.message || "Lỗi thêm kết nối", true);
    } finally {
      setBusy(false);
    }
  };

  const handleSaveConnectorEdit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!editingConn) return;
    setBusy(true);
    try {
      const res = await fetch("/api/connectors", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          connector_id: editingConn.connector_id,
          endpoint_or_command: editingConn.endpoint_or_command,
          assigned_departments: editingConn.assigned_departments,
          auto_pull_schedule: editingConn.auto_pull_schedule,
          enabled: editingConn.enabled,
          token_value: editingConn.token_value || undefined,
        }),
      }).then((r) => r.json());
      if (!res.ok) throw new Error(res.error);
      onNotify(`Đã lưu cấu hình & đồng bộ kết nối "${editingConn.name}" xuống các phòng đã chọn.`);
      setEditingConn(null);
      await loadConnectors();
    } catch (err: any) {
      onNotify(err?.message || "Lỗi lưu kết nối", true);
    } finally {
      setBusy(false);
    }
  };

  const handleTestConnector = async (connectorId: string) => {
    setBusy(true);
    try {
      const res = await fetch("/api/connectors", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "TEST", connector_id: connectorId }),
      }).then((r) => r.json());
      if (!res.ok) throw new Error(res.error);
      const okState = res.connector.last_status === "CONNECTED" || res.connector.last_status === "READY_LOCAL";
      onNotify(`${res.connector.name}: ${res.connector.last_message}`, !okState);
      await loadConnectors();
    } catch (err: any) {
      onNotify(err?.message || "Lỗi kiểm tra kết nối", true);
    } finally {
      setBusy(false);
    }
  };

  const handleTogglePerm = async (
    perm: DepartmentAutonomyPermission,
    field: keyof Pick<
      DepartmentAutonomyPermission,
      "can_search_install_skills" | "can_search_clone_github" | "can_connect_external_mcp_api" | "can_pull_external_data"
    >
  ) => {
    setBusy(true);
    try {
      const res = await fetch("/api/autonomy", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "UPDATE_PERMISSION",
          department_id: perm.department_id,
          [field]: !perm[field],
        }),
      }).then((r) => r.json());
      if (!res.ok) throw new Error(res.error);
      await loadAutonomy();
      onNotify(`Đã cập nhật quyền tự chủ cho ${perm.department_name}.`);
    } catch (err: any) {
      onNotify(err?.message || "Lỗi cập nhật quyền", true);
    } finally {
      setBusy(false);
    }
  };

  const handleSearchGitHub = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!ghQuery.trim()) return;
    setGhSearching(true);
    try {
      const res = await fetch("/api/autonomy", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "SEARCH_GITHUB", query: ghQuery }),
      }).then((r) => r.json());
      if (!res.ok) {
        onNotify(res.error || "Không tìm được trên GitHub", true);
        setGhResults([]);
      } else {
        setGhResults(res.items || []);
        onNotify(`Tìm thấy ${(res.items || []).length} kho GitHub phù hợp.`);
      }
    } catch (err: any) {
      onNotify(err?.message || "Lỗi tìm GitHub", true);
    } finally {
      setGhSearching(false);
    }
  };

  const handleCloneRepo = async (repoItem: any, skipClone = false) => {
    setBusy(true);
    try {
      const res = await fetch("/api/autonomy", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "CLONE_GITHUB_REPO",
          full_name: repoItem.full_name,
          html_url: repoItem.html_url,
          license: repoItem.license,
          stars: repoItem.stars,
          purpose: repoItem.description,
          skip_git_clone: skipClone,
        }),
      }).then((r) => r.json());
      if (!res.ok) throw new Error(res.error);
      onNotify(
        skipClone
          ? `Đã lưu ${repoItem.full_name} vào danh mục kho mã nguồn Tập đoàn.`
          : `Đã clone ${repoItem.full_name} về ${res.repo.local_path} sẵn sàng cho Agent sử dụng.`
      );
      await loadAutonomy();
    } catch (err: any) {
      onNotify(err?.message || "Lỗi tích hợp repo GitHub", true);
    } finally {
      setBusy(false);
    }
  };

  const handleInstallSkill = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    try {
      const res = await fetch("/api/autonomy", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "INSTALL_SKILL", ...skillForm }),
      }).then((r) => r.json());
      if (!res.ok) throw new Error(res.error);
      onNotify(`Đã cài đặt Skill "${res.skill.name}" vào ${res.skill.path} cho toàn Tập đoàn.`);
      setShowInstallSkillModal(false);
      setSkillForm({ slug: "", name: "", description: "", source_url: "", instructions_markdown: "", assigned_departments: ["ALL_DEPARTMENTS"] });
      await loadAutonomy();
    } catch (err: any) {
      onNotify(err?.message || "Lỗi cài đặt Skill", true);
    } finally {
      setBusy(false);
    }
  };

  return (
    <>
      <div className="row-head" style={{ marginBottom: 16, alignItems: "center" }}>
        <div className="segmented-wrap">
          <div className="segmented">
            <button className={`segmented-btn ${subView === "routing" ? "active" : ""}`} onClick={() => setSubView("routing")}>
              <Cpu size={14} /> Đa Model theo Phòng &amp; Chức năng
            </button>
            <button className={`segmented-btn ${subView === "connectors" ? "active" : ""}`} onClick={() => setSubView("connectors")}>
              <Plug size={14} /> MCP · API · Token Ngoài ({connectors.length})
            </button>
            <button className={`segmented-btn ${subView === "discovery" ? "active" : ""}`} onClick={() => setSubView("discovery")}>
              <Sparkles size={14} /> Skills &amp; GitHub Tự chủ ({skills.length + repos.length})
            </button>
            <button className={`segmented-btn ${subView === "runtime" ? "active" : ""}`} onClick={() => setSubView("runtime")}>
              <Zap size={14} /> Thực thi Paseo · Chrome · Playwright · LDPlayer
            </button>
            <button className={`segmented-btn ${subView === "vault" ? "active" : ""}`} onClick={() => setSubView("vault")}>
              <KeyRound size={14} /> Kho Tài khoản &amp; Cookie AI
            </button>
          </div>
        </div>

        <div className="btn-row">
          {subView === "connectors" && (
            <button className="btn btn-primary btn-sm" onClick={() => setShowNewConnModal(true)}>
              <Plus size={14} /> Cắm MCP / API / Token mới
            </button>
          )}
          {subView === "discovery" && (
            <button className="btn btn-primary btn-sm" onClick={() => setShowInstallSkillModal(true)}>
              <Plus size={14} /> Cài Skill mới
            </button>
          )}
        </div>
      </div>

      {/* ================================================================
          SUBVIEW 5: AI BROWSER SESSION & CREDENTIAL VAULT (PLAYWRIGHT AUTO-LOGIN)
          ================================================================ */}
      {subView === "vault" && <BrowserAuthVaultPanel onNotify={onNotify} />}

      {/* ================================================================
          SUBVIEW 4: UNIVERSAL EXECUTION RUNTIME BASE (PASEO · CHROME DEVTOOLS · PLAYWRIGHT · LDPLAYER · CLOUD WORKER)
          ================================================================ */}
      {subView === "runtime" && (
        <RuntimeAutomationPanel
          departments={departments}
          onNotify={onNotify}
          onDataChanged={onDataChanged}
        />
      )}

      {/* ================================================================
          SUBVIEW 1: FLEXIBLE MULTI-MODEL ROUTING (1-CEO HUB OR MULTI-MODEL AUTO-FALLBACK)
          ================================================================ */}
      {subView === "routing" && (
        <>
          {/* 1-CEO DISPATCH MODE & GRACEFUL FALLBACK PANEL */}
          {ceoPolicy && (
            <div className="card">
              <div className="card-head">
                <div>
                  <h2>Chế độ Điều hành CEO &amp; Tự động hạ cánh khi không đủ Model</h2>
                  <div className="muted">
                    Các Agent đã nằm sẵn phía dưới — bạn có thể chỉ cần 1 CEO gọi phân công toàn Tập đoàn, hoặc quy định bảng Setting đa model rồi để CEO tự phân công &amp; tự thế thân nếu chưa đủ Key.
                  </div>
                </div>
                <span className="pill pill-ok">
                  CEO thực chạy: <b>{effectiveCeoBrain?.provider}/{effectiveCeoBrain?.model}</b>
                </span>
              </div>

              <div className="grid-2" style={{ marginBottom: 14 }}>
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => handleUpdateCeoPolicy({ mode: "SINGLE_CEO_HUB" as CeoDispatchMode })}
                  style={{
                    textAlign: "left",
                    padding: "14px 16px",
                    borderRadius: 12,
                    cursor: "pointer",
                    background: ceoPolicy.mode === "SINGLE_CEO_HUB" ? "var(--accent-blue-soft)" : "#ffffff",
                    border: ceoPolicy.mode === "SINGLE_CEO_HUB" ? "2px solid var(--accent-blue)" : "1px solid var(--border-strong)",
                  }}
                >
                  <div className="row-head" style={{ marginBottom: 4 }}>
                    <b style={{ color: "var(--text-primary)" }}>Chế độ 1: Chỉ dùng 1 CEO gọi phân công</b>
                    {ceoPolicy.mode === "SINGLE_CEO_HUB" && <span className="pill pill-blue">Đang bật</span>}
                  </div>
                  <div className="muted">
                    Không cần nạp đủ nhiều hãng AI. Chỉ cần 1 model CEO đang hoạt động để trực tiếp phân công và điều phối toàn bộ 10 phòng / 80+ Agent phía dưới.
                  </div>
                </button>

                <button
                  type="button"
                  disabled={busy}
                  onClick={() => handleUpdateCeoPolicy({ mode: "MULTI_MODEL_AUTO_FALLBACK" as CeoDispatchMode })}
                  style={{
                    textAlign: "left",
                    padding: "14px 16px",
                    borderRadius: 12,
                    cursor: "pointer",
                    background: ceoPolicy.mode === "MULTI_MODEL_AUTO_FALLBACK" ? "var(--accent-blue-soft)" : "#ffffff",
                    border: ceoPolicy.mode === "MULTI_MODEL_AUTO_FALLBACK" ? "2px solid var(--accent-blue)" : "1px solid var(--border-strong)",
                  }}
                >
                  <div className="row-head" style={{ marginBottom: 4 }}>
                    <b style={{ color: "var(--text-primary)" }}>Chế độ 2: Đa Model theo Setting (Thiếu tự lùi về CEO)</b>
                    {ceoPolicy.mode === "MULTI_MODEL_AUTO_FALLBACK" && <span className="pill pill-blue">Đang bật</span>}
                  </div>
                  <div className="muted">
                    Ưu tiên model chuyên biệt đã cài (Claude CEO, Codex Code, Gemini Ảnh, Veo 3 Video...). Nếu hãng nào thiếu Key/hết Token, CEO tự động thế thân xử lý không bị dừng công ty.
                  </div>
                </button>
              </div>

              <div className="form-row-2" style={{ marginBottom: 12 }}>
                <label style={{ display: "flex", flexDirection: "column", gap: 5, fontSize: "0.82rem", fontWeight: 600 }}>
                  Hãng AI chạy CEO Trung tâm
                  <select
                    value={ceoPolicy.ceo_master_provider}
                    disabled={busy}
                    onChange={(e) => {
                      const p = e.target.value;
                      const ms = getModelsFor(p);
                      handleUpdateCeoPolicy({ ceo_master_provider: p, ceo_master_model: ms[0]?.id || "" });
                    }}
                  >
                    {effectiveProviders.filter((p) => p.id !== "local").map((p) => (
                      <option key={p.id} value={p.id}>
                        {p.name} {healthyProviders.some((h) => h.id === p.id) ? "✓ (Đang có Key/Sẵn sàng)" : "(Chưa có Key)"}
                      </option>
                    ))}
                  </select>
                </label>

                <label style={{ display: "flex", flexDirection: "column", gap: 5, fontSize: "0.82rem", fontWeight: 600 }}>
                  Model CEO Trung tâm
                  <select
                    value={ceoPolicy.ceo_master_model}
                    disabled={busy}
                    onChange={(e) => handleUpdateCeoPolicy({ ceo_master_model: e.target.value })}
                  >
                    {getModelsFor(ceoPolicy.ceo_master_provider).map((m) => (
                      <option key={m.id} value={m.id}>{m.id} — {m.tier}</option>
                    ))}
                  </select>
                </label>
              </div>

              <div className="btn-row">
                <label className="dept-check-item" style={{ background: "#ffffff" }}>
                  <input
                    type="checkbox"
                    checked={ceoPolicy.auto_fallback_to_ceo_when_missing}
                    disabled={busy}
                    onChange={(e) => handleUpdateCeoPolicy({ auto_fallback_to_ceo_when_missing: e.target.checked })}
                  />
                  <span>Tự động lùi về CEO khi không đủ Key / Model chuyên biệt</span>
                </label>
                <label className="dept-check-item" style={{ background: "#ffffff" }}>
                  <input
                    type="checkbox"
                    checked={ceoPolicy.auto_cascade_to_department_agents}
                    disabled={busy}
                    onChange={(e) => handleUpdateCeoPolicy({ auto_cascade_to_department_agents: e.target.checked })}
                  />
                  <span>CEO tự phân công thẳng xuống Agent thực thi bên dưới</span>
                </label>
              </div>
            </div>
          )}

          <div className="card">
            <div className="card-head">
              <div>
                <h2>Định tuyến Model theo Chức năng chuyên biệt (Đa phương thức)</h2>
                <div className="muted">
                  Setting ưu tiên cho từng loại việc (Claude · Codex · Gemini Image · Veo 3...) kèm trạng thái thực chạy hiện tại.
                </div>
              </div>
            </div>

            <div className="provider-grid">
              {capRoutes.map((r) => {
                const res = r.resolution;
                const isSpec = res?.runtime_mode === "SPECIALIST_ACTIVE";
                return (
                  <div key={r.capability_id} className="provider-card">
                    <div>
                      <div className="row-head" style={{ marginBottom: 6 }}>
                        <b>{r.label}</b>
                        <span className="pill pill-blue">{MODALITY_LABELS[r.modality] || r.modality}</span>
                      </div>
                      <div className="muted" style={{ marginBottom: 10 }}>{r.description}</div>
                      <div className="kv-list">
                        <div className="kv-row">
                          <span className="kv-label">Setting mong muốn</span>
                          <span className="kv-value"><code>{r.primary_provider}/{r.primary_model}</code></span>
                        </div>
                        <div className="kv-row">
                          <span className="kv-label">Dự phòng</span>
                          <span className="kv-value"><code>{r.fallback_provider}/{r.fallback_model}</code></span>
                        </div>
                        {res && (
                          <div className="kv-row">
                            <span className="kv-label">Khả năng thực thi</span>
                            <span className="kv-value">
                              <span
                                className={`pill ${
                                  res.runtime_mode === "BLOCKED_CAPABILITY"
                                    ? "pill-danger"
                                    : isSpec
                                    ? "pill-ok"
                                    : "pill-warn"
                                }`}
                              >
                                {res.runtime_mode === "BLOCKED_CAPABILITY"
                                  ? "BLOCKED_CAPABILITY"
                                  : `${res.effective_provider}/${res.effective_model}`}
                              </span>
                            </span>
                          </div>
                        )}
                      </div>
                      {res && !isSpec && (
                        <div className="muted" style={{ fontSize: "0.77rem", marginTop: 6 }}>{res.runtime_note}</div>
                      )}
                    </div>
                    <div className="btn-row">
                      <button className="btn btn-secondary btn-sm" onClick={() => setEditingCap({ ...r })}>
                        <SlidersHorizontal size={13} /> Đổi Setting Model
                      </button>
                    </div>
                  </div>
                );
              })}
            </div>
          </div>

          <div className="card">
            <div className="card-head">
              <div>
                <h2>Cấu hình Model riêng cho từng Phòng ban (10 Orchestrators)</h2>
                <div className="muted">Mỗi phòng chạy model chính độc lập và có thể phối hợp nhiều model chuyên biệt bên trong cùng phòng.</div>
              </div>
            </div>

            {/* DESKTOP TABLE */}
            <div className="desktop-table-only table-wrap">
              <table>
                <thead>
                  <tr>
                    <th>Phòng ban</th>
                    <th>Model chính</th>
                    <th>Model dự phòng</th>
                    <th>Phối hợp đa chức năng trong phòng</th>
                    <th>Thao tác</th>
                  </tr>
                </thead>
                <tbody>
                  {departments.map((d) => {
                    const prof = deptProfiles[d.department_id] || {
                      primary_provider: "google",
                      primary_model: "gemini-2.5-flash",
                      fallback_provider: "openai",
                      fallback_model: "gpt-4.1-mini",
                      task_overrides: {},
                      notes: "",
                    };
                    const overrides = Object.entries(prof.task_overrides || {});
                    return (
                      <tr key={d.department_id}>
                        <td>
                          <b>{d.department_name}</b>
                          {prof.notes && <div className="muted" style={{ fontSize: "0.75rem", marginTop: 2 }}>{prof.notes}</div>}
                        </td>
                        <td><code>{prof.primary_provider}/{prof.primary_model}</code></td>
                        <td><code>{prof.fallback_provider}/{prof.fallback_model}</code></td>
                        <td>
                          {overrides.length === 0 ? (
                            <span className="muted">Theo bảng chức năng chung</span>
                          ) : (
                            <div className="btn-row" style={{ gap: 5 }}>
                              {overrides.map(([k, v]) => (
                                <span key={k} className="pill">{k}: <b>{v}</b></span>
                              ))}
                            </div>
                          )}
                        </td>
                        <td>
                          <button
                            className="btn btn-secondary btn-sm"
                            onClick={() =>
                              setEditingDeptRoute({
                                department_id: d.department_id,
                                department_name: d.department_name,
                                primary_provider: prof.primary_provider,
                                primary_model: prof.primary_model,
                                fallback_provider: prof.fallback_provider,
                                fallback_model: prof.fallback_model,
                                notes: prof.notes || "",
                                apply_to_agents: false,
                              })
                            }
                          >
                            <SlidersHorizontal size={12} /> Tùy chỉnh
                          </button>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>

            {/* MOBILE CARDS */}
            <div className="mobile-card-list">
              {departments.map((d) => {
                const prof = deptProfiles[d.department_id] || {
                  primary_provider: "google",
                  primary_model: "gemini-2.5-flash",
                  fallback_provider: "openai",
                  fallback_model: "gpt-4.1-mini",
                  task_overrides: {},
                  notes: "",
                };
                const overrides = Object.entries(prof.task_overrides || {});
                return (
                  <div key={d.department_id} className="data-card">
                    <div className="data-card-title">{d.department_name}</div>
                    {prof.notes && <div className="muted">{prof.notes}</div>}
                    <div className="kv-list">
                      <div className="kv-row">
                        <span className="kv-label">Model chính</span>
                        <span className="kv-value"><code>{prof.primary_provider}/{prof.primary_model}</code></span>
                      </div>
                      <div className="kv-row">
                        <span className="kv-label">Dự phòng tự động</span>
                        <span className="kv-value"><code>{prof.fallback_provider}/{prof.fallback_model}</code></span>
                      </div>
                      {overrides.length > 0 && (
                        <div className="kv-row">
                          <span className="kv-label">Model chuyên biệt</span>
                          <span className="kv-value">
                            {overrides.map(([k, v]) => `${k}: ${v}`).join(" · ")}
                          </span>
                        </div>
                      )}
                    </div>
                    <div className="btn-row">
                      <button
                        className="btn btn-secondary btn-sm"
                        onClick={() =>
                          setEditingDeptRoute({
                            department_id: d.department_id,
                            department_name: d.department_name,
                            primary_provider: prof.primary_provider,
                            primary_model: prof.primary_model,
                            fallback_provider: prof.fallback_provider,
                            fallback_model: prof.fallback_model,
                            notes: prof.notes || "",
                            apply_to_agents: false,
                          })
                        }
                      >
                        <SlidersHorizontal size={13} /> Đổi Model phòng này
                      </button>
                    </div>
                  </div>
                );
              })}
            </div>
          </div>
        </>
      )}

      {/* ================================================================
          SUBVIEW 2: PER-DEPARTMENT MCP · API · TOKEN & EXTERNAL APPS
          ================================================================ */}
      {subView === "connectors" && (
        <>
          <div className="metric-grid">
            <div className="metric-card">
              <div className="metric-label">Tổng cổng kết nối</div>
              <div className="metric-value">{connectors.length}</div>
              <div className="metric-sub">MCP · REST API · OAuth · Webhook</div>
            </div>
            <div className="metric-card">
              <div className="metric-label">Đang sẵn sàng chạy</div>
              <div className="metric-value" style={{ color: "var(--signal-ok)" }}>
                {connectors.filter((c) => c.last_status === "CONNECTED" || c.last_status === "READY_LOCAL").length}
              </div>
              <div className="metric-sub">Agent gọi tự động 24/7</div>
            </div>
            <div className="metric-card">
              <div className="metric-label">Cần nạp Token</div>
              <div className="metric-value" style={{ color: "var(--signal-warn)" }}>
                {connectors.filter((c) => c.last_status === "NEEDS_TOKEN").length}
              </div>
              <div className="metric-sub">Lưu an toàn tại .env.local</div>
            </div>
            <div className="metric-card">
              <div className="metric-label">Phạm vi áp dụng</div>
              <div className="metric-value">10 phòng</div>
              <div className="metric-sub">Tự đồng bộ vào TOOLS/tools.json</div>
            </div>
          </div>

          <div className="card">
            <div className="card-head">
              <div>
                <h2>Kho cắm MCP · API · Token &amp; Tự động hóa Ứng dụng ngoài ({filteredConnectors.length})</h2>
                <div className="muted">Cắm trực tiếp cho từng phòng ban để Agent chủ động điều khiển web/app bên ngoài và tự kéo dữ liệu về.</div>
              </div>
              <div className="filter-bar">
                <select value={connDeptFilter} onChange={(e) => setConnDeptFilter(e.target.value)}>
                  <option value="">Tất cả 10 phòng ban</option>
                  {departments.map((d) => (
                    <option key={d.department_id} value={d.department_id}>{d.department_name}</option>
                  ))}
                </select>
                <select value={connKindFilter} onChange={(e) => setConnKindFilter(e.target.value)}>
                  <option value="">Mọi giao thức</option>
                  <option value="MCP_SERVER">MCP Server</option>
                  <option value="REST_API">REST API</option>
                  <option value="OAUTH_TOKEN">OAuth / Token</option>
                  <option value="WEBHOOK">Webhook</option>
                  <option value="BROWSER_CLI">Browser / CLI</option>
                </select>
              </div>
            </div>

            <div className="provider-grid">
              {filteredConnectors.map((c) => {
                const st = CONN_STATUS_META[c.last_status] || CONN_STATUS_META.UNCHECKED;
                return (
                  <div
                    key={c.connector_id}
                    className={`provider-card ${c.last_status === "OFFLINE" ? "is-critical" : c.last_status === "NEEDS_TOKEN" ? "is-warning" : ""}`}
                  >
                    <div>
                      <div className="row-head" style={{ marginBottom: 6 }}>
                        <b>{c.name}</b>
                        <span className={`pill ${st.cls}`}>{st.label}</span>
                      </div>
                      <div className="btn-row" style={{ gap: 6, marginBottom: 8 }}>
                        <span className="pill pill-blue">{KIND_LABELS[c.kind]}</span>
                        <span className="pill">{c.assigned_departments.length} phòng đang cắm</span>
                      </div>
                      <div className="muted" style={{ marginBottom: 8 }}>{c.description}</div>

                      <div className="kv-list">
                        <div className="kv-row">
                          <span className="kv-label">Endpoint / Lệnh</span>
                          <span className="kv-value"><code>{c.endpoint_or_command}</code></span>
                        </div>
                        {c.env_token_key && (
                          <div className="kv-row">
                            <span className="kv-label">Biến Token</span>
                            <span className="kv-value">
                              <code>{c.env_token_key}</code> {c.token_masked ? `(${c.token_masked})` : "(trống)"}
                            </span>
                          </div>
                        )}
                        <div className="kv-row">
                          <span className="kv-label">Tự động kéo dữ liệu</span>
                          <span className="kv-value">{c.auto_pull_schedule}</span>
                        </div>
                        <div className="kv-row">
                          <span className="kv-label">Phòng ban được cấp</span>
                          <span className="kv-value">
                            {c.assigned_departments.length >= 10
                              ? "Toàn bộ 10 phòng ban"
                              : c.assigned_departments.map((id) => deptNameMap[id] || id).join(", ")}
                          </span>
                        </div>
                      </div>

                      <div className="muted" style={{ fontSize: "0.76rem", marginTop: 8 }}>{c.last_message}</div>
                    </div>

                    <div className="btn-row">
                      <button
                        className={`btn btn-sm ${c.last_status === "NEEDS_TOKEN" ? "btn-primary" : "btn-secondary"}`}
                        onClick={() => setEditingConn({ ...c, token_value: "" })}
                      >
                        {c.env_token_key ? <KeyRound size={13} /> : <Plug size={13} />}
                        {c.last_status === "NEEDS_TOKEN" ? "Cắm Token & Phòng" : "Cấu hình / Cắm phòng"}
                      </button>
                      <button className="btn btn-ghost btn-sm" disabled={busy} onClick={() => handleTestConnector(c.connector_id)}>
                        <RefreshCw size={13} /> Test kết nối
                      </button>
                    </div>
                  </div>
                );
              })}
            </div>
          </div>
        </>
      )}

      {/* ================================================================
          SUBVIEW 3: AUTONOMOUS SKILLS & GITHUB REPO DISCOVERY (DO SMART THINGS)
          ================================================================ */}
      {subView === "discovery" && (
        <>
          {/* AUTONOMY POLICY & PER-DEPARTMENT PERMISSIONS */}
          <div className="card">
            <div className="card-head">
              <div>
                <h2>Cấp quyền tự chủ &quot;Do Smart Things&quot; cho 10 Phòng ban</h2>
                <div className="muted">
                  {policy?.motto || "Cho phép Agent tự tìm & cài Skills, tìm & clone repo GitHub chuẩn MIT/Apache và chủ động kết nối ứng dụng ngoài."}
                </div>
              </div>
              <span className="pill pill-ok"><ShieldCheck size={13} /> Rào chắn MIT / Apache-2.0</span>
            </div>

            {/* DESKTOP TABLE */}
            <div className="desktop-table-only table-wrap">
              <table>
                <thead>
                  <tr>
                    <th>Phòng ban</th>
                    <th>Chế độ</th>
                    <th>Tự tìm &amp; cài Skills</th>
                    <th>Tự tìm &amp; clone GitHub</th>
                    <th>Cắm MCP / API ngoài</th>
                    <th>Tự kéo dữ liệu ngoài</th>
                  </tr>
                </thead>
                <tbody>
                  {deptPerms.map((p) => (
                    <tr key={p.department_id}>
                      <td><b>{p.department_name}</b></td>
                      <td>
                        <span className={`pill ${p.auto_mode === "DO_SMART_THINGS" ? "pill-ok" : "pill-warn"}`}>
                          {p.auto_mode === "DO_SMART_THINGS" ? "Do Smart Things" : "Chờ duyệt"}
                        </span>
                      </td>
                      <td>
                        <button
                          className={`btn btn-sm ${p.can_search_install_skills ? "btn-active-ok" : "btn-secondary"}`}
                          aria-pressed={p.can_search_install_skills}
                          disabled={busy}
                          onClick={() => handleTogglePerm(p, "can_search_install_skills")}
                        >
                          {p.can_search_install_skills ? <><Check size={12} /> Đã cấp</> : "Tắt"}
                        </button>
                      </td>
                      <td>
                        <button
                          className={`btn btn-sm ${p.can_search_clone_github ? "btn-active-ok" : "btn-secondary"}`}
                          aria-pressed={p.can_search_clone_github}
                          disabled={busy}
                          onClick={() => handleTogglePerm(p, "can_search_clone_github")}
                        >
                          {p.can_search_clone_github ? <><Check size={12} /> Đã cấp</> : "Tắt"}
                        </button>
                      </td>
                      <td>
                        <button
                          className={`btn btn-sm ${p.can_connect_external_mcp_api ? "btn-active-ok" : "btn-secondary"}`}
                          aria-pressed={p.can_connect_external_mcp_api}
                          disabled={busy}
                          onClick={() => handleTogglePerm(p, "can_connect_external_mcp_api")}
                        >
                          {p.can_connect_external_mcp_api ? <><Check size={12} /> Đã cấp</> : "Tắt"}
                        </button>
                      </td>
                      <td>
                        <button
                          className={`btn btn-sm ${p.can_pull_external_data ? "btn-active-ok" : "btn-secondary"}`}
                          aria-pressed={p.can_pull_external_data}
                          disabled={busy}
                          onClick={() => handleTogglePerm(p, "can_pull_external_data")}
                        >
                          {p.can_pull_external_data ? <><Check size={12} /> Đã cấp</> : "Tắt"}
                        </button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>

            {/* MOBILE CARDS */}
            <div className="mobile-card-list">
              {deptPerms.map((p) => (
                <div key={p.department_id} className="data-card">
                  <div className="row-head">
                    <div className="data-card-title">{p.department_name}</div>
                    <span className={`pill ${p.auto_mode === "DO_SMART_THINGS" ? "pill-ok" : "pill-warn"}`}>
                      {p.auto_mode === "DO_SMART_THINGS" ? "Do Smart Things" : "Chờ duyệt"}
                    </span>
                  </div>
                  <div className="btn-row">
                    <button
                      className={`btn btn-sm ${p.can_search_install_skills ? "btn-active-ok" : "btn-secondary"}`}
                      aria-pressed={p.can_search_install_skills}
                      disabled={busy}
                      onClick={() => handleTogglePerm(p, "can_search_install_skills")}
                    >
                      Skills: {p.can_search_install_skills ? "Bật" : "Tắt"}
                    </button>
                    <button
                      className={`btn btn-sm ${p.can_search_clone_github ? "btn-active-ok" : "btn-secondary"}`}
                      aria-pressed={p.can_search_clone_github}
                      disabled={busy}
                      onClick={() => handleTogglePerm(p, "can_search_clone_github")}
                    >
                      GitHub: {p.can_search_clone_github ? "Bật" : "Tắt"}
                    </button>
                    <button
                      className={`btn btn-sm ${p.can_connect_external_mcp_api ? "btn-active-ok" : "btn-secondary"}`}
                      aria-pressed={p.can_connect_external_mcp_api}
                      disabled={busy}
                      onClick={() => handleTogglePerm(p, "can_connect_external_mcp_api")}
                    >
                      MCP/API: {p.can_connect_external_mcp_api ? "Bật" : "Tắt"}
                    </button>
                    <button
                      className={`btn btn-sm ${p.can_pull_external_data ? "btn-active-ok" : "btn-secondary"}`}
                      aria-pressed={p.can_pull_external_data}
                      disabled={busy}
                      onClick={() => handleTogglePerm(p, "can_pull_external_data")}
                    >
                      Kéo Data: {p.can_pull_external_data ? "Bật" : "Tắt"}
                    </button>
                  </div>
                </div>
              ))}
            </div>
          </div>

          {/* LIVE GITHUB DISCOVERY & SAFE CLONE */}
          <div className="grid-2">
            <div className="card">
              <div className="card-head">
                <div>
                  <h2><GitBranch size={16} /> Tìm kiếm &amp; Tích hợp GitHub Repo trực tiếp</h2>
                  <div className="muted">Agent hoặc Chủ tịch tìm kho nguồn mở phù hợp, kiểm tra giấy phép MIT/Apache và clone về dùng ngay.</div>
                </div>
              </div>
              <form className="filter-bar" style={{ marginBottom: 14 }} onSubmit={handleSearchGitHub}>
                <input
                  style={{ flex: 1 }}
                  placeholder="Nhập từ khóa tìm trên GitHub (VD: mcp server, n8n, playwright)..."
                  value={ghQuery}
                  onChange={(e) => setGhQuery(e.target.value)}
                />
                <button className="btn btn-primary btn-sm" type="submit" disabled={ghSearching}>
                  <Search size={14} /> {ghSearching ? "Đang tìm..." : "Tìm GitHub"}
                </button>
              </form>

              {ghResults.length > 0 ? (
                <div className="list-stack">
                  {ghResults.map((it) => (
                    <div className="list-row" key={it.full_name}>
                      <div className="row-head">
                        <b>{it.full_name}</b>
                        <div className="btn-row" style={{ gap: 6 }}>
                          <span className="pill">★ {it.stars}</span>
                          <span className={`pill ${it.safe_auto_install ? "pill-ok" : "pill-warn"}`}>
                            {it.license}
                          </span>
                        </div>
                      </div>
                      <div className="muted">{it.description}</div>
                      <div className="btn-row" style={{ marginTop: 4 }}>
                        <button className="btn btn-primary btn-sm" disabled={busy} onClick={() => handleCloneRepo(it, false)}>
                          <Download size={13} /> Clone về Tập đoàn
                        </button>
                        <button className="btn btn-secondary btn-sm" disabled={busy} onClick={() => handleCloneRepo(it, true)}>
                          Lưu danh mục
                        </button>
                      </div>
                    </div>
                  ))}
                </div>
              ) : (
                <p className="muted">Bấm &quot;Tìm GitHub&quot; để quét kho công cụ nguồn mở mới nhất cho các phòng ban.</p>
              )}
            </div>

            <div className="card">
              <div className="card-head">
                <h2><Wrench size={16} /> Kho Skills &amp; GitHub Repos đã tích hợp</h2>
                <button className="btn btn-secondary btn-sm" onClick={() => setShowInstallSkillModal(true)}>
                  <Plus size={13} /> Cài Skill mới
                </button>
              </div>

              <div className="muted" style={{ fontWeight: 600, marginBottom: 6 }}>Skills dùng chung (.agents/skills/ — {skills.length})</div>
              <div className="list-stack" style={{ marginBottom: 14 }}>
                {skills.map((s) => (
                  <div className="list-row" key={s.slug}>
                    <div className="row-head">
                      <b><code>{s.slug}</code> {s.name}</b>
                      <span className="pill pill-ok">Sẵn sàng mọi model</span>
                    </div>
                    <div className="muted">{s.description}</div>
                  </div>
                ))}
              </div>

              <div className="muted" style={{ fontWeight: 600, marginBottom: 6 }}>GitHub Repos đã tuyển chọn ({repos.length})</div>
              <div className="list-stack">
                {repos.map((r) => (
                  <div className="list-row" key={r.repo_id}>
                    <div className="row-head">
                      <b>{r.full_name}</b>
                      <span className={`pill ${r.status === "INSTALLED_LOCAL" ? "pill-ok" : "pill-blue"}`}>
                        {r.status === "INSTALLED_LOCAL" ? "Đã clone local" : r.license}
                      </span>
                    </div>
                    <div className="muted">{r.purpose}</div>
                    <div className="muted" style={{ fontSize: "0.75rem" }}>Thư mục: <code>{r.local_path}</code></div>
                  </div>
                ))}
              </div>
            </div>
          </div>
        </>
      )}

      {/* ================================================================
          APPLE SHEET POPUPS
          ================================================================ */}

      {/* POPUP 1: ĐỔI MODEL CHO CHỨC NĂNG (CEO / CODE / GEN ẢNH / GEN VIDEO...) */}
      {editingCap && (
        <div className="modal-backdrop" onClick={() => setEditingCap(null)}>
          <div className="modal-sheet" onClick={(e) => e.stopPropagation()}>
            <div className="modal-header">
              <h2>Chọn Model cho: {editingCap.label}</h2>
              <button className="btn btn-ghost btn-sm" onClick={() => setEditingCap(null)}><X size={16} /></button>
            </div>
            <form onSubmit={handleSaveCapRoute}>
              <div className="modal-body form-stack">
                <div className="muted">{editingCap.description}</div>
                <div className="form-row-2">
                  <label>
                    Hãng AI chính
                    <select
                      value={editingCap.primary_provider}
                      onChange={(e) => {
                        const p = e.target.value;
                        const ms = getModelsFor(p);
                        setEditingCap({ ...editingCap, primary_provider: p, primary_model: ms[0]?.id || "" });
                      }}
                    >
                      {effectiveProviders.map((p) => (
                        <option key={p.id} value={p.id}>{p.name}</option>
                      ))}
                    </select>
                  </label>
                  <label>
                    Model chính
                    <select
                      value={editingCap.primary_model}
                      onChange={(e) => setEditingCap({ ...editingCap, primary_model: e.target.value })}
                    >
                      {getModelsFor(editingCap.primary_provider).map((m) => (
                        <option key={m.id} value={m.id}>{m.id} — {m.tier}</option>
                      ))}
                    </select>
                  </label>
                </div>
                <div className="form-row-2">
                  <label>
                    Hãng dự phòng tự động
                    <select
                      value={editingCap.fallback_provider}
                      onChange={(e) => {
                        const p = e.target.value;
                        const ms = getModelsFor(p);
                        setEditingCap({ ...editingCap, fallback_provider: p, fallback_model: ms[0]?.id || "" });
                      }}
                    >
                      {effectiveProviders.map((p) => (
                        <option key={p.id} value={p.id}>{p.name}</option>
                      ))}
                    </select>
                  </label>
                  <label>
                    Model dự phòng
                    <select
                      value={editingCap.fallback_model}
                      onChange={(e) => setEditingCap({ ...editingCap, fallback_model: e.target.value })}
                    >
                      {getModelsFor(editingCap.fallback_provider).map((m) => (
                        <option key={m.id} value={m.id}>{m.id}</option>
                      ))}
                    </select>
                  </label>
                </div>
              </div>
              <div className="modal-footer">
                <button type="button" className="btn btn-secondary" onClick={() => setEditingCap(null)}>Hủy</button>
                <button type="submit" className="btn btn-primary" disabled={busy}>Lưu tuyến Model</button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* POPUP 2: CẤU HÌNH MODEL RIÊNG CHO PHÒNG BAN */}
      {editingDeptRoute && (
        <div className="modal-backdrop" onClick={() => setEditingDeptRoute(null)}>
          <div className="modal-sheet" onClick={(e) => e.stopPropagation()}>
            <div className="modal-header">
              <h2>Cấu hình Model — {editingDeptRoute.department_name}</h2>
              <button className="btn btn-ghost btn-sm" onClick={() => setEditingDeptRoute(null)}><X size={16} /></button>
            </div>
            <form onSubmit={handleSaveDeptProfile}>
              <div className="modal-body form-stack">
                <div className="form-row-2">
                  <label>
                    Hãng AI chính của phòng
                    <select
                      value={editingDeptRoute.primary_provider}
                      onChange={(e) => {
                        const p = e.target.value;
                        const ms = getModelsFor(p);
                        setEditingDeptRoute({ ...editingDeptRoute, primary_provider: p, primary_model: ms[0]?.id || "" });
                      }}
                    >
                      {effectiveProviders.map((p) => (
                        <option key={p.id} value={p.id}>{p.name}</option>
                      ))}
                    </select>
                  </label>
                  <label>
                    Model chính của phòng
                    <select
                      value={editingDeptRoute.primary_model}
                      onChange={(e) => setEditingDeptRoute({ ...editingDeptRoute, primary_model: e.target.value })}
                    >
                      {getModelsFor(editingDeptRoute.primary_provider).map((m) => (
                        <option key={m.id} value={m.id}>{m.id} — {m.tier}</option>
                      ))}
                    </select>
                  </label>
                </div>
                <div className="form-row-2">
                  <label>
                    Hãng dự phòng
                    <select
                      value={editingDeptRoute.fallback_provider}
                      onChange={(e) => {
                        const p = e.target.value;
                        const ms = getModelsFor(p);
                        setEditingDeptRoute({ ...editingDeptRoute, fallback_provider: p, fallback_model: ms[0]?.id || "" });
                      }}
                    >
                      {effectiveProviders.map((p) => (
                        <option key={p.id} value={p.id}>{p.name}</option>
                      ))}
                    </select>
                  </label>
                  <label>
                    Model dự phòng
                    <select
                      value={editingDeptRoute.fallback_model}
                      onChange={(e) => setEditingDeptRoute({ ...editingDeptRoute, fallback_model: e.target.value })}
                    >
                      {getModelsFor(editingDeptRoute.fallback_provider).map((m) => (
                        <option key={m.id} value={m.id}>{m.id}</option>
                      ))}
                    </select>
                  </label>
                </div>
                <label>
                  Ghi chú định tuyến phòng
                  <textarea
                    rows={2}
                    value={editingDeptRoute.notes}
                    onChange={(e) => setEditingDeptRoute({ ...editingDeptRoute, notes: e.target.value })}
                  />
                </label>
                <label className="dept-check-item">
                  <input
                    type="checkbox"
                    checked={editingDeptRoute.apply_to_agents}
                    onChange={(e) => setEditingDeptRoute({ ...editingDeptRoute, apply_to_agents: e.target.checked })}
                  />
                  <span>Áp dụng đồng loạt model này cho toàn bộ Agent hiện có trong phòng</span>
                </label>
              </div>
              <div className="modal-footer">
                <button type="button" className="btn btn-secondary" onClick={() => setEditingDeptRoute(null)}>Hủy</button>
                <button type="submit" className="btn btn-primary" disabled={busy}>Lưu cấu hình phòng</button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* POPUP 3: CẮM MCP / API / TOKEN MỚI */}
      {showNewConnModal && (
        <div className="modal-backdrop" onClick={() => setShowNewConnModal(false)}>
          <div className="modal-sheet" onClick={(e) => e.stopPropagation()}>
            <div className="modal-header">
              <h2>Cắm MCP · API · Token hoặc Webhook mới</h2>
              <button className="btn btn-ghost btn-sm" onClick={() => setShowNewConnModal(false)}><X size={16} /></button>
            </div>
            <form onSubmit={handleCreateConnector}>
              <div className="modal-body form-stack">
                <div className="form-row-2">
                  <label>
                    Tên kết nối / Ứng dụng ngoài
                    <input required placeholder="VD: TikTok Shop API / Notion MCP" value={newConnForm.name} onChange={(e) => setNewConnForm({ ...newConnForm, name: e.target.value })} />
                  </label>
                  <label>
                    Loại giao thức
                    <select value={newConnForm.kind} onChange={(e) => setNewConnForm({ ...newConnForm, kind: e.target.value as ConnectorKind })}>
                      <option value="MCP_SERVER">MCP Server</option>
                      <option value="REST_API">REST API</option>
                      <option value="OAUTH_TOKEN">OAuth / Token</option>
                      <option value="WEBHOOK">Webhook (n8n / Telegram / Zalo)</option>
                      <option value="BROWSER_CLI">Browser / CLI Tool</option>
                    </select>
                  </label>
                </div>
                <label>
                  Endpoint URL hoặc Lệnh khởi chạy MCP
                  <input required placeholder="VD: https://api.notion.com/v1 hoặc npx @modelcontextprotocol/server-github" value={newConnForm.endpoint_or_command} onChange={(e) => setNewConnForm({ ...newConnForm, endpoint_or_command: e.target.value })} />
                </label>
                <div className="form-row-2">
                  <label>
                    Tên biến Token (tùy chọn)
                    <input placeholder="VD: NOTION_API_KEY" value={newConnForm.env_token_key} onChange={(e) => setNewConnForm({ ...newConnForm, env_token_key: e.target.value })} />
                  </label>
                  <label>
                    Giá trị Token / API Key (lưu tại .env.local)
                    <input type="password" placeholder="Dán bí mật tại đây..." value={newConnForm.token_value} onChange={(e) => setNewConnForm({ ...newConnForm, token_value: e.target.value })} />
                  </label>
                </div>
                <label>
                  Lịch tự động kéo dữ liệu / kích hoạt
                  <input value={newConnForm.auto_pull_schedule} onChange={(e) => setNewConnForm({ ...newConnForm, auto_pull_schedule: e.target.value })} />
                </label>
                <label>
                  Mô tả nhiệm vụ tự động hóa
                  <textarea rows={2} value={newConnForm.description} onChange={(e) => setNewConnForm({ ...newConnForm, description: e.target.value })} />
                </label>
                <div>
                  <div style={{ fontSize: "0.82rem", fontWeight: 600, marginBottom: 6 }}>Cấp quyền cắm cho phòng ban:</div>
                  <div className="dept-check-grid">
                    {departments.map((d) => (
                      <label key={d.department_id} className="dept-check-item">
                        <input
                          type="checkbox"
                          checked={newConnForm.assigned_departments.includes(d.department_id)}
                          onChange={() =>
                            setNewConnForm((prev) => ({
                              ...prev,
                              assigned_departments: prev.assigned_departments.includes(d.department_id)
                                ? prev.assigned_departments.filter((x) => x !== d.department_id)
                                : [...prev.assigned_departments, d.department_id],
                            }))
                          }
                        />
                        <span>{d.department_name}</span>
                      </label>
                    ))}
                  </div>
                </div>
              </div>
              <div className="modal-footer">
                <button type="button" className="btn btn-secondary" onClick={() => setShowNewConnModal(false)}>Hủy</button>
                <button type="submit" className="btn btn-primary" disabled={busy}>Cắm kết nối ngay</button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* POPUP 4: CHỈNH SỬA KẾT NỐI / CẮM PHÒNG BAN & NẠP TOKEN */}
      {editingConn && (
        <div className="modal-backdrop" onClick={() => setEditingConn(null)}>
          <div className="modal-sheet" onClick={(e) => e.stopPropagation()}>
            <div className="modal-header">
              <h2>Cấu hình {editingConn.name}</h2>
              <button className="btn btn-ghost btn-sm" onClick={() => setEditingConn(null)}><X size={16} /></button>
            </div>
            <form onSubmit={handleSaveConnectorEdit}>
              <div className="modal-body form-stack">
                <label>
                  Endpoint URL / Lệnh MCP
                  <input value={editingConn.endpoint_or_command} onChange={(e) => setEditingConn({ ...editingConn, endpoint_or_command: e.target.value })} />
                </label>
                {editingConn.env_token_key && (
                  <label>
                    Nạp / Đổi Token cho <code>{editingConn.env_token_key}</code> (để trống nếu giữ nguyên)
                    <input
                      type="password"
                      placeholder="Dán Token / API Key mới..."
                      value={editingConn.token_value || ""}
                      onChange={(e) => setEditingConn({ ...editingConn, token_value: e.target.value })}
                    />
                  </label>
                )}
                <label>
                  Lịch kéo dữ liệu tự động
                  <input value={editingConn.auto_pull_schedule} onChange={(e) => setEditingConn({ ...editingConn, auto_pull_schedule: e.target.value })} />
                </label>
                <div>
                  <div style={{ fontSize: "0.82rem", fontWeight: 600, marginBottom: 6 }}>Phòng ban được cắm kết nối này:</div>
                  <div className="dept-check-grid">
                    {departments.map((d) => (
                      <label key={d.department_id} className="dept-check-item">
                        <input
                          type="checkbox"
                          checked={editingConn.assigned_departments.includes(d.department_id)}
                          onChange={() =>
                            setEditingConn((prev) =>
                              prev
                                ? {
                                    ...prev,
                                    assigned_departments: prev.assigned_departments.includes(d.department_id)
                                      ? prev.assigned_departments.filter((x) => x !== d.department_id)
                                      : [...prev.assigned_departments, d.department_id],
                                  }
                                : null
                            )
                          }
                        />
                        <span>{d.department_name}</span>
                      </label>
                    ))}
                  </div>
                </div>
              </div>
              <div className="modal-footer">
                <button type="button" className="btn btn-secondary" onClick={() => setEditingConn(null)}>Hủy</button>
                <button type="submit" className="btn btn-primary" disabled={busy}>Lưu &amp; Đồng bộ phòng ban</button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* POPUP 5: CÀI SKILL MỚI VÀO .agents/skills/ */}
      {showInstallSkillModal && (
        <div className="modal-backdrop" onClick={() => setShowInstallSkillModal(false)}>
          <div className="modal-sheet" onClick={(e) => e.stopPropagation()}>
            <div className="modal-header">
              <h2>Cài đặt Skill dùng chung (.agents/skills/)</h2>
              <button className="btn btn-ghost btn-sm" onClick={() => setShowInstallSkillModal(false)}><X size={16} /></button>
            </div>
            <form onSubmit={handleInstallSkill}>
              <div className="modal-body form-stack">
                <div className="form-row-2">
                  <label>
                    Mã thư mục (Slug)
                    <input required placeholder="VD: tiktok-auto-scraper" value={skillForm.slug} onChange={(e) => setSkillForm({ ...skillForm, slug: e.target.value })} />
                  </label>
                  <label>
                    Tên Skill
                    <input required placeholder="VD: Tự động quét trend TikTok" value={skillForm.name} onChange={(e) => setSkillForm({ ...skillForm, name: e.target.value })} />
                  </label>
                </div>
                <label>
                  Mô tả ngắn (khi nào Agent tự gọi Skill này)
                  <input required value={skillForm.description} onChange={(e) => setSkillForm({ ...skillForm, description: e.target.value })} />
                </label>
                <label>
                  Link GitHub SKILL.md (tùy chọn — hệ thống tự tải về)
                  <input placeholder="https://github.com/.../blob/main/SKILL.md" value={skillForm.source_url} onChange={(e) => setSkillForm({ ...skillForm, source_url: e.target.value })} />
                </label>
                <label>
                  Hoặc nhập trực tiếp hướng dẫn Markdown (tùy chọn)
                  <textarea rows={4} placeholder="Để trống nếu tải từ URL hoặc tự sinh theo chuẩn NextAI..." value={skillForm.instructions_markdown} onChange={(e) => setSkillForm({ ...skillForm, instructions_markdown: e.target.value })} />
                </label>
              </div>
              <div className="modal-footer">
                <button type="button" className="btn btn-secondary" onClick={() => setShowInstallSkillModal(false)}>Hủy</button>
                <button type="submit" className="btn btn-primary" disabled={busy}>Cài Skill cho toàn Tập đoàn</button>
              </div>
            </form>
          </div>
        </div>
      )}
    </>
  );
}
