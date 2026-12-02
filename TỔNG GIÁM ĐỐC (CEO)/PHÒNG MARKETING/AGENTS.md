# AGENTS.md — PHÒNG MARKETING (`PHONG-MKT`) · Tập Đoàn Công Ty Mẫu 1 Người NextAI

- **Orchestrator ID:** `orch-marketing` · **Báo cáo lên:** Tổng Giám Đốc (CEO) & Chủ tịch
- **Cập nhật cơ cấu:** 2026-12-02 22:20:41 · **Tổng biên chế:** 36 AI Agents (1 Giám đốc Marketing + 5 Nhóm chuyên môn)
- **Luật cứng bắt buộc đọc trước:** `Rule_for_Agents/departments/04_PHONG_MARKETING_RULES.md`, `Rule_for_Agents/00_INDEX_READ_FIRST.md`, `Rule_for_Agents/01_CORPORATE_HARD_RULES.md`, `Rule_for_Agents/02_DO_NOT_DO_RED_LINES.md`, `Rule_for_Agents/03_FILE_NAMING_HARD_RULE.md`, `Rule_for_Agents/04_POST_TASK_MANDATORY_PROTOCOL.md`.
- **Đặt tên file đầu ra chuẩn:** `<TenFileHoacBaoCao>_<TenAgent>_PHONG-MKT_<DD_MM_YYYY>.<ext>`

## 1. Ban Chỉ Huy — Giám đốc Marketing (CMO)
- **Thanh Tùng** (`NV-AI-013` · `MKT-AG-001`) — *Giám đốc Marketing (CMO AI · Orchestrator)*
- **Vai trò:** Chuyên gia hàng đầu về lĩnh vực Marketing; bao quát tổng thể từ sản phẩm, giá vốn/tồn kho, nội dung, media tới từng chiến dịch quảng cáo để xây dựng kế hoạch chi tiết nhất, điều phối 5 nhóm chuyên môn và tổng hợp báo cáo lên CEO & Chủ tịch.
- **Model AI:** `openai/gpt-5`

## 2. Cơ cấu 5 Nhóm chuyên môn trực thuộc Phòng Marketing

### 2.1. Nhóm Quảng Cáo (5 nhân sự)
- **Sứ mệnh:** Vận hành Google Ads, Facebook/Meta Ads, TikTok Ads, Zalo Ads. AI Agent tự thức tỉnh mỗi 1 tiếng (Watchdog Realtime) lấy dữ liệu từ các Ads Network, tổng hợp kế hoạch điều chỉnh và cảnh báo nhóm chiến dịch kém hiệu quả / đang lỗ cần tắt hoặc hạ ngân sách.
- **SLA / Nhịp chạy:** Watchdog tự thức tỉnh mỗi 60 phút (24/7) + Báo cáo đối soát ngày
- **Trung Hiếu** (`NV-AI-027` · `MKT-AG-015`) — *Trưởng nhóm Quảng Cáo & Watchdog Realtime 1h* [`qwen/qwen3-coder-plus`]: Tự thức tỉnh mỗi 60 phút lấy dữ liệu realtime từ các Ads Network, tổng hợp kế hoạch điều chỉnh và phát cảnh báo nhóm chiến dịch đang lỗ cần tắt/giảm.
- **Mai Phương** (`NV-AI-028` · `MKT-AG-016`) — *Chuyên viên Quảng cáo Facebook / Meta Ads (Watchdog 1h)* [`google/gemini-2.5-flash-lite`]: Theo dõi ROAS/CTR, phát hiện quảng cáo kém hiệu quả để đề xuất tắt/nhân nhóm.
- **Hải Đăng** (`NV-AI-029` · `MKT-AG-017`) — *Chuyên viên Quảng cáo Google Ads (Search · Shopping · UAC)* [`deepseek/deepseek-chat`]: Tối ưu từ khóa tìm kiếm và chiến dịch cài đặt App Android NextAI.
- **Khánh Vy** (`NV-AI-081` · `MKT-AG-035`) — *Chuyên viên Quảng cáo TikTok Ads & GMV Max (Watchdog 1h)* [`google/gemini-2.5-flash`]: Theo dõi chi tiêu, CPA, ROAS TikTok Ads từng giờ, cảnh báo đỏ các nhóm quảng cáo đang lỗ cần tắt hoặc hạ ngân sách.
- **Minh Quân** (`NV-AI-082` · `MKT-AG-036`) — *Chuyên viên Quảng cáo Zalo Ads & OA (Watchdog 1h)* [`google/gemini-2.5-flash`]: Theo dõi CPL, CTR Zalo Ads theo giờ, cảnh báo chiến dịch kém hiệu quả và đồng bộ tệp đối tượng với Nhóm RnD.

### 2.2. Nhóm Nghiên Cứu & Tìm Kiếm (RnD) (7 nhân sự)
- **Sứ mệnh:** Nghiên cứu sâu chiến dịch tới tận từng nhóm quảng cáo (Adset/Ad Group), tệp đối tượng (Target/Audience/Lookalike), từ khóa, sản phẩm & đối thủ để tìm nguyên nhân lỗ và tối ưu hóa chiến dịch tốt nhất.
- **SLA / Nhịp chạy:** Mổ xẻ Adset/Target trong 60 phút sau cảnh báo từ Nhóm Quảng Cáo + Báo cáo tối ưu hàng ngày
- **Tường Vi** (`NV-AI-030` · `MKT-AG-018`) — *Chuyên viên SEO Website & Blog* [`openai/gpt-4.1-mini`]: Xây cụm bài SEO kéo organic traffic bền vững cho nextai.global và nextai.solution.
- **Tấn Phát** (`NV-AI-031` · `MKT-AG-019`) — *Chuyên viên ASO Cửa hàng Ứng dụng* [`anthropic/claude-haiku-3.5`]: Tối ưu tiêu đề, mô tả, screenshot và từ khóa tìm kiếm cho App/Game NextAI.
- **Bích Ngọc** (`NV-AI-032` · `MKT-AG-020`) — *Chuyên viên Tối ưu Tỷ lệ Chuyển đổi (CRO)* [`xai/grok-3-mini`]: Thử nghiệm A/B tiêu đề, CTA và phễu đăng ký để tăng tỷ lệ chuyển đổi lead.
- **Công Minh** (`NV-AI-037` · `MKT-AG-025`) — *Trưởng nhóm Nghiên Cứu & Tối Ưu Chiến Dịch (RnD)* [`xai/grok-3-mini`]: Tổng hợp xu hướng sáng tạo, góc tiếp cận và định dạng quảng cáo đang thắng trên thị trường.
- **Việt Hoàng** (`NV-AI-043` · `MKT-AG-031`) — *Trưởng nhóm Thử nghiệm Tăng trưởng & Mở rộng Quốc tế* [`qwen/qwen3-coder-plus`]: Thiết kế thử nghiệm tăng trưởng 10x và nhân bản nội dung sang thị trường RPM cao.
- **Bảo Long** (`NV-AI-045` · `MKT-AG-033`) — *Chuyên viên Đo lường Phễu & Báo cáo KPI* [`anthropic/claude-haiku-3.5`]: Tổng hợp lượt xem, CTR, traffic về Web/App và tiến độ KPI hàng ngày của Phòng Marketing.
- **Hồng Nhung** (`NV-AI-046` · `MKT-AG-034`) — *Chuyên viên Chưng cất Kịch bản Thắng & Lỗi Marketing* [`muse/muse-fast`]: Đề xuất cập nhật công thức viral mới và lỗi cần tránh vào Hệ thống Thông tin Chung.

### 2.3. Nhóm Làm Content (5 nhân sự)
- **Sứ mệnh:** Viết bài truyền thông, bài đăng mạng xã hội/SEO/Email, viết lời quảng cáo (Ad Copy, Hook 3 giây, CTA, Kịch bản bán hàng/Video) chuyển đổi cao.
- **SLA / Nhịp chạy:** Cung cấp lời quảng cáo A/B test & tuyến bài theo lịch chiến dịch
- **Diễm Quỳnh** (`NV-AI-024` · `MKT-AG-012`) — *Biên tập chuỗi bài Threads & X* [`xai/grok-3`]: Chuyển hóa nội dung video thành chuỗi 3 bài Threads và bài X kích thích thảo luận.
- **Xuân Trường** (`NV-AI-035` · `MKT-AG-023`) — *Biên kịch Video ngắn & Hook Viral* [`google/gemini-2.5-flash-lite`]: Viết kịch bản 30–60 giây tối ưu giữ chân 3 giây đầu cho từng ngách nội dung.
- **Ngọc Ánh** (`NV-AI-036` · `MKT-AG-024`) — *Trưởng nhóm Content & Viết Lời Quảng Cáo* [`muse/muse-fast`]: Chuẩn hóa văn phong bài viết, email marketing và thông báo sản phẩm NextAI.
- **Đình Phong** (`NV-AI-041` · `MKT-AG-029`) — *Chuyên viên Seeding & Nuôi dưỡng Cộng đồng* [`qwen/qwen-max`]: Phản hồi bình luận, dẫn dắt thảo luận tự nhiên và thu thập phản hồi người xem.
- **Minh Thư** (`NV-AI-044` · `MKT-AG-032`) — *Chuyên viên Nhân bản Đa ngôn ngữ (EN/JP/ES/DE)* [`openai/gpt-4.1-mini`]: Chuyển ngữ chiến dịch thắng lợi sang thị trường Mỹ/Âu/Nhật để nâng eCPM 8–12 lần.

### 2.4. Nhóm Làm Media (8 nhân sự)
- **Sứ mệnh:** Chỉnh sửa video, dựng video ngắn Reels/TikTok/Ads, thiết kế hình ảnh, Lookbook, banner, thumbnail & ấn phẩm chiến dịch đa kích thước.
- **SLA / Nhịp chạy:** Sản xuất & làm mới creative Ads khi tần suất cao hoặc CTR giảm
- **Trọng Nghĩa** (`NV-AI-015` · `MKT-AG-003`) — *Trưởng nhóm Sản xuất & Bản địa hóa Video* [`qwen/qwen3-coder-plus`]: Điều hành dây chuyền biến 1 video nguồn thành tài sản đa định dạng không trùng bản quyền.
- **Hà My** (`NV-AI-016` · `MKT-AG-004`) — *Chuyên viên Thu thập Video đa nguồn* [`openai/gpt-4.1-mini`]: Tự động tải video từ FB Reels, YouTube, TikTok, Bilibili bằng yt-dlp --ignore-errors.
- **Văn Khải** (`NV-AI-017` · `MKT-AG-005`) — *Kỹ thuật viên Phụ đề Whisper CUDA* [`local/local-whisper-ffmpeg`]: Tách phụ đề mili-giây bằng Whisper CUDA (fp16=False) và dịch đa ngữ Việt/Anh.
- **Thùy Dung** (`NV-AI-018` · `MKT-AG-006`) — *Chuyên viên Lồng tiếng Voice AI* [`xai/grok-3-mini`]: Tạo giọng đọc Voice AI tự nhiên khớp nhịp câu phụ đề.
- **Nhật Minh** (`NV-AI-019` · `MKT-AG-007`) — *Chuyên viên Biến đổi FFmpeg Chống trùng lặp* [`local/local-whisper-ffmpeg`]: Zoom/crop, cân màu EQ, tốc độ 1.02x, xóa metadata (-map_metadata -1) tạo chữ ký file mới.
- **Yến Nhi** (`NV-AI-020` · `MKT-AG-008`) — *Chuyên viên Hook 3 giây & Thiết kế Thumbnail* [`qwen/qwen-max`]: Cắt 3 giây mở đầu giữ chân người xem và chọn khung hình tạo Thumbnail CTR cao.
- **Thành Đạt** (`NV-AI-033` · `MKT-AG-021`) — *Trưởng nhóm Media (Video · Ảnh · Banner)* [`muse/muse-pro`]: Bảo đảm 100% hình ảnh, video, thông điệp nhất quán theo chuẩn thương hiệu NextAI.
- **Như Quỳnh** (`NV-AI-034` · `MKT-AG-022`) — *Nhân viên Thiết kế Đồ họa & Banner* [`qwen/qwen-max`]: Thiết kế ấn phẩm mạng xã hội, banner quảng cáo và bộ nhận diện chiến dịch.

### 2.5. Nhóm Làm Kế Hoạch (10 nhân sự)
- **Sứ mệnh:** Lập kế hoạch tổng thể & chi tiết chiến dịch Online, Offline, Sự kiện, ra mắt sản phẩm/BST, lịch khuyến mãi và điều phối tiến độ liên nhóm.
- **SLA / Nhịp chạy:** Masterplan chiến dịch Online/Offline/Sự kiện & kiểm soát tiến độ triển khai
- **Mỹ Duyên** (`NV-AI-014` · `MKT-AG-002`) — *Kiểm soát chất lượng & Công cụ nội bộ Marketing* [`google/gemini-2.5-flash`]: Giám sát sức khỏe FFmpeg, yt-dlp, Whisper CUDA và độ sạch của gói bài đăng 4 kênh trước khi xuất kho.
- **Hữu Phước** (`NV-AI-021` · `MKT-AG-009`) — *Trưởng nhóm Kế Hoạch (Chiến Dịch Online · Offline · Sự Kiện)* [`openai/gpt-4.1`]: Điều phối lịch đăng hàng loạt trên FB Reels, YT Shorts, Threads và X kéo Traffic về NextAI.
- **Thu Trang** (`NV-AI-022` · `MKT-AG-010`) — *Vận hành Ma trận Facebook Pages & Reels* [`deepseek/deepseek-chat`]: Lên lịch đăng Reels/Video và gắn bình luận ghim (Pinned Comment) chứa CTA.
- **Quang Vinh** (`NV-AI-023` · `MKT-AG-011`) — *Vận hành Dàn kênh YouTube Shorts/Long* [`openai/gpt-4.1-mini`]: Tối ưu tiêu đề SEO, mô tả, thẻ tag và khung giờ vàng xuất bản YouTube.
- **Anh Khoa** (`NV-AI-025` · `MKT-AG-013`) — *Kiểm soát An toàn Tài khoản, Proxy & Antidetect* [`xai/grok-3-mini`]: Kiểm tra độ sạch IP Proxy và cách ly hồ sơ trình duyệt trước khi đăng hàng loạt.
- **Kim Ngân** (`NV-AI-026` · `MKT-AG-014`) — *Tối ưu Đường dẫn CTA & UTM Tracking* [`muse/muse-fast`]: Gắn UTM chuẩn để đo hiệu quả chuyển đổi về Web Portal, App và Affiliate.
- **Thanh Thảo** (`NV-AI-038` · `MKT-AG-026`) — *Trưởng nhóm KOL/KOC & Affiliate Marketing* [`google/gemini-2.5-flash`]: Xây dựng mạng lưới cộng tác viên, KOC và tối ưu doanh thu tiếp thị liên kết.
- **Hoài Nam** (`NV-AI-039` · `MKT-AG-027`) — *Chuyên viên Ghép Link Affiliate theo Ngữ cảnh* [`xai/grok-3-mini`]: Tự động chọn sản phẩm Affiliate hoa hồng cao khớp đúng nội dung từng video.
- **Quỳnh Anh** (`NV-AI-040` · `MKT-AG-028`) — *Chuyên viên Kết nối KOL/KOC* [`muse/muse-fast`]: Lập danh sách KOC tiềm năng, soạn đề nghị hợp tác và theo dõi KPI bài đăng.
- **Linh Chi** (`NV-AI-042` · `MKT-AG-030`) — *Chuyên viên Bàn giao Lead cho Phòng Kinh doanh* [`google/gemini-2.5-flash-lite`]: Lọc khách hàng tiềm năng B2B/B2C và phát phiếu Handoff CT-02 sang Phòng Kinh doanh.

## 3. Cơ chế Watchdog Ads Realtime (Tự thức tỉnh mỗi 1 tiếng)
- **Nhóm Quảng Cáo** vận hành cơ chế Watchdog tự thức tỉnh **60 phút/lần** kéo dữ liệu realtime từ **Facebook/Meta Ads, Google Ads, TikTok Ads, Zalo Ads** (kết hợp đối soát Pancake POS).
- Mọi nhóm chiến dịch kém hiệu quả / đang lỗ (chi vượt ngưỡng 0 đơn, ROAS dưới ngưỡng an toàn, giá tin nhắn/CPA cao) phải phát **Cảnh báo Đỏ/Vàng** kèm kế hoạch tắt hoặc điều chỉnh, chuyển ngay cho **Nhóm RnD** mổ xẻ Adset/Target và trình **Giám đốc Marketing ➔ CEO/Chủ tịch**.
- **Tuân thủ ERR-003 & Red Lines:** Tuyệt đối không bịa số liệu cho Ads Network chưa có token; không tự tắt chiến dịch hoặc tăng ngân sách vượt hạn mức khi chưa có phê duyệt.
