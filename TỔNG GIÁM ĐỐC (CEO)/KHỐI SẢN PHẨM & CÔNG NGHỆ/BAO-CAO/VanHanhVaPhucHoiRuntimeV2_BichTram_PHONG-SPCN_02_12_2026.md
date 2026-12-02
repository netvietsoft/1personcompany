# SỔ TAY VẬN HÀNH & PHỤC HỒI SỰ CỐ — NEXTAI RUNTIME COORDINATOR v2.2 (`RT-13` · Đóng toàn bộ phát hiện Audit & Tái kiểm `F-01`..`F-11`)

- **Đơn vị ban hành:** Khối Sản phẩm & Công nghệ (`PHONG-SPCN`) — Giám đốc Công nghệ AI **Bích Trâm (`NV-AI-062`)**
- **Ngày cập nhật:** `02/12/2026` (Phiên bản 2.2 — đóng đủ 5 ưu tiên tái kiểm từ `TaiKiemNextAIRuntimeV21_Codex_PHONG-BGS_02_12_2026.md`)
- **Đặc tả & Kiểm toán đối chiếu:**
  - `BAN GIÁM SÁT & KIỂM SOÁT NỘI BỘ/BAO-CAO/DacTaPhatTrienNextAIRuntimeVaDieuPhoiAgents_Codex_PHONG-BGS_02_12_2026.md`
  - `BAN GIÁM SÁT & KIỂM SOÁT NỘI BỘ/BAO-CAO/AuditRuntimeV2VaDanhGiaOrca_Codex_PHONG-BGS_02_12_2026.md`
  - `BAN GIÁM SÁT & KIỂM SOÁT NỘI BỘ/BAO-CAO/TaiKiemNextAIRuntimeV21_Codex_PHONG-BGS_02_12_2026.md`
- **Kiến trúc lưu trữ & Cloud:** Xem [ADR001StorageVaTrienKhaiCloud_BichTram_PHONG-SPCN_02_12_2026.md](ADR001StorageVaTrienKhaiCloud_BichTram_PHONG-SPCN_02_12_2026.md).
- **Phạm vi đã triển khai:** Đợt A + B + C (`RT-00`..`RT-10`, `RT-13`) + Gói vá Audit `U-01`..`U-05` + Gói đóng Tái kiểm v2.2 (Ưu tiên 1..5). Đợt D Mobile/Voice (`RT-11`/`RT-12`) và PoC Orca (`U-06`) giữ đúng phạm vi hoãn theo lộ trình.

---

## 1. Kiến trúc & Ma trận Dịch vụ Thực tế

| Dịch vụ | Cổng / File | Vai trò thực tế | Kiểm tra nhanh |
|---|---|---|---|
| **NextAI Web Portal** | `http://127.0.0.1:<PORT>` (`3000` mẫu / `9999` công ty con) | Giao diện Chủ tịch + API `/api/runtime/v1/*` + CRM `/api/customers/*` + nút `managed_v2` trên `/api/work/run` | `GET /api/runtime/v1/hosts` |
| **NextAI Durable Session Daemon v2** | `http://127.0.0.1:4789` | Giữ tiến trình CLI ấm (`agy`, `codex`, `claude`) + auto-hibernate/resume | `GET http://127.0.0.1:4789/health` |
| **NextAI Runtime Coordinator Daemon v2.2** | `http://127.0.0.1:4790` | **Worker độc lập Portal:** startup `recoveryScan`, công bố `supported_backends`, dispatch `QUEUED` có CAS hậu-I/O (`guardedUpdateRun`) + re-check HR drift, reconcile `:4789`/Paseo, drain outbox chặt theo phòng ban | `GET /live` (`200`), `GET /ready` (`200` / `503` khi mất SQLite), `GET /health` |
| **Store Runtime đơn host (SQLite WAL)** | `<NEXTAI_GROUP_ROOT>/00-BAO-CAO-CHU-TICH/runtime_v2.sqlite` | Kho trạng thái ACID cục bộ (`BEGIN IMMEDIATE` + migration `001`..`003`, lưu `runtime_workspaces.department_id`) — xem `ADR-001` | `npm run test:runtime`, `npm run runtime:backup` |
| **Cơ sở dữ liệu Doanh nghiệp & CRM (MySQL 8.4)** | `nextai_corp` (`DATABASE_URL` / `MYSQL_*`) | DB tự chủ của NextAI (đã clone đủ 13 bảng CRM từ `customer_crm`, `14,906` dòng, không phụ thuộc `D:\SetupC\WWW\crm`) | `npm run db:migrate`, `npm run db:backup` |
| **Emergency Stop Latch độc lập DB** | `<NEXTAI_GROUP_ROOT>/00-BAO-CAO-CHU-TICH/RUNTIME_EMERGENCY_LATCH.json` | Khóa dừng khẩn độc lập DB + nhật ký append-only `RUNTIME_EMERGENCY_JOURNAL.jsonl` + checkpoint `RUNTIME_RECOVERY_CHECKPOINTS.json` | `GET/POST /api/runtime/v1/emergency-stop` |

### Ma trận Năng lực Backend & Hàng đợi Trung thực (`F-05`, `F-06`, `F-11`)
- **`native` (`NativeNextAiAdapter` → `:4789`)**:
  - `send_modes`: **`["queue", "interrupt"]`** (không khai báo `steer` khi CLI nền chưa hỗ trợ mid-turn steer).
  - `supports_worktree: true`, `supports_labels_lookup: true`, `supports_turn_identity: true`, `supports_history_cursor: true`, `supports_confirmed_cancel: true`, `supports_permission_decision: false`, `supports_parentage: false`.
- **`paseo` (`PaseoRuntimeAdapter`)**:
  - **Không nhận `202 QUEUED` mồ côi:** Coordinator công bố danh sách `supported_backends` tại `/ready` và `/health` (mặc định `["native"]`; chỉ thêm `"paseo"` khi bật `NEXTAI_ENABLE_PASEO_WORKER=1` cùng `NEXTAI_PASEO_URL`).
  - Khi Paseo chưa có consumer hoạt động, `POST /api/runtime/v1/runs` với `runtime="paseo"` **từ chối ngay `422 UNSUPPORTED_CAPABILITY`** trước khi tạo dòng `QUEUED` hay khóa claim, đồng thời `/api/runtime/v1/hosts` phản ánh trạng thái `DEGRADED`.
  - Khi worker Paseo được bật, mọi payload gửi sang Paseo giữ nguyên `department_id`, `task_id` thật và `permission_mode: "read-only"` chặt chẽ; `cancel` trên placeholder `paseo-pending:*` trả **`UNKNOWN`**, `archive` trả **`FAILED (UNSUPPORTED_CAPABILITY)`**.

---

## 2. Quy trình Khởi động & Vận hành (Local & Cloud)

### Khởi động 3 dịch vụ từ thư mục Web Portal (`<NEXTAI_GROUP_ROOT>` động theo cấu hình)
```powershell
$env:NEXTAI_GROUP_ROOT = "<DUONG_DAN_THU_MUC_CONG_TY>"  # ví dụ: F:\1\1COMPANY hoặc /data/nextai
$env:NEXTAI_RUNTIME_MAX_CONCURRENT = "2"

# 1. Durable Session Daemon v2 (:4789)
$env:NEXTAI_DAEMON_PORT = "4789"
node "$env:NEXTAI_GROUP_ROOT\00-BAO-CAO-CHU-TICH\web-portal\scripts\nextai-daemon.mjs"

# 2. Runtime Coordinator Daemon v2.2 (:4790) — hoạt động độc lập, giữ hàng đợi sống kể cả khi Portal restart
$env:NEXTAI_COORDINATOR_PORT = "4790"
# (Tùy chọn) Bật consumer Paseo nếu có Paseo daemon thật:
# $env:NEXTAI_ENABLE_PASEO_WORKER = "1"; $env:NEXTAI_PASEO_URL = "http://127.0.0.1:6767"
node "$env:NEXTAI_GROUP_ROOT\00-BAO-CAO-CHU-TICH\web-portal\scripts\runtime-coordinator.mjs"

# 3. Web Portal (:3000 hoặc :9999)
$env:PORT = "3000"
Set-Location "$env:NEXTAI_GROUP_ROOT\00-BAO-CAO-CHU-TICH\web-portal"
npx next start -H 0.0.0.0 -p $env:PORT
```

### Quản trị Sao lưu & Khôi phục MySQL (`nextai_corp`) và Runtime SQLite (`runtime_v2.sqlite`)
```powershell
Set-Location "$env:NEXTAI_GROUP_ROOT\00-BAO-CAO-CHU-TICH\web-portal"

# 1. MySQL: Sao lưu consistent snapshot (START TRANSACTION WITH CONSISTENT SNAPSHOT + SHA-256 từng bảng)
npm run db:backup

# 2. MySQL: Khôi phục lên DB trống (fail-closed nếu thiếu bảng đích, tự hậu kiểm COUNT(*) toàn bộ bảng)
$env:DATABASE_URL = "mysql://user:pass@cloud-host:3306/nextai_corp"
$env:MYSQL_SSL = "true"
npm run db:migrate
npm run db:restore -- backups/nextai_nextai_corp_2026-12-02.json.gz

# 3. Runtime SQLite + Emergency Latch/Checkpoints: Sao lưu nóng (VACUUM INTO + manifest SHA-256)
npm run runtime:backup

# 4. Runtime SQLite: Khôi phục an toàn (chặn cứng nếu gói backup bị sửa đổi / sai SHA-256)
npm run runtime:restore -- backups/runtime_v2_2026-12-02 --root "<DUONG_DAN_THU_MUC_CONG_TY>"
```

---

## 3. Quy trình Xử lý 6 Tình huống Sự cố Trọng yếu

1. **Bật/Tắt Dừng Khẩn (`Emergency Stop`):** Chỉ Chủ tịch / token toàn cục (`allowed_departments: "*"`) có quyền gọi `POST /api/runtime/v1/emergency-stop`. Hệ thống ghi song song `RUNTIME_EMERGENCY_LATCH.json` và `SYSTEM_CONTROL_STATE.json`, chặn mọi run/message/allow/trigger mới (`423`), nhưng vẫn cho phép xem, replay idempotent (`AC-24`), `deny` permission và `cancel`.
2. **Dừng Khẩn khi SQLite sự cố (`DB Outage Rescue Cancel` — `AC-08`):** Khi `runtime_v2.sqlite` hỏng hoặc mất, `GET /ready` trả **HTTP `503`** trong khi `/live` vẫn `200`. Gọi `POST /api/runtime/v1/runs/<runId>/cancel?rescue=1`: Coordinator đọc `RUNTIME_RECOVERY_CHECKPOINTS.json` không cần mở SQLite, hủy thẳng ra backend và ghi biên nhận vào `RUNTIME_EMERGENCY_JOURNAL.jsonl`.
3. **Phiên kẹt `CANCEL_REQUESTED` / `RECONCILING` hoặc Worker bị thu hồi lease giữa I/O:** Tuyệt đối không sửa tay sang `CANCELLED`/`COMPLETED` (`ERR-015`). Mọi lệnh ghi hậu-I/O trong `scripts/runtime-coordinator.mjs` đều đi qua giao dịch CAS `guardedUpdateRun` (`BEGIN IMMEDIATE` kiểm tra lại `owner_id`, `fencing_token`, `lease_until`, `expected_version` và trạng thái cho phép) nên phản hồi mạng trễ bị từ chối an toàn (`stale_writes_rejected`). Gọi `POST http://127.0.0.1:4790/tick` hoặc `GET /api/runtime/v1/runs/<runId>?reconcile=1`.
4. **Epoch tiến tới làm vô hiệu nghiệm thu (`source_epoch` advance — `F-10`):** Khi `reconcileRunWithBackend` phát hiện `source_epoch` tăng kể cả trên run đã `SUCCEEDED`/`PASSED`, hệ thống đánh dấu artifact cũ `superseded_by_epoch`, chuyển `acceptance_state` về `PENDING`, **giữ lại claim đầu việc**, đồng thời đẩy sự kiện bù `AGENT_TASK_PROJECTION` (`decision: "INVALIDATED_BY_EPOCH"`) để đưa `YEU-CAU/agent_tasks.json` từ `COMPLETED` quay lại `IN_PROGRESS` (`execution_stage: "PENDING_ACCEPTANCE"`).
5. **Outbox tồn đọng (`projection_backlog > 0`) & Cô lập phòng ban (`F-01`, `F-04`):** Projector chỉ mở đúng `<department_id>/YEU-CAU/agent_tasks.json` (tuyệt đối không fallback sang phòng khác) và dùng chung `withFileLock` với `work-service.ts`. Nếu tệp hoặc `task_id` không thuộc phòng ban đó, outbox giữ `PENDING` và chặn lưu trữ workspace liên quan (`409 DEPENDENCY_ACTIVE`).
6. **Nghiệm thu thiếu tiêu chí khóa cứng (`F-02`):** `required_checks` và `criteria_version` được khóa ngay tại `submitRun` vào `run.policy_snapshot`. Mọi quyết định `PASSED` thiếu bất kỳ check bắt buộc nào hoặc có check `false` đều bị chặn `422 POLICY_BLOCKED` ở cả API và giao diện chi tiết Run (Portal đã gỡ cờ `require_artifacts: false` cũ và yêu cầu rà soát danh sách artifact + checkbox tiêu chí trước khi phê duyệt).

---

## 4. Ma trận Truy vết Bằng chứng Kiểm định Thực đo (`02/12/2026` — 100% mã trong Git, trung thực `ERR-003`)

| Hạng mục / Tiêu chí | Bằng chứng thực chạy trong repo Git | Định vị kiểm chứng | Kết quả |
|---|---|---|---|
| **Bộ kiểm thử hợp đồng & tích hợp (`24/24` tests)** | Chạy `npm run test:runtime` trên cả `F:\1\1COMPANY` và `E:\MINHCHAU` (kèm GitHub Actions `windows-latest` & `ubuntu-latest`) | `tests/runtime-v2.test.ts` (toàn bộ 24 test cases cam kết trong Git) | **24/24 PASS** |
| **Ưu tiên 1 (`F-01`, `F-03`, `F-04`, `F-08`)** | Chặn gán `task_id`/`workspace_id` chéo phòng (`403`), chặn `task_revision` lệch (`409`), chặn ghi artifact vào thư mục con phòng khác (`403`) hoặc đè artifact run khác (`409`), projector không fallback chéo phòng, chặn archive khi còn outbox `PENDING`, dùng chung `withFileLock` với `work-service.ts` | `tests/runtime-v2.test.ts` (`RE-AUDIT Priority 1`, `AC-18 & F-01`) | **PASS** |
| **Ưu tiên 2 (`F-05`, `F-06`) & Real HTTP `PROBE-04`** | Spawn thật `runtime-coordinator.mjs` và gọi thẳng HTTP route `POST/GET /api/runtime/v1/runs`: `runtime="paseo"` bị chặn `422 UNSUPPORTED_CAPABILITY` khi worker chỉ phục vụ `["native"]` (0 dòng `QUEUED` mồ côi); bật `NEXTAI_ENABLE_PASEO_WORKER=1` thì worker tiêu thụ & reconcile `SUCCEEDED/PENDING` với đúng `department_id`/`task_id`/`read-only`; `GET /runs` cô lập tuyệt đối phòng ban | `tests/runtime-v2.test.ts` (`RE-AUDIT Priority 2 & 5`, `RE-AUDIT Priority 2b & 3`, `AC-01 & F-06`) | **PASS** |
| **Ưu tiên 3 (`F-07` Concurrency & CAS hậu-I/O)** | Cuộc đua 2 coordinator đồng thời trên SQLite WAL (`cap=2` → đúng 2 `RUNNING`, 4 `QUEUED`) + kịch bản worker thật đợi I/O trễ `350ms` bị cancel giữa chừng → `guardedUpdateRun` từ chối ghi đè (`stale_writes_rejected >= 1`, run giữ nguyên `CANCELLED`) | `tests/runtime-v2.test.ts` (`RE-AUDIT Priority 2b & 3`, `AC-04 & F-07`, `AUDIT U-03 & U-04`) | **PASS** |
| **Ưu tiên 4 (`F-02` Acceptance khóa tiêu chí & UI)** | `required_checks` + `criteria_version` khóa từ đầu việc vào `policy_snapshot`; thiếu/sai check trả `422 POLICY_BLOCKED`; mất file/sửa file/hash giả trả `409 VERSION_CONFLICT`; UI modal rà soát artifact + checkbox tiêu chí, gỡ hoàn toàn `require_artifacts: false` | `tests/runtime-v2.test.ts` (`RE-AUDIT Priority 4`, `AUDIT U-02`), `src/components/RuntimeCoordinatorV2Panel.tsx` | **PASS** |
| **Ưu tiên 5 (`F-10`, `F-11`, `AC-08` Readiness / Epoch / SSE / Backup)** | Worker thật trả `/live` `200`, `/ready` & `/health` `503` khi thiếu SQLite và `200` ngay khi DB sẵn sàng; `source_epoch=2` đưa `agent_tasks.json` từ `COMPLETED` về `IN_PROGRESS` (`PENDING_ACCEPTANCE`); SSE route handler drain đủ `>=310` sự kiện không mất đuôi; `emergencyRescueCancel` chạy thành công khi SQLite bị ghi đè dữ liệu hỏng | `tests/runtime-v2.test.ts` (`RE-AUDIT Priority 2 & 5`, `RE-AUDIT Priority 5`, `RE-AUDIT AC-08 & F-11`) | **PASS** |
| **Diễn tập Backup/Restore thật — MySQL `nextai_corp`** | Backup consistent snapshot (`1,423 ms`, `4.75 MB`) → dựng DB trống cô lập `nextai_restore_drill` → `db:migrate` (`18,049 ms`) → `db:restore` (`30,784 ms`, `14,906` dòng, `0` sai lệch đếm dòng) → đối soát SHA-256 nội dung **`10/10` bảng CRM trọng yếu khớp tuyệt đối (`0` sai lệch)** → xóa sạch DB diễn tập (tổng RTO thực đo **`59.7s`**) | `scripts/db-backup-restore.mjs` + `ADR-001` | **PASS** |
| **Diễn tập Backup/Restore nóng — Runtime SQLite** | `npm run runtime:backup` (`VACUUM INTO` + checkpoints + SHA-256 manifest) → `npm run runtime:restore` sang thư mục mới sạch (`restored_runs: 1`) + kiểm chứng fail-closed khi gói sao lưu bị sửa byte | `scripts/runtime-backup-restore.mjs` + `tests/runtime-v2.test.ts` (`RE-AUDIT AC-08 & F-11`) | **PASS** |
| **Build & Vận hành Live (`:3000`, `:9999`, `:4790`)** | `tsc --noEmit` (0 lỗi) + `npm run build` trên cả `1COMPANY` và `MINHCHAU` + xác minh HTTP live `/live`, `/ready`, `/api/runtime/v1/hosts`, `/api/customers` | Xác minh trực tiếp sau build và khởi động lại | **PASS** |

> **Ghi chú trung thực về phạm vi chưa bao phủ (`ERR-003`):**
> - Các bài kiểm thử tự động trong `tests/runtime-v2.test.ts` chạy thật SQLite WAL, Git worktree, NTFS junction, HTTP route handler Next.js, tiến trình `runtime-coordinator.mjs` độc lập và HTTP daemon giả lập độ trễ mạng; **chưa bao gồm** bài chạy canary trực tiếp gọi API nhà cung cấp AI trả phí bên ngoài (`Anthropic`/`OpenAI`/`Google`).
> - PoC Orca (`U-06`) và Mobile/Voice Đợt D (`RT-11`/`RT-12`) giữ nguyên trạng thái ngoài phạm vi gói v2.2 theo kế hoạch đã phê duyệt.


---

## 7. Cập nhật Nâng cấp v2.3 & Cổng Kiểm Toán Đối Kháng Độc Lập (`02/12/2026`)

### 7.1. Đường chạy Mặc định Thống nhất (`MANAGED_V2`)
- Biến môi trường `NEXTAI_WORK_USE_RUNTIME_V2=1` được cấu hình tường minh trong `.env.example` và `.env.local` (cả `1COMPANY` và `MINHCHAU`).
- Mọi cổng giao việc (`/api/work/run`, `/api/work/ceo`, `/api/work/department/[id]`, `ceo-chat-service.ts`, `WorkDelegationPanel.tsx`) dùng chung bộ điều phối `dispatchManagedBusinessTask()` với khóa độc quyền `runtime_claims` dùng chung giữa Runtime v2 và legacy runner (tự động thu hồi claim `LEGACY-*` hết hạn nếu tiến trình cũ crash).
- Chặn tuyệt đối thao tác `PATCH /api/work/tasks/[taskId]` đánh dấu `COMPLETED`/`DIRECTOR_RESOLVED` trực tiếp trên đầu việc `managed_v2` (HTTP `409 POLICY_BLOCKED` — bắt buộc qua cổng nghiệm thu `/api/runtime/v1/runs/{id}/acceptance`).

### 7.2. Kiểm Soát Nghiệm Thu, Chứng Thực HMAC & An Toàn Thực Thi
- **Chứng thực Kiểm tra Máy (`runtime:worker_attest`):** Mọi biên nhận `MACHINE` (`typecheck_pass`, `unit_tests_pass`, ...) bắt buộc có scope riêng `runtime:worker_attest`, actor độc lập (`actor_id !== run.employee_id`), chỉ định tường minh `artifact_sha256` và được ký HMAC-SHA256 bằng khóa riêng `00-BAO-CAO-CHU-TICH/RUNTIME_ATTESTATION.key`.
- **Không chạy mã nguồn untrusted trong tiến trình Web Portal:** Chế độ `mode: "execute"` trên `/api/runtime/v1/runs/[id]/checks` chỉ cho phép 4 kiểm tra artifact thuần đọc in-process (`artifact_schema_valid`, `artifact_non_empty`, `artifact_integrity`, `file_naming_compliance`).
- **Quy tắc mới nhất thắng (Latest-Wins):** Biên nhận `FAIL` mới hơn luôn vô hiệu hóa biên nhận `PASS` cũ hơn trên cùng `check_name`.
- **Allowlist nghiêm ngặt trên `BUSINESS DATA/OUT/`:** Chặn tuyệt đối thư mục/tệp tiền tố `_`/`.` (kể cả `_workspaces`), chặn thư mục ngoài sở hữu phòng ban, yêu cầu quy ước `_PHONG-<MÃ>_<DD_MM_YYYY>.<ext>` cho tệp đặt tại gốc `OUT/`, và yêu cầu artifact độc lập cho từng vai trò trong `required_artifact_roles`.
- **Siết chặt `read-only` (Fail-Closed):** Codex không bỏ `--sandbox read-only` khi resume, Claude nhận `--permission-mode plan`, kiểm tra `git status` trên `GIT_WORKTREE` và `SHARED_READONLY` (kể cả thư mục con) fail-closed khi có lỗi git.

### 7.3. Sẵn sàng (`/ready`), SSE >10k sự kiện & Khôi phục Thảm họa (DR)
- **Readiness trung thực (`GET /ready`):** Mặc định yêu cầu cả **SQLite ghi được thật** (`probeDbWritableReal` trên bảng `runtime_worker_heartbeats`), **worker không treo/không lỗi** (`!workerStale && !lastError`), **tất cả backend cấu hình đều truy cập được** (`require_backends=1` mặc định) và **không có backend cấu hình lỗi** (`misconfigured_backends.length === 0`). Trả `HTTP 503` khi bất kỳ điều kiện nào sai.
- **SSE không cắt cụt:** Trả toàn bộ >10.220 sự kiện nối tiếp (kèm kiểm soát backpressure `desiredSize`), hỗ trợ phân trang rõ ràng `?max_events=N` với sự kiện `page_end` (`next_after_seq`) đã nối hoàn chỉnh từ server lên giao diện `RuntimeCoordinatorV2Panel`.
- **Quy trình bắt buộc khi chạy `runtime:restore --allow-overwrite` trên Windows:**
  1. **DỪNG CẢ `runtime-coordinator.mjs` (`:4790`) VÀ Web Portal Next.js (`:3000`/`:9999`)** trước khi chạy `npm run runtime:restore -- <backup-dir> --allow-overwrite` (tránh handle WAL còn mở gây `EBUSY` trên Windows).
  2. Gói sao lưu v2 tự động bảo toàn cả `RUNTIME_ATTESTATION.key` (`0o600`), xác thực allowlist manifest (chặn path traversal), dọn tệp phụ thừa, kiểm tra `PRAGMA integrity_check` + đủ 3 bộ đếm (`runs_count`, `events_count`, `artifacts_count`) trên staging trước khi swap và rollback an toàn khi có lỗi.

### 7.4. Bằng chứng Kiểm chứng & Diễn tập v2.3 (`02/12/2026`)
- **Cổng Kiểm toán Đối kháng Độc lập (`red-team-auditor`, read-only):** Vòng 1 phát hiện 20 lỗi (`FAIL`) -> Vòng 2 phát hiện 1 CRITICAL + 5 HIGH + 3 MEDIUM (`FAIL`) -> Vòng 3 tái kiểm từng dòng mã đạt **`VERDICT: PASS` (0 CRITICAL, 0 HIGH, 0 MEDIUM trên cả 5 Gate)**.
- **Kiểm thử tự động:** `npx tsc --noEmit` (**0 lỗi**) + `npm run test:runtime` (**35/35 PASS**, gồm `RED-TEAM-01..06`).
- **Diễn tập vận hành 1 người:** 1 đầu việc Báo cáo (`MKT-DRILL-REPORT-01`: hủy giữa chừng + khởi động lại worker + đối soát + server check + duyệt tay + ghi sổ 6 mục) và 1 đầu việc Code (`SPCN-DRILL-CODE-01`: 2 vai trò artifact + chứng thực HMAC `typecheck_pass`/`unit_tests_pass` + duyệt tay + ghi sổ 6 mục) — **100% PASS**.
- **Diễn tập MySQL v3 (`START TRANSACTION` + strict SQL mode + kiểm tra cột temporal):** `32/32` bảng, `14,906` dòng, `20/20` bảng trống khớp tuyệt đối, chặn ghi đè không có `--clean`, `mismatches: 0`, `content_digest_match: true`.
