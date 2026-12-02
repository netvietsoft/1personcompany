/**
 * NextAI Runtime Policy, Auth Scopes, Emergency Stop Latch (DB-independent) & Rescue Journal
 * Spec Sections 7.5, 10.2, AC-02, AC-08, AC-18, AC-24.
 */

import crypto from "crypto";
import fs from "fs";
import path from "path";
import { checkChairmanPin, getGroupRoot, getSystemControlState, readJsonSafe, writeJsonSafe } from "../corp-service";
import { RuntimeApiError, type RuntimeScope } from "./contracts";

export interface AuthenticatedPrincipal {
  actor_id: string;
  actor_name: string;
  company_id: string;
  scopes: Set<RuntimeScope>;
  allowed_departments: string[] | "*";
  auth_kind: "chairman_pin" | "scoped_token" | "local_chairman";
  token_id?: string;
}

export interface StoredClientToken {
  token_id: string;
  token_hash: string;
  actor_id: string;
  actor_name: string;
  scopes: RuntimeScope[];
  allowed_departments: string[] | "*";
  revoked: boolean;
  expires_at: string | null;
  created_at: string;
}

export interface EmergencyLatchState {
  active: boolean;
  reason: string;
  actor: string;
  updated_at: string;
}

export interface EmergencyJournalEntry {
  journal_id: string;
  timestamp: string;
  action: "EMERGENCY_CANCEL" | "EMERGENCY_STOP_ON" | "EMERGENCY_STOP_OFF";
  actor: string;
  run_id?: string;
  session_id?: string;
  external_agent_id?: string;
  external_turn_id?: string;
  receipt_state: "ACCEPTED" | "CONFIRMED" | "FAILED" | "UNKNOWN" | "UNRESOLVED";
  detail: string;
  reconciled?: boolean;
}

export const RUNTIME_LIMITS = {
  max_prompt_chars: 40_000,
  max_attachments: 8,
  max_payload_bytes: 256_000,
  get max_concurrent_runs(): number {
    const raw = Number(process.env.NEXTAI_RUNTIME_MAX_CONCURRENT || 2);
    return Number.isFinite(raw) && raw >= 1 ? Math.floor(raw) : 2;
  },
  max_depth: 2,
  max_children_active: 2,
  lease_ttl_ms: 30_000,
  lease_renew_ms: 10_000,
  stale_observation_ms: 30_000,
};

const ALL_SCOPES: RuntimeScope[] = [
  "runtime:read",
  "runtime:run",
  "runtime:message",
  "runtime:cancel",
  "runtime:permission",
  "runtime:accept",
  "runtime:worker_attest",
  "triggers:manage",
];

export function getRuntimeAttestationKeyPath(root = getGroupRoot()): string {
  return path.join(root, "00-BAO-CAO-CHU-TICH", "RUNTIME_ATTESTATION.key");
}

/**
 * Per-workspace HMAC-SHA256 secret used to sign & verify MACHINE check receipts (CRIT-01 + v2.4 Finding #4).
 * FAIL-CLOSED: NEVER falls back to a predictable root-derived hash when key I/O or key validation fails!
 */
export function getRuntimeAttestationSecret(root = getGroupRoot()): string {
  const envKeyRaw = process.env.NEXTAI_RUNTIME_ATTESTATION_KEY;
  if (envKeyRaw !== undefined && envKeyRaw.trim().length > 0) {
    const envKey = envKeyRaw.trim();
    if (envKey.length >= 32) return envKey;
    // MED-04: Weak non-empty env key MUST fail closed (NEVER fall through to file!)
    console.error(`[runtime-attestation] ATTESTATION_KEY_UNAVAILABLE source=env code=WEAK_ENV_KEY length=${envKey.length}`);
    throw new RuntimeApiError(
      503,
      "ATTESTATION_KEY_UNAVAILABLE",
      `Biến môi trường NEXTAI_RUNTIME_ATTESTATION_KEY không đạt độ dài tối thiểu 32 ký tự (hiện có ${envKey.length}). Đã dừng ký biên nhận để bảo vệ tính toàn vẹn.`
    );
  }
  const keyPath = getRuntimeAttestationKeyPath(root);
  try {
    if (fs.existsSync(keyPath)) {
      const existing = fs.readFileSync(keyPath, "utf-8").trim();
      if (existing.length >= 32) return existing;
      throw new Error(`Attestation key file is malformed or shorter than 32 characters (length=${existing.length}).`);
    }
    fs.mkdirSync(path.dirname(keyPath), { recursive: true });
    const generated = crypto.randomBytes(32).toString("hex");
    try {
      fs.writeFileSync(keyPath, generated + "\n", { encoding: "utf-8", flag: "wx", mode: 0o600 });
      return generated;
    } catch (e: any) {
      if (e?.code === "EEXIST" && fs.existsSync(keyPath)) {
        const raced = fs.readFileSync(keyPath, "utf-8").trim();
        if (raced.length >= 32) return raced;
      }
      throw e;
    }
  } catch (err: any) {
    const code = String(err?.code || "KEY_IO_ERROR");
    const reason = err instanceof Error ? err.message : String(err);
    // Log operator diagnostics WITHOUT ever logging key contents!
    console.error(`[runtime-attestation] ATTESTATION_KEY_UNAVAILABLE key_path=${keyPath} code=${code} reason=${reason}`);
    throw new RuntimeApiError(
      503,
      "ATTESTATION_KEY_UNAVAILABLE",
      `Không thể đọc hoặc tạo khóa ký biên nhận hợp lệ tại '${path.basename(keyPath)}' (${code}). Đã dừng ký biên nhận để bảo vệ tính toàn vẹn — vui lòng kiểm tra quyền truy cập tệp khóa hoặc khôi phục từ bản sao lưu.`
    );
  }
}

export function getAttestationKeyHealth(root = getGroupRoot()): {
  ready: boolean;
  source: "env" | "file" | "unavailable";
  key_path: string;
  error?: string;
} {
  const keyPath = getRuntimeAttestationKeyPath(root);
  const envKeyRaw = process.env.NEXTAI_RUNTIME_ATTESTATION_KEY;
  if (envKeyRaw !== undefined && envKeyRaw.trim().length > 0) {
    const envKey = envKeyRaw.trim();
    if (envKey.length >= 32) {
      return { ready: true, source: "env", key_path: keyPath };
    }
    return {
      ready: false,
      source: "unavailable",
      key_path: keyPath,
      error: `NEXTAI_RUNTIME_ATTESTATION_KEY shorter than 32 chars (length=${envKey.length})`,
    };
  }
  try {
    if (fs.existsSync(keyPath)) {
      const existing = fs.readFileSync(keyPath, "utf-8").trim();
      if (existing.length >= 32) {
        return { ready: true, source: "file", key_path: keyPath };
      }
      return {
        ready: false,
        source: "unavailable",
        key_path: keyPath,
        error: "Attestation key file shorter than 32 chars",
      };
    }
    return {
      ready: false,
      source: "unavailable",
      key_path: keyPath,
      error: "Attestation key file not initialized yet",
    };
  } catch (err: any) {
    return {
      ready: false,
      source: "unavailable",
      key_path: keyPath,
      error: `${err?.code || "KEY_IO_ERROR"}: ${err instanceof Error ? err.message : String(err)}`,
    };
  }
}

export function computeMachineCheckAttestation(
  root: string,
  fields: {
    run_id: string;
    task_id: string;
    task_revision: number;
    check_name: string;
    command: string;
    exit_code: number;
    passed: boolean;
    artifact_sha256: string;
    raw_output_hash: string;
  }
): string {
  const secret = getRuntimeAttestationSecret(root);
  const payload = [
    fields.run_id,
    fields.task_id,
    String(fields.task_revision),
    fields.check_name,
    fields.command,
    String(fields.exit_code),
    fields.passed ? "1" : "0",
    fields.artifact_sha256 || "",
    fields.raw_output_hash || "",
  ].join("|");
  const sig = crypto.createHmac("sha256", secret).update(payload, "utf-8").digest("hex");
  return `hmac-sha256:${fields.raw_output_hash}:${sig}`;
}

export function verifyMachineCheckAttestation(
  root: string,
  receipt: {
    run_id: string;
    task_id: string;
    task_revision: number;
    check_name: string;
    command: string;
    exit_code: number | null;
    passed: boolean;
    artifact_sha256: string;
    output_digest: string;
  }
): boolean {
  const digest = String(receipt.output_digest || "").trim();
  const match = /^hmac-sha256:([a-f0-9]{64}):([a-f0-9]{64})$/i.exec(digest);
  if (!match || receipt.exit_code === null || !Number.isFinite(Number(receipt.exit_code))) {
    return false;
  }
  let expected = "";
  try {
    expected = computeMachineCheckAttestation(root, {
      run_id: receipt.run_id,
      task_id: receipt.task_id,
      task_revision: receipt.task_revision,
      check_name: receipt.check_name,
      command: receipt.command,
      exit_code: Number(receipt.exit_code),
      passed: receipt.passed,
      artifact_sha256: receipt.artifact_sha256 || "",
      raw_output_hash: match[1].toLowerCase(),
    });
  } catch {
    return false;
  }
  const a = Buffer.from(digest.toLowerCase(), "utf-8");
  const b = Buffer.from(expected.toLowerCase(), "utf-8");
  if (a.length !== b.length) return false;
  return crypto.timingSafeEqual(a, b);
}

function utcIso(): string {
  return new Date().toISOString();
}

export function sha256Hex(input: string): string {
  return crypto.createHash("sha256").update(input, "utf-8").digest("hex");
}

function stableStringify(val: any): string {
  if (val === null || typeof val !== "object") return JSON.stringify(val);
  if (Array.isArray(val)) return `[${val.map(stableStringify).join(",")}]`;
  const keys = Object.keys(val).sort();
  return `{${keys.map((k) => `${JSON.stringify(k)}:${stableStringify(val[k])}`).join(",")}}`;
}

export function computeCanonicalRequestHash(operation: string, resourceTarget: string, body: unknown): string {
  return sha256Hex(`${operation}|${resourceTarget}|${stableStringify(body ?? {})}`);
}

export function getLatchPath(root = getGroupRoot()): string {
  return path.join(root, "00-BAO-CAO-CHU-TICH", "RUNTIME_EMERGENCY_LATCH.json");
}

export function getEmergencyJournalPath(root = getGroupRoot()): string {
  return path.join(root, "00-BAO-CAO-CHU-TICH", "RUNTIME_EMERGENCY_JOURNAL.jsonl");
}

export function getRecoveryCheckpointsPath(root = getGroupRoot()): string {
  return path.join(root, "00-BAO-CAO-CHU-TICH", "RUNTIME_RECOVERY_CHECKPOINTS.json");
}

export function getClientTokensPath(root = getGroupRoot()): string {
  return path.join(root, "00-BAO-CAO-CHU-TICH", "RUNTIME_CLIENT_TOKENS.json");
}

/**
 * DB-independent durable Emergency Stop Latch (Section 7.5):
 * Checks BOTH local latch file AND SYSTEM_CONTROL_STATE.json.
 */
export function getEmergencyStopLatch(root = getGroupRoot()): EmergencyLatchState {
  const latch = readJsonSafe<EmergencyLatchState | null>(getLatchPath(root), null);
  const sysCtrl =
    path.resolve(root) === path.resolve(getGroupRoot())
      ? getSystemControlState()
      : readJsonSafe<{ emergency_stop?: boolean; reason?: string; updated_by?: string; updated_at?: string }>(
          path.join(root, "00-BAO-CAO-CHU-TICH", "SYSTEM_CONTROL_STATE.json"),
          {}
        );
  if (latch?.active) return latch;
  if (sysCtrl.emergency_stop) {
    return {
      active: true,
      reason: sysCtrl.reason || "Dừng khẩn toàn hệ thống đang bật.",
      actor: sysCtrl.updated_by || "Chủ tịch",
      updated_at: sysCtrl.updated_at || utcIso(),
    };
  }
  return { active: false, reason: "", actor: "", updated_at: latch?.updated_at || "" };
}

export function setEmergencyStopLatch(active: boolean, reason = "", actor = "Chủ tịch Tony Phạm", root = getGroupRoot()): EmergencyLatchState {
  const next: EmergencyLatchState = {
    active: Boolean(active),
    reason: reason.trim() || (active ? "Chủ tịch kích hoạt Dừng khẩn." : "Đã tắt Dừng khẩn."),
    actor,
    updated_at: utcIso(),
  };
  writeJsonSafe(getLatchPath(root), next);
  appendEmergencyJournal(
    {
      action: active ? "EMERGENCY_STOP_ON" : "EMERGENCY_STOP_OFF",
      actor,
      receipt_state: "CONFIRMED",
      detail: next.reason,
    },
    root
  );
  return next;
}

export function appendEmergencyJournal(
  entry: Omit<EmergencyJournalEntry, "journal_id" | "timestamp">,
  root = getGroupRoot()
): EmergencyJournalEntry {
  const full: EmergencyJournalEntry = {
    journal_id: `EJ-${Date.now().toString(36).toUpperCase()}-${crypto.randomBytes(2).toString("hex").toUpperCase()}`,
    timestamp: utcIso(),
    ...entry,
  };
  const p = getEmergencyJournalPath(root);
  fs.mkdirSync(path.dirname(p), { recursive: true });
  fs.appendFileSync(p, JSON.stringify(full) + "\n", "utf-8");
  return full;
}

export function readEmergencyJournal(root = getGroupRoot()): EmergencyJournalEntry[] {
  const p = getEmergencyJournalPath(root);
  if (!fs.existsSync(p)) return [];
  const out: EmergencyJournalEntry[] = [];
  for (const line of fs.readFileSync(p, "utf-8").split(/\r?\n/)) {
    if (!line.trim()) continue;
    try {
      out.push(JSON.parse(line));
    } catch {}
  }
  return out;
}

export interface RecoveryCheckpoint {
  run_id: string;
  host_id: string;
  backend: string;
  session_id: string | null;
  external_agent_id: string | null;
  external_turn_id: string | null;
  command_id: string;
  version: number;
  updated_at: string;
}

export function saveRecoveryCheckpoint(cp: RecoveryCheckpoint, root = getGroupRoot()): void {
  const p = getRecoveryCheckpointsPath(root);
  const store = readJsonSafe<{ checkpoints: Record<string, RecoveryCheckpoint> }>(p, { checkpoints: {} });
  store.checkpoints[cp.run_id] = cp;
  writeJsonSafe(p, store);
}

export function getRecoveryCheckpoint(runId: string, root = getGroupRoot()): RecoveryCheckpoint | null {
  const store = readJsonSafe<{ checkpoints: Record<string, RecoveryCheckpoint> }>(getRecoveryCheckpointsPath(root), {
    checkpoints: {},
  });
  return store.checkpoints[runId] || null;
}

export function issueScopedClientToken(params: {
  actor_id: string;
  actor_name: string;
  scopes: RuntimeScope[];
  allowed_departments?: string[] | "*";
  expires_at?: string | null;
  root?: string;
}): { raw_token: string; record: StoredClientToken } {
  const root = params.root || getGroupRoot();
  const rawToken = `nxrt_${crypto.randomBytes(24).toString("hex")}`;
  const rec: StoredClientToken = {
    token_id: `TOK-${Date.now().toString(36).toUpperCase()}-${crypto.randomBytes(2).toString("hex").toUpperCase()}`,
    token_hash: sha256Hex(rawToken),
    actor_id: params.actor_id,
    actor_name: params.actor_name,
    scopes: params.scopes,
    allowed_departments: params.allowed_departments || "*",
    revoked: false,
    expires_at: params.expires_at ?? null,
    created_at: utcIso(),
  };
  const p = getClientTokensPath(root);
  const store = readJsonSafe<{ tokens: StoredClientToken[] }>(p, { tokens: [] });
  store.tokens.push(rec);
  writeJsonSafe(p, store);
  return { raw_token: rawToken, record: rec };
}

export function revokeScopedClientToken(tokenId: string, root = getGroupRoot()): boolean {
  const p = getClientTokensPath(root);
  const store = readJsonSafe<{ tokens: StoredClientToken[] }>(p, { tokens: [] });
  const item = store.tokens.find((t) => t.token_id === tokenId);
  if (!item) return false;
  item.revoked = true;
  writeJsonSafe(p, store);
  return true;
}

/**
 * Verifies whether an authenticated scoped token is still valid (not revoked & not expired).
 * Used by long-lived SSE event streams to terminate revoked/expired clients promptly (F-01).
 */
export function isPrincipalTokenValid(principal: AuthenticatedPrincipal, root = getGroupRoot()): boolean {
  if (principal.auth_kind !== "scoped_token" || !principal.token_id) {
    return true;
  }
  const store = readJsonSafe<{ tokens: StoredClientToken[] }>(getClientTokensPath(root), { tokens: [] });
  const tok = store.tokens.find((t) => t.token_id === principal.token_id);
  if (!tok || tok.revoked) return false;
  if (tok.expires_at && Date.parse(tok.expires_at) <= Date.now()) return false;
  return true;
}

/**
 * Centralized Resource-Level Authorization Helpers (F-01 / U-01):
 * Enforces department ownership on every run, workspace, command, and trigger resource.
 * Global principals (`allowed_departments === "*"`, e.g. Chairman) retain full access.
 */
export function authorizeDepartmentAccess(
  principal: AuthenticatedPrincipal,
  departmentId: string | null | undefined,
  actionLabel = "resource_access"
): void {
  if (principal.allowed_departments === "*") {
    return;
  }
  const dept = String(departmentId || "").trim();
  if (!dept || !principal.allowed_departments.includes(dept)) {
    throw new RuntimeApiError(
      403,
      "SCOPE_DENIED",
      `Không có quyền truy cập phòng ban '${dept || "unknown"}' cho thao tác '${actionLabel}'.`
    );
  }
}

export function authorizeRunAccess(
  principal: AuthenticatedPrincipal,
  run: { id: string; department_id: string },
  actionLabel = "run_access"
): void {
  authorizeDepartmentAccess(principal, run.department_id, `${actionLabel}:${run.id}`);
}

export function authorizeWorkspaceAccess(
  principal: AuthenticatedPrincipal,
  workspace: { id: string; task_id: string; department_id?: string },
  runsForWorkspace: Array<{ department_id: string }>,
  actionLabel = "workspace_access",
  explicitDepartmentId?: string
): void {
  if (principal.allowed_departments === "*") {
    return;
  }
  const ownerDept = String(workspace.department_id || explicitDepartmentId || "").trim();
  if (ownerDept) {
    authorizeDepartmentAccess(principal, ownerDept, `${actionLabel}:${workspace.id}`);
  }
  if (runsForWorkspace.length > 0) {
    for (const r of runsForWorkspace) {
      authorizeDepartmentAccess(principal, r.department_id, `${actionLabel}:${workspace.id}`);
    }
    return;
  }
  if (ownerDept) {
    return;
  }
  throw new RuntimeApiError(
    403,
    "SCOPE_DENIED",
    `Token giới hạn theo phòng ban không được phép thao tác workspace '${workspace.id}' chưa xác định chủ sở hữu phòng ban.`
  );
}

export function authorizeCommandAccess(
  principal: AuthenticatedPrincipal,
  command: { id: string; actor_id: string; run_id: string | null },
  linkedRun: { id: string; department_id: string } | null
): void {
  if (principal.allowed_departments === "*") {
    return;
  }
  if (linkedRun) {
    authorizeRunAccess(principal, linkedRun, `command:${command.id}`);
    return;
  }
  if (command.actor_id !== principal.actor_id) {
    throw new RuntimeApiError(
      403,
      "SCOPE_DENIED",
      `Không có quyền đọc command '${command.id}' thuộc actor khác.`
    );
  }
}

export function authenticateRuntimeRequest(
  headers: Headers,
  requiredScope: RuntimeScope,
  opts: { departmentId?: string; isMutation?: boolean; root?: string } = {}
): AuthenticatedPrincipal {
  const root = opts.root || getGroupRoot();

  // 1. Check Bearer scoped token first (machine / mobile / rescue client)
  const authHeader = (headers.get("authorization") || "").trim();
  if (/^Bearer\s+/i.test(authHeader)) {
    const raw = authHeader.replace(/^Bearer\s+/i, "").trim();
    const hash = sha256Hex(raw);
    const store = readJsonSafe<{ tokens: StoredClientToken[] }>(getClientTokensPath(root), { tokens: [] });
    const tok = store.tokens.find((t) => t.token_hash === hash);
    if (!tok || tok.revoked) {
      throw new RuntimeApiError(401, "AUTH_REQUIRED", "Token không hợp lệ hoặc đã bị thu hồi.");
    }
    if (tok.expires_at && Date.parse(tok.expires_at) < Date.now()) {
      throw new RuntimeApiError(401, "AUTH_REQUIRED", "Token đã hết hạn.");
    }
    const scopes = new Set<RuntimeScope>(tok.scopes);
    if (!scopes.has(requiredScope)) {
      throw new RuntimeApiError(403, "SCOPE_DENIED", `Thiếu quyền '${requiredScope}'.`);
    }
    if (
      opts.departmentId &&
      tok.allowed_departments !== "*" &&
      !tok.allowed_departments.includes(opts.departmentId)
    ) {
      throw new RuntimeApiError(403, "SCOPE_DENIED", `Không có quyền truy cập phòng ban '${opts.departmentId}'.`);
    }
    return {
      actor_id: tok.actor_id,
      actor_name: tok.actor_name,
      company_id: path.basename(root) || "default",
      scopes,
      allowed_departments: tok.allowed_departments,
      auth_kind: "scoped_token",
      token_id: tok.token_id,
    };
  }

  // 2. CSRF / Origin verification on cookie-based browser mutations
  if (opts.isMutation) {
    const origin = (headers.get("origin") || "").trim();
    const host = (headers.get("host") || "").trim();
    if (origin && host) {
      try {
        const originHost = new URL(origin).host.toLowerCase();
        if (originHost !== host.toLowerCase()) {
          throw new RuntimeApiError(403, "SCOPE_DENIED", `Origin '${originHost}' không khớp host '${host}' (CSRF blocked).`);
        }
      } catch (e) {
        if (e instanceof RuntimeApiError) throw e;
        throw new RuntimeApiError(403, "SCOPE_DENIED", "Header Origin không hợp lệ.");
      }
    }
  }

  // 3. Fallback to shared Chairman PIN / local loopback guard (never weakens checkChairmanPin!)
  const pinCheck = checkChairmanPin(headers);
  if (!pinCheck.ok) {
    throw new RuntimeApiError(401, "AUTH_REQUIRED", pinCheck.error || "Yêu cầu xác thực Chủ tịch.");
  }

  return {
    actor_id: "chairman:tony-pham",
    actor_name: "Chủ tịch Tony Phạm",
    company_id: path.basename(root) || "default",
    scopes: new Set<RuntimeScope>(ALL_SCOPES),
    allowed_departments: "*",
    auth_kind: process.env.CHAIRMAN_ACCESS_PIN ? "chairman_pin" : "local_chairman",
  };
}

export function assertNotEmergencyStopped(actionLabel: string, root = getGroupRoot()): void {
  const latch = getEmergencyStopLatch(root);
  if (latch.active) {
    throw new RuntimeApiError(
      423,
      "EMERGENCY_STOP_ACTIVE",
      `Hệ thống đang Dừng khẩn (${latch.reason}) — chặn thao tác '${actionLabel}'. Chỉ cho phép xem, đối soát và hủy phiên.`,
      { retryable: false }
    );
  }
}

export function validatePromptAndPayload(prompt: string, attachmentsCount = 0): void {
  if (prompt.length > RUNTIME_LIMITS.max_prompt_chars) {
    throw new RuntimeApiError(
      422,
      "INVALID_REQUEST",
      `Độ dài prompt (${prompt.length}) vượt ngưỡng cấu hình tối đa ${RUNTIME_LIMITS.max_prompt_chars} ký tự.`
    );
  }
  if (attachmentsCount > RUNTIME_LIMITS.max_attachments) {
    throw new RuntimeApiError(
      422,
      "INVALID_REQUEST",
      `Số tệp đính kèm (${attachmentsCount}) vượt ngưỡng tối đa ${RUNTIME_LIMITS.max_attachments}.`
    );
  }
}

const SECRET_KEYS_RX = /(token|secret|password|api[_-]?key|authorization|cookie|pin|bearer)/i;
const SECRET_VALUE_RX = /\b(sk-[A-Za-z0-9_-]{12,}|EAA[A-Za-z0-9]{20,}|ghp_[A-Za-z0-9]{20,}|nxrt_[a-f0-9]{24,}|AIza[0-9A-Za-z_-]{20,})\b/g;

export function redactSensitiveData<T>(value: T): T {
  if (typeof value === "string") {
    return value.replace(SECRET_VALUE_RX, "[REDACTED]") as unknown as T;
  }
  if (Array.isArray(value)) {
    return value.map((item) => redactSensitiveData(item)) as unknown as T;
  }
  if (value && typeof value === "object") {
    const out: Record<string, any> = {};
    for (const [k, v] of Object.entries(value as Record<string, any>)) {
      if (SECRET_KEYS_RX.test(k)) {
        out[k] = "[REDACTED]";
      } else {
        out[k] = redactSensitiveData(v);
      }
    }
    return out as T;
  }
  return value;
}
