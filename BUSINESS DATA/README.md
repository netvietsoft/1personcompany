# KHO DỮ LIỆU DOANH NGHIỆP — `BUSINESS DATA/` (`NextAI Group OS`)

Thư mục **`BUSINESS DATA/`** là trục dữ liệu trung tâm kết nối toàn bộ Tập đoàn NextAI (10 Orchestrators + Web Portal Chủ tịch `/du-lieu-doanh-nghiep`) theo **Hợp đồng liên phòng `CT-09`**:

## 1. `BUSINESS DATA/IN/` — Dữ liệu Đầu vào Hiện có của Doanh nghiệp
- **Vai trò:** Nơi Chủ tịch đưa vào / import dữ liệu hiện có của doanh nghiệp đã vận hành từ trước (sổ sách, danh sách khách hàng, đơn hàng, sản phẩm, báo cáo cũ, CSV, Excel, Word, PDF, JSON, TXT...).
- **Quyền truy cập bắt buộc:**
  - **Chủ tịch:** Toàn quyền tải lên / import dữ liệu vào `IN/` (trực tiếp trong thư mục hoặc qua Web Portal `/du-lieu-doanh-nghiep`).
  - **Toàn bộ 10 Orchestrators & AI Agents:** **CHỈ ĐỌC (`READ-ONLY`)** để phân tích, làm sạch, đối soát và thực thi nhiệm vụ. **TUYỆT ĐỐI CẤM xóa hoặc ghi đè file gốc trong `IN/`**.

## 2. `BUSINESS DATA/OUT/` — Dữ liệu Đầu ra, Báo cáo Sức khỏe, Sản phẩm & Thành phẩm
- **Vai trò:** Nơi lưu trữ tập trung các dữ liệu đã được làm sạch/chắt lọc, báo cáo sức khỏe doanh nghiệp trọng yếu, báo cáo điều hành, sản phẩm và thành phẩm hoàn chỉnh bàn giao cho Chủ tịch và khách hàng/đối tác.
- **Quy chuẩn bắt buộc:**
  - Báo cáo/thành phẩm do AI Agent tạo ra trong `OUT/` tuân thủ luật đặt tên chuẩn cứng `<TenFileHoacBaoCao>_<TenAgent>_PHONG-<XXX>_<DD_MM_YYYY>.<ext>` (theo `Rule_for_Agents/03_FILE_NAMING_HARD_RULE.md`).
  - Tự động hiển thị trên Web Portal tại `/du-lieu-doanh-nghiep` và `/bao-cao-ket-qua-hoan-thanh` với đầy đủ: **Chưa đọc / Đã đọc**, **Xem dạng Docs**, **Tải Word (`.docx`) / Excel (`.xlsx`) / Docs (`.html`)**, **Gửi đi** và **Chia sẻ URL chuẩn SEO (`/bao-cao/<slug>`)**.
