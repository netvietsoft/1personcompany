# 03 — LUẬT CỨNG ĐẶT TÊN FILE & BÁO CÁO SINH RA (`03_FILE_NAMING_HARD_RULE.md`)

> **QUY ĐỊNH BẮT BUỘC TỪ CHỦ TỊCH TONY PHẠM:**
> Mọi file báo cáo, tài liệu, kế hoạch, biên bản, kết quả phân tích hoặc sản phẩm văn bản mới sinh ra bởi bất kỳ AI Agent nào đều **BẮT BUỘC** chứa đủ 4 thông tin nhận diện ngay trong tên file:
> 1. **Tên file hoặc Báo cáo**
> 2. **Tên Agent (kèm hoặc không kèm mã NV-AI)**
> 3. **Tên / Mã Phòng ban (`PHONG-XXX`)**
> 4. **Ngày_Tháng_Năm (`DD_MM_YYYY`)**

---

## 1. CÔNG THỨC ĐẶT TÊN CHUẨN CỨNG (CANONICAL FORMAT)

```text
<TenFileHoacBaoCao>_<TenAgent>_PHONG-<MaHoacTenPhong>_<DD_MM_YYYY>.<ext>
```

### Quy chuẩn ký tự an toàn 100% trên Windows · Linux · Git · Cloudflare
- Ngăn cách 4 khối bắt buộc bằng dấu gạch dưới **`_`**.
- Bên trong từng khối dùng chữ **không dấu tiếng Việt**, chỉ chứa `A-Z`, `a-z`, `0-9`, dấu gạch ngang `-` (không dùng khoảng trắng, không dùng dấu phẩy `,`, không dùng `\ / : * ? " < > |`).
- Khối phòng ban **BẮT BUỘC bắt đầu bằng `PHONG-`** (ví dụ: `PHONG-MKT`, `PHONG-CEO`, `PHONG-SPCN`, `PHONG-NS`, `PHONG-KD`, `PHONG-TCKT`, `PHONG-VHHT`, `PHONG-DTDA`, `PHONG-BGS`, `PHONG-VPCT` — hoặc viết đầy đủ như `PHONG-MARKETING`, `PHONG-NHAN-SU`).
- Khối ngày tháng **BẮT BUỘC đúng định dạng `DD_MM_YYYY`** (2 chữ số ngày, 2 chữ số tháng, 4 chữ số năm — ví dụ: `30_11_2026`).

### Biểu thức kiểm định tự động (Regex cứng)
```regex
^[A-Za-z0-9-]+_[A-Za-z0-9-]+_PHONG-[A-Za-z0-9-]+_(0[1-9]|[12][0-9]|3[01])_(0[1-9]|1[0-2])_[0-9]{4}\.[A-Za-z0-9]+$
```

---

## 2. VÍ DỤ CHUẨN CHO 10 PHÒNG BAN

| Phòng ban | Mã | Ví dụ tên file ĐÚNG chuẩn |
|---|---|---|
| Văn phòng Chủ tịch | `VPCT` | `TongHopTrinhKy_MinhThu_PHONG-VPCT_30_11_2026.md` |
| Ban Giám sát & Kiểm soát nội bộ | `BGS` | `BaoCaoKiemToanDocLap_MinhQuan_PHONG-BGS_30_11_2026.md` |
| Tổng Giám Đốc (CEO) | `CEO` | `KeHoachPhanCongTuan_QuangHuy_PHONG-CEO_30_11_2026.md` |
| Phòng Marketing | `MKT` | `BaoCaoHieuSuat4Kenh_NV-AI-013-ThanhTung_PHONG-MKT_30_11_2026.md` |
| Phòng Kinh doanh | `KD` | `DeXuatHopDongB2B_HoangNam_PHONG-KD_30_11_2026.md` |
| Phòng Tài chính - Kế toán | `TCKT` | `DoiSoatChiPhiToken_KhanhLinh_PHONG-TCKT_30_11_2026.json` |
| Phòng Nhân sự | `NS` | `BaoCaoBienDongNhanSu_NgocLan_PHONG-NS_30_11_2026.md` |
| Khối Sản phẩm & Công nghệ | `SPCN` | `KetQuaTestSamsungA50_ThaoNguyen_PHONG-SPCN_30_11_2026.md` |
| Khối Vận hành & Hỗ trợ | `VHHT` | `QuyTrinhBanGiaoKhachHang_DucAnh_PHONG-VHHT_30_11_2026.md` |
| Ban Đầu tư & Phát triển Dự án | `DTDA` | `ThamDinhROICongTyCon_BaoLong_PHONG-DTDA_30_11_2026.md` |

### Ví dụ SAI (Bị Ban Giám sát từ chối ngay lập tức)
- `bao_cao.md` (Thiếu tên Agent, thiếu Phòng, thiếu ngày)
- `BaoCao_Marketing_2026.md` (Thiếu tên Agent, sai format `DD_MM_YYYY`, thiếu `PHONG-`)
- `Báo cáo tuần, phòng marketing, 30/11/2026.md` (Có dấu cách, dấu phẩy, dấu `/` gây lỗi đường dẫn)

---

## 3. PHẠM VI ÁP DỤNG & NGOẠI LỆ DUY NHẤT
- **Áp dụng 100% cho mọi file mới sinh ra** trong các thư mục: `BAO-CAO/`, `SAN-PHAM/`, `PHAN-BIEN/`, `YEU-CAU/` (bản đề xuất mới), `NHIEM-VU/` (kết quả thực thi), `00-BAO-CAO-CHU-TICH/` (báo cáo chuyên đề mới).
- **Ngoại lệ duy nhất:** Các tệp cấu hình lõi của hệ điều hành (`AGENTS.md`, `department.manifest.json`, `kpi.json`, `directives.json`, `agent_tasks.json`, `department_report.json`, `company.config.json`, `schema.sql`, mã nguồn `.ts`/`.tsx`/`.py`) giữ nguyên tên định danh hệ thống.

## 4. CÁCH SINH & KIỂM TRA TÊN FILE TỰ ĐỘNG
Agent luôn gọi công cụ chuẩn trước khi lưu file mới:
```bash
python Rule_for_Agents/validators/agent_rule_enforcer.py build-name --title "BaoCaoKPI" --agent "NV-AI-013-ThanhTung" --dept MKT --ext md
```
Hoặc kiểm tra nhanh ngay trên **Web Portal Chủ tịch ➔ Tri thức & Nhân bản ➔ Luật cứng (Rule_for_Agents)**.
