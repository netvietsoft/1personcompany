"use client";

import React, { useCallback, useEffect, useRef, useState } from "react";
import {
  ArrowUpRight,
  Bot,
  CheckCircle2,
  Cpu,
  FileText,
  FolderOpen,
  Image as ImageIcon,
  Paperclip,
  Plus,
  RotateCcw,
  Send,
  Sparkles,
  Terminal,
  X,
  Zap,
} from "lucide-react";
import type { CeoChatMessage } from "@/lib/ceo-chat-service";

interface PendingUpload {
  id: string;
  file: File;
  previewUrl?: string;
  isImage: boolean;
}

interface CeoChatCommandBoxProps {
  scope?: string; // "chu-tich" (default Bàn Chủ Tịch -> CEO) or a department_id like "orch-marketing"
  departmentName?: string;
  onNavigatePath: (href: string) => void;
  onOpenDataFolder?: (explorerPath: string) => void;
  onNotify: (msg: string, err?: boolean) => void;
  onDataChanged: () => Promise<void>;
}

function fmtBytes(n: number): string {
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  return `${(n / (1024 * 1024)).toFixed(1)} MB`;
}

function renderInlineMd(text: string): React.ReactNode {
  const parts = (text || "").split(/(\*\*[^*]+\*\*|`[^`]+`)/g);
  return parts.map((part, i) => {
    if (part.startsWith("**") && part.endsWith("**")) {
      return <strong key={i}>{part.slice(2, -2)}</strong>;
    }
    if (part.startsWith("`") && part.endsWith("`")) {
      return <code key={i}>{part.slice(1, -1)}</code>;
    }
    return <React.Fragment key={i}>{part}</React.Fragment>;
  });
}

function isMdTableSep(line: string): boolean {
  const t = line.trim();
  return /^\|?(\s*:?-+:?\s*\|)+\s*:?-+:?\s*\|?$/.test(t);
}

function splitMdRow(line: string): string[] {
  return line
    .trim()
    .replace(/^\|/, "")
    .replace(/\|$/, "")
    .split("|")
    .map((c) => c.trim());
}

function renderFormattedText(text: string, onOpenImage?: (url: string, name: string) => void) {
  const lines = (text || "").split(/\r?\n/);
  const nodes: React.ReactNode[] = [];
  let i = 0;

  while (i < lines.length) {
    const raw = lines[i];
    const trimmed = raw.trim();

    if (!trimmed) {
      nodes.push(<div key={`sp-${i}`} style={{ height: 7 }} />);
      i++;
      continue;
    }

    // Inline Markdown image: ![alt](url)
    const imgMatch = trimmed.match(/^!\[([^\]]*)\]\(([^)]+)\)$/);
    if (imgMatch) {
      const alt = imgMatch[1].trim() || "Ảnh thiết kế";
      const src = imgMatch[2].trim();
      nodes.push(
        <div key={`img-${i}`} style={{ margin: "10px 0" }}>
          <button
            type="button"
            className="ceo-att-img-btn"
            style={{ maxWidth: 480 }}
            onClick={() => onOpenImage?.(src, alt)}
            title={`Bấm xem phóng to: ${alt}`}
          >
            <img src={src} alt={alt} style={{ width: "100%", height: "auto", maxHeight: 310, objectFit: "contain" }} />
            <span>{alt}</span>
          </button>
        </div>
      );
      i++;
      continue;
    }

    // Markdown table
    if (trimmed.includes("|") && i + 1 < lines.length && isMdTableSep(lines[i + 1])) {
      const headers = splitMdRow(trimmed);
      i += 2;
      const rows: string[][] = [];
      while (i < lines.length && lines[i].trim().includes("|") && !lines[i].trim().startsWith("#")) {
        rows.push(splitMdRow(lines[i]));
        i++;
      }
      nodes.push(
        <div key={`tbl-${i}`} style={{ overflowX: "auto", margin: "10px 0" }}>
          <table className="data-table" style={{ width: "100%", borderCollapse: "collapse", fontSize: "0.92rem" }}>
            <thead>
              <tr>
                {headers.map((h, hi) => (
                  <th
                    key={hi}
                    style={{
                      textAlign: "left",
                      padding: "7px 10px",
                      background: "#f8fafc",
                      border: "1px solid #cbd5e1",
                      fontWeight: 700,
                      color: "#09090b",
                    }}
                  >
                    {renderInlineMd(h)}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {rows.map((row, ri) => (
                <tr key={ri}>
                  {headers.map((_, ci) => (
                    <td
                      key={ci}
                      style={{
                        padding: "6px 10px",
                        border: "1px solid #e2e8f0",
                        color: "#09090b",
                        verticalAlign: "top",
                      }}
                    >
                      {renderInlineMd(row[ci] || "")}
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      );
      continue;
    }

    // Headings
    const hMatch = trimmed.match(/^(#{1,3})\s+(.+)$/);
    if (hMatch) {
      nodes.push(
        <div
          key={`h-${i}`}
          style={{
            fontWeight: 700,
            fontSize: hMatch[1].length <= 2 ? "1.02rem" : "0.97rem",
            color: "#09090b",
            marginTop: 10,
            marginBottom: 4,
          }}
        >
          {renderInlineMd(hMatch[2])}
        </div>
      );
      i++;
      continue;
    }

    // Horizontal rule
    if (/^---+$/.test(trimmed)) {
      nodes.push(<hr key={`hr-${i}`} style={{ border: "none", borderTop: "1px solid #e2e8f0", margin: "8px 0" }} />);
      i++;
      continue;
    }

    // Bullet item
    const bMatch = trimmed.match(/^[-•*]\s+(.+)$/);
    if (bMatch) {
      nodes.push(
        <div key={`b-${i}`} style={{ display: "flex", gap: 7, paddingLeft: 4, margin: "2px 0" }}>
          <span style={{ color: "#135638", fontWeight: 700 }}>•</span>
          <span style={{ flex: 1 }}>{renderInlineMd(bMatch[1])}</span>
        </div>
      );
      i++;
      continue;
    }

    nodes.push(
      <div key={`p-${i}`} style={{ margin: "2px 0" }}>
        {renderInlineMd(raw)}
      </div>
    );
    i++;
  }

  return nodes;
}

export default function CeoChatCommandBox({
  scope = "chu-tich",
  departmentName,
  onNavigatePath,
  onOpenDataFolder,
  onNotify,
  onDataChanged,
}: CeoChatCommandBoxProps) {
  const isDept = scope !== "chu-tich";
  const [messages, setMessages] = useState<CeoChatMessage[]>([]);
  const [meta, setMeta] = useState<any>(null);
  const [input, setInput] = useState("");
  const [mode, setMode] = useState<"DISPATCH" | "CHAT_ONLY">("DISPATCH");
  const [executionEngine, setExecutionEngine] = useState<"AUTO" | "PASEO_FULL_TOOL">("AUTO");
  const [pendingFiles, setPendingFiles] = useState<PendingUpload[]>([]);
  const [sending, setSending] = useState(false);
  const [dragOver, setDragOver] = useState(false);
  const [lightboxImg, setLightboxImg] = useState<{ url: string; name: string } | null>(null);
  const [paseoLogModal, setPaseoLogModal] = useState<{ agentId: string; title: string; logs: string; loading: boolean } | null>(null);
  const [paseoFollowUp, setPaseoFollowUp] = useState("");
  const [plusMenuOpen, setPlusMenuOpen] = useState(false);

  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const imgInputRef = useRef<HTMLInputElement | null>(null);
  const threadRef = useRef<HTMLDivElement | null>(null);
  const plusMenuRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!plusMenuOpen) return;
    const onDown = (e: MouseEvent) => {
      if (plusMenuRef.current && !plusMenuRef.current.contains(e.target as Node)) {
        setPlusMenuOpen(false);
      }
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setPlusMenuOpen(false);
    };
    document.addEventListener("mousedown", onDown);
    window.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("mousedown", onDown);
      window.removeEventListener("keydown", onKey);
    };
  }, [plusMenuOpen]);

  const loadChat = useCallback(async () => {
    try {
      const res = await fetch(`/api/ceo/chat?scope=${encodeURIComponent(scope)}`, { cache: "no-store" }).then((r) => r.json());
      if (res.ok) {
        setMessages(res.store?.messages || []);
        setMeta(res.meta || null);
      }
    } catch {}
  }, [scope]);

  useEffect(() => {
    loadChat();
    const timer = setInterval(() => {
      if (!sending) {
        fetch(`/api/ceo/chat?scope=${encodeURIComponent(scope)}`, { cache: "no-store" })
          .then((r) => r.json())
          .then((res) => {
            if (!res.ok || !Array.isArray(res.store?.messages)) return;
            setMessages((prev) => {
              const incoming: CeoChatMessage[] = res.store.messages;
              if (prev.some((m) => m.id.startsWith("TEMP-"))) return prev;
              const prevLast = prev[prev.length - 1]?.id;
              const nextLast = incoming[incoming.length - 1]?.id;
              if (prev.length === incoming.length && prevLast === nextLast) return prev;
              return incoming;
            });
          })
          .catch(() => {});
      }
    }, 5000);
    return () => clearInterval(timer);
  }, [loadChat, scope, sending]);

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
      onNotify(`Đã dán ${pastedFiles.length} ảnh/tệp từ clipboard vào khung chat.`);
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
    if (sending) return;
    const textToSend = (overrideText !== undefined ? overrideText : input).trim();
    const effectiveMode = overrideMode || mode;
    const filesToSend = [...pendingFiles];
    if (!textToSend && filesToSend.length === 0) return;

    const now = new Date();
    const p = (n: number) => String(n).padStart(2, "0");
    const createdAtNow = `${now.getFullYear()}-${p(now.getMonth() + 1)}-${p(now.getDate())} ${p(now.getHours())}:${p(now.getMinutes())}:${p(now.getSeconds())}`;
    const optimisticId = `TEMP-CH-${Date.now()}`;
    const optimisticMsg: CeoChatMessage = {
      id: optimisticId,
      role: "chairman",
      mode: effectiveMode,
      speaker_label: "Chủ tịch Tony Phạm",
      content: textToSend || `(Gửi kèm ${filesToSend.length} tệp/ảnh)`,
      attachments: filesToSend.map((pf) => ({
        id: pf.id,
        filename: pf.file.name,
        stored_name: pf.file.name,
        relative_path: "",
        preview_url: pf.previewUrl || "",
        mime_type: pf.file.type || "application/octet-stream",
        size_bytes: pf.file.size,
        is_image: pf.isImage,
      })),
      created_at: createdAtNow,
    };

    // Hiển thị tin nhắn Chủ tịch ngay lập tức (0ms Optimistic UI) & xóa ô nhập
    setMessages((prev) => [...prev, optimisticMsg]);
    if (overrideText === undefined) setInput("");
    setPendingFiles([]);
    setSending(true);

    try {
      const form = new FormData();
      form.append("scope", scope);
      form.append("text", textToSend);
      form.append("mode", effectiveMode);
      form.append("execution_engine", executionEngine);
      form.append("auto_run", "true");
      for (const pf of filesToSend) {
        form.append("files", pf.file, pf.file.name);
      }

      const res = await fetch(`/api/ceo/chat?scope=${encodeURIComponent(scope)}`, {
        method: "POST",
        body: form,
      }).then((r) => r.json());
      if (!res.ok) throw new Error(res.error);

      if (res.store?.messages) setMessages(res.store.messages);
      if (res.meta) setMeta(res.meta);
      filesToSend.forEach((pf) => {
        if (pf.previewUrl) URL.revokeObjectURL(pf.previewUrl);
      });

      const dr = res.ceo_message?.dispatch_result;
      if (dr) {
        onNotify(
          isDept
            ? `${departmentName || meta?.department_name || "Phòng"} đã nhận ${dr.request_id}, lưu tệp vào kho riêng & kích chạy ${dr.auto_execution_started} Agent.`
            : `CEO đã tiếp nhận ${dr.request_id}, lưu tệp vào IN/chu-tich & phân rã xuống ${dr.departments.length} phòng ban.`
        );
        await onDataChanged();
      } else {
        onNotify(isDept ? "Giám đốc phòng đã phản hồi." : "CEO đã phản hồi chỉ đạo của Chủ tịch.");
      }
    } catch (err: any) {
      // Khôi phục lại ô nhập nếu gửi thất bại
      setMessages((prev) => prev.filter((m) => m.id !== optimisticId));
      if (overrideText === undefined) setInput(textToSend);
      setPendingFiles(filesToSend);
      onNotify(err?.message || "Lỗi gửi tin nhắn", true);
    } finally {
      setSending(false);
    }
  };

  const handleClearChat = async () => {
    if (typeof window !== "undefined" && !window.confirm("Bắt đầu cuộc trò chuyện mới? (Các đầu việc và tệp đã lưu trong BUSINESS DATA vẫn được giữ nguyên).")) {
      return;
    }
    try {
      const res = await fetch(`/api/ceo/chat?scope=${encodeURIComponent(scope)}`, { method: "DELETE" }).then((r) => r.json());
      if (res.ok && res.store?.messages) {
        setMessages(res.store.messages);
        onNotify("Đã mở cuộc hội thoại mới.");
      }
    } catch {}
  };

  const openScopedExplorer = (targetExplorerPath: string) => {
    if (onOpenDataFolder) {
      onOpenDataFolder(targetExplorerPath);
    } else {
      onNavigatePath(`/du-lieu-doanh-nghiep?folder=${encodeURIComponent(targetExplorerPath)}`);
    }
  };

  const openPaseoLogs = async (agentId: string, title: string) => {
    setPaseoLogModal({ agentId, title, logs: "Đang tải log trực tiếp từ Paseo daemon...", loading: true });
    try {
      const r = await fetch(`/api/runtime?mode=paseo_logs&agent_id=${encodeURIComponent(agentId)}`, { cache: "no-store" }).then((x) => x.json());
      setPaseoLogModal({ agentId, title, logs: r.logs || r.error || "(Chưa có log)", loading: false });
    } catch (e: any) {
      setPaseoLogModal({ agentId, title, logs: e?.message || "Lỗi tải log Paseo", loading: false });
    }
  };

  const sendPaseoFollowUpPrompt = async () => {
    if (!paseoLogModal || !paseoFollowUp.trim()) return;
    try {
      const r = await fetch("/api/runtime", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "PASEO_SEND", agent_id: paseoLogModal.agentId, prompt: paseoFollowUp.trim() }),
      }).then((x) => x.json());
      if (!r.ok) throw new Error(r.error);
      onNotify("Đã gửi lệnh tiếp theo sang Paseo Agent.");
      setPaseoFollowUp("");
      await openPaseoLogs(paseoLogModal.agentId, paseoLogModal.title);
    } catch (e: any) {
      onNotify(e?.message || "Lỗi gửi lệnh Paseo", true);
    }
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
            <div style={{ fontWeight: 700, fontSize: "0.96rem", color: "#09090b", display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
              <span>
                {isDept
                  ? `Chat Đa Phương Thức Chủ Tịch / CEO ➔ ${departmentName || meta?.department_name || "Phòng ban"}`
                  : "Chat Chỉ Đạo Trực Tiếp Với CEO"}
              </span>
              <span className="pill pill-ok" style={{ fontSize: "0.7rem" }}>
                {meta?.ceo_name || (isDept ? "Giám đốc phòng" : "Tổng Giám Đốc (CEO AI)")}
                {!isDept ? ` · ${meta?.total_departments || 12} phòng` : ` · ${meta?.dept_agents_count ?? ""} Agent`}
              </span>
            </div>
            <div className="muted" style={{ fontSize: "0.76rem", marginTop: 2 }}>
              File/ảnh tải ở đây tự lưu vào <code>{meta?.data_in_chat_folder || (isDept ? "BUSINESS DATA/IN/<phong>/tu-khung-chat" : "BUSINESS DATA/IN/chu-tich/tu-khung-chat")}</code> · Trần Token AI:{" "}
              <b>{meta?.token_budget || 1800} tokens</b> (chống đọc thừa)
              {(meta?.allowed_sync_sources || []).length > 0 && (
                <>
                  {" "}· Sync: <code>{(meta.allowed_sync_sources as string[]).join(", ")}</code>
                </>
              )}
            </div>
          </div>
        </div>

        <div className="btn-row">
          <button
            type="button"
            className="btn btn-secondary btn-sm"
            onClick={() => openScopedExplorer(meta?.explorer_in_path || "IN/chu-tich")}
            title="Mở thư mục IN/OUT của phạm vi này trong Trình quản lý Windows Explorer"
          >
            <FolderOpen size={13} /> Kho dữ liệu {isDept ? "phòng" : "Chủ tịch"}
          </button>
          <button
            type="button"
            className={`btn btn-sm ${mode === "DISPATCH" ? "btn-active-blue" : "btn-secondary"}`}
            onClick={() => setMode("DISPATCH")}
          >
            {isDept ? "Giao phòng chạy ngay" : "CEO phân rã & giao phòng"}
          </button>
          <button
            type="button"
            className={`btn btn-sm ${mode === "CHAT_ONLY" ? "btn-active-blue" : "btn-secondary"}`}
            onClick={() => setMode("CHAT_ONLY")}
          >
            Trao đổi / Vi hành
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
      <div className="ceo-chat-thread" ref={threadRef} style={isDept ? { maxHeight: 300 } : undefined}>
        {messages.map((m) => {
          const isChairman = m.role === "chairman";
          const speakerDisplay = isChairman
            ? "Chủ tịch Tony Phạm"
            : m.speaker_label || meta?.speaker_label || meta?.ceo_name || (isDept ? `Giám đốc ${departmentName || "Phòng"}` : "CEO");
          return (
            <div key={m.id} className={`ceo-msg-row ${isChairman ? "is-chairman" : "is-ceo"}`}>
              {!isChairman && (
                <div className="ceo-msg-icon">
                  <Bot size={15} />
                </div>
              )}

              <div className={`ceo-msg-bubble ${isChairman ? "is-chairman" : "is-ceo"}`}>
                <div className="ceo-msg-meta">
                  <b>{speakerDisplay}</b>
                  <span>{m.created_at}</span>
                  {!isChairman && m.ceo_brain_used && (
                    <span className="pill" style={{ fontSize: "0.68rem", padding: "0 6px" }}>
                      <Cpu size={10} style={{ marginRight: 3 }} />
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
                          title={`Xem phóng to ${att.filename} (${att.relative_path})`}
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

                <div className="ceo-msg-text">
                  {renderFormattedText(m.content, (url, name) => setLightboxImg({ url, name }))}
                </div>

                {/* LIVE DECOMPOSITION RESULT CARD */}
                {m.dispatch_result && (
                  <div className="ceo-dispatch-card">
                    <div className="row-head" style={{ alignItems: "center", marginBottom: 8 }}>
                      <div style={{ display: "flex", alignItems: "center", gap: 6, flexWrap: "wrap" }}>
                        <CheckCircle2 size={15} color="#15803d" />
                        <b style={{ color: "#135638" }}>
                          Đã tạo {m.dispatch_result.request_id} &amp; giao {m.dispatch_result.departments.length} đầu việc phòng ban
                        </b>
                        <span className="pill pill-ok">Kích chạy {m.dispatch_result.auto_execution_started} Agent</span>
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

                {/* LIVE PASEO FULL-TOOL AGENT CARD */}
                {m.paseo_launch && (
                  <div className="ceo-dispatch-card" style={{ marginTop: 8, borderColor: "#2563eb", background: "#eff6ff" }}>
                    <div className="row-head" style={{ alignItems: "center" }}>
                      <div style={{ display: "flex", alignItems: "center", gap: 6, flexWrap: "wrap" }}>
                        <Zap size={14} color="#2563eb" />
                        <b style={{ color: "#1e40af" }}>
                          Paseo Full-Tool Agent: <code>{m.paseo_launch.paseo_agent_id.slice(0, 8)}</code>
                        </b>
                        <span className="pill pill-blue">{m.paseo_launch.provider}</span>
                        <span className="muted" style={{ fontSize: "0.74rem" }}>
                          Chrome DevTools · Playwright · LDPlayer/ADB · MCP
                        </span>
                      </div>
                      <div className="btn-row">
                        <button
                          type="button"
                          className="btn btn-primary btn-sm"
                          onClick={() => openPaseoLogs(m.paseo_launch!.paseo_agent_id, m.paseo_launch!.title)}
                        >
                          <Terminal size={12} /> Xem Log &amp; Điều khiển Paseo
                        </button>
                      </div>
                    </div>
                  </div>
                )}

                {!isChairman && m.mode === "CHAT_ONLY" && !m.dispatch_result && !m.id.includes("WELCOME") && (
                  <div className="btn-row" style={{ marginTop: 8 }}>
                    <button
                      type="button"
                      className="btn btn-primary btn-sm"
                      disabled={sending}
                      onClick={() => submitMessage(`Triển khai ngay phương án vừa đề xuất: ${m.content.slice(0, 260)}`, "DISPATCH")}
                    >
                      <Send size={12} /> Chốt &amp; Giao chạy ngay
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
                <b>{meta?.speaker_label || (isDept ? "Giám đốc phòng" : "CEO")}</b> đang kiểm tra số liệu vận hành thực tế &amp; trả lời Chủ tịch...
              </span>
            </div>
          </div>
        )}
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

      {/* GEMINI / CHATGPT COMPOSER BAR WITH INTERNAL '+' POPOVER MENU */}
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

        <textarea
          className="ceo-composer-input"
          rows={2}
          disabled={sending}
          value={input}
          onPaste={handlePaste}
          onChange={(e) => setInput(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
              e.preventDefault();
              submitMessage();
            }
          }}
          placeholder={
            isDept
              ? `Nhắn chỉ đạo trực tiếp cho ${departmentName || "phòng"} (bấm + để thêm ảnh/file/Paseo hoặc dán Ctrl+V)...`
              : mode === "DISPATCH"
              ? "Nhắn chỉ đạo cho CEO (bấm + để chọn ảnh, file, Paseo Full-Tool hoặc dán ảnh Ctrl+V)..."
              : "Hỏi đáp chiến lược với Tổng Giám Đốc (CEO AI)... Nhấn Enter để gửi"
          }
        />

        <div className="ceo-composer-footer">
          <div className="ceo-composer-left" ref={plusMenuRef}>
            <button
              type="button"
              className={`ceo-plus-btn ${plusMenuOpen ? "is-open" : ""}`}
              disabled={sending}
              aria-label="Mở tùy chọn gửi ảnh, file và công cụ"
              aria-expanded={plusMenuOpen}
              onClick={() => setPlusMenuOpen((prev) => !prev)}
              title="Thêm ảnh, đính kèm file, bật Paseo Full-Tool..."
            >
              <Plus size={18} />
            </button>

            {plusMenuOpen && (
              <div className="ceo-plus-menu" role="menu">
                <button
                  type="button"
                  className="ceo-plus-item"
                  role="menuitem"
                  onClick={() => {
                    setPlusMenuOpen(false);
                    imgInputRef.current?.click();
                  }}
                >
                  <span className="ceo-plus-item-icon">
                    <ImageIcon size={15} color="#2563eb" />
                  </span>
                  <span>
                    <div className="ceo-plus-item-title">Thêm hình ảnh</div>
                    <div className="ceo-plus-item-sub">Ảnh mẫu, ảnh Ads, màn hình (hoặc Ctrl+V)</div>
                  </span>
                </button>

                <button
                  type="button"
                  className="ceo-plus-item"
                  role="menuitem"
                  onClick={() => {
                    setPlusMenuOpen(false);
                    fileInputRef.current?.click();
                  }}
                >
                  <span className="ceo-plus-item-icon">
                    <Paperclip size={15} color="#0f766e" />
                  </span>
                  <span>
                    <div className="ceo-plus-item-title">Đính kèm file tài liệu</div>
                    <div className="ceo-plus-item-sub">Excel, Word, PDF, CSV, JSON, Markdown</div>
                  </span>
                </button>

                <button
                  type="button"
                  className="ceo-plus-item"
                  role="menuitem"
                  onClick={() => {
                    setExecutionEngine((prev) => (prev === "PASEO_FULL_TOOL" ? "AUTO" : "PASEO_FULL_TOOL"));
                    setPlusMenuOpen(false);
                  }}
                >
                  <span className="ceo-plus-item-icon">
                    <Zap size={15} color={executionEngine === "PASEO_FULL_TOOL" ? "#2563eb" : "#d97706"} />
                  </span>
                  <span>
                    <div className="ceo-plus-item-title">
                      Chế độ Paseo Full-Tool
                      <span
                        className={`pill ${executionEngine === "PASEO_FULL_TOOL" ? "pill-ok" : ""}`}
                        style={{ fontSize: "0.65rem", padding: "0 6px" }}
                      >
                        {executionEngine === "PASEO_FULL_TOOL" ? "ĐANG BẬT" : "AUTO"}
                      </span>
                    </div>
                    <div className="ceo-plus-item-sub">Tự mở Chrome DevTools, Playwright, LDPlayer</div>
                  </span>
                </button>

                <button
                  type="button"
                  className="ceo-plus-item"
                  role="menuitem"
                  onClick={() => {
                    setPlusMenuOpen(false);
                    openScopedExplorer(meta?.explorer_in_path || "IN/chu-tich");
                  }}
                >
                  <span className="ceo-plus-item-icon">
                    <FolderOpen size={15} color="#135638" />
                  </span>
                  <span>
                    <div className="ceo-plus-item-title">Mở Kho dữ liệu (Windows Explorer)</div>
                    <div className="ceo-plus-item-sub">
                      {meta?.data_in_chat_folder || "BUSINESS DATA/IN"}
                    </div>
                  </span>
                </button>
              </div>
            )}

            {executionEngine === "PASEO_FULL_TOOL" && (
              <button
                type="button"
                className="ceo-active-chip"
                onClick={() => setExecutionEngine("AUTO")}
                title="Bấm để quay về chế độ Auto"
              >
                <Zap size={12} /> Paseo Full-Tool <X size={11} />
              </button>
            )}

            <span className="muted" style={{ fontSize: "0.73rem" }}>
              Bấm <b>+</b> chọn ảnh/file/Paseo · dán ảnh <code>Ctrl+V</code>
            </span>
          </div>

          <button
            type="button"
            className="btn btn-primary ceo-send-btn"
            disabled={sending || (!input.trim() && pendingFiles.length === 0)}
            onClick={() => submitMessage()}
          >
            <Send size={14} /> {mode === "DISPATCH" ? (isDept ? "Giao phòng chạy" : "Đẩy CEO phân rã") : "Gửi"}
          </button>
        </div>
      </div>

      {/* LIGHTBOX FOR ATTACHED IMAGE PREVIEW */}
      {lightboxImg && (
        <div className="modal-backdrop" onClick={() => setLightboxImg(null)}>
          <div className="modal-sheet" style={{ width: "min(1220px, calc(100vw - 32px))" }} onClick={(e) => e.stopPropagation()}>
            <div className="modal-header">
              <h2 style={{ margin: 0 }}>{lightboxImg.name}</h2>
              <button className="btn btn-ghost btn-sm" onClick={() => setLightboxImg(null)}><X size={16} /></button>
            </div>
            <div className="modal-body" style={{ textAlign: "center" }}>
              <img src={lightboxImg.url} alt={lightboxImg.name} style={{ maxWidth: "100%", maxHeight: "80vh", borderRadius: 10 }} />
            </div>
          </div>
        </div>
      )}

      {/* LIVE PASEO AGENT LOG & FOLLOW-UP MODAL */}
      {paseoLogModal && (
        <div className="modal-backdrop" onClick={() => setPaseoLogModal(null)}>
          <div className="modal-sheet" style={{ width: "min(820px, calc(100vw - 24px))" }} onClick={(e) => e.stopPropagation()}>
            <div className="modal-header">
              <div>
                <h2 style={{ margin: 0 }}>Paseo Full-Tool Agent ({paseoLogModal.agentId.slice(0, 8)})</h2>
                <div className="muted" style={{ fontSize: "0.78rem" }}>{paseoLogModal.title}</div>
              </div>
              <div className="btn-row">
                <button
                  className="btn btn-secondary btn-sm"
                  onClick={() => openPaseoLogs(paseoLogModal.agentId, paseoLogModal.title)}
                >
                  Làm mới Log
                </button>
                <button className="btn btn-ghost btn-sm" onClick={() => setPaseoLogModal(null)}>
                  <X size={16} />
                </button>
              </div>
            </div>
            <div className="modal-body" style={{ display: "grid", gap: 10 }}>
              <pre
                style={{
                  background: "#0f172a",
                  color: "#e2e8f0",
                  padding: 12,
                  borderRadius: 10,
                  fontSize: "0.76rem",
                  maxHeight: 360,
                  overflow: "auto",
                  whiteSpace: "pre-wrap",
                  margin: 0,
                }}
              >
                {paseoLogModal.logs}
              </pre>
              <div style={{ display: "flex", gap: 8 }}>
                <input
                  style={{ flex: 1 }}
                  value={paseoFollowUp}
                  onChange={(e) => setPaseoFollowUp(e.target.value)}
                  placeholder="Gửi thêm lệnh tiếp theo cho Paseo Agent này..."
                  onKeyDown={(e) => {
                    if (e.key === "Enter") sendPaseoFollowUpPrompt();
                  }}
                />
                <button className="btn btn-primary btn-sm" onClick={sendPaseoFollowUpPrompt}>
                  <Send size={13} /> Gửi tiếp
                </button>
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
