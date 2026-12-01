import fs from "fs";
import path from "path";
import { getCompanyConfig, getGroupRoot, readJsonSafe, writeJsonSafe } from "./corp-service";
import { validateCompliantFileName } from "./rules-service";
import { getDepartmentTasks, type AgentTask } from "./work-service";
import { buildReportSeoSlug } from "./seo-routes";
import { renderOfficeDocsBodyHtml, type OfficeExportInput } from "./office-export";

export interface DeliverableArtifact {
  id: string;
  seo_slug: string;
  seo_url: string;
  department_id: string;
  department_name: string;
  department_code: string;
  folder_kind: "BAO-CAO" | "SAN-PHAM" | "PHAN-BIEN" | "CHU-TICH" | "BUSINESS-IN" | "BUSINESS-OUT";
  filename: string;
  relative_path: string;
  size_bytes: number;
  mtime_ms: number;
  updated_at: string;
  ext: string;
  is_binary_office: boolean;
  filename_compliant: boolean;
  is_read: boolean;
  updated_since_read: boolean;
  read_at: string | null;
  dispatch_count: number;
}

export interface CompletedTaskWithEvidence extends AgentTask {
  has_post_task_log: boolean;
  post_log_summary: string;
  post_log_memory: string;
  post_log_lesson: string;
  linked_artifact_rel_path: string;
  linked_artifact_slug: string;
}

export interface ReportReadEntry {
  read_at: string;
  read_mtime_ms: number;
  read_by: string;
}

export interface ReportReadStateFile {
  updated_at: string;
  read_map: Record<string, ReportReadEntry>;
}

export interface ReportDispatchRecord {
  dispatch_id: string;
  timestamp: string;
  relative_path: string;
  filename: string;
  seo_url: string;
  channel: "INTERNAL_DEPARTMENT" | "EMAIL" | "WEBHOOK" | "SHARE_LINK";
  format: "docx" | "xlsx" | "docs" | "original";
  recipient: string;
  note: string;
  status: "DELIVERED" | "PREPARED_CLIENT" | "FAILED";
  status_detail: string;
  actor: string;
}

const TEXT_PREVIEW_EXTS = new Set([".md", ".json", ".jsonl", ".txt", ".log", ".csv", ".html", ".sql", ".yml", ".yaml"]);
const BINARY_OFFICE_EXTS = new Set([".docx", ".xlsx", ".doc", ".xls", ".pdf", ".pptx"]);
const ALL_DELIVERABLE_EXTS = new Set([...TEXT_PREVIEW_EXTS, ...BINARY_OFFICE_EXTS]);

function formatDate(d: Date): string {
  const p = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`;
}

function nowFullStr(): string {
  const d = new Date();
  const p = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`;
}

function getReadStatePath(): string {
  return path.join(getGroupRoot(), "00-BAO-CAO-CHU-TICH", "REPORT_READ_STATE.json");
}

function getDispatchLogPath(): string {
  return path.join(getGroupRoot(), "00-BAO-CAO-CHU-TICH", "REPORT_DISPATCH_LOG.json");
}

export function loadReadState(): ReportReadStateFile {
  return readJsonSafe<ReportReadStateFile>(getReadStatePath(), {
    updated_at: "",
    read_map: {},
  });
}

export function loadDispatchHistory(): ReportDispatchRecord[] {
  const data = readJsonSafe<{ updated_at: string; dispatches: ReportDispatchRecord[] }>(getDispatchLogPath(), {
    updated_at: "",
    dispatches: [],
  });
  return Array.isArray(data.dispatches) ? data.dispatches : [];
}

function normalizeRelPath(p: string): string {
  return (p || "").replace(/\\/g, "/").replace(/^\/+/, "");
}

function resolveSafeDeliverableAbs(relativePath: string): { root: string; abs: string; cleanRel: string; ext: string } {
  const root = path.resolve(getGroupRoot());
  const cleanRel = normalizeRelPath(relativePath);
  if (!cleanRel || cleanRel.includes("..")) {
    throw new Error("Đường dẫn tệp không hợp lệ.");
  }
  const abs = path.resolve(root, cleanRel);
  if (!abs.startsWith(root + path.sep)) {
    throw new Error("Truy cập ngoài phạm vi thư mục Tập đoàn bị chặn.");
  }
  const base = path.basename(abs).toLowerCase();
  if (
    base.startsWith(".env") ||
    base.includes("secret") ||
    base.includes("credential") ||
    abs.includes(`${path.sep}.git${path.sep}`)
  ) {
    throw new Error("Không được phép đọc tệp chứa bí mật hệ thống (.env / credentials).");
  }
  const ext = path.extname(abs).toLowerCase();
  if (!ALL_DELIVERABLE_EXTS.has(ext)) {
    throw new Error(`Định dạng tệp '${ext}' không nằm trong danh sách báo cáo hỗ trợ.`);
  }
  if (!fs.existsSync(abs) || !fs.statSync(abs).isFile()) {
    throw new Error(`Không tìm thấy tệp kết quả '${cleanRel}'.`);
  }
  return { root, abs, cleanRel: path.relative(root, abs).replace(/\\/g, "/"), ext };
}

export function getCompletedDeliverablesOverview() {
  const root = getGroupRoot();
  const cfg = getCompanyConfig();
  const readState = loadReadState();
  const dispatches = loadDispatchHistory();

  const dispatchCountByRel = new Map<string, number>();
  for (const d of dispatches) {
    const key = normalizeRelPath(d.relative_path);
    dispatchCountByRel.set(key, (dispatchCountByRel.get(key) || 0) + 1);
  }

  // Read all post-task logs
  const logsPath = path.join(root, "00-HE-THONG-THONG-TIN-CHUNG", "06-KY-UC-VA-KINH-NGHIEM", "TASK_EXECUTION_LOGS.jsonl");
  const postLogsByTask = new Map<string, any>();
  const allPostLogs: any[] = [];
  if (fs.existsSync(logsPath)) {
    for (const line of fs.readFileSync(logsPath, "utf-8").split(/\r?\n/)) {
      if (!line.trim()) continue;
      try {
        const obj = JSON.parse(line);
        allPostLogs.push(obj);
        if (obj.task_id) postLogsByTask.set(obj.task_id, obj);
      } catch {}
    }
  }
  allPostLogs.reverse();

  const artifacts: DeliverableArtifact[] = [];
  const usedSlugs = new Set<string>();

  const allocateSlug = (deptCode: string, folderKind: string, filename: string): string => {
    const base = buildReportSeoSlug(deptCode, folderKind, filename);
    if (!usedSlugs.has(base)) {
      usedSlugs.add(base);
      return base;
    }
    let idx = 2;
    while (usedSlugs.has(`${base}-${idx}`)) idx++;
    const unique = `${base}-${idx}`;
    usedSlugs.add(unique);
    return unique;
  };

  const pushArtifact = (
    deptId: string,
    deptName: string,
    deptCode: string,
    folderKind: DeliverableArtifact["folder_kind"],
    abs: string,
    filename: string
  ) => {
    const ext = path.extname(filename).toLowerCase();
    if (!ALL_DELIVERABLE_EXTS.has(ext)) return;
    // Skip internal machine ledgers, watchdogs, activity logs, and chat transcripts from Chairman Report list
    const upperName = filename.toUpperCase();
    const INTERNAL_LOG_EXACT = new Set([
      "REPORT_READ_STATE.JSON",
      "REPORT_DISPATCH_LOG.JSON",
      "SYSTEM_CONTROL_STATE.JSON",
      "DAILY_ADS_WATCHDOG.JSON",
      "ACTION_ACTIVITY_LOG.JSON",
      "CEO_CHAT_HISTORY.JSON",
      "CHAT_MODEL_PREFS.JSON",
      "SYSTEM_SETTINGS.JSON",
      "NEXTAI_DAEMON_STATE.JSON",
      "RUNTIME_EXECUTION_JOBS.JSON",
      "RUNTIME_BASE_CONFIG.JSON",
      "ESCALATIONS_CHU_TICH.JSON",
      "EXECUTIVE_REPORT_CHAIRMAN.JSON",
      "DEPARTMENT_REPORT.JSON",
      "POST_TASK_LOGS.JSONL",
      "DEPARTMENT_MEMORY.MD",
      "BROWSER_AUTH_VAULT.JSON",
      "PRODUCT_COSTBASE_LEDGER.JSON",
    ]);
    if (
      INTERNAL_LOG_EXACT.has(upperName) ||
      /^DEPARTMENT_CHAT_/i.test(filename) ||
      /_CHAT_HISTORY\./i.test(filename) ||
      /^ACTION_ACTIVITY_LOG/i.test(filename) ||
      /^DAILY_ADS_WATCHDOG/i.test(filename)
    ) {
      return;
    }
    const st = fs.statSync(abs);
    const rel = path.relative(root, abs).replace(/\\/g, "/");
    const fnCheck = validateCompliantFileName(filename);
    const readEntry = readState.read_map[rel];
    const hasReadEntry = Boolean(readEntry);
    const updatedSinceRead = hasReadEntry && st.mtimeMs > (readEntry.read_mtime_ms || 0) + 1500;
    const isRead = hasReadEntry && !updatedSinceRead;
    const seoSlug = allocateSlug(deptCode, folderKind, filename);

    artifacts.push({
      id: `${deptCode}-${folderKind}-${filename}`,
      seo_slug: seoSlug,
      seo_url: `/bao-cao/${seoSlug}`,
      department_id: deptId,
      department_name: deptName,
      department_code: deptCode,
      folder_kind: folderKind,
      filename,
      relative_path: rel,
      size_bytes: st.size,
      mtime_ms: Math.round(st.mtimeMs),
      updated_at: formatDate(st.mtime),
      ext,
      is_binary_office: BINARY_OFFICE_EXTS.has(ext),
      filename_compliant: fnCheck.valid,
      is_read: isRead,
      updated_since_read: updatedSinceRead,
      read_at: readEntry?.read_at || null,
      dispatch_count: dispatchCountByRel.get(rel) || 0,
    });
  };

  for (const d of cfg.departments_registry || []) {
    const deptDir = path.join(root, d.path);
    const folders: Array<"BAO-CAO" | "SAN-PHAM" | "PHAN-BIEN"> = ["BAO-CAO", "SAN-PHAM", "PHAN-BIEN"];
    for (const folder of folders) {
      const dir = path.join(deptDir, folder);
      if (!fs.existsSync(dir)) continue;
      for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        if (!entry.isFile()) continue;
        pushArtifact(d.id, d.name, d.code, folder, path.join(dir, entry.name), entry.name);
      }
    }
  }

  // Chairman executive reports
  const chDir = path.join(root, "00-BAO-CAO-CHU-TICH");
  if (fs.existsSync(chDir)) {
    for (const entry of fs.readdirSync(chDir, { withFileTypes: true })) {
      if (!entry.isFile()) continue;
      pushArtifact("orch-vp-chu-tich", "BÁO CÁO CHỦ TỊCH", "VPCT", "CHU-TICH", path.join(chDir, entry.name), entry.name);
    }
  }

  // BUSINESS DATA/OUT = cleaned data, health reports, finished products (IN has its own dedicated /du-lieu-doanh-nghiep view)
  const SKIP_BIZ_DIRS = new Set([".venv", "venv", "node_modules", "__pycache__", ".pytest_cache", ".git", ".next"]);
  const scanBusinessZoneRecursive = (
    dir: string,
    zone: "IN" | "OUT",
    folderKind: "BUSINESS-IN" | "BUSINESS-OUT",
    deptName: string,
    deptCode: string
  ) => {
    if (!fs.existsSync(dir)) return;
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const low = entry.name.toLowerCase();
      if (entry.name.startsWith(".") || entry.name.startsWith("~$") || low === "desktop.ini" || low.startsWith(".env")) continue;
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        if (SKIP_BIZ_DIRS.has(low)) continue;
        scanBusinessZoneRecursive(full, zone, folderKind, deptName, deptCode);
      } else if (entry.isFile()) {
        pushArtifact("orch-vp-chu-tich", deptName, deptCode, folderKind, full, entry.name);
      }
    }
  };
  scanBusinessZoneRecursive(
    path.join(root, "BUSINESS DATA", "OUT"),
    "OUT",
    "BUSINESS-OUT",
    "BUSINESS DATA · ĐẦU RA (OUT)",
    "BIZ-OUT"
  );

  // Sort strictly newest-first so default page 1 always displays the 10 latest reports
  artifacts.sort((a, b) => b.mtime_ms - a.mtime_ms);

  const slugByRel = new Map(artifacts.map((a) => [a.relative_path, a.seo_slug]));

  const completedTasks: CompletedTaskWithEvidence[] = [];
  for (const d of cfg.departments_registry || []) {
    const deptDir = path.join(root, d.path);
    try {
      const dt = getDepartmentTasks(d.id);
      for (const t of dt.tasks) {
        if (t.status === "COMPLETED" || t.status === "DIRECTOR_RESOLVED") {
          const logRec = postLogsByTask.get(t.task_id);
          let linkedRel = "";
          const candidateName = t.output_artifact_path || logRec?.output_file || "";
          if (candidateName) {
            const p1 = path.join(root, candidateName);
            const p2 = path.join(deptDir, "BAO-CAO", path.basename(candidateName));
            const p3 = path.join(deptDir, "SAN-PHAM", path.basename(candidateName));
            if (fs.existsSync(p1)) linkedRel = path.relative(root, p1).replace(/\\/g, "/");
            else if (fs.existsSync(p2)) linkedRel = path.relative(root, p2).replace(/\\/g, "/");
            else if (fs.existsSync(p3)) linkedRel = path.relative(root, p3).replace(/\\/g, "/");
          }
          if (!linkedRel) {
            const repFile = path.join(deptDir, "BAO-CAO", "department_report.json");
            if (fs.existsSync(repFile)) linkedRel = path.relative(root, repFile).replace(/\\/g, "/");
          }
          completedTasks.push({
            ...t,
            has_post_task_log: Boolean(logRec),
            post_log_summary: logRec?.summary || t.output_summary || t.director_action_note || "",
            post_log_memory: logRec?.memory || "",
            post_log_lesson: logRec?.lesson_learned || "",
            linked_artifact_rel_path: linkedRel,
            linked_artifact_slug: slugByRel.get(linkedRel) || "",
          });
        }
      }
    } catch {}
  }

  const unreadCount = artifacts.filter((a) => !a.is_read).length;
  const readCount = artifacts.length - unreadCount;

  return {
    summary: {
      completed_tasks_total: completedTasks.length,
      completed_live_count: completedTasks.filter((t) => t.data_origin === "LIVE").length,
      completed_demo_count: completedTasks.filter((t) => t.data_origin === "DEMO_SEED").length,
      artifacts_total: artifacts.length,
      unread_count: unreadCount,
      read_count: readCount,
      post_logs_total: allPostLogs.length,
      dispatches_total: dispatches.length,
    },
    completed_tasks: completedTasks,
    artifacts,
    post_logs: allPostLogs.slice(0, 40),
    recent_dispatches: dispatches.slice(0, 25),
  };
}

export function findDeliverableBySlugOrPath(slugOrPath: string): DeliverableArtifact | null {
  const ov = getCompletedDeliverablesOverview();
  const clean = (slugOrPath || "").trim();
  const norm = normalizeRelPath(clean);
  return (
    ov.artifacts.find((a) => a.seo_slug === clean || a.relative_path === norm || a.filename === clean) ||
    null
  );
}

export function markDeliverableReadState(
  relativePathOrSlug: string,
  read: boolean,
  actor = "Chủ tịch Tony Phạm"
): { relative_path: string; is_read: boolean; read_at: string | null } {
  const matched = findDeliverableBySlugOrPath(relativePathOrSlug);
  const rel = matched ? matched.relative_path : resolveSafeDeliverableAbs(relativePathOrSlug).cleanRel;
  const { abs } = resolveSafeDeliverableAbs(rel);
  const st = fs.statSync(abs);

  const state = loadReadState();
  if (read) {
    const readAt = nowFullStr();
    state.read_map[rel] = {
      read_at: readAt,
      read_mtime_ms: Math.round(st.mtimeMs),
      read_by: actor,
    };
    state.updated_at = readAt;
    writeJsonSafe(getReadStatePath(), state);
    return { relative_path: rel, is_read: true, read_at: readAt };
  } else {
    delete state.read_map[rel];
    state.updated_at = nowFullStr();
    writeJsonSafe(getReadStatePath(), state);
    return { relative_path: rel, is_read: false, read_at: null };
  }
}

export function markAllDeliverablesRead(departmentId = "", actor = "Chủ tịch Tony Phạm"): { marked_count: number } {
  const ov = getCompletedDeliverablesOverview();
  const state = loadReadState();
  const readAt = nowFullStr();
  let count = 0;

  for (const a of ov.artifacts) {
    if (departmentId && a.department_id !== departmentId) continue;
    if (!a.is_read) {
      state.read_map[a.relative_path] = {
        read_at: readAt,
        read_mtime_ms: a.mtime_ms,
        read_by: actor,
      };
      count++;
    }
  }
  state.updated_at = readAt;
  writeJsonSafe(getReadStatePath(), state);
  return { marked_count: count };
}

export function readDeliverableFileSafely(
  relativePathOrSlug: string,
  opts?: { autoMarkRead?: boolean; originUrl?: string }
): {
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
} {
  const matched = findDeliverableBySlugOrPath(relativePathOrSlug);
  const { abs, cleanRel, ext } = resolveSafeDeliverableAbs(matched ? matched.relative_path : relativePathOrSlug);
  const st = fs.statSync(abs);

  let isRead = matched?.is_read ?? false;
  let readAt = matched?.read_at ?? null;
  if (opts?.autoMarkRead) {
    const res = markDeliverableReadState(cleanRel, true);
    isRead = res.is_read;
    readAt = res.read_at;
  }

  const isBinaryOffice = BINARY_OFFICE_EXTS.has(ext);
  let content = "";
  let truncated = false;
  let docsHtml = "";

  if (isBinaryOffice) {
    content = `Tệp văn phòng định dạng nhị phân (${ext.toUpperCase()} — ${st.size} bytes).\nHãy dùng nút Tải xuống để mở trực tiếp bằng Microsoft Word / Excel / PDF Viewer.`;
    docsHtml = `<p>Tệp văn phòng nhị phân <strong>${ext.toUpperCase()}</strong> (${st.size} bytes). Bấm <strong>Tải File gốc</strong> để mở trực tiếp bằng ứng dụng văn phòng.</p>`;
  } else {
    const MAX_BYTES = 220 * 1024;
    content = fs.readFileSync(abs, "utf-8");
    if (Buffer.byteLength(content, "utf-8") > MAX_BYTES) {
      content = content.slice(0, MAX_BYTES) + "\n\n... [Nội dung quá dài, đã rút gọn hiển thị ở 220KB] ...";
      truncated = true;
    }
    docsHtml = renderOfficeDocsBodyHtml(ext, content);
  }

  const deptCode = matched?.department_code || "VPCT";
  const folderKind = matched?.folder_kind || "BAO-CAO";
  const seoSlug = matched?.seo_slug || buildReportSeoSlug(deptCode, folderKind, path.basename(abs));

  return {
    filename: path.basename(abs),
    relative_path: cleanRel,
    seo_slug: seoSlug,
    seo_url: `/bao-cao/${seoSlug}`,
    department_id: matched?.department_id || "orch-vp-chu-tich",
    department_name: matched?.department_name || "Tập đoàn NextAI",
    department_code: deptCode,
    folder_kind: folderKind,
    ext,
    is_binary_office: isBinaryOffice,
    size_bytes: st.size,
    updated_at: formatDate(st.mtime),
    truncated,
    filename_compliant: validateCompliantFileName(path.basename(abs)).valid,
    is_read: isRead,
    read_at: readAt,
    content,
    docs_html: docsHtml,
  };
}

export function buildOfficeExportPayload(relativePathOrSlug: string, originUrl = "http://127.0.0.1:3000"): {
  input: OfficeExportInput;
  absPath: string;
} {
  const fileData = readDeliverableFileSafely(relativePathOrSlug, { autoMarkRead: false });
  const { abs } = resolveSafeDeliverableAbs(fileData.relative_path);
  const baseOrigin = originUrl.replace(/\/+$/, "");
  return {
    absPath: abs,
    input: {
      filename: fileData.filename,
      relative_path: fileData.relative_path,
      department_name: fileData.department_name,
      department_code: fileData.department_code,
      folder_kind: fileData.folder_kind,
      updated_at: fileData.updated_at,
      size_bytes: fileData.size_bytes,
      filename_compliant: fileData.filename_compliant,
      is_read: fileData.is_read,
      seo_url: `${baseOrigin}${fileData.seo_url}`,
      ext: fileData.ext,
      content: fileData.content,
    },
  };
}

export async function dispatchReportDeliverable(params: {
  slugOrPath: string;
  channel: "INTERNAL_DEPARTMENT" | "EMAIL" | "WEBHOOK" | "SHARE_LINK";
  format: "docx" | "xlsx" | "docs" | "original";
  recipient: string;
  note?: string;
  originUrl?: string;
  actor?: string;
}): Promise<{
  record: ReportDispatchRecord;
  share_url: string;
  download_url: string;
  mailto_url?: string;
}> {
  const fileData = readDeliverableFileSafely(params.slugOrPath, { autoMarkRead: false });
  const baseOrigin = (params.originUrl || "http://127.0.0.1:3000").replace(/\/+$/, "");
  const shareUrl = `${baseOrigin}${fileData.seo_url}`;
  const downloadUrl = `${baseOrigin}/api/deliverables/export?slug=${encodeURIComponent(fileData.seo_slug)}&format=${encodeURIComponent(params.format)}`;
  const actor = params.actor || "Chủ tịch Tony Phạm";
  const note = (params.note || "").trim();
  const recipient = (params.recipient || "").trim();

  let status: ReportDispatchRecord["status"] = "DELIVERED";
  let statusDetail = "";
  let mailtoUrl: string | undefined;

  if (params.channel === "INTERNAL_DEPARTMENT") {
    const cfg = getCompanyConfig();
    const targetDept = (cfg.departments_registry || []).find((d: any) => d.id === recipient);
    if (!targetDept) {
      throw new Error(`Không tìm thấy phòng ban nhận '${recipient}'.`);
    }
    const dirFile = path.join(getGroupRoot(), targetDept.path, "YEU-CAU", "directives.json");
    const existing = readJsonSafe<any>(dirFile, { department_id: targetDept.id, directives: [] });
    if (!Array.isArray(existing.directives)) existing.directives = [];
    existing.directives.unshift({
      directive_id: `RPT-SHARE-${Date.now()}`,
      from: actor,
      type: "REPORT_SHARED",
      report_filename: fileData.filename,
      report_slug: fileData.seo_slug,
      report_format: params.format,
      share_url: shareUrl,
      download_url: downloadUrl,
      message: note || `Chủ tịch gửi báo cáo ${fileData.filename} (${params.format.toUpperCase()}) tới ${targetDept.name}.`,
      created_at: nowFullStr(),
      status: "RECEIVED",
    });
    writeJsonSafe(dirFile, existing);
    status = "DELIVERED";
    statusDetail = `Đã chuyển trực tiếp vào hộp chỉ thị của ${targetDept.name}.`;
  } else if (params.channel === "WEBHOOK") {
    if (!/^https?:\/\//i.test(recipient)) {
      throw new Error("Webhook URL phải bắt đầu bằng http:// hoặc https://");
    }
    try {
      const resp = await fetch(recipient, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          event: "NEXTAI_REPORT_SHARED",
          filename: fileData.filename,
          department: fileData.department_name,
          format: params.format,
          share_url: shareUrl,
          download_url: downloadUrl,
          note,
          sent_by: actor,
          sent_at: nowFullStr(),
        }),
        signal: AbortSignal.timeout(8000),
      });
      if (resp.ok) {
        status = "DELIVERED";
        statusDetail = `Webhook trả về HTTP ${resp.status} thành công.`;
      } else {
        status = "FAILED";
        statusDetail = `Webhook trả về HTTP ${resp.status} (${resp.statusText}).`;
      }
    } catch (err: any) {
      status = "FAILED";
      statusDetail = `Không kết nối được Webhook: ${err?.message || err}`;
    }
  } else if (params.channel === "EMAIL") {
    if (!recipient || !recipient.includes("@")) {
      throw new Error("Vui lòng nhập địa chỉ email người nhận hợp lệ.");
    }
    const formatLabel = params.format === "docx" ? "Word (.docx)" : params.format === "xlsx" ? "Excel (.xlsx)" : params.format === "docs" ? "Văn phòng Docs (.html)" : "File gốc";
    const subject = `[NextAI] Báo cáo: ${fileData.filename} (${fileData.department_name})`;
    const body = [
      `Kính gửi,`,
      ``,
      `${actor} chia sẻ báo cáo từ Tập đoàn NextAI:`,
      `- Tên báo cáo: ${fileData.filename}`,
      `- Đơn vị: ${fileData.department_name}`,
      `- Định dạng đề xuất: ${formatLabel}`,
      `- Xem trực tuyến (URL SEO): ${shareUrl}`,
      `- Tải xuống ${formatLabel}: ${downloadUrl}`,
      note ? `- Ghi chú: ${note}` : "",
      ``,
      `Trân trọng,`,
      `NextAI Group OS`,
    ]
      .filter(Boolean)
      .join("\n");
    mailtoUrl = `mailto:${encodeURIComponent(recipient)}?subject=${encodeURIComponent(subject)}&body=${encodeURIComponent(body)}`;
    status = "PREPARED_CLIENT";
    statusDetail = `Đã tạo email sẵn nội dung + link tải ${formatLabel} gửi tới ${recipient} và lưu lịch sử.`;
  } else {
    status = "DELIVERED";
    statusDetail = `Đã tạo link chia sẻ chuẩn SEO (${shareUrl}).`;
  }

  const record: ReportDispatchRecord = {
    dispatch_id: `DSP-${Date.now().toString(36).toUpperCase()}`,
    timestamp: nowFullStr(),
    relative_path: fileData.relative_path,
    filename: fileData.filename,
    seo_url: fileData.seo_url,
    channel: params.channel,
    format: params.format,
    recipient: recipient || "Link chia sẻ",
    note,
    status,
    status_detail: statusDetail,
    actor,
  };

  const logFile = readJsonSafe<{ updated_at: string; dispatches: ReportDispatchRecord[] }>(getDispatchLogPath(), {
    updated_at: "",
    dispatches: [],
  });
  if (!Array.isArray(logFile.dispatches)) logFile.dispatches = [];
  logFile.dispatches.unshift(record);
  logFile.dispatches = logFile.dispatches.slice(0, 200);
  logFile.updated_at = nowFullStr();
  writeJsonSafe(getDispatchLogPath(), logFile);

  return { record, share_url: shareUrl, download_url: downloadUrl, mailto_url: mailtoUrl };
}

const PROTECTED_SYSTEM_BASENAMES = new Set([
  "company.config.json",
  "department.manifest.json",
  "kpi.json",
  "directives.json",
  "agent_tasks.json",
  "department_report.json",
  "hr_agent_roster_master.json",
  "executive_report_chairman.json",
  "escalations_chu_tich.json",
  "action_activity_log.json",
  "ceo_chat_history.json",
  "inter_department_contracts.json",
  "report_read_state.json",
  "report_dispatch_log.json",
  "system_control_state.json",
  "ai_providers_registry.json",
  "connectors_registry.json",
  "agent_autonomy_registry.json",
  "tools.json",
  "resources.json",
  "department_memory.md",
  "post_task_logs.jsonl",
  "task_execution_logs.jsonl",
  "corporate_memory.jsonl",
  "agents.md",
  "gemini.md",
  "claude.md",
  "product_costbase_registry.json",
  "production_partners_registry.json",
  "fashion_supply_chain_state.json",
  "ads_watchdog_state.json",
  "ai_data_scope_policy.json",
]);

export function deleteDeliverableSafely(relativePathOrSlug: string): {
  filename: string;
  deleted_paths: string[];
} {
  const matched = findDeliverableBySlugOrPath(relativePathOrSlug);
  const { root, abs, cleanRel } = resolveSafeDeliverableAbs(matched ? matched.relative_path : relativePathOrSlug);
  const upperRel = cleanRel.toUpperCase();

  // Strict CT-09 guard: NEVER delete anything inside BUSINESS DATA/IN
  if (upperRel.startsWith("BUSINESS DATA/IN/") || upperRel === "BUSINESS DATA/IN") {
    throw new Error("Không được phép xóa tệp gốc READ-ONLY trong BUSINESS DATA/IN (Luật CT-09).");
  }

  const baseName = path.basename(abs);
  if (PROTECTED_SYSTEM_BASENAMES.has(baseName.toLowerCase())) {
    throw new Error(`Không được phép xóa tệp cấu hình lõi hệ thống '${baseName}'.`);
  }

  // Only allow deletion inside report / deliverable zones (OUT, BAO-CAO, SAN-PHAM, PHAN-BIEN, 00-BAO-CAO-CHU-TICH)
  const allowedZone =
    upperRel.startsWith("BUSINESS DATA/OUT/") ||
    upperRel.startsWith("00-BAO-CAO-CHU-TICH/") ||
    upperRel.includes("/BAO-CAO/") ||
    upperRel.includes("/SAN-PHAM/") ||
    upperRel.includes("/PHAN-BIEN/");

  if (!allowedZone) {
    throw new Error(`Chỉ cho phép xóa tệp báo cáo/thành phẩm trong thư mục BAO-CAO, SAN-PHAM hoặc BUSINESS DATA/OUT.`);
  }

  const deletedPaths: string[] = [];
  if (fs.existsSync(abs) && fs.statSync(abs).isFile()) {
    fs.unlinkSync(abs);
    deletedPaths.push(cleanRel);
  }

  // Also clean up exact-same-basename mirror copy across BUSINESS DATA/OUT & department BAO-CAO/SAN-PHAM so deleted report does not reappear
  const ovAfter = getCompletedDeliverablesOverview();
  for (const other of ovAfter.artifacts) {
    if (other.filename !== baseName) continue;
    const otherUpper = other.relative_path.toUpperCase();
    if (otherUpper.startsWith("BUSINESS DATA/IN/")) continue;
    const otherAbs = path.resolve(root, other.relative_path);
    if (otherAbs.startsWith(root + path.sep) && fs.existsSync(otherAbs) && fs.statSync(otherAbs).isFile()) {
      try {
        fs.unlinkSync(otherAbs);
        deletedPaths.push(other.relative_path);
      } catch {}
    }
  }

  // Remove deleted paths from REPORT_READ_STATE.json
  const state = loadReadState();
  let changed = false;
  for (const rel of deletedPaths) {
    if (state.read_map[rel]) {
      delete state.read_map[rel];
      changed = true;
    }
  }
  if (changed) {
    state.updated_at = nowFullStr();
    writeJsonSafe(getReadStatePath(), state);
  }

  return { filename: baseName, deleted_paths: deletedPaths };
}
