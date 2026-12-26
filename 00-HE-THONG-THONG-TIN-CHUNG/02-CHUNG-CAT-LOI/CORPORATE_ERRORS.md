# KHO CHƯNG CẤT LỖI TOÀN TẬP ĐOÀN (`CORPORATE_ERRORS.md`)

> **Mục đích chiến lược:** Mọi lỗi phát sinh trong quá trình vận hành bất kỳ phòng ban hay AI Agent nào của **NextAI** đều phải được chưng cất vào đây và vào `errors_registry.json`. Khi nhân bản sang các mô hình **1-Person Company** trong tương lai, bộ tri thức này được đóng gói kèm ngay từ ngày đầu để công ty mới **không bao giờ vấp lại lỗi cũ**.

---

## ERR-001: Lỗi Whisper CUDA `fp16=True` trên GPU GTX 1660 Ti
* **Phòng phát hiện:** Phòng Marketing (`orch-marketing`)
* **Mức độ:** HIGH | **Áp dụng khi nhân bản:** Mọi công ty có pipeline Media/Whisper GPU
* **Triệu chứng:** Chạy Whisper mặc định `fp16=True` trên card Turing (GTX 1660 Ti) gây lỗi NaN hoặc giảm mạnh độ chính xác nhận diện phụ đề.
* **Rào chắn bắt buộc (Guardrail):** Luôn truyền `fp16=False` trong `model.transcribe(..., fp16=False)`.

## ERR-002: Lỗi HTTP 429 khi tải phụ đề tự động bằng `yt-dlp`
* **Phòng phát hiện:** Phòng Marketing (`orch-marketing`)
* **Mức độ:** MEDIUM | **Áp dụng khi nhân bản:** Mọi công ty dùng Content Ingestion
* **Triệu chứng:** Cờ `--write-auto-subs --sub-langs all` dễ gặp `HTTP 429: Too Many Requests` làm gãy toàn bộ lô tải video.
* **Rào chắn bắt buộc:** Luôn dùng `--ignore-errors` và ưu tiên tách phụ đề cục bộ bằng Whisper CUDA từ âm thanh tải về.

## ERR-003: Báo cáo xong ảo khi công cụ/thiết bị đứt kết nối ngầm
* **Phòng phát hiện:** Ban Giám sát (`orch-ban-giam-sat`) & Khối SP&CN (`orch-san-pham-cong-nghe`)
* **Mức độ:** CRITICAL | **Áp dụng khi nhân bản:** **100% Mọi 1-Person Company**
* **Triệu chứng:** ADB Samsung A50, Proxy, API hoặc script lỗi nhưng runner/agent vẫn hardcode kết quả `"PASS"` hoặc báo `"Đã hoàn thành"`.
* **Rào chắn bắt buộc:** Mọi báo cáo QA/Health phải tính động từ kết quả đo thực tế (`check_mcp_and_system_tools()`); cấm tuyệt đối hardcode `"PASS"`. Khi thiết bị/tool offline phải ghi rõ `STANDBY` / `OFFLINE` và gửi `ao report --stuck` hoặc cảnh báo lên Web Portal Chủ tịch.

## ERR-004: Rủi ro khóa tài khoản AdMob/AdSense khi test bằng Live Keys
* **Phòng phát hiện:** Khối SP&CN & Phòng Tài chính
* **Mức độ:** CRITICAL | **Áp dụng khi nhân bản:** Mọi công ty kiếm tiền AdMob/AdSense
* **Triệu chứng:** Dùng key quảng cáo thật trên máy test gây *Invalid Traffic* dẫn đến khóa vĩnh viễn tài khoản.
* **Rào chắn bắt buộc:** Khóa cứng Google Test Ad Unit IDs (`ca-app-pub-3940256099942544/...`) ở mọi bản dev/test; chỉ chuyển Live Key sau khi Chủ tịch phê duyệt trên Escalation Queue.

## ERR-005: Script tự động ghi đè xóa trắng hộp thư đầu vào (`inbox_links.txt`)
* **Phòng phát hiện:** Kiểm toán kiến trúc hệ thống (30/11/2026)
* **Mức độ:** HIGH | **Áp dụng khi nhân bản:** **100% Mọi 1-Person Company**
* **Triệu chứng:** `one_company_34_agents_runner.py` bản cũ mở `inbox_links.txt` bằng mode `"w"` mỗi lần chạy nên xóa sạch các link mới người dùng vừa thêm vào.
* **Rào chắn bắt buộc:** Chỉ tạo file mẫu khi file **chưa tồn tại** (`if not os.path.exists(...)`); khi chạy phải **đọc thực tế** danh sách đầu vào từ hộp thư, tuyệt đối không ghi đè dữ liệu người dùng.

## ERR-006: Ghi cứng đường dẫn máy cũ (`E:\1COMPANY\VAN-HANH`, `Desktop\...`)
* **Phòng phát hiện:** Kiểm toán kiến trúc hệ thống (30/11/2026)
* **Mức độ:** HIGH | **Áp dụng khi nhân bản:** **100% Mọi 1-Person Company**
* **Triệu chứng:** File `.bat`, script Python và tài liệu hardcode `E:\1COMPANY\VAN-HANH` làm hỏng toàn bộ khi chuyển sang ổ đĩa/máy mới hoặc chạy trong Git Worktree.
* **Rào chắn bắt buộc:** Mọi `.bat` dùng `%~dp0`, PowerShell dùng `$PSScriptRoot`, Python resolve động từ `__file__` hoặc biến môi trường `NEXTAI_GROUP_ROOT` / `NEXTAI_WORKSPACE_ROOT`.

## ERR-007: Đặt bộ phận Giám sát & Công nghệ chung bên trong Phòng Marketing
* **Phòng phát hiện:** Kiểm toán kiến trúc hệ thống (30/11/2026)
* **Mức độ:** CRITICAL | **Áp dụng khi nhân bản:** **100% Mọi Tập đoàn đa phòng ban**
* **Triệu chứng:** Một phòng vừa thực thi, vừa tự kiểm duyệt QA (`PHAN-BIEN`), vừa giữ code sản phẩm của Khối Công nghệ → chồng chéo, dẫm chân lên nhau, mất tính độc lập kiểm soát nội bộ.
* **Rào chắn bắt buộc:** Tách mỗi khối/phòng thành 1 Orchestrator độc lập với `owns` rõ ràng; `BAN GIÁM SÁT & KIỂM SOÁT NỘI BỘ` báo cáo trực tiếp Chủ tịch; liên kết liên phòng chỉ đi qua Handoff Contracts.

## ERR-008: Quét cổng trống bằng `connect_ex` từ port `<1024` & thay thế sai Brand/AdMob Unit
* **Phòng phát hiện:** Kiểm toán mã nguồn `nextai_automation_tools.py` (30/11/2026)
* **Mức độ:** MEDIUM | **Áp dụng khi nhân bản:** Mọi công ty có Backend/Rebrand Automation
* **Triệu chứng:** Quét cổng từ `1000` bằng `connect_ex` dễ chọn nhầm cổng privileged `<1024` hoặc cổng bị Windows Hyper-V/WSL đặt chỗ không `bind()` được; hàm đổi brand gộp mọi token thành `nextai` tạo `com.nextai.nextai` và đổi mọi AdMob Unit sang Interstitial làm lẫn Banner/Rewarded.
* **Rào chắn bắt buộc:** Kiểm tra cổng bằng `socket.bind(("127.0.0.1", port))` trong dải an toàn `1025..10000` (ưu tiên `>= 3000`); bảo toàn cấu trúc package `com.nextai.solution.<slug>` và giữ đúng loại AdMob Test Unit (Banner / Interstitial / Rewarded / Native) + bỏ qua các Test ID có sẵn.

### ERR-009 — Xác thực Portal cho phép thao tác khi chưa cấu hình PIN
- **Phòng phát sinh:** `orch-ban-giam-sat` (2026-11-30 15:17:22)
- **Nguyên nhân gốc:** src/lib/corp-service.ts checkChairmanPin trả ok:true khi CHAIRMAN_ACCESS_PIN rỗng; các route ghi dựa vào hàm này. Phát hiện bằng đọc mã, không phải bằng chứng khai thác thực tế.
- **Rào chắn phòng ngừa:** Bắt buộc xác thực cho truy cập từ xa và kiểm tra quyền từng hành động; thiếu cấu hình phải từ chối. Kiểm thử truy cập không xác thực, thiếu PIN, quyền agent và approval trước khi mở tunnel; giữ lớp Access bên ngoài nếu sử dụng.

### ERR-010 — Ảnh lớn phá khung báo cáo HTML & tệp JSON máy lọt danh sách báo cáo Chủ tịch
- **Phòng phát sinh:** `orch-san-pham-cong-nghe` (2026-12-01 21:41:05)
- **Nguyên nhân gốc:** Template HTML export thiếu max-width:100% cho thẻ img khiến ảnh 2048px đẩy lệch bố cục; bộ quét Deliverables cho phép cả đuôi .json/.jsonl hiển thị lên trang báo cáo.
- **Rào chắn phòng ngừa:** Bắt buộc đặt max-width:100% + căn giữa + lightbox zoom cho mọi ảnh trong buildStandaloneOfficeDocsHtml và loại bỏ toàn bộ .json/.jsonl khỏi pushArtifact của trang báo cáo người đọc.

### ERR-011 — Nhảy chéo hãng AI ngầm & cắt timeout 90s làm xả nhầm báo cáo fallback
- **Phòng phát sinh:** `orch-san-pham-cong-nghe` (2026-12-01 21:41:05)
- **Nguyên nhân gốc:** Router chat bỏ qua cấu hình active_provider/active_model đã chọn, gặp thiếu API key liền fallback sang Codex; timeout 90s quá ngắn cho model suy luận sâu như gpt-6.2-astra và fallback khớp từ khóa chung chung ('doanh thu') dẫn tới xả nhầm báo cáo Tháng 11.
- **Rào chắn phòng ngừa:** Bắt buộc gọi đúng CLI theo active_provider/active_model đã chọn qua NextAI Local Daemon (timeout 360s, hỗ trợ /cancel); cấm tự nhảy chéo sang hãng khác và khi lỗi CLI phải báo trung thực lý do lỗi, không đổ bảng dữ liệu lạc đề.

### ERR-012 — Mâu thuẫn trạng thái Chờ việc vs Đang làm do cờ RUNNING tĩnh trên JSON
- **Phòng phát sinh:** `orch-san-pham-cong-nghe` (2026-12-01 21:41:05)
- **Nguyên nhân gốc:** File agent_tasks.json giữ nguyên execution_stage='RUNNING' sau khi server khởi động lại hoặc từ dữ liệu seed, trong khi UI dịch mọi status IN_PROGRESS thành 'Đang làm' dù không có worker nào chạy.
- **Rào chắn phòng ngừa:** Dùng live-execution-state.ts làm nguồn chân lý duy nhất: chỉ hiển thị WORKING / '● Đang chạy thực tế' khi worker đang sống; mọi đầu việc IN_PROGRESS chưa có worker sống phải tự quy về QUEUED và hiển thị 'Chờ chạy tiếp' / 'Chờ thực hiện'.

### ERR-013 — Bao cao Watchdog Ads 07h30 do sai so lieu tu CSV cu do bo qua Meta API va sai ten bien env
- **Phòng phát sinh:** `orch-san-pham-cong-nghe` (2026-12-02 08:37:14)
- **Nguyên nhân gốc:** ads-watchdog-service.ts khoa liveMeta=null cho ADS_0730, doc sai bien META_ACCESS_TOKEN thay vi META_ADS_ACCESS_TOKEN, va khong goi Pancake POS API nen roi ve daily_account_history.csv cu (2026-11-30 sang, 1.32M) thay vi du lieu that 2026-12-01 (13.78M).
- **Rào chắn phòng ngừa:** Bat buoc keo Meta Graph API LIVE (du META_AD_ACCOUNT_IDS voi fallback META_ADS_ACCESS_TOKEN/META_ACCESS_TOKEN) va Pancake POS LIVE theo time_range chinh xac (yesterday cho 07:30, today cho 12:00/20:00); neu API loi phai ghi ro canh bao ERR-003, cam am tham dung CSV cu.

### ERR-014 — Agent Runner bỏ qua Antigravity CLI, timeout 95s trên Codex & nhiễm ANTHROPIC_API_KEY cũ vào Claude CLI
- **Phòng phát sinh:** `orch-san-pham-cong-nghe` (2026-12-02 09:11:33)
- **Nguyên nhân gốc:** agent-runner-service.ts vẫn dùng runCliWithStdin cũ (shell:true, timeout 95s, thiếu agy CLI, giữ nguyên ANTHROPIC_API_KEY hết hạn trong env và cắt 220 ký tự đầu của stderr).
- **Rào chắn phòng ngừa:** Thống nhất toàn bộ thực thi tác vụ qua executeViaSelectedCli + NextAI Local Daemon (timeout 240-300s, shell:false, ánh xạ slug CLI thật, lọc nhiễu stderr, gỡ ANTHROPIC_API_KEY khi gọi claude, hàng đợi tối đa 2 CLI đồng thời).

### ERR-015 — Paseo adapter ghi STOPPED dù lệnh stop thất bại
- **Phòng phát sinh:** `orch-ban-giam-sat` (2026-12-02 09:55:29)
- **Nguyên nhân gốc:** Phân tích tĩnh agent-runtime-base.ts:567-576: vòng lặp cập nhật job và saveRuntimeJobsStore chạy vô điều kiện sau spawnCapture; res.code chỉ được kiểm tra ở giá trị trả về. Chưa kích hoạt tình huống lỗi thực tế trong lần đánh giá.
- **Rào chắn phòng ngừa:** Chỉ xác nhận STOPPED khi backend xác nhận dừng. Nếu lệnh lỗi hoặc timeout, giữ trạng thái chưa xác nhận và đối soát agent ID; bổ sung ca kiểm thử stop thất bại trước khi nghiệm thu vận hành. Lỗi mới được ghi nhận, chưa sửa code trong tác vụ so sánh.

### ERR-016 — Guard dừng khẩn ở runtime route đặt sai phía claim và stop
- **Phòng phát sinh:** `orch-ban-giam-sat` (2026-12-02 10:35:27)
- **Nguyên nhân gốc:** Phân tích tĩnh portal/src/app/api/runtime/route.ts:57-74 xử lý WORKER_CLAIM_NEXT trước khi đọc emergency_stop; PASEO_STOP ở dòng 100 sau nhánh trả 423. Route có thể nhận claim khi stop bật và chặn yêu cầu dừng Paseo. Chưa tái hiện hành vi trên dịch vụ chạy.
- **Rào chắn phòng ngừa:** Áp auth trước rồi phân loại action: chặn claim/launch/send khi emergency stop; cho inspect/cancel/deny-permission và receipt replay hợp lệ. Kiểm thử stop đang bật cho cả claim và cancel. Sửa theo RT-02 trong đặc tả; chưa sửa code ở tác vụ lập tài liệu.

### ERR-017 — PowerShell Copy-Item -Path bo sot route dong [id] cua Next.js va SQLite nested transaction loi
- **Phòng phát sinh:** `orch-san-pham-cong-nghe` (2026-12-02 11:12:46)
- **Nguyên nhân gốc:** PowerShell xem [id] trong -Path la wildcard pattern; SQLite khong cho BEGIN IMMEDIATE long nhau neu khong dung SAVEPOINT.
- **Rào chắn phòng ngừa:** Bat buoc dung [System.IO.File]::Copy / -LiteralPath + kiem tra bang route sau next build; dung SAVEPOINT theo txDepth trong RuntimeStore.withTransaction.

### ERR-018 — MySQL 8 tu khoa rank va Prisma camelCase createdAt/updatedAt tren bang customer_contact_identities
- **Phòng phát sinh:** `orch-san-pham-cong-nghe` (2026-12-02 12:26:32)
- **Nguyên nhân gốc:** Schema Prisma cua CRM tron lan snake_case va camelCase (updatedAt tren users/orders/customer_contact_identities nhung updated_at tren msg_contacts) va rank la reserved keyword MySQL 8.
- **Rào chắn phòng ngừa:** Chay SHOW COLUMNS xac minh ten cot thuc te truoc khi viet truy van SQL va luon dung backtick cho cot rank, dong thoi kiem thu LIVE toan bo endpoint sau build.

### ERR-019 — Runtime v2 chưa cưỡng chế policy và điều kiện hoàn tất xuyên suốt API, store và worker
- **Phòng phát sinh:** `orch-ban-giam-sat` (2026-12-02 12:34:54)
- **Nguyên nhân gốc:** Policy rải ở helper nhưng route bỏ department; production giữ fixture bypass; caller tự nới acceptance và tự đưa check/hash; artifact fallback đọc company root. Projector return khi thiếu target nhưng caller đánh applied; daemon chỉ maintenance. Fingerprint thiếu semantic fields, capacity/lease thiếu reservation nguyên tử; capability theo version thay vì implementation. Test fixture khác cấu trúc nghiệp vụ, chủ yếu mock/counter nên không phát hiện. Chi tiết F-01..F-11 trong audit.
- **Rào chắn phòng ngừa:** Authorize resource và HR fail closed ở service; criteria/hash/checks phía server; file scope theo run; chỉ applied sau xác minh target/task revision; worker dài hạn sở hữu dispatch/recovery; reserve capacity/fencing nguyên tử; fingerprint đủ semantic fields; capability có receipt/backend proof. Giữ 8 negative probes thành regression tests và chạy AC-05/08/13/18/22 qua process/API thực trước công bố tự chủ.

### ERR-020 — Lo hong kiem soat Runtime v2 (ERR-019: caller bypass acceptance, thieu resource auth, outbox applied gia, concurrency race, HR magic prefix)
- **Phòng phát sinh:** `orch-san-pham-cong-nghe` (2026-12-02 13:45:14)
- **Nguyên nhân gốc:** Route chuyen tiep co require_artifacts/allow_self_approval tu caller, listRuns/detail/acceptance chua kiem tra department ownership, outbox return im lang khi thieu file dich, dispatch chua reserve slot trong BEGIN IMMEDIATE, va validateHrAndPolicy co nhanh FIXTURE-.
- **Rào chắn phòng ngừa:** Bat buoc authorizeRunAccess/authorizeDepartmentAccess tai service va moi route, server tu tinh SHA-256 va kiem tra checks/criteria_version, outbox chi danh APPLIED va nha claim sau read-back verify, reserveDispatchSlot atomic theo RUNTIME_LIMITS.max_concurrent_runs, HR fail-closed khong magic prefix, kiem chung bang 18 test hoi quy.

### ERR-021 — Coordinator nhận đánh thức của Portal nhưng hàng đợi Paseo không có consumer mặc định
- **Phòng phát sinh:** `orch-ban-giam-sat` (2026-12-02 14:38:03)
- **Nguyên nhân gốc:** API coi đánh thức worker thành công là đã có nơi dispatch, trong khi worker chỉ lấy run native. Test đánh giá adapter và store riêng chưa chứng minh lệnh nhận qua HTTP của từng backend được thực thi.
- **Rào chắn phòng ngừa:** Chỉ nhận việc cho backend có consumer sẵn sàng hoặc trả trạng thái thiếu năng lực ngay. Test receipt HTTP tới dispatch cho từng backend khi worker online, sau restart, xác nhận đúng một lần qua trace và kiểm readiness riêng cho DB/worker.

### ERR-022 — Post-IO Worker Bare UPDATE & Orphaned Unserved Backend Queue
- **Phòng phát sinh:** `orch-san-pham-cong-nghe` (2026-12-02 15:11:11)
- **Nguyên nhân gốc:** Worker ghi UPDATE SQLite theo id sau await mang khong kiem tra lai lease/version co the ghi de run da bi cancel/takeover; route submit tra 202 QUEUED cho backend khong co consumer tao run mo coi.
- **Rào chắn phòng ngừa:** Bat buoc dung guardedUpdateRun (BEGIN IMMEDIATE CAS) sau moi await I/O va fail-fast 422 UNSUPPORTED_CAPABILITY truoc khi accept khi backend khong nam trong supported_backends.

### ERR-023 — SSE kết thúc phát lại ở 10.000 sự kiện dù lịch sử run còn dữ liệu
- **Phòng phát sinh:** `orch-ban-giam-sat` (2026-12-02 15:49:57)
- **Nguyên nhân gốc:** Nhánh catch-up ban đầu giới hạn 40 trang × 250 sự kiện rồi đóng dựa vào trạng thái terminal mà chưa đối chiếu cursor với seq cuối đã lưu.
- **Rào chắn phòng ngừa:** Khi terminal chỉ đóng sau khi phát tới seq cuối hoặc gửi chỉ dẫn phân trang cho client. Test HTTP cả stream đang mở và reconnect sau khi run kết thúc với trên 10.000 sự kiện.

### ERR-024 — Tu test qua de dai va thuc thi lenh kiem thu tu workspace untrusted trong Web Portal
- **Phòng phát sinh:** `orch-san-pham-cong-nghe` (2026-12-02 18:02:43)
- **Nguyên nhân gốc:** Thieu cong kiem toan doi khang doc lap truoc khi ban giao va de HTTP handler chay package.json/tsc cua workspace voi full process.env cua server.
- **Rào chắn phòng ngừa:** Bat buoc 3 vong kiem toan doi khang doc lap (read-only red-team-auditor VERDICT: PASS) truoc khi ban giao; chi cho phep kiem tra artifact thuan in-process trong Web Portal, moi kiem tra ma nguon chay ngoai va chung thuc HMAC qua scope runtime:worker_attest.

### ERR-025 — Gửi lại một yêu cầu tạo việc sinh thêm task dù worker bảo vệ run khỏi trùng
- **Phòng phát sinh:** `orch-ban-giam-sat` (2026-12-02 18:31:57)
- **Nguyên nhân gốc:** API ghi task nghiệp vụ trước khi bộ điều phối đối chiếu khóa idempotency. Lần retry đã tạo ID task khác trước khi phát hiện xung đột payload của run.
- **Rào chắn phòng ngừa:** Ghi receipt cho thao tác cha trước khi sinh task/assignment. Mỗi task con có khóa riêng. Test HTTP với cùng Idempotency-Key và kiểm đúng một task/run theo từng phòng ngay cả sau mất phản hồi.

### ERR-026 — Nghiệm thu hoặc backup báo đạt khi thiếu bài kiểm nghiệp vụ, nội dung hoặc file thành phẩm
- **Phòng phát sinh:** `orch-ban-giam-sat` (2026-12-02 22:19:48)
- **Nguyên nhân gốc:** Verifier ưu tiên fast suite khi có, report dùng preview giới hạn 400 ký tự và full DR chỉ xác minh tập file đã thu thập, có thể ít hơn danh sách trong SQLite.
- **Rào chắn phòng ngừa:** Khóa bộ test theo task, lưu thành phẩm nguyên văn và đối soát mọi file theo SHA gốc. Thử một bài nghiệp vụ lỗi, một báo cáo vượt 400 ký tự, một gói thiếu file trước khi tuyên bố đủ.

### ERR-027 — Watchdog quảng cáo nhân đôi số liệu và báo an toàn khi thiếu dữ liệu
- **Phòng phát sinh:** `orch-ban-giam-sat` (2026-12-03 07:25:10)
- **Nguyên nhân gốc:** Gộp POS toàn cửa hàng vào Meta, cộng cả chiến dịch lẫn nhóm quảng cáo, thay danh sách cảnh báo bằng kết quả lượt lỗi.
- **Rào chắn phòng ngừa:** Kiểm bằng fixture có một đơn trùng nguồn và một nhóm con. Khi mất API phải giữ cảnh báo, ghi độ phủ và trạng thái chưa đủ dữ liệu.

### ERR-028 — Bẫy kế thừa NODE_TEST_CONTEXT và đồng bộ đường dẫn [param] trên Windows
- **Phòng phát sinh:** `orch-san-pham-cong-nghe` (2026-12-03 10:25:25)
- **Nguyên nhân gốc:** Khi Verifier chạy node --test trong tiến trình test cha, NODE_TEST_CONTEXT khiến test con bỏ qua toàn bộ tệp mà vẫn trả exit 0; đồng thời Test-Path không có -LiteralPath bỏ qua tệp route động [id].
- **Rào chắn phòng ngừa:** Luôn xóa NODE_TEST_CONTEXT/TEST_CONTEXT khỏi env tiến trình con và fail-closed khi 0 test thực thi; luôn dùng -LiteralPath kèm đối chiếu SHA-256 khi đồng bộ mã nguồn giữa 1COMPANY và MINHCHAU.

### ERR-029 — Lần backup lỗi làm mất bản sao lưu tốt trước đó và gói báo đầy đủ có thể không phục hồi được
- **Phòng phát sinh:** `orch-ban-giam-sat` (2026-12-03 11:02:10)
- **Nguyên nhân gốc:** Tiến trình ghi trực tiếp vào đích dùng lại rồi xóa cả thư mục khi kiểm tệp thất bại. Khả năng xác minh biên nhận bằng khóa trong gói chỉ được kiểm khi restore.
- **Rào chắn phòng ngừa:** Xuất vào staging riêng, kiểm gói phục hồi được trước khi công bố. Khi retry thất bại, kiểm hash và khả năng khôi phục của bản cũ. Kiểm khóa bắt buộc với biên nhận máy ngay lúc backup.

### ERR-030 — Lo hong sao luu ghi de, bo sot kiem thu TS/nonce va xung dot POS/Watchdog/HR o che do JSON_FALLBACK
- **Phòng phát sinh:** `orch-san-pham-cong-nghe` (2026-12-03 15:09:02)
- **Nguyên nhân gốc:** Backup ghi truc tiep vao outDir truoc khi kiem tra toan ven; Verifier chi quet *.test.mjs va truyen tham so qua argv; Watchdog dung e.roas > 0 va fallback Meta Pixel khi POS huy/hoan hoac ad-503; HR cap nhat cuc bo thieu dong bo team_id/lead/Office/HR master.
- **Rào chắn phòng ngừa:** Moi backup phai dung sibling staging + atomic swap + bao ve thu muc phong ban cap goc; Verifier dung tsc tin cay + stdin-nonce + bound fs.writeSync/process.exit; Watchdog chan SCALE_UP khi POS conflict/ad-503 va khoa baseline spend bat bien; HR JSON_FALLBACK dong bo nguyen tu 5 nguon va chan stale Office save.

### ERR-031 — Quyết định ngân sách đảo chiều khi mất POS hoặc bị giữ sau khi dữ liệu và kỳ đánh giá thay đổi
- **Phòng phát sinh:** `orch-ban-giam-sat` (2026-12-03 15:43:27)
- **Nguyên nhân gốc:** Độ phủ bốn API Ads bỏ qua nguồn POS cần để đối soát. Logic mở lại cảnh báo theo mức chi cũ không phản ánh kỳ mới và thay đổi mức nghiêm trọng.
- **Rào chắn phòng ngừa:** Đối chiếu POS nếu đã cấu hình trước khi tăng ngân sách, giữ dữ liệu xác nhận cuối khi mất kết nối. Kiểm đổi ngày, mức độ và tình trạng thiếu dữ liệu trước khi áp dụng lại quyết định cũ.

### ERR-032 — Cảnh báo cắt lỗ sai khi nguồn quảng cáo và POS mất kết nối ở các lượt kế tiếp
- **Phòng phát sinh:** `orch-ban-giam-sat` (2026-12-04 15:26:44)
- **Nguyên nhân gốc:** Trường doanh thu vắng bị quy thành 0; bản đối soát theo đối tượng bị thay khi danh sách đối tượng Meta tạm thời rỗng.
- **Rào chắn phòng ngừa:** Phân biệt thiếu dữ liệu với giá trị 0 đã xác nhận, lưu lần đối soát theo đối tượng và ngày, và chạy kiểm thử chuỗi mất nguồn luân phiên trước khi nghiệm thu.

### ERR-033 — Khong blind-copy seo-routes.ts va ChairmanPortalApp.tsx giua 1COMPANY va MINHCHAU
- **Phòng phát sinh:** `orch-tai-chinh` (2026-12-04 15:48:26)
- **Nguyên nhân gốc:** MINHCHAU co 3 tab dac thu (realtime, fashion, partners) khong co ben 1COMPANY; neu copy de se lam mat tab thoi trang.
- **Rào chắn phòng ngừa:** Luon kiem tra SHA256 parity truoc khi sua; sua doc lap seo-routes.ts va ChairmanPortalApp.tsx tren tung cum, chi mirror cac file dung chung voi SHA256 MISMATCH=0.

### ERR-034 — Sổ lương trùng mã dòng của hai người và tính lại khoản đã trả khi sửa ghi chú
- **Phòng phát sinh:** `orch-ban-giam-sat` (2026-12-04 16:17:51)
- **Nguyên nhân gốc:** Định danh dòng phụ thuộc mã nhân viên có thể tái sử dụng. Luồng cập nhật văn bản chạy lại phép tính theo chính sách hiện hành.
- **Rào chắn phòng ngừa:** Dùng định danh bất biến theo nhân sự và kỳ, kiểm dữ liệu cũ, lưu ảnh chụp các khoản khi chốt và tách sửa ghi chú khỏi luồng điều chỉnh tài chính.

### ERR-035 — Canh bien ke thua APPROVED_PAUSE cap cha luu vao active_alerts lam khoa nhom con sau khi mo lai
- **Phòng phát sinh:** `orch-san-pham-cong-nghe` (2026-12-04 16:31:47)
- **Nguyên nhân gốc:** Khi nhom quang cao con ke thua status APPROVED_PAUSE tu chien dich cha va duoc ghi vao active_alerts, luot quet sau doc active_alerts thanh quyet dinh doc lap neu khong danh dau inherited_parent_pause.
- **Rào chắn phòng ngừa:** Gan co inherited_parent_pause=true cho canh bao con ke thua, bo qua no khi nap prevAlertByKey va khong ghi vao acknowledged_holds de mo lai chien dich cha la tu dong mo khoa nhom con.

### ERR-036 — Canh bao pending_reconciliation con chua cum tu ha 20-30% va --ensure-once bi Job Object cua shell dong
- **Phòng phát sinh:** `orch-san-pham-cong-nghe` (2026-12-04 16:58:32)
- **Nguyên nhân gốc:** Chuoi thong diep pending_reconciliation viet 'CHUA de xuat tang/ha 20-30%' chua substring 'ha 20-30%'; con lenh --ensure-once chay trong PowerShell sub-shell bi Windows Job Object dong tien trinh con khi shell thoat.
- **Rào chắn phòng ngừa:** Thong diep pending_reconciliation chi ghi 'Giu nguyen ngan sach, CHUA dieu chinh tang/cat ngan sach' va duoc chan bang regex test V28-01; khi reload OS Supervisor tu CLI luon kich hoat qua schtasks /run /tn \NextAI_OS_AutoStart_Supervisor.

### ERR-037 — Tái sử dụng ID chứng từ đã trả khi xóa và lập lại bảng lương
- **Phòng phát sinh:** `orch-ban-giam-sat` (2026-12-04 19:31:33)
- **Nguyên nhân gốc:** Thao tác xóa chưa xét trạng thái PAID và chứng từ đang tham chiếu. ID sinh từ nhân sự và kỳ được cấp lại khi lập bản thay thế.
- **Rào chắn phòng ngừa:** Khóa thao tác xóa đối với chứng từ đã chốt hoặc có tham chiếu, ghi giao dịch đảo khi hủy và bảo toàn ID chứng từ lịch sử.

### ERR-038 — Ad-map 503 reset doanh thu POS, stale MySQL overwrite va CSS Grid 1fr gay tran ngang mobile
- **Phòng phát sinh:** `orch-san-pham-cong-nghe` (2026-12-04 22:26:38)
- **Nguyên nhân gốc:** Khi Meta level=ad loi 503 ma POS van song, code cu bo qua cache POS cung ngay; mirror MySQL cham khong kiem tra revision don dieu tren dia/DB; con @media mobile dung grid-template-columns: 1fr khien select/input gian vuot 375px.
- **Rào chắn phòng ngừa:** Bat buoc giu cache POS cung ngay khi ad-map 503, chan xoa dong PAID bang HTTP 409, gan ledger_revision/write_seq kiem truoc va sau khi mo ket noi MySQL, dung matchesPathBoundary cho Supervisor va dung minmax(0,1fr) + Playwright 375px QA cho moi giao dien moi.

### ERR-039 — Mobile 384px pill squeeze & flex LIVE suffix vertical wrap
- **Phòng phát sinh:** `orch-san-pham-cong-nghe` (2026-12-05 16:45:45)
- **Nguyên nhân gốc:** Bang nhieu cot trong .table-wrap khong co min-width va anonymous text node trong flex button bi co lai tren man hinh 384px
- **Rào chắn phòng ngừa:** Luon boc suffix trang thai trong flex button bang span whiteSpace nowrap + flexShrink 0 va giu .table-wrap .pill nowrap + min-width cho bang >= 5 cot

### ERR-040 — Bao cao Chi phi hang ngay bi dung o 2026-11-30 do chi doc CSV tinh trong BUSINESS DATA/IN
- **Phòng phát sinh:** `orch-san-pham-cong-nghe` (2026-12-08 09:36:59)
- **Nguyên nhân gốc:** getChairmanExecutiveReportsHub() chi parse daily_account_history.csv (read-only, xuat ngay 30/11) va chua merge so lieu LIVE da keo hang gio/hang ngay trong DAILY_ADS_WATCHDOG.json
- **Rào chắn phòng ngừa:** Luon merge DAILY_ADS_WATCHDOG.json (ADS_0730 chot ngay priority 4 + hourly_runs/ADS_1200/2000 priority 2 voi pos_store_summary guard) len tren CSV lich su, khong bao gio ghi vao BUSINESS DATA/IN

### ERR-041 — P&L theo ma SP dung uoc luong cung GV 30% va CostBase chua dong bo danh muc that
- **Phòng phát sinh:** `orch-san-pham-cong-nghe` (2026-12-08 10:22:20)
- **Nguyên nhân gốc:** product_costbase_db.json chi co 3 mau demo va product_pnl chi dung cot net_profit_gv30 tu CSV
- **Rào chắn phòng ngừa:** Luon join product_costbase_db.json + sku_costbase_reference.json vao product_pnl theo ma chuan hoa va luu dong bo MySQL + JSON

### ERR-042 — Xung dot useEffect ghi de query param ?tab= trong SmartAutonomyPanel va sai chu ky appendActivityLog
- **Phòng phát sinh:** `orch-san-pham-cong-nghe` (2026-12-08 17:42:13)
- **Nguyên nhân gốc:** Hai useEffect rieng cung goi setSubView theo thu tu khai bao khien initialSubView ghi de URL query param; route moi goi appendActivityLog theo 3 tham so vi tri.
- **Rào chắn phòng ngừa:** Hop nhat thanh 1 useEffect uu tien URLSearchParams truoc initialSubView, kiem tra chu ky ham corp-service bang tsc --noEmit va xac minh deep-link bang Playwright that.

### ERR-043 — Run phong ban FAILED khong hien len bang giao viec; token .env.local moi khong co hieu luc khi portal chua restart
- **Phòng phát sinh:** `orch-vp-chu-tich` (2026-12-21 12:18:04)
- **Nguyên nhân gốc:** 1) runtime_outbox AGENT_TASK_PROJECTION chi duoc tao khi co acceptance decision (store.ts), BACKEND_STATE_FAILED khong tao projection -> task ket IN_PROGRESS/QUEUED 0%. 2) getEnvVal() doc process.env truoc, chi doc .env.local khi process.env rong; Next.js prod khong hot-reload env. 3) work-dispatch.ts mac dinh permission_mode=read-only -> agy --mode plan headless tu choi moi tool mcp; coordinator hardcode timeout_ms=240_000.
- **Rào chắn phòng ngừa:** Khi run_state=FAILED phai ghi ngay status=AGENT_ERROR + issue_reason vao agent_tasks.json va bao Giam doc phong; sau khi doi bat ky token trong .env.local phai restart service hoac uu tien doc file; task can tool/MCP hoac sua code phai dispatch voi permission_mode standard/full-access va timeout du lon; co co che auto-accept hoac nhac nghiem thu khi required_checks=manual_review.

### ERR-044 — Daemon timeout chi giet cmd.exe wrapper: codex chay tiep thanh tien trinh ma, bao cao bi vut vao TEMP, job bi ghi FAILED oan
- **Phòng phát sinh:** `orch-vp-chu-tich` (2026-12-21 12:26:49)
- **Nguyên nhân gốc:** runSingleCodexProcess spawn 'cmd.exe /c codex.cmd ...'; timer timeout dung child.kill thay vi taskkill /T => grandchild song sot; tmpOut bi xoa truoc khi codex ghi; coordinator hardcode timeout_ms=240000 thap hon thoi gian thuc te 280-320s cua viec sync/doi soat.
- **Rào chắn phòng ngừa:** Khi timeout: goi killChildProcessTree(child) (taskkill /T /F), khong unlink tmpOut truoc khi process thoat, ghi run_state=TIMEOUT va dinh kem output tre neu co; cho phep policy/dept dat timeout_ms (codex >= 360s); giam sat %TEMP%/nextai_codex_*.txt mo coi.

### ERR-045 — Scheduler dong bo 5 phut cua portal Next.js chi khoi dong sau lan goi API dau tien -> sau moi restart bang LIVE ngung cap nhat am tham
- **Phòng phát sinh:** `orch-vp-chu-tich` (2026-12-21 13:23:49)
- **Nguyên nhân gốc:** ensureRealtimeSalesScheduler() chi duoc goi trong route handler /api/minhchau/sales-sync; module khong duoc import luc boot nen setInterval khong ton tai cho toi khi co nguoi goi API (18/12 10:41 -> 21/12 09:35 khong co lan sync nao).
- **Rào chắn phòng ngừa:** Arm moi scheduler nen tang trong src/instrumentation.ts register() (NEXT_RUNTIME=nodejs) + chay 1 boot-sync ngan sau 15s; giam sat: neu last_sync_at > 2x interval thi canh bao len bang Chu tich.

### ERR-046 — Doi API key Pancake lam id don doi hinh dang -> moi don bi luu 2 lan, bang Meta x POS cua Chu tich nhan doi doanh thu 02-18/12
- **Phòng phát sinh:** `orch-vp-chu-tich` (2026-12-21 16:37:11)
- **Nguyên nhân gốc:** upsertSinglePancakeOrder dat ma don PK-<o.id>; CLI token cu tra id = ma noi bo dai (kem display_id ngan), API key moi tra id = so don ngan; snapshot/ledger/chairman report tinh thang tren bang orders khong khu trung; chairman report ghi de so chot Watchdog bang snapshot vo dieu kien.
- **Rào chắn phòng ngừa:** Khoa don = display_id ?? id (3 cho: rawId, seenOrderIds, webhook) + tra gop theo metadata.display_id/pancake_id; snapshot/ledger khu trung theo khoa don; canh bao khi COUNT(DISTINCT khoa) theo ngay khac total_entries cua Pancake; chot lai T+1/T+7 cho huy/hoan; moi lan doi credential phai chay doi soat 1 ngay truoc khi bat scheduler.

### ERR-047 — Suy quyen thuc thi (standard/workspace-write) tu truong permission_mode/task_kind trong agent_tasks.json ma agent co the tu ghi
- **Phòng phát sinh:** `orch-vp-chu-tich` (2026-12-21 16:56:56)
- **Nguyên nhân gốc:** resolveDefaultPermissionMode uu tien task.permission_mode va regex task_kind; agent_tasks.json duoc agent/CEO runtime ghi lai thuong xuyen (projection, re-dispatch) nen khong phai nguon tin cay cho quyet dinh quyen.
- **Rào chắn phòng ngừa:** Quyen ghi chi tu tham so tuong minh cua caller hoac chinh sach theo phong do operator dat qua env; khong doc quyen tu ban ghi task; giu fail-closed read-only khi thieu workspace; them review bao mat tu dong vao quy trinh commit.

### ERR-048 — DB sản xuất chết 2 ngày không ai biết: run 'thành công' chỉ vì tiến trình thoát mã 0, không ai nghiệm thu, không escalation hạ tầng
- **Phòng phát sinh:** `orch-vp-chu-tich` (2026-12-24 17:07:16)
- **Nguyên nhân gốc:** Trạng thái run được suy từ exit code của daemon, không từ nội dung/mục tiêu; required_checks chỉ manual_review nhưng không ai bấm nghiệm thu; supervisor auto-heal vô hạn (30s) không có ngưỡng báo động; MySQL datadir đặt trên HDD đang hỏng NTFS và có 2 watcher cùng spawn; không có job backup.
- **Rào chắn phòng ngừa:** 1) Output chứa marker BLOCKED/'chờ quyền' → run FAILED + escalation CRITICAL; 2) Supervisor: sau 5 lần khởi động thất bại liên tiếp → dừng auto-heal + ghi ESCALATIONS_CHU_TICH; 3) db_status.connected=false >10 phút → cảnh báo đỏ trong executive report/CEO brief; 4) chỉ 1 chủ sở hữu mysqld; 5) mysqldump nextai_corp hằng đêm sang SSD; 6) quyền ghi luôn đòi workspace kể cả khi permissionMode tường minh; 7) không đặt DB sản xuất trên volume NTFS đang báo 55/130.

### ERR-049 — Dừng supervisor để chữa MySQL làm sập luôn portal: kiểm tra job-object/cây tiến trình trước khi dừng tiến trình cha
- **Phòng phát sinh:** `orch-vp-chu-tich` (2026-12-24 18:08:26)
- **Nguyên nhân gốc:** Supervisor được pythonw silent-launcher khởi động; tiến trình con thuộc cùng cây/job nên chết theo cha dù code spawn detached:false+unref; không có cơ chế tắt riêng một service (mysql) mà không dừng cả supervisor; lock file không tự dọn khi cha bị kill.
- **Rào chắn phòng ngừa:** 1) Thêm cờ NEXTAI_SUPERVISOR_SKIP_SERVICES để tắt riêng từng service mà không dừng supervisor; 2) Trước khi dừng tiến trình cha trên Windows, kiểm tra Job Object / thử trên DEMO trước; 3) acquireSupervisorLock tự xóa lock của PID đã chết; 4) Runbook khôi phục DB phải ghi rõ cửa sổ downtime dự kiến và báo Chủ tịch trước khi dừng supervisor.
