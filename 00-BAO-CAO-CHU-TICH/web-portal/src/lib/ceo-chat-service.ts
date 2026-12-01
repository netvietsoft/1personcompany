import fs from "fs";
import path from "path";
import { execFile } from "child_process";
import { promisify } from "util";
import {
  appendActivityLog,
  getAllAgentsMaster,
  getCompanyConfig,
  getGroupRoot,
  getSystemControlState,
  readJsonSafe,
  writeJsonSafe,
} from "./corp-service";
import {
  buildScopedAiContextForDepartment,
  ensureStructuredBusinessDataDirs,
  getAiDataScopePolicy,
  getBusinessDataOverview,
  getDepartmentDataSlug,
  getDepartmentDataSlugById,
} from "./business-data-service";
import { createChairmanRequest, getCeoWorkBoard, updateCeoAssignment } from "./work-service";
import { triggerTaskExecutionAsync } from "./agent-runner-service";
import {
  getRuntimeConfig,
  launchPaseoFullToolAgent,
  needsFullToolExecution,
} from "./agent-runtime-base";
import { buildDeptSeoSlug, buildWorkCeoAsgPath, buildWorkChairmanReqPath, buildWorkDeptPath } from "./seo-routes";

const execFileAsync = promisify(execFile);

export interface CeoChatAttachment {
  id: string;
  filename: string;
  stored_name: string;
  mime_type: string;
  size_bytes: number;
  is_image: boolean;
  relative_path: string;
  explorer_path?: string;
  preview_url: string;
}

export interface CeoDispatchedDeptItem {
  department_id: string;
  department_name: string;
  department_slug: string;
  assignment_id: string;
  assignment_href: string;
  dept_work_href: string;
  dept_reports_href: string;
  task_id: string;
  agent_name: string;
  employee_code: string;
  title: string;
  summary: string;
}

export interface CeoChatMessage {
  id: string;
  role: "chairman" | "ceo";
  content: string;
  created_at: string;
  attachments: CeoChatAttachment[];
  mode?: "DISPATCH" | "CHAT_ONLY";
  ceo_brain_used?: string;
  dispatch_result?: {
    request_id: string;
    request_title: string;
    request_href: string;
    priority: "LOW" | "MEDIUM" | "HIGH" | "URGENT";
    deadline: string;
    departments: CeoDispatchedDeptItem[];
    auto_execution_started: number;
  } | null;
  paseo_launch?: {
    job_id: string;
    paseo_agent_id: string;
    provider: string;
    title: string;
  } | null;
}

export interface CeoChatStore {
  schema_version: string;
  scope: string;
  updated_at: string;
  messages: CeoChatMessage[];
}

interface CeoDecomposedPlan {
  reply_markdown: string;
  request_title: string;
  priority: "LOW" | "MEDIUM" | "HIGH" | "URGENT";
  deadline: string;
  departments: Array<{
    department_id: string;
    title: string;
    instructions: string;
  }>;
  brain_used: string;
}

const BLOCKED_EXTS = new Set([".exe", ".bat", ".cmd", ".ps1", ".vbs", ".msi", ".dll", ".com", ".scr"]);

function nowStr(): string {
  const vn = new Date(Date.now() + 7 * 60 * 60 * 1000);
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${vn.getUTCFullYear()}-${pad(vn.getUTCMonth() + 1)}-${pad(vn.getUTCDate())} ${pad(vn.getUTCHours())}:${pad(vn.getUTCMinutes())}:${pad(vn.getUTCSeconds())}`;
}

function defaultDeadlineStr(daysAhead = 3): string {
  const vn = new Date(Date.now() + 7 * 60 * 60 * 1000 + daysAhead * 24 * 60 * 60 * 1000);
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${vn.getUTCFullYear()}-${pad(vn.getUTCMonth() + 1)}-${pad(vn.getUTCDate())}`;
}

export function normalizeChatScope(rawScope?: string | null): string {
  const s = (rawScope || "").trim();
  if (!s || s === "chu-tich" || s === "chairman" || s === "ceo" || s === "global") return "chu-tich";
  const cfg = getCompanyConfig();
  const match = (cfg.departments_registry || []).find(
    (d: any) => d.id === s || d.code === s || getDepartmentDataSlug(d) === s
  );
  return match ? match.id : "chu-tich";
}

function getScopeFolderSlug(scope: string): string {
  const norm = normalizeChatScope(scope);
  if (norm === "chu-tich") return "chu-tich";
  return getDepartmentDataSlugById(norm);
}

function getChatHistoryPath(scope = "chu-tich"): string {
  const norm = normalizeChatScope(scope);
  if (norm === "chu-tich") {
    return path.join(getGroupRoot(), "00-BAO-CAO-CHU-TICH", "CEO_CHAT_HISTORY.json");
  }
  const slug = getScopeFolderSlug(norm);
  const dir = path.join(getGroupRoot(), "00-BAO-CAO-CHU-TICH", "CHAT_HISTORIES");
  fs.mkdirSync(dir, { recursive: true });
  return path.join(dir, `${slug}.json`);
}

/**
 * Legacy fallback directory for previously uploaded chat attachments.
 */
export function getChatUploadsDir(): string {
  const dir = path.join(getGroupRoot(), "00-BAO-CAO-CHU-TICH", "CEO_CHAT_UPLOADS");
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

/**
 * Cloud-ready structured chat upload directory inside BUSINESS DATA/IN/<scope>/tu-khung-chat/
 */
export function getScopedChatUploadDir(scope = "chu-tich"): {
  absDir: string;
  explorerFolder: string;
  relativeFolder: string;
} {
  ensureStructuredBusinessDataDirs();
  const folderSlug = getScopeFolderSlug(scope);
  const explorerFolder = `IN/${folderSlug}/tu-khung-chat`;
  const relativeFolder = `BUSINESS DATA/${explorerFolder}`;
  const absDir = path.join(getGroupRoot(), "BUSINESS DATA", "IN", folderSlug, "tu-khung-chat");
  fs.mkdirSync(absDir, { recursive: true });
  return { absDir, explorerFolder, relativeFolder };
}

export function getCeoChatHistory(scope = "chu-tich"): CeoChatStore {
  const norm = normalizeChatScope(scope);
  const cfg = getCompanyConfig();
  const store = readJsonSafe<CeoChatStore>(getChatHistoryPath(norm), {
    schema_version: "2.0.0",
    scope: norm,
    updated_at: nowStr(),
    messages: [],
  });
  if (!Array.isArray(store.messages) || store.messages.length === 0) {
    const companyName = cfg.company_name || "Tập đoàn";
    const deptCount = (cfg.departments_registry || []).length;
    const isGlobal = norm === "chu-tich";
    const deptObj = !isGlobal ? (cfg.departments_registry || []).find((d: any) => d.id === norm) : null;
    const folderSlug = getScopeFolderSlug(norm);

    const welcomeContent = isGlobal
      ? `Chào Chủ tịch! Tôi là **Tổng Giám Đốc (CEO AI)** của **${companyName}** (${deptCount} phòng ban sẵn sàng nhận lệnh).\n\n` +
        `Chủ tịch có thể nhắn chỉ đạo, dán ảnh (\`Ctrl+V\`) hoặc đính kèm file ngay tại đây. Ảnh & tệp tải lên sẽ tự động lưu khoa học vào \`BUSINESS DATA/IN/chu-tich/tu-khung-chat/\` và tôi sẽ **phân rã đúng phòng ban**, chỉ nạp ngữ cảnh đúng phạm vi để **chống đốt token**!`
      : `Chào Chủ tịch / CEO! Tôi là **Giám đốc điều phối ${deptObj?.name || norm}**.\n\n` +
        `Mọi hình ảnh, tài liệu đính kèm trong khung chat này được lưu tự động vào kho riêng \`BUSINESS DATA/IN/${folderSlug}/tu-khung-chat/\` và kết quả xuất ra \`BUSINESS DATA/OUT/${folderSlug}/\`. ` +
        `Tôi sẽ chỉ đọc đúng dữ liệu trong phạm vi phòng (tiết kiệm tối đa token) và giao thẳng cho nhân sự AI trong phòng thực thi ngay!`;

    return {
      schema_version: "2.0.0",
      scope: norm,
      updated_at: nowStr(),
      messages: [
        {
          id: isGlobal ? "CEO-WELCOME-001" : `DEPT-WELCOME-${folderSlug}`,
          role: "ceo",
          content: welcomeContent,
          created_at: nowStr(),
          attachments: [],
          ceo_brain_used: isGlobal ? "CEO Hub Ready" : `Giám đốc ${deptObj?.code || "Phòng"} Ready`,
          dispatch_result: null,
        },
      ],
    };
  }
  return { ...store, scope: norm };
}

function saveCeoChatHistory(store: CeoChatStore, scope = "chu-tich"): void {
  const norm = normalizeChatScope(scope);
  store.scope = norm;
  store.updated_at = nowStr();
  if (store.messages.length > 80) {
    store.messages = store.messages.slice(-80);
  }
  writeJsonSafe(getChatHistoryPath(norm), store);
}

export function clearCeoChatHistory(scope = "chu-tich"): CeoChatStore {
  const norm = normalizeChatScope(scope);
  const empty: CeoChatStore = {
    schema_version: "2.0.0",
    scope: norm,
    updated_at: nowStr(),
    messages: [],
  };
  writeJsonSafe(getChatHistoryPath(norm), empty);
  return getCeoChatHistory(norm);
}

/**
 * Save uploaded chat images/files directly into structured BUSINESS DATA/IN/<scope>/tu-khung-chat/
 */
export async function saveUploadedChatFiles(files: File[], scope = "chu-tich"): Promise<CeoChatAttachment[]> {
  const { absDir, explorerFolder } = getScopedChatUploadDir(scope);
  const root = getGroupRoot();
  const saved: CeoChatAttachment[] = [];

  for (const file of files) {
    if (!file || typeof file.arrayBuffer !== "function") continue;
    const origName = (file.name || "attachment.bin").trim();
    const ext = path.extname(origName).toLowerCase() || (file.type?.startsWith("image/") ? ".png" : ".bin");
    if (BLOCKED_EXTS.has(ext)) {
      throw new Error(`Không cho phép đính kèm tệp thực thi '${ext}'.`);
    }
    const maxBytes = 20 * 1024 * 1024;
    if (file.size > maxBytes) {
      throw new Error(`Tệp '${origName}' vượt quá giới hạn 20MB.`);
    }

    const baseSafe =
      path
        .basename(origName, path.extname(origName))
        .normalize("NFD")
        .replace(/[\u0300-\u036f]/g, "")
        .replace(/đ/g, "d")
        .replace(/Đ/g, "D")
        .replace(/[^a-zA-Z0-9_-]+/g, "-")
        .replace(/^-+|-+$/g, "")
        .slice(0, 48) || "file";

    const stamp = Date.now().toString(36) + "_" + Math.random().toString(36).slice(2, 6);
    const storedName = `${stamp}_${baseSafe}${ext}`;
    const absPath = path.join(absDir, storedName);
    const buf = Buffer.from(await file.arrayBuffer());
    fs.writeFileSync(absPath, buf);

    const isImage =
      (file.type || "").startsWith("image/") ||
      [".png", ".jpg", ".jpeg", ".webp", ".gif"].includes(ext);

    const explorerPath = `${explorerFolder}/${storedName}`;
    saved.push({
      id: `ATT-${stamp}`,
      filename: origName,
      stored_name: storedName,
      mime_type: file.type || (isImage ? "image/png" : "application/octet-stream"),
      size_bytes: buf.length,
      is_image: isImage,
      relative_path: path.relative(root, absPath).replace(/\\/g, "/"),
      explorer_path: explorerPath,
      preview_url: `/api/business-data/raw?path=${encodeURIComponent(explorerPath)}`,
    });
  }

  if (saved.length > 0) {
    try {
      getBusinessDataOverview();
    } catch {}
  }
  return saved;
}

function heuristicDecomposePlan(
  userText: string,
  attachments: CeoChatAttachment[],
  departments: Array<{ id: string; code: string; name: string; mission?: string }>,
  scope = "chu-tich"
): CeoDecomposedPlan {
  const normScope = normalizeChatScope(scope);
  const lower = `${userText} ${attachments.map((a) => a.filename).join(" ")}`.toLowerCase();
  const hasImage = attachments.some((a) => a.is_image);
  const shortGoal =
    userText.trim().replace(/\s+/g, " ").slice(0, 90) ||
    (hasImage ? "Triển khai theo ảnh đính kèm của Chủ tịch" : "Triển khai chỉ đạo Chủ tịch");

  const urgent = /(khẩn|khan|gấp|gap|ngay lập tức|ngay bay gio|hôm nay|hom nay|urgent|cắt lỗ ngay|cháy hàng)/i.test(lower);
  const priority: "URGENT" | "HIGH" | "MEDIUM" = urgent ? "URGENT" : "HIGH";
  const deadline = urgent ? defaultDeadlineStr(0) : defaultDeadlineStr(2);

  // DEPARTMENT-SCOPED CHAT: dispatch directly & exclusively into THIS department!
  if (normScope !== "chu-tich") {
    const targetDept = departments.find((d) => d.id === normScope);
    const deptName = targetDept?.name || normScope;
    const deptSlug = getScopeFolderSlug(normScope);
    const attachNote =
      attachments.length > 0
        ? `\n\n📎 **Đã lưu ${attachments.length} tệp vào \`BUSINESS DATA/IN/${deptSlug}/tu-khung-chat/\`:** ${attachments.map((a) => `\`${a.filename}\``).join(", ")}.`
        : "";
    const instruction =
      `Trưởng phòng ${deptName} tiếp nhận trực tiếp chỉ đạo: "${shortGoal}". ` +
      `Chỉ đọc dữ liệu trong kho phòng BUSINESS DATA/IN/${deptSlug}/ và nguồn Data Sync được cấp quyền (tiết kiệm token), xuất thành phẩm vào BUSINESS DATA/OUT/${deptSlug}/.`;

    return {
      reply_markdown:
        `Thưa Chủ tịch, **${deptName}** đã tiếp nhận trực tiếp chỉ đạo: **“${shortGoal}”**.${attachNote}\n\n` +
        `- **Phạm vi dữ liệu AI:** Chỉ đọc kho \`IN/${deptSlug}/\` + Data Sync được phân quyền (không đọc dữ liệu phòng khác, chống đốt token).\n` +
        `- **Triển khai ngay:** Đã tạo đầu việc chuyên trách và kích hoạt nhân sự AI của **${deptName}** thực thi ngay, xuất báo cáo vào \`OUT/${deptSlug}/\`.`,
      request_title: `[${targetDept?.code || "PHÒNG"}] ${shortGoal}`,
      priority,
      deadline,
      departments: [
        {
          department_id: normScope,
          title: `[Chỉ đạo trực tiếp ➔ ${targetDept?.code || deptName}] ${shortGoal}`,
          instructions: instruction,
        },
      ],
      brain_used: `Giám đốc ${targetDept?.code || "Phòng"} Smart Router`,
    };
  }

  // GLOBAL CHAIRMAN -> CEO DECOMPOSITION
  const operableDepts = departments.filter(
    (d) => d.id !== "orch-vp-chu-tich" && d.id !== "orch-ceo"
  );
  const deptIdsSet = new Set(operableDepts.map((d) => d.id));
  const picked: Array<{ department_id: string; title: string; instructions: string }> = [];
  const addDept = (id: string, title: string, instructions: string) => {
    if (!deptIdsSet.has(id)) return;
    if (picked.some((p) => p.department_id === id)) return;
    picked.push({ department_id: id, title, instructions });
  };

  if (/(ads|quảng cáo|quang cao|facebook|meta|roas|cpm|cpa|marketing|thương hiệu|thuong hieu|content|video|creative|campaign|ngân sách|ngan sach|livestream|lookalike)/i.test(lower)) {
    addDept(
      "orch-marketing",
      `[CEO ➔ Marketing] ${shortGoal}`,
      `Phân tích dữ liệu Ads/Marketing thực tế từ IN/phong-marketing & Sync (Meta Ads, Facebook, GA4), đề xuất tối ưu & cắt lỗ/scale ngay.`
    );
  }
  if (/(vải|vai|phụ kiện|phu kien|nhập khẩu|nhap khau|ncc|nguyên phụ liệu|kho vải|đặt vải|dat vai|cúc|khóa|ren|tweed)/i.test(lower)) {
    addDept(
      "orch-nhap-khau",
      `[CEO ➔ Nhập khẩu] ${shortGoal}`,
      `Kiểm tra tồn kho vải & phụ kiện trong IN/phong-nhap-khau, đối chiếu BOM, báo giá NCC và lên kế hoạch nhập bổ sung.`
    );
  }
  if (/(thiết kế|thiet ke|ra rập|ra rap|may mẫu|may mau|mẫu mới|mau moi|techpack|bộ sưu tập|bst|form|size|kiểu dáng|kieu dang)/i.test(lower) || (hasImage && /(mẫu|mau|váy|vay|đầm|dam|áo|ao|set|vest|blazer|ảnh|anh)/i.test(lower))) {
    addDept(
      "orch-thiet-ke",
      `[CEO ➔ Thiết kế] ${shortGoal}`,
      `Phân tích ảnh mẫu từ IN/chu-tich/tu-khung-chat, lên bản thiết kế chi tiết, thông số ra rập, định mức BOM và kế hoạch may mẫu.`
    );
  }
  if (/(xưởng|xuong|sản xuất|san xuat|gia công|gia cong|lệnh sx|lenh sx|tái sx|tai sx|cắt|may|đối tác|doi tac|qlsx|chậm giao)/i.test(lower)) {
    addDept(
      "orch-san-xuat",
      `[CEO ➔ QLSX] ${shortGoal}`,
      `Phân bổ năng lực 6 xưởng đối tác SX, kiểm tra tiến độ cắt/may/QC và phát lệnh sản xuất lên Cổng Đối Tác SX.`
    );
  }
  if (/(kho|đóng đơn|dong don|tồn kho|ton kho|sku|viettel post|vtp|vận đơn|van don|ship|giao hàng|giao hang|oversell)/i.test(lower)) {
    addDept(
      "orch-kho-dong-don",
      `[CEO ➔ Kho & Đóng đơn] ${shortGoal}`,
      `Kiểm tồn vật lý theo SKU/Size từ Sync (Viettel Post, Shopee, Pancake), đồng bộ tồn đa kênh tránh bán vượt.`
    );
  }
  if (/(pancake|page|inbox|chốt đơn|chot don|shopee|tiktok|hoàn|bom|cứu đơn|cuu don|sale|kinh doanh|khách hàng|khach hang|sđt|ck trước|chuyển khoản)/i.test(lower)) {
    addDept(
      "orch-kinh-doanh-online",
      `[CEO ➔ KD Online] ${shortGoal}`,
      `Triển khai trực Page/Pancake, xử lý đơn Shopee/TikTok từ Sync đa kênh, gọi chốt lead SĐT chưa mua & cứu đơn hoàn.`
    );
    addDept(
      "orch-kinh-doanh",
      `[CEO ➔ Kinh doanh] ${shortGoal}`,
      `Triển khai kế hoạch bán hàng, tối ưu tỷ lệ chốt đơn và báo cáo doanh số chi tiết.`
    );
  }
  if (/(lãi|lai|lỗ|lo|doanh thu|chi phí|chi phi|tài chính|tai chinh|kế toán|ke toan|dòng tiền|dong tien|p&l|biên lợi nhuận|công nợ|cong no|giá vốn|gia von)/i.test(lower)) {
    addDept(
      "orch-tai-chinh",
      `[CEO ➔ Tài chính - Kế toán] ${shortGoal}`,
      `Tổng hợp P&L, đối soát doanh thu thực nhận, chi phí Ads/giá vốn/vận chuyển và cảnh báo biên lợi nhuận trình Chủ tịch.`
    );
  }
  if (/(web|app|code|hệ thống|he thong|api|webhook|realtime|tool|tự động|tu dong|công nghệ|cong nghe|bot|watchdog|lỗi kỹ thuật)/i.test(lower)) {
    addDept(
      "orch-san-pham-cong-nghe",
      `[CEO ➔ Sản phẩm & Công nghệ] ${shortGoal}`,
      `Kiểm tra kỹ thuật, đồng bộ API/Webhook/Data Sync và nâng cấp công cụ theo đúng yêu cầu Chủ tịch.`
    );
  }
  if (/(nhân sự|nhan su|tuyển|tuyen|bổ nhiệm|bo nhiem|agent mới|agent moi|điều chuyển|kpi nhân viên|hr)/i.test(lower)) {
    addDept(
      "orch-nhan-su",
      `[CEO ➔ Nhân sự] ${shortGoal}`,
      `Rà soát sổ bộ nhân sự AI, hiệu suất làm việc (Action) và đề xuất bổ sung/điều phối nhân sự phù hợp.`
    );
  }
  if (/(kiểm toán|kiem toan|giám sát|giam sat|rủi ro|rui ro|sai phạm|tuân thủ|luật cứng)/i.test(lower)) {
    addDept(
      "orch-ban-giam-sat",
      `[CEO ➔ Ban Giám sát] ${shortGoal}`,
      `Kiểm toán độc lập dữ liệu, đối chiếu tuân thủ quy trình và báo cáo thẳng Chủ tịch.`
    );
  }

  if (picked.length === 0) {
    if (hasImage && deptIdsSet.has("orch-thiet-ke")) {
      addDept(
        "orch-thiet-ke",
        `[CEO ➔ Thiết kế] Phân tích hình ảnh Chủ tịch gửi & lên phương án mẫu`,
        `Xem tệp ảnh tại BUSINESS DATA/IN/chu-tich/tu-khung-chat, đánh giá thiết kế/phom dáng/chất liệu và đề xuất triển khai.`
      );
      addDept(
        "orch-marketing",
        `[CEO ➔ Marketing] Đánh giá tiềm năng truyền thông & Ads theo hình ảnh Chủ tịch gửi`,
        `Phân tích tệp ảnh đính kèm, đề xuất góc content/creative và dự kiến hiệu quả chạy Ads.`
      );
    } else {
      const defaults = ["orch-marketing", "orch-kinh-doanh-online", "orch-kinh-doanh", "orch-tai-chinh", "orch-san-pham-cong-nghe"];
      for (const dId of defaults) {
        if (picked.length >= 2) break;
        const dObj = operableDepts.find((x) => x.id === dId);
        if (dObj) {
          addDept(
            dObj.id,
            `[CEO ➔ ${dObj.code}] ${shortGoal}`,
            `Triển khai phần việc thuộc chuyên môn ${dObj.name} theo chỉ đạo của Chủ tịch và xuất báo cáo vào OUT/${getDepartmentDataSlug(dObj)}/.`
          );
        }
      }
      if (picked.length === 0 && operableDepts[0]) {
        addDept(
          operableDepts[0].id,
          `[CEO ➔ ${operableDepts[0].code}] ${shortGoal}`,
          `Triển khai theo chỉ đạo Chủ tịch và báo cáo kết quả.`
        );
      }
    }
  }

  const deptBullets = picked
    .map((p, idx) => {
      const d = operableDepts.find((x) => x.id === p.department_id);
      return `${idx + 1}. **${d?.name || p.department_id}**: ${p.instructions}`;
    })
    .join("\n");

  const attachNote =
    attachments.length > 0
      ? `\n\n📎 **Đã lưu ${attachments.length} tệp vào \`BUSINESS DATA/IN/chu-tich/tu-khung-chat/\`:** ${attachments.map((a) => `\`${a.filename}\``).join(", ")} (gắn đường dẫn trực tiếp cho phòng liên quan để tiết kiệm token).`
      : "";

  return {
    reply_markdown:
      `Thưa Chủ tịch, tôi đã tiếp nhận chỉ đạo: **“${shortGoal}”**.${attachNote}\n\n` +
      `Tôi đã phân rã yêu cầu này thành **${picked.length} đầu việc chuyên trách** và đẩy xuống đúng các phòng ban:\n${deptBullets}\n\n` +
      `Các Agent phụ trách đã được kích hoạt chạy nền (chỉ đọc kho đúng phạm vi, chống đốt token) và sẽ nộp báo cáo vào \`BUSINESS DATA/OUT/<phong>/\`.`,
    request_title: shortGoal,
    priority,
    deadline,
    departments: picked,
    brain_used: "CEO Smart Router (Scoped Token-Saver)",
  };
}

function readEnvLocalKey(key: string): string {
  if (process.env[key]) return String(process.env[key]).trim();
  const candidates = [
    path.join(process.cwd(), ".env.local"),
    path.join(getGroupRoot(), "00-BAO-CAO-CHU-TICH", "web-portal", ".env.local"),
  ];
  for (const p of candidates) {
    if (!fs.existsSync(p)) continue;
    try {
      const lines = fs.readFileSync(p, "utf-8").split(/\r?\n/);
      for (const line of lines) {
        const m = line.match(new RegExp(`^\\s*${key}\\s*=\\s*(.+)\\s*$`));
        if (m) return m[1].trim().replace(/^["']|["']$/g, "");
      }
    } catch {}
  }
  return "";
}

async function tryGeminiMultimodalCeoPlan(
  userText: string,
  attachments: CeoChatAttachment[],
  departments: Array<{ id: string; code: string; name: string }>,
  mode: "DISPATCH" | "CHAT_ONLY",
  scope: string
): Promise<CeoDecomposedPlan | null> {
  const apiKey = readEnvLocalKey("GEMINI_API_KEY") || readEnvLocalKey("GOOGLE_API_KEY");
  if (!apiKey) return null;

  const normScope = normalizeChatScope(scope);
  const root = getGroupRoot();
  const cfg = getCompanyConfig();
  const scopedContext = buildScopedAiContextForDepartment(
    normScope === "chu-tich" ? "orch-ceo" : normScope,
    userText,
    attachments.map((a) => a.relative_path)
  );

  const operable =
    normScope === "chu-tich"
      ? departments.filter((d) => d.id !== "orch-vp-chu-tich" && d.id !== "orch-ceo")
      : departments.filter((d) => d.id === normScope);

  const deptListText = operable.map((d) => `- ${d.id} (${d.code}): ${d.name}`).join("\n");
  const systemPrompt =
    `Bạn là ${normScope === "chu-tich" ? "Tổng Giám Đốc (CEO AI)" : `Giám đốc điều hành ${operable[0]?.name || normScope}`} của ${cfg.legal_display_name || cfg.company_name}.\n` +
    `Chủ tịch vừa nhắn lệnh kèm ảnh/tệp. Hãy phân tích ngắn gọn, sắc bén bằng tiếng Việt.\n` +
    `Phạm vi dữ liệu tiết kiệm Token (${scopedContext.estimated_tokens_used}/${scopedContext.token_budget} tokens):\n${scopedContext.context_text.slice(0, 2200)}\n\n` +
    `Danh sách phòng ban hợp lệ:\n${deptListText}\n\n` +
    `Trả về DUY NHẤT JSON hợp lệ (không thêm markdown codefence):\n` +
    `{\n` +
    `  "reply_markdown": "Câu trả lời trực tiếp cho Chủ tịch (tiếng Việt, rõ ràng, có gạch đầu dòng hành động)",\n` +
    `  "request_title": "Tiêu đề ngắn gọn (tối đa 90 ký tự)",\n` +
    `  "priority": "URGENT | HIGH | MEDIUM | LOW",\n` +
    `  "deadline": "YYYY-MM-DD",\n` +
    `  "departments": [\n` +
    `    { "department_id": "<id hợp lệ>", "title": "Tiêu đề đầu việc", "instructions": "Yêu cầu thực thi chi tiết" }\n` +
    `  ]\n` +
    `}\n` +
    (mode === "CHAT_ONLY" ? `Lưu ý: mode=CHAT_ONLY nên departments để mảng rỗng [].` : `Lưu ý: mode=DISPATCH nên chọn đúng phòng ban liên quan.`);

  const parts: any[] = [{ text: `${systemPrompt}\n\nCHỈ ĐẠO CỦA CHỦ TỊCH:\n${userText || "(Xem ảnh/tệp đính kèm)"}` }];

  for (const att of attachments.filter((a) => a.is_image).slice(0, 4)) {
    const abs = path.join(root, att.relative_path);
    if (fs.existsSync(abs)) {
      const b64 = fs.readFileSync(abs).toString("base64");
      parts.push({
        inline_data: {
          mime_type: att.mime_type || "image/png",
          data: b64,
        },
      });
    }
  }

  for (const att of attachments.filter((a) => !a.is_image && a.size_bytes <= 200 * 1024).slice(0, 2)) {
    const ext = path.extname(att.filename).toLowerCase();
    if ([".txt", ".md", ".csv", ".json"].includes(ext)) {
      try {
        const txt = fs.readFileSync(path.join(root, att.relative_path), "utf-8").slice(0, 3500);
        parts.push({ text: `\n--- Nội dung tệp đính kèm ${att.filename} ---\n${txt}` });
      } catch {}
    }
  }

  try {
    const model = "gemini-2.5-flash";
    const res = await fetch(
      `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent?key=${encodeURIComponent(apiKey)}`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          contents: [{ role: "user", parts }],
          generationConfig: { temperature: 0.35, responseMimeType: "application/json" },
        }),
        signal: AbortSignal.timeout(25000),
      }
    );
    if (!res.ok) return null;
    const data: any = await res.json();
    const rawText = data?.candidates?.[0]?.content?.parts?.[0]?.text || "";
    const jsonMatch = rawText.match(/\{[\s\S]*\}/);
    if (!jsonMatch) return null;
    const parsed = JSON.parse(jsonMatch[0]);
    const validIds = new Set(operable.map((d) => d.id));
    const validDepts = Array.isArray(parsed.departments)
      ? parsed.departments
          .filter((d: any) => d && validIds.has(String(d.department_id)))
          .map((d: any) => ({
            department_id: String(d.department_id),
            title: String(d.title || parsed.request_title || "Triển khai chỉ đạo Chủ tịch").slice(0, 120),
            instructions: String(d.instructions || userText).slice(0, 600),
          }))
      : [];

    return {
      reply_markdown: String(parsed.reply_markdown || "Đã tiếp nhận chỉ đạo của Chủ tịch."),
      request_title: String(parsed.request_title || userText.slice(0, 90) || "Chỉ đạo Chủ tịch").slice(0, 110),
      priority: ["URGENT", "HIGH", "MEDIUM", "LOW"].includes(parsed.priority) ? parsed.priority : "HIGH",
      deadline: /^\d{4}-\d{2}-\d{2}$/.test(String(parsed.deadline || "")) ? String(parsed.deadline) : defaultDeadlineStr(2),
      departments: validDepts,
      brain_used: `google/${model} (Multimodal Scoped LIVE)`,
    };
  } catch {
    return null;
  }
}

async function tryCodexCliCeoPlan(
  userText: string,
  attachments: CeoChatAttachment[],
  departments: Array<{ id: string; code: string; name: string }>,
  mode: "DISPATCH" | "CHAT_ONLY",
  scope: string
): Promise<CeoDecomposedPlan | null> {
  const normScope = normalizeChatScope(scope);
  const operable =
    normScope === "chu-tich"
      ? departments.filter((d) => d.id !== "orch-vp-chu-tich" && d.id !== "orch-ceo")
      : departments.filter((d) => d.id === normScope);
  const deptListText = operable.map((d) => `- ${d.id}: ${d.name}`).join("\n");
  const attText = attachments.length > 0 ? `\nTệp đính kèm: ${attachments.map((a) => a.relative_path).join(", ")}` : "";
  const prompt =
    `Bạn là ${normScope === "chu-tich" ? "CEO AI" : `Giám đốc ${operable[0]?.name || normScope}`}. Trả về DUY NHẤT JSON: ` +
    `{"reply_markdown":"...","request_title":"...","priority":"HIGH","deadline":"${defaultDeadlineStr(2)}","departments":[${mode === "DISPATCH" ? '{"department_id":"...","title":"...","instructions":"..."}' : ""}]}\n` +
    `Phòng ban hợp lệ:\n${deptListText}\nChỉ đạo: ${userText}${attText}`;

  try {
    const { stdout } = await execFileAsync("codex", ["exec", "--skip-git-repo-check", prompt], {
      timeout: 22000,
      maxBuffer: 1024 * 1024,
      windowsHide: true,
    });
    const m = stdout.match(/\{[\s\S]*\}/);
    if (!m) return null;
    const parsed = JSON.parse(m[0]);
    const validIds = new Set(operable.map((d) => d.id));
    const validDepts = Array.isArray(parsed.departments)
      ? parsed.departments
          .filter((d: any) => d && validIds.has(String(d.department_id)))
          .map((d: any) => ({
            department_id: String(d.department_id),
            title: String(d.title || "Triển khai chỉ đạo").slice(0, 120),
            instructions: String(d.instructions || userText).slice(0, 600),
          }))
      : [];
    return {
      reply_markdown: String(parsed.reply_markdown || "Đã tiếp nhận chỉ đạo của Chủ tịch."),
      request_title: String(parsed.request_title || userText.slice(0, 90) || "Chỉ đạo Chủ tịch").slice(0, 110),
      priority: ["URGENT", "HIGH", "MEDIUM", "LOW"].includes(parsed.priority) ? parsed.priority : "HIGH",
      deadline: /^\d{4}-\d{2}-\d{2}$/.test(String(parsed.deadline || "")) ? String(parsed.deadline) : defaultDeadlineStr(2),
      departments: validDepts,
      brain_used: "openai/codex-cli (OAuth LIVE)",
    };
  } catch {
    return null;
  }
}

export async function sendChairmanMessageToCeo(input: {
  text: string;
  attachments?: CeoChatAttachment[];
  mode?: "DISPATCH" | "CHAT_ONLY";
  scope?: string;
  execution_engine?: "AUTO" | "PASEO_FULL_TOOL" | "API_ONLY";
  auto_run?: boolean;
  use_live_llm?: boolean;
}): Promise<{
  chairman_message: CeoChatMessage;
  ceo_message: CeoChatMessage;
  store: CeoChatStore;
}> {
  const sysCtrl = getSystemControlState();
  if (sysCtrl.emergency_stop) {
    throw new Error(`Hệ thống đang Dừng khẩn: ${sysCtrl.reason}`);
  }
  const text = (input.text || "").trim();
  const attachments = input.attachments || [];
  if (!text && attachments.length === 0) {
    throw new Error("Vui lòng nhập nội dung chỉ đạo hoặc đính kèm ảnh/tệp.");
  }

  const normScope = normalizeChatScope(input.scope);
  const mode = input.mode || "DISPATCH";
  const cfg = getCompanyConfig();
  const departments: Array<{ id: string; code: string; name: string }> = cfg.departments_registry || [];
  const store = getCeoChatHistory(normScope);

  const chMsg: CeoChatMessage = {
    id: `MSG-CH-${Date.now().toString(36).toUpperCase()}`,
    role: "chairman",
    content: text || `(Đính kèm ${attachments.length} tệp/ảnh để xử lý)`,
    created_at: nowStr(),
    attachments,
    mode,
  };
  store.messages.push(chMsg);

  let plan: CeoDecomposedPlan | null = null;
  if (input.use_live_llm !== false) {
    plan = await tryGeminiMultimodalCeoPlan(text, attachments, departments, mode, normScope);
    if (!plan && mode === "CHAT_ONLY") {
      plan = await tryCodexCliCeoPlan(text, attachments, departments, mode, normScope);
    }
  }
  const fallbackPlan = heuristicDecomposePlan(text, attachments, departments, normScope);
  if (!plan) {
    plan = fallbackPlan;
  } else if (mode === "DISPATCH" && plan.departments.length === 0) {
    plan.departments = fallbackPlan.departments;
  }

  // Enforce strict department scope if chatting inside a specific department
  if (normScope !== "chu-tich" && mode === "DISPATCH") {
    const filtered = plan.departments.filter((d) => d.department_id === normScope);
    plan.departments = filtered.length > 0 ? filtered : fallbackPlan.departments;
  }

  let dispatchResult: CeoChatMessage["dispatch_result"] = null;
  if (mode === "DISPATCH" && plan.departments.length > 0) {
    const scopeFolder = getScopeFolderSlug(normScope);
    const attachContext =
      attachments.length > 0
        ? `\n\nTệp/Ảnh đính kèm từ khung chat (BUSINESS DATA/IN/${scopeFolder}/tu-khung-chat/):\n${attachments
            .map((a) => `- ${a.filename} (đường dẫn: ${a.relative_path})`)
            .join("\n")}`
        : "";

    const created = await createChairmanRequest({
      title: plan.request_title,
      description: `${text}${attachContext}`,
      priority: plan.priority,
      deadline: plan.deadline,
      auto_assign_departments: plan.departments.map((d) => d.department_id),
      auto_cascade_to_agents: true,
    });

    for (const asg of created.assignments_created) {
      const spec = plan.departments.find((p) => p.department_id === asg.department_id);
      if (spec) {
        try {
          await updateCeoAssignment(asg.assignment_id, {
            title: spec.title,
            description: `${spec.instructions}${attachContext}`,
          });
          asg.title = spec.title;
        } catch {}
      }
    }

    let startedCount = 0;
    if (input.auto_run !== false) {
      for (const dt of created.agent_tasks_dispatched || []) {
        if (dt.execution_stage !== "BLOCKED_CAPABILITY") {
          triggerTaskExecutionAsync(dt.task_id);
          startedCount += 1;
        }
      }
    }

    const deptItems: CeoDispatchedDeptItem[] = created.assignments_created.map((asg) => {
      const matchedTask = (created.agent_tasks_dispatched || []).find((t) => t.ceo_assignment_id === asg.assignment_id);
      const spec = plan!.departments.find((p) => p.department_id === asg.department_id);
      return {
        department_id: asg.department_id,
        department_name: asg.department_name,
        department_slug: buildDeptSeoSlug(asg.department_name),
        assignment_id: asg.assignment_id,
        assignment_href: buildWorkCeoAsgPath(asg.assignment_id, asg.title),
        dept_work_href: buildWorkDeptPath(asg.department_name, "tasks"),
        dept_reports_href: buildWorkDeptPath(asg.department_name, "reports"),
        task_id: matchedTask?.task_id || "",
        agent_name: matchedTask?.agent_display_name || asg.director_name,
        employee_code: matchedTask?.employee_code || "",
        title: asg.title,
        summary: spec?.instructions || asg.description,
      };
    });

    dispatchResult = {
      request_id: created.request.request_id,
      request_title: created.request.title,
      request_href: buildWorkChairmanReqPath(created.request.request_id, created.request.title),
      priority: created.request.priority,
      deadline: created.request.deadline,
      departments: deptItems,
      auto_execution_started: startedCount,
    };

    const targetDeptObj = departments.find((d) => d.id === normScope);
    await appendActivityLog({
      agent_id: normScope === "chu-tich" ? "CEO-AG-001" : `${targetDeptObj?.code || "DEPT"}-LEAD`,
      employee_code: normScope === "chu-tich" ? "NV-AI-007" : "LEAD",
      display_name: normScope === "chu-tich" ? "Tổng Giám Đốc (CEO AI)" : `Giám đốc ${targetDeptObj?.name || normScope}`,
      department_id: normScope === "chu-tich" ? "orch-ceo" : normScope,
      department_name: normScope === "chu-tich" ? "TỔNG GIÁM ĐỐC (CEO)" : targetDeptObj?.name || normScope,
      previous_status: "WORKING",
      new_status: "WORKING",
      action_note: `[Chat ${normScope === "chu-tich" ? "Bàn Chủ Tịch" : targetDeptObj?.code} ➔ ${created.request.request_id}] Phân rã & giao ${deptItems.length} phòng, kích chạy ${startedCount} Agent.`,
      actor: "Chủ tịch Tony Phạm",
    });
  }

  // Optional direct Paseo Full-Tool Agent launch (Chrome DevTools / Playwright / LDPlayer / MCP / Shell)
  let paseoLaunch: CeoChatMessage["paseo_launch"] = null;
  const rtCfg = getRuntimeConfig();
  const reqEngine = input.execution_engine || "AUTO";
  const wantsPaseoDirect =
    input.auto_run !== false &&
    rtCfg.paseo.enabled &&
    (reqEngine === "PASEO_FULL_TOOL" ||
      (reqEngine === "AUTO" && (rtCfg.execution_mode === "PASEO_FULL_TOOL" || needsFullToolExecution(text))));

  if (wantsPaseoDirect) {
    const pRes = await launchPaseoFullToolAgent({
      title: `[Chat ${normScope === "chu-tich" ? "CEO" : normScope}] ${plan.request_title}`,
      prompt: text || `Xử lý yêu cầu và tệp đính kèm từ Chủ tịch (${attachments.map((a) => a.relative_path).join(", ")})`,
      department_id: normScope === "chu-tich" ? plan.departments[0]?.department_id || "orch-ceo" : normScope,
      image_relative_paths: attachments.filter((a) => a.is_image).map((a) => a.relative_path),
      wait_for_completion: false,
    });
    if (pRes.ok && pRes.job && pRes.paseo_agent_id) {
      paseoLaunch = {
        job_id: pRes.job.job_id,
        paseo_agent_id: pRes.paseo_agent_id,
        provider: pRes.provider_used || "paseo",
        title: pRes.job.title,
      };
      plan.reply_markdown += `\n\n⚡ **Đã kích hoạt Paseo Full-Tool Agent (\`${pRes.paseo_agent_id.slice(0, 8)}\` · ${pRes.provider_used})** — có đầy đủ quyền mở **Chrome DevTools, Playwright, LDPlayer/ADB, MCP & Shell** như chạy trực tiếp trên Paseo!`;
    }
  }

  const ceoMsg: CeoChatMessage = {
    id: `MSG-CEO-${Date.now().toString(36).toUpperCase()}`,
    role: "ceo",
    content: plan.reply_markdown,
    created_at: nowStr(),
    attachments: [],
    mode,
    ceo_brain_used: paseoLaunch ? `${plan.brain_used} + Paseo Full-Tool` : plan.brain_used,
    dispatch_result: dispatchResult,
    paseo_launch: paseoLaunch,
  };
  store.messages.push(ceoMsg);
  saveCeoChatHistory(store, normScope);

  return {
    chairman_message: chMsg,
    ceo_message: ceoMsg,
    store,
  };
}

export function getCeoChatSummaryMeta(scope = "chu-tich") {
  const normScope = normalizeChatScope(scope);
  const board = getCeoWorkBoard();
  const cfg = getCompanyConfig();
  const agents = getAllAgentsMaster();
  const policy = getAiDataScopePolicy();
  const folderSlug = getScopeFolderSlug(normScope);

  if (normScope === "chu-tich") {
    const ceoLead = agents.find((a) => a.department_id === "orch-ceo");
    const ceoRule = policy.departments.find((d) => d.department_id === "orch-ceo");
    return {
      scope: "chu-tich",
      is_department_scope: false,
      ceo_name: ceoLead ? `${ceoLead.display_name} (${ceoLead.employee_code})` : "Tổng Giám Đốc (CEO AI)",
      department_name: "Bàn Chủ Tịch ➔ Tổng Giám Đốc (CEO)",
      total_departments: (cfg.departments_registry || []).length,
      total_chairman_requests: board.chairman_requests.length,
      total_ceo_assignments: board.ceo_assignments.length,
      data_in_chat_folder: "BUSINESS DATA/IN/chu-tich/tu-khung-chat",
      data_out_folder: "BUSINESS DATA/OUT/chu-tich",
      explorer_in_path: "IN/chu-tich",
      explorer_out_path: "OUT/chu-tich",
      token_budget: ceoRule?.token_budget || 2200,
      allowed_sync_sources: ceoRule?.allowed_sync_sources || [],
      scope_rationale: ceoRule?.rationale || "Đọc kho Chủ tịch + mục lục chung gọn nhẹ.",
      has_gemini_multimodal_key: Boolean((process.env.GEMINI_API_KEY || process.env.GOOGLE_API_KEY || "").trim()),
    };
  }

  const deptObj = (cfg.departments_registry || []).find((d: any) => d.id === normScope);
  const deptLead = agents.find((a) => a.department_id === normScope);
  const deptRule = policy.departments.find((d) => d.department_id === normScope);
  const deptAgentsCount = agents.filter((a) => a.department_id === normScope).length;

  return {
    scope: normScope,
    is_department_scope: true,
    ceo_name: deptLead ? `${deptLead.display_name} (${deptLead.employee_code})` : `Giám đốc ${deptObj?.code || "Phòng"}`,
    department_name: deptObj?.name || normScope,
    department_code: deptObj?.code || "",
    dept_agents_count: deptAgentsCount,
    total_departments: (cfg.departments_registry || []).length,
    total_chairman_requests: board.chairman_requests.length,
    total_ceo_assignments: board.ceo_assignments.length,
    data_in_chat_folder: `BUSINESS DATA/IN/${folderSlug}/tu-khung-chat`,
    data_out_folder: `BUSINESS DATA/OUT/${folderSlug}`,
    explorer_in_path: `IN/${folderSlug}`,
    explorer_out_path: `OUT/${folderSlug}`,
    token_budget: deptRule?.token_budget || 1800,
    allowed_sync_sources: deptRule?.allowed_sync_sources || [],
    scope_rationale: deptRule?.rationale || "Chỉ đọc kho riêng của phòng, chống đốt token.",
    has_gemini_multimodal_key: Boolean((process.env.GEMINI_API_KEY || process.env.GOOGLE_API_KEY || "").trim()),
  };
}
