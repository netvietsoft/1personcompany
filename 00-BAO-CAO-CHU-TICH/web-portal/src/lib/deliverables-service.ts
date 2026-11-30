import fs from "fs";
import path from "path";
import { getCompanyConfig, getGroupRoot, readJsonSafe } from "./corp-service";
import { validateCompliantFileName } from "./rules-service";
import { getDepartmentTasks, type AgentTask } from "./work-service";

export interface DeliverableArtifact {
  id: string;
  department_id: string;
  department_name: string;
  department_code: string;
  folder_kind: "BAO-CAO" | "SAN-PHAM" | "PHAN-BIEN" | "CHU-TICH";
  filename: string;
  relative_path: string;
  size_bytes: number;
  updated_at: string;
  ext: string;
  filename_compliant: boolean;
}

export interface CompletedTaskWithEvidence extends AgentTask {
  has_post_task_log: boolean;
  post_log_summary: string;
  post_log_memory: string;
  post_log_lesson: string;
  linked_artifact_rel_path: string;
}

const ALLOWED_PREVIEW_EXTS = new Set([".md", ".json", ".jsonl", ".txt", ".log", ".csv", ".html", ".sql", ".yml", ".yaml"]);

function formatDate(d: Date): string {
  const p = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`;
}

export function getCompletedDeliverablesOverview() {
  const root = getGroupRoot();
  const cfg = getCompanyConfig();

  // Read all post-task logs so we can match completed tasks with their 6-item evidence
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

  const completedTasks: CompletedTaskWithEvidence[] = [];
  const artifacts: DeliverableArtifact[] = [];

  for (const d of cfg.departments_registry || []) {
    const deptDir = path.join(root, d.path);

    // 1. Gather COMPLETED / DIRECTOR_RESOLVED tasks of this department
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
          // Fallback to department report so Chairman can always inspect the department output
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
          });
        }
      }
    } catch {}

    // 2. Scan real output files in BAO-CAO, SAN-PHAM, PHAN-BIEN
    const folders: Array<"BAO-CAO" | "SAN-PHAM" | "PHAN-BIEN"> = ["BAO-CAO", "SAN-PHAM", "PHAN-BIEN"];
    for (const folder of folders) {
      const dir = path.join(deptDir, folder);
      if (!fs.existsSync(dir)) continue;
      for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        if (!entry.isFile()) continue;
        const ext = path.extname(entry.name).toLowerCase();
        if (!ALLOWED_PREVIEW_EXTS.has(ext)) continue;
        const abs = path.join(dir, entry.name);
        const st = fs.statSync(abs);
        const rel = path.relative(root, abs).replace(/\\/g, "/");
        const fnCheck = validateCompliantFileName(entry.name);
        artifacts.push({
          id: `${d.code}-${folder}-${entry.name}`,
          department_id: d.id,
          department_name: d.name,
          department_code: d.code,
          folder_kind: folder,
          filename: entry.name,
          relative_path: rel,
          size_bytes: st.size,
          updated_at: formatDate(st.mtime),
          ext,
          filename_compliant: fnCheck.valid,
        });
      }
    }
  }

  // Also include key Chairman executive reports
  const chDir = path.join(root, "00-BAO-CAO-CHU-TICH");
  if (fs.existsSync(chDir)) {
    for (const entry of fs.readdirSync(chDir, { withFileTypes: true })) {
      if (!entry.isFile()) continue;
      const ext = path.extname(entry.name).toLowerCase();
      if (!ALLOWED_PREVIEW_EXTS.has(ext)) continue;
      const abs = path.join(chDir, entry.name);
      const st = fs.statSync(abs);
      artifacts.push({
        id: `CHU-TICH-${entry.name}`,
        department_id: "orch-vp-chu-tich",
        department_name: "BÁO CÁO CHỦ TỊCH",
        department_code: "VPCT",
        folder_kind: "CHU-TICH",
        filename: entry.name,
        relative_path: path.relative(root, abs).replace(/\\/g, "/"),
        size_bytes: st.size,
        updated_at: formatDate(st.mtime),
        ext,
        filename_compliant: validateCompliantFileName(entry.name).valid,
      });
    }
  }

  // Sort artifacts newest first, prioritizing hard-rule-compliant markdown reports at the top
  artifacts.sort((a, b) => {
    if (a.filename_compliant !== b.filename_compliant) return a.filename_compliant ? -1 : 1;
    return b.updated_at.localeCompare(a.updated_at);
  });

  return {
    summary: {
      completed_tasks_total: completedTasks.length,
      completed_live_count: completedTasks.filter((t) => t.data_origin === "LIVE").length,
      completed_demo_count: completedTasks.filter((t) => t.data_origin === "DEMO_SEED").length,
      artifacts_total: artifacts.length,
      post_logs_total: allPostLogs.length,
    },
    completed_tasks: completedTasks,
    artifacts,
    post_logs: allPostLogs.slice(0, 40),
  };
}

export function readDeliverableFileSafely(relativePath: string): {
  filename: string;
  relative_path: string;
  ext: string;
  size_bytes: number;
  updated_at: string;
  truncated: boolean;
  filename_compliant: boolean;
  content: string;
} {
  const root = path.resolve(getGroupRoot());
  const cleanRel = (relativePath || "").replace(/\\/g, "/").replace(/^\/+/, "");
  if (!cleanRel || cleanRel.includes("..")) {
    throw new Error("Đường dẫn tệp không hợp lệ.");
  }
  const abs = path.resolve(root, cleanRel);
  if (!abs.startsWith(root + path.sep)) {
    throw new Error("Truy cập ngoài phạm vi thư mục Tập đoàn bị chặn.");
  }
  const base = path.basename(abs).toLowerCase();
  if (base.startsWith(".env") || base.includes("secret") || base.includes("credential") || abs.includes(`${path.sep}.git${path.sep}`)) {
    throw new Error("Không được phép đọc tệp chứa bí mật hệ thống (.env / credentials).");
  }
  const ext = path.extname(abs).toLowerCase();
  if (!ALLOWED_PREVIEW_EXTS.has(ext)) {
    throw new Error(`Định dạng tệp '${ext}' không hỗ trợ xem trực tiếp.`);
  }
  if (!fs.existsSync(abs) || !fs.statSync(abs).isFile()) {
    throw new Error(`Không tìm thấy tệp kết quả '${cleanRel}'.`);
  }

  const st = fs.statSync(abs);
  const MAX_BYTES = 220 * 1024;
  let content = fs.readFileSync(abs, "utf-8");
  let truncated = false;
  if (Buffer.byteLength(content, "utf-8") > MAX_BYTES) {
    content = content.slice(0, MAX_BYTES) + "\n\n... [Nội dung quá dài, đã rút gọn hiển thị ở 220KB] ...";
    truncated = true;
  }

  return {
    filename: path.basename(abs),
    relative_path: path.relative(root, abs).replace(/\\/g, "/"),
    ext,
    size_bytes: st.size,
    updated_at: formatDate(st.mtime),
    truncated,
    filename_compliant: validateCompliantFileName(path.basename(abs)).valid,
    content,
  };
}
