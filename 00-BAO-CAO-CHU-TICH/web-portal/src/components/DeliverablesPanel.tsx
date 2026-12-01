"use client";

import React, { useCallback, useEffect, useMemo, useState } from "react";
import {
  Check,
  CheckCheck,
  CheckCircle2,
  ChevronLeft,
  ChevronRight,
  ClipboardCheck,
  Copy,
  Download,
  Eye,
  FileSpreadsheet,
  FileText,
  FolderOpen,
  History,
  Mail,
  MailOpen,
  Printer,
  Send,
  Trash2,
  X,
} from "lucide-react";
import type { DepartmentSummary } from "@/lib/types";
import type {
  CompletedTaskWithEvidence,
  DeliverableArtifact,
  ReportDispatchRecord,
} from "@/lib/deliverables-service";

interface DeliverablesPanelProps {
  departments: DepartmentSummary[];
  onNotify: (msg: string, err?: boolean) => void;
  onDataChanged?: () => Promise<void>;
}

const REPORTS_PAGE_SIZE = 10;

function formatSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

function humanizeReportTitle(filename: string): string {
  const noExt = (filename || "").replace(/\.[^.]+$/, "");
  const head = noExt.split("_PHONG-")[0];
  return (
    head
      .replace(/_/g, " · ")
      .replace(/-/g, " ")
      .replace(/([a-z])([A-Z])/g, "$1 $2")
      .replace(/\s+/g, " ")
      .trim() || noExt
  );
}

export default function DeliverablesPanel({
  departments,
  onNotify,
  onDataChanged,
}: DeliverablesPanelProps) {
  const [subView, setSubView] = useState<"artifacts" | "tasks" | "logs" | "dispatches">("artifacts");
  const [deptFilter, setDeptFilter] = useState("");
  const [readFilter, setReadFilter] = useState<"ALL" | "UNREAD" | "READ">("ALL");
  const [originFilter, setOriginFilter] = useState<"ALL" | "LIVE" | "DEMO_SEED">("ALL");
  const [search, setSearch] = useState("");
  const [artifactPage, setArtifactPage] = useState(1);
  const [deletingPath, setDeletingPath] = useState("");
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    setArtifactPage(1);
  }, [deptFilter, readFilter, search, subView]);

  const [summary, setSummary] = useState<any>(null);
  const [completedTasks, setCompletedTasks] = useState<CompletedTaskWithEvidence[]>([]);
  const [artifacts, setArtifacts] = useState<DeliverableArtifact[]>([]);
  const [postLogs, setPostLogs] = useState<any[]>([]);
  const [dispatches, setDispatches] = useState<ReportDispatchRecord[]>([]);

  // Live Office Docs Reader Modal
  const [previewLoading, setPreviewLoading] = useState(false);
  const [previewMode, setPreviewMode] = useState<"docs" | "raw">("docs");
  const [previewFile, setPreviewFile] = useState<{
    filename: string;
    relative_path: string;
    seo_slug: string;
    seo_url: string;
    department_name: string;
    department_code: string;
    folder_kind: string;
    ext: string;
    is_binary_office: boolean;
    size_bytes: number;
    updated_at: string;
    truncated: boolean;
    filename_compliant: boolean;
    is_read: boolean;
    read_at: string | null;
    content: string;
    docs_html: string;
  } | null>(null);

  // Send & Share Popup
  const [shareTarget, setShareTarget] = useState<{
    filename: string;
    relative_path: string;
    seo_slug: string;
    seo_url: string;
    department_name: string;
    ext: string;
  } | null>(null);
  const [sendForm, setSendForm] = useState({
    channel: "INTERNAL_DEPARTMENT" as "INTERNAL_DEPARTMENT" | "EMAIL" | "WEBHOOK",
    format: "docx" as "docx" | "xlsx" | "docs" | "original",
    recipient: "orch-ceo",
    note: "",
  });

  const loadDeliverables = useCallback(async () => {
    try {
      const r = await fetch("/api/deliverables").then((x) => x.json());
      if (r.ok) {
        setSummary(r.summary || null);
        setCompletedTasks(r.completed_tasks || []);
        setArtifacts(r.artifacts || []);
        setPostLogs(r.post_logs || []);
        setDispatches(r.recent_dispatches || []);
      }
    } catch {}
  }, []);

  useEffect(() => {
    loadDeliverables();
  }, [loadDeliverables]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      setPreviewFile(null);
      setShareTarget(null);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  const exportUrl = (slugOrPath: string, format: "docx" | "xlsx" | "docs" | "original", isSlug = true) =>
    `/api/deliverables/export?${isSlug ? "slug" : "file"}=${encodeURIComponent(slugOrPath)}&format=${format}`;

  const getFullSeoUrl = (seoUrl: string) =>
    typeof window !== "undefined" ? `${window.location.origin}${seoUrl}` : seoUrl;

  const openFilePreview = async (target: string, isSlug = false) => {
    if (!target) {
      onNotify("Đầu việc này chưa gắn đường dẫn tệp kết quả cụ thể.", true);
      return;
    }
    setPreviewLoading(true);
    try {
      const q = isSlug
        ? `slug=${encodeURIComponent(target)}&markRead=1`
        : `file=${encodeURIComponent(target)}&markRead=1`;
      const r = await fetch(`/api/deliverables?${q}`).then((x) => x.json());
      if (!r.ok) throw new Error(r.error);
      setPreviewMode("docs");
      setPreviewFile(r.file);
      await loadDeliverables();
      if (onDataChanged) await onDataChanged();
    } catch (err: any) {
      onNotify(err?.message || "Không mở được tệp kết quả", true);
    } finally {
      setPreviewLoading(false);
    }
  };

  const handleToggleReadState = async (relPath: string, nextRead: boolean) => {
    setBusy(true);
    try {
      const r = await fetch("/api/deliverables", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: nextRead ? "MARK_READ" : "MARK_UNREAD",
          relative_path: relPath,
        }),
      }).then((x) => x.json());
      if (!r.ok) throw new Error(r.error);
      if (previewFile && previewFile.relative_path === relPath) {
        setPreviewFile({ ...previewFile, is_read: r.result.is_read, read_at: r.result.read_at });
      }
      onNotify(nextRead ? "Đã đánh dấu báo cáo là Đã đọc." : "Đã chuyển báo cáo về Chưa đọc.");
      await loadDeliverables();
      if (onDataChanged) await onDataChanged();
    } catch (err: any) {
      onNotify(err?.message || "Lỗi cập nhật trạng thái đọc", true);
    } finally {
      setBusy(false);
    }
  };

  const handleMarkAllRead = async () => {
    setBusy(true);
    try {
      const r = await fetch("/api/deliverables", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "MARK_ALL_READ", department_id: deptFilter }),
      }).then((x) => x.json());
      if (!r.ok) throw new Error(r.error);
      onNotify(`Đã đánh dấu ${r.result.marked_count} báo cáo là Đã đọc.`);
      await loadDeliverables();
      if (onDataChanged) await onDataChanged();
    } catch (err: any) {
      onNotify(err?.message || "Lỗi đánh dấu đã đọc tất cả", true);
    } finally {
      setBusy(false);
    }
  };

  const openShareModal = (item: {
    filename: string;
    relative_path: string;
    seo_slug: string;
    seo_url: string;
    department_name: string;
    ext: string;
  }) => {
    setShareTarget(item);
    setSendForm({
      channel: "INTERNAL_DEPARTMENT",
      format: "docx",
      recipient: departments[0]?.department_id || "orch-ceo",
      note: "",
    });
  };

  const handleSendSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!shareTarget) return;
    setBusy(true);
    try {
      const r = await fetch("/api/deliverables/share", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          slug: shareTarget.seo_slug,
          ...sendForm,
        }),
      }).then((x) => x.json());
      if (!r.ok) throw new Error(r.error);
      onNotify(r.record.status_detail || "Đã gửi báo cáo thành công.", r.record.status === "FAILED");
      if (r.mailto_url && typeof window !== "undefined") {
        window.location.href = r.mailto_url;
      }
      setShareTarget(null);
      await loadDeliverables();
    } catch (err: any) {
      onNotify(err?.message || "Lỗi gửi báo cáo", true);
    } finally {
      setBusy(false);
    }
  };

  const handleDeleteArtifact = async (item: { relative_path: string; filename: string }) => {
    const cleanTitle = humanizeReportTitle(item.filename);
    if (!window.confirm(`Xác nhận xóa vĩnh viễn báo cáo "${cleanTitle}"?`)) return;
    setDeletingPath(item.relative_path);
    try {
      const r = await fetch(`/api/deliverables?path=${encodeURIComponent(item.relative_path)}`, {
        method: "DELETE",
      }).then((x) => x.json());
      if (!r.ok) throw new Error(r.error || "Không xóa được báo cáo.");
      onNotify(`Đã xóa báo cáo "${cleanTitle}".`);
      if (previewFile?.relative_path === item.relative_path) setPreviewFile(null);
      await loadDeliverables();
      if (onDataChanged) await onDataChanged();
    } catch (err: any) {
      onNotify(err?.message || "Lỗi xóa báo cáo", true);
    } finally {
      setDeletingPath("");
    }
  };

  const filteredArtifacts = useMemo(() => {
    return artifacts.filter((a) => {
      if (deptFilter && a.department_id !== deptFilter) return false;
      if (readFilter === "UNREAD" && a.is_read) return false;
      if (readFilter === "READ" && !a.is_read) return false;
      if (search.trim()) {
        const q = search.toLowerCase();
        if (!`${a.filename} ${humanizeReportTitle(a.filename)} ${a.department_name} ${a.folder_kind}`.toLowerCase().includes(q)) return false;
      }
      return true;
    });
  }, [artifacts, deptFilter, readFilter, search]);

  const totalArtifactPages = Math.max(1, Math.ceil(filteredArtifacts.length / REPORTS_PAGE_SIZE));
  const safeArtifactPage = Math.min(artifactPage, totalArtifactPages);
  const pagedArtifacts = useMemo(
    () => filteredArtifacts.slice((safeArtifactPage - 1) * REPORTS_PAGE_SIZE, safeArtifactPage * REPORTS_PAGE_SIZE),
    [filteredArtifacts, safeArtifactPage]
  );

  const filteredTasks = useMemo(() => {
    return completedTasks.filter((t) => {
      if (deptFilter && t.department_id !== deptFilter) return false;
      if (originFilter !== "ALL" && (t.data_origin || "DEMO_SEED") !== originFilter) return false;
      if (search.trim()) {
        const q = search.toLowerCase();
        if (!`${t.task_id} ${t.title} ${t.agent_display_name} ${t.department_name} ${t.post_log_summary}`.toLowerCase().includes(q)) return false;
      }
      return true;
    });
  }, [completedTasks, deptFilter, originFilter, search]);

  const filteredLogs = useMemo(() => {
    return postLogs.filter((l) => {
      if (deptFilter && l.department_id !== deptFilter) return false;
      if (search.trim()) {
        const q = search.toLowerCase();
        if (!`${l.task_id} ${l.agent} ${l.summary} ${l.output_file} ${l.lesson_learned}`.toLowerCase().includes(q)) return false;
      }
      return true;
    });
  }, [postLogs, deptFilter, search]);

  const unreadCount = summary?.unread_count ?? artifacts.filter((a) => !a.is_read).length;
  const readCount = summary?.read_count ?? artifacts.filter((a) => a.is_read).length;

  return (
    <>
      <div className="metric-grid">
        <div className="metric-card">
          <div className="metric-label">Báo cáo mới (Chưa đọc)</div>
          <div className="metric-value" style={{ color: unreadCount > 0 ? "var(--accent-blue)" : "var(--signal-ok)" }}>
            {unreadCount}
          </div>
          <div className="metric-sub">Tự chuyển Đã đọc khi mở xem</div>
        </div>
        <div className="metric-card">
          <div className="metric-label">Báo cáo đã đọc</div>
          <div className="metric-value" style={{ color: "var(--signal-ok)" }}>{readCount}</div>
          <div className="metric-sub">Trên tổng {summary?.artifacts_total ?? artifacts.length} tệp báo cáo</div>
        </div>
        <div className="metric-card">
          <div className="metric-label">Xuất định dạng Văn phòng</div>
          <div className="metric-value">Docs · Word · Excel</div>
          <div className="metric-sub">Tải .docx, .xlsx, .html &amp; chia sẻ SEO</div>
        </div>
        <div className="metric-card">
          <div className="metric-label">Lượt gửi đi &amp; Chia sẻ</div>
          <div className="metric-value">{summary?.dispatches_total ?? dispatches.length}</div>
          <div className="metric-sub">{summary?.post_logs_total ?? postLogs.length} biên bản hậu kiểm 6 mục</div>
        </div>
      </div>

      {/* SEGMENTED SWITCH (NO SCROLL, MONOCHROME INACTIVE / COLORED ACTIVE) */}
      <div className="row-head" style={{ marginBottom: 16, alignItems: "center" }}>
        <div className="segmented-wrap">
          <div className="segmented">
            <button className={`segmented-btn ${subView === "artifacts" ? "active" : ""}`} onClick={() => setSubView("artifacts")}>
              <FileText size={14} /> Báo cáo Văn phòng ({filteredArtifacts.length})
              {unreadCount > 0 && <span className="nav-badge">{unreadCount} mới</span>}
            </button>
            <button className={`segmented-btn ${subView === "tasks" ? "active" : ""}`} onClick={() => setSubView("tasks")}>
              <CheckCircle2 size={14} /> Công việc hoàn thành ({filteredTasks.length})
            </button>
            <button className={`segmented-btn ${subView === "logs" ? "active" : ""}`} onClick={() => setSubView("logs")}>
              <ClipboardCheck size={14} /> Hậu kiểm 6 mục ({filteredLogs.length})
            </button>
            <button className={`segmented-btn ${subView === "dispatches" ? "active" : ""}`} onClick={() => setSubView("dispatches")}>
              <History size={14} /> Lịch sử gửi &amp; chia sẻ ({dispatches.length})
            </button>
          </div>
        </div>

        {subView === "artifacts" && unreadCount > 0 && (
          <button className="btn btn-secondary btn-sm" disabled={busy} onClick={handleMarkAllRead}>
            <CheckCheck size={14} /> Đánh dấu tất cả đã đọc
          </button>
        )}
      </div>

      <div className="card">
        <div className="card-head">
          <div>
            <h2>
              {subView === "artifacts"
                ? "Báo cáo Văn phòng (Docs · Word · Excel) & Trạng thái Đọc"
                : subView === "tasks"
                ? "Danh sách công việc phòng ban đã hoàn thành"
                : subView === "logs"
                ? "Sổ hậu kiểm 6 hạng mục đã đóng sổ"
                : "Lịch sử gửi đi & chia sẻ báo cáo"}
            </h2>
            <div className="muted">
              Hỗ trợ xem dạng văn phòng Docs, tải xuống Word (.docx) / Excel (.xlsx), theo dõi Chưa đọc / Đã đọc, gửi đi qua Email / Webhook / Phòng ban và chia sẻ bằng URL chuẩn SEO.
            </div>
          </div>
          {subView !== "dispatches" && (
            <div className="filter-bar">
              {subView === "artifacts" && (
                <select value={readFilter} onChange={(e) => setReadFilter(e.target.value as any)}>
                  <option value="ALL">Tất cả ({artifacts.length})</option>
                  <option value="UNREAD">Chưa đọc · Mới ({unreadCount})</option>
                  <option value="READ">Đã đọc ({readCount})</option>
                </select>
              )}
              <select value={deptFilter} onChange={(e) => setDeptFilter(e.target.value)}>
                <option value="">Tất cả 10 phòng ban</option>
                {departments.map((d) => (
                  <option key={d.department_id} value={d.department_id}>{d.department_name}</option>
                ))}
              </select>
              {subView === "tasks" && (
                <select value={originFilter} onChange={(e) => setOriginFilter(e.target.value as any)}>
                  <option value="ALL">Cả LIVE &amp; DEMO</option>
                  <option value="LIVE">Chỉ dữ liệu chạy thật (LIVE)</option>
                  <option value="DEMO_SEED">Chỉ dữ liệu mẫu (DEMO)</option>
                </select>
              )}
              <input placeholder="Tìm tên báo cáo, slug, phòng..." value={search} onChange={(e) => setSearch(e.target.value)} />
            </div>
          )}
        </div>

        {/* VIEW 1: OFFICE REPORTS & ARTIFACTS WITH READ/UNREAD + WORD / EXCEL / DOCS + SEND / SHARE */}
        {subView === "artifacts" && (
          <>
            <div className="desktop-table-only table-wrap">
              <table>
                <thead>
                  <tr>
                    <th style={{ width: 112 }}>Trạng thái đọc</th>
                    <th>Tên báo cáo</th>
                    <th style={{ width: 170 }}>Phòng ban</th>
                    <th style={{ width: 122 }}>Cập nhật</th>
                    <th style={{ width: 214 }}>Tải Văn phòng &amp; Thao tác</th>
                  </tr>
                </thead>
                <tbody>
                  {pagedArtifacts.map((a) => {
                    const cleanTitle = humanizeReportTitle(a.filename);
                    return (
                      <tr key={a.id} className={!a.is_read ? "report-row-unread" : undefined}>
                        <td style={{ whiteSpace: "nowrap" }}>
                          <button
                            type="button"
                            className={`btn btn-sm ${a.is_read ? "btn-active-ok" : "btn-secondary"}`}
                            aria-pressed={a.is_read}
                            disabled={busy}
                            title={a.is_read ? `Đã đọc lúc ${a.read_at || ""} — bấm để chuyển về Chưa đọc` : "Báo cáo mới chưa đọc — bấm để đánh dấu Đã đọc"}
                            onClick={() => handleToggleReadState(a.relative_path, !a.is_read)}
                          >
                            {a.is_read ? <><MailOpen size={12} /> Đã đọc</> : <><span className="unread-dot" /> {a.updated_since_read ? "Mới cập nhật" : "Chưa đọc"}</>}
                          </button>
                        </td>
                        <td>
                          <div style={{ display: "flex", alignItems: "center", gap: 6, flexWrap: "wrap" }}>
                            <a
                              href={`/bao-cao/${encodeURIComponent(a.seo_slug)}`}
                              target="_blank"
                              rel="noopener noreferrer"
                              style={{
                                textDecoration: "none",
                                fontWeight: a.is_read ? 600 : 750,
                                color: "var(--text-primary)",
                                fontSize: "0.9rem",
                              }}
                            >
                              {cleanTitle}
                            </a>
                            <span className="pill">{a.folder_kind}</span>
                            {a.filename_compliant && <span className="pill pill-ok">Chuẩn cứng</span>}
                          </div>
                          <div className="muted" style={{ fontSize: "0.74rem", marginTop: 3 }}>
                            Dung lượng: {formatSize(a.size_bytes)}
                          </div>
                        </td>
                        <td style={{ fontSize: "0.84rem" }}>{a.department_name}</td>
                        <td style={{ whiteSpace: "nowrap", fontSize: "0.8rem" }}>{a.updated_at}</td>
                        <td style={{ width: 214 }}>
                          <div
                            style={{
                              display: "grid",
                              gridTemplateColumns: "repeat(3, minmax(0, 1fr))",
                              gap: 4,
                              width: 204,
                            }}
                          >
                            <a
                              className="btn btn-primary btn-sm"
                              href={`/bao-cao/${encodeURIComponent(a.seo_slug)}`}
                              target="_blank"
                              rel="noopener noreferrer"
                              style={{ textDecoration: "none", padding: "4px 6px", fontSize: "0.73rem", justifyContent: "center", whiteSpace: "nowrap" }}
                            >
                              <Eye size={11} /> Xem
                            </a>
                            <a
                              className="btn btn-secondary btn-sm"
                              href={exportUrl(a.seo_slug, "docx")}
                              style={{ textDecoration: "none", padding: "4px 6px", fontSize: "0.73rem", justifyContent: "center", whiteSpace: "nowrap" }}
                            >
                              <FileText size={11} /> Word
                            </a>
                            <a
                              className="btn btn-secondary btn-sm"
                              href={exportUrl(a.seo_slug, "xlsx")}
                              style={{ textDecoration: "none", padding: "4px 6px", fontSize: "0.73rem", justifyContent: "center", whiteSpace: "nowrap" }}
                            >
                              <FileSpreadsheet size={11} /> Excel
                            </a>
                            <a
                              className="btn btn-secondary btn-sm"
                              href={exportUrl(a.seo_slug, "docs")}
                              style={{ textDecoration: "none", padding: "4px 6px", fontSize: "0.73rem", justifyContent: "center", whiteSpace: "nowrap" }}
                            >
                              <Download size={11} /> Docs
                            </a>
                            <button
                              className="btn btn-secondary btn-sm"
                              style={{ padding: "4px 6px", fontSize: "0.73rem", justifyContent: "center", whiteSpace: "nowrap" }}
                              onClick={() => openShareModal(a)}
                            >
                              <Send size={11} /> Gửi
                            </button>
                            <button
                              className="btn btn-danger btn-sm"
                              style={{ padding: "4px 6px", fontSize: "0.73rem", justifyContent: "center", whiteSpace: "nowrap" }}
                              disabled={deletingPath === a.relative_path}
                              title="Xóa báo cáo này"
                              onClick={() => handleDeleteArtifact(a)}
                            >
                              <Trash2 size={11} /> Xóa
                            </button>
                          </div>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>

            {/* MOBILE DATA CARDS */}
            <div className="mobile-card-list">
              {pagedArtifacts.map((a) => {
                const cleanTitle = humanizeReportTitle(a.filename);
                return (
                  <div key={a.id} className={`data-card ${!a.is_read ? "report-row-unread" : ""}`}>
                    <div className="row-head" style={{ alignItems: "center" }}>
                      <button
                        type="button"
                        className={`btn btn-sm ${a.is_read ? "btn-active-ok" : "btn-secondary"}`}
                        aria-pressed={a.is_read}
                        disabled={busy}
                        onClick={() => handleToggleReadState(a.relative_path, !a.is_read)}
                      >
                        {a.is_read ? <><MailOpen size={12} /> Đã đọc</> : <><span className="unread-dot" /> {a.updated_since_read ? "Mới cập nhật" : "Chưa đọc"}</>}
                      </button>
                      <div className="btn-row" style={{ gap: 5 }}>
                        <span className="pill">{a.folder_kind}</span>
                        {a.filename_compliant && <span className="pill pill-ok">Chuẩn cứng</span>}
                      </div>
                    </div>
                    <div className="data-card-title">{cleanTitle}</div>
                    <div className="kv-list">
                      <div className="kv-row">
                        <span className="kv-label">Phòng ban</span>
                        <span className="kv-value"><b>{a.department_name}</b></span>
                      </div>
                      <div className="kv-row">
                        <span className="kv-label">Cập nhật &amp; Dung lượng</span>
                        <span className="kv-value">{a.updated_at} · {formatSize(a.size_bytes)}</span>
                      </div>
                    </div>
                    <div style={{ display: "grid", gridTemplateColumns: "repeat(3, minmax(0, 1fr))", gap: 6 }}>
                      <a
                        className="btn btn-primary btn-sm"
                        href={`/bao-cao/${encodeURIComponent(a.seo_slug)}`}
                        target="_blank"
                        rel="noopener noreferrer"
                        style={{ textDecoration: "none", justifyContent: "center" }}
                      >
                        <Eye size={12} /> Xem
                      </a>
                      <a className="btn btn-secondary btn-sm" href={exportUrl(a.seo_slug, "docx")} style={{ textDecoration: "none", justifyContent: "center" }}>
                        <FileText size={12} /> Word
                      </a>
                      <a className="btn btn-secondary btn-sm" href={exportUrl(a.seo_slug, "xlsx")} style={{ textDecoration: "none", justifyContent: "center" }}>
                        <FileSpreadsheet size={12} /> Excel
                      </a>
                      <a className="btn btn-secondary btn-sm" href={exportUrl(a.seo_slug, "docs")} style={{ textDecoration: "none", justifyContent: "center" }}>
                        <Download size={12} /> Docs
                      </a>
                      <button className="btn btn-secondary btn-sm" onClick={() => openShareModal(a)}>
                        <Send size={12} /> Gửi
                      </button>
                      <button className="btn btn-danger btn-sm" disabled={deletingPath === a.relative_path} onClick={() => handleDeleteArtifact(a)}>
                        <Trash2 size={12} /> Xóa
                      </button>
                    </div>
                  </div>
                );
              })}
            </div>

            {/* PAGINATION BAR (DEFAULT 10 NEWEST REPORTS PER PAGE) */}
            {filteredArtifacts.length > 0 && (
              <div
                style={{
                  display: "flex",
                  alignItems: "center",
                  justifyContent: "space-between",
                  flexWrap: "wrap",
                  gap: 10,
                  marginTop: 14,
                  paddingTop: 12,
                  borderTop: "1px solid var(--border-hairline)",
                }}
              >
                <div className="muted" style={{ fontSize: "0.8rem" }}>
                  Hiển thị <b>{(safeArtifactPage - 1) * REPORTS_PAGE_SIZE + 1}</b>–<b>{Math.min(safeArtifactPage * REPORTS_PAGE_SIZE, filteredArtifacts.length)}</b> / <b>{filteredArtifacts.length}</b> báo cáo mới nhất (mặc định {REPORTS_PAGE_SIZE}/trang)
                </div>
                <div className="btn-row" style={{ gap: 6 }}>
                  <button
                    type="button"
                    className="btn btn-secondary btn-sm"
                    disabled={safeArtifactPage <= 1}
                    onClick={() => setArtifactPage((p) => Math.max(1, p - 1))}
                  >
                    <ChevronLeft size={13} /> Trước
                  </button>
                  <span className="pill" style={{ fontWeight: 700 }}>
                    Trang {safeArtifactPage} / {totalArtifactPages}
                  </span>
                  <button
                    type="button"
                    className="btn btn-secondary btn-sm"
                    disabled={safeArtifactPage >= totalArtifactPages}
                    onClick={() => setArtifactPage((p) => Math.min(totalArtifactPages, p + 1))}
                  >
                    Sau <ChevronRight size={13} />
                  </button>
                </div>
              </div>
            )}
          </>
        )}

        {/* VIEW 2: COMPLETED DEPARTMENT TASKS */}
        {subView === "tasks" && (
          <>
            <div className="desktop-table-only table-wrap">
              <table>
                <thead>
                  <tr>
                    <th>Mã việc</th>
                    <th>Phòng ban &amp; Agent</th>
                    <th>Công việc đã hoàn thành &amp; Tóm tắt kết quả</th>
                    <th>Nguồn dữ liệu</th>
                    <th>Hậu kiểm 6 mục</th>
                    <th>Xuất &amp; Xem kết quả</th>
                  </tr>
                </thead>
                <tbody>
                  {filteredTasks.map((t) => (
                    <tr key={`${t.department_id}-${t.task_id}`}>
                      <td><code>{t.task_id}</code></td>
                      <td>
                        <b>{t.department_name}</b>
                        <div className="muted" style={{ fontSize: "0.78rem" }}>{t.agent_display_name} (<code>{t.employee_code}</code>)</div>
                      </td>
                      <td>
                        <b>{t.title}</b>
                        {t.post_log_summary && <div className="muted" style={{ marginTop: 3 }}>{t.post_log_summary}</div>}
                        {t.post_log_lesson && <div className="director-note-box" style={{ marginTop: 5 }}>Kinh nghiệm: {t.post_log_lesson}</div>}
                      </td>
                      <td>
                        <span className={`pill ${t.data_origin === "LIVE" ? "pill-ok" : "pill-warn"}`}>
                          {t.data_origin === "LIVE" ? "LIVE thật" : "DEMO mẫu"}
                        </span>
                      </td>
                      <td>
                        <span className={`pill ${t.has_post_task_log ? "pill-ok" : "pill-warn"}`}>
                          {t.has_post_task_log ? "Đủ 6 mục" : "Chưa có log"}
                        </span>
                      </td>
                      <td>
                        <div className="btn-row" style={{ gap: 6 }}>
                          <button
                            className="btn btn-secondary btn-sm"
                            disabled={previewLoading || !t.linked_artifact_rel_path}
                            onClick={() => openFilePreview(t.linked_artifact_slug || t.linked_artifact_rel_path, Boolean(t.linked_artifact_slug))}
                          >
                            <Eye size={12} /> Xem Docs
                          </button>
                          {t.linked_artifact_slug && (
                            <>
                              <a className="btn btn-secondary btn-sm" href={exportUrl(t.linked_artifact_slug, "docx")} style={{ textDecoration: "none" }}>
                                Word
                              </a>
                              <a className="btn btn-secondary btn-sm" href={exportUrl(t.linked_artifact_slug, "xlsx")} style={{ textDecoration: "none" }}>
                                Excel
                              </a>
                            </>
                          )}
                        </div>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>

            <div className="mobile-card-list">
              {filteredTasks.map((t) => (
                <div key={`${t.department_id}-${t.task_id}`} className="data-card">
                  <div className="row-head">
                    <code>{t.task_id}</code>
                    <div className="btn-row" style={{ gap: 6 }}>
                      <span className={`pill ${t.data_origin === "LIVE" ? "pill-ok" : "pill-warn"}`}>
                        {t.data_origin === "LIVE" ? "LIVE thật" : "DEMO mẫu"}
                      </span>
                      <span className={`pill ${t.has_post_task_log ? "pill-ok" : "pill-warn"}`}>
                        {t.has_post_task_log ? "Đủ 6 mục" : "Thiếu log"}
                      </span>
                    </div>
                  </div>
                  <div className="data-card-title">{t.title}</div>
                  {t.post_log_summary && <div className="muted">{t.post_log_summary}</div>}
                  <div className="kv-list">
                    <div className="kv-row">
                      <span className="kv-label">Phòng ban</span>
                      <span className="kv-value"><b>{t.department_name}</b></span>
                    </div>
                    <div className="kv-row">
                      <span className="kv-label">Agent thực hiện</span>
                      <span className="kv-value">{t.agent_display_name} (<code>{t.employee_code}</code>)</span>
                    </div>
                  </div>
                  {t.post_log_lesson && <div className="director-note-box">Kinh nghiệm: {t.post_log_lesson}</div>}
                  <div className="btn-row">
                    <button
                      className="btn btn-primary btn-sm"
                      disabled={previewLoading || !t.linked_artifact_rel_path}
                      onClick={() => openFilePreview(t.linked_artifact_slug || t.linked_artifact_rel_path, Boolean(t.linked_artifact_slug))}
                    >
                      <Eye size={12} /> Xem Docs
                    </button>
                    {t.linked_artifact_slug && (
                      <>
                        <a className="btn btn-secondary btn-sm" href={exportUrl(t.linked_artifact_slug, "docx")} style={{ textDecoration: "none" }}>
                          <FileText size={12} /> Word
                        </a>
                        <a className="btn btn-secondary btn-sm" href={exportUrl(t.linked_artifact_slug, "xlsx")} style={{ textDecoration: "none" }}>
                          <FileSpreadsheet size={12} /> Excel
                        </a>
                      </>
                    )}
                  </div>
                </div>
              ))}
            </div>
          </>
        )}

        {/* VIEW 3: 6-ITEM POST-TASK RECORDS */}
        {subView === "logs" && (
          <div className="list-stack">
            {filteredLogs.map((l) => {
              const matchedArt = artifacts.find(
                (a) => a.filename === l.output_file || a.relative_path === l.output_file
              );
              return (
                <div className="data-card" key={l.record_id} style={{ marginBottom: 10 }}>
                  <div className="row-head">
                    <div>
                      <code>{l.task_id}</code> <b>{l.agent}</b> <span className="muted">· {l.department_name} · {l.timestamp}</span>
                    </div>
                    <span className={`pill ${l.error && l.error !== "NONE" ? "pill-danger" : "pill-ok"}`}>{l.status}</span>
                  </div>
                  <div className="kv-list kv-left">
                    <div className="kv-row">
                      <span className="kv-label">Kết quả thực thi</span>
                      <span className="kv-value">{l.summary}</span>
                    </div>
                    {l.output_file && (
                      <div className="kv-row">
                        <span className="kv-label">Tệp đầu ra</span>
                        <span className="kv-value"><code>{l.output_file}</code></span>
                      </div>
                    )}
                    <div className="kv-row">
                      <span className="kv-label">Memory</span>
                      <span className="kv-value">{l.memory}</span>
                    </div>
                    <div className="kv-row">
                      <span className="kv-label">Kinh nghiệm</span>
                      <span className="kv-value">{l.lesson_learned}</span>
                    </div>
                  </div>
                  {matchedArt && (
                    <div className="btn-row">
                      <button className="btn btn-secondary btn-sm" onClick={() => openFilePreview(matchedArt.seo_slug, true)}>
                        <Eye size={12} /> Xem Docs
                      </button>
                      <a className="btn btn-secondary btn-sm" href={exportUrl(matchedArt.seo_slug, "docx")} style={{ textDecoration: "none" }}>
                        <FileText size={12} /> Tải Word
                      </a>
                      <a className="btn btn-secondary btn-sm" href={exportUrl(matchedArt.seo_slug, "xlsx")} style={{ textDecoration: "none" }}>
                        <FileSpreadsheet size={12} /> Tải Excel
                      </a>
                      <button className="btn btn-secondary btn-sm" onClick={() => openShareModal(matchedArt)}>
                        <Send size={12} /> Gửi / Chia sẻ
                      </button>
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        )}

        {/* VIEW 4: DISPATCH & SHARE HISTORY */}
        {subView === "dispatches" && (
          dispatches.length === 0 ? (
            <p className="muted">Chưa có lượt gửi đi hoặc chia sẻ báo cáo nào. Hãy bấm nút Gửi / Chia sẻ ở bất kỳ báo cáo nào.</p>
          ) : (
            <div className="list-stack">
              {dispatches.map((d) => (
                <div className="data-card" key={d.dispatch_id} style={{ marginBottom: 10 }}>
                  <div className="row-head">
                    <div>
                      <code>{d.dispatch_id}</code> <b>{humanizeReportTitle(d.filename)}</b>
                    </div>
                    <div className="btn-row" style={{ gap: 6 }}>
                      <span className="pill">{d.channel} · {d.format.toUpperCase()}</span>
                      <span className={`pill ${d.status === "FAILED" ? "pill-danger" : "pill-ok"}`}>
                        {d.status === "FAILED" ? "Thất bại" : d.status === "PREPARED_CLIENT" ? "Đã tạo Email" : "Đã gửi"}
                      </span>
                    </div>
                  </div>
                  <div className="kv-list kv-left">
                    <div className="kv-row">
                      <span className="kv-label">Người nhận / Đích</span>
                      <span className="kv-value"><b>{d.recipient}</b> · {d.timestamp}</span>
                    </div>
                    <div className="kv-row">
                      <span className="kv-label">Kết quả</span>
                      <span className="kv-value">{d.status_detail}</span>
                    </div>
                  </div>
                </div>
              ))}
            </div>
          )
        )}
      </div>

      {/* CLEAR APPLE OFFICE DOCS READER MODAL */}
      {previewFile && (
        <div className="modal-backdrop" onClick={() => setPreviewFile(null)}>
          <div className="modal-sheet" style={{ width: "min(1120px, calc(100vw - 24px))" }} onClick={(e) => e.stopPropagation()}>
            <div className="modal-header">
              <div style={{ minWidth: 0 }}>
                <h2 style={{ display: "flex", alignItems: "center", gap: 8 }}>
                  <FolderOpen size={18} /> {humanizeReportTitle(previewFile.filename)}
                </h2>
                <div className="muted" style={{ fontSize: "0.78rem", marginTop: 2 }}>
                  {previewFile.department_name} · {formatSize(previewFile.size_bytes)} · Cập nhật {previewFile.updated_at}
                </div>
              </div>
              <button className="btn btn-ghost btn-sm" onClick={() => setPreviewFile(null)}><X size={16} /></button>
            </div>
            <div className="modal-body">
              <div className="row-head" style={{ marginBottom: 12, alignItems: "center" }}>
                <div className="segmented-wrap">
                  <div className="segmented">
                    <button className={`segmented-btn ${previewMode === "docs" ? "active" : ""}`} onClick={() => setPreviewMode("docs")}>
                      <FileText size={13} /> Bản văn phòng (Docs)
                    </button>
                    <button className={`segmented-btn ${previewMode === "raw" ? "active" : ""}`} onClick={() => setPreviewMode("raw")}>
                      Mã nguồn gốc ({previewFile.ext})
                    </button>
                  </div>
                </div>

                <div className="btn-row" style={{ gap: 6 }}>
                  <button
                    className={`btn btn-sm ${previewFile.is_read ? "btn-active-ok" : "btn-secondary"}`}
                    aria-pressed={previewFile.is_read}
                    disabled={busy}
                    onClick={() => handleToggleReadState(previewFile.relative_path, !previewFile.is_read)}
                  >
                    {previewFile.is_read ? <><MailOpen size={12} /> Đã đọc</> : <><Mail size={12} /> Chưa đọc</>}
                  </button>
                  <button
                    className="btn btn-danger btn-sm"
                    disabled={deletingPath === previewFile.relative_path}
                    onClick={() => handleDeleteArtifact(previewFile)}
                  >
                    <Trash2 size={12} /> Xóa báo cáo
                  </button>
                </div>
              </div>

              <div className="btn-row" style={{ marginBottom: 14 }}>
                <a className="btn btn-secondary btn-sm" href={exportUrl(previewFile.seo_slug, "docx")} style={{ textDecoration: "none" }}>
                  <FileText size={13} /> Tải Word (.docx)
                </a>
                <a className="btn btn-secondary btn-sm" href={exportUrl(previewFile.seo_slug, "xlsx")} style={{ textDecoration: "none" }}>
                  <FileSpreadsheet size={13} /> Tải Excel (.xlsx)
                </a>
                <a className="btn btn-secondary btn-sm" href={exportUrl(previewFile.seo_slug, "docs")} style={{ textDecoration: "none" }}>
                  <Download size={13} /> Tải Docs (.html)
                </a>
                <a className="btn btn-secondary btn-sm" href={exportUrl(previewFile.seo_slug, "original")} style={{ textDecoration: "none" }}>
                  <Download size={13} /> Tải file gốc
                </a>
                <button className="btn btn-secondary btn-sm" onClick={() => openShareModal(previewFile)}>
                  <Send size={13} /> Gửi đi
                </button>
                <button
                  className="btn btn-secondary btn-sm"
                  onClick={() => {
                    window.open(exportUrl(previewFile.seo_slug, "docs") + "&inline=1", "_blank", "noopener,noreferrer");
                  }}
                >
                  <Printer size={13} /> Mở in / Lưu PDF
                </button>
              </div>

              {previewMode === "docs" ? (
                <div className="office-docs-paper" dangerouslySetInnerHTML={{ __html: previewFile.docs_html }} />
              ) : (
                <pre
                  style={{
                    whiteSpace: "pre-wrap",
                    wordBreak: "break-word",
                    fontFamily: "var(--font-mono)",
                    fontSize: "0.85rem",
                    lineHeight: 1.65,
                    margin: 0,
                    padding: 16,
                    background: "#f8fafc",
                    border: "1px solid var(--border-hairline)",
                    borderRadius: 12,
                    color: "#09090b",
                  }}
                >
                  {previewFile.content}
                </pre>
              )}
            </div>
            <div className="modal-footer">
              <button
                type="button"
                className="btn btn-secondary"
                onClick={() => {
                  navigator.clipboard?.writeText(previewFile.content);
                  onNotify("Đã sao chép nội dung báo cáo vào Clipboard.");
                }}
              >
                <Copy size={13} /> Sao chép nội dung
              </button>
              <button type="button" className="btn btn-primary" onClick={() => setPreviewFile(null)}>Đóng</button>
            </div>
          </div>
        </div>
      )}

      {/* SEND & SHARE REPORT MODAL */}
      {shareTarget && (
        <div className="modal-backdrop" onClick={() => setShareTarget(null)}>
          <div className="modal-sheet" onClick={(e) => e.stopPropagation()}>
            <div className="modal-header">
              <h2>Gửi đi &amp; Chia sẻ Báo cáo</h2>
              <button className="btn btn-ghost btn-sm" onClick={() => setShareTarget(null)}><X size={16} /></button>
            </div>
            <form onSubmit={handleSendSubmit}>
              <div className="modal-body form-stack">
                <div>
                  <b>{humanizeReportTitle(shareTarget.filename)}</b>
                  <div className="muted" style={{ fontSize: "0.78rem", marginTop: 2 }}>
                    {shareTarget.department_name}
                  </div>
                </div>
                <div className="btn-row">
                  <a className="btn btn-secondary btn-sm" href={exportUrl(shareTarget.seo_slug, "docx")} style={{ textDecoration: "none" }}>
                    <FileText size={13} /> Tải Word (.docx)
                  </a>
                  <a className="btn btn-secondary btn-sm" href={exportUrl(shareTarget.seo_slug, "xlsx")} style={{ textDecoration: "none" }}>
                    <FileSpreadsheet size={13} /> Tải Excel (.xlsx)
                  </a>
                </div>
                <div className="form-row-2">
                  <label>
                    Kênh gửi báo cáo
                    <select
                      value={sendForm.channel}
                      onChange={(e) => {
                        const ch = e.target.value as any;
                        setSendForm({
                          ...sendForm,
                          channel: ch,
                          recipient: ch === "INTERNAL_DEPARTMENT" ? departments[0]?.department_id || "orch-ceo" : "",
                        });
                      }}
                    >
                      <option value="INTERNAL_DEPARTMENT">Gửi nội bộ tới Phòng ban</option>
                      <option value="EMAIL">Gửi qua Email (kèm link tải Office)</option>
                      <option value="WEBHOOK">Gửi qua Webhook (Zalo / Telegram / n8n)</option>
                    </select>
                  </label>
                  <label>
                    Định dạng văn phòng ưu tiên
                    <select value={sendForm.format} onChange={(e) => setSendForm({ ...sendForm, format: e.target.value as any })}>
                      <option value="docx">Microsoft Word (.docx)</option>
                      <option value="xlsx">Microsoft Excel (.xlsx)</option>
                      <option value="docs">Văn phòng Docs (.html / PDF)</option>
                      <option value="original">File gốc ({shareTarget.ext})</option>
                    </select>
                  </label>
                </div>
                {sendForm.channel === "INTERNAL_DEPARTMENT" ? (
                  <label>
                    Phòng ban nhận báo cáo
                    <select value={sendForm.recipient} onChange={(e) => setSendForm({ ...sendForm, recipient: e.target.value })}>
                      {departments.map((d) => (
                        <option key={d.department_id} value={d.department_id}>{d.department_name}</option>
                      ))}
                    </select>
                  </label>
                ) : (
                  <label>
                    {sendForm.channel === "EMAIL" ? "Email người nhận" : "URL Webhook đích (https://...)"}
                    <input
                      required
                      type={sendForm.channel === "EMAIL" ? "email" : "url"}
                      placeholder={sendForm.channel === "EMAIL" ? "ceo@nextai.vn" : "https://hooks.example.com/report"}
                      value={sendForm.recipient}
                      onChange={(e) => setSendForm({ ...sendForm, recipient: e.target.value })}
                    />
                  </label>
                )}
                <label>
                  Lời nhắn gửi kèm
                  <textarea
                    rows={3}
                    placeholder="Ghi chú yêu cầu đọc, phê duyệt hoặc triển khai..."
                    value={sendForm.note}
                    onChange={(e) => setSendForm({ ...sendForm, note: e.target.value })}
                  />
                </label>
              </div>
              <div className="modal-footer">
                <button type="button" className="btn btn-secondary" onClick={() => setShareTarget(null)}>Hủy</button>
                <button type="submit" className="btn btn-primary" disabled={busy}>
                  <Check size={14} /> Gửi báo cáo ngay
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </>
  );
}
