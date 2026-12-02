# SỔ TAY VẬN HÀNH & PHỤC HỒI SỰ CỐ — NEXTAI RUNTIME COORDINATOR v2.1 (`RT-13` · Đã vá `F-01`..`F-11`)

- **Đơn vị ban hành:** Khối Sản phẩm & Công nghệ (`PHONG-SPCN`) — Giám đốc Công nghệ AI **Bích Trâm (`NV-AI-062`)**
- **Ngày cập nhật:** `02/12/2026` (Phiên bản 2.1 — sau khi khắc phục toàn bộ phát hiện Audit `F-01`..`F-11` & `PROBE-01`..`PROBE-08`)
- **Đặc tả & Audit đối chiếu:**
  - `BAN GIÁM SÁT & KIỂM SOÁT NỘI BỘ/BAO-CAO/DacTaPhatTrienNextAIRuntimeVaDieuPhoiAgents_Codex_PHONG-BGS_02_12_2026.md`
  - `BAN GIÁM SÁT & KIỂM SOÁT NỘI BỘ/BAO-CAO/AuditRuntimeV2VaDanhGiaOrca_Codex_PHONG-BGS_02_12_2026.md`
- **Kiến trúc lưu trữ & Cloud:** Xem [ADR001StorageVaTrienKhaiCloud_BichTram_PHONG-SPCN_02_12_2026.md](ADR001StorageVaTrienKhaiCloud_BichTram_PHONG-SPCN_02_12_2026.md).
- **Phạm vi đã triển khai:** Đợt A + B + C (`RT-00`..`RT-10`, `RT-13`) + Gói vá Audit `U-01`..`U-05`. Đợt D Mobile/Voice (`RT-11`/`RT-12`) giữ đúng phạm vi hoãn theo lộ trình.

---

## 1. Kiến trúc & Ma trận Dịch vụ Thực tế

| Dịch vụ | Cổng / File | Vai trò thực tế | Kiểm tra nhanh |
|---|---|---|---|
| **NextAI Web Portal** | `http://127.0.0.1:<PORT>` (`3000` mẫu / `9999` công ty con) | Giao diện Chủ tịch + API `/api/runtime/v1/*` + CRM `/api/customers/*` | `GET /api/runtime/v1/hosts` |
| **NextAI Durable Session Daemon v2** | `http://127.0.0.1:4789` | Giữ tiến trình CLI ấm (`agy`, `codex`, `claude`) + auto-hibernate/resume | `GET http://127.0.0.1:4789/health` |
| **NextAI Runtime Coordinator Daemon v2.1** | `http://127.0.0.1:4790` | **Sở hữu độc lập Portal:** startup `recoveryScan`, dispatch hàng đợi `QUEUED` theo `NEXTAI_RUNTIME_MAX_CONCURRENT`, renew/takeover lease, reconcile `:4789`, và drain outbox có đọc kiểm tra lại | `GET http://127.0.0.1:4790/health` |
| **Store Runtime đơn host (SQLite WAL)** | `<NEXTAI_GROUP_ROOT>/00-BAO-CAO-CHU-TICH/runtime_v2.sqlite` | Kho trạng thái ACID cục bộ (`BEGIN IMMEDIATE` + migration `001` & `002`) — xem `ADR-001` | `npm run test:runtime` |
| **Cơ sở dữ liệu Doanh nghiệp & CRM (MySQL 8.4)** | `nextai_corp` (`DATABASE_URL` / `MYSQL_*`) | DB tự chủ của NextAI (đã clone đủ 13 bảng CRM từ `customer_crm`, không phụ thuộc `D:\SetupC\WWW\crm`) | `npm run db:migrate`, `npm run db:backup` |
| **Emergency Stop Latch độc lập DB** | `<NEXTAI_GROUP_ROOT>/00-BAO-CAO-CHU-TICH/RUNTIME_EMERGENCY_LATCH.json` | Khóa dừng khẩn độc lập DB + nhật ký append-only `RUNTIME_EMERGENCY_JOURNAL.jsonl` | `GET/POST /api/runtime/v1/emergency-stop` |

### Ma trận Năng lực Backend Trung thực (Giao của Host Probe × Adapter Đã Triển Khai — `F-06`, `F-11`)
- **`native` (`NativeNextAiAdapter` → `:4789`)**:
  - `send_modes`: **`["queue", "interrupt"]`** (KHÔNG khai báo `steer` vì CLI nền chưa hỗ trợ mid-turn steer!).
  - `supports_worktree: true`, `supports_labels_lookup: true`, `supports_turn_identity: true`, `supports_history_cursor: true`, `supports_confirmed_cancel: true`, `supports_permission_decision: false`, `supports_parentage: false`.
- **`paseo` (`PaseoRuntimeAdapter`)**:
  - Năng lực được tính là giao của phiên bản host đo được và tập phương thức adapter thực sự đã cài đặt (`PASEO_ADAPTER_IMPLEMENTED_CAPABILITIES`):
  - `send_modes: ["queue"]`, `supports_worktree: false`, `supports_labels_lookup: false`, `supports_turn_identity: false`, `supports_history_cursor: false`, `supports_permission_decision: false`, `supports_parentage: false`.
  - `cancel` trên placeholder `paseo-pending:*` trả **`UNKNOWN`** (cấm trả `CONFIRMED` giả); `archive` trả **`FAILED (UNSUPPORTED_CAPABILITY)`**.

---

## 2. Quy trình Khởi động & Vận hành (Local & Cloud)

### Khởi động 3 dịch vụ từ thư mục Web Portal (`<NEXTAI_GROUP_ROOT>` động theo cấu hình)
```powershell
$env:NEXTAI_GROUP_ROOT = "<DUONG_DAN_THU_MUC_CONG_TY>"  # ví dụ: F:\1\1COMPANY hoặc /data/nextai
$env:NEXTAI_RUNTIME_MAX_CONCURRENT = "2"

# 1. Durable Session Daemon v2 (:4789)
$env:NEXTAI_DAEMON_PORT = "4789"
node "$env:NEXTAI_GROUP_ROOT\00-BAO-CAO-CHU-TICH\web-portal\scripts\nextai-daemon.mjs"

# 2. Runtime Coordinator Daemon v2.1 (:4790) — hoạt động độc lập, giữ hàng đợi sống kể cả khi Portal restart
$env:NEXTAI_COORDINATOR_PORT = "4790"
node "$env:NEXTAI_GROUP_ROOT\00-BAO-CAO-CHU-TICH\web-portal\scripts\runtime-coordinator.mjs"

# 3. Web Portal (:3000 hoặc :9999)
$env:PORT = "3000"
Set-Location "$env:NEXTAI_GROUP_ROOT\00-BAO-CAO-CHU-TICH\web-portal"
npx next start -H 0.0.0.0 -p $env:PORT
```

### Quản trị MySQL `nextai_corp` & Di trú lên Cloud
```powershell
Set-Location "$env:NEXTAI_GROUP_ROOT\00-BAO-CAO-CHU-TICH\web-portal"

# Áp migration lên MySQL Local hoặc Cloud (đọc DATABASE_URL + MYSQL_SSL=true nếu có)
npm run db:migrate

# Clone dữ liệu CRM 1 lần từ customer_crm (nếu chuyển từ máy local cũ)
npm run crm:clone

# Tạo bản sao lưu nén đầy đủ (32 bảng, JSON gzip)
npm run db:backup

# Khôi phục lên Cloud MySQL mới từ file backup
$env:DATABASE_URL = "mysql://user:pass@cloud-host:3306/nextai_corp"
$env:MYSQL_SSL = "true"
npm run db:migrate
npm run db:restore -- backups/nextai_nextai_corp_2026-12-02.json.gz
```

---

## 3. Quy trình Xử lý 5 Tình huống Sự cố Trọng yếu

1. **Bật/Tắt Dừng Khẩn (`Emergency Stop`):** Chỉ Chủ tịch / token toàn cục (`allowed_departments: "*"`) có quyền gọi `POST /api/runtime/v1/emergency-stop`. Hệ thống ghi song song `RUNTIME_EMERGENCY_LATCH.json` và `SYSTEM_CONTROL_STATE.json`, chặn mọi run/message/allow/trigger mới (`423`), nhưng vẫn cho phép xem, replay idempotent (`AC-24`), `deny` permission và `cancel`.
2. **Dừng Khẩn khi DB sự cố (`DB Outage Rescue Cancel` — `AC-08`):** Gọi `POST /api/runtime/v1/runs/<runId>/cancel?rescue=1`. Coordinator đọc `RUNTIME_RECOVERY_CHECKPOINTS.json`, hủy thẳng ra backend và ghi biên nhận vào `RUNTIME_EMERGENCY_JOURNAL.jsonl`.
3. **Phiên kẹt `CANCEL_REQUESTED` hoặc `RECONCILING`:** Tuyệt đối không sửa tay sang `CANCELLED`/`COMPLETED` (`ERR-015`). Gọi `POST http://127.0.0.1:4790/tick` hoặc `GET /api/runtime/v1/runs/<runId>?reconcile=1`.
4. **Outbox tồn đọng (`projection_backlog > 0`):** Nếu tệp `<dept>/YEU-CAU/agent_tasks.json` hoặc `task_id` chưa tồn tại, projector giữ trạng thái `PENDING` (KHÔNG bao giờ báo `APPLIED` giả — `F-04`) và giữ `runtime_claims` đến khi ghi & đọc kiểm tra lại thành công. Khắc phục tệp đầu việc rồi gọi `POST http://127.0.0.1:4790/tick`.
5. **Từ chối lưu trữ Workspace (`409 DEPENDENCY_ACTIVE` — `F-03`):** Workspace bị chặn lưu trữ nếu còn run đang chạy, child run đang chạy, run `SUCCEEDED` nhưng nghiệm thu còn `NOT_READY`/`PENDING`, hoặc `GIT_WORKTREE` còn thay đổi chưa commit (`git status --porcelain`). Hệ thống **không bao giờ** fallback sang `fs.rmSync` khi `git worktree remove` thất bại.

---

## 4. Ma trận Truy vết Bằng chứng Kiểm định Thực đo (`02/12/2026` — Trung thực, không nói quá `ERR-003`)

| Hạng mục / Tiêu chí | Loại bằng chứng thực chạy | Tệp / Assertion truy vết | Kết quả |
|---|---|---|---|
| **`PROBE-01`..`PROBE-08` (Audit Ban Giám sát)** | Re-run đủ 8 kịch bản kiểm chứng cô lập (`verify_8_probes.cjs`) + tích hợp vĩnh viễn vào `tests/runtime-v2.test.ts` | `failedGuards: 0` (`8/8 PASS_EXPECTED_GUARD`) | **PASS** |
| **`AC-01` & `F-06` (Capability + Paseo honest)** | Unit/Contract test độc lập phiên bản host (`overrideVersion: 0.11.0-beta.5` & `0.18.2`), `cancel` pending -> `UNKNOWN`, `archive` -> `FAILED` | `tests/runtime-v2.test.ts` (`AC-01 & F-06`) | **PASS** |
| **`AC-02` & `F-09` (`PROBE-07` Idempotency)** | Semantic fingerprint matrix 8 trường (`prompt`, `permission_mode`, `model`, `provider`, `effort`, `deadline`, `handoff_id`, `origin_run_id`) -> `409 IDEMPOTENCY_CONFLICT` + active claim `409` | `tests/runtime-v2.test.ts` (`AC-02 & F-09`) | **PASS** |
| **`AC-03` (Ambiguous create / reconcile)** | Fault injection `MockRuntimeAdapter` (`LOST_AFTER_CREATE`, `AMBIGUOUS_DUPLICATES`) | `tests/runtime-v2.test.ts` (`AC-03`) | **PASS** |
| **`AC-04` & `F-07` (`PROBE-08` Concurrency/Fencing)** | SQLite WAL `BEGIN IMMEDIATE` `reserveDispatchSlot` cap=2 trên 8 run (đúng 2 `RUNNING`, 6 `QUEUED`), kiểm tra owner/expiry fencing và chặn cướp session lease chưa reconcile | `tests/runtime-v2.test.ts` (`AC-04 & F-07`, `AUDIT U-03 & U-04`) | **PASS** |
| **`AC-05`..`AC-08`, `AC-24` (Permission/Cancel/Stop)** | Fault injection + Emergency Latch file + Rescue Journal + Idempotent replay dưới Emergency Stop | `tests/runtime-v2.test.ts` (`AC-05`, `AC-06`, `AC-07`, `AC-08 & AC-24`) | **PASS** |
| **`AC-09` & `F-10` (Cursor/Pagination/Epoch)** | 550 events phân trang, lưu `last_cursor` trong SQLite, epoch 2 thu hồi artifact cũ & hủy hiệu lực `PASSED` về `PENDING` | `tests/runtime-v2.test.ts` (`AC-09 & F-10`) | **PASS** |
| **`AC-10`, `AC-13`, `F-02`, `F-04` (`PROBE-01/02/06`)** | Server-owned acceptance, đọc lại thật `<dept>/YEU-CAU/agent_tasks.json`, giữ claim trước khi projection xong, chặn stale attempt, chặn file mất/sửa/hash giả/check fail | `tests/runtime-v2.test.ts` (`AC-10..F-04`, `AUDIT U-02`, `AUDIT U-03 & U-04`) | **PASS** |
| **`AC-11`, `AC-12`, `AC-14`, `F-03` (`PROBE-05`)** | Git worktree thật + NTFS junction thật + chặn copy nguồn khi không có workspace + chặn `.env.local` + chặn archive khi `PENDING` hoặc dirty worktree | `tests/runtime-v2.test.ts` (`AC-11..F-03`, `AC-12 & F-03`) | **PASS** |
| **`AC-15`..`AC-18`, `AC-23`, `F-01`, `F-08` (`PROBE-03/04`)** | Resource auth matrix theo phòng ban, token revocation mid-stream, HR fail-closed khi hỏng config, chặn `FIXTURE-*` & sai phòng & handoff giả/hết hạn & model ngoài routing, HMAC webhook | `tests/runtime-v2.test.ts` (`AC-15..AC-23`, `AC-16 & F-08`, `AC-17`, `AC-18 & F-01`) | **PASS** |
| **CRM Clone `customer_crm` -> `nextai_corp` & Backup** | Chạy thật trên MySQL 8.4.3 (`:3306`): đối soát từng bảng 13/13 `MATCHED` (`14,906` tổng dòng) + sinh file backup `4.75 MB` | `npm run crm:clone` + `npm run db:backup` | **PASS** |
| **TypeScript & Next.js Production Build** | `tsc --noEmit` + `npm run build` trên cả `1COMPANY` và `MINHCHAU` + Live HTTP verify (`:3000`, `:9999`, `:4790`) | Kiểm chứng thực địa ngay sau đồng bộ | **PASS** |

> **Ghi chú trung thực giới hạn hiện tại:** Bộ kiểm thử tự động sử dụng SQLite WAL, Git worktree, NTFS junction và filesystem thật trong fixture cô lập, còn backend thực thi trong unit/contract test dùng `MockRuntimeAdapter`; kiểm định live HTTP xác minh dịch vụ `:3000`, `:9999`, `:4789`, `:4790` và DB `nextai_corp` đang vận hành thực tế. PoC Orca (`U-06`) và Mobile/Voice (`RT-11`/`RT-12`) chưa thuộc phạm vi gói vá này.
