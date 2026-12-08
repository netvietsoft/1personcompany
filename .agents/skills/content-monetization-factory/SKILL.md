---
name: content-monetization-factory
description: Sản xuất, bản địa hóa và đóng gói nội dung có quyền sử dụng cho kênh được ủy quyền, kiểm soát provenance, chất lượng, chi phí và phạm vi xuất bản.
---

# Content Automation & Monetization Factory

Áp dụng khi được giao nội dung, phụ đề, lồng tiếng, media pack hoặc kế hoạch phân phối. Đọc AGENTS.md, COMPANY_RULES.md, CONFIG/paths.json, brief và quyền nguồn/kênh. NETVIET là chủ quản; NextAI là thương hiệu sản phẩm.

## Đầu vào

- Nhận input đã giao qua COMPANY_INPUT hoặc project/task record. Inbox URL lịch sử không tự cấp quyền tải hay xuất bản.
- Ghi source ID, URL/path/version, license/consent/quyền sử dụng, purpose, classification và output yêu cầu.
- Chọn host/tool/model và tài khoản trong tài nguyên được cấp. Secrets nằm ngoài prompt, log, RAG và artifact. Không dùng proxy/session/tài khoản để vượt quyền hoặc giới hạn nền tảng.
- Thiếu điều kiện bắt buộc thì ghi blocker có owner và lịch kiểm tra lại; tiếp tục việc độc lập đủ điều kiện.

## Quy trình

1. Tiếp nhận nguồn được phép: dùng connector/API/công cụ đã xác minh; tôn trọng quota, backoff và lỗi từng item. Không biến batch lỗi thành thành công chung.
2. Biên tập và bản địa hóa: dùng FFmpeg/công cụ xác định cho phần xử lý lặp lại, speech-to-text phù hợp cho phụ đề. Kiểm tra duration, resolution, audio, timing, ngôn ngữ và giới hạn nội dung. Với cấu hình Whisper/GTX 1660 Ti đã ghi trong tri thức lỗi, đối chiếu bài học fp16=False; không áp thông số phần cứng cũ cho mọi host.
3. Media có quyền: crop, màu, tốc độ, overlay và metadata phục vụ yêu cầu biên tập/kỹ thuật có cơ sở. Giữ license/attribution. Không đặt mục tiêu né nhận diện bản quyền hoặc coi đổi hash là có quyền sử dụng.
4. Đóng gói theo brief: video/media, caption, phụ đề, thumbnail, metadata và lịch đề xuất cho kênh được yêu cầu. Không bắt task một kênh tạo đủ bốn kênh. Gói đăng là DRAFT/SUBMITTED tới khi qua gate và có quyền phân phối.
5. Monetization: CTA/affiliate/paywall đúng ngữ cảnh và quyền chương trình; doanh thu dự báo phải mang nhãn giả thuyết. Dev/QA dùng môi trường test; hành động live và chi tiêu theo policy/phê duyệt đã cấp.
6. Nghiệm thu: kiểm tra file thực, quyền nguồn và chất lượng; lưu manifest/hash, evidence, known issues và chi phí đo được. Giao reviewer độc lập qua critic-qa-gate. Output lưu theo task contract, chưa tự trở thành FINAL.

LLM dùng cho lập kế hoạch, suy luận ngôn ngữ và review thích hợp. Không dùng helper legacy có mục tiêu né bản quyền hoặc generator báo cáo tổng hợp trên dữ liệu thật. Đọc/review helper trước dùng; tên hàm không chứng minh phù hợp policy.

## Cấu hình và trạng thái

Đường dẫn lấy từ CONFIG/paths.json, không hardcode ổ đĩa hoặc IP/mã ghép thiết bị. Kiểm tra chỉ đọc từ workspace root:

    python -B SYSTEM/WORKSPACE_CONFIG/workspace_status.py --json

Lệnh không ingestion, QA hay đăng bài. Thiếu quyền/công cụ là BLOCKED; chưa chạy là NOT_RUN. Không dùng mock hoặc terminal text để báo đã xuất bản. Xác minh CLI/help trước gọi ao; không gửi bài/thông báo ngoài scope được giao.
