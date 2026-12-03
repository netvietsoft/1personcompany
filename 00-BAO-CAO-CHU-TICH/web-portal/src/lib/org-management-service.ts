import fs from "fs";
import path from "path";
import {
  getCompanyConfig,
  getGroupRoot,
  readJsonSafe,
  writeJsonSafe,
} from "./corp-service";
import { getPool, probeMySql } from "./db";
import { slugifyVietnamese } from "./seo-routes";
import { appendAgentDeliveryToChat } from "./ceo-chat-service";

export interface OrgDirectorInput {
  agent_id?: string;
  employee_code?: string;
  display_name: string;
  job_title: string;
  authority: string;
  duties: string;
  skills: string[];
  ai_provider?: string;
  ai_model?: string;
}

export interface OrgEmployeeInput {
  agent_id?: string;
  employee_code?: string;
  display_name: string;
  job_title: string;
  team?: string;
  functions: string;
  duties: string;
  skills: string[];
  ai_provider?: string;
  ai_model?: string;
}

export interface OfficeDepartmentInput {
  id?: string;
  name: string;
  code: string;
  description: string;
  reports_to?: string;
  tier?: string;
  zone_color?: string;
  director: OrgDirectorInput;
  employees: OrgEmployeeInput[];
}

export interface OfficeDepartmentView {
  id: string;
  code: string;
  name: string;
  path: string;
  parent_id: string;
  tier: string;
  reports_to: string;
  description: string;
  zone_color: string;
  is_core_protected: boolean;
  folder_exists: boolean;
  business_data_in: string;
  business_data_out: string;
  rule_file_rel: string;
  director: OrgDirectorInput & { work_status?: string };
  employees: Array<OrgEmployeeInput & { work_status?: string }>;
  teams_summary?: Array<{ team: string; count: number }>;
  total_staff: number;
  updated_at: string;
}

export interface OrgSyncReceipt {
  action: "CREATE" | "UPDATE" | "DELETE";
  department_id: string;
  department_name: string;
  department_code: string;
  folder_path: string;
  folders_synced: string[];
  files_synced: string[];
  hr_agents_registered: Array<{ employee_code: string; display_name: string; role: string }>;
  declared_to_ceo: boolean;
  broadcast_departments_count: number;
  contracts_updated: boolean;
  db_sync: {
    mode: "MYSQL_LIVE" | "JSON_FALLBACK";
    synced: boolean;
    detail: string;
  };
  timestamp: string;
}

const CORE_PROTECTED_IDS = new Set([
  "orch-vp-chu-tich",
  "orch-ceo",
  "orch-ban-giam-sat",
  "orch-nhan-su",
]);

const ZONE_PALETTE = [
  "#0284c7",
  "#0d9488",
  "#4f46e5",
  "#059669",
  "#d97706",
  "#7c3aed",
  "#2563eb",
  "#e11d48",
];

function nowStr(): string {
  const d = new Date();
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
}

function normalizeSkills(val: unknown): string[] {
  if (Array.isArray(val)) {
    return val.map((x) => String(x || "").trim()).filter(Boolean);
  }
  if (typeof val === "string") {
    return val
      .split(/[,;\n]+/)
      .map((x) => x.trim())
      .filter(Boolean);
  }
  return [];
}

function sanitizeWindowsFolderName(name: string): string {
  return (name || "")
    .replace(/[<>:"/\\|?*]+/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 90);
}

function getConfigPath(): string {
  return path.join(getGroupRoot(), "00-HE-THONG-THONG-TIN-CHUNG", "01-DINH-HUONG-TAM-NHIN", "company.config.json");
}

function getHrRosterPath(): string {
  return path.join(getGroupRoot(), "TỔNG GIÁM ĐỐC (CEO)", "PHÒNG NHÂN SỰ", "SAN-PHAM", "HR_AGENT_ROSTER_MASTER.json");
}

function getContractsPath(): string {
  return path.join(getGroupRoot(), "00-HE-THONG-THONG-TIN-CHUNG", "05-LIEN-THONG-LIEN-PHONG", "INTER_DEPARTMENT_CONTRACTS.json");
}

function getScopePolicyPath(): string {
  return path.join(getGroupRoot(), "BUSINESS DATA", "ai_data_scope_policy.json");
}

function getCorporateMemoryPath(): string {
  return path.join(getGroupRoot(), "00-HE-THONG-THONG-TIN-CHUNG", "06-KY-UC-VA-KINH-NGHIEM", "CORPORATE_MEMORY.jsonl");
}

function getExecReportPath(): string {
  return path.join(getGroupRoot(), "00-BAO-CAO-CHU-TICH", "EXECUTIVE_REPORT_CHAIRMAN.json");
}

function getActivityLogPath(): string {
  return path.join(getGroupRoot(), "00-BAO-CAO-CHU-TICH", "ACTION_ACTIVITY_LOG.json");
}

function nextEmployeeCode(existingAgents: any[], reserved: Set<string>): string {
  let maxNum = 0;
  for (const a of existingAgents) {
    const m = String(a.employee_code || "").match(/NV-AI-(\d+)/i);
    if (m) maxNum = Math.max(maxNum, Number(m[1]));
  }
  for (const code of reserved) {
    const m = code.match(/NV-AI-(\d+)/i);
    if (m) maxNum = Math.max(maxNum, Number(m[1]));
  }
  const next = maxNum + 1;
  const formatted = `NV-AI-${String(next).padStart(3, "0")}`;
  reserved.add(formatted);
  return formatted;
}

function computeZoneCoord(index: number): { x: number; z: number; color: string } {
  const col = index % 4;
  const row = Math.floor(index / 4);
  const x = -18 + col * 12;
  const z = -12 + row * 10;
  return { x, z, color: ZONE_PALETTE[index % ZONE_PALETTE.length] };
}

function normalizeAsciiSlug(text: string): string {
  return String(text || "")
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/đ/g, "d")
    .replace(/Đ/g, "D")
    .toUpperCase()
    .replace(/[^A-Z0-9]+/g, "_")
    .replace(/^_+|_+$/g, "");
}

/**
 * v2.5 Fix (P2 Canonical Rule Preservation):
 * Resolve existing canonical department rule file (e.g. `Rule_for_Agents/departments/04_PHONG_MARKETING_RULES.md`
 * or `09_PHONG_MARKETING_RULES.md`) instead of fabricating a duplicate `PHONG_MKT_RULES.md` and changing links!
 */
function resolveCanonicalDepartmentRuleRelPath(
  root: string,
  deptCode: string,
  deptName: string,
  prevManifest: Record<string, any>,
  existingAgentsMd: string
): { ruleFileRel: string; isExistingCanonical: boolean } {
  const safeCheck = (rel: string): string | null => {
    const clean = String(rel || "").trim().replace(/\\/g, "/");
    if (!/^Rule_for_Agents\/departments\/[A-Za-z0-9_.-]+\.md$/i.test(clean)) return null;
    if (fs.existsSync(path.join(root, clean))) return clean;
    return null;
  };

  // 1. Explicit rule_file recorded in department.manifest.json
  const fromManifest = safeCheck(prevManifest?.rule_file || "");
  if (fromManifest) return { ruleFileRel: fromManifest, isExistingCanonical: true };

  // 2. Existing canonical link inside current AGENTS.md
  const linkMatches = Array.from(
    String(existingAgentsMd || "").matchAll(/Rule_for_Agents\/departments\/([A-Za-z0-9_.-]+\.md)/gi)
  );
  for (const m of linkMatches) {
    const found = safeCheck(`Rule_for_Agents/departments/${m[1]}`);
    if (found) return { ruleFileRel: found, isExistingCanonical: true };
  }

  // 3. Scan Rule_for_Agents/departments/ for an existing numbered canonical rule matching this department
  const rulesDir = path.join(root, "Rule_for_Agents", "departments");
  if (fs.existsSync(rulesDir)) {
    try {
      const files = fs.readdirSync(rulesDir).filter((f) => /\.md$/i.test(f)).sort();
      const codeUpper = normalizeAsciiSlug(deptCode);
      const nameTokens = normalizeAsciiSlug(deptName)
        .split("_")
        .filter((t) => t.length >= 3 && !["PHONG", "BAN", "KHOI", "CONG", "TY", "VA"].includes(t));
      const numberedFiles = files.filter((f) => /^\d+_/.test(f));
      const searchPool = [...numberedFiles, ...files.filter((f) => !/^\d+_/.test(f))];

      for (const f of searchPool) {
        const up = f.toUpperCase();
        if (codeUpper && (up.includes(`PHONG_${codeUpper}_RULES`) || up.includes(`_${codeUpper}_RULES`))) {
          return { ruleFileRel: `Rule_for_Agents/departments/${f}`, isExistingCanonical: true };
        }
        if (nameTokens.length > 0 && nameTokens.some((tok) => up.includes(`_${tok}_`) || up.includes(`PHONG_${tok}`))) {
          return { ruleFileRel: `Rule_for_Agents/departments/${f}`, isExistingCanonical: true };
        }
      }
    } catch {}
  }

  return {
    ruleFileRel: `Rule_for_Agents/departments/PHONG_${deptCode}_RULES.md`,
    isExistingCanonical: false,
  };
}

function formatTeamMemberBullet(e: OrgEmployeeInput): string {
  const codePart = `\`${e.employee_code || "NV-AI"}\`${e.agent_id ? ` · \`${e.agent_id}\`` : ""}`;
  const modelPart = `\`${e.ai_provider || "google"}/${e.ai_model || "gemini-2.5-flash"}\``;
  const dutyText = (e.duties || e.functions || "Thực thi tác vụ chuyên môn theo phân công.").trim();
  return `- **${e.display_name}** (${codePart}) — *${e.job_title}* [${modelPart}]: ${dutyText}`;
}

/**
 * v2.5 Fix (P2 Governance Preservation on Department Save):
 * Updates roster / director / headcount inside `AGENTS.md` while strictly preserving:
 * - Existing canonical rule file links (`04_PHONG_MARKETING_RULES.md`, etc.)
 * - Custom governance sections (5-team missions/SLAs, Watchdog 60-min mechanism, approval mandates, custom SOPs)
 */
function syncDepartmentAgentsMd(opts: {
  existingMd: string;
  deptName: string;
  deptCode: string;
  description: string;
  director: OrgDirectorInput;
  employees: OrgEmployeeInput[];
  ruleFileRel: string;
  teamsStructure?: Array<{ id?: string; name?: string; role_summary?: string; sla?: string; lead_agent_id?: string }>;
}): string {
  const { existingMd, deptName, deptCode, description, director, employees, ruleFileRel, teamsStructure } = opts;
  const trimmedExisting = String(existingMd || "").trim();

  // If no existing AGENTS.md, generate a clean initial charter
  if (!trimmedExisting) {
    return buildDepartmentAgentsMd(deptName, deptCode, description, director, employees, ruleFileRel);
  }

  // Case 1: Explicit managed roster markers present -> replace ONLY inside markers
  const startMarker = "<!-- NEXTAI_ROSTER_START -->";
  const endMarker = "<!-- NEXTAI_ROSTER_END -->";
  const sIdx = trimmedExisting.indexOf(startMarker);
  const eIdx = trimmedExisting.indexOf(endMarker);
  if (sIdx !== -1 && eIdx !== -1 && eIdx > sIdx) {
    const innerRoster = buildDepartmentAgentsMd(deptName, deptCode, description, director, employees, ruleFileRel);
    return (
      trimmedExisting.slice(0, sIdx + startMarker.length) +
      "\n" +
      innerRoster +
      "\n" +
      trimmedExisting.slice(eIdx)
    );
  }

  // Case 2: Split existing AGENTS.md into header + top-level `## ` sections so ALL custom governance sections stay verbatim!
  const lines = trimmedExisting.split(/\r?\n/);
  const headerLines: string[] = [];
  const sections: Array<{ heading: string; body: string[] }> = [];
  let curSec: { heading: string; body: string[] } | null = null;

  for (const line of lines) {
    if (/^##\s+/.test(line)) {
      curSec = { heading: line, body: [] };
      sections.push(curSec);
    } else if (curSec) {
      curSec.body.push(line);
    } else {
      headerLines.push(line);
    }
  }

  const totalStaff = employees.length + 1;
  const ts = nowStr();
  const updatedHeader = headerLines.map((line) => {
    let out = line;
    if (/\*\*Cập nhật cơ cấu:\*\*/i.test(out)) {
      out = out.replace(/(\*\*Cập nhật cơ cấu:\*\*\s*)[^·\n]+/i, `$1${ts} `);
    }
    if (/\*\*Tổng biên chế:\*\*/i.test(out)) {
      out = out.replace(/(\*\*Tổng biên chế:\*\*\s*)\d+(\s*AI Agents)/i, `$1${totalStaff}$2`);
    }
    if (/^>\s*Cập nhật tự động bởi Hệ thống Quản lý Khối Văn phòng lúc/i.test(out)) {
      out = `> Cập nhật tự động bởi Hệ thống Quản lý Khối Văn phòng lúc ${ts}`;
    }
    return out;
  });

  const teamsStructList = Array.isArray(teamsStructure) ? teamsStructure : [];
  const hasRichTeams =
    teamsStructList.length > 0 ||
    sections.some((s) => s.body.some((b) => /^###\s+/.test(b)));

  const rebuiltSections: string[] = [];
  for (const sec of sections) {
    const h = sec.heading;

    // 1. Update Director section while keeping custom role prose if present
    if (/ban chỉ huy|giám đốc phòng/i.test(h)) {
      const hasCompactFormat = sec.body.some((l) => /^- \*\*.+\*\* \(`NV-AI/i.test(l));
      if (hasCompactFormat) {
        const preservedCustomLines = sec.body.filter(
          (l) => !/^- \*\*.+\*\* \(`NV-AI/i.test(l) && !/^- \*\*Model AI:\*\*/i.test(l)
        );
        const dirLine = `- **${director.display_name}** (\`${director.employee_code || "NV-AI"}\`${director.agent_id ? ` · \`${director.agent_id}\`` : ""}) — *${director.job_title}*`;
        const modelLine = `- **Model AI:** \`${director.ai_provider || "openai"}/${director.ai_model || "gpt-5"}\``;
        const bodyOut = [dirLine, ...preservedCustomLines.filter((l) => l.trim() !== ""), modelLine];
        rebuiltSections.push([h, ...bodyOut].join("\n"));
      } else {
        rebuiltSections.push(
          [
            h,
            `- **Họ tên & Mã nhân sự:** ${director.display_name} (\`${director.employee_code || "NV-AI"}\`)`,
            `- **Chức vụ:** ${director.job_title}`,
            `- **Quyền hạn:** ${director.authority || "Điều phối toàn bộ nhân sự phòng, phê duyệt báo cáo gửi CEO/Chủ tịch."}`,
            `- **Nhiệm vụ:** ${director.duties || "Nhận lệnh từ CEO/Chủ tịch, phân rã đầu việc cho nhân viên và kiểm soát chất lượng."}`,
            `- **Kỹ năng lõi:** ${director.skills.join(", ") || "Quản trị phòng ban, điều phối AI Agents, kiểm soát KPI"}`,
            `- **AI Model:** \`${director.ai_provider || "openai"}\` / \`${director.ai_model || "gpt-5.4"}\``,
          ].join("\n")
        );
      }
      continue;
    }

    // 2. Update Team Structure / Staff Roster section while preserving each team's Sứ mệnh & SLA metadata!
    if (/cơ cấu.*nhóm|danh sách nhân viên/i.test(h)) {
      if (hasRichTeams) {
        // Parse existing ### team meta (Sứ mệnh, SLA, etc.) keyed by normalized team name
        const existingTeamMeta = new Map<string, { title: string; metaLines: string[] }>();
        const orderedTeamKeys: string[] = [];
        let curTeamKey = "";
        for (const bl of sec.body) {
          const m = bl.match(/^###\s+(?:\d+\.\d+\.\s+)?(.+?)(?:\s*\(\d+\s*nhân sự\))?\s*$/i);
          if (m) {
            const cleanTitle = m[1].trim();
            curTeamKey = cleanTitle.toLowerCase();
            if (!existingTeamMeta.has(curTeamKey)) {
              existingTeamMeta.set(curTeamKey, { title: cleanTitle, metaLines: [] });
              orderedTeamKeys.push(curTeamKey);
            }
          } else if (curTeamKey) {
            const trimmedBl = bl.trim();
            const isMemberBullet = /^- \*\*.+\*\* \(`NV-AI[^`]*`(?: · `[^`]+`)?\) — \*.+\*/i.test(trimmedBl);
            // V25-LOW-04: Preserve ALL custom team-level governance notes/bullets (not just Sứ mệnh/SLA!)
            if (trimmedBl !== "" && !isMemberBullet) {
              existingTeamMeta.get(curTeamKey)!.metaLines.push(bl);
            }
          }
        }

        // Group employees by team preserving order from existingMd -> teamsStructure -> remaining teams
        const byTeam = new Map<string, { title: string; members: OrgEmployeeInput[] }>();
        for (const k of orderedTeamKeys) {
          byTeam.set(k, { title: existingTeamMeta.get(k)!.title, members: [] });
        }
        for (const t of teamsStructList) {
          const tName = String(t.name || "").trim();
          if (!tName || /ban chỉ huy/i.test(tName)) continue;
          const k = tName.toLowerCase();
          if (!byTeam.has(k)) byTeam.set(k, { title: tName, members: [] });
        }
        for (const emp of employees) {
          const tName = String(emp.team || deptName).trim() || deptName;
          const k = tName.toLowerCase();
          if (!byTeam.has(k)) byTeam.set(k, { title: tName, members: [] });
          byTeam.get(k)!.members.push(emp);
        }

        const outLines: string[] = [h, ""];
        let subIdx = 0;
        for (const [k, grp] of byTeam.entries()) {
          if (grp.members.length === 0 && !existingTeamMeta.has(k)) continue;
          subIdx += 1;
          outLines.push(`### 2.${subIdx}. ${grp.title} (${grp.members.length} nhân sự)`);
          const savedMeta = existingTeamMeta.get(k)?.metaLines || [];
          if (savedMeta.length > 0) {
            outLines.push(...savedMeta);
          } else {
            const def = teamsStructList.find((t) => String(t.name || "").trim().toLowerCase() === k);
            if (def?.role_summary) outLines.push(`- **Sứ mệnh:** ${def.role_summary}`);
            if (def?.sla) outLines.push(`- **SLA / Nhịp chạy:** ${def.sla}`);
          }
          for (const emp of grp.members) {
            outLines.push(formatTeamMemberBullet(emp));
          }
          outLines.push("");
        }
        rebuiltSections.push(outLines.join("\n").trimEnd());
      } else {
        const empLines =
          employees.length === 0
            ? "- (Chưa có nhân viên bổ sung — Giám đốc phòng trực tiếp điều phối.)"
            : employees
                .map(
                  (e, idx) =>
                    `${idx + 1}. **${e.display_name}** (\`${e.employee_code || "NV-AI"}\`) — *${e.job_title}*\n` +
                    `   - **Chức năng:** ${e.functions || "Chuyên trách tác vụ phòng ban"}\n` +
                    `   - **Nhiệm vụ:** ${e.duties || "Thực thi đúng deadline & báo cáo chuẩn 6 hạng mục"}\n` +
                    `   - **Kỹ năng:** ${e.skills.join(", ") || "Phân tích, tổng hợp, báo cáo"}\n` +
                    `   - **AI Model:** \`${e.ai_provider || "google"}\` / \`${e.ai_model || "gemini-2.5-flash"}\``
                )
                .join("\n");
        const updatedHeading = h.replace(/\(\d+\)/, `(${employees.length})`);
        rebuiltSections.push([updatedHeading, empLines].join("\n"));
      }
      continue;
    }

    // 3. Preserve EVERY OTHER section (Watchdog 60-min mechanism, approval mandates, custom SOPs, rules) 100% VERBATIM!
    rebuiltSections.push([h, ...sec.body].join("\n").trimEnd());
  }

  return [updatedHeader.join("\n").trimEnd(), "", ...rebuiltSections.flatMap((s) => [s, ""])].join("\n").trimEnd() + "\n";
}

function buildDepartmentAgentsMd(
  deptName: string,
  deptCode: string,
  description: string,
  director: OrgDirectorInput,
  employees: OrgEmployeeInput[],
  ruleFileRel: string
): string {
  const empLines =
    employees.length === 0
      ? "- (Chưa có nhân viên bổ sung — Giám đốc phòng trực tiếp điều phối.)"
      : employees
          .map(
            (e, idx) =>
              `${idx + 1}. **${e.display_name}** (\`${e.employee_code || "NV-AI"}\`) — *${e.job_title}*\n` +
              `   - **Chức năng:** ${e.functions || "Chuyên trách tác vụ phòng ban"}\n` +
              `   - **Nhiệm vụ:** ${e.duties || "Thực thi đúng deadline & báo cáo chuẩn 6 hạng mục"}\n` +
              `   - **Kỹ năng:** ${e.skills.join(", ") || "Phân tích, tổng hợp, báo cáo"}\n` +
              `   - **AI Model:** \`${e.ai_provider || "google"}\` / \`${e.ai_model || "gemini-2.5-flash"}\``
          )
          .join("\n");

  return [
    `# ${deptName} (\`PHONG-${deptCode}\`) — Hiến Chương & Nhân Sự AI`,
    ``,
    `> Cập nhật tự động bởi Hệ thống Quản lý Khối Văn phòng lúc ${nowStr()}`,
    ``,
    `## 1. Mô tả & Sứ mệnh Phòng ban`,
    description || `Đơn vị chức năng ${deptName}, trực thuộc Tổng Giám Đốc (CEO).`,
    ``,
    `## 2. Giám đốc Phòng (Orchestrator trưởng)`,
    `- **Họ tên & Mã nhân sự:** ${director.display_name} (\`${director.employee_code || "NV-AI"}\`)`,
    `- **Chức vụ:** ${director.job_title}`,
    `- **Quyền hạn:** ${director.authority || "Điều phối toàn bộ nhân sự phòng, phê duyệt báo cáo gửi CEO/Chủ tịch."}`,
    `- **Nhiệm vụ:** ${director.duties || "Nhận lệnh từ CEO/Chủ tịch, phân rã đầu việc cho nhân viên và kiểm soát chất lượng."}`,
    `- **Kỹ năng lõi:** ${director.skills.join(", ") || "Quản trị phòng ban, điều phối AI Agents, kiểm soát KPI"}`,
    `- **AI Model:** \`${director.ai_provider || "openai"}\` / \`${director.ai_model || "gpt-5.4"}\``,
    ``,
    `## 3. Danh sách Nhân viên AI trong Phòng (${employees.length})`,
    empLines,
    ``,
    `## 4. Luật cứng & Đường dẫn vận hành`,
    `- Tuân thủ 100% \`AGENTS.md\` gốc Tập đoàn và bộ luật phòng tại \`${ruleFileRel}\`.`,
    `- Mọi báo cáo xuất ra tuân thủ quy tắc đặt tên: \`<TenBaoCao>_<TenAgent>_PHONG-${deptCode}_<DD_MM_YYYY>.<ext>\`.`,
    `- Sau khi hoàn thành tác vụ, ghi đủ 6 hạng mục hậu kiểm vào \`BAO-CAO/POST_TASK_LOGS.jsonl\`.`,
  ].join("\n");
}

function buildDepartmentRuleMd(
  deptName: string,
  deptCode: string,
  deptPath: string,
  description: string,
  director: OrgDirectorInput,
  employees: OrgEmployeeInput[]
): string {
  return [
    `# LUẬT CỨNG PHÒNG BAN: ${deptName} (PHONG-${deptCode})`,
    ``,
    `- **Đường dẫn sở hữu (\`owns\`):** \`${deptPath}/\``,
    `- **Giám đốc phòng:** ${director.display_name} (${director.employee_code || "NV-AI"}) — ${director.job_title}`,
    `- **Quyền hạn Giám đốc:** ${director.authority}`,
    `- **Mô tả chức năng:** ${description}`,
    ``,
    `## Nguyên tắc bắt buộc`,
    `1. Chỉ ghi/sửa tệp trong thư mục sở hữu \`${deptPath}/\` và thư mục đầu ra \`BUSINESS DATA/OUT/\`.`,
    `2. Tuyệt đối KHÔNG ghi đè/xóa tệp gốc trong \`BUSINESS DATA/IN/\` (Luật CT-09).`,
    `3. Đặt tên tệp báo cáo chuẩn: \`<TenBaoCao>_<TenAgent>_PHONG-${deptCode}_<DD_MM_YYYY>.<ext>\`.`,
    `4. Sau mỗi lệnh giao việc từ Chủ tịch / CEO: thực thi NGAY LẬP TỨC, không hẹn ngày sau, xuất đầy đủ báo cáo & ghi đủ 6 hạng mục hậu kiểm.`,
    ``,
    `## Biên chế nhân sự AI (${employees.length + 1} người)`,
    `- **[Giám đốc]** ${director.display_name} (${director.job_title}): ${director.duties}`,
    ...employees.map((e) => `- **[Nhân viên]** ${e.display_name} (${e.job_title}): Chức năng: ${e.functions} | Nhiệm vụ: ${e.duties}`),
  ].join("\n");
}

async function syncMySqlDepartment(
  action: "CREATE" | "UPDATE" | "DELETE",
  deptPayload: {
    id: string;
    code: string;
    name: string;
    rel_path: string;
    parent_id: string;
    tier: string;
    reports_to: string;
    mission: string;
    director_name: string;
    director_model: string;
    zone_x: number;
    zone_z: number;
    zone_color: string;
    owns: string[];
  },
  agentsPayload: any[]
): Promise<{ mode: "MYSQL_LIVE" | "JSON_FALLBACK"; synced: boolean; detail: string }> {
  const probe = await probeMySql();
  if (!probe.connected) {
    return {
      mode: "JSON_FALLBACK",
      synced: true,
      detail: `Đã đồng bộ JSON Store đầy đủ (MySQL ${probe.host}:${probe.port} đang tắt — sẽ tự đồng bộ khi bật MySQL).`,
    };
  }

  try {
    const pool = getPool();
    if (action === "DELETE") {
      await pool.query("DELETE FROM agents WHERE department_id = ?", [deptPayload.id]);
      await pool.query("DELETE FROM departments WHERE id = ?", [deptPayload.id]);
      await pool.query(
        "INSERT INTO agent_activity_logs (agent_id, employee_code, department_id, previous_status, new_status, action_note, actor) VALUES (?, ?, ?, ?, ?, ?, ?)",
        [
          `${deptPayload.id}-org`,
          deptPayload.code,
          deptPayload.id,
          "ACTIVE",
          "DELETED",
          `Giải thể phòng ban ${deptPayload.name} qua Quản lý Khối Văn phòng`,
          "Chủ tịch Tony Phạm",
        ]
      );
      return {
        mode: "MYSQL_LIVE",
        synced: true,
        detail: `Đã xóa phòng ${deptPayload.name} & toàn bộ nhân sự liên quan trên MySQL (${probe.database}).`,
      };
    }

    await pool.query(
      `INSERT INTO departments
        (id, code, name, rel_path, parent_id, tier, reports_to, status, health, mission, orchestrator_name, orchestrator_model, kpi_avg_pct, zone_x, zone_z, zone_color, owns_json)
       VALUES (?, ?, ?, ?, ?, ?, ?, 'ACTIVE', 'HEALTHY', ?, ?, ?, 80.0, ?, ?, ?, ?)
       ON DUPLICATE KEY UPDATE
        code = VALUES(code),
        name = VALUES(name),
        rel_path = VALUES(rel_path),
        tier = VALUES(tier),
        reports_to = VALUES(reports_to),
        mission = VALUES(mission),
        orchestrator_name = VALUES(orchestrator_name),
        orchestrator_model = VALUES(orchestrator_model),
        zone_x = VALUES(zone_x),
        zone_z = VALUES(zone_z),
        zone_color = VALUES(zone_color),
        owns_json = VALUES(owns_json)`,
      [
        deptPayload.id,
        deptPayload.code,
        deptPayload.name,
        deptPayload.rel_path,
        deptPayload.parent_id,
        deptPayload.tier,
        deptPayload.reports_to,
        deptPayload.mission,
        deptPayload.director_name,
        deptPayload.director_model,
        deptPayload.zone_x,
        deptPayload.zone_z,
        deptPayload.zone_color,
        JSON.stringify(deptPayload.owns),
      ]
    );

    // Replace department agents cleanly in MySQL
    const keepIds = agentsPayload.map((a) => a.id);
    if (keepIds.length > 0) {
      await pool.query(
        `DELETE FROM agents WHERE department_id = ? AND id NOT IN (${keepIds.map(() => "?").join(",")})`,
        [deptPayload.id, ...keepIds]
      );
    } else {
      await pool.query("DELETE FROM agents WHERE department_id = ?", [deptPayload.id]);
    }

    for (const a of agentsPayload) {
      await pool.query(
        `INSERT INTO agents
          (id, employee_code, department_id, display_name, codename, job_title, level, team, ai_provider, ai_model, model_tier, account_status, work_status, task_description, current_task, avatar_color, desk_x, desk_y, desk_z, desk_zone, managed_by_hr)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'ACTIVE', 'WORKING', ?, ?, ?, ?, ?, ?, ?, 'orch-nhan-su')
         ON DUPLICATE KEY UPDATE
          display_name = VALUES(display_name),
          codename = VALUES(codename),
          job_title = VALUES(job_title),
          level = VALUES(level),
          team = VALUES(team),
          ai_provider = VALUES(ai_provider),
          ai_model = VALUES(ai_model),
          task_description = VALUES(task_description),
          current_task = VALUES(current_task),
          avatar_color = VALUES(avatar_color),
          desk_x = VALUES(desk_x),
          desk_z = VALUES(desk_z),
          desk_zone = VALUES(desk_zone)`,
        [
          a.id,
          a.employee_code,
          deptPayload.id,
          a.display_name,
          a.name || a.display_name,
          a.job_title,
          a.level,
          a.team || deptPayload.name,
          a.ai_provider || "google",
          a.ai_model || "gemini-2.5-flash",
          a.model_tier || "Sonnet / Flash",
          a.task || "",
          a.current_task || a.task || "",
          a.avatar_color || deptPayload.zone_color,
          a.desk_position?.x ?? deptPayload.zone_x,
          a.desk_position?.y ?? 0,
          a.desk_position?.z ?? deptPayload.zone_z,
          a.desk_position?.zone || deptPayload.name,
        ]
      );
    }

    return {
      mode: "MYSQL_LIVE",
      synced: true,
      detail: `Đã đồng bộ phòng ${deptPayload.name} & ${agentsPayload.length} AI Agents lên MySQL (${probe.database}).`,
    };
  } catch (err: any) {
    return {
      mode: "JSON_FALLBACK",
      synced: true,
      detail: `Đã đồng bộ JSON Store (MySQL lỗi đồng bộ phụ: ${String(err?.message || err).slice(0, 90)}).`,
    };
  }
}

function broadcastOrgAnnouncement(params: {
  action: "CREATE" | "UPDATE" | "DELETE";
  deptId: string;
  deptName: string;
  deptCode: string;
  description: string;
  director?: OrgDirectorInput;
  employees?: OrgEmployeeInput[];
  cfg: Record<string, any>;
}): { broadcastCount: number; contractsUpdated: boolean; declaredToCeo: boolean } {
  const root = getGroupRoot();
  const ts = nowStr();
  const actionLabel =
    params.action === "CREATE"
      ? "THÀNH LẬP PHÒNG BAN MỚI"
      : params.action === "UPDATE"
        ? "CẬP NHẬT CƠ CẤU & NHÂN SỰ PHÒNG BAN"
        : "GIẢI THỂ / XÓA PHÒNG BAN";

  // 1. Update INTER_DEPARTMENT_CONTRACTS.json
  const contractsPath = getContractsPath();
  const contractsDoc = readJsonSafe<any>(contractsPath, { version: "5.7", contracts: [] });
  if (!Array.isArray(contractsDoc.contracts)) contractsDoc.contracts = [];
  const contractId = `CT-ORG-${params.deptCode.toUpperCase()}`;

  if (params.action === "DELETE") {
    contractsDoc.contracts = contractsDoc.contracts.filter(
      (c: any) => c.contract_id !== contractId && c.from !== params.deptId && c.to !== params.deptId
    );
  } else {
    const newContract = {
      contract_id: contractId,
      from: "orch-ceo",
      to: params.deptId,
      artifact: `Chi_dao_va_Bao_cao_${params.deptCode}`,
      description: `${params.deptName} (${params.deptCode}) — ${params.description}. Giám đốc: ${params.director?.display_name || "Giám đốc phòng"} (${params.director?.employee_code || ""}), gồm ${(params.employees?.length || 0) + 1} nhân sự AI.`,
      no_overlap_rule: `Chỉ ${params.deptName} (${params.deptId}) sở hữu thư mục phòng mình; phối hợp liên phòng qua CEO & hợp đồng ${contractId}.`,
    };
    const idx = contractsDoc.contracts.findIndex((c: any) => c.contract_id === contractId);
    if (idx >= 0) contractsDoc.contracts[idx] = newContract;
    else contractsDoc.contracts.push(newContract);
  }
  contractsDoc.updated_at = ts;
  writeJsonSafe(contractsPath, contractsDoc);

  // 2. Broadcast directive to CEO & ALL OTHER departments
  const staffSummary =
    params.action === "DELETE"
      ? `Phòng ban ${params.deptName} (${params.deptCode}) đã được Chủ tịch giải thể khỏi sơ đồ tổ chức.`
      : [
          `Phòng: ${params.deptName} (${params.deptCode})`,
          `Mô tả: ${params.description}`,
          params.director
            ? `Giám đốc phòng: ${params.director.display_name} (${params.director.employee_code || "NV-AI"}) — ${params.director.job_title} | Quyền hạn: ${params.director.authority} | Nhiệm vụ: ${params.director.duties} | Kỹ năng: ${params.director.skills.join(", ")}`
            : "",
          params.employees && params.employees.length > 0
            ? `Nhân viên (${params.employees.length}): ` +
              params.employees
                .map((e) => `${e.display_name} (${e.employee_code || "NV-AI"} - ${e.job_title}: ${e.functions || e.duties})`)
                .join("; ")
            : "Nhân viên: Giám đốc phòng trực tiếp phụ trách.",
        ]
          .filter(Boolean)
          .join("\n");

  let broadcastCount = 0;
  for (const d of params.cfg.departments_registry || []) {
    if (!d.path || d.id === params.deptId) continue;
    const dirFile = path.join(root, d.path, "YEU-CAU", "directives.json");
    if (!fs.existsSync(path.join(root, d.path))) continue;
    const existing = readJsonSafe<any>(dirFile, { department_id: d.id, directives: [] });
    if (!Array.isArray(existing.directives)) existing.directives = [];
    existing.directives.unshift({
      directive_id: `ORG-SYNC-${Date.now()}-${broadcastCount + 1}`,
      from: "HỆ THỐNG QUẢN LÝ KHỐI VĂN PHÒNG (CHỦ TỊCH)",
      type: "ORG_ANNOUNCEMENT",
      org_action: params.action,
      target_department_id: params.deptId,
      target_department_name: params.deptName,
      message: `[${actionLabel}] ${staffSummary}`,
      created_at: ts,
      status: "ACKNOWLEDGED",
    });
    existing.directives = existing.directives.slice(0, 60);
    writeJsonSafe(dirFile, existing);
    broadcastCount++;
  }

  // 3. Append to CORPORATE_MEMORY.jsonl
  try {
    const memPath = getCorporateMemoryPath();
    fs.mkdirSync(path.dirname(memPath), { recursive: true });
    fs.appendFileSync(
      memPath,
      JSON.stringify({
        timestamp: ts,
        type: "ORG_STRUCTURE_CHANGE",
        action: params.action,
        department_id: params.deptId,
        department_name: params.deptName,
        department_code: params.deptCode,
        description: params.description,
        director: params.director || null,
        employees_count: params.employees?.length || 0,
        broadcast_departments_count: broadcastCount,
      }) + "\n",
      "utf-8"
    );
  } catch {}

  // 4. Append to CEO DEPARTMENT_MEMORY.md
  try {
    const ceoMem = path.join(root, "TỔNG GIÁM ĐỐC (CEO)", "BAO-CAO", "DEPARTMENT_MEMORY.md");
    fs.mkdirSync(path.dirname(ceoMem), { recursive: true });
    fs.appendFileSync(
      ceoMem,
      `\n### [${ts}] ${actionLabel}: ${params.deptName} (${params.deptCode})\n${staffSummary}\n- Đã thông báo đồng bộ tới ${broadcastCount} phòng ban liên quan & cập nhật hợp đồng liên phòng \`${contractId}\`.\n`,
      "utf-8"
    );
  } catch {}

  // 5. Declare live into CEO Chat History so CEO immediately acknowledges
  let declaredToCeo = false;
  try {
    appendAgentDeliveryToChat("chu-tich", {
      content: [
        `CEO-Hoàng Anh: Dạ thưa Chủ tịch, em đã tiếp nhận và đồng bộ tức thời lệnh **${actionLabel}** đối với **${params.deptName} (${params.deptCode})** ạ:`,
        staffSummary,
        `- Đã khai báo đầy đủ AI Agents của phòng lên sổ bộ Phòng Nhân sự (CT-08), cập nhật Hợp đồng liên phòng (\`${contractId}\`), và gửi thông báo nhận diện tới **${broadcastCount} phòng ban khác** trong Tập đoàn.`,
      ].join("\n\n"),
      brainUsed: "Org Auto-Sync · CEO Broadcast",
      speakerOverride: {
        label: "CEO - Hoàng Anh (NV-AI-007)",
        name: "Hoàng Anh",
        title: "Tổng Giám Đốc Điều Hành",
        code: "NV-AI-007",
      },
    });
    declaredToCeo = true;
  } catch {}

  // 6. Append to ACTION_ACTIVITY_LOG.json
  try {
    const actPath = getActivityLogPath();
    const actDoc = readJsonSafe<any>(actPath, { updated_at: ts, logs: [] });
    if (!Array.isArray(actDoc.logs)) actDoc.logs = [];
    actDoc.logs.unshift({
      id: `ORG-${Date.now().toString(36).toUpperCase()}`,
      timestamp: ts,
      agent_id: params.director?.agent_id || params.deptId,
      employee_code: params.director?.employee_code || params.deptCode,
      display_name: params.director?.display_name || params.deptName,
      department_id: params.deptId,
      department_name: params.deptName,
      previous_status: params.action === "CREATE" ? "NEW" : "ACTIVE",
      new_status: params.action === "DELETE" ? "DELETED" : "WORKING",
      note: `[${actionLabel}] ${params.deptName} — đồng bộ ${broadcastCount} phòng ban`,
      actor: "Chủ tịch Tony Phạm (Quản lý Khối Văn phòng)",
    });
    actDoc.logs = actDoc.logs.slice(0, 200);
    actDoc.updated_at = ts;
    writeJsonSafe(actPath, actDoc);
  } catch {}

  return { broadcastCount, contractsUpdated: true, declaredToCeo };
}

function syncExecutiveReportCounts(cfg: Record<string, any>, hrRoster: any): void {
  const execPath = getExecReportPath();
  if (!fs.existsSync(execPath)) return;
  const execDoc = readJsonSafe<any>(execPath, null);
  if (!execDoc) return;

  const agents = Array.isArray(hrRoster.agents) ? hrRoster.agents : [];
  const deptsReg = Array.isArray(cfg.departments_registry) ? cfg.departments_registry : [];
  const existingMap = new Map<string, any>(
    (Array.isArray(execDoc.departments) ? execDoc.departments : []).map((d: any) => [d.department_id, d])
  );

  execDoc.departments = deptsReg.map((d: any) => {
    const prev = existingMap.get(d.id);
    const deptAgents = agents.filter((a: any) => a.department_id === d.id);
    const working = deptAgents.filter((a: any) => (a.work_status || "WORKING") === "WORKING").length;
    if (prev) {
      return {
        ...prev,
        department_name: d.name,
        department_code: d.code,
        total_agents: deptAgents.length,
        active_agents: working,
        working_agents: working,
        resting_agents: Math.max(0, deptAgents.length - working),
      };
    }
    return {
      department_id: d.id,
      department_name: d.name,
      department_code: d.code,
      status: "ACTIVE",
      health: "HEALTHY",
      kpi_avg_pct: 80,
      total_agents: deptAgents.length,
      active_agents: working,
      working_agents: working,
      resting_agents: Math.max(0, deptAgents.length - working),
      active_directives: 0,
      deliverables_ready: 0,
      mission: d.description || "",
    };
  });

  if (execDoc.summary) {
    execDoc.summary.total_orchestrators = deptsReg.length;
    execDoc.summary.total_agents = agents.length;
    execDoc.summary.working_agents = agents.filter((a: any) => (a.work_status || "WORKING") === "WORKING").length;
    execDoc.summary.resting_agents = Math.max(0, agents.length - execDoc.summary.working_agents);
  }
  execDoc.generated_at = nowStr();
  writeJsonSafe(execPath, execDoc);
}

export function listOfficeDepartmentsWithStaff(): {
  company_name: string;
  total_departments: number;
  total_agents: number;
  departments: OfficeDepartmentView[];
} {
  const root = getGroupRoot();
  const cfg = getCompanyConfig();
  const hrRoster = readJsonSafe<any>(getHrRosterPath(), { agents: [] });
  const allAgents: any[] = Array.isArray(hrRoster.agents) ? hrRoster.agents : [];
  const scopePolicy = readJsonSafe<any>(getScopePolicyPath(), { departments: [] });
  const policyById = new Map<string, any>(
    (Array.isArray(scopePolicy.departments) ? scopePolicy.departments : []).map((p: any) => [p.department_id, p])
  );

  const departments: OfficeDepartmentView[] = (cfg.departments_registry || []).map((d: any, idx: number) => {
    const deptAbs = path.join(root, d.path || "");
    const manifestPath = path.join(deptAbs, "department.manifest.json");
    const manifest = readJsonSafe<any>(manifestPath, {});
    const hrById = new Map<string, any>(allAgents.map((a: any) => [String(a.id || ""), a]));
    const hrDeptAgents = allAgents.filter((a) => a.department_id === d.id);
    // v2.6 Fix (P2 #7): Department manifest.agents is the live authoritative membership written by HR;
    // enrich missing metadata from HR master without allowing stale HR master rows to resurrect transferred-out staff!
    const deptAgents: any[] = Array.isArray(manifest.agents)
      ? manifest.agents.map((ma: any) => {
          const hrMeta = hrById.get(String(ma.id || "")) || {};
          return {
            ...hrMeta,
            ...ma,
            department_id: d.id,
            department_name: d.name,
            department_code: d.code || ma.department_code || "",
          };
        })
      : hrDeptAgents;
    const policy = policyById.get(d.id);
    const folderSlug = policy?.folder_slug || slugifyVietnamese(d.name);

    const directorAgent =
      deptAgents.find((a) => /director|giám đốc|chủ tịch|trưởng ban|trưởng phòng|ceo|orchestrator/i.test(`${a.level || ""} ${a.job_title || ""} ${a.role || ""}`)) ||
      deptAgents[0] ||
      null;

    const employeeAgents = directorAgent ? deptAgents.filter((a) => a.id !== directorAgent.id) : [];

    const manifestOrgDir = manifest.director_profile || {};
    const manifestEmpProfiles: Record<string, any> = {};
    for (const ep of Array.isArray(manifest.employee_profiles) ? manifest.employee_profiles : []) {
      if (ep.agent_id) manifestEmpProfiles[ep.agent_id] = ep;
      if (ep.employee_code) manifestEmpProfiles[ep.employee_code] = ep;
    }

    const director: OrgDirectorInput & { work_status?: string } = directorAgent
      ? {
          agent_id: directorAgent.id,
          employee_code: directorAgent.employee_code,
          display_name: directorAgent.display_name || directorAgent.name,
          job_title: directorAgent.job_title || `Giám đốc ${d.name}`,
          authority:
            directorAgent.authority ||
            manifestOrgDir.authority ||
            `Điều phối toàn bộ hoạt động và phê duyệt báo cáo của ${d.name} gửi CEO/Chủ tịch.`,
          duties:
            directorAgent.duties ||
            manifestOrgDir.duties ||
            directorAgent.task ||
            manifest.mission ||
            `Quản lý nhân sự AI & vận hành KPI ${d.name}.`,
          skills: normalizeSkills(directorAgent.skills || manifestOrgDir.skills || ["Điều hành phòng ban", "Phân rã mục tiêu", "Kiểm soát chất lượng"]),
          ai_provider: directorAgent.ai_provider || "openai",
          ai_model: directorAgent.ai_model || "gpt-5.4",
          work_status: directorAgent.work_status || "WORKING",
        }
      : {
          display_name: manifest.orchestrator?.name || `Giám đốc ${d.name}`,
          job_title: `Giám đốc ${d.name}`,
          authority: manifestOrgDir.authority || `Điều phối toàn bộ nhân sự và đầu ra của ${d.name}.`,
          duties: manifestOrgDir.duties || manifest.mission || `Quản trị KPI và thực thi mục tiêu ${d.name}.`,
          skills: normalizeSkills(manifestOrgDir.skills || ["Điều hành", "Phân tích", "Báo cáo"]),
          ai_provider: "openai",
          ai_model: "gpt-5.4",
          work_status: "WORKING",
        };

    const employees = employeeAgents.map((ea) => {
      const mp = manifestEmpProfiles[ea.id] || manifestEmpProfiles[ea.employee_code] || {};
      return {
        agent_id: ea.id,
        employee_code: ea.employee_code,
        display_name: ea.display_name || ea.name,
        job_title: ea.job_title || ea.role || "Chuyên viên AI",
        team: ea.team || mp.team || d.name,
        functions: ea.functions || mp.functions || ea.team || `Chuyên trách mảng ${ea.role || d.name}`,
        duties: ea.duties || mp.duties || ea.task || ea.current_task || "Thực thi công việc được giao và nộp báo cáo chuẩn 6 hạng mục.",
        skills: normalizeSkills(ea.skills || mp.skills || ["Tự động hóa tác vụ", "Phân tích dữ liệu", "Báo cáo chuẩn"]),
        ai_provider: ea.ai_provider || "google",
        ai_model: ea.ai_model || "gemini-2.5-flash",
        work_status: ea.work_status || "WORKING",
      };
    });

    const teamCounter = new Map<string, number>();
    for (const emp of employees) {
      const tName = (emp.team || d.name).trim() || d.name;
      teamCounter.set(tName, (teamCounter.get(tName) || 0) + 1);
    }
    const teamsSummary = Array.from(teamCounter.entries()).map(([team, count]) => ({ team, count }));

    const existingAgentsMdForList = fs.existsSync(path.join(deptAbs, "AGENTS.md"))
      ? fs.readFileSync(path.join(deptAbs, "AGENTS.md"), "utf-8")
      : "";
    const { ruleFileRel } = resolveCanonicalDepartmentRuleRelPath(
      root,
      String(d.code || "DEPT").toUpperCase(),
      String(d.name || ""),
      manifest,
      existingAgentsMdForList
    );

    return {
      id: d.id,
      code: d.code,
      name: d.name,
      path: d.path,
      parent_id: d.parent_id || "orch-ceo",
      tier: d.tier || "PHONG-BAN-CHUC-NANG",
      reports_to: d.reports_to || "TỔNG GIÁM ĐỐC (CEO)",
      description: d.description || manifest.description || manifest.mission || `Đơn vị chức năng ${d.name}`,
      zone_color: d.zone_color || manifest.zone_color || ZONE_PALETTE[idx % ZONE_PALETTE.length],
      is_core_protected: CORE_PROTECTED_IDS.has(d.id),
      folder_exists: fs.existsSync(deptAbs),
      business_data_in: policy?.in_folder || `BUSINESS DATA/IN/${folderSlug}`,
      business_data_out: policy?.out_folder || `BUSINESS DATA/OUT/${folderSlug}`,
      rule_file_rel: ruleFileRel,
      director,
      employees,
      teams_summary: teamsSummary,
      total_staff: deptAgents.length,
      updated_at: manifest.updated_at || cfg.updated_at || "",
    };
  });

  return {
    company_name: cfg.company_name || "NextAI",
    total_departments: departments.length,
    total_agents: departments.reduce((sum, d) => sum + d.total_staff, 0),
    departments,
  };
}

export async function createOfficeDepartment(input: OfficeDepartmentInput): Promise<{
  department: OfficeDepartmentView;
  receipt: OrgSyncReceipt;
}> {
  const name = (input.name || "").trim();
  const description = (input.description || "").trim();
  if (!name) throw new Error("Vui lòng nhập Tên phòng ban.");
  if (!description) throw new Error("Vui lòng nhập Mô tả phòng ban.");
  if (!input.director?.display_name?.trim()) throw new Error("Vui lòng nhập Tên Giám đốc phòng.");

  const root = getGroupRoot();
  const cfgPath = getConfigPath();
  const cfg = getCompanyConfig();
  if (!Array.isArray(cfg.departments_registry)) cfg.departments_registry = [];

  const slugBase = slugifyVietnamese(name).replace(/^phong-/, "");
  let deptId = `orch-${slugBase || Date.now()}`;
  if (cfg.departments_registry.some((d: any) => d.id === deptId)) {
    deptId = `${deptId}-${Date.now().toString(36).slice(-3)}`;
  }

  let deptCode = (input.code || "")
    .trim()
    .toUpperCase()
    .replace(/[^A-Z0-9-]/g, "")
    .slice(0, 8);
  if (!deptCode) {
    deptCode = slugBase
      .split("-")
      .map((w) => w[0] || "")
      .join("")
      .toUpperCase()
      .slice(0, 6) || "PB";
  }
  if (cfg.departments_registry.some((d: any) => String(d.code || "").toUpperCase() === deptCode)) {
    deptCode = `${deptCode.slice(0, 5)}${cfg.departments_registry.length + 1}`;
  }

  const safeFolderName = sanitizeWindowsFolderName(name.toUpperCase());
  const relPath = `TỔNG GIÁM ĐỐC (CEO)/${safeFolderName}`;
  const deptAbs = path.join(root, relPath);
  const folderSlug = slugifyVietnamese(name);
  const ts = nowStr();
  const zone = computeZoneCoord(cfg.departments_registry.length);
  const zoneColor = input.zone_color || zone.color;

  // 1. Register HR AI Agents (Director + Employees)
  const hrPath = getHrRosterPath();
  const hrRoster = readJsonSafe<any>(hrPath, { updated_at: ts, total_agents: 0, agents: [] });
  if (!Array.isArray(hrRoster.agents)) hrRoster.agents = [];
  const reservedCodes = new Set<string>();

  const dirCode = nextEmployeeCode(hrRoster.agents, reservedCodes);
  const dirId = `agent-${deptCode.toLowerCase()}-director-${Date.now().toString(36).slice(-4)}`;
  const dirSkills = normalizeSkills(input.director.skills);
  const normalizedDirector: OrgDirectorInput = {
    agent_id: dirId,
    employee_code: dirCode,
    display_name: input.director.display_name.trim(),
    job_title: (input.director.job_title || `Giám đốc ${name}`).trim(),
    authority: (input.director.authority || `Điều hành toàn diện và phê duyệt đầu ra của ${name}`).trim(),
    duties: (input.director.duties || `Nhận lệnh từ CEO/Chủ tịch, điều phối nhân sự và kiểm soát KPI ${name}`).trim(),
    skills: dirSkills.length > 0 ? dirSkills : ["Điều hành phòng ban", "Phân rã công việc", "Kiểm soát KPI"],
    ai_provider: input.director.ai_provider || "openai",
    ai_model: input.director.ai_model || "gpt-5.4",
  };

  const normalizedEmployees: OrgEmployeeInput[] = (input.employees || [])
    .filter((e) => e && e.display_name && e.display_name.trim())
    .map((e, i) => {
      const empCode = nextEmployeeCode(hrRoster.agents, reservedCodes);
      const empSkills = normalizeSkills(e.skills);
      return {
        agent_id: `agent-${deptCode.toLowerCase()}-staff-${i + 1}-${Date.now().toString(36).slice(-3)}`,
        employee_code: empCode,
        display_name: e.display_name.trim(),
        job_title: (e.job_title || `Chuyên viên ${name}`).trim(),
        team: (e.team || name).trim() || name,
        functions: (e.functions || `Phụ trách nghiệp vụ chuyên môn ${name}`).trim(),
        duties: (e.duties || `Thực thi tác vụ đúng hạn & nộp báo cáo chuẩn 6 hạng mục`).trim(),
        skills: empSkills.length > 0 ? empSkills : ["Phân tích nghiệp vụ", "Thực thi nhanh", "Báo cáo chuẩn"],
        ai_provider: e.ai_provider || "google",
        ai_model: e.ai_model || "gemini-2.5-flash",
      };
    });

  const newHrAgents: any[] = [
    {
      id: normalizedDirector.agent_id,
      name: `${normalizedDirector.display_name} (${normalizedDirector.job_title})`,
      role: normalizedDirector.job_title,
      team: `Ban Chỉ Huy ${name}`,
      model_tier: "Opus / GPT-5.4",
      status: "ACTIVE",
      task: normalizedDirector.duties,
      employee_code: normalizedDirector.employee_code,
      display_name: normalizedDirector.display_name,
      job_title: normalizedDirector.job_title,
      level: "Director",
      authority: normalizedDirector.authority,
      duties: normalizedDirector.duties,
      skills: normalizedDirector.skills,
      ai_provider: normalizedDirector.ai_provider,
      ai_model: normalizedDirector.ai_model,
      managed_by_hr: "orch-nhan-su",
      avatar_color: zoneColor,
      work_status: "IDLE",
      current_task: `Sẵn sàng nhận lệnh điều hành ${name}`,
      last_action_at: ts,
      desk_position: { x: zone.x, y: 0, z: zone.z, zone: name },
      department_id: deptId,
      department_name: name,
      department_code: deptCode,
    },
    ...normalizedEmployees.map((emp, idx) => ({
      id: emp.agent_id,
      name: `${emp.display_name} (${emp.job_title})`,
      role: emp.job_title,
      team: emp.team || name,
      model_tier: "Sonnet / Flash",
      status: "ACTIVE",
      task: `${emp.functions} — ${emp.duties}`,
      employee_code: emp.employee_code,
      display_name: emp.display_name,
      job_title: emp.job_title,
      level: "Specialist",
      functions: emp.functions,
      duties: emp.duties,
      skills: emp.skills,
      ai_provider: emp.ai_provider,
      ai_model: emp.ai_model,
      managed_by_hr: "orch-nhan-su",
      avatar_color: zoneColor,
      work_status: "IDLE",
      current_task: "Sẵn sàng nhận lệnh",
      last_action_at: ts,
      desk_position: { x: zone.x + ((idx % 2) * 2.4 - 1.2), y: 0, z: zone.z + 2.2 + Math.floor(idx / 2) * 1.8, zone: name },
      department_id: deptId,
      department_name: name,
      department_code: deptCode,
    })),
  ];

  hrRoster.agents.push(...newHrAgents);
  hrRoster.total_agents = hrRoster.agents.length;
  hrRoster.updated_at = ts;
  hrRoster.workforce_action_summary = {
    working: hrRoster.agents.filter((a: any) => (a.work_status || "WORKING") === "WORKING").length,
    idle: hrRoster.agents.filter((a: any) => a.work_status === "IDLE").length,
    on_break: hrRoster.agents.filter((a: any) => a.work_status === "ON_BREAK").length,
    offline: hrRoster.agents.filter((a: any) => a.work_status === "OFFLINE").length,
    paused: hrRoster.agents.filter((a: any) => a.work_status === "PAUSED").length,
  };
  writeJsonSafe(hrPath, hrRoster);

  // 2. Create Corporate Directory Tree + Files + Rule + BUSINESS DATA
  const foldersSynced: string[] = [];
  const filesSynced: string[] = [];
  const subDirs = ["KPI", "YEU-CAU", "BAO-CAO", "SAN-PHAM", "TOOLS"];
  for (const sub of subDirs) {
    const absSub = path.join(deptAbs, sub);
    fs.mkdirSync(absSub, { recursive: true });
    foldersSynced.push(`${relPath}/${sub}`);
  }

  const ruleFileRel = `Rule_for_Agents/departments/PHONG_${deptCode}_RULES.md`;
  const ruleFileAbs = path.join(root, ruleFileRel);
  fs.mkdirSync(path.dirname(ruleFileAbs), { recursive: true });
  fs.writeFileSync(
    ruleFileAbs,
    buildDepartmentRuleMd(name, deptCode, relPath, description, normalizedDirector, normalizedEmployees),
    "utf-8"
  );
  filesSynced.push(ruleFileRel);

  const agentsMdAbs = path.join(deptAbs, "AGENTS.md");
  fs.writeFileSync(
    agentsMdAbs,
    buildDepartmentAgentsMd(name, deptCode, description, normalizedDirector, normalizedEmployees, ruleFileRel),
    "utf-8"
  );
  filesSynced.push(`${relPath}/AGENTS.md`);

  const manifestAbs = path.join(deptAbs, "department.manifest.json");
  writeJsonSafe(manifestAbs, {
    id: deptId,
    code: deptCode,
    name,
    description,
    mission: description,
    parent_id: "orch-ceo",
    tier: input.tier || "PHONG-BAN-CHUC-NANG",
    reports_to: input.reports_to || "TỔNG GIÁM ĐỐC (CEO)",
    zone_color: zoneColor,
    orchestrator: {
      name: `${normalizedDirector.display_name} — ${normalizedDirector.job_title}`,
      employee_code: normalizedDirector.employee_code,
      model: normalizedDirector.ai_model,
      provider: normalizedDirector.ai_provider,
    },
    director_profile: normalizedDirector,
    employee_profiles: normalizedEmployees,
    owns: [`${relPath}/`, `BUSINESS DATA/OUT/${folderSlug}/`],
    forbidden: ["BUSINESS DATA/IN/ (READ-ONLY)", "00-HE-THONG-THONG-TIN-CHUNG/ (READ-ONLY)"],
    agents: newHrAgents,
    updated_at: ts,
  });
  filesSynced.push(`${relPath}/department.manifest.json`);

  writeJsonSafe(path.join(deptAbs, "KPI", "kpi.json"), {
    department_id: deptId,
    department_name: name,
    updated_at: ts,
    kpis: [
      { id: `KPI-${deptCode}-01`, name: `Tỷ lệ hoàn thành mục tiêu đúng hạn (${name})`, target: 100, current: 80, unit: "%", status: "ON_TRACK" },
      { id: `KPI-${deptCode}-02`, name: "Tuân thủ 6 hạng mục hậu kiểm & đặt tên tệp chuẩn", target: 100, current: 100, unit: "%", status: "ON_TRACK" },
    ],
  });
  filesSynced.push(`${relPath}/KPI/kpi.json`);

  writeJsonSafe(path.join(deptAbs, "YEU-CAU", "directives.json"), {
    department_id: deptId,
    updated_at: ts,
    directives: [
      {
        directive_id: `INIT-${deptCode}-${Date.now()}`,
        from: "Chủ tịch Tony Phạm & CEO Hoàng Anh",
        type: "CHARTER_ACTIVATION",
        message: `Chính thức thành lập ${name} (${deptCode}). Giám đốc ${normalizedDirector.display_name} cùng ${normalizedEmployees.length} nhân sự AI sẵn sàng tiếp nhận yêu cầu và triển khai ngay lập tức.`,
        created_at: ts,
        status: "ACTIVE",
      },
    ],
  });
  filesSynced.push(`${relPath}/YEU-CAU/directives.json`);

  writeJsonSafe(path.join(deptAbs, "YEU-CAU", "agent_tasks.json"), {
    department_id: deptId,
    updated_at: ts,
    tasks: [],
  });
  filesSynced.push(`${relPath}/YEU-CAU/agent_tasks.json`);

  writeJsonSafe(path.join(deptAbs, "BAO-CAO", "department_report.json"), {
    department_id: deptId,
    department_name: name,
    department_code: deptCode,
    generated_at: ts,
    status: "ACTIVE",
    health: "HEALTHY",
    total_agents: newHrAgents.length,
    working_agents: newHrAgents.length,
    resting_agents: 0,
    kpi_avg_pct: 80,
    summary: `Phòng ${name} đã khởi tạo đầy đủ biên chế (${newHrAgents.length} AI Agents), thư mục & luật vận hành.`,
  });
  filesSynced.push(`${relPath}/BAO-CAO/department_report.json`);

  fs.writeFileSync(
    path.join(deptAbs, "BAO-CAO", "DEPARTMENT_MEMORY.md"),
    `# KÝ ỨC VẬN HÀNH — ${name} (${deptCode})\n\n- [${ts}] Khởi tạo phòng ban bởi Chủ tịch qua Hệ thống Quản lý Khối Văn phòng.\n- Giám đốc phòng: ${normalizedDirector.display_name} (${normalizedDirector.employee_code})\n`,
    "utf-8"
  );
  fs.writeFileSync(path.join(deptAbs, "BAO-CAO", "POST_TASK_LOGS.jsonl"), "", "utf-8");

  writeJsonSafe(path.join(deptAbs, "TOOLS", "tools.json"), {
    department_id: deptId,
    updated_at: ts,
    mcp_servers: ["chrome-devtools", "codegraph"],
    skills: normalizedDirector.skills,
  });

  // BUSINESS DATA scoped folders + ai_data_scope_policy.json
  const bizIn = `BUSINESS DATA/IN/${folderSlug}`;
  const bizInChat = `${bizIn}/tu-khung-chat`;
  const bizInUpload = `${bizIn}/upload-truc-tiep`;
  const bizOut = `BUSINESS DATA/OUT/${folderSlug}`;
  for (const rel of [bizInChat, bizInUpload, bizOut]) {
    fs.mkdirSync(path.join(root, rel), { recursive: true });
    foldersSynced.push(rel);
  }
  const scopePolicy = readJsonSafe<any>(getScopePolicyPath(), { schema_version: "2.0.0", departments: [] });
  if (!Array.isArray(scopePolicy.departments)) scopePolicy.departments = [];
  scopePolicy.departments.push({
    department_id: deptId,
    department_code: deptCode,
    department_name: name,
    folder_slug: folderSlug,
    in_folder: bizIn,
    in_chat_folder: bizInChat,
    in_upload_folder: bizInUpload,
    out_folder: bizOut,
    shared_in_mode: "INDEX_ONLY",
    chairman_in_access: false,
    allowed_sync_sources: [],
    token_budget: 1700,
    rationale: `Phân vùng dữ liệu riêng cho ${name} (${deptCode}): ${description.slice(0, 120)}`,
  });
  scopePolicy.updated_at = ts;
  writeJsonSafe(getScopePolicyPath(), scopePolicy);
  filesSynced.push("BUSINESS DATA/ai_data_scope_policy.json");

  // 3. Update company.config.json
  cfg.departments_registry.push({
    id: deptId,
    code: deptCode,
    name,
    path: relPath,
    parent_id: "orch-ceo",
    tier: input.tier || "PHONG-BAN-CHUC-NANG",
    reports_to: input.reports_to || "TỔNG GIÁM ĐỐC (CEO)",
    description,
    zone_color: zoneColor,
  });
  cfg.updated_at = ts;
  writeJsonSafe(cfgPath, cfg);
  filesSynced.push("00-HE-THONG-THONG-TIN-CHUNG/01-DINH-HUONG-TAM-NHIN/company.config.json");

  // 4. Broadcast & Declare to CEO + ALL Other Departments + Executive Report
  const broadcast = broadcastOrgAnnouncement({
    action: "CREATE",
    deptId,
    deptName: name,
    deptCode,
    description,
    director: normalizedDirector,
    employees: normalizedEmployees,
    cfg,
  });
  syncExecutiveReportCounts(cfg, hrRoster);

  // 5. Sync MySQL DB
  const dbSync = await syncMySqlDepartment(
    "CREATE",
    {
      id: deptId,
      code: deptCode,
      name,
      rel_path: relPath,
      parent_id: "orch-ceo",
      tier: input.tier || "PHONG-BAN-CHUC-NANG",
      reports_to: input.reports_to || "TỔNG GIÁM ĐỐC (CEO)",
      mission: description,
      director_name: normalizedDirector.display_name,
      director_model: normalizedDirector.ai_model || "gpt-5.4",
      zone_x: zone.x,
      zone_z: zone.z,
      zone_color: zoneColor,
      owns: [`${relPath}/`, `${bizOut}/`],
    },
    newHrAgents
  );

  const refreshed = listOfficeDepartmentsWithStaff().departments.find((d) => d.id === deptId)!;
  return {
    department: refreshed,
    receipt: {
      action: "CREATE",
      department_id: deptId,
      department_name: name,
      department_code: deptCode,
      folder_path: relPath,
      folders_synced: foldersSynced,
      files_synced: filesSynced,
      hr_agents_registered: newHrAgents.map((a) => ({
        employee_code: a.employee_code,
        display_name: a.display_name,
        role: a.job_title,
      })),
      declared_to_ceo: broadcast.declaredToCeo,
      broadcast_departments_count: broadcast.broadcastCount,
      contracts_updated: broadcast.contractsUpdated,
      db_sync: dbSync,
      timestamp: ts,
    },
  };
}

export async function updateOfficeDepartment(
  deptId: string,
  input: OfficeDepartmentInput
): Promise<{
  department: OfficeDepartmentView;
  receipt: OrgSyncReceipt;
}> {
  const root = getGroupRoot();
  const cfgPath = getConfigPath();
  const cfg = getCompanyConfig();
  if (!Array.isArray(cfg.departments_registry)) cfg.departments_registry = [];

  const idx = cfg.departments_registry.findIndex((d: any) => d.id === deptId);
  if (idx < 0) throw new Error(`Không tìm thấy phòng ban '${deptId}'.`);

  const current = cfg.departments_registry[idx];
  const name = (input.name || current.name).trim();
  const description = (input.description || current.description || "").trim();
  const deptCode = (input.code || current.code)
    .trim()
    .toUpperCase()
    .replace(/[^A-Z0-9-]/g, "")
    .slice(0, 8) || current.code;

  if (!name) throw new Error("Tên phòng ban không được để trống.");
  if (!input.director?.display_name?.trim()) throw new Error("Vui lòng nhập Tên Giám đốc phòng.");

  const ts = nowStr();
  let relPath: string = current.path;
  const foldersSynced: string[] = [];
  const filesSynced: string[] = [];

  // Safely rename folder on disk if non-core department under TỔNG GIÁM ĐỐC (CEO)/ changed name
  if (
    !CORE_PROTECTED_IDS.has(deptId) &&
    current.path.startsWith("TỔNG GIÁM ĐỐC (CEO)/") &&
    name.toUpperCase() !== String(current.name || "").toUpperCase()
  ) {
    const newFolderName = sanitizeWindowsFolderName(name.toUpperCase());
    const newRelPath = `TỔNG GIÁM ĐỐC (CEO)/${newFolderName}`;
    const oldAbs = path.join(root, current.path);
    const newAbs = path.join(root, newRelPath);
    if (oldAbs !== newAbs && fs.existsSync(oldAbs) && !fs.existsSync(newAbs)) {
      fs.renameSync(oldAbs, newAbs);
      relPath = newRelPath;
      foldersSynced.push(`Đổi tên thư mục -> ${newRelPath}`);
    }
  }

  const deptAbs = path.join(root, relPath);
  for (const sub of ["KPI", "YEU-CAU", "BAO-CAO", "SAN-PHAM", "TOOLS"]) {
    fs.mkdirSync(path.join(deptAbs, sub), { recursive: true });
  }
  foldersSynced.push(relPath);

  // Sync HR Roster (preserve existing NV-AI codes where possible, assign new for added staff, remove deleted staff)
  // v2.6 Fix (P2 #7): Cross-check ALL other departments' live manifests so saving a stale Office DTO
  // can NEVER resurrect a transferred-out agent or create duplicate agent IDs across departments!
  const manifestAbs = path.join(deptAbs, "department.manifest.json");
  const prevManifest = readJsonSafe<any>(manifestAbs, {});

  const otherManifestAgentIds = new Set<string>();
  const otherManifestEmpCodes = new Set<string>();
  const otherManifestAgents: any[] = [];
  const otherDeptsWithManifest = new Set<string>();
  for (const otherDept of cfg.departments_registry || []) {
    if (!otherDept?.id || otherDept.id === deptId || !otherDept.path) continue;
    const otherMp = path.join(root, otherDept.path, "department.manifest.json");
    const otherM = readJsonSafe<any>(otherMp, null);
    if (otherM && Array.isArray(otherM.agents)) {
      otherDeptsWithManifest.add(String(otherDept.id));
      for (const oa of otherM.agents) {
        if (oa?.id) otherManifestAgentIds.add(String(oa.id));
        if (oa?.employee_code) otherManifestEmpCodes.add(String(oa.employee_code));
        otherManifestAgents.push({
          ...oa,
          department_id: otherDept.id,
          department_name: otherDept.name,
          department_code: otherDept.code || oa?.department_code || "",
        });
      }
    }
  }

  // V26-HIGH-09: Reject stale Office save whose `director` was already transferred by HR to another department
  // (prevents clobbering an innocent remaining Specialist into the transferred director's identity!).
  if (
    (input.director.agent_id && otherManifestAgentIds.has(String(input.director.agent_id))) ||
    (input.director.employee_code && otherManifestEmpCodes.has(String(input.director.employee_code)))
  ) {
    throw new Error(
      `Giám đốc '${input.director.display_name}' (${input.director.agent_id || input.director.employee_code}) đã được Phòng Nhân sự điều chuyển sang phòng ban khác. Vui lòng tải lại dữ liệu phòng ban trước khi lưu.`
    );
  }

  const hrPath = getHrRosterPath();
  const hrRoster = readJsonSafe<any>(hrPath, { updated_at: ts, total_agents: 0, agents: [] });
  if (!Array.isArray(hrRoster.agents)) hrRoster.agents = [];

  const prevManifestAgents: any[] = Array.isArray(prevManifest.agents)
    ? prevManifest.agents.map((a: any) => ({ ...a, department_id: deptId }))
    : [];
  const existingDeptAgents =
    prevManifestAgents.length > 0
      ? prevManifestAgents
      : hrRoster.agents.filter((a: any) => a.department_id === deptId && !otherManifestAgentIds.has(String(a.id || "")));
  // V26-HIGH-09: Build `otherAgents` from authoritative other-department manifests so stale department_id NEVER persists!
  const fallbackOtherHrAgents = hrRoster.agents.filter(
    (a: any) =>
      a.department_id !== deptId &&
      !otherDeptsWithManifest.has(String(a.department_id || "")) &&
      !otherManifestAgentIds.has(String(a.id || ""))
  );
  const otherAgents = [...otherManifestAgents, ...fallbackOtherHrAgents];
  const existingById = new Map<string, any>(existingDeptAgents.map((a: any) => [a.id, a]));
  const reservedCodes = new Set<string>([
    ...otherAgents.map((a: any) => String(a.employee_code || "")).filter(Boolean),
    ...Array.from(otherManifestEmpCodes),
  ]);

  const zone = computeZoneCoord(idx);
  const zoneColor = input.zone_color || current.zone_color || zone.color;

  const prevDir =
    (input.director.agent_id && !otherManifestAgentIds.has(input.director.agent_id) && existingById.get(input.director.agent_id)) ||
    existingDeptAgents.find((a: any) => /director|giám đốc|ceo|chủ tịch|trưởng/i.test(`${a.level || ""} ${a.job_title || ""}`)) ||
    existingDeptAgents[0] ||
    null;

  const safeInputDirId =
    input.director.agent_id && !otherManifestAgentIds.has(input.director.agent_id) ? input.director.agent_id : undefined;
  const safeInputDirCode =
    input.director.employee_code && !reservedCodes.has(input.director.employee_code) ? input.director.employee_code : undefined;
  const dirCode = safeInputDirCode || prevDir?.employee_code || nextEmployeeCode(hrRoster.agents, reservedCodes);
  reservedCodes.add(dirCode);
  const dirId = safeInputDirId || prevDir?.id || `agent-${deptCode.toLowerCase()}-director-${Date.now().toString(36).slice(-4)}`;
  const dirSkills = normalizeSkills(input.director.skills);

  const normalizedDirector: OrgDirectorInput = {
    agent_id: dirId,
    employee_code: dirCode,
    display_name: input.director.display_name.trim(),
    job_title: (input.director.job_title || `Giám đốc ${name}`).trim(),
    authority: (input.director.authority || "").trim(),
    duties: (input.director.duties || "").trim(),
    skills: dirSkills,
    ai_provider: input.director.ai_provider || prevDir?.ai_provider || "openai",
    ai_model: input.director.ai_model || prevDir?.ai_model || "gpt-5.4",
  };

  const seenIncomingIds = new Set<string>([dirId]);
  const normalizedEmployees: OrgEmployeeInput[] = (input.employees || [])
    .filter((e) => {
      if (!e || !e.display_name || !e.display_name.trim()) return false;
      // Guard against resurrecting an agent that was already transferred by HR to another department!
      if (e.agent_id && otherManifestAgentIds.has(String(e.agent_id))) return false;
      if (e.employee_code && otherManifestEmpCodes.has(String(e.employee_code))) return false;
      if (e.agent_id && seenIncomingIds.has(String(e.agent_id))) return false;
      if (e.agent_id) seenIncomingIds.add(String(e.agent_id));
      return true;
    })
    .map((e, i) => {
      const prevEmp = e.agent_id ? existingById.get(e.agent_id) : null;
      const empCode =
        (e.employee_code && !reservedCodes.has(e.employee_code) ? e.employee_code : prevEmp?.employee_code) ||
        nextEmployeeCode(hrRoster.agents, reservedCodes);
      reservedCodes.add(empCode);
      const empId = e.agent_id || prevEmp?.id || `agent-${deptCode.toLowerCase()}-staff-${i + 1}-${Date.now().toString(36).slice(-3)}`;
      return {
        agent_id: empId,
        employee_code: empCode,
        display_name: e.display_name.trim(),
        job_title: (e.job_title || `Chuyên viên ${name}`).trim(),
        team: (e.team || prevEmp?.team || name).trim() || name,
        functions: (e.functions || "").trim(),
        duties: (e.duties || "").trim(),
        skills: normalizeSkills(e.skills),
        ai_provider: e.ai_provider || prevEmp?.ai_provider || "google",
        ai_model: e.ai_model || prevEmp?.ai_model || "gemini-2.5-flash",
      };
    });

  const updatedDeptAgents: any[] = [
    {
      ...(prevDir || {}),
      id: normalizedDirector.agent_id,
      name: `${normalizedDirector.display_name} (${normalizedDirector.job_title})`,
      role: normalizedDirector.job_title,
      team: prevDir?.team || `Ban Chỉ Huy ${name}`,
      model_tier: prevDir?.model_tier || "Opus / GPT-5.4",
      status: "ACTIVE",
      task: normalizedDirector.duties,
      employee_code: normalizedDirector.employee_code,
      display_name: normalizedDirector.display_name,
      job_title: normalizedDirector.job_title,
      level: prevDir?.level || "Director",
      authority: normalizedDirector.authority,
      duties: normalizedDirector.duties,
      skills: normalizedDirector.skills,
      ai_provider: normalizedDirector.ai_provider,
      ai_model: normalizedDirector.ai_model,
      managed_by_hr: "orch-nhan-su",
      avatar_color: prevDir?.avatar_color || zoneColor,
      work_status: prevDir?.work_status || "WORKING",
      current_task: normalizedDirector.duties || prevDir?.current_task || `Điều hành ${name}`,
      last_action_at: ts,
      desk_position: prevDir?.desk_position || { x: zone.x, y: 0, z: zone.z, zone: name },
      department_id: deptId,
      department_name: name,
      department_code: deptCode,
    },
    ...normalizedEmployees.map((emp, i) => {
      const prevEmp = existingById.get(emp.agent_id || "");
      return {
        ...(prevEmp || {}),
        id: emp.agent_id,
        name: `${emp.display_name} (${emp.job_title})`,
        role: emp.job_title,
        team: emp.team || prevEmp?.team || name,
        model_tier: prevEmp?.model_tier || "Sonnet / Flash",
        status: "ACTIVE",
        task: `${emp.functions} — ${emp.duties}`,
        employee_code: emp.employee_code,
        display_name: emp.display_name,
        job_title: emp.job_title,
        level: prevEmp?.level || "Specialist",
        functions: emp.functions,
        duties: emp.duties,
        skills: emp.skills,
        ai_provider: emp.ai_provider,
        ai_model: emp.ai_model,
        managed_by_hr: "orch-nhan-su",
        avatar_color: prevEmp?.avatar_color || zoneColor,
        work_status: prevEmp?.work_status || "WORKING",
        current_task: emp.duties || prevEmp?.current_task || emp.functions,
        last_action_at: ts,
        desk_position: prevEmp?.desk_position || {
          x: zone.x + ((i % 2) * 2.4 - 1.2),
          y: 0,
          z: zone.z + 2.2 + Math.floor(i / 2) * 1.8,
          zone: name,
        },
        department_id: deptId,
        department_name: name,
        department_code: deptCode,
      };
    }),
  ];

  hrRoster.agents = [...otherAgents, ...updatedDeptAgents];
  hrRoster.total_agents = hrRoster.agents.length;
  hrRoster.updated_at = ts;
  hrRoster.workforce_action_summary = {
    working: hrRoster.agents.filter((a: any) => (a.work_status || "WORKING") === "WORKING").length,
    idle: hrRoster.agents.filter((a: any) => a.work_status === "IDLE").length,
    on_break: hrRoster.agents.filter((a: any) => a.work_status === "ON_BREAK").length,
    offline: hrRoster.agents.filter((a: any) => a.work_status === "OFFLINE").length,
    paused: hrRoster.agents.filter((a: any) => a.work_status === "PAUSED").length,
  };
  writeJsonSafe(hrPath, hrRoster);

  // Update AGENTS.md, department.manifest.json, Rule file (PRESERVING canonical rule path & custom AGENTS.md governance!)
  const prevTeamsStruct: any[] = Array.isArray(prevManifest?.teams_structure) ? prevManifest.teams_structure : [];

  // V25-MED-04 + V26-MED-03: Recompute `team_id` & canonical team `name` from `teams_structure` on every agent!
  if (prevTeamsStruct.length > 0) {
    const teamDefByKey = new Map<string, { id: string; name: string }>();
    for (const t of prevTeamsStruct) {
      const tName = String(t?.name || "").trim();
      const tId = String(t?.id || "").trim();
      if (tName && tId) {
        teamDefByKey.set(tName.toLowerCase(), { id: tId, name: tName });
        teamDefByKey.set(tId.toLowerCase(), { id: tId, name: tName });
      }
    }
    for (const a of updatedDeptAgents) {
      const tKey = String(a.team || "").trim().toLowerCase();
      const matchedTeam = teamDefByKey.get(tKey);
      if (matchedTeam) {
        a.team = matchedTeam.name;
        a.team_id = matchedTeam.id;
      } else {
        delete a.team_id;
      }
    }
    for (const ep of normalizedEmployees as any[]) {
      const tKey = String(ep.team || "").trim().toLowerCase();
      const matchedTeam = teamDefByKey.get(tKey);
      if (matchedTeam) {
        ep.team = matchedTeam.name;
        ep.team_id = matchedTeam.id;
      } else {
        delete ep.team_id;
      }
    }
    // Re-sync hrRoster with refreshed team_id values
    hrRoster.agents = [...otherAgents, ...updatedDeptAgents];
    writeJsonSafe(hrPath, hrRoster);
  }
  const updatedTeamsStruct = prevTeamsStruct.map((t) => {
    if (!t?.lead_agent_id) return t;
    const leadAgent = updatedDeptAgents.find((a) => a.id === t.lead_agent_id);
    const sameTeam =
      leadAgent &&
      ((leadAgent.team_id && t.id && leadAgent.team_id === t.id) ||
        String(leadAgent.team || "").trim().toLowerCase() === String(t.name || "").trim().toLowerCase());
    if (!sameTeam) {
      const copy = { ...t };
      delete copy.lead_agent_id;
      return copy;
    }
    return t;
  });

  const agentsMdAbs = path.join(deptAbs, "AGENTS.md");
  const existingAgentsMd = fs.existsSync(agentsMdAbs) ? fs.readFileSync(agentsMdAbs, "utf-8") : "";

  const { ruleFileRel, isExistingCanonical } = resolveCanonicalDepartmentRuleRelPath(
    root,
    deptCode,
    name,
    prevManifest,
    existingAgentsMd
  );
  if (!isExistingCanonical) {
    fs.mkdirSync(path.dirname(path.join(root, ruleFileRel)), { recursive: true });
    fs.writeFileSync(
      path.join(root, ruleFileRel),
      buildDepartmentRuleMd(name, deptCode, relPath, description, normalizedDirector, normalizedEmployees),
      "utf-8"
    );
    filesSynced.push(ruleFileRel);
  }

  fs.writeFileSync(
    agentsMdAbs,
    syncDepartmentAgentsMd({
      existingMd: existingAgentsMd,
      deptName: name,
      deptCode,
      description,
      director: normalizedDirector,
      employees: normalizedEmployees,
      ruleFileRel,
      teamsStructure: updatedTeamsStruct.length > 0 ? updatedTeamsStruct : undefined,
    }),
    "utf-8"
  );
  filesSynced.push(`${relPath}/AGENTS.md`);

  writeJsonSafe(manifestAbs, {
    ...prevManifest,
    id: deptId,
    code: deptCode,
    name,
    description,
    mission: description,
    rule_file: ruleFileRel,
    ...(updatedTeamsStruct.length > 0 ? { teams_structure: updatedTeamsStruct } : {}),
    reports_to: input.reports_to || current.reports_to || "TỔNG GIÁM ĐỐC (CEO)",
    tier: input.tier || current.tier || "PHONG-BAN-CHUC-NANG",
    zone_color: zoneColor,
    orchestrator: {
      ...(prevManifest.orchestrator || {}),
      name: `${normalizedDirector.display_name} — ${normalizedDirector.job_title}`,
      employee_code: normalizedDirector.employee_code,
      model: normalizedDirector.ai_model,
      provider: normalizedDirector.ai_provider,
    },
    director_profile: normalizedDirector,
    employee_profiles: normalizedEmployees,
    agents: updatedDeptAgents,
    updated_at: ts,
  });
  filesSynced.push(`${relPath}/department.manifest.json`);

  // Update scope policy metadata
  const scopePolicy = readJsonSafe<any>(getScopePolicyPath(), { schema_version: "2.0.0", departments: [] });
  if (Array.isArray(scopePolicy.departments)) {
    const pIdx = scopePolicy.departments.findIndex((p: any) => p.department_id === deptId);
    if (pIdx >= 0) {
      scopePolicy.departments[pIdx].department_name = name;
      scopePolicy.departments[pIdx].department_code = deptCode;
      scopePolicy.updated_at = ts;
      writeJsonSafe(getScopePolicyPath(), scopePolicy);
    }
  }

  // Update company.config.json
  cfg.departments_registry[idx] = {
    ...current,
    code: deptCode,
    name,
    path: relPath,
    tier: input.tier || current.tier || "PHONG-BAN-CHUC-NANG",
    reports_to: input.reports_to || current.reports_to || "TỔNG GIÁM ĐỐC (CEO)",
    description,
    zone_color: zoneColor,
  };
  cfg.updated_at = ts;
  writeJsonSafe(cfgPath, cfg);
  filesSynced.push("00-HE-THONG-THONG-TIN-CHUNG/01-DINH-HUONG-TAM-NHIN/company.config.json");

  // Broadcast to CEO & ALL Other Departments
  const broadcast = broadcastOrgAnnouncement({
    action: "UPDATE",
    deptId,
    deptName: name,
    deptCode,
    description,
    director: normalizedDirector,
    employees: normalizedEmployees,
    cfg,
  });
  syncExecutiveReportCounts(cfg, hrRoster);

  const dbSync = await syncMySqlDepartment(
    "UPDATE",
    {
      id: deptId,
      code: deptCode,
      name,
      rel_path: relPath,
      parent_id: current.parent_id || "orch-ceo",
      tier: input.tier || current.tier || "PHONG-BAN-CHUC-NANG",
      reports_to: input.reports_to || current.reports_to || "TỔNG GIÁM ĐỐC (CEO)",
      mission: description,
      director_name: normalizedDirector.display_name,
      director_model: normalizedDirector.ai_model || "gpt-5.4",
      zone_x: zone.x,
      zone_z: zone.z,
      zone_color: zoneColor,
      owns: [`${relPath}/`],
    },
    updatedDeptAgents
  );

  const refreshed = listOfficeDepartmentsWithStaff().departments.find((d) => d.id === deptId)!;
  return {
    department: refreshed,
    receipt: {
      action: "UPDATE",
      department_id: deptId,
      department_name: name,
      department_code: deptCode,
      folder_path: relPath,
      folders_synced: foldersSynced,
      files_synced: filesSynced,
      hr_agents_registered: updatedDeptAgents.map((a) => ({
        employee_code: a.employee_code,
        display_name: a.display_name,
        role: a.job_title,
      })),
      declared_to_ceo: broadcast.declaredToCeo,
      broadcast_departments_count: broadcast.broadcastCount,
      contracts_updated: broadcast.contractsUpdated,
      db_sync: dbSync,
      timestamp: ts,
    },
  };
}

function removeDirTreeSafe(dirPath: string): void {
  if (!fs.existsSync(dirPath)) return;
  const stat = fs.lstatSync(dirPath);
  if (!stat.isDirectory()) {
    fs.unlinkSync(dirPath);
    return;
  }
  for (const entry of fs.readdirSync(dirPath, { withFileTypes: true })) {
    const child = path.join(dirPath, entry.name);
    if (entry.isDirectory()) {
      removeDirTreeSafe(child);
    } else {
      fs.unlinkSync(child);
    }
  }
  fs.rmdirSync(dirPath);
}

export async function deleteOfficeDepartment(deptId: string): Promise<{ receipt: OrgSyncReceipt }> {
  if (CORE_PROTECTED_IDS.has(deptId)) {
    throw new Error("Không thể xóa khối lõi bắt buộc của Tập đoàn (Văn phòng Chủ tịch, CEO, Ban Giám sát, Phòng Nhân sự).");
  }

  const root = path.resolve(getGroupRoot());
  const cfgPath = getConfigPath();
  const cfg = getCompanyConfig();
  if (!Array.isArray(cfg.departments_registry)) cfg.departments_registry = [];

  const target = cfg.departments_registry.find((d: any) => d.id === deptId);
  if (!target) throw new Error(`Không tìm thấy phòng ban '${deptId}' để xóa.`);

  const ts = nowStr();
  const foldersRemoved: string[] = [];
  const filesRemoved: string[] = [];

  // 1. Remove department directory tree safely (explicit bottom-up walk avoids Node 24 Windows Unicode rmSync bug)
  if (target.path) {
    const absDept = path.resolve(root, target.path);
    const ceoRoot = path.resolve(root, "TỔNG GIÁM ĐỐC (CEO)");
    if (
      absDept.startsWith(root + path.sep) &&
      absDept !== root &&
      absDept !== ceoRoot &&
      !target.path.startsWith("00-") &&
      fs.existsSync(absDept)
    ) {
      removeDirTreeSafe(absDept);
      foldersRemoved.push(target.path);
    }
  }

  // 2. Remove department hard-rule file
  const ruleRel = `Rule_for_Agents/departments/PHONG_${String(target.code || "").toUpperCase()}_RULES.md`;
  const ruleAbs = path.resolve(root, ruleRel);
  if (ruleAbs.startsWith(root + path.sep) && fs.existsSync(ruleAbs)) {
    fs.unlinkSync(ruleAbs);
    filesRemoved.push(ruleRel);
  }

  // 3. Remove BUSINESS DATA scoped folders + ai_data_scope_policy entry
  const scopePolicy = readJsonSafe<any>(getScopePolicyPath(), { schema_version: "2.0.0", departments: [] });
  if (Array.isArray(scopePolicy.departments)) {
    const policyEntry = scopePolicy.departments.find((p: any) => p.department_id === deptId);
    const folderSlug = policyEntry?.folder_slug || slugifyVietnamese(target.name);
    for (const relBiz of [`BUSINESS DATA/IN/${folderSlug}`, `BUSINESS DATA/OUT/${folderSlug}`]) {
      const absBiz = path.resolve(root, relBiz);
      if (absBiz.startsWith(root + path.sep) && fs.existsSync(absBiz)) {
        removeDirTreeSafe(absBiz);
        foldersRemoved.push(relBiz);
      }
    }
    scopePolicy.departments = scopePolicy.departments.filter((p: any) => p.department_id !== deptId);
    scopePolicy.updated_at = ts;
    writeJsonSafe(getScopePolicyPath(), scopePolicy);
  }

  // 4. Remove agents from HR Roster
  const hrPath = getHrRosterPath();
  const hrRoster = readJsonSafe<any>(hrPath, { updated_at: ts, total_agents: 0, agents: [] });
  const removedAgents = (Array.isArray(hrRoster.agents) ? hrRoster.agents : []).filter((a: any) => a.department_id === deptId);
  hrRoster.agents = (Array.isArray(hrRoster.agents) ? hrRoster.agents : []).filter((a: any) => a.department_id !== deptId);
  hrRoster.total_agents = hrRoster.agents.length;
  hrRoster.updated_at = ts;
  hrRoster.workforce_action_summary = {
    working: hrRoster.agents.filter((a: any) => (a.work_status || "WORKING") === "WORKING").length,
    idle: hrRoster.agents.filter((a: any) => a.work_status === "IDLE").length,
    on_break: hrRoster.agents.filter((a: any) => a.work_status === "ON_BREAK").length,
    offline: hrRoster.agents.filter((a: any) => a.work_status === "OFFLINE").length,
    paused: hrRoster.agents.filter((a: any) => a.work_status === "PAUSED").length,
  };
  writeJsonSafe(hrPath, hrRoster);

  // 5. Remove from company.config.json
  cfg.departments_registry = cfg.departments_registry.filter((d: any) => d.id !== deptId);
  cfg.updated_at = ts;
  writeJsonSafe(cfgPath, cfg);

  // 6. Broadcast to CEO & ALL Other Departments + refresh Executive Report
  const broadcast = broadcastOrgAnnouncement({
    action: "DELETE",
    deptId,
    deptName: target.name,
    deptCode: target.code,
    description: target.description || "",
    cfg,
  });
  syncExecutiveReportCounts(cfg, hrRoster);

  // 7. Sync MySQL DB
  const dbSync = await syncMySqlDepartment(
    "DELETE",
    {
      id: deptId,
      code: target.code,
      name: target.name,
      rel_path: target.path,
      parent_id: target.parent_id || "orch-ceo",
      tier: target.tier || "",
      reports_to: target.reports_to || "",
      mission: "",
      director_name: "",
      director_model: "",
      zone_x: 0,
      zone_z: 0,
      zone_color: "#64748b",
      owns: [],
    },
    []
  );

  return {
    receipt: {
      action: "DELETE",
      department_id: deptId,
      department_name: target.name,
      department_code: target.code,
      folder_path: target.path,
      folders_synced: foldersRemoved,
      files_synced: filesRemoved,
      hr_agents_registered: removedAgents.map((a: any) => ({
        employee_code: a.employee_code,
        display_name: a.display_name,
        role: `Đã gỡ (${a.job_title})`,
      })),
      declared_to_ceo: broadcast.declaredToCeo,
      broadcast_departments_count: broadcast.broadcastCount,
      contracts_updated: broadcast.contractsUpdated,
      db_sync: dbSync,
      timestamp: ts,
    },
  };
}
