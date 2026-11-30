---
name: hr-staffing-requisition
description: Quy trình chuẩn khi Orchestrator phòng ban cần thêm nhân sự AI, bổ nhiệm chức vụ/cấp bậc, đổi Model AI hoặc điều chuyển phòng ban — bắt buộc gửi Phiếu Yêu Cầu sang PHÒNG NHÂN SỰ (orch-nhan-su) để cấp mã NV-AI-*, đặt tên, bổ nhiệm, cấp bàn 3D và theo dõi trạng thái Action (Làm việc / Nghỉ).
---

# Skill: Quy Trình Yêu Cầu & Cấp Phát Nhân Sự AI (Hợp đồng `CT-08`)

Áp dụng chung cho **TẤT CẢ AI Agents & Models** (Google Gemini, ChatGPT/OpenAI, Claude, DeepSeek, Muse, Grok, Qwen, Local).

## Khi nào kích hoạt?
- Khi Orchestrator của bất kỳ phòng ban nào bị quá tải công việc và cần **tuyển thêm nhân sự AI mới** (không giới hạn số lượng).
- Khi cần **điều chuyển nhân sự AI** giữa các phòng ban.
- Khi cần **bổ nhiệm / thay đổi chức vụ, cấp bậc hoặc chuyển đổi Model AI** (VD: nâng từ `deepseek-chat` sang `claude-sonnet-4` hoặc `gemini-2.5-pro`).

## Quy trình 2 bước bắt buộc (Không giẫm chân Phòng Nhân sự)

### Bước 1 — Orchestrator phòng ban gửi Phiếu Yêu Cầu (`HR Requisition`)
1. **Qua Web Portal API (khuyến nghị khi Webserver đang chạy):**
   ```bash
   curl -X POST http://127.0.0.1:3000/api/hr/requisitions \
     -H "Content-Type: application/json" \
     -d '{
       "request_type": "REQUEST_HIRE",
       "requesting_department": "orch-marketing",
       "requested_job_title": "Chuyên viên Tối ưu Chuyển đổi TikTok Shop",
       "requested_level": "Specialist",
       "preferred_provider": "grok",
       "preferred_model": "grok-3-mini",
       "quantity": 1,
       "justification": "Mở rộng kênh TikTok Shop theo KPI quý mới."
     }'
   ```
2. **Hoặc ghi trực tiếp phiếu vào hàng đợi (khi chạy offline/CLI):**
   Ghi bản ghi mới vào `TỔNG GIÁM ĐỐC (CEO)/PHÒNG NHÂN SỰ/YEU-CAU/hr_requisitions.json` với `status: "PENDING"`.

### Bước 2 — PHÒNG NHÂN SỰ (`orch-nhan-su`) thẩm định & cấp phát
Phòng Nhân sự xử lý phiếu (trên tab **👥 Phòng Nhân Sự** của Web Portal hoặc qua `POST /api/hr/requisitions/<reqId>/process`):
1. Cấp mã nhân viên chính thức (`NV-AI-*`).
2. Đặt tên nhân sự chính thức (`display_name` + `codename`).
3. Bổ nhiệm chức vụ (`job_title`) & cấp bậc (`level`).
4. Gán nhà cung cấp & Model AI phù hợp (`google` / `openai` / `anthropic` / `deepseek` / `muse` / `xai` / `qwen` / `local`).
5. Phân bổ bàn làm việc trên **Văn phòng 3D ảo** và ghi nhận trạng thái `Action` (`WORKING` / `IDLE` / `ON_BREAK` / `OFFLINE` / `PAUSED`).
6. Tự động đồng bộ vào `department.manifest.json` của phòng nhận, `HR_AGENT_ROSTER_MASTER.json` và **MySQL Database**.
