---
name: rebrand-nextai-app
description: Quy trình 10 bước tái dựng Game/App bằng Kotlin + Jetpack Compose, làm sạch 100% brand gốc sang NextAI, dựng Backend Node.js/TypeScript cổng 1000-10000, Web Game HTML5 và test trên Samsung A50.
---

# Skill: Rebrand & Reconstruction sang Hệ Sinh Thái `NextAI` (`Task.txt`)

Kích hoạt khi có yêu cầu dựng mới hoặc tái dựng App, Game, Web theo `Task.txt`.

## 10 Bước Thực Thi Bắt Buộc

1. **Dựng lại App/Game Android (`Task.txt` mục 1):**
   - Ưu tiên kiến trúc hiện đại **Kotlin + Jetpack Compose** (Clean Architecture / MVVM).
   - Không viết cứng đường dẫn tuyệt đối vào `E:\1COMPANY\VAN-HANH`; mọi script cấu hình phải hỗ trợ chạy trong Git Worktree độc lập.
2. **Làm sạch 100% Brand gốc (`Task.txt` mục 2 & 3):**
   - Quét và xóa toàn bộ namespace, package, class, function, comment, thư mục, API string mang thương hiệu của source gốc.
   - Chạy bộ lọc từ `SOURCE/scripts/nextai_automation_tools.py` (`sanitize_code_text_to_nextai`) và chuẩn hóa sang đúng hệ tên được phép:
     - `next`, `nextai`, `next.ai`, `nextai.solution`, `nextai.technology`, `nextai.global`, `nextaiglobal`, `nextaitechnology`, `nextaisolution` (mặc định package: `com.nextai.solution.*`).
3. **Khóa cứng Key Quảng Cáo Test (`Task.txt` mục 4 & `ERR-004`):**
   - Thay thế 100% mã AdMob / AdSense sản xuất của source cũ bằng **Google Test Ad Unit IDs**:
     - App ID: `ca-app-pub-3940256099942544~3347511713`
     - Banner: `ca-app-pub-3940256099942544/6300978111`
     - Interstitial: `ca-app-pub-3940256099942544/1033173712`
     - Rewarded: `ca-app-pub-3940256099942544/5224354917`
     - Native: `ca-app-pub-3940256099942544/2247696110`
   - Nghiêm cấm thay key thật khi CEO chưa phê duyệt trong `KE-HOACH-CEO/ESCALATION_CHO_SEP_DUYET.json`.
4. **Thay API gốc bằng Backend nội bộ tại `Backend/` (`Task.txt` mục 5):**
   - Loại bỏ toàn bộ endpoint API của bên thứ ba/app gốc.
   - Dựng Backend tại thư mục `Backend/` dùng **TypeScript + Node.js**, gồm: API REST/JSON, CMS quản trị, Relational Schema (SQLite/PostgreSQL) & OLAP Analytics Schema + dữ liệu mẫu (seed data).
   - Tự động quét cổng trống trong dải **`1000 -> 10000`** bằng hàm `find_available_port(1000, 10000)` trong `SOURCE/scripts/nextai_automation_tools.py` trước khi khởi động server.
5. **Hoàn thiện 100% Tài nguyên Asset (`Task.txt` mục 6 & 7):**
   - Giữ đúng bố cục ảnh, âm thanh, hiệu ứng, icon theo thiết kế gốc.
   - Nếu phát hiện asset thiếu, tải bổ sung đủ 100% từ API/Cloud Store (R2, S3, CDN gốc) vào thư mục assets nội bộ trước khi bàn giao.
   - Nếu CDN nguồn yêu cầu xác thực/bị chặn, báo ngay qua `ao report --stuck --note "..."`.
6. **Tổng hợp Game & Dựng Cổng Web Game HTML5 (`Task.txt` mục 9 & 10):**
   - Đặt source game vào thư mục tổng hợp riêng (ví dụ `SOURCE/games/<game-slug>/`).
   - Cập nhật thẻ game mới vào cổng Web Game HTML5 tổng hợp `SOURCE/nextai_web_game_portal.html` (kèm slot Google AdSense Test, Affiliate và Direct Payment).
   - Nếu đang chạy trong phiên Orchestrator hỗ trợ preview, gắn file hoặc chạy `ao preview` để Sếp kiểm tra trực quan.
7. **Kiểm thử trên thiết bị thật Samsung A50 (`Task.txt` mục 8):**
   - Kiểm tra kết nối ADB tới `192.168.1.2:35977` (nếu chưa pair dùng `adb pair 192.168.1.2:28721 741742`, hoặc tham khảo `NHIEM-VU-LAM-LAI/AUTO_RETRY_ADB_SAMSUNG_A50.bat`).
   - Nếu thiết bị offline (`ERR-003`), ghi trạng thái `STANDBY` và báo qua `ao report --stuck --note "Samsung A50 192.168.1.2:35977 chua mo Wireless Debugging..."`, tuyệt đối không báo pass giả.
8. **Chuyển qua Cổng Phản Biện & Báo cáo:**
   - Gọi `.agents/skills/critic-qa-gate/SKILL.md` (hoặc `ao review trigger`) kiểm tra sạch 100% trước khi chạy `ao report --done`.
