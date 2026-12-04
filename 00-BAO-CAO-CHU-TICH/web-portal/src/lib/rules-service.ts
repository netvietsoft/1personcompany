import crypto from "crypto";
import fs from "fs";
import path from "path";
import { getCompanyConfig, getGroupRoot, readJsonSafe, writeJsonSafe } from "./corp-service";
import { getPool, probeMySql } from "./db";

export const CORE_RULE_SPECS = [
  { key: "index", title: "00. Bảng lệnh đọc trước (Pre-Flight Gate)", rel: "Rule_for_Agents/00_INDEX_READ_FIRST.md" },
  { key: "corporate", title: "01. Luật cứng toàn Tập đoàn", rel: "Rule_for_Agents/01_CORPORATE_HARD_RULES.md" },
  { key: "redlines", title: "02. 15 Việc TUYỆT ĐỐI CẤM (Red Lines)", rel: "Rule_for_Agents/02_DO_NOT_DO_RED_LINES.md" },
  { key: "naming", title: "03. Luật cứng đặt tên File & Báo cáo", rel: "Rule_for_Agents/03_FILE_NAMING_HARD_RULE.md" },
  { key: "post_task", title: "04. Bắt buộc 6 mục sau khi xong việc", rel: "Rule_for_Agents/04_POST_TASK_MANDATORY_PROTOCOL.md" },
] as const;

export const HARD_FILENAME_REGEX =
  /^[A-Za-z0-9-]+_[A-Za-z0-9-]+_PHONG-[A-Za-z0-9-]+_(0[1-9]|[12][0-9]|3[01])_(0[1-9]|1[0-2])_[0-9]{4}\.[A-Za-z0-9]+$/;

export interface PostTaskRecord {
  record_id: string;
  timestamp: string;
  date_dmy: string;
  department_id: string;
  department_name: string;
  agent: string;
  task_id: string;
  status: string;
  model_used: string;
  output_file: string;
  filename_compliant: boolean;
  summary: string;
  memory: string;
  error: string;
  distilled_error_id: string | null;
  lesson_learned: string;
}

function nowParts(): { iso: string; dmy: string; stamp: string } {
  const d = new Date();
  const p = (n: number) => String(n).padStart(2, "0");
  return {
    iso: `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`,
    dmy: `${p(d.getDate())}_${p(d.getMonth() + 1)}_${d.getFullYear()}`,
    stamp: `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}`,
  };
}

export function stripVietnameseToSlug(input: string): string {
  const noD = input.replace(/đ/g, "d").replace(/Đ/g, "D");
  const normalized = noD.normalize("NFKD").replace(/[\u0300-\u036f]/g, "");
  const clean = normalized.replace(/[^A-Za-z0-9-]+/g, "-").replace(/^-+|-+$/g, "").replace(/-{2,}/g, "-");
  return clean || "BaoCao";
}

export function buildCompliantFileName(params: {
  title: string;
  agent: string;
  dept_code: string;
  ext?: string;
  date_dmy?: string;
}): string {
  const t = stripVietnameseToSlug(params.title || "BaoCao");
  const a = stripVietnameseToSlug(params.agent || "Agent");
  const dRaw = stripVietnameseToSlug(params.dept_code || "CEO").toUpperCase();
  const d = dRaw.startsWith("PHONG-") ? dRaw : `PHONG-${dRaw}`;
  const dt = params.date_dmy?.trim() || nowParts().dmy;
  const ext = (params.ext || "md").replace(/[^A-Za-z0-9]/g, "") || "md";
  return `${t}_${a}_${d}_${dt}.${ext}`;
}

export function validateCompliantFileName(filename: string): { valid: boolean; message: string } {
  const base = path.basename((filename || "").trim());
  if (HARD_FILENAME_REGEX.test(base)) {
    return {
      valid: true,
      message: `HỢP LỆ: '${base}' đạt 100% luật cứng <TenFileHoacBaoCao>_<TenAgent>_PHONG-<XXX>_<DD_MM_YYYY>.<ext>.`,
    };
  }
  return {
    valid: false,
    message: `VI PHẠM LUẬT CỨNG: '${base}' chưa đúng chuẩn <TenFileHoacBaoCao>_<TenAgent>_PHONG-<XXX>_<DD_MM_YYYY>.<ext> (VD: BaoCaoKPI_ThanhTung_PHONG-MKT_30_11_2026.md).`,
  };
}

function readJsonlSafe<T>(filePath: string, limit = 40): T[] {
  if (!fs.existsSync(filePath)) return [];
  const lines = fs
    .readFileSync(filePath, "utf-8")
    .split(/\r?\n/)
    .map((x) => x.trim())
    .filter(Boolean);
  const out: T[] = [];
  for (let i = lines.length - 1; i >= 0 && out.length < limit; i--) {
    try {
      out.push(JSON.parse(lines[i]));
    } catch {}
  }
  return out;
}

const LOCK_SLEEP_BUF = new Int32Array(new SharedArrayBuffer(4));

/**
 * BGS v2.6 P2 #4: Cross-process exclusive file lock (`wx` lockfile) serializing ALL writers
 * (recordPostTaskCompliance, deleteDepartmentPostTaskLog, pruneExpiredDepartmentPostTaskLogs,
 * event-projector, runtime-coordinator) on `POST_TASK_LOGS.jsonl` so concurrent prune + append
 * can NEVER lose newly appended log lines!
 */
export function withPostTaskLogLockSync<T>(logPath: string, fn: () => T, timeoutMs = 5000): T {
  const lockPath = `${logPath}.lock`;
  fs.mkdirSync(path.dirname(logPath), { recursive: true });
  const deadline = Date.now() + timeoutMs;
  let fd: number | null = null;

  while (true) {
    try {
      fd = fs.openSync(lockPath, "wx");
      fs.writeFileSync(fd, JSON.stringify({ pid: process.pid, at: Date.now() }), "utf-8");
      break;
    } catch (err: any) {
      if (err?.code !== "EEXIST") throw err;
      try {
        const st = fs.statSync(lockPath);
        if (Date.now() - st.mtimeMs > 15_000) {
          fs.unlinkSync(lockPath);
          continue;
        }
      } catch {}
      if (Date.now() >= deadline) {
        throw new Error(`Hết thời gian chờ khóa tệp hậu kiểm '${path.basename(logPath)}'.`);
      }
      Atomics.wait(LOCK_SLEEP_BUF, 0, 0, 15);
    }
  }

  try {
    return fn();
  } finally {
    if (fd !== null) {
      try {
        fs.closeSync(fd);
      } catch {}
    }
    try {
      fs.unlinkSync(lockPath);
    } catch {}
  }
}

function appendJsonl(filePath: string, obj: any): void {
  withPostTaskLogLockSync(filePath, () => {
    fs.mkdirSync(path.dirname(filePath), { recursive: true });
    fs.appendFileSync(filePath, JSON.stringify(obj) + "\n", "utf-8");
  });
}

export function getRuleHubOverview() {
  const root = getGroupRoot();
  const ruleRoot = path.join(root, "Rule_for_Agents");
  const manifest = readJsonSafe<any>(path.join(ruleRoot, "rules_manifest.json"), {});
  const ledgerDir = path.join(root, "00-HE-THONG-THONG-TIN-CHUNG", "06-KY-UC-VA-KINH-NGHIEM");

  const coreFiles = CORE_RULE_SPECS.map((item) => {
    const abs = path.join(root, item.rel);
    const exists = fs.existsSync(abs);
    const content = exists ? fs.readFileSync(abs, "utf-8") : "";
    return {
      ...item,
      exists,
      content,
      sha256: sha256Text(content),
    };
  });

  const departmentRules = (manifest.department_rules || []).map((d: any) => {
    const abs = path.join(root, d.rule_file);
    const exists = fs.existsSync(abs);
    const content = exists ? fs.readFileSync(abs, "utf-8") : "";
    return {
      ...d,
      exists,
      content,
      sha256: sha256Text(content),
    };
  });

  const logs = readJsonlSafe<PostTaskRecord>(path.join(ledgerDir, "TASK_EXECUTION_LOGS.jsonl"), 30);
  const memories = readJsonlSafe<any>(path.join(ledgerDir, "CORPORATE_MEMORY.jsonl"), 25);
  const lessonsData = readJsonSafe<any>(path.join(ledgerDir, "LESSONS_LEARNED.json"), { lessons: [] });

  const checkedWithFile = logs.filter((l) => Boolean(l.output_file));
  const compliantFiles = checkedWithFile.filter((l) => l.filename_compliant !== false).length;

  return {
    manifest,
    core_rules: coreFiles,
    department_rules: departmentRules,
    compliance_summary: {
      core_rules_ready: coreFiles.filter((f) => f.exists).length,
      core_rules_total: coreFiles.length,
      dept_rules_ready: departmentRules.filter((d: any) => d.exists).length,
      dept_rules_total: departmentRules.length,
      total_logs: logs.length,
      total_memories: memories.length,
      total_lessons: (lessonsData.lessons || []).length,
      filename_compliance_pct: checkedWithFile.length === 0 ? 100 : Math.round((compliantFiles / checkedWithFile.length) * 100),
    },
    recent_logs: logs,
    recent_memories: memories,
    recent_lessons: (lessonsData.lessons || []).slice(0, 25),
  };
}

export function recordPostTaskCompliance(payload: {
  department_id: string;
  agent: string;
  task_id: string;
  status: string;
  summary: string;
  memory: string;
  error?: string;
  lesson_learned: string;
  model_used?: string;
  output_file?: string;
  distill_error_title?: string;
  distill_root_cause?: string;
  distill_guardrail?: string;
}): {
  record: PostTaskRecord;
  filename_check: { valid: boolean; message: string };
  distilled_error_id: string | null;
} {
  const root = getGroupRoot();
  const ledgerDir = path.join(root, "00-HE-THONG-THONG-TIN-CHUNG", "06-KY-UC-VA-KINH-NGHIEM");
  const { iso, dmy, stamp } = nowParts();

  const cfg = getCompanyConfig();
  const dept = (cfg.departments_registry || []).find(
    (d: any) => d.id === payload.department_id || d.code === payload.department_id
  );
  const deptId = dept?.id || payload.department_id;
  const deptName = dept?.name || payload.department_id;

  const fileCheck = payload.output_file?.trim()
    ? validateCompliantFileName(payload.output_file)
    : { valid: true, message: "Không đính kèm file đầu ra mới." };

  let distilledErrorId: string | null = null;
  if (payload.distill_error_title?.trim()) {
    const errJsonPath = path.join(root, "00-HE-THONG-THONG-TIN-CHUNG", "02-CHUNG-CAT-LOI", "errors_registry.json");
    const errMdPath = path.join(root, "00-HE-THONG-THONG-TIN-CHUNG", "02-CHUNG-CAT-LOI", "CORPORATE_ERRORS.md");
    const reg = readJsonSafe<any>(errJsonPath, { schema_version: "1.0.0", errors: [] });
    const list = reg.errors || [];
    distilledErrorId = `ERR-${String(list.length + 1).padStart(3, "0")}`;
    const errItem = {
      id: distilledErrorId,
      title: payload.distill_error_title.trim(),
      department: deptId,
      severity: "HIGH",
      symptom: payload.error?.trim() || payload.distill_error_title.trim(),
      root_cause: payload.distill_root_cause?.trim() || payload.error?.trim() || "Phát sinh khi thực thi đầu việc.",
      guardrail: payload.distill_guardrail?.trim() || "Kiểm tra điều kiện đầu vào trước khi thực thi.",
      reusable_for_future_companies: true,
      status: "DISTILLED_ACTIVE",
      recorded_at: iso,
    };
    list.push(errItem);
    reg.errors = list;
    writeJsonSafe(errJsonPath, reg);
    if (fs.existsSync(errMdPath)) {
      fs.appendFileSync(
        errMdPath,
        `\n### ${distilledErrorId} — ${errItem.title}\n- **Phòng phát sinh:** \`${deptId}\` (${iso})\n- **Nguyên nhân gốc:** ${errItem.root_cause}\n- **Rào chắn phòng ngừa:** ${errItem.guardrail}\n`,
        "utf-8"
      );
    }
  }

  const record: PostTaskRecord = {
    // BGS v2.6 P2 #4: Unique per-record suffix prevents same-second `POST-${stamp}` collisions!
    record_id: `POST-${stamp}-${crypto.randomBytes(4).toString("hex").toUpperCase()}`,
    timestamp: iso,
    date_dmy: dmy,
    department_id: deptId,
    department_name: deptName,
    agent: payload.agent.trim(),
    task_id: payload.task_id.trim(),
    status: payload.status || "COMPLETED",
    model_used: payload.model_used?.trim() || "auto-routed",
    output_file: payload.output_file?.trim() || "",
    filename_compliant: fileCheck.valid,
    summary: payload.summary.trim(),
    memory: payload.memory.trim(),
    error: payload.error?.trim() || "NONE",
    distilled_error_id: distilledErrorId,
    lesson_learned: payload.lesson_learned.trim() || "Hoàn thành đầu việc đúng chuẩn và đã đóng đủ 6 mục hậu kiểm.",
  };

  // 1. Central Log + Memory + Lessons
  appendJsonl(path.join(ledgerDir, "TASK_EXECUTION_LOGS.jsonl"), record);
  appendJsonl(path.join(ledgerDir, "CORPORATE_MEMORY.jsonl"), {
    timestamp: iso,
    department_id: deptId,
    department_name: deptName,
    agent: record.agent,
    task_id: record.task_id,
    memory: record.memory,
  });

  const lessonsPath = path.join(ledgerDir, "LESSONS_LEARNED.json");
  const lessonsReg = readJsonSafe<any>(lessonsPath, { schema_version: "1.0.0", lessons: [] });
  const lessonItem = {
    lesson_id: `LSN-${String((lessonsReg.lessons || []).length + 1).padStart(3, "0")}`,
    timestamp: iso,
    department_id: deptId,
    department_name: deptName,
    agent: record.agent,
    task_id: record.task_id,
    lesson: record.lesson_learned,
    related_error: record.error,
    distilled_error_id: distilledErrorId,
  };
  lessonsReg.lessons = [lessonItem, ...(lessonsReg.lessons || [])];
  writeJsonSafe(lessonsPath, lessonsReg);

  // 2. Per-department Log + Memory
  if (dept?.path) {
    const deptDir = path.join(root, dept.path);
    appendJsonl(path.join(deptDir, "BAO-CAO", "POST_TASK_LOGS.jsonl"), record);
    const deptMemMd = path.join(deptDir, "BAO-CAO", "DEPARTMENT_MEMORY.md");
    fs.mkdirSync(path.dirname(deptMemMd), { recursive: true });
    if (!fs.existsSync(deptMemMd)) {
      fs.writeFileSync(deptMemMd, `# SỔ KÝ ỨC & KINH NGHIỆM — ${deptName}\n\n`, "utf-8");
    }
    fs.appendFileSync(
      deptMemMd,
      `- **[${iso}] \`${record.task_id}\` (${record.agent} · ${record.status}):** Memory: ${record.memory} | Error: ${record.error} | Kinh nghiệm: ${record.lesson_learned}\n`,
      "utf-8"
    );
  }

  return { record, filename_check: fileCheck, distilled_error_id: distilledErrorId };
}

export const POST_TASK_LOG_TTL_HOURS = 48;
export const POST_TASK_LOG_TTL_MS = POST_TASK_LOG_TTL_HOURS * 60 * 60 * 1000;

export function parsePostTaskTimestampMs(ts: unknown): number | null {
  const raw = String(ts || "").trim();
  if (!raw) return null;
  // Format "YYYY-MM-DD HH:MM:SS" is stored in Vietnam time (+07:00)
  if (/^\d{4}-\d{2}-\d{2}\s+\d{2}:\d{2}:\d{2}$/.test(raw)) {
    const parsed = Date.parse(raw.replace(" ", "T") + "+07:00");
    return Number.isFinite(parsed) ? parsed : null;
  }
  const parsed = Date.parse(raw);
  return Number.isFinite(parsed) ? parsed : null;
}

function writeJsonlAtomic(filePath: string, records: any[]): void {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  const content = records.length > 0 ? records.map((r) => JSON.stringify(r)).join("\n") + "\n" : "";
  const tmp = `${filePath}.tmp.${process.pid}.${Date.now()}.${crypto.randomBytes(3).toString("hex")}`;
  const sab = new SharedArrayBuffer(4);
  const ia = new Int32Array(sab);
  try {
    fs.writeFileSync(tmp, content, "utf-8");
    let lastErr: any = null;
    for (let attempt = 0; attempt < 6; attempt++) {
      try {
        fs.renameSync(tmp, filePath);
        return;
      } catch (e: any) {
        lastErr = e;
        if (e?.code !== "EPERM" && e?.code !== "EBUSY" && e?.code !== "EACCES") throw e;
        try {
          Atomics.wait(ia, 0, 0, 20 * (attempt + 1));
        } catch {}
      }
    }
    throw lastErr;
  } finally {
    try {
      if (fs.existsSync(tmp)) fs.unlinkSync(tmp);
    } catch {}
  }
}

export function pruneExpiredDepartmentPostTaskLogs(
  departmentId?: string,
  ttlHours = POST_TASK_LOG_TTL_HOURS
): { pruned_count: number; remaining_count: number; departments_checked: number } {
  const root = getGroupRoot();
  const cfg = getCompanyConfig();
  const depts = (cfg.departments_registry || []).filter(
    (d: any) => !departmentId || d.id === departmentId || d.code === departmentId
  );
  const cutoffMs = Date.now() - Math.max(1, ttlHours) * 60 * 60 * 1000;
  let prunedCount = 0;
  let remainingCount = 0;

  for (const dept of depts) {
    if (!dept?.path) continue;
    const logsPath = path.join(root, dept.path, "BAO-CAO", "POST_TASK_LOGS.jsonl");
    if (!fs.existsSync(logsPath)) continue;

    // BGS v2.6 P2 #4: Hold exclusive cross-process lock across read -> filter -> atomic rename
    // so concurrent appends from API / event-projector / Coordinator can NEVER be clobbered!
    withPostTaskLogLockSync(logsPath, () => {
      if (!fs.existsSync(logsPath)) return;
      const lines = fs.readFileSync(logsPath, "utf-8").split(/\r?\n/).filter((l) => l.trim());
      const kept: any[] = [];
      let removedHere = 0;

      for (const line of lines) {
        try {
          const obj = JSON.parse(line);
          const tsMs = parsePostTaskTimestampMs(obj?.timestamp);
          if (tsMs !== null && tsMs < cutoffMs) {
            removedHere++;
            continue;
          }
          kept.push(obj);
        } catch {
          // Drop malformed blank/broken lines safely
          removedHere++;
        }
      }

      if (removedHere > 0) {
        writeJsonlAtomic(logsPath, kept);
        prunedCount += removedHere;
      }
      remainingCount += kept.length;
    });
  }

  return {
    pruned_count: prunedCount,
    remaining_count: remainingCount,
    departments_checked: depts.length,
  };
}

export function deleteDepartmentPostTaskLog(params: {
  department_id: string;
  record_id?: string;
  task_id?: string;
  timestamp?: string;
  delete_all?: boolean;
}): { removed_count: number; remaining_count: number } {
  const root = getGroupRoot();
  const cfg = getCompanyConfig();
  const dept = (cfg.departments_registry || []).find(
    (d: any) => d.id === params.department_id || d.code === params.department_id
  );
  if (!dept?.path) {
    throw new Error(`Không tìm thấy phòng ban '${params.department_id}'.`);
  }

  const logsPath = path.join(root, dept.path, "BAO-CAO", "POST_TASK_LOGS.jsonl");
  if (!fs.existsSync(logsPath)) {
    return { removed_count: 0, remaining_count: 0 };
  }

  const targetRecId = String(params.record_id || "").trim();
  const targetTaskId = String(params.task_id || "").trim();
  const targetTs = String(params.timestamp || "").trim();
  if (!params.delete_all && !targetRecId && !targetTaskId) {
    throw new Error("Thiếu record_id hoặc task_id để xóa bản ghi hậu kiểm.");
  }

  return withPostTaskLogLockSync(logsPath, () => {
    if (!fs.existsSync(logsPath)) {
      return { removed_count: 0, remaining_count: 0 };
    }

    const lines = fs.readFileSync(logsPath, "utf-8").split(/\r?\n/).filter((l) => l.trim());
    const all: any[] = [];
    for (const line of lines) {
      try {
        all.push(JSON.parse(line));
      } catch {}
    }

    if (params.delete_all) {
      writeJsonlAtomic(logsPath, []);
      return { removed_count: all.length, remaining_count: 0 };
    }

    // BGS v2.6 P2 #4: Cross-check ALL supplied identity fields (record_id + task_id + timestamp)
    // so legacy records that share a same-second `POST-YYYYMMDDHHMMSS` ID NEVER delete the wrong task!
    let removed = 0;
    const kept: any[] = [];
    for (const item of all) {
      const itemRecId = String(item?.record_id || "").trim();
      const itemTaskId = String(item?.task_id || "").trim();
      const itemTs = String(item?.timestamp || "").trim();
      const recMatch = !targetRecId || itemRecId === targetRecId;
      const taskMatch = !targetTaskId || itemTaskId === targetTaskId;
      const tsMatch = !targetTs || itemTs === targetTs;
      if (recMatch && taskMatch && tsMatch && removed === 0) {
        removed++;
        continue;
      }
      kept.push(item);
    }

    if (removed > 0) {
      writeJsonlAtomic(logsPath, kept);
    }
    return { removed_count: removed, remaining_count: kept.length };
  });
}

// ============================================================================
// IN-WEB EDITING & MYSQL MIRROR FOR RULE_FOR_AGENTS, VISION, ERRORS & PLAYBOOKS
// Source of Truth: Markdown/JSON files on disk (100% AI Agents read directly).
// MySQL Mirror: `corporate_knowledge_docs` + `corporate_knowledge_revisions` +
//               `distilled_errors` + `proven_playbooks` (best-effort audit & search).
// ============================================================================

function realpathNativeSafe(p: string): string {
  const resolved = path.resolve(p);
  try {
    return fs.realpathSync.native ? fs.realpathSync.native(resolved) : fs.realpathSync(resolved);
  } catch {
    return resolved;
  }
}

function assertContainedInDir(baseDir: string, targetAbs: string, label: string): void {
  const baseReal = realpathNativeSafe(baseDir);
  const targetParentReal = realpathNativeSafe(path.dirname(targetAbs));
  const checkPath = fs.existsSync(targetAbs) ? realpathNativeSafe(targetAbs) : path.join(targetParentReal, path.basename(targetAbs));
  const bNorm = process.platform === "win32" ? baseReal.toLowerCase() : baseReal;
  const cNorm = process.platform === "win32" ? checkPath.toLowerCase() : checkPath;
  const rel = path.relative(bNorm, cNorm);
  if (!rel || rel.startsWith("..") || path.isAbsolute(rel)) {
    throw new Error(`Chặn đường dẫn thoát phạm vi '${label}': '${targetAbs}'.`);
  }
  if (fs.existsSync(targetAbs)) {
    const lst = fs.lstatSync(targetAbs);
    if (lst.isSymbolicLink()) {
      throw new Error(`Từ chối ghi đè symlink tại '${targetAbs}'.`);
    }
  }
}

function writeTextAtomic(filePath: string, content: string): void {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  const tmp = `${filePath}.tmp.${process.pid}.${Date.now()}`;
  fs.writeFileSync(tmp, content, "utf-8");
  fs.renameSync(tmp, filePath);
}

export function sha256Text(content: string): string {
  return crypto.createHash("sha256").update(content, "utf-8").digest("hex");
}

export class KnowledgeConflictError extends Error {
  statusCode = 409;
  conflict = true;
  current_content: string;
  current_sha256: string;
  current_version: number;
  expected_sha256: string;

  constructor(params: {
    message: string;
    current_content: string;
    current_sha256: string;
    current_version: number;
    expected_sha256: string;
  }) {
    super(params.message);
    this.name = "KnowledgeConflictError";
    this.current_content = params.current_content;
    this.current_sha256 = params.current_sha256;
    this.current_version = params.current_version;
    this.expected_sha256 = params.expected_sha256;
  }
}

async function lookupCurrentKnowledgeDocVersion(rawDocKey: string): Promise<number> {
  try {
    const ready = await ensureKnowledgeDocTables();
    if (!ready) return 1;
    const scopedKey = getScopedKnowledgeDocKey(rawDocKey);
    const pool = getPool();
    const [rows] = await pool.query(
      "SELECT version FROM corporate_knowledge_docs WHERE doc_key = ? LIMIT 1",
      [scopedKey]
    );
    const first = Array.isArray(rows) && rows[0] ? (rows[0] as { version?: number }) : null;
    return Number(first?.version || 1);
  } catch {
    return 1;
  }
}

function hashesMatchContent(expectedSha: string, currentContent: string): boolean {
  const exp = expectedSha.trim().toLowerCase();
  if (!exp) return true;
  const rawSha = sha256Text(currentContent);
  if (exp === rawSha) return true;
  const norm = currentContent.endsWith("\n") ? currentContent : currentContent + "\n";
  return exp === sha256Text(norm);
}

let knowledgeTablesReady = false;

export async function ensureKnowledgeDocTables(): Promise<boolean> {
  const dbStatus = await probeMySql();
  if (!dbStatus.connected) return false;
  if (knowledgeTablesReady) return true;
  try {
    const pool = getPool();
    await pool.query(`
      CREATE TABLE IF NOT EXISTS corporate_knowledge_docs (
        doc_key VARCHAR(120) PRIMARY KEY,
        doc_type ENUM('CORE_RULE','DEPT_RULE','VISION') NOT NULL,
        department_id VARCHAR(80) DEFAULT NULL,
        rel_path VARCHAR(300) NOT NULL,
        title VARCHAR(255) NOT NULL,
        content_md MEDIUMTEXT NOT NULL,
        sha256 CHAR(64) NOT NULL,
        version INT NOT NULL DEFAULT 1,
        updated_by VARCHAR(120) NOT NULL DEFAULT 'Chủ tịch',
        updated_at DATETIME DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
        INDEX idx_ckd_type (doc_type),
        INDEX idx_ckd_dept (department_id)
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
    `);
    await pool.query(`
      CREATE TABLE IF NOT EXISTS corporate_knowledge_revisions (
        id BIGINT AUTO_INCREMENT PRIMARY KEY,
        doc_key VARCHAR(120) NOT NULL,
        version INT NOT NULL DEFAULT 1,
        sha256 CHAR(64) NOT NULL,
        content_md MEDIUMTEXT NOT NULL,
        updated_by VARCHAR(120) NOT NULL DEFAULT 'Chủ tịch',
        note VARCHAR(300) DEFAULT '',
        created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
        INDEX idx_ckr_doc_ver (doc_key, version)
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
    `);
    knowledgeTablesReady = true;
    return true;
  } catch {
    return false;
  }
}

function getScopedKnowledgeDocKey(rawDocKey: string): string {
  const cfg = getCompanyConfig();
  const companyId = String(cfg?.company_id || cfg?.id || path.basename(getGroupRoot()) || "default")
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, "-")
    .slice(0, 56);
  const cleanKey = String(rawDocKey || "").trim();
  if (cleanKey.startsWith(`${companyId}::`)) return cleanKey.slice(0, 120);
  return `${companyId}::${cleanKey}`.slice(0, 120);
}

function getKnowledgeWriteSeqPath(): string {
  return path.join(getGroupRoot(), "00-HE-THONG-THONG-TIN-CHUNG", ".knowledge_write_seq.json");
}

function readKnowledgeWriteSeqMap(): Record<string, { seq: number; sha256: string }> {
  try {
    const p = getKnowledgeWriteSeqPath();
    if (!fs.existsSync(p)) return {};
    const parsed = JSON.parse(fs.readFileSync(p, "utf-8"));
    return parsed && typeof parsed === "object" ? parsed : {};
  } catch {
    return {};
  }
}

function bumpKnowledgeWriteSeq(scopedKey: string, sha256: string): number {
  const p = getKnowledgeWriteSeqPath();
  const map = readKnowledgeWriteSeqMap();
  const prev = Number(map[scopedKey]?.seq || 0);
  const next = prev + 1;
  map[scopedKey] = { seq: next, sha256 };
  try {
    writeTextAtomic(p, JSON.stringify(map, null, 2));
  } catch {}
  return next;
}

function getCurrentDiskKnowledgeSeq(scopedKey: string): { seq: number; sha256: string } {
  const map = readKnowledgeWriteSeqMap();
  const rec = map[scopedKey];
  return { seq: Number(rec?.seq || 0), sha256: String(rec?.sha256 || "") };
}

async function mirrorKnowledgeDocToMySql(doc: {
  doc_key: string;
  doc_type: "CORE_RULE" | "DEPT_RULE" | "VISION";
  department_id?: string | null;
  rel_path: string;
  title: string;
  content_md: string;
  sha256: string;
  updated_by?: string;
  note?: string;
  write_seq?: number;
  target_abs_path?: string;
}): Promise<{ db_synced: boolean; version: number; superseded?: boolean }> {
  let conn: any = null;
  let inTx = false;
  try {
    const ready = await ensureKnowledgeDocTables();
    if (!ready) return { db_synced: false, version: 1 };
    const scopedKey = getScopedKnowledgeDocKey(doc.doc_key);
    const incomingSeq = Number(doc.write_seq || 0);
    const pool = getPool() as any;

    const isSupersededOnDisk = (): boolean => {
      if (incomingSeq > 0) {
        const diskSeq = getCurrentDiskKnowledgeSeq(scopedKey);
        if (diskSeq.seq > incomingSeq) return true;
      }
      if (doc.target_abs_path && fs.existsSync(doc.target_abs_path)) {
        try {
          const curDisk = fs.readFileSync(doc.target_abs_path, "utf-8");
          if (sha256Text(curDisk) !== doc.sha256) return true;
        } catch {}
      }
      return false;
    };

    // Fast pre-check before acquiring connection
    if (isSupersededOnDisk()) {
      return { db_synced: false, version: 1, superseded: true };
    }

    // BGS v2.7 P2-05 + BGS v2.8.1 P2-02: Wrap doc upsert + revision INSERT in a single MySQL transaction,
    // AND re-check on-disk monotonic `write_seq` + current file hash AFTER acquiring the DB connection so a
    // delayed earlier save (A) can NEVER overwrite a newer committed save (B) in MySQL or revision history!
    let db: any = pool;
    if (typeof pool.getConnection === "function") {
      try {
        conn = await pool.getConnection();
        if (conn && typeof conn.beginTransaction === "function") {
          await conn.beginTransaction();
          inTx = true;
          db = conn;
        }
      } catch {
        conn = null;
        inTx = false;
        db = pool;
      }
    }

    const [existingRows] = await db.query(
      "SELECT sha256, version FROM corporate_knowledge_docs WHERE doc_key = ? LIMIT 1",
      [scopedKey]
    );
    const prev = Array.isArray(existingRows) && existingRows[0] ? (existingRows[0] as { sha256?: string; version?: number }) : null;

    if (isSupersededOnDisk()) {
      if (inTx && conn && typeof conn.rollback === "function") {
        await conn.rollback();
        inTx = false;
      }
      return { db_synced: false, version: Number(prev?.version || 1), superseded: true };
    }

    const unchanged = Boolean(prev && prev.sha256 === doc.sha256);
    const nextVersion = prev ? (unchanged ? Number(prev.version || 1) : Number(prev.version || 1) + 1) : 1;
    const actor = (doc.updated_by || "Chủ tịch").trim().slice(0, 120) || "Chủ tịch";

    await db.execute(
      `INSERT INTO corporate_knowledge_docs (doc_key, doc_type, department_id, rel_path, title, content_md, sha256, version, updated_by)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON DUPLICATE KEY UPDATE
         doc_type=VALUES(doc_type),
         department_id=VALUES(department_id),
         rel_path=VALUES(rel_path),
         title=VALUES(title),
         content_md=VALUES(content_md),
         sha256=VALUES(sha256),
         version=VALUES(version),
         updated_by=VALUES(updated_by)`,
      [scopedKey, doc.doc_type, doc.department_id || null, doc.rel_path, doc.title, doc.content_md, doc.sha256, nextVersion, actor]
    );

    let needInsertRevision = !unchanged;
    if (unchanged) {
      // Check if the revision row for (scopedKey, nextVersion) actually exists (backfill if a previous partial failure dropped it!)
      const [revCheck] = await db.query(
        "SELECT id FROM corporate_knowledge_revisions WHERE doc_key = ? AND version = ? LIMIT 1",
        [scopedKey, nextVersion]
      );
      if (!Array.isArray(revCheck) || revCheck.length === 0) {
        needInsertRevision = true;
      }
    }

    if (needInsertRevision) {
      await db.execute(
        `INSERT INTO corporate_knowledge_revisions (doc_key, version, sha256, content_md, updated_by, note)
         VALUES (?, ?, ?, ?, ?, ?)`,
        [scopedKey, nextVersion, doc.sha256, doc.content_md, actor, (doc.note || "").trim().slice(0, 300)]
      );
    }

    if (isSupersededOnDisk()) {
      if (inTx && conn && typeof conn.rollback === "function") {
        await conn.rollback();
        inTx = false;
      }
      return { db_synced: false, version: Number(prev?.version || nextVersion), superseded: true };
    }

    if (inTx && conn && typeof conn.commit === "function") {
      await conn.commit();
      inTx = false;
    }

    return { db_synced: true, version: nextVersion };
  } catch {
    if (inTx && conn && typeof conn.rollback === "function") {
      try {
        await conn.rollback();
      } catch {}
    }
    return { db_synced: false, version: 1 };
  } finally {
    if (conn && typeof conn.release === "function") {
      try {
        conn.release();
      } catch {}
    }
  }
}

export async function syncKnowledgeDocsToMySql(): Promise<{ synced_count: number; db_connected: boolean }> {
  const ready = await ensureKnowledgeDocTables();
  if (!ready) return { synced_count: 0, db_connected: false };

  const root = getGroupRoot();
  const manifest = readJsonSafe<any>(path.join(root, "Rule_for_Agents", "rules_manifest.json"), {});
  let syncedCount = 0;

  for (const c of CORE_RULE_SPECS) {
    const abs = path.join(root, c.rel);
    if (!fs.existsSync(abs)) continue;
    const content = fs.readFileSync(abs, "utf-8");
    const r = await mirrorKnowledgeDocToMySql({
      doc_key: `core:${c.key}`,
      doc_type: "CORE_RULE",
      rel_path: c.rel,
      title: c.title,
      content_md: content,
      sha256: sha256Text(content),
      updated_by: "NextAI Sync",
      note: "Đồng bộ từ tệp gốc",
    });
    if (r.db_synced) syncedCount++;
  }

  for (const d of manifest.department_rules || []) {
    if (!d?.code || !d?.rule_file) continue;
    const abs = path.join(root, d.rule_file);
    if (!fs.existsSync(abs)) continue;
    const content = fs.readFileSync(abs, "utf-8");
    const r = await mirrorKnowledgeDocToMySql({
      doc_key: `dept:${d.code}`,
      doc_type: "DEPT_RULE",
      department_id: d.department_id || null,
      rel_path: String(d.rule_file),
      title: `PHONG-${d.code} — ${d.name || d.code}`,
      content_md: content,
      sha256: sha256Text(content),
      updated_by: "NextAI Sync",
      note: "Đồng bộ từ tệp gốc",
    });
    if (r.db_synced) syncedCount++;
  }

  const visionRel = "00-HE-THONG-THONG-TIN-CHUNG/01-DINH-HUONG-TAM-NHIN/VISION_MISSION_PRODUCTS.md";
  const visionAbs = path.join(root, visionRel);
  if (fs.existsSync(visionAbs)) {
    const content = fs.readFileSync(visionAbs, "utf-8");
    const r = await mirrorKnowledgeDocToMySql({
      doc_key: "vision:main",
      doc_type: "VISION",
      rel_path: visionRel,
      title: "Tầm nhìn · Sứ mệnh · Sản phẩm (VISION_MISSION_PRODUCTS.md)",
      content_md: content,
      sha256: sha256Text(content),
      updated_by: "NextAI Sync",
      note: "Đồng bộ từ tệp gốc",
    });
    if (r.db_synced) syncedCount++;
  }

  return { synced_count: syncedCount, db_connected: true };
}

export async function updateRuleDocument(params: {
  doc_key: string;
  content: string;
  updated_by?: string;
  note?: string;
  expected_sha256?: string;
  force_overwrite?: boolean;
}): Promise<{
  doc_key: string;
  rel_path: string;
  title: string;
  sha256: string;
  bytes: number;
  lines: number;
  db_synced: boolean;
  version: number;
  updated_at: string;
}> {
  const docKey = String(params.doc_key || "").trim();
  const content = String(params.content ?? "");
  if (!docKey) throw new Error("Thiếu doc_key của tài liệu luật cần lưu.");
  if (!content.trim()) throw new Error("Nội dung bộ luật không được để trống.");

  const root = getGroupRoot();
  const ruleRoot = path.join(root, "Rule_for_Agents");
  const manifest = readJsonSafe<any>(path.join(ruleRoot, "rules_manifest.json"), {});

  let relPath = "";
  let title = "";
  let docType: "CORE_RULE" | "DEPT_RULE" = "CORE_RULE";
  let deptId: string | null = null;

  if (docKey.startsWith("core:")) {
    const k = docKey.slice(5);
    const spec = CORE_RULE_SPECS.find((c) => c.key === k);
    if (!spec) throw new Error(`Không tìm thấy luật lõi '${docKey}' trong danh sách cho phép.`);
    relPath = spec.rel;
    title = spec.title;
    docType = "CORE_RULE";
  } else if (docKey.startsWith("dept:")) {
    const code = docKey.slice(5);
    const deptRule = (manifest.department_rules || []).find((d: any) => String(d.code) === code);
    if (!deptRule?.rule_file) throw new Error(`Không tìm thấy luật phòng ban '${docKey}' trong rules_manifest.json.`);
    relPath = String(deptRule.rule_file);
    title = `PHONG-${deptRule.code} — ${deptRule.name || deptRule.code}`;
    docType = "DEPT_RULE";
    deptId = deptRule.department_id || null;
  } else {
    throw new Error(`Khóa tài liệu '${docKey}' không hợp lệ (chỉ chấp nhận core:* hoặc dept:*).`);
  }

  const targetAbs = path.resolve(root, relPath);
  assertContainedInDir(ruleRoot, targetAbs, "Rule_for_Agents");

  const normalizedContent = content.endsWith("\n") ? content : content + "\n";

  // BGS v2.7 P2-04 + BanDev1609 P2: Hold cross-process exclusive file lock across BOTH hash verification AND atomic write
  // so two concurrent Portal processes racing with the same initial SHA256 NEVER clobber each other (strict 200 vs 409)!
  const expectedSha = String(params.expected_sha256 || "").trim();
  const digest = sha256Text(normalizedContent);
  const scopedDocKey = getScopedKnowledgeDocKey(docKey);
  const lockResult = withPostTaskLogLockSync(targetAbs, () => {
    if (expectedSha && !params.force_overwrite && fs.existsSync(targetAbs)) {
      const currentContent = fs.readFileSync(targetAbs, "utf-8");
      if (!hashesMatchContent(expectedSha, currentContent)) {
        return {
          conflict: true as const,
          current_content: currentContent,
          current_sha256: sha256Text(currentContent),
          write_seq: 0,
        };
      }
    }
    writeTextAtomic(targetAbs, normalizedContent);
    const writeSeq = bumpKnowledgeWriteSeq(scopedDocKey, digest);
    return { conflict: false as const, write_seq: writeSeq };
  });

  if (lockResult.conflict) {
    const currentVersion = await lookupCurrentKnowledgeDocVersion(docKey);
    throw new KnowledgeConflictError({
      message: "Xung đột phiên bản: Bộ luật này đã được cập nhật từ tab/phiên khác. Bản nháp của bạn vẫn được giữ nguyên để gộp thay đổi.",
      current_content: lockResult.current_content,
      current_sha256: lockResult.current_sha256,
      current_version: currentVersion,
      expected_sha256: expectedSha,
    });
  }

  const mirror = await mirrorKnowledgeDocToMySql({
    doc_key: docKey,
    doc_type: docType,
    department_id: deptId,
    rel_path: relPath,
    title,
    content_md: normalizedContent,
    sha256: digest,
    updated_by: params.updated_by || "Chủ tịch (Web Portal)",
    note: params.note || "Chỉnh sửa trực tiếp trên Web Portal",
    write_seq: lockResult.write_seq,
    target_abs_path: targetAbs,
  });

  return {
    doc_key: docKey,
    rel_path: relPath,
    title,
    sha256: digest,
    bytes: Buffer.byteLength(normalizedContent, "utf-8"),
    lines: normalizedContent.split(/\r?\n/).length,
    db_synced: mirror.db_synced,
    version: mirror.version,
    updated_at: nowParts().iso,
  };
}

export async function getRuleDocumentRevisions(
  docKey: string,
  limit = 15
): Promise<Array<{ id: number; version: number; sha256: string; updated_by: string; note: string; created_at: string; content_md: string }>> {
  const key = String(docKey || "").trim();
  if (!key) return [];
  try {
    const ready = await ensureKnowledgeDocTables();
    if (!ready) return [];
    const scopedKey = getScopedKnowledgeDocKey(key);
    const pool = getPool();
    const [rows] = await pool.query(
      `SELECT id, version, sha256, updated_by, note, DATE_FORMAT(created_at, '%Y-%m-%d %H:%i:%s') AS created_at, content_md
       FROM corporate_knowledge_revisions
       WHERE doc_key = ?
       ORDER BY version DESC, id DESC
       LIMIT ?`,
      [scopedKey, Math.max(1, Math.min(30, limit))]
    );
    return Array.isArray(rows) ? (rows as any[]) : [];
  } catch {
    return [];
  }
}

export async function updateVisionMarkdown(params: {
  content: string;
  updated_by?: string;
  note?: string;
  expected_sha256?: string;
  force_overwrite?: boolean;
}): Promise<{
  rel_path: string;
  sha256: string;
  bytes: number;
  lines: number;
  db_synced: boolean;
  version: number;
  updated_at: string;
}> {
  const content = String(params.content ?? "");
  if (!content.trim()) throw new Error("Nội dung Tầm nhìn không được để trống.");

  const root = getGroupRoot();
  const visionDir = path.join(root, "00-HE-THONG-THONG-TIN-CHUNG", "01-DINH-HUONG-TAM-NHIN");
  const relPath = "00-HE-THONG-THONG-TIN-CHUNG/01-DINH-HUONG-TAM-NHIN/VISION_MISSION_PRODUCTS.md";
  const targetAbs = path.resolve(root, relPath);
  assertContainedInDir(visionDir, targetAbs, "01-DINH-HUONG-TAM-NHIN");

  const normalizedContent = content.endsWith("\n") ? content : content + "\n";

  // BGS v2.7 P2-04 + BanDev1609 P2: Hold cross-process exclusive file lock across BOTH hash verification AND atomic write
  // so two concurrent Portal processes racing with the same initial SHA256 NEVER clobber each other (strict 200 vs 409)!
  const expectedSha = String(params.expected_sha256 || "").trim();
  const digest = sha256Text(normalizedContent);
  const scopedVisionKey = getScopedKnowledgeDocKey("vision:main");
  const lockResult = withPostTaskLogLockSync(targetAbs, () => {
    if (expectedSha && !params.force_overwrite && fs.existsSync(targetAbs)) {
      const currentContent = fs.readFileSync(targetAbs, "utf-8");
      if (!hashesMatchContent(expectedSha, currentContent)) {
        return {
          conflict: true as const,
          current_content: currentContent,
          current_sha256: sha256Text(currentContent),
          write_seq: 0,
        };
      }
    }
    writeTextAtomic(targetAbs, normalizedContent);
    const writeSeq = bumpKnowledgeWriteSeq(scopedVisionKey, digest);
    return { conflict: false as const, write_seq: writeSeq };
  });

  if (lockResult.conflict) {
    const currentVersion = await lookupCurrentKnowledgeDocVersion("vision:main");
    throw new KnowledgeConflictError({
      message: "Xung đột phiên bản: Tài liệu Tầm nhìn đã được cập nhật ở tab/phiên khác. Bản nháp của bạn vẫn được giữ nguyên để đối chiếu và gộp.",
      current_content: lockResult.current_content,
      current_sha256: lockResult.current_sha256,
      current_version: currentVersion,
      expected_sha256: expectedSha,
    });
  }

  const mirror = await mirrorKnowledgeDocToMySql({
    doc_key: "vision:main",
    doc_type: "VISION",
    rel_path: relPath,
    title: "Tầm nhìn · Sứ mệnh · Sản phẩm (VISION_MISSION_PRODUCTS.md)",
    content_md: normalizedContent,
    sha256: digest,
    updated_by: params.updated_by || "Chủ tịch (Web Portal)",
    note: params.note || "Cập nhật Tầm nhìn trực tiếp trên Web Portal",
    write_seq: lockResult.write_seq,
    target_abs_path: targetAbs,
  });

  return {
    rel_path: relPath,
    sha256: digest,
    bytes: Buffer.byteLength(normalizedContent, "utf-8"),
    lines: normalizedContent.split(/\r?\n/).length,
    db_synced: mirror.db_synced,
    version: mirror.version,
    updated_at: nowParts().iso,
  };
}

function nextMonotonicCode(items: Array<{ id?: string }>, prefix: string): string {
  let maxNum = 0;
  const re = new RegExp(`^${prefix}-(\\d+)$`, "i");
  for (const item of items) {
    const m = String(item?.id || "").trim().match(re);
    if (m) {
      const n = parseInt(m[1], 10);
      if (Number.isFinite(n) && n > maxNum) maxNum = n;
    }
  }
  return `${prefix}-${String(maxNum + 1).padStart(3, "0")}`;
}

function renderCorporateErrorsMarkdown(errors: any[]): string {
  const header = [
    "# KHO CHƯNG CẤT LỖI TOÀN TẬP ĐOÀN (`CORPORATE_ERRORS.md`)",
    "",
    "> **Mục đích chiến lược:** Mọi lỗi phát sinh trong quá trình vận hành bất kỳ phòng ban hay AI Agent nào đều được chưng cất tại đây và `errors_registry.json`. Khi nhân bản sang công ty mới, bộ tri thức này được đóng gói kèm ngay từ ngày đầu để không bao giờ vấp lại lỗi cũ.",
    "",
    "---",
    "",
  ].join("\n");

  const blocks = errors.map((e) => {
    const lines = [`### ${e.id} — ${e.title}`];
    lines.push(`- **Phòng phát sinh:** \`${e.department || "orch-ceo"}\`${e.recorded_at ? ` (${e.recorded_at})` : ""} | **Mức độ:** ${e.severity || "HIGH"}`);
    if (e.symptom) lines.push(`- **Triệu chứng:** ${e.symptom}`);
    if (e.root_cause) lines.push(`- **Nguyên nhân gốc:** ${e.root_cause}`);
    if (e.guardrail) lines.push(`- **Rào chắn phòng ngừa:** ${e.guardrail}`);
    return lines.join("\n");
  });

  return header + blocks.join("\n\n") + "\n";
}

function renderProvenPlaybooksMarkdown(playbooks: any[]): string {
  const header = [
    "# KHO CHƯNG CẤT QUY TRÌNH HOẠT ĐỘNG HIỆU QUẢ (`PROVEN_PLAYBOOKS.md`)",
    "",
    "> **Mục đích chiến lược:** Mọi quy trình đã vận hành thực tế hiệu quả được đóng gói thành Mẫu Quy Trình Chuẩn (SOP Blueprint) lưu tại đây và `playbooks_registry.json`, dùng để nhân bản sang các công ty tương lai.",
    "",
    "---",
    "",
  ].join("\n");

  const blocks = playbooks.map((p) => {
    const lines = [`## ${p.id}: ${p.name}`];
    lines.push(`- **Phòng sở hữu:** \`${p.owner_department || "orch-ceo"}\` | **Nhóm:** \`${p.category || "OPERATIONS"}\` | **Trạng thái:** \`${p.status || "PROVEN_BLUEPRINT"}\``);
    if (p.summary) lines.push(`- **Tóm tắt cốt lõi:** ${p.summary}`);
    if (p.expected_impact) lines.push(`- **Hiệu quả kỳ vọng:** ${p.expected_impact}`);
    return lines.join("\n");
  });

  return header + blocks.join("\n\n") + "\n";
}

export async function saveDistilledError(payload: {
  id?: string;
  title: string;
  department?: string;
  severity?: string;
  symptom?: string;
  root_cause?: string;
  guardrail?: string;
}): Promise<{ item: any; mode: "created" | "updated"; db_synced: boolean }> {
  const title = String(payload.title || "").trim();
  if (!title) throw new Error("Tên lỗi không được để trống.");

  const root = getGroupRoot();
  const errDir = path.join(root, "00-HE-THONG-THONG-TIN-CHUNG", "02-CHUNG-CAT-LOI");
  const jsonPath = path.join(errDir, "errors_registry.json");
  const mdPath = path.join(errDir, "CORPORATE_ERRORS.md");

  const reg = readJsonSafe<any>(jsonPath, { schema_version: "1.0.0", errors: [] });
  const list: any[] = Array.isArray(reg.errors) ? [...reg.errors] : [];
  const { iso } = nowParts();

  const editId = String(payload.id || "").trim();
  let mode: "created" | "updated" = "created";
  let item: any;

  if (editId) {
    const idx = list.findIndex((e) => String(e?.id || "").trim() === editId);
    if (idx === -1) throw new Error(`Không tìm thấy lỗi '${editId}' để cập nhật.`);
    const prev = list[idx];
    item = {
      ...prev,
      title,
      department: String(payload.department || prev.department || "orch-ceo").trim(),
      severity: String(payload.severity || prev.severity || "HIGH").trim().toUpperCase(),
      symptom: String(payload.symptom ?? prev.symptom ?? "").trim(),
      root_cause: String(payload.root_cause ?? prev.root_cause ?? "").trim(),
      guardrail: String(payload.guardrail ?? prev.guardrail ?? "").trim(),
      updated_at: iso,
    };
    list[idx] = item;
    mode = "updated";
  } else {
    const newId = nextMonotonicCode(list, "ERR");
    item = {
      id: newId,
      title,
      department: String(payload.department || "orch-ceo").trim(),
      severity: String(payload.severity || "HIGH").trim().toUpperCase(),
      symptom: String(payload.symptom || "").trim(),
      root_cause: String(payload.root_cause || "").trim(),
      guardrail: String(payload.guardrail || "").trim(),
      reusable_for_future_companies: true,
      status: "DISTILLED_ACTIVE",
      recorded_at: iso,
    };
    list.push(item);
  }

  reg.updated_at = iso;
  reg.errors = list;
  writeJsonSafe(jsonPath, reg);
  writeTextAtomic(mdPath, renderCorporateErrorsMarkdown(list));

  let dbSynced = false;
  try {
    const dbStatus = await probeMySql();
    if (dbStatus.connected) {
      const pool = getPool();
      await pool.execute(
        `INSERT INTO distilled_errors (id, title, department, severity, symptom, root_cause, guardrail, reusable_for_future_companies, status)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON DUPLICATE KEY UPDATE
           title=VALUES(title),
           department=VALUES(department),
           severity=VALUES(severity),
           symptom=VALUES(symptom),
           root_cause=VALUES(root_cause),
           guardrail=VALUES(guardrail),
           status=VALUES(status)`,
        [
          item.id,
          item.title,
          item.department,
          item.severity || "HIGH",
          item.symptom || "",
          item.root_cause || "",
          item.guardrail || "",
          item.reusable_for_future_companies ? 1 : 0,
          item.status || "DISTILLED_ACTIVE",
        ]
      );
      dbSynced = true;
    }
  } catch {}

  return { item, mode, db_synced: dbSynced };
}

export async function deleteDistilledError(id: string): Promise<{ deleted_id: string; remaining: number; db_synced: boolean }> {
  const targetId = String(id || "").trim();
  if (!targetId) throw new Error("Thiếu mã lỗi cần xóa.");

  const root = getGroupRoot();
  const errDir = path.join(root, "00-HE-THONG-THONG-TIN-CHUNG", "02-CHUNG-CAT-LOI");
  const jsonPath = path.join(errDir, "errors_registry.json");
  const mdPath = path.join(errDir, "CORPORATE_ERRORS.md");

  const reg = readJsonSafe<any>(jsonPath, { schema_version: "1.0.0", errors: [] });
  const list: any[] = Array.isArray(reg.errors) ? reg.errors : [];
  const next = list.filter((e) => String(e?.id || "").trim() !== targetId);
  if (next.length === list.length) throw new Error(`Không tìm thấy lỗi '${targetId}'.`);

  reg.updated_at = nowParts().iso;
  reg.errors = next;
  writeJsonSafe(jsonPath, reg);
  writeTextAtomic(mdPath, renderCorporateErrorsMarkdown(next));

  let dbSynced = false;
  try {
    const dbStatus = await probeMySql();
    if (dbStatus.connected) {
      await getPool().execute("DELETE FROM distilled_errors WHERE id = ?", [targetId]);
      dbSynced = true;
    }
  } catch {}

  return { deleted_id: targetId, remaining: next.length, db_synced: dbSynced };
}

export async function saveProvenPlaybook(payload: {
  id?: string;
  name: string;
  owner_department?: string;
  category?: string;
  summary?: string;
  expected_impact?: string;
}): Promise<{ item: any; mode: "created" | "updated"; db_synced: boolean }> {
  const name = String(payload.name || "").trim();
  if (!name) throw new Error("Tên quy trình không được để trống.");

  const root = getGroupRoot();
  const pbDir = path.join(root, "00-HE-THONG-THONG-TIN-CHUNG", "03-CHUNG-CAT-QUY-TRINH");
  const jsonPath = path.join(pbDir, "playbooks_registry.json");
  const mdPath = path.join(pbDir, "PROVEN_PLAYBOOKS.md");

  const reg = readJsonSafe<any>(jsonPath, { schema_version: "1.0.0", playbooks: [] });
  const list: any[] = Array.isArray(reg.playbooks) ? [...reg.playbooks] : [];
  const { iso } = nowParts();

  const editId = String(payload.id || "").trim();
  let mode: "created" | "updated" = "created";
  let item: any;

  if (editId) {
    const idx = list.findIndex((p) => String(p?.id || "").trim() === editId);
    if (idx === -1) throw new Error(`Không tìm thấy quy trình '${editId}' để cập nhật.`);
    const prev = list[idx];
    item = {
      ...prev,
      name,
      owner_department: String(payload.owner_department || prev.owner_department || "orch-ceo").trim(),
      category: String(payload.category || prev.category || "OPERATIONS").trim().toUpperCase(),
      summary: String(payload.summary ?? prev.summary ?? "").trim(),
      expected_impact: String(payload.expected_impact ?? prev.expected_impact ?? "").trim(),
      updated_at: iso,
    };
    list[idx] = item;
    mode = "updated";
  } else {
    const newId = nextMonotonicCode(list, "PB");
    item = {
      id: newId,
      name,
      owner_department: String(payload.owner_department || "orch-ceo").trim(),
      category: String(payload.category || "OPERATIONS").trim().toUpperCase(),
      summary: String(payload.summary || "").trim(),
      expected_impact: String(payload.expected_impact || "").trim(),
      reusable_for_future_companies: true,
      status: "PROVEN_BLUEPRINT",
      recorded_at: iso,
    };
    list.push(item);
  }

  reg.updated_at = iso;
  reg.playbooks = list;
  writeJsonSafe(jsonPath, reg);
  writeTextAtomic(mdPath, renderProvenPlaybooksMarkdown(list));

  let dbSynced = false;
  try {
    const dbStatus = await probeMySql();
    if (dbStatus.connected) {
      const pool = getPool();
      await pool.execute(
        `INSERT INTO proven_playbooks (id, name, owner_department, category, summary, expected_impact, reusable_for_future_companies, status)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)
         ON DUPLICATE KEY UPDATE
           name=VALUES(name),
           owner_department=VALUES(owner_department),
           category=VALUES(category),
           summary=VALUES(summary),
           expected_impact=VALUES(expected_impact),
           status=VALUES(status)`,
        [
          item.id,
          item.name,
          item.owner_department,
          item.category || "OPERATIONS",
          item.summary || "",
          item.expected_impact || "",
          item.reusable_for_future_companies ? 1 : 0,
          item.status || "PROVEN_BLUEPRINT",
        ]
      );
      dbSynced = true;
    }
  } catch {}

  return { item, mode, db_synced: dbSynced };
}

export async function deleteProvenPlaybook(id: string): Promise<{ deleted_id: string; remaining: number; db_synced: boolean }> {
  const targetId = String(id || "").trim();
  if (!targetId) throw new Error("Thiếu mã quy trình cần xóa.");

  const root = getGroupRoot();
  const pbDir = path.join(root, "00-HE-THONG-THONG-TIN-CHUNG", "03-CHUNG-CAT-QUY-TRINH");
  const jsonPath = path.join(pbDir, "playbooks_registry.json");
  const mdPath = path.join(pbDir, "PROVEN_PLAYBOOKS.md");

  const reg = readJsonSafe<any>(jsonPath, { schema_version: "1.0.0", playbooks: [] });
  const list: any[] = Array.isArray(reg.playbooks) ? reg.playbooks : [];
  const next = list.filter((p) => String(p?.id || "").trim() !== targetId);
  if (next.length === list.length) throw new Error(`Không tìm thấy quy trình '${targetId}'.`);

  reg.updated_at = nowParts().iso;
  reg.playbooks = next;
  writeJsonSafe(jsonPath, reg);
  writeTextAtomic(mdPath, renderProvenPlaybooksMarkdown(next));

  let dbSynced = false;
  try {
    const dbStatus = await probeMySql();
    if (dbStatus.connected) {
      await getPool().execute("DELETE FROM proven_playbooks WHERE id = ?", [targetId]);
      dbSynced = true;
    }
  } catch {}

  return { deleted_id: targetId, remaining: next.length, db_synced: dbSynced };
}
