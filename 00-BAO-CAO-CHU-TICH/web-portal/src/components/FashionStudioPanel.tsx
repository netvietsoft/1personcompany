"use client";

import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  Camera,
  Check,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  Download,
  Eye,
  FolderCheck,
  History,
  ImagePlus,
  Layers,
  RotateCcw,
  Scissors,
  Shirt,
  Sparkles,
  Square,
  Trash2,
  Upload,
  UserCheck,
  X,
} from "lucide-react";
import {
  DEFAULT_STUDIO_CUSTOMIZATIONS,
  MAX_CONCEPT_COUNT,
  MAX_NEW_MODEL_IMAGES,
  MINH_CHAU_COLOR_SWATCHES,
  MINH_CHAU_STUDIO_PRESETS,
  STUDIO_CONTROL_GROUPS,
  type StudioControlGroupDef,
  type StudioCustomizations,
} from "@/lib/studio-constants";
import type {
  StudioCliProviderOption,
  StudioHistoryEntry,
  StudioJobRecord,
  StudioOutputImage,
} from "@/lib/studio-cli-service";
import styles from "./FashionStudioPanel.module.css";

interface StudioConfigResponse {
  ok: boolean;
  cli_ready: boolean;
  live_providers_count: number;
  total_models_count: number;
  cli_tool: string;
  cli_path: string;
  mode_label: string;
  providers: StudioCliProviderOption[];
  default_provider_id: string;
  available_models: Array<{ id: string; label: string; provider_id: string; cli_tool: string }>;
  default_model: string;
  active_jobs_count: number;
  company_name: string;
  departments: Array<{ id: string; code: string; name: string; slug: string }>;
}

interface FashionStudioPanelProps {
  onNotify?: (msg: string, isErr?: boolean) => void;
  onDataChanged?: () => void;
}

const CONTROL_MAP: Record<string, StudioControlGroupDef> = Object.fromEntries(
  STUDIO_CONTROL_GROUPS.map((g) => [g.id, g])
);

const ACCORDION_GROUPS: Array<{
  id: string;
  title: string;
  controlIds: Array<keyof StudioCustomizations>;
  defaultOpen?: boolean;
}> = [
  {
    id: "material",
    title: "Chất Liệu, Màu Sắc & Kiểu Dáng",
    controlIds: ["sleeveLength", "garmentLength"],
    defaultOpen: true,
  },
  {
    id: "scene",
    title: "Bối Cảnh & Môi Trường (138 bối cảnh + Ảnh nền riêng)",
    controlIds: ["background", "weather", "timing", "lighting", "lightingBalance"],
  },
  {
    id: "composition",
    title: "Hình Ảnh, Bố Cục & Góc Máy",
    controlIds: ["imageType", "cameraAngle", "aspectRatio", "gazeDirection", "specialEffects"],
  },
  {
    id: "pose",
    title: "Tư Thế, Cầm Đồ & Cảm Xúc",
    controlIds: ["pose", "handPose", "handsHoldingObject", "emotion"],
  },
  {
    id: "appearance",
    title: "Ngoại Hình, Trang Điểm & Tóc",
    controlIds: ["makeUpModel", "hairColor", "hairStyle"],
  },
  {
    id: "accessories",
    title: "Phụ Kiện & Trang Trí",
    controlIds: [
      "neckAccessories",
      "handAccessories",
      "footAccessories",
      "hairAccessories",
      "earAccessories",
      "decorAccessories",
    ],
  },
  {
    id: "quality",
    title: "Chất Lượng Ống Kính & Chi Tiết Ảnh",
    controlIds: ["imageQuality"],
  },
];

function hexToRgbLabel(hex: string | null): string {
  if (!hex) return "Không đổi màu (giữ màu gốc)";
  const m = /^#?([a-f\d]{2})([a-f\d]{2})([a-f\d]{2})$/i.exec(hex);
  if (!m) return hex;
  return `${hex.toUpperCase()} · RGB(${parseInt(m[1], 16)}, ${parseInt(m[2], 16)}, ${parseInt(m[3], 16)})`;
}

/**
 * Reads an image file safely into a PNG/JPEG Data URI.
 * Automatically downscales oversized images (> 2048px) so CLI transfer stays fast & crisp.
 */
async function readUploadImageAsDataUrl(file: File, compactForBatch = false): Promise<string> {
  if (!/^image\/(png|jpeg|jpg|webp)$/i.test(file.type)) {
    throw new Error("Chỉ hỗ trợ ảnh định dạng PNG, JPG hoặc WEBP.");
  }
  const rawUrl = await new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result || ""));
    reader.onerror = () => reject(new Error("Không thể đọc tệp ảnh."));
    reader.readAsDataURL(file);
  });

  const sizeThreshold = compactForBatch ? 1.1 * 1024 * 1024 : 3.5 * 1024 * 1024;
  if (file.size <= sizeThreshold) {
    return rawUrl;
  }

  return await new Promise<string>((resolve) => {
    const img = new Image();
    img.onload = () => {
      const maxDim = compactForBatch ? 1600 : 2048;
      let w = img.width;
      let h = img.height;
      if (w > maxDim || h > maxDim) {
        if (w >= h) {
          h = Math.round((h * maxDim) / w);
          w = maxDim;
        } else {
          w = Math.round((w * maxDim) / h);
          h = maxDim;
        }
      }
      const canvas = document.createElement("canvas");
      canvas.width = w;
      canvas.height = h;
      const ctx = canvas.getContext("2d");
      if (!ctx) {
        resolve(rawUrl);
        return;
      }
      ctx.drawImage(img, 0, 0, w, h);
      resolve(canvas.toDataURL("image/jpeg", compactForBatch ? 0.88 : 0.92));
    };
    img.onerror = () => resolve(rawUrl);
    img.src = rawUrl;
  });
}

function ImageUploadSlot({
  imageSrc,
  onSelectFile,
  onClear,
  onPreview,
  placeholder,
  subPlaceholder,
  compact,
  mini,
}: {
  imageSrc: string | null;
  onSelectFile: (file: File) => void;
  onClear: () => void;
  onPreview?: (src: string) => void;
  placeholder: string;
  subPlaceholder?: string;
  compact?: boolean;
  mini?: boolean;
}) {
  const inputRef = useRef<HTMLInputElement>(null);
  const [dragging, setDragging] = useState(false);

  const handleFiles = (files: FileList | null) => {
    const f = files?.[0];
    if (f) onSelectFile(f);
  };

  return (
    <>
      <input
        ref={inputRef}
        type="file"
        accept="image/png,image/jpeg,image/webp"
        style={{ display: "none" }}
        onChange={(e) => {
          handleFiles(e.target.files);
          e.target.value = "";
        }}
      />
      {imageSrc ? (
        <div
          className={`${styles.previewFrame} ${compact ? styles.previewFrameCompact : ""} ${
            mini ? styles.previewFrameMini : ""
          }`}
        >
          <img
            src={imageSrc}
            alt={placeholder}
            className={styles.previewImg}
            onClick={() => onPreview?.(imageSrc)}
            style={onPreview ? { cursor: "zoom-in" } : undefined}
          />
          <div className={styles.previewToolbar}>
            {onPreview && (
              <button
                type="button"
                className={styles.iconBtn}
                title="Xem lớn"
                onClick={() => onPreview(imageSrc)}
              >
                <Eye size={14} />
              </button>
            )}
            <button
              type="button"
              className={styles.iconBtn}
              title="Đổi ảnh"
              onClick={() => inputRef.current?.click()}
            >
              <Upload size={14} />
            </button>
            <button
              type="button"
              className={`${styles.iconBtn} ${styles.iconBtnDanger}`}
              title="Xóa ảnh"
              onClick={onClear}
            >
              <X size={14} />
            </button>
          </div>
        </div>
      ) : (
        <div
          className={`${styles.dropzone} ${compact ? styles.dropzoneCompact : ""} ${
            mini ? styles.dropzoneMini : ""
          } ${dragging ? styles.dropzoneDragging : ""}`}
          onClick={() => inputRef.current?.click()}
          onDragOver={(e) => {
            e.preventDefault();
            setDragging(true);
          }}
          onDragLeave={() => setDragging(false)}
          onDrop={(e) => {
            e.preventDefault();
            setDragging(false);
            handleFiles(e.dataTransfer.files);
          }}
        >
          <ImagePlus size={mini ? 18 : 24} className={styles.dropzoneIcon} />
          <div className={styles.dropzoneText}>{placeholder}</div>
          {subPlaceholder && <div className={styles.dropzoneSub}>{subPlaceholder}</div>}
        </div>
      )}
    </>
  );
}

export default function FashionStudioPanel({ onNotify, onDataChanged }: FashionStudioPanelProps) {
  // Config & Multi-Vendor CLI Status
  const [config, setConfig] = useState<StudioConfigResponse | null>(null);
  const [selectedProviderId, setSelectedProviderId] = useState("");
  const [selectedModel, setSelectedModel] = useState("");
  const [conceptCount, setConceptCount] = useState<number>(2);
  const [saveDeptId, setSaveDeptId] = useState("orch-thiet-ke");
  const [sessionTitle, setSessionTitle] = useState("");
  const [activePresetId, setActivePresetId] = useState<string>("");

  const activeProvider = useMemo<StudioCliProviderOption | null>(() => {
    const list = config?.providers || [];
    if (list.length === 0) return null;
    return (
      list.find((p) => p.id === selectedProviderId) ||
      list.find((p) => p.id === config?.default_provider_id) ||
      list.find((p) => p.status_ok) ||
      list[0]
    );
  }, [config?.providers, config?.default_provider_id, selectedProviderId]);

  const activeProviderModels = useMemo(() => {
    return activeProvider?.models || [];
  }, [activeProvider]);

  // Module 1 & 2 Image Inputs (Card 3 supports up to 8 model photos!)
  const [originalModelImage, setOriginalModelImage] = useState<string | null>(null);
  const [separatedOutfitImage, setSeparatedOutfitImage] = useState<string | null>(null);
  const [separatedAssetMeta, setSeparatedAssetMeta] = useState<StudioOutputImage | null>(null);
  const [newModelImages, setNewModelImages] = useState<string[]>([]);
  const [newModelDragging, setNewModelDragging] = useState(false);
  const newModelInputRef = useRef<HTMLInputElement>(null);
  const [savingAll, setSavingAll] = useState(false);
  const [customizations, setCustomizations] = useState<StudioCustomizations>({
    ...DEFAULT_STUDIO_CUSTOMIZATIONS,
  });

  // Accordions & Search filters
  const [openAccordions, setOpenAccordions] = useState<Record<string, boolean>>({
    material: true,
    scene: false,
    composition: false,
    pose: false,
    appearance: false,
    accessories: false,
    quality: false,
  });
  const [optionSearch, setOptionSearch] = useState<Record<string, string>>({});

  // Running CLI Jobs
  const [sepJob, setSepJob] = useState<StudioJobRecord | null>(null);
  const [shootJob, setShootJob] = useState<StudioJobRecord | null>(null);
  const [sepElapsed, setSepElapsed] = useState(0);
  const [shootElapsed, setShootElapsed] = useState(0);
  const [sepError, setSepError] = useState<string | null>(null);
  const [shootError, setShootError] = useState<string | null>(null);

  // Results & History
  const [generatedConcepts, setGeneratedConcepts] = useState<StudioOutputImage[]>([]);
  const [savingAssetId, setSavingAssetId] = useState<string | null>(null);
  const [historyItems, setHistoryItems] = useState<StudioHistoryEntry[]>([]);
  const [historyFilter, setHistoryFilter] = useState<"all" | "separate" | "generate">("all");

  // Lightbox
  const [lightboxList, setLightboxList] = useState<Array<{ src: string; label: string }>>([]);
  const [lightboxIndex, setLightboxIndex] = useState<number>(-1);

  const isSeparating = sepJob?.status === "QUEUED" || sepJob?.status === "RUNNING";
  const isShooting = shootJob?.status === "QUEUED" || shootJob?.status === "RUNNING";

  const loadConfigAndHistory = useCallback(async () => {
    try {
      const [cfgRes, histRes] = await Promise.all([
        fetch("/api/studio/config", { cache: "no-store" }).then((r) => r.json()),
        fetch("/api/studio/history", { cache: "no-store" }).then((r) => r.json()),
      ]);
      if (cfgRes?.ok) {
        setConfig(cfgRes);
        const providersList: StudioCliProviderOption[] = Array.isArray(cfgRes.providers) ? cfgRes.providers : [];
        const defProv =
          providersList.find((p) => p.id === cfgRes.default_provider_id && p.status_ok) ||
          providersList.find((p) => p.status_ok) ||
          providersList[0];
        if (defProv) {
          setSelectedProviderId((prev) => prev || defProv.id);
          setSelectedModel((prev) => prev || defProv.default_model || cfgRes.default_model || "");
        } else if (cfgRes.default_model) {
          setSelectedModel((prev) => prev || cfgRes.default_model);
        }
        if (Array.isArray(cfgRes.departments) && cfgRes.departments.length > 0) {
          const pref =
            cfgRes.departments.find((d: any) => d.id === "orch-thiet-ke") ||
            cfgRes.departments.find((d: any) => d.id === "orch-marketing") ||
            cfgRes.departments[0];
          if (pref?.id) setSaveDeptId((prev) => prev || pref.id);
        }
        // Recover any currently running studio job after F5!
        const runningSep = (cfgRes.recent_jobs || []).find(
          (j: StudioJobRecord) => j.kind === "separate" && (j.status === "RUNNING" || j.status === "QUEUED")
        );
        const runningShoot = (cfgRes.recent_jobs || []).find(
          (j: StudioJobRecord) => j.kind === "generate" && (j.status === "RUNNING" || j.status === "QUEUED")
        );
        if (runningSep) setSepJob(runningSep);
        if (runningShoot) setShootJob(runningShoot);
      }
      if (histRes?.ok && Array.isArray(histRes.items)) {
        setHistoryItems(histRes.items);
      }
    } catch {}
  }, []);

  useEffect(() => {
    loadConfigAndHistory();
  }, [loadConfigAndHistory]);

  // Poll Module 1 (Separate Outfit) Job
  useEffect(() => {
    if (!sepJob || (sepJob.status !== "QUEUED" && sepJob.status !== "RUNNING")) return;
    const t0 = Date.now();
    const tickTimer = setInterval(() => {
      setSepElapsed(Math.floor((Date.now() - t0) / 1000));
    }, 1000);
    const pollTimer = setInterval(async () => {
      try {
        const res = await fetch(`/api/studio/jobs?job_id=${encodeURIComponent(sepJob.job_id)}`, {
          cache: "no-store",
        }).then((r) => r.json());
        if (!res?.ok || !res.job) return;
        const j: StudioJobRecord = res.job;
        setSepJob(j);
        if (j.status === "COMPLETED") {
          const out = j.outputs?.[0] || null;
          if (out) {
            setSeparatedOutfitImage(out.url);
            setSeparatedAssetMeta(out);
            onNotify?.("Đã tách trang phục thành công qua Agent CLI!");
          }
          loadConfigAndHistory();
        } else if (j.status === "FAILED") {
          setSepError(j.error || "Tách trang phục thất bại.");
          onNotify?.(j.error || "Tách trang phục thất bại.", true);
        } else if (j.status === "CANCELLED") {
          onNotify?.("Đã hủy phiên tách trang phục.");
        }
      } catch {}
    }, 2200);
    return () => {
      clearInterval(tickTimer);
      clearInterval(pollTimer);
    };
  }, [sepJob?.job_id, sepJob?.status, loadConfigAndHistory, onNotify]);

  // Poll Module 2 (Virtual Photoshoot) Job
  useEffect(() => {
    if (!shootJob || (shootJob.status !== "QUEUED" && shootJob.status !== "RUNNING")) return;
    const t0 = Date.now();
    const tickTimer = setInterval(() => {
      setShootElapsed(Math.floor((Date.now() - t0) / 1000));
    }, 1000);
    const pollTimer = setInterval(async () => {
      try {
        const res = await fetch(`/api/studio/jobs?job_id=${encodeURIComponent(shootJob.job_id)}`, {
          cache: "no-store",
        }).then((r) => r.json());
        if (!res?.ok || !res.job) return;
        const j: StudioJobRecord = res.job;
        setShootJob(j);
        if (Array.isArray(j.outputs) && j.outputs.length > 0) {
          setGeneratedConcepts(j.outputs);
        }
        if (j.status === "COMPLETED") {
          onNotify?.(`Chụp Studio hoàn tất (${j.outputs?.length || 0} ảnh · Agent CLI)!`);
          loadConfigAndHistory();
        } else if (j.status === "FAILED") {
          setShootError(j.error || "Chụp Studio thất bại.");
          onNotify?.(j.error || "Chụp Studio thất bại.", true);
        } else if (j.status === "CANCELLED") {
          onNotify?.("Đã hủy phiên chụp Studio.");
        }
      } catch {}
    }, 2400);
    return () => {
      clearInterval(tickTimer);
      clearInterval(pollTimer);
    };
  }, [shootJob?.job_id, shootJob?.status, loadConfigAndHistory, onNotify]);

  // Lightbox keyboard navigation
  useEffect(() => {
    if (lightboxIndex < 0) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setLightboxIndex(-1);
      else if (e.key === "ArrowRight" && lightboxList.length > 1) {
        setLightboxIndex((i) => (i + 1) % lightboxList.length);
      } else if (e.key === "ArrowLeft" && lightboxList.length > 1) {
        setLightboxIndex((i) => (i - 1 + lightboxList.length) % lightboxList.length);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [lightboxIndex, lightboxList.length]);

  const openLightboxSingle = (src: string, label = "Xem trước ảnh Studio") => {
    setLightboxList([{ src, label }]);
    setLightboxIndex(0);
  };

  const openLightboxGallery = (items: Array<{ src: string; label: string }>, startIndex: number) => {
    setLightboxList(items);
    setLightboxIndex(startIndex);
  };

  const setCustomizationField = useCallback(
    <K extends keyof StudioCustomizations>(field: K, value: StudioCustomizations[K]) => {
      setActivePresetId("");
      setCustomizations((prev) => ({ ...prev, [field]: value }));
    },
    []
  );

  const toggleMultiOption = useCallback((field: keyof StudioCustomizations, key: string) => {
    setActivePresetId("");
    setCustomizations((prev) => {
      const current = Array.isArray(prev[field]) ? (prev[field] as string[]) : [];
      if (key === "none") {
        return { ...prev, [field]: ["none"] };
      }
      const withoutNone = current.filter((x) => x !== "none");
      const exists = withoutNone.includes(key);
      const next = exists ? withoutNone.filter((x) => x !== key) : [...withoutNone, key];
      return { ...prev, [field]: next.length > 0 ? next : ["none"] };
    });
  }, []);

  const handleApplyPreset = (presetId: string) => {
    const preset = MINH_CHAU_STUDIO_PRESETS.find((p) => p.id === presetId);
    if (!preset) return;
    setActivePresetId(presetId);
    setCustomizations((prev) => ({
      ...DEFAULT_STUDIO_CUSTOMIZATIONS,
      materialImage: prev.materialImage,
      changeColor: prev.changeColor,
      backgroundImage: prev.backgroundImage,
      prompt: prev.prompt,
      ...preset.patch,
    }));
    onNotify?.(`Đã áp dụng cấu hình nhanh: ${preset.name}`);
  };

  const handleResetAllCustomizations = () => {
    setActivePresetId("");
    setCustomizations({ ...DEFAULT_STUDIO_CUSTOMIZATIONS });
    onNotify?.("Đã đặt lại toàn bộ thông số Studio về mặc định.");
  };

  const handleUploadFile = async (
    file: File,
    setter: (dataUrl: string) => void,
    clearMeta?: () => void
  ) => {
    try {
      const dataUrl = await readUploadImageAsDataUrl(file, false);
      setter(dataUrl);
      clearMeta?.();
    } catch (err) {
      onNotify?.(err instanceof Error ? err.message : "Không thể đọc ảnh tải lên.", true);
    }
  };

  const handleAddNewModelFiles = async (fileList: FileList | File[] | null) => {
    if (!fileList || fileList.length === 0) return;
    const remainingSlots = MAX_NEW_MODEL_IMAGES - newModelImages.length;
    if (remainingSlots <= 0) {
      onNotify?.(`Đã đủ tối đa ${MAX_NEW_MODEL_IMAGES} ảnh Người Mẫu Mới. Hãy xóa bớt trước khi thêm.`, true);
      return;
    }
    const filesArr = Array.from(fileList).slice(0, remainingSlots);
    const skippedCount = fileList.length - filesArr.length;
    const loaded: string[] = [];
    for (const f of filesArr) {
      try {
        const url = await readUploadImageAsDataUrl(f, true);
        loaded.push(url);
      } catch (err) {
        onNotify?.(err instanceof Error ? err.message : `Bỏ qua tệp không hợp lệ: ${f.name}`, true);
      }
    }
    if (loaded.length === 0) return;
    const nextTotal = Math.min(MAX_NEW_MODEL_IMAGES, newModelImages.length + loaded.length);
    setNewModelImages((prev) => [...prev, ...loaded].slice(0, MAX_NEW_MODEL_IMAGES));
    if (nextTotal >= 2) {
      setConceptCount(nextTotal);
    }
    if (skippedCount > 0) {
      onNotify?.(
        `Đã thêm ${loaded.length} ảnh (đạt giới hạn ${MAX_NEW_MODEL_IMAGES} ảnh, bỏ qua ${skippedCount} ảnh dư).`
      );
    } else {
      onNotify?.(`Đã thêm ${loaded.length} ảnh vào Người Mẫu Mới (${nextTotal}/${MAX_NEW_MODEL_IMAGES} ảnh).`);
    }
  };

  const handleAppendSingleToNewModels = (src: string, sourceNote: string) => {
    if (!src) return;
    setNewModelImages((prev) => {
      if (prev.includes(src)) {
        onNotify?.("Ảnh này đã có trong danh sách Người Mẫu Mới.");
        return prev;
      }
      if (prev.length >= MAX_NEW_MODEL_IMAGES) {
        onNotify?.(`Danh sách Người Mẫu Mới đã đủ ${MAX_NEW_MODEL_IMAGES} ảnh.`, true);
        return prev;
      }
      const next = [...prev, src];
      if (next.length >= 2) setConceptCount(next.length);
      onNotify?.(`${sourceNote} (${next.length}/${MAX_NEW_MODEL_IMAGES} ảnh).`);
      return next;
    });
  };

  // Module 1: Trigger Separate Outfit via selected CLI Provider + Model
  const handleSeparateOutfit = async () => {
    if (!originalModelImage || isSeparating) return;
    setSepError(null);
    setSepElapsed(0);
    try {
      const res = await fetch("/api/studio/separate", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          image: originalModelImage,
          provider_id: activeProvider?.id || selectedProviderId || undefined,
          model: selectedModel || activeProvider?.default_model || undefined,
        }),
      }).then((r) => r.json());
      if (!res?.ok || !res.job) {
        setSepError(res?.error || "Không khởi chạy được Agent CLI tách trang phục.");
        onNotify?.(res?.error || "Lỗi tách trang phục.", true);
        return;
      }
      setSepJob(res.job);
    } catch (err) {
      const msg = err instanceof Error ? err.message : "Lỗi kết nối máy chủ Studio.";
      setSepError(msg);
      onNotify?.(msg, true);
    }
  };

  // Module 2: Trigger Virtual Photoshoot & Try-On via selected CLI Provider + Model (up to 8 models / 8 outputs)
  const handleGenerateConcepts = async () => {
    if ((!originalModelImage && newModelImages.length === 0) || isShooting) {
      onNotify?.("Vui lòng tải lên ít nhất 1 ảnh Người Mẫu Gốc hoặc Người Mẫu Mới.", true);
      return;
    }
    setShootError(null);
    setShootElapsed(0);
    setGeneratedConcepts([]);
    try {
      const res = await fetch("/api/studio/generate", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          originalModelImage,
          separatedOutfitImage,
          newModelImage: newModelImages[0] || null,
          newModelImages,
          customizations,
          conceptCount,
          provider_id: activeProvider?.id || selectedProviderId || undefined,
          model: selectedModel || activeProvider?.default_model || undefined,
          sessionTitle: sessionTitle.trim() || undefined,
        }),
      }).then((r) => r.json());
      if (!res?.ok || !res.job) {
        setShootError(res?.error || "Không khởi chạy được Agent CLI chụp Studio.");
        onNotify?.(res?.error || "Lỗi chụp Studio.", true);
        return;
      }
      setShootJob(res.job);
    } catch (err) {
      const msg = err instanceof Error ? err.message : "Lỗi kết nối máy chủ Studio.";
      setShootError(msg);
      onNotify?.(msg, true);
    }
  };

  const handleCancelJob = async (jobId: string, kind: "separate" | "generate") => {
    try {
      await fetch("/api/studio/jobs", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "cancel", job_id: jobId }),
      });
      if (kind === "separate") {
        setSepJob((prev) => (prev ? { ...prev, status: "CANCELLED", stage_message: "Đã hủy." } : null));
      } else {
        setShootJob((prev) => (prev ? { ...prev, status: "CANCELLED", stage_message: "Đã hủy." } : null));
      }
      onNotify?.("Đã dừng tiến trình Agent CLI Studio.");
    } catch {}
  };

  const handleSaveToBusinessData = async (asset: StudioOutputImage, customPrefix?: string) => {
    setSavingAssetId(asset.id);
    try {
      const title =
        [sessionTitle.trim(), customPrefix || asset.style_id || "StudioLookbook"]
          .filter(Boolean)
          .join("_") || "StudioLookbook";
      const res = await fetch("/api/studio/save", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          asset_file: asset.asset_file,
          title,
          department_id: saveDeptId,
          copy_to_dept_san_pham: true,
        }),
      }).then((r) => r.json());
      if (!res?.ok) {
        onNotify?.(res?.error || "Không lưu được ảnh vào Kho Doanh Nghiệp.", true);
        return;
      }
      setGeneratedConcepts((prev) =>
        prev.map((c) => (c.id === asset.id ? { ...c, saved_business_path: res.relative_path } : c))
      );
      if (separatedAssetMeta?.id === asset.id) {
        setSeparatedAssetMeta((prev) => (prev ? { ...prev, saved_business_path: res.relative_path } : null));
      }
      onNotify?.(`Đã lưu chuẩn luật cứng: ${res.filename}`);
      loadConfigAndHistory();
      onDataChanged?.();
    } catch (err) {
      onNotify?.(err instanceof Error ? err.message : "Lỗi lưu vào Kho Doanh Nghiệp.", true);
    } finally {
      setSavingAssetId(null);
    }
  };

  const handleSaveAllToBusinessData = async () => {
    const unsaved = generatedConcepts.filter((c) => !c.saved_business_path);
    if (unsaved.length === 0 || savingAll) return;
    setSavingAll(true);
    let savedOk = 0;
    try {
      for (let i = 0; i < unsaved.length; i++) {
        const asset = unsaved[i];
        const title =
          [sessionTitle.trim(), `Anh${asset.shot_index || i + 1}_${asset.style_id || "Studio"}`]
            .filter(Boolean)
            .join("_") || `StudioLookbook_${i + 1}`;
        const res = await fetch("/api/studio/save", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            asset_file: asset.asset_file,
            title,
            department_id: saveDeptId,
            copy_to_dept_san_pham: true,
          }),
        }).then((r) => r.json());
        if (res?.ok) {
          savedOk++;
          setGeneratedConcepts((prev) =>
            prev.map((c) => (c.id === asset.id ? { ...c, saved_business_path: res.relative_path } : c))
          );
        }
      }
      onNotify?.(`Đã lưu ${savedOk}/${unsaved.length} ảnh vào Kho Doanh Nghiệp (BUSINESS DATA/OUT).`);
      loadConfigAndHistory();
      onDataChanged?.();
    } catch (err) {
      onNotify?.(err instanceof Error ? err.message : "Lỗi lưu hàng loạt vào Kho DN.", true);
    } finally {
      setSavingAll(false);
    }
  };

  const handleDeleteHistory = async (id: string) => {
    try {
      const res = await fetch(`/api/studio/history?id=${encodeURIComponent(id)}`, {
        method: "DELETE",
      }).then((r) => r.json());
      if (res?.ok) {
        setHistoryItems((prev) => prev.filter((x) => x.id !== id));
        onNotify?.("Đã xóa phiên khỏi Thư viện Studio.");
      }
    } catch {}
  };

  // Compute active badge counts per accordion
  const accordionActiveCounts = useMemo(() => {
    const counts: Record<string, number> = {};
    for (const grp of ACCORDION_GROUPS) {
      let c = 0;
      if (grp.id === "material") {
        if (customizations.materialImage) c++;
        if (customizations.changeColor) c++;
      }
      if (grp.id === "scene" && customizations.backgroundImage) {
        c++;
      }
      for (const cid of grp.controlIds) {
        const val = customizations[cid];
        if (Array.isArray(val)) {
          c += val.filter((x) => x && x !== "none").length;
        } else if (typeof val === "string" && val && val !== "none" && val !== "default") {
          c++;
        }
      }
      counts[grp.id] = c;
    }
    return counts;
  }, [customizations]);

  const shootModeLabel = useMemo(() => {
    if (newModelImages.length > 1 && separatedOutfitImage) {
      return `Thử đồ hàng loạt ${newModelImages.length} ảnh Mẫu Mới → ${conceptCount} ảnh (Khóa mặt 100%)`;
    }
    if (newModelImages.length === 1 && separatedOutfitImage) {
      return `Thử đồ lên Mẫu Mới → ${conceptCount} ảnh (Khóa mặt 100% + Chuẩn form)`;
    }
    if (newModelImages.length > 1) {
      return `Chụp Studio ảo ${newModelImages.length} ảnh Mẫu Mới → ${conceptCount} ảnh`;
    }
    if (originalModelImage && separatedOutfitImage) {
      return `Chụp lại Mẫu Gốc + Trang Phục Đã Tách → ${conceptCount} ảnh`;
    }
    if (newModelImages.length === 1 || originalModelImage) {
      return `Chụp Ảnh Studio Ảo & Biến Tấu Bối Cảnh → ${conceptCount} ảnh`;
    }
    return "Tải lên Người Mẫu Gốc hoặc tối đa 8 ảnh Người Mẫu Mới để bắt đầu";
  }, [originalModelImage, separatedOutfitImage, newModelImages.length, conceptCount]);

  const filteredHistory = useMemo(() => {
    if (historyFilter === "all") return historyItems;
    return historyItems.filter((h) => h.kind === historyFilter);
  }, [historyItems, historyFilter]);

  const renderControlField = (controlId: keyof StudioCustomizations) => {
    const def = CONTROL_MAP[controlId];
    if (!def) return null;
    const isMulti = def.type === "multiple";
    const showSearch = def.options.length >= 16;
    const query = (optionSearch[controlId] || "").trim().toLowerCase();
    const visibleOptions = query
      ? def.options.filter(
          (o) => o.labelVi.toLowerCase().includes(query) || o.promptEn.toLowerCase().includes(query)
        )
      : def.options;

    const selectedSummary = isMulti
      ? ((customizations[controlId] as string[]) || [])
          .filter((k) => k && k !== "none")
          .map((k) => def.options.find((o) => o.key === k)?.labelVi || k)
          .slice(0, 2)
          .join(", ")
      : (() => {
          const v = String(customizations[controlId] || "");
          if (!v || v === "none" || v === "default") return "";
          return def.options.find((o) => o.key === v)?.labelVi || v;
        })();

    return (
      <div key={def.id} className={styles.controlField}>
        <div className={styles.controlFieldHead}>
          <span className={styles.controlLabel}>
            {def.labelVi} {isMulti ? "(chọn nhiều)" : ""}
            {selectedSummary ? (
              <span style={{ color: "var(--accent-blue)", fontWeight: 600, marginLeft: 6 }}>
                · {selectedSummary}
              </span>
            ) : null}
          </span>
          {showSearch && (
            <input
              type="text"
              className={styles.searchInput}
              placeholder={`Lọc ${def.options.length} mục...`}
              value={optionSearch[controlId] || ""}
              onChange={(e) => setOptionSearch((prev) => ({ ...prev, [controlId]: e.target.value }))}
            />
          )}
        </div>
        <div className={styles.pillWrap}>
          {visibleOptions.map((opt) => {
            const active = isMulti
              ? Array.isArray(customizations[controlId]) &&
                (customizations[controlId] as string[]).includes(opt.key)
              : customizations[controlId] === opt.key;
            return (
              <button
                key={opt.key}
                type="button"
                className={`${styles.optPill} ${active ? styles.optPillActive : ""}`}
                onClick={() =>
                  isMulti
                    ? toggleMultiOption(controlId, opt.key)
                    : setCustomizationField(controlId, opt.key as never)
                }
              >
                {opt.labelVi}
              </button>
            );
          })}
          {visibleOptions.length === 0 && (
            <span className={styles.cardHint}>Không khớp tùy chọn nào với &quot;{query}&quot;.</span>
          )}
        </div>
      </div>
    );
  };

  return (
    <div className={styles.studioRoot}>
      {/* TOP BAR: CLI STATUS + ENGINE + MINH CHÂU QUICK PRESETS */}
      <section className={styles.topBar}>
        <div className={styles.topBarRow}>
          <div className={styles.brandCluster}>
            <h2 className={styles.studioHeading}>
              <Camera size={17} />
              Studio Thời Trang AI · {config?.company_name || "Minh Châu"}
            </h2>
            <span
              className={`${styles.cliPill} ${
                config?.cli_ready ? styles.cliPillOk : config ? styles.cliPillErr : ""
              }`}
              title={activeProvider?.cli_path || config?.cli_path || "Multi-Vendor Agent CLI"}
            >
              <span className={config?.cli_ready ? styles.liveDot : styles.errDot} />
              {config
                ? config.cli_ready
                  ? `Agent CLI Trực Tiếp (${config.live_providers_count || 1} hãng · ${config.total_models_count || 0} models) · Không API Key`
                  : "Chưa tìm thấy CLI AI nào sẵn sàng"
                : "Đang quét các hãng Agent CLI..."}
            </span>
            {activeProvider && (
              <span className={styles.cliPill} title={activeProvider.name}>
                {activeProvider.capability_label}
              </span>
            )}
          </div>

          <div className={styles.engineControls}>
            <label className={styles.compactSelectWrap}>
              <span>Hãng AI (CLI):</span>
              <select
                className={styles.compactSelect}
                value={activeProvider?.id || selectedProviderId}
                onChange={(e) => {
                  const nextId = e.target.value;
                  setSelectedProviderId(nextId);
                  const found = (config?.providers || []).find((p) => p.id === nextId);
                  if (found) {
                    setSelectedModel(found.default_model || found.models[0]?.id || "");
                  }
                }}
                disabled={isSeparating || isShooting || !config?.providers?.length}
              >
                {(config?.providers || []).map((p) => (
                  <option key={p.id} value={p.id} disabled={!p.status_ok || !p.cli_installed}>
                    {p.short_name} · {p.models.length} models {p.status_ok ? "· LIVE" : "· Chưa sẵn sàng"}
                  </option>
                ))}
              </select>
            </label>

            <label className={styles.compactSelectWrap}>
              <span>Model AI:</span>
              <select
                className={styles.compactSelect}
                value={selectedModel || activeProvider?.default_model || ""}
                onChange={(e) => setSelectedModel(e.target.value)}
                disabled={isSeparating || isShooting || activeProviderModels.length === 0}
              >
                {activeProviderModels.map((m) => (
                  <option key={m.id} value={m.id}>
                    {m.label} ({m.id}){m.recommended ? " ★" : ""}
                  </option>
                ))}
              </select>
            </label>

            <label className={styles.compactSelectWrap}>
              <span>Số ảnh chụp:</span>
              <select
                className={styles.compactSelect}
                value={conceptCount}
                onChange={(e) => setConceptCount(Number(e.target.value))}
                disabled={isShooting}
              >
                <option value={1}>1 ảnh (Nhanh nhất)</option>
                <option value={2}>2 ảnh (Chuẩn Studio)</option>
                <option value={3}>3 ảnh</option>
                <option value={4}>4 ảnh (Đủ 4 phong cách)</option>
                <option value={5}>5 ảnh</option>
                <option value={6}>6 ảnh</option>
                <option value={7}>7 ảnh</option>
                <option value={8}>8 ảnh (Trọn bộ 8 mẫu / 8 góc)</option>
              </select>
            </label>

            {config?.departments && config.departments.length > 0 && (
              <label className={styles.compactSelectWrap}>
                <span>Lưu vào Phòng:</span>
                <select
                  className={styles.compactSelect}
                  value={saveDeptId}
                  onChange={(e) => setSaveDeptId(e.target.value)}
                >
                  {config.departments.map((d) => (
                    <option key={d.id} value={d.id}>
                      {d.name} ({d.code})
                    </option>
                  ))}
                </select>
              </label>
            )}
          </div>
        </div>

        <div className={styles.presetRow}>
          <span className={styles.presetLabel}>Preset nhanh:</span>
          {MINH_CHAU_STUDIO_PRESETS.map((p) => (
            <button
              key={p.id}
              type="button"
              className={`${styles.presetBtn} ${activePresetId === p.id ? styles.presetBtnActive : ""}`}
              title={p.subtitle}
              onClick={() => handleApplyPreset(p.id)}
            >
              {p.name}
            </button>
          ))}
          <button
            type="button"
            className={styles.presetBtnReset}
            onClick={handleResetAllCustomizations}
          >
            <RotateCcw size={12} /> Đặt lại
          </button>
        </div>
      </section>

      {/* MAIN 2-COLUMN WORKSPACE */}
      <div className={styles.workspaceGrid}>
        {/* LEFT COLUMN: MODULE 1 + MODULE 2 INPUTS & CONTROLS */}
        <div className={styles.colStack}>
          {/* ROW 1: MODULE 1 (ORIGINAL MODEL + SEPARATED OUTFIT) */}
          <div className={styles.uploadPairGrid}>
            {/* CARD 1: ORIGINAL MODEL */}
            <div className={styles.card}>
              <div className={styles.cardHead}>
                <h3 className={styles.cardTitle}>
                  <span className={styles.stepBadge}>1</span> Người Mẫu Gốc
                </h3>
                <span className={styles.cardHint}>Module 1</span>
              </div>

              <ImageUploadSlot
                imageSrc={originalModelImage}
                onSelectFile={(f) => handleUploadFile(f, setOriginalModelImage)}
                onClear={() => setOriginalModelImage(null)}
                onPreview={(src) => openLightboxSingle(src, "1. Người Mẫu Gốc")}
                placeholder="Tải ảnh Người Mẫu Gốc"
                subPlaceholder="Kéo thả hoặc nhấn chọn (PNG, JPG, WEBP)"
              />

              <div className={styles.actionRow}>
                {isSeparating && sepJob ? (
                  <button
                    type="button"
                    className={styles.dangerBtn}
                    style={{ flex: 1 }}
                    onClick={() => handleCancelJob(sepJob.job_id, "separate")}
                  >
                    <Square size={13} /> Dừng tách ({sepElapsed}s)
                  </button>
                ) : (
                  <button
                    type="button"
                    className={styles.primaryBtn}
                    disabled={!originalModelImage || !config?.cli_ready || isShooting}
                    onClick={handleSeparateOutfit}
                  >
                    <Scissors size={14} /> Tách Trang Phục
                  </button>
                )}

                <button
                  type="button"
                  className={styles.secondaryBtn}
                  disabled={!originalModelImage || isSeparating}
                  onClick={() => {
                    if (!originalModelImage) return;
                    handleAppendSingleToNewModels(originalModelImage, "Đã thêm Mẫu Gốc vào mục 3. Người Mẫu Mới");
                  }}
                >
                  <UserCheck size={13} /> Dùng làm mẫu mới
                </button>
              </div>
              {sepError && <div className={styles.errorBanner}>{sepError}</div>}
            </div>

            {/* CARD 2: SEPARATED OUTFIT */}
            <div className={styles.card}>
              <div className={styles.cardHead}>
                <h3 className={styles.cardTitle}>
                  <span className={styles.stepBadge}>2</span> Trang Phục Đã Tách
                </h3>
                <span className={styles.cardHint}>Nền studio sạch</span>
              </div>

              {isSeparating ? (
                <div className={styles.emptyState} style={{ minHeight: 230 }}>
                  <div className={styles.spinner} />
                  <div className={styles.progressTitle}>
                    {sepJob?.stage_message || "Agent CLI đang tách trang phục..."}
                  </div>
                  <div className={styles.progressSub}>Thời gian đã chạy: {sepElapsed}s · Không dùng API Key</div>
                </div>
              ) : (
                <ImageUploadSlot
                  imageSrc={separatedOutfitImage}
                  onSelectFile={(f) =>
                    handleUploadFile(f, setSeparatedOutfitImage, () => setSeparatedAssetMeta(null))
                  }
                  onClear={() => {
                    setSeparatedOutfitImage(null);
                    setSeparatedAssetMeta(null);
                  }}
                  onPreview={(src) => openLightboxSingle(src, "2. Trang Phục Đã Tách")}
                  placeholder="Hoặc tải trực tiếp ảnh Trang Phục"
                  subPlaceholder="Trang phục tách từ Bước 1 sẽ hiển thị tại đây"
                />
              )}

              <div className={styles.actionRow}>
                {separatedOutfitImage && (
                  <a
                    href={
                      separatedAssetMeta
                        ? `${separatedAssetMeta.url}&download=1`
                        : separatedOutfitImage
                    }
                    download="trang-phuc-da-tach.jpg"
                    className={styles.secondaryBtn}
                    style={{ flex: 1 }}
                  >
                    <Download size={13} /> Tải trang phục
                  </a>
                )}
                {separatedAssetMeta && (
                  <button
                    type="button"
                    className={separatedAssetMeta.saved_business_path ? styles.okBtn : styles.secondaryBtn}
                    disabled={savingAssetId === separatedAssetMeta.id}
                    onClick={() => handleSaveToBusinessData(separatedAssetMeta, "TrangPhucDaTach")}
                  >
                    {separatedAssetMeta.saved_business_path ? (
                      <>
                        <Check size={13} /> Đã lưu Kho
                      </>
                    ) : (
                      <>
                        <FolderCheck size={13} /> Lưu Kho DN
                      </>
                    )}
                  </button>
                )}
              </div>
            </div>
          </div>

          {/* ROW 2: CARD 3 — MULTI-PHOTO NEW MODELS (UP TO 8 IMAGES!) */}
          <div className={styles.card}>
            <div className={styles.cardHead}>
              <h3 className={styles.cardTitle}>
                <span className={styles.stepBadge}>3</span> Người Mẫu Mới (Chụp Thử Đồ — Module 2)
              </h3>
              <div style={{ display: "flex", alignItems: "center", gap: 6 }}>
                <span className={styles.activeCountBadge}>
                  {newModelImages.length}/{MAX_NEW_MODEL_IMAGES} ảnh
                </span>
                {newModelImages.length > 0 && (
                  <button
                    type="button"
                    className={styles.miniBtn}
                    onClick={() => {
                      setNewModelImages([]);
                      onNotify?.("Đã xóa toàn bộ ảnh Người Mẫu Mới.");
                    }}
                  >
                    <Trash2 size={11} /> Xóa hết
                  </button>
                )}
              </div>
            </div>

            <input
              ref={newModelInputRef}
              type="file"
              accept="image/png,image/jpeg,image/webp"
              multiple
              style={{ display: "none" }}
              onChange={(e) => {
                handleAddNewModelFiles(e.target.files);
                e.target.value = "";
              }}
            />

            {newModelImages.length === 0 ? (
              <div
                className={`${styles.dropzone} ${styles.dropzoneCompact} ${
                  newModelDragging ? styles.dropzoneDragging : ""
                }`}
                onClick={() => newModelInputRef.current?.click()}
                onDragOver={(e) => {
                  e.preventDefault();
                  setNewModelDragging(true);
                }}
                onDragLeave={() => setNewModelDragging(false)}
                onDrop={(e) => {
                  e.preventDefault();
                  setNewModelDragging(false);
                  handleAddNewModelFiles(e.dataTransfer.files);
                }}
              >
                <ImagePlus size={24} className={styles.dropzoneIcon} />
                <div className={styles.dropzoneText}>
                  Tải lên 1–{MAX_NEW_MODEL_IMAGES} ảnh Người Mẫu Mới (chọn nhiều ảnh cùng lúc)
                </div>
                <div className={styles.dropzoneSub}>
                  Tải 8 ảnh mẫu + Chọn 8 ảnh chụp → ghép thử đồ 1-1 khóa mặt 100% cho từng ảnh · Hỗ trợ kéo thả nhiều tệp
                </div>
              </div>
            ) : (
              <div
                className={styles.multiModelGrid}
                onDragOver={(e) => {
                  e.preventDefault();
                  setNewModelDragging(true);
                }}
                onDragLeave={() => setNewModelDragging(false)}
                onDrop={(e) => {
                  e.preventDefault();
                  setNewModelDragging(false);
                  handleAddNewModelFiles(e.dataTransfer.files);
                }}
              >
                {newModelImages.map((src, idx) => (
                  <div
                    key={`new-model-${idx}`}
                    className={styles.multiModelTile}
                    onClick={() =>
                      openLightboxGallery(
                        newModelImages.map((u, i) => ({ src: u, label: `Người Mẫu Mới #${i + 1}` })),
                        idx
                      )
                    }
                  >
                    <img src={src} alt={`Người Mẫu Mới #${idx + 1}`} className={styles.multiModelImg} />
                    <span className={styles.multiModelBadge}>#{idx + 1}</span>
                    <button
                      type="button"
                      className={styles.multiModelRemove}
                      title={`Xóa mẫu #${idx + 1}`}
                      onClick={(e) => {
                        e.stopPropagation();
                        setNewModelImages((prev) => prev.filter((_, i) => i !== idx));
                      }}
                    >
                      <X size={12} />
                    </button>
                  </div>
                ))}

                {newModelImages.length < MAX_NEW_MODEL_IMAGES && (
                  <button
                    type="button"
                    className={styles.multiModelAddTile}
                    onClick={() => newModelInputRef.current?.click()}
                  >
                    <ImagePlus size={18} />
                    <span>
                      + Thêm ảnh ({newModelImages.length}/{MAX_NEW_MODEL_IMAGES})
                    </span>
                  </button>
                )}
              </div>
            )}
          </div>

          {/* ROW 3: ADVANCED CUSTOMIZATIONS (FULL 26 CONTROLS) */}
          <div className={styles.card}>
            <div className={styles.cardHead}>
              <h3 className={styles.cardTitle}>
                <Layers size={15} /> Tùy Chỉnh Nâng Cao Studio (Đủ 26 nhóm thông số)
              </h3>
              <span className={styles.cardHint}>Tiếng Việt · Đầy đủ</span>
            </div>

            <div className={styles.accordionList}>
              {ACCORDION_GROUPS.map((grp) => {
                const isOpen = Boolean(openAccordions[grp.id]);
                const activeCount = accordionActiveCounts[grp.id] || 0;
                return (
                  <div key={grp.id} className={styles.accordionBox}>
                    <button
                      type="button"
                      className={styles.accordionHeader}
                      onClick={() => setOpenAccordions((prev) => ({ ...prev, [grp.id]: !prev[grp.id] }))}
                    >
                      <span className={styles.accordionLeft}>
                        <span>{grp.title}</span>
                        {activeCount > 0 && (
                          <span className={styles.activeCountBadge}>{activeCount} đang chọn</span>
                        )}
                      </span>
                      <ChevronDown
                        size={15}
                        style={{
                          transform: isOpen ? "rotate(180deg)" : "rotate(0deg)",
                          transition: "transform 0.16s ease",
                        }}
                      />
                    </button>

                    {isOpen && (
                      <div className={styles.accordionBody}>
                        {/* Special Material & Recolor widgets in Group 1 */}
                        {grp.id === "material" && (
                          <div className={styles.subGrid2}>
                            <div className={styles.controlField}>
                              <span className={styles.controlLabel}>Thay Chất Liệu Vải (Ảnh Mẫu Vải)</span>
                              <ImageUploadSlot
                                mini
                                imageSrc={customizations.materialImage}
                                onSelectFile={(f) =>
                                  handleUploadFile(f, (url) => setCustomizationField("materialImage", url))
                                }
                                onClear={() => setCustomizationField("materialImage", null)}
                                onPreview={(src) => openLightboxSingle(src, "Mẫu Vải Thay Thế")}
                                placeholder="Tải ảnh chất liệu / hoa văn vải"
                              />
                            </div>

                            <div className={styles.controlField}>
                              <span className={styles.controlLabel}>Đổi Màu Trang Phục</span>
                              <div className={styles.colorRow}>
                                <label className={styles.colorInputBox} title="Chọn màu bất kỳ">
                                  <input
                                    type="color"
                                    value={customizations.changeColor || "#EDE4D8"}
                                    onChange={(e) => setCustomizationField("changeColor", e.target.value)}
                                  />
                                </label>
                                <div className={styles.colorCodePill}>
                                  {hexToRgbLabel(customizations.changeColor)}
                                </div>
                                <button
                                  type="button"
                                  className={styles.secondaryBtn}
                                  style={{ height: 32 }}
                                  onClick={() => setCustomizationField("changeColor", null)}
                                >
                                  Không có
                                </button>
                              </div>
                              <div className={styles.swatchRow} title="Bảng màu Quiet Luxury Minh Châu">
                                {MINH_CHAU_COLOR_SWATCHES.map((sw) => (
                                  <button
                                    key={sw.hex}
                                    type="button"
                                    className={`${styles.swatchBtn} ${
                                      customizations.changeColor?.toUpperCase() === sw.hex.toUpperCase()
                                        ? styles.swatchBtnActive
                                        : ""
                                    }`}
                                    style={{ backgroundColor: sw.hex }}
                                    title={`${sw.name} (${sw.hex})`}
                                    onClick={() => setCustomizationField("changeColor", sw.hex)}
                                  />
                                ))}
                              </div>
                            </div>
                          </div>
                        )}

                        {/* Special Custom Background Upload in Scene group */}
                        {grp.id === "scene" && (
                          <div className={styles.controlField}>
                            <span className={styles.controlLabel}>
                              Tải Ảnh Nền Riêng (Showroom / Cửa Hàng / Studio — ưu tiên hơn Bối Cảnh chữ)
                            </span>
                            <ImageUploadSlot
                              mini
                              imageSrc={customizations.backgroundImage}
                              onSelectFile={(f) =>
                                handleUploadFile(f, (url) => setCustomizationField("backgroundImage", url))
                              }
                              onClear={() => setCustomizationField("backgroundImage", null)}
                              onPreview={(src) => openLightboxSingle(src, "Ảnh Nền Tùy Chỉnh")}
                              placeholder="Tải lên ảnh nền riêng của thương hiệu"
                            />
                          </div>
                        )}

                        {grp.controlIds.map((cid) => renderControlField(cid))}
                      </div>
                    )}
                  </div>
                );
              })}
            </div>

            {/* Session Title + Custom Prompt */}
            <div className={styles.subGrid2}>
              <div className={styles.controlField}>
                <label className={styles.controlLabel} htmlFor="studio-session-title">
                  Mã sản phẩm / Tên BST (dùng khi Lưu Kho DN)
                </label>
                <input
                  id="studio-session-title"
                  type="text"
                  className={styles.textInput}
                  placeholder="VD: MC2612_DamMidiIvory_BSTThuDong"
                  value={sessionTitle}
                  onChange={(e) => setSessionTitle(e.target.value)}
                />
              </div>
              <div className={styles.controlField}>
                <span className={styles.controlLabel}>Chế độ chụp hiện tại</span>
                <div className={styles.colorCodePill} style={{ fontFamily: "inherit", fontSize: 11.5 }}>
                  {shootModeLabel}
                </div>
              </div>
            </div>

            <div className={styles.controlField}>
              <label className={styles.controlLabel} htmlFor="studio-custom-prompt">
                Yêu Cầu Tùy Chỉnh Thêm (Prompt tự do)
              </label>
              <textarea
                id="studio-custom-prompt"
                className={styles.textArea}
                placeholder="VD: Giữ đúng chất liệu tweed ánh nhẹ, tạo dáng bước đi tự nhiên, ánh sáng ban ngày thanh lịch kiểu Quiet Luxury..."
                value={customizations.prompt}
                onChange={(e) => setCustomizationField("prompt", e.target.value)}
              />
            </div>

            {/* PRIMARY GENERATE CTA */}
            <div className={styles.actionRow}>
              {isShooting && shootJob ? (
                <button
                  type="button"
                  className={styles.dangerBtn}
                  style={{ width: "100%", height: 42, fontSize: 13 }}
                  onClick={() => handleCancelJob(shootJob.job_id, "generate")}
                >
                  <Square size={14} /> Dừng chụp Studio ({shootElapsed}s · {shootJob.completed_count}/{shootJob.concept_count} ảnh)
                </button>
              ) : (
                <button
                  type="button"
                  className={`${styles.primaryBtn} ${styles.generateHeroBtn}`}
                  disabled={(!originalModelImage && newModelImages.length === 0) || !config?.cli_ready || isSeparating}
                  onClick={handleGenerateConcepts}
                >
                  <Sparkles size={15} /> Chụp Ảnh Studio Ảo &amp; Thử Đồ ({conceptCount} ảnh ·{" "}
                  {activeProvider ? `${activeProvider.cli_command}/${selectedModel || activeProvider.default_model}` : "Agent CLI"})
                </button>
              )}
            </div>
          </div>
        </div>

        {/* RIGHT COLUMN: MODULE 2 RESULTS + PERSISTENT LIBRARY */}
        <div className={styles.colStack}>
          {/* CARD 4: GENERATED CONCEPTS */}
          <div className={styles.card}>
            <div className={styles.cardHead}>
              <h3 className={styles.cardTitle}>
                <span className={styles.stepBadge}>4</span> Ý Tưởng Studio Đã Tạo
              </h3>
              <div style={{ display: "flex", alignItems: "center", gap: 6 }}>
                {generatedConcepts.length > 0 && (
                  <span className={styles.cardHint}>{generatedConcepts.length}/{Math.max(generatedConcepts.length, shootJob?.concept_count || generatedConcepts.length)} ảnh</span>
                )}
                {generatedConcepts.length >= 2 && generatedConcepts.some((c) => !c.saved_business_path) && (
                  <button
                    type="button"
                    className={styles.okBtn}
                    disabled={savingAll}
                    onClick={handleSaveAllToBusinessData}
                  >
                    <FolderCheck size={12} /> {savingAll ? "Đang lưu..." : `Lưu tất cả (${generatedConcepts.filter((c) => !c.saved_business_path).length})`}
                  </button>
                )}
              </div>
            </div>

            {isShooting && shootJob && (
              <div className={styles.progressBox}>
                <div className={styles.progressLeft} style={{ flex: 1 }}>
                  <div className={styles.spinner} />
                  <div style={{ flex: 1, minWidth: 0 }}>
                    <div className={styles.progressTitle}>{shootJob.stage_message}</div>
                    <div className={styles.progressSub}>
                      Đã chạy {shootElapsed}s · Tiến độ {shootJob.completed_count}/{shootJob.concept_count} ảnh ·
                      Engine: {shootJob.cli_tool}/{shootJob.model} (ảnh xong hiện ngay bên dưới)
                    </div>
                    <div className={styles.progressBarTrack}>
                      <div
                        className={styles.progressBarFill}
                        style={{
                          width: `${Math.min(
                            100,
                            Math.max(6, Math.round((shootJob.completed_count / Math.max(1, shootJob.concept_count)) * 100))
                          )}%`,
                        }}
                      />
                    </div>
                  </div>
                </div>
                <button
                  type="button"
                  className={styles.dangerBtn}
                  onClick={() => handleCancelJob(shootJob.job_id, "generate")}
                >
                  Hủy
                </button>
              </div>
            )}

            {shootError && <div className={styles.errorBanner}>{shootError}</div>}

            {!isShooting && generatedConcepts.length === 0 && !shootError && (
              <div className={styles.emptyState}>
                <Shirt size={28} />
                <div style={{ fontWeight: 700, color: "var(--text-secondary)" }}>
                  Ảnh Studio &amp; Thử Đồ sẽ xuất hiện tại đây
                </div>
                <div>
                  1. Tải ảnh Người Mẫu Gốc → bấm <b>Tách Trang Phục</b> (hoặc tải thẳng ảnh sản phẩm).
                  <br />
                  2. Tải Người Mẫu Mới (nếu muốn đổi mẫu) + chọn bối cảnh → bấm <b>Chụp Ảnh Studio Ảo</b>.
                </div>
              </div>
            )}

            {generatedConcepts.length > 0 && (
              <div className={styles.resultsGrid}>
                {generatedConcepts.map((item, idx) => (
                  <div key={item.id} className={styles.conceptCard}>
                    <div
                      className={styles.conceptImgWrap}
                      onClick={() =>
                        openLightboxGallery(
                          generatedConcepts.map((g) => ({ src: g.url, label: g.label })),
                          idx
                        )
                      }
                    >
                      <img src={item.url} alt={item.label} className={styles.conceptImg} />
                    </div>
                    <div className={styles.conceptMeta}>
                      <div className={styles.conceptTitle} title={item.label}>
                        {item.label}
                      </div>
                      <div className={styles.conceptActions}>
                        <button
                          type="button"
                          className={styles.miniBtn}
                          onClick={() =>
                            openLightboxGallery(
                              generatedConcepts.map((g) => ({ src: g.url, label: g.label })),
                              idx
                            )
                          }
                        >
                          <Eye size={12} /> Xem
                        </button>
                        <a
                          href={`${item.url}&download=1`}
                          download={`${item.id}.jpg`}
                          className={styles.miniBtn}
                        >
                          <Download size={12} /> Tải
                        </a>
                        <button
                          type="button"
                          className={`${styles.miniBtn} ${
                            item.saved_business_path ? styles.miniBtnSaved : ""
                          }`}
                          disabled={savingAssetId === item.id}
                          onClick={() =>
                            handleSaveToBusinessData(item, `Concept${idx + 1}_${item.style_id || "Studio"}`)
                          }
                        >
                          {item.saved_business_path ? (
                            <>
                              <Check size={12} /> Đã lưu Kho
                            </>
                          ) : (
                            <>
                              <FolderCheck size={12} /> Lưu Kho DN
                            </>
                          )}
                        </button>
                        <button
                          type="button"
                          className={styles.miniBtn}
                          title="Thêm ảnh này vào mục 3. Người Mẫu Mới để chụp tiếp"
                          onClick={() => {
                            handleAppendSingleToNewModels(item.url, "Đã thêm ảnh kết quả vào mục 3. Người Mẫu Mới");
                          }}
                        >
                          <UserCheck size={12} /> Làm mẫu
                        </button>
                        <button
                          type="button"
                          className={styles.miniBtn}
                          title="Ẩn khỏi lưới hiện tại"
                          onClick={() =>
                            setGeneratedConcepts((prev) => prev.filter((x) => x.id !== item.id))
                          }
                        >
                          <Trash2 size={12} />
                        </button>
                      </div>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>

          {/* PERSISTENT STUDIO LIBRARY */}
          <div className={styles.card}>
            <div className={styles.cardHead}>
              <h3 className={styles.cardTitle}>
                <History size={15} /> Thư Viện Phiên Studio Đã Lưu ({historyItems.length})
              </h3>
              <div className={styles.historyFilterRow}>
                {(
                  [
                    ["all", "Tất cả"],
                    ["separate", "Đã tách"],
                    ["generate", "Ảnh Studio"],
                  ] as const
                ).map(([k, lbl]) => (
                  <button
                    key={k}
                    type="button"
                    className={`${styles.optPill} ${historyFilter === k ? styles.optPillActive : ""}`}
                    onClick={() => setHistoryFilter(k)}
                  >
                    {lbl}
                  </button>
                ))}
              </div>
            </div>

            {filteredHistory.length === 0 ? (
              <div className={styles.cardHint} style={{ padding: "12px 2px" }}>
                Chưa có phiên Studio nào trong thư viện. Mọi ảnh tách trang phục và ảnh chụp Studio đều tự động lưu
                trên máy chủ cục bộ để không bị mất khi F5.
              </div>
            ) : (
              <div className={styles.historyList}>
                {filteredHistory.map((entry) => (
                  <div key={entry.id} className={styles.historyItem}>
                    <div className={styles.historyThumbs}>
                      {entry.outputs.slice(0, 3).map((o, i) => (
                        <img
                          key={o.id}
                          src={o.url}
                          alt={o.label}
                          className={styles.historyThumb}
                          onClick={() =>
                            openLightboxGallery(
                              entry.outputs.map((x) => ({ src: x.url, label: `${entry.title} · ${x.label}` })),
                              i
                            )
                          }
                        />
                      ))}
                    </div>
                    <div className={styles.historyInfo}>
                      <div className={styles.historyTitle} title={entry.title}>
                        {entry.title}
                      </div>
                      <div className={styles.historySub}>
                        {entry.created_at} · {entry.model} · {entry.outputs.length} ảnh · {entry.summary}
                      </div>
                    </div>
                    <div className={styles.historyBtns}>
                      <button
                        type="button"
                        className={styles.miniBtn}
                        onClick={() => {
                          if (entry.kind === "separate" && entry.outputs[0]) {
                            setSeparatedOutfitImage(entry.outputs[0].url);
                            setSeparatedAssetMeta(entry.outputs[0]);
                            onNotify?.("Đã nạp lại trang phục đã tách vào Bước 2.");
                          } else {
                            setGeneratedConcepts(entry.outputs);
                            onNotify?.(`Đã mở lại ${entry.outputs.length} ảnh từ "${entry.title}".`);
                          }
                        }}
                      >
                        Mở lại
                      </button>
                      <button
                        type="button"
                        className={styles.miniBtn}
                        title="Xóa phiên này"
                        onClick={() => handleDeleteHistory(entry.id)}
                      >
                        <Trash2 size={12} />
                      </button>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>
      </div>

      {/* LIGHTBOX MODAL */}
      {lightboxIndex >= 0 && lightboxList[lightboxIndex] && (
        <div
          className={styles.lightboxBackdrop}
          role="dialog"
          aria-modal="true"
          onClick={() => setLightboxIndex(-1)}
        >
          <button
            type="button"
            className={styles.lightboxClose}
            aria-label="Đóng xem ảnh"
            onClick={() => setLightboxIndex(-1)}
          >
            <X size={20} />
          </button>

          {lightboxList.length > 1 && (
            <button
              type="button"
              className={`${styles.lightboxNavBtn} ${styles.lightboxPrev}`}
              aria-label="Ảnh trước"
              onClick={(e) => {
                e.stopPropagation();
                setLightboxIndex((i) => (i - 1 + lightboxList.length) % lightboxList.length);
              }}
            >
              <ChevronLeft size={22} />
            </button>
          )}

          <div className={styles.lightboxContent} onClick={(e) => e.stopPropagation()}>
            <img
              src={lightboxList[lightboxIndex].src}
              alt={lightboxList[lightboxIndex].label}
              className={styles.lightboxImg}
            />
            <div className={styles.lightboxBar}>
              <span>
                {lightboxList[lightboxIndex].label}
                {lightboxList.length > 1 ? ` (${lightboxIndex + 1}/${lightboxList.length})` : ""}
              </span>
              <a
                href={
                  lightboxList[lightboxIndex].src.startsWith("/api/studio/asset?")
                    ? `${lightboxList[lightboxIndex].src}&download=1`
                    : lightboxList[lightboxIndex].src
                }
                download="studio-image.jpg"
                className={styles.secondaryBtn}
              >
                <Download size={13} /> Tải ảnh gốc
              </a>
            </div>
          </div>

          {lightboxList.length > 1 && (
            <button
              type="button"
              className={`${styles.lightboxNavBtn} ${styles.lightboxNext}`}
              aria-label="Ảnh tiếp theo"
              onClick={(e) => {
                e.stopPropagation();
                setLightboxIndex((i) => (i + 1) % lightboxList.length);
              }}
            >
              <ChevronRight size={22} />
            </button>
          )}
        </div>
      )}
    </div>
  );
}
