# GitHub Copilot & Multi-Model Agent Instructions — NextAI Group OS v5.7

This workspace follows centralized hard governance at [Rule_for_Agents/00_INDEX_READ_FIRST.md](../Rule_for_Agents/00_INDEX_READ_FIRST.md) and [AGENTS.md](../AGENTS.md) shared across Claude, OpenAI/Codex, Google Gemini/Veo 3, DeepSeek, Muse, Grok, Qwen, and Local agents.

- **MANDATORY READ FIRST:** Read `Rule_for_Agents/00_INDEX_READ_FIRST.md`, `01_CORPORATE_HARD_RULES.md`, `02_DO_NOT_DO_RED_LINES.md` (15 red lines), `03_FILE_NAMING_HARD_RULE.md`, `04_POST_TASK_MANDATORY_PROTOCOL.md`, and your department rule in `Rule_for_Agents/departments/` before executing any task.
- **HARD OUTPUT FILENAME RULE:** `<TenFileHoacBaoCao>_<TenAgent>_PHONG-<XXX>_<DD_MM_YYYY>.<ext>`.
- **MANDATORY POST-TASK PROTOCOL (6 ITEMS):** After every task, record `Log`, `Task`, `Memory`, `Error`, `Distill Error`, and `Lesson Learned` via `python Rule_for_Agents/validators/agent_rule_enforcer.py record-done` or `POST /api/rules`.
- Respect Department Orchestrator `owns` boundaries (`department.manifest.json`), `CT-01`..`CT-08` contracts, and HR (`orch-nhan-su`) staffing requisitions.
