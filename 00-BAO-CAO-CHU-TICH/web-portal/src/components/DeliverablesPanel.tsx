"use client";

import React, { useCallback, useEffect, useMemo, useState } from "react";
import {
  CheckCircle2,
  ClipboardCheck,
  Copy,
  Eye,
  FileText,
  FolderOpen,
  X,
} from "lucide-react";
import type { DepartmentSummary } from "@/lib/types";
import type { CompletedTaskWithEvidence, DeliverableArtifact } from "@/lib/deliverables-service";

interface DeliverablesPanelProps {
  departments: DepartmentSummary[];
  onNotify: (msg: string, err?: boolean) => void;
}

function formatSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

export default function DeliverablesPanel({
  departments,
  onNotify,
}: DeliverablesPanelProps) {
  const [subView, setSubView] = useState<"artifacts" | "tasks" | "logs">("artifacts");
  const [deptFilter, setDeptFilter] = useState("");
  const [originFilter, setOriginFilter] = useState<"ALL" | "LIVE" | "DEMO_SEED">("ALL");
  const [search, setSearch] = useState("");

  const [summary, setSummary] = useState<any>(null);
  const [completedTasks, setCompletedTasks] = useState<CompletedTaskWithEvidence[]>([]);
  const [artifacts, setArtifacts] = useState<DeliverableArtifact[]>([]);
  const [postLogs, setPostLogs] = useState<any[]>([]);

  // Live File Result Reader Modal
  const [previewLoading, setPreviewLoading] = useState(false);
  const [previewFile, setPreviewFile] = useState<{
    filename: string;
    relative_path: string;
    ext: string;
    size_bytes: number;
    updated_at: string;
    truncated: boolean;
    filename_compliant: boolean;
    content: string;
  } | null>(null);

  const loadDeliverables = useCallback(async () => {
    try {
      const r = await fetch("/api/deliverables").then((x) => x.json());
      if (r.ok) {
        setSummary(r.summary || null);
        setCompletedTasks(r.completed_tasks || []);
        setArtifacts(r.artifacts || []);
        setPostLogs(r.post_logs || []);
      }
    } catch {}
  }, []);

  useEffect(() => {
    loadDeliverables();
  }, [loadDeliverables]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setPreviewFile(null);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  const openFilePreview = async (relativePath: string) => {
    if (!relativePath) {
      onNotify("Đầu việc này chưa gắn đường dẫn tệp kết quả cụ thể.", true);
      return;
    }
    setPreviewLoading(true);
    try {
      const r = await fetch(`/api/deliverables?file=${encodeURIComponent(relativePath)}`).then((x) => x.json());
      if (!r.ok) throw new Error(r.error);
      setPreviewFile(r.file);
    } catch (err: any) {
      onNotify(err?.message || "Không mở được tệp kết quả", true);
    } finally {
      setPreviewLoading(false);
    }
  };

  const filteredArtifacts = useMemo(() => {
    return artifacts.filter((a) => {
      if (deptFilter && a.department_id !== deptFilter) return false;
      if (search.trim()) {
        const q = search.toLowerCase();
        if (!`${a.filename} ${a.department_name} ${a.relative_path} ${a.folder_kind}`.toLowerCase().includes(q)) return false;
      }
      return true;
    });
  }, [artifacts, deptFilter, search]);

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

  return (
    <>
      <div className="metric-grid">
        <div className="metric-card">
          <div className="metric-label">Tệp báo cáo &amp; kết quả thật</div>
          <div className="metric-value" style={{ color: "var(--accent-blue)" }}>{summary?.artifacts_total ?? artifacts.length}</div>
          <div className="metric-sub">Bấm Xem kết quả để đọc trực tiếp</div>
        </div>
        <div className="metric-card">
          <div className="metric-label">Công việc hoàn thành (LIVE thật)</div>
          <div className="metric-value" style={{ color: "var(--signal-ok)" }}>{summary?.completed_live_count ?? 0}</div>
          <div className="metric-sub">Có biên bản hậu kiểm xác thực</div>
        </div>
        <div className="metric-card">
          <div className="metric-label">Công việc mẫu khởi tạo (DEMO)</div>
          <div className="metric-value">{summary?.completed_demo_count ?? 0}</div>
          <div className="metric-sub">Tách biệt rõ với dữ liệu chạy thật</div>
        </div>
        <div className="metric-card">
          <div className="metric-label">Biên bản hậu kiểm 6 hạng mục</div>
          <div className="metric-value">{summary?.post_logs_total ?? postLogs.length}</div>
          <div className="metric-sub">Log · Task · Memory · Error · Kinh nghiệm</div>
        </div>
      </div>

      {/* SEGMENTED SWITCH + FILTERS */}
      <div className="row-head" style={{ marginBottom: 16, alignItems: "center" }}>
        <div className="segmented-wrap">
          <div className="segmented">
            <button className={`segmented-btn ${subView === "artifacts" ? "active" : ""}`} onClick={() => setSubView("artifacts")}>
              <FileText size={14} /> Báo cáo &amp; File kết quả ({filteredArtifacts.length})
            </button>
            <button className={`segmented-btn ${subView === "tasks" ? "active" : ""}`} onClick={() => setSubView("tasks")}>
              <CheckCircle2 size={14} /> Công việc hoàn thành ({filteredTasks.length})
            </button>
            <button className={`segmented-btn ${subView === "logs" ? "active" : ""}`} onClick={() => setSubView("logs")}>
              <ClipboardCheck size={14} /> Hậu kiểm 6 mục ({filteredLogs.length})
            </button>
          </div>
        </div>
      </div>

      <div className="card">
        <div className="card-head">
          <div>
            <h2>
              {subView === "artifacts"
                ? "Báo cáo & Kết quả bàn giao của 10 Phòng ban"
                : subView === "tasks"
                ? "Danh sách công việc phòng ban đã hoàn thành"
                : "Sổ hậu kiểm 6 hạng mục đã đóng sổ"}
            </h2>
            <div className="muted">Chủ tịch xem trực tiếp nội dung báo cáo, kết quả bàn giao và kiểm chứng bằng chứng hoàn thành của từng phòng.</div>
          </div>
          <div className="filter-bar">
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
            <input placeholder="Tìm tên báo cáo, phòng, agent..." value={search} onChange={(e) => setSearch(e.target.value)} />
          </div>
        </div>

        {/* VIEW 1: REAL ARTIFACTS & REPORTS */}
        {subView === "artifacts" && (
          <>
            <div className="desktop-table-only table-wrap">
              <table>
                <thead>
                  <tr>
                    <th>Tên tệp kết quả / Báo cáo</th>
                    <th>Phòng ban</th>
                    <th>Thư mục</th>
                    <th>Chuẩn tên file</th>
                    <th>Cập nhật</th>
                    <th>Dung lượng</th>
                    <th>Thao tác</th>
                  </tr>
                </thead>
                <tbody>
                  {filteredArtifacts.map((a) => (
                    <tr key={a.id}>
                      <td>
                        <b>{a.filename}</b>
                        <div className="muted" style={{ fontSize: "0.75rem" }}>{a.relative_path}</div>
                      </td>
                      <td>{a.department_name}</td>
                      <td><span className="pill">{a.folder_kind}</span></td>
                      <td>
                        {a.filename_compliant ? (
                          <span className="pill pill-ok">Chuẩn cứng</span>
                        ) : (
                          <span className="pill">Tệp hệ thống</span>
                        )}
                      </td>
                      <td style={{ whiteSpace: "nowrap" }}>{a.updated_at}</td>
                      <td style={{ whiteSpace: "nowrap" }}>{formatSize(a.size_bytes)}</td>
                      <td>
                        <button className="btn btn-primary btn-sm" disabled={previewLoading} onClick={() => openFilePreview(a.relative_path)}>
                          <Eye size={13} /> Xem kết quả
                        </button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>

            <div className="mobile-card-list">
              {filteredArtifacts.map((a) => (
                <div key={a.id} className="data-card">
                  <div className="row-head">
                    <span className="pill">{a.folder_kind}</span>
                    {a.filename_compliant ? <span className="pill pill-ok">Chuẩn cứng</span> : <span className="pill">Tệp hệ thống</span>}
                  </div>
                  <div className="data-card-title">{a.filename}</div>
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
                  <div className="btn-row">
                    <button className="btn btn-primary btn-sm" disabled={previewLoading} onClick={() => openFilePreview(a.relative_path)}>
                      <Eye size={13} /> Xem nội dung kết quả
                    </button>
                  </div>
                </div>
              ))}
            </div>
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
                    <th>Thao tác</th>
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
                        <button
                          className="btn btn-primary btn-sm"
                          disabled={previewLoading || !t.linked_artifact_rel_path}
                          onClick={() => openFilePreview(t.linked_artifact_rel_path)}
                        >
                          <Eye size={13} /> Xem kết quả
                        </button>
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
                      onClick={() => openFilePreview(t.linked_artifact_rel_path)}
                    >
                      <Eye size={13} /> Xem kết quả bàn giao
                    </button>
                  </div>
                </div>
              ))}
            </div>
          </>
        )}

        {/* VIEW 3: 6-ITEM POST-TASK RECORDS WITH DIRECT ARTIFACT VIEW */}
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
                  <div className="kv-list">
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
                      <button className="btn btn-primary btn-sm" onClick={() => openFilePreview(matchedArt.relative_path)}>
                        <Eye size={13} /> Mở xem tệp kết quả
                      </button>
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        )}
      </div>

      {/* CLEAR APPLE RESULT FILE READER MODAL */}
      {previewFile && (
        <div className="modal-backdrop" onClick={() => setPreviewFile(null)}>
          <div className="modal-sheet" style={{ maxWidth: 880 }} onClick={(e) => e.stopPropagation()}>
            <div className="modal-header">
              <div style={{ minWidth: 0 }}>
                <h2 style={{ display: "flex", alignItems: "center", gap: 8 }}>
                  <FolderOpen size={18} /> {previewFile.filename}
                </h2>
                <div className="muted" style={{ fontSize: "0.78rem", marginTop: 2 }}>
                  <code>{previewFile.relative_path}</code> · {formatSize(previewFile.size_bytes)} · Cập nhật {previewFile.updated_at}
                </div>
              </div>
              <button className="btn btn-ghost btn-sm" onClick={() => setPreviewFile(null)}><X size={16} /></button>
            </div>
            <div className="modal-body">
              <div className="btn-row" style={{ marginBottom: 10 }}>
                <span className={`pill ${previewFile.filename_compliant ? "pill-ok" : "pill"}`}>
                  {previewFile.filename_compliant ? "Đạt chuẩn tên file cứng" : "Tệp báo cáo hệ thống"}
                </span>
                {previewFile.truncated && <span className="pill pill-warn">Rút gọn 220KB</span>}
                <button
                  className="btn btn-secondary btn-sm"
                  onClick={() => {
                    navigator.clipboard?.writeText(previewFile.content);
                    onNotify("Đã sao chép nội dung kết quả vào Clipboard.");
                  }}
                >
                  <Copy size={13} /> Sao chép nội dung
                </button>
              </div>
              <pre
                style={{
                  whiteSpace: "pre-wrap",
                  wordBreak: "break-word",
                  fontFamily: previewFile.ext === ".json" || previewFile.ext === ".jsonl" ? "var(--font-mono)" : "inherit",
                  fontSize: "0.87rem",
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
            </div>
            <div className="modal-footer">
              <button className="btn btn-primary" onClick={() => setPreviewFile(null)}>Đóng</button>
            </div>
          </div>
        </div>
      )}
    </>
  );
}
