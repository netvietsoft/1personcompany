import { NextRequest, NextResponse } from "next/server";
import { RuntimeApiError } from "@/lib/runtime/contracts";
import { getRuntimeCoordinator } from "@/lib/runtime/coordinator";
import { getCorrelationId, handleRuntimeApiError } from "@/lib/runtime/http-helpers";
import { authenticateRuntimeRequest } from "@/lib/runtime/policy";

export const dynamic = "force-dynamic";

export async function GET(req: NextRequest, context: { params: Promise<{ id: string }> }) {
  const correlationId = getCorrelationId(req);
  try {
    authenticateRuntimeRequest(req.headers, "runtime:read");
    const { id } = await context.params;
    const coordinator = getRuntimeCoordinator();
    const cmd = coordinator.store.getCommand(id);
    if (!cmd) {
      throw new RuntimeApiError(404, "RESOURCE_NOT_FOUND", `Không tìm thấy command '${id}'.`);
    }
    return NextResponse.json(
      {
        ok: true,
        correlation_id: correlationId,
        command: cmd,
      },
      { headers: { "X-Correlation-Id": correlationId } }
    );
  } catch (err) {
    return handleRuntimeApiError(err, correlationId);
  }
}
