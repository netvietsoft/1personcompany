import path from "path";
import { getPool, probeMySql } from "./db";
import {
  appendActivityLog,
  getAllAgentsMaster,
  getCompanyConfig,
  getGroupRoot,
  getRuntimeMode,
  getSystemControlState,
  readJsonSafe,
  runPythonCorporateSync,
  syncAllToMySql,
  writeJsonSafe,
} from "./corp-service";
import type { AgentRecord } from "./types";
import { getModelRoutingConfig } from "./autonomy-service";
import { recordPostTaskCompliance } from "./rules-service";
import { isLiveTaskRunning } from "./live-execution-state";
import { RuntimeApiError } from "./runtime/contracts";
import { withFileLock } from "./runtime/event-projector";
import { getRuntimeStore } from "./runtime/store";

export type TaskFrequency = "ONE_TIME" | "DAILY_RECURRING";
export type AgentTaskStatus =
  | "TODO"
  | "IN_PROGRESS"
  | "COMPLETED"
  | "DELAYED"
  | "AGENT_ERROR"
  | "CANNOT_HANDLE"
  | "DIRECTOR_RESOLVED"
  | "ESCALATED_TO_CEO";

export type CeoAssignmentStatus =
  | "NOT_STARTED"
  | "IN_PROGRESS"
  | "COMPLETED"
  | "DELAYED"
  | "BLOCKED_ISSUE"
  | "ESCALATED_TO_CHAIRMAN";

export interface ChairmanRequest {
  request_id: string;
  title: string;
  description: string;
  priority: "LOW" | "MEDIUM" | "HIGH" | "URGENT";
  deadline: string;
  status: "OPEN" | "IN_PROGRESS" | "COMPLETED" | "DELAYED";
  progress_pct: number;
  created_by: string;
  created_at: string;
  source_idempotency_key?: string;
}

export interface CeoAssignment {
  assignment_id: string;
  chairman_request_id: string | null;
  department_id: string;
  department_name: string;
  director_name: string;
  title: string;
  description: string;
  priority: "LOW" | "MEDIUM" | "HIGH" | "URGENT";
  progress_pct: number;
  deadline: string;
  status: CeoAssignmentStatus;
  escalation_note: string;
  created_at: string;
  updated_at: string;
  source_idempotency_key?: string;
}

export type ExecutionStage =
  | "QUEUED"
  | "RUNNING"
  | "PENDING_ACCEPTANCE"
  | "SUCCEEDED"
  | "FAILED"
  | "BLOCKED_CAPABILITY"
  | "CANCELLED";

export interface AgentTask {
  task_id: string;
  ceo_assignment_id: string | null;
  department_id: string;
  department_name?: string;
  agent_id: string;
  employee_code: string;
  agent_display_name: string;
  agent_job_title?: string;
  ai_provider?: string;
  ai_model?: string;
  title: string;
  description: string;
  task_type: TaskFrequency;
  schedule_label: string;
  priority: "LOW" | "MEDIUM" | "HIGH" | "URGENT";
  progress_pct: number;
  deadline: string;
  status: AgentTaskStatus;
  execution_stage?: ExecutionStage;
  execution_engine?: "managed_v2" | "legacy";
  task_revision?: number;
  record_version?: number;
  criteria_version?: number;
  source_idempotency_key?: string;
  required_checks?: string[];
  required_artifact_roles?: string[];
  last_projected_run_id?: string;
  last_projected_attempt_no?: number;
  last_projected_task_revision?: number;
  last_acceptance_id?: string;
  is_live_running?: boolean;
  run_id?: string;
  requested_model?: string;
  planned_model?: string;
  executed_model?: string;
  output_artifact_path?: string;
  output_summary?: string;
  data_origin?: "LIVE" | "DEMO_SEED";
  issue_reason: string;
  reported_to_director: boolean;
  director_action_note: string;
  escalated_level: "NONE" | "DIRECTOR" | "CEO" | "CHAIRMAN";
  created_at: string;
  updated_at: string;
}

export function inferDefaultTaskGovernance(
  departmentId: string,
  title = "",
  taskKind?: "report" | "code"
): {
  task_revision: number;
  criteria_version: number;
  required_checks: string[];
  required_artifact_roles: string[];
} {
  const isCode =
    taskKind === "code" ||
    (departmentId === "orch-san-pham-cong-nghe" &&
      /(^|[\s([\-_/])(code|api|app|backend|frontend|build|test|fix|bug|runtime|portal|kotlin|next\.?js|typescript|sql|migration|refactor|daemon|cli|apk|orchestrator|webhook)([\s)\]\-_/.:,]|$)|(\.(ts|tsx|mjs|js)\b)|(kiểm\s*thử|live-execution-state)/i.test(
        title
      ));
  if (isCode) {
    return {
      task_revision: 1,
      criteria_version: 1,
      required_checks: ["typecheck_pass", "unit_tests_pass", "manual_review"],
      required_artifact_roles: ["primary_report", "verification_log"],
    };
  }
  return {
    task_revision: 1,
    criteria_version: 1,
    required_checks: ["manual_review"],
    required_artifact_roles: ["primary_report"],
  };
}

export interface CeoBoardStore {
  schema_version: string;
  chairman_requests: ChairmanRequest[];
  ceo_assignments: CeoAssignment[];
}

export interface DeptTasksStore {
  schema_version: string;
  department_id: string;
  tasks: AgentTask[];
}

function nowStr(): string {
  const d = new Date();
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
}

function getCeoBoardPath(): string {
  return path.join(getGroupRoot(), "TỔNG GIÁM ĐỐC (CEO)", "YEU-CAU", "ceo_work_board.json");
}

function getDeptTasksPath(deptRelPath: string): string {
  return path.join(getGroupRoot(), deptRelPath, "YEU-CAU", "agent_tasks.json");
}

export function isIssueStatus(st: AgentTaskStatus): boolean {
  return st === "DELAYED" || st === "AGENT_ERROR" || st === "CANNOT_HANDLE";
}

function seedDefaultWorkIfMissing(): void {
  const ceoPath = getCeoBoardPath();
  const cfg = getCompanyConfig();
  // Finding #1 (Codex BGS P0): NEVER seed fake COMPLETED / 100% tasks in LIVE mode!
  if (getRuntimeMode() === "LIVE") {
    if (!readJsonSafe<CeoBoardStore | null>(ceoPath, null)) {
      writeJsonSafe(ceoPath, { schema_version: "1.1.0", chairman_requests: [], ceo_assignments: [] });
    }
    for (const d of cfg.departments_registry || []) {
      const tPath = getDeptTasksPath(d.path);
      if (!readJsonSafe<DeptTasksStore | null>(tPath, null)) {
        writeJsonSafe(tPath, { schema_version: "1.1.0", department_id: d.id, tasks: [] });
      }
    }
    return;
  }
  const allAgents = getAllAgentsMaster();
  const now = nowStr();

  if (!readJsonSafe<CeoBoardStore | null>(ceoPath, null)) {
    const findLead = (deptId: string) => {
      const ag = allAgents.find((a) => a.department_id === deptId);
      return ag ? `${ag.display_name} (${ag.employee_code})` : "Giám đốc phòng";
    };

    const seedBoard: CeoBoardStore = {
      schema_version: "1.0.0",
      chairman_requests: [
        {
          request_id: "CH-REQ-001",
          title: "Ra mắt hệ sinh thái Content 4 kênh + Cổng Web Game NextAI chuẩn thương hiệu",
          description:
            "Đẩy mạnh dây chuyền video 0-token lên 28 gói/tuần, hoàn thiện Web Game Portal & Backend cổng động, kiểm soát 100% an toàn AdMob Test Keys và mở rộng đối tác B2B.",
          priority: "URGENT",
          deadline: "2026-12-15",
          status: "IN_PROGRESS",
          progress_pct: 64,
          created_by: "Chủ tịch Tony Phạm",
          created_at: now,
        },
        {
          request_id: "CH-REQ-002",
          title: "Chuẩn hóa Công ty Mẫu 1 Người NextAI sẵn sàng nhân bản cho khách hàng",
          description:
            "Đóng gói quy trình bàn giao liên phòng CT-01..CT-08, chưng cất đầy đủ lỗi vận hành và kiểm toán độc lập toàn bộ 10 Orchestrators.",
          priority: "HIGH",
          deadline: "2026-12-20",
          status: "IN_PROGRESS",
          progress_pct: 82,
          created_by: "Chủ tịch Tony Phạm",
          created_at: now,
        },
      ],
      ceo_assignments: [
        {
          assignment_id: "CEO-ASG-001",
          chairman_request_id: "CH-REQ-001",
          department_id: "orch-marketing",
          department_name: "PHÒNG MARKETING",
          director_name: findLead("orch-marketing"),
          title: "Vận hành dây chuyền 28 gói nội dung 4 kênh (FB Reels / YT Shorts / Threads / X) mỗi tuần",
          description: "Đọc link từ inbox_links.txt, chạy Whisper CUDA fp16=False + FFmpeg Anti-Copyright và bàn giao Lead sang Kinh doanh.",
          priority: "URGENT",
          progress_pct: 52,
          deadline: "2026-12-07",
          status: "DELAYED",
          escalation_note: "1 tác vụ tải video Facebook Reels bị chậm do giới hạn tốc độ & thiếu proxy sạch — đã báo Giám đốc Marketing.",
          created_at: now,
          updated_at: now,
        },
        {
          assignment_id: "CEO-ASG-002",
          chairman_request_id: "CH-REQ-001",
          department_id: "orch-san-pham-cong-nghe",
          department_name: "KHỐI SẢN PHẨM & CÔNG NGHỆ",
          director_name: findLead("orch-san-pham-cong-nghe"),
          title: "Hoàn thiện App Kotlin Compose + Backend TS/Node + Test thật Samsung A50",
          description: "Sạch 100% brand NextAI, khóa cứng Google AdMob Test Keys, kiểm thử thiết bị thật và bàn giao link sang Marketing.",
          priority: "URGENT",
          progress_pct: 68,
          deadline: "2026-12-10",
          status: "BLOCKED_ISSUE",
          escalation_note: "Tác vụ test APK trên Samsung A50 đang báo lỗi kết nối ADB không dây (chưa bật Wireless Debugging).",
          created_at: now,
          updated_at: now,
        },
        {
          assignment_id: "CEO-ASG-003",
          chairman_request_id: "CH-REQ-001",
          department_id: "orch-kinh-doanh",
          department_name: "PHÒNG KINH DOANH",
          director_name: findLead("orch-kinh-doanh"),
          title: "Tiếp nhận Leads từ Marketing & chốt 10 đối tác triển khai gói Công ty 1 Người",
          description: "Chuẩn hóa bộ báo giá cùng Tài chính và bàn giao hợp đồng đã ký sang Khối Vận hành.",
          priority: "HIGH",
          progress_pct: 45,
          deadline: "2026-12-18",
          status: "IN_PROGRESS",
          escalation_note: "",
          created_at: now,
          updated_at: now,
        },
        {
          assignment_id: "CEO-ASG-004",
          chairman_request_id: "CH-REQ-002",
          department_id: "orch-nhan-su",
          department_name: "PHÒNG NHÂN SỰ",
          director_name: findLead("orch-nhan-su"),
          title: "Duyệt 100% phiếu yêu cầu nhân sự, chuẩn hóa mã NV-AI & giám sát Action 80+ nhân sự",
          description: "Xử lý phiếu tuyển mới từ các Orchestrator, gán đa model AI và cập nhật vị trí Văn phòng 3D.",
          priority: "HIGH",
          progress_pct: 90,
          deadline: "2026-12-05",
          status: "IN_PROGRESS",
          escalation_note: "",
          created_at: now,
          updated_at: now,
        },
        {
          assignment_id: "CEO-ASG-005",
          chairman_request_id: "CH-REQ-002",
          department_id: "orch-tai-chinh",
          department_name: "PHÒNG TÀI CHÍNH - KẾ TOÁN",
          director_name: findLead("orch-tai-chinh"),
          title: "Đối soát ngân sách Token 8 hãng AI & kiểm soát chi tiêu 4 bước",
          description: "Theo dõi định mức tiêu thụ API của từng phòng ban, cảnh báo vượt hạn mức lên CEO/Chủ tịch.",
          priority: "HIGH",
          progress_pct: 85,
          deadline: "2026-12-12",
          status: "IN_PROGRESS",
          escalation_note: "",
          created_at: now,
          updated_at: now,
        },
        {
          assignment_id: "CEO-ASG-006",
          chairman_request_id: "CH-REQ-002",
          department_id: "orch-van-hanh-ho-tro",
          department_name: "KHỐI VẬN HÀNH & HỖ TRỢ",
          director_name: findLead("orch-van-hanh-ho-tro"),
          title: "Đóng gói bộ SOP triển khai mẫu & rà soát pháp chế bản quyền 4 kênh",
          description: "Cập nhật quy trình chuẩn vào kho 03-CHUNG-CAT-QUY-TRINH để nhân bản công ty mới.",
          priority: "MEDIUM",
          progress_pct: 88,
          deadline: "2026-12-16",
          status: "IN_PROGRESS",
          escalation_note: "",
          created_at: now,
          updated_at: now,
        },
        {
          assignment_id: "CEO-ASG-007",
          chairman_request_id: "CH-REQ-002",
          department_id: "orch-dau-tu-du-an",
          department_name: "BAN ĐẦU TƯ & PHÁT TRIỂN DỰ ÁN",
          director_name: findLead("orch-dau-tu-du-an"),
          title: "Thẩm định ROI 3 sáng kiến 10x & chuẩn bị mẫu nhân bản công ty con đầu tiên",
          description: "Hoàn thiện bộ preset ngành nghề và mô hình lợi nhuận cho công ty con thí điểm.",
          priority: "MEDIUM",
          progress_pct: 75,
          deadline: "2026-12-20",
          status: "IN_PROGRESS",
          escalation_note: "",
          created_at: now,
          updated_at: now,
        },
      ],
    };
    writeJsonSafe(ceoPath, seedBoard);
  }

  // Seed realistic per-department agent tasks (ONE_TIME + DAILY_RECURRING + sample issues)
  for (const d of cfg.departments_registry || []) {
    const tPath = getDeptTasksPath(d.path);
    if (readJsonSafe<DeptTasksStore | null>(tPath, null)) continue;

    const deptAgents = allAgents.filter((a) => a.department_id === d.id);
    if (deptAgents.length === 0) continue;

    const pick = (idx: number): AgentRecord => deptAgents[idx % deptAgents.length];
    const tasks: AgentTask[] = [];

    if (d.id === "orch-marketing") {
      const a0 = pick(3);
      const a1 = pick(4);
      const a2 = pick(9);
      const a3 = pick(12);
      const a4 = pick(15);
      tasks.push(
        {
          task_id: "MKT-T-001",
          ceo_assignment_id: "CEO-ASG-001",
          department_id: d.id,
          agent_id: a0.id,
          employee_code: a0.employee_code,
          agent_display_name: a0.display_name,
          title: "Quét inbox_links.txt & tải lô video nguồn hằng ngày (yt-dlp --ignore-errors)",
          description: "Tự động thu thập toàn bộ link mới từ FB Reels / YT Shorts / TikTok mỗi sáng 07:30.",
          task_type: "DAILY_RECURRING",
          schedule_label: "Hằng ngày · 07:30",
          priority: "HIGH",
          progress_pct: 100,
          deadline: "Hằng ngày 08:30",
          status: "COMPLETED",
          issue_reason: "",
          reported_to_director: false,
          director_action_note: "",
          escalated_level: "NONE",
          created_at: now,
          updated_at: now,
        },
        {
          task_id: "MKT-T-002",
          ceo_assignment_id: "CEO-ASG-001",
          department_id: d.id,
          agent_id: a1.id,
          employee_code: a1.employee_code,
          agent_display_name: a1.display_name,
          title: "Tách phụ đề Whisper CUDA (fp16=False) & xuất lệnh FFmpeg Anti-Copyright lô #12",
          description: "Xử lý 10 video mới về chủ đề AI Automation kéo traffic về nextai.global.",
          task_type: "ONE_TIME",
          schedule_label: "Việc 1 lần",
          priority: "HIGH",
          progress_pct: 70,
          deadline: "2026-12-03",
          status: "IN_PROGRESS",
          issue_reason: "",
          reported_to_director: false,
          director_action_note: "",
          escalated_level: "NONE",
          created_at: now,
          updated_at: now,
        },
        {
          task_id: "MKT-T-003",
          ceo_assignment_id: "CEO-ASG-001",
          department_id: d.id,
          agent_id: a2.id,
          employee_code: a2.employee_code,
          agent_display_name: a2.display_name,
          title: "Lên lịch đăng đồng loạt 4 kênh (FB Reels, YT Shorts, Threads, X) & Pinned Comment",
          description: "Đẩy 4 gói nội dung khung giờ vàng 11:30 và 19:45 kèm CTA về Web Game Portal.",
          task_type: "DAILY_RECURRING",
          schedule_label: "Hằng ngày · 11:00 & 19:00",
          priority: "URGENT",
          progress_pct: 40,
          deadline: "Hằng ngày 19:30",
          status: "DELAYED",
          issue_reason: "Chậm tiến độ do chờ duyệt Token/Profile cụm Page mới ở hàng đợi Escalation.",
          reported_to_director: true,
          director_action_note: "",
          escalated_level: "DIRECTOR",
          created_at: now,
          updated_at: now,
        },
        {
          task_id: "MKT-T-004",
          ceo_assignment_id: "CEO-ASG-001",
          department_id: d.id,
          agent_id: a3.id,
          employee_code: a3.employee_code,
          agent_display_name: a3.display_name,
          title: "Kiểm tra sạch IP Proxy & mở 50 profile Antidetect cụm Page quốc tế",
          description: "Chuẩn bị cụm kênh tiếng Anh RPM cao.",
          task_type: "ONE_TIME",
          schedule_label: "Việc 1 lần",
          priority: "HIGH",
          progress_pct: 20,
          deadline: "2026-12-05",
          status: "CANNOT_HANDLE",
          issue_reason: "Agent không tự mua được gói Proxy Residential mới vì vượt thẩm quyền chi tiền — cần Giám đốc Marketing hoặc Chủ tịch cấp duyệt.",
          reported_to_director: true,
          director_action_note: "",
          escalated_level: "DIRECTOR",
          created_at: now,
          updated_at: now,
        },
        {
          task_id: "MKT-T-005",
          ceo_assignment_id: "CEO-ASG-001",
          department_id: d.id,
          agent_id: a4.id,
          employee_code: a4.employee_code,
          agent_display_name: a4.display_name,
          title: "Tổng hợp báo cáo CTR/ROAS & bàn giao Qualified Leads cho Phòng Kinh doanh",
          description: "Đo lường chuyển đổi từng kênh và cập nhật phiếu Handoff CT-02.",
          task_type: "DAILY_RECURRING",
          schedule_label: "Hằng ngày · 20:30",
          priority: "MEDIUM",
          progress_pct: 80,
          deadline: "Hằng ngày 21:00",
          status: "IN_PROGRESS",
          issue_reason: "",
          reported_to_director: false,
          director_action_note: "",
          escalated_level: "NONE",
          created_at: now,
          updated_at: now,
        }
      );
    } else if (d.id === "orch-san-pham-cong-nghe") {
      const a0 = pick(4);
      const a1 = pick(5);
      const a2 = pick(8);
      const a3 = pick(9);
      tasks.push(
        {
          task_id: "SPCN-T-001",
          ceo_assignment_id: "CEO-ASG-002",
          department_id: d.id,
          agent_id: a0.id,
          employee_code: a0.employee_code,
          agent_display_name: a0.display_name,
          title: "Tái dựng App Game Puzzle 2048 sang Kotlin Jetpack Compose sạch 100% brand NextAI",
          description: "Chuẩn package com.nextai.solution.puzzle2048, giữ nguyên Google AdMob Test Keys.",
          task_type: "ONE_TIME",
          schedule_label: "Việc 1 lần",
          priority: "HIGH",
          progress_pct: 78,
          deadline: "2026-12-08",
          status: "IN_PROGRESS",
          issue_reason: "",
          reported_to_director: false,
          director_action_note: "",
          escalated_level: "NONE",
          created_at: now,
          updated_at: now,
        },
        {
          task_id: "SPCN-T-002",
          ceo_assignment_id: "CEO-ASG-002",
          department_id: d.id,
          agent_id: a1.id,
          employee_code: a1.employee_code,
          agent_display_name: a1.display_name,
          title: "Dựng Backend API + OLAP Schema cho cổng Web Game (cổng động bind() 1025..10000)",
          description: "Hoàn thiện REST API điểm số, CMS quản trị game và đồng bộ MySQL.",
          task_type: "ONE_TIME",
          schedule_label: "Việc 1 lần",
          priority: "HIGH",
          progress_pct: 90,
          deadline: "2026-12-06",
          status: "IN_PROGRESS",
          issue_reason: "",
          reported_to_director: false,
          director_action_note: "",
          escalated_level: "NONE",
          created_at: now,
          updated_at: now,
        },
        {
          task_id: "SPCN-T-003",
          ceo_assignment_id: "CEO-ASG-002",
          department_id: d.id,
          agent_id: a2.id,
          employee_code: a2.employee_code,
          agent_display_name: a2.display_name,
          title: "Cài APK & chạy kiểm thử tự động trên điện thoại thật Samsung A50 (192.168.1.2:35977)",
          description: "Kiểm tra hiệu năng UI Compose và xác minh chỉ load quảng cáo AdMob Test.",
          task_type: "ONE_TIME",
          schedule_label: "Việc 1 lần",
          priority: "URGENT",
          progress_pct: 15,
          deadline: "2026-12-04",
          status: "AGENT_ERROR",
          issue_reason: "Lỗi kết nối ADB tới 192.168.1.2:35977 — thiết bị Samsung A50 chưa bật Wireless Debugging (ERR-003: cấm báo pass ảo).",
          reported_to_director: true,
          director_action_note: "",
          escalated_level: "DIRECTOR",
          created_at: now,
          updated_at: now,
        },
        {
          task_id: "SPCN-T-004",
          ceo_assignment_id: "CEO-ASG-002",
          department_id: d.id,
          agent_id: a3.id,
          employee_code: a3.employee_code,
          agent_display_name: a3.display_name,
          title: "Kiểm tra sức khỏe Webserver Next.js, MySQL, cổng mạng & sao lưu Git hằng ngày",
          description: "Đảm bảo hạ tầng Web Portal sẵn sàng cho Cloudflare Tunnel 24/7.",
          task_type: "DAILY_RECURRING",
          schedule_label: "Hằng ngày · 08:00 & 22:00",
          priority: "HIGH",
          progress_pct: 100,
          deadline: "Hằng ngày",
          status: "COMPLETED",
          issue_reason: "",
          reported_to_director: false,
          director_action_note: "",
          escalated_level: "NONE",
          created_at: now,
          updated_at: now,
        }
      );
    } else {
      // Standard seed for every other department (both DAILY_RECURRING and ONE_TIME tasks)
      const a0 = pick(0);
      const a1 = pick(1);
      const a2 = pick(2);
      tasks.push(
        {
          task_id: `${d.code}-T-001`,
          ceo_assignment_id: null,
          department_id: d.id,
          agent_id: a0.id,
          employee_code: a0.employee_code,
          agent_display_name: a0.display_name,
          title: `Tổng hợp báo cáo KPI & rà soát tiến độ hằng ngày — ${d.name}`,
          description: `Cập nhật department_report.json, kiểm tra chất lượng đầu ra và gửi báo cáo lên cấp trên.`,
          task_type: "DAILY_RECURRING",
          schedule_label: "Hằng ngày · 20:00",
          priority: "HIGH",
          progress_pct: 85,
          deadline: "Hằng ngày 20:30",
          status: "IN_PROGRESS",
          issue_reason: "",
          reported_to_director: false,
          director_action_note: "",
          escalated_level: "NONE",
          created_at: now,
          updated_at: now,
        },
        {
          task_id: `${d.code}-T-002`,
          ceo_assignment_id: null,
          department_id: d.id,
          agent_id: a1.id,
          employee_code: a1.employee_code,
          agent_display_name: a1.display_name,
          title: `Thực thi mục tiêu chuyên môn Quý 4 — ${a1.job_title}`,
          description: a1.task,
          task_type: "ONE_TIME",
          schedule_label: "Việc 1 lần",
          priority: "MEDIUM",
          progress_pct: 65,
          deadline: "2026-12-15",
          status: "IN_PROGRESS",
          issue_reason: "",
          reported_to_director: false,
          director_action_note: "",
          escalated_level: "NONE",
          created_at: now,
          updated_at: now,
        },
        {
          task_id: `${d.code}-T-003`,
          ceo_assignment_id: null,
          department_id: d.id,
          agent_id: a2.id,
          employee_code: a2.employee_code,
          agent_display_name: a2.display_name,
          title: `Kiểm tra liên thông phiếu bàn giao & cập nhật kho tri thức chung`,
          description: a2.task,
          task_type: "DAILY_RECURRING",
          schedule_label: "Hằng ngày · 09:00",
          priority: "MEDIUM",
          progress_pct: 100,
          deadline: "Hằng ngày 10:00",
          status: "COMPLETED",
          issue_reason: "",
          reported_to_director: false,
          director_action_note: "",
          escalated_level: "NONE",
          created_at: now,
          updated_at: now,
        }
      );
    }

    writeJsonSafe(tPath, { schema_version: "1.0.0", department_id: d.id, tasks });
  }
}

export function getCeoWorkBoard(): CeoBoardStore & { all_issues_summary: { total_issues: number; by_department: Record<string, number> } } {
  seedDefaultWorkIfMissing();
  const board = readJsonSafe<CeoBoardStore>(getCeoBoardPath(), {
    schema_version: "1.0.0",
    chairman_requests: [],
    ceo_assignments: [],
  });

  const byDept: Record<string, number> = {};
  let totalIssues = 0;
  const cfg = getCompanyConfig();
  for (const d of cfg.departments_registry || []) {
    const store = readJsonSafe<DeptTasksStore>(getDeptTasksPath(d.path), { schema_version: "1.0.0", department_id: d.id, tasks: [] });
    const count = (store.tasks || []).filter((t) => isIssueStatus(t.status)).length;
    byDept[d.id] = count;
    totalIssues += count;
  }

  return {
    ...board,
    all_issues_summary: { total_issues: totalIssues, by_department: byDept },
  };
}

export function getDepartmentTasks(deptId: string): {
  department_id: string;
  department_name: string;
  tasks: AgentTask[];
  issue_tasks: AgentTask[];
  summary: {
    total: number;
    one_time: number;
    daily_recurring: number;
    in_progress: number;
    completed: number;
    delayed: number;
    agent_error: number;
    cannot_handle: number;
    escalated: number;
  };
} {
  seedDefaultWorkIfMissing();
  const cfg = getCompanyConfig();
  const entry = (cfg.departments_registry || []).find((d: any) => d.id === deptId);
  if (!entry) throw new Error(`Không tìm thấy phòng ban '${deptId}'`);

  const allAgents = getAllAgentsMaster();
  const agentMap = new Map(allAgents.map((a) => [a.id, a]));
  const store = readJsonSafe<DeptTasksStore>(getDeptTasksPath(entry.path), {
    schema_version: "1.0.0",
    department_id: deptId,
    tasks: [],
  });

  const enriched = (store.tasks || []).map((t) => {
    const ag = agentMap.get(t.agent_id);
    const liveRunning = isLiveTaskRunning(t.task_id);
    const honestStage =
      t.execution_stage === "RUNNING" && !liveRunning
        ? "QUEUED"
        : liveRunning
        ? "RUNNING"
        : t.execution_stage;
    return {
      ...t,
      execution_stage: honestStage,
      is_live_running: liveRunning,
      department_name: entry.name,
      agent_job_title: ag?.job_title || "",
      ai_provider: ag?.ai_provider || "",
      ai_model: ag?.ai_model || "",
    };
  });

  const issues = enriched.filter((t) => isIssueStatus(t.status) || t.status === "ESCALATED_TO_CEO");

  return {
    department_id: deptId,
    department_name: entry.name,
    tasks: enriched,
    issue_tasks: issues,
    summary: {
      total: enriched.length,
      one_time: enriched.filter((t) => t.task_type === "ONE_TIME").length,
      daily_recurring: enriched.filter((t) => t.task_type === "DAILY_RECURRING").length,
      in_progress: enriched.filter((t) => t.status === "IN_PROGRESS").length,
      completed: enriched.filter((t) => t.status === "COMPLETED" || t.status === "DIRECTOR_RESOLVED").length,
      delayed: enriched.filter((t) => t.status === "DELAYED").length,
      agent_error: enriched.filter((t) => t.status === "AGENT_ERROR").length,
      cannot_handle: enriched.filter((t) => t.status === "CANNOT_HANDLE").length,
      escalated: enriched.filter((t) => t.status === "ESCALATED_TO_CEO").length,
    },
  };
}

export function getAllIssuesAcrossCorporation(): AgentTask[] {
  seedDefaultWorkIfMissing();
  const cfg = getCompanyConfig();
  const issues: AgentTask[] = [];
  for (const d of cfg.departments_registry || []) {
    const dt = getDepartmentTasks(d.id);
    issues.push(...dt.issue_tasks);
  }
  return issues;
}

function nextSequenceId(prefix: string, existingIds: string[]): string {
  let maxNum = 0;
  for (const id of existingIds) {
    if (!id || !id.startsWith(prefix)) continue;
    const tail = id.slice(prefix.length);
    const n = parseInt(tail, 10);
    if (Number.isFinite(n) && n > maxNum) maxNum = n;
  }
  return `${prefix}${String(maxNum + 1).padStart(3, "0")}`;
}

function recalculateParentRequestInBoard(board: CeoBoardStore, requestId: string | null | undefined): void {
  if (!requestId) return;
  const reqIdx = board.chairman_requests.findIndex((r) => r.request_id === requestId);
  if (reqIdx === -1) return;
  const linked = board.ceo_assignments.filter((a) => a.chairman_request_id === requestId);
  if (linked.length === 0) return;
  const avg = Math.round(linked.reduce((acc, x) => acc + (x.progress_pct || 0), 0) / linked.length);
  board.chairman_requests[reqIdx].progress_pct = avg;
  if (avg >= 100) board.chairman_requests[reqIdx].status = "COMPLETED";
  else if (linked.some((x) => x.status === "DELAYED" || x.status === "BLOCKED_ISSUE" || x.status === "ESCALATED_TO_CHAIRMAN")) {
    board.chairman_requests[reqIdx].status = "DELAYED";
  } else {
    board.chairman_requests[reqIdx].status = "IN_PROGRESS";
  }
}

function recalculateParentAssignmentFromTasks(ceoAssignmentId: string | null | undefined): void {
  if (!ceoAssignmentId) return;
  const ceoPath = getCeoBoardPath();
  withFileLock(ceoPath, () => {
    const board = readJsonSafe<CeoBoardStore>(ceoPath, {
      schema_version: "1.0.0",
      chairman_requests: [],
      ceo_assignments: [],
    });
    const asgIdx = board.ceo_assignments.findIndex((a) => a.assignment_id === ceoAssignmentId);
    if (asgIdx === -1) return;
    const cfg = getCompanyConfig();
    const linkedTasks: AgentTask[] = [];
    for (const d of cfg.departments_registry || []) {
      const p = getDeptTasksPath(d.path);
      const s = readJsonSafe<DeptTasksStore>(p, { schema_version: "1.0.0", department_id: d.id, tasks: [] });
      for (const t of s.tasks || []) {
        if (t.ceo_assignment_id === ceoAssignmentId) linkedTasks.push(t);
      }
    }
    if (linkedTasks.length > 0) {
      const avg = Math.round(linkedTasks.reduce((acc, t) => acc + (t.progress_pct || 0), 0) / linkedTasks.length);
      board.ceo_assignments[asgIdx].progress_pct = avg;
      if (avg >= 100) board.ceo_assignments[asgIdx].status = "COMPLETED";
      else if (linkedTasks.some((t) => t.status === "AGENT_ERROR" || t.status === "CANNOT_HANDLE")) {
        board.ceo_assignments[asgIdx].status = "BLOCKED_ISSUE";
      } else if (linkedTasks.some((t) => t.status === "DELAYED")) {
        board.ceo_assignments[asgIdx].status = "DELAYED";
      } else {
        board.ceo_assignments[asgIdx].status = "IN_PROGRESS";
      }
      board.ceo_assignments[asgIdx].updated_at = nowStr();
      recalculateParentRequestInBoard(board, board.ceo_assignments[asgIdx].chairman_request_id);
      writeJsonSafe(ceoPath, board);
    }
  });
}

async function deleteWorkRowsFromMySql(opts: {
  requestIds?: string[];
  assignmentIds?: string[];
  taskIds?: string[];
}): Promise<void> {
  const dbStatus = await probeMySql();
  if (!dbStatus.connected) return;
  try {
    const pool = getPool();
    for (const tid of opts.taskIds || []) {
      await pool.execute(`DELETE FROM agent_tasks WHERE task_id = ?`, [tid]);
    }
    for (const aid of opts.assignmentIds || []) {
      await pool.execute(`DELETE FROM ceo_assignments WHERE assignment_id = ?`, [aid]);
    }
    for (const rid of opts.requestIds || []) {
      await pool.execute(`DELETE FROM chairman_requests WHERE request_id = ?`, [rid]);
    }
  } catch {
    // Non-fatal when tables haven't run db:init yet
  }
}

export async function createChairmanRequest(payload: {
  title: string;
  description: string;
  priority?: "LOW" | "MEDIUM" | "HIGH" | "URGENT";
  deadline?: string;
  auto_assign_departments?: string[];
  auto_cascade_to_agents?: boolean;
  source_idempotency_key?: string;
}): Promise<{
  request: ChairmanRequest;
  assignments_created: CeoAssignment[];
  agent_tasks_dispatched: AgentTask[];
  dispatch_summary: string;
}> {
  seedDefaultWorkIfMissing();
  const sysCtrl = getSystemControlState();
  if (sysCtrl.emergency_stop) {
    throw new Error(`Hệ thống đang Dừng khẩn (Emergency Stop): ${sysCtrl.reason}`);
  }
  const routing = await getModelRoutingConfig();
  const shouldCascade =
    payload.auto_cascade_to_agents !== undefined
      ? payload.auto_cascade_to_agents
      : routing.ceo_dispatch_policy.auto_cascade_to_department_agents;
  const cfg = getCompanyConfig();
  const allAgents = getAllAgentsMaster();

  const targetDeptIds =
    payload.auto_assign_departments && payload.auto_assign_departments.length > 0
      ? payload.auto_assign_departments
      : ["orch-marketing", "orch-san-pham-cong-nghe"];

  const ceoPath = getCeoBoardPath();
  const now = nowStr();
  const srcIdem = String(payload.source_idempotency_key || "").trim();

  const { reqObj, createdAssignments, dispatchedTasks } = withFileLock(ceoPath, () => {
    const board = readJsonSafe<CeoBoardStore>(ceoPath, {
      schema_version: "1.0.0",
      chairman_requests: [],
      ceo_assignments: [],
    });
    // V25-MED-02: Close idempotency crash window between ceo_work_board.json write & work_idempotency partial update!
    if (srcIdem) {
      const existingReq = board.chairman_requests.find((r) => String(r.source_idempotency_key || "").trim() === srcIdem);
      if (existingReq) {
        const existingAsgs = board.ceo_assignments.filter((a) => a.chairman_request_id === existingReq.request_id);
        const existingAsgIds = new Set(existingAsgs.map((a) => a.assignment_id));
        const existingTasks: AgentTask[] = [];
        for (const deptId of new Set(existingAsgs.map((a) => a.department_id))) {
          const dept = (cfg.departments_registry || []).find((d: any) => d.id === deptId);
          if (!dept) continue;
          const tStore = readJsonSafe<DeptTasksStore>(getDeptTasksPath(dept.path), { schema_version: "1.2.0", department_id: dept.id, tasks: [] });
          for (const t of tStore.tasks || []) {
            if (t.ceo_assignment_id && existingAsgIds.has(t.ceo_assignment_id)) {
              existingTasks.push(t);
            }
          }
        }
        return { reqObj: existingReq, createdAssignments: existingAsgs, dispatchedTasks: existingTasks };
      }
    }
    const reqId = nextSequenceId("CH-REQ-", board.chairman_requests.map((r) => r.request_id));
    const reqItem: ChairmanRequest = {
      request_id: reqId,
      title: payload.title.trim(),
      description: (payload.description || "").trim(),
      priority: payload.priority || "HIGH",
      deadline: payload.deadline || "2026-12-30",
      status: "IN_PROGRESS",
      progress_pct: 0,
      created_by: "Chủ tịch Tony Phạm",
      created_at: now,
      ...(srcIdem ? { source_idempotency_key: srcIdem } : {}),
    };
    board.chairman_requests.unshift(reqItem);

    const assignments: CeoAssignment[] = [];
    const tasks: AgentTask[] = [];

    for (const deptId of targetDeptIds) {
      const dept = (cfg.departments_registry || []).find((d: any) => d.id === deptId);
      if (!dept) continue;
      const deptAgents = allAgents.filter((a) => a.department_id === deptId);
      const lead = deptAgents[0];
      const prof = routing.department_model_profiles[deptId];
      const res = prof?.resolution;
      const isBlockedCap = res?.runtime_mode === "BLOCKED_CAPABILITY";
      const plannedModelStr =
        res && res.effective_provider
          ? `${res.effective_provider}/${res.effective_model}`
          : `${routing.effective_ceo_brain.provider}/${routing.effective_ceo_brain.model}`;
      const runtimeTag = isBlockedCap
        ? `[ĐANG CHỜ / BLOCKED_CAPABILITY: ${res?.runtime_note}]`
        : `[Hàng đợi QUEUED · Model dự kiến: ${plannedModelStr} — ${res?.runtime_note || "chờ worker nhận việc"}]`;

      const asg: CeoAssignment = {
        assignment_id: nextSequenceId("CEO-ASG-", board.ceo_assignments.map((a) => a.assignment_id)),
        chairman_request_id: reqId,
        department_id: dept.id,
        department_name: dept.name,
        director_name: lead ? `${lead.display_name} (${lead.employee_code})` : "Giám đốc phòng",
        title: `[Triển khai từ ${reqId}] ${reqItem.title}`,
        description: `${reqItem.description ? `${reqItem.description}\n` : ""}${runtimeTag}`,
        priority: reqItem.priority,
        progress_pct: 0,
        deadline: reqItem.deadline,
        status: isBlockedCap ? "BLOCKED_ISSUE" : "IN_PROGRESS",
        escalation_note: isBlockedCap ? res?.runtime_note || "" : "",
        created_at: now,
        updated_at: now,
      };
      board.ceo_assignments.unshift(asg);
      assignments.push(asg);

      // Automatically cascade down to concrete Agent(s) underneath if enabled
      if (shouldCascade && deptAgents.length > 0) {
        const specialist = deptAgents[1] || deptAgents[0];
        const tPath = getDeptTasksPath(dept.path);
        const taskIdemKey = srcIdem ? `${srcIdem}:dept:${dept.id}` : "";
        const task = withFileLock(tPath, () => {
          const store = readJsonSafe<DeptTasksStore>(tPath, { schema_version: "1.2.0", department_id: dept.id, tasks: [] });
          // V25-R2-LOW-02: Deduplicate cascaded task on mid-loop crash recovery before ceo_work_board.json write!
          if (taskIdemKey) {
            const existingTask = store.tasks.find((t) => String(t.source_idempotency_key || "").trim() === taskIdemKey);
            if (existingTask) return existingTask;
          }
          // MED-04: Do NOT pre-write a fake synthetic run_id before Runtime Coordinator v2 actually creates one!
          const gov = inferDefaultTaskGovernance(dept.id, reqItem.title);
          const createdTask: AgentTask = {
            task_id: nextSequenceId(`${dept.code}-T-`, store.tasks.map((t) => t.task_id)),
            ceo_assignment_id: asg.assignment_id,
            department_id: dept.id,
            department_name: dept.name,
            agent_id: specialist.id,
            employee_code: specialist.employee_code,
            agent_display_name: specialist.display_name,
            title: `[CEO phân công] ${reqItem.title}`,
            description: `${reqItem.description || "Thực thi mục tiêu theo chỉ đạo Chủ tịch."}\n${runtimeTag}`,
            task_type: "ONE_TIME",
            schedule_label: "Việc 1 lần · Hàng đợi CEO",
            priority: reqItem.priority,
            progress_pct: 0,
            deadline: reqItem.deadline,
            status: isBlockedCap ? "CANNOT_HANDLE" : "TODO",
            execution_stage: isBlockedCap ? "BLOCKED_CAPABILITY" : "QUEUED",
            execution_engine: "managed_v2",
            task_revision: gov.task_revision,
            record_version: 1,
            criteria_version: gov.criteria_version,
            ...(taskIdemKey ? { source_idempotency_key: taskIdemKey } : {}),
            required_checks: gov.required_checks,
            required_artifact_roles: gov.required_artifact_roles,
            run_id: "",
            requested_model: res?.configured || `${specialist.ai_provider}/${specialist.ai_model}`,
            planned_model: isBlockedCap ? "" : plannedModelStr,
            executed_model: "",
            output_artifact_path: "",
            output_summary: "",
            data_origin: "LIVE",
            issue_reason: isBlockedCap ? res?.runtime_note || "" : "",
            reported_to_director: isBlockedCap,
            director_action_note: "",
            escalated_level: isBlockedCap ? "DIRECTOR" : "NONE",
            created_at: now,
            updated_at: now,
          };
          store.tasks.unshift(createdTask);
          writeJsonSafe(tPath, store);
          return createdTask;
        });
        tasks.push(task);
      }
    }

    writeJsonSafe(ceoPath, board);
    return { reqObj: reqItem, createdAssignments: assignments, dispatchedTasks: tasks };
  });
  await syncWorkTablesToMySql();

  const modeLabel =
    routing.ceo_dispatch_policy.mode === "SINGLE_CEO_HUB"
      ? `Chế độ 1-CEO (${routing.effective_ceo_brain.provider}/${routing.effective_ceo_brain.model})`
      : `Đa model tự động lùi về CEO (${routing.effective_ceo_brain.provider}/${routing.effective_ceo_brain.model})`;

  return {
    request: reqObj,
    assignments_created: createdAssignments,
    agent_tasks_dispatched: dispatchedTasks,
    dispatch_summary: `${modeLabel}: đã phân công ${createdAssignments.length} phòng và giao thẳng xuống ${dispatchedTasks.length} Agent thực thi.`,
  };
}

export async function ceoCascadeAssignmentToAgents(assignmentId: string): Promise<{
  assignment: CeoAssignment;
  tasks_created: AgentTask[];
  runtime_label: string;
}> {
  seedDefaultWorkIfMissing();
  const sysCtrl = getSystemControlState();
  if (sysCtrl.emergency_stop) {
    throw new Error(`Hệ thống đang Dừng khẩn (Emergency Stop): ${sysCtrl.reason}`);
  }
  const ceoPath = getCeoBoardPath();
  const board = readJsonSafe<CeoBoardStore>(ceoPath, {
    schema_version: "1.0.0",
    chairman_requests: [],
    ceo_assignments: [],
  });
  const asg = board.ceo_assignments.find((a) => a.assignment_id === assignmentId);
  if (!asg) throw new Error(`Không tìm thấy đầu việc CEO '${assignmentId}'`);

  const cfg = getCompanyConfig();
  const dept = (cfg.departments_registry || []).find((d: any) => d.id === asg.department_id);
  if (!dept) throw new Error(`Không tìm thấy phòng ban '${asg.department_id}'`);

  const deptAgents = getAllAgentsMaster().filter((a) => a.department_id === dept.id);
  if (deptAgents.length === 0) throw new Error(`Phòng ${dept.name} chưa có Agent nào.`);

  const routing = await getModelRoutingConfig();
  const prof = routing.department_model_profiles[dept.id];
  const res = prof?.resolution;
  const runtimeLabel = res
    ? `${res.effective_provider}/${res.effective_model} (${res.runtime_note})`
    : `${routing.effective_ceo_brain.provider}/${routing.effective_ceo_brain.model}`;

  const tPath = getDeptTasksPath(dept.path);
  const now = nowStr();
  // CRIT-04: Make cascade idempotent per assignment_id (reuse active tasks on retry, create 1 canonical primary task without orphans!)
  const primaryAgent = deptAgents[1] || deptAgents[0];
  const created = withFileLock(tPath, () => {
    const store = readJsonSafe<DeptTasksStore>(tPath, { schema_version: "1.2.0", department_id: dept.id, tasks: [] });
    const existingActive = (store.tasks || []).filter(
      (x) =>
        x.ceo_assignment_id === asg.assignment_id &&
        x.status !== "COMPLETED" &&
        x.status !== "DIRECTOR_RESOLVED"
    );
    if (existingActive.length > 0) {
      return existingActive;
    }
    const taskTitle = `[CEO gọi phân công] Thực thi & kiểm chứng: ${asg.title}`;
    const gov = inferDefaultTaskGovernance(dept.id, taskTitle);
    const t: AgentTask = {
      task_id: nextSequenceId(`${dept.code}-T-`, store.tasks.map((x) => x.task_id)),
      ceo_assignment_id: asg.assignment_id,
      department_id: dept.id,
      department_name: dept.name,
      agent_id: primaryAgent.id,
      employee_code: primaryAgent.employee_code,
      agent_display_name: primaryAgent.display_name,
      title: taskTitle,
      description: `Được CEO tự động phân công từ ${asg.assignment_id}. Model thực chạy: ${runtimeLabel}.`,
      task_type: "ONE_TIME",
      schedule_label: "CEO tự phân công",
      priority: asg.priority,
      progress_pct: 0,
      deadline: asg.deadline,
      status: "IN_PROGRESS",
      execution_stage: "QUEUED",
      execution_engine: "managed_v2",
      task_revision: gov.task_revision,
      criteria_version: gov.criteria_version,
      required_checks: gov.required_checks,
      required_artifact_roles: gov.required_artifact_roles,
      run_id: "",
      issue_reason: "",
      reported_to_director: false,
      director_action_note: "",
      escalated_level: "NONE",
      created_at: now,
      updated_at: now,
    };
    store.tasks.unshift(t);
    writeJsonSafe(tPath, store);
    return [t];
  });
  await syncWorkTablesToMySql();
  return { assignment: asg, tasks_created: created, runtime_label: runtimeLabel };
}

export async function updateChairmanRequest(
  requestId: string,
  payload: {
    title?: string;
    description?: string;
    priority?: "LOW" | "MEDIUM" | "HIGH" | "URGENT";
    deadline?: string;
    status?: "OPEN" | "IN_PROGRESS" | "COMPLETED" | "DELAYED";
    progress_pct?: number;
  }
): Promise<ChairmanRequest> {
  seedDefaultWorkIfMissing();
  const sysCtrl = getSystemControlState();
  if (sysCtrl.emergency_stop) {
    throw new Error(`Hệ thống đang Dừng khẩn (Emergency Stop): ${sysCtrl.reason}`);
  }
  const ceoPath = getCeoBoardPath();
  const item = withFileLock(ceoPath, () => {
    const board = readJsonSafe<CeoBoardStore>(ceoPath, {
      schema_version: "1.0.0",
      chairman_requests: [],
      ceo_assignments: [],
    });
    const idx = board.chairman_requests.findIndex((r) => r.request_id === requestId);
    if (idx === -1) throw new Error(`Không tìm thấy yêu cầu Chủ tịch '${requestId}'`);

    const updated = { ...board.chairman_requests[idx] };
    if (payload.title !== undefined && payload.title.trim()) updated.title = payload.title.trim();
    if (payload.description !== undefined) updated.description = payload.description.trim();
    if (payload.priority) updated.priority = payload.priority;
    if (payload.deadline !== undefined) updated.deadline = payload.deadline.trim();
    if (payload.progress_pct !== undefined) {
      updated.progress_pct = Math.max(0, Math.min(100, Number(payload.progress_pct)));
    }
    if (payload.status) updated.status = payload.status;
    if (updated.progress_pct === 100 && !payload.status) updated.status = "COMPLETED";

    board.chairman_requests[idx] = updated;
    writeJsonSafe(ceoPath, board);
    return updated;
  });
  await syncWorkTablesToMySql();
  return item;
}

export async function deleteChairmanRequest(
  requestId: string,
  cascade = true
): Promise<{ deleted_request_id: string; deleted_assignments: string[]; deleted_tasks: string[] }> {
  seedDefaultWorkIfMissing();
  const sysCtrl = getSystemControlState();
  if (sysCtrl.emergency_stop) {
    throw new Error(`Hệ thống đang Dừng khẩn (Emergency Stop): ${sysCtrl.reason}`);
  }
  const ceoPath = getCeoBoardPath();
  const { deletedAssignments, deletedTasks } = withFileLock(ceoPath, () => {
    const board = readJsonSafe<CeoBoardStore>(ceoPath, {
      schema_version: "1.0.0",
      chairman_requests: [],
      ceo_assignments: [],
    });
    const exists = board.chairman_requests.some((r) => r.request_id === requestId);
    if (!exists) throw new Error(`Không tìm thấy yêu cầu Chủ tịch '${requestId}'`);

    board.chairman_requests = board.chairman_requests.filter((r) => r.request_id !== requestId);
    const delAssignments: string[] = [];
    const delTasks: string[] = [];

    if (cascade) {
      const linkedAsgs = board.ceo_assignments.filter((a) => a.chairman_request_id === requestId);
      for (const a of linkedAsgs) delAssignments.push(a.assignment_id);
      board.ceo_assignments = board.ceo_assignments.filter((a) => a.chairman_request_id !== requestId);

      if (delAssignments.length > 0) {
        const asgSet = new Set(delAssignments);
        const cfg = getCompanyConfig();
        for (const d of cfg.departments_registry || []) {
          const p = getDeptTasksPath(d.path);
          withFileLock(p, () => {
            const s = readJsonSafe<DeptTasksStore>(p, { schema_version: "1.0.0", department_id: d.id, tasks: [] });
            const kept: AgentTask[] = [];
            let changed = false;
            for (const t of s.tasks || []) {
              if (t.ceo_assignment_id && asgSet.has(t.ceo_assignment_id)) {
                delTasks.push(t.task_id);
                changed = true;
              } else {
                kept.push(t);
              }
            }
            if (changed) {
              s.tasks = kept;
              writeJsonSafe(p, s);
            }
          });
        }
      }
    } else {
      board.ceo_assignments = board.ceo_assignments.map((a) =>
        a.chairman_request_id === requestId ? { ...a, chairman_request_id: null } : a
      );
    }

    writeJsonSafe(ceoPath, board);
    return { deletedAssignments: delAssignments, deletedTasks: delTasks };
  });
  await deleteWorkRowsFromMySql({
    requestIds: [requestId],
    assignmentIds: deletedAssignments,
    taskIds: deletedTasks,
  });
  await syncWorkTablesToMySql();
  return {
    deleted_request_id: requestId,
    deleted_assignments: deletedAssignments,
    deleted_tasks: deletedTasks,
  };
}

export async function createCeoAssignment(payload: {
  chairman_request_id?: string | null;
  department_id: string;
  title: string;
  description?: string;
  priority?: "LOW" | "MEDIUM" | "HIGH" | "URGENT";
  deadline?: string;
  source_idempotency_key?: string;
}): Promise<CeoAssignment> {
  seedDefaultWorkIfMissing();
  const sysCtrl = getSystemControlState();
  if (sysCtrl.emergency_stop) {
    throw new Error(`Hệ thống đang Dừng khẩn (Emergency Stop): ${sysCtrl.reason}`);
  }
  const cfg = getCompanyConfig();
  const dept = (cfg.departments_registry || []).find((d: any) => d.id === payload.department_id);
  if (!dept) throw new Error(`Không tìm thấy phòng ban '${payload.department_id}'`);

  const allAgents = getAllAgentsMaster();
  const lead = allAgents.find((a) => a.department_id === dept.id);
  const now = nowStr();
  const ceoPath = getCeoBoardPath();
  const srcIdem = String(payload.source_idempotency_key || "").trim();

  const asg = withFileLock(ceoPath, () => {
    const board = readJsonSafe<CeoBoardStore>(ceoPath, {
      schema_version: "1.0.0",
      chairman_requests: [],
      ceo_assignments: [],
    });
    // V25-MED-02: Close idempotency crash window between ceo_work_board.json write & work_idempotency partial update!
    if (srcIdem) {
      const existing = board.ceo_assignments.find((a) => String(a.source_idempotency_key || "").trim() === srcIdem);
      if (existing) return existing;
    }
    const created: CeoAssignment = {
      assignment_id: nextSequenceId("CEO-ASG-", board.ceo_assignments.map((a) => a.assignment_id)),
      chairman_request_id: payload.chairman_request_id || null,
      department_id: dept.id,
      department_name: dept.name,
      director_name: lead ? `${lead.display_name} (${lead.employee_code})` : "Giám đốc phòng",
      title: payload.title.trim(),
      description: (payload.description || "").trim(),
      priority: payload.priority || "HIGH",
      progress_pct: 0,
      deadline: payload.deadline || "2026-12-20",
      status: "IN_PROGRESS",
      escalation_note: "",
      created_at: now,
      updated_at: now,
      ...(srcIdem ? { source_idempotency_key: srcIdem } : {}),
    };
    board.ceo_assignments.unshift(created);
    writeJsonSafe(ceoPath, board);
    return created;
  });
  await syncWorkTablesToMySql();
  return asg;
}

export async function updateCeoAssignment(
  assignmentId: string,
  payload: {
    title?: string;
    description?: string;
    department_id?: string;
    priority?: "LOW" | "MEDIUM" | "HIGH" | "URGENT";
    progress_pct?: number;
    status?: CeoAssignmentStatus;
    deadline?: string;
    escalation_note?: string;
  }
): Promise<CeoAssignment> {
  seedDefaultWorkIfMissing();
  const sysCtrl = getSystemControlState();
  if (sysCtrl.emergency_stop) {
    throw new Error(`Hệ thống đang Dừng khẩn (Emergency Stop): ${sysCtrl.reason}`);
  }
  const ceoPath = getCeoBoardPath();
  const item = withFileLock(ceoPath, () => {
    const board = readJsonSafe<CeoBoardStore>(ceoPath, {
      schema_version: "1.0.0",
      chairman_requests: [],
      ceo_assignments: [],
    });
    const idx = board.ceo_assignments.findIndex((a) => a.assignment_id === assignmentId);
    if (idx === -1) throw new Error(`Không tìm thấy đầu việc CEO '${assignmentId}'`);

    const now = nowStr();
    const updated = { ...board.ceo_assignments[idx] };
    if (payload.title !== undefined && payload.title.trim()) updated.title = payload.title.trim();
    if (payload.description !== undefined) updated.description = payload.description.trim();
    if (payload.priority) updated.priority = payload.priority;
    if (payload.department_id && payload.department_id !== updated.department_id) {
      const cfg = getCompanyConfig();
      const nextDept = (cfg.departments_registry || []).find((d: any) => d.id === payload.department_id);
      if (!nextDept) throw new Error(`Không tìm thấy phòng ban '${payload.department_id}'`);
      const lead = getAllAgentsMaster().find((a) => a.department_id === nextDept.id);
      updated.department_id = nextDept.id;
      updated.department_name = nextDept.name;
      updated.director_name = lead ? `${lead.display_name} (${lead.employee_code})` : "Giám đốc phòng";
    }
    if (payload.progress_pct !== undefined) updated.progress_pct = Math.max(0, Math.min(100, Number(payload.progress_pct)));
    if (payload.status) updated.status = payload.status;
    if (payload.deadline !== undefined) updated.deadline = payload.deadline.trim();
    if (payload.escalation_note !== undefined) updated.escalation_note = payload.escalation_note.trim();
    if (updated.progress_pct === 100 && !payload.status) updated.status = "COMPLETED";
    updated.updated_at = now;
    board.ceo_assignments[idx] = updated;

    recalculateParentRequestInBoard(board, updated.chairman_request_id);

    writeJsonSafe(ceoPath, board);
    return updated;
  });
  await syncWorkTablesToMySql();
  return item;
}

export async function deleteCeoAssignment(
  assignmentId: string,
  cascadeTasks = true
): Promise<{ deleted_assignment_id: string; deleted_tasks: string[] }> {
  seedDefaultWorkIfMissing();
  const sysCtrl = getSystemControlState();
  if (sysCtrl.emergency_stop) {
    throw new Error(`Hệ thống đang Dừng khẩn (Emergency Stop): ${sysCtrl.reason}`);
  }
  const ceoPath = getCeoBoardPath();
  const deletedTasks = withFileLock(ceoPath, () => {
    const board = readJsonSafe<CeoBoardStore>(ceoPath, {
      schema_version: "1.0.0",
      chairman_requests: [],
      ceo_assignments: [],
    });
    const target = board.ceo_assignments.find((a) => a.assignment_id === assignmentId);
    if (!target) throw new Error(`Không tìm thấy đầu việc CEO '${assignmentId}'`);

    board.ceo_assignments = board.ceo_assignments.filter((a) => a.assignment_id !== assignmentId);
    recalculateParentRequestInBoard(board, target.chairman_request_id);

    const delTasks: string[] = [];
    const cfg = getCompanyConfig();
    for (const d of cfg.departments_registry || []) {
      const p = getDeptTasksPath(d.path);
      withFileLock(p, () => {
        const s = readJsonSafe<DeptTasksStore>(p, { schema_version: "1.0.0", department_id: d.id, tasks: [] });
        let changed = false;
        if (cascadeTasks) {
          const kept: AgentTask[] = [];
          for (const t of s.tasks || []) {
            if (t.ceo_assignment_id === assignmentId) {
              delTasks.push(t.task_id);
              changed = true;
            } else {
              kept.push(t);
            }
          }
          if (changed) s.tasks = kept;
        } else {
          for (const t of s.tasks || []) {
            if (t.ceo_assignment_id === assignmentId) {
              t.ceo_assignment_id = null;
              changed = true;
            }
          }
        }
        if (changed) writeJsonSafe(p, s);
      });
    }

    writeJsonSafe(ceoPath, board);
    return delTasks;
  });
  await deleteWorkRowsFromMySql({
    assignmentIds: [assignmentId],
    taskIds: deletedTasks,
  });
  await syncWorkTablesToMySql();
  return { deleted_assignment_id: assignmentId, deleted_tasks: deletedTasks };
}

export async function createDepartmentAgentTask(payload: {
  department_id: string;
  agent_id: string;
  ceo_assignment_id?: string | null;
  title: string;
  description?: string;
  task_type?: TaskFrequency;
  schedule_label?: string;
  priority?: "LOW" | "MEDIUM" | "HIGH" | "URGENT";
  deadline?: string;
  task_kind?: "report" | "code";
  required_checks?: string[];
  required_artifact_roles?: string[];
  criteria_version?: number;
  source_idempotency_key?: string;
}): Promise<AgentTask> {
  seedDefaultWorkIfMissing();
  const sysCtrl = getSystemControlState();
  if (sysCtrl.emergency_stop) {
    throw new Error(`Hệ thống đang Dừng khẩn (Emergency Stop): ${sysCtrl.reason}`);
  }
  const cfg = getCompanyConfig();
  const dept = (cfg.departments_registry || []).find((d: any) => d.id === payload.department_id);
  if (!dept) throw new Error(`Không tìm thấy phòng ban '${payload.department_id}'`);

  const agent = getAllAgentsMaster().find((a) => a.id === payload.agent_id && a.department_id === dept.id);
  if (!agent) throw new Error(`Không tìm thấy nhân sự '${payload.agent_id}' trong ${dept.name}`);

  const tPath = getDeptTasksPath(dept.path);
  const now = nowStr();
  const tType: TaskFrequency = payload.task_type || "ONE_TIME";
  const defaultGov = inferDefaultTaskGovernance(dept.id, payload.title, payload.task_kind);
  const reqChecks = Array.isArray(payload.required_checks) && payload.required_checks.length > 0
    ? Array.from(new Set(payload.required_checks.map((s) => String(s || "").trim()).filter(Boolean)))
    : defaultGov.required_checks;
  const reqRoles = Array.isArray(payload.required_artifact_roles) && payload.required_artifact_roles.length > 0
    ? Array.from(new Set(payload.required_artifact_roles.map((s) => String(s || "").trim()).filter(Boolean)))
    : defaultGov.required_artifact_roles;

  const task = withFileLock(tPath, () => {
    const store = readJsonSafe<DeptTasksStore>(tPath, { schema_version: "1.1.0", department_id: dept.id, tasks: [] });
    // v2.5 Hardening: Close crash window between agent_tasks.json write & work_idempotency partial update!
    const srcIdem = String(payload.source_idempotency_key || "").trim();
    if (srcIdem) {
      const existingByIdem = store.tasks.find((x) => String(x.source_idempotency_key || "").trim() === srcIdem);
      if (existingByIdem) {
        return existingByIdem;
      }
    }
    const created: AgentTask = {
      task_id: nextSequenceId(`${dept.code}-T-`, store.tasks.map((x) => x.task_id)),
      ceo_assignment_id: payload.ceo_assignment_id || null,
      department_id: dept.id,
      department_name: dept.name,
      agent_id: agent.id,
      employee_code: agent.employee_code,
      agent_display_name: agent.display_name,
      title: payload.title.trim(),
      description: (payload.description || "").trim(),
      task_type: tType,
      schedule_label: payload.schedule_label?.trim() || (tType === "DAILY_RECURRING" ? "Hằng ngày · 09:00" : "Việc 1 lần"),
      priority: payload.priority || "MEDIUM",
      progress_pct: 0,
      deadline: payload.deadline || (tType === "DAILY_RECURRING" ? "Hằng ngày" : "2026-12-15"),
      status: "IN_PROGRESS",
      execution_stage: "QUEUED",
      execution_engine: "managed_v2",
      task_revision: 1,
      record_version: 1,
      criteria_version:
        payload.criteria_version && Number(payload.criteria_version) >= 1
          ? Math.floor(Number(payload.criteria_version))
          : defaultGov.criteria_version,
      ...(srcIdem ? { source_idempotency_key: srcIdem } : {}),
      required_checks: reqChecks,
      required_artifact_roles: reqRoles,
      issue_reason: "",
      reported_to_director: false,
      director_action_note: "",
      escalated_level: "NONE",
      created_at: now,
      updated_at: now,
    };
    store.tasks.unshift(created);
    writeJsonSafe(tPath, store);
    return created;
  });
  await syncWorkTablesToMySql();
  return task;
}

/**
 * Update an Agent Task:
 * - Agent/User marks status (IN_PROGRESS / COMPLETED / DELAYED / AGENT_ERROR / CANNOT_HANDLE)
 *   -> DELAYED / AGENT_ERROR / CANNOT_HANDLE automatically flags reported_to_director = true!
 * - Director handles directly (DIRECTOR_RESOLVE / REASSIGN_AGENT)
 * - Director escalates up to CEO or Chairman (ESCALATE_UP) -> creates official Escalation!
 */
export async function updateAgentTaskAction(
  taskId: string,
  payload: {
    action_mode?: "UPDATE_STATUS" | "DIRECTOR_RESOLVE" | "REASSIGN_AGENT" | "ESCALATE_UP" | "EDIT_DETAILS";
    title?: string;
    description?: string;
    task_type?: TaskFrequency;
    schedule_label?: string;
    priority?: "LOW" | "MEDIUM" | "HIGH" | "URGENT";
    deadline?: string;
    status?: AgentTaskStatus;
    progress_pct?: number;
    issue_reason?: string;
    director_action_note?: string;
    new_agent_id?: string;
    escalate_to?: "CEO" | "CHAIRMAN";
    output_artifact_path?: string;
    output_summary?: string;
    executed_model?: string;
    required_checks?: string[];
    required_artifact_roles?: string[];
    criteria_version?: number;
    expected_revision?: number;
    expected_record_version?: number;
  }
): Promise<{ task: AgentTask; escalation_created?: any }> {
  seedDefaultWorkIfMissing();
  const sysCtrl = getSystemControlState();
  if (sysCtrl.emergency_stop) {
    throw new Error(`Hệ thống đang Dừng khẩn (Emergency Stop): ${sysCtrl.reason}`);
  }
  const cfg = getCompanyConfig();
  const allAgents = getAllAgentsMaster();
  const now = nowStr();

  let foundDept: any = null;
  let foundPath = "";

  for (const d of cfg.departments_registry || []) {
    const p = getDeptTasksPath(d.path);
    const s = readJsonSafe<DeptTasksStore>(p, { schema_version: "1.0.0", department_id: d.id, tasks: [] });
    if ((s.tasks || []).some((t) => t.task_id === taskId)) {
      foundDept = d;
      foundPath = p;
      break;
    }
  }

  if (!foundDept || !foundPath) {
    throw new Error(`Không tìm thấy đầu việc '${taskId}'`);
  }

  const mode = payload.action_mode || "UPDATE_STATUS";
  let createdEsc: any = null;

  // v2.4 Finding #3: Perform the ENTIRE read -> expected_revision CAS -> mutate -> revision bump -> write
  // atomically INSIDE `withFileLock(foundPath)` so concurrent edits NEVER lose updates or clobber revisions!
  const lockedResult = withFileLock(foundPath, () => {
    const latest = readJsonSafe<DeptTasksStore>(foundPath, {
      schema_version: "1.0.0",
      department_id: foundDept.id,
      tasks: [],
    });
    const latestIdx = (latest.tasks || []).findIndex((t) => t.task_id === taskId);
    if (latestIdx === -1) {
      throw new Error(`Không tìm thấy đầu việc '${taskId}'`);
    }

    const cur = latest.tasks[latestIdx] as AgentTask & Record<string, any>;
    const task: AgentTask = { ...cur };
    const defaultGov = inferDefaultTaskGovernance(foundDept.id, task.title);
    if (!task.task_revision || task.task_revision < 1) task.task_revision = defaultGov.task_revision;
    if (!task.criteria_version || task.criteria_version < 1) task.criteria_version = defaultGov.criteria_version;
    if (!Array.isArray(task.required_checks) || task.required_checks.length === 0) task.required_checks = defaultGov.required_checks;
    if (!Array.isArray(task.required_artifact_roles) || task.required_artifact_roles.length === 0) {
      task.required_artifact_roles = defaultGov.required_artifact_roles;
    }

    if (
      payload.expected_revision !== undefined &&
      Number.isFinite(Number(payload.expected_revision)) &&
      Number(task.task_revision) !== Number(payload.expected_revision)
    ) {
      throw new RuntimeApiError(
        409,
        "VERSION_CONFLICT",
        `Đầu việc '${taskId}' đã thay đổi lên revision ${task.task_revision} (client gửi expected_revision=${payload.expected_revision}) — vui lòng tải lại trước khi sửa.`
      );
    }
    const currentRecordVersion = Number(cur.record_version ?? task.task_revision ?? 1);
    if (
      payload.expected_record_version !== undefined &&
      Number.isFinite(Number(payload.expected_record_version)) &&
      currentRecordVersion !== Number(payload.expected_record_version)
    ) {
      throw new RuntimeApiError(
        409,
        "VERSION_CONFLICT",
        `Đầu việc '${taskId}' đã được cập nhật lên phiên bản bản ghi ${currentRecordVersion} (client gửi expected_record_version=${payload.expected_record_version}) — vui lòng tải lại trước khi sửa.`
      );
    }

    const prevStatus = task.status;

    // CRIT-04: Block direct completion bypass (COMPLETED / DIRECTOR_RESOLVED / DIRECTOR_RESOLVE)
    // on any managed_v2 task (including default managed_v2 when NEXTAI_WORK_USE_RUNTIME_V2 !== "0") OR active Runtime v2 claim!
    const attemptsDirectCompletion =
      mode === "DIRECTOR_RESOLVE" ||
      payload.status === "COMPLETED" ||
      payload.status === "DIRECTOR_RESOLVED";
    if (attemptsDirectCompletion) {
      const managedByDefault = String(process.env.NEXTAI_WORK_USE_RUNTIME_V2 ?? "1").trim() !== "0";
      const isManagedTask =
        task.execution_engine === "managed_v2" || (!task.execution_engine && managedByDefault);
      let activeClaimRunId = "";
      try {
        const claim = getRuntimeStore().getTaskClaim(taskId);
        if (claim) activeClaimRunId = claim.run_id;
      } catch {
        if (isManagedTask) {
          throw new RuntimeApiError(
            409,
            "POLICY_BLOCKED",
            `Không thể xác minh claim của đầu việc managed_v2 '${taskId}' — chặn đánh dấu hoàn tất trực tiếp (fail-closed).`
          );
        }
      }
      if (isManagedTask || activeClaimRunId) {
        throw new RuntimeApiError(
          409,
          "POLICY_BLOCKED",
          `Đầu việc '${taskId}' đang quản trị qua Runtime Coordinator v2${activeClaimRunId ? ` (claim: ${activeClaimRunId})` : ""} — cấm đánh dấu COMPLETED/DIRECTOR_RESOLVED trực tiếp qua PATCH. Bắt buộc hoàn tất qua cổng nghiệm thu /api/runtime/v1/runs/{run_id}/acceptance.`
        );
      }
    }

    if (mode === "EDIT_DETAILS") {
      let revisionBumped = false;
      let criteriaBumped = false;
      if (payload.title !== undefined && payload.title.trim() && payload.title.trim() !== task.title) {
        task.title = payload.title.trim();
        revisionBumped = true;
      }
      if (payload.description !== undefined && payload.description.trim() !== task.description) {
        task.description = payload.description.trim();
        revisionBumped = true;
      }
      if (payload.task_type) task.task_type = payload.task_type;
      if (payload.schedule_label !== undefined) task.schedule_label = payload.schedule_label.trim();
      if (payload.priority) task.priority = payload.priority;
      if (payload.deadline !== undefined && payload.deadline.trim() !== task.deadline) {
        task.deadline = payload.deadline.trim();
        revisionBumped = true;
      }
      if (payload.new_agent_id && payload.new_agent_id !== task.agent_id) {
        const newAg = allAgents.find((a) => a.id === payload.new_agent_id && a.department_id === foundDept.id);
        if (!newAg) throw new Error(`Không tìm thấy nhân sự '${payload.new_agent_id}' thuộc phòng ${foundDept.name}`);
        task.agent_id = newAg.id;
        task.employee_code = newAg.employee_code;
        task.agent_display_name = newAg.display_name;
        revisionBumped = true;
      }
      if (Array.isArray(payload.required_checks)) {
        const cleaned = Array.from(new Set(payload.required_checks.map((s) => String(s || "").trim()).filter(Boolean)));
        if (cleaned.length > 0 && JSON.stringify(cleaned) !== JSON.stringify(task.required_checks)) {
          task.required_checks = cleaned;
          criteriaBumped = true;
          revisionBumped = true;
        }
      }
      if (Array.isArray(payload.required_artifact_roles)) {
        const cleaned = Array.from(new Set(payload.required_artifact_roles.map((s) => String(s || "").trim()).filter(Boolean)));
        if (cleaned.length > 0 && JSON.stringify(cleaned) !== JSON.stringify(task.required_artifact_roles)) {
          task.required_artifact_roles = cleaned;
          criteriaBumped = true;
          revisionBumped = true;
        }
      }
      if (payload.criteria_version && Number(payload.criteria_version) > Number(task.criteria_version || 1)) {
        task.criteria_version = Math.floor(Number(payload.criteria_version));
        revisionBumped = true;
      } else if (criteriaBumped) {
        task.criteria_version = Number(task.criteria_version || 1) + 1;
      }
      if (revisionBumped) {
        task.task_revision = Number(task.task_revision || 1) + 1;
      }
      if (payload.status) task.status = payload.status;
      if (payload.progress_pct !== undefined) task.progress_pct = Math.max(0, Math.min(100, Number(payload.progress_pct)));
      if (payload.issue_reason !== undefined) task.issue_reason = payload.issue_reason.trim();
      if (task.status === "COMPLETED" || task.status === "DIRECTOR_RESOLVED") task.execution_stage = "SUCCEEDED";
      else if (task.status === "IN_PROGRESS") task.execution_stage = "RUNNING";
      else if (task.status === "AGENT_ERROR") task.execution_stage = "FAILED";
      else if (task.status === "CANNOT_HANDLE") task.execution_stage = "BLOCKED_CAPABILITY";
      if (isIssueStatus(task.status)) {
        task.reported_to_director = true;
        task.escalated_level = "DIRECTOR";
      }
    } else if (mode === "DIRECTOR_RESOLVE") {
      task.status = "DIRECTOR_RESOLVED";
      task.progress_pct = 100;
      task.director_action_note = payload.director_action_note?.trim() || "Giám đốc phòng đã trực tiếp xử lý và đóng sự cố.";
      task.reported_to_director = true;
      task.escalated_level = "DIRECTOR";
    } else if (mode === "REASSIGN_AGENT" && payload.new_agent_id) {
      const newAg = allAgents.find((a) => a.id === payload.new_agent_id && a.department_id === foundDept.id);
      if (!newAg) throw new Error(`Không tìm thấy nhân sự '${payload.new_agent_id}' thuộc phòng ${foundDept.name}`);
      task.agent_id = newAg.id;
      task.employee_code = newAg.employee_code;
      task.agent_display_name = newAg.display_name;
      task.task_revision = Number(task.task_revision || 1) + 1;
      task.status = "IN_PROGRESS";
      task.director_action_note =
        payload.director_action_note?.trim() ||
        `Giám đốc phòng đã điều phối giao lại cho ${newAg.display_name} (${newAg.employee_code}) xử lý tiếp.`;
      task.issue_reason = "";
    } else if (mode === "ESCALATE_UP") {
      const targetLevel = payload.escalate_to || "CHAIRMAN";
      task.status = "ESCALATED_TO_CEO";
      task.reported_to_director = true;
      task.escalated_level = targetLevel;
      task.director_action_note =
        payload.director_action_note?.trim() ||
        `Giám đốc ${foundDept.name} đã đẩy sự cố lên cấp ${targetLevel === "CHAIRMAN" ? "Chủ tịch" : "CEO"} xử lý.`;
    } else {
      // Normal status / progress update
      if (payload.status) task.status = payload.status;
      if (payload.progress_pct !== undefined) task.progress_pct = Math.max(0, Math.min(100, Number(payload.progress_pct)));
      if (payload.issue_reason !== undefined) task.issue_reason = payload.issue_reason.trim();
      if (payload.output_artifact_path !== undefined) task.output_artifact_path = payload.output_artifact_path.trim();
      if (payload.output_summary !== undefined) task.output_summary = payload.output_summary.trim();
      if (payload.executed_model !== undefined) task.executed_model = payload.executed_model.trim();
      task.data_origin = "LIVE";
      if (task.status === "COMPLETED" || task.status === "DIRECTOR_RESOLVED") task.execution_stage = "SUCCEEDED";
      else if (task.status === "IN_PROGRESS") task.execution_stage = "RUNNING";
      else if (task.status === "AGENT_ERROR") task.execution_stage = "FAILED";
      else if (task.status === "CANNOT_HANDLE") task.execution_stage = "BLOCKED_CAPABILITY";
      if (isIssueStatus(task.status)) {
        task.reported_to_director = true;
        task.escalated_level = "DIRECTOR";
        if (!task.issue_reason) {
          task.issue_reason =
            task.status === "AGENT_ERROR"
              ? "Agent gặp lỗi trong quá trình thực thi — tự động báo cáo Giám đốc phòng."
              : task.status === "CANNOT_HANDLE"
              ? "Vượt khả năng/thẩm quyền của Agent — tự động báo cáo Giám đốc phòng."
              : "Công việc chậm tiến độ so với Deadline — tự động báo cáo Giám đốc phòng.";
        }
      }
    }

    // R2-HIGH-01: Bump optimistic concurrency `record_version` on EVERY mutation inside lock,
    // while keeping semantic `task_revision` bumped ONLY on spec-changing edits (EDIT_DETAILS spec fields / REASSIGN_AGENT)
    // so routine UPDATE_STATUS / progress_pct / ESCALATE_UP NEVER breaks active run acceptance projection!
    task.record_version = currentRecordVersion + 1;
    task.updated_at = now;
    latest.tasks[latestIdx] = {
      ...task,
      ...(cur.run_id && !task.run_id ? { run_id: cur.run_id } : {}),
      ...(cur.last_projected_run_id ? { last_projected_run_id: cur.last_projected_run_id } : {}),
      ...(cur.last_projected_attempt_no ? { last_projected_attempt_no: cur.last_projected_attempt_no } : {}),
      ...(cur.last_projected_task_revision ? { last_projected_task_revision: cur.last_projected_task_revision } : {}),
      ...(cur.last_acceptance_id ? { last_acceptance_id: cur.last_acceptance_id } : {}),
    } as AgentTask;
    writeJsonSafe(foundPath, latest);
    return { task: latest.tasks[latestIdx], prevStatus };
  });

  const { task, prevStatus } = lockedResult;

  if (mode === "ESCALATE_UP") {
    const targetLevel = payload.escalate_to || "CHAIRMAN";
    const ceoPath = getCeoBoardPath();
    if (task.ceo_assignment_id) {
      withFileLock(ceoPath, () => {
        const board = readJsonSafe<CeoBoardStore>(ceoPath, { schema_version: "1.0.0", chairman_requests: [], ceo_assignments: [] });
        const asg = board.ceo_assignments.find((a) => a.assignment_id === task.ceo_assignment_id);
        if (asg) {
          asg.status = targetLevel === "CHAIRMAN" ? "ESCALATED_TO_CHAIRMAN" : "BLOCKED_ISSUE";
          asg.escalation_note = `[${task.task_id}] ${task.issue_reason || task.director_action_note}`;
          asg.updated_at = now;
          writeJsonSafe(ceoPath, board);
        }
      });
    }

    if (targetLevel === "CHAIRMAN") {
      const escPath = path.join(getGroupRoot(), "00-BAO-CAO-CHU-TICH", "ESCALATIONS_CHU_TICH.json");
      withFileLock(escPath, () => {
        const escList = readJsonSafe<any[]>(escPath, []);
        createdEsc = {
          escalation_id: `ESC-${String(escList.length + 1).padStart(3, "0")}`,
          priority: "HIGH",
          status: "PENDING",
          from_department: foundDept.id,
          from_agent: `Giám đốc ${foundDept.name} (từ sự cố ${task.task_id} — ${task.agent_display_name})`,
          title: `Xử lý sự cố công việc ${task.task_id}: ${task.title}`,
          question: `Nhân sự ${task.agent_display_name} (${task.employee_code}) báo cáo tình trạng [${prevStatus}]: ${task.issue_reason || "Cần cấp trên tháo gỡ"}. ${task.director_action_note}`,
          action_required: "Chủ tịch duyệt cấp tài nguyên, tháo gỡ vướng mắc hoặc chỉ đạo trực tiếp phòng ban.",
          created_at: now,
          chairman_decision_note: "",
        };
        escList.unshift(createdEsc);
        writeJsonSafe(escPath, escList);
      });
    }
  }

  if (task.ceo_assignment_id && mode !== "ESCALATE_UP") {
    recalculateParentAssignmentFromTasks(task.ceo_assignment_id);
  }

  await appendActivityLog({
    agent_id: task.agent_id,
    employee_code: task.employee_code,
    display_name: task.agent_display_name,
    department_id: foundDept.id,
    department_name: foundDept.name,
    previous_status: prevStatus,
    new_status: task.status,
    action_note: `[${task.task_id}] ${task.title} — ${task.director_action_note || task.issue_reason || `Tiến độ ${task.progress_pct}%`}`,
    actor: mode === "UPDATE_STATUS" || mode === "EDIT_DETAILS" ? `${task.agent_display_name} / Phòng ban` : `Giám đốc ${foundDept.name}`,
  });

  // Automatically record 6-item Post-Task Compliance Record (Log, Task, Memory, Error, Distill, Lesson) on completion or error
  if (
    task.status === "COMPLETED" ||
    task.status === "DIRECTOR_RESOLVED" ||
    isIssueStatus(task.status) ||
    task.status === "ESCALATED_TO_CEO"
  ) {
    try {
      recordPostTaskCompliance({
        department_id: foundDept.id,
        agent: `${task.employee_code}-${task.agent_display_name}`,
        task_id: task.task_id,
        status: task.status,
        summary: `[${prevStatus} -> ${task.status}] ${task.title}`,
        memory: task.director_action_note || task.issue_reason || `Đầu việc ${task.task_id} đạt ${task.progress_pct}% (${task.schedule_label}).`,
        error: isIssueStatus(task.status) ? task.issue_reason || task.status : "NONE",
        lesson_learned:
          mode === "DIRECTOR_RESOLVE"
            ? `Giám đốc ${foundDept.name} đã xử lý dứt điểm: ${task.director_action_note}`
            : isIssueStatus(task.status)
            ? `Cần rà soát sớm điểm nghẽn để không lặp lỗi ở đầu việc ${task.task_id}.`
            : `Hoàn tất đầu việc ${task.task_id} đúng hạn (${task.deadline}).`,
      });
    } catch {
      // Non-fatal
    }
  }

  if (createdEsc) {
    await runPythonCorporateSync(false);
    await syncAllToMySql();
  }
  await syncWorkTablesToMySql();

  return { task, escalation_created: createdEsc };
}

export async function deleteAgentTask(taskId: string): Promise<{
  deleted_task_id: string;
  department_id: string;
  ceo_assignment_id: string | null;
}> {
  seedDefaultWorkIfMissing();
  const sysCtrl = getSystemControlState();
  if (sysCtrl.emergency_stop) {
    throw new Error(`Hệ thống đang Dừng khẩn (Emergency Stop): ${sysCtrl.reason}`);
  }
  const cfg = getCompanyConfig();
  for (const d of cfg.departments_registry || []) {
    const p = getDeptTasksPath(d.path);
    const target = withFileLock(p, () => {
      const s = readJsonSafe<DeptTasksStore>(p, { schema_version: "1.0.0", department_id: d.id, tasks: [] });
      const found = (s.tasks || []).find((t) => t.task_id === taskId);
      if (!found) return null;
      s.tasks = (s.tasks || []).filter((t) => t.task_id !== taskId);
      writeJsonSafe(p, s);
      return found;
    });
    if (target) {
      if (target.ceo_assignment_id) {
        recalculateParentAssignmentFromTasks(target.ceo_assignment_id);
      }
      await deleteWorkRowsFromMySql({ taskIds: [taskId] });
      await syncWorkTablesToMySql();
      return {
        deleted_task_id: taskId,
        department_id: d.id,
        ceo_assignment_id: target.ceo_assignment_id || null,
      };
    }
  }
  throw new Error(`Không tìm thấy đầu việc '${taskId}'`);
}

export async function syncWorkTablesToMySql(): Promise<void> {
  const dbStatus = await probeMySql();
  if (!dbStatus.connected) return;
  try {
    const pool = getPool();
    const board = getCeoWorkBoard();
    for (const cr of board.chairman_requests) {
      await pool.execute(
        `INSERT INTO chairman_requests (request_id, title, description, priority, deadline, status, progress_pct, created_by, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON DUPLICATE KEY UPDATE title=VALUES(title), description=VALUES(description), priority=VALUES(priority), deadline=VALUES(deadline), status=VALUES(status), progress_pct=VALUES(progress_pct)`,
        [cr.request_id, cr.title, cr.description, cr.priority, cr.deadline || null, cr.status, cr.progress_pct, cr.created_by, cr.created_at]
      );
    }
    for (const a of board.ceo_assignments) {
      await pool.execute(
        `INSERT INTO ceo_assignments (assignment_id, chairman_request_id, department_id, department_name, director_name, title, description, priority, progress_pct, deadline, status, escalation_note, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON DUPLICATE KEY UPDATE department_id=VALUES(department_id), department_name=VALUES(department_name), director_name=VALUES(director_name), title=VALUES(title), description=VALUES(description), priority=VALUES(priority), progress_pct=VALUES(progress_pct), deadline=VALUES(deadline), status=VALUES(status), escalation_note=VALUES(escalation_note)`,
        [a.assignment_id, a.chairman_request_id, a.department_id, a.department_name, a.director_name, a.title, a.description, a.priority, a.progress_pct, a.deadline || null, a.status, a.escalation_note, a.created_at]
      );
    }
    const cfg = getCompanyConfig();
    for (const d of cfg.departments_registry || []) {
      const dt = getDepartmentTasks(d.id);
      for (const t of dt.tasks) {
        await pool.execute(
          `INSERT INTO agent_tasks (task_id, ceo_assignment_id, department_id, agent_id, employee_code, agent_display_name, title, description, task_type, schedule_label, priority, progress_pct, deadline, status, issue_reason, reported_to_director, director_action_note, escalated_level, created_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
           ON DUPLICATE KEY UPDATE agent_id=VALUES(agent_id), employee_code=VALUES(employee_code), agent_display_name=VALUES(agent_display_name), title=VALUES(title), description=VALUES(description), task_type=VALUES(task_type), schedule_label=VALUES(schedule_label), priority=VALUES(priority), progress_pct=VALUES(progress_pct), deadline=VALUES(deadline), status=VALUES(status), issue_reason=VALUES(issue_reason), reported_to_director=VALUES(reported_to_director), director_action_note=VALUES(director_action_note), escalated_level=VALUES(escalated_level)`,
          [t.task_id, t.ceo_assignment_id, t.department_id, t.agent_id, t.employee_code, t.agent_display_name, t.title, t.description, t.task_type, t.schedule_label, t.priority, t.progress_pct, t.deadline, t.status, t.issue_reason, t.reported_to_director ? 1 : 0, t.director_action_note, t.escalated_level, t.created_at]
        );
      }
    }
  } catch {
    // Non-fatal when tables haven't run db:init yet
  }
}
