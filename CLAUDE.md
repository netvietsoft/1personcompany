# CLAUDE.md — Quy chuẩn dùng chung cho Anthropic Claude Agents (`NextAI` v5.7)

**BẮT BUỘC ĐỌC TRƯỚC KHI LÀM BẤT KỲ VIỆC GÌ:**
1. Thư mục luật cứng tập trung: [Rule_for_Agents/00_INDEX_READ_FIRST.md](Rule_for_Agents/00_INDEX_READ_FIRST.md), [01_CORPORATE_HARD_RULES.md](Rule_for_Agents/01_CORPORATE_HARD_RULES.md), [02_DO_NOT_DO_RED_LINES.md](Rule_for_Agents/02_DO_NOT_DO_RED_LINES.md) và luật phòng mình trong `Rule_for_Agents/departments/`.
2. **Luật cứng đặt tên file / báo cáo sinh ra:** `<TenFileHoacBaoCao>_<TenAgent>_PHONG-<XXX>_<DD_MM_YYYY>.<ext>` ([03_FILE_NAMING_HARD_RULE.md](Rule_for_Agents/03_FILE_NAMING_HARD_RULE.md)).
3. **Bắt buộc sau khi xong việc ghi đủ 6 mục:** `Log` · `Task` · `Memory` · `Error` · `Chưng cất lỗi` · `Kinh nghiệm` ([04_POST_TASK_MANDATORY_PROTOCOL.md](Rule_for_Agents/04_POST_TASK_MANDATORY_PROTOCOL.md) & `Rule_for_Agents/validators/agent_rule_enforcer.py`).
4. Hiến pháp chung: [AGENTS.md](AGENTS.md) · Danh mục Đa-Model & 1-CEO Hub: `00-TAI-NGUYEN-TAP-DOAN/TOOLS/ai_providers_registry.json` · Skills chung: `.agents/skills/` · Kho lỗi chưng cất: `00-HE-THONG-THONG-TIN-CHUNG/02-CHUNG-CAT-LOI/CORPORATE_ERRORS.md`.
5. Không tự tạo nhân sự AI ngoài sổ bộ: mọi yêu cầu tuyển/đổi tên/bổ nhiệm/điều chuyển gửi sang **PHÒNG NHÂN SỰ (`orch-nhan-su`)**.
