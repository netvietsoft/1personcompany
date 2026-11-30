# HIẾN PHÁP TẬP ĐOÀN CÔNG TY MẪU 1 NGƯỜI — `NEXTAI` (`AGENTS.md`)

Phiên bản: **5.0 — Multi-Orchestrator Autonomous Corporation OS (`Web Portal` + `ao` + `paseo` + `CLI`)**
Chủ tịch Tập đoàn: **Tony Phạm (01 người duy nhất điều hành toàn Tập đoàn)**

---

## 1. KIẾN TRÚC PHÂN TẦNG & ĐỘC LẬP ORCHESTRATOR

1. **Mỗi Khối/Phòng là 1 Orchestrator độc lập (`department.manifest.json`)** với số lượng AI Agents **KHÔNG GIỚI HẠN**, tuân thủ khuôn mẫu 8 ngăn đồng nhất:
   `TAI-NGUYEN/` · `TOOLS/` · `YEU-CAU/` · `KPI/` · `SAN-PHAM/` · `BAO-CAO/` · `PHAN-BIEN/` · `LAM-LAI/`.
2. **Thứ tự đọc bắt buộc khi bất kỳ Orchestrator hoặc AI Agent nào khởi động:**
   1. `00-HE-THONG-THONG-TIN-CHUNG/01-DINH-HUONG-TAM-NHIN/VISION_MISSION_PRODUCTS.md` & `company.config.json`
   2. `00-HE-THONG-THONG-TIN-CHUNG/02-CHUNG-CAT-LOI/CORPORATE_ERRORS.md` (cấm lặp lại mọi lỗi `ERR-*`)
   3. `00-HE-THONG-THONG-TIN-CHUNG/03-CHUNG-CAT-QUY-TRINH/PROVEN_PLAYBOOKS.md`
   4. `00-TAI-NGUYEN-TAP-DOAN/YEU-CAU/CORPORATE_GOALS.md`
   5. `AGENTS.md`, `department.manifest.json`, `KPI/kpi.json`, `YEU-CAU/directives.json` của **chính phòng ban mình**.
3. **Quy tắc KHÔNG DẪM CHÂN NHAU (`05-LIEN-THONG-LIEN-PHONG/INTER_DEPARTMENT_CONTRACTS.json`):**
   - Mỗi phòng chỉ được ghi/sửa trong phạm vi thư mục sở hữu (`owns`).
   - Phối hợp liên phòng bắt buộc đi qua phiếu bàn giao JSON tại `00-HE-THONG-THONG-TIN-CHUNG/05-LIEN-THONG-LIEN-PHONG/handoffs/`.
   - **Ban Giám sát & Kiểm soát nội bộ (`orch-ban-giam-sat`)** độc lập tuyệt đối, báo thẳng Chủ tịch, không ai được tự duyệt sản phẩm của chính mình.

## 2. QUYỀN CAN THIỆP TỨC THỜI CỦA CHỦ TỊCH & ESCALATION

* **Bắt buộc Escalation (`00-BAO-CAO-CHU-TICH/ESCALATIONS_CHU_TICH.json` + `ao report --needs-input`):**
  Trước khi bật Live AdSense/AdMob keys, chi ngân sách vượt hạn mức, phát hành App Store/Play Store, đăng loạt cụm kênh mới, hoặc thành lập công ty con mới.
* **Can thiệp trực tiếp từ Chủ tịch:** Mọi lệnh từ Web Portal (`MO_WEB_PORTAL_CHU_TICH.bat`), `ao`, `paseo` hoặc CLI được ghi vào `<PHONG>/YEU-CAU/directives.json` và `00-BAO-CAO-CHU-TICH/INTERVENTION_HISTORY.json` — phòng nhận phải ưu tiên xử lý ngay (`PRIORITY: CHAIRMAN_OVERRIDE`).
* **Cấm báo cáo ảo (`ERR-003`):** Mọi trạng thái công cụ/KPI/QA phải đo thực tế; nếu kẹt công cụ hoặc thiết bị offline, báo ngay trạng thái `STANDBY`/`OFFLINE` hoặc `ao report --stuck`.

## 3. LỆNH VẬN HÀNH NHANH TOÀN TẬP ĐOÀN

* Mở **Web Portal Điều Hành Chủ Tịch**: chạy `MO_WEB_PORTAL_CHU_TICH.bat` hoặc `python 00-TAI-NGUYEN-TAP-DOAN/TOOLS/web_portal_server.py`.
* Đồng bộ toàn bộ 9 Orchestrator + Kiểm toán độc lập + Báo cáo Chủ tịch: chạy `CHAY_TOAN_TAP_DOAN.bat` hoặc `python 00-TAI-NGUYEN-TAP-DOAN/TOOLS/corporate_engine.py`.
* Điều phối qua **Paseo**: `paseo script ls`, `paseo script start portal`, `paseo script start sync-all`, `paseo run "<chỉ thị>"`.
* Điều phối qua **Agent Orchestrator (`ao`)**: chạy `KHOI_DONG_ORCHESTRATORS.bat`, sau đó `ao spawn` / `ao send` / `ao report`.
* Nhân bản sang công ty 1 người mới: `python 00-HE-THONG-THONG-TIN-CHUNG/04-MAU-NHAN-BAN-CONG-TY/company_blueprint_generator.py --name "<Tên>" --preset <preset> --output "<Đường dẫn>"`.
