# HIẾN PHÁP TẬP ĐOÀN CÔNG TY MẪU 1 NGƯỜI — `NEXTAI` (`AGENTS.md`)

Phiên bản: **5.7 — Centralized `Rule_for_Agents`, Multi-Model 1-CEO Hub, Autonomous Skills/GitHub & MCP/API Corporation OS ("Do Smart Things")**
Tương thích 100% mọi AI Agents & Models: **Anthropic Claude · OpenAI ChatGPT/Codex · Google Gemini/Imagen/Veo 3 · DeepSeek · Muse · Grok · Qwen · Local/Ollama**
Chủ tịch Tập đoàn: **Tony Phạm (01 người duy nhất điều hành toàn Tập đoàn)**

---

## 0. THƯ MỤC LUẬT CỨNG TẬP TRUNG BẮT BUỘC ĐỌC TRƯỚC (`Rule_for_Agents/`)

Mọi AI Agent (không ngoại lệ bất kỳ model/hãng nào) **BẮT BUỘC PHẢI ĐỌC TRƯỚC KHI LÀM BẤT KỲ VIỆC GÌ**:
1. **[Rule_for_Agents/00_INDEX_READ_FIRST.md](Rule_for_Agents/00_INDEX_READ_FIRST.md)** — Cổng kiểm tra trước khi chạy & bản đồ luật 10 phòng ban.
2. **[Rule_for_Agents/01_CORPORATE_HARD_RULES.md](Rule_for_Agents/01_CORPORATE_HARD_RULES.md)** — 10 điều luật cứng toàn Tập đoàn.
3. **[Rule_for_Agents/02_DO_NOT_DO_RED_LINES.md](Rule_for_Agents/02_DO_NOT_DO_RED_LINES.md)** — **15 việc TUYỆT ĐỐI KHÔNG ĐƯỢC LÀM**.
4. **[Rule_for_Agents/03_FILE_NAMING_HARD_RULE.md](Rule_for_Agents/03_FILE_NAMING_HARD_RULE.md)** — **Luật cứng đặt tên file/báo cáo sinh ra**: `<TenFileHoacBaoCao>_<TenAgent>_PHONG-<XXX>_<DD_MM_YYYY>.<ext>`.
5. **[Rule_for_Agents/04_POST_TASK_MANDATORY_PROTOCOL.md](Rule_for_Agents/04_POST_TASK_MANDATORY_PROTOCOL.md)** — **Bắt buộc sau khi xong việc phải ghi đủ 6 hạng mục**: `Log` · `Task` · `Memory` · `Error` · `Chưng cất lỗi` · `Kinh nghiệm` (qua `Rule_for_Agents/validators/agent_rule_enforcer.py` hoặc `POST /api/rules`).
6. **Luật cứng riêng của phòng ban mình** tại `Rule_for_Agents/departments/`.

---

## 1. CHUẨN DÙNG CHUNG CHO TẤT CẢ CÁC AI AGENTS & MODELS

1. **Một bộ luật duy nhất (`Single Source of Truth`):** Mọi AI Agent từ bất kỳ nền tảng/model nào (`Google`, `ChatGPT/OpenAI`, `Claude`, `DeepSeek`, `Muse`, `Grok`, `Qwen`, `Local`) đều đọc chung file `AGENTS.md` này, danh mục nhà cung cấp `00-TAI-NGUYEN-TAP-DOAN/TOOLS/ai_providers_registry.json`, và kho Skills chung tại `.agents/skills/`.
2. **Thứ tự đọc bắt buộc khi bất kỳ Orchestrator hoặc AI Agent nào khởi động:**
   1. `00-HE-THONG-THONG-TIN-CHUNG/01-DINH-HUONG-TAM-NHIN/VISION_MISSION_PRODUCTS.md` & `company.config.json`
   2. `00-HE-THONG-THONG-TIN-CHUNG/02-CHUNG-CAT-LOI/CORPORATE_ERRORS.md` (cấm lặp lại mọi lỗi `ERR-*`)
   3. `00-HE-THONG-THONG-TIN-CHUNG/03-CHUNG-CAT-QUY-TRINH/PROVEN_PLAYBOOKS.md`
   4. `00-TAI-NGUYEN-TAP-DOAN/TOOLS/ai_providers_registry.json` & `00-TAI-NGUYEN-TAP-DOAN/YEU-CAU/CORPORATE_GOALS.md`
   5. `AGENTS.md`, `department.manifest.json`, `KPI/kpi.json`, `YEU-CAU/directives.json` của **chính phòng ban mình**.
3. **10 Orchestrator độc lập — Không giới hạn AI Agents — Không dẫm chân nhau (`INTER_DEPARTMENT_CONTRACTS.json`):**
   - Mỗi phòng chỉ ghi/sửa trong phạm vi thư mục sở hữu (`owns`).
   - **Ban Giám sát & Kiểm soát nội bộ (`orch-ban-giam-sat`)** độc lập tuyệt đối, báo thẳng Chủ tịch (khuyến nghị kiểm toán chéo bằng model khác hãng với phòng thực thi).

## 2. QUY TRÌNH YÊU CẦU & CẤP PHÁT NHÂN SỰ AI (HỢP ĐỒNG `CT-08` — PHÒNG NHÂN SỰ)

* **Nguyên tắc cấm tự ý đẻ Agent ngoài sổ bộ:** Khi bất kỳ Orchestrator phòng ban nào cần **thêm nhân sự AI**, **bổ nhiệm/đổi chức vụ**, **đổi model AI**, hoặc **điều chuyển phòng ban**:
  1. Orchestrator phòng gửi **Phiếu Yêu Cầu Nhân Sự (`HR Requisition`)** tới `TỔNG GIÁM ĐỐC (CEO)/PHÒNG NHÂN SỰ/YEU-CAU/hr_requisitions.json` (hoặc gọi API `POST /api/hr/requisitions`, hoặc làm theo skill `.agents/skills/hr-staffing-requisition/SKILL.md`).
  2. **PHÒNG NHÂN SỰ (`orch-nhan-su`)** tiếp nhận, thẩm định và trực tiếp thực hiện:
     - **Cấp mã nhân viên chính thức (`NV-AI-*`)**
     - **Đặt tên nhân sự chính thức (`display_name` + `codename`)**
     - **Bổ nhiệm chức vụ & cấp bậc (`job_title`, `level`)**
     - **Gán nhà cung cấp & Model AI (`ai_provider` / `ai_model` từ `ai_providers_registry.json`)**
     - **Điều chuyển phòng ban & cấp tọa độ bàn Văn phòng 3D ảo**
     - **Giám sát trạng thái `Action` (`WORKING` / `IDLE` / `ON_BREAK` / `OFFLINE` / `PAUSED`)** đồng bộ lên Web Portal Next.js & MySQL DB.

## 3. QUYỀN CAN THIỆP TỨC THỜI CỦA CHỦ TỊCH & VẬN HÀNH NHANH

* **Web Portal (Node.js + Next.js + MySQL + 3D Virtual Office + Cloudflare Tunnel):** chạy `MO_WEB_PORTAL_CHU_TICH.bat` (`http://127.0.0.1:3000`).
* **Bật MySQL 8.4 + Adminer:** chạy `BAT_MYSQL_DOCKER.bat`.
* **Mở Cloudflare Tunnel ra domain thật:** chạy `BAT_CLOUDFLARE_TUNNEL.bat`.
* **Đồng bộ 10 Orchestrators + Kiểm toán độc lập + Sổ bộ Nhân sự:** chạy `CHAY_TOAN_TAP_DOAN.bat` hoặc `paseo script start sync-all`.
* **Bắt buộc Escalation (`00-BAO-CAO-CHU-TICH/ESCALATIONS_CHU_TICH.json`):** Trước khi bật Live AdSense/AdMob keys, chi ngân sách vượt định mức, phát hành Store, đăng loạt cụm kênh mới hoặc lập công ty con mới.
* **Cấm báo cáo ảo (`ERR-003`):** Mọi trạng thái DB/Công cụ/KPI/Action phải phản ánh trung thực kết quả đo thực tế.

## 4. PHƯƠNG CHÂM `DO SMART THINGS` — ĐA MODEL LINH HOẠT, TỰ CÀI SKILLS/GITHUB & CẮM MCP/API

1. **Phối hợp Đa-Model mềm dẻo theo phòng ban & chức năng (`00-TAI-NGUYEN-TAP-DOAN/TOOLS/ai_providers_registry.json`):**
   - Mỗi phòng ban và từng loại tác vụ dùng đúng model mạnh nhất: ví dụ **CEO dùng Claude (`claude-opus-4-6`)**, **Code dùng Codex (`gpt-5-codex`)**, **Gen Ảnh dùng Gemini Image (`gemini-2.5-flash-image`)**, **Gen Video dùng Veo 3 (`veo-3.0-generate-preview`)**, **Kiểm toán dùng OpenAI `o3` / DeepSeek Reasoner**, **Batch Media dùng Local 0-Token** — có thể tùy chỉnh bất cứ lúc nào trên Web Portal (`Đa Model · MCP · Skills` / `PATCH /api/routing`).
2. **Cấp quyền Agent tự tìm kiếm & cài Skills / GitHub Repo (`00-TAI-NGUYEN-TAP-DOAN/TOOLS/agent_autonomy_registry.json`):**
   - Các phòng ban được cấp quyền `DO_SMART_THINGS` chủ động tìm kiếm, kiểm tra an toàn và tự cài đặt Skills mới vào `.agents/skills/` hoặc tìm & clone các repo GitHub nguồn mở hợp lý (`MIT`, `Apache-2.0`, `BSD`, `ISC`) vào `00-TAI-NGUYEN-TAP-DOAN/EXTERNAL-REPOS/` theo skill [do-smart-things-autonomy](.agents/skills/do-smart-things-autonomy/SKILL.md).
3. **Cắm MCP · API · Token & Kết nối Ứng dụng ngoài (`00-TAI-NGUYEN-TAP-DOAN/TOOLS/connectors_registry.json`):**
   - Mọi phòng ban được cắm trực tiếp MCP Servers (`chrome-devtools`, `meta-ads`, `codegraph`...), REST API, OAuth Token, Webhook và CLI để chủ động điều khiển web/app ngoài hoặc kéo dữ liệu về tự động (đồng bộ tự động xuống `<PHÒNG>/TOOLS/tools.json`, bí mật Token lưu riêng tại `.env.local`).
4. **Chuỗi Giao việc 3 tầng & Tự báo cáo sự cố:**
   - Chủ tịch đưa yêu cầu ➔ CEO phân công từng đơn vị kèm tiến độ & deadline ➔ Phòng ban phân công từng Agent (`ONE_TIME` / `DAILY_RECURRING`). Mọi trạng thái `AGENT_ERROR`, `CANNOT_HANDLE`, `DELAYED` tự động báo lên Giám đốc phòng xử lý trực tiếp hoặc đẩy lên CEO / Chủ tịch.

## 5. KHO DỮ LIỆU DOANH NGHIỆP TẬP TRUNG (`BUSINESS DATA/IN` & `BUSINESS DATA/OUT` — `CT-09`)

* **`BUSINESS DATA/IN/` (Đầu vào — `READ-ONLY` cho AI Agents):** Chứa toàn bộ dữ liệu hiện có của doanh nghiệp đã vận hành từ trước do Chủ tịch đưa vào / import để 10 Orchestrators đọc và phân tích. Cấm xóa/ghi đè tệp gốc trong `IN/`.
* **`BUSINESS DATA/OUT/` (Đầu ra — Báo cáo sức khỏe, Sản phẩm & Thành phẩm):** Chứa dữ liệu đã làm sạch/chắt lọc, báo cáo sức khỏe doanh nghiệp, sản phẩm và thành phẩm bàn giao chính thức — tự động đồng bộ lên Web Portal (`/du-lieu-doanh-nghiep` & `/bao-cao-ket-qua-hoan-thanh`) với đầy đủ định dạng Docs / Word / Excel, Đã đọc / Chưa đọc và URL chia sẻ SEO.

