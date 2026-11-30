# Báo Cáo Khắc Phục Kiểm Toán Độc Lập Ban Giám Sát (`v5.8`)

- **Đối chiếu báo cáo nguồn:** `BAN GIÁM SÁT & KIỂM SOÁT NỘI BỘ/BAO-CAO/DanhGiaMoHinhNextAI_Codex_PHONG-BGS_30_11_2026.md`
- **Đơn vị thực hiện:** Khối Sản phẩm & Công nghệ (`PHONG-SPCN`)
- **Ngày hoàn thành:** `30_11_2026`

## 1. Bảng khắc phục 6 phát hiện kiểm toán (5 P0 + 1 P1)

| STT | Mức độ | Phát hiện của Ban Giám sát (Codex) | Biện pháp khắc phục đã triển khai trong mã nguồn |
|---|---|---|---|
| **1** | **P0** | Dữ liệu mẫu và trạng thái thực chưa tách rõ (`seedDefaultWorkIfMissing`, KPI 100% không nguồn đo) | Tách rõ `runtime_mode` (`LIVE` vs `DEMO`) tại `corp-service.ts`, `company.config.json`, `company_blueprint_generator.py`. Ở chế độ `LIVE` (bao gồm 100% công ty nhân bản mới), `work-service.ts` khởi tạo mảng rỗng, không sinh task `COMPLETED` mẫu. Gắn cờ `data_origin: LIVE / DEMO_SEED` cho toàn bộ task; chuẩn hóa `group_kpi_master.json` kèm `measurement_source`, `formula`, `verification_state` (`MEASURED` / `NOT_MEASURED`), `evidence_path`. |
| **2** | **P0** | Giao việc trên bảng chưa chứng minh đã thực thi, gắn nhãn "Model thực chạy" vượt bằng chứng | Bổ sung vòng đời `execution_stage` (`QUEUED`, `RUNNING`, `SUCCEEDED`, `FAILED`, `BLOCKED_CAPABILITY`, `CANCELLED`), `run_id`, `requested_model`, `planned_model` (ghi rõ *"Hàng đợi QUEUED · Model dự kiến"*), `executed_model`, `output_artifact_path`, `output_summary`. |
| **3** | **P0** | Health chỉ kiểm tra Key/CLI mà báo `HEALTHY`; Fallback chưa kiểm tra modality và tính độc lập kiểm toán | Tách bạch trạng thái tại `provider-health.ts`: `AVAILABLE`, `CONFIGURED` (có Key, chưa test gọi thật), `CLI_UNVERIFIED` (chỉ có binary CLI, chưa xác minh phiên), `KEY_MISSING`, `TOKEN_EXHAUSTED`, `AUTH_LOGGED_OUT`. Nâng cấp `autonomy-service.ts`: chặn thay thế model text cho tác vụ `image`/`video` và chặn Ban Giám sát (`orch-ban-giam-sat` / `finance_audit`) dùng cùng hãng với CEO — trả về `BLOCKED_CAPABILITY`. |
| **4** | **P0** | `checkChairmanPin()` mở khi thiếu PIN; `/api/blueprint` chưa ép kiểm tra Escalation `APPROVED`; thiếu nút Dừng khẩn | Cưỡng chế chặn mọi thao tác ghi từ xa (`cf-connecting-ip`, `x-forwarded-for`, host khác localhost) khi chưa đặt `CHAIRMAN_ACCESS_PIN` trong `.env.local`. Route `/api/blueprint` (`mode=generate`) bắt buộc kiểm tra phiếu `APPROVED` trong `ESCALATIONS_CHU_TICH.json` (trả HTTP `403` nếu chưa duyệt). Bổ sung **Global Kill-Switch** (`/api/system/killswitch`) khóa ngay toàn bộ lệnh phân công & nhân bản mới. |
| **5** | **P0** | `agent_rule_enforcer.py` bỏ qua JSONL hỏng, không đối chiếu task hoàn thành với 6 hạng mục, trả `ok:true` cả khi không khớp `task_id` | Viết lại `agent_rule_enforcer.py` v5.8: báo riêng trạng thái từng nghĩa vụ (`obligations`), kiểm tra khớp `task_id` thật (hoặc cần `--allow-ad-hoc`), báo mọi dòng JSONL hỏng (`corrupted_jsonl_lines`), đối chiếu 100% task `COMPLETED` / `DIRECTOR_RESOLVED` với `TASK_EXECUTION_LOGS.jsonl` và gắn cờ riêng task `DEMO_SEED`. |
| **6** | **P1** | Ghi file JSON trực tiếp dễ hỏng/ghi đè khi chạy song song | Nâng cấp ghi nguyên tử (`tmp` + `rename` / `os.replace`) đồng bộ trong `corp-service.ts`, `agent_rule_enforcer.py` và `corporate_engine.py`. |

## 2. Hai mục menu mới bổ sung cho Chủ tịch trên Web Portal
1. **Tài nguyên & Yêu cầu (`/api/resources`, `ResourcesPanel.tsx`):**
   - Đo thật RAM trống/tổng, ổ đĩa trống/tổng, CPU cores trực tiếp từ hệ điều hành.
   - Hiển thị kho tài nguyên đang có, đã dùng, **còn lại** (% + thanh tiến độ), trần chi phí ngày & worker song song của 10 phòng ban.
   - Quy trình gửi & phê duyệt **Phiếu yêu cầu thêm tài nguyên** (duyệt tự động cộng vào kho).
2. **Kết quả hoàn thành (`/api/deliverables`, `DeliverablesPanel.tsx`):**
   - Tổng hợp toàn bộ báo cáo, tệp kết quả thật trong `BAO-CAO/`, `SAN-PHAM/`, `PHAN-BIEN/` và các công việc hoàn thành (tách rõ `LIVE thật` vs `DEMO mẫu`, trạng thái đủ 6 hạng mục hậu kiểm).
   - Trình đọc kết quả trực tiếp an toàn trên Web Portal (chặn tuyệt đối path-traversal và `.env*`).
