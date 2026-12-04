export type PortalTabKey =
  | "overview"
  | "chairman_reports"
  | "customers"
  | "studio"
  | "accounting"
  | "work"
  | "deliverables"
  | "businessdata"
  | "resources"
  | "autonomy"
  | "keys"
  | "action"
  | "office3d"
  | "hr"
  | "office_org"
  | "departments"
  | "knowledge"
  | "settings";

export type CustomerSubViewKey =
  | "overview"
  | "pancake"
  | "viettel_post"
  | "zalo_messenger"
  | "shopee_tiktok"
  | "sync_channels";

export const CUSTOMER_SUBMENU_ROUTES: Array<{
  key: CustomerSubViewKey;
  slug: string;
  href: string;
  label: string;
}> = [
  { key: "overview", slug: "tong-hop", href: "/data-khach-hang", label: "Tổng hợp Đa kênh" },
  { key: "pancake", slug: "pancake", href: "/data-khach-hang/pancake", label: "Pancake POS" },
  { key: "viettel_post", slug: "viettel-post", href: "/data-khach-hang/viettel-post", label: "Viettel Post" },
  { key: "zalo_messenger", slug: "zalo-messenger", href: "/data-khach-hang/zalo-messenger", label: "Zalo & Messenger" },
  { key: "shopee_tiktok", slug: "shopee-tiktok", href: "/data-khach-hang/shopee-tiktok", label: "Shopee & TikTok" },
  { key: "sync_channels", slug: "dong-bo-kenh", href: "/data-khach-hang/dong-bo-kenh", label: "Cấu hình & Đồng bộ" },
];

export interface PortalRouteMeta {
  tab: PortalTabKey;
  slug: string;
  href: string;
  navLabel: string;
  pageTitle: string;
  seoTitle: string;
  seoDescription: string;
}

export interface ParsedPortalRoute {
  valid: boolean;
  tab: PortalTabKey;
  segments: string[];
  canonicalHref: string;
  chairmanReportCategory?: string;
  chairmanReportDocSlug?: string;
  workSubView?: "ceo" | "dept";
  workDeptSlug?: string;
  workDeptView?: "tasks" | "reports";
  workChairmanReqSlug?: string;
  workCeoAsgSlug?: string;
  workTaskSlug?: string;
  workAgentSlug?: string;
  deptSubtab?: "detail" | "intervene" | "handoffs";
  deptSlug?: string;
  deptView?: "overview" | "reports";
  customerSubView?: CustomerSubViewKey;
}

export const PORTAL_ROUTES: PortalRouteMeta[] = [
  {
    tab: "overview",
    slug: "ban-chu-tich",
    href: "/ban-chu-tich",
    navLabel: "Bàn Chủ Tịch",
    pageTitle: "Bàn Chủ Tịch — Điều hành Tập đoàn",
    seoTitle: "Bàn Chủ Tịch — NextAI 1-Person Company OS",
    seoDescription:
      "Bàn điều hành cấp Chủ tịch Tập đoàn NextAI: xem nhanh báo cáo gửi lên, KPI toàn tập đoàn, kiểm toán độc lập Ban Giám sát và phê duyệt Escalation.",
  },
  {
    tab: "chairman_reports",
    slug: "ban-chu-tich/bao-cao",
    href: "/ban-chu-tich/bao-cao",
    navLabel: "Báo cáo trình Chủ tịch",
    pageTitle: "Báo cáo Trình Chủ Tịch — Kinh doanh · Doanh thu · Chi phí · Hồ sơ duyệt",
    seoTitle: "Báo Cáo Trình Chủ Tịch (Doanh Thu · Chi Phí · Hồ Sơ 10 Phòng) — NextAI",
    seoDescription:
      "Trung tâm Báo cáo trình Chủ tịch: doanh thu hàng ngày, chi phí hàng ngày, báo cáo kinh doanh và toàn bộ hồ sơ các phòng ban gửi lên chờ xem & phê duyệt.",
  },
  {
    tab: "customers",
    slug: "data-khach-hang",
    href: "/data-khach-hang",
    navLabel: "Data Khách Hàng",
    pageTitle: "Data Khách Hàng Đa Kênh (CRM MySQL)",
    seoTitle: "Data Khách Hàng Đa Kênh — Viettel Post · Pancake · Zalo · Shopee · TikTok",
    seoDescription:
      "Trung tâm dữ liệu khách hàng 360° dùng chung MySQL customer_crm (D:\\SetupC\\WWW\\crm), đồng bộ từ Pancake POS, Viettel Post, Zalo OA, Facebook Messenger, Shopee và TikTok Shop.",
  },
  {
    tab: "studio",
    slug: "studio",
    href: "/studio",
    navLabel: "Studio AI",
    pageTitle: "Studio Thời Trang AI — Tách Trang Phục & Chụp Ảnh Thử Đồ Ảo",
    seoTitle: "Studio Thời Trang AI (Tách Trang Phục · Chụp Ảnh Thử Đồ · Agent CLI) — NextAI",
    seoDescription:
      "Studio thời trang AI chạy trực tiếp qua Agent CLI (không dùng API Key): tách trang phục nền trắng chuẩn studio, ghép thử đồ khóa mặt 100%, đổi vải/màu và 139 bối cảnh.",
  },
  {
    tab: "accounting",
    slug: "ke-toan-luong-bao-hiem",
    href: "/ke-toan-luong-bao-hiem",
    navLabel: "Kế toán · Lương · BH",
    pageTitle: "Kế toán Tiền lương · Thưởng · Bảo hiểm (Nhân sự thật)",
    seoTitle: "Kế Toán Tiền Lương, Thưởng & BHXH/BHYT/BHTN (Đóng gói · Kho vận · Ra rập · May mẫu) — NextAI",
    seoDescription:
      "Quản trị kế toán tiền lương, thưởng KPI, bảo hiểm xã hội (BHXH · BHYT · BHTN), thuế TNCN cho khối Nhân sự thật (Đóng gói & Kho vận · Ra rập & May mẫu), đồng bộ P&L và xuất Excel.",
  },
  {
    tab: "work",
    slug: "giao-viec-tien-do",
    href: "/giao-viec-tien-do",
    navLabel: "Giao việc & Tiến độ",
    pageTitle: "Giao việc & Tiến độ 3 Tầng (Cha · Con · Lá)",
    seoTitle: "Giao Việc & Tiến Độ 3 Tầng (Slug Cha · Con · Lá) — NextAI",
    seoDescription:
      "Điều phối giao việc 3 tầng từ Chủ tịch tới Phòng CEO, từng phòng ban, từng AI Agent và báo cáo nhân viên phòng theo URL SEO Cha → Con → Lá.",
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
      "Kết nối tập trung BUSINESS DATA: import dữ liệu đầu vào hiện có (IN) để 10 phòng ban phân tích và quản lý báo cáo sức khỏe doanh nghiệp, sản phẩm và thành phẩm đầu ra (OUT).",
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
    tab: "office_org",
    slug: "quan-ly-khoi-van-phong",
    href: "/quan-ly-khoi-van-phong",
    navLabel: "Quản lý Khối VP",
    pageTitle: "Quản lý Khối Văn phòng — Phòng ban · Giám đốc · Nhân sự AI",
    seoTitle: "Quản Lý Khối Văn Phòng (Thêm · Sửa · Xóa Phòng Ban & Đồng Bộ Tự Động) — NextAI",
    seoDescription:
      "Thêm, sửa, xóa phòng ban cùng Giám đốc phòng (quyền hạn, nhiệm vụ, kỹ năng) và Nhân viên phòng (chức năng, nhiệm vụ, kỹ năng), tự động đồng bộ DB, cây thư mục và khai báo CEO.",
  },
  {
    tab: "departments",
    slug: "phong-ban-can-thiep",
    href: "/phong-ban-can-thiep",
    navLabel: "Phòng ban & Can thiệp",
    pageTitle: "Phòng ban, Báo cáo Phòng & Can thiệp",
    seoTitle: "10 Orchestrators Phòng Ban, Báo Cáo Nhân Viên & Can Thiệp — NextAI",
    seoDescription:
      "Quản trị 10 Orchestrators độc lập, xem báo cáo nhân viên từng phòng gửi lên và gửi lệnh can thiệp trực tiếp từ Chủ tịch tới từng phòng.",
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
  {
    tab: "settings",
    slug: "cai-dat-he-thong",
    href: "/cai-dat-he-thong",
    navLabel: "Cài đặt hệ thống",
    pageTitle: "Cài đặt Hệ thống — Host · Daemon · Providers · Chat",
    seoTitle: "Cài Đặt Hệ Thống & Nhà Cung Cấp AI (Gemini 4 Neon · Daemon · Vault) — NextAI",
    seoDescription:
      "Cài đặt toàn diện chuẩn Paseo: ngôn ngữ, giao diện, phím tắt Chat, kiểm tra Paseo Daemon, bật/tắt nhà cung cấp AI (Gemini 4 Neon, GPT-5.4, Claude 4.6) và Kho Tài khoản AI.",
  },
];

export const ROUTE_BY_TAB: Record<PortalTabKey, PortalRouteMeta> = Object.fromEntries(
  PORTAL_ROUTES.map((r) => [r.tab, r])
) as Record<PortalTabKey, PortalRouteMeta>;

export const ROUTE_BY_SLUG: Record<string, PortalRouteMeta> = {
  ...Object.fromEntries(PORTAL_ROUTES.map((r) => [r.slug, r])),
  "tong-quan-tap-doan": ROUTE_BY_TAB.overview,
};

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

export function buildDeptSeoSlug(deptNameOrId: string): string {
  return slugifyVietnamese(deptNameOrId) || "phong-ban";
}

export function buildEntityLeafSlug(id: string, title: string): string {
  const idPart = slugifyVietnamese(id);
  const titlePart = slugifyVietnamese(title).slice(0, 72);
  return titlePart ? `${idPart}-${titlePart}` : idPart;
}

export function buildWorkCeoPath(): string {
  return "/giao-viec-tien-do/phong-ceo";
}

export function buildWorkChairmanReqPath(requestId: string, title: string): string {
  return `/giao-viec-tien-do/phong-ceo/yeu-cau-chu-tich/${buildEntityLeafSlug(requestId, title)}`;
}

export function buildWorkCeoAsgPath(assignmentId: string, title: string): string {
  return `/giao-viec-tien-do/phong-ceo/phan-cong/${buildEntityLeafSlug(assignmentId, title)}`;
}

export function buildWorkDeptPath(deptName: string, view: "tasks" | "reports" = "tasks"): string {
  const ds = buildDeptSeoSlug(deptName);
  return view === "reports"
    ? `/giao-viec-tien-do/phong-ban/${ds}/bao-cao`
    : `/giao-viec-tien-do/phong-ban/${ds}`;
}

export function buildWorkTaskLeafPath(deptName: string, taskId: string, title: string): string {
  return `/giao-viec-tien-do/phong-ban/${buildDeptSeoSlug(deptName)}/nhiem-vu/${buildEntityLeafSlug(taskId, title)}`;
}

export function buildWorkAgentLeafPath(deptName: string, employeeCode: string, displayName: string): string {
  return `/giao-viec-tien-do/phong-ban/${buildDeptSeoSlug(deptName)}/nhan-su/${buildEntityLeafSlug(employeeCode, displayName)}`;
}

export function parsePortalSlugPath(segmentsInput: string[] | string | null | undefined): ParsedPortalRoute {
  const segments = Array.isArray(segmentsInput)
    ? segmentsInput.map((s) => decodeURIComponent(s).trim()).filter(Boolean)
    : (segmentsInput || "")
        .replace(/^\/+|\/+$/g, "")
        .split("/")
        .map((s) => decodeURIComponent(s).trim())
        .filter(Boolean);

  if (segments.length === 0) {
    return { valid: true, tab: "overview", segments: [], canonicalHref: "/ban-chu-tich" };
  }

  const [s0, s1, s2, s3, s4] = segments;

  if (s0 === "ban-chu-tich" || s0 === "tong-quan-tap-doan") {
    if (s1 === "bao-cao") {
      if (s2 === "xem" && s3) {
        return {
          valid: true,
          tab: "chairman_reports",
          segments,
          canonicalHref: `/ban-chu-tich/bao-cao/xem/${s3}`,
          chairmanReportCategory: "ho-so-trinh-duyet",
          chairmanReportDocSlug: s3,
        };
      }
      return {
        valid: true,
        tab: "chairman_reports",
        segments,
        canonicalHref: s2 ? `/ban-chu-tich/bao-cao/${s2}` : "/ban-chu-tich/bao-cao",
        chairmanReportCategory: s2 || "bao-cao-ads-hang-ngay",
      };
    }
    return { valid: true, tab: "overview", segments, canonicalHref: "/ban-chu-tich" };
  }

  if (s0 === "giao-viec-tien-do") {
    if (!s1 || s1 === "phong-ceo") {
      if (s2 === "yeu-cau-chu-tich" && s3) {
        return {
          valid: true,
          tab: "work",
          segments,
          canonicalHref: `/giao-viec-tien-do/phong-ceo/yeu-cau-chu-tich/${s3}`,
          workSubView: "ceo",
          workChairmanReqSlug: s3,
        };
      }
      if (s2 === "phan-cong" && s3) {
        return {
          valid: true,
          tab: "work",
          segments,
          canonicalHref: `/giao-viec-tien-do/phong-ceo/phan-cong/${s3}`,
          workSubView: "ceo",
          workCeoAsgSlug: s3,
        };
      }
      return {
        valid: true,
        tab: "work",
        segments,
        canonicalHref: s1 ? "/giao-viec-tien-do/phong-ceo" : "/giao-viec-tien-do",
        workSubView: "ceo",
      };
    }

    if (s1 === "phong-ban") {
      if (!s2) {
        return { valid: true, tab: "work", segments, canonicalHref: "/giao-viec-tien-do/phong-ban", workSubView: "dept", workDeptView: "tasks" };
      }
      if (s3 === "bao-cao") {
        return { valid: true, tab: "work", segments, canonicalHref: `/giao-viec-tien-do/phong-ban/${s2}/bao-cao`, workSubView: "dept", workDeptSlug: s2, workDeptView: "reports" };
      }
      if (s3 === "nhiem-vu" && s4) {
        return { valid: true, tab: "work", segments, canonicalHref: `/giao-viec-tien-do/phong-ban/${s2}/nhiem-vu/${s4}`, workSubView: "dept", workDeptSlug: s2, workDeptView: "tasks", workTaskSlug: s4 };
      }
      if (s3 === "nhan-su" && s4) {
        return { valid: true, tab: "work", segments, canonicalHref: `/giao-viec-tien-do/phong-ban/${s2}/nhan-su/${s4}`, workSubView: "dept", workDeptSlug: s2, workDeptView: "tasks", workAgentSlug: s4 };
      }
      return { valid: true, tab: "work", segments, canonicalHref: `/giao-viec-tien-do/phong-ban/${s2}`, workSubView: "dept", workDeptSlug: s2, workDeptView: "tasks" };
    }
    return { valid: true, tab: "work", segments, canonicalHref: "/giao-viec-tien-do", workSubView: "ceo" };
  }

  if (s0 === "phong-ban-can-thiep") {
    if (s1 === "can-thiep") return { valid: true, tab: "departments", segments, canonicalHref: "/phong-ban-can-thiep/can-thiep", deptSubtab: "intervene" };
    if (s1 === "lien-thong") return { valid: true, tab: "departments", segments, canonicalHref: "/phong-ban-can-thiep/lien-thong", deptSubtab: "handoffs" };
    if (s1) {
      return {
        valid: true,
        tab: "departments",
        segments,
        canonicalHref: s2 === "bao-cao" ? `/phong-ban-can-thiep/${s1}/bao-cao` : `/phong-ban-can-thiep/${s1}`,
        deptSubtab: "detail",
        deptSlug: s1,
        deptView: s2 === "bao-cao" ? "reports" : "overview",
      };
    }
    return { valid: true, tab: "departments", segments, canonicalHref: "/phong-ban-can-thiep", deptSubtab: "detail" };
  }

  if (s0 === "data-khach-hang" || slugifyVietnamese(s0) === "data-khach-hang") {
    const subMatch = s1
      ? CUSTOMER_SUBMENU_ROUTES.find((r) => r.slug === s1 || r.slug === slugifyVietnamese(s1))
      : CUSTOMER_SUBMENU_ROUTES[0];
    const sub = subMatch || CUSTOMER_SUBMENU_ROUTES[0];
    return {
      valid: true,
      tab: "customers",
      segments,
      canonicalHref: sub.href,
      customerSubView: sub.key,
    };
  }

  const s0Norm = slugifyVietnamese(s0);
  if (s0Norm === "quan-ly-khoi-van-phong" || s0Norm === "quan-ly-phong-ban") {
    return { valid: true, tab: "office_org", segments, canonicalHref: "/quan-ly-khoi-van-phong" };
  }

  if (s0Norm === "studio" || s0Norm === "studio-thoi-trang" || s0Norm === "studio-ai") {
    return { valid: true, tab: "studio", segments, canonicalHref: "/studio" };
  }

  if (
    s0Norm === "ke-toan-luong-bao-hiem" ||
    s0Norm === "ke-toan" ||
    s0Norm === "bang-luong" ||
    s0Norm === "nhan-su-that" ||
    s0Norm === "luong-thuong-bao-hiem"
  ) {
    return { valid: true, tab: "accounting", segments, canonicalHref: "/ke-toan-luong-bao-hiem" };
  }

  const matched = ROUTE_BY_SLUG[s0] || ROUTE_BY_SLUG[s0Norm];
  if (matched) {
    return { valid: true, tab: matched.tab, segments, canonicalHref: `/${segments.join("/")}` };
  }
  return { valid: false, tab: "overview", segments, canonicalHref: "/ban-chu-tich" };
}

export function getTabFromPathname(pathname: string | null | undefined): PortalTabKey {
  return parsePortalSlugPath(pathname).tab;
}
