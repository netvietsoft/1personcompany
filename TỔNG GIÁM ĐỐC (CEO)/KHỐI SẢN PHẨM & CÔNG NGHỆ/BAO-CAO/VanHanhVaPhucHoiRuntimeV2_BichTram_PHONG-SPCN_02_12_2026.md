# SỔ TAY VẬN HÀNH & PHỤC HỒI SỰ CỐ — NEXTAI RUNTIME COORDINATOR v2 (`RT-13`)

- **Đơn vị ban hành:** Khối Sản phẩm & Công nghệ (`PHONG-SPCN`) — Giám đốc Công nghệ AI **Bích Trâm (`NV-AI-062`)**
- **Ngày ban hành:** `02/12/2026`
- **Đặc tả đối chiếu:** `BAN GIÁM SÁT & KIỂM SOÁT NỘI BỘ/BAO-CAO/DacTaPhatTrienNextAIRuntimeVaDieuPhoiAgents_Codex_PHONG-BGS_02_12_2026.md`
- **Phạm vi đã triển khai & xác thực:** Đợt A + Đợt B + Đợt C (`RT-00`..`RT-10`, `RT-13`; Đợt D Mobile App/Voice `RT-11`/`RT-12` tách riêng theo đặc tả).

---

## 1. Kiến trúc & Ma trận Dịch vụ Thực tế

| Dịch vụ | Cổng / File | Vai trò | Kiểm tra nhanh |
|---|---|---|---|
| **NextAI Web Portal (Minh Châu)** | `http://127.0.0.1:9999` | Giao diện Chủ tịch + API `/api/runtime/v1/*` + Webhook `/api/integrations/v1/*` | `GET /api/runtime/v1/hosts` |
| **NextAI Web Portal (1COMPANY)** | `http://127.0.0.1:3000` | Môi trường mẫu & chuẩn đồng bộ Tập đoàn | `GET /api/runtime/v1/hosts` |
| **NextAI Durable Session Daemon v2** | `http://127.0.0.1:4789` | Giữ tiến trình CLI ấm (`agy` stream-json, `codex`, `claude`) + auto-hibernate/resume | `GET http://127.0.0.1:4789/health` |
| **NextAI Runtime Coordinator Daemon** | `http://127.0.0.1:4790` | Theo dõi lease 10s, gắn cờ `STALE` > 30s, hết hạn permission/queue, dọn claim treo | `GET http://127.0.0.1:4790/health` |
| **Store ACID cục bộ (SQLite WAL)** | `00-BAO-CAO-CHU-TICH/runtime_v2.sqlite` | Kho trạng thái bền vững (`BEGIN IMMEDIATE` + nested `SAVEPOINT`), parity 1:1 với MySQL DDL `001_runtime_v2_core.sql` | `npm run db:migrate` (khi MySQL 3306 chạy) |
| **Emergency Stop Latch độc lập DB** | `00-BAO-CAO-CHU-TICH/RUNTIME_EMERGENCY_LATCH.json` | Khóa dừng khẩn ngay cả khi DB gặp sự cố + nhật ký append-only `RUNTIME_EMERGENCY_JOURNAL.jsonl` | `GET/POST /api/runtime/v1/emergency-stop` |

### Ma trận năng lực Backend thực đo trên host (`baseline_matrix.json`)
- **`native` (`durable-session-host-v2`)**: Hỗ trợ đầy đủ `queue` / `steer` / `interrupt`, confirmed cancel, history cursor, labels lookup.
- **`paseo` (`0.11.0-beta.5`)**: Phiên bản beta < `0.18.2`, **chủ động khai báo trung thực** `supports_worktree: false`, `supports_labels_lookup: false`, `supports_turn_identity: false` — mọi lệnh đòi tính năng vượt khả năng bị từ chối rõ ràng với `422 UNSUPPORTED_CAPABILITY` (`ERR-003`).

---

## 2. Quy trình Khởi động & Dừng chuẩn

### Khởi động toàn bộ dịch vụ nền (Windows PowerShell)
```powershell
# 1. Chạy Durable Session Daemon v2 (:4789)
$env:NEXTAI_DAEMON_PORT = "4789"
$env:NEXTAI_GROUP_ROOT = "E:\MINHCHAU"
node E:\MINHCHAU\00-BAO-CAO-CHU-TICH\web-portal\scripts\nextai-daemon.mjs

# 2. Chạy Runtime Coordinator Daemon (:4790)
$env:NEXTAI_COORDINATOR_PORT = "4790"
$env:NEXTAI_GROUP_ROOT = "E:\MINHCHAU"
node E:\MINHCHAU\00-BAO-CAO-CHU-TICH\web-portal\scripts\runtime-coordinator.mjs

# 3. Chạy Web Portal (:9999)
$env:PORT = "9999"
$env:NEXTAI_GROUP_ROOT = "E:\MINHCHAU"
cd E:\MINHCHAU\00-BAO-CAO-CHU-TICH\web-portal
npx next start -H 0.0.0.0 -p 9999
```

### Chạy Migration MySQL (khi Docker MySQL `:3306` bật)
```powershell
cd 00-BAO-CAO-CHU-TICH\web-portal
npm run db:migrate
```

---

## 3. Quy trình Xử lý 5 Tình huống Sự cố Trọng yếu

### Tình huống 1: Chủ tịch bật Dừng Khẩn (`Emergency Stop`)
1. Bấm **Bật Dừng khẩn** trên `/cai-dat-he-thong` (hoặc `POST /api/runtime/v1/emergency-stop` với `{"active": true, "reason": "..."}`).
2. Hệ thống lập tức ghi **cả hai nơi**: `RUNTIME_EMERGENCY_LATCH.json` (độc lập DB) và `SYSTEM_CONTROL_STATE.json`.
3. Mọi yêu cầu tạo run mới (`POST /api/runtime/v1/runs`), nhắn tin mới, duyệt `allow` permission và webhook trigger mới bị chặn ngay (`423 EMERGENCY_STOP_ACTIVE` / `BLOCKED_POLICY`).
4. **Vẫn cho phép**: xem trạng thái (`GET`), replay lệnh idempotent đã ghi trước đó (`AC-24`), từ chối `deny` permission và hủy phiên (`POST /api/runtime/v1/runs/:id/cancel`).

### Tình huống 2: Dừng khẩn khi Store/DB bị lỗi (`DB Outage Rescue Cancel` — `AC-08`)
1. Gửi `POST /api/runtime/v1/runs/<runId>/cancel?rescue=1` (có kèm PIN Chủ tịch hoặc Bearer token scope `runtime:cancel`).
2. Coordinator đọc `00-BAO-CAO-CHU-TICH/RUNTIME_RECOVERY_CHECKPOINTS.json`, gọi trực tiếp `adapter.cancel(...)` ra backend và ghi biên nhận bất biến vào `RUNTIME_EMERGENCY_JOURNAL.jsonl`.
3. Khi DB phục hồi, đối chiếu `RUNTIME_EMERGENCY_JOURNAL.jsonl` và gọi `GET /api/runtime/v1/runs/<runId>?reconcile=1` để đồng bộ hóa.

### Tình huống 3: Phiên kẹt `CANCEL_REQUESTED` hoặc `RECONCILING`
- **Không bao giờ sửa tay trạng thái thành `CANCELLED` hoặc `COMPLETED` khi chưa có biên nhận backend (`ERR-015`).**
- Gọi `GET /api/runtime/v1/runs/<runId>?reconcile=1` để đối soát với backend:
  - Nếu tìm thấy đúng 1 session khớp correlation -> tự gắn kết và cập nhật trạng thái thật.
  - Nếu 0 hoặc >1 session khớp -> giữ `RECONCILING` kèm danh sách ứng viên để quản trị viên xác minh.

### Tình huống 4: Outbox tồn đọng (`projection_backlog > 0`)
- Kiểm tra sức khỏe tại `GET http://127.0.0.1:4790/health` hoặc bảng **Điều phối Runtime v2** trên `/cai-dat-he-thong`.
- Nguyên nhân thường gặp: khóa file tạm trên `agent_tasks.json`. Sau khi gỡ khóa, lần nghiệm thu hoặc vòng lặp `drainRuntimeOutbox()` tiếp theo sẽ tự áp dụng bù idempotent (`runtime_applied_operations` chống ghi lặp).

### Tình huống 5: Từ chối lưu trữ Workspace (`409 DEPENDENCY_ACTIVE`)
- Không tự xóa thủ công thư mục trong `.nextai-worktrees/` khi hệ thống trả `409 DEPENDENCY_ACTIVE`.
- Kiểm tra run gắn với workspace đã kết thúc (bao gồm mọi child run) và đã xuất artifact hợp lệ ra `BUSINESS DATA/OUT/` rồi mới gọi `POST /api/runtime/v1/workspaces/<wsId>/archive` kèm `If-Match`.

---

## 4. Bằng chứng Kiểm định Tự động & Thực địa (`02/12/2026`)

| Hạng mục kiểm định | Kết quả thực tế | Phân loại |
|---|---|---|
| `npx tsc --noEmit` (`1COMPANY`) | **PASS (0 errors)** | Static Typecheck |
| `npm test` (`1COMPANY` & `MINHCHAU` — `tests/runtime-v2.test.ts`) | **16/16 PASS (0 fail)** phủ `AC-01`..`AC-19`, `AC-22`, `AC-23`, `AC-24` | Contract + Fault-Injection + Real Git Worktree + Real NTFS Junction + Real SQLite WAL |
| `npm run build` (`1COMPANY` & `MINHCHAU`) | **PASS (0 errors)**, đủ 16 route `/api/runtime/v1/*` + `/api/integrations/v1/[connectorId]/events` | Production Build |
| Live HTTP Probe (`:9999`, `:3000`, `:4789`, `:4790`) | **ALL_PASS** (`202` create, `200` replay, SSE `text/event-stream`, workspace archive, trigger dry-run + `If-Match` PATCH, unsigned webhook `401`) | Live Endpoint Verification |
| CI Workflow (`.github/workflows/runtime-ci.yml`) | Đã tạo ma trận `windows-latest` + `ubuntu-latest` chạy typecheck, `npm test`, `npm run build` | CI Automation |
