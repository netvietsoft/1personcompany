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
import { createChairmanRequest, getCeoWorkBoard, updateCeoAssignment } from "./work-service";
import { triggerTaskExecutionAsync } from "./agent-runner-service";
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
}

export interface CeoChatStore {
  schema_version: string;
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
  const vn = new Date(Date.now() + (7 * 60 * 60 * 1000) + daysAhead * 24 * 60 * 60 * 1000);
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${vn.getUTCFullYear()}-${pad(vn.getUTCMonth() + 1)}-${pad(vn.getUTCDate())}`;
}

function getChatHistoryPath(): string {
  return path.join(getGroupRoot(), "00-BAO-CAO-CHU-TICH", "CEO_CHAT_HISTORY.json");
}

export function getChatUploadsDir(): string {
  const dir = path.join(getGroupRoot(), "00-BAO-CAO-CHU-TICH", "CEO_CHAT_UPLOADS");
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

export function getCeoChatHistory(): CeoChatStore {
  const cfg = getCompanyConfig();
  const store = readJsonSafe<CeoChatStore>(getChatHistoryPath(), {
    schema_version: "1.0.0",
    updated_at: nowStr(),
    messages: [],
  });
  if (!Array.isArray(store.messages) || store.messages.length === 0) {
    const companyName = cfg.company_name || "Tập đoàn";
    const deptCount = (cfg.departments_registry || []).length;
    return {
      schema_version: "1.0.0",
      updated_at: nowStr(),
      messages: [
        {
          id: "CEO-WELCOME-001",
          role: "ceo",
          content:
            `Chào Chủ tịch! Tôi là **Tổng Giám Đốc (CEO AI)** của **${companyName}** (${deptCount} phòng ban sẵn sàng nhận lệnh).\n\n` +
            `Chủ tịch có thể nhắn chỉ đạo, dán ảnh chụp màn hình (` + "`Ctrl+V`" + `) hoặc đính kèm ảnh mẫu / file Excel / PDF / báo cáo ngay tại đây. ` +
            `Tôi sẽ tự động phân tích yêu cầu, **phân rã xuống đúng từng phòng ban liên quan** và kích hoạt Agent chạy ngay!`,
          created_at: nowStr(),
          attachments: [],
          ceo_brain_used: "CEO Hub Ready",
          dispatch_result: null,
        },
      ],
    };
  }
  return store;
}

function saveCeoChatHistory(store: CeoChatStore): void {
  store.updated_at = nowStr();
  if (store.messages.length > 80) {
    store.messages = store.messages.slice(-80);
  }
  writeJsonSafe(getChatHistoryPath(), store);
}

export function clearCeoChatHistory(): CeoChatStore {
  const empty: CeoChatStore = {
    schema_version: "1.0.0",
    updated_at: nowStr(),
    messages: [],
  };
  writeJsonSafe(getChatHistoryPath(), empty);
  return getCeoChatHistory();
}

export async function saveUploadedChatFiles(files: File[]): Promise<CeoChatAttachment[]> {
  const uploadsDir = getChatUploadsDir();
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

    const baseSafe = path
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
    const absPath = path.join(uploadsDir, storedName);
    const buf = Buffer.from(await file.arrayBuffer());
    fs.writeFileSync(absPath, buf);

    const isImage =
      (file.type || "").startsWith("image/") ||
      [".png", ".jpg", ".jpeg", ".webp", ".gif"].includes(ext);

    saved.push({
      id: `ATT-${stamp}`,
      filename: origName,
      stored_name: storedName,
      mime_type: file.type || (isImage ? "image/png" : "application/octet-stream"),
      size_bytes: buf.length,
      is_image: isImage,
      relative_path: path.relative(root, absPath).replace(/\\/g, "/"),
      preview_url: `/api/ceo/chat/uploads/${encodeURIComponent(storedName)}`,
    });
  }
  return saved;
}

function heuristicDecomposePlan(
  userText: string,
  attachments: CeoChatAttachment[],
  departments: Array<{ id: string; code: string; name: string; mission?: string }>
): CeoDecomposedPlan {
  const lower = `${userText} ${attachments.map((a) => a.filename).join(" ")}`.toLowerCase();
  const hasImage = attachments.some((a) => a.is_image);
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

  const shortGoal = userText.trim().replace(/\s+/g, " ").slice(0, 90) || (hasImage ? "Triển khai theo ảnh đính kèm của Chủ tịch" : "Triển khai chỉ đạo Chủ tịch");

  if (/(ads|quảng cáo|quang cao|facebook|meta|roas|cpm|cpa|marketing|thương hiệu|thuong hieu|content|video|creative|campaign|ngân sách|ngan sach|livestream|lookalike)/i.test(lower)) {
    addDept(
      "orch-marketing",
      `[CEO ➔ Marketing] ${shortGoal}`,
      `Phân tích dữ liệu Ads/Marketing thực tế, kiểm tra hiệu suất từng chiến dịch/mã SP, đề xuất phương án tối ưu & cắt lỗ/scale ngay.`
    );
  }
  if (/(vải|vai|phụ kiện|phu kien|nhập khẩu|nhap khau|ncc|nguyên phụ liệu|kho vải|đặt vải|dat vai|cúc|khóa|ren|tweed)/i.test(lower)) {
    addDept(
      "orch-nhap-khau",
      `[CEO ➔ Nhập khẩu] ${shortGoal}`,
      `Kiểm tra tồn kho vải & phụ kiện liên quan, đối chiếu định mức BOM, báo giá NCC và lên kế hoạch nhập bổ sung đúng tiến độ.`
    );
  }
  if (/(thiết kế|thiet ke|ra rập|ra rap|may mẫu|may mau|mẫu mới|mau moi|techpack|bộ sưu tập|bst|form|size|kiểu dáng|kieu dang)/i.test(lower) || (hasImage && /(mẫu|mau|váy|vay|đầm|dam|áo|ao|set|vest|blazer|ảnh|anh)/i.test(lower))) {
    addDept(
      "orch-thiet-ke",
      `[CEO ➔ Thiết kế] ${shortGoal}`,
      `Phân tích hình ảnh/yêu cầu mẫu từ Chủ tịch, lên bản thiết kế chi tiết, thông số ra rập, định mức BOM vải/phụ kiện và kế hoạch may mẫu.`
    );
  }
  if (/(xưởng|xuong|sản xuất|san xuat|gia công|gia cong|lệnh sx|lenh sx|tái sx|tai sx|cắt|may|đối tác|doi tac|qlsx|chậm giao)/i.test(lower)) {
    addDept(
      "orch-san-xuat",
      `[CEO ➔ QLSX] ${shortGoal}`,
      `Phân bổ năng lực 6 xưởng đối tác sản xuất, kiểm tra tiến độ cắt/may/QC và phát lệnh sản xuất lên Cổng Đối Tác SX.`
    );
  }
  if (/(kho|đóng đơn|dong don|tồn kho|ton kho|sku|viettel post|vtp|vận đơn|van don|ship|giao hàng|giao hang|oversell)/i.test(lower)) {
    addDept(
      "orch-kho-dong-don",
      `[CEO ➔ Kho & Đóng đơn] ${shortGoal}`,
      `Kiểm tồn vật lý theo SKU/Size, đồng bộ tồn đa kênh tránh bán vượt, rà soát đóng gói & vận đơn Viettel Post.`
    );
  }
  if (/(pancake|page|inbox|chốt đơn|chot don|shopee|tiktok|hoàn|bom|cứu đơn|cuu don|sale|kinh doanh|khách hàng|khach hang|sđt|ck trước|chuyển khoản)/i.test(lower)) {
    addDept(
      "orch-kinh-doanh-online",
      `[CEO ➔ KD Online] ${shortGoal}`,
      `Triển khai trực Page/Pancake, xử lý đơn sàn Shopee/TikTok, gọi chốt lead SĐT chưa mua và cứu đơn hoàn / đẩy tỷ lệ CK trước ≥75%.`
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
      `Kiểm tra kỹ thuật, đồng bộ API/Webhook/tự động hóa và nâng cấp công cụ theo đúng yêu cầu Chủ tịch.`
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

  // Smart fallback if Chairman gave a broad strategic request (or just attached an image without specific keywords)
  if (picked.length === 0) {
    if (hasImage && deptIdsSet.has("orch-thiet-ke")) {
      addDept(
        "orch-thiet-ke",
        `[CEO ➔ Thiết kế] Phân tích hình ảnh Chủ tịch gửi & lên phương án mẫu`,
        `Xem tệp ảnh Chủ tịch đính kèm, đánh giá thiết kế/phom dáng/chất liệu và đề xuất phương án triển khai.`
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
            `Triển khai phần việc thuộc chuyên môn ${dObj.name} theo chỉ đạo của Chủ tịch và nộp báo cáo hoàn thành.`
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

  const urgent = /(khẩn|khan|gấp|gap|ngay lập tức|ngay bay gio|hôm nay|hom nay|urgent|cắt lỗ ngay|cháy hàng)/i.test(lower);
  const priority: "URGENT" | "HIGH" | "MEDIUM" = urgent ? "URGENT" : "HIGH";
  const deadline = urgent ? defaultDeadlineStr(0) : defaultDeadlineStr(2);

  const deptBullets = picked
    .map((p, idx) => {
      const d = operableDepts.find((x) => x.id === p.department_id);
      return `${idx + 1}. **${d?.name || p.department_id}**: ${p.instructions}`;
    })
    .join("\n");

  const attachNote =
    attachments.length > 0
      ? `\n\n📎 **Đã tiếp nhận ${attachments.length} tệp đính kèm:** ${attachments.map((a) => `\`${a.filename}\``).join(", ")} (đã gắn đường dẫn cho từng phòng ban đọc trực tiếp).`
      : "";

  return {
    reply_markdown:
      `Thưa Chủ tịch, tôi đã tiếp nhận chỉ đạo: **“${shortGoal}”**.${attachNote}\n\n` +
      `Tôi đã phân rã yêu cầu này thành **${picked.length} đầu việc chuyên trách** và đẩy xuống các phòng ban sau:\n${deptBullets}\n\n` +
      `Các Agent phụ trách đã được kích hoạt chạy nền và sẽ nộp báo cáo hoàn thành lên Trưởng phòng kiểm tra & trình Chủ tịch.`,
    request_title: shortGoal,
    priority,
    deadline,
    departments: picked,
    brain_used: "CEO Smart Router (Local Instant)",
  };
}

async function tryGeminiMultimodalCeoPlan(
  userText: string,
  attachments: CeoChatAttachment[],
  departments: Array<{ id: string; code: string; name: string; mission?: string }>,
  mode: "DISPATCH" | "CHAT_ONLY"
): Promise<CeoDecomposedPlan | null> {
  const apiKey = (process.env.GEMINI_API_KEY || process.env.GOOGLE_API_KEY || "").trim();
  if (!apiKey) return null;

  const operable = departments.filter((d) => d.id !== "orch-vp-chu-tich" && d.id !== "orch-ceo");
  const deptCatalog = operable.map((d) => `- ${d.id} (${d.code}): ${d.name}`).join("\n");
  const root = getGroupRoot();

  const parts: any[] = [];
  const systemPrompt =
    mode === "CHAT_ONLY"
      ? `Bạn là Tổng Giám Đốc (CEO AI) của công ty đang trò chuyện trực tiếp với Chủ tịch bằng tiếng Việt rõ ràng, súc tích, thực chiến. Trả về JSON thuần (không bọc markdown): {"reply_markdown":"...","request_title":"...","priority":"HIGH","deadline":"${defaultDeadlineStr(2)}","departments":[]}`
      : `Bạn là Tổng Giám Đốc (CEO AI) nhận chỉ đạo trực tiếp từ Chủ tịch. Hãy phân tích kỹ nội dung (kể cả ảnh/tệp đính kèm nếu có) và phân rã xuống 1 đến 4 phòng ban phù hợp nhất trong danh sách sau:\n${deptCatalog}\n\nTrả về DUY NHẤT 1 đối tượng JSON hợp lệ (không thêm chữ ngoài JSON):\n{\n  "reply_markdown": "Phản hồi điều hành ngắn gọn, sắc bén gửi Chủ tịch (tiếng Việt, dùng gạch đầu dòng rõ ràng)",\n  "request_title": "Tiêu đề ngắn gọn <= 90 ký tự",\n  "priority": "URGENT | HIGH | MEDIUM | LOW",\n  "deadline": "YYYY-MM-DD",\n  "departments": [\n    { "department_id": "id chính xác trong danh sách trên", "title": "Tên đầu việc giao phòng", "instructions": "Chỉ đạo cụ thể & tiêu chuẩn đầu ra cho phòng" }\n  ]\n}`;

  parts.push({
    text: `${systemPrompt}\n\nCHỈ ĐẠO CỦA CHỦ TỊCH:\n${userText || "(Chủ tịch gửi tệp/ảnh đính kèm)"}\n${
      attachments.length ? `\nTệp đính kèm: ${attachments.map((a) => `${a.filename} (${a.mime_type})`).join(", ")}` : ""
    }`,
  });

  // Attach inline base64 images (up to 3 images, < 4MB each) so Gemini REALLY SEES the Chairman's images!
  for (const att of attachments.filter((a) => a.is_image && a.size_bytes <= 4 * 1024 * 1024).slice(0, 3)) {
    try {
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
    } catch {}
  }

  // Attach text content preview for small text/csv/md/json files
  for (const att of attachments.filter((a) => !a.is_image && a.size_bytes <= 200 * 1024).slice(0, 2)) {
    const ext = path.extname(att.filename).toLowerCase();
    if ([".txt", ".md", ".csv", ".json"].includes(ext)) {
      try {
        const txt = fs.readFileSync(path.join(root, att.relative_path), "utf-8").slice(0, 4000);
        parts.push({ text: `\n[Nội dung tệp ${att.filename}]:\n${txt}` });
      } catch {}
    }
  }

  try {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), 16000);
    const model = "gemini-2.5-flash";
    const url = `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent?key=${encodeURIComponent(apiKey)}`;
    const res = await fetch(url, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        contents: [{ role: "user", parts }],
        generationConfig: { responseMimeType: "application/json", temperature: 0.3 },
      }),
      signal: ctrl.signal,
    });
    clearTimeout(timer);
    if (!res.ok) return null;
    const json = await res.json();
    const rawText = json?.candidates?.[0]?.content?.parts?.[0]?.text || "";
    const parsed = JSON.parse(rawText);
    const validIds = new Set(operable.map((d) => d.id));
    const validDepts = Array.isArray(parsed.departments)
      ? parsed.departments.filter((d: any) => d && validIds.has(d.department_id))
      : [];
    return {
      reply_markdown: String(parsed.reply_markdown || "").trim(),
      request_title: String(parsed.request_title || userText.slice(0, 85) || "Chỉ đạo Chủ tịch").trim(),
      priority: ["URGENT", "HIGH", "MEDIUM", "LOW"].includes(parsed.priority) ? parsed.priority : "HIGH",
      deadline: /^\d{4}-\d{2}-\d{2}$/.test(String(parsed.deadline || "")) ? String(parsed.deadline) : defaultDeadlineStr(2),
      departments: validDepts,
      brain_used: `google/${model} (Multimodal LIVE)`,
    };
  } catch {
    return null;
  }
}

async function tryCodexCliCeoPlan(
  userText: string,
  attachments: CeoChatAttachment[],
  departments: Array<{ id: string; code: string; name: string }>,
  mode: "DISPATCH" | "CHAT_ONLY"
): Promise<CeoDecomposedPlan | null> {
  if (mode === "DISPATCH" && attachments.length === 0 && userText.length < 15) return null;
  const operable = departments.filter((d) => d.id !== "orch-vp-chu-tich" && d.id !== "orch-ceo");
  const deptCatalog = operable.map((d) => `- ${d.id}: ${d.name}`).join("\n");
  const prompt =
    mode === "CHAT_ONLY"
      ? `Bạn là Tổng Giám Đốc (CEO AI) đang trả lời trực tiếp Chủ tịch bằng tiếng Việt ngắn gọn, rõ ràng, thực chiến (<= 160 từ). Câu hỏi của Chủ tịch: "${userText}". Trả về DUY NHẤT JSON: {"reply_markdown":"...","request_title":"...","priority":"HIGH","deadline":"${defaultDeadlineStr(2)}","departments":[]}`
      : `Bạn là Tổng Giám Đốc (CEO AI) nhận chỉ đạo của Chủ tịch: "${userText}". Tệp đính kèm: ${attachments.map((a) => a.filename).join(", ") || "Không có"}. Hãy phân rã xuống 1-3 phòng ban phù hợp nhất từ:\n${deptCatalog}\nTrả về DUY NHẤT JSON thuần:\n{"reply_markdown":"Phản hồi điều hành ngắn gọn cho Chủ tịch","request_title":"Tiêu đề ngắn","priority":"HIGH","deadline":"${defaultDeadlineStr(2)}","departments":[{"department_id":"...","title":"...","instructions":"..."}]}`;

  try {
    const outFile = path.join(getChatUploadsDir(), `.codex_ceo_${Date.now()}.txt`);
    const isWin = process.platform === "win32";
    const cmd = isWin ? "cmd.exe" : "codex";
    const args = isWin
      ? ["/c", "codex", "exec", "--skip-git-repo-check", "-o", outFile, prompt]
      : ["exec", "--skip-git-repo-check", "-o", outFile, prompt];

    await execFileAsync(cmd, args, {
      cwd: getGroupRoot(),
      timeout: 22000,
      maxBuffer: 1024 * 1024,
    });
    if (!fs.existsSync(outFile)) return null;
    const raw = fs.readFileSync(outFile, "utf-8").trim();
    try { fs.unlinkSync(outFile); } catch {}
    const jsonMatch = raw.match(/\{[\s\S]*\}/);
    if (!jsonMatch) return null;
    const parsed = JSON.parse(jsonMatch[0]);
    const validIds = new Set(operable.map((d) => d.id));
    const validDepts = Array.isArray(parsed.departments)
      ? parsed.departments.filter((d: any) => d && validIds.has(d.department_id))
      : [];
    if (!parsed.reply_markdown) return null;
    return {
      reply_markdown: String(parsed.reply_markdown).trim(),
      request_title: String(parsed.request_title || userText.slice(0, 85) || "Chỉ đạo Chủ tịch").trim(),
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

  const mode = input.mode || "DISPATCH";
  const cfg = getCompanyConfig();
  const departments: Array<{ id: string; code: string; name: string }> = cfg.departments_registry || [];
  const store = getCeoChatHistory();

  const chMsg: CeoChatMessage = {
    id: `MSG-CH-${Date.now().toString(36).toUpperCase()}`,
    role: "chairman",
    content: text || `(Đính kèm ${attachments.length} tệp/ảnh để CEO xử lý)`,
    created_at: nowStr(),
    attachments,
    mode,
  };
  store.messages.push(chMsg);

  // 1. Ask CEO Brain (Gemini Multimodal LIVE -> Codex CLI LIVE -> Instant Smart Domain Router)
  let plan: CeoDecomposedPlan | null = null;
  if (input.use_live_llm !== false) {
    plan = await tryGeminiMultimodalCeoPlan(text, attachments, departments, mode);
    if (!plan && mode === "CHAT_ONLY") {
      plan = await tryCodexCliCeoPlan(text, attachments, departments, mode);
    }
  }
  const fallbackPlan = heuristicDecomposePlan(text, attachments, departments);
  if (!plan) {
    plan = fallbackPlan;
  } else if (mode === "DISPATCH" && plan.departments.length === 0) {
    plan.departments = fallbackPlan.departments;
  }

  // 2. If DISPATCH mode -> CEO creates official Chairman Request, breaks down per department & launches real Agents!
  let dispatchResult: CeoChatMessage["dispatch_result"] = null;
  if (mode === "DISPATCH" && plan.departments.length > 0) {
    const attachContext =
      attachments.length > 0
        ? `\n\nTệp/Ảnh Chủ tịch đính kèm từ Bàn Chủ Tịch:\n${attachments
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

    // Enrich each department's CEO assignment with the CEO's specific decomposed instructions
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

    // Auto-start real background Agent execution unless explicitly disabled (e.g. automated tests)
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

    await appendActivityLog({
      agent_id: "CEO-AG-001",
      employee_code: "NV-AI-007",
      display_name: "Tổng Giám Đốc (CEO AI)",
      department_id: "orch-ceo",
      department_name: "TỔNG GIÁM ĐỐC (CEO)",
      previous_status: "WORKING",
      new_status: "WORKING",
      action_note: `[Chat Bàn Chủ Tịch ➔ ${created.request.request_id}] CEO đã phân rã chỉ đạo xuống ${deptItems.length} phòng ban & kích chạy ${startedCount} Agent.`,
      actor: "Chủ tịch Tony Phạm ➔ CEO AI",
    });
  }

  const ceoMsg: CeoChatMessage = {
    id: `MSG-CEO-${Date.now().toString(36).toUpperCase()}`,
    role: "ceo",
    content: plan.reply_markdown,
    created_at: nowStr(),
    attachments: [],
    mode,
    ceo_brain_used: plan.brain_used,
    dispatch_result: dispatchResult,
  };
  store.messages.push(ceoMsg);
  saveCeoChatHistory(store);

  return {
    chairman_message: chMsg,
    ceo_message: ceoMsg,
    store,
  };
}

export function getCeoChatSummaryMeta() {
  const board = getCeoWorkBoard();
  const cfg = getCompanyConfig();
  const agents = getAllAgentsMaster();
  const ceoLead = agents.find((a) => a.department_id === "orch-ceo");
  return {
    ceo_name: ceoLead ? `${ceoLead.display_name} (${ceoLead.employee_code})` : "Tổng Giám Đốc (CEO AI)",
    total_departments: (cfg.departments_registry || []).length,
    total_chairman_requests: board.chairman_requests.length,
    total_ceo_assignments: board.ceo_assignments.length,
    has_gemini_multimodal_key: Boolean((process.env.GEMINI_API_KEY || process.env.GOOGLE_API_KEY || "").trim()),
  };
}
