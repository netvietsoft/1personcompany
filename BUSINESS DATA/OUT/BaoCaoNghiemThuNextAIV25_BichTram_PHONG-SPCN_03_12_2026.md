# Báo cáo Nghiệm thu Đóng 100% Khuyến nghị Tái kiểm NextAI v2.5 (Marketing Watchdog · Runtime · Org/HR)

- **Ngày nghiệm thu:** `03/12/2026`
- **Phòng phụ trách thực thi:** `PHONG-SPCN` (Khối Sản Phẩm & Công Nghệ — `BichTram` · `NV-AI-020`)
- **Báo cáo nguồn đối chiếu:**
  - `BAN GIÁM SÁT & KIỂM SOÁT NỘI BỘ/BAO-CAO/TaiKiemNextAIMarketingVaRuntime_Codex_PHONG-BGS_03_12_2026.md` (9 phát hiện: 6 P1 + 3 P2)
  - `BAN GIÁM SÁT & KIỂM SOÁT NỘI BỘ/BAO-CAO/TaiKiemNextAIRuntimeV24_Codex_PHONG-BGS_02_12_2026.md` (4 điểm gia cố tĩnh còn lại)
- **Kết luận Phúc thẩm Độc lập (Red-Team vòng 3):** **`VERDICT: PASS`** (`0 CRITICAL · 0 HIGH · 0 MEDIUM · 0 LOW`; đóng tổng cộng 18/18 phát hiện qua 2 vòng phản biện nội bộ).
- **Kết quả kiểm thử tự động:** `npx tsc --noEmit` (`exit 0`) · `npm run test:runtime` (**`55/55 PASS`**, `0 fail`, `0 skipped`, `0 cancelled`) · `next build` (`exit 0`) trên cả `F:\1\1COMPANY` và `E:\MINHCHAU`.

---

## 1. Bảng Đóng 9 Phát hiện Tái kiểm 03/12/2026 (6 P1 + 3 P2)

| # | Hạng mục & Mức độ | Trạng thái | Biện pháp xử lý đã triển khai | Kiểm chứng tự động |
|---|---|---|---|---|
| 1 | **P1 — Watchdog POS/Google cộng trùng doanh thu** | **ĐÃ ĐÓNG** | Khử trùng lặp đơn theo `order_id`, tách riêng `pos_store_summary` toàn cửa hàng khỏi số liệu Meta; chỉ đơn khớp `ad_id` Meta (loại trừ nguồn `google`/`tiktok`/`zalo`) mới quy về Meta Ads (`src/lib/ads-watchdog-service.ts`). | `V25-01` + đối chiếu live MINHCHAU (`7` đơn Meta + `3` đơn khác = `10` đơn xác nhận / `11,219,000 đ`). |
| 2 | **P1 — Watchdog cộng đúp `total_loss_spend_vnd` giữa Campaign & Adset** | **ĐÃ ĐÓNG** | Thêm `computeDeduplicatedLossSpendVnd(alerts)` tính chi phí lỗ theo **1 cấp phân cấp duy nhất** cho mỗi `(network, campaign_id)` (`loss_spend_deduplication_mode = "SINGLE_HIERARCHY_DEDUPED"`). | `V25-01` (`700,000 đ` thay vì `1,400,000 đ`). |
| 3 | **P1 — Watchdog sự cố `503` (1/4, 4/4 & Meta `503` từng phần)** | **ĐÃ ĐÓNG** | Lưu `last_success_by_network`, xuất `data_coverage` (`safe_to_evaluate_all` chỉ `true` khi 4/4 kết nối), bảo toàn cảnh báo `OPEN` từ phiên trước kèm khử trùng theo khóa thực thể khi lỗi liên tiếp (`V25-R2-MED-01`), đánh `API_ERROR` khi Meta lỗi từng phần campaign/adset (`V25-HIGH-05`), tuyệt đối không kết luận "trong ngưỡng an toàn". | `V25-01` + `V25-06`. |
| 4 | **P2 — Watchdog đè file báo cáo khi chạy nhiều lần trong cùng 1 giờ** | **ĐÃ ĐÓNG** | Nhúng `runSuffix` duy nhất vào tên tệp theo luật cứng: `CanhBaoAdsTheoGio-<H>h-<runSuffix>_<TenAgent>_PHONG-MKT_<DD_MM_YYYY>.md`. | `V25-01` + thực tế sinh tệp `CanhBaoAdsTheoGio-10h-ITHB814_...` & `CanhBaoAdsTheoGio-10h-J045C72_...`. |
| 5 | **P1 — Verifier cắt ngắn test bằng `fastUnit` & thiếu kiểm tra cú pháp JS thuần** | **ĐÃ ĐÓNG** | Bỏ nhánh tắt `fastUnit`, tự động phát hiện và chạy toàn bộ `*.test.{mjs,js,cjs}` trong workspace, kiểm tra cú pháp JS đệ quy (`collectJsFilesRecursive`), chặn đọc đĩa ngoài workspace bằng `node --permission` (`V25-MED-03`), lọc sạch biến môi trường bí mật & `NODE_TEST_CONTEXT`, fail-closed khi 0 test chạy, tự làm mới cả `primary_report` + `verification_log` và đánh `superseded_by_epoch` cho bản cũ khi cây mã thay đổi (`V25-HIGH-03`, `V25-R2-MED-02`). | `V25-02` + `V25-06`. |
| 6 | **P1 — Cắt cụt nội dung bàn giao worker còn 400 ký tự** | **ĐÃ ĐÓNG** | `runtime-coordinator.mjs` ghi trọn vẹn `job.result_text` nguyên bản + SHA-256 ra `00-BAO-CAO-CHU-TICH/.runtime-outputs/<safeRunId>.txt` (fail-closed nếu ghi lỗi); `runtime-verifier.mjs` xác thực đường dẫn nằm gọn trong `.runtime-outputs` (`V25-HIGH-02`), đối chiếu SHA-256 và nhúng đầy đủ nội dung UTF-8 vào `primary_report`. | `V25-03` (1.239 ký tự Unicode đa dòng nguyên vẹn qua Backup/Restore) + `V25-06`. |
| 7 | **P1 — Backup/Restore full thiếu kiểm tra đủ artifact DB theo dõi** | **ĐÃ ĐÓNG** | `auditRequiredArtifactsAgainstDisk` trong `runtime-backup-restore.mjs` rà soát mọi dòng `runtime_artifacts` đang hiệu lực (kiểm tra đường dẫn, `sha256` 64-hex, symlink, tồn tại tệp, băm nội dung) ở cả trước & sau copy/swap (`anti-TOCTOU`), dọn dẹp thư mục lỗi và trả `ok: false, complete: false, exit 1`. | `V25-04` + `V25-06`. |
| 8 | **P2 — Lưu phòng ban ghi đè `AGENTS.md` & link sai `PHONG_MKT_RULES.md`** | **ĐÃ ĐÓNG** | `org-management-service.ts` giữ nguyên tệp luật chuẩn `04_PHONG_MARKETING_RULES.md` / `09_PHONG_MARKETING_RULES.md`, bảo toàn toàn bộ mục quản trị 5 nhóm & Watchdog trong `AGENTS.md` khi sửa/lưu phòng ban, cập nhật tên/model đúng chỗ mà không tạo file luật trùng. | `V25-05`. |
| 9 | **P2 — Xác định Trưởng nhóm Media phụ thuộc thứ tự & HR không kế thừa `requested_team`** | **ĐÃ ĐÓNG** | Gắn `teams_structure[].lead_agent_id` và `team_id` tường minh trên cả 2 cụm (`1COMPANY -> MKT-AG-021 Thành Đạt`, `MINHCHAU -> MKT-AG-002 Hương Giang`), kiểm tra độc lập thứ tự mảng; `HrRequisition` lưu và tự động kế thừa `requested_team` khi `FULFILL`, đồng thời cấp mã `AG` đơn điệu `max + 1` chống trùng sau khi xóa (`V25-HIGH-06`). | `V25-05` + `V25-06`. |

---

## 2. Bốn Hạng mục Gia cố Tĩnh v2.4 Đã Đóng

1. **Cửa sổ crash Idempotency (`work-service.ts`, `work/department/[id]/route.ts`, `work/ceo/route.ts`):** Chống trùng đầu việc bằng `source_idempotency_key` bên trong khóa tệp trên cả tạo tác vụ phòng ban, yêu cầu Chủ tịch (gồm cả tác vụ đổ tầng `auto_cascade_to_agents`, `V25-R2-LOW-02`), và phân công CEO (`V25-MED-02`).
2. **Duyệt tay theo khóa phiên bản UI & tăng `record_version` (`RuntimeCoordinatorV2Panel.tsx`, `event-projector.ts`, `runtime-coordinator.mjs`):** Checkbox duyệt tay gắn khóa `${runId}:${catalogSha}:${checkName}` tránh dính trạng thái cũ; projection tự tăng `task.record_version` và chọn `primary_report` hợp lệ mới nhất.
3. **Cách ly tiến trình test con & tái kiểm tra khi cây mã thay đổi (`runtime-verifier.mjs`, `runtime-coordinator.mjs`):** Lọc sạch `NEXTAI_*`/secrets, chạy sandbox `--permission` chặn đọc `RUNTIME_ATTESTATION.key` trên đĩa, và nhận diện `TIMELINE_EPOCH_REPLACED` (`V25-HIGH-04`).
4. **Phục hồi `CANCEL_REQUESTED` khi khởi động lại Daemon (`nextai-daemon.mjs`):** Lưu `job.pid` thực tế tại toàn bộ 5 điểm khởi tạo tiến trình (`AgyWarmHost`, `execAgy`, `execCodex`, `execClaude`), xóa `job.pid = null` khi thoát, và kiểm tra/kết thúc PID mồ côi trước khi chuyển `CANCELLED` lúc boot (`V25-R2-LOW-01`).

---

## 3. Đối chiếu Live Read-Only Kênh Thực tế (`MINHCHAU :9999` · `03/12/2026`)

| Chỉ số đối chiếu | Watchdog v2.5 (`10:21:48 ICT`) | Truy vấn độc lập API gốc (`10:23:45 ICT`) | Kết luận |
|---|---:|---:|---|
| Số tài khoản Meta kết nối | `2` | `2` | Khớp 100% |
| Chiến dịch / Nhóm QC Meta | `28` / `28` | `28` / `28` | Khớp 100% |
| Chi tiêu Meta hôm nay (VND) | `3,025,112` | `3,058,174` *(+33,062 đ phát sinh sống sau 2 phút)* | Khớp live |
| Đơn / Doanh thu Meta Pixel | `9` đơn · `10,419,000 đ` | `9` đơn · `10,419,000 đ` | Khớp 100% |
| Đơn duy nhất Pancake POS (khử trùng `order_id`) | `23` | `23` | Khớp 100% |
| Đơn xác nhận POS toàn shop (`pos_store_summary`) | `10` đơn · `11,219,000 đ` | Doanh thu không hủy: `11,219,000 đ` | Khớp 100% |
| Phân tách nguồn POS (Meta vs Nguồn khác) | `7` đơn Meta (`7,839,000 đ`) + `3` đơn khác (`3,380,000 đ`) | Tổng = `10` đơn · `11,219,000 đ` (không cộng trùng vào Meta) | Khớp 100% |
| Độ phủ kênh (`data_coverage`) | `PARTIAL_CONNECTED` (`1/4` · `25%` · `safe_to_evaluate_all: false`) | Google/TikTok/Zalo chưa cấu hình (`NEEDS_TOKEN`) | Trung thực `ERR-003` |
| Tệp báo cáo giờ vừa sinh | `CanhBaoAdsTheoGio-10h-J045C72_BichNgoc_PHONG-MKT_03_12_2026.md` | Khớp chuẩn đặt tên cứng & có hậu tố chống ghi đè | Đạt |
| Trưởng nhóm Media (`1COMPANY` / `MINHCHAU`) | `MKT-AG-021 Thành Đạt` / `MKT-AG-002 Hương Giang` | Khớp tường minh `teams_structure[].lead_agent_id` | Đạt |

---

## 4. Đồng bộ Đa Cụm & Sức khỏe Hệ thống

- **Đồng bộ mã nguồn `web-portal` (`F:\1\1COMPANY` -> `E:\MINHCHAU`):** `16/16` tệp khớp SHA-256 tuyệt đối (`MISMATCH = 0`).
- **Trạng thái 6 dịch vụ sau build & restart:**
  - `1COMPANY`: Daemon `:4791`, Coordinator `:4792` (`/ready?require_backends=1` -> `HTTP 200, ready: true`), Web Portal `:3000` (`POST /api/sync` -> `HTTP 200, ok: true`).
  - `MINHCHAU`: Daemon `:4789`, Coordinator `:4790` (`/ready?require_backends=1` -> `HTTP 200, ready: true`), Web Portal `:9999` (`POST /api/sync` -> `HTTP 200, ok: true`).
