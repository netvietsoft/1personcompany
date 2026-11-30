import fs from "fs";
import path from "path";
import { execFileSync } from "child_process";
import {
  getCompanyConfig,
  getGroupRoot,
  readJsonSafe,
  writeJsonSafe,
} from "./corp-service";
import { inspectAllProvidersHealth } from "./provider-health";

export type CeoDispatchMode = "SINGLE_CEO_HUB" | "MULTI_MODEL_AUTO_FALLBACK";

export interface CeoDispatchPolicy {
  mode: CeoDispatchMode;
  ceo_master_provider: string;
  ceo_master_model: string;
  auto_fallback_to_ceo_when_missing: boolean;
  auto_cascade_to_department_agents: boolean;
  description?: string;
}

export interface EffectiveModelResolution {
  configured: string;
  required_modality: string;
  effective_provider: string;
  effective_model: string;
  runtime_mode: "SINGLE_CEO_HUB" | "SPECIALIST_ACTIVE" | "AUTO_FALLBACK_BACKUP" | "AUTO_FALLBACK_CEO" | "BLOCKED_CAPABILITY";
  runtime_note: string;
}

export interface CapabilityRoute {
  capability_id: string;
  label: string;
  modality: string;
  primary_provider: string;
  primary_model: string;
  fallback_provider: string;
  fallback_model: string;
  description: string;
}

export interface DepartmentModelProfile {
  primary_provider: string;
  primary_model: string;
  fallback_provider: string;
  fallback_model: string;
  task_overrides: Record<string, string>;
  notes: string;
}

export interface DepartmentAutonomyPermission {
  department_id: string;
  department_name: string;
  auto_mode: "DO_SMART_THINGS" | "APPROVAL_REQUIRED";
  can_search_install_skills: boolean;
  can_search_clone_github: boolean;
  can_connect_external_mcp_api: boolean;
  can_pull_external_data: boolean;
}

export interface InstalledSkillRecord {
  slug: string;
  name: string;
  description: string;
  source: string;
  path: string;
  installed_by: string;
  assigned_departments: string[];
  installed_at: string;
}

export interface InstalledRepoRecord {
  repo_id: string;
  full_name: string;
  html_url: string;
  license: string;
  stars: number;
  purpose: string;
  local_path: string;
  status: "INSTALLED_LOCAL" | "AUDITED_EXTERNAL" | "PENDING_REVIEW";
  assigned_departments: string[];
  installed_by: string;
  installed_at: string;
}

export interface AutonomyRegistryStore {
  schema_version: string;
  policy: {
    motto: string;
    allow_agent_skill_discovery: boolean;
    allow_agent_github_discovery: boolean;
    allowed_open_licenses: string[];
    require_chairman_approval_for_unknown_license: boolean;
    require_chairman_approval_for_paid_apis: boolean;
  };
  department_permissions: DepartmentAutonomyPermission[];
  installed_repos: InstalledRepoRecord[];
  custom_skills_meta: Record<string, { source: string; installed_by: string; assigned_departments: string[]; installed_at: string }>;
  discovery_logs: Array<{
    timestamp: string;
    actor: string;
    action: string;
    target: string;
    verdict: string;
    detail: string;
  }>;
}

function nowStr(): string {
  const d = new Date();
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
}

function getProvidersRegistryPath(): string {
  return path.join(getGroupRoot(), "00-TAI-NGUYEN-TAP-DOAN", "TOOLS", "ai_providers_registry.json");
}

function getAutonomyRegistryPath(): string {
  return path.join(getGroupRoot(), "00-TAI-NGUYEN-TAP-DOAN", "TOOLS", "agent_autonomy_registry.json");
}

/* ============================================================================
   1. FLEXIBLE MULTI-MODEL ROUTING (PER CAPABILITY & PER DEPARTMENT)
   ============================================================================ */

export function getCeoDispatchPolicy(): CeoDispatchPolicy {
  const reg = readJsonSafe<any>(getProvidersRegistryPath(), {});
  const raw = reg.ceo_dispatch_policy || {};
  return {
    mode: raw.mode === "SINGLE_CEO_HUB" ? "SINGLE_CEO_HUB" : "MULTI_MODEL_AUTO_FALLBACK",
    ceo_master_provider: raw.ceo_master_provider || "anthropic",
    ceo_master_model: raw.ceo_master_model || "claude-opus-4-6",
    auto_fallback_to_ceo_when_missing: raw.auto_fallback_to_ceo_when_missing !== false,
    auto_cascade_to_department_agents: raw.auto_cascade_to_department_agents !== false,
    description:
      raw.description ||
      "Cho phép chạy chỉ bằng 1 CEO gọi phân công hoặc chạy đa model theo Setting và tự động lùi về CEO khi chưa đủ model.",
  };
}

export function updateCeoDispatchPolicy(payload: Partial<CeoDispatchPolicy>): CeoDispatchPolicy {
  const p = getProvidersRegistryPath();
  const reg = readJsonSafe<any>(p, {});
  const current = getCeoDispatchPolicy();
  const next: CeoDispatchPolicy = {
    mode: payload.mode === "SINGLE_CEO_HUB" ? "SINGLE_CEO_HUB" : payload.mode === "MULTI_MODEL_AUTO_FALLBACK" ? "MULTI_MODEL_AUTO_FALLBACK" : current.mode,
    ceo_master_provider: payload.ceo_master_provider || current.ceo_master_provider,
    ceo_master_model: payload.ceo_master_model || current.ceo_master_model,
    auto_fallback_to_ceo_when_missing:
      payload.auto_fallback_to_ceo_when_missing !== undefined
        ? Boolean(payload.auto_fallback_to_ceo_when_missing)
        : current.auto_fallback_to_ceo_when_missing,
    auto_cascade_to_department_agents:
      payload.auto_cascade_to_department_agents !== undefined
        ? Boolean(payload.auto_cascade_to_department_agents)
        : current.auto_cascade_to_department_agents,
    description: current.description,
  };
  reg.ceo_dispatch_policy = next;
  // Also keep orch-ceo profile aligned with CEO Master Model
  reg.department_model_profiles = reg.department_model_profiles || {};
  reg.department_model_profiles["orch-ceo"] = {
    ...(reg.department_model_profiles["orch-ceo"] || {
      fallback_provider: "openai",
      fallback_model: "gpt-5",
      task_overrides: {},
      notes: "",
    }),
    primary_provider: next.ceo_master_provider,
    primary_model: next.ceo_master_model,
  };
  writeJsonSafe(p, reg);
  return next;
}

function modelSupportsModality(providersList: any[], providerId: string, modelId: string, requiredModality: string): boolean {
  if (!requiredModality || requiredModality === "text") return true;
  const prov = providersList.find((p) => p.id === providerId);
  const mod = prov?.models?.find((m: any) => m.id === modelId);
  const actual = String(mod?.modality || "text");
  if (requiredModality === "code") return actual === "code" || actual === "text";
  if (requiredModality === "media") return actual === "media" || actual === "video";
  return actual === requiredModality;
}

function resolveEffectiveModel(
  primaryProvider: string,
  primaryModel: string,
  fallbackProvider: string,
  fallbackModel: string,
  policy: CeoDispatchPolicy,
  usableSet: Set<string>,
  bestCeo: { provider: string; model: string },
  providersList: any[],
  requiredModality = "text",
  requireIndependentFromCeo = false
): EffectiveModelResolution {
  const configured = `${primaryProvider}/${primaryModel}`;
  const isStrictMedia = requiredModality === "image" || requiredModality === "video";

  // Independent Audit (Ban Giam Sat / finance_audit) MUST NOT share provider with CEO
  if (requireIndependentFromCeo) {
    if (usableSet.has(primaryProvider) && primaryProvider !== bestCeo.provider) {
      return {
        configured,
        required_modality: requiredModality,
        effective_provider: primaryProvider,
        effective_model: primaryModel,
        runtime_mode: "SPECIALIST_ACTIVE",
        runtime_note: "Độc lập khác hãng với CEO (Cross-Model Audit đạt chuẩn)",
      };
    }
    if (fallbackProvider && usableSet.has(fallbackProvider) && fallbackProvider !== bestCeo.provider) {
      return {
        configured,
        required_modality: requiredModality,
        effective_provider: fallbackProvider,
        effective_model: fallbackModel,
        runtime_mode: "AUTO_FALLBACK_BACKUP",
        runtime_note: `Dùng dự phòng độc lập khác hãng CEO (${fallbackProvider}/${fallbackModel})`,
      };
    }
    return {
      configured,
      required_modality: requiredModality,
      effective_provider: "",
      effective_model: "",
      runtime_mode: "BLOCKED_CAPABILITY",
      runtime_note: `BLOCKED_CAPABILITY: Kiểm toán độc lập yêu cầu nhà cung cấp khác hãng CEO (${bestCeo.provider}) — cần nạp thêm Key hãng khác.`,
    };
  }

  if (policy.mode === "SINGLE_CEO_HUB") {
    if (isStrictMedia && !modelSupportsModality(providersList, bestCeo.provider, bestCeo.model, requiredModality)) {
      // Allow configured specialist if actually available; otherwise honestly mark BLOCKED_CAPABILITY
      if (usableSet.has(primaryProvider) && modelSupportsModality(providersList, primaryProvider, primaryModel, requiredModality)) {
        return {
          configured,
          required_modality: requiredModality,
          effective_provider: primaryProvider,
          effective_model: primaryModel,
          runtime_mode: "SPECIALIST_ACTIVE",
          runtime_note: `CEO gọi chuyên biệt đúng phương thức ${requiredModality} (${primaryProvider}/${primaryModel})`,
        };
      }
      return {
        configured,
        required_modality: requiredModality,
        effective_provider: "",
        effective_model: "",
        runtime_mode: "BLOCKED_CAPABILITY",
        runtime_note: `BLOCKED_CAPABILITY: Model CEO (${bestCeo.model}) chỉ hỗ trợ text/code, không thể thay thế sinh ${requiredModality} — cần nạp Key cho ${primaryProvider}.`,
      };
    }
    return {
      configured,
      required_modality: requiredModality,
      effective_provider: bestCeo.provider,
      effective_model: bestCeo.model,
      runtime_mode: "SINGLE_CEO_HUB",
      runtime_note: `1-CEO điều phối tập trung (dự kiến gọi ${bestCeo.provider}/${bestCeo.model})`,
    };
  }

  if (usableSet.has(primaryProvider)) {
    return {
      configured,
      required_modality: requiredModality,
      effective_provider: primaryProvider,
      effective_model: primaryModel,
      runtime_mode: "SPECIALIST_ACTIVE",
      runtime_note: "Đã cấu hình/sẵn sàng chạy đúng model chuyên biệt",
    };
  }

  if (
    fallbackProvider &&
    usableSet.has(fallbackProvider) &&
    modelSupportsModality(providersList, fallbackProvider, fallbackModel, requiredModality)
  ) {
    return {
      configured,
      required_modality: requiredModality,
      effective_provider: fallbackProvider,
      effective_model: fallbackModel,
      runtime_mode: "AUTO_FALLBACK_BACKUP",
      runtime_note: `Thiếu Key/hết hạn mức ${primaryProvider} — tự lùi sang dự phòng cùng phương thức ${fallbackProvider}/${fallbackModel}`,
    };
  }

  if (isStrictMedia && !modelSupportsModality(providersList, bestCeo.provider, bestCeo.model, requiredModality)) {
    return {
      configured,
      required_modality: requiredModality,
      effective_provider: "",
      effective_model: "",
      runtime_mode: "BLOCKED_CAPABILITY",
      runtime_note: `BLOCKED_CAPABILITY: Thiếu model đúng phương thức ${requiredModality} — không được thay bằng model chỉ xử lý text (${bestCeo.model}).`,
    };
  }

  if (policy.auto_fallback_to_ceo_when_missing && usableSet.has(bestCeo.provider)) {
    return {
      configured,
      required_modality: requiredModality,
      effective_provider: bestCeo.provider,
      effective_model: bestCeo.model,
      runtime_mode: "AUTO_FALLBACK_CEO",
      runtime_note: `Thiếu Key ${primaryProvider} — tạm lùi về model CEO (${bestCeo.provider}/${bestCeo.model}, không làm thay đổi sổ bộ HR)`,
    };
  }

  return {
    configured,
    required_modality: requiredModality,
    effective_provider: "",
    effective_model: "",
    runtime_mode: "BLOCKED_CAPABILITY",
    runtime_note: `BLOCKED_CAPABILITY: Chưa cấu hình API Key hợp lệ cho ${primaryProvider} hoặc model dự phòng.`,
  };
}

export async function getModelRoutingConfig(): Promise<{
  providers: any[];
  ceo_dispatch_policy: CeoDispatchPolicy;
  healthy_providers: Array<{ id: string; name: string; default_model: string; status: string }>;
  effective_ceo_brain: { provider: string; model: string; is_configured_ceo_healthy: boolean };
  capability_routing: Array<CapabilityRoute & { resolution: EffectiveModelResolution }>;
  department_model_profiles: Record<string, DepartmentModelProfile & { resolution: EffectiveModelResolution }>;
  departments: Array<{ id: string; name: string; code: string }>;
}> {
  const reg = readJsonSafe<any>(getProvidersRegistryPath(), {
    providers: [],
    capability_routing: [],
    department_model_profiles: {},
  });
  const policy = getCeoDispatchPolicy();
  const health = await inspectAllProvidersHealth();
  const statusByProv = new Map((health.providers || []).map((p) => [p.provider_id, p.status]));
  // Only AVAILABLE or CONFIGURED (with actual API key or verified local runtime) count as usable — CLI_UNVERIFIED is NOT treated as verified available!
  const usableSet = new Set(
    (health.providers || [])
      .filter((p) => p.status === "AVAILABLE" || p.status === "CONFIGURED" || p.status === "HEALTHY")
      .map((p) => p.provider_id)
  );
  const providersList: any[] = reg.providers || [];
  const healthyProviders = providersList
    .filter((p) => usableSet.has(p.id))
    .map((p) => ({
      id: p.id,
      name: p.name,
      default_model: p.models?.[0]?.id || "",
      status: statusByProv.get(p.id) || "CONFIGURED",
    }));

  const ceoConfiguredHealthy = usableSet.has(policy.ceo_master_provider);
  const nonLocalHealthy = healthyProviders.find((p) => p.id !== "local");
  const bestHealthyCeo = ceoConfiguredHealthy
    ? { provider: policy.ceo_master_provider, model: policy.ceo_master_model }
    : nonLocalHealthy
    ? { provider: nonLocalHealthy.id, model: nonLocalHealthy.default_model }
    : { provider: policy.ceo_master_provider, model: policy.ceo_master_model };

  const capability_routing = (reg.capability_routing || []).map((r: CapabilityRoute) => ({
    ...r,
    resolution: resolveEffectiveModel(
      r.primary_provider,
      r.primary_model,
      r.fallback_provider,
      r.fallback_model,
      policy,
      usableSet,
      bestHealthyCeo,
      providersList,
      r.modality || "text",
      r.capability_id === "finance_audit"
    ),
  }));

  const rawProfiles: Record<string, DepartmentModelProfile> = reg.department_model_profiles || {};
  const department_model_profiles: Record<string, DepartmentModelProfile & { resolution: EffectiveModelResolution }> = {};
  for (const [deptId, prof] of Object.entries(rawProfiles)) {
    department_model_profiles[deptId] = {
      ...prof,
      resolution: resolveEffectiveModel(
        prof.primary_provider,
        prof.primary_model,
        prof.fallback_provider,
        prof.fallback_model,
        policy,
        usableSet,
        bestHealthyCeo,
        providersList,
        deptId === "orch-san-pham-cong-nghe" ? "code" : "text",
        deptId === "orch-ban-giam-sat"
      ),
    };
  }

  const cfg = getCompanyConfig();
  const departments = (cfg.departments_registry || []).map((d: any) => ({
    id: d.id,
    name: d.name,
    code: d.code,
  }));

  return {
    providers: providersList,
    ceo_dispatch_policy: policy,
    healthy_providers: healthyProviders,
    effective_ceo_brain: {
      provider: bestHealthyCeo.provider,
      model: bestHealthyCeo.model,
      is_configured_ceo_healthy: ceoConfiguredHealthy,
    },
    capability_routing,
    department_model_profiles,
    departments,
  };
}

export function updateCapabilityRoute(payload: {
  capability_id: string;
  primary_provider: string;
  primary_model: string;
  fallback_provider?: string;
  fallback_model?: string;
}): CapabilityRoute {
  const p = getProvidersRegistryPath();
  const reg = readJsonSafe<any>(p, {});
  const routes: CapabilityRoute[] = reg.capability_routing || [];
  const idx = routes.findIndex((r) => r.capability_id === payload.capability_id);
  if (idx === -1) throw new Error(`Không tìm thấy chức năng '${payload.capability_id}'`);

  routes[idx] = {
    ...routes[idx],
    primary_provider: payload.primary_provider,
    primary_model: payload.primary_model,
    fallback_provider: payload.fallback_provider ?? routes[idx].fallback_provider,
    fallback_model: payload.fallback_model ?? routes[idx].fallback_model,
  };
  reg.capability_routing = routes;
  writeJsonSafe(p, reg);
  return routes[idx];
}

export function updateDepartmentModelProfile(payload: {
  department_id: string;
  primary_provider: string;
  primary_model: string;
  fallback_provider?: string;
  fallback_model?: string;
  task_overrides?: Record<string, string>;
  notes?: string;
  apply_to_agents?: boolean;
}): { profile: DepartmentModelProfile; agents_updated: number } {
  const p = getProvidersRegistryPath();
  const reg = readJsonSafe<any>(p, {});
  const profiles: Record<string, DepartmentModelProfile> = reg.department_model_profiles || {};
  const existing = profiles[payload.department_id] || {
    primary_provider: "google",
    primary_model: "gemini-2.5-flash",
    fallback_provider: "openai",
    fallback_model: "gpt-4.1-mini",
    task_overrides: {},
    notes: "",
  };

  const nextProfile: DepartmentModelProfile = {
    primary_provider: payload.primary_provider,
    primary_model: payload.primary_model,
    fallback_provider: payload.fallback_provider ?? existing.fallback_provider,
    fallback_model: payload.fallback_model ?? existing.fallback_model,
    task_overrides: payload.task_overrides ?? existing.task_overrides,
    notes: payload.notes ?? existing.notes,
  };
  profiles[payload.department_id] = nextProfile;
  reg.department_model_profiles = profiles;
  writeJsonSafe(p, reg);

  // Sync into department.manifest.json (& optionally all agents in that department)
  const cfg = getCompanyConfig();
  const dept = (cfg.departments_registry || []).find((d: any) => d.id === payload.department_id);
  let agentsUpdated = 0;

  if (dept) {
    const manifestPath = path.join(getGroupRoot(), dept.path, "department.manifest.json");
    const manifest = readJsonSafe<any>(manifestPath, null);
    if (manifest) {
      manifest.model_profile = nextProfile;
      if (manifest.orchestrator) {
        manifest.orchestrator.ai_provider = nextProfile.primary_provider;
        manifest.orchestrator.ai_model = nextProfile.primary_model;
      }
      if (payload.apply_to_agents && Array.isArray(manifest.agents)) {
        for (const ag of manifest.agents) {
          ag.ai_provider = nextProfile.primary_provider;
          ag.ai_model = nextProfile.primary_model;
          ag.model_tier = `${nextProfile.primary_provider} / ${nextProfile.primary_model}`;
          agentsUpdated++;
        }
      }
      writeJsonSafe(manifestPath, manifest);
    }

    if (payload.apply_to_agents && agentsUpdated > 0) {
      const hrPath = path.join(getGroupRoot(), "TỔNG GIÁM ĐỐC (CEO)", "PHÒNG NHÂN SỰ", "SAN-PHAM", "HR_AGENT_ROSTER_MASTER.json");
      const hrData = readJsonSafe<any>(hrPath, null);
      if (hrData && Array.isArray(hrData.agents)) {
        for (const ag of hrData.agents) {
          if (ag.department_id === payload.department_id) {
            ag.ai_provider = nextProfile.primary_provider;
            ag.ai_model = nextProfile.primary_model;
            ag.model_tier = `${nextProfile.primary_provider} / ${nextProfile.primary_model}`;
          }
        }
        writeJsonSafe(hrPath, hrData);
      }
    }
  }

  return { profile: nextProfile, agents_updated: agentsUpdated };
}

/* ============================================================================
   2. AUTONOMOUS SKILLS & GITHUB REPO DISCOVERY / SAFE INSTALL
   ============================================================================ */

function ensureAutonomyRegistry(): AutonomyRegistryStore {
  const p = getAutonomyRegistryPath();
  const existing = readJsonSafe<AutonomyRegistryStore | null>(p, null);
  if (existing) return existing;

  const cfg = getCompanyConfig();
  const now = nowStr();
  const perms: DepartmentAutonomyPermission[] = (cfg.departments_registry || []).map((d: any) => ({
    department_id: d.id,
    department_name: d.name,
    auto_mode: "DO_SMART_THINGS",
    can_search_install_skills: true,
    can_search_clone_github: true,
    can_connect_external_mcp_api: true,
    can_pull_external_data: true,
  }));

  const seed: AutonomyRegistryStore = {
    schema_version: "1.0.0",
    policy: {
      motto: "DO SMART THINGS — Chủ động tìm công cụ, tự cài Skills/GitHub chuẩn nguồn mở an toàn, cắm MCP/API/Token để hoàn thành mục tiêu 100%",
      allow_agent_skill_discovery: true,
      allow_agent_github_discovery: true,
      allowed_open_licenses: ["MIT", "Apache-2.0", "BSD-3-Clause", "BSD-2-Clause", "ISC"],
      require_chairman_approval_for_unknown_license: true,
      require_chairman_approval_for_paid_apis: true,
    },
    department_permissions: perms,
    installed_repos: [
      {
        repo_id: "repo-my-office-3d",
        full_name: "khanh020905/my-office",
        html_url: "https://github.com/khanh020905/my-office",
        license: "MIT",
        stars: 311,
        purpose: "Kiến trúc văn phòng 3D ánh sáng ban ngày & cơ chế nhân sự hết token rời bàn ra khu Coffee Lounge (đã kế thừa cho NextAI VirtualOffice3D).",
        local_path: "00-TAI-NGUYEN-TAP-DOAN/EXTERNAL-REPOS/my-office",
        status: "AUDITED_EXTERNAL",
        assigned_departments: ["orch-san-pham-cong-nghe", "orch-nhan-su"],
        installed_by: "Khối Sản phẩm & Công nghệ",
        installed_at: now,
      },
    ],
    custom_skills_meta: {
      "hr-staffing-requisition": {
        source: "NextAI Core (.agents/skills)",
        installed_by: "Phòng Nhân sự",
        assigned_departments: ["ALL_DEPARTMENTS"],
        installed_at: now,
      },
      "do-smart-things-autonomy": {
        source: "NextAI Core (.agents/skills)",
        installed_by: "Tổng Giám Đốc (CEO)",
        assigned_departments: ["ALL_DEPARTMENTS"],
        installed_at: now,
      },
    },
    discovery_logs: [
      {
        timestamp: now,
        actor: "Hệ thống NextAI v5.5",
        action: "INIT_AUTONOMY",
        target: "10 Orchestrators",
        verdict: "ACTIVE",
        detail: "Cấp quyền Do Smart Things: tự tìm/cài Skills, tự tìm/clone GitHub Repo chuẩn MIT/Apache và cắm MCP/API ngoài.",
      },
    ],
  };

  writeJsonSafe(p, seed);
  return seed;
}

function scanWorkspaceSkills(metaMap: AutonomyRegistryStore["custom_skills_meta"]): InstalledSkillRecord[] {
  const skillsRoot = path.join(getGroupRoot(), ".agents", "skills");
  const out: InstalledSkillRecord[] = [];
  if (!fs.existsSync(skillsRoot)) return out;

  for (const dirent of fs.readdirSync(skillsRoot, { withFileTypes: true })) {
    if (!dirent.isDirectory()) continue;
    const skillMd = path.join(skillsRoot, dirent.name, "SKILL.md");
    if (!fs.existsSync(skillMd)) continue;
    const raw = fs.readFileSync(skillMd, "utf-8");
    const nameMatch = raw.match(/^name:\s*(.+)$/m);
    const descMatch = raw.match(/^description:\s*(.+)$/m);
    const meta = metaMap[dirent.name];
    out.push({
      slug: dirent.name,
      name: nameMatch ? nameMatch[1].trim().replace(/^["']|["']$/g, "") : dirent.name,
      description: descMatch ? descMatch[1].trim().replace(/^["']|["']$/g, "") : "Skill dùng chung cho tất cả AI Agents trong Tập đoàn.",
      source: meta?.source || "Workspace (.agents/skills)",
      path: `.agents/skills/${dirent.name}/SKILL.md`,
      installed_by: meta?.installed_by || "Hệ thống NextAI",
      assigned_departments: meta?.assigned_departments || ["ALL_DEPARTMENTS"],
      installed_at: meta?.installed_at || "Sẵn có",
    });
  }
  return out;
}

export function getAutonomyOverview(): {
  policy: AutonomyRegistryStore["policy"];
  department_permissions: DepartmentAutonomyPermission[];
  installed_skills: InstalledSkillRecord[];
  installed_repos: InstalledRepoRecord[];
  discovery_logs: AutonomyRegistryStore["discovery_logs"];
} {
  const store = ensureAutonomyRegistry();
  const skills = scanWorkspaceSkills(store.custom_skills_meta || {});
  // Refresh actual local_path presence for repos
  const root = getGroupRoot();
  const repos = (store.installed_repos || []).map((r) => {
    const abs = path.join(root, r.local_path);
    return {
      ...r,
      status: fs.existsSync(abs) ? ("INSTALLED_LOCAL" as const) : r.status,
    };
  });
  return {
    policy: store.policy,
    department_permissions: store.department_permissions || [],
    installed_skills: skills,
    installed_repos: repos,
    discovery_logs: (store.discovery_logs || []).slice(0, 30),
  };
}

export function updateDepartmentAutonomyPermission(payload: {
  department_id: string;
  auto_mode?: "DO_SMART_THINGS" | "APPROVAL_REQUIRED";
  can_search_install_skills?: boolean;
  can_search_clone_github?: boolean;
  can_connect_external_mcp_api?: boolean;
  can_pull_external_data?: boolean;
}): DepartmentAutonomyPermission {
  const store = ensureAutonomyRegistry();
  const idx = store.department_permissions.findIndex((p) => p.department_id === payload.department_id);
  if (idx === -1) throw new Error(`Không tìm thấy cấu hình quyền cho '${payload.department_id}'`);
  const cur = store.department_permissions[idx];
  const updated: DepartmentAutonomyPermission = {
    ...cur,
    auto_mode: payload.auto_mode ?? cur.auto_mode,
    can_search_install_skills: payload.can_search_install_skills ?? cur.can_search_install_skills,
    can_search_clone_github: payload.can_search_clone_github ?? cur.can_search_clone_github,
    can_connect_external_mcp_api: payload.can_connect_external_mcp_api ?? cur.can_connect_external_mcp_api,
    can_pull_external_data: payload.can_pull_external_data ?? cur.can_pull_external_data,
  };
  store.department_permissions[idx] = updated;
  store.discovery_logs.unshift({
    timestamp: nowStr(),
    actor: "Chủ tịch Tony Phạm",
    action: "UPDATE_PERMISSION",
    target: updated.department_name,
    verdict: updated.auto_mode,
    detail: `Skills:${updated.can_search_install_skills} | GitHub:${updated.can_search_clone_github} | MCP/API:${updated.can_connect_external_mcp_api}`,
  });
  writeJsonSafe(getAutonomyRegistryPath(), store);
  return updated;
}

export async function searchGitHubReposLive(query: string): Promise<{
  ok: boolean;
  items: Array<{
    full_name: string;
    html_url: string;
    description: string;
    stars: number;
    language: string;
    license: string;
    safe_auto_install: boolean;
    updated_at: string;
  }>;
  error?: string;
}> {
  const q = query.trim();
  if (!q) return { ok: true, items: [] };
  const store = ensureAutonomyRegistry();
  const allowed = new Set((store.policy.allowed_open_licenses || []).map((x) => x.toLowerCase()));

  try {
    const headers: Record<string, string> = {
      Accept: "application/vnd.github+json",
      "User-Agent": "NextAI-Group-OS-Agent-Discovery/5.5",
    };
    if (process.env.GITHUB_TOKEN) {
      headers.Authorization = `Bearer ${process.env.GITHUB_TOKEN}`;
    }
    const url = `https://api.github.com/search/repositories?q=${encodeURIComponent(q)}&sort=stars&order=desc&per_page=8`;
    const resp = await fetch(url, { headers, signal: AbortSignal.timeout(10000) });
    if (!resp.ok) {
      return { ok: false, items: [], error: `GitHub API trả mã ${resp.status} (có thể cần bổ sung GITHUB_TOKEN trong mục MCP & API).` };
    }
    const data = await resp.json();
    const items = (data.items || []).map((it: any) => {
      const lic = it.license?.spdx_id || it.license?.key || "UNKNOWN";
      return {
        full_name: it.full_name,
        html_url: it.html_url,
        description: it.description || "(Không có mô tả)",
        stars: it.stargazers_count || 0,
        language: it.language || "Multi",
        license: lic,
        safe_auto_install: allowed.has(String(lic).toLowerCase()),
        updated_at: it.updated_at || "",
      };
    });
    return { ok: true, items };
  } catch (err) {
    return { ok: false, items: [], error: err instanceof Error ? err.message : String(err) };
  }
}

export async function installSkillToWorkspace(payload: {
  slug: string;
  name: string;
  description: string;
  instructions_markdown?: string;
  source_url?: string;
  installed_by?: string;
  assigned_departments?: string[];
}): Promise<InstalledSkillRecord> {
  const cleanSlug = payload.slug
    .toLowerCase()
    .replace(/[^a-z0-9-_]+/g, "-")
    .replace(/^-+|-+$/g, "");
  if (!cleanSlug) throw new Error("Tên slug của Skill không hợp lệ.");

  const skillDir = path.join(getGroupRoot(), ".agents", "skills", cleanSlug);
  fs.mkdirSync(skillDir, { recursive: true });

  let bodyMd = (payload.instructions_markdown || "").trim();
  let sourceLabel = payload.source_url?.trim() || "Agent Self-Created / Web Portal";

  // If a raw GitHub / HTTPS SKILL.md URL is supplied, fetch it safely
  if (!bodyMd && payload.source_url && /^https:\/\/(raw\.githubusercontent\.com|github\.com)\//i.test(payload.source_url.trim())) {
    let fetchUrl = payload.source_url.trim();
    if (fetchUrl.includes("github.com") && fetchUrl.includes("/blob/")) {
      fetchUrl = fetchUrl.replace("https://github.com/", "https://raw.githubusercontent.com/").replace("/blob/", "/");
    }
    try {
      const r = await fetch(fetchUrl, { signal: AbortSignal.timeout(10000) });
      if (r.ok) {
        bodyMd = await r.text();
      }
    } catch {
      // Fallback to generating structured SKILL.md
    }
  }

  if (!bodyMd) {
    bodyMd = `---\nname: ${cleanSlug}\ndescription: ${payload.description || payload.name}\n---\n\n# ${payload.name}\n\n## Mục tiêu & Nguyên tắc Do Smart Things\n${payload.description}\n\n## Quy trình thực thi cho AI Agents (Đa Model)\n1. Đọc ngữ cảnh phòng ban và kiểm tra kết nối MCP/API/Token tương ứng.\n2. Tận dụng model tối ưu nhất theo bảng \`capability_routing\`.\n3. Kiểm chứng kết quả thực tế (tuân thủ ERR-003, cấm báo ảo) và lưu báo cáo.\n`;
  } else if (!bodyMd.startsWith("---")) {
    bodyMd = `---\nname: ${cleanSlug}\ndescription: ${payload.description || payload.name}\n---\n\n${bodyMd}`;
  }

  const skillMdPath = path.join(skillDir, "SKILL.md");
  fs.writeFileSync(skillMdPath, bodyMd, "utf-8");

  const store = ensureAutonomyRegistry();
  const now = nowStr();
  store.custom_skills_meta = store.custom_skills_meta || {};
  store.custom_skills_meta[cleanSlug] = {
    source: sourceLabel,
    installed_by: payload.installed_by || "Agent tự cài đặt (Do Smart Things)",
    assigned_departments: payload.assigned_departments?.length ? payload.assigned_departments : ["ALL_DEPARTMENTS"],
    installed_at: now,
  };
  store.discovery_logs.unshift({
    timestamp: now,
    actor: payload.installed_by || "Agent tự cài đặt",
    action: "INSTALL_SKILL",
    target: cleanSlug,
    verdict: "INSTALLED",
    detail: `Đã cài đặt Skill vào .agents/skills/${cleanSlug}/SKILL.md (${sourceLabel}).`,
  });
  writeJsonSafe(getAutonomyRegistryPath(), store);

  return {
    slug: cleanSlug,
    name: payload.name || cleanSlug,
    description: payload.description || "",
    source: sourceLabel,
    path: `.agents/skills/${cleanSlug}/SKILL.md`,
    installed_by: store.custom_skills_meta[cleanSlug].installed_by,
    assigned_departments: store.custom_skills_meta[cleanSlug].assigned_departments,
    installed_at: now,
  };
}

export function cloneGitHubRepoSafely(payload: {
  full_name: string;
  html_url?: string;
  license?: string;
  stars?: number;
  purpose?: string;
  assigned_departments?: string[];
  installed_by?: string;
  skip_git_clone?: boolean;
}): InstalledRepoRecord {
  const cleaned = payload.full_name.trim().replace(/^https?:\/\/github\.com\//i, "").replace(/\.git$/i, "").replace(/\/+$/, "");
  if (!/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(cleaned)) {
    throw new Error("Tên repo GitHub không hợp lệ (định dạng chuẩn: owner/repo).");
  }
  const repoSlug = cleaned.replace("/", "__");
  const cloneUrl = `https://github.com/${cleaned}.git`;
  const relPath = `00-TAI-NGUYEN-TAP-DOAN/EXTERNAL-REPOS/${repoSlug}`;
  const absPath = path.join(getGroupRoot(), relPath);

  let status: InstalledRepoRecord["status"] = "AUDITED_EXTERNAL";
  if (!payload.skip_git_clone) {
    fs.mkdirSync(path.dirname(absPath), { recursive: true });
    if (!fs.existsSync(absPath)) {
      execFileSync("git", ["clone", "--depth", "1", cloneUrl, absPath], {
        timeout: 45000,
        stdio: "pipe",
      });
    }
    status = "INSTALLED_LOCAL";
  }

  const store = ensureAutonomyRegistry();
  const now = nowStr();
  const record: InstalledRepoRecord = {
    repo_id: `repo-${repoSlug.toLowerCase()}`,
    full_name: cleaned,
    html_url: payload.html_url || `https://github.com/${cleaned}`,
    license: payload.license || "MIT",
    stars: Number(payload.stars || 0),
    purpose: payload.purpose?.trim() || "Thư viện/công cụ nguồn mở được Agent chọn lọc về sử dụng cho Tập đoàn NextAI.",
    local_path: relPath,
    status,
    assigned_departments: payload.assigned_departments?.length ? payload.assigned_departments : ["orch-san-pham-cong-nghe"],
    installed_by: payload.installed_by || "Agent tự tìm kiếm (Do Smart Things)",
    installed_at: now,
  };

  store.installed_repos = [record, ...(store.installed_repos || []).filter((r) => r.full_name !== cleaned)];
  store.discovery_logs.unshift({
    timestamp: now,
    actor: record.installed_by,
    action: payload.skip_git_clone ? "BOOKMARK_GITHUB_REPO" : "CLONE_GITHUB_REPO",
    target: cleaned,
    verdict: status,
    detail: `Đã tích hợp repo ${cleaned} (${record.license}) vào ${relPath}.`,
  });
  writeJsonSafe(getAutonomyRegistryPath(), store);
  return record;
}
