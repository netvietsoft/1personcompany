# HỒ SƠ BỐI CẢNH CÔNG TY 1 NGƯỜI — NEXTAI (`company_profile_nextai.md`)

## 1. THÔNG TIN ĐỊNH DANH & CHUẨN HÓA THƯƠNG HIỆU (`Task.txt`)
- **Tên thương hiệu chuẩn:** `NextAI`
- **Danh sách Namespace / Package / Domain bắt buộc sử dụng khi tái dựng App, Game, Web, Backend:**
  - `next` | `nextai` | `next.ai`
  - `nextai.solution` | `nextai.technology` | `nextai.global`
  - `nextaiglobal` | `nextaitechnology` | `nextaisolution`
- **Quy tắc làm sạch (Sanitization Rule):** Loại bỏ 100% tên thương hiệu gốc, comment cũ, package cũ, endpoint API bên thứ ba của source gốc trước khi đóng gói.

## 2. KIẾN TRÚC KỸ THUẬT CHUẨN HÓA
1. **Content Automation Pipeline (`yeu cau.txt`):**
   - **Ingestion:** `yt-dlp` + `ffmpeg` (Hỗ trợ băm 24 fps, cắt highlight, biến đổi hình ảnh/âm thanh chống trùng lặp Content ID).
   - **AI Subtitles & Localization:** `OpenAI Whisper (CUDA GPU GTX 1660 Ti, fp16=False)` tách phụ đề chính xác tới từng mili-giây + dịch đa ngôn ngữ (Việt, Anh, v.v.).
   - **Distribution:** Xuất gói nội dung chuẩn hóa (`video_final.mp4`, `caption_cta.txt`, `subtitles.srt`, `thumbnail.jpg`, `metadata_schedule.json`) sẵn sàng đẩy lên Facebook Reels, YouTube Shorts, Threads, X.
2. **Product & App/Game Reconstruction (`Task.txt`):**
   - **Mobile App/Game:** Android `Kotlin` + `Jetpack Compose`.
   - **AdMob Test Keys (Mặc định dùng trong giai đoạn phát triển để tránh bị khóa tài khoản AdMob vì tự bấm nhầm):**
     - App ID Test: `ca-app-pub-3940256099942544~3347511713`
     - Banner Test: `ca-app-pub-3940256099942544/6300978111`
     - Interstitial Test: `ca-app-pub-3940256099942544/1033173712`
     - Rewarded Test: `ca-app-pub-3940256099942544/5224354917`
   - **Backend & CMS:** `TypeScript` + `Node.js` tại thư mục `Backend/`, tự động quét và chọn cổng trống trong dải `1000 -> 10000`.
   - **Thiết bị kiểm thử thực tế (Real Device ADB):** `SAMSUNG A50` — IP: `192.168.1.2:35977` (Pairing port `28721`, mã ghép `741742`).
