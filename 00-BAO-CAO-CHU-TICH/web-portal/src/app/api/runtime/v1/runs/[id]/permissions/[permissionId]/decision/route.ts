import { NextRequest, NextResponse } from "next/server";
import { RuntimeApiError } from "@/lib/runtime/contracts";
import { getRuntimeCoordinator } from "@/lib/runtime/coordinator";
import {
  getCorrelationId,
  getExpectedVersion,
  handleRuntimeApiError,
  parseJsonBody,
} from "@/lib/runtime/http-helpers";
import { authenticateRuntimeRequest } from "@/lib/runtime/policy";

export const dynamic = "force-dynamic";

export async function POST(
  req: NextRequest,
  context: { params: Promise<{ id: string; permissionId: string }> }
) {
  const correlationId = getCorrelationId(req);
  try {
    const { id, permissionId } = await context.params;
    const body = await parseJsonBody<Record<string, any>>(req);
    const decision = String(body.decision || "").toLowerCase();
    if (decision !== "allow" && decision !== "deny") {
      throw new RuntimeApiError(400, "INVALID_REQUEST", "decision bắt buộc phải là 'allow' hoặc 'deny'.");
    }

    const principal = authenticateRuntimeRequest(req.headers, "runtime:permission", { isMutation: true });
    const expectedVersion = getExpectedVersion(req, body);
    const coordinator = getRuntimeCoordinator();

    const result = await coordinator.decidePermission(principal, {
      run_id: id,
      permission_id: permissionId,
      decision,
      expected_version: expectedVersion,
    });

    return NextResponse.json(
      {
        ok: true,
        correlation_id: correlationId,
        ...result,
      },
      { headers: { "X-Correlation-Id": correlationId } }
    );
  } catch (err) {
    return handleRuntimeApiError(err, correlationId);
  }
}
