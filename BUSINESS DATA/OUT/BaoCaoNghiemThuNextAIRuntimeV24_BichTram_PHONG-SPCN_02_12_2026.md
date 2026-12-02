# BÁO CÁO NGHIỆM THU NEXTAI RUNTIME COORDINATOR v2.4

- **Người lập báo cáo:** Bích Trâm (`NV-AI-009` — Khối Sản phẩm & Công nghệ, `PHONG-SPCN`)
- **Ngày lập:** `02/12/2026`
- **Commit gắn kết (Pinned Commit SHA):** `2e432529b0c7fbc14daee90fd0a85ceff43924b6`
- **Tài liệu đối chiếu:** `BAN GIÁM SÁT & KIỂM SOÁT NỘI BỘ/BAO-CAO/TaiKiemNextAIRuntimeV23_Codex_PHONG-BGS_02_12_2026.md`
- **Tệp bằng chứng máy (JSON):** `BUSINESS DATA/OUT/BangChungNghiemThuNextAIRuntimeV24_BichTram_PHONG-SPCN_02_12_2026.json`

---

## 1. Tổng hợp kết quả đóng 6/6 hạng mục tái kiểm v2.3

| # | Hạng mục v2.3 | Giải pháp đã triển khai (v2.4) | Kiểm chứng tự động & Diễn tập trực tiếp | Trạng thái |
|---|---|---|---|---|
| **1** | Idempotency tạo việc & CEO fan-out đa phòng ban | Bảng SQLite ACID `work_dispatch_idempotency` có `owner_id`, `lease_until`, atomic resume CAS (`claimWorkIdempotencyResume`), và tách child `Idempotency-Key` riêng theo từng phòng ban trong `POST /api/work/ceo` & `POST /api/work/department/[id]`. | `V24-01`, `V24-02`, `V24-08`; Live drill `CH-REQ-004` gửi trùng `v24-live-e2e-ceo-1796221516743` trả `replayed=true`, 0 bản ghi trùng. | **ĐÓNG** |
| **2** | Tự động hóa Verifier độc lập & Đồng bộ HR / 6 hạng mục | Bổ sung `scripts/runtime-verifier.mjs` (`verifier-bot-01`), được `scripts/runtime-coordinator.mjs` tự gọi không chặn (kèm watchdog & giới hạn đồng thời), chạy `tsc --noEmit` & `node --test` thật, xuất riêng `primary_report` + `verification_log` đúng luật tên file cứng, ký HMAC-SHA256 kèm `execution_id`, `commit_sha`, `tree_digest`, và chiếu sang `ACTION_ACTIVITY_LOG.json` + 4 sổ hậu kiểm 6 hạng mục (độc lập từng tệp trên cả Portal & Coordinator). | `V24-03`, `V24-10`; Live drill `VER-MX67XLH9-BCF37C7E` ký đạt `CHK-MX67XW7V-2211CA6F` (`typecheck_pass`, exit 0) & `CHK-MX67XW80-486389B5` (`unit_tests_pass`, exit 0). | **ĐÓNG** |
| **3** | Duyệt tay gắn `artifact_catalog_sha256` & CAS không mất cập nhật | Gắn cứng biên nhận `MANUAL` với `artifact_catalog_sha256` (`STALE_CATALOG` chặn vượt rào inline nếu thiếu `expected_artifact_catalog_sha256`), tính `effective_checks` latest-wins từ server hiển thị trên `RuntimeCoordinatorV2Panel.tsx`, tách `record_version` khỏi `task_revision` và khóa `withFileLock` + CAS 409 `VERSION_CONFLICT` trong `work-service.ts`, giải phóng `runtime_claims` lỗi thời khi `CONFLICT`. | `V24-04`, `V24-08`, `V24-10`; Live drill gửi sai `expected_artifact_catalog_sha256` trả HTTP `409`, gửi đúng hash duyệt đạt & giải phóng claim. | **ĐÓNG** |
| **4** | Khóa chứng thực fail-closed (0 fallback dự đoán được) | Loại bỏ hoàn toàn fallback khóa dự đoán được; khóa `< 32` ký tự, lỗi I/O hoặc thiếu từ env/file đều ném HTTP `503 ATTESTATION_KEY_UNAVAILABLE`, ghi log chẩn đoán không lộ khóa, và phơi bày `attestation_key` trên `/api/runtime/v1/hosts`. | `V24-05`, `V24-08`, `unit-2`, `unit-3`; Live `/api/runtime/v1/hosts` trên `:3000` & `:9999` đều trả `attestation_key.ready=true`. | **ĐÓNG** |
| **5** | Hủy lệnh trung thực, Fencing hậu I/O & Reconcile an toàn | `nextai-daemon.mjs` trả `CANCEL_REQUESTED`/`ACCEPTED` (`process_exited: false`) khi tiến trình con còn sống và chỉ chuyển `CANCELLED` sau khi tiến trình con thoát thật; hủy trễ không xóa `COMPLETED`; `reconcile` không bao giờ ép `ALREADY_FINISHED`/`UNKNOWN` thành `SUCCEEDED` và không hồi sinh run đã yêu cầu hủy sang `RUNNING`. | `V24-06`, `V24-09`, `RED-TEAM-06`. | **ĐÓNG** |
| **6** | Gói DR toàn phần (`--scope full`) & Rollback sạch không rác | `scripts/runtime-backup-restore.mjs` (`nextai-runtime-dr-bundle-v3`) sao lưu & khôi phục đồng bộ SQLite (`VACUUM INTO`) + `RUNTIME_ATTESTATION.key` + `SYSTEM_CONTROL_STATE.json` + toàn bộ artifact liên kết + `company.config.json` + `department.manifest.json` + `agent_tasks.json` + `ceo_work_board.json` + sổ HR & 6 hạng mục; chặn symlink đứt/live; rollback sạch xóa mọi tệp mới & thư mục rỗng. | `V24-07`, `V24-09`; Live DR drill sao lưu 4 tệp lõi + 35 tệp nghiệp vụ, khôi phục sạch xác minh đủ 2 biên nhận HMAC máy & 3/3 SHA-256 artifact. | **ĐÓNG** |

---

## 2. Kết quả kiểm thử tự động, phản biện đối kháng & đồng bộ 2 cụm

- **TypeScript (`npx tsc --noEmit`):** `EXIT 0` (cả `1COMPANY` và `MINHCHAU`).
- **Bộ test tự động (`npm run test:runtime`):** **48/48 PASS**, 0 fail, 0 skipped (`tests/runtime-v2.test.ts` 45 tests gồm `V24-01..V24-10` + `tests/runtime-unit.test.mjs` 3 tests).
- **Phản biện đối kháng nội bộ (Adversarial Red-Team Auditor — 3 vòng):** Đóng **24/24** lỗi phát sinh (16 lỗi vòng 1 + 8 lỗi vòng 2) — kết luận vòng 3: **`VERDICT: PASS` (0 CRITICAL, 0 HIGH, 0 MEDIUM, 0 LOW)**.
- **Đồng bộ mã nguồn sang `E:\MINHCHAU`:** 30/30 tệp khớp SHA-256 (`MISMATCH=0`).
- **Build Production (`next build`):** Đạt 100% trên cả `F:\1\1COMPANY` (`:3000`) và `E:\MINHCHAU` (`:9999`).

---

## 3. Bằng chứng diễn tập End-to-End trực tiếp gắn commit `2e43252`

1. **Khởi tạo đa phòng ban & Retry Idempotency (`POST /api/work/ceo`):**
   - `Idempotency-Key`: `v24-live-e2e-ceo-1796221516743`
   - `Chairman Request`: `CH-REQ-004` (`CEO-ASG-010` Phòng Marketing + `CEO-ASG-011` Khối SPCN)
   - Lần 1: `replayed=false` -> sinh đúng 2 đầu việc (`MKT-T-007`, `SPCN-T-006`) và 2 run (`RUN-MX67WX3W-2B087EF6`, `RUN-MX67WX8P-FDB72788`).
   - Lần 2 (retry ngay với cùng key): `replayed=true`, trả đúng ID cũ, **0 trùng lặp**.
2. **Thực thi thật (`nextai-daemon.mjs` `:4791`) + Verifier tự động (`runtime-coordinator.mjs` `:4792` -> `verifier-bot-01`):**
   - **Tác vụ báo cáo (`MKT-T-007` / `RUN-MX67WX3W-2B087EF6`):** `primary_report` = `BUSINESS DATA/OUT/BaoCao-MKTT007087EF6_NVAI014_PHONG-MKT_02_12_2026.md` (`sha256: aab5575e...`).
   - **Tác vụ mã nguồn (`SPCN-T-006` / `RUN-MX67WX8P-FDB72788`):**
     - `primary_report` = `BUSINESS DATA/OUT/BaoCao-SPCNT006B72788_NVAI063_PHONG-SPCN_02_12_2026.md` (`sha256: ec6e81ce...`)
     - `verification_log` = `BUSINESS DATA/OUT/VerificationLog-SPCNT006B72788_VerifierBot_PHONG-SPCN_02_12_2026.md` (`sha256: eb9d0bde...`)
     - Biên nhận máy HMAC đạt chuẩn từ `VER-MX67XLH9-BCF37C7E`: `CHK-MX67XW7V-2211CA6F` (`typecheck_pass`, exit 0, 11.79s) & `CHK-MX67XW80-486389B5` (`unit_tests_pass`, exit 0, 1.75s) gắn `commit_sha=2e432529b0c7fbc14daee90fd0a85ceff43924b6` và `tree_digest=577fc1d3effe...`.
3. **Nghiệm thu gắn Catalog + Khởi động lại Portal + Sổ HR & 6 hạng mục:**
   - Gửi sai `expected_artifact_catalog_sha256` bị chặn HTTP `409`.
   - Duyệt `manual_review` (`CHK-MX6853I8-9BEC8FBB`, `CHK-MX6853J5-2B6442DC`) & nghiệm thu `PASSED` (`ACC-MX6853IE-591F3057`, `ACC-MX6853JA-821CD97A`).
   - Đã tắt và khởi động lại thật Web Portal `:3000`, đọc lại xác nhận cả 2 run (`SUCCEEDED`/`PASSED`), cả 2 đầu việc (`COMPLETED`), sổ `ACTION_ACTIVITY_LOG.json` và 4 sổ hậu kiểm 6 hạng mục đều bảo toàn nguyên vẹn.
4. **Diễn tập DR toàn phần (`--scope full`):**
   - Sao lưu gói `nextai-runtime-dr-bundle-v3` (4 tệp lõi gồm `RUNTIME_ATTESTATION.key` + 35 tệp nghiệp vụ) và khôi phục sang thư mục sạch: `restore_ok=true`, `staged_verified=true`, xác minh thành công `2/2` biên nhận HMAC máy và `3/3` mã SHA-256 artifact bàn giao.
