/**
 * NextAI Artifact Validation & Immutable Acceptance Gate (RT-07 · Spec Section 7.4, 7.6, AC-10, AC-12, AC-13)
 * - Strictly validates output paths within BUSINESS DATA/OUT (blocks IN/, symlinks, junctions, disallowed types).
 * - Computes SHA-256 & byte size from actual disk bytes; marks `.json`/`.jsonl` as hidden_from_chairman=true.
 * - Enforces independent reviewer rule + immutable runtime_acceptance receipt + atomic outbox enqueue + idempotent projection.
 */

import { execFileSync } from "child_process";
import crypto from "crypto";
import fs from "fs";
import path from "path";
import {
  RuntimeApiError,
  type RuntimeAcceptanceRecord,
  type RuntimeArtifactRecord,
  type RuntimeCheckReceiptRecord,
  type RuntimeRunRecord,
} from "./contracts";
import { drainRuntimeOutbox } from "./event-projector";
import {
  authorizeRunAccess,
  computeMachineCheckAttestation,
  verifyMachineCheckAttestation,
  type AuthenticatedPrincipal,
} from "./policy";
import { getRuntimeStore, type RuntimeStore } from "./store";
import { assertSafePathWithinRoot, resolveCanonicalWithAncestors } from "./workspace-service";

// Unified canonical business-folder slugs matching src/lib/business-data-service.ts:113 (Priority 2!)
const DEPT_FOLDER_SLUG_OVERRIDES: Record<string, string> = {
  "orch-vp-chu-tich": "van-phong-chu-tich",
  "orch-ban-giam-sat": "ban-giam-sat",
  "orch-ceo": "tong-giam-doc-ceo",
  "orch-nhap-khau": "phong-nhap-khau",
  "orch-thiet-ke": "phong-thiet-ke",
  "orch-san-xuat": "phong-quan-ly-san-xuat",
  "orch-kho-dong-don": "phong-kho-dong-don",
  "orch-kinh-doanh-online": "phong-kinh-doanh-online",
  "orch-kinh-doanh": "phong-kinh-doanh",
  "orch-marketing": "phong-marketing",
  "orch-san-pham-cong-nghe": "khoi-cong-nghe-san-pham",
  "orch-tai-chinh": "phong-tai-chinh-ke-toan",
  "orch-nhan-su": "phong-nhan-su",
  "orch-van-hanh-ho-tro": "khoi-van-hanh-ho-tro",
  "orch-dau-tu-du-an": "ban-dau-tu-du-an",
};

const DEPT_CODE_OVERRIDES: Record<string, string> = {
  "orch-vp-chu-tich": "VPCT",
  "orch-ban-giam-sat": "BGS",
  "orch-ceo": "CEO",
  "orch-nhap-khau": "NK",
  "orch-thiet-ke": "TK",
  "orch-san-xuat": "SX",
  "orch-kho-dong-don": "KDD",
  "orch-kinh-doanh-online": "KDOL",
  "orch-kinh-doanh": "KD",
  "orch-marketing": "MKT",
  "orch-san-pham-cong-nghe": "SPCN",
  "orch-tai-chinh": "TC",
  "orch-nhan-su": "NS",
  "orch-van-hanh-ho-tro": "VHHT",
  "orch-dau-tu-du-an": "DTDA",
};

const ROOT_DELIVERABLE_NAMING_RX = /_PHONG-([A-Z0-9-]+)_\d{2}_\d{2}_\d{4}\.[a-z0-9]+$/i;

function findGitRootAncestor(startDir: string, stopAtRoot: string): string | null {
  let cur = path.resolve(startDir);
  const boundary = path.resolve(stopAtRoot);
  for (let depth = 0; depth < 20; depth++) {
    if (fs.existsSync(path.join(cur, ".git"))) return cur;
    if (cur.toLowerCase() === boundary.toLowerCase()) break;
    const parent = path.dirname(cur);
    if (!parent || parent === cur) break;
    cur = parent;
  }
  return null;
}

function resolveDepartmentOutputAllowlist(
  groupRoot: string,
  departmentId: string
): { allowedSlugs: Set<string>; allowedCodes: Set<string> } {
  const deptId = String(departmentId || "").trim();
  const allowedSlugs = new Set<string>();
  const allowedCodes = new Set<string>();
  if (!deptId) {
    return { allowedSlugs, allowedCodes };
  }
  allowedSlugs.add(deptId.toLowerCase());
  if (DEPT_FOLDER_SLUG_OVERRIDES[deptId]) {
    allowedSlugs.add(DEPT_FOLDER_SLUG_OVERRIDES[deptId]);
  }
  if (DEPT_CODE_OVERRIDES[deptId]) {
    const c = DEPT_CODE_OVERRIDES[deptId];
    allowedCodes.add(c.toUpperCase());
    allowedSlugs.add(c.toLowerCase());
    allowedSlugs.add(`phong-${c.toLowerCase()}`);
  }
  if (["orch-vp-chu-tich", "orch-ceo"].includes(deptId)) {
    allowedSlugs.add("chu-tich");
  }

  const cfgPath = path.join(
    groupRoot,
    "00-HE-THONG-THONG-TIN-CHUNG",
    "01-DINH-HUONG-TAM-NHIN",
    "company.config.json"
  );
  if (fs.existsSync(cfgPath)) {
    try {
      const cfg = JSON.parse(fs.readFileSync(cfgPath, "utf-8"));
      const depts: any[] = Array.isArray(cfg?.departments_registry) ? cfg.departments_registry : [];
      const selfDept = depts.find((d) => String(d?.id || "").trim() === deptId);
      if (selfDept) {
        if (selfDept.code) {
          const code = String(selfDept.code).trim();
          allowedCodes.add(code.toUpperCase());
          allowedSlugs.add(code.toLowerCase());
          allowedSlugs.add(`phong-${code.toLowerCase()}`);
        }
        if (selfDept.name) {
          const slug = asciiSlug(String(selfDept.name));
          if (slug) allowedSlugs.add(slug);
        }
      }
    } catch {
      // Fall back to canonical static map above if config JSON cannot be read
    }
  }
  return { allowedSlugs, allowedCodes };
}

function asciiSlug(input: string): string {
  return (input || "")
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/đ/g, "d")
    .replace(/Đ/g, "D")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 48);
}

export function isManualCheckName(name: string): boolean {
  return /^(manual_review|manual:|human:|director_review|chairman_review)/i.test(String(name || "").trim());
}

const SENSITIVE_SOURCE_BASENAME_RX =
  /^(\.env(\..+)?|id_rsa|id_ed25519|runtime_client_tokens\.json|runtime_v2\.sqlite(-wal|-shm)?|.*\.(key|pem|p12|pfx|jks))$/i;
const SENSITIVE_SOURCE_SEGMENT_RX = /(^|[\\/])(browser_sessions|secrets|credentials|\.git)([\\/]|$)/i;

function assertNotSensitiveSourcePath(candidatePath: string): void {
  const base = path.basename(candidatePath);
  if (SENSITIVE_SOURCE_BASENAME_RX.test(base) || SENSITIVE_SOURCE_SEGMENT_RX.test(candidatePath)) {
    throw new RuntimeApiError(
      403,
      "WORKSPACE_ESCAPE_BLOCKED",
      `Chặn xuất tệp thuộc vùng nhạy cảm / bí mật: '${base}'.`
    );
  }
}

const ALLOWED_EXTENSIONS = new Set([
  ".md",
  ".txt",
  ".html",
  ".pdf",
  ".docx",
  ".xlsx",
  ".csv",
  ".png",
  ".jpg",
  ".jpeg",
  ".webp",
  ".svg",
  ".json",
  ".jsonl",
]);

const HIDDEN_CHAIRMAN_EXTENSIONS = new Set([".json", ".jsonl"]);

function guessMediaType(ext: string): string {
  switch (ext) {
    case ".md":
      return "text/markdown";
    case ".txt":
      return "text/plain";
    case ".html":
      return "text/html";
    case ".pdf":
      return "application/pdf";
    case ".docx":
      return "application/vnd.openxmlformats-officedocument.wordprocessingml.document";
    case ".xlsx":
      return "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";
    case ".csv":
      return "text/csv";
    case ".png":
      return "image/png";
    case ".jpg":
    case ".jpeg":
      return "image/jpeg";
    case ".webp":
      return "image/webp";
    case ".svg":
      return "image/svg+xml";
    case ".json":
      return "application/json";
    case ".jsonl":
      return "application/x-ndjson";
    default:
      return "application/octet-stream";
  }
}

export interface ExportArtifactInput {
  output_relative_path: string;
  artifact_role?: string;
  content?: Buffer | string;
  source_file_path?: string;
  exporter_version?: string;
}

/**
 * Exports or registers an artifact strictly inside `<store.root>/BUSINESS DATA/OUT`.
 * Blocks any attempt to write into `BUSINESS DATA/IN` or escape via `..` / symlinks / Windows junctions (AC-12).
 */
export function exportAndValidateArtifact(
  store: RuntimeStore,
  runId: string,
  input: ExportArtifactInput,
  principal?: AuthenticatedPrincipal
): { artifact: RuntimeArtifactRecord; run: RuntimeRunRecord } {
  const run = store.getRun(runId);
  if (!run) {
    throw new RuntimeApiError(404, "RESOURCE_NOT_FOUND", `Không tìm thấy run '${runId}'.`);
  }
  if (principal) {
    authorizeRunAccess(principal, run, "export_artifact");
  }

  const outRoot = path.join(store.root, "BUSINESS DATA", "OUT");
  fs.mkdirSync(outRoot, { recursive: true });
  const canonicalOutRoot = resolveCanonicalWithAncestors(outRoot);

  const relNorm = String(input.output_relative_path || "")
    .replace(/\\/g, "/")
    .replace(/^\/+/, "");
  if (!relNorm) {
    throw new RuntimeApiError(400, "INVALID_REQUEST", "Thiếu output_relative_path.");
  }

  // Explicitly detect attempts targeting BUSINESS DATA/IN even if passed via relative traversal
  const candidateAbs = path.isAbsolute(input.output_relative_path)
    ? input.output_relative_path
    : path.resolve(canonicalOutRoot, relNorm);

  const canonicalTarget = assertSafePathWithinRoot({
    allowedRoot: canonicalOutRoot,
    candidatePath: candidateAbs,
    groupRoot: store.root,
    forWrite: true,
  });

  const ext = path.extname(canonicalTarget).toLowerCase();
  if (!ALLOWED_EXTENSIONS.has(ext)) {
    throw new RuntimeApiError(
      422,
      "POLICY_BLOCKED",
      `Định dạng file '${ext || "(không có đuôi)"}' không nằm trong allowlist xuất báo cáo.`
    );
  }

  // CRIT-02: Require explicit content OR workspace-scoped source_file_path — forbid adopting untracked disk files!
  if (input.content === undefined && !input.source_file_path) {
    throw new RuntimeApiError(
      400,
      "INVALID_REQUEST",
      "Bắt buộc phải cung cấp 'content' hoặc 'source_file_path' từ workspace cô lập khi xuất artifact (cấm nhận vơ tệp có sẵn trên ổ đĩa)."
    );
  }

  // CRIT-02 (F-01/F-03): Enforce strict ownership, immutability & zero overwrite/duplicate registration!
  const targetRelFromOut = path.relative(canonicalOutRoot, canonicalTarget).replace(/\\/g, "/");
  const normalizedOutRel = `BUSINESS DATA/OUT/${targetRelFromOut}`;
  const existingArt = store.findArtifactByOutputPath(normalizedOutRel);
  if (existingArt) {
    if (existingArt.run_id !== runId) {
      const ownerRun = store.getRun(existingArt.run_id);
      if (ownerRun && ownerRun.department_id && run.department_id && ownerRun.department_id !== run.department_id) {
        throw new RuntimeApiError(
          403,
          "SCOPE_DENIED",
          `Đường dẫn đầu ra '${normalizedOutRel}' đã thuộc sở hữu của phòng '${ownerRun.department_id}' (run '${ownerRun.id}').`
        );
      }
      throw new RuntimeApiError(
        409,
        "VERSION_CONFLICT",
        `Đường dẫn đầu ra '${normalizedOutRel}' đã được ghi bởi run khác ('${existingArt.run_id}') — cấm ghi đè artifact.`
      );
    }
    throw new RuntimeApiError(
      409,
      "VERSION_CONFLICT",
      `Đường dẫn đầu ra '${normalizedOutRel}' đã được xuất bởi run '${runId}' — cấm ghi đè hoặc đăng ký trùng vai trò trên cùng một tệp.`
    );
  }

  // CRIT-02: Unconditionally forbid colliding with ANY pre-existing unowned file on disk!
  if (fs.existsSync(canonicalTarget)) {
    throw new RuntimeApiError(
      409,
      "VERSION_CONFLICT",
      `Tệp '${normalizedOutRel}' đã tồn tại sẵn trên ổ đĩa và không thuộc sở hữu run '${runId}' — cấm chiếm hữu hoặc ghi đè tệp có sẵn.`
    );
  }

  // HIGH-02: Strict ALLOWLIST department ownership for BUSINESS DATA/OUT/!
  const relSegments = targetRelFromOut.split("/").filter(Boolean);
  for (const seg of relSegments) {
    if (seg.startsWith("_") || seg.startsWith(".")) {
      throw new RuntimeApiError(
        403,
        "WORKSPACE_ESCAPE_BLOCKED",
        `Chặn đường dẫn đầu ra chứa thư mục/tệp nội bộ '${seg}' trong BUSINESS DATA/OUT.`
      );
    }
  }
  if (!run.department_id) {
    throw new RuntimeApiError(
      403,
      "SCOPE_DENIED",
      `Run '${runId}' không có department_id hợp lệ — chặn xuất tệp vào BUSINESS DATA/OUT.`
    );
  }
  const { allowedSlugs, allowedCodes } = resolveDepartmentOutputAllowlist(store.root, run.department_id);
  const firstSegment = (relSegments[0] || "").toLowerCase();
  if (relSegments.length > 1) {
    // Nested path: firstSegment MUST be in this department's explicit ALLOWLIST!
    if (!allowedSlugs.has(firstSegment)) {
      throw new RuntimeApiError(
        403,
        "SCOPE_DENIED",
        `Run thuộc phòng '${run.department_id}' không được xuất tệp vào thư mục '${firstSegment}' (chỉ được phép vào thư mục sở hữu: ${[...allowedSlugs].join(", ")}).`
      );
    }
  } else {
    // Root-level file in BUSINESS DATA/OUT/: MUST carry _PHONG-<OWN_CODE>_<DD_MM_YYYY>.<ext>!
    const baseName = relSegments[0] || "";
    const namingMatch = ROOT_DELIVERABLE_NAMING_RX.exec(baseName);
    const matchedCode = namingMatch ? namingMatch[1].toUpperCase() : "";
    if (!matchedCode || !allowedCodes.has(matchedCode)) {
      throw new RuntimeApiError(
        403,
        "SCOPE_DENIED",
        `Tệp tại gốc BUSINESS DATA/OUT ('${baseName}') bắt buộc tuân thủ quy ước '_PHONG-<MÃ>_<DD_MM_YYYY>.<ext>' thuộc mã phòng sở hữu (${[...allowedCodes].join(", ")}) hoặc đặt trong thư mục con của phòng '${run.department_id}'.`
      );
    }
  }

  // HIGH-03 & NEW-MED-02: Fail-CLOSED read-only integrity check on GIT_WORKTREE and SHARED_READONLY (including nested subdirs)!
  if (run.policy_snapshot?.permission_mode === "read-only" && run.workspace_id) {
    const wsCheck = store.getWorkspace(run.workspace_id);
    if (!wsCheck || !fs.existsSync(wsCheck.canonical_path)) {
      throw new RuntimeApiError(
        403,
        "POLICY_BLOCKED",
        `Run '${runId}' chạy ở chế độ read-only nhưng workspace '${run.workspace_id}' không tồn tại để xác minh tính nguyên vẹn.`
      );
    }
    const gitRoot =
      wsCheck.kind === "GIT_WORKTREE"
        ? wsCheck.canonical_path
        : wsCheck.kind === "SHARED_READONLY"
        ? findGitRootAncestor(wsCheck.canonical_path, store.root) || (wsCheck.base_commit ? wsCheck.canonical_path : null)
        : null;
    if (gitRoot) {
      let dirtyOutput = "";
      try {
        const relSub =
          wsCheck.kind === "SHARED_READONLY" && path.resolve(gitRoot) !== path.resolve(wsCheck.canonical_path)
            ? path.relative(gitRoot, wsCheck.canonical_path)
            : "";
        const gitArgs = relSub
          ? ["-C", gitRoot, "status", "--porcelain", "--", relSub]
          : ["-C", gitRoot, "status", "--porcelain"];
        dirtyOutput = execFileSync("git", gitArgs, {
          encoding: "utf-8",
          stdio: ["ignore", "pipe", "pipe"],
        }).trim();
      } catch (e: any) {
        throw new RuntimeApiError(
          403,
          "POLICY_BLOCKED",
          `Không thể xác minh trạng thái sạch git cho workspace read-only '${wsCheck.id}' (fail-closed): ${e?.message || "git status thất bại"}.`
        );
      }
      if (dirtyOutput) {
        const dirtyLines = dirtyOutput
          .split(/\r?\n/)
          .map((l) => l.trim())
          .filter(Boolean)
          .filter((line) => {
            if (wsCheck.kind !== "SHARED_READONLY") return true;
            const filePart = line.slice(3).replace(/^"|"$/g, "").replace(/\\/g, "/");
            return !(
              filePart.startsWith("BUSINESS DATA/OUT/") ||
              filePart.startsWith("00-BAO-CAO-CHU-TICH/runtime_v2.sqlite")
            );
          });
        if (dirtyLines.length > 0) {
          throw new RuntimeApiError(
            403,
            "POLICY_BLOCKED",
            `Run '${runId}' chạy ở chế độ read-only nhưng workspace ${wsCheck.kind} '${wsCheck.id}' có thay đổi tệp trái phép (${dirtyLines[0]}).`
          );
        }
      }
    }
  }

  if (input.content !== undefined) {
    fs.mkdirSync(path.dirname(canonicalTarget), { recursive: true });
    fs.writeFileSync(canonicalTarget, input.content);
  } else if (input.source_file_path) {
    // F-03 / PROBE-05: NEVER fall back to store.root when run has no isolated workspace!
    if (!run.workspace_id) {
      throw new RuntimeApiError(
        403,
        "WORKSPACE_ESCAPE_BLOCKED",
        `Run '${runId}' không có workspace cô lập — chặn xuất file từ đường dẫn nguồn '${input.source_file_path}'.`
      );
    }
    const ws = store.getWorkspace(run.workspace_id);
    if (!ws || ws.lifecycle !== "ACTIVE") {
      throw new RuntimeApiError(
        403,
        "WORKSPACE_ESCAPE_BLOCKED",
        `Workspace '${run.workspace_id}' không tồn tại hoặc không còn ACTIVE để đọc tệp nguồn.`
      );
    }
    const safeSrc = assertSafePathWithinRoot({
      allowedRoot: ws.canonical_path,
      candidatePath: input.source_file_path,
      groupRoot: store.root,
      forWrite: false,
    });
    assertNotSensitiveSourcePath(safeSrc);
    if (!fs.existsSync(safeSrc)) {
      throw new RuntimeApiError(404, "RESOURCE_NOT_FOUND", `Không tìm thấy file nguồn '${input.source_file_path}'.`);
    }
    fs.mkdirSync(path.dirname(canonicalTarget), { recursive: true });
    fs.copyFileSync(safeSrc, canonicalTarget);
  }

  if (!fs.existsSync(canonicalTarget)) {
    throw new RuntimeApiError(404, "RESOURCE_NOT_FOUND", `Artifact chưa tồn tại trên ổ đĩa: '${relNorm}'.`);
  }

  const bytes = fs.readFileSync(canonicalTarget);
  const sha256 = crypto.createHash("sha256").update(bytes).digest("hex");
  const relativeFromOut = path.relative(canonicalOutRoot, canonicalTarget).replace(/\\/g, "/");
  const hiddenFromChairman = HIDDEN_CHAIRMAN_EXTENSIONS.has(ext);
  const checks = [
    "canonical_path_within_out",
    "not_in_readonly_in_dir",
    `extension_allowlisted:${ext}`,
    bytes.length > 0 ? "non_empty_bytes" : "empty_bytes_warning",
  ];
  const errors: string[] = [];
  if (bytes.length === 0) {
    errors.push("File xuất rỗng (0 bytes).");
  }

  const artifact = store.recordArtifact({
    run_id: runId,
    output_relative_path: `BUSINESS DATA/OUT/${relativeFromOut}`,
    artifact_role: (input.artifact_role || "primary_report").trim() || "primary_report",
    media_type: guessMediaType(ext),
    byte_size: bytes.length,
    sha256,
    validation_result: {
      valid: errors.length === 0,
      checks,
      errors,
      hidden_from_chairman: hiddenFromChairman,
    },
    exporter_version: input.exporter_version || "2.3.0",
  });

  let updatedRun = run;
  if (run.run_state === "SUCCEEDED" && run.acceptance_state === "NOT_READY" && artifact.validation_result.valid) {
    updatedRun = store.transitionRun(runId, {
      acceptance_state: "PENDING",
      event_type: "ACCEPTANCE_READY",
      event_payload: { artifact_id: artifact.id, sha256 },
    });
  }

  return { artifact, run: updatedRun };
}

export interface RecordCheckReceiptInput {
  check_name: string;
  check_kind?: "MACHINE" | "MANUAL";
  mode?: "execute" | "attest";
  passed?: boolean;
  command?: string;
  exit_code?: number | null;
  artifact_sha256?: string;
  output_text?: string;
  output_digest?: string;
  detail?: string;
  expected_artifact_catalog_sha256?: string;
  execution_id?: string;
  commit_sha?: string;
  tree_digest?: string;
}

/**
 * v2.4 Finding #3: Deterministic digest of the active verified artifact catalog for a run.
 * Changing, adding, or superseding ANY artifact changes this digest and invalidates stale manual approvals!
 */
export function computeArtifactCatalogSha256(artifacts: RuntimeArtifactRecord[]): string {
  const active = (artifacts || [])
    .filter((a) => a.validation_result?.valid && !(a.validation_result as any)?.superseded_by_epoch)
    .map((a) => [
      String(a.artifact_role || "primary_report"),
      String(a.output_relative_path || "").replace(/\\/g, "/"),
      String(a.sha256 || ""),
    ])
    .sort((x, y) => x.join("|").localeCompare(y.join("|")));
  return crypto.createHash("sha256").update(JSON.stringify(active), "utf-8").digest("hex");
}

export interface EffectiveCheckStatus {
  check_name: string;
  check_kind: "MACHINE" | "MANUAL";
  status: "PASSED" | "FAILED" | "MISSING" | "STALE_CATALOG";
  passed: boolean;
  receipt_id?: string;
  reviewer_actor?: string;
  artifact_sha256?: string;
  artifact_catalog_sha256?: string;
  execution_id?: string;
  commit_sha?: string;
  tree_digest?: string;
  exit_code?: number | null;
  command?: string;
  detail?: string;
  recorded_at?: string;
}

/**
 * Single source of truth for effective check state shared by BOTH server acceptance (`submitAcceptanceDecision`)
 * AND Web Portal API/UI (`GET /api/runtime/v1/runs/[id]` -> `RuntimeCoordinatorV2Panel`).
 * - Latest-wins chronological evaluation (newer FAIL ALWAYS invalidates older PASS!).
 * - MACHINE receipts MUST pass HMAC attestation, exit_code === 0, task_revision, non-executing actor, and active artifact SHA.
 * - MANUAL receipts MUST match BOTH `run.task_revision` AND current `artifact_catalog_sha256` (changing artifacts requires re-review!).
 */
export function evaluateEffectiveCheckReceipts(
  root: string,
  run: RuntimeRunRecord,
  activeValidArtifacts: RuntimeArtifactRecord[],
  persistedReceipts: RuntimeCheckReceiptRecord[]
): {
  catalogSha: string;
  validMachineReceiptsByName: Map<string, RuntimeCheckReceiptRecord>;
  failedMachineReceiptsByName: Map<string, RuntimeCheckReceiptRecord>;
  validManualReceiptsByName: Map<string, RuntimeCheckReceiptRecord>;
  failedManualReceiptsByName: Map<string, RuntimeCheckReceiptRecord>;
  staleManualReceiptsByName: Map<string, RuntimeCheckReceiptRecord>;
  effectiveChecks: Record<string, EffectiveCheckStatus>;
} {
  const catalogSha = computeArtifactCatalogSha256(activeValidArtifacts);
  const verifiedSet = new Set(activeValidArtifacts.map((a) => a.sha256));
  const validMachineReceiptsByName = new Map<string, RuntimeCheckReceiptRecord>();
  const failedMachineReceiptsByName = new Map<string, RuntimeCheckReceiptRecord>();
  const validManualReceiptsByName = new Map<string, RuntimeCheckReceiptRecord>();
  const failedManualReceiptsByName = new Map<string, RuntimeCheckReceiptRecord>();
  const staleManualReceiptsByName = new Map<string, RuntimeCheckReceiptRecord>();
  const effectiveChecks: Record<string, EffectiveCheckStatus> = {};

  for (const r of persistedReceipts) {
    if (r.task_revision !== run.task_revision) continue;
    const expectedKindForName = isManualCheckName(r.check_name) ? "MANUAL" : "MACHINE";
    // HIGH-04: Ignore any mismatched (check_name, check_kind) receipt so a MANUAL receipt can NEVER spoof a MACHINE check!
    if (r.check_kind !== expectedKindForName) continue;
    if (r.check_kind === "MACHINE") {
      const shaBoundOk = verifiedSet.size === 0 || (Boolean(r.artifact_sha256) && verifiedSet.has(r.artifact_sha256));
      let hmacOk = false;
      try {
        hmacOk = verifyMachineCheckAttestation(root, r);
      } catch {
        hmacOk = false;
      }
      const actorOk = !run.employee_id || r.reviewer_actor !== run.employee_id;
      if (r.passed && r.exit_code === 0 && shaBoundOk && hmacOk && actorOk) {
        validMachineReceiptsByName.set(r.check_name, r);
        failedMachineReceiptsByName.delete(r.check_name);
        effectiveChecks[r.check_name] = {
          check_name: r.check_name,
          check_kind: "MACHINE",
          status: "PASSED",
          passed: true,
          receipt_id: r.id,
          reviewer_actor: r.reviewer_actor,
          artifact_sha256: r.artifact_sha256,
          artifact_catalog_sha256: r.artifact_catalog_sha256,
          execution_id: r.execution_id,
          commit_sha: r.commit_sha,
          tree_digest: r.tree_digest,
          exit_code: r.exit_code,
          command: r.command,
          detail: r.detail,
          recorded_at: r.recorded_at,
        };
      } else {
        validMachineReceiptsByName.delete(r.check_name);
        failedMachineReceiptsByName.set(r.check_name, r);
        const failReason = !r.passed || r.exit_code !== 0
          ? `exit=${r.exit_code}`
          : !shaBoundOk
            ? "artifact_sha_stale"
            : !hmacOk
              ? "hmac_invalid"
              : "self_attestation_blocked";
        effectiveChecks[r.check_name] = {
          check_name: r.check_name,
          check_kind: "MACHINE",
          status: "FAILED",
          passed: false,
          receipt_id: r.id,
          reviewer_actor: r.reviewer_actor,
          artifact_sha256: r.artifact_sha256,
          artifact_catalog_sha256: r.artifact_catalog_sha256,
          execution_id: r.execution_id,
          commit_sha: r.commit_sha,
          tree_digest: r.tree_digest,
          exit_code: r.exit_code,
          command: r.command,
          detail: `${failReason}: ${r.detail || r.command}`,
          recorded_at: r.recorded_at,
        };
      }
    } else if (r.check_kind === "MANUAL") {
      const reviewerOk = !run.employee_id || r.reviewer_actor !== run.employee_id;
      const catalogBoundOk = Boolean(r.artifact_catalog_sha256) && r.artifact_catalog_sha256 === catalogSha;
      if (r.passed && reviewerOk && catalogBoundOk) {
        validManualReceiptsByName.set(r.check_name, r);
        failedManualReceiptsByName.delete(r.check_name);
        staleManualReceiptsByName.delete(r.check_name);
        effectiveChecks[r.check_name] = {
          check_name: r.check_name,
          check_kind: "MANUAL",
          status: "PASSED",
          passed: true,
          receipt_id: r.id,
          reviewer_actor: r.reviewer_actor,
          artifact_sha256: r.artifact_sha256,
          artifact_catalog_sha256: r.artifact_catalog_sha256,
          detail: r.detail,
          recorded_at: r.recorded_at,
        };
      } else if (r.passed && reviewerOk && !catalogBoundOk) {
        validManualReceiptsByName.delete(r.check_name);
        failedManualReceiptsByName.delete(r.check_name);
        staleManualReceiptsByName.set(r.check_name, r);
        effectiveChecks[r.check_name] = {
          check_name: r.check_name,
          check_kind: "MANUAL",
          status: "STALE_CATALOG",
          passed: false,
          receipt_id: r.id,
          reviewer_actor: r.reviewer_actor,
          artifact_sha256: r.artifact_sha256,
          artifact_catalog_sha256: r.artifact_catalog_sha256,
          detail: "Danh mục artifact đã thay đổi sau lần duyệt tay trước — bắt buộc duyệt lại.",
          recorded_at: r.recorded_at,
        };
      } else {
        validManualReceiptsByName.delete(r.check_name);
        staleManualReceiptsByName.delete(r.check_name);
        failedManualReceiptsByName.set(r.check_name, r);
        effectiveChecks[r.check_name] = {
          check_name: r.check_name,
          check_kind: "MANUAL",
          status: "FAILED",
          passed: false,
          receipt_id: r.id,
          reviewer_actor: r.reviewer_actor,
          artifact_sha256: r.artifact_sha256,
          artifact_catalog_sha256: r.artifact_catalog_sha256,
          detail: r.detail || "manual_review_failed",
          recorded_at: r.recorded_at,
        };
      }
    }
  }

  return {
    catalogSha,
    validMachineReceiptsByName,
    failedMachineReceiptsByName,
    validManualReceiptsByName,
    failedManualReceiptsByName,
    staleManualReceiptsByName,
    effectiveChecks,
  };
}

// NEW-CRIT-01: ONLY pure, read-only, in-process artifact verification checks are executable in Web Portal HTTP routes!
// NEVER execute untrusted workspace package.json scripts or workspace node_modules binaries inside the Web Portal process!
// Code checks (`typecheck_pass`, `unit_tests_pass`, etc.) MUST be executed out-of-band by an independent verifier holding `runtime:worker_attest`.
export const PURE_ARTIFACT_EXECUTABLE_CHECKS = new Set([
  "artifact_schema_valid",
  "artifact_non_empty",
  "artifact_integrity",
  "file_naming_compliance",
]);

export function isPureArtifactExecutableCheck(checkName: string): boolean {
  return PURE_ARTIFACT_EXECUTABLE_CHECKS.has(String(checkName || "").trim().toLowerCase());
}

function executeAllowlistedServerMachineCheck(
  store: RuntimeStore,
  _run: RuntimeRunRecord,
  checkName: string,
  activeArtifacts: RuntimeArtifactRecord[],
  boundSha: string
): { command: string; exitCode: number; passed: boolean; outputText: string; detail: string } {
  const normalized = checkName.trim().toLowerCase();
  if (!PURE_ARTIFACT_EXECUTABLE_CHECKS.has(normalized)) {
    throw new RuntimeApiError(
      422,
      "POLICY_BLOCKED",
      `Kiểm tra '${checkName}' không được phép chạy trực tiếp trong tiến trình Web Portal vì an toàn cô lập (chỉ cho phép kiểm tra artifact thuần in-process: ${[...PURE_ARTIFACT_EXECUTABLE_CHECKS].join(", ")}; các bài test/typecheck mã nguồn bắt buộc chạy ngoài và chứng thực qua scope 'runtime:worker_attest').`
    );
  }

  if (normalized === "artifact_schema_valid" || normalized === "artifact_non_empty" || normalized === "artifact_integrity") {
    const targetArts = boundSha ? activeArtifacts.filter((a) => a.sha256 === boundSha) : activeArtifacts;
    if (targetArts.length === 0) {
      return {
        command: `server:verify:${normalized}`,
        exitCode: 1,
        passed: false,
        outputText: "No active valid artifacts found on disk for this run.",
        detail: "Không tìm thấy artifact hiệu lực trên ổ đĩa.",
      };
    }
    const problems: string[] = [];
    for (const art of targetArts) {
      const abs = path.resolve(store.root, art.output_relative_path);
      if (!fs.existsSync(abs)) {
        problems.push(`missing:${art.output_relative_path}`);
        continue;
      }
      const raw = fs.readFileSync(abs);
      if (raw.length === 0) {
        problems.push(`empty:${art.output_relative_path}`);
        continue;
      }
      const actualSha = crypto.createHash("sha256").update(raw).digest("hex");
      if (actualSha !== art.sha256) {
        problems.push(`sha_mismatch:${art.output_relative_path}`);
        continue;
      }
      if (art.output_relative_path.toLowerCase().endsWith(".json")) {
        try {
          JSON.parse(raw.toString("utf-8"));
        } catch {
          problems.push(`invalid_json:${art.output_relative_path}`);
        }
      }
    }
    const ok = problems.length === 0;
    const outputText = ok
      ? `Verified ${targetArts.length} artifact(s): non-empty, SHA-256 intact, schema valid.`
      : `Artifact validation failed: ${problems.join("; ")}`;
    return {
      command: `server:verify:${normalized}`,
      exitCode: ok ? 0 : 1,
      passed: ok,
      outputText,
      detail: outputText.slice(0, 500),
    };
  }

  // file_naming_compliance
  const visibleArts = activeArtifacts.filter((a) => !a.validation_result?.hidden_from_chairman);
  if (visibleArts.length === 0) {
    return {
      command: "server:verify:file_naming_compliance",
      exitCode: 1,
      passed: false,
      outputText: "No visible deliverables found to verify naming convention.",
      detail: "Không có tệp đầu ra để kiểm tra quy ước đặt tên.",
    };
  }
  const bad = visibleArts.filter((a) => !ROOT_DELIVERABLE_NAMING_RX.test(path.basename(a.output_relative_path)));
  const ok = bad.length === 0;
  const outputText = ok
    ? `Naming OK for ${visibleArts.length} deliverable(s).`
    : `Non-compliant filenames: ${bad.map((a) => path.basename(a.output_relative_path)).join(", ")}`;
  return {
    command: "server:verify:file_naming_compliance",
    exitCode: ok ? 0 : 1,
    passed: ok,
    outputText,
    detail: outputText.slice(0, 500),
  };
}

/**
 * Priority 2 & CRIT-01 (v2.3): Persists a cryptographically attested machine check receipt OR
 * independent manual check receipt bound to `(run_id, task_id, task_revision, artifact_sha256)`.
 * - Ordinary `runtime:run` callers CANNOT forge `MACHINE` pass receipts: they MUST either use
 *   `mode: "execute"` (server executes allowlisted check & signs HMAC) OR hold `"runtime:worker_attest"`
 *   with an independent non-executing actor identity!
 */
export function recordCheckReceiptForRun(
  store: RuntimeStore,
  principal: AuthenticatedPrincipal,
  runId: string,
  input: RecordCheckReceiptInput
): RuntimeCheckReceiptRecord {
  const run = store.getRun(runId);
  if (!run) {
    throw new RuntimeApiError(404, "RESOURCE_NOT_FOUND", `Không tìm thấy run '${runId}'.`);
  }
  authorizeRunAccess(principal, run, "record_check_receipt");

  const checkName = String(input.check_name || "").trim();
  if (!checkName) {
    throw new RuntimeApiError(400, "INVALID_REQUEST", "Thiếu tên tiêu chí kiểm tra (check_name).");
  }
  const expectedKind: "MACHINE" | "MANUAL" = isManualCheckName(checkName) ? "MANUAL" : "MACHINE";
  // HIGH-04: Reject mismatched (check_name, check_kind) so MANUAL can NEVER spoof a MACHINE check or vice versa!
  if (input.check_kind && input.check_kind !== expectedKind) {
    throw new RuntimeApiError(
      422,
      "POLICY_BLOCKED",
      `Tiêu chí '${checkName}' bắt buộc phải có loại '${expectedKind}', không được ghi loại '${input.check_kind}'.`
    );
  }
  const kind: "MACHINE" | "MANUAL" = expectedKind;
  const mode: "execute" | "attest" = input.mode === "execute" ? "execute" : "attest";

  // Bind against active verified artifacts of THIS run on disk!
  const activeArtifacts = store
    .listArtifactsForRun(runId)
    .filter((a) => a.validation_result?.valid && !(a.validation_result as any)?.superseded_by_epoch);
  const catalogSha = computeArtifactCatalogSha256(activeArtifacts);
  if (
    input.expected_artifact_catalog_sha256 &&
    String(input.expected_artifact_catalog_sha256).trim() !== catalogSha
  ) {
    throw new RuntimeApiError(
      409,
      "VERSION_CONFLICT",
      `Danh mục artifact đã thay đổi (${catalogSha.slice(0, 12)} != ${String(input.expected_artifact_catalog_sha256).slice(0, 12)}) — cần kiểm tra lại phiên bản tệp hiện tại.`
    );
  }
  let boundSha = String(input.artifact_sha256 || "").trim();
  if (boundSha) {
    const matched = activeArtifacts.find((a) => a.sha256 === boundSha);
    if (!matched) {
      throw new RuntimeApiError(
        409,
        "VERSION_CONFLICT",
        `artifact_sha256 '${boundSha.slice(0, 12)}' không khớp với bất kỳ artifact hiệu lực nào của run '${runId}'.`
      );
    }
    const abs = path.resolve(store.root, matched.output_relative_path);
    if (!fs.existsSync(abs) || crypto.createHash("sha256").update(fs.readFileSync(abs)).digest("hex") !== boundSha) {
      throw new RuntimeApiError(
        409,
        "VERSION_CONFLICT",
        `Artifact '${matched.output_relative_path}' trên ổ đĩa không còn khớp SHA-256 khi ghi biên nhận kiểm tra.`
      );
    }
  } else if (kind === "MACHINE" && mode !== "execute" && activeArtifacts.length > 0) {
    // CRIT-01: NEVER auto-bind artifact_sha256 for attested MACHINE submissions!
    throw new RuntimeApiError(
      422,
      "POLICY_BLOCKED",
      `Biên nhận kiểm tra máy '${checkName}' bắt buộc phải chỉ định tường minh artifact_sha256 khi run đã có artifact hiệu lực.`
    );
  } else if (activeArtifacts.length > 0) {
    boundSha = activeArtifacts[0].sha256;
  }

  if (kind === "MANUAL") {
    if (!principal.scopes.has("runtime:accept")) {
      throw new RuntimeApiError(403, "SCOPE_DENIED", "Cần quyền 'runtime:accept' để ghi nhận biên nhận duyệt tay.");
    }
    if (run.employee_id && principal.actor_id === run.employee_id) {
      throw new RuntimeApiError(
        403,
        "POLICY_BLOCKED",
        `Cấm tự duyệt tay: '${principal.actor_id}' là nhân sự thực thi run '${runId}'.`
      );
    }
    return store.recordCheckReceipt({
      run_id: run.id,
      task_id: run.task_id,
      task_revision: run.task_revision,
      check_name: checkName,
      check_kind: "MANUAL",
      passed: input.passed === true,
      command: "",
      exit_code: null,
      artifact_sha256: boundSha,
      artifact_catalog_sha256: catalogSha,
      reviewer_actor: principal.actor_id,
      output_digest: "",
      detail: String(input.detail || `Duyệt tay bởi ${principal.actor_id}`).slice(0, 500),
    });
  }

  // MACHINE check path A: Server-executed allowlisted verification (`mode: "execute"`)
  if (mode === "execute") {
    if (!principal.scopes.has("runtime:run") && !principal.scopes.has("runtime:accept") && !principal.scopes.has("runtime:worker_attest")) {
      throw new RuntimeApiError(403, "SCOPE_DENIED", "Thiếu quyền thực thi kiểm tra máy trên server.");
    }
    const execRes = executeAllowlistedServerMachineCheck(store, run, checkName, activeArtifacts, boundSha);
    const rawOutputHash = crypto.createHash("sha256").update(execRes.outputText || "", "utf-8").digest("hex");
    const attestedDigest = computeMachineCheckAttestation(store.root, {
      run_id: run.id,
      task_id: run.task_id,
      task_revision: run.task_revision,
      check_name: checkName,
      command: execRes.command.slice(0, 300),
      exit_code: execRes.exitCode,
      passed: execRes.passed,
      artifact_sha256: boundSha,
      raw_output_hash: rawOutputHash,
    });
    return store.recordCheckReceipt({
      run_id: run.id,
      task_id: run.task_id,
      task_revision: run.task_revision,
      check_name: checkName,
      check_kind: "MACHINE",
      passed: execRes.passed,
      command: execRes.command.slice(0, 300),
      exit_code: execRes.exitCode,
      artifact_sha256: boundSha,
      artifact_catalog_sha256: catalogSha,
      execution_id: String(input.execution_id || ""),
      commit_sha: String(input.commit_sha || ""),
      tree_digest: String(input.tree_digest || ""),
      reviewer_actor: `server-verifier:${principal.actor_id}`,
      output_digest: attestedDigest,
      detail: execRes.detail.slice(0, 500),
    });
  }

  // MACHINE check path B: Worker/CI Attestation (`mode: "attest"`) — requires dedicated `runtime:worker_attest` scope + independent actor!
  if (!principal.scopes.has("runtime:worker_attest")) {
    throw new RuntimeApiError(
      403,
      "SCOPE_DENIED",
      "Chỉ worker/hệ thống kiểm thử có scope 'runtime:worker_attest' mới được nộp biên nhận MACHINE trực tiếp (agent thông thường phải dùng mode='execute')."
    );
  }
  if (run.employee_id && principal.actor_id === run.employee_id) {
    throw new RuntimeApiError(
      403,
      "POLICY_BLOCKED",
      `Cấm tự chứng thực kiểm tra máy: '${principal.actor_id}' là nhân sự thực thi run '${runId}'.`
    );
  }

  const command = String(input.command || "").trim();
  if (!command) {
    throw new RuntimeApiError(
      422,
      "POLICY_BLOCKED",
      `Biên nhận kiểm tra máy '${checkName}' bắt buộc phải có lệnh thực thi (command).`
    );
  }
  if (input.exit_code === undefined || input.exit_code === null || !Number.isFinite(Number(input.exit_code))) {
    throw new RuntimeApiError(
      422,
      "POLICY_BLOCKED",
      `Biên nhận kiểm tra máy '${checkName}' bắt buộc phải có mã thoát (exit_code).`
    );
  }
  const exitCode = Number(input.exit_code);
  const effectivePassed = input.passed === true && exitCode === 0;
  const rawOutputHash = crypto
    .createHash("sha256")
    .update(
      String(input.output_text || input.output_digest || input.detail || `${run.id}:${command}:${exitCode}`),
      "utf-8"
    )
    .digest("hex");
  const attestedDigest = computeMachineCheckAttestation(store.root, {
    run_id: run.id,
    task_id: run.task_id,
    task_revision: run.task_revision,
    check_name: checkName,
    command: command.slice(0, 300),
    exit_code: exitCode,
    passed: effectivePassed,
    artifact_sha256: boundSha,
    raw_output_hash: rawOutputHash,
  });

  return store.recordCheckReceipt({
    run_id: run.id,
    task_id: run.task_id,
    task_revision: run.task_revision,
    check_name: checkName,
    check_kind: "MACHINE",
    passed: effectivePassed,
    command: command.slice(0, 300),
    exit_code: exitCode,
    artifact_sha256: boundSha,
    artifact_catalog_sha256: catalogSha,
    execution_id: String(input.execution_id || ""),
    commit_sha: String(input.commit_sha || ""),
    tree_digest: String(input.tree_digest || ""),
    reviewer_actor: principal.actor_id,
    output_digest: attestedDigest,
    detail: String(input.detail || `cmd="${command}" exit=${exitCode}`).slice(0, 500),
  });
}

export interface SubmitAcceptanceInput {
  decision: "PASSED" | "FAILED" | "SUPERSEDED";
  reason?: string;
  checks?: Array<{ name: string; passed: boolean; detail?: string }>;
  artifact_hashes?: string[];
  expected_artifact_catalog_sha256?: string;
  criteria_version?: number;
  expected_run_version?: number;
  successor_run_id?: string | null;
}

/**
 * AC-10, AC-13 & F-01/F-02 Hardening:
 * - Enforces principal scope (`runtime:accept`) and department ownership (`authorizeRunAccess`) — PROBE-03.
 * - Server owns ALL acceptance guardrails: caller flags cannot weaken independent-reviewer or artifact requirements — PROBE-01.
 * - Recomputes live SHA-256 of EVERY recorded artifact from disk; missing/tampered file rejects 409 VERSION_CONFLICT — PROBE-01.
 * - Rejects PASSED whenever ANY required or evidence check has `passed !== true` — PROBE-01 & PROBE-02.
 * - Rejects mismatched `criteria_version` vs run's locked policy snapshot.
 * - Commits immutable runtime_acceptance + outbox row atomically and drains outbox to update agent_tasks.json idempotently.
 */
export function submitAcceptanceDecision(
  store: RuntimeStore = getRuntimeStore(),
  principal: AuthenticatedPrincipal,
  runId: string,
  input: SubmitAcceptanceInput
): {
  receipt: RuntimeAcceptanceRecord;
  run: RuntimeRunRecord;
  outbox_operation_id: string | null;
  projection: { applied: number; skipped_already_applied: number; failed: number };
} {
  const run = store.getRun(runId);
  if (!run) {
    throw new RuntimeApiError(404, "RESOURCE_NOT_FOUND", `Không tìm thấy run '${runId}'.`);
  }

  // F-01 / PROBE-03: Resource-level department authorization & scope verification!
  if (!principal.scopes.has("runtime:accept")) {
    throw new RuntimeApiError(403, "SCOPE_DENIED", "Principal không có scope 'runtime:accept'.");
  }
  authorizeRunAccess(principal, run, "submit_acceptance");

  // F-02: Enforce locked criteria_version from server policy_snapshot
  const lockedCriteriaVersion = Number(run.policy_snapshot?.criteria_version || 1);
  if (input.criteria_version !== undefined && Number(input.criteria_version) !== lockedCriteriaVersion) {
    throw new RuntimeApiError(
      409,
      "VERSION_CONFLICT",
      `criteria_version (${input.criteria_version}) không khớp phiên bản tiêu chí đã khóa (${lockedCriteriaVersion}) của run '${runId}'.`
    );
  }

  if (input.decision === "PASSED" && run.run_state !== "SUCCEEDED") {
    throw new RuntimeApiError(
      409,
      "VERSION_CONFLICT",
      `Không thể nghiệm thu PASSED khi run đang ở trạng thái ${run.run_state} (bắt buộc phải SUCCEEDED).`
    );
  }

  // F-02 / PROBE-01: Unconditionally enforce independent reviewer — caller CANNOT pass allow_self_approval!
  if (run.employee_id && principal.actor_id === run.employee_id) {
    throw new RuntimeApiError(
      403,
      "POLICY_BLOCKED",
      `Cấm tự nghiệm thu: '${principal.actor_id}' là nhân sự thực thi run '${runId}', cần Chủ tịch hoặc người duyệt độc lập.`
    );
  }

  // Re-verify live SHA-256 on disk for ALL active recorded artifacts (non-superseded by epoch rewind)
  const artifacts = store.listArtifactsForRun(runId);
  const activeArtifacts = artifacts.filter((a) => !(a.validation_result as any)?.superseded_by_epoch);
  const validArtifacts = activeArtifacts.filter((a) => a.validation_result?.valid);
  const verifiedHashes: string[] = [];

  for (const art of validArtifacts) {
    const abs = path.resolve(store.root, art.output_relative_path);
    if (!fs.existsSync(abs)) {
      if (input.decision === "PASSED") {
        throw new RuntimeApiError(
          409,
          "VERSION_CONFLICT",
          `Artifact '${art.output_relative_path}' không còn tồn tại trên ổ đĩa — không thể nghiệm thu PASSED.`
        );
      }
      continue;
    }
    const actualHash = crypto.createHash("sha256").update(fs.readFileSync(abs)).digest("hex");
    if (actualHash !== art.sha256) {
      throw new RuntimeApiError(
        409,
        "VERSION_CONFLICT",
        `Hash artifact '${art.output_relative_path}' trên ổ đĩa đã thay đổi sau khi xuất (${actualHash.slice(0, 12)} != ${art.sha256.slice(0, 12)}).`
      );
    }
    verifiedHashes.push(actualHash);
  }

  // F-02 / PROBE-01: Server-owned artifact requirement (caller CANNOT pass require_artifacts: false!)
  const serverArtifactPolicy = String(run.policy_snapshot?.artifact_policy || "REQUIRED");
  if (input.decision === "PASSED" && serverArtifactPolicy !== "NO_ARTIFACT_REQUIRED" && verifiedHashes.length === 0) {
    throw new RuntimeApiError(
      422,
      "POLICY_BLOCKED",
      `Run '${runId}' chưa có artifact hợp lệ nào được xác thực hash trên ổ đĩa để nghiệm thu PASSED.`
    );
  }

  // F-02 / PROBE-01: Never blindly accept caller-supplied artifact_hashes!
  if (input.decision === "PASSED" && Array.isArray(input.artifact_hashes) && input.artifact_hashes.length > 0) {
    const verifiedSet = new Set(verifiedHashes);
    const unverified = input.artifact_hashes.filter((h) => !verifiedSet.has(h));
    if (unverified.length > 0) {
      throw new RuntimeApiError(
        409,
        "VERSION_CONFLICT",
        `Caller gửi artifact_hashes chưa được server xác thực từ ổ đĩa (${unverified[0]}).`
      );
    }
  }

  // F-02 / PROBE-01 & PROBE-02 + Priority 2 (v2.3):
  // - Verify required_artifact_roles against active disk-verified artifacts
  // - Machine checks MUST come from persisted MACHINE receipts bound to (run_id, task_revision, artifact_sha256)
  // - Manual checks require independent reviewer confirmation & record reviewer_actor!
  const verifiedSet = new Set(verifiedHashes);
  const serverChecks: Array<{
    name: string;
    passed: boolean;
    detail?: string;
    check_kind?: "MACHINE" | "MANUAL";
    receipt_id?: string;
    reviewer_actor?: string;
  }> = [
    { name: "run_state_succeeded", passed: run.run_state === "SUCCEEDED", check_kind: "MACHINE" },
    {
      name: "artifacts_verified",
      passed: serverArtifactPolicy === "NO_ARTIFACT_REQUIRED" || verifiedHashes.length > 0,
      detail: `${verifiedHashes.length} artifact(s) verified on disk`,
      check_kind: "MACHINE",
    },
    {
      name: "independent_reviewer",
      passed: principal.actor_id !== run.employee_id,
      check_kind: "MANUAL",
      reviewer_actor: principal.actor_id,
    },
  ];

  // Priority 2 & CRIT-02: Enforce DISTINCT artifacts per required_artifact_roles when decision === PASSED!
  if (input.decision === "PASSED") {
    const lockedRoles: string[] = Array.isArray(run.policy_snapshot?.required_artifact_roles)
      ? Array.from(
          new Set(run.policy_snapshot.required_artifact_roles.map((s: any) => String(s || "").trim()).filter(Boolean))
        )
      : [];
    if (lockedRoles.length > 0) {
      const verifiedArtifacts = validArtifacts.filter((a) => verifiedSet.has(a.sha256));
      const usedArtifactIds = new Set<string>();
      const usedPaths = new Set<string>();
      const missingRoles: string[] = [];
      for (const role of lockedRoles) {
        const matched = verifiedArtifacts.find((a) => {
          const r = String(a.artifact_role || "primary_report").trim();
          const pNorm = String(a.output_relative_path || "").toLowerCase();
          return r === role && !usedArtifactIds.has(a.id) && !usedPaths.has(pNorm);
        });
        if (!matched) {
          missingRoles.push(role);
        } else {
          usedArtifactIds.add(matched.id);
          usedPaths.add(String(matched.output_relative_path || "").toLowerCase());
        }
      }
      if (missingRoles.length > 0) {
        throw new RuntimeApiError(
          422,
          "POLICY_BLOCKED",
          `Thiếu artifact độc lập cho vai trò bắt buộc của đầu việc: ${missingRoles.join(", ")}.`
        );
      }
      serverChecks.push({
        name: "required_artifact_roles_present",
        passed: true,
        detail: `Verified ${lockedRoles.length} distinct role artifact(s): ${lockedRoles.join(", ")}`,
        check_kind: "MACHINE",
      });
    }
  }

  // CRIT-01 + v2.4 Finding #3: Shared single-source-of-truth evaluation (latest-wins + catalog binding for MANUAL)!
  const persistedReceipts = store.listCheckReceiptsForRun(runId);
  const verifiedArtifactsList = validArtifacts.filter((a) => verifiedSet.has(a.sha256));
  const evaluated = evaluateEffectiveCheckReceipts(store.root, run, verifiedArtifactsList, persistedReceipts);
  const {
    catalogSha,
    validMachineReceiptsByName,
    failedMachineReceiptsByName,
    validManualReceiptsByName,
    failedManualReceiptsByName,
    staleManualReceiptsByName,
  } = evaluated;

  const providedCatalogSha = String(input.expected_artifact_catalog_sha256 || "").trim();
  if (input.decision === "PASSED" && providedCatalogSha && providedCatalogSha !== catalogSha) {
    throw new RuntimeApiError(
      409,
      "VERSION_CONFLICT",
      `Danh mục artifact đã thay đổi (${catalogSha.slice(0, 12)} != ${providedCatalogSha.slice(0, 12)}) — bắt buộc xem lại tệp mới trước khi duyệt.`
    );
  }
  // CRIT-03: Whenever an earlier manual review became STALE_CATALOG (artifacts changed), caller CANNOT omit expected_artifact_catalog_sha256!
  if (input.decision === "PASSED" && staleManualReceiptsByName.size > 0 && providedCatalogSha !== catalogSha) {
    throw new RuntimeApiError(
      409,
      "VERSION_CONFLICT",
      `Danh mục artifact đã thay đổi sau lần duyệt tay trước (catalog hiện tại: ${catalogSha.slice(0, 12)}) — bắt buộc xác nhận expected_artifact_catalog_sha256 mới và duyệt lại.`
    );
  }

  const callerChecks = Array.isArray(input.checks)
    ? input.checks.map((c) => {
        const name = String(c?.name || "unnamed_check").trim();
        const isManual = isManualCheckName(name);
        return {
          name,
          passed: c?.passed === true,
          ...(c?.detail !== undefined ? { detail: String(c.detail) } : {}),
          check_kind: (isManual ? "MANUAL" : "MACHINE") as "MACHINE" | "MANUAL",
          ...(isManual ? { reviewer_actor: principal.actor_id } : {}),
        };
      })
    : [];

  // CRIT-03: If caller sends inline manual approval alongside explicit artifact_hashes, it must cover ALL active disk artifacts (block stale subset!)
  const hasInlineManualApproval = callerChecks.some((c) => c.check_kind === "MANUAL" && c.passed === true);
  if (
    input.decision === "PASSED" &&
    hasInlineManualApproval &&
    Array.isArray(input.artifact_hashes) &&
    input.artifact_hashes.length > 0 &&
    verifiedHashes.some((h) => !input.artifact_hashes!.includes(h))
  ) {
    throw new RuntimeApiError(
      409,
      "VERSION_CONFLICT",
      "Danh sách artifact_hashes khi duyệt tay không khớp toàn bộ tệp hiệu lực hiện tại trên ổ đĩa — bắt buộc duyệt lại bộ tệp đầy đủ."
    );
  }

  const receiptChecks: Array<{
    name: string;
    passed: boolean;
    detail?: string;
    check_kind: "MACHINE" | "MANUAL";
    receipt_id: string;
    reviewer_actor?: string;
  }> = [];
  for (const r of validMachineReceiptsByName.values()) {
    receiptChecks.push({
      name: r.check_name,
      passed: true,
      detail: `receipt:${r.id} rev:${r.task_revision} sha:${r.artifact_sha256.slice(0, 12)} cmd:${r.command}`,
      check_kind: "MACHINE",
      receipt_id: r.id,
      reviewer_actor: r.reviewer_actor || undefined,
    });
  }
  for (const r of failedMachineReceiptsByName.values()) {
    receiptChecks.push({
      name: r.check_name,
      passed: false,
      detail: `failed_or_unverified_receipt:${r.id} rev:${r.task_revision} exit:${r.exit_code} cmd:${r.command}`,
      check_kind: "MACHINE",
      receipt_id: r.id,
      reviewer_actor: r.reviewer_actor || undefined,
    });
  }
  for (const r of validManualReceiptsByName.values()) {
    receiptChecks.push({
      name: r.check_name,
      passed: true,
      detail: r.detail || `manual_receipt:${r.id}`,
      check_kind: "MANUAL",
      receipt_id: r.id,
      reviewer_actor: r.reviewer_actor,
    });
  }
  for (const r of failedManualReceiptsByName.values()) {
    receiptChecks.push({
      name: r.check_name,
      passed: false,
      detail: r.detail || `failed_manual_receipt:${r.id}`,
      check_kind: "MANUAL",
      receipt_id: r.id,
      reviewer_actor: r.reviewer_actor,
    });
  }

  const mergedChecks = [...serverChecks, ...receiptChecks, ...callerChecks];
  const pendingInlineManualReceipts: string[] = [];

  if (input.decision === "PASSED") {
    // Priority 2 & 4 (F-02): Enforce task-locked required checks — MACHINE checks MUST have persisted attested MACHINE receipts!
    const lockedRequiredChecks: string[] = Array.isArray(run.policy_snapshot?.required_checks)
      ? run.policy_snapshot.required_checks.map((s: any) => String(s || "").trim()).filter(Boolean)
      : [];
    if (lockedRequiredChecks.length > 0) {
      const missingOrInvalid: string[] = [];
      for (const reqName of lockedRequiredChecks) {
        if (isManualCheckName(reqName)) {
          const hasManualReceipt = validManualReceiptsByName.has(reqName);
          const hasFailedManualReceipt = failedManualReceiptsByName.has(reqName);
          const hasStaleManualReceipt = staleManualReceiptsByName.has(reqName);
          // CRIT-03: If an earlier manual receipt became STALE_CATALOG, inline approval is ONLY valid when caller explicitly confirmed current catalogSha!
          const catalogConfirmed = providedCatalogSha === catalogSha;
          const hasCallerManualPass =
            !hasFailedManualReceipt &&
            (!hasStaleManualReceipt || catalogConfirmed) &&
            callerChecks.some((c) => c.name === reqName && c.passed === true);
          if (!hasManualReceipt && !hasCallerManualPass) {
            missingOrInvalid.push(
              hasStaleManualReceipt
                ? `${reqName} (lần duyệt tay trước gắn với danh mục artifact cũ — tệp đã thay đổi nên bắt buộc duyệt lại)`
                : `${reqName} (cần xác nhận duyệt tay đạt bởi người duyệt độc lập)`
            );
          } else if (!hasManualReceipt && hasCallerManualPass) {
            // Defer persistence into atomic acceptance transaction AFTER all validations & version CAS pass!
            pendingInlineManualReceipts.push(reqName);
          }
        } else {
          // MACHINE check: caller checkbox CANNOT bypass missing/failed/unverified attested MACHINE receipt!
          if (!validMachineReceiptsByName.has(reqName)) {
            missingOrInvalid.push(
              `${reqName} (thiếu biên nhận kiểm tra máy đã chứng thực HMAC gắn run=${run.id}, rev=${run.task_revision} và hash artifact)`
            );
          }
        }
      }
      if (missingOrInvalid.length > 0) {
        throw new RuntimeApiError(
          422,
          "POLICY_BLOCKED",
          `Thiếu bằng chứng đạt cho tiêu chí bắt buộc đã khóa: ${missingOrInvalid.join("; ")}.`
        );
      }
    }

    const failedChecks = mergedChecks.filter((c) => c.passed !== true);
    if (failedChecks.length > 0) {
      throw new RuntimeApiError(
        422,
        "POLICY_BLOCKED",
        `Không thể nghiệm thu PASSED khi tiêu chí kiểm tra không đạt: ${failedChecks.map((c) => c.name).join(", ")}.`
      );
    }
  }

  // CRIT-03: Execute acceptance CAS + any inline manual check receipts atomically inside ONE SQLite transaction!
  // If expected_run_version conflicts (409), zero stray MANUAL receipts are written!
  const result = store.withTransaction(() => {
    const accRes = store.recordAcceptance({
      run_id: runId,
      criteria_version: lockedCriteriaVersion,
      artifact_hashes: verifiedHashes,
      checks: mergedChecks,
      decision: input.decision,
      reason: (input.reason || "").trim() || (input.decision === "PASSED" ? "Đạt tiêu chí nghiệm thu." : "Không đạt / Đã bị thay thế."),
      successor_run_id: input.successor_run_id ?? null,
      actor: principal.actor_id,
      expected_run_version: input.expected_run_version,
    });
    for (const reqName of pendingInlineManualReceipts) {
      store.recordCheckReceipt({
        run_id: run.id,
        task_id: run.task_id,
        task_revision: run.task_revision,
        check_name: reqName,
        check_kind: "MANUAL",
        passed: true,
        command: "",
        exit_code: null,
        artifact_sha256: verifiedHashes[0] || "",
        artifact_catalog_sha256: catalogSha,
        reviewer_actor: principal.actor_id,
        output_digest: "",
        detail: `Xác nhận duyệt tay khi nghiệm thu bởi ${principal.actor_id} (catalog:${catalogSha.slice(0, 12)})`,
      });
    }
    return accRes;
  });

  const projection = drainRuntimeOutbox(store);
  return { ...result, projection };
}
