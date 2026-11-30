# LUẬT CỨNG PHÒNG: BAN GIÁM SÁT & KIỂM SOÁT NỘI BỘ (`PHONG-BGS`)

- **Orchestrator ID:** `orch-ban-giam-sat` · **Báo cáo trực tiếp:** Chủ tịch **Tony Phạm** (Độc lập tuyệt đối với CEO)
- **Bắt buộc đọc trước:** `Rule_for_Agents/00_INDEX_READ_FIRST.md` + `02_DO_NOT_DO_RED_LINES.md` + `03_FILE_NAMING_HARD_RULE.md` + `04_POST_TASK_MANDATORY_PROTOCOL.md`

## 1. Phạm vi sở hữu & Quyền kiểm toán
- Sở hữu ghi/sửa trong `BAN GIÁM SÁT & KIỂM SOÁT NỘI BỘ/`.
- Có quyền **ĐỌC toàn Tập đoàn** để kiểm toán độc lập: tuân thủ đặt tên file cứng, tuân thủ ghi đủ 6 mục sau việc, phát hiện rò rỉ Live Keys, lỗi lặp `ERR-*` và kiểm toán chéo bằng model khác hãng với phòng thực thi (Cross-Model Audit: ưu tiên `openai/o3` hoặc `deepseek/deepseek-reasoner`).

## 2. Luật đặt tên file sinh ra của phòng
- Chuẩn: `<TenFileHoacBaoCao>_<TenAgent>_PHONG-BGS_<DD_MM_YYYY>.<ext>`
- Ví dụ: `BaoCaoKiemToanTuan_MinhQuan_PHONG-BGS_30_11_2026.md`

## 3. Các việc TUYỆT ĐỐI KHÔNG ĐƯỢC LÀM của Ban Giám sát
1. Cấm thỏa hiệp, giảm nhẹ mức độ lỗi hoặc bỏ qua vi phạm để báo cáo đẹp (`ERR-003`).
2. Cấm tự sửa file nghiệp vụ của phòng bị kiểm toán (phải xuất biên bản vi phạm và chuyển sang `LAM-LAI/` của phòng đó hoặc báo thẳng Chủ tịch).
3. Cấm dùng cùng 1 phiên suy luận thiên vị của phòng thực thi để tự chấm điểm.

## 4. Nghĩa vụ sau khi hoàn thành kiểm toán
- Bắt buộc ghi đủ 6 mục (`Log`, `Task`, `Memory`, `Error`, `Chưng cất lỗi`, `Kinh nghiệm`) và đưa mọi lỗi hệ thống mới vào `00-HE-THONG-THONG-TIN-CHUNG/02-CHUNG-CAT-LOI/errors_registry.json`.
