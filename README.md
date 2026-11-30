# TẬP ĐOÀN CÔNG TY MẪU 1 NGƯỜI — `NEXTAI` (NextAI Group OS v5.0)

> **Chủ tịch Tập đoàn:** Tony Phạm (01 người duy nhất điều hành toàn Tập đoàn)
> **Mô hình:** Đa-Orchestrator (Mỗi Khối/Phòng = 1 Orchestrator độc lập · **Không giới hạn số lượng AI Agents**)
> **Vai trò:** Vận hành thực tế hệ sinh thái **NextAI** & làm **Công ty Mẫu Chuẩn** để nhân bản cài đặt cho nhiều công ty 1 người khác theo từng ngành nghề.

---

## 1. Bắt Đầu Trong 10 Giây (Nút Bấm 1-Click Tại Thư Mục Gốc)

| Tệp khởi chạy | Chức năng |
| :--- | :--- |
| [MO_WEB_PORTAL_CHU_TICH.bat](MO_WEB_PORTAL_CHU_TICH.bat) | Khởi chạy **Web Portal Điều Hành Chủ Tịch** (Live API cục bộ trên cổng trống `8088..10000`) và tự mở trình duyệt. |
| [CHAY_TOAN_TAP_DOAN.bat](CHAY_TOAN_TAP_DOAN.bat) | Chạy đồng bộ cả 9 Orchestrator, Phòng Marketing 34+ Agents, Kiểm toán độc lập Ban Giám sát và xuất Báo cáo Chủ tịch. |
| [KHOI_DONG_ORCHESTRATORS.bat](KHOI_DONG_ORCHESTRATORS.bat) | Đăng ký Tập đoàn NextAI vào **Agent Orchestrator (`ao`)** và **Paseo (`paseo`)** trên máy. |

---

## 2. Cấu Trúc Tập Đoàn (Không Dẫm Chân Nhau)

```text
F:\1\1COMPANY\
├── 00-HE-THONG-THONG-TIN-CHUNG/       # Bộ não chung & Kho tri thức chưng cất
│   ├── 01-DINH-HUONG-TAM-NHIN/        # VISION_MISSION_PRODUCTS.md + company.config.json
│   ├── 02-CHUNG-CAT-LOI/              # Kho chưng cất Lỗi (ERR-001..008+) kế thừa sang công ty mới
│   ├── 03-CHUNG-CAT-QUY-TRINH/        # Kho chưng cất Quy trình hiệu quả (PB-001..006+) làm mẫu
│   ├── 04-MAU-NHAN-BAN-CONG-TY/       # company_blueprint_generator.py + 4 industry presets
│   └── 05-LIEN-THONG-LIEN-PHONG/      # 7 Hợp đồng liên phòng (CT-01..07) + handoffs/*.json
├── 00-TAI-NGUYEN-TAP-DOAN/            # Tài nguyên, Công cụ, Yêu cầu & KPI gốc cấp Tập đoàn
│   ├── TAI-NGUYEN/                    # group_resources.json (phân phát xuống từng phòng)
│   ├── TOOLS/                         # corporate_engine.py, web_portal_server.py, dispatch_adapters.py...
│   ├── YEU-CAU/                       # CORPORATE_GOALS.md
│   └── KPI/                           # group_kpi_master.json
├── 00-BAO-CAO-CHU-TICH/               # Báo cáo riêng Chủ tịch, Escalations, Nhật ký can thiệp & Web Portal
├── VĂN PHÒNG CHỦ TỊCH/                # [orch-vp-chu-tich] Trợ lý Chủ tịch & Tri thức Tập đoàn
├── BAN GIÁM SÁT & KIỂM SOÁT NỘI BỘ/   # [orch-ban-giam-sat] Kiểm toán độc lập 100%, báo thẳng Chủ tịch
└── TỔNG GIÁM ĐỐC (CEO)/               # [orch-ceo] Điều hành 6 Khối/Phòng trực thuộc:
    ├── PHÒNG MARKETING/               # [orch-marketing] Hệ 34+ AI Agents Content Factory & 4 kênh MXH
    ├── PHÒNG KINH DOANH/              # [orch-kinh-doanh] B2B/B2C Sales, Đối tác & Chốt đơn
    ├── PHÒNG TÀI CHÍNH - KẾ TOÁN/     # [orch-tai-chinh] Ngân sách, Dòng tiền, Đối soát 3 nguồn thu
    ├── KHỐI SẢN PHẨM & CÔNG NGHỆ/     # [orch-san-pham-cong-nghe] R&D, App Kotlin, Backend TS, Web Game, AI
    ├── KHỐI VẬN HÀNH & HỖ TRỢ/        # [orch-van-hanh-ho-tro] Triển khai/SOP, Phòng Nhân sự-Hành chính, CSKH, Pháp chế
    └── BAN ĐẦU TƯ & PHÁT TRIỂN DỰ ÁN/ # [orch-dau-tu-du-an] Sáng kiến 10x (Phoebe), ROI & Nhân bản công ty con
```

### Khuôn mẫu chuẩn 8 ngăn của MỖI Orchestrator Phòng ban
Mọi Khối/Phòng ban đều có cấu trúc đồng nhất:
`AGENTS.md` · `department.manifest.json` · `TAI-NGUYEN/` · `TOOLS/` · `YEU-CAU/` · `KPI/` · `SAN-PHAM/` · `BAO-CAO/` · `PHAN-BIEN/` · `LAM-LAI/`.

---

## 3. Tính Năng Web Portal Điều Hành Chủ Tịch

1. **Báo Cáo Riêng Của Chủ Tịch:** Tổng hợp KPI Tập đoàn, sức khỏe toàn bộ Orchestrators, hàng đợi **Escalation bấm APPROVE/REJECT ngay**, báo cáo kiểm toán độc lập từ **Ban Giám sát**, tình trạng thực tế của công cụ & adapter (`Web Local / ao / paseo / FFmpeg / yt-dlp / ADB`).
2. **Xem Xuyên Suốt Từ Trên Xuống Dưới:** Sơ đồ Tập đoàn → Khối → Phòng ban → **từng AI Agent cụ thể** (tìm kiếm, lọc, xem nhiệm vụ/model, bật/tắt `ACTIVE`/`PAUSED`, và nút **`+ Thêm AI Agent` không giới hạn số lượng**).
3. **Can Thiệp Tức Thời Đa Kênh:** Chủ tịch gửi `DIRECTIVE`, `RUN_DO_SMART_THINGS`, `PAUSE`, `RESUME`, `AUDIT_NOW`, `ADJUST_KPI`, `ALLOCATE_RESOURCE` xuống bất kỳ phòng hay AI Agent nào qua **Web Portal Local**, **Agent Orchestrator (`ao`)**, **Paseo (`paseo`)** hoặc **Custom CLI / Webhook**.
4. **Hệ Thống Thông Tin Chung & Chưng Cất:** Xem Tầm nhìn/Sản phẩm và thêm trực tiếp **Lỗi chưng cất mới (`ERR-*`)** hoặc **Quy trình mẫu mới (`PB-*`)** ngay trên Web.
5. **Nhân Bản Công Ty Mẫu (Blueprint Factory):** Chọn tên công ty mới, Chủ tịch và mẫu ngành nghề (`tech_media_ai`, `game_app_studio`, `ecommerce_dtc`, `b2b_ai_agency`) để sinh ngay 1 công ty 1 người hoàn chỉnh kế thừa toàn bộ tri thức đã chưng cất.

---

## 4. Tích Hợp Paseo & Agent Orchestrator (`ao`)

* **Paseo (`paseo.json` sẵn tại thư mục gốc):**
  ```powershell
  paseo script ls
  paseo script start portal
  paseo script start sync-all
  paseo script start marketing-run
  ```
* **Agent Orchestrator (`ao`):** Chạy `KHOI_DONG_ORCHESTRATORS.bat` để đăng ký project `nextai-group-corp`, sau đó điều phối bằng `ao spawn` / `ao send` / `ao report`.
* **Nhân bản công ty mới từ CLI:**
  ```powershell
  python "00-HE-THONG-THONG-TIN-CHUNG/04-MAU-NHAN-BAN-CONG-TY/company_blueprint_generator.py" --name "TenCongTyMoi" --chairman "Tony Phạm" --preset game_app_studio --output "F:\COMPANIES\CONG_TY_MOI"
  ```
