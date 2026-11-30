# TẬP ĐOÀN CÔNG TY MẪU 1 NGƯỜI — `NEXTAI` (NextAI Group OS v5.1)

> **Chủ tịch Tập đoàn:** Tony Phạm (01 người duy nhất điều hành toàn Tập đoàn)
> **Mô hình:** **10 Orchestrators độc lập** (gồm **Phòng Nhân sự** riêng quản trị tên, chức vụ, trạng thái Action & bàn 3D của toàn bộ AI Agents — **không giới hạn số lượng**)
> **Nền tảng Web Portal:** **Node.js + Next.js 15 + TypeScript + MySQL 8.x + Three.js 3D Virtual Office** — sẵn sàng chạy **Cloudflare Tunnel** trỏ domain thật!

---

## 1. Khởi Chạy Nhanh 1-Click Tại Thư Mục Gốc

| Tệp khởi chạy | Chức năng |
| :--- | :--- |
| [MO_WEB_PORTAL_CHU_TICH.bat](MO_WEB_PORTAL_CHU_TICH.bat) | Đồng bộ dữ liệu + khởi chạy **Web Portal Next.js Production (`http://127.0.0.1:3000`)** và tự mở trình duyệt. |
| [BAT_MYSQL_DOCKER.bat](BAT_MYSQL_DOCKER.bat) | Bật **MySQL 8.4 + Adminer (`:8089`)** bằng Docker và tự chạy `npm run db:init` tạo đủ 12 bảng Database `nextai_corp`. |
| [BAT_CLOUDFLARE_TUNNEL.bat](BAT_CLOUDFLARE_TUNNEL.bat) | Mở **Cloudflare Tunnel** trỏ HTTPS từ Cloudflare xuống Web Portal `:3000` (xem thêm [HUONG_DAN_CLOUDFLARE_TUNNEL.md](00-BAO-CAO-CHU-TICH/web-portal/cloudflare/HUONG_DAN_CLOUDFLARE_TUNNEL.md)). |
| [CHAY_TOAN_TAP_DOAN.bat](CHAY_TOAN_TAP_DOAN.bat) | Chạy đồng bộ cả 10 Orchestrators, Phòng Marketing 34+ Agents, Kiểm toán Ban Giám sát & Sổ bộ Phòng Nhân sự. |
| [KHOI_DONG_ORCHESTRATORS.bat](KHOI_DONG_ORCHESTRATORS.bat) | Đăng ký Tập đoàn NextAI vào **Agent Orchestrator (`ao`)** và **Paseo (`paseo`)**. |

---

## 2. Cơ Cấu 10 Orchestrators Độc Lập (Không Dẫm Chân Nhau)

1. `orch-vp-chu-tich` — `VĂN PHÒNG CHỦ TỊCH` (Trợ lý Chủ tịch, Escalation, Kho tri thức chung)
2. `orch-ban-giam-sat` — `BAN GIÁM SÁT & KIỂM SOÁT NỘI BỘ` (Kiểm toán độc lập 100%, báo thẳng Chủ tịch)
3. `orch-ceo` — `TỔNG GIÁM ĐỐC (CEO)` (Điều hành chung 7 Khối/Phòng trực thuộc)
4. `orch-marketing` — `PHÒNG MARKETING` (Hệ 34+ AI Agents Content Factory & 4 kênh MXH)
5. `orch-kinh-doanh` — `PHÒNG KINH DOANH` (B2B/B2C Sales, Đối tác & Chốt đơn)
6. `orch-tai-chinh` — `PHÒNG TÀI CHÍNH - KẾ TOÁN` (Ngân sách, Dòng tiền, Đối soát 3 nguồn thu)
7. **`orch-nhan-su` — `PHÒNG NHÂN SỰ`** (**Kiểm soát nhân sự toàn Tập đoàn, cấp mã NV `NV-AI-*`, đặt tên nhân sự Agent, bổ nhiệm chức vụ/cấp bậc, điều chuyển phòng, giám sát mục Action Làm việc/Nghỉ & bố trí Văn phòng 3D ảo**)
8. `orch-san-pham-cong-nghe` — `KHỐI SẢN PHẨM & CÔNG NGHỆ` (R&D, App Kotlin Compose, Backend TS/Node, Web Game HTML5, AI nội bộ)
9. `orch-van-hanh-ho-tro` — `KHỐI VẬN HÀNH & HỖ TRỢ` (Triển khai/SOP, CSKH, Pháp chế & SHTT)
10. `orch-dau-tu-du-an` — `BAN ĐẦU TƯ & PHÁT TRIỂN DỰ ÁN` (Sáng kiến 10x Phoebe, ROI & Nhân bản công ty mẫu)

---

## 3. Web Portal Next.js + MySQL + Action + Văn Phòng 3D Ảo (`00-BAO-CAO-CHU-TICH/web-portal/`)

* **Database MySQL 12 bảng:** [schema.sql](00-BAO-CAO-CHU-TICH/web-portal/database/schema.sql) (`companies`, `departments`, `agents`, `agent_activity_logs`, `kpis`, `department_reports`, `chairman_reports`, `escalations`, `interventions`, `department_contracts`, `handoffs`, `distilled_errors`, `proven_playbooks`).
* **9 Không gian điều hành cho Chủ tịch:**
  1. **👑 Báo Cáo Chủ Tịch** — KPI Tập đoàn, Escalations, Kiểm toán Ban Giám sát, tình trạng MySQL & nút đẩy dữ liệu vào DB.
  2. **⚡ Action (Làm Việc / Nghỉ)** — Nhìn ngay nhân sự nào đang **Làm việc (`WORKING`)**, **Chờ việc (`IDLE`)**, **Đang nghỉ (`ON_BREAK`)**, **Ngoại tuyến (`OFFLINE`)**, **Tạm dừng (`PAUSED`)** + nút chuyển trạng thái 1-click & nhật ký `agent_activity_logs`.
  3. **🧊 Văn Phòng 3D Ảo (`Three.js`)** — Không gian 3D tương tác hiển thị 10 khu phòng ban và toàn bộ nhân sự AI ngồi tại bàn với đèn trạng thái sống động; bấm vào từng nhân sự để xem hồ sơ & thao tác ngay.
  4. **👥 Phòng Nhân Sự** — Tuyển mới nhân sự AI không giới hạn, đặt tên, bổ nhiệm chức vụ, đổi cấp bậc và điều chuyển phòng ban.
  5. **🏢 10 Phòng / Khối** — Drill-down từ Tập đoàn → Phòng ban → từng AI Agent, KPI, Tài nguyên, Tools, Sản phẩm.
  6. **🎯 Can Thiệp Đa Kênh** — Bắn lệnh trực tiếp qua Web Local + MySQL, `ao`, `paseo` hoặc Custom CLI.
  7. **🔗 Liên Thông Liên Phòng** — 8 Hợp đồng (`CT-01`..`CT-08`) & phiếu bàn giao thực tế.
  8. **🧠 Hệ Thống Thông Tin Chung & Chưng Cất** — Tầm nhìn, Kho Lỗi (`ERR-*`), Kho Quy Trình Mẫu (`PB-*`).
  9. **🏭 Nhân Bản Công Ty Mẫu** — Sinh công ty 1 người mới từ chuẩn NextAI kèm toàn bộ tri thức đã chưng cất.
