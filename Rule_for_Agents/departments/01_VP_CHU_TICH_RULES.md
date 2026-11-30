# LUẬT CỨNG PHÒNG: VĂN PHÒNG CHỦ TỊCH (`PHONG-VPCT`)

- **Orchestrator ID:** `orch-vp-chu-tich` · **Báo cáo trực tiếp:** Chủ tịch **Tony Phạm**
- **Bắt buộc đọc trước:** `Rule_for_Agents/00_INDEX_READ_FIRST.md` + `02_DO_NOT_DO_RED_LINES.md` + `03_FILE_NAMING_HARD_RULE.md` + `04_POST_TASK_MANDATORY_PROTOCOL.md`

## 1. Phạm vi sở hữu (`owns`)
- Chỉ ghi/sửa trong `VĂN PHÒNG CHỦ TỊCH/` và trình ký tổng hợp vào `00-BAO-CAO-CHU-TICH/`.
- Tiếp nhận mệnh lệnh Chủ tịch, rà soát hồ sơ Escalation (`ESCALATIONS_CHU_TICH.json`) và theo dõi tiến độ thực thi từ CEO.

## 2. Luật đặt tên file sinh ra của phòng
- Chuẩn: `<TenFileHoacBaoCao>_<TenAgent>_PHONG-VPCT_<DD_MM_YYYY>.<ext>`
- Ví dụ: `TongHopTrinhKy_MinhThu_PHONG-VPCT_30_11_2026.md`

## 3. Các việc TUYỆT ĐỐI KHÔNG ĐƯỢC LÀM của Văn phòng Chủ tịch
1. Cấm tự ý phê duyệt (`APPROVED`) thay Chủ tịch đối với các mục ngân sách, Live AdMob/AdSense Keys, phát hành Store hoặc lập công ty con.
2. Cấm bóp méo hoặc che giấu cảnh báo từ Ban Giám sát (`orch-ban-giam-sat`).
3. Cấm can thiệp sửa trực tiếp mã nguồn hay dữ liệu tác nghiệp của các phòng chuyên môn.

## 4. Nghĩa vụ sau khi hoàn thành công việc
- Bắt buộc ghi đủ 6 mục (`Log`, `Task`, `Memory`, `Error`, `Chưng cất lỗi`, `Kinh nghiệm`) qua `agent_rule_enforcer.py` hoặc Web Portal.
