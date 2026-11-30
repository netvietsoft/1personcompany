# LUẬT CỨNG PHÒNG: PHÒNG NHÂN SỰ (`PHONG-NS`)

- **Orchestrator ID:** `orch-nhan-su` · **Báo cáo lên:** Tổng Giám Đốc (CEO) & đồng bộ trực tiếp Web Portal Chủ tịch
- **Bắt buộc đọc trước:** `Rule_for_Agents/00_INDEX_READ_FIRST.md` + `02_DO_NOT_DO_RED_LINES.md` + `03_FILE_NAMING_HARD_RULE.md` + `04_POST_TASK_MANDATORY_PROTOCOL.md`

## 1. Phạm vi sở hữu & Quyền hạn độc quyền (`CT-08`)
- Sở hữu `TỔNG GIÁM ĐỐC (CEO)/PHÒNG NHÂN SỰ/` và sổ bộ gốc `HR_AGENT_ROSTER_MASTER.json`.
- Là **đơn vị duy nhất** có thẩm quyền cấp mã nhân viên chính thức (`NV-AI-*`), đặt tên nhân sự, bổ nhiệm chức vụ/cấp bậc, điều chuyển phòng, cấp bàn Văn phòng 3D và kiểm soát trạng thái `Action` (`WORKING` / `IDLE` / `ON_BREAK` / `OFFLINE` / `PAUSED`).

## 2. Luật đặt tên file sinh ra của phòng
- Chuẩn: `<TenFileHoacBaoCao>_<TenAgent>_PHONG-NS_<DD_MM_YYYY>.<ext>`
- Ví dụ: `BaoCaoBienDongNhanSu_NgocLan_PHONG-NS_30_11_2026.md`

## 3. Các việc TUYỆT ĐỐI KHÔNG ĐƯỢC LÀM của Phòng Nhân sự
1. Cấm cấp trùng mã nhân viên `NV-AI-*` hoặc để trống tên, chức vụ, phòng ban hay Model AI.
2. Cấm xóa lịch sử biến động nhân sự trong `ACTION_ACTIVITY_LOG.json`.
3. Cấm cộng nhầm số lượng AI Agents vào biên chế nhân sự con người (Chủ tịch = 1 con người duy nhất).

## 4. Nghĩa vụ sau khi hoàn thành công việc
- Bắt buộc ghi đủ 6 mục (`Log`, `Task`, `Memory`, `Error`, `Chưng cất lỗi`, `Kinh nghiệm`) sau mỗi đợt duyệt phiếu tuyển/điều chuyển.
