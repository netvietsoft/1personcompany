# HIẾN PHÁP TẬP ĐOÀN CÔNG TY MẪU 1 NGƯỜI — `NEXTAI` (`AGENTS.md`)

Phiên bản: **5.2 — Universal Multi-Model & Multi-Orchestrator Autonomous Corporation OS**
Tương thích 100% mọi AI Agents & Models: **Google Gemini · ChatGPT/OpenAI/Codex · Claude · DeepSeek · Muse · Grok · Qwen · Local/Ollama**
Chủ tịch Tập đoàn: **Tony Phạm (01 người duy nhất điều hành toàn Tập đoàn)**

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
