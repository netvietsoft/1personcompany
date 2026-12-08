# Chủ nhiệm triển khai runtime V4

Phân công ngày 08/12/2026. Nguồn chuẩn: [runtime.json](../../CONFIG/runtime.json). Các dịch vụ vẫn chưa được triển khai; bảng này không tạo task đang chạy hoặc cấp quyền mới.

| Dịch vụ | Chủ nhiệm triển khai | Kiểm định độc lập |
|---|---|---|
| kernel | AGENT_45 — Atlas | AGENT_49 — Verity |
| task_state_db | AGENT_45 — Atlas | AGENT_49 — Verity |
| lease_fencing | AGENT_45 — Atlas | AGENT_49 — Verity |
| watchdog | AGENT_46 — Sentinel | AGENT_49 — Verity |
| resource_broker | AGENT_47 — Harbor | AGENT_49 — Verity |
| output_publisher | AGENT_48 — Hermes | AGENT_49 — Verity |
| independent_audit_gateway | AGENT_21 — NodeTS_Backend_And_OLAP_Builder | AGENT_49 — Verity |
| multi_cli_failover | AGENT_46 — Sentinel | AGENT_49 — Verity |
| mission_control_api | AGENT_21 — NodeTS_Backend_And_OLAP_Builder | AGENT_49 — Verity |

## Thứ tự triển khai

1. Atlas chốt state machine, DB/migration và lease/fencing; AGENT_21 chốt API/schema cùng Atlas. Verity kiểm tra acceptance trước code.
2. Harbor triển khai reservation/quota/expiry trên hợp đồng lease; Sentinel xác minh CLI thật và triển khai watchdog/recovery có giới hạn.
3. AGENT_21 triển khai audit gateway/Mission Control; Verity kiểm định artifact binding và tách quyền. Hermes triển khai đóng gói artifact được duyệt và ACK.
4. Chạy một chuỗi thật với crash, restart, provider failover, kiểm định độc lập và bàn giao. Chỉ mở rộng số phiên sau khi chuỗi này đạt tiêu chí.

## Điều kiện giao việc

- Simon chốt mục tiêu/task; Ross điều phối kỹ thuật; Toby giám sát tiến độ bằng bằng chứng.
- AGENT_21 chịu trách nhiệm mã gateway; Verity chịu trách nhiệm đánh giá độc lập. Không dùng tên auditor để hợp thức hóa tự duyệt.
- Mỗi task cần owner, input/build/hash, acceptance/version, budget, quyền, next_action và next_check_at nếu chờ. Các mục trên là backlog, chưa có attempt/session/lease.
- Platform iOS/Flutter/React Native chỉ nhận việc khi có dự án/stack tương ứng; không đổi stack NextAI để sử dụng đủ profile.
- Đợt này chỉ hoàn thiện hồ sơ và trách nhiệm. Theo dõi trạng thái triển khai thực tế ở CONFIG/runtime.json và IMPLEMENTATION_PLAN.md.
