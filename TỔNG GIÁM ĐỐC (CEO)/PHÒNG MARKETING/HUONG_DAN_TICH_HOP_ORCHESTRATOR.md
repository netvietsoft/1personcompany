# HƯỚNG DẪN TÍCH HỢP ORCHESTRATOR PHÒNG MARKETING (`orch-marketing`)

> [!IMPORTANT]
> Để đăng ký và điều hành **toàn bộ Tập đoàn NextAI (9 Orchestrators + Paseo + Web Portal Chủ tịch)**, hãy dùng [KHOI_DONG_ORCHESTRATORS.bat](../../KHOI_DONG_ORCHESTRATORS.bat) và xem [README.md](../../README.md) ở thư mục gốc.

Thư mục này là không gian làm việc chuẩn của **Phòng Marketing (`orch-marketing`)** thuộc Tập đoàn `NextAI` (Git root `main` đặt tại thư mục gốc Tập đoàn).

Bạn **KHÔNG cần sửa mã nguồn của phần mềm `agent-orchestrator`** — chỉ cần thực hiện đúng 3 bước dưới đây:

---

## BƯỚC 1: Cài đặt Ứng dụng Desktop Windows (`agent-orchestrator`)
* Tải bộ cài chính thức: [`agent-orchestrator-win32-x64.exe`](https://github.com/OrchestratorInc/agent-orchestrator/releases/latest/download/agent-orchestrator-win32-x64.exe) (Hoặc chạy trực tiếp `KHOI_DONG_ORCHESTRATOR.bat` và bấm `Y` để script tự tải về `SOURCE/installer/`).
* Cài đặt bình thường trên Windows 10/11 (hỗ trợ sẵn **ConPTY** không cần `tmux`).

---

## BƯỚC 2: Bấm Chạy Tự Động Cấu Hình `Cues` & `Cron Automations`
1. Nhấp đúp tệp [KHOI_DONG_ORCHESTRATOR.bat](KHOI_DONG_ORCHESTRATOR.bat).
2. Script [bootstrap_orchestrator.ps1](SOURCE/scripts/bootstrap_orchestrator.ps1) sẽ tự động:
   - Mở `Orchestrator` Daemon (`ao start`).
   - Đăng ký dự án `E:\1COMPANY\VAN-HANH` (ID: `nextai-van-hanh`), trỏ luật mặc định tới `AGENTS.md` và nhánh `main`.
   - Tạo sẵn **4 nút bấm nhanh (`Project Cues`)**:
     1. `1. Do Smart Things (Tu chu toan cong ty)`
     2. `2. Rebrand App/Game sang NextAI (Task.txt)`
     3. `3. San xuat & Dong goi Video 4 Kenh (yeu_cau.txt)`
     4. `4. Chay Kiem Tra Nhanh He Thong (Command Cue)`
   - Tạo sẵn **2 lịch tự hành mỗi ngày (`Asia/Ho_Chi_Minh`)**:
     - **07:30 sáng:** Ca sáng tự động chạy `"do smart things"`.
     - **20:30 tối:** Ca tối tự động kiểm duyệt `critic-qa-gate` và tổng hợp báo cáo CEO.

---

## BƯỚC 3: Kết nối Điện Thoại (`AO Mobile`) Để Nhận Thông Báo Duyệt Từ Xa
1. Cài app **AO Mobile** trên [iPhone](https://apps.apple.com/app/ao-mobile/id6792552173) hoặc [Android](https://play.google.com/store/apps/details?id=aoagents.dev).
2. Trên ứng dụng Orchestrator máy tính, vào **Settings $\rightarrow$ Connect Mobile** và **quét mã QR**.
3. Từ lúc này:
   - Mỗi khi Agent cần bạn quyết định (bật mã quảng cáo **AdSense / AdMob Live**, chi tiền Proxy/Server, hoặc duyệt đăng loạt kênh mới), Agent sẽ gửi lệnh `ao report --needs-input` $\rightarrow$ **điện thoại của bạn rung thông báo ngay lập tức** để bạn bấm duyệt từ bất kỳ đâu!

---

## CÁCH GIAO VIỆC HẰNG NGÀY CHO CÔNG TY 1 NGƯỜI (CHỈ MẤT 30 GIÂY)
1. **Cách 1 (Thả nguyên liệu vào Hộp Thư):** Dán link video mới hoặc đường dẫn source App/Game vào [NHIEM-VU/inbox_links.txt](NHIEM-VU/inbox_links.txt), rồi bấm Cue **`1. Do Smart Things`** trên màn hình Orchestrator (hoặc đợi ca sáng 07:30 tự chạy).
2. **Cách 2 (Nhắn trực tiếp trên Chat / Điện thoại):** Mở phiên **Project Orchestrator (`Simon`)**, chọn model tùy thích (gợi ý Tổng chỉ huy dùng Claude Opus / Gemini Pro; các Worker phụ có thể chọn Qwen / DeepSeek / Haiku để tiết kiệm chi phí) rồi nhắn:
   - *"Làm theo `Task.txt` cho source game ở `...`"*
   - Hoặc đơn giản là gõ 3 chữ: **`"do smart things"`**.
3. **Cách 3 (Bắn lệnh từ script Python/Telegram ngoài):**
   ```powershell
   ao spawn --project nextai-van-hanh --name "job-moi" --prompt "Thực thi skill rebrand-nextai-app cho <nguồn>"
   ```
