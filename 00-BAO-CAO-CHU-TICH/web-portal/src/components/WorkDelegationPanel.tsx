"use client";

import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import {
  AlertTriangle,
  ArrowLeft,
  ArrowUpRight,
  CalendarClock,
  Check,
  CheckCircle2,
  ChevronRight,
  ClipboardList,
  Clock,
  Copy,
  Download,
  Eye,
  FileSpreadsheet,
  FileText,
  FolderOpen,
  Pencil,
  Play,
  Plus,
  Repeat,
  ShieldAlert,
  Trash2,
  UserCheck,
  Users,
  Wrench,
  X,
} from "lucide-react";
import type { AgentRecord, DepartmentSummary } from "@/lib/types";
import type {
  AgentTask,
  AgentTaskStatus,
  CeoAssignment,
  CeoAssignmentStatus,
  ChairmanRequest,
  TaskFrequency,
} from "@/lib/work-service";
import AdsWatchdogPanel from "./AdsWatchdogPanel";
import CeoChatCommandBox from "./CeoChatCommandBox";
import {
  buildDeptSeoSlug,
  buildWorkAgentLeafPath,
  buildWorkCeoAsgPath,
  buildWorkCeoPath,
  buildWorkChairmanReqPath,
  buildWorkDeptPath,
  buildWorkTaskLeafPath,
  slugifyVietnamese,
  type ParsedPortalRoute,
} from "@/lib/seo-routes";

interface WorkDelegationPanelProps {
  departments: DepartmentSummary[];
  allAgents: AgentRecord[];
  initialDeptId?: string;
  initialSubView?: "ceo" | "dept";
  routeState?: ParsedPortalRoute;
  onNavigatePath?: (href: string) => void;
  onNotify: (msg: string, err?: boolean) => void;
  onDataChanged: () => Promise<void>;
}

const CEO_STATUS_META: Record<CeoAssignmentStatus, { label: string; cls: string; bar: string }> = {
  NOT_STARTED: { label: "Chưa bắt đầu", cls: "pill", bar: "" },
  IN_PROGRESS: { label: "Đang mở · Chờ chạy", cls: "pill", bar: "" },
  COMPLETED: { label: "Hoàn thành", cls: "pill-ok", bar: "is-ok" },
  DELAYED: { label: "Chậm tiến độ", cls: "pill-warn", bar: "is-warn" },
  BLOCKED_ISSUE: { label: "Có sự cố chặn", cls: "pill-danger", bar: "is-danger" },
  ESCALATED_TO_CHAIRMAN: { label: "Đã báo Chủ tịch", cls: "pill-danger", bar: "is-danger" },
};

const TASK_STATUS_META: Record<AgentTaskStatus, { label: string; cls: string; bar: string }> = {
  TODO: { label: "Chờ thực hiện", cls: "pill", bar: "" },
  IN_PROGRESS: { label: "Chờ chạy tiếp", cls: "pill", bar: "" },
  COMPLETED: { label: "Đã xử lý xong", cls: "pill-ok", bar: "is-ok" },
  DELAYED: { label: "Chậm tiến độ", cls: "pill-warn", bar: "is-warn" },
  AGENT_ERROR: { label: "Agent bị lỗi", cls: "pill-danger", bar: "is-danger" },
  CANNOT_HANDLE: { label: "Không làm được", cls: "pill-danger", bar: "is-danger" },
  DIRECTOR_RESOLVED: { label: "Giám đốc đã xử lý", cls: "pill-ok", bar: "is-ok" },
  ESCALATED_TO_CEO: { label: "Đã đẩy cấp trên", cls: "pill-danger", bar: "is-danger" },
};

function resolveHonestTaskMeta(t: AgentTask): { label: string; cls: string; bar: string } {
  if (t.is_live_running) {
    return { label: "● Đang chạy thực tế", cls: "pill-ok", bar: "" };
  }
  if (t.status === "IN_PROGRESS") {
    return t.progress_pct > 0
      ? { label: "Chờ chạy tiếp", cls: "pill", bar: "" }
      : { label: "Chờ thực hiện", cls: "pill", bar: "" };
  }
  return TASK_STATUS_META[t.status] || TASK_STATUS_META.TODO;
}

const PRIORITY_META: Record<string, { label: string; cls: string }> = {
  URGENT: { label: "Khẩn cấp", cls: "pill-danger" },
  HIGH: { label: "Cao", cls: "pill-warn" },
  MEDIUM: { label: "Trung bình", cls: "pill" },
  LOW: { label: "Thấp", cls: "pill" },
};

function isTaskIssue(st: AgentTaskStatus): boolean {
  return st === "DELAYED" || st === "AGENT_ERROR" || st === "CANNOT_HANDLE";
}

export default function WorkDelegationPanel({
  departments,
  allAgents,
  initialDeptId = "orch-marketing",
  initialSubView = "ceo",
  routeState,
  onNavigatePath,
  onNotify,
  onDataChanged,
}: WorkDelegationPanelProps) {
  const [subView, setSubView] = useState<"ceo" | "dept">(routeState?.workSubView || initialSubView);
  const [selectedDeptId, setSelectedDeptId] = useState<string>(initialDeptId);
  const [deptSubView, setDeptSubView] = useState<"tasks" | "reports">(routeState?.workDeptView || "tasks");
  const [activeChairmanReqSlug, setActiveChairmanReqSlug] = useState<string>(routeState?.workChairmanReqSlug || "");
  const [activeCeoAsgSlug, setActiveCeoAsgSlug] = useState<string>(routeState?.workCeoAsgSlug || "");
  const [activeTaskSlug, setActiveTaskSlug] = useState<string>(routeState?.workTaskSlug || "");
  const [activeAgentSlug, setActiveAgentSlug] = useState<string>(routeState?.workAgentSlug || "");
  const [busy, setBusy] = useState(false);

  // CEO Board state
  const [chairmanReqs, setChairmanReqs] = useState<ChairmanRequest[]>([]);
  const [ceoAssignments, setCeoAssignments] = useState<CeoAssignment[]>([]);
  const [allIssues, setAllIssues] = useState<AgentTask[]>([]);
  const [issuesByDept, setIssuesByDept] = useState<Record<string, number>>({});
  const [totalIssues, setTotalIssues] = useState(0);
  const [ceoPolicy, setCeoPolicy] = useState<any>(null);
  const [effectiveCeoBrain, setEffectiveCeoBrain] = useState<{ provider: string; model: string } | null>(null);

  // Department Agent Tasks & Employee Reports state
  const [deptTasks, setDeptTasks] = useState<AgentTask[]>([]);
  const [deptIssueTasks, setDeptIssueTasks] = useState<AgentTask[]>([]);
  const [deptSummary, setDeptSummary] = useState<any>(null);
  const [deptName, setDeptName] = useState("");
  const [deptEmployeeReports, setDeptEmployeeReports] = useState<any>(null);
  const [viewingArtifact, setViewingArtifact] = useState<any>(null);
  const [freqFilter, setFreqFilter] = useState<"ALL" | "ONE_TIME" | "DAILY_RECURRING" | "ISSUES">("ALL");
  const [taskSearch, setTaskSearch] = useState("");

  // Popups
  const [showChairmanReqModal, setShowChairmanReqModal] = useState(false);
  const [editingChairmanReq, setEditingChairmanReq] = useState<ChairmanRequest | null>(null);
  const [showCeoAssignModal, setShowCeoAssignModal] = useState(false);
  const [editingCeoAsg, setEditingCeoAsg] = useState<CeoAssignment | null>(null);
  const [showAgentTaskModal, setShowAgentTaskModal] = useState(false);
  const [editingAgentTask, setEditingAgentTask] = useState<AgentTask | null>(null);
  const [statusModalTask, setStatusModalTask] = useState<AgentTask | null>(null);
  const [directorModalTask, setDirectorModalTask] = useState<AgentTask | null>(null);

  // Forms
  const [chReqForm, setChReqForm] = useState({
    title: "",
    description: "",
    priority: "HIGH" as "LOW" | "MEDIUM" | "HIGH" | "URGENT",
    deadline: "2026-12-25",
    auto_assign_departments: ["orch-marketing", "orch-san-pham-cong-nghe"] as string[],
    auto_cascade_to_agents: true,
  });

  const [ceoAsgForm, setCeoAsgForm] = useState({
    chairman_request_id: "",
    department_id: "orch-marketing",
    title: "",
    description: "",
    priority: "HIGH" as "LOW" | "MEDIUM" | "HIGH" | "URGENT",
    deadline: "2026-12-20",
  });

  const [agentTaskForm, setAgentTaskForm] = useState({
    agent_id: "",
    ceo_assignment_id: "",
    title: "",
    description: "",
    task_type: "ONE_TIME" as TaskFrequency,
    schedule_label: "Hằng ngày · 09:00",
    priority: "MEDIUM" as "LOW" | "MEDIUM" | "HIGH" | "URGENT",
    deadline: "2026-12-15",
  });

  const [statusUpdateForm, setStatusUpdateForm] = useState({
    status: "IN_PROGRESS" as AgentTaskStatus,
    progress_pct: 50,
    issue_reason: "",
  });

  const [directorForm, setDirectorForm] = useState({
    mode: "DIRECTOR_RESOLVE" as "DIRECTOR_RESOLVE" | "REASSIGN_AGENT" | "ESCALATE_UP",
    new_agent_id: "",
    escalate_to: "CEO" as "CEO" | "CHAIRMAN",
    note: "",
  });

  // Sync hierarchical Cha -> Con -> Lá routeState into local panel state
  useEffect(() => {
    if (!routeState || routeState.tab !== "work") return;
    if (routeState.workSubView) setSubView(routeState.workSubView);
    if (routeState.workDeptView) setDeptSubView(routeState.workDeptView);
    setActiveChairmanReqSlug(routeState.workChairmanReqSlug || "");
    setActiveCeoAsgSlug(routeState.workCeoAsgSlug || "");
    setActiveTaskSlug(routeState.workTaskSlug || "");
    setActiveAgentSlug(routeState.workAgentSlug || "");
    if (routeState.workDeptSlug && departments.length > 0) {
      const targetSlug = routeState.workDeptSlug.toLowerCase();
      const matched = departments.find(
        (d) =>
          buildDeptSeoSlug(d.department_name) === targetSlug ||
          slugifyVietnamese(d.department_id) === targetSlug ||
          d.department_id.toLowerCase() === targetSlug
      );
      if (matched) setSelectedDeptId(matched.department_id);
    }
  }, [routeState, departments]);

  useEffect(() => {
    if (!routeState?.workDeptSlug) setSelectedDeptId(initialDeptId);
  }, [initialDeptId, routeState?.workDeptSlug]);

  useEffect(() => {
    if (!routeState?.workSubView) setSubView(initialSubView);
  }, [initialSubView, routeState?.workSubView]);

  const loadCeoBoard = useCallback(async () => {
    try {
      const res = await fetch("/api/work/ceo", { cache: "no-store" }).then((r) => r.json());
      if (res.ok) {
        setChairmanReqs(res.chairman_requests || []);
        setCeoAssignments(res.ceo_assignments || []);
        setAllIssues(res.all_issues || []);
        setIssuesByDept(res.all_issues_summary?.by_department || {});
        setTotalIssues(res.all_issues_summary?.total_issues || 0);
        if (res.ceo_dispatch_policy) setCeoPolicy(res.ceo_dispatch_policy);
        if (res.effective_ceo_brain) setEffectiveCeoBrain(res.effective_ceo_brain);
      }
    } catch {}
  }, []);

  const loadDeptBoard = useCallback(async (deptId: string) => {
    try {
      const res = await fetch(`/api/work/department/${encodeURIComponent(deptId)}`, { cache: "no-store" }).then((r) => r.json());
      if (res.ok) {
        setDeptTasks(res.tasks || []);
        setDeptIssueTasks(res.issue_tasks || []);
        setDeptSummary(res.summary || null);
        setDeptName(res.department_name || deptId);
        setDeptEmployeeReports(res.employee_reports || null);
      }
    } catch {}
  }, []);

  const openArtifactPreview = useCallback(
    async (relativePath: string, titleHint = "") => {
      if (!relativePath) return;
      setViewingArtifact({ loading: true, title: titleHint || relativePath, relative_path: relativePath });
      try {
        const res = await fetch(`/api/deliverables?path=${encodeURIComponent(relativePath)}`, { cache: "no-store" }).then((r) =>
          r.json()
        );
        if (!res.ok) throw new Error(res.error);
        setViewingArtifact({ ...res.file, title: titleHint || res.file.filename, loading: false });
        await loadDeptBoard(selectedDeptId);
        await onDataChanged();
      } catch (err: any) {
        onNotify(err?.message || "Không mở được tệp báo cáo", true);
        setViewingArtifact(null);
      }
    },
    [loadDeptBoard, onDataChanged, onNotify, selectedDeptId]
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
        onNotify(`Đã xóa báo cáo "${label}".`);
        if (viewingArtifact?.relative_path === doc.relative_path) setViewingArtifact(null);
        await loadDeptBoard(selectedDeptId);
        await onDataChanged();
      } catch (err: any) {
        onNotify(err?.message || "Lỗi xóa báo cáo", true);
      }
    },
    [loadDeptBoard, onDataChanged, onNotify, selectedDeptId, viewingArtifact]
  );

  const handleDeletePostTaskLog = useCallback(
    async (lg: any) => {
      if (!selectedDeptId) return;
      const label = lg?.task_id || lg?.record_id || "mục hậu kiểm này";
      if (!window.confirm(`Xác nhận xóa mục hậu kiểm "${label}"?`)) return;
      try {
        const res = await fetch("/api/rules", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            action: "DELETE_POST_TASK_LOG",
            department_id: selectedDeptId,
            record_id: lg?.record_id || "",
            task_id: lg?.task_id || "",
            timestamp: lg?.timestamp || "",
          }),
        }).then((r) => r.json());
        if (!res.ok) throw new Error(res.error || "Không xóa được mục hậu kiểm.");
        onNotify(`Đã xóa mục hậu kiểm "${label}".`);
        await loadDeptBoard(selectedDeptId);
        await onDataChanged();
      } catch (err: any) {
        onNotify(err?.message || "Lỗi xóa mục hậu kiểm", true);
      }
    },
    [loadDeptBoard, onDataChanged, onNotify, selectedDeptId]
  );

  const handleClearAllPostTaskLogs = useCallback(async () => {
    if (!selectedDeptId) return;
    if (!window.confirm("Xác nhận xóa toàn bộ danh sách Hậu kiểm 6 mục của phòng này?")) return;
    try {
      const res = await fetch("/api/rules", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "CLEAR_POST_TASK_LOGS",
          department_id: selectedDeptId,
        }),
      }).then((r) => r.json());
      if (!res.ok) throw new Error(res.error || "Không xóa được danh sách hậu kiểm.");
      onNotify(`Đã xóa ${res.removed_count ?? 0} mục hậu kiểm.`);
      await loadDeptBoard(selectedDeptId);
      await onDataChanged();
    } catch (err: any) {
      onNotify(err?.message || "Lỗi xóa danh sách hậu kiểm", true);
    }
  }, [loadDeptBoard, onDataChanged, onNotify, selectedDeptId]);

  useEffect(() => {
    loadCeoBoard();
  }, [loadCeoBoard]);

  useEffect(() => {
    if (selectedDeptId) loadDeptBoard(selectedDeptId);
  }, [selectedDeptId, loadDeptBoard]);

  // Escape key closes popups
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      setShowChairmanReqModal(false);
      setEditingChairmanReq(null);
      setShowCeoAssignModal(false);
      setEditingCeoAsg(null);
      setShowAgentTaskModal(false);
      setEditingAgentTask(null);
      setStatusModalTask(null);
      setDirectorModalTask(null);
      setViewingArtifact(null);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  const selectedDeptObj = useMemo(
    () => departments.find((d) => d.department_id === selectedDeptId) || departments[0],
    [departments, selectedDeptId]
  );

  const selectedDeptDisplayName = deptName || selectedDeptObj?.department_name || selectedDeptId;

  const deptAgents = useMemo(
    () => allAgents.filter((a) => a.department_id === selectedDeptId),
    [allAgents, selectedDeptId]
  );

  const deptCeoAssignments = useMemo(
    () => ceoAssignments.filter((a) => a.department_id === selectedDeptId),
    [ceoAssignments, selectedDeptId]
  );

  // Resolve Leaf Entities from Cha -> Con -> Lá slugs
  const activeChairmanReq = useMemo(() => {
    if (!activeChairmanReqSlug) return null;
    const s = activeChairmanReqSlug.toLowerCase();
    return (
      chairmanReqs.find((r) => {
        const idSlug = slugifyVietnamese(r.request_id);
        return s === idSlug || s.startsWith(`${idSlug}-`) || slugifyVietnamese(`${r.request_id}-${r.title}`) === s;
      }) || null
    );
  }, [chairmanReqs, activeChairmanReqSlug]);

  const activeCeoAsg = useMemo(() => {
    if (!activeCeoAsgSlug) return null;
    const s = activeCeoAsgSlug.toLowerCase();
    return (
      ceoAssignments.find((a) => {
        const idSlug = slugifyVietnamese(a.assignment_id);
        return s === idSlug || s.startsWith(`${idSlug}-`) || slugifyVietnamese(`${a.assignment_id}-${a.title}`) === s;
      }) || null
    );
  }, [ceoAssignments, activeCeoAsgSlug]);

  const activeTaskLeaf = useMemo(() => {
    if (!activeTaskSlug) return null;
    const s = activeTaskSlug.toLowerCase();
    return (
      deptTasks.find((t) => {
        const idSlug = slugifyVietnamese(t.task_id);
        return s === idSlug || s.startsWith(`${idSlug}-`) || slugifyVietnamese(`${t.task_id}-${t.title}`) === s;
      }) || null
    );
  }, [deptTasks, activeTaskSlug]);

  const activeAgentLeaf = useMemo(() => {
    if (!activeAgentSlug) return null;
    const s = activeAgentSlug.toLowerCase();
    return (
      deptAgents.find((a) => {
        const codeSlug = slugifyVietnamese(a.employee_code);
        return s === codeSlug || s.startsWith(`${codeSlug}-`) || slugifyVietnamese(`${a.employee_code}-${a.display_name}`) === s;
      }) || null
    );
  }, [deptAgents, activeAgentSlug]);

  const filteredDeptTasks = useMemo(() => {
    return deptTasks.filter((t) => {
      if (activeAgentLeaf && t.agent_id !== activeAgentLeaf.id) return false;
      if (freqFilter === "ONE_TIME" && t.task_type !== "ONE_TIME") return false;
      if (freqFilter === "DAILY_RECURRING" && t.task_type !== "DAILY_RECURRING") return false;
      if (freqFilter === "ISSUES" && !isTaskIssue(t.status) && t.status !== "ESCALATED_TO_CEO") return false;
      if (taskSearch.trim()) {
        const q = taskSearch.toLowerCase();
        if (!`${t.task_id} ${t.title} ${t.agent_display_name} ${t.employee_code} ${t.issue_reason}`.toLowerCase().includes(q)) {
          return false;
        }
      }
      return true;
    });
  }, [deptTasks, activeAgentLeaf, freqFilter, taskSearch]);

  const avgCeoProgress = useMemo(() => {
    if (ceoAssignments.length === 0) return 0;
    return Math.round(ceoAssignments.reduce((acc, x) => acc + (x.progress_pct || 0), 0) / ceoAssignments.length);
  }, [ceoAssignments]);

  // Hierarchical URL navigation helpers (Cha -> Con -> Lá)
  const navWork = useCallback(
    (href: string) => {
      if (onNavigatePath) onNavigatePath(href);
    },
    [onNavigatePath]
  );

  const switchToCeoView = () => {
    setSubView("ceo");
    setActiveChairmanReqSlug("");
    setActiveCeoAsgSlug("");
    navWork(buildWorkCeoPath());
  };

  const openChairmanReqLeaf = (r: ChairmanRequest) => {
    const href = buildWorkChairmanReqPath(r.request_id, r.title);
    setSubView("ceo");
    setActiveCeoAsgSlug("");
    setActiveChairmanReqSlug(href.split("/").pop() || "");
    navWork(href);
  };

  const openCeoAsgLeaf = (a: CeoAssignment) => {
    const href = buildWorkCeoAsgPath(a.assignment_id, a.title);
    setSubView("ceo");
    setActiveChairmanReqSlug("");
    setActiveCeoAsgSlug(href.split("/").pop() || "");
    navWork(href);
  };

  const jumpToDeptBoard = (deptId: string, onlyIssues = false, view: "tasks" | "reports" = "tasks") => {
    const targetDept = departments.find((d) => d.department_id === deptId);
    setSelectedDeptId(deptId);
    setFreqFilter(onlyIssues ? "ISSUES" : "ALL");
    setDeptSubView(view);
    setActiveTaskSlug("");
    setActiveAgentSlug("");
    setSubView("dept");
    navWork(buildWorkDeptPath(targetDept?.department_name || deptId, view));
  };

  const openTaskLeaf = (t: AgentTask) => {
    const href = buildWorkTaskLeafPath(selectedDeptDisplayName, t.task_id, t.title);
    setSubView("dept");
    setDeptSubView("tasks");
    setActiveAgentSlug("");
    setActiveTaskSlug(href.split("/").pop() || "");
    navWork(href);
  };

  const openAgentLeaf = (employeeCode: string, displayName: string) => {
    const href = buildWorkAgentLeafPath(selectedDeptDisplayName, employeeCode, displayName);
    setSubView("dept");
    setDeptSubView("tasks");
    setActiveTaskSlug("");
    setActiveAgentSlug(href.split("/").pop() || "");
    navWork(href);
  };

  const currentCanonicalSlug = useMemo(() => {
    if (subView === "ceo") {
      if (activeChairmanReq) return buildWorkChairmanReqPath(activeChairmanReq.request_id, activeChairmanReq.title);
      if (activeCeoAsg) return buildWorkCeoAsgPath(activeCeoAsg.assignment_id, activeCeoAsg.title);
      return buildWorkCeoPath();
    }
    if (deptSubView === "reports") return buildWorkDeptPath(selectedDeptDisplayName, "reports");
    if (activeTaskLeaf) return buildWorkTaskLeafPath(selectedDeptDisplayName, activeTaskLeaf.task_id, activeTaskLeaf.title);
    if (activeAgentLeaf) return buildWorkAgentLeafPath(selectedDeptDisplayName, activeAgentLeaf.employee_code, activeAgentLeaf.display_name);
    return buildWorkDeptPath(selectedDeptDisplayName, "tasks");
  }, [subView, activeChairmanReq, activeCeoAsg, deptSubView, selectedDeptDisplayName, activeTaskLeaf, activeAgentLeaf]);

  const chReqIdemRef = useRef<{ sig: string; key: string } | null>(null);
  const ceoAsgIdemRef = useRef<{ sig: string; key: string } | null>(null);
  const agentTaskIdemRef = useRef<{ sig: string; key: string } | null>(null);
  const cascadeIdemRef = useRef<{ sig: string; key: string } | null>(null);
  const submitLockRef = useRef<boolean>(false);

  const getDraftIdemKey = (ref: React.MutableRefObject<{ sig: string; key: string } | null>, prefix: string, sig: string) => {
    if (!ref.current || ref.current.sig !== sig) {
      ref.current = { sig, key: `${prefix}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}` };
    }
    return ref.current.key;
  };

  // Handlers
  const handleCreateChairmanRequest = async (e: React.FormEvent) => {
    e.preventDefault();
    if (submitLockRef.current) return;
    submitLockRef.current = true;
    setBusy(true);
    try {
      const payload = { kind: "chairman_request", ...chReqForm };
      const idemKey = getDraftIdemKey(chReqIdemRef, "ui-chreq", JSON.stringify(payload));
      const res = await fetch("/api/work/ceo", {
        method: "POST",
        headers: { "Content-Type": "application/json", "Idempotency-Key": idemKey },
        body: JSON.stringify(payload),
      }).then((r) => r.json());
      if (!res.ok) throw new Error(res.error);
      chReqIdemRef.current = null;
      onNotify(
        res.dispatch_summary ||
          `Đã chuyển yêu cầu ${res.request.request_id} tới Phòng CEO` +
            (res.assignments_created?.length ? ` và tự động giao xuống ${res.assignments_created.length} phòng.` : ".")
      );
      setShowChairmanReqModal(false);
      setChReqForm({ ...chReqForm, title: "", description: "" });
      await loadCeoBoard();
      await loadDeptBoard(selectedDeptId);
      await onDataChanged();
    } catch (err: any) {
      onNotify(err?.message || "Lỗi gửi yêu cầu", true);
    } finally {
      submitLockRef.current = false;
      setBusy(false);
    }
  };

  const handleToggleCeoMode = async (nextMode: "SINGLE_CEO_HUB" | "MULTI_MODEL_AUTO_FALLBACK") => {
    setBusy(true);
    try {
      const res = await fetch("/api/routing", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ kind: "ceo_policy", mode: nextMode }),
      }).then((r) => r.json());
      if (!res.ok) throw new Error(res.error);
      await loadCeoBoard();
      onNotify(
        nextMode === "SINGLE_CEO_HUB"
          ? "Đã chuyển sang chế độ 1 CEO gọi phân công toàn Tập đoàn."
          : "Đã chuyển sang chế độ Đa Model theo Setting (thiếu tự lùi về CEO)."
      );
    } catch (err: any) {
      onNotify(err?.message || "Lỗi đổi chế độ CEO", true);
    } finally {
      setBusy(false);
    }
  };

  const handleCeoCascadeToAgents = async (asg: CeoAssignment) => {
    if (submitLockRef.current) return;
    submitLockRef.current = true;
    setBusy(true);
    try {
      const payload = { kind: "ceo_cascade_to_agents", assignment_id: asg.assignment_id };
      const idemKey = getDraftIdemKey(cascadeIdemRef, "ui-cascade", asg.assignment_id);
      const res = await fetch("/api/work/ceo", {
        method: "POST",
        headers: { "Content-Type": "application/json", "Idempotency-Key": idemKey },
        body: JSON.stringify(payload),
      }).then((r) => r.json());
      if (!res.ok) throw new Error(res.error);
      cascadeIdemRef.current = null;
      onNotify(`CEO đã phân công & kích hoạt Agent chạy thật cho phòng ${asg.department_name} (${res.runtime_label}).`);
      await loadCeoBoard();
      await loadDeptBoard(asg.department_id);
      await onDataChanged();
    } catch (err: any) {
      onNotify(err?.message || "Lỗi CEO gọi phân công", true);
    } finally {
      submitLockRef.current = false;
      setBusy(false);
    }
  };

  const handleRunAssignmentNow = async (asg: CeoAssignment) => {
    setBusy(true);
    try {
      const res = await fetch("/api/work/run", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ assignment_id: asg.assignment_id, async: true, execution_engine: "managed_v2" }),
      }).then((r) => r.json());
      if (!res.ok) throw new Error(res.error);
      onNotify(
        res.message ||
          `Đã đưa ${asg.assignment_id} vào Runtime v2${res.run_id ? ` (${res.run_id})` : ""} — tiến độ sẽ tự cập nhật mỗi 4 giây.`
      );
      await loadCeoBoard();
      await loadDeptBoard(asg.department_id);
    } catch (err: any) {
      onNotify(err?.message || "Lỗi khởi chạy Agent", true);
    } finally {
      setBusy(false);
    }
  };

  const handleRunTaskNow = async (t: AgentTask) => {
    setBusy(true);
    try {
      const res = await fetch("/api/work/run", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ task_id: t.task_id, async: true, execution_engine: "managed_v2" }),
      }).then((r) => r.json());
      if (!res.ok) throw new Error(res.error);
      onNotify(
        res.message ||
          `Đã đưa ${t.task_id} vào Runtime v2${res.run_id ? ` (${res.run_id})` : ""} cho ${t.agent_display_name}...`
      );
      await loadDeptBoard(selectedDeptId);
      await loadCeoBoard();
    } catch (err: any) {
      onNotify(err?.message || "Lỗi chạy tác vụ Agent", true);
    } finally {
      setBusy(false);
    }
  };

  // Auto-poll every 4s while any task/assignment is actively QUEUED or RUNNING so Chairman sees live progress (MED-03)
  useEffect(() => {
    const hasRunning =
      deptTasks.some(
        (t) =>
          (t.execution_stage === "RUNNING" || t.execution_stage === "QUEUED") &&
          t.status !== "COMPLETED" &&
          t.status !== "DIRECTOR_RESOLVED"
      ) ||
      ceoAssignments.some(
        (a) => (a.description || "").includes("[Đang chạy RUNNING") || (a.description || "").includes("[Hàng đợi QUEUED")
      );
    if (!hasRunning) return;
    const timer = setInterval(() => {
      loadCeoBoard();
      loadDeptBoard(selectedDeptId);
    }, 4000);
    return () => clearInterval(timer);
  }, [deptTasks, ceoAssignments, selectedDeptId, loadCeoBoard, loadDeptBoard]);

  const handleCreateCeoAssignment = async (e: React.FormEvent) => {
    e.preventDefault();
    if (submitLockRef.current) return;
    submitLockRef.current = true;
    setBusy(true);
    try {
      const payload = {
        kind: "ceo_assignment",
        ...ceoAsgForm,
        chairman_request_id: ceoAsgForm.chairman_request_id || null,
      };
      const idemKey = getDraftIdemKey(ceoAsgIdemRef, "ui-ceoasg", JSON.stringify(payload));
      const res = await fetch("/api/work/ceo", {
        method: "POST",
        headers: { "Content-Type": "application/json", "Idempotency-Key": idemKey },
        body: JSON.stringify(payload),
      }).then((r) => r.json());
      if (!res.ok) throw new Error(res.error);
      ceoAsgIdemRef.current = null;
      onNotify(`CEO đã phân công ${res.assignment.assignment_id} xuống ${res.assignment.department_name}.`);
      setShowCeoAssignModal(false);
      setCeoAsgForm({ ...ceoAsgForm, title: "", description: "" });
      await loadCeoBoard();
      await onDataChanged();
    } catch (err: any) {
      onNotify(err?.message || "Lỗi CEO phân công", true);
    } finally {
      submitLockRef.current = false;
      setBusy(false);
    }
  };

  const handleSaveChairmanReqEdit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!editingChairmanReq) return;
    setBusy(true);
    try {
      const res = await fetch("/api/work/ceo", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          kind: "chairman_request",
          request_id: editingChairmanReq.request_id,
          title: editingChairmanReq.title,
          description: editingChairmanReq.description,
          priority: editingChairmanReq.priority,
          deadline: editingChairmanReq.deadline,
          status: editingChairmanReq.status,
          progress_pct: editingChairmanReq.progress_pct,
        }),
      }).then((r) => r.json());
      if (!res.ok) throw new Error(res.error);
      onNotify(`Đã lưu chỉnh sửa yêu cầu ${editingChairmanReq.request_id}.`);
      setEditingChairmanReq(null);
      await loadCeoBoard();
      await onDataChanged();
    } catch (err: any) {
      onNotify(err?.message || "Lỗi sửa yêu cầu Chủ tịch", true);
    } finally {
      setBusy(false);
    }
  };

  const handleDeleteChairmanReq = async (reqItem: ChairmanRequest) => {
    const linkedCount = ceoAssignments.filter((a) => a.chairman_request_id === reqItem.request_id).length;
    const msg =
      linkedCount > 0
        ? `Xác nhận XÓA yêu cầu "${reqItem.request_id} — ${reqItem.title}"?\nThao tác này sẽ xóa kèm ${linkedCount} đầu việc CEO & tác vụ Agent liên kết của yêu cầu này.`
        : `Xác nhận XÓA yêu cầu "${reqItem.request_id} — ${reqItem.title}" khỏi bảng tin?`;
    if (typeof window !== "undefined" && !window.confirm(msg)) return;
    setBusy(true);
    try {
      const res = await fetch("/api/work/ceo", {
        method: "DELETE",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ kind: "chairman_request", request_id: reqItem.request_id, cascade: true }),
      }).then((r) => r.json());
      if (!res.ok) throw new Error(res.error);
      onNotify(
        `Đã xóa yêu cầu ${reqItem.request_id}` +
          (res.deleted_assignments?.length ? ` (kèm ${res.deleted_assignments.length} đầu việc phòng, ${res.deleted_tasks?.length || 0} việc Agent).` : ".")
      );
      await loadCeoBoard();
      await loadDeptBoard(selectedDeptId);
      await onDataChanged();
    } catch (err: any) {
      onNotify(err?.message || "Lỗi xóa yêu cầu Chủ tịch", true);
    } finally {
      setBusy(false);
    }
  };

  const handleSaveCeoAssignmentEdit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!editingCeoAsg) return;
    setBusy(true);
    try {
      const res = await fetch("/api/work/ceo", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          kind: "ceo_assignment",
          assignment_id: editingCeoAsg.assignment_id,
          title: editingCeoAsg.title,
          description: editingCeoAsg.description,
          department_id: editingCeoAsg.department_id,
          priority: editingCeoAsg.priority,
          progress_pct: editingCeoAsg.progress_pct,
          status: editingCeoAsg.status,
          deadline: editingCeoAsg.deadline,
          escalation_note: editingCeoAsg.escalation_note,
        }),
      }).then((r) => r.json());
      if (!res.ok) throw new Error(res.error);
      onNotify(`Đã lưu chỉnh sửa đầu việc ${editingCeoAsg.assignment_id} (${editingCeoAsg.progress_pct}%).`);
      setEditingCeoAsg(null);
      await loadCeoBoard();
      await onDataChanged();
    } catch (err: any) {
      onNotify(err?.message || "Lỗi cập nhật đầu việc CEO", true);
    } finally {
      setBusy(false);
    }
  };

  const handleDeleteCeoAsg = async (asg: CeoAssignment) => {
    const msg = `Xác nhận XÓA đầu việc CEO "${asg.assignment_id} — ${asg.title}" (${asg.department_name})?\nCác tác vụ Agent con trực thuộc đầu việc này cũng sẽ được gỡ bỏ khỏi bảng tin.`;
    if (typeof window !== "undefined" && !window.confirm(msg)) return;
    setBusy(true);
    try {
      const res = await fetch("/api/work/ceo", {
        method: "DELETE",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ kind: "ceo_assignment", assignment_id: asg.assignment_id, cascade: true }),
      }).then((r) => r.json());
      if (!res.ok) throw new Error(res.error);
      onNotify(
        `Đã xóa đầu việc ${asg.assignment_id}` +
          (res.deleted_tasks?.length ? ` (kèm ${res.deleted_tasks.length} nhiệm vụ Agent con).` : ".")
      );
      await loadCeoBoard();
      await loadDeptBoard(selectedDeptId);
      await onDataChanged();
    } catch (err: any) {
      onNotify(err?.message || "Lỗi xóa đầu việc CEO", true);
    } finally {
      setBusy(false);
    }
  };

  const handleSaveAgentTaskEdit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!editingAgentTask) return;
    setBusy(true);
    try {
      const res = await fetch(`/api/work/tasks/${encodeURIComponent(editingAgentTask.task_id)}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action_mode: "EDIT_DETAILS",
          title: editingAgentTask.title,
          description: editingAgentTask.description,
          new_agent_id: editingAgentTask.agent_id,
          task_type: editingAgentTask.task_type,
          schedule_label: editingAgentTask.schedule_label,
          priority: editingAgentTask.priority,
          deadline: editingAgentTask.deadline,
          progress_pct: editingAgentTask.progress_pct,
          status: editingAgentTask.status,
          issue_reason: editingAgentTask.issue_reason,
          expected_revision: editingAgentTask.task_revision,
          expected_record_version: editingAgentTask.record_version ?? editingAgentTask.task_revision ?? 1,
        }),
      }).then((r) => r.json());
      if (!res.ok) throw new Error(res.error);
      onNotify(`Đã lưu chỉnh sửa nhiệm vụ ${editingAgentTask.task_id}.`);
      setEditingAgentTask(null);
      await loadDeptBoard(selectedDeptId);
      await loadCeoBoard();
      await onDataChanged();
    } catch (err: any) {
      onNotify(err?.message || "Lỗi sửa nhiệm vụ Agent", true);
    } finally {
      setBusy(false);
    }
  };

  const handleDeleteAgentTask = async (t: AgentTask) => {
    const msg = `Xác nhận XÓA nhiệm vụ "${t.task_id} — ${t.title}" của Agent ${t.agent_display_name}?`;
    if (typeof window !== "undefined" && !window.confirm(msg)) return;
    setBusy(true);
    try {
      const res = await fetch(`/api/work/tasks/${encodeURIComponent(t.task_id)}`, {
        method: "DELETE",
      }).then((r) => r.json());
      if (!res.ok) throw new Error(res.error);
      onNotify(`Đã xóa nhiệm vụ ${t.task_id} khỏi bảng tin ${deptName}.`);
      await loadDeptBoard(selectedDeptId);
      await loadCeoBoard();
      await onDataChanged();
    } catch (err: any) {
      onNotify(err?.message || "Lỗi xóa nhiệm vụ Agent", true);
    } finally {
      setBusy(false);
    }
  };

  const handleCreateAgentTask = async (e: React.FormEvent) => {
    e.preventDefault();
    if (submitLockRef.current) return;
    submitLockRef.current = true;
    setBusy(true);
    try {
      const chosenAgentId = agentTaskForm.agent_id || deptAgents[0]?.id || "";
      const payload = {
        ...agentTaskForm,
        agent_id: chosenAgentId,
        ceo_assignment_id: agentTaskForm.ceo_assignment_id || null,
      };
      const idemKey = getDraftIdemKey(agentTaskIdemRef, "ui-depttask", `${selectedDeptId}:${JSON.stringify(payload)}`);
      const res = await fetch(`/api/work/department/${encodeURIComponent(selectedDeptId)}`, {
        method: "POST",
        headers: { "Content-Type": "application/json", "Idempotency-Key": idemKey },
        body: JSON.stringify(payload),
      }).then((r) => r.json());
      if (!res.ok) throw new Error(res.error);
      agentTaskIdemRef.current = null;
      onNotify(`Đã giao việc ${res.task.task_id} cho ${res.task.agent_display_name}.`);
      setShowAgentTaskModal(false);
      setAgentTaskForm({ ...agentTaskForm, title: "", description: "" });
      await loadDeptBoard(selectedDeptId);
      await loadCeoBoard();
      await onDataChanged();
    } catch (err: any) {
      onNotify(err?.message || "Lỗi giao việc Agent", true);
    } finally {
      submitLockRef.current = false;
      setBusy(false);
    }
  };

  const openStatusModal = (t: AgentTask) => {
    setStatusUpdateForm({
      status: t.status,
      progress_pct: t.progress_pct,
      issue_reason: t.issue_reason || "",
    });
    setStatusModalTask(t);
  };

  const handleStatusUpdateSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!statusModalTask) return;
    setBusy(true);
    try {
      const res = await fetch(`/api/work/tasks/${encodeURIComponent(statusModalTask.task_id)}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action_mode: "UPDATE_STATUS",
          status: statusUpdateForm.status,
          progress_pct: statusUpdateForm.progress_pct,
          issue_reason: statusUpdateForm.issue_reason,
          expected_revision: statusModalTask.task_revision,
          expected_record_version: statusModalTask.record_version ?? statusModalTask.task_revision ?? 1,
        }),
      }).then((r) => r.json());
      if (!res.ok) throw new Error(res.error);
      const flagged = isTaskIssue(res.task.status);
      onNotify(
        flagged
          ? `Đã cập nhật [${TASK_STATUS_META[res.task.status as AgentTaskStatus]?.label}] và tự động gửi báo cáo lên Giám đốc phòng.`
          : `Đã cập nhật trạng thái đầu việc ${res.task.task_id}.`,
        flagged
      );
      setStatusModalTask(null);
      await loadDeptBoard(selectedDeptId);
      await loadCeoBoard();
      await onDataChanged();
    } catch (err: any) {
      onNotify(err?.message || "Lỗi cập nhật trạng thái", true);
    } finally {
      setBusy(false);
    }
  };

  const openDirectorModal = (t: AgentTask, defaultMode: "DIRECTOR_RESOLVE" | "REASSIGN_AGENT" | "ESCALATE_UP" = "DIRECTOR_RESOLVE") => {
    const otherAgent = deptAgents.find((a) => a.id !== t.agent_id) || deptAgents[0];
    setDirectorForm({
      mode: defaultMode,
      new_agent_id: otherAgent?.id || "",
      escalate_to: "CHAIRMAN",
      note: "",
    });
    setDirectorModalTask(t);
  };

  const handleDirectorActionSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!directorModalTask) return;
    setBusy(true);
    try {
      const res = await fetch(`/api/work/tasks/${encodeURIComponent(directorModalTask.task_id)}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action_mode: directorForm.mode,
          new_agent_id: directorForm.mode === "REASSIGN_AGENT" ? directorForm.new_agent_id : undefined,
          escalate_to: directorForm.mode === "ESCALATE_UP" ? directorForm.escalate_to : undefined,
          director_action_note: directorForm.note,
          expected_revision: directorModalTask.task_revision,
          expected_record_version: directorModalTask.record_version ?? directorModalTask.task_revision ?? 1,
        }),
      }).then((r) => r.json());
      if (!res.ok) throw new Error(res.error);
      if (directorForm.mode === "DIRECTOR_RESOLVE") {
        onNotify(`Giám đốc phòng đã xử lý dứt điểm ${directorModalTask.task_id}.`);
      } else if (directorForm.mode === "REASSIGN_AGENT") {
        onNotify(`Giám đốc phòng đã điều phối giao lại ${directorModalTask.task_id} cho ${res.task.agent_display_name}.`);
      } else {
        onNotify(
          res.escalation_created
            ? `Đã đẩy ${directorModalTask.task_id} lên Chủ tịch (Mã duyệt ${res.escalation_created.escalation_id}).`
            : `Đã đẩy ${directorModalTask.task_id} lên Phòng CEO xử lý.`
        );
      }
      setDirectorModalTask(null);
      await loadDeptBoard(selectedDeptId);
      await loadCeoBoard();
      await onDataChanged();
    } catch (err: any) {
      onNotify(err?.message || "Lỗi xử lý sự cố", true);
    } finally {
      setBusy(false);
    }
  };

  const toggleDeptCheck = (deptId: string) => {
    setChReqForm((prev) => ({
      ...prev,
      auto_assign_departments: prev.auto_assign_departments.includes(deptId)
        ? prev.auto_assign_departments.filter((x) => x !== deptId)
        : [...prev.auto_assign_departments, deptId],
    }));
  };

  return (
    <>
      {/* CHA -> CON -> LÁ HIERARCHICAL SEO BREADCRUMB BAR */}
      <div className="slug-breadcrumb-bar">
        <div className="slug-breadcrumb-trail">
          <Link href="/ban-chu-tich" onClick={(e) => { e.preventDefault(); navWork("/ban-chu-tich"); }}>
            Bàn Chủ Tịch
          </Link>
          <ChevronRight size={13} />
          <Link href="/giao-viec-tien-do" onClick={(e) => { e.preventDefault(); switchToCeoView(); }}>
            Giao việc &amp; Tiến độ
          </Link>
          <ChevronRight size={13} />
          {subView === "ceo" ? (
            <>
              <Link href="/giao-viec-tien-do/phong-ceo" onClick={(e) => { e.preventDefault(); switchToCeoView(); }}>
                Phòng CEO
              </Link>
              {activeChairmanReq && (
                <>
                  <ChevronRight size={13} />
                  <strong>Yêu cầu {activeChairmanReq.request_id}</strong>
                </>
              )}
              {activeCeoAsg && (
                <>
                  <ChevronRight size={13} />
                  <strong>Phân công {activeCeoAsg.assignment_id}</strong>
                </>
              )}
            </>
          ) : (
            <>
              <Link
                href={buildWorkDeptPath(selectedDeptDisplayName, "tasks")}
                onClick={(e) => { e.preventDefault(); jumpToDeptBoard(selectedDeptId, false, "tasks"); }}
              >
                {selectedDeptDisplayName}
              </Link>
              {deptSubView === "reports" && (
                <>
                  <ChevronRight size={13} />
                  <strong>Báo cáo nhân viên gửi lên</strong>
                </>
              )}
              {deptSubView === "tasks" && activeTaskLeaf && (
                <>
                  <ChevronRight size={13} />
                  <strong>Nhiệm vụ {activeTaskLeaf.task_id}</strong>
                </>
              )}
              {deptSubView === "tasks" && activeAgentLeaf && (
                <>
                  <ChevronRight size={13} />
                  <strong>Nhân sự {activeAgentLeaf.display_name} ({activeAgentLeaf.employee_code})</strong>
                </>
              )}
            </>
          )}
        </div>
        <div className="btn-row">
          <code style={{ fontSize: "0.73rem" }}>{currentCanonicalSlug}</code>
          <button
            type="button"
            className="btn btn-secondary btn-sm"
            onClick={() => {
              const full = typeof window !== "undefined" ? `${window.location.origin}${currentCanonicalSlug}` : currentCanonicalSlug;
              navigator.clipboard?.writeText(full);
              onNotify(`Đã sao chép đường dẫn SEO: ${currentCanonicalSlug}`);
            }}
          >
            <Copy size={12} /> Copy URL
          </button>
        </div>
      </div>

      {/* TOP SEGMENTED SWITCH: PHÒNG CEO <-> PHÒNG KHỐI / BAN */}
      <div className="row-head" style={{ marginBottom: 16, alignItems: "center" }}>
        <div className="segmented-wrap">
          <div className="segmented">
            <button className={`segmented-btn ${subView === "ceo" ? "active" : ""}`} onClick={() => switchToCeoView()}>
              <ClipboardList size={14} /> Phòng CEO (Tổng công ty)
            </button>
            <button
              className={`segmented-btn ${subView === "dept" ? "active" : ""}`}
              onClick={() => jumpToDeptBoard(selectedDeptId, false, deptSubView)}
            >
              <Users size={14} /> Phòng Khối / Ban (Từng Agent &amp; Báo cáo)
              {totalIssues > 0 && <span className="nav-badge nav-badge-danger">{totalIssues}</span>}
            </button>
          </div>
        </div>

        <div className="btn-row">
          {subView === "ceo" ? (
            <>
              <button className="btn btn-secondary btn-sm" onClick={() => setShowCeoAssignModal(true)}>
                <Plus size={14} /> CEO giao xuống phòng
              </button>
              <button className="btn btn-primary btn-sm" onClick={() => setShowChairmanReqModal(true)}>
                <Plus size={14} /> Chủ tịch đưa yêu cầu
              </button>
            </>
          ) : (
            <button
              className="btn btn-primary btn-sm"
              onClick={() => {
                setAgentTaskForm({
                  ...agentTaskForm,
                  agent_id: deptAgents[0]?.id || "",
                  ceo_assignment_id: deptCeoAssignments[0]?.assignment_id || "",
                });
                setShowAgentTaskModal(true);
              }}
            >
              <Plus size={14} /> Giao việc cho Agent
            </button>
          )}
        </div>
      </div>

      {/* ================================================================
          VIEW 1: PHÒNG CEO — YÊU CẦU CHỦ TỊCH & PHÂN CÔNG XUỐNG CÁC PHÒNG
          ================================================================ */}
      {subView === "ceo" && (
        <>
          {/* LEAF DETAIL CARD: CHI TIẾT YÊU CẦU CHỦ TỊCH (/phong-ceo/yeu-cau-chu-tich/[slug]) */}
          {activeChairmanReq && (
            <div className="leaf-detail-card">
              <div className="row-head" style={{ alignItems: "center" }}>
                <div className="btn-row">
                  <button className="btn btn-secondary btn-sm" onClick={() => switchToCeoView()}>
                    <ArrowLeft size={13} /> Về Phòng CEO
                  </button>
                  <code>{activeChairmanReq.request_id}</code>
                  <span className={`pill ${(PRIORITY_META[activeChairmanReq.priority] || PRIORITY_META.MEDIUM).cls}`}>
                    {(PRIORITY_META[activeChairmanReq.priority] || PRIORITY_META.MEDIUM).label}
                  </span>
                </div>
                <div className="btn-row">
                  <button className="btn btn-secondary btn-sm" onClick={() => setEditingChairmanReq({ ...activeChairmanReq })}>
                    <Pencil size={12} /> Sửa
                  </button>
                  <button
                    className="btn btn-danger btn-sm"
                    onClick={async () => {
                      await handleDeleteChairmanReq(activeChairmanReq);
                      switchToCeoView();
                    }}
                  >
                    <Trash2 size={12} /> Xóa
                  </button>
                </div>
              </div>
              <h2 style={{ margin: 0 }}>{activeChairmanReq.title}</h2>
              {activeChairmanReq.description && <p className="muted" style={{ margin: 0 }}>{activeChairmanReq.description}</p>}
              <div className="progress-row">
                <div className="progress-track">
                  <div className={`progress-fill ${activeChairmanReq.progress_pct >= 100 ? "is-ok" : ""}`} style={{ width: `${activeChairmanReq.progress_pct}%` }} />
                </div>
                <span className="progress-pct">{activeChairmanReq.progress_pct}%</span>
                <span className="muted">Hạn: <b>{activeChairmanReq.deadline}</b></span>
              </div>
              <div>
                <b style={{ fontSize: "0.86rem" }}>Đầu việc CEO đã phân rã từ yêu cầu này:</b>
                <div className="list-stack" style={{ marginTop: 6 }}>
                  {ceoAssignments
                    .filter((a) => a.chairman_request_id === activeChairmanReq.request_id)
                    .map((a) => (
                      <div className="list-row" key={a.assignment_id} style={{ padding: "8px 0" }}>
                        <div className="row-head">
                          <div>
                            <code>{a.assignment_id}</code> <b>{a.department_name}</b> —{" "}
                            <a
                              href={buildWorkCeoAsgPath(a.assignment_id, a.title)}
                              onClick={(e) => { e.preventDefault(); openCeoAsgLeaf(a); }}
                              style={{ color: "var(--accent-blue)", fontWeight: 600 }}
                            >
                              {a.title}
                            </a>
                          </div>
                          <div className="btn-row">
                            <span className="pill">{a.progress_pct}%</span>
                            <button className="btn btn-secondary btn-sm" onClick={() => jumpToDeptBoard(a.department_id, false, "reports")}>
                              Báo cáo phòng <ArrowUpRight size={12} />
                            </button>
                          </div>
                        </div>
                      </div>
                    ))}
                </div>
              </div>
            </div>
          )}

          {/* LEAF DETAIL CARD: CHI TIẾT PHÂN CÔNG CEO (/phong-ceo/phan-cong/[slug]) */}
          {activeCeoAsg && (
            <div className="leaf-detail-card">
              <div className="row-head" style={{ alignItems: "center" }}>
                <div className="btn-row">
                  <button className="btn btn-secondary btn-sm" onClick={() => switchToCeoView()}>
                    <ArrowLeft size={13} /> Về Phòng CEO
                  </button>
                  <code>{activeCeoAsg.assignment_id}</code>
                  <span className={`pill ${(CEO_STATUS_META[activeCeoAsg.status] || CEO_STATUS_META.IN_PROGRESS).cls}`}>
                    {(CEO_STATUS_META[activeCeoAsg.status] || CEO_STATUS_META.IN_PROGRESS).label}
                  </span>
                </div>
                <div className="btn-row">
                  {activeCeoAsg.status !== "COMPLETED" && (
                    <button className="btn btn-primary btn-sm" disabled={busy} onClick={() => handleRunAssignmentNow(activeCeoAsg)}>
                      <Play size={12} /> Chạy Agent ngay
                    </button>
                  )}
                  <button className="btn btn-secondary btn-sm" onClick={() => setEditingCeoAsg({ ...activeCeoAsg })}>
                    <Pencil size={12} /> Sửa
                  </button>
                  <button
                    className="btn btn-danger btn-sm"
                    onClick={async () => {
                      await handleDeleteCeoAsg(activeCeoAsg);
                      switchToCeoView();
                    }}
                  >
                    <Trash2 size={12} /> Xóa
                  </button>
                </div>
              </div>
              <h2 style={{ margin: 0 }}>{activeCeoAsg.title}</h2>
              <div className="muted">
                Đơn vị nhận việc: <b>{activeCeoAsg.department_name}</b> ({activeCeoAsg.director_name}) · Deadline: <b>{activeCeoAsg.deadline}</b>
              </div>
              {activeCeoAsg.description && <p style={{ margin: 0, whiteSpace: "pre-line", fontSize: "0.86rem" }}>{activeCeoAsg.description}</p>}
              <div className="progress-row">
                <div className="progress-track">
                  <div className={`progress-fill ${activeCeoAsg.progress_pct >= 100 ? "is-ok" : ""}`} style={{ width: `${activeCeoAsg.progress_pct}%` }} />
                </div>
                <span className="progress-pct">{activeCeoAsg.progress_pct}%</span>
              </div>
              <div className="btn-row">
                <button className="btn btn-secondary btn-sm" onClick={() => jumpToDeptBoard(activeCeoAsg.department_id, false, "tasks")}>
                  Mở Bảng việc {activeCeoAsg.department_name} <ArrowUpRight size={13} />
                </button>
                <button className="btn btn-secondary btn-sm" onClick={() => jumpToDeptBoard(activeCeoAsg.department_id, false, "reports")}>
                  <FolderOpen size={13} /> Xem Báo cáo nhân viên phòng này
                </button>
              </div>
            </div>
          )}
          <div className="metric-grid">
            <div className="metric-card">
              <div className="metric-label">Yêu cầu từ Chủ tịch</div>
              <div className="metric-value">{chairmanReqs.length}</div>
              <div className="metric-sub">Đã chuyển vào Phòng CEO</div>
            </div>
            <div className="metric-card">
              <div className="metric-label">Đầu việc CEO phân bổ</div>
              <div className="metric-value">{ceoAssignments.length}</div>
              <div className="metric-sub">Theo dõi tiến độ từng đơn vị</div>
            </div>
            <div className="metric-card">
              <div className="metric-label">Tiến độ hoàn thành TB</div>
              <div className="metric-value" style={{ color: "var(--accent-blue)" }}>{avgCeoProgress}%</div>
              <div className="metric-sub">Tổng hợp từ các phòng ban</div>
            </div>
            <div className="metric-card">
              <div className="metric-label">Sự cố / Chậm tiến độ</div>
              <div className="metric-value" style={{ color: totalIssues > 0 ? "var(--signal-danger)" : "var(--signal-ok)" }}>
                {totalIssues}
              </div>
              <div className="metric-sub">Đang báo Giám đốc &amp; CEO</div>
            </div>
          </div>

          {/* CEO DISPATCH BRAIN BAR (1-CEO MODE OR MULTI-MODEL AUTO-FALLBACK) */}
          {ceoPolicy && (
            <div className="card" style={{ padding: "14px 18px" }}>
              <div className="row-head" style={{ alignItems: "center" }}>
                <div>
                  <b style={{ fontSize: "0.94rem" }}>Bộ não điều phối Phòng CEO: </b>
                  <code>{effectiveCeoBrain?.provider || ceoPolicy.ceo_master_provider}/{effectiveCeoBrain?.model || ceoPolicy.ceo_master_model}</code>
                  <div className="muted" style={{ marginTop: 2 }}>
                    {ceoPolicy.mode === "SINGLE_CEO_HUB"
                      ? "Đang chạy chế độ 1 CEO gọi phân công tập trung cho toàn bộ Agent bên dưới (không yêu cầu đủ mọi hãng AI)."
                      : "Đang chạy Đa Model theo Setting — nếu thiếu Key/Model chuyên biệt, CEO tự động thế thân điều phối."}
                  </div>
                </div>
                <div className="btn-row">
                  <button
                    className={`btn btn-sm ${ceoPolicy.mode === "SINGLE_CEO_HUB" ? "btn-active-blue" : "btn-secondary"}`}
                    aria-pressed={ceoPolicy.mode === "SINGLE_CEO_HUB"}
                    disabled={busy}
                    onClick={() => handleToggleCeoMode("SINGLE_CEO_HUB")}
                  >
                    Chỉ dùng 1 CEO phân công
                  </button>
                  <button
                    className={`btn btn-sm ${ceoPolicy.mode === "MULTI_MODEL_AUTO_FALLBACK" ? "btn-active-blue" : "btn-secondary"}`}
                    aria-pressed={ceoPolicy.mode === "MULTI_MODEL_AUTO_FALLBACK"}
                    disabled={busy}
                    onClick={() => handleToggleCeoMode("MULTI_MODEL_AUTO_FALLBACK")}
                  >
                    Đa Model (Thiếu tự về CEO)
                  </button>
                </div>
              </div>
            </div>
          )}

          {/* CHAIRMAN REQUESTS BULLETIN BOARD (BẢNG TỪ XANH CHỮ TRẮNG) */}
          <div className="bulletin-board">
            <div className="card-head">
              <h2>Yêu cầu từ Chủ tịch</h2>
              <button className="btn btn-primary btn-sm" onClick={() => setShowChairmanReqModal(true)}>
                <Plus size={14} /> Tạo yêu cầu
              </button>
            </div>

            <div className="chairman-reqs-grid">
              {chairmanReqs.length === 0 && (
                <div className="muted" style={{ padding: "8px 0", gridColumn: "1 / -1" }}>
                  Chưa có yêu cầu nào trên bảng tin. Nhấn &ldquo;Đưa yêu cầu mới&rdquo; để giao xuống Phòng CEO.
                </div>
              )}
              {chairmanReqs.map((r) => {
                const pr = PRIORITY_META[r.priority] || PRIORITY_META.MEDIUM;
                const linkedCount = ceoAssignments.filter((a) => a.chairman_request_id === r.request_id).length;
                return (
                  <div className="chairman-req-card" key={r.request_id}>
                    <div className="row-head">
                      <div>
                        <code>{r.request_id}</code>{" "}
                        <button type="button" className="bulletin-link-title" onClick={() => openChairmanReqLeaf(r)}>
                          {r.title}
                        </button>
                      </div>
                      <div className="btn-row">
                        <span className={`pill ${pr.cls}`}>{pr.label}</span>
                        <span className="pill">
                          <CalendarClock size={12} /> Hạn: {r.deadline}
                        </span>
                        <button
                          type="button"
                          className="btn btn-secondary btn-sm"
                          disabled={busy}
                          onClick={() => setEditingChairmanReq({ ...r })}
                          title="Sửa yêu cầu Chủ tịch"
                        >
                          <Pencil size={12} /> Sửa
                        </button>
                        <button
                          type="button"
                          className="btn btn-danger btn-sm"
                          disabled={busy}
                          onClick={() => handleDeleteChairmanReq(r)}
                          title="Xóa yêu cầu Chủ tịch"
                        >
                          <Trash2 size={12} /> Xóa
                        </button>
                      </div>
                    </div>
                    {r.description && <div className="muted">{r.description}</div>}
                    <div className="progress-row">
                      <div className="progress-track">
                        <div
                          className={`progress-fill ${r.progress_pct >= 100 ? "is-ok" : r.status === "DELAYED" ? "is-warn" : ""}`}
                          style={{ width: `${r.progress_pct}%` }}
                        />
                      </div>
                      <span className="progress-pct">{r.progress_pct}%</span>
                      <span className="muted" style={{ whiteSpace: "nowrap" }}>({linkedCount} phòng triển khai)</span>
                    </div>
                  </div>
                );
              })}
            </div>
          </div>

          {/* CEO MASTER ASSIGNMENT BULLETIN BOARD (BẢNG TỪ XANH CHỮ TRẮNG) */}
          <div className="bulletin-board">
            <div className="card-head">
              <h2>Phân công đơn vị</h2>
              <button className="btn btn-secondary btn-sm" onClick={() => setShowCeoAssignModal(true)}>
                <Plus size={14} /> Giao việc
              </button>
            </div>

            {/* DESKTOP TABLE (>= 900px) */}
            <div className="desktop-table-only table-wrap">
              <table>
                <thead>
                  <tr>
                    <th>Mã</th>
                    <th>Đơn vị &amp; Giám đốc</th>
                    <th>Nội dung công việc</th>
                    <th style={{ minWidth: 140 }}>Tiến độ</th>
                    <th>Deadline</th>
                    <th>Tình trạng</th>
                    <th>Thao tác</th>
                  </tr>
                </thead>
                <tbody>
                  {ceoAssignments.length === 0 && (
                    <tr>
                      <td colSpan={7} className="muted" style={{ textAlign: "center", padding: "18px 8px" }}>
                        Chưa có đầu việc CEO nào trên bảng tin. Nhấn &ldquo;Giao việc cho đơn vị&rdquo; để phân công mới.
                      </td>
                    </tr>
                  )}
                  {ceoAssignments.map((a) => {
                    const st = CEO_STATUS_META[a.status] || CEO_STATUS_META.IN_PROGRESS;
                    const deptIssues = issuesByDept[a.department_id] || 0;
                    return (
                      <tr key={a.assignment_id}>
                        <td>
                          <code>{a.assignment_id}</code>
                          {a.chairman_request_id && <div className="muted" style={{ fontSize: "0.72rem", marginTop: 2 }}>{a.chairman_request_id}</div>}
                        </td>
                        <td>
                          <b>{a.department_name}</b>
                          <div className="muted" style={{ fontSize: "0.76rem" }}>{a.director_name}</div>
                          {deptIssues > 0 && (
                            <span className="pill pill-danger" style={{ marginTop: 4 }}>
                              {deptIssues} sự cố Agent
                            </span>
                          )}
                        </td>
                        <td>
                          <button type="button" className="bulletin-link-title" onClick={() => openCeoAsgLeaf(a)}>
                            {a.title}
                          </button>
                          {a.description && <div className="muted" style={{ fontSize: "0.78rem", marginTop: 2 }}>{a.description}</div>}
                          {a.escalation_note && (
                            <div className="issue-note-box" style={{ marginTop: 6 }}>
                              {a.escalation_note}
                            </div>
                          )}
                        </td>
                        <td>
                          <div className="progress-row">
                            <div className="progress-track">
                              <div className={`progress-fill ${st.bar}`} style={{ width: `${a.progress_pct}%` }} />
                            </div>
                            <span className="progress-pct">{a.progress_pct}%</span>
                          </div>
                        </td>
                        <td style={{ whiteSpace: "nowrap" }}>
                          <span style={{ display: "inline-flex", alignItems: "center", gap: 4 }}>
                            <Clock size={13} /> {a.deadline}
                          </span>
                        </td>
                        <td>
                          <span className={`pill ${st.cls}`}>{st.label}</span>
                        </td>
                        <td>
                          <div className="btn-row">
                            {a.status !== "COMPLETED" && (
                              <button className="btn btn-primary btn-sm" disabled={busy} onClick={() => handleRunAssignmentNow(a)}>
                                <Play size={12} /> Chạy Agent ngay
                              </button>
                            )}
                            <button className="btn btn-secondary btn-sm" disabled={busy} onClick={() => handleCeoCascadeToAgents(a)}>
                              CEO gọi Agent
                            </button>
                            <button className="btn btn-secondary btn-sm" disabled={busy} onClick={() => setEditingCeoAsg({ ...a })}>
                              <Pencil size={12} /> Sửa
                            </button>
                            <button className="btn btn-danger btn-sm" disabled={busy} onClick={() => handleDeleteCeoAsg(a)}>
                              <Trash2 size={12} /> Xóa
                            </button>
                            <button className="btn btn-ghost btn-sm" onClick={() => jumpToDeptBoard(a.department_id, deptIssues > 0)}>
                              Xem phòng <ArrowUpRight size={13} />
                            </button>
                          </div>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>

            {/* MOBILE DATA CARDS (< 900px) — EVERY FIELD WRAPS CLEARLY */}
            <div className="mobile-card-list">
              {ceoAssignments.map((a) => {
                const st = CEO_STATUS_META[a.status] || CEO_STATUS_META.IN_PROGRESS;
                const deptIssues = issuesByDept[a.department_id] || 0;
                const cardClass =
                  a.status === "BLOCKED_ISSUE" || a.status === "ESCALATED_TO_CHAIRMAN"
                    ? "is-issue"
                    : a.status === "DELAYED"
                    ? "is-warn"
                    : "";
                return (
                  <div key={a.assignment_id} className={`data-card ${cardClass}`}>
                    <div className="row-head">
                      <div>
                        <code>{a.assignment_id}</code>{" "}
                        {a.chairman_request_id && <span className="muted" style={{ fontSize: "0.75rem" }}>· {a.chairman_request_id}</span>}
                      </div>
                      <span className={`pill ${st.cls}`}>{st.label}</span>
                    </div>

                    <div className="data-card-title">{a.title}</div>
                    {a.description && <div className="muted">{a.description}</div>}

                    <div className="kv-list">
                      <div className="kv-row">
                        <span className="kv-label">Đơn vị phụ trách</span>
                        <span className="kv-value"><b>{a.department_name}</b></span>
                      </div>
                      <div className="kv-row">
                        <span className="kv-label">Giám đốc phòng</span>
                        <span className="kv-value">{a.director_name}</span>
                      </div>
                      <div className="kv-row">
                        <span className="kv-label">Deadline</span>
                        <span className="kv-value">{a.deadline}</span>
                      </div>
                    </div>

                    <div className="progress-row">
                      <div className="progress-track">
                        <div className={`progress-fill ${st.bar}`} style={{ width: `${a.progress_pct}%` }} />
                      </div>
                      <span className="progress-pct">{a.progress_pct}%</span>
                    </div>

                    {a.escalation_note && <div className="issue-note-box">{a.escalation_note}</div>}

                    <div className="btn-row">
                      {a.status !== "COMPLETED" && (
                        <button className="btn btn-primary btn-sm" disabled={busy} onClick={() => handleRunAssignmentNow(a)}>
                          <Play size={13} /> Chạy Agent ngay
                        </button>
                      )}
                      <button className="btn btn-secondary btn-sm" disabled={busy} onClick={() => handleCeoCascadeToAgents(a)}>
                        CEO gọi phân công Agent
                      </button>
                      <button className="btn btn-secondary btn-sm" disabled={busy} onClick={() => setEditingCeoAsg({ ...a })}>
                        <Pencil size={13} /> Sửa
                      </button>
                      <button className="btn btn-danger btn-sm" disabled={busy} onClick={() => handleDeleteCeoAsg(a)}>
                        <Trash2 size={13} /> Xóa
                      </button>
                      <button
                        className="btn btn-sm btn-secondary"
                        onClick={() => jumpToDeptBoard(a.department_id, deptIssues > 0)}
                      >
                        {deptIssues > 0 ? `Xử lý ${deptIssues} sự cố` : "Xem phòng"} <ArrowUpRight size={13} />
                      </button>
                    </div>
                  </div>
                );
              })}
            </div>
          </div>

          {/* CORPORATION-WIDE AGENT ISSUE FEED VISIBLE TO CEO & CHAIRMAN */}
          {allIssues.length > 0 && (
            <div className="director-alert-box">
              <div className="director-alert-head">
                <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
                  <ShieldAlert size={18} color="#d93025" />
                  <b style={{ fontSize: "0.96rem" }}>Sự cố &amp; Chậm tiến độ đang báo cáo lên Giám đốc phòng / CEO ({allIssues.length})</b>
                </div>
                <span className="pill pill-danger">Cần theo dõi &amp; xử lý</span>
              </div>

              {allIssues.map((t) => {
                const st = TASK_STATUS_META[t.status] || TASK_STATUS_META.AGENT_ERROR;
                return (
                  <div className="director-alert-item" key={t.task_id}>
                    <div className="row-head">
                      <div>
                        <code>{t.task_id}</code> <b>{t.title}</b>
                      </div>
                      <span className={`pill ${st.cls}`}>{st.label}</span>
                    </div>
                    <div className="muted">
                      <b>{t.department_name}</b> · Agent: <b>{t.agent_display_name}</b> (<code>{t.employee_code}</code>) · Hạn: {t.deadline}
                    </div>
                    {t.issue_reason && <div style={{ fontSize: "0.82rem", color: "var(--signal-danger)" }}>{t.issue_reason}</div>}
                    <div className="btn-row">
                      <button className="btn btn-secondary btn-sm" onClick={() => jumpToDeptBoard(t.department_id, true)}>
                        <Wrench size={13} /> Vào phòng ban để Giám đốc xử lý
                      </button>
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </>
      )}

      {/* ================================================================
          VIEW 2: PHÒNG KHỐI / BAN — PHÂN CÔNG TỪNG AGENT & BÁO GIÁM ĐỐC
          ================================================================ */}
      {subView === "dept" && (
        <>
          {/* HORIZONTAL SCROLLABLE DEPARTMENT PICKER (WORKS PERFECTLY ON MOBILE & DESKTOP) */}
          <div className="dept-chip-strip" role="tablist" aria-label="Chọn phòng ban">
            {departments.map((d) => {
              const cnt = issuesByDept[d.department_id] || 0;
              return (
                <button
                  key={d.department_id}
                  role="tab"
                  aria-selected={selectedDeptId === d.department_id}
                  className={`dept-chip ${selectedDeptId === d.department_id ? "active" : ""}`}
                  onClick={() => jumpToDeptBoard(d.department_id, false, deptSubView)}
                >
                  <span>{d.department_name}</span>
                  {cnt > 0 && <span className="chip-alert">{cnt}</span>}
                </button>
              );
            })}
          </div>

          {/* DEPARTMENT CHILD VIEW SWITCH: NHIỆM VỤ AGENT <-> BÁO CÁO NHÂN VIÊN GỬI LÊN */}
          <div className="row-head" style={{ marginBottom: 14, alignItems: "center" }}>
            <div className="segmented-wrap">
              <div className="segmented">
                <button
                  className={`segmented-btn ${deptSubView === "tasks" ? "active" : ""}`}
                  onClick={() => jumpToDeptBoard(selectedDeptId, false, "tasks")}
                >
                  <ClipboardList size={14} /> Bảng tin nhiệm vụ ({deptSummary?.total ?? 0})
                </button>
                <button
                  className={`segmented-btn ${deptSubView === "reports" ? "active" : ""}`}
                  onClick={() => jumpToDeptBoard(selectedDeptId, false, "reports")}
                >
                  <FolderOpen size={14} /> Báo cáo nhân viên gửi lên ({deptEmployeeReports?.total_reports ?? 0})
                  {(deptEmployeeReports?.unread_reports ?? 0) > 0 && (
                    <span className="nav-badge">{deptEmployeeReports.unread_reports} mới</span>
                  )}
                </button>
              </div>
            </div>
          </div>

          {/* KHUNG CHAT ĐA PHƯƠNG THỨC (ẢNH/FILE) TRỰC TIẾP VỚI GIÁM ĐỐC PHÒNG */}
          {!activeTaskLeaf && selectedDeptId && (
            <CeoChatCommandBox
              key={`work-dept-chat-${selectedDeptId}`}
              scope={selectedDeptId}
              departmentName={selectedDeptDisplayName}
              onNavigatePath={(href) => onNavigatePath?.(href)}
              onNotify={onNotify}
              onDataChanged={async () => {
                await loadDeptBoard(selectedDeptId);
                await onDataChanged();
              }}
            />
          )}

          {/* LEAF DETAIL CARD: CHI TIẾT 1 NHIỆM VỤ AGENT (/phong-ban/[dept]/nhiem-vu/[task]) */}
          {deptSubView === "tasks" && activeTaskLeaf && (
            <div className="leaf-detail-card">
              <div className="row-head" style={{ alignItems: "center" }}>
                <div className="btn-row">
                  <button className="btn btn-secondary btn-sm" onClick={() => jumpToDeptBoard(selectedDeptId, false, "tasks")}>
                    <ArrowLeft size={13} /> Về {selectedDeptDisplayName}
                  </button>
                  <code>{activeTaskLeaf.task_id}</code>
                  <span className={`pill ${(TASK_STATUS_META[activeTaskLeaf.status] || TASK_STATUS_META.IN_PROGRESS).cls}`}>
                    {(TASK_STATUS_META[activeTaskLeaf.status] || TASK_STATUS_META.IN_PROGRESS).label}
                  </span>
                </div>
                <div className="btn-row">
                  {activeTaskLeaf.status !== "COMPLETED" && activeTaskLeaf.status !== "DIRECTOR_RESOLVED" && (
                    <button className="btn btn-primary btn-sm" disabled={busy} onClick={() => handleRunTaskNow(activeTaskLeaf)}>
                      <Play size={12} /> Chạy ngay
                    </button>
                  )}
                  <button className="btn btn-secondary btn-sm" onClick={() => setEditingAgentTask({ ...activeTaskLeaf })}>
                    <Pencil size={12} /> Sửa
                  </button>
                  <button className="btn btn-secondary btn-sm" onClick={() => openStatusModal(activeTaskLeaf)}>
                    Trạng thái / Báo lỗi
                  </button>
                  <button
                    className="btn btn-danger btn-sm"
                    onClick={async () => {
                      await handleDeleteAgentTask(activeTaskLeaf);
                      jumpToDeptBoard(selectedDeptId, false, "tasks");
                    }}
                  >
                    <Trash2 size={12} /> Xóa
                  </button>
                </div>
              </div>
              <h2 style={{ margin: 0 }}>{activeTaskLeaf.title}</h2>
              <div className="muted">
                Agent phụ trách:{" "}
                <a
                  href={buildWorkAgentLeafPath(selectedDeptDisplayName, activeTaskLeaf.employee_code, activeTaskLeaf.agent_display_name)}
                  onClick={(e) => {
                    e.preventDefault();
                    openAgentLeaf(activeTaskLeaf.employee_code, activeTaskLeaf.agent_display_name);
                  }}
                  style={{ color: "var(--accent-blue)", fontWeight: 700 }}
                >
                  {activeTaskLeaf.agent_display_name} ({activeTaskLeaf.employee_code})
                </a>{" "}
                · Loại: <b>{activeTaskLeaf.schedule_label}</b> · Hạn: <b>{activeTaskLeaf.deadline}</b>
                {activeTaskLeaf.executed_model ? ` · Model chạy: ${activeTaskLeaf.executed_model}` : ""}
              </div>
              {activeTaskLeaf.description && <p style={{ margin: 0, whiteSpace: "pre-line", fontSize: "0.86rem" }}>{activeTaskLeaf.description}</p>}
              <div className="progress-row">
                <div className="progress-track">
                  <div className={`progress-fill ${activeTaskLeaf.progress_pct >= 100 ? "is-ok" : ""}`} style={{ width: `${activeTaskLeaf.progress_pct}%` }} />
                </div>
                <span className="progress-pct">{activeTaskLeaf.progress_pct}%</span>
              </div>
              {activeTaskLeaf.output_summary && (
                <div className="director-note-box">
                  <b>Tóm tắt báo cáo nhân viên nộp:</b> {activeTaskLeaf.output_summary}
                </div>
              )}
              {activeTaskLeaf.output_artifact_path && (
                <div className="btn-row">
                  <button
                    className="btn btn-primary btn-sm"
                    onClick={() => openArtifactPreview(activeTaskLeaf.output_artifact_path || "", activeTaskLeaf.title)}
                  >
                    <Eye size={13} /> Xem văn bản báo cáo nhân viên nộp
                  </button>
                  <a
                    className="btn btn-secondary btn-sm"
                    href={`/api/deliverables/export?path=${encodeURIComponent(activeTaskLeaf.output_artifact_path)}&format=docx`}
                  >
                    <Download size={12} /> Word (.docx)
                  </a>
                  <a
                    className="btn btn-secondary btn-sm"
                    href={`/api/deliverables/export?path=${encodeURIComponent(activeTaskLeaf.output_artifact_path)}&format=xlsx`}
                  >
                    <FileSpreadsheet size={12} /> Excel (.xlsx)
                  </a>
                </div>
              )}
            </div>
          )}

          {/* LEAF BANNER: LỌC THEO RIÊNG 1 NHÂN SỰ AI (/phong-ban/[dept]/nhan-su/[agent]) */}
          {deptSubView === "tasks" && activeAgentLeaf && (
            <div className="leaf-detail-card">
              <div className="row-head" style={{ alignItems: "center" }}>
                <div>
                  <code>{activeAgentLeaf.employee_code}</code>{" "}
                  <b style={{ fontSize: "1.02rem" }}>{activeAgentLeaf.display_name}</b> — {activeAgentLeaf.job_title}
                  <div className="muted" style={{ marginTop: 2 }}>
                    Model AI: <code>{activeAgentLeaf.ai_provider}/{activeAgentLeaf.ai_model}</code> · Đang lọc toàn bộ nhiệm vụ &amp; báo cáo của nhân sự này.
                  </div>
                </div>
                <div className="btn-row">
                  <button className="btn btn-secondary btn-sm" onClick={() => jumpToDeptBoard(selectedDeptId, false, "reports")}>
                    <FolderOpen size={12} /> Báo cáo phòng
                  </button>
                  <button className="btn btn-secondary btn-sm" onClick={() => jumpToDeptBoard(selectedDeptId, false, "tasks")}>
                    <ArrowLeft size={12} /> Xem toàn phòng
                  </button>
                </div>
              </div>
            </div>
          )}

          <div className="metric-grid">
            <div className="metric-card">
              <div className="metric-label">Tổng việc trong phòng</div>
              <div className="metric-value">{deptSummary?.total ?? 0}</div>
              <div className="metric-sub">{deptName}</div>
            </div>
            <div className="metric-card">
              <div className="metric-label">Việc 1 lần</div>
              <div className="metric-value">{deptSummary?.one_time ?? 0}</div>
              <div className="metric-sub">Dự án / đầu việc cụ thể</div>
            </div>
            <div className="metric-card">
              <div className="metric-label">Lặp lại hằng ngày</div>
              <div className="metric-value" style={{ color: "var(--accent-blue)" }}>{deptSummary?.daily_recurring ?? 0}</div>
              <div className="metric-sub">Quy trình định kỳ tự động</div>
            </div>
            <div className="metric-card">
              <div className="metric-label">Sự cố báo Giám đốc</div>
              <div
                className="metric-value"
                style={{
                  color:
                    (deptSummary?.agent_error ?? 0) + (deptSummary?.cannot_handle ?? 0) + (deptSummary?.delayed ?? 0) > 0
                      ? "var(--signal-danger)"
                      : "var(--signal-ok)",
                }}
              >
                {(deptSummary?.agent_error ?? 0) + (deptSummary?.cannot_handle ?? 0) + (deptSummary?.delayed ?? 0)}
              </div>
              <div className="metric-sub">
                {deptSummary?.agent_error ?? 0} lỗi · {deptSummary?.cannot_handle ?? 0} không làm được · {deptSummary?.delayed ?? 0} chậm
              </div>
            </div>
          </div>

          {/* DIRECTOR ALERT BOX — AGENT ERRORS / CANNOT HANDLE / DELAYED */}
          {deptIssueTasks.length > 0 && (
            <div className="director-alert-box">
              <div className="director-alert-head">
                <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
                  <AlertTriangle size={18} color="#d93025" />
                  <b style={{ fontSize: "0.96rem" }}>
                    Báo cáo sự cố gửi Giám đốc {deptName} ({deptIssueTasks.length})
                  </b>
                </div>
                <span className="pill pill-danger">Giám đốc xử lý hoặc đẩy cấp trên</span>
              </div>

              {deptIssueTasks.map((t) => {
                const st = TASK_STATUS_META[t.status] || TASK_STATUS_META.AGENT_ERROR;
                return (
                  <div className="director-alert-item" key={t.task_id}>
                    <div className="row-head">
                      <div>
                        <code>{t.task_id}</code> <b>{t.title}</b>
                      </div>
                      <span className={`pill ${st.cls}`}>{st.label}</span>
                    </div>
                    <div className="muted">
                      Phụ trách: <b>{t.agent_display_name}</b> (<code>{t.employee_code}</code>
                      {t.ai_provider ? ` · ${t.ai_provider}/${t.ai_model}` : ""}) · Hạn: <b>{t.deadline}</b>
                    </div>
                    {t.issue_reason && (
                      <div className={`issue-note-box ${t.status === "DELAYED" ? "is-warn" : ""}`}>
                        <b>Nguyên nhân:</b> {t.issue_reason}
                      </div>
                    )}
                    {t.director_action_note && <div className="director-note-box">{t.director_action_note}</div>}

                    <div className="btn-row">
                      <button className="btn btn-secondary btn-sm" onClick={() => openDirectorModal(t, "DIRECTOR_RESOLVE")}>
                        <Check size={13} /> Giám đốc xử lý xong
                      </button>
                      <button className="btn btn-secondary btn-sm" onClick={() => openDirectorModal(t, "REASSIGN_AGENT")}>
                        <UserCheck size={13} /> Giao lại Agent khác
                      </button>
                      <button className="btn btn-secondary btn-sm" onClick={() => openDirectorModal(t, "ESCALATE_UP")}>
                        <ArrowUpRight size={13} /> Đẩy lên CEO / Chủ tịch
                      </button>
                    </div>
                  </div>
                );
              })}
            </div>
          )}

          {/* DEPARTMENT PER-AGENT BULLETIN BOARD (BẢNG TỪ XANH CHỮ TRẮNG) */}
          {deptSubView === "tasks" && (
          <div className="bulletin-board">
            <div className="card-head">
              <h2>Phân công Agent — {deptName} ({filteredDeptTasks.length})</h2>
              <div className="filter-bar">
                <select value={freqFilter} onChange={(e) => setFreqFilter(e.target.value as any)}>
                  <option value="ALL">Tất cả đầu việc</option>
                  <option value="ONE_TIME">Việc 1 lần</option>
                  <option value="DAILY_RECURRING">Lặp lại hằng ngày</option>
                  <option value="ISSUES">Sự cố / Chậm tiến độ</option>
                </select>
                <input
                  placeholder="Tìm đầu việc, Agent..."
                  value={taskSearch}
                  onChange={(e) => setTaskSearch(e.target.value)}
                />
              </div>
            </div>

            {filteredDeptTasks.length === 0 ? (
              <p className="muted">Không có đầu việc nào khớp bộ lọc hiện tại.</p>
            ) : (
              <>
                {/* DESKTOP TABLE (>= 900px) */}
                <div className="desktop-table-only table-wrap">
                  <table>
                    <thead>
                      <tr>
                        <th>Mã</th>
                        <th>Agent phụ trách</th>
                        <th>Công việc &amp; Ghi chú</th>
                        <th>Loại việc</th>
                        <th style={{ minWidth: 120 }}>Tiến độ</th>
                        <th>Deadline</th>
                        <th>Trạng thái</th>
                        <th>Thao tác</th>
                      </tr>
                    </thead>
                    <tbody>
                      {filteredDeptTasks.map((t) => {
                        const st = resolveHonestTaskMeta(t);
                        const issue = isTaskIssue(t.status);
                        return (
                          <tr key={t.task_id}>
                            <td>
                              <code>{t.task_id}</code>
                              <div className="muted" style={{ fontSize: "0.7rem", marginTop: 2 }}>
                                <span
                                  className={`pill ${
                                    t.execution_engine === "managed_v2"
                                      ? "pill-ok"
                                      : t.execution_engine === "legacy"
                                      ? "pill-warn"
                                      : ""
                                  }`}
                                  style={{ fontSize: "0.66rem", padding: "1px 6px" }}
                                >
                                  {t.execution_engine === "managed_v2"
                                    ? "Runtime v2"
                                    : t.execution_engine === "legacy"
                                    ? "Legacy"
                                    : "Chưa rõ engine"}
                                </span>
                                {t.task_revision ? ` · rev.${t.task_revision}` : ""}
                              </div>
                              {t.run_id && (
                                <div className="muted" style={{ fontSize: "0.68rem", marginTop: 2 }}>
                                  <code>{t.run_id}</code>
                                </div>
                              )}
                            </td>
                            <td>
                              <button
                                type="button"
                                className="bulletin-link-title"
                                onClick={() => openAgentLeaf(t.employee_code, t.agent_display_name)}
                              >
                                {t.agent_display_name}
                              </button>
                              <div className="muted" style={{ fontSize: "0.75rem" }}>
                                <code>{t.employee_code}</code>
                                {t.ai_provider ? ` · ${t.ai_provider}` : ""}
                              </div>
                            </td>
                            <td>
                              <button
                                type="button"
                                className="bulletin-link-title"
                                onClick={() => openTaskLeaf(t)}
                              >
                                {t.title}
                              </button>
                              {t.description && <div className="muted" style={{ fontSize: "0.78rem", marginTop: 2 }}>{t.description}</div>}
                              {t.output_artifact_path && (
                                <div className="director-note-box" style={{ marginTop: 6, display: "flex", alignItems: "center", justifyContent: "space-between", flexWrap: "wrap", gap: 6 }}>
                                  <span>
                                    <FileText size={12} style={{ display: "inline", marginRight: 4 }} />
                                    <b>Thành phẩm:</b> <code>{t.output_artifact_path}</code>
                                    {t.executed_model ? ` · Model chạy: ${t.executed_model}` : ""}
                                  </span>
                                  <a
                                    className="btn btn-primary btn-sm"
                                    href={`/api/deliverables/export?path=${encodeURIComponent(t.output_artifact_path || "")}&format=docs&inline=1`}
                                    target="_blank"
                                    rel="noopener noreferrer"
                                    style={{ textDecoration: "none" }}
                                  >
                                    <Eye size={12} /> Xem báo cáo
                                  </a>
                                </div>
                              )}
                              {t.issue_reason && (
                                <div className={`issue-note-box ${t.status === "DELAYED" ? "is-warn" : ""}`} style={{ marginTop: 6 }}>
                                  {t.issue_reason}
                                </div>
                              )}
                              {t.director_action_note && (
                                <div className="director-note-box" style={{ marginTop: 6 }}>
                                  Giám đốc: {t.director_action_note}
                                </div>
                              )}
                            </td>
                            <td>
                              <span className={`pill ${t.task_type === "DAILY_RECURRING" ? "pill-blue" : ""}`}>
                                {t.task_type === "DAILY_RECURRING" ? <><Repeat size={11} /> Lặp hằng ngày</> : "Việc 1 lần"}
                              </span>
                              <div className="muted" style={{ fontSize: "0.74rem", marginTop: 3 }}>{t.schedule_label}</div>
                            </td>
                            <td>
                              <div className="progress-row">
                                <div className="progress-track">
                                  <div className={`progress-fill ${st.bar}`} style={{ width: `${t.progress_pct}%` }} />
                                </div>
                                <span className="progress-pct">{t.progress_pct}%</span>
                              </div>
                            </td>
                            <td style={{ whiteSpace: "nowrap" }}>{t.deadline}</td>
                            <td>
                              <span className={`pill ${st.cls}`}>{st.label}</span>
                              {t.reported_to_director && issue && (
                                <div style={{ fontSize: "0.72rem", color: "var(--signal-danger)", marginTop: 3 }}>Đã báo Giám đốc</div>
                              )}
                            </td>
                            <td>
                              <div className="btn-row">
                                {t.status !== "COMPLETED" && t.status !== "DIRECTOR_RESOLVED" && (
                                  <button className="btn btn-primary btn-sm" disabled={busy || Boolean(t.is_live_running)} onClick={() => handleRunTaskNow(t)}>
                                    <Play size={12} /> {t.is_live_running ? "Đang chạy..." : "Chạy ngay"}
                                  </button>
                                )}
                                <button className="btn btn-secondary btn-sm" disabled={busy} onClick={() => setEditingAgentTask({ ...t })}>
                                  <Pencil size={12} /> Sửa
                                </button>
                                <button className="btn btn-secondary btn-sm" onClick={() => openStatusModal(t)}>
                                  Trạng thái / Báo lỗi
                                </button>
                                {(issue || t.status === "ESCALATED_TO_CEO") && (
                                  <button className="btn btn-secondary btn-sm" onClick={() => openDirectorModal(t, "DIRECTOR_RESOLVE")}>
                                    Giám đốc xử lý
                                  </button>
                                )}
                                <button className="btn btn-danger btn-sm" disabled={busy} onClick={() => handleDeleteAgentTask(t)}>
                                  <Trash2 size={12} /> Xóa
                                </button>
                              </div>
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>

                {/* MOBILE DATA CARDS (< 900px) — ZERO CLIPPING, FULL DETAILS */}
                <div className="mobile-card-list">
                  {filteredDeptTasks.map((t) => {
                    const st = resolveHonestTaskMeta(t);
                    const issue = isTaskIssue(t.status);
                    const cardClass =
                      t.status === "AGENT_ERROR" || t.status === "CANNOT_HANDLE" || t.status === "ESCALATED_TO_CEO"
                        ? "is-issue"
                        : t.status === "DELAYED"
                        ? "is-warn"
                        : "";
                    return (
                      <div key={t.task_id} className={`data-card ${cardClass}`}>
                        <div className="row-head">
                          <div className="btn-row" style={{ gap: 6 }}>
                            <code>{t.task_id}</code>
                            <span
                              className={`pill ${
                                t.execution_engine === "managed_v2"
                                  ? "pill-ok"
                                  : t.execution_engine === "legacy"
                                  ? "pill-warn"
                                  : ""
                              }`}
                            >
                              {t.execution_engine === "managed_v2"
                                ? "Runtime v2"
                                : t.execution_engine === "legacy"
                                ? "Legacy"
                                : "Chưa rõ"}
                            </span>
                            <span className={`pill ${t.task_type === "DAILY_RECURRING" ? "pill-blue" : ""}`}>
                              {t.task_type === "DAILY_RECURRING" ? <><Repeat size={11} /> Lặp hằng ngày</> : "Việc 1 lần"}
                            </span>
                          </div>
                          <span className={`pill ${st.cls}`}>{st.label}</span>
                        </div>

                        <div className="data-card-title">{t.title}</div>
                        {t.description && <div className="muted">{t.description}</div>}

                        <div className="kv-list">
                          {t.run_id && (
                            <div className="kv-row">
                              <span className="kv-label">Phiên Runtime (run_id)</span>
                              <span className="kv-value"><code>{t.run_id}</code>{t.task_revision ? ` · rev.${t.task_revision}` : ""}</span>
                            </div>
                          )}
                          <div className="kv-row">
                            <span className="kv-label">Agent phụ trách</span>
                            <span className="kv-value">
                              <b>{t.agent_display_name}</b> (<code>{t.employee_code}</code>)
                            </span>
                          </div>
                          {t.ai_provider && (
                            <div className="kv-row">
                              <span className="kv-label">Model AI</span>
                              <span className="kv-value"><code>{t.ai_provider}/{t.ai_model}</code></span>
                            </div>
                          )}
                          <div className="kv-row">
                            <span className="kv-label">Lịch thực hiện &amp; Deadline</span>
                            <span className="kv-value">{t.schedule_label} · Hạn: <b>{t.deadline}</b></span>
                          </div>
                        </div>

                        <div className="progress-row">
                          <div className="progress-track">
                            <div className={`progress-fill ${st.bar}`} style={{ width: `${t.progress_pct}%` }} />
                          </div>
                          <span className="progress-pct">{t.progress_pct}%</span>
                        </div>

                        {t.issue_reason && (
                          <div className={`issue-note-box ${t.status === "DELAYED" ? "is-warn" : ""}`}>
                            <b>Báo lỗi lên Giám đốc:</b> {t.issue_reason}
                          </div>
                        )}
                        {t.director_action_note && (
                          <div className="director-note-box">
                            <b>Giám đốc phòng:</b> {t.director_action_note}
                          </div>
                        )}

                        <div className="btn-row">
                          {t.status !== "COMPLETED" && t.status !== "DIRECTOR_RESOLVED" && (
                            <button className="btn btn-primary btn-sm" disabled={busy} onClick={() => handleRunTaskNow(t)}>
                              <Play size={13} /> Chạy ngay
                            </button>
                          )}
                          <button className="btn btn-secondary btn-sm" disabled={busy} onClick={() => setEditingAgentTask({ ...t })}>
                            <Pencil size={13} /> Sửa
                          </button>
                          <button className="btn btn-secondary btn-sm" onClick={() => openStatusModal(t)}>
                            Trạng thái / Báo lỗi
                          </button>
                          {(issue || t.status === "ESCALATED_TO_CEO") && (
                            <button className="btn btn-secondary btn-sm" onClick={() => openDirectorModal(t, "DIRECTOR_RESOLVE")}>
                              <Wrench size={13} /> Giám đốc xử lý
                            </button>
                          )}
                          <button className="btn btn-danger btn-sm" disabled={busy} onClick={() => handleDeleteAgentTask(t)}>
                            <Trash2 size={13} /> Xóa
                          </button>
                        </div>
                      </div>
                    );
                  })}
                </div>
              </>
            )}
          </div>
          )}

          {/* DEPARTMENT CHILD TAB 2: BÁO CÁO NHÂN VIÊN PHÒNG GỬI LÊN (/phong-ban/[deptSlug]/bao-cao) */}
          {deptSubView === "reports" && (
            <div style={{ display: "grid", gap: 16 }}>
              {selectedDeptId === "orch-marketing" && (
                <AdsWatchdogPanel
                  compactMode
                  onNotify={onNotify}
                  onDataChanged={async () => {
                    await loadDeptBoard(selectedDeptId);
                    await onDataChanged();
                  }}
                />
              )}
              {/* Per-Agent Submitted Report Cards */}
              <div className="card">
                <div className="card-head">
                  <h2>Báo cáo nhân sự — {selectedDeptDisplayName}</h2>
                  <button
                    className="btn btn-secondary btn-sm"
                    onClick={() => navWork("/ban-chu-tich/bao-cao/ho-so-trinh-duyet")}
                  >
                    Báo cáo Chủ tịch <ArrowUpRight size={13} />
                  </button>
                </div>

                {(deptEmployeeReports?.agent_reports_summary || []).length === 0 ? (
                  <p className="muted">Chưa có báo cáo giao việc nào từ nhân sự trong phòng này.</p>
                ) : (
                  <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fill, minmax(260px, 1fr))", gap: 10 }}>
                    {(deptEmployeeReports?.agent_reports_summary || []).map((ag: any) => (
                      <div
                        key={ag.agent_id}
                        style={{
                          border: "1px solid var(--border-hairline)",
                          borderRadius: 12,
                          padding: 13,
                          background: "#fff",
                          display: "flex",
                          flexDirection: "column",
                          justifyContent: "space-between",
                          gap: 8,
                        }}
                      >
                        <div>
                          <div className="row-head">
                            <div>
                              <code>{ag.employee_code}</code> <b>{ag.display_name}</b>
                            </div>
                            <span className="pill pill-ok">{ag.completed_count} xong</span>
                          </div>
                          <div className="muted" style={{ fontSize: "0.77rem", marginTop: 4 }}>
                            Đang làm: {ag.in_progress_count} · Sự cố: {ag.issue_count}
                          </div>
                          {ag.latest_report_summary && (
                            <div style={{ fontSize: "0.8rem", marginTop: 6, lineHeight: 1.4 }}>
                              {ag.latest_report_summary}
                            </div>
                          )}
                        </div>
                        <div className="btn-row">
                          <button
                            className="btn btn-secondary btn-sm"
                            onClick={() => openAgentLeaf(ag.employee_code, ag.display_name)}
                          >
                            Xem việc nhân sự
                          </button>
                          {ag.latest_artifact_path && (
                            <button
                              className="btn btn-primary btn-sm"
                              onClick={() => openArtifactPreview(ag.latest_artifact_path, `${ag.display_name} — Báo cáo`)}
                            >
                              <Eye size={12} /> Xem báo cáo
                            </button>
                          )}
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </div>

              {/* Submitted Report Documents from This Department */}
              <div className="card">
                <div className="card-head">
                  <h2>Tệp báo cáo đã nộp ({(deptEmployeeReports?.submitted_docs || []).length})</h2>
                </div>
                {(deptEmployeeReports?.submitted_docs || []).length === 0 ? (
                  <p className="muted">Chưa có báo cáo.</p>
                ) : (
                  <div className="table-wrap">
                    <table>
                      <thead>
                        <tr>
                          <th>Trạng thái</th>
                          <th>Tiêu đề báo cáo</th>
                          <th>Nhân sự lập</th>
                          <th>Cập nhật</th>
                          <th>Thao tác 1-Click</th>
                        </tr>
                      </thead>
                      <tbody>
                        {(deptEmployeeReports?.submitted_docs || []).slice(0, 10).map((doc: any) => (
                          <tr key={doc.id} className={!doc.is_read ? "report-row-unread" : ""}>
                            <td>
                              {doc.is_read ? (
                                <span className="pill pill-ok">Đã xem</span>
                              ) : (
                                <span className="pill pill-blue"><span className="unread-dot" /> Mới nộp</span>
                              )}
                            </td>
                            <td>
                              <b>{doc.title}</b>
                            </td>
                            <td><b>{doc.author_label}</b></td>
                            <td style={{ whiteSpace: "nowrap", fontSize: "0.8rem" }}>{doc.updated_at}</td>
                            <td>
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
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}
              </div>

              {/* Post-Task 6-Item Logs submitted by Employees */}
              {(deptEmployeeReports?.post_task_logs || []).length > 0 && (
                <div className="card">
                  <div className="card-head">
                    <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
                      <h2>Hậu kiểm 6 mục ({deptEmployeeReports.post_task_logs.length})</h2>
                      <span className="pill" style={{ fontSize: "0.72rem" }}>Tự động xóa sau 48 giờ</span>
                    </div>
                    <button
                      type="button"
                      className="btn btn-danger btn-sm"
                      onClick={handleClearAllPostTaskLogs}
                      title="Xóa toàn bộ danh sách Hậu kiểm 6 mục của phòng này"
                    >
                      <Trash2 size={12} /> Xóa tất cả
                    </button>
                  </div>
                  <div className="list-stack">
                    {deptEmployeeReports.post_task_logs.slice(0, 30).map((lg: any, idx: number) => (
                      <div className="list-row" key={lg.record_id || `${lg.task_id}-${lg.timestamp}-${idx}`}>
                        <div className="row-head">
                          <div style={{ flex: 1, minWidth: 0 }}>
                            <code>{lg.task_id || "LOG"}</code> <b>{lg.agent || "Agent"}</b> — {lg.summary}
                            {lg.timestamp && (
                              <span className="muted" style={{ fontSize: "0.74rem", marginLeft: 8 }}>
                                {lg.timestamp}
                              </span>
                            )}
                          </div>
                          <div className="btn-row" style={{ flexWrap: "nowrap", gap: 6 }}>
                            <span className={`pill ${lg.error && lg.error !== "NONE" ? "pill-danger" : "pill-ok"}`}>
                              {lg.status || "OK"}
                            </span>
                            <button
                              type="button"
                              className="btn btn-danger btn-sm"
                              onClick={() => handleDeletePostTaskLog(lg)}
                              title="Xóa mục hậu kiểm này"
                            >
                              <Trash2 size={12} /> Xóa
                            </button>
                          </div>
                        </div>
                        {lg.memory && <div className="muted" style={{ fontSize: "0.8rem" }}>Ký ức: {lg.memory}</div>}
                        {lg.lesson_learned && <div className="muted" style={{ fontSize: "0.78rem" }}>Kinh nghiệm: {lg.lesson_learned}</div>}
                      </div>
                    ))}
                  </div>
                </div>
              )}
            </div>
          )}
        </>
      )}

      {/* INLINE 1-CLICK OFFICE DOCS REPORT VIEWER MODAL */}
      {viewingArtifact && (
        <div className="modal-backdrop" onClick={() => setViewingArtifact(null)}>
          <div className="modal-sheet" style={{ width: "min(960px, calc(100vw - 24px))" }} onClick={(e) => e.stopPropagation()}>
            <div className="modal-header">
              <h2 style={{ margin: 0 }}>{viewingArtifact.title || "Báo cáo"}</h2>
              <div className="btn-row">
                {viewingArtifact.relative_path && (
                  <>
                    <a
                      className="btn btn-secondary btn-sm"
                      href={`/api/deliverables/export?path=${encodeURIComponent(viewingArtifact.relative_path)}&format=docx`}
                    >
                      <Download size={12} /> Word (.docx)
                    </a>
                    <a
                      className="btn btn-secondary btn-sm"
                      href={`/api/deliverables/export?path=${encodeURIComponent(viewingArtifact.relative_path)}&format=xlsx`}
                    >
                      <FileSpreadsheet size={12} /> Excel (.xlsx)
                    </a>
                  </>
                )}
                <button className="btn btn-ghost btn-sm" onClick={() => setViewingArtifact(null)}>
                  <X size={16} />
                </button>
              </div>
            </div>
            <div className="modal-body" style={{ maxHeight: "74vh", overflowY: "auto" }}>
              {viewingArtifact.loading ? (
                <p className="muted">Đang mở nội dung báo cáo...</p>
              ) : viewingArtifact.docs_html ? (
                <div className="office-docs-paper" dangerouslySetInnerHTML={{ __html: viewingArtifact.docs_html }} />
              ) : (
                <pre style={{ whiteSpace: "pre-wrap", fontSize: "0.84rem" }}>
                  {viewingArtifact.content || "Không có nội dung hiển thị."}
                </pre>
              )}
            </div>
          </div>
        </div>
      )}

      {/* ================================================================
          APPLE SHEET POPUPS — CLEAR, HIGH CONTRAST, BOTTOM-SHEET ON MOBILE
          ================================================================ */}

      {/* POPUP A: CHỦ TỊCH ĐƯA YÊU CẦU CHO CEO */}
      {showChairmanReqModal && (
        <div className="modal-backdrop" onClick={() => setShowChairmanReqModal(false)}>
          <div className="modal-sheet" onClick={(e) => e.stopPropagation()}>
            <div className="modal-header">
              <h2>Chủ tịch đưa yêu cầu cho Tổng Giám Đốc (CEO)</h2>
              <button className="btn btn-ghost btn-sm" onClick={() => setShowChairmanReqModal(false)}><X size={16} /></button>
            </div>
            <form onSubmit={handleCreateChairmanRequest}>
              <div className="modal-body form-stack">
                <label>
                  Tiêu đề yêu cầu chiến lược
                  <input
                    required
                    placeholder="VD: Ra mắt chiến dịch bán gói Công ty 1 Người trong 14 ngày"
                    value={chReqForm.title}
                    onChange={(e) => setChReqForm({ ...chReqForm, title: e.target.value })}
                  />
                </label>
                <label>
                  Chi tiết yêu cầu &amp; Kết quả kỳ vọng
                  <textarea
                    rows={3}
                    value={chReqForm.description}
                    onChange={(e) => setChReqForm({ ...chReqForm, description: e.target.value })}
                    placeholder="Mô tả rõ mục tiêu, KPI và phạm vi để CEO phân rã xuống các phòng..."
                  />
                </label>
                <div className="form-row-2">
                  <label>
                    Mức độ ưu tiên
                    <select value={chReqForm.priority} onChange={(e) => setChReqForm({ ...chReqForm, priority: e.target.value as any })}>
                      <option value="URGENT">Khẩn cấp</option>
                      <option value="HIGH">Cao</option>
                      <option value="MEDIUM">Trung bình</option>
                      <option value="LOW">Thấp</option>
                    </select>
                  </label>
                  <label>
                    Deadline tổng
                    <input type="date" value={chReqForm.deadline} onChange={(e) => setChReqForm({ ...chReqForm, deadline: e.target.value })} />
                  </label>
                </div>
                <div>
                  <div style={{ fontSize: "0.82rem", fontWeight: 600, marginBottom: 6 }}>
                    CEO tự động phân công ngay xuống các phòng ban:
                  </div>
                  <div className="dept-check-grid">
                    {departments
                      .filter((d) => d.department_id !== "orch-vp-chu-tich" && d.department_id !== "orch-ceo")
                      .map((d) => (
                        <label key={d.department_id} className="dept-check-item">
                          <input
                            type="checkbox"
                            checked={chReqForm.auto_assign_departments.includes(d.department_id)}
                            onChange={() => toggleDeptCheck(d.department_id)}
                          />
                          <span>{d.department_name}</span>
                        </label>
                      ))}
                  </div>
                </div>
                <label className="dept-check-item" style={{ background: "#ffffff" }}>
                  <input
                    type="checkbox"
                    checked={chReqForm.auto_cascade_to_agents}
                    onChange={(e) => setChReqForm({ ...chReqForm, auto_cascade_to_agents: e.target.checked })}
                  />
                  <span>CEO tự gọi phân công thẳng xuống các Agent bên dưới (tự dùng model khả dụng / 1-CEO nếu thiếu Key)</span>
                </label>
              </div>
              <div className="modal-footer">
                <button type="button" className="btn btn-secondary" onClick={() => setShowChairmanReqModal(false)}>Hủy</button>
                <button type="submit" className="btn btn-primary" disabled={busy}>Gửi yêu cầu cho CEO</button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* POPUP A2: SỬA YÊU CẦU CHỦ TỊCH */}
      {editingChairmanReq && (
        <div className="modal-backdrop" onClick={() => setEditingChairmanReq(null)}>
          <div className="modal-sheet" onClick={(e) => e.stopPropagation()}>
            <div className="modal-header">
              <h2>Sửa yêu cầu {editingChairmanReq.request_id}</h2>
              <button className="btn btn-ghost btn-sm" onClick={() => setEditingChairmanReq(null)}><X size={16} /></button>
            </div>
            <form onSubmit={handleSaveChairmanReqEdit}>
              <div className="modal-body form-stack">
                <label>
                  Tiêu đề yêu cầu chiến lược
                  <input
                    required
                    value={editingChairmanReq.title}
                    onChange={(e) => setEditingChairmanReq({ ...editingChairmanReq, title: e.target.value })}
                  />
                </label>
                <label>
                  Chi tiết yêu cầu &amp; Kết quả kỳ vọng
                  <textarea
                    rows={3}
                    value={editingChairmanReq.description}
                    onChange={(e) => setEditingChairmanReq({ ...editingChairmanReq, description: e.target.value })}
                  />
                </label>
                <div className="form-row-2">
                  <label>
                    Mức độ ưu tiên
                    <select
                      value={editingChairmanReq.priority}
                      onChange={(e) => setEditingChairmanReq({ ...editingChairmanReq, priority: e.target.value as any })}
                    >
                      <option value="URGENT">Khẩn cấp</option>
                      <option value="HIGH">Cao</option>
                      <option value="MEDIUM">Trung bình</option>
                      <option value="LOW">Thấp</option>
                    </select>
                  </label>
                  <label>
                    Deadline tổng
                    <input
                      value={editingChairmanReq.deadline}
                      onChange={(e) => setEditingChairmanReq({ ...editingChairmanReq, deadline: e.target.value })}
                    />
                  </label>
                </div>
                <div className="form-row-2">
                  <label>
                    Trạng thái
                    <select
                      value={editingChairmanReq.status}
                      onChange={(e) => setEditingChairmanReq({ ...editingChairmanReq, status: e.target.value as any })}
                    >
                      <option value="OPEN">Mở mới</option>
                      <option value="IN_PROGRESS">Đang triển khai</option>
                      <option value="COMPLETED">Hoàn thành</option>
                      <option value="DELAYED">Chậm tiến độ</option>
                    </select>
                  </label>
                  <label>
                    Tiến độ tổng ({editingChairmanReq.progress_pct}%)
                    <input
                      type="range"
                      min={0}
                      max={100}
                      step={5}
                      value={editingChairmanReq.progress_pct}
                      onChange={(e) => setEditingChairmanReq({ ...editingChairmanReq, progress_pct: Number(e.target.value) })}
                    />
                  </label>
                </div>
              </div>
              <div className="modal-footer">
                <button type="button" className="btn btn-secondary" onClick={() => setEditingChairmanReq(null)}>Hủy</button>
                <button type="submit" className="btn btn-primary" disabled={busy}>Lưu thay đổi</button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* POPUP B: CEO GIAO VIỆC XUỐNG PHÒNG BAN */}
      {showCeoAssignModal && (
        <div className="modal-backdrop" onClick={() => setShowCeoAssignModal(false)}>
          <div className="modal-sheet" onClick={(e) => e.stopPropagation()}>
            <div className="modal-header">
              <h2>Phòng CEO — Phân công đầu việc xuống đơn vị</h2>
              <button className="btn btn-ghost btn-sm" onClick={() => setShowCeoAssignModal(false)}><X size={16} /></button>
            </div>
            <form onSubmit={handleCreateCeoAssignment}>
              <div className="modal-body form-stack">
                <label>
                  Thuộc yêu cầu Chủ tịch (tùy chọn)
                  <select value={ceoAsgForm.chairman_request_id} onChange={(e) => setCeoAsgForm({ ...ceoAsgForm, chairman_request_id: e.target.value })}>
                    <option value="">-- Độc lập của CEO --</option>
                    {chairmanReqs.map((r) => (
                      <option key={r.request_id} value={r.request_id}>{r.request_id} — {r.title}</option>
                    ))}
                  </select>
                </label>
                <label>
                  Phòng ban / Đơn vị nhận việc
                  <select value={ceoAsgForm.department_id} onChange={(e) => setCeoAsgForm({ ...ceoAsgForm, department_id: e.target.value })}>
                    {departments.map((d) => (
                      <option key={d.department_id} value={d.department_id}>{d.department_name}</option>
                    ))}
                  </select>
                </label>
                <label>
                  Tên đầu việc giao cho phòng
                  <input required value={ceoAsgForm.title} onChange={(e) => setCeoAsgForm({ ...ceoAsgForm, title: e.target.value })} placeholder="VD: Sản xuất 10 video case study NextAI..." />
                </label>
                <label>
                  Yêu cầu chi tiết &amp; Tiêu chuẩn bàn giao
                  <textarea rows={3} value={ceoAsgForm.description} onChange={(e) => setCeoAsgForm({ ...ceoAsgForm, description: e.target.value })} />
                </label>
                <div className="form-row-2">
                  <label>
                    Ưu tiên
                    <select value={ceoAsgForm.priority} onChange={(e) => setCeoAsgForm({ ...ceoAsgForm, priority: e.target.value as any })}>
                      <option value="URGENT">Khẩn cấp</option>
                      <option value="HIGH">Cao</option>
                      <option value="MEDIUM">Trung bình</option>
                      <option value="LOW">Thấp</option>
                    </select>
                  </label>
                  <label>
                    Deadline hoàn thành
                    <input type="date" value={ceoAsgForm.deadline} onChange={(e) => setCeoAsgForm({ ...ceoAsgForm, deadline: e.target.value })} />
                  </label>
                </div>
              </div>
              <div className="modal-footer">
                <button type="button" className="btn btn-secondary" onClick={() => setShowCeoAssignModal(false)}>Hủy</button>
                <button type="submit" className="btn btn-primary" disabled={busy}>Phân công xuống đơn vị</button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* POPUP C: SỬA ĐẦU VIỆC CEO PHÂN CÔNG XUỐNG ĐƠN VỊ */}
      {editingCeoAsg && (
        <div className="modal-backdrop" onClick={() => setEditingCeoAsg(null)}>
          <div className="modal-sheet" onClick={(e) => e.stopPropagation()}>
            <div className="modal-header">
              <h2>Sửa đầu việc {editingCeoAsg.assignment_id}</h2>
              <button className="btn btn-ghost btn-sm" onClick={() => setEditingCeoAsg(null)}><X size={16} /></button>
            </div>
            <form onSubmit={handleSaveCeoAssignmentEdit}>
              <div className="modal-body form-stack">
                <label>
                  Phòng ban / Đơn vị phụ trách
                  <select
                    value={editingCeoAsg.department_id}
                    onChange={(e) => setEditingCeoAsg({ ...editingCeoAsg, department_id: e.target.value })}
                  >
                    {departments.map((d) => (
                      <option key={d.department_id} value={d.department_id}>{d.department_name}</option>
                    ))}
                  </select>
                </label>
                <label>
                  Tên đầu việc
                  <input
                    required
                    value={editingCeoAsg.title}
                    onChange={(e) => setEditingCeoAsg({ ...editingCeoAsg, title: e.target.value })}
                  />
                </label>
                <label>
                  Nội dung yêu cầu &amp; Tiêu chuẩn bàn giao
                  <textarea
                    rows={3}
                    value={editingCeoAsg.description}
                    onChange={(e) => setEditingCeoAsg({ ...editingCeoAsg, description: e.target.value })}
                  />
                </label>
                <div className="form-row-2">
                  <label>
                    Mức ưu tiên
                    <select
                      value={editingCeoAsg.priority}
                      onChange={(e) => setEditingCeoAsg({ ...editingCeoAsg, priority: e.target.value as any })}
                    >
                      <option value="URGENT">Khẩn cấp</option>
                      <option value="HIGH">Cao</option>
                      <option value="MEDIUM">Trung bình</option>
                      <option value="LOW">Thấp</option>
                    </select>
                  </label>
                  <label>
                    Deadline
                    <input
                      value={editingCeoAsg.deadline}
                      onChange={(e) => setEditingCeoAsg({ ...editingCeoAsg, deadline: e.target.value })}
                    />
                  </label>
                </div>
                <div className="form-row-2">
                  <label>
                    Tình trạng đơn vị
                    <select
                      value={editingCeoAsg.status}
                      onChange={(e) => setEditingCeoAsg({ ...editingCeoAsg, status: e.target.value as CeoAssignmentStatus })}
                    >
                      <option value="NOT_STARTED">Chưa bắt đầu</option>
                      <option value="IN_PROGRESS">Đang thực hiện</option>
                      <option value="COMPLETED">Hoàn thành</option>
                      <option value="DELAYED">Chậm tiến độ</option>
                      <option value="BLOCKED_ISSUE">Có sự cố chặn</option>
                      <option value="ESCALATED_TO_CHAIRMAN">Đã báo Chủ tịch</option>
                    </select>
                  </label>
                  <label>
                    Tiến độ hoàn thành ({editingCeoAsg.progress_pct}%)
                    <input
                      type="range"
                      min={0}
                      max={100}
                      step={5}
                      value={editingCeoAsg.progress_pct}
                      onChange={(e) => setEditingCeoAsg({ ...editingCeoAsg, progress_pct: Number(e.target.value) })}
                    />
                  </label>
                </div>
                <label>
                  Ghi chú điều phối / Sự cố
                  <textarea
                    rows={2}
                    value={editingCeoAsg.escalation_note}
                    onChange={(e) => setEditingCeoAsg({ ...editingCeoAsg, escalation_note: e.target.value })}
                  />
                </label>
              </div>
              <div className="modal-footer">
                <button type="button" className="btn btn-secondary" onClick={() => setEditingCeoAsg(null)}>Hủy</button>
                <button type="submit" className="btn btn-primary" disabled={busy}>Lưu thay đổi</button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* POPUP D: PHÒNG BAN GIAO VIỆC CHO TỪNG AGENT (1 LẦN HOẶC LẶP HẰNG NGÀY) */}
      {showAgentTaskModal && (
        <div className="modal-backdrop" onClick={() => setShowAgentTaskModal(false)}>
          <div className="modal-sheet" onClick={(e) => e.stopPropagation()}>
            <div className="modal-header">
              <h2>Giao việc cho Agent — {deptName}</h2>
              <button className="btn btn-ghost btn-sm" onClick={() => setShowAgentTaskModal(false)}><X size={16} /></button>
            </div>
            <form onSubmit={handleCreateAgentTask}>
              <div className="modal-body form-stack">
                <label>
                  Chọn Agent phụ trách
                  <select
                    required
                    value={agentTaskForm.agent_id || deptAgents[0]?.id || ""}
                    onChange={(e) => setAgentTaskForm({ ...agentTaskForm, agent_id: e.target.value })}
                  >
                    {deptAgents.map((a) => (
                      <option key={a.id} value={a.id}>
                        {a.employee_code} — {a.display_name} ({a.job_title})
                      </option>
                    ))}
                  </select>
                </label>
                <div className="form-row-2">
                  <label>
                    Loại công việc
                    <select
                      value={agentTaskForm.task_type}
                      onChange={(e) =>
                        setAgentTaskForm({
                          ...agentTaskForm,
                          task_type: e.target.value as TaskFrequency,
                          schedule_label: e.target.value === "DAILY_RECURRING" ? "Hằng ngày · 09:00" : "Việc 1 lần",
                          deadline: e.target.value === "DAILY_RECURRING" ? "Hằng ngày 18:00" : "2026-12-15",
                        })
                      }
                    >
                      <option value="ONE_TIME">Việc 1 lần (One-time)</option>
                      <option value="DAILY_RECURRING">Việc lặp lại hằng ngày (Daily)</option>
                    </select>
                  </label>
                  <label>
                    Lịch lặp / Thời hạn
                    <input
                      value={agentTaskForm.task_type === "DAILY_RECURRING" ? agentTaskForm.schedule_label : agentTaskForm.deadline}
                      onChange={(e) =>
                        agentTaskForm.task_type === "DAILY_RECURRING"
                          ? setAgentTaskForm({ ...agentTaskForm, schedule_label: e.target.value, deadline: e.target.value })
                          : setAgentTaskForm({ ...agentTaskForm, deadline: e.target.value })
                      }
                      placeholder={agentTaskForm.task_type === "DAILY_RECURRING" ? "VD: Hằng ngày · 08:30" : "VD: 2026-12-15"}
                    />
                  </label>
                </div>
                <label>
                  Tên công việc giao cho Agent
                  <input required value={agentTaskForm.title} onChange={(e) => setAgentTaskForm({ ...agentTaskForm, title: e.target.value })} />
                </label>
                <label>
                  Hướng dẫn &amp; Kết quả đầu ra
                  <textarea rows={3} value={agentTaskForm.description} onChange={(e) => setAgentTaskForm({ ...agentTaskForm, description: e.target.value })} />
                </label>
                {deptCeoAssignments.length > 0 && (
                  <label>
                    Liên kết đầu việc CEO (tùy chọn)
                    <select value={agentTaskForm.ceo_assignment_id} onChange={(e) => setAgentTaskForm({ ...agentTaskForm, ceo_assignment_id: e.target.value })}>
                      <option value="">-- Việc nội bộ phòng --</option>
                      {deptCeoAssignments.map((a) => (
                        <option key={a.assignment_id} value={a.assignment_id}>{a.assignment_id} — {a.title}</option>
                      ))}
                    </select>
                  </label>
                )}
              </div>
              <div className="modal-footer">
                <button type="button" className="btn btn-secondary" onClick={() => setShowAgentTaskModal(false)}>Hủy</button>
                <button type="submit" className="btn btn-primary" disabled={busy}>Giao việc cho Agent</button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* POPUP D2: SỬA CHI TIẾT NHIỆM VỤ AGENT */}
      {editingAgentTask && (
        <div className="modal-backdrop" onClick={() => setEditingAgentTask(null)}>
          <div className="modal-sheet" onClick={(e) => e.stopPropagation()}>
            <div className="modal-header">
              <h2>Sửa nhiệm vụ {editingAgentTask.task_id}</h2>
              <button className="btn btn-ghost btn-sm" onClick={() => setEditingAgentTask(null)}><X size={16} /></button>
            </div>
            <form onSubmit={handleSaveAgentTaskEdit}>
              <div className="modal-body form-stack">
                <label>
                  Agent phụ trách
                  <select
                    value={editingAgentTask.agent_id}
                    onChange={(e) => setEditingAgentTask({ ...editingAgentTask, agent_id: e.target.value })}
                  >
                    {deptAgents.map((a) => (
                      <option key={a.id} value={a.id}>
                        {a.employee_code} — {a.display_name} ({a.job_title})
                      </option>
                    ))}
                  </select>
                </label>
                <label>
                  Tên nhiệm vụ
                  <input
                    required
                    value={editingAgentTask.title}
                    onChange={(e) => setEditingAgentTask({ ...editingAgentTask, title: e.target.value })}
                  />
                </label>
                <label>
                  Hướng dẫn &amp; Kết quả đầu ra
                  <textarea
                    rows={3}
                    value={editingAgentTask.description}
                    onChange={(e) => setEditingAgentTask({ ...editingAgentTask, description: e.target.value })}
                  />
                </label>
                <div className="form-row-2">
                  <label>
                    Loại công việc
                    <select
                      value={editingAgentTask.task_type}
                      onChange={(e) =>
                        setEditingAgentTask({
                          ...editingAgentTask,
                          task_type: e.target.value as TaskFrequency,
                        })
                      }
                    >
                      <option value="ONE_TIME">Việc 1 lần (One-time)</option>
                      <option value="DAILY_RECURRING">Việc lặp lại hằng ngày (Daily)</option>
                    </select>
                  </label>
                  <label>
                    Lịch thực hiện
                    <input
                      value={editingAgentTask.schedule_label}
                      onChange={(e) => setEditingAgentTask({ ...editingAgentTask, schedule_label: e.target.value })}
                    />
                  </label>
                </div>
                <div className="form-row-2">
                  <label>
                    Mức ưu tiên
                    <select
                      value={editingAgentTask.priority}
                      onChange={(e) => setEditingAgentTask({ ...editingAgentTask, priority: e.target.value as any })}
                    >
                      <option value="URGENT">Khẩn cấp</option>
                      <option value="HIGH">Cao</option>
                      <option value="MEDIUM">Trung bình</option>
                      <option value="LOW">Thấp</option>
                    </select>
                  </label>
                  <label>
                    Deadline
                    <input
                      value={editingAgentTask.deadline}
                      onChange={(e) => setEditingAgentTask({ ...editingAgentTask, deadline: e.target.value })}
                    />
                  </label>
                </div>
                <div className="form-row-2">
                  <label>
                    Trạng thái
                    <select
                      value={editingAgentTask.status}
                      onChange={(e) => {
                        const next = e.target.value as AgentTaskStatus;
                        setEditingAgentTask({
                          ...editingAgentTask,
                          status: next,
                          progress_pct: next === "COMPLETED" ? 100 : editingAgentTask.progress_pct,
                        });
                      }}
                    >
                      <option value="TODO">Chờ thực hiện</option>
                      <option value="IN_PROGRESS">Đang làm</option>
                      <option value="COMPLETED">Đã xử lý xong</option>
                      <option value="DELAYED">Chậm tiến độ</option>
                      <option value="AGENT_ERROR">Agent bị lỗi</option>
                      <option value="CANNOT_HANDLE">Không làm được</option>
                      <option value="DIRECTOR_RESOLVED">Giám đốc đã xử lý</option>
                      <option value="ESCALATED_TO_CEO">Đã đẩy cấp trên</option>
                    </select>
                  </label>
                  <label>
                    Tiến độ ({editingAgentTask.progress_pct}%)
                    <input
                      type="range"
                      min={0}
                      max={100}
                      step={5}
                      value={editingAgentTask.progress_pct}
                      onChange={(e) => setEditingAgentTask({ ...editingAgentTask, progress_pct: Number(e.target.value) })}
                    />
                  </label>
                </div>
              </div>
              <div className="modal-footer">
                <button type="button" className="btn btn-secondary" onClick={() => setEditingAgentTask(null)}>Hủy</button>
                <button type="submit" className="btn btn-primary" disabled={busy}>Lưu thay đổi</button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* POPUP E: CẬP NHẬT TRẠNG THÁI AGENT / BÁO LỖI LÊN GIÁM ĐỐC */}
      {statusModalTask && (
        <div className="modal-backdrop" onClick={() => setStatusModalTask(null)}>
          <div className="modal-sheet" onClick={(e) => e.stopPropagation()}>
            <div className="modal-header">
              <h2>Cập nhật tình trạng {statusModalTask.task_id}</h2>
              <button className="btn btn-ghost btn-sm" onClick={() => setStatusModalTask(null)}><X size={16} /></button>
            </div>
            <form onSubmit={handleStatusUpdateSubmit}>
              <div className="modal-body form-stack">
                <div className="muted">
                  <b>{statusModalTask.agent_display_name}</b> ({statusModalTask.employee_code}) — {statusModalTask.title}
                </div>
                <label>
                  Trạng thái thực hiện
                  <select
                    value={statusUpdateForm.status}
                    onChange={(e) => {
                      const next = e.target.value as AgentTaskStatus;
                      setStatusUpdateForm({
                        ...statusUpdateForm,
                        status: next,
                        progress_pct: next === "COMPLETED" ? 100 : statusUpdateForm.progress_pct,
                      });
                    }}
                  >
                    <option value="IN_PROGRESS">Đang làm bình thường</option>
                    <option value="COMPLETED">Đã xử lý xong (100%)</option>
                    <option value="DELAYED">Chậm tiến độ (Tự báo Giám đốc phòng)</option>
                    <option value="AGENT_ERROR">Agent bị lỗi kỹ thuật (Tự báo Giám đốc phòng)</option>
                    <option value="CANNOT_HANDLE">Agent không làm được (Tự báo Giám đốc phòng)</option>
                  </select>
                </label>
                <label>
                  Tiến độ ({statusUpdateForm.progress_pct}%)
                  <input
                    type="range"
                    min={0}
                    max={100}
                    step={5}
                    value={statusUpdateForm.progress_pct}
                    onChange={(e) => setStatusUpdateForm({ ...statusUpdateForm, progress_pct: Number(e.target.value) })}
                  />
                </label>
                {isTaskIssue(statusUpdateForm.status) && (
                  <label>
                    Chi tiết lỗi / lý do chậm gửi Giám đốc phòng
                    <textarea
                      rows={3}
                      required
                      placeholder="Nêu rõ lỗi gặp phải, điểm nghẽn hoặc tài nguyên còn thiếu để Giám đốc phòng xử lý..."
                      value={statusUpdateForm.issue_reason}
                      onChange={(e) => setStatusUpdateForm({ ...statusUpdateForm, issue_reason: e.target.value })}
                    />
                  </label>
                )}
              </div>
              <div className="modal-footer">
                <button type="button" className="btn btn-secondary" onClick={() => setStatusModalTask(null)}>Hủy</button>
                <button
                  type="submit"
                  className={`btn ${isTaskIssue(statusUpdateForm.status) ? "btn-danger" : "btn-primary"}`}
                  disabled={busy}
                >
                  {isTaskIssue(statusUpdateForm.status) ? "Gửi báo cáo lỗi lên Giám đốc" : "Lưu cập nhật"}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* POPUP F: GIÁM ĐỐC PHÒNG TRỰC TIẾP XỬ LÝ SỰ CỐ / ĐẨY CẤP TRÊN */}
      {directorModalTask && (
        <div className="modal-backdrop" onClick={() => setDirectorModalTask(null)}>
          <div className="modal-sheet" onClick={(e) => e.stopPropagation()}>
            <div className="modal-header">
              <h2>Giám đốc xử lý sự cố {directorModalTask.task_id}</h2>
              <button className="btn btn-ghost btn-sm" onClick={() => setDirectorModalTask(null)}><X size={16} /></button>
            </div>
            <form onSubmit={handleDirectorActionSubmit}>
              <div className="modal-body form-stack">
                <div className="issue-note-box">
                  <b>{directorModalTask.agent_display_name}</b> ({TASK_STATUS_META[directorModalTask.status]?.label}):{" "}
                  {directorModalTask.issue_reason || "Cần Giám đốc can thiệp xử lý."}
                </div>

                <label>
                  Phương án xử lý của Giám đốc phòng
                  <select
                    value={directorForm.mode}
                    onChange={(e) => setDirectorForm({ ...directorForm, mode: e.target.value as any })}
                  >
                    <option value="DIRECTOR_RESOLVE">1. Giám đốc trực tiếp xử lý &amp; đóng sự cố (100%)</option>
                    <option value="REASSIGN_AGENT">2. Điều phối giao lại cho Agent khác trong phòng</option>
                    <option value="ESCALATE_UP">3. Vượt thẩm quyền phòng — Đẩy lên CEO / Chủ tịch</option>
                  </select>
                </label>

                {directorForm.mode === "REASSIGN_AGENT" && (
                  <label>
                    Chọn Agent tiếp nhận thay thế
                    <select
                      required
                      value={directorForm.new_agent_id}
                      onChange={(e) => setDirectorForm({ ...directorForm, new_agent_id: e.target.value })}
                    >
                      {deptAgents.map((a) => (
                        <option key={a.id} value={a.id}>
                          {a.employee_code} — {a.display_name} ({a.ai_provider}/{a.ai_model})
                        </option>
                      ))}
                    </select>
                  </label>
                )}

                {directorForm.mode === "ESCALATE_UP" && (
                  <label>
                    Cấp tiếp nhận xử lý
                    <select
                      value={directorForm.escalate_to}
                      onChange={(e) => setDirectorForm({ ...directorForm, escalate_to: e.target.value as "CEO" | "CHAIRMAN" })}
                    >
                      <option value="CEO">Đẩy lên Tổng Giám Đốc (CEO) điều phối liên phòng</option>
                      <option value="CHAIRMAN">Đẩy thẳng lên Chủ tịch (tạo phiếu Escalation duyệt ngay)</option>
                    </select>
                  </label>
                )}

                <label>
                  Ghi chú chỉ đạo của Giám đốc phòng
                  <textarea
                    rows={3}
                    placeholder="Ghi rõ cách đã tháo gỡ hoặc đề xuất phương án gửi cấp trên..."
                    value={directorForm.note}
                    onChange={(e) => setDirectorForm({ ...directorForm, note: e.target.value })}
                  />
                </label>
              </div>
              <div className="modal-footer">
                <button type="button" className="btn btn-secondary" onClick={() => setDirectorModalTask(null)}>Hủy</button>
                <button
                  type="submit"
                  className={`btn ${directorForm.mode === "ESCALATE_UP" ? "btn-danger" : "btn-primary"}`}
                  disabled={busy}
                >
                  {directorForm.mode === "DIRECTOR_RESOLVE" ? (
                    <><CheckCircle2 size={14} /> Xác nhận đã xử lý</>
                  ) : directorForm.mode === "REASSIGN_AGENT" ? (
                    <><UserCheck size={14} /> Giao lại cho Agent mới</>
                  ) : (
                    <><ArrowUpRight size={14} /> Đẩy lên cấp trên ngay</>
                  )}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </>
  );
}
