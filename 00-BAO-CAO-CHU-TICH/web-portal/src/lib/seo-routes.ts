export type PortalTabKey =
  | "overview"
  | "work"
  | "deliverables"
  | "businessdata"
  | "resources"
  | "autonomy"
  | "keys"
  | "action"
  | "office3d"
  | "hr"
  | "departments"
  | "knowledge";

export interface PortalRouteMeta {
  tab: PortalTabKey;
  slug: string;
  href: string;
  navLabel: string;
  pageTitle: string;
  seoTitle: string;
  seoDescription: string;
}

export const PORTAL_ROUTES: PortalRouteMeta[] = [
  {
    tab: "overview",
    slug: "tong-quan-tap-doan",
    href: "/tong-quan-tap-doan",
    navLabel: "Tổng quan",
    pageTitle: "Tổng quan Tập đoàn",
    seoTitle: "Tổng Quan Tập Đoàn — NextAI 1-Person Company OS",
    seoDescription:
      "Báo cáo điều hành cấp Chủ tịch Tập đoàn NextAI: KPI toàn tập đoàn, kiểm toán độc lập Ban Giám sát, phê duyệt Escalation và trạng thái nhân sự AI.",
  },
  {
    tab: "work",
    slug: "giao-viec-tien-do",
    href: "/giao-viec-tien-do",
    navLabel: "Giao việc & Tiến độ",
    pageTitle: "Giao việc & Tiến độ",
    seoTitle: "Giao Việc & Tiến Độ 3 Tầng (Chủ Tịch ➔ CEO ➔ Phòng Ban) — NextAI",
    seoDescription:
      "Điều phối giao việc 3 tầng từ Chủ tịch tới Phòng CEO và từng AI Agent (việc 1 lần, việc lặp lại hằng ngày) kèm cảnh báo sự cố trực tiếp lên Giám đốc phòng.",
  },
  {
    tab: "deliverables",
    slug: "bao-cao-ket-qua-hoan-thanh",
    href: "/bao-cao-ket-qua-hoan-thanh",
    navLabel: "Kết quả hoàn thành",
    pageTitle: "Báo cáo & Kết quả hoàn thành",
    seoTitle: "Báo Cáo Văn Phòng (Docs · Word · Excel) & Kết Quả Hoàn Thành — NextAI",
    seoDescription:
      "Xem báo cáo hoàn thành của 10 phòng ban theo trạng thái Chưa đọc / Đã đọc, đọc dạng văn phòng Docs, tải xuống Word (.docx), Excel (.xlsx), gửi đi và chia sẻ qua URL chuẩn SEO.",
  },
  {
    tab: "businessdata",
    slug: "du-lieu-doanh-nghiep",
    href: "/du-lieu-doanh-nghiep",
    navLabel: "Dữ liệu DN (IN / OUT)",
    pageTitle: "Kho Dữ liệu Doanh nghiệp (BUSINESS DATA)",
    seoTitle: "Dữ Liệu Doanh Nghiệp (BUSINESS DATA · IN / OUT) — NextAI Group OS",
    seoDescription:
      "Kết nối tập trung BUSINESS DATA: import dữ liệu đầu vào hiện có (IN) để 10 phòng ban phân tích và quản lý báo cáo sức khỏe doanh nghiệp, dữ liệu làm sạch, sản phẩm và thành phẩm đầu ra (OUT).",
  },
  {
    tab: "resources",
    slug: "tai-nguyen-yeu-cau",
    href: "/tai-nguyen-yeu-cau",
    navLabel: "Tài nguyên & Yêu cầu",
    pageTitle: "Tài nguyên & Yêu cầu bổ sung",
    seoTitle: "Quản Trị Tài Nguyên Tập Đoàn & Yêu Cầu Bổ Sung — NextAI",
    seoDescription:
      "Theo dõi tài nguyên máy chủ thực tế (RAM, CPU, ổ đĩa), hạn mức token/ngân sách còn lại và phê duyệt phiếu yêu cầu cấp thêm tài nguyên.",
  },
  {
    tab: "autonomy",
    slug: "da-model-mcp-skills",
    href: "/da-model-mcp-skills",
    navLabel: "Đa Model · MCP · Skills",
    pageTitle: "Đa Model · MCP · Skills Tự chủ",
    seoTitle: "Đa Model AI (Claude · Codex · Gemini · Veo 3), MCP & Skills — NextAI",
    seoDescription:
      "Định tuyến đa model linh hoạt theo phòng ban và chức năng, cấu hình chế độ 1-CEO, cắm MCP/API/Token ngoài và cấp quyền tự tìm cài Skills & GitHub.",
  },
  {
    tab: "keys",
    slug: "ai-keys-canh-bao-su-co",
    href: "/ai-keys-canh-bao-su-co",
    navLabel: "AI Keys & Sự cố",
    pageTitle: "AI Keys & Cảnh báo sự cố",
    seoTitle: "Giám Sát AI Keys, Token & Cứu Hộ Đình Trệ — NextAI",
    seoDescription:
      "Theo dõi trạng thái 8 nhà cung cấp AI, cảnh báo tức thời khi hết token hoặc đăng xuất Auth và chuyển nóng sang nhà cung cấp dự phòng.",
  },
  {
    tab: "action",
    slug: "hoat-dong-nhan-su-action",
    href: "/hoat-dong-nhan-su-action",
    navLabel: "Hoạt động (Action)",
    pageTitle: "Hoạt động nhân sự (Action)",
    seoTitle: "Theo Dõi Hoạt Động Nhân Sự AI Trực Tiếp (Action) — NextAI",
    seoDescription:
      "Giám sát và điều chuyển tức thời trạng thái làm việc, nghỉ ca hoặc tạm dừng của toàn bộ đội ngũ nhân sự AI trong Tập đoàn NextAI.",
  },
  {
    tab: "office3d",
    slug: "van-phong-3d",
    href: "/van-phong-3d",
    navLabel: "Văn phòng 3D",
    pageTitle: "Văn phòng 3D",
    seoTitle: "Trụ Sở Văn Phòng 3D Ảo NextAI — Giám Sát Nhân Sự Trực Quan",
    seoDescription:
      "Mô hình văn phòng 3D ánh sáng ban ngày hiển thị trực quan vị trí làm việc, khu nghỉ và nhân sự đang kẹt token của 10 phòng ban.",
  },
  {
    tab: "hr",
    slug: "phong-nhan-su",
    href: "/phong-nhan-su",
    navLabel: "Phòng Nhân sự",
    pageTitle: "Phòng Nhân sự",
    seoTitle: "Phòng Nhân Sự AI & Sổ Bộ Cấp Mã Nhân Viên (CT-08) — NextAI",
    seoDescription:
      "Tiếp nhận phiếu yêu cầu nhân sự từ 10 Orchestrators, cấp mã nhân viên NV-AI, đặt tên, bổ nhiệm chức vụ, gán model AI và điều chuyển phòng ban.",
  },
  {
    tab: "departments",
    slug: "phong-ban-can-thiep",
    href: "/phong-ban-can-thiep",
    navLabel: "Phòng ban & Can thiệp",
    pageTitle: "Phòng ban & Can thiệp",
    seoTitle: "10 Orchestrators Phòng Ban, Liên Thông & Can Thiệp Đa Kênh — NextAI",
    seoDescription:
      "Quản trị 10 Orchestrators độc lập, hợp đồng liên thông CT-01 đến CT-08 và gửi lệnh can thiệp trực tiếp từ Chủ tịch tới từng phòng.",
  },
  {
    tab: "knowledge",
    slug: "luat-cung-tri-thuc-nhan-ban",
    href: "/luat-cung-tri-thuc-nhan-ban",
    navLabel: "Luật & Tri thức",
    pageTitle: "Luật Cứng, Tri Thức & Nhân Bản",
    seoTitle: "Luật Cứng Rule_for_Agents, Chưng Cất Lỗi & Nhân Bản Công Ty — NextAI",
    seoDescription:
      "Quản lý thư mục luật cứng Rule_for_Agents, công cụ kiểm định tên file, sổ hậu kiểm 6 hạng mục, kho lỗi chưng cất và nhân bản mô hình công ty 1 người.",
  },
];

export const ROUTE_BY_TAB: Record<PortalTabKey, PortalRouteMeta> = Object.fromEntries(
  PORTAL_ROUTES.map((r) => [r.tab, r])
) as Record<PortalTabKey, PortalRouteMeta>;

export const ROUTE_BY_SLUG: Record<string, PortalRouteMeta> = Object.fromEntries(
  PORTAL_ROUTES.map((r) => [r.slug, r])
);

export function getTabFromPathname(pathname: string | null | undefined): PortalTabKey {
  if (!pathname || pathname === "/") return "overview";
  const seg = pathname.replace(/^\/+|\/+$/g, "").split("/")[0] || "";
  return ROUTE_BY_SLUG[seg]?.tab || "overview";
}

export function slugifyVietnamese(input: string): string {
  return (input || "")
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/đ/g, "d")
    .replace(/Đ/g, "D")
    .replace(/([a-z0-9])([A-Z])/g, "$1-$2")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .replace(/-{2,}/g, "-");
}

export function buildReportSeoSlug(deptCode: string, folderKind: string, filename: string): string {
  const baseNoExt = filename.replace(/\.[^.]+$/, "");
  const raw = `${deptCode}-${folderKind}-${baseNoExt}`;
  return slugifyVietnamese(raw).slice(0, 110) || "bao-cao-nextai";
}
