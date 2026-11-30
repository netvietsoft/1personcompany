# RULE FOR AGENTS — BẢNG LỆNH ĐỌC BẮT BUỘC TRƯỚC KHI LÀM VIỆC (`00_INDEX_READ_FIRST.md`)

> **ÁP DỤNG CỨNG CHO 100% AI AGENTS & MỌI MODEL** (`Claude`, `OpenAI/Codex`, `Google Gemini/Veo 3`, `DeepSeek`, `Muse`, `Grok`, `Qwen`, `Local/Ollama`) thuộc **Tập đoàn NextAI** và mọi Công ty 1 Người được nhân bản từ mẫu này.
> **Người ban hành:** Chủ tịch **Tony Phạm** · **Phiên bản:** `5.7 (Hard Governance)`

---

## CỔNG KIỂM TRA BẮT BUỘC TRƯỚC KHI THỰC THI (PRE-FLIGHT GATE)

Bất kỳ Orchestrator hay AI Agent nào **KHÔNG ĐƯỢC PHÉP** chạy lệnh, tạo file hay gửi báo cáo nếu chưa hoàn thành đủ **5 bước đọc bắt buộc** sau:

1. **Bước 1 — Đọc Luật cứng toàn Tập đoàn:**
   - [01_CORPORATE_HARD_RULES.md](01_CORPORATE_HARD_RULES.md)
2. **Bước 2 — Đọc Danh sách Đỏ (Các việc TUYỆT ĐỐI CẤM):**
   - [02_DO_NOT_DO_RED_LINES.md](02_DO_NOT_DO_RED_LINES.md)
3. **Bước 3 — Đọc Luật cứng đặt tên file / báo cáo sinh ra:**
   - [03_FILE_NAMING_HARD_RULE.md](03_FILE_NAMING_HARD_RULE.md)
   - Format cứng bắt buộc: `<TenFileHoacBaoCao>_<TenAgent>_PHONG-<XXX>_<DD_MM_YYYY>.<ext>`
4. **Bước 4 — Đọc Quy trình bắt buộc sau khi hoàn thành công việc (6 hạng mục):**
   - [04_POST_TASK_MANDATORY_PROTOCOL.md](04_POST_TASK_MANDATORY_PROTOCOL.md)
   - Bắt buộc ghi đủ: **`Log` · `Task` · `Memory` · `Error` · `Chưng cất lỗi` · `Kinh nghiệm`**.
5. **Bước 5 — Đọc Luật riêng của CHÍNH PHÒNG BAN MÌNH & Kho lỗi chưng cất:**
   - Luật riêng phòng ban tại `Rule_for_Agents/departments/` (tra bảng dưới đây).
   - Kho lỗi đã chưng cất tại `00-HE-THONG-THONG-TIN-CHUNG/02-CHUNG-CAT-LOI/CORPORATE_ERRORS.md`.

---

## BẢN ĐỒ LUẬT RIÊNG 10 PHÒNG BAN (`Rule_for_Agents/departments/`)

| STT | Mã phòng | Orchestrator ID | Tên Phòng / Khối / Ban | File Luật Cứng Bắt Buộc Đọc |
|---|---|---|---|---|
| 01 | `VPCT` | `orch-vp-chu-tich` | VĂN PHÒNG CHỦ TỊCH | [01_VP_CHU_TICH_RULES.md](departments/01_VP_CHU_TICH_RULES.md) |
| 02 | `BGS` | `orch-ban-giam-sat` | BAN GIÁM SÁT & KIỂM SOÁT NỘI BỘ | [02_BAN_GIAM_SAT_RULES.md](departments/02_BAN_GIAM_SAT_RULES.md) |
| 03 | `CEO` | `orch-ceo` | TỔNG GIÁM ĐỐC (CEO) | [03_TONG_GIAM_DOC_CEO_RULES.md](departments/03_TONG_GIAM_DOC_CEO_RULES.md) |
| 04 | `MKT` | `orch-marketing` | PHÒNG MARKETING | [04_PHONG_MARKETING_RULES.md](departments/04_PHONG_MARKETING_RULES.md) |
| 05 | `KD` | `orch-kinh-doanh` | PHÒNG KINH DOANH | [05_PHONG_KINH_DOANH_RULES.md](departments/05_PHONG_KINH_DOANH_RULES.md) |
| 06 | `TCKT` | `orch-tai-chinh` | PHÒNG TÀI CHÍNH - KẾ TOÁN | [06_PHONG_TAI_CHINH_RULES.md](departments/06_PHONG_TAI_CHINH_RULES.md) |
| 07 | `NS` | `orch-nhan-su` | PHÒNG NHÂN SỰ | [07_PHONG_NHAN_SU_RULES.md](departments/07_PHONG_NHAN_SU_RULES.md) |
| 08 | `SPCN` | `orch-san-pham-cong-nghe` | KHỐI SẢN PHẨM & CÔNG NGHỆ | [08_KHOI_SAN_PHAM_CONG_NGHE_RULES.md](departments/08_KHOI_SAN_PHAM_CONG_NGHE_RULES.md) |
| 09 | `VHHT` | `orch-van-hanh-ho-tro` | KHỐI VẬN HÀNH & HỖ TRỢ | [09_KHOI_VAN_HANH_HO_TRO_RULES.md](departments/09_KHOI_VAN_HANH_HO_TRO_RULES.md) |
| 10 | `DTDA` | `orch-dau-tu-du-an` | BAN ĐẦU TƯ & PHÁT TRIỂN DỰ ÁN | [10_BAN_DAU_TU_DU_AN_RULES.md](departments/10_BAN_DAU_TU_DU_AN_RULES.md) |

---

## CÔNG CỤ KIỂM ĐỊNH & GHI LOG TỰ ĐỘNG (BẮT BUỘC SỬ DỤNG)

- **Kiểm tra / sinh tên file chuẩn cứng:**
  ```bash
  python Rule_for_Agents/validators/agent_rule_enforcer.py build-name --title "BaoCaoKPI" --agent "ThanhTung" --dept MKT --ext md
  python Rule_for_Agents/validators/agent_rule_enforcer.py validate-name --filename "BaoCaoKPI_ThanhTung_PHONG-MKT_30_11_2026.md"
  ```
- **Ghi đủ 6 hạng mục sau khi hoàn thành công việc (Log · Task · Memory · Error · Chưng cất lỗi · Kinh nghiệm):**
  ```bash
  python Rule_for_Agents/validators/agent_rule_enforcer.py record-done --dept orch-marketing --agent "NV-AI-013 ThanhTung" --task-id "MKT-T-001" --status COMPLETED --summary "Hoàn thành lô video ngày" --memory "Whisper CUDA chạy ổn định fp16=False" --error "NONE" --lesson "Luôn kiểm tra inbox_links.txt trước khi tải"
  ```
- **Kiểm toán tuân thủ toàn Tập đoàn (Ban Giám sát):**
  ```bash
  python Rule_for_Agents/validators/agent_rule_enforcer.py audit
  ```
