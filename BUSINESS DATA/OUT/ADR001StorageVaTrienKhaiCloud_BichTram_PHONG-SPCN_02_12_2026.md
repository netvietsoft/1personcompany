# ADR-001: KIẾN TRÚC LƯU TRỮ (`SQLite WAL` + `MySQL 8.4`), CLONE `customer_crm` & LỘ TRÌNH TRIỂN KHAI CLOUD

- **Mã ADR:** `ADR-001` (`F-11` / `U-05`)
- **Đơn vị ban hành:** Khối Sản phẩm & Công nghệ (`PHONG-SPCN`) — Giám đốc Công nghệ AI **Bích Trâm (`NV-AI-062`)**
- **Ngày ban hành:** `02/12/2026`
- **Trạng thái:** **ACCEPTED** (Đã áp dụng thực tế cho NextAI v5.7 + Runtime Coordinator v2.1)

---

## 1. Bối cảnh & Vấn đề cần chốt kiến trúc

1. **Nguồn dữ liệu khách hàng cũ (`customer_crm` tại `D:\SetupC\WWW\crm`):** Trước ngày 02/12/2026, NextAI Portal kết nối chéo sang database `customer_crm` thuộc repo ngoài (`D:\SetupC\WWW\crm`). Cách ghép chéo này không thể đóng gói tự trị khi chuyển NextAI lên Cloud Server (VPS / Docker / Managed MySQL).
2. **Kiến trúc lưu trữ Runtime Coordinator v2 (`F-11` từ Audit Ban Giám sát):** Cần phân định rõ ràng và trung thực (`ERR-003`) giữa:
   - **Runtime Control-Plane cục bộ (`runtime_v2.sqlite`, SQLite WAL)** — đang vận hành thực tế cho điều phối đơn máy (single-host), và
   - **Cơ sở dữ liệu Doanh nghiệp & Khách hàng (`nextai_corp`, MySQL 8.4)** — phục vụ dữ liệu Tập đoàn, CRM Đa kênh (`users`, `orders`, `order_items`, `viettel_customers`, `msg_pages`, `msg_contacts`, `msg_conversations`, `store_integrations`, `rank_configs`, `order_sources`) và sẵn sàng đưa lên Cloud Managed MySQL.

---

## 2. Quyết định Kiến trúc (Single Source of Truth theo tầng)

| Tầng dữ liệu | Engine thực chạy | Đường dẫn / Database | Vai trò & Giới hạn thực tế |
|---|---|---|---|
| **Dữ liệu Doanh nghiệp & CRM Khách hàng** | **MySQL 8.4** (`mysql2/promise`) | `nextai_corp` (Local `:3306` hoặc Cloud `DATABASE_URL` + `MYSQL_SSL=true`) | **Source of Truth** cho 13 bảng CRM đã clone tự chủ (`4,602` users / `4,598` khách hàng, `4,856` đơn hàng, `5,039` chi tiết đơn, `23` Viettel Post, `182` hội thoại/liên hệ Pancake/Zalo/Messenger, `3` Fanpage, `4` kênh đồng bộ) + bảng doanh nghiệp. **Không còn bất kỳ phụ thuộc nào vào `D:\SetupC\WWW\crm` hay DB `customer_crm`!** |
| **Runtime Coordinator State (Single-Host)** | **SQLite WAL** (`node:sqlite`, `BEGIN IMMEDIATE`, `busy_timeout=5000`) | `<NEXTAI_GROUP_ROOT>/00-BAO-CAO-CHU-TICH/runtime_v2.sqlite` | **Source of Truth** cho điều phối run/claim/fencing/events/acceptance/outbox trên mô hình 1 host (Web Portal + `runtime-coordinator.mjs :4790` + `nextai-daemon.mjs :4789`). Không tuyên bố runtime đang ghi trực tiếp vào MySQL. |
| **Emergency Stop & Rescue Checkpoints** | **Local JSON / JSONL độc lập DB** | `RUNTIME_EMERGENCY_LATCH.json`, `RUNTIME_RECOVERY_CHECKPOINTS.json`, `RUNTIME_EMERGENCY_JOURNAL.jsonl` | Hoạt động ngay cả khi SQLite/MySQL gặp sự cố (`AC-08`, `AC-24`). |
| **Hồ sơ nghiệp vụ & Báo cáo** | **Filesystem có khóa (`wx` lockfile)** | `<dept>/YEU-CAU/agent_tasks.json`, `BUSINESS DATA/OUT/` | Đọc/ghi qua `event-projector.ts` + xác minh đọc lại (`read-back verify`) trước khi đánh dấu `APPLIED` và nhả claim (`F-04`). |

---

## 3. Quy tắc Migration, Backup & Restore (`100% Cloud-Portable`)

### 3.1. Migrations có phiên bản & checksum
- **SQLite Runtime (`store.ts`):** `001_runtime_v2_core.sql` + `002_runtime_observation_cursor.sql` (`ALTER TABLE runtime_observations ADD COLUMN last_cursor TEXT` kiểm tra an toàn qua `PRAGMA table_info`).
- **MySQL Doanh nghiệp & CRM (`scripts/db-migrate.mjs`):**
  - `database/migrations/001_runtime_v2_core.sql`
  - `database/migrations/002_nextai_crm_customers.sql` (tự khép kín 13 bảng CRM chuẩn MySQL 8.4, đã gỡ các FK ngoại lai trỏ sang bảng không clone).
  - Hỗ trợ đầy đủ cả `DATABASE_URL` (chuẩn Cloud: Railway, PlanetScale, AWS RDS, DigitalOcean, TiDB, Aiven, VPS) lẫn cặp biến `MYSQL_HOST/PORT/USER/PASSWORD/DATABASE` + `MYSQL_SSL=true`.

### 3.2. Bộ lệnh Chuẩn hóa Clone · Backup · Restore (MySQL + SQLite Runtime)
```powershell
# 1. Clone 1 lần từ customer_crm (local cũ) -> nextai_corp (DB riêng của NextAI) + đối soát số dòng 100%
npm run crm:clone

# 2. Chạy migration schema chuẩn lên bất kỳ MySQL Local hoặc Cloud nào
npm run db:migrate

# 3. Sao lưu toàn bộ DB nextai_corp dưới `START TRANSACTION WITH CONSISTENT SNAPSHOT` (kèm SHA-256 từng bảng)
npm run db:backup
# -> Sinh file: backups/nextai_nextai_corp_YYYY-MM-DD.json.gz (14,906 dòng / 32 bảng, ~4.75 MB)

# 4. Khôi phục lên Cloud MySQL mới (fail-closed nếu thiếu bảng đích, xác minh checksum + COUNT(*) từng bảng sau nạp)
$env:DATABASE_URL = "mysql://user:pass@cloud-mysql-host:3306/nextai_corp"
$env:MYSQL_SSL = "true"
npm run db:migrate
npm run db:restore -- backups/nextai_nextai_corp_2026-12-02.json.gz

# 5. Sao lưu & Khôi phục gói SQLite Runtime v2 + Recovery Checkpoints + Emergency Latch (`VACUUM INTO` + SHA-256 manifest)
npm run runtime:backup
npm run runtime:restore -- backups/runtime_snapshot_<timestamp> --root "<TARGET_GROUP_ROOT>"
```

### 3.3. Kết quả Diễn tập Khôi phục Thực địa (`02/12/2026` — Đích trống cô lập)
- **Diễn tập MySQL (`nextai_corp` -> DB trống `nextai_restore_drill` -> dọn sạch sau đối soát):**
  - `db:backup` (`START TRANSACTION WITH CONSISTENT SNAPSHOT`): **`1,423 ms`** (`4,754,519 bytes`, `14,906` dòng).
  - `db:migrate` lên DB trống: **`18,049 ms`**.
  - `db:restore` toàn bộ 32 bảng + kiểm tra `COUNT(*)`: **`30,784 ms`** (`0` sai lệch).
  - So sánh **SHA-256 toàn bộ giá trị từng dòng/cột** giữa `nextai_corp` và `nextai_restore_drill` trên 10 bảng CRM lõi (`users` 4,602 · `orders` 4,856 · `order_items` 5,039 · `viettel_customers` 23 · `msg_pages` 3 · `msg_contacts` 182 · `msg_conversations` 182 · `store_integrations` 4 · `rank_configs` 5 · `order_sources` 7): **`10/10 sha256_match: true`, `content_sha256_mismatches: 0`**.
  - Tổng thời gian đo thực tế trên MySQL 8.4.3 local: **`59.7 giây`** (lưu ý: thời gian trên Cloud thực tế phụ thuộc băng thông mạng tới Cloud MySQL).
- **Diễn tập SQLite Runtime (`runtime_v2.sqlite` + checkpoints):** `VACUUM INTO` + khôi phục sang thư mục đích trống + đối soát `runs_count` và chặn file backup bị sửa đổi (tamper detection) -> **PASS** (được đưa vào test tự động `RE-AUDIT AC-08 & F-11` trong `tests/runtime-v2.test.ts`).

---

## 4. Lộ trình Triển khai lên Cloud (2 Kiến trúc Chuẩn)

### Phương án A — Khuyến nghị triển khai ngay (1 Cloud VPS Linux/Windows + Managed MySQL)
1. **Database:** Thuê Managed MySQL 8.4 (AWS RDS / DigitalOcean Managed MySQL / Aiven / TiDB Cloud) hoặc chạy container MySQL 8.4 có volume bền vững + snapshot hàng ngày.
2. **Chuyển dữ liệu:** Chạy `npm run db:migrate` và `npm run db:restore -- backups/nextai_nextai_corp_YYYY-MM-DD.json.gz` với `DATABASE_URL` + `MYSQL_SSL=true`.
3. **Ứng dụng (1 VPS duy nhất):** Chạy 3 process bằng `systemd` / `PM2` / Docker Compose trên cùng 1 persistent volume (`NEXTAI_GROUP_ROOT=/data/nextai`):
   - `next start -H 0.0.0.0 -p 3000` (Web Portal)
   - `node scripts/runtime-coordinator.mjs` (`:4790` — điều phối queue/lease/reconcile/outbox độc lập Portal)
   - `node scripts/nextai-daemon.mjs` (`:4789` — tiến trình CLI ấm)
4. **Reverse Proxy & Bảo mật:** Nginx/Caddy/Cloudflare Tunnel cấp HTTPS, đặt `CHAIRMAN_ACCESS_PIN` mạnh, chỉ cấp Bearer scoped token theo từng phòng ban, không mở trực tiếp cổng `:3306`, `:4789`, `:4790` ra Internet.

### Phương án B — Multi-Node Scale-Out (Pha sau khi có > 1 host worker)
- Khi tách nhiều máy chủ Web Portal / nhiều Coordinator Node cùng truy cập 1 kho dữ liệu:
  - Chuyển `RuntimeStore` sang driver MySQL (`001_runtime_v2_core.sql` đã có sẵn schema chuẩn MySQL 8.4) sử dụng `SELECT ... FOR UPDATE` / advisory locks, và giữ 1 active leader lease qua bảng `runtime_claims`.
  - Lưu `BUSINESS DATA/` trên Object Storage (S3/R2) kèm checksum SHA-256 trong `runtime_artifacts`.

---

## 5. Hậu quả & Ràng buộc đã chấp nhận
- **Ưu điểm:** NextAI hoàn toàn tự chủ 100% dữ liệu CRM & doanh nghiệp trong `nextai_corp`, đã diễn tập thực tế `db:backup` (`START TRANSACTION WITH CONSISTENT SNAPSHOT`) -> `db:migrate` -> `db:restore` sang DB trống với `0` sai lệch SHA-256 (`59.7 giây` đo local), kèm công cụ `runtime:backup`/`runtime:restore` (`VACUUM INTO`) cho SQLite.
- **Ràng buộc:** Ở kiến trúc Single-Host hiện tại, `runtime_v2.sqlite` (WAL) yêu cầu Portal và `runtime-coordinator.mjs` nằm trên cùng một máy/volume cục bộ (không đặt SQLite trên NFS/SMB). Nếu cần chạy nhiều host điều phối song song, bắt buộc thực hiện bước chuyển `RuntimeStore` sang MySQL ở Phương án B.


---

## 6. Bổ sung Kiến trúc Lưu trữ & Khôi phục v2.3 (`02/12/2026`)
- **Bảo toàn khóa chứng thực kiểm tra máy (`RUNTIME_ATTESTATION.key`):** `runtime-backup-restore.mjs` (format `nextai-runtime-sqlite-bundle-v2`) sao lưu và khôi phục kèm khóa HMAC `00-BAO-CAO-CHU-TICH/RUNTIME_ATTESTATION.key` (`0o600`), bảo đảm 100% biên nhận `runtime_check_receipts` tiếp tục xác thực thành công sau khi phục hồi DR sang máy chủ mới.
- **Bảo vệ ghi đè & toàn vẹn MySQL v3 (`db-backup-restore.mjs`):**
  - Toàn bộ chuỗi `DELETE` + `REPLACE INTO` + kiểm tra đối chiếu số dòng & SHA-256 chuẩn hóa chạy trong `START TRANSACTION` / `COMMIT` (tự động `ROLLBACK` khi có bất kỳ sai lệch nào; loại bỏ hoàn toàn `SET sql_mode = ''`).
  - Chỉ chuyển chuỗi ISO-8601 sang `Date` cho các cột kiểu `datetime`/`timestamp`/`date` (giữ nguyên chuỗi trong `varchar`/`text`/`json`).
  - Chặn tổ hợp cờ mâu thuẫn `--clean --merge`, chặn DB đích không rỗng thiếu `--clean`/`--merge`, và chặn bảng dư có dữ liệu ngoài snapshot (trừ khi bật `--allow-extra-tables`).
  - Kết quả diễn tập v2.3 thực địa trên MySQL 8.4.3 (`drill_mysql_v3.mjs`): **`32/32` bảng, `14,906` dòng, `20/20` bảng rỗng khớp chính xác, `mismatches: 0`, `content_digest_match: true`**.
- **Quy tắc vận hành Windows cho SQLite DR:** Luôn dừng cả Runtime Coordinator Daemon (`:4790`) và Web Portal (`:3000`/`:9999`) trước khi chạy `npm run runtime:restore -- <backup-dir> --allow-overwrite`.
