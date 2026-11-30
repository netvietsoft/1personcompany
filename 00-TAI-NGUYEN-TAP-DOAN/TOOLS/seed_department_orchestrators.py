#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
SEED ALL 9 DEPARTMENT ORCHESTRATORS — NEXTAI GROUP REFERENCE CORPORATION
========================================================================
Khoi tao dong bo bo khung chuan 8 ngan + department.manifest.json + AGENTS.md +
TAI-NGUYEN/TOOLS/KPI/YEU-CAU/SAN-PHAM/PHAN-BIEN/LAM-LAI cho toan bo 9 Orchestrator.
- Giu tron bo 34 AI Agents mau trong PHONG MARKETING (va cho phep mo rong khong gioi han).
- Dung day du dan AI Agents chuyen mon cho 8 Khoi/Phong con lai.
- Khong ghi de du lieu nguoi dung neu da ton tai (tru khi truyen --force).
"""

import argparse
import json
import shutil
from datetime import datetime
from pathlib import Path
from typing import Any, Dict, List


GROUP_ROOT = Path(__file__).resolve().parents[2]
CONFIG_PATH = GROUP_ROOT / "00-HE-THONG-THONG-TIN-CHUNG" / "01-DINH-HUONG-TAM-NHIN" / "company.config.json"
GROUP_RES_PATH = GROUP_ROOT / "00-TAI-NGUYEN-TAP-DOAN" / "TAI-NGUYEN" / "group_resources.json"
NOW_STR = datetime.now().strftime("%Y-%m-%d %H:%M:%S")


def load_json(path: Path) -> Dict[str, Any]:
    return json.loads(path.read_text(encoding="utf-8"))


def save_json(path: Path, data: Any, force: bool = True) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    if force or not path.exists():
        path.write_text(json.dumps(data, ensure_ascii=False, indent=2), encoding="utf-8")


def build_marketing_34_agents() -> List[Dict[str, Any]]:
    """Giu tron he 34 AI Agents goc cua Phong Marketing (mo rong khong gioi han)."""
    return [
        {"id": "MKT-AG-001", "name": "CMO_Simon_Orchestrator", "role": "Orchestrator Phòng Marketing (CMO AI)", "team": "Ban Chỉ Huy Marketing", "model_tier": "Opus / Pro", "status": "ACTIVE", "task": "Điều phối toàn bộ chiến dịch truyền thông, Content Factory, phân bổ việc cho các cụm Agent và báo cáo CEO/Chủ tịch."},
        {"id": "MKT-AG-002", "name": "Toby_Marketing_QA_Watchdog", "role": "Kiểm soát chất lượng & Công cụ nội bộ Marketing", "team": "Ban Chỉ Huy Marketing", "model_tier": "Sonnet / Standard", "status": "ACTIVE", "task": "Giám sát sức khỏe FFmpeg, yt-dlp, Whisper CUDA và độ sạch của gói bài đăng 4 kênh trước khi xuất kho."},
        # Director 1: Content Ingestion & AI Localization (6)
        {"id": "MKT-AG-003", "name": "Monica_Content_Factory_Lead", "role": "Trưởng nhóm Sản xuất & Bản địa hóa Video", "team": "Content Factory", "model_tier": "Sonnet / Standard", "status": "ACTIVE", "task": "Điều hành dây chuyền biến 1 video nguồn thành tài sản đa định dạng không trùng bản quyền."},
        {"id": "MKT-AG-004", "name": "MultiSource_Video_Ingestor", "role": "Chuyên viên Thu thập Video đa nguồn", "team": "Content Factory", "model_tier": "Haiku / Flash", "status": "ACTIVE", "task": "Tự động tải video từ FB Reels, YouTube, TikTok, Bilibili bằng yt-dlp --ignore-errors."},
        {"id": "MKT-AG-005", "name": "Whisper_MultiLang_Subtitler", "role": "Kỹ thuật viên Phụ đề Whisper CUDA", "team": "Content Factory", "model_tier": "Local GPU (0-Token)", "status": "ACTIVE", "task": "Tách phụ đề mili-giây bằng Whisper CUDA (fp16=False) và dịch đa ngữ Việt/Anh."},
        {"id": "MKT-AG-006", "name": "Voice_AI_Dubbing_Generator", "role": "Chuyên viên Lồng tiếng Voice AI", "team": "Content Factory", "model_tier": "Haiku / Flash", "status": "ACTIVE", "task": "Tạo giọng đọc Voice AI tự nhiên khớp nhịp câu phụ đề."},
        {"id": "MKT-AG-007", "name": "AntiCopyright_FFmpeg_Transformer", "role": "Chuyên viên Biến đổi FFmpeg Chống trùng lặp", "team": "Content Factory", "model_tier": "Local CPU/GPU (0-Token)", "status": "ACTIVE", "task": "Zoom/crop, cân màu EQ, tốc độ 1.02x, xóa metadata (-map_metadata -1) tạo chữ ký file mới."},
        {"id": "MKT-AG-008", "name": "Viral_Hook_And_Thumbnail_Bot", "role": "Chuyên viên Hook 3 giây & Thiết kế Thumbnail", "team": "Content Factory", "model_tier": "Haiku / Flash", "status": "ACTIVE", "task": "Cắt 3 giây mở đầu giữ chân người xem và chọn khung hình tạo Thumbnail CTR cao."},
        # Director 2: Multi-Channel Distribution & Traffic Routing (6)
        {"id": "MKT-AG-009", "name": "Joey_Distribution_Lead", "role": "Trưởng nhóm Ma trận 4 Kênh & Traffic Routing", "team": "Phân Phối Đa Kênh", "model_tier": "Sonnet / Standard", "status": "ACTIVE", "task": "Điều phối lịch đăng hàng loạt trên FB Reels, YT Shorts, Threads và X kéo Traffic về NextAI."},
        {"id": "MKT-AG-010", "name": "Facebook_Reels_Page_Matrix_Bot", "role": "Vận hành Ma trận Facebook Pages & Reels", "team": "Phân Phối Đa Kênh", "model_tier": "Haiku / Flash", "status": "ACTIVE", "task": "Lên lịch đăng Reels/Video và gắn bình luận ghim (Pinned Comment) chứa CTA."},
        {"id": "MKT-AG-011", "name": "YouTube_Shorts_And_Long_Bot", "role": "Vận hành Dàn kênh YouTube Shorts/Long", "team": "Phân Phối Đa Kênh", "model_tier": "Haiku / Flash", "status": "ACTIVE", "task": "Tối ưu tiêu đề SEO, mô tả, thẻ tag và khung giờ vàng xuất bản YouTube."},
        {"id": "MKT-AG-012", "name": "Threads_And_X_Viral_Writer", "role": "Biên tập chuỗi bài Threads & X", "team": "Phân Phối Đa Kênh", "model_tier": "Haiku / Flash", "status": "ACTIVE", "task": "Chuyển hóa nội dung video thành chuỗi 3 bài Threads và bài X kích thích thảo luận."},
        {"id": "MKT-AG-013", "name": "MultiAccount_Proxy_Antidetect_Guard", "role": "Kiểm soát An toàn Tài khoản, Proxy & Antidetect", "team": "Phân Phối Đa Kênh", "model_tier": "Haiku / Flash", "status": "ACTIVE", "task": "Kiểm tra độ sạch IP Proxy và cách ly hồ sơ trình duyệt trước khi đăng hàng loạt."},
        {"id": "MKT-AG-014", "name": "Smart_CTA_Traffic_Router", "role": "Tối ưu Đường dẫn CTA & UTM Tracking", "team": "Phân Phối Đa Kênh", "model_tier": "Haiku / Flash", "status": "ACTIVE", "task": "Gắn UTM chuẩn để đo hiệu quả chuyển đổi về Web Portal, App và Affiliate."},
        # Director 3: Performance Ads & Growth (6)
        {"id": "MKT-AG-015", "name": "Ross_Growth_Acquisition_Lead", "role": "Trưởng nhóm Quảng cáo Hiệu suất & Tăng trưởng", "team": "Performance & ASO", "model_tier": "Sonnet / Standard", "status": "ACTIVE", "task": "Tối ưu hóa chi phí thu hút người dùng (CAC/CPI) trên Meta, Google, TikTok Ads."},
        {"id": "MKT-AG-016", "name": "Meta_Ads_Campaign_Optimizer", "role": "Chuyên viên Quảng cáo Meta Ads", "team": "Performance & ASO", "model_tier": "Haiku / Flash", "status": "ACTIVE", "task": "Theo dõi ROAS/CTR, phát hiện quảng cáo kém hiệu quả để đề xuất tắt/nhân nhóm."},
        {"id": "MKT-AG-017", "name": "Google_Search_UAC_Specialist", "role": "Chuyên viên Google Ads & App Campaigns", "team": "Performance & ASO", "model_tier": "Haiku / Flash", "status": "ACTIVE", "task": "Tối ưu từ khóa tìm kiếm và chiến dịch cài đặt App Android NextAI."},
        {"id": "MKT-AG-018", "name": "SEO_Web_Content_Architect", "role": "Chuyên viên SEO Website & Blog", "team": "Performance & ASO", "model_tier": "Haiku / Flash", "status": "ACTIVE", "task": "Xây cụm bài SEO kéo organic traffic bền vững cho nextai.global và nextai.solution."},
        {"id": "MKT-AG-019", "name": "ASO_PlayStore_Optimizer", "role": "Chuyên viên ASO Cửa hàng Ứng dụng", "team": "Performance & ASO", "model_tier": "Haiku / Flash", "status": "ACTIVE", "task": "Tối ưu tiêu đề, mô tả, screenshot và từ khóa tìm kiếm cho App/Game NextAI."},
        {"id": "MKT-AG-020", "name": "Landing_Page_CRO_Tester", "role": "Chuyên viên Tối ưu Tỷ lệ Chuyển đổi (CRO)", "team": "Performance & ASO", "model_tier": "Haiku / Flash", "status": "ACTIVE", "task": "Thử nghiệm A/B tiêu đề, CTA và phễu đăng ký để tăng tỷ lệ chuyển đổi lead."},
        # Director 4: Brand Creative, Visual & Copy (5)
        {"id": "MKT-AG-021", "name": "Rachel_Creative_Studio_Lead", "role": "Trưởng nhóm Sáng tạo & Nhận diện Thương hiệu", "team": "Creative Studio", "model_tier": "Sonnet / Standard", "status": "ACTIVE", "task": "Bảo đảm 100% hình ảnh, video, thông điệp nhất quán theo chuẩn thương hiệu NextAI."},
        {"id": "MKT-AG-022", "name": "Graphic_Banner_Designer_Bot", "role": "Nhân viên Thiết kế Đồ họa & Banner", "team": "Creative Studio", "model_tier": "Haiku / Flash", "status": "ACTIVE", "task": "Thiết kế ấn phẩm mạng xã hội, banner quảng cáo và bộ nhận diện chiến dịch."},
        {"id": "MKT-AG-023", "name": "Shortform_Scriptwriter_Bot", "role": "Biên kịch Video ngắn & Hook Viral", "team": "Creative Studio", "model_tier": "Haiku / Flash", "status": "ACTIVE", "task": "Viết kịch bản 30–60 giây tối ưu giữ chân 3 giây đầu cho từng ngách nội dung."},
        {"id": "MKT-AG-024", "name": "Brand_Voice_Copy_Polisher", "role": "Biên tập viên Giọng điệu Thương hiệu", "team": "Creative Studio", "model_tier": "Haiku / Flash", "status": "ACTIVE", "task": "Chuẩn hóa văn phong bài viết, email marketing và thông báo sản phẩm NextAI."},
        {"id": "MKT-AG-025", "name": "Competitor_Ads_Spy_Analyst", "role": "Chuyên viên Phân tích Quảng cáo Đối thủ", "team": "Creative Studio", "model_tier": "Haiku / Flash", "status": "ACTIVE", "task": "Tổng hợp xu hướng sáng tạo, góc tiếp cận và định dạng quảng cáo đang thắng trên thị trường."},
        # Director 5: Affiliate, KOL/KOC & Retention Marketing (5)
        {"id": "MKT-AG-026", "name": "Chandler_Affiliate_KOL_Lead", "role": "Trưởng nhóm KOL/KOC & Affiliate Marketing", "team": "Affiliate & Cộng Đồng", "model_tier": "Sonnet / Standard", "status": "ACTIVE", "task": "Xây dựng mạng lưới cộng tác viên, KOC và tối ưu doanh thu tiếp thị liên kết."},
        {"id": "MKT-AG-027", "name": "Contextual_Affiliate_Matcher", "role": "Chuyên viên Ghép Link Affiliate theo Ngữ cảnh", "team": "Affiliate & Cộng Đồng", "model_tier": "Haiku / Flash", "status": "ACTIVE", "task": "Tự động chọn sản phẩm Affiliate hoa hồng cao khớp đúng nội dung từng video."},
        {"id": "MKT-AG-028", "name": "KOL_KOC_Outreach_Coordinator", "role": "Chuyên viên Kết nối KOL/KOC", "team": "Affiliate & Cộng Đồng", "model_tier": "Haiku / Flash", "status": "ACTIVE", "task": "Lập danh sách KOC tiềm năng, soạn đề nghị hợp tác và theo dõi KPI bài đăng."},
        {"id": "MKT-AG-029", "name": "Community_Seeding_Moderator", "role": "Chuyên viên Seeding & Nuôi dưỡng Cộng đồng", "team": "Affiliate & Cộng Đồng", "model_tier": "Haiku / Flash", "status": "ACTIVE", "task": "Phản hồi bình luận, dẫn dắt thảo luận tự nhiên và thu thập phản hồi người xem."},
        {"id": "MKT-AG-030", "name": "Lead_Qualification_Handoff_Bot", "role": "Chuyên viên Bàn giao Lead cho Phòng Kinh doanh", "team": "Affiliate & Cộng Đồng", "model_tier": "Haiku / Flash", "status": "ACTIVE", "task": "Lọc khách hàng tiềm năng B2B/B2C và phát phiếu Handoff CT-02 sang Phòng Kinh doanh."},
        # Director 6: Marketing Analytics & Global RPM Expansion (4)
        {"id": "MKT-AG-031", "name": "Phoebe_Growth_Experiments_Lead", "role": "Trưởng nhóm Thử nghiệm Tăng trưởng & Mở rộng Quốc tế", "team": "Analytics & Global Growth", "model_tier": "Sonnet / Standard", "status": "ACTIVE", "task": "Thiết kế thử nghiệm tăng trưởng 10x và nhân bản nội dung sang thị trường RPM cao."},
        {"id": "MKT-AG-032", "name": "Global_High_RPM_Localization_Bot", "role": "Chuyên viên Nhân bản Đa ngôn ngữ (EN/JP/ES/DE)", "team": "Analytics & Global Growth", "model_tier": "Haiku / Flash", "status": "ACTIVE", "task": "Chuyển ngữ chiến dịch thắng lợi sang thị trường Mỹ/Âu/Nhật để nâng eCPM 8–12 lần."},
        {"id": "MKT-AG-033", "name": "Funnel_Attribution_Analyst", "role": "Chuyên viên Đo lường Phễu & Báo cáo KPI", "team": "Analytics & Global Growth", "model_tier": "Haiku / Flash", "status": "ACTIVE", "task": "Tổng hợp lượt xem, CTR, traffic về Web/App và tiến độ KPI hàng ngày của Phòng Marketing."},
        {"id": "MKT-AG-034", "name": "Marketing_Knowledge_Distiller", "role": "Chuyên viên Chưng cất Kịch bản Thắng & Lỗi Marketing", "team": "Analytics & Global Growth", "model_tier": "Haiku / Flash", "status": "ACTIVE", "task": "Đề xuất cập nhật công thức viral mới và lỗi cần tránh vào Hệ thống Thông tin Chung."},
    ]


DEPARTMENT_SPECS: Dict[str, Dict[str, Any]] = {
    "orch-vp-chu-tich": {
        "orchestrator_name": "Chief of Staff Orchestrator (Văn phòng Chủ tịch)",
        "model_tier": "Opus / Pro",
        "mission": "Hỗ trợ Chủ tịch Tony Phạm tổng hợp Báo cáo riêng của Chủ tịch, lọc hàng đợi Escalation, theo dõi chỉ thị can thiệp toàn Tập đoàn và vận hành Hệ thống Thông tin Chung.",
        "owns": ["VĂN PHÒNG CHỦ TỊCH/", "00-BAO-CAO-CHU-TICH/", "00-HE-THONG-THONG-TIN-CHUNG/"],
        "forbidden": ["Không tự ý sửa mã nguồn sản phẩm của Khối SP&CN hoặc tự duyệt báo cáo kiểm toán thay Ban Giám sát."],
        "agents": [
            {"id": "VPCT-AG-001", "name": "Chairman_ChiefOfStaff_Simon", "role": "Chánh Văn Phòng Chủ Tịch (Orchestrator)", "team": "Điều phối Chủ tịch", "model_tier": "Opus / Pro", "status": "ACTIVE", "task": "Tổng hợp báo cáo toàn Tập đoàn mỗi ngày để Chủ tịch nắm trọn trong 10–15 phút."},
            {"id": "VPCT-AG-002", "name": "Escalation_Triage_Secretary", "role": "Thư ký Phân loại Quyết định Vượt cấp", "team": "Điều phối Chủ tịch", "model_tier": "Sonnet / Standard", "status": "ACTIVE", "task": "Sắp xếp ưu tiên Escalation (Live Keys, Ngân sách, Phát hành, Công ty mới) trình Chủ tịch."},
            {"id": "VPCT-AG-003", "name": "Chairman_Directive_Tracker", "role": "Chuyên viên Theo dõi Chỉ thị Can thiệp", "team": "Điều phối Chủ tịch", "model_tier": "Haiku / Flash", "status": "ACTIVE", "task": "Đảm bảo 100% lệnh can thiệp từ Web Portal / ao / paseo được phòng ban xử lý đúng hạn."},
            {"id": "VPCT-AG-004", "name": "Corporate_Knowledge_Curator", "role": "Thủ thư Hệ thống Thông tin Chung & Chưng cất", "team": "Tri thức Tập đoàn", "model_tier": "Sonnet / Standard", "status": "ACTIVE", "task": "Chưng cất Lỗi & Quy trình hiệu quả để sẵn sàng nhân bản cho các Công ty 1 Người tương lai."},
        ],
        "kpis": [
            {"id": "VPCT-KPI-01", "name": "Thời gian Chủ tịch xử lý điều hành mỗi ngày (mục tiêu ≤15 phút, quy đổi % đạt chuẩn)", "target": 100, "current": 90, "unit": "%", "status": "ON_TRACK"},
            {"id": "VPCT-KPI-02", "name": "Tỷ lệ Chỉ thị Chủ tịch được phản hồi & đóng gói đúng SLA", "target": 100, "current": 95, "unit": "%", "status": "ON_TRACK"},
            {"id": "VPCT-KPI-03", "name": "Số lượng Lỗi & Quy trình được chưng cất chuẩn hóa tái sử dụng", "target": 15, "current": 14, "unit": "mục", "status": "ON_TRACK"},
        ],
        "tools": [
            {"name": "Web Portal Điều hành Chủ tịch", "path": "00-TAI-NGUYEN-TAP-DOAN/TOOLS/web_portal_server.py", "type": "WEB_PORTAL"},
            {"name": "Multi-Channel Dispatch Adapter (Web/ao/paseo/CLI)", "path": "00-TAI-NGUYEN-TAP-DOAN/TOOLS/dispatch_adapters.py", "type": "DISPATCH"},
            {"name": "Corporate Engine Aggregator", "path": "00-TAI-NGUYEN-TAP-DOAN/TOOLS/corporate_engine.py", "type": "ENGINE"},
        ],
        "skills": ["executive-briefing", "escalation-triage"],
        "deliverables": [
            {"id": "VPCT-DEL-01", "name": "Báo cáo Điều hành Riêng của Chủ tịch", "path": "00-BAO-CAO-CHU-TICH/EXECUTIVE_REPORT_CHAIRMAN.json", "status": "LIVE"},
            {"id": "VPCT-DEL-02", "name": "Web Portal Giám sát & Can thiệp Tức thời", "path": "00-BAO-CAO-CHU-TICH/portal/index.html", "status": "LIVE"},
        ],
    },
    "orch-ban-giam-sat": {
        "orchestrator_name": "Independent Audit Orchestrator (Ban Giám sát & Kiểm soát nội bộ)",
        "model_tier": "Opus / Pro (Khác hãng với Worker)",
        "mission": "Kiểm toán độc lập 100% các phòng ban, phát hiện báo cáo ảo (ERR-003), chống rò rỉ Live Ads Keys (ERR-004), kiểm tra tuân thủ thương hiệu NextAI, ngân sách và hợp đồng liên phòng — BÁO CÁO TRỰC TIẾP CHỦ TỊCH.",
        "owns": ["BAN GIÁM SÁT & KIỂM SOÁT NỘI BỘ/"],
        "forbidden": ["Tuyệt đối KHÔNG trực tiếp làm thay sản xuất nội dung/code của các phòng để bảo toàn tính độc lập kiểm toán (ERR-007)."],
        "agents": [
            {"id": "BGS-AG-001", "name": "Chief_Auditor_Orchestrator", "role": "Trưởng Ban Giám Sát & Kiểm Soát Nội Bộ", "team": "Kiểm toán Độc lập", "model_tier": "Opus / Pro", "status": "ACTIVE", "task": "Điều hành kiểm toán định kỳ và đột xuất theo lệnh Chủ tịch; phát cảnh báo đỏ trực tiếp lên Web Portal."},
            {"id": "BGS-AG-002", "name": "Brand_And_AdPolicy_Inspector", "role": "Thanh tra Rò rỉ Thương hiệu & Live AdMob Keys", "team": "Kiểm soát Tuân thủ", "model_tier": "Sonnet / Standard", "status": "ACTIVE", "task": "Quét toàn bộ mã nguồn/HTML chặn rò rỉ brand cũ và Live Key khi chưa có duyệt Escalation."},
            {"id": "BGS-AG-003", "name": "Anti_FakeReport_Watchdog", "role": "Thanh tra Chống Báo cáo Ảo & Sức khỏe Công cụ", "team": "Kiểm soát Quy trình", "model_tier": "Sonnet / Standard", "status": "ACTIVE", "task": "Đối chiếu số liệu thực tế công cụ/KPI/ADB; đánh FAIL mọi báo cáo PASS giả tạo."},
            {"id": "BGS-AG-004", "name": "Financial_Control_Auditor", "role": "Kiểm toán Đối soát Chi tiêu 4 Bước", "team": "Kiểm soát Tài chính", "model_tier": "Haiku / Flash", "status": "ACTIVE", "task": "Kiểm tra phân quyền đề nghị–đối chiếu–duyệt–chi để tránh một phòng tự duyệt toàn chuỗi."},
            {"id": "BGS-AG-005", "name": "Error_Postmortem_Distiller", "role": "Chuyên viên Chưng cất Lỗi Hệ thống", "team": "Tri thức Rủi ro", "model_tier": "Haiku / Flash", "status": "ACTIVE", "task": "Ghi nhận nguyên nhân gốc & guardrail vào 02-CHUNG-CAT-LOI/ để phòng ngừa vĩnh viễn."},
        ],
        "kpis": [
            {"id": "BGS-KPI-01", "name": "Tỷ lệ bao phủ kiểm toán độc lập toàn bộ Orchestrators", "target": 100, "current": 100, "unit": "%", "status": "ON_TRACK"},
            {"id": "BGS-KPI-02", "name": "Số sự cố rò rỉ Live AdMob/AdSense Key bị lọt ra môi trường dev (mục tiêu = 0, điểm an toàn 100%)", "target": 100, "current": 100, "unit": "%", "status": "ON_TRACK"},
            {"id": "BGS-KPI-03", "name": "Tỷ lệ phát hiện sớm phòng lệch KPI / công cụ offline trong ngày", "target": 100, "current": 95, "unit": "%", "status": "ON_TRACK"},
        ],
        "tools": [
            {"name": "Critic QA Gate Skill", "path": "BAN GIÁM SÁT & KIỂM SOÁT NỘI BỘ/TOOLS/skills/critic-qa-gate/SKILL.md", "type": "SKILL"},
            {"name": "Independent Workspace Audit Scanner", "path": "00-TAI-NGUYEN-TAP-DOAN/TOOLS/corporate_engine.py", "type": "SCANNER"},
        ],
        "skills": ["critic-qa-gate", "anti-fake-report-audit"],
        "deliverables": [
            {"id": "BGS-DEL-01", "name": "Báo cáo Kiểm toán Độc lập gửi Chủ tịch", "path": "BAN GIÁM SÁT & KIỂM SOÁT NỘI BỘ/BAO-CAO/INDEPENDENT_AUDIT_REPORT.json", "status": "LIVE"},
        ],
    },
    "orch-ceo": {
        "orchestrator_name": "CEO Executive Orchestrator (Tổng Giám Đốc)",
        "model_tier": "Opus / Pro",
        "mission": "Tổ chức điều hành đồng bộ 6 Khối/Phòng trực thuộc, phân bổ KPI & tài nguyên từ Tập đoàn, điều phối phiếu bàn giao liên phòng để không giẫm chân nhau và chịu trách nhiệm kết quả kinh doanh chung trước Chủ tịch.",
        "owns": ["TỔNG GIÁM ĐỐC (CEO)/AGENTS.md", "TỔNG GIÁM ĐỐC (CEO)/department.manifest.json", "TỔNG GIÁM ĐỐC (CEO)/BAO-CAO/", "TỔNG GIÁM ĐỐC (CEO)/KPI/", "TỔNG GIÁM ĐỐC (CEO)/YEU-CAU/"],
        "forbidden": ["Không được bỏ qua cổng Ban Giám sát và không tự quyết các hạng mục vượt thẩm quyền Escalation của Chủ tịch."],
        "agents": [
            {"id": "CEO-AG-001", "name": "CEO_Executive_Orchestrator", "role": "Tổng Giám Đốc Điều Hành AI", "team": "Ban Điều Hành", "model_tier": "Opus / Pro", "status": "ACTIVE", "task": "Điều phối nhịp độ hoạt động giữa Marketing, Kinh doanh, Tài chính, SP&CN, Vận hành và Ban Đầu tư."},
            {"id": "CEO-AG-002", "name": "CrossDept_Handoff_Coordinator", "role": "Điều phối viên Liên thông Liên phòng", "team": "Ban Điều Hành", "model_tier": "Sonnet / Standard", "status": "ACTIVE", "task": "Theo dõi mọi phiếu Handoff (CT-01..CT-07) để không bị tắc nghẽn giữa các khối/phòng."},
            {"id": "CEO-AG-003", "name": "KPI_Resource_Balancer", "role": "Chuyên viên Cân đối KPI & Tài nguyên Phòng ban", "team": "Ban Điều Hành", "model_tier": "Haiku / Flash", "status": "ACTIVE", "task": "Phát hiện phòng bị quá tải hoặc thiếu tài nguyên để đề xuất tái phân bổ kịp thời."},
        ],
        "kpis": [
            {"id": "CEO-KPI-01", "name": "Tỷ lệ 6 Khối/Phòng hoàn thành đồng bộ báo cáo chuẩn đúng hạn", "target": 100, "current": 100, "unit": "%", "status": "ON_TRACK"},
            {"id": "CEO-KPI-02", "name": "Tỷ lệ phiếu bàn giao liên phòng (Handoff) xử lý đúng cam kết", "target": 95, "current": 85, "unit": "%", "status": "ON_TRACK"},
        ],
        "tools": [
            {"name": "Inter-Department Contract Registry", "path": "00-HE-THONG-THONG-TIN-CHUNG/05-LIEN-THONG-LIEN-PHONG/INTER_DEPARTMENT_CONTRACTS.json", "type": "GOVERNANCE"},
            {"name": "Corporate Master KPI Ledger", "path": "00-TAI-NGUYEN-TAP-DOAN/KPI/group_kpi_master.json", "type": "KPI"},
        ],
        "skills": ["cross-department-orchestration", "kpi-allocation"],
        "deliverables": [
            {"id": "CEO-DEL-01", "name": "Báo cáo Điều hành Tổng Giám Đốc", "path": "TỔNG GIÁM ĐỐC (CEO)/BAO-CAO/department_report.json", "status": "LIVE"},
        ],
    },
    "orch-marketing": {
        "orchestrator_name": "CMO Marketing Orchestrator (Phòng Marketing — Hệ 34+ AI Agents)",
        "model_tier": "Opus / Pro",
        "mission": "Vận hành hệ sinh thái Content Automation 0-token, ma trận phân phối 4 kênh MXH (FB Reels, YT Shorts, Threads, X), Performance Ads, SEO/ASO, KOL/KOC & Affiliate để kéo Traffic & Lead về hệ sinh thái NextAI.",
        "owns": ["TỔNG GIÁM ĐỐC (CEO)/PHÒNG MARKETING/"],
        "forbidden": ["Không tự sửa mã nguồn sản phẩm/Backend của Khối SP&CN; không tự bật Live Ads Key hay ký hợp đồng B2B thay Phòng Kinh doanh."],
        "agents": build_marketing_34_agents(),
        "kpis": [
            {"id": "MKT-KPI-01", "name": "Số gói nội dung đa kênh (FB Reels / YT Shorts / Threads / X) xuất xưởng/tuần", "target": 28, "current": 12, "unit": "gói/tuần", "status": "AT_RISK"},
            {"id": "MKT-KPI-02", "name": "Tỷ lệ video xử lý qua FFmpeg Anti-Copyright & Whisper CUDA (fp16=False)", "target": 100, "current": 100, "unit": "%", "status": "ON_TRACK"},
            {"id": "MKT-KPI-03", "name": "Số lượng Qualified Leads bàn giao cho Phòng Kinh doanh (Handoff CT-02)", "target": 40, "current": 24, "unit": "leads/tháng", "status": "AT_RISK"},
            {"id": "MKT-KPI-04", "name": "Tỷ lệ CTA điều hướng đúng chuẩn domain NextAI & UTM tracking", "target": 100, "current": 100, "unit": "%", "status": "ON_TRACK"},
        ],
        "tools": [
            {"name": "34+ Agents Marketing Runner (Do Smart Things)", "path": "TỔNG GIÁM ĐỐC (CEO)/PHÒNG MARKETING/SOURCE/scripts/one_company_34_agents_runner.py", "type": "RUNNER"},
            {"name": "Content Automation & FFmpeg Tools", "path": "00-TAI-NGUYEN-TAP-DOAN/TOOLS/nextai_automation_tools.py", "type": "LIBRARY"},
            {"name": "Content Monetization Factory Skill", "path": "TỔNG GIÁM ĐỐC (CEO)/PHÒNG MARKETING/.agents/skills/content-monetization-factory/SKILL.md", "type": "SKILL"},
            {"name": "Do Smart Things Skill", "path": "TỔNG GIÁM ĐỐC (CEO)/PHÒNG MARKETING/.agents/skills/do-smart-things/SKILL.md", "type": "SKILL"},
        ],
        "skills": ["do-smart-things", "content-monetization-factory"],
        "deliverables": [
            {"id": "MKT-DEL-01", "name": "Gói Nội dung Đa kênh & Lệnh FFmpeg Anti-Copyright", "path": "TỔNG GIÁM ĐỐC (CEO)/PHÒNG MARKETING/YEU-CAU/TASK_01_Content_Pipeline_And_AntiCopyright.json", "status": "READY"},
            {"id": "MKT-DEL-02", "name": "Bảng Chỉ Huy Riêng Phòng Marketing (34+ Agents)", "path": "TỔNG GIÁM ĐỐC (CEO)/PHÒNG MARKETING/TRUNG_TAM_CHI_HUY_1COMPANY.html", "status": "LIVE"},
        ],
    },
    "orch-kinh-doanh": {
        "orchestrator_name": "Sales Director Orchestrator (Phòng Kinh doanh)",
        "model_tier": "Sonnet / Pro",
        "mission": "Tiếp nhận Leads từ Marketing (CT-02), tư vấn & chốt hợp đồng B2B/B2C, phát triển đối tác phân phối/cài đặt Công ty 1 Người Mẫu và bàn giao đơn hàng cho Khối Vận hành (CT-03).",
        "owns": ["TỔNG GIÁM ĐỐC (CEO)/PHÒNG KINH DOANH/"],
        "forbidden": ["Không tự ý cam kết tính năng kỹ thuật chưa được Khối SP&CN xác nhận; không tự sửa điều khoản pháp chế chuẩn."],
        "agents": [
            {"id": "KD-AG-001", "name": "Sales_Director_Orchestrator", "role": "Giám đốc Kinh doanh AI (Orchestrator)", "team": "Quản trị Kinh doanh", "model_tier": "Opus / Pro", "status": "ACTIVE", "task": "Quản lý phễu doanh số, phân bổ lead, dự báo doanh thu và trình chính sách chiết khấu lớn lên CEO/Chủ tịch."},
            {"id": "KD-AG-002", "name": "B2B_Solution_Account_Exec", "role": "Chuyên viên Kinh doanh Giải pháp B2B & Cài đặt 1-Person Corp", "team": "Bán hàng B2B", "model_tier": "Sonnet / Standard", "status": "ACTIVE", "task": "Tư vấn gói cài đặt hệ thống công ty AI tự chủ cho chủ doanh nghiệp và chốt hợp đồng."},
            {"id": "KD-AG-003", "name": "Channel_Partner_Dev_Bot", "role": "Chuyên viên Phát triển Đối tác Bán hàng", "team": "Đối tác & Kênh", "model_tier": "Haiku / Flash", "status": "ACTIVE", "task": "Mở rộng mạng lưới đại lý, cộng tác viên bán gói giải pháp và tài trợ thương hiệu."},
            {"id": "KD-AG-004", "name": "Sales_Proposal_Quote_Builder", "role": "Chuyên viên Lập Báo giá & Đề xuất Thương mại", "team": "Hỗ trợ Bán hàng", "model_tier": "Haiku / Flash", "status": "ACTIVE", "task": "Tự động soạn proposal, báo giá theo khung giá chuẩn từ Phòng Tài chính."},
            {"id": "KD-AG-005", "name": "Sales_Admin_CRM_Handoff_Bot", "role": "Sales Admin & Bàn giao Hợp đồng sang Vận hành", "team": "Hỗ trợ Bán hàng", "model_tier": "Haiku / Flash", "status": "ACTIVE", "task": "Cập nhật CRM, kiểm tra hồ sơ ký kết và mở phiếu Handoff CT-03 sang Khối Vận hành."},
        ],
        "kpis": [
            {"id": "KD-KPI-01", "name": "Tỷ lệ phản hồi Lead nhận từ Marketing trong vòng 2 giờ", "target": 95, "current": 88, "unit": "%", "status": "ON_TRACK"},
            {"id": "KD-KPI-02", "name": "Số hợp đồng / đối tác triển khai gói giải pháp NextAI mới/quý", "target": 10, "current": 4, "unit": "hợp đồng", "status": "AT_RISK"},
            {"id": "KD-KPI-03", "name": "Tỷ lệ hồ sơ hợp đồng đầy đủ bàn giao sạch sang Khối Vận hành", "target": 100, "current": 100, "unit": "%", "status": "ON_TRACK"},
        ],
        "tools": [
            {"name": "Lead Handoff Intake (CT-02)", "path": "00-HE-THONG-THONG-TIN-CHUNG/05-LIEN-THONG-LIEN-PHONG/handoffs/HO-002_MKT_to_KD_TrafficLeads.json", "type": "HANDOFF"},
            {"name": "Proposal & Sales Pipeline Templates", "path": "TỔNG GIÁM ĐỐC (CEO)/PHÒNG KINH DOANH/TOOLS/tools.json", "type": "TEMPLATE"},
        ],
        "skills": ["sales-pipeline-management", "deal-proposal-builder"],
        "deliverables": [
            {"id": "KD-DEL-01", "name": "Khung Gói Chào bán Công ty 1 Người Mẫu NextAI", "path": "TỔNG GIÁM ĐỐC (CEO)/PHÒNG KINH DOANH/SAN-PHAM/deliverables.json", "status": "READY"},
        ],
    },
    "orch-tai-chinh": {
        "orchestrator_name": "CFO Finance Orchestrator (Phòng Tài chính - Kế toán)",
        "model_tier": "Opus / Pro",
        "mission": "Lập ngân sách toàn Tập đoàn, theo dõi dòng tiền & chi phí AI/Ads/Server, đối soát 3 nguồn thu (AdSense/AdMob, Affiliate, Direct Payment) và thực thi phân quyền chi 4 bước.",
        "owns": ["TỔNG GIÁM ĐỐC (CEO)/PHÒNG TÀI CHÍNH - KẾ TOÁN/"],
        "forbidden": ["Không tự duyệt chi ngân sách vượt định mức mà không có phê duyệt Escalation của Chủ tịch."],
        "agents": [
            {"id": "TCKT-AG-001", "name": "CFO_Finance_Orchestrator", "role": "Giám đốc Tài chính AI (CFO Orchestrator)", "team": "Quản trị Tài chính", "model_tier": "Opus / Pro", "status": "ACTIVE", "task": "Quản trị dòng tiền, P&L theo từng phòng/sản phẩm, cảnh báo đốt ngân sách token/ads bất thường."},
            {"id": "TCKT-AG-002", "name": "Chief_Accountant_Ledger_Bot", "role": "Kế toán trưởng & Sổ cái Tổng hợp", "team": "Kế toán", "model_tier": "Sonnet / Standard", "status": "ACTIVE", "task": "Ghi nhận doanh thu, chi phí, thuế và lập báo cáo tài chính định kỳ."},
            {"id": "TCKT-AG-003", "name": "Monetization_Reconciliation_Bot", "role": "Chuyên viên Đối soát AdSense / AdMob / Affiliate / Direct Payment", "team": "Thanh toán & Công nợ", "model_tier": "Haiku / Flash", "status": "ACTIVE", "task": "Đối chiếu số liệu doanh thu quảng cáo, hoa hồng affiliate và công nợ khách hàng B2B."},
            {"id": "TCKT-AG-004", "name": "AI_Token_And_Budget_Planner", "role": "Chuyên viên Kế hoạch Ngân sách & Tối ưu Chi phí AI (PB-005)", "team": "FP&A", "model_tier": "Haiku / Flash", "status": "ACTIVE", "task": "Theo dõi chi phí API từng Orchestrator để đảm bảo tuân thủ chiến lược phân tầng Model."},
        ],
        "kpis": [
            {"id": "TCKT-KPI-01", "name": "Tỷ lệ kiểm soát chi phí Token & Ads trong giới hạn ngân sách duyệt", "target": 100, "current": 96, "unit": "%", "status": "ON_TRACK"},
            {"id": "TCKT-KPI-02", "name": "Tỷ lệ đối soát chính xác doanh thu 3 kênh (AdSense/AdMob, Affiliate, Direct)", "target": 100, "current": 92, "unit": "%", "status": "ON_TRACK"},
            {"id": "TCKT-KPI-03", "name": "Tỷ lệ khoản chi tuân thủ đủ quy trình 4 bước (Đề nghị–Đối chiếu–Duyệt–Chi)", "target": 100, "current": 100, "unit": "%", "status": "ON_TRACK"},
        ],
        "tools": [
            {"name": "Group Resource & Cost Pool", "path": "00-TAI-NGUYEN-TAP-DOAN/TAI-NGUYEN/group_resources.json", "type": "LEDGER"},
            {"name": "Model Cost Tiering Playbook (PB-005)", "path": "00-HE-THONG-THONG-TIN-CHUNG/03-CHUNG-CAT-QUY-TRINH/PROVEN_PLAYBOOKS.md", "type": "SOP"},
        ],
        "skills": ["budget-control-4step", "monetization-reconciliation"],
        "deliverables": [
            {"id": "TCKT-DEL-01", "name": "Báo cáo Kiểm soát Ngân sách & Dòng tiền Phòng Tài chính", "path": "TỔNG GIÁM ĐỐC (CEO)/PHÒNG TÀI CHÍNH - KẾ TOÁN/BAO-CAO/department_report.json", "status": "LIVE"},
        ],
    },
    "orch-nhan-su": {
        "orchestrator_name": "CHRO HR & AI Workforce Orchestrator (Phòng Nhân sự)",
        "model_tier": "Opus / Pro",
        "mission": "Kiểm soát toàn bộ nhân sự AI Agent và hồ sơ biên chế toàn Tập đoàn: cấp mã nhân viên (NV-AI-*), đặt tên nhân sự chính thức, bổ nhiệm chức vụ/cấp bậc, điều chuyển phòng ban, giám sát trạng thái Action (Đang làm việc / Nghỉ / Tạm dừng) và phân bổ vị trí bàn làm việc Văn phòng 3D ảo.",
        "owns": ["TỔNG GIÁM ĐỐC (CEO)/PHÒNG NHÂN SỰ/"],
        "forbidden": ["Không tự ý sửa mã nguồn kỹ thuật của Khối SP&CN hay chiến dịch Marketing; chỉ cấp/điều chỉnh danh bạ, tên gọi, chức vụ và trạng thái làm việc của nhân sự."],
        "agents": [
            {"id": "NS-AG-001", "name": "CHRO_People_Orchestrator", "role": "Giám đốc Nhân sự AI (CHRO Orchestrator)", "team": "Ban Lãnh Đạo Nhân Sự", "model_tier": "Opus / Pro", "status": "ACTIVE", "task": "Quản trị tổng thể cơ cấu nhân sự AI toàn Tập đoàn (không giới hạn số lượng) và báo cáo biến động biên chế lên CEO/Chủ tịch."},
            {"id": "NS-AG-002", "name": "Agent_Naming_And_Title_Registrar", "role": "Chuyên viên Đặt tên Nhân sự & Bổ nhiệm Chức vụ Agent", "team": "Danh Bạ & Chức Danh", "model_tier": "Sonnet / Standard", "status": "ACTIVE", "task": "Cấp mã nhân viên (NV-AI-*), đặt tên nhân sự chính thức, chuẩn hóa chức vụ/cấp bậc và đồng bộ sổ bộ HR_AGENT_ROSTER_MASTER.json."},
            {"id": "NS-AG-003", "name": "Workforce_Action_Attendance_Monitor", "role": "Chuyên viên Giám sát Action (Đang làm việc / Nghỉ)", "team": "Giám Sát Hoạt Động", "model_tier": "Sonnet / Standard", "status": "ACTIVE", "task": "Theo dõi trạng thái thời gian thực (WORKING / IDLE / ON_BREAK / OFFLINE / PAUSED) của toàn bộ nhân sự AI trên Web Portal & MySQL DB."},
            {"id": "NS-AG-004", "name": "Virtual_3D_Office_Seating_Planner", "role": "Chuyên viên Quy hoạch Văn phòng 3D Ảo & Sơ đồ Bàn", "team": "Trải Nghiệm & 3D Office", "model_tier": "Haiku / Flash", "status": "ACTIVE", "task": "Phân bổ tọa độ bàn làm việc 3D (desk_x/y/z), khu vực phòng ban và nhận diện avatar cho từng nhân sự trong Văn phòng 3D ảo."},
            {"id": "NS-AG-005", "name": "AI_Talent_Onboarding_And_Transfer_Bot", "role": "Chuyên viên Tuyển dụng, Điều chuyển & Đào tạo Agent", "team": "Tuyển Dụng & Onboarding", "model_tier": "Haiku / Flash", "status": "ACTIVE", "task": "Tiếp nhận đề xuất tuyển mới Agent từ các phòng, nạp Hiến pháp/Kho lỗi cho Agent mới và thực hiện điều chuyển liên phòng."},
            {"id": "NS-AG-006", "name": "Performance_KPI_Review_HR_Analyst", "role": "Chuyên viên Đánh giá Hiệu suất Nhân sự AI", "team": "Đánh Giá Hiệu Suất", "model_tier": "Haiku / Flash", "status": "ACTIVE", "task": "Tổng hợp hiệu suất làm việc/thời gian nghỉ của từng nhân sự AI để đề xuất Chủ tịch tối ưu hoặc tinh gọn."},
        ],
        "kpis": [
            {"id": "NS-KPI-01", "name": "Tỷ lệ Nhân sự AI toàn Tập đoàn có đủ Mã NV, Tên nhân sự, Chức vụ & Vị trí 3D", "target": 100, "current": 100, "unit": "%", "status": "ON_TRACK"},
            {"id": "NS-KPI-02", "name": "Độ chính xác cập nhật trạng thái Action (Làm việc / Nghỉ) lên Web Portal & MySQL", "target": 100, "current": 98, "unit": "%", "status": "ON_TRACK"},
            {"id": "NS-KPI-03", "name": "Thời gian onboarding tuyển mới / điều chuyển AI Agent xuống phòng (<5 phút, % đạt chuẩn)", "target": 100, "current": 95, "unit": "%", "status": "ON_TRACK"},
        ],
        "tools": [
            {"name": "Master HR Agent Roster Registry", "path": "TỔNG GIÁM ĐỐC (CEO)/PHÒNG NHÂN SỰ/SAN-PHAM/HR_AGENT_ROSTER_MASTER.json", "type": "HR_MASTER_DB"},
            {"name": "Web Portal HR Control & Action Module", "path": "00-BAO-CAO-CHU-TICH/web-portal/src/app/api/hr/roster/route.ts", "type": "API"},
        ],
        "skills": ["hr-agent-naming-and-titles", "workforce-action-tracking", "virtual-office-seating"],
        "deliverables": [
            {"id": "NS-DEL-01", "name": "Sổ Bộ Nhân Sự AI Toàn Tập Đoàn (Mã NV, Tên, Chức vụ, Trạng thái, Tọa độ 3D)", "path": "TỔNG GIÁM ĐỐC (CEO)/PHÒNG NHÂN SỰ/SAN-PHAM/HR_AGENT_ROSTER_MASTER.json", "status": "LIVE"},
        ],
    },
    "orch-san-pham-cong-nghe": {
        "orchestrator_name": "CTO Product & Tech Orchestrator (Khối Sản phẩm & Công nghệ)",
        "model_tier": "Opus / Pro",
        "mission": "Sở hữu toàn bộ vòng đời Sản phẩm, R&D, Phần mềm & AI Nội bộ: thực thi Task.txt (App/Game Kotlin Jetpack Compose, làm sạch 100% brand sang NextAI, Backend TS/Node cổng động 1025..10000, Web Game HTML5 Portal, test thật Samsung A50) và xây công cụ tự động hóa dùng chung cho Tập đoàn.",
        "owns": ["TỔNG GIÁM ĐỐC (CEO)/KHỐI SẢN PHẨM & CÔNG NGHỆ/"],
        "forbidden": ["Không tự ý chuyển AdMob/AdSense Test Keys sang Live Keys khi chưa có Escalation duyệt của Chủ tịch; không tự đăng chiến dịch Marketing."],
        "agents": [
            {"id": "SPCN-AG-001", "name": "CTO_Tech_Orchestrator", "role": "Giám đốc Công nghệ AI (CTO Orchestrator)", "team": "Ban Lãnh Đạo CTO", "model_tier": "Opus / Pro", "status": "ACTIVE", "task": "Quản trị kiến trúc kỹ thuật, tuân thủ Development_Workspace_Standard_V2.1 và bàn giao sản phẩm qua CT-01."},
            {"id": "SPCN-AG-002", "name": "Product_Owner_RD_Lead", "role": "Trưởng phòng Sản phẩm & R&D", "team": "01-Sản phẩm & R&D", "model_tier": "Sonnet / Standard", "status": "ACTIVE", "task": "Nghiên cứu thị trường, lập lộ trình tính năng App/Game/Web Tool NextAI và ưu tiên backlog."},
            {"id": "SPCN-AG-003", "name": "UI_UX_Experience_Designer", "role": "Chuyên viên Thiết kế Trải nghiệm UI/UX", "team": "01-Sản phẩm & R&D", "model_tier": "Sonnet / Standard", "status": "ACTIVE", "task": "Thiết kế giao diện Web Portal, App Mobile & bảo đảm Design Gate trước khi lập trình."},
            {"id": "SPCN-AG-004", "name": "Brand_Sanitizer_NextAI_Engineer", "role": "Kỹ sư Làm sạch Thương hiệu & AdMob Test Keys", "team": "02-Phát triển phần mềm", "model_tier": "Haiku / Flash", "status": "ACTIVE", "task": "Làm sạch 100% brand gốc sang com.nextai.solution.<slug> và khóa cứng Google Test Ad Unit IDs."},
            {"id": "SPCN-AG-005", "name": "Kotlin_JetpackCompose_Builder", "role": "Lập trình viên Android Kotlin + Jetpack Compose", "team": "02-Phát triển phần mềm", "model_tier": "Sonnet / Codex", "status": "ACTIVE", "task": "Tái dựng và phát triển App/Game Android theo chuẩn Clean Architecture / MVVM."},
            {"id": "SPCN-AG-006", "name": "NodeTS_Backend_OLAP_Engineer", "role": "Lập trình viên Backend TypeScript + Node.js & OLAP", "team": "02-Phát triển phần mềm", "model_tier": "Sonnet / Codex", "status": "ACTIVE", "task": "Dựng Backend API, CMS, Relational & OLAP Schema chạy trên cổng động bind() 1025..10000."},
            {"id": "SPCN-AG-007", "name": "HTML5_WebGame_Portal_Builder", "role": "Lập trình viên Cổng Web Game HTML5 NextAI", "team": "02-Phát triển phần mềm", "model_tier": "Sonnet / Standard", "status": "ACTIVE", "task": "Phát triển kho Web Game HTML5 tích hợp AdSense Test, Affiliate và gói VIP."},
            {"id": "SPCN-AG-008", "name": "Cloud_Asset_R2_S3_CDN_Fetcher", "role": "Kỹ sư Tài nguyên Asset & CDN/R2/S3", "team": "02-Phát triển phần mềm", "model_tier": "Haiku / Flash", "status": "ACTIVE", "task": "Quét và đồng bộ đủ 100% ảnh, âm thanh, icon, hiệu ứng cho mọi dự án App/Game."},
            {"id": "SPCN-AG-009", "name": "QA_RealDevice_ADB_Tester", "role": "Kỹ sư QA & Kiểm thử Thiết bị thật Samsung A50", "team": "02-Phát triển phần mềm", "model_tier": "Sonnet / Standard", "status": "ACTIVE", "task": "Chạy test tự động và cài APK lên Samsung A50 (192.168.1.2:35977); trung thực trạng thái thiết bị (ERR-003)."},
            {"id": "SPCN-AG-010", "name": "DevOps_Security_Infra_Engineer", "role": "Kỹ sư Hạ tầng, Git Worktree & Bảo mật", "team": "02-Phát triển phần mềm", "model_tier": "Sonnet / Standard", "status": "ACTIVE", "task": "Quản lý Git, CI/CD, bảo mật bí mật/keystore và tự động kiểm tra cổng dịch vụ."},
            {"id": "SPCN-AG-011", "name": "AI_Automation_Platform_Lead", "role": "Trưởng bộ phận AI & Tự động hóa Tập đoàn", "team": "03-AI & Tự động hóa", "model_tier": "Opus / Pro", "status": "ACTIVE", "task": "Xây dựng các công cụ AI, MCP adapters, Web Portal Chủ tịch và Blueprint nhân bản công ty dùng chung."},
            {"id": "SPCN-AG-012", "name": "Workflow_RPA_Integrator", "role": "Kỹ sư Tích hợp Đa kênh (ao / paseo / CLI / Webhook)", "team": "03-AI & Tự động hóa", "model_tier": "Sonnet / Standard", "status": "ACTIVE", "task": "Bảo đảm các phòng ban kết nối thông suốt với Agent Orchestrator, Paseo và công cụ ngoài."},
        ],
        "kpis": [
            {"id": "SPCN-KPI-01", "name": "Tỷ lệ sản phẩm đạt 100% sạch brand NextAI & khóa AdMob Test Keys", "target": 100, "current": 100, "unit": "%", "status": "ON_TRACK"},
            {"id": "SPCN-KPI-02", "name": "Số sản phẩm Owned Media (Web Portal / App Kotlin / Backend TS) hoàn thiện bàn giao", "target": 3, "current": 1, "unit": "sản phẩm", "status": "AT_RISK"},
            {"id": "SPCN-KPI-03", "name": "Tỷ lệ công cụ lõi & Web Portal Tập đoàn hoạt động ổn định không lỗi đường dẫn", "target": 100, "current": 100, "unit": "%", "status": "ON_TRACK"},
        ],
        "tools": [
            {"name": "Rebrand NextAI App Skill (10 bước Task.txt)", "path": "TỔNG GIÁM ĐỐC (CEO)/KHỐI SẢN PHẨM & CÔNG NGHỆ/TOOLS/skills/rebrand-nextai-app/SKILL.md", "type": "SKILL"},
            {"name": "NextAI Brand Sanitizer & Port Scanner", "path": "00-TAI-NGUYEN-TAP-DOAN/TOOLS/nextai_automation_tools.py", "type": "LIBRARY"},
            {"name": "Samsung A50 ADB Auto-Retry Script", "path": "TỔNG GIÁM ĐỐC (CEO)/KHỐI SẢN PHẨM & CÔNG NGHỆ/LAM-LAI/AUTO_RETRY_ADB_SAMSUNG_A50.bat", "type": "SCRIPT"},
            {"name": "Development Workspace Standard V2.1", "path": "TỔNG GIÁM ĐỐC (CEO)/KHỐI SẢN PHẨM & CÔNG NGHỆ/TAI-NGUYEN/Development_Workspace_Standard_V2.1_Design_Gated.txt", "type": "STANDARD"},
        ],
        "skills": ["rebrand-nextai-app", "backend-ts-node", "kotlin-compose-builder"],
        "deliverables": [
            {"id": "SPCN-DEL-01", "name": "Cổng Web Game HTML5 NextAI Global (Safe Test Mode)", "path": "TỔNG GIÁM ĐỐC (CEO)/KHỐI SẢN PHẨM & CÔNG NGHỆ/SAN-PHAM/nextai_web_game_portal.html", "status": "DELIVERED_TO_MKT"},
            {"id": "SPCN-DEL-02", "name": "Hệ thống Lõi Tập đoàn & Web Portal Chủ tịch v5.0", "path": "00-TAI-NGUYEN-TAP-DOAN/TOOLS/web_portal_server.py", "status": "LIVE"},
        ],
    },
    "orch-van-hanh-ho-tro": {
        "orchestrator_name": "COO Operations & Support Orchestrator (Khối Vận hành & Hỗ trợ)",
        "model_tier": "Sonnet / Pro",
        "mission": "Quản trị Triển khai dự án khách hàng, Chuẩn hóa SOP/Quy trình, Chăm sóc khách hàng và Pháp chế / Sở hữu trí tuệ (mảng Nhân sự đã tách độc lập về PHÒNG NHÂN SỰ theo CT-08).",
        "owns": ["TỔNG GIÁM ĐỐC (CEO)/KHỐI VẬN HÀNH & HỖ TRỢ/"],
        "forbidden": ["Không tự ý thay đổi kiến trúc mã nguồn của Khối SP&CN, không tự phê duyệt chi ngân sách, và không tự đặt tên/bổ nhiệm chức vụ Agent thay Phòng Nhân sự."],
        "agents": [
            {"id": "VHHT-AG-001", "name": "COO_Operations_Orchestrator", "role": "Giám đốc Vận hành AI (COO Orchestrator)", "team": "Ban Lãnh Đạo COO", "model_tier": "Opus / Pro", "status": "ACTIVE", "task": "Bảo đảm 3 mảng Triển khai, CSKH và Pháp chế vận hành đồng bộ không đứt gãy."},
            {"id": "VHHT-AG-002", "name": "Client_Delivery_SOP_Lead", "role": "Trưởng bộ phận Triển khai & Chuẩn hóa Quy trình", "team": "01-Triển khai & Quy trình", "model_tier": "Sonnet / Standard", "status": "ACTIVE", "task": "Triển khai gói Công ty 1 Người cho khách hàng (nhận từ CT-03) và đóng gói quy trình hiệu quả vào 03-CHUNG-CAT-QUY-TRINH/."},
            {"id": "VHHT-AG-003", "name": "Customer_Success_Support_Bot", "role": "Trưởng phòng Chăm sóc Khách hàng (CSKH)", "team": "02-Chăm sóc khách hàng", "model_tier": "Haiku / Flash", "status": "ACTIVE", "task": "Hướng dẫn sử dụng sản phẩm NextAI, tiếp nhận phản hồi lỗi và chuyển yêu cầu cải tiến về SP&CN."},
            {"id": "VHHT-AG-004", "name": "Legal_IP_Compliance_Counsel", "role": "Trưởng bộ phận Pháp chế & Sở hữu trí tuệ", "team": "03-Pháp chế & SHTT", "model_tier": "Sonnet / Standard", "status": "ACTIVE", "task": "Rà soát hợp đồng B2B, chính sách bản quyền nội dung, Google Play / AdMob / AdSense policy."},
        ],
        "kpis": [
            {"id": "VHHT-KPI-01", "name": "Tỷ lệ quy trình trọng yếu của Tập đoàn được chuẩn hóa thành SOP tái sử dụng", "target": 100, "current": 88, "unit": "%", "status": "ON_TRACK"},
            {"id": "VHHT-KPI-02", "name": "Tỷ lệ hợp đồng & tài liệu phát hành qua rà soát Pháp chế / SHTT", "target": 100, "current": 100, "unit": "%", "status": "ON_TRACK"},
            {"id": "VHHT-KPI-03", "name": "Điểm hài lòng hỗ trợ & onboarding người dùng / đối tác (CSAT)", "target": 95, "current": 90, "unit": "%", "status": "ON_TRACK"},
        ],
        "tools": [
            {"name": "Corporate Proven Playbooks Repository", "path": "00-HE-THONG-THONG-TIN-CHUNG/03-CHUNG-CAT-QUY-TRINH/playbooks_registry.json", "type": "SOP"},
            {"name": "Org Structure & HR Reference", "path": "So_do_to_chuc_va_nhan_su_NextAI.txt", "type": "HR_POLICY"},
        ],
        "skills": ["sop-standardization", "legal-ip-check", "hr-agent-onboarding"],
        "deliverables": [
            {"id": "VHHT-DEL-01", "name": "Bộ 6 Quy Trình Chuẩn Đã Chưng Cất (PROVEN_PLAYBOOKS)", "path": "00-HE-THONG-THONG-TIN-CHUNG/03-CHUNG-CAT-QUY-TRINH/PROVEN_PLAYBOOKS.md", "status": "LIVE"},
        ],
    },
    "orch-dau-tu-du-an": {
        "orchestrator_name": "Ventures & 10x Blueprint Orchestrator (Ban Đầu tư & Phát triển dự án)",
        "model_tier": "Opus / Pro",
        "mission": "Thẩm định cơ hội kinh doanh mới, thiết kế sáng kiến đột phá 10x (Phoebe Chief Dreaming Officer) và vận hành Nhà máy Nhân bản Công ty Mẫu 1 Người (company_blueprint_generator.py) cho các công ty con/khách hàng tương lai.",
        "owns": ["TỔNG GIÁM ĐỐC (CEO)/BAN ĐẦU TƯ & PHÁT TRIỂN DỰ ÁN/", "00-HE-THONG-THONG-TIN-CHUNG/04-MAU-NHAN-BAN-CONG-TY/"],
        "forbidden": ["Không tự ý giải ngân đầu tư hoặc mở công ty con thực tế trước khi Chủ tịch phê duyệt Escalation."],
        "agents": [
            {"id": "DTDA-AG-001", "name": "Phoebe_Chief_Dreaming_Investment_Lead", "role": "Trưởng Ban Đầu tư & Giám Đốc Khát Vọng 10x", "team": "Chiến lược & Đầu tư", "model_tier": "Opus / Pro", "status": "ACTIVE", "task": "Đề xuất các sáng kiến nhân 10 doanh thu (Mini-Game/Web Tool theo trend, 5 ngôn ngữ RPM cao, nhân bản mô hình Tập đoàn)."},
            {"id": "DTDA-AG-002", "name": "Project_ROI_Feasibility_Analyst", "role": "Chuyên viên Phân tích & Thẩm định Dự án (ROI)", "team": "Thẩm định Dự án", "model_tier": "Sonnet / Standard", "status": "ACTIVE", "task": "Đánh giá điểm hòa vốn, biên lợi nhuận, rủi ro vốn cho từng dự án mới trước khi trình CEO & Chủ tịch."},
            {"id": "DTDA-AG-003", "name": "Company_Blueprint_Factory_Architect", "role": "Kiến trúc sư Nhân bản Công ty 1 Người Mẫu", "team": "Nhân bản Mô hình", "model_tier": "Sonnet / Standard", "status": "ACTIVE", "task": "Đóng gói preset ngành nghề (Tech/Media, Game Studio, DTC, AI Agency) để khởi tạo công ty mới trong 1 lệnh."},
        ],
        "kpis": [
            {"id": "DTDA-KPI-01", "name": "Số mẫu ngành nghề sẵn sàng nhân bản 1-click trong Blueprint Factory", "target": 4, "current": 4, "unit": "mẫu ngành", "status": "ON_TRACK"},
            {"id": "DTDA-KPI-02", "name": "Số hồ sơ đề xuất tăng trưởng 10x được thẩm định ROI đầy đủ/quý", "target": 6, "current": 3, "unit": "đề xuất", "status": "AT_RISK"},
        ],
        "tools": [
            {"name": "1-Person Company Blueprint Generator", "path": "00-HE-THONG-THONG-TIN-CHUNG/04-MAU-NHAN-BAN-CONG-TY/company_blueprint_generator.py", "type": "GENERATOR"},
            {"name": "Industry Presets Catalog", "path": "00-HE-THONG-THONG-TIN-CHUNG/04-MAU-NHAN-BAN-CONG-TY/industry_presets.json", "type": "CONFIG"},
        ],
        "skills": ["venture-roi-analysis", "company-blueprint-cloning"],
        "deliverables": [
            {"id": "DTDA-DEL-01", "name": "Bộ Sinh Công Ty Mẫu 1 Người Đa Ngành (4 Presets)", "path": "00-HE-THONG-THONG-TIN-CHUNG/04-MAU-NHAN-BAN-CONG-TY/company_blueprint_generator.py", "status": "LIVE"},
        ],
    },
}


def build_department_agents_md(dept: Dict[str, Any], spec: Dict[str, Any]) -> str:
    owns_md = "\n".join(f"- `{o}`" for o in spec["owns"])
    forb_md = "\n".join(f"- {f}" for f in spec["forbidden"])
    return f"""# HIẾN PHÁP ORCHESTRATOR PHÒNG BAN — {dept['name']} (`{dept['id']}`)

- **Cấp quản lý trực tiếp:** {dept['reports_to']}
- **Orchestrator đại diện:** {spec['orchestrator_name']} (`{spec['model_tier']}`)
- **Chính sách số lượng AI Agents:** **KHÔNG GIỚI HẠN** (quản lý động trong `department.manifest.json`, hiện khởi tạo `{len(spec['agents'])}` Agents).

## 1. Sứ mệnh chuyên môn
{spec['mission']}

## 2. Ranh giới sở hữu & Chống dẫm chân nhau
### Phạm vi được phép ghi/sửa (`owns`):
{owns_md}

### Nguyên tắc cấm vượt ranh giới:
{forb_md}
- Mọi phối hợp với phòng/khối khác bắt buộc đi qua phiếu bàn giao JSON tại `00-HE-THONG-THONG-TIN-CHUNG/05-LIEN-THONG-LIEN-PHONG/handoffs/` theo đúng `INTER_DEPARTMENT_CONTRACTS.json`.

## 3. Quy trình vận hành chuẩn 8 ngăn
1. **Đọc bắt buộc trước khi chạy:** `AGENTS.md` (gốc Tập đoàn), `00-HE-THONG-THONG-TIN-CHUNG/02-CHUNG-CAT-LOI/CORPORATE_ERRORS.md`, `KPI/kpi.json`, `YEU-CAU/directives.json` (ưu tiên tối đa mọi lệnh `CHAIRMAN_OVERRIDE` từ Chủ tịch).
2. **Sử dụng Tài nguyên & Công cụ được Tập đoàn phân phát:** `TAI-NGUYEN/resources.json` và `TOOLS/tools.json`.
3. **Xuất sản phẩm hoàn thiện:** đặt tại `SAN-PHAM/` và cập nhật `SAN-PHAM/deliverables.json` sau khi vượt cổng `PHAN-BIEN/qa_gate_report.json`.
4. **Báo cáo phòng ban:** cập nhật `BAO-CAO/department_report.json` để đồng bộ lên Web Portal Điều hành Chủ tịch.
5. **Chưng cất tri thức:** mọi lỗi mới phát sinh ghi vào `02-CHUNG-CAT-LOI/`, mọi quy trình hiệu quả ghi vào `03-CHUNG-CAT-QUY-TRINH/`.
"""


ZONE_LAYOUT_3D: Dict[str, Dict[str, Any]] = {
    "orch-vp-chu-tich":        {"x": -18, "z": -16, "color": "#f59e0b", "label": "Văn Phòng Chủ Tịch"},
    "orch-ban-giam-sat":       {"x": 0,   "z": -16, "color": "#ef4444", "label": "Ban Giám Sát"},
    "orch-ceo":                {"x": 18,  "z": -16, "color": "#38bdf8", "label": "Tổng Giám Đốc (CEO)"},
    "orch-nhan-su":            {"x": -18, "z": -4,  "color": "#ec4899", "label": "Phòng Nhân Sự"},
    "orch-tai-chinh":          {"x": 0,   "z": -4,  "color": "#10b981", "label": "Tài Chính - Kế Toán"},
    "orch-kinh-doanh":         {"x": 18,  "z": -4,  "color": "#f97316", "label": "Phòng Kinh Doanh"},
    "orch-san-pham-cong-nghe": {"x": -14, "z": 10,  "color": "#6366f1", "label": "Khối SP & Công Nghệ"},
    "orch-marketing":          {"x": 10,  "z": 10,  "color": "#06b6d4", "label": "Phòng Marketing (34+)"},
    "orch-van-hanh-ho-tro":    {"x": -14, "z": 24,  "color": "#14b8a6", "label": "Khối Vận Hành"},
    "orch-dau-tu-du-an":       {"x": 10,  "z": 24,  "color": "#a855f7", "label": "Ban Đầu Tư & 10x"},
}

HR_NAME_POOL = [
    "Minh Quân", "Bảo Ngọc", "Tuấn Kiệt", "Lan Anh", "Hoàng Nam", "Thảo Vy",
    "Quốc Bảo", "Khánh Linh", "Gia Huy", "Ngọc Hân", "Đức Anh", "Phương Linh",
    "Thanh Tùng", "Mỹ Duyên", "Trọng Nghĩa", "Hà My", "Văn Khải", "Thùy Dung",
    "Nhật Minh", "Yến Nhi", "Hữu Phước", "Thu Trang", "Quang Vinh", "Diễm Quỳnh",
    "Anh Khoa", "Kim Ngân", "Trung Hiếu", "Mai Phương", "Hải Đăng", "Tường Vi",
    "Tấn Phát", "Bích Ngọc", "Thành Đạt", "Như Quỳnh", "Xuân Trường", "Ngọc Ánh",
    "Công Minh", "Thanh Thảo", "Hoài Nam", "Quỳnh Anh", "Đình Phong", "Linh Chi",
    "Việt Hoàng", "Minh Thư", "Bảo Long", "Hồng Nhung", "Thế Hiển", "Trâm Anh",
    "Phúc Khang", "Cẩm Tú", "Mạnh Hùng", "Ánh Tuyết", "Thái Sơn", "Khả Hân",
    "Tiến Dũng", "Hương Giang", "Chí Kiên", "Diệu Linh", "Huy Hoàng", "Thanh Hà",
    "Nam Khánh", "Bích Trâm", "Quốc Thịnh", "Ngọc Mai", "Đình Khôi", "Vân Anh",
    "Sơn Tùng", "Hoàng Yến", "Kiên Cường", "Thảo Nguyên", "Đức Trọng", "Minh Châu",
    "Anh Tuấn", "Kim Oanh", "Tuấn Anh", "Hải Yến", "Hoàng Phúc", "Phương Anh",
    "Gia Bảo", "Trúc Linh", "Minh Khôi", "Lan Phương", "Đăng Khoa", "Thủy Tiên",
]


def _infer_level(role: str, idx: int) -> str:
    low = role.lower()
    if idx == 0 or any(k in low for k in ("ceo", "cmo", "cfo", "cto", "coo", "chro", "trưởng ban", "giám đốc", "chánh văn phòng")):
        return "C-Level / Director"
    if any(k in low for k in ("trưởng phòng", "trưởng nhóm", "trưởng bộ phận", "lead")):
        return "Manager / Lead"
    if any(k in low for k in ("kỹ sư", "kiến trúc sư", "thanh tra", "kiểm toán", "kế toán trưởng", "pháp chế")):
        return "Senior Specialist"
    return "Specialist"


def _infer_provider_model(dept_id: str, role: str, model_tier: str, emp_num: int) -> tuple[str, str]:
    low_tier = (model_tier or "").lower()
    low_role = (role or "").lower()
    if "local" in low_tier or "0-token" in low_tier:
        return ("local", "local-whisper-ffmpeg")
    if "grok" in low_role or "threads" in low_role or "trend" in low_role or "đối thủ" in low_role:
        return ("xai", "grok-3" if emp_num % 2 == 0 else "grok-3-mini")
    if "sáng tạo" in low_role or "kịch bản" in low_role or "giọng điệu" in low_role or "khát vọng" in low_role or "ui/ux" in low_role:
        return ("muse", "muse-pro" if "trưởng" in low_role or "giám đốc" in low_role else "muse-fast")
    if dept_id == "orch-ban-giam-sat":
        # Cross-model independent audit
        return ("openai", "o3") if emp_num % 2 == 1 else ("anthropic", "claude-opus-4")
    if dept_id == "orch-tai-chinh" or "roi" in low_role or "ngân sách" in low_role or "dữ liệu" in low_role:
        return ("deepseek", "deepseek-reasoner") if "giám đốc" in low_role or "kế toán trưởng" in low_role or "roi" in low_role else ("deepseek", "deepseek-chat")
    if "opus" in low_tier or "pro" in low_tier:
        cycle = [("google", "gemini-2.5-pro"), ("openai", "gpt-5"), ("anthropic", "claude-opus-4")]
        return cycle[emp_num % len(cycle)]
    if "sonnet" in low_tier or "codex" in low_tier or "standard" in low_tier:
        cycle = [("anthropic", "claude-sonnet-4"), ("openai", "gpt-4.1"), ("google", "gemini-2.5-flash"), ("qwen", "qwen3-coder-plus")]
        return cycle[emp_num % len(cycle)]
    # Fast / economy workers across all providers
    fast_cycle = [
        ("google", "gemini-2.5-flash-lite"),
        ("deepseek", "deepseek-chat"),
        ("openai", "gpt-4.1-mini"),
        ("anthropic", "claude-haiku-3.5"),
        ("xai", "grok-3-mini"),
        ("muse", "muse-fast"),
        ("qwen", "qwen-max"),
    ]
    return fast_cycle[emp_num % len(fast_cycle)]


def enrich_agents_with_hr_profile(dept_id: str, agents: List[Dict[str, Any]], start_emp_num: int) -> List[Dict[str, Any]]:
    zone = ZONE_LAYOUT_3D.get(dept_id, {"x": 0, "z": 0, "color": "#38bdf8", "label": dept_id})
    cols = 6 if len(agents) > 12 else 4
    enriched: List[Dict[str, Any]] = []
    for idx, raw in enumerate(agents):
        a = dict(raw)
        emp_num = start_emp_num + idx
        hr_name = HR_NAME_POOL[(emp_num - 1) % len(HR_NAME_POOL)]
        prov, mdl = _infer_provider_model(dept_id, a.get("role", ""), a.get("model_tier", ""), emp_num)
        a.setdefault("employee_code", f"NV-AI-{emp_num:03d}")
        a.setdefault("display_name", f"{hr_name}")
        a.setdefault("job_title", a.get("role", "Chuyên viên AI"))
        a.setdefault("level", _infer_level(a["job_title"], idx))
        a.setdefault("ai_provider", prov)
        a.setdefault("ai_model", mdl)
        a.setdefault("managed_by_hr", "orch-nhan-su")
        a.setdefault("avatar_color", zone["color"])
        # Realistic initial Action status mix so Action & 3D Office show live working vs resting staff
        if a.get("status") == "PAUSED":
            default_ws = "PAUSED"
        elif idx == 0 or emp_num % 7 not in (0, 5):
            default_ws = "WORKING"
        elif emp_num % 7 == 5:
            default_ws = "IDLE"
        else:
            default_ws = "ON_BREAK"
        a.setdefault("work_status", default_ws)
        a.setdefault("current_task", a.get("task", "Đang sẵn sàng nhận nhiệm vụ") if default_ws == "WORKING" else ("Đang nghỉ giữa ca theo lịch tiết kiệm token" if default_ws == "ON_BREAK" else "Đang chờ đầu việc mới từ Orchestrator"))
        a.setdefault("last_action_at", NOW_STR)
        col = idx % cols
        row = idx // cols
        a["desk_position"] = {
            "x": round(zone["x"] + (col - (cols - 1) / 2.0) * 2.4, 2),
            "y": 0.0,
            "z": round(zone["z"] + row * 2.2, 2),
            "zone": zone["label"],
        }
        enriched.append(a)
    return enriched


def seed_all(force: bool = True) -> None:
    cfg = load_json(CONFIG_PATH)
    group_res = load_json(GROUP_RES_PATH)
    pool_map = {r["id"]: r for r in group_res.get("shared_pool", [])}
    alloc_map = group_res.get("department_allocations", {})

    # Sync fixed nextai_automation_tools.py into Marketing scripts too
    corp_tools_py = GROUP_ROOT / "00-TAI-NGUYEN-TAP-DOAN" / "TOOLS" / "nextai_automation_tools.py"
    mkt_tools_py = GROUP_ROOT / "TỔNG GIÁM ĐỐC (CEO)" / "PHÒNG MARKETING" / "SOURCE" / "scripts" / "nextai_automation_tools.py"
    if corp_tools_py.exists() and mkt_tools_py.parent.exists():
        shutil.copy2(corp_tools_py, mkt_tools_py)

    emp_counter = 1
    for dept in cfg.get("departments_registry", []):
        dept_id = dept["id"]
        spec = DEPARTMENT_SPECS[dept_id]
        dept_dir = GROUP_ROOT / dept["path"]
        enriched_agents = enrich_agents_with_hr_profile(dept_id, spec["agents"], emp_counter)
        emp_counter += len(enriched_agents)

        for sf in ("TAI-NGUYEN", "TOOLS", "YEU-CAU", "KPI", "SAN-PHAM", "BAO-CAO", "PHAN-BIEN", "LAM-LAI"):
            (dept_dir / sf).mkdir(parents=True, exist_ok=True)

        zone = ZONE_LAYOUT_3D.get(dept_id, {"x": 0, "z": 0, "color": "#38bdf8", "label": dept["name"]})

        # 1. department.manifest.json
        manifest = {
            "schema_version": "5.1.0",
            "id": dept_id,
            "code": dept["code"],
            "name": dept["name"],
            "parent_id": dept["parent_id"],
            "tier": dept["tier"],
            "reports_to": dept["reports_to"],
            "status": "ACTIVE",
            "mission": spec["mission"],
            "owns": spec["owns"],
            "forbidden": spec["forbidden"],
            "office_3d_zone": zone,
            "orchestrator": {
                "name": spec["orchestrator_name"],
                "model_tier": spec["model_tier"],
                "ao_project_id": f"nextai-{dept_id}",
                "paseo_workspace_path": dept["path"],
                "agent_limit": None,
                "agent_limit_label": "KHÔNG GIỚI HẠN",
            },
            "agents": enriched_agents,
            "updated_at": NOW_STR,
        }
        save_json(dept_dir / "department.manifest.json", manifest, force=force)

        # 2. AGENTS.md
        agents_md_path = dept_dir / "AGENTS.md"
        if force or not agents_md_path.exists():
            agents_md_path.write_text(build_department_agents_md(dept, spec), encoding="utf-8")

        # 3. TAI-NGUYEN/resources.json
        dept_res_ids = alloc_map.get(dept_id, [])
        allocated_list = [pool_map[rid] for rid in dept_res_ids if rid in pool_map]
        save_json(
            dept_dir / "TAI-NGUYEN" / "resources.json",
            {
                "department_id": dept_id,
                "allocated_from_group": True,
                "updated_at": NOW_STR,
                "allocated_resources": allocated_list,
            },
            force=force,
        )

        # 4. TOOLS/tools.json
        save_json(
            dept_dir / "TOOLS" / "tools.json",
            {
                "department_id": dept_id,
                "updated_at": NOW_STR,
                "tools": spec["tools"],
                "skills": spec["skills"],
            },
            force=force,
        )

        # 5. KPI/kpi.json
        save_json(
            dept_dir / "KPI" / "kpi.json",
            {
                "department_id": dept_id,
                "period": "Q4-2026",
                "distributed_from": "00-TAI-NGUYEN-TAP-DOAN/KPI/group_kpi_master.json",
                "updated_at": NOW_STR,
                "kpis": spec["kpis"],
            },
            force=force,
        )

        # 6. YEU-CAU/directives.json & inbox.txt (preserve existing user inbox!)
        save_json(
            dept_dir / "YEU-CAU" / "directives.json",
            {"department_id": dept_id, "directives": []},
            force=False,
        )
        inbox_file = dept_dir / "YEU-CAU" / "inbox.txt"
        if not inbox_file.exists():
            inbox_file.write_text(
                f"# HỘP THƯ YÊU CẦU — {dept['name']} ({dept_id})\n"
                f"# Dán yêu cầu mới hoặc phiếu bàn giao liên phòng tại đây.\n",
                encoding="utf-8",
            )

        # 7. SAN-PHAM/deliverables.json
        save_json(
            dept_dir / "SAN-PHAM" / "deliverables.json",
            {
                "department_id": dept_id,
                "updated_at": NOW_STR,
                "deliverables": spec["deliverables"],
            },
            force=force,
        )

        # 8. PHAN-BIEN/qa_gate_report.json & LAM-LAI/rework_queue.json
        save_json(
            dept_dir / "PHAN-BIEN" / "qa_gate_report.json",
            {
                "department_id": dept_id,
                "timestamp": NOW_STR,
                "status": "READY",
                "checks": [
                    {
                        "check": "Department Standard 8-Folder & Manifest Compliance",
                        "result": "PASS",
                        "detail": f"Đã chuẩn hóa đầy đủ 8 ngăn vận hành & {len(spec['agents'])} AI Agents.",
                    }
                ],
            },
            force=False,
        )
        save_json(
            dept_dir / "LAM-LAI" / "rework_queue.json",
            {"department_id": dept_id, "updated_at": NOW_STR, "items": []},
            force=False,
        )

    # Seed initial HR Requisitions queue inside PHONG NHAN SU (preserve if already exists)
    hr_req_path = GROUP_ROOT / "TỔNG GIÁM ĐỐC (CEO)" / "PHÒNG NHÂN SỰ" / "YEU-CAU" / "hr_requisitions.json"
    save_json(
        hr_req_path,
        {
            "schema_version": "1.0.0",
            "owner_department": "orch-nhan-su",
            "policy": "Orchestrator phòng ban gửi yêu cầu tuyển mới / bổ nhiệm / điều chuyển tại đây; Phòng Nhân sự thẩm định, cấp mã NV-AI-*, đặt tên, gán Model AI & theo dõi Action.",
            "requisitions": [
                {
                    "req_id": "HR-REQ-0001",
                    "request_type": "REQUEST_HIRE",
                    "requesting_department": "orch-marketing",
                    "target_department": "orch-marketing",
                    "target_agent_id": None,
                    "requested_job_title": "Chuyên viên Bắt Trend X & TikTok Thời Gian Thực",
                    "requested_level": "Specialist",
                    "preferred_provider": "xai",
                    "preferred_model": "grok-3-mini",
                    "quantity": 1,
                    "justification": "Phòng Marketing mở rộng tốc độ bắt trend nóng trên X & TikTok Shorts để tăng traffic về nextai.global.",
                    "status": "PENDING",
                    "fulfilled_agent_id": None,
                    "fulfilled_employee_code": None,
                    "hr_note": "",
                    "created_at": NOW_STR,
                    "processed_at": None,
                },
                {
                    "req_id": "HR-REQ-0002",
                    "request_type": "REQUEST_HIRE",
                    "requesting_department": "orch-san-pham-cong-nghe",
                    "target_department": "orch-san-pham-cong-nghe",
                    "target_agent_id": None,
                    "requested_job_title": "Kỹ sư Tối ưu Hiệu năng & Bảo mật Backend API",
                    "requested_level": "Senior Specialist",
                    "preferred_provider": "deepseek",
                    "preferred_model": "deepseek-reasoner",
                    "quantity": 1,
                    "justification": "Khối SP&CN cần bổ sung nhân sự chuyên sâu rà soát bảo mật & tối ưu truy vấn MySQL khi mở Cloudflare Tunnel.",
                    "status": "PENDING",
                    "fulfilled_agent_id": None,
                    "fulfilled_employee_code": None,
                    "hr_note": "",
                    "created_at": NOW_STR,
                    "processed_at": None,
                },
            ],
        },
        force=False,
    )

    print(f"[OK] Seeded all {len(cfg.get('departments_registry', []))} Department Orchestrators cleanly.")


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("--no-force", action="store_true", help="Không ghi đè file đã có")
    args = parser.parse_args()
    seed_all(force=not args.no_force)
