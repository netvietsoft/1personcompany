"use client";

import React, { useCallback, useEffect, useRef, useState } from "react";
import {
  ArrowUpRight,
  Bot,
  CheckCircle2,
  FileText,
  FolderOpen,
  Image as ImageIcon,
  Paperclip,
  RotateCcw,
  Send,
  Sparkles,
  X,
} from "lucide-react";
import type { CeoChatMessage } from "@/lib/ceo-chat-service";

interface PendingUpload {
  id: string;
  file: File;
  previewUrl?: string;
  isImage: boolean;
}

interface CeoChatCommandBoxProps {
  onNavigatePath: (href: string) => void;
  onNotify: (msg: string, err?: boolean) => void;
  onDataChanged: () => Promise<void>;
}

const QUICK_PROMPTS = [
  "Kiểm tra Ads hôm nay & đề xuất cắt lỗ/scale ngay cho MKT + TCKT",
  "Phân tích mẫu thiết kế theo ảnh đính kèm ➔ Thiết kế, Nhập khẩu vải & Xưởng SX",
  "Rà soát đơn hoàn Viettel Post & tồn kho 5 kênh ➔ KD Online + Kho xử lý ngay",
  "Lập báo cáo tổng hợp doanh thu, chi phí & dòng tiền tuần này trình Chủ tịch",
];

function fmtBytes(n: number): string {
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  return `${(n / (1024 * 1024)).toFixed(1)} MB`;
}

function renderFormattedText(text: string) {
  const lines = (text || "").split("\n");
  return lines.map((line, idx) => {
    const parts = line.split(/(\*\*[^*]+\*\*|`[^`]+`)/g);
    return (
      <div key={idx} style={{ minHeight: line.trim() ? undefined : 6 }}>
        {parts.map((part, i) => {
          if (part.startsWith("**") && part.endsWith("**")) {
            return <strong key={i}>{part.slice(2, -2)}</strong>;
          }
          if (part.startsWith("`") && part.endsWith("`")) {
            return <code key={i}>{part.slice(1, -1)}</code>;
          }
          return <React.Fragment key={i}>{part}</React.Fragment>;
        })}
      </div>
    );
  });
}

export default function CeoChatCommandBox({
  onNavigatePath,
  onNotify,
  onDataChanged,
}: CeoChatCommandBoxProps) {
  const [messages, setMessages] = useState<CeoChatMessage[]>([]);
  const [meta, setMeta] = useState<any>(null);
  const [input, setInput] = useState("");
  const [mode, setMode] = useState<"DISPATCH" | "CHAT_ONLY">("DISPATCH");
  const [pendingFiles, setPendingFiles] = useState<PendingUpload[]>([]);
  const [sending, setSending] = useState(false);
  const [dragOver, setDragOver] = useState(false);
  const [lightboxImg, setLightboxImg] = useState<{ url: string; name: string } | null>(null);

  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const imgInputRef = useRef<HTMLInputElement | null>(null);
  const threadRef = useRef<HTMLDivElement | null>(null);

  const loadChat = useCallback(async () => {
    try {
      const res = await fetch("/api/ceo/chat", { cache: "no-store" }).then((r) => r.json());
      if (res.ok) {
        setMessages(res.store?.messages || []);
        setMeta(res.meta || null);
      }
    } catch {}
  }, []);

  useEffect(() => {
    loadChat();
  }, [loadChat]);

  useEffect(() => {
    if (threadRef.current) {
      threadRef.current.scrollTop = threadRef.current.scrollHeight;
    }
  }, [messages, sending]);

  const addFiles = useCallback(
    (incoming: FileList | File[]) => {
      const arr = Array.from(incoming || []);
      if (arr.length === 0) return;
      const next: PendingUpload[] = [];
      for (const f of arr) {
        if (f.size > 20 * 1024 * 1024) {
          onNotify(`Tệp "${f.name}" vượt quá 20MB.`, true);
          continue;
        }
        const isImg = (f.type || "").startsWith("image/") || /\.(png|jpe?g|webp|gif)$/i.test(f.name);
        next.push({
          id: `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
          file: f,
          isImage: isImg,
          previewUrl: isImg ? URL.createObjectURL(f) : undefined,
        });
      }
      setPendingFiles((prev) => [...prev, ...next].slice(0, 8));
    },
    [onNotify]
  );

  const removePending = (id: string) => {
    setPendingFiles((prev) => {
      const target = prev.find((x) => x.id === id);
      if (target?.previewUrl) URL.revokeObjectURL(target.previewUrl);
      return prev.filter((x) => x.id !== id);
    });
  };

  const handlePaste = (e: React.ClipboardEvent) => {
    const items = e.clipboardData?.items;
    if (!items) return;
    const pastedFiles: File[] = [];
    for (let i = 0; i < items.length; i++) {
      const it = items[i];
      if (it.kind === "file") {
        const f = it.getAsFile();
        if (f) pastedFiles.push(f);
      }
    }
    if (pastedFiles.length > 0) {
      addFiles(pastedFiles);
      onNotify(`Đã dán ${pastedFiles.length} ảnh/tệp từ clipboard vào khung chat CEO.`);
    }
  };

  const handleDrop = (e: React.DragEvent) => {
    e.preventDefault();
    setDragOver(false);
    if (e.dataTransfer?.files?.length) {
      addFiles(e.dataTransfer.files);
    }
  };

  const submitMessage = async (overrideText?: string, overrideMode?: "DISPATCH" | "CHAT_ONLY") => {
    const textToSend = (overrideText !== undefined ? overrideText : input).trim();
    const effectiveMode = overrideMode || mode;
    if (!textToSend && pendingFiles.length === 0) return;

    setSending(true);
    try {
      const form = new FormData();
      form.append("text", textToSend);
      form.append("mode", effectiveMode);
      form.append("auto_run", "true");
      for (const pf of pendingFiles) {
        form.append("files", pf.file, pf.file.name);
      }

      const res = await fetch("/api/ceo/chat", {
        method: "POST",
        body: form,
      }).then((r) => r.json());
      if (!res.ok) throw new Error(res.error);

      if (res.store?.messages) setMessages(res.store.messages);
      if (res.meta) setMeta(res.meta);
      setInput("");
      pendingFiles.forEach((pf) => {
        if (pf.previewUrl) URL.revokeObjectURL(pf.previewUrl);
      });
      setPendingFiles([]);

      const dr = res.ceo_message?.dispatch_result;
      if (dr) {
        onNotify(
          `CEO đã tiếp nhận ${dr.request_id}, phân rã xuống ${dr.departments.length} phòng ban & kích chạy ${dr.auto_execution_started} Agent.`
        );
        await onDataChanged();
      } else {
        onNotify("CEO đã phản hồi chỉ đạo của Chủ tịch.");
      }
    } catch (err: any) {
      onNotify(err?.message || "Lỗi gửi tin nhắn tới CEO", true);
    } finally {
      setSending(false);
    }
  };

  const handleClearChat = async () => {
    if (typeof window !== "undefined" && !window.confirm("Bắt đầu cuộc trò chuyện mới với CEO? (Các đầu việc đã giao xuống phòng ban vẫn được giữ nguyên).")) {
      return;
    }
    try {
      const res = await fetch("/api/ceo/chat", { method: "DELETE" }).then((r) => r.json());
      if (res.ok && res.store?.messages) {
        setMessages(res.store.messages);
        onNotify("Đã mở cuộc hội thoại mới với Tổng Giám Đốc (CEO).");
      }
    } catch {}
  };

  return (
    <div
      className={`ceo-chat-shell ${dragOver ? "is-drag-over" : ""}`}
      onDragOver={(e) => {
        e.preventDefault();
        setDragOver(true);
      }}
      onDragLeave={() => setDragOver(false)}
      onDrop={handleDrop}
    >
      {/* HEADER */}
      <div className="ceo-chat-head">
        <div style={{ display: "flex", alignItems: "center", gap: 10 }}>
          <div className="ceo-chat-avatar">
            <Sparkles size={17} />
          </div>
          <div>
            <div style={{ fontWeight: 700, fontSize: "0.98rem", color: "#09090b", display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
              <span>Chat Chỉ Đạo Trực Tiếp Với CEO</span>
              <span className="pill pill-ok" style={{ fontSize: "0.7rem" }}>
                {meta?.ceo_name || "Tổng Giám Đốc (CEO AI)"} · {meta?.total_departments || 12} phòng sẵn sàng
              </span>
            </div>
            <div className="muted" style={{ fontSize: "0.78rem" }}>
              Nhắn chỉ đạo, dán ảnh (<code>Ctrl+V</code>) hoặc kéo thả file ➔ CEO tự phân rã công việc xuống từng phòng ban &amp; kích Agent chạy ngay.
            </div>
          </div>
        </div>

        <div className="btn-row">
          <button
            type="button"
            className={`btn btn-sm ${mode === "DISPATCH" ? "btn-active-blue" : "btn-secondary"}`}
            onClick={() => setMode("DISPATCH")}
            title="CEO tự động tạo Yêu cầu Chủ tịch, phân rã từng phòng và kích chạy Agent ngay"
          >
            CEO phân rã &amp; giao phòng ngay
          </button>
          <button
            type="button"
            className={`btn btn-sm ${mode === "CHAT_ONLY" ? "btn-active-blue" : "btn-secondary"}`}
            onClick={() => setMode("CHAT_ONLY")}
            title="Trao đổi chiến lược với CEO trước khi bấm đẩy việc"
          >
            Chỉ thảo luận
          </button>
          <button
            type="button"
            className="btn btn-ghost btn-sm"
            onClick={handleClearChat}
            title="Bắt đầu cuộc hội thoại mới"
          >
            <RotateCcw size={13} /> Chat mới
          </button>
        </div>
      </div>

      {/* MESSAGE THREAD */}
      <div className="ceo-chat-thread" ref={threadRef}>
        {messages.map((m) => {
          const isChairman = m.role === "chairman";
          return (
            <div key={m.id} className={`ceo-msg-row ${isChairman ? "is-chairman" : "is-ceo"}`}>
              {!isChairman && (
                <div className="ceo-msg-icon">
                  <Bot size={15} />
                </div>
              )}

              <div className={`ceo-msg-bubble ${isChairman ? "is-chairman" : "is-ceo"}`}>
                <div className="ceo-msg-meta">
                  <b>{isChairman ? "Chủ tịch Tony Phạm" : "Tổng Giám Đốc (CEO AI)"}</b>
                  <span>{m.created_at}</span>
                  {!isChairman && m.ceo_brain_used && (
                    <span className="pill" style={{ fontSize: "0.68rem", padding: "0 6px" }}>
                      {m.ceo_brain_used}
                    </span>
                  )}
                </div>

                {/* Attachments (Images & Files) */}
                {(m.attachments || []).length > 0 && (
                  <div className="ceo-att-grid">
                    {m.attachments.map((att) =>
                      att.is_image ? (
                        <button
                          key={att.id}
                          type="button"
                          className="ceo-att-img-btn"
                          onClick={() => setLightboxImg({ url: att.preview_url, name: att.filename })}
                          title={`Xem phóng to ${att.filename}`}
                        >
                          <img src={att.preview_url} alt={att.filename} />
                          <span>{att.filename}</span>
                        </button>
                      ) : (
                        <a
                          key={att.id}
                          href={att.preview_url}
                          target="_blank"
                          rel="noreferrer"
                          className="ceo-att-file-chip"
                        >
                          <FileText size={13} />
                          <span>{att.filename}</span>
                          <span className="muted">({fmtBytes(att.size_bytes)})</span>
                        </a>
                      )
                    )}
                  </div>
                )}

                <div className="ceo-msg-text">{renderFormattedText(m.content)}</div>

                {/* LIVE CEO DECOMPOSITION RESULT CARD */}
                {m.dispatch_result && (
                  <div className="ceo-dispatch-card">
                    <div className="row-head" style={{ alignItems: "center", marginBottom: 8 }}>
                      <div style={{ display: "flex", alignItems: "center", gap: 6, flexWrap: "wrap" }}>
                        <CheckCircle2 size={15} color="#15803d" />
                        <b style={{ color: "#135638" }}>
                          CEO đã tạo {m.dispatch_result.request_id} &amp; phân rã xuống {m.dispatch_result.departments.length} phòng ban
                        </b>
                        <span className="pill pill-ok">Đã kích chạy {m.dispatch_result.auto_execution_started} Agent</span>
                      </div>
                      <button
                        type="button"
                        className="btn btn-secondary btn-sm"
                        onClick={() => onNavigatePath(m.dispatch_result!.request_href)}
                      >
                        Xem Yêu cầu {m.dispatch_result.request_id} <ArrowUpRight size={12} />
                      </button>
                    </div>

                    <div className="ceo-dispatch-list">
                      {m.dispatch_result.departments.map((d) => (
                        <div key={`${d.assignment_id}-${d.department_id}`} className="ceo-dispatch-item">
                          <div className="row-head" style={{ alignItems: "center" }}>
                            <div>
                              <code>{d.assignment_id}</code> <b>{d.department_name}</b>
                              {d.agent_name && (
                                <span className="muted" style={{ fontSize: "0.76rem" }}>
                                  {" "}
                                  · Agent: <b>{d.agent_name}</b> {d.employee_code ? `(${d.employee_code})` : ""}
                                </span>
                              )}
                            </div>
                            <div className="btn-row">
                              <button
                                type="button"
                                className="btn btn-secondary btn-sm"
                                onClick={() => onNavigatePath(d.dept_work_href)}
                              >
                                Xem phòng <ArrowUpRight size={11} />
                              </button>
                              <button
                                type="button"
                                className="btn btn-ghost btn-sm"
                                onClick={() => onNavigatePath(d.dept_reports_href)}
                              >
                                <FolderOpen size={11} /> Báo cáo
                              </button>
                            </div>
                          </div>
                          <div className="muted" style={{ fontSize: "0.78rem", marginTop: 3 }}>
                            {d.summary}
                          </div>
                        </div>
                      ))}
                    </div>
                  </div>
                )}

                {/* Quick Escalate-to-Dispatch button if message was CHAT_ONLY */}
                {!isChairman && m.mode === "CHAT_ONLY" && !m.dispatch_result && m.id !== "CEO-WELCOME-001" && (
                  <div className="btn-row" style={{ marginTop: 8 }}>
                    <button
                      type="button"
                      className="btn btn-primary btn-sm"
                      disabled={sending}
                      onClick={() => submitMessage(`Triển khai ngay phương án CEO vừa đề xuất: ${m.content.slice(0, 260)}`, "DISPATCH")}
                    >
                      <Send size={12} /> Chốt &amp; Giao CEO phân rã xuống phòng ban ngay
                    </button>
                  </div>
                )}
              </div>
            </div>
          );
        })}

        {sending && (
          <div className="ceo-msg-row is-ceo">
            <div className="ceo-msg-icon">
              <Bot size={15} />
            </div>
            <div className="ceo-msg-bubble is-ceo" style={{ display: "flex", alignItems: "center", gap: 8 }}>
              <span className="working-spinner" />
              <span>
                {mode === "DISPATCH"
                  ? "CEO đang phân tích nội dung/ảnh đính kèm, phân rã đầu việc xuống từng phòng ban & kích hoạt Agent..."
                  : "CEO đang phân tích câu hỏi của Chủ tịch..."}
              </span>
            </div>
          </div>
        )}
      </div>

      {/* QUICK PROMPT CHIPS */}
      <div className="ceo-quick-chips">
        {QUICK_PROMPTS.map((qp, i) => (
          <button
            key={i}
            type="button"
            className="ceo-quick-chip"
            disabled={sending}
            onClick={() => setInput(qp)}
          >
            {qp}
          </button>
        ))}
      </div>

      {/* PENDING ATTACHMENT PREVIEW STRIP */}
      {pendingFiles.length > 0 && (
        <div className="ceo-pending-strip">
          {pendingFiles.map((pf) => (
            <div key={pf.id} className="ceo-pending-item">
              {pf.isImage && pf.previewUrl ? (
                <img src={pf.previewUrl} alt={pf.file.name} />
              ) : (
                <div className="ceo-pending-file-icon">
                  <FileText size={16} />
                </div>
              )}
              <div style={{ minWidth: 0, maxWidth: 160 }}>
                <div style={{ fontSize: "0.75rem", fontWeight: 600, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                  {pf.file.name}
                </div>
                <div className="muted" style={{ fontSize: "0.68rem" }}>{fmtBytes(pf.file.size)}</div>
              </div>
              <button type="button" className="ceo-pending-remove" onClick={() => removePending(pf.id)} aria-label="Gỡ tệp">
                <X size={12} />
              </button>
            </div>
          ))}
        </div>
      )}

      {/* GEMINI / CHATGPT COMPOSER BAR */}
      <div className="ceo-composer-box">
        <input
          ref={imgInputRef}
          type="file"
          accept="image/*"
          multiple
          hidden
          onChange={(e) => {
            if (e.target.files) addFiles(e.target.files);
            e.target.value = "";
          }}
        />
        <input
          ref={fileInputRef}
          type="file"
          accept=".pdf,.doc,.docx,.xls,.xlsx,.csv,.txt,.md,.json,image/*"
          multiple
          hidden
          onChange={(e) => {
            if (e.target.files) addFiles(e.target.files);
            e.target.value = "";
          }}
        />

        <div className="ceo-composer-tools">
          <button
            type="button"
            className="btn btn-secondary btn-sm"
            disabled={sending}
            onClick={() => imgInputRef.current?.click()}
            title="Thêm ảnh mẫu, ảnh chụp màn hình Ads/báo cáo (hoặc bấm Ctrl+V dán trực tiếp)"
          >
            <ImageIcon size={14} /> Thêm ảnh
          </button>
          <button
            type="button"
            className="btn btn-secondary btn-sm"
            disabled={sending}
            onClick={() => fileInputRef.current?.click()}
            title="Đính kèm file Excel, Word, PDF, CSV, báo cáo..."
          >
            <Paperclip size={14} /> Đính kèm file
          </button>
        </div>

        <textarea
          className="ceo-composer-input"
          rows={2}
          disabled={sending}
          value={input}
          onPaste={handlePaste}
          onChange={(e) => setInput(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter" && !e.shiftKey) {
              e.preventDefault();
              submitMessage();
            }
          }}
          placeholder={
            mode === "DISPATCH"
              ? "Nhắn chỉ đạo cho CEO (hoặc dán ảnh Ctrl+V / kéo thả file)... Nhấn Enter để CEO phân rã & giao thẳng xuống từng phòng ban!"
              : "Hỏi đáp hoặc bàn chiến lược với Tổng Giám Đốc (CEO AI)... Nhấn Enter để gửi"
          }
        />

        <button
          type="button"
          className="btn btn-primary ceo-send-btn"
          disabled={sending || (!input.trim() && pendingFiles.length === 0)}
          onClick={() => submitMessage()}
        >
          <Send size={15} /> {mode === "DISPATCH" ? "Đẩy CEO phân rã" : "Gửi CEO"}
        </button>
      </div>

      {/* LIGHTBOX FOR ATTACHED IMAGE PREVIEW */}
      {lightboxImg && (
        <div className="modal-backdrop" onClick={() => setLightboxImg(null)}>
          <div className="modal-sheet" style={{ width: "min(860px, calc(100vw - 24px))" }} onClick={(e) => e.stopPropagation()}>
            <div className="modal-header">
              <h2 style={{ margin: 0 }}>{lightboxImg.name}</h2>
              <button className="btn btn-ghost btn-sm" onClick={() => setLightboxImg(null)}><X size={16} /></button>
            </div>
            <div className="modal-body" style={{ textAlign: "center" }}>
              <img src={lightboxImg.url} alt={lightboxImg.name} style={{ maxWidth: "100%", maxHeight: "72vh", borderRadius: 10 }} />
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
