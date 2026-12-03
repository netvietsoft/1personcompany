import fs from "fs";
import path from "path";
import { getCompanyConfig, getGroupRoot, readJsonSafe, writeJsonSafe } from "./corp-service";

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

function appendJsonl(filePath: string, obj: any): void {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  fs.appendFileSync(filePath, JSON.stringify(obj) + "\n", "utf-8");
}

export function getRuleHubOverview() {
  const root = getGroupRoot();
  const ruleRoot = path.join(root, "Rule_for_Agents");
  const manifest = readJsonSafe<any>(path.join(ruleRoot, "rules_manifest.json"), {});
  const ledgerDir = path.join(root, "00-HE-THONG-THONG-TIN-CHUNG", "06-KY-UC-VA-KINH-NGHIEM");

  const coreFiles = [
    { key: "index", title: "00. Bảng lệnh đọc trước (Pre-Flight Gate)", rel: "Rule_for_Agents/00_INDEX_READ_FIRST.md" },
    { key: "corporate", title: "01. Luật cứng toàn Tập đoàn", rel: "Rule_for_Agents/01_CORPORATE_HARD_RULES.md" },
    { key: "redlines", title: "02. 15 Việc TUYỆT ĐỐI CẤM (Red Lines)", rel: "Rule_for_Agents/02_DO_NOT_DO_RED_LINES.md" },
    { key: "naming", title: "03. Luật cứng đặt tên File & Báo cáo", rel: "Rule_for_Agents/03_FILE_NAMING_HARD_RULE.md" },
    { key: "post_task", title: "04. Bắt buộc 6 mục sau khi xong việc", rel: "Rule_for_Agents/04_POST_TASK_MANDATORY_PROTOCOL.md" },
  ].map((item) => {
    const abs = path.join(root, item.rel);
    return {
      ...item,
      exists: fs.existsSync(abs),
      content: fs.existsSync(abs) ? fs.readFileSync(abs, "utf-8") : "",
    };
  });

  const departmentRules = (manifest.department_rules || []).map((d: any) => {
    const abs = path.join(root, d.rule_file);
    return {
      ...d,
      exists: fs.existsSync(abs),
      content: fs.existsSync(abs) ? fs.readFileSync(abs, "utf-8") : "",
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
    record_id: `POST-${stamp}`,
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
  const tmp = `${filePath}.tmp.${process.pid}.${Date.now()}`;
  fs.writeFileSync(tmp, content, "utf-8");
  fs.renameSync(tmp, filePath);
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

  const targetRecId = String(params.record_id || "").trim();
  const targetTaskId = String(params.task_id || "").trim();
  const targetTs = String(params.timestamp || "").trim();
  if (!targetRecId && !targetTaskId) {
    throw new Error("Thiếu record_id hoặc task_id để xóa bản ghi hậu kiểm.");
  }

  let removed = 0;
  const kept: any[] = [];
  for (const item of all) {
    const matchByRecordId = targetRecId && String(item?.record_id || "").trim() === targetRecId;
    const matchByTaskAndTs =
      !targetRecId &&
      targetTaskId &&
      String(item?.task_id || "").trim() === targetTaskId &&
      (!targetTs || String(item?.timestamp || "").trim() === targetTs);
    if ((matchByRecordId || matchByTaskAndTs) && removed === 0) {
      removed++;
      continue;
    }
    kept.push(item);
  }

  if (removed > 0) {
    writeJsonlAtomic(logsPath, kept);
  }
  return { removed_count: removed, remaining_count: kept.length };
}
