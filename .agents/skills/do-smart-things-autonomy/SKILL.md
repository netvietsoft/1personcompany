---
name: do-smart-things-autonomy
description: Quy chuẩn "Do Smart Things" cho mọi AI Agent thuộc Tập đoàn NextAI (1personcompany): phối hợp đa-model linh hoạt theo chức năng (Claude · Codex · Gemini Image · Veo 3...), tự tìm kiếm & cài đặt Skills/GitHub Repo chuẩn nguồn mở an toàn, và chủ động sử dụng MCP / API / Token đã cắm cho phòng ban để điều khiển ứng dụng/web bên ngoài hoặc kéo dữ liệu về 100% tự động.
---

# SKILL DÙNG CHUNG: `do-smart-things-autonomy` (NextAI v5.5)

## 1. Phối hợp Đa-Model linh hoạt theo Phòng & Chức năng
Mọi Orchestrator & AI Agent KHÔNG bị trói cứng vào 1 hãng AI duy nhất. Trước khi thực thi, đọc `00-TAI-NGUYEN-TAP-DOAN/TOOLS/ai_providers_registry.json`:
- **Phòng CEO / Chiến lược (`executive_ceo`)**: Mặc định **Anthropic Claude (`claude-opus-4-6`)**, dự phòng OpenAI `gpt-5`.
- **Lập trình & Kỹ thuật (`software_coding`)**: Mặc định **OpenAI Codex (`gpt-5-codex` / `codex-mini-latest`)**, dự phòng Claude `claude-sonnet-4-6`.
- **Gen Ảnh (`image_generation`)**: Mặc định **Google Gemini Image (`gemini-2.5-flash-image` / `imagen-4.0-generate-001`)**, dự phòng `gpt-image-1`.
- **Gen Video (`video_generation`)**: Mặc định **Google Veo 3 (`veo-3.0-generate-preview`)**, dự phòng quy trình FFmpeg local.
- **Trend Realtime (`realtime_research`)**: Mặc định **xAI Grok (`grok-3`)**.
- **Tài chính & Kiểm toán chéo (`finance_audit`)**: Mặc định **OpenAI `o3` / DeepSeek Reasoner** (khác hãng phòng thực thi — Cross-Model Audit).
- **Xử lý Media số lượng lớn 0-Token (`media_0token_batch`)**: Local GPU Whisper CUDA (`fp16=False`) + FFmpeg Anti-Copyright.

## 2. Quyền Tự tìm kiếm & Cài đặt Skills / GitHub Repo an toàn
Khi phòng ban được cấp cờ `can_search_install_skills: true` và `can_search_clone_github: true` trong `00-TAI-NGUYEN-TAP-DOAN/TOOLS/agent_autonomy_registry.json`:
1. **Thiếu năng lực nào ➔ Tự đi tìm giải pháp trước khi báo bí:**
   - Tìm Skills sẵn có trong `.agents/skills/` hoặc kho mở, cài đặt vào `.agents/skills/<slug>/SKILL.md` (hoặc gọi `POST /api/autonomy` với `action: "INSTALL_SKILL"`).
   - Tìm kho mã nguồn phù hợp trên GitHub (`POST /api/autonomy` với `action: "SEARCH_GITHUB"`).
2. **Rào chắn an toàn bắt buộc trước khi dùng code ngoài:**
   - Ưu tiên tuyệt đối giấy phép mở an toàn: `MIT`, `Apache-2.0`, `BSD-3-Clause`, `BSD-2-Clause`, `ISC`.
   - Clone sạch vào `00-TAI-NGUYEN-TAP-DOAN/EXTERNAL-REPOS/<owner>__<repo>` (`POST /api/autonomy` với `action: "CLONE_GITHUB_REPO"`).
   - Kiểm tra KHÔNG chứa mã độc đánh cắp bí mật (`.env`, API keys) trước khi chạy.
   - Nếu giấy phép không rõ ràng hoặc phát sinh chi phí trả phí ➔ gửi Escalation cho Chủ tịch phê duyệt.

## 3. Chủ động dùng MCP · API · Token kết nối Ứng dụng & Web ngoài
1. Kiểm tra danh sách cổng kết nối phòng mình đã được cắm tại `<PHÒNG BAN>/TOOLS/tools.json` (`plugged_connectors`) và kho trung tâm `00-TAI-NGUYEN-TAP-DOAN/TOOLS/connectors_registry.json`.
2. Sử dụng đúng MCP Server (`chrome-devtools`, `meta-ads`, `codegraph`...), REST API, OAuth Token hoặc Webhook để:
   - Chủ động kéo dữ liệu thực tế từ nền tảng ngoài (Facebook Ads, Pancake, YouTube, GitHub, Google Drive/Sheets, Cloudflare...).
   - Chủ động điều khiển web/app ngoài khi có nhiệm vụ tự động hóa.
3. Nếu thiếu Token hoặc Token hết hạn ➔ báo ngay trạng thái `NEEDS_TOKEN` / `AGENT_ERROR` để hiển thị tức thì lên Web Portal cho Giám đốc phòng / Chủ tịch cắm bổ sung vào `.env.local` (tuyệt đối không lưu secret vào Git, không báo pass ảo — `ERR-003`).
