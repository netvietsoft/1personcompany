# Báo cáo Nghiệm thu Đóng 100% Khuyến nghị Tái kiểm NextAI v2.6 (Backup/Restore · Verifier · Watchdog · HR Sync)

- **Ngày nghiệm thu:** `03/12/2026`
- **Phòng phụ trách thực thi:** `PHONG-SPCN` (Khối Sản Phẩm & Công Nghệ — `BichTram` · `NV-AI-020`)
- **Báo cáo nguồn đối chiếu:** `BAN GIÁM SÁT & KIỂM SOÁT NỘI BỘ/BAO-CAO/TaiKiemNextAIV25_Codex_PHONG-BGS_03_12_2026.md` & `BangChungTaiKiemNextAIV25_Codex_PHONG-BGS_03_12_2026.json` (7 phát hiện đo được: 5 P1 + 2 P2).
- **Kết luận Phúc thẩm Độc lập (Red-Team vòng 3):** **`VERDICT: PASS`** (`0 CRITICAL · 0 HIGH · 0 MEDIUM · 0 LOW`; đóng tổng cộng 22/22 phát hiện qua 2 vòng phản biện nội bộ: Round 1 `1 CRIT · 9 HIGH · 4 MED · 2 LOW`, Round 2 `2 HIGH · 1 MED · 3 LOW`).
- **Kết quả kiểm thử tự động & build:**
  - `F:\1\1COMPANY` (repo Git chính): `npx tsc --noEmit` (`exit 0`) · `npm run test:runtime` (**`60/60 PASS`**, `0 fail`, `0 skipped`, `0 cancelled`) · `next build` (`exit 0`) · stress probe stdin-nonce `--permission` (**`15/15 PASS`**).
  - `E:\MINHCHAU` (cụm vận hành thực, không có `.git`): `npx tsc --noEmit` (`exit 0`) · `next build` (`exit 0`) · `npm run test:runtime` (`59/60 PASS`: toàn bộ `V26-01..V26-05` `5/5 PASS`, `unit-1..3` `3/3 PASS`; duy nhất `V24-03` kiểm tra `commit_sha` vốn yêu cầu kho `.git`).

---

## 1. Bảng Đóng 7 Phát hiện Tái kiểm v2.5 -> v2.6 (5 P1 + 2 P2)

| # | Hạng mục & Mức độ | Trạng thái | Biện pháp xử lý & Gia cố Red-Team đã triển khai | Kiểm chứng tự động |
|---|---|---|---|---|
| 1 | **P1 #1 — Backup thất bại xóa sạch bản backup tốt cũ trong `outDir` tái sử dụng** | **ĐÃ ĐÓNG** | Cô lập toàn bộ quá trình sao lưu vào thư mục staging anh em (`.nextai_backup_staging_*`), chỉ xuất bản nguyên tử (`atomic swap`) khi đạt 100% kiểm tra toàn vẹn; lỗi là dọn staging và giữ nguyên từng byte bản cũ + ghi chú vận hành. Chặn ghi đè thư mục chứa dữ liệu mà thiếu `--allow-overwrite`, bảo vệ toàn bộ thư mục tập đoàn & phòng ban (kể cả phòng cấp gốc như `KHỐI SẢN PHẨM & CÔNG NGHỆ`), dùng `lstat` chặn dangling symlink, cho phép đường dẫn mặc định `<root>/00-BAO-CAO-CHU-TICH/web-portal/backups/<snapshotLeaf>` (`scripts/runtime-backup-restore.mjs`). | `V26-01` + `V26-05`. |
| 2 | **P1 #2 — Verifier bỏ sót test TypeScript (`*.test.ts`) và bộ test khai báo trong `package.json`** | **ĐÃ ĐÓNG** | Tự động biên dịch & chạy test TypeScript (`*.test.{ts,tsx,mts,cts}`, `*.spec.*`) trong thư mục tạm cô lập cùng test JS/MJS/CJS dưới sandbox `node --permission`; chỉ dùng `tsc` nội bộ tin cậy (`PORTAL_ROOT/node_modules/typescript/bin/tsc`, cấm RCE từ workspace `node_modules`), ép `noCheck: false` & `files` đầy đủ, phân tích `package.json` `scripts.test` (mở rộng glob an toàn như `tests/*.mjs`, chặn runner không hỗ trợ như `vitest`/`jest` và lệnh ghép `&&`, chặn giả mạo `name`). Cấp `nonce` 16-byte ngẫu nhiên qua `stdin` kết hợp `rawWriteSync`/`rawExit` đóng băng trong IIFE chống trộm nonce & đánh tráo `stdout`/`exitCode` (`scripts/runtime-verifier.mjs`). | `V26-02` + `V26-05` + `15/15` stress probe. |
| 3 | **P1 #3 — Watchdog vẫn khuyến nghị `SCALE_UP` khi Pancake POS báo đơn đã hủy/hoàn** | **ĐÃ ĐÓNG** | Tách riêng số liệu Meta Pixel (`meta_pixel_orders`/`revenue_vnd`) với POS xác nhận thuần (trừ cả đơn hủy `status=6` và đơn hoàn `status=4/5/15`), lan truyền xung đột cấp chiến dịch xuống nhóm QC chưa khớp, gắn `pos_meta_conflict: true` + `pending_reconciliation: true` và **CHẶN tuyệt đối `SCALE_UP`** khi POS mâu thuẫn hoặc khi Meta API `level=ad` lỗi `503` (kể cả khi Pancake đồng thời `503` nếu đã cấu hình POS) (`src/lib/ads-watchdog-service.ts`). | `V26-03` + `V26-05`. |
| 4 | **P1 #4 — Watchdog bỏ qua `revenue = 0` (`roas = 0`) do điều kiện `e.roas > 0`** | **ĐÃ ĐÓNG** | Phân tách tường minh giữa trường doanh thu có giá trị `0` (`revenue_field_present: true`, `roas: 0` -> cảnh báo `CRITICAL_PAUSE`, đóng cả khoảng hở biên `400k-599k`) và thiếu/sai định dạng trường doanh thu (`revenue_missing: true` -> cảnh báo `WARN_ADJUST` chờ đối soát, không im lặng) trên Meta, Google, TikTok, Zalo (`src/lib/ads-watchdog-service.ts`). | `V26-03` + `V26-05`. |
| 5 | **P1 #5 — `backup --scope full` & `restore` không fail-closed khi thiếu `RUNTIME_ATTESTATION.key` hoặc `agent_tasks.json`** | **ĐÃ ĐÓNG** | Cả `backup --scope full` lẫn `restore` (tôn trọng `--scope full`, từ chối bundle `runtime-only`) đều xác thực bắt buộc `RUNTIME_ATTESTATION.key` khớp chữ ký HMAC của toàn bộ `MACHINE` check receipt trong DB và xác thực mọi tệp `YEU-CAU/agent_tasks.json` + `task_id` tương ứng với `runtime_runs`; thiếu/hỏng bất kỳ hạng mục nào đều trả `complete: false`, dọn staging và thoát `exit 1` (`scripts/runtime-backup-restore.mjs`). | `V26-01` + `V26-05`. |
| 6 | **P2 #6 — Quyết định xử lý cảnh báo Watchdog (`APPROVED_PAUSE`/`SENT_TO_RND`/`RESOLVED`) bị reset sau kỳ quét mới** | **ĐÃ ĐÓNG** | Tải lại bản mới nhất `active_alerts` ngay trước khi hợp nhất (chống ghi đè thao tác song song), bảo toàn `alert_id`, trạng thái, người duyệt, ghi chú và mốc bất biến `acknowledged_spend_vnd` qua các kỳ quét thường & `PARTIAL_DEGRADED`/`503` (không hồi sinh `RESOLVED` khi `503`); chỉ mở lại `OPEN` khi vượt ngưỡng leo thang tường minh so với mốc bất biến (chống lỗ nhỏ giọt kiểu boiling-frog) (`src/lib/ads-watchdog-service.ts`). | `V26-03` + `V26-05`. |
| 7 | **P2 #7 — Chuyển nhóm & điều chuyển phòng ban qua HR bị lệch dữ liệu ở chế độ `JSON_FALLBACK`** | **ĐÃ ĐÓNG** | Đồng bộ nguyên vẹn khi đổi nhóm/điều chuyển phòng không cần MySQL/Python: cập nhật `department.manifest.json`, `department_id`/`name`/`code`, chuẩn hóa `team` + `team_id`, gỡ `teams_structure.lead_agent_id` cũ, cập nhật `director_profile`/`orchestrator`/`employee_profiles`, đồng bộ bản ghi đơn nhất trong `HR_AGENT_ROSTER_MASTER.json` (tự tạo nếu thiếu), phản ánh tức thì trên Office DTO & `resolveMarketingTeamLeads()`. Chặn phiếu lưu Office tab cũ hồi sinh nhân sự/giám đốc đã chuyển phòng; khóa phiếu HR thiếu `target_agent_id`, không tự chuyển phòng khi phiếu chỉ đổi model (`REQUEST_MODEL_CHANGE`), không tự giáng cấp `Director`/`gpt-5` (`src/lib/corp-service.ts`, `src/lib/org-management-service.ts`). | `V26-04` + `V26-05`. |

---

## 2. Danh sách 7 Tệp Mã nguồn & Kiểm thử Thay đổi (Đồng bộ 2 Cụm)

1. `00-BAO-CAO-CHU-TICH/web-portal/scripts/runtime-backup-restore.mjs`
2. `00-BAO-CAO-CHU-TICH/web-portal/scripts/runtime-verifier.mjs`
3. `00-BAO-CAO-CHU-TICH/web-portal/src/lib/ads-watchdog-service.ts`
4. `00-BAO-CAO-CHU-TICH/web-portal/src/lib/corp-service.ts`
5. `00-BAO-CAO-CHU-TICH/web-portal/src/lib/org-management-service.ts`
6. `00-BAO-CAO-CHU-TICH/web-portal/tests/runtime-v2.test.ts`
7. `00-BAO-CAO-CHU-TICH/web-portal/tsconfig.runtime-test.json`

---

## 3. Đồng bộ Đa Cụm & Sức khỏe Hệ thống Live (`03/12/2026`)

- **Đồng bộ mã nguồn `web-portal` (`F:\1\1COMPANY` -> `E:\MINHCHAU`):** `7/7` tệp khớp SHA-256 tuyệt đối (`MISMATCH = 0`).
- **Trạng thái 6 dịch vụ sau build & restart (`LIVE_CLUSTER_FAILED = 0`):**
  - `1COMPANY`: Daemon `:4791` (`HTTP 200`), Coordinator `:4792` (`/ready?require_backends=1` -> `HTTP 200, ready: true`), Web Portal `:3000` (`/api/overview` & `POST /api/sync` -> `HTTP 200`, MySQL `127.0.0.1` connected).
  - `MINHCHAU`: Daemon `:4789` (`HTTP 200`), Coordinator `:4790` (`/ready?require_backends=1` -> `HTTP 200, ready: true`), Web Portal `:9999` (`/api/overview` & `POST /api/sync` -> `HTTP 200`, MySQL `127.0.0.1` connected).
