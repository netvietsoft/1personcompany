"use client";

import React, { useCallback, useEffect, useRef, useState } from "react";
import {
  ArrowUpRight,
  Bot,
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  Cpu,
  Download,
  ExternalLink,
  FileSpreadsheet,
  FileText,
  FolderOpen,
  Image as ImageIcon,
  KeyRound,
  Paperclip,
  Plus,
  RefreshCw,
  RotateCcw,
  Search,
  Send,
  Shield,
  Sparkles,
  Square,
  X,
  Zap,
  ZoomIn,
  ZoomOut,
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

interface InlineMdCallbacks {
  onOpenReport?: (relPath: string, title?: string) => void;
  onOpenFolder?: (explorerPath: string) => void;
  onNavigate?: (href: string) => void;
}

function fmtBytes(n: number): string {
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  return `${(n / (1024 * 1024)).toFixed(2)} MB`;
}

interface InlineMdOptions {
  calmBold?: boolean;
  isSummaryRow?: boolean;
}

function stripAllMdMarkers(text: string): string {
  let s = String(text || "");
  for (let pass = 0; pass < 4; pass++) {
    const next = s
      .replace(/\[([^\]]+)\]\(([^)]+)\)/g, "$1")
      .replace(/\*\*\*([\s\S]+?)\*\*\*/g, "$1")
      .replace(/\*\*([\s\S]+?)\*\*/g, "$1")
      .replace(/`([^`]+)`/g, "$1")
      .replace(/\*([^*\n]+?)\*/g, "$1")
      .replace(/__([^_\n]+?)__/g, "$1");
    if (next === s) break;
    s = next;
  }
  return s.replace(/[*`]/g, "").replace(/""+/g, "").trim();
}

function cleanPlainChunk(text: string): string {
  return String(text || "")
    // Strip stray unmatched markdown syntax chars (*, `) and empty double quotes ""
    .replace(/\*{1,3}/g, "")
    .replace(/`/g, "")
    .replace(/""+/g, "")
    .replace(/[“”]{2,}/g, "");
}

function isSummaryTableRow(firstCellRaw: string, isLastRow: boolean): boolean {
  const plain = stripAllMdMarkers(firstCellRaw).toLowerCase();
  if (/^(=|tổng cộng\b|tổng team\b|tổng kết\b|lợi nhuận ròng\b|lãi ròng\b|lãi gộp\b)/i.test(plain)) {
    return true;
  }
  return isLastRow && /^(tổng\b|cộng\b|lợi nhuận\b)/i.test(plain);
}

function renderInlineMd(
  text: string,
  cb?: InlineMdCallbacks,
  opts?: InlineMdOptions,
  depth = 0
): React.ReactNode {
  if (!text) return null;
  if (depth > 5) return cleanPlainChunk(text);

  // Tokenize links, backticks, ***bold-italic***, **bold**, and *italic* (allowing nested `code` inside bold/italic!)
  const tokenRe =
    /(\[[^\]]+\]\([^)]+\)|`[^`]+`|\*\*\*(?:[^*]|\*(?!\*\*))+\*\*\*|\*\*(?:[^*]|\*(?!\*))+\*\*|\*(?!\s)(?:[^*\n])+?(?<!\s)\*)/g;
  const parts = String(text).split(tokenRe);

  return parts.map((part, i) => {
    if (!part) return null;

    // 1. Markdown link: [Label](url)
    const linkMatch = part.match(/^\[([^\]]+)\]\(([^)]+)\)$/);
    if (linkMatch) {
      const label = stripAllMdMarkers(linkMatch[1]);
      const href = linkMatch[2].trim();
      if (href.startsWith("/api/deliverables?path=")) {
        const relPath = decodeURIComponent(href.slice("/api/deliverables?path=".length).split("&")[0]);
        return (
          <button
            key={i}
            type="button"
            className="chat-web-action-btn"
            onClick={() => cb?.onOpenReport?.(relPath, label.replace(/^[^\p{L}\p{N}]+/u, "").trim())}
          >
            <FileText size={13} /> {label.replace(/^📄\s*/, "")}
          </button>
        );
      }
      if (href.startsWith("/du-lieu-doanh-nghiep?folder=")) {
        const folderPath = decodeURIComponent(href.slice("/du-lieu-doanh-nghiep?folder=".length).split("&")[0]);
        return (
          <button
            key={i}
            type="button"
            className="chat-web-action-btn is-gallery"
            onClick={() => cb?.onOpenFolder?.(folderPath)}
          >
            <ImageIcon size={13} /> {label.replace(/^🖼️\s*/, "")}
          </button>
        );
      }
      if (href.startsWith("/")) {
        return (
          <button
            key={i}
            type="button"
            className="chat-web-action-btn"
            onClick={() => cb?.onNavigate?.(href)}
          >
            <ArrowUpRight size={13} /> {label}
          </button>
        );
      }
      return (
        <a key={i} href={href} target="_blank" rel="noreferrer" className="chat-web-action-btn">
          <ExternalLink size={12} /> {label}
        </a>
      );
    }

    // 2. Backticks: keep clickable Web buttons for BUSINESS DATA paths; render metrics/labels cleanly without noisy boxes
    if (part.startsWith("`") && part.endsWith("`") && part.length >= 2) {
      const inner = part.slice(1, -1).trim();
      if (/^BUSINESS DATA\/OUT\/.+\.(md|txt|json|html|csv|docx|xlsx|pdf)$/i.test(inner)) {
        return (
          <button
            key={i}
            type="button"
            className="chat-web-action-btn"
            onClick={() => cb?.onOpenReport?.(inner, "Xem & Duyệt Hồ sơ Báo cáo")}
          >
            <FileText size={13} /> Xem &amp; Duyệt Hồ sơ
          </button>
        );
      }
      if (/^BUSINESS DATA\/(OUT|IN)\/[^`]+\/?$/i.test(inner)) {
        const expPath = inner.replace(/^BUSINESS DATA\//i, "").replace(/\/+$/, "");
        const isDesigns = /designs?$/i.test(expPath);
        return (
          <button
            key={i}
            type="button"
            className="chat-web-action-btn is-gallery"
            onClick={() => cb?.onOpenFolder?.(expPath)}
          >
            {isDesigns ? <ImageIcon size={13} /> : <FolderOpen size={13} />}{" "}
            {isDesigns ? "Mở Thư viện Ảnh Mẫu" : "Mở Kho Dữ liệu Web"}
          </button>
        );
      }
      return (
        <span key={i} style={{ fontVariantNumeric: "tabular-nums" }}>
          {cleanPlainChunk(inner)}
        </span>
      );
    }

    // 3. Bold+Italic ***...*** or Bold **...** (recursively parses inner backticks/italic, prevents random bold spam!)
    if (
      (part.startsWith("***") && part.endsWith("***") && part.length > 6) ||
      (part.startsWith("**") && part.endsWith("**") && part.length > 4)
    ) {
      const inner = part.startsWith("***") ? part.slice(3, -3) : part.slice(2, -2);
      const renderedInner = renderInlineMd(inner, cb, opts, depth + 1);
      if (opts?.calmBold) {
        return (
          <span key={i} style={{ fontWeight: opts.isSummaryRow ? 600 : "inherit" }}>
            {renderedInner}
          </span>
        );
      }
      return (
        <strong key={i} style={{ fontWeight: 600, color: "#0f172a" }}>
          {renderedInner}
        </strong>
      );
    }

    // 4. Italic *...* -> clean calm muted note (no leaked `*`, no jagged italic clutter)
    if (part.startsWith("*") && part.endsWith("*") && part.length > 2) {
      const inner = part.slice(1, -1);
      return (
        <span key={i} style={{ color: "#64748b", fontSize: "0.9em", fontWeight: 400 }}>
          {renderInlineMd(inner, cb, { calmBold: true }, depth + 1)}
        </span>
      );
    }

    return <React.Fragment key={i}>{cleanPlainChunk(part)}</React.Fragment>;
  });
}

function renderLabeledLine(text: string, cb?: InlineMdCallbacks): React.ReactNode {
  // Highlight ONLY the concise lead label before `:` (if present in the first 85 visible chars), keep the rest calm & scannable!
  const colonIdx = text.indexOf(":");
  if (colonIdx > 0 && colonIdx <= 120) {
    const rawHead = text.slice(0, colonIdx + 1);
    const afterColon = text.slice(colonIdx + 1).replace(/^(?:\*{1,3}|`+)/, "");
    const plainHead = stripAllMdMarkers(rawHead);
    // Avoid splitting URLs like https:// or time ratios like 10:30
    const isUrlOrTime = /https?:$/i.test(plainHead) || /\d:$/.test(plainHead);
    if (!isUrlOrTime && plainHead.length >= 2 && plainHead.length <= 90) {
      if (afterColon.trim().length === 0) {
        return <span style={{ fontWeight: 600, color: "#0f172a" }}>{plainHead}</span>;
      }
      return (
        <>
          <span style={{ fontWeight: 600, color: "#0f172a" }}>{plainHead}</span>{" "}
          <span>{renderInlineMd(afterColon.trimStart(), cb, { calmBold: true })}</span>
        </>
      );
    }
  }
  return renderInlineMd(text, cb, { calmBold: true });
}

function isMdTableSep(line: string): boolean {
  const t = line.trim();
  return /^\|?(\s*:?-+:?\s*\|)+\s*:?-+:?\s*\|?$/.test(t);
}

function parseMdAlignments(sepLine: string): Array<"left" | "right" | "center"> {
  return splitMdRow(sepLine).map((cell) => {
    const c = cell.trim();
    const left = c.startsWith(":");
    const right = c.endsWith(":");
    if (left && right) return "center";
    if (right) return "right";
    return "left";
  });
}

function splitMdRow(line: string): string[] {
  return line
    .trim()
    .replace(/^\|/, "")
    .replace(/\|$/, "")
    .split("|")
    .map((c) => c.trim());
}

function renderFormattedText(
  text: string,
  onOpenImage?: (url: string, name: string) => void,
  inlineCb?: InlineMdCallbacks
) {
  const lines = (text || "").split(/\r?\n/);
  const nodes: React.ReactNode[] = [];
  let i = 0;

  while (i < lines.length) {
    const raw = lines[i];
    const trimmed = raw.trim();

    if (!trimmed) {
      nodes.push(<div key={`sp-${i}`} style={{ height: 6 }} />);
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

    // Markdown table (clean executive typography: horizontal hairlines, tabular right-aligned numbers, calm weight, summary highlight)
    if (trimmed.includes("|") && i + 1 < lines.length && isMdTableSep(lines[i + 1])) {
      const headers = splitMdRow(trimmed);
      const alignments = parseMdAlignments(lines[i + 1]);
      i += 2;
      const rows: string[][] = [];
      while (i < lines.length && lines[i].trim().includes("|") && !lines[i].trim().startsWith("#")) {
        rows.push(splitMdRow(lines[i]));
        i++;
      }
      nodes.push(
        <div
          key={`tbl-${i}`}
          style={{
            overflowX: "auto",
            margin: "10px 0 14px",
            border: "1px solid #e5e7eb",
            borderRadius: 10,
            background: "#ffffff",
          }}
        >
          <table
            className="ceo-report-table"
            style={{
              width: "100%",
              borderCollapse: "collapse",
              fontSize: "0.89rem",
              lineHeight: 1.5,
              fontVariantNumeric: "tabular-nums",
            }}
          >
            <thead>
              <tr>
                {headers.map((h, hi) => (
                  <th
                    key={hi}
                    style={{
                      textAlign: alignments[hi] || "left",
                      padding: "9px 12px",
                      background: "#f8fafc",
                      borderBottom: "1px solid #e2e8f0",
                      fontWeight: 600,
                      fontSize: "0.81rem",
                      color: "#475569",
                      whiteSpace: "nowrap",
                    }}
                  >
                    {renderInlineMd(h, inlineCb, { calmBold: true })}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {rows.map((row, ri) => {
                const isLast = ri === rows.length - 1;
                const isSummary = isSummaryTableRow(row[0] || "", isLast);
                return (
                  <tr
                    key={ri}
                    style={{
                      background: isSummary ? "#f8fafc" : "transparent",
                      borderTop: isSummary ? "1px solid #cbd5e1" : undefined,
                      borderBottom: isLast ? "none" : "1px solid #f1f5f9",
                    }}
                  >
                    {headers.map((_, ci) => (
                      <td
                        key={ci}
                        style={{
                          textAlign: alignments[ci] || "left",
                          padding: "8px 12px",
                          color: isSummary ? "#0f172a" : ci === 0 ? "#18181b" : "#27272a",
                          fontWeight: isSummary ? 600 : ci === 0 ? 500 : 400,
                          verticalAlign: "top",
                        }}
                      >
                        {renderInlineMd(row[ci] || "", inlineCb, { calmBold: true, isSummaryRow: isSummary })}
                      </td>
                    ))}
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      );
      continue;
    }

    // Headings (# to ####)
    const hMatch = trimmed.match(/^(#{1,4})\s+(.+)$/);
    if (hMatch) {
      const level = hMatch[1].length;
      nodes.push(
        <div
          key={`h-${i}`}
          style={{
            fontWeight: 600,
            fontSize: level <= 2 ? "1.02rem" : level === 3 ? "0.95rem" : "0.9rem",
            color: level >= 4 ? "#334155" : "#0f172a",
            letterSpacing: level <= 3 ? "-0.01em" : "0",
            marginTop: level <= 3 ? 14 : 10,
            marginBottom: 5,
          }}
        >
          {renderInlineMd(hMatch[2], inlineCb, { calmBold: true })}
        </div>
      );
      i++;
      continue;
    }

    // Horizontal rule
    if (/^[-*_]{3,}$/.test(trimmed)) {
      nodes.push(<hr key={`hr-${i}`} style={{ border: "none", borderTop: "1px solid #eceef2", margin: "12px 0" }} />);
      i++;
      continue;
    }

    // Indented sub-bullet item (  - ...)
    const subBulletMatch = raw.match(/^\s{2,}[-•*]\s+(.+)$/);
    if (subBulletMatch) {
      nodes.push(
        <div key={`sb-${i}`} style={{ display: "flex", gap: 8, paddingLeft: 20, margin: "3px 0", color: "#27272a" }}>
          <span style={{ color: "#94a3b8", flexShrink: 0 }}>–</span>
          <span style={{ flex: 1 }}>{renderLabeledLine(subBulletMatch[1], inlineCb)}</span>
        </div>
      );
      i++;
      continue;
    }

    // Top-level bullet item (- ..., • ..., * ...)
    const bMatch = trimmed.match(/^[-•*]\s+(.+)$/);
    if (bMatch) {
      nodes.push(
        <div key={`b-${i}`} style={{ display: "flex", gap: 8, paddingLeft: 4, margin: "4px 0", color: "#18181b" }}>
          <span style={{ color: "#64748b", flexShrink: 0 }}>•</span>
          <span style={{ flex: 1 }}>{renderLabeledLine(bMatch[1], inlineCb)}</span>
        </div>
      );
      i++;
      continue;
    }

    // Numbered list item (1. ..., 2. ...)
    const numMatch = trimmed.match(/^(\d+)\.\s+(.+)$/);
    if (numMatch) {
      nodes.push(
        <div key={`ol-${i}`} style={{ display: "flex", gap: 8, paddingLeft: 2, margin: "5px 0", color: "#18181b" }}>
          <span style={{ color: "#475569", fontWeight: 600, minWidth: 18, fontVariantNumeric: "tabular-nums" }}>
            {numMatch[1]}.
          </span>
          <span style={{ flex: 1 }}>{renderLabeledLine(numMatch[2], inlineCb)}</span>
        </div>
      );
      i++;
      continue;
    }

    // Footnote / note line wrapped in *...* (handles both `*(note).*` and `*(note)*.`)
    if (/^\*(?!\*).+\*(?<!\*)\.?$/.test(trimmed)) {
      const innerNote = trimmed.replace(/^\*/, "").replace(/\*(\.?)$/, "$1");
      nodes.push(
        <div
          key={`note-${i}`}
          style={{
            margin: "6px 0",
            padding: "6px 10px",
            borderLeft: "2px solid #cbd5e1",
            color: "#64748b",
            fontSize: "0.87rem",
            lineHeight: 1.55,
          }}
        >
          {renderInlineMd(innerNote, inlineCb, { calmBold: true })}
        </div>
      );
      i++;
      continue;
    }

    // Regular paragraph (cleanly emphasize only speaker prefix like `CEO-Hoàng Anh:` if present)
    const speakerMatch = trimmed.match(/^\*\*([^*:]{2,45}:)\*\*\s*(.+)$/);
    if (speakerMatch) {
      nodes.push(
        <div key={`p-${i}`} style={{ margin: "3px 0", color: "#18181b" }}>
          <span style={{ fontWeight: 600, color: "#0f172a" }}>{cleanPlainChunk(speakerMatch[1])}</span>{" "}
          <span>{renderInlineMd(speakerMatch[2], inlineCb, { calmBold: true })}</span>
        </div>
      );
      i++;
      continue;
    }

    nodes.push(
      <div key={`p-${i}`} style={{ margin: "3px 0", color: "#18181b" }}>
        {renderInlineMd(raw, inlineCb, { calmBold: true })}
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
  const [lightboxImg, setLightboxImg] = useState<{
    url: string;
    name: string;
    gallery?: Array<{ url: string; name: string }>;
    index?: number;
  } | null>(null);
  const [lightboxZoom, setLightboxZoom] = useState(1);
  const [chatReportPreview, setChatReportPreview] = useState<any>(null);
  const [plusMenuOpen, setPlusMenuOpen] = useState(false);

  // Live CLI-discovered Model + Effort + Permission switcher (matching Screenshot 2)
  const [modelPickerOpen, setModelPickerOpen] = useState(false);
  const [permPickerOpen, setPermPickerOpen] = useState(false);
  const [modelSearch, setModelSearch] = useState("");
  const [refreshingModels, setRefreshingModels] = useState(false);
  const [providerCatalog, setProviderCatalog] = useState<
    Array<{
      id: string;
      name: string;
      status_ok?: boolean;
      status_label?: string;
      models: Array<{ id: string; label?: string; tier?: string; effort?: string; effort_levels?: string[] }>;
    }>
  >([]);
  const [activeProvider, setActiveProvider] = useState("antigravity");
  const [activeModel, setActiveModel] = useState("gemini-4-neon-xhigh");
  const [reasoningEffort, setReasoningEffort] = useState<"low" | "medium" | "high" | "xhigh" | "max" | "ultra">("xhigh");
  const [permissionMode, setPermissionMode] = useState<"full-access" | "standard" | "read-only">("full-access");

  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const imgInputRef = useRef<HTMLInputElement | null>(null);
  const threadRef = useRef<HTMLDivElement | null>(null);
  const plusMenuRef = useRef<HTMLDivElement | null>(null);
  const modelPickerRef = useRef<HTMLDivElement | null>(null);
  const permPickerRef = useRef<HTMLDivElement | null>(null);
  const sendingRef = useRef(false);

  useEffect(() => {
    sendingRef.current = sending;
  }, [sending]);

  useEffect(() => {
    if (meta?.active_provider) setActiveProvider(meta.active_provider);
    if (meta?.active_model) setActiveModel(meta.active_model);
    if (meta?.reasoning_effort) setReasoningEffort(meta.reasoning_effort);
    if (meta?.permission_mode) setPermissionMode(meta.permission_mode);
  }, [meta?.active_provider, meta?.active_model, meta?.reasoning_effort, meta?.permission_mode]);

  const loadLiveCliModels = useCallback(async (forceRefresh = false) => {
    if (forceRefresh) setRefreshingModels(true);
    try {
      const res = await fetch(`/api/providers/live-models${forceRefresh ? "?refresh=1" : ""}`, { cache: "no-store" }).then((r) => r.json());
      if (res.ok && Array.isArray(res.providers)) {
        setProviderCatalog(res.providers);
      }
    } catch {
      // ignore transient network errors
    } finally {
      if (forceRefresh) setRefreshingModels(false);
    }
  }, []);

  useEffect(() => {
    loadLiveCliModels(false);
  }, [loadLiveCliModels]);

  useEffect(() => {
    if (!plusMenuOpen && !modelPickerOpen && !permPickerOpen) return;
    const onDown = (e: MouseEvent) => {
      const target = e.target as Node;
      if (plusMenuRef.current && !plusMenuRef.current.contains(target)) setPlusMenuOpen(false);
      if (modelPickerRef.current && !modelPickerRef.current.contains(target)) setModelPickerOpen(false);
      if (permPickerRef.current && !permPickerRef.current.contains(target)) setPermPickerOpen(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        setPlusMenuOpen(false);
        setModelPickerOpen(false);
        setPermPickerOpen(false);
      }
    };
    document.addEventListener("mousedown", onDown);
    window.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("mousedown", onDown);
      window.removeEventListener("keydown", onKey);
    };
  }, [plusMenuOpen, modelPickerOpen, permPickerOpen]);

  const saveModelAndPermPref = useCallback(
    async (patch: {
      ai_provider?: string;
      ai_model?: string;
      reasoning_effort?: "low" | "medium" | "high" | "xhigh" | "max" | "ultra";
      permission_mode?: "full-access" | "standard" | "read-only";
    }) => {
      if (patch.ai_provider) setActiveProvider(patch.ai_provider);
      if (patch.ai_model) setActiveModel(patch.ai_model);
      if (patch.reasoning_effort) setReasoningEffort(patch.reasoning_effort);
      if (patch.permission_mode) setPermissionMode(patch.permission_mode);
      try {
        const res = await fetch(`/api/ceo/chat?scope=${encodeURIComponent(scope)}`, {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ scope, ...patch }),
        }).then((r) => r.json());
        if (res.ok && res.meta) {
          setMeta(res.meta);
          onNotify(
            `Đã chuyển ${isDept ? departmentName || "Trưởng phòng" : "CEO"} sang ${res.pref.ai_provider}/${res.pref.ai_model} · ${res.pref.permission_mode}.`
          );
        }
      } catch {
        onNotify("Không lưu được cấu hình Model/Quyền.", true);
      }
    },
    [scope, isDept, departmentName, onNotify]
  );

  const openChatLightbox = useCallback(
    (url: string, name: string, gallery?: Array<{ url: string; name: string }>) => {
      setLightboxZoom(1);
      const list = gallery && gallery.length > 0 ? gallery : [{ url, name }];
      const idx = Math.max(0, list.findIndex((x) => x.url === url));
      setLightboxImg({ url, name, gallery: list, index: idx });
    },
    []
  );

  const stepChatLightbox = useCallback((delta: number) => {
    setLightboxImg((prev) => {
      if (!prev || !prev.gallery || prev.gallery.length <= 1) return prev;
      const nextIdx = ((prev.index ?? 0) + delta + prev.gallery.length) % prev.gallery.length;
      const nextItem = prev.gallery[nextIdx];
      setLightboxZoom(1);
      return { url: nextItem.url, name: nextItem.name, gallery: prev.gallery, index: nextIdx };
    });
  }, []);

  useEffect(() => {
    if (!lightboxImg) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "ArrowRight") stepChatLightbox(1);
      else if (e.key === "ArrowLeft") stepChatLightbox(-1);
      else if (e.key === "+" || e.key === "=") setLightboxZoom((z) => Math.min(3.5, Number((z + 0.35).toFixed(2))));
      else if (e.key === "-") setLightboxZoom((z) => Math.max(0.5, Number((z - 0.35).toFixed(2))));
      else if (e.key === "0") setLightboxZoom(1);
      else if (e.key === "Escape") setLightboxImg(null);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [lightboxImg, stepChatLightbox]);

  const loadChat = useCallback(async () => {
    try {
      const res = await fetch(`/api/ceo/chat?scope=${encodeURIComponent(scope)}`, { cache: "no-store" }).then((r) => r.json());
      if (res.ok) {
        setMessages((prev) => {
          if (sendingRef.current || prev.some((m) => m.id.startsWith("TEMP-"))) return prev;
          return res.store?.messages || [];
        });
        setMeta(res.meta || null);
      }
    } catch {}
  }, [scope]);

  // Initial load ONLY when scope changes (NEVER re-triggered when sending changes!)
  useEffect(() => {
    loadChat();
  }, [loadChat]);

  const activeRunningMsg = [...messages].reverse().find((m) => m.status === "RUNNING") || null;
  const [stopping, setStopping] = useState(false);

  // Silent live background sync: 2s fast-poll while an agent is running in the background, 5s when idle!
  // Keeps working seamlessly even when Chairman switches tabs or closes and reopens the browser!
  useEffect(() => {
    const intervalMs = activeRunningMsg ? 2000 : 5000;
    const timer = setInterval(() => {
      if (sendingRef.current) return;
      fetch(`/api/ceo/chat?scope=${encodeURIComponent(scope)}`, { cache: "no-store" })
        .then((r) => r.json())
        .then((res) => {
          if (!res.ok || !Array.isArray(res.store?.messages) || sendingRef.current) return;
          const incoming: CeoChatMessage[] = res.store.messages;
          setMessages((prev) => {
            if (prev.some((m) => m.id.startsWith("TEMP-"))) return prev;
            const prevLast = prev[prev.length - 1];
            const nextLast = incoming[incoming.length - 1];
            if (
              prev.length === incoming.length &&
              prevLast?.id === nextLast?.id &&
              prevLast?.status === nextLast?.status &&
              (prevLast?.content || "").length === (nextLast?.content || "").length
            ) {
              return prev;
            }
            if (prevLast?.status === "RUNNING" && nextLast?.status === "COMPLETED" && nextLast?.dispatch_result) {
              void onDataChanged();
            }
            return incoming;
          });
        })
        .catch(() => {});
    }, intervalMs);
    return () => clearInterval(timer);
  }, [scope, activeRunningMsg?.id, onDataChanged]);

  const handleStopChat = useCallback(
    async (jobId?: string) => {
      if (stopping) return;
      setStopping(true);
      try {
        const res = await fetch(`/api/ceo/chat?scope=${encodeURIComponent(scope)}`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            action: "STOP",
            scope,
            job_id: jobId || activeRunningMsg?.job_id || "",
          }),
        }).then((r) => r.json());
        if (res.ok && Array.isArray(res.store?.messages)) {
          setMessages(res.store.messages);
          onNotify("Đã dừng phiên trả lời ngay lập tức.");
        }
      } catch {
        onNotify("Không thể gửi lệnh dừng.", true);
      } finally {
        setStopping(false);
      }
    },
    [stopping, scope, activeRunningMsg?.job_id, onNotify]
  );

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
      form.append("ai_provider", activeProvider);
      form.append("ai_model", activeModel);
      form.append("reasoning_effort", reasoningEffort);
      form.append("permission_mode", permissionMode);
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
      if (res.ceo_message?.status === "RUNNING") {
        onNotify(
          `${isDept ? departmentName || "Giám đốc phòng" : "CEO"} đang xử lý dưới nền — Chủ tịch có thể sang tab khác, câu trả lời sẽ tự đẩy lên.`
        );
      } else if (dr) {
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

  const openChatReportPreview = useCallback((relativePath: string) => {
    if (!relativePath || typeof window === "undefined") return;
    window.open(
      `/api/deliverables/export?path=${encodeURIComponent(relativePath)}&format=docs&inline=1`,
      "_blank",
      "noopener,noreferrer"
    );
  }, []);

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
          <div style={{ fontWeight: 700, fontSize: "0.96rem", color: "#09090b" }}>
            {(() => {
              if (isDept) {
                return `Chat Với ${departmentName || meta?.department_name || "Phòng ban"}`;
              }
              const cleanCeoName = String(meta?.ceo_name || "")
                .replace(/^CEO\s*[-–—:]\s*/i, "")
                .trim();
              return cleanCeoName ? `Chat Với CEO ${cleanCeoName}` : "Chat Với CEO";
            })()}
          </div>
        </div>

        <div className="btn-row">
          <button
            type="button"
            className="btn btn-secondary btn-sm"
            onClick={() => openScopedExplorer(meta?.explorer_in_path || "IN/chu-tich")}
            title="Mở kho dữ liệu"
          >
            <FolderOpen size={13} /> Kho dữ liệu
          </button>
          <button
            type="button"
            className={`btn btn-sm ${mode === "DISPATCH" ? "btn-active-blue" : "btn-secondary"}`}
            onClick={() => setMode("DISPATCH")}
          >
            Giao phòng
          </button>
          <button
            type="button"
            className={`btn btn-sm ${mode === "CHAT_ONLY" ? "btn-active-blue" : "btn-secondary"}`}
            onClick={() => setMode("CHAT_ONLY")}
          >
            Trao đổi
          </button>
          <button
            type="button"
            className="btn btn-ghost btn-sm"
            onClick={handleClearChat}
            title="Chat mới"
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
                {(m.attachments || []).length > 0 && (() => {
                  const msgImgGallery = (m.attachments || [])
                    .filter((a) => a.is_image)
                    .map((a) => ({ url: a.preview_url, name: a.filename }));
                  return (
                    <div className="ceo-att-grid">
                      {m.attachments.map((att) =>
                        att.is_image ? (
                          <button
                            key={att.id}
                            type="button"
                            className="ceo-att-img-btn"
                            onClick={() => openChatLightbox(att.preview_url, att.filename, msgImgGallery)}
                            title={`Xem phóng to & chuyển ảnh ${att.filename}`}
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
                  );
                })()}

                {m.status === "RUNNING" ? (
                  <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 10, flexWrap: "wrap", padding: "4px 0" }}>
                    <div style={{ display: "flex", alignItems: "center", gap: 8, minWidth: 0 }}>
                      <span className="working-spinner" />
                      <div className="ceo-msg-text" style={{ margin: 0 }}>
                        {renderFormattedText(m.content, (url, name) => openChatLightbox(url, name))}
                      </div>
                    </div>
                    <button
                      type="button"
                      className="btn btn-danger btn-sm"
                      disabled={stopping}
                      onClick={() => handleStopChat(m.job_id)}
                      title="Dừng ngay phiên xử lý này"
                    >
                      <Square size={11} /> {stopping ? "Đang dừng..." : "Dừng / Hủy"}
                    </button>
                  </div>
                ) : (
                  <div className="ceo-msg-text">
                    {renderFormattedText(m.content, (url, name) => openChatLightbox(url, name), {
                      onOpenReport: (relPath) => openChatReportPreview(relPath),
                      onOpenFolder: (expPath) => openScopedExplorer(expPath),
                      onNavigate: (href) => onNavigatePath(href),
                    })}
                  </div>
                )}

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

                {/* SILENT BACKGROUND PASEO FULL-TOOL AGENT STATUS (NO BLOCKING POPUP) */}
                {m.paseo_launch && (
                  <div className="ceo-dispatch-card" style={{ marginTop: 8, borderColor: "#bfdbfe", background: "#f8fafc" }}>
                    <div className="row-head" style={{ alignItems: "center" }}>
                      <div style={{ display: "flex", alignItems: "center", gap: 6, flexWrap: "wrap" }}>
                        <Zap size={14} color="#2563eb" />
                        <b style={{ color: "#1e3a8a", fontSize: "0.84rem" }}>
                          Đang tự chạy ngầm bên dưới (Playwright · Chrome · MCP)
                        </b>
                        <span className="pill pill-blue">{m.paseo_launch.provider}</span>
                        <span className="muted" style={{ fontSize: "0.75rem" }}>
                          Kết quả &amp; ảnh sẽ tự trả thẳng về khung chat khi hoàn tất
                        </span>
                      </div>
                      <button
                        type="button"
                        className="btn btn-secondary btn-sm"
                        onClick={() => onNavigatePath("/da-model-mcp-skills?tab=vault")}
                      >
                        <KeyRound size={12} /> Kho Tài khoản &amp; Cookie AI
                      </button>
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
              ? `Nhập chỉ đạo ${departmentName || "phòng"}...`
              : "Nhập chỉ đạo CEO..."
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
                    onNavigatePath("/da-model-mcp-skills?tab=vault");
                  }}
                >
                  <span className="ceo-plus-item-icon">
                    <KeyRound size={15} color="#7c3aed" />
                  </span>
                  <span>
                    <div className="ceo-plus-item-title">Kho Tài khoản &amp; Phiên AI (Playwright)</div>
                    <div className="ceo-plus-item-sub">Lưu sẵn Cookie / User+Pass Facebook, Shopee, TikTok, Pancake</div>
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
                    <div className="ceo-plus-item-title">Mở Kho dữ liệu Web (Ảnh &amp; Hồ sơ)</div>
                    <div className="ceo-plus-item-sub">Xem, tải hoặc quản lý ảnh mẫu &amp; tệp báo cáo</div>
                  </span>
                </button>
              </div>
            )}

            {/* LIVE CLI-DISCOVERED MODEL + EFFORT SWITCHER (SEARCHABLE, MATCHING SCREENSHOT 2) */}
            <div ref={modelPickerRef} style={{ position: "relative" }}>
              {(() => {
                const activeProvObj = providerCatalog.find((p) => p.id === activeProvider);
                const activeModObj =
                  activeProvObj?.models?.find((m) => m.id === activeModel) ||
                  providerCatalog.flatMap((p) => p.models || []).find((m) => m.id === activeModel);
                const hasInlineEffortInLabel = Boolean(activeModObj?.label && /\((low|medium|high|xhigh|max|ultra)\)/i.test(activeModObj.label));
                const effortLabel =
                  reasoningEffort === "xhigh"
                    ? "XHigh"
                    : reasoningEffort.charAt(0).toUpperCase() + reasoningEffort.slice(1);
                const buttonDisplay = activeModObj?.label
                  ? hasInlineEffortInLabel
                    ? activeModObj.label
                    : `${activeModObj.label} (${effortLabel})`
                  : activeModel === "gemini-4-neon"
                  ? `Gemini 4 Neon (${effortLabel})`
                  : activeModel;
                const activeEffortLevels = Array.isArray(activeModObj?.effort_levels) && activeModObj.effort_levels.length > 0
                  ? activeModObj.effort_levels
                  : null;
                const q = modelSearch.trim().toLowerCase();
                const filteredProviders = providerCatalog
                  .filter((p) => (p.models || []).length > 0)
                  .map((p) => ({
                    ...p,
                    models: (p.models || []).filter((m) => {
                      if (!q) return true;
                      return (
                        m.id.toLowerCase().includes(q) ||
                        (m.label || "").toLowerCase().includes(q) ||
                        p.name.toLowerCase().includes(q) ||
                        p.id.toLowerCase().includes(q)
                      );
                    }),
                  }))
                  .filter((p) => p.models.length > 0);

                return (
                  <>
                    <button
                      type="button"
                      className="btn btn-ghost btn-sm"
                      style={{
                        display: "inline-flex",
                        alignItems: "center",
                        gap: 6,
                        color: "#334155",
                        fontWeight: 600,
                        fontSize: "0.82rem",
                        padding: "5px 9px",
                        borderRadius: 9,
                      }}
                      onClick={() => {
                        setModelPickerOpen((v) => !v);
                        setPermPickerOpen(false);
                        setPlusMenuOpen(false);
                      }}
                      title={`Đổi Model AI (quét từ CLI máy) cho ${isDept ? departmentName || "Trưởng phòng" : "CEO"}`}
                    >
                      <Cpu size={14} color="#475569" />
                      <span>{buttonDisplay}</span>
                      <ChevronDown size={13} />
                    </button>

                    {modelPickerOpen && (
                      <div
                        style={{
                          position: "absolute",
                          bottom: "calc(100% + 8px)",
                          left: 0,
                          width: "min(430px, calc(100vw - 28px))",
                          background: "#ffffff",
                          border: "1px solid #cbd5e1",
                          borderRadius: 14,
                          boxShadow: "0 16px 40px rgba(15,23,42,0.18)",
                          padding: 10,
                          zIndex: 50,
                          display: "grid",
                          gap: 8,
                        }}
                      >
                        {/* Search Bar + Live CLI Refresh */}
                        <div style={{ display: "flex", alignItems: "center", gap: 6, borderBottom: "1px solid #f1f5f9", paddingBottom: 8 }}>
                          <Search size={14} color="#64748b" style={{ flexShrink: 0, marginLeft: 4 }} />
                          <input
                            type="text"
                            value={modelSearch}
                            onChange={(e) => setModelSearch(e.target.value)}
                            placeholder="Search models and profiles..."
                            autoFocus
                            style={{
                              flex: 1,
                              minWidth: 0,
                              border: "none",
                              outline: "none",
                              fontSize: "0.84rem",
                              padding: "4px 2px",
                              background: "transparent",
                              color: "#09090b",
                            }}
                          />
                          <button
                            type="button"
                            className="btn btn-ghost btn-sm"
                            style={{ fontSize: "0.72rem", padding: "3px 7px", color: "#135638" }}
                            disabled={refreshingModels}
                            onClick={() => loadLiveCliModels(true)}
                            title="Quét lại danh sách model thật từ CLI trên máy"
                          >
                            <RefreshCw size={12} /> {refreshingModels ? "Đang quét..." : "Quét CLI"}
                          </button>
                        </div>

                        {/* Reasoning Effort selector when active model supports multi-effort (e.g. Codex GPT-6.2/6.1/6) */}
                        {activeEffortLevels && (
                          <div style={{ display: "flex", alignItems: "center", gap: 5, flexWrap: "wrap", padding: "0 4px 4px" }}>
                            <span className="muted" style={{ fontSize: "0.72rem" }}>Effort:</span>
                            {activeEffortLevels.map((eff) => (
                              <button
                                key={eff}
                                type="button"
                                className={`btn btn-sm ${reasoningEffort === eff ? "btn-primary" : "btn-secondary"}`}
                                style={{ fontSize: "0.71rem", padding: "2px 7px" }}
                                onClick={() => saveModelAndPermPref({ reasoning_effort: eff as any })}
                              >
                                {eff === "xhigh" ? "XHigh" : eff.charAt(0).toUpperCase() + eff.slice(1)}
                              </button>
                            ))}
                          </div>
                        )}

                        {/* Live CLI-Discovered Provider Groups */}
                        <div style={{ maxHeight: 330, overflowY: "auto", display: "grid", gap: 10, paddingRight: 2 }}>
                          {filteredProviders.length === 0 ? (
                            <div className="muted" style={{ fontSize: "0.8rem", padding: "10px 6px" }}>
                              Không tìm thấy model phù hợp &ldquo;{modelSearch}&rdquo;.
                            </div>
                          ) : (
                            filteredProviders.map((prov) => (
                              <div key={prov.id}>
                                <div
                                  style={{
                                    display: "flex",
                                    alignItems: "center",
                                    justifyContent: "space-between",
                                    padding: "2px 6px 5px",
                                    fontSize: "0.73rem",
                                    fontWeight: 700,
                                    color: "#64748b",
                                  }}
                                >
                                  <span>{prov.id === "antigravity" ? "Antigravity" : prov.id === "codex" ? "OpenAI Codex" : prov.name}</span>
                                  <span style={{ fontSize: "0.68rem", color: prov.status_ok ? "#135638" : "#94a3b8" }}>
                                    {prov.models.length} models
                                  </span>
                                </div>
                                <div style={{ display: "grid", gap: 2 }}>
                                  {prov.models.map((m) => {
                                    const selected =
                                      activeModel === m.id &&
                                      (activeProvider === prov.id ||
                                        (prov.id === "antigravity" && activeProvider === "google") ||
                                        (prov.id === "codex" && activeProvider === "openai"));
                                    return (
                                      <button
                                        key={`${prov.id}-${m.id}`}
                                        type="button"
                                        onClick={() => {
                                          saveModelAndPermPref({
                                            ai_provider: prov.id,
                                            ai_model: m.id,
                                            reasoning_effort: (m.effort as any) || reasoningEffort,
                                          });
                                          setModelPickerOpen(false);
                                          setModelSearch("");
                                        }}
                                        style={{
                                          display: "flex",
                                          alignItems: "center",
                                          justifyContent: "space-between",
                                          gap: 8,
                                          textAlign: "left",
                                          padding: "7px 9px",
                                          borderRadius: 9,
                                          border: "none",
                                          background: selected ? "#f1f5f9" : "#ffffff",
                                          color: "#09090b",
                                          cursor: "pointer",
                                        }}
                                      >
                                        <span style={{ display: "flex", alignItems: "baseline", gap: 8, minWidth: 0, overflow: "hidden" }}>
                                          <span style={{ fontWeight: selected ? 700 : 500, fontSize: "0.84rem", whiteSpace: "nowrap" }}>
                                            {m.label || m.id}
                                          </span>
                                          <span
                                            style={{
                                              fontSize: "0.74rem",
                                              color: "#94a3b8",
                                              overflow: "hidden",
                                              textOverflow: "ellipsis",
                                              whiteSpace: "nowrap",
                                            }}
                                          >
                                            {m.id}
                                          </span>
                                        </span>
                                        {selected && <Check size={14} color="#135638" style={{ flexShrink: 0 }} />}
                                      </button>
                                    );
                                  })}
                                </div>
                              </div>
                            ))
                          )}
                        </div>
                      </div>
                    )}
                  </>
                );
              })()}
            </div>

            {/* PASEO-STYLE INLINE PERMISSION MODE SWITCHER */}
            <div ref={permPickerRef} style={{ position: "relative" }}>
              <button
                type="button"
                className="btn btn-ghost btn-sm"
                style={{
                  display: "inline-flex",
                  alignItems: "center",
                  gap: 5,
                  color: "#334155",
                  fontWeight: 600,
                  fontSize: "0.82rem",
                  padding: "5px 9px",
                  borderRadius: 9,
                }}
                onClick={() => {
                  setPermPickerOpen((v) => !v);
                  setModelPickerOpen(false);
                  setPlusMenuOpen(false);
                }}
                title="Quyền thao tác trên máy chủ của AI Agent"
              >
                <Shield size={14} color={permissionMode === "full-access" ? "#135638" : "#475569"} />
                <span>
                  {permissionMode === "full-access"
                    ? "Full access"
                    : permissionMode === "standard"
                      ? "Standard"
                      : "Read-only"}
                </span>
                <ChevronDown size={13} />
              </button>

              {permPickerOpen && (
                <div
                  style={{
                    position: "absolute",
                    bottom: "calc(100% + 8px)",
                    left: 0,
                    width: 260,
                    background: "#ffffff",
                    border: "1px solid #cbd5e1",
                    borderRadius: 12,
                    boxShadow: "0 14px 36px rgba(15,23,42,0.16)",
                    padding: 8,
                    zIndex: 40,
                    display: "grid",
                    gap: 4,
                  }}
                >
                  {(
                    [
                      { id: "full-access", title: "Full access", desc: "Tự chạy lệnh, mở Chrome/Playwright & ghi file" },
                      { id: "standard", title: "Standard", desc: "Hỏi xác nhận trước thao tác ghi quan trọng" },
                      { id: "read-only", title: "Read-only", desc: "Chỉ đọc số liệu & báo cáo, không sửa dữ liệu" },
                    ] as const
                  ).map((pm) => (
                    <button
                      key={pm.id}
                      type="button"
                      onClick={() => {
                        saveModelAndPermPref({ permission_mode: pm.id });
                        setPermPickerOpen(false);
                      }}
                      style={{
                        textAlign: "left",
                        padding: "7px 9px",
                        borderRadius: 8,
                        border: permissionMode === pm.id ? "1px solid #135638" : "1px solid transparent",
                        background: permissionMode === pm.id ? "#f8fafc" : "#ffffff",
                        cursor: "pointer",
                      }}
                    >
                      <div style={{ fontSize: "0.8rem", fontWeight: 700, color: permissionMode === pm.id ? "#135638" : "#0f172a" }}>
                        {pm.title}
                      </div>
                      <div className="muted" style={{ fontSize: "0.72rem" }}>{pm.desc}</div>
                    </button>
                  ))}
                </div>
              )}
            </div>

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
          </div>

          <div style={{ display: "flex", alignItems: "center", gap: 6 }}>
            {activeRunningMsg && (
              <button
                type="button"
                className="btn btn-danger btn-sm"
                disabled={stopping}
                onClick={() => handleStopChat(activeRunningMsg.job_id)}
                title="Dừng ngay phiên trả lời đang chạy nền"
              >
                <Square size={12} /> {stopping ? "Đang dừng..." : "Dừng / Hủy"}
              </button>
            )}
            <button
              type="button"
              className="btn btn-primary ceo-send-btn"
              disabled={sending || (!input.trim() && pendingFiles.length === 0)}
              onClick={() => submitMessage()}
            >
              <Send size={14} /> {isDept ? (mode === "DISPATCH" ? "Giao phòng chạy" : "Chất vấn Giám đốc") : "Chất vấn CEO"}
            </button>
          </div>
        </div>
      </div>

      {/* LIGHTBOX FOR ATTACHED IMAGE PREVIEW (WITH PREV/NEXT + ZOOM CẬN CHẤT) */}
      {lightboxImg && (
        <div className="modal-backdrop" onClick={() => setLightboxImg(null)}>
          <div className="modal-sheet" style={{ width: "min(1240px, calc(100vw - 24px))" }} onClick={(e) => e.stopPropagation()}>
            <div className="modal-header">
              <div style={{ display: "flex", alignItems: "center", gap: 8, minWidth: 0 }}>
                <h2 style={{ margin: 0, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{lightboxImg.name}</h2>
                {lightboxImg.gallery && lightboxImg.gallery.length > 1 && (
                  <span className="pill" style={{ fontSize: "0.75rem" }}>
                    {(lightboxImg.index ?? 0) + 1} / {lightboxImg.gallery.length}
                  </span>
                )}
              </div>
              <div className="btn-row" style={{ flexWrap: "nowrap" }}>
                <button
                  type="button"
                  className="btn btn-secondary btn-sm"
                  onClick={() => setLightboxZoom((z) => Math.max(0.5, Number((z - 0.35).toFixed(2))))}
                >
                  <ZoomOut size={13} />
                </button>
                <button type="button" className="btn btn-secondary btn-sm" onClick={() => setLightboxZoom(1)}>
                  {Math.round(lightboxZoom * 100)}%
                </button>
                <button
                  type="button"
                  className="btn btn-secondary btn-sm"
                  onClick={() => setLightboxZoom((z) => Math.min(3.5, Number((z + 0.35).toFixed(2))))}
                >
                  <ZoomIn size={13} />
                </button>
                <button
                  type="button"
                  className="btn btn-secondary btn-sm"
                  onClick={() => setLightboxZoom((z) => (z >= 1.9 ? 1 : 2))}
                >
                  {lightboxZoom >= 1.9 ? <RotateCcw size={13} /> : "2x Cận chất"}
                </button>
                <button className="btn btn-ghost btn-sm" onClick={() => setLightboxImg(null)}><X size={16} /></button>
              </div>
            </div>
            <div className="modal-body" style={{ position: "relative" }}>
              {lightboxImg.gallery && lightboxImg.gallery.length > 1 && (
                <>
                  <button
                    type="button"
                    onClick={() => stepChatLightbox(-1)}
                    aria-label="Ảnh trước"
                    style={{
                      position: "absolute",
                      left: 16,
                      top: "50%",
                      transform: "translateY(-50%)",
                      zIndex: 4,
                      width: 40,
                      height: 40,
                      borderRadius: 999,
                      border: "1px solid #cbd5e1",
                      background: "rgba(255,255,255,0.94)",
                      display: "inline-flex",
                      alignItems: "center",
                      justifyContent: "center",
                      cursor: "pointer",
                    }}
                  >
                    <ChevronLeft size={20} />
                  </button>
                  <button
                    type="button"
                    onClick={() => stepChatLightbox(1)}
                    aria-label="Ảnh sau"
                    style={{
                      position: "absolute",
                      right: 16,
                      top: "50%",
                      transform: "translateY(-50%)",
                      zIndex: 4,
                      width: 40,
                      height: 40,
                      borderRadius: 999,
                      border: "1px solid #cbd5e1",
                      background: "rgba(255,255,255,0.94)",
                      display: "inline-flex",
                      alignItems: "center",
                      justifyContent: "center",
                      cursor: "pointer",
                    }}
                  >
                    <ChevronRight size={20} />
                  </button>
                </>
              )}
              <div
                onWheel={(e) => {
                  e.preventDefault();
                  const step = e.deltaY < 0 ? 0.25 : -0.25;
                  setLightboxZoom((z) => Math.max(0.5, Math.min(3.5, Number((z + step).toFixed(2)))));
                }}
                style={{
                  maxHeight: "76vh",
                  overflow: "auto",
                  textAlign: "center",
                  background: "#ffffff",
                  borderRadius: 10,
                }}
              >
                <img
                  src={lightboxImg.url}
                  alt={lightboxImg.name}
                  onClick={() => setLightboxZoom((z) => (z >= 1.9 ? 1 : 2))}
                  style={{
                    width: lightboxZoom === 1 ? "auto" : `${Math.round(lightboxZoom * 100)}%`,
                    maxWidth: lightboxZoom === 1 ? "100%" : "none",
                    maxHeight: lightboxZoom === 1 ? "74vh" : "none",
                    borderRadius: 10,
                    cursor: lightboxZoom >= 1.9 ? "zoom-out" : "zoom-in",
                  }}
                />
              </div>
            </div>
          </div>
        </div>
      )}

      {/* IN-APP OFFICE DOCS APPROVAL VIEWER (WORKS 100% ON SERVER & MOBILE APP — NO DISK PATHS!) */}
      {chatReportPreview && (
        <div className="modal-backdrop" onClick={() => setChatReportPreview(null)}>
          <div className="modal-sheet" style={{ width: "min(1120px, calc(100vw - 24px))" }} onClick={(e) => e.stopPropagation()}>
            <div className="modal-header">
              <div>
                <h2 style={{ margin: 0 }}>{chatReportPreview.title || "Báo cáo"}</h2>
                {chatReportPreview.department_name && (
                  <div className="muted" style={{ fontSize: "0.78rem", marginTop: 2 }}>
                    {chatReportPreview.department_name}
                  </div>
                )}
              </div>
              <div className="btn-row">
                {chatReportPreview.relative_path && (
                  <>
                    <a
                      className="btn btn-secondary btn-sm"
                      href={`/api/deliverables/export?path=${encodeURIComponent(chatReportPreview.relative_path)}&format=docx`}
                    >
                      <Download size={13} /> Word (.docx)
                    </a>
                    <a
                      className="btn btn-secondary btn-sm"
                      href={`/api/deliverables/export?path=${encodeURIComponent(chatReportPreview.relative_path)}&format=xlsx`}
                    >
                      <FileSpreadsheet size={13} /> Excel (.xlsx)
                    </a>
                  </>
                )}
                <button className="btn btn-ghost btn-sm" onClick={() => setChatReportPreview(null)}>
                  <X size={16} />
                </button>
              </div>
            </div>
            <div className="modal-body" style={{ maxHeight: "76vh", overflowY: "auto" }}>
              {chatReportPreview.loading ? (
                <p className="muted">Đang mở hồ sơ báo cáo chuẩn Office Docs...</p>
              ) : chatReportPreview.docs_html ? (
                <div
                  className="office-docs-paper"
                  dangerouslySetInnerHTML={{ __html: chatReportPreview.docs_html }}
                />
              ) : (
                <pre style={{ whiteSpace: "pre-wrap", fontSize: "0.85rem" }}>
                  {chatReportPreview.content || "Không có nội dung hiển thị."}
                </pre>
              )}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
