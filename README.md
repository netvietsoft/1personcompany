# NextAI — 1-Person Autonomous Corporation OS (`v5.8`)

**Hệ điều hành Tập đoàn Công ty Mẫu 1 Người (`1personcompany`)** — Nơi **01 Chủ tịch duy nhất** điều hành toàn bộ tập đoàn gồm **10 Orchestrator phòng ban độc lập**, không giới hạn số lượng AI Agents, phối hợp đa-model linh hoạt (`Claude` · `Codex/GPT` · `Gemini/Imagen` · `Veo 3` · `DeepSeek` · `Grok` · `Local`), kiểm soát bằng **luật cứng `Rule_for_Agents/`**, **Web Portal phong cách Apple (Next.js + MySQL + Văn phòng 3D ảo)** và **Cloudflare Tunnel**.

---

## Cài đặt nhanh từ GitHub chỉ bằng `npm`

> **Yêu cầu tối thiểu:** [Node.js >= 20](https://nodejs.org/) (đi kèm `npm >= 10`) và `git`. *(Tùy chọn: Python 3 cho script kiểm toán/đồng bộ & Docker cho MySQL 8.4).*

### Cách 1: Clone repo và cài tự động bằng `npm` *(Khuyến nghị — dễ tùy biến & nhân bản công ty)*

```bash
git clone https://github.com/netvietsoft/1personcompany.git
cd 1personcompany
npm install
npm start
```

- Lệnh `npm install` ở thư mục gốc sẽ **tự động chạy `postinstall`** (`scripts/setup.mjs`):
  1. Tạo file cấu hình `00-BAO-CAO-CHU-TICH/web-portal/.env.local` từ `.env.example` (nếu chưa có).
  2. Cài toàn bộ thư viện của Web Portal (`Next.js`, `React`, `MySQL2`, `Three.js`, `Lucide`).
  3. Build sẵn bản production `.next`.
  4. Kiểm toán tuân thủ `Rule_for_Agents/` (nếu máy có Python).
- Lệnh `npm start` khởi động Web Portal Chủ tịch tại **`http://127.0.0.1:3000`**.

### Cách 2: Cài trực tiếp từ GitHub bằng đúng 1 lệnh `npm` *(không cần tự `git clone`)*

```bash
npm install -g github:netvietsoft/1personcompany
1personcompany start
```

Hoặc dùng alias `nextai`:

```bash
nextai start
nextai audit
```

---

## Danh sách lệnh `npm` ở thư mục gốc

| Lệnh | Chức năng |
| --- | --- |
| `npm install` | Cài đặt toàn bộ hệ thống & build Web Portal tự động |
| `npm start` | Khởi động Web Portal Chủ tịch tại `http://127.0.0.1:3000` |
| `npm run setup` | Cài lại thư viện và ép build mới hoàn toàn Web Portal (`--force`) |
| `npm run dev` | Chạy Web Portal ở chế độ lập trình (hot-reload) |
| `npm run build` | Build lại bản production Next.js của Web Portal |
| `npm run audit:rules` | Chạy kiểm toán tuân thủ luật cứng `Rule_for_Agents/` (Python) |
| `npm run sync` | Đồng bộ 10 Orchestrators, KPI, sổ bộ Nhân sự & báo cáo (Python) |
| `npm run db:up` | Khởi chạy MySQL 8.4 + Adminer qua Docker Compose |
| `npm run db:init` | Khởi tạo schema database MySQL cho Web Portal |
| `npm run db:sync` | Đồng bộ dữ liệu Tập đoàn lên MySQL |
| `npm run tunnel` | Mở Cloudflare Quick Tunnel đưa Web Portal ra Internet |

> Trên Windows, vẫn có sẵn các file nhấp đúp nhanh: `MO_WEB_PORTAL_CHU_TICH.bat`, `BAT_MYSQL_DOCKER.bat`, `BAT_CLOUDFLARE_TUNNEL.bat`, `CHAY_TOAN_TAP_DOAN.bat`.

---

## Cấu hình API Key, MySQL & Bảo mật Tunnel (`.env.local`)

Sau khi chạy `npm install`, mở file `00-BAO-CAO-CHU-TICH/web-portal/.env.local` để điền cấu hình thật (file này nằm trong `.gitignore`, **không bao giờ được commit lên Git**):

```env
# Chế độ chạy: LIVE (vận hành thật) hoặc DEMO (dữ liệu mẫu thử nghiệm)
NEXTAI_ENV_MODE=LIVE

# BẮT BUỘC đặt PIN mạnh khi mở ra Internet / Cloudflare Tunnel
CHAIRMAN_ACCESS_PIN=thay-bang-ma-pin-manh-cua-ban

# Khóa API đa nhà cung cấp AI (chỉ cần điền các hãng bạn sử dụng)
ANTHROPIC_API_KEY=
OPENAI_API_KEY=
GEMINI_API_KEY=
DEEPSEEK_API_KEY=
XAI_API_KEY=
```

- **Bảo vệ truy cập từ xa:** Khi truy cập qua Cloudflare Tunnel hoặc địa chỉ không phải `localhost`, mọi API ghi/điều khiển (`POST`/`PATCH`/`DELETE`) bắt buộc xác thực `CHAIRMAN_ACCESS_PIN` (`401`/`403` nếu thiếu hoặc sai).
- **Công tắc Dừng khẩn cấp (Kill-Switch):** Có thể kích hoạt ngay trên Web Portal (`/api/system/killswitch`) để đóng băng tức thì mọi hành động ghi/chạy lệnh của hệ thống.

---

## Kiến trúc nổi bật (`v5.8`)

1. **10 Orchestrator phòng ban độc lập — 1 Chủ tịch điều hành:**
   - Văn phòng Chủ tịch (`VPCT`), Ban Giám sát & Kiểm soát nội bộ (`BGS`), Tổng Giám đốc (`CEO`), Phòng Marketing (`MKT` — hệ 34+ AI Agents Content Factory), Phòng Kinh doanh (`KD`), Phòng Tài chính - Kế toán (`TCKT`), Phòng Nhân sự (`NS`), Khối Sản phẩm & Công nghệ (`SPCN`), Khối Vận hành & Hỗ trợ (`VHHT`), Ban Đầu tư & Phát triển Dự án (`DTDA`).
   - Liên thông không dẫm chân nhau qua `INTER_DEPARTMENT_CONTRACTS.json`.
   - Mọi yêu cầu thêm/bổ nhiệm/điều chuyển nhân sự AI đều đi qua **Phòng Nhân sự (`CT-08`)**.
2. **Đa-Model linh hoạt & 1-CEO Hub (`Do Smart Things`):**
   - Hỗ trợ 2 chế độ: **1 CEO thống nhất phân công (`SINGLE_CEO_HUB`)** hoặc **Đa-Model tự Fallback (`MULTI_MODEL_AUTO_FALLBACK`)** — ví dụ CEO dùng `claude-opus-4-6`, Code dùng `gpt-5-codex`, Ảnh dùng `gemini-2.5-flash-image`, Video dùng `veo-3.0-generate-preview`.
   - Khóa an toàn năng lực & kiểm toán độc lập (`BLOCKED_CAPABILITY` nếu thiếu model đúng chuẩn, không ép model text sinh ảnh/video).
   - Tự tìm kiếm/cài đặt Skills & repo GitHub mở hợp lệ + cắm MCP Server / API / Token theo từng phòng ban.
3. **Thư mục luật cứng tập trung `Rule_for_Agents/`:**
   - Áp dụng thống nhất cho mọi AI Agent (`AGENTS.md`, `CLAUDE.md`, `GEMINI.md`, `.cursorrules`, `.clinerules`, `.github/copilot-instructions.md`).
   - 10 điều luật cứng, 15 ranh giới đỏ **TUYỆT ĐỐI KHÔNG LÀM**, luật cứng đặt tên báo cáo `<TenFileHoacBaoCao>_<TenAgent>_PHONG-<XXX>_<DD_MM_YYYY>.<ext>`, và sổ sau công việc đủ **6 hạng mục** (`Log` · `Task` · `Memory` · `Error` · `Chưng cất lỗi` · `Kinh nghiệm`).
4. **Web Portal Chủ tịch chuẩn Apple (Sáng · Nét · Responsive Mobile + Văn phòng 3D):**
   - **Phân công 3 tầng:** Chủ tịch ➔ CEO (tiến độ/deadline từng đơn vị) ➔ Phòng ban (việc 1 lần / lặp hàng ngày theo từng Agent, tự báo động lỗi/chậm lên Giám đốc phòng).
   - **Tài nguyên & Yêu cầu:** Theo dõi tài nguyên đang có, tài nguyên còn lại (RAM/CPU/Ổ đĩa, Quota API, Ngân sách, Tài sản phòng ban) và duyệt phiếu xin cấp thêm tài nguyên.
   - **Kết quả hoàn thành:** Xem danh sách công việc phòng ban đã xong và đọc trực tiếp nội dung file sản phẩm/báo cáo ngay trên Web Portal.
   - **Nhân bản công ty 1 người:** Sao chép toàn bộ mô hình, tri thức chưng cất và quy trình sang công ty mới (yêu cầu Escalation `APPROVED` từ Chủ tịch).

---

## Giấy phép

Phát hành theo giấy phép **MIT** — thuộc dự án [netvietsoft/1personcompany](https://github.com/netvietsoft/1personcompany).
