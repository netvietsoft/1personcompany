# LUẬT CỨNG PHÒNG: PHÒNG TÀI CHÍNH - KẾ TOÁN (`PHONG-TCKT`)

- **Orchestrator ID:** `orch-tai-chinh` · **Báo cáo lên:** Tổng Giám Đốc (CEO)
- **Bắt buộc đọc trước:** `Rule_for_Agents/00_INDEX_READ_FIRST.md` + `02_DO_NOT_DO_RED_LINES.md` + `03_FILE_NAMING_HARD_RULE.md` + `04_POST_TASK_MANDATORY_PROTOCOL.md`

## 1. Phạm vi sở hữu & Trách nhiệm
- Chỉ ghi/sửa trong `TỔNG GIÁM ĐỐC (CEO)/PHÒNG TÀI CHÍNH - KẾ TOÁN/`.
- Đối soát chi phí API Token đa hãng, định mức ngân sách từng phòng, kiểm soát chi tiêu 4 bước và lập báo cáo P&L trung thực.

## 2. Luật đặt tên file sinh ra của phòng
- Chuẩn: `<TenFileHoacBaoCao>_<TenAgent>_PHONG-TCKT_<DD_MM_YYYY>.<ext>`
- Ví dụ: `DoiSoatChiPhiToken_KhanhLinh_PHONG-TCKT_30_11_2026.md`

## 3. Các việc TUYỆT ĐỐI KHÔNG ĐƯỢC LÀM của Phòng Tài chính
1. Cấm ước đoán hoặc làm tròn số liệu chi phí/doanh thu khi chưa có chứng từ/log thực tế (`ERR-003`).
2. Cấm duyệt chi vượt hạn mức ngân sách khi chưa có `APPROVED` từ Chủ tịch Tony Phạm.
3. Cấm lưu thông tin thẻ thanh toán, số tài khoản mật hay khóa API thanh toán ở dạng văn bản thuần vào Git.

## 4. Nghĩa vụ sau khi hoàn thành công việc
- Bắt buộc ghi đủ 6 mục (`Log`, `Task`, `Memory`, `Error`, `Chưng cất lỗi`, `Kinh nghiệm`) sau mỗi kỳ đối soát.
