# 04 — QUY TRÌNH BẮT BUỘC SAU KHI XONG VIỆC (`04_POST_TASK_MANDATORY_PROTOCOL.md`)

> **NGUYÊN TẮC CỨNG:** Một công việc **CHƯA ĐƯỢC TÍNH LÀ HOÀN THÀNH** nếu chỉ xuất kết quả mà không đóng sổ đủ **6 HẠNG MỤC BẮT BUỘC** dưới đây.

---

## 6 HẠNG MỤC BẮT BUỘC GHI NHẬN SAU MỖI CÔNG VIỆC

| STT | Hạng mục | Nơi lưu trữ tập trung & phòng ban | Nội dung bắt buộc phải có |
|---|---|---|---|
| **1** | **`LOG`** (Nhật ký thực thi) | `00-HE-THONG-THONG-TIN-CHUNG/06-KY-UC-VA-KINH-NGHIEM/TASK_EXECUTION_LOGS.jsonl` & `<PHÒNG>/BAO-CAO/POST_TASK_LOGS.jsonl` | Thời gian bắt đầu/kết thúc, Agent thực hiện (`NV-AI-*`), Model AI thực chạy, lệnh/công cụ/MCP đã gọi, đường dẫn file đầu ra chuẩn tên cứng. |
| **2** | **`TASK`** (Cập nhật đầu việc) | `<PHÒNG>/YEU-CAU/agent_tasks.json` (đồng bộ MySQL `agent_tasks`) | Cập nhật chính xác `progress_pct`, `status` (`COMPLETED` / `DELAYED` / `AGENT_ERROR` / `CANNOT_HANDLE`). Nếu lỗi/chậm phải tự bật `reported_to_director = true`. |
| **3** | **`MEMORY`** (Ký ức dài hạn) | `00-HE-THONG-THONG-TIN-CHUNG/06-KY-UC-VA-KINH-NGHIEM/CORPORATE_MEMORY.jsonl` & `<PHÒNG>/BAO-CAO/DEPARTMENT_MEMORY.md` | Ghi ngắn gọn những sự thật, cấu hình, thông số, thói quen hoặc ngữ cảnh mới học được để phiên Agent lần sau đọc lại không phải mò lại từ đầu. |
| **4** | **`ERROR`** (Báo cáo lỗi) | `TASK_EXECUTION_LOGS.jsonl` & `agent_tasks.json` (`issue_reason`) | Ghi trung thực 100% mọi lỗi, cảnh báo, thiếu Token, API timeout đã gặp. Nếu hoàn toàn sạch lỗi ghi rõ `NONE` (tuân thủ `ERR-003`). |
| **5** | **`CHƯNG CẤT LỖI`** (Distill Error) | `00-HE-THONG-THONG-TIN-CHUNG/02-CHUNG-CAT-LOI/errors_registry.json` & `CORPORATE_ERRORS.md` | **Nếu phát sinh lỗi mới có nguy cơ tái diễn:** BẮT BUỘC chưng cất ngay thành mã `ERR-xxx` gồm: Triệu chứng ➔ Nguyên nhân gốc ➔ Rào chắn phòng ngừa để toàn Tập đoàn & các công ty nhân bản sau này không bao giờ mắc lại! |
| **6** | **`KINH NGHIỆM`** (Lessons Learned) | `00-HE-THONG-THONG-TIN-CHUNG/06-KY-UC-VA-KINH-NGHIEM/LESSONS_LEARNED.json` (& nâng cấp lên `PROVEN_PLAYBOOKS.md` khi hiệu quả cao) | Ghi ít nhất 1 bài học thực chiến: cách làm nhanh hơn, ít tốn token hơn, chất lượng cao hơn hoặc lưu ý cần tránh cho lần lặp tiếp theo. |

---

## CÁCH GHI TRỌN BỘ 6 HẠNG MỤC TRONG 1 LỆNH DUY NHẤT

### Cách 1 — Qua công cụ CLI chuẩn (`agent_rule_enforcer.py`)
```bash
python Rule_for_Agents/validators/agent_rule_enforcer.py record-done \
  --dept orch-marketing \
  --agent "NV-AI-013-ThanhTung" \
  --task-id "MKT-T-001" \
  --status COMPLETED \
  --model "google/gemini-2.5-pro" \
  --output-file "BaoCaoKPI_NV-AI-013-ThanhTung_PHONG-MKT_30_11_2026.md" \
  --summary "Đã hoàn tất chạy pipeline 4 kênh và bàn giao dữ liệu." \
  --memory "Kênh YouTube Shorts khung 19:45 có CTR cao hơn 1.4x so với buổi trưa." \
  --error "NONE" \
  --lesson "Luôn tách bước kiểm tra link lỗi trước khi chạy Whisper CUDA để tiết kiệm GPU."
```
*(Nếu có lỗi mới cần chưng cất, bổ sung thêm `--distill-error-title "..." --distill-root-cause "..." --distill-guardrail "..."`, công cụ tự động tạo mã `ERR-xxx` vào kho lỗi chung!)*

### Cách 2 — Qua Web Portal API (`POST /api/rules`)
Gửi `action: "RECORD_POST_TASK"` tới `POST /api/rules` hoặc nhập trực tiếp tại mục **Tri thức & Nhân bản ➔ Luật cứng (Rule_for_Agents)** trên Web Portal.
- Ngoài ra, mỗi khi trạng thái đầu việc được cập nhật trên bảng **Giao việc & Tiến độ** (`PATCH /api/work/tasks/[taskId]`), hệ thống tự động ghi đồng bộ bản ghi hậu kiểm vào `TASK_EXECUTION_LOGS.jsonl` và `CORPORATE_MEMORY.jsonl`.
