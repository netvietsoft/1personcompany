---
name: critic-qa-gate
description: Phản biện và kiểm định độc lập trên đúng artifact, build và tiêu chí đã duyệt; phân biệt kết quả thực với BLOCKED hoặc NOT_RUN và tạo rework có bằng chứng.
---

# Critic / QA Gate — kiểm định theo bằng chứng

Áp dụng cho review, QA, audit hoặc đầu ra cần kiểm định trước bàn giao. Đọc AGENTS.md, COMPANY_RULES.md, CONFIG/paths.json, task và acceptance profile hiện hành. Tài liệu lịch sử không thay thế tiêu chí đang được duyệt.

## Hợp đồng kiểm định

- Ghi task/attempt, tác giả, reviewer/run, scope, phiên bản tiêu chí, input hash, source commit hoặc snapshot hash, build hash và môi trường.
- Tác giả có thể tự kiểm tra nhưng không tự cấp verdict độc lập cho artifact mình tạo. Reviewer không chỉnh output của Worker để biến FAIL thành PASS.
- Không nới assert, thay fixture hoặc đổi trọng số sau khi nhìn kết quả để đạt điểm. Hard gate FAIL chặn nghiệm thu dù điểm tổng cao.
- Source, model, .so, APK và test report phải gắn đúng phiên bản. Report của build cũ không xác minh build mới.

## Kiểm tra có bằng chứng

1. Output contract: file tồn tại, mở/đọc/chạy được trong phạm vi kiểm tra, version/hash đúng, đủ thành phần, provenance và quyền truy cập phù hợp.
2. Chức năng: kiểm tra đầu ra người dùng nhận, gồm file xuất thật. Kích thước ảnh, báo “Đã lưu”, exit 0 hoặc tổng unit test xanh không tự chứng minh chất lượng. Parity cần tham chiếu hợp lệ, settings và khác biệt giao thức.
3. Môi trường: tách unit/integration/E2E/device test và ghi ca thực chạy. Dùng thiết bị theo lượt/reservation được giao, trạng thái resource hiện hành; không dùng IP/mã ghép lịch sử, chiếm thiết bị hoặc xóa log/data ngoài scope.
4. Thương hiệu và quyền: NextAI là brand sản phẩm; giữ license, notice và attribution bắt buộc. Đánh giá endpoint/SDK theo quyền và thiết kế, không coi mọi tên vendor hợp lệ là lỗi. Dev/QA dùng entitlement quảng cáo test phù hợp; live theo policy.
5. Media: kiểm tra quyền nguồn, license/provenance, chất lượng biên tập và hợp đồng đầu ra. Đổi crop, tốc độ, metadata hoặc hash không chứng minh quyền sử dụng.
6. Hiệu lực của gate: khi cần dùng negative control như no-op, thiếu output, mask sai, report khác build hoặc tool lỗi. Mock không được gọi là acceptance thiết bị/CLI thật.

## Trạng thái, rework và báo cáo

- Mỗi ca ghi PASS, FAIL, BLOCKED hoặc NOT_RUN, cùng expected/actual/evidence. NOT_APPLICABLE cần lý do phù hợp scope đã duyệt.
- Thiếu tham chiếu là NOT_EVALUATED; tham chiếu sai là INVALID_REFERENCE. Không đổi thành parity PASS.
- FAIL phải có severity, reproduction, hash/build, phạm vi sửa và kiểm tra lại. Trỏ tới phiếu hiện có; không ghi đè phiếu hoặc báo cáo run khác.
- Dùng path registry và output review/project đã chỉ định. Legacy reviews, rework và context là dữ liệu bảo tồn, không phải file chung để mỗi run ghi đè.
- Bài học mới là candidate tới khi kiểm chứng; lỗi quan trọng cần regression và phạm vi áp dụng. Chỉ đóng lỗi sau tái kiểm định đúng output sửa.

Kiểm tra cấu hình chỉ đọc từ workspace root:

    python -B SYSTEM/WORKSPACE_CONFIG/workspace_status.py --json

Lệnh này không chạy QA. Không gọi generator PASS legacy, tự gửi thông báo ngoài quyền hoặc suy đoán flag ao từ hướng dẫn cũ.
