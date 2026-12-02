# Đặc tả phát triển NextAI: thực thi và điều phối agent

**Phiên bản tài liệu:** 1.0 — 02/12/2026  
**Đối tượng:** Tech Lead, Backend, Frontend, QA và Vận hành.  
**Trạng thái:** Đặc tả đề xuất để triển khai theo từng đợt; chưa phải tính năng đã xây hoặc đã nghiệm thu.  
**Người lập:** Codex — phiên phân tích cho Ban Giám sát.  
**Đích sản phẩm:** Một người có thể giao việc, theo dõi, can thiệp và nghiệm thu nhiều agent trong NextAI, với trạng thái phản ánh thực tế.

## 1. Đọc trước khi bắt đầu

Dev đọc mục 2–5 để hiểu hiện trạng và kiến trúc; mục 6–10 để triển khai backend; mục 11–12 cho client; mục 13–16 để chia ticket và nghiệm thu. Mục 17 chứa nguồn.

Chọn hướng **NextAI quản trị nghiệp vụ, Paseo là một backend thực thi**. Giữ backend native NextAI đang có. Đóng gói các khác biệt sau một adapter; không viết lại toàn bộ Paseo và không buộc mọi công việc phải đi qua Paseo.

Bảy năng lực cần bổ sung: workspace riêng; SDK/events; giao tiếp agent; tự động hóa theo sự kiện; client desktop/mobile; voice; kiểm thử tự động. Bốn năng lực nền tảng đầu cùng CI được làm trước, client riêng và voice làm sau.

Tên API, bảng dữ liệu, interface, cấu hình và chỉ tiêu dưới đây là **hợp đồng mới đề xuất**, trừ phần ghi rõ “hiện có”. Dev không được giả định chúng đã tồn tại trong repository.

## 2. Hiện trạng phải kế thừa

Prefix **portal/** trong tài liệu là **00-BAO-CAO-CHU-TICH/web-portal/**. Mốc đọc: HEAD 5482386 cùng working tree ngày 02/12/2026; working tree có thay đổi đang diễn ra, vì vậy tìm theo symbol khi số dòng đã dịch chuyển.

| Thành phần hiện có | Bằng chứng và yêu cầu kế thừa |
|---|---|
| Thực thi native | nextai-daemon-service.ts / executeViaSelectedCli và scripts/nextai-daemon.mjs; giữ routing provider/model và cancel đang có |
| Hội thoại nhiều lượt | ceo-chat-service.ts truyền session_key, persist_session cho agy/codex/claude; không xây lại từ đầu hoặc gọi đây là phần hoàn toàn thiếu |
| Theo dõi job qua daemon | live-execution-state.ts đọc active_jobs khi daemon heartbeat còn mới; không thay bằng cờ RUNNING tĩnh |
| Paseo CLI adapter | agent-runtime-base.ts / launchPaseoFullToolAgent, getPaseoAgentLogs, sendPaseoFollowUp, stopPaseoAgent; có lưu mã phiên |
| Task nghiệp vụ | work-service.ts đọc/ghi agent_tasks.json theo phòng; CEO board là một bản điều phối liên quan; MySQL hiện được sync sau khi ghi JSON |
| Runtime jobs cũ | RUNTIME_EXECUTION_JOBS.json, hiện giới hạn 100 records; không dùng làm kho event lâu dài |
| Luồng nghiệp vụ đang chạy | Ads watchdog, outbound webhook báo cáo, deliverables, HR, routing, escalation và hậu kiểm; giữ hành vi hiện tại |
| Database | database/schema.sql và scripts/db-init.mjs; CREATE TABLE IF NOT EXISTS không thay thế versioned migration cho database đã tồn tại |

Các lỗi/khoảng trống phải xử lý trước khi tăng tải:

- ERR-015: stopPaseoAgent ghi STOPPED trước khi kiểm tra kết quả stop.
- Timeout lồng nhau 240s/300s/5m và fallback có thể tạo công việc trùng khi trạng thái phiên cũ chưa rõ. Mismatch xác nhận từ code; chưa tái hiện duplicate runtime.
- Một nhánh lấy exit 0 và wait_for_completion để ghi COMPLETED; task nền có tiến độ cố định 65%. Cần bỏ suy diễn tiến độ và thành công.
- Trong route /api/runtime đã đọc, worker claim đi trước guard emergency stop; PASEO_STOP đi sau guard nên có thể bị chặn khi cần dừng. Phải kiểm tra và sửa thứ tự guard cho toàn bộ đường tương ứng.
- default_send_mode có trong cấu hình/UI nhưng chưa thấy nối đầy đủ với hành vi runtime.
- Launcher Paseo truyền company root; chưa tạo workspace riêng cho từng tác vụ code.
- GET runtime/event/client mới cần hợp đồng xác thực rõ; không suy ra lớp mạng ngoài đã bảo vệ mọi route.

Paseo trên máy được kiểm tra trước đó là 0.11.0-beta.5; stable upstream khi đọc là v0.18.2; tài liệu tham chiếu thuộc main tại commit 197e84c33713ca88ad5608ce1eef5efd74f14ae3. **Không áp thẳng API main lên bản beta**. Đợt đầu phải chốt và pin cặp SDK/daemon đã kiểm thử.

## 3. Phạm vi, quyền và kết quả cần đạt

### 3.1 Phạm vi triển khai

1. Một coordinator NextAI chạy nền, ghi nhận việc bền vững và điều khiển adapter.
2. Adapter Paseo SDK cùng adapter native, capability detection và đối soát trạng thái.
3. Workspace/worktree và bàn giao artifact.
4. Hợp đồng message/parent–child cho các vai trò đã có.
5. Inbound events/triggers, chạy thử quy tắc và lịch sử xử lý.
6. UI runtime trong Portal; client desktop/mobile và voice theo đợt riêng.
7. Unit, contract, integration, E2E, CI và bộ kiểm thử gián đoạn.

Không đưa vào đợt này việc thay toàn bộ mô hình công ty, chuyển tất cả dữ liệu sang DB, thay Ads watchdog đang chạy, tự động publish/merge hàng loạt hoặc tạo nhân sự ngoài HR. AO có thể là adapter tương lai; không thêm một scheduler AO vào cùng job trong phạm vi MVP.

### 3.2 Phân công trách nhiệm

- **SP&CN:** triển khai mã hạ tầng, API, client, migration và test theo phạm vi giao việc.
- **VPCT:** phối hợp quản lý vùng 00-BAO-CAO-CHU-TICH và các tài sản điều hành; xác định handoff khi ticket chạm dữ liệu sở hữu khác.
- **VHHT:** host, service lifecycle, backup/restore và runbook vận hành.
- **HR:** xác nhận mapping nhân sự/role/model hiện hữu; việc tạo runtime session không tự tạo nhân viên mới.
- **BGS:** kiểm tra độc lập các bằng chứng nghiệm thu và lỗi trạng thái.
- Ticket chạm TOOLS phải ghi phạm vi file cụ thể. Không sửa dữ liệu phòng khác qua đường tắt.

Tuân thủ Rule_for_Agents và CT-08/CT-09. Input BUSINESS DATA/IN chỉ đọc; kết quả xuất OUT hoặc vùng phòng sở hữu, tên artifact theo quy định. Không dùng prompt nhắc “chỉ đọc” làm bằng chứng đã cưỡng chế quyền hệ điều hành.

## 4. Kiến trúc mục tiêu và nguồn dữ liệu chuẩn

```mermaid
flowchart TD
  UI["Portal / NextAI clients"] --> API["API: auth, policy, validate"]
  EVT["Webhook hoặc Hub bridge"] --> INBOX["Event inbox và trigger rules"]
  INBOX --> API
  API --> DB["MySQL: commands, runs, claims, events, outbox"]
  DB <--> CO["NextAI runtime coordinator"]
  CO --> PA["Paseo adapter"]
  CO --> NA["Native NextAI adapter"]
  PA --> PD["Paseo daemon và provider sessions"]
  NA --> ND["NextAI daemon hiện có"]
  CO --> QA["Artifact validation / acceptance"]
  QA --> OUT["Outbox và task projection writer"]
  OUT --> TASK["Task JSON / CEO board / HR / hậu kiểm"]
  DB --> STREAM["Snapshot + SSE"]
  STREAM --> UI
```

### 4.1 Quyết định kỹ thuật mặc định

- Dùng **MySQL 8.4 hiện thuộc stack dự án** làm nguồn chuẩn cho metadata runtime mới. Không thêm Redis/Kafka trong MVP. Không tuyên bố DB hiện đang online; bước cài đặt phải probe thực tế.
- Coordinator là tiến trình nền Node/TypeScript riêng, có service start/stop/health. **Không giữ worker trong request Next.js, setTimeout của route hoặc tab trình duyệt.**
- NextAI sở hữu lịch nghiệp vụ, ngân sách, retry và acceptance. Paseo sở hữu phiên/provider/turn. Một task attempt chỉ có một execution owner.
- SDK chỉ chạy phía server. Portal dùng snapshot/SSE của NextAI; không gửi daemon credential hoặc raw filesystem path cho browser.
- Tối đa 2 lượt agent hoạt động đồng thời lúc rollout, cấu hình được. Giới hạn này là tài nguyên thực thi, không phải giới hạn nhân sự HR.
- Kết nối ban đầu một host local; mô hình dữ liệu có host_id để mở rộng. Multi-host thực thi là ticket sau khi local contract đạt.

### 4.2 Quyền ghi từng loại dữ liệu

| Entity | Nguồn chuẩn | Quyền ghi |
|---|---|---|
| Task nghiệp vụ và phân công | agent_tasks.json hiện tại, qua domain writer | Các API hiện có được nối vào cùng writer; không để backend tự sửa JSON |
| CEO board, HR Action | Projection từ task và runtime theo quy tắc | Writer/outbox; không có logic trạng thái độc lập trong từng adapter |
| Run/session mapping, command, lease, runtime events | Các bảng MySQL mới | Coordinator và API service theo transaction/CAS |
| Hội thoại/tool timeline gốc | Daemon/provider tương ứng | Adapter đọc và lưu cursor; NextAI lưu event chuẩn hóa và bản lịch sử cần cho UI |
| Artifact và acceptance receipt | File output + metadata/hash trong DB | Exporter và validator, có dấu vết actor/policy |
| JSON runtime cũ | Projection tương thích tối đa 100 mục nếu còn UI cũ | Một projector; không được claim/retry từ projection |
| MySQL agent_tasks cũ | Bản sync nghiệp vụ như hiện tại | Không coi bảng sync cũ là hàng đợi runtime mới |

**Xử lý giao dịch DB–JSON:** commit acceptance cùng outbox trong DB; domain writer áp dụng outbox theo operation_id, kiểm tra version và lưu applied operation để replay an toàn. Nếu write JSON lỗi, giữ projection_pending, retry writer; không chạy lại agent. “Đã nghiệm thu, chờ đồng bộ” phải được phân biệt với “công việc chưa chạy”.

Các mutation đang cùng ghi một agent_tasks.json/CEO board phải dùng chung cơ chế lock liên tiến trình + version hoặc được đưa qua một writer duy nhất. Atomic rename hiện có không đủ chống mất cập nhật. Runtime writer mới không được chạy song song với legacy writer chưa phối hợp trên cùng tài liệu.

Nếu không ghi được DB: không tạo run mới hoặc gửi lệnh thay đổi mới tới daemon. Ngoại lệ **dừng khẩn** được thực hiện theo mục 7.5 qua đường cứu hộ có ghi receipt cục bộ và đối soát sau; không gán trạng thái đã dừng khi chưa xác nhận.

## 5. Mô hình dữ liệu và invariant

### 5.1 Phân biệt bốn định danh

- **task_id:** mục tiêu nghiệp vụ, nhân sự và tiêu chí nghiệm thu.
- **run_id:** một attempt thực hiện task; retry tạo run mới, không ghi đè lịch sử.
- **session_id:** mã nội bộ NextAI ánh xạ host + backend session; một hội thoại có thể chứa nhiều turn.
- **turn_id:** lượt provider xử lý một prompt; chỉ event đúng lượt mới được dùng kết thúc run liên quan.

MVP: một run gắn một lượt xử lý chính. Message queue/interrupt tạo execution record cho lượt mới trước khi gửi; steer bổ sung cho lượt đang có và giữ cùng run. Nếu backend không cung cấp nhận diện turn đáng tin cậy, adapter phải serialize hoạt động và đối soát; không gán event “gần nhất” theo thời gian để đoán.

### 5.2 Các bảng mới tối thiểu

| Bảng | Trường chính và ràng buộc |
|---|---|
| runtime_hosts | host_id, backend, version, capability_snapshot, secret_ref, health/last_seen; không chứa plaintext secret trong API |
| runtime_sessions | id, host_id, external_agent_id, employee_id, department_id, workspace_id, provider/model, parent_session_id; unique(host_id, external_agent_id) |
| runtime_runs | id, task_id, task_revision, attempt_no, runtime, host_id, session_id nullable, external_turn_id nullable, run_state, acceptance_state, actor, policy_snapshot, deadline, version, timestamps; unique(task_id, attempt_no) |
| runtime_commands | id, company_id, actor_id, operation, idempotency_key, request_hash, payload_ref hoặc payload được bảo vệ, run_id, dispatch_state, backend_receipt, result; unique(company_id, actor_id, operation, idempotency_key) |
| runtime_claims | task_id primary key, run_id unique, owner_id, lease_until, fencing_token; khóa task chưa kết thúc |
| runtime_session_claims | session_id primary key, run_id, owner_id, lease_until, fencing_token; một lượt foreground trên một session |
| runtime_events | event_id, run_id, event_seq, event_type, source_event_key, source_cursor, payload, occurred_at, received_at; unique(run_id,event_seq) và unique source key khi có |
| runtime_messages | message_id, source/target session, source/target run, handoff_id, mode, payload_hash, delivery_state, receipt; liên kết command để chống gửi trùng |
| runtime_observations | session_id, observer_owner, source_epoch/seq, projection_version, history_complete, last_observed_at; cursor được commit cùng event đã xử lý |
| runtime_permissions | permission_id, session_id, run_id/turn_id, request_hash, status, expires_at, decision_actor, decision_receipt; quyền hết hạn không được dùng cho lượt mới |
| runtime_finish_subscriptions | subscription_id, parent/child session và run, ownership_policy, observed_outcome_version, notification_id, delivery_state; phục hồi được sau restart |
| runtime_workspaces | id, repo_id, backend_workspace_id, kind, canonical_path nội bộ, base_commit, branch, task_id, lifecycle, retention_until |
| runtime_artifacts | id, run_id, output_relative_path, media_type, byte_size, sha256, validation_result, exporter_version |
| runtime_acceptance | id, run_id, criteria_version, artifact_hashes, checks, decision, actor, timestamps; receipt bất biến, quyết định mới tạo receipt mới |
| runtime_outbox | operation_id unique, aggregate_id/version, target, payload, delivery_state, attempts |
| integration_events / trigger_rules / trigger_runs | source delivery ID và payload hash, rule version, match result, task/run mapping, status và receipt; unique theo nguồn và delivery ID |

Schema dùng UTC cho timestamps; UI hiển thị Asia/Bangkok. ID server sinh, opaque; ví dụ trong tài liệu chỉ là fixture. JSON payload có schema_version, giới hạn kích thước, dữ liệu nhạy cảm được che khi trả client.

Coordinator phải đọc lại được nội dung command sau restart từ payload/ref bất biến, không chỉ có hash hoặc pointer tới task đã bị sửa. Prompt/attachment snapshot thuộc quyền bảo vệ dữ liệu; secrets lưu bằng tham chiếu. Lưu các capability/version đã dùng để giải nghĩa receipt sau nâng cấp.

Cần tạo migration runner với bảng schema_migrations, version/checksum và lock migration. MySQL DDL không luôn rollback như transaction dữ liệu; migration phải có precondition/postcondition và hướng phục hồi. Không chỉ chỉnh CREATE TABLE IF NOT EXISTS.

### 5.3 Invariant bắt buộc

1. Một task có tối đa một attempt đang sở hữu claim. Claim giữ qua giai đoạn SUCCEEDED kỹ thuật, PENDING acceptance và đồng bộ kết quả; chỉ nhả sau quyết định nghiệp vụ đã áp dụng hoặc quyết định đóng attempt/retry tường minh. Run dự kiến trong queue chưa được giữ active claim.
2. Một session có tối đa một lượt foreground được NextAI sở hữu; queue không khởi chạy lượt kế tiếp khi lượt cũ chưa xác nhận kết thúc và artifact cần giữ chưa được chụp/xuất ổn định. Task claim và session claim có vòng đời khác nhau.
3. Không có employee_id/department/model hợp lệ theo policy thì không tạo runtime session.
4. Lease hết hạn không chứng minh agent đã dừng. Worker mới chỉ đối soát; không tự tạo phiên thay thế.
5. Mọi mutation từ coordinator phải kiểm tra fencing_token/version. Token chỉ ngăn writer cũ ghi DB; không được coi là đã hủy lệnh đang bay tới daemon.
6. Không có artifact/acceptance phù hợp thì task không chuyển COMPLETED hoặc DIRECTOR_RESOLVED theo đường runtime mới.
7. Event của run/turn cũ không được đổi trạng thái run mới.
8. Sau technical outcome phải xuất artifact và acceptance trước cleanup. Không xóa lịch sử để giảm số bản ghi.
9. Một event delivery/rule version chỉ sinh tối đa một task/run mapping được ghi nhận. Hiệu ứng ngoài hệ thống không được quảng cáo exactly-once.

## 6. State machine và hợp đồng adapter

### 6.1 Runtime state mới, tách khỏi task status cũ

```text
QUEUED -> STARTING -> RUNNING -> SUCCEEDED
                     |  |      FAILED
                     |  +----> WAITING_PERMISSION -> RUNNING
                     +-------> CANCEL_REQUESTED -> CANCELLED

STARTING / RUNNING / WAITING_PERMISSION / CANCEL_REQUESTED
    -> RECONCILING -> trạng thái thực tế đã xác nhận
```

- SUCCEEDED = lượt kỹ thuật đã kết thúc thành công, chưa phải công việc đã nghiệm thu.
- FINISH_WAIT_TIMEOUT là event, không phải bằng chứng FAILED/CANCELLED. Khi chạm deadline theo policy, gửi cancel và theo dõi riêng.
- observation_state = FRESH / STALE / DISCONNECTED; stale không tự chuyển task về QUEUED hoặc kích hoạt retry.
- acceptance_state = NOT_READY / PENDING / PASSED / FAILED / SUPERSEDED. Runtime SUCCEEDED mở PENDING khi có đủ artifact và dependency để kiểm tra. SUPERSEDED là quyết định đóng attempt để thay thế có chủ đích, có actor/reason/successor_run_id; không sửa outcome kỹ thuật cũ thành lỗi hoặc thành công giả.
- Permission giữ session và mã yêu cầu quyền; không tăng quyền hoặc fallback model để đi vòng.
- CANCEL_REQUESTED chỉ thành CANCELLED khi backend xác nhận đúng turn. Nếu kết quả success/error đã xảy ra trước cancel, giữ kết quả thật và đánh dấu cancel đến muộn.

**Mapping tương thích:**

| Runtime/acceptance mới | AgentTaskStatus cũ | ExecutionStage cũ / UI |
|---|---|---|
| QUEUED/STARTING | TODO hoặc IN_PROGRESS theo trạng thái phân công | QUEUED; “Chờ chạy/Đang chuẩn bị” |
| RUNNING, quan sát fresh | IN_PROGRESS | RUNNING; không đặt phần trăm giả |
| WAITING_PERMISSION | IN_PROGRESS | BLOCKED_CAPABILITY + reason permission_required |
| RECONCILING hoặc stale | IN_PROGRESS; DELAYED chỉ khi vượt hạn nghiệp vụ | Nhãn mới “Đang đối soát”; không suy diễn QUEUED từ mất heartbeat |
| SUCCEEDED + PENDING | IN_PROGRESS | SUCCEEDED kỹ thuật + “Chờ nghiệm thu” |
| PASSED và projection đã áp dụng | COMPLETED | SUCCEEDED; 100% theo nghiệp vụ |
| FAILED kỹ thuật / acceptance FAILED | AGENT_ERROR hoặc CANNOT_HANDLE theo nguyên nhân | FAILED, tạo lý do và đường báo cáo phòng |
| CANCELLED | TODO nếu được trả hàng đợi thủ công; nếu đóng yêu cầu dùng trạng thái nghiệp vụ hiện có cùng reason | CANCELLED; không tự tái chạy |

Giữ SQL ENUM cũ đến khi có migration và cập nhật toàn bộ consumer. Không nhét RECONCILING/PENDING vào enum cũ bằng ép kiểu. Nhánh live-execution-state cho task dùng coordinator mới phải đọc projection mới; task legacy vẫn giữ đường quan sát native. Quy tắc ERR-012 cần được bổ sung để “chưa thấy worker” không đồng nghĩa “được phép chạy lại”.

### 6.2 Adapter interface đề xuất của NextAI

```ts
interface AgentRuntimeAdapter {
  capabilities(hostId: string): Promise<RuntimeCapabilities>;
  createSession(input: AuthorizedSessionInput): Promise<SessionReceipt>;
  findSessions(correlation: CorrelationKey): Promise<SessionSnapshot[]>;
  inspectSession(ref: SessionRef): Promise<SessionSnapshot>;
  send(input: AuthorizedPromptCommand): Promise<DeliveryReceipt>;
  cancel(input: AuthorizedCancelCommand): Promise<CancelReceipt>;
  decidePermission(input: AuthorizedPermissionDecision): Promise<DecisionReceipt>;
  observe(ref: SessionRef, cursor?: SourceCursor): AsyncIterable<RuntimeEvent>;
  readHistory(ref: SessionRef, cursor: SourceCursor): Promise<HistoryPage>;
  archive(input: AuthorizedArchiveCommand): Promise<ArchiveReceipt>;
}
```

Đây là interface nội bộ đề xuất, **không phải tên API Paseo được bảo đảm có sẵn**. Adapter map sang SDK version đã pin. Receipt phải thể hiện accepted/confirmed/unknown, external IDs và thời điểm quan sát; không chỉ trả boolean ok.

RuntimeCapabilities chuẩn hóa gồm supports_worktree, supports_labels_lookup, supports_turn_identity, supports_history_cursor, send_modes, supports_permission_decision, supports_confirmed_cancel và supports_parentage. Backend thiếu capability trả UNSUPPORTED_CAPABILITY rõ ràng; không giả lập thành công. Adapter CLI cũ chỉ cho phép các capability đã chứng minh.

Native adapter giữ session resume và daemon protocol hiện tại. Không buộc tính năng chỉ Paseo hỗ trợ phải hoạt động giả trên native.

## 7. Thuật toán điều phối và phục hồi

### 7.1 Tạo run và nhận việc

1. API xác thực actor và quyền đọc/thao tác resource hiện tại; chuẩn hóa request/hash. Tra idempotency trước guard mutation mới: replay cùng key/body chỉ trả receipt đã có, không dispatch, kể cả emergency stop đang bật.
2. Với command mới, kiểm tra task/HR/handoff, policy, emergency stop, task revision và active claim trong quá trình transaction; tạo run + command + outbox. Commit trước khi gọi backend. Body khác cùng key luôn conflict; actor đã bị thu hồi quyền không được dùng replay để đọc receipt.
3. Coordinator nhận command bằng transaction/row lock, tạo lease + fencing token. Không claim bằng đọc JSON rồi sửa. Trước mỗi side effect kiểm tra lại emergency stop, credential/role bị thu hồi, task revision và policy hiện tại; snapshot phục vụ kiểm toán không cho phép bỏ qua lệnh Chủ tịch vừa thay đổi.
4. Tạo workspace được policy cho phép. Gắn nhãn correlation NextAI vào session khi backend hỗ trợ; lưu receipt và external ID.
5. Thiết lập observation, đợi ready, rồi gửi prompt. Có thể tạo session idle trước để giảm nguy cơ bỏ lỡ event.
6. Sau mỗi side effect cập nhật receipt. Nếu không biết kết quả, chuyển RECONCILING, không lặp mutation.
7. Lưu kết quả kỹ thuật, xuất artifact, chạy acceptance, rồi áp dụng task/HR/hậu kiểm qua outbox.

Không dùng tiêu đề phiên hoặc regex UUID làm khóa định danh chính.

### 7.2 Mất phản hồi create/send

- Create request đã gửi nhưng mất phản hồi: tìm theo external ID đã biết hoặc correlation label của run/command.
- Tìm đúng một session: attach và đối soát; nhiều kết quả: giữ RECONCILING, hiện danh sách để xử lý; không chọn tùy ý.
- Chưa tìm thấy không chứng minh chưa tạo: chờ hạn đối soát và khả năng quan sát của backend. Không tự fallback. Nếu không thể chứng minh, đưa vào hàng xử lý của người có quyền.
- Send chưa có receipt: kiểm tra đúng turn/message nếu capability cho phép. Không có bằng chứng thì giữ delivery UNKNOWN; không gửi lại “cho chắc”.
- Retry mới chỉ tạo khi phiên trước đã kết thúc/hủy được xác nhận hoặc có quyết định xử lý duplicate tường minh. Policy provider/model không được vượt cấu hình hiện hữu.

### 7.3 Reconnect và timeline

SDK Paseo không tự replay event bị lỡ sau subscription_restored. Consumer phải:

1. Persist cursor nguồn gồm epoch/seq khi nguồn cung cấp, và event_seq nội bộ NextAI.
2. Mở subscription, buffer event live, đọc history từ cursor cũ theo trang đến hết phần thiếu.
3. Hợp nhất history/live theo source identity; persist event và cập nhật cursor cùng transaction.
4. replacement: invalidate projection epoch cũ, đọc snapshot/history mới; rewind: retire đúng đoạn được chỉ ra. Giữ log kiểm toán về việc thu hồi, không tiếp tục hiện output cũ là thành phẩm hợp lệ.
5. Khi lịch sử không còn đủ hoặc nguồn không định danh được turn, chuyển RECONCILING; không suy completion chỉ từ snapshot idle.
6. Hủy subscription khi không cần; reconnect không được tạo nhiều observer/notification cho cùng ownership.

### 7.4 Lease, timeout và retry

Giá trị khởi đầu **đề xuất**, không phải số đo production: lease 30s, renew 10s; stale observation 30s; read/reconnect backoff 1–2–4–8s, tối đa 30s kèm jitter. Dùng DB time cho lease.

HTTP/API chỉ nhận lệnh và trả receipt; không giữ request chờ agent 5–6 phút. Runtime deadline lấy từ task policy, snapshot vào run. Deadline của lượt, timeout lệnh điều khiển và timeout người dùng chờ kết quả là ba trường khác nhau.

Worker mất lease dừng nhận/gửi lệnh mới. Khi takeover, ưu tiên inspect và reconcile external session. Không đồng thời bật resume-on-startup của Paseo và một cơ chế NextAI gửi prompt tiếp tục cho cùng lượt; MVP NextAI đối soát trước, không tự gửi “resume” không có correlation.

### 7.5 Dừng khẩn

- Guard chung: chặn claim/launch/resume/send/approve permission khi emergency stop bật.
- Cho phép inspect, cancel, deny permission và đọc audit; kiểm tra auth trước mọi thao tác.
- Gửi cancel tới các run đang chạy và theo dõi từng receipt. UI thể hiện “Đã yêu cầu dừng” cho đến khi có xác nhận.
- Khi DB unavailable, cho phép đường cứu hộ đã xác thực gọi cancel theo session mapping cục bộ đã biết và ghi receipt vào append-only emergency journal. Không nhận launch/new task qua đường này.
- Triển khai stop latch cục bộ bền vững, độc lập DB, được mọi đường dispatch kiểm tra trước side effect. Credential cứu hộ giới hạn cancel/inspect được cấp, lưu và revoke bằng cơ chế host quản lý; không dùng mặc định bỏ auth khi DB lỗi.
- Checkpoint host/session/turn và command correlation xuống recovery cache có version. Trước cancel phải kiểm tra target; không dừng theo session ID cũ nếu session đã sang lượt khác. Mapping thiếu hoặc create chưa có response được ghi UNRESOLVED và tiếp tục đối soát, không tuyên bố dừng toàn bộ.
- Sau DB phục hồi, import journal idempotent và inspect runtime; ghi rõ các phiên chưa xác nhận dừng. Không đánh dấu hàng loạt STOPPED.

## 8. Workspace, artifact và nghiệm thu

### 8.1 Ba loại workspace

| Loại | Khi dùng | Quy tắc |
|---|---|---|
| GIT_WORKTREE | Thay đổi code trong một repo sản phẩm đã đăng ký | Resolve repo_id trên server, capture base commit SHA, branch riêng theo run; hai run sửa độc lập phải có checkout khác nhau |
| ARTIFACT_DIR | Báo cáo, xử lý dữ liệu, nội dung | Thư mục output riêng theo run; input mount/copy chỉ đọc; chỉ exporter ghi sản phẩm chính thức |
| SHARED_READONLY | Nhiều agent nghiên cứu cùng nguồn | Chỉ đọc được cưỡng chế; không dùng full-access với lời nhắc “đừng sửa” để tuyên bố có isolation |

Paseo workspace tạo từ cùng directory **không** tự tạo cách ly; muốn cách ly code phải dùng worktree source thực sự. Giữ root điều hành công ty ngoài worktree sản phẩm; không copy .env.local hoặc toàn bộ hồ sơ HR vào checkout.

Path được server resolve từ repo/scope registry, kiểm tra canonical path, symlink/junction và ranh giới allowlist trên Windows. Không nhận cwd tùy ý từ webhook/client. Không reset/clean worktree của người dùng; không chạy cleanup khi có thay đổi chưa bàn giao.

MVP triển khai trên host Windows: chỉ bật SHARED_READONLY nếu xác minh được ACL/tài khoản giới hạn hoặc môi trường cô lập; nếu chưa có, dùng input snapshot riêng và không cấp agent quyền tới nguồn gốc. Quyền tool/provider là lớp bổ sung; worktree chỉ tách checkout.

### 8.2 Artifact contract

Mỗi artifact trả về có id, run_id, tên chuẩn, loại nội dung, kích thước, hash, đường dẫn tương đối trong vùng output và provenance nguồn dữ liệu. Exporter xác minh file thật tồn tại, không thoát allowlist, không trỏ ngược vào IN, rồi mới công bố lên deliverables/OUT.

Không nhận câu trả lời “đã tạo file” làm bằng chứng. Validate JSON/schema nếu output máy; HTML/ảnh theo quy chuẩn Portal hiện có. Không đưa .json/.jsonl kỹ thuật vào danh sách báo cáo cho Chủ tịch.

### 8.3 Acceptance theo loại việc

| Loại task | Điều kiện tự nghiệm thu tối thiểu |
|---|---|
| Code | Diff/artifact đúng repo/base; build/test yêu cầu chạy thật và có logs; không thay đổi ngoài phạm vi; review độc lập khi policy yêu cầu |
| Báo cáo dữ liệu | Tệp đúng định dạng, có nguồn/kỳ dữ liệu và kiểm tra số liệu; ghi rõ missing data; fixture test không giả làm dữ liệu kinh doanh thật |
| Nội dung/media | File đầu ra đọc được, đúng brief/định dạng/kích thước; không áp điều kiện bắt buộc kiếm tiền YouTube |
| Workflow có side effect ngoài | Có receipt từ ứng dụng đích, correlation/idempotency nếu hỗ trợ và quyền phê duyệt tương ứng; text của agent không thay receipt |

Criteria được snapshot khi tạo run. Thay criteria sau khi chạy phải tạo version/receipt mới. Kết quả QA không được tự do do agent thực thi tự ghi PASSED; validator hoặc reviewer được ủy quyền ghi.

Runtime session có thể idle nhưng còn child/background work. Chỉ nghiệm thu khi các dependency thuộc tiêu chí đã kết thúc, artifact đã ổn định và không còn tác vụ sẽ sửa output đang xét. Nếu timeline rewind làm mất hiệu lực chứng cứ, đánh dấu receipt cần đánh giá lại, giữ lịch sử.

### 8.4 Cleanup

Archive riêng agent/workspace sau khi artifact đã export+hash, receipt đã lưu và không còn run/terminal/child cần dùng. Paseo có cascade archive parent–child: chặn archive parent còn child cần giữ hoặc detach có chủ đích trước. Không tự archive-on-finish workspace chưa bàn giao.

Retention là policy cấu hình theo loại dữ liệu; MVP giữ lịch sử run/acceptance, chỉ thu dọn workspace hết hạn đã đạt điều kiện. Không dùng giới hạn 100 jobs cũ để xóa evidence.

## 9. Giao tiếp agent và tự động hóa theo sự kiện

### 9.1 Messages và parent–child

Message tối thiểu: message_id, sender principal/session, target session, associated task/run, mode, body, handoff_id nếu khác phòng, expires_at, request_hash và delivery receipt.

- **queue:** persist command trước, trả ACCEPTED, chưa sở hữu task/session claim. Khi dequeue, revalidate task revision/policy và nhận claim rồi mới tạo run cho lượt mới. Nếu task đã COMPLETED hoặc revision thay đổi: BLOCKED_REVALIDATION, không tự mở lại task; cần lệnh tiếp tục task qua domain service với revision mới. DELIVERED chỉ khi backend xác nhận. Hết hạn chưa gửi: EXPIRED, không chuyển thành steer.
- **steer:** bổ sung cho đúng active turn; bắt buộc expected_session_id, expected_turn_id và expected_run_version. Target đã đổi trả 409 STALE_TARGET, không áp vào lượt mới nhất. Backend không hỗ trợ thì trả capability error; không đổi thành ngắt lượt.
- **interrupt:** một command bền vững gồm khóa expected target → cancel đúng turn → xác nhận outcome thật → receipt SUPERSEDED cho attempt cũ theo ý định interrupt được ủy quyền → chuyển claim nguyên tử sang successor → gửi prompt. Mỗi bước lưu receipt và successor ID; replay không tạo successor thứ hai. Nếu turn cũ tự success trước cancel, giữ SUCCEEDED kỹ thuật của nó rồi supersede acceptance tường minh; không ép CANCELLED. Nếu target đã đổi trước khi command được nhận, trả STALE_TARGET.
- Delivery state: ACCEPTED / DISPATCHING / DELIVERED / UNKNOWN / BLOCKED_REVALIDATION / REJECTED / EXPIRED. DELIVERED không đồng nghĩa việc đã hoàn thành.
- Khác phòng phải có handoff hợp lệ theo hợp đồng; sender identity lấy từ auth, không tin trường gửi lên.
- Parent được đăng ký nhận completion của child theo subscription ID bền vững. Notification có delivery ID để consumer chống lặp; chấp nhận at-least-once, không hứa exactly-once.
- Agent con dùng nhân sự/role/model đã được phép. Mặc định rollout max_depth=2, max_children_active=2 và có expiry/cost policy; cấu hình được, không tự tạo cây vô hạn.
- Hủy parent và hủy child là hai lựa chọn tường minh. UI hiển thị tác động trước thao tác archive; policy tự động phải khai báo cascade.
- Heartbeat tác vụ khác heartbeat sức khỏe service: heartbeat công việc chỉ gửi theo lịch đã được NextAI nhận làm owner và không khởi động thêm lượt khi phiên đang bận. Không tạo lịch cả ở NextAI lẫn Paseo cho cùng mục tiêu.

### 9.2 Trigger pipeline

**MVP connector:** generic signed webhook + GitHub event phù hợp một workflow thử nghiệm. Linear/Slack/Discord là ticket adapter kế tiếp, dùng cùng contract; không ghi trong UI là CONNECTED khi chưa kiểm tra.

Pipeline: xác thực nguồn → ghi inbox bền vững → chuẩn hóa event → match rule version → kiểm tra scope/HR/budget/stop → tạo task/run qua cùng service → lưu receipt. Chỉ ACK sau khi inbox được commit.

Normalized event gồm source, connector_id, external_event_id, event_type, occurred_at, received_at, payload_hash, sanitized_payload, correlation_id. Kho payload gốc cần quyền riêng và retention; tránh đưa token/bí mật vào timeline.

Rule gồm rule_id/version, source/event_types, filter có operator allowlist, task_template_id, allowed_scope, enabled, dedup_policy, expiry, concurrency/cost policy. Không dùng eval JavaScript hoặc chèn raw event thành shell command.

- Unique(connector_id, external_event_id) chống delivery lặp; cùng ID khác payload hash trả conflict.
- Unique(event_id, rule_id, rule_version) chống match lặp. Retry thao tác tự thân không tự nâng rule version để tạo lại task.
- Nguồn không có delivery ID dùng khóa được định nghĩa trong connector contract; không băm payload rồi mặc định mọi event giống nhau là cùng một sự kiện.
- Dry-run trả match result và task preview, tuyệt đối không gọi agent hoặc ứng dụng ngoài.
- Event không match và event không hợp lệ có trạng thái khác nhau, truy vết được.
- Chặn vòng tự kích hoạt bằng origin_run_id/correlation và quy tắc không xử lý lại event do chính workflow phát ra; có depth/rate/cost cap.
- Trong emergency stop có thể nhận inbox ở trạng thái BLOCKED_POLICY; không dispatch. Khi mở lại, kiểm tra expiry và policy trước khi tiếp tục.

**Nếu dùng Paseo Hub:** triển khai như bridge sự kiện hoặc giao hẳn ownership một workflow có hợp đồng. Trong MVP NextAI vẫn là owner: Hub không tự tạo agent trước khi NextAI ghi task/run và cấp quyền. Không cấu hình cả Hub trigger và NextAI trigger cùng chạy một event.

## 10. API nội bộ v1 đề xuất

API phục vụ Portal, NextAI client và coordinator; không phải API công khai mặc định. Prefix mới **/api/runtime/v1** để tránh đổi nghĩa route /api/runtime đang dùng. Endpoint legacy chuyển tiếp sang service mới theo feature flag cho task managed_v2; tránh hai đường cùng dispatch.

### 10.1 Endpoint contract

| Method / route | Request quan trọng | Response |
|---|---|---|
| GET /hosts | cursor?, limit? | Host health, version, capability đã che secret |
| POST /runs | task_id, task_revision, runtime, host_id, workspace_policy_id | 202 run + command receipt; chưa có kết quả thực thi |
| GET /runs | task_id?, state?, department_id?, cursor?, limit=50 (max 200) | items, next_cursor; sắp theo created_at/id ổn định |
| GET /runs/:id | — | Snapshot, task/technical/acceptance states, version, last_event_seq, observation freshness |
| GET /commands/:id | — | Receipt hiện tại: state, target session/turn, resulting/successor run ID, error và effect/outcome đã xác nhận |
| GET /runs/:id/events | after_seq?, Accept: text/event-stream | SSE event đã chuẩn hóa; auth theo run |
| POST /runs/:id/messages | mode, prompt, expected_session_id, expected_run_version, expected_turn_id bắt buộc với steer/interrupt, task_revision với queue, handoff_id?, expires_at? | 202 message receipt; resulting_run_id có thể null khi chưa dequeue |
| POST /runs/:id/cancel | reason, expected_version, expected_session_id/expected_turn_id khi đã biết, include_children=false | 202 cancel receipt; run chưa dispatch được hủy nội bộ, target chưa rõ phải đối soát |
| POST /runs/:id/permissions/:permissionId/decision | decision=allow/deny, expected_version | Receipt; chỉ hỗ trợ khi backend có capability và policy cho phép |
| POST /runs/:id/acceptance | decision, criteria_version, evidence_ids, expected_version | Receipt cho validator/reviewer có quyền; server kiểm tra evidence |
| POST /workspaces | task_id, repo_id?, policy_id, base_ref? | 202 workspace operation; path do server resolve |
| POST /workspaces/:id/archive | expected_version, reason | 202 nếu đủ điều kiện cleanup; conflict nếu còn dependency |
| GET /triggers | cursor?, enabled? | Rule list, capability và trạng thái connector |
| POST /triggers | Rule schema mục 9.2; mặc định enabled=false | 201 rule, version |
| PATCH /triggers/:id | Rule patch + If-Match | 200 version mới; 409 nếu cũ |
| POST /triggers/:id/test | fixture_event | 200 match/preview; không tạo run |

Endpoint ingress ngoài: **POST /api/integrations/v1/:connectorId/events**. Xác thực theo connector (signature + timestamp/replay window nếu protocol hỗ trợ), không dùng PIN Portal làm webhook secret. Trả 202 receipt sau commit, 200 cho bản lặp hợp lệ, 401/403 nguồn không hợp lệ, 409 cùng delivery ID khác payload, 503 nếu không lưu được. Không tải URL/attachment từ event trước khi kiểm tra scope.

Mọi response 202 trả command_id và links.status trỏ tới GET /commands/:id hoặc resource receipt tương đương được mô tả rõ. Command state: ACCEPTED / DISPATCHING / WAITING_EXTERNAL / CONFIRMED / FAILED / UNKNOWN / BLOCKED_REVALIDATION. CONFIRMED nghĩa effect của operation đã xác minh; với cancel đến muộn effect có thể là ALREADY_FINISHED, không phải CANCELLED. Receipt được cập nhật version, client đọc được cho đến hết retention.

### 10.2 Auth, validation và compatibility

- Portal giữ cơ chế xác thực phù hợp đang có nhưng tập trung thành guard dùng chung. Client mới dùng credential/session có scope, có thể revoke; không nhúng master PIN vào ứng dụng hoặc URL SSE.
- Quyền nội bộ đề xuất: runtime:read, runtime:run, runtime:message, runtime:cancel, runtime:permission, runtime:accept, triggers:manage. Chúng là quyền cần triển khai, chưa phải scope có sẵn.
- Check quyền theo task/phòng cho cả GET, timeline, downloads và mutations. Không tin forwarded header nếu proxy chưa cấu hình trust rõ.
- Cookie-based mutation có chống CSRF/origin; bearer từ machine connector được giới hạn riêng. Secret_ref resolve ở server.
- Server lấy employee/provider/model từ task/policy snapshot; request không được tùy ý nâng quyền, đổi người hoặc đổi hãng.
- Các mutation nhận Idempotency-Key bắt buộc. Scope theo company + actor + operation; hash body chuẩn hóa, gồm resource đích.
- Cùng key/body: trả cùng receipt/resource (200 khi replay). Cùng key/body khác: 409 IDEMPOTENCY_CONFLICT.
- Command receipt giữ ít nhất bằng retention audit của run để chặn replay sau thời gian dài; không tự xóa dedup record trong khi run còn có thể được đối soát.
- Các PATCH/acceptance/permission có version hoặc If-Match; conflict không tự overwrite.
- Validate schema, độ dài prompt, số attachment và kích thước payload trước ghi. Ngưỡng là cấu hình được test và công bố trong capability/config; không để SDK lỗi mơ hồ sau dispatch.
- Unknown enum/value từ SDK được map UNSUPPORTED hoặc giữ raw type đã che thông tin để quan sát; không mặc định SUCCESS.

### 10.3 Ví dụ tạo run

Các ID sau là fixture, không phải mã nhân sự hoặc dữ liệu production.

```http
POST /api/runtime/v1/runs
Idempotency-Key: dev-fixture-report-attempt-1
Content-Type: application/json

{
  "task_id": "fixture-task-001",
  "task_revision": 4,
  "runtime": "paseo",
  "host_id": "fixture-local-host",
  "workspace_policy_id": "department-report-readonly"
}
```

```json
{
  "schema_version": 1,
  "run_id": "fixture-run-001",
  "command_id": "fixture-command-001",
  "task_id": "fixture-task-001",
  "run_state": "QUEUED",
  "acceptance_state": "NOT_READY",
  "session_id": null,
  "version": 1,
  "links": {
    "self": "/api/runtime/v1/runs/fixture-run-001",
    "status": "/api/runtime/v1/commands/fixture-command-001",
    "events": "/api/runtime/v1/runs/fixture-run-001/events"
  }
}
```

Không trả completed=true ở bước nhận lệnh.

### 10.4 Error contract và SSE

```json
{
  "error": {
    "code": "ACTIVE_RUN_EXISTS",
    "message": "Task đang có một lần thực hiện chưa được xử lý xong.",
    "retryable": false,
    "run_id": "fixture-existing-run",
    "correlation_id": "fixture-request-001"
  }
}
```

| HTTP | Code tiêu biểu | Client phải làm |
|---|---|---|
| 400 / 422 | INVALID_REQUEST, UNSUPPORTED_CAPABILITY | Sửa request hoặc dùng capability được hỗ trợ |
| 401 / 403 | AUTH_REQUIRED, SCOPE_DENIED, APPROVAL_REQUIRED | Xác thực/đưa đúng yêu cầu quyền; không tự fallback |
| 404 | RESOURCE_NOT_FOUND | Không giả định session tương đương khác |
| 409 | ACTIVE_RUN_EXISTS, VERSION_CONFLICT, STALE_TARGET, IDEMPOTENCY_CONFLICT, POLICY_BLOCKED | Refresh/đối soát; không gửi key mới để vượt khóa |
| 429 | CAPACITY_LIMIT | Chờ Retry-After; không tạo thêm task |
| 503 | STORE_UNAVAILABLE, BACKEND_UNAVAILABLE | Retry read hoặc cùng idempotency key theo receipt; không suy job chưa tồn tại |

SSE gửi event_id, run_id, event_seq, event_type, occurred_at, payload và version. ID SSE là opaque cursor do server trả; client lưu và gửi Last-Event-ID. Snapshot chứa last_event_seq được chụp nhất quán với state.

- Reconnect Portal replay từ event store NextAI; đây khác với timeline upstream không tự replay.
- Nếu cursor hết retention/khác run: trước mở stream trả lỗi cursor hoặc sau khi mở gửi reset_required; client lấy snapshot, không âm thầm bỏ khoảng trống.
- Client dedup theo event_seq, không append hai lần; không suy run xong khi stream đóng.
- SSE keepalive không phải heartbeat agent. Read-only polling fallback phải hiển thị last_updated/stale.
- Không gửi chain-of-thought nội bộ hoặc bí mật provider; timeline chỉ gồm nội dung/tool status mà backend cung cấp và actor có quyền xem.

## 11. Giao diện Portal, desktop và mobile

### 11.1 Portal trong đợt nền tảng

Mở rộng RuntimeAutomationPanel/WorkDelegationPanel theo component hiện tại:

- Danh sách run: task, phòng, nhân sự, backend/model thực chạy, trạng thái kỹ thuật, trạng thái nghiệm thu, thời gian và dấu hiệu mất kết nối.
- Chi tiết: timeline, workspace, artifact, children, permission requests, cancel receipt, acceptance checks và liên kết handoff.
- Hàng “Cần xử lý”: permission, lỗi capability, RECONCILING quá hạn, projection lỗi; thông báo một lần theo event ID, không spam mỗi lần polling.
- Nút gửi thêm chỉ dẫn có mode rõ, chỉ hiện mode được backend hỗ trợ.
- Sau bấm dừng: “Đang yêu cầu dừng”; nếu lỗi ghi lý do và cho đối soát. Không đổi nhãn thành “Đã dừng” theo optimistic UI.
- Không hiển thị 65%/100% cố định. Nếu không đo được tiến độ thì hiện giai đoạn và thời gian.
- Áp style nút nền trắng/chữ đen, màu thương hiệu ở hover/active theo luật UI; keyboard focus, accessible labels và thao tác mobile có target đủ lớn.

### 11.2 Đợt client riêng

MVP trước mắt có thể dùng client Paseo để quan sát phiên được cấp quyền, đồng thời dùng Portal để quản trị. **Không coi truy cập trực tiếp Paseo là đã có mọi gate NextAI.** Session có quyền thực hiện hành động kinh doanh nhạy cảm chỉ được thao tác qua đường có policy; quyền tool phải giới hạn ở host.

Đợt native NextAI dùng API v1, không mang secret daemon. Hướng mặc định: client mỏng React Native/Expo cho iOS/Android; desktop tận dụng Portal/client hiện có trước khi cần đóng gói riêng. Đây là lựa chọn triển khai đề xuất, có thể đổi bằng ADR nếu yêu cầu thiết bị buộc khác.

Màn hình tối thiểu: đăng nhập/thiết bị; danh sách cần xử lý; chi tiết run/timeline; gửi chỉ dẫn/cancel/permission; artifact preview qua URL được cấp quyền. Đồng bộ qua API, không có task scheduler riêng trên điện thoại.

AC client: mở cùng run trên hai thiết bị thấy cùng state; ngắt mạng rồi kết nối lại không gửi prompt trùng; revoke thiết bị chặn read và mutation; không lưu PIN/token trong log; deep link không bypass auth. Chưa phát hành Store trong ticket nền tảng.

## 12. Voice

Voice là đầu vào cho cùng command API, không phải đường tự động có quyền cao hơn.

- MVP voice: nhấn để nói → transcript nháp có thể sửa → người dùng gửi như một prompt bình thường.
- Hiển thị trạng thái microphone, quyền hệ điều hành và nút hủy; lỗi nhận dạng không gửi chuỗi rỗng hoặc tự bịa lệnh.
- Microphone bị từ chối/offline vẫn dùng text bình thường.
- Transcript không được tự phê duyệt chi tiêu, xóa dữ liệu, publish hoặc mở rộng quyền. Các hành động đó đi qua policy hiện tại.
- Không lưu audio mặc định. Nếu bật lưu phải có mục đích/retention rõ; API key STT/TTS ở server hoặc cơ chế cấp token ngắn hạn phù hợp.
- Provider STT/TTS dùng connector được cho phép; không hardcode dịch vụ trả phí hoặc coi voice luôn offline.
- Đợt sau mới làm hội thoại hai chiều/TTS/barge-in; thao tác interrupt vẫn dùng receipt/cancel protocol ở mục 9.
- AC: transcript tiếng Việt sửa được; hủy không phát command; mất mạng/gửi lại không trùng run; text/voice có cùng auth và idempotency; đo latency/accuracy thực tế rồi ghi kết quả, không ghi PASS bằng mock như test thiết bị thật.

## 13. Backlog triển khai và phụ thuộc

| Ticket | Owner triển khai | Deliverable | Phụ thuộc / AC |
|---|---|---|---|
| RT-00 Chốt baseline | SP&CN + VHHT | Version matrix SDK/daemon/provider, capability probe và môi trường fixture | Gate trước SDK mới; AC-01 |
| RT-01 Sửa trạng thái stop | SP&CN | Stop receipt, không ghi STOPPED khi lỗi; bỏ completion/progress giả | AC-06, AC-07, AC-10 |
| RT-02 Guard dừng khẩn/auth | SP&CN | Guard theo action, cancel/inspect vẫn hoạt động, claim/launch bị chặn | AC-08, AC-18, AC-24 |
| RT-03 Store/migrations | SP&CN backend | Migration runner, bảng runtime, uniqueness, outbox, coordinated JSON writer | RT-00; AC-02, AC-03, AC-13 |
| RT-04 Coordinator | SP&CN backend + VHHT | Service background, atomic claim/lease/fencing, recovery | RT-03; AC-04, AC-05 |
| RT-05 SDK adapter | SP&CN backend | Interface mục 6, Paseo adapter và native bridge giữ tương thích | RT-00/04; AC-01, AC-03 |
| RT-06 Events/Portal | SP&CN full stack | Event normalization, cursor recovery, SSE và UI đúng trạng thái | RT-05; AC-09, AC-10 |
| RT-07 Workspace/artifact/QA | SP&CN + BGS review | Worktree, scoped IO, exporter, acceptance receipts, cleanup | RT-04/05; AC-11, AC-12, AC-14 |
| RT-08 Agent messages | SP&CN backend | queue/steer/interrupt, parent receipts, HR/handoff checks | RT-05/07; AC-15, AC-16, AC-23 |
| RT-09 Triggers | SP&CN backend | Webhook/GitHub connector, dry-run, dedup, run history | RT-03/04/08; AC-17 |
| RT-10 Automated tests/CI | SP&CN QA | Contract suite + CI Windows/Linux + failure fixtures | Bắt đầu cùng RT-01, mở rộng mọi ticket; AC-19 |
| RT-11 Native client | SP&CN app | Client mỏng theo mục 11, test thiết bị và auth | RT-06/02; AC-20 |
| RT-12 Voice | SP&CN app | Dictation draft flow và connector phù hợp | RT-11 hoặc Portal ổn định; AC-21 |
| RT-13 Pilot/runbook | VHHT + SP&CN, BGS nghiệm thu | Pilot fixture, bằng chứng restart/stop/rollback và hướng dẫn operator | RT-01…10; AC-22 |

Không chia estimate theo ngày khi chưa kiểm tra compatibility/DB. Dev ước lượng sau RT-00; mỗi ticket phải có PR, test evidence và update hậu kiểm. Không gom toàn bộ thành một PR thay runtime.

**Thứ tự bàn giao:** đợt A RT-00/01/02 + khung CI; đợt B RT-03…07; đợt C RT-08/09; đợt D RT-11/12. RT-10 và RT-13 đi cùng các đợt, không đợi cuối mới kiểm tra.

## 14. Điểm sửa trong repo và module mới đề xuất

| Hiện có | Cách thay đổi |
|---|---|
| portal/src/lib/agent-runtime-base.ts | Đẩy Paseo CLI logic sau adapter; legacy methods thành facade theo feature flag; giữ API cũ trong giai đoạn chuyển |
| portal/src/lib/agent-runner-service.ts | Managed v2 tạo durable command; không gọi setTimeout để sở hữu job; không tự complete chỉ vì đã ghi báo cáo |
| portal/src/lib/nextai-daemon-service.ts + scripts/nextai-daemon.mjs | Giữ native resume/job protocol; adapter mới bridge qua receipt/capabilities; không phá warm session |
| portal/src/lib/live-execution-state.ts | Với managed v2 đọc projection + freshness đúng policy; giữ code legacy cho task chưa chuyển |
| portal/src/lib/work-service.ts | Domain mutation/version/acceptance gate, coordinated writer; tránh hai writer JSON và sync ngược từ DB projection |
| portal/src/lib/corp-service.ts | Dùng chung auth/stop policy theo action; không nới lỏng checkChairmanPin |
| portal/src/app/api/runtime/route.ts | Facade tương thích, guard claim/stop; endpoint mới dưới api/runtime/v1/ |
| portal/src/components/RuntimeAutomationPanel.tsx và WorkDelegationPanel.tsx | Run view, SSE/polling fallback, permission/cancel/acceptance, bỏ progress giả |
| portal/database/schema.sql + scripts/db-init.mjs | Bổ sung migration lifecycle; giữ fresh-install schema đồng bộ với migration |
| TOOLS/dispatch_adapters.py | Trỏ dispatch managed v2 về cùng service/receipt; không có đường riêng chạy duplicate |

Module mới đề xuất dưới portal/src/lib/runtime/: contracts.ts, policy.ts, store.ts, state-machine.ts, coordinator.ts, reconcile.ts, event-projector.ts, workspace-service.ts, artifact-validator.ts, message-service.ts, trigger-service.ts và adapters/. Chia nhỏ theo trách nhiệm khi triển khai, không tạo file placeholder để báo đủ tính năng.

Entrypoint đề xuất portal/scripts/runtime-coordinator.ts, build ra runtime Node theo toolchain đã chốt. Không dựa vào Node tự chạy TypeScript khi chưa cấu hình loader/build. Migration dưới portal/database/migrations/; test dùng fixture directory ngoài BUSINESS DATA thật.

## 15. Ma trận nghiệm thu

| ID | Kịch bản | Kết quả bắt buộc |
|---|---|---|
| AC-01 | SDK mới gặp daemon beta thiếu capability | Từ chối có thông báo tương thích; không dispatch bằng hành vi đoán |
| AC-02 | 20 request đồng thời cùng idempotency key/body; một request cùng key/body khác | Một run/receipt cho cùng request; body khác 409; không tạo nhiều phiên |
| AC-03 | Backend đã tạo session nhưng response bị mất; backend không chứng minh được kết quả | Attach qua correlation khi xác nhận được; nếu chưa rõ giữ RECONCILING, không fallback duplicate |
| AC-04 | Coordinator chết ngay trước/sau external dispatch, worker khác nhận lease | Không launch lại mù quáng; reconcile; writer token cũ bị từ chối |
| AC-05 | Restart Portal/đóng browser khi run đang chạy | Run tiếp tục trên host; mở lại thấy snapshot đúng; không sinh run mới |
| AC-06 | CLI/SDK cancel trả lỗi hoặc timeout | UI/state vẫn chưa xác nhận dừng; có error/receipt; không ghi STOPPED |
| AC-07 | Turn complete đến trước cancel hoặc event turn cũ đến sau run mới | Giữ kết quả thật của lượt tương ứng; không cancel/complete nhầm lượt mới |
| AC-08 | Bật emergency stop rồi claim/start/send/cancel/inspect | Claim/start/send bị chặn; cancel/inspect còn dùng; DB mất vẫn có đường cứu hộ xác thực và journal |
| AC-09 | Mất event, reconnect, replacement epoch và rewind | Catch-up đúng, dedup, invalidate dữ liệu đã retire; không mất khoảng trống âm thầm |
| AC-10 | idle/exit0/text “done” nhưng artifact thiếu hoặc test lỗi | Task không COMPLETED; hiện pending/failed theo bằng chứng; không hardcode phần trăm |
| AC-11 | Hai task sửa cùng repo đồng thời, source có thay đổi chưa commit | Checkout/worktree riêng; source người dùng được giữ; không reset/clean nguồn |
| AC-12 | Artifact symlink/junction thoát scope; worker cố ghi IN | Bị chặn ở cơ chế quyền/path thực tế; output hợp lệ chỉ qua exporter |
| AC-13 | DB mất trước create; DB mất sau side effect; projector JSON lỗi | Trước create không dispatch; sau side effect reconcile, không tạo lại; outbox áp dụng đúng một hiệu ứng projection sau phục hồi |
| AC-14 | Archive parent còn child/terminal hoặc artifact chưa export | Chặn cleanup hoặc detach có chủ đích; không mất sản phẩm/lịch sử |
| AC-15 | Queue/steer/interrupt trên backend hỗ trợ và không hỗ trợ | Hành vi đúng mode; capability thiếu trả lỗi; retry message không gửi trùng khi chưa rõ receipt |
| AC-16 | Agent khác phòng không có handoff, role chưa HR cấp, vượt depth/cap | Từ chối và ghi audit/escalation phù hợp; không sinh nhân sự ngầm |
| AC-17 | Webhook trùng, sai signature, cùng ID khác payload, dry-run và event loop | Dedup/401/409 đúng; dry-run không side effect; loop bị chặn; event/run truy vết được |
| AC-18 | Không auth, sai scope, client revoked, CSRF và đọc timeline phòng khác | Không đọc/điều khiển được dữ liệu không thuộc quyền; không rò secret qua logs/SSE |
| AC-19 | Windows/Linux CI bằng fixture; test intentionally failing | CI phát hiện fail và chặn merge; artifact test/log thể hiện backend fake, không giả là live |
| AC-20 | Mobile hai thiết bị, reconnect/revoke/deep link | State nhất quán, không gửi lặp, auth không bị bypass |
| AC-21 | Voice bị từ chối mic, transcript sai, hủy, gửi lại sau offline | Text còn dùng; transcript sửa được; hủy không chạy; retry không tạo trùng |
| AC-22 | Pilot end-to-end: một báo cáo fixture + một code task + restart/cancel | Có task → run → session/turn → artifact → acceptance → task/HR/post-task; đủ evidence độc lập |
| AC-23 | Interrupt đua với natural completion và successor start; queue gặp task đã đóng | Giữ outcome cũ, supersede tường minh, chuyển claim đúng một lần; event/command target cũ không chạm successor; queue cần revalidation |
| AC-24 | Replay cùng receipt sau khi bật emergency stop hoặc DB phục hồi | Actor còn quyền nhận receipt cũ, không dispatch lại; mutation mới vẫn bị chặn; UNKNOWN giữ nguyên đến khi có bằng chứng |

Unit test state reducer, mapping và policy; contract test adapter với mock daemon tái hiện event/receipt lỗi; integration test MySQL thật trong môi trường test; E2E dùng fixture repo/provider giả trước, sau đó một smoke với provider được cho phép. Test provider thật không chạy mặc định trong CI cần secret/chi phí.

Mục tiêu hiệu năng ban đầu, phải đo mới công bố: với 2 run hoạt động trên host thử nghiệm, P95 từ event commit đến UI ≤ 2 giây; coordinator khởi động lại bắt đầu đối soát trong ≤ 30 giây khi DB/daemon sẵn sàng. Ghi riêng thời gian model thực thi, không quy về lỗi SSE. Nếu không đạt, báo số đo và điều chỉnh thiết kế, không bỏ test để báo PASS.

## 16. Rollout, rollback và Definition of Done

### 16.1 Rollout

1. Chốt version matrix, backup DB/JSON/daemon state theo công cụ hiện có; không đưa credentials vào backup log.
2. Tạo schema/migration mới; kiểm tra apply hai lần, restart giữa migration và restore trên database thử.
3. Feature flag runtime_coordinator_v2 mặc định off; enable theo task/department pilot. Chỉ một execution owner cho mỗi task.
4. Shadow observer chỉ đọc/so sánh trạng thái của phiên hiện hữu; **không shadow dispatch**.
5. Pilot một báo cáo fixture và một task code repo thử; kiểm tra các AC trọng yếu trước mở tải.
6. Chỉ nhận task mới sang backend mới; run đang chạy giữ owner/version đến khi drain. Không hot-swap backend giữa lượt.

### 16.2 Rollback

Tắt nhận run mới vào v2; giữ coordinator ở chế độ observe/cancel/drain cho run đang tồn tại. Không lập tức đưa cùng task về legacy queue. Sau đối soát và bàn giao artifact mới chuyển task chưa chạy sang legacy.

Giữ các bảng/event/receipt mới để đọc và kiểm toán; rollback code không tự drop dữ liệu. Migration destructive cần kế hoạch riêng. Restore backup không được làm mất dấu một side effect đã thực hiện ngoài hệ thống.

### 16.3 Dev phải bàn giao

- Mã triển khai và migration có thể chạy lại; không còn placeholder/mock trong luồng LIVE.
- API schema/OpenAPI hoặc contract tương đương đồng bộ với validation code và ví dụ.
- Adapter contract/capability matrix theo đúng version đã pin; file lock dependency.
- Test results cho các AC thuộc đợt, nêu rõ mock/live/thiết bị và môi trường.
- Runbook: start/stop coordinator; mất DB; mất daemon; session không rõ; cancel thất bại; rotate/revoke credentials; export artifact; rollback/drain.
- Dashboard health gồm queue depth, active/stale runs, reconnect lag, unresolved commands, projection backlog và error count.
- Chi phí/token nếu provider có số đo thật; thiếu dữ liệu hiển thị unknown, không ghi 0.
- Sáu hồ sơ hậu kiểm theo Rule_for_Agents; không coi công việc xong chỉ vì đã tạo PR/báo cáo.
- Review hợp đồng API/auth/dữ liệu và kiểm toán acceptance trước rollout; đây là gate triển khai kỹ thuật, không phải yêu cầu Chủ tịch duyệt từng tác vụ nhỏ.

**DoD của đợt nền tảng:** task chạy qua đúng backend/nhân sự, không báo xong giả, không retry mù khi kết quả chưa rõ, bảo toàn dữ liệu/phiên khi Portal restart, và có bằng chứng artifact + nghiệm thu + trạng thái đồng bộ.

### 16.4 Quyết định cần đóng trong RT-00

Không để dev chờ một lựa chọn sản phẩm chung chung. Dùng mặc định trong tài liệu, chỉ ghi ADR nếu phải đổi:

| Quyết định | Mặc định | Bằng chứng cần chốt |
|---|---|---|
| Storage runtime | MySQL 8.4, schema mới | Test transaction/claim/outbox và DB outage |
| SDK/daemon | Cặp release được pin sau contract test | API/capability matrix; không lấy main làm version package |
| Execution owner | NextAI coordinator | Không có scheduler/Hub/legacy tạo cùng job |
| Native backend | Giữ và bridge | Resume/heartbeat/cancel hiện có không regression |
| MVP events | Signed webhook + GitHub | Fixture verified ingest/dedup/dry-run |
| Mobile | Client Paseo quan sát trước; NextAI client mỏng ở đợt D | Scope/auth và nhu cầu client riêng rõ |
| Voice | Dictation nháp, gửi có chủ đích | Connector được phép, test tiếng Việt/permissions |

## 17. Nguồn, giới hạn và tài liệu liên quan

Nguồn Paseo được đọc tại commit 197e84c33713ca88ad5608ce1eef5efd74f14ae3:

- [SDK quickstart](https://github.com/getpaseo/paseo/blob/197e84c33713ca88ad5608ce1eef5efd74f14ae3/public-docs/sdk/quickstart.md)
- [SDK agents: turn, parentage, permissions](https://github.com/getpaseo/paseo/blob/197e84c33713ca88ad5608ce1eef5efd74f14ae3/public-docs/sdk/agents.md)
- [SDK events: reconnect, epoch, rewind, completion](https://github.com/getpaseo/paseo/blob/197e84c33713ca88ad5608ce1eef5efd74f14ae3/public-docs/sdk/events.md)
- [SDK workspaces](https://github.com/getpaseo/paseo/blob/197e84c33713ca88ad5608ce1eef5efd74f14ae3/public-docs/sdk/workspaces.md)
- [Lifecycle](https://github.com/getpaseo/paseo/blob/197e84c33713ca88ad5608ce1eef5efd74f14ae3/docs/agent-lifecycle.md)
- [Orchestration workflows](https://github.com/getpaseo/paseo/blob/197e84c33713ca88ad5608ce1eef5efd74f14ae3/public-docs/orchestration-workflows.md)
- [Hub](https://github.com/getpaseo/paseo/blob/197e84c33713ca88ad5608ce1eef5efd74f14ae3/public-docs/hub/index.md)
- [Architecture](https://github.com/getpaseo/paseo/blob/197e84c33713ca88ad5608ce1eef5efd74f14ae3/docs/architecture.md)
- [CI](https://github.com/getpaseo/paseo/blob/197e84c33713ca88ad5608ce1eef5efd74f14ae3/.github/workflows/ci.yml)

Tài liệu nội bộ cùng thư mục:
- SoSanhPaseoAgentOrchestratorVaNextAI_Codex_PHONG-BGS_02_12_2026.md
- KhoangTrongNextAISoVoiPaseo_Codex_PHONG-BGS_02_12_2026.md

Đã dùng skill api-contract-design để xây resource/API/error/idempotency contract. Các mục tiêu và thiết kế mới là đề xuất của tài liệu; không phải tính năng được upstream bảo đảm. Lần lập đặc tả chỉ đọc source/tài liệu và viết hồ sơ, chưa thay code sản phẩm, chạy migration, nâng cấp SDK/daemon hoặc thực hiện kiểm thử runtime.



