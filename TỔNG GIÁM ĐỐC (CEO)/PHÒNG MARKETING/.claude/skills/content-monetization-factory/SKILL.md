---
name: content-monetization-factory
description: Dây chuyền tự động hóa tải video, tách phụ đề Whisper CUDA, biến đổi FFmpeg chống trùng lặp bản quyền, đóng gói đăng tải đa kênh (FB Reels, YT Shorts, Threads, X) và gắn CTA kiếm tiền AdSense/AdMob/Affiliate theo yeu_cau.txt.
---

# Skill: Content Automation & Monetization Factory (`yeu_cau.txt`)

Kích hoạt khi xử lý video mới từ `NHIEM-VU/inbox_links.txt` hoặc khi có yêu cầu sản xuất nội dung kéo Traffic & Kiếm tiền đa kênh.

## Nguyên tắc tiết kiệm Token & Chi phí
* **KHÔNG** dùng LLM để dịch/xử lý thủ công từng khung hình lặp đi lặp lại ở quy mô hàng ngàn video.
* Agent chỉ điều phối, kiểm tra đầu vào/đầu ra và gọi các công cụ trong `SOURCE/scripts/nextai_automation_tools.py` + `yt-dlp` + `ffmpeg` + `Whisper CUDA`.

## Quy trình 5 bước

1. **Thu thập dữ liệu (Ingestion — Mục 2.1 `yeu_cau.txt`):**
   - Đọc danh sách URL mới từ `NHIEM-VU/inbox_links.txt`.
   - Tải video chất lượng tốt nhất bằng `yt-dlp` với cờ bắt buộc `--ignore-errors` (tuân thủ `ERR-002` trong `PROJECT_ERROR.md` để tránh gãy batch khi nền tảng trả lỗi HTTP 429).
2. **Biên tập, Phụ đề Đa ngữ & Lồng tiếng AI (Mục 2.2 `yeu_cau.txt`):**
   - Tách âm thanh bằng `ffmpeg` (`-vn -acodec libmp3lame`).
   - Tách phụ đề đa ngữ (Việt, Anh, v.v.) bằng **OpenAI Whisper trên CUDA** với tham số bắt buộc **`fp16=False`** (tuân thủ `ERR-001` cho GPU GTX 1660 Ti).
   - Băm khung hình `24 fps` (khi cần phân tích sâu) và sinh bản tóm tắt nội dung + kịch bản Voice AI lồng tiếng.
3. **Biến đổi chống trùng lặp bản quyền (Anti-Copyright — Mục 2.2 `yeu_cau.txt`):**
   - Sử dụng `generate_anti_copyright_ffmpeg_command()` trong `SOURCE/scripts/nextai_automation_tools.py` để tạo lệnh FFmpeg chuẩn:
     - Phóng nhẹ 103% & crop về `1080x1920` (`scale=1112:1978,crop=1080:1920`)
     - Cân chỉnh màu sắc (`eq=contrast=1.04:saturation=1.06:brightness=0.01`)
     - Đổi nhẹ tốc độ `1.02x` hình & tiếng (`setpts=PTS/1.02`, `atempo=1.02`)
     - Xóa sạch metadata gốc (`-map_metadata -1`) để tạo chữ ký file/MD5 mới hoàn toàn.
4. **Đóng gói Phân phối Đa Kênh & Traffic Routing (Mục 1.1 & 3 `yeu_cau.txt`):**
   - Gọi `generate_multichannel_distribution_pack()` để xuất bộ JSON chuẩn trong `NHIEM-VU/` cho 4 hệ kênh:
     - **Facebook Pages (Reels/Video/Post)** kèm Pinned Comment CTA
     - **YouTube Channels (Shorts/Long-form)** chuẩn SEO Title/Description
     - **Threads** (chuỗi 3 bài thảo luận)
     - **X (Twitter)** kèm link dẫn về Owned Media
   - Tôn trọng cấu hình cách ly Multi-account, Proxy và Antidetect Browser; không tự ý đăng hàng loạt lên cụm Page/Kênh mới nếu CEO chưa phê duyệt Escalation.
5. **Gắn Cơ chế Dòng tiền (Monetization — Mục 4 `yeu_cau.txt`):**
   - Mọi CTA bắt buộc trỏ về **Website gắn Google AdSense / Cổng Web Game HTML5 (`SOURCE/nextai_web_game_portal.html`)**, **Mobile App gắn Google AdMob**, **Link Affiliate đúng ngữ cảnh**, hoặc trang **Thanh toán trực tiếp (Direct Payment / Subscription)**.
   - Nếu phát sinh bài viết/kết quả xuất bản dạng file, đăng ký qua `ao artifact add <path>` và kết thúc bằng `ao report --done --note "..."`.
