# Tổng Kết Nâng Cấp Web Portal, NextAI Local Daemon & Đồng Bộ Trạng Thái Thực Thi (01/12/2026)

- **Đơn vị thực hiện:** Phòng Công nghệ & Tự động hóa Realtime (`PHONG-SPCN`)
- **Nhân sự phụ trách:** Hoài Nam (`NV-AI-043`) · Antigravity (`gemini-4-neon-xhigh`)
- **Phạm vi đồng bộ:** `E:\MINHCHAU` (cổng `9999`) và `F:\1\1COMPANY` (cổng `3000`, GitHub `origin/main` đến commit `dd85667`)

## 1. Các hạng mục đã hoàn thành & kiểm chứng trực tiếp (0 lỗi console)
1. **Lightbox xem ảnh liên tiếp & Zoom cận chất:** Prev/Next 0ms + Zoom `50%–350%` + `2x Cận chất` tại kho `BUSINESS DATA` và khung Chat.
2. **Tự động quét danh sách Model từ CLI máy & Định tuyến đúng tuyệt đối:** Quét live `agy models` (20 models: Gemini 4 Neon/Carbon/Hydrogen, Orchestrator, Claude 5.5), `~/.codex/models_cache.json` (10 models: GPT-6.2/6.1/6/5.6), `claude` CLI, `ollama`. Cấm tuyệt đối tự nhảy chéo hãng khi Chủ tịch đã chọn model.
3. **NextAI Local Daemon độc lập (`127.0.0.1:4789`):** Tự vận hành bằng `scripts/nextai-daemon.mjs`, không phụ thuộc Paseo Daemon; hỗ trợ Bật / Tắt / Khởi động lại / Dừng lệnh (`/cancel`) và timeout 6 phút (`360.000ms`) cho các model suy luận sâu.
4. **Chat chạy nền bền vững & Nút Dừng / Hủy:** Chuyển tab hoặc tắt trình duyệt không làm gián đoạn Agent; câu trả lời tự lưu ổ cứng & đẩy lên khi quay lại; mở rộng bộ nhớ hội thoại 14 lượt × 600 ký tự; đổi nút gửi thành `Chất vấn CEO`.
5. **Báo cáo HTML chuẩn căn giữa + Zoom ảnh + Lọc rác JSON:** Khung báo cáo căn giữa `max-width: 980px`, ảnh căn giữa `max-width: 100%` có lightbox Zoom Out/In; ẩn toàn bộ tệp máy `.json`/`.jsonl` (`HR_AGENT_ROSTER_MASTER.json`, watchdogs, chat logs) khỏi danh sách báo cáo; mọi nút `Xem` mở sang tab mới.
6. **Quy chuẩn Giao diện Tối giản (Điều 12 & `MEM-UI-012`):** Nút mặc định nền trắng `#ffffff`, chỉ hiện màu thương hiệu `#135638` khi hover / bấm / active; card khối sáng nền khi di chuột qua.
7. **Đồng bộ 1 nguồn chân lý trạng thái thực thi (`live-execution-state.ts`):** Thống nhất 100% giữa Sổ bộ Nhân sự, Hoạt động (Action) và Bảng phân công Agent — dọn sạch 41 cờ `RUNNING` ảo trên ổ cứng, hiển thị đúng `Chờ chạy tiếp` / `Chờ thực hiện` khi không có tiến trình chạy và `● Đang chạy thực tế` / `WORKING` khi đang thực thi thật.
