# KHO CHƯNG CẤT QUY TRÌNH HOẠT ĐỘNG HIỆU QUẢ (`PROVEN_PLAYBOOKS.md`)

> **Mục đích chiến lược:** Mọi quy trình đã vận hành thực tế hiệu quả trong **NextAI** được đóng gói thành **Mẫu Quy Trình Chuẩn (SOP Blueprint)** lưu tại đây và trong `playbooks_registry.json`, dùng để **nhân bản ngay sang các công ty 1 người (1-Person Company)** trong tương lai.

---

## PB-001: Kiến trúc Tập đoàn Đa-Orchestrator (1 Chủ tịch — Không giới hạn AI Agents)
* **Phạm vi:** Toàn Tập đoàn (`NextAI Group OS`) | **Trạng thái:** `PROVEN_BLUEPRINT`
* **Cốt lõi:**
  1. Chủ tịch chỉ quản trị qua **Web Portal**, **Escalation Queue** và **Lệnh Can Thiệp Trực Tiếp** (`Web / ao / paseo / CLI`).
  2. Mỗi Khối/Phòng là 1 Orchestrator độc lập với cấu trúc chuẩn 8 ngăn (`TAI-NGUYEN / TOOLS / YEU-CAU / KPI / SAN-PHAM / BAO-CAO / PHAN-BIEN / LAM-LAI`).
  3. Không giới hạn số lượng AI Agents trong mỗi phòng; cấu hình động qua `department.manifest.json`.
  4. Tách tuyệt đối **Ban Giám sát & Kiểm soát nội bộ** báo cáo thẳng Chủ tịch.

## PB-002: Dây chuyền 1 Video Gốc → 4 Kênh MXH Thu Tiền (Content Factory 0-Token Media)
* **Phòng sở hữu:** Phòng Marketing (`orch-marketing`) | **Trạng thái:** `PROVEN_BLUEPRINT`
* **Cốt lõi:**
  1. Nhận link từ `YEU-CAU/inbox_links.txt` → Tải bằng `yt-dlp --ignore-errors`.
  2. Tách phụ đề bằng **Whisper CUDA (`fp16=False`)** + biến đổi **FFmpeg Anti-Copyright** (`scale/crop`, `eq`, `1.02x`, `-map_metadata -1`) bằng script cục bộ (0 tốn token LLM).
  3. Đóng gói tự động cho 4 kênh (**FB Reels + Pinned Comment**, **YT Shorts**, **Threads 3 bài**, **X**) kèm CTA trỏ về Owned Media (`nextai.global`, App AdMob, Affiliate).

## PB-003: Quy trình Tái dựng App/Game & Web Portal Chuẩn Thương Hiệu
* **Phòng sở hữu:** Khối Sản phẩm & Công nghệ (`orch-san-pham-cong-nghe`) | **Trạng thái:** `PROVEN_BLUEPRINT`
* **Cốt lõi:**
  1. Dựng App/Game bằng **Kotlin + Jetpack Compose**; Backend bằng **TypeScript + Node.js** tự quét cổng trống `bind()` trong dải `1025..10000`.
  2. Quét làm sạch 100% thương hiệu nguồn → đổi sang namespace chuẩn công ty (`com.nextai.solution.*`).
  3. Khóa cứng Google AdMob Test Keys ở môi trường phát triển; chỉ nâng Live Keys sau khi Chủ tịch phê duyệt Escalation.
  4. Kiểm thử trên thiết bị thật qua ADB (trung thực trạng thái thiết bị) và bàn giao link sản phẩm cho Phòng Marketing qua Handoff Contract.

## PB-004: Hợp đồng Bàn Giao Liên Phòng Không Giẫm Chân Nhau (Inter-Department Handoff Bus)
* **Phạm vi:** Liên phòng ban | **Trạng thái:** `PROVEN_BLUEPRINT`
* **Cốt lõi:**
  1. Mỗi phòng chỉ ghi trong vùng sở hữu (`owns`).
  2. Khi sản phẩm ở `SAN-PHAM/` vượt qua cổng `PHAN-BIEN/`, Orchestrator phát phiếu JSON vào `05-LIEN-THONG-LIEN-PHONG/handoffs/`.
  3. Phòng nhận đọc phiếu bàn giao vào `YEU-CAU/`, thực thi phần việc của mình và cập nhật trạng thái (`OPEN → ACCEPTED → COMPLETED`).

## PB-005: Phân tầng Model Tiết Kiệm Chi Phí ("Not Everything Needs Opus")
* **Phạm vi:** Toàn Tập đoàn | **Trạng thái:** `PROVEN_BLUEPRINT`
* **Cốt lõi:**
  - **Cấp Orchestrator (Chỉ huy phòng / CEO / Văn phòng Chủ tịch):** Model suy luận mạnh (`Opus / Pro / GPT-5`).
  - **Cấp Kỹ thuật / Thiết kế / Phản biện chéo:** Model tầm trung khác hãng (`Sonnet / Codex / Gemini Pro`) để soi lỗi khách quan.
  - **Cấp Worker lặp lại (reformat, đóng gói JSON, lọc text):** Model nhanh rẻ (`Haiku / Flash-Lite / Qwen / DeepSeek`).
  - **Cấp xử lý Media / Quét hệ thống quy mô lớn:** Script Python / FFmpeg / Whisper cục bộ (0 đồng token).

## PB-006: Vòng Học Tập & Kiểm Toán Tài Chính 4 Bước
* **Phòng sở hữu:** Phòng Tài chính - Kế toán & Ban Giám sát | **Trạng thái:** `PROVEN_BLUEPRINT`
* **Cốt lõi:**
  - Tách 4 vai trò: **Người đề nghị (Phòng chức năng) → Người thẩm định/đối chiếu (Tài chính & Giám sát) → Người phê duyệt (Chủ tịch qua Escalation) → Người thực hiện thanh toán**.
  - Mọi bài học sau mỗi sprint/sự cố được chưng cất ngay vào `02-CHUNG-CAT-LOI/` và `03-CHUNG-CAT-QUY-TRINH/`.
