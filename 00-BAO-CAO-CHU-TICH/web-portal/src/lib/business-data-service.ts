import fs from "fs";
import path from "path";
import { getCompanyConfig, getGroupRoot, readJsonSafe, writeJsonSafe } from "./corp-service";
import {
  getCompletedDeliverablesOverview,
  loadReadState,
  type DeliverableArtifact,
} from "./deliverables-service";
import { validateCompliantFileName } from "./rules-service";
import { buildReportSeoSlug } from "./seo-routes";
import { createCeoAssignment, type CeoAssignment } from "./work-service";

export type BusinessDataZone = "IN" | "OUT";
export type UploadSourceChannel = "tu-khung-chat" | "upload-truc-tiep";

export interface DataSyncSourceDef {
  slug: string;
  label: string;
  description: string;
}

export const DATA_SYNC_SOURCES: DataSyncSourceDef[] = [
  { slug: "shopee", label: "Shopee", description: "Đơn hàng, tồn kho sàn, doanh thu & đối soát Shopee" },
  { slug: "pancake", label: "Pancake CRM/POS", description: "Đơn chốt page, hội thoại khách hàng, thẻ phân loại Pancake" },
  { slug: "facebook", label: "Facebook Page", description: "Tin nhắn, bình luận, bài viết & tương tác Fanpage" },
  { slug: "tiktok", label: "TikTok Shop", description: "Đơn hàng TikTok Shop, livestream, affiliate & đánh giá" },
  { slug: "viettel-post", label: "Viettel Post", description: "Vận đơn, trạng thái giao hàng, đơn hoàn & đối soát COD" },
  { slug: "ga4", label: "Google Analytics (GA4)", description: "Lưu lượng web, hành vi chuyển đổi & phễu thương mại điện tử" },
  { slug: "meta-ads", label: "Meta Ads", description: "Chi tiêu quảng cáo, ROAS, CPA, chiến dịch & tệp khách hàng" },
  { slug: "khac", label: "Nguồn khác", description: "Webhook, API ERP, ngân hàng hoặc nguồn đồng bộ mở rộng" },
];

export interface BusinessDataFileItem {
  id: string;
  zone: BusinessDataZone;
  subfolder: string;
  scope_key: string;
  scope_label: string;
  source_origin: "tu-khung-chat" | "upload-truc-tiep" | "data-sync" | "ai-output" | "legacy";
  filename: string;
  relative_path: string;
  explorer_path: string; // e.g. "IN/chu-tich/tu-khung-chat/a.png"
  raw_url: string;
  download_url: string;
  seo_slug: string;
  seo_url: string;
  ext: string;
  category: "WORD" | "EXCEL" | "DATA" | "DOCUMENT" | "PDF" | "MEDIA" | "OTHER";
  is_image: boolean;
  is_editable_text: boolean;
  size_bytes: number;
  estimated_tokens: number;
  mtime_ms: number;
  updated_at: string;
  can_export_office: boolean;
  filename_compliant: boolean;
  is_read: boolean;
  updated_since_read: boolean;
  read_at: string | null;
}

export interface ExplorerTreeNode {
  path: string; // "" for BUSINESS DATA root, "IN", "IN/chu-tich", etc.
  name: string;
  label: string;
  zone: BusinessDataZone | "ROOT";
  kind: "root" | "zone" | "chung" | "chu-tich" | "data-sync" | "sync-source" | "department" | "source-channel" | "custom";
  department_id?: string;
  file_count: number;
  direct_file_count: number;
  total_bytes: number;
  protected: boolean;
  children: ExplorerTreeNode[];
}

export interface DepartmentDataScopeRule {
  department_id: string;
  department_code: string;
  department_name: string;
  folder_slug: string;
  in_folder: string;
  in_chat_folder: string;
  in_upload_folder: string;
  out_folder: string;
  shared_in_mode: "INDEX_ONLY" | "FULL_SUMMARY";
  chairman_in_access: boolean;
  allowed_sync_sources: string[];
  token_budget: number;
  rationale: string;
}

export interface ScopedAiContextResult {
  department_id: string;
  folder_slug: string;
  token_budget: number;
  estimated_tokens_used: number;
  total_corpus_tokens_estimate: number;
  estimated_tokens_saved: number;
  savings_pct: number;
  allowed_folders: string[];
  files_read: string[];
  context_text: string;
}

const BLOCKED_UPLOAD_EXTS = new Set([".exe", ".bat", ".cmd", ".ps1", ".vbs", ".msi", ".dll", ".sh", ".com", ".scr"]);
const EXPORTABLE_TEXT_EXTS = new Set([".md", ".json", ".jsonl", ".txt", ".log", ".csv", ".html", ".sql", ".yml", ".yaml", ".xml", ".tsv"]);
const EDITABLE_TEXT_EXTS = new Set([".md", ".json", ".jsonl", ".txt", ".log", ".csv", ".html", ".sql", ".yml", ".yaml", ".xml", ".tsv"]);
const IMAGE_EXTS = new Set([".png", ".jpg", ".jpeg", ".webp", ".gif", ".svg"]);
const NATIVE_OFFICE_EXTS = new Set([".docx", ".xlsx", ".doc", ".xls", ".pdf", ".pptx"]);
const SKIP_DIRS = new Set([".venv", "venv", "node_modules", "__pycache__", ".pytest_cache", ".git", ".next"]);
const SKIP_EXTS = new Set([".pyc", ".pyd", ".pyo", ".exe", ".dll", ".lock"]);

const DEPT_SLUG_OVERRIDES: Record<string, string> = {
  "orch-vp-chu-tich": "van-phong-chu-tich",
  "orch-ban-giam-sat": "ban-giam-sat",
  "orch-ceo": "tong-giam-doc-ceo",
  "orch-nhap-khau": "phong-nhap-khau",
  "orch-thiet-ke": "phong-thiet-ke",
  "orch-san-xuat": "phong-quan-ly-san-xuat",
  "orch-kho-dong-don": "phong-kho-dong-don",
  "orch-kinh-doanh-online": "phong-kinh-doanh-online",
  "orch-kinh-doanh": "phong-kinh-doanh",
  "orch-marketing": "phong-marketing",
  "orch-san-pham-cong-nghe": "khoi-cong-nghe-san-pham",
  "orch-tai-chinh": "phong-tai-chinh-ke-toan",
  "orch-nhan-su": "phong-nhan-su",
  "orch-van-hanh-ho-tro": "khoi-van-hanh-ho-tro",
  "orch-dau-tu-du-an": "ban-dau-tu-du-an",
};

function asciiSlug(input: string): string {
  return (input || "")
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/đ/g, "d")
    .replace(/Đ/g, "D")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 48);
}

export function getDepartmentDataSlug(dept: { id: string; code?: string; name?: string }): string {
  if (DEPT_SLUG_OVERRIDES[dept.id]) return DEPT_SLUG_OVERRIDES[dept.id];
  const fromName = asciiSlug(dept.name || dept.id);
  return fromName || asciiSlug(dept.id) || "phong-ban";
}

export function getDepartmentDataSlugById(deptId: string): string {
  if (deptId === "chu-tich" || deptId === "chairman") return "chu-tich";
  if (deptId === "chung" || deptId === "shared") return "chung";
  const cfg = getCompanyConfig();
  const found = (cfg.departments_registry || []).find((d: any) => d.id === deptId || d.code === deptId);
  if (found) return getDepartmentDataSlug(found);
  return DEPT_SLUG_OVERRIDES[deptId] || asciiSlug(deptId) || "phong-ban";
}

function formatDate(d: Date): string {
  const vn = new Date(d.getTime() + 7 * 60 * 60 * 1000);
  const p = (n: number) => String(n).padStart(2, "0");
  return `${vn.getUTCFullYear()}-${p(vn.getUTCMonth() + 1)}-${p(vn.getUTCDate())} ${p(vn.getUTCHours())}:${p(vn.getUTCMinutes())}`;
}

function nowFullStr(): string {
  const vn = new Date(Date.now() + 7 * 60 * 60 * 1000);
  const p = (n: number) => String(n).padStart(2, "0");
  return `${vn.getUTCFullYear()}-${p(vn.getUTCMonth() + 1)}-${p(vn.getUTCDate())} ${p(vn.getUTCHours())}:${p(vn.getUTCMinutes())}:${p(vn.getUTCSeconds())}`;
}

function classifyExt(ext: string): BusinessDataFileItem["category"] {
  if (ext === ".doc" || ext === ".docx") return "WORD";
  if (ext === ".xls" || ext === ".xlsx" || ext === ".csv" || ext === ".tsv") return "EXCEL";
  if (ext === ".json" || ext === ".jsonl" || ext === ".xml" || ext === ".sql" || ext === ".yml" || ext === ".yaml") return "DATA";
  if (ext === ".md" || ext === ".txt" || ext === ".html" || ext === ".log") return "DOCUMENT";
  if (ext === ".pdf" || ext === ".pptx") return "PDF";
  if ([".png", ".jpg", ".jpeg", ".webp", ".gif", ".svg", ".mp4", ".mp3"].includes(ext)) return "MEDIA";
  return "OTHER";
}

function estimateTokensForFile(ext: string, sizeBytes: number): number {
  if (IMAGE_EXTS.has(ext)) return 260; // Standard image vision tile cost
  if (EDITABLE_TEXT_EXTS.has(ext)) return Math.max(10, Math.round(sizeBytes / 4));
  if (NATIVE_OFFICE_EXTS.has(ext)) return Math.max(80, Math.round(sizeBytes / 18));
  return 0;
}

function sanitizeSegment(raw: string): string {
  return (raw || "")
    .replace(/[<>:"/\\|?*\u0000-\u001F]/g, "_")
    .replace(/\.\./g, "")
    .trim();
}

export function normalizeExplorerPath(raw: string): string {
  return (raw || "")
    .replace(/\\/g, "/")
    .replace(/^BUSINESS DATA\/?/i, "")
    .replace(/^\/+|\/+$/g, "")
    .split("/")
    .map((s) => sanitizeSegment(s))
    .filter((s) => s && s !== "." && s !== "..")
    .join("/");
}

/**
 * Resolve any explorer-relative or root-relative path strictly inside BUSINESS DATA/.
 */
export function resolveBusinessPathSafe(inputPath: string): {
  baseDir: string;
  absPath: string;
  explorerPath: string;
  relativePath: string;
} {
  const root = path.resolve(getGroupRoot());
  const baseDir = path.resolve(root, "BUSINESS DATA");
  fs.mkdirSync(baseDir, { recursive: true });

  const clean = normalizeExplorerPath(inputPath);
  const absPath = clean ? path.resolve(baseDir, ...clean.split("/")) : baseDir;
  if (absPath !== baseDir && !absPath.startsWith(baseDir + path.sep)) {
    throw new Error("Đường dẫn vượt ra ngoài kho BUSINESS DATA.");
  }
  return {
    baseDir,
    absPath,
    explorerPath: clean,
    relativePath: clean ? `BUSINESS DATA/${clean}` : "BUSINESS DATA",
  };
}

function buildProtectedPathSet(): Set<string> {
  const cfg = getCompanyConfig();
  const protectedSet = new Set<string>([
    "",
    "IN",
    "OUT",
    "IN/chung",
    "IN/chung/tu-khung-chat",
    "IN/chung/upload-truc-tiep",
    "OUT/chung",
    "IN/chu-tich",
    "IN/chu-tich/tu-khung-chat",
    "IN/chu-tich/upload-truc-tiep",
    "OUT/chu-tich",
    "IN/data-sync",
    "OUT/data-sync",
  ]);
  for (const src of DATA_SYNC_SOURCES) {
    protectedSet.add(`IN/data-sync/${src.slug}`);
    protectedSet.add(`OUT/data-sync/${src.slug}`);
  }
  for (const d of cfg.departments_registry || []) {
    const slug = getDepartmentDataSlug(d);
    protectedSet.add(`IN/${slug}`);
    protectedSet.add(`IN/${slug}/tu-khung-chat`);
    protectedSet.add(`IN/${slug}/upload-truc-tiep`);
    protectedSet.add(`OUT/${slug}`);
  }
  return protectedSet;
}

/**
 * Auto-provision the scientific multi-scope folder hierarchy inside BUSINESS DATA/IN & OUT.
 * NEVER modifies or deletes any existing user files!
 */
export function ensureStructuredBusinessDataDirs(): {
  baseDir: string;
  inDir: string;
  outDir: string;
  deptSlugs: Array<{ department_id: string; code: string; name: string; slug: string }>;
} {
  const root = getGroupRoot();
  const baseDir = path.join(root, "BUSINESS DATA");
  const inDir = path.join(baseDir, "IN");
  const outDir = path.join(baseDir, "OUT");

  const cfg = getCompanyConfig();
  const depts: Array<{ department_id: string; code: string; name: string; slug: string }> = (
    cfg.departments_registry || []
  ).map((d: any) => ({
    department_id: String(d.id || ""),
    code: String(d.code || ""),
    name: String(d.name || d.id || ""),
    slug: getDepartmentDataSlug(d),
  }));

  const dirsToCreate: string[] = [
    inDir,
    outDir,
    // Chung (Shared Corporate)
    path.join(inDir, "chung", "tu-khung-chat"),
    path.join(inDir, "chung", "upload-truc-tiep"),
    path.join(outDir, "chung"),
    // Chu tich (Chairman)
    path.join(inDir, "chu-tich", "tu-khung-chat"),
    path.join(inDir, "chu-tich", "upload-truc-tiep"),
    path.join(outDir, "chu-tich"),
    // Data Sync sources
    ...DATA_SYNC_SOURCES.flatMap((s) => [
      path.join(inDir, "data-sync", s.slug),
      path.join(outDir, "data-sync", s.slug),
    ]),
    // Per-department IN (2 sources) & OUT
    ...depts.flatMap((d) => [
      path.join(inDir, d.slug, "tu-khung-chat"),
      path.join(inDir, d.slug, "upload-truc-tiep"),
      path.join(outDir, d.slug),
    ]),
  ];

  for (const dir of dirsToCreate) {
    if (!fs.existsSync(dir)) {
      fs.mkdirSync(dir, { recursive: true });
    }
  }

  return { baseDir, inDir, outDir, deptSlugs: depts };
}

/**
 * Scientific Token-Saver Data Scope Policy per department.
 * Ensures each AI Agent ONLY reads its own folder + strictly relevant Data Sync sources + compact shared index!
 */
export function getAiDataScopePolicy(): {
  schema_version: string;
  updated_at: string;
  principles: string[];
  sync_sources: DataSyncSourceDef[];
  departments: DepartmentDataScopeRule[];
} {
  const cfg = getCompanyConfig();
  const rules: DepartmentDataScopeRule[] = (cfg.departments_registry || []).map((d: any) => {
    const id = String(d.id || "");
    const slug = getDepartmentDataSlug(d);
    let allowedSync: string[] = [];
    let tokenBudget = 1800;
    let chairmanAccess = false;
    let sharedMode: "INDEX_ONLY" | "FULL_SUMMARY" = "INDEX_ONLY";
    let rationale = "Chỉ đọc kho riêng của phòng & mục lục tệp chung để tiết kiệm tối đa token.";

    if (id === "orch-ceo" || id === "orch-vp-chu-tich" || id === "orch-ban-giam-sat") {
      allowedSync = ["shopee", "pancake", "facebook", "tiktok", "viettel-post", "ga4", "meta-ads"];
      tokenBudget = 2200;
      chairmanAccess = true;
      sharedMode = "FULL_SUMMARY";
      rationale = "Điều phối/Giám sát cấp Tập đoàn: đọc IN/chu-tich, IN/chung & tóm tắt chỉ số (KHÔNG nạp tệp thô nặng).";
    } else if (id === "orch-marketing") {
      allowedSync = ["meta-ads", "facebook", "ga4", "tiktok"];
      tokenBudget = 2000;
      rationale = "Chỉ đọc IN/phong-marketing + Sync (Meta Ads, Facebook, GA4, TikTok). Chặn đọc sổ vải/xưởng/kho tránh đốt token.";
    } else if (id === "orch-kinh-doanh-online" || id === "orch-kinh-doanh") {
      allowedSync = ["shopee", "pancake", "tiktok", "facebook"];
      tokenBudget = 1900;
      rationale = "Chỉ đọc IN của phòng + Sync (Shopee, Pancake, TikTok, Facebook). Không đọc dữ liệu thiết kế/nhập khẩu thừa.";
    } else if (id === "orch-kho-dong-don") {
      allowedSync = ["viettel-post", "shopee", "pancake"];
      tokenBudget = 1700;
      rationale = "Chỉ đọc IN/phong-kho-dong-don + Sync (Viettel Post, Shopee, Pancake). Chặn đọc Ads/GA4.";
    } else if (id === "orch-tai-chinh") {
      allowedSync = ["shopee", "pancake", "viettel-post", "meta-ads", "tiktok"];
      tokenBudget = 2000;
      rationale = "Chỉ đọc IN/phong-tai-chinh-ke-toan + tổng hợp doanh thu/chi phí từ Sync 5 kênh.";
    } else if (id === "orch-thiet-ke") {
      allowedSync = [];
      tokenBudget = 1600;
      rationale = "Tập trung 100% vào IN/phong-thiet-ke (ảnh mẫu, thông số rập, BOM). KHÔNG nạp log Ads/vận đơn.";
    } else if (id === "orch-nhap-khau") {
      allowedSync = [];
      tokenBudget = 1600;
      rationale = "Tập trung 100% vào IN/phong-nhap-khau (bảng vải, phụ kiện, NCC). KHÔNG nạp log Ads/GA4.";
    } else if (id === "orch-san-xuat") {
      allowedSync = [];
      tokenBudget = 1700;
      rationale = "Tập trung vào IN/phong-quan-ly-san-xuat & bảng lệnh 6 xưởng SX. KHÔNG nạp log Marketing/GA4.";
    } else if (id === "orch-nhan-su") {
      allowedSync = [];
      tokenBudget = 1500;
      rationale = "Chỉ đọc IN/phong-nhan-su & sổ bộ nhân sự. Tiết kiệm >90% token.";
    } else if (id === "orch-san-pham-cong-nghe") {
      allowedSync = ["ga4", "shopee", "pancake", "facebook", "tiktok", "viettel-post", "meta-ads"];
      tokenBudget = 1800;
      rationale = "Kiểm tra schema & sức khỏe luồng đồng bộ (chỉ đọc metadata & mẫu nhỏ).";
    }

    return {
      department_id: id,
      department_code: d.code || "",
      department_name: d.name || id,
      folder_slug: slug,
      in_folder: `BUSINESS DATA/IN/${slug}`,
      in_chat_folder: `BUSINESS DATA/IN/${slug}/tu-khung-chat`,
      in_upload_folder: `BUSINESS DATA/IN/${slug}/upload-truc-tiep`,
      out_folder: `BUSINESS DATA/OUT/${slug}`,
      shared_in_mode: sharedMode,
      chairman_in_access: chairmanAccess,
      allowed_sync_sources: allowedSync,
      token_budget: tokenBudget,
      rationale,
    };
  });

  const policy = {
    schema_version: "2.0.0",
    updated_at: nowFullStr(),
    principles: [
      "Phân vùng cứng theo thư mục (Scope Isolation): Phòng ban chỉ đọc BUSINESS DATA/IN/<phong-minh>/ + nguồn Data Sync được cấp quyền.",
      "Tách rõ 2 nguồn nạp Cloud: tu-khung-chat/ (ảnh/file từ khung chat) và upload-truc-tiep/ (tải trực tiếp qua Web Explorer).",
      "Kho dùng chung (IN/chung/): AI chỉ đọc Mục lục gọn nhẹ (Index-Only) — chỉ mở nội dung chi tiết khi lệnh giao việc nhắc trực tiếp tới tên tệp.",
      "Cắt cứng trần Token (Hard Token Cap ~1,500–2,200 tokens/tác vụ): Tự động loại bỏ .venv, node_modules, tệp nhị phân & cắt tóm tắt tệp lớn.",
      "Đầu ra chuẩn hóa: Mỗi phòng xuất báo cáo vào BUSINESS DATA/OUT/<phong-minh>/; báo cáo trình Chủ tịch gắn vào OUT/chu-tich/.",
    ],
    sync_sources: DATA_SYNC_SOURCES,
    departments: rules,
  };

  try {
    const baseDir = path.join(getGroupRoot(), "BUSINESS DATA");
    fs.mkdirSync(baseDir, { recursive: true });
    writeJsonSafe(path.join(baseDir, "ai_data_scope_policy.json"), policy);
  } catch {
    // Non-fatal
  }
  return policy;
}

function classifyScopeAndOrigin(
  zone: BusinessDataZone,
  subfolder: string,
  deptBySlug: Map<string, string>
): {
  scope_key: string;
  scope_label: string;
  source_origin: BusinessDataFileItem["source_origin"];
} {
  const parts = (subfolder || "").split("/").filter(Boolean);
  const top = parts[0] || "";
  const second = parts[1] || "";

  let scope_key = "root";
  let scope_label = zone === "IN" ? "Gốc IN (Chưa phân loại)" : "Gốc OUT (Tổng hợp)";

  if (top === "chung") {
    scope_key = "chung";
    scope_label = "Dùng chung Tập đoàn";
  } else if (top === "chu-tich") {
    scope_key = "chu-tich";
    scope_label = "Bàn Chủ Tịch";
  } else if (top === "data-sync") {
    const srcDef = DATA_SYNC_SOURCES.find((s) => s.slug === second);
    scope_key = second ? `data-sync/${second}` : "data-sync";
    scope_label = srcDef ? `Data Sync · ${srcDef.label}` : "Data Sync (Đa nguồn)";
  } else if (top && deptBySlug.has(top)) {
    scope_key = top;
    scope_label = deptBySlug.get(top) || top;
  } else if (top) {
    scope_key = top;
    scope_label = `Kho có sẵn · ${top}`;
  }

  let source_origin: BusinessDataFileItem["source_origin"] = zone === "OUT" ? "ai-output" : "legacy";
  if (top === "data-sync") {
    source_origin = "data-sync";
  } else if (parts.includes("tu-khung-chat")) {
    source_origin = "tu-khung-chat";
  } else if (parts.includes("upload-truc-tiep")) {
    source_origin = "upload-truc-tiep";
  }

  return { scope_key, scope_label, source_origin };
}

function buildFriendlyFolderLabel(
  zone: BusinessDataZone,
  relFromZone: string,
  deptBySlug: Map<string, string>
): { label: string; kind: ExplorerTreeNode["kind"]; department_id?: string } {
  const parts = relFromZone.split("/").filter(Boolean);
  const name = parts[parts.length - 1] || "";

  if (parts.length === 1) {
    if (name === "chung") return { label: "Dùng chung Tập đoàn (chung)", kind: "chung" };
    if (name === "chu-tich") return { label: "Chủ tịch (chu-tich)", kind: "chu-tich" };
    if (name === "data-sync") return { label: "Data Sync — Nguồn đồng bộ (data-sync)", kind: "data-sync" };
    if (deptBySlug.has(name)) {
      const cfg = getCompanyConfig();
      const d = (cfg.departments_registry || []).find((x: any) => getDepartmentDataSlug(x) === name);
      return { label: deptBySlug.get(name) || name, kind: "department", department_id: d?.id };
    }
    return { label: name, kind: "custom" };
  }

  if (parts[0] === "data-sync" && parts.length === 2) {
    const src = DATA_SYNC_SOURCES.find((s) => s.slug === name);
    return { label: src ? `${src.label} (${src.slug})` : name, kind: "sync-source" };
  }

  if (zone === "IN" && parts.length === 2 && (name === "tu-khung-chat" || name === "upload-truc-tiep")) {
    return {
      label: name === "tu-khung-chat" ? "1. Từ khung Chat (tu-khung-chat)" : "2. Upload trực tiếp (upload-truc-tiep)",
      kind: "source-channel",
    };
  }

  return { label: name, kind: "custom" };
}

/**
 * Scan BUSINESS DATA/IN & OUT into full tree + flat file index + token-budget summary.
 */
export function getBusinessDataOverview() {
  const root = getGroupRoot();
  const { baseDir, inDir, outDir, deptSlugs } = ensureStructuredBusinessDataDirs();
  const scopePolicy = getAiDataScopePolicy();
  const protectedPaths = buildProtectedPathSet();
  const readState = loadReadState();

  const deptBySlug = new Map<string, string>(deptSlugs.map((d) => [d.slug, d.name]));

  const delivOv = getCompletedDeliverablesOverview();
  const artifactByRel = new Map<string, DeliverableArtifact>(
    delivOv.artifacts.map((a) => [a.relative_path, a])
  );

  const scanZone = (zone: BusinessDataZone, zoneDir: string) => {
    const files: BusinessDataFileItem[] = [];
    const subfolders = new Set<string>();
    let totalBytes = 0;
    let totalEstimatedTokens = 0;

    const buildNode = (dir: string, relFromZone: string): ExplorerTreeNode => {
      const explorerPath = relFromZone ? `${zone}/${relFromZone}` : zone;
      const childrenNodes: ExplorerTreeNode[] = [];
      let directFiles = 0;
      let subFiles = 0;
      let nodeBytes = 0;

      if (fs.existsSync(dir)) {
        const entries = fs.readdirSync(dir, { withFileTypes: true }).sort((a, b) => {
          if (a.isDirectory() !== b.isDirectory()) return a.isDirectory() ? -1 : 1;
          return a.name.localeCompare(b.name, "vi");
        });

        for (const entry of entries) {
          const low = entry.name.toLowerCase();
          if (entry.name.startsWith(".") || entry.name.startsWith("~$") || low === "desktop.ini" || low.startsWith(".env")) continue;
          const full = path.join(dir, entry.name);

          if (entry.isDirectory()) {
            if (SKIP_DIRS.has(low)) continue;
            const childRel = relFromZone ? `${relFromZone}/${entry.name}` : entry.name;
            subfolders.add(childRel);
            const childNode = buildNode(full, childRel);
            childrenNodes.push(childNode);
            subFiles += childNode.file_count;
            nodeBytes += childNode.total_bytes;
            continue;
          }

          if (!entry.isFile()) continue;
          const ext = path.extname(entry.name).toLowerCase();
          if (SKIP_EXTS.has(ext)) continue;

          const st = fs.statSync(full);
          totalBytes += st.size;
          nodeBytes += st.size;
          directFiles += 1;

          const rel = path.relative(root, full).replace(/\\/g, "/");
          const expPath = path.relative(baseDir, full).replace(/\\/g, "/");
          const sub = relFromZone;
          const linkedArt = artifactByRel.get(rel);
          const readEntry = readState.read_map[rel];
          const hasRead = Boolean(readEntry);
          const updatedSinceRead = hasRead && st.mtimeMs > (readEntry.read_mtime_ms || 0) + 1500;
          const isRead = linkedArt ? linkedArt.is_read : hasRead && !updatedSinceRead;
          const seoSlug =
            linkedArt?.seo_slug ||
            buildReportSeoSlug(zone === "IN" ? "BIZ-IN" : "BIZ-OUT", zone === "IN" ? "BUSINESS-IN" : "BUSINESS-OUT", entry.name);

          const { scope_key, scope_label, source_origin } = classifyScopeAndOrigin(zone, sub, deptBySlug);
          const estTokens = estimateTokensForFile(ext, st.size);
          totalEstimatedTokens += estTokens;

          files.push({
            id: `${zone}-${rel}`,
            zone,
            subfolder: sub,
            scope_key,
            scope_label,
            source_origin,
            filename: entry.name,
            relative_path: rel,
            explorer_path: expPath,
            raw_url: `/api/business-data/raw?path=${encodeURIComponent(expPath)}`,
            download_url: `/api/business-data/raw?path=${encodeURIComponent(expPath)}&download=1`,
            seo_slug: seoSlug,
            seo_url: `/bao-cao/${seoSlug}`,
            ext,
            category: classifyExt(ext),
            is_image: IMAGE_EXTS.has(ext),
            is_editable_text: EDITABLE_TEXT_EXTS.has(ext),
            size_bytes: st.size,
            estimated_tokens: estTokens,
            mtime_ms: Math.round(st.mtimeMs),
            updated_at: formatDate(st.mtime),
            can_export_office: EXPORTABLE_TEXT_EXTS.has(ext) || NATIVE_OFFICE_EXTS.has(ext),
            filename_compliant: validateCompliantFileName(entry.name).valid,
            is_read: isRead,
            updated_since_read: linkedArt ? linkedArt.updated_since_read : updatedSinceRead,
            read_at: readEntry?.read_at || null,
          });
        }
      }

      // Priority-sort top-level folders inside IN/OUT: chung -> chu-tich -> data-sync -> departments -> custom
      if (!relFromZone) {
        const orderRank = (k: ExplorerTreeNode["kind"]) => {
          if (k === "chu-tich") return 0;
          if (k === "chung") return 1;
          if (k === "data-sync") return 2;
          if (k === "department") return 3;
          return 4;
        };
        childrenNodes.sort((a, b) => {
          const rDiff = orderRank(a.kind) - orderRank(b.kind);
          if (rDiff !== 0) return rDiff;
          return a.label.localeCompare(b.label, "vi");
        });
      }

      const meta = relFromZone
        ? buildFriendlyFolderLabel(zone, relFromZone, deptBySlug)
        : {
            label: zone === "IN" ? "IN — Dữ liệu Đầu vào" : "OUT — Dữ liệu Đầu ra & Báo cáo",
            kind: "zone" as const,
            department_id: undefined,
          };

      return {
        path: explorerPath,
        name: relFromZone ? relFromZone.split("/").pop() || zone : zone,
        label: meta.label,
        zone,
        kind: meta.kind,
        department_id: meta.department_id,
        file_count: directFiles + subFiles,
        direct_file_count: directFiles,
        total_bytes: nodeBytes,
        protected: protectedPaths.has(explorerPath),
        children: childrenNodes,
      };
    };

    const treeNode = buildNode(zoneDir, "");
    files.sort((a, b) => {
      if (zone === "OUT" && a.is_read !== b.is_read) return a.is_read ? 1 : -1;
      return b.mtime_ms - a.mtime_ms;
    });
    return { files, totalBytes, totalEstimatedTokens, subfolders: Array.from(subfolders).sort(), treeNode };
  };

  const inData = scanZone("IN", inDir);
  const outData = scanZone("OUT", outDir);
  const outUnreadCount = outData.files.filter((f) => !f.is_read).length;

  const rootTree: ExplorerTreeNode = {
    path: "",
    name: "BUSINESS DATA",
    label: "BUSINESS DATA (Kho Dữ Liệu Tập Đoàn)",
    zone: "ROOT",
    kind: "root",
    file_count: inData.files.length + outData.files.length,
    direct_file_count: 0,
    total_bytes: inData.totalBytes + outData.totalBytes,
    protected: true,
    children: [inData.treeNode, outData.treeNode],
  };

  const totalRawCorpusTokens = inData.totalEstimatedTokens + outData.totalEstimatedTokens;
  const avgDeptBudget =
    scopePolicy.departments.length > 0
      ? Math.round(
          scopePolicy.departments.reduce((acc, d) => acc + d.token_budget, 0) / scopePolicy.departments.length
        )
      : 1800;
  const tokenSavingsPct =
    totalRawCorpusTokens > avgDeptBudget
      ? Math.min(99, Math.round(((totalRawCorpusTokens - avgDeptBudget) / totalRawCorpusTokens) * 100))
      : 0;

  const promotableReports = delivOv.artifacts
    .filter((a) => a.folder_kind !== "BUSINESS-IN" && a.folder_kind !== "BUSINESS-OUT")
    .slice(0, 60)
    .map((a) => ({
      relative_path: a.relative_path,
      filename: a.filename,
      department_name: a.department_name,
      folder_kind: a.folder_kind,
      updated_at: a.updated_at,
    }));

  // Persist compact data_catalog.json (metadata-only index so Agents NEVER scan raw folders blindly!)
  writeJsonSafe(path.join(baseDir, "data_catalog.json"), {
    schema_version: "2.0.0",
    root_path: "BUSINESS DATA",
    in_path: "BUSINESS DATA/IN",
    out_path: "BUSINESS DATA/OUT",
    scope_policy_file: "BUSINESS DATA/ai_data_scope_policy.json",
    portal_route: "/du-lieu-doanh-nghiep",
    in_count: inData.files.length,
    out_count: outData.files.length,
    out_unread_count: outUnreadCount,
    in_size_bytes: inData.totalBytes,
    out_size_bytes: outData.totalBytes,
    total_raw_tokens_estimate: totalRawCorpusTokens,
    avg_scoped_token_budget: avgDeptBudget,
    estimated_token_savings_pct: tokenSavingsPct,
    updated_at: nowFullStr(),
    in_files: inData.files.slice(0, 400).map((f) => ({
      filename: f.filename,
      relative_path: f.relative_path,
      scope_key: f.scope_key,
      source_origin: f.source_origin,
      category: f.category,
      size_bytes: f.size_bytes,
      estimated_tokens: f.estimated_tokens,
      updated_at: f.updated_at,
    })),
    out_files: outData.files.slice(0, 400).map((f) => ({
      filename: f.filename,
      relative_path: f.relative_path,
      scope_key: f.scope_key,
      seo_url: f.seo_url,
      category: f.category,
      is_read: f.is_read,
      size_bytes: f.size_bytes,
      estimated_tokens: f.estimated_tokens,
      updated_at: f.updated_at,
    })),
  });

  return {
    summary: {
      in_count: inData.files.length,
      out_count: outData.files.length,
      out_unread_count: outUnreadCount,
      in_size_bytes: inData.totalBytes,
      out_size_bytes: outData.totalBytes,
      total_files: inData.files.length + outData.files.length,
      sync_sources_count: DATA_SYNC_SOURCES.length,
      department_folders_count: deptSlugs.length,
      total_raw_tokens_estimate: totalRawCorpusTokens,
      avg_scoped_token_budget: avgDeptBudget,
      estimated_token_savings_pct: tokenSavingsPct,
      contract_id: "CT-09",
    },
    paths: {
      root: "BUSINESS DATA",
      in_dir: "BUSINESS DATA/IN",
      out_dir: "BUSINESS DATA/OUT",
    },
    tree: rootTree,
    scope_policy: scopePolicy,
    sync_sources: DATA_SYNC_SOURCES,
    department_folders: deptSlugs,
    in_files: inData.files,
    out_files: outData.files,
    subfolders_in: inData.subfolders,
    subfolders_out: outData.subfolders,
    promotable_reports: promotableReports,
  };
}

/**
 * Token-Saver Scoped Context Loader for AI Agents & Department/CEO Chats.
 * Strictly reads ONLY files inside the department's allowed scope and stops at hard token cap!
 */
export function buildScopedAiContextForDepartment(
  departmentId: string,
  taskPrompt = "",
  explicitRelativePaths: string[] = []
): ScopedAiContextResult {
  const root = getGroupRoot();
  const baseDir = path.join(root, "BUSINESS DATA");
  ensureStructuredBusinessDataDirs();
  const policy = getAiDataScopePolicy();
  const rule =
    policy.departments.find((d) => d.department_id === departmentId) || {
      department_id: departmentId,
      department_code: "DEPT",
      department_name: departmentId,
      folder_slug: getDepartmentDataSlugById(departmentId),
      in_folder: `BUSINESS DATA/IN/${getDepartmentDataSlugById(departmentId)}`,
      in_chat_folder: `BUSINESS DATA/IN/${getDepartmentDataSlugById(departmentId)}/tu-khung-chat`,
      in_upload_folder: `BUSINESS DATA/IN/${getDepartmentDataSlugById(departmentId)}/upload-truc-tiep`,
      out_folder: `BUSINESS DATA/OUT/${getDepartmentDataSlugById(departmentId)}`,
      shared_in_mode: "INDEX_ONLY" as const,
      chairman_in_access: false,
      allowed_sync_sources: [] as string[],
      token_budget: 1800,
      rationale: "Phạm vi đọc mặc định theo phòng ban.",
    };

  const charBudget = rule.token_budget * 4;
  let usedChars = 0;
  const blocks: string[] = [];
  const filesRead: string[] = [];
  const allowedFolders: string[] = [
    rule.in_folder,
    rule.out_folder,
    ...(rule.chairman_in_access ? ["BUSINESS DATA/IN/chu-tich"] : []),
    ...rule.allowed_sync_sources.map((s) => `BUSINESS DATA/IN/data-sync/${s}`),
    "BUSINESS DATA/IN/chung (Index-Only)",
  ];

  const appendBlock = (title: string, body: string, maxCharsForItem: number): boolean => {
    const remaining = charBudget - usedChars;
    if (remaining < 160) return false;
    const clipped = body.slice(0, Math.min(maxCharsForItem, remaining - 60)).trim();
    if (!clipped) return false;
    const block = `### ${title}\n${clipped}`;
    blocks.push(block);
    usedChars += block.length + 2;
    return true;
  };

  const readFileSnippet = (absPath: string, relLabel: string, maxChars: number) => {
    if (!fs.existsSync(absPath) || !fs.statSync(absPath).isFile()) return;
    const ext = path.extname(absPath).toLowerCase();
    if (IMAGE_EXTS.has(ext)) {
      appendBlock(`Ảnh đính kèm: ${relLabel}`, `[Tệp ảnh ${ext.toUpperCase()}, ${(fs.statSync(absPath).size / 1024).toFixed(1)} KB — đường dẫn: ${relLabel}]`, 260);
      filesRead.push(relLabel);
      return;
    }
    if (!EDITABLE_TEXT_EXTS.has(ext)) {
      appendBlock(`Tệp tài liệu: ${relLabel}`, `[Tệp ${ext.toUpperCase()}, ${(fs.statSync(absPath).size / 1024).toFixed(1)} KB — chỉ nạp metadata tránh đốt token]`, 260);
      filesRead.push(relLabel);
      return;
    }
    try {
      const content = fs.readFileSync(absPath, "utf-8");
      if (appendBlock(`Tệp: ${relLabel}`, content, maxChars)) {
        filesRead.push(relLabel);
      }
    } catch {}
  };

  const walkTextFiles = (dir: string, limit = 4): string[] => {
    if (!fs.existsSync(dir)) return [];
    const found: Array<{ full: string; mtime: number }> = [];
    const recur = (d: string, depth: number) => {
      if (depth > 3 || !fs.existsSync(d)) return;
      for (const e of fs.readdirSync(d, { withFileTypes: true })) {
        const low = e.name.toLowerCase();
        if (e.name.startsWith(".") || low === "desktop.ini") continue;
        const full = path.join(d, e.name);
        if (e.isDirectory()) {
          if (!SKIP_DIRS.has(low)) recur(full, depth + 1);
        } else if (e.isFile()) {
          const st = fs.statSync(full);
          found.push({ full, mtime: st.mtimeMs });
        }
      }
    };
    recur(dir, 0);
    found.sort((a, b) => b.mtime - a.mtime);
    return found.slice(0, limit).map((x) => x.full);
  };

  // Priority 1: Explicitly attached or referenced files (from Chat / Assignment)
  for (const rel of explicitRelativePaths.slice(0, 4)) {
    const cleanRel = rel.replace(/\\/g, "/").replace(/^\/+/, "");
    const abs = path.resolve(root, cleanRel);
    if (abs.startsWith(path.resolve(root) + path.sep) && fs.existsSync(abs)) {
      readFileSnippet(abs, cleanRel, 1600);
    }
  }

  // Priority 2: Department's own IN folder (tu-khung-chat + upload-truc-tiep)
  const deptInAbs = path.join(baseDir, "IN", rule.folder_slug);
  for (const f of walkTextFiles(deptInAbs, 4)) {
    const rel = path.relative(root, f).replace(/\\/g, "/");
    if (!filesRead.includes(rel)) readFileSnippet(f, rel, 1200);
  }

  // Priority 3: Chairman IN folder (ONLY if CEO / VPCT / BGS)
  if (rule.chairman_in_access) {
    const chInAbs = path.join(baseDir, "IN", "chu-tich");
    for (const f of walkTextFiles(chInAbs, 3)) {
      const rel = path.relative(root, f).replace(/\\/g, "/");
      if (!filesRead.includes(rel)) readFileSnippet(f, rel, 1000);
    }
  }

  // Priority 4: Allowed Data Sync sources ONLY
  for (const srcSlug of rule.allowed_sync_sources.slice(0, 4)) {
    const syncDir = path.join(baseDir, "IN", "data-sync", srcSlug);
    for (const f of walkTextFiles(syncDir, 2)) {
      const rel = path.relative(root, f).replace(/\\/g, "/");
      if (!filesRead.includes(rel)) readFileSnippet(f, rel, 900);
    }
  }

  // Priority 5: Department's own recent OUT reports (max 2)
  const deptOutAbs = path.join(baseDir, "OUT", rule.folder_slug);
  for (const f of walkTextFiles(deptOutAbs, 2)) {
    const rel = path.relative(root, f).replace(/\\/g, "/");
    if (!filesRead.includes(rel)) readFileSnippet(f, rel, 800);
  }

  // Priority 6: Shared corporate folder (IN/chung) — INDEX-ONLY unless prompt mentions a filename!
  const sharedDir = path.join(baseDir, "IN", "chung");
  const sharedFiles = walkTextFiles(sharedDir, 15);
  if (sharedFiles.length > 0) {
    const promptLower = (taskPrompt || "").toLowerCase();
    const indexLines: string[] = [];
    for (const f of sharedFiles) {
      const rel = path.relative(root, f).replace(/\\/g, "/");
      const name = path.basename(f);
      const st = fs.statSync(f);
      indexLines.push(`- ${rel} (${(st.size / 1024).toFixed(1)} KB)`);
      if (promptLower && promptLower.includes(name.toLowerCase()) && !filesRead.includes(rel)) {
        readFileSnippet(f, rel, 1000);
      }
    }
    appendBlock("Mục lục kho dùng chung IN/chung (Index-Only để tiết kiệm Token)", indexLines.join("\n"), 700);
  }

  // Estimate raw corpus tokens from catalog if available
  const catalog = readJsonSafe<any>(path.join(baseDir, "data_catalog.json"), null);
  const totalCorpusTokens = Number(catalog?.total_raw_tokens_estimate || 0) || Math.max(rule.token_budget * 4, 8000);
  const usedTokens = Math.round(usedChars / 4);
  const savedTokens = Math.max(0, totalCorpusTokens - usedTokens);
  const savingsPct = totalCorpusTokens > 0 ? Math.min(99, Math.round((savedTokens / totalCorpusTokens) * 100)) : 0;

  return {
    department_id: departmentId,
    folder_slug: rule.folder_slug,
    token_budget: rule.token_budget,
    estimated_tokens_used: usedTokens,
    total_corpus_tokens_estimate: totalCorpusTokens,
    estimated_tokens_saved: savedTokens,
    savings_pct: savingsPct,
    allowed_folders: allowedFolders,
    files_read: filesRead,
    context_text: blocks.join("\n\n"),
  };
}

export function saveBusinessDataFile(params: {
  zone: BusinessDataZone;
  filename: string;
  buffer: Buffer;
  subfolder?: string;
  overwrite?: boolean;
}): { filename: string; relative_path: string; explorer_path: string; raw_url: string; size_bytes: number; zone: BusinessDataZone } {
  const root = getGroupRoot();
  const { baseDir, inDir, outDir } = ensureStructuredBusinessDataDirs();
  const targetRoot = params.zone === "OUT" ? outDir : inDir;

  const cleanFile = sanitizeSegment(path.basename(params.filename || ""));
  if (!cleanFile || cleanFile.startsWith(".env") || cleanFile.toLowerCase().includes("secret")) {
    throw new Error("Tên tệp không hợp lệ hoặc không được phép tải tệp bí mật (.env/secret).");
  }
  const ext = path.extname(cleanFile).toLowerCase();
  if (BLOCKED_UPLOAD_EXTS.has(ext)) {
    throw new Error(`Không cho phép tải tệp thực thi (${ext}) vào BUSINESS DATA.`);
  }
  if (params.buffer.length > 25 * 1024 * 1024) {
    throw new Error("Dung lượng tệp vượt quá giới hạn an toàn 25MB.");
  }

  let destDir = targetRoot;
  if (params.subfolder && params.subfolder.trim()) {
    const cleanSubParts = params.subfolder
      .replace(/\\/g, "/")
      .replace(/^(IN|OUT)\//i, "")
      .split("/")
      .map(sanitizeSegment)
      .filter(Boolean);
    if (cleanSubParts.length > 0) {
      destDir = path.resolve(targetRoot, ...cleanSubParts);
      if (!destDir.startsWith(path.resolve(targetRoot) + path.sep) && destDir !== path.resolve(targetRoot)) {
        throw new Error("Thư mục con không hợp lệ.");
      }
      fs.mkdirSync(destDir, { recursive: true });
    }
  }

  // Auto-version when file exists unless overwrite explicitly requested
  let finalName = cleanFile;
  let destPath = path.join(destDir, finalName);
  if (!params.overwrite && fs.existsSync(destPath)) {
    const stem = cleanFile.slice(0, cleanFile.length - ext.length);
    let ver = 2;
    while (fs.existsSync(path.join(destDir, `${stem}_v${ver}${ext}`))) ver++;
    finalName = `${stem}_v${ver}${ext}`;
    destPath = path.join(destDir, finalName);
  }

  fs.writeFileSync(destPath, params.buffer);
  const rel = path.relative(root, destPath).replace(/\\/g, "/");
  const expPath = path.relative(baseDir, destPath).replace(/\\/g, "/");
  getBusinessDataOverview();

  return {
    filename: finalName,
    relative_path: rel,
    explorer_path: expPath,
    raw_url: `/api/business-data/raw?path=${encodeURIComponent(expPath)}`,
    size_bytes: params.buffer.length,
    zone: params.zone,
  };
}

/**
 * Windows Explorer: Create Folder inside BUSINESS DATA/IN or OUT.
 */
export function createBusinessFolder(parentExplorerPath: string, folderName: string): { explorer_path: string; relative_path: string } {
  ensureStructuredBusinessDataDirs();
  const cleanName = sanitizeSegment(folderName);
  if (!cleanName || cleanName === "." || cleanName === "..") {
    throw new Error("Tên thư mục không hợp lệ.");
  }
  const parent = resolveBusinessPathSafe(parentExplorerPath);
  if (!parent.explorerPath || (!parent.explorerPath.startsWith("IN") && !parent.explorerPath.startsWith("OUT"))) {
    throw new Error("Vui lòng chọn tạo thư mục bên trong IN hoặc OUT.");
  }
  const target = resolveBusinessPathSafe(`${parent.explorerPath}/${cleanName}`);
  if (fs.existsSync(target.absPath)) {
    throw new Error(`Thư mục '${cleanName}' đã tồn tại.`);
  }
  fs.mkdirSync(target.absPath, { recursive: true });
  getBusinessDataOverview();
  return { explorer_path: target.explorerPath, relative_path: target.relativePath };
}

/**
 * Windows Explorer: Read file content (for viewing/editing text/JSON/MD/CSV or image metadata).
 */
export function readBusinessFileContent(inputPath: string): {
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
} {
  const resolved = resolveBusinessPathSafe(inputPath);
  if (!fs.existsSync(resolved.absPath) || !fs.statSync(resolved.absPath).isFile()) {
    throw new Error(`Không tìm thấy tệp '${resolved.explorerPath}'.`);
  }
  const st = fs.statSync(resolved.absPath);
  const filename = path.basename(resolved.absPath);
  const ext = path.extname(filename).toLowerCase();
  const isImage = IMAGE_EXTS.has(ext);
  const isEditable = EDITABLE_TEXT_EXTS.has(ext);
  let content: string | null = null;
  let truncated = false;

  if (isEditable) {
    const MAX_EDIT_BYTES = 512 * 1024;
    if (st.size > MAX_EDIT_BYTES) {
      const fd = fs.openSync(resolved.absPath, "r");
      const buf = Buffer.alloc(MAX_EDIT_BYTES);
      fs.readSync(fd, buf, 0, MAX_EDIT_BYTES, 0);
      fs.closeSync(fd);
      content = buf.toString("utf-8");
      truncated = true;
    } else {
      content = fs.readFileSync(resolved.absPath, "utf-8");
    }
  }

  return {
    explorer_path: resolved.explorerPath,
    relative_path: resolved.relativePath,
    filename,
    ext,
    size_bytes: st.size,
    estimated_tokens: estimateTokensForFile(ext, st.size),
    is_image: isImage,
    is_editable_text: isEditable,
    raw_url: `/api/business-data/raw?path=${encodeURIComponent(resolved.explorerPath)}`,
    download_url: `/api/business-data/raw?path=${encodeURIComponent(resolved.explorerPath)}&download=1`,
    updated_at: formatDate(st.mtime),
    content,
    truncated,
  };
}

/**
 * Windows Explorer: Save edited text content (Chairman-authorized).
 */
export function updateBusinessFileContent(inputPath: string, content: string): {
  explorer_path: string;
  relative_path: string;
  size_bytes: number;
} {
  const resolved = resolveBusinessPathSafe(inputPath);
  if (!fs.existsSync(resolved.absPath) || !fs.statSync(resolved.absPath).isFile()) {
    throw new Error(`Không tìm thấy tệp '${resolved.explorerPath}'.`);
  }
  const ext = path.extname(resolved.absPath).toLowerCase();
  if (!EDITABLE_TEXT_EXTS.has(ext)) {
    throw new Error(`Không hỗ trợ sửa trực tiếp định dạng tệp ${ext} (chỉ sửa tệp văn bản/MD/JSON/CSV/TXT).`);
  }
  const buf = Buffer.from(content ?? "", "utf-8");
  if (buf.length > 5 * 1024 * 1024) {
    throw new Error("Nội dung sửa vượt quá 5MB.");
  }
  fs.writeFileSync(resolved.absPath, buf);
  getBusinessDataOverview();
  return {
    explorer_path: resolved.explorerPath,
    relative_path: resolved.relativePath,
    size_bytes: buf.length,
  };
}

/**
 * Windows Explorer: Rename a file or non-protected folder in place.
 */
export function renameBusinessEntry(inputPath: string, newName: string): {
  old_path: string;
  new_path: string;
  relative_path: string;
} {
  const protectedPaths = buildProtectedPathSet();
  const resolved = resolveBusinessPathSafe(inputPath);
  if (!resolved.explorerPath || protectedPaths.has(resolved.explorerPath)) {
    throw new Error("Không được phép đổi tên thư mục khung hệ thống (IN, OUT, chung, chu-tich, data-sync, thư mục gốc phòng ban).");
  }
  if (!fs.existsSync(resolved.absPath)) {
    throw new Error(`Không tìm thấy '${resolved.explorerPath}'.`);
  }
  const cleanNew = sanitizeSegment(path.basename(newName || ""));
  if (!cleanNew || cleanNew.startsWith(".env")) {
    throw new Error("Tên mới không hợp lệ.");
  }
  const isFile = fs.statSync(resolved.absPath).isFile();
  if (isFile && BLOCKED_UPLOAD_EXTS.has(path.extname(cleanNew).toLowerCase())) {
    throw new Error("Không cho phép đổi sang phần mở rộng tệp thực thi.");
  }
  const parentExplorer = resolved.explorerPath.includes("/")
    ? resolved.explorerPath.slice(0, resolved.explorerPath.lastIndexOf("/"))
    : "";
  const dest = resolveBusinessPathSafe(parentExplorer ? `${parentExplorer}/${cleanNew}` : cleanNew);
  if (fs.existsSync(dest.absPath)) {
    throw new Error(`Đã tồn tại tệp/thư mục tên '${cleanNew}' trong thư mục này.`);
  }
  fs.renameSync(resolved.absPath, dest.absPath);
  getBusinessDataOverview();
  return {
    old_path: resolved.explorerPath,
    new_path: dest.explorerPath,
    relative_path: dest.relativePath,
  };
}

/**
 * Windows Explorer: Move a file or non-protected folder into another folder inside BUSINESS DATA.
 */
export function moveBusinessEntry(inputPath: string, targetFolderExplorerPath: string): {
  old_path: string;
  new_path: string;
  relative_path: string;
} {
  const protectedPaths = buildProtectedPathSet();
  const src = resolveBusinessPathSafe(inputPath);
  if (!src.explorerPath || protectedPaths.has(src.explorerPath)) {
    throw new Error("Không được di chuyển thư mục khung hệ thống.");
  }
  if (!fs.existsSync(src.absPath)) {
    throw new Error(`Không tìm thấy '${src.explorerPath}'.`);
  }
  const targetFolder = resolveBusinessPathSafe(targetFolderExplorerPath);
  if (!targetFolder.explorerPath || !fs.existsSync(targetFolder.absPath) || !fs.statSync(targetFolder.absPath).isDirectory()) {
    throw new Error(`Thư mục đích '${targetFolderExplorerPath}' không tồn tại.`);
  }
  if (targetFolder.absPath === src.absPath || targetFolder.absPath.startsWith(src.absPath + path.sep)) {
    throw new Error("Không thể di chuyển thư mục vào bên trong chính nó.");
  }
  const baseName = path.basename(src.absPath);
  const dest = resolveBusinessPathSafe(`${targetFolder.explorerPath}/${baseName}`);
  if (fs.existsSync(dest.absPath)) {
    throw new Error(`Đã có '${baseName}' trong thư mục đích '${targetFolder.explorerPath}'.`);
  }
  fs.renameSync(src.absPath, dest.absPath);
  getBusinessDataOverview();
  return {
    old_path: src.explorerPath,
    new_path: dest.explorerPath,
    relative_path: dest.relativePath,
  };
}

/**
 * Windows Explorer: Delete a file or non-protected folder inside BUSINESS DATA (Chairman-authorized).
 */
export function deleteBusinessEntry(inputPath: string): {
  deleted_path: string;
  was_directory: boolean;
} {
  const protectedPaths = buildProtectedPathSet();
  const resolved = resolveBusinessPathSafe(inputPath);
  if (!resolved.explorerPath || protectedPaths.has(resolved.explorerPath)) {
    throw new Error("Không được phép xóa thư mục khung hệ thống (IN, OUT, chung, chu-tich, data-sync, thư mục gốc phòng ban). Chỉ xóa được tệp hoặc thư mục con do bạn tạo.");
  }
  if (!fs.existsSync(resolved.absPath)) {
    throw new Error(`Không tìm thấy '${resolved.explorerPath}'.`);
  }
  const isDir = fs.statSync(resolved.absPath).isDirectory();
  if (isDir) {
    fs.rmSync(resolved.absPath, { recursive: true, force: true });
  } else {
    fs.unlinkSync(resolved.absPath);
  }
  getBusinessDataOverview();
  return { deleted_path: resolved.explorerPath, was_directory: isDir };
}

/**
 * Sync structured snapshots from live Omnichannel / Supply-Chain JSON stores into BUSINESS DATA/IN/data-sync/<source>/.
 * Produces compact token-friendly JSON snapshots per channel!
 */
export function syncDataSourcesToBusinessIn(): {
  synced_files: Array<{ source: string; explorer_path: string; size_bytes: number }>;
  synced_at: string;
} {
  const root = getGroupRoot();
  const { inDir, baseDir } = ensureStructuredBusinessDataDirs();
  const syncedFiles: Array<{ source: string; explorer_path: string; size_bytes: number }> = [];
  const stamp = nowFullStr();

  const scPath = path.join(root, "00-HE-THONG-THONG-TIN-CHUNG", "07-THOI-TRANG-MINH-CHAU", "fashion_supply_chain.json");
  const rtPath = path.join(root, "00-HE-THONG-THONG-TIN-CHUNG", "07-THOI-TRANG-MINH-CHAU", "realtime_omnichannel_state.json");
  const sc = fs.existsSync(scPath) ? readJsonSafe<any>(scPath, null) : null;
  const rt = fs.existsSync(rtPath) ? readJsonSafe<any>(rtPath, null) : null;

  const writeSyncSnapshot = (sourceSlug: string, filename: string, payload: any) => {
    const dest = path.join(inDir, "data-sync", sourceSlug, filename);
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    const raw = JSON.stringify({ synced_at: stamp, source: sourceSlug, ...payload }, null, 2);
    fs.writeFileSync(dest, raw, "utf-8");
    syncedFiles.push({
      source: sourceSlug,
      explorer_path: path.relative(baseDir, dest).replace(/\\/g, "/"),
      size_bytes: Buffer.byteLength(raw, "utf-8"),
    });
  };

  const events = Array.isArray(rt?.events) ? rt.events : [];
  const skus = Array.isArray(sc?.warehouse_skus) ? sc.warehouse_skus : [];
  const vtp = Array.isArray(sc?.shipments_vtp) ? sc.shipments_vtp : [];

  writeSyncSnapshot("shopee", "shopee_realtime_snapshot.json", {
    sku_inventory: skus.map((s: any) => ({ sku: s.sku, shopee_stock: s.shopee_stock, physical_stock: s.physical_stock, status: s.status })),
    recent_events: events.filter((e: any) => String(e.channel || "").toLowerCase().includes("shopee")).slice(0, 15),
  });
  writeSyncSnapshot("pancake", "pancake_realtime_snapshot.json", {
    sku_inventory: skus.map((s: any) => ({ sku: s.sku, pancake_stock: s.pancake_stock, physical_stock: s.physical_stock })),
    recent_events: events.filter((e: any) => String(e.channel || "").toLowerCase().includes("pancake")).slice(0, 15),
  });
  writeSyncSnapshot("facebook", "facebook_page_snapshot.json", {
    recent_events: events.filter((e: any) => String(e.channel || "").toLowerCase().includes("facebook")).slice(0, 15),
  });
  writeSyncSnapshot("tiktok", "tiktok_shop_snapshot.json", {
    sku_inventory: skus.map((s: any) => ({ sku: s.sku, tiktok_stock: s.tiktok_stock, physical_stock: s.physical_stock })),
    recent_events: events.filter((e: any) => String(e.channel || "").toLowerCase().includes("tiktok")).slice(0, 15),
  });
  writeSyncSnapshot("viettel-post", "viettel_post_shipments_snapshot.json", {
    shipments_count: vtp.length,
    shipments: vtp.slice(0, 30),
    recent_events: events.filter((e: any) => String(e.channel || "").toLowerCase().includes("viettel")).slice(0, 15),
  });
  writeSyncSnapshot("meta-ads", "meta_ads_summary_snapshot.json", {
    note: "Đồng bộ tự động từ Watchdog Ads (07:30 · 12:00 · 20:00) & Meta Ads MCP.",
    watchdog_file: "00-BAO-CAO-CHU-TICH/DAILY_ADS_WATCHDOG.json",
  });
  writeSyncSnapshot("ga4", "ga4_traffic_snapshot.json", {
    note: "Sẵn sàng nhận dữ liệu đồng bộ GA4 Property qua Connector / Webhook.",
    status: "READY_FOR_CONNECTOR",
  });

  getBusinessDataOverview();
  return { synced_files: syncedFiles, synced_at: stamp };
}

export function publishReportToBusinessOut(
  sourceRelPath: string,
  subfolder = ""
): { filename: string; relative_path: string; size_bytes: number } {
  const root = path.resolve(getGroupRoot());
  const cleanRel = (sourceRelPath || "").replace(/\\/g, "/").replace(/^\/+/, "");
  if (!cleanRel || cleanRel.includes("..")) {
    throw new Error("Đường dẫn tệp nguồn không hợp lệ.");
  }
  const absSrc = path.resolve(root, cleanRel);
  if (!absSrc.startsWith(root + path.sep) || !fs.existsSync(absSrc) || !fs.statSync(absSrc).isFile()) {
    throw new Error(`Không tìm thấy báo cáo nguồn '${cleanRel}'.`);
  }
  const buf = fs.readFileSync(absSrc);
  const res = saveBusinessDataFile({
    zone: "OUT",
    filename: path.basename(absSrc),
    buffer: buf,
    subfolder: subfolder || "chu-tich",
  });
  return { filename: res.filename, relative_path: res.relative_path, size_bytes: res.size_bytes };
}

export async function assignBusinessInForAnalysis(params: {
  relative_path: string;
  department_id: string;
  instruction?: string;
  priority?: "LOW" | "MEDIUM" | "HIGH" | "URGENT";
  deadline?: string;
}): Promise<CeoAssignment> {
  const root = path.resolve(getGroupRoot());
  const cleanRel = (params.relative_path || "").replace(/\\/g, "/").replace(/^\/+/, "");
  if (!cleanRel.startsWith("BUSINESS DATA/IN/")) {
    throw new Error("Chỉ có thể giao phân tích từ tệp nằm trong thư mục BUSINESS DATA/IN/.");
  }
  const abs = path.resolve(root, cleanRel);
  if (!abs.startsWith(root + path.sep) || !fs.existsSync(abs)) {
    throw new Error(`Không tìm thấy tệp dữ liệu đầu vào '${cleanRel}'.`);
  }

  const deptSlug = getDepartmentDataSlugById(params.department_id);
  const filename = path.basename(abs);
  const title = `Phân tích dữ liệu đầu vào: ${filename}`;
  const description = [
    `Nguồn dữ liệu gốc (READ-ONLY): ${cleanRel}`,
    params.instruction?.trim()
      ? `Yêu cầu xử lý: ${params.instruction.trim()}`
      : `Làm sạch dữ liệu, phân tích theo đúng phạm vi phòng và xuất báo cáo chuẩn sang BUSINESS DATA/OUT/${deptSlug}/.`,
    `Đầu ra bắt buộc: Lưu kết quả vào BUSINESS DATA/OUT/${deptSlug}/ theo đúng luật đặt tên cứng (CT-09).`,
  ].join("\n");

  return await createCeoAssignment({
    department_id: params.department_id,
    title,
    description,
    priority: params.priority || "HIGH",
    deadline: params.deadline || "2026-12-20",
  });
}
