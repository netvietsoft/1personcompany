"use client";

import React, { useCallback, useEffect, useMemo, useState } from "react";
import Link from "next/link";
import {
  ArrowDownToLine,
  ArrowUpFromLine,
  Check,
  Download,
  ExternalLink,
  Eye,
  FilePlus2,
  FileSpreadsheet,
  FileText,
  FolderInput,
  FolderOutput,
  Mail,
  MailOpen,
  Send,
  Share2,
  ShieldCheck,
  Upload,
  X,
} from "lucide-react";
import type { DepartmentSummary } from "@/lib/types";
import type { BusinessDataFileItem, BusinessDataZone } from "@/lib/business-data-service";

interface BusinessDataPanelProps {
  departments: DepartmentSummary[];
  onNotify: (msg: string, err?: boolean) => void;
  onDataChanged?: () => Promise<void>;
}

function formatSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

export default function BusinessDataPanel({
  departments,
  onNotify,
  onDataChanged,
}: BusinessDataPanelProps) {
  const [subView, setSubView] = useState<"in" | "out" | "rules">("in");
  const [search, setSearch] = useState("");
  const [readFilter, setReadFilter] = useState<"ALL" | "UNREAD" | "READ">("ALL");
  const [busy, setBusy] = useState(false);

  const [summary, setSummary] = useState<any>(null);
  const [inFiles, setInFiles] = useState<BusinessDataFileItem[]>([]);
  const [outFiles, setOutFiles] = useState<BusinessDataFileItem[]>([]);
  const [promotableReports, setPromotableReports] = useState<
    Array<{ relative_path: string; filename: string; department_name: string; folder_kind: string; updated_at: string }>
  >([]);

  // Modals
  const [showUploadModal, setShowUploadModal] = useState(false);
  const [uploadZone, setUploadZone] = useState<BusinessDataZone>("IN");
  const [uploadSubfolder, setUploadSubfolder] = useState("");
  const [uploadFile, setUploadFile] = useState<File | null>(null);

  const [showTextModal, setShowTextModal] = useState(false);
  const [textForm, setTextForm] = useState({
    zone: "IN" as BusinessDataZone,
    filename: "du_lieu_doanh_nghiep.csv",
    subfolder: "",
    content: "",
  });

  const [showPublishModal, setShowPublishModal] = useState(false);
  const [publishSource, setPublishSource] = useState("");
  const [publishSubfolder, setPublishSubfolder] = useState("");

  const [assignTarget, setAssignTarget] = useState<BusinessDataFileItem | null>(null);
  const [assignForm, setAssignForm] = useState({
    department_id: "orch-tai-chinh",
    instruction: "Làm sạch dữ liệu, phân tích sức khỏe doanh nghiệp và xuất báo cáo chuẩn sang BUSINESS DATA/OUT/.",
    priority: "HIGH" as "LOW" | "MEDIUM" | "HIGH" | "URGENT",
    deadline: "2026-12-20",
  });

  // Live Docs Reader Modal
  const [previewMode, setPreviewMode] = useState<"docs" | "raw">("docs");
  const [previewFile, setPreviewFile] = useState<any>(null);

  const loadData = useCallback(async () => {
    try {
      const r = await fetch("/api/business-data").then((x) => x.json());
      if (r.ok) {
        setSummary(r.summary || null);
        setInFiles(r.in_files || []);
        setOutFiles(r.out_files || []);
        setPromotableReports(r.promotable_reports || []);
        if (r.promotable_reports?.length && !publishSource) {
          setPublishSource(r.promotable_reports[0].relative_path);
        }
      }
    } catch {}
  }, [publishSource]);

  useEffect(() => {
    loadData();
  }, [loadData]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      setShowUploadModal(false);
      setShowTextModal(false);
      setShowPublishModal(false);
      setAssignTarget(null);
      setPreviewFile(null);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  const exportUrl = (slug: string, format: "docx" | "xlsx" | "docs" | "original") =>
    `/api/deliverables/export?slug=${encodeURIComponent(slug)}&format=${format}`;

  const openPreview = async (item: BusinessDataFileItem) => {
    setBusy(true);
    try {
      const r = await fetch(
        `/api/deliverables?file=${encodeURIComponent(item.relative_path)}&markRead=1`
      ).then((x) => x.json());
      if (!r.ok) throw new Error(r.error);
      setPreviewMode("docs");
      setPreviewFile(r.file);
      await loadData();
      if (onDataChanged) await onDataChanged();
    } catch (err: any) {
      onNotify(err?.message || "Không mở xem trực tiếp tệp này (hãy dùng nút Tải file gốc).", true);
    } finally {
      setBusy(false);
    }
  };

  const handleToggleRead = async (item: BusinessDataFileItem) => {
    setBusy(true);
    try {
      const nextRead = !item.is_read;
      const r = await fetch("/api/deliverables", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: nextRead ? "MARK_READ" : "MARK_UNREAD",
          relative_path: item.relative_path,
        }),
      }).then((x) => x.json());
      if (!r.ok) throw new Error(r.error);
      onNotify(nextRead ? "Đã đánh dấu Đã đọc." : "Đã chuyển về Chưa đọc.");
      await loadData();
      if (onDataChanged) await onDataChanged();
    } catch (err: any) {
      onNotify(err?.message || "Lỗi cập nhật trạng thái đọc", true);
    } finally {
      setBusy(false);
    }
  };

  const handleShareSeoLink = async (item: BusinessDataFileItem) => {
    const fullUrl =
      typeof window !== "undefined" ? `${window.location.origin}${item.seo_url}` : item.seo_url;
    try {
      await navigator.clipboard?.writeText(fullUrl);
      await fetch("/api/deliverables/share", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          relative_path: item.relative_path,
          channel: "SHARE_LINK",
          format: "docs",
          recipient: "Link chia sẻ SEO",
        }),
      });
      onNotify(`Đã sao chép URL chuẩn SEO: ${item.seo_url}`);
    } catch {
      onNotify(`URL chuẩn SEO: ${fullUrl}`);
    }
  };

  const handleUploadSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!uploadFile) {
      onNotify("Vui lòng chọn tệp cần tải lên.", true);
      return;
    }
    setBusy(true);
    try {
      const fd = new FormData();
      fd.append("file", uploadFile);
      fd.append("zone", uploadZone);
      if (uploadSubfolder.trim()) fd.append("subfolder", uploadSubfolder.trim());
      const r = await fetch("/api/business-data", { method: "POST", body: fd }).then((x) => x.json());
      if (!r.ok) throw new Error(r.error);
      onNotify(r.message);
      setShowUploadModal(false);
      setUploadFile(null);
      setUploadSubfolder("");
      setSubView(uploadZone === "OUT" ? "out" : "in");
      await loadData();
      if (onDataChanged) await onDataChanged();
    } catch (err: any) {
      onNotify(err?.message || "Lỗi tải tệp lên BUSINESS DATA", true);
    } finally {
      setBusy(false);
    }
  };

  const handleTextCreateSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    try {
      const r = await fetch("/api/business-data", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "CREATE_TEXT_DATA", ...textForm }),
      }).then((x) => x.json());
      if (!r.ok) throw new Error(r.error);
      onNotify(r.message);
      setShowTextModal(false);
      setTextForm({ ...textForm, content: "" });
      setSubView(textForm.zone === "OUT" ? "out" : "in");
      await loadData();
      if (onDataChanged) await onDataChanged();
    } catch (err: any) {
      onNotify(err?.message || "Lỗi lưu dữ liệu", true);
    } finally {
      setBusy(false);
    }
  };

  const handlePublishSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!publishSource) return;
    setBusy(true);
    try {
      const r = await fetch("/api/business-data", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "PUBLISH_TO_OUT",
          source_relative_path: publishSource,
          subfolder: publishSubfolder,
        }),
      }).then((x) => x.json());
      if (!r.ok) throw new Error(r.error);
      onNotify(r.message);
      setShowPublishModal(false);
      setSubView("out");
      await loadData();
      if (onDataChanged) await onDataChanged();
    } catch (err: any) {
      onNotify(err?.message || "Lỗi xuất bản sang BUSINESS DATA/OUT", true);
    } finally {
      setBusy(false);
    }
  };

  const handleAssignSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!assignTarget) return;
    setBusy(true);
    try {
      const r = await fetch("/api/business-data", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "ASSIGN_IN_ANALYSIS",
          relative_path: assignTarget.relative_path,
          ...assignForm,
        }),
      }).then((x) => x.json());
      if (!r.ok) throw new Error(r.error);
      onNotify(r.message);
      setAssignTarget(null);
      if (onDataChanged) await onDataChanged();
    } catch (err: any) {
      onNotify(err?.message || "Lỗi giao phân tích dữ liệu", true);
    } finally {
      setBusy(false);
    }
  };

  const filteredIn = useMemo(() => {
    const q = search.trim().toLowerCase();
    return inFiles.filter(
      (f) => !q || `${f.filename} ${f.subfolder} ${f.category} ${f.relative_path}`.toLowerCase().includes(q)
    );
  }, [inFiles, search]);

  const filteredOut = useMemo(() => {
    const q = search.trim().toLowerCase();
    return outFiles.filter((f) => {
      if (readFilter === "UNREAD" && f.is_read) return false;
      if (readFilter === "READ" && !f.is_read) return false;
      if (q && !`${f.filename} ${f.subfolder} ${f.category} ${f.seo_slug}`.toLowerCase().includes(q)) return false;
      return true;
    });
  }, [outFiles, readFilter, search]);

  const outUnreadCount = summary?.out_unread_count ?? outFiles.filter((f) => !f.is_read).length;

  return (
    <div className="rules-left-scope">
      {/* 4 LIVE METRICS */}
      <div className="metric-grid">
        <div className="metric-card">
          <div className="metric-label">Dữ liệu Đầu vào (BUSINESS DATA/IN)</div>
          <div className="metric-value" style={{ color: "var(--accent-blue)" }}>{summary?.in_count ?? inFiles.length}</div>
          <div className="metric-sub">{formatSize(summary?.in_size_bytes ?? 0)} · Dữ liệu gốc hiện có (AI chỉ đọc)</div>
        </div>
        <div className="metric-card">
          <div className="metric-label">Dữ liệu Đầu ra &amp; Thành phẩm (OUT)</div>
          <div className="metric-value" style={{ color: "var(--signal-ok)" }}>{summary?.out_count ?? outFiles.length}</div>
          <div className="metric-sub">{formatSize(summary?.out_size_bytes ?? 0)} · Báo cáo sức khỏe &amp; sản phẩm</div>
        </div>
        <div className="metric-card">
          <div className="metric-label">Báo cáo OUT chưa đọc</div>
          <div className="metric-value" style={{ color: outUnreadCount > 0 ? "var(--accent-blue)" : "var(--signal-ok)" }}>
            {outUnreadCount}
          </div>
          <div className="metric-sub">Tự đồng bộ trạng thái đọc với Web Portal</div>
        </div>
        <div className="metric-card">
          <div className="metric-label">Kết nối luồng Tập đoàn</div>
          <div className="metric-value">CT-09</div>
          <div className="metric-sub">IN ➔ 10 Phòng ban phân tích ➔ OUT</div>
        </div>
      </div>

      {/* SEGMENTED SWITCHER (NO SCROLL, MONOCHROME INACTIVE / COLORED ACTIVE) + ACTIONS */}
      <div className="row-head" style={{ marginBottom: 16, alignItems: "center" }}>
        <div className="segmented-wrap">
          <div className="segmented">
            <button className={`segmented-btn ${subView === "in" ? "active" : ""}`} onClick={() => setSubView("in")}>
              <FolderInput size={14} /> Dữ liệu Đầu vào · IN ({inFiles.length})
            </button>
            <button className={`segmented-btn ${subView === "out" ? "active" : ""}`} onClick={() => setSubView("out")}>
              <FolderOutput size={14} /> Đầu ra &amp; Thành phẩm · OUT ({outFiles.length})
              {outUnreadCount > 0 && <span className="nav-badge">{outUnreadCount} mới</span>}
            </button>
            <button className={`segmented-btn ${subView === "rules" ? "active" : ""}`} onClick={() => setSubView("rules")}>
              <ShieldCheck size={14} /> Luồng dữ liệu &amp; Quy tắc CT-09
            </button>
          </div>
        </div>

        <div className="btn-row">
          <button
            className="btn btn-secondary btn-sm"
            onClick={() => {
              setTextForm({
                zone: subView === "out" ? "OUT" : "IN",
                filename: subView === "out" ? "BaoCaoSucKhoeDN_NextAI_PHONG-VPCT_30_11_2026.md" : "du_lieu_dau_vao.csv",
                subfolder: "",
                content: "",
              });
              setShowTextModal(true);
            }}
          >
            <FilePlus2 size={14} /> Nhập dữ liệu nhanh
          </button>
          <button className="btn btn-secondary btn-sm" onClick={() => setShowPublishModal(true)}>
            <ArrowUpFromLine size={14} /> Đẩy báo cáo vào OUT
          </button>
          <button
            className="btn btn-primary btn-sm"
            onClick={() => {
              setUploadZone(subView === "out" ? "OUT" : "IN");
              setShowUploadModal(true);
            }}
          >
            <Upload size={14} /> Import / Tải file lên {subView === "out" ? "OUT" : "IN"}
          </button>
        </div>
      </div>

      {/* VIEW 1: BUSINESS DATA / IN */}
      {subView === "in" && (
        <div className="card">
          <div className="card-head">
            <div>
              <h2><ArrowDownToLine size={16} /> Kho Dữ Liệu Đầu Vào Doanh Nghiệp (<code>BUSINESS DATA/IN/</code>)</h2>
              <div className="muted">
                Nơi Chủ tịch đưa vào / import dữ liệu hiện có của doanh nghiệp đã vận hành từ trước (Excel, Word, CSV, PDF, JSON, TXT...). Mọi AI Agent chỉ có quyền <b>ĐỌC</b> (cấm sửa/xóa gốc) và có thể bấm <b>Giao phòng phân tích</b> ngay.
              </div>
            </div>
            <div className="filter-bar">
              <input placeholder="Tìm tệp đầu vào trong IN..." value={search} onChange={(e) => setSearch(e.target.value)} />
            </div>
          </div>

          {filteredIn.length === 0 ? (
            <p className="muted">Chưa có tệp nào khớp bộ lọc trong <code>BUSINESS DATA/IN/</code>. Hãy bấm <b>Import / Tải file lên IN</b>.</p>
          ) : (
            <>
              <div className="desktop-table-only table-wrap">
                <table>
                  <thead>
                    <tr>
                      <th>Tệp dữ liệu đầu vào (IN)</th>
                      <th>Phân loại</th>
                      <th>Cập nhật &amp; Dung lượng</th>
                      <th>Thao tác (Xem · Xuất Office · Giao phòng phân tích)</th>
                    </tr>
                  </thead>
                  <tbody>
                    {filteredIn.map((f) => (
                      <tr key={f.id}>
                        <td>
                          <b>{f.filename}</b>
                          <div className="muted" style={{ fontSize: "0.75rem", marginTop: 2 }}>
                            <code>{f.relative_path}</code>
                          </div>
                        </td>
                        <td>
                          <span className="pill">{f.category}</span>
                          {f.subfolder && <div className="muted" style={{ fontSize: "0.74rem", marginTop: 3 }}>/{f.subfolder}</div>}
                        </td>
                        <td style={{ whiteSpace: "nowrap" }}>
                          {f.updated_at}
                          <div className="muted" style={{ fontSize: "0.75rem" }}>{formatSize(f.size_bytes)}</div>
                        </td>
                        <td>
                          <div className="btn-row" style={{ gap: 6 }}>
                            <button className="btn btn-primary btn-sm" onClick={() => setAssignTarget(f)}>
                              <Send size={12} /> Giao phòng phân tích
                            </button>
                            {f.can_export_office && (
                              <>
                                <button className="btn btn-secondary btn-sm" disabled={busy} onClick={() => openPreview(f)}>
                                  <Eye size={12} /> Xem Docs
                                </button>
                                <a className="btn btn-secondary btn-sm" href={exportUrl(f.seo_slug, "xlsx")} style={{ textDecoration: "none" }}>
                                  <FileSpreadsheet size={12} /> Excel
                                </a>
                                <a className="btn btn-secondary btn-sm" href={exportUrl(f.seo_slug, "docx")} style={{ textDecoration: "none" }}>
                                  <FileText size={12} /> Word
                                </a>
                              </>
                            )}
                            <a className="btn btn-ghost btn-sm" href={exportUrl(f.seo_slug, "original")} style={{ textDecoration: "none" }}>
                              <Download size={12} /> Tải gốc
                            </a>
                          </div>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>

              <div className="mobile-card-list">
                {filteredIn.map((f) => (
                  <div key={f.id} className="data-card">
                    <div className="row-head">
                      <span className="pill">IN · {f.category}</span>
                      <span className="muted" style={{ fontSize: "0.76rem" }}>{formatSize(f.size_bytes)}</span>
                    </div>
                    <div className="data-card-title">{f.filename}</div>
                    <div className="muted" style={{ fontSize: "0.76rem" }}><code>{f.relative_path}</code> · {f.updated_at}</div>
                    <div className="btn-row">
                      <button className="btn btn-primary btn-sm" onClick={() => setAssignTarget(f)}>
                        <Send size={12} /> Giao phòng phân tích
                      </button>
                      {f.can_export_office && (
                        <>
                          <button className="btn btn-secondary btn-sm" disabled={busy} onClick={() => openPreview(f)}>
                            <Eye size={12} /> Xem Docs
                          </button>
                          <a className="btn btn-secondary btn-sm" href={exportUrl(f.seo_slug, "xlsx")} style={{ textDecoration: "none" }}>
                            Excel
                          </a>
                          <a className="btn btn-secondary btn-sm" href={exportUrl(f.seo_slug, "docx")} style={{ textDecoration: "none" }}>
                            Word
                          </a>
                        </>
                      )}
                      <a className="btn btn-secondary btn-sm" href={exportUrl(f.seo_slug, "original")} style={{ textDecoration: "none" }}>
                        Tải gốc
                      </a>
                    </div>
                  </div>
                ))}
              </div>
            </>
          )}
        </div>
      )}

      {/* VIEW 2: BUSINESS DATA / OUT */}
      {subView === "out" && (
        <div className="card">
          <div className="card-head">
            <div>
              <h2><ArrowUpFromLine size={16} /> Kho Dữ Liệu Đầu Ra, Báo Cáo Sức Khỏe &amp; Thành Phẩm (<code>BUSINESS DATA/OUT/</code>)</h2>
              <div className="muted">
                Dữ liệu đã được làm sạch/chắt lọc, báo cáo sức khỏe doanh nghiệp, sản phẩm và thành phẩm đầu ra. Hỗ trợ đầy đủ Chưa đọc / Đã đọc, tải Word / Excel / Docs và chia sẻ URL chuẩn SEO.
              </div>
            </div>
            <div className="filter-bar">
              <select value={readFilter} onChange={(e) => setReadFilter(e.target.value as any)}>
                <option value="ALL">Tất cả ({outFiles.length})</option>
                <option value="UNREAD">Chưa đọc · Mới ({outUnreadCount})</option>
                <option value="READ">Đã đọc ({outFiles.length - outUnreadCount})</option>
              </select>
              <input placeholder="Tìm báo cáo, thành phẩm OUT..." value={search} onChange={(e) => setSearch(e.target.value)} />
            </div>
          </div>

          {filteredOut.length === 0 ? (
            <p className="muted">Chưa có tệp nào khớp bộ lọc trong <code>BUSINESS DATA/OUT/</code>.</p>
          ) : (
            <>
              <div className="desktop-table-only table-wrap">
                <table>
                  <thead>
                    <tr>
                      <th>Trạng thái đọc</th>
                      <th>Báo cáo / Thành phẩm đầu ra &amp; URL SEO</th>
                      <th>Cập nhật</th>
                      <th>Xem Docs · Tải Word / Excel · Chia sẻ</th>
                    </tr>
                  </thead>
                  <tbody>
                    {filteredOut.map((f) => (
                      <tr key={f.id} className={!f.is_read ? "report-row-unread" : undefined}>
                        <td style={{ whiteSpace: "nowrap" }}>
                          <button
                            type="button"
                            className={`btn btn-sm ${f.is_read ? "btn-active-ok" : "btn-secondary"}`}
                            aria-pressed={f.is_read}
                            disabled={busy}
                            onClick={() => handleToggleRead(f)}
                          >
                            {f.is_read ? <><MailOpen size={12} /> Đã đọc</> : <><span className="unread-dot" /> {f.updated_since_read ? "Mới cập nhật" : "Chưa đọc"}</>}
                          </button>
                        </td>
                        <td>
                          <div style={{ display: "flex", alignItems: "center", gap: 6, flexWrap: "wrap" }}>
                            <b>{f.filename}</b>
                            <span className="pill">{f.category}</span>
                            {f.filename_compliant && <span className="pill pill-ok">Chuẩn cứng</span>}
                          </div>
                          <div className="muted" style={{ fontSize: "0.75rem", marginTop: 3 }}>
                            URL SEO:{" "}
                            <Link href={f.seo_url} style={{ color: "var(--accent-blue)", fontWeight: 600, textDecoration: "none" }}>
                              {f.seo_url}
                            </Link>{" "}
                            · {formatSize(f.size_bytes)}
                          </div>
                        </td>
                        <td style={{ whiteSpace: "nowrap" }}>{f.updated_at}</td>
                        <td>
                          <div className="btn-row" style={{ gap: 6 }}>
                            {f.can_export_office && (
                              <>
                                <button className="btn btn-secondary btn-sm" disabled={busy} onClick={() => openPreview(f)}>
                                  <Eye size={12} /> Xem Docs
                                </button>
                                <a className="btn btn-secondary btn-sm" href={exportUrl(f.seo_slug, "docx")} style={{ textDecoration: "none" }}>
                                  <FileText size={12} /> Word
                                </a>
                                <a className="btn btn-secondary btn-sm" href={exportUrl(f.seo_slug, "xlsx")} style={{ textDecoration: "none" }}>
                                  <FileSpreadsheet size={12} /> Excel
                                </a>
                                <a className="btn btn-secondary btn-sm" href={exportUrl(f.seo_slug, "docs")} style={{ textDecoration: "none" }}>
                                  <Download size={12} /> Docs
                                </a>
                              </>
                            )}
                            <a className="btn btn-ghost btn-sm" href={exportUrl(f.seo_slug, "original")} style={{ textDecoration: "none" }}>
                              Tải gốc
                            </a>
                            <button className="btn btn-ghost btn-sm" onClick={() => handleShareSeoLink(f)}>
                              <Share2 size={12} /> Chia sẻ
                            </button>
                          </div>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>

              <div className="mobile-card-list">
                {filteredOut.map((f) => (
                  <div key={f.id} className={`data-card ${!f.is_read ? "report-row-unread" : ""}`}>
                    <div className="row-head" style={{ alignItems: "center" }}>
                      <button
                        type="button"
                        className={`btn btn-sm ${f.is_read ? "btn-active-ok" : "btn-secondary"}`}
                        aria-pressed={f.is_read}
                        disabled={busy}
                        onClick={() => handleToggleRead(f)}
                      >
                        {f.is_read ? <><MailOpen size={12} /> Đã đọc</> : <><span className="unread-dot" /> Chưa đọc</>}
                      </button>
                      <span className="pill">OUT · {f.category}</span>
                    </div>
                    <div className="data-card-title">{f.filename}</div>
                    <div className="kv-list kv-left">
                      <div className="kv-row">
                        <span className="kv-label">URL chuẩn SEO</span>
                        <span className="kv-value">
                          <Link href={f.seo_url} style={{ color: "var(--accent-blue)", fontWeight: 600, textDecoration: "none" }}>
                            {f.seo_url}
                          </Link>
                        </span>
                      </div>
                      <div className="kv-row">
                        <span className="kv-label">Cập nhật &amp; Dung lượng</span>
                        <span className="kv-value">{f.updated_at} · {formatSize(f.size_bytes)}</span>
                      </div>
                    </div>
                    <div className="btn-row">
                      {f.can_export_office && (
                        <>
                          <button className="btn btn-primary btn-sm" disabled={busy} onClick={() => openPreview(f)}>
                            <Eye size={12} /> Xem Docs
                          </button>
                          <a className="btn btn-secondary btn-sm" href={exportUrl(f.seo_slug, "docx")} style={{ textDecoration: "none" }}>
                            Word
                          </a>
                          <a className="btn btn-secondary btn-sm" href={exportUrl(f.seo_slug, "xlsx")} style={{ textDecoration: "none" }}>
                            Excel
                          </a>
                          <a className="btn btn-secondary btn-sm" href={exportUrl(f.seo_slug, "docs")} style={{ textDecoration: "none" }}>
                            Docs
                          </a>
                        </>
                      )}
                      <button className="btn btn-secondary btn-sm" onClick={() => handleShareSeoLink(f)}>
                        <Share2 size={12} /> Chia sẻ
                      </button>
                    </div>
                  </div>
                ))}
              </div>
            </>
          )}
        </div>
      )}

      {/* VIEW 3: DATA PIPELINE & CT-09 GOVERNANCE */}
      {subView === "rules" && (
        <div className="card">
          <div className="card-head">
            <h2><ShieldCheck size={16} /> Quy chuẩn kết nối Kho Dữ Liệu Doanh Nghiệp (Hợp đồng CT-09)</h2>
          </div>
          <div className="kv-list kv-left">
            <div className="kv-row">
              <span className="kv-label">Thư mục Đầu vào (IN)</span>
              <span className="kv-value">
                <code>BUSINESS DATA/IN/</code> — Chứa dữ liệu hiện có của doanh nghiệp đã vận hành từ trước do Chủ tịch đưa vào / import. <b>Chỉ đọc (`READ-ONLY`) đối với toàn bộ 10 phòng ban &amp; AI Agents</b> (Ranh giới đỏ 16 — cấm ghi đè/xóa gốc).
              </span>
            </div>
            <div className="kv-row">
              <span className="kv-label">Thư mục Đầu ra (OUT)</span>
              <span className="kv-value">
                <code>BUSINESS DATA/OUT/</code> — Chứa dữ liệu đã được làm sạch/chắt lọc, báo cáo sức khỏe doanh nghiệp, sản phẩm và thành phẩm chính thức. Tự động hiển thị trên Web Portal tại <code>/du-lieu-doanh-nghiep</code> và <code>/bao-cao-ket-qua-hoan-thanh</code> kèm xuất Word/Excel/Docs &amp; URL SEO.
              </span>
            </div>
            <div className="kv-row">
              <span className="kv-label">Sổ mục lục tự động</span>
              <span className="kv-value">
                <code>BUSINESS DATA/data_catalog.json</code> — Tự động cập nhật cho mọi AI Model (Claude, Codex, Gemini, DeepSeek, Local...) đọc nhanh danh sách dữ liệu IN/OUT.
              </span>
            </div>
            <div className="kv-row">
              <span className="kv-label">Nhân bản Công ty mới</span>
              <span className="kv-value">
                Khi nhân bản sang công ty 1 người mới qua <code>company_blueprint_generator.py</code>, hệ thống tự tạo sẵn kho <code>BUSINESS DATA/IN</code> &amp; <code>OUT</code> sạch (tuyệt đối không sao chép nhầm dữ liệu nhạy cảm của công ty mẫu).
              </span>
            </div>
          </div>
        </div>
      )}

      {/* POPUP 1: UPLOAD / IMPORT FILE */}
      {showUploadModal && (
        <div className="modal-backdrop" onClick={() => setShowUploadModal(false)}>
          <div className="modal-sheet" onClick={(e) => e.stopPropagation()}>
            <div className="modal-header">
              <h2>Import / Tải Tệp Lên BUSINESS DATA</h2>
              <button className="btn btn-ghost btn-sm" onClick={() => setShowUploadModal(false)}><X size={16} /></button>
            </div>
            <form onSubmit={handleUploadSubmit}>
              <div className="modal-body form-stack">
                <div className="form-row-2">
                  <label>
                    Khu vực lưu trữ
                    <select value={uploadZone} onChange={(e) => setUploadZone(e.target.value as BusinessDataZone)}>
                      <option value="IN">BUSINESS DATA / IN (Dữ liệu đầu vào hiện có)</option>
                      <option value="OUT">BUSINESS DATA / OUT (Báo cáo &amp; Thành phẩm đầu ra)</option>
                    </select>
                  </label>
                  <label>
                    Thư mục con (tùy chọn)
                    <input placeholder="VD: tai-chinh / khach-hang / 2026" value={uploadSubfolder} onChange={(e) => setUploadSubfolder(e.target.value)} />
                  </label>
                </div>
                <label>
                  Chọn tệp từ máy tính / điện thoại (Excel, Word, CSV, PDF, JSON, TXT, MD — tối đa 25MB)
                  <input type="file" required onChange={(e) => setUploadFile(e.target.files?.[0] || null)} />
                </label>
                <div className="muted" style={{ fontSize: "0.78rem" }}>
                  An toàn dữ liệu (CT-09): Nếu tên tệp đã tồn tại, hệ thống tự tạo phiên bản mới <code>_v2</code> — không bao giờ ghi đè mất dữ liệu gốc.
                </div>
              </div>
              <div className="modal-footer">
                <button type="button" className="btn btn-secondary" onClick={() => setShowUploadModal(false)}>Hủy</button>
                <button type="submit" className="btn btn-primary" disabled={busy}>
                  <Upload size={14} /> Tải lên ngay
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* POPUP 2: QUICK TEXT / CSV / JSON / MD DATA ENTRY */}
      {showTextModal && (
        <div className="modal-backdrop" onClick={() => setShowTextModal(false)}>
          <div className="modal-sheet" onClick={(e) => e.stopPropagation()}>
            <div className="modal-header">
              <h2>Nhập Dữ Liệu Nhanh Vào BUSINESS DATA</h2>
              <button className="btn btn-ghost btn-sm" onClick={() => setShowTextModal(false)}><X size={16} /></button>
            </div>
            <form onSubmit={handleTextCreateSubmit}>
              <div className="modal-body form-stack">
                <div className="form-row-2">
                  <label>
                    Khu vực lưu trữ
                    <select value={textForm.zone} onChange={(e) => setTextForm({ ...textForm, zone: e.target.value as BusinessDataZone })}>
                      <option value="IN">BUSINESS DATA / IN (Đầu vào)</option>
                      <option value="OUT">BUSINESS DATA / OUT (Đầu ra / Báo cáo)</option>
                    </select>
                  </label>
                  <label>
                    Thư mục con (tùy chọn)
                    <input placeholder="VD: crm / doanh-thu" value={textForm.subfolder} onChange={(e) => setTextForm({ ...textForm, subfolder: e.target.value })} />
                  </label>
                </div>
                <label>
                  Tên tệp (.csv, .json, .md, .txt)
                  <input required value={textForm.filename} onChange={(e) => setTextForm({ ...textForm, filename: e.target.value })} />
                </label>
                <label>
                  Nội dung dữ liệu
                  <textarea rows={7} required placeholder="Dán dữ liệu CSV, JSON, bảng số liệu hoặc ghi chú doanh nghiệp tại đây..." value={textForm.content} onChange={(e) => setTextForm({ ...textForm, content: e.target.value })} />
                </label>
              </div>
              <div className="modal-footer">
                <button type="button" className="btn btn-secondary" onClick={() => setShowTextModal(false)}>Hủy</button>
                <button type="submit" className="btn btn-primary" disabled={busy}>
                  <Check size={14} /> Lưu vào BUSINESS DATA/{textForm.zone}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* POPUP 3: PUBLISH DEPARTMENT DELIVERABLE TO BUSINESS DATA / OUT */}
      {showPublishModal && (
        <div className="modal-backdrop" onClick={() => setShowPublishModal(false)}>
          <div className="modal-sheet" onClick={(e) => e.stopPropagation()}>
            <div className="modal-header">
              <h2>Xuất Bản Báo Cáo Phòng Ban Vào BUSINESS DATA/OUT</h2>
              <button className="btn btn-ghost btn-sm" onClick={() => setShowPublishModal(false)}><X size={16} /></button>
            </div>
            <form onSubmit={handlePublishSubmit}>
              <div className="modal-body form-stack">
                <label>
                  Chọn báo cáo / thành phẩm đã hoàn thành từ 10 phòng ban
                  <select required value={publishSource} onChange={(e) => setPublishSource(e.target.value)}>
                    {promotableReports.map((r) => (
                      <option key={r.relative_path} value={r.relative_path}>
                        [{r.department_name}] {r.filename}
                      </option>
                    ))}
                  </select>
                </label>
                <label>
                  Nhóm thư mục trong OUT (tùy chọn)
                  <input placeholder="VD: bao-cao-suc-khoe / san-pham" value={publishSubfolder} onChange={(e) => setPublishSubfolder(e.target.value)} />
                </label>
              </div>
              <div className="modal-footer">
                <button type="button" className="btn btn-secondary" onClick={() => setShowPublishModal(false)}>Hủy</button>
                <button type="submit" className="btn btn-primary" disabled={busy}>
                  <ArrowUpFromLine size={14} /> Đưa vào BUSINESS DATA/OUT
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* POPUP 4: ASSIGN BUSINESS DATA/IN FILE TO DEPARTMENT FOR ANALYSIS */}
      {assignTarget && (
        <div className="modal-backdrop" onClick={() => setAssignTarget(null)}>
          <div className="modal-sheet" onClick={(e) => e.stopPropagation()}>
            <div className="modal-header">
              <h2>Giao Phòng Ban Phân Tích Dữ Liệu Đầu Vào</h2>
              <button className="btn btn-ghost btn-sm" onClick={() => setAssignTarget(null)}><X size={16} /></button>
            </div>
            <form onSubmit={handleAssignSubmit}>
              <div className="modal-body form-stack">
                <div className="muted">
                  Tệp nguồn (READ-ONLY): <code>{assignTarget.relative_path}</code> ({formatSize(assignTarget.size_bytes)})
                </div>
                <label>
                  Giao cho Đơn vị / Phòng ban thực hiện
                  <select value={assignForm.department_id} onChange={(e) => setAssignForm({ ...assignForm, department_id: e.target.value })}>
                    {departments.map((d) => (
                      <option key={d.department_id} value={d.department_id}>{d.department_name}</option>
                    ))}
                  </select>
                </label>
                <div className="form-row-2">
                  <label>
                    Mức độ ưu tiên
                    <select value={assignForm.priority} onChange={(e) => setAssignForm({ ...assignForm, priority: e.target.value as any })}>
                      <option value="URGENT">Khẩn cấp</option>
                      <option value="HIGH">Cao</option>
                      <option value="MEDIUM">Trung bình</option>
                      <option value="LOW">Thấp</option>
                    </select>
                  </label>
                  <label>
                    Deadline bàn giao vào OUT
                    <input type="date" value={assignForm.deadline} onChange={(e) => setAssignForm({ ...assignForm, deadline: e.target.value })} />
                  </label>
                </div>
                <label>
                  Yêu cầu làm sạch / phân tích sức khỏe doanh nghiệp
                  <textarea rows={3} required value={assignForm.instruction} onChange={(e) => setAssignForm({ ...assignForm, instruction: e.target.value })} />
                </label>
              </div>
              <div className="modal-footer">
                <button type="button" className="btn btn-secondary" onClick={() => setAssignTarget(null)}>Hủy</button>
                <button type="submit" className="btn btn-primary" disabled={busy}>
                  <Send size={14} /> Tạo đầu việc CEO &amp; Giao ngay
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* POPUP 5: OFFICE DOCS READER */}
      {previewFile && (
        <div className="modal-backdrop" onClick={() => setPreviewFile(null)}>
          <div className="modal-sheet" style={{ maxWidth: 900 }} onClick={(e) => e.stopPropagation()}>
            <div className="modal-header">
              <div style={{ minWidth: 0 }}>
                <h2>{previewFile.filename}</h2>
                <div className="muted" style={{ fontSize: "0.78rem" }}>
                  <code>{previewFile.relative_path}</code> · <code>{previewFile.seo_url}</code>
                </div>
              </div>
              <button className="btn btn-ghost btn-sm" onClick={() => setPreviewFile(null)}><X size={16} /></button>
            </div>
            <div className="modal-body">
              <div className="row-head" style={{ marginBottom: 12, alignItems: "center" }}>
                <div className="segmented-wrap">
                  <div className="segmented">
                    <button className={`segmented-btn ${previewMode === "docs" ? "active" : ""}`} onClick={() => setPreviewMode("docs")}>
                      Bản văn phòng (Docs)
                    </button>
                    <button className={`segmented-btn ${previewMode === "raw" ? "active" : ""}`} onClick={() => setPreviewMode("raw")}>
                      Mã nguồn gốc ({previewFile.ext})
                    </button>
                  </div>
                </div>
                <div className="btn-row" style={{ gap: 6 }}>
                  <a className="btn btn-secondary btn-sm" href={exportUrl(previewFile.seo_slug, "docx")} style={{ textDecoration: "none" }}>
                    <FileText size={12} /> Word (.docx)
                  </a>
                  <a className="btn btn-secondary btn-sm" href={exportUrl(previewFile.seo_slug, "xlsx")} style={{ textDecoration: "none" }}>
                    <FileSpreadsheet size={12} /> Excel (.xlsx)
                  </a>
                  <Link href={previewFile.seo_url} className="btn btn-secondary btn-sm" style={{ textDecoration: "none" }}>
                    <ExternalLink size={12} /> Trang SEO
                  </Link>
                </div>
              </div>

              {previewMode === "docs" ? (
                <div className="office-docs-paper" dangerouslySetInnerHTML={{ __html: previewFile.docs_html }} />
              ) : (
                <pre
                  style={{
                    whiteSpace: "pre-wrap",
                    wordBreak: "break-word",
                    fontFamily: "var(--font-mono)",
                    fontSize: "0.84rem",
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
              <button type="button" className="btn btn-primary" onClick={() => setPreviewFile(null)}>Đóng</button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
