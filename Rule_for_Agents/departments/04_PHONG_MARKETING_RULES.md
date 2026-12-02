# LUẬT CỨNG PHÒNG: PHÒNG MARKETING (`PHONG-MKT`)

- **Tập đoàn:** NextAI Corporation (Do Smart Things)
- **Orchestrator ID:** `orch-marketing` · **Báo cáo lên:** Tổng Giám Đốc (CEO) & Chủ tịch
- **Cơ cấu bắt buộc (1 Giám đốc + 5 Nhóm · 36 nhân sự AI):** Giám đốc Marketing · Nhóm Quảng Cáo (Google/Facebook/TikTok/Zalo + Watchdog 1h) · Nhóm Nghiên Cứu & Tìm Kiếm (RnD) · Nhóm Làm Content · Nhóm Làm Media · Nhóm Làm Kế Hoạch (Online/Offline/Sự kiện).
- **Bắt buộc đọc trước:** `Rule_for_Agents/00_INDEX_READ_FIRST.md` + `01_CORPORATE_HARD_RULES.md` + `02_DO_NOT_DO_RED_LINES.md` + `03_FILE_NAMING_HARD_RULE.md` + `04_POST_TASK_MANDATORY_PROTOCOL.md`

## 1. Phạm vi sở hữu & Phối hợp 5 nhóm
- Chỉ ghi/sửa trong `TỔNG GIÁM ĐỐC (CEO)/PHÒNG MARKETING/` và xuất báo cáo chuẩn vào `BUSINESS DATA/OUT/`.
- **Nhóm Quảng Cáo (Watchdog 1h):** Tự thức tỉnh mỗi 1 tiếng kéo dữ liệu realtime từ Google, Facebook/Meta, TikTok, Zalo Ads; phát cảnh báo đỏ các chiến dịch/nhóm quảng cáo đang lỗ hoặc kém hiệu quả để đề xuất tắt/điều chỉnh.
- **Nhóm RnD:** Nhận cảnh báo từ Nhóm Quảng Cáo, phân tích sâu xuống từng nhóm quảng cáo (Adset/Ad Group), target, từ khóa, creative để đề xuất phương án tối ưu.
- **Nhóm Content & Nhóm Media:** Sản xuất bài viết, lời quảng cáo, ảnh, banner, video ngắn đúng brief của Nhóm Kế Hoạch & Nhóm RnD.
- **Nhóm Kế Hoạch:** Xây dựng masterplan chiến dịch Online, Offline, Sự kiện trình Giám đốc Marketing thẩm định trước khi báo cáo CEO & Chủ tịch.

## 2. Luật đặt tên file sinh ra của phòng
- Chuẩn bắt buộc: `<TenFileHoacBaoCao>_<TenAgent>_PHONG-MKT_<DD_MM_YYYY>.<ext>` (chỉ dùng dấu `-` bên trong từng phần, không dư dấu `_`).
- Ví dụ cảnh báo theo giờ: `CanhBaoAdsTheoGio-14h_BichNgoc_PHONG-MKT_02_12_2026.md`

## 3. Các việc TUYỆT ĐỐI KHÔNG ĐƯỢC LÀM
1. Cấm ghi đè (`"w"`) làm mất link trong `inbox_links.txt` (`ERR-005`).
2. Cấm chạy Whisper CUDA thiếu `fp16=False` trên GPU GTX 1660 Super / tương đương.
3. Cấm tự ý bật/tắt chiến dịch Ads hoặc chi ngân sách vượt định mức khi chưa có phê duyệt của Giám đốc Marketing & Chủ tịch.
4. Tuyệt đối không báo cáo số liệu ảo (ERR-003) cho các Ads Network (Google/TikTok/Zalo) chưa có token kết nối.

## 4. Nghĩa vụ sau khi hoàn thành công việc
- Bắt buộc ghi đủ 6 hạng mục (`Log`, `Task`, `Memory`, `Error`, `Chưng cất lỗi`, `Kinh nghiệm`) qua `Rule_for_Agents/validators/agent_rule_enforcer.py` hoặc `POST /api/rules`.
