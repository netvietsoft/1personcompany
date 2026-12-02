/**
 * NextAI Artifact Validation & Immutable Acceptance Gate (RT-07 · Spec Section 7.4, 7.6, AC-10, AC-12, AC-13)
 * - Strictly validates output paths within BUSINESS DATA/OUT (blocks IN/, symlinks, junctions, disallowed types).
 * - Computes SHA-256 & byte size from actual disk bytes; marks `.json`/`.jsonl` as hidden_from_chairman=true.
 * - Enforces independent reviewer rule + immutable runtime_acceptance receipt + atomic outbox enqueue + idempotent projection.
 */

import crypto from "crypto";
import fs from "fs";
import path from "path";
import {
  RuntimeApiError,
  type RuntimeAcceptanceRecord,
  type RuntimeArtifactRecord,
  type RuntimeRunRecord,
} from "./contracts";
import { drainRuntimeOutbox } from "./event-projector";
import { authorizeRunAccess, type AuthenticatedPrincipal } from "./policy";
import { getRuntimeStore, type RuntimeStore } from "./store";
import { assertSafePathWithinRoot, resolveCanonicalWithAncestors } from "./workspace-service";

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

  // Priority 1 (F-01/F-03): Enforce department ownership on output target & prevent cross-run artifact overwrite!
  const targetRelFromOut = path.relative(canonicalOutRoot, canonicalTarget).replace(/\\/g, "/");
  const normalizedOutRel = `BUSINESS DATA/OUT/${targetRelFromOut}`;
  const existingArt = store.findArtifactByOutputPath(normalizedOutRel);
  if (existingArt && existingArt.run_id !== runId) {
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

  // If writing into a department subfolder under BUSINESS DATA/OUT/<dept-id-or-code>/..., block targeting ANOTHER department!
  const firstSegment = targetRelFromOut.split("/")[0]?.toLowerCase() || "";
  if (firstSegment && targetRelFromOut.includes("/") && run.department_id) {
    const cfgPath = path.join(
      store.root,
      "00-HE-THONG-THONG-TIN-CHUNG",
      "01-DINH-HUONG-TAM-NHIN",
      "company.config.json"
    );
    if (fs.existsSync(cfgPath)) {
      try {
        const cfg = JSON.parse(fs.readFileSync(cfgPath, "utf-8"));
        const depts: any[] = Array.isArray(cfg?.departments_registry) ? cfg.departments_registry : [];
        const matchedOther = depts.find(
          (d) =>
            d.id !== run.department_id &&
            (String(d.id || "").toLowerCase() === firstSegment ||
              String(d.code || "").toLowerCase() === firstSegment ||
              `phong-${String(d.code || "").toLowerCase()}` === firstSegment)
        );
        if (matchedOther) {
          throw new RuntimeApiError(
            403,
            "SCOPE_DENIED",
            `Run thuộc phòng '${run.department_id}' không được xuất tệp vào thư mục đầu ra của phòng khác ('${matchedOther.id}').`
          );
        }
      } catch (e) {
        if (e instanceof RuntimeApiError) throw e;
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
    media_type: guessMediaType(ext),
    byte_size: bytes.length,
    sha256,
    validation_result: {
      valid: errors.length === 0,
      checks,
      errors,
      hidden_from_chairman: hiddenFromChairman,
    },
    exporter_version: input.exporter_version || "2.0.0",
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

export interface SubmitAcceptanceInput {
  decision: "PASSED" | "FAILED" | "SUPERSEDED";
  reason?: string;
  checks?: Array<{ name: string; passed: boolean; detail?: string }>;
  artifact_hashes?: string[];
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

  // F-02 / PROBE-01 & PROBE-02: Build server mandatory checks + merge caller evidence checks; block PASSED if ANY check failed!
  const serverChecks: Array<{ name: string; passed: boolean; detail?: string }> = [
    { name: "run_state_succeeded", passed: run.run_state === "SUCCEEDED" },
    {
      name: "artifacts_verified",
      passed: serverArtifactPolicy === "NO_ARTIFACT_REQUIRED" || verifiedHashes.length > 0,
      detail: `${verifiedHashes.length} artifact(s) verified on disk`,
    },
    { name: "independent_reviewer", passed: principal.actor_id !== run.employee_id },
  ];
  const callerChecks = Array.isArray(input.checks)
    ? input.checks.map((c) => ({
        name: String(c?.name || "unnamed_check"),
        passed: c?.passed === true,
        ...(c?.detail !== undefined ? { detail: String(c.detail) } : {}),
      }))
    : [];
  const mergedChecks = [...serverChecks, ...callerChecks];

  if (input.decision === "PASSED") {
    // Priority 4 (F-02): Enforce task-locked required checks from server policy_snapshot!
    const lockedRequiredChecks: string[] = Array.isArray(run.policy_snapshot?.required_checks)
      ? run.policy_snapshot.required_checks.map((s: any) => String(s || "").trim()).filter(Boolean)
      : [];
    if (lockedRequiredChecks.length > 0) {
      const passedMap = new Map<string, boolean>();
      for (const c of mergedChecks) {
        if (c.passed === true) passedMap.set(c.name, true);
        else if (!passedMap.has(c.name)) passedMap.set(c.name, false);
      }
      const missingOrUnpassed = lockedRequiredChecks.filter((reqName) => passedMap.get(reqName) !== true);
      if (missingOrUnpassed.length > 0) {
        throw new RuntimeApiError(
          422,
          "POLICY_BLOCKED",
          `Thiếu kết quả đạt cho tiêu chí bắt buộc đã khóa của đầu việc: ${missingOrUnpassed.join(", ")}.`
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

  const result = store.recordAcceptance({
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

  const projection = drainRuntimeOutbox(store);
  return { ...result, projection };
}
