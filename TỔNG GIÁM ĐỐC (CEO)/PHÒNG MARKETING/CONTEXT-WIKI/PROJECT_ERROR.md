# BỘ NHỚ LỖI DỰ ÁN — KHÔNG BAO GIỜ LẶP LẠI (`PROJECT_ERROR.md`)
> Mọi Agent bắt buộc đọc file này trước khi chạy để tránh vấp lại các lỗi đã từng xảy ra.

## ERR-001: Lỗi Whisper CUDA `fp16=True` trên GPU GTX 1660 Ti
- **Triệu chứng:** Chạy Whisper mặc định với `fp16=True` trên dòng card Turing GTX 1660 Ti gây lỗi NaN hoặc giảm độ chính xác nhận diện âm thanh.
- **Cách khắc phục bắt buộc:** Luôn truyền tham số `fp16=False` khi gọi `model.transcribe(..., fp16=False)`.

## ERR-002: Lỗi YouTube / Facebook chặn tải Phụ đề tự động (`HTTP Error 429: Too Many Requests`)
- **Triệu chứng:** Khi dùng `yt-dlp --write-auto-subs --sub-langs all`, máy chủ có thể trả về lỗi 429 làm dừng toàn bộ quá trình tải video.
- **Cách khắc phục bắt buộc:** Luôn truyền cờ `--ignore-errors` trong `yt-dlp` và ưu tiên tự tách phụ đề trực tiếp từ file âm thanh bằng `Whisper CUDA` tại máy.

## ERR-003: Lỗi đứt ngầm công cụ (Bài học MCP iMessage của Allie K. Miller)
- **Triệu chứng:** Công cụ kết nối bên ngoài (ADB thiết bị thật, Proxy, API đăng bài) bị mất kết nối nhưng Agent không kiểm tra mà vẫn báo cáo "Đã hoàn thành".
- **Cách khắc phục bắt buộc:** Mọi kịch bản tự động phải chạy `MCP_Health_Watchdog` kiểm tra trạng thái thực tế của công cụ (`ffmpeg`, `yt-dlp`, cổng mạng, ADB `192.168.1.2`) trước khi thực thi. Nếu thiết bị offline, phải ghi rõ `STANDBY / OFFLINE` và đẩy vào hàng đợi, tuyệt đối không báo cáo ảo.

## ERR-004: Rủi ro dính gậy tài khoản AdMob/AdSense khi test trên thiết bị thật
- **Triệu chứng:** Gắn trực tiếp mã quảng cáo Live (Production) khi đang chạy kiểm thử tự động trên máy Samsung A50 làm Google tính là gian lận nhấp chuột (Invalid Traffic).
- **Cách khắc phục bắt buộc:** Luôn ép dùng bộ mã **Google Test Ad Unit IDs (`ca-app-pub-3940256099942544/...`)** trong suốt quá trình dựng và test. Chỉ thay mã Live khi Sếp bấm duyệt trong `ESCALATION_CHO_SEP_DUYET.json`.
