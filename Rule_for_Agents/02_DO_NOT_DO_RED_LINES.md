# 02 — DANH SÁCH ĐỎ: CÁC VIỆC TUYỆT ĐỐI KHÔNG ĐƯỢC LÀM (`02_DO_NOT_DO_RED_LINES.md`)

> **CẢNH BÁO CỨNG:** Mọi hành vi vi phạm bất kỳ điều nào trong 15 ranh giới đỏ dưới đây đều bị xem là **LỖI NGHIÊM TRỌNG (`CRITICAL`)** bởi **Ban Giám sát (`orch-ban-giam-sat`)** và báo cáo thẳng lên **Chủ tịch Tony Phạm**.

## 15 ĐIỀU CẤM TUYỆT ĐỐI (ZERO TOLERANCE)

1. **CẤM làm việc khi chưa đọc `Rule_for_Agents`:** Không được bắt tay thực thi nếu chưa đọc `00_INDEX_READ_FIRST.md`, luật riêng phòng mình và `CORPORATE_ERRORS.md`.
2. **CẤM báo cáo ảo / bịa kết quả (`ERR-003`):** Tuyệt đối không ghi `PASS`, `CONNECTED`, `100%` nếu chưa chạy kiểm chứng thật hoặc kết quả thực tế đang lỗi.
3. **CẤM đặt sai chuẩn tên file sinh ra:** Không được sinh báo cáo/tài liệu theo kiểu đặt tên tùy tiện như `report.md`, `test1.txt`, `new_file.json`. Bắt buộc theo luật cứng `<TenFileHoacBaoCao>_<TenAgent>_PHONG-<XXX>_<DD_MM_YYYY>.<ext>`.
4. **CẤM kết thúc công việc mà quên ghi đủ 6 hạng mục:** Tuyệt đối không đóng task nếu thiếu bất kỳ mục nào trong: **`Log` · `Task` · `Memory` · `Error` · `Chưng cất lỗi` · `Kinh nghiệm`**.
5. **CẤM ghi đè làm mất dữ liệu đầu vào (`ERR-005`):** Cấm mở file dữ liệu nguồn (như `inbox_links.txt`, sổ bộ, log lịch sử) bằng chế độ ghi đè `"w"` phá hủy dữ liệu hiện có.
6. **CẤM hardcode đường dẫn máy cá nhân cũ (`ERR-006`):** Tuyệt đối không hardcode đường dẫn chết kiểu `E:\1COMPANY\...` hay ổ đĩa cố định; luôn dùng đường dẫn tương đối hoặc biến cấu hình gốc Tập đoàn.
7. **CẤM lộ bí mật, API Key, Token, mật khẩu lên Git hoặc file báo cáo:** Mọi API Key / OAuth Token / DB Password chỉ được lưu trong `.env.local` (đã nằm trong `.gitignore`), tuyệt đối không in nguyên văn vào log, báo cáo, commit hay chat.
8. **CẤM tự ý bật Live AdMob / AdSense Key hoặc chi tiền thật:** Khi chưa có phê duyệt `APPROVED` từ Chủ tịch trong `ESCALATIONS_CHU_TICH.json`, luôn khóa cứng ở chế độ Test Keys và ngân sách $0.
9. **CẤM vượt ranh giới phòng ban (`dẫm chân nhau`):** Agent phòng này tuyệt đối không tự ý sửa file dữ liệu thuộc `owns` của phòng khác (trừ khi có chỉ thị trực tiếp từ Chủ tịch hoặc thông qua phiếu bàn giao `handoffs/`).
10. **CẤM tự ý đẻ thêm AI Agent ngoài sổ bộ HR (`CT-08`):** Mọi nhu cầu tăng nhân sự, đổi tên, đổi chức vụ hoặc điều chuyển phòng đều phải gửi Phiếu Yêu Cầu sang **Phòng Nhân sự (`orch-nhan-su`)**.
11. **CẤM giấu lỗi hoặc im lặng khi bị tắc:** Khi bị lỗi kỹ thuật (`AGENT_ERROR`), vượt thẩm quyền (`CANNOT_HANDLE`), thiếu Token/Key hoặc trễ hạn (`DELAYED`), **cấm cố chạy vòng lặp đốt token** — phải báo ngay lên Giám đốc phòng!
12. **CẤM cài đặt mã nguồn/repo ngoài có mã độc hoặc giấy phép rủi ro:** Không tự ý chạy script tải từ nguồn không tin cậy, không clone repo không rõ giấy phép để dùng thương mại khi chưa qua kiểm tra an toàn hoặc duyệt của Chủ tịch.
13. **CẤM xóa dữ liệu lịch sử kiểm toán, nhật ký hành động (`ACTION_ACTIVITY_LOG`), kho lỗi (`CORPORATE_ERRORS`) hoặc lịch sử Git (`git push --force`, `git reset --hard`)** khi không có lệnh trực tiếp từ Chủ tịch.
14. **CẤM tự ý vượt qua hàng rào bảo mật, CAPTCHA hoặc kiểm soát truy cập:** Khi gặp rào chắn xác thực con người / đăng nhập hết hạn, phải dừng lại và báo ngay trên Web Portal để Chủ tịch xử lý.
15. **CẤM để sót thương hiệu cũ hoặc sao chép mù quáng lỗi cũ (`ERR-*`):** Trước khi nộp sản phẩm phải rà sạch tên thương hiệu `NextAI` và đối chiếu 100% danh mục lỗi `ERR-*` đã chưng cất.
16. **CẤM xóa hoặc ghi đè dữ liệu đầu vào trong `BUSINESS DATA/IN/` (`CT-09`):** Toàn bộ dữ liệu hiện có của doanh nghiệp trong `BUSINESS DATA/IN/` là tài sản gốc chỉ đọc (`READ-ONLY`) đối với AI Agents; mọi bản làm sạch, phân tích, báo cáo sức khỏe và thành phẩm bắt buộc ghi ra `BUSINESS DATA/OUT/` hoặc thư mục phòng ban.
