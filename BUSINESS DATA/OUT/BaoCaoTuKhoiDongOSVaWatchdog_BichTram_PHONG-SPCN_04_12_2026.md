# BÁO CÁO KHÔI PHỤC HỆ THỐNG & THIẾT LẬP TỰ KHỞI ĐỘNG CÙNG WINDOWS + WATCHDOG KEEPALIVE

- **Mã tác vụ:** `NEXTAI-OS-AUTOSTART-SUPERVISOR`
- **Đơn vị thực hiện:** Khối Sản Phẩm & Công Nghệ (`PHONG-SPCN`)
- **AI Agent phụ trách:** Bích Trâm (`BichTram`)
- **Ngày hoàn thành:** `04/12/2026`

---

## 1. Nguyên nhân sự cố sau khi khởi động lại máy lúc 08:39 sáng 04/12/2026

1. Thư mục Windows Startup trước đó mới chỉ có `PaseoDaemon.vbs` và `DeepSeekHarness.vbs`, chưa đăng ký tự khởi động cho **MySQL 8.4.3** (`D:\SetupC\laragon\bin\mysql\mysql-8.4.3-winx64\bin\mysqld.exe`), cụm **MINHCHAU** (`:4789` / `:4790` / `:9999`) và cụm **1COMPANY** (`:4791` / `:4792` / `:3000`).
2. Các daemon trước đó được bật trong phiên CLI nên khi máy reboot sẽ tắt theo và không tự khởi chạy lại.
3. Bộ định giờ `TIMER_60S` của Watchdog trong Next.js chỉ kích hoạt sau khi có request đầu tiên vào `/api/watchdog`, dẫn đến nguy cơ ngủ quên nếu chưa mở trình duyệt sau reboot.

---

## 2. Giải pháp tự khởi động 3 lớp bền vững (độc lập khỏi phiên CLI)

1. **OS Supervisor chạy ngầm độc lập (`scripts/nextai-os-supervisor.mjs` — khớp SHA-256 trên cả `1COMPANY` và `MINHCHAU`):**
   - Khởi động tuần tự theo thứ tự phụ thuộc và giám sát 30 giây/lần toàn bộ **7 dịch vụ cốt lõi**:
     - `mysql-8.4` (`127.0.0.1:3306`) — MySQL 8.4.3 Laragon
     - `minhchau-daemon` (`127.0.0.1:4789`) — MINHCHAU Durable Session Daemon
     - `minhchau-coordinator` (`127.0.0.1:4790`) — MINHCHAU Runtime Coordinator
     - `minhchau-portal` (`0.0.0.0:9999`) — MINHCHAU Web Portal (`http://localhost:9999/`)
     - `1company-daemon` (`127.0.0.1:4791`) — 1COMPANY Durable Session Daemon
     - `1company-coordinator` (`127.0.0.1:4792`) — 1COMPANY Runtime Coordinator
     - `1company-portal` (`0.0.0.0:3000`) — 1COMPANY Web Portal (`http://localhost:3000/`)
   - Tự giữ kết nối **Paseo Daemon** (`127.0.0.1:6767`), tự nâng mức ưu tiên tiến trình về `Normal (Priority=4)` để không bị Windows Task Scheduler bóp I/O (`BelowNormal`), khóa single-instance chống chạy trùng (`%LOCALAPPDATA%\NextAI\os-supervisor.lock`), kiểm tra cổng TCP trước khi respawn (tránh `EADDRINUSE`), dùng probe nhẹ `/robots.txt` cho Web Portal và tự hồi phục tiến trình chết/treo.
   - **Vòng lặp giữ nhịp Watchdog 60 giây (`OS_SUPERVISOR_60S`):** tự động gọi `POST /api/sync` ngay sau khi khởi động và gọi `POST /api/watchdog { action: "TICK_NOW" }` mỗi 60 giây trên cả `:9999` lẫn `:3000` để Watchdog Ads 1h và 3 khung báo cáo ngày (`07:30`, `12:00`, `20:00`) không bao giờ ngủ quên.
2. **Đăng ký 3 lớp tự khởi động cùng Windows:**
   - **Windows Startup Folder:** `C:\Users\PC.DESKTOP-81LIH38\AppData\Roaming\Microsoft\Windows\Start Menu\Programs\Startup\NextAIStackAutoStart.vbs` (chạy ẩn không hiện cửa sổ CMD).
   - **Windows Task Scheduler `ONLOGON`:** `NextAI_OS_AutoStart_Supervisor` (`Priority=4 Normal`, `ExecutionTimeLimit=PT0S`, chạy kể cả khi dùng pin).
   - **Windows Task Scheduler tự hồi phục 5 phút:** `NextAI_OS_Supervisor_Keepalive_5min` (`Priority=4 Normal`, tự gọi lại `--ensure-once` mỗi 5 phút để hồi sinh Supervisor nếu bị tắt bất thường).
3. **Công cụ một chạm cho Chủ tịch (cả 2 thư mục gốc):**
   - `CAI_DAT_TU_KHOI_DONG_OS.bat` — cài/khôi phục nhanh 3 lớp tự khởi động OS.
   - `KIEM_TRA_TRANG_THAI_HE_THONG.bat` — kiểm tra tức thì trạng thái 7/7 dịch vụ.

---

## 3. Kết quả kiểm chứng trực tiếp

- **Trạng thái 7/7 dịch vụ (`--status`):** **`all_healthy: true` (`STATUS_EXIT=0`)**, `paseo_daemon_6767: true`, `MYSQLD_COUNT=1 (Priority=Normal)`, Supervisor chạy độc lập từ Windows Task Scheduler (`PID 24376`).
- **Watchdog & Đồng bộ MySQL:**
  - **MINHCHAU (`:9999`, LIVE):** `enabled=true`, `auto_dispatch_on_time=true`, `hourly_enabled=true` (60 phút), đã tự bù phiên quét 1 giờ lúc `09:48:30` (`WDH-20261204-09H-JUKAA44`, 1,98 triệu đ chi tiêu, 4 đơn, 2 đề xuất Scale), heartbeat cập nhật liên tục (`3698+`), MySQL `POST /api/sync` **HTTP 200 OK**.
  - **1COMPANY (`:3000`):** `enabled=true`, `auto_dispatch_on_time=true`, `hourly_enabled=true` (60 phút), đã tự bù phiên quét lúc `09:46:11`, heartbeat cập nhật liên tục (`2352+`), MySQL `POST /api/sync` **HTTP 200 OK**.
- **Rà soát CLI Agents đang phục vụ:**
  - `minhchau-daemon (:4789)`: `ONLINE`, 0 job treo, 1 phiên bền vững `chat:orch-marketing` (`HIBERNATED`, tự đánh thức qua `--conversation`).
  - `1company-daemon (:4791)`: `ONLINE`, 0 job treo.
  - `paseo daemon (:6767)`: `ONLINE`, giữ nguyên các agent doanh nghiệp (`9c85e1c` running, `380c007` CEO Hoàng Anh, `1d0b939` GĐ Thiết kế Nhật Minh, `c0d21e0` Codex audit).
