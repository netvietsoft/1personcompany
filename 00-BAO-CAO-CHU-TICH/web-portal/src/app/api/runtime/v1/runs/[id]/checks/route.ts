import { NextRequest, NextResponse } from "next/server";
import {
  isManualCheckName,
  isPureArtifactExecutableCheck,
  recordCheckReceiptForRun,
} from "@/lib/runtime/artifact-validator";
import { RuntimeApiError } from "@/lib/runtime/contracts";
import { getRuntimeCoordinator } from "@/lib/runtime/coordinator";
import { getCorrelationId, handleRuntimeApiError, parseJsonBody } from "@/lib/runtime/http-helpers";
import { authenticateRuntimeRequest, authorizeRunAccess } from "@/lib/runtime/policy";

export const dynamic = "force-dynamic";

export async function GET(req: NextRequest, context: { params: Promise<{ id: string }> }) {
  const correlationId = getCorrelationId(req);
  try {
    const principal = authenticateRuntimeRequest(req.headers, "runtime:read");
    const { id } = await context.params;
    const coordinator = getRuntimeCoordinator();
    const run = coordinator.store.getRun(id);
    if (!run) {
      throw new RuntimeApiError(404, "RESOURCE_NOT_FOUND", `Không tìm thấy run '${id}'.`);
    }
    authorizeRunAccess(principal, run, "read_check_receipts");
    const receipts = coordinator.store.listCheckReceiptsForRun(id);
    return NextResponse.json(
      { ok: true, correlation_id: correlationId, run_id: id, check_receipts: receipts },
      { headers: { "X-Correlation-Id": correlationId } }
    );
  } catch (err) {
    return handleRuntimeApiError(err, correlationId);
  }
}

export async function POST(req: NextRequest, context: { params: Promise<{ id: string }> }) {
  const correlationId = getCorrelationId(req);
  try {
    const { id } = await context.params;
    const body = await parseJsonBody<Record<string, any>>(req);
    const checkName = String(body.check_name || "").trim();
    if (!checkName) {
      throw new RuntimeApiError(400, "INVALID_REQUEST", "Thiếu tên tiêu chí kiểm tra (check_name).");
    }
    const explicitKind = String(body.check_kind || "").toUpperCase();
    const expectedKind = isManualCheckName(checkName) ? "MANUAL" : "MACHINE";
    // HIGH-04: Reject mismatched (check_name, check_kind) BEFORE auth/scope routing so MANUAL can NEVER spoof MACHINE!
    if ((explicitKind === "MANUAL" || explicitKind === "MACHINE") && explicitKind !== expectedKind) {
      throw new RuntimeApiError(
        422,
        "POLICY_BLOCKED",
        `Tiêu chí '${checkName}' bắt buộc phải có loại '${expectedKind}', không được ghi loại '${explicitKind}'.`
      );
    }
    const effectiveKind = expectedKind;
    const mode = String(body.mode || "").toLowerCase() === "execute" ? "execute" : "attest";

    // CRIT-01 & NEW-CRIT-01: Ordinary `runtime:run` tokens can ONLY invoke pure in-process artifact verification checks!
    // Code checks & pre-computed MACHINE receipts require dedicated `runtime:worker_attest` scope (zero RCE in Web Portal)!
    const requiredScope =
      effectiveKind === "MANUAL"
        ? "runtime:accept"
        : mode === "execute" && isPureArtifactExecutableCheck(checkName)
          ? "runtime:run"
          : "runtime:worker_attest";
    const principal = authenticateRuntimeRequest(req.headers, requiredScope, { isMutation: true });
    const coordinator = getRuntimeCoordinator();

    const receipt = recordCheckReceiptForRun(coordinator.store, principal, id, {
      check_name: checkName,
      check_kind: effectiveKind,
      mode,
      passed: body.passed === true,
      command: body.command ? String(body.command) : undefined,
      exit_code: body.exit_code !== undefined ? Number(body.exit_code) : undefined,
      artifact_sha256: body.artifact_sha256 ? String(body.artifact_sha256) : undefined,
      expected_artifact_catalog_sha256: body.expected_artifact_catalog_sha256
        ? String(body.expected_artifact_catalog_sha256)
        : undefined,
      execution_id: body.execution_id ? String(body.execution_id) : undefined,
      commit_sha: body.commit_sha ? String(body.commit_sha) : undefined,
      tree_digest: body.tree_digest ? String(body.tree_digest) : undefined,
      output_text: body.output_text ? String(body.output_text) : undefined,
      output_digest: body.output_digest ? String(body.output_digest) : undefined,
      detail: body.detail ? String(body.detail) : undefined,
    });

    return NextResponse.json(
      { ok: true, correlation_id: correlationId, check_receipt: receipt },
      { status: 201, headers: { "X-Correlation-Id": correlationId } }
    );
  } catch (err) {
    return handleRuntimeApiError(err, correlationId);
  }
}
