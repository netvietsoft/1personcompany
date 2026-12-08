# V4 bổ sung từ AGENTS.md của 1COMPANY

Trạng thái: cấu trúc và cấu hình đã áp dụng; runtime V4 chưa được nghiệm thu. Đây là supplement hiện hành, không sửa nội dung bản gốc do Chủ tịch cung cấp.

Nguồn: [V4 nguyên bản](1STUDIO-APP_V4_Master_Architecture_Setup.txt), [AGENTS34 gốc](../HISTORY/AGENTS_34_AGENT_MODEL_20261208.md), [quy tắc hiện hành](../../COMPANY_RULES.md). Provenance/hash: MIGRATIONS/20261208_V4_LAYOUT/external_input_provenance.json.

## Những gì kế thừa
- Chủ tịch quyết định mục tiêu/ngân sách/quyền; agent tự làm công việc đủ điều kiện, chỉ escalation điều cần quyết định.
- Giữ34 profile (Simon,Toby,6 director và26 specialist) dưới CONFIG/agent_profiles.json; ánh xạ sang43đơn vị00–42, không tạo thêm43 CLI thường trực. Media/distribution/monetization vẫn phục vụ portfolio, bên cạnh dây chuyền app.
- NETVIET là công ty; NextAI là brand sản phẩm. Không đổi package `com.nextai.solution.studio` hoặc namespace app khi đổi cơ cấu.
- Kế thừa4 skill công ty có một nguồn tại KNOWLEDGE_BASE/SKILLS/COMPANY; `.agents/skills` và `.claude/skills` cùng trỏ tới đó. Skills cũ được cập nhật theo quy tắc V4 và có bản nguyên gốc backup.
- Giữ AdMob test keys khi dev/QA, explicit approval scope cho live/publish/spend; health/tool failure phải báo thật, không PASS giả.
- Giữ toàn bộ lịch sử task/rework/QA/memory, chỉ phân loại lại nơi lưu. REWORK_06/TASK_24 và kết quả máy thật có ưu tiên so với PASS lịch sử.
- Cho phép reuse có kiểm chứng cả CONVERT..Convert4 theo chỉ đạo mới; mô tả nguồn cũ không thay thế đánh giá quyền sử dụng/model/material/runtime.

## Thay đổi vận hành
Nguồn trạng thái chuẩn đích là DB/workflow engine. `ao` hiện chỉ là một tích hợp có cấu hình, chưa được chứng minh đáp ứng toàn bộV4. Không có35thưmục hay34 profile nào tự thay cho Scheduler/Watchdog. Cấu hình CLI phải probe thật; default routing order chỉ là đề xuất. File queue hiện hữu được giữ như legacy records và chỉ import vào DB sau khi có contract/migration.

Mapping namespace có trong CONFIG/paths.json. SOURCE/NextAIStudio và TOOLS/mobile-agent-testers giữ vị trí vật lý vì có backend/build paths đang dùng; PROJECTS và department registries trỏ tới chúng. Không tạo bản sao app hoặc một scheduler cạnh tranh.

## Hợp đồng phải chốt ở milestone runtime
1. Execution lease của CLI và quyền duyệt/publish của Kernel khác vòng đời: việcCLIthoát sau SUBMITTED không được làm mất quyền audit artifact hợp lệ; generation/approved snapshot vẫn phải được kiểm tra. Chốt ADR trước coding.
2. External action dùng operation_intent_id ổn định xuyên mọi attempt/provider. Effect ledger giữ pending/succeeded/unknown/external_id; không tạo intent mới chỉ vì failover.
3. Ngân sách/SLA và tiêu chí sản phẩm có dữ liệu thật. Điểm90,3attempts hay chu kỳ90giây trong V4 là ví dụ; không coi là policy đã đo/chạy.
4. Rule có thể kiểm tra bằng code phải được gate thực thi; văn bản policy/registry hiện tại chưa bảo đảm isolation, fencing hoặc auto-recovery.

## Chứng minh hoàn thành runtime
Một chuỗi thật: brief → task/lease/resource → AGY hoặc provider hợp lệ chạy → lỗi có kiểm soát → QC/Watchdog phát hiện → portable pack → providerkhác chạy thật → Audit → ACK → bước sau tự chạy → final artifact/report → regression + restart recovery. Mock chỉ chứng minh mô phỏng. Hai lỗi export NextAI là candidate phù hợp cho acceptance sản phẩm, không phải lý do tự chạy lại thiết bị trong migration.

## Mở rộng hồ sơ theo chỉ đạo ngày 08/12/2026

Bổ sung 15 profile chuyên trách, nâng tổng lên 49; giữ nguyên 34 ID và provenance kế thừa. Tám bộ phận từng trống đã được gán profile; mỗi bộ phận ngoài Chủ tịch có đầu mối chịu trách nhiệm. [Danh sách và nhiệm vụ](../../ORGANIZATION/34_AGENT_MANAGEMENT/ROLE_MAPPING.md), [owner cho 9 dịch vụ còn thiếu](V4_RUNTIME_OWNERSHIP.md).

Hồ sơ bổ sung là phân công triển khai/kiểm định, chưa phải worker được đăng ký. Không thay trạng thái NOT_IMPLEMENTED hoặc tự bật điều phối; từng capability cần probe, task và bằng chứng riêng.
