"use client";

import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import {
  ArrowUp,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  Cpu,
  Download,
  Edit3,
  ExternalLink,
  Eye,
  FileCode2,
  FileImage,
  FilePlus2,
  FileSpreadsheet,
  FileText,
  Folder,
  FolderInput,
  FolderOpen,
  FolderOutput,
  FolderPlus,
  FolderSync,
  Grid,
  HardDrive,
  List,
  MoveRight,
  RefreshCw,
  RotateCcw,
  Save,
  Search,
  Send,
  ShieldCheck,
  Trash2,
  Upload,
  X,
  ZoomIn,
  ZoomOut,
} from "lucide-react";
import type { DepartmentSummary } from "@/lib/types";
import type {
  BusinessDataFileItem,
  BusinessDataZone,
  DataSyncSourceDef,
  DepartmentDataScopeRule,
  ExplorerTreeNode,
} from "@/lib/business-data-service";

interface BusinessDataPanelProps {
  departments: DepartmentSummary[];
  initialFolder?: string;
  onNotify: (msg: string, err?: boolean) => void;
  onDataChanged?: () => Promise<void>;
}

function formatSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

function findTreeNode(root: ExplorerTreeNode | null, targetPath: string): ExplorerTreeNode | null {
  if (!root) return null;
  if (root.path === targetPath) return root;
  for (const child of root.children || []) {
    const found = findTreeNode(child, targetPath);
    if (found) return found;
  }
  return null;
}

function collectAllFolders(root: ExplorerTreeNode | null, acc: Array<{ path: string; label: string; depth: number }> = [], depth = 0) {
  if (!root) return acc;
  if (root.path) {
    acc.push({ path: root.path, label: root.label, depth });
  }
  for (const c of root.children || []) {
    collectAllFolders(c, acc, depth + 1);
  }
  return acc;
}

const ORIGIN_META: Record<BusinessDataFileItem["source_origin"], { label: string; cls: string }> = {
  "tu-khung-chat": { label: "1. Từ khung Chat", cls: "pill-blue" },
  "upload-truc-tiep": { label: "2. Upload trực tiếp", cls: "pill-ok" },
  "data-sync": { label: "Data Sync", cls: "pill-warn" },
  "ai-output": { label: "Thành phẩm AI / OUT", cls: "pill-ok" },
  legacy: { label: "Dữ liệu sẵn có", cls: "pill" },
};

export default function BusinessDataPanel({
  departments,
  initialFolder,
  onNotify,
  onDataChanged,
}: BusinessDataPanelProps) {
  const [subView, setSubView] = useState<"explorer" | "token_policy" | "cloud_guide">("explorer");
  const [viewMode, setViewMode] = useState<"list" | "grid">("list");
  const [currentFolder, setCurrentFolder] = useState<string>(initialFolder || "IN");
  const [expandedPaths, setExpandedPaths] = useState<Record<string, boolean>>({
    "": true,
    IN: true,
    OUT: true,
    "IN/chu-tich": true,
    "IN/chung": true,
    "IN/data-sync": true,
  });
  const [search, setSearch] = useState("");
  const [busy, setBusy] = useState(false);
  const [dragOver, setDragOver] = useState(false);

  const [summary, setSummary] = useState<any>(null);
  const [tree, setTree] = useState<ExplorerTreeNode | null>(null);
  const [scopePolicy, setScopePolicy] = useState<{
    principles: string[];
    departments: DepartmentDataScopeRule[];
    sync_sources: DataSyncSourceDef[];
  } | null>(null);
  const [inFiles, setInFiles] = useState<BusinessDataFileItem[]>([]);
  const [outFiles, setOutFiles] = useState<BusinessDataFileItem[]>([]);
  const [promotableReports, setPromotableReports] = useState<
    Array<{ relative_path: string; filename: string; department_name: string; folder_kind: string; updated_at: string }>
  >([]);

  // File / Folder CRUD Modals
  const uploadInputRef = useRef<HTMLInputElement | null>(null);
  const [showNewFolderModal, setShowNewFolderModal] = useState(false);
  const [newFolderName, setNewFolderName] = useState("");

  const [showNewFileModal, setShowNewFileModal] = useState(false);
  const [newFileForm, setNewFileForm] = useState({
    filename: "ghi_chu_du_lieu.md",
    content: "# Ghi chú dữ liệu\n\n",
  });

  const [showPublishModal, setShowPublishModal] = useState(false);
  const [publishSource, setPublishSource] = useState("");
  const [publishSubfolder, setPublishSubfolder] = useState("chu-tich");

  const [renameTarget, setRenameTarget] = useState<{ path: string; name: string; isDir: boolean } | null>(null);
  const [renameInput, setRenameInput] = useState("");

  const [moveTarget, setMoveTarget] = useState<{ path: string; name: string; isDir: boolean } | null>(null);
  const [moveDest, setMoveDest] = useState("IN/chung/upload-truc-tiep");

  const [assignTarget, setAssignTarget] = useState<BusinessDataFileItem | null>(null);
  const [assignForm, setAssignForm] = useState({
    department_id: departments[0]?.department_id || "orch-ceo",
    instruction: "Phân tích tệp dữ liệu trong phạm vi phòng và xuất báo cáo chuẩn sang BUSINESS DATA/OUT.",
    priority: "HIGH" as "LOW" | "MEDIUM" | "HIGH" | "URGENT",
    deadline: "2026-12-20",
  });

  // Preview + Inline Editor Modal
  const [editorFile, setEditorFile] = useState<{
    explorer_path: string;
    relative_path: string;
    filename: string;
    ext: string;
    size_bytes: number;
    estimated_tokens: number;
    is_image: boolean;
    is_editable_text: boolean;
    raw_url: string;
    download_url: string;
    updated_at: string;
    content: string | null;
    truncated: boolean;
    seo_slug?: string;
    seo_url?: string;
  } | null>(null);
  const [editorText, setEditorText] = useState("");
  const [editorDirty, setEditorDirty] = useState(false);

  // Sync URL ?folder=... if provided on first load or when initialFolder prop changes
  useEffect(() => {
    if (initialFolder) {
      setCurrentFolder(initialFolder);
      setSubView("explorer");
      const segs = initialFolder.split("/").filter(Boolean);
      const nextExp: Record<string, boolean> = { "": true };
      let acc = "";
      for (const s of segs) {
        acc = acc ? `${acc}/${s}` : s;
        nextExp[acc] = true;
      }
      setExpandedPaths((prev) => ({ ...prev, ...nextExp }));
    } else if (typeof window !== "undefined") {
      const sp = new URLSearchParams(window.location.search);
      const f = sp.get("folder");
      if (f) {
        setCurrentFolder(f);
        const segs = f.split("/").filter(Boolean);
        const nextExp: Record<string, boolean> = { "": true };
        let acc = "";
        for (const s of segs) {
          acc = acc ? `${acc}/${s}` : s;
          nextExp[acc] = true;
        }
        setExpandedPaths((prev) => ({ ...prev, ...nextExp }));
      }
    }
  }, [initialFolder]);

  const loadData = useCallback(async () => {
    try {
      const r = await fetch("/api/business-data", { cache: "no-store" }).then((x) => x.json());
      if (r.ok) {
        setSummary(r.summary || null);
        setTree(r.tree || null);
        setScopePolicy(r.scope_policy || null);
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
      setShowNewFolderModal(false);
      setShowNewFileModal(false);
      setShowPublishModal(false);
      setRenameTarget(null);
      setMoveTarget(null);
      setAssignTarget(null);
      setEditorFile(null);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  const allFiles = useMemo(() => [...inFiles, ...outFiles], [inFiles, outFiles]);
  const allFoldersList = useMemo(() => collectAllFolders(tree), [tree]);

  const activeNode = useMemo(() => {
    if (!tree) return null;
    return findTreeNode(tree, currentFolder) || findTreeNode(tree, "IN") || tree;
  }, [tree, currentFolder]);

  const navigateToFolder = useCallback((folderPath: string) => {
    setCurrentFolder(folderPath);
    setSubView("explorer");
    const segs = folderPath.split("/").filter(Boolean);
    const nextExp: Record<string, boolean> = { "": true };
    let acc = "";
    for (const s of segs) {
      acc = acc ? `${acc}/${s}` : s;
      nextExp[acc] = true;
    }
    setExpandedPaths((prev) => ({ ...prev, ...nextExp }));
  }, []);

  const goUpOneLevel = () => {
    if (!currentFolder) return;
    if (!currentFolder.includes("/")) {
      navigateToFolder("");
      return;
    }
    navigateToFolder(currentFolder.slice(0, currentFolder.lastIndexOf("/")));
  };

  // Direct subfolders & direct files inside currentFolder (or recursive search when search query is typed)
  const visibleFolders = useMemo(() => {
    const q = search.trim().toLowerCase();
    const list = activeNode?.children || [];
    if (!q) return list;
    return list.filter((c) => c.label.toLowerCase().includes(q) || c.name.toLowerCase().includes(q));
  }, [activeNode, search]);

  const visibleFiles = useMemo(() => {
    const q = search.trim().toLowerCase();
    if (q) {
      // Search inside currentFolder subtree!
      const prefix = currentFolder ? `${currentFolder}/` : "";
      return allFiles.filter((f) => {
        const inScope = !prefix || f.explorer_path.startsWith(prefix);
        if (!inScope) return false;
        return (
          f.filename.toLowerCase().includes(q) ||
          f.explorer_path.toLowerCase().includes(q) ||
          f.scope_label.toLowerCase().includes(q)
        );
      });
    }
    // Direct files inside activeNode.path
    const folderPath = activeNode?.path || "";
    return allFiles.filter((f) => {
      const parent = f.explorer_path.includes("/")
        ? f.explorer_path.slice(0, f.explorer_path.lastIndexOf("/"))
        : "";
      return parent === folderPath;
    });
  }, [allFiles, activeNode, currentFolder, search]);

  const uploadFilesIntoCurrentFolder = async (files: FileList | File[]) => {
    const arr = Array.from(files || []);
    if (arr.length === 0) return;
    let targetFolder = currentFolder || "IN/chung/upload-truc-tiep";
    // If user drops into a department/chu-tich/chung parent folder under IN, guide cleanly to upload-truc-tiep if desired, OR keep exact folder!
    if (targetFolder === "") targetFolder = "IN/chung/upload-truc-tiep";
    setBusy(true);
    try {
      const fd = new FormData();
      fd.append("explorer_folder", targetFolder);
      for (const f of arr) {
        fd.append("files", f, f.name);
      }
      const r = await fetch("/api/business-data", { method: "POST", body: fd }).then((x) => x.json());
      if (!r.ok) throw new Error(r.error);
      onNotify(r.message);
      await loadData();
      if (onDataChanged) await onDataChanged();
    } catch (err: any) {
      onNotify(err?.message || "Lỗi tải tệp lên", true);
    } finally {
      setBusy(false);
    }
  };

  const handleCreateFolder = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newFolderName.trim()) return;
    const parentPath = currentFolder || "IN/chung";
    setBusy(true);
    try {
      const r = await fetch("/api/business-data", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "CREATE_FOLDER",
          parent_path: parentPath,
          folder_name: newFolderName.trim(),
        }),
      }).then((x) => x.json());
      if (!r.ok) throw new Error(r.error);
      onNotify(r.message);
      setNewFolderName("");
      setShowNewFolderModal(false);
      await loadData();
    } catch (err: any) {
      onNotify(err?.message || "Lỗi tạo thư mục", true);
    } finally {
      setBusy(false);
    }
  };

  const handleCreateNewFile = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newFileForm.filename.trim()) return;
    const targetFolder = currentFolder || "IN/chung/upload-truc-tiep";
    setBusy(true);
    try {
      const r = await fetch("/api/business-data", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "CREATE_TEXT_DATA",
          explorer_folder: targetFolder,
          filename: newFileForm.filename.trim(),
          content: newFileForm.content,
        }),
      }).then((x) => x.json());
      if (!r.ok) throw new Error(r.error);
      onNotify(r.message);
      setShowNewFileModal(false);
      setNewFileForm({ filename: "ghi_chu_du_lieu.md", content: "# Ghi chú dữ liệu\n\n" });
      await loadData();
    } catch (err: any) {
      onNotify(err?.message || "Lỗi tạo tệp", true);
    } finally {
      setBusy(false);
    }
  };

  const visibleImageFiles = useMemo(
    () => visibleFiles.filter((f) => f.is_image),
    [visibleFiles]
  );

  const [imgZoom, setImgZoom] = useState(1);

  const currentImageIdx = useMemo(() => {
    if (!editorFile?.is_image) return -1;
    return visibleImageFiles.findIndex((f) => f.explorer_path === editorFile.explorer_path);
  }, [editorFile, visibleImageFiles]);

  const openFileViewerEditor = useCallback(async (item: BusinessDataFileItem) => {
    setBusy(true);
    try {
      if (item.is_image) {
        // Instant zero-latency image preview switching!
        setImgZoom(1);
        setEditorFile({
          filename: item.filename,
          relative_path: item.relative_path,
          explorer_path: item.explorer_path,
          ext: item.ext,
          size_bytes: item.size_bytes,
          updated_at: item.updated_at,
          is_image: true,
          is_editable_text: false,
          raw_url: item.raw_url,
          download_url: item.download_url,
          seo_slug: item.seo_slug,
          seo_url: item.seo_url,
          estimated_tokens: item.estimated_tokens,
          content: "",
          truncated: false,
        });
        setBusy(false);
        return;
      }
      const r = await fetch(`/api/business-data/content?path=${encodeURIComponent(item.explorer_path)}`, {
        cache: "no-store",
      }).then((x) => x.json());
      if (!r.ok) throw new Error(r.error);
      setEditorFile({ ...r.file, seo_slug: item.seo_slug, seo_url: item.seo_url });
      setEditorText(r.file.content ?? "");
      setEditorDirty(false);
    } catch (err: any) {
      onNotify(err?.message || "Không thể mở tệp này.", true);
    } finally {
      setBusy(false);
    }
  }, [onNotify]);

  const stepGalleryImage = useCallback(
    (delta: number) => {
      if (visibleImageFiles.length <= 1 || currentImageIdx < 0) return;
      const nextIdx = (currentImageIdx + delta + visibleImageFiles.length) % visibleImageFiles.length;
      openFileViewerEditor(visibleImageFiles[nextIdx]);
    },
    [visibleImageFiles, currentImageIdx, openFileViewerEditor]
  );

  useEffect(() => {
    if (!editorFile?.is_image) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "ArrowRight") {
        e.preventDefault();
        stepGalleryImage(1);
      } else if (e.key === "ArrowLeft") {
        e.preventDefault();
        stepGalleryImage(-1);
      } else if (e.key === "+" || e.key === "=") {
        e.preventDefault();
        setImgZoom((z) => Math.min(3.5, Number((z + 0.35).toFixed(2))));
      } else if (e.key === "-") {
        e.preventDefault();
        setImgZoom((z) => Math.max(0.5, Number((z - 0.35).toFixed(2))));
      } else if (e.key === "0") {
        e.preventDefault();
        setImgZoom(1);
      } else if (e.key === "Escape") {
        setEditorFile(null);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [editorFile?.is_image, stepGalleryImage]);

  const handleSaveEditedFile = async () => {
    if (!editorFile) return;
    setBusy(true);
    try {
      const r = await fetch("/api/business-data", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "EDIT_CONTENT",
          path: editorFile.explorer_path,
          content: editorText,
        }),
      }).then((x) => x.json());
      if (!r.ok) throw new Error(r.error);
      onNotify(r.message);
      setEditorDirty(false);
      await loadData();
      if (onDataChanged) await onDataChanged();
    } catch (err: any) {
      onNotify(err?.message || "Lỗi lưu tệp", true);
    } finally {
      setBusy(false);
    }
  };

  const handleRenameSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!renameTarget || !renameInput.trim()) return;
    setBusy(true);
    try {
      const r = await fetch("/api/business-data", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "RENAME",
          path: renameTarget.path,
          new_name: renameInput.trim(),
        }),
      }).then((x) => x.json());
      if (!r.ok) throw new Error(r.error);
      onNotify(r.message);
      setRenameTarget(null);
      await loadData();
    } catch (err: any) {
      onNotify(err?.message || "Lỗi đổi tên", true);
    } finally {
      setBusy(false);
    }
  };

  const handleMoveSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!moveTarget || !moveDest) return;
    setBusy(true);
    try {
      const r = await fetch("/api/business-data", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "MOVE",
          path: moveTarget.path,
          target_folder: moveDest,
        }),
      }).then((x) => x.json());
      if (!r.ok) throw new Error(r.error);
      onNotify(r.message);
      setMoveTarget(null);
      await loadData();
    } catch (err: any) {
      onNotify(err?.message || "Lỗi di chuyển tệp", true);
    } finally {
      setBusy(false);
    }
  };

  const handleDeleteEntry = async (entryPath: string, entryName: string, isDir: boolean) => {
    if (
      typeof window !== "undefined" &&
      !window.confirm(`Xóa vĩnh viễn ${isDir ? "thư mục (kèm tệp bên trong)" : "tệp"} "${entryName}" khỏi BUSINESS DATA/${entryPath}?`)
    ) {
      return;
    }
    setBusy(true);
    try {
      const r = await fetch(`/api/business-data?path=${encodeURIComponent(entryPath)}`, {
        method: "DELETE",
      }).then((x) => x.json());
      if (!r.ok) throw new Error(r.error);
      onNotify(r.message);
      if (editorFile?.explorer_path === entryPath) setEditorFile(null);
      await loadData();
      if (onDataChanged) await onDataChanged();
    } catch (err: any) {
      onNotify(err?.message || "Lỗi xóa", true);
    } finally {
      setBusy(false);
    }
  };

  const handleSyncDataSources = async () => {
    setBusy(true);
    try {
      const r = await fetch("/api/business-data", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "SYNC_DATA_SOURCES" }),
      }).then((x) => x.json());
      if (!r.ok) throw new Error(r.error);
      onNotify(r.message);
      await loadData();
      navigateToFolder("IN/data-sync");
    } catch (err: any) {
      onNotify(err?.message || "Lỗi đồng bộ Data Sync", true);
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
      await loadData();
      if (onDataChanged) await onDataChanged();
    } catch (err: any) {
      onNotify(err?.message || "Lỗi xuất bản sang OUT", true);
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
      onNotify(err?.message || "Lỗi giao việc phân tích", true);
    } finally {
      setBusy(false);
    }
  };

  // Recursive Windows Explorer Tree Renderer
  const renderTreeNode = (node: ExplorerTreeNode, depth = 0) => {
    const isExpanded = Boolean(expandedPaths[node.path]);
    const isSelected = currentFolder === node.path;
    const hasChildren = (node.children || []).length > 0;

    return (
      <div key={node.path || "ROOT"}>
        <div
          className={`win-tree-row ${isSelected ? "is-selected" : ""}`}
          style={{ paddingLeft: 8 + depth * 14 }}
          onClick={() => navigateToFolder(node.path)}
        >
          <button
            type="button"
            className="win-tree-chevron"
            onClick={(e) => {
              e.stopPropagation();
              setExpandedPaths((prev) => ({ ...prev, [node.path]: !prev[node.path] }));
            }}
            style={{ visibility: hasChildren ? "visible" : "hidden" }}
            aria-label="Mở/thu gọn"
          >
            {isExpanded ? <ChevronDown size={13} /> : <ChevronRight size={13} />}
          </button>

          {node.kind === "root" ? (
            <HardDrive size={14} color="#135638" />
          ) : node.kind === "data-sync" || node.kind === "sync-source" ? (
            <FolderSync size={14} color="#d97706" />
          ) : node.zone === "OUT" ? (
            <FolderOutput size={14} color="#15803d" />
          ) : isSelected || isExpanded ? (
            <FolderOpen size={14} color="#2563eb" />
          ) : (
            <Folder size={14} color="#475569" />
          )}

          <span className="win-tree-label" title={node.label}>
            {node.label}
          </span>
          {node.file_count > 0 && <span className="win-tree-badge">{node.file_count}</span>}
        </div>

        {hasChildren && isExpanded && (
          <div>{node.children.map((child) => renderTreeNode(child, depth + 1))}</div>
        )}
      </div>
    );
  };

  const breadcrumbs = useMemo(() => {
    const crumbs: Array<{ label: string; path: string }> = [{ label: "BUSINESS DATA", path: "" }];
    if (!currentFolder) return crumbs;
    const segs = currentFolder.split("/").filter(Boolean);
    let acc = "";
    for (const s of segs) {
      acc = acc ? `${acc}/${s}` : s;
      crumbs.push({ label: s, path: acc });
    }
    return crumbs;
  }, [currentFolder]);

  const fileIcon = (f: BusinessDataFileItem) => {
    if (f.is_image) return <FileImage size={16} color="#2563eb" />;
    if (f.category === "EXCEL") return <FileSpreadsheet size={16} color="#15803d" />;
    if (f.category === "DATA") return <FileCode2 size={16} color="#7c3aed" />;
    return <FileText size={16} color="#475569" />;
  };

  return (
    <div>
      {/* TOP KPI STRIP */}
      <div className="metric-grid" style={{ marginBottom: 14 }}>
        <div className="metric-card">
          <div className="metric-label">BUSINESS DATA / IN (Đầu vào)</div>
          <div className="metric-value" style={{ color: "#2563eb" }}>{summary?.in_count ?? 0}</div>
          <div className="metric-sub">
            {formatSize(summary?.in_size_bytes ?? 0)} · 2 nguồn: Khung Chat &amp; Upload trực tiếp
          </div>
        </div>
        <div className="metric-card">
          <div className="metric-label">BUSINESS DATA / OUT (Thành phẩm)</div>
          <div className="metric-value" style={{ color: "#15803d" }}>{summary?.out_count ?? 0}</div>
          <div className="metric-sub">
            {summary?.out_unread_count ?? 0} chưa đọc · {formatSize(summary?.out_size_bytes ?? 0)}
          </div>
        </div>
        <div className="metric-card">
          <div className="metric-label">Data Sync &amp; Phân vùng Phòng ban</div>
          <div className="metric-value">{summary?.sync_sources_count ?? 8} nguồn</div>
          <div className="metric-sub">
            {summary?.department_folders_count ?? departments.length} thư mục phòng + Chủ tịch + Chung
          </div>
        </div>
        <div className="metric-card">
          <div className="metric-label">Chống đốt Token AI (Scoped Context)</div>
          <div className="metric-value" style={{ color: "#135638" }}>
            ~{summary?.estimated_token_savings_pct ?? 90}%
          </div>
          <div className="metric-sub">
            Trần ~{summary?.avg_scoped_token_budget ?? 1800} tok/phòng (toàn kho thô: {(summary?.total_raw_tokens_estimate ?? 0).toLocaleString()} tok)
          </div>
        </div>
      </div>

      {/* SEGMENTED NAVIGATION */}
      <div className="row-head" style={{ marginBottom: 12, alignItems: "center", flexWrap: "wrap", gap: 10 }}>
        <div className="segmented">
          <button
            className={`segmented-btn ${subView === "explorer" ? "active" : ""}`}
            onClick={() => setSubView("explorer")}
          >
            <FolderOpen size={14} style={{ marginRight: 5 }} />
            Quản lý Thư mục kiểu Windows Explorer
          </button>
          <button
            className={`segmented-btn ${subView === "token_policy" ? "active" : ""}`}
            onClick={() => setSubView("token_policy")}
          >
            <Cpu size={14} style={{ marginRight: 5 }} />
            Phân quyền đọc AI &amp; Chống đốt Token
          </button>
          <button
            className={`segmented-btn ${subView === "cloud_guide" ? "active" : ""}`}
            onClick={() => setSubView("cloud_guide")}
          >
            <ShieldCheck size={14} style={{ marginRight: 5 }} />
            Cấu trúc Cloud 2 nguồn nạp (Chat &amp; Upload)
          </button>
        </div>

        <div className="btn-row">
          <button className="btn btn-secondary btn-sm" disabled={busy} onClick={handleSyncDataSources}>
            <FolderSync size={13} /> Đồng bộ Data Sync (8 nguồn)
          </button>
          <button className="btn btn-secondary btn-sm" disabled={busy} onClick={() => setShowPublishModal(true)}>
            <FolderOutput size={13} /> Đưa báo cáo phòng vào OUT
          </button>
        </div>
      </div>

      {/* VIEW 1: WINDOWS EXPLORER FILE MANAGER */}
      {subView === "explorer" && (
        <div className="win-exp-shell">
          {/* LEFT PANE: WINDOWS FOLDER TREE */}
          <aside className="win-exp-tree">
            <div className="win-exp-tree-head">
              <HardDrive size={14} color="#135638" />
              <span>Cây thư mục Tập đoàn</span>
            </div>
            <div className="win-exp-tree-body">
              {tree ? renderTreeNode(tree, 0) : <div className="muted" style={{ padding: 12 }}>Đang tải cây thư mục...</div>}
            </div>
          </aside>

          {/* RIGHT PANE: WINDOWS EXPLORER MAIN WORKSPACE */}
          <section
            className={`win-exp-main ${dragOver ? "is-drag-over" : ""}`}
            onDragOver={(e) => {
              e.preventDefault();
              setDragOver(true);
            }}
            onDragLeave={() => setDragOver(false)}
            onDrop={(e) => {
              e.preventDefault();
              setDragOver(false);
              if (e.dataTransfer?.files?.length) {
                uploadFilesIntoCurrentFolder(e.dataTransfer.files);
              }
            }}
          >
            {/* ADDRESS BAR */}
            <div className="win-exp-addressbar">
              <button
                type="button"
                className="btn btn-secondary btn-sm"
                disabled={!currentFolder}
                onClick={goUpOneLevel}
                title="Lên thư mục cha"
              >
                <ArrowUp size={13} />
              </button>

              <div className="win-exp-breadcrumbs">
                {breadcrumbs.map((b, i) => (
                  <React.Fragment key={b.path || "root"}>
                    {i > 0 && <ChevronRight size={12} color="#94a3b8" />}
                    <button
                      type="button"
                      className={`win-crumb-btn ${i === breadcrumbs.length - 1 ? "is-current" : ""}`}
                      onClick={() => navigateToFolder(b.path)}
                    >
                      {b.label}
                    </button>
                  </React.Fragment>
                ))}
              </div>

              <div className="win-exp-search">
                <Search size={13} color="#64748b" />
                <input
                  value={search}
                  onChange={(e) => setSearch(e.target.value)}
                  placeholder="Tìm trong thư mục..."
                />
                {search && (
                  <button type="button" className="btn-icon-xs" onClick={() => setSearch("")}>
                    <X size={12} />
                  </button>
                )}
              </div>

              <div className="btn-row" style={{ gap: 4 }}>
                <button
                  type="button"
                  className={`btn btn-sm ${viewMode === "list" ? "btn-active-blue" : "btn-secondary"}`}
                  onClick={() => setViewMode("list")}
                  title="Chế độ Danh sách"
                >
                  <List size={13} />
                </button>
                <button
                  type="button"
                  className={`btn btn-sm ${viewMode === "grid" ? "btn-active-blue" : "btn-secondary"}`}
                  onClick={() => setViewMode("grid")}
                  title="Chế độ Biểu tượng / Ảnh thu nhỏ"
                >
                  <Grid size={13} />
                </button>
              </div>
            </div>

            {/* ACTION RIBBON */}
            <div className="win-exp-ribbon">
              <input
                ref={uploadInputRef}
                type="file"
                multiple
                hidden
                onChange={(e) => {
                  if (e.target.files?.length) uploadFilesIntoCurrentFolder(e.target.files);
                  e.target.value = "";
                }}
              />
              <button
                type="button"
                className="btn btn-primary btn-sm"
                disabled={busy}
                onClick={() => uploadInputRef.current?.click()}
              >
                <Upload size={13} /> Upload tệp / ảnh vào đây
              </button>
              <button
                type="button"
                className="btn btn-secondary btn-sm"
                disabled={busy || !currentFolder}
                onClick={() => {
                  setNewFolderName("");
                  setShowNewFolderModal(true);
                }}
              >
                <FolderPlus size={13} /> Thư mục mới
              </button>
              <button
                type="button"
                className="btn btn-secondary btn-sm"
                disabled={busy || !currentFolder}
                onClick={() => setShowNewFileModal(true)}
              >
                <FilePlus2 size={13} /> Tạo file mới
              </button>
              <button
                type="button"
                className="btn btn-ghost btn-sm"
                disabled={busy}
                onClick={loadData}
                title="Làm mới danh sách"
              >
                <RefreshCw size={13} /> Làm mới
              </button>

              <span className="muted" style={{ fontSize: "0.75rem", marginLeft: "auto" }}>
                Kéo thả nhiều tệp/ảnh trực tiếp vào khung bên dưới để Upload Cloud
              </span>
            </div>

            {/* QUICK JUMP PILLS WHEN AT IN OR OUT ROOT */}
            {(currentFolder === "IN" || currentFolder === "OUT") && (
              <div className="win-exp-quickbar">
                <span className="muted" style={{ fontSize: "0.75rem", fontWeight: 600 }}>Mở nhanh:</span>
                <button className="btn btn-secondary btn-sm" onClick={() => navigateToFolder(`${currentFolder}/chu-tich`)}>
                  Chủ tịch ({currentFolder}/chu-tich)
                </button>
                <button className="btn btn-secondary btn-sm" onClick={() => navigateToFolder(`${currentFolder}/chung`)}>
                  Dùng chung Tập đoàn ({currentFolder}/chung)
                </button>
                <button className="btn btn-secondary btn-sm" onClick={() => navigateToFolder(`${currentFolder}/data-sync`)}>
                  Data Sync 8 nguồn ({currentFolder}/data-sync)
                </button>
              </div>
            )}

            {/* EXPLORER CONTENT AREA */}
            <div className="win-exp-body">
              {visibleFolders.length === 0 && visibleFiles.length === 0 ? (
                <div className="win-exp-empty">
                  <FolderOpen size={30} color="#94a3b8" />
                  <div style={{ fontWeight: 600, color: "#09090b", marginTop: 6 }}>Thư mục đang trống</div>
                  <div className="muted" style={{ fontSize: "0.82rem", marginTop: 2 }}>
                    Kéo thả file/ảnh vào đây hoặc bấm <b>Upload tệp / ảnh vào đây</b> / <b>Thư mục mới</b>.
                  </div>
                </div>
              ) : viewMode === "grid" ? (
                <div className="win-exp-grid">
                  {visibleFolders.map((folder) => (
                    <div
                      key={folder.path}
                      className="win-grid-card is-folder"
                      onClick={() => navigateToFolder(folder.path)}
                    >
                      <div className="win-grid-thumb">
                        {folder.kind === "data-sync" || folder.kind === "sync-source" ? (
                          <FolderSync size={34} color="#d97706" />
                        ) : folder.zone === "OUT" ? (
                          <FolderOutput size={34} color="#15803d" />
                        ) : (
                          <Folder size={34} color="#2563eb" />
                        )}
                      </div>
                      <div className="win-grid-name" title={folder.label}>{folder.label}</div>
                      <div className="muted" style={{ fontSize: "0.72rem" }}>
                        {folder.file_count} tệp · {formatSize(folder.total_bytes)}
                      </div>
                    </div>
                  ))}

                  {visibleFiles.map((f) => (
                    <div key={f.id} className="win-grid-card" onClick={() => openFileViewerEditor(f)}>
                      <div className="win-grid-thumb">
                        {f.is_image ? (
                          <img src={f.raw_url} alt={f.filename} />
                        ) : (
                          fileIcon(f)
                        )}
                      </div>
                      <div className="win-grid-name" title={f.filename}>{f.filename}</div>
                      <div className="muted" style={{ fontSize: "0.7rem" }}>
                        {formatSize(f.size_bytes)} · ~{f.estimated_tokens} tok
                      </div>
                    </div>
                  ))}
                </div>
              ) : (
                <div className="table-wrap">
                  <table className="win-exp-table">
                    <thead>
                      <tr>
                        <th>Tên thư mục / tệp</th>
                        <th>Nguồn / Phạm vi</th>
                        <th>Dung lượng &amp; Token</th>
                        <th>Cập nhật</th>
                        <th style={{ textAlign: "right" }}>Thao tác (Xem · Sửa · Di chuyển · Xóa)</th>
                      </tr>
                    </thead>
                    <tbody>
                      {/* SUBFOLDERS FIRST (WINDOWS STYLE) */}
                      {visibleFolders.map((folder) => (
                        <tr key={folder.path} className="win-row-folder">
                          <td>
                            <button
                              type="button"
                              className="win-entry-btn"
                              onClick={() => navigateToFolder(folder.path)}
                            >
                              {folder.kind === "data-sync" || folder.kind === "sync-source" ? (
                                <FolderSync size={16} color="#d97706" />
                              ) : folder.zone === "OUT" ? (
                                <FolderOutput size={16} color="#15803d" />
                              ) : (
                                <Folder size={16} color="#2563eb" />
                              )}
                              <span><b>{folder.label}</b></span>
                              <code style={{ fontSize: "0.7rem", opacity: 0.7 }}>{folder.name}</code>
                            </button>
                          </td>
                          <td>
                            <span className="pill" style={{ fontSize: "0.7rem" }}>
                              {folder.protected ? "Khung chuẩn hệ thống" : "Thư mục tùy chỉnh"}
                            </span>
                          </td>
                          <td className="muted" style={{ fontSize: "0.78rem" }}>
                            {folder.file_count} tệp · {formatSize(folder.total_bytes)}
                          </td>
                          <td className="muted" style={{ fontSize: "0.78rem" }}>Thư mục</td>
                          <td style={{ textAlign: "right" }}>
                            <div className="btn-row" style={{ justifyContent: "flex-end", gap: 4 }}>
                              <button className="btn btn-secondary btn-sm" onClick={() => navigateToFolder(folder.path)}>
                                Mở
                              </button>
                              {!folder.protected && (
                                <>
                                  <button
                                    className="btn btn-ghost btn-sm"
                                    title="Đổi tên thư mục"
                                    onClick={() => {
                                      setRenameTarget({ path: folder.path, name: folder.name, isDir: true });
                                      setRenameInput(folder.name);
                                    }}
                                  >
                                    <Edit3 size={12} />
                                  </button>
                                  <button
                                    className="btn btn-ghost btn-sm"
                                    title="Di chuyển thư mục"
                                    onClick={() => {
                                      setMoveTarget({ path: folder.path, name: folder.name, isDir: true });
                                      setMoveDest("IN/chung");
                                    }}
                                  >
                                    <MoveRight size={12} />
                                  </button>
                                  <button
                                    className="btn btn-ghost btn-sm"
                                    style={{ color: "#dc2626" }}
                                    title="Xóa thư mục"
                                    onClick={() => handleDeleteEntry(folder.path, folder.name, true)}
                                  >
                                    <Trash2 size={12} />
                                  </button>
                                </>
                              )}
                            </div>
                          </td>
                        </tr>
                      ))}

                      {/* FILES */}
                      {visibleFiles.map((f) => {
                        const om = ORIGIN_META[f.source_origin] || ORIGIN_META.legacy;
                        return (
                          <tr key={f.id}>
                            <td>
                              <button
                                type="button"
                                className="win-entry-btn"
                                onClick={() => openFileViewerEditor(f)}
                              >
                                {f.is_image ? (
                                  <img src={f.raw_url} alt={f.filename} className="win-mini-thumb" />
                                ) : (
                                  fileIcon(f)
                                )}
                                <span style={{ textAlign: "left" }}>
                                  <b>{f.filename}</b>
                                  {search && (
                                    <div className="muted" style={{ fontSize: "0.7rem" }}>
                                      {f.explorer_path}
                                    </div>
                                  )}
                                </span>
                              </button>
                            </td>
                            <td>
                              <span className={`pill ${om.cls}`} style={{ fontSize: "0.7rem" }}>{om.label}</span>
                            </td>
                            <td style={{ fontSize: "0.78rem" }}>
                              <div>{formatSize(f.size_bytes)}</div>
                              <div className="muted" style={{ fontSize: "0.7rem" }}>~{f.estimated_tokens} tok</div>
                            </td>
                            <td className="muted" style={{ fontSize: "0.76rem", whiteSpace: "nowrap" }}>{f.updated_at}</td>
                            <td style={{ textAlign: "right" }}>
                              <div className="btn-row" style={{ justifyContent: "flex-end", gap: 4, flexWrap: "nowrap" }}>
                                <button
                                  className="btn btn-secondary btn-sm"
                                  onClick={() => openFileViewerEditor(f)}
                                  title={f.is_editable_text ? "Xem & Sửa trực tiếp nội dung" : "Xem tệp"}
                                >
                                  <Eye size={12} /> {f.is_editable_text ? "Xem/Sửa" : "Xem"}
                                </button>
                                <button
                                  className="btn btn-ghost btn-sm"
                                  title="Đổi tên tệp"
                                  onClick={() => {
                                    setRenameTarget({ path: f.explorer_path, name: f.filename, isDir: false });
                                    setRenameInput(f.filename);
                                  }}
                                >
                                  <Edit3 size={12} />
                                </button>
                                <button
                                  className="btn btn-ghost btn-sm"
                                  title="Di chuyển sang thư mục khác"
                                  onClick={() => {
                                    setMoveTarget({ path: f.explorer_path, name: f.filename, isDir: false });
                                    setMoveDest(f.zone === "IN" ? "IN/chung/upload-truc-tiep" : "OUT/chu-tich");
                                  }}
                                >
                                  <MoveRight size={12} />
                                </button>
                                {f.zone === "IN" && (
                                  <button
                                    className="btn btn-ghost btn-sm"
                                    title="Giao AI phòng ban phân tích tệp này"
                                    onClick={() => setAssignTarget(f)}
                                  >
                                    <Send size={12} />
                                  </button>
                                )}
                                <a className="btn btn-ghost btn-sm" href={f.download_url} title="Tải xuống">
                                  <Download size={12} />
                                </a>
                                <button
                                  className="btn btn-ghost btn-sm"
                                  style={{ color: "#dc2626" }}
                                  title="Xóa tệp"
                                  onClick={() => handleDeleteEntry(f.explorer_path, f.filename, false)}
                                >
                                  <Trash2 size={12} />
                                </button>
                              </div>
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              )}
            </div>
          </section>
        </div>
      )}

      {/* VIEW 2: TOKEN-SAVER AI SCOPE POLICY */}
      {subView === "token_policy" && (
        <div className="card">
          <div className="card-head">
            <div>
              <h2>Chính sách Phân vùng Dữ liệu AI &amp; Chống Đốt Token</h2>
              <div className="muted">
                Mỗi phòng ban AI chỉ được đọc đúng thư mục riêng của phòng + các nguồn Data Sync liên quan + mục lục gọn nhẹ của <code>IN/chung/</code>.
              </div>
            </div>
            <span className="pill pill-ok">
              Tiết kiệm ~{summary?.estimated_token_savings_pct ?? 90}% Token
            </span>
          </div>

          <div style={{ display: "grid", gap: 6, marginBottom: 14 }}>
            {(scopePolicy?.principles || []).map((p, idx) => (
              <div key={idx} style={{ fontSize: "0.84rem", color: "#18181b" }}>
                <b>{idx + 1}.</b> {p}
              </div>
            ))}
          </div>

          <div className="table-wrap">
            <table>
              <thead>
                <tr>
                  <th>Phòng ban</th>
                  <th>Kho IN riêng (Chat &amp; Upload)</th>
                  <th>Kho OUT riêng</th>
                  <th>Data Sync được đọc</th>
                  <th>Trần Token</th>
                  <th>Mở nhanh</th>
                </tr>
              </thead>
              <tbody>
                {(scopePolicy?.departments || []).map((d) => (
                  <tr key={d.department_id}>
                    <td>
                      <b>{d.department_name}</b>
                      <div className="muted" style={{ fontSize: "0.74rem" }}>{d.rationale}</div>
                    </td>
                    <td><code>IN/{d.folder_slug}</code></td>
                    <td><code>OUT/{d.folder_slug}</code></td>
                    <td>
                      {d.allowed_sync_sources.length > 0 ? (
                        <div className="btn-row" style={{ gap: 4 }}>
                          {d.allowed_sync_sources.map((s) => (
                            <span key={s} className="pill pill-warn" style={{ fontSize: "0.68rem" }}>{s}</span>
                          ))}
                        </div>
                      ) : (
                        <span className="pill" style={{ fontSize: "0.7rem" }}>Chặn đọc Sync thừa</span>
                      )}
                    </td>
                    <td>
                      <span className="pill pill-ok">{d.token_budget} tok</span>
                    </td>
                    <td>
                      <div className="btn-row" style={{ gap: 4 }}>
                        <button className="btn btn-secondary btn-sm" onClick={() => navigateToFolder(`IN/${d.folder_slug}`)}>
                          IN
                        </button>
                        <button className="btn btn-secondary btn-sm" onClick={() => navigateToFolder(`OUT/${d.folder_slug}`)}>
                          OUT
                        </button>
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* VIEW 3: CLOUD 2-SOURCE UPLOAD GUIDE & QUICK SHORTCUTS */}
      {subView === "cloud_guide" && (
        <div className="grid-2">
          <div className="card">
            <h2>Nguồn 1: Dữ liệu vào từ Khung Chat (tu-khung-chat)</h2>
            <p className="muted" style={{ fontSize: "0.85rem" }}>
              Khi triển khai trên Cloud Server, Chủ tịch hoặc Trưởng phòng gửi ảnh/file qua khung Chat kiểu Gemini/ChatGPT sẽ được tự động phân loại chuẩn:
            </p>
            <ul style={{ fontSize: "0.85rem", lineHeight: 1.7, paddingLeft: 18 }}>
              <li>Chat tại <b>Bàn Chủ Tịch ➔ CEO</b>: lưu vào <code>BUSINESS DATA/IN/chu-tich/tu-khung-chat/</code> ➔ CEO điều phối xuống đúng phòng liên quan.</li>
              <li>Chat tại <b>từng Phòng ban</b>: lưu thẳng vào <code>BUSINESS DATA/IN/&lt;phong-ban&gt;/tu-khung-chat/</code> ➔ chỉ phòng đó sử dụng, không rò rỉ token sang phòng khác.</li>
            </ul>
            <div className="btn-row">
              <button className="btn btn-primary btn-sm" onClick={() => navigateToFolder("IN/chu-tich/tu-khung-chat")}>
                <FolderInput size={13} /> Mở IN/chu-tich/tu-khung-chat
              </button>
            </div>
          </div>

          <div className="card">
            <h2>Nguồn 2: Upload trực tiếp lên Cloud (upload-truc-tiep) &amp; Data Sync</h2>
            <p className="muted" style={{ fontSize: "0.85rem" }}>
              Upload trực tiếp bảng giá, ảnh mẫu, file Excel, hợp đồng hoặc kéo tự động từ các nền tảng ngoài:
            </p>
            <ul style={{ fontSize: "0.85rem", lineHeight: 1.7, paddingLeft: 18 }}>
              <li><b>Kho dùng chung Tập đoàn:</b> <code>BUSINESS DATA/IN/chung/upload-truc-tiep/</code> (AI đọc Index-Only tiết kiệm token).</li>
              <li><b>Kho riêng từng Phòng:</b> <code>BUSINESS DATA/IN/&lt;phong-ban&gt;/upload-truc-tiep/</code>.</li>
              <li><b>Data Sync đa nguồn:</b> <code>BUSINESS DATA/IN/data-sync/</code> chia riêng <code>shopee</code>, <code>pancake</code>, <code>facebook</code>, <code>tiktok</code>, <code>viettel-post</code>, <code>ga4</code>, <code>meta-ads</code>, <code>khac</code>.</li>
            </ul>
            <div className="btn-row">
              <button className="btn btn-secondary btn-sm" onClick={() => navigateToFolder("IN/chung/upload-truc-tiep")}>
                Mở Kho Chung Tập đoàn
              </button>
              <button className="btn btn-secondary btn-sm" onClick={() => navigateToFolder("IN/data-sync")}>
                Mở Data Sync (8 nguồn)
              </button>
            </div>
          </div>
        </div>
      )}

      {/* MODAL: PREVIEW & INLINE FILE EDITOR (WITH GALLERY PREV/NEXT + ZOOM CẬN CHẤT) */}
      {editorFile && (
        <div className="modal-backdrop" onClick={() => setEditorFile(null)}>
          <div
            className="modal-sheet"
            style={{ width: editorFile.is_image ? "min(1240px, calc(100vw - 24px))" : "min(960px, calc(100vw - 24px))" }}
            onClick={(e) => e.stopPropagation()}
          >
            <div className="modal-header">
              <div style={{ minWidth: 0 }}>
                <h2 style={{ margin: 0, display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
                  <span>{editorFile.filename}</span>
                  {editorFile.is_image && visibleImageFiles.length > 1 && currentImageIdx >= 0 && (
                    <span className="pill" style={{ fontSize: "0.75rem" }}>
                      Ảnh {currentImageIdx + 1} / {visibleImageFiles.length}
                    </span>
                  )}
                </h2>
                <div className="muted" style={{ fontSize: "0.76rem", marginTop: 2 }}>
                  {formatSize(editorFile.size_bytes)} · Cập nhật {editorFile.updated_at}
                  {editorFile.is_image ? " · Dùng phím ← / → chuyển ảnh · Cuộn chuột hoặc bấm ảnh để phóng cận chất" : ""}
                </div>
              </div>
              <div className="btn-row" style={{ flexWrap: "nowrap" }}>
                {editorFile.is_image && (
                  <>
                    <button
                      type="button"
                      className="btn btn-secondary btn-sm"
                      title="Thu nhỏ (-)"
                      onClick={() => setImgZoom((z) => Math.max(0.5, Number((z - 0.35).toFixed(2))))}
                    >
                      <ZoomOut size={13} />
                    </button>
                    <button
                      type="button"
                      className="btn btn-secondary btn-sm"
                      title="Khôi phục 100% (0)"
                      onClick={() => setImgZoom(1)}
                    >
                      {Math.round(imgZoom * 100)}%
                    </button>
                    <button
                      type="button"
                      className="btn btn-secondary btn-sm"
                      title="Phóng to xem cận chất (+)"
                      onClick={() => setImgZoom((z) => Math.min(3.5, Number((z + 0.35).toFixed(2))))}
                    >
                      <ZoomIn size={13} />
                    </button>
                    <button
                      type="button"
                      className="btn btn-secondary btn-sm"
                      title="Phóng nhanh 200% xem cận chất vải"
                      onClick={() => setImgZoom((z) => (z >= 1.9 ? 1 : 2))}
                    >
                      {imgZoom >= 1.9 ? <RotateCcw size={13} /> : "2x Cận chất"}
                    </button>
                  </>
                )}
                {editorFile.is_editable_text && (
                  <button
                    className="btn btn-primary btn-sm"
                    disabled={busy || !editorDirty}
                    onClick={handleSaveEditedFile}
                  >
                    <Save size={13} /> {editorDirty ? "Lưu thay đổi" : "Đã lưu"}
                  </button>
                )}
                <a className="btn btn-secondary btn-sm" href={editorFile.download_url}>
                  <Download size={13} /> Tải về
                </a>
                <button className="btn btn-ghost btn-sm" onClick={() => setEditorFile(null)}>
                  <X size={16} />
                </button>
              </div>
            </div>

            <div className="modal-body" style={{ padding: editorFile.is_image ? 14 : undefined }}>
              {editorFile.is_image ? (
                <div style={{ display: "grid", gap: 10 }}>
                  <div style={{ position: "relative" }}>
                    {visibleImageFiles.length > 1 && (
                      <>
                        <button
                          type="button"
                          onClick={() => stepGalleryImage(-1)}
                          aria-label="Ảnh trước"
                          style={{
                            position: "absolute",
                            left: 10,
                            top: "50%",
                            transform: "translateY(-50%)",
                            zIndex: 4,
                            width: 42,
                            height: 42,
                            borderRadius: 999,
                            border: "1px solid #cbd5e1",
                            background: "rgba(255,255,255,0.94)",
                            color: "#09090b",
                            display: "inline-flex",
                            alignItems: "center",
                            justifyContent: "center",
                            cursor: "pointer",
                            boxShadow: "0 4px 12px rgba(15,23,42,0.12)",
                          }}
                        >
                          <ChevronLeft size={22} />
                        </button>
                        <button
                          type="button"
                          onClick={() => stepGalleryImage(1)}
                          aria-label="Ảnh tiếp theo"
                          style={{
                            position: "absolute",
                            right: 10,
                            top: "50%",
                            transform: "translateY(-50%)",
                            zIndex: 4,
                            width: 42,
                            height: 42,
                            borderRadius: 999,
                            border: "1px solid #cbd5e1",
                            background: "rgba(255,255,255,0.94)",
                            color: "#09090b",
                            display: "inline-flex",
                            alignItems: "center",
                            justifyContent: "center",
                            cursor: "pointer",
                            boxShadow: "0 4px 12px rgba(15,23,42,0.12)",
                          }}
                        >
                          <ChevronRight size={22} />
                        </button>
                      </>
                    )}

                    <div
                      onWheel={(e) => {
                        e.preventDefault();
                        const step = e.deltaY < 0 ? 0.25 : -0.25;
                        setImgZoom((z) => Math.max(0.5, Math.min(3.5, Number((z + step).toFixed(2)))));
                      }}
                      style={{
                        maxHeight: "68vh",
                        minHeight: 360,
                        overflow: "auto",
                        background: "#ffffff",
                        border: "1px solid var(--border-hairline)",
                        borderRadius: 10,
                        padding: 12,
                        display: "flex",
                        alignItems: imgZoom > 1 ? "flex-start" : "center",
                        justifyContent: imgZoom > 1 ? "flex-start" : "center",
                      }}
                    >
                      <img
                        src={editorFile.raw_url}
                        alt={editorFile.filename}
                        onClick={() => setImgZoom((z) => (z >= 1.9 ? 1 : 2))}
                        style={{
                          width: imgZoom === 1 ? "auto" : `${Math.round(imgZoom * 100)}%`,
                          maxWidth: imgZoom === 1 ? "100%" : "none",
                          maxHeight: imgZoom === 1 ? "64vh" : "none",
                          borderRadius: 8,
                          cursor: imgZoom >= 1.9 ? "zoom-out" : "zoom-in",
                          transition: "width 0.14s ease",
                          margin: "0 auto",
                        }}
                      />
                    </div>
                  </div>

                  {/* Quick Thumbnail Filmstrip for 1-Click Switching */}
                  {visibleImageFiles.length > 1 && (
                    <div
                      style={{
                        display: "flex",
                        gap: 8,
                        overflowX: "auto",
                        padding: "4px 2px",
                        alignItems: "center",
                      }}
                    >
                      {visibleImageFiles.map((im, idx) => {
                        const active = im.explorer_path === editorFile.explorer_path;
                        return (
                          <button
                            key={im.explorer_path}
                            type="button"
                            onClick={() => openFileViewerEditor(im)}
                            title={im.filename}
                            style={{
                              flexShrink: 0,
                              padding: 2,
                              borderRadius: 8,
                              border: active ? "2px solid #135638" : "1px solid #cbd5e1",
                              background: "#ffffff",
                              cursor: "pointer",
                              opacity: active ? 1 : 0.72,
                            }}
                          >
                            <img
                              src={im.raw_url}
                              alt={im.filename}
                              style={{ width: 68, height: 48, objectFit: "cover", borderRadius: 5, display: "block" }}
                            />
                            <div style={{ fontSize: "0.66rem", fontWeight: active ? 700 : 500, color: "#0f172a", marginTop: 2 }}>
                              #{idx + 1}
                            </div>
                          </button>
                        );
                      })}
                    </div>
                  )}
                </div>
              ) : editorFile.is_editable_text ? (
                <div>
                  {editorFile.truncated && (
                    <div className="pill pill-warn" style={{ marginBottom: 8 }}>
                      Tệp lớn hơn 512KB — đang hiển thị phần đầu để chỉnh sửa nhanh.
                    </div>
                  )}
                  <textarea
                    className="win-code-editor"
                    rows={18}
                    value={editorText}
                    onChange={(e) => {
                      setEditorText(e.target.value);
                      setEditorDirty(true);
                    }}
                  />
                </div>
              ) : (
                <div style={{ padding: 24, textAlign: "center", background: "#f8fafc", borderRadius: 10 }}>
                  <FileSpreadsheet size={36} color="#15803d" />
                  <div style={{ fontWeight: 600, marginTop: 8 }}>{editorFile.filename}</div>
                  <div className="muted" style={{ fontSize: "0.84rem", marginTop: 4 }}>
                    Tệp định dạng <code>{editorFile.ext}</code> ({formatSize(editorFile.size_bytes)}). Bấm <b>Tải về</b> để mở bằng Office/PDF.
                  </div>
                  <div className="btn-row" style={{ justifyContent: "center", marginTop: 12 }}>
                    <a className="btn btn-primary btn-sm" href={editorFile.download_url}>
                      <Download size={13} /> Tải file gốc xuống máy
                    </a>
                  </div>
                </div>
              )}
            </div>
          </div>
        </div>
      )}

      {/* MODAL: NEW FOLDER */}
      {showNewFolderModal && (
        <div className="modal-backdrop" onClick={() => setShowNewFolderModal(false)}>
          <div className="modal-sheet" style={{ width: "min(460px, calc(100vw - 24px))" }} onClick={(e) => e.stopPropagation()}>
            <div className="modal-header">
              <h2 style={{ margin: 0 }}>Tạo thư mục mới</h2>
              <button className="btn btn-ghost btn-sm" onClick={() => setShowNewFolderModal(false)}><X size={16} /></button>
            </div>
            <form onSubmit={handleCreateFolder} className="modal-body" style={{ display: "grid", gap: 12 }}>
              <div className="muted" style={{ fontSize: "0.8rem" }}>
                Tạo bên trong: <code>BUSINESS DATA/{currentFolder || "IN/chung"}</code>
              </div>
              <input
                autoFocus
                required
                value={newFolderName}
                onChange={(e) => setNewFolderName(e.target.value)}
                placeholder="VD: bst-xuan-he-2026, bao-cao-thang-12..."
              />
              <div className="btn-row" style={{ justifyContent: "flex-end" }}>
                <button type="button" className="btn btn-secondary btn-sm" onClick={() => setShowNewFolderModal(false)}>Hủy</button>
                <button type="submit" className="btn btn-primary btn-sm" disabled={busy}>Tạo thư mục</button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* MODAL: NEW TEXT / MARKDOWN / CSV / JSON FILE */}
      {showNewFileModal && (
        <div className="modal-backdrop" onClick={() => setShowNewFileModal(false)}>
          <div className="modal-sheet" style={{ width: "min(640px, calc(100vw - 24px))" }} onClick={(e) => e.stopPropagation()}>
            <div className="modal-header">
              <h2 style={{ margin: 0 }}>Tạo tệp dữ liệu mới</h2>
              <button className="btn btn-ghost btn-sm" onClick={() => setShowNewFileModal(false)}><X size={16} /></button>
            </div>
            <form onSubmit={handleCreateNewFile} className="modal-body" style={{ display: "grid", gap: 10 }}>
              <div className="muted" style={{ fontSize: "0.8rem" }}>
                Lưu vào: <code>BUSINESS DATA/{currentFolder || "IN/chung/upload-truc-tiep"}</code>
              </div>
              <input
                required
                value={newFileForm.filename}
                onChange={(e) => setNewFileForm({ ...newFileForm, filename: e.target.value })}
                placeholder="VD: ghi_chu.md, danh_sach_sku.csv, cau_hinh.json"
              />
              <textarea
                className="win-code-editor"
                rows={10}
                value={newFileForm.content}
                onChange={(e) => setNewFileForm({ ...newFileForm, content: e.target.value })}
              />
              <div className="btn-row" style={{ justifyContent: "flex-end" }}>
                <button type="button" className="btn btn-secondary btn-sm" onClick={() => setShowNewFileModal(false)}>Hủy</button>
                <button type="submit" className="btn btn-primary btn-sm" disabled={busy}>Tạo &amp; Lưu tệp</button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* MODAL: RENAME */}
      {renameTarget && (
        <div className="modal-backdrop" onClick={() => setRenameTarget(null)}>
          <div className="modal-sheet" style={{ width: "min(460px, calc(100vw - 24px))" }} onClick={(e) => e.stopPropagation()}>
            <div className="modal-header">
              <h2 style={{ margin: 0 }}>Đổi tên {renameTarget.isDir ? "thư mục" : "tệp"}</h2>
              <button className="btn btn-ghost btn-sm" onClick={() => setRenameTarget(null)}><X size={16} /></button>
            </div>
            <form onSubmit={handleRenameSubmit} className="modal-body" style={{ display: "grid", gap: 12 }}>
              <div className="muted" style={{ fontSize: "0.78rem" }}>
                Hiện tại: <code>BUSINESS DATA/{renameTarget.path}</code>
              </div>
              <input
                autoFocus
                required
                value={renameInput}
                onChange={(e) => setRenameInput(e.target.value)}
              />
              <div className="btn-row" style={{ justifyContent: "flex-end" }}>
                <button type="button" className="btn btn-secondary btn-sm" onClick={() => setRenameTarget(null)}>Hủy</button>
                <button type="submit" className="btn btn-primary btn-sm" disabled={busy}>Đổi tên</button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* MODAL: MOVE */}
      {moveTarget && (
        <div className="modal-backdrop" onClick={() => setMoveTarget(null)}>
          <div className="modal-sheet" style={{ width: "min(520px, calc(100vw - 24px))" }} onClick={(e) => e.stopPropagation()}>
            <div className="modal-header">
              <h2 style={{ margin: 0 }}>Di chuyển &ldquo;{moveTarget.name}&rdquo;</h2>
              <button className="btn btn-ghost btn-sm" onClick={() => setMoveTarget(null)}><X size={16} /></button>
            </div>
            <form onSubmit={handleMoveSubmit} className="modal-body" style={{ display: "grid", gap: 12 }}>
              <div className="muted" style={{ fontSize: "0.78rem" }}>
                Chọn thư mục đích trong <code>BUSINESS DATA</code>:
              </div>
              <select value={moveDest} onChange={(e) => setMoveDest(e.target.value)}>
                {allFoldersList.map((fl) => (
                  <option key={fl.path} value={fl.path}>
                    {"\u00A0".repeat(Math.max(0, fl.depth - 1) * 3)}
                    {fl.path} — {fl.label}
                  </option>
                ))}
              </select>
              <div className="btn-row" style={{ justifyContent: "flex-end" }}>
                <button type="button" className="btn btn-secondary btn-sm" onClick={() => setMoveTarget(null)}>Hủy</button>
                <button type="submit" className="btn btn-primary btn-sm" disabled={busy}>Di chuyển</button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* MODAL: PUBLISH REPORT TO OUT */}
      {showPublishModal && (
        <div className="modal-backdrop" onClick={() => setShowPublishModal(false)}>
          <div className="modal-sheet" style={{ width: "min(540px, calc(100vw - 24px))" }} onClick={(e) => e.stopPropagation()}>
            <div className="modal-header">
              <h2 style={{ margin: 0 }}>Đưa báo cáo phòng vào BUSINESS DATA/OUT</h2>
              <button className="btn btn-ghost btn-sm" onClick={() => setShowPublishModal(false)}><X size={16} /></button>
            </div>
            <form onSubmit={handlePublishSubmit} className="modal-body" style={{ display: "grid", gap: 12 }}>
              <label style={{ fontSize: "0.82rem", fontWeight: 600 }}>Chọn báo cáo nguồn:</label>
              <select value={publishSource} onChange={(e) => setPublishSource(e.target.value)}>
                {promotableReports.map((pr) => (
                  <option key={pr.relative_path} value={pr.relative_path}>
                    [{pr.department_name}] {pr.filename}
                  </option>
                ))}
              </select>
              <label style={{ fontSize: "0.82rem", fontWeight: 600 }}>Thư mục con đích trong OUT/ (VD: chu-tich, chung, phong-marketing):</label>
              <input value={publishSubfolder} onChange={(e) => setPublishSubfolder(e.target.value)} />
              <div className="btn-row" style={{ justifyContent: "flex-end" }}>
                <button type="button" className="btn btn-secondary btn-sm" onClick={() => setShowPublishModal(false)}>Hủy</button>
                <button type="submit" className="btn btn-primary btn-sm" disabled={busy}>Xuất bản sang OUT</button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* MODAL: ASSIGN FILE TO AI DEPARTMENT */}
      {assignTarget && (
        <div className="modal-backdrop" onClick={() => setAssignTarget(null)}>
          <div className="modal-sheet" style={{ width: "min(540px, calc(100vw - 24px))" }} onClick={(e) => e.stopPropagation()}>
            <div className="modal-header">
              <h2 style={{ margin: 0 }}>Giao AI phân tích tệp: {assignTarget.filename}</h2>
              <button className="btn btn-ghost btn-sm" onClick={() => setAssignTarget(null)}><X size={16} /></button>
            </div>
            <form onSubmit={handleAssignSubmit} className="modal-body" style={{ display: "grid", gap: 10 }}>
              <div className="muted" style={{ fontSize: "0.78rem" }}>
                Đường dẫn đọc (chỉ đọc tệp này, tiết kiệm token): <code>{assignTarget.relative_path}</code>
              </div>
              <label style={{ fontSize: "0.82rem", fontWeight: 600 }}>Phòng ban phụ trách:</label>
              <select
                value={assignForm.department_id}
                onChange={(e) => setAssignForm({ ...assignForm, department_id: e.target.value })}
              >
                {departments.map((d) => (
                  <option key={d.department_id} value={d.department_id}>
                    {d.department_name}
                  </option>
                ))}
              </select>
              <label style={{ fontSize: "0.82rem", fontWeight: 600 }}>Yêu cầu xử lý:</label>
              <textarea
                rows={3}
                value={assignForm.instruction}
                onChange={(e) => setAssignForm({ ...assignForm, instruction: e.target.value })}
              />
              <div className="btn-row" style={{ justifyContent: "flex-end" }}>
                <button type="button" className="btn btn-secondary btn-sm" onClick={() => setAssignTarget(null)}>Hủy</button>
                <button type="submit" className="btn btn-primary btn-sm" disabled={busy}>Giao ngay cho AI</button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
}
