# CLAUDE.md — Quy chuẩn thực thi Tập đoàn NextAI

Đọc [AGENTS.md](AGENTS.md) trước khi thực hiện bất kỳ nhiệm vụ nào.
- Xác định đúng phòng ban bạn đang phụ trách (`<PHONG>/AGENTS.md` và `<PHONG>/department.manifest.json`).
- Không sửa trực tiếp thư mục thuộc quyền sở hữu của phòng khác; dùng phiếu bàn giao trong `00-HE-THONG-THONG-TIN-CHUNG/05-LIEN-THONG-LIEN-PHONG/handoffs/`.
- Tuân thủ toàn bộ rào chắn lỗi tại `00-HE-THONG-THONG-TIN-CHUNG/02-CHUNG-CAT-LOI/CORPORATE_ERRORS.md` (`ERR-001` đến `ERR-008` và mọi lỗi mới chưng cất).
- Không hardcode đường dẫn máy tính; mọi script phải chạy được trên mọi thư mục đích khi nhân bản công ty mẫu.
