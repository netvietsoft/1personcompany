"use client";

import React, { useState } from "react";
import Link from "next/link";
import {
  ArrowLeft,
  Check,
  Copy,
  Download,
  FileSpreadsheet,
  FileText,
  Mail,
  MailOpen,
  Printer,
  Send,
  Share2,
  X,
} from "lucide-react";

interface ReportFileData {
  filename: string;
  relative_path: string;
  seo_slug: string;
  seo_url: string;
  department_id: string;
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
}

interface Props {
  initialFile: ReportFileData;
  departments: Array<{ department_id: string; department_name: string }>;
}

function formatSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

export default function ReportDetailClient({ initialFile, departments }: Props) {
  const [file, setFile] = useState(initialFile);
  const [viewMode, setViewMode] = useState<"docs" | "raw">("docs");
  const [busy, setBusy] = useState(false);
  const [toast, setToast] = useState<{ msg: string; err?: boolean } | null>(null);
  const [showSendModal, setShowSendModal] = useState(false);
  const [sendForm, setSendForm] = useState({
    channel: "INTERNAL_DEPARTMENT" as "INTERNAL_DEPARTMENT" | "EMAIL" | "WEBHOOK",
    format: "docx" as "docx" | "xlsx" | "docs" | "original",
    recipient: departments[0]?.department_id || "orch-ceo",
    note: "",
  });

  const notify = (msg: string, err = false) => {
    setToast({ msg, err });
    setTimeout(() => setToast(null), 4000);
  };

  const fullShareUrl =
    typeof window !== "undefined" ? `${window.location.origin}${file.seo_url}` : file.seo_url;

  const exportUrl = (format: "docx" | "xlsx" | "docs" | "original") =>
    `/api/deliverables/export?slug=${encodeURIComponent(file.seo_slug)}&format=${format}`;

  const handleToggleRead = async () => {
    setBusy(true);
    try {
      const nextRead = !file.is_read;
      const res = await fetch("/api/deliverables", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: nextRead ? "MARK_READ" : "MARK_UNREAD",
          slug: file.seo_slug,
        }),
      }).then((r) => r.json());
      if (!res.ok) throw new Error(res.error);
      setFile({ ...file, is_read: res.result.is_read, read_at: res.result.read_at });
      notify(nextRead ? "Đã đánh dấu báo cáo là Đã đọc." : "Đã chuyển báo cáo về Chưa đọc.");
    } catch (err: any) {
      notify(err?.message || "Lỗi cập nhật trạng thái đọc", true);
    } finally {
      setBusy(false);
    }
  };

  const handleShareLink = async () => {
    try {
      if (typeof navigator !== "undefined" && navigator.share) {
        await navigator.share({
          title: `${file.filename} — ${file.department_name}`,
          text: `Báo cáo NextAI (${file.department_name}): ${file.filename}`,
          url: fullShareUrl,
        });
      } else {
        await navigator.clipboard?.writeText(fullShareUrl);
      }
      await fetch("/api/deliverables/share", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          slug: file.seo_slug,
          channel: "SHARE_LINK",
          format: "docs",
          recipient: "Link chia sẻ SEO",
        }),
      });
      notify(`Đã sao chép URL chuẩn SEO: ${file.seo_url}`);
    } catch {
      await navigator.clipboard?.writeText(fullShareUrl);
      notify(`Đã sao chép URL chuẩn SEO: ${file.seo_url}`);
    }
  };

  const handleSendSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    try {
      const res = await fetch("/api/deliverables/share", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          slug: file.seo_slug,
          ...sendForm,
        }),
      }).then((r) => r.json());
      if (!res.ok) throw new Error(res.error);
      notify(res.record.status_detail || "Đã gửi báo cáo thành công.", res.record.status === "FAILED");
      if (res.mailto_url && typeof window !== "undefined") {
        window.location.href = res.mailto_url;
      }
      setShowSendModal(false);
    } catch (err: any) {
      notify(err?.message || "Lỗi gửi báo cáo", true);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div style={{ minHeight: "100vh", background: "#f4f6f9", padding: "20px 16px 60px" }}>
      <div style={{ maxWidth: 960, margin: "0 auto" }}>
        <div className="row-head" style={{ marginBottom: 14, alignItems: "center" }}>
          <Link href="/bao-cao-ket-qua-hoan-thanh" className="btn btn-secondary btn-sm" style={{ textDecoration: "none" }}>
            <ArrowLeft size={14} /> Quay lại Danh sách báo cáo
          </Link>
          <div className="btn-row">
            <button
              className={`btn btn-sm ${file.is_read ? "btn-active-ok" : "btn-secondary"}`}
              aria-pressed={file.is_read}
              disabled={busy}
              onClick={handleToggleRead}
            >
              {file.is_read ? <><MailOpen size={13} /> Đã đọc</> : <><Mail size={13} /> Chưa đọc</>}
            </button>
            <button className="btn btn-secondary btn-sm" onClick={handleShareLink}>
              <Share2 size={13} /> Chia sẻ link SEO
            </button>
            <button className="btn btn-primary btn-sm" onClick={() => setShowSendModal(true)}>
              <Send size={13} /> Gửi báo cáo đi
            </button>
          </div>
        </div>

        <article className="card" style={{ padding: "26px 28px" }}>
          <div style={{ fontSize: "0.75rem", fontWeight: 700, color: "var(--accent-blue)", textTransform: "uppercase", letterSpacing: "0.04em", marginBottom: 6 }}>
            Tập đoàn NextAI · {file.department_name} (PHONG-{file.department_code})
          </div>
          <h1 style={{ margin: "0 0 10px", fontSize: "1.45rem", lineHeight: 1.3, color: "var(--text-primary)", overflowWrap: "anywhere" }}>
            {file.filename.replace(/\.[^.]+$/, "")}
          </h1>

          <div className="btn-row" style={{ marginBottom: 14 }}>
            <span className="pill">{file.folder_kind}</span>
            <span className={`pill ${file.filename_compliant ? "pill-ok" : ""}`}>
              {file.filename_compliant ? "Đạt chuẩn tên file cứng" : "Tệp báo cáo hệ thống"}
            </span>
            <span className={`pill ${file.is_read ? "pill-ok" : "pill-blue"}`}>
              {file.is_read ? `Đã đọc${file.read_at ? ` · ${file.read_at}` : ""}` : "Báo cáo mới · Chưa đọc"}
            </span>
            <span className="muted">{file.updated_at} · {formatSize(file.size_bytes)}</span>
          </div>

          <div className="muted" style={{ marginBottom: 14, fontSize: "0.8rem" }}>
            URL chuẩn SEO: <code>{file.seo_url}</code>
          </div>

          {/* OFFICE DOWNLOAD & VIEW TOOLBAR */}
          <div className="row-head" style={{ marginBottom: 18, paddingBottom: 14, borderBottom: "1px solid var(--border-hairline)", alignItems: "center" }}>
            <div className="segmented-wrap">
              <div className="segmented">
                <button className={`segmented-btn ${viewMode === "docs" ? "active" : ""}`} onClick={() => setViewMode("docs")}>
                  <FileText size={14} /> Bản văn phòng (Docs)
                </button>
                <button className={`segmented-btn ${viewMode === "raw" ? "active" : ""}`} onClick={() => setViewMode("raw")}>
                  Mã nguồn gốc ({file.ext})
                </button>
              </div>
            </div>

            <div className="btn-row">
              <a className="btn btn-secondary btn-sm" href={exportUrl("docx")} style={{ textDecoration: "none" }}>
                <FileText size={13} /> Tải Word (.docx)
              </a>
              <a className="btn btn-secondary btn-sm" href={exportUrl("xlsx")} style={{ textDecoration: "none" }}>
                <FileSpreadsheet size={13} /> Tải Excel (.xlsx)
              </a>
              <a className="btn btn-secondary btn-sm" href={exportUrl("docs")} style={{ textDecoration: "none" }}>
                <Download size={13} /> Tải Docs (.html)
              </a>
              <a className="btn btn-secondary btn-sm" href={exportUrl("original")} style={{ textDecoration: "none" }}>
                <Download size={13} /> Tải file gốc
              </a>
              <button className="btn btn-secondary btn-sm" onClick={() => window.print()}>
                <Printer size={13} /> In / PDF
              </button>
            </div>
          </div>

          {viewMode === "docs" ? (
            <div className="office-docs-paper" dangerouslySetInnerHTML={{ __html: file.docs_html }} />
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
              {file.content}
            </pre>
          )}
        </article>
      </div>

      {toast && (
        <div className={`toast ${toast.err ? "is-error" : ""}`}>
          <Check size={15} />
          <span>{toast.msg}</span>
        </div>
      )}

      {showSendModal && (
        <div className="modal-backdrop" onClick={() => setShowSendModal(false)}>
          <div className="modal-sheet" onClick={(e) => e.stopPropagation()}>
            <div className="modal-header">
              <h2>Gửi &amp; Chia sẻ Báo cáo</h2>
              <button className="btn btn-ghost btn-sm" onClick={() => setShowSendModal(false)}><X size={16} /></button>
            </div>
            <form onSubmit={handleSendSubmit}>
              <div className="modal-body form-stack">
                <div className="muted">
                  <b>{file.filename}</b> · <code>{file.seo_url}</code>
                </div>
                <div className="btn-row">
                  <button
                    type="button"
                    className="btn btn-secondary btn-sm"
                    onClick={() => {
                      navigator.clipboard?.writeText(fullShareUrl);
                      notify("Đã sao chép URL chuẩn SEO.");
                    }}
                  >
                    <Copy size={13} /> Sao chép Link SEO
                  </button>
                </div>
                <div className="form-row-2">
                  <label>
                    Kênh gửi đi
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
                      <option value="EMAIL">Gửi qua Email (kèm link tải Word/Excel)</option>
                      <option value="WEBHOOK">Gửi qua Webhook (Zalo / Telegram / n8n)</option>
                    </select>
                  </label>
                  <label>
                    Định dạng đính kèm / ưu tiên
                    <select value={sendForm.format} onChange={(e) => setSendForm({ ...sendForm, format: e.target.value as any })}>
                      <option value="docx">Microsoft Word (.docx)</option>
                      <option value="xlsx">Microsoft Excel (.xlsx)</option>
                      <option value="docs">Văn phòng Docs (.html / PDF)</option>
                      <option value="original">File gốc ({file.ext})</option>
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
                    {sendForm.channel === "EMAIL" ? "Địa chỉ Email người nhận" : "URL Webhook đích (https://...)"}
                    <input
                      required
                      type={sendForm.channel === "EMAIL" ? "email" : "url"}
                      placeholder={sendForm.channel === "EMAIL" ? "partner@company.com" : "https://hooks.example.com/..."}
                      value={sendForm.recipient}
                      onChange={(e) => setSendForm({ ...sendForm, recipient: e.target.value })}
                    />
                  </label>
                )}
                <label>
                  Lời nhắn gửi kèm
                  <textarea rows={3} placeholder="Ghi chú nội dung cần xử lý hoặc tóm tắt nhanh..." value={sendForm.note} onChange={(e) => setSendForm({ ...sendForm, note: e.target.value })} />
                </label>
              </div>
              <div className="modal-footer">
                <button type="button" className="btn btn-secondary" onClick={() => setShowSendModal(false)}>Hủy</button>
                <button type="submit" className="btn btn-primary" disabled={busy}>
                  <Send size={14} /> Gửi báo cáo ngay
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
}
