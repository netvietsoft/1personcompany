"use client";

import React, { useCallback, useEffect, useMemo, useState } from "react";
import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import {
  CUSTOMER_SUBMENU_ROUTES,
  ROUTE_BY_TAB,
  buildDeptSeoSlug,
  buildWorkDeptPath,
  parsePortalSlugPath,
  type ParsedPortalRoute,
  type PortalTabKey,
} from "@/lib/seo-routes";
import {
  Activity,
  AlertTriangle,
  ArrowRightLeft,
  ArrowUpRight,
  BarChart3,
  BookOpen,
  Box,
  Building2,
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  ClipboardList,
  Coffee,
  Contact,
  Cpu,
  Database,
  Download,
  ExternalLink,
  Eye,
  FileCheck2,
  FileSpreadsheet,
  FolderArchive,
  FolderOpen,
  HardDrive,
  KeyRound,
  LayoutDashboard,
  Link2,
  Menu,
  OctagonAlert,
  Pause,
  Play,
  Plug,
  Plus,
  RefreshCw,
  Send,
  Settings,
  ShieldAlert,
  Trash2,
  TrendingUp,
  UserCog,
  Users,
  Wallet,
  X,
  Zap,
} from "lucide-react";
import VirtualOffice3D from "./VirtualOffice3D";
import WorkDelegationPanel from "./WorkDelegationPanel";
import SmartAutonomyPanel from "./SmartAutonomyPanel";
import RuleHubPanel from "./RuleHubPanel";
import ResourcesPanel from "./ResourcesPanel";
import DeliverablesPanel from "./DeliverablesPanel";
import BusinessDataPanel from "./BusinessDataPanel";
import ChairmanReportsPanel from "./ChairmanReportsPanel";
import CeoChatCommandBox from "./CeoChatCommandBox";
import OfficeOrgManagementPanel from "./OfficeOrgManagementPanel";
import SystemSettingsPanel from "./SystemSettingsPanel";
import CustomerDataHubPanel from "./CustomerDataHubPanel";
import type {
  ActivityLogEntry,
  AgentRecord,
  AiProviderInfo,
  DbStatus,
  DepartmentSummary,
  HrRequisition,
  RequisitionType,
  WorkStatus,
} from "@/lib/types";
import type { ProviderHealthReport, ProviderIncident } from "@/lib/provider-health";

type TabKey = PortalTabKey;

const WORK_STATUS_META: Record<WorkStatus, { label: string; cls: string }> = {
  WORKING: { label: "Đang làm việc", cls: "pill-ok" },
  IDLE: { label: "Chờ việc", cls: "pill-warn" },
  ON_BREAK: { label: "Đang nghỉ", cls: "pill" },
  OFFLINE: { label: "Ngoại tuyến", cls: "pill" },
  PAUSED: { label: "Tạm dừng", cls: "pill-danger" },
};

const PROVIDER_STATE_META: Record<string, { label: string; cls: string }> = {
  LIVE_OAUTH: { label: "LIVE · Auth URL / OAuth", cls: "pill-ok" },
  AVAILABLE: { label: "LIVE · Sẵn sàng", cls: "pill-ok" },
  CONFIGURED: { label: "LIVE · API Key", cls: "pill-ok" },
  CLI_UNVERIFIED: { label: "Có CLI (Chưa bật LIVE)", cls: "pill" },
  HEALTHY: { label: "LIVE · Ổn định", cls: "pill-ok" },
  KEY_MISSING: { label: "Chưa kết nối", cls: "pill" },
  RATE_LIMITED: { label: "Giới hạn tốc độ", cls: "pill-warn" },
  TOKEN_EXHAUSTED: { label: "Hết Token / Quota", cls: "pill-danger" },
  AUTH_LOGGED_OUT: { label: "Auth bị Đăng xuất", cls: "pill-danger" },
  ERROR: { label: "Lỗi kết nối", cls: "pill-danger" },
};

export default function ChairmanPortalApp({
  initialTab = "overview",
  initialRoute,
}: {
  initialTab?: TabKey;
  initialRoute?: ParsedPortalRoute;
} = {}) {
  const router = useRouter();
  const pathname = usePathname();
  const parsedRoute = useMemo<ParsedPortalRoute>(() => {
    if (pathname && pathname !== "/") return parsePortalSlugPath(pathname);
    return initialRoute || parsePortalSlugPath("/");
  }, [pathname, initialRoute]);
  const [tab, setTab] = useState<TabKey>(initialRoute?.tab || initialTab);
  const [toast, setToast] = useState<{ msg: string; err?: boolean } | null>(null);
  const [busy, setBusy] = useState(false);

  const [dbStatus, setDbStatus] = useState<DbStatus | null>(null);
  const [runtimeMode, setRuntimeMode] = useState<"LIVE" | "DEMO">("DEMO");
  const [sysControl, setSysControl] = useState<{ emergency_stop: boolean; reason: string }>({
    emergency_stop: false,
    reason: "",
  });
  const [pendingResReqs, setPendingResReqs] = useState(0);
  const [unreadReportsCount, setUnreadReportsCount] = useState(0);
  const [chairmanReportsQuick, setChairmanReportsQuick] = useState<any>(null);
  const [deptReportPreview, setDeptReportPreview] = useState<any>(null);
  const [bizDataCounts, setBizDataCounts] = useState({ in_count: 0, out_count: 0 });
  const [customerTotalCount, setCustomerTotalCount] = useState(0);
  const [customersNavOpen, setCustomersNavOpen] = useState(initialTab === "customers" || initialRoute?.tab === "customers");

  useEffect(() => {
    setTab(initialTab);
    if (initialTab === "customers") setCustomersNavOpen(true);
  }, [initialTab]);

  useEffect(() => {
    if (pathname) {
      const parsed = parsePortalSlugPath(pathname);
      if (pathname !== "/" || parsed.tab === "overview") {
        setTab(parsed.tab);
      }
      if (parsed.tab === "customers") {
        setCustomersNavOpen(true);
      }
      if (parsed.tab === "departments" && parsed.deptSubtab) {
        setDeptSubtab(parsed.deptSubtab);
      }
    }
  }, [pathname]);
  const [execRep, setExecRep] = useState<any>(null);
  const [presets, setPresets] = useState<Record<string, any>>({});
  const [allAgents, setAllAgents] = useState<AgentRecord[]>([]);
  const [actionSummary, setActionSummary] = useState<any>(null);
  const [activityLogs, setActivityLogs] = useState<ActivityLogEntry[]>([]);
  const [providers, setProviders] = useState<AiProviderInfo[]>([]);
  const [providerHealth, setProviderHealth] = useState<{
    overall_status: string;
    critical_count: number;
    warning_count: number;
    total_affected_agents: number;
    providers: ProviderHealthReport[];
    incidents: ProviderIncident[];
  } | null>(null);
  const [requisitions, setRequisitions] = useState<HrRequisition[]>([]);
  const [workSummary, setWorkSummary] = useState<{
    chairman_requests_count: number;
    ceo_assignments_count: number;
    active_issues_count: number;
    issues_by_department: Record<string, number>;
    recent_issues: any[];
  } | null>(null);
  const [mobileDrawerOpen, setMobileDrawerOpen] = useState(false);
  const [workInitialDept, setWorkInitialDept] = useState("orch-marketing");
  const [workInitialSubView, setWorkInitialSubView] = useState<"ceo" | "dept">("ceo");
  const [autonomyInitialSubView, setAutonomyInitialSubView] = useState<"routing" | "connectors" | "discovery">("routing");
  const [businessDataFolder, setBusinessDataFolder] = useState<string>("");

  // Sub-views
  const [deptSubtab, setDeptSubtab] = useState<"detail" | "intervene" | "handoffs">("detail");
  const [knowSubtab, setKnowSubtab] = useState<"rules" | "vision" | "errors" | "playbooks" | "blueprint">("rules");

  // Filters
  const [actionDeptFilter, setActionDeptFilter] = useState("");
  const [actionStatusFilter, setActionStatusFilter] = useState("");
  const [actionSearch, setActionSearch] = useState("");
  const [hrDeptFilter, setHrDeptFilter] = useState("");
  const [hrProviderFilter, setHrProviderFilter] = useState("");
  const [hrSearch, setHrSearch] = useState("");

  // Department detail, handoffs, knowledge
  const [selectedDeptId, setSelectedDeptId] = useState("orch-nhan-su");
  const [deptDetail, setDeptDetail] = useState<any>(null);
  const [handoffsData, setHandoffsData] = useState<any>(null);
  const [knowledgeData, setKnowledgeData] = useState<any>(null);

  // Popups (Clear Apple Sheets)
  const [editingAgent, setEditingAgent] = useState<AgentRecord | null>(null);
  const [showHireModal, setShowHireModal] = useState(false);
  const [showReqModal, setShowReqModal] = useState(false);
  const [fulfillingReq, setFulfillingReq] = useState<HrRequisition | null>(null);
  const [keyFixProvider, setKeyFixProvider] = useState<ProviderHealthReport | null>(null);
  const [failoverProvider, setFailoverProvider] = useState<ProviderHealthReport | null>(null);

  // Popup forms
  const [newKeyValue, setNewKeyValue] = useState("");
  const [newBaseUrl, setNewBaseUrl] = useState("");
  const [customAuthUrl, setCustomAuthUrl] = useState("");
  const [failoverTargetProv, setFailoverTargetProv] = useState("google");
  const [failoverTargetModel, setFailoverTargetModel] = useState("gemini-2.5-flash");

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

  const [hireForm, setHireForm] = useState({
    department_id: "orch-marketing",
    display_name: "",
    codename: "",
    job_title: "",
    level: "Specialist",
    team: "Mở rộng",
    ai_provider: "google",
    ai_model: "gemini-2.5-flash",
    task: "",
    work_status: "WORKING" as WorkStatus,
  });

  // Intervene, Knowledge & Blueprint forms
  const [ivDept, setIvDept] = useState("orch-marketing");
  const [ivAgent, setIvAgent] = useState("");
  const [ivAction, setIvAction] = useState("DIRECTIVE");
  const [ivAdapter, setIvAdapter] = useState("local");
  const [ivMessage, setIvMessage] = useState("");
  const [dispatchResult, setDispatchResult] = useState("");

  const [errForm, setErrForm] = useState({ title: "", department: "orch-ceo", severity: "HIGH", symptom: "", root_cause: "", guardrail: "" });
  const [pbForm, setPbForm] = useState({ name: "", owner_department: "orch-van-hanh-ho-tro", category: "OPERATIONS", summary: "", expected_impact: "" });
  const [bpName, setBpName] = useState("NextAI Studio 02");
  const [bpChairman, setBpChairman] = useState("Tony Phạm");
  const [bpPreset, setBpPreset] = useState("tech_media_ai");
  const [bpOutputDir, setBpOutputDir] = useState("");
  const [bpResult, setBpResult] = useState("");

  const notify = useCallback((msg: string, err = false) => {
    setToast({ msg, err });
    setTimeout(() => setToast(null), 4200);
  }, []);

  const getModelsForProvider = useCallback(
    (providerId: string) => providers.find((p) => p.id === providerId)?.models || [],
    [providers]
  );

  // Close topmost modal on Escape key
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      setKeyFixProvider(null);
      setFailoverProvider(null);
      setEditingAgent(null);
      setShowHireModal(false);
      setShowReqModal(false);
      setFulfillingReq(null);
      setMobileDrawerOpen(false);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  const loadAll = useCallback(async () => {
    try {
      const [ovRes, actRes, provRes, reqRes, resRes, delivRes, bizRes, chRptRes, custRes] = await Promise.all([
        fetch("/api/overview", { cache: "no-store" }).then((r) => r.json()),
        fetch("/api/action", { cache: "no-store" }).then((r) => r.json()),
        fetch("/api/providers", { cache: "no-store" }).then((r) => r.json()),
        fetch("/api/hr/requisitions", { cache: "no-store" }).then((r) => r.json()),
        fetch("/api/resources", { cache: "no-store" }).then((r) => r.json()),
        fetch("/api/deliverables", { cache: "no-store" }).then((r) => r.json()),
        fetch("/api/business-data", { cache: "no-store" }).then((r) => r.json()),
        fetch("/api/chairman/reports", { cache: "no-store" }).then((r) => r.json()).catch(() => ({ ok: false })),
        fetch("/api/customers?view=sync_channels&page_size=10", { cache: "no-store" }).then((r) => r.json()).catch(() => ({ ok: false })),
      ]);
      if (ovRes.ok) {
        setDbStatus(ovRes.db_status);
        if (ovRes.runtime_mode) setRuntimeMode(ovRes.runtime_mode);
        if (ovRes.system_control) setSysControl(ovRes.system_control);
        setExecRep(ovRes.executive_report);
        setPresets(ovRes.industry_presets || {});
        if (ovRes.provider_health) setProviderHealth(ovRes.provider_health);
        if (ovRes.work_summary) setWorkSummary(ovRes.work_summary);
      }
      if (actRes.ok) {
        setAllAgents(actRes.agents || []);
        setActionSummary(actRes.summary || null);
        setActivityLogs(actRes.logs || []);
      }
      if (provRes.ok) setProviders(provRes.providers || []);
      if (reqRes.ok) setRequisitions(reqRes.requisitions || []);
      if (resRes.ok) setPendingResReqs(resRes.summary?.pending_requests_count ?? 0);
      if (delivRes.ok) setUnreadReportsCount(delivRes.summary?.unread_count ?? 0);
      if (bizRes.ok) setBizDataCounts({ in_count: bizRes.summary?.in_count ?? 0, out_count: bizRes.summary?.out_count ?? 0 });
      if (chRptRes.ok) setChairmanReportsQuick(chRptRes.data || null);
      if (custRes.ok) setCustomerTotalCount(custRes.summary?.total_customers ?? 0);
    } catch (e: any) {
      notify(`Lỗi tải dữ liệu: ${e?.message || e}`, true);
    }
  }, [notify]);

  const loadDepartmentDetail = useCallback(async (deptId: string) => {
    setSelectedDeptId(deptId);
    try {
      const res = await fetch(`/api/departments/${encodeURIComponent(deptId)}`, { cache: "no-store" }).then((r) => r.json());
      if (res.ok) setDeptDetail(res.department);
    } catch {}
  }, []);

  const openDeptReportQuickView = useCallback(
    async (relativePath: string, title = "") => {
      setDeptReportPreview({ loading: true, title: title || relativePath, relative_path: relativePath });
      try {
        const res = await fetch(`/api/deliverables?path=${encodeURIComponent(relativePath)}`, { cache: "no-store" }).then((r) => r.json());
        if (!res.ok) throw new Error(res.error);
        setDeptReportPreview({ ...res.file, title: title || res.file.filename, loading: false });
        await loadAll();
        await loadDepartmentDetail(selectedDeptId);
      } catch (err: any) {
        notify(err?.message || "Không mở được báo cáo phòng", true);
        setDeptReportPreview(null);
      }
    },
    [loadAll, loadDepartmentDetail, notify, selectedDeptId]
  );

  const handleDeleteDeptReport = useCallback(
    async (doc: { relative_path: string; title?: string; filename?: string }) => {
      const label = doc.title || doc.filename || "báo cáo này";
      if (!window.confirm(`Xác nhận xóa vĩnh viễn báo cáo "${label}"?`)) return;
      try {
        const res = await fetch(`/api/deliverables?path=${encodeURIComponent(doc.relative_path)}`, {
          method: "DELETE",
        }).then((r) => r.json());
        if (!res.ok) throw new Error(res.error || "Không xóa được báo cáo.");
        notify(`Đã xóa báo cáo "${label}".`);
        if (deptReportPreview?.relative_path === doc.relative_path) setDeptReportPreview(null);
        await loadAll();
        await loadDepartmentDetail(selectedDeptId);
      } catch (err: any) {
        notify(err?.message || "Lỗi xóa báo cáo", true);
      }
    },
    [deptReportPreview, loadAll, loadDepartmentDetail, notify, selectedDeptId]
  );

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
    if (tab === "departments" && deptSubtab === "handoffs") loadHandoffs();
    if (tab === "knowledge") loadKnowledge();
  }, [tab, deptSubtab, loadHandoffs, loadKnowledge]);

  // Derived incident & blocked provider sets
  const criticalProviders = useMemo(
    () => (providerHealth?.providers || []).filter((p) => p.severity === "CRITICAL"),
    [providerHealth]
  );
  const warningProviders = useMemo(
    () => (providerHealth?.providers || []).filter((p) => p.severity === "WARNING"),
    [providerHealth]
  );
  const blockedProviderSet = useMemo(
    () => new Set(criticalProviders.map((p) => p.provider_id)),
    [criticalProviders]
  );

  const departments: DepartmentSummary[] = useMemo(
    () => execRep?.department_reports_summary || [],
    [execRep]
  );

  useEffect(() => {
    if (parsedRoute.tab !== "departments" || !parsedRoute.deptSlug || departments.length === 0) return;
    const slug = parsedRoute.deptSlug.toLowerCase();
    const matched = departments.find(
      (d) => buildDeptSeoSlug(d.department_name) === slug || d.department_id.toLowerCase() === slug
    );
    if (matched && matched.department_id !== selectedDeptId) {
      loadDepartmentDetail(matched.department_id);
    }
  }, [parsedRoute, departments, selectedDeptId, loadDepartmentDetail]);
  const k = execRep?.executive_kpis || {};
  const pendingReqs = requisitions.filter((r) => r.status === "PENDING");
  const pendingEscalations = (execRep?.escalations || []).filter((e: any) => e.status === "PENDING");

  // Actions
  const handleToggleEmergencyStop = async () => {
    const nextStop = !sysControl.emergency_stop;
    const reason = nextStop
      ? window.prompt("Lý do kích hoạt Dừng khẩn toàn hệ thống (Kill-Switch):", "Chủ tịch tạm dừng để kiểm tra an toàn") || "Chủ tịch kích hoạt Dừng khẩn"
      : "Chủ tịch mở hoạt động lại.";
    setBusy(true);
    try {
      const res = await fetch("/api/system/killswitch", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ emergency_stop: nextStop, reason }),
      }).then((r) => r.json());
      if (!res.ok) throw new Error(res.error);
      setSysControl(res.control);
      notify(nextStop ? "ĐÃ BẬT DỪNG KHẨN TOÀN HỆ THỐNG (chặn toàn bộ lệnh phân công mới)." : "Đã mở khóa hoạt động trở lại.", nextStop);
    } catch (err: any) {
      notify(err?.message || "Lỗi bật/tắt dừng khẩn", true);
    } finally {
      setBusy(false);
    }
  };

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
      notify(res.db_sync?.synced ? "Đã đồng bộ Tập đoàn và đẩy dữ liệu vào MySQL." : "Đã đồng bộ toàn Tập đoàn (MySQL đang tắt — dùng JSON Sync).");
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
      notify(`Đã chuyển ${res.agent.display_name} sang ${WORK_STATUS_META[workStatus].label}.`);
      await loadAll();
      await loadDepartmentDetail(selectedDeptId);
    } catch (e: any) {
      notify(e?.message || "Lỗi đổi trạng thái", true);
    }
  };

  const handleUpdateProviderKey = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!keyFixProvider) return;
    setBusy(true);
    try {
      const res = await fetch("/api/providers/health", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "UPDATE_KEY",
          provider_id: keyFixProvider.provider_id,
          api_key: newKeyValue,
          base_url: newBaseUrl,
        }),
      }).then((r) => r.json());
      if (!res.ok) throw new Error(res.error);
      notify(res.message);
      setKeyFixProvider(null);
      setNewKeyValue("");
      setNewBaseUrl("");
      await loadAll();
    } catch (err: any) {
      notify(err?.message || "Lỗi cập nhật Key", true);
    } finally {
      setBusy(false);
    }
  };

  const handleMarkProviderHealthy = async (providerId: string) => {
    setBusy(true);
    try {
      const res = await fetch("/api/providers/health", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "MARK_HEALTHY", provider_id: providerId }),
      }).then((r) => r.json());
      if (!res.ok) throw new Error(res.error);
      notify("Đã xác nhận khôi phục đăng nhập / token.");
      setKeyFixProvider(null);
      await loadAll();
    } catch (err: any) {
      notify(err?.message || "Lỗi xác nhận", true);
    } finally {
      setBusy(false);
    }
  };

  const handleConnectOAuthUrl = async (providerId: string, authUrl: string) => {
    setBusy(true);
    try {
      const res = await fetch("/api/providers/health", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "CONNECT_OAUTH_URL",
          provider_id: providerId,
          auth_url: authUrl,
        }),
      }).then((r) => r.json());
      if (!res.ok) throw new Error(res.error);
      notify(res.message || "Đã bật LIVE qua Link Authentication URL (không cần API Key).");
      setKeyFixProvider(null);
      await loadAll();
    } catch (err: any) {
      notify(err?.message || "Lỗi bật LIVE qua Auth URL", true);
    } finally {
      setBusy(false);
    }
  };

  const handleSelectLiveProvider = async (providerId: string, modelId?: string) => {
    setBusy(true);
    try {
      const res = await fetch("/api/providers/health", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "SELECT_ACTIVE_PROVIDER",
          provider_id: providerId,
          model_id: modelId || "",
        }),
      }).then((r) => r.json());
      if (!res.ok) throw new Error(res.error);
      notify(res.message || `Đã chọn ${providerId} đang LIVE để chạy chính.`);
      await loadAll();
    } catch (err: any) {
      notify(err?.message || "Lỗi chọn nhà cung cấp LIVE", true);
    } finally {
      setBusy(false);
    }
  };

  const handleFailoverSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!failoverProvider) return;
    setBusy(true);
    try {
      const res = await fetch("/api/providers/health", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "FAILOVER",
          from_provider: failoverProvider.provider_id,
          to_provider: failoverTargetProv,
          to_model: failoverTargetModel,
        }),
      }).then((r) => r.json());
      if (!res.ok) throw new Error(res.error);
      notify(res.message);
      setFailoverProvider(null);
      await loadAll();
      await loadDepartmentDetail(selectedDeptId);
    } catch (err: any) {
      notify(err?.message || "Lỗi chuyển dự phòng", true);
    } finally {
      setBusy(false);
    }
  };

  const handleSimulateIncident = async (providerId: string, status: "TOKEN_EXHAUSTED" | "AUTH_LOGGED_OUT") => {
    setBusy(true);
    try {
      const res = await fetch("/api/providers/health", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "REPORT_INCIDENT", provider_id: providerId, status }),
      }).then((r) => r.json());
      if (!res.ok) throw new Error(res.error);
      notify(`Đã kích hoạt cảnh báo ${status} cho ${providerId} — kiểm tra thanh khẩn cấp phía trên.`, true);
      await loadAll();
    } catch (err: any) {
      notify(err?.message || "Lỗi ghi nhận sự cố", true);
    } finally {
      setBusy(false);
    }
  };

  const openFailoverModal = (p: ProviderHealthReport) => {
    const backup = p.recommended_fallback || (p.provider_id === "google" ? "openai" : "google");
    const backupModels = getModelsForProvider(backup);
    setFailoverTargetProv(backup);
    setFailoverTargetModel(backupModels[0]?.id || "gemini-2.5-flash");
    setFailoverProvider(p);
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
          actor: "Phòng Nhân sự & Chủ tịch",
        }),
      }).then((r) => r.json());
      if (!res.ok) throw new Error(res.error);
      notify(`Đã cập nhật hồ sơ ${res.agent.display_name} (${res.agent.job_title}).`);
      setEditingAgent(null);
      await loadAll();
      await loadDepartmentDetail(selectedDeptId);
    } catch (err: any) {
      notify(err?.message || "Lỗi lưu hồ sơ", true);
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
      notify(`Phòng Nhân sự đã cấp mã ${res.agent.employee_code} — ${res.agent.display_name}.`);
      setShowHireModal(false);
      setHireForm({ ...hireForm, display_name: "", codename: "", job_title: "", task: "" });
      await loadAll();
      await loadDepartmentDetail(selectedDeptId);
    } catch (err: any) {
      notify(err?.message || "Lỗi tuyển nhân sự", true);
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
      notify(`Đã gửi phiếu ${res.requisition.req_id} sang Phòng Nhân sự.`);
      setShowReqModal(false);
      setReqForm({ ...reqForm, requested_job_title: "", justification: "", target_agent_id: "" });
      await loadAll();
    } catch (err: any) {
      notify(err?.message || "Lỗi gửi yêu cầu", true);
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
          ? { decision: "REJECT", hr_note: window.prompt("Lý do từ chối phiếu:", "Chưa đủ chỉ tiêu") || "Từ chối" }
          : { decision: "FULFILL", ...fulfillForm };
      const res = await fetch(`/api/hr/requisitions/${encodeURIComponent(reqId)}/process`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      }).then((r) => r.json());
      if (!res.ok) throw new Error(res.error);
      notify(decision === "FULFILL" ? `Đã cấp mã ${res.agent?.employee_code} (${res.agent?.display_name}).` : `Đã từ chối ${reqId}.`);
      setFulfillingReq(null);
      await loadAll();
      await loadDepartmentDetail(selectedDeptId);
    } catch (err: any) {
      notify(err?.message || "Lỗi xử lý phiếu", true);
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
      notify(`Đã gửi lệnh ${ivAction} qua ${ivAdapter}.`);
      await loadAll();
      await loadDepartmentDetail(selectedDeptId);
    } catch (err: any) {
      notify(err?.message || "Lỗi gửi lệnh", true);
    } finally {
      setBusy(false);
    }
  };

  const handleEscalationDecision = async (escId: string, decision: "APPROVED" | "REJECTED") => {
    const note = window.prompt(`Ghi chú của Chủ tịch cho ${escId} (${decision}):`, "") ?? "";
    setBusy(true);
    try {
      const res = await fetch("/api/escalations", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ escalation_id: escId, decision, note }),
      }).then((r) => r.json());
      if (!res.ok) throw new Error(res.error);
      notify(`Đã ${decision === "APPROVED" ? "phê duyệt" : "từ chối"} ${escId}.`);
      await loadAll();
    } catch (err: any) {
      notify(err?.message || "Lỗi xử lý Escalation", true);
    } finally {
      setBusy(false);
    }
  };

  const navigatePath = useCallback(
    (href: string) => {
      const [cleanPath, queryStr] = (href || "").split("?");
      if (queryStr) {
        const sp = new URLSearchParams(queryStr);
        const f = sp.get("folder");
        if (f) setBusinessDataFolder(f);
      }
      const parsed = parsePortalSlugPath(cleanPath);
      setTab(parsed.tab);
      setMobileDrawerOpen(false);
      if (href && pathname !== href) {
        router.push(href);
      }
    },
    [pathname, router]
  );

  const openDataFolder = useCallback(
    (folderPath: string) => {
      setBusinessDataFolder(folderPath);
      navigatePath(`/du-lieu-doanh-nghiep?folder=${encodeURIComponent(folderPath)}`);
    },
    [navigatePath]
  );

  const selectTab = (next: TabKey) => {
    setTab(next);
    setMobileDrawerOpen(false);
    const targetHref = ROUTE_BY_TAB[next]?.href;
    if (targetHref && pathname !== targetHref) {
      router.push(targetHref);
    }
  };

  const jumpIntervene = (deptId: string, agentId = "") => {
    setIvDept(deptId);
    setIvAgent(agentId);
    setDeptSubtab("intervene");
    navigatePath("/phong-ban-can-thiep/can-thiep");
  };

  const jumpToWork = (subView: "ceo" | "dept" = "ceo", deptId = "orch-marketing", view: "tasks" | "reports" = "tasks") => {
    setWorkInitialSubView(subView);
    setWorkInitialDept(deptId);
    if (subView === "dept") {
      const d = departments.find((x) => x.department_id === deptId);
      navigatePath(buildWorkDeptPath(d?.department_name || deptId, view));
    } else {
      navigatePath("/giao-viec-tien-do/phong-ceo");
    }
  };

  const jumpToAutonomy = (subView: "routing" | "connectors" | "discovery" = "routing") => {
    setAutonomyInitialSubView(subView);
    selectTab("autonomy");
  };

  const openProviderFixById = (providerId: string) => {
    const found = (providerHealth?.providers || []).find((p) => p.provider_id === providerId);
    if (found) setKeyFixProvider(found);
    else selectTab("keys");
  };

  // Filtered lists
  const filteredActionAgents = allAgents.filter((a) => {
    const isBlocked = blockedProviderSet.has(a.ai_provider);
    if (actionDeptFilter && a.department_id !== actionDeptFilter) return false;
    if (actionStatusFilter === "BLOCKED" && !isBlocked) return false;
    if (actionStatusFilter === "RESTING" && !["ON_BREAK", "OFFLINE", "PAUSED"].includes(a.work_status)) return false;
    if (actionStatusFilter && !["BLOCKED", "RESTING"].includes(actionStatusFilter) && a.work_status !== actionStatusFilter) return false;
    if (actionSearch.trim()) {
      const q = actionSearch.toLowerCase();
      if (!`${a.employee_code} ${a.display_name} ${a.job_title} ${a.department_name} ${a.ai_provider} ${a.current_task}`.toLowerCase().includes(q)) return false;
    }
    return true;
  });

  const filteredHrAgents = allAgents.filter((a) => {
    if (hrDeptFilter && a.department_id !== hrDeptFilter) return false;
    if (hrProviderFilter && a.ai_provider !== hrProviderFilter) return false;
    if (hrSearch.trim()) {
      const q = hrSearch.toLowerCase();
      if (!`${a.employee_code} ${a.display_name} ${a.name} ${a.job_title} ${a.department_name} ${a.ai_provider} ${a.ai_model}`.toLowerCase().includes(q)) return false;
    }
    return true;
  });

  const pageMeta: Record<TabKey, { title: string; sub: string }> = {
    overview: { title: "Bàn Chủ Tịch — Điều hành Tập đoàn", sub: `Trung tâm ra quyết định dành riêng cho Chủ tịch ${execRep?.chairman?.name || "Tony Phạm"}` },
    chairman_reports: { title: "Báo cáo Trình Chủ Tịch", sub: "Doanh thu hàng ngày · Chi phí hàng ngày · Báo cáo kinh doanh · Toàn bộ hồ sơ các phòng gửi lên Chủ tịch" },
    customers: { title: "Data Khách Hàng Đa Kênh (CRM MySQL)", sub: "Dùng chung cơ sở dữ liệu MySQL customer_crm (D:\\SetupC\\WWW\\crm) — Đồng bộ Pancake POS · Viettel Post · Zalo OA · Messenger · Shopee · TikTok Shop" },
    work: { title: "Giao việc & Tiến độ (Cha · Con · Lá)", sub: "Chủ tịch ➔ CEO phân công đơn vị ➔ Phòng ban giao từng Agent & Báo cáo nhân viên phòng theo URL SEO chi tiết" },
    deliverables: { title: "Công việc hoàn thành & Kết quả", sub: "Xem các đầu việc phòng ban đã hoàn thành, biên bản 6 hạng mục và mở đọc trực tiếp tệp báo cáo/sản phẩm" },
    businessdata: { title: "Kho Dữ liệu Doanh nghiệp (BUSINESS DATA)", sub: "IN: dữ liệu gốc đầu vào hiện có của doanh nghiệp (AI chỉ đọc) · OUT: dữ liệu sạch, báo cáo sức khỏe & sản phẩm/thành phẩm (CT-09)" },
    resources: { title: "Tài nguyên & Yêu cầu bổ sung", sub: "Theo dõi tài nguyên đang có, tài nguyên còn lại (RAM/Ổ đĩa/Ngân sách/Token/Proxy) và duyệt phiếu yêu cầu thêm tài nguyên" },
    autonomy: { title: "Đa Model · MCP · Skills Tự chủ", sub: "Gán model riêng theo phòng/chức năng (Claude · Codex · Gemini Image · Veo 3), cắm MCP/API/Token ngoài và cấp quyền Do Smart Things" },
    keys: { title: "AI Keys & Cảnh báo sự cố", sub: "Giám sát hạn mức token, phiên đăng nhập Auth và chuyển nóng dự phòng 1-click" },
    action: { title: "Hoạt động nhân sự (Action)", sub: "Theo dõi trực tiếp nhân sự đang làm việc, đang nghỉ hoặc bị kẹt token" },
    office3d: { title: "Văn phòng 3D", sub: "Không gian mô hình kiến trúc sáng — nhân sự nghỉ & hết token tự rời bàn ra khu Lounge" },
    hr: { title: "Phòng Nhân sự", sub: "Tiếp nhận phiếu yêu cầu từ các phòng, cấp mã NV, đặt tên, bổ nhiệm chức vụ & điều chuyển" },
    office_org: { title: "Quản lý Khối Văn phòng", sub: "Thêm, sửa, xóa phòng ban, Giám đốc phòng (quyền hạn, nhiệm vụ, kỹ năng) & Nhân viên phòng — tự động đồng bộ DB, thư mục & khai báo CEO" },
    departments: { title: "Phòng ban, Báo cáo Phòng & Can thiệp", sub: "Orchestrators độc lập, báo cáo nhân viên từng phòng gửi lên và điều phối đa kênh" },
    knowledge: { title: "Luật Cứng, Tri Thức & Nhân Bản", sub: "Thư mục Rule_for_Agents, luật đặt tên file cứng, sổ Log/Memory/Kinh nghiệm, kho lỗi chưng cất & nhân bản công ty" },
    settings: { title: "Cài đặt Hệ thống & AI", sub: "Cấu hình linh hoạt theo chuẩn Paseo: Chung · Giao diện · Chat · Host & Daemon · Providers (Gemini 4 Neon) · Kho Tài khoản AI" },
  };

  const alertCount = criticalProviders.length + warningProviders.length;
  const workIssuesCount = workSummary?.active_issues_count ?? 0;

  const renderNavItems = () => (
    <nav className="nav-menu" aria-label="Điều hướng Tập đoàn NextAI">
      <Link
        href={ROUTE_BY_TAB.overview.href}
        className={`nav-btn ${tab === "overview" ? "active" : ""}`}
        aria-current={tab === "overview" ? "page" : undefined}
        onClick={() => setMobileDrawerOpen(false)}
      >
        <span className="nav-btn-left"><LayoutDashboard size={15} /> Bàn Chủ Tịch</span>
        {pendingEscalations.length > 0 && <span className="nav-badge nav-badge-warn">{pendingEscalations.length}</span>}
      </Link>

      <Link
        href={ROUTE_BY_TAB.chairman_reports.href}
        className={`nav-btn ${tab === "chairman_reports" ? "active" : ""}`}
        aria-current={tab === "chairman_reports" ? "page" : undefined}
        onClick={() => setMobileDrawerOpen(false)}
      >
        <span className="nav-btn-left"><BarChart3 size={15} /> Báo cáo Chủ tịch</span>
        {(chairmanReportsQuick?.unread_submitted_count ?? unreadReportsCount) > 0 && (
          <span className="nav-badge nav-badge-warn">
            {chairmanReportsQuick?.unread_submitted_count ?? unreadReportsCount}
          </span>
        )}
      </Link>

      <div>
        <div style={{ display: "flex", alignItems: "center", gap: 2 }}>
          <Link
            href={ROUTE_BY_TAB.customers.href}
            className={`nav-btn ${tab === "customers" ? "active" : ""}`}
            aria-current={tab === "customers" ? "page" : undefined}
            onClick={() => {
              setCustomersNavOpen(true);
              setMobileDrawerOpen(false);
            }}
            style={{ flex: 1 }}
          >
            <span className="nav-btn-left"><Contact size={15} /> Data Khách Hàng</span>
            {customerTotalCount > 0 && (
              <span className="nav-badge">{customerTotalCount.toLocaleString("vi-VN")}</span>
            )}
          </Link>
          <button
            type="button"
            aria-label="Mở rộng menu con Data Khách Hàng"
            onClick={() => setCustomersNavOpen((v) => !v)}
            style={{
              background: "transparent",
              border: "none",
              padding: "4px",
              cursor: "pointer",
              color: "var(--text-tertiary)",
              display: "inline-flex",
              alignItems: "center",
              borderRadius: 6,
            }}
          >
            {customersNavOpen ? <ChevronDown size={14} /> : <ChevronRight size={14} />}
          </button>
        </div>
        {customersNavOpen && (
          <div className="nav-submenu">
            {CUSTOMER_SUBMENU_ROUTES.map((sub) => {
              const isSubActive = tab === "customers" && (parsedRoute.customerSubView || "overview") === sub.key;
              return (
                <Link
                  key={sub.key}
                  href={sub.href}
                  className={`nav-sub-btn ${isSubActive ? "active" : ""}`}
                  onClick={() => setMobileDrawerOpen(false)}
                >
                  <span>{sub.label}</span>
                </Link>
              );
            })}
          </div>
        )}
      </div>

      <Link
        href={ROUTE_BY_TAB.work.href}
        className={`nav-btn ${tab === "work" ? "active" : ""}`}
        aria-current={tab === "work" ? "page" : undefined}
        onClick={() => setMobileDrawerOpen(false)}
      >
        <span className="nav-btn-left">
          <ClipboardList size={15} /> Giao việc &amp; Tiến độ
        </span>
        {workIssuesCount > 0 && <span className="nav-badge nav-badge-danger">{workIssuesCount}</span>}
      </Link>

      <Link
        href={ROUTE_BY_TAB.deliverables.href}
        className={`nav-btn ${tab === "deliverables" ? "active" : ""}`}
        aria-current={tab === "deliverables" ? "page" : undefined}
        onClick={() => setMobileDrawerOpen(false)}
      >
        <span className="nav-btn-left">
          <FileCheck2 size={15} /> Kết quả &amp; Tệp
        </span>
        {unreadReportsCount > 0 && <span className="nav-badge">{unreadReportsCount}</span>}
      </Link>

      <Link
        href={ROUTE_BY_TAB.businessdata.href}
        className={`nav-btn ${tab === "businessdata" ? "active" : ""}`}
        aria-current={tab === "businessdata" ? "page" : undefined}
        onClick={() => setMobileDrawerOpen(false)}
      >
        <span className="nav-btn-left">
          <FolderArchive size={15} /> Dữ liệu (IN / OUT)
        </span>
        <span className="nav-badge">{bizDataCounts.in_count}/{bizDataCounts.out_count}</span>
      </Link>

      <Link
        href={ROUTE_BY_TAB.resources.href}
        className={`nav-btn ${tab === "resources" ? "active" : ""}`}
        aria-current={tab === "resources" ? "page" : undefined}
        onClick={() => setMobileDrawerOpen(false)}
      >
        <span className="nav-btn-left">
          <HardDrive size={15} /> Tài nguyên &amp; Yêu cầu
        </span>
        {pendingResReqs > 0 && <span className="nav-badge nav-badge-warn">{pendingResReqs}</span>}
      </Link>

      <Link
        href={ROUTE_BY_TAB.autonomy.href}
        className={`nav-btn ${tab === "autonomy" ? "active" : ""}`}
        aria-current={tab === "autonomy" ? "page" : undefined}
        onClick={() => setMobileDrawerOpen(false)}
      >
        <span className="nav-btn-left">
          <Cpu size={15} /> Model · MCP · Skills
        </span>
      </Link>

      <Link
        href={ROUTE_BY_TAB.keys.href}
        className={`nav-btn ${tab === "keys" ? "active" : ""}`}
        aria-current={tab === "keys" ? "page" : undefined}
        onClick={() => setMobileDrawerOpen(false)}
      >
        <span className="nav-btn-left">
          <KeyRound size={15} /> AI Keys &amp; Sự cố
        </span>
        {criticalProviders.length > 0 ? (
          <span className="nav-badge nav-badge-danger">{criticalProviders.length}</span>
        ) : warningProviders.length > 0 ? (
          <span className="nav-badge nav-badge-warn">{warningProviders.length}</span>
        ) : null}
      </Link>

      <Link
        href={ROUTE_BY_TAB.action.href}
        className={`nav-btn ${tab === "action" ? "active" : ""}`}
        aria-current={tab === "action" ? "page" : undefined}
        onClick={() => setMobileDrawerOpen(false)}
      >
        <span className="nav-btn-left"><Activity size={15} /> Hoạt động (Action)</span>
        <span className="nav-badge">{actionSummary?.working ?? 0}/{actionSummary?.total ?? 0}</span>
      </Link>

      <Link
        href={ROUTE_BY_TAB.office3d.href}
        className={`nav-btn ${tab === "office3d" ? "active" : ""}`}
        aria-current={tab === "office3d" ? "page" : undefined}
        onClick={() => setMobileDrawerOpen(false)}
      >
        <span className="nav-btn-left"><Box size={15} /> Văn phòng 3D</span>
      </Link>

      <Link
        href={ROUTE_BY_TAB.hr.href}
        className={`nav-btn ${tab === "hr" ? "active" : ""}`}
        aria-current={tab === "hr" ? "page" : undefined}
        onClick={() => setMobileDrawerOpen(false)}
      >
        <span className="nav-btn-left"><Users size={15} /> Phòng Nhân sự</span>
        {pendingReqs.length > 0 && <span className="nav-badge nav-badge-warn">{pendingReqs.length}</span>}
      </Link>

      <Link
        href={ROUTE_BY_TAB.office_org.href}
        className={`nav-btn ${tab === "office_org" ? "active" : ""}`}
        aria-current={tab === "office_org" ? "page" : undefined}
        onClick={() => setMobileDrawerOpen(false)}
      >
        <span className="nav-btn-left"><UserCog size={15} /> Quản lý Khối VP</span>
        <span className="nav-badge">{departments.length}</span>
      </Link>

      <Link
        href={ROUTE_BY_TAB.departments.href}
        className={`nav-btn ${tab === "departments" ? "active" : ""}`}
        aria-current={tab === "departments" ? "page" : undefined}
        onClick={() => setMobileDrawerOpen(false)}
      >
        <span className="nav-btn-left"><Building2 size={15} /> Phòng ban</span>
      </Link>

      <Link
        href={ROUTE_BY_TAB.knowledge.href}
        className={`nav-btn ${tab === "knowledge" ? "active" : ""}`}
        aria-current={tab === "knowledge" ? "page" : undefined}
        onClick={() => setMobileDrawerOpen(false)}
      >
        <span className="nav-btn-left"><BookOpen size={15} /> Luật &amp; Tri thức</span>
      </Link>
    </nav>
  );

  return (
    <div className="app-shell">
      {/* MOBILE TOP BAR (< 1024px) */}
      <header className="mobile-header">
        <div className="mobile-header-left">
          <img src="/nextai-apple-mark.jpg" alt="NextAI" className="brand-mark" style={{ width: 32, height: 32 }} />
          <div style={{ minWidth: 0 }}>
            <div className="mobile-header-title">{pageMeta[tab].title}</div>
            <div className="mobile-header-sub">{execRep?.company_name || "NextAI"} · Chủ tịch {execRep?.chairman?.name || "Tony Phạm"}</div>
          </div>
        </div>
        <div className="btn-row" style={{ gap: 6, flexShrink: 0 }}>
          <button className="mobile-icon-btn" aria-label="Đồng bộ dữ liệu" disabled={busy} onClick={() => handleSync(false, false)}>
            <RefreshCw size={16} />
          </button>
          <button className="mobile-icon-btn" aria-label="Mở menu điều hướng" onClick={() => setMobileDrawerOpen(true)}>
            <Menu size={18} />
            {(criticalProviders.length > 0 || workIssuesCount > 0) && <span className="mobile-dot-badge" />}
          </button>
        </div>
      </header>

      {/* MOBILE SLIDE-OVER APPLE DRAWER (< 1024px) */}
      {mobileDrawerOpen && (
        <div className="mobile-drawer-backdrop" onClick={() => setMobileDrawerOpen(false)}>
          <aside className="mobile-drawer" onClick={(e) => e.stopPropagation()}>
            <div className="row-head" style={{ alignItems: "center" }}>
              <div className="brand-header" style={{ padding: 0 }}>
                <img src="/nextai-apple-mark.jpg" alt="NextAI" className="brand-mark" />
                <div>
                  <div className="brand-title">{execRep?.company_name || "NextAI"}</div>
                  <div className="brand-sub">1-Person Corp OS</div>
                </div>
              </div>
              <button className="btn btn-ghost btn-sm" aria-label="Đóng menu" onClick={() => setMobileDrawerOpen(false)}>
                <X size={18} />
              </button>
            </div>

            <div className="chairman-box">
              <div>
                <div className="chairman-name">{execRep?.chairman?.name || "Tony Phạm"}</div>
                <div className="chairman-role">Chủ tịch Tập đoàn</div>
              </div>
              <span className="pill pill-ok"><span className="status-dot" /> Online</span>
            </div>

            {renderNavItems()}

            <div className="sidebar-footer">
              <div className="status-row">
                <span style={{ display: "inline-flex", alignItems: "center", gap: 6 }}><Database size={14} /> MySQL DB</span>
                <span className={`pill ${dbStatus?.connected ? "pill-ok" : "pill-warn"}`}>
                  {dbStatus?.connected ? "Đã kết nối" : "JSON Sync"}
                </span>
              </div>
              <div className="status-row">
                <span>Orchestrators</span>
                <b>{k.total_orchestrators ?? 10} phòng</b>
              </div>
            </div>
          </aside>
        </div>
      )}

      {/* DESKTOP SIDEBAR (>= 1024px) */}
      <aside className="sidebar">
        <div className="brand-header">
          <img src="/nextai-apple-mark.jpg" alt="NextAI" className="brand-mark" />
          <div>
            <div className="brand-title">{execRep?.company_name || "NextAI"}</div>
            <div className="brand-sub">1-Person Corp OS</div>
          </div>
        </div>

        <div className="chairman-box">
          <div>
            <div className="chairman-name">{execRep?.chairman?.name || "Tony Phạm"}</div>
            <div className="chairman-role">Chủ tịch Tập đoàn</div>
          </div>
          <span className="pill pill-ok">
            <span className="status-dot" />
            Online
          </span>
        </div>

        {renderNavItems()}

        <div className="sidebar-footer">
          <div className="status-row">
            <span style={{ display: "inline-flex", alignItems: "center", gap: 6 }}>
              <Database size={14} /> MySQL DB
            </span>
            <span className={`pill ${dbStatus?.connected ? "pill-ok" : "pill-warn"}`}>
              {dbStatus?.connected ? "Đã kết nối" : "JSON Sync"}
            </span>
          </div>
          <div className="status-row">
            <span>Chế độ dữ liệu</span>
            <span className={`pill ${runtimeMode === "LIVE" ? "pill-ok" : "pill-warn"}`}>
              {runtimeMode === "LIVE" ? "LIVE thật" : "DEMO mẫu"}
            </span>
          </div>
          <div className="status-row">
            <span>Orchestrators</span>
            <b>{k.total_orchestrators ?? 10} phòng</b>
          </div>
        </div>
      </aside>

      <main className="main-area">
        {/* GLOBAL EMERGENCY KILL-SWITCH BANNER */}
        {sysControl.emergency_stop && (
          <div className="emergency-banner" role="alert">
            <div className="emergency-left">
              <OctagonAlert size={22} className="emergency-icon" />
              <div>
                <div className="emergency-title">HỆ THỐNG ĐANG BẬT DỪNG KHẨN (GLOBAL KILL-SWITCH)</div>
                <div className="emergency-desc">{sysControl.reason} — Toàn bộ lệnh phân công mới và nhân bản công ty đang bị khóa an toàn.</div>
              </div>
            </div>
            <button className="btn btn-primary btn-sm" disabled={busy} onClick={handleToggleEmergencyStop}>
              <Play size={14} /> Mở khóa hoạt động lại
            </button>
          </div>
        )}
        {/* GLOBAL EMERGENCY BANNER — ALWAYS VISIBLE WHEN ANY PROVIDER IS EXHAUSTED / LOGGED OUT / MISSING KEY */}
        {criticalProviders.length > 0 ? (
          <div className="emergency-banner" role="alert">
            <div className="emergency-left">
              <ShieldAlert size={22} className="emergency-icon" />
              <div>
                <div className="emergency-title">
                  Cảnh báo đình trệ hệ thống AI: {criticalProviders.map((p) => `${p.provider_name} (${PROVIDER_STATE_META[p.status]?.label})`).join(", ")}
                </div>
                <div className="emergency-desc">
                  Có <b>{providerHealth?.total_affected_agents ?? 0} nhân sự AI</b> bị gián đoạn. Hãy nạp API Key mới, đăng nhập lại CLI hoặc chuyển nóng sang nhà cung cấp dự phòng ngay.
                </div>
              </div>
            </div>
            <div className="btn-row">
              <button className="btn btn-danger btn-sm" onClick={() => setKeyFixProvider(criticalProviders[0])}>
                <KeyRound size={14} /> Cập nhật Key / Đăng nhập lại
              </button>
              <button className="btn btn-secondary btn-sm" onClick={() => openFailoverModal(criticalProviders[0])}>
                <ArrowRightLeft size={14} /> Chuyển nóng dự phòng
              </button>
            </div>
          </div>
        ) : warningProviders.length > 0 ? (
          <div className="emergency-banner warn-mode" role="status">
            <div className="emergency-left">
              <AlertTriangle size={20} className="emergency-icon" />
              <div>
                <div className="emergency-title">
                  {warningProviders.length} nhà cung cấp AI chưa đăng nhập Auth URL hoặc nhập API Key ({warningProviders.map((p) => p.provider_name).join(", ")})
                </div>
                <div className="emergency-desc">
                  Bạn có thể đăng nhập bằng Link Authentication URL (không cần API Key) hoặc chọn trực tiếp các hãng AI đang LIVE màu xanh.
                </div>
              </div>
            </div>
            <button className="btn btn-secondary btn-sm" onClick={() => selectTab("keys")}>
              <KeyRound size={14} /> Cấu hình AI Keys
            </button>
          </div>
        ) : null}

        <header className="topbar">
          <div>
            <h1>{pageMeta[tab].title}</h1>
            <div className="topbar-sub">{pageMeta[tab].sub}</div>
          </div>
          <div className="topbar-actions">
            <button
              className={`btn btn-sm ${sysControl.emergency_stop ? "btn-active-danger" : "btn-secondary"}`}
              aria-pressed={sysControl.emergency_stop}
              disabled={busy}
              onClick={handleToggleEmergencyStop}
              title="Dừng khẩn toàn bộ phân công & nhân bản hệ thống"
            >
              <OctagonAlert size={14} /> {sysControl.emergency_stop ? "Đang Dừng khẩn" : "Dừng khẩn"}
            </button>
            <button className="btn btn-secondary" disabled={busy} onClick={() => handleSync(false, false)}>
              <RefreshCw size={15} /> Đồng bộ dữ liệu
            </button>
            <Link
              href={ROUTE_BY_TAB.settings.href}
              className={`btn btn-sm ${tab === "settings" ? "btn-primary" : "btn-secondary"}`}
              style={{ textDecoration: "none" }}
              title="Cài đặt hệ thống (Host · Daemon · Providers · Chat · Tài khoản AI)"
            >
              <Settings size={14} /> Cài đặt
            </Link>
            {tab === "hr" ? (
              <button className="btn btn-primary" onClick={() => setShowHireModal(true)}>
                <Plus size={15} /> Cấp nhân sự mới
              </button>
            ) : tab === "keys" ? (
              <button className="btn btn-primary" disabled={busy} onClick={() => loadAll()}>
                <RefreshCw size={15} /> Kiểm tra tất cả Keys
              </button>
            ) : (
              <button className="btn btn-primary" disabled={busy} onClick={() => handleSync(true, false)}>
                <Play size={15} /> Chạy chu trình Tập đoàn
              </button>
            )}
          </div>
        </header>

        {toast && (
          <div className={`toast ${toast.err ? "is-error" : ""}`}>
            {toast.err ? <AlertTriangle size={16} /> : <CheckCircle2 size={16} />}
            <span>{toast.msg}</span>
          </div>
        )}

        {/* TAB 1: OVERVIEW (EXECUTIVE CHAIRMAN VIEW) */}
        {tab === "overview" && (
          <>
            {/* KHUNG CHAT ĐA PHƯƠNG THỨC (ẢNH/FILE) TRỰC TIẾP VỚI CEO -> PHÂN RÃ PHÒNG BAN */}
            <CeoChatCommandBox
              scope="chu-tich"
              onNavigatePath={navigatePath}
              onOpenDataFolder={openDataFolder}
              onNotify={notify}
              onDataChanged={loadAll}
            />

            <div className="metric-grid">
              <div className="metric-card">
                <div className="metric-label">Nhân sự đang làm việc</div>
                <div className="metric-value" style={{ color: "var(--signal-ok)" }}>{actionSummary?.working ?? 0}</div>
                <div className="metric-sub">Trên tổng {actionSummary?.total ?? 0} nhân sự AI</div>
              </div>
              <div className="metric-card">
                <div className="metric-label">Đang nghỉ / Chờ việc</div>
                <div className="metric-value">{(actionSummary?.resting_total ?? 0) + (actionSummary?.idle ?? 0)}</div>
                <div className="metric-sub">{actionSummary?.idle ?? 0} chờ việc, {actionSummary?.on_break ?? 0} đang nghỉ</div>
              </div>
              <div className="metric-card">
                <div className="metric-label">Sự cố công việc (Báo Giám đốc)</div>
                <div className="metric-value" style={{ color: workIssuesCount > 0 ? "var(--signal-danger)" : "var(--signal-ok)" }}>
                  {workIssuesCount > 0 ? `${workIssuesCount} việc` : "0 lỗi"}
                </div>
                <div className="metric-sub">
                  {workSummary?.ceo_assignments_count ?? 0} đầu việc CEO phân bổ
                </div>
              </div>
              <div className="metric-card">
                <div className="metric-label">Tiến độ KPI Tập đoàn</div>
                <div className="metric-value">{k.group_kpi_avg_pct ?? 0}%</div>
                <div className="metric-sub">
                  {criticalProviders.length > 0 ? `${criticalProviders.length} hãng AI lỗi Key` : `${k.total_orchestrators ?? 10} phòng ban`}
                </div>
              </div>
            </div>

            {workIssuesCount > 0 && (
              <div className="director-alert-box">
                <div className="director-alert-head">
                  <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
                    <AlertTriangle size={18} color="#d93025" />
                    <b style={{ fontSize: "0.95rem" }}>Sự cố / Chậm tiến độ Agent đang chờ Giám đốc phòng &amp; CEO xử lý ({workIssuesCount})</b>
                  </div>
                  <button className="btn btn-secondary btn-sm" onClick={() => jumpToWork("ceo")}>
                    Mở Bảng Giao việc CEO <ArrowUpRight size={13} />
                  </button>
                </div>
                {(workSummary?.recent_issues || []).slice(0, 3).map((t: any) => (
                  <div className="director-alert-item" key={t.task_id}>
                    <div className="row-head">
                      <div><code>{t.task_id}</code> <b>{t.title}</b></div>
                      <span className={`pill ${t.status === "DELAYED" ? "pill-warn" : "pill-danger"}`}>
                        {t.status === "AGENT_ERROR" ? "Agent bị lỗi" : t.status === "CANNOT_HANDLE" ? "Không làm được" : t.status === "DELAYED" ? "Chậm tiến độ" : "Đẩy cấp trên"}
                      </span>
                    </div>
                    <div className="muted">
                      <b>{t.department_name}</b> · {t.agent_display_name} (<code>{t.employee_code}</code>) — {t.issue_reason}
                    </div>
                    <div className="btn-row">
                      <button className="btn btn-secondary btn-sm" onClick={() => jumpToWork("dept", t.department_id)}>
                        Vào phòng xử lý ngay <ArrowUpRight size={13} />
                      </button>
                    </div>
                  </div>
                ))}
              </div>
            )}

            {/* CHAIRMAN QUICK REPORTS DESK — CHỦ TỊCH CHỈ BẤM XEM */}
            <div className="card">
              <div className="card-head">
                <div>
                  <h2>Báo cáo trình Chủ tịch — Bấm xem nhanh để ra quyết định</h2>
                  <div className="muted">Doanh thu hàng ngày · Chi phí hàng ngày · Báo cáo kinh doanh · Toàn bộ hồ sơ các phòng ban gửi lên.</div>
                </div>
                <button className="btn btn-primary btn-sm" onClick={() => navigatePath("/ban-chu-tich/bao-cao")}>
                  <BarChart3 size={14} /> Mở Trung tâm Báo cáo <ArrowUpRight size={13} />
                </button>
              </div>
              <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(220px, 1fr))", gap: 10 }}>
                <button
                  type="button"
                  onClick={() => navigatePath("/ban-chu-tich/bao-cao/doanh-thu-hang-ngay")}
                  style={{ border: "1px solid var(--border-hairline)", borderRadius: 12, padding: "13px 14px", background: "#f8fafc", textAlign: "left", cursor: "pointer" }}
                >
                  <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", marginBottom: 4 }}>
                    <span className="pill pill-blue"><TrendingUp size={12} /> Doanh thu hàng ngày</span>
                    <ArrowUpRight size={14} />
                  </div>
                  <div style={{ fontWeight: 700, fontSize: "0.98rem", color: "var(--text-primary)" }}>Xem doanh thu từng ngày</div>
                  <div className="muted" style={{ fontSize: "0.75rem", marginTop: 2 }}>Tự động tổng hợp từ BUSINESS DATA &amp; POS</div>
                </button>
                <button
                  type="button"
                  onClick={() => navigatePath("/ban-chu-tich/bao-cao/chi-phi-hang-ngay")}
                  style={{ border: "1px solid var(--border-hairline)", borderRadius: 12, padding: "13px 14px", background: "#f8fafc", textAlign: "left", cursor: "pointer" }}
                >
                  <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", marginBottom: 4 }}>
                    <span className="pill pill-warn"><Wallet size={12} /> Chi phí &amp; Lãi/Lỗ</span>
                    <ArrowUpRight size={14} />
                  </div>
                  <div style={{ fontWeight: 700, fontSize: "0.98rem", color: "var(--text-primary)" }}>Chi phí hàng ngày &amp; Lợi nhuận</div>
                  <div className="muted" style={{ fontSize: "0.75rem", marginTop: 2 }}>Theo dõi chi phí Ads, vận hành &amp; biên ròng</div>
                </button>
                <button
                  type="button"
                  onClick={() => navigatePath("/ban-chu-tich/bao-cao/ho-so-trinh-duyet")}
                  style={{ border: "1px solid var(--border-hairline)", borderRadius: 12, padding: "13px 14px", background: "#f8fafc", textAlign: "left", cursor: "pointer" }}
                >
                  <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", marginBottom: 4 }}>
                    <span className="pill"><FolderOpen size={12} /> Hồ sơ các phòng gửi lên</span>
                    <ArrowUpRight size={14} />
                  </div>
                  <div style={{ fontWeight: 700, fontSize: "0.98rem", color: "var(--text-primary)" }}>
                    {(chairmanReportsQuick?.submitted_reports || []).length} báo cáo ({chairmanReportsQuick?.unread_submitted_count ?? unreadReportsCount} mới)
                  </div>
                  <div className="muted" style={{ fontSize: "0.75rem", marginTop: 2 }}>Bấm xem Office Docs / tải Word · Excel</div>
                </button>
              </div>
            </div>

            <div className="grid-2">
              <div className="card">
                <div className="card-head">
                  <h2>Quyết định chờ Chủ tịch duyệt</h2>
                  <span className={`pill ${pendingEscalations.length > 0 ? "pill-warn" : "pill-ok"}`}>
                    {pendingEscalations.length} chờ xử lý
                  </span>
                </div>
                <div className="list-stack">
                  {(execRep?.escalations || []).map((e: any) => (
                    <div className="list-row" key={e.escalation_id}>
                      <div className="row-head">
                        <b>{e.title || e.from_agent}</b>
                        <span className={`pill ${e.status === "APPROVED" ? "pill-ok" : e.status === "REJECTED" ? "pill-danger" : "pill-warn"}`}>
                          {e.status === "APPROVED" ? "Đã duyệt" : e.status === "REJECTED" ? "Từ chối" : "Chờ duyệt"}
                        </span>
                      </div>
                      <div className="muted">{e.question}</div>
                      {e.status === "PENDING" && (
                        <div className="btn-row" style={{ marginTop: 4 }}>
                          <button className="btn btn-primary btn-sm" onClick={() => handleEscalationDecision(e.escalation_id, "APPROVED")}>
                            <Check size={13} /> Phê duyệt
                          </button>
                          <button className="btn btn-secondary btn-sm" onClick={() => handleEscalationDecision(e.escalation_id, "REJECTED")}>
                            Từ chối
                          </button>
                          <button className="btn btn-ghost btn-sm" onClick={() => jumpIntervene(e.from_department)}>
                            Can thiệp phòng này
                          </button>
                        </div>
                      )}
                    </div>
                  ))}
                </div>
              </div>

              <div className="card">
                <div className="card-head">
                  <h2>Kiểm toán độc lập — Ban Giám sát</h2>
                  <span className={`pill ${execRep?.independent_audit?.overall_verdict === "CRITICAL_ALERT" ? "pill-danger" : "pill-ok"}`}>
                    {execRep?.independent_audit?.overall_verdict || "Ổn định"}
                  </span>
                </div>
                <div className="list-stack">
                  {(execRep?.independent_audit?.checks_passed || []).map((c: string, i: number) => (
                    <div className="list-row" key={i} style={{ padding: "8px 0" }}>
                      <div style={{ display: "flex", gap: 8, alignItems: "flex-start", fontSize: "0.84rem" }}>
                        <CheckCircle2 size={15} color="#1e8e3e" style={{ flexShrink: 0, marginTop: 2 }} />
                        <span>{c.replace(/^PASS:\s*/i, "")}</span>
                      </div>
                    </div>
                  ))}
                  {(execRep?.independent_audit?.findings || []).map((f: any) => (
                    <div className="list-row" key={f.audit_id}>
                      <div className="row-head">
                        <b>{f.title}</b>
                        <span className={`pill ${f.severity === "CRITICAL" || f.severity === "HIGH" ? "pill-danger" : "pill-warn"}`}>{f.severity}</span>
                      </div>
                      <div className="muted">{(f.details || []).join(" — ")}</div>
                    </div>
                  ))}
                </div>
              </div>
            </div>

            <div className="card">
              <div className="card-head">
                <h2>KPI Tập đoàn</h2>
                <div className="btn-row">
                  <button className="btn btn-primary btn-sm" onClick={() => jumpToWork("ceo")}>
                    <ClipboardList size={14} /> Phòng CEO &amp; Giao việc
                  </button>
                  <button className="btn btn-secondary btn-sm" disabled={busy} onClick={() => handleSync(false, true)}>
                    <Database size={14} /> Khởi tạo &amp; Đẩy MySQL
                  </button>
                </div>
              </div>
              <div className="list-stack">
                {(execRep?.group_kpis || []).map((gk: any) => {
                  const pct = Math.min(100, Math.round((Number(gk.current || 0) / Number(gk.target || 1)) * 100));
                  return (
                    <div className="list-row" key={gk.id}>
                      <div className="row-head">
                        <span><b>{gk.name}</b></span>
                        <span className="muted"><b>{gk.current}/{gk.target} {gk.unit}</b> ({pct}%)</span>
                      </div>
                      <div className="progress-track"><div className="progress-fill" style={{ width: `${pct}%` }} /></div>
                    </div>
                  );
                })}
              </div>
            </div>
          </>
        )}

        {/* TAB 1A: BÁO CÁO TRÌNH CHỦ TỊCH */}
        {tab === "chairman_reports" && (
          <ChairmanReportsPanel
            initialLeaf={parsedRoute.chairmanReportCategory}
            initialReportSlug={parsedRoute.chairmanReportDocSlug}
            onNavigatePath={navigatePath}
            onEscalationDecision={handleEscalationDecision}
            onNotify={notify}
            onDataChanged={loadAll}
          />
        )}

        {/* TAB DATA KHÁCH HÀNG (SHARED MYSQL CRM: PANCAKE · VIETTEL POST · ZALO · MESSENGER · SHOPEE · TIKTOK) */}
        {tab === "customers" && (
          <CustomerDataHubPanel
            initialSubView={parsedRoute.customerSubView || "overview"}
            onNavigatePath={navigatePath}
            onNotify={notify}
          />
        )}

        {/* TAB 1B: 3-TIER WORK DELEGATION (CHAIRMAN -> CEO -> DEPARTMENTS -> AGENTS, CHA -> CON -> LÁ) */}
        {tab === "work" && (
          <WorkDelegationPanel
            departments={departments}
            allAgents={allAgents}
            initialDeptId={workInitialDept}
            initialSubView={workInitialSubView}
            routeState={parsedRoute}
            onNavigatePath={navigatePath}
            onNotify={notify}
            onDataChanged={loadAll}
          />
        )}

        {/* TAB 1D: COMPLETED DEPARTMENT TASKS & DIRECT RESULT VIEWER */}
        {tab === "deliverables" && (
          <DeliverablesPanel departments={departments} onNotify={notify} onDataChanged={loadAll} />
        )}

        {/* TAB 1F: BUSINESS DATA LAKE (IN = EXISTING BUSINESS INPUT, OUT = CLEANED HEALTH REPORTS & FINISHED PRODUCTS) */}
        {tab === "businessdata" && (
          <BusinessDataPanel
            departments={departments}
            initialFolder={businessDataFolder}
            onNotify={notify}
            onDataChanged={loadAll}
          />
        )}

        {/* TAB 1E: CORPORATE RESOURCES (AVAILABLE / REMAINING / RESOURCE REQUESTS) */}
        {tab === "resources" && (
          <ResourcesPanel departments={departments} onNotify={notify} onDataChanged={loadAll} />
        )}

        {/* TAB 1C: FLEXIBLE MULTI-MODEL ROUTING, MCP/API/TOKEN CONNECTORS & AUTONOMOUS SKILLS/GITHUB */}
        {tab === "autonomy" && (
          <SmartAutonomyPanel
            departments={departments}
            providers={providers}
            initialSubView={autonomyInitialSubView}
            onNotify={notify}
            onDataChanged={loadAll}
          />
        )}

        {/* TAB 2: AI KEYS, OAUTH AUTH URL & LIVE PROVIDER SELECTION */}
        {tab === "keys" && (
          <>
            {/* QUICK LIVE AI SELECTOR BAR */}
            <div className="card">
              <div className="card-head">
                <div>
                  <h2>AI Đang LIVE — Chọn Chạy Ngay (Hỗ trợ Đăng nhập Auth URL &amp; API Key)</h2>
                  <div className="muted">
                    Các AI đã đăng nhập qua Link Authentication URL (OAuth / CLI) hoặc API Key đều tự hiển thị <b>xanh lá LIVE</b> — bấm chọn trực tiếp để chạy ngay không bắt buộc có API Key.
                  </div>
                </div>
                <span className="pill pill-ok">
                  <span className="live-dot" /> {(providerHealth?.providers || []).filter((p) => p.is_live).length}/{(providerHealth?.providers || []).length} AI đang LIVE
                </span>
              </div>

              <div className="btn-row">
                {(providerHealth?.providers || []).map((p) => (
                  <button
                    key={`quick-${p.provider_id}`}
                    type="button"
                    disabled={busy}
                    className={`btn btn-sm ${
                      p.is_live && p.is_selected_active
                        ? "btn-active-ok"
                        : p.is_live
                        ? "btn-secondary"
                        : "btn-ghost"
                    }`}
                    aria-pressed={p.is_selected_active}
                    onClick={() => {
                      if (p.is_live) {
                        handleSelectLiveProvider(p.provider_id, p.default_model);
                      } else {
                        setNewKeyValue("");
                        setNewBaseUrl("");
                        setCustomAuthUrl(p.auth_login_url || "");
                        setKeyFixProvider(p);
                      }
                    }}
                  >
                    {p.is_live ? (
                      <span
                        className="live-dot"
                        style={
                          p.is_selected_active
                            ? { background: "#ffffff", boxShadow: "0 0 0 3px rgba(255,255,255,0.28)" }
                            : undefined
                        }
                      />
                    ) : null}
                    <span>{p.provider_name}</span>
                    {p.is_live && p.is_selected_active ? " · Đang chọn" : p.is_live ? " · LIVE" : " · Chưa bật"}
                  </button>
                ))}
              </div>
            </div>

            <div className="card">
              <div className="card-head">
                <div>
                  <h2>Trạng thái 8 Nhà cung cấp AI &amp; Cứu hộ đình trệ</h2>
                  <div className="muted">Hỗ trợ cả đăng nhập qua Link Authentication URL (OAuth, không cần API Key) lẫn API Key truyền thống. Hãng nào LIVE sẽ nổi màu xanh và chọn chạy được ngay.</div>
                </div>
              </div>

              <div className="provider-grid">
                {(providerHealth?.providers || []).map((p) => {
                  const st = PROVIDER_STATE_META[p.status] || { label: p.status, cls: "pill" };
                  const cardStateClass =
                    p.severity === "CRITICAL"
                      ? "is-critical"
                      : p.is_live && p.is_selected_active
                      ? "is-selected-live"
                      : p.is_live
                      ? "is-live"
                      : "";
                  return (
                    <div key={p.provider_id} className={`provider-card ${cardStateClass}`}>
                      <div>
                        <div className="row-head" style={{ marginBottom: 6, alignItems: "center" }}>
                          <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
                            {p.is_live && <span className="live-dot" />}
                            <b>{p.provider_name}</b>
                          </div>
                          <span className={`pill ${p.is_live ? "pill-ok" : st.cls}`}>{st.label}</span>
                        </div>
                        <div className="muted" style={{ marginBottom: 8 }}>{p.message}</div>
                        <div style={{ fontSize: "0.8rem", color: "var(--text-secondary)", display: "flex", flexDirection: "column", gap: 4 }}>
                          <span>Nhân sự đang phụ thuộc: <b>{p.affected_agents_count} AI Agents</b></span>
                          <span>
                            Phương thức xác thực:{" "}
                            <b>
                              {p.auth_method === "OAUTH_URL"
                                ? "Link Authentication URL / OAuth (Không cần Key)"
                                : p.auth_method === "API_KEY"
                                ? `API Key (${p.key_masked})`
                                : p.auth_method === "LOCAL_RUNTIME"
                                ? "Local 0-Token"
                                : "Chưa kết nối"}
                            </b>
                          </span>
                          {p.oauth_session_source && (
                            <span>Phiên sống: <code>{p.oauth_session_source}</code></span>
                          )}
                          {p.auth_login_url && p.provider_id !== "local" && (
                            <span>
                              Link đăng nhập:{" "}
                              <a
                                href={p.auth_login_url}
                                target="_blank"
                                rel="noreferrer"
                                style={{ color: "var(--accent-blue)", fontWeight: 600, textDecoration: "none" }}
                              >
                                {p.auth_login_url} <ExternalLink size={11} style={{ display: "inline", verticalAlign: "middle" }} />
                              </a>
                            </span>
                          )}
                        </div>
                      </div>

                      <div className="btn-row">
                        {p.is_live && (
                          <button
                            className={`btn btn-sm ${p.is_selected_active ? "btn-active-ok" : "btn-secondary"}`}
                            aria-pressed={p.is_selected_active}
                            disabled={busy}
                            onClick={() => handleSelectLiveProvider(p.provider_id, p.default_model)}
                          >
                            <Check size={13} /> {p.is_selected_active ? "Đang chọn chạy chính" : "Chọn chạy ngay"}
                          </button>
                        )}
                        {p.provider_id !== "local" && (
                          <button
                            className={`btn btn-sm ${p.severity === "CRITICAL" ? "btn-danger" : "btn-secondary"}`}
                            onClick={() => {
                              setNewKeyValue("");
                              setNewBaseUrl("");
                              setCustomAuthUrl(p.auth_login_url || "");
                              setKeyFixProvider(p);
                            }}
                          >
                            <Link2 size={13} /> {p.is_live ? "Auth URL / Đổi Key" : "Đăng nhập Auth URL / Key"}
                          </button>
                        )}
                        {p.affected_agents_count > 0 && p.provider_id !== "local" && (
                          <button className="btn btn-secondary btn-sm" onClick={() => openFailoverModal(p)}>
                            <ArrowRightLeft size={13} /> Chuyển dự phòng
                          </button>
                        )}
                        {p.provider_id !== "local" && p.severity !== "CRITICAL" && (
                          <button
                            className="btn btn-ghost btn-sm"
                            title="Kiểm thử cơ chế cảnh báo khi hãng này hết token"
                            onClick={() => handleSimulateIncident(p.provider_id, "TOKEN_EXHAUSTED")}
                          >
                            Test hết token
                          </button>
                        )}
                        {p.severity === "CRITICAL" && (
                          <button className="btn btn-secondary btn-sm" onClick={() => handleMarkProviderHealthy(p.provider_id)}>
                            <Check size={13} /> Đã khắc phục
                          </button>
                        )}
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>

            <div className="card">
              <div className="card-head">
                <h2>Lịch sử sự cố Token &amp; Phiên đăng nhập</h2>
              </div>
              {(providerHealth?.incidents || []).length === 0 ? (
                <p className="muted">Chưa ghi nhận sự cố gián đoạn nào.</p>
              ) : (
                <div className="list-stack">
                  {(providerHealth?.incidents || []).map((inc) => (
                    <div className="list-row" key={inc.incident_id}>
                      <div className="row-head">
                        <span><code>{inc.incident_id}</code> <b>{inc.provider_name}</b> — {PROVIDER_STATE_META[inc.status]?.label || inc.status}</span>
                        <span className={`pill ${inc.resolved ? "pill-ok" : "pill-danger"}`}>{inc.resolved ? "Đã xử lý" : "Đang đình trệ"}</span>
                      </div>
                      <div className="muted">{inc.message} ({inc.affected_agents_count} nhân sự ảnh hưởng)</div>
                      {inc.resolution_note && <div style={{ fontSize: "0.82rem", color: "var(--signal-ok)" }}>Khắc phục: {inc.resolution_note}</div>}
                    </div>
                  ))}
                </div>
              )}
            </div>
          </>
        )}

        {/* TAB 3: ACTION (LIVE WORKFORCE STATUS) */}
        {tab === "action" && (
          <>
            <div className="metric-grid">
              <div className="metric-card">
                <div className="metric-label">Đang làm việc</div>
                <div className="metric-value" style={{ color: "var(--signal-ok)" }}>{actionSummary?.working ?? 0}</div>
                <div className="metric-sub">Ngồi tại bàn thực thi nhiệm vụ</div>
              </div>
              <div className="metric-card">
                <div className="metric-label">Chờ việc</div>
                <div className="metric-value" style={{ color: "var(--signal-warn)" }}>{actionSummary?.idle ?? 0}</div>
                <div className="metric-sub">Sẵn sàng nhận đầu việc mới</div>
              </div>
              <div className="metric-card">
                <div className="metric-label">Đang nghỉ / Ngoại tuyến</div>
                <div className="metric-value">{(actionSummary?.on_break ?? 0) + (actionSummary?.offline ?? 0)}</div>
                <div className="metric-sub">Nghỉ ca tiết kiệm token</div>
              </div>
              <div className="metric-card">
                <div className="metric-label">Tạm dừng / Kẹt Token</div>
                <div className="metric-value" style={{ color: "var(--signal-danger)" }}>
                  {(actionSummary?.paused ?? 0) + allAgents.filter((a) => blockedProviderSet.has(a.ai_provider)).length}
                </div>
                <div className="metric-sub">Cần Chủ tịch kiểm tra</div>
              </div>
            </div>

            <div className="card">
              <div className="card-head">
                <h2>Danh sách nhân sự ({filteredActionAgents.length}/{allAgents.length})</h2>
                <div className="filter-bar">
                  <select value={actionStatusFilter} onChange={(e) => setActionStatusFilter(e.target.value)}>
                    <option value="">Tất cả trạng thái</option>
                    <option value="WORKING">Đang làm việc</option>
                    <option value="IDLE">Chờ việc</option>
                    <option value="RESTING">Đang nghỉ / Dừng</option>
                    <option value="BLOCKED">Bị đình trệ do hết Token / Auth</option>
                  </select>
                  <select value={actionDeptFilter} onChange={(e) => setActionDeptFilter(e.target.value)}>
                    <option value="">Tất cả 10 phòng ban</option>
                    {departments.map((d) => (
                      <option key={d.department_id} value={d.department_id}>{d.department_name}</option>
                    ))}
                  </select>
                  <input placeholder="Tìm nhân sự, chức vụ..." value={actionSearch} onChange={(e) => setActionSearch(e.target.value)} />
                </div>
              </div>

              <div className="action-grid">
                {filteredActionAgents.map((a) => {
                  const blocked = blockedProviderSet.has(a.ai_provider);
                  const meta = blocked
                    ? { label: "Kẹt Token / Auth", cls: "pill-danger" }
                    : WORK_STATUS_META[a.work_status] || WORK_STATUS_META.WORKING;
                  return (
                    <div key={a.id} className={`action-card ${blocked ? "is-blocked" : ""}`}>
                      <div>
                        <div className="row-head" style={{ marginBottom: 4 }}>
                          <div><code>{a.employee_code}</code> <b>{a.display_name}</b></div>
                          <span className={`pill ${meta.cls}`}>
                            {!blocked && a.work_status === "WORKING" ? (
                              <>
                                <span className="working-spinner" /> Working...
                              </>
                            ) : (
                              <>
                                <span className="status-dot" /> {meta.label}
                              </>
                            )}
                          </span>
                        </div>
                        <div className="muted" style={{ fontSize: "0.8rem" }}>{a.job_title}</div>
                        <div className="muted" style={{ fontSize: "0.78rem", marginTop: 2 }}>
                          {a.department_name} · <code>{a.ai_provider}/{a.ai_model}</code>
                        </div>
                        <div style={{ marginTop: 8, fontSize: "0.82rem", color: "var(--text-primary)" }}>
                          {a.current_task || a.task}
                        </div>
                      </div>
                      <div className="btn-row">
                        {blocked ? (
                          <button className="btn btn-danger btn-sm" onClick={() => openProviderFixById(a.ai_provider)}>
                            <KeyRound size={13} /> Xử lý Key ngay
                          </button>
                        ) : (
                          <>
                            <button
                              className={`btn btn-sm ${a.work_status === "WORKING" ? "btn-active-ok" : "btn-secondary"}`}
                              aria-pressed={a.work_status === "WORKING"}
                              onClick={() => handleChangeWorkStatus(a.id, "WORKING")}
                            >
                              {a.work_status === "WORKING" ? (
                                <>
                                  <span className="working-spinner is-on-solid" /> Working...
                                </>
                              ) : (
                                <>
                                  <Play size={12} /> Làm việc
                                </>
                              )}
                            </button>
                            <button
                              className={`btn btn-sm ${a.work_status === "ON_BREAK" ? "btn-active-warn" : "btn-secondary"}`}
                              aria-pressed={a.work_status === "ON_BREAK"}
                              onClick={() => handleChangeWorkStatus(a.id, "ON_BREAK")}
                            >
                              <Coffee size={12} /> Nghỉ
                            </button>
                            <button
                              className={`btn btn-sm ${a.work_status === "PAUSED" || a.work_status === "OFFLINE" ? "btn-active-danger" : "btn-secondary"}`}
                              aria-pressed={a.work_status === "PAUSED" || a.work_status === "OFFLINE"}
                              onClick={() => handleChangeWorkStatus(a.id, "PAUSED")}
                            >
                              <Pause size={12} /> Dừng
                            </button>
                          </>
                        )}
                        <button className="btn btn-ghost btn-sm" onClick={() => setEditingAgent(a)}>
                          <UserCog size={13} /> HR
                        </button>
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>

            {activityLogs.length > 0 && (
              <div className="card">
                <div className="card-head">
                  <h2>Nhật ký biến động gần đây</h2>
                </div>
                <div className="list-stack">
                  {activityLogs.slice(0, 10).map((l, idx) => (
                    <div className="list-row" key={idx}>
                      <div className="row-head">
                        <span><code>{l.employee_code}</code> <b>{l.display_name || l.agent_id}</b></span>
                        <span className="muted">{l.previous_status} ➔ {l.new_status}</span>
                      </div>
                      <div className="muted">{l.action_note} · {l.created_at}</div>
                    </div>
                  ))}
                </div>
              </div>
            )}
          </>
        )}

        {/* TAB 4: 3D VIRTUAL OFFICE */}
        {tab === "office3d" && (
          <div className="card">
            <div className="card-head">
              <div>
                <h2>Trụ sở 3D NextAI ({allAgents.length} nhân sự)</h2>
                <div className="muted">Kế thừa kiến trúc ánh sáng ban ngày &amp; cơ chế rời bàn ra khu nghỉ khi hết token từ dự án MIT khanh020905/my-office.</div>
              </div>
              <button className="btn btn-primary btn-sm" onClick={() => setShowHireModal(true)}>
                <Plus size={14} /> Thêm nhân sự vào văn phòng
              </button>
            </div>
            <VirtualOffice3D
              agents={allAgents}
              blockedProviders={blockedProviderSet}
              onChangeWorkStatus={handleChangeWorkStatus}
              onOpenHrEdit={(ag) => setEditingAgent(ag)}
              onJumpIntervene={jumpIntervene}
              onOpenProviderFix={openProviderFixById}
            />
          </div>
        )}

        {/* TAB 5: HR DEPARTMENT */}
        {tab === "hr" && (
          <>
            <div className="card">
              <div className="card-head">
                <div>
                  <h2>Phiếu yêu cầu nhân sự từ các phòng ban (Hợp đồng CT-08)</h2>
                  <div className="muted">Orchestrator phòng ban gửi yêu cầu tuyển mới, bổ nhiệm hoặc điều chuyển để Phòng Nhân sự cấp mã NV &amp; gán Model AI.</div>
                </div>
                <button className="btn btn-secondary btn-sm" onClick={() => setShowReqModal(true)}>
                  <Send size={13} /> Gửi phiếu yêu cầu
                </button>
              </div>
              <div className="list-stack">
                {requisitions.map((r) => (
                  <div className="list-row" key={r.req_id}>
                    <div className="row-head">
                      <div>
                        <code>{r.req_id}</code> <b>{r.requested_job_title}</b>{" "}
                        <span className="muted">({r.requesting_department} · {r.preferred_provider}/{r.preferred_model})</span>
                      </div>
                      <span className={`pill ${r.status === "FULFILLED" ? "pill-ok" : r.status === "REJECTED" ? "pill-danger" : "pill-warn"}`}>
                        {r.status === "FULFILLED" ? "Đã cấp phát" : r.status === "REJECTED" ? "Từ chối" : "Chờ Phòng Nhân sự"}
                      </span>
                    </div>
                    <div className="muted">{r.justification}</div>
                    {r.hr_note && <div style={{ fontSize: "0.82rem", color: "var(--signal-ok)" }}>{r.hr_note}</div>}
                    {r.status === "PENDING" && (
                      <div className="btn-row" style={{ marginTop: 4 }}>
                        <button className="btn btn-primary btn-sm" onClick={() => openFulfillModal(r)}>
                          <Check size={13} /> Cấp mã NV, đặt tên &amp; bổ nhiệm
                        </button>
                        <button className="btn btn-secondary btn-sm" onClick={() => handleProcessRequisition(r.req_id, "REJECT")}>
                          Từ chối
                        </button>
                      </div>
                    )}
                  </div>
                ))}
              </div>
            </div>

            <div className="card">
              <div className="card-head">
                <h2>Sổ bộ nhân sự AI ({filteredHrAgents.length}/{allAgents.length})</h2>
                <div className="filter-bar">
                  <select value={hrProviderFilter} onChange={(e) => setHrProviderFilter(e.target.value)}>
                    <option value="">Tất cả 8 hãng AI</option>
                    {providers.map((p) => (
                      <option key={p.id} value={p.id}>{p.name}</option>
                    ))}
                  </select>
                  <select value={hrDeptFilter} onChange={(e) => setHrDeptFilter(e.target.value)}>
                    <option value="">Tất cả 10 phòng ban</option>
                    {departments.map((d) => (
                      <option key={d.department_id} value={d.department_id}>{d.department_name}</option>
                    ))}
                  </select>
                  <input placeholder="Tìm mã NV, tên, chức vụ..." value={hrSearch} onChange={(e) => setHrSearch(e.target.value)} />
                </div>
              </div>

              {/* DESKTOP TABLE (>= 900px) */}
              <div className="desktop-table-only table-wrap">
                <table>
                  <thead>
                    <tr>
                      <th>Mã NV</th>
                      <th>Tên nhân sự</th>
                      <th>Chức vụ &amp; Cấp bậc</th>
                      <th>Phòng ban</th>
                      <th>Model AI</th>
                      <th>Trạng thái</th>
                      <th>Thao tác</th>
                    </tr>
                  </thead>
                  <tbody>
                    {filteredHrAgents.map((a) => {
                      const blocked = blockedProviderSet.has(a.ai_provider);
                      const meta = blocked ? { label: "Kẹt Token", cls: "pill-danger" } : WORK_STATUS_META[a.work_status] || WORK_STATUS_META.WORKING;
                      return (
                        <tr key={a.id}>
                          <td><code>{a.employee_code}</code></td>
                          <td><b>{a.display_name}</b><div className="muted" style={{ fontSize: "0.75rem" }}>{a.name}</div></td>
                          <td>{a.job_title}<div className="muted" style={{ fontSize: "0.75rem" }}>{a.level}</div></td>
                          <td>{a.department_name}</td>
                          <td><code>{a.ai_provider}/{a.ai_model}</code></td>
                          <td><span className={`pill ${meta.cls}`}>{meta.label}</span></td>
                          <td>
                            <div className="btn-row">
                              <button className="btn btn-secondary btn-sm" onClick={() => setEditingAgent(a)}>Chỉnh sửa</button>
                              <button className="btn btn-ghost btn-sm" onClick={() => jumpIntervene(a.department_id, a.id)}>Can thiệp</button>
                            </div>
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>

              {/* MOBILE DATA CARDS (< 900px) — FULL WRAPPED INFO */}
              <div className="mobile-card-list">
                {filteredHrAgents.map((a) => {
                  const blocked = blockedProviderSet.has(a.ai_provider);
                  const meta = blocked ? { label: "Kẹt Token", cls: "pill-danger" } : WORK_STATUS_META[a.work_status] || WORK_STATUS_META.WORKING;
                  return (
                    <div key={a.id} className={`data-card ${blocked ? "is-issue" : ""}`}>
                      <div className="row-head">
                        <div>
                          <code>{a.employee_code}</code> <b>{a.display_name}</b>
                          <div className="muted" style={{ fontSize: "0.75rem" }}>{a.name}</div>
                        </div>
                        <span className={`pill ${meta.cls}`}>{meta.label}</span>
                      </div>
                      <div className="kv-list">
                        <div className="kv-row">
                          <span className="kv-label">Chức vụ &amp; Cấp bậc</span>
                          <span className="kv-value">{a.job_title} · {a.level}</span>
                        </div>
                        <div className="kv-row">
                          <span className="kv-label">Phòng ban</span>
                          <span className="kv-value">{a.department_name}</span>
                        </div>
                        <div className="kv-row">
                          <span className="kv-label">Model AI</span>
                          <span className="kv-value"><code>{a.ai_provider}/{a.ai_model}</code></span>
                        </div>
                      </div>
                      <div className="btn-row">
                        <button className="btn btn-secondary btn-sm" onClick={() => setEditingAgent(a)}>Chỉnh sửa HR</button>
                        <button className="btn btn-ghost btn-sm" onClick={() => jumpIntervene(a.department_id, a.id)}>Can thiệp</button>
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>
          </>
        )}

        {/* TAB: QUẢN LÝ KHỐI VĂN PHÒNG (CRUD PHÒNG BAN & ĐỒNG BỘ TỰ ĐỘNG DB / THƯ MỤC / CEO) */}
        {tab === "office_org" && (
          <OfficeOrgManagementPanel
            onNotify={notify}
            onDataChanged={loadAll}
          />
        )}

        {/* TAB 6: DEPARTMENTS, INTERVENTION & HANDOFFS */}
        {tab === "departments" && (
          <>
            <div className="segmented-wrap" style={{ marginBottom: 16 }}>
              <div className="segmented">
                <button className={`segmented-btn ${deptSubtab === "detail" ? "active" : ""}`} onClick={() => setDeptSubtab("detail")}>10 Phòng ban</button>
                <button className={`segmented-btn ${deptSubtab === "intervene" ? "active" : ""}`} onClick={() => setDeptSubtab("intervene")}>Can thiệp đa kênh</button>
                <button className={`segmented-btn ${deptSubtab === "handoffs" ? "active" : ""}`} onClick={() => setDeptSubtab("handoffs")}>Liên thông liên phòng</button>
              </div>
            </div>

            {deptSubtab === "detail" && (
              <>
                <div className="dept-select-mobile">
                  <select
                    style={{ width: "100%", minHeight: 42, fontWeight: 600 }}
                    value={selectedDeptId}
                    onChange={(e) => loadDepartmentDetail(e.target.value)}
                  >
                    {departments.map((d) => (
                      <option key={d.department_id} value={d.department_id}>
                        {d.department_name} ({d.agents_summary.total} nhân sự · KPI {d.kpi_summary.avg_progress_pct}%)
                      </option>
                    ))}
                  </select>
                </div>

                <div className="dept-layout">
                  <div className="card dept-list-desktop" style={{ padding: 12 }}>
                    {departments.map((d) => {
                      const deptIssues = workSummary?.issues_by_department?.[d.department_id] || 0;
                      return (
                        <button
                          key={d.department_id}
                          className={`dept-item ${selectedDeptId === d.department_id ? "selected" : ""}`}
                          onClick={() => loadDepartmentDetail(d.department_id)}
                        >
                          <div className="row-head">
                            <b style={{ fontSize: "0.86rem" }}>{d.department_name}</b>
                            {deptIssues > 0 ? (
                              <span className="nav-badge nav-badge-danger">{deptIssues} lỗi</span>
                            ) : (
                              <span className="muted">{d.agents_summary.total}</span>
                            )}
                          </div>
                          <div className="muted" style={{ fontSize: "0.76rem" }}>
                            KPI {d.kpi_summary.avg_progress_pct}% · {d.agents_summary.working ?? 0} đang làm
                          </div>
                        </button>
                      );
                    })}
                  </div>

                  <div>
                    {deptDetail && (
                      <>
                        <div className="card">
                          <div className="card-head">
                            <div>
                              <h2>{deptDetail.manifest?.name}</h2>
                              <div className="muted">{deptDetail.manifest?.orchestrator?.name} · Báo cáo lên {deptDetail.manifest?.reports_to}</div>
                            </div>
                            <div className="btn-row">
                              <button className="btn btn-secondary btn-sm" onClick={() => jumpToWork("dept", deptDetail.manifest.id)}>
                                <ClipboardList size={13} /> Bảng việc &amp; Sự cố phòng
                              </button>
                              <button className="btn btn-secondary btn-sm" onClick={() => jumpToAutonomy("connectors")}>
                                <Plug size={13} /> Cắm MCP / API
                              </button>
                              <button className="btn btn-secondary btn-sm" onClick={() => jumpIntervene(deptDetail.manifest.id)}>
                                <Zap size={13} /> Can thiệp
                              </button>
                              <button
                                className="btn btn-primary btn-sm"
                                onClick={() => {
                                  setReqForm({ ...reqForm, requesting_department: deptDetail.manifest.id, target_department: deptDetail.manifest.id });
                                  setShowReqModal(true);
                                }}
                              >
                                <Send size={13} /> Xin cấp nhân sự
                              </button>
                            </div>
                          </div>
                          <p className="muted" style={{ margin: 0 }}>{deptDetail.manifest?.mission}</p>
                          {(deptDetail.tools?.plugged_connectors || []).length > 0 && (
                            <div className="btn-row" style={{ marginTop: 10 }}>
                              <span className="muted" style={{ fontSize: "0.78rem", fontWeight: 600 }}>Kết nối MCP / API đang cắm:</span>
                              {(deptDetail.tools.plugged_connectors || []).map((pc: any) => (
                                <span key={pc.connector_id} className="pill pill-blue">{pc.name}</span>
                              ))}
                            </div>
                          )}
                        </div>

                        {/* KHUNG CHAT ĐA PHƯƠNG THỨC (ẢNH/FILE) CHỦ TỊCH / CEO -> PHÒNG BAN */}
                        <CeoChatCommandBox
                          key={`dept-chat-${deptDetail.manifest.id}`}
                          scope={deptDetail.manifest.id}
                          departmentName={deptDetail.manifest.name}
                          onNavigatePath={navigatePath}
                          onOpenDataFolder={openDataFolder}
                          onNotify={notify}
                          onDataChanged={async () => {
                            await loadDepartmentDetail(deptDetail.manifest.id);
                            await loadAll();
                          }}
                        />

                        <div className="card">
                          <div className="card-head">
                            <h2>Nhân sự AI của phòng ({(deptDetail.manifest?.agents || []).length})</h2>
                          </div>

                          {/* DESKTOP TABLE */}
                          <div className="desktop-table-only table-wrap">
                            <table>
                              <thead><tr><th>Mã NV</th><th>Tên nhân sự</th><th>Chức vụ</th><th>Model AI</th><th>Trạng thái</th><th>Thao tác</th></tr></thead>
                              <tbody>
                                {(deptDetail.manifest?.agents || []).map((a: AgentRecord) => {
                                  const meta = WORK_STATUS_META[a.work_status || "WORKING"] || WORK_STATUS_META.WORKING;
                                  return (
                                    <tr key={a.id}>
                                      <td><code>{a.employee_code}</code></td>
                                      <td><b>{a.display_name || a.name}</b></td>
                                      <td>{a.job_title || a.role}</td>
                                      <td><code>{a.ai_provider}/{a.ai_model}</code></td>
                                      <td><span className={`pill ${meta.cls}`}>{meta.label}</span></td>
                                      <td>
                                        <button className="btn btn-secondary btn-sm" onClick={() => setEditingAgent({ ...a, department_id: deptDetail.manifest.id, department_name: deptDetail.manifest.name })}>Sửa HR</button>
                                      </td>
                                    </tr>
                                  );
                                })}
                              </tbody>
                            </table>
                          </div>

                          {/* MOBILE CARDS */}
                          <div className="mobile-card-list">
                            {(deptDetail.manifest?.agents || []).map((a: AgentRecord) => {
                              const meta = WORK_STATUS_META[a.work_status || "WORKING"] || WORK_STATUS_META.WORKING;
                              return (
                                <div key={a.id} className="data-card">
                                  <div className="row-head">
                                    <div><code>{a.employee_code}</code> <b>{a.display_name || a.name}</b></div>
                                    <span className={`pill ${meta.cls}`}>{meta.label}</span>
                                  </div>
                                  <div className="kv-list">
                                    <div className="kv-row">
                                      <span className="kv-label">Chức vụ</span>
                                      <span className="kv-value">{a.job_title || a.role}</span>
                                    </div>
                                    <div className="kv-row">
                                      <span className="kv-label">Model AI</span>
                                      <span className="kv-value"><code>{a.ai_provider}/{a.ai_model}</code></span>
                                    </div>
                                  </div>
                                  <div className="btn-row">
                                    <button
                                      className="btn btn-secondary btn-sm"
                                      onClick={() => setEditingAgent({ ...a, department_id: deptDetail.manifest.id, department_name: deptDetail.manifest.name })}
                                    >
                                      Sửa hồ sơ HR
                                    </button>
                                  </div>
                                </div>
                              );
                            })}
                          </div>
                        </div>

                        {/* PER-DEPARTMENT EMPLOYEE REPORTS CARD */}
                        <div className="card">
                          <div className="card-head">
                            <div>
                              <h2>Báo cáo nhân viên {deptDetail.manifest?.name} gửi lên ({(deptDetail.employee_reports?.submitted_docs || []).length})</h2>
                              <div className="muted">Tổng hợp báo cáo, thành phẩm và biên bản hoàn thành nhân sự trong phòng đã nộp lên.</div>
                            </div>
                            <button
                              className="btn btn-secondary btn-sm"
                              onClick={() => jumpToWork("dept", deptDetail.manifest.id, "reports")}
                            >
                              Mở đầy đủ (SEO) <ArrowUpRight size={13} />
                            </button>
                          </div>

                          {(deptDetail.employee_reports?.submitted_docs || []).length === 0 ? (
                            <p className="muted">Phòng chưa có tệp báo cáo mới nộp. Khi nhân sự AI chạy xong nhiệm vụ, báo cáo sẽ tự động xuất hiện ngay tại đây.</p>
                          ) : (
                            <div className="list-stack">
                              {(deptDetail.employee_reports?.submitted_docs || []).slice(0, 10).map((doc: any) => (
                                <div className="list-row" key={doc.id}>
                                  <div className="row-head">
                                    <div>
                                      {!doc.is_read && <span className="pill pill-blue" style={{ marginRight: 6 }}>Mới</span>}
                                      <b>{doc.title}</b>
                                      <div className="muted" style={{ fontSize: "0.76rem", marginTop: 2 }}>
                                        Lập bởi: <b>{doc.author_label}</b> · {doc.updated_at}
                                      </div>
                                    </div>
                                    <div className="btn-row" style={{ flexWrap: "nowrap", gap: 5 }}>
                                      <a
                                        className="btn btn-primary btn-sm"
                                        href={`/api/deliverables/export?path=${encodeURIComponent(doc.relative_path)}&format=docs&inline=1`}
                                        target="_blank"
                                        rel="noopener noreferrer"
                                        style={{ textDecoration: "none" }}
                                      >
                                        <Eye size={12} /> Xem
                                      </a>
                                      <a
                                        className="btn btn-secondary btn-sm"
                                        href={`/api/deliverables/export?path=${encodeURIComponent(doc.relative_path)}&format=docx`}
                                      >
                                        <Download size={12} /> Word
                                      </a>
                                      <a
                                        className="btn btn-secondary btn-sm"
                                        href={`/api/deliverables/export?path=${encodeURIComponent(doc.relative_path)}&format=xlsx`}
                                      >
                                        <FileSpreadsheet size={12} /> Excel
                                      </a>
                                      <button
                                        className="btn btn-danger btn-sm"
                                        title="Xóa báo cáo này"
                                        onClick={() => handleDeleteDeptReport(doc)}
                                      >
                                        <Trash2 size={12} /> Xóa
                                      </button>
                                    </div>
                                  </div>
                                </div>
                              ))}
                            </div>
                          )}
                        </div>
                      </>
                    )}
                  </div>
                </div>

                {deptReportPreview && (
                  <div className="modal-backdrop" onClick={() => setDeptReportPreview(null)}>
                    <div className="modal-sheet" style={{ width: "min(960px, calc(100vw - 24px))" }} onClick={(e) => e.stopPropagation()}>
                      <div className="modal-header">
                        <div>
                          <h2 style={{ margin: 0 }}>{deptReportPreview.title || "Văn bản báo cáo"}</h2>
                          <div className="muted" style={{ fontSize: "0.78rem" }}>Bản xem chuẩn Office Docs · có thể tải Word hoặc Excel</div>
                        </div>
                        <div className="btn-row">
                          <a className="btn btn-secondary btn-sm" href={`/api/deliverables/export?path=${encodeURIComponent(deptReportPreview.relative_path)}&format=docx`}>
                            <Download size={12} /> Word
                          </a>
                          <a className="btn btn-secondary btn-sm" href={`/api/deliverables/export?path=${encodeURIComponent(deptReportPreview.relative_path)}&format=xlsx`}>
                            <FileSpreadsheet size={12} /> Excel
                          </a>
                          <button className="btn btn-ghost btn-sm" onClick={() => setDeptReportPreview(null)}><X size={16} /></button>
                        </div>
                      </div>
                      <div className="modal-body" style={{ maxHeight: "74vh", overflowY: "auto" }}>
                        {deptReportPreview.loading ? (
                          <p className="muted">Đang mở nội dung báo cáo...</p>
                        ) : deptReportPreview.docs_html ? (
                          <div className="office-docs-paper" dangerouslySetInnerHTML={{ __html: deptReportPreview.docs_html }} />
                        ) : (
                          <pre style={{ whiteSpace: "pre-wrap", fontSize: "0.84rem" }}>{deptReportPreview.content || ""}</pre>
                        )}
                      </div>
                    </div>
                  </div>
                )}
              </>
            )}

            {deptSubtab === "intervene" && (
              <div className="grid-2">
                <div className="card">
                  <div className="card-head"><h2>Gửi lệnh can thiệp trực tiếp</h2></div>
                  <form className="form-stack" onSubmit={handleInterveneSubmit}>
                    <label>
                      Phòng ban mục tiêu
                      <select value={ivDept} onChange={(e) => { setIvDept(e.target.value); setIvAgent(""); }}>
                        {departments.map((d) => <option key={d.department_id} value={d.department_id}>{d.department_name}</option>)}
                      </select>
                    </label>
                    <label>
                      Nhân sự cụ thể (tùy chọn)
                      <select value={ivAgent} onChange={(e) => setIvAgent(e.target.value)}>
                        <option value="">Toàn bộ Orchestrator phòng</option>
                        {allAgents.filter((a) => a.department_id === ivDept).map((a) => (
                          <option key={a.id} value={a.id}>{a.employee_code} — {a.display_name}</option>
                        ))}
                      </select>
                    </label>
                    <div className="form-row-2">
                      <label>
                        Hành động
                        <select value={ivAction} onChange={(e) => setIvAction(e.target.value)}>
                          <option value="DIRECTIVE">Chỉ thị gấp (Chairman Override)</option>
                          <option value="RUN_DO_SMART_THINGS">Chạy chu trình ngay</option>
                          <option value="PAUSE">Tạm dừng phòng</option>
                          <option value="RESUME">Mở hoạt động lại</option>
                          <option value="AUDIT_NOW">Kiểm toán đột xuất</option>
                        </select>
                      </label>
                      <label>
                        Kênh điều khiển
                        <select value={ivAdapter} onChange={(e) => setIvAdapter(e.target.value)}>
                          <option value="local">Web Local + MySQL</option>
                          <option value="ao">Agent Orchestrator (ao)</option>
                          <option value="paseo">Paseo Daemon</option>
                          <option value="custom_cli">Custom CLI / Webhook</option>
                        </select>
                      </label>
                    </div>
                    <label>
                      Nội dung chỉ đạo
                      <textarea rows={4} required value={ivMessage} onChange={(e) => setIvMessage(e.target.value)} placeholder="Nhập yêu cầu can thiệp..." />
                    </label>
                    <button className="btn btn-primary" type="submit" disabled={busy}>Thực thi ngay</button>
                  </form>
                </div>
                <div className="card">
                  <div className="card-head"><h2>Phản hồi điều phối</h2></div>
                  <div className="terminal-box">{dispatchResult || "Kết quả thực thi và lệnh CLI (ao / paseo) sẽ hiển thị tại đây."}</div>
                </div>
              </div>
            )}

            {deptSubtab === "handoffs" && (
              <div className="card">
                <div className="card-head"><h2>Hợp đồng liên thông phòng ban (CT-01 đến CT-08)</h2></div>
                <div className="desktop-table-only table-wrap">
                  <table>
                    <thead><tr><th>Mã</th><th>Phòng giao</th><th>Phòng nhận</th><th>Quy tắc không dẫm chân</th></tr></thead>
                    <tbody>
                      {(handoffsData?.contracts_meta?.contracts || []).map((c: any) => (
                        <tr key={c.contract_id}>
                          <td><code>{c.contract_id}</code></td>
                          <td><b>{c.from_department}</b></td>
                          <td><b>{c.to_department}</b></td>
                          <td className="muted">{c.no_overlap_rule}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
                <div className="mobile-card-list">
                  {(handoffsData?.contracts_meta?.contracts || []).map((c: any) => (
                    <div key={c.contract_id} className="data-card">
                      <div className="row-head">
                        <code>{c.contract_id}</code>
                        <span className="pill pill-blue">{c.from_department} ➔ {c.to_department}</span>
                      </div>
                      <div className="muted">{c.no_overlap_rule}</div>
                    </div>
                  ))}
                </div>
              </div>
            )}
          </>
        )}

        {/* TAB 7: KNOWLEDGE & BLUEPRINT CLONING */}
        {tab === "knowledge" && (
          <div className="rules-left-scope">
            <div className="segmented-wrap" style={{ marginBottom: 16 }}>
              <div className="segmented">
                <button className={`segmented-btn ${knowSubtab === "rules" ? "active" : ""}`} onClick={() => setKnowSubtab("rules")}>Luật cứng (Rule_for_Agents)</button>
                <button className={`segmented-btn ${knowSubtab === "vision" ? "active" : ""}`} onClick={() => setKnowSubtab("vision")}>Tầm nhìn</button>
                <button className={`segmented-btn ${knowSubtab === "errors" ? "active" : ""}`} onClick={() => setKnowSubtab("errors")}>Lỗi đã chưng cất</button>
                <button className={`segmented-btn ${knowSubtab === "playbooks" ? "active" : ""}`} onClick={() => setKnowSubtab("playbooks")}>Quy trình mẫu</button>
                <button className={`segmented-btn ${knowSubtab === "blueprint" ? "active" : ""}`} onClick={() => setKnowSubtab("blueprint")}>Nhân bản công ty</button>
              </div>
            </div>

            {knowSubtab === "rules" && (
              <RuleHubPanel
                departments={departments}
                onNotify={notify}
                onKnowledgeReload={async () => {
                  await loadKnowledge();
                  await loadAll();
                }}
              />
            )}

            {knowSubtab === "vision" && (
              <div className="card"><pre style={{ whiteSpace: "pre-wrap", fontFamily: "inherit", margin: 0 }}>{knowledgeData?.vision_markdown}</pre></div>
            )}

            {knowSubtab === "errors" && (
              <div className="grid-2">
                <div className="card">
                  <div className="card-head"><h2>Kho lỗi chưng cất (Kế thừa cho công ty mới)</h2></div>
                  <div className="list-stack">
                    {(knowledgeData?.errors_registry?.errors || []).map((e: any) => (
                      <div className="list-row" key={e.id}>
                        <div className="row-head"><b><code>{e.id}</code> {e.title}</b><span className="pill pill-danger">{e.severity}</span></div>
                        <div className="muted">{e.guardrail}</div>
                      </div>
                    ))}
                  </div>
                </div>
                <div className="card">
                  <div className="card-head"><h2>Chưng cất lỗi mới</h2></div>
                  <form className="form-stack" onSubmit={async (ev) => {
                    ev.preventDefault();
                    const r = await fetch("/api/knowledge", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ kind: "error", ...errForm }) }).then((x) => x.json());
                    if (r.ok) { notify(`Đã lưu ${r.item.id}.`); setErrForm({ title: "", department: "orch-ceo", severity: "HIGH", symptom: "", root_cause: "", guardrail: "" }); loadKnowledge(); loadAll(); }
                  }}>
                    <label>Tên lỗi <input required value={errForm.title} onChange={(e) => setErrForm({ ...errForm, title: e.target.value })} /></label>
                    <label>Triệu chứng <textarea rows={2} required value={errForm.symptom} onChange={(e) => setErrForm({ ...errForm, symptom: e.target.value })} /></label>
                    <label>Nguyên nhân gốc <textarea rows={2} required value={errForm.root_cause} onChange={(e) => setErrForm({ ...errForm, root_cause: e.target.value })} /></label>
                    <label>Rào chắn phòng ngừa <textarea rows={2} required value={errForm.guardrail} onChange={(e) => setErrForm({ ...errForm, guardrail: e.target.value })} /></label>
                    <button className="btn btn-primary" type="submit">Lưu vào kho lỗi</button>
                  </form>
                </div>
              </div>
            )}

            {knowSubtab === "playbooks" && (
              <div className="grid-2">
                <div className="card">
                  <div className="card-head"><h2>Quy trình hiệu quả đã chuẩn hóa</h2></div>
                  <div className="list-stack">
                    {(knowledgeData?.playbooks_registry?.playbooks || []).map((p: any) => (
                      <div className="list-row" key={p.id}>
                        <div className="row-head"><b><code>{p.id}</code> {p.name}</b><span className="pill pill-ok">{p.category}</span></div>
                        <div className="muted">{p.summary}</div>
                      </div>
                    ))}
                  </div>
                </div>
                <div className="card">
                  <div className="card-head"><h2>Lưu quy trình mẫu mới</h2></div>
                  <form className="form-stack" onSubmit={async (ev) => {
                    ev.preventDefault();
                    const r = await fetch("/api/knowledge", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ kind: "playbook", ...pbForm }) }).then((x) => x.json());
                    if (r.ok) { notify(`Đã lưu ${r.item.id}.`); setPbForm({ name: "", owner_department: "orch-van-hanh-ho-tro", category: "OPERATIONS", summary: "", expected_impact: "" }); loadKnowledge(); loadAll(); }
                  }}>
                    <label>Tên quy trình <input required value={pbForm.name} onChange={(e) => setPbForm({ ...pbForm, name: e.target.value })} /></label>
                    <label>Tóm tắt cốt lõi <textarea rows={3} required value={pbForm.summary} onChange={(e) => setPbForm({ ...pbForm, summary: e.target.value })} /></label>
                    <label>Hiệu quả kỳ vọng <textarea rows={2} required value={pbForm.expected_impact} onChange={(e) => setPbForm({ ...pbForm, expected_impact: e.target.value })} /></label>
                    <button className="btn btn-primary" type="submit">Lưu quy trình mẫu</button>
                  </form>
                </div>
              </div>
            )}

            {knowSubtab === "blueprint" && (
              <div className="grid-2">
                <div className="card">
                  <div className="card-head"><h2>Nhân bản Công ty Mẫu 1 Người</h2></div>
                  <form className="form-stack" onSubmit={async (e) => {
                    e.preventDefault();
                    if (!bpOutputDir.trim()) { notify("Vui lòng nhập đường dẫn thư mục đích.", true); return; }
                    const r = await fetch("/api/blueprint", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ mode: "generate", company_name: bpName, chairman_name: bpChairman, preset_key: bpPreset, output_dir: bpOutputDir }) }).then((x) => x.json());
                    if (r.ok) { setBpResult(JSON.stringify(r.result, null, 2)); notify(`Đã khởi tạo công ty tại ${r.result.output_dir}`); } else notify(r.error, true);
                  }}>
                    <div className="form-row-2">
                      <label>Tên công ty mới <input required value={bpName} onChange={(e) => setBpName(e.target.value)} /></label>
                      <label>Chủ tịch <input required value={bpChairman} onChange={(e) => setBpChairman(e.target.value)} /></label>
                    </div>
                    <label>
                      Mẫu ngành nghề
                      <select value={bpPreset} onChange={(e) => setBpPreset(e.target.value)}>
                        {Object.entries(presets).map(([key, val]: any) => <option key={key} value={key}>{val.label}</option>)}
                      </select>
                    </label>
                    <label>Thư mục đích <input placeholder="VD: F:\COMPANIES\NEXTAI_STUDIO_02" value={bpOutputDir} onChange={(e) => setBpOutputDir(e.target.value)} /></label>
                    <div className="btn-row">
                      <button type="button" className="btn btn-secondary" onClick={async () => {
                        const r = await fetch("/api/blueprint", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ mode: "preview", company_name: bpName, chairman_name: bpChairman, preset_key: bpPreset }) }).then((x) => x.json());
                        if (r.ok) setBpResult(JSON.stringify(r.result, null, 2));
                      }}>Xem trước cấu trúc</button>
                      <button type="submit" className="btn btn-primary">Khởi tạo công ty mới</button>
                    </div>
                  </form>
                </div>
                <div className="card">
                  <div className="card-head"><h2>Bản thiết kế nhân bản</h2></div>
                  <div className="terminal-box">{bpResult || "Bấm Xem trước cấu trúc để kiểm tra phòng ban và tri thức kế thừa."}</div>
                </div>
              </div>
            )}
          </div>
        )}

        {/* TAB: PASEO-STYLE SYSTEM SETTINGS */}
        {tab === "settings" && (
          <SystemSettingsPanel onNotify={notify} onNavigatePath={navigatePath} />
        )}
      </main>

      {/* POPUP 1: ĐĂNG NHẬP AUTHENTICATION URL (OAUTH) HOẶC CẬP NHẬT API KEY */}
      {keyFixProvider && (
        <div className="modal-backdrop" onClick={() => setKeyFixProvider(null)}>
          <div className="modal-sheet" onClick={(e) => e.stopPropagation()}>
            <div className="modal-header">
              <h2>Kết nối {keyFixProvider.provider_name} (Auth URL hoặc API Key)</h2>
              <button className="btn btn-ghost btn-sm" onClick={() => setKeyFixProvider(null)}><X size={16} /></button>
            </div>
            <form onSubmit={handleUpdateProviderKey}>
              <div className="modal-body form-stack">
                <div className="muted">
                  Trạng thái hiện tại: <b>{PROVIDER_STATE_META[keyFixProvider.status]?.label || keyFixProvider.status}</b> · Ảnh hưởng <b>{keyFixProvider.affected_agents_count} nhân sự AI</b>.
                </div>

                {/* CÁCH 1: ĐĂNG NHẬP QUA LINK AUTHENTICATION URL (KHÔNG CẦN API KEY) */}
                <div className="data-card" style={{ background: "#f0fdf4", borderColor: "#86efac" }}>
                  <div style={{ fontWeight: 700, fontSize: "0.88rem", color: "#09090b" }}>
                    Cách 1: Đăng nhập bằng Link Authentication URL (Không cần API Key)
                  </div>
                  <label>
                    Authentication URL / Cổng đăng nhập
                    <input
                      type="url"
                      placeholder="https://..."
                      value={customAuthUrl || keyFixProvider.auth_login_url || ""}
                      onChange={(e) => setCustomAuthUrl(e.target.value)}
                    />
                  </label>
                  <div className="btn-row">
                    {(customAuthUrl || keyFixProvider.auth_login_url) && (
                      <a
                        className="btn btn-secondary btn-sm"
                        href={customAuthUrl || keyFixProvider.auth_login_url}
                        target="_blank"
                        rel="noreferrer"
                        style={{ textDecoration: "none" }}
                      >
                        <ExternalLink size={13} /> Mở Link Authentication URL
                      </a>
                    )}
                    <button
                      type="button"
                      className="btn btn-active-ok btn-sm"
                      disabled={busy}
                      onClick={() =>
                        handleConnectOAuthUrl(
                          keyFixProvider.provider_id,
                          customAuthUrl || keyFixProvider.auth_login_url || ""
                        )
                      }
                    >
                      <Check size={13} /> Đã đăng nhập Auth URL (Bật LIVE)
                    </button>
                  </div>
                </div>

                {/* CÁCH 2: HOẶC NHẬP API KEY TRUYỀN THỐNG */}
                <div className="terminal-box" style={{ minHeight: "auto", padding: "10px 12px" }}>
                  Lệnh / Hướng dẫn CLI: {keyFixProvider.reauth_command}
                </div>
                <label>
                  Cách 2: Hoặc nhập API Key cho <code>{keyFixProvider.env_key}</code> (tùy chọn — lưu tại .env.local)
                  <input type="password" required placeholder="Dán API Key mới tại đây..." value={newKeyValue} onChange={(e) => setNewKeyValue(e.target.value)} />
                </label>
                {keyFixProvider.provider_id === "muse" && (
                  <label>
                    MUSE_API_BASE_URL (tùy chọn)
                    <input placeholder="https://api.muse.ai/v1" value={newBaseUrl} onChange={(e) => setNewBaseUrl(e.target.value)} />
                  </label>
                )}
              </div>
              <div className="modal-footer">
                <button type="button" className="btn btn-ghost" onClick={() => setKeyFixProvider(null)}>Hủy</button>
                <button type="submit" className="btn btn-primary" disabled={busy}>Lưu API Key &amp; Bật LIVE</button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* POPUP 2: CHUYỂN NÓNG DỰ PHÒNG 1-CLICK (EMERGENCY FAILOVER) */}
      {failoverProvider && (
        <div className="modal-backdrop" onClick={() => setFailoverProvider(null)}>
          <div className="modal-sheet" onClick={(e) => e.stopPropagation()}>
            <div className="modal-header">
              <h2>Chuyển nóng dự phòng từ {failoverProvider.provider_name}</h2>
              <button className="btn btn-ghost btn-sm" onClick={() => setFailoverProvider(null)}><X size={16} /></button>
            </div>
            <form onSubmit={handleFailoverSubmit}>
              <div className="modal-body form-stack">
                <div className="muted">
                  Chuyển tức thời toàn bộ <b>{failoverProvider.affected_agents_count} nhân sự AI</b> đang dùng <b>{failoverProvider.provider_name}</b> sang hãng dự phòng để Tập đoàn tiếp tục chạy không gián đoạn.
                </div>
                <div className="form-row-2">
                  <label>
                    Hãng AI dự phòng
                    <select
                      value={failoverTargetProv}
                      onChange={(e) => {
                        const p = e.target.value;
                        const ms = getModelsForProvider(p);
                        setFailoverTargetProv(p);
                        setFailoverTargetModel(ms[0]?.id || "");
                      }}
                    >
                      {providers.filter((p) => p.id !== failoverProvider.provider_id).map((p) => (
                        <option key={p.id} value={p.id}>{p.name}</option>
                      ))}
                    </select>
                  </label>
                  <label>
                    Model dự phòng
                    <select value={failoverTargetModel} onChange={(e) => setFailoverTargetModel(e.target.value)}>
                      {getModelsForProvider(failoverTargetProv).map((m) => (
                        <option key={m.id} value={m.id}>{m.id}</option>
                      ))}
                    </select>
                  </label>
                </div>
              </div>
              <div className="modal-footer">
                <button type="button" className="btn btn-secondary" onClick={() => setFailoverProvider(null)}>Hủy</button>
                <button type="submit" className="btn btn-primary" disabled={busy}>Chuyển nóng {failoverProvider.affected_agents_count} nhân sự ngay</button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* POPUP 3: PHÒNG NHÂN SỰ — SỬA HỒ SƠ / ĐẶT TÊN / BỔ NHIỆM / ĐIỀU CHUYỂN */}
      {editingAgent && (
        <div className="modal-backdrop" onClick={() => setEditingAgent(null)}>
          <div className="modal-sheet" onClick={(e) => e.stopPropagation()}>
            <div className="modal-header">
              <h2>Hồ sơ nhân sự {editingAgent.employee_code}</h2>
              <button className="btn btn-ghost btn-sm" onClick={() => setEditingAgent(null)}><X size={16} /></button>
            </div>
            <form onSubmit={handleSaveHrEdit}>
              <div className="modal-body form-stack">
                <div className="form-row-2">
                  <label>Tên nhân sự <input required value={editingAgent.display_name} onChange={(e) => setEditingAgent({ ...editingAgent, display_name: e.target.value })} /></label>
                  <label>Codename <input required value={editingAgent.name} onChange={(e) => setEditingAgent({ ...editingAgent, name: e.target.value })} /></label>
                </div>
                <label>Chức vụ <input required value={editingAgent.job_title} onChange={(e) => setEditingAgent({ ...editingAgent, job_title: e.target.value })} /></label>
                <div className="form-row-2">
                  <label>
                    Cấp bậc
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
                      {departments.map((d) => <option key={d.department_id} value={d.department_id}>{d.department_name}</option>)}
                    </select>
                  </label>
                </div>
                <div className="form-row-2">
                  <label>
                    Nhà cung cấp AI
                    <select
                      value={editingAgent.ai_provider || "google"}
                      onChange={(e) => {
                        const p = e.target.value;
                        const ms = getModelsForProvider(p);
                        setEditingAgent({ ...editingAgent, ai_provider: p, ai_model: ms[0]?.id || "" });
                      }}
                    >
                      {providers.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
                    </select>
                  </label>
                  <label>
                    Model AI
                    <select value={editingAgent.ai_model || ""} onChange={(e) => setEditingAgent({ ...editingAgent, ai_model: e.target.value })}>
                      {getModelsForProvider(editingAgent.ai_provider || "google").map((m) => (
                        <option key={m.id} value={m.id}>{m.id}</option>
                      ))}
                    </select>
                  </label>
                </div>
                <label>
                  Trạng thái Action
                  <select value={editingAgent.work_status} onChange={(e) => setEditingAgent({ ...editingAgent, work_status: e.target.value as WorkStatus })}>
                    <option value="WORKING">Đang làm việc</option>
                    <option value="IDLE">Chờ việc</option>
                    <option value="ON_BREAK">Đang nghỉ</option>
                    <option value="OFFLINE">Ngoại tuyến</option>
                    <option value="PAUSED">Tạm dừng</option>
                  </select>
                </label>
                <label>Công việc hiện tại <textarea rows={2} value={editingAgent.current_task} onChange={(e) => setEditingAgent({ ...editingAgent, current_task: e.target.value })} /></label>
              </div>
              <div className="modal-footer">
                <button type="button" className="btn btn-secondary" onClick={() => setEditingAgent(null)}>Hủy</button>
                <button type="submit" className="btn btn-primary" disabled={busy}>Lưu thay đổi</button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* POPUP 4: PHÒNG NHÂN SỰ CẤP TRỰC TIẾP NHÂN SỰ MỚI */}
      {showHireModal && (
        <div className="modal-backdrop" onClick={() => setShowHireModal(false)}>
          <div className="modal-sheet" onClick={(e) => e.stopPropagation()}>
            <div className="modal-header">
              <h2>Phòng Nhân sự — Cấp nhân sự AI mới</h2>
              <button className="btn btn-ghost btn-sm" onClick={() => setShowHireModal(false)}><X size={16} /></button>
            </div>
            <form onSubmit={handleHireSubmit}>
              <div className="modal-body form-stack">
                <label>
                  Phòng tiếp nhận
                  <select value={hireForm.department_id} onChange={(e) => setHireForm({ ...hireForm, department_id: e.target.value })}>
                    {departments.map((d) => <option key={d.department_id} value={d.department_id}>{d.department_name}</option>)}
                  </select>
                </label>
                <div className="form-row-2">
                  <label>Tên nhân sự <input required placeholder="VD: Minh Anh" value={hireForm.display_name} onChange={(e) => setHireForm({ ...hireForm, display_name: e.target.value })} /></label>
                  <label>Codename <input required placeholder="VD: TikTok_Live_Bot" value={hireForm.codename} onChange={(e) => setHireForm({ ...hireForm, codename: e.target.value })} /></label>
                </div>
                <label>Chức vụ bổ nhiệm <input required value={hireForm.job_title} onChange={(e) => setHireForm({ ...hireForm, job_title: e.target.value })} /></label>
                <div className="form-row-2">
                  <label>
                    Nhà cung cấp AI
                    <select value={hireForm.ai_provider} onChange={(e) => { const p = e.target.value; setHireForm({ ...hireForm, ai_provider: p, ai_model: getModelsForProvider(p)[0]?.id || "" }); }}>
                      {providers.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
                    </select>
                  </label>
                  <label>
                    Model AI
                    <select value={hireForm.ai_model} onChange={(e) => setHireForm({ ...hireForm, ai_model: e.target.value })}>
                      {getModelsForProvider(hireForm.ai_provider).map((m) => <option key={m.id} value={m.id}>{m.id}</option>)}
                    </select>
                  </label>
                </div>
                <label>Nhiệm vụ ban đầu <textarea rows={2} required value={hireForm.task} onChange={(e) => setHireForm({ ...hireForm, task: e.target.value })} /></label>
              </div>
              <div className="modal-footer">
                <button type="button" className="btn btn-secondary" onClick={() => setShowHireModal(false)}>Hủy</button>
                <button type="submit" className="btn btn-primary" disabled={busy}>Cấp mã NV &amp; Tuyển mới</button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* POPUP 5: PHÒNG BAN GỬI PHIẾU YÊU CẦU NHÂN SỰ */}
      {showReqModal && (
        <div className="modal-backdrop" onClick={() => setShowReqModal(false)}>
          <div className="modal-sheet" onClick={(e) => e.stopPropagation()}>
            <div className="modal-header">
              <h2>Gửi phiếu yêu cầu nhân sự sang Phòng Nhân sự</h2>
              <button className="btn btn-ghost btn-sm" onClick={() => setShowReqModal(false)}><X size={16} /></button>
            </div>
            <form onSubmit={handleSubmitRequisition}>
              <div className="modal-body form-stack">
                <div className="form-row-2">
                  <label>
                    Loại yêu cầu
                    <select value={reqForm.request_type} onChange={(e) => setReqForm({ ...reqForm, request_type: e.target.value as RequisitionType })}>
                      <option value="REQUEST_HIRE">Xin cấp nhân sự AI mới</option>
                      <option value="REQUEST_PROMOTE">Xin bổ nhiệm / đổi Model</option>
                      <option value="REQUEST_TRANSFER">Xin điều chuyển phòng</option>
                    </select>
                  </label>
                  <label>
                    Phòng gửi yêu cầu
                    <select value={reqForm.requesting_department} onChange={(e) => setReqForm({ ...reqForm, requesting_department: e.target.value, target_department: e.target.value })}>
                      {departments.map((d) => <option key={d.department_id} value={d.department_id}>{d.department_name}</option>)}
                    </select>
                  </label>
                </div>
                <label>Chức vụ đề xuất <input required value={reqForm.requested_job_title} onChange={(e) => setReqForm({ ...reqForm, requested_job_title: e.target.value })} /></label>
                <div className="form-row-2">
                  <label>
                    Hãng AI đề xuất
                    <select value={reqForm.preferred_provider} onChange={(e) => { const p = e.target.value; setReqForm({ ...reqForm, preferred_provider: p, preferred_model: getModelsForProvider(p)[0]?.id || "" }); }}>
                      {providers.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
                    </select>
                  </label>
                  <label>
                    Model đề xuất
                    <select value={reqForm.preferred_model} onChange={(e) => setReqForm({ ...reqForm, preferred_model: e.target.value })}>
                      {getModelsForProvider(reqForm.preferred_provider).map((m) => <option key={m.id} value={m.id}>{m.id}</option>)}
                    </select>
                  </label>
                </div>
                <label>Lý do / Nhiệm vụ <textarea rows={3} required value={reqForm.justification} onChange={(e) => setReqForm({ ...reqForm, justification: e.target.value })} /></label>
              </div>
              <div className="modal-footer">
                <button type="button" className="btn btn-secondary" onClick={() => setShowReqModal(false)}>Hủy</button>
                <button type="submit" className="btn btn-primary" disabled={busy}>Gửi sang Phòng Nhân sự</button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* POPUP 6: PHÒNG NHÂN SỰ DUYỆT & CẤP PHÁT THEO PHIẾU */}
      {fulfillingReq && (
        <div className="modal-backdrop" onClick={() => setFulfillingReq(null)}>
          <div className="modal-sheet" onClick={(e) => e.stopPropagation()}>
            <div className="modal-header">
              <h2>Cấp phát nhân sự cho phiếu {fulfillingReq.req_id}</h2>
              <button className="btn btn-ghost btn-sm" onClick={() => setFulfillingReq(null)}><X size={16} /></button>
            </div>
            <form onSubmit={(e) => { e.preventDefault(); handleProcessRequisition(fulfillingReq.req_id, "FULFILL"); }}>
              <div className="modal-body form-stack">
                <div className="muted">Phòng yêu cầu: <b>{fulfillingReq.requesting_department}</b> — {fulfillingReq.justification}</div>
                <div className="form-row-2">
                  <label>Đặt tên nhân sự <input required placeholder="VD: Thiên Ân" value={fulfillForm.display_name} onChange={(e) => setFulfillForm({ ...fulfillForm, display_name: e.target.value })} /></label>
                  <label>Codename <input required value={fulfillForm.codename} onChange={(e) => setFulfillForm({ ...fulfillForm, codename: e.target.value })} /></label>
                </div>
                <div className="form-row-2">
                  <label>Chức vụ bổ nhiệm <input required value={fulfillForm.job_title} onChange={(e) => setFulfillForm({ ...fulfillForm, job_title: e.target.value })} /></label>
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
                    Gán hãng AI
                    <select value={fulfillForm.ai_provider} onChange={(e) => { const p = e.target.value; setFulfillForm({ ...fulfillForm, ai_provider: p, ai_model: getModelsForProvider(p)[0]?.id || "" }); }}>
                      {providers.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
                    </select>
                  </label>
                  <label>
                    Gán Model AI
                    <select value={fulfillForm.ai_model} onChange={(e) => setFulfillForm({ ...fulfillForm, ai_model: e.target.value })}>
                      {getModelsForProvider(fulfillForm.ai_provider).map((m) => <option key={m.id} value={m.id}>{m.id}</option>)}
                    </select>
                  </label>
                </div>
                <label>Ghi chú quyết định <input value={fulfillForm.hr_note} onChange={(e) => setFulfillForm({ ...fulfillForm, hr_note: e.target.value })} /></label>
              </div>
              <div className="modal-footer">
                <button type="button" className="btn btn-secondary" onClick={() => setFulfillingReq(null)}>Hủy</button>
                <button type="submit" className="btn btn-primary" disabled={busy}>Cấp mã NV &amp; Bàn giao</button>
              </div>
            </form>
          </div>
        </div>
      )}
      {/* FIXED iOS BOTTOM TAB BAR (< 1024px) WITH SEO SLUG LINKS */}
      <nav className="mobile-bottom-nav" aria-label="Điều hướng nhanh">
        <Link href={ROUTE_BY_TAB.overview.href} className={`bottom-tab ${tab === "overview" ? "active" : ""}`}>
          <LayoutDashboard size={20} />
          <span>Tổng quan</span>
        </Link>
        <Link href={ROUTE_BY_TAB.work.href} className={`bottom-tab ${tab === "work" ? "active" : ""}`}>
          <ClipboardList size={20} />
          <span>Giao việc</span>
          {workIssuesCount > 0 && <span className="bottom-tab-count">{workIssuesCount}</span>}
        </Link>
        <Link href={ROUTE_BY_TAB.deliverables.href} className={`bottom-tab ${tab === "deliverables" ? "active" : ""}`}>
          <FileCheck2 size={20} />
          <span>Báo cáo</span>
          {unreadReportsCount > 0 && <span className="bottom-tab-count">{unreadReportsCount}</span>}
        </Link>
        <Link href={ROUTE_BY_TAB.action.href} className={`bottom-tab ${tab === "action" ? "active" : ""}`}>
          <Activity size={20} />
          <span>Action</span>
        </Link>
        <button className={`bottom-tab ${["businessdata", "resources", "autonomy", "keys", "office3d", "hr", "departments", "knowledge"].includes(tab) ? "active" : ""}`} onClick={() => setMobileDrawerOpen(true)}>
          <Menu size={20} />
          <span>Thêm</span>
          {(criticalProviders.length > 0 || pendingReqs.length > 0) && (
            <span className="bottom-tab-count">{criticalProviders.length || pendingReqs.length}</span>
          )}
        </button>
      </nav>
    </div>
  );
}
