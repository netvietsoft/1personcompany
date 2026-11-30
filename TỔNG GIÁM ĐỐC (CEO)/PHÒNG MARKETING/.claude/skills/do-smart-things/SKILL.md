---
name: do-smart-things
description: Quy trình vận hành tự chủ toàn công ty 1 người NextAI khi nhận lệnh 3 từ "do smart things" hoặc khi chạy theo lịch định kỳ của Orchestrator.
---

# Skill: Do Smart Things (Vận Hành Công Ty 1 Người Tự Chủ)

Kích hoạt khi được giao lệnh `"do smart things"`, bấm Cue `"1. Do Smart Things (Tu chu toan cong ty)"`, hoặc kích hoạt bởi lịch cron tự động (`ao automation`).

## Quy trình 6 bước bắt buộc

1. **Nạp Bối cảnh & Bộ nhớ lỗi (Context Boot):**
   - Đọc `AGENTS.md`, `goals.md`, `yeu_cau.txt`, `Task.txt`.
   - Đọc `CONTEXT-WIKI/PROJECT_ERROR.md` (`ERR-001` đến `ERR-004`) và `CONTEXT-WIKI/ACQUIREMENTS.md`.
2. **Kiểm tra sức khỏe công cụ (MCP Health Watchdog — Vai Toby):**
   - Chạy kiểm tra thực tế không báo cáo ảo:
     ```bash
     python SOURCE/scripts/one_company_34_agents_runner.py
     ```
   - Kiểm tra kết quả `system_tool_health` trong `AGENT-BAO-CAO/BAO_CAO_TONG_HOP_34_AGENTS.json`:
     - Xác nhận `FFmpeg`, `yt-dlp`, `Node.js`, `Python`, cổng trống `1000..10000` và trạng thái ADB `192.168.1.2:35977` (Samsung A50).
     - Nếu công cụ bắt buộc cho nhiệm vụ hiện tại bị mất/lỗi, chạy ngay `ao report --stuck --note "<chi tiết công cụ lỗi>"`.
3. **Quét hộp thư đầu vào & Việc làm lại:**
   - Đọc `NHIEM-VU/inbox_links.txt` xem có URL video mới hay đường dẫn source game/app mới không.
   - Kiểm tra thư mục `NHIEM-VU-LAM-LAI/` xem có đầu việc nào bị cổng `PHAN-BIEN` trả lại chưa xử lý không.
4. **Chia việc song song bằng `ao spawn` (Vai Simon — Chief of Staff):**
   - Với đầu việc Video/MXH (`yeu_cau.txt`): Spawn Worker tiết kiệm token chạy `.agents/skills/content-monetization-factory/SKILL.md` (`--output artifact --effort low`).
   - Với đầu việc App/Game/Backend/Web (`Task.txt`): Spawn Worker lập trình chạy `.agents/skills/rebrand-nextai-app/SKILL.md` (`--effort medium`).
5. **Kiểm duyệt chéo & Đề xuất 10x (Vai Chandler & Phoebe):**
   - Cho mọi sản phẩm đi qua `.agents/skills/critic-qa-gate/SKILL.md` (hoặc `ao review trigger` nếu là PR).
   - Tổng hợp tối đa 2–3 đề xuất nhân 10 doanh thu/hiệu suất (Phoebe 10x) ghi vào `AGENT-BAO-CAO/BAO_CAO_TONG_HOP_34_AGENTS.json`.
6. **Báo cáo Escalation cho CEO (Waiting for Escalations):**
   - Tuyệt đối KHÔNG tự ý bật Live AdSense/AdMob keys, không tự ý chi tiền, không tự ý đẩy Store.
   - Ghi danh sách việc cần Sếp duyệt vào `KE-HOACH-CEO/ESCALATION_CHO_SEP_DUYET.json` và bắn thông báo qua App điện thoại bằng:
     ```bash
     ao report --needs-input --note "<Tóm tắt các quyết định cần CEO duyệt trong KE-HOACH-CEO/ESCALATION_CHO_SEP_DUYET.json>"
     ```
   - Nếu không có mục nào cần Sếp quyết và mọi thứ đã hoàn tất kiểm thử, chốt bằng:
     ```bash
     ao report --done --note "<Tóm tắt kết quả chu kỳ do smart things>"
     ```
