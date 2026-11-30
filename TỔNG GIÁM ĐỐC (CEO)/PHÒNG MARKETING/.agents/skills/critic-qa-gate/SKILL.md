---
name: critic-qa-gate
description: Cổng phản biện PHAN-BIEN & Thanh tra quy trình Toby — kiểm tra rò rỉ brand cũ, kiểm tra AdMob Test Keys, kiểm tra sức khỏe công cụ và chặn báo cáo xong giả tạo.
---

# Skill: Cổng Phản Biện QA & Thanh Tra Quy Trình (`PHAN-BIEN` Gate)

Kích hoạt trước khi kết thúc bất kỳ task code/content nào, hoặc khi được gọi qua `ao review` / `NHIEM-VU-LAM-LAI/`.

## Danh sách Kiểm Tra Bắt Buộc (Zero-Tolerance Gate)

1. **Kiểm tra Tuân thủ Brand `NextAI` (Với App/Game/Web):**
   - Dùng tìm kiếm (`rg` / `Select-String`) quét toàn bộ thư mục sản phẩm mới: KHÔNG được còn tên thương hiệu gốc, domain API bên thứ ba chưa thay thế, hay comment quảng cáo của vendor cũ.
   - Đảm bảo namespace/domain dùng đúng hệ `nextai` / `com.nextai.solution` / `nextai.global` / `nextai.technology`.
2. **Kiểm tra An toàn Key Quảng Cáo (`ERR-004`):**
   - Tìm mọi chuỗi khớp regex `ca-app-pub-\d{16}[~/]\d{10}` trong code Android/Web.
   - Ở môi trường phát triển/kiểm thử, **100% key phải là Google Test IDs (`ca-app-pub-3940256099942544/...`)**. Nếu phát hiện Live Key khi chưa có bản duyệt trong `KE-HOACH-CEO/ESCALATION_CHO_SEP_DUYET.json`, đánh **FAIL** lập tức.
3. **Kiểm tra Trung thực Test & Sức khỏe Công cụ (`ERR-003`):**
   - Tuyệt đối KHÔNG sửa test hoặc nới lỏng điều kiện assert để làm xanh báo cáo.
   - Đối chiếu `check_mcp_and_system_tools()` trong `SOURCE/scripts/nextai_automation_tools.py`: nếu thiết bị test (`192.168.1.2:35977` Samsung A50) đang offline, báo cáo rõ `STANDBY_WAIT_WIFI_PAIR`, cấm ghi "Đã test trên máy thật".
   - Kiểm tra xem code có viết cứng `E:\1COMPANY\VAN-HANH` làm gãy Git Worktree hay không.
4. **Kiểm tra Chống Trùng Lặp Bản Quyền (Với Video Pipeline):**
   - Xác minh đầu ra video đã chạy qua FFmpeg transform (crop/EQ/speed/xóa metadata) và đã sinh đủ gói bài cho cả 4 kênh (FB Reels, YT Shorts, Threads, X) kèm CTA kéo Traffic.
5. **Hành động sau kiểm tra:**
   - **Nếu FAIL:** Ghi báo cáo lỗi chi tiết vào `PHAN-BIEN/BAO_CAO_PHAN_BIEN_VA_KIEM_THU.json`, tạo phiếu làm lại trong `NHIEM-VU-LAM-LAI/`, và cập nhật nguyên nhân tái diễn (nếu là lỗi mới) vào `CONTEXT-WIKI/PROJECT_ERROR.md`. Gửi thông báo yêu cầu Worker sửa lại qua `ao send` hoặc `ao report --stuck`.
   - **Nếu PASS:** Ghi nhận kết quả xác minh vào `PHAN-BIEN/BAO_CAO_PHAN_BIEN_VA_KIEM_THU.json`. Nếu rút ra mẹo kỹ thuật hữu ích, ghi vào `CONTEXT-WIKI/ACQUIREMENTS.md`. Cho phép chuyển tiếp tới `ao report --done`.
