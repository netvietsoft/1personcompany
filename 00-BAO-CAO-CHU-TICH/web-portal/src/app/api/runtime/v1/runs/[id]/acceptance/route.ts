import { NextRequest, NextResponse } from "next/server";
import { exportAndValidateArtifact, submitAcceptanceDecision } from "@/lib/runtime/artifact-validator";
import { RuntimeApiError } from "@/lib/runtime/contracts";
import { getRuntimeCoordinator } from "@/lib/runtime/coordinator";
import {
  getCorrelationId,
  getExpectedVersion,
  handleRuntimeApiError,
  parseJsonBody,
} from "@/lib/runtime/http-helpers";
import { authenticateRuntimeRequest } from "@/lib/runtime/policy";
import { toLegacyCompatibleRunView } from "@/lib/runtime/state-machine";

export const dynamic = "force-dynamic";

export async function POST(req: NextRequest, context: { params: Promise<{ id: string }> }) {
  const correlationId = getCorrelationId(req);
  try {
    const { id } = await context.params;
    const body = await parseJsonBody<Record<string, any>>(req);
    const principal = authenticateRuntimeRequest(req.headers, "runtime:accept", { isMutation: true });
    const coordinator = getRuntimeCoordinator();

    // Optional inline artifact export/registration before recording acceptance
    if (body.action === "export_artifact" || body.output_relative_path) {
      const exported = exportAndValidateArtifact(
        coordinator.store,
        id,
        {
          output_relative_path: String(body.output_relative_path || ""),
          artifact_role: body.artifact_role ? String(body.artifact_role) : undefined,
          content: body.content !== undefined ? String(body.content) : undefined,
          source_file_path: body.source_file_path ? String(body.source_file_path) : undefined,
        },
        principal
      );
      if (!body.decision) {
        return NextResponse.json(
          {
            ok: true,
            correlation_id: correlationId,
            artifact: exported.artifact,
            run: exported.run,
            legacy_view: toLegacyCompatibleRunView(exported.run),
          },
          { status: 201, headers: { "X-Correlation-Id": correlationId } }
        );
      }
    }

    const decision = String(body.decision || "").toUpperCase();
    if (!["PASSED", "FAILED", "SUPERSEDED"].includes(decision)) {
      throw new RuntimeApiError(400, "INVALID_REQUEST", "decision bắt buộc phải là PASSED | FAILED | SUPERSEDED.");
    }

    const expectedRunVersion = getExpectedVersion(req, body);
    // F-02: NEVER forward caller flags like require_artifacts or allow_self_approval! Server owns acceptance policy.
    const result = submitAcceptanceDecision(coordinator.store, principal, id, {
      decision: decision as "PASSED" | "FAILED" | "SUPERSEDED",
      reason: body.reason,
      checks: Array.isArray(body.checks) ? body.checks : undefined,
      artifact_hashes: Array.isArray(body.artifact_hashes) ? body.artifact_hashes : undefined,
      expected_artifact_catalog_sha256: body.expected_artifact_catalog_sha256
        ? String(body.expected_artifact_catalog_sha256)
        : undefined,
      criteria_version: body.criteria_version ? Number(body.criteria_version) : undefined,
      expected_run_version: expectedRunVersion,
      successor_run_id: body.successor_run_id ?? null,
    });

    return NextResponse.json(
      {
        ok: true,
        correlation_id: correlationId,
        receipt: result.receipt,
        run: result.run,
        legacy_view: toLegacyCompatibleRunView(result.run),
        outbox_operation_id: result.outbox_operation_id,
        projection: result.projection,
      },
      { status: 201, headers: { "X-Correlation-Id": correlationId } }
    );
  } catch (err) {
    return handleRuntimeApiError(err, correlationId);
  }
}
