# KHO TRI THỨC & KINH NGHIỆM ĐÃ CHƯNG CẤT (`ACQUIREMENTS.md`)

## ACQ-001: Tại sao mô hình cũ của `E:\1COMPANY\VAN-HANH` chưa tối ưu và cách khắc phục triệt để
- **Vấn đề của mô hình cũ:**
  1. Thư mục `KE-HOACH-CEO` và `NHIEM-VU` đòi hỏi Sếp phải tự ngồi viết từng task nhỏ $\rightarrow$ Khiến Công ty 1 người bị nghẽn cổ chai ở chính người sáng lập.
  2. Tài liệu chuẩn `Development_Workspace_Standard_V2.1` dài tới 4.019 dòng (126 KB), nếu nạp nguyên bản vào mọi lượt chạy sẽ làm tốn Token và loãng sự tập trung của AI.
- **Giải pháp đã nâng cấp (Mô hình Allie K. Miller 34 Agents):**
  1. Tách riêng **Hiến pháp gọn nhẹ (`AGENTS.md` + `goals.md`)** để AI đọc trong 1 giây là hiểu toàn bộ mục tiêu của `yeu cau.txt` và `Task.txt`.
  2. Chuyển sang cơ chế **Trigger + Câu lệnh 3 chữ `"do smart things"`**: Agent **Simon (Chief of Staff)** tự động đọc `yeu cau.txt`, tự đẻ ra nhiệm vụ vào `NHIEM-VU/`, tự giao cho 6 Giám đốc thực thi, tự đưa qua `PHAN-BIEN/` kiểm duyệt, và chỉ trình những quyết định chiến lược vào `KE-HOACH-CEO/ESCALATION_CHO_SEP_DUYET.json`.

## ACQ-002: Công thức Biến Đổi Video Đa Kênh (1 Video Gốc -> 4 Định Dạng Thu Tiền)
- Từ 1 video tải về qua Ingestion Pipeline:
  1. **Video ngắn 9:16 (60–90s) có Sub Việt hóa nổi bật:** Đăng Facebook Reels + YouTube Shorts kéo triệu view.
  2. **Chuỗi bài viết tóm tắt 5 ý chính (Thread):** Đăng lên **Threads** và **X (Twitter)** kèm link dẫn về bài phân tích chi tiết trên Website `NextAI` (thu tiền **Google AdSense**).
  3. **Ghim bình luận (Pinned Comment) tự động:** Chứa link **Affiliate** hoặc link tải **App/Web Game `NextAI`** (thu tiền **Google AdMob** & **Direct Payment**).
