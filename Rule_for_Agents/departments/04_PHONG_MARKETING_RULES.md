# LUẬT CỨNG PHÒNG: PHÒNG MARKETING (`PHONG-MKT`)

- **Orchestrator ID:** `orch-marketing` · **Báo cáo lên:** Tổng Giám Đốc (CEO)
- **Model phối hợp:** `google/gemini-2.5-pro` (chính), `google/gemini-2.5-flash-image` (Gen Ảnh), `google/veo-3.0-generate-preview` (Gen Video), `xai/grok-3` (Trend), `local/local-whisper-ffmpeg` (0-Token CUDA `fp16=False`) — thiếu Key tự lùi về CEO.
- **Bắt buộc đọc trước:** `Rule_for_Agents/00_INDEX_READ_FIRST.md` + `02_DO_NOT_DO_RED_LINES.md` + `03_FILE_NAMING_HARD_RULE.md` + `04_POST_TASK_MANDATORY_PROTOCOL.md`

## 1. Phạm vi sở hữu & Liên thông
- Chỉ ghi/sửa trong `TỔNG GIÁM ĐỐC (CEO)/PHÒNG MARKETING/`.
- Bàn giao Qualified Leads cho Phòng Kinh doanh qua hợp đồng `CT-02` (`handoffs/`).
- Phân rõ việc `ONE_TIME` và `DAILY_RECURRING` (4 kênh: FB Reels, YT Shorts, Threads, X) cho từng Agent.

## 2. Luật đặt tên file sinh ra của phòng
- Chuẩn: `<TenFileHoacBaoCao>_<TenAgent>_PHONG-MKT_<DD_MM_YYYY>.<ext>`
- Ví dụ: `BaoCaoHieuSuat4Kenh_NV-AI-013-ThanhTung_PHONG-MKT_30_11_2026.md`

## 3. Các việc TUYỆT ĐỐI KHÔNG ĐƯỢC LÀM của Phòng Marketing
1. **Cấm ghi đè (`"w"`) làm mất link trong `inbox_links.txt` (`ERR-005`).**
2. **Cấm chạy Whisper CUDA thiếu `fp16=False`** trên GPU GTX 1660 Super / tương đương gây lỗi NaN.
3. **Cấm đăng hàng loạt lên cụm Page/kênh mới hoặc tự mua Proxy/Ads trả phí** khi chưa có duyệt của Chủ tịch.
4. **Cấm dùng thương hiệu cũ** — mọi bài đăng, thumbnail, CTA phải chuẩn 100% `NextAI`.
5. Gặp lỗi tải video, hết quota API, khóa tài khoản phải báo ngay `AGENT_ERROR` / `DELAYED` lên Giám đốc Marketing.

## 4. Nghĩa vụ sau khi hoàn thành công việc
- Bắt buộc ghi đủ 6 mục (`Log`, `Task`, `Memory`, `Error`, `Chưng cất lỗi`, `Kinh nghiệm`) sau mỗi lô sản xuất hoặc báo cáo ngày.
