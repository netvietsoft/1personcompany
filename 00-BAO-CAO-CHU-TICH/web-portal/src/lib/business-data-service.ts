import fs from "fs";
import path from "path";
import { getGroupRoot, writeJsonSafe } from "./corp-service";
import {
  getCompletedDeliverablesOverview,
  loadReadState,
  type DeliverableArtifact,
} from "./deliverables-service";
import { validateCompliantFileName } from "./rules-service";
import { buildReportSeoSlug } from "./seo-routes";
import { createCeoAssignment, type CeoAssignment } from "./work-service";

export type BusinessDataZone = "IN" | "OUT";

export interface BusinessDataFileItem {
  id: string;
  zone: BusinessDataZone;
  subfolder: string;
  filename: string;
  relative_path: string;
  seo_slug: string;
  seo_url: string;
  ext: string;
  category: "WORD" | "EXCEL" | "DATA" | "DOCUMENT" | "PDF" | "MEDIA" | "OTHER";
  size_bytes: number;
  mtime_ms: number;
  updated_at: string;
  can_export_office: boolean;
  filename_compliant: boolean;
  is_read: boolean;
  updated_since_read: boolean;
  read_at: string | null;
}

const BLOCKED_UPLOAD_EXTS = new Set([".exe", ".bat", ".cmd", ".ps1", ".vbs", ".msi", ".dll", ".sh", ".com", ".scr"]);
const EXPORTABLE_TEXT_EXTS = new Set([".md", ".json", ".jsonl", ".txt", ".log", ".csv", ".html", ".sql", ".yml", ".yaml"]);
const NATIVE_OFFICE_EXTS = new Set([".docx", ".xlsx", ".doc", ".xls", ".pdf", ".pptx"]);

function formatDate(d: Date): string {
  const p = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`;
}

function nowFullStr(): string {
  const d = new Date();
  const p = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`;
}

function classifyExt(ext: string): BusinessDataFileItem["category"] {
  if (ext === ".doc" || ext === ".docx") return "WORD";
  if (ext === ".xls" || ext === ".xlsx" || ext === ".csv" || ext === ".tsv") return "EXCEL";
  if (ext === ".json" || ext === ".jsonl" || ext === ".xml" || ext === ".sql" || ext === ".yml" || ext === ".yaml") return "DATA";
  if (ext === ".md" || ext === ".txt" || ext === ".html" || ext === ".log") return "DOCUMENT";
  if (ext === ".pdf" || ext === ".pptx") return "PDF";
  if ([".png", ".jpg", ".jpeg", ".webp", ".mp4", ".mp3"].includes(ext)) return "MEDIA";
  return "OTHER";
}

function ensureBusinessDataDirs(): { baseDir: string; inDir: string; outDir: string } {
  const root = getGroupRoot();
  const baseDir = path.join(root, "BUSINESS DATA");
  const inDir = path.join(baseDir, "IN");
  const outDir = path.join(baseDir, "OUT");
  fs.mkdirSync(inDir, { recursive: true });
  fs.mkdirSync(outDir, { recursive: true });
  return { baseDir, inDir, outDir };
}

function sanitizeSegment(raw: string): string {
  return (raw || "")
    .replace(/[<>:"/\\|?*\u0000-\u001F]/g, "_")
    .replace(/\.\./g, "")
    .trim();
}

export function getBusinessDataOverview() {
  const root = getGroupRoot();
  const { baseDir, inDir, outDir } = ensureBusinessDataDirs();
  const readState = loadReadState();

  // Reuse deliverables slug map so URLs match 100% across /du-lieu-doanh-nghiep & /bao-cao-ket-qua-hoan-thanh
  const delivOv = getCompletedDeliverablesOverview();
  const artifactByRel = new Map<string, DeliverableArtifact>(
    delivOv.artifacts.map((a) => [a.relative_path, a])
  );

  const scanZone = (zone: BusinessDataZone, zoneDir: string) => {
    const files: BusinessDataFileItem[] = [];
    const subfolders = new Set<string>();
    let totalBytes = 0;

    const walk = (dir: string) => {
      if (!fs.existsSync(dir)) return;
      for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        if (entry.name.startsWith(".")) continue;
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) {
          subfolders.add(path.relative(zoneDir, full).replace(/\\/g, "/"));
          walk(full);
          continue;
        }
        if (!entry.isFile()) continue;
        const st = fs.statSync(full);
        totalBytes += st.size;
        const rel = path.relative(root, full).replace(/\\/g, "/");
        const sub = path.relative(zoneDir, path.dirname(full)).replace(/\\/g, "/");
        const ext = path.extname(entry.name).toLowerCase();
        const linkedArt = artifactByRel.get(rel);
        const readEntry = readState.read_map[rel];
        const hasRead = Boolean(readEntry);
        const updatedSinceRead = hasRead && st.mtimeMs > (readEntry.read_mtime_ms || 0) + 1500;
        const isRead = linkedArt ? linkedArt.is_read : hasRead && !updatedSinceRead;
        const seoSlug =
          linkedArt?.seo_slug ||
          buildReportSeoSlug(zone === "IN" ? "BIZ-IN" : "BIZ-OUT", zone === "IN" ? "BUSINESS-IN" : "BUSINESS-OUT", entry.name);

        files.push({
          id: `${zone}-${rel}`,
          zone,
          subfolder: sub === "." ? "" : sub,
          filename: entry.name,
          relative_path: rel,
          seo_slug: seoSlug,
          seo_url: `/bao-cao/${seoSlug}`,
          ext,
          category: classifyExt(ext),
          size_bytes: st.size,
          mtime_ms: Math.round(st.mtimeMs),
          updated_at: formatDate(st.mtime),
          can_export_office: EXPORTABLE_TEXT_EXTS.has(ext) || NATIVE_OFFICE_EXTS.has(ext),
          filename_compliant: validateCompliantFileName(entry.name).valid,
          is_read: isRead,
          updated_since_read: linkedArt ? linkedArt.updated_since_read : updatedSinceRead,
          read_at: readEntry?.read_at || null,
        });
      }
    };

    walk(zoneDir);
    files.sort((a, b) => {
      if (zone === "OUT" && a.is_read !== b.is_read) return a.is_read ? 1 : -1;
      return b.mtime_ms - a.mtime_ms;
    });
    return { files, totalBytes, subfolders: Array.from(subfolders).sort() };
  };

  const inData = scanZone("IN", inDir);
  const outData = scanZone("OUT", outDir);
  const outUnreadCount = outData.files.filter((f) => !f.is_read).length;

  // Department deliverables eligible to publish/promote into BUSINESS DATA/OUT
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

  // Persist fresh data_catalog.json for all 10 Orchestrators to inspect
  writeJsonSafe(path.join(baseDir, "data_catalog.json"), {
    root_path: "BUSINESS DATA",
    in_path: "BUSINESS DATA/IN",
    out_path: "BUSINESS DATA/OUT",
    portal_route: "/du-lieu-doanh-nghiep",
    in_count: inData.files.length,
    out_count: outData.files.length,
    out_unread_count: outUnreadCount,
    in_size_bytes: inData.totalBytes,
    out_size_bytes: outData.totalBytes,
    updated_at: nowFullStr(),
    in_files: inData.files.map((f) => ({
      filename: f.filename,
      relative_path: f.relative_path,
      category: f.category,
      size_bytes: f.size_bytes,
      updated_at: f.updated_at,
    })),
    out_files: outData.files.map((f) => ({
      filename: f.filename,
      relative_path: f.relative_path,
      seo_url: f.seo_url,
      category: f.category,
      is_read: f.is_read,
      size_bytes: f.size_bytes,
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
      contract_id: "CT-09",
    },
    paths: {
      root: "BUSINESS DATA",
      in_dir: "BUSINESS DATA/IN",
      out_dir: "BUSINESS DATA/OUT",
    },
    in_files: inData.files,
    out_files: outData.files,
    subfolders_in: inData.subfolders,
    subfolders_out: outData.subfolders,
    promotable_reports: promotableReports,
  };
}

export function saveBusinessDataFile(params: {
  zone: BusinessDataZone;
  filename: string;
  buffer: Buffer;
  subfolder?: string;
}): { filename: string; relative_path: string; size_bytes: number; zone: BusinessDataZone } {
  const root = getGroupRoot();
  const { inDir, outDir } = ensureBusinessDataDirs();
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

  // Honor Red Line 16 / ERR-005: NEVER overwrite an existing raw file in IN/ — auto-version instead!
  let finalName = cleanFile;
  let destPath = path.join(destDir, finalName);
  if (fs.existsSync(destPath)) {
    const stem = cleanFile.slice(0, cleanFile.length - ext.length);
    let ver = 2;
    while (fs.existsSync(path.join(destDir, `${stem}_v${ver}${ext}`))) ver++;
    finalName = `${stem}_v${ver}${ext}`;
    destPath = path.join(destDir, finalName);
  }

  fs.writeFileSync(destPath, params.buffer);
  const rel = path.relative(root, destPath).replace(/\\/g, "/");
  // Refresh catalog immediately
  getBusinessDataOverview();

  return {
    filename: finalName,
    relative_path: rel,
    size_bytes: params.buffer.length,
    zone: params.zone,
  };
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
    subfolder,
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

  const filename = path.basename(abs);
  const title = `Phân tích dữ liệu đầu vào: ${filename}`;
  const description = [
    `Nguồn dữ liệu gốc (READ-ONLY): ${cleanRel}`,
    params.instruction?.trim()
      ? `Yêu cầu xử lý: ${params.instruction.trim()}`
      : "Làm sạch dữ liệu, phân tích chỉ số sức khỏe doanh nghiệp và xuất báo cáo chuẩn sang BUSINESS DATA/OUT/.",
    `Đầu ra bắt buộc: Lưu bản báo cáo/dữ liệu sạch vào BUSINESS DATA/OUT/ theo đúng luật đặt tên cứng (CT-09).`,
  ].join("\n");

  return await createCeoAssignment({
    department_id: params.department_id,
    title,
    description,
    priority: params.priority || "HIGH",
    deadline: params.deadline || "2026-12-20",
  });
}
