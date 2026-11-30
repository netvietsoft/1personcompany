import fs from "fs";
import os from "os";
import path from "path";
import { getCompanyConfig, getGroupRoot, readJsonSafe, writeJsonSafe } from "./corp-service";

export interface ResourcePoolItem {
  id: string;
  name: string;
  type: string;
  unit: string;
  total_capacity: number;
  used_amount: number;
  remaining_amount?: number;
  remaining_pct?: number;
  status: string;
  measurement_source: string;
  notes: string;
  allocated_to: string[];
}

export interface ResourceRequestItem {
  request_id: string;
  department_id: string;
  department_name: string;
  requested_by: string;
  target_resource_id: string | null;
  resource_name: string;
  resource_type: string;
  requested_amount: number;
  unit: string;
  estimated_cost_usd: number;
  priority: "LOW" | "MEDIUM" | "HIGH" | "URGENT";
  justification: string;
  status: "PENDING" | "APPROVED" | "REJECTED";
  chairman_note: string;
  created_at: string;
  processed_at: string | null;
}

export interface LiveSystemResources {
  measured_at: string;
  hostname: string;
  platform: string;
  cpu_cores: number;
  ram_total_gb: number;
  ram_used_gb: number;
  ram_free_gb: number;
  ram_free_pct: number;
  disk_root: string;
  disk_total_gb: number | null;
  disk_used_gb: number | null;
  disk_free_gb: number | null;
  disk_free_pct: number | null;
}

function nowStr(): string {
  const d = new Date();
  const p = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`;
}

function getGroupResourcesPath(): string {
  return path.join(getGroupRoot(), "00-TAI-NGUYEN-TAP-DOAN", "TAI-NGUYEN", "group_resources.json");
}

function getResourceRequestsPath(): string {
  return path.join(getGroupRoot(), "00-TAI-NGUYEN-TAP-DOAN", "TAI-NGUYEN", "resource_requests.json");
}

export function measureLiveSystemResources(): LiveSystemResources {
  const totalMem = os.totalmem();
  const freeMem = os.freemem();
  const usedMem = Math.max(0, totalMem - freeMem);
  const toGb = (bytes: number) => Math.round((bytes / 1024 ** 3) * 10) / 10;

  const root = getGroupRoot();
  let diskTotalGb: number | null = null;
  let diskFreeGb: number | null = null;
  let diskUsedGb: number | null = null;
  let diskFreePct: number | null = null;

  try {
    if (typeof (fs as any).statfsSync === "function") {
      const st = (fs as any).statfsSync(root);
      const totalBytes = Number(st.blocks) * Number(st.bsize);
      const freeBytes = Number(st.bavail) * Number(st.bsize);
      if (totalBytes > 0) {
        diskTotalGb = toGb(totalBytes);
        diskFreeGb = toGb(freeBytes);
        diskUsedGb = Math.max(0, Math.round((diskTotalGb - diskFreeGb) * 10) / 10);
        diskFreePct = Math.round((freeBytes / totalBytes) * 100);
      }
    }
  } catch {
    // Keep null honestly if OS refuses statfs
  }

  return {
    measured_at: nowStr(),
    hostname: os.hostname(),
    platform: `${os.type()} ${os.release()} (${os.arch()})`,
    cpu_cores: os.cpus().length,
    ram_total_gb: toGb(totalMem),
    ram_used_gb: toGb(usedMem),
    ram_free_gb: toGb(freeMem),
    ram_free_pct: totalMem > 0 ? Math.round((freeMem / totalMem) * 100) : 0,
    disk_root: path.parse(root).root || root,
    disk_total_gb: diskTotalGb,
    disk_used_gb: diskUsedGb,
    disk_free_gb: diskFreeGb,
    disk_free_pct: diskFreePct,
  };
}

function ensureResourceRequests(): ResourceRequestItem[] {
  const p = getResourceRequestsPath();
  const existing = readJsonSafe<ResourceRequestItem[] | null>(p, null);
  if (existing) return existing;

  const seed: ResourceRequestItem[] = [
    {
      request_id: "RES-REQ-001",
      department_id: "orch-marketing",
      department_name: "PHÒNG MARKETING",
      requested_by: "Giám đốc Phòng Marketing (MKT-T-004)",
      target_resource_id: "RES-PROXY-PROFILES",
      resource_name: "Bổ sung 30 Proxy sạch & Profile Antidetect cho cụm kênh mới",
      resource_type: "EXTERNAL_QUOTA",
      requested_amount: 30,
      unit: "profile",
      estimated_cost_usd: 45,
      priority: "HIGH",
      justification: "Kho hiện còn 4/20 profile trống — cần bổ sung để triển khai chiến dịch đa kênh có gắn UTM.",
      status: "PENDING",
      chairman_note: "",
      created_at: nowStr(),
      processed_at: null,
    },
    {
      request_id: "RES-REQ-002",
      department_id: "orch-san-pham-cong-nghe",
      department_name: "KHỐI SẢN PHẨM & CÔNG NGHỆ",
      requested_by: "Khối Sản phẩm & Công nghệ",
      target_resource_id: "RES-AI-TOKENS",
      resource_name: "Nạp API Key Google Gemini Image & Veo 3 (20 triệu token)",
      resource_type: "AI_COMPUTE_BUDGET",
      requested_amount: 20,
      unit: "triệu token",
      estimated_cost_usd: 30,
      priority: "HIGH",
      justification: "Mở khóa năng lực Sinh Ảnh & Sinh Video chuyên biệt (đang BLOCKED_CAPABILITY do thiếu Key).",
      status: "PENDING",
      chairman_note: "",
      created_at: nowStr(),
      processed_at: null,
    },
  ];
  writeJsonSafe(p, seed);
  return seed;
}

export function getResourcesOverview() {
  const poolJson = readJsonSafe<any>(getGroupResourcesPath(), {
    shared_pool: [],
    department_execution_caps: {},
    department_allocations: {},
  });
  const liveHost = measureLiveSystemResources();
  const requests = ensureResourceRequests();
  const cfg = getCompanyConfig();

  const sharedPool: ResourcePoolItem[] = (poolJson.shared_pool || []).map((item: any) => {
    const total = Number(item.total_capacity ?? 1);
    const used = Number(item.used_amount ?? 0);
    const remaining = Math.max(0, Math.round((total - used) * 100) / 100);
    const remainingPct = total > 0 ? Math.max(0, Math.min(100, Math.round((remaining / total) * 100))) : 0;
    return {
      ...item,
      total_capacity: total,
      used_amount: used,
      remaining_amount: remaining,
      remaining_pct: remainingPct,
      unit: item.unit || "đơn vị",
      measurement_source: item.measurement_source || "Đăng ký trong group_resources.json",
    };
  });

  const deptCaps = (cfg.departments_registry || []).map((d: any) => {
    const cap = poolJson.department_execution_caps?.[d.id] || {
      max_concurrent_workers: 2,
      daily_budget_usd: 5,
      spent_today_usd: 0,
      max_retries: 2,
    };
    const remUsd = Math.max(0, Math.round((Number(cap.daily_budget_usd) - Number(cap.spent_today_usd)) * 100) / 100);
    return {
      department_id: d.id,
      department_name: d.name,
      max_concurrent_workers: cap.max_concurrent_workers,
      daily_budget_usd: cap.daily_budget_usd,
      spent_today_usd: cap.spent_today_usd,
      remaining_today_usd: remUsd,
      max_retries: cap.max_retries,
      allocated_resource_ids: poolJson.department_allocations?.[d.id] || [],
    };
  });

  return {
    live_host: liveHost,
    shared_pool: sharedPool,
    department_caps: deptCaps,
    resource_requests: requests,
    summary: {
      total_pool_items: sharedPool.length,
      low_capacity_count: sharedPool.filter((r) => (r.remaining_pct ?? 100) <= 25).length,
      pending_requests_count: requests.filter((r) => r.status === "PENDING").length,
      total_pending_usd: requests
        .filter((r) => r.status === "PENDING")
        .reduce((acc, r) => acc + Number(r.estimated_cost_usd || 0), 0),
    },
  };
}

export function createResourceRequest(payload: {
  department_id: string;
  requested_by?: string;
  target_resource_id?: string | null;
  resource_name: string;
  resource_type?: string;
  requested_amount: number;
  unit?: string;
  estimated_cost_usd?: number;
  priority?: "LOW" | "MEDIUM" | "HIGH" | "URGENT";
  justification: string;
}): ResourceRequestItem {
  const cfg = getCompanyConfig();
  const dept = (cfg.departments_registry || []).find((d: any) => d.id === payload.department_id);
  const requests = ensureResourceRequests();
  const item: ResourceRequestItem = {
    request_id: `RES-REQ-${String(requests.length + 1).padStart(3, "0")}`,
    department_id: payload.department_id,
    department_name: dept?.name || payload.department_id,
    requested_by: payload.requested_by?.trim() || (dept?.name || "Phòng ban"),
    target_resource_id: payload.target_resource_id || null,
    resource_name: payload.resource_name.trim(),
    resource_type: payload.resource_type || "AI_COMPUTE_BUDGET",
    requested_amount: Number(payload.requested_amount || 1),
    unit: payload.unit?.trim() || "đơn vị",
    estimated_cost_usd: Number(payload.estimated_cost_usd || 0),
    priority: payload.priority || "HIGH",
    justification: payload.justification.trim(),
    status: "PENDING",
    chairman_note: "",
    created_at: nowStr(),
    processed_at: null,
  };
  requests.unshift(item);
  writeJsonSafe(getResourceRequestsPath(), requests);
  return item;
}

export function processResourceRequest(
  requestId: string,
  decision: "APPROVED" | "REJECTED",
  chairmanNote = ""
): ResourceRequestItem {
  const requests = ensureResourceRequests();
  const idx = requests.findIndex((r) => r.request_id === requestId);
  if (idx === -1) throw new Error(`Không tìm thấy phiếu yêu cầu tài nguyên '${requestId}'`);
  const item = { ...requests[idx] };
  item.status = decision;
  item.chairman_note = chairmanNote.trim() || (decision === "APPROVED" ? "Chủ tịch đã phê duyệt cấp bổ sung." : "Chủ tịch từ chối.");
  item.processed_at = nowStr();
  requests[idx] = item;
  writeJsonSafe(getResourceRequestsPath(), requests);

  // If APPROVED, automatically credit capacity into group_resources.json
  if (decision === "APPROVED") {
    const p = getGroupResourcesPath();
    const poolJson = readJsonSafe<any>(p, { shared_pool: [], department_execution_caps: {}, department_allocations: {} });
    const pool: any[] = poolJson.shared_pool || [];
    const target = item.target_resource_id ? pool.find((x) => x.id === item.target_resource_id) : null;
    if (target) {
      target.total_capacity = Number(target.total_capacity || 0) + Number(item.requested_amount || 0);
      target.status = "ACTIVE";
      if (!target.allocated_to.includes(item.department_id) && !target.allocated_to.includes("ALL_ORCHESTRATORS")) {
        target.allocated_to.push(item.department_id);
      }
    } else {
      pool.push({
        id: `RES-CUSTOM-${pool.length + 1}`,
        name: item.resource_name,
        type: item.resource_type,
        unit: item.unit,
        total_capacity: item.requested_amount,
        used_amount: 0,
        status: "ACTIVE",
        measurement_source: `Phê duyệt từ ${item.request_id}`,
        notes: item.justification,
        allocated_to: [item.department_id],
      });
    }
    poolJson.shared_pool = pool;
    poolJson.updated_at = nowStr();
    writeJsonSafe(p, poolJson);
  }
  return item;
}

export function updateResourcePoolItem(payload: {
  id?: string;
  name?: string;
  type?: string;
  unit?: string;
  total_capacity?: number;
  used_amount?: number;
  status?: string;
  notes?: string;
  allocated_to?: string[];
}): ResourcePoolItem {
  const p = getGroupResourcesPath();
  const poolJson = readJsonSafe<any>(p, { shared_pool: [], department_execution_caps: {}, department_allocations: {} });
  const pool: any[] = poolJson.shared_pool || [];

  if (payload.id) {
    const existing = pool.find((x) => x.id === payload.id);
    if (existing) {
      if (payload.total_capacity !== undefined) existing.total_capacity = Number(payload.total_capacity);
      if (payload.used_amount !== undefined) existing.used_amount = Number(payload.used_amount);
      if (payload.status) existing.status = payload.status;
      if (payload.notes !== undefined) existing.notes = payload.notes;
      if (Array.isArray(payload.allocated_to)) existing.allocated_to = payload.allocated_to;
      poolJson.updated_at = nowStr();
      writeJsonSafe(p, poolJson);
      return existing;
    }
  }

  const created: ResourcePoolItem = {
    id: payload.id || `RES-${String(pool.length + 1).padStart(3, "0")}`,
    name: (payload.name || "Tài nguyên mới").trim(),
    type: payload.type || "GENERAL",
    unit: payload.unit || "đơn vị",
    total_capacity: Number(payload.total_capacity ?? 10),
    used_amount: Number(payload.used_amount ?? 0),
    status: payload.status || "ACTIVE",
    measurement_source: "Cập nhật trực tiếp bởi Chủ tịch trên Web Portal",
    notes: payload.notes || "",
    allocated_to: payload.allocated_to?.length ? payload.allocated_to : ["ALL_ORCHESTRATORS"],
  };
  pool.unshift(created);
  poolJson.shared_pool = pool;
  poolJson.updated_at = nowStr();
  writeJsonSafe(p, poolJson);
  return created;
}
