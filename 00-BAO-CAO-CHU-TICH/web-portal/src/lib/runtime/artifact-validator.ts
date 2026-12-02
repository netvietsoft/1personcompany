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
import type { AuthenticatedPrincipal } from "./policy";
import { getRuntimeStore, type RuntimeStore } from "./store";
import { assertSafePathWithinRoot } from "./workspace-service";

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
  input: ExportArtifactInput
): { artifact: RuntimeArtifactRecord; run: RuntimeRunRecord } {
  const run = store.getRun(runId);
  if (!run) {
    throw new RuntimeApiError(404, "RESOURCE_NOT_FOUND", `Không tìm thấy run '${runId}'.`);
  }

  const outRoot = path.join(store.root, "BUSINESS DATA", "OUT");
  fs.mkdirSync(outRoot, { recursive: true });

  const relNorm = String(input.output_relative_path || "")
    .replace(/\\/g, "/")
    .replace(/^\/+/, "");
  if (!relNorm) {
    throw new RuntimeApiError(400, "INVALID_REQUEST", "Thiếu output_relative_path.");
  }

  // Explicitly detect attempts targeting BUSINESS DATA/IN even if passed via relative traversal
  const candidateAbs = path.isAbsolute(input.output_relative_path)
    ? input.output_relative_path
    : path.resolve(outRoot, relNorm);

  const canonicalTarget = assertSafePathWithinRoot({
    allowedRoot: outRoot,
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

  if (input.content !== undefined) {
    fs.mkdirSync(path.dirname(canonicalTarget), { recursive: true });
    fs.writeFileSync(canonicalTarget, input.content);
  } else if (input.source_file_path) {
    const ws = run.workspace_id ? store.getWorkspace(run.workspace_id) : null;
    const allowedSrcRoot = ws ? ws.canonical_path : store.root;
    const safeSrc = assertSafePathWithinRoot({
      allowedRoot: allowedSrcRoot,
      candidatePath: input.source_file_path,
      groupRoot: store.root,
      forWrite: false,
    });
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
  const relativeFromOut = path.relative(outRoot, canonicalTarget).replace(/\\/g, "/");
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
  require_artifacts?: boolean;
  allow_self_approval?: boolean;
}

/**
 * AC-10 & AC-13:
 * - Only SUCCEEDED runs can receive PASSED acceptance.
 * - Verifies exported artifact hashes exist on disk and match recorded SHA-256.
 * - Blocks self-approval (run.employee_id approving their own run) unless explicitly authorized.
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

  if (input.decision === "PASSED" && run.run_state !== "SUCCEEDED") {
    throw new RuntimeApiError(
      409,
      "VERSION_CONFLICT",
      `Không thể nghiệm thu PASSED khi run đang ở trạng thái ${run.run_state} (bắt buộc phải SUCCEEDED).`
    );
  }

  if (!input.allow_self_approval && run.employee_id && principal.actor_id === run.employee_id) {
    throw new RuntimeApiError(
      403,
      "POLICY_BLOCKED",
      `Cấm tự nghiệm thu: '${principal.actor_id}' là nhân sự thực thi run '${runId}', cần Chủ tịch hoặc người duyệt độc lập.`
    );
  }

  const artifacts = store.listArtifactsForRun(runId);
  const validArtifacts = artifacts.filter((a) => a.validation_result?.valid);
  const verifiedHashes: string[] = [];

  for (const art of validArtifacts) {
    const abs = path.join(store.root, art.output_relative_path);
    if (fs.existsSync(abs)) {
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
  }

  if (input.decision === "PASSED" && input.require_artifacts !== false && verifiedHashes.length === 0) {
    throw new RuntimeApiError(
      422,
      "POLICY_BLOCKED",
      `Run '${runId}' chưa có artifact hợp lệ nào được xác thực hash để nghiệm thu PASSED.`
    );
  }

  const hashes = input.artifact_hashes?.length ? input.artifact_hashes : verifiedHashes;
  const checks = input.checks?.length
    ? input.checks
    : [
        { name: "run_state_succeeded", passed: run.run_state === "SUCCEEDED" },
        { name: "artifacts_verified", passed: verifiedHashes.length > 0, detail: `${verifiedHashes.length} artifact(s)` },
        { name: "independent_reviewer", passed: principal.actor_id !== run.employee_id },
      ];

  const result = store.recordAcceptance({
    run_id: runId,
    criteria_version: input.criteria_version || Number(run.policy_snapshot?.criteria_version || 1),
    artifact_hashes: hashes,
    checks,
    decision: input.decision,
    reason: (input.reason || "").trim() || (input.decision === "PASSED" ? "Đạt tiêu chí nghiệm thu." : "Không đạt / Đã bị thay thế."),
    successor_run_id: input.successor_run_id ?? null,
    actor: principal.actor_id,
    expected_run_version: input.expected_run_version,
  });

  const projection = drainRuntimeOutbox(store);
  return { ...result, projection };
}
